import {
  ComponentType,
  MessageFlags,
  PermissionFlagsBits,
  type APIActionRowComponent,
  type APIEmbed,
  type APIMessageActionRowComponent,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type UserSelectMenuInteraction,
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiCommand } from '../../src/commands/ai/ai.js';
import {
  DEFAULT_AI_PEER_CHAT_CONFIG,
  resolveEffectivePeerChatConfig,
} from '../../src/config/defaults.js';
import type { AiPeerChatEnvConfig } from '../../src/config/env.js';
import type { AppContext } from '../../src/core/context.js';
import { buildAiPeerParamsModal } from '../../src/interactions/aiMenu/aiModals.js';
import { routeInteraction } from '../../src/interactions/router.js';
import {
  AiPeerChatCoordinator,
  isPeerStartNoticeContent,
  parsePeerStartNoticeMaxTurns,
  PEER_STOP_NOTICE_TEXT,
} from '../../src/services/ai/aiPeerChatCoordinator.js';
import type {
  GenerateAiReplyInput,
  GenerateAiReplyResult,
} from '../../src/services/ai/aiTypes.js';
import { buildMenuMessage } from '../../src/ui/menuBuilder.js';
import type { MenuActor } from '../../src/ui/menuShared.js';
import {
  createTestCtx,
  makeMockMember,
  makeMockUser,
  makePerms,
} from '../helpers/testContext.js';

const GUILD_ID = '900000000000000001';
const CHANNEL_ID = '910000000000000001';
const OTHER_CHANNEL_ID = '910000000000000002';
const SELF_BOT_ID = '100000000000000001';
const PEER_BOT_A = '100000000000000002';
const PEER_BOT_B = '100000000000000003';
const HUMAN_USER_ID = '200000000000000001';
const HUMAN_USER_2_ID = '200000000000000002';
const ADMIN_USER_ID = '200000000000000099';

interface MockPayload {
  content?: string;
  allowedMentions?: { parse?: string[]; users?: string[] };
  embeds?: ReadonlyArray<{ toJSON(): APIEmbed }>;
  components?: ReadonlyArray<{
    toJSON(): APIActionRowComponent<APIMessageActionRowComponent>;
  }>;
  flags?: number;
}

interface MockChannel {
  id: string;
  isSendable: () => boolean;
  send: ReturnType<typeof vi.fn<(payload: MockPayload) => Promise<{ id: string }>>>;
  permissionsFor?: (member: unknown) => { has: (perm: bigint) => boolean } | null;
}

function getEmbedDesc(payload: MockPayload | undefined): string {
  return payload?.embeds?.[0]?.toJSON().description ?? '';
}

function getEmbedTitle(payload: MockPayload | undefined): string {
  return payload?.embeds?.[0]?.toJSON().title ?? '';
}

