import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { shouldRunSidecarShotPlanner } from '../../src/services/ai/selfie/selfieShotPlanner.js';
import { AiOcPresetStore } from '../../src/services/ai/selfie/selfiePresetStore.js';
import {
  buildOcChatStatusPrompt,
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import { hasExplicitUserNsfwIntent } from '../../src/services/ai/selfie/selfieTagParser.js';
import { resetPoseRotationState } from '../../src/services/ai/selfie/selfiePoseSelector.js';
import type {
  AiOcProfile,
  OcOutfitPreset,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const URBAN_BERET_OUTFIT: OcOutfitPreset = {
  id: 'crimson_urban_beret',
  name: '🏙️ 绯樱贝雷针织都市私服',
  summaryZh: '斜戴酒红贝雷帽，米白露肩毛衣、黑皮百褶短裙与酒红过膝袜厚底短靴',
  ootdEligible: true,
  keywordsZh: ['都市私服', '贝雷帽', '毛衣私服'],
  hairAccessory: 'crimson-burgundy wool beret tilted on head,',
  costumePortrait: 'off-shoulder ivory-cream cable-knit sweater,',
  costumeUpper:
    'off-shoulder ivory-cream cable-knit sweater, high-waisted matte black leather pleated mini skirt, deep burgundy thighhigh socks,',
  costumeFull:
    'off-shoulder ivory-cream cable-knit sweater, high-waisted matte black leather pleated mini skirt, deep burgundy thighhigh socks, black lace-up platform ankle boots,',
  silhouetteGuard: '-1.2::kimono, detached sleeves, black legwear::,',
};

const TEST_OC: AiOcProfile = {
  id: 'crimson_camellia',
  name: '🌺 红椿金樱和风少女',
  description: '测试自设',
  baseAppearanceZh: '银白微粉长卷发、赤红眼眸、左眼泪痣',
  visualSummaryZh: '银白微粉长发、赤红眼眸',
  baseAppearance:
    'girl, very long silver-white hair with a faint pale pink tint, bright crimson-red eyes, fair skin, slender figure,',
  defaultHairAccessory: 'crimson camellia flower hair ornament,',
  appearance:
    'girl, very long silver-white hair with a faint pale pink tint, crimson camellia flower hair ornament, bright crimson-red eyes, fair skin, slender figure,',
  costumePortrait: URBAN_BERET_OUTFIT.costumePortrait,
  costumeUpper: URBAN_BERET_OUTFIT.costumeUpper,
  costumeFull: URBAN_BERET_OUTFIT.costumeFull,
  silhouetteGuard: URBAN_BERET_OUTFIT.silhouetteGuard,
  defaultThemeHint: 'cozy sunlit bedroom, warm ambient lighting',
  outfits: [URBAN_BERET_OUTFIT],
};

describe('OC selfie Slice 1: specific-shot triggers, multi-turn promises, anti-air-photo & deterministic foot focus', () => {
  it('triggers on concrete body-part / action / reshoot photo requests while blocking idioms and ordinary chat', () => {
    const mustTrigger = [
      '给我看脚丫子的图',
      '拍脚丫子',
      '拍一下你的玉足',
      '看看你的脚丫',
      '想看脚心的照片',
      '拍张吃草莓蛋糕的图',
      '重拍一张',
      '把脚伸出来拍给我看',
    ];
    for (const phrase of mustTrigger) {
      expect(hasExplicitSelfieRequest(phrase), `must trigger on: ${phrase}`).toBe(true);
    }

    const mustNotTrigger = [
      '去拍卖行看看',
      '摸摸头拍拍我',
      '看看属性',
      '看看背包',
      '我发张截图给你看',
      '不用拍照文字说就行',
      '今天穿什么',
      '看看',
    ];
    for (const phrase of mustNotTrigger) {
      expect(hasExplicitSelfieRequest(phrase), `must NOT trigger on: ${phrase}`).toBe(false);
    }
  });

  it('triggers multi-turn follow-ups and short confirmations when preceded by photo request or Bot photo promise', () => {
    expect(hasExplicitSelfieRequest('没看到脚', '小姬看看照片')).toBe(true);
    expect(
      hasExplicitSelfieRequest('看看', undefined, [
        '我这就坐到沙发上把镜头拉远重拍一张，把白白软软的小脚丫专门怼到镜头前给王看个够好不好～',
      ]),
    ).toBe(true);
    expect(
      hasExplicitSelfieRequest('图呢', undefined, [
        '拿去啦，这次可是整双脚丫都老老实实摆在镜头正中间了哦',
      ]),
    ).toBe(true);
    expect(hasExplicitSelfieRequest('看看', undefined, ['我今天新学了一首曲子哦'])).toBe(false);
  });

  it('adds pure-Chinese anti-air-photo guidance when photoRequested is false without leaking tags', () => {
    const idlePrompt = buildOcChatStatusPrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      photoRequested: false,
    });
    expect(idlePrompt).toContain('未触发相机快门');
    expect(idlePrompt).not.toContain('[SELFIE:');
    expect(idlePrompt).not.toContain('"nsfw"');
    expect(idlePrompt).not.toContain('"pose"');
    expect(idlePrompt).not.toMatch(/\b(?:feet focus|barefoot|cowboy shot)\b/i);
  });

  it('compiles deterministic full-framing foot focus and strips boots/socks (or strips shoes only when stockings requested)', () => {
    const barefootFootSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '给我看脚丫子的图',
      assistantReply: '拿去看吧，特意给你拍了脚丫子。',
      allowNsfw: true,
    });
    expect(barefootFootSpec).not.toBeNull();
    expect(barefootFootSpec?.framing).toBe('full');
    expect(barefootFootSpec?.aspect).toBe('2:3');

    const barefootCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: barefootFootSpec!,
      userContent: '给我看脚丫子的图',
      allowNsfw: true,
    });
    expect(barefootCompiled.framing).toBe('full');
    expect(barefootCompiled.aspectRatio).toBe('2:3');
    expect(barefootCompiled.prompt).not.toContain('cowboy shot');
    expect(barefootCompiled.prompt).not.toContain('upper body');
    expect(barefootCompiled.prompt).toContain('feet focus');
    expect(barefootCompiled.prompt).toContain('soles');
    expect(barefootCompiled.prompt).toContain('toes');
    expect(barefootCompiled.prompt).toContain('foreshortening');
    expect(barefootCompiled.prompt).toMatch(/-1\.[25]::[^:]*cropped feet[^:]*::/);

    const bareCaption = barefootCompiled.charCaptions[0]?.char_caption ?? '';
    expect(bareCaption).not.toContain('burgundy thighhigh socks');
    expect(bareCaption).not.toContain('ankle boots');
    expect(bareCaption).toContain('bare legs, barefoot, no socks, no shoes');

    // Stockings requested explicitly with feet -> preserve sheer black pantyhose and strip boots (`no shoes`)
    const stockingFootSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '穿黑丝给我看脚丫子的图',
      assistantReply: '换好黑丝拍给你看~',
      allowNsfw: true,
    });
    expect(stockingFootSpec?.framing).toBe('full');
    expect(stockingFootSpec?.stripShoes).toBe(true);
    const stockingCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: stockingFootSpec!,
      userContent: '穿黑丝给我看脚丫子的图',
      allowNsfw: true,
    });
    const stockingCaption = stockingCompiled.charCaptions[0]?.char_caption ?? '';
    expect(stockingCaption).toContain('sheer black pantyhose');
    expect(stockingCaption).not.toContain('ankle boots');
    expect(stockingCaption).toContain('no shoes');

    // Recent context swap ('换上黑丝') + follow-up ('拍脚丫给我看') -> keeps sheer black pantyhose and strips shoes
    const contextStockingSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '拍脚丫给我看',
      recentContextTurns: ['我已经换上黑丝啦'],
      assistantReply: '给你拍了黑丝脚丫。',
      allowNsfw: true,
    });
    expect(contextStockingSpec?.framing).toBe('full');
    expect(contextStockingSpec?.stripShoes).toBe(true);
    const contextStockingCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: contextStockingSpec!,
      userContent: '拍脚丫给我看',
      allowNsfw: true,
    });
    const contextCaption = contextStockingCompiled.charCaptions[0]?.char_caption ?? '';
    expect(contextCaption).toContain('sheer black pantyhose');
    expect(contextCaption).not.toContain('ankle boots');
    expect(contextCaption).toContain('no shoes');
  });
});

