import {
  AttachmentBuilder,
  Events,
  PermissionFlagsBits,
  type Client,
  type GuildMember,
  type Message,
} from 'discord.js';
import {
  AI_PEER_CHAT_MAX_TURNS,
  AI_PEER_CHAT_MIN_TURNS,
  isPeerChatAllowedInChannel,
  resolveEffectivePeerChatConfig,
  type GuildConfig,
} from '../config/defaults.js';
import { resolveGameChatChannelId, sendToChannel } from '../interactions/menuHelpers.js';
import type { AiUserProfile } from '../services/aiProfiles.js';
import { resolveDiscordRoleMentions, resolveDiscordUserMentions } from '../services/aiRegex.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import { isBotSystemNoticeContent } from '../services/ai/aiHistoryAndVision.js';
import {
  AiPeerChatCoordinator,
  computePeerTurnMeta,
  countConsecutivePeerTurns,
  DUAL_MENTION_POST_WAKE_DELAY_MS,
  findLatestPeerStartNoticeMaxTurns,
  isPeerStartNoticeContent,
  isPeerStopNoticeContent,
  parsePeerStartNoticeMaxTurns,
  rankDualMentionBots,
  type PeerTurnAbortHandle,
} from '../services/ai/aiPeerChatCoordinator.js';
import type { AiPeerTurnMeta, MentionParticipant } from '../services/ai/aiTypes.js';
import type { WebSearchSourceRef } from '../services/ai/search/searchTypes.js';
import { formatSearchSourcesFootnote } from '../services/ai/search/webSearchService.js';
import {
  inferAttachmentImageMime,
  stripBotMention,
  type AttachmentSource,
  type ContextMentionedUser,
  type DiscordAttachmentLike,
  type RawContextMessage,
} from '../services/aiService.js';
import type { AppContext } from '../core/context.js';
import { buildWorldBossCard, buildWorldChestCard } from '../ui/worldEventMenuBuilder.js';
import { getChatEmojiIntent, handleChatEmojiMessage } from './chatEmojiHandler.js';
import { handleChatMusicMessage } from './chatMusicHandler.js';
import { handleChatVoiceMessage, hasChatVoiceIntent } from './chatVoiceHandler.js';
import { sendLevelUpNotice, syncLevelRewardRoles } from './timers/levelUpNotifier.js';

const AI_USER_COOLDOWN_MS = 5_000;
export const AI_CHANNEL_MAX_PENDING = 4;
const AI_QUEUE_TASK_TTL_MS = 300_000;
const AI_MAX_REPLY_CHAIN_DEPTH = 6;
const AI_MAX_USER_INPUT_CHARS = 4_000;
const DISCORD_MAX_MESSAGE_CHARS = 2_000;

function buildBoundedSearchSourcesFootnote(
  sources: ReadonlyArray<WebSearchSourceRef>,
  maxLen: number,
): string {
  if (sources.length === 0 || maxLen <= 0) return '';
  const fittingSources = sources.filter((source) => {
    const single = formatSearchSourcesFootnote([source], 1);
    return single.length > 0 && single.length <= maxLen;
  });
  if (fittingSources.length === 0) return '';
  for (let limit = 3; limit >= 1; limit -= 1) {
    const candidate = formatSearchSourcesFootnote(fittingSources, limit);
    if (candidate && candidate.length <= maxLen) {
      return candidate;
    }
  }
  return '';
}

export function appendSearchSourcesFootnoteToChunks(
  chunks: ReadonlyArray<string>,
  sources: ReadonlyArray<WebSearchSourceRef>,
  maxLen = DISCORD_MAX_MESSAGE_CHARS,
): string[] {
  const out = [...chunks];
  const footnote = buildBoundedSearchSourcesFootnote(sources, maxLen);
  if (!footnote) return out;
  if (out.length === 0) {
    return [footnote];
  }
  const lastIdx = out.length - 1;
  const lastChunk = out[lastIdx]!;
  if (lastChunk.length + 1 + footnote.length <= maxLen) {
    out[lastIdx] = `${lastChunk}\n${footnote}`;
  } else {
    out.push(footnote);
  }
  return out;
}

interface QueuedAiTask {
  message: Message;
  ctx: AppContext;
  botId: string;
  guildId: string;
  userDisplayName: string;
  userHandle: string;
  directRef: Message | null;
  userContent: string;
  attachments: DiscordAttachmentLike[];
  isPeerBotAuthor: boolean;
  enqueuedPeerGeneration?: number;
  fetchLatestChannelWindow?: boolean;
  enqueuedAt: number;
  resolve: () => void;
}

interface ChannelAiQueueState {
  running: boolean;
  pending: QueuedAiTask[];
}

const userAiCooldowns = new Map<string, number>();
const channelAiQueues = new Map<string, ChannelAiQueueState>();
const fallbackPeerChatCoordinator = new AiPeerChatCoordinator();

function resolvePeerChatCoordinator(ctx: AppContext): AiPeerChatCoordinator {
  return ctx.services.peerChatCoordinator ?? fallbackPeerChatCoordinator;
}

export function resetAiRuntimeGuards(): void {
  userAiCooldowns.clear();
  for (const state of channelAiQueues.values()) {
    for (const task of state.pending) {
      task.resolve();
    }
    state.pending.length = 0;
  }
  channelAiQueues.clear();
  fallbackPeerChatCoordinator.reset();
}

function pruneCooldownMap(nowMs: number): void {
  if (userAiCooldowns.size <= 1000) return;
  for (const [key, ts] of userAiCooldowns.entries()) {
    if (nowMs - ts >= AI_USER_COOLDOWN_MS) {
      userAiCooldowns.delete(key);
    }
  }
}

function resolveMessageUserMentionName(msg: Message, userId: string): string | null {
  const fromMentionMember = msg.mentions?.members?.get(userId)?.displayName;
  if (fromMentionMember?.trim()) return fromMentionMember.trim();
  const fromGuildCache = msg.guild?.members?.cache?.get(userId)?.displayName;
  if (fromGuildCache?.trim()) return fromGuildCache.trim();
  const mentionedUser = msg.mentions?.users?.get(userId);
  const fromUser = mentionedUser?.displayName ?? mentionedUser?.username;
  return fromUser?.trim() ? fromUser.trim() : null;
}

