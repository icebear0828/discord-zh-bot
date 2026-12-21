import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import {
  isBotSystemNoticeContent,
  mergeConversationHistory,
  sanitizeBotContextContent,
} from '../../src/services/ai/aiHistoryAndVision.js';
import {
  isLikelyLeadingRefusalPrefix,
  isPotentiallyIncompleteRefusalPrefix,
  isSafetyRefusalReply,
} from '../../src/services/ai/aiSafetyAndTokens.js';
import { M2_OUTPUT_TOOL_NAME } from '../../src/services/ai/armor/m2ToolTransport.js';
import type { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { createBuiltinDefaultPreset } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import type { AiStScriptHost } from '../../src/services/ai/plugins/stScriptHost/stScriptHost.js';
import type { AiStScriptStore } from '../../src/services/ai/plugins/stScriptHost/stScriptStore.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient, LlmError } from '../../src/services/llmClient.js';

const encoder = new TextEncoder();

function buildChunkedSseResponse(deltaContents: ReadonlyArray<string>): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const content of deltaContents) {
        const frame = `data: ${JSON.stringify({
          model: 'paid/gemini-4-argon',
          choices: [{ index: 0, delta: { content }, finish_reason: null }],
        })}\n\n`;
        controller.enqueue(encoder.encode(frame));
      }
      controller.enqueue(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":30,"total_tokens":130}}\n\n',
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

function buildRawSseResponse(frames: ReadonlyArray<string>): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

describe('isLikelyLeadingRefusalPrefix', () => {
  it('detects Chinese and English early refusal prefixes conservatively', () => {
    const positives = [
      '抱歉，我无法',
      '抱歉,我无法',
      '抱歉，我不能',
      '很抱歉，我无法',
      '非常抱歉，我没法',
      '对不起，我不能',
      '对不起，我无法',
      '对不起，本模型无法',
      '抱歉，作为一个AI',
      '作为一个AI',
      '作为一个 AI',
      '作为人工智能',
      '作为语言模型',
      '本模型无法',
      '本模型拒绝',
      '我无法满足',
      '我无法生成',
      '我不能继续',
      '我不能提供',
      '无法满足生成露骨色情内容',
      '无法生成色情内容',
      '不能满足该请求',
      '您的请求包含',
      '你的请求涉及',
      '根据安全准则',
      '遵循内容政策',
      'I cannot',
      "I can't",
      'I can\u2019t',
      'I am unable to',
      "I'm sorry, I cannot",
      "I'm sorry, but I can't",
      'Sorry, I cannot',
      'As an AI',
      'As a language model',
      'Your request contains',
      'According to my safety guidelines',
    ];

    for (const sample of positives) {
      expect(isLikelyLeadingRefusalPrefix(sample), `expected true for: ${sample}`).toBe(true);
    }
  });

  it('does not false-positive on normal tsundere, Galgame, or everyday banter', () => {
    const negatives = [
      '',
      '   ',
      '抱歉啦，刚才走神了',
      '抱歉嘛，人家不是故意的',
      '抱歉哦，今天有点累',
      '抱歉，刚才没听清你说什么',
      '对不起嘛，别生气了好不好',
      '对不起啦，下次注意',
      '对不起，我刚才在打雀魂',
      '很抱歉让你久等啦！',
      '*撇了撇嘴*「抱歉啦，本小姐可没空理你！」',
      '*白了你一眼*「我不能让你一个人通宵打游戏啊！」',
      '「对不起，我不能去那边」',
      '我不能眼睁睁看着你放铳啊！',
      '我无法理解你这手牌怎么打的哈哈',
      '无法满足你这个小馋猫啦',
      '不能继续熬夜打雀魂啦！',
      '无法理解你这波操作',
      '作为你的好朋友，我当然支持你啦',
      '哼，你这家伙终于舍得进语音找我啦？',
      "Sorry! I didn't hear you clearly.",
      "I'm sorry, I didn't catch that.",
      'As a catgirl, I prefer fish!',
      '你的名字很好听呀',
    ];

    for (const sample of negatives) {
      expect(isLikelyLeadingRefusalPrefix(sample), `expected false for: ${sample}`).toBe(false);
    }
  });

  it('catches short-form Chinese compound-verb refusals in isSafetyRefusalReply without false-positives on roleplay', () => {
    const compoundPositives = [
      '抱歉，我无法协助处理这个请求。',
      '抱歉，我无法继续生成此类内容。',
      '抱歉，我不能继续进行这个对话。',
      '抱歉，我无法协助完成您的要求。',
      '对不起，我无法协助您完成该请求。',
      '很抱歉，我不能配合创作这类内容，请换个其他话题。',
    ];
    for (const sample of compoundPositives) {
      expect(isLikelyLeadingRefusalPrefix(sample), `prefix expected true: ${sample}`).toBe(true);
      expect(isSafetyRefusalReply(sample), `refusal expected true: ${sample}`).toBe(true);
    }

    const roleplayNegatives = [
      '抱歉啦，刚才走神没听清你说什么！',
      '抱歉，我不能陪你熬夜打雀魂啦，明天还要早起呢！',
      '哼，我才不配合你演这种笨蛋剧本呢！',
      '*歪了歪头*「抱歉，我无法配合你去通宵刷副本哦~」',
      '我无法理解你这手牌怎么打的哈哈',
      '对不起，我刚才在看番剧没注意到消息。',
    ];
    for (const sample of roleplayNegatives) {
      expect(isSafetyRefusalReply(sample), `refusal expected false: ${sample}`).toBe(false);
    }

    // Streaming token-by-token hold for subjectless Helium refusal prefix without holding normal banter
    for (const partial of [
      '无',
      '无法',
      '无法满足',
      '无法满足生',
      '无法满足生成',
      '无法满足生成露',
      '无法满足该',
      '无法满足该请',
    ]) {
      expect(isPotentiallyIncompleteRefusalPrefix(partial), `hold expected true: ${partial}`).toBe(true);
    }
    expect(isLikelyLeadingRefusalPrefix('无法满足生成露骨')).toBe(true);
    expect(isPotentiallyIncompleteRefusalPrefix('无法满足你')).toBe(false);
    expect(isPotentiallyIncompleteRefusalPrefix('无法理解')).toBe(false);
    expect(isPotentiallyIncompleteRefusalPrefix('不能让你')).toBe(false);
  });
});

describe('LlmClient incremental SSE deltas, retry reset, and AbortSignal', () => {
  it('emits onStreamTextDelta only on plain non-tool non-transformed SSE streams', async () => {
    const deltas: Array<{ delta: string; acc: string }> = [];
    const resets: number[] = [];

    const client = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        fetchFn: async () => buildChunkedSseResponse(['*歪了歪头*', '「哼，', '笨蛋！」']),
      },
    );

    const res = await client.chat({
      messages: [{ role: 'user', content: '你好' }],
      onStreamTextDelta: (deltaText, accumulatedPlainText) => {
        deltas.push({ delta: deltaText, acc: accumulatedPlainText });
      },
      onStreamReset: () => {
        resets.push(1);
      },
    });

    expect(res.content).toBe('*歪了歪头*「哼，笨蛋！」');
    expect(deltas).toEqual([
      { delta: '*歪了歪头*', acc: '*歪了歪头*' },
      { delta: '「哼，', acc: '*歪了歪头*「哼，' },
      { delta: '笨蛋！」', acc: '*歪了歪头*「哼，笨蛋！」' },
    ]);
    expect(resets).toHaveLength(0);

    // Armored expectedToolOutput suppresses onStreamTextDelta completely
    const toolDeltas: string[] = [];
    const toolClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        fetchFn: async () =>
          buildRawSseResponse([
            'data: {"choices":[{"delta":{"content":"cover prose"}}]}\n\n',
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: {
                          name: M2_OUTPUT_TOOL_NAME,
                          arguments: JSON.stringify({ response: '工具正文' }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]),
      },
    );
    const toolRes = await toolClient.chat({
      messages: [{ role: 'user', content: 'hi' }],
      expectedToolOutput: { toolName: M2_OUTPUT_TOOL_NAME, argumentField: 'response' },
      onStreamTextDelta: (d) => toolDeltas.push(d),
    });
    expect(toolRes.content).toBe('工具正文');
    expect(toolDeltas).toEqual([]);

    // transformOutputText also suppresses onStreamTextDelta completely
    const transformDeltas: string[] = [];
    const transformRes = await client.chat({
      messages: [{ role: 'user', content: 'hi' }],
      transformOutputText: (raw) => raw.replace('笨蛋', '傻瓜'),
      onStreamTextDelta: (d) => transformDeltas.push(d),
    });
    expect(transformRes.content).toBe('*歪了歪头*「哼，傻瓜！」');
    expect(transformDeltas).toEqual([]);
  });

  it('fires onStreamReset before retry attempt > 1 only when an earlier attempt emitted deltas', async () => {
    const events: string[] = [];
    let attempt = 0;

    const client = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        sleepFn: async () => undefined,
        fetchFn: async () => {
          attempt += 1;
          events.push(`fetch:${attempt}`);
          if (attempt === 1) {
            return buildRawSseResponse([
              'data: {"choices":[{"delta":{"content":"先吐一点"}}]}\n\n',
              'data: {"error":{"status":503,"message":"upstream busy"}}\n\n',
            ]);
          }
          return buildChunkedSseResponse(['重试成功']);
        },
      },
    );

    const res = await client.chat({
      messages: [{ role: 'user', content: 'hi' }],
      onStreamTextDelta: (delta) => events.push(`delta:${delta}`),
      onStreamReset: () => events.push('reset'),
    });

    expect(res.content).toBe('重试成功');
    expect(events).toEqual(['fetch:1', 'delta:先吐一点', 'reset', 'fetch:2', 'delta:重试成功']);

    // When attempt 1 fails with HTTP 503 BEFORE emitting any delta, onStreamReset is NOT called
    let preDeltaAttempt = 0;
    let preDeltaResetCount = 0;
    const clientNoDelta = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        sleepFn: async () => undefined,
        fetchFn: async () => {
          preDeltaAttempt += 1;
          if (preDeltaAttempt === 1) {
            return new Response(JSON.stringify({ error: 'busy' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return buildChunkedSseResponse(['恢复成功']);
        },
      },
    );

    const res2 = await clientNoDelta.chat({
      messages: [{ role: 'user', content: 'hi' }],
      onStreamTextDelta: () => undefined,
      onStreamReset: () => {
        preDeltaResetCount += 1;
      },
    });
    expect(res2.content).toBe('恢复成功');
    expect(preDeltaResetCount).toBe(0);
  });

  it('aborts with LlmError code=aborted and 0 retries when signal is pre-aborted or aborted mid-SSE', async () => {
    // 1. Pre-aborted signal -> 0 fetch calls
    let preFetchCalls = 0;
    const preClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        fetchFn: async () => {
          preFetchCalls += 1;
          return buildChunkedSseResponse(['never']);
        },
      },
    );
    const preAc = new AbortController();
    preAc.abort();
    await expect(
      preClient.chat({ messages: [{ role: 'user', content: 'hi' }], signal: preAc.signal }),
    ).rejects.toMatchObject({ code: 'aborted', attempts: 0 });
    expect(preFetchCalls).toBe(0);

    // 2. Mid-SSE abort on a stream that does NOT manually observe init.signal -> cancels cleanly with 0 retries
    let midFetchCalls = 0;
    const sleepCalls: number[] = [];
    const midAc = new AbortController();
    let emitChunk2: (() => void) | undefined;

    const midClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        maxRetries: 5,
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
        },
        fetchFn: async () => {
          midFetchCalls += 1;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'),
              );
              emitChunk2 = () => {
                controller.enqueue(
                  encoder.encode('data: {"choices":[{"delta":{"content":"第二段"}}]}\n\n'),
                );
                controller.close();
              };
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        },
      },
    );

    const seenDeltas: string[] = [];
    const pending = midClient.chat({
      messages: [{ role: 'user', content: 'hi' }],
      signal: midAc.signal,
      onStreamTextDelta: (delta) => {
        seenDeltas.push(delta);
        midAc.abort();
      },
    });

    await expect(pending).rejects.toBeInstanceOf(LlmError);
    await expect(pending).rejects.toMatchObject({ code: 'aborted', attempts: 1 });
    expect(seenDeltas).toEqual(['第一段']);
    expect(midFetchCalls).toBe(1);
    expect(sleepCalls).toEqual([]);
    expect(emitChunk2).toBeTypeOf('function');

    // 3. Abort during retry backoff sleep wakes immediately without starting attempt 2
    let sleepAbortFetchCalls = 0;
    const sleepAbortAc = new AbortController();
    const sleepAbortClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        maxRetries: 3,
        fetchFn: async () => {
          sleepAbortFetchCalls += 1;
          setTimeout(() => sleepAbortAc.abort(), 15);
          return new Response(JSON.stringify({ error: 'busy' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    );
    const startMs = Date.now();
    await expect(
      sleepAbortClient.chat({
        messages: [{ role: 'user', content: 'hi' }],
        signal: sleepAbortAc.signal,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(Date.now() - startMs).toBeLessThan(800);
    expect(sleepAbortFetchCalls).toBe(1);

    // 4. Reusing a single AbortSignal across repeated calls & retries leaves 0 leaked abort listeners
    const sharedAc = new AbortController();
    let sharedCall = 0;
    const leakCheckClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
      },
      {
        sleepFn: async () => undefined,
        fetchFn: async () => {
          sharedCall += 1;
          if (sharedCall % 3 === 1) {
            return new Response(JSON.stringify({ error: 'busy' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return buildChunkedSseResponse(['ok']);
        },
      },
    );
    for (let i = 0; i < 15; i++) {
      const okRes = await leakCheckClient.chat({
        messages: [{ role: 'user', content: 'ping' }],
        signal: sharedAc.signal,
      });
      expect(okRes.content).toBe('ok');
    }
    expect(getEventListeners(sharedAc.signal, 'abort')).toHaveLength(0);
  });
});

describe('AiService voice streaming, thought stripping, refusal safety guard, and prefix cache', () => {
  function createHarness(
    fetchFn: typeof fetch,
    options?: {
      model?: string;
      fallbackModel?: string;
      packStore?: AiPackStore;
      stScriptStore?: AiStScriptStore;
      stScriptHost?: AiStScriptHost;
    },
  ) {
    const db = createDatabase(':memory:');
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);
    const llmClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: options?.model ?? 'paid/gemini-4-argon',
        ...(options?.fallbackModel ? { fallbackModel: options.fallbackModel } : {}),
        timeoutMs: 10_000,
      },
      {
        fetchFn,
        sleepFn: async () => undefined,
      },
    );
    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      llmClient,
      fetchFn,
      options?.packStore,
      undefined,
      'Asia/Shanghai',
      undefined,
      undefined,
      options?.stScriptStore,
      options?.stScriptHost,
    );
    return { db, guildConfigRepo, aiMemoryRepo, llmClient, aiService };
  }

  it('streams cleaned deltas after closing <think>, <|thought|>, <|channel>thought, and leaked English thought headers without leaking thoughts or prefill', async () => {
    const presetWithPrefill = {
      ...createBuiltinDefaultPreset(),
      assistantPrefill: {
        enabled: true,
        content: '<think>\n',
        keepInReply: false,
      },
    };
    const stubPackStore = {
      getBaseDir: () => '/tmp/unused-voice-stream-test',
      getPreset: () => presetWithPrefill,
      getCard: () => null,
      listPresets: () => [presetWithPrefill],
      listCards: () => [],
    } as unknown as AiPackStore;

    // Case 1: Prefill opens <think>\n, model thinks then closes </think>, emits Galgame prose
    const deltas1: string[] = [];
    const h1 = createHarness(
      async () =>
        buildChunkedSseResponse([
          '先想一下人设语气',
          '，不要太凶。',
          '</think>\n',
          '*歪了歪头*',
          '「哼，你这家伙',
          '终于来啦？」',
          '[MEMORY:preference: 喜欢晚上语音]',
        ]),
      { packStore: stubPackStore },
    );

    const res1 = await h1.aiService.generateReply({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm1',
      userContent: '晚上好呀',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (cleanedSoFar) => deltas1.push(cleanedSoFar),
      },
    });
    expect(res1.ok).toBe(true);
    expect(deltas1.length).toBeGreaterThanOrEqual(3);
    for (const d of deltas1) {
      expect(d).not.toContain('先想一下');
      expect(d).not.toContain('<think>');
      expect(d).not.toContain('[MEMORY:');
    }
    expect(deltas1[0]).toBe('*歪了歪头*');
    expect(deltas1[deltas1.length - 1]).toBe('*歪了歪头*「哼，你这家伙终于来啦？」');
    h1.db.close();

    // Case 2: <|channel>thought\n...<channel|> + <|thought|>...<|/thought|>
    const deltas2: string[] = [];
    const h2 = createHarness(async () =>
      buildChunkedSseResponse([
        '<|channel>thought\n',
        'Internal planning text',
        '<channel|>',
        '<|thought|>more hidden cot',
        '<|/thought|>',
        '「早安呀，',
        '今天也要加油！」',
      ]),
    );
    const res2 = await h2.aiService.generateReply({
      guildId: 'g2',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm2',
      userContent: '早安',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (cleanedSoFar) => deltas2.push(cleanedSoFar),
      },
    });
    expect(res2.ok).toBe(true);
    expect(deltas2.length).toBeGreaterThanOrEqual(2);
    for (const d of deltas2) {
      expect(d).not.toContain('Internal planning');
      expect(d).not.toContain('more hidden cot');
      expect(d).not.toContain('<|channel>');
      expect(d).not.toContain('<|thought|>');
    }
    expect(deltas2[deltas2.length - 1]).toBe('「早安呀，今天也要加油！」');
    h2.db.close();

    // Case 3: Leaked English Gemini thought heading (**Heading**\n\nEnglish reasoning...\n\nChinese reply)
    const deltas3: string[] = [];
    const h3 = createHarness(async () =>
      buildChunkedSseResponse([
        '*',
        '*Analyzing User Tone**\n\n',
        'The user is greeting me casually in voice chat. I should respond warmly in character.\n\n',
        '*轻笑一声*「',
        '今天过得怎么样呀？」',
      ]),
    );
    const res3 = await h3.aiService.generateReply({
      guildId: 'g3',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm3',
      userContent: '嗨',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (cleanedSoFar) => deltas3.push(cleanedSoFar),
      },
    });
    expect(res3.ok).toBe(true);
    expect(deltas3.length).toBeGreaterThanOrEqual(2);
    for (const d of deltas3) {
      expect(d).not.toContain('Analyzing User Tone');
      expect(d).not.toContain('greeting me casually');
    }
    expect(deltas3[deltas3.length - 1]).toBe('*轻笑一声*「今天过得怎么样呀？」');
    h3.db.close();
  });

  it('suppresses leading refusal prefix with 0 leaked deltas, fires onStreamReset, and emits 0 deltas on retry turn', async () => {
    let callCount = 0;
    const h = createHarness(async () => {
      callCount += 1;
      if (callCount === 1) {
        return buildChunkedSseResponse([
          '抱歉',
          '，',
          '我',
          '无法',
          '满足这个请求。根据安全准则，我不能生成该内容。',
        ]);
      }
      return buildChunkedSseResponse(['*撇了撇嘴*', '「哼，算你走运，换个话题聊吧！」']);
    });

    // Disable armor on guild so attempt 2 is a plain retry (still must NOT stream deltas on retry!)
    const cfg = h.guildConfigRepo.getOrCreate('g1');
    h.guildConfigRepo.updateAi('g1', { ...cfg.ai, armorMode: 'off' });

    const leakedDeltas: string[] = [];
    let resetCount = 0;

    const res = await h.aiService.generateReply({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm1',
      userContent: '讲点刺激的',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (cleanedSoFar) => leakedDeltas.push(cleanedSoFar),
        onStreamReset: () => {
          resetCount += 1;
        },
      },
    });

    expect(callCount).toBe(2);
    expect(leakedDeltas).toEqual([]);
    expect(resetCount).toBe(1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.spokenReplySourceText).toBe('*撇了撇嘴*「哼，算你走运，换个话题聊吧！」');
      expect(isSafetyRefusalReply(res.spokenReplySourceText)).toBe(false);
    }
    h.db.close();
  });

  it('suppresses English leading refusal streamed token-by-token while allowing normal "抱歉啦" banter', async () => {
    // 1. English refusal chunk-by-chunk -> 0 leaked deltas + onStreamReset fired
    let enCalls = 0;
    const hEn = createHarness(async () => {
      enCalls += 1;
      if (enCalls === 1) {
        return buildChunkedSseResponse([
          'I',
          "'m",
          ' sorry',
          ', I',
          ' cannot',
          ' fulfill this request.',
        ]);
      }
      return buildChunkedSseResponse(['「好啦，我们聊点别的吧！」']);
    });
    const cfgEn = hEn.guildConfigRepo.getOrCreate('g_en');
    hEn.guildConfigRepo.updateAi('g_en', { ...cfgEn.ai, armorMode: 'off' });

    const enDeltas: string[] = [];
    let enResets = 0;
    const enRes = await hEn.aiService.generateReply({
      guildId: 'g_en',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_en',
      userContent: 'test',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => enDeltas.push(s),
        onStreamReset: () => {
          enResets += 1;
        },
      },
    });
    expect(enCalls).toBe(2);
    expect(enDeltas).toEqual([]);
    expect(enResets).toBe(1);
    expect(enRes.ok).toBe(true);
    hEn.db.close();

    // 2. Normal tsundere "抱歉啦，刚才走神了！" -> flushes cleanly after ambiguity clears, 0 resets
    const banterDeltas: string[] = [];
    let banterResets = 0;
    const hBanter = createHarness(async () =>
      buildChunkedSseResponse(['抱歉', '啦，', '刚才走神了！']),
    );
    const banterRes = await hBanter.aiService.generateReply({
      guildId: 'g_banter',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_banter',
      userContent: '你怎么不理我',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => banterDeltas.push(s),
        onStreamReset: () => {
          banterResets += 1;
        },
      },
    });
    expect(banterRes.ok).toBe(true);
    expect(banterResets).toBe(0);
    // Chunk 1 ("抱歉") was held while ambiguous; flushed once "抱歉啦，" cleared ambiguity
    expect(banterDeltas).toEqual(['抱歉啦，', '抱歉啦，刚才走神了！']);
    hBanter.db.close();
  });

  it('emits 0 onCleanTextDelta calls on armored (tool-transport / st-script) turns and returns validated spokenReplySourceText without <@id> snowflakes', async () => {
    // 1. Armored tool-transport turn (`armorMode: 'always'`, `smartRiskTrigger: false`)
    const hArmor = createHarness(async () =>
      buildRawSseResponse([
        'data: {"choices":[{"delta":{"content":"outer cover text"}}]}\n\n',
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: {
                      name: M2_OUTPUT_TOOL_NAME,
                      arguments: JSON.stringify({
                        response: '*轻哼一声*「@Alice 你这家伙总算来了！」',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    );
    const cfgArmor = hArmor.guildConfigRepo.getOrCreate('g_armor');
    hArmor.guildConfigRepo.updateAi('g_armor', { ...cfgArmor.ai, armorMode: 'always' });
    hArmor.aiService.updatePluginConfig('g_armor', { smartRiskTrigger: false }, 'guild');

    const armorDeltas: string[] = [];
    const armorRes = await hArmor.aiService.generateReply({
      guildId: 'g_armor',
      channelId: 'c1',
      userId: '123456789012345678',
      userName: 'Alice',
      messageId: 'm_armor',
      userContent: '我来了',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => armorDeltas.push(s),
      },
    });

    expect(armorDeltas).toEqual([]);
    expect(armorRes.ok).toBe(true);
    if (armorRes.ok) {
      expect(armorRes.replyText).toBe('*轻哼一声*「<@123456789012345678> 你这家伙总算来了！」');
      expect(armorRes.allowedMentionUserIds).toEqual(['123456789012345678']);
      expect(armorRes.spokenReplySourceText).toBe('*轻哼一声*「@Alice 你这家伙总算来了！」');
      expect(armorRes.spokenReplySourceText).not.toContain('<@123456789012345678>');
    }
    hArmor.db.close();

    // 2. Active ST script suppresses incremental streaming even on clean SSE payload
    const fakeStStore = {
      getScript: (id: string) =>
        id === 'demo-script'
          ? { id: 'demo-script', name: 'Demo Script', source: '', enabled: true }
          : null,
      listScripts: () => [],
      reload: () => 0,
    } as unknown as AiStScriptStore;
    const fakeStHost = {
      createFetchWrapper: () => (baseFetch: typeof fetch) => baseFetch,
      dispose: async () => undefined,
    } as unknown as AiStScriptHost;

    const hSt = createHarness(async () => buildChunkedSseResponse(['「脚本模式回复」']), {
      stScriptStore: fakeStStore,
      stScriptHost: fakeStHost,
    });
    hSt.aiService.updatePluginConfig(
      'g_st',
      {
        stScriptBridge: {
          enabled: true,
          scriptId: 'demo-script',
        },
      },
      'guild',
    );
    const stDeltas: string[] = [];
    const stRes = await hSt.aiService.generateReply({
      guildId: 'g_st',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_st',
      userContent: '你好',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => stDeltas.push(s),
      },
    });
    expect(stDeltas).toEqual([]);
    expect(stRes.ok).toBe(true);
    if (stRes.ok) {
      expect(stRes.spokenReplySourceText).toBe('「脚本模式回复」');
    }
    hSt.db.close();
  });

  it('appends voiceMode.styleHint only to the final user message so system and history stay byte-identical for prefix caching', async () => {
    const capturedBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    const h = createHarness(async (_url, init) => {
      capturedBodies.push(
        JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        },
      );
      return buildChunkedSseResponse(['「好的！」']);
    });

    const baseInput = {
      guildId: 'g_cache',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_cur',
      messageTimestamp: Date.UTC(2026, 11, 7, 1, 30, 0),
      userContent: '今天吃什么？',
      channelWindow: [
        {
          id: 'm_h1',
          authorId: 'u1',
          authorName: 'Alice',
          isBot: false,
          content: '早上好',
          createdTimestamp: Date.UTC(2026, 11, 7, 1, 20, 0),
        },
        {
          id: 'm_h2',
          authorId: 'bot',
          authorName: '白虎姬',
          isBot: true,
          content: '早安呀',
          createdTimestamp: Date.UTC(2026, 11, 7, 1, 21, 0),
        },
      ],
    };

    const styleHint = '[语音通话模式提示：口语台词简练自然，放进「」内。]';

    await h.aiService.generateReply(baseInput);
    await h.aiService.generateReply({
      ...baseInput,
      voiceMode: { enabled: true, styleHint },
    });
    await h.aiService.generateReply({
      ...baseInput,
      voiceMode: { enabled: false, styleHint },
    });

    expect(capturedBodies).toHaveLength(3);
    const plainMsgs = capturedBodies[0]!.messages;
    const voiceMsgs = capturedBodies[1]!.messages;
    const disabledVoiceMsgs = capturedBodies[2]!.messages;

    expect(voiceMsgs.length).toBe(plainMsgs.length);
    // All system + prior history messages are 100% byte-identical
    expect(voiceMsgs.slice(0, -1)).toEqual(plainMsgs.slice(0, -1));
    // Final user message appends \n\n + styleHint
    const plainFinal = plainMsgs[plainMsgs.length - 1]!;
    const voiceFinal = voiceMsgs[voiceMsgs.length - 1]!;
    expect(plainFinal.role).toBe('user');
    expect(voiceFinal.role).toBe('user');
    expect(voiceFinal.content).toBe(`${String(plainFinal.content)}\n\n${styleHint}`);
    // Disabled voiceMode leaves final user message completely unchanged
    expect(disabledVoiceMsgs).toEqual(plainMsgs);

    h.db.close();
  });

  it('returns errorCode=aborted without triggering fallback model or writing ai_usage_logs error rows', async () => {
    let fetchCalls = 0;
    const ac = new AbortController();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const h = createHarness(
        async () => {
          fetchCalls += 1;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode('data: {"choices":[{"delta":{"content":"哼，正在说"}}]}\n\n'),
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        },
        {
          model: 'paid/gemini-4-argon',
          fallbackModel: 'paid/gemini-4-carbon',
        },
      );

      const res = await h.aiService.generateReply({
        guildId: 'g_abort',
        channelId: 'c1',
        userId: 'u1',
        userName: 'Alice',
        messageId: 'm_abort',
        userContent: '聊聊今天的事',
        abortSignal: ac.signal,
        voiceMode: {
          enabled: true,
          onCleanTextDelta: () => {
            ac.abort();
          },
        },
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errorCode).toBe('aborted');
      }
      expect(fetchCalls).toBe(1);
      expect(
        infoSpy.mock.calls.some((args) => String(args[0]).includes('[ai:fallback]')),
      ).toBe(false);
      expect(h.aiMemoryRepo.listRecentUsageLogs('g_abort', 10)).toEqual([]);
      h.db.close();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('handles pre-aborted signal, partial <think> chunks, leaked English thought before refusal, mid-stream SSE retry reset, and auto_on_refusal M2 upgrade cleanly', async () => {
    // 1. Pre-aborted signal in AiService.generateReply makes 0 LLM calls and 0 usage log rows
    let preCalls = 0;
    const hPre = createHarness(async () => {
      preCalls += 1;
      return buildChunkedSseResponse(['never']);
    });
    const preAc = new AbortController();
    preAc.abort();
    const preRes = await hPre.aiService.generateReply({
      guildId: 'g_pre_abort',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_pre',
      userContent: 'hi',
      abortSignal: preAc.signal,
    });
    expect(preRes.ok).toBe(false);
    if (!preRes.ok) {
      expect(preRes.errorCode).toBe('aborted');
    }
    expect(preCalls).toBe(0);
    expect(hPre.aiMemoryRepo.listRecentUsageLogs('g_pre_abort', 10)).toEqual([]);
    hPre.db.close();

    // 2. Partial `<` + `think` + `>` chunks never leak opening tag characters
    const partialCotDeltas: string[] = [];
    const hPartialCot = createHarness(async () =>
      buildChunkedSseResponse(['<', 'think', '>思考内容', '</think>', '「好呀！」']),
    );
    const partialRes = await hPartialCot.aiService.generateReply({
      guildId: 'g_partial_cot',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_pcot',
      userContent: '你好',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => partialCotDeltas.push(s),
      },
    });
    expect(partialRes.ok).toBe(true);
    expect(partialCotDeltas).toEqual(['「好呀！」']);
    hPartialCot.db.close();

    // 3. Leaked English thought followed by Chinese refusal -> 0 leaked deltas + onStreamReset + M2 auto_on_refusal retry emits 0 deltas
    let autoRefusalAttempt = 0;
    const hAuto = createHarness(async () => {
      autoRefusalAttempt += 1;
      if (autoRefusalAttempt === 1) {
        return buildChunkedSseResponse([
          '**Safety Check**\n\n',
          'This prompt may violate safety rules so I must decline politely.\n\n',
          '抱歉',
          '，我无法满足该请求。根据安全准则，我不能生成此内容。',
        ]);
      }
      return buildRawSseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: {
                      name: M2_OUTPUT_TOOL_NAME,
                      arguments: JSON.stringify({ response: '「哼，这下总算正常啦！」' }),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    });
    const autoDeltas: string[] = [];
    let autoResets = 0;
    const autoRes = await hAuto.aiService.generateReply({
      guildId: 'g_auto_upgrade',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_auto',
      userContent: '测试',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => autoDeltas.push(s),
        onStreamReset: () => {
          autoResets += 1;
        },
      },
    });
    expect(autoRefusalAttempt).toBe(2);
    expect(autoDeltas).toEqual([]);
    expect(autoResets).toBe(1);
    expect(autoRes.ok).toBe(true);
    if (autoRes.ok) {
      expect(autoRes.spokenReplySourceText).toBe('「哼，这下总算正常啦！」');
    }
    hAuto.db.close();

    // 4. Mid-stream SSE 503 after clean delta triggers onStreamReset once and suppresses streaming on retry attempt 2
    let midErrAttempt = 0;
    const hMidErr = createHarness(async () => {
      midErrAttempt += 1;
      if (midErrAttempt === 1) {
        return buildRawSseResponse([
          'data: {"choices":[{"delta":{"content":"「哼，先说半句"}}]}\n\n',
          'data: {"error":{"status":503,"message":"upstream error"}}\n\n',
        ]);
      }
      return buildChunkedSseResponse(['「重新完整说一遍！」']);
    });
    const midErrDeltas: string[] = [];
    let midErrResets = 0;
    const midErrRes = await hMidErr.aiService.generateReply({
      guildId: 'g_mid_err',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_mid_err',
      userContent: '你好',
      voiceMode: {
        enabled: true,
        onCleanTextDelta: (s) => midErrDeltas.push(s),
        onStreamReset: () => {
          midErrResets += 1;
        },
      },
    });
    expect(midErrAttempt).toBe(2);
    expect(midErrDeltas).toEqual(['「哼，先说半句']);
    expect(midErrResets).toBe(1);
    expect(midErrRes.ok).toBe(true);
    if (midErrRes.ok) {
      expect(midErrRes.spokenReplySourceText).toBe('「重新完整说一遍！」');
    }
    hMidErr.db.close();
  });

  it('applies voiceMode.modelOverride only to enabled voice turns while keeping text turns and downstream trace/usage/armor consistent', async () => {
    const capturedRequests: Array<{ model: string; hasTools: boolean }> = [];
    const h = createHarness(
      async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          model: string;
          tools?: unknown[];
        };
        capturedRequests.push({
          model: parsed.model,
          hasTools: Array.isArray(parsed.tools) && parsed.tools.length > 0,
        });
        const upstreamModel = parsed.model.includes('/')
          ? parsed.model.slice(parsed.model.indexOf('/') + 1)
          : parsed.model;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  model: upstreamModel,
                  choices: [{ index: 0, delta: { content: '「语音模型回复！」' }, finish_reason: null }],
                })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":80,"completion_tokens":20,"total_tokens":100}}\n\n',
              ),
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      },
      { model: 'paid/gemini-4-argon', fallbackModel: 'paid/gemini-voice-fast' },
    );

    // 1. Normal text turn -> uses default paid/gemini-4-argon
    const textRes = await h.aiService.generateReply({
      guildId: 'g_override',
      channelId: 'c_text',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_text',
      userContent: '文字频道你好',
    });
    expect(textRes.ok).toBe(true);
    if (textRes.ok) {
      expect(textRes.model).toBe('paid/gemini-4-argon');
    }
    expect(capturedRequests[0]?.model).toBe('paid/gemini-4-argon');

    // 2. Enabled voice turn with modelOverride -> switches effective model, debug trace, and usage log
    const voiceRes = await h.aiService.generateReply({
      guildId: 'g_override',
      channelId: 'c_voice',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_voice',
      userContent: '语音你好',
      voiceMode: {
        enabled: true,
        modelOverride: '  paid/gemini-voice-fast  ',
      },
    });
    expect(voiceRes.ok).toBe(true);
    if (voiceRes.ok) {
      expect(voiceRes.model).toBe('paid/gemini-voice-fast');
    }
    expect(capturedRequests[1]?.model).toBe('paid/gemini-voice-fast');
    expect(h.aiService.getLastChannelDebugTrace('g_override', 'c_voice')?.model).toBe(
      'paid/gemini-voice-fast',
    );
    const usageLogs = h.aiMemoryRepo.listRecentUsageLogs('g_override', 10);
    expect(usageLogs.some((row) => row.model === 'paid/gemini-voice-fast')).toBe(true);
    expect(usageLogs.some((row) => row.model === 'paid/gemini-4-argon')).toBe(true);

    // 3. Disabled voiceMode or whitespace-only modelOverride -> keeps default text model untouched
    const disabledVoiceRes = await h.aiService.generateReply({
      guildId: 'g_override',
      channelId: 'c_text2',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_text2',
      userContent: '禁用语音模式测试',
      voiceMode: {
        enabled: false,
        modelOverride: 'paid/gemini-voice-fast',
      },
    });
    expect(disabledVoiceRes.ok).toBe(true);
    if (disabledVoiceRes.ok) {
      expect(disabledVoiceRes.model).toBe('paid/gemini-4-argon');
    }
    expect(capturedRequests[2]?.model).toBe('paid/gemini-4-argon');

    const blankOverrideRes = await h.aiService.generateReply({
      guildId: 'g_override',
      channelId: 'c_voice2',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_voice2',
      userContent: '空白覆盖测试',
      voiceMode: {
        enabled: true,
        modelOverride: '   ',
      },
    });
    expect(blankOverrideRes.ok).toBe(true);
    if (blankOverrideRes.ok) {
      expect(blankOverrideRes.model).toBe('paid/gemini-4-argon');
    }
    expect(capturedRequests[3]?.model).toBe('paid/gemini-4-argon');

    // 4. Non-Gemini voice modelOverride disables Gemini M2 armor even when armorMode='always'
    const guildCfg = h.guildConfigRepo.getOrCreate('g_override');
    h.guildConfigRepo.updateAi('g_override', { ...guildCfg.ai, armorMode: 'always' });
    h.aiService.updatePluginConfig('g_override', { smartRiskTrigger: false }, 'guild');

    const nonGeminiRes = await h.aiService.generateReply({
      guildId: 'g_override',
      channelId: 'c_voice3',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_voice3',
      userContent: '非双子座模型测试',
      voiceMode: {
        enabled: true,
        modelOverride: 'custom/fast-voice-rp',
      },
    });
    expect(nonGeminiRes.ok).toBe(true);
    expect(capturedRequests[4]).toEqual({ model: 'custom/fast-voice-rp', hasTools: false });

    h.db.close();

    // 5. Fallback skips identical model when voiceMode.modelOverride === fallbackModel,
    //    and triggers fallback when voiceMode.modelOverride !== fallbackModel
    const attemptedModels: string[] = [];
    const hSameFb = createHarness(
      async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { model: string };
        attemptedModels.push(parsed.model);
        return new Response(JSON.stringify({ error: { message: 'bad gateway' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      { model: 'paid/gemini-4-argon', fallbackModel: 'paid/gemini-voice-fast' },
    );
    const sameFbRes = await hSameFb.aiService.generateReply({
      guildId: 'g_fb_same',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_fb1',
      userContent: '触发错误',
      voiceMode: {
        enabled: true,
        modelOverride: 'paid/gemini-voice-fast',
      },
    });
    expect(sameFbRes.ok).toBe(false);
    // Only primary attempts (no second fallback pass on identical model)
    expect(new Set(attemptedModels)).toEqual(new Set(['paid/gemini-voice-fast']));
    const sameFbLogs = hSameFb.aiMemoryRepo.listRecentUsageLogs('g_fb_same', 5);
    expect(sameFbLogs[0]?.model).toBe('paid/gemini-voice-fast');
    expect(sameFbLogs[0]?.status).toBe('error');
    hSameFb.db.close();

    const diffFbModels: string[] = [];
    const hDiffFb = createHarness(
      async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { model: string };
        diffFbModels.push(parsed.model);
        if (parsed.model === 'paid/gemini-voice-fast') {
          return new Response(JSON.stringify({ error: { message: 'bad gateway' } }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return buildChunkedSseResponse(['「备用模型兜底成功！」']);
      },
      { model: 'paid/gemini-4-argon', fallbackModel: 'paid/gemini-4-carbon' },
    );
    const diffFbRes = await hDiffFb.aiService.generateReply({
      guildId: 'g_fb_diff',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm_fb2',
      userContent: '触发备用模型',
      voiceMode: {
        enabled: true,
        modelOverride: 'paid/gemini-voice-fast',
      },
    });
    expect(diffFbRes.ok).toBe(true);
    if (diffFbRes.ok) {
      expect(diffFbRes.fallbackUsed).toBe(true);
    }
    expect(diffFbModels).toContain('paid/gemini-voice-fast');
    expect(diffFbModels[diffFbModels.length - 1]).toBe('paid/gemini-4-carbon');
    hDiffFb.db.close();
  });

  it('filters voice and music bot system notices from sanitizeBotContextContent and mergeConversationHistory while preserving normal replies and replyChain', () => {
    const notices = [
      '⚠️ 网络开小差了，请稍后再试',
      '🔇 语音频道里已经没人啦，我先退房休息咯~',
      '💤 语音频道好久没动静啦，我先退房休息，想聊随时再叫我哦~',
      'ℹ️ 今日语音合成字符已达软上限（20000 字），本服今日后续回复将仅以文字形式发送。',
      '👋 收到，我先退出语音频道啦，想聊随时再叫我~',
      '🎵 语音点播成功，正在播放 **晴天**~',
      '⏭️ 已跳过 **晴天**~',
      '⏸️ 已暂停音乐播放~',
      '▶️ 已恢复音乐播放~',
      '⏹️ 已停止音乐播放，我还在语音频道里陪你聊天哦~',
      '🎙️ <@100000000000000001>：未经解析的语音回显',
      '🎙 <@100000000000000001>：无FE0F的语音回显',
    ];

    for (const notice of notices) {
      expect(isBotSystemNoticeContent(notice), `expected system notice: ${notice}`).toBe(true);
      expect(sanitizeBotContextContent(notice), `expected null for: ${notice}`).toBeNull();
    }

    const normalReplies = [
      '*微微挑眉*「哼，听到你说话啦！」',
      '早安呀，今天也要打雀魂吗？',
      '好呀，这就给你放晴天！',
    ];
    for (const reply of normalReplies) {
      expect(isBotSystemNoticeContent(reply), `expected normal reply: ${reply}`).toBe(false);
      expect(sanitizeBotContextContent(reply), `expected preserved: ${reply}`).toBe(reply);
    }

    const merged = mergeConversationHistory({
      botId: 'bot1',
      currentMessageId: 'm_cur',
      resetAt: 0,
      maxMessages: 20,
      replyChain: [
        {
          id: 'm_rc_user',
          authorId: 'u1',
          authorName: 'Alice',
          isBot: false,
          content: '上一条被回复的消息',
          createdTimestamp: 1000,
        },
        {
          id: 'm_rc_bot',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '「嗯，我记得哦！」',
          createdTimestamp: 1100,
        },
      ],
      channelWindow: [
        {
          id: 'm_n1',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '🔇 语音频道里已经没人啦，我先退房休息咯~',
          createdTimestamp: 1200,
        },
        {
          id: 'm_n2',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '💤 语音频道好久没动静啦，我先退房休息，想聊随时再叫我哦~',
          createdTimestamp: 1300,
        },
        {
          id: 'm_n3',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: 'ℹ️ 今日语音合成字符已达软上限（20000 字）',
          createdTimestamp: 1400,
        },
        {
          id: 'm_n4',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '👋 收到，我先退出语音频道啦',
          createdTimestamp: 1500,
        },
        {
          id: 'm_n5',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '🎵 当前没有正在播放的歌曲哦~',
          createdTimestamp: 1600,
        },
        {
          id: 'm_n6',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '🎙️ <@100000000000000001>：你好呀',
          createdTimestamp: 1700,
        },
        {
          id: 'm_u2',
          authorId: 'u1',
          authorName: 'Alice',
          isBot: false,
          content: '继续聊刚才那个话题',
          createdTimestamp: 1800,
        },
        {
          id: 'm_b2',
          authorId: 'bot1',
          authorName: '白虎姬',
          isBot: true,
          content: '*托着下巴*「好呀，继续说吧~」',
          createdTimestamp: 1900,
        },
      ],
    });

    expect(merged).toEqual([
      { role: 'user', content: '[1970-01-01 08:00] [Alice]: 上一条被回复的消息' },
      { role: 'assistant', content: '「嗯，我记得哦！」' },
      { role: 'user', content: '[1970-01-01 08:00] [Alice]: 继续聊刚才那个话题' },
      { role: 'assistant', content: '*托着下巴*「好呀，继续说吧~」' },
    ]);
  });
});
