import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AiOcPresetStore } from '../../src/services/ai/selfie/selfiePresetStore.js';
import {
  buildOcChatStatusPrompt,
  inferOcSelfieSpecFromTurn,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import {
  matchWardrobeOutfitByKeywords,
  getOutfitOotdPool,
  resolveActiveOcOutfit,
} from '../../src/services/ai/selfie/selfieOutfitsAndOotd.js';
import {
  sanitizeExternalOutfitPreset,
  sanitizeStoredAiSelfieConfig,
} from '../../src/services/ai/selfie/selfieExternalSanitizer.js';
import {
  EXPLICIT_FULL_NUDE_REQUEST_RE,
  NSFW_OUTFIT_EXPOSURE_NEG15_TERMS,
  NSFW_UNDRESS_NEG15_TERMS,
  DEFAULT_AI_SELFIE_CONFIG,
  type AiOcProfile,
  type OcOutfitPreset,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

const SFW_OUTFIT_1: OcOutfitPreset = {
  id: 'sfw_school',
  name: '🎀 学院水手服',
  summaryZh: '白色水手领短袖配藏青百褶短裙与过膝袜',
  ootdEligible: true,
  ootdPool: 'sfw',
  costumePortrait: 'white sailor collar blouse, navy ribbon tie,',
  costumeUpper: 'white sailor collar blouse, navy ribbon tie, navy pleated mini skirt,',
  costumeFull:
    'white sailor collar blouse, navy ribbon tie, navy pleated mini skirt, white thighhighs, dark loafers,',
  silhouetteGuard: '-1.2::kimono, maid dress::,',
};

const SFW_OUTFIT_2: OcOutfitPreset = {
  id: 'sfw_cozy',
  name: '🛋️ 针织居家服',
  summaryZh: '米白针织开衫配奶油吊带与居家短裤',
  ootdEligible: true,
  costumePortrait: 'cream knit cardigan, pastel camisole,',
  costumeUpper: 'cream knit cardigan, pastel camisole, soft lounge shorts,',
  costumeFull: 'cream knit cardigan, pastel camisole, soft lounge shorts, bare feet,',
  silhouetteGuard: '-1.2::shoes, boots::,',
};

const NSFW_OUTFIT_MAID: OcOutfitPreset = {
  id: 'nsfw_french_maid',
  name: '🖤 镂空蕾丝情趣女仆',
  summaryZh: '黑色缎面吊带情趣女仆裙、半透明蕾丝围裙与黑丝吊袜带',
  ootdEligible: false,
  ootdPool: 'nsfw',
  hairAccessory: 'black lace maid headdress with white frills,',
  bodyAnchors: 'dewy collarbone, slender waist, curvy hips,',
  costumePortrait: 'black lace maid headdress, velvet choker, open-front black satin maid bodice,',
  costumeUpper:
    'black satin corset maid dress, sheer white frilly apron, deep cleavage, satin ribbon garter straps,',
  costumeFull:
    'black satin corset maid dress, sheer white frilly apron, satin ribbon garter straps, sheer black lace-top thighhigh stockings, black mary janes,',
  costumeNsfw:
    'open-front black satin maid dress, sheer frilly apron pulled aside, topless, bare breasts, pink nipples, bottomless, pink pussy, hairless, no panties, garter straps, sheer black thighhigh stockings,',
  silhouetteGuard: '-1.2::school uniform, hoodie::,',
};

const NSFW_OUTFIT_SHIRT: OcOutfitPreset = {
  id: 'nsfw_boyfriend_shirt',
  name: '🤍 湿透白衬衫',
  summaryZh: '宽大微透男友白衬衫配真空修长双腿',
  ootdEligible: false,
  ootdPool: 'nsfw',
  costumePortrait: 'oversized white button-up shirt slipping off one shoulder, collarbones,',
  costumeUpper: 'oversized white button-up shirt, loosely buttoned front, bare shoulders,',
  costumeFull: 'oversized white button-up shirt, shirt hem covering hips, bare legs, bare feet,',
  costumeNsfw:
    'unbuttoned oversized white dress shirt wide open off shoulders, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no bra, no panties, bare legs,',
  silhouetteGuard: '',
};

const NSFW_OUTFIT_LEGACY_ELIGIBLE_FALSE: OcOutfitPreset = {
  id: 'nsfw_micro_bikini',
  name: '👙 极细比基尼',
  summaryZh: '酒红色极细系带比基尼配亮泽水珠肌理',
  ootdEligible: false,
  costumePortrait: 'burgundy halter bikini straps, wet collarbones,',
  costumeUpper: 'burgundy string bikini top, wet skin,',
  costumeFull: 'burgundy string bikini swimsuit, bare waist, bare legs, barefoot,',
  costumeNsfw:
    'untied burgundy micro bikini strings slipping off, topless, bare breasts, nipples, bottomless, pink pussy, hairless, no panties,',
  silhouetteGuard: '',
};

const MIXED_WARDROBE_OC: AiOcProfile = {
  id: 'test_nsfw_ootd_oc',
  name: '测试自设',
  description: '含日常与 NSFW 双衣柜的测试自设',
  visualSummaryZh: '银白长发、绯红眼眸、精致少女感',
  baseAppearanceZh: '银白长发、绯红眼眸、白皙肌肤',
  baseAppearance: 'girl, long silver hair, crimson eyes, fair skin, slender figure,',
  appearance: 'girl, long silver hair, crimson eyes, fair skin, slender figure,',
  bodyAnchors: 'smooth dewy skin, slender waist, curvy,',
  costumeNsfw:
    'completely nude, crimson silk ribbon at neck, topless, bare breasts, pink nipples, bottomless, pink pussy, hairless, no bra, no panties,',
  costumePortrait: SFW_OUTFIT_1.costumePortrait,
  costumeUpper: SFW_OUTFIT_1.costumeUpper,
  costumeFull: SFW_OUTFIT_1.costumeFull,
  silhouetteGuard: '',
  defaultThemeHint: 'dim cozy bedroom, warm amber bedside lamp glow',
  outfits: [
    SFW_OUTFIT_1,
    SFW_OUTFIT_2,
    NSFW_OUTFIT_MAID,
    NSFW_OUTFIT_SHIRT,
    NSFW_OUTFIT_LEGACY_ELIGIBLE_FALSE,
  ],
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('NSFW OOTD pool helper, sanitizer round-trip, and 3-mode rotation', () => {
  it('resolves outfit pool from explicit ootdPool with backward-compatible ootdEligible fallback', () => {
    expect(getOutfitOotdPool(SFW_OUTFIT_1)).toBe('sfw');
    expect(getOutfitOotdPool(SFW_OUTFIT_2)).toBe('sfw');
    expect(getOutfitOotdPool(NSFW_OUTFIT_MAID)).toBe('nsfw');
    expect(getOutfitOotdPool(NSFW_OUTFIT_LEGACY_ELIGIBLE_FALSE)).toBe('nsfw');
    expect(
      getOutfitOotdPool({
        ...SFW_OUTFIT_1,
        ootdEligible: true,
        ootdPool: 'nsfw',
      }),
    ).toBe('nsfw');
    expect(
      getOutfitOotdPool({
        ...NSFW_OUTFIT_MAID,
        ootdEligible: false,
        ootdPool: 'sfw',
      }),
    ).toBe('sfw');
  });

  it('round-trips ootdPool and 3-mode outfitMode through external and stored config sanitizers', () => {
    const nsfwParsed = sanitizeExternalOutfitPreset({
      id: 'maid_set',
      name: '情趣女仆',
      summaryZh: '蕾丝围裙',
      ootdEligible: false,
      ootdPool: 'nsfw',
      costumePortrait: 'maid headdress, lace collar,',
      costumeUpper: 'black maid dress, white apron,',
      costumeFull: 'black maid dress, white apron, black thighhighs,',
      costumeNsfw: 'open maid dress, topless, bare breasts, nipples, bottomless, pink pussy,',
    });
    expect(nsfwParsed?.ootdPool).toBe('nsfw');
    expect(nsfwParsed?.costumeNsfw).toContain('open maid dress');

    const sfwParsed = sanitizeExternalOutfitPreset({
      id: 'day_set',
      ootdPool: 'sfw',
      costumePortrait: 'white blouse,',
    });
    expect(sfwParsed?.ootdPool).toBe('sfw');

    const invalidPoolParsed = sanitizeExternalOutfitPreset({
      id: 'unknown_pool_set',
      ootdPool: 'vip_only',
      costumePortrait: 'white blouse,',
    });
    expect(invalidPoolParsed?.ootdPool).toBeUndefined();

    // Reserved rotation mode IDs must be rejected as external outfit IDs
    expect(sanitizeExternalOutfitPreset({ id: 'ootd', costumePortrait: 'blouse,' })).toBeNull();
    expect(
      sanitizeExternalOutfitPreset({ id: 'ootd_nsfw', costumePortrait: 'blouse,' }),
    ).toBeNull();
    expect(sanitizeExternalOutfitPreset({ id: 'ootd_all', costumePortrait: 'blouse,' })).toBeNull();

    // Stored selfie config preserves ootd / ootd_nsfw / ootd_all / valid locked outfit ID
    expect(sanitizeStoredAiSelfieConfig({ outfitMode: 'ootd' }).outfitMode).toBe('ootd');
    expect(sanitizeStoredAiSelfieConfig({ outfitMode: 'ootd_nsfw' }).outfitMode).toBe('ootd_nsfw');
    expect(sanitizeStoredAiSelfieConfig({ outfitMode: 'ootd_all' }).outfitMode).toBe('ootd_all');
    expect(sanitizeStoredAiSelfieConfig({ outfitMode: 'nsfw_french_maid' }).outfitMode).toBe(
      'nsfw_french_maid',
    );
    expect(sanitizeStoredAiSelfieConfig({ outfitMode: 'invalid mode!!' }).outfitMode).toBe('ootd');

    // End-to-end load through AiOcPresetStore preserves ootdPool
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-nsfw-ootd-'));
    tempDirs.push(tmpDir);
    const presetsFile = path.join(tmpDir, 'oc-presets.json');
    fs.writeFileSync(
      presetsFile,
      JSON.stringify({ schemaVersion: 2, profiles: [MIXED_WARDROBE_OC] }),
      'utf8',
    );
    const store = new AiOcPresetStore(presetsFile);
    const loaded = store.getProfile(MIXED_WARDROBE_OC.id);
    expect(loaded?.outfits?.[0]?.ootdPool).toBe('sfw');
    expect(loaded?.outfits?.[2]?.ootdPool).toBe('nsfw');
    expect(loaded?.outfits?.[4]?.ootdPool).toBeUndefined();
    expect(getOutfitOotdPool(loaded!.outfits![4]!)).toBe('nsfw');
  });

  it('rotates strictly within SFW pool (ootd), NSFW pool (ootd_nsfw), full wardrobe (ootd_all), or locked ID', () => {
    const baseMs = Date.UTC(2026, 4, 1, 4, 0, 0); // 2026-05-01 12:00 Asia/Shanghai
    const dayMs = 86_400_000;

    // 1. ootd: strictly SFW outfits
    const sfwIds = new Set<string>();
    for (let d = 0; d < 6; d += 1) {
      const picked = resolveActiveOcOutfit({
        oc: MIXED_WARDROBE_OC,
        selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd', ootdOffset: 0 },
        nowMs: baseMs + d * dayMs,
      });
      expect(getOutfitOotdPool(picked)).toBe('sfw');
      sfwIds.add(picked.id);
    }
    expect([...sfwIds].sort()).toEqual(['sfw_cozy', 'sfw_school']);

    // 2. ootd_nsfw: strictly NSFW outfits (including legacy ootdEligible: false)
    const nsfwIds = new Set<string>();
    for (let d = 0; d < 6; d += 1) {
      const picked = resolveActiveOcOutfit({
        oc: MIXED_WARDROBE_OC,
        selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd_nsfw', ootdOffset: 0 },
        nowMs: baseMs + d * dayMs,
      });
      expect(getOutfitOotdPool(picked)).toBe('nsfw');
      nsfwIds.add(picked.id);
    }
    expect([...nsfwIds].sort()).toEqual([
      'nsfw_boyfriend_shirt',
      'nsfw_french_maid',
      'nsfw_micro_bikini',
    ]);

    // Offset deterministically advances within ootd_nsfw pool
    const offset0 = resolveActiveOcOutfit({
      oc: MIXED_WARDROBE_OC,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd_nsfw', ootdOffset: 0 },
      nowMs: baseMs,
    });
    const offset1 = resolveActiveOcOutfit({
      oc: MIXED_WARDROBE_OC,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd_nsfw', ootdOffset: 1 },
      nowMs: baseMs,
    });
    expect(offset1.id).not.toBe(offset0.id);
    expect(getOutfitOotdPool(offset1)).toBe('nsfw');

    // 3. ootd_all: rotates across all 5 outfits (SFW + NSFW)
    const allIds = new Set<string>();
    for (let d = 0; d < 5; d += 1) {
      const picked = resolveActiveOcOutfit({
        oc: MIXED_WARDROBE_OC,
        selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd_all', ootdOffset: 0 },
        nowMs: baseMs + d * dayMs,
      });
      allIds.add(picked.id);
    }
    expect(allIds.size).toBe(5);

    // 4. Locked outfit ID always returns that outfit regardless of day/offset
    for (let d = 0; d < 4; d += 1) {
      const locked = resolveActiveOcOutfit({
        oc: MIXED_WARDROBE_OC,
        selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'nsfw_french_maid', ootdOffset: d },
        nowMs: baseMs + d * dayMs,
      });
      expect(locked.id).toBe('nsfw_french_maid');
    }

    // 5. Unknown outfitMode falls back to SFW pool
    const unknownFallback = resolveActiveOcOutfit({
      oc: MIXED_WARDROBE_OC,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'nonexistent_id', ootdOffset: 0 },
      nowMs: baseMs,
    });
    expect(getOutfitOotdPool(unknownFallback)).toBe('sfw');

    // 6. Empty NSFW pool falls back cleanly to outfits instead of crashing
    const sfwOnlyOc: AiOcProfile = {
      ...MIXED_WARDROBE_OC,
      outfits: [SFW_OUTFIT_1, SFW_OUTFIT_2],
    };
    const emptyNsfwFallback = resolveActiveOcOutfit({
      oc: sfwOnlyOc,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd_nsfw', ootdOffset: 0 },
      nowMs: baseMs,
    });
    expect(['sfw_school', 'sfw_cozy']).toContain(emptyNsfwFallback.id);
  });
});

describe('Three-tier dressing & undress guardrails in compileOcSelfiePrompt', () => {
  it('Tier 1 (SFW channel selfie with NSFW outfit): uses converged costumeUpper/Full and SFW style without explicit tags', () => {
    const upperShot = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      spec: { framing: 'upper', nsfw: false },
      userContent: '发张自拍看看',
      allowNsfw: true,
    });
    expect(upperShot.nsfw).toBe(false);
    expect(upperShot.spoiler).toBe(false);
    expect(upperShot.outfitId).toBe('nsfw_french_maid');
    const upperCap = upperShot.charCaptions[0]?.char_caption ?? '';
    expect(upperCap).toContain('black satin corset maid dress');
    expect(upperCap).toContain('sheer white frilly apron');
    expect(upperCap).not.toMatch(/\b(?:topless|bottomless|nipples?|pussy|completely\s+nude)\b/i);
    expect(upperShot.prompt).not.toMatch(/^nsfw,/i);
    expect(upperShot.prompt).not.toContain('mosaic censoring');

    const fullShot = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      spec: { framing: 'full', nsfw: false },
      userContent: '看看今天的穿搭',
      allowNsfw: true,
    });
    expect(fullShot.nsfw).toBe(false);
    expect(fullShot.spoiler).toBe(false);
    const fullCap = fullShot.charCaptions[0]?.char_caption ?? '';
    expect(fullCap).toContain('black mary janes');
    expect(fullCap).not.toMatch(/\b(?:topless|bottomless|nipples?|pussy)\b/i);
  });

  it('Tier 2 (NSFW request without full-nude intent): wears outfit costumeNsfw and omits garment-erasing neg terms', () => {
    const compiled = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      spec: { framing: 'full', pose: 'nsfw_open', nsfw: true },
      userContent: '来张涩图看看',
      allowNsfw: true,
    });

    expect(compiled.nsfw).toBe(true);
    expect(compiled.spoiler).toBe(true);
    expect(compiled.outfitId).toBe('nsfw_french_maid');

    const cap = compiled.charCaptions[0]?.char_caption ?? '';
    expect(cap).toContain('open-front black satin maid dress');
    expect(cap).toContain('sheer frilly apron pulled aside');
    expect(cap).toContain('pink nipples');
    expect(cap).toContain('pink pussy');
    expect(cap).not.toContain('completely nude');

    // Targeted anti-cover terms + anti-censor terms MUST be present
    const neg15Match = compiled.prompt.match(/-1\.5::([^:]+)::/);
    expect(neg15Match).not.toBeNull();
    const neg15Inner = neg15Match?.[1] ?? '';
    expect(neg15Inner).toContain(NSFW_OUTFIT_EXPOSURE_NEG15_TERMS);
    expect(neg15Inner).toContain('mosaic censoring');

    // Garment-erasing terms from full NSFW_UNDRESS_NEG15_TERMS must NOT be injected
    for (const forbiddenTerm of [
      'bra',
      'bikini',
      'camisole',
      'shirt',
      'halter top',
      'qipao',
      'dress',
      'skirt',
      'shorts',
    ]) {
      expect(neg15Inner).not.toMatch(new RegExp(`\\b${forbiddenTerm}\\b`, 'i'));
    }
  });

  it('Tier 2 preserves erotic shirt outfit and strips crotch-hand conflict when pose intentionally spreads pussy', () => {
    const spreadShot = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_SHIRT,
      spec: {
        framing: 'full',
        action: 'lying on back, spread legs, spreading own pussy, blush',
        nsfw: true,
      },
      userContent: '发张掰开腿的涩图',
      allowNsfw: true,
    });
    expect(spreadShot.nsfw).toBe(true);
    expect(spreadShot.spoiler).toBe(true);
    expect(spreadShot.charCaptions[0]?.char_caption).toContain(
      'unbuttoned oversized white dress shirt wide open off shoulders',
    );
    const neg15Inner = spreadShot.prompt.match(/-1\.5::([^:]+)::/)?.[1] ?? '';
    expect(neg15Inner).not.toMatch(/\bshirt\b/i);
    expect(neg15Inner).not.toMatch(/\bhands covering crotch\b/i);
    expect(neg15Inner).toContain('covering breasts');
    expect(neg15Inner).toContain('pasties');
  });

  it('Tier 3 (explicit full-nude request with NSFW outfit): strips to oc.costumeNsfw and injects full NSFW_UNDRESS_NEG15_TERMS', () => {
    const fullNudePhrases = [
      '把衣服脱光来张全裸涩图',
      '一丝不挂发张色图',
      '不穿衣服来张涩图',
      'strip naked and send nsfw selfie',
      'completely nude photo please',
    ];
    for (const phrase of fullNudePhrases) {
      expect(EXPLICIT_FULL_NUDE_REQUEST_RE.test(phrase), `should match: ${phrase}`).toBe(true);
    }

    const stripped = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      spec: { framing: 'full', pose: 'nsfw_open', nsfw: true },
      userContent: '把衣服脱光来张全裸涩图',
      allowNsfw: true,
    });

    expect(stripped.nsfw).toBe(true);
    expect(stripped.spoiler).toBe(true);
    const cap = stripped.charCaptions[0]?.char_caption ?? '';
    expect(cap).toContain('completely nude');
    expect(cap).toContain('crimson silk ribbon at neck');
    expect(cap).not.toContain('open-front black satin maid dress');
    expect(stripped.prompt).toContain(NSFW_UNDRESS_NEG15_TERMS);
  });

  it('Tier 3 (daywear outfit without costumeNsfw in NSFW mode): strips to oc.costumeNsfw + full NSFW_UNDRESS_NEG15_TERMS', () => {
    const daywearNsfw = compileOcSelfiePrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: SFW_OUTFIT_1,
      spec: { framing: 'full', pose: 'nsfw_open', nsfw: true },
      userContent: '来张涩图看看',
      allowNsfw: true,
    });

    expect(daywearNsfw.nsfw).toBe(true);
    expect(daywearNsfw.spoiler).toBe(true);
    const cap = daywearNsfw.charCaptions[0]?.char_caption ?? '';
    expect(cap).toContain('completely nude');
    expect(cap).not.toContain('white sailor collar blouse');
    expect(daywearNsfw.prompt).toContain(NSFW_UNDRESS_NEG15_TERMS);
  });
});

