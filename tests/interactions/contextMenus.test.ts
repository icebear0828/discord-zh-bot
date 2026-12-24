import { Collection, MessageFlags, PermissionFlagsBits, PermissionsBitField, type Interaction } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/core/context.js';
import { routeInteraction } from '../../src/interactions/router.js';
import { EmojiConvertService } from '../../src/services/emoji/emojiConvertService.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function makeCtx(emojiConvert?: EmojiConvertService, fun = true): AppContext {
  return {
    repos: {
      guildConfig: { getOrCreate: () => ({ modules: { fun } }) },
      monitor: { record: vi.fn() },
    },
    services: { emojiConvert },
  } as unknown as AppContext;
}

function makeInteraction(kind: 'message' | 'user', extra: Record<string, unknown>) {
  const no = (): boolean => false;
  const base = {
    commandName: kind === 'message' ? 'Add as Emoji' : 'Get Avatar',
    guildId: 'g1',
    channelId: 'c1',
    user: { id: 'u1', username: 'tester' },
    isRepliable: () => true,
    isChatInputCommand: no,
    isButton: no,
    isStringSelectMenu: no,
    isUserSelectMenu: no,
    isRoleSelectMenu: no,
    isChannelSelectMenu: no,
    isModalSubmit: no,
    isContextMenuCommand: () => true,
    isMessageContextMenuCommand: () => kind === 'message',
    isUserContextMenuCommand: () => kind === 'user',
    inCachedGuild: () => true,
    reply: vi.fn(async () => undefined),
    deferReply: vi.fn(async () => undefined),
    editReply: vi.fn(async () => undefined),
    showModal: vi.fn(async () => undefined),
    ...extra,
  };
  // The router wraps reply/deferReply on the object, so keep handles to the original spies.
  const spies = { ...base };
  return { interaction: base as unknown as Interaction, spies };
}

function targetMessage(files: Array<{ name: string; contentType: string }>) {
  return {
    id: '1234567890',
    attachments: new Collection(
      files.map((f, i) => [String(i), { url: `https://cdn.discordapp.com/attachments/1/${i}/${f.name}`, ...f }]),
    ),
    embeds: [],
    stickers: new Collection(),
    messageSnapshots: new Collection(),
  };
}

const CREATOR = new PermissionsBitField(PermissionFlagsBits.CreateGuildExpressions);
const NOBODY = new PermissionsBitField(PermissionFlagsBits.SendMessages);
const CAT = { name: 'cat.gif', contentType: 'image/gif' };
const DOG = { name: 'dog.png', contentType: 'image/png' };

