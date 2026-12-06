import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChannelSelectMenuInteraction, Client, Message } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { CreditLoanRepo } from '../../src/db/repositories/creditLoanRepo.js';
import { FunRepo } from '../../src/db/repositories/funRepo.js';
import { GiveawayRepo } from '../../src/db/repositories/giveawayRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { ImageRepo } from '../../src/db/repositories/imageRepo.js';
import { InviteRepo } from '../../src/db/repositories/inviteRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { RedPacketRepo } from '../../src/db/repositories/redPacketRepo.js';
import { RolePanelRepo } from '../../src/db/repositories/rolePanelRepo.js';
import { RpgRepo } from '../../src/db/repositories/rpgRepo.js';
import { ShopRepo } from '../../src/db/repositories/shopRepo.js';
import { SocialPetRepo } from '../../src/db/repositories/socialPetRepo.js';
import { TicketRepo } from '../../src/db/repositories/ticketRepo.js';
import { WorldEventRepo } from '../../src/db/repositories/worldEventRepo.js';
import { handleMessageCreate, resetAiRuntimeGuards } from '../../src/events/messageCreate.js';
import { tryHandleAiMenuChannelSelect } from '../../src/interactions/aiMenu/aiChannelAndUserSelects.js';
import {
  AiOcPresetStore,
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
  resetPoseRotationState,
  sanitizeStoredAiSelfieConfig,
  type AiOcProfile,
  type OcOutfitPreset,
} from '../../src/services/aiOcSelfie.js';
import { AiPackStore } from '../../src/services/aiPackStore.js';
import { AiService } from '../../src/services/aiService.js';
import { BlackjackManager } from '../../src/services/blackjackService.js';
import { ChaosService } from '../../src/services/chaosService.js';
import { CreditLoanService } from '../../src/services/creditLoanService.js';
import { EconomyService } from '../../src/services/economyService.js';
import { FunService } from '../../src/services/funService.js';
import { GiveawayService } from '../../src/services/giveawayService.js';
import { ImageClient } from '../../src/services/imageClient.js';
import { ImageService } from '../../src/services/imageService.js';
import { InviteService } from '../../src/services/inviteService.js';
import { LevelingService } from '../../src/services/levelingService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { MultiplayerService } from '../../src/services/multiplayerService.js';
import { RolePanelService } from '../../src/services/rolePanelService.js';
import { RpgService } from '../../src/services/rpgService.js';
import { ShopService } from '../../src/services/shopService.js';
import { SocialPetService } from '../../src/services/socialPetService.js';
import { TicketService } from '../../src/services/ticketService.js';
import { WorldEventService } from '../../src/services/worldEventService.js';
import { buildMenuMessage } from '../../src/ui/menuBuilder.js';
import type { AppContext } from '../../src/ui/embeds.js';

const TINY_PNG_B64 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
).toString('base64');

const SAMPLE_OUTFIT: OcOutfitPreset = {
  id: 'cozy_lounge',
  name: '🛋️ 暖杏绯丝慵懒居家服',
  summaryZh: '酒红真丝吊带、宽松针织长开衫与真丝家居短裤赤足',
  ootdEligible: true,
  costumePortrait: 'crimson silk camisole, cream knit cardigan,',
  costumeUpper: 'crimson silk camisole, cream knit cardigan, crimson silk lounge shorts,',
  costumeFull:
    'crimson silk camisole, cream knit cardigan, crimson silk lounge shorts, bare legs, bare feet,',
  silhouetteGuard: '-1.2::shoes, boots::,',
};

