import assert from 'node:assert/strict';
import test from 'node:test';
import type OpenAI from 'openai';
import type Anthropic from '@anthropic-ai/sdk';
import {
  AnthropicMessagesAdapter,
  OpenAIResponsesAdapter,
  createLLMAdapter,
  resolveLLMAdapterFromEnv,
  resolveOpenAIFallbackFromEnv,
  resolveLLMConfig,
  type AnthropicMessagesClientLike,
  type OpenAIResponsesClientLike,
  type ToolSpec,
} from './index.ts';
import { buildSystemPrompt } from '../prompt.ts';
import { emptyAssistantMemory } from '../types.ts';

const SAMPLE_TOOLS: ToolSpec[] = [
  {
    name: 'get_today_schedule',
    description: 'Fetch today schedule',
    parametersJsonSchema: {
      type: 'object',
      properties: { dayISO: { type: 'string' } },
      required: ['dayISO'],
    },
  },
  {
    name: 'get_free_slots',
    description: 'Fetch free time windows',
    parametersJsonSchema: {
      properties: { minMinutes: { type: 'number' } },
    },
  },
];

test('resolveLLMConfig returns null when no API keys are configured', () => {
  assert.equal(resolveLLMConfig({}), null);
  assert.equal(
    resolveLLMConfig({
      OPENAI_API_KEY: '   ',
      ANTHROPIC_API_KEY: '',
      ASSISTANT_LLM_API_KEY: ' ',
    }),
    null,
  );
});

test('resolveLLMConfig selects openai with gpt-6.1-terra by default when OPENAI_API_KEY is set', () => {
  const config = resolveLLMConfig({ OPENAI_API_KEY: 'sk-openai-test' });
  assert.ok(config);
  assert.equal(config.provider, 'openai');
  assert.equal(config.apiKey, 'sk-openai-test');
  assert.equal(config.model, 'gpt-6.1-terra');
  assert.equal(config.baseURL, undefined);
  assert.equal(config.reasoningEffort, 'low');
});

test('resolveLLMConfig selects anthropic with claude-sonnet-5-5 when provider is anthropic or only ANTHROPIC_API_KEY is set', () => {
  const autoAnthropic = resolveLLMConfig({ ANTHROPIC_API_KEY: 'sk-ant-only' });
  assert.ok(autoAnthropic);
  assert.equal(autoAnthropic.provider, 'anthropic');
  assert.equal(autoAnthropic.apiKey, 'sk-ant-only');
  assert.equal(autoAnthropic.model, 'claude-sonnet-5-5');
  assert.equal(autoAnthropic.reasoningEffort, 'low');

  const explicitAnthropic = resolveLLMConfig({
    ASSISTANT_LLM_PROVIDER: 'anthropic',
    OPENAI_API_KEY: 'sk-openai-present',
    ANTHROPIC_API_KEY: 'sk-ant-explicit',
    ANTHROPIC_BASE_URL: 'https://anthropic.proxy.local',
    ASSISTANT_REASONING_EFFORT: 'medium',
  });
  assert.ok(explicitAnthropic);
  assert.equal(explicitAnthropic.provider, 'anthropic');
  assert.equal(explicitAnthropic.apiKey, 'sk-ant-explicit');
  assert.equal(explicitAnthropic.model, 'claude-sonnet-5-5');
  assert.equal(explicitAnthropic.baseURL, 'https://anthropic.proxy.local');
  assert.equal(explicitAnthropic.reasoningEffort, 'medium');

  const missingExplicitAnthropicKey = resolveLLMConfig({
    ASSISTANT_LLM_PROVIDER: 'anthropic',
    OPENAI_API_KEY: 'sk-openai-only',
  });
  assert.equal(missingExplicitAnthropicKey, null);
});

