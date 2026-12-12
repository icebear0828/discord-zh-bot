import { createHash } from 'node:crypto';
import { AI_PEER_CHAT_MAX_TURNS, AI_PEER_CHAT_MIN_TURNS } from '../../config/defaults.js';
import type { AiPeerChatEnvConfig } from '../../config/env.js';
import { clampUnit } from '../../utils/common.js';
import type { AiPeerTurnMeta, RawContextMessage } from './aiTypes.js';

export const PEER_END_TAG = '[PEER_END]';
export const PEER_END_TAG_RE = /\[PEER_END\]/gi;
export const PEER_STOP_NOTICE_PREFIX = '🛑';
export const PEER_STOP_NOTICE_TEXT = '🛑 已暂停本频道的双 Bot 互聊。';
export const PEER_START_NOTICE_PREFIX = '🎬';
export const PEER_TURN_IDLE_GAP_MS = 10 * 60_000;
export const DUAL_MENTION_POST_WAKE_DELAY_MS = 1_200;

const PEER_IGNORED_SYSTEM_NOTICE_PREFIX_RE =
  /^(?:⚠️?|🔇|💤|ℹ️?|👋|🎵|⏭️?|⏸️?|▶️?|⏹️?|🎙️?)/u;
const MAX_TRACKED_CHANNELS = 500;

export function isPeerStopNoticeContent(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  return trimmed.startsWith(PEER_STOP_NOTICE_PREFIX);
}

export function buildPeerStartNoticeText(topic: string, maxTurns: number): string {
  const cleanTopic = topic.replace(/\s+/g, ' ').trim().slice(0, 120) || '自由闲聊';
  const safeTurns = Math.max(
    AI_PEER_CHAT_MIN_TURNS,
    Math.min(AI_PEER_CHAT_MAX_TURNS, Number.isFinite(maxTurns) ? Math.round(maxTurns) : 6),
  );
  return `${PEER_START_NOTICE_PREFIX} 双 Bot 小剧场开始｜话题：${cleanTopic}（最多 ${safeTurns} 轮）`;
}

export function isPeerStartNoticeContent(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  return trimmed.startsWith(PEER_START_NOTICE_PREFIX);
}

export function parsePeerStartNoticeMaxTurns(rawText: string): number | null {
  const trimmed = rawText.trim();
  if (!isPeerStartNoticeContent(trimmed)) return null;
  const match = trimmed.match(/[（(]最多\s*(\d+)\s*轮[）)]\s*$/u);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return Math.max(AI_PEER_CHAT_MIN_TURNS, Math.min(AI_PEER_CHAT_MAX_TURNS, parsed));
}

export function hasPeerEndTag(rawText: string): boolean {
  return /\[PEER_END\]/i.test(rawText);
}

export function stripPeerEndTag(rawText: string): { text: string; peerEnded: boolean } {
  if (!hasPeerEndTag(rawText)) {
    return { text: rawText, peerEnded: false };
  }
  const text = rawText
    .replace(PEER_END_TAG_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, peerEnded: true };
}

function isIgnoredPeerSystemNotice(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  return PEER_IGNORED_SYSTEM_NOTICE_PREFIX_RE.test(trimmed);
}

function compareContextMessagesAsc(a: RawContextMessage, b: RawContextMessage): number {
  if (a.createdTimestamp !== b.createdTimestamp) {
    return a.createdTimestamp - b.createdTimestamp;
  }
  if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) {
    try {
      const diff = BigInt(a.id) - BigInt(b.id);
      return diff < 0n ? -1 : diff > 0n ? 1 : 0;
    } catch {
      // Fallback to lexical compare
    }
  }
  return a.id.localeCompare(b.id);
}

export interface CountConsecutivePeerTurnsParams {
  channelWindow?: ReadonlyArray<RawContextMessage>;
  replyChain?: ReadonlyArray<RawContextMessage>;
  currentMessage?: RawContextMessage | null;
  selfBotId: string;
  trustedPeerBotIds: ReadonlyArray<string>;
  resetAt?: number;
  referenceTimestamp?: number;
  maxIdleGapMs?: number;
}

