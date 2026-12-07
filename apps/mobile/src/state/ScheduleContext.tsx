import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { registerSyncApplier } from '../api/syncApply';
import { scheduleSyncDebounced } from '../api/syncBus';
import {
  CreateScheduleInput,
  ScheduleItem,
  SchedulePatch,
  createScheduleItem,
  toggleComplete,
  updateScheduleItem,
} from '../domain/schedule';
import { mergeImportedSchedules } from '../domain/importedSchedules';
import { todayProgress } from '../domain/progress';
import { rescheduleUpcomingReminders } from '../notifications/scheduleNotifications';
import { createAsyncScheduleRepository } from '../storage/scheduleStore';

type ScheduleContextValue = {
  items: ScheduleItem[];
  dayISO: string;
  setDayISO: (day: string) => void;
  add: (input: CreateScheduleInput) => Promise<void>;
  addMany: (inputs: CreateScheduleInput[]) => Promise<ScheduleItem[]>;
  toggle: (id: string) => Promise<ScheduleItem | undefined>;
  update: (id: string, patch: SchedulePatch) => Promise<void>;
  remove: (id: string) => Promise<void>;
  replaceImported: (source: 'device' | 'google', imported: ScheduleItem[]) => Promise<void>;
  progress: ReturnType<typeof todayProgress>;
  ready: boolean;
};

const ScheduleContext = createContext<ScheduleContextValue | null>(null);
const repo = createAsyncScheduleRepository();

function localDayISO(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localISOAt(dayISO: string, hour: number, minute: number): string {
  const [year, month, day] = dayISO.split('-').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function sampleDayItems(dayISO: string): ScheduleItem[] {
  return [
    createScheduleItem({
      title: 'Gym',
      kind: 'event',
      startsAt: localISOAt(dayISO, 7, 0),
      endsAt: localISOAt(dayISO, 8, 0),
    }),
    createScheduleItem({
      title: 'Breakfast',
      kind: 'event',
      startsAt: localISOAt(dayISO, 8, 30),
      endsAt: localISOAt(dayISO, 9, 0),
    }),
    createScheduleItem({
      title: 'Meeting notes',
      kind: 'task',
      startsAt: localISOAt(dayISO, 14, 0),
      endsAt: localISOAt(dayISO, 15, 0),
    }),
  ];
}

export function ScheduleProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [dayISO, setDayISO] = useState(localDayISO);
  const [ready, setReady] = useState(false);
  const saveChain = useRef<Promise<void | undefined>>(Promise.resolve());

  useEffect(() => {
    return registerSyncApplier('schedules', (data) => {
      if (!Array.isArray(data)) return;
      const next = data as ScheduleItem[];
      setItems(next);
      void rescheduleUpcomingReminders(next);
    });
  }, []);

  useEffect(() => {
    (async () => {
      let nextItems: ScheduleItem[] = [];
      try {
        const loaded = await repo.load();
        if (loaded.length === 0) {
          nextItems = sampleDayItems(localDayISO());
          await repo.save(nextItems);
        } else {
          nextItems = loaded;
        }
        setItems(nextItems);
      } catch {
        nextItems = [];
        setItems([]);
      } finally {
        setReady(true);
        void rescheduleUpcomingReminders(nextItems);
      }
    })();
  }, []);

  const persistFrom = useCallback(async (updater: (prev: ScheduleItem[]) => ScheduleItem[]) => {
    let previous: ScheduleItem[] = [];
    const next = await new Promise<ScheduleItem[]>((resolve) => {
      setItems((prev) => {
        previous = prev;
        const updated = updater(prev);
        resolve(updated);
        return updated;
      });
    });
    let saved = true;
    saveChain.current = saveChain.current.then(() => repo.save(next)).catch(() => {
      saved = false;
    });
    await saveChain.current;
    if (!saved) {
      setItems((current) => current === next ? previous : current);
      throw new Error('일정을 저장하지 못했어요.');
    }
    scheduleSyncDebounced();
    void rescheduleUpcomingReminders(next);
    return next;
  }, []);

  const add = useCallback(
    async (input: CreateScheduleInput) => {
      const item = createScheduleItem(input);
      await persistFrom((prev) => [...prev, item]);
    },
    [persistFrom],
  );

  const addMany = useCallback(
    async (inputs: CreateScheduleInput[]) => {
      if (inputs.length === 0) return [];
      const created = inputs.map((input) => createScheduleItem(input));
      await persistFrom((prev) => [...prev, ...created]);
      return created;
    },
    [persistFrom],
  );

  const toggle = useCallback(
    async (id: string) => {
      const next = await persistFrom((prev) => prev.map((item) => (item.id === id ? toggleComplete(item) : item)));
      return next.find((item) => item.id === id);
    },
    [persistFrom],
  );

  const update = useCallback(
    async (id: string, patch: SchedulePatch) => {
      await persistFrom((prev) => prev.map((item) => (item.id === id ? updateScheduleItem(item, patch) : item)));
    },
    [persistFrom],
  );

  const remove = useCallback(
    async (id: string) => {
      await persistFrom((prev) => prev.filter((item) => item.id !== id));
    },
    [persistFrom],
  );

  const replaceImported = useCallback(
    async (source: 'device' | 'google', imported: ScheduleItem[]) => {
      await persistFrom((prev) => mergeImportedSchedules(prev, imported, source));
    },
    [persistFrom],
  );

  const progress = useMemo(() => todayProgress(items, dayISO), [items, dayISO]);
  const value = useMemo(
    () => ({ items, dayISO, setDayISO, add, addMany, toggle, update, remove, replaceImported, progress, ready }),
    [items, dayISO, add, addMany, toggle, update, remove, replaceImported, progress, ready],
  );

  return <ScheduleContext.Provider value={value}>{children}</ScheduleContext.Provider>;
}

export function useSchedule() {
  const ctx = useContext(ScheduleContext);
  if (!ctx) throw new Error('useSchedule requires ScheduleProvider');
  return ctx;
}
