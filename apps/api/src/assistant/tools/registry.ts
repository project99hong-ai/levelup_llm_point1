import crypto from 'node:crypto';
import { z } from 'zod';
import { normalizeTheme } from '../../domain/lifeTheme.ts';
import type { ToolCallRequest, ToolCallResult, ToolSpec } from '../adapters/types.ts';
import { safeTimeZone, zonedLocalToISO } from '../time.ts';
import {
  emptyAssistantMemory,
  type AssistantGoal,
  type AssistantMemory,
  type AssistantProposal,
  type AssistantToolContext,
  type LifeTheme,
  type ScheduleKind,
} from '../types.ts';
import {
  analyzeHabitsAndReviews,
  classifyAssistantTheme,
  computeScheduleOverview,
  computeThemeBalance,
  evaluateGoalPace,
  findFreeSlots,
  findScheduleConflicts,
  summarizeScheduleConflicts,
} from './domainCalc.ts';

const DAY_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

const getScheduleOverviewSchema = z.object({
  startDayISO: z
    .string()
    .regex(DAY_ISO_RE)
    .optional()
    .describe('시작 날짜 (YYYY-MM-DD). 생략 시 오늘 날짜 사용.'),
  days: z
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe('조회할 일수 (1~31, 기본값 1).'),
});

const findFreeSlotsSchema = z.object({
  dayISO: z
    .string()
    .regex(DAY_ISO_RE)
    .optional()
    .describe('빈 시간을 찾을 날짜 (YYYY-MM-DD). 생략 시 오늘 날짜 사용.'),
  minDurationMinutes: z
    .number()
    .int()
    .min(5)
    .max(720)
    .optional()
    .describe('최소 빈 시간 길이(분, 기본값 25).'),
  dayStartHour: z
    .number()
    .int()
    .min(0)
    .max(23)
    .optional()
    .describe('탐색 시작 시(0~23, 기본값 8).'),
  dayEndHour: z
    .number()
    .int()
    .min(1)
    .max(24)
    .optional()
    .describe('탐색 종료 시(1~24, 기본값 22).'),
});

const getThemeBalanceSchema = z.object({
  dayISO: z
    .string()
    .regex(DAY_ISO_RE)
    .optional()
    .describe('기준 날짜 (YYYY-MM-DD). 생략 시 오늘 날짜 사용.'),
  period: z
    .enum(['week', 'month'])
    .optional()
    .describe('집계 기간 (week 또는 month, 기본값 week).'),
});

const getUserHabitsAndReviewsSchema = z.object({
  dayISO: z
    .string()
    .regex(DAY_ISO_RE)
    .optional()
    .describe('기준 날짜 (YYYY-MM-DD). 생략 시 오늘 날짜 사용.'),
  lookbackDays: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe('분석할 과거 일수 (기본값 14).'),
});

const evaluateGoalPaceSchema = z.object({
  goalId: z.string().min(1).optional().describe('저장된 목표 ID.'),
  goalTitle: z.string().min(1).optional().describe('목표 이름 (예: "토익 900").'),
  keywords: z.array(z.string()).optional().describe('일정 제목 매칭용 키워드 목록.'),
  deadlineISO: z.string().optional().describe('목표 마감일 (YYYY-MM-DD 또는 ISO 날짜).'),
  weeklyTargetMinutes: z
    .number()
    .min(0)
    .max(10080)
    .optional()
    .describe('주당 목표 투자 시간(분).'),
  totalRequiredHoursEstimate: z
    .number()
    .min(0)
    .max(10000)
    .optional()
    .describe('목표 달성에 필요한 총 예상 시간(시간).'),
  lookbackDays: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe('페이스 분석 기간 일수 (기본값 14).'),
});

