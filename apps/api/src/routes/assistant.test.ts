import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../app.ts';
import type { LLMAdapter, RunAgentLoopInput, RunAgentLoopOutput } from '../assistant/adapters/types.ts';
import { GOLDEN_CASES } from '../assistant/eval/goldenCases.ts';
import { InMemoryAssistantMemoryStore } from '../assistant/memoryStore.ts';
import { AssistantTimeoutError } from '../assistant/orchestrator.ts';
import { getToolSpecs } from '../assistant/tools/registry.ts';
import { signUserToken, verifyUserToken } from '../auth/jwt.ts';

function makeAdapter(
  fn: (input: RunAgentLoopInput) => Promise<RunAgentLoopOutput>,
  provider: 'openai' | 'anthropic' = 'openai',
  model = 'gpt-6.1-terra',
): LLMAdapter {
  return {
    provider,
    model,
    runAgentLoop: fn,
  };
}

test('POST /v1/assistant/chat requires bearer auth', async () => {
  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => null,
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });

  const missing = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '오늘 일정 알려줘' }),
  });
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { error: 'unauthorized' });

  const badToken = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: 'Bearer invalid-jwt',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '오늘 일정 알려줘' }),
  });
  assert.equal(badToken.status, 401);
  assert.deepEqual(await badToken.json(), { error: 'unauthorized' });
});

test('POST /v1/assistant/chat returns 400 on invalid body and 501 when LLM is unconfigured', async () => {
  const token = await signUserToken('user-501');
  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => null,
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });

  const invalid = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_body' });

  const unconfigured = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '오늘 일정 알려줘' }),
  });
  assert.equal(unconfigured.status, 501);
  assert.deepEqual(await unconfigured.json(), { error: 'assistant_llm_not_configured' });
});

test('POST /v1/assistant/chat executes parallel tools and returns coaching text', async () => {
  const token = await signUserToken('user-parallel');
  const memoryStore = new InMemoryAssistantMemoryStore();

  const adapter = makeAdapter(async (input) => {
    const results = await input.executeTools([
      {
        callId: 'call_1',
        name: 'get_schedule_overview',
        argumentsJson: JSON.stringify({ startDayISO: '2026-12-07', days: 1 }),
      },
      {
        callId: 'call_2',
        name: 'get_theme_balance',
        argumentsJson: JSON.stringify({ period: 'week' }),
      },
    ]);
    assert.equal(results.length, 2);
    assert.equal(results[0]?.isError, undefined);
    assert.equal(results[1]?.isError, undefined);
    const overview = JSON.parse(results[0]!.outputJson) as { dayItemCount: number };
    assert.equal(overview.dayItemCount, 1);

    return {
      text: '# 오늘 일정\n\n\n- **오전 미팅**\n* `Mind` 비중이 커요.\n---',
      provider: 'openai',
      model: 'gpt-6.1-terra',
      stepsUsed: 2,
      toolCallsExecuted: ['get_schedule_overview', 'get_theme_balance'],
    };
  });

  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => adapter,
      memoryStore,
    },
  });

  const res = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      message: '오늘 일정이랑 이번 주 테마 균형 알려줘',
      context: {
        dayISO: '2026-12-07',
        nowISO: '2026-12-07T08:30:00+09:00',
        timezone: 'Asia/Seoul',
        schedules: [
          {
            id: 's1',
            title: '팀 회의',
            kind: 'event',
            category: 'mind',
            startsAt: '2026-12-07T10:00:00+09:00',
            endsAt: '2026-12-07T11:00:00+09:00',
            status: 'pending',
            completedAt: null,
          },
        ],
        reviews: [],
      },
    }),
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    text: string;
    proposal: unknown;
    navigate: string | null;
    source: string;
    meta: { provider: string; model: string; conflictWarning: string | null; stepsUsed: number; toolsUsed: string[] };
  };
  assert.equal(body.source, 'llm');
  assert.equal(body.text, '오늘 일정\n\n· 오전 미팅\n· Mind 비중이 커요.');
  assert.equal(body.proposal, null);
  assert.equal(body.navigate, null);
  assert.equal(body.meta.provider, 'openai');
  assert.deepEqual(body.meta.toolsUsed, ['get_schedule_overview', 'get_theme_balance']);
});

