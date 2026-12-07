import type { AssistantNavigate } from './assistantReply.ts';
import type { InterviewQuestion, ScheduleDraftSlots } from './scheduleDraft.ts';
import type { ScheduleItem } from './schedule.ts';

export type ChatMessage = {
  id: string;
  role: 'bot' | 'user';
  text: string;
  sensitive: boolean;
  navigate?: AssistantNavigate;
  timelineDay?: string;
  confirmed?: { id?: string; title: string; startsAt: string; endsAt: string }[];
};

export type DraftSession =
  | { phase: 'idle' }
  | { phase: 'interview'; slots: ScheduleDraftSlots; current: InterviewQuestion }
  | { phase: 'confirm'; slots: ScheduleDraftSlots; travelHint: string | null; editing: boolean }
  | { phase: 'plan'; slotsList: ScheduleDraftSlots[]; editingIndex: number | null };

export type AssistantChat = {
  id: string;
  createdAt: string;
  messages: ChatMessage[];
  session: DraftSession;
  draft: string;
};

export type AssistantChats = { activeId: string | null; chats: AssistantChat[] };

/** Offer a reply only to the latest unanswered calendar-save question. */
export function shouldOfferCalendarSave(messages: ChatMessage[], phase: DraftSession['phase']): boolean {
  const last = messages.at(-1);
  if (phase !== 'idle' || last?.role !== 'bot' || last.confirmed) return false;
  const directOffer = last.text.split(/(?<=[?!。])|\n/).some((part) =>
    /[?？]/.test(part) &&
    /(캘린더|일정|출발|연수|여행|약속|행사)/.test(part) &&
    /(저장|추가|등록|기록)(?:해\s*둘|해\s*드릴|하|할|해볼|해\s*볼|해도)/.test(part) &&
    !/(저장|추가|등록|기록)하지\s*않/.test(part),
  );
  if (directOffer) return true;
  const askingForTime = /[?？]/.test(last.text) && /(몇\s*시|시각|시간)/.test(last.text) &&
    /(초안|일정|기록)/.test(last.text);
  const recentCalendarOffer = messages.slice(-8, -1).some((message) =>
    message.role === 'bot' && /(캘린더|일정)/.test(message.text) && /(저장|추가|등록|기록)/.test(message.text),
  );
  return askingForTime && recentCalendarOffer;
}

export function planProgress(
  confirmed: NonNullable<ChatMessage['confirmed']>,
  items: Pick<ScheduleItem, 'id' | 'status'>[],
  now: number,
): { completed: number; total: number; missing: number } | null {
  if (confirmed.length < 2 || confirmed.some((entry) => !entry.id || !Number.isFinite(Date.parse(entry.endsAt)) || Date.parse(entry.endsAt) > now)) return null;
  const statuses = confirmed.map((entry) => items.find((item) => item.id === entry.id)?.status);
  return {
    completed: statuses.filter((status) => status === 'completed').length,
    total: confirmed.length,
    missing: statuses.filter((status) => status === undefined).length,
  };
}

export function createChat(id: string, createdAt: string): AssistantChat {
  return { id, createdAt, messages: [], session: { phase: 'idle' }, draft: '' };
}

export function updateChat(
  chats: AssistantChat[],
  id: string,
  update: (chat: AssistantChat) => AssistantChat,
): AssistantChat[] {
  return chats.map((chat) => chat.id === id ? update(chat) : chat);
}

function parseSession(session: DraftSession | undefined): DraftSession {
  if (!session || session.phase === 'idle') return { phase: 'idle' };
  if (session.phase === 'plan') {
    if (!Array.isArray(session.slotsList) || session.slotsList.length < 2 || session.slotsList.length > 14) {
      return { phase: 'idle' };
    }
    const valid = session.slotsList.every((slots) =>
      parseSession({ phase: 'confirm', slots, travelHint: null, editing: false }).phase === 'confirm',
    );
    if (!valid) return { phase: 'idle' };
    return { ...session, editingIndex: null };
  }
  if (session.phase !== 'interview' && session.phase !== 'confirm') return { phase: 'idle' };
  const slots = session.slots;
  const nullableString = (value: unknown) => value === null || typeof value === 'string';
  if (
    !slots || typeof slots.title !== 'string' || typeof slots.dayISO !== 'string' ||
    (slots.endDayISO !== undefined && typeof slots.endDayISO !== 'string') ||
    !nullableString(slots.startHM) || !nullableString(slots.endHM) ||
    !nullableString(slots.place) || !nullableString(slots.notes) ||
    !['body', 'mind', 'spirit', 'bond', 'life'].includes(slots.theme)
  ) return { phase: 'idle' };
  if (session.phase === 'interview') {
    if (!session.current || !['start', 'end', 'place'].includes(session.current.id) ||
        typeof session.current.prompt !== 'string') return { phase: 'idle' };
    return session;
  }
  return {
    ...session,
    travelHint: typeof session.travelHint === 'string' ? session.travelHint : null,
    editing: session.editing === true,
  };
}

export function parseStoredChats(raw: string | null): AssistantChats {
  const empty: AssistantChats = { activeId: null, chats: [] };
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw) as AssistantChats;
    if (!value || !Array.isArray(value.chats)) return empty;
    const chats = value.chats
      .filter((chat) => chat && typeof chat.id === 'string' && typeof chat.createdAt === 'string')
      .map((chat) => ({
        ...chat,
        draft: typeof chat.draft === 'string' ? chat.draft : '',
        messages: Array.isArray(chat.messages)
          ? chat.messages.filter((message) =>
              message && typeof message.id === 'string' &&
              (message.role === 'user' || message.role === 'bot') &&
              typeof message.text === 'string',
            ).map((message) => ({ ...message, sensitive: message.sensitive !== false }))
          : [],
        session: parseSession(chat.session),
      }));
    const activeId = chats.some((chat) => chat.id === value.activeId)
      ? value.activeId
      : chats[0]?.id ?? null;
    return { activeId, chats };
  } catch {
    return empty;
  }
}
