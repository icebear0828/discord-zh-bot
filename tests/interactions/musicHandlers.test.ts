import { describe, expect, it, vi } from 'vitest';
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  GuildMember,
  Message,
  StringSelectMenuInteraction,
} from 'discord.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import type { AppContext } from '../../src/core/context.js';
import { musicCommand } from '../../src/commands/music/music.js';
import { handleMusicButton, handleMusicStringSelect } from '../../src/interactions/musicHandler.js';
import { handleChatMusicMessage } from '../../src/events/chatMusicHandler.js';
import {
  MusicService,
  type MusicTrackResolver,
  type VoiceBridge,
} from '../../src/services/music/musicService.js';

function createTestMusicService(): MusicService {
  const voiceBridge: VoiceBridge = {
    async connect(_params, callbacks) {
      return {
        playStream() {
          callbacks.onPlaying();
        },
        pause() {
          return true;
        },
        unpause() {
          return true;
        },
        stop() {
          callbacks.onIdle();
        },
        destroy() {
          // noop
        },
      };
    },
  };

  const resolver: MusicTrackResolver = {
    async searchVideos(keyword) {
      return [
        {
          bvid: 'BV1GJ411x7h7',
          aid: 101,
          title: `${keyword} - 原版`,
          artist: '音乐UP主',
          durationSec: 210,
          coverUrl: 'https://i0.hdslb.com/cover.jpg',
          playCount: 99000,
        },
      ];
    },
    async fetchVideoMeta(ref) {
      return {
        bvid: ref.bvid ?? 'BV1GJ411x7h7',
        aid: 101,
        cid: 5001,
        page: 1,
        title: '晴天 - 原版',
        artist: '音乐UP主',
        durationSec: 210,
        coverUrl: 'https://i0.hdslb.com/cover.jpg',
        pageUrl: `https://www.bilibili.com/video/${ref.bvid ?? 'BV1GJ411x7h7'}`,
      };
    },
    async resolveInput(raw) {
      return {
        bvid: 'BV1GJ411x7h7',
        aid: 101,
        cid: 5001,
        page: 1,
        title: `${raw} - 原版`,
        artist: '音乐UP主',
        durationSec: 210,
        coverUrl: 'https://i0.hdslb.com/cover.jpg',
        pageUrl: 'https://www.bilibili.com/video/BV1GJ411x7h7',
      };
    },
    async resolveAudioStream() {
      return {
        url: 'https://cdn.example/192k.m4s',
        backupUrls: [],
        headers: { Referer: 'https://www.bilibili.com/' },
        qualityId: 30280,
        qualityLabel: '192K',
        bandwidth: 192000,
        durationSec: 210,
      };
    },
  };

  return new MusicService(resolver, { voiceBridge });
}

function createTestCtx(music: MusicService): AppContext {
  const db = createDatabase(':memory:');
  const guildConfig = new GuildConfigRepo(db);
  return {
    db,
    timezone: 'Asia/Shanghai',
    repos: { guildConfig } as unknown as AppContext['repos'],
    services: { music } as unknown as AppContext['services'],
  };
}

function makeFakeMember(userId: string, voiceChannelId: string | null): GuildMember {
  return {
    id: userId,
    displayName: `User_${userId}`,
    permissions: { has: () => false },
    roles: { cache: new Map() },
    voice: {
      channelId: voiceChannelId,
      channel: voiceChannelId
        ? {
            id: voiceChannelId,
            permissionsFor: () => ({ has: () => true }),
          }
        : null,
    },
    guild: {
      members: { me: {} },
      voiceAdapterCreator: () => ({}),
    },
  } as unknown as GuildMember;
}