function resolveMessageRoleMentionName(msg: Message, roleId: string): string | null {
  const fromMentionRole = msg.mentions?.roles?.get(roleId)?.name;
  if (fromMentionRole?.trim()) return fromMentionRole.trim();
  const fromGuildRole = msg.guild?.roles?.cache?.get(roleId)?.name;
  return fromGuildRole?.trim() ? fromGuildRole.trim() : null;
}

function getCachedMentionedBotRoleIds(
  message: Message,
  botId: string,
): { matched: string[]; needsFetchMe: boolean } {
  const mentionedRoles = message.mentions?.roles;
  if (!mentionedRoles || mentionedRoles.size === 0 || !message.guild) {
    return { matched: [], needsFetchMe: false };
  }

  const botMember = message.guild.members?.me ?? message.guild.members?.cache?.get(botId) ?? null;
  if (!botMember) {
    return {
      matched: [],
      needsFetchMe: typeof message.guild.members?.fetchMe === 'function',
    };
  }
  const botRoles = botMember.roles?.cache;
  if (!botRoles) {
    return { matched: [], needsFetchMe: false };
  }

  const matched: string[] = [];
  for (const roleId of mentionedRoles.keys()) {
    if (roleId === message.guild.id) continue;
    if (botRoles.has(roleId)) {
      matched.push(roleId);
    }
  }
  return { matched, needsFetchMe: false };
}

function getMessageAuthorName(msg: Message): string {
  return msg.member?.displayName ?? msg.author.displayName ?? msg.author.username;
}

function isMessageAuthorBotAdmin(msg: Message, cfg: GuildConfig): boolean {
  return isMemberBotAdmin(msg.member, cfg, msg.author.id);
}

function isMemberVisibleInChannel(
  message: Message,
  member: GuildMember | null | undefined,
): boolean {
  if (!member) return true;
  const channel = message.channel;
  if (!channel || !('permissionsFor' in channel) || typeof channel.permissionsFor !== 'function') {
    return true;
  }
  try {
    const perms = channel.permissionsFor(member);
    if (!perms || typeof perms.has !== 'function') return true;
    return perms.has(PermissionFlagsBits.ViewChannel);
  } catch {
    return true;
  }
}

function extractMentionedUsers(
  msg: Message,
  botId: string,
  trustedPeerSet?: ReadonlySet<string>,
): ContextMentionedUser[] {
  const users = msg.mentions?.users;
  if (!users || users.size === 0) return [];
  const list: ContextMentionedUser[] = [];
  for (const user of users.values()) {
    if (user.id === botId) continue;
    if (user.bot && !trustedPeerSet?.has(user.id)) continue;
    const name =
      resolveMessageUserMentionName(msg, user.id) ?? user.displayName ?? user.username ?? user.id;
    list.push({ id: user.id, name });
  }
  return list;
}

function detectMatchedDualMentionPeerIds(params: {
  message: Message;
  botId: string;
  trustedPeerBotIds: ReadonlyArray<string>;
  mentionedBotRoleIds: ReadonlyArray<string>;
}): string[] {
  const { message, botId, trustedPeerBotIds, mentionedBotRoleIds } = params;
  if (trustedPeerBotIds.length === 0) return [];

  const mentionedUsers = message.mentions?.users;
  const mentionedMembers = message.mentions?.members;
  const guildMembersCache = message.guild?.members?.cache;
  const matched: string[] = [];

  for (const peerId of trustedPeerBotIds) {
    if (!peerId || peerId === botId) continue;
    const cachedMember = mentionedMembers?.get(peerId) ?? guildMembersCache?.get(peerId) ?? null;
    const directlyMentioned = Boolean(mentionedUsers?.has(peerId));

    let matchedViaSharedRole = false;
    if (!directlyMentioned && mentionedBotRoleIds.length > 0 && cachedMember) {
      const peerRoles = cachedMember.roles?.cache;
      if (peerRoles) {
        matchedViaSharedRole = mentionedBotRoleIds.some((roleId) => peerRoles.has(roleId));
      }
    }

    if (!directlyMentioned && !matchedViaSharedRole) {
      continue;
    }

    if (!isMemberVisibleInChannel(message, cachedMember)) {
      continue;
    }

    matched.push(peerId);
  }

  return matched;
}

function collectVisiblePeerChatParticipants(params: {
  message: Message;
  botId: string;
  trustedPeerBotIds: ReadonlyArray<string>;
  userProfiles: ReadonlyArray<AiUserProfile>;
}): MentionParticipant[] {
  const { message, botId, trustedPeerBotIds, userProfiles } = params;
  if (trustedPeerBotIds.length === 0) return [];

  const profileAliasById = new Map<string, string>();
  for (const profile of userProfiles) {
    const alias = profile.alias?.trim();
    if (alias) {
      profileAliasById.set(profile.userId, alias);
    }
  }

  const guildMembersCache = message.guild?.members?.cache;
  const mentionedMembers = message.mentions?.members;
  const mentionedUsers = message.mentions?.users;
  const participants: MentionParticipant[] = [];

  for (const peerId of trustedPeerBotIds) {
    if (!peerId || peerId === botId) continue;
    const cachedMember = guildMembersCache?.get(peerId) ?? mentionedMembers?.get(peerId) ?? null;

    if (cachedMember) {
      if (!isMemberVisibleInChannel(message, cachedMember)) {
        continue;
      }
    } else if (guildMembersCache && guildMembersCache.size > 0) {
      const isPresentInMessage =
        message.author.id === peerId || Boolean(mentionedUsers?.has(peerId));
      if (!isPresentInMessage && !profileAliasById.has(peerId)) {
        continue;
      }
    }

    const names: string[] = [];
    const seenLower = new Set<string>();
    const addName = (raw: string | null | undefined): void => {
      const cleaned = raw?.trim();
      if (!cleaned) return;
      const lower = cleaned.toLowerCase();
      if (seenLower.has(lower)) return;
      seenLower.add(lower);
      names.push(cleaned);
    };

    addName(cachedMember?.displayName);
    addName(profileAliasById.get(peerId));
    addName(cachedMember?.user?.displayName);
    addName(cachedMember?.user?.username);
    if (message.author.id === peerId) {
      addName(message.member?.displayName);
      addName(message.author.displayName);
      addName(message.author.username);
    }
    const mentionedUser = mentionedUsers?.get(peerId);
    if (mentionedUser) {
      addName(mentionedUser.displayName);
      addName(mentionedUser.username);
    }

    if (names.length > 0) {
      participants.push({ id: peerId, names });
    }
  }

  return participants;
}

