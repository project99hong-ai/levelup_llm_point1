export type LifeTheme = 'body' | 'mind' | 'spirit' | 'bond' | 'life';

export type ScheduleKind = 'event' | 'task';

export type ScheduleStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'partial'
  | 'missed'
  | 'skipped';

export type AssistantScheduleItem = {
  id: string;
  title: string;
  kind: ScheduleKind;
  category: LifeTheme | string;
  startsAt: string;
  endsAt: string;
  status: ScheduleStatus;
  completedAt: string | null;
  googleEventId?: string;
  source?: 'google' | 'local';
  place?: string;
  people?: string;
  notes?: string;
};

export type AssistantSavedPlace = {
  id?: string;
  label: string;
  name: string;
  address?: string;
};

export type AssistantDayMetrics = {
  planRate?: number;
  completionRate: number;
  onTimeRate?: number;
  total?: number;
  eligible?: number;
  completed?: number;
  onTimeCompleted?: number;
};

export type AssistantDailyReview = {
  dayISO: string;
  metrics: AssistantDayMetrics;
  memo: string;
  createdAt: string;
};

export type AssistantProposal = {
  title: string;
  startsAt: string;
  endsAt: string;
  category: LifeTheme;
  kind: ScheduleKind;
  place?: string;
  notes?: string;
};

export type AssistantNavigate = '/plan/week' | '/plan/month';

export type AssistantPreferences = {
  preferredFocusWindows: string[];
  needsBufferBetweenEvents: boolean;
  weekendRestPreferred: boolean;
  notes: string[];
};

export type AssistantGoal = {
  id: string;
  title: string;
  targetOutcome?: string;
  deadlineISO?: string;
  weeklyTargetMinutes?: number;
  milestones: string[];
  createdAt: string;
};

export type AssistantMemory = {
  preferences: AssistantPreferences;
  goals: AssistantGoal[];
  recentDismissals: string[];
};

export function emptyAssistantMemory(): AssistantMemory {
  return {
    preferences: {
      preferredFocusWindows: [],
      needsBufferBetweenEvents: false,
      weekendRestPreferred: false,
      notes: [],
    },
    goals: [],
    recentDismissals: [],
  };
}

export interface AssistantMemoryStore {
  get(userId: string): Promise<{ memory: AssistantMemory; updatedAt: string | null }>;
  save(userId: string, memory: AssistantMemory): Promise<{ memory: AssistantMemory; updatedAt: string }>;
  clear(userId: string): Promise<void>;
}

export type AssistantTurnState = {
  latestProposal: AssistantProposal | null;
  proposals?: AssistantProposal[];
  latestConflictWarning: string | null;
  latestNavigate: AssistantNavigate | null;
};

export type AssistantToolContext = {
  userId: string;
  dayISO: string;
  nowISO: string;
  timezone: string;
  sensitiveEnabled?: boolean;
  schedules: AssistantScheduleItem[];
  reviews: AssistantDailyReview[];
  memoryStore: AssistantMemoryStore;
  turnState: AssistantTurnState;
};

export type AssistantChatMeta = {
  provider?: 'openai' | 'anthropic';
  model?: string;
  conflictWarning: string | null;
  stepsUsed: number;
  toolsUsed: string[];
};

export type AssistantChatResponse = {
  text: string;
  proposal: AssistantProposal | null;
  proposals?: AssistantProposal[];
  navigate: AssistantNavigate | null;
  source: 'llm' | 'rules';
  meta: AssistantChatMeta;
};
