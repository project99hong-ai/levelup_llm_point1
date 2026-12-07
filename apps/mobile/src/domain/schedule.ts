import { classifyTheme, normalizeTheme, type LifeTheme } from './lifeTheme.ts';

export type ScheduleKind = 'event' | 'task';
export type ScheduleCategory = LifeTheme;
export type ScheduleStatus = 'pending' | 'in_progress' | 'completed' | 'partial' | 'missed' | 'skipped';

export type ScheduleItem = {
  id: string;
  title: string;
  kind: ScheduleKind;
  category: ScheduleCategory;
  startsAt: string;
  endsAt: string;
  status: ScheduleStatus;
  completedAt: string | null;
  /** Set after a successful Google Calendar export (idempotency). */
  googleEventId?: string;
  source?: 'google' | 'local' | 'device';
  place?: string;
  people?: string;
  notes?: string;
};

export type CreateScheduleInput = {
  title: string;
  kind: ScheduleKind;
  category?: ScheduleCategory;
  startsAt: string;
  endsAt: string;
  place?: string;
  people?: string;
  notes?: string;
};

function newId(): string {
  return `sch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function dayKeyFromInstant(iso: string): string {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createScheduleItem(input: CreateScheduleInput): ScheduleItem {
  const title = input.title.trim();
  return {
    id: newId(),
    title,
    kind: input.kind,
    category: input.category ? normalizeTheme(input.category) : classifyTheme(title),
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    status: 'pending',
    completedAt: null,
    ...(input.place !== undefined ? { place: input.place } : {}),
    ...(input.people !== undefined ? { people: input.people } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
  };
}

export type SchedulePatch = Partial<
  Pick<ScheduleItem, 'title' | 'category' | 'startsAt' | 'endsAt' | 'place' | 'notes'>
>;

/** Apply edits; status/completion are kept. Blank place/notes are removed. */
export function updateScheduleItem(item: ScheduleItem, patch: SchedulePatch): ScheduleItem {
  const next: ScheduleItem = { ...item, ...patch };
  if (patch.title !== undefined) next.title = patch.title.trim() || item.title;
  if (patch.category !== undefined) next.category = normalizeTheme(patch.category);
  for (const key of ['place', 'notes'] as const) {
    if (patch[key] !== undefined && !patch[key]?.trim()) delete next[key];
  }
  return next;
}

export function schedulesForDay(items: ScheduleItem[], dayISO: string): ScheduleItem[] {
  return items
    .filter((item) => dayKeyFromInstant(item.startsAt) === dayISO)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export function schedulesOverlappingDay(items: ScheduleItem[], dayISO: string): ScheduleItem[] {
  const [year, month, day] = dayISO.split('-').map(Number);
  const start = new Date(year, month - 1, day).getTime();
  const end = new Date(year, month - 1, day + 1).getTime();
  return items.filter((item) => Date.parse(item.startsAt) < end && Date.parse(item.endsAt) > start)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export function toggleComplete(item: ScheduleItem, atISO: string = new Date().toISOString()): ScheduleItem {
  if (item.status === 'completed') {
    return { ...item, status: 'pending', completedAt: null };
  }
  return { ...item, status: 'completed', completedAt: atISO };
}