function createPeerTestCtx(opts?: {
  envDefaults?: AiPeerChatEnvConfig;
  nowFn?: () => number;
  withLlm?: boolean;
}): {
  ctx: AppContext;
  coordinator: AiPeerChatCoordinator;
} {
  const ctx = createTestCtx(
    opts?.withLlm
      ? {
          llmFetchFn: async () =>
            new Response(
              'data: {"choices":[{"delta":{"content":"嗨！今天聊点啥？"},"finish_reason":null}]}\n\n' +
                'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
                'data: [DONE]\n\n',
              { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            ),
        }
      : undefined,
  );
  const coordinator = new AiPeerChatCoordinator({
    ...(opts?.envDefaults ? { envDefaults: opts.envDefaults } : {}),
    ...(opts?.nowFn ? { nowFn: opts.nowFn } : {}),
  });
  ctx.services.peerChatCoordinator = coordinator;
  if (opts?.envDefaults) {
    ctx.peerChatEnvDefaults = opts.envDefaults;
  }
  return { ctx, coordinator };
}

function makePeerCmdInteraction(opts: {
  sub: 'start' | 'stop' | 'status';
  userId?: string;
  isAdmin?: boolean;
  channelId?: string;
  strings?: Record<string, string>;
  integers?: Record<string, number>;
  channel?: MockChannel | null;
  cachedGuildMembers?: Map<string, { id: string; displayName: string; user: { id: string; username: string; displayName: string; bot: boolean } }>;
  withGuildMembersFetch?: boolean;
  selfBotId?: string;
}) {
  const userId = opts.userId ?? HUMAN_USER_ID;
  const channelId = opts.channelId ?? CHANNEL_ID;
  const reply = vi.fn(async (_payload: MockPayload) => undefined);
  const deferReply = vi.fn(async (_payload?: { flags?: number }) => undefined);
  const editReply = vi.fn(async (_payload: MockPayload) => undefined);
  const defaultChannel: MockChannel = {
    id: channelId,
    isSendable: () => true,
    send: vi.fn(async () => ({ id: 'sent-msg-1' })),
  };
  const channel = opts.channel === undefined ? defaultChannel : opts.channel;

  const guildMembers =
    opts.cachedGuildMembers !== undefined
      ? {
          cache: opts.cachedGuildMembers,
          ...(opts.withGuildMembersFetch
            ? {
                fetch: vi.fn(async (id: string) => opts.cachedGuildMembers?.get(id) ?? null),
              }
            : {}),
        }
      : undefined;

  const mock = {
    id: 'int-peer-1',
    commandName: 'ai',
    guildId: GUILD_ID,
    guild: {
      id: GUILD_ID,
      name: '测试服务器',
      ...(guildMembers ? { members: guildMembers } : {}),
      channels: { cache: channel ? new Map([[channelId, channel]]) : new Map() },
    },
    client: {
      user: { id: opts.selfBotId ?? SELF_BOT_ID },
      channels: { cache: channel ? new Map([[channelId, channel]]) : new Map() },
    },
    channelId,
    channel,
    user: makeMockUser({ id: userId, displayName: `Nick-${userId}` }),
    member: makeMockMember(userId, {
      displayName: `Nick-${userId}`,
      isAdmin: opts.isAdmin ?? false,
    }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    options: {
      getSubcommandGroup: () => 'peer',
      getSubcommand: () => opts.sub,
      getString: (name: string, required?: boolean) => {
        const val = opts.strings?.[name] ?? null;
        if (required && val === null) throw new Error(`Missing string option: ${name}`);
        return val;
      },
      getInteger: (name: string, required?: boolean) => {
        const val = opts.integers?.[name] ?? null;
        if (required && val === null) throw new Error(`Missing integer option: ${name}`);
        return val;
      },
    },
    reply,
    deferReply,
    editReply,
  };

  return {
    interaction: mock as unknown as ChatInputCommandInteraction & Interaction,
    reply,
    deferReply,
    editReply,
    channel,
  };
}

function makeRouteButton(opts: {
  customId: string;
  userId?: string;
  isAdmin?: boolean;
  selfBotId?: string;
}) {
  const userId = opts.userId ?? (opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID);
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);
  const showModal = vi.fn(
    async (_modal: { toJSON(): { custom_id: string; title: string; components: unknown[] } }) =>
      undefined,
  );

  const mock = {
    customId: opts.customId,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    guild: { id: GUILD_ID, name: '测试服务器', channels: { cache: new Map() } },
    client: { user: { id: opts.selfBotId ?? SELF_BOT_ID } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin ?? false }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isChatInputCommand: () => false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update,
    reply,
    showModal,
  };

  return {
    interaction: mock as unknown as ButtonInteraction & Interaction,
    update,
    reply,
    showModal,
  };
}

function makeMultiUserSelect(opts: {
  customId: string;
  values: string[];
  users: Array<{ id: string; bot: boolean; username?: string; displayName?: string }>;
  userId?: string;
  isAdmin?: boolean;
  selfBotId?: string;
}) {
  const userId = opts.userId ?? (opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID);
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);
  const usersMap = new Map(
    opts.users.map((u) => [
      u.id,
      makeMockUser({
        id: u.id,
        bot: u.bot,
        username: u.username ?? `u_${u.id}`,
        displayName: u.displayName ?? `User_${u.id}`,
      }),
    ]),
  );
  const usersCollection = Object.assign(usersMap, {
    first: () => usersMap.values().next().value,
  });

  const mock = {
    customId: opts.customId,
    values: opts.values,
    users: usersCollection,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    guild: { id: GUILD_ID, name: '测试服务器' },
    client: { user: { id: opts.selfBotId ?? SELF_BOT_ID } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin ?? false }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => true,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update,
    reply,
  };

  return {
    interaction: mock as unknown as UserSelectMenuInteraction & Interaction,
    update,
    reply,
  };
}

function makeChannelSelect(opts: {
  customId: string;
  values: string[];
  userId?: string;
  isAdmin?: boolean;
  selfBotId?: string;
}) {
  const userId = opts.userId ?? (opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID);
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);

  const mock = {
    customId: opts.customId,
    values: opts.values,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    guild: { id: GUILD_ID, name: '测试服务器' },
    client: { user: { id: opts.selfBotId ?? SELF_BOT_ID } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin ?? false }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => true,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update,
    reply,
  };

  return {
    interaction: mock as unknown as ChannelSelectMenuInteraction & Interaction,
    update,
    reply,
  };
}

function makeModalSubmit(opts: {
  customId: string;
  fields: Record<string, string>;
  userId?: string;
  isAdmin?: boolean;
  selfBotId?: string;
}) {
  const userId = opts.userId ?? (opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID);
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);

  const mock = {
    customId: opts.customId,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    guild: { id: GUILD_ID, name: '测试服务器' },
    client: { user: { id: opts.selfBotId ?? SELF_BOT_ID } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin ?? false }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isFromMessage: () => true,
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isModalSubmit: () => true,
    isRepliable: () => true,
    fields: {
      getTextInputValue: (id: string) => opts.fields[id] ?? '',
    },
    update,
    reply,
  };

  return {
    interaction: mock as unknown as ModalSubmitInteraction & Interaction,
    update,
    reply,
  };
}

const ADMIN_ACTOR: MenuActor = {
  id: ADMIN_USER_ID,
  displayName: 'Admin',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
  isAdmin: true,
  isSuperAdmin: true,
};