test('resolveLLMConfig supports shared ASSISTANT_LLM_API_KEY, model/baseURL overrides, and adapter factory', () => {
  const config = resolveLLMConfig({
    ASSISTANT_LLM_PROVIDER: 'anthropic',
    ASSISTANT_LLM_API_KEY: 'sk-shared',
    ASSISTANT_LLM_MODEL: 'claude-sonnet-5-5-custom',
    ASSISTANT_LLM_BASE_URL: 'https://llm.example.com',
    ASSISTANT_REASONING_EFFORT: 'invalid-value',
  });
  assert.ok(config);
  assert.equal(config.model, 'claude-sonnet-5-5-custom');
  assert.equal(config.baseURL, 'https://llm.example.com');
  assert.equal(config.reasoningEffort, 'low');

  const adapter = createLLMAdapter(config);
  assert.equal(adapter.provider, 'anthropic');
  assert.equal(adapter.model, 'claude-sonnet-5-5-custom');

  assert.equal(resolveLLMAdapterFromEnv({}), null);
  const envAdapter = resolveLLMAdapterFromEnv({ OPENAI_API_KEY: 'sk-test' });
  assert.ok(envAdapter);
  assert.equal(envAdapter.provider, 'openai');
  assert.equal(envAdapter.model, 'gpt-6.1-terra');
});

test('OpenAIResponsesAdapter executes parallel tools, passes previous_response_id, and returns text', async () => {
  const capturedParams: OpenAI.Responses.ResponseCreateParamsNonStreaming[] = [];
  const capturedSignals: Array<AbortSignal | undefined> = [];

  const fakeClient: OpenAIResponsesClientLike = {
    responses: {
      async create(params, options) {
        capturedParams.push(params);
        capturedSignals.push(options?.signal);

        if (capturedParams.length === 1) {
          return {
            id: 'resp_step_1',
            output_text: '',
            output: [
              {
                type: 'function_call',
                call_id: 'call_schedule',
                name: 'get_today_schedule',
                arguments: '{"dayISO":"2026-12-07"}',
              },
              {
                type: 'function_call',
                call_id: 'call_slots',
                name: 'get_free_slots',
                arguments: '{"minMinutes":30}',
              },
            ],
            usage: { input_tokens: 120, output_tokens: 35 },
          };
        }

        return {
          id: 'resp_step_2',
          output_text: '오후 3시부터 4시 사이에 집중 블록을 넣기 좋아요.',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: '오후 3시부터 4시 사이에 집중 블록을 넣기 좋아요.',
                },
              ],
            },
          ],
          usage: { input_tokens: 180, output_tokens: 45 },
        };
      },
    },
  };

  const controller = new AbortController();
  const executedBatches: string[][] = [];
  const adapter = new OpenAIResponsesAdapter({
    model: 'gpt-6.1-terra',
    reasoningEffort: 'low',
    client: fakeClient,
  });

  const result = await adapter.runAgentLoop({
    systemPrompt: '시스템 프롬프트',
    conversation: [{ role: 'user', content: '오늘 언제 공부하면 좋을까?' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 4,
    signal: controller.signal,
    executeTools: async (calls) => {
      executedBatches.push(calls.map((c) => c.name));
      return calls.map((call) => ({
        callId: call.callId,
        name: call.name,
        outputJson: JSON.stringify({ ok: true, tool: call.name }),
      }));
    },
  });

  assert.equal(capturedParams.length, 2);
  assert.equal(capturedSignals[0], controller.signal);
  assert.equal(capturedSignals[1], controller.signal);

  const step1 = capturedParams[0]!;
  assert.equal(step1.model, 'gpt-6.1-terra');
  assert.equal(step1.instructions, '시스템 프롬프트');
  assert.equal(step1.parallel_tool_calls, true);
  assert.deepEqual(step1.reasoning, { effort: 'low' });
  assert.equal(step1.previous_response_id, undefined);
  assert.deepEqual(step1.input, [{ role: 'user', content: '오늘 언제 공부하면 좋을까?' }]);
  assert.deepEqual(step1.tools, [
    {
      type: 'function',
      name: 'get_today_schedule',
      description: 'Fetch today schedule',
      parameters: SAMPLE_TOOLS[0]!.parametersJsonSchema,
      strict: false,
    },
    {
      type: 'function',
      name: 'get_free_slots',
      description: 'Fetch free time windows',
      parameters: SAMPLE_TOOLS[1]!.parametersJsonSchema,
      strict: false,
    },
  ]);

  assert.deepEqual(executedBatches, [['get_today_schedule', 'get_free_slots']]);

  const step2 = capturedParams[1]!;
  assert.equal(step2.previous_response_id, 'resp_step_1');
  assert.equal(step2.parallel_tool_calls, true);
  assert.deepEqual(step2.reasoning, { effort: 'low' });
  assert.deepEqual(step2.input, [
    {
      type: 'function_call_output',
      call_id: 'call_schedule',
      output: JSON.stringify({ ok: true, tool: 'get_today_schedule' }),
    },
    {
      type: 'function_call_output',
      call_id: 'call_slots',
      output: JSON.stringify({ ok: true, tool: 'get_free_slots' }),
    },
  ]);

  assert.equal(result.provider, 'openai');
  assert.equal(result.model, 'gpt-6.1-terra');
  assert.equal(result.stepsUsed, 2);
  assert.deepEqual(result.toolCallsExecuted, ['get_today_schedule', 'get_free_slots']);
  assert.equal(result.text, '오후 3시부터 4시 사이에 집중 블록을 넣기 좋아요.');
  assert.deepEqual(result.usage, { inputTokens: 300, outputTokens: 80 });
});

