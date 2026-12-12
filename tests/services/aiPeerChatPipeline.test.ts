import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { createDefaultGuildConfig } from '../../src/config/defaults.js';
import {
  isBotSystemNoticeContent,
  mergeConversationHistory,
  prepareReplyTurnContext,
  sanitizeBotContextContent,
} from '../../src/services/ai/aiHistoryAndVision.js';
import { buildRecentRawHistoryForRisk } from '../../src/services/ai/aiReplyGenerator.js';
import { buildTurnPromptBundle } from '../../src/services/ai/aiSystemPromptBuilder.js';
import {
  cleanAiOutput,
  downgradeOutgoingPeerMentions,
} from '../../src/services/ai/aiTextAndMentions.js';
import type { DiscordAttachmentLike, RawContextMessage } from '../../src/services/ai/aiTypes.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import {
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
  type PresetPack,
} from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { compileBreaklimitMessages } from '../../src/services/aiCompiler.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';

const SELF_BOT_ID = '100000000000000001';
const PEER_BOT_ID = '100000000000000002';
const UNTRUSTED_BOT_ID = '100000000000000099';
const HUMAN_USER_ID = '200000000000000001';
const HUMAN_OTHER_ID = '200000000000000002';
const TEST_GUILD_ID = '300000000000000001';
const TEST_CHANNEL_ID = '400000000000000001';
const AUTO_SELFIE_CHANNEL_ID = '400000000000000002';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde,
]);

interface CapturedLlmBody {
  model?: string;
  messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
}