interface EmbedMediaLike {
  url?: string | null;
  proxyURL?: string | null;
  proxy_url?: string | null;
  content_type?: string | null;
  width?: number | null;
  height?: number | null;
}

interface MessageEmbedShape {
  type?: string | null;
  image?: EmbedMediaLike | null;
  thumbnail?: EmbedMediaLike | null;
  data?: {
    type?: string | null;
    image?: EmbedMediaLike | null;
    thumbnail?: EmbedMediaLike | null;
  } | null;
}

interface AttachmentOriginMeta {
  source: AttachmentSource;
  authorId: string;
  authorName: string;
  isBotAuthor: boolean;
}

function toAttachmentLikes(
  msg: Message,
  origin?: AttachmentOriginMeta,
): DiscordAttachmentLike[] {
  const originFields = origin
    ? {
        source: origin.source,
        authorId: origin.authorId,
        authorName: origin.authorName,
        isBotAuthor: origin.isBotAuthor,
      }
    : {};
  const items: DiscordAttachmentLike[] = [...msg.attachments.values()].map((att) => ({
    url: att.url,
    proxyUrl: att.proxyURL ?? null,
    contentType: att.contentType ?? null,
    size: typeof att.size === 'number' ? att.size : null,
    width: att.width ?? null,
    height: att.height ?? null,
    name: att.name ?? null,
    ...originFields,
  }));

  if (items.some((att) => inferAttachmentImageMime(att) !== null)) {
    return items;
  }

  for (const rawEmbed of msg.embeds ?? []) {
    const embed = rawEmbed as unknown as MessageEmbedShape;
    const embedType = embed.data?.type ?? embed.type ?? null;
    const media =
      embed.image ??
      embed.data?.image ??
      (embedType === 'image' ? (embed.thumbnail ?? embed.data?.thumbnail ?? null) : null);
    if (!media) continue;
    const rawProxy = media.proxyURL?.trim() || media.proxy_url?.trim() || null;
    const rawUrl = media.url?.trim() || rawProxy || '';
    if (!rawUrl) continue;
    const contentType = media.content_type ?? embed.data?.image?.content_type ?? null;
    const name = rawUrl.split(/[?#]/, 1)[0]?.split('/').pop() || null;
    const candidate: DiscordAttachmentLike = {
      url: rawUrl,
      proxyUrl: rawProxy,
      contentType,
      size: null,
      width: media.width ?? null,
      height: media.height ?? null,
      name,
      ...originFields,
    };
    if (inferAttachmentImageMime(candidate) !== null) {
      items.push(candidate);
    }
  }

  return items;
}

function toRawContextMessage(
  msg: Message,
  botId: string,
  refLookup?: ReadonlyMap<string, Message>,
  trustedPeerSet?: ReadonlySet<string>,
): RawContextMessage {
  const hasImages = toAttachmentLikes(msg).some((att) => inferAttachmentImageMime(att) !== null);
  const content = resolveDiscordRoleMentions(
    resolveDiscordUserMentions(msg.content, botId, (userId) =>
      resolveMessageUserMentionName(msg, userId),
    ),
    (roleId) => resolveMessageRoleMentionName(msg, roleId),
  );
  const replyToMessageId = msg.reference?.messageId;
  const replyTarget = replyToMessageId ? refLookup?.get(replyToMessageId) : undefined;
  return {
    id: msg.id,
    authorId: msg.author.id,
    authorName: getMessageAuthorName(msg),
    isBot: msg.author.bot,
    content,
    createdTimestamp: msg.createdTimestamp,
    hasImages,
    hasEmbeds: Array.isArray(msg.embeds) && msg.embeds.length > 0,
    ...(replyToMessageId ? { replyToMessageId } : {}),
    ...(replyTarget
      ? {
          replyToAuthorId: replyTarget.author.id,
          replyToAuthorName: getMessageAuthorName(replyTarget),
        }
      : {}),
    mentionedUsers: extractMentionedUsers(msg, botId, trustedPeerSet),
  };
}

async function collectDeeperReplyChain(
  directRef: Message,
  botId: string,
  maxDepth = AI_MAX_REPLY_CHAIN_DEPTH,
  trustedPeerSet?: ReadonlySet<string>,
): Promise<{ chain: RawContextMessage[]; fetchedMessages: Map<string, Message> }> {
  const fetchedMessages = new Map<string, Message>([[directRef.id, directRef]]);
  const orderedMessages: Message[] = [directRef];
  let current: Message | null = directRef;

  for (let i = 1; i < maxDepth && current?.reference?.messageId; i++) {
    try {
      const referenced = await current.fetchReference();
      fetchedMessages.set(referenced.id, referenced);
      orderedMessages.unshift(referenced);
      current = referenced;
    } catch {
      break;
    }
  }

  return {
    chain: orderedMessages.map((m) =>
      toRawContextMessage(m, botId, fetchedMessages, trustedPeerSet),
    ),
    fetchedMessages,
  };
}

async function executeAiTask(task: QueuedAiTask): Promise<void> {
  const {
    message,
    ctx,
    botId,
    guildId,
    userDisplayName,
    userHandle,
    directRef,
    userContent,
    attachments,
    isPeerBotAuthor,
  } = task;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  if (!cfg.modules.ai) return;

  const coordinator = resolvePeerChatCoordinator(ctx);
  const envDefaults = ctx.peerChatEnvDefaults ?? coordinator.getEnvDefaults();
  const effectivePeerCfg = resolveEffectivePeerChatConfig(cfg.ai, envDefaults, botId);
  const peerChatAllowedInChannel = isPeerChatAllowedInChannel(
    cfg,
    message.channelId,
    envDefaults,
    botId,
  );
  if (isPeerBotAuthor && !peerChatAllowedInChannel) {
    return;
  }
  if (
    isPeerBotAuthor &&
    task.enqueuedPeerGeneration !== undefined &&
    coordinator.getChannelGeneration(message.channelId) !== task.enqueuedPeerGeneration
  ) {
    console.info(
      `[ai:peer_skip] reason=interrupted_in_queue peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
    );
    return;
  }

  const trustedPeerBotIds = peerChatAllowedInChannel ? effectivePeerCfg.peerBotIds : [];
  const trustedPeerSet = new Set(trustedPeerBotIds);
  const effectiveMaxTurns = isPeerBotAuthor
    ? coordinator.getEffectiveMaxTurns(message.channelId, effectivePeerCfg.maxConsecutiveTurns)
    : effectivePeerCfg.maxConsecutiveTurns;

  let typingTimer: NodeJS.Timeout | null = null;
  let peerTurnHandle: PeerTurnAbortHandle | null = null;
  try {
    // Only fetch deeper reply chain AFTER trigger + guards pass
    const replyData = directRef
      ? await collectDeeperReplyChain(directRef, botId, AI_MAX_REPLY_CHAIN_DEPTH, trustedPeerSet)
      : { chain: [], fetchedMessages: new Map<string, Message>() };
    const replyChain = replyData.chain;

    const channelWindow: RawContextMessage[] = [];
    const peerTurnCountWindow: RawContextMessage[] = [];
    if ((cfg.ai.contextWindowMessages > 0 || isPeerBotAuthor) && message.channel.isTextBased()) {
      try {
        const fetchLimit = Math.min(
          50,
          Math.max(
            cfg.ai.contextWindowMessages + 10,
            isPeerBotAuthor ? Math.max(effectiveMaxTurns + 5, AI_PEER_CHAT_MAX_TURNS + 5) : 0,
          ),
        );
        const fetchOptions = task.fetchLatestChannelWindow
          ? { limit: fetchLimit }
          : { limit: fetchLimit, before: message.id };
        const fetched = await message.channel.messages.fetch(fetchOptions);
        const lookup = new Map<string, Message>(replyData.fetchedMessages);
        for (const m of fetched.values()) {
          lookup.set(m.id, m);
        }
        for (const m of fetched.values()) {
          if (m.id === message.id) continue;
          const rawMsg = toRawContextMessage(m, botId, lookup, trustedPeerSet);
          peerTurnCountWindow.push(rawMsg);
          if (cfg.ai.contextWindowMessages > 0) {
            channelWindow.push(rawMsg);
          }
        }
      } catch {
        // Missing ReadMessageHistory permission — fall back to reply chain only
      }
    }

    let peerTurnMeta: AiPeerTurnMeta | undefined;
    if (isPeerBotAuthor) {
      const resetAt = ctx.repos.aiMemory?.getChannelResetAt?.(guildId, message.channelId) ?? 0;
      const currentRawMsg = toRawContextMessage(
        message,
        botId,
        replyData.fetchedMessages,
        trustedPeerSet,
      );
      const consecutiveTurns = countConsecutivePeerTurns({
        currentMessage: currentRawMsg,
        replyChain,
        channelWindow: peerTurnCountWindow,
        selfBotId: botId,
        trustedPeerBotIds: effectivePeerCfg.peerBotIds,
        resetAt,
      });
      const localOverrideMaxTurns = coordinator.getChannelStatusSnapshot(
        message.channelId,
      ).overrideMaxTurns;
      const bannerMaxTurns =
        localOverrideMaxTurns === null
          ? findLatestPeerStartNoticeMaxTurns({
              currentMessage: currentRawMsg,
              replyChain,
              channelWindow: peerTurnCountWindow,
              resetAt,
              trustedBotIds: [botId, ...effectivePeerCfg.peerBotIds],
            })
          : null;
      const resolvedMaxTurns =
        bannerMaxTurns !== null
          ? Math.max(AI_PEER_CHAT_MIN_TURNS, Math.min(AI_PEER_CHAT_MAX_TURNS, bannerMaxTurns))
          : effectiveMaxTurns;
      const computed = computePeerTurnMeta(consecutiveTurns, resolvedMaxTurns);
      if (computed.limitReached || consecutiveTurns >= resolvedMaxTurns) {
        console.info(
          `[ai:peer_skip] reason=turn_limit turns=${consecutiveTurns}/${resolvedMaxTurns} peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
        );
        return;
      }
      peerTurnMeta = computed.turnMeta;

      const delayRes = await coordinator.waitPeerReplyDelay(
        message.channelId,
        effectivePeerCfg.minReplyDelayMs,
        effectivePeerCfg.maxReplyDelayMs,
      );
      if (delayRes.cancelled) {
        console.info(
          `[ai:peer_skip] reason=delay_cancelled detail=${delayRes.reason ?? 'unknown'} waitedMs=${delayRes.waitedMs} peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
        );
        return;
      }
      if (
        task.enqueuedPeerGeneration !== undefined &&
        coordinator.getChannelGeneration(message.channelId) !== task.enqueuedPeerGeneration
      ) {
        console.info(
          `[ai:peer_skip] reason=delay_cancelled detail=generation_changed peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
        );
        return;
      }

      peerTurnHandle = coordinator.beginPeerTurn(message.channelId);
    }

    if (message.channel.isSendable()) {
      await message.channel.sendTyping().catch(() => undefined);
    }
    typingTimer = setInterval(() => {
      if (message.channel.isSendable()) {
        void message.channel.sendTyping().catch(() => undefined);
      }
    }, 8000);

    const mentionedUsers = extractMentionedUsers(message, botId, trustedPeerSet);
    const peerChatParticipants = peerChatAllowedInChannel
      ? collectVisiblePeerChatParticipants({
          message,
          botId,
          trustedPeerBotIds,
          userProfiles: cfg.ai.userProfiles,
        })
      : [];
    const res = await ctx.services.ai.generateReply(
      {
        guildId,
        channelId: message.channelId,
        userId: message.author.id,
        userName: userDisplayName,
        userHandle,
        messageId: message.id,
        messageTimestamp: message.createdTimestamp,
        userContent,
        ...(directRef
          ? {
              replyToAuthorId: directRef.author.id,
              replyToAuthorName: getMessageAuthorName(directRef),
            }
          : {}),
        mentionedUsers,
        replyChain,
        channelWindow,
        attachments,
        ...(peerTurnHandle ? { abortSignal: peerTurnHandle.signal } : {}),
        ...(isPeerBotAuthor ? { isPeerBotAuthor: true } : {}),
        ...(peerTurnMeta ? { peerTurnMeta } : {}),
        ...(peerChatAllowedInChannel
          ? {
              peerChatEnabledInChannel: true,
              trustedPeerBotIds,
              peerChatParticipants,
            }
          : {}),
      },
      botId,
    );

    if (peerTurnHandle?.signal.aborted) {
      console.info(
        `[ai:peer_skip] reason=turn_aborted peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
      );
      return;
    }

    if (!res.ok) {
      const detailPart = res.errorDetail
        ? ` detail=${res.errorDetail.replace(/\s+/g, ' ').slice(0, 300)}`
        : '';
      if (isPeerBotAuthor) {
        console.info(
          `[ai:peer_error] code=${res.errorCode} peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId} msg=${res.errorMessage}${detailPart}`,
        );
        return;
      }
      console.warn(
        `[ai:error] code=${res.errorCode} user=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId} msg=${res.errorMessage}${detailPart}`,
      );
      await message.reply({
        content: `⚠️ ${res.errorMessage}`,
        allowedMentions: { parse: [], repliedUser: true },
        failIfNotExists: false,
      });
      return;
    }

    const searchLogSegment = res.searchTrace?.searched
      ? ` search=1(q=${
          res.searchTrace.queries
            .map((q) => q.replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .join('|')
            .slice(0, 80) || (res.searchTrace.usedDirectUrl ? 'direct_url' : '-')
        },ms=${res.searchTrace.latencyMs})`
      : '';
    console.log(
      `[ai:ok] model=${res.model}${res.fallbackUsed ? ' fallback=true' : ''} user=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId} tokens=${res.usage.promptTokens}+${res.usage.completionTokens}=${res.usage.totalTokens}${res.usage.estimated ? '(est)' : ''} cost=$${res.usage.costUsd.toFixed(6)} latency=${res.usage.latencyMs}ms attempts=${res.attempts}${searchLogSegment}`,
    );

    let selfieAttachment: AttachmentBuilder | null = null;
    let selfieFallbackNotice = '';
    if (res.selfiePrompt && ctx.services.image?.isConfigured()) {
      const authorAvatarUrl =
        typeof message.author.displayAvatarURL === 'function'
          ? message.author.displayAvatarURL()
          : undefined;
      const selfieRes = await ctx.services.image.generateOcSelfie({
        guildId,
        channelId: message.channelId,
        userId: message.author.id,
        authorName: userDisplayName,
        ...(authorAvatarUrl ? { authorAvatarUrl } : {}),
        prompt: res.selfiePrompt.prompt,
        negativePrompt: res.selfiePrompt.negativePrompt,
        charCaptions: res.selfiePrompt.charCaptions,
        aspectRatio: res.selfiePrompt.aspectRatio,
        steps: res.selfiePrompt.steps,
        scale: res.selfiePrompt.scale,
        cfgRescale: res.selfiePrompt.cfgRescale,
        ...(res.selfiePrompt.qualityToggle !== undefined
          ? { qualityToggle: res.selfiePrompt.qualityToggle }
          : {}),
        ...(res.selfiePrompt.ucPreset !== undefined ? { ucPreset: res.selfiePrompt.ucPreset } : {}),
        spoiler: res.selfiePrompt.spoiler,
        isAdmin: isMessageAuthorBotAdmin(message, cfg),
      });

      if (selfieRes.ok) {
        const attachment = new AttachmentBuilder(selfieRes.buffer, {
          name: `oc-selfie-${selfieRes.record.id}.png`,
        });
        if (selfieRes.record.spoiler) {
          attachment.setSpoiler(true);
        }
        selfieAttachment = attachment;
        console.info(
          `[ai:selfie_ok] id=#${selfieRes.record.id} ratio=${selfieRes.record.aspectRatio} spoiler=${selfieRes.record.spoiler} latency=${selfieRes.record.latencyMs}ms user=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
        );
      } else {
        console.info(
          `[ai:selfie_skip] code=${selfieRes.errorCode} user=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId} msg=${selfieRes.errorMessage}`,
        );
        if (selfieRes.errorCode === 'cooldown' && selfieRes.retryAfterSec) {
          selfieFallbackNotice = `\n*（📷 相机还在冷却，等 ${selfieRes.retryAfterSec} 秒再拍~）*`;
        } else if (selfieRes.errorCode === 'queue_full') {
          selfieFallbackNotice = '\n*（📷 当前生图排队已满，稍等片刻再拍~）*';
        } else if (selfieRes.errorCode !== 'module_disabled') {
          selfieFallbackNotice = '\n*（📷 相机刚卡了一下没拍出来，稍后再试~）*';
        }
      }
    }

    if (peerTurnHandle?.signal.aborted) {
      console.info(
        `[ai:peer_skip] reason=turn_aborted peer=${userHandle}(${message.author.id}) guild=${guildId} channel=${message.channelId}`,
      );
      return;
    }

    let outgoingChunks = [...res.chunks];
    if (selfieFallbackNotice && outgoingChunks.length > 0) {
      const lastIdx = outgoingChunks.length - 1;
      const lastChunk = outgoingChunks[lastIdx]!;
      if (lastChunk.length + selfieFallbackNotice.length <= DISCORD_MAX_MESSAGE_CHARS) {
        outgoingChunks[lastIdx] = `${lastChunk}${selfieFallbackNotice}`;
      } else {
        outgoingChunks.push(selfieFallbackNotice.trim());
      }
    }
    if (!isPeerBotAuthor && res.searchSources && res.searchSources.length > 0) {
      outgoingChunks = appendSearchSourcesFootnoteToChunks(
        outgoingChunks,
        res.searchSources,
        DISCORD_MAX_MESSAGE_CHARS,
      );
    }

    const shouldEndWithoutReply = Boolean(res.peerEnded || peerTurnMeta?.isFinalTurn);
    for (let i = 0; i < outgoingChunks.length; i++) {
      const chunk = outgoingChunks[i];
      if (!chunk) continue;
      const chunkAllowedUsers = res.allowedMentionUserIds.filter((id) => {
        if (!chunk.includes(`<@${id}>`)) return false;
        if (shouldEndWithoutReply && (trustedPeerSet.has(id) || (isPeerBotAuthor && id === message.author.id))) {
          return false;
        }
        return true;
      });
      if (i === 0 && !shouldEndWithoutReply) {
        await message.reply({
          content: chunk,
          ...(selfieAttachment ? { files: [selfieAttachment] } : {}),
          allowedMentions: { parse: [], users: chunkAllowedUsers, repliedUser: true },
          failIfNotExists: false,
        });
      } else if (message.channel.isSendable() && typeof message.channel.send === 'function') {
        await message.channel.send({
          content: chunk,
          ...(i === 0 && selfieAttachment ? { files: [selfieAttachment] } : {}),
          allowedMentions: { parse: [], users: chunkAllowedUsers },
        });
      }
    }
  } finally {
    peerTurnHandle?.release();
    if (typingTimer) {
      clearInterval(typingTimer);
    }
  }
}