test('timeline requests instruct the assistant to avoid repeating the schedule list', async () => {
  const token = await signUserToken('user-timeline');
  const adapter = makeAdapter(async ({ systemPrompt }) => {
    assert.match(systemPrompt, /화면에 시간순 일정 카드가 표시/);
    return { text: '오늘 일정을 정리했어요.', provider: 'openai', model: 'test', stepsUsed: 1, toolCallsExecuted: [] };
  });
  const app = createApp({ assistantDeps: { resolveAdapter: () => adapter } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '오늘 일정 알려줘', context: { showTimeline: true, schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
});

test('POST /v1/assistant/chat returns proposal with UTC startsAt and appends conflictWarning without mutating schedules', async () => {
  const token = await signUserToken('user-proposal');
  const schedules = [
    {
      id: 'existing-1',
      title: '저녁 약속',
      kind: 'event' as const,
      category: 'bond',
      startsAt: '2026-12-07T19:00:00+09:00',
      endsAt: '2026-12-07T20:00:00+09:00',
      status: 'pending' as const,
      completedAt: null,
    },
  ];

  const adapter = makeAdapter(async (input) => {
    await input.executeTools([
      {
        callId: 'c1',
        name: 'propose_add_event',
        argumentsJson: JSON.stringify({
          title: '운동',
          dayISO: '2026-12-07',
          startHour: 19,
          startMinute: 0,
          durationMinutes: 60,
          category: 'body',
          kind: 'event',
          reason: '저녁 운동 추천',
          place: '헬스장',
          notes: '운동화 챙기기',
        }),
      },
    ]);
    return {
      text: '19:00에 "운동"을 추가할까요? 확인 버튼을 누르면 반영돼요.',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      stepsUsed: 2,
      toolCallsExecuted: ['propose_add_event'],
    };
  }, 'anthropic', 'claude-sonnet-5-5');

  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => adapter,
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });

  const res = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      message: '오늘 저녁 7시에 운동 넣어줘',
      context: {
        dayISO: '2026-12-07',
        nowISO: '2026-12-07T12:00:00+09:00',
        timezone: 'Asia/Seoul',
        schedules,
        reviews: [],
      },
    }),
  });

  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    text: string;
    proposal: { title: string; startsAt: string; endsAt: string; category: string; kind: string; place?: string; notes?: string } | null;
    meta: { conflictWarning: string | null };
  };
  assert.ok(body.proposal);
  assert.equal(body.proposal.title, '운동');
  assert.equal(body.proposal.place, '헬스장');
  assert.equal(body.proposal.notes, '운동화 챙기기');
  assert.equal(body.proposal.startsAt, '2026-12-07T10:00:00.000Z');
  assert.equal(body.proposal.endsAt, '2026-12-07T11:00:00.000Z');
  assert.equal(body.proposal.category, 'body');
  assert.match(body.meta.conflictWarning ?? '', /저녁 약속/);
  assert.match(body.text, /주의:.*저녁 약속/);
  assert.equal(schedules.length, 1);
});

