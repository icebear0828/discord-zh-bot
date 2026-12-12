import { PermissionFlagsBits, type Client, type Message } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleMessageCreate,
  resetAiRuntimeGuards,
} from '../../src/events/messageCreate.js';
import {
  AiPeerChatCoordinator,
  buildPeerStartNoticeText,
  DUAL_MENTION_POST_WAKE_DELAY_MS,
  PEER_STOP_NOTICE_TEXT,
  rankDualMentionBots,
} from '../../src/services/ai/aiPeerChatCoordinator.js';
import type {
  GenerateAiReplyInput,
  GenerateAiReplyResult,
} from '../../src/services/ai/aiTypes.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { createTestCtx, makePerms } from '../helpers/testContext.js';

const SELF_BOT_ID = '100000000000000001';
const PEER_BOT_ID = '100000000000000002';
const PEER_BOT_2_ID = '100000000000000003';
const UNTRUSTED_BOT_ID = '100000000000000099';
const HUMAN_USER_ID = '300000000000000001';
const GUILD_ID = '400000000000000001';
const CHANNEL_ID = '500000000000000001';
const SHARED_ROLE_ID = '600000000000000001';

function createConfiguredLlmClient(replyContent = '嗯，我知道了~'): LlmClient {
  return new LlmClient(
    {
      baseUrl: 'https://gateway.local/v1',
      apiKey: 'sk-test',
      model: 'demo',
      timeoutMs: 5000,
      maxRetries: 0,
      rateLimitMaxRetries: 0,
    },
    {
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            model: 'demo',
            choices: [{ message: { content: replyContent } }],
            usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    },
  );
}

function makeOkReplyResult(
  overrides: Partial<Extract<GenerateAiReplyResult, { ok: true }>> = {},
): Extract<GenerateAiReplyResult, { ok: true }> {
  return {
    ok: true,
    replyText: '收到啦~',
    spokenReplySourceText: '收到啦~',
    chunks: ['收到啦~'],
    allowedMentionUserIds: [],
    storedMemoryCount: 0,
    model: 'demo',
    attempts: 1,
    usage: {
      promptTokens: 40,
      completionTokens: 10,
      totalTokens: 50,
      estimated: false,
      costUsd: 0,
      latencyMs: 20,
    },
    ...overrides,
  };
}

function findMessageIdForOrder(firstBotId: string, botIds: ReadonlyArray<string>): string {
  for (let i = 1; i <= 500; i += 1) {
    const candidate = `70000000000000${String(i).padStart(4, '0')}`;
    const ranked = rankDualMentionBots(candidate, botIds);
    if (ranked[0] === firstBotId) {
      return candidate;
    }
  }
  throw new Error(`Could not find message id ranking ${firstBotId} first`);
}

interface MockMemberLike {
  id: string;
  displayName: string;
  user?: { id: string; username: string; displayName: string; bot: boolean };
  roles?: { cache: Map<string, { id: string; name?: string }> };
}

interface BuildMessageOptions {
  id?: string;
  channelId?: string;
  guildId?: string;
  content?: string;
  createdTimestamp?: number;
  authorId?: string;
  authorBot?: boolean;
  authorUsername?: string;
  authorDisplayName?: string;
  mentionedUserIds?: ReadonlyArray<{
    id: string;
    bot?: boolean;
    username?: string;
    displayName?: string;
  }>;
  mentionedRoleIds?: ReadonlyArray<{ id: string; name: string }>;
  guildMembers?: ReadonlyArray<MockMemberLike>;
  selfMemberRoleIds?: ReadonlyArray<string>;
  visibleMemberIds?: ReadonlySet<string> | null;
  referenceMessageId?: string | null;
  directRefMessage?: Message | null;
  fetchedChannelMessages?: ReadonlyArray<Message>;
  embeds?: ReadonlyArray<Record<string, unknown>>;
  omitPermissionsFor?: boolean;
  omitGuildMembers?: boolean;
}

