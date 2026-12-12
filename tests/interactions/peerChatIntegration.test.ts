import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
  type Message,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeAiPeerGroup } from '../../src/commands/ai/subcommands/aiPeerSlashAndExec.js';
import { DEFAULT_AI_PEER_CHAT_CONFIG, type AiPeerChatConfig } from '../../src/config/defaults.js';
import type { AppContext } from '../../src/core/context.js';
import {
  handleMessageCreate,
  resetAiRuntimeGuards,
} from '../../src/events/messageCreate.js';
import {
  AiPeerChatCoordinator,
  DUAL_MENTION_POST_WAKE_DELAY_MS,
  isPeerStartNoticeContent,
  parsePeerStartNoticeMaxTurns,
  PEER_STOP_NOTICE_TEXT,
  rankDualMentionBots,
} from '../../src/services/ai/aiPeerChatCoordinator.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import {
  createTestHarness,
  makeMockMember,
  makeMockUser,
  makePerms,
  type TestHarness,
} from '../helpers/testContext.js';

const GUILD_ID = '910000000000000001';
const CHANNEL_ID = '920000000000000001';
const WA_CHANNEL_ID = '920000000000000002';
const BOT_A_ID = '100000000000000011';
const BOT_B_ID = '100000000000000022';
const HUMAN_ID = '200000000000000001';
const HAREM_ROLE_ID = '600000000000000001';

interface CapturedLlmMessage {
  role: string;
  content: string | Array<{ type: string; text?: string }>;
}

interface CapturedLlmBody {
  model?: string;
  messages?: CapturedLlmMessage[];
}

interface OutgoingSendPayload {
  content?: string;
  allowedMentions?: {
    parse?: string[];
    users?: string[];
    repliedUser?: boolean;
  };
}

interface BusActorInfo {
  id: string;
  username: string;
  displayName: string;
  bot: boolean;
  roleIds: string[];
}

interface BusRecord {
  id: string;
  channelId: string;
  authorId: string;
  content: string;
  createdTimestamp: number;
  method: 'human' | 'reply' | 'send';
  referenceMessageId: string | null;
  allowedMentionUsers: string[] | null;
  allowedMentionsRaw?: OutgoingSendPayload['allowedMentions'];
  mentionedRoleIds: string[];
}

interface SimulatedBotInstance {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly client: Client;
  readonly ctx: AppContext;
  readonly coordinator: AiPeerChatCoordinator;
  readonly capturedBodies: CapturedLlmBody[];
  readonly replyQueue: string[];
  readonly cleanup: () => Promise<void>;
}

