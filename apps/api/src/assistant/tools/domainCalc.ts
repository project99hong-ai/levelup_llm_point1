import { classifyTheme, normalizeTheme } from '../../domain/lifeTheme.ts';
import {
  addDaysISO,
  clockInZone,
  dayISOInZone,
  diffDaysISO,
  monthBoundsISO,
  parseDayISO,
  safeTimeZone,
  weekStartMondayISO,
  zonedLocalToISO,
} from '../time.ts';
import type {
  AssistantDailyReview,
  AssistantGoal,
  AssistantScheduleItem,
  LifeTheme,
} from '../types.ts';

export const LIFE_THEMES: readonly LifeTheme[] = ['body', 'mind', 'spirit', 'bond', 'life'];

const EXTRA_THEME_RULES: Array<{ theme: LifeTheme; patterns: RegExp[] }> = [
  {
    theme: 'mind',
    patterns: [/학습|미팅|딥워크|보고서|focus/i],
  },
  {
    theme: 'spirit',
    patterns: [/성찰|호흡|reflect|review/i],
  },
  {
    theme: 'bond',
    patterns: [/식사\s*약속|약속|통화|만나|hang|date/i],
  },
  {
    theme: 'body',
    patterns: [/식사|밥|아침|점심|저녁|수면|잠|필라테스|러닝|걷기|수영|sleep|meal|breakfast/i],
  },
];

const KNOWN_THEMES = new Set(['body', 'mind', 'spirit', 'bond', 'life', 'work', 'personal']);

export function classifyAssistantTheme(title: string): LifeTheme {
  const text = title.trim();
  if (!text) return 'life';
  const base = classifyTheme(text);
  if (base !== 'life') return base;
  for (const rule of EXTRA_THEME_RULES) {
    if (rule.patterns.some((re) => re.test(text))) {
      return rule.theme;
    }
  }
  return 'life';
}

function resolveItemTheme(item: Pick<AssistantScheduleItem, 'category' | 'title'>): LifeTheme {
  if (typeof item.category === 'string' && KNOWN_THEMES.has(item.category)) {
    return normalizeTheme(item.category);
  }
  if (typeof item.category === 'string' && item.category.trim().length > 0) {
    return normalizeTheme(item.category);
  }
  return classifyAssistantTheme(item.title);
}

const PREP_EVENT_RE =
  /발표|미팅|회의|여행|출장|시험|면접|프레젠|demo|presentation|meeting|trip|travel|flight|interview|exam/i;

const LOCATION_HINT_RE =
  /강남|역|공항|센터|빌딩|지점|오피스|office|airport|station|hall|에서/i;

export type OverviewScheduleEntry = {
  id: string;
  title: string;
  kind: AssistantScheduleItem['kind'];
  category: LifeTheme;
  dayISO: string;
  startHHMM: string;
  endHHMM: string;
  startsAt: string;
  endsAt: string;
  status: AssistantScheduleItem['status'];
  place?: string;
  people?: string;
  notes?: string;
};

export type PrepCandidate = {
  id: string;
  title: string;
  dayISO: string;
  startHHMM: string;
  hasLocationHint: boolean;
};

export type ScheduleOverviewResult = {
  startDayISO: string;
  endDayISO: string;
  timezone: string;
  items: OverviewScheduleEntry[];
  dayItemCount: number;
  totalBusyMinutes: number;
  consecutiveBusyMinutes: number;
  isOverpacked: boolean;
  unfinishedOrMissedItems: OverviewScheduleEntry[];
  upcomingPrepCandidates: PrepCandidate[];
};

function toOverviewEntry(
  item: AssistantScheduleItem,
  tz: string,
  includeSensitiveDetails = false,
): OverviewScheduleEntry | null {
  const startMs = Date.parse(item.startsAt);
  const endMs = Date.parse(item.endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    category: resolveItemTheme(item),
    dayISO: dayISOInZone(item.startsAt, tz),
    startHHMM: clockInZone(item.startsAt, tz).hhmm,
    endHHMM: clockInZone(item.endsAt, tz).hhmm,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    status: item.status,
    ...(includeSensitiveDetails && {
      place: item.place,
      people: item.people,
      notes: item.notes,
    }),
  };
}