test('OpenAIResponsesAdapter handles output_text fallback and maxSteps tool cutoff gracefully', async () => {
  const capturedParams: OpenAI.Responses.ResponseCreateParamsNonStreaming[] = [];

  const fakeClient: OpenAIResponsesClientLike = {
    responses: {
      async create(params) {
        capturedParams.push(params);
        if (capturedParams.length === 1) {
          return {
            id: 'resp_loop_1',
            output: [
              {
                type: 'function_call',
                call_id: 'call_1',
                name: 'get_today_schedule',
                arguments: '{}',
              },
            ],
          };
        }
        return {
          id: 'resp_final',
          output_text: '',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: '일정을 바탕으로 정리해 드렸어요.' }],
            },
          ],
        };
      },
    },
  };

  const adapter = new OpenAIResponsesAdapter({
    model: 'gpt-6.1-terra',
    client: fakeClient,
  });

  const result = await adapter.runAgentLoop({
    systemPrompt: 'sys',
    conversation: [{ role: 'user', content: '요약해줘' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 1,
    executeTools: async (calls) =>
      calls.map((c) => ({ callId: c.callId, name: c.name, outputJson: '{}' })),
  });

  assert.equal(capturedParams.length, 2);
  assert.equal(capturedParams[1]!.tool_choice, 'none');
  assert.equal(capturedParams[1]!.previous_response_id, 'resp_loop_1');
  assert.equal(result.text, '일정을 바탕으로 정리해 드렸어요.');
  assert.equal(result.stepsUsed, 2);
});

