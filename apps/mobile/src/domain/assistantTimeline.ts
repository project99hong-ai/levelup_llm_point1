import { parseAssistantIntent } from './assistantIntent.ts';
import type { ScheduleItem } from './schedule.ts';

type ScheduleRow = { type: 'schedule'; id: string; startsAt: string };
type FreeRow = { type: 'free'; startHM: string; endHM: string; startsAt: string; minutes: number };

export type AssistantTimeline = {
  rows: (ScheduleRow | FreeRow)[];
  needsReview: ScheduleItem[];
};

export function isTodayBriefing(text: string): boolean {
  if (parseAssistantIntent(text).type !== 'today' && !/오늘.*브리핑/.test(text)) return false;
  return !/추가|넣어|만들|생성|잡아|취소|삭제|수정|변경|옮겨/.test(text);
}

function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function buildAssistantTimeline(
  items: ScheduleItem[],
  dayISO: string,
  now: Date,
): AssistantTimeline {
  const [year, month, day] = dayISO.split('-').map(Number);
  const dayStart = new Date(year, month - 1, day).getTime();
  const dayEnd = new Date(year, month - 1, day + 1).getTime();
  const schedules = items.filter((item) => {
    const start = Date.parse(item.startsAt);
    const end = Date.parse(item.endsAt);
    return item.status !== 'skipped' && Number.isFinite(start) && Number.isFinite(end) &&
      start < dayEnd && end > dayStart;
  }).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const rows: AssistantTimeline['rows'] = schedules.map((item) => ({
    type: 'schedule', id: item.id, startsAt: new Date(Math.max(dayStart, Date.parse(item.startsAt))).toISOString(),
  }));
  const needsReview = schedules.filter((item) =>
    item.status !== 'completed' &&
    Number.isFinite(Date.parse(item.endsAt)) && Date.parse(item.endsAt) < now.getTime(),
  );
  const start = new Date(year, month - 1, day, 8).getTime();
  const end = new Date(year, month - 1, day, 22).getTime();
  let cursor = Math.max(start, Math.ceil(now.getTime() / 60_000) * 60_000);

  function addFree(until: number) {
    const minutes = Math.floor((until - cursor) / 60_000);
    if (minutes >= 30) {
      const from = new Date(cursor);
      rows.push({ type: 'free', startsAt: from.toISOString(), startHM: clock(from), endHM: clock(new Date(until)), minutes });
    }
  }

  if (Number.isFinite(start) && Number.isFinite(end) && cursor < end) {
    for (const item of schedules) {
      const itemStart = Date.parse(item.startsAt);
      const itemEnd = Date.parse(item.endsAt);
      if (!Number.isFinite(itemStart) || !Number.isFinite(itemEnd) || itemEnd <= cursor || itemStart >= end) continue;
      if (itemStart > cursor) addFree(Math.min(itemStart, end));
      cursor = Math.max(cursor, itemEnd);
      if (cursor >= end) break;
    }
    if (cursor < end) addFree(end);
  }
  rows.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return { rows, needsReview };
}