/**
 * Counts consecutive normal chat messages from self + trusted peer bots walking backwards
 * from `currentMessage` (or the newest channel message when `currentMessage` is omitted).
 *
 * Stops immediately on:
 * - any non-bot (human) message
 * - a `🛑` stop notice broadcast
 * - any message at or before `resetAt`
 * - any silent gap strictly greater than `maxIdleGapMs` (default 10 minutes)
 *
 * Ignores (skips without incrementing or resetting):
 * - bot system notices (`⚠️`, `🎵`, `🎙️`, etc.)
 * - bot embed cards (`hasEmbeds === true`)
 * - empty text-less/image-less bot messages
 * - untrusted third-party bots
 */
export function countConsecutivePeerTurns(params: CountConsecutivePeerTurnsParams): number {
  const {
    channelWindow = [],
    replyChain = [],
    currentMessage = null,
    selfBotId,
    trustedPeerBotIds,
    resetAt = 0,
    referenceTimestamp,
    maxIdleGapMs = PEER_TURN_IDLE_GAP_MS,
  } = params;

  const safeGapMs = Number.isFinite(maxIdleGapMs) && maxIdleGapMs >= 0 ? maxIdleGapMs : PEER_TURN_IDLE_GAP_MS;
  const byId = new Map<string, RawContextMessage>();
  for (const msg of channelWindow) {
    byId.set(msg.id, msg);
  }
  for (const msg of replyChain) {
    byId.set(msg.id, msg);
  }
  if (currentMessage) {
    byId.set(currentMessage.id, currentMessage);
  }

  if (byId.size === 0) return 0;

  const sorted = [...byId.values()].sort(compareContextMessagesAsc);
  let endIndex = sorted.length - 1;
  if (currentMessage) {
    if (resetAt > 0 && currentMessage.createdTimestamp <= resetAt) {
      return 0;
    }
    const foundIndex = sorted.findIndex((m) => m.id === currentMessage.id);
    if (foundIndex < 0) return 0;
    endIndex = foundIndex;
  }

  const newest = sorted[endIndex];
  if (!newest) return 0;

  const trustedSet = new Set<string>(trustedPeerBotIds.map((id) => id.trim()).filter(Boolean));
  let prevTimestamp = referenceTimestamp ?? newest.createdTimestamp;
  let count = 0;

  for (let i = endIndex; i >= 0; i -= 1) {
    const msg = sorted[i];
    if (!msg) continue;

    if (resetAt > 0 && msg.createdTimestamp <= resetAt) {
      break;
    }
    if (prevTimestamp - msg.createdTimestamp > safeGapMs) {
      break;
    }
    if (!msg.isBot) {
      break;
    }
    if (isPeerStopNoticeContent(msg.content)) {
      break;
    }

    const isPeerParticipant = msg.authorId === selfBotId || trustedSet.has(msg.authorId);
    if (!isPeerParticipant) {
      continue;
    }
    if (isPeerStartNoticeContent(msg.content)) {
      break;
    }
    if (msg.hasEmbeds) {
      continue;
    }
    if (isIgnoredPeerSystemNotice(msg.content)) {
      continue;
    }
    if (!msg.content.trim() && !msg.hasImages) {
      continue;
    }

    count += 1;
    prevTimestamp = msg.createdTimestamp;
  }

  return count;
}

export interface FindLatestPeerStartNoticeMaxTurnsParams {
  channelWindow?: ReadonlyArray<RawContextMessage>;
  replyChain?: ReadonlyArray<RawContextMessage>;
  currentMessage?: RawContextMessage | null;
  resetAt?: number;
  trustedBotIds: ReadonlyArray<string>;
  referenceTimestamp?: number;
  maxIdleGapMs?: number;
}

/**
 * Walks backwards within the current uninterrupted peer session (stopping at any human message,
 * `🛑` stop notice, `resetAt`, or idle gap > `maxIdleGapMs`) and returns the parsed `maxTurns`
 * from the most recent trusted `🎬` start banner, or `null` if none applies.
 */
