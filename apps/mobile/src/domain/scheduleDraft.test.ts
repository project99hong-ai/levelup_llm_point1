import assert from 'node:assert/strict';
import test from 'node:test';
import * as scheduleDraft from './scheduleDraft.ts';

test('calendar details make a draft only when title, real date and same-day times are provided', () => {
  const parse = (scheduleDraft as Record<string, unknown>).calendarDetailsToDraft as
    (input: { title: string; dayISO: string; startHM: string; endHM: string }) => { slots?: { title: string; dayISO: string; startHM: string; endHM: string }; error?: string };
  assert.equal(typeof parse, 'function');
  const input = { title: ' CES 연수 출발 ', dayISO: '2027-01-05', startHM: '14:00', endHM: '15:00' };
  const result = parse(input);
  assert.equal(result.slots?.title, 'CES 연수 출발');
  assert.equal(result.slots?.dayISO, '2027-01-05');
  assert.equal(result.slots?.startHM, '14:00');
  assert.equal(result.slots?.endHM, '15:00');
  assert.ok(parse({ ...input, title: '' }).error);
  assert.ok(parse({ ...input, dayISO: '2027-02-30' }).error);
  assert.ok(parse({ ...input, startHM: '' }).error);
  assert.ok(parse({ ...input, endHM: '13:00' }).error);
  assert.ok(parse({ ...input, endHM: '14:00' }).error);
});

test('calendar card prefills the latest user-provided trip dates and time, marking estimates', () => {
  const prefill = (scheduleDraft as Record<string, unknown>).calendarDetailsFromConversation as
    (messages: { role: string; text: string }[], today: string) => { title: string; dayISO: string; endDayISO: string; startHM: string; endHM: string; assumptions: string[] };
  assert.equal(typeof prefill, 'function');
  const result = prefill([
    { role: 'user', text: '미국 CES 연수를 가야 해서 영어 회화를 공부해야 해' },
    { role: 'assistant', text: '출발일은 언제인가요?' },
    { role: 'user', text: '1월 5일에 출발하고 10일 정도 가' },
    { role: 'user', text: '오후 2시 비행기인가 그래' },
  ], '2026-12-07');
  assert.match(result.title, /CES.*연수/i);
  assert.equal(result.dayISO, '2027-01-05');
  assert.equal(result.endDayISO, '2027-01-14');
  assert.equal(result.startHM, '14:00');
  assert.equal(result.endHM, '23:59');
  assert.ok(result.assumptions.length > 0);
});

test('a calendar draft preserves explicit ending date when creating the schedule', () => {
  const parsed = scheduleDraft.calendarDetailsToDraft({ title: 'CES 연수', dayISO: '2027-01-05', endDayISO: '2027-01-14', startHM: '14:00', endHM: '23:59' });
  assert.ok(parsed.slots);
  const input = scheduleDraft.slotsToCreateInput(parsed.slots!);
  assert.equal(input.startsAt, new Date(2027, 0, 5, 14, 0).toISOString());
  assert.equal(input.endsAt, new Date(2027, 0, 14, 23, 59).toISOString());
  assert.ok(scheduleDraft.calendarDetailsToDraft({ title: 'CES', dayISO: '2027-01-05', endDayISO: '2027-01-04', startHM: '14:00', endHM: '15:00' }).error);
});

test('a stated date range keeps the first date as departure and the second as return', () => {
  const result = scheduleDraft.calendarDetailsFromConversation([
    { role: 'user', text: 'CES 연수는 2027년 1월 5일부터 1월 15일까지야' },
    { role: 'user', text: '오후 2시 출발해' },
  ], '2026-12-07');
  assert.equal(result.dayISO, '2027-01-05');
  assert.equal(result.endDayISO, '2027-01-15');
});

test('a departure date is not mistaken for a trip duration', () => {
  const result = scheduleDraft.calendarDetailsFromConversation([
    { role: 'user', text: '부산 출장 1월 5일 가, 오후 2시 출발해' },
  ], '2026-12-07');
  assert.equal(result.title, '부산 출장');
  assert.equal(result.dayISO, '2027-01-05');
  assert.equal(result.endDayISO, '2027-01-05');
});
import {
  applyInterviewAnswer,
  buildConfirmDraft,
  missingInterviewQuestions,
  parseScheduleUtterance,
  shouldStartDraftSession,
  slotsToCreateInput,
} from './scheduleDraft.ts';

test('parseScheduleUtterance extracts start time and title', () => {
  const slots = parseScheduleUtterance('11시 민수랑 헬스장에서 운동하기', '2026-12-07');
  assert.equal(slots.startHM, '11:00');
  assert.equal(slots.endHM, null);
  assert.match(slots.title, /운동/);
  assert.equal(slots.title.includes('민수'), false);
  assert.equal('people' in slots, false);
  assert.equal(slots.place, '헬스장');
  assert.equal(slots.theme, 'body');
});

test('missingInterviewQuestions asks for end when only start exists', () => {
  const slots = parseScheduleUtterance('11시 운동', '2026-12-07');
  const qs = missingInterviewQuestions(slots, { sensitiveEnabled: false });
  assert.deepEqual(qs.map((q) => q.id), ['end']);
  assert.match(qs[0].prompt, /언제까지/);
});