async function drainChannelAiQueue(queueKey: string): Promise<void> {
  const state = channelAiQueues.get(queueKey);
  if (!state || state.running) return;
  state.running = true;

  try {
    while (state.pending.length > 0) {
      const task = state.pending.shift();
      if (!task) continue;

      const waitedMs = Date.now() - task.enqueuedAt;
      if (waitedMs > AI_QUEUE_TASK_TTL_MS) {
        console.info(
          `[ai:skip] reason=queue_expired waitedMs=${waitedMs} user=${task.userHandle}(${task.message.author.id}) guild=${task.guildId} channel=${task.message.channelId}`,
        );
        task.resolve();
        continue;
      }

      try {
        await executeAiTask(task);
      } catch (err) {
        console.error('[ai] 处理对话消息失败:', err);
      } finally {
        task.resolve();
      }
    }
  } finally {
    state.running = false;
    const current = channelAiQueues.get(queueKey);
    if (current === state && state.pending.length === 0) {
      channelAiQueues.delete(queueKey);
    } else if (current === state && state.pending.length > 0) {
      void drainChannelAiQueue(queueKey);
    }
  }
}

async function handleAiMessage(
  client: Client,
  message: Message,
  ctx: AppContext,
  options?: { isPeerBotAuthor?: boolean },
): Promise<void> {
  if (!message.guild || !message.member) return;
  const botId = client.user?.id;
  if (!botId) return;
  const isPeerBotAuthor = options?.isPeerBotAuthor === true;

  // Check module & channel filters BEFORE any Discord REST calls
  const cfg = ctx.repos.guildConfig.getOrCreate(message.guild.id);
  if (!cfg.modules.ai) return;
  if (cfg.ai.ignoredChannelIds.includes(message.channelId)) return;
  if (
    cfg.ai.allowedChannelIds.length > 0 &&
    !cfg.ai.allowedChannelIds.includes(message.channelId)
  ) {
    return;
  }

  const coordinator = resolvePeerChatCoordinator(ctx);
  const envDefaults = ctx.peerChatEnvDefaults ?? coordinator.getEnvDefaults();
  const effectivePeerCfg = resolveEffectivePeerChatConfig(cfg.ai, envDefaults, botId);
  const peerChatAllowedInChannel = isPeerChatAllowedInChannel(
    cfg,
    message.channelId,
    envDefaults,
    botId,
  );
  if (isPeerBotAuthor && !peerChatAllowedInChannel) {
    return;
  }

  const roleMentionCheck = getCachedMentionedBotRoleIds(message, botId);
  let mentionedBotRoleIds = roleMentionCheck.matched;
  if (roleMentionCheck.needsFetchMe && message.mentions?.roles) {
    const fetchedMe = await message.guild.members.fetchMe().catch(() => null);
    const botRoles = fetchedMe?.roles?.cache;
    if (botRoles) {
      mentionedBotRoleIds = [...message.mentions.roles.keys()].filter(
        (roleId) => roleId !== message.guild!.id && botRoles.has(roleId),
      );
    }
  }
  const isMentioned = Boolean(message.mentions?.users?.has(botId)) || mentionedBotRoleIds.length > 0;
  // Peer bot messages NEVER trigger via freeChatChannelIds — require direct mention or reply to self
  const isFreeChat = !isPeerBotAuthor && cfg.ai.freeChatChannelIds.includes(message.channelId);

  // If neither mentioned nor in free-chat channel and not replying to anything, exit with 0 REST calls
  if (!isMentioned && !isFreeChat && !message.reference?.messageId) {
    return;
  }

  // Only fetch 1-level direct reference first to determine whether this is a reply to the Bot
  let directRef: Message | null = null;
  if (message.reference?.messageId) {
    try {
      directRef = await message.fetchReference();
    } catch {
      directRef = null;
    }
  }

  const isReplyToBot = directRef?.author.id === botId;
  const triggered = isPeerBotAuthor
    ? isMentioned || isReplyToBot
    : ctx.services.ai.shouldTrigger({
        guildId: message.guild.id,
        channelId: message.channelId,
        isMentioned,
        isReplyToBot,
      });
  if (!triggered) return;

  const ownAttachments = toAttachmentLikes(message, {
    source: 'current_message',
    authorId: message.author.id,
    authorName: getMessageAuthorName(message),
    isBotAuthor: message.author.bot,
  });
  const ownHasImage = ownAttachments.some((att) => inferAttachmentImageMime(att) !== null);
  const refAttachments =
    !ownHasImage && directRef
      ? toAttachmentLikes(directRef, {
          source: 'replied_message',
          authorId: directRef.author.id,
          authorName: getMessageAuthorName(directRef),
          isBotAuthor: directRef.author.bot,
        })
      : [];
  const attachments = ownHasImage
    ? ownAttachments
    : ownAttachments.length > 0
      ? [...ownAttachments, ...refAttachments]
      : refAttachments;

  const strippedUserContent = stripBotMention(message.content, botId, mentionedBotRoleIds);
  const resolvedUserContent = resolveDiscordRoleMentions(
    resolveDiscordUserMentions(strippedUserContent, botId, (userId) =>
      resolveMessageUserMentionName(message, userId),
    ),
    (roleId) => resolveMessageRoleMentionName(message, roleId),
  );
  const isBareMention = !resolvedUserContent && attachments.length === 0 && isMentioned;
  if (!resolvedUserContent && attachments.length === 0 && !isBareMention) {
    // Do not fall back to '你好' on empty messages without attachments (e.g. free-chat channels)
    console.info(
      `[ai:skip] reason=empty_content user=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId}`,
    );
    return;
  }
  const effectiveUserContent = isBareMention
    ? directRef
      ? isReplyToBot
        ? '（回复了你刚才的消息并艾特了你）'
        : '（回复了上述消息并艾特了你）'
      : '（艾特了你，未附加文字，请结合上下文自然回应）'
    : resolvedUserContent;
  const userContent = effectiveUserContent.slice(0, AI_MAX_USER_INPUT_CHARS);

  if (!ctx.services.ai.isConfigured()) {
    if (!isPeerBotAuthor && (isMentioned || isReplyToBot)) {
      await message.reply({
        content: '⚠️ AI 对话功能暂未配置完成，请联系服务器管理员检查服务设置。',
        allowedMentions: { parse: [], repliedUser: true },
        failIfNotExists: false,
      });
    }
    return;
  }

  // Per-user cooldown (human only; peer turns are paced by waitPeerReplyDelay + channel FIFO queue)
  const nowMs = Date.now();
  const cooldownKey = `${botId}:${message.guild.id}:${message.author.id}`;
  if (!isPeerBotAuthor) {
    pruneCooldownMap(nowMs);
    const lastTriggeredAt = userAiCooldowns.get(cooldownKey) ?? 0;
    const elapsedMs = nowMs - lastTriggeredAt;
    if (elapsedMs < AI_USER_COOLDOWN_MS) {
      const remainingMs = AI_USER_COOLDOWN_MS - elapsedMs;
      console.info(
        `[ai:skip] reason=cooldown waitMs=${remainingMs} user=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId}`,
      );
      return;
    }
  }

  const queueKey = `${botId}:${message.channelId}`;
  const existingQueue = channelAiQueues.get(queueKey);
  if (existingQueue && existingQueue.running && existingQueue.pending.length >= AI_CHANNEL_MAX_PENDING) {
    console.info(
      `[ai:skip] reason=queue_full pending=${existingQueue.pending.length} user=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId}`,
    );
    return;
  }

  if (!isPeerBotAuthor) {
    userAiCooldowns.set(cooldownKey, nowMs);
  }

  // Staggered Dual-Mention Relay when a human simultaneously addresses this bot + visible trusted peer(s)
  let dualMentionStaggered = false;
  if (!isPeerBotAuthor && peerChatAllowedInChannel) {
    const matchedPeerIds = detectMatchedDualMentionPeerIds({
      message,
      botId,
      trustedPeerBotIds: effectivePeerCfg.peerBotIds,
      mentionedBotRoleIds,
    });
    if (matchedPeerIds.length > 0) {
      const ranked = rankDualMentionBots(message.id, [botId, ...matchedPeerIds]);
      const myRank = ranked.indexOf(botId);
      if (myRank > 0) {
        const earlierPeerIds = ranked.slice(0, myRank);
        console.info(
          `[ai:peer_dual_wait] rank=${myRank}/${ranked.length} waitingFor=${earlierPeerIds.join(',')} msg=${message.id} guild=${message.guild.id} channel=${message.channelId}`,
        );
        const waitRes = await coordinator.registerDualMentionWait(
          message.channelId,
          message.id,
          earlierPeerIds,
          effectivePeerCfg.dualMentionWaitTimeoutMs,
        );
        if (waitRes.cancelled) {
          console.info(
            `[ai:peer_skip] reason=dual_mention_cancelled detail=${waitRes.reason ?? 'unknown'} msg=${message.id} guild=${message.guild.id} channel=${message.channelId}`,
          );
          return;
        }
        dualMentionStaggered = true;
        if (waitRes.wokeByPeer) {
          const postWake = await coordinator.waitPeerReplyDelay(
            message.channelId,
            DUAL_MENTION_POST_WAKE_DELAY_MS,
            DUAL_MENTION_POST_WAKE_DELAY_MS,
          );
          if (postWake.cancelled && postWake.reason !== 'human_activity') {
            console.info(
              `[ai:peer_skip] reason=dual_mention_post_wake_cancelled detail=${postWake.reason ?? 'unknown'} msg=${message.id} guild=${message.guild.id} channel=${message.channelId}`,
            );
            return;
          }
        }
      }
    }
  }

  let state = channelAiQueues.get(queueKey);
  if (!state) {
    state = { running: false, pending: [] };
    channelAiQueues.set(queueKey, state);
  }
  if (state.running && state.pending.length >= AI_CHANNEL_MAX_PENDING) {
    console.info(
      `[ai:skip] reason=queue_full pending=${state.pending.length} user=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId}`,
    );
    return;
  }

  let resolveTask!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveTask = resolve;
  });

  state.pending.push({
    message,
    ctx,
    botId,
    guildId: message.guild.id,
    userDisplayName: message.member.displayName,
    userHandle: message.author.username,
    directRef,
    userContent,
    attachments,
    isPeerBotAuthor,
    ...(isPeerBotAuthor
      ? { enqueuedPeerGeneration: coordinator.getChannelGeneration(message.channelId) }
      : {}),
    ...(dualMentionStaggered ? { fetchLatestChannelWindow: true } : {}),
    enqueuedAt: Date.now(),
    resolve: resolveTask,
  });

  if (state.running) {
    console.info(
      `[ai:queue] pos=${state.pending.length} user=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId}`,
    );
  } else {
    void drainChannelAiQueue(queueKey);
  }

  await donePromise;
}

