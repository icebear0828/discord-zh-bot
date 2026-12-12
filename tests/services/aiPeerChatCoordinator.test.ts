import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultGuildConfig,
  DEFAULT_AI_CONFIG,
  DEFAULT_AI_PEER_CHAT_CONFIG,
  isPeerChatAllowedInChannel,
  resolveEffectivePeerChatConfig,
  sanitizeAiPeerChatConfig,
} from '../../src/config/defaults.js';
import { parseEnv } from '../../src/config/env.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import {
  AiPeerChatCoordinator,
  buildPeerStartNoticeText,
  computePeerTurnMeta,
  countConsecutivePeerTurns,
  DUAL_MENTION_POST_WAKE_DELAY_MS,
  findLatestPeerStartNoticeMaxTurns,
  hasPeerEndTag,
  isPeerStartNoticeContent,
  isPeerStopNoticeContent,
  parsePeerStartNoticeMaxTurns,
  PEER_END_TAG,
  PEER_START_NOTICE_PREFIX,
  PEER_STOP_NOTICE_PREFIX,
  PEER_STOP_NOTICE_TEXT,
  PEER_TURN_IDLE_GAP_MS,
  rankDualMentionBots,
  stripPeerEndTag,
} from '../../src/services/ai/aiPeerChatCoordinator.js';
import type { RawContextMessage } from '../../src/services/ai/aiTypes.js';

const BOT_A = '100000000000000001';
const BOT_B = '100000000000000002';
const BOT_C = '100000000000000003';
const OTHER_BOT = '100000000000000099';
const HUMAN_1 = '200000000000000001';
const GUILD_1 = '300000000000000001';
const CHAN_1 = '400000000000000001';
const CHAN_2 = '400000000000000002';

function makeMsg(
  overrides: Partial<RawContextMessage> & Pick<RawContextMessage, 'id' | 'authorId' | 'isBot'>,
): RawContextMessage {
  return {
    authorName: overrides.isBot ? `Bot-${overrides.authorId.slice(-2)}` : 'Human',
    content: '普通对话内容',
    createdTimestamp: 1_700_000_000_000,
    hasImages: false,
    hasEmbeds: false,
    ...overrides,
  };
}