test('POST /v1/assistant/chat returns every event in a five-day proposal', async () => {
  const token = await signUserToken('user-five-day-plan');
  const adapter = makeAdapter(async ({ executeTools }) => {
    const [result] = await executeTools([{
      callId: 'plan', name: 'propose_add_events',
      argumentsJson: JSON.stringify({
        events: Array.from({ length: 5 }, (_, index) => ({
          title: '영어 회화', dayISO: `2026-12-${String(7 + index).padStart(2, '0')}`,
          startHour: 15, durationMinutes: 30, reason: '영어 연습',
        })),
      }),
    }]);
    assert.equal(result?.isError, undefined);
    return { text: '5일 연습 계획이에요.', provider: 'openai', model: 'test', stepsUsed: 2, toolCallsExecuted: ['propose_add_events'] };
  });
  const app = createApp({ assistantDeps: { resolveAdapter: () => adapter } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '5일 계획 만들어줘', context: { dayISO: '2026-12-07', timezone: 'Asia/Seoul', schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { proposal: unknown; proposals: { startsAt: string }[] };
  assert.equal(body.proposals.length, 5);
  assert.equal(new Set(body.proposals.map((item) => item.startsAt)).size, 5);
});

test('POST /v1/assistant/chat exposes saved places and schedule details only with sensitive personalization enabled', async () => {
  const token = await signUserToken('user-sensitive');
  const adapter = makeAdapter(async ({ systemPrompt, executeTools }) => {
    const [overview] = await executeTools([
      { callId: 'overview', name: 'get_schedule_overview', argumentsJson: '{}' },
    ]);
    return {
      text: JSON.stringify({ systemPrompt, items: JSON.parse(overview!.outputJson).items }),
      provider: 'openai',
      model: 'test',
      stepsUsed: 2,
      toolCallsExecuted: ['get_schedule_overview'],
    };
  });
  const app = createApp({ assistantDeps: { resolveAdapter: () => adapter } });
  const details = { place: '등록 헬스장', people: '민수', notes: '운동화 챙기기' };
  for (const sensitiveEnabled of [undefined, false, true]) {
    const response = await app.request('/v1/assistant/chat', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: '오늘 일정 알려줘',
        context: {
          dayISO: '2026-12-07',
          nowISO: '2026-12-07T01:00:00Z',
          sensitiveEnabled,
          savedPlaces: [{ id: '1', label: 'gym', name: '등록 헬스장', address: '테스트로 123' }],
          schedules: [{
            id: 's1', title: '운동', kind: 'event', category: 'body',
            startsAt: '2026-12-07T02:00:00Z', endsAt: '2026-12-07T03:00:00Z',
            status: 'pending', completedAt: null, ...details,
          }],
          reviews: [],
        },
      }),
    });
    assert.equal(response.status, 200);
    const { systemPrompt, items } = JSON.parse((await response.json()).text);
    assert.match(systemPrompt, new RegExp(`민감정보 개인화: ${sensitiveEnabled ? 'ON' : 'OFF'}`));
    assert.equal(systemPrompt.includes('테스트로 123'), Boolean(sensitiveEnabled));
    assert.equal(items.length, 1);
    for (const [field, value] of Object.entries(details)) {
      assert.equal(items[0][field], sensitiveEnabled ? value : undefined);
    }
  }
});

test('POST /v1/assistant/chat supports navigate intent via hint_plan_session', async () => {
  const token = await signUserToken('user-nav');
  const adapter = makeAdapter(async (input) => {
    await input.executeTools([
      {
        callId: 'c1',
        name: 'hint_plan_session',
        argumentsJson: JSON.stringify({ target: '/plan/week', reason: '다음 주 계획' }),
      },
    ]);
    return {
      text: '주간 계획 세션으로 이동해 볼까요?',
      provider: 'openai',
      model: 'gpt-6.1-terra',
      stepsUsed: 2,
      toolCallsExecuted: ['hint_plan_session'],
    };
  });

  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => adapter,
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });

  const res = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '다음 주 계획 세우고 싶어' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { navigate: string | null };
  assert.equal(body.navigate, '/plan/week');
});

test('assistant memory persists via manage_assistant_memory and round-trips through GET/DELETE /v1/assistant/memory', async () => {
  const token = await signUserToken('user-mem');
  const memoryStore = new InMemoryAssistantMemoryStore();

  const adapter = makeAdapter(async (input) => {
    await input.executeTools([
      {
        callId: 'm1',
        name: 'manage_assistant_memory',
        argumentsJson: JSON.stringify({
          action: 'upsert_preferences',
          preferences: {
            preferredFocusWindows: ['weekday_evening'],
            weekendRestPreferred: true,
          },
        }),
      },
    ]);
    return {
      text: '평일 저녁 집중과 주말 휴식 선호를 기억해 두었어요.',
      provider: 'openai',
      model: 'gpt-6.1-terra',
      stepsUsed: 2,
      toolCallsExecuted: ['manage_assistant_memory'],
    };
  });

  const app = createApp({
    assistantDeps: {
      resolveAdapter: () => adapter,
      memoryStore,
    },
  });

  const chatRes = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '난 평일 저녁에 집중이 잘되고 주말엔 쉬고 싶어' }),
  });
  assert.equal(chatRes.status, 200);

  const getRes = await app.request('/v1/assistant/memory', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(getRes.status, 200);
  const memBody = (await getRes.json()) as {
    memory: { preferences: { preferredFocusWindows: string[]; weekendRestPreferred: boolean } };
    updatedAt: string | null;
  };
  assert.deepEqual(memBody.memory.preferences.preferredFocusWindows, ['weekday_evening']);
  assert.equal(memBody.memory.preferences.weekendRestPreferred, true);
  assert.ok(memBody.updatedAt);

  const delRes = await app.request('/v1/assistant/memory', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { ok: true });

  const afterDel = await app.request('/v1/assistant/memory', {
    headers: { authorization: `Bearer ${token}` },
  });
  const afterBody = (await afterDel.json()) as {
    memory: { preferences: { preferredFocusWindows: string[]; weekendRestPreferred: boolean } };
    updatedAt: string | null;
  };
  assert.deepEqual(afterBody.memory.preferences.preferredFocusWindows, []);
  assert.equal(afterBody.memory.preferences.weekendRestPreferred, false);
  assert.equal(afterBody.updatedAt, null);
});

