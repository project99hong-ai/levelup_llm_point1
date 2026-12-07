import assert from 'node:assert/strict';
import test from 'node:test';
import { createChat, parseStoredChats, planProgress, updateChat } from './assistantChats.ts';

test('new conversations keep messages and draft sessions separate', () => {
  const first = createChat('first', '2026-12-07T01:00:00.000Z');
  const second = createChat('second', '2026-12-07T02:00:00.000Z');
  const changed = updateChat([first, second], 'first', (chat) => ({
    ...chat,
    messages: [{ id: 'm1', role: 'user', text: '내일 운동', sensitive: false }],
    session: { phase: 'interview', slots: { title: '운동', dayISO: '2026-12-08', startHM: '11:00', endHM: null, place: null, notes: null, theme: 'body' }, current: { id: 'end', prompt: '몇 시까지?' } },
  }));
  const restored = parseStoredChats(JSON.stringify({ activeId: 'second', chats: changed }));
  assert.equal(restored.activeId, 'second');
  assert.equal(restored.chats[0]?.messages[0]?.text, '내일 운동');
  assert.equal(restored.chats[0]?.session.phase, 'interview');
  assert.equal(restored.chats[1]?.session.phase, 'idle');
  assert.deepEqual(restored.chats[1]?.messages, []);
});

test('invalid stored data is handled and unknown sensitivity defaults to protected', () => {
  assert.deepEqual(parseStoredChats('invalid'), { activeId: null, chats: [] });
  const chat = createChat('first', '2026-12-07T01:00:00.000Z');
  const raw = { ...chat, messages: [{ id: 'm', role: 'bot', text: '장소' }] };
  const state = parseStoredChats(JSON.stringify({ activeId: 'missing', chats: [raw] }));
  assert.equal(state.activeId, 'first');
  assert.equal(state.chats[0]?.messages[0]?.sensitive, true);
});

test('saved drafts and editable confirmation cards survive restoring a conversation', () => {
  const chat = createChat('first', '2026-12-07T01:00:00.000Z');
  chat.draft = '장소도 추가';
  chat.session = {
    phase: 'confirm',
    slots: { title: '운동', dayISO: '2026-12-08', startHM: '11:00', endHM: '12:00', place: '공원', notes: null, theme: 'body' },
    travelHint: null,
    editing: true,
  };
  const restored = parseStoredChats(JSON.stringify({ activeId: chat.id, chats: [chat] }));
  assert.deepEqual(restored.chats[0], chat);
});

test('an incomplete stored confirmation card does not crash the conversation', () => {
  const chat = createChat('first', '2026-12-07T01:00:00.000Z');
  const state = parseStoredChats(JSON.stringify({
    activeId: chat.id,
    chats: [{ ...chat, session: { phase: 'confirm' } }],
  }));
  assert.deepEqual(state.chats[0]?.session, { phase: 'idle' });
});

test('plan review waits for all sessions and counts only confirmed completions', () => {
  const confirmed = [
    { id: 'a', title: '영어', startsAt: '2026-12-08T06:00:00Z', endsAt: '2026-12-08T06:30:00Z' },
    { id: 'b', title: '영어', startsAt: '2026-12-09T06:00:00Z', endsAt: '2026-12-09T06:30:00Z' },
  ];
  const items = [{ id: 'a', status: 'completed' as const }];
  assert.equal(planProgress(confirmed, items, Date.parse('2026-12-09T06:00:00Z')), null);
  assert.deepEqual(planProgress(confirmed, items, Date.parse('2026-12-09T07:00:00Z')), {
    completed: 1, total: 2, missing: 1,
  });
});
