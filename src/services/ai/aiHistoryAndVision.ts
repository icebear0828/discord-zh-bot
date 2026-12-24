import type { AiConfig } from '../../config/defaults.js';
import { formatMinuteTimestampInTz } from '../../utils/common.js';
import type { AiUserProfile } from '../aiProfiles.js';
import {
  normalizeDiscordCustomEmojis,
  type AiRegexRule,
} from '../aiRegex.js';
import type { LlmChatMessage, LlmContentPart } from '../llmClient.js';
import {
  normalizeChatInputSegment,
  type AiInputSanitizerStore,
  type InputSanitizerMode,
} from './aiInputSanitizer.js';
import { stripPeerEndTag } from './aiPeerChatCoordinator.js';
import { isSafetyRefusalReply } from './aiSafetyAndTokens.js';
import {
  extractVipAliases,
  formatSpeakerHeaderDesc,
  formatSpeakerLabel,
} from './aiSystemPromptBuilder.js';
import { stripBotMention, stripLeadingTimestampAndSpeaker } from './aiTextAndMentions.js';
import type {
  DiscordAttachmentLike,
  GenerateAiReplyInput,
  MentionParticipant,
  RawContextMessage,
} from './aiTypes.js';
import {
  filterVisionAttachments,
  hasImageAttachmentCandidate,
  isBotDrawAttachment,
  isSpoilerBotSelfieAttachment,
  loadImagePartsWithMeta,
  type LoadedImagePartEntry,
} from './aiVisionLoader.js';
import type { WebSearchRecentTurn } from './search/searchTypes.js';
import { stripSearchSourcesFootnote } from './search/webSearchService.js';

export {
  inferAttachmentImageMime,
  isBotSelfieAttachment,
  isSpoilerBotSelfieAttachment,
  loadImageParts,
  shouldLoadRepliedBotSelfieImage,
} from './aiVisionLoader.js';

const SELFIE_FALLBACK_FOOTNOTE_RE = /(?:\r?\n)?\*（📷 [^\r\n]*）\*\s*$/u;
const BOT_SYSTEM_NOTICE_PREFIX_RE = /^(?:⚠️?|🆕|🛑|🎬|🔇|💤|ℹ️?|👋|🎵|⏭️?|⏸️?|▶️?|⏹️?|🎙️?)/u;
const REAL_EPOCH_MS_FLOOR = 1_000_000_000_000;
const ACTIVE_PROFILE_WINDOW_MAX_AGE_MS = 60 * 60_000;
const STALE_CHANNEL_WINDOW_MAX_AGE_MS = 6 * 60 * 60_000;

function isAnySpoilerBotSelfieAttachment(
  att: DiscordAttachmentLike,
  isPeerBotAuthor: boolean,
): boolean {
  if (isSpoilerBotSelfieAttachment(att)) return true;
  if (!(att.isBotAuthor || (isPeerBotAuthor && att.source !== 'replied_message'))) {
    return false;
  }
  return isSpoilerBotSelfieAttachment({ ...att, source: 'replied_message' });
}

export function isBotSystemNoticeContent(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  return BOT_SYSTEM_NOTICE_PREFIX_RE.test(trimmed);
}

export function sanitizeBotContextContent(rawText: string): string | null {
  const withoutPeerEnd = stripPeerEndTag(rawText).text;
  const withoutFootnote = stripSearchSourcesFootnote(
    stripSearchSourcesFootnote(withoutPeerEnd).replace(SELFIE_FALLBACK_FOOTNOTE_RE, ''),
  ).trim();
  if (!withoutFootnote) return null;
  if (isBotSystemNoticeContent(withoutFootnote)) return null;
  if (isSafetyRefusalReply(withoutFootnote)) return null;
  return withoutFootnote;
}

