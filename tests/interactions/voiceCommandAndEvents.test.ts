import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelType,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
  type Message,
  type VoiceState,
} from 'discord.js';
import type { VoiceReceiver } from '@discordjs/voice';
import { voiceCommand } from '../../src/commands/voice/voice.js';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { handleChatVoiceMessage, parseChatVoiceIntent } from '../../src/events/chatVoiceHandler.js';
import { handleVoiceStateUpdate } from '../../src/events/voiceStateUpdate.js';
import type { AiService } from '../../src/services/aiService.js';
import {
  MusicService,
  type MusicTrackResolver,
  type VoiceBridge,
} from '../../src/services/music/musicService.js';
import type { FishTtsClient, TtsTurnStreamHandle } from '../../src/services/voice/fishTtsClient.js';
import type { GuildVoiceManager, VoiceChatLeaseHandle } from '../../src/services/voice/guildVoiceManager.js';
import type { OpusReceiverCallbacks } from '../../src/services/voice/opusReceiverPipeline.js';
import type { SherpaSttClient } from '../../src/services/voice/sherpaSttClient.js';
import { VoiceChatConfigStore } from '../../src/services/voice/voiceConfigStore.js';
import { VoiceChatService } from '../../src/services/voice/voiceChatService.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createVoiceFixture(options?: {
  enabled?: boolean;
  sttHealthy?: boolean;
  llmModelOverride?: string | null;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-bot-voice-cmd-'));
  tempDirs.push(tmpDir);
  const cfgPath = path.join(tmpDir, 'voice-chat.json');
  const rawExample = JSON.parse(
    fs.readFileSync(path.resolve('./config/voice-chat.example.json'), 'utf8'),
  ) as Record<string, unknown>;
  if (options?.llmModelOverride !== undefined) {
    rawExample['llm'] = { modelOverride: options.llmModelOverride };
  }
  fs.writeFileSync(cfgPath, JSON.stringify(rawExample, null, 2), 'utf8');

  const db = createDatabase(':memory:');
  const guildConfig = new GuildConfigRepo(db);
  const configStore = new VoiceChatConfigStore(cfgPath);

  let leaseActive = false;
  let capturedReceiverCbs: OpusReceiverCallbacks | null = null;
  const aiGenerateReply = vi.fn(async () => ({
    ok: true as const,
    replyText: '「听到了！」',
    spokenReplySourceText: '「听到了！」',
    chunks: ['「听到了！」'],
    allowedMentionUserIds: [],
    storedMemoryCount: 0,
    model: 'paid/gemini-4-argon',
    attempts: 1,
    usage: {
      promptTokens: 20,
      completionTokens: 10,
      totalTokens: 30,
      estimated: false,
      costUsd: 0,
      latencyMs: 50,
    },
  }));

  const sttClient = {
    checkHealth: vi.fn(async () => options?.sttHealthy ?? true),
    transcribePcm16kMono: vi.fn(async () => ({
      ok: true,
      text: '小助手，你好呀',
      language: 'zh',
      emotion: 'NEUTRAL',
      event: 'Speech',
      durationSec: 1.0,
      inferenceMs: 30,
    })),
  } as unknown as SherpaSttClient;

  const fishTtsClient = {
    isConfigured: vi.fn(() => true),
    createTurnStream: vi.fn((): TtsTurnStreamHandle => {
      const opusStream = new PassThrough();
      return {
        opusStream,
        firstAudioReady: Promise.resolve(true),
        enqueueSentence: vi.fn(),
        endInput: () => opusStream.end(),
        abort: () => opusStream.destroy(),
        completion: Promise.resolve({ synthesizedChars: 4, sentenceCount: 1 }),
      };
    }),
  } as unknown as FishTtsClient;

  const guildVoiceManager = {
    acquireVoiceChatLease: vi.fn(
      async (params: { guildId: string; voiceChannelId: string }): Promise<VoiceChatLeaseHandle> => {
        leaseActive = true;
        return {
          guildId: params.guildId,
          voiceChannelId: params.voiceChannelId,
          receiver: {} as VoiceReceiver,
          playTtsOggOpusStream: vi.fn(),
          stopTts: vi.fn(),
          isTtsPlaying: () => false,
          release: () => {
            leaseActive = false;
          },
        };
      },
    ),
    hasActiveLease: vi.fn((_guildId: string, kind?: 'music' | 'voiceChat') =>
      kind === 'voiceChat' ? leaseActive : false,
    ),
    getActiveChannelId: vi.fn(() => (leaseActive ? 'vc1' : null)),
    dispose: vi.fn(),
  } as unknown as GuildVoiceManager;

  const musicBridge: VoiceBridge = {
    async connect(_params, callbacks) {
      return {
        playStream() {
          callbacks.onPlaying();
        },
        pause: () => true,
        unpause: () => true,
        stop: () => callbacks.onIdle(),
        destroy: () => undefined,
      };
    },
  };
  const resolver: MusicTrackResolver = {
    searchVideos: async () => [],
    fetchVideoMeta: async () => ({
      bvid: 'BV1TEST00001',
      aid: 1,
      cid: 101,
      page: 1,
      title: '晴天',
      artist: '周杰伦',
      durationSec: 200,
      coverUrl: 'https://i0.hdslb.com/cover.jpg',
      pageUrl: 'https://www.bilibili.com/video/BV1TEST00001',
    }),
    resolveInput: async (q) => ({
      bvid: 'BV1TEST00001',
      aid: 1,
      cid: 101,
      page: 1,
      title: q,
      artist: '周杰伦',
      durationSec: 200,
      coverUrl: 'https://i0.hdslb.com/cover.jpg',
      pageUrl: 'https://www.bilibili.com/video/BV1TEST00001',
    }),
    resolveAudioStream: async () => ({
      url: 'https://cdn.example.invalid/a.m4s',
      backupUrls: [],
      headers: { Referer: 'https://www.bilibili.com/' },
      qualityId: 30280,
      qualityLabel: '192K',
      bandwidth: 192000,
      durationSec: 200,
    }),
  };
  const music = new MusicService(resolver, { voiceBridge: musicBridge });

  const voiceChat = new VoiceChatService({
    enabled: options?.enabled ?? true,
    configStore,
    sttClient,
    fishTtsClient,
    guildVoiceManager,
    guildConfigRepo: guildConfig,
    aiService: {
      isConfigured: () => true,
      generateReply: aiGenerateReply,
    } as unknown as Pick<AiService, 'generateReply' | 'isConfigured'>,
    musicService: music,
    createReceiverPipeline: (_r, _botId, _getCfg, cbs) => {
      capturedReceiverCbs = cbs;
      return {
        start: vi.fn(),
        resetBargeInCounters: vi.fn(),
        dispose: vi.fn(),
      };
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });

  const ctx: AppContext = {
    db,
    timezone: 'Asia/Shanghai',
    repos: { guildConfig } as unknown as AppContext['repos'],
    services: { music, voiceChat } as unknown as AppContext['services'],
  };

  return {
    ctx,
    voiceChat,
    music,
    aiGenerateReply,
    getCapturedReceiverCbs: () => capturedReceiverCbs,
  };
}