type Interval = { startMs: number; endMs: number };

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const merged: Interval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cur.endMs);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export function computeScheduleOverview(
  schedules: AssistantScheduleItem[],
  opts: {
    startDayISO: string;
    days?: number;
    nowISO: string;
    timezone?: string;
    includeSensitiveDetails?: boolean;
  },
): ScheduleOverviewResult {
  const tz = safeTimeZone(opts.timezone);
  const days = Math.max(1, Math.min(31, Math.trunc(opts.days ?? 1)));
  const startDayISO = opts.startDayISO;
  const endDayISO = addDaysISO(startDayISO, days - 1);
  const prepEndDayISO = addDaysISO(startDayISO, 7);
  const nowMs = Date.parse(opts.nowISO);
  const rangeStartMs = Date.parse(zonedLocalToISO(startDayISO, 0, 0, tz));
  const nextDayMs = Date.parse(zonedLocalToISO(addDaysISO(startDayISO, 1), 0, 0, tz));
  const rangeEndMs = Date.parse(zonedLocalToISO(addDaysISO(endDayISO, 1), 0, 0, tz));

  const items: OverviewScheduleEntry[] = [];
  const unfinishedOrMissedItems: OverviewScheduleEntry[] = [];
  const upcomingPrepCandidates: PrepCandidate[] = [];
  const startDayIntervals: Interval[] = [];
  let dayItemCount = 0;

  for (const item of schedules) {
    const entry = toOverviewEntry(item, tz, opts.includeSensitiveDetails);
    if (!entry) continue;

    const startMs = Date.parse(item.startsAt);
    const endMs = Date.parse(item.endsAt);

    if (startMs < rangeEndMs && endMs > rangeStartMs) {
      items.push(entry);
    }

    if (startMs < nextDayMs && endMs > rangeStartMs && item.status !== 'skipped') {
      dayItemCount += 1;
      if (endMs > startMs) {
        startDayIntervals.push({ startMs: Math.max(startMs, rangeStartMs), endMs: Math.min(endMs, nextDayMs) });
      }
    }

    if (
      item.status === 'missed' ||
      (item.status === 'pending' && Number.isFinite(nowMs) && endMs < nowMs)
    ) {
      unfinishedOrMissedItems.push(entry);
    }

    if (
      item.status !== 'skipped' &&
      item.status !== 'completed' &&
      entry.dayISO >= startDayISO &&
      entry.dayISO <= prepEndDayISO &&
      (!Number.isFinite(nowMs) || endMs >= nowMs) &&
      PREP_EVENT_RE.test(item.title)
    ) {
      upcomingPrepCandidates.push({
        id: item.id,
        title: item.title,
        dayISO: entry.dayISO,
        startHHMM: entry.startHHMM,
        hasLocationHint: Boolean(entry.place) || LOCATION_HINT_RE.test(item.title),
      });
    }
  }

  const byStartAsc = (a: { startsAt?: string; dayISO: string; startHHMM: string }, b: { startsAt?: string; dayISO: string; startHHMM: string }) => {
    if (a.startsAt && b.startsAt) {
      return Date.parse(a.startsAt) - Date.parse(b.startsAt);
    }
    return a.dayISO.localeCompare(b.dayISO) || a.startHHMM.localeCompare(b.startHHMM);
  };

  items.sort(byStartAsc);
  unfinishedOrMissedItems.sort(byStartAsc);
  upcomingPrepCandidates.sort((a, b) => a.dayISO.localeCompare(b.dayISO) || a.startHHMM.localeCompare(b.startHHMM));

  const mergedBlocks = mergeIntervals(startDayIntervals);
  let totalBusyMinutes = 0;
  let consecutiveBusyMinutes = 0;
  let currentChainMinutes = 0;

  for (let i = 0; i < mergedBlocks.length; i += 1) {
    const block = mergedBlocks[i];
    const blockMinutes = Math.round((block.endMs - block.startMs) / 60_000);
    totalBusyMinutes += blockMinutes;

    if (i === 0) {
      currentChainMinutes = blockMinutes;
    } else {
      const gapMinutes = (block.startMs - mergedBlocks[i - 1].endMs) / 60_000;
      if (gapMinutes <= 15) {
        currentChainMinutes += blockMinutes;
      } else {
        currentChainMinutes = blockMinutes;
      }
    }
    consecutiveBusyMinutes = Math.max(consecutiveBusyMinutes, currentChainMinutes);
  }

  const isOverpacked = consecutiveBusyMinutes >= 180 || dayItemCount >= 6;

  return {
    startDayISO,
    endDayISO,
    timezone: tz,
    items,
    dayItemCount,
    totalBusyMinutes,
    consecutiveBusyMinutes,
    isOverpacked,
    unfinishedOrMissedItems,
    upcomingPrepCandidates,
  };
}

