import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAssistantTimeline, isTodayBriefing } from './assistantTimeline.ts';
import type { ScheduleItem } from './schedule.ts';

function item(id: string, start: string, end: string, status: ScheduleItem['status'] = 'pending'): ScheduleItem {
  return { id, title: id, kind: 'event', category: 'life', startsAt: start, endsAt: end, status, completedAt: null };
}

test('timeline sorts live schedules, includes only future free time, and marks overdue items for review', () => {
  const day = '2026-12-07';
  const now = new Date(2026, 11, 7, 14, 0);
  const local = (hour: number, minute: number) => new Date(2026, 11, 7, hour, minute).toISOString();
  const items = [
    item('study', local(15, 30), local(16, 0)),
    item('breakfast', local(8, 30), local(9, 0)),
    item('done', local(11, 0), local(12, 0), 'completed'),
    item('partial', local(12, 0), local(12, 30), 'partial'),
    item('cancelled', local(17, 0), local(18, 0), 'skipped'),
    item('tomorrow', new Date(2026, 11, 8, 9).toISOString(), new Date(2026, 11, 8, 10).toISOString()),
  ];
  const result = buildAssistantTimeline(items, day, now);
  assert.deepEqual(result.rows.filter((row) => row.type === 'schedule').map((row) => row.id), ['breakfast', 'done', 'partial', 'study']);
  assert.deepEqual(result.needsReview.map((entry) => entry.id), ['breakfast', 'partial']);
  assert.ok(result.rows.some((row) => row.type === 'free' && row.startHM === '14:00' && row.endHM === '15:30'));
  assert.ok(!result.rows.some((row) => row.type === 'free' && row.startHM < '14:00'));
});

test('briefing detection does not treat event creation as a briefing', () => {
  assert.equal(isTodayBriefing('응 오늘 일정 브리핑해줘'), true);
  assert.equal(isTodayBriefing('오늘 일정 알려줘'), true);
  assert.equal(isTodayBriefing('오늘 하루 브리핑해줘'), true);
  assert.equal(isTodayBriefing('오늘 일정 추가해줘'), false);
  assert.equal(isTodayBriefing('내일 일정 알려줘'), false);
});

test('an overnight event from the previous day blocks free time after midnight', () => {
  const event = item('야간 근무', new Date(2026, 11, 6, 23).toISOString(), new Date(2026, 11, 7, 10).toISOString());
  const result = buildAssistantTimeline([event], '2026-12-07', new Date(2026, 11, 7, 8));
  assert.ok(result.rows.some((row) => row.type === 'schedule' && row.id === '야간 근무'));
  assert.ok(!result.rows.some((row) => row.type === 'free' && row.startHM === '08:00'));
  assert.ok(result.rows.some((row) => row.type === 'free' && row.startHM === '10:00'));
});
