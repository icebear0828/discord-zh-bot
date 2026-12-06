import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { stripCotBlocks } from '../../src/services/aiCompiler.js';
import * as aiServiceFacade from '../../src/services/aiService.js';
import { AiService } from '../../src/services/aiService.js';
import {
  AiChatArchiveWriter,
  formatArchiveDateKey,
  mergeAssistantReasoning,
  type AiChatArchiveRecord,
} from '../../src/services/ai/aiChatArchive.js';
import { LlmClient, type LlmChatResponse } from '../../src/services/llmClient.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createSampleRecord(overrides: Partial<AiChatArchiveRecord> = {}): AiChatArchiveRecord {
  return {
    timestamp: '2026-12-01T04:15:00.000Z',
    guildId: 'guild-test-1',
    channelId: 'chan-rp-1',
    userId: 'user-test-1',
    model: 'paid/gemini-4-argon',
    presetId: 'default-chat',
    cardId: 'community',
    personaName: '测试角色',
    requestMessages: [
      { role: 'system', content: '你是测试角色。' },
      { role: 'user', content: '今晚风有点冷，抱一下。' },
    ],
    assistantReply: '我往你怀里缩了缩，把冰凉的指尖塞进你的掌心：“那就抱紧一点呀。”',
    usage: {
      promptTokens: 120,
      completionTokens: 42,
      totalTokens: 162,
      estimated: false,
      costUsd: 0.00045,
      latencyMs: 850,
    },
    ...overrides,
  };
}

function makeJsonFetchResponse(body: Record<string, unknown>, status = 200): typeof fetch {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
}

