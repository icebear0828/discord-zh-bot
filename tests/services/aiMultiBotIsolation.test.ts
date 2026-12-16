import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { BUILTIN_PROTECTED_TERMS } from '../../src/services/ai/aiInputSanitizer.js';
import { resolvePreviousSameUserTurnText } from '../../src/services/ai/aiSystemPromptBuilder.js';
import type { RawContextMessage } from '../../src/services/ai/aiTypes.js';
import { AiOcPresetStore } from '../../src/services/ai/selfie/selfiePresetStore.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import {
  DEFAULT_AI_SELFIE_CONFIG,
  type AiOcProfile,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';
import {
  getOutfitOotdPool,
  inferCardPreferredOcId,
  listOcOutfits,
  resolveActiveOcOutfit,
  resolveActiveOcProfile,
} from '../../src/services/ai/selfie/selfieOutfitsAndOotd.js';
import { shouldRunSidecarShotPlanner } from '../../src/services/ai/selfie/selfieShotPlanner.js';
import {
  extractRecentSelfieContextTurns,
  hasExplicitSelfieRequest,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { createBuiltinDefaultCard } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { compileBreaklimitMessages } from '../../src/services/aiCompiler.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';

const BOT_BAIMAOJI_ID = '1466703302187028628';
const BOT_BAIHUJI_ID = '1574506097375445062';

describe('Multi-bot channel isolation & Baimaoji exclusive OC profile', () => {
  it('excludes another bot promises and human turns addressed to another bot from selfie follow-up inference', () => {
    const channelWindow: RawContextMessage[] = [
      {
        id: 'm1',
        authorId: 'u1',
        authorName: '路人甲',
        isBot: false,
        content: '@白虎姬 给我发张黑丝全身照看看',
        createdTimestamp: 1000,
        hasImages: false,
      },
      {
        id: 'm2',
        authorId: BOT_BAIHUJI_ID,
        authorName: '白虎姬',
        isBot: true,
        content: '哼，我这就现拍一张黑丝全身照赏你！',
        createdTimestamp: 2000,
        hasImages: true,
        replyToMessageId: 'm1',
        replyToAuthorId: 'u1',
        replyToAuthorName: '路人甲',
      },
      {
        id: 'm3',
        authorId: 'u1',
        authorName: '路人甲',
        isBot: false,
        content: '怎么没拍到脚丫',
        createdTimestamp: 3000,
        hasImages: false,
        replyToMessageId: 'm2',
        replyToAuthorId: BOT_BAIHUJI_ID,
        replyToAuthorName: '白虎姬',
      },
    ];

    const recentForBaimaoji = extractRecentSelfieContextTurns({
      currentMessageId: 'm4',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });
    const prevUserForBaimaoji = resolvePreviousSameUserTurnText({
      userId: 'u1',
      currentMessageId: 'm4',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });

    expect(recentForBaimaoji).toEqual([]);
    expect(prevUserForBaimaoji).toBe('');
    expect(hasExplicitSelfieRequest('看看', prevUserForBaimaoji, recentForBaimaoji)).toBe(false);
    expect(hasExplicitSelfieRequest('脚呢', prevUserForBaimaoji, recentForBaimaoji)).toBe(false);
  });

  it('preserves selfie follow-up turns that actually belong to this bot in a dual-bot channel', () => {
    const channelWindow: RawContextMessage[] = [
      {
        id: 'm1',
        authorId: 'u1',
        authorName: '冰吊王',
        isBot: false,
        content: `<@${BOT_BAIMAOJI_ID}> 姐，拍张穿搭自拍给我看看`,
        createdTimestamp: 1000,
        hasImages: false,
      },
      {
        id: 'm2',
        authorId: BOT_BAIMAOJI_ID,
        authorName: '白毛姬',
        isBot: true,
        content: '哎呀，真是拿你没办法，姐姐这就现拍一张发给你。',
        createdTimestamp: 2000,
        hasImages: false,
        replyToMessageId: 'm1',
        replyToAuthorId: 'u1',
        replyToAuthorName: '冰吊王',
      },
      {
        id: 'm3',
        authorId: BOT_BAIHUJI_ID,
        authorName: '白虎姬',
        isBot: true,
        content: '才不拍给你看呢！',
        createdTimestamp: 2500,
        hasImages: false,
      },
    ];

    const recentForBaimaoji = extractRecentSelfieContextTurns({
      currentMessageId: 'm4',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });
    const prevUserForBaimaoji = resolvePreviousSameUserTurnText({
      userId: 'u1',
      currentMessageId: 'm4',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });

    expect(recentForBaimaoji).toHaveLength(2);
    expect(recentForBaimaoji[0]).toContain('现拍一张发给你');
    expect(prevUserForBaimaoji).toContain('拍张穿搭自拍给我看看');
    expect(hasExplicitSelfieRequest('看看', prevUserForBaimaoji, recentForBaimaoji)).toBe(true);
  });

  it('preserves shared role-mention human turns replied to by both bots', () => {
    const channelWindow: RawContextMessage[] = [
      {
        id: 'm-shared',
        authorId: 'u1',
        authorName: '黑屌王',
        isBot: false,
        content: '@后宫 拍张全身自拍给我看看',
        createdTimestamp: 1000,
        hasImages: false,
      },
      {
        id: 'm-b1',
        authorId: BOT_BAIHUJI_ID,
        authorName: '白虎姬',
        isBot: true,
        content: '这就拍给你看！',
        createdTimestamp: 2000,
        hasImages: true,
        replyToMessageId: 'm-shared',
        replyToAuthorId: 'u1',
        replyToAuthorName: '黑屌王',
      },
      {
        id: 'm-b2',
        authorId: BOT_BAIMAOJI_ID,
        authorName: '白离卿',
        isBot: true,
        content: '拿去吧，姐姐顺手拍了一张。',
        createdTimestamp: 2500,
        hasImages: true,
        replyToMessageId: 'm-shared',
        replyToAuthorId: 'u1',
        replyToAuthorName: '黑屌王',
      },
    ];

    const recentForBaimaoji = extractRecentSelfieContextTurns({
      currentMessageId: 'm-followup',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });
    const prevUserForBaimaoji = resolvePreviousSameUserTurnText({
      userId: 'u1',
      currentMessageId: 'm-followup',
      botId: BOT_BAIMAOJI_ID,
      resetAt: 0,
      channelWindow,
    });

    expect(recentForBaimaoji).toHaveLength(2);
    expect(recentForBaimaoji[0]).toContain('顺手拍了一张');
    expect(prevUserForBaimaoji).toContain('拍张全身自拍给我看看');
  });

  it('maps auto OC preset to baimaoji_sister when card is baimaoji-sister instead of falling back to crimson_camellia', async () => {
    const mockProfiles: AiOcProfile[] = [
      {
        id: 'crimson_camellia',
        name: '🌺 红椿金樱和风少女',
        description: '白虎姬自设',
        visualSummaryZh: '红瞳少女',
        appearance: 'girl, crimson eyes, mole under left eye,',
        costumePortrait: 'black halter top,',
        costumeUpper: 'black halter top, mini skirt,',
        costumeFull: 'black halter top, mini skirt, sandals,',
        silhouetteGuard: '',
        defaultThemeHint: 'veranda',
      },
      {
        id: 'baimaoji_sister',
        name: '🌙 银月琥珀慵懒御姐',
        description: '白毛姬专属御姐自设',
        visualSummaryZh: '铂金银白大波浪长发、鎏金琥珀眼眸、丰腴高挑御姐',
        appearance: 'girl, mature female, platinum silver-white wavy hair, golden-amber eyes,',
        costumePortrait: 'black velvet halter qipao,',
        costumeUpper: 'black velvet halter qipao, high slit,',
        costumeFull: 'black velvet halter qipao, high slit, stiletto heels,',
        silhouetteGuard: '-1.2::crimson eyes, mole under eye::,',
        defaultThemeHint: 'lounge',
      },
    ];

    const autoForSister = resolveActiveOcProfile(
      { ...DEFAULT_AI_SELFIE_CONFIG, ocPreset: 'auto' },
      mockProfiles,
      'baimaoji_sister',
    );
    expect(autoForSister.id).toBe('baimaoji_sister');

    const autoDefault = resolveActiveOcProfile(
      { ...DEFAULT_AI_SELFIE_CONFIG, ocPreset: 'auto' },
      mockProfiles,
    );
    expect(autoDefault.id).toBe('crimson_camellia');

    // End-to-end through AiService when activeCardId === 'baimaoji-sister'
    const tmpPacksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-multibot-'));
    const db = createDatabase(':memory:');
    try {
      const guildConfigRepo = new GuildConfigRepo(db);
      const aiMemoryRepo = new AiMemoryRepo(db);
      const packStore = new AiPackStore(tmpPacksDir);
      packStore.ensureInitialized();
      packStore.saveCard({
        ...createBuiltinDefaultCard(),
        id: 'baimaoji-sister',
        name: '白毛姬',
        personaName: '白毛姬',
        identityPrompt: '你是慵懒成熟的银发御姐白毛姬。',
      });

      const capturedSystemPrompts: string[] = [];
      const capturedModels: string[] = [];
      const mockLlm = new LlmClient(
        {
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'k',
          model: 'gemma-4-31b-rp-v0.3',
          fallbackModel: '',
          timeoutMs: 5000,
          maxRetries: 0,
          rateLimitMaxRetries: 0,
        },
        {
          fetchFn: async (_url, init) => {
            const body = JSON.parse(String(init?.body ?? '{}')) as {
              model?: string;
              messages?: Array<{ role: string; content: string }>;
            };
            if (body.model) capturedModels.push(body.model);
            const sys = (body.messages ?? [])
              .filter((m) => m.role === 'system')
              .map((m) => m.content)
              .join('\n');
            capturedSystemPrompts.push(sys);
            return new Response(
              JSON.stringify({
                model: 'gemma-4-31b-rp-v0.3',
                choices: [
                  {
                    message: { role: 'assistant', content: '行吧，姐姐拍一张给你瞧瞧。' },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        },
      );

      const fakeOcStore = {
        listProfiles: () => mockProfiles,
        listPoses: () => [],
        getProfile: (id: string) => mockProfiles.find((p) => p.id === id),
        getFilePath: () => '',
      } as unknown as AiOcPresetStore;

      const aiService = new AiService(
        guildConfigRepo,
        aiMemoryRepo,
        mockLlm,
        fetch,
        packStore,
        () => true,
        'Asia/Shanghai',
        undefined,
        fakeOcStore,
      );
      aiService.setGuildActiveCard('g-sister', 'baimaoji-sister');

      expect(aiService.resolveActiveOcProfile(undefined, 'g-sister').id).toBe('baimaoji_sister');

      const reply = await aiService.generateReply(
        {
          guildId: 'g-sister',
          channelId: 'c1',
          userId: 'u1',
          userName: 'icebear',
          messageId: 'msg-1',
          userContent: '白毛姬给我发张全身自拍看看',
        },
        BOT_BAIMAOJI_ID,
      );
      expect(reply.ok).toBe(true);
      if (reply.ok) {
        expect(reply.model).toBe('gemma-4-31b-rp-v0.3');
        expect(reply.selfiePrompt?.charCaptions[0]?.char_caption).toContain('golden-amber eyes');
        expect(reply.selfiePrompt?.charCaptions[0]?.char_caption).not.toContain('crimson eyes');
      }
      expect(capturedModels).toEqual(['gemma-4-31b-rp-v0.3']);
      expect(capturedSystemPrompts[0]).toContain('鎏金琥珀眼眸');
      expect(capturedSystemPrompts[0]).not.toContain('红瞳少女');
    } finally {
      db.close();
      fs.rmSync(tmpPacksDir, { recursive: true, force: true });
    }
  });

  it('protects 白毛姬 and 白离卿 in input sanitizer, maps persona 白离卿 to baimaoji_sister, and strips both fillers in shot planner', () => {
    expect(BUILTIN_PROTECTED_TERMS).toContain('白毛姬');
    expect(BUILTIN_PROTECTED_TERMS).toContain('白离卿');
    expect(inferCardPreferredOcId({ personaName: '白毛姬' })).toBe('baimaoji_sister');
    expect(inferCardPreferredOcId({ personaName: '白离卿' })).toBe('baimaoji_sister');
    expect(
      shouldRunSidecarShotPlanner({
        baseSpec: { framing: 'upper', aspect: '2:3', style: 'anime', nsfw: false },
        userContent: '白毛姬给我发张自拍看看',
        assistantReply: '拿去看吧。',
      }),
    ).toBe(false);
    expect(
      shouldRunSidecarShotPlanner({
        baseSpec: { framing: 'upper', aspect: '2:3', style: 'anime', nsfw: false },
        userContent: '白离卿给我发张自拍看看',
        assistantReply: '拿去看吧。',
      }),
    ).toBe(false);
  });

  it('infers ink-black Style 08 hair line tone for jet-black straight hair (never cool-indigo or pale-gold) even when eyes are golden-amber', () => {
    const blackHairAmberEyeOc: AiOcProfile = {
      id: 'baimaoji_sister',
      name: '🌙 墨发琥珀慵懒御姐 · 白离卿',
      description: '白离卿黑长直御姐自设',
      visualSummaryZh: '及腰乌黑长直发、半阖鎏金琥珀眼眸',
      baseAppearance:
        'girl, mature female, tall, very long straight jet-black hair, silky straight black hair, half-lidded golden-amber eyes, tiny mole under mouth on right side, fair porcelain skin,',
      appearance:
        'girl, mature female, tall, very long straight jet-black hair, silky straight black hair, half-lidded golden-amber eyes, tiny mole under mouth on right side, fair porcelain skin,',
      costumePortrait: 'black velvet halter cheongsam,',
      costumeUpper: 'black velvet halter cheongsam, high slit,',
      costumeFull: 'black velvet halter cheongsam, high slit, stiletto heels,',
      costumeNsfw: 'completely nude, topless, bare breasts, bottomless, pussy, pink pussy, hairless,',
      silhouetteGuard: '-1.2::crimson eyes, silver hair, wavy hair::,',
      defaultThemeHint: 'luxury penthouse lounge',
    };
    const compiledNsfw = compileOcSelfiePrompt({
      oc: blackHairAmberEyeOc,
      spec: { framing: 'full', style: 'anime', nsfw: true },
      userContent: '白离卿来张涩图',
      allowNsfw: true,
    });
    expect(compiledNsfw.prompt).toContain('thin ink-black lines');
    expect(compiledNsfw.prompt).not.toContain('thin cool-indigo lines');
    expect(compiledNsfw.prompt).not.toContain('thin pale-gold lines');
  });

  it('loads baimaoji_sister 14-outfit bare-forehead black-straight-hair ruby-eyed wardrobe from private oc-presets.json when present', () => {
    const ocPackPath = path.resolve('./data/ai-packs/oc-presets.json');
    if (!fs.existsSync(ocPackPath)) return;

    const store = new AiOcPresetStore(ocPackPath);
    const sister = store.getProfile('baimaoji_sister');
    expect(sister).toBeDefined();
    expect(sister!.name).toContain('白离卿');
    expect(sister!.baseAppearance).toContain('mature female');
    expect(sister!.baseAppearance).toContain('black hair');
    expect(sister!.baseAppearance).toContain('straight');
    expect(sister!.baseAppearance).toContain('no bangs');
    expect(sister!.baseAppearance).toContain('bare forehead');
    expect(sister!.baseAppearance).toContain('half-lidded deep crimson-burgundy eyes');
    expect(sister!.baseAppearance).toContain('tall, slender figure, large breasts, narrow waist, long slim legs');
    expect(sister!.defaultHairAccessory).toContain('two parallel thin silver bar hairpins');
    expect(sister!.baseAppearance).not.toContain('silver-white');
    expect(sister!.baseAppearance).not.toContain('wavy');
    expect(sister!.baseAppearance).not.toContain('mole under left eye');
    expect(sister!.baseAppearance).not.toMatch(/170cm|voluptuous|curvy hips/i);
    expect(sister!.silhouetteGuard).toContain('bangs');
    expect(sister!.silhouetteGuard).not.toContain('red eyes');
    expect(sister!.silhouetteGuard).not.toContain('flat chest');

    const outfits = listOcOutfits(sister!);
    expect(outfits).toHaveLength(14);
    expect(outfits.filter((o) => getOutfitOotdPool(o) === 'sfw')).toHaveLength(6);
    const nsfwOutfits = outfits.filter((o) => getOutfitOotdPool(o) === 'nsfw');
    expect(nsfwOutfits).toHaveLength(8);
    expect(outfits[0]?.costumeFull).toContain('double-breasted school blazer');
    expect(outfits[0]?.costumeFull).toContain('white double-stripe trim along hem');
    for (const o of outfits) {
      expect(o.hairAccessory ?? '').not.toMatch(/silver-white|wavy|waves|side-parted bangs/i);
      expect(o.silhouetteGuard).not.toMatch(/\bred eyes\b|\bcrimson eyes\b|\bflat chest\b/i);
      expect([o.costumePortrait, o.costumeUpper, o.costumeFull, o.costumeNsfw ?? ''].join(' ')).not.toMatch(
        /wide curvy hips|wide hips/i,
      );
    }
    for (const o of nsfwOutfits) {
      expect(o.costumeNsfw).toBeTruthy();
    }

    const activeOutfit = resolveActiveOcOutfit({
      oc: sister!,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, ocPreset: 'baimaoji_sister', outfitMode: 'ootd' },
    });
    const compiledSfw = compileOcSelfiePrompt({
      oc: sister!,
      activeOutfit,
      spec: { framing: 'full', style: 'anime', nsfw: false },
      userContent: '白离卿发张全身照看看',
      allowNsfw: true,
    });
    expect(compiledSfw.charCaptions[0]?.char_caption).toContain('mature female');
    expect(compiledSfw.charCaptions[0]?.char_caption).toContain('black hair');
    expect(compiledSfw.charCaptions[0]?.char_caption).toContain('no bangs');
    expect(compiledSfw.charCaptions[0]?.char_caption).not.toContain('mole under left eye');
    expect(compiledSfw.prompt.startsWith('0.66::artist:toosaka asagi::')).toBe(true);
    expect(compiledSfw.prompt).toContain('colored lineart, thin lineart, clean lineart');
    expect(compiledSfw.prompt).toContain('thin ink-black lines');
    expect(compiledSfw.prompt).not.toContain('thin cool-indigo lines');
    expect(compiledSfw.prompt).toContain('blue hair, indigo hair, purple hair');
    expect(compiledSfw.prompt).not.toContain('bare breasts');
    expect(compiledSfw.prompt).not.toMatch(/\bsweat\b/i);
    expect(compiledSfw.prompt).toContain('-1.2::');

    for (const outfit of outfits) {
      const compiledNsfw = compileOcSelfiePrompt({
        oc: sister!,
        activeOutfit: outfit,
        spec: { framing: 'full', style: 'anime', nsfw: true },
        userContent: '白离卿来张涩图',
        allowNsfw: true,
      });
      expect(compiledNsfw.prompt, `outfit=${outfit.id}`).toContain('thin ink-black lines');
      expect(compiledNsfw.prompt, `outfit=${outfit.id}`).not.toContain('thin cool-indigo lines');
      expect(compiledNsfw.prompt, `outfit=${outfit.id}`).not.toContain('thin periwinkle-silver lines');
      expect(compiledNsfw.prompt, `outfit=${outfit.id}`).not.toContain('thin crimson-rose lines');
      expect(compiledNsfw.prompt, `outfit=${outfit.id}`).not.toContain('thin pale-gold lines');
    }
  });

  it('loads baimaoji-sister card cleanly within modal limits, avoids oily cliché self-references in examples, and compiles with starlight-v1', () => {
    const packsDir = path.resolve('./data/ai-packs');
    const cardPath = path.join(packsDir, 'cards', 'baimaoji-sister.json');
    if (!fs.existsSync(cardPath)) return;

    const store = new AiPackStore(packsDir);
    const card = store.getCard('baimaoji-sister');
    expect(card).toBeTruthy();
    expect(card!.personaName).toBe('白离卿');
    expect(card!.identityPrompt.length).toBeGreaterThan(200);
    expect(card!.identityPrompt.length).toBeLessThanOrEqual(4000);
    expect(card!.soulPrompt.length).toBeGreaterThan(600);
    expect(card!.soulPrompt.length).toBeLessThanOrEqual(4000);
    expect(card!.worldbook.length).toBeLessThanOrEqual(4000);
    expect(card!.exampleDialogue).toContain('<example_1>');
    expect(card!.exampleDialogue).toContain('<example_5>');
    expect(card!.exampleDialogue).not.toMatch(/哎呀|小笨蛋|小家伙|真是拿你没办法|姐姐帮你|往姐姐怀里靠|姐姐可不吃/);
    expect(card!.exampleDialogue).not.toMatch(/企划案|初审|零分退回|破产赛道|零收益投资|行为艺术|反面典型/);

    const preset = store.getPreset('starlight-v1');
    if (!preset) return;
    const compiled = compileBreaklimitMessages({
      preset,
      card: card!,
      antiClichePromptEnabled: true,
      memoryEnabled: false,
      guildMemories: [],
      channelMemories: [],
      userMemories: [],
      currentUserName: '路人甲',
      speakerDesc: '路人甲',
      activeProfiles: [],
      combinedHistory: [],
      finalUserMessageContent: '[2026-12-11 21:00] [路人甲]: 刚梭哈输光了求安慰',
      scanCorpusLower: '刚梭哈输光了求安慰',
    });
    const systemText = compiled.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n');
    expect(systemText).toContain('# 身份设定：白离卿');
    expect(systemText).toContain('## 对话示例');
    expect(systemText).toContain('<example_5>');
  });

  it('enforces baimaoji-sister v3.2.0 owner-pampering senpai persona, fixed 主人 addressing, and zero biting/pushback toward 黑屌王', () => {
    const packsDir = path.resolve('./data/ai-packs');
    const cardPath = path.join(packsDir, 'cards', 'baimaoji-sister.json');
    if (!fs.existsSync(cardPath)) return;

    const store = new AiPackStore(packsDir);
    const card = store.getCard('baimaoji-sister');
    expect(card).toBeTruthy();
    expect(card!.version).toBe('3.2.0');
    expect(card!.personaName).toBe('白离卿');

    // Compact modal bounds (~2500-3200 chars core prompts, each <= 4000)
    expect(card!.identityPrompt.length).toBeLessThanOrEqual(4000);
    expect(card!.soulPrompt.length).toBeLessThanOrEqual(4000);
    expect(card!.worldbook.length).toBeLessThanOrEqual(4000);
    const corePromptChars =
      card!.identityPrompt.length + card!.soulPrompt.length + card!.worldbook.length;
    expect(corePromptChars).toBeGreaterThanOrEqual(2500);
    expect(corePromptChars).toBeLessThanOrEqual(3200);

    // Visual anchors preserved (170cm bare-forehead black straight hair, double silver hairpins, crimson eyes, no glasses)
    expect(card!.identityPrompt).toContain('170cm');
    expect(card!.identityPrompt).toContain('无刘海');
    expect(card!.identityPrompt).toContain('黑长直');
    expect(card!.identityPrompt).toContain('双银一字发夹');
    expect(card!.identityPrompt).toContain('酒红眸');
    expect(card!.identityPrompt).toContain('不戴眼镜');

    // v3.2.0 owner-pampering tone & fixed 主人 addressing across description / identityPrompt / soulPrompt / worldbook
    expect(card!.description).toContain('年上从容宠溺');
    expect(card!.description).toContain('主人');
    expect(card!.identityPrompt).toContain('年上从容宠溺');
    expect(card!.identityPrompt).toContain('成熟撩人');
    expect(card!.identityPrompt).toContain('主人');
    expect(card!.identityPrompt).toMatch(/换.*称呼|其他称呼/);
    expect(card!.soulPrompt).toContain('年上从容宠溺');
    expect(card!.soulPrompt).toContain('成熟撩人');
    expect(card!.soulPrompt).toContain('主人');
    expect(card!.soulPrompt).toMatch(/换.*称呼|别的称呼|其他称呼/);
    expect(card!.worldbook).toContain('黑屌王');
    expect(card!.worldbook).toContain('主人');

    // Keep regular-member sharp surfing senpai & 白虎姬 sister dynamic
    expect(card!.identityPrompt).toContain('普通群友');
    expect(card!.identityPrompt).toContain('白虎姬');
    expect(card!.soulPrompt).toContain('清醒反忽悠');
    expect(card!.soulPrompt).toContain('白虎姬');

    // Legacy v3.1.1 biting/pushback toward 黑屌王 completely removed
    const combinedPersonaText = [
      card!.description ?? '',
      card!.identityPrompt,
      card!.soulPrompt,
      card!.worldbook,
    ].join('\n');
    expect(combinedPersonaText).not.toMatch(
      /先攻后破防|嘴上照样爱挑刺逗他|日常带刺偏心|坏心眼主导拉扯|嘴硬失态/,
    );

    // Entire exampleDialogue has zero 姐姐 self-reference or oily clichés
    expect(card!.exampleDialogue).not.toMatch(
      /姐姐|哎呀|小笨蛋|小家伙|真拿你没办法|真是拿你没办法/,
    );

    // example_5 specifically demonstrates warm, mature pampering toward 黑屌王 with natural 主人 addressing
    const example5Match = card!.exampleDialogue.match(/<example_5>([\s\S]*?)<\/example_5>/);
    expect(example5Match).not.toBeNull();
    const example5Body = example5Match![1] ?? '';
    expect(example5Body).toContain('黑屌王：');
    expect(example5Body).toContain('白离卿：');

    const sisterRepliesInExample5 = example5Body
      .split(/\n(?=黑屌王：|白离卿：)/)
      .filter((segment) => segment.trim().startsWith('白离卿：'))
      .join('\n');
    expect((sisterRepliesInExample5.match(/主人/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(sisterRepliesInExample5).not.toMatch(
      /啧|盘问|欠我|赔罪|既往不咎|装乖|不客气|喂喂|行了行了/,
    );
    expect(sisterRepliesInExample5).not.toMatch(/\*[^*]+\*|（[^）]+）/);

    // Compiles cleanly with starlight-v1 for 黑屌王 speaker context
    const preset = store.getPreset('starlight-v1');
    if (!preset) return;
    const compiled = compileBreaklimitMessages({
      preset,
      card: card!,
      antiClichePromptEnabled: true,
      memoryEnabled: false,
      guildMemories: [],
      channelMemories: [],
      userMemories: [],
      currentUserName: '黑屌王',
      speakerDesc: '黑屌王（核心偏爱）',
      activeProfiles: [],
      combinedHistory: [],
      finalUserMessageContent: '[2026-12-17 01:00] [黑屌王]: 刚忙完有点累，陪我聊会儿',
      scanCorpusLower: '刚忙完有点累，陪我聊会儿',
    });
    const systemText = compiled.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n');
    expect(systemText).toContain('年上从容宠溺');
    expect(systemText).toContain('主人');
    expect(systemText).not.toMatch(/先攻后破防|嘴上照样爱挑刺逗他/);
  });
});