describe('/ai peer slash commands and admin_ai:peer UI', () => {
  const openDbs: AppContext[] = [];

  afterEach(async () => {
    while (openDbs.length > 0) {
      const ctx = openDbs.pop()!;
      await ctx.services.ai.dispose();
      ctx.db.close();
    }
  });

  it('registers /ai peer (互聊) subcommand group with localized start, stop, status', () => {
    interface SlashNode {
      name: string;
      name_localizations?: Record<string, string>;
      options?: SlashNode[];
      required?: boolean;
      min_value?: number;
      max_value?: number;
    }
    const json = aiCommand.data.toJSON() as SlashNode;
    const peerGroup = json.options?.find((opt) => opt.name === 'peer');
    expect(peerGroup).toBeDefined();
    expect(peerGroup?.name_localizations?.['zh-CN']).toBe('互聊');

    const startSub = peerGroup?.options?.find((opt) => opt.name === 'start');
    expect(startSub?.name_localizations?.['zh-CN']).toBe('开始');
    const topicOpt = startSub?.options?.find((opt) => opt.name === 'topic');
    const turnsOpt = startSub?.options?.find((opt) => opt.name === 'turns');
    expect(topicOpt?.name_localizations?.['zh-CN']).toBe('话题');
    expect(topicOpt?.required).toBe(true);
    expect(turnsOpt?.name_localizations?.['zh-CN']).toBe('轮数');
    expect(turnsOpt?.min_value).toBe(2);
    expect(turnsOpt?.max_value).toBe(12);

    const stopSub = peerGroup?.options?.find((opt) => opt.name === 'stop');
    expect(stopSub?.name_localizations?.['zh-CN']).toBe('停止');

    const statusSub = peerGroup?.options?.find((opt) => opt.name === 'status');
    expect(statusSub?.name_localizations?.['zh-CN']).toBe('状态');
  });

  it('allows non-admin members to run /ai peer status and reports .env defaults + channel snapshot', async () => {
    let now = 1_700_000_000_000;
    const { ctx, coordinator } = createPeerTestCtx({
      envDefaults: {
        enabled: true,
        peerBotIds: [PEER_BOT_A],
        maxConsecutiveTurns: 8,
      },
      nowFn: () => now,
    });
    openDbs.push(ctx);

    coordinator.setChannelTurnOverride(CHANNEL_ID, 10, HUMAN_USER_ID, 60);
    now += 15_000;

    const statusCmd = makePeerCmdInteraction({
      sub: 'status',
      userId: HUMAN_USER_ID,
      isAdmin: false,
    });
    await aiCommand.execute(statusCmd.interaction, ctx);

    expect(statusCmd.reply).toHaveBeenCalledTimes(1);
    const payload = statusCmd.reply.mock.calls[0]?.[0];
    expect(payload?.flags).toBe(MessageFlags.Ephemeral);
    const desc = getEmbedDesc(payload);
    expect(desc).toContain('.env');
    expect(desc).toContain(`<@${PEER_BOT_A}>`);
    expect(desc).toContain('8');
    expect(desc).toContain('10');
    expect(desc).toContain('45');
    expect(desc).toContain('允许');
  });

  it('runs /ai peer start with visibility check, mention guarantee, turn clamp, cooldown, and rollback on failure', async () => {
    let now = 1_700_000_000_000;
    const { ctx, coordinator } = createPeerTestCtx({
      nowFn: () => now,
      withLlm: true,
    });
    openDbs.push(ctx);

    const baseCfg = ctx.repos.guildConfig.getOrCreate(GUILD_ID);
    ctx.repos.guildConfig.updateAi(GUILD_ID, {
      ...baseCfg.ai,
      peerChat: {
        ...DEFAULT_AI_PEER_CHAT_CONFIG,
        enabled: true,
        peerBotIds: [PEER_BOT_A, PEER_BOT_B],
        maxConsecutiveTurns: 4,
        startCooldownSec: 60,
        configured: true,
      },
    });

    // Case 1: Only PEER_BOT_A in cache and invisible -> PEER_BOT_B is visible -> picks PEER_BOT_B
    const cachedMembers = new Map([
      [
        PEER_BOT_A,
        {
          id: PEER_BOT_A,
          displayName: '隐身同伴A',
          user: { id: PEER_BOT_A, username: 'peer_a', displayName: '隐身同伴A', bot: true },
        },
      ],
      [
        PEER_BOT_B,
        {
          id: PEER_BOT_B,
          displayName: '可见同伴B',
          user: { id: PEER_BOT_B, username: 'peer_b', displayName: '可见同伴B', bot: true },
        },
      ],
    ]);

    const channelWithPerms: MockChannel = {
      id: CHANNEL_ID,
      isSendable: () => true,
      send: vi.fn(async () => ({ id: 'opener-msg-1' })),
      permissionsFor: (member: unknown) => {
        const m = member as { id?: string };
        if (m.id === PEER_BOT_A) return makePerms([]);
        return makePerms([PermissionFlagsBits.ViewChannel]);
      },
    };

    const capturedInputs: GenerateAiReplyInput[] = [];
    const capturedBotIds: Array<string | undefined> = [];
    const genSpy = vi
      .spyOn(ctx.services.ai, 'generateReply')
      .mockImplementation(
        async (input: GenerateAiReplyInput, botId?: string): Promise<GenerateAiReplyResult> => {
          capturedInputs.push(input);
          capturedBotIds.push(botId);
          return {
            ok: true,
            replyText: '哎呀今天聊点轻松的吧！', // Intentionally omits <@PEER_BOT_B> to verify auto-prepend!
            spokenReplySourceText: '哎呀今天聊点轻松的吧！',
            chunks: ['哎呀今天聊点轻松的吧！'],
            allowedMentionUserIds: [],
            storedMemoryCount: 0,
            model: 'demo-llm',
            attempts: 1,
            usage: {
              promptTokens: 10,
              completionTokens: 10,
              totalTokens: 20,
              estimated: false,
              costUsd: 0,
              latencyMs: 50,
            },
          };
        },
      );

    // Request turns=12 while maxConsecutiveTurns=4 -> clamped to Math.min(12, Math.max(4*2, 10)) = 10
    const startCmd = makePeerCmdInteraction({
      sub: 'start',
      userId: HUMAN_USER_ID,
      isAdmin: false,
      strings: { topic: '宵夜吃烧烤还是火锅' },
      integers: { turns: 12 },
      channel: channelWithPerms,
      cachedGuildMembers: cachedMembers,
    });
    await aiCommand.execute(startCmd.interaction, ctx);

    expect(startCmd.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(genSpy).toHaveBeenCalledTimes(1);
    expect(capturedBotIds[0]).toBe(SELF_BOT_ID);
    expect(capturedInputs[0]?.isPeerTopicOpener).toBe(true);
    expect(capturedInputs[0]?.peerChatEnabledInChannel).toBe(true);
    expect(capturedInputs[0]?.trustedPeerBotIds).toEqual([PEER_BOT_A, PEER_BOT_B]);
    expect(capturedInputs[0]?.peerTurnMeta).toEqual({
      turnIndex: 1,
      maxTurns: 10,
      isFinalTurn: false,
      topicHint: '宵夜吃烧烤还是火锅',
    });
    expect(capturedInputs[0]?.peerChatParticipants?.some((p) => p.id === PEER_BOT_B)).toBe(true);

    // Outgoing channel messages: Call 0 is public 🎬 start banner (allowedMentions: parse=[]),
    // Call 1 is opener containing <@PEER_BOT_B> and PEER_BOT_B in allowedMentions.users
    expect(channelWithPerms.send).toHaveBeenCalledTimes(2);
    const bannerPayload = channelWithPerms.send.mock.calls[0]?.[0];
    expect(isPeerStartNoticeContent(bannerPayload?.content ?? '')).toBe(true);
    expect(parsePeerStartNoticeMaxTurns(bannerPayload?.content ?? '')).toBe(10);
    expect(bannerPayload?.allowedMentions).toEqual({ parse: [] });
    const sentPayload = channelWithPerms.send.mock.calls[1]?.[0];
    expect(sentPayload?.content).toContain(`<@${PEER_BOT_B}>`);
    expect(sentPayload?.allowedMentions?.users).toContain(PEER_BOT_B);

    // Ephemeral confirmation
    expect(startCmd.editReply).toHaveBeenCalledTimes(1);
    const confirmDesc = getEmbedDesc(startCmd.editReply.mock.calls[0]?.[0]);
    expect(confirmDesc).toContain('10');
    expect(confirmDesc).toContain('/ai 互聊 停止');

    // Coordinator recorded override & starter
    expect(coordinator.getEffectiveMaxTurns(CHANNEL_ID, 4)).toBe(10);
    expect(coordinator.getChannelStarterUserId(CHANNEL_ID)).toBe(HUMAN_USER_ID);

    // Case 2: Second /ai peer start within 60s cooldown is rejected ephemerally
    now += 20_000;
    const cooldownCmd = makePeerCmdInteraction({
      sub: 'start',
      userId: HUMAN_USER_2_ID,
      isAdmin: true,
      strings: { topic: '另一个话题' },
      channel: channelWithPerms,
      cachedGuildMembers: cachedMembers,
    });
    await aiCommand.execute(cooldownCmd.interaction, ctx);
    expect(cooldownCmd.deferReply).not.toHaveBeenCalled();
    expect(cooldownCmd.reply).toHaveBeenCalledTimes(1);
    expect(getEmbedDesc(cooldownCmd.reply.mock.calls[0]?.[0])).toContain('40');

    // Case 3: After cooldown expires, generateReply failure clears turn override & sends nothing to channel
    now += 45_000;
    genSpy.mockResolvedValueOnce({
      ok: false,
      errorCode: 'network',
      errorMessage: '上游连接超时',
    });
    const failCmd = makePeerCmdInteraction({
      sub: 'start',
      userId: HUMAN_USER_2_ID,
      strings: { topic: '失败回滚测试' },
      integers: { turns: 8 },
      channel: channelWithPerms,
      cachedGuildMembers: cachedMembers,
    });
    await aiCommand.execute(failCmd.interaction, ctx);
    expect(channelWithPerms.send).toHaveBeenCalledTimes(2); // unchanged — neither banner nor opener sent on failure!
    expect(getEmbedDesc(failCmd.editReply.mock.calls[0]?.[0])).toContain('上游连接超时');
    expect(coordinator.getEffectiveMaxTurns(CHANNEL_ID, 4)).toBe(4); // override cleared!

    // Case 4: Reject when all cached trusted peers lack ViewChannel
    now += 70_000;
    const blindChannel: MockChannel = {
      id: OTHER_CHANNEL_ID,
      isSendable: () => true,
      send: vi.fn(async () => ({ id: 'never' })),
      permissionsFor: () => makePerms([]),
    };
    const invisibleCmd = makePeerCmdInteraction({
      sub: 'start',
      channelId: OTHER_CHANNEL_ID,
      strings: { topic: '无人可见' },
      channel: blindChannel,
      cachedGuildMembers: cachedMembers,
    });
    await aiCommand.execute(invisibleCmd.interaction, ctx);
    expect(invisibleCmd.deferReply).not.toHaveBeenCalled();
    expect(getEmbedDesc(invisibleCmd.reply.mock.calls[0]?.[0])).toContain('可见');

    // Case 5: Fallback cleanly when guild.members cache is unavailable, omit turns -> default maxConsecutiveTurns,
    // and do NOT duplicate <@PEER_BOT_A> when model reply already mentions the peer
    const noCacheChannel: MockChannel = {
      id: OTHER_CHANNEL_ID,
      isSendable: () => true,
      send: vi.fn(async () => ({ id: 'opener-msg-2' })),
    };
    genSpy.mockResolvedValueOnce({
      ok: true,
      replyText: `<@${PEER_BOT_A}> 你好呀，听说你喜欢喝奶茶？`,
      spokenReplySourceText: `<@${PEER_BOT_A}> 你好呀，听说你喜欢喝奶茶？`,
      chunks: [`<@${PEER_BOT_A}> 你好呀，听说你喜欢喝奶茶？`],
      allowedMentionUserIds: [PEER_BOT_A],
      storedMemoryCount: 0,
      model: 'demo-llm',
      attempts: 1,
      usage: {
        promptTokens: 10,
        completionTokens: 10,
        totalTokens: 20,
        estimated: false,
        costUsd: 0,
        latencyMs: 30,
      },
    });
    const fallbackCmd = makePeerCmdInteraction({
      sub: 'start',
      channelId: OTHER_CHANNEL_ID,
      strings: { topic: '奶茶口味之争' },
      channel: noCacheChannel,
    });
    await aiCommand.execute(fallbackCmd.interaction, ctx);
    expect(noCacheChannel.send).toHaveBeenCalledTimes(2);
    expect(isPeerStartNoticeContent(noCacheChannel.send.mock.calls[0]?.[0]?.content ?? '')).toBe(
      true,
    );
    expect(parsePeerStartNoticeMaxTurns(noCacheChannel.send.mock.calls[0]?.[0]?.content ?? '')).toBe(
      4,
    );
    const sentFallbackText = noCacheChannel.send.mock.calls[1]?.[0]?.content ?? '';
    expect(sentFallbackText.match(new RegExp(`<@${PEER_BOT_A}>`, 'g'))).toHaveLength(1);
    expect(coordinator.getEffectiveMaxTurns(OTHER_CHANNEL_ID, 4)).toBe(4);
  });

  it('rejects /ai peer start when AI is unconfigured, peer chat disabled, channel blocked, or whitelist empty', async () => {
    const { ctx } = createPeerTestCtx({ withLlm: false });
    openDbs.push(ctx);

    // 1. AI not configured
    const unconfiguredCmd = makePeerCmdInteraction({
      sub: 'start',
      strings: { topic: '未配置网关' },
    });
    await aiCommand.execute(unconfiguredCmd.interaction, ctx);
    expect(getEmbedDesc(unconfiguredCmd.reply.mock.calls[0]?.[0])).toContain('网关');

    // 2. Peer chat disabled
    const { ctx: llmCtx } = createPeerTestCtx({ withLlm: true });
    openDbs.push(llmCtx);
    const disabledCmd = makePeerCmdInteraction({
      sub: 'start',
      strings: { topic: '未开启互聊' },
    });
    await aiCommand.execute(disabledCmd.interaction, llmCtx);
    expect(getEmbedDesc(disabledCmd.reply.mock.calls[0]?.[0])).toContain('未开启');

    // 3. Enabled but channel ignored
    const cfg = llmCtx.repos.guildConfig.getOrCreate(GUILD_ID);
    llmCtx.repos.guildConfig.updateAi(GUILD_ID, {
      ...cfg.ai,
      peerChat: {
        ...DEFAULT_AI_PEER_CHAT_CONFIG,
        enabled: true,
        peerBotIds: [PEER_BOT_A],
        ignoredChannelIds: [CHANNEL_ID],
        configured: true,
      },
    });
    const ignoredChCmd = makePeerCmdInteraction({
      sub: 'start',
      strings: { topic: '被屏蔽频道' },
    });
    await aiCommand.execute(ignoredChCmd.interaction, llmCtx);
    expect(getEmbedDesc(ignoredChCmd.reply.mock.calls[0]?.[0])).toContain('未开放');

    // 4. Enabled and channel allowed, but peerBotIds empty
    llmCtx.repos.guildConfig.updateAi(GUILD_ID, {
      ...cfg.ai,
      peerChat: {
        ...DEFAULT_AI_PEER_CHAT_CONFIG,
        enabled: true,
        peerBotIds: [],
        configured: true,
      },
    });
    const emptyPeersCmd = makePeerCmdInteraction({
      sub: 'start',
      strings: { topic: '空白名单' },
    });
    await aiCommand.execute(emptyPeersCmd.interaction, llmCtx);
    expect(getEmbedDesc(emptyPeersCmd.reply.mock.calls[0]?.[0])).toContain('白名单');
  });

  it('enforces starter-or-admin permission on /ai peer stop and broadcasts stop notice', async () => {
    const { ctx, coordinator } = createPeerTestCtx();
    openDbs.push(ctx);

    coordinator.setChannelTurnOverride(CHANNEL_ID, 8, HUMAN_USER_ID, 60);

    // Unrelated non-admin rejected
    const outsiderStop = makePeerCmdInteraction({
      sub: 'stop',
      userId: HUMAN_USER_2_ID,
      isAdmin: false,
    });
    await aiCommand.execute(outsiderStop.interaction, ctx);
    expect(getEmbedTitle(outsiderStop.reply.mock.calls[0]?.[0])).toContain('权限不足');
    expect(outsiderStop.channel?.send).not.toHaveBeenCalled();
    expect(coordinator.getChannelStarterUserId(CHANNEL_ID)).toBe(HUMAN_USER_ID);

    // Starter (non-admin) allowed
    const starterStop = makePeerCmdInteraction({
      sub: 'stop',
      userId: HUMAN_USER_ID,
      isAdmin: false,
    });
    await aiCommand.execute(starterStop.interaction, ctx);
    expect(starterStop.channel?.send).toHaveBeenCalledWith({
      content: PEER_STOP_NOTICE_TEXT,
      allowedMentions: { parse: [] },
    });
    expect(starterStop.reply).toHaveBeenCalledTimes(1);
    expect(starterStop.reply.mock.calls[0]?.[0]?.flags).toBe(MessageFlags.Ephemeral);
    expect(coordinator.getChannelStarterUserId(CHANNEL_ID)).toBeNull();
    expect(coordinator.getEffectiveMaxTurns(CHANNEL_ID, 6)).toBe(6);

    // Admin (non-starter) allowed
    coordinator.setChannelTurnOverride(CHANNEL_ID, 9, HUMAN_USER_ID, 60);
    const adminStop = makePeerCmdInteraction({
      sub: 'stop',
      userId: ADMIN_USER_ID,
      isAdmin: true,
    });
    await aiCommand.execute(adminStop.interaction, ctx);
    expect(adminStop.channel?.send).toHaveBeenCalledWith({
      content: PEER_STOP_NOTICE_TEXT,
      allowedMentions: { parse: [] },
    });
    expect(coordinator.getChannelStarterUserId(CHANNEL_ID)).toBeNull();
  });

  it('renders admin_ai basic summary, 5-row channels tab with peer nav, and 5-row peer tab', () => {
    const { ctx } = createPeerTestCtx({
      envDefaults: {
        enabled: true,
        peerBotIds: [PEER_BOT_A],
        maxConsecutiveTurns: 6,
      },
    });
    openDbs.push(ctx);

    // basic tab: 5 rows untouched + 1 concise peer-chat summary line
    const basicView = buildMenuMessage(ctx, GUILD_ID, ADMIN_ACTOR, { page: 'admin_ai', tab: 'basic' });
    expect(basicView.components).toHaveLength(5);
    expect(basicView.embeds[0]?.toJSON().description).toContain('同伴互聊');

    // channels tab: exact 5 rows, Row 4 = 2 whitelist buttons, Row 5 = 4 nav buttons incl. menu:nav:admin_ai:peer
    const channelsView = buildMenuMessage(ctx, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'channels',
    });
    expect(channelsView.components).toHaveLength(5);
    const chRow4Ids = channelsView.components[3]!.toJSON().components.map((c) =>
      'custom_id' in c ? c.custom_id : '',
    );
    const chRow5Ids = channelsView.components[4]!.toJSON().components.map((c) =>
      'custom_id' in c ? c.custom_id : '',
    );
    expect(chRow4Ids).toEqual(['menu:admin:ai_toggle_allowed_here', 'menu:admin:ai_clear_allowed']);
    expect(chRow5Ids).toEqual([
      'menu:nav:admin_ai:peer',
      'menu:nav:admin_ai:search',
      'menu:nav:admin_ai:basic',
      'menu:nav:admin',
      'menu:nav:home',
    ]);

    // peer tab: exact 5 rows with expected selects & buttons
    const peerView = buildMenuMessage(ctx, GUILD_ID, ADMIN_ACTOR, { page: 'admin_ai', tab: 'peer' });
    expect(peerView.components).toHaveLength(5);
    const row1Comp = peerView.components[0]!.toJSON().components[0]!;
    const row2Comp = peerView.components[1]!.toJSON().components[0]!;
    const row3Comp = peerView.components[2]!.toJSON().components[0]!;
    expect(row1Comp.type).toBe(ComponentType.UserSelect);
    expect('custom_id' in row1Comp ? row1Comp.custom_id : '').toBe('menu:user:admin_ai_peer_bots');
    if (row1Comp.type === ComponentType.UserSelect) {
      expect(row1Comp.default_values?.map((v) => v.id)).toEqual([PEER_BOT_A]);
    }
    expect(row2Comp.type).toBe(ComponentType.ChannelSelect);
    expect('custom_id' in row2Comp ? row2Comp.custom_id : '').toBe('menu:chan:admin_ai_peer_allowed');
    expect(row3Comp.type).toBe(ComponentType.ChannelSelect);
    expect('custom_id' in row3Comp ? row3Comp.custom_id : '').toBe('menu:chan:admin_ai_peer_ignore');

    const peerRow4Ids = peerView.components[3]!.toJSON().components.map((c) =>
      'custom_id' in c ? c.custom_id : '',
    );
    const peerRow5Ids = peerView.components[4]!.toJSON().components.map((c) =>
      'custom_id' in c ? c.custom_id : '',
    );
    expect(peerRow4Ids).toEqual([
      'menu:admin:ai_peer_toggle',
      'menu:modal:admin_ai_peer_params',
      'menu:admin:ai_peer_toggle_selfie',
      'menu:admin:ai_peer_clear_bots',
    ]);
    expect(peerRow5Ids).toEqual([
      'menu:nav:admin_ai:channels',
      'menu:nav:admin_ai:basic',
      'menu:nav:admin',
      'menu:nav:home',
    ]);

    // When peerBotIds is empty, default_values MUST be omitted on UserSelectMenu
    const emptyCtxRes = createPeerTestCtx();
    openDbs.push(emptyCtxRes.ctx);
    const emptyPeerView = buildMenuMessage(emptyCtxRes.ctx, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'peer',
    });
    const emptyRow1 = emptyPeerView.components[0]!.toJSON().components[0]!;
    if (emptyRow1.type === ComponentType.UserSelect) {
      expect(emptyRow1.default_values).toBeUndefined();
    }
  });

  it('routes all admin_ai:peer interactions via routeInteraction, preserves .env seeds on mutation, and handles empty UserSelect clear', async () => {
    const envDefaults: AiPeerChatEnvConfig = {
      enabled: true,
      peerBotIds: [PEER_BOT_A],
      maxConsecutiveTurns: 8,
    };
    const { ctx } = createPeerTestCtx({ envDefaults });
    openDbs.push(ctx);

    // 1. Non-admin cannot navigate to admin_ai:peer or toggle
    const deniedNav = makeRouteButton({ customId: 'menu:nav:admin_ai:peer', isAdmin: false });
    await routeInteraction(deniedNav.interaction, ctx);
    expect(deniedNav.update).toHaveBeenCalledTimes(1);
    expect(getEmbedDesc(deniedNav.update.mock.calls[0]?.[0])).toContain('权限不足');

    // 2. Admin navigates to admin_ai:peer
    const adminNav = makeRouteButton({ customId: 'menu:nav:admin_ai:peer', isAdmin: true });
    await routeInteraction(adminNav.interaction, ctx);
    expect(adminNav.update).toHaveBeenCalledTimes(1);
    expect(getEmbedTitle(adminNav.update.mock.calls[0]?.[0])).toContain('同伴互聊');

    // 3. Toggling allowPeerSelfie preserves .env-seeded enabled=true, peerBotIds=[PEER_BOT_A], maxConsecutiveTurns=8 AND writes configured: true
    const toggleSelfieBtn = makeRouteButton({
      customId: 'menu:admin:ai_peer_toggle_selfie',
      isAdmin: true,
    });
    await routeInteraction(toggleSelfieBtn.interaction, ctx);
    const afterSelfie = ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat;
    expect(afterSelfie.configured).toBe(true);
    expect(afterSelfie.enabled).toBe(true);
    expect(afterSelfie.peerBotIds).toEqual([PEER_BOT_A]);
    expect(afterSelfie.maxConsecutiveTurns).toBe(8);
    expect(afterSelfie.allowPeerSelfie).toBe(false);

    // 4. Toggling main switch OFF overrides .env enabled=true
    const toggleMainBtn = makeRouteButton({
      customId: 'menu:admin:ai_peer_toggle',
      isAdmin: true,
    });
    await routeInteraction(toggleMainBtn.interaction, ctx);
    const effectiveAfterOff = resolveEffectivePeerChatConfig(
      ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai,
      envDefaults,
      SELF_BOT_ID,
    );
    expect(effectiveAfterOff.enabled).toBe(false);
    expect(effectiveAfterOff.peerBotIds).toEqual([PEER_BOT_A]);

    // 5. UserSelectMenu with mixed bots + human + self filters out human & self with feedback
    const mixedUserSelect = makeMultiUserSelect({
      customId: 'menu:user:admin_ai_peer_bots',
      values: [PEER_BOT_B, HUMAN_USER_ID, SELF_BOT_ID],
      users: [
        { id: PEER_BOT_B, bot: true, displayName: '同伴B' },
        { id: HUMAN_USER_ID, bot: false, displayName: '普通人类' },
        { id: SELF_BOT_ID, bot: true, displayName: '自己' },
      ],
      isAdmin: true,
    });
    await routeInteraction(mixedUserSelect.interaction, ctx);
    expect(mixedUserSelect.reply).not.toHaveBeenCalled(); // NOT UnhandledInteraction
    expect(mixedUserSelect.update).toHaveBeenCalledTimes(1);
    const mixedDesc = getEmbedDesc(mixedUserSelect.update.mock.calls[0]?.[0]);
    expect(mixedDesc).toContain(`<@${PEER_BOT_B}>`);
    expect(mixedDesc).toContain('过滤');
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.peerBotIds).toEqual([PEER_BOT_B]);

    // 5b. UserSelectMenu with ONLY invalid picks (human + self) rejects without wiping existing peerBotIds
    const onlyInvalidSelect = makeMultiUserSelect({
      customId: 'menu:user:admin_ai_peer_bots',
      values: [HUMAN_USER_ID, SELF_BOT_ID],
      users: [
        { id: HUMAN_USER_ID, bot: false, displayName: '普通人类' },
        { id: SELF_BOT_ID, bot: true, displayName: '自己' },
      ],
      isAdmin: true,
    });
    await routeInteraction(onlyInvalidSelect.interaction, ctx);
    expect(onlyInvalidSelect.reply).not.toHaveBeenCalled();
    expect(getEmbedDesc(onlyInvalidSelect.update.mock.calls[0]?.[0])).toContain('非 Bot');
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.peerBotIds).toEqual([PEER_BOT_B]);

    // 5c. Non-admin rejected on UserSelect, ChannelSelect, toggle button, and modal submit
    const nonAdminUserSelect = makeMultiUserSelect({
      customId: 'menu:user:admin_ai_peer_bots',
      values: [],
      users: [],
      isAdmin: false,
    });
    await routeInteraction(nonAdminUserSelect.interaction, ctx);
    expect(getEmbedDesc(nonAdminUserSelect.update.mock.calls[0]?.[0])).toContain('权限不足');
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.peerBotIds).toEqual([PEER_BOT_B]);

    const nonAdminChanSelect = makeChannelSelect({
      customId: 'menu:chan:admin_ai_peer_allowed',
      values: [CHANNEL_ID],
      isAdmin: false,
    });
    await routeInteraction(nonAdminChanSelect.interaction, ctx);
    expect(getEmbedDesc(nonAdminChanSelect.update.mock.calls[0]?.[0])).toContain('权限不足');

    const nonAdminModalSubmit = makeModalSubmit({
      customId: 'menu:modal_sub:admin_ai_peer_params',
      isAdmin: false,
      fields: {
        maxConsecutiveTurns: '12',
        minReplyDelayMs: '1000',
        maxReplyDelayMs: '2000',
        dualMentionWaitTimeoutMs: '10000',
        startCooldownSec: '30',
      },
    });
    await routeInteraction(nonAdminModalSubmit.interaction, ctx);
    expect(getEmbedDesc(nonAdminModalSubmit.update.mock.calls[0]?.[0])).toContain('权限不足');

    // 6. UserSelectMenu empty clear (values: []) MUST be handled before targetId early return!
    const clearUserSelect = makeMultiUserSelect({
      customId: 'menu:user:admin_ai_peer_bots',
      values: [],
      users: [],
      isAdmin: true,
    });
    await routeInteraction(clearUserSelect.interaction, ctx);
    expect(clearUserSelect.reply).not.toHaveBeenCalled(); // MUST NOT trigger UnhandledInteraction!
    expect(clearUserSelect.update).toHaveBeenCalledTimes(1);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.peerBotIds).toEqual([]);
    expect(
      resolveEffectivePeerChatConfig(
        ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai,
        envDefaults,
        SELF_BOT_ID,
      ).peerBotIds,
    ).toEqual([]);

    // 7. Channel selects: allowed & ignore
    const allowedChanSelect = makeChannelSelect({
      customId: 'menu:chan:admin_ai_peer_allowed',
      values: [CHANNEL_ID, OTHER_CHANNEL_ID],
      isAdmin: true,
    });
    await routeInteraction(allowedChanSelect.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.allowedChannelIds).toEqual([
      CHANNEL_ID,
      OTHER_CHANNEL_ID,
    ]);

    const ignoreChanSelect = makeChannelSelect({
      customId: 'menu:chan:admin_ai_peer_ignore',
      values: [OTHER_CHANNEL_ID],
      isAdmin: true,
    });
    await routeInteraction(ignoreChanSelect.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.ignoredChannelIds).toEqual([
      OTHER_CHANNEL_ID,
    ]);

    // 8. Clear bots button
    const setBotAgain = makeMultiUserSelect({
      customId: 'menu:user:admin_ai_peer_bots',
      values: [PEER_BOT_A],
      users: [{ id: PEER_BOT_A, bot: true }],
      isAdmin: true,
    });
    await routeInteraction(setBotAgain.interaction, ctx);
    const clearBtn = makeRouteButton({
      customId: 'menu:admin:ai_peer_clear_bots',
      isAdmin: true,
    });
    await routeInteraction(clearBtn.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.peerBotIds).toEqual([]);

    // 9. Params modal open + length guards + invalid min>max + valid submit
    const modalBuilt = buildAiPeerParamsModal(DEFAULT_AI_PEER_CHAT_CONFIG).toJSON();
    expect(modalBuilt.custom_id).toBe('menu:modal_sub:admin_ai_peer_params');
    expect(modalBuilt.title.length).toBeLessThanOrEqual(45);
    expect(modalBuilt.components).toHaveLength(5);
    for (const row of modalBuilt.components) {
      const input = 'components' in row ? row.components[0] : undefined;
      expect(input && 'label' in input && typeof input.label === 'string' ? input.label.length : 999).toBeLessThanOrEqual(45);
    }

    const openModalBtn = makeRouteButton({
      customId: 'menu:modal:admin_ai_peer_params',
      isAdmin: true,
    });
    await routeInteraction(openModalBtn.interaction, ctx);
    expect(openModalBtn.showModal).toHaveBeenCalledTimes(1);

    const invalidRangeModal = makeModalSubmit({
      customId: 'menu:modal_sub:admin_ai_peer_params',
      isAdmin: true,
      fields: {
        maxConsecutiveTurns: '10',
        minReplyDelayMs: '5000',
        maxReplyDelayMs: '3000', // invalid: min > max
        dualMentionWaitTimeoutMs: '12000',
        startCooldownSec: '45',
      },
    });
    await routeInteraction(invalidRangeModal.interaction, ctx);
    expect(getEmbedDesc(invalidRangeModal.update.mock.calls[0]?.[0])).toContain('最小延迟');
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.maxConsecutiveTurns).toBe(8);

    const outOfBoundsModal = makeModalSubmit({
      customId: 'menu:modal_sub:admin_ai_peer_params',
      isAdmin: true,
      fields: {
        maxConsecutiveTurns: '99', // max is 20
        minReplyDelayMs: '1000',
        maxReplyDelayMs: '2000',
        dualMentionWaitTimeoutMs: '1000', // min is 3000
        startCooldownSec: '45',
      },
    });
    await routeInteraction(outOfBoundsModal.interaction, ctx);
    expect(getEmbedDesc(outOfBoundsModal.update.mock.calls[0]?.[0])).toContain('参数格式或范围无效');
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat.maxConsecutiveTurns).toBe(8);

    const validModal = makeModalSubmit({
      customId: 'menu:modal_sub:admin_ai_peer_params',
      isAdmin: true,
      fields: {
        maxConsecutiveTurns: '10',
        minReplyDelayMs: '1500',
        maxReplyDelayMs: '3500',
        dualMentionWaitTimeoutMs: '12000',
        startCooldownSec: '45',
      },
    });
    await routeInteraction(validModal.interaction, ctx);
    const updatedPeer = ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat;
    expect(updatedPeer).toMatchObject({
      maxConsecutiveTurns: 10,
      minReplyDelayMs: 1500,
      maxReplyDelayMs: 3500,
      dualMentionWaitTimeoutMs: 12000,
      startCooldownSec: 45,
      configured: true,
    });

    // 10. ai_reset_config resets peerChat cleanly with fresh cloned arrays
    const resetBtn = makeRouteButton({
      customId: 'menu:admin:ai_reset_config',
      isAdmin: true,
    });
    await routeInteraction(resetBtn.interaction, ctx);
    const resetPeer = ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.peerChat;
    expect(resetPeer.enabled).toBe(false);
    expect(resetPeer.peerBotIds).toEqual([]);
    expect(resetPeer.allowedChannelIds).toEqual([]);
    expect(resetPeer.ignoredChannelIds).toEqual([]);
    expect(resetPeer.configured).toBeUndefined();
    expect(resetPeer.peerBotIds).not.toBe(DEFAULT_AI_PEER_CHAT_CONFIG.peerBotIds);
  });
});