function createSelfieTestHarness(
  fetchFn: typeof fetch,
  options?: { autoChannelIds?: string[] },
): { db: ReturnType<typeof createDatabase>; aiSvc: AiService } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-specific-selfie-'));
  tempDirs.push(tmpDir);
  const packStore = new AiPackStore(tmpDir);
  packStore.ensureInitialized();
  fs.writeFileSync(
    path.join(tmpDir, 'oc-presets.json'),
    JSON.stringify({
      schemaVersion: 2,
      profiles: [TEST_OC],
      poses: [
        {
          id: 'full_nsfw_p085',
          name: 'M腿双手掰开',
          cluster: 'nsfw_spread',
          tier: 'nsfw',
          framing: 'full',
          defaultAngle: 'low',
          keywordsZh: ['双手掰开'],
          actionTags:
            'lying on back, m legs, foreshortening, spreading own pussy, pussy focus, 1.15::open pussy, pink pussy::, hairless, uncensored',
          sentence: 'Lying back in foreshortened view while gently spreading her own pussy,',
        },
      ],
    }),
    'utf8',
  );

  const db = createDatabase(':memory:');
  const gRepo = new GuildConfigRepo(db);
  const mRepo = new AiMemoryRepo(db);
  const cfg = gRepo.getOrCreate('g_spec');
  gRepo.updateAi('g_spec', {
    ...cfg.ai,
    selfie: {
      ...cfg.ai.selfie,
      enabled: true,
      ocPreset: 'crimson_camellia',
      outfitMode: 'crimson_urban_beret',
      allowNsfw: true,
      ...(options?.autoChannelIds ? { autoChannelIds: options.autoChannelIds } : {}),
    },
  });

  const llmClient = new LlmClient(
    {
      baseUrl: 'https://llm.local/v1',
      apiKey: 'sk-test',
      model: 'demo-llm',
      timeoutMs: 5000,
      maxRetries: 1,
    },
    {
      fetchFn,
      sleepFn: async () => undefined,
    },
  );
  const aiSvc = new AiService(gRepo, mRepo, llmClient, fetch, packStore, () => true);
  return { db, aiSvc };
}