describe('AiChatArchiveWriter & aiReplyGenerator integration', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'bot-chat-archive-test-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ensures .gitignore excludes ./data/ai-chat-archive/*.jsonl from public git tracking', () => {
    expect(aiServiceFacade.AiChatArchiveWriter).toBe(AiChatArchiveWriter);
    expect(aiServiceFacade.formatArchiveDateKey).toBe(formatArchiveDateKey);
    const ignored = execFileSync(
      'git',
      ['check-ignore', 'data/ai-chat-archive/2026-12-01.jsonl'],
      { cwd: repoRoot, encoding: 'utf8' },
    ).trim();
    expect(ignored).toBe('data/ai-chat-archive/2026-12-01.jsonl');
  });

  it('formats daily YYYY-MM-DD keys according to configured timezone', () => {
    // 2026-12-01T17:30:00Z is 2026-12-02 01:30 in Asia/Shanghai
    const tsMs = Date.parse('2026-12-01T17:30:00.000Z');
    expect(formatArchiveDateKey(tsMs, 'UTC')).toBe('2026-12-01');
    expect(formatArchiveDateKey(tsMs, 'Asia/Shanghai')).toBe('2026-12-02');
  });

  it('creates 0700 archive dir and 0600 daily JSONL file, tightening pre-existing looser modes', async () => {
    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'nested', 'ai-chat-archive');
    fs.mkdirSync(archiveDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(archiveDir, 0o755);

    const preExistingFile = path.join(archiveDir, '2026-12-01.jsonl');
    fs.writeFileSync(preExistingFile, '', { mode: 0o644 });
    fs.chmodSync(preExistingFile, 0o644);

    const fixedNow = Date.parse('2026-12-01T04:15:00.000Z');
    const writer = new AiChatArchiveWriter({
      enabled: true,
      archiveDir,
      timezone: 'Asia/Shanghai',
      nowFn: () => fixedNow,
    });

    writer.enqueue(createSampleRecord({ userId: 'user-1' }));
    writer.enqueue(createSampleRecord({ userId: 'user-2' }));
    await writer.flush();

    const dirStat = fs.statSync(archiveDir);
    expect(dirStat.mode & 0o777).toBe(0o700);

    const fileStat = fs.statSync(preExistingFile);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const lines = fs
      .readFileSync(preExistingFile, 'utf8')
      .trim()
      .split('\n');
    expect(lines).toHaveLength(2);

    const parsed0 = JSON.parse(lines[0] ?? '') as AiChatArchiveRecord;
    const parsed1 = JSON.parse(lines[1] ?? '') as AiChatArchiveRecord;
    expect(parsed0.userId).toBe('user-1');
    expect(parsed1.userId).toBe('user-2');
    expect(parsed0.assistantReply).toContain('那就抱紧一点呀');
  });

  it('compacts oversized base64 data image URLs in requestMessages while preserving text verbatim', async () => {
    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'archive');
    const fixedNow = Date.parse('2026-12-01T04:15:00.000Z');
    const writer = new AiChatArchiveWriter({
      enabled: true,
      archiveDir,
      timezone: 'UTC',
      nowFn: () => fixedNow,
    });

    const hugeDataUrl = `data:image/png;base64,${'A'.repeat(8192)}`;
    const tinyDataUrl = 'data:image/png;base64,iVBORw0KGgo=';

    await writer.append(
      createSampleRecord({
        requestMessages: [
          { role: 'system', content: '系统提示词不变' },
          {
            role: 'user',
            content: [
              { type: 'text', text: '看看这两张图' },
              { type: 'image_url', image_url: { url: hugeDataUrl } },
              { type: 'image_url', image_url: { url: tinyDataUrl } },
            ],
          },
        ],
      }),
    );

    const filePath = path.join(archiveDir, '2026-12-01.jsonl');
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8').trim()) as AiChatArchiveRecord;
    expect(saved.requestMessages[0]).toEqual({ role: 'system', content: '系统提示词不变' });
    const userParts = saved.requestMessages[1]?.content;
    expect(Array.isArray(userParts)).toBe(true);
    if (Array.isArray(userParts)) {
      expect(userParts[0]).toEqual({ type: 'text', text: '看看这两张图' });
      const compactedPart = userParts[1];
      expect(compactedPart?.type).toBe('image_url');
      if (compactedPart?.type === 'image_url') {
        expect(compactedPart.image_url.url.length).toBeLessThan(200);
        expect(compactedPart.image_url.url).toContain('data:image/png;base64,[omitted:');
      }
      expect(userParts[2]).toEqual({ type: 'image_url', image_url: { url: tinyDataUrl } });
    }
  });

  it('performs zero filesystem writes when enabled is false', async () => {
    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'disabled-archive');
    const writer = new AiChatArchiveWriter({
      enabled: false,
      archiveDir,
      timezone: 'Asia/Shanghai',
    });

    await writer.init();
    writer.enqueue(createSampleRecord());
    await writer.flush();

    expect(fs.existsSync(archiveDir)).toBe(false);
  });

  it('swallows archive I/O errors without throwing or leaking sensitive conversation text', async () => {
    const rootDir = makeTempDir();
    const blockerFile = path.join(rootDir, 'blocker-file');
    fs.writeFileSync(blockerFile, 'not-a-directory', 'utf8');

    const capturedWarnings: string[] = [];
    const writer = new AiChatArchiveWriter({
      enabled: true,
      archiveDir: path.join(blockerFile, 'cannot-mkdir-under-file'),
      timezone: 'Asia/Shanghai',
      onError: (msg) => capturedWarnings.push(msg),
    });

    const secretReply = '绝密对话内容不应出现在错误日志中';
    await expect(
      writer.append(createSampleRecord({ assistantReply: secretReply })),
    ).resolves.toBeUndefined();

    expect(capturedWarnings.length).toBe(1);
    expect(capturedWarnings[0]).not.toContain(secretReply);
  });

  it('archives ok non-empty non-refusal replies from AiService.generateReply with full metadata', async () => {
    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'live-archive');
    const packsDir = path.join(rootDir, 'packs');
    const db = createDatabase(':memory:');

    try {
      const guildConfigRepo = new GuildConfigRepo(db);
      const aiMemoryRepo = new AiMemoryRepo(db);
      const packStore = new AiPackStore(packsDir);
      packStore.ensureInitialized();

      const llmClient = new LlmClient(
        {
          baseUrl: 'https://llm.example.invalid/v1',
          apiKey: 'mock-key',
          model: 'paid/gemini-4-argon',
          timeoutMs: 10_000,
        },
        {
          fetchFn: makeJsonFetchResponse({
            id: 'chatcmpl-1',
            model: 'gemini-4-argon',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    '<think>内部推理不入正文</think>我轻轻握住你的手：“今晚一直在等你回来呢。”[MEMORY:preference: 喜欢睡前聊天]',
                },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 210,
              completion_tokens: 35,
              total_tokens: 245,
            },
          }),
        },
      );

      const fixedNow = Date.parse('2026-12-01T05:00:00.000Z');
      const archiveWriter = new AiChatArchiveWriter({
        enabled: true,
        archiveDir,
        timezone: 'Asia/Shanghai',
        nowFn: () => fixedNow,
      });

      const aiService = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        llmClient,
        fetch,
        packStore,
        undefined,
        'Asia/Shanghai',
        archiveWriter,
      );

      const res = await aiService.generateReply(
        {
          guildId: 'guild-rp-1',
          channelId: 'chan-wenai-1',
          userId: 'user-partner-1',
          userName: '测试伙伴',
          messageId: 'msg-101',
          messageTimestamp: fixedNow,
          userContent: '我回来啦，今天想我没？',
        },
        'bot-test-id',
      );

      expect(res.ok).toBe(true);
      await archiveWriter.flush();

      const archiveFile = path.join(archiveDir, '2026-12-01.jsonl');
      expect(fs.existsSync(archiveFile)).toBe(true);
      expect(fs.statSync(archiveFile).mode & 0o777).toBe(0o600);

      const lines = fs.readFileSync(archiveFile, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);

      const record = JSON.parse(lines[0] ?? '') as AiChatArchiveRecord;
      expect(record.timestamp).toBe('2026-12-01T05:00:00.000Z');
      expect(record.guildId).toBe('guild-rp-1');
      expect(record.channelId).toBe('chan-wenai-1');
      expect(record.userId).toBe('user-partner-1');
      expect(record.model).toBe('paid/gemini-4-argon');
      expect(record.presetId).toBe('default-chat');
      expect(record.cardId).toBeTruthy();
      expect(record.personaName).toBeTruthy();
      expect(Array.isArray(record.requestMessages)).toBe(true);
      expect(record.requestMessages.length).toBeGreaterThanOrEqual(2);
      expect(record.assistantReply).toBe('我轻轻握住你的手：“今晚一直在等你回来呢。”');
      expect(record.assistantReply).not.toContain('<think>');
      expect(record.assistantReply).not.toContain('[MEMORY:');
      expect(record.assistantReasoning).toBe('内部推理不入正文');
      expect(record.usage.promptTokens).toBe(210);
      expect(record.usage.completionTokens).toBe(35);
      expect(record.usage.totalTokens).toBe(245);
    } finally {
      db.close();
    }
  });

  it('captures assistantReasoning from SSE delta.reasoning_content, JSON reasoning_content, and <|thought|> / <|channel>thought CoT without changing Discord replies', async () => {
    expect(
      stripCotBlocks('<|thought|>\n内层思考A\n<|/thought|>\n可见正文A', {
        enabled: true,
        tags: ['think', 'thinking'],
      }),
    ).toEqual({
      cleaned: '可见正文A',
      extractedCot: '内层思考A',
    });

    expect(
      stripCotBlocks('<|channel>thought\nGemma原生思考通道\n<channel|>可见正文B', {
        enabled: true,
        tags: ['think', 'thinking'],
      }),
    ).toEqual({
      cleaned: '可见正文B',
      extractedCot: 'Gemma原生思考通道',
    });

    expect(mergeAssistantReasoning('上游推理', '上游推理')).toBe('上游推理');
    expect(mergeAssistantReasoning('上游推理', '内联推理')).toBe('上游推理\n---\n内联推理');
    expect(mergeAssistantReasoning(undefined, '   ')).toBe('');

    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'reasoning-archive');
    const db = createDatabase(':memory:');

    try {
      const guildConfigRepo = new GuildConfigRepo(db);
      const aiMemoryRepo = new AiMemoryRepo(db);
      const fixedNow = Date.parse('2026-12-01T07:00:00.000Z');
      const archiveWriter = new AiChatArchiveWriter({
        enabled: true,
        archiveDir,
        timezone: 'Asia/Shanghai',
        nowFn: () => fixedNow,
      });

      const encoder = new TextEncoder();
      let turnIdx = 0;
      const llmClient = new LlmClient(
        {
          baseUrl: 'https://llm.example.invalid/v1',
          apiKey: 'mock-key',
          model: 'paid/gemini-4-argon',
          timeoutMs: 10_000,
        },
        {
          fetchFn: async () => {
            turnIdx++;
            if (turnIdx === 1) {
              // Turn 1: SSE delta.reasoning_content + clean delta.content
              const sseFrames = [
                'data: {"model":"gemini-4-argon","choices":[{"delta":{"reasoning_content":"SSE推理片段1：识别群友调侃语气。\\n"}}]}\n\n',
                'data: {"choices":[{"delta":{"reasoning_content":"SSE推理片段2：短平快回敬。"}}]}\n\n',
                'data: {"choices":[{"delta":{"content":"少来这套，先把欠我的奶茶补上。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":30,"total_tokens":130}}\n\n',
                'data: [DONE]\n\n',
              ];
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    for (const frame of sseFrames) {
                      controller.enqueue(encoder.encode(frame));
                    }
                    controller.close();
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
              );
            }
            if (turnIdx === 2) {
              // Turn 2: JSON message.reasoning_content + <|thought|>...<|/thought|> inline CoT
              return new Response(
                JSON.stringify({
                  model: 'gemini-4-argon',
                  choices: [
                    {
                      message: {
                        role: 'assistant',
                        reasoning_content: 'API字段推理：确认双人互动节奏',
                        content: '<|thought|>标签内补充微表情设计<|/thought|>我偏过头轻哼了一声，耳尖却有点发烫。',
                      },
                      finish_reason: 'stop',
                    },
                  ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              );
            }
            // Turn 3: Plain reply with zero reasoning -> assistantReasoning omitted
            return new Response(
              JSON.stringify({
                model: 'gemini-4-argon',
                choices: [{ message: { role: 'assistant', content: '早安呀，今天天气真不错。' } }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        },
      );

      const aiService = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        llmClient,
        fetch,
        undefined,
        undefined,
        'Asia/Shanghai',
        archiveWriter,
      );

      const r1 = await aiService.generateReply({
        guildId: 'g-r',
        channelId: 'c-r',
        userId: 'u-r',
        userName: '测试员',
        messageId: 'mr-1',
        userContent: '请我喝杯奶茶呗',
      });
      const r2 = await aiService.generateReply({
        guildId: 'g-r',
        channelId: 'c-r',
        userId: 'u-r',
        userName: '测试员',
        messageId: 'mr-2',
        userContent: '靠近盯着你看',
      });
      const r3 = await aiService.generateReply({
        guildId: 'g-r',
        channelId: 'c-r',
        userId: 'u-r',
        userName: '测试员',
        messageId: 'mr-3',
        userContent: '早安',
      });

      expect(r1.ok && r1.replyText).toBe('少来这套，先把欠我的奶茶补上。');
      expect(r2.ok && r2.replyText).toBe('我偏过头轻哼了一声，耳尖却有点发烫。');
      expect(r3.ok && r3.replyText).toBe('早安呀，今天天气真不错。');

      await archiveWriter.flush();

      const archiveFile = path.join(archiveDir, '2026-12-01.jsonl');
      const rows = fs
        .readFileSync(archiveFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as AiChatArchiveRecord);
      expect(rows).toHaveLength(3);

      expect(rows[0]?.assistantReply).toBe('少来这套，先把欠我的奶茶补上。');
      expect(rows[0]?.assistantReasoning).toBe(
        'SSE推理片段1：识别群友调侃语气。\nSSE推理片段2：短平快回敬。',
      );

      expect(rows[1]?.assistantReply).toBe('我偏过头轻哼了一声，耳尖却有点发烫。');
      expect(rows[1]?.assistantReasoning).toBe(
        'API字段推理：确认双人互动节奏\n---\n标签内补充微表情设计',
      );

      expect(rows[2]?.assistantReply).toBe('早安呀，今天天气真不错。');
      expect(rows[2]?.assistantReasoning).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('skips archiving on LLM errors, memory-only empty replies, and safety refusals, and never breaks chat on I/O failure', async () => {
    const rootDir = makeTempDir();
    const archiveDir = path.join(rootDir, 'skip-archive');
    const db = createDatabase(':memory:');

    try {
      const guildConfigRepo = new GuildConfigRepo(db);
      const aiMemoryRepo = new AiMemoryRepo(db);
      const fixedNow = Date.parse('2026-12-01T06:00:00.000Z');
      const archiveWriter = new AiChatArchiveWriter({
        enabled: true,
        archiveDir,
        timezone: 'Asia/Shanghai',
        nowFn: () => fixedNow,
      });

      // Case 1: Memory-only reply (cleanedText === '') -> Discord gets fallback, archive gets 0 lines
      const memoryOnlyClient = new LlmClient(
        {
          baseUrl: 'https://llm.example.invalid/v1',
          apiKey: 'mock-key',
          model: 'paid/gemini-4-argon',
          timeoutMs: 10_000,
          maxRetries: 0,
        },
        {
          fetchFn: makeJsonFetchResponse({
            choices: [{ index: 0, message: { role: 'assistant', content: '[MEMORY:note: 只记了备忘没有正文]' } }],
          }),
        },
      );
      const svcMemoryOnly = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        memoryOnlyClient,
        fetch,
        undefined,
        undefined,
        'Asia/Shanghai',
        archiveWriter,
      );
      const memRes = await svcMemoryOnly.generateReply({
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'User1',
        messageId: 'm1',
        userContent: '记住我喜欢喝茶',
      });
      expect(memRes.ok).toBe(true);

      // Case 2: Safety refusal exhausted -> status === 'error' -> archive gets 0 lines
      const refusalClient = new LlmClient(
        {
          baseUrl: 'https://llm.example.invalid/v1',
          apiKey: 'mock-key',
          model: 'paid/gemini-4-argon',
          timeoutMs: 10_000,
          maxRetries: 0,
        },
        {
          fetchFn: makeJsonFetchResponse({
            choices: [{ index: 0, message: { role: 'assistant', content: '抱歉，我无法满足这个请求。' } }],
          }),
          sleepFn: async () => undefined,
        },
      );
      const svcRefusal = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        refusalClient,
        fetch,
        undefined,
        undefined,
        'Asia/Shanghai',
        archiveWriter,
      );
      const refRes = await svcRefusal.generateReply({
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'User1',
        messageId: 'm2',
        userContent: '测试拒答',
      });
      expect(refRes.ok).toBe(false);

      // Case 3: Bypassed refusal stub on custom LlmClient -> still blocked by aiReplyGenerator guard
      const bypassedRefusalStub = {
        isConfigured: () => true,
        getDefaultModel: () => 'paid/gemini-4-argon',
        getFallbackModel: () => '',
        chat: async (): Promise<LlmChatResponse> => ({
          content: '抱歉，我无法满足这个请求。',
          model: 'paid/gemini-4-argon',
          attempts: 1,
        }),
      } as unknown as LlmClient;
      const svcBypassRefusal = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        bypassedRefusalStub,
        fetch,
        undefined,
        undefined,
        'Asia/Shanghai',
        archiveWriter,
      );
      await svcBypassRefusal.generateReply({
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'User1',
        messageId: 'm3',
        userContent: '测试绕过校验的拒答',
      });

      await archiveWriter.flush();
      expect(fs.existsSync(path.join(archiveDir, '2026-12-01.jsonl'))).toBe(false);

      // Case 4: Broken archive target path NEVER breaks Discord chat reply
      const blockerFile = path.join(rootDir, 'blocker');
      fs.writeFileSync(blockerFile, 'x', 'utf8');
      const brokenWriter = new AiChatArchiveWriter({
        enabled: true,
        archiveDir: path.join(blockerFile, 'impossible-subdir'),
        timezone: 'Asia/Shanghai',
        onError: () => undefined,
      });
      const okClient = new LlmClient(
        {
          baseUrl: 'https://llm.example.invalid/v1',
          apiKey: 'mock-key',
          model: 'paid/gemini-4-argon',
          timeoutMs: 10_000,
        },
        {
          fetchFn: makeJsonFetchResponse({
            choices: [{ index: 0, message: { role: 'assistant', content: '正常回复不受磁盘故障影响！' } }],
          }),
        },
      );
      const svcBrokenArchive = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        okClient,
        fetch,
        undefined,
        undefined,
        'Asia/Shanghai',
        brokenWriter,
      );
      const okRes = await svcBrokenArchive.generateReply({
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'User1',
        messageId: 'm4',
        userContent: '你好',
      });
      await brokenWriter.flush();
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.replyText).toBe('正常回复不受磁盘故障影响！');
      }
    } finally {
      db.close();
    }
  });
});
