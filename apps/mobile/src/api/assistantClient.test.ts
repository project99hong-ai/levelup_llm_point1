import assert from 'node:assert/strict';
import test from 'node:test';
import { slotsToCreateInput } from '../domain/scheduleDraft.ts';
import * as assistantClient from './assistantClient.ts';
import { requestAssistantChat, type AssistantChatRequestPayload } from './assistantClient.ts';

const basePayload: AssistantChatRequestPayload = {
  message: '오늘 저녁 8시에 스트레칭 넣어줘',
  context: {
    dayISO: '2026-12-07',
    timezone: 'Asia/Seoul',
    schedules: [],
    reviews: [],
  },
};

test('requestAssistantChat parses 200 LLM response with proposal and navigate', async () => {
  const result = await requestAssistantChat(basePayload, async (path, init) => {
    assert.equal(path, '/v1/assistant/chat');
    assert.equal(init?.method, 'POST');
    return new Response(
      JSON.stringify({
        text: '저녁 8시에 가벼운 스트레칭을 넣어볼까요?',
        proposal: {
          title: '가벼운 스트레칭',
          startsAt: '2026-12-07T11:00:00.000Z',
          endsAt: '2026-12-07T11:30:00.000Z',
          category: 'body',
          kind: 'event',
          place: ' 헬스장 ',
          notes: ' 물 챙기기 ',
        },
        navigate: null,
        source: 'llm',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.source, 'llm');
  assert.equal(result.proposal?.title, '가벼운 스트레칭');
  assert.equal(result.proposal?.category, 'body');
  assert.ok(result.proposal);
  assert.equal(result.proposal.place, ' 헬스장 ');
  const slots = assistantClient.proposalToDraftSlots(result.proposal);
  assert.equal(slots.place, '헬스장');
  assert.equal(slots.notes, '물 챙기기');
  assert.deepEqual(slotsToCreateInput(slots), {
    title: '가벼운 스트레칭', kind: 'event', category: 'body',
    startsAt: '2026-12-07T11:00:00.000Z', endsAt: '2026-12-07T11:30:00.000Z',
    place: '헬스장', notes: '물 챙기기',
  });
  assert.equal(result.navigate, undefined);
});

test('requestAssistantChat maps 501 to not_configured', async () => {
  const result = await requestAssistantChat(basePayload, async () => {
    return new Response(JSON.stringify({ error: 'assistant_llm_not_configured' }), { status: 501 });
  });
  assert.deepEqual(result, { ok: false, reason: 'not_configured', status: 501 });
});

test('requestAssistantChat preserves all proposals in a multi-day plan', async () => {
  const proposals = Array.from({ length: 5 }, (_, index) => ({
    title: '영어 연습', startsAt: `2026-12-${String(7 + index).padStart(2, '0')}T06:00:00.000Z`,
    endsAt: `2026-12-${String(7 + index).padStart(2, '0')}T06:30:00.000Z`,
    category: 'mind', kind: 'event',
  }));
  const result = await requestAssistantChat(basePayload, async () =>
    new Response(JSON.stringify({ text: '5일 계획이에요.', proposals, proposal: proposals[0] }), { status: 200 }),
  );
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.proposals?.length, 5);
});

test('requestAssistantChat handles 502, 504, and network errors without throwing', async () => {
  const badGateway = await requestAssistantChat(basePayload, async () => {
    return new Response(JSON.stringify({ error: 'assistant_provider_error' }), { status: 502 });
  });
  assert.deepEqual(badGateway, { ok: false, reason: 'http_error', status: 502 });

  const timeout = await requestAssistantChat(basePayload, async () => {
    return new Response(JSON.stringify({ error: 'assistant_timeout' }), { status: 504 });
  });
  assert.deepEqual(timeout, { ok: false, reason: 'http_error', status: 504 });

  const networkFail = await requestAssistantChat(basePayload, async () => {
    throw new Error('ECONNREFUSED');
  });
  assert.deepEqual(networkFail, { ok: false, reason: 'network' });
});