test('AnthropicMessagesAdapter preserves thinking blocks verbatim, executes parallel tools, and uses output_config.effort', async () => {
  const capturedParams: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const thinkingBlock = {
    type: 'thinking' as const,
    thinking: '일정과 빈 시간을 먼저 동시에 조회해야겠다.',
    signature: 'sig_opaque_12345',
  };
  const redactedThinkingBlock = {
    type: 'redacted_thinking' as const,
    data: 'encrypted_blob_xyz',
  };

  const fakeClient: AnthropicMessagesClientLike = {
    messages: {
      async create(params) {
        capturedParams.push(structuredClone(params));

        if (capturedParams.length === 1) {
          return {
            id: 'msg_1',
            content: [
              thinkingBlock,
              redactedThinkingBlock,
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'get_today_schedule',
                input: { dayISO: '2026-12-07' },
              },
              {
                type: 'tool_use',
                id: 'toolu_2',
                name: 'get_free_slots',
                input: { minMinutes: 30 },
              },
            ],
            stop_reason: 'tool_use',
            usage: { input_tokens: 210, output_tokens: 90 },
          };
        }

        return {
          id: 'msg_2',
          content: [
            { type: 'text', text: '오늘 비어 있는 15:00~16:00에 가벼운 목표 실행을 추천해요.' },
          ],
          stop_reason: 'end_turn',
          usage: { input_tokens: 340, output_tokens: 55 },
        };
      },
    },
  };

  const adapter = new AnthropicMessagesAdapter({
    model: 'claude-sonnet-5-5',
    reasoningEffort: 'none',
    client: fakeClient,
  });

  const executedBatches: string[][] = [];
  const result = await adapter.runAgentLoop({
    systemPrompt: '한국어 코치 시스템 프롬프트',
    conversation: [{ role: 'user', content: '오늘 일정 봐줘' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 4,
    executeTools: async (calls) => {
      executedBatches.push(calls.map((c) => c.name));
      return [
        {
          callId: calls[0]!.callId,
          name: calls[0]!.name,
          outputJson: '{"events":[]}',
        },
        {
          callId: calls[1]!.callId,
          name: calls[1]!.name,
          outputJson: '{"error":"timeout"}',
          isError: true,
        },
      ];
    },
  });

  assert.equal(capturedParams.length, 2);

  const step1 = capturedParams[0]!;
  assert.equal(step1.model, 'claude-sonnet-5-5');
  assert.equal(step1.max_tokens, 4096);
  assert.equal(step1.system, '한국어 코치 시스템 프롬프트');
  assert.deepEqual(step1.output_config, { effort: 'low' });
  assert.equal('temperature' in step1, false);
  const secondTool = step1.tools?.[1];
  assert.ok(secondTool && 'input_schema' in secondTool);
  assert.equal(secondTool.input_schema.type, 'object');

  assert.deepEqual(executedBatches, [['get_today_schedule', 'get_free_slots']]);

  const step2 = capturedParams[1]!;
  assert.equal(step2.messages.length, 3);
  const assistantFollowup = step2.messages[1]!;
  assert.equal(assistantFollowup.role, 'assistant');
  assert.ok(Array.isArray(assistantFollowup.content));
  assert.deepEqual(assistantFollowup.content[0], thinkingBlock);
  assert.deepEqual(assistantFollowup.content[1], redactedThinkingBlock);
  assert.equal(assistantFollowup.content.length, 4);

  const toolResultsMsg = step2.messages[2]!;
  assert.equal(toolResultsMsg.role, 'user');
  assert.deepEqual(toolResultsMsg.content, [
    {
      type: 'tool_result',
      tool_use_id: 'toolu_1',
      content: '{"events":[]}',
    },
    {
      type: 'tool_result',
      tool_use_id: 'toolu_2',
      content: '{"error":"timeout"}',
      is_error: true,
    },
  ]);

  assert.equal(result.provider, 'anthropic');
  assert.equal(result.model, 'claude-sonnet-5-5');
  assert.equal(result.stepsUsed, 2);
  assert.deepEqual(result.toolCallsExecuted, ['get_today_schedule', 'get_free_slots']);
  assert.equal(result.text, '오늘 비어 있는 15:00~16:00에 가벼운 목표 실행을 추천해요.');
  assert.deepEqual(result.usage, { inputTokens: 550, outputTokens: 145 });
});

test('AnthropicMessagesAdapter handles maxSteps cutoff with tool_choice none and fallback text', async () => {
  const capturedParams: Anthropic.MessageCreateParamsNonStreaming[] = [];

  const fakeClient: AnthropicMessagesClientLike = {
    messages: {
      async create(params) {
        capturedParams.push(structuredClone(params));
        if (capturedParams.length === 1) {
          return {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_loop',
                name: 'get_today_schedule',
                input: {},
              },
            ],
            stop_reason: 'tool_use',
          };
        }
        return {
          content: [],
          stop_reason: 'end_turn',
        };
      },
    },
  };

  const adapter = new AnthropicMessagesAdapter({
    model: 'claude-sonnet-5-5',
    reasoningEffort: 'low',
    client: fakeClient,
  });

  const result = await adapter.runAgentLoop({
    systemPrompt: 'sys',
    conversation: [{ role: 'user', content: '알려줘' }],
    tools: SAMPLE_TOOLS,
    maxSteps: 1,
    executeTools: async (calls) =>
      calls.map((c) => ({ callId: c.callId, name: c.name, outputJson: '{}' })),
  });

  assert.equal(capturedParams.length, 2);
  assert.deepEqual(capturedParams[1]!.tool_choice, { type: 'none' });
  assert.equal(result.stepsUsed, 2);
  assert.ok(result.text.length > 0);
});

