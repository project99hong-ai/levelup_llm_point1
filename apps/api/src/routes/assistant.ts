import type { Hono } from 'hono';
import { z } from 'zod';
import { resolveLLMAdapterFromEnv, resolveOpenAIFallbackFromEnv } from '../assistant/adapters/index.ts';
import type { LLMAdapter } from '../assistant/adapters/types.ts';
import { createDefaultMemoryStore } from '../assistant/memoryStore.ts';
import { stageAssistantMemory } from '../assistant/stagedMemoryStore.ts';
import {
  AssistantTimeoutError,
  runAssistantChat,
  type UserDataReader,
} from '../assistant/orchestrator.ts';
import type { AssistantMemoryStore } from '../assistant/types.ts';
import type { AuthVars } from '../middleware/auth.ts';

const scheduleItemSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  kind: z.enum(['event', 'task']),
  category: z.string(),
  startsAt: z.string().min(1),
  endsAt: z.string().min(1),
  status: z.enum(['pending', 'in_progress', 'completed', 'partial', 'missed', 'skipped']),
  completedAt: z.string().nullable(),
  googleEventId: z.string().optional(),
  source: z.enum(['google', 'local']).optional(),
  place: z.string().optional(),
  people: z.string().optional(),
  notes: z.string().optional(),
});

const savedPlaceSchema = z.object({
  id: z.string().optional(),
  label: z.string(),
  name: z.string(),
  address: z.string().optional(),
});

const dailyReviewSchema = z.object({
  dayISO: z.string().min(1),
  metrics: z.object({
    planRate: z.number().optional(),
    completionRate: z.number(),
    onTimeRate: z.number().optional(),
    total: z.number().optional(),
    eligible: z.number().optional(),
    completed: z.number().optional(),
    onTimeCompleted: z.number().optional(),
  }),
  memo: z.string(),
  createdAt: z.string().min(1),
});

const chatBodySchema = z
  .object({
    message: z.string().optional(),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string(),
        }),
      )
      .optional(),
    context: z
      .object({
        dayISO: z.string().optional(),
        nowISO: z.string().optional(),
        timezone: z.string().optional(),
        schedules: z.array(scheduleItemSchema).optional(),
        reviews: z.array(dailyReviewSchema).optional(),
        sensitiveEnabled: z.boolean().optional(),
        savedPlaces: z.array(savedPlaceSchema).optional(),
        showTimeline: z.boolean().optional(),
      })
      .optional(),
  })
  .refine(
    (val) => {
      const hasMsg = typeof val.message === 'string' && val.message.trim().length > 0;
      const hasMsgs =
        Array.isArray(val.messages) && val.messages.some((m) => m.content.trim().length > 0);
      return hasMsg || hasMsgs;
    },
    { message: 'Either message or non-empty messages is required' },
  );

export type AssistantRouteDeps = {
  resolveAdapter?: () => LLMAdapter | null;
  resolveFallbackAdapter?: () => LLMAdapter | null;
  memoryStore?: AssistantMemoryStore;
  userDataReader?: UserDataReader;
  maxSteps?: number;
  timeoutMs?: number;
};

export function registerAssistantRoutes(
  api: Hono<{ Variables: AuthVars }>,
  deps?: AssistantRouteDeps,
) {
  const memoryStore = deps?.memoryStore ?? createDefaultMemoryStore();
  const resolveAdapter = deps?.resolveAdapter ?? (() => resolveLLMAdapterFromEnv());
  const resolveFallback = deps?.resolveFallbackAdapter ??
    (deps?.resolveAdapter ? () => null : () => resolveOpenAIFallbackFromEnv());
  const pendingByUser = new Map<string, Promise<void>>();

  async function withUserMemoryLock<T>(userId: string, operation: () => Promise<T>): Promise<T> {
    const previous = pendingByUser.get(userId) ?? Promise.resolve();
    const result = previous.then(operation);
    const pending = result.then(() => undefined, () => undefined);
    pendingByUser.set(userId, pending);
    try {
      return await result;
    } finally {
      if (pendingByUser.get(userId) === pending) pendingByUser.delete(userId);
    }
  }

  api.post('/assistant/chat', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = chatBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'invalid_body' }, 400);
    }

    const adapter = resolveAdapter();
    const allowFallback = adapter?.provider === 'anthropic' ||
      (!adapter && (deps?.resolveFallbackAdapter !== undefined || process.env.ASSISTANT_LLM_PROVIDER?.trim().toLowerCase() === 'anthropic'));
    if (!adapter && !allowFallback) {
      return c.json({ error: 'assistant_llm_not_configured' }, 501);
    }

    return withUserMemoryLock(c.get('userId'), async () => {
      try {
        const input = {
          userId: c.get('userId'),
          message: parsed.data.message,
          messages: parsed.data.messages,
          context: parsed.data.context,
        };
        const run = (candidate: LLMAdapter, attemptStore: AssistantMemoryStore) => runAssistantChat(input, {
          adapter: candidate,
          memoryStore: attemptStore,
          userDataReader: deps?.userDataReader,
          maxSteps: deps?.maxSteps,
          timeoutMs: deps?.timeoutMs,
        });
        const staged = stageAssistantMemory(memoryStore);
        let result;
        if (adapter) {
          try {
            result = await run(adapter, allowFallback ? staged.store : memoryStore);
          } catch (primaryError) {
            const fallback = allowFallback ? resolveFallback() : null;
            if (!fallback) throw primaryError;
            console.warn('[assistant/chat] primary provider failed; trying fallback');
            const fallbackStage = stageAssistantMemory(memoryStore);
            result = await run(fallback, fallbackStage.store);
            await fallbackStage.commit();
            return c.json(result, 200);
          }
          if (allowFallback) await staged.commit();
        } else {
          const fallback = resolveFallback();
          if (!fallback) return c.json({ error: 'assistant_llm_not_configured' }, 501);
          result = await run(fallback, staged.store);
          await staged.commit();
        }
        return c.json(result, 200);
      } catch (err) {
        if (err instanceof AssistantTimeoutError) {
          return c.json({ error: 'assistant_timeout' }, 504);
        }
        const message = err instanceof Error ? err.message : 'unknown_error';
        console.error('[assistant/chat] provider error:', message);
        return c.json({ error: 'assistant_provider_error' }, 502);
      }
    });
  });

  api.get('/assistant/memory', async (c) => {
    const record = await memoryStore.get(c.get('userId'));
    return c.json(record, 200);
  });

  api.delete('/assistant/memory', async (c) => {
    await withUserMemoryLock(c.get('userId'), () => memoryStore.clear(c.get('userId')));
    return c.json({ ok: true }, 200);
  });
}