describe('music command, buttons, select menu, and chat @mention trigger', () => {
  it('handles /music play and button toggle_pause / loop / stop', async () => {
    const music = createTestMusicService();
    const ctx = createTestCtx(music);

    const deferReply = vi.fn(async () => undefined);
    const editReply = vi.fn(async () => undefined);
    const reply = vi.fn(async () => undefined);

    const cmdInteraction = {
      guildId: 'g1',
      channelId: 'tc1',
      user: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'play',
        getString: (name: string) => (name === 'query' ? '晴天' : null),
      },
      deferReply,
      editReply,
      reply,
    } as unknown as ChatInputCommandInteraction;

    await musicCommand.execute(cmdInteraction, ctx);
    expect(deferReply).toHaveBeenCalledOnce();
    expect(editReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')?.current?.title).toBe('晴天 - 原版');

    // Different voice channel user cannot click pause
    const wrongBtnReply = vi.fn(async () => undefined);
    const wrongBtn = {
      guildId: 'g1',
      customId: 'music:toggle_pause',
      user: { id: 'u2' },
      member: makeFakeMember('u2', 'vc2'),
      inCachedGuild: () => true,
      reply: wrongBtnReply,
      update: vi.fn(async () => undefined),
    } as unknown as ButtonInteraction;

    await handleMusicButton(wrongBtn, ctx);
    expect(wrongBtnReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')?.status).toBe('playing');

    // Same voice channel user toggles pause
    const pauseUpdate = vi.fn(async () => undefined);
    const pauseBtn = {
      guildId: 'g1',
      customId: 'music:toggle_pause',
      user: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      inCachedGuild: () => true,
      reply: vi.fn(async () => undefined),
      update: pauseUpdate,
    } as unknown as ButtonInteraction;

    await handleMusicButton(pauseBtn, ctx);
    expect(pauseUpdate).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')?.status).toBe('paused');

    // Stop button disconnects
    const stopUpdate = vi.fn(async () => undefined);
    const stopBtn = {
      guildId: 'g1',
      customId: 'music:stop',
      user: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      inCachedGuild: () => true,
      reply: vi.fn(async () => undefined),
      update: stopUpdate,
    } as unknown as ButtonInteraction;

    await handleMusicButton(stopBtn, ctx);
    expect(stopUpdate).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')).toBeNull();
  });

  it('handles search select menu owner check and enqueueByBvid', async () => {
    const music = createTestMusicService();
    const ctx = createTestCtx(music);

    const wrongReply = vi.fn(async () => undefined);
    const wrongSelect = {
      guildId: 'g1',
      channelId: 'tc1',
      customId: 'music:pick:u1',
      user: { id: 'u2' },
      values: ['BV1GJ411x7h7'],
      member: makeFakeMember('u2', 'vc1'),
      inCachedGuild: () => true,
      reply: wrongReply,
      deferUpdate: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
    } as unknown as StringSelectMenuInteraction;

    await handleMusicStringSelect(wrongSelect, ctx);
    expect(wrongReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')).toBeNull();

    const deferUpdate = vi.fn(async () => undefined);
    const editReply = vi.fn(async () => undefined);
    const okSelect = {
      guildId: 'g1',
      channelId: 'tc1',
      customId: 'music:pick:u1',
      user: { id: 'u1' },
      values: ['BV1GJ411x7h7'],
      member: makeFakeMember('u1', 'vc1'),
      inCachedGuild: () => true,
      reply: vi.fn(async () => undefined),
      deferUpdate,
      editReply,
      followUp: vi.fn(async () => undefined),
    } as unknown as StringSelectMenuInteraction;

    await handleMusicStringSelect(okSelect, ctx);
    expect(deferUpdate).toHaveBeenCalledOnce();
    expect(editReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')?.current?.bvid).toBe('BV1GJ411x7h7');

    music.dispose();
  });

  it('triggers playback via @bot chat mention and leaves regular chat untouched', async () => {
    const music = createTestMusicService();
    const ctx = createTestCtx(music);
    const client = { user: { id: 'bot1' } } as unknown as Client;

    // Regular chat mention should NOT be intercepted
    const chatMsg = {
      guild: { id: 'g1' },
      channelId: 'tc1',
      channel: { isSendable: () => true, sendTyping: vi.fn(async () => undefined) },
      author: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 今晚吃什么呀',
      reply: vi.fn(async () => undefined),
    } as unknown as Message;

    expect(await handleChatMusicMessage(client, chatMsg, ctx)).toBe(false);
    expect(chatMsg.reply).not.toHaveBeenCalled();

    // User not in voice gets helpful prompt and intercepts before LLM
    const noVoiceReply = vi.fn(async () => undefined);
    const noVoiceMsg = {
      guild: { id: 'g1' },
      channelId: 'tc1',
      channel: { isSendable: () => true, sendTyping: vi.fn(async () => undefined) },
      author: { id: 'u1' },
      member: makeFakeMember('u1', null),
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 放首晴天',
      reply: noVoiceReply,
    } as unknown as Message;

    expect(await handleChatMusicMessage(client, noVoiceMsg, ctx)).toBe(true);
    expect(noVoiceReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')).toBeNull();

    // User in voice starts playing immediately
    const playReply = vi.fn(async () => undefined);
    const playMsg = {
      guild: { id: 'g1' },
      channelId: 'tc1',
      channel: { isSendable: () => true, sendTyping: vi.fn(async () => undefined) },
      author: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 放首晴天吧',
      reply: playReply,
    } as unknown as Message;

    expect(await handleChatMusicMessage(client, playMsg, ctx)).toBe(true);
    expect(playReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')?.current?.title).toBe('晴天 - 原版');

    // Control via @bot 停止放歌
    const stopReply = vi.fn(async () => undefined);
    const stopMsg = {
      guild: { id: 'g1' },
      channelId: 'tc1',
      channel: { isSendable: () => true, sendTyping: vi.fn(async () => undefined) },
      author: { id: 'u1' },
      member: makeFakeMember('u1', 'vc1'),
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 别放歌了',
      reply: stopReply,
    } as unknown as Message;

    expect(await handleChatMusicMessage(client, stopMsg, ctx)).toBe(true);
    expect(stopReply).toHaveBeenCalledOnce();
    expect(music.getSnapshot('g1')).toBeNull();
  });
});