const SAMPLE_OC: AiOcProfile = {
  id: 'crimson_camellia',
  name: '🌺 红椿金樱和风少女',
  description: '测试自设',
  visualSummaryZh: '银白微粉长发、赤红眼眸',
  appearance:
    'girl, very long silver-white hair, bright crimson-red eyes, fair skin, slender figure,',
  costumePortrait: SAMPLE_OUTFIT.costumePortrait,
  costumeUpper: SAMPLE_OUTFIT.costumeUpper,
  costumeFull: SAMPLE_OUTFIT.costumeFull,
  costumeNsfw:
    'five-petal gold blossom clasp at throat, delicate crimson ribbon wristlets, completely nude torso and hips, topless, bare breasts, pink nipples, bottomless, bare hips, pussy, pink pussy, hairless, no bra, no panties, white thighhighs with crimson ribbon bows,',
  silhouetteGuard: SAMPLE_OUTFIT.silhouetteGuard,
  defaultThemeHint: 'cozy sunlit bedroom, warm morning light',
  outfits: [SAMPLE_OUTFIT],
};

function createTestAppCtx(params: {
  llmReplies: string[];
  packStore?: AiPackStore;
}): { ctx: AppContext; getLlmCallCount: () => number; getImageCalls: () => Array<Record<string, unknown>> } {
  const db = createDatabase(':memory:');
  const guildConfig = new GuildConfigRepo(db);
  const profile = new ProfileRepo(db);
  const shop = new ShopRepo(db);
  const fun = new FunRepo(db);
  const ticket = new TicketRepo(db);
  const giveaway = new GiveawayRepo(db);
  const invite = new InviteRepo(db);
  const rolePanel = new RolePanelRepo(db);
  const redPacket = new RedPacketRepo(db);
  const chaos = new ChaosRepo(db);
  const worldEvent = new WorldEventRepo(db);
  const socialPet = new SocialPetRepo(db);
  const aiMemory = new AiMemoryRepo(db);
  const creditLoanRepo = new CreditLoanRepo(db);
  const rpgRepo = new RpgRepo(db);
  const imageRepo = new ImageRepo(db);

  let llmCallIdx = 0;
  const llmClient = new LlmClient(
    { baseUrl: 'https://llm.local/v1', apiKey: 'sk-llm', model: 'demo-llm', timeoutMs: 5000 },
    {
      fetchFn: async () => {
        const reply =
          params.llmReplies[Math.min(llmCallIdx, params.llmReplies.length - 1)] ?? '嗯~';
        llmCallIdx++;
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: reply } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  const imageCalls: Array<Record<string, unknown>> = [];
  const imageClient = new ImageClient(
    {
      baseUrl: 'https://img.local/v1',
      apiKey: 'sk-img',
      model: 'nai/nai-diffusion-5-full',
      timeoutMs: 10_000,
      maxRetries: 0,
    },
    {
      fetchFn: async (_url, init) => {
        imageCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );

  const creditLoan = new CreditLoanService(
    db,
    guildConfig,
    profile,
    creditLoanRepo,
    'Asia/Shanghai',
    chaos,
  );
  const rpg = new RpgService(db, rpgRepo, profile, {
    timezone: 'Asia/Shanghai',
    guildConfigRepo: guildConfig,
    socialPetRepo: socialPet,
  });
  const imageService = new ImageService(guildConfig, imageRepo, imageClient);
  const aiService = new AiService(
    guildConfig,
    aiMemory,
    llmClient,
    fetch,
    params.packStore,
    () => imageService.isConfigured(),
    'Asia/Shanghai',
  );

  const ctx: AppContext = {
    db,
    timezone: 'Asia/Shanghai',
    repos: {
      guildConfig,
      profile,
      shop,
      fun,
      ticket,
      giveaway,
      invite,
      rolePanel,
      redPacket,
      chaos,
      worldEvent,
      socialPet,
      aiMemory,
      creditLoan: creditLoanRepo,
      rpg: rpgRepo,
      image: imageRepo,
    },
    services: {
      leveling: new LevelingService(guildConfig, profile, invite, creditLoan, rpg),
      economy: new EconomyService(db, guildConfig, profile, 'Asia/Shanghai', chaos, creditLoan),
      blackjack: new BlackjackManager(db, profile, undefined, creditLoan),
      shop: new ShopService(db, profile, shop, {
        guildConfigRepo: guildConfig,
        chaosRepo: chaos,
        socialPetRepo: socialPet,
        creditLoanService: creditLoan,
        timezone: 'Asia/Shanghai',
      }),
      fun: new FunService(db, profile, shop, fun, 'Asia/Shanghai'),
      ticket: new TicketService(guildConfig, ticket, db),
      giveaway: new GiveawayService(giveaway),
      invite: new InviteService(invite),
      rolePanel: new RolePanelService(rolePanel),
      multiplayer: new MultiplayerService(db, profile, redPacket, chaos, undefined, creditLoan),
      chaos: new ChaosService(db, guildConfig, profile, chaos, creditLoan),
      worldEvent: new WorldEventService(
        db,
        guildConfig,
        profile,
        worldEvent,
        socialPet,
        creditLoan,
      ),
      socialPet: new SocialPetService(
        db,
        guildConfig,
        profile,
        shop,
        socialPet,
        'Asia/Shanghai',
        creditLoan,
      ),
      ai: aiService,
      image: imageService,
      creditLoan,
      rpg,
    },
  };

  return {
    ctx,
    getLlmCallCount: () => llmCallIdx,
    getImageCalls: () => imageCalls,
  };
}

describe('NAI V5 anti-thigh-crop guardrails & #文爱区 auto-selfie channel mode', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetAiRuntimeGuards();
    resetPoseRotationState();
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop();
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('prevents mid-thigh crops (#397), sleeve crotch-obstruction (#396), and triggers on "下半身呢" follow-ups', async () => {
    // 1. Follow-up complaints "下半身呢" / "腿呢" / "批呢" trigger reshoot immediately
    expect(hasExplicitSelfieRequest('下半身呢', '涩图呢，无图言屌.')).toBe(true);
    expect(hasExplicitSelfieRequest('腿呢', '来张涩图')).toBe(true);
    expect(hasExplicitSelfieRequest('批呢', '来张涩图')).toBe(true);

    const lowerFollowupSpec = inferOcSelfieSpecFromTurn({
      oc: SAMPLE_OC,
      activeOutfit: SAMPLE_OUTFIT,
      userContent: '下半身呢',
      previousSameUserTurn: '涩图呢，无图言屌.',
      assistantReply: '这次把手拿开，膝盖往两边分开让你看个够~',
      allowNsfw: true,
    });
    expect(lowerFollowupSpec?.framing).toBe('full');
    expect(lowerFollowupSpec?.nsfw).toBe(true);

    // 2. Slang "涩图呢，无图言屌." & "图来，涩图发我" skip Sidecar Shot Planner (1 LLM call) and compile weighted head-to-toe full body + UC anti-crop
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anti-crop-selfie-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 2, profiles: [SAMPLE_OC] }),
      'utf8',
    );

    const { ctx, getLlmCallCount } = createTestAppCtx({
      llmReplies: ['这不就拍给你看了嘛，只留着红绳结跪坐在床单上~'],
      packStore,
    });
    try {
      const res = await ctx.services.ai.generateReply(
        {
          guildId: 'g1',
          channelId: 'c_normal',
          userId: 'u_vip',
          userName: '冰哥',
          messageId: 'm_396',
          userContent: '涩图呢，无图言屌.',
        },
        'bot-1',
      );
      expect(res.ok).toBe(true);
      expect(getLlmCallCount()).toBe(1);
      if (res.ok && res.selfiePrompt) {
        expect(res.selfiePrompt.framing).toBe('full');
        expect(res.selfiePrompt.aspectRatio).toBe('2:3');
        // Must NOT pick standing leg-hold poses that zoom into mid-thigh crop
        expect(res.selfiePrompt.poseId).not.toBe('full_sexy_p008');
        expect(res.selfiePrompt.poseId).not.toBe('full_sexy_p012');
        // Weighted head-to-toe framing + spread/open pussy without thigh-clamping `cleft of venus`
        expect(res.selfiePrompt.prompt).toContain('1.3::full body, head to toe::');
        expect(res.selfiePrompt.prompt).toContain('open pussy');
        expect(res.selfiePrompt.prompt).not.toContain('cleft of venus');
        expect(res.selfiePrompt.prompt).toContain('covering crotch');
        expect(res.selfiePrompt.prompt).toContain('cropped legs, cropped feet');
        expect(res.selfiePrompt.negativePrompt).toContain('cowboy shot, upper body');
      }

      // Local oc-presets.json must not put baggy detached sleeves in costumeNsfw
      const realPresetsPath = path.resolve(process.cwd(), 'data/ai-packs/oc-presets.json');
      if (fs.existsSync(realPresetsPath)) {
        const store = new AiOcPresetStore(realPresetsPath);
        for (const p of store.listProfiles()) {
          expect(p.costumeNsfw ?? '').not.toMatch(/detached\s+white\s+(?:lace\s+)?(?:sleeves|cuffs)/i);
          expect(p.costumeNsfw ?? '').not.toContain('cleft of venus');
        }
      }
    } finally {
      ctx.db.close();
    }
  });

  it('auto-attaches context-matched illustrations on every reply in #文爱区 (autoChannelIds), bypasses cooldown, honors negation, and supports admin channel select', async () => {
    const sanitized = sanitizeStoredAiSelfieConfig({
      enabled: true,
      autoChannelIds: ['1575931278866518036', '1575931278866518036', ''],
    });
    expect(sanitized.autoChannelIds).toEqual(['1575931278866518036']);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenai-auto-selfie-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 2, profiles: [SAMPLE_OC] }),
      'utf8',
    );

    const { ctx, getLlmCallCount, getImageCalls } = createTestAppCtx({
      llmReplies: [
        '刚洗完澡窝在窗边吹风呢，等你过来陪我聊聊天呀~',
        '哼，为了哄哥开心，我把身上的真丝吊带和短裤全都褪了个干干净净站在床边给你看~',
        '我脸颊烫得厉害，手指抓着你的肩膀，裹着黑丝的膝盖撑在身侧床垫上，顺着你的意思自己慢慢晃起腰来~',
        '好呀，那我就不配图只跟你说悄悄话啦~',
      ],
      packStore,
    });

    try {
      // Configure autoChannelIds via admin channel select handler
      const updateMock = vi.fn(async () => undefined);
      const fakeChanSelect = {
        values: ['wenai-chan'],
        update: updateMock,
      } as unknown as ChannelSelectMenuInteraction;

      const handled = await tryHandleAiMenuChannelSelect(
        fakeChanSelect,
        ctx,
        'g1',
        { userId: 'admin-1', displayName: 'Admin', isAdmin: true },
        ['menu', 'chan', 'admin_ai_selfie_auto'],
      );
      expect(handled).toBe(true);
      expect(ctx.repos.guildConfig.getOrCreate('g1').ai.selfie.autoChannelIds).toEqual([
        'wenai-chan',
      ]);

      const selfieAdminView = buildMenuMessage(
        ctx,
        'g1',
        { userId: 'admin-1', displayName: 'Admin', isAdmin: true },
        { page: 'admin_ai', tab: 'selfie' },
      );
      expect(selfieAdminView.components.length).toBeLessThanOrEqual(5);
      expect(selfieAdminView.embeds[0]?.toJSON().description).toContain('<#wenai-chan>');

      // Pin server & selfie overrides to V4.5 to prove #文爱区 STILL locks strictly to NAI V5 Full!
      const preImgCfg = ctx.repos.guildConfig.getOrCreate('g1').imageGen;
      ctx.repos.guildConfig.updateImageGen('g1', {
        ...preImgCfg,
        modelOverride: 'nai/nai-diffusion-4-5-full',
      });
      // Set strict 60s cooldown so we prove #文爱区 bypasses cooldown for non-admin members!
      const cfg = ctx.repos.guildConfig.getOrCreate('g1');
      ctx.repos.guildConfig.updateAi('g1', {
        ...cfg.ai,
        freeChatChannelIds: ['wenai-chan'],
        selfie: {
          ...cfg.ai.selfie,
          modelOverride: 'nai/nai-diffusion-4-5-full',
          cooldownSec: 60,
          allowNsfw: true,
          autoChannelIds: ['wenai-chan'],
        },
      });

      const fakeClient = { user: { id: 'bot-1' } } as unknown as Client;
      const sendWenaiMsg = async (id: string, content: string, tsOffsetMs: number) => {
        resetAiRuntimeGuards();
        const replyFn = vi.fn(async () => undefined);
        await handleMessageCreate(
          fakeClient,
          {
            id,
            channelId: 'wenai-chan',
            content,
            createdTimestamp: 1_700_000_000_000 + tsOffsetMs,
            author: { id: 'u_member', bot: false, username: 'member1' },
            member: { displayName: '普通群友' },
            guild: { id: 'g1', members: { cache: new Map() } },
            mentions: { users: new Map() },
            attachments: new Map(),
            embeds: [],
            reference: null,
            channel: {
              isTextBased: () => true,
              isSendable: () => true,
              sendTyping: vi.fn(async () => undefined),
              messages: { fetch: vi.fn(async () => new Map()) },
            },
            reply: replyFn,
          } as unknown as Message,
          ctx,
        );
        return (
          replyFn.mock.calls[0] as unknown as [
            { content: string; files?: Array<{ name?: string }> },
          ]
        )[0];
      };

      // Turn 1 (t=0s): Casual greeting in #文爱区 -> SFW cowboy-shot 2:3 + Style 4A + locked V5 Full (no SPOILER_)
      const r1 = await sendWenaiMsg('m-w-1', '小姬晚上好呀，今天累不累', 0);
      expect(r1.files).toHaveLength(1);
      expect(r1.files?.[0]?.name).toMatch(/^oc-selfie-\d+\.png$/);
      expect(getImageCalls()[0]?.['model']).toBe('nai/nai-diffusion-5-full');
      expect(String(getImageCalls()[0]?.['prompt'] ?? '')).toContain('artist:ashima (roro046)');

      // Turn 2 (t=2s, within 60s cooldown!): Solo erotic RP -> R18 SPOILER image + full Style 08 V5 engine (+Hews, cfg=0.12, quality_toggle=true, uc_preset=0) + locked V5 Full!
      const r2 = await sendWenaiMsg('m-w-2', '好涩啊 我又硬了', 2000);
      expect(r2.content).not.toContain('冷却');
      expect(r2.files).toHaveLength(1);
      expect(r2.files?.[0]?.name?.startsWith('SPOILER_')).toBe(true);
      const img2Body = getImageCalls()[1] ?? {};
      expect(img2Body['model']).toBe('nai/nai-diffusion-5-full');
      expect(img2Body['cfg_rescale']).toBeCloseTo(0.12, 2);
      expect(img2Body['quality_toggle']).toBe(true);
      expect(img2Body['uc_preset']).toBe(0);
      const img2Prompt = String(img2Body['prompt'] ?? '');
      expect(img2Prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
      expect(img2Prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, nsfw, 1girl, solo');
      expect(img2Prompt).toContain('open pussy');
      expect(img2Prompt).toContain('hairless');
      expect(img2Prompt).toContain('artist:kairunoburogu');
      expect(img2Prompt).toContain('0.22::artist:hews::');
      expect(img2Prompt).toContain('A bright airy anime illustration with delicate colored lineart and soft translucent cel shading');
      expect(img2Prompt).toContain('1.25::half-closed eyes, heart-shaped pupils, watery eyes');
      expect(img2Prompt).not.toContain('dim cozy bedroom');
      expect(img2Prompt).not.toContain('soft golden rim lighting');

      // Turn 3 (t=4s, within 60s cooldown!): Duo cowgirl RP ("坐上来自己动吧") -> full-frame POV leaning cowgirl SPOILER image!
      const r3 = await sendWenaiMsg('m-w-3', '坐上来自己动吧', 4000);
      expect(r3.files).toHaveLength(1);
      expect(r3.files?.[0]?.name?.startsWith('SPOILER_')).toBe(true);
      const img3Body = getImageCalls()[2] ?? {};
      expect(img3Body['model']).toBe('nai/nai-diffusion-5-full');
      expect(img3Body['cfg_rescale']).toBeCloseTo(0.12, 2);
      expect(img3Body['quality_toggle']).toBe(true);
      expect(img3Body['uc_preset']).toBe(0);
      const img3Prompt = String(img3Body['prompt'] ?? '');
      expect(img3Prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
      expect(img3Prompt).toContain('nsfw, 1girl, 1boy');
      expect(img3Prompt).toContain('cowgirl');
      expect(img3Prompt).toContain('close-up');
      expect(img3Prompt).toContain('leaning forward');
      expect(img3Prompt).toContain('hanging bare breasts');
      expect(img3Prompt).toContain('1.35::vaginal, penis, penetration, pussy juice');
      expect(img3Prompt).not.toContain('hands braced on his chest');
      expect(img3Prompt).toContain('-1.8::male face::');
      expect(img3Prompt).toContain('artist:kairunoburogu');
      expect(img3Prompt).toContain('0.22::artist:hews::');
      expect(img3Prompt).toContain('1.25::half-closed eyes, heart-shaped pupils, watery eyes');
      const img3Chars = (img3Body['char_captions'] ?? []) as Array<{ char_caption: string }>;
      expect(img3Chars).toHaveLength(2);
      expect(img3Chars[0]?.char_caption).toContain('sheer black pantyhose');
      expect(img3Chars[0]?.char_caption).toContain('sparkling eyes, detailed eyes, long eyelashes');
      expect(img3Chars[0]?.char_caption).not.toMatch(/\b(?:slender figure|medium breasts)\b/i);

      // Turn 4 (t=6s): Explicit negation ("不用发图文字说就行") -> skips image in #文爱区
      const r4 = await sendWenaiMsg('m-w-4', '不用发图，文字说就行', 6000);
      expect(r4.files).toBeUndefined();

      // Exact 1 LLM call per turn (4 turns = 4 LLM calls, zero sidecar planner overhead!)
      expect(getLlmCallCount()).toBe(4);

      // Normal non-auto channel STILL does NOT auto-attach images on ordinary chat
      resetAiRuntimeGuards();
      const normalReply = vi.fn(async () => undefined);
      await handleMessageCreate(
        fakeClient,
        {
          id: 'm-norm-1',
          channelId: 'normal-chan',
          content: '<@bot-1> 小姬晚上好呀',
          createdTimestamp: 1_700_000_010_000,
          author: { id: 'u_member', bot: false, username: 'member1' },
          member: { displayName: '普通群友' },
          guild: { id: 'g1', members: { cache: new Map() } },
          mentions: { users: new Map([['bot-1', { id: 'bot-1' }]]) },
          attachments: new Map(),
          embeds: [],
          reference: null,
          channel: {
            isTextBased: () => true,
            isSendable: () => true,
            sendTyping: vi.fn(async () => undefined),
            messages: { fetch: vi.fn(async () => new Map()) },
          },
          reply: normalReply,
        } as unknown as Message,
        ctx,
      );
      const normPayload = (
        normalReply.mock.calls[0] as unknown as [{ content: string; files?: unknown[] }]
      )[0];
      expect(normPayload.files).toBeUndefined();
    } finally {
      ctx.db.close();
    }
  });

  it('blocks R18 selfie generation in normal channels while keeping SFW selfies and #文爱区 R18 working', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-normal-chan-no-r18-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 2, profiles: [SAMPLE_OC] }),
      'utf8',
    );

    const { ctx } = createTestAppCtx({
      llmReplies: [
        '哼，大庭广众的要什么私房照，去文爱区再说！',
        '不行，普通频道才不发这种涩图！',
        '喏，今天的正常穿搭自拍给你看一眼~',
        '这身拍给你看，只在文爱区才给你看哦~',
      ],
      packStore,
    });

    try {
      const cfg = ctx.repos.guildConfig.getOrCreate('g1');
      ctx.repos.guildConfig.updateAi('g1', {
        ...cfg.ai,
        selfie: {
          ...cfg.ai.selfie,
          enabled: true,
          allowNsfw: true,
          autoChannelIds: ['wenai-chan'],
        },
      });

      // 1. Normal channel explicit R18 requests ("来张私房写真" / "来张涩图") MUST NOT generate any selfie
      const normalNsfw1 = await ctx.services.ai.generateReply(
        {
          guildId: 'g1',
          channelId: 'normal-game-chat',
          userId: 'u_member',
          userName: '普通群友',
          messageId: 'm_norm_nsfw_1',
          userContent: '来张私房写真',
        },
        'bot-1',
      );
      expect(normalNsfw1.ok).toBe(true);
      if (normalNsfw1.ok) {
        expect(normalNsfw1.selfiePrompt).toBeUndefined();
      }
      const trace1 = ctx.services.ai.getLastChannelDebugTrace('g1', 'normal-game-chat');
      const sysPrompt1 = trace1?.messages.map((m) => String(m.content)).join('\n') ?? '';
      expect(sysPrompt1).toContain('未触发相机快门');
      expect(sysPrompt1).not.toContain('相机快门已就绪');

      const normalNsfw2 = await ctx.services.ai.generateReply(
        {
          guildId: 'g1',
          channelId: 'normal-game-chat',
          userId: 'u_member',
          userName: '普通群友',
          messageId: 'm_norm_nsfw_2',
          userContent: '来张涩图看看批',
        },
        'bot-1',
      );
      expect(normalNsfw2.ok).toBe(true);
      if (normalNsfw2.ok) {
        expect(normalNsfw2.selfiePrompt).toBeUndefined();
      }

      // 2. Normal channel SFW selfie request ("看看穿搭") still works strictly as SFW
      const normalSfw = await ctx.services.ai.generateReply(
        {
          guildId: 'g1',
          channelId: 'normal-game-chat',
          userId: 'u_member',
          userName: '普通群友',
          messageId: 'm_norm_sfw_1',
          userContent: '看看今天的穿搭',
        },
        'bot-1',
      );
      expect(normalSfw.ok).toBe(true);
      if (normalSfw.ok) {
        expect(normalSfw.selfiePrompt).toBeDefined();
        expect(normalSfw.selfiePrompt?.nsfw).toBe(false);
        expect(normalSfw.selfiePrompt?.spoiler).toBe(false);
        expect(normalSfw.selfiePrompt?.prompt).not.toContain('open pussy');
      }

      // 3. #文爱区 (in autoChannelIds) still allows R18 selfie generation with spoiler
      const wenaiNsfw = await ctx.services.ai.generateReply(
        {
          guildId: 'g1',
          channelId: 'wenai-chan',
          userId: 'u_vip',
          userName: '冰哥',
          messageId: 'm_wenai_nsfw_1',
          userContent: '来张私房写真',
        },
        'bot-1',
      );
      expect(wenaiNsfw.ok).toBe(true);
      if (wenaiNsfw.ok) {
        expect(wenaiNsfw.selfiePrompt).toBeDefined();
        expect(wenaiNsfw.selfiePrompt?.nsfw).toBe(true);
        expect(wenaiNsfw.selfiePrompt?.spoiler).toBe(true);
      }
    } finally {
      ctx.db.close();
    }
  });
});