export function mergeConversationHistory(params: {
  replyChain: RawContextMessage[];
  channelWindow: RawContextMessage[];
  currentMessageId: string;
  botId: string;
  resetAt: number;
  maxMessages: number;
  timezone?: string;
  inputRegexRules?: ReadonlyArray<AiRegexRule>;
  inputSanitizerEnabled?: boolean;
  sanitizerMode?: InputSanitizerMode;
  sanitizerStore?: AiInputSanitizerStore;
  userProfiles?: ReadonlyArray<AiUserProfile>;
  trustedPeerBotIds?: ReadonlyArray<string>;
  referenceTimestamp?: number;
}): LlmChatMessage[] {
  const {
    replyChain,
    channelWindow,
    currentMessageId,
    botId,
    resetAt,
    maxMessages,
    timezone = 'Asia/Shanghai',
    inputRegexRules,
    inputSanitizerEnabled = false,
    sanitizerMode,
    sanitizerStore,
    userProfiles = [],
    trustedPeerBotIds = [],
    referenceTimestamp,
  } = params;
  if (maxMessages <= 0) return [];

  const trustedPeerSet = new Set<string>(
    trustedPeerBotIds.map((id) => id.trim()).filter((id) => id.length > 0 && id !== botId),
  );
  const profileByUserId = new Map<string, AiUserProfile>(
    userProfiles.map((p) => [p.userId, p]),
  );
  const vipAliases = extractVipAliases(userProfiles);
  const byId = new Map<string, { msg: RawContextMessage; fromReplyChain: boolean }>();

  for (const msg of channelWindow) {
    if (msg.id === currentMessageId || msg.createdTimestamp <= resetAt) continue;
    if (
      referenceTimestamp !== undefined &&
      referenceTimestamp >= REAL_EPOCH_MS_FLOOR &&
      msg.createdTimestamp >= REAL_EPOCH_MS_FLOOR &&
      referenceTimestamp - msg.createdTimestamp > STALE_CHANNEL_WINDOW_MAX_AGE_MS
    ) {
      continue;
    }
    byId.set(msg.id, { msg, fromReplyChain: false });
  }
  for (const msg of replyChain) {
    if (msg.id === currentMessageId || msg.createdTimestamp <= resetAt) continue;
    const existing = byId.get(msg.id);
    const mergedMsg =
      !msg.replyToAuthorId && existing?.msg.replyToAuthorId
        ? {
            ...msg,
            replyToAuthorId: existing.msg.replyToAuthorId,
            ...(existing.msg.replyToAuthorName
              ? { replyToAuthorName: existing.msg.replyToAuthorName }
              : {}),
          }
        : msg;
    byId.set(msg.id, { msg: mergedMsg, fromReplyChain: true });
  }

  const cleaned: Array<{ msg: RawContextMessage; fromReplyChain: boolean; text: string }> = [];
  for (const item of byId.values()) {
    const isBotMsg = item.msg.isBot || item.msg.authorId === botId;
    if (isBotMsg && item.msg.hasEmbeds) continue;
    const stripped = stripBotMention(item.msg.content, botId);
    const normalizedEmojis = normalizeDiscordCustomEmojis(stripped);
    if (isBotMsg) {
      const sanitizedBotText = sanitizeBotContextContent(normalizedEmojis);
      const botText =
        sanitizedBotText ?? (item.msg.hasImages && !normalizedEmojis ? '（发送了图片）' : '');
      if (!botText) continue;
      cleaned.push({ ...item, text: botText });
      continue;
    }
    const text = normalizedEmojis || (item.msg.hasImages ? '（发送了图片）' : '');
    if (!text) continue;
    cleaned.push({ ...item, text });
  }

  cleaned.sort((a, b) => a.msg.createdTimestamp - b.msg.createdTimestamp);

  let selected = cleaned;
  if (cleaned.length > maxMessages) {
    const replyItems = cleaned.filter((item) => item.fromReplyChain);
    if (replyItems.length >= maxMessages) {
      selected = replyItems.slice(-maxMessages);
    } else {
      const replyIds = new Set(replyItems.map((i) => i.msg.id));
      const remainingSlots = maxMessages - replyItems.length;
      const nonReplyTail = cleaned
        .filter((item) => !replyIds.has(item.msg.id))
        .slice(-remainingSlots);
      selected = [...replyItems, ...nonReplyTail].sort(
        (a, b) => a.msg.createdTimestamp - b.msg.createdTimestamp,
      );
    }
  }

  const normalizeName = (rawName: string): string => {
    const clean = normalizeDiscordCustomEmojis(rawName);
    return (
      normalizeChatInputSegment({
        text: clean,
        inputSanitizerEnabled,
        sanitizerMode,
        sanitizerStore,
        regexRules: inputRegexRules,
      }).trim() || clean
    );
  };

  // Coalesce consecutive user turns and consecutive assistant turns
  // so LLM gateways always see clean user <-> assistant turns without speaker confusion.
  const result: LlmChatMessage[] = [];
  let pendingUserLines: string[] = [];
  let pendingAssistantLines: string[] = [];

  const flushPendingUser = (): void => {
    if (pendingUserLines.length === 0) return;
    result.push({ role: 'user', content: pendingUserLines.join('\n') });
    pendingUserLines = [];
  };

  const flushPendingAssistant = (): void => {
    if (pendingAssistantLines.length === 0) return;
    result.push({ role: 'assistant', content: pendingAssistantLines.join('\n\n') });
    pendingAssistantLines = [];
  };

  for (const { msg, text } of selected) {
    const minuteTs =
      msg.createdTimestamp > 0 ? formatMinuteTimestampInTz(msg.createdTimestamp, timezone) : '';
    const tsPrefix = minuteTs ? `[${minuteTs}] ` : '';

    if (msg.authorId === botId) {
      flushPendingUser();
      const assistantText = stripLeadingTimestampAndSpeaker(
        normalizeDiscordCustomEmojis(text),
      );
      if (assistantText) {
        let replyPrefix = '';
        if (msg.replyToAuthorId && msg.replyToAuthorId !== botId) {
          const targetBase = normalizeName(msg.replyToAuthorName || '群友');
          const targetLabel = formatSpeakerLabel({
            displayName: targetBase,
            profile: profileByUserId.get(msg.replyToAuthorId),
            vipAliases,
          });
          replyPrefix = `[回复 ${targetLabel}]: `;
        }
        pendingAssistantLines.push(`${replyPrefix}${assistantText}`);
      }
      continue;
    }

    flushPendingAssistant();

    const isTrustedPeerBot = msg.isBot && trustedPeerSet.has(msg.authorId);
    const authorBase = normalizeName(msg.authorName);
    const authorLabel = formatSpeakerLabel({
      displayName: authorBase,
      profile: !msg.isBot || isTrustedPeerBot ? profileByUserId.get(msg.authorId) : undefined,
      vipAliases,
    });

    let replyClause = '';
    if (msg.replyToAuthorId) {
      if (msg.replyToAuthorId === botId) {
        replyClause = ' 回复 你';
      } else {
        const targetBase = normalizeName(msg.replyToAuthorName || '群友');
        const targetLabel = formatSpeakerLabel({
          displayName: targetBase,
          profile: profileByUserId.get(msg.replyToAuthorId),
          vipAliases,
        });
        replyClause = ` 回复 ${targetLabel}`;
      }
    }

    const normalizedText = normalizeChatInputSegment({
      text,
      inputSanitizerEnabled,
      sanitizerMode,
      sanitizerStore,
      regexRules: inputRegexRules,
    });
    pendingUserLines.push(`${tsPrefix}[${authorLabel}${replyClause}]: ${normalizedText}`);
  }

  flushPendingUser();
  flushPendingAssistant();
  return result;
}