function createSimulatedBot(params: {
  id: string;
  username: string;
  displayName: string;
  peerId: string;
  peerName: string;
  peerChatOverrides?: Partial<AiPeerChatConfig>;
  freeChatChannelIds?: string[];
  autoSelfieChannelIds?: string[];
  memoryEnabled?: boolean;
  initialReplies?: string[];
}): SimulatedBotInstance {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `bot-peer-e2e-${params.username}-`));
  const packStore = new AiPackStore(tmpDir);
  packStore.ensureInitialized();

  const capturedBodies: CapturedLlmBody[] = [];
  const replyQueue = [...(params.initialReplies ?? [])];

  const llmFetchFn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as CapturedLlmBody;
    capturedBodies.push(body);
    const content = replyQueue.shift() ?? '收到啦~';
    return new Response(
      JSON.stringify({
        model: 'demo-llm',
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const peerEnvDefaults = {
    enabled: true,
    peerBotIds: [params.peerId],
    maxConsecutiveTurns: params.peerChatOverrides?.maxConsecutiveTurns ?? 4,
  };

  const harness: TestHarness = createTestHarness({
    llmFetchFn,
    aiPackStore: packStore,
    withImageService: Boolean(params.autoSelfieChannelIds?.length),
    imageFetchFn: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    peerChatEnvDefaults: peerEnvDefaults,
  });

  const coordinator = new AiPeerChatCoordinator({
    envDefaults: peerEnvDefaults,
    nowFn: () => Date.now(),
  });
  harness.ctx.services.peerChatCoordinator = coordinator;

  const baseCfg = harness.ctx.repos.guildConfig.getOrCreate(GUILD_ID);
  harness.ctx.repos.guildConfig.updateAi(GUILD_ID, {
    ...baseCfg.ai,
    memoryEnabled: params.memoryEnabled ?? true,
    freeChatChannelIds: params.freeChatChannelIds ?? [],
    userProfiles: [
      { userId: params.peerId, alias: params.peerName, relation: 'friend', note: '同频道搭档' },
      { userId: HUMAN_ID, alias: '小红', relation: 'friend', note: '常驻群友' },
    ],
    selfie: {
      ...baseCfg.ai.selfie,
      enabled: Boolean(params.autoSelfieChannelIds?.length),
      allowNsfw: Boolean(params.autoSelfieChannelIds?.length),
      autoChannelIds: params.autoSelfieChannelIds ?? [],
    },
    peerChat: {
      ...DEFAULT_AI_PEER_CHAT_CONFIG,
      enabled: true,
      peerBotIds: [params.peerId],
      maxConsecutiveTurns: 4,
      minReplyDelayMs: 0,
      maxReplyDelayMs: 0,
      dualMentionWaitTimeoutMs: 5_000,
      startCooldownSec: 60,
      allowPeerSelfie: true,
      configured: true,
      ...params.peerChatOverrides,
    },
  });

  const client = {
    user: { id: params.id, username: params.username, displayName: params.displayName },
  } as unknown as Client;

  return {
    id: params.id,
    username: params.username,
    displayName: params.displayName,
    client,
    ctx: harness.ctx,
    coordinator,
    capturedBodies,
    replyQueue,
    cleanup: async () => {
      coordinator.reset();
      await harness.ctx.services.ai.dispose();
      harness.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

class SimulatedDiscordBus {
  readonly records: BusRecord[] = [];
  private seq = 100;
  private readonly bots = new Map<string, SimulatedBotInstance>();
  private readonly actors = new Map<string, BusActorInfo>();
  private readonly roles = new Map<string, { id: string; name: string }>();
  private readonly inFlightDeliveries = new Set<Promise<void>>();

  constructor() {
    this.actors.set(HUMAN_ID, {
      id: HUMAN_ID,
      username: 'xiaohong',
      displayName: '小红',
      bot: false,
      roleIds: [],
    });
    this.roles.set(HAREM_ROLE_ID, { id: HAREM_ROLE_ID, name: '后宫' });
  }

  registerBot(bot: SimulatedBotInstance, roleIds: string[] = [HAREM_ROLE_ID]): void {
    this.bots.set(bot.id, bot);
    this.actors.set(bot.id, {
      id: bot.id,
      username: bot.username,
      displayName: bot.displayName,
      bot: true,
      roleIds,
    });
  }

  nextMessageId(): string {
    this.seq += 1;
    return `80000000000000${String(this.seq).padStart(4, '0')}`;
  }

  postHumanMessage(opts: {
    channelId: string;
    content: string;
    id?: string;
    mentionedRoleIds?: string[];
  }): BusRecord {
    const record: BusRecord = {
      id: opts.id ?? this.nextMessageId(),
      channelId: opts.channelId,
      authorId: HUMAN_ID,
      content: opts.content,
      createdTimestamp: Date.now(),
      method: 'human',
      referenceMessageId: null,
      allowedMentionUsers: null,
      mentionedRoleIds: opts.mentionedRoleIds ?? this.extractRoleMentions(opts.content),
    };
    this.records.push(record);
    this.dispatchToBots(record);
    return record;
  }

  postBotMessage(opts: {
    channelId: string;
    authorId: string;
    content: string;
    method: 'reply' | 'send';
    referenceMessageId?: string | null;
    allowedMentions?: OutgoingSendPayload['allowedMentions'];
  }): BusRecord {
    const allowedUsers =
      opts.allowedMentions && Array.isArray(opts.allowedMentions.users)
        ? [...opts.allowedMentions.users]
        : opts.allowedMentions &&
            Array.isArray(opts.allowedMentions.parse) &&
            opts.allowedMentions.parse.length === 0
          ? []
          : null;
    const record: BusRecord = {
      id: this.nextMessageId(),
      channelId: opts.channelId,
      authorId: opts.authorId,
      content: opts.content,
      createdTimestamp: Date.now(),
      method: opts.method,
      referenceMessageId: opts.referenceMessageId ?? null,
      allowedMentionUsers: allowedUsers,
      allowedMentionsRaw: opts.allowedMentions,
      mentionedRoleIds: this.extractRoleMentions(opts.content),
    };
    this.records.push(record);
    this.dispatchToBots(record);
    return record;
  }

  makeSendableChannelForBot(botId: string, channelId: string) {
    return {
      id: channelId,
      isTextBased: () => true,
      isSendable: () => true,
      sendTyping: async () => undefined,
      permissionsFor: () => makePerms([PermissionFlagsBits.ViewChannel]),
      send: async (payload: OutgoingSendPayload) => {
        const rec = this.postBotMessage({
          channelId,
          authorId: botId,
          content: payload.content ?? '',
          method: 'send',
          allowedMentions: payload.allowedMentions,
        });
        return { id: rec.id };
      },
      messages: {
        fetch: async (opts?: { limit?: number; before?: string }) => {
          const channelRecords = this.records.filter((r) => r.channelId === channelId);
          let slice = channelRecords;
          if (opts?.before) {
            const idx = channelRecords.findIndex((r) => r.id === opts.before);
            slice = idx >= 0 ? channelRecords.slice(0, idx) : channelRecords;
          }
          const limit = opts?.limit ?? 50;
          const tail = slice.slice(-limit);
          const map = new Map<string, Message>();
          for (const rec of tail) {
            map.set(rec.id, this.buildMessageView(rec, botId));
          }
          return map;
        },
      },
    };
  }

  makePeerCommandInteraction(params: {
    bot: SimulatedBotInstance;
    channelId: string;
    sub: 'start' | 'stop' | 'status';
    userId?: string;
    isAdmin?: boolean;
    topic?: string;
    turns?: number;
  }) {
    const userId = params.userId ?? HUMAN_ID;
    const channel = this.makeSendableChannelForBot(params.bot.id, params.channelId);
    const membersCache = this.buildMembersCache();
    const reply = vi.fn(async () => undefined);
    const deferReply = vi.fn(async () => undefined);
    const editReply = vi.fn(async () => undefined);
    const member = makeMockMember(userId, {
      displayName: this.actors.get(userId)?.displayName ?? '小红',
      isAdmin: params.isAdmin ?? false,
    });
    const interaction = {
      id: this.nextMessageId(),
      commandName: 'ai',
      guildId: GUILD_ID,
      channelId: params.channelId,
      channel,
      guild: {
        id: GUILD_ID,
        name: '测试服务器',
        members: {
          cache: membersCache,
          fetch: async (id: string) => membersCache.get(id) ?? null,
        },
        channels: { cache: new Map([[params.channelId, channel]]) },
      },
      client: {
        user: { id: params.bot.id },
        channels: { cache: new Map([[params.channelId, channel]]) },
      },
      user: makeMockUser({
        id: userId,
        username: this.actors.get(userId)?.username ?? 'xiaohong',
        displayName: this.actors.get(userId)?.displayName ?? '小红',
      }),
      member,
      options: {
        getString: (name: string) => (name === 'topic' ? (params.topic ?? null) : null),
        getInteger: (name: string) => (name === 'turns' ? (params.turns ?? null) : null),
      },
      reply,
      deferReply,
      editReply,
    } as unknown as ChatInputCommandInteraction;

    return {
      interaction,
      member: member as unknown as GuildMember,
      reply,
      deferReply,
      editReply,
    };
  }

  async drain(): Promise<void> {
    let guard = 0;
    while (this.inFlightDeliveries.size > 0) {
      guard += 1;
      if (guard > 100) {
        throw new Error('SimulatedDiscordBus.drain() exceeded max iterations (possible loop!)');
      }
      const batch = [...this.inFlightDeliveries];
      await Promise.all(batch);
    }
  }

  private extractRoleMentions(content: string): string[] {
    const ids: string[] = [];
    for (const match of content.matchAll(/<@&(\d{15,22})>/g)) {
      if (match[1] && !ids.includes(match[1])) {
        ids.push(match[1]);
      }
    }
    return ids;
  }

  private extractUserMentions(record: BusRecord): string[] {
    const ids: string[] = [];
    for (const match of record.content.matchAll(/<@!?(\d{15,22})>/g)) {
      const id = match[1];
      if (!id || ids.includes(id)) continue;
      if (record.allowedMentionUsers !== null && !record.allowedMentionUsers.includes(id)) {
        continue;
      }
      ids.push(id);
    }
    return ids;
  }

  private buildMembersCache() {
    const cache = new Map<
      string,
      {
        id: string;
        displayName: string;
        user: { id: string; username: string; displayName: string; bot: boolean };
        roles: { cache: Map<string, { id: string; name?: string }> };
      }
    >();
    for (const actor of this.actors.values()) {
      cache.set(actor.id, {
        id: actor.id,
        displayName: actor.displayName,
        user: {
          id: actor.id,
          username: actor.username,
          displayName: actor.displayName,
          bot: actor.bot,
        },
        roles: {
          cache: new Map(
            actor.roleIds.map((rId) => [rId, { id: rId, name: this.roles.get(rId)?.name }]),
          ),
        },
      });
    }
    return cache;
  }

  private buildMessageView(record: BusRecord, viewerBotId: string): Message {
    const author = this.actors.get(record.authorId) ?? {
      id: record.authorId,
      username: `u_${record.authorId.slice(-4)}`,
      displayName: `User_${record.authorId.slice(-4)}`,
      bot: false,
      roleIds: [],
    };
    const membersCache = this.buildMembersCache();
    const mentionedUsers = new Map<
      string,
      { id: string; bot: boolean; username: string; displayName: string }
    >();
    const mentionedMembers = new Map<
      string,
      {
        id: string;
        displayName: string;
        user: { id: string; username: string; displayName: string; bot: boolean };
        roles: { cache: Map<string, { id: string; name?: string }> };
      }
    >();
    for (const uid of this.extractUserMentions(record)) {
      const target = this.actors.get(uid);
      if (target) {
        mentionedUsers.set(uid, {
          id: target.id,
          bot: target.bot,
          username: target.username,
          displayName: target.displayName,
        });
        const cachedMember = membersCache.get(uid);
        if (cachedMember) {
          mentionedMembers.set(uid, cachedMember);
        }
      }
    }

    const mentionedRoles = new Map<string, { id: string; name: string }>();
    for (const roleId of record.mentionedRoleIds) {
      const role = this.roles.get(roleId);
      if (role) {
        mentionedRoles.set(roleId, role);
      }
    }

    const channel = this.makeSendableChannelForBot(viewerBotId, record.channelId);

    const msg = {
      id: record.id,
      channelId: record.channelId,
      content: record.content,
      createdTimestamp: record.createdTimestamp,
      author: {
        id: author.id,
        bot: author.bot,
        username: author.username,
        displayName: author.displayName,
        displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
      },
      member: {
        id: author.id,
        displayName: author.displayName,
        roles: {
          cache: new Map(
            author.roleIds.map((rId) => [rId, { id: rId, name: this.roles.get(rId)?.name }]),
          ),
        },
        permissions: makePerms([]),
      },
      guild: {
        id: GUILD_ID,
        roles: { cache: new Map(this.roles) },
        members: {
          me: membersCache.get(viewerBotId) ?? null,
          cache: membersCache,
        },
      },
      mentions: {
        users: mentionedUsers,
        roles: mentionedRoles,
        members: mentionedMembers,
      },
      attachments: new Map(),
      embeds: [],
      reference: record.referenceMessageId ? { messageId: record.referenceMessageId } : null,
      fetchReference: async () => {
        if (!record.referenceMessageId) {
          throw new Error('No reference');
        }
        const refRecord = this.records.find((r) => r.id === record.referenceMessageId);
        if (!refRecord) {
          throw new Error(`Reference not found: ${record.referenceMessageId}`);
        }
        return this.buildMessageView(refRecord, viewerBotId);
      },
      channel,
      reply: async (payload: OutgoingSendPayload) => {
        const sent = this.postBotMessage({
          channelId: record.channelId,
          authorId: viewerBotId,
          content: payload.content ?? '',
          method: 'reply',
          referenceMessageId: record.id,
          allowedMentions: payload.allowedMentions,
        });
        return { id: sent.id };
      },
    } as unknown as Message;

    return msg;
  }

  private dispatchToBots(record: BusRecord): void {
    for (const bot of this.bots.values()) {
      if (bot.id === record.authorId) continue;
      const view = this.buildMessageView(record, bot.id);
      const delivery = Promise.resolve()
        .then(() => handleMessageCreate(bot.client, view, bot.ctx))
        .finally(() => {
          this.inFlightDeliveries.delete(delivery);
        });
      this.inFlightDeliveries.add(delivery);
    }
  }
}

function getSystemPromptText(body: CapturedLlmBody | undefined): string {
  return (body?.messages ?? [])
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n');
}

function getLastUserMessageText(body: CapturedLlmBody | undefined): string {
  const userMsgs = (body?.messages ?? []).filter((m) => m.role === 'user');
  const last = userMsgs[userMsgs.length - 1];
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return last.content
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('\n');
}

describe('Cross-module 2-Bot Peer Chat E2E Integration (real AiService + Coordinator + handleMessageCreate + /ai peer)', () => {
  const botsToCleanup: SimulatedBotInstance[] = [];

  beforeEach(() => {
    resetAiRuntimeGuards();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (botsToCleanup.length > 0) {
      const bot = botsToCleanup.pop()!;
      await bot.cleanup();
    }
  });

  it('(a) runs 2-bot ping-pong to exact maxConsecutiveTurns, ends via channel.send + downgraded @, and stops cleanly', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const botA = createSimulatedBot({
      id: BOT_A_ID,
      username: 'xingnai',
      displayName: '星奈',
      peerId: BOT_B_ID,
      peerName: '星落',
      peerChatOverrides: { maxConsecutiveTurns: 4 },
      initialReplies: [
        '好呀，@星落 周末一起去海边吗？',
        '@星落 记得带相机拍日落哦！',
      ],
    });
    const botB = createSimulatedBot({
      id: BOT_B_ID,
      username: 'xingluo',
      displayName: '星落',
      peerId: BOT_A_ID,
      peerName: '星奈',
      peerChatOverrides: { maxConsecutiveTurns: 4 },
      initialReplies: [
        '@星奈 海边听起来太棒了！',
        '@星奈 哈哈那就这么说定了，周末见！',
      ],
    });
    botsToCleanup.push(botA, botB);

    const bus = new SimulatedDiscordBus();
    bus.registerBot(botA);
    bus.registerBot(botB);

    bus.postHumanMessage({
      channelId: CHANNEL_ID,
      content: `<@${BOT_A_ID}> 叫上星落聊聊周末计划吧`,
    });
    await bus.drain();

    const botMessages = bus.records.filter((r) => r.authorId !== HUMAN_ID);
    expect(botMessages).toHaveLength(4);
    expect(botA.capturedBodies).toHaveLength(2);
    expect(botB.capturedBodies).toHaveLength(2);

    // Turns 1..3 use message.reply with live <@peerId>; Turn 4 (final) uses channel.send with downgraded @
    expect(botMessages[0]?.method).toBe('reply');
    expect(botMessages[0]?.content).toContain(`<@${BOT_B_ID}>`);
    expect(botMessages[1]?.method).toBe('reply');
    expect(botMessages[1]?.content).toContain(`<@${BOT_A_ID}>`);
    expect(botMessages[2]?.method).toBe('reply');
    expect(botMessages[2]?.content).toContain(`<@${BOT_B_ID}>`);

    const finalMsg = botMessages[3]!;
    expect(finalMsg.authorId).toBe(BOT_B_ID);
    expect(finalMsg.method).toBe('send');
    expect(finalMsg.referenceMessageId).toBeNull();
    expect(finalMsg.content).toContain('@星奈');
    expect(finalMsg.content).not.toContain(`<@${BOT_A_ID}>`);
    expect(finalMsg.allowedMentionUsers).toEqual([]);

    // Bot B's 2nd LLM request (Turn 4/4) received the final-turn wrap-up prompt
    const finalTurnSystem = getSystemPromptText(botB.capturedBodies[1]);
    expect(finalTurnSystem).toMatch(/4\/4|最后一轮/);

    // Even if a rogue Turn 5 directly @mentions Bot A, turn_limit circuit breaker blocks it with 0 extra LLM calls
    bus.postBotMessage({
      channelId: CHANNEL_ID,
      authorId: BOT_B_ID,
      content: `<@${BOT_A_ID}> 试探超限第5轮`,
      method: 'send',
      allowedMentions: { parse: [], users: [BOT_A_ID] },
    });
    await bus.drain();
    expect(botA.capturedBodies).toHaveLength(2);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('(b) stops early on [PEER_END] inside a freeChatChannelIds channel without re-triggering peer', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const botA = createSimulatedBot({
      id: BOT_A_ID,
      username: 'xingnai',
      displayName: '星奈',
      peerId: BOT_B_ID,
      peerName: '星落',
      freeChatChannelIds: [CHANNEL_ID],
      peerChatOverrides: { maxConsecutiveTurns: 6 },
      initialReplies: ['绝不应该被触发'],
    });
    const botB = createSimulatedBot({
      id: BOT_B_ID,
      username: 'xingluo',
      displayName: '星落',
      peerId: BOT_A_ID,
      peerName: '星奈',
      freeChatChannelIds: [CHANNEL_ID],
      peerChatOverrides: { maxConsecutiveTurns: 6 },
      initialReplies: ['嗯呢 @星奈 那我们先各自去忙吧，晚点见~ [PEER_END]'],
    });
    botsToCleanup.push(botA, botB);

    const bus = new SimulatedDiscordBus();
    bus.registerBot(botA);
    bus.registerBot(botB);

    bus.postBotMessage({
      channelId: CHANNEL_ID,
      authorId: BOT_A_ID,
      content: `<@${BOT_B_ID}> 今天天气真不错，聊两句？`,
      method: 'send',
      allowedMentions: { parse: [], users: [BOT_B_ID] },
    });
    await bus.drain();

    expect(botB.capturedBodies).toHaveLength(1);
    const botBReply = bus.records.find((r) => r.authorId === BOT_B_ID);
    expect(botBReply).toBeDefined();
    expect(botBReply?.method).toBe('send');
    expect(botBReply?.referenceMessageId).toBeNull();
    expect(botBReply?.content).not.toContain('[PEER_END]');
    expect(botBReply?.content).not.toContain(`<@${BOT_A_ID}>`);
    expect(botBReply?.content).toContain('@星奈');
    expect(botBReply?.allowedMentionUsers).toEqual([]);

    // Even though CHANNEL_ID is in botA's freeChatChannelIds, peer messages never trigger via freeChat
    expect(botA.capturedBodies).toHaveLength(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('(c) staggers @后宫 dual-mention so Bot B LLM payload includes Bot A fresh reply in 【刚才频道对话】 and excludes currentMessageId', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const botA = createSimulatedBot({
      id: BOT_A_ID,
      username: 'xingnai',
      displayName: '星奈',
      peerId: BOT_B_ID,
      peerName: '星落',
      peerChatOverrides: { maxConsecutiveTurns: 6, dualMentionWaitTimeoutMs: 5_000 },
      initialReplies: ['我先举手！今晚我想吃麻辣火锅，@星落 你呢？'],
    });
    const botB = createSimulatedBot({
      id: BOT_B_ID,
      username: 'xingluo',
      displayName: '星落',
      peerId: BOT_A_ID,
      peerName: '星奈',
      peerChatOverrides: { maxConsecutiveTurns: 6, dualMentionWaitTimeoutMs: 5_000 },
      initialReplies: ['附议麻辣火锅，再加份鲜虾滑！'],
    });
    botsToCleanup.push(botA, botB);

    const bus = new SimulatedDiscordBus();
    bus.registerBot(botA, [HAREM_ROLE_ID]);
    bus.registerBot(botB, [HAREM_ROLE_ID]);

    // Pick a deterministic snowflake ID where BOT_A ranks 0 (first mover) and BOT_B ranks 1 (second mover)
    let dualMsgId = '';
    for (let i = 1; i <= 500; i += 1) {
      const candidate = `81000000000000${String(i).padStart(4, '0')}`;
      if (rankDualMentionBots(candidate, [BOT_A_ID, BOT_B_ID])[0] === BOT_A_ID) {
        dualMsgId = candidate;
        break;
      }
    }
    expect(dualMsgId).not.toBe('');

    const humanQuestion = '大家今晚想吃什么呀？';
    bus.postHumanMessage({
      id: dualMsgId,
      channelId: CHANNEL_ID,
      content: `<@&${HAREM_ROLE_ID}> ${humanQuestion}`,
      mentionedRoleIds: [HAREM_ROLE_ID],
    });

    // Advance slightly so Bot A finishes and wakes Bot B's dual-mention waiter (and Bot B dedups Bot A's @星落)
    await vi.advanceTimersByTimeAsync(100);
    expect(botA.capturedBodies).toHaveLength(1);
    expect(botB.capturedBodies).toHaveLength(0);

    // Advance past DUAL_MENTION_POST_WAKE_DELAY_MS so Bot B fetches latest window and replies
    await vi.advanceTimersByTimeAsync(DUAL_MENTION_POST_WAKE_DELAY_MS + 100);
    await bus.drain();

    // Bot B replied exactly once (deduped Bot A's @星落 on the first-mover reply)
    expect(botB.capturedBodies).toHaveLength(1);

    const botBFinalUserTurn = getLastUserMessageText(botB.capturedBodies[0]);
    expect(botBFinalUserTurn).toContain('【刚才频道对话】');
    expect(botBFinalUserTurn).toContain('【当前对你说话】');

    const [recentPart, currentPart] = botBFinalUserTurn.split('【当前对你说话】');
    // Bot A's fresh reply is present in 【刚才频道对话】
    expect(recentPart).toContain('我先举手！今晚我想吃麻辣火锅');
    // currentMessageId (human's trigger message) is EXCLUDED from 【刚才频道对话】 and only in 【当前对你说话】
    expect(recentPart).not.toContain(humanQuestion);
    expect(currentPart).toContain(humanQuestion);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('(d) supports back-to-back /ai peer start within 10min (turns:4 vs default 2), suppresses #wa opener selfie/memory, and syncs /ai peer stop', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const botA = createSimulatedBot({
      id: BOT_A_ID,
      username: 'xingnai',
      displayName: '星奈',
      peerId: BOT_B_ID,
      peerName: '星落',
      autoSelfieChannelIds: [WA_CHANNEL_ID],
      memoryEnabled: true,
      peerChatOverrides: { maxConsecutiveTurns: 2, startCooldownSec: 60 },
      initialReplies: [
        // Session 1 Turn 1
        '好的，@星落 先聊两句热热身~',
        // Session 2 Turn 1 (opener in #wa with selfie-worded topic + synthetic [MEMORY:] + stray [PEER_END])
        '@星落 今天的日常穿搭你先挑一套？[MEMORY:preference: 爱穿制服] [PEER_END]',
        // Session 2 Turn 3
        '@星落 那我也选深蓝学院风，超搭的！',
      ],
    });
    const botB = createSimulatedBot({
      id: BOT_B_ID,
      username: 'xingluo',
      displayName: '星落',
      peerId: BOT_A_ID,
      peerName: '星奈',
      autoSelfieChannelIds: [WA_CHANNEL_ID],
      memoryEnabled: true,
      peerChatOverrides: { maxConsecutiveTurns: 2, startCooldownSec: 60 },
      initialReplies: [
        // Session 1 Turn 2 (default max=2 -> ends naturally without 🛑)
        '@星奈 哈哈先聊到这里吧！',
        // Session 2 Turn 2 (must NOT hit turn_limit despite Session 1 within 10min!)
        '@星奈 我选藏青学院西装，你呢？',
        // Session 2 Turn 4 (final turn of turns:4 -> channel.send + downgraded @)
        '@星奈 哈哈姐妹装安排上了，晚安啦！',
      ],
    });
    botsToCleanup.push(botA, botB);

    const bus = new SimulatedDiscordBus();
    bus.registerBot(botA);
    bus.registerBot(botB);

    // 1. Session 1: 2-turn chat ending naturally at guild default maxConsecutiveTurns=2 (no 🛑, no subsequent human msg)
    bus.postHumanMessage({
      channelId: WA_CHANNEL_ID,
      content: `<@${BOT_A_ID}> 和星落打个招呼`,
    });
    await bus.drain();
    expect(botA.capturedBodies).toHaveLength(1);
    expect(botB.capturedBodies).toHaveLength(1);

    // 2. Advance 70 seconds (> 60s startCooldownSec, < 10min PEER_TURN_IDLE_GAP_MS)
    await vi.advanceTimersByTimeAsync(70_000);

    // 3. Session 2: Human invokes REAL /ai peer start on Bot A with turns:4 (exceeding default 2) & selfie-worded topic in #wa
    const startCmd = bus.makePeerCommandInteraction({
      bot: botA,
      channelId: WA_CHANNEL_ID,
      sub: 'start',
      topic: '给我拍张今天的穿搭自拍并聊聊晚饭',
      turns: 4,
    });
    const cfgA = botA.ctx.repos.guildConfig.getOrCreate(GUILD_ID);
    await executeAiPeerGroup(
      startCmd.interaction,
      botA.ctx,
      GUILD_ID,
      cfgA,
      startCmd.member,
      'start',
      false,
    );
    await bus.drain();

    // Verify Bot A opener made ONLY 1 LLM call (NO selfie planner LLM call in #wa!)
    // Total Bot A LLM calls = 1 (Session 1) + 1 (Session 2 opener) + 1 (Session 2 Turn 3) = 3
    expect(botA.capturedBodies).toHaveLength(3);
    // Total Bot B LLM calls = 1 (Session 1) + 1 (Session 2 Turn 2) + 1 (Session 2 Turn 4) = 3
    expect(botB.capturedBodies).toHaveLength(3);

    // Verify Bot A opener received the selfie-worded topic in #wa yet suppressed selfie & [MEMORY:] write rules
    const openerSysPrompt = getSystemPromptText(botA.capturedBodies[1]);
    const openerUserTurn = getLastUserMessageText(botA.capturedBodies[1]);
    expect(openerUserTurn).toContain('给我拍张今天的穿搭自拍并聊聊晚饭');
    expect(openerSysPrompt).not.toContain('相机快门已就绪');
    expect(openerSysPrompt).not.toContain('[MEMORY:preference:');
    // And NO [MEMORY:] tag was persisted to Bot A's SQLite for starter user
    expect(
      botA.ctx.repos.aiMemory.listMemoriesChronological(GUILD_ID, 'user', HUMAN_ID, 20),
    ).toHaveLength(0);

    // Verify public 🎬 start banner was posted right before Session 2 opener with turns=4
    const session2StartIdx = bus.records.findIndex((r) => isPeerStartNoticeContent(r.content));
    expect(session2StartIdx).toBeGreaterThan(-1);
    const bannerRec = bus.records[session2StartIdx]!;
    expect(bannerRec.authorId).toBe(BOT_A_ID);
    expect(parsePeerStartNoticeMaxTurns(bannerRec.content)).toBe(4);
    expect(bannerRec.allowedMentionsRaw).toEqual({ parse: [] });

    // Session 2 messages after banner: Turn 1 (Bot A opener), Turn 2 (Bot B), Turn 3 (Bot A), Turn 4 (Bot B final)
    const session2Turns = bus.records.slice(session2StartIdx + 1);
    expect(session2Turns).toHaveLength(4);
    // Turn 1 opener kept live <@BOT_B> despite stray [PEER_END] in LLM output
    expect(session2Turns[0]?.authorId).toBe(BOT_A_ID);
    expect(session2Turns[0]?.content).toContain(`<@${BOT_B_ID}>`);
    expect(session2Turns[0]?.content).not.toContain('[PEER_END]');
    expect(session2Turns[0]?.content).not.toContain('[MEMORY:');
    // Turn 4 ended cleanly via channel.send with downgraded @星奈
    expect(session2Turns[3]?.authorId).toBe(BOT_B_ID);
    expect(session2Turns[3]?.method).toBe('send');
    expect(session2Turns[3]?.content).toContain('@星奈');
    expect(session2Turns[3]?.content).not.toContain(`<@${BOT_A_ID}>`);
    expect(session2Turns[3]?.allowedMentionUsers).toEqual([]);

    // Bot B synced overrideMaxTurns=4 without setting starter/cooldown, and never saw 🎬 in LLM history
    expect(botB.coordinator.getEffectiveMaxTurns(WA_CHANNEL_ID, 2)).toBe(4);
    expect(botB.coordinator.getChannelStarterUserId(WA_CHANNEL_ID)).toBeNull();
    const botBSession2Payload = JSON.stringify(botB.capturedBodies[1]?.messages ?? []);
    expect(botBSession2Payload).not.toContain('🎬');

    // 4. Verify REAL /ai peer stop broadcasts 🛑 and resets Bot B's overrideMaxTurns back to guild default 2
    const stopCmd = bus.makePeerCommandInteraction({
      bot: botA,
      channelId: WA_CHANNEL_ID,
      sub: 'stop',
      userId: HUMAN_ID,
    });
    await executeAiPeerGroup(
      stopCmd.interaction,
      botA.ctx,
      GUILD_ID,
      cfgA,
      stopCmd.member,
      'stop',
      false,
    );
    await bus.drain();
    expect(bus.records[bus.records.length - 1]?.content).toBe(PEER_STOP_NOTICE_TEXT);
    expect(botA.coordinator.getEffectiveMaxTurns(WA_CHANNEL_ID, 2)).toBe(2);
    expect(botB.coordinator.getEffectiveMaxTurns(WA_CHANNEL_ID, 2)).toBe(2);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