const proposeAddEventSchema = z.object({
  title: z.string().trim().min(1).describe('제안할 일정 또는 할 일 제목.'),
  dayISO: z
    .string()
    .regex(DAY_ISO_RE)
    .optional()
    .describe('날짜 (YYYY-MM-DD). 생략 시 오늘 날짜 사용.'),
  startHour: z.number().int().min(0).max(23).describe('시작 시 (0~23, 현지 시간).'),
  startMinute: z.number().int().min(0).max(59).optional().describe('시작 분 (0~59, 기본값 0).'),
  durationMinutes: z
    .number()
    .int()
    .min(5)
    .max(720)
    .optional()
    .describe('소요 시간(분, 기본값 60).'),
  category: z
    .enum(['body', 'mind', 'spirit', 'bond', 'life'])
    .optional()
    .describe('라이프 테마. 생략 시 제목 기반으로 자동 분류.'),
  kind: z.enum(['event', 'task']).optional().describe('일정 유형 (event 또는 task, 기본값 event).'),
  place: z.string().trim().max(200).optional().describe('사용자가 알려준 장소 또는 허용된 저장 장소.'),
  notes: z.string().trim().max(500).optional().describe('사용자가 알려주거나 요청한 일정 메모.'),
  reason: z.string().trim().min(1).describe('이 일정과 시간대를 제안하는 이유.'),
});

const hintPlanSessionSchema = z.object({
  target: z.enum(['/plan/week', '/plan/month']).describe('이동할 계획 세션 화면 경로.'),
  reason: z.string().trim().min(1).describe('계획 화면 이동을 안내하는 이유.'),
});

const proposeAddEventsSchema = z.object({
  events: z.array(proposeAddEventSchema.extend({
    dayISO: z.string().regex(DAY_ISO_RE),
    durationMinutes: z.number().int().min(5).max(720),
  })).min(2).max(14)
    .describe('확인할 여러 날짜의 일정. 각 일정에 날짜와 소요 시간을 명시하세요.'),
});

const manageAssistantMemorySchema = z.object({
  action: z
    .enum([
      'get',
      'upsert_preferences',
      'upsert_goal',
      'remove_goal',
      'record_dismissal',
      'clear_all',
    ])
    .describe('수행할 메모리 작업.'),
  preferences: z
    .object({
      preferredFocusWindows: z.array(z.string()).optional(),
      needsBufferBetweenEvents: z.boolean().optional(),
      weekendRestPreferred: z.boolean().optional(),
      notes: z.array(z.string()).optional(),
    })
    .optional()
    .describe('upsert_preferences 시 병합할 사용자 선호 설정.'),
  goal: z
    .object({
      id: z.string().min(1).optional(),
      title: z.string().trim().min(1),
      targetOutcome: z.string().optional(),
      deadlineISO: z.string().optional(),
      weeklyTargetMinutes: z.number().finite().nonnegative().optional(),
      milestones: z.array(z.string()).optional(),
    })
    .optional()
    .describe('upsert_goal 시 생성 또는 수정할 목표.'),
  goalId: z.string().min(1).optional().describe('remove_goal 시 삭제할 목표 ID.'),
  dismissalNote: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('record_dismissal 시 기록할 제안 거절 메모 (최대 5건 유지).'),
});

type RegisteredTool<TSchema extends z.ZodType> = {
  name: string;
  description: string;
  schema: TSchema;
  execute: (args: z.infer<TSchema>, ctx: AssistantToolContext) => Promise<unknown> | unknown;
};

function defineTool<TSchema extends z.ZodType>(
  tool: RegisteredTool<TSchema>,
): RegisteredTool<TSchema> {
  return tool;
}

