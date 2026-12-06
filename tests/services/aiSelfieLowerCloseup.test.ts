import { describe, expect, it } from 'vitest';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import {
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import type {
  AiOcProfile,
  OcOutfitPreset,
  OcPosePreset,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

const PLAN_A_TEST_POSES: readonly OcPosePreset[] = [
  {
    id: 'full_nsfw_p091',
    name: '拨开内裤特写',
    cluster: 'nsfw_spread',
    tier: 'nsfw',
    framing: 'full',
    defaultAngle: 'low',
    keywordsZh: ['拨开内裤'],
    actionTags:
      'lying on back, m legs, foreshortening, panties aside, pulling white lace panties aside, 1.15::open pussy, pink pussy::, hairless, uncensored',
    sentence: 'Reclining in foreshortened view while pulling her white lace panties aside,',
  },
  {
    id: 'full_nsfw_p087',
    name: 'M腿展示白虎',
    cluster: 'nsfw_present',
    tier: 'nsfw',
    framing: 'full',
    defaultAngle: 'low',
    keywordsZh: ['M腿展示'],
    actionTags:
      'lying on back, m legs, legs spread wide, foreshortening, pussy focus, 1.15::open pussy, pink pussy::, hairless, uncensored',
    sentence: 'Lying back in a foreshortened M-leg pose with blushing face and open thighs,',
  },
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
  {
    id: 'full_nsfw_p081',
    name: 'M掰开手扣',
    cluster: 'nsfw_masturbate',
    tier: 'nsfw',
    framing: 'full',
    defaultAngle: 'low',
    keywordsZh: ['M掰开手扣', '掰开手扣'],
    actionTags:
      'lying on back, m legs, foreshortening, female masturbation, fingering own pussy, 1.15::open pussy, pink pussy, pussy juice::, hairless, uncensored',
    sentence: 'Reclining in foreshortened view with M-legs wide while fingering herself,',
  },
  {
    id: 'full_nsfw_p082',
    name: '仰躺自慰揉豆',
    cluster: 'nsfw_masturbate',
    tier: 'nsfw',
    framing: 'full',
    defaultAngle: 'low',
    keywordsZh: ['自慰揉豆'],
    actionTags:
      'lying on back, m legs, foreshortening, female masturbation, rubbing clitoris, 1.15::open pussy, pink pussy::, hairless, uncensored',
    sentence: 'Lying back in foreshortened perspective with fingers teasing herself,',
  },
  {
    id: 'full_nsfw_p092',
    name: '猫式翘臀回眸',
    cluster: 'nsfw_open',
    tier: 'nsfw',
    framing: 'full',
    defaultAngle: 'three_quarter',
    keywordsZh: ['猫式翘臀'],
    actionTags:
      'on all fours, from behind, ass focus, bare ass, pussy from behind, pink pussy, looking back over shoulder, hairless, uncensored',
    sentence: 'Kneeling on all fours and looking back over her shoulder with her hips raised,',
  },
];

const CAMELLIA_OUTFIT: OcOutfitPreset = {
  id: 'crimson_signature',
  name: '🌺 红椿金樱振袖主视觉服',
  summaryZh: '左鬓红椿花金铃发饰，黑金樱花露肩挂脖上衣、白色离肩宽振袖、黑红百褶短裙与白丝红结厚底高跟凉鞋',
  ootdEligible: true,
  costumePortrait:
    'sleeveless black mandarin-collar halter top with gold sakura pattern, crimson cord bow at throat, bare shoulders, wide flowing white detached sleeves,',
  costumeUpper:
    'sleeveless black mandarin-collar halter top with gold sakura pattern, crimson cord bow at throat, bare shoulders, wide flowing white detached sleeves, high-waisted black-and-crimson obi sash, short layered black-and-crimson pleated mini skirt, white thighhighs with small crimson ribbon bows,',
  costumeFull:
    'sleeveless black mandarin-collar halter top with gold sakura pattern, crimson cord bow at throat, bare shoulders, wide flowing white detached sleeves, high-waisted black-and-crimson obi sash, short layered black-and-crimson pleated mini skirt, white thighhighs with small crimson ribbon bows, black platform high-heeled sandals,',
  silhouetteGuard: '-1.2::kimono lapels covering shoulders::,',
};

const TIGHTS_OUTFIT: OcOutfitPreset = {
  id: 'lirianne_signature',
  name: '🔮 紫晶星院哥特主视觉礼服',
  summaryZh: '束腰礼服配白色连裤袜与黑玛丽珍鞋',
  ootdEligible: true,
  costumePortrait: 'black-and-white ruffled lace choker at throat, fitted jet-black satin bodice,',
  costumeUpper:
    'black-and-white ruffled lace choker at throat, fitted jet-black satin corset bodice, off-shoulder white silk bell sleeves, high-low layered pleated skirt, opaque white tights,',
  costumeFull:
    'black-and-white ruffled lace choker at throat, fitted jet-black satin corset bodice, off-shoulder white silk bell sleeves, high-low layered pleated skirt, opaque white tights, subtle pale-silver filigree vertical diamond motif along shins, glossy black Mary Jane shoes,',
  silhouetteGuard: '',
};

const SHORTS_OUTFIT: OcOutfitPreset = {
  id: 'crimson_cozy_lounge',
  name: '🛋️ 暖杏绯丝慵懒居家服',
  summaryZh: '真丝吊带背心、针织长开衫与真丝家居短裤赤足',
  ootdEligible: true,
  costumePortrait: 'delicate crimson silk camisole, oversized chunky knit cardigan,',
  costumeUpper:
    'delicate crimson silk camisole, oversized chunky knit cardigan, cozy long sleeves covering wrists, matching crimson silk lounge shorts with small black ribbon bow at waist,',
  costumeFull:
    'delicate crimson silk camisole, oversized chunky knit cardigan, matching crimson silk lounge shorts with small black ribbon bow at waist, bare legs, bare feet,',
  silhouetteGuard: '-1.2::shoes, boots, thighhighs::,',
};

const TEST_OC: AiOcProfile = {
  id: 'crimson_camellia',
  name: '🌺 红椿金樱和风少女',
  description: '测试自设',
  visualSummaryZh: '银白微粉长发、赤红眼眸、左眼泪痣',
  baseAppearance:
    'girl, very long silver-white hair with a faint pale pink tint, soft wavy hair ends, full wispy bangs, wispy sidelocks, small ahoge, bright crimson-red eyes, tiny mole under left eye, fair porcelain skin, slender figure,',
  defaultHairAccessory:
    'half updo tied in back with a black ribbon bow, crimson camellia flower hair ornament on her left temple, small gold cross hairclip on her right bangs,',
  bodyAnchors: 'smooth dewy skin, light sweat, slender waist, curvy, medium breasts, wide hips,',
  costumeNsfw:
    'five-petal gold blossom clasp at throat, delicate crimson ribbon wristlets, completely nude torso and hips, topless, bare breasts, pink nipples, bottomless, bare hips, pussy, pink pussy, hairless, no bra, no panties, white thighhighs with small crimson ribbon bows at the front tops,',
  appearance:
    'girl, very long silver-white hair, full wispy bangs, crimson camellia flower hair ornament on her left temple, bright crimson-red eyes, tiny mole under left eye, fair porcelain skin, slender figure,',
  costumePortrait: CAMELLIA_OUTFIT.costumePortrait,
  costumeUpper: CAMELLIA_OUTFIT.costumeUpper,
  costumeFull: CAMELLIA_OUTFIT.costumeFull,
  silhouetteGuard: CAMELLIA_OUTFIT.silhouetteGuard,
  defaultThemeHint: 'dark-walnut wooden veranda, warm twilight glow',
  outfits: [CAMELLIA_OUTFIT, TIGHTS_OUTFIT, SHORTS_OUTFIT],
};

describe('Lower-body close-up framing (`lower`): triggers, outfit-aware cropping, anatomy guards & 3-way duo coupling', () => {
  it('triggers selfie requests on natural lower-body / zettai-ryouiki / upskirt / panty / coupling nouns without false positives', () => {
    const validLowerTriggers = [
      '看看你的绝对领域',
      '看看下半身',
      '拍一下大腿根',
      '看看裙底',
      '给我看看你的胖次',
      '拍张内裤特写看看',
      '看看我们交合处的特写',
    ];
    for (const text of validLowerTriggers) {
      expect(hasExplicitSelfieRequest(text), `expected trigger on: ${text}`).toBe(true);
    }

    // Must preserve strict non-triggers
    expect(hasExplicitSelfieRequest('看看下面这段话')).toBe(false);
    expect(hasExplicitSelfieRequest('小姬下面夹的好紧啊')).toBe(false);
    expect(hasExplicitSelfieRequest('看看审批结果')).toBe(false);
  });

  it('routes SFW lower-body close-ups with outfit-aware legwear (thighhighs vs tights vs shorts) and omits `detailed eyes` / obi shirt leaks', () => {
    const sfwLowerSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '给我拍一张下半身绝对领域大腿的特写照看看',
      assistantReply: '把镜头对准裙摆和大腿袜口拍给你看~',
      allowNsfw: true,
    });
    expect(sfwLowerSpec).not.toBeNull();
    expect(sfwLowerSpec?.framing).toBe('lower');
    expect(sfwLowerSpec?.nsfw).toBe(false);

    const compiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: sfwLowerSpec!,
      userContent: '给我拍一张下半身绝对领域大腿的特写照看看',
      allowNsfw: true,
    });
    expect(compiled.framing).toBe('lower');
    expect(compiled.aspectRatio).toBe('2:3');
    expect(compiled.prompt).toContain('1.35::lower body, close-up::');
    expect(compiled.prompt).toContain('waist to thighs');
    expect(compiled.prompt).toContain('head out of frame');
    expect(compiled.prompt).toContain('zettai ryouiki');
    // Must NEVER inject `detailed eyes` or `upper torso out of frame` into lower close-ups!
    expect(compiled.prompt).not.toContain('detailed eyes');
    expect(compiled.prompt).not.toContain('upper torso out of frame');
    expect(compiled.prompt).not.toContain('full body, head to toe');
    expect(compiled.negativePrompt).toContain('full body');
    expect(compiled.negativePrompt).toContain('breasts');
    expect(compiled.negativePrompt).not.toContain('upper body::');
    expect(compiled.negativePrompt).not.toContain('1.5::cowboy shot, upper body, close-up');

    // Character 1 MUST strip head/eye/hairclip/collar/sleeve/obi/shoe anchors
    const char1 = compiled.charCaptions[0]?.char_caption ?? '';
    expect(char1).not.toContain('crimson-red eyes');
    expect(char1).not.toContain('mole under left eye');
    expect(char1).not.toContain('hairclip');
    expect(char1).not.toContain('halter top');
    expect(char1).not.toContain('detached sleeves');
    expect(char1).not.toContain('obi sash');
    expect(char1).not.toContain('sandals');
    expect(char1).toContain('pleated mini skirt');
    expect(char1).toContain('white thighhighs');

    // Active OOTD wearing opaque tights (`TIGHTS_OUTFIT`) without user legwear override must NOT inject `zettai ryouiki`
    const tightsSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: TIGHTS_OUTFIT,
      userContent: '拍张下半身大腿特写看看',
      assistantReply: '给你看连裤袜大腿特写~',
      allowNsfw: true,
    });
    const tightsCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: TIGHTS_OUTFIT,
      spec: tightsSpec!,
      userContent: '拍张下半身大腿特写看看',
      allowNsfw: true,
    });
    expect(tightsCompiled.framing).toBe('lower');
    expect(tightsCompiled.charCaptions[0]?.char_caption).toContain('opaque white tights');
    expect(tightsCompiled.charCaptions[0]?.char_caption).not.toContain('shins');
    expect(tightsCompiled.prompt).not.toContain('zettai ryouiki');

    // Active OOTD wearing silk shorts (`SHORTS_OUTFIT`) must NOT inject `zettai ryouiki` or `pleated skirt hem`
    const shortsSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: SHORTS_OUTFIT,
      userContent: '看看你的下半身特写',
      assistantReply: '居家短裤拍给你看~',
      allowNsfw: true,
    });
    const shortsCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: SHORTS_OUTFIT,
      spec: shortsSpec!,
      userContent: '看看你的下半身特写',
      allowNsfw: true,
    });
    expect(shortsCompiled.framing).toBe('lower');
    expect(shortsCompiled.charCaptions[0]?.char_caption).toContain('crimson silk lounge shorts');
    expect(shortsCompiled.prompt).not.toContain('zettai ryouiki');
    expect(shortsCompiled.prompt).not.toContain('pleated skirt');

    // Also verify pantyhose swap ("白丝") avoids conflicting zettai ryouiki tags
    const pantyhoseLowerSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '给我拍一张下半身白丝大腿的特写照看看',
      assistantReply: '换上超薄白丝给你拍近景特写~',
      allowNsfw: true,
    });
    const pantyhoseCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: pantyhoseLowerSpec!,
      userContent: '给我拍一张下半身白丝大腿的特写照看看',
      allowNsfw: true,
    });
    expect(pantyhoseCompiled.framing).toBe('lower');
    expect(pantyhoseCompiled.charCaptions[0]?.char_caption).toContain('sheer white pantyhose');
    expect(pantyhoseCompiled.prompt).not.toContain('zettai ryouiki');
  });

  it('supports upskirt / panty close-up (`胖次/裙底`) and panties-aside genital close-up (`拨开内裤`) without stripping panties via negative guard', () => {
    const pantySpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '掀开裙子给我看看你的胖次特写',
      assistantReply: '真是拿你没办法，只掀开裙角给你看一眼哦……',
      allowNsfw: true,
    });
    expect(pantySpec?.framing).toBe('lower');
    expect(pantySpec?.nsfw).toBe(true);
    const pantyCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: pantySpec!,
      userContent: '掀开裙子给我看看你的胖次特写',
      allowNsfw: true,
    });
    expect(pantyCompiled.framing).toBe('lower');
    expect(pantyCompiled.spoiler).toBe(true);
    expect(pantyCompiled.charCaptions[0]?.char_caption).toContain('panties');
    expect(pantyCompiled.charCaptions[0]?.char_caption).not.toContain('no panties');
    expect(pantyCompiled.prompt).not.toMatch(/-1\.5::[^:]*\bpanties\b[^:]*::/);

    // Panties pulled aside to show hairless pussy -> Plan A full-character foreshortened perspective (keeps face, hair & ribbon bows while pulling panties aside in foreground)
    const asideSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '把内裤拨到一边看看你的白虎小穴特写',
      assistantReply: '手指轻轻把蕾丝边拨开露出来给你看……',
      allowNsfw: true,
    });
    expect(asideSpec?.framing).toBe('full');
    const asideCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: asideSpec!,
      userContent: '把内裤拨到一边看看你的白虎小穴特写',
      allowNsfw: true,
    });
    expect(asideCompiled.framing).toBe('full');
    expect(asideCompiled.prompt).toContain('panties aside');
    expect(asideCompiled.prompt).toContain('pink pussy');
    expect(asideCompiled.prompt).not.toMatch(/-1\.5::[^:]*\bpanties\b[^:]*::/);
    expect(asideCompiled.prompt).not.toMatch(/-1\.5::[^:]*\bhands covering crotch\b[^:]*::/);
  });

  it('routes solo R18 genital, M-legs spread, and M-legs fingering ("看看批 / M腿，掰开 / M掰开手扣") to Plan A full-character foreshortened poses while preserving signature thighhighs against Bot reply "白丝"', () => {
    // 1. Replay exact #441 bug: user says "看看批", Bot replies "腿上的蝴蝶结白丝袜还留着" ->
    // MUST stay `full` (Plan A with face, breasts, hair & foreground open pussy) AND MUST keep `white thighhighs with small crimson ribbon bows` (NEVER clobber into `white tights` / `pantyhose`!)
    const openSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '看看批',
      assistantReply:
        '唔……连水手服都让人家全脱光了，就剩脖子上的金扣红绳和腿上的蝴蝶结白丝袜还留着，跪在床单上拍给你看哦～',
      allowNsfw: true,
    });
    expect(openSpec?.framing).toBe('full');
    expect(openSpec?.nsfw).toBe(true);
    expect(openSpec?.legwear).toBeUndefined();

    const openCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: openSpec!,
      userContent: '看看批',
      allowNsfw: true,
    });
    expect(openCompiled.framing).toBe('full');
    expect(openCompiled.poseId).toMatch(/^full_nsfw_p0(?:87|88|89|90)$/);
    expect(openCompiled.prompt).toContain('1.3::full body, head to toe::');
    expect(openCompiled.prompt).toContain('foreshortening');
    expect(openCompiled.prompt).toContain('open pussy');
    expect(openCompiled.prompt).toContain('detailed eyes');
    expect(openCompiled.prompt).not.toContain('soft subsurface scattering');
    const openChar1 = openCompiled.charCaptions[0]?.char_caption ?? '';
    expect(openChar1).toContain('silver-white hair');
    expect(openChar1).toContain('crimson-red eyes');
    expect(openChar1).toContain('bare breasts');
    expect(openChar1).toContain('white thighhighs with small crimson ribbon bows');
    expect(openChar1).not.toContain('pantyhose');
    expect(openChar1).not.toContain('white tights');

    // 2. Explicit spread pussy ("有没有掰开来的色图看看" & follow-up "M腿，掰开") -> Plan A full-character spread pose + NO `-1.5::hands covering crotch::` conflict!
    expect(
      hasExplicitSelfieRequest('M腿，掰开', '看看批', ['这可是专门给冰哥验收的零遮挡特写，快看看合不合心意']),
    ).toBe(true);
    const spreadSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '有没有掰开来的色图看看',
      assistantReply: '乖乖仰躺在床单上折成M字腿，用手指轻轻往两边拨开给你看清楚哦……',
      allowNsfw: true,
    });
    expect(spreadSpec?.framing).toBe('full');
    expect(spreadSpec?.nsfw).toBe(true);

    const spreadCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: spreadSpec!,
      userContent: '有没有掰开来的色图看看',
      allowNsfw: true,
    });
    expect(spreadCompiled.framing).toBe('full');
    expect(spreadCompiled.poseId).toMatch(/^full_nsfw_p0(?:85|86|93)$/);
    expect(spreadCompiled.prompt).toContain('spreading own pussy');
    expect(spreadCompiled.prompt).toContain('foreshortening');
    expect(spreadCompiled.prompt).not.toMatch(/-1\.5::[^:]*\bhands covering crotch\b[^:]*::/);
    const spreadChar1 = spreadCompiled.charCaptions[0]?.char_caption ?? '';
    expect(spreadChar1).toContain('bare breasts');
    expect(spreadChar1).toContain('pink pussy');
    expect(spreadChar1).toContain('white thighhighs with small crimson ribbon bows');

    // 3. Solo M-legs spread + fingering / masturbation ("来张M掰开手扣的色图" / "自慰扣逼拍张照看看") -> hits dedicated `nsfw_masturbate` catalog poses!
    expect(hasExplicitSelfieRequest('来张M掰开手扣的图')).toBe(true);
    expect(hasExplicitSelfieRequest('拍张自己手扣自慰的照片看看')).toBe(true);
    const fingerSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '来张M掰开手扣的图',
      assistantReply: '羞死人了……一边掰开一边用手指自己弄给你看……',
      allowNsfw: true,
    });
    expect(fingerSpec?.framing).toBe('full');
    expect(fingerSpec?.nsfw).toBe(true);
    const fingerCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: fingerSpec!,
      userContent: '来张M掰开手扣的图',
      allowNsfw: true,
    });
    expect(fingerCompiled.framing).toBe('full');
    expect(fingerCompiled.poseId).toBe('full_nsfw_p081');
    expect(fingerCompiled.prompt).toContain('fingering own pussy');
    expect(fingerCompiled.prompt).toContain('m legs');
    expect(fingerCompiled.prompt).not.toMatch(/-1\.5::[^:]*\bhands covering crotch\b[^:]*::/);

    // Generic masturbation request rotates across `nsfw_masturbate` pool
    const masturbateSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '拍张自己扣逼自慰的照片看看',
      assistantReply: '手指都湿透了……拍给你看就是了嘛……',
      allowNsfw: true,
    });
    const masturbateCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: masturbateSpec!,
      userContent: '拍张自己扣逼自慰的照片看看',
      allowNsfw: true,
    });
    expect(masturbateCompiled.framing).toBe('full');
    expect(masturbateCompiled.poseId).toMatch(/^full_nsfw_p08[1-4]$/);
    expect(masturbateCompiled.prompt).toMatch(/\b(?:fingering|masturbation|rubbing clitoris)\b/);

    // 4. Solo ass showcase ("来张翘臀屁股特写涩图") -> Plan A full-character cat-arch rear lookback pose; pure headless macro ("只拍下半身不露脸看看批") still supports `lower`
    const assSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '来张翘臀屁股特写涩图',
      assistantReply: '转过身撅起来拍给你看~',
      allowNsfw: true,
    });
    expect(assSpec?.framing).toBe('full');
    const assCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      poses: PLAN_A_TEST_POSES,
      spec: assSpec!,
      userContent: '来张翘臀屁股特写涩图',
      allowNsfw: true,
    });
    expect(assCompiled.framing).toBe('full');
    expect(assCompiled.poseId).toBe('full_nsfw_p092');
    expect(assCompiled.prompt).toContain('ass focus');
    expect(assCompiled.prompt).toContain('pussy from behind');
    expect(assCompiled.prompt).toContain('looking back over shoulder');

    const explicitHeadlessMacroSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '只拍下半身不露脸看看批',
      assistantReply: '只把镜头对准下面拍局部给你看……',
      allowNsfw: true,
    });
    expect(explicitHeadlessMacroSpec?.framing).toBe('lower');
  });

  it('distinguishes missionary (overhead POV), cowgirl (low-angle POV), and doggystyle (from-behind POV) coupling close-ups in both #文爱区 and normal channels', () => {
    // 1. Missionary insertion close-up in #文爱区 -> overhead `from above` POV without rear-entry bias
    const missionarySpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '把你压在床上往最深处重重顶进去，看看下面吞进去的地方',
      assistantReply: '唔啊……滚烫地整根没入湿透的穴口深处，连交合处都拉出透明的水丝来了……',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(missionarySpec?.framing).toBe('lower');
    expect(missionarySpec?.duo).toBe(true);
    const missionaryCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: missionarySpec!,
      userContent: '把你压在床上往最深处重重顶进去，看看下面吞进去的地方',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(missionaryCompiled.framing).toBe('lower');
    expect(missionaryCompiled.charCaptions).toHaveLength(2);
    expect(missionaryCompiled.prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
    expect(missionaryCompiled.prompt).toContain('from above');
    expect(missionaryCompiled.prompt).toContain('missionary');
    expect(missionaryCompiled.prompt).toContain('penetration');
    expect(missionaryCompiled.prompt).not.toContain('artist:ashima');
    expect(missionaryCompiled.prompt).toContain('artist:kairunoburogu');
    expect(missionaryCompiled.prompt).toContain('0.22::artist:hews::');
    expect(missionaryCompiled.cfgRescale).toBeCloseTo(0.12, 2);
    expect(missionaryCompiled.qualityToggle).toBe(true);
    expect(missionaryCompiled.ucPreset).toBe(0);
    expect(missionaryCompiled.prompt).toContain('colored lineart, thin lineart, clean lineart');
    expect(missionaryCompiled.prompt).not.toContain('sparkling eyes');
    expect(missionaryCompiled.prompt).not.toContain('heart-shaped pupils');
    expect(missionaryCompiled.prompt).not.toContain('light oak headboard');
    expect(missionaryCompiled.prompt).not.toContain('dim cozy bedroom');
    expect(missionaryCompiled.negativePrompt).toContain(
      '0.70::overexposed, blown highlights, washed out, milky fog, dark room, gloomy, harsh spotlight::',
    );
    expect(missionaryCompiled.negativePrompt).not.toContain('closed mouth');
    expect(missionaryCompiled.negativePrompt).not.toMatch(/2::[^:]*\bflat color\b/);

    // Companion OC (e.g. baimaoji_sister) uses the same full Style 08 V5 T1 engine
    const sisterCompiled = compileOcSelfiePrompt({
      oc: { ...TEST_OC, id: 'baimaoji_sister' },
      activeOutfit: CAMELLIA_OUTFIT,
      spec: missionarySpec!,
      userContent: '把你压在床上往最深处重重顶进去，看看下面吞进去的地方',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(sisterCompiled.prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
    expect(sisterCompiled.prompt).toContain('0.22::artist:hews::');
    expect(sisterCompiled.prompt).not.toContain('artist:ashima');

    // 2. Cowgirl insertion close-up ("跨坐在我身上往下沉...") -> low-angle `from below` POV + `cowgirl position`
    const cowgirlSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '跨坐在我身上往下沉，近距离看看我们结合处吞进去的样子',
      assistantReply: '嗯哼……抓着你的肩膀把整根滚烫吞进小穴最深处，交合处湿得一塌糊涂……',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(cowgirlSpec?.framing).toBe('lower');
    expect(cowgirlSpec?.duo).toBe(true);
    const cowgirlCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: cowgirlSpec!,
      userContent: '跨坐在我身上往下沉，近距离看看我们结合处吞进去的样子',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(cowgirlCompiled.prompt).toContain('from below');
    expect(cowgirlCompiled.prompt).toContain('cowgirl position');
    expect(cowgirlCompiled.prompt).not.toContain('missionary');

    // 3. Doggystyle insertion close-up in normal channel ("后入你拍张交合处特写看看") -> `from behind` + `doggystyle` without `three-quarter view`
    const rearDuoSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '后入你拍张我们交合处的特写看看',
      assistantReply: '跪趴在软垫上被你扶着腰往深处顶，羞死人了……',
      allowNsfw: true,
      autoChannelMode: false,
    });
    expect(rearDuoSpec?.framing).toBe('lower');
    expect(rearDuoSpec?.duo).toBe(true);
    const rearDuoCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: rearDuoSpec!,
      userContent: '后入你拍张我们交合处的特写看看',
      allowNsfw: true,
    });
    expect(rearDuoCompiled.prompt).toContain('doggystyle');
    expect(rearDuoCompiled.prompt).toContain('from behind');
    expect(rearDuoCompiled.prompt).not.toContain('three-quarter view');

    // 4. Solo spreading legs in #文爱区 -> Plan A full-character spread pose (not headless lower slab!)
    const soloSpreadRpSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '把腿分开让我近距离看看你的小穴湿成什么样了',
      assistantReply: '我羞红了脸仰躺在软垫上，乖乖分开双腿，手指轻轻拨开湿漉漉的粉嫩花唇……',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(soloSpreadRpSpec?.framing).toBe('full');
    expect(soloSpreadRpSpec?.duo).toBeFalsy();
    expect(soloSpreadRpSpec?.nsfw).toBe(true);
  });

  it('replays production #文爱区 (#426/#429/#430) & #测试 (#435) transcripts so she NEVER puts daytime clothes back on mid-NSFW or on "衣服怎么穿上了 / 图呢 / 批呢 / 没批我看什么"', () => {
    // 1. #文爱区 Turn #426 ("好 今晚都听小姬的" + Bot mentions 开裆白丝 / 顶到最深处) -> MUST stay NSFW nude, NOT clothed!
    const turn426Spec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '好 今晚都听小姬的😍',
      assistantReply:
        '开裆白丝更是把圆润的臀瓣和腿间早就湿透的地方完全露出来方便你欺负……快从后面抱住小姬的腰一口气顶到最深处嘛～',
      recentContextTurns: [
        '裹着开裆白丝的修长双腿交叠在一起，腿间粉嫩全露在外面，直接欺身压上来把小姬彻底喂饱嘛～',
      ],
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(turn426Spec?.nsfw).toBe(true);
    const turn426Compiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: turn426Spec!,
      userContent: '好 今晚都听小姬的😍',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(turn426Compiled.nsfw).toBe(true);
    expect(turn426Compiled.spoiler).toBe(true);
    expect(turn426Compiled.charCaptions[0]?.char_caption).toContain('bottomless');
    expect(turn426Compiled.charCaptions[0]?.char_caption).not.toContain('pleated mini skirt');

    // 2. #文爱区 Turn #429: User hugs from behind ("好的老婆～*从后面搂住你，把头埋在你头发里闻你身上的香味*") right after naked bed play -> MUST preserve NSFW nudity from recentContextTurns!
    const turn429Spec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '好的老婆～*从后面搂住你，把头埋在你头发里闻你身上的香味*',
      assistantReply: '温热的呼吸全喷在我后颈和耳朵根上，痒得小姬缩着肩膀直发颤，顺势往后仰靠进你宽厚的胸膛里～',
      recentContextTurns: [
        '开裆白丝更是把圆润的臀瓣和腿间早就湿透的地方完全露出来方便你欺负～',
        '好 今晚都听小姬的😍',
      ],
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(turn429Spec?.nsfw).toBe(true);
    const turn429Compiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: turn429Spec!,
      userContent: '好的老婆～*从后面搂住你，把头埋在你头发里闻你身上的香味*',
      allowNsfw: true,
      allowTrustedSpecIntent: true,
    });
    expect(turn429Compiled.nsfw).toBe(true);
    expect(turn429Compiled.charCaptions[0]?.char_caption).not.toContain('pleated mini skirt');
    expect(turn429Compiled.charCaptions[0]?.char_caption).not.toContain('sandals');

    // 2b. Even a short affectionate reply ("真乖😍") right after naked bed play in #文爱区 stays undressed!
    const shortAffectionSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '真乖😍',
      assistantReply: '只要是哥喜欢，小姬今晚一直这样乖乖陪着你～',
      recentContextTurns: ['我已经把衣服脱了个精光躺在床上了哦～'],
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(shortAffectionSpec?.nsfw).toBe(true);

    // Explicit re-dressing command ("把衣服穿好我们出门逛街吧") cleanly exits NSFW back to SFW outfit
    const redressSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '把衣服穿好我们出门逛街吧',
      assistantReply: '好呀，我这就把衣服穿整齐陪你出门～',
      recentContextTurns: ['我已经把衣服脱了个精光躺在床上了哦～'],
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(redressSpec?.nsfw).toBe(false);

    // 3. #文爱区 Turn #430: User complains "衣服怎么穿上了" -> MUST force NSFW undressed!
    const turn430Spec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '衣服怎么穿上了',
      assistantReply: '人家这就把碍事的衣服全都脱光光，连小内裤都没穿哦～',
      allowNsfw: true,
      autoChannelMode: true,
    });
    expect(turn430Spec?.nsfw).toBe(true);

    // 4. #测试 multi-user follow-up: Bot promised "深夜福利 / 百褶裙掀到腰上" -> User B says "图呢", then User A says "批呢" / "没批我看什么"
    expect(
      hasExplicitSelfieRequest('批呢', undefined, [
        '刚热乎出炉的深夜福利这就递到冰哥和王面前，快看看这力度够不够让你们两个满意嘛！',
      ]),
    ).toBe(true);
    expect(
      hasExplicitSelfieRequest('没批我看什么', undefined, [
        '刚热乎出炉的深夜福利这就递到冰哥和王面前，快看看这力度够不够让你们两个满意嘛！',
      ]),
    ).toBe(true);

    const missingPussyFollowupSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '没批我看什么',
      recentContextTurns: [
        '刚热乎出炉的深夜福利这就递到冰哥和王面前，快看看这力度够不够让你们两个满意嘛！',
        '图呢',
      ],
      assistantReply: '好啦好啦，这次把衣服全脱掉，乖乖分开腿把白虎小穴拍清楚给你看！',
      allowNsfw: true,
      autoChannelMode: false,
    });
    expect(missingPussyFollowupSpec?.framing).toBe('full');
    expect(missingPussyFollowupSpec?.nsfw).toBe(true);
    const missingPussyCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: missingPussyFollowupSpec!,
      userContent: '没批我看什么',
      allowNsfw: true,
    });
    expect(missingPussyCompiled.nsfw).toBe(true);
    expect(missingPussyCompiled.spoiler).toBe(true);
    expect(missingPussyCompiled.charCaptions[0]?.char_caption).toContain('bottomless');
    expect(missingPussyCompiled.charCaptions[0]?.char_caption).toContain('no panties');
    expect(missingPussyCompiled.charCaptions[0]?.char_caption).not.toContain('pleated mini skirt');

    // 5. Asking "掀裙子看看下面涩图" without naming panties must NOT put panties on!
    const liftSkirtNudeSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      userContent: '把裙子掀起来看看下面的色图',
      assistantReply: '裙子底下什么都没穿哦……',
      allowNsfw: true,
      autoChannelMode: false,
    });
    const liftSkirtNudeCompiled = compileOcSelfiePrompt({
      oc: TEST_OC,
      activeOutfit: CAMELLIA_OUTFIT,
      spec: liftSkirtNudeSpec!,
      userContent: '把裙子掀起来看看下面的色图',
      allowNsfw: true,
    });
    expect(liftSkirtNudeCompiled.nsfw).toBe(true);
    expect(liftSkirtNudeCompiled.charCaptions[0]?.char_caption).toContain('no panties');
    expect(liftSkirtNudeCompiled.charCaptions[0]?.char_caption).not.toContain('white lace panties');
  });
});
