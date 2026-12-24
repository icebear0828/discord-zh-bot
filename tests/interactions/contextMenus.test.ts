import { Collection, MessageFlags, type Interaction } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/core/context.js';
import { routeInteraction } from '../../src/interactions/router.js';
import { GifConvertService } from '../../src/services/gif/gifConvertService.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function makeCtx(gif?: GifConvertService, fun = true): AppContext {
  return {
    repos: {
      guildConfig: { getOrCreate: () => ({ modules: { fun } }) },
      monitor: { record: vi.fn() },
    },
    services: { gif },
  } as unknown as AppContext;
}

function makeInteraction(kind: 'message' | 'user', extra: Record<string, unknown>) {
  const no = (): boolean => false;
  const base = {
    commandName: kind === 'message' ? 'Convert to GIF' : 'Get Avatar',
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
    deleteReply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
    ...extra,
  };
  // The router wraps reply/deferReply on the object, so keep handles to the original spies.
  const spies = { ...base };
  return { interaction: base as unknown as Interaction, spies };
}

function targetMessage(files: Array<{ name: string; contentType: string; spoiler?: boolean }>) {
  return {
    id: 'm1',
    attachments: new Collection(
      files.map((f, i) => [
        String(i),
        { url: `https://cdn.discordapp.com/attachments/1/${i}/${f.name}`, size: 12, spoiler: false, ...f },
      ]),
    ),
    embeds: [],
    stickers: new Collection(),
    messageSnapshots: new Collection(),
  };
}

function gifService(run: () => Promise<Buffer>): GifConvertService {
  return new GifConvertService({ fetchFn: async () => new Response(new Uint8Array(PNG)), runFfmpeg: run });
}

describe('Convert to GIF context menu', () => {
  it('publishes one public message per GIF as attachments, preserving spoilers', async () => {
    const { interaction, spies } = makeInteraction('message', {
      targetMessage: targetMessage([
        { name: 'a.png', contentType: 'image/png', spoiler: true },
        { name: 'b.png', contentType: 'image/png' },
      ]),
    });
    await routeInteraction(interaction, makeCtx(gifService(async () => Buffer.from('GIF89a'))));
    expect(spies.deferReply).toHaveBeenCalledWith();
    expect(spies.editReply).toHaveBeenCalledWith({
      files: [expect.objectContaining({ name: 'SPOILER_meme-m1-1.gif' })],
    });
    expect(spies.followUp).toHaveBeenCalledTimes(1);
    expect(spies.followUp).toHaveBeenCalledWith({
      files: [expect.objectContaining({ name: 'meme-m1-2.gif' })],
    });
  });

  it('removes the public placeholder and reports failures privately', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { interaction, spies } = makeInteraction('message', {
      targetMessage: targetMessage([{ name: 'a.png', contentType: 'image/png' }]),
    });
    await routeInteraction(interaction, makeCtx(gifService(async () => Promise.reject(new Error('x')))));
    expect(spies.deleteReply).toHaveBeenCalledTimes(1);
    expect(spies.followUp).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    warn.mockRestore();
  });

  it.each([
    ['no media', [], true],
    ['already a GIF', [{ name: 'a.gif', contentType: 'image/gif' }], true],
    ['module disabled', [{ name: 'a.png', contentType: 'image/png' }], false],
  ])('answers privately without converting: %s', async (_label, files, fun) => {
    const run = vi.fn(async () => Buffer.from('GIF89a'));
    const { interaction, spies } = makeInteraction('message', { targetMessage: targetMessage(files) });
    await routeInteraction(interaction, makeCtx(gifService(run), fun));
    expect(spies.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    expect(spies.deferReply).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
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
