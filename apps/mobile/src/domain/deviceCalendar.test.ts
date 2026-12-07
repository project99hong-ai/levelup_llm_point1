import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceImportWindow, mapDeviceEvents } from './deviceCalendar.ts';

test('mapDeviceEvents converts events into pending device schedules', () => {
  const [item] = mapDeviceEvents([
    { id: '42', title: '  치과 예약 ', startDate: '2026-12-08T06:00:00.000Z', endDate: '2026-12-08T07:00:00.000Z' },
  ]);
  assert.equal(item.id, 'device_42');
  assert.equal(item.title, '치과 예약');
  assert.equal(item.source, 'device');
  assert.equal(item.status, 'pending');
  assert.equal(item.startsAt, '2026-12-08T06:00:00.000Z');
  assert.equal(item.endsAt, '2026-12-08T07:00:00.000Z');
});

test('mapDeviceEvents accepts Date values, names untitled events and skips invalid dates', () => {
  const items = mapDeviceEvents([
    { id: 'a', title: '', startDate: new Date('2026-12-08T01:00:00.000Z'), endDate: new Date('2026-12-08T02:00:00.000Z') },
    { id: 'b', title: 'broken', startDate: 'nope', endDate: 'nope' },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '제목 없음');
  assert.equal(items[0].startsAt, '2026-12-08T01:00:00.000Z');
});

test('mapDeviceEvents drops duplicate ids from recurring instances', () => {
  const items = mapDeviceEvents([
    { id: 'r', title: '운동', startDate: '2026-12-08T01:00:00.000Z', endDate: '2026-12-08T02:00:00.000Z' },
    { id: 'r', title: '운동', startDate: '2026-12-09T01:00:00.000Z', endDate: '2026-12-09T02:00:00.000Z' },
  ]);
  assert.deepEqual(
    items.map((item) => item.id),
    ['device_r', 'device_r_2026-12-09T01:00:00.000Z'],
  );
});

test('deviceImportWindow spans 14 days from the start of today', () => {
  const { start, end } = deviceImportWindow(new Date(2026, 11, 7, 15, 30));
  assert.equal(start.getTime(), new Date(2026, 11, 7).getTime());
  assert.equal(end.getTime(), new Date(2026, 11, 21).getTime());
});