describe('Add as Emoji context menu', () => {
  function open(files: Array<{ name: string; contentType: string }>, perms = CREATOR) {
    return makeInteraction('message', { targetMessage: targetMessage(files), memberPermissions: perms });
  }

  it('opens a prefilled name modal, asking for an index only with several images', async () => {
    const one = open([CAT]);
    await routeInteraction(one.interaction, makeCtx());
    const modal = JSON.stringify((one.spies.showModal.mock.calls as unknown[][])[0]![0]);
    expect(modal).toContain('emoji:add:1234567890');
    expect(modal).toContain('"value":"cat"');
    expect(modal).not.toContain('"custom_id":"index"');

    const two = open([CAT, DOG]);
    await routeInteraction(two.interaction, makeCtx());
    expect(JSON.stringify((two.spies.showModal.mock.calls as unknown[][])[0]![0])).toContain('"custom_id":"index"');
  });

  it('refuses privately without permission, without media, or with the module off', async () => {
    for (const [ui, ctx] of [
      [open([CAT], NOBODY), makeCtx()],
      [open([]), makeCtx()],
      [open([CAT]), makeCtx(undefined, false)],
    ] as const) {
      await routeInteraction(ui.interaction, ctx);
      expect(ui.spies.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
      expect(ui.spies.showModal).not.toHaveBeenCalled();
    }
  });
});

describe('Add as Emoji modal', () => {
  async function submit(opts: {
    name?: string;
    index?: string;
    perms?: PermissionsBitField;
    create?: () => Promise<unknown>;
    messageGone?: boolean;
  }) {
    const create = vi.fn(opts.create ?? (async () => ({ toString: () => '<a:cat:1>' })));
    const fetchFn = vi.fn(async () => new Response(new Uint8Array(PNG)));
    const svc = new EmojiConvertService({ fetchFn, runFfmpeg: async () => Buffer.from('IMG') });
    const fields: Record<string, string | undefined> = { name: opts.name ?? 'cat', index: opts.index };
    const { interaction, spies } = makeInteraction('message', {
      customId: 'emoji:add:1234567890',
      isContextMenuCommand: () => false,
      isModalSubmit: () => true,
      memberPermissions: opts.perms ?? CREATOR,
      fields: {
        getTextInputValue: (id: string) => {
          const value = fields[id];
          if (value === undefined) throw new Error('missing');
          return value;
        },
      },
      channel: {
        messages: {
          fetch: async () => {
            if (opts.messageGone) throw new Error('Unknown Message');
            return targetMessage([CAT, DOG]);
          },
        },
      },
      guild: { emojis: { create } },
    });
    await routeInteraction(interaction, makeCtx(svc));
    return { create, fetchFn, spies };
  }

  it('creates the emoji from the chosen image with an audit reason', async () => {
    const { create, fetchFn, spies } = await submit({ name: ':doge:', index: '2' });
    expect((fetchFn.mock.calls as unknown[][])[0]![0]).toContain('dog.png');
    expect(create).toHaveBeenCalledWith({
      attachment: Buffer.from('IMG'),
      name: 'doge',
      reason: 'Added by tester (u1)',
    });
    expect(spies.editReply).toHaveBeenCalledWith(expect.objectContaining({ content: '<a:cat:1>' }));
  });

  it('rejects bad names, missing permission, bad index and deleted messages', async () => {
    for (const opts of [{ name: '猫猫' }, { perms: NOBODY }, { index: '9' }, { messageGone: true }]) {
      expect((await submit(opts)).create).not.toHaveBeenCalled();
    }
  });

  it('explains when the server has no emoji slots left', async () => {
    const { spies } = await submit({
      create: async () => Promise.reject(Object.assign(new Error('max'), { code: 30008 })),
    });
    expect(JSON.stringify(spies.editReply.mock.calls)).toContain('名额已满');
  });
});

describe('Get Avatar context menu', () => {
  const urlFor = (base: string) => (o: { extension?: string; forceStatic?: boolean }) =>
    `https://cdn.discordapp.com/${base}.${o.extension}`;

  async function run(avatar: string | null, memberAvatar: string | null) {
    const { interaction, spies } = makeInteraction('user', {
      targetUser: { displayName: '小白', avatar, displayAvatarURL: urlFor('user') },
      targetMember: { displayName: '白虎姬', avatar: memberAvatar, displayAvatarURL: urlFor('member') },
    });
    await routeInteraction(interaction, makeCtx());
    const payload = (spies.reply.mock.calls as unknown[][])[0]![0] as {
      flags: number;
      embeds: Array<{ toJSON(): { image?: { url: string } } }>;
      components: Array<{ toJSON(): { components: Array<{ label?: string }> } }>;
    };
    return {
      flags: payload.flags,
      images: payload.embeds.map((e) => e.toJSON().image?.url),
      labels: payload.components.map((r) => r.toJSON().components.map((c) => c.label)),
    };
  }

  it('shows animated global and separate server avatars privately', async () => {
    expect(await run('a_123', '456')).toEqual({
      flags: MessageFlags.Ephemeral,
      images: ['https://cdn.discordapp.com/user.gif', 'https://cdn.discordapp.com/member.png'],
      labels: [
        ['GIF', 'PNG', 'JPG', 'WEBP'],
        ['PNG', 'JPG', 'WEBP'],
      ],
    });
  });

  it('offers only PNG for default avatars', async () => {
    expect(await run(null, null)).toMatchObject({ labels: [['PNG']] });
  });
});