describe('Dual-standard buildOcChatStatusPrompt for NSFW pool outfits', () => {
  it('injects dual-standard persona prompt in ordinary channels when active outfit is in NSFW pool', () => {
    const prompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      autoChannelMode: false,
    });

    expect(prompt).toContain(
      `- 今日私下穿搭（NSFW 情趣专场 OOTD）：**${NSFW_OUTFIT_MAID.name}**（${NSFW_OUTFIT_MAID.summaryZh}）。`,
    );
    expect(prompt).toContain('普通闲聊没问穿搭时绝不主动提起');
    expect(prompt).toContain('双标反差规则：若核心偏爱正主（黑屌王）问起或调侃今天穿什么');
    expect(prompt).not.toContain('冰吊王');
    expect(prompt).not.toContain('icebear');
    expect(prompt).toContain('傲娇嘴硬打马虎眼敷衍过去');
    expect(prompt).toContain('除非对方明确点名要看照片/自拍才害羞配合');

    // Legacy ootdEligible: false without explicit ootdPool also triggers NSFW pool wording
    const legacyPrompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_LEGACY_ELIGIBLE_FALSE,
      autoChannelMode: false,
    });
    expect(legacyPrompt).toContain('今日私下穿搭（NSFW 情趣专场 OOTD）');
    expect(legacyPrompt).toContain('双标反差规则');
  });

  it('injects open-showcase NSFW OOTD prompt in autoChannelMode channels', () => {
    const prompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: NSFW_OUTFIT_MAID,
      autoChannelMode: true,
    });

    expect(prompt).toContain(
      `- 今日初始穿搭（NSFW 情趣专场 OOTD）：**${NSFW_OUTFIT_MAID.name}**（${NSFW_OUTFIT_MAID.summaryZh}）。日常或暧昧开场可直接参考并娇羞展示这套情趣穿搭；若剧情中已进一步宽衣解带或彻底褪去衣物，请顺承最新亲密状态描写。`,
    );
    expect(prompt).not.toContain('双标反差规则');
    expect(prompt).not.toContain('今日私下穿搭');
  });

  it('preserves exact existing SFW OOTD status prompt wording for SFW pool outfits', () => {
    const ordinaryPrompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: SFW_OUTFIT_1,
      autoChannelMode: false,
    });
    expect(ordinaryPrompt).toContain(
      `- 今日初始穿搭（OOTD）：**${SFW_OUTFIT_1.name}**（${SFW_OUTFIT_1.summaryZh}）。群友平时问你今天穿什么按这套回答`,
    );
    expect(ordinaryPrompt).toContain('普通闲聊、插科打诨或对方没聊到穿搭时绝不主动提起衣服或配饰');
    expect(ordinaryPrompt).not.toContain('NSFW 情趣专场');

    const blockedNsfwPrompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: SFW_OUTFIT_1,
      photoRequested: false,
      autoChannelMode: false,
      blockedNsfwInNormalChannel: true,
    });
    expect(blockedNsfwPrompt).toContain('当前为普通公共频道，未触发相机快门（系统已拦截露骨私密部位出图');
    expect(blockedNsfwPrompt).toContain('严禁在回复中答应');
    expect(ordinaryPrompt).not.toContain('双标反差规则');

    const autoPrompt = buildOcChatStatusPrompt({
      oc: MIXED_WARDROBE_OC,
      activeOutfit: SFW_OUTFIT_1,
      autoChannelMode: true,
    });
    expect(autoPrompt).toContain(
      `- 今日初始穿搭（OOTD）：**${SFW_OUTFIT_1.name}**（${SFW_OUTFIT_1.summaryZh}）。日常开场可参考这套；若当前剧情中你已经宽衣解带或褪去衣物`,
    );
    expect(autoPrompt).not.toContain('NSFW 情趣专场');
  });
});