describe('Dual-Bot Peer Chat env parsing & config resolution', () => {
  it('omits env.peerChat when none of the peer chat env vars are set', () => {
    const env = parseEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: BOT_A,
    });
    expect(env.peerChat).toBeUndefined();
  });

  it('parses AI_PEER_CHAT_ENABLED, AI_PEER_BOT_IDS, and AI_PEER_MAX_TURNS safely', () => {
    const env = parseEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: BOT_A,
      AI_PEER_CHAT_ENABLED: 'true',
      AI_PEER_BOT_IDS: ` ${BOT_A}, ${BOT_B}, invalid-id, ${BOT_C}, ${BOT_B}, 12345 `,
      AI_PEER_MAX_TURNS: '10',
    });

    expect(env.peerChat).toEqual({
      enabled: true,
      peerBotIds: [BOT_B, BOT_C],
      maxConsecutiveTurns: 10,
    });
  });

  it('clamps AI_PEER_MAX_TURNS to [1, 20], caps peerBotIds at 10, and handles invalid turns', () => {
    const ids = Array.from({ length: 14 }, (_, i) => `1000000000000001${String(i).padStart(2, '0')}`);
    const clampedHigh = parseEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: BOT_A,
      AI_PEER_CHAT_ENABLED: '1',
      AI_PEER_BOT_IDS: ids.join(','),
      AI_PEER_MAX_TURNS: '999',
    });
    expect(clampedHigh.peerChat?.peerBotIds).toHaveLength(10);
    expect(clampedHigh.peerChat?.maxConsecutiveTurns).toBe(20);

    const clampedLow = parseEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: BOT_A,
      AI_PEER_MAX_TURNS: '0',
    });
    expect(clampedLow.peerChat).toEqual({
      enabled: false,
      peerBotIds: [],
      maxConsecutiveTurns: 1,
    });

    const invalidTurns = parseEnv({
      DISCORD_TOKEN: 'test-token',
      DISCORD_CLIENT_ID: BOT_A,
      AI_PEER_CHAT_ENABLED: 'yes',
      AI_PEER_BOT_IDS: BOT_B,
      AI_PEER_MAX_TURNS: 'not-a-number',
    });
    expect(invalidTurns.peerChat).toEqual({
      enabled: true,
      peerBotIds: [BOT_B],
    });
  });

  it('attaches cloned default peerChat config to DEFAULT_AI_CONFIG and createDefaultGuildConfig', () => {
    expect(DEFAULT_AI_CONFIG.peerChat).toEqual(DEFAULT_AI_PEER_CHAT_CONFIG);
    const cfg1 = createDefaultGuildConfig(GUILD_1);
    const cfg2 = createDefaultGuildConfig(GUILD_1);
    cfg1.ai.peerChat.peerBotIds.push(BOT_B);
    expect(cfg2.ai.peerChat.peerBotIds).toEqual([]);
    expect(DEFAULT_AI_CONFIG.peerChat.peerBotIds).toEqual([]);
  });

  it('sanitizes stored AiPeerChatConfig bounds and invariants idempotently', () => {
    const sanitized = sanitizeAiPeerChatConfig({
      enabled: true,
      peerBotIds: [BOT_B, 'bad', BOT_B, BOT_C],
      maxConsecutiveTurns: 99,
      minReplyDelayMs: 9_000,
      maxReplyDelayMs: 3_000, // lower than min -> raised to min
      dualMentionWaitTimeoutMs: 500, // clamped up to 3000
      startCooldownSec: 9_999, // clamped down to 600
      allowPeerSelfie: false,
      allowedChannelIds: [CHAN_1, '', CHAN_1, 123],
      ignoredChannelIds: [CHAN_2, '  '],
      configured: true,
    });

    expect(sanitized).toEqual({
      enabled: true,
      peerBotIds: [BOT_B, BOT_C],
      maxConsecutiveTurns: 20,
      minReplyDelayMs: 9_000,
      maxReplyDelayMs: 9_000,
      dualMentionWaitTimeoutMs: 3_000,
      startCooldownSec: 600,
      allowPeerSelfie: false,
      allowedChannelIds: [CHAN_1],
      ignoredChannelIds: [CHAN_2],
      configured: true,
    });

    // Idempotent re-sanitization
    expect(sanitizeAiPeerChatConfig(sanitized)).toEqual(sanitized);
  });

  it('hydrates legacy SQLite guild_configs rows without peerChat and persists updates safely', () => {
    const db = createDatabase(':memory:');
    try {
      const repo = new GuildConfigRepo(db);
      const initial = repo.getOrCreate(GUILD_1);
      expect(initial.ai.peerChat).toEqual(DEFAULT_AI_PEER_CHAT_CONFIG);
      expect(initial.ai.peerChat.configured).toBeUndefined();

      // Simulate legacy row where ai_config_json has no peerChat key at all
      db.prepare('UPDATE guild_configs SET ai_config_json = ? WHERE guild_id = ?').run(
        JSON.stringify({ preset: 'community', personaName: '星奈' }),
        GUILD_1,
      );
      const hydrated = repo.getOrCreate(GUILD_1);
      expect(hydrated.ai.peerChat).toEqual(DEFAULT_AI_PEER_CHAT_CONFIG);
      expect(hydrated.ai.peerChat.configured).toBeUndefined();

      // Persist explicit peerChat settings with out-of-range values
      repo.updateAi(GUILD_1, {
        ...hydrated.ai,
        peerChat: {
          ...hydrated.ai.peerChat,
          enabled: true,
          peerBotIds: [BOT_B, BOT_B, 'invalid'],
          maxConsecutiveTurns: 12,
          minReplyDelayMs: 5_000,
          maxReplyDelayMs: 2_000,
          configured: true,
        },
      });
      const reloaded = repo.getOrCreate(GUILD_1);
      expect(reloaded.ai.peerChat.enabled).toBe(true);
      expect(reloaded.ai.peerChat.peerBotIds).toEqual([BOT_B]);
      expect(reloaded.ai.peerChat.maxConsecutiveTurns).toBe(12);
      expect(reloaded.ai.peerChat.minReplyDelayMs).toBe(5_000);
      expect(reloaded.ai.peerChat.maxReplyDelayMs).toBe(5_000);
      expect(reloaded.ai.peerChat.configured).toBe(true);
    } finally {
      db.close();
    }
  });

  it('merges .env defaults when guild peerChat is unconfigured, and honors explicit guild overrides', () => {
    const envDefaults = {
      enabled: true,
      peerBotIds: [BOT_A, BOT_B],
      maxConsecutiveTurns: 8,
    };

    // 1. Fresh/unconfigured guild inherits .env defaults and excludes selfBotId
    const freshCfg = createDefaultGuildConfig(GUILD_1);
    const merged = resolveEffectivePeerChatConfig(freshCfg.ai, envDefaults, BOT_A);
    expect(merged.enabled).toBe(true);
    expect(merged.peerBotIds).toEqual([BOT_B]);
    expect(merged.maxConsecutiveTurns).toBe(8);

    // 2. Guild explicitly disabled peerChat via UI (configured: true) overrides .env enabled=true
    const adminDisabled = createDefaultGuildConfig(GUILD_1);
    adminDisabled.ai.peerChat = {
      ...adminDisabled.ai.peerChat,
      enabled: false,
      peerBotIds: [BOT_B],
      configured: true,
    };
    const resolvedDisabled = resolveEffectivePeerChatConfig(adminDisabled.ai, envDefaults, BOT_A);
    expect(resolvedDisabled.enabled).toBe(false);
    expect(resolvedDisabled.maxConsecutiveTurns).toBe(6);

    // 3. Guild explicitly cleared whitelist (configured: true, peerBotIds: []) does NOT resurrect .env IDs
    const adminCleared = createDefaultGuildConfig(GUILD_1);
    adminCleared.ai.peerChat = {
      ...adminCleared.ai.peerChat,
      enabled: true,
      peerBotIds: [],
      configured: true,
    };
    const resolvedCleared = resolveEffectivePeerChatConfig(adminCleared.ai, envDefaults, BOT_A);
    expect(resolvedCleared.enabled).toBe(true);
    expect(resolvedCleared.peerBotIds).toEqual([]);

    // 4. Guild without configured flag but with custom peerBotIds preserves guild list
    const partialGuild = createDefaultGuildConfig(GUILD_1);
    partialGuild.ai.peerChat.peerBotIds = [BOT_C];
    const resolvedPartial = resolveEffectivePeerChatConfig(partialGuild.ai, envDefaults, BOT_A);
    expect(resolvedPartial.peerBotIds).toEqual([BOT_C]);

    // 5. Guild sets enabled=true with empty peerBotIds (unconfigured) while .env has default bot list
    const enabledWithEmptyIds = createDefaultGuildConfig(GUILD_1);
    enabledWithEmptyIds.ai.peerChat.enabled = true;
    const resolvedInheritIds = resolveEffectivePeerChatConfig(
      enabledWithEmptyIds.ai,
      { enabled: false, peerBotIds: [BOT_A, BOT_B] },
      BOT_A,
    );
    expect(resolvedInheritIds.enabled).toBe(true);
    expect(resolvedInheritIds.peerBotIds).toEqual([BOT_B]);

    // 6. Self bot ID is always stripped even from explicitly configured guild peerBotIds
    const withSelf = createDefaultGuildConfig(GUILD_1);
    withSelf.ai.peerChat = {
      ...withSelf.ai.peerChat,
      enabled: true,
      peerBotIds: [BOT_A, BOT_B],
      configured: true,
    };
    expect(resolveEffectivePeerChatConfig(withSelf.ai, envDefaults, BOT_A).peerBotIds).toEqual([
      BOT_B,
    ]);
  });

  it('keeps peerChat unconfigured when updating unrelated AI settings via GuildConfigRepo', () => {
    const db = createDatabase(':memory:');
    try {
      const repo = new GuildConfigRepo(db);
      const cfg = repo.getOrCreate(GUILD_1);
      repo.updateAi(GUILD_1, { ...cfg.ai, temperature: 0.72 });
      const reloaded = repo.getOrCreate(GUILD_1);
      expect(reloaded.ai.temperature).toBe(0.72);
      expect(reloaded.ai.peerChat.configured).toBeUndefined();
      const effective = resolveEffectivePeerChatConfig(
        reloaded.ai,
        { enabled: true, peerBotIds: [BOT_B], maxConsecutiveTurns: 9 },
        BOT_A,
      );
      expect(effective.enabled).toBe(true);
      expect(effective.peerBotIds).toEqual([BOT_B]);
      expect(effective.maxConsecutiveTurns).toBe(9);
    } finally {
      db.close();
    }
  });

  it('enforces AI channel rules plus optional peerChat channel allow/ignore overrides', () => {
    const cfg = createDefaultGuildConfig(GUILD_1);
    const envDefaults = { enabled: true, peerBotIds: [BOT_B] };

    // Enabled via .env, follows AI rules
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(true);

    // AI module disabled -> blocked
    cfg.modules.ai = false;
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(false);
    cfg.modules.ai = true;

    // AI ignored channel -> blocked
    cfg.ai.ignoredChannelIds = [CHAN_1];
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(false);
    cfg.ai.ignoredChannelIds = [];

    // AI allowed channel list excludes CHAN_2 -> blocked
    cfg.ai.allowedChannelIds = [CHAN_1];
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(true);
    expect(isPeerChatAllowedInChannel(cfg, CHAN_2, envDefaults, BOT_A)).toBe(false);
    cfg.ai.allowedChannelIds = [];

    // Peer-specific ignored channel blocks only that channel
    cfg.ai.peerChat.ignoredChannelIds = [CHAN_2];
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(true);
    expect(isPeerChatAllowedInChannel(cfg, CHAN_2, envDefaults, BOT_A)).toBe(false);
    cfg.ai.peerChat.ignoredChannelIds = [];

    // Peer-specific allowed channel restricts peer chat to listed channels
    cfg.ai.peerChat.allowedChannelIds = [CHAN_1];
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, envDefaults, BOT_A)).toBe(true);
    expect(isPeerChatAllowedInChannel(cfg, CHAN_2, envDefaults, BOT_A)).toBe(false);

    // Peer chat disabled -> blocked everywhere
    expect(isPeerChatAllowedInChannel(cfg, CHAN_1, undefined, BOT_A)).toBe(false);
  });
});