export type FreeSlotType = 'micro' | 'focus' | 'deep';

export type FreeSlot = {
  startHHMM: string;
  endHHMM: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  slotType: FreeSlotType;
};

export function findFreeSlots(
  schedules: AssistantScheduleItem[],
  opts: {
    dayISO: string;
    timezone?: string;
    minDurationMinutes?: number;
    dayStartHour?: number;
    dayEndHour?: number;
    nowISO?: string;
  },
): FreeSlot[] {
  const tz = safeTimeZone(opts.timezone);
  const minDurationMinutes = Math.max(1, Math.trunc(opts.minDurationMinutes ?? 25));
  const dayStartHour = opts.dayStartHour ?? 8;
  const dayEndHour = opts.dayEndHour ?? 22;

  let windowStartMs = Date.parse(zonedLocalToISO(opts.dayISO, dayStartHour, 0, tz));
  const windowEndMs = Date.parse(zonedLocalToISO(opts.dayISO, dayEndHour, 0, tz));
  if (opts.nowISO && dayISOInZone(opts.nowISO, tz) === opts.dayISO) {
    windowStartMs = Math.max(windowStartMs, Math.ceil(Date.parse(opts.nowISO) / 60_000) * 60_000);
  }
  if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs) || windowEndMs <= windowStartMs) {
    return [];
  }

  const busyIntervals: Interval[] = [];
  for (const item of schedules) {
    if (item.status === 'skipped') continue;
    const s = Date.parse(item.startsAt);
    const e = Date.parse(item.endsAt);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    if (s < windowEndMs && e > windowStartMs) {
      busyIntervals.push({
        startMs: Math.max(s, windowStartMs),
        endMs: Math.min(e, windowEndMs),
      });
    }
  }

  const mergedBusy = mergeIntervals(busyIntervals);
  const gaps: Interval[] = [];
  let cursor = windowStartMs;

  for (const block of mergedBusy) {
    if (block.startMs > cursor) {
      gaps.push({ startMs: cursor, endMs: block.startMs });
    }
    cursor = Math.max(cursor, block.endMs);
  }
  if (cursor < windowEndMs) {
    gaps.push({ startMs: cursor, endMs: windowEndMs });
  }

  const slots: FreeSlot[] = [];
  for (const gap of gaps) {
    const durationMinutes = Math.floor((gap.endMs - gap.startMs) / 60_000);
    if (durationMinutes < minDurationMinutes) continue;
    const startsAt = new Date(gap.startMs).toISOString();
    const endsAt = new Date(gap.endMs).toISOString();
    const slotType: FreeSlotType =
      durationMinutes < 45 ? 'micro' : durationMinutes < 90 ? 'focus' : 'deep';
    slots.push({
      startHHMM: clockInZone(startsAt, tz).hhmm,
      endHHMM: clockInZone(endsAt, tz).hhmm,
      startsAt,
      endsAt,
      durationMinutes,
      slotType,
    });
  }

  return slots;
}

export type ThemeBalanceEntry = {
  minutes: number;
  share: number;
};

export type ThemeBalanceResult = {
  period: 'week' | 'month';
  startDayISO: string;
  endDayISO: string;
  timezone: string;
  totalMinutes: number;
  themes: Record<LifeTheme, ThemeBalanceEntry>;
  dominantTheme: LifeTheme | null;
  underrepresentedThemes: LifeTheme[];
};

