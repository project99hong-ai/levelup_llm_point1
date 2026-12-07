import { prisma } from '../db.ts';
import type { ConversationMessage, LLMAdapter } from './adapters/types.ts';
import { buildSystemPrompt } from './prompt.ts';
import { dayISOInZone, parseDayISO, safeTimeZone } from './time.ts';
import { executeToolCall, getToolSpecs } from './tools/registry.ts';
import type {
  AssistantChatResponse,
  AssistantDailyReview,
  AssistantMemoryStore,
  AssistantSavedPlace,
  AssistantScheduleItem,
  AssistantToolContext,
  AssistantTurnState,
} from './types.ts';

export class AssistantTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Assistant request timed out after ${timeoutMs}ms`);
    this.name = 'AssistantTimeoutError';
  }
}

export type AssistantRequestContext = {
  dayISO?: string;
  nowISO?: string;
  timezone?: string;
  schedules?: AssistantScheduleItem[];
  reviews?: AssistantDailyReview[];
  sensitiveEnabled?: boolean;
  savedPlaces?: AssistantSavedPlace[];
  showTimeline?: boolean;
};

export type AssistantOrchestratorInput = {
  userId: string;
  message?: string;
  messages?: ConversationMessage[];
  context?: AssistantRequestContext;
};

export type UserDataReader = (userId: string) => Promise<{
  schedules: AssistantScheduleItem[];
  reviews: AssistantDailyReview[];
} | null>;

export type AssistantOrchestratorDeps = {
  adapter: LLMAdapter;
  memoryStore: AssistantMemoryStore;
  userDataReader?: UserDataReader;
  maxSteps?: number;
  timeoutMs?: number;
};

function defaultTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.ASSISTANT_TIMEOUT_MS ?? '', 10);
  if (Number.isFinite(parsed) && parsed >= 1000) return parsed;
  return 25_000;
}

function normalizeConversation(
  message?: string,
  messages?: ConversationMessage[],
): ConversationMessage[] {
  const out: ConversationMessage[] = (messages ?? [])
    .map((m) => ({
      role: m.role,
      content: m.content.trim(),
    }))
    .filter((m) => m.content.length > 0);

  const trimmed = message?.trim();
  if (trimmed) {
    const last = out[out.length - 1];
    if (!last || last.role !== 'user' || last.content !== trimmed) {
      out.push({ role: 'user', content: trimmed });
    }
  }
  return out;
}

function resolveDayISO(candidate: string | undefined, nowISO: string, timezone: string): string {
  if (candidate) {
    try {
      parseDayISO(candidate);
      return candidate.trim();
    } catch {
      // fall through to zone day
    }
  }
  return dayISOInZone(nowISO, timezone);
}

function resolveNowISO(candidate?: string): string {
  if (candidate && Number.isFinite(Date.parse(candidate))) {
    return new Date(candidate).toISOString();
  }
  return new Date().toISOString();
}

export function stripMarkdownForPlainText(text: string): string {
  return text
    .replace(/^[\t ]*[-*+][\t ]+/gm, '· ')
    .replace(/(\*\*|__)([^\n]+?)\1/g, '$2')
    .replace(/(?<!\w)(\*|_)([^\n]+?)\1(?!\w)/g, '$2')
    .replace(/`+/g, '')
    .replace(/^[\t ]*#{1,6}[\t ]+/gm, '')
    .replace(/^[\t ]*(?:-{3,}|\*{3,}|_{3,})[\t ]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function readUserDocsFromPrisma(userId: string): Promise<{
  schedules: AssistantScheduleItem[];
  reviews: AssistantDailyReview[];
} | null> {
  if (!process.env.DATABASE_URL) return null;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { schedulesJson: true, reviewsJson: true },
    });
    if (!user) return null;
    const schedules = Array.isArray(user.schedulesJson)
      ? (user.schedulesJson as AssistantScheduleItem[])
      : [];
    const reviews = Array.isArray(user.reviewsJson)
      ? (user.reviewsJson as AssistantDailyReview[])
      : [];
    return { schedules, reviews };
  } catch {
    return null;
  }
}

export async function runAssistantChat(
  input: AssistantOrchestratorInput,
  deps: AssistantOrchestratorDeps,
): Promise<AssistantChatResponse> {
  const conversation = normalizeConversation(input.message, input.messages);
  if (conversation.length === 0) {
    throw new Error('Conversation must contain at least one message');
  }

  const timezone = safeTimeZone(input.context?.timezone);
  const nowISO = resolveNowISO(input.context?.nowISO);
  const dayISO = resolveDayISO(input.context?.dayISO, nowISO, timezone);

  let schedules = input.context?.schedules;
  let reviews = input.context?.reviews;

  if (!schedules || !reviews) {
    const reader = deps.userDataReader ?? readUserDocsFromPrisma;
    const stored = await reader(input.userId);
    if (!schedules) schedules = stored?.schedules ?? [];
    if (!reviews) reviews = stored?.reviews ?? [];
  }

  const { memory } = await deps.memoryStore.get(input.userId);
  const sensitiveEnabled = input.context?.sensitiveEnabled === true;
  const systemPrompt = buildSystemPrompt({
    dayISO,
    nowISO,
    timezone,
    memory,
    sensitiveEnabled,
    savedPlaces: sensitiveEnabled ? input.context?.savedPlaces : undefined,
    showTimeline: input.context?.showTimeline,
  });

  const turnState: AssistantTurnState = {
    latestProposal: null,
    latestConflictWarning: null,
    latestNavigate: null,
  };

  const toolCtx: AssistantToolContext = {
    userId: input.userId,
    dayISO,
    nowISO,
    timezone,
    sensitiveEnabled,
    schedules,
    reviews,
    memoryStore: deps.memoryStore,
    turnState,
  };

  const maxSteps = deps.maxSteps ?? 5;
  const timeoutMs = deps.timeoutMs ?? defaultTimeoutMs();
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new AssistantTimeoutError(timeoutMs));
  }, timeoutMs);

  try {
    const loopResult = await Promise.race([
      deps.adapter.runAgentLoop({
        systemPrompt,
        conversation,
        tools: getToolSpecs(),
        maxSteps,
        signal: controller.signal,
        executeTools: (calls) => Promise.all(calls.map((call) => executeToolCall(call, toolCtx))),
      }),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            reject(new AssistantTimeoutError(timeoutMs));
          },
          { once: true },
        );
      }),
    ]);

    let finalText = stripMarkdownForPlainText(loopResult.text);
    if (!finalText) {
      finalText = '요청을 확인했어요. 아래 제안이나 안내를 확인해 주세요.';
    }

    if (turnState.latestProposal && turnState.latestConflictWarning) {
      const warning = stripMarkdownForPlainText(turnState.latestConflictWarning);
      if (warning && !finalText.includes(warning)) {
        finalText = `${finalText}\n주의: ${warning}`;
      }
    }

    return {
      text: finalText,
      proposal: turnState.latestProposal,
      ...(turnState.proposals ? { proposals: turnState.proposals } : {}),
      navigate: turnState.latestNavigate,
      source: 'llm',
      meta: {
        provider: loopResult.provider,
        model: loopResult.model,
        conflictWarning: turnState.latestConflictWarning,
        stepsUsed: loopResult.stepsUsed,
        toolsUsed: loopResult.toolCallsExecuted,
      },
    };
  } catch (err) {
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      throw new AssistantTimeoutError(timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