export function findLatestPeerStartNoticeMaxTurns(
  params: FindLatestPeerStartNoticeMaxTurnsParams,
): number | null {
  const {
    channelWindow = [],
    replyChain = [],
    currentMessage = null,
    resetAt = 0,
    trustedBotIds,
    referenceTimestamp,
    maxIdleGapMs = PEER_TURN_IDLE_GAP_MS,
  } = params;

  const safeGapMs =
    Number.isFinite(maxIdleGapMs) && maxIdleGapMs >= 0 ? maxIdleGapMs : PEER_TURN_IDLE_GAP_MS;
  const byId = new Map<string, RawContextMessage>();
  for (const msg of channelWindow) {
    byId.set(msg.id, msg);
  }
  for (const msg of replyChain) {
    byId.set(msg.id, msg);
  }
  if (currentMessage) {
    byId.set(currentMessage.id, currentMessage);
  }

  if (byId.size === 0) return null;

  const sorted = [...byId.values()].sort(compareContextMessagesAsc);
  let endIndex = sorted.length - 1;
  if (currentMessage) {
    if (resetAt > 0 && currentMessage.createdTimestamp <= resetAt) {
      return null;
    }
    const foundIndex = sorted.findIndex((m) => m.id === currentMessage.id);
    if (foundIndex < 0) return null;
    endIndex = foundIndex;
  }

  const newest = sorted[endIndex];
  if (!newest) return null;

  const trustedSet = new Set<string>(trustedBotIds.map((id) => id.trim()).filter(Boolean));
  let prevTimestamp = referenceTimestamp ?? newest.createdTimestamp;

  for (let i = endIndex; i >= 0; i -= 1) {
    const msg = sorted[i];
    if (!msg) continue;

    if (resetAt > 0 && msg.createdTimestamp <= resetAt) {
      break;
    }
    if (prevTimestamp - msg.createdTimestamp > safeGapMs) {
      break;
    }
    if (!msg.isBot) {
      break;
    }
    if (isPeerStopNoticeContent(msg.content)) {
      break;
    }

    if (!trustedSet.has(msg.authorId)) {
      continue;
    }
    if (isPeerStartNoticeContent(msg.content)) {
      return parsePeerStartNoticeMaxTurns(msg.content);
    }
    if (msg.hasEmbeds) {
      continue;
    }
    if (isIgnoredPeerSystemNotice(msg.content)) {
      continue;
    }
    if (!msg.content.trim() && !msg.hasImages) {
      continue;
    }

    prevTimestamp = msg.createdTimestamp;
  }

  return null;
}

export function computePeerTurnMeta(
  consecutiveTurns: number,
  maxTurns: number,
  topicHint?: string,
): { limitReached: boolean; turnMeta: AiPeerTurnMeta } {
  const safeMax = Math.max(1, Math.floor(Number.isFinite(maxTurns) ? maxTurns : 1));
  const safeCount = Math.max(0, Math.floor(Number.isFinite(consecutiveTurns) ? consecutiveTurns : 0));
  const limitReached = safeCount >= safeMax;
  const turnIndex = safeCount + 1;
  const isFinalTurn = turnIndex >= safeMax;
  const trimmedHint = topicHint?.trim();

  return {
    limitReached,
    turnMeta: {
      turnIndex,
      maxTurns: safeMax,
      isFinalTurn,
      ...(trimmedHint ? { topicHint: trimmedHint } : {}),
    },
  };
}

/**
 * Deterministic zero-IPC ordering for bots simultaneously targeted by a human message
 * (direct multi-mention or shared role mention). Sorts by sha256(`${messageId}:${botId}`) asc.
 */
export function rankDualMentionBots(
  messageId: string,
  botIds: ReadonlyArray<string>,
): string[] {
  const seen = new Set<string>();
  const entries: Array<{ id: string; hash: string }> = [];

  for (const rawId of botIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const hash = createHash('sha256').update(`${messageId}:${id}`).digest('hex');
    entries.push({ id, hash });
  }

  entries.sort((a, b) => {
    if (a.hash < b.hash) return -1;
    if (a.hash > b.hash) return 1;
    return a.id.localeCompare(b.id);
  });

  return entries.map((entry) => entry.id);
}

export type PeerDelayCancelReason = 'human_activity' | 'channel_stop' | 'aborted' | 'reset';

export interface PeerDelayResult {
  cancelled: boolean;
  reason?: PeerDelayCancelReason;
  waitedMs: number;
}

export type DualMentionCancelReason = 'channel_stop' | 'aborted' | 'reset' | 'replaced';