export function computeThemeBalance(
  schedules: AssistantScheduleItem[],
  opts: {
    dayISO: string;
    period?: 'week' | 'month';
    timezone?: string;
  },
): ThemeBalanceResult {
  const tz = safeTimeZone(opts.timezone);
  const period = opts.period ?? 'week';
  const { startDayISO, endDayISO } =
    period === 'month'
      ? monthBoundsISO(opts.dayISO)
      : (() => {
          const start = weekStartMondayISO(opts.dayISO);
          return { startDayISO: start, endDayISO: addDaysISO(start, 6) };
        })();

  const minuteTotals: Record<LifeTheme, number> = {
    body: 0,
    mind: 0,
    spirit: 0,
    bond: 0,
    life: 0,
  };
  const periodStartMs = Date.parse(zonedLocalToISO(startDayISO, 0, 0, tz));
  const periodEndMs = Date.parse(zonedLocalToISO(addDaysISO(endDayISO, 1), 0, 0, tz));

  for (const item of schedules) {
    if (item.status === 'skipped') continue;
    const startMs = Date.parse(item.startsAt);
    const endMs = Date.parse(item.endsAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    const overlapStart = Math.max(startMs, periodStartMs);
    const overlapEnd = Math.min(endMs, periodEndMs);
    if (overlapEnd <= overlapStart) continue;
    const theme = resolveItemTheme(item);
    minuteTotals[theme] += Math.round((overlapEnd - overlapStart) / 60_000);
  }

  const totalMinutes = LIFE_THEMES.reduce((sum, t) => sum + minuteTotals[t], 0);
  const themes = {} as Record<LifeTheme, ThemeBalanceEntry>;
  for (const theme of LIFE_THEMES) {
    const minutes = minuteTotals[theme];
    themes[theme] = {
      minutes,
      share: totalMinutes > 0 ? Number((minutes / totalMinutes).toFixed(4)) : 0,
    };
  }

  let dominantTheme: LifeTheme | null = null;
  if (totalMinutes > 0) {
    let bestMinutes = -1;
    for (const theme of LIFE_THEMES) {
      if (themes[theme].minutes > bestMinutes) {
        bestMinutes = themes[theme].minutes;
        dominantTheme = theme;
      }
    }
  }

  const underrepresentedThemes = LIFE_THEMES.filter((theme) =>
    totalMinutes === 0 ? true : themes[theme].share < 0.1,
  ).sort((a, b) => themes[a].minutes - themes[b].minutes);

  return {
    period,
    startDayISO,
    endDayISO,
    timezone: tz,
    totalMinutes,
    themes,
    dominantTheme,
    underrepresentedThemes,
  };
}

export type TimeBucket = 'morning' | 'afternoon' | 'evening';

export type BucketCompletionStats = {
  total: number;
  completed: number;
  partial: number;
  missed: number;
  pending: number;
  completionRate: number;
  missedRate: number;
  partialRate: number;
  missedOrPartialRate: number;
};

export type HabitsAndReviewsResult = {
  dayISO: string;
  startDayISO: string;
  lookbackDays: number;
  timezone: string;
  totalAnalyzedItems: number;
  byTimeBucket: Record<TimeBucket, BucketCompletionStats>;
  byDayType: Record<'weekday' | 'weekend', BucketCompletionStats>;
  bestFocusBucket: TimeBucket | null;
  frequentMissBucket: TimeBucket | null;
  recentReviews: Array<{
    dayISO: string;
    completionRate: number;
    memo: string;
  }>;
};

type RawCounters = {
  total: number;
  completed: number;
  partial: number;
  missed: number;
  pending: number;
};

function emptyCounters(): RawCounters {
  return { total: 0, completed: 0, partial: 0, missed: 0, pending: 0 };
}

function recordStatus(counters: RawCounters, status: AssistantScheduleItem['status']): void {
  counters.total += 1;
  if (status === 'completed') counters.completed += 1;
  else if (status === 'partial') counters.partial += 1;
  else if (status === 'missed') counters.missed += 1;
  else if (status === 'pending' || status === 'in_progress') counters.pending += 1;
}

function finalizeCounters(c: RawCounters): BucketCompletionStats {
  const rate = (n: number) => (c.total > 0 ? Number((n / c.total).toFixed(4)) : 0);
  return {
    total: c.total,
    completed: c.completed,
    partial: c.partial,
    missed: c.missed,
    pending: c.pending,
    completionRate: rate(c.completed),
    missedRate: rate(c.missed),
    partialRate: rate(c.partial),
    missedOrPartialRate: rate(c.missed + c.partial),
  };
}

export function analyzeHabitsAndReviews(
  schedules: AssistantScheduleItem[],
  reviews: AssistantDailyReview[],
  opts: {
    dayISO: string;
    lookbackDays?: number;
    timezone?: string;
  },
): HabitsAndReviewsResult {
  const tz = safeTimeZone(opts.timezone);
  const lookbackDays = Math.max(1, Math.trunc(opts.lookbackDays ?? 14));
  const startDayISO = addDaysISO(opts.dayISO, -(lookbackDays - 1));

  const bucketCounters: Record<TimeBucket, RawCounters> = {
    morning: emptyCounters(),
    afternoon: emptyCounters(),
    evening: emptyCounters(),
  };
  const dayTypeCounters: Record<'weekday' | 'weekend', RawCounters> = {
    weekday: emptyCounters(),
    weekend: emptyCounters(),
  };
  let totalAnalyzedItems = 0;

  for (const item of schedules) {
    if (item.status === 'skipped') continue;
    const startMs = Date.parse(item.startsAt);
    if (!Number.isFinite(startMs)) continue;

    const itemDay = dayISOInZone(item.startsAt, tz);
    if (itemDay < startDayISO || itemDay > opts.dayISO) continue;

    totalAnalyzedItems += 1;
    const { hour } = clockInZone(item.startsAt, tz);
    if (hour >= 5 && hour < 12) {
      recordStatus(bucketCounters.morning, item.status);
    } else if (hour >= 12 && hour < 18) {
      recordStatus(bucketCounters.afternoon, item.status);
    } else if (hour >= 18 && hour < 24) {
      recordStatus(bucketCounters.evening, item.status);
    }

    const { year, month, day } = parseDayISO(itemDay);
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const dayType = dow === 0 || dow === 6 ? 'weekend' : 'weekday';
    recordStatus(dayTypeCounters[dayType], item.status);
  }

  const byTimeBucket: Record<TimeBucket, BucketCompletionStats> = {
    morning: finalizeCounters(bucketCounters.morning),
    afternoon: finalizeCounters(bucketCounters.afternoon),
    evening: finalizeCounters(bucketCounters.evening),
  };
  const byDayType: Record<'weekday' | 'weekend', BucketCompletionStats> = {
    weekday: finalizeCounters(dayTypeCounters.weekday),
    weekend: finalizeCounters(dayTypeCounters.weekend),
  };

  const buckets: TimeBucket[] = ['morning', 'afternoon', 'evening'];

  let bestFocusBucket: TimeBucket | null = null;
  let bestFocusRate = 0;
  for (const b of buckets) {
    const stats = byTimeBucket[b];
    if (stats.total < 2 || stats.completionRate <= 0) continue;
    if (
      bestFocusBucket === null ||
      stats.completionRate > bestFocusRate ||
      (stats.completionRate === bestFocusRate && stats.total > byTimeBucket[bestFocusBucket].total)
    ) {
      bestFocusBucket = b;
      bestFocusRate = stats.completionRate;
    }
  }

  let frequentMissBucket: TimeBucket | null = null;
  let worstScore = 0;
  for (const b of buckets) {
    const stats = byTimeBucket[b];
    const missCount = stats.missed + stats.partial;
    if (stats.total < 2 || missCount <= 0) continue;
    const score = (stats.missed + 0.5 * stats.partial) / stats.total;
    if (
      frequentMissBucket === null ||
      score > worstScore ||
      (score === worstScore && stats.total > byTimeBucket[frequentMissBucket].total)
    ) {
      frequentMissBucket = b;
      worstScore = score;
    }
  }

  const recentReviews = [...reviews]
    .sort(
      (a, b) =>
        b.dayISO.localeCompare(a.dayISO) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
    )
    .slice(0, 5)
    .map((r) => ({
      dayISO: r.dayISO,
      completionRate: r.metrics?.completionRate ?? 0,
      memo: r.memo ?? '',
    }));

  return {
    dayISO: opts.dayISO,
    startDayISO,
    lookbackDays,
    timezone: tz,
    totalAnalyzedItems,
    byTimeBucket,
    byDayType,
    bestFocusBucket,
    frequentMissBucket,
    recentReviews,
  };
}

export type GoalPaceAssessment = 'on_track' | 'slightly_behind' | 'behind' | 'no_data';

export type EvaluateGoalPaceParams = {
  goalId?: string;
  goalTitle?: string;
  keywords?: string[];
  deadlineISO?: string;
  weeklyTargetMinutes?: number;
  totalRequiredHoursEstimate?: number;
  lookbackDays?: number;
};

export type GoalFeasibilitySummary = {
  deadlineISO: string | null;
  daysRemaining: number | null;
  weeksRemaining: number | null;
  weeklyTargetMinutes: number | null;
  totalRequiredHoursEstimate: number | null;
  totalRequiredMinutes: number | null;
  projectedMinutesAtCurrentTarget: number | null;
  requiredWeeklyMinutes: number | null;
  requiredDailyMinutes: number | null;
  deficitMinutes: number | null;
  isFeasible: boolean | null;
  extendedDeadlineISO: string | null;
};

export type EvaluateGoalPaceResult = {
  goalId: string | null;
  goalTitle: string | null;
  matchedKeywords: string[];
  lookbackDays: number;
  matchedItemCount: number;
  plannedMinutes: number;
  completedMinutes: number;
  completionRatio: number;
  assessment: GoalPaceAssessment;
  feasibility: GoalFeasibilitySummary | null;
  adjustmentOptions: string[];
};

const GENERIC_GOAL_TOKENS = new Set([
  '공부',
  '학습',
  '연습',
  '준비',
  '하기',
  '계획',
  '목표',
  'study',
  'practice',
  'prep',
  'plan',
  'goal',
]);

function extractGoalKeywords(title: string | undefined, explicit?: string[]): string[] {
  if (explicit && explicit.length > 0) {
    const cleaned = explicit.map((k) => k.trim().toLowerCase()).filter((k) => k.length > 0);
    if (cleaned.length > 0) return Array.from(new Set(cleaned));
  }
  if (!title || !title.trim()) return [];
  const trimmed = title.trim().toLowerCase();
  const rawTokens = trimmed
    .split(/[\s,./()[\]_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const specificTokens = rawTokens.filter((t) => !GENERIC_GOAL_TOKENS.has(t));
  if (specificTokens.length > 0) {
    return Array.from(new Set(specificTokens));
  }
  if (rawTokens.length > 0) {
    return Array.from(new Set(rawTokens));
  }
  return [trimmed];
}

function normalizeDayInput(isoOrDay: string, tz: string): string | null {
  const trimmed = isoOrDay.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    try {
      parseDayISO(trimmed);
      return trimmed;
    } catch {
      return null;
    }
  }
  if (Number.isFinite(Date.parse(trimmed))) {
    return dayISOInZone(trimmed, tz);
  }
  return null;
}

export function evaluateGoalPace(input: {
  schedules: AssistantScheduleItem[];
  goals: AssistantGoal[];
  dayISO: string;
  timezone?: string;
  params: EvaluateGoalPaceParams;
}): EvaluateGoalPaceResult {
  const tz = safeTimeZone(input.timezone);
  const params = input.params ?? {};
  const lookbackDays = Math.max(1, Math.trunc(params.lookbackDays ?? 14));
  const startDayISO = addDaysISO(input.dayISO, -(lookbackDays - 1));

  const matchedGoal =
    (params.goalId ? input.goals.find((g) => g.id === params.goalId) : undefined) ??
    (params.goalTitle
      ? input.goals.find(
          (g) => g.title.trim().toLowerCase() === params.goalTitle!.trim().toLowerCase(),
        )
      : undefined);

  const goalTitle = params.goalTitle ?? matchedGoal?.title ?? null;
  const matchedKeywords = extractGoalKeywords(goalTitle ?? undefined, params.keywords);

  let matchedItemCount = 0;
  let plannedMinutes = 0;
  let completedMinutes = 0;

  if (matchedKeywords.length > 0) {
    for (const item of input.schedules) {
      if (item.status === 'skipped') continue;
      const startMs = Date.parse(item.startsAt);
      const endMs = Date.parse(item.endsAt);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;

      const itemDay = dayISOInZone(item.startsAt, tz);
      if (itemDay < startDayISO || itemDay > input.dayISO) continue;

      const lowerTitle = item.title.toLowerCase();
      const titleMatch =
        (goalTitle && lowerTitle.includes(goalTitle.trim().toLowerCase())) ||
        matchedKeywords.some((kw) => lowerTitle.includes(kw));
      if (!titleMatch) continue;

      const durationMinutes = Math.round((endMs - startMs) / 60_000);
      matchedItemCount += 1;
      plannedMinutes += durationMinutes;
      if (item.status === 'completed') {
        completedMinutes += durationMinutes;
      }
    }
  }

  const completionRatio =
    plannedMinutes > 0 ? Number((completedMinutes / plannedMinutes).toFixed(4)) : 0;

  let assessment: GoalPaceAssessment = 'no_data';
  if (plannedMinutes > 0) {
    if (completionRatio >= 0.75) assessment = 'on_track';
    else if (completionRatio >= 0.5) assessment = 'slightly_behind';
    else assessment = 'behind';
  }

  const rawDeadline = params.deadlineISO ?? matchedGoal?.deadlineISO;
  const deadlineDay = rawDeadline ? normalizeDayInput(rawDeadline, tz) : null;
  const weeklyTargetMinutes =
    params.weeklyTargetMinutes !== undefined
      ? params.weeklyTargetMinutes
      : (matchedGoal?.weeklyTargetMinutes ?? null);
  const totalRequiredHoursEstimate =
    params.totalRequiredHoursEstimate !== undefined ? params.totalRequiredHoursEstimate : null;

  let feasibility: GoalFeasibilitySummary | null = null;
  const adjustmentOptions: string[] = [];

  if (
    deadlineDay !== null ||
    weeklyTargetMinutes !== null ||
    totalRequiredHoursEstimate !== null
  ) {
    const rawDaysDiff = deadlineDay !== null ? diffDaysISO(input.dayISO, deadlineDay) : null;
    const daysRemaining = rawDaysDiff !== null ? Math.max(0, rawDaysDiff) : null;
    const weeksRemaining =
      daysRemaining !== null ? Number((daysRemaining / 7).toFixed(2)) : null;
    const totalRequiredMinutes =
      totalRequiredHoursEstimate !== null ? Math.round(totalRequiredHoursEstimate * 60) : null;

    const projectedMinutesAtCurrentTarget =
      weeklyTargetMinutes !== null && daysRemaining !== null
        ? Math.round(weeklyTargetMinutes * (daysRemaining / 7))
        : null;

    const requiredWeeklyMinutes =
      totalRequiredMinutes !== null && daysRemaining !== null
        ? daysRemaining > 0
          ? Math.ceil(totalRequiredMinutes / (daysRemaining / 7))
          : totalRequiredMinutes
        : null;

    const requiredDailyMinutes =
      totalRequiredMinutes !== null && daysRemaining !== null
        ? daysRemaining > 0
          ? Math.ceil(totalRequiredMinutes / daysRemaining)
          : totalRequiredMinutes
        : null;

    const deficitMinutes =
      projectedMinutesAtCurrentTarget !== null && totalRequiredMinutes !== null
        ? projectedMinutesAtCurrentTarget - totalRequiredMinutes
        : null;

    let isFeasible: boolean | null = null;
    if (totalRequiredMinutes !== null && daysRemaining !== null) {
      if (daysRemaining === 0 && totalRequiredMinutes > 0) {
        isFeasible = false;
      } else if (projectedMinutesAtCurrentTarget !== null) {
        isFeasible = projectedMinutesAtCurrentTarget >= totalRequiredMinutes;
      } else if (requiredDailyMinutes !== null) {
        isFeasible = requiredDailyMinutes <= 480;
      }
    }

    const extendedDeadlineISO =
      weeklyTargetMinutes !== null &&
      weeklyTargetMinutes > 0 &&
      totalRequiredMinutes !== null &&
      isFeasible === false
        ? addDaysISO(input.dayISO, Math.ceil((totalRequiredMinutes / weeklyTargetMinutes) * 7))
        : null;

    feasibility = {
      deadlineISO: deadlineDay,
      daysRemaining,
      weeksRemaining,
      weeklyTargetMinutes,
      totalRequiredHoursEstimate,
      totalRequiredMinutes,
      projectedMinutesAtCurrentTarget,
      requiredWeeklyMinutes,
      requiredDailyMinutes,
      deficitMinutes,
      isFeasible,
      extendedDeadlineISO,
    };

    if (isFeasible === false) {
      if (requiredWeeklyMinutes !== null && requiredDailyMinutes !== null && deadlineDay) {
        adjustmentOptions.push(
          `${deadlineDay} 마감을 지키려면 주당 투자 시간을 ${requiredWeeklyMinutes}분(하루 약 ${requiredDailyMinutes}분)으로 늘려야 합니다.`,
        );
      }
      if (extendedDeadlineISO && weeklyTargetMinutes !== null) {
        adjustmentOptions.push(
          `주당 ${weeklyTargetMinutes}분을 유지한다면 목표 마감일을 ${extendedDeadlineISO}로 조정하는 현실적인 대안이 있습니다.`,
        );
      }
      if (projectedMinutesAtCurrentTarget !== null && projectedMinutesAtCurrentTarget > 0) {
        const feasibleHours = Math.round((projectedMinutesAtCurrentTarget / 60) * 10) / 10;
        adjustmentOptions.push(
          `현재 페이스 기준 가용 시간은 약 ${feasibleHours}시간이므로 목표 범위를 핵심 마일스톤 위주로 축소할 수 있습니다.`,
        );
      }
    } else if (isFeasible === true && weeklyTargetMinutes !== null && projectedMinutesAtCurrentTarget !== null) {
      adjustmentOptions.push(
        `현재 주당 ${weeklyTargetMinutes}분 계획이면 마감 전까지 총 ${Math.round((projectedMinutesAtCurrentTarget / 60) * 10) / 10}시간 확보가 가능해 현실적입니다.`,
      );
    }
  }

  if (assessment === 'behind') {
    adjustmentOptions.push(
      `최근 ${lookbackDays}일 완료율이 ${Math.round(completionRatio * 100)}%입니다. 한 번의 세션 길이를 25~45분 단위로 줄여 실행 장벽을 낮춰보세요.`,
    );
    adjustmentOptions.push(
      '빈 시간 슬롯에 소규모 복습 블록을 재배치하거나 주간 목표 분량을 잠시 낮추는 것을 고려해보세요.',
    );
  } else if (assessment === 'slightly_behind') {
    adjustmentOptions.push(
      `최근 ${lookbackDays}일 완료율이 ${Math.round(completionRatio * 100)}%로 조금 밀렸습니다. 집중도가 높은 시간대에 1~2개 블록을 추가 배치하면 따라잡을 수 있습니다.`,
    );
  } else if (assessment === 'on_track') {
    adjustmentOptions.push(
      `최근 ${lookbackDays}일 완료율이 ${Math.round(completionRatio * 100)}%로 순조롭게 진행 중입니다. 현재 리듬을 유지하세요.`,
    );
  } else if (adjustmentOptions.length === 0) {
    adjustmentOptions.push(
      '최근 14일 내 매칭되는 일정 기록이 없습니다. 작은 25분 시작 블록을 먼저 배치해 페이스를 측정해보세요.',
    );
  }

  return {
    goalId: matchedGoal?.id ?? params.goalId ?? null,
    goalTitle,
    matchedKeywords,
    lookbackDays,
    matchedItemCount,
    plannedMinutes,
    completedMinutes,
    completionRatio,
    assessment,
    feasibility,
    adjustmentOptions,
  };
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export type ScheduleConflict = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
};

export function findScheduleConflicts(
  schedules: AssistantScheduleItem[],
  proposed: { startsAt: string; endsAt: string },
  opts?: { ignoreId?: string },
): ScheduleConflict[] {
  const start = Date.parse(proposed.startsAt);
  const end = Date.parse(proposed.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];

  const conflicts: ScheduleConflict[] = [];
  for (const item of schedules) {
    if (opts?.ignoreId && item.id === opts.ignoreId) continue;
    if (item.status === 'skipped') continue;
    const s = Date.parse(item.startsAt);
    const e = Date.parse(item.endsAt);
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    if (overlaps(start, end, s, e)) {
      conflicts.push({
        id: item.id,
        title: item.title,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
      });
    }
  }
  return conflicts;
}

export function summarizeScheduleConflicts(conflicts: ScheduleConflict[]): string {
  if (conflicts.length === 0) return '';
  if (conflicts.length === 1) return `"${conflicts[0].title}"와(과) 시간이 겹쳐요.`;
  return `${conflicts.length}개 일정과 시간이 겹쳐요. 예: "${conflicts[0].title}"`;
}