function createMockAiHarness(replyQueue: string[]): {
  db: ReturnType<typeof createDatabase>;
  guildConfigRepo: GuildConfigRepo;
  aiMemoryRepo: AiMemoryRepo;
  packStore: AiPackStore;
  aiService: AiService;
  capturedBodies: CapturedLlmBody[];
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-peer-pipeline-'));
  const db = createDatabase(':memory:');
  const guildConfigRepo = new GuildConfigRepo(db);
  const aiMemoryRepo = new AiMemoryRepo(db);
  const packStore = new AiPackStore(tmpDir);
  packStore.ensureInitialized();

  const capturedBodies: CapturedLlmBody[] = [];
  let idx = 0;

  const llmClient = new LlmClient(
    {
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'test-key',
      model: 'test-chat-model',
      fallbackModel: '',
      timeoutMs: 5000,
      maxRetries: 0,
      rateLimitMaxRetries: 0,
    },
    {
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as CapturedLlmBody;
        capturedBodies.push(body);
        const replyContent = replyQueue[Math.min(idx, replyQueue.length - 1)] ?? '好的。';
        idx += 1;
        return new Response(
          JSON.stringify({
            model: 'test-chat-model',
            choices: [
              {
                message: { role: 'assistant', content: replyContent },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  const aiService = new AiService(
    guildConfigRepo,
    aiMemoryRepo,
    llmClient,
    fetch,
    packStore,
    () => true,
    'Asia/Shanghai',
  );

  return {
    db,
    guildConfigRepo,
    aiMemoryRepo,
    packStore,
    aiService,
    capturedBodies,
    cleanup: () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('Phase 2 AI Peer Chat Pipeline', () => {
  describe('aiTextAndMentions: [PEER_END] stripping & outgoing peer mention downgrade', () => {
    it('strips [PEER_END] in cleanAiOutput regardless of casing or surrounding tags', () => {
      expect(cleanAiOutput('那今天先聊到这里吧。[PEER_END]', '星奈')).toBe(
        '那今天先聊到这里吧。',
      );
      expect(cleanAiOutput('[星奈]: 好啦各自去忙吧 [peer_end]  ', '星奈')).toBe(
        '好啦各自去忙吧',
      );
      expect(
        cleanAiOutput('先散了哦\n[MEMORY:preference: 爱喝茶]\n[PEER_END]\n[PEER_END]', '星奈'),
      ).toBe('先散了哦');
    });

    it('downgrades peer <@id> and <@!id> tags to plain @name and removes peer IDs from allowedMentionUserIds while preserving human mentions', () => {
      const peerNameById = new Map<string, string>([
        [PEER_BOT_ID, '星落'],
        ['100000000000000003', '@带前缀同伴'],
      ]);
      const result = downgradeOutgoingPeerMentions({
        text: `行啦 <@${PEER_BOT_ID}> 和 <@!100000000000000003> 还有 <@100000000000000004>，我们回 <@${HUMAN_USER_ID}> 那边吧`,
        allowedMentionUserIds: [
          PEER_BOT_ID,
          HUMAN_USER_ID,
          '100000000000000003',
          '100000000000000004',
        ],
        peerBotIds: [PEER_BOT_ID, '100000000000000003', '100000000000000004'],
        peerNameById,
      });

      expect(result.text).toBe(
        `行啦 @星落 和 @带前缀同伴 还有 @同伴，我们回 <@${HUMAN_USER_ID}> 那边吧`,
      );
      expect(result.allowedMentionUserIds).toEqual([HUMAN_USER_ID]);
    });
  });

  describe('aiHistoryAndVision: stop notices, trusted peer context, profiles, sanitization & Vision', () => {
    it('filters 🛑 peer stop notices and 🎬 peer start banners from sanitizeBotContextContent and mergeConversationHistory', () => {
      const stopNotice = '🛑 已暂停本频道的双 Bot 互聊。';
      const startBanner = '🎬 双 Bot 小剧场开始｜话题：宵夜吃啥（最多 4 轮）';
      expect(isBotSystemNoticeContent(stopNotice)).toBe(true);
      expect(sanitizeBotContextContent(stopNotice)).toBeNull();
      expect(isBotSystemNoticeContent(startBanner)).toBe(true);
      expect(sanitizeBotContextContent(startBanner)).toBeNull();

      const merged = mergeConversationHistory({
        botId: SELF_BOT_ID,
        currentMessageId: 'm_cur',
        resetAt: 0,
        maxMessages: 20,
        trustedPeerBotIds: [PEER_BOT_ID],
        replyChain: [],
        channelWindow: [
          {
            id: 'm0',
            authorId: PEER_BOT_ID,
            authorName: '星落',
            isBot: true,
            content: startBanner,
            createdTimestamp: 500,
          },
          {
            id: 'm1',
            authorId: PEER_BOT_ID,
            authorName: '星落',
            isBot: true,
            content: '今天月亮好圆呀',
            createdTimestamp: 1000,
          },
          {
            id: 'm2',
            authorId: PEER_BOT_ID,
            authorName: '星落',
            isBot: true,
            content: stopNotice,
            createdTimestamp: 2000,
          },
        ],
      });

      expect(merged).toHaveLength(1);
      expect(merged[0]?.role).toBe('user');
      expect(String(merged[0]?.content)).toContain('今天月亮好圆呀');
      expect(String(merged[0]?.content)).not.toContain('🛑');
      expect(String(merged[0]?.content)).not.toContain('🎬');
    });

    it('renders only self bot as assistant and trusted peer bots as sanitized user lines with profile labels', () => {
      const merged = mergeConversationHistory({
        botId: SELF_BOT_ID,
        currentMessageId: 'm_cur',
        resetAt: 0,
        maxMessages: 20,
        trustedPeerBotIds: [PEER_BOT_ID],
        inputSanitizerEnabled: false,
        inputRegexRules: [
          {
            id: 'r1',
            name: 'mask-secret',
            pattern: '禁忌词',
            replacement: '安全词',
            flags: 'g',
            scope: 'input',
            enabled: true,
          },
        ],
        userProfiles: [
          { userId: PEER_BOT_ID, alias: '星落', relation: 'friend', note: '同频道搭档' },
          { userId: UNTRUSTED_BOT_ID, alias: '野鸡机器人', relation: 'rival', note: '不该生效' },
        ],
        replyChain: [],
        channelWindow: [
          {
            id: 'm1',
            authorId: PEER_BOT_ID,
            authorName: '星落',
            isBot: true,
            content: '姐姐你看这个禁忌词！\n*（📷 相机还在冷却，等 5 秒再拍~）*',
            createdTimestamp: 1000,
          },
          {
            id: 'm2',
            authorId: SELF_BOT_ID,
            authorName: '星奈',
            isBot: true,
            content: '嗯，我看到了。',
            createdTimestamp: 2000,
            replyToAuthorId: PEER_BOT_ID,
            replyToAuthorName: '星落',
          },
          {
            id: 'm3',
            authorId: UNTRUSTED_BOT_ID,
            authorName: '随机Bot',
            isBot: true,
            content: '路过播报一条',
            createdTimestamp: 3000,
          },
        ],
      });

      expect(merged).toHaveLength(3);
      expect(merged[0]?.role).toBe('user');
      expect(String(merged[0]?.content)).toContain('[星落(熟人)]: 姐姐你看这个安全词！');
      expect(String(merged[0]?.content)).not.toContain('相机还在冷却');
      expect(merged[1]).toEqual({
        role: 'assistant',
        content: '[回复 星落(熟人)]: 嗯，我看到了。',
      });
      expect(merged[2]?.role).toBe('user');
      expect(String(merged[2]?.content)).toContain('[随机Bot]: 路过播报一条');
      expect(String(merged[2]?.content)).not.toContain('野鸡机器人');
    });

    it('runs builtin inputSanitizer on trusted peer bot history messages when inputSanitizerEnabled is true', () => {
      const merged = mergeConversationHistory({
        botId: SELF_BOT_ID,
        currentMessageId: 'm_cur',
        resetAt: 0,
        maxMessages: 10,
        trustedPeerBotIds: [PEER_BOT_ID],
        inputSanitizerEnabled: true,
        replyChain: [],
        channelWindow: [
          {
            id: 'm1',
            authorId: PEER_BOT_ID,
            authorName: '星落',
            isBot: true,
            content: '刚才有人在聊后入姿势',
            createdTimestamp: 1000,
          },
        ],
      });
      expect(merged).toHaveLength(1);
      expect(merged[0]?.role).toBe('user');
      expect(String(merged[0]?.content)).not.toContain('后入');
    });

    it('pre-registers peerChatParticipants without activating idle profiles, while activating active trusted peers and scanning sanitized peer text', async () => {
      const cfg = createDefaultGuildConfig(TEST_GUILD_ID);
      cfg.ai.userProfiles = [
        { userId: PEER_BOT_ID, alias: '星落', relation: 'friend', note: '亲密同伴' },
        { userId: HUMAN_OTHER_ID, alias: '阿明', relation: 'friend', note: '常客朋友' },
        { userId: UNTRUSTED_BOT_ID, alias: '陌生Bot', relation: 'rival', note: '第三方' },
      ];

      // Case 1: Idle peer in peerChatParticipants -> available for outgoing @mention, NOT bloating activeProfiles
      const idleCtx = await prepareReplyTurnContext({
        input: {
          guildId: TEST_GUILD_ID,
          channelId: TEST_CHANNEL_ID,
          userId: HUMAN_USER_ID,
          userName: '小红',
          messageId: 'm_idle',
          messageTimestamp: Date.UTC(2026, 11, 11, 12, 0, 0),
          userContent: '今天晚饭吃什么好呢？',
          trustedPeerBotIds: [PEER_BOT_ID],
          peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
          peerChatEnabledInChannel: true,
          channelWindow: [
            {
              id: 'm_untrusted',
              authorId: UNTRUSTED_BOT_ID,
              authorName: '陌生Bot',
              isBot: true,
              content: '我是第三方机器人，提到阿明也不该激活',
              createdTimestamp: Date.UTC(2026, 11, 11, 11, 59, 0),
            },
          ],
        },
        aiCfg: cfg.ai,
        botId: SELF_BOT_ID,
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [],
        fetchFn: fetch,
      });

      expect(idleCtx.mentionParticipants.some((p) => p.id === PEER_BOT_ID)).toBe(true);
      expect(idleCtx.mentionParticipants.some((p) => p.id === UNTRUSTED_BOT_ID)).toBe(false);
      expect(idleCtx.activeProfiles.some((p) => p.userId === PEER_BOT_ID)).toBe(false);
      expect(idleCtx.activeProfiles.some((p) => p.userId === HUMAN_OTHER_ID)).toBe(false);
      expect(idleCtx.activeProfiles.some((p) => p.userId === UNTRUSTED_BOT_ID)).toBe(false);

      // Case 2: Active trusted peer in recent channelWindow -> activates peer profile & alias mentions after sanitizeSeg
      const activeCtx = await prepareReplyTurnContext({
        input: {
          guildId: TEST_GUILD_ID,
          channelId: TEST_CHANNEL_ID,
          userId: HUMAN_USER_ID,
          userName: '小红',
          messageId: 'm_active',
          messageTimestamp: Date.UTC(2026, 11, 11, 12, 5, 0),
          userContent: '你们刚刚在聊什么？',
          trustedPeerBotIds: [PEER_BOT_ID],
          channelWindow: [
            {
              id: 'm_peer_recent',
              authorId: PEER_BOT_ID,
              authorName: '星落',
              isBot: true,
              content: '刚才碰到老代号一起喝咖啡了',
              createdTimestamp: Date.UTC(2026, 11, 11, 12, 4, 0),
            },
          ],
        },
        aiCfg: cfg.ai,
        botId: SELF_BOT_ID,
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [
          {
            id: 'alias-map',
            name: 'map-alias',
            pattern: '老代号',
            replacement: '阿明',
            flags: 'g',
            scope: 'input',
            enabled: true,
          },
        ],
        fetchFn: fetch,
      });

      expect(activeCtx.mentionParticipants.some((p) => p.id === PEER_BOT_ID)).toBe(true);
      expect(activeCtx.activeProfiles.some((p) => p.userId === PEER_BOT_ID)).toBe(true);
      expect(activeCtx.activeProfiles.some((p) => p.userId === HUMAN_OTHER_ID)).toBe(true);

      // Case 3: Trusted peer stop-notice or embed-only message in channelWindow must NOT activate idle profile
      const noticeOnlyCtx = await prepareReplyTurnContext({
        input: {
          guildId: TEST_GUILD_ID,
          channelId: TEST_CHANNEL_ID,
          userId: HUMAN_USER_ID,
          userName: '小红',
          messageId: 'm_notice_only',
          messageTimestamp: Date.UTC(2026, 11, 11, 12, 10, 0),
          userContent: '随便聊聊天气',
          trustedPeerBotIds: [PEER_BOT_ID],
          channelWindow: [
            {
              id: 'm_peer_stop',
              authorId: PEER_BOT_ID,
              authorName: '星落',
              isBot: true,
              content: '🛑 已暂停本频道的双 Bot 互聊。',
              createdTimestamp: Date.UTC(2026, 11, 11, 12, 9, 0),
            },
            {
              id: 'm_peer_embed',
              authorId: PEER_BOT_ID,
              authorName: '星落',
              isBot: true,
              content: '卡片消息',
              hasEmbeds: true,
              createdTimestamp: Date.UTC(2026, 11, 11, 12, 9, 30),
            },
          ],
        },
        aiCfg: cfg.ai,
        botId: SELF_BOT_ID,
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [],
        fetchFn: fetch,
      });
      expect(noticeOnlyCtx.activeProfiles.some((p) => p.userId === PEER_BOT_ID)).toBe(false);
    });

    it('blocks all SPOILER_oc-selfie attachments from peer bots while allowing non-spoiler peer images with accurate 附图来源 attribution', async () => {
      const cfg = createDefaultGuildConfig(TEST_GUILD_ID);
      cfg.ai.userProfiles = [
        { userId: PEER_BOT_ID, alias: '星落', relation: 'friend', note: '同伴' },
      ];
      const fetchedUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        fetchedUrls.push(String(input));
        return new Response(VALID_PNG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      };

      const peerSpoilerCurrent: DiscordAttachmentLike = {
        url: 'https://cdn.discordapp.com/attachments/1/2/SPOILER_oc-selfie-999.png',
        contentType: 'image/png',
        size: 120_000,
        width: 832,
        height: 1216,
        name: 'SPOILER_oc-selfie-999.png',
        source: 'current_message',
        authorId: PEER_BOT_ID,
        authorName: '星落',
        isBotAuthor: true,
      };
      const spoilerCtx = await prepareReplyTurnContext({
        input: {
          guildId: TEST_GUILD_ID,
          channelId: TEST_CHANNEL_ID,
          userId: PEER_BOT_ID,
          userName: '星落',
          messageId: 'm_spoiler_cur',
          userContent: '',
          isPeerBotAuthor: true,
          trustedPeerBotIds: [PEER_BOT_ID],
          attachments: [peerSpoilerCurrent],
        },
        aiCfg: cfg.ai,
        botId: SELF_BOT_ID,
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [],
        fetchFn: mockFetch,
      });
      expect(fetchedUrls).toHaveLength(0);
      expect(typeof spoilerCtx.userMessageContent).toBe('string');
      expect(spoilerCtx.rawUserText).not.toBe('你好');

      const peerSfwReplied: DiscordAttachmentLike = {
        url: 'https://cdn.discordapp.com/attachments/1/2/oc-selfie-101.png',
        contentType: 'image/png',
        size: 120_000,
        width: 832,
        height: 1216,
        name: 'oc-selfie-101.png',
        source: 'replied_message',
        authorId: PEER_BOT_ID,
        authorName: '星落',
        isBotAuthor: true,
      };
      const nonSpoilerCtx = await prepareReplyTurnContext({
        input: {
          guildId: TEST_GUILD_ID,
          channelId: TEST_CHANNEL_ID,
          userId: HUMAN_USER_ID,
          userName: '小红',
          messageId: 'm_sfw_rep',
          userContent: '你看星落刚拍的这张怎么样',
          replyToAuthorId: PEER_BOT_ID,
          replyToAuthorName: '星落',
          trustedPeerBotIds: [PEER_BOT_ID],
          attachments: [peerSfwReplied],
        },
        aiCfg: cfg.ai,
        botId: SELF_BOT_ID,
        resetAt: 0,
        timezone: 'Asia/Shanghai',
        effectiveRegexRules: [],
        fetchFn: mockFetch,
      });
      expect(fetchedUrls).toHaveLength(1);
      expect(Array.isArray(nonSpoilerCtx.userMessageContent)).toBe(true);
      const textPart = Array.isArray(nonSpoilerCtx.userMessageContent)
        ? (nonSpoilerCtx.userMessageContent.find((p) => p.type === 'text')?.text ?? '')
        : '';
      expect(textPart).toContain('附图来源');
      expect(textPart).toContain('星落');
    });
  });

  describe('aiSystemPromptBuilder & aiCompiler: peer prompt rules and selfie/NSFW boundaries', () => {
    it('injects dynamic peer prompt rules even when a custom preset overrides group_rules.content or omits group_rules', () => {
      const card = createBuiltinDefaultCard();
      const customOverridePreset: PresetPack = {
        ...createBuiltinDefaultPreset(),
        id: 'custom-starlight',
        prompts: createBuiltinDefaultPreset().prompts.map((b) =>
          b.slot === 'group_rules' ? { ...b, content: '## 自定义星光群聊规则\n- 顺承自然对话。' } : b,
        ),
      };
      const noGroupRulesPreset: PresetPack = {
        ...createBuiltinDefaultPreset(),
        id: 'no-group-rules',
        prompts: createBuiltinDefaultPreset().prompts.filter((b) => b.slot !== 'group_rules'),
      };

      for (const preset of [createBuiltinDefaultPreset(), customOverridePreset, noGroupRulesPreset]) {
        const compiled = compileBreaklimitMessages({
          preset,
          card,
          antiClichePromptEnabled: true,
          memoryEnabled: true,
          guildMemories: [],
          channelMemories: [],
          userMemories: [],
          currentUserName: '星落',
          speakerDesc: '星落',
          activeProfiles: [],
          combinedHistory: [],
          finalUserMessageContent: '[星落]: 咱们今天聊什么呀？',
          scanCorpusLower: '星落',
          peerChatContext: {
            peerChatEnabledInChannel: true,
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
            isPeerBotAuthor: true,
            peerTurnMeta: {
              turnIndex: 6,
              maxTurns: 6,
              isFinalTurn: true,
            },
          },
        });

        const systemText = compiled.messages
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : ''))
          .join('\n');

        expect(systemText, `preset=${preset.id}`).toContain('@星落');
        expect(systemText, `preset=${preset.id}`).toContain('[PEER_END]');
        expect(systemText, `preset=${preset.id}`).toMatch(/最后一轮|自然收尾/);
        expect(systemText, `preset=${preset.id}`).not.toContain('[MEMORY:preference:');
      }

      // Solo human turn with no peerChatContext emits no peer rules
      const soloCompiled = compileBreaklimitMessages({
        preset: createBuiltinDefaultPreset(),
        card,
        antiClichePromptEnabled: true,
        memoryEnabled: true,
        guildMemories: [],
        channelMemories: [],
        userMemories: [],
        currentUserName: '小红',
        speakerDesc: '小红',
        activeProfiles: [],
        combinedHistory: [],
        finalUserMessageContent: '[小红]: 早上好',
        scanCorpusLower: '早上好',
      });
      const soloSys = soloCompiled.messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n');
      expect(soloSys).not.toContain('[PEER_END]');
      expect(soloSys).not.toContain('同伴互动');
    });

    it('forces isAutoSelfieChannel=false and effectiveAllowNsfw=false on peer turns, and gates SFW photoRequested by allowPeerSelfie', () => {
      const h = createMockAiHarness(['好的呀']);
      try {
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          selfie: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.selfie,
            enabled: true,
            allowNsfw: true,
            autoChannelIds: [AUTO_SELFIE_CHANNEL_ID],
          },
          peerChat: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.peerChat,
            enabled: true,
            peerBotIds: [PEER_BOT_ID],
            allowPeerSelfie: true,
            configured: true,
          },
        });

        const deps = {
          guildConfigRepo: h.guildConfigRepo,
          aiMemoryRepo: h.aiMemoryRepo,
          llmClient: new LlmClient({
            baseUrl: 'https://example.invalid/v1',
            apiKey: 'k',
            model: 'test-model',
            fallbackModel: '',
            timeoutMs: 5000,
            maxRetries: 0,
            rateLimitMaxRetries: 0,
          }),
          fetchFn: fetch,
          packStore: h.packStore,
          isImageGenAvailable: () => true,
          timezone: 'Asia/Shanghai',
          debugTraces: new Map(),
        };

        // 1. Peer turn in #wa (autoChannelIds) with explicit SFW selfie request + allowPeerSelfie=true
        const sfwAllowed = buildTurnPromptBundle(deps, {
          guildId: TEST_GUILD_ID,
          channelId: AUTO_SELFIE_CHANNEL_ID,
          userId: PEER_BOT_ID,
          botId: SELF_BOT_ID,
          isPeerBotAuthor: true,
          rawUserText: '给我拍张今天的穿搭自拍看看',
          effectiveUserName: '星落',
          speakerDesc: '星落',
          activeProfiles: [],
          combinedHistory: [],
          finalUserMessageContent: '[星落]: 给我拍张今天的穿搭自拍看看',
          scanCorpusLower: '给我拍张今天的穿搭自拍看看',
        });
        expect(sfwAllowed.selfie.isAutoSelfieChannel).toBe(false);
        expect(sfwAllowed.selfie.effectiveAllowNsfw).toBe(false);
        expect(sfwAllowed.selfie.enabled).toBe(true);
        expect(sfwAllowed.selfie.photoRequested).toBe(true);

        // 2. Peer turn in #wa with NSFW selfie request -> blocked even though channel is in autoChannelIds
        const nsfwBlocked = buildTurnPromptBundle(deps, {
          guildId: TEST_GUILD_ID,
          channelId: AUTO_SELFIE_CHANNEL_ID,
          userId: PEER_BOT_ID,
          botId: SELF_BOT_ID,
          isPeerBotAuthor: true,
          rawUserText: '来张涩图看看',
          effectiveUserName: '星落',
          speakerDesc: '星落',
          activeProfiles: [],
          combinedHistory: [],
          finalUserMessageContent: '[星落]: 来张涩图看看',
          scanCorpusLower: '来张涩图看看',
        });
        expect(nsfwBlocked.selfie.isAutoSelfieChannel).toBe(false);
        expect(nsfwBlocked.selfie.effectiveAllowNsfw).toBe(false);
        expect(nsfwBlocked.selfie.blockedNsfwSelfieInNormalChannel).toBe(true);
        expect(nsfwBlocked.selfie.photoRequested).toBe(false);

        // 3. Peer turn with allowPeerSelfie=false -> even explicit SFW request is suppressed
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          peerChat: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.peerChat,
            enabled: true,
            peerBotIds: [PEER_BOT_ID],
            allowPeerSelfie: false,
            configured: true,
          },
        });
        const sfwDisabled = buildTurnPromptBundle(deps, {
          guildId: TEST_GUILD_ID,
          channelId: AUTO_SELFIE_CHANNEL_ID,
          userId: PEER_BOT_ID,
          botId: SELF_BOT_ID,
          isPeerBotAuthor: true,
          rawUserText: '给我拍张今天的穿搭自拍看看',
          effectiveUserName: '星落',
          speakerDesc: '星落',
          activeProfiles: [],
          combinedHistory: [],
          finalUserMessageContent: '[星落]: 给我拍张今天的穿搭自拍看看',
          scanCorpusLower: '给我拍张今天的穿搭自拍看看',
        });
        expect(sfwDisabled.selfie.isAutoSelfieChannel).toBe(false);
        expect(sfwDisabled.selfie.effectiveAllowNsfw).toBe(false);
        expect(sfwDisabled.selfie.photoRequested).toBe(false);
        expect(sfwDisabled.selfie.enabled).toBe(false);
      } finally {
        h.cleanup();
      }
    });
  });

  describe('aiReplyGenerator: risk role attribution, [PEER_END], final-turn downgrade, memory & selfie boundaries', () => {
    it('maps only self bot as assistant and peer/other bots as user in buildRecentRawHistoryForRisk', () => {
      const msgs: RawContextMessage[] = [
        {
          id: 'm1',
          authorId: SELF_BOT_ID,
          authorName: '星奈',
          isBot: true,
          content: '我自己的上一句',
          createdTimestamp: 1000,
        },
        {
          id: 'm2',
          authorId: PEER_BOT_ID,
          authorName: '星落',
          isBot: true,
          content: '同伴的发言',
          createdTimestamp: 2000,
        },
      ];
      const riskHistory = buildRecentRawHistoryForRisk({
        replyChain: [],
        channelWindow: msgs,
        currentMessageId: 'm3',
        botId: SELF_BOT_ID,
        resetAt: 0,
      });
      expect(riskHistory).toEqual([
        { role: 'assistant', content: '我自己的上一句' },
        { role: 'user', content: '同伴的发言' },
      ]);
    });

    it('detects [PEER_END] before stripping, downgrades peer mentions while preserving human mentions, and skips memory writes while still reading existing memories', async () => {
      const h = createMockAiHarness([
        '好啦 @星落 我们先去陪 @小红 玩吧，晚点再聊~ [MEMORY:preference: 爱吃草莓蛋糕] [PEER_END]',
      ]);
      try {
        h.aiMemoryRepo.addMemory({
          guildId: TEST_GUILD_ID,
          scopeType: 'user',
          scopeId: PEER_BOT_ID,
          category: 'relation',
          content: '星落是我的好搭档',
          createdBy: 'admin',
          maxPerScope: 20,
        });

        const res = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: TEST_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_peer_end',
            userContent: '那咱们先各自歇会儿？',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
            peerChatEnabledInChannel: true,
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
            mentionedUsers: [{ id: HUMAN_USER_ID, name: '小红' }],
            peerTurnMeta: { turnIndex: 3, maxTurns: 6, isFinalTurn: false },
          },
          SELF_BOT_ID,
        );

        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.peerEnded).toBe(true);
          expect(res.replyText).not.toContain('[PEER_END]');
          expect(res.replyText).not.toContain('[MEMORY:');
          expect(res.replyText).not.toContain(`<@${PEER_BOT_ID}>`);
          expect(res.replyText).toContain('@星落');
          expect(res.replyText).toContain(`<@${HUMAN_USER_ID}>`);
          expect(res.allowedMentionUserIds).toEqual([HUMAN_USER_ID]);
          expect(res.storedMemoryCount).toBe(0);
        }

        // Existing memory was read into LLM system prompt, and NO new memory was written
        const sentSys = (h.capturedBodies[0]?.messages ?? [])
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : ''))
          .join('\n');
        expect(sentSys).toContain('星落是我的好搭档');
        expect(
          h.aiMemoryRepo.listMemoriesChronological(TEST_GUILD_ID, 'user', PEER_BOT_ID, 20),
        ).toHaveLength(1);
      } finally {
        h.cleanup();
      }
    });

    it('sets peerEnded=true and downgrades peer mentions on isFinalTurn even without [PEER_END], while keeping live <@peerId> on non-final turns and ignoring [PEER_END] inside <think>', async () => {
      const h = createMockAiHarness([
        '<think>现在还不该输出 [PEER_END]</think>@星落 你觉得今晚玩什么？',
        '@星落 哈哈就这么说定啦，明天见！',
      ]);
      try {
        // Turn 1: non-final, [PEER_END] only inside <think> -> NOT ended, <@PEER_BOT_ID> allowed!
        const nonFinal = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: TEST_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_turn_2',
            userContent: '今晚干嘛去？',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
            peerChatEnabledInChannel: true,
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
            peerTurnMeta: { turnIndex: 2, maxTurns: 6, isFinalTurn: false },
          },
          SELF_BOT_ID,
        );
        expect(nonFinal.ok).toBe(true);
        if (nonFinal.ok) {
          expect(nonFinal.peerEnded).toBeUndefined();
          expect(nonFinal.replyText).toContain(`<@${PEER_BOT_ID}>`);
          expect(nonFinal.allowedMentionUserIds).toEqual([PEER_BOT_ID]);
        }

        // Turn 2: isFinalTurn=true without [PEER_END] -> MUST set peerEnded=true and downgrade @星落
        const finalTurn = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: TEST_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_turn_6',
            userContent: '那就明天一起打游戏吧！',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
            peerChatEnabledInChannel: true,
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
            peerTurnMeta: { turnIndex: 6, maxTurns: 6, isFinalTurn: true },
          },
          SELF_BOT_ID,
        );
        expect(finalTurn.ok).toBe(true);
        if (finalTurn.ok) {
          expect(finalTurn.peerEnded).toBe(true);
          expect(finalTurn.replyText).toContain('@星落');
          expect(finalTurn.replyText).not.toContain(`<@${PEER_BOT_ID}>`);
          expect(finalTurn.allowedMentionUserIds).toEqual([]);
        }
      } finally {
        h.cleanup();
      }
    });

    it('blocks #wa auto-selfie and R18 on peer turns end-to-end while allowing explicit SFW selfie only when allowPeerSelfie is true', async () => {
      const h = createMockAiHarness([
        '哈哈今天确实挺凉快的。',
        '不行啦，当众不发这种图。',
        '好呀，拍一张日常穿搭给你看看~',
        '现在不方便拍啦，改天吧。',
      ]);
      try {
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          selfie: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.selfie,
            enabled: true,
            allowNsfw: true,
            autoChannelIds: [AUTO_SELFIE_CHANNEL_ID],
          },
          peerChat: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.peerChat,
            enabled: true,
            peerBotIds: [PEER_BOT_ID],
            allowPeerSelfie: true,
            configured: true,
          },
        });

        // 1. Casual peer chat in #wa -> NO auto-selfie
        const casualWa = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: AUTO_SELFIE_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_wa_1',
            userContent: '今晚风挺大的呢',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
          },
          SELF_BOT_ID,
        );
        expect(casualWa.ok).toBe(true);
        if (casualWa.ok) {
          expect(casualWa.selfiePrompt).toBeUndefined();
        }

        // 2. Explicit NSFW request from peer in #wa -> NO R18 selfie
        const nsfwWa = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: AUTO_SELFIE_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_wa_2',
            userContent: '给我来张大尺度涩图看看',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
          },
          SELF_BOT_ID,
        );
        expect(nsfwWa.ok).toBe(true);
        if (nsfwWa.ok) {
          expect(nsfwWa.selfiePrompt).toBeUndefined();
        }

        // 3. Explicit SFW selfie request with allowPeerSelfie=true -> generates SFW selfie
        const sfwAllowed = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: AUTO_SELFIE_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_wa_3',
            userContent: '给我拍张今天的穿搭自拍看看',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
          },
          SELF_BOT_ID,
        );
        expect(sfwAllowed.ok).toBe(true);
        if (sfwAllowed.ok) {
          expect(sfwAllowed.selfiePrompt).toBeDefined();
          expect(sfwAllowed.selfiePrompt?.spoiler).toBe(false);
        }

        // 4. Explicit SFW selfie request with allowPeerSelfie=false -> NO selfie
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          peerChat: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.peerChat,
            enabled: true,
            peerBotIds: [PEER_BOT_ID],
            allowPeerSelfie: false,
            configured: true,
          },
        });
        const sfwBlocked = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: AUTO_SELFIE_CHANNEL_ID,
            userId: PEER_BOT_ID,
            userName: '星落',
            messageId: 'm_wa_4',
            userContent: '给我拍张今天的穿搭自拍看看',
            isPeerBotAuthor: true,
            trustedPeerBotIds: [PEER_BOT_ID],
          },
          SELF_BOT_ID,
        );
        expect(sfwBlocked.ok).toBe(true);
        if (sfwBlocked.ok) {
          expect(sfwBlocked.selfiePrompt).toBeUndefined();
        }
      } finally {
        h.cleanup();
      }
    });

    it('lets human turns actively summon a visible peer via @PeerName without bloating idle userProfiles', async () => {
      const h = createMockAiHarness(['好呀，那我叫 @星落 过来一起聊聊！']);
      try {
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          userProfiles: [
            { userId: PEER_BOT_ID, alias: '星落', relation: 'friend', note: '独占秘密备注XYZ' },
          ],
        });

        const res = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: TEST_CHANNEL_ID,
            userId: HUMAN_USER_ID,
            userName: '小红',
            messageId: 'm_summon',
            userContent: '叫你同伴出来一起聊呗',
            trustedPeerBotIds: [PEER_BOT_ID],
            peerChatEnabledInChannel: true,
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
          },
          SELF_BOT_ID,
        );

        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.replyText).toContain(`<@${PEER_BOT_ID}>`);
          expect(res.allowedMentionUserIds).toEqual([PEER_BOT_ID]);
          expect(res.peerEnded).toBeUndefined();
        }

        const sentSys = (h.capturedBodies[0]?.messages ?? [])
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : ''))
          .join('\n');
        expect(sentSys).toContain('@星落');
        // Human didn't mention 星落 by alias and peer wasn't active -> idle profile note must NOT be injected
        expect(sentSys).not.toContain('独占秘密备注XYZ');
      } finally {
        h.cleanup();
      }
    });

    it('strips stray [PEER_END] on human turns without setting peerEnded=true', async () => {
      const h = createMockAiHarness(['好的，晚安呀 [PEER_END]']);
      try {
        const res = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: TEST_CHANNEL_ID,
            userId: HUMAN_USER_ID,
            userName: '小红',
            messageId: 'm_human_stray',
            userContent: '晚安',
          },
          SELF_BOT_ID,
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.replyText).toBe('好的，晚安呀');
          expect(res.peerEnded).toBeUndefined();
        }
      } finally {
        h.cleanup();
      }
    });

    it('wires peerChatEnvDefaults into AiService constructor deps without breaking existing callers', () => {
      const h = createMockAiHarness(['好的']);
      try {
        const envDefaults = {
          enabled: true,
          peerBotIds: [PEER_BOT_ID],
          maxConsecutiveTurns: 8,
        };
        const llmClient = new LlmClient({
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'k',
          model: 'test-model',
          fallbackModel: '',
          timeoutMs: 5000,
          maxRetries: 0,
          rateLimitMaxRetries: 0,
        });
        const wired = new AiService(
          h.guildConfigRepo,
          h.aiMemoryRepo,
          llmClient,
          fetch,
          h.packStore,
          () => true,
          'Asia/Shanghai',
          undefined,
          undefined,
          undefined,
          undefined,
          envDefaults,
        );
        expect(wired.getPeerChatEnvDefaults()).toEqual(envDefaults);
        expect(h.aiService.getPeerChatEnvDefaults()).toBeUndefined();
      } finally {
        h.cleanup();
      }
    });

    it('suppresses selfie, [MEMORY:] writes, and peerEnded on isPeerTopicOpener turns even in #wa while still reading memories/profiles', async () => {
      const h = createMockAiHarness([
        '@星落 咱们聊聊今天的穿搭吧！[MEMORY:preference: 爱穿学院风] [PEER_END]',
      ]);
      try {
        h.guildConfigRepo.updateAi(TEST_GUILD_ID, {
          memoryEnabled: true,
          userProfiles: [
            { userId: HUMAN_USER_ID, alias: '小红', relation: 'friend', note: '爱看双人小剧场' },
          ],
          selfie: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.selfie,
            enabled: true,
            allowNsfw: true,
            autoChannelIds: [AUTO_SELFIE_CHANNEL_ID],
          },
          peerChat: {
            ...createDefaultGuildConfig(TEST_GUILD_ID).ai.peerChat,
            enabled: true,
            peerBotIds: [PEER_BOT_ID],
            allowPeerSelfie: true,
            configured: true,
          },
        });
        h.aiMemoryRepo.addMemory({
          guildId: TEST_GUILD_ID,
          scopeType: 'user',
          scopeId: HUMAN_USER_ID,
          category: 'preference',
          content: '喜欢聊美食话题',
          createdBy: 'admin',
          maxPerScope: 20,
        });

        const res = await h.aiService.generateReply(
          {
            guildId: TEST_GUILD_ID,
            channelId: AUTO_SELFIE_CHANNEL_ID,
            userId: HUMAN_USER_ID,
            userName: '小红',
            messageId: 'int_opener_1',
            userContent: '群友「小红」想看你和 @星落 聊聊这个话题：「给我拍张今天的穿搭自拍」。',
            mentionedUsers: [{ id: PEER_BOT_ID, name: '星落' }],
            peerChatEnabledInChannel: true,
            trustedPeerBotIds: [PEER_BOT_ID],
            peerChatParticipants: [{ id: PEER_BOT_ID, names: ['星落'] }],
            isPeerTopicOpener: true,
            peerTurnMeta: {
              turnIndex: 1,
              maxTurns: 4,
              isFinalTurn: false,
              topicHint: '给我拍张今天的穿搭自拍',
            },
          },
          SELF_BOT_ID,
        );

        expect(res.ok).toBe(true);
        // Must make ONLY 1 LLM call (NO extra resolveTurnSelfiePromptOp planner call!)
        expect(h.capturedBodies).toHaveLength(1);
        if (res.ok) {
          expect(res.selfiePrompt).toBeUndefined();
          expect(res.storedMemoryCount).toBe(0);
          expect(res.peerEnded).toBeUndefined();
          expect(res.replyText).not.toContain('[PEER_END]');
          expect(res.replyText).not.toContain('[MEMORY:');
          // Turn 1 opener must NEVER downgrade <@PEER_BOT_ID>
          expect(res.replyText).toContain(`<@${PEER_BOT_ID}>`);
          expect(res.allowedMentionUserIds).toContain(PEER_BOT_ID);
        }

        // Existing memory & profile were read, while write instruction & selfie shutter prompt were omitted
        const sentSys = (h.capturedBodies[0]?.messages ?? [])
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : ''))
          .join('\n');
        expect(sentSys).toContain('喜欢聊美食话题');
        expect(sentSys).toContain('爱看双人小剧场');
        expect(sentSys).not.toContain('[MEMORY:preference:');
        expect(sentSys).not.toContain('相机快门已就绪');

        // No new memory written to SQLite
        expect(
          h.aiMemoryRepo.listMemoriesChronological(TEST_GUILD_ID, 'user', HUMAN_USER_ID, 20),
        ).toHaveLength(1);
      } finally {
        h.cleanup();
      }
    });
  });
});
