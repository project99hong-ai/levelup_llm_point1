import { classifyTheme } from './lifeTheme.ts';
import type { ScheduleItem } from './schedule.ts';

export type GoogleApiEvent = {
  id?: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
};

function eventInstant(point?: { dateTime?: string; date?: string }): string | null {
  if (!point) return null;
  if (point.dateTime) {
    const ms = Date.parse(point.dateTime);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  const match = point.date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toISOString();
}

/** Maps Calendar API events from any of the account's calendars; shared events appear once. */
export function mapGoogleApiEvents(events: GoogleApiEvent[]): ScheduleItem[] {
  const items: ScheduleItem[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (!event.id || event.status === 'cancelled') continue;
    const startsAt = eventInstant(event.start);
    if (!startsAt) continue;
    const id = `google_${event.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const title = event.summary?.trim() || '제목 없음';
    items.push({
      id,
      title,
      kind: 'event',
      category: classifyTheme(title),
      startsAt,
      endsAt: eventInstant(event.end) ?? startsAt,
      status: 'pending',
      completedAt: null,
      source: 'google',
    });
  }
  return items;
}