function buildMockMessage(opts: BuildMessageOptions = {}) {
  const id = opts.id ?? '700000000000000100';
  const channelId = opts.channelId ?? CHANNEL_ID;
  const guildId = opts.guildId ?? GUILD_ID;
  const authorId = opts.authorId ?? PEER_BOT_ID;
  const authorBot = opts.authorBot ?? true;
  const authorUsername = opts.authorUsername ?? `user_${authorId.slice(-4)}`;
  const authorDisplayName = opts.authorDisplayName ?? `Display_${authorId.slice(-4)}`;

  const mentionedUsers = new Map<
    string,
    { id: string; bot: boolean; username: string; displayName: string }
  >();
  for (const u of opts.mentionedUserIds ?? []) {
    mentionedUsers.set(u.id, {
      id: u.id,
      bot: u.bot ?? false,
      username: u.username ?? `u_${u.id.slice(-4)}`,
      displayName: u.displayName ?? `Name_${u.id.slice(-4)}`,
    });
  }

  const mentionedRoles = new Map<string, { id: string; name: string }>();
  for (const r of opts.mentionedRoleIds ?? []) {
    mentionedRoles.set(r.id, r);
  }

  const membersCache = new Map<string, MockMemberLike>();
  for (const m of opts.guildMembers ?? []) {
    membersCache.set(m.id, m);
  }

  const selfRoleCache = new Map<string, { id: string; name?: string }>();
  for (const rId of opts.selfMemberRoleIds ?? []) {
    selfRoleCache.set(rId, { id: rId });
  }
  const selfMember: MockMemberLike = {
    id: SELF_BOT_ID,
    displayName: '白虎姬',
    roles: { cache: selfRoleCache },
  };

  const replyFn = vi.fn(async () => undefined);
  const sendFn = vi.fn(async () => undefined);
  const sendTypingFn = vi.fn(async () => undefined);
  const fetchedMap = new Map<string, Message>(
    (opts.fetchedChannelMessages ?? []).map((m) => [m.id, m]),
  );
  const messagesFetchFn = vi.fn(async () => fetchedMap);
  const fetchReferenceFn = vi.fn(async () => {
    if (opts.directRefMessage) return opts.directRefMessage;
    throw new Error('No reference');
  });

  const channelBase: Record<string, unknown> = {
    isTextBased: () => true,
    isSendable: () => true,
    sendTyping: sendTypingFn,
    send: sendFn,
    messages: { fetch: messagesFetchFn },
  };

  if (!opts.omitPermissionsFor) {
    const visibleSet = opts.visibleMemberIds;
    channelBase['permissionsFor'] = (member: { id?: string }) => {
      if (!visibleSet) {
        return makePerms([PermissionFlagsBits.ViewChannel]);
      }
      const allowed = member.id ? visibleSet.has(member.id) : false;
      return makePerms(allowed ? [PermissionFlagsBits.ViewChannel] : []);
    };
  }

  const guildObj: Record<string, unknown> = {
    id: guildId,
    roles: { cache: new Map(mentionedRoles) },
  };
  if (!opts.omitGuildMembers) {
    guildObj['members'] = {
      me: selfMember,
      cache: membersCache,
    };
  }

  const message = {
    id,
    channelId,
    content: opts.content ?? '',
    createdTimestamp: opts.createdTimestamp ?? Date.now(),
    author: {
      id: authorId,
      bot: authorBot,
      username: authorUsername,
      displayName: authorDisplayName,
    },
    member: {
      id: authorId,
      displayName: authorDisplayName,
      roles: { cache: new Map() },
      permissions: makePerms([]),
    },
    guild: guildObj,
    mentions: {
      users: mentionedUsers,
      roles: mentionedRoles,
      members: new Map<string, MockMemberLike>(),
    },
    attachments: new Map(),
    embeds: [...(opts.embeds ?? [])],
    reference: opts.referenceMessageId ? { messageId: opts.referenceMessageId } : null,
    fetchReference: fetchReferenceFn,
    channel: channelBase,
    reply: replyFn,
  } as unknown as Message;

  return {
    message,
    replyFn,
    sendFn,
    sendTypingFn,
    messagesFetchFn,
    fetchReferenceFn,
  };
}

function enablePeerChat(
  ctx: ReturnType<typeof createTestCtx>,
  overrides: Partial<ReturnType<typeof ctx.repos.guildConfig.getOrCreate>['ai']['peerChat']> = {},
): void {
  const cfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
  ctx.repos.guildConfig.updateAi(GUILD_ID, {
    ...cfg.ai,
    peerChat: {
      ...cfg.ai.peerChat,
      enabled: true,
      peerBotIds: [PEER_BOT_ID],
      maxConsecutiveTurns: 6,
      minReplyDelayMs: 0,
      maxReplyDelayMs: 0,
      dualMentionWaitTimeoutMs: 3000,
      configured: true,
      ...overrides,
    },
  });
}