const TOOLS = [
  defineTool({
    name: 'get_schedule_overview',
    description:
      '지정 기간의 일정 목록, 오늘 연속 집중/과밀 여부, 미완료·놓친 일정, 향후 7일 준비가 필요한 주요 일정을 조회합니다.',
    schema: getScheduleOverviewSchema,
    execute: (args, ctx) =>
      computeScheduleOverview(ctx.schedules, {
        startDayISO: args.startDayISO ?? ctx.dayISO,
        days: args.days ?? 1,
        nowISO: ctx.nowISO,
        timezone: ctx.timezone,
        includeSensitiveDetails: ctx.sensitiveEnabled,
      }),
  }),
  defineTool({
    name: 'find_free_slots',
    description:
      '지정 날짜에서 겹치지 않는 빈 시간대를 찾아 micro(<45m)/focus(45~89m)/deep(90m+) 슬롯으로 반환합니다.',
    schema: findFreeSlotsSchema,
    execute: (args, ctx) => {
      const dayISO = args.dayISO ?? ctx.dayISO;
      const minDurationMinutes = args.minDurationMinutes ?? 25;
      const dayStartHour = args.dayStartHour ?? 8;
      const dayEndHour = args.dayEndHour ?? 22;
      const slots = findFreeSlots(ctx.schedules, {
        dayISO,
        timezone: ctx.timezone,
        minDurationMinutes,
        dayStartHour,
        dayEndHour,
        nowISO: ctx.nowISO,
      });
      return {
        dayISO,
        timezone: safeTimeZone(ctx.timezone),
        minDurationMinutes,
        dayStartHour,
        dayEndHour,
        slots,
      };
    },
  }),
  defineTool({
    name: 'get_theme_balance',
    description:
      '주간 또는 월간 기준으로 5가지 라이프 테마(body, mind, spirit, bond, life)별 소요 시간과 비율, 지배/부족 테마를 계산합니다.',
    schema: getThemeBalanceSchema,
    execute: (args, ctx) =>
      computeThemeBalance(ctx.schedules, {
        dayISO: args.dayISO ?? ctx.dayISO,
        period: args.period ?? 'week',
        timezone: ctx.timezone,
      }),
  }),
  defineTool({
    name: 'get_user_habits_and_reviews',
    description:
      '최근 일정 완료 패턴(오전/오후/저녁, 주중/주말)과 최근 5개의 일일 회고를 분석합니다.',
    schema: getUserHabitsAndReviewsSchema,
    execute: (args, ctx) =>
      analyzeHabitsAndReviews(ctx.schedules, ctx.reviews, {
        dayISO: args.dayISO ?? ctx.dayISO,
        lookbackDays: args.lookbackDays ?? 14,
        timezone: ctx.timezone,
      }),
  }),
  defineTool({
    name: 'evaluate_goal_pace',
    description:
      '목표의 실현 가능성(마감일, 주당 목표, 총 예상 시간)과 최근 14일 실행 페이스를 계산하고 현실적인 조정 대안을 제시합니다.',
    schema: evaluateGoalPaceSchema,
    execute: async (args, ctx) => {
      const { memory } = await ctx.memoryStore.get(ctx.userId);
      return evaluateGoalPace({
        schedules: ctx.schedules,
        goals: memory.goals,
        dayISO: ctx.dayISO,
        timezone: ctx.timezone,
        params: args,
      });
    },
  }),
  defineTool({
    name: 'propose_add_event',
    description:
      '사용자가 확정 전 검토할 수 있도록 새 일정/할 일 초안을 생성하고 충돌 여부를 확인합니다. 실제 일정을 저장하지는 않습니다.',
    schema: proposeAddEventSchema,
    execute: (args, ctx) => {
      const dayISO = args.dayISO ?? ctx.dayISO;
      const startMinute = args.startMinute ?? 0;
      const durationMinutes = args.durationMinutes ?? 60;
      const tz = safeTimeZone(ctx.timezone);
      const startsAt = zonedLocalToISO(dayISO, args.startHour, startMinute, tz);
      const endsAt = new Date(Date.parse(startsAt) + durationMinutes * 60_000).toISOString();
      const category: LifeTheme = args.category
        ? normalizeTheme(args.category)
        : classifyAssistantTheme(args.title);
      const kind: ScheduleKind = args.kind ?? 'event';

      const proposal: AssistantProposal = {
        title: args.title,
        startsAt,
        endsAt,
        category,
        kind,
        ...(args.place ? { place: args.place } : {}),
        ...(args.notes ? { notes: args.notes } : {}),
      };

      const conflicts = findScheduleConflicts(ctx.schedules, { startsAt, endsAt });
      const summary = summarizeScheduleConflicts(conflicts);
      const conflictWarning = summary.length > 0 ? summary : null;

      ctx.turnState.latestProposal = proposal;
      ctx.turnState.latestConflictWarning = conflictWarning;

      return {
        proposal,
        hasConflict: conflicts.length > 0,
        conflictWarning,
        conflicts,
        reason: args.reason,
      };
    },
  }),
  defineTool({
    name: 'propose_add_events',
    description: '여러 날짜의 일정 초안을 함께 만들고 각각 충돌을 확인합니다. 실제로 저장하지 않습니다.',
    schema: proposeAddEventsSchema,
    execute: async (args, ctx) => {
      const proposals: AssistantProposal[] = [];
      const conflicts: string[] = [];
      const previous = { ...ctx.turnState };
      try {
        for (const [index, event] of args.events.entries()) {
          const result = await executeToolCall({
            callId: `batch-${index}`,
            name: 'propose_add_event',
            argumentsJson: JSON.stringify(event),
          }, { ...ctx, schedules: [...ctx.schedules, ...proposals.map((proposal, index) => ({
            ...proposal, id: `draft-${index}`, status: 'pending' as const, completedAt: null,
          }))] });
          if (result.isError) throw new Error('일정 초안을 만들지 못했어요.');
          const output = JSON.parse(result.outputJson) as { proposal: AssistantProposal; conflictWarning: string | null };
          proposals.push(output.proposal);
          if (output.conflictWarning) conflicts.push(output.conflictWarning);
        }
        ctx.turnState.proposals = proposals;
        ctx.turnState.latestProposal = proposals[0];
        ctx.turnState.latestConflictWarning = conflicts.length ? conflicts.join(' / ') : null;
        return { proposals, conflictWarning: ctx.turnState.latestConflictWarning };
      } catch (error) {
        Object.assign(ctx.turnState, previous);
        throw error;
      }
    },
  }),
  defineTool({
    name: 'hint_plan_session',
    description:
      '주간 계획(/plan/week) 또는 월간 계획(/plan/month) 세션 화면 이동 힌트를 설정합니다.',
    schema: hintPlanSessionSchema,
    execute: (args, ctx) => {
      ctx.turnState.latestNavigate = args.target;
      return {
        navigate: args.target,
        reason: args.reason,
      };
    },
  }),
  defineTool({
    name: 'manage_assistant_memory',
    description:
      '사용자 선호 설정, 장기 목표, 최근 거절된 제안 메모를 조회하거나 저장/삭제합니다.',
    schema: manageAssistantMemorySchema,
    execute: async (args, ctx) => {
      switch (args.action) {
        case 'get': {
          const current = await ctx.memoryStore.get(ctx.userId);
          return { action: 'get', memory: current.memory, updatedAt: current.updatedAt };
        }
        case 'upsert_preferences': {
          if (!args.preferences) {
            throw new Error('preferences is required for upsert_preferences');
          }
          const { memory } = await ctx.memoryStore.get(ctx.userId);
          const next: AssistantMemory = {
            ...memory,
            preferences: {
              preferredFocusWindows:
                args.preferences.preferredFocusWindows ?? memory.preferences.preferredFocusWindows,
              needsBufferBetweenEvents:
                args.preferences.needsBufferBetweenEvents ??
                memory.preferences.needsBufferBetweenEvents,
              weekendRestPreferred:
                args.preferences.weekendRestPreferred ?? memory.preferences.weekendRestPreferred,
              notes: args.preferences.notes ?? memory.preferences.notes,
            },
          };
          const saved = await ctx.memoryStore.save(ctx.userId, next);
          return {
            action: 'upsert_preferences',
            memory: saved.memory,
            updatedAt: saved.updatedAt,
          };
        }
        case 'upsert_goal': {
          if (!args.goal) {
            throw new Error('goal is required for upsert_goal');
          }
          const { memory } = await ctx.memoryStore.get(ctx.userId);
          const inputGoal = args.goal;
          const existingIndex = memory.goals.findIndex((g) =>
            inputGoal.id
              ? g.id === inputGoal.id
              : g.title.trim().toLowerCase() === inputGoal.title.trim().toLowerCase(),
          );
          const existing = existingIndex >= 0 ? memory.goals[existingIndex] : undefined;
          const upserted: AssistantGoal = {
            id: existing?.id ?? inputGoal.id ?? crypto.randomUUID(),
            title: inputGoal.title,
            targetOutcome: inputGoal.targetOutcome ?? existing?.targetOutcome,
            deadlineISO: inputGoal.deadlineISO ?? existing?.deadlineISO,
            weeklyTargetMinutes: inputGoal.weeklyTargetMinutes ?? existing?.weeklyTargetMinutes,
            milestones: inputGoal.milestones ?? existing?.milestones ?? [],
            createdAt: existing?.createdAt ?? ctx.nowISO,
          };
          const goals = [...memory.goals];
          if (existingIndex >= 0) {
            goals[existingIndex] = upserted;
          } else {
            goals.push(upserted);
          }
          const saved = await ctx.memoryStore.save(ctx.userId, { ...memory, goals });
          return {
            action: 'upsert_goal',
            goal: upserted,
            memory: saved.memory,
            updatedAt: saved.updatedAt,
          };
        }
        case 'remove_goal': {
          if (!args.goalId) {
            throw new Error('goalId is required for remove_goal');
          }
          const { memory } = await ctx.memoryStore.get(ctx.userId);
          const filtered = memory.goals.filter((g) => g.id !== args.goalId);
          const saved = await ctx.memoryStore.save(ctx.userId, { ...memory, goals: filtered });
          return {
            action: 'remove_goal',
            removed: filtered.length !== memory.goals.length,
            goalId: args.goalId,
            memory: saved.memory,
            updatedAt: saved.updatedAt,
          };
        }
        case 'record_dismissal': {
          if (!args.dismissalNote) {
            throw new Error('dismissalNote is required for record_dismissal');
          }
          const { memory } = await ctx.memoryStore.get(ctx.userId);
          const recentDismissals = [...memory.recentDismissals, args.dismissalNote].slice(-5);
          const saved = await ctx.memoryStore.save(ctx.userId, {
            ...memory,
            recentDismissals,
          });
          return {
            action: 'record_dismissal',
            memory: saved.memory,
            updatedAt: saved.updatedAt,
          };
        }
        case 'clear_all': {
          await ctx.memoryStore.clear(ctx.userId);
          return {
            action: 'clear_all',
            memory: emptyAssistantMemory(),
            updatedAt: null,
          };
        }
      }
    },
  }),
] as const;