test('POST /v1/assistant/chat maps timeout to 504 and provider failure to 502', async () => {
  const token = await signUserToken('user-errors');

  const timeoutApp = createApp({
    assistantDeps: {
      resolveAdapter: () =>
        makeAdapter(async () => {
          throw new AssistantTimeoutError(100);
        }),
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });
  const timeoutRes = await timeoutApp.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '안녕' }),
  });
  assert.equal(timeoutRes.status, 504);
  assert.deepEqual(await timeoutRes.json(), { error: 'assistant_timeout' });

  const failApp = createApp({
    assistantDeps: {
      resolveAdapter: () =>
        makeAdapter(async () => {
          throw new Error('upstream 500');
        }),
      memoryStore: new InMemoryAssistantMemoryStore(),
    },
  });
  const failRes = await failApp.request('/v1/assistant/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message: '안녕' }),
  });
  assert.equal(failRes.status, 502);
  assert.deepEqual(await failRes.json(), { error: 'assistant_provider_error' });
});

test('Claude failure retries with OpenAI and discards failed-attempt memory changes', async () => {
  const token = await signUserToken('user-fallback');
  const memoryStore = new InMemoryAssistantMemoryStore();
  let fallbackCalls = 0;
  const primary = makeAdapter(async ({ executeTools }) => {
    await executeTools([{
      callId: 'failed-write', name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'record_dismissal', dismissalNote: '실패한 시도' }),
    }]);
    throw new Error('provider unavailable');
  }, 'anthropic', 'claude-sonnet-5-5');
  const fallback = makeAdapter(async ({ executeTools }) => {
    fallbackCalls += 1;
    await executeTools([{
      callId: 'successful-write', name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'record_dismissal', dismissalNote: '성공한 시도' }),
    }]);
    return { text: '기록했어요.', provider: 'openai', model: 'gpt-5.6-terra', stepsUsed: 2, toolCallsExecuted: ['manage_assistant_memory'] };
  }, 'openai', 'gpt-5.6-terra');
  const app = createApp({ assistantDeps: {
    resolveAdapter: () => primary, resolveFallbackAdapter: () => fallback, memoryStore,
  } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '추천하지 말아줘', context: { schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { meta: { provider: string; model: string } };
  assert.equal(body.meta.provider, 'openai');
  assert.equal(body.meta.model, 'gpt-5.6-terra');
  assert.equal(fallbackCalls, 1);
  assert.deepEqual((await memoryStore.get('user-fallback')).memory.recentDismissals, ['성공한 시도']);
});

test('fallback is not called when Claude succeeds', async () => {
  const token = await signUserToken('user-primary-success');
  let fallbackCalls = 0;
  const app = createApp({ assistantDeps: {
    resolveAdapter: () => makeAdapter(async () => ({ text: '안녕하세요.', provider: 'anthropic', model: 'claude-sonnet-5-5', stepsUsed: 1, toolCallsExecuted: [] }), 'anthropic'),
    resolveFallbackAdapter: () => { fallbackCalls += 1; return null; },
    memoryStore: new InMemoryAssistantMemoryStore(),
  } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '안녕', context: { schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
  assert.equal(fallbackCalls, 0);
});

test('OpenAI can respond when the primary Claude adapter is unavailable', async () => {
  const token = await signUserToken('user-no-primary');
  const fallback = makeAdapter(async () => ({
    text: '안녕하세요.', provider: 'openai', model: 'gpt-5.6-terra', stepsUsed: 1, toolCallsExecuted: [],
  }));
  const app = createApp({ assistantDeps: {
    resolveAdapter: () => null, resolveFallbackAdapter: () => fallback,
    memoryStore: new InMemoryAssistantMemoryStore(),
  } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '안녕', context: { schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { meta: { provider: string } };
  assert.equal(body.meta.provider, 'openai');
});

test('a timed-out Claude attempt falls back, with no stale proposal', async () => {
  const token = await signUserToken('user-fallback-timeout');
  const primary = makeAdapter(async ({ executeTools }) => {
    await executeTools([{ callId: 'proposal', name: 'propose_add_event', argumentsJson: JSON.stringify({
      title: '실패한 초안', dayISO: '2026-12-07', startHour: 13, durationMinutes: 30, reason: '테스트',
    }) }]);
    throw new AssistantTimeoutError(1);
  }, 'anthropic');
  const fallback = makeAdapter(async () => ({
    text: '다시 확인했어요.', provider: 'openai', model: 'gpt-5.6-terra', stepsUsed: 1, toolCallsExecuted: [],
  }));
  const app = createApp({ assistantDeps: {
    resolveAdapter: () => primary, resolveFallbackAdapter: () => fallback,
    memoryStore: new InMemoryAssistantMemoryStore(),
  } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '안녕', context: { dayISO: '2026-12-07', schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { proposal: unknown; meta: { provider: string } };
  assert.equal(body.proposal, null);
  assert.equal(body.meta.provider, 'openai');
});

test('if both providers fail, the response remains an error for mobile rule fallback', async () => {
  const token = await signUserToken('user-both-fail');
  const fail = () => makeAdapter(async () => { throw new Error('provider unavailable'); }, 'anthropic');
  const app = createApp({ assistantDeps: {
    resolveAdapter: fail, resolveFallbackAdapter: fail, memoryStore: new InMemoryAssistantMemoryStore(),
  } });
  const response = await app.request('/v1/assistant/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: '안녕', context: { schedules: [], reviews: [] } }),
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'assistant_provider_error' });
});

test('concurrent chats for the same user do not overwrite staged memory', async () => {
  const token = await signUserToken('user-concurrent-fallback');
  const memoryStore = new InMemoryAssistantMemoryStore();
  const adapter = makeAdapter(async ({ conversation, executeTools }) => {
    const note = conversation.at(-1)!.content;
    await executeTools([{
      callId: note, name: 'manage_assistant_memory',
      argumentsJson: JSON.stringify({ action: 'record_dismissal', dismissalNote: note }),
    }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { text: '기록했어요.', provider: 'anthropic', model: 'claude-sonnet-5-5', stepsUsed: 2, toolCallsExecuted: [] };
  }, 'anthropic');
  const app = createApp({ assistantDeps: { resolveAdapter: () => adapter, memoryStore } });
  const request = (message: string) => app.request('/v1/assistant/chat', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message, context: { schedules: [], reviews: [] } }),
  });
  const responses = await Promise.all([request('첫 번째'), request('두 번째')]);
  assert.ok(responses.every((response) => response.status === 200));
  assert.deepEqual((await memoryStore.get('user-concurrent-fallback')).memory.recentDismissals, ['첫 번째', '두 번째']);
});

test('GOLDEN_CASES dataset has >= 30 valid cases referencing registered tools', () => {
  assert.ok(GOLDEN_CASES.length >= 30);
  const ids = new Set<string>();
  const toolNames = new Set(getToolSpecs().map((t) => t.name));

  for (const c of GOLDEN_CASES) {
    assert.ok(!ids.has(c.id), `duplicate golden case id: ${c.id}`);
    ids.add(c.id);
    assert.ok(c.userMessage.trim().length > 0);
    for (const t of [
      ...(c.expectations.expectedToolsAny ?? []),
      ...(c.expectations.expectedToolsAll ?? []),
      ...(c.expectations.forbiddenTools ?? []),
    ]) {
      assert.ok(toolNames.has(t), `unknown tool ${t} in case ${c.id}`);
    }
  }
});

test('POST /v1/auth/device falls back locally without DATABASE_URL and app serves CORS headers', async () => {
  const prevDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const app = createApp();
    const authRes = await app.request('/v1/auth/device', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:8081',
      },
      body: JSON.stringify({ deviceId: 'local-web-test-device' }),
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.headers.get('access-control-allow-origin'), '*');
    const authBody = (await authRes.json()) as { token: string; userId: string };
    assert.ok(authBody.userId.startsWith('local_'));
    assert.equal(await verifyUserToken(authBody.token), authBody.userId);

    const preflight = await app.request('/v1/assistant/chat', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:8081',
        'access-control-request-method': 'POST',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  } finally {
    if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
  }
});
