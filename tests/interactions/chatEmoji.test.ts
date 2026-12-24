import { Collection, PermissionFlagsBits, PermissionsBitField, type Client, type Message } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMessageCreate, resetAiRuntimeGuards } from '../../src/events/messageCreate.js';
import { sanitizeBotContextContent } from '../../src/services/ai/aiHistoryAndVision.js';
import { EmojiConvertService } from '../../src/services/emoji/emojiConvertService.js';
import { createTestCtx } from '../helpers/testContext.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const NOW = 1_800_000_000_000;

function media(names: string[], authorId = 'u1', createdTimestamp = NOW - 1000) {
  return {
    author: { id: authorId },
    createdTimestamp,
    attachments: new Collection(
      names.map((name) => [name, { url: `https://cdn.discordapp.com/attachments/1/2/${name}`, name, contentType: 'image/png' }]),
    ),
    embeds: [],
    stickers: new Collection(),
    messageSnapshots: new Collection(),
  };
}

async function say(opts: {
  content?: string;
  own?: string[];
  replied?: ReturnType<typeof media>;
  recent?: ReturnType<typeof media>[];
  allowed?: boolean;
  fun?: boolean;
  createError?: Error;
}) {
  const ctx = createTestCtx();
  const cfg = ctx.repos.guildConfig.getOrCreate('g1');
  vi.spyOn(ctx.repos.guildConfig, 'getOrCreate').mockReturnValue({
    ...cfg,
    modules: { ...cfg.modules, fun: opts.fun ?? true },
  });
  const fetched: string[] = [];
  ctx.services.emojiConvert = new EmojiConvertService({
    fetchFn: async (url) => {
      fetched.push(url);
      return new Response(new Uint8Array(PNG));
    },
    runFfmpeg: async () => Buffer.from('IMG'),
  });
  const create = vi.fn(async (o: { name: string }) => {
    if (opts.createError) throw opts.createError;
    return { toString: () => `<:${o.name}:9>` };
  });
  const reply = vi.fn(async (_payload: { content: string }) => undefined);
  const message = {
    ...media(opts.own ?? []),
    id: '1234567890',
    channelId: 'c1',
    content: opts.content ?? '<@100> 帮我转成gif',
    createdTimestamp: NOW,
    author: { id: 'u1', bot: false, username: 'tester' },
    member: {
      displayName: 'tester',
      permissions: new PermissionsBitField(
        (opts.allowed ?? true) ? PermissionFlagsBits.CreateGuildExpressions : PermissionFlagsBits.SendMessages,
      ),
      roles: { cache: new Map() },
    },
    guild: { id: 'g1', emojis: { create }, roles: { cache: new Map() }, members: { me: null, cache: new Map() } },
    mentions: {
      users: new Map([
        ['100', { id: '100', bot: true }],
        ['200', { id: '200', bot: true }],
      ]),
      roles: new Map(),
    },
    reference: opts.replied ? { messageId: 'r1' } : null,
    fetchReference: async () => opts.replied,
    channel: {
      isTextBased: () => true,
      isSendable: () => true,
      sendTyping: async () => undefined,
      messages: { fetch: async () => new Collection((opts.recent ?? []).map((m, i) => [String(i), m])) },
    },
    reply,
  } as unknown as Message;
  await handleMessageCreate({ user: { id: '100' } } as unknown as Client, message, ctx);
  ctx.db.close();
  return { create, fetched, names: create.mock.calls.map((c) => c[0].name), text: reply.mock.calls.map((c) => c[0].content).join('\n') };
}

describe('chat request: turn image into server emoji', () => {
  beforeEach(() => resetAiRuntimeGuards());

  it('uses the replied image, and keeps the notice out of AI history', async () => {
    const res = await say({ replied: media(['cat.png'], 'someone') });
    expect(res.names).toEqual(['cat']);
    expect(res.text).toContain('🆕 已加入服务器表情：<:cat:9>');
    expect(sanitizeBotContextContent(res.text)).toBeNull();
  });

  it('converts every attached image with unique names', async () => {
    const res = await say({ content: '<@100> 做成表情包 叫 doge', own: ['a.png', 'b.png'] });
    expect(res.names).toEqual(['doge', 'doge_2']);
  });

  it("falls back to the author's own recent image only", async () => {
    const res = await say({
      recent: [media(['other.png'], 'u2'), media(['old.png'], 'u1', NOW - 600_000), media(['mine.png'], 'u1', NOW - 2000)],
    });
    expect(res.fetched).toEqual(['https://cdn.discordapp.com/attachments/1/2/mine.png']);
  });

  it('auto-names when the requested name is not allowed', async () => {
    const res = await say({ content: '<@100> 做成表情包叫猫猫', own: ['a1.png'] });
    expect(res.names).toEqual(['a1']);
    expect(res.text).toContain('已自动取名');
  });

  it('explains missing images, missing permission and full slots', async () => {
    expect((await say({})).text).toContain('没找到图片');
    const denied = await say({ own: ['a1.png'], allowed: false });
    expect(denied.text).toContain('权限');
    expect(denied.create).not.toHaveBeenCalled();
    const full = await say({ own: ['a1.png'], createError: Object.assign(new Error('max'), { code: 30008 }) });
    expect(full.text).toContain('名额已满');
  });

  it('stays out when another bot is addressed, the module is off, or it is normal chat', async () => {
    for (const opts of [{ content: '<@200> 帮我转成gif' }, { fun: false }, { content: '<@100> 这图好看吗' }]) {
      expect((await say({ own: ['a1.png'], ...opts })).create).not.toHaveBeenCalled();
    }
  });
});