function makeFakeMember(
  userId: string,
  voiceChannelId: string | null,
  options?: { isAdmin?: boolean; membersInChannel?: GuildMember[] },
): GuildMember {
  const isAdmin = options?.isAdmin ?? false;
  const membersMap = new Map<string, GuildMember>();
  const self = {
    id: userId,
    displayName: `User_${userId}`,
    user: { id: userId, bot: false, username: `user_${userId}`, displayName: `User_${userId}` },
    permissions: {
      has: (perm: bigint) => isAdmin && perm === PermissionFlagsBits.Administrator,
    },
    roles: {
      cache: {
        keys: () => [],
      },
    },
    voice: {
      channelId: voiceChannelId,
      channel: null as unknown,
    },
    guild: {
      id: 'g1',
      members: {
        me: { id: 'bot1' },
        cache: membersMap,
      },
      channels: {
        cache: new Map(),
      },
      voiceAdapterCreator: () => ({}),
    },
  };
  membersMap.set(userId, self as unknown as GuildMember);
  for (const other of options?.membersInChannel ?? []) {
    membersMap.set(other.id, other);
  }
  if (voiceChannelId) {
    const channelObj = {
      id: voiceChannelId,
      name: '测试语音',
      type: ChannelType.GuildVoice,
      bitrate: 384_000,
      members: membersMap,
      permissionsFor: () => ({ has: () => true }),
      isSendable: () => true,
      send: vi.fn(async () => ({ id: 'msg-1' })),
      messages: { fetch: vi.fn(async () => new Map()) },
    };
    self.voice.channel = channelObj;
    self.guild.channels.cache.set(voiceChannelId, channelObj);
  }
  return self as unknown as GuildMember;
}

