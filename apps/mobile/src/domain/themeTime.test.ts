import assert from 'node:assert/strict';
import test from 'node:test';

import { createScheduleItem } from './schedule.ts';
import {
  explainThemeBalance,
  themeMinutesForDay,
  themeMinutesForWeek,
  totalMinutes,
} from './themeTime.ts';

function at(day: string, hour: number, minute = 0): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute, 0, 0).toISOString();
}

test('themeMinutesForDay sums durations by classified category', () => {
  const day = '2025-12-08';
  const items = [
    createScheduleItem({
      title: '헬스',
      kind: 'event',
      category: 'body',
      startsAt: at(day, 7),
      endsAt: at(day, 8),
    }),
    createScheduleItem({
      title: '미팅',
      kind: 'event',
      category: 'mind',
      startsAt: at(day, 10),
      endsAt: at(day, 11, 30),
    }),
  ];
  const map = themeMinutesForDay(items, day);
  assert.equal(map.body, 60);
  assert.equal(map.mind, 90);
  assert.equal(totalMinutes(map), 150);
});

test('multi-day events only contribute the overlap with the selected day and week', () => {
  const trip = createScheduleItem({ title: '연수', kind: 'event', category: 'life', startsAt: at('2027-01-05', 14), endsAt: at('2027-01-14', 23, 59) });
  assert.equal(themeMinutesForDay([trip], '2027-01-10').life, 24 * 60);
  assert.equal(themeMinutesForWeek([trip], '2027-01-10').life, 5 * 24 * 60 + 10 * 60);
  assert.equal(themeMinutesForWeek([trip], '2027-01-13').life, 4 * 24 * 60 - 1);
});

test('themeMinutesForWeek spans Monday week and explainThemeBalance talks', () => {
  // 2025-12-08 is Monday
  const items = [
    createScheduleItem({
      title: '산책',
      kind: 'event',
      category: 'body',
      startsAt: at('2025-12-08', 18),
      endsAt: at('2025-12-08', 19),
    }),
    createScheduleItem({
      title: '코딩',
      kind: 'event',
      category: 'mind',
      startsAt: at('2025-12-10', 9),
      endsAt: at('2025-12-10', 12),
    }),
  ];
  const week = themeMinutesForWeek(items, '2025-12-10');
  assert.equal(week.body, 60);
  assert.equal(week.mind, 180);
  const text = explainThemeBalance(week, '이번 주');
  assert.match(text, /Mind/);
  assert.match(text, /Body/);
  assert.match(text, /Mind 테마에 시간이 많이 몰려 있어요!/);
});