describe('OC selfie Slice 2: Sidecar Shot Planner, anti-crop guardrails, selective gating & #游戏聊天 replay', () => {
  it('plans arbitrary specific shots via Sidecar Shot Planner, strips stray quotes from sentence, and merges usage', async () => {
    const capturedBodies: Array<{
      max_tokens?: number;
      messages: Array<{ role: string; content: string }>;
    }> = [];

    const { db, aiSvc } = createSelfieTestHarness(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        max_tokens?: number;
        messages: Array<{ role: string; content: string }>;
      };
      capturedBodies.push(body);
      if (capturedBodies.length === 1) {
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '好呀，刚点了一份草莓小蛋糕，这就拍给你看~' } }],
            usage: { prompt_tokens: 1200, completion_tokens: 40, total_tokens: 1240 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  framing: 'upper',
                  aspect: '3:2',
                  angle: 'three_quarter',
                  action:
                    'sitting by window, holding fork, eating strawberry shortcake, happy smile, looking at viewer',
                  scene: 'sunlit cafe window seat, warm afternoon light, wooden table',
                  sentence:
                    '"Sitting by a sunlit window, the girl happily takes a bite of strawberry shortcake with a small fork,"',
                }),
              },
            },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 80, total_tokens: 380 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    try {
      const res = await aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u1',
          userName: '路人甲',
          messageId: 'm_cake_1',
          userContent: '拍一张坐在窗边吃草莓小蛋糕的照片给我看',
        },
        'bot1',
      );
      expect(res.ok).toBe(true);
      expect(capturedBodies).toHaveLength(2);
      const sysPrompt = capturedBodies[0]!.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
      expect(sysPrompt).not.toContain('[SELFIE:');
      expect(sysPrompt).not.toContain('"nsfw"');
      // Budget >= 2048 so models with hidden reasoning tokens (e.g. gemini-helium) do not truncate JSON
      expect(capturedBodies[1]!.max_tokens).toBe(2048);

      if (res.ok) {
        expect(res.selfiePrompt).toBeDefined();
        expect(res.selfiePrompt?.prompt).toContain('eating strawberry shortcake');
        expect(res.selfiePrompt?.prompt).toContain('sunlit cafe window seat');
        expect(res.selfiePrompt?.prompt).toContain(
          'sitting by a sunlit window, the girl happily takes a bite of strawberry shortcake with a small fork,',
        );
        expect(res.selfiePrompt?.prompt).not.toContain('"Sitting by a sunlit window');
        expect(res.usage.promptTokens).toBe(1500);
        expect(res.usage.completionTokens).toBe(120);
        expect(res.usage.totalTokens).toBe(1620);
      }
    } finally {
      db.close();
    }
  });

  it('enforces post-planner anti-crop guardrail on foot requests even if planner returns upper/1:1', async () => {
    let callCount = 0;
    const { db, aiSvc } = createSelfieTestHarness(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '哼，特意把鞋子脱了伸出来给你看个够！' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  framing: 'upper',
                  aspect: '1:1',
                  angle: 'low',
                  action: 'sitting on sofa, extending legs toward camera, shy blush',
                  sentence: 'Sitting on a plush sofa, the girl extends her bare feet toward the lens,',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    try {
      const res = await aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u1',
          userName: '路人甲',
          messageId: 'm_foot_guard',
          userContent: '给我看脚丫子的图',
        },
        'bot1',
      );
      expect(res.ok).toBe(true);
      expect(callCount).toBe(2);
      if (res.ok) {
        expect(res.selfiePrompt?.framing).toBe('full');
        expect(res.selfiePrompt?.aspectRatio).toBe('2:3');
        expect(res.selfiePrompt?.prompt).not.toContain('cowboy shot');
        expect(res.selfiePrompt?.prompt).not.toContain('upper body');
        expect(res.selfiePrompt?.prompt).toContain('feet focus');
        const cap = res.selfiePrompt?.charCaptions[0]?.char_caption ?? '';
        expect(cap).toContain('barefoot');
        expect(cap).not.toContain('ankle boots');
        expect(cap).not.toContain('burgundy thighhigh socks');
      }
    } finally {
      db.close();
    }
  });

  it('skips Sidecar Shot Planner on generic selfies, wardrobe-only swaps, catalog pose keywords, and sticker packs', async () => {
    expect(
      shouldRunSidecarShotPlanner({
        baseSpec: { framing: 'upper', aspect: '2:3', style: 'anime', scene: 'room', nsfw: false },
        userContent: '看看照片',
        assistantReply: '给你看。',
      }),
    ).toBe(false);
    expect(
      shouldRunSidecarShotPlanner({
        baseSpec: {
          framing: 'full',
          aspect: '2:3',
          style: 'anime',
          legwear: 'sheer black pantyhose',
          scene: 'room',
          nsfw: false,
        },
        userContent: '换黑丝给我看看',
        assistantReply: '换好了。',
      }),
    ).toBe(false);
    expect(
      shouldRunSidecarShotPlanner({
        baseSpec: {
          framing: 'sticker_pack',
          aspect: '1:1',
          style: 'anime',
          scene: 'room',
          nsfw: false,
        },
        userContent: '给我发一套你的Q版四格表情包看看',
        assistantReply: '拿去。',
      }),
    ).toBe(false);

    const queries = [
      '看看照片',
      '换黑丝给我看看',
      '对我做个招财猫猫爪手势，从上往下俯拍一张发来看看',
      '给我发一套你的Q版四格表情包看看',
    ];
    for (const q of queries) {
      let calls = 0;
      const { db, aiSvc } = createSelfieTestHarness(async () => {
        calls++;
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '好呀，这就拍给你。' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });
      try {
        const res = await aiSvc.generateReply(
          {
            guildId: 'g_spec',
            channelId: 'c_spec',
            userId: 'u1',
            userName: '路人甲',
            messageId: `m_gate_${q.length}`,
            userContent: q,
          },
          'bot1',
        );
        expect(res.ok).toBe(true);
        expect(calls, `must make exact 1 LLM call for: ${q}`).toBe(1);
        if (res.ok) expect(res.selfiePrompt).toBeDefined();
      } finally {
        db.close();
      }
    }
  });

  it('falls back gracefully to deterministic foot-focus prompt when planner throws content_refusal or returns non-JSON', async () => {
    // 1. Planner returns safety refusal -> content_refusal, maxRefusalRetries: 0 -> falls back with merged usage
    let callsRefusal = 0;
    const h1 = createSelfieTestHarness(async () => {
      callsRefusal++;
      if (callsRefusal === 1) {
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '好好好，专门拍脚丫给你看就是了。' } }],
            usage: { prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [{ message: { content: "I'm sorry, I can't fulfill this request." } }],
          usage: { prompt_tokens: 150, completion_tokens: 10, total_tokens: 160 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    try {
      const res1 = await h1.aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u1',
          userName: '路人甲',
          messageId: 'm_refusal_fb',
          userContent: '给我看脚丫子的图',
        },
        'bot1',
      );
      expect(res1.ok).toBe(true);
      if (res1.ok) {
        expect(res1.selfiePrompt?.framing).toBe('full');
        expect(res1.selfiePrompt?.prompt).toContain('feet focus');
        expect(res1.usage.promptTokens).toBe(650);
        expect(res1.usage.totalTokens).toBe(680);
      }
    } finally {
      h1.db.close();
    }

    // 2. Planner returns plain non-JSON text -> falls back cleanly
    let callsNonJson = 0;
    const h2 = createSelfieTestHarness(async () => {
      callsNonJson++;
      if (callsNonJson === 1) {
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '看吧看吧~' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [{ message: { content: '好的没问题，这就给你拍脚丫' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    try {
      const res2 = await h2.aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u1',
          userName: '路人甲',
          messageId: 'm_nonjson_fb',
          userContent: '拍脚丫子给我看',
        },
        'bot1',
      );
      expect(res2.ok).toBe(true);
      if (res2.ok) {
        expect(res2.selfiePrompt?.framing).toBe('full');
        expect(res2.selfiePrompt?.prompt).toContain('feet focus');
        expect(res2.selfiePrompt?.prompt).toContain('soles');
      }
    } finally {
      h2.db.close();
    }
  });

  it('replays the 6-turn #游戏聊天 sequence and fires full-body foot-focus selfies on all foot follow-ups', async () => {
    const plannerJson = JSON.stringify({
      framing: 'full',
      aspect: '2:3',
      angle: 'low',
      action:
        'sitting on sofa, leaning back, legs extended toward viewer, barefoot, soles, toes, feet focus, presenting feet, foreshortening, shy blush, looking at viewer',
      scene: 'cozy living room sofa, warm indoor lighting',
      sentence:
        'Sitting on the sofa and extending both legs toward the camera, the girl presents her bare soles and toes clearly in the foreground,',
    });

    const scriptedReplies: Array<{ chat: string; plan?: string }> = [
      { chat: '哼，那就现拍一张给你猜嘛～' },
      {
        chat: '我这就坐到沙发上把镜头拉远重拍一张，把白白软软的小脚丫专门怼到镜头前给王看个够好不好～',
        plan: plannerJson,
      },
      {
        chat: '拿去啦，这次可是整双脚丫都老老实实摆在镜头正中间了哦，粉粉的没穿袜子呢～',
        plan: plannerJson,
      },
      { chat: '刚才没发出来吗？我把没穿袜子的小脚丫重拍发你啦！', plan: plannerJson },
      { chat: '遵命！这次专门对准脚丫子重拍了一张双手奉上！', plan: plannerJson },
      { chat: '好啦好啦，光溜溜的小脚丫特写大图给你！', plan: plannerJson },
    ];

    let turnIdx = -1;
    let isExpectingPlan = false;
    const { db, aiSvc } = createSelfieTestHarness(async () => {
      if (!isExpectingPlan) {
        isExpectingPlan = Boolean(scriptedReplies[turnIdx]?.plan);
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: scriptedReplies[turnIdx]!.chat } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      isExpectingPlan = false;
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [{ message: { content: scriptedReplies[turnIdx]!.plan! } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const turns = [
      { userId: 'u_king', userName: '王', text: '小姬看看照片 我来猜' },
      { userId: 'u_king', userName: '王', text: '没看到脚<:cry_cat:1468551901632135230>' },
      { userId: 'u_king', userName: '王', text: '看看' },
      { userId: 'u_ice', userName: '冰哥', text: '图呢' },
      { userId: 'u_ice', userName: '冰哥', text: '发图，给我看图' },
      { userId: 'u_ice', userName: '冰哥', text: '给我看脚丫子的图' },
    ];

    const windowHistory: Array<{
      id: string;
      authorId: string;
      authorName: string;
      isBot: boolean;
      content: string;
      createdTimestamp: number;
    }> = [];

    try {
      const baseTs = 1_700_000_000_000;
      for (let i = 0; i < turns.length; i++) {
        turnIdx = i;
        isExpectingPlan = false;
        const turn = turns[i]!;
        const msgId = `m_replay_${i + 1}`;
        const res = await aiSvc.generateReply(
          {
            guildId: 'g_spec',
            channelId: 'c_spec',
            userId: turn.userId,
            userName: turn.userName,
            messageId: msgId,
            messageTimestamp: baseTs + i * 20_000,
            userContent: turn.text,
            channelWindow: [...windowHistory],
          },
          'bot1',
        );
        expect(res.ok).toBe(true);
        if (!res.ok) continue;

        expect(res.selfiePrompt, `turn ${i + 1} (${turn.text}) must emit selfiePrompt`).toBeDefined();
        if (i >= 1) {
          expect(res.selfiePrompt?.framing, `turn ${i + 1} must be full framing`).toBe('full');
          expect(res.selfiePrompt?.prompt).toContain('feet focus');
          expect(res.selfiePrompt?.prompt).not.toContain('cowboy shot');
          const cap = res.selfiePrompt?.charCaptions[0]?.char_caption ?? '';
          expect(cap).toContain('barefoot');
          expect(cap).not.toContain('ankle boots');
        }

        windowHistory.push(
          {
            id: msgId,
            authorId: turn.userId,
            authorName: turn.userName,
            isBot: false,
            content: turn.text,
            createdTimestamp: baseTs + i * 20_000,
          },
          {
            id: `${msgId}_bot`,
            authorId: 'bot1',
            authorName: '白虎姬',
            isBot: true,
            content: res.replyText,
            createdTimestamp: baseTs + i * 20_000 + 5_000,
          },
        );
      }
    } finally {
      db.close();
    }
  });
});

describe('OC selfie Slice 3: full-body default framing & deterministic hairless lower-body NSFW focus (#393/#394/#395)', () => {
  it('applies smart framing: casual selfies default to upper (cowboy shot 2:3) while outfit/legwear/solo-NSFW showcase full-body (2:3 without wide shot)', async () => {
    resetPoseRotationState();

    // 1a. Casual SFW selfie ("看看照片") -> upper (cowboy shot 2:3) for crisp facial detail + Style 4A artist string
    const casualPoseIds = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const sfwSpec = inferOcSelfieSpecFromTurn({
        oc: TEST_OC,
        activeOutfit: URBAN_BERET_OUTFIT,
        userContent: '看看照片',
        assistantReply: '拿去看吧~',
        allowNsfw: true,
      });
      expect(sfwSpec?.framing).toBe('upper');
      expect(sfwSpec?.aspect).toBe('2:3');

      const compiled = compileOcSelfiePrompt({
        oc: TEST_OC,
        activeOutfit: URBAN_BERET_OUTFIT,
        spec: sfwSpec!,
        userContent: '看看照片',
        allowNsfw: true,
        rotationScopeKey: 'sfw-upper-default',
      });
      expect(compiled.framing).toBe('upper');
      expect(compiled.aspectRatio).toBe('2:3');
      expect(compiled.prompt).toContain('cowboy shot');
      expect(compiled.prompt.startsWith('0.66::artist:toosaka asagi::')).toBe(true);
      expect(compiled.prompt).not.toContain('artist:ashima');
      if (compiled.poseId) casualPoseIds.add(compiled.poseId);
    }
    expect(casualPoseIds.size).toBeGreaterThanOrEqual(4);

    // 1b. Outfit showcase ("看看今天的穿搭") -> full (2:3), wears costumeFull (boots visible), NO shrinking `wide shot`
    const outfitSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '看看今天的穿搭',
      assistantReply: '今天穿的是这套哦~',
      allowNsfw: true,
    });
    expect(outfitSpec?.framing).toBe('full');
    const outfitCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: outfitSpec!,
      userContent: '看看今天的穿搭',
      allowNsfw: true,
    });
    expect(outfitCompiled.framing).toBe('full');
    expect(outfitCompiled.aspectRatio).toBe('2:3');
    expect(outfitCompiled.prompt).toContain('full body');
    expect(outfitCompiled.prompt).not.toContain('wide shot');
    expect(outfitCompiled.charCaptions[0]?.char_caption).toContain('ankle boots');

    // 2. Generic NSFW selfie ("来张涩图" / "来点色图") -> full (2:3), never upper_* or prone stomach-hiding poses,
    //    and injects BOTH upper-body breasts AND lower-body hairless pink pussy tags!
    resetPoseRotationState();
    const proneHiddenPoseIds = new Set([
      'full_sexy_p006',
      'full_sexy_p014',
      'full_sexy_p032',
      'full_sexy_p038',
      'full_sexy_p040',
      'full_sexy_p041',
      'full_sexy_p054',
      'full_sexy_p060',
    ]);
    for (let i = 0; i < 20; i++) {
      const nsfwSpec = inferOcSelfieSpecFromTurn({
        oc: TEST_OC,
        activeOutfit: URBAN_BERET_OUTFIT,
        userContent: '来张涩图',
        assistantReply:
          '哼，既然是主人点名要的，那小姬就趴在床上，特意把白嫩的小脚丫翘起来拍给你看~',
        allowNsfw: true,
      });
      expect(nsfwSpec?.framing).toBe('full');
      expect(nsfwSpec?.aspect).toBe('2:3');
      expect(nsfwSpec?.nsfw).toBe(true);
      // Direct "来张涩图" must NOT be hijacked into foot-only focus just because persona reply mentioned 小脚丫 (#394)
      expect(nsfwSpec?.action ?? '').not.toContain('feet focus');

      const compiled = compileOcSelfiePrompt({
        oc: TEST_OC,
        activeOutfit: URBAN_BERET_OUTFIT,
        spec: nsfwSpec!,
        userContent: '来张涩图',
        allowNsfw: true,
        rotationScopeKey: 'nsfw-full-default',
      });
      expect(compiled.framing).toBe('full');
      expect(compiled.aspectRatio).toBe('2:3');
      expect(compiled.poseId?.startsWith('upper_')).toBe(false);
      expect(proneHiddenPoseIds.has(compiled.poseId ?? '')).toBe(false);
      expect(compiled.prompt).not.toContain('cowboy shot');
      expect(compiled.prompt).not.toContain('upper body');
      expect(compiled.prompt).toContain('topless, bare breasts, nipples');
      expect(compiled.prompt).toMatch(/\bpussy\b/);
      expect(compiled.prompt).toContain('hairless');
      expect(compiled.prompt).toContain('pubic hair');
      const cap = compiled.charCaptions[0]?.char_caption ?? '';
      expect(cap).toContain('bottomless');
      expect(cap).toContain('pink pussy');
      expect(cap).toContain('hairless');
    }

    // 3. Explicit half-body / portrait requests still honor upper / portrait framing
    const upperSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '拍张半身照给我看看',
      assistantReply: '给你拍了半身照~',
      allowNsfw: true,
    });
    expect(upperSpec?.framing).toBe('upper');
    const upperCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: upperSpec!,
      userContent: '拍张半身照给我看看',
      allowNsfw: true,
    });
    expect(upperCompiled.framing).toBe('upper');
    expect(upperCompiled.prompt).toContain('cowboy shot, upper body');

    const portraitSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      userContent: '来张怼脸大头照看看',
      assistantReply: '怼脸就怼脸！',
      allowNsfw: true,
    });
    expect(portraitSpec?.framing).toBe('portrait');
    expect(portraitSpec?.aspect).toBe('1:1');

    // 4. Sidecar Shot Planner cannot downgrade a default full-body shot to upper / 3:2 when user didn't ask for upper
    let calls = 0;
    const { db, aiSvc } = createSelfieTestHarness(async () => {
      calls++;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [{ message: { content: '好呀，拿柠檬汽水拍给你看~' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          model: 'demo-llm',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  framing: 'upper',
                  aspect: '3:2',
                  angle: 'front',
                  action: 'standing, holding glass of iced lemonade, bright smile, looking at viewer',
                  scene: 'sunny garden terrace, warm daylight',
                  sentence: 'Standing on a sunny terrace, the girl holds up a chilled glass of lemonade,',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    try {
      const res = await aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u1',
          userName: '路人甲',
          messageId: 'm_lemonade_full',
          userContent: '拍张拿着冰镇柠檬汽水的照片给我看',
        },
        'bot1',
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.selfiePrompt?.framing).toBe('upper');
        expect(res.selfiePrompt?.aspectRatio).toBe('2:3');
        expect(res.selfiePrompt?.prompt).toContain('cowboy shot');
        expect(res.selfiePrompt?.prompt).not.toContain('wide shot');
      }
    } finally {
      db.close();
    }
  });

  it('triggers and compiles deterministic hairless lower-body / spread-pussy focus without hitting Gemini planner refusal (#395)', async () => {
    const mustTriggerAndNsfw = [
      '我要看批',
      '看看你的批',
      '看看小穴',
      '给我看看白虎穴',
      '有没有掰开来的色图看看',
      '把腿张开露出来拍给我看',
    ];
    for (const phrase of mustTriggerAndNsfw) {
      expect(hasExplicitSelfieRequest(phrase), `selfie trigger for: ${phrase}`).toBe(true);
      expect(hasExplicitUserNsfwIntent(phrase), `NSFW intent for: ${phrase}`).toBe(true);
    }

    // Follow-up complaints after an upper-only / missing-part photo must re-trigger
    expect(hasExplicitSelfieRequest('没批啊', '来张涩图')).toBe(true);
    expect(hasExplicitSelfieRequest('没看到批', '来张涩图')).toBe(true);

    // Bot name "白虎姬" & normal words ("审批"/"批评"/"下面这段话") must NEVER false-trigger
    expect(hasExplicitUserNsfwIntent('白虎姬发张日常自拍看看')).toBe(false);
    expect(hasExplicitSelfieRequest('看看审批结果')).toBe(false);
    expect(hasExplicitSelfieRequest('看看批评意见')).toBe(false);
    expect(hasExplicitSelfieRequest('看看下面这段话')).toBe(false);
    expect(hasExplicitSelfieRequest('小姬下面夹的好紧啊')).toBe(false);

    // Exact #395 replay: "有没有掰开来的色图看看" -> 1 LLM call (skips planner refusal!), deterministic spread pussy tags
    let llmCalls = 0;
    const { db, aiSvc } = createSelfieTestHarness(
      async () => {
        llmCalls++;
        if (llmCalls > 1) {
          return new Response(
            JSON.stringify({
              model: 'demo-llm',
              choices: [
                {
                  message: {
                    content:
                      'I cannot fulfill this request. The prompt asks to generate image generation tags depicting explicit sex.',
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            model: 'demo-llm',
            choices: [
              {
                message: {
                  content:
                    '唔……我红着脸仰躺在软垫上，把那双白嫩的长腿分开，手指轻轻拨开给你一个人看个清楚……',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      { autoChannelIds: ['c_spec'] },
    );

    try {
      const res = await aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u_vip',
          userName: '王',
          messageId: 'm_395_spread',
          userContent: '有没有掰开来的色图看看',
        },
        'bot1',
      );
      expect(res.ok).toBe(true);
      expect(llmCalls).toBe(1);
      if (res.ok) {
        expect(res.selfiePrompt?.framing).toBe('full');
        expect(res.selfiePrompt?.aspectRatio).toBe('2:3');
        expect(res.selfiePrompt?.nsfw).toBe(true);
        expect(res.selfiePrompt?.spoiler).toBe(true);
        expect(res.selfiePrompt?.prompt).toContain('1.3::full body, head to toe::');
        expect(res.selfiePrompt?.prompt).toContain('foreshortening');
        expect(res.selfiePrompt?.prompt).toContain('spreading own pussy');
        expect(res.selfiePrompt?.prompt).toContain('open pussy');
        expect(res.selfiePrompt?.prompt).toContain('pink pussy');
        expect(res.selfiePrompt?.prompt).toContain('hairless');
        expect(res.selfiePrompt?.prompt).toContain('pussy focus');
        expect(res.selfiePrompt?.prompt).not.toContain('cowboy shot');
        expect(res.selfiePrompt?.prompt).not.toMatch(/-1\.5::[^:]*\bhands covering crotch\b[^:]*::/);
      }

      // Explicit "全身" override keeps `full` framing even on spread-pussy request
      const resFull = await aiSvc.generateReply(
        {
          guildId: 'g_spec',
          channelId: 'c_spec',
          userId: 'u_vip',
          userName: '王',
          messageId: 'm_395_spread_full',
          userContent: '有没有全身掰开来的色图看看',
        },
        'bot1',
      );
      expect(resFull.ok).toBe(true);
      if (resFull.ok) {
        expect(resFull.selfiePrompt?.framing).toBe('full');
        expect(resFull.selfiePrompt?.prompt).toContain('spreading own pussy');
      }
    } finally {
      db.close();
    }

    // Verify local oc-presets.json if present has hairless pink pussy in costumeNsfw
    const realPresetsPath = path.resolve(process.cwd(), 'data/ai-packs/oc-presets.json');
    if (fs.existsSync(realPresetsPath)) {
      const store = new AiOcPresetStore(realPresetsPath);
      for (const profile of store.listProfiles()) {
        expect(profile.costumeNsfw).toContain('bottomless');
        expect(profile.costumeNsfw).toContain('pink pussy');
        expect(profile.costumeNsfw).toContain('hairless');
      }
    }
  });

  it('strips hats/berets from outfit hairAccessory in NSFW shots unless explicitly requested, while preserving hairstyles and headbands', () => {
    const strawHatOutfit: OcOutfitPreset = {
      id: 'crimson_summer_resort',
      name: '🌊 白纱金樱海风度假夏装',
      summaryZh: '侧编发配宽檐草帽与夏装',
      ootdEligible: true,
      keywordsZh: ['夏装', '草帽'],
      hairAccessory:
        'loose side braid resting over right shoulder with tiny red camellia stud, wide-brimmed woven straw sun hat with trailing black-and-crimson ribbon,',
      costumePortrait: 'crimson halter resort crop top,',
      costumeUpper: 'crimson halter resort crop top, ruffled mini skirt,',
      costumeFull: 'crimson halter resort crop top, ruffled mini skirt, sandals,',
    };
    const bunnyHeadbandOutfit: OcOutfitPreset = {
      id: 'crimson_bunny_lounge',
      name: '🐰 兔女郎',
      summaryZh: '兔耳发箍',
      ootdEligible: false,
      hairAccessory: 'sleek high ponytail, plush black velvet bunny ears headband,',
      costumePortrait: 'black bunny suit,',
      costumeUpper: 'black bunny suit,',
      costumeFull: 'black bunny suit, black pantyhose,',
    };

    // 1. SFW shot keeps the straw sun hat
    const sfwCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: strawHatOutfit,
      spec: { framing: 'upper', nsfw: false },
      userContent: '发张自拍看看',
      allowNsfw: true,
    });
    expect(sfwCompiled.charCaptions[0]?.char_caption).toContain('straw sun hat');
    expect(sfwCompiled.charCaptions[0]?.char_caption).toContain('loose side braid');

    // 2. NSFW shot strips the straw sun hat automatically but keeps the braid & camellia stud
    const nsfwCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: strawHatOutfit,
      spec: { framing: 'full', nsfw: true },
      userContent: '来张涩图',
      allowNsfw: true,
    });
    const nsfwCap = nsfwCompiled.charCaptions[0]?.char_caption ?? '';
    expect(nsfwCap).not.toMatch(/\bstraw\b|\bhat\b/i);
    expect(nsfwCap).toContain('loose side braid resting over right shoulder with tiny red camellia stud');

    // 3. NSFW shot with explicit hat request keeps the straw sun hat
    const nsfwWithHat = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: strawHatOutfit,
      spec: { framing: 'full', nsfw: true },
      userContent: '戴着草帽来张涩图',
      allowNsfw: true,
    });
    expect(nsfwWithHat.charCaptions[0]?.char_caption).toContain('straw sun hat');

    // 4. SFW shot with explicit hat removal strips the straw sun hat
    const sfwRemoveHat = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: strawHatOutfit,
      spec: { framing: 'upper', nsfw: false },
      userContent: '摘掉草帽拍一张看看',
      allowNsfw: true,
    });
    expect(sfwRemoveHat.charCaptions[0]?.char_caption).not.toMatch(/\bstraw\b|\bhat\b/i);

    // 5. NSFW shot also strips wool beret, while keeping non-hat accessories like bunny ears headband
    const nsfwBeret = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: URBAN_BERET_OUTFIT,
      spec: { framing: 'full', nsfw: true },
      userContent: '来张涩图',
      allowNsfw: true,
    });
    expect(nsfwBeret.charCaptions[0]?.char_caption).not.toMatch(/\bberet\b/i);

    const nsfwBunny = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: bunnyHeadbandOutfit,
      spec: { framing: 'full', nsfw: true },
      userContent: '来张涩图',
      allowNsfw: true,
    });
    expect(nsfwBunny.charCaptions[0]?.char_caption).toContain('bunny ears headband');
  });
});
