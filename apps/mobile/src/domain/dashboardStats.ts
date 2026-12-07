import { LIFE_THEMES, normalizeTheme, type LifeTheme } from './lifeTheme.ts';
import type { ScheduleItem } from './schedule.ts';
import { durationMinutes } from './themeTime.ts';
import { formatDayISO, parseDayParts, weekStartMondayISO } from './weeklyCheck.ts';

export type Outcome = 'onTime' | 'late' | 'missed' | 'skipped' | 'upcoming';

export type OutcomeBreakdown = Record<Outcome, number>;

export type OverrunReport = {
  count: number;
  avgMinutes: number;
  topTheme: LifeTheme | null;
};

export type HeatCell = { due: number; completed: number };

export const TIME_BANDS = [
  { label: '새벽', fromHour: 0 },
  { label: '오전', fromHour: 6 },
  { label: '오후', fromHour: 12 },
  { label: '저녁', fromHour: 18 },
] as const;

export const WEEKDAY_LABELS = ['월', '화', '수', '목', '금', '토', '일'] as const;

export type Streak = { current: number; best: number };

export type PlannedVsDone = Record<LifeTheme, { planned: number; done: number }>;

export type WeekTrend = { weekStartISO: string; due: number; completed: number; rate: number };

const STREAK_THRESHOLD = 0.8;

function dayOf(iso: string): string {
  return formatDayISO(new Date(iso));
}

function itemsInDays(items: ScheduleItem[], days: string[]): ScheduleItem[] {
  const set = new Set(days);
  return items.filter((i) => set.has(dayOf(i.startsAt)));
}

function addDays(dayISO: string, n: number): string {
  const d = parseDayParts(dayISO).date;
  d.setDate(d.getDate() + n);
  return formatDayISO(d);
}

function lastDays(todayISO: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(todayISO, i - count + 1));
}

export function outcomeOf(item: ScheduleItem, nowISO: string): Outcome {
  if (item.status === 'completed') {
    return item.completedAt && item.completedAt > item.endsAt ? 'late' : 'onTime';
  }
  if (item.status === 'skipped') return 'skipped';
  return item.endsAt <= nowISO ? 'missed' : 'upcoming';
}

/** Items whose result is settled: completed, or not completed after the end time passed. */
function isDue(item: ScheduleItem, nowISO: string): boolean {
  const o = outcomeOf(item, nowISO);
  return o !== 'skipped' && o !== 'upcoming';
}

export function outcomeBreakdown(items: ScheduleItem[], days: string[], nowISO: string): OutcomeBreakdown {
  const out: OutcomeBreakdown = { onTime: 0, late: 0, missed: 0, skipped: 0, upcoming: 0 };
  for (const item of itemsInDays(items, days)) out[outcomeOf(item, nowISO)] += 1;
  return out;
}

export function overrunReport(items: ScheduleItem[], days: string[]): OverrunReport {
  const byTheme = new Map<LifeTheme, number>();
  let count = 0;
  let totalMinutes = 0;
  for (const item of itemsInDays(items, days)) {
    if (item.status !== 'completed' || !item.completedAt || item.completedAt <= item.endsAt) continue;
    const mins = Math.round((new Date(item.completedAt).getTime() - new Date(item.endsAt).getTime()) / 60_000);
    count += 1;
    totalMinutes += mins;
    const theme = normalizeTheme(item.category);
    byTheme.set(theme, (byTheme.get(theme) ?? 0) + 1);
  }
  let topTheme: LifeTheme | null = null;
  for (const theme of LIFE_THEMES) {
    if ((byTheme.get(theme) ?? 0) > (topTheme ? byTheme.get(topTheme)! : 0)) topTheme = theme;
  }
  return { count, avgMinutes: count === 0 ? 0 : Math.round(totalMinutes / count), topTheme };
}

/** [weekday Mon..Sun][time band] completion counts over the last `dayCount` days. */
export function weekdayBandHeatmap(
  items: ScheduleItem[],
  todayISO: string,
  nowISO: string,
  dayCount = 28,
): HeatCell[][] {
  const grid = WEEKDAY_LABELS.map(() => TIME_BANDS.map(() => ({ due: 0, completed: 0 })));
  for (const item of itemsInDays(items, lastDays(todayISO, dayCount))) {
    if (!isDue(item, nowISO)) continue;
    const start = new Date(item.startsAt);
    const weekday = (start.getDay() + 6) % 7;
    const band = Math.floor(start.getHours() / 6);
    grid[weekday][band].due += 1;
    if (item.status === 'completed') grid[weekday][band].completed += 1;
  }
  return grid;
}

/**
 * Consecutive days with ≥80% of due items completed. Days with nothing due neither
 * count nor break the streak; today only extends it once it already qualifies.
 */
export function completionStreak(items: ScheduleItem[], todayISO: string, nowISO: string): Streak {
  const byDay = new Map<string, HeatCell>();
  let earliest = todayISO;
  for (const item of items) {
    const day = dayOf(item.startsAt);
    if (day > todayISO || !isDue(item, nowISO)) continue;
    if (day < earliest) earliest = day;
    const cell = byDay.get(day) ?? { due: 0, completed: 0 };
    cell.due += 1;
    if (item.status === 'completed') cell.completed += 1;
    byDay.set(day, cell);
  }

  const qualifies = (day: string): boolean | null => {
    const cell = byDay.get(day);
    if (!cell) return null;
    return cell.completed / cell.due >= STREAK_THRESHOLD;
  };

  let best = 0;
  let run = 0;
  for (let day = earliest; day <= todayISO; day = addDays(day, 1)) {
    const q = qualifies(day);
    if (q === null) continue;
    run = q ? run + 1 : 0;
    best = Math.max(best, run);
  }

  let current = 0;
  for (let day = todayISO; day >= earliest; day = addDays(day, -1)) {
    const q = qualifies(day);
    if (q === null) continue;
    if (!q) {
      if (day === todayISO) continue;
      break;
    }
    current += 1;
  }
  return { current, best };
}

export function plannedVsDone(items: ScheduleItem[], days: string[]): PlannedVsDone {
  const out = Object.fromEntries(LIFE_THEMES.map((t) => [t, { planned: 0, done: 0 }])) as PlannedVsDone;
  for (const item of itemsInDays(items, days)) {
    const mins = durationMinutes(item);
    if (mins <= 0) continue;
    const row = out[normalizeTheme(item.category)];
    row.planned += mins;
    if (item.status === 'completed') row.done += mins;
  }
  return out;
}

/** Completion of due items per Monday-start week, oldest first, current week last. */
export function weeklyTrend(items: ScheduleItem[], todayISO: string, nowISO: string, weeks = 4): WeekTrend[] {
  const thisMonday = weekStartMondayISO(todayISO);
  return Array.from({ length: weeks }, (_, i) => {
    const weekStartISO = addDays(thisMonday, (i - weeks + 1) * 7);
    const days = Array.from({ length: 7 }, (_, d) => addDays(weekStartISO, d)).filter((d) => d <= todayISO);
    let due = 0;
    let completed = 0;
    for (const item of itemsInDays(items, days)) {
      if (!isDue(item, nowISO)) continue;
      due += 1;
      if (item.status === 'completed') completed += 1;
    }
    return { weekStartISO, due, completed, rate: due === 0 ? 0 : completed / due };
  });
}