describe('Peer chat pure helpers: tags, stop notice, turn counting, and deterministic ranking', () => {
  it('exports PEER_END_TAG, PEER_STOP_NOTICE_PREFIX, and tag/notice helpers', () => {
    expect(PEER_END_TAG).toBe('[PEER_END]');
    expect(PEER_STOP_NOTICE_PREFIX).toBe('🛑');
    expect(PEER_STOP_NOTICE_TEXT.startsWith(PEER_STOP_NOTICE_PREFIX)).toBe(true);
    expect(PEER_TURN_IDLE_GAP_MS).toBe(10 * 60_000);
    expect(DUAL_MENTION_POST_WAKE_DELAY_MS).toBe(1_200);

    expect(isPeerStopNoticeContent('🛑 已暂停本频道的双 Bot 互聊。')).toBe(true);
    expect(isPeerStopNoticeContent('  🛑 停一下')).toBe(true);
    expect(isPeerStopNoticeContent('普通消息 🛑')).toBe(false);
    expect(isPeerStopNoticeContent('')).toBe(false);

    expect(hasPeerEndTag('那就先这样吧 [PEER_END]')).toBe(true);
    expect(hasPeerEndTag('那就先这样吧 [peer_end]')).toBe(true);
    expect(hasPeerEndTag('继续聊')).toBe(false);

    expect(stripPeerEndTag('好啦晚安！[PEER_END]\n')).toEqual({
      text: '好啦晚安！',
      peerEnded: true,
    });
    expect(stripPeerEndTag('普通回复')).toEqual({
      text: '普通回复',
      peerEnded: false,
    });

    expect(PEER_START_NOTICE_PREFIX).toBe('🎬');
    const banner = buildPeerStartNoticeText('宵夜吃烧烤还是火锅', 4);
    expect(banner.startsWith('🎬')).toBe(true);
    expect(isPeerStartNoticeContent(banner)).toBe(true);
    expect(isPeerStartNoticeContent('普通文本 🎬')).toBe(false);
    expect(isPeerStartNoticeContent('')).toBe(false);
    expect(parsePeerStartNoticeMaxTurns(banner)).toBe(4);
    // Topic containing fake turn text must NOT fool trailing anchor parser
    const spoofedTopicBanner = buildPeerStartNoticeText('假装（最多 99 轮）话题', 6);
    expect(parsePeerStartNoticeMaxTurns(spoofedTopicBanner)).toBe(6);
    expect(parsePeerStartNoticeMaxTurns('🎬 话题（最多 50 轮）')).toBe(20);
    expect(parsePeerStartNoticeMaxTurns('🎬 无轮数信息')).toBeNull();
    expect(parsePeerStartNoticeMaxTurns('普通消息（最多 4 轮）')).toBeNull();
  });

  it('counts consecutive trusted peer turns accurately across window, replyChain, and currentMessage', () => {
    const base = 1_700_000_000_000;
    const humanMsg = makeMsg({ id: '1', authorId: HUMAN_1, isBot: false, createdTimestamp: base });
    const turn1 = makeMsg({ id: '2', authorId: BOT_A, isBot: true, createdTimestamp: base + 5_000 });
    const notice = makeMsg({
      id: '3',
      authorId: BOT_A,
      isBot: true,
      content: '⚠️ 网关波动，请稍后重试。',
      createdTimestamp: base + 7_000,
    });
    const embedCard = makeMsg({
      id: '4',
      authorId: BOT_B,
      isBot: true,
      content: '',
      hasEmbeds: true,
      createdTimestamp: base + 8_000,
    });
    const thirdPartyBot = makeMsg({
      id: '5',
      authorId: OTHER_BOT,
      isBot: true,
      content: '第三方机器人广播',
      createdTimestamp: base + 9_000,
    });
    const turn2 = makeMsg({ id: '6', authorId: BOT_B, isBot: true, createdTimestamp: base + 10_000 });
    const turn3 = makeMsg({ id: '7', authorId: BOT_A, isBot: true, createdTimestamp: base + 15_000 });

    const count = countConsecutivePeerTurns({
      channelWindow: [humanMsg, turn1, notice, embedCard, thirdPartyBot, turn2],
      // Duplicate turn2 in replyChain to verify deduplication
      replyChain: [turn1, turn2],
      currentMessage: turn3,
      selfBotId: BOT_B,
      trustedPeerBotIds: [BOT_A],
    });
    expect(count).toBe(3);

    expect(computePeerTurnMeta(3, 6)).toEqual({
      limitReached: false,
      turnMeta: { turnIndex: 4, maxTurns: 6, isFinalTurn: false },
    });
    expect(computePeerTurnMeta(5, 6, '夜宵话题')).toEqual({
      limitReached: false,
      turnMeta: { turnIndex: 6, maxTurns: 6, isFinalTurn: true, topicHint: '夜宵话题' },
    });
    expect(computePeerTurnMeta(6, 6)).toEqual({
      limitReached: true,
      turnMeta: { turnIndex: 7, maxTurns: 6, isFinalTurn: true },
    });
  });

  it('stops consecutive turn count at resetAt, >10min silent gap, and 🛑 stop notice', () => {
    const base = 1_700_000_000_000;
    const oldTurn = makeMsg({ id: '10', authorId: BOT_A, isBot: true, createdTimestamp: base });
    const resetTurn = makeMsg({ id: '11', authorId: BOT_B, isBot: true, createdTimestamp: base + 20_000 });
    const newerTurn = makeMsg({ id: '12', authorId: BOT_A, isBot: true, createdTimestamp: base + 40_000 });

    // 1. resetAt boundary
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn],
        currentMessage: newerTurn,
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
        resetAt: base + 20_000,
      }),
    ).toBe(1);

    // 2. >10min silent gap (even with an ignored system notice in the middle)
    const middleNotice = makeMsg({
      id: '13',
      authorId: BOT_A,
      isBot: true,
      content: '🎵 正在播放：BGM',
      createdTimestamp: base + 6 * 60_000,
    });
    const afterGapTurn = makeMsg({
      id: '14',
      authorId: BOT_B,
      isBot: true,
      createdTimestamp: base + 11 * 60_000,
    });
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, middleNotice],
        currentMessage: afterGapTurn,
        selfBotId: BOT_A,
        trustedPeerBotIds: [BOT_B],
      }),
    ).toBe(1);

    // 3. 🛑 stop notice resets streak cleanly
    const stopNotice = makeMsg({
      id: '15',
      authorId: BOT_A,
      isBot: true,
      content: PEER_STOP_NOTICE_TEXT,
      createdTimestamp: base + 30_000,
    });
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn, stopNotice],
        currentMessage: newerTurn,
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
      }),
    ).toBe(1);

    // 4. Status inspection without currentMessage respects referenceTimestamp > 10min
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn],
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
        referenceTimestamp: base + 15 * 60_000,
      }),
    ).toBe(0);

    // 5. Image-only bot selfie counts as a turn; newer messages after currentMessage are ignored
    const imageOnlyTurn = makeMsg({
      id: '20',
      authorId: BOT_A,
      isBot: true,
      content: '',
      hasImages: true,
      createdTimestamp: base + 50_000,
    });
    const futureTurn = makeMsg({
      id: '21',
      authorId: BOT_B,
      isBot: true,
      content: '更晚的消息',
      createdTimestamp: base + 60_000,
    });
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn, newerTurn, imageOnlyTurn, futureTurn],
        currentMessage: imageOnlyTurn,
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
      }),
    ).toBe(4);

    // 6. 🎬 start notice from trusted participant acts as hard session reset boundary,
    //    while 🎬 from an untrusted third-party bot is ignored
    const startBanner = makeMsg({
      id: '25',
      authorId: BOT_A,
      isBot: true,
      content: buildPeerStartNoticeText('新一轮小剧场', 4),
      createdTimestamp: base + 55_000,
    });
    const newOpener = makeMsg({
      id: '26',
      authorId: BOT_A,
      isBot: true,
      content: '新开场白！',
      createdTimestamp: base + 56_000,
    });
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn, newerTurn, startBanner],
        currentMessage: newOpener,
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
      }),
    ).toBe(1);

    const untrustedBanner = makeMsg({
      id: '27',
      authorId: OTHER_BOT,
      isBot: true,
      content: '🎬 第三方电影播报（最多 12 轮）',
      createdTimestamp: base + 55_500,
    });
    expect(
      countConsecutivePeerTurns({
        channelWindow: [oldTurn, resetTurn, untrustedBanner],
        currentMessage: newerTurn,
        selfBotId: BOT_B,
        trustedPeerBotIds: [BOT_A],
      }),
    ).toBe(3);
  });

  it('finds latest 🎬 start notice maxTurns within active session and stops at human, 🛑, resetAt, or >10min gap', () => {
    const base = 1_700_000_000_000;
    const banner4 = makeMsg({
      id: '100',
      authorId: BOT_A,
      isBot: true,
      content: buildPeerStartNoticeText('话题A', 4),
      createdTimestamp: base,
    });
    const turn1 = makeMsg({
      id: '101',
      authorId: BOT_A,
      isBot: true,
      content: '第一句',
      createdTimestamp: base + 2_000,
    });
    const turn2 = makeMsg({
      id: '102',
      authorId: BOT_B,
      isBot: true,
      content: '第二句',
      createdTimestamp: base + 5_000,
    });

    // Active session finds 4
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1],
        replyChain: [],
        currentMessage: turn2,
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBe(4);

    // Without currentMessage still finds latest banner
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1, turn2],
        replyChain: [],
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBe(4);

    // Stops at human message
    const humanInterrupt = makeMsg({
      id: '103',
      authorId: HUMAN_1,
      isBot: false,
      content: '插句话',
      createdTimestamp: base + 6_000,
    });
    const afterHuman = makeMsg({
      id: '104',
      authorId: BOT_A,
      isBot: true,
      content: '回应群友',
      createdTimestamp: base + 8_000,
    });
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1, humanInterrupt],
        replyChain: [],
        currentMessage: afterHuman,
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBeNull();

    // Stops at resetAt
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1],
        replyChain: [],
        currentMessage: turn2,
        resetAt: base + 1_000,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBeNull();

    // Stops at 🛑 stop notice
    const stopNotice = makeMsg({
      id: '105',
      authorId: BOT_A,
      isBot: true,
      content: PEER_STOP_NOTICE_TEXT,
      createdTimestamp: base + 3_000,
    });
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1, stopNotice],
        replyChain: [],
        currentMessage: turn2,
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBeNull();

    // Stops at >10min silent gap
    const afterGap = makeMsg({
      id: '106',
      authorId: BOT_A,
      isBot: true,
      content: '很久以后',
      createdTimestamp: base + 12 * 60_000,
    });
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [banner4, turn1],
        replyChain: [],
        currentMessage: afterGap,
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBeNull();

    // Ignores untrusted third-party 🎬 banner
    const untrustedBanner = makeMsg({
      id: '107',
      authorId: OTHER_BOT,
      isBot: true,
      content: buildPeerStartNoticeText('野鸡剧场', 12),
      createdTimestamp: base + 1_000,
    });
    expect(
      findLatestPeerStartNoticeMaxTurns({
        channelWindow: [untrustedBanner, turn1],
        replyChain: [],
        currentMessage: turn2,
        resetAt: 0,
        trustedBotIds: [BOT_A, BOT_B],
      }),
    ).toBeNull();
  });

  it('ranks dual-mention bots deterministically, symmetrically, and with balanced distribution', () => {
    const r1 = rankDualMentionBots('900000000000000001', [BOT_A, BOT_B]);
    const r2 = rankDualMentionBots('900000000000000001', [BOT_B, BOT_A]);
    expect(r1).toEqual(r2);
    expect(r1).toHaveLength(2);

    // 3-bot order independence & deduplication
    const t1 = rankDualMentionBots('900000000000000002', [BOT_A, BOT_B, BOT_C, BOT_A, '  ']);
    const t2 = rankDualMentionBots('900000000000000002', [BOT_C, BOT_A, BOT_B]);
    expect(t1).toEqual(t2);
    expect(t1).toHaveLength(3);

    // Balanced distribution across 200 distinct message IDs
    let aFirstCount = 0;
    for (let i = 0; i < 200; i += 1) {
      const ranked = rankDualMentionBots(`90000000000000${String(i).padStart(4, '0')}`, [BOT_A, BOT_B]);
      if (ranked[0] === BOT_A) aFirstCount += 1;
    }
    expect(aFirstCount).toBeGreaterThan(60);
    expect(aFirstCount).toBeLessThan(140);
  });
});

