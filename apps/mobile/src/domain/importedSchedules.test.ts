import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeImportedSchedules } from './importedSchedules.ts';
import type { ScheduleItem } from './schedule.ts';

function item(id: string, source: ScheduleItem['source'], extra: Partial<ScheduleItem> = {}): ScheduleItem {
  return {
    id,
    title: id,
    kind: 'event',
    category: 'life',
    startsAt: '2026-12-08T06:00:00.000Z',
    endsAt: '2026-12-08T07:00:00.000Z',
    status: 'pending',
    completedAt: null,
    source,
    ...extra,
  };
}

test('replaces old items of the same source and keeps completion', () => {
  const done = item('device_42', 'device', { status: 'completed', completedAt: '2026-12-08T07:00:00.000Z' });
  const merged = mergeImportedSchedules(
    [item('sch_1', 'local'), done, item('device_old', 'device')],
    [item('device_42', 'device', { title: '치과' })],
    'device',
  );
  assert.deepEqual(
    merged.map((x) => x.id),
    ['sch_1', 'device_42'],
  );
  assert.equal(merged[1].status, 'completed');
  assert.equal(merged[1].completedAt, '2026-12-08T07:00:00.000Z');
  assert.equal(merged[1].title, '치과');
});

test('leaves items of the other import source untouched', () => {
  const merged = mergeImportedSchedules(
    [item('device_1', 'device', { title: 'A', startsAt: '2026-12-09T01:00:00.000Z' }), item('google_old', 'google')],
    [item('google_new', 'google')],
    'google',
  );
  assert.deepEqual(
    merged.map((x) => x.id),
    ['device_1', 'google_new'],
  );
});

test('drops device items that duplicate a Google event, whichever is imported first', () => {
  const google = item('google_9', 'google', { title: '팀 회의' });
  const device = item('device_9', 'device', { title: '팀 회의' });
  assert.deepEqual(
    mergeImportedSchedules([device], [google], 'google').map((x) => x.id),
    ['google_9'],
  );
  assert.deepEqual(
    mergeImportedSchedules([google], [device], 'device').map((x) => x.id),
    ['google_9'],
  );
});
