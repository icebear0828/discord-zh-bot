import { describe, expect, it } from 'vitest';
import {
  buildOcChatStatusPrompt,
  compileOcSelfiePrompt,
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
  type AiOcProfile,
  type OcOutfitPreset,
} from '../../src/services/aiOcSelfie.js';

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
    expect(barefootCompiled.prompt).toMatch(/-1\.2::[^:]*cropped feet[^:]*::/);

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