describe('AiPeerChatCoordinator state machine', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits human-like delay and cancels immediately on human activity or channel stop', async () => {
    vi.useFakeTimers();
    const coord = new AiPeerChatCoordinator({ rngFn: () => 0.5 });

    // Normal completion (midpoint of 2000..4000 -> 3000ms)
    const normalPromise = coord.waitPeerReplyDelay(CHAN_1, 2_000, 4_000);
    expect(coord.getChannelStatusSnapshot(CHAN_1).activeDelayCount).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    const normalRes = await normalPromise;
    expect(normalRes.cancelled).toBe(false);
    expect(normalRes.waitedMs).toBe(3_000);
    expect(coord.getChannelStatusSnapshot(CHAN_1).activeDelayCount).toBe(0);

    // Cancelled by human activity + aborts in-flight peer turn AbortController
    const delayPromise = coord.waitPeerReplyDelay(CHAN_1, 2_000, 4_000);
    const turnHandle = coord.beginPeerTurn(CHAN_1);
    expect(turnHandle.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(500);
    const humanCancel = coord.onHumanActivity(CHAN_1);
    expect(humanCancel).toEqual({ cancelledDelays: 1, abortedTurns: 1 });
    expect(turnHandle.signal.aborted).toBe(true);
    turnHandle.release();

    const cancelledByHuman = await delayPromise;
    expect(cancelledByHuman.cancelled).toBe(true);
    expect(cancelledByHuman.reason).toBe('human_activity');

    // Cancelled by channel stop
    const stopDelayPromise = coord.waitPeerReplyDelay(CHAN_1, 2_000, 4_000);
    const stopRes = coord.triggerChannelStop(CHAN_1);
    expect(stopRes.cancelledDelays).toBe(1);
    const cancelledByStop = await stopDelayPromise;
    expect(cancelledByStop.cancelled).toBe(true);
    expect(cancelledByStop.reason).toBe('channel_stop');

    // External AbortSignal cancellation + zero-delay fast path
    const ac = new AbortController();
    const abortDelayPromise = coord.waitPeerReplyDelay(CHAN_1, 3_000, 3_000, {
      signal: ac.signal,
    });
    ac.abort();
    expect((await abortDelayPromise).reason).toBe('aborted');
    expect(coord.getChannelStatusSnapshot(CHAN_1).activeDelayCount).toBe(0);
    expect(await coord.waitPeerReplyDelay(CHAN_1, 0, 0)).toEqual({
      cancelled: false,
      waitedMs: 0,
    });
  });

  it('handles staggered dual-mention wait, peer wakeup, dedup, multi-peer wait, timeout, and stop cancel', async () => {
    vi.useFakeTimers();
    const coord = new AiPeerChatCoordinator();

    // 1. Single expected peer: dedup check while waiting + wake on matching replyToMessageId
    const wait1 = coord.registerDualMentionWait(CHAN_1, 'h-1', [BOT_A], 15_000);
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-1')).toBe(true);
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-other')).toBe(false);
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_C, 'h-1')).toBe(false);
    expect(coord.getChannelStatusSnapshot(CHAN_1).pendingDualMentionCount).toBe(1);

    // Human chatter in the channel does NOT cancel an active human-initiated dual-mention relay
    coord.onHumanActivity(CHAN_1);
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-1')).toBe(true);

    // Unrelated reply from BOT_A does NOT wake h-1
    const unrelated = coord.onPeerBotMessage(CHAN_1, BOT_A, 'h-other');
    expect(unrelated).toEqual({ matchedDualMention: false, wokenCount: 0 });
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-1')).toBe(true);

    // Matching reply from BOT_A (even if it @mentions second-mover) wakes waiter & flags matchedDualMention
    const woken = coord.onPeerBotMessage(CHAN_1, BOT_A, 'h-1');
    expect(woken).toEqual({ matchedDualMention: true, wokenCount: 1 });
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-1')).toBe(false);

    const res1 = await wait1;
    expect(res1).toEqual({
      wokeByPeer: true,
      timedOut: false,
      cancelled: false,
      respondedPeerIds: [BOT_A],
    });

    // 2. Multi-peer (3-bot) relay waits for ALL expected peers; non-reply message (undefined replyTo) also matches
    const waitMulti = coord.registerDualMentionWait(CHAN_1, 'h-2', [BOT_A, BOT_B], 15_000);
    expect(coord.onPeerBotMessage(CHAN_1, BOT_A, 'h-2')).toEqual({
      matchedDualMention: true,
      wokenCount: 0,
    });
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_B, 'h-2')).toBe(true);
    expect(coord.onPeerBotMessage(CHAN_1, BOT_B, undefined)).toEqual({
      matchedDualMention: true,
      wokenCount: 1,
    });
    expect(await waitMulti).toEqual({
      wokeByPeer: true,
      timedOut: false,
      cancelled: false,
      respondedPeerIds: [BOT_A, BOT_B],
    });

    // 3. Timeout fallback after timeoutMs cleans up pending waiter
    const waitTimeout = coord.registerDualMentionWait(CHAN_1, 'h-3', [BOT_A], 15_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await waitTimeout).toEqual({
      wokeByPeer: false,
      timedOut: true,
      cancelled: false,
      respondedPeerIds: [],
    });
    expect(coord.isPendingDualMentionForHuman(CHAN_1, BOT_A, 'h-3')).toBe(false);

    // 4. Channel stop cancels pending dual-mention wait immediately
    const waitStop = coord.registerDualMentionWait(CHAN_1, 'h-4', [BOT_A], 15_000);
    const stopInfo = coord.triggerChannelStop(CHAN_1);
    expect(stopInfo.cancelledDualMentions).toBe(1);
    expect(await waitStop).toEqual({
      wokeByPeer: false,
      timedOut: false,
      cancelled: true,
      reason: 'channel_stop',
      respondedPeerIds: [],
    });

    // 5. Empty expectedPeerIds resolves immediately
    expect(await coord.registerDualMentionWait(CHAN_1, 'h-5', [], 15_000)).toEqual({
      wokeByPeer: true,
      timedOut: false,
      cancelled: false,
      respondedPeerIds: [],
    });

    // 6. External AbortSignal and same-message replacement settle cleanly
    const dualAc = new AbortController();
    const waitAbort = coord.registerDualMentionWait(CHAN_1, 'h-6', [BOT_A], 15_000, {
      signal: dualAc.signal,
    });
    dualAc.abort();
    expect((await waitAbort).reason).toBe('aborted');

    const waitOriginal = coord.registerDualMentionWait(CHAN_1, 'h-7', [BOT_A], 15_000);
    const waitReplaced = coord.registerDualMentionWait(CHAN_1, 'h-7', [BOT_B], 15_000);
    expect((await waitOriginal).reason).toBe('replaced');
    coord.onPeerBotMessage(CHAN_1, BOT_B, 'h-7');
    expect((await waitReplaced).wokeByPeer).toBe(true);
  });

  it('manages /ai peer start turn overrides, starter tracking, cooldowns, status snapshots, and reset', async () => {
    vi.useFakeTimers();
    let now = 1_700_000_000_000;
    const coord = new AiPeerChatCoordinator({ nowFn: () => now });

    expect(coord.getEffectiveMaxTurns(CHAN_1, 6)).toBe(6);
    expect(coord.getChannelStarterUserId(CHAN_1)).toBeNull();
    expect(coord.checkStartCooldown(CHAN_1)).toEqual({
      allowed: true,
      retryAfterSec: 0,
      retryAfterMs: 0,
    });

    coord.setChannelTurnOverride(CHAN_1, 10, HUMAN_1, 60);
    expect(coord.getEffectiveMaxTurns(CHAN_1, 6)).toBe(10);
    expect(coord.getChannelStarterUserId(CHAN_1)).toBe(HUMAN_1);

    now += 25_000;
    expect(coord.checkStartCooldown(CHAN_1)).toEqual({
      allowed: false,
      retryAfterSec: 35,
      retryAfterMs: 35_000,
    });

    const snap = coord.getChannelStatusSnapshot(CHAN_1);
    expect(snap).toMatchObject({
      channelId: CHAN_1,
      overrideMaxTurns: 10,
      starterUserId: HUMAN_1,
      cooldownRemainingSec: 35,
      cooldownRemainingMs: 35_000,
    });

    // Human activity clears temporary turn override but preserves start cooldown and starter
    coord.onHumanActivity(CHAN_1);
    expect(coord.getEffectiveMaxTurns(CHAN_1, 6)).toBe(6);
    expect(coord.checkStartCooldown(CHAN_1).allowed).toBe(false);
    expect(coord.getChannelStarterUserId(CHAN_1)).toBe(HUMAN_1);

    // Channel stop clears starter & override, preserves cooldown so stop cannot bypass spam limit
    coord.triggerChannelStop(CHAN_1);
    expect(coord.getChannelStarterUserId(CHAN_1)).toBeNull();
    expect(coord.checkStartCooldown(CHAN_1).allowed).toBe(false);

    // After cooldown expires -> allowed
    now += 35_000;
    expect(coord.checkStartCooldown(CHAN_1)).toEqual({
      allowed: true,
      retryAfterSec: 0,
      retryAfterMs: 0,
    });

    // applyRemoteStartNotice updates overrideMaxTurns (clamped 1..20) without setting starter or cooldown
    coord.applyRemoteStartNotice(CHAN_2, 8);
    expect(coord.getEffectiveMaxTurns(CHAN_2, 6)).toBe(8);
    expect(coord.getChannelStarterUserId(CHAN_2)).toBeNull();
    expect(coord.checkStartCooldown(CHAN_2, 60).allowed).toBe(true);
    coord.applyRemoteStartNotice(CHAN_2, 99);
    expect(coord.getEffectiveMaxTurns(CHAN_2, 6)).toBe(20);
    coord.applyRemoteStartNotice(CHAN_2, 0);
    expect(coord.getEffectiveMaxTurns(CHAN_2, 6)).toBe(1);

    // reset() cancels active waiters and wipes all channel state
    const pendingDelay = coord.waitPeerReplyDelay(CHAN_2, 5_000, 5_000);
    const pendingDual = coord.registerDualMentionWait(CHAN_2, 'h-9', [BOT_A], 15_000);
    coord.reset();
    expect((await pendingDelay).reason).toBe('reset');
    expect((await pendingDual).reason).toBe('reset');
    expect(coord.getChannelStatusSnapshot(CHAN_1).lastStartAt).toBeNull();
    expect(coord.getChannelStatusSnapshot(CHAN_2).pendingDualMentionCount).toBe(0);
  });
});