describe('/voice command, @mention natural language voice join/leave, and voiceStateUpdate', () => {
  it('parses natural language voice join/leave intents accurately without hijacking normal chat', () => {
    expect(parseChatVoiceIntent('来语音')).toEqual({ action: 'join' });
    expect(parseChatVoiceIntent('快进语音频道吧！')).toEqual({ action: 'join' });
    expect(parseChatVoiceIntent('退语音')).toEqual({ action: 'leave' });
    expect(parseChatVoiceIntent('离开语音频道吧')).toEqual({ action: 'leave' });
    expect(parseChatVoiceIntent('今晚吃什么呀')).toBeNull();
    expect(parseChatVoiceIntent('放首晴天')).toBeNull();
  });

  it('enforces Bot Admin on /voice join & leave, allows non-admin /voice status, and allows non-admin speech after join', async () => {
    const { ctx, voiceChat, aiGenerateReply, getCapturedReceiverCbs } = createVoiceFixture();

    // Non-admin /voice join -> rejected ephemerally
    const nonAdminReply = vi.fn(async () => undefined);
    const nonAdminJoin = {
      guildId: 'g1',
      channelId: 'tc1',
      client: { user: { id: 'bot1' } },
      user: { id: 'u_normal' },
      member: makeFakeMember('u_normal', 'vc1', { isAdmin: false }),
      guild: { id: 'g1', members: { cache: new Map(), me: { id: 'bot1' } }, channels: { cache: new Map() } },
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'join',
        getChannel: () => null,
      },
      reply: nonAdminReply,
      deferReply: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
    } as unknown as ChatInputCommandInteraction;

    await voiceCommand.execute(nonAdminJoin, ctx);
    expect(nonAdminReply).toHaveBeenCalledOnce();
    expect(voiceChat.hasActiveSession('g1')).toBe(false);

    // Bot Admin /voice join -> succeeds
    const adminDefer = vi.fn(async () => undefined);
    const adminEdit = vi.fn(async () => undefined);
    const normalMember = makeFakeMember('u_normal', 'vc1', { isAdmin: false });
    const adminMember = makeFakeMember('u_admin', 'vc1', {
      isAdmin: true,
      membersInChannel: [normalMember],
    });
    const adminJoin = {
      guildId: 'g1',
      channelId: 'tc1',
      client: { user: { id: 'bot1' } },
      user: { id: 'u_admin' },
      member: adminMember,
      guild: adminMember.guild,
      channel: { id: 'tc1', isSendable: () => true, send: vi.fn(async () => undefined) },
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'join',
        getChannel: () => null,
      },
      reply: vi.fn(async () => undefined),
      deferReply: adminDefer,
      editReply: adminEdit,
    } as unknown as ChatInputCommandInteraction;

    await voiceCommand.execute(adminJoin, ctx);
    expect(adminDefer).toHaveBeenCalledOnce();
    expect(adminEdit).toHaveBeenCalledOnce();
    expect(voiceChat.hasActiveSession('g1')).toBe(true);

    // Once joined, non-admin member speaking in VC IS processed normally!
    const cbs = getCapturedReceiverCbs();
    expect(cbs).not.toBeNull();
    cbs?.onUtterance({
      userId: 'u_normal',
      pcm16kMono: Buffer.alloc(640 * 20, 1),
      durationMs: 600,
      activeSpeechMs: 500,
      activeFrameRatio: 0.8,
      startedAtMs: 1000,
      endedAtMs: 1600,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(aiGenerateReply).toHaveBeenCalledOnce();

    // Non-admin can check /voice status
    const statusDefer = vi.fn(async () => undefined);
    const statusEdit = vi.fn(async () => undefined);
    const statusCmd = {
      guildId: 'g1',
      channelId: 'tc1',
      client: { user: { id: 'bot1' } },
      user: { id: 'u_normal' },
      member: normalMember,
      guild: adminMember.guild,
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'status',
      },
      reply: vi.fn(async () => undefined),
      deferReply: statusDefer,
      editReply: statusEdit,
    } as unknown as ChatInputCommandInteraction;

    await voiceCommand.execute(statusCmd, ctx);
    expect(statusDefer).toHaveBeenCalledOnce();
    expect(statusEdit).toHaveBeenCalledOnce();
    const statusPayload = statusEdit.mock.calls[0]?.[0] as {
      embeds?: Array<{ data?: { description?: string } }>;
    };
    expect(statusPayload.embeds?.[0]?.data?.description).toContain('默认 (跟随文字频道)');

    // Admin /voice leave -> releases voiceChat AND stops music
    const leaveReply = vi.fn(async () => undefined);
    const leaveCmd = {
      guildId: 'g1',
      channelId: 'tc1',
      client: { user: { id: 'bot1' } },
      user: { id: 'u_admin' },
      member: adminMember,
      guild: adminMember.guild,
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'leave',
      },
      reply: leaveReply,
    } as unknown as ChatInputCommandInteraction;

    await voiceCommand.execute(leaveCmd, ctx);
    expect(leaveReply).toHaveBeenCalledOnce();
    expect(voiceChat.hasActiveSession('g1')).toBe(false);
  });

  it('handles @bot 来语音 / 退语音 admin gating and stays disabled when VOICE_CHAT_ENABLED=false', async () => {
    const client = { user: { id: 'bot1' } } as unknown as Client;

    // 1. Disabled companion bot instance (VOICE_CHAT_ENABLED=false)
    const disabled = createVoiceFixture({ enabled: false });
    const adminMemberDisabled = makeFakeMember('u_admin', 'vc1', { isAdmin: true });
    const disabledMsg = {
      guild: adminMemberDisabled.guild,
      channelId: 'tc1',
      channel: { id: 'tc1', isSendable: () => true, send: vi.fn(async () => undefined) },
      author: { id: 'u_admin' },
      member: adminMemberDisabled,
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 来语音',
      reply: vi.fn(async () => undefined),
    } as unknown as Message;

    expect(await handleChatVoiceMessage(client, disabledMsg, disabled.ctx)).toBe(false);
    expect(disabled.voiceChat.hasActiveSession('g1')).toBe(false);

    // 2. Enabled instance: non-admin rejected, admin joins & leaves
    const enabled = createVoiceFixture({ enabled: true });
    const nonAdmin = makeFakeMember('u_normal', 'vc1', { isAdmin: false });
    const nonAdminReply = vi.fn(async () => undefined);
    const nonAdminMsg = {
      guild: nonAdmin.guild,
      channelId: 'tc1',
      channel: { id: 'tc1', isSendable: () => true, send: vi.fn(async () => undefined) },
      author: { id: 'u_normal' },
      member: nonAdmin,
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 来语音',
      reply: nonAdminReply,
    } as unknown as Message;

    expect(await handleChatVoiceMessage(client, nonAdminMsg, enabled.ctx)).toBe(true);
    expect(nonAdminReply).toHaveBeenCalledOnce();
    expect(enabled.voiceChat.hasActiveSession('g1')).toBe(false);

    const admin = makeFakeMember('u_admin', 'vc1', { isAdmin: true });
    const adminJoinReply = vi.fn(async () => undefined);
    const adminJoinMsg = {
      guild: admin.guild,
      channelId: 'tc1',
      channel: { id: 'tc1', isSendable: () => true, send: vi.fn(async () => undefined) },
      author: { id: 'u_admin' },
      member: admin,
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 进语音吧',
      reply: adminJoinReply,
    } as unknown as Message;

    expect(await handleChatVoiceMessage(client, adminJoinMsg, enabled.ctx)).toBe(true);
    expect(adminJoinReply).toHaveBeenCalledOnce();
    expect(enabled.voiceChat.hasActiveSession('g1')).toBe(true);

    // Admin @bot 退语音 leaves VC
    const adminLeaveReply = vi.fn(async () => undefined);
    const adminLeaveMsg = {
      guild: admin.guild,
      channelId: 'tc1',
      channel: { id: 'tc1', isSendable: () => true, send: vi.fn(async () => undefined) },
      author: { id: 'u_admin' },
      member: admin,
      mentions: { users: new Map([['bot1', { id: 'bot1' }]]) },
      content: '<@bot1> 退语音',
      reply: adminLeaveReply,
    } as unknown as Message;

    expect(await handleChatVoiceMessage(client, adminLeaveMsg, enabled.ctx)).toBe(true);
    expect(adminLeaveReply).toHaveBeenCalledOnce();
    expect(enabled.voiceChat.hasActiveSession('g1')).toBe(false);
  });

  it('forwards voiceStateUpdate live humanCount and disconnect to VoiceChatService independently of music', async () => {
    const { ctx, voiceChat } = createVoiceFixture();
    const admin = makeFakeMember('u_admin', 'vc1', { isAdmin: true });
    await voiceChat.joinChannel({
      guildId: 'g1',
      guild: admin.guild as never,
      voiceChannel: admin.voice.channel as never,
      botUserId: 'bot1',
      adapterCreator: (() => ({})) as never,
    });

    expect(voiceChat.getSessionSnapshot('g1')?.humanCount).toBe(1);

    // Add a second human to the bot's voice channel and fire VoiceStateUpdate
    const membersNow = new Map([
      ['u_admin', { id: 'u_admin', user: { bot: false } }],
      ['u_2', { id: 'u_2', user: { bot: false } }],
      ['bot1', { id: 'bot1', user: { bot: true } }],
    ]);
    const botVc = { id: 'vc1', members: membersNow };
    const state = {
      guild: {
        id: 'g1',
        members: {
          me: { voice: { channel: botVc } },
        },
      },
    } as unknown as VoiceState;

    handleVoiceStateUpdate(state, state, ctx);
    expect(voiceChat.getSessionSnapshot('g1')?.humanCount).toBe(2);
    expect(voiceChat.getSessionSnapshot('g1')?.triggerMode).toBe('multi_wake_word');

    // Bot forcibly disconnected -> session cleaned up
    const disconnectedState = {
      guild: {
        id: 'g1',
        members: {
          me: { voice: { channel: null } },
        },
      },
    } as unknown as VoiceState;
    handleVoiceStateUpdate(state, disconnectedState, ctx);
    expect(voiceChat.hasActiveSession('g1')).toBe(false);
  });

  it('renders configured voice llm.modelOverride in /voice status embed', async () => {
    const { ctx } = createVoiceFixture({ llmModelOverride: 'paid/gemini-voice-fast' });
    const member = makeFakeMember('u_normal', null, { isAdmin: false });
    const statusEdit = vi.fn(async () => undefined);
    const statusCmd = {
      guildId: 'g1',
      channelId: 'tc1',
      client: { user: { id: 'bot1' } },
      user: { id: 'u_normal' },
      member,
      guild: member.guild,
      inCachedGuild: () => true,
      options: {
        getSubcommand: () => 'status',
      },
      reply: vi.fn(async () => undefined),
      deferReply: vi.fn(async () => undefined),
      editReply: statusEdit,
    } as unknown as ChatInputCommandInteraction;

    await voiceCommand.execute(statusCmd, ctx);
    expect(statusEdit).toHaveBeenCalledOnce();
    const payload = statusEdit.mock.calls[0]?.[0] as {
      embeds?: Array<{ data?: { description?: string } }>;
    };
    expect(payload.embeds?.[0]?.data?.description).toContain('`paid/gemini-voice-fast`');
  });
});
