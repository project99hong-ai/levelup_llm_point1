import type { ScheduleItem } from './schedule.ts';
import {
  LIFE_THEMES,
  normalizeTheme,
  themeLabel,
  type LifeTheme,
} from './lifeTheme.ts';
import { parseDayParts, weekStartMondayISO } from './weeklyCheck.ts';

export type ThemeMinutes = Record<LifeTheme, number>;

export function emptyThemeMinutes(): ThemeMinutes {
  return { body: 0, mind: 0, spirit: 0, bond: 0, life: 0 };
}

export function durationMinutes(item: ScheduleItem): number {
  if (item.status === 'skipped') return 0;
  const ms = new Date(item.endsAt).getTime() - new Date(item.startsAt).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.round(ms / 60_000);
}

export function accumulateThemeMinutes(items: ScheduleItem[]): ThemeMinutes {
  const out = emptyThemeMinutes();
  for (const item of items) {
    const mins = durationMinutes(item);
    if (mins <= 0) continue;
    const theme = normalizeTheme(item.category);
    out[theme] += mins;
  }
  return out;
}

function accumulateThemeMinutesWithin(items: ScheduleItem[], start: Date, end: Date): ThemeMinutes {
  const out = emptyThemeMinutes();
  for (const item of items) {
    if (item.status === 'skipped') continue;
    const from = Math.max(Date.parse(item.startsAt), start.getTime());
    const until = Math.min(Date.parse(item.endsAt), end.getTime());
    if (Number.isFinite(from) && Number.isFinite(until) && until > from) {
      out[normalizeTheme(item.category)] += Math.round((until - from) / 60_000);
    }
  }
  return out;
}

export function themeMinutesForDay(items: ScheduleItem[], dayISO: string): ThemeMinutes {
  const { date } = parseDayParts(dayISO);
  const end = new Date(date);
  end.setDate(end.getDate() + 1);
  return accumulateThemeMinutesWithin(items, date, end);
}

export function themeMinutesForWeek(items: ScheduleItem[], dayISO: string): ThemeMinutes {
  const start = weekStartMondayISO(dayISO);
  const { date } = parseDayParts(start);
  const end = new Date(date);
  end.setDate(end.getDate() + 7);
  return accumulateThemeMinutesWithin(items, date, end);
}

export function themeMinutesForMonth(items: ScheduleItem[], dayISO: string): ThemeMinutes {
  const { y, m } = parseDayParts(dayISO);
  return accumulateThemeMinutesWithin(items, new Date(y, m - 1, 1), new Date(y, m, 1));
}

export function totalMinutes(map: ThemeMinutes): number {
  return LIFE_THEMES.reduce((sum, t) => sum + map[t], 0);
}

export function topThemes(map: ThemeMinutes, limit = 3): { theme: LifeTheme; minutes: number; share: number }[] {
  const total = totalMinutes(map);
  return [...LIFE_THEMES]
    .map((theme) => ({
      theme,
      minutes: map[theme],
      share: total === 0 ? 0 : map[theme] / total,
    }))
    .filter((row) => row.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, limit);
}

export function formatMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h <= 0) return `${m}분`;
  if (m === 0) return `${h}시간`;
  return `${h}시간 ${m}분`;
}

export function explainThemeBalance(map: ThemeMinutes, periodLabel: string): string {
  const total = totalMinutes(map);
  if (total === 0) {
    return `${periodLabel}에 기록된 일정 시간이 아직 없어요. 일정을 넣으면 테마별 시간을 알려드릴게요.`;
  }
  const ranked = topThemes(map, 5);
  const lines = ranked.map(
    (row) => `· ${themeLabel(row.theme)} ${formatMinutes(row.minutes)} (${Math.round(row.share * 100)}%)`,
  );
  const top = ranked[0];
  const tip =
    top.theme === 'mind' && top.share >= 0.5
      ? 'Mind 테마에 시간이 많이 몰려 있어요!'
      : top.theme === 'body' && top.share >= 0.45
        ? 'Body 활동이 잘 채워져 있어요. 이 페이스를 유지해 보세요.'
        : top.theme === 'spirit' && top.share < 0.1
          ? 'Spirit 비중이 작아요. 짧은 회고만 넣어도 도움이 돼요.'
          : '가장 많이 쓴 테마를 기준으로 한 주를 돌아보면 좋아요.';
  return `${periodLabel} 테마 시간 (총 ${formatMinutes(total)})\n${lines.join('\n')}\n\n${tip}`;
}
