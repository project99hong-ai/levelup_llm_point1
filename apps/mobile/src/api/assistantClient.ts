import type { AssistantNavigate, AssistantProposal } from '../domain/assistantReply.ts';
import type { LifeTheme } from '../domain/lifeTheme.ts';
import type { DailyReview } from '../domain/review.ts';
import type { ScheduleItem } from '../domain/schedule.ts';
import type { ScheduleDraftSlots } from '../domain/scheduleDraft.ts';
import { formatDayISO } from '../domain/weeklyCheck.ts';
import type { SavedPlace } from '../storage/privacyStore.ts';

export type AssistantConversationMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type AssistantChatRequestPayload = {
  message: string;
  messages?: AssistantConversationMessage[];
  context: {
    dayISO: string;
    nowISO?: string;
    timezone: string;
    schedules: ScheduleItem[];
    reviews: DailyReview[];
    sensitiveEnabled?: boolean;
    savedPlaces?: SavedPlace[];
    showTimeline?: boolean;
  };
};

export type AssistantChatResult =
  | {
      ok: true;
      text: string;
      proposal?: AssistantProposal;
      proposals?: AssistantProposal[];
      navigate?: AssistantNavigate;
      source: 'llm' | 'rules';
    }
  | {
      ok: false;
      reason: 'not_configured' | 'unauthorized' | 'http_error' | 'network' | 'invalid_response';
      status?: number;
    };

const VALID_THEMES = new Set<LifeTheme>(['body', 'mind', 'spirit', 'bond', 'life']);

function parseProposal(raw: unknown): AssistantProposal | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.title !== 'string' ||
    typeof obj.startsAt !== 'string' ||
    typeof obj.endsAt !== 'string' ||
    !Number.isFinite(Date.parse(obj.startsAt)) ||
    !Number.isFinite(Date.parse(obj.endsAt)) ||
    Date.parse(obj.endsAt) <= Date.parse(obj.startsAt) ||
    (obj.kind !== 'event' && obj.kind !== 'task') ||
    typeof obj.category !== 'string' ||
    !VALID_THEMES.has(obj.category as LifeTheme)
  ) {
    return undefined;
  }
  return {
    title: obj.title,
    startsAt: obj.startsAt,
    endsAt: obj.endsAt,
    category: obj.category as LifeTheme,
    kind: obj.kind,
    ...(typeof obj.place === 'string' ? { place: obj.place } : {}),
    ...(typeof obj.notes === 'string' ? { notes: obj.notes } : {}),
  };
}

function toLocalHM(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function proposalToDraftSlots(proposal: AssistantProposal): ScheduleDraftSlots {
  const start = new Date(proposal.startsAt);
  const end = new Date(proposal.endsAt);
  return {
    title: proposal.title,
    dayISO: formatDayISO(start),
    ...(formatDayISO(end) !== formatDayISO(start) ? { endDayISO: formatDayISO(end) } : {}),
    startHM: toLocalHM(start),
    endHM: toLocalHM(end),
    theme: proposal.category,
    place: proposal.place?.trim() || null,
    notes: proposal.notes?.trim() || null,
  };
}

function parseNavigate(raw: unknown): AssistantNavigate | undefined {
  if (raw === '/plan/week' || raw === '/plan/month') return raw;
  return undefined;
}

export async function requestAssistantChat(
  payload: AssistantChatRequestPayload,
  fetcher: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<AssistantChatResult> {
  let res: Response;
  try {
    res = await fetcher('/v1/assistant/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, reason: 'network' };
  }

  if (res.status === 501) {
    return { ok: false, reason: 'not_configured', status: 501 };
  }
  if (res.status === 401) {
    return { ok: false, reason: 'unauthorized', status: 401 };
  }
  if (!res.ok) {
    return { ok: false, reason: 'http_error', status: res.status };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: 'invalid_response', status: res.status };
  }

  if (!body || typeof body !== 'object') {
    return { ok: false, reason: 'invalid_response', status: res.status };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.text !== 'string' || !record.text.trim()) {
    return { ok: false, reason: 'invalid_response', status: res.status };
  }

  let proposals: AssistantProposal[] | undefined;
  if (Array.isArray(record.proposals)) {
    proposals = record.proposals.map(parseProposal).filter((item): item is AssistantProposal => Boolean(item));
    if (proposals.length !== record.proposals.length || proposals.length < 2) {
      return { ok: false, reason: 'invalid_response', status: res.status };
    }
  }

  return {
    ok: true,
    text: record.text,
    proposal: parseProposal(record.proposal),
    proposals,
    navigate: parseNavigate(record.navigate),
    source: record.source === 'rules' ? 'rules' : 'llm',
  };
}