describe('handleMessageCreate peer bot chat & dual-mention relay', () => {
  const fakeClient = { user: { id: SELF_BOT_ID } } as unknown as Client;

  beforeEach(() => {
    resetAiRuntimeGuards();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores self bot and untrusted bots with zero REST calls, and bypasses leveling/worldEvent for trusted peers', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      ctx.services.peerChatCoordinator = new AiPeerChatCoordinator();
      enablePeerChat(ctx);
      const cfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
      ctx.repos.guildConfig.updateAi(GUILD_ID, {
        ...cfg.ai,
        freeChatChannelIds: [CHANNEL_ID],
      });

      const xpSpy = vi.spyOn(ctx.services.leveling, 'awardMessageXp');
      const worldSpy = vi.spyOn(ctx.services.worldEvent, 'tryAutoSpawnOnMessage');
      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());

      // 1. Self bot message -> immediate exit
      const selfMsg = buildMockMessage({
        id: '700000000000000001',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> hi`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, selfMsg.message, ctx);
      expect(selfMsg.fetchReferenceFn).not.toHaveBeenCalled();
      expect(selfMsg.messagesFetchFn).not.toHaveBeenCalled();
      expect(genSpy).not.toHaveBeenCalled();

      // 2. Untrusted third-party bot -> immediate exit, zero REST calls even with mention + reference
      const untrustedMsg = buildMockMessage({
        id: '700000000000000002',
        authorId: UNTRUSTED_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> hey`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        referenceMessageId: '700000000000000000',
      });
      await handleMessageCreate(fakeClient, untrustedMsg.message, ctx);
      expect(untrustedMsg.fetchReferenceFn).not.toHaveBeenCalled();
      expect(untrustedMsg.messagesFetchFn).not.toHaveBeenCalled();
      expect(genSpy).not.toHaveBeenCalled();

      // 3. Trusted peer bot with direct @mention -> bypasses leveling & worldEvent, invokes AI
      const peerMsg = buildMockMessage({
        id: '700000000000000003',
        authorId: PEER_BOT_ID,
        authorBot: true,
        authorDisplayName: '白离卿',
        content: `<@${SELF_BOT_ID}> 今天去哪玩？`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, peerMsg.message, ctx);
      expect(xpSpy).not.toHaveBeenCalled();
      expect(worldSpy).not.toHaveBeenCalled();
      expect(genSpy).toHaveBeenCalledTimes(1);
      expect(peerMsg.replyFn).toHaveBeenCalledTimes(1);
      expect(genSpy.mock.calls[0]?.[0]).toMatchObject({
        isPeerBotAuthor: true,
        peerChatEnabledInChannel: true,
      });
    } finally {
      ctx.db.close();
    }
  });

  it('triggers channel stop on peer 🛑 broadcast and filters out bot system notices and pure-embed cards', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx);

      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      // Start an active peer delay and dual-mention wait to prove 🛑 stops both
      const delayPromise = coordinator.waitPeerReplyDelay(CHANNEL_ID, 5_000, 5_000);
      const dualPromise = coordinator.registerDualMentionWait(CHANNEL_ID, '700000000000000050', [PEER_BOT_ID], 5_000);

      const stopMsg = buildMockMessage({
        id: '700000000000000051',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: PEER_STOP_NOTICE_TEXT,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, stopMsg.message, ctx);

      expect(await delayPromise).toMatchObject({ cancelled: true, reason: 'channel_stop' });
      expect(await dualPromise).toMatchObject({ cancelled: true, reason: 'channel_stop' });
      expect(genSpy).not.toHaveBeenCalled();
      expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('[ai:peer_stop]'))).toBe(true);
      expect(warnSpy).not.toHaveBeenCalled();

      // Bot system notice (⚠️ / 🎵 / 🎙️) -> ignored
      const warnNotice = buildMockMessage({
        id: '700000000000000052',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `⚠️ 模型繁忙 <@${SELF_BOT_ID}>`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, warnNotice.message, ctx);

      // Pure embed card with empty text -> ignored
      const pureEmbed = buildMockMessage({
        id: '700000000000000053',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: '   ',
        embeds: [{ title: '点歌卡片' }],
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, pureEmbed.message, ctx);

      expect(genSpy).not.toHaveBeenCalled();
    } finally {
      ctx.db.close();
    }
  });

  it('never triggers peer bot messages via freeChatChannelIds and honors peer channel allow/ignore rules', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      ctx.services.peerChatCoordinator = new AiPeerChatCoordinator();
      enablePeerChat(ctx);
      const cfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
      ctx.repos.guildConfig.updateAi(GUILD_ID, {
        ...cfg.ai,
        freeChatChannelIds: [CHANNEL_ID],
      });

      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());

      // Peer message in free-chat channel WITHOUT @mention and WITHOUT reply to self -> must NOT trigger
      const unmentionedPeer = buildMockMessage({
        id: '700000000000000061',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: '随便说一句不艾特谁',
      });
      await handleMessageCreate(fakeClient, unmentionedPeer.message, ctx);
      expect(genSpy).not.toHaveBeenCalled();

      // Peer message replying to self -> DOES trigger
      const selfOriginal = buildMockMessage({
        id: '700000000000000060',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: '姐姐早安',
      }).message;
      const replyToSelfPeer = buildMockMessage({
        id: '700000000000000062',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: '早安呀',
        referenceMessageId: selfOriginal.id,
        directRefMessage: selfOriginal,
      });
      await handleMessageCreate(fakeClient, replyToSelfPeer.message, ctx);
      expect(genSpy).toHaveBeenCalledTimes(1);

      // Peer channel ignored -> must NOT trigger even when directly mentioned
      enablePeerChat(ctx, { ignoredChannelIds: [CHANNEL_ID] });
      const ignoredChanPeer = buildMockMessage({
        id: '700000000000000063',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 忽略频道测试`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, ignoredChanPeer.message, ctx);
      expect(genSpy).toHaveBeenCalledTimes(1);
    } finally {
      ctx.db.close();
    }
  });

  it('extracts trusted peer mentions and passes visible peerChatParticipants with userProfiles aliases', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      ctx.services.peerChatCoordinator = new AiPeerChatCoordinator();
      enablePeerChat(ctx, { peerBotIds: [PEER_BOT_ID, PEER_BOT_2_ID] });
      const cfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
      ctx.repos.guildConfig.updateAi(GUILD_ID, {
        ...cfg.ai,
        userProfiles: [
          { userId: PEER_BOT_ID, alias: '姐姐', relation: 'vip', note: '亲姐姐' },
        ],
      });

      const capturedInputs: GenerateAiReplyInput[] = [];
      vi.spyOn(ctx.services.ai, 'generateReply').mockImplementation(async (input) => {
        capturedInputs.push(input);
        return makeOkReplyResult();
      });

      // Human mentions self, trusted peer (visible), and untrusted bot; PEER_BOT_2 is NOT visible in channel
      const msg = buildMockMessage({
        id: '700000000000000070',
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: `<@${SELF_BOT_ID}> 你觉得 <@${PEER_BOT_ID}> 和 <@${UNTRUSTED_BOT_ID}> 谁厉害`,
        mentionedUserIds: [
          { id: SELF_BOT_ID, bot: true, displayName: '白虎姬' },
          { id: PEER_BOT_ID, bot: true, displayName: '白离卿' },
          { id: UNTRUSTED_BOT_ID, bot: true, displayName: '第三方机器人' },
        ],
        guildMembers: [
          {
            id: PEER_BOT_ID,
            displayName: '白离卿',
            user: { id: PEER_BOT_ID, username: 'bailiqing', displayName: '白离卿', bot: true },
          },
          {
            id: PEER_BOT_2_ID,
            displayName: '隐藏同伴',
            user: { id: PEER_BOT_2_ID, username: 'hidden_peer', displayName: '隐藏同伴', bot: true },
          },
        ],
        // Only PEER_BOT_ID has ViewChannel; PEER_BOT_2_ID lacks ViewChannel
        visibleMemberIds: new Set([SELF_BOT_ID, PEER_BOT_ID]),
      });

      // Use message id where SELF_BOT_ID ranks first so it does not wait for PEER_BOT_ID
      const firstId = findMessageIdForOrder(SELF_BOT_ID, [SELF_BOT_ID, PEER_BOT_ID]);
      (msg.message as unknown as { id: string }).id = firstId;

      await handleMessageCreate(fakeClient, msg.message, ctx);

      expect(capturedInputs).toHaveLength(1);
      const input = capturedInputs[0]!;
      expect(input.peerChatEnabledInChannel).toBe(true);
      expect(input.trustedPeerBotIds).toEqual([PEER_BOT_ID, PEER_BOT_2_ID]);
      // Mentioned users includes trusted peer, excludes self & untrusted bot
      expect(input.mentionedUsers?.map((u) => u.id)).toEqual([PEER_BOT_ID]);
      // Visible peer participants includes PEER_BOT_ID with displayName + alias '姐姐', excludes invisible PEER_BOT_2_ID
      expect(input.peerChatParticipants).toEqual([
        {
          id: PEER_BOT_ID,
          names: expect.arrayContaining(['白离卿', '姐姐']),
        },
      ]);
    } finally {
      ctx.db.close();
    }
  });

  it('skips human 5s cooldown for peer turns, enforces turn circuit breaker, and uses channel.send on final turn or peerEnded', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { maxConsecutiveTurns: 3, minReplyDelayMs: 0, maxReplyDelayMs: 0 });

      const capturedInputs: GenerateAiReplyInput[] = [];
      let replyPeerEnded = false;
      vi.spyOn(ctx.services.ai, 'generateReply').mockImplementation(async (input) => {
        capturedInputs.push(input);
        return makeOkReplyResult({
          chunks: ['收尾啦~'],
          allowedMentionUserIds: [PEER_BOT_ID, HUMAN_USER_ID],
          ...(replyPeerEnded ? { peerEnded: true } : {}),
        });
      });
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const now = Date.now();
      const hist1 = buildMockMessage({
        id: '700000000000000101',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: '第一句',
        createdTimestamp: now - 3000,
      }).message;

      // Turn 2 of 3 (hist1 + current = 2 turns, max=3 -> turnIndex=3, isFinalTurn=true!)
      const finalTurnMsg = buildMockMessage({
        id: '700000000000000102',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 第二句`,
        createdTimestamp: now - 2000,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [hist1],
      });
      await handleMessageCreate(fakeClient, finalTurnMsg.message, ctx);

      expect(capturedInputs).toHaveLength(1);
      expect(capturedInputs[0]?.peerTurnMeta).toEqual({
        turnIndex: 3,
        maxTurns: 3,
        isFinalTurn: true,
      });
      // Final turn sends via channel.send (NOT message.reply) and strips peer ID from allowedMentions
      expect(finalTurnMsg.replyFn).not.toHaveBeenCalled();
      expect(finalTurnMsg.sendFn).toHaveBeenCalledTimes(1);
      expect(finalTurnMsg.sendFn.mock.calls[0]?.[0]).toMatchObject({
        content: '收尾啦~',
        allowedMentions: { parse: [], users: [] },
      });

      // Immediately send another turn from the SAME peer bot (within 5s human cooldown!)
      // With 2 prior turns + current = 3 turns >= maxConsecutiveTurns(3) -> skipped by turn_limit (NOT cooldown!)
      const hist2 = buildMockMessage({
        id: '700000000000000103',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: '收尾啦~',
        createdTimestamp: now - 1500,
      }).message;
      const limitMsg = buildMockMessage({
        id: '700000000000000104',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 超限测试`,
        createdTimestamp: now - 1000,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [hist1, hist2],
      });
      await handleMessageCreate(fakeClient, limitMsg.message, ctx);
      expect(capturedInputs).toHaveLength(1);
      expect(
        infoSpy.mock.calls.some(
          (c) => String(c[0]).includes('[ai:peer_skip]') && String(c[0]).includes('reason=turn_limit'),
        ),
      ).toBe(true);

      // Early natural end (res.peerEnded = true on turn 1/6) -> also uses channel.send, and runs immediately without 5s cooldown!
      enablePeerChat(ctx, { maxConsecutiveTurns: 6, minReplyDelayMs: 0, maxReplyDelayMs: 0 });
      replyPeerEnded = true;
      const earlyEndMsg = buildMockMessage({
        id: '700000000000000105',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 聊完早点睡吧`,
        createdTimestamp: now,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [],
      });
      await handleMessageCreate(fakeClient, earlyEndMsg.message, ctx);
      expect(capturedInputs).toHaveLength(2);
      expect(capturedInputs[1]?.peerTurnMeta).toEqual({
        turnIndex: 2,
        maxTurns: 6,
        isFinalTurn: false,
      });
      expect(earlyEndMsg.replyFn).not.toHaveBeenCalled();
      expect(earlyEndMsg.sendFn).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      ctx.db.close();
    }
  });

  it('cancels peer reply delay and aborts in-flight peer generation when a human speaks in the channel', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { minReplyDelayMs: 5_000, maxReplyDelayMs: 5_000 });

      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      // 1. Human interrupts during peer delay -> cancelled before generateReply
      const peerDelayed = buildMockMessage({
        id: '700000000000000201',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 延迟期间被打断`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      const peerPromise = handleMessageCreate(fakeClient, peerDelayed.message, ctx);

      // Wait a microtask tick so executeAiTask enters waitPeerReplyDelay
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(coordinator.getChannelStatusSnapshot(CHANNEL_ID).activeDelayCount).toBe(1);

      // Human posts a normal chat message (not mentioning bot) -> cancels peer delay
      const humanInterrupt = buildMockMessage({
        id: '700000000000000202',
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: '大家晚饭吃啥',
      });
      await handleMessageCreate(fakeClient, humanInterrupt.message, ctx);
      await peerPromise;

      expect(genSpy).not.toHaveBeenCalled();
      expect(peerDelayed.replyFn).not.toHaveBeenCalled();
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            String(c[0]).includes('[ai:peer_skip]') && String(c[0]).includes('reason=delay_cancelled'),
        ),
      ).toBe(true);

      // 2. Human interrupts during in-flight generateReply -> abortSignal fires and nothing is sent
      enablePeerChat(ctx, { minReplyDelayMs: 0, maxReplyDelayMs: 0 });
      let capturedSignal: AbortSignal | undefined;
      let releaseGenerate!: () => void;
      const inFlightStarted = new Promise<void>((resolve) => {
        genSpy.mockImplementationOnce(async (input) => {
          capturedSignal = input.abortSignal;
          resolve();
          await new Promise<void>((done) => {
            releaseGenerate = done;
          });
          return makeOkReplyResult();
        });
      });

      const peerInFlight = buildMockMessage({
        id: '700000000000000203',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 生成中被打断`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      const inFlightPromise = handleMessageCreate(fakeClient, peerInFlight.message, ctx);
      await inFlightStarted;
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);

      const humanInterrupt2 = buildMockMessage({
        id: '700000000000000204',
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: '打断一下',
      });
      await handleMessageCreate(fakeClient, humanInterrupt2.message, ctx);
      expect(capturedSignal?.aborted).toBe(true);

      releaseGenerate();
      await inFlightPromise;
      expect(peerInFlight.replyFn).not.toHaveBeenCalled();
      expect(peerInFlight.sendFn).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      ctx.db.close();
    }
  });

  it('logs [ai:peer_error] via console.info and stays completely silent on peer LLM errors or unconfigured AI', async () => {
    const unconfCtx = createTestCtx();
    try {
      unconfCtx.services.peerChatCoordinator = new AiPeerChatCoordinator();
      enablePeerChat(unconfCtx);
      const unconfMsg = buildMockMessage({
        id: '700000000000000301',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 测试未配置`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, unconfMsg.message, unconfCtx);
      expect(unconfMsg.replyFn).not.toHaveBeenCalled();
      expect(unconfMsg.sendFn).not.toHaveBeenCalled();
    } finally {
      unconfCtx.db.close();
    }

    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      ctx.services.peerChatCoordinator = new AiPeerChatCoordinator();
      enablePeerChat(ctx);
      vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue({
        ok: false,
        errorCode: 'upstream_error',
        errorMessage: '上游服务暂不可用',
        errorDetail: 'HTTP 502',
      });
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const errMsg = buildMockMessage({
        id: '700000000000000302',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 测试报错静默`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
      });
      await handleMessageCreate(fakeClient, errMsg.message, ctx);

      expect(errMsg.replyFn).not.toHaveBeenCalled();
      expect(errMsg.sendFn).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('[ai:peer_error]'))).toBe(true);
    } finally {
      ctx.db.close();
    }
  });

  it('staggers dual-mention human messages, dedups first-mover @mention of second-mover, and fetches latest context after post-wake delay', async () => {
    vi.useFakeTimers();
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { dualMentionWaitTimeoutMs: 10_000 });

      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const capturedInputs: GenerateAiReplyInput[] = [];
      vi.spyOn(ctx.services.ai, 'generateReply').mockImplementation(async (input) => {
        capturedInputs.push(input);
        return makeOkReplyResult({ chunks: ['我也觉得姐姐说得对~'] });
      });

      // Find message ID where PEER_BOT_ID is rank 0 and SELF_BOT_ID is rank 1
      const humanMsgId = findMessageIdForOrder(PEER_BOT_ID, [SELF_BOT_ID, PEER_BOT_ID]);
      const peerFirstReplyMsg = buildMockMessage({
        id: '700000000000009999',
        authorId: PEER_BOT_ID,
        authorBot: true,
        authorDisplayName: '白离卿',
        content: `<@${SELF_BOT_ID}> 我先来回答主人啦`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        referenceMessageId: humanMsgId,
      });

      // Human uses shared role @后宫 held by both SELF_BOT_ID and PEER_BOT_ID
      const humanMsg = buildMockMessage({
        id: humanMsgId,
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: `<@&${SHARED_ROLE_ID}> 你们俩怎么看？`,
        mentionedRoleIds: [{ id: SHARED_ROLE_ID, name: '后宫' }],
        selfMemberRoleIds: [SHARED_ROLE_ID],
        guildMembers: [
          {
            id: PEER_BOT_ID,
            displayName: '白离卿',
            roles: { cache: new Map([[SHARED_ROLE_ID, { id: SHARED_ROLE_ID, name: '后宫' }]]) },
          },
        ],
        visibleMemberIds: new Set([SELF_BOT_ID, PEER_BOT_ID]),
        fetchedChannelMessages: [peerFirstReplyMsg.message],
      });

      const humanTask = handleMessageCreate(fakeClient, humanMsg.message, ctx);
      await vi.advanceTimersByTimeAsync(10);

      // Second mover is waiting for PEER_BOT_ID; has NOT called generateReply yet
      expect(coordinator.getChannelStatusSnapshot(CHANNEL_ID).pendingDualMentionCount).toBe(1);
      expect(capturedInputs).toHaveLength(0);

      // First mover (PEER_BOT_ID) sends its reply to humanMsgId AND @mentions SELF_BOT_ID
      await handleMessageCreate(fakeClient, peerFirstReplyMsg.message, ctx);

      // First mover's @mention MUST be deduplicated (logged via console.info) so we do NOT reply twice!
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            String(c[0]).includes('[ai:peer_skip]') &&
            String(c[0]).includes('reason=dual_mention_dedup'),
        ),
      ).toBe(true);
      expect(peerFirstReplyMsg.replyFn).not.toHaveBeenCalled();

      // Still waiting DUAL_MENTION_POST_WAKE_DELAY_MS before calling generateReply
      await vi.advanceTimersByTimeAsync(DUAL_MENTION_POST_WAKE_DELAY_MS - 100);
      expect(capturedInputs).toHaveLength(0);

      // Advance past post-wake delay -> second mover runs and sees peerFirstReplyMsg in latest channelWindow!
      await vi.advanceTimersByTimeAsync(200);
      await humanTask;

      expect(capturedInputs).toHaveLength(1);
      expect(humanMsg.replyFn).toHaveBeenCalledTimes(1);
      // Verify messages.fetch did NOT pass `before: humanMsgId` so fresh peer reply is visible
      expect(humanMsg.messagesFetchFn).toHaveBeenCalledTimes(1);
      const fetchArg = (
        humanMsg.messagesFetchFn.mock.calls[0] as unknown as [Record<string, unknown>] | undefined
      )?.[0];
      expect(fetchArg).toBeDefined();
      expect(fetchArg?.['before']).toBeUndefined();
      expect(capturedInputs[0]?.channelWindow?.some((m) => m.id === peerFirstReplyMsg.message.id)).toBe(
        true,
      );
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      ctx.db.close();
    }
  });

  it('supports .env defaults fallback, module-level coordinator fallback, and defensive minimal mocks', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      // Do NOT set ctx.services.peerChatCoordinator -> tests fallback module coordinator
      ctx.peerChatEnvDefaults = {
        enabled: true,
        peerBotIds: [PEER_BOT_ID],
        maxConsecutiveTurns: 4,
      };
      // Also set 0ms delay on guild config without `configured: true` so envDefaults still merge
      const cfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
      ctx.repos.guildConfig.updateAi(GUILD_ID, {
        ...cfg.ai,
        peerChat: {
          ...cfg.ai.peerChat,
          minReplyDelayMs: 0,
          maxReplyDelayMs: 0,
        },
      });

      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());

      // Minimal mock omitting guild.members, guild.roles, mentions.roles, channel.permissionsFor
      const minimalPeerMsg = buildMockMessage({
        id: '700000000000000401',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 极简mock测试`,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        omitGuildMembers: true,
        omitPermissionsFor: true,
      });

      await handleMessageCreate(fakeClient, minimalPeerMsg.message, ctx);
      expect(genSpy).toHaveBeenCalledTimes(1);
      expect(genSpy.mock.calls[0]?.[0]).toMatchObject({
        isPeerBotAuthor: true,
        peerChatEnabledInChannel: true,
        trustedPeerBotIds: [PEER_BOT_ID],
        peerTurnMeta: {
          turnIndex: 2,
          maxTurns: 4,
          isFinalTurn: false,
        },
      });
    } finally {
      ctx.db.close();
    }
  });

  it('honors aiMemory channel resetAt and coordinator turn overrides in consecutive peer turn counting', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { maxConsecutiveTurns: 2, minReplyDelayMs: 0, maxReplyDelayMs: 0 });

      const capturedInputs: GenerateAiReplyInput[] = [];
      vi.spyOn(ctx.services.ai, 'generateReply').mockImplementation(async (input) => {
        capturedInputs.push(input);
        return makeOkReplyResult();
      });

      const now = Date.now();
      const oldHist1 = buildMockMessage({
        id: '700000000000000501',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: '旧对话1',
        createdTimestamp: now - 10_000,
      }).message;
      const oldHist2 = buildMockMessage({
        id: '700000000000000502',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: '旧对话2',
        createdTimestamp: now - 9_000,
      }).message;

      // 1. Set resetAt AFTER oldHist1 & oldHist2 -> only current message counts (1 < 2 -> turnIndex=2, isFinalTurn=true)
      ctx.repos.aiMemory.setChannelResetAt(GUILD_ID, CHANNEL_ID, now - 5_000);
      const afterResetMsg = buildMockMessage({
        id: '700000000000000503',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 重置后的新对话`,
        createdTimestamp: now - 1_000,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [oldHist1, oldHist2],
      });
      await handleMessageCreate(fakeClient, afterResetMsg.message, ctx);
      expect(capturedInputs).toHaveLength(1);
      expect(capturedInputs[0]?.peerTurnMeta).toEqual({
        turnIndex: 2,
        maxTurns: 2,
        isFinalTurn: true,
      });

      // 2. Coordinator turn override (5 > default 2) allows 3rd turn cleanly
      ctx.repos.aiMemory.setChannelResetAt(GUILD_ID, CHANNEL_ID, 0);
      coordinator.setChannelTurnOverride(CHANNEL_ID, 5, HUMAN_USER_ID, 60);
      const overrideMsg = buildMockMessage({
        id: '700000000000000504',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 覆盖轮数测试`,
        createdTimestamp: now,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [oldHist1, oldHist2],
      });
      await handleMessageCreate(fakeClient, overrideMsg.message, ctx);
      expect(capturedInputs).toHaveLength(2);
      expect(capturedInputs[1]?.peerTurnMeta).toEqual({
        turnIndex: 4,
        maxTurns: 5,
        isFinalTurn: false,
      });
      expect(overrideMsg.replyFn).toHaveBeenCalledTimes(1);
    } finally {
      ctx.db.close();
    }
  });

  it('handles dual-mention timeout fallback, 🛑 cancellation during wait, and skips waiting for invisible peers', async () => {
    vi.useFakeTimers();
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { dualMentionWaitTimeoutMs: 3_000 });

      const genSpy = vi.spyOn(ctx.services.ai, 'generateReply').mockResolvedValue(makeOkReplyResult());
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

      // 1. Direct dual-mention where PEER_BOT_ID lacks ViewChannel -> does NOT wait, replies immediately!
      const invisibleMsgId = findMessageIdForOrder(PEER_BOT_ID, [SELF_BOT_ID, PEER_BOT_ID]);
      const invisiblePeerMsg = buildMockMessage({
        id: invisibleMsgId,
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: `<@${SELF_BOT_ID}> <@${PEER_BOT_ID}> 你们在吗`,
        mentionedUserIds: [
          { id: SELF_BOT_ID, bot: true },
          { id: PEER_BOT_ID, bot: true },
        ],
        guildMembers: [{ id: PEER_BOT_ID, displayName: '白离卿' }],
        visibleMemberIds: new Set([SELF_BOT_ID]),
      });
      await handleMessageCreate(fakeClient, invisiblePeerMsg.message, ctx);
      expect(genSpy).toHaveBeenCalledTimes(1);
      expect(coordinator.getChannelStatusSnapshot(CHANNEL_ID).pendingDualMentionCount).toBe(0);

      // Advance past 5s human cooldown
      await vi.advanceTimersByTimeAsync(6_000);

      // 2. Visible peer times out -> falls back and replies right at 3000ms without extra post-wake delay
      const timeoutMsgId = findMessageIdForOrder(PEER_BOT_ID, [SELF_BOT_ID, PEER_BOT_ID]);
      const timeoutMsg = buildMockMessage({
        id: timeoutMsgId,
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: `<@${SELF_BOT_ID}> <@${PEER_BOT_ID}> 超时兜底测试`,
        mentionedUserIds: [
          { id: SELF_BOT_ID, bot: true },
          { id: PEER_BOT_ID, bot: true },
        ],
        guildMembers: [{ id: PEER_BOT_ID, displayName: '白离卿' }],
        visibleMemberIds: new Set([SELF_BOT_ID, PEER_BOT_ID]),
      });
      const timeoutTask = handleMessageCreate(fakeClient, timeoutMsg.message, ctx);
      await vi.advanceTimersByTimeAsync(2_900);
      expect(genSpy).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(150);
      await timeoutTask;
      expect(genSpy).toHaveBeenCalledTimes(2);
      expect(timeoutMsg.replyFn).toHaveBeenCalledTimes(1);

      // Advance past 5s human cooldown
      await vi.advanceTimersByTimeAsync(6_000);

      // 3. Peer 🛑 stop broadcast during dual-mention wait cancels second mover completely
      const cancelMsgId = findMessageIdForOrder(PEER_BOT_ID, [SELF_BOT_ID, PEER_BOT_ID]);
      const cancelMsg = buildMockMessage({
        id: cancelMsgId,
        authorId: HUMAN_USER_ID,
        authorBot: false,
        content: `<@${SELF_BOT_ID}> <@${PEER_BOT_ID}> 急停取消测试`,
        mentionedUserIds: [
          { id: SELF_BOT_ID, bot: true },
          { id: PEER_BOT_ID, bot: true },
        ],
        guildMembers: [{ id: PEER_BOT_ID, displayName: '白离卿' }],
        visibleMemberIds: new Set([SELF_BOT_ID, PEER_BOT_ID]),
      });
      const cancelTask = handleMessageCreate(fakeClient, cancelMsg.message, ctx);
      await vi.advanceTimersByTimeAsync(50);
      expect(coordinator.getChannelStatusSnapshot(CHANNEL_ID).pendingDualMentionCount).toBe(1);

      const stopBroadcast = buildMockMessage({
        id: '700000000000000699',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: PEER_STOP_NOTICE_TEXT,
      });
      await handleMessageCreate(fakeClient, stopBroadcast.message, ctx);
      await cancelTask;

      expect(genSpy).toHaveBeenCalledTimes(2);
      expect(cancelMsg.replyFn).not.toHaveBeenCalled();
      expect(
        infoSpy.mock.calls.some(
          (c) =>
            String(c[0]).includes('[ai:peer_skip]') &&
            String(c[0]).includes('reason=dual_mention_cancelled'),
        ),
      ).toBe(true);
    } finally {
      ctx.db.close();
    }
  });

  it('syncs remote 🎬 start banner maxTurns via console.info without triggering AI, and falls back to channelWindow banner if missed', async () => {
    const ctx = createTestCtx({ llmClient: createConfiguredLlmClient() });
    try {
      const coordinator = new AiPeerChatCoordinator();
      ctx.services.peerChatCoordinator = coordinator;
      enablePeerChat(ctx, { maxConsecutiveTurns: 2, minReplyDelayMs: 0, maxReplyDelayMs: 0 });

      const capturedInputs: GenerateAiReplyInput[] = [];
      vi.spyOn(ctx.services.ai, 'generateReply').mockImplementation(async (input) => {
        capturedInputs.push(input);
        return makeOkReplyResult();
      });
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      // 1. Live 🎬 banner from trusted peer syncs overrideMaxTurns=4 without setting starter/cooldown or triggering AI
      const startBannerText = buildPeerStartNoticeText('宵夜吃火锅还是烧烤', 4);
      const bannerMsg = buildMockMessage({
        id: '700000000000000801',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: startBannerText,
      });
      await handleMessageCreate(fakeClient, bannerMsg.message, ctx);
      expect(capturedInputs).toHaveLength(0);
      expect(coordinator.getEffectiveMaxTurns(CHANNEL_ID, 2)).toBe(4);
      expect(coordinator.getChannelStarterUserId(CHANNEL_ID)).toBeNull();
      expect(coordinator.checkStartCooldown(CHANNEL_ID, 60).allowed).toBe(true);
      expect(infoSpy.mock.calls.some((c) => String(c[0]).includes('[ai:peer_start_sync]'))).toBe(
        true,
      );
      expect(warnSpy).not.toHaveBeenCalled();

      // 2. Missed 🎬 event fallback: clear local override, put 2 prior turns + 🎬(4) in fetchedChannelMessages
      coordinator.clearChannelTurnOverride(CHANNEL_ID);
      expect(coordinator.getEffectiveMaxTurns(CHANNEL_ID, 2)).toBe(2);

      const now = Date.now();
      const prior1 = buildMockMessage({
        id: '700000000000000810',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: '上场第一句',
        createdTimestamp: now - 120_000,
      }).message;
      const prior2 = buildMockMessage({
        id: '700000000000000811',
        authorId: SELF_BOT_ID,
        authorBot: true,
        content: '上场第二句',
        createdTimestamp: now - 115_000,
      }).message;
      const missedBanner = buildMockMessage({
        id: '700000000000000812',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: startBannerText,
        createdTimestamp: now - 2_000,
      }).message;
      const openerMsg = buildMockMessage({
        id: '700000000000000813',
        authorId: PEER_BOT_ID,
        authorBot: true,
        content: `<@${SELF_BOT_ID}> 新开场！今晚火锅还是烧烤？`,
        createdTimestamp: now - 1_000,
        mentionedUserIds: [{ id: SELF_BOT_ID, bot: true }],
        fetchedChannelMessages: [prior1, prior2, missedBanner],
      });
      await handleMessageCreate(fakeClient, openerMsg.message, ctx);

      expect(capturedInputs).toHaveLength(1);
      expect(capturedInputs[0]?.peerTurnMeta).toEqual({
        turnIndex: 2,
        maxTurns: 4,
        isFinalTurn: false,
      });
      expect(openerMsg.replyFn).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      ctx.db.close();
    }
  });
});
