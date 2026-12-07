import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completionStreak,
  outcomeBreakdown,
  overrunReport,
  plannedVsDone,
  weekdayBandHeatmap,
  weeklyTrend,
} from './dashboardStats.ts';
import { createScheduleItem, type ScheduleItem } from './schedule.ts';

function at(day: number, hour: number, minute = 0): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

function item(day: number, patch: Partial<ScheduleItem> = {}, hour = 9): ScheduleItem {
  return {
    ...createScheduleItem({
      title: 'x',
      kind: 'event',
      category: 'life',
      startsAt: at(day, hour),
      endsAt: at(day, hour + 1),
    }),
    ...patch,
  };
}

function done(day: number, completedAt: string, patch: Partial<ScheduleItem> = {}, hour = 9): ScheduleItem {
  return item(day, { status: 'completed', completedAt, ...patch }, hour);
}

// 2026-12-09 is a Wednesday; "now" is 12:00 that day.
const TODAY = '2026-12-09';
const NOW = at(9, 12);

test('outcomeBreakdown classifies by completion time and whether the end has passed', () => {
  const items = [
    done(9, at(9, 10)),
    done(9, at(9, 11)),
    item(9),
    item(9, {}, 15),
    item(9, { status: 'skipped' }),
    item(1),
  ];
  assert.deepEqual(outcomeBreakdown(items, [TODAY], NOW), {
    onTime: 1,
    late: 1,
    missed: 1,
    skipped: 1,
    upcoming: 1,
  });
});

test('overrunReport averages minutes past the end and names the most frequent theme', () => {
  const items = [
    done(9, at(9, 10, 30), { category: 'mind' }),
    done(8, at(8, 11), { category: 'mind' }),
    done(8, at(8, 10, 30), { category: 'body' }),
    done(8, at(8, 10)),
  ];
  assert.deepEqual(overrunReport(items, ['2026-12-08', TODAY]), { count: 3, avgMinutes: 40, topTheme: 'mind' });
  assert.deepEqual(overrunReport([], [TODAY]), { count: 0, avgMinutes: 0, topTheme: null });
});

test('weekdayBandHeatmap buckets due items by weekday and 6-hour band', () => {
  const items = [
    done(7, at(7, 10)),
    item(7),
    item(8, {}, 20),
    item(9, {}, 15),
    item(1),
  ];
  const grid = weekdayBandHeatmap(items, TODAY, NOW, 7);
  assert.deepEqual(grid[0][1], { due: 2, completed: 1 });
  assert.deepEqual(grid[1][3], { due: 1, completed: 0 });
  assert.deepEqual(grid[2][2], { due: 0, completed: 0 });
  assert.deepEqual(grid[0][0], { due: 0, completed: 0 });
});

test('completionStreak skips empty days and does not break on an unfinished today', () => {
  const items = [
    done(1, at(1, 10)),
    done(2, at(2, 10)),
    done(3, at(3, 10)),
    item(4),
    done(6, at(6, 10)),
    done(8, at(8, 10)),
    item(9),
  ];
  assert.deepEqual(completionStreak(items, TODAY, NOW), { current: 2, best: 3 });
});

test('completionStreak counts today once it qualifies', () => {
  const items = [done(8, at(8, 10)), done(9, at(9, 10)), item(9, {}, 15)];
  assert.deepEqual(completionStreak(items, TODAY, NOW), { current: 2, best: 2 });
});

test('plannedVsDone sums planned and completed minutes by theme, excluding skipped', () => {
  const items = [
    done(9, at(9, 10), { category: 'body' }),
    item(9, { category: 'body' }, 15),
    item(9, { category: 'mind', status: 'skipped' }),
  ];
  const out = plannedVsDone(items, [TODAY]);
  assert.deepEqual(out.body, { planned: 120, done: 60 });
  assert.deepEqual(out.mind, { planned: 0, done: 0 });
});

test('weeklyTrend returns Monday-start weeks oldest first, current week up to today', () => {
  const items = [
    done(1, at(1, 10)),
    item(2),
    done(7, at(7, 10)),
    item(9, {}, 15),
    item(11),
  ];
  const trend = weeklyTrend(items, TODAY, NOW, 2);
  assert.deepEqual(
    trend.map((w) => [w.weekStartISO, w.due, w.completed, w.rate]),
    [
      ['2026-11-30', 2, 1, 0.5],
      ['2026-12-07', 1, 1, 1],
    ],
  );
});