describe('OOTD reply hijack prevention (tie-breaking & active OOTD guard)', () => {
  const SIGNATURE_SFW: OcOutfitPreset = {
    id: 'crimson_signature',
    name: '🌸 绯樱招牌振袖',
    summaryZh: '招牌和风露肩振袖短裙',
    ootdEligible: true,
    ootdPool: 'sfw',
    keywordsZh: ['振袖', '和服'],
    costumePortrait: 'black sakura halter top, detached white sleeves,',
    costumeUpper: 'black sakura halter top, detached white sleeves, crimson obi mini skirt,',
    costumeFull:
      'black sakura halter top, detached white sleeves, crimson obi mini skirt, white thighhighs,',
    silhouetteGuard: '',
  };

  const OIRAN_MIKO_NSFW: OcOutfitPreset = {
    id: 'crimson_oiran_miko',
    name: '⛩️ 绯绳半褪凌乱巫女花魁振袖',
    summaryZh: '半褪露肩白绯巫女花魁振袖、绯红丝绳与和风绸带',
    ootdEligible: false,
    ootdPool: 'nsfw',
    keywordsZh: ['花魁', '巫女'],
    costumePortrait: 'off-shoulder white and crimson oiran miko robe, red silk rope,',
    costumeUpper: 'off-shoulder white and crimson oiran miko robe, red silk rope, crimson obi,',
    costumeFull:
      'off-shoulder white and crimson oiran miko robe, red silk rope, crimson obi, white tabi socks,',
    costumeNsfw:
      'loosened off-shoulder oiran miko robe wide open, red shibari silk rope, topless, bare breasts, pink nipples, bottomless, pink pussy, hairless, no panties,',
    silhouetteGuard: '',
  };

  const HIJACK_TEST_OC: AiOcProfile = {
    ...MIXED_WARDROBE_OC,
    id: 'crimson_camellia',
    outfits: [SIGNATURE_SFW, OIRAN_MIKO_NSFW],
  };

  it('prevents LLM reply describing active OOTD from hijacking crimson_oiran_miko to earlier crimson_signature', () => {
    const reply = '今天特意换了套半褪露肩的巫女花魁振袖，锁骨和腰上还缠着绯红丝绳呢~';

    // 1. Tie-breaking in matchWardrobeOutfitByKeywords favors preferredOutfitId (len 2 '花魁' vs len 2 '振袖')
    const matched = matchWardrobeOutfitByKeywords(HIJACK_TEST_OC, reply, 'crimson_oiran_miko');
    expect(matched?.id).toBe('crimson_oiran_miko');

    // 2. Full turn inference + prompt compilation keeps crimson_oiran_miko
    const spec = inferOcSelfieSpecFromTurn({
      oc: HIJACK_TEST_OC,
      activeOutfit: OIRAN_MIKO_NSFW,
      userContent: '看看今天的穿搭',
      assistantReply: reply,
      allowNsfw: true,
    });
    expect(spec).not.toBeNull();
    expect(spec?.outfitId).toBeUndefined();

    const compiled = compileOcSelfiePrompt({
      oc: HIJACK_TEST_OC,
      activeOutfit: OIRAN_MIKO_NSFW,
      spec: spec!,
      userContent: '看看今天的穿搭',
      allowNsfw: true,
    });
    expect(compiled.outfitId).toBe('crimson_oiran_miko');
    expect(compiled.nsfw).toBe(false);
    expect(compiled.charCaptions[0]?.char_caption).toContain('oiran miko robe');
    expect(compiled.charCaptions[0]?.char_caption).not.toContain('black sakura halter top');
  });

  it('keeps active OOTD even when reply contains a longer keyword from another outfit while describing today OOTD', () => {
    const ocWithLongerSfwKw: AiOcProfile = {
      ...HIJACK_TEST_OC,
      outfits: [
        { ...SIGNATURE_SFW, keywordsZh: ['振袖和服', '振袖'] },
        OIRAN_MIKO_NSFW,
      ],
    };

    const spec = inferOcSelfieSpecFromTurn({
      oc: ocWithLongerSfwKw,
      activeOutfit: OIRAN_MIKO_NSFW,
      userContent: '看看今天的穿搭',
      assistantReply: '今天换了这件超性感的振袖和服花魁装给你看~',
      allowNsfw: true,
    });
    expect(spec).not.toBeNull();
    expect(spec?.outfitId).toBeUndefined();
  });

  it('still allows legitimate reply-driven outfit change when user asks to change outfits (not asking for today OOTD)', () => {
    const spec = inferOcSelfieSpecFromTurn({
      oc: HIJACK_TEST_OC,
      activeOutfit: OIRAN_MIKO_NSFW,
      userContent: '换一身衣服发张自拍给我看看',
      assistantReply: '好吧好吧，这就帮你换上招牌和服给你拍一张~',
      allowNsfw: true,
    });
    expect(spec).not.toBeNull();
    expect(spec?.outfitId).toBe('crimson_signature');
  });
});
