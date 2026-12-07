import assert from 'node:assert/strict';
import test from 'node:test';
import { mapGoogleApiEvents } from './googleEvents.ts';

test('mapGoogleApiEvents converts timed events into pending google schedules', () => {
  const [item] = mapGoogleApiEvents([
    {
      id: 'abc',
      summary: ' 팀 회의 ',
      start: { dateTime: '2026-12-09T10:00:00+09:00' },
      end: { dateTime: '2026-12-09T11:30:00+09:00' },
    },
  ]);
  assert.equal(item.id, 'google_abc');
  assert.equal(item.title, '팀 회의');
  assert.equal(item.source, 'google');
  assert.equal(item.startsAt, '2026-12-09T01:00:00.000Z');
  assert.equal(item.endsAt, '2026-12-09T02:30:00.000Z');
});

test('mapGoogleApiEvents places all-day events at local midnight', () => {
  const [item] = mapGoogleApiEvents([{ id: 'h', summary: '휴일', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } }]);
  assert.equal(item.startsAt, new Date(2026, 11, 25).toISOString());
  assert.equal(item.endsAt, new Date(2026, 11, 26).toISOString());
});

test('mapGoogleApiEvents skips cancelled, id-less, undated and duplicate events', () => {
  const start = { dateTime: '2026-12-09T10:00:00Z' };
  const items = mapGoogleApiEvents([
    { id: 'a', status: 'cancelled', start },
    { summary: 'no id', start },
    { id: 'b' },
    { id: 'c', start },
    { id: 'c', start },
  ]);
  assert.deepEqual(
    items.map((x) => [x.id, x.title]),
    [['google_c', '제목 없음']],
  );
});