export interface DualMentionWaitResult {
  wokeByPeer: boolean;
  timedOut: boolean;
  cancelled: boolean;
  reason?: DualMentionCancelReason;
  respondedPeerIds: string[];
}

export interface PeerBotMessageNotifyResult {
  matchedDualMention: boolean;
  wokenCount: number;
}

export interface PeerStartCooldownCheck {
  allowed: boolean;
  retryAfterSec: number;
  retryAfterMs: number;
}

export interface PeerTurnAbortHandle {
  signal: AbortSignal;
  generation: number;
  release: () => void;
}

export interface PeerChannelStatusSnapshot {
  channelId: string;
  generation: number;
  activeDelayCount: number;
  pendingDualMentionCount: number;
  overrideMaxTurns: number | null;
  starterUserId: string | null;
  lastStartAt: number | null;
  cooldownRemainingMs: number;
  cooldownRemainingSec: number;
  lastStoppedAt: number | null;
}

export interface AiPeerChatCoordinatorOptions {
  envDefaults?: AiPeerChatEnvConfig;
  nowFn?: () => number;
  rngFn?: () => number;
}

interface PendingDelayWaiter {
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
  resolve: (result: PeerDelayResult) => void;
}

interface PendingDualMentionWaiter {
  humanMessageId: string;
  expectedPeerIds: Set<string>;
  remainingPeerIds: Set<string>;
  respondedPeerIds: string[];
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
  resolve: (result: DualMentionWaitResult) => void;
}

interface ChannelPeerState {
  generation: number;
  activeDelayWaiters: Set<PendingDelayWaiter>;
  pendingDualMentions: Map<string, PendingDualMentionWaiter>;
  activeAbortControllers: Set<AbortController>;
  overrideMaxTurns: number | null;
  starterUserId: string | null;
  lastStartAt: number | null;
  lastStartCooldownMs: number;
  lastStoppedAt: number | null;
}

function matchesDualMentionEntry(
  entry: PendingDualMentionWaiter,
  peerBotId: string,
  replyToMessageId?: string,
): boolean {
  if (!entry.expectedPeerIds.has(peerBotId)) {
    return false;
  }
  if (replyToMessageId && replyToMessageId !== entry.humanMessageId) {
    return false;
  }
  return true;
}

export class AiPeerChatCoordinator {
  private readonly channels = new Map<string, ChannelPeerState>();
  private readonly envDefaults?: AiPeerChatEnvConfig;
  private readonly nowFn: () => number;
  private readonly rngFn: () => number;

  constructor(options: AiPeerChatCoordinatorOptions = {}) {
    this.envDefaults = options.envDefaults;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.rngFn = options.rngFn ?? (() => Math.random());
  }

  getEnvDefaults(): AiPeerChatEnvConfig | undefined {
    return this.envDefaults;
  }

  getChannelGeneration(channelId: string): number {
    return this.channels.get(channelId)?.generation ?? 0;
  }

  beginPeerTurn(channelId: string): PeerTurnAbortHandle {
    const state = this.getOrCreateChannelState(channelId);
    const controller = new AbortController();
    state.activeAbortControllers.add(controller);
    const generation = state.generation;
    return {
      signal: controller.signal,
      generation,
      release: () => {
        state.activeAbortControllers.delete(controller);
      },
    };
  }

