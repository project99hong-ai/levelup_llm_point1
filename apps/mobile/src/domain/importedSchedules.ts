import type { ScheduleItem } from './schedule.ts';

type ImportSource = 'device' | 'google';

function sameSlotKey(item: ScheduleItem): string {
  return `${item.title}|${item.startsAt}`;
}

/**
 * Replaces previously imported items of `source` with `imported`, keeping completion of items that survive.
 * Phone calendars usually mirror the Google account, so device items duplicating a Google event are dropped.
 */
export function mergeImportedSchedules(
  existing: ScheduleItem[],
  imported: ScheduleItem[],
  source: ImportSource,
): ScheduleItem[] {
  const previous = new Map(existing.filter((item) => item.source === source).map((item) => [item.id, item]));
  const kept = existing.filter((item) => item.source !== source);
  const next = imported.map((item) => {
    const old = previous.get(item.id);
    return old ? { ...item, status: old.status, completedAt: old.completedAt } : item;
  });
  const merged = [...kept, ...next];
  const googleSlots = new Set(merged.filter((item) => item.source === 'google').map(sameSlotKey));
  return merged.filter((item) => item.source !== 'device' || !googleSlots.has(sameSlotKey(item)));
}