test('missingInterviewQuestions skips place personalization when sensitive OFF', () => {
  const slots = parseScheduleUtterance('11시부터 12시까지 운동', '2026-12-07');
  const off = missingInterviewQuestions(slots, { sensitiveEnabled: false });
  assert.ok(!off.some((q) => q.id === 'place'));
  const on = missingInterviewQuestions(
    { ...slots, place: null },
    { sensitiveEnabled: true },
  );
  assert.ok(on.some((q) => q.id === 'place'));
});

test('applyInterviewAnswer fills end time', () => {
  const slots = parseScheduleUtterance('11시 운동', '2026-12-07');
  const next = applyInterviewAnswer(slots, 'end', '12시까지');
  assert.equal(next.endHM, '12:00');
});

test('duration phrases set end from start instead of being read as a clock', () => {
  const inline = parseScheduleUtterance('11시에 3시간 동안 운동', '2026-12-07');
  assert.equal(inline.startHM, '11:00');
  assert.equal(inline.endHM, '14:00');
  assert.equal(inline.title.includes('시간'), false);

  const halfHour = parseScheduleUtterance('9시 30분 동안 독서', '2026-12-07');
  assert.equal(halfHour.startHM, '09:00');
  assert.equal(halfHour.endHM, '09:30');

  const slots = parseScheduleUtterance('11시 운동', '2026-12-07');
  assert.equal(applyInterviewAnswer(slots, 'end', '3시간동안').endHM, '14:00');
  assert.equal(applyInterviewAnswer(slots, 'end', '1시간 30분').endHM, '12:30');
});

test('slotsToCreateInput builds UTC ISO range and keeps theme', () => {
  let slots = parseScheduleUtterance('11시 운동', '2026-12-07');
  slots = applyInterviewAnswer(slots, 'end', '12시');
  const input = slotsToCreateInput(slots);
  assert.equal(input.category, 'body');
  assert.equal(input.startsAt, new Date(2026, 11, 7, 11, 0).toISOString());
  assert.equal(input.endsAt, new Date(2026, 11, 7, 12, 0).toISOString());
  assert.match(input.startsAt, /Z$/);
  assert.ok(input.endsAt > input.startsAt);
  const afternoon = new Date(2026, 11, 7, 14, 0).toISOString();
  assert.ok(input.startsAt.localeCompare(afternoon) < 0);
});

test('slotsToCreateInput wraps overnight end onto the next local day', () => {
  const slots = parseScheduleUtterance('23시부터 1시까지 운동', '2026-12-07');
  const input = slotsToCreateInput(slots);
  assert.equal(input.startsAt, new Date(2026, 11, 7, 23, 0).toISOString());
  assert.equal(input.endsAt, new Date(2026, 11, 8, 1, 0).toISOString());
  assert.ok(input.endsAt > input.startsAt);
});

test('slotsToCreateInput requires startHM', () => {
  const slots = parseScheduleUtterance('운동하기', '2026-12-07');
  assert.equal(slots.startHM, null);
  assert.throws(() => slotsToCreateInput(slots), /시작/);
});

test('parseScheduleUtterance applies 저녁/오후 meridiem before stripping title', () => {
  const evening = parseScheduleUtterance('저녁 7시 운동', '2026-12-07');
  assert.equal(evening.startHM, '19:00');
  assert.match(evening.title, /운동/);
  assert.equal(evening.title.includes('저녁'), false);
  const pm = parseScheduleUtterance('오후 3시 미팅', '2026-12-07');
  assert.equal(pm.startHM, '15:00');
});

test('missingInterviewQuestions asks for start when clock is missing', () => {
  const slots = parseScheduleUtterance('운동하기', '2026-12-07');
  const qs = missingInterviewQuestions(slots, { sensitiveEnabled: false });
  assert.deepEqual(qs.map((q) => q.id), ['start', 'end']);
});

test('shouldStartDraftSession does not start a draft for lookup intents with a clock', () => {
  assert.equal(shouldStartDraftSession('오늘 11시 일정 보여줘', '2026-12-07'), false);
  assert.equal(shouldStartDraftSession('이번 주 11시 일정', '2026-12-07'), false);
  assert.equal(shouldStartDraftSession('빈 시간 11시에 있어?', '2026-12-07'), false);
  assert.equal(shouldStartDraftSession('11시 운동', '2026-12-07'), true);
});

test('buildConfirmDraft travelHint only when sensitive ON and place set', () => {
  const slots = {
    ...parseScheduleUtterance('11시부터 12시 헬스장 운동', '2026-12-07'),
    place: '헬스장',
  };
  const off = buildConfirmDraft(slots, { sensitiveEnabled: false, homeLabel: '집' });
  assert.equal(off.travelHint, null);
  const on = buildConfirmDraft(slots, { sensitiveEnabled: true, homeLabel: '집' });
  assert.ok(on.travelHint && /집/.test(on.travelHint));
});
