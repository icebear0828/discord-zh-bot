import type { Client, Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultGuildConfig } from '../../src/config/defaults.js';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { handleMessageCreate, resetAiRuntimeGuards } from '../../src/events/messageCreate.js';
import {
  loadImageParts,
  prepareReplyTurnContext,
} from '../../src/services/ai/aiHistoryAndVision.js';
import { MAX_AI_IMAGE_BYTES, type GenerateAiReplyInput } from '../../src/services/ai/aiTypes.js';

const VALID_PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

const VALID_WEBP_HEADER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

describe('AI vision loader & Discord message attachment extraction', () => {
  it('auto-downscales >5MB high-res Discord images proportionally via proxyUrl WebP without fetching raw 8MB file', async () => {
    const requestedUrls: string[] = [];
    const parts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/Generated_Image.jpg?ex=abc',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/Generated_Image.jpg?ex=abc',
          contentType: 'image/jpeg',
          size: 8_108_169,
          width: 6336,
          height: 2688,
          name: 'Generated_Image.jpg',
        },
      ],
      async (input) => {
        requestedUrls.push(String(input));
        return new Response(VALID_WEBP_HEADER, {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        });
      },
    );

    expect(parts).toHaveLength(1);
    expect(parts[0]?.image_url.url).toBe(
      `data:image/webp;base64,${VALID_WEBP_HEADER.toString('base64')}`,
    );
    expect(requestedUrls).toHaveLength(1);
    const parsed = new URL(requestedUrls[0]!);
    expect(parsed.host).toBe('media.discordapp.net');
    expect(parsed.searchParams.get('format')).toBe('webp');
    expect(parsed.searchParams.get('width')).toBe('1280');
    expect(parsed.searchParams.get('height')).toBe('543');
  });

  it('compresses >512KB Discord PNGs via proxyUrl WebP without upscaling dimensions <= 1280px', async () => {
    const requestedUrls: string[] = [];
    const parts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/screenshot.png',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/screenshot.png',
          contentType: 'image/png',
          size: 1_800_000,
          width: 1000,
          height: 750,
          name: 'screenshot.png',
        },
      ],
      async (input) => {
        requestedUrls.push(String(input));
        return new Response(VALID_WEBP_HEADER, { status: 200 });
      },
    );

    expect(parts).toHaveLength(1);
    const parsed = new URL(requestedUrls[0]!);
    expect(parsed.searchParams.get('format')).toBe('webp');
    expect(parsed.searchParams.get('width')).toBe('1000');
    expect(parsed.searchParams.get('height')).toBe('750');
  });

  it('uses format=webp without distorting aspect ratio when >5MB Discord proxyUrl lacks width/height', async () => {
    const requestedUrls: string[] = [];
    const parts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/unknown.png',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/unknown.png',
          contentType: 'image/png',
          size: 7_200_000,
          width: null,
          height: null,
          name: 'unknown.png',
        },
      ],
      async (input) => {
        requestedUrls.push(String(input));
        return new Response(VALID_WEBP_HEADER, { status: 200 });
      },
    );

    expect(parts).toHaveLength(1);
    const parsed = new URL(requestedUrls[0]!);
    expect(parsed.searchParams.get('format')).toBe('webp');
    expect(parsed.searchParams.has('width')).toBe(false);
    expect(parsed.searchParams.has('height')).toBe(false);
  });

  it('falls back to raw url when proxyUrl fails for <=5MB files and strictly enforces 5MB post-download cap', async () => {
    const fallbackParts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/pic.png',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/pic.png',
          contentType: 'image/png',
          size: 900_000,
          width: 1600,
          height: 900,
          name: 'pic.png',
        },
      ],
      async (input) => {
        if (String(input).includes('media.discordapp.net')) {
          return new Response('bad gateway', { status: 502 });
        }
        return new Response(VALID_PNG_HEADER, { status: 200 });
      },
    );
    expect(fallbackParts).toHaveLength(1);
    expect(fallbackParts[0]?.image_url.url).toBe(
      `data:image/png;base64,${VALID_PNG_HEADER.toString('base64')}`,
    );

    const oversizedBuf = Buffer.alloc(MAX_AI_IMAGE_BYTES + 16, 0x41);
    VALID_WEBP_HEADER.copy(oversizedBuf, 0);
    const rejectedParts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/huge.png',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/huge.png',
          contentType: 'image/png',
          size: 9_000_000,
          width: 4000,
          height: 4000,
          name: 'huge.png',
        },
      ],
      async () => new Response(oversizedBuf, { status: 200 }),
    );
    expect(rejectedParts).toHaveLength(0);
  });

  it('infers MIME from signed URL pathname and magic bytes when contentType and size are null (Embed.image shape)', async () => {
    const parts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/nai-draw-387.png?ex=6b0bdf9c&hm=xyz',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/nai-draw-387.png?ex=6b0bdf9c',
          contentType: null,
          size: null,
          width: 832,
          height: 1216,
          name: null,
        },
      ],
      async () => new Response(VALID_PNG_HEADER, { status: 200 }),
    );

    expect(parts).toHaveLength(1);
    expect(parts[0]?.image_url.url).toBe(
      `data:image/png;base64,${VALID_PNG_HEADER.toString('base64')}`,
    );

    // Signed URL with query + hash and NO proxyUrl: must still rewrite cdn.discordapp.com -> media.discordapp.net
    // with proportional <=1280px WebP params when >1280px
    const cdnRequestedUrls: string[] = [];
    const cdnScaledParts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/nai-draw-388.PNG?ex=6b0bdf9c&hm=xyz#frag',
          proxyUrl: null,
          contentType: null,
          size: null,
          width: 2560,
          height: 1280,
          name: null,
        },
      ],
      async (input) => {
        cdnRequestedUrls.push(String(input));
        return new Response(VALID_WEBP_HEADER, {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        });
      },
    );
    expect(cdnScaledParts).toHaveLength(1);
    expect(cdnRequestedUrls).toHaveLength(1);
    const cdnParsed = new URL(cdnRequestedUrls[0]!);
    expect(cdnParsed.hostname).toBe('media.discordapp.net');
    expect(cdnParsed.searchParams.get('format')).toBe('webp');
    expect(cdnParsed.searchParams.get('width')).toBe('1280');
    expect(cdnParsed.searchParams.get('height')).toBe('640');
    expect(cdnParsed.searchParams.get('ex')).toBe('6b0bdf9c');
  });

  it('strips stray width/height when dimensions are unknown and skips WebP conversion for GIFs', async () => {
    const unknownUrls: string[] = [];
    await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/embed.png?ex=abc',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/embed.png?ex=abc&width=999&height=999',
          contentType: null,
          size: 2_000_000,
          width: null,
          height: null,
          name: null,
        },
      ],
      async (input) => {
        unknownUrls.push(String(input));
        return new Response(VALID_WEBP_HEADER, { status: 200 });
      },
    );
    expect(unknownUrls).toHaveLength(1);
    const strippedParsed = new URL(unknownUrls[0]!);
    expect(strippedParsed.searchParams.get('format')).toBe('webp');
    expect(strippedParsed.searchParams.has('width')).toBe(false);
    expect(strippedParsed.searchParams.has('height')).toBe(false);

    const gifHeader = Buffer.from('GIF89a\x01\x00\x01\x00', 'ascii');
    const gifUrls: string[] = [];
    const gifParts = await loadImageParts(
      [
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/anim.gif?ex=1',
          proxyUrl: 'https://media.discordapp.net/attachments/1/2/anim.gif?ex=1',
          contentType: 'image/gif',
          size: 1_500_000,
          width: 1600,
          height: 1600,
          name: 'anim.gif',
        },
      ],
      async (input) => {
        gifUrls.push(String(input));
        return new Response(gifHeader, { status: 200 });
      },
    );
    expect(gifParts).toHaveLength(1);
    expect(gifParts[0]?.image_url.url).toBe(`data:image/gif;base64,${gifHeader.toString('base64')}`);
    expect(gifUrls[0]).toBe('https://cdn.discordapp.com/attachments/1/2/anim.gif?ex=1');
  });

  it('never fabricates "你好" when an empty-text message had an image attachment that failed to load', async () => {
    const cfg = createDefaultGuildConfig('g1');
    const turnCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: '黑屌王',
        messageId: 'm-img-only',
        messageTimestamp: Date.UTC(2026, 10, 29, 10, 49, 12),
        userContent: '',
        attachments: [
          {
            url: 'https://cdn.local/unresizable-8mb.jpg',
            contentType: 'image/jpeg',
            size: 8_108_169,
            name: 'unresizable-8mb.jpg',
          },
        ],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: async () => new Response('too big', { status: 413 }),
    });

    expect(turnCtx.rawUserText).not.toBe('你好');
    expect(typeof turnCtx.userMessageContent).toBe('string');
    expect(String(turnCtx.userMessageContent)).not.toContain(': 你好');
    expect(String(turnCtx.userMessageContent)).toContain('图片');
  });

  it('extracts directRef embed.image (/画图 card), ignores rich embed avatar thumbnails, and does NOT walk deeper replyChain for images', async () => {
    resetAiRuntimeGuards();
    const db = createDatabase(':memory:');
    const guildConfigRepo = new GuildConfigRepo(db);
    const recordedInputs: GenerateAiReplyInput[] = [];

    const ctx = {
      db,
      timezone: 'Asia/Shanghai',
      repos: {
        guildConfig: guildConfigRepo,
        ticket: { getByChannel: () => null },
      },
      services: {
        leveling: { awardMessageXp: () => ({ awarded: false, leveledUp: false }) },
        worldEvent: { tryAutoSpawnOnMessage: () => null },
        ai: {
          isConfigured: () => true,
          shouldTrigger: ({ isMentioned, isReplyToBot }: { isMentioned: boolean; isReplyToBot: boolean }) =>
            isMentioned || isReplyToBot,
          generateReply: vi.fn(async (input: GenerateAiReplyInput) => {
            recordedInputs.push(input);
            return {
              ok: true as const,
              replyText: '看到了',
              chunks: ['看到了'],
              allowedMentionUserIds: [],
              storedMemoryCount: 0,
              model: 'paid/gemini-4-argon',
              attempts: 1,
              usage: {
                promptTokens: 100,
                completionTokens: 10,
                totalTokens: 110,
                estimated: false,
                costUsd: 0,
                latencyMs: 50,
              },
            };
          }),
        },
      },
    } as unknown as AppContext;

    const fakeClient = { user: { id: 'bot-1' } } as unknown as Client;

    // 1. Replying to a /画图 card where image lives in embeds[0].image (attachments empty)
    const drawCardRef = {
      id: 'draw-card-1',
      author: { id: 'bot-1', bot: true, username: '白虎姬' },
      content: '',
      createdTimestamp: 1000,
      attachments: new Map(),
      embeds: [
        {
          data: { type: 'rich' },
          image: {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/nai-draw-387.png?ex=111',
            proxyURL: 'https://media.discordapp.net/attachments/g1/c1/nai-draw-387.png?ex=111',
            width: 832,
            height: 1216,
          },
        },
      ],
      reference: null,
    };

    await handleMessageCreate(
      fakeClient,
      {
        id: 'm-reply-card',
        channelId: 'c1',
        content: '锐评一下这张图',
        createdTimestamp: 2000,
        author: { id: 'u1', bot: false, username: 'alice' },
        member: { displayName: 'Alice' },
        guild: { id: 'g1' },
        mentions: { users: new Map() },
        attachments: new Map(),
        embeds: [],
        reference: { messageId: 'draw-card-1' },
        fetchReference: vi.fn(async () => drawCardRef),
        channel: {
          isTextBased: () => false,
          isSendable: () => true,
          sendTyping: async () => undefined,
        },
        reply: vi.fn(async () => undefined),
      } as unknown as Message,
      ctx,
    );

    expect(recordedInputs).toHaveLength(1);
    expect(recordedInputs[0]?.attachments).toHaveLength(1);
    expect(recordedInputs[0]?.attachments?.[0]).toMatchObject({
      url: 'https://cdn.discordapp.com/attachments/g1/c1/nai-draw-387.png?ex=111',
      proxyUrl: 'https://media.discordapp.net/attachments/g1/c1/nai-draw-387.png?ex=111',
      width: 832,
      height: 1216,
    });

    // 2. Replying to a rich level-up card (only thumbnail avatar) + deeper replyChain has an old image:
    //    must ignore rich thumbnail AND must NOT pull image from deeper replyChain (token-saving rule)
    resetAiRuntimeGuards();
    const ancestorWithImg = {
      id: 'm-anc-img',
      author: { id: 'u2', bot: false, username: 'bob' },
      content: '旧图',
      createdTimestamp: 500,
      attachments: new Map([
        [
          'att-old',
          {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/old.png',
            proxyURL: 'https://media.discordapp.net/attachments/g1/c1/old.png',
            contentType: 'image/png',
            size: 12345,
            width: 512,
            height: 512,
            name: 'old.png',
          },
        ],
      ]),
      embeds: [],
      reference: null,
    };
    const levelUpRef = {
      id: 'm-lvl',
      author: { id: 'bot-1', bot: true, username: '白虎姬' },
      content: '恭喜升级',
      createdTimestamp: 1500,
      attachments: new Map(),
      embeds: [
        {
          data: { type: 'rich', title: '🎉 等级提升！' },
          thumbnail: {
            url: 'https://cdn.discordapp.com/avatars/u2/avatar.webp',
            proxyURL: 'https://media.discordapp.net/avatars/u2/avatar.webp',
          },
        },
      ],
      reference: { messageId: 'm-anc-img' },
      fetchReference: vi.fn(async () => ancestorWithImg),
    };

    await handleMessageCreate(
      fakeClient,
      {
        id: 'm-reply-lvl',
        channelId: 'c1',
        content: '继续聊',
        createdTimestamp: 3000,
        author: { id: 'u2', bot: false, username: 'bob' },
        member: { displayName: 'Bob' },
        guild: { id: 'g1' },
        mentions: { users: new Map() },
        attachments: new Map(),
        embeds: [],
        reference: { messageId: 'm-lvl' },
        fetchReference: vi.fn(async () => levelUpRef),
        channel: {
          isTextBased: () => false,
          isSendable: () => true,
          sendTyping: async () => undefined,
        },
        reply: vi.fn(async () => undefined),
      } as unknown as Message,
      ctx,
    );

    expect(recordedInputs).toHaveLength(2);
    expect(recordedInputs[1]?.attachments).toEqual([]);
    expect(recordedInputs[1]?.replyChain).toHaveLength(2);

    resetAiRuntimeGuards();
    db.close();
  });
});
