import assert from 'node:assert/strict';
import test from 'node:test';
import {
  InMemoryAssistantMemoryStore,
  PrismaAssistantMemoryStore,
  createDefaultMemoryStore,
  normalizeAssistantMemory,
} from '../memoryStore.ts';
import {
  addDaysISO,
  clockInZone,
  dayISOInZone,
  safeTimeZone,
  weekStartMondayISO,
  zonedLocalToISO,
} from '../time.ts';
import {
  emptyAssistantMemory,
  type AssistantDailyReview,
  type AssistantScheduleItem,
  type AssistantToolContext,
} from '../types.ts';
import {
  analyzeHabitsAndReviews,
  classifyAssistantTheme,
  computeScheduleOverview,
  computeThemeBalance,
  evaluateGoalPace,
  findFreeSlots,
  findScheduleConflicts,
  summarizeScheduleConflicts,
} from './domainCalc.ts';
import { executeToolCall, getToolSpecs } from './registry.ts';

function makeItem(
  overrides: Partial<AssistantScheduleItem> & { id: string; title: string },
): AssistantScheduleItem {
  return {
    kind: 'event',
    category: 'life',
    startsAt: '2026-12-07T01:00:00.000Z',
    endsAt: '2026-12-07T02:00:00.000Z',
    status: 'pending',
    completedAt: null,
    ...overrides,
  };
}

function makeContext(overrides: Partial<AssistantToolContext> = {}): AssistantToolContext {
  return {
    userId: 'user-1',
    dayISO: '2026-12-07',
    nowISO: '2026-12-07T02:00:00.000Z', // 11:00 KST
    timezone: 'Asia/Seoul',
    schedules: [],
    reviews: [],
    memoryStore: new InMemoryAssistantMemoryStore(),
    turnState: {
      latestProposal: null,
      latestConflictWarning: null,
      latestNavigate: null,
    },
    ...overrides,
  };
}

test('schedule overview includes an ongoing multi-day event and clips busy time to the queried day', () => {
  const event = makeItem({ id: 'trip', title: 'CES 연수', startsAt: '2027-01-05T14:00:00+09:00', endsAt: '2027-01-14T23:59:00+09:00' });
  const result = computeScheduleOverview([event], { startDayISO: '2027-01-10', days: 1, nowISO: '2027-01-10T12:00:00+09:00', timezone: 'Asia/Seoul' });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.title, 'CES 연수');
  assert.equal(result.dayItemCount, 1);
  assert.equal(result.totalBusyMinutes, 1440);
});

test('theme balance clips a multi-day schedule to the requested week', () => {
  const event = makeItem({ id: 'trip', title: 'CES 연수', startsAt: '2027-01-05T14:00:00+09:00', endsAt: '2027-01-14T23:59:00+09:00' });
  const result = computeThemeBalance([event], { dayISO: '2027-01-13', period: 'week', timezone: 'Asia/Seoul' });
  assert.equal(result.themes.life.minutes, 4 * 24 * 60 - 1);
});

test('time helpers convert Asia/Seoul and DST timezones accurately', () => {
  assert.equal(zonedLocalToISO('2026-12-07', 19, 0, 'Asia/Seoul'), '2026-12-07T10:00:00.000Z');
  assert.equal(zonedLocalToISO('2026-12-07', 8, 30, 'Asia/Seoul'), '2026-12-06T23:30:00.000Z');
  assert.equal(dayISOInZone('2026-12-07T16:30:00.000Z', 'Asia/Seoul'), '2026-12-08');
  assert.deepEqual(clockInZone('2026-12-07T15:05:00.000Z', 'Asia/Seoul'), {
    hour: 0,
    minute: 5,
    hhmm: '00:05',
  });

  // DST in America/New_York (spring forward 2026-03-08: EDT -4; fall back 2026-11-01: EST -5)
  assert.equal(
    zonedLocalToISO('2026-03-08', 3, 30, 'America/New_York'),
    '2026-03-08T07:30:00.000Z',
  );
  assert.equal(
    zonedLocalToISO('2026-11-01', 3, 30, 'America/New_York'),
    '2026-11-01T08:30:00.000Z',
  );

  // Invalid timezone falls back safely to Asia/Seoul
  assert.equal(safeTimeZone('Mars/Olympus'), 'Asia/Seoul');
  assert.equal(safeTimeZone(''), 'Asia/Seoul');
  assert.equal(safeTimeZone(undefined), 'Asia/Seoul');

  // Calendar math
  assert.equal(addDaysISO('2026-12-30', 3), '2027-01-02');
  assert.equal(weekStartMondayISO('2026-12-07'), '2026-12-07'); // Mon
  assert.equal(weekStartMondayISO('2026-12-10'), '2026-12-07'); // Thu
  assert.equal(weekStartMondayISO('2026-12-13'), '2026-12-07'); // Sun
});

