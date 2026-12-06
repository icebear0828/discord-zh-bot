import { describe, expect, it } from 'vitest';
import {
  applyGarmentModsToCostume,
  inferGarmentModsFromText,
} from '../../src/services/ai/selfie/selfieOutfitsAndOotd.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import {
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import type {
  AiOcProfile,
  OcOutfitPreset,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

const BIKINI_OUTFIT: OcOutfitPreset = {
  id: 'crimson_gold_chain_bikini',
  name: '🔥 金链绯钻极窄微比基尼',
  summaryZh: '极窄绯红缎面微比基尼、细金身链与金脚链赤足',
  ootdPool: 'nsfw',
  keywordsZh: ['比基尼', '金链比基尼'],
  hairAccessory: 'tiny crimson camellia gold hairpin tucked behind left ear,',
  costumePortrait: 'delicate thin gold body chain,',
  costumeUpper:
    'delicate thin gold body chain, tiny crimson satin micro triangle bikini top, bare waist,',
  costumeFull:
    'delicate thin gold body chain linking neck to slender waist, tiny crimson satin micro triangle bikini top with gold chain straps, matching ultra-minimal crimson satin micro bikini bottom with delicate draped gold hip chains and ruby crystal drops, bare slender legs, delicate gold chain anklet on left ankle, bare feet,',
  costumeNsfw:
    'delicate thin gold body chain draped across bare collarbones and waist, tiny crimson satin micro triangle bikini cups slid completely aside on gold chains exposing bare breasts, pink nipples, tiny crimson satin micro bikini bottom with draped gold hip chains pulled aside, open crotch, no panties, pussy, pink pussy, hairless, bare slender legs, gold chain anklet,',
  silhouetteGuard: '-1.2::dress, skirt, shirt, jacket, stockings, shoes, boots::,',
};

const TEST_OC: AiOcProfile = {
  id: 'crimson_camellia',
  name: '🌺 红椿金樱和风少女',
  description: '测试自设',
  visualSummaryZh: '银白微粉长发、赤红眼眸、左眼下泪痣',
  appearance:
    'girl, very long silver-white hair, bright crimson-red eyes, tiny mole under left eye, fair porcelain skin, slender figure,',
  costumePortrait: BIKINI_OUTFIT.costumePortrait,
  costumeUpper: BIKINI_OUTFIT.costumeUpper,
  costumeFull: BIKINI_OUTFIT.costumeFull,
  costumeNsfw:
    'completely nude torso and hips, topless, bare breasts, pink nipples, bottomless, pussy, pink pussy, hairless, no bra, no panties, white thighhighs,',
  silhouetteGuard: BIKINI_OUTFIT.silhouetteGuard,
  defaultThemeHint: 'dim cozy bedroom, warm amber bedside lamp glow',
  outfits: [BIKINI_OUTFIT],
};

describe('selfie legwear & footwear removal regression (脱黑丝)', () => {
  it('parses noun-first, verb-first, ba-construction, and absence clauses as barefoot removal', () => {
    const removalCases = [
      'emmm 黑丝脱了吧',
      '黑丝脱了',
      '黑丝脱掉',
      '黑丝不要了',
      '黑丝别穿了',
      '黑丝扒了吧',
      '黑丝褪下来',
      '黑丝剥掉',
      '破洞黑丝脱了',
      '把黑丝脱了 保留比基尼',
      '把黑丝完完全全脱干净啦',
      '把这层碍事的破洞黑丝从我腿上剥掉',
      '把这双早就被汗水和蜜水浸得黏糊糊的破洞黑丝往下卷',
      '没了黑丝的包裹',
      '现在全身上下连一丝黑丝都没剩',
      '别穿黑丝了',
      '不穿黑丝',
      '没穿黑丝',
      '没穿袜子',
      '白丝脱了吧',
      '怎么还穿着黑丝',
      '黑丝怎么还没脱',
    ];

    for (const text of removalCases) {
      const mods = inferGarmentModsFromText(text);
      expect(mods.barefoot, `expected barefoot=true for: ${text}`).toBe(true);
      expect(mods.legwear, `expected bare legs for: ${text}`).toBe(
        'bare legs, barefoot, no socks, no shoes',
      );
    }
  });

  it('preserves stockings when removal is negated, when tearing stockings, or when swapping to another stocking', () => {
    const keepBlackCases = [
      '黑丝别脱',
      '别脱黑丝',
      '黑丝不要脱',
      '不要脱黑丝',
      '黑丝不脱',
      '留着黑丝直接套比基尼',
      '腿上这双油亮黑丝我可没脱哦',
      '脱掉外套穿黑丝',
      '穿着黑丝脱外套',
      '把黑丝扯破',
    ];

    for (const text of keepBlackCases) {
      const mods = inferGarmentModsFromText(text);
      expect(mods.barefoot, `expected barefoot=false for: ${text}`).toBe(false);
      expect(mods.legwear, `expected black pantyhose for: ${text}`).toContain('black');
    }

    const swapToWhiteCases = [
      '把黑丝脱了换白丝',
      '黑丝脱了换白丝',
      '脱掉黑丝穿白丝',
      '别穿黑丝了，换白丝',
    ];
    for (const text of swapToWhiteCases) {
      const mods = inferGarmentModsFromText(text);
      expect(mods.barefoot, `expected barefoot=false for: ${text}`).toBe(false);
      expect(mods.legwear, `expected white pantyhose for: ${text}`).toContain('white');
    }

    // Pure refusal-to-switch should neither force new stockings nor strip existing outfit legwear
    expect(inferGarmentModsFromText('才不穿黑丝给你看')).toEqual({});
    expect(inferGarmentModsFromText('不想穿黑丝')).toEqual({});
  });

  it('handles footwear removal without putting high heels back on', () => {
    expect(inferGarmentModsFromText('高跟鞋脱了吧')).toEqual({ stripShoes: true });
    expect(inferGarmentModsFromText('把高跟鞋脱掉')).toEqual({ stripShoes: true });
    expect(inferGarmentModsFromText('穿黑丝，高跟鞋脱了吧')).toEqual({
      legwear: 'sheer black pantyhose, black nylon tights',
      barefoot: false,
      stripShoes: true,
    });
    expect(inferGarmentModsFromText('高跟鞋脱了换白高跟')).toEqual({
      footwear: 'glossy white stiletto high heels',
    });
  });

  it('strips modified bare-leg tags like "bare slender legs" cleanly without duplication or contradiction', () => {
    const withBlack = applyGarmentModsToCostume(BIKINI_OUTFIT.costumeFull, {
      legwear: 'open crotch, torn sheer black pantyhose, black nylon tights',
      barefoot: false,
    });
    expect(withBlack).not.toContain('bare slender legs');
    expect(withBlack).not.toContain('bare feet');
    expect(withBlack).toContain('gold chain anklet');
    expect(withBlack).toContain('torn sheer black pantyhose');

    const withBarefoot = applyGarmentModsToCostume(BIKINI_OUTFIT.costumeNsfw!, {
      legwear: 'bare legs, barefoot, no socks, no shoes',
      barefoot: true,
    });
    expect(withBarefoot).not.toContain('bare slender legs');
    expect(withBarefoot).toContain('gold chain anklet');
    expect(withBarefoot).toContain('bare legs, barefoot, no socks, no shoes');
  });

  it('reproduces the exact #文爱2 multi-turn 脱黑丝 conversation and compiles bare legs with NSFW anti-stocking guard', () => {
    // Turn 1: "emmm 黑丝脱了吧" (NSFW auto-RP bedroom scene matching production Archive [60])
    const turn1Reply =
      '我羞得耳根发烫，乖乖从床上抬起腰臀，一点点把这双早就被汗水和蜜水浸得黏糊糊的破洞黑丝往下卷，最后彻底剥掉扔在一边。没了黑丝的包裹，胸前两颗粉嫩挺立的乳尖挂着汗珠翘在外面，黑丝已经全脱掉啦，连主人最喜欢看的裸足都乖乖给你露着呢～';
    const spec1 = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      userContent: 'emmm 黑丝脱了吧',
      previousSameUserTurn: '换成比基尼',
      recentContextTurns: [
        '按照你昨晚的吩咐，腿上这双裆部撕开大口子的破洞黑丝我可没脱哦，直接套上金链比基尼了，连挺立的粉红乳尖都露在外面。',
        '换成比基尼',
      ],
      assistantReply: turn1Reply,
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(spec1).not.toBeNull();
    expect(spec1?.nsfw).toBe(true);
    expect(spec1?.barefoot).toBe(true);
    const compiled1 = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      spec: spec1!,
      userContent: 'emmm 黑丝脱了吧',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(compiled1.nsfw).toBe(true);
    const cap1 = compiled1.charCaptions[0]?.char_caption ?? '';
    expect(cap1).toContain('bare legs, barefoot, no socks, no shoes');
    expect(cap1).not.toMatch(/\b(?:pantyhose|tights|stockings|thighhighs)\b/i);
    expect(cap1).not.toContain('bare slender legs');
    expect(compiled1.prompt).toMatch(/-1\.2::[^:]*pantyhose, stockings, tights[^:]*::/);

    // Turn 2: "这不没脱吗" right after "emmm 黑丝脱了吧"
    const spec2 = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      userContent: '这不没脱吗',
      previousSameUserTurn: 'emmm 黑丝脱了吧',
      recentContextTurns: [turn1Reply, 'emmm 黑丝脱了吧'],
      assistantReply: '冤枉啊主人，丝袜正好被金链子卡在屁股破洞那儿脱不下来啦，快帮我剥掉呀～',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(spec2?.barefoot).toBe(true);
    expect(spec2?.legwear).not.toContain('pantyhose');

    // Turn 3: "你自己脱 多大人了还要主人帮你" with Bot reply ending in "连一丝黑丝都没剩"
    const turn3Reply =
      '明明是你先让小姬留着黑丝直接套比基尼的……我把两条彻底剥干净黑丝的赤裸玉腿和裸足展露在你面前：“哼，把黑丝完完全全脱干净啦！现在全身上下连一丝黑丝都没剩，只有金链红布片贴在肉上～”';
    const spec3 = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      userContent: '你自己脱 多大人了还要主人帮你',
      previousSameUserTurn: '这不没脱吗',
      recentContextTurns: [
        '冤枉啊主人，丝袜正好被金链子卡着脱不下来啦',
        '这不没脱吗',
        turn1Reply,
        'emmm 黑丝脱了吧',
      ],
      assistantReply: turn3Reply,
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(spec3?.barefoot).toBe(true);
    const compiled3 = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      spec: spec3!,
      userContent: '你自己脱 多大人了还要主人帮你',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    const cap3 = compiled3.charCaptions[0]?.char_caption ?? '';
    expect(cap3).toContain('bare legs, barefoot, no socks, no shoes');
    expect(cap3).not.toMatch(/\b(?:pantyhose|tights|stockings|thighhighs)\b/i);

    // Turn 4: Subsequent turn with no legwear mention must respect the more recent removal in history over older "换上黑丝"
    const spec4 = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: BIKINI_OUTFIT,
      userContent: '乖，过来靠在我怀里',
      recentContextTurns: ['已经把黑丝剥干净扔一边啦', '换上黑丝让我看看'],
      assistantReply: '唔……乖乖缩进主人怀里啦～',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(spec4?.barefoot).toBe(true);
    expect(spec4?.legwear).not.toContain('pantyhose');
  });

  it('recognizes noun-first legwear removal in normal-channel direct and follow-up triggers', () => {
    expect(hasExplicitSelfieRequest('黑丝脱了给我看看')).toBe(true);
    expect(hasExplicitSelfieRequest('emmm 黑丝脱了吧', '看看照片')).toBe(true);
    expect(hasExplicitSelfieRequest('把黑丝脱了', '看看照片')).toBe(true);
    // Standalone chat without prior photo request still must NOT trigger
    expect(hasExplicitSelfieRequest('emmm 黑丝脱了吧')).toBe(false);
  });
});
