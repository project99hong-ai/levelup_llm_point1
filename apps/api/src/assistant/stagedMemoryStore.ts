import { emptyAssistantMemory, type AssistantMemory, type AssistantMemoryStore } from './types.ts';

export function stageAssistantMemory(store: AssistantMemoryStore): {
  store: AssistantMemoryStore;
  commit: () => Promise<void>;
} {
  let current: { memory: AssistantMemory; updatedAt: string | null } | undefined;
  let change: 'save' | 'clear' | null = null;
  let owner: string | undefined;

  return {
    store: {
      async get(userId) {
        owner = userId;
        current ??= await store.get(userId);
        return structuredClone(current);
      },
      async save(userId, memory) {
        owner = userId;
        const updatedAt = new Date().toISOString();
        current = { memory: structuredClone(memory), updatedAt };
        change = 'save';
        return { memory: structuredClone(memory), updatedAt };
      },
      async clear(userId) {
        owner = userId;
        current = { memory: emptyAssistantMemory(), updatedAt: null };
        change = 'clear';
      },
    },
    async commit() {
      if (!owner || !current || !change) return;
      if (change === 'clear') await store.clear(owner);
      else await store.save(owner, current.memory);
    },
  };
}