test('buildSystemPrompt formats live context, memory, and coaching guidelines', () => {
  const memory = emptyAssistantMemory();
  memory.preferences.preferredFocusWindows = ['09:00-11:30'];
  memory.preferences.needsBufferBetweenEvents = true;
  memory.preferences.weekendRestPreferred = true;
  memory.preferences.notes = ['점심 직후에는 가벼운 일정 선호'];
  memory.goals.push({
    id: 'goal_1',
    title: '영어 회화 30분',
    targetOutcome: '주 3회 30분 말하기 연습',
    deadlineISO: '2026-12-31',
    weeklyTargetMinutes: 90,
    milestones: ['스크립트 정리'],
    createdAt: '2026-12-01T00:00:00Z',
  });
  memory.recentDismissals = ['새벽 러닝'];

  const prompt = buildSystemPrompt({
    dayISO: '2026-12-07',
    nowISO: '2026-12-07T09:30:00+09:00',
    timezone: 'Asia/Seoul',
    memory,
  });

  assert.match(prompt, /2026-12-07/);
  assert.match(prompt, /Asia\/Seoul/);
  assert.match(prompt, /09:00-11:30/);
  assert.match(prompt, /영어 회화 30분/);
  assert.match(prompt, /새벽 러닝/);
  assert.match(prompt, /evaluate_goal_pace/);
  assert.match(prompt, /propose_add_event/);
  assert.match(prompt, /manage_assistant_memory/);
  assert.match(prompt, /\[출력 형식 및 분량 규칙\]/);
  assert.match(prompt, /250자/);
  assert.match(prompt, /안녕하세요! 저는 일정과 일상을 함께 챙기는 플래너 코치예요\./);
  assert.match(prompt, /📅 일정/);
  assert.match(prompt, /⏰ 빈 시간/);
  assert.match(prompt, /🌱 목표/);
  assert.match(prompt, /11시 운동.*몇 시까지/);
  assert.match(prompt, /초안 카드.*확정/);
  assert.match(prompt, /출발일.*캘린더.*저장/);
  assert.match(prompt, /사용자가.*확인.*시간/);
  assert.match(prompt, /시작 시각과 종료 시각.*혼동/);
  assert.match(prompt, /시간이 변경되었을 수.*오류/);
  assert.match(prompt, /사용자.*11월 5일.*1월 5일/);
  assert.match(prompt, /isOverpacked: true/);
});

test('OpenAI fallback uses its own key and model independently of Claude overrides', () => {
  const fallback = resolveOpenAIFallbackFromEnv({
    ASSISTANT_LLM_PROVIDER: 'anthropic',
    ASSISTANT_LLM_MODEL: 'claude-custom',
    ASSISTANT_LLM_BASE_URL: 'https://anthropic.example',
    ANTHROPIC_API_KEY: 'anthropic-test',
    OPENAI_API_KEY: 'openai-test',
  });
  assert.equal(fallback?.provider, 'openai');
  assert.equal(fallback?.model, 'gpt-5.6-terra');
  assert.equal(resolveOpenAIFallbackFromEnv({ ASSISTANT_LLM_API_KEY: 'shared-anthropic-key' }), null);
});