test('classifyAssistantTheme reuses domain rules and adds mobile keywords', () => {
  assert.equal(classifyAssistantTheme('헬스장'), 'body');
  assert.equal(classifyAssistantTheme('아침 필라테스'), 'body');
  assert.equal(classifyAssistantTheme('딥워크 보고서 작성'), 'mind');
  assert.equal(classifyAssistantTheme('호흡 성찰'), 'spirit');
  assert.equal(classifyAssistantTheme('저녁 약속'), 'bond');
  assert.equal(classifyAssistantTheme('친구 점심'), 'bond');
  assert.equal(classifyAssistantTheme('장보기'), 'life');
});

test('findFreeSlots classifies 30m micro vs 90m+ deep slots and respects Asia/Seoul boundaries', () => {
  // 2026-12-07 in Asia/Seoul (08:00..22:00 KST)
  // Busy:
  // - 08:00-10:00 KST (2026-12-06T23:00Z .. 2026-12-07T01:00Z)
  // - 10:30-12:00 KST (overlaps 10:30-11:30 & 11:00-12:00)
  // - 13:00-14:00 KST (skipped -> should NOT block 12:00-14:00)
  // - 14:00-22:00 KST
  const schedules: AssistantScheduleItem[] = [
    makeItem({
      id: 'b1',
      title: '모닝 루틴',
      startsAt: zonedLocalToISO('2026-12-07', 8, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 10, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'b2',
      title: '회의 A',
      startsAt: zonedLocalToISO('2026-12-07', 10, 30, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 11, 30, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'b3',
      title: '회의 B (겹침)',
      startsAt: zonedLocalToISO('2026-12-07', 11, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 12, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'b-skip',
      title: '취소된 점심',
      status: 'skipped',
      startsAt: zonedLocalToISO('2026-12-07', 12, 30, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 13, 30, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'b4',
      title: '오후 집중',
      startsAt: zonedLocalToISO('2026-12-07', 14, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 22, 0, 'Asia/Seoul'),
    }),
  ];

  const slots = findFreeSlots(schedules, {
    dayISO: '2026-12-07',
    timezone: 'Asia/Seoul',
  });

  assert.equal(slots.length, 2);
  assert.deepEqual(slots[0], {
    startHHMM: '10:00',
    endHHMM: '10:30',
    startsAt: '2026-12-07T01:00:00.000Z',
    endsAt: '2026-12-07T01:30:00.000Z',
    durationMinutes: 30,
    slotType: 'micro',
  });
  assert.deepEqual(slots[1], {
    startHHMM: '12:00',
    endHHMM: '14:00',
    startsAt: '2026-12-07T03:00:00.000Z',
    endsAt: '2026-12-07T05:00:00.000Z',
    durationMinutes: 120,
    slotType: 'deep',
  });
});

test('find_free_slots excludes past time on the current day', async () => {
  const ctx = makeContext({ nowISO: '2026-12-07T05:30:00.000Z' });
  const result = await executeToolCall({
    callId: 'free-today', name: 'find_free_slots', argumentsJson: '{}',
  }, ctx);
  const output = JSON.parse(result.outputJson) as { slots: { startsAt: string }[] };
  assert.equal(output.slots[0]?.startsAt, ctx.nowISO);
});

test('computeScheduleOverview detects overpacked day, missed items, and prep candidates without transit guesses', () => {
  const schedules: AssistantScheduleItem[] = [
    // Chain of 3 blocks with 10m gaps => 60 + 60 + 60 = 180 consecutive busy minutes
    makeItem({
      id: 's1',
      title: '아침 스탠드업',
      category: 'work',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-07', 9, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 10, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 's2',
      title: '백엔드 설계',
      category: 'mind',
      status: 'pending',
      startsAt: zonedLocalToISO('2026-12-07', 10, 10, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 11, 10, 'Asia/Seoul'),
    }),
    makeItem({
      id: 's3',
      title: '코드 리뷰',
      category: 'mind',
      status: 'pending',
      startsAt: zonedLocalToISO('2026-12-07', 11, 20, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 12, 20, 'Asia/Seoul'),
    }),
    // Missed yesterday
    makeItem({
      id: 's-missed',
      title: '저녁 러닝',
      category: 'body',
      status: 'missed',
      startsAt: zonedLocalToISO('2026-12-06', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-06', 20, 0, 'Asia/Seoul'),
    }),
    // Upcoming prep candidate with location hint within 7 days
    makeItem({
      id: 's-prep',
      title: '강남역 클라이언트 발표',
      category: 'mind',
      status: 'pending',
      startsAt: zonedLocalToISO('2026-12-09', 14, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-09', 15, 30, 'Asia/Seoul'),
    }),
    // Outside 7-day window (should not be in prep candidates)
    makeItem({
      id: 's-far',
      title: '면접 일정',
      category: 'mind',
      status: 'pending',
      startsAt: zonedLocalToISO('2026-12-20', 10, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-20', 11, 0, 'Asia/Seoul'),
    }),
  ];

  // nowISO = 2026-12-07 11:30 KST (so s2 ending at 11:10 is past pending)
  const overview = computeScheduleOverview(schedules, {
    startDayISO: '2026-12-07',
    days: 1,
    nowISO: zonedLocalToISO('2026-12-07', 11, 30, 'Asia/Seoul'),
    timezone: 'Asia/Seoul',
  });

  assert.equal(overview.dayItemCount, 3);
  assert.equal(overview.totalBusyMinutes, 180);
  assert.equal(overview.consecutiveBusyMinutes, 180);
  assert.equal(overview.isOverpacked, true);
  assert.equal(overview.items[0].category, 'mind'); // normalized from 'work'

  const unfinishedIds = overview.unfinishedOrMissedItems.map((i) => i.id);
  assert.deepEqual(unfinishedIds, ['s-missed', 's2']);

  assert.equal(overview.upcomingPrepCandidates.length, 1);
  assert.deepEqual(overview.upcomingPrepCandidates[0], {
    id: 's-prep',
    title: '강남역 클라이언트 발표',
    dayISO: '2026-12-09',
    startHHMM: '14:00',
    hasLocationHint: true,
  });
  assert.equal('transitMinutes' in overview.upcomingPrepCandidates[0], false);
  assert.equal('travelMinutes' in overview.upcomingPrepCandidates[0], false);
});

test('computeThemeBalance computes weekly shares, dominantTheme, and underrepresentedThemes', () => {
  const schedules: AssistantScheduleItem[] = [
    makeItem({
      id: 't1',
      title: '딥워크',
      category: 'work',
      startsAt: zonedLocalToISO('2026-12-07', 9, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-07', 12, 0, 'Asia/Seoul'), // 180m mind
    }),
    makeItem({
      id: 't2',
      title: '헬스',
      category: 'body',
      startsAt: zonedLocalToISO('2026-12-08', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-08', 20, 0, 'Asia/Seoul'), // 60m body
    }),
    makeItem({
      id: 't3',
      title: '건너뛴 명상',
      category: 'spirit',
      status: 'skipped',
      startsAt: zonedLocalToISO('2026-12-09', 7, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-09', 7, 30, 'Asia/Seoul'),
    }),
  ];

  const balance = computeThemeBalance(schedules, {
    dayISO: '2026-12-10',
    period: 'week',
    timezone: 'Asia/Seoul',
  });

  assert.equal(balance.startDayISO, '2026-12-07');
  assert.equal(balance.endDayISO, '2026-12-13');
  assert.equal(balance.totalMinutes, 240);
  assert.equal(balance.themes.mind.minutes, 180);
  assert.equal(balance.themes.mind.share, 0.75);
  assert.equal(balance.themes.body.minutes, 60);
  assert.equal(balance.themes.body.share, 0.25);
  assert.equal(balance.dominantTheme, 'mind');
  assert.deepEqual(balance.underrepresentedThemes, ['spirit', 'bond', 'life']);
});

test('analyzeHabitsAndReviews identifies evening focus vs morning miss patterns and latest 5 reviews', () => {
  const schedules: AssistantScheduleItem[] = [
    // Morning: 3 missed, 1 completed -> 25% completion, 75% missed
    makeItem({
      id: 'm1',
      title: '아침 운동 1',
      status: 'missed',
      startsAt: zonedLocalToISO('2026-12-01', 7, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-01', 8, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'm2',
      title: '아침 운동 2',
      status: 'missed',
      startsAt: zonedLocalToISO('2026-12-02', 7, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-02', 8, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'm3',
      title: '아침 운동 3',
      status: 'missed',
      startsAt: zonedLocalToISO('2026-12-03', 8, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-03', 9, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'm4',
      title: '아침 운동 4',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-04', 8, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-04', 9, 0, 'Asia/Seoul'),
    }),
    // Evening: 3 completed -> 100% completion
    makeItem({
      id: 'e1',
      title: '저녁 공부 1',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-01', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-01', 20, 30, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'e2',
      title: '저녁 공부 2',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-03', 20, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-03', 21, 0, 'Asia/Seoul'),
    }),
    makeItem({
      id: 'e3',
      title: '저녁 공부 3',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-06', 19, 30, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-06', 21, 0, 'Asia/Seoul'),
    }),
  ];

  const reviews: AssistantDailyReview[] = [1, 2, 3, 4, 5, 6].map((d) => ({
    dayISO: `2026-12-0${d}`,
    metrics: { completionRate: d / 10 },
    memo: `memo ${d}`,
    createdAt: `2026-12-0${d}T14:00:00.000Z`,
  }));

  const habits = analyzeHabitsAndReviews(schedules, reviews, {
    dayISO: '2026-12-07',
    lookbackDays: 14,
    timezone: 'Asia/Seoul',
  });

  assert.equal(habits.bestFocusBucket, 'evening');
  assert.equal(habits.frequentMissBucket, 'morning');
  assert.equal(habits.byTimeBucket.evening.completionRate, 1);
  assert.equal(habits.byTimeBucket.morning.missedRate, 0.75);
  assert.equal(habits.byDayType.weekend.total, 1);
  assert.equal(habits.byDayType.weekday.total, 6);
  assert.equal(habits.recentReviews.length, 5);
  assert.equal(habits.recentReviews[0].dayISO, '2026-12-06');
  assert.equal(habits.recentReviews[4].dayISO, '2026-12-02');
});

test('evaluateGoalPace computes feasibility math and 14-day pace ratio', () => {
  const schedules: AssistantScheduleItem[] = [
    makeItem({
      id: 'g1',
      title: '토익 LC 공부',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-02', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-02', 20, 0, 'Asia/Seoul'), // 60m completed
    }),
    makeItem({
      id: 'g2',
      title: '토익 RC 기출',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-04', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-04', 20, 0, 'Asia/Seoul'), // 60m completed
    }),
    makeItem({
      id: 'g3',
      title: '토익 단어 암기',
      status: 'missed',
      startsAt: zonedLocalToISO('2026-12-06', 19, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-06', 21, 0, 'Asia/Seoul'), // 120m missed
    }),
    makeItem({
      id: 'other',
      title: '헬스장',
      status: 'completed',
      startsAt: zonedLocalToISO('2026-12-05', 10, 0, 'Asia/Seoul'),
      endsAt: zonedLocalToISO('2026-12-05', 11, 0, 'Asia/Seoul'),
    }),
  ];

  // 21 days to deadline (3 weeks), 300 min/week -> 900m projected vs 1800m required (30h)
  const res = evaluateGoalPace({
    schedules,
    goals: [],
    dayISO: '2026-12-07',
    timezone: 'Asia/Seoul',
    params: {
      goalTitle: '토익 900점',
      keywords: ['토익'],
      deadlineISO: '2026-12-28',
      weeklyTargetMinutes: 300,
      totalRequiredHoursEstimate: 30,
    },
  });

  assert.equal(res.matchedItemCount, 3);
  assert.equal(res.plannedMinutes, 240);
  assert.equal(res.completedMinutes, 120);
  assert.equal(res.completionRatio, 0.5);
  assert.equal(res.assessment, 'slightly_behind');
  assert.ok(res.feasibility);
  assert.equal(res.feasibility.daysRemaining, 21);
  assert.equal(res.feasibility.weeksRemaining, 3);
  assert.equal(res.feasibility.totalRequiredMinutes, 1800);
  assert.equal(res.feasibility.projectedMinutesAtCurrentTarget, 900);
  assert.equal(res.feasibility.requiredWeeklyMinutes, 600);
  assert.equal(res.feasibility.isFeasible, false);
  assert.equal(res.feasibility.extendedDeadlineISO, '2027-01-18');
  assert.ok(res.adjustmentOptions.length >= 2);
});

test('propose_add_event sets turnState proposal + conflictWarning without mutating schedules', async () => {
  const existing = makeItem({
    id: 'ex-1',
    title: '기존 팀 미팅',
    startsAt: zonedLocalToISO('2026-12-07', 19, 0, 'Asia/Seoul'),
    endsAt: zonedLocalToISO('2026-12-07', 20, 0, 'Asia/Seoul'),
  });
  const ctx = makeContext({ schedules: [existing] });

  const conflictRes = await executeToolCall(
    {
      callId: 'c1',
      name: 'propose_add_event',
      argumentsJson: JSON.stringify({
        title: '저녁 러닝',
        dayISO: '2026-12-07',
        startHour: 19,
        startMinute: 30,
        durationMinutes: 45,
        reason: '하루 마무리를 위한 유산소 운동',
      }),
    },
    ctx,
  );

  assert.equal(conflictRes.isError, undefined);
  const parsedConflict = JSON.parse(conflictRes.outputJson);
  assert.equal(parsedConflict.hasConflict, true);
  assert.equal(parsedConflict.conflictWarning, '"기존 팀 미팅"와(과) 시간이 겹쳐요.');
  assert.equal(ctx.schedules.length, 1);
  assert.deepEqual(ctx.turnState.latestProposal, {
    title: '저녁 러닝',
    startsAt: '2026-12-07T10:30:00.000Z',
    endsAt: '2026-12-07T11:15:00.000Z',
    category: 'body',
    kind: 'event',
  });
  assert.equal(ctx.turnState.latestConflictWarning, '"기존 팀 미팅"와(과) 시간이 겹쳐요.');

  // Non-overlapping proposal clears latestConflictWarning to null
  const cleanRes = await executeToolCall(
    {
      callId: 'c2',
      name: 'propose_add_event',
      argumentsJson: JSON.stringify({
        title: '호흡 명상',
        dayISO: '2026-12-07',
        startHour: 21,
        durationMinutes: 30,
        kind: 'task',
        reason: '빈 슬롯 활용',
      }),
    },
    ctx,
  );
  assert.equal(cleanRes.isError, undefined);
  assert.equal(ctx.turnState.latestConflictWarning, null);
  assert.equal(ctx.turnState.latestProposal?.category, 'spirit');
  assert.equal(ctx.turnState.latestProposal?.kind, 'task');
  assert.equal(ctx.schedules.length, 1);
});

test('manage_assistant_memory round-trips preferences, goals, dismissal cap at 5, and clear_all', async () => {
  const ctx = makeContext();

  const prefRes = await executeToolCall(
    {
      callId: 'm1',
      name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({
        action: 'upsert_preferences',
        preferences: {
          preferredFocusWindows: ['evening'],
          needsBufferBetweenEvents: true,
          notes: ['오전 운동 자주 놓침'],
        },
      }),
    },
    ctx,
  );
  assert.equal(prefRes.isError, undefined);

  const goalRes = await executeToolCall(
    {
      callId: 'm2',
      name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({
        action: 'upsert_goal',
        goal: {
          id: 'goal-toeic',
          title: '토익 900',
          deadlineISO: '2027-01-15',
          weeklyTargetMinutes: 300,
          milestones: ['모의고사 5회'],
        },
      }),
    },
    ctx,
  );
  assert.equal(goalRes.isError, undefined);

  for (let i = 1; i <= 6; i += 1) {
    const disRes = await executeToolCall(
      {
        callId: `d-${i}`,
        name: 'manage_assistant_memory',
        argumentsJson: JSON.stringify({
          action: 'record_dismissal',
          dismissalNote: `거절-${i}`,
        }),
      },
      ctx,
    );
    assert.equal(disRes.isError, undefined);
  }

  const getRes = await executeToolCall(
    {
      callId: 'm-get',
      name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'get' }),
    },
    ctx,
  );
  const loaded = JSON.parse(getRes.outputJson).memory;
  assert.equal(loaded.preferences.needsBufferBetweenEvents, true);
  assert.deepEqual(loaded.preferences.preferredFocusWindows, ['evening']);
  assert.equal(loaded.goals.length, 1);
  assert.equal(loaded.goals[0].title, '토익 900');
  assert.deepEqual(loaded.recentDismissals, ['거절-2', '거절-3', '거절-4', '거절-5', '거절-6']);

  // Remove goal
  const rmRes = await executeToolCall(
    {
      callId: 'm-rm',
      name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'remove_goal', goalId: 'goal-toeic' }),
    },
    ctx,
  );
  assert.equal(JSON.parse(rmRes.outputJson).removed, true);
  assert.equal(JSON.parse(rmRes.outputJson).memory.goals.length, 0);

  // clear_all resets to empty memory
  const clearRes = await executeToolCall(
    {
      callId: 'm-clear',
      name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'clear_all' }),
    },
    ctx,
  );
  assert.deepEqual(JSON.parse(clearRes.outputJson).memory, emptyAssistantMemory());

  const afterClear = await ctx.memoryStore.get(ctx.userId);
  assert.deepEqual(afterClear, { memory: emptyAssistantMemory(), updatedAt: null });
});

test('memoryStore normalizes corrupted JSON and PrismaAssistantMemoryStore falls back safely', async () => {
  assert.deepEqual(normalizeAssistantMemory(null), emptyAssistantMemory());
  assert.deepEqual(normalizeAssistantMemory({ preferences: 'corrupted' }), emptyAssistantMemory());
  assert.deepEqual(
    normalizeAssistantMemory({
      preferences: {
        preferredFocusWindows: ['morning'],
        needsBufferBetweenEvents: true,
        weekendRestPreferred: false,
        notes: [],
      },
      goals: [{ id: '', title: 'bad' }],
      recentDismissals: [],
    }),
    emptyAssistantMemory(),
  );

  // Deep clone safety on InMemoryAssistantMemoryStore
  const memStore = new InMemoryAssistantMemoryStore();
  const initial = emptyAssistantMemory();
  initial.preferences.notes.push('note-1');
  await memStore.save('u1', initial);
  initial.preferences.notes.push('mutated-after-save');
  const read1 = await memStore.get('u1');
  assert.deepEqual(read1.memory.preferences.notes, ['note-1']);
  read1.memory.preferences.notes.push('mutated-after-read');
  const read2 = await memStore.get('u1');
  assert.deepEqual(read2.memory.preferences.notes, ['note-1']);

  // PrismaAssistantMemoryStore fallback on P2025 when DATABASE_URL is set
  const prevDbUrl = process.env.DATABASE_URL;
  const prevFallbackFlag = process.env.ASSISTANT_MEMORY_FALLBACK_IN_MEMORY;
  try {
    delete process.env.DATABASE_URL;
    assert.ok(createDefaultMemoryStore() instanceof InMemoryAssistantMemoryStore);

    process.env.DATABASE_URL = 'postgresql://localhost:5432/nonexistent';
    delete process.env.ASSISTANT_MEMORY_FALLBACK_IN_MEMORY;

    const fakePrisma = {
      user: {
        async findUnique() {
          return null;
        },
        async update() {
          const err = new Error('Record to update not found') as Error & { code?: string };
          err.code = 'P2025';
          throw err;
        },
      },
    };
    const prismaStore = new PrismaAssistantMemoryStore(fakePrisma);
    const saved = await prismaStore.save('playground-user', {
      ...emptyAssistantMemory(),
      recentDismissals: ['skip-morning'],
    });
    assert.deepEqual(saved.memory.recentDismissals, ['skip-morning']);
    const loaded = await prismaStore.get('playground-user');
    assert.deepEqual(loaded.memory.recentDismissals, ['skip-morning']);

    // Respects opt-out flag ASSISTANT_MEMORY_FALLBACK_IN_MEMORY=0
    process.env.ASSISTANT_MEMORY_FALLBACK_IN_MEMORY = '0';
    await assert.rejects(
      () => prismaStore.save('playground-user', emptyAssistantMemory()),
      /Record to update not found/,
    );
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevFallbackFlag === undefined) delete process.env.ASSISTANT_MEMORY_FALLBACK_IN_MEMORY;
    else process.env.ASSISTANT_MEMORY_FALLBACK_IN_MEMORY = prevFallbackFlag;
  }
});

test('registry exports 9 clean JSON schemas, handles hint_plan_session, conflicts, and errors', async () => {
  const specs = getToolSpecs();
  assert.equal(specs.length, 9);
  assert.deepEqual(
    specs.map((s) => s.name),
    [
      'get_schedule_overview',
      'find_free_slots',
      'get_theme_balance',
      'get_user_habits_and_reviews',
      'evaluate_goal_pace',
      'propose_add_event',
      'propose_add_events',
      'hint_plan_session',
      'manage_assistant_memory',
    ],
  );
  for (const spec of specs) {
    assert.equal(spec.parametersJsonSchema.type, 'object');
    assert.equal(spec.parametersJsonSchema.additionalProperties, false);
    assert.equal('$schema' in spec.parametersJsonSchema, false);
  }

  const ctx = makeContext();
  const navRes = await executeToolCall(
    {
      callId: 'n1',
      name: 'hint_plan_session',
      argumentsJson: JSON.stringify({ target: '/plan/week', reason: '주간 계획 조정 추천' }),
    },
    ctx,
  );
  assert.equal(navRes.isError, undefined);
  assert.equal(ctx.turnState.latestNavigate, '/plan/week');

  const badJsonRes = await executeToolCall(
    { callId: 'e1', name: 'find_free_slots', argumentsJson: '{not-json' },
    ctx,
  );
  assert.equal(badJsonRes.isError, true);

  const badArgsRes = await executeToolCall(
    {
      callId: 'e2',
      name: 'propose_add_event',
      argumentsJson: JSON.stringify({ title: '', startHour: 99 }),
    },
    ctx,
  );
  assert.equal(badArgsRes.isError, true);

  const unknownToolRes = await executeToolCall(
    { callId: 'e3', name: 'nonexistent_tool', argumentsJson: '{}' },
    ctx,
  );
  assert.equal(unknownToolRes.isError, true);

  const conflicts = findScheduleConflicts(
    [
      makeItem({
        id: '1',
        title: '회의 A',
        startsAt: '2026-12-07T01:00:00.000Z',
        endsAt: '2026-12-07T02:00:00.000Z',
      }),
      makeItem({
        id: '2',
        title: '회의 B',
        startsAt: '2026-12-07T01:30:00.000Z',
        endsAt: '2026-12-07T02:30:00.000Z',
      }),
    ],
    { startsAt: '2026-12-07T01:15:00.000Z', endsAt: '2026-12-07T01:45:00.000Z' },
  );
  assert.equal(conflicts.length, 2);
  assert.equal(summarizeScheduleConflicts(conflicts), '2개 일정과 시간이 겹쳐요. 예: "회의 A"');
});
