import { AnthropicMessagesAdapter } from './anthropicAdapter.ts';
import { resolveLLMConfig, type ResolvedLLMConfig } from './config.ts';
import { OpenAIResponsesAdapter } from './openaiAdapter.ts';
import type { LLMAdapter } from './types.ts';

export * from './types.ts';
export * from './config.ts';
export * from './openaiAdapter.ts';
export * from './anthropicAdapter.ts';

export function createLLMAdapter(config: ResolvedLLMConfig): LLMAdapter {
  if (config.provider === 'anthropic') {
    return new AnthropicMessagesAdapter({
      apiKey: config.apiKey,
      model: config.model,
      baseURL: config.baseURL,
      reasoningEffort: config.reasoningEffort,
    });
  }

  return new OpenAIResponsesAdapter({
    apiKey: config.apiKey,
    model: config.model,
    baseURL: config.baseURL,
    reasoningEffort: config.reasoningEffort,
  });
}

export function resolveLLMAdapterFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): LLMAdapter | null {
  const config = resolveLLMConfig(env);
  if (!config) {
    return null;
  }
  return createLLMAdapter(config);
}

export function resolveOpenAIFallbackFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): LLMAdapter | null {
  const apiKey = (env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  const config = resolveLLMConfig({
    ...env,
    ASSISTANT_LLM_PROVIDER: 'openai',
    ASSISTANT_LLM_API_KEY: '',
    ASSISTANT_LLM_MODEL: (env.ASSISTANT_FALLBACK_OPENAI_MODEL ?? '').trim() || 'gpt-5.6-terra',
    ASSISTANT_LLM_BASE_URL: '',
  });
  return config ? createLLMAdapter(config) : null;
}
