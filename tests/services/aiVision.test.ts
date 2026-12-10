import type { Client, Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultGuildConfig } from '../../src/config/defaults.js';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { handleMessageCreate, resetAiRuntimeGuards } from '../../src/events/messageCreate.js';
import {
  isBotSelfieAttachment,
  loadImageParts,
  prepareReplyTurnContext,
  shouldLoadRepliedBotSelfieImage,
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

    // 3. Tagging source/author metadata on replied bot selfie vs current user's own uploaded image
    expect(recordedInputs[0]?.attachments?.[0]).toMatchObject({
      source: 'replied_message',
      authorId: 'bot-1',
      authorName: '白虎姬',
      isBotAuthor: true,
    });

    resetAiRuntimeGuards();
    const botSelfieRef = {
      id: 'm-bot-selfie',
      author: { id: 'bot-1', bot: true, username: '白虎姬' },
      content: '哼，本美女随便拍的',
      createdTimestamp: 3500,
      attachments: new Map([
        [
          'att-selfie',
          {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/SPOILER_oc-selfie-638.png?ex=222',
            proxyURL: 'https://media.discordapp.net/attachments/g1/c1/SPOILER_oc-selfie-638.png?ex=222',
            contentType: 'image/png',
            size: 320_000,
            width: 832,
            height: 1216,
            name: 'SPOILER_oc-selfie-638.png',
          },
        ],
      ]),
      embeds: [],
      reference: null,
    };

    await handleMessageCreate(
      fakeClient,
      {
        id: 'm-reply-selfie',
        channelId: 'c1',
        content: '这什么雷霆姿势',
        createdTimestamp: 4000,
        author: { id: 'u1', bot: false, username: 'icebear' },
        member: { displayName: 'icebear' },
        guild: { id: 'g1' },
        mentions: { users: new Map() },
        attachments: new Map(),
        embeds: [],
        reference: { messageId: 'm-bot-selfie' },
        fetchReference: vi.fn(async () => botSelfieRef),
        channel: {
          isTextBased: () => false,
          isSendable: () => true,
          sendTyping: async () => undefined,
        },
        reply: vi.fn(async () => undefined),
      } as unknown as Message,
      ctx,
    );

    expect(recordedInputs).toHaveLength(3);
    expect(recordedInputs[2]?.attachments?.[0]).toMatchObject({
      name: 'SPOILER_oc-selfie-638.png',
      source: 'replied_message',
      authorId: 'bot-1',
      authorName: '白虎姬',
      isBotAuthor: true,
    });

    resetAiRuntimeGuards();
    await handleMessageCreate(
      fakeClient,
      {
        id: 'm-own-upload',
        channelId: 'c1',
        content: '帮我看看我发的图',
        createdTimestamp: 5000,
        author: { id: 'u1', bot: false, username: 'icebear' },
        member: { displayName: 'icebear' },
        guild: { id: 'g1' },
        mentions: { users: new Map() },
        attachments: new Map([
          [
            'att-own',
            {
              url: 'https://cdn.discordapp.com/attachments/g1/c1/user-pic.png',
              proxyURL: 'https://media.discordapp.net/attachments/g1/c1/user-pic.png',
              contentType: 'image/png',
              size: 100_000,
              width: 512,
              height: 512,
              name: 'user-pic.png',
            },
          ],
        ]),
        embeds: [],
        reference: { messageId: 'm-bot-selfie' },
        fetchReference: vi.fn(async () => botSelfieRef),
        channel: {
          isTextBased: () => false,
          isSendable: () => true,
          sendTyping: async () => undefined,
        },
        reply: vi.fn(async () => undefined),
      } as unknown as Message,
      ctx,
    );

    expect(recordedInputs).toHaveLength(4);
    expect(recordedInputs[3]?.attachments?.[0]).toMatchObject({
      name: 'user-pic.png',
      source: 'current_message',
      authorId: 'u1',
      authorName: 'icebear',
      isBotAuthor: false,
    });

    resetAiRuntimeGuards();
    db.close();
  });

  it('detects bot auto-selfie attachments (including SPOILER_ prefix) and gates vision by visual cue', () => {
    expect(
      isBotSelfieAttachment(
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/oc-selfie-638.png?ex=abc',
          contentType: 'image/png',
          size: 200_000,
          name: 'oc-selfie-638.png',
          source: 'replied_message',
          authorId: 'bot-1',
          isBotAuthor: true,
        },
        'bot-1',
      ),
    ).toBe(true);

    expect(
      isBotSelfieAttachment(
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/SPOILER_oc-selfie-638.png?ex=abc',
          contentType: 'image/png',
          size: 200_000,
          name: null,
          source: 'replied_message',
          authorId: 'bot-1',
          isBotAuthor: true,
        },
        'bot-1',
      ),
    ).toBe(true);

    // /画图 cards are NOT auto-selfies and must remain eligible
    expect(
      isBotSelfieAttachment(
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/nai-draw-387.png?ex=abc',
          contentType: 'image/png',
          size: 200_000,
          name: 'nai-draw-387.png',
          source: 'replied_message',
          authorId: 'bot-1',
          isBotAuthor: true,
        },
        'bot-1',
      ),
    ).toBe(false);

    // Another bot's selfie is NOT this bot's own selfie
    expect(
      isBotSelfieAttachment(
        {
          url: 'https://cdn.discordapp.com/attachments/1/2/oc-selfie-99.png',
          contentType: 'image/png',
          size: 200_000,
          name: 'oc-selfie-99.png',
          source: 'replied_message',
          authorId: 'bot-other',
          isBotAuthor: true,
        },
        'bot-1',
      ),
    ).toBe(false);

    // Pure text replies must NOT load the replied bot auto-selfie
    for (const nonVisual of [
      '小皮鞭抽、滴蜡烛油划还算变态啊，我看你是一点不了解sm啊',
      '略略略',
      '喜欢一对姐妹，我打错字了，就是跟姐妹都睡过',
      '还有想让我看直播的666',
      '企图蒙混过关',
      '你刚才说错了',
      '那我必须试试了（把手指慢慢探进穴口）',
      '用手指轻轻勾住你的下巴',
    ]) {
      expect(shouldLoadRepliedBotSelfieImage(nonVisual), `nonVisual: ${nonVisual}`).toBe(false);
    }

    // Visual-referencing replies (or empty reply quoting the photo) MUST load it
    for (const visual of [
      '',
      '这什么几把雷霆姿势',
      '这张图真好看',
      '怎么手指画多了一根',
      '黑丝女仆装好色',
      '怎么没拍到脚丫',
      '换个角度重拍',
      '衣服怎么又穿上了',
      '背景怎么在卧室',
    ]) {
      expect(shouldLoadRepliedBotSelfieImage(visual), `visual: ${visual}`).toBe(true);
    }
  });

  it('skips loading replied bot auto-selfie on pure text reply and annotates provenance when visual reply loads it', async () => {
    const cfg = createDefaultGuildConfig('g1');
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      fetchedUrls.push(String(input));
      return new Response(VALID_PNG_HEADER, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    };

    const repliedSelfieAtt = {
      url: 'https://cdn.discordapp.com/attachments/g1/c1/oc-selfie-638.png?ex=abc',
      proxyUrl: 'https://media.discordapp.net/attachments/g1/c1/oc-selfie-638.png?ex=abc',
      contentType: 'image/png',
      size: 240_000,
      width: 832,
      height: 1216,
      name: 'oc-selfie-638.png',
      source: 'replied_message' as const,
      authorId: 'bot-1',
      authorName: '白虎姬',
      isBotAuthor: true,
    };

    // 1. Pure text reply to bot's own auto-selfie -> 0 fetches, plain string user content
    const pureTextCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-pure-text',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 9, 0),
        userContent: '小皮鞭抽、滴蜡烛油划还算变态啊，我看你是一点不了解sm啊',
        replyToAuthorId: 'bot-1',
        replyToAuthorName: '白虎姬',
        attachments: [repliedSelfieAtt],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(0);
    expect(typeof pureTextCtx.userMessageContent).toBe('string');

    // 2. Visual reply to bot's own auto-selfie -> loads image AND injects self-ownership provenance note
    const visualReplyCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-visual-reply',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 10, 0),
        userContent: '这什么几把雷霆姿势',
        replyToAuthorId: 'bot-1',
        replyToAuthorName: '白虎姬',
        attachments: [repliedSelfieAtt],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(1);
    expect(Array.isArray(visualReplyCtx.userMessageContent)).toBe(true);
    const visualParts = Array.isArray(visualReplyCtx.userMessageContent)
      ? visualReplyCtx.userMessageContent
      : [];
    expect(visualParts.some((p) => p.type === 'image_url')).toBe(true);
    const visualText = visualParts.find((p) => p.type === 'text')?.text ?? '';
    expect(visualText).toContain('附图来源');
    expect(visualText).toContain('你自己');
    expect(visualText).toContain('不是当前发言人发的');

    // 3. Empty reply to bot's own auto-selfie -> loads image, avoids '请看看这张图片。', adds self-ownership note
    const emptyReplyCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-empty-reply',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 11, 0),
        userContent: '',
        replyToAuthorId: 'bot-1',
        replyToAuthorName: '白虎姬',
        attachments: [repliedSelfieAtt],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(2);
    expect(emptyReplyCtx.rawUserText).toBe('（回复了你刚才发的图片）');
    const emptyText = Array.isArray(emptyReplyCtx.userMessageContent)
      ? (emptyReplyCtx.userMessageContent.find((p) => p.type === 'text')?.text ?? '')
      : '';
    expect(emptyText).toContain('附图来源');
    expect(emptyText).toContain('你自己');

    // 4. Reply to /画图 card (nai-draw-*) with short non-visual text -> STILL loads + annotates bot draw origin
    const drawReplyCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-draw-reply',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 12, 0),
        userContent: '笑死了',
        replyToAuthorId: 'bot-1',
        replyToAuthorName: '白虎姬',
        attachments: [
          {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/nai-draw-387.png?ex=abc',
            contentType: 'image/png',
            size: 200_000,
            name: 'nai-draw-387.png',
            source: 'replied_message',
            authorId: 'bot-1',
            authorName: '白虎姬',
            isBotAuthor: true,
          },
        ],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(3);
    const drawText = Array.isArray(drawReplyCtx.userMessageContent)
      ? (drawReplyCtx.userMessageContent.find((p) => p.type === 'text')?.text ?? '')
      : '';
    expect(drawText).toContain('附图来源');
    expect(drawText).toContain('并非当前发言人');

    // 5. Reply to another user/bot's image -> STILL loads + annotates original author
    const otherReplyCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-other-reply',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 13, 0),
        userContent: '哈哈哈哈',
        replyToAuthorId: 'bot-2',
        replyToAuthorName: '白毛姬',
        attachments: [
          {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/oc-selfie-99.png',
            contentType: 'image/png',
            size: 200_000,
            name: 'oc-selfie-99.png',
            source: 'replied_message',
            authorId: 'bot-2',
            authorName: '白毛姬',
            isBotAuthor: true,
          },
        ],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(4);
    const otherText = Array.isArray(otherReplyCtx.userMessageContent)
      ? (otherReplyCtx.userMessageContent.find((p) => p.type === 'text')?.text ?? '')
      : '';
    expect(otherText).toContain('附图来源');
    expect(otherText).toContain('白毛姬');
    expect(otherText).toContain('不是当前发言人新发的');

    // 6. Current user's own uploaded image -> loads without replied provenance note
    const ownImgCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'c1',
        userId: 'u1',
        userName: 'icebear',
        messageId: 'm-own-img',
        messageTimestamp: Date.UTC(2026, 11, 6, 23, 14, 0),
        userContent: '帮我看看',
        attachments: [
          {
            url: 'https://cdn.discordapp.com/attachments/g1/c1/pic.png',
            contentType: 'image/png',
            size: 100_000,
            name: 'pic.png',
            source: 'current_message',
            authorId: 'u1',
            authorName: 'icebear',
            isBotAuthor: false,
          },
        ],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(fetchedUrls).toHaveLength(5);
    const ownText = Array.isArray(ownImgCtx.userMessageContent)
      ? (ownImgCtx.userMessageContent.find((p) => p.type === 'text')?.text ?? '')
      : '';
    expect(ownText).not.toContain('附图来源');
  });

  it('never feeds replied SPOILER_oc-selfie R18 images back to Vision (own bot or sibling bot, even with visual cues or empty text)', async () => {
    const cfg = createDefaultGuildConfig('g1');
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      fetchedUrls.push(String(input));
      return new Response(VALID_PNG_HEADER, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    };

    const ownSpoilerSelfie = {
      url: 'https://cdn.discordapp.com/attachments/g1/c1/SPOILER_oc-selfie-744.png?ex=abc',
      proxyUrl: 'https://media.discordapp.net/attachments/g1/c1/SPOILER_oc-selfie-744.png?ex=abc',
      contentType: 'image/png',
      size: 1_418_109,
      width: 832,
      height: 1216,
      name: 'SPOILER_oc-selfie-744.png',
      source: 'replied_message' as const,
      authorId: 'bot-1',
      authorName: '白虎姬',
      isBotAuthor: true,
    };

    // 1. Replying to own SPOILER R18 selfie with action/visual keywords -> 0 vision fetches
    for (const text of [
      '那我必须试试了（把手指慢慢探进穴口）',
      '黑丝好色，这什么姿势',
      '这张图真好看',
    ]) {
      const ctxTurn = await prepareReplyTurnContext({
        input: {
          guildId: 'g1',
          channelId: 'wa-ch',
          userId: 'u1',
          userName: '黑屌王',
          messageId: `m-spoiler-${text.length}`,
          messageTimestamp: Date.UTC(2026, 11, 10, 19, 21, 0),
          userContent: text,
          replyToAuthorId: 'bot-1',
          replyToAuthorName: '白虎姬',
          attachments: [ownSpoilerSelfie],
        },
        aiCfg: cfg.ai,
        botId: 'bot-1',
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [],
        fetchFn: mockFetch,
      });
      expect(typeof ctxTurn.userMessageContent).toBe('string');
      expect(String(ctxTurn.userMessageContent)).not.toContain('附图来源');
    }

    // 2. Empty reply quoting own SPOILER R18 selfie -> 0 fetches and does not fabricate '你好'
    const emptySpoilerCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'wa-ch',
        userId: 'u1',
        userName: '黑屌王',
        messageId: 'm-spoiler-empty',
        messageTimestamp: Date.UTC(2026, 11, 10, 19, 22, 0),
        userContent: '',
        replyToAuthorId: 'bot-1',
        replyToAuthorName: '白虎姬',
        attachments: [ownSpoilerSelfie],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(emptySpoilerCtx.rawUserText).not.toBe('你好');
    expect(typeof emptySpoilerCtx.userMessageContent).toBe('string');

    // 3. Replying to sibling bot's SPOILER R18 selfie -> also blocked from Vision feedback
    const siblingSpoilerCtx = await prepareReplyTurnContext({
      input: {
        guildId: 'g1',
        channelId: 'wa-ch',
        userId: 'u1',
        userName: '黑屌王',
        messageId: 'm-spoiler-sibling',
        messageTimestamp: Date.UTC(2026, 11, 10, 19, 23, 0),
        userContent: '你姐姐这张黑丝姿势真会啊',
        replyToAuthorId: 'bot-2',
        replyToAuthorName: '白离卿',
        attachments: [
          {
            ...ownSpoilerSelfie,
            url: 'https://cdn.discordapp.com/attachments/g1/c1/SPOILER_oc-selfie-11.png?ex=def',
            proxyUrl: 'https://media.discordapp.net/attachments/g1/c1/SPOILER_oc-selfie-11.png?ex=def',
            name: null,
            authorId: 'bot-2',
            authorName: '白离卿',
          },
        ],
      },
      aiCfg: cfg.ai,
      botId: 'bot-1',
      resetAt: 0,
      timezone: 'Asia/Shanghai',
      effectiveRegexRules: [],
      fetchFn: mockFetch,
    });
    expect(typeof siblingSpoilerCtx.userMessageContent).toBe('string');
    expect(fetchedUrls).toHaveLength(0);
  });
});
