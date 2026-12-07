import assert from 'node:assert/strict';
import test from 'node:test';
import * as schedule from './schedule.ts';
import { createScheduleItem, schedulesForDay, toggleComplete, updateScheduleItem } from './schedule.ts';

test('createScheduleItem assigns id and pending status', () => {
  const item = createScheduleItem({
    title: 'Gym',
    kind: 'event',
    category: 'life',
    startsAt: '2026-12-06T07:30:00.000Z',
    endsAt: '2026-12-06T08:30:00.000Z',
  });
  assert.ok(item.id.length > 0);
  assert.equal(item.status, 'pending');
  assert.equal(item.title, 'Gym');
});

test('schedulesForDay filters by local calendar day of startsAt', () => {
  const a = createScheduleItem({
    title: 'A',
    kind: 'event',
    category: 'mind',
    startsAt: '2026-12-06T01:00:00.000Z',
    endsAt: '2026-12-06T02:00:00.000Z',
  });
  const b = createScheduleItem({
    title: 'B',
    kind: 'task',
    category: 'life',
    startsAt: '2026-12-07T01:00:00.000Z',
    endsAt: '2026-12-07T02:00:00.000Z',
  });
  const day = schedulesForDay([a, b], '2026-12-06');
  assert.equal(day.length, 1);
  assert.equal(day[0]?.title, 'A');
});

test('a multi-day schedule appears on each overlapping local day, not after its end', () => {
  const item = createScheduleItem({ title: 'CES 연수', kind: 'event', startsAt: new Date(2027, 0, 5, 14).toISOString(), endsAt: new Date(2027, 0, 14, 23, 59).toISOString() });
  const overlapping = (schedule as Record<string, unknown>).schedulesOverlappingDay as typeof schedulesForDay;
  assert.equal(typeof overlapping, 'function');
  assert.equal(overlapping([item], '2027-01-05').length, 1);
  assert.equal(overlapping([item], '2027-01-10').length, 1);
  assert.equal(overlapping([item], '2027-01-14').length, 1);
  assert.equal(overlapping([item], '2027-01-15').length, 0);
});

test('toggleComplete flips pending to completed', () => {
  const item = createScheduleItem({
    title: 'Notes',
    kind: 'task',
    category: 'mind',
    startsAt: '2026-12-06T10:00:00.000Z',
    endsAt: '2026-12-06T10:30:00.000Z',
  });
  const done = toggleComplete(item);
  assert.equal(done.status, 'completed');
  assert.equal(toggleComplete(done).status, 'pending');
});

test('toggleComplete sets completedAt and clears it on undo', () => {
  const item = createScheduleItem({
    title: 'Notes',
    kind: 'task',
    category: 'mind',
    startsAt: '2026-12-06T10:00:00.000Z',
    endsAt: '2026-12-06T10:30:00.000Z',
  });
  assert.equal(item.completedAt, null);
  const at = '2026-12-06T12:00:00.000Z';
  const done = toggleComplete(item, at);
  assert.equal(done.status, 'completed');
  assert.equal(done.completedAt, at);
  const undone = toggleComplete(done, '2026-12-06T13:00:00.000Z');
  assert.equal(undone.status, 'pending');
  assert.equal(undone.completedAt, null);
});

test('createScheduleItem keeps place people notes', () => {
  const item = createScheduleItem({
    title: '운동',
    kind: 'event',
    category: 'body',
    startsAt: '2026-12-07T11:00:00.000Z',
    endsAt: '2026-12-07T12:00:00.000Z',
    place: '헬스장',
    people: '민수',
    notes: '',
  });
  assert.equal(item.place, '헬스장');
  assert.equal(item.people, '민수');
  assert.equal(item.notes, '');
});

test('updateScheduleItem patches fields, keeps id and status, clears blank optionals', () => {
  const item = {
    ...createScheduleItem({
      title: 'Gym',
      kind: 'event',
      category: 'body',
      startsAt: '2026-12-06T07:00:00.000Z',
      endsAt: '2026-12-06T08:00:00.000Z',
      place: '헬스장',
    }),
    status: 'completed' as const,
    completedAt: '2026-12-06T07:50:00.000Z',
  };
  const next = updateScheduleItem(item, {
    title: '  Swim ',
    category: 'spirit',
    startsAt: '2026-12-06T09:00:00.000Z',
    endsAt: '2026-12-06T10:00:00.000Z',
    place: '',
    notes: '수영복',
  });
  assert.equal(next.id, item.id);
  assert.equal(next.status, 'completed');
  assert.equal(next.title, 'Swim');
  assert.equal(next.category, 'spirit');
  assert.equal(next.startsAt, '2026-12-06T09:00:00.000Z');
  assert.equal('place' in next, false);
  assert.equal(next.notes, '수영복');
});