  waitPeerReplyDelay(
    channelId: string,
    minMs: number,
    maxMs: number,
    options?: { signal?: AbortSignal },
  ): Promise<PeerDelayResult> {
    const safeMin = Math.max(0, Number.isFinite(minMs) ? Math.floor(minMs) : 0);
    const safeMax = Math.max(safeMin, Number.isFinite(maxMs) ? Math.floor(maxMs) : safeMin);

    if (options?.signal?.aborted) {
      return Promise.resolve({ cancelled: true, reason: 'aborted', waitedMs: 0 });
    }

    const delayMs =
      safeMin === safeMax
        ? safeMin
        : Math.min(safeMax, safeMin + Math.floor(clampUnit(this.rngFn()) * (safeMax - safeMin + 1)));

    if (delayMs <= 0) {
      return Promise.resolve({ cancelled: false, waitedMs: 0 });
    }

    const state = this.getOrCreateChannelState(channelId);
    const startedAt = this.nowFn();

    return new Promise<PeerDelayResult>((resolve) => {
      const settle = (result: PeerDelayResult): void => {
        if (!state.activeDelayWaiters.delete(waiter)) return;
        clearTimeout(waiter.timer);
        waiter.cleanupAbort?.();
        resolve(result);
      };

      const timer = setTimeout(() => {
        settle({ cancelled: false, waitedMs: delayMs });
      }, delayMs);

      const waiter: PendingDelayWaiter = {
        startedAt,
        timer,
        resolve: settle,
      };

      const signal = options?.signal;
      if (signal) {
        const onAbort = (): void => {
          settle({
            cancelled: true,
            reason: 'aborted',
            waitedMs: Math.max(0, this.nowFn() - startedAt),
          });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      state.activeDelayWaiters.add(waiter);
    });
  }

  onHumanActivity(channelId: string): { cancelledDelays: number; abortedTurns: number } {
    const state = this.channels.get(channelId);
    if (!state) {
      return { cancelledDelays: 0, abortedTurns: 0 };
    }
    state.generation += 1;
    state.overrideMaxTurns = null;
    const cancelledDelays = this.cancelChannelDelays(state, 'human_activity');
    const abortedTurns = this.abortChannelTurns(state);
    return { cancelledDelays, abortedTurns };
  }

  triggerChannelStop(channelId: string): {
    cancelledDelays: number;
    cancelledDualMentions: number;
    abortedTurns: number;
  } {
    const state = this.getOrCreateChannelState(channelId);
    state.generation += 1;
    state.overrideMaxTurns = null;
    state.starterUserId = null;
    state.lastStoppedAt = this.nowFn();

    const cancelledDelays = this.cancelChannelDelays(state, 'channel_stop');
    const cancelledDualMentions = this.cancelChannelDualMentions(state, 'channel_stop');
    const abortedTurns = this.abortChannelTurns(state);

    return { cancelledDelays, cancelledDualMentions, abortedTurns };
  }

  registerDualMentionWait(
    channelId: string,
    humanMessageId: string,
    expectedPeerIds: ReadonlyArray<string>,
    timeoutMs: number,
    options?: { signal?: AbortSignal },
  ): Promise<DualMentionWaitResult> {
    const cleanedPeers = [...new Set(expectedPeerIds.map((id) => id.trim()).filter(Boolean))];
    if (cleanedPeers.length === 0) {
      return Promise.resolve({
        wokeByPeer: true,
        timedOut: false,
        cancelled: false,
        respondedPeerIds: [],
      });
    }

    if (options?.signal?.aborted) {
      return Promise.resolve({
        wokeByPeer: false,
        timedOut: false,
        cancelled: true,
        reason: 'aborted',
        respondedPeerIds: [],
      });
    }

    const safeTimeoutMs = Math.max(0, Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : 0);
    const state = this.getOrCreateChannelState(channelId);

    const existing = state.pendingDualMentions.get(humanMessageId);
    if (existing) {
      existing.resolve({
        wokeByPeer: false,
        timedOut: false,
        cancelled: true,
        reason: 'replaced',
        respondedPeerIds: [...existing.respondedPeerIds],
      });
    }

    return new Promise<DualMentionWaitResult>((resolve) => {
      const settle = (result: DualMentionWaitResult): void => {
        if (state.pendingDualMentions.get(humanMessageId) !== entry) return;
        state.pendingDualMentions.delete(humanMessageId);
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        resolve(result);
      };

      const timer = setTimeout(() => {
        settle({
          wokeByPeer: false,
          timedOut: true,
          cancelled: false,
          respondedPeerIds: [...entry.respondedPeerIds],
        });
      }, safeTimeoutMs);

      const entry: PendingDualMentionWaiter = {
        humanMessageId,
        expectedPeerIds: new Set(cleanedPeers),
        remainingPeerIds: new Set(cleanedPeers),
        respondedPeerIds: [],
        timer,
        resolve: settle,
      };

      const signal = options?.signal;
      if (signal) {
        const onAbort = (): void => {
          settle({
            wokeByPeer: false,
            timedOut: false,
            cancelled: true,
            reason: 'aborted',
            respondedPeerIds: [...entry.respondedPeerIds],
          });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      state.pendingDualMentions.set(humanMessageId, entry);
    });
  }

  isPendingDualMentionForHuman(
    channelId: string,
    peerBotId: string,
    replyToMessageId?: string,
  ): boolean {
    const state = this.channels.get(channelId);
    if (!state || state.pendingDualMentions.size === 0) {
      return false;
    }
    const cleanPeerId = peerBotId.trim();
    if (!cleanPeerId) return false;
    for (const entry of state.pendingDualMentions.values()) {
      if (matchesDualMentionEntry(entry, cleanPeerId, replyToMessageId)) {
        return true;
      }
    }
    return false;
  }

  onPeerBotMessage(
    channelId: string,
    peerBotId: string,
    replyToMessageId?: string,
  ): PeerBotMessageNotifyResult {
    const state = this.channels.get(channelId);
    if (!state || state.pendingDualMentions.size === 0) {
      return { matchedDualMention: false, wokenCount: 0 };
    }
    const cleanPeerId = peerBotId.trim();
    if (!cleanPeerId) {
      return { matchedDualMention: false, wokenCount: 0 };
    }

    let matchedDualMention = false;
    let wokenCount = 0;

    for (const entry of [...state.pendingDualMentions.values()]) {
      if (!matchesDualMentionEntry(entry, cleanPeerId, replyToMessageId)) {
        continue;
      }
      matchedDualMention = true;
      if (entry.remainingPeerIds.delete(cleanPeerId)) {
        entry.respondedPeerIds.push(cleanPeerId);
      }
      if (entry.remainingPeerIds.size === 0) {
        wokenCount += 1;
        entry.resolve({
          wokeByPeer: true,
          timedOut: false,
          cancelled: false,
          respondedPeerIds: [...entry.respondedPeerIds],
        });
      }
    }

    return { matchedDualMention, wokenCount };
  }

  setChannelTurnOverride(
    channelId: string,
    maxTurns: number | undefined,
    starterUserId: string,
    cooldownSec: number,
  ): void {
    const state = this.getOrCreateChannelState(channelId);
    if (typeof maxTurns === 'number' && Number.isFinite(maxTurns)) {
      state.overrideMaxTurns = Math.max(
        AI_PEER_CHAT_MIN_TURNS,
        Math.min(AI_PEER_CHAT_MAX_TURNS, Math.round(maxTurns)),
      );
    } else {
      state.overrideMaxTurns = null;
    }
    state.starterUserId = starterUserId.trim() || null;
    state.lastStartAt = this.nowFn();
    state.lastStartCooldownMs =
      Number.isFinite(cooldownSec) && cooldownSec > 0 ? Math.round(cooldownSec * 1000) : 0;
  }

  clearChannelTurnOverride(channelId: string): void {
    const state = this.channels.get(channelId);
    if (!state) return;
    state.overrideMaxTurns = null;
  }

  applyRemoteStartNotice(channelId: string, maxTurns: number): void {
    if (!Number.isFinite(maxTurns)) return;
    const state = this.getOrCreateChannelState(channelId);
    state.overrideMaxTurns = Math.max(
      AI_PEER_CHAT_MIN_TURNS,
      Math.min(AI_PEER_CHAT_MAX_TURNS, Math.round(maxTurns)),
    );
  }

  getEffectiveMaxTurns(channelId: string, defaultMaxTurns: number): number {
    const safeDefault = Math.max(
      AI_PEER_CHAT_MIN_TURNS,
      Math.min(
        AI_PEER_CHAT_MAX_TURNS,
        Number.isFinite(defaultMaxTurns) ? Math.round(defaultMaxTurns) : 6,
      ),
    );
    const override = this.channels.get(channelId)?.overrideMaxTurns;
    return override ?? safeDefault;
  }

  checkStartCooldown(channelId: string, cooldownSec?: number): PeerStartCooldownCheck {
    const state = this.channels.get(channelId);
    if (!state || state.lastStartAt === null) {
      return { allowed: true, retryAfterSec: 0, retryAfterMs: 0 };
    }
    const effectiveCooldownMs =
      cooldownSec !== undefined
        ? Number.isFinite(cooldownSec) && cooldownSec > 0
          ? Math.round(cooldownSec * 1000)
          : 0
        : state.lastStartCooldownMs;
    if (effectiveCooldownMs <= 0) {
      return { allowed: true, retryAfterSec: 0, retryAfterMs: 0 };
    }
    const elapsedMs = Math.max(0, this.nowFn() - state.lastStartAt);
    if (elapsedMs >= effectiveCooldownMs) {
      return { allowed: true, retryAfterSec: 0, retryAfterMs: 0 };
    }
    const retryAfterMs = effectiveCooldownMs - elapsedMs;
    return {
      allowed: false,
      retryAfterMs,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
    };
  }

  getChannelStarterUserId(channelId: string): string | null {
    return this.channels.get(channelId)?.starterUserId ?? null;
  }

  getChannelStatusSnapshot(channelId: string, cooldownSec?: number): PeerChannelStatusSnapshot {
    const state = this.channels.get(channelId);
    const cooldown = this.checkStartCooldown(channelId, cooldownSec);
    return {
      channelId,
      generation: state?.generation ?? 0,
      activeDelayCount: state?.activeDelayWaiters.size ?? 0,
      pendingDualMentionCount: state?.pendingDualMentions.size ?? 0,
      overrideMaxTurns: state?.overrideMaxTurns ?? null,
      starterUserId: state?.starterUserId ?? null,
      lastStartAt: state?.lastStartAt ?? null,
      cooldownRemainingMs: cooldown.retryAfterMs,
      cooldownRemainingSec: cooldown.retryAfterSec,
      lastStoppedAt: state?.lastStoppedAt ?? null,
    };
  }

  reset(): void {
    for (const state of this.channels.values()) {
      this.cancelChannelDelays(state, 'reset');
      this.cancelChannelDualMentions(state, 'reset');
      this.abortChannelTurns(state);
    }
    this.channels.clear();
  }

  private getOrCreateChannelState(channelId: string): ChannelPeerState {
    let state = this.channels.get(channelId);
    if (!state) {
      if (this.channels.size >= MAX_TRACKED_CHANNELS) {
        this.pruneIdleChannels();
      }
      state = {
        generation: 0,
        activeDelayWaiters: new Set(),
        pendingDualMentions: new Map(),
        activeAbortControllers: new Set(),
        overrideMaxTurns: null,
        starterUserId: null,
        lastStartAt: null,
        lastStartCooldownMs: 0,
        lastStoppedAt: null,
      };
      this.channels.set(channelId, state);
    }
    return state;
  }

  private pruneIdleChannels(): void {
    const now = this.nowFn();
    for (const [channelId, state] of this.channels.entries()) {
      const cooldownActive =
        state.lastStartAt !== null &&
        state.lastStartCooldownMs > 0 &&
        now - state.lastStartAt < state.lastStartCooldownMs;
      if (
        state.activeDelayWaiters.size === 0 &&
        state.pendingDualMentions.size === 0 &&
        state.activeAbortControllers.size === 0 &&
        state.overrideMaxTurns === null &&
        state.starterUserId === null &&
        !cooldownActive
      ) {
        this.channels.delete(channelId);
      }
    }
  }

  private cancelChannelDelays(state: ChannelPeerState, reason: PeerDelayCancelReason): number {
    const waiters = [...state.activeDelayWaiters];
    const now = this.nowFn();
    for (const waiter of waiters) {
      waiter.resolve({
        cancelled: true,
        reason,
        waitedMs: Math.max(0, now - waiter.startedAt),
      });
    }
    return waiters.length;
  }

  private cancelChannelDualMentions(
    state: ChannelPeerState,
    reason: DualMentionCancelReason,
  ): number {
    const entries = [...state.pendingDualMentions.values()];
    for (const entry of entries) {
      entry.resolve({
        wokeByPeer: false,
        timedOut: false,
        cancelled: true,
        reason,
        respondedPeerIds: [...entry.respondedPeerIds],
      });
    }
    return entries.length;
  }

  private abortChannelTurns(state: ChannelPeerState): number {
    const controllers = [...state.activeAbortControllers];
    state.activeAbortControllers.clear();
    for (const controller of controllers) {
      if (!controller.signal.aborted) {
        controller.abort();
      }
    }
    return controllers.length;
  }
}