interface PreparedReplyTurnContext {
  rawUserText: string;
  effectiveUserName: string;
  speakerDesc: string;
  activeProfiles: AiUserProfile[];
  combinedHistory: LlmChatMessage[];
  recentSearchContext: WebSearchRecentTurn[];
  userMessageContent: string | LlmContentPart[];
  scanCorpusLower: string;
  mentionParticipants: MentionParticipant[];
}

function extractCompactRecentSearchTurns(
  history: ReadonlyArray<LlmChatMessage>,
  maxTurns = 3,
): WebSearchRecentTurn[] {
  const turns: WebSearchRecentTurn[] = [];
  for (const msg of history) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const rawText =
      typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join(' ')
          : '';
    const normalized = rawText.replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const compact = normalized.length > 200 ? normalized.slice(-200).trim() : normalized;
    if (!compact) continue;
    turns.push({ role: msg.role, text: compact });
  }
  return turns.slice(-maxTurns);
}

export async function prepareReplyTurnContext(params: {
  input: GenerateAiReplyInput;
  aiCfg: AiConfig;
  botId: string;
  resetAt: number;
  timezone: string;
  effectiveRegexRules: ReadonlyArray<AiRegexRule>;
  sanitizerMode?: InputSanitizerMode;
  sanitizerStore?: AiInputSanitizerStore;
  fetchFn: typeof fetch;
}): Promise<PreparedReplyTurnContext> {
  const {
    input,
    aiCfg,
    botId,
    resetAt,
    timezone,
    effectiveRegexRules,
    sanitizerMode,
    sanitizerStore,
    fetchFn,
  } = params;
  const inputSanitizerEnabled = aiCfg.inputSanitizerEnabled !== false;

  const normalizeName = (rawName: string): string => {
    const clean = normalizeDiscordCustomEmojis(rawName);
    return (
      normalizeChatInputSegment({
        text: clean,
        inputSanitizerEnabled,
        sanitizerMode,
        sanitizerStore,
        regexRules: effectiveRegexRules,
      }).trim() || clean
    );
  };

  const profileByUserId = new Map<string, AiUserProfile>(
    aiCfg.userProfiles.map((p) => [p.userId, p]),
  );
  const activeProfileIds = new Set<string>();
  const participantNamesById = new Map<string, Set<string>>();

  const turnNowMs = input.messageTimestamp ?? Date.now();
  const isRecentWindowMessage = (msgTs: number): boolean => {
    if (turnNowMs < REAL_EPOCH_MS_FLOOR || msgTs < REAL_EPOCH_MS_FLOOR) {
      return true;
    }
    return Math.abs(turnNowMs - msgTs) <= ACTIVE_PROFILE_WINDOW_MAX_AGE_MS;
  };

  const registerParticipant = (
    id: string | undefined,
    activateProfile: boolean,
    ...names: Array<string | undefined>
  ): void => {
    if (!id || id === botId) return;
    if (activateProfile && profileByUserId.has(id)) {
      activeProfileIds.add(id);
    }
    let set = participantNamesById.get(id);
    if (!set) {
      set = new Set<string>();
      participantNamesById.set(id, set);
    }
    const profile = profileByUserId.get(id);
    if (profile?.alias.trim()) {
      set.add(profile.alias.trim());
    }
    for (const raw of names) {
      const trimmed = raw?.trim();
      if (!trimmed) continue;
      set.add(trimmed);
      const norm = normalizeName(trimmed);
      if (norm) set.add(norm);
    }
  };

  const trustedPeerSet = new Set<string>(
    (input.trustedPeerBotIds ?? [])
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id !== botId),
  );
  if (input.isPeerBotAuthor && input.userId.trim() && input.userId.trim() !== botId) {
    trustedPeerSet.add(input.userId.trim());
  }

  const isTrustedPeerContextMsg = (ctxMsg: RawContextMessage): boolean =>
    ctxMsg.isBot &&
    ctxMsg.authorId !== botId &&
    trustedPeerSet.has(ctxMsg.authorId) &&
    !(resetAt > 0 && ctxMsg.createdTimestamp <= resetAt) &&
    !ctxMsg.hasEmbeds &&
    !isBotSystemNoticeContent(ctxMsg.content);

  registerParticipant(input.userId, true, input.userName, input.userHandle);
  registerParticipant(input.replyToAuthorId, true, input.replyToAuthorName);
  for (const m of input.mentionedUsers ?? []) {
    if (m.id !== botId) {
      registerParticipant(m.id, true, m.name);
    }
  }
  for (const ctxMsg of input.replyChain ?? []) {
    if ((!ctxMsg.isBot && ctxMsg.authorId !== botId) || isTrustedPeerContextMsg(ctxMsg)) {
      registerParticipant(ctxMsg.authorId, true, ctxMsg.authorName);
    }
    if (ctxMsg.replyToAuthorId && ctxMsg.replyToAuthorId !== botId) {
      registerParticipant(ctxMsg.replyToAuthorId, true, ctxMsg.replyToAuthorName);
    }
    for (const m of ctxMsg.mentionedUsers ?? []) {
      if (m.id !== botId) {
        registerParticipant(m.id, true, m.name);
      }
    }
  }
  for (const ctxMsg of input.channelWindow ?? []) {
    const recentForProfile = isRecentWindowMessage(ctxMsg.createdTimestamp);
    if ((!ctxMsg.isBot && ctxMsg.authorId !== botId) || isTrustedPeerContextMsg(ctxMsg)) {
      registerParticipant(ctxMsg.authorId, recentForProfile, ctxMsg.authorName);
    }
    if (ctxMsg.replyToAuthorId && ctxMsg.replyToAuthorId !== botId) {
      registerParticipant(ctxMsg.replyToAuthorId, recentForProfile, ctxMsg.replyToAuthorName);
    }
    for (const m of ctxMsg.mentionedUsers ?? []) {
      if (m.id !== botId) {
        registerParticipant(m.id, recentForProfile, m.name);
      }
    }
  }
  for (const peer of input.peerChatParticipants ?? []) {
    const peerId = peer.id.trim();
    if (peerId && peerId !== botId) {
      registerParticipant(peerId, false, ...peer.names);
    }
  }

  const vipAliases = extractVipAliases(aiCfg.userProfiles);
  const trimmedUserContent = normalizeDiscordCustomEmojis(input.userContent.trim());
  const isPeerBotAuthor = Boolean(input.isPeerBotAuthor);
  const nonSpoilerBotAttachments = input.attachments?.filter(
    (att) => !isAnySpoilerBotSelfieAttachment(att, isPeerBotAuthor),
  );
  const effectiveAttachments = filterVisionAttachments(
    nonSpoilerBotAttachments,
    trimmedUserContent,
    botId,
  );
  const hadImageCandidate = hasImageAttachmentCandidate(effectiveAttachments);
  const loadedImageEntries: LoadedImagePartEntry[] =
    aiCfg.visionEnabled && effectiveAttachments.length > 0
      ? await loadImagePartsWithMeta(effectiveAttachments, fetchFn)
      : [];
  const imageParts = loadedImageEntries.map((entry) => entry.part);

  const repliedOnlyCandidates =
    effectiveAttachments.length > 0 &&
    effectiveAttachments.every((att) => att.source === 'replied_message');
  const repliedCandidatesFromBot =
    repliedOnlyCandidates &&
    effectiveAttachments.every((att) => Boolean(botId && att.authorId === botId));

  const suppressedSpoilerSelfie =
    effectiveAttachments.length === 0 &&
    Boolean(input.attachments?.some((att) => isAnySpoilerBotSelfieAttachment(att, isPeerBotAuthor)));
  const suppressedRepliedSpoilerSelfie =
    suppressedSpoilerSelfie &&
    Boolean(input.attachments?.some((att) => isSpoilerBotSelfieAttachment(att)));

  const rawUserText =
    trimmedUserContent ||
    (imageParts.length > 0
      ? repliedCandidatesFromBot
        ? '（回复了你刚才发的图片）'
        : repliedOnlyCandidates
          ? '（回复了刚才的图片）'
          : '请看看这张图片。'
      : hadImageCandidate
        ? aiCfg.visionEnabled
          ? repliedCandidatesFromBot
            ? '（回复了你刚才发的图片，但图片体积过大或加载失败，未能读取画面）'
            : repliedOnlyCandidates
              ? '（回复了一张图片，但图片体积过大或加载失败，未能读取画面）'
              : '（发送了一张图片，但图片体积过大或加载失败，未能读取画面）'
          : repliedCandidatesFromBot
            ? '（回复了你刚才发的图片，当前未开启图片识图）'
            : repliedOnlyCandidates
              ? '（回复了一张图片，当前未开启图片识图）'
              : '（发送了一张图片，当前未开启图片识图）'
        : suppressedSpoilerSelfie
          ? suppressedRepliedSpoilerSelfie
            ? '（回复了刚才的剧透自拍图）'
            : '（发送了一张剧透自拍图）'
          : '你好');
  const sanitizeSeg = (text: string): string =>
    normalizeChatInputSegment({
      text,
      inputSanitizerEnabled,
      sanitizerMode,
      sanitizerStore,
      regexRules: effectiveRegexRules,
    });
  const normalizedUserText = sanitizeSeg(rawUserText).trim() || rawUserText;
  const effectiveUserName = normalizeName(input.userName);
  const effectiveUserHandle = input.userHandle?.trim() ? normalizeName(input.userHandle.trim()) : undefined;

  const scanTextsForLorebook: string[] = [normalizedUserText.toLowerCase(), effectiveUserName.toLowerCase()];
  const scanTextsForProfiles: string[] = [normalizedUserText.toLowerCase(), effectiveUserName.toLowerCase()];
  if (effectiveUserHandle) {
    scanTextsForLorebook.push(effectiveUserHandle.toLowerCase());
    scanTextsForProfiles.push(effectiveUserHandle.toLowerCase());
  }
  if (input.replyToAuthorName?.trim()) {
    const normReplyAuthor = normalizeName(input.replyToAuthorName).toLowerCase();
    scanTextsForLorebook.push(normReplyAuthor);
    scanTextsForProfiles.push(normReplyAuthor);
  }
  for (const m of input.mentionedUsers ?? []) {
    if (m.id !== botId) {
      const normMention = normalizeName(m.name).toLowerCase();
      scanTextsForLorebook.push(normMention);
      scanTextsForProfiles.push(normMention);
    }
  }
  const replyChainIds = new Set((input.replyChain ?? []).map((m) => m.id));
  for (const ctxMsg of [...(input.replyChain ?? []), ...(input.channelWindow ?? [])]) {
    if (ctxMsg.id === input.messageId || ctxMsg.createdTimestamp <= resetAt) continue;
    const isBotCtx = ctxMsg.isBot || ctxMsg.authorId === botId;
    const isTrustedPeerCtx =
      ctxMsg.isBot && ctxMsg.authorId !== botId && trustedPeerSet.has(ctxMsg.authorId);
    if (isBotCtx && ctxMsg.hasEmbeds) continue;
    const emojiNormCtx = normalizeDiscordCustomEmojis(stripBotMention(ctxMsg.content, botId));
    const effectiveCtxText = isBotCtx ? sanitizeBotContextContent(emojiNormCtx) : emojiNormCtx;
    if (isBotCtx && !effectiveCtxText) continue;
    const eligibleForProfileScan =
      (!isBotCtx || isTrustedPeerCtx) &&
      (replyChainIds.has(ctxMsg.id) || isRecentWindowMessage(ctxMsg.createdTimestamp));
    if (ctxMsg.authorName.trim()) {
      const normAuthor = normalizeName(ctxMsg.authorName).toLowerCase();
      scanTextsForLorebook.push(normAuthor);
      if (eligibleForProfileScan) scanTextsForProfiles.push(normAuthor);
    }
    if (effectiveCtxText?.trim()) {
      const normCtx = !isBotCtx || isTrustedPeerCtx ? sanitizeSeg(effectiveCtxText) : effectiveCtxText;
      if (normCtx.trim()) {
        const lowerCtx = normCtx.toLowerCase();
        scanTextsForLorebook.push(lowerCtx);
        if (eligibleForProfileScan) scanTextsForProfiles.push(lowerCtx);
      }
    }
  }

  for (const p of aiCfg.userProfiles) {
    const aliasLower = p.alias.trim().toLowerCase();
    if (aliasLower.length >= 2 && scanTextsForProfiles.some((txt) => txt.includes(aliasLower))) {
      activeProfileIds.add(p.userId);
    }
  }

  const activeProfiles = aiCfg.userProfiles.filter((p) => activeProfileIds.has(p.userId));
  const currentUserProfile = profileByUserId.get(input.userId);
  const speakerDesc = formatSpeakerHeaderDesc({
    currentUserName: effectiveUserName,
    currentUserHandle: effectiveUserHandle,
    currentUserProfile,
    vipAliases,
  });

  const history = mergeConversationHistory({
    replyChain: input.replyChain ?? [],
    channelWindow: input.channelWindow ?? [],
    currentMessageId: input.messageId,
    botId,
    resetAt,
    maxMessages: aiCfg.contextWindowMessages,
    timezone,
    inputRegexRules: effectiveRegexRules,
    inputSanitizerEnabled,
    sanitizerMode,
    sanitizerStore,
    userProfiles: aiCfg.userProfiles,
    trustedPeerBotIds: [...trustedPeerSet],
    referenceTimestamp: turnNowMs,
  });

  const currentSpeakerLabel = formatSpeakerLabel({
    displayName: effectiveUserName,
    profile: currentUserProfile,
    vipAliases,
  });
  let currentReplyClause = '';
  if (input.replyToAuthorId) {
    if (input.replyToAuthorId === botId) {
      currentReplyClause = ' 回复 你';
    } else {
      const replyTargetBase = normalizeName(input.replyToAuthorName || '群友');
      const replyTargetLabel = formatSpeakerLabel({
        displayName: replyTargetBase,
        profile: profileByUserId.get(input.replyToAuthorId),
        vipAliases,
      });
      currentReplyClause = ` 回复 ${replyTargetLabel}`;
    }
  }

  const nonBotMentions = (input.mentionedUsers ?? []).filter((m) => m.id !== botId);
  const mentionHintLine =
    nonBotMentions.length > 0
      ? `\n（本句点名提到：${nonBotMentions
          .map((m) => {
            const name = normalizeName(m.name);
            const label = formatSpeakerLabel({
              displayName: name,
              profile: profileByUserId.get(m.id),
              vipAliases,
            });
            return `@${label}`;
          })
          .join('、')}）`
      : '';

  const currentTs = input.messageTimestamp ?? Date.now();
  const currentMinuteTs = currentTs > 0 ? formatMinuteTimestampInTz(currentTs, timezone) : '';
  const currentTurnLine = `${currentMinuteTs ? `[${currentMinuteTs}] ` : ''}[${currentSpeakerLabel}${currentReplyClause}]: ${normalizedUserText}${mentionHintLine}`;

  // Merge trailing history user block into the final user turn so messages strictly alternate
  let combinedHistory = history;
  let formattedText = currentTurnLine;
  const lastHistory = history[history.length - 1];
  if (lastHistory && lastHistory.role === 'user' && typeof lastHistory.content === 'string') {
    combinedHistory = history.slice(0, -1);
    formattedText = [
      '【刚才频道对话】',
      lastHistory.content,
      '',
      '【当前对你说话】',
      currentTurnLine,
    ].join('\n');
  }

  let imageProvenanceHint = '';
  const repliedLoadedEntries = loadedImageEntries.filter(
    (entry) => entry.attachment.source === 'replied_message',
  );
  if (repliedLoadedEntries.length > 0) {
    const allFromSelfBot = repliedLoadedEntries.every(
      (entry) => Boolean(botId && entry.attachment.authorId === botId),
    );
    if (allFromSelfBot) {
      const allFromDrawCard = repliedLoadedEntries.every((entry) =>
        isBotDrawAttachment(entry.attachment, botId),
      );
      imageProvenanceHint = allFromDrawCard
        ? '\n（附图来源：下方图片来自被回复消息中你之前生成的绘图结果，并非当前发言人本轮新上传的图。）'
        : '\n（附图来源：下方图片是你自己在被回复的那条消息里发出的，不是当前发言人发的；请站在「这是我发出去的图」的视角自然接话，切勿误认为对方发了这张图。）';
    } else if (
      repliedLoadedEntries.every((entry) => entry.attachment.authorId === input.userId)
    ) {
      imageProvenanceHint = '\n（附图来源：下方图片来自当前发言人之前发出的被回复消息。）';
    } else {
      const firstReplied = repliedLoadedEntries[0]!.attachment;
      const refAuthorId = firstReplied.authorId ?? input.replyToAuthorId;
      const rawRefName =
        firstReplied.authorName?.trim() || input.replyToAuthorName?.trim() || '群友';
      const refAuthorBase = normalizeName(rawRefName);
      const refAuthorLabel = formatSpeakerLabel({
        displayName: refAuthorBase,
        profile: refAuthorId ? profileByUserId.get(refAuthorId) : undefined,
        vipAliases,
      });
      imageProvenanceHint = `\n（附图来源：下方图片来自被回复的「${refAuthorLabel}」发出的原消息，不是当前发言人新发的。）`;
    }
  }

  const userMessageContent: string | LlmContentPart[] =
    imageParts.length > 0
      ? [{ type: 'text', text: `${formattedText}${imageProvenanceHint}` }, ...imageParts]
      : formattedText;

  const mentionParticipants: MentionParticipant[] = [...participantNamesById.entries()].map(
    ([id, nameSet]) => ({
      id,
      names: [...nameSet],
    }),
  );

  return {
    rawUserText,
    effectiveUserName,
    speakerDesc,
    activeProfiles,
    combinedHistory,
    recentSearchContext: extractCompactRecentSearchTurns(history, 3),
    userMessageContent,
    scanCorpusLower: scanTextsForLorebook.join('\n'),
    mentionParticipants,
  };
}
