import { classifyTheme } from './lifeTheme.ts';
import type { ScheduleItem } from './schedule.ts';

const IMPORT_DAYS = 14;

export type DeviceEvent = {
  id: string;
  title: string;
  startDate: string | Date;
  endDate: string | Date;
};

function toISO(value: string | Date): string | null {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function deviceImportWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + IMPORT_DAYS);
  return { start, end };
}

export function mapDeviceEvents(events: DeviceEvent[]): ScheduleItem[] {
  const items: ScheduleItem[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    const startsAt = toISO(event.startDate);
    if (!startsAt) continue;
    let id = `device_${event.id}`;
    // Recurring events share one id across instances.
    if (seen.has(id)) id = `${id}_${startsAt}`;
    seen.add(id);
    const title = event.title.trim() || '제목 없음';
    items.push({
      id,
      title,
      kind: 'event',
      category: classifyTheme(title),
      startsAt,
      endsAt: toISO(event.endDate) ?? startsAt,
      status: 'pending',
      completedAt: null,
      source: 'device',
    });
  }
  return items;
}