export async function handleMessageCreate(
  client: Client,
  message: Message,
  ctx: AppContext,
): Promise<void> {
  if (!message.guild || !message.member) {
    return;
  }

  const coordinator = resolvePeerChatCoordinator(ctx);

  if (message.author.bot) {
    const botId = client.user?.id;
    if (!botId || message.author.id === botId) {
      return;
    }

    const cfg = ctx.repos.guildConfig.getOrCreate(message.guild.id);
    const envDefaults = ctx.peerChatEnvDefaults ?? coordinator.getEnvDefaults();
    const effectivePeerCfg = resolveEffectivePeerChatConfig(cfg.ai, envDefaults, botId);
    if (!effectivePeerCfg.peerBotIds.includes(message.author.id)) {
      return;
    }

    if (isPeerStopNoticeContent(message.content)) {
      const stopped = coordinator.triggerChannelStop(message.channelId);
      console.info(
        `[ai:peer_stop] peer=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId} cancelledDelays=${stopped.cancelledDelays} cancelledDualMentions=${stopped.cancelledDualMentions} abortedTurns=${stopped.abortedTurns}`,
      );
      return;
    }

    if (isPeerStartNoticeContent(message.content)) {
      const parsedTurns = parsePeerStartNoticeMaxTurns(message.content);
      if (parsedTurns !== null) {
        coordinator.applyRemoteStartNotice(message.channelId, parsedTurns);
      }
      console.info(
        `[ai:peer_start_sync] peer=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId} maxTurns=${parsedTurns ?? 'none'}`,
      );
      return;
    }

    const hasEmbeds = Array.isArray(message.embeds) && message.embeds.length > 0;
    if (isBotSystemNoticeContent(message.content) || (hasEmbeds && !message.content.trim())) {
      return;
    }

    const peerNotify = coordinator.onPeerBotMessage(
      message.channelId,
      message.author.id,
      message.reference?.messageId,
    );
    if (peerNotify.matchedDualMention) {
      console.info(
        `[ai:peer_skip] reason=dual_mention_dedup peer=${message.author.username}(${message.author.id}) guild=${message.guild.id} channel=${message.channelId} woken=${peerNotify.wokenCount}`,
      );
      return;
    }

    if (!isPeerChatAllowedInChannel(cfg, message.channelId, envDefaults, botId)) {
      return;
    }

    try {
      await handleAiMessage(client, message, ctx, { isPeerBotAuthor: true });
    } catch (err) {
      console.error('[ai] 处理同伴 Bot 对话消息失败:', err);
    }
    return;
  }

  coordinator.onHumanActivity(message.channelId);

  // 1. Leveling XP (isolated)
  try {
    const res = ctx.services.leveling.awardMessageXp(
      message.guild.id,
      message.author.id,
      message.channelId,
    );
    if (res.awarded && res.leveledUp) {
      await syncLevelRewardRoles(message.member, res);
      await sendLevelUpNotice(message.guild, message.channelId, message.member, res, ctx);
    }
  } catch (err) {
    console.error('[leveling] 处理消息经验失败:', err);
  }

  // 2. World Event auto-spawn (isolated; only counts and spawns inside the dedicated #游戏聊天 / eventChannelId)
  try {
    const cfg = ctx.repos.guildConfig.getOrCreate(message.guild.id);
    const isIgnoredChannel = cfg.leveling.ignoredChannelIds.includes(message.channelId);
    const targetEventChannelId = resolveGameChatChannelId(
      message.guild,
      cfg,
      ctx.repos.guildConfig,
    );

    if (
      cfg.modules.worldEvents &&
      cfg.modules.economy &&
      !isIgnoredChannel &&
      targetEventChannelId !== null &&
      message.channelId === targetEventChannelId
    ) {
      const spawned = ctx.services.worldEvent.tryAutoSpawnOnMessage(
        message.guild.id,
        targetEventChannelId,
      );
      if (spawned) {
        const payload =
          spawned.eventType === 'chest'
            ? {
                content: `🎁 群聊热闹起来了！天降 **${spawned.name}**，快来抢先开箱！`,
                ...buildWorldChestCard(spawned, [], cfg.economy),
              }
            : {
                content: `👹 警报！世界 Boss **${spawned.name}** 被热闹气氛吸引降临本频道，快来集火讨伐！`,
                ...buildWorldBossCard(spawned, [], cfg.economy),
              };
        const msgId = await sendToChannel(client, spawned.channelId, payload);
        if (msgId) {
          ctx.services.worldEvent.bindWorldEventMessage(spawned.id, msgId);
        } else {
          ctx.repos.worldEvent.saveWorldEvent({ ...spawned, status: 'expired' });
        }
      }
    }
  } catch (err) {
    console.error('[worldEvent] 自动触发世界事件失败:', err);
  }

  // 3. Mention-triggered voice chat join/leave (sync fast-path avoids extra microtask on regular chat)
  if (ctx.services.voiceChat?.isEnabled() && hasChatVoiceIntent(client, message)) {
    let handledByVoice = false;
    try {
      handledByVoice = await handleChatVoiceMessage(client, message, ctx);
    } catch (err) {
      console.error('[voice] 处理聊天语音指令失败:', err);
    }
    if (handledByVoice) {
      return;
    }
  }

  // 4. Mention-triggered music playback (isolated; skips AI chat when matched)
  let handledByMusic = false;
  try {
    handledByMusic = await handleChatMusicMessage(client, message, ctx);
  } catch (err) {
    console.error('[music] 处理聊天点歌失败:', err);
  }
  if (handledByMusic) {
    return;
  }

  // 5. Mention-triggered "turn this into a server emoji" (skips AI chat when matched)
  const emojiIntent = getChatEmojiIntent(client, message, ctx);
  if (emojiIntent) {
    try {
      await handleChatEmojiMessage(message, emojiIntent, ctx);
    } catch (err) {
      console.error('[emoji] 处理聊天添加表情失败:', err);
      await message
        .reply({
          content: '⚠️ 添加表情失败，请稍后再试。',
          allowedMentions: { parse: [], repliedUser: true },
          failIfNotExists: false,
        })
        .catch(() => undefined);
    }
    return;
  }

  // 6. AI chat (isolated)
  try {
    await handleAiMessage(client, message, ctx);
  } catch (err) {
    console.error('[ai] 处理对话消息失败:', err);
  }
}

export function registerMessageCreateEvent(client: Client, ctx: AppContext): void {
  client.on(Events.MessageCreate, async (message) => {
    await handleMessageCreate(client, message, ctx);
  });
}