const TOOL_MAP = new Map<string, RegisteredTool<z.ZodType>>(
  TOOLS.map((tool) => [tool.name, tool as unknown as RegisteredTool<z.ZodType>]),
);

function toToolParametersJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _ignored, ...rest } = raw;
  return {
    ...rest,
    additionalProperties: false,
  };
}

export function getToolSpecs(): ToolSpec[] {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: toToolParametersJsonSchema(tool.schema),
  }));
}

export async function executeToolCall(
  call: ToolCallRequest,
  ctx: AssistantToolContext,
): Promise<ToolCallResult> {
  const tool = TOOL_MAP.get(call.name);
  if (!tool) {
    return {
      callId: call.callId,
      name: call.name,
      outputJson: JSON.stringify({ error: `Unknown tool: ${call.name}` }),
      isError: true,
    };
  }

  let rawArgs: unknown;
  try {
    const trimmed = call.argumentsJson.trim();
    rawArgs = trimmed.length > 0 ? JSON.parse(trimmed) : {};
  } catch (err) {
    return {
      callId: call.callId,
      name: call.name,
      outputJson: JSON.stringify({
        error: `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
      }),
      isError: true,
    };
  }

  const parsed = tool.schema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      callId: call.callId,
      name: call.name,
      outputJson: JSON.stringify({
        error: 'Tool argument validation failed',
        issues: parsed.error.issues,
      }),
      isError: true,
    };
  }

  try {
    const result = await tool.execute(parsed.data, ctx);
    return {
      callId: call.callId,
      name: call.name,
      outputJson: JSON.stringify(result),
    };
  } catch (err) {
    return {
      callId: call.callId,
      name: call.name,
      outputJson: JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      }),
      isError: true,
    };
  }
}
