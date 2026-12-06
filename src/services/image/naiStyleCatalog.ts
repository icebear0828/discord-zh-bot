import {
  isValidNaiStylePresetId,
  NAI_STYLE_PRESET_IDS,
  type NaiStylePresetId,
} from '../../types/domainTypes.js';
import {
  hasMultiCharacterOrViewCue,
  mergeNegativePrompts,
  stripExtraCharactersFromNegative,
  stripTermsFromNegative,
} from './prompt/naiPromptMerger.js';

export { isValidNaiStylePresetId, NAI_STYLE_PRESET_IDS, type NaiStylePresetId };

export interface NaiStylePresetChoice {
  readonly id: NaiStylePresetId;
  readonly shortLabel: string;
  readonly selectLabel: string;
  readonly slashName: string;
  readonly description: string;
  readonly scope: 'NONE' | 'SFW' | 'R18';
  readonly artistString: string;
  readonly hardcoreArtistString?: string;
  readonly cfgRescaleWarm: number;
  readonly cfgRescaleBright: number;
  readonly ucPrefixWarm: string;
  readonly ucPrefixBright: string;
  readonly tailGuardWarm: string;
  readonly tailGuardBright: string;
  readonly extraUcTerms: string;
  readonly stripBaseUcTerms?: readonly string[];
  readonly artistFirst?: boolean;
  readonly lineHeadTags?: string;
  readonly qualityToggle?: boolean;
  readonly ucPreset?: number;
}

export const NAI_STYLE_PRESET_CHOICES: readonly NaiStylePresetChoice[] = [
  {
    id: 'none',
    shortLabel: '原串直通',
    selectLabel: '📄 原串直通（不额外加画师串）',
    slashName: '📄 原串直通 (不附加画师串)',
    description: '完全保留你输入的原始画风与画师串，不自动注入预设画师',
    scope: 'NONE',
    artistString: '',
    cfgRescaleWarm: 0,
    cfgRescaleBright: 0,
    ucPrefixWarm: '',
    ucPrefixBright: '',
    tailGuardWarm: '',
    tailGuardBright: '',
    extraUcTerms: '',
  },
  {
    id: 'style_04a',
    shortLabel: '4A 冷瓷丝光',
    selectLabel: '✨ 4A 冷瓷丝光商业风（Ashima×Dino×Ask · 日常推荐）',
    slashName: '✨ 4A 冷瓷丝光商业风 (Ashima×Dino×Ask · SFW)',
    description: '超精微冷瓷肌理与通透发丝丝光，极衬浅发红瞳与精细时装',
    scope: 'SFW',
    artistString:
      '0.62::artist:ashima (roro046)::, 0.48::artist:dino (dinoartforame)::, 0.42::artist:ask (askzy)::, year 2024',
    cfgRescaleWarm: 0.1,
    cfgRescaleBright: 0.16,
    ucPrefixWarm: '0.55::overexposed, blown highlights, washed out::',
    ucPrefixBright: '0.95::overexposed, bright white glare, blown highlights, washed out::',
    tailGuardWarm: '-1.3::white background, flat shading, powdery matte texture, orange eyeshadow::',
    tailGuardBright:
      '-1.3::white background, pale sky, washed out, flat shading, powdery matte texture, orange eyeshadow::',
    extraUcTerms: 'watercolor (medium), pastel (medium), colored pencil (medium), sketchy, extra ears',
  },
  {
    id: 'style_04b',
    shortLabel: '4B 水光甜美',
    selectLabel: '🌸 4B 水光天使环甜美风（Ashima×千代一夜×Anmi）',
    slashName: '🌸 4B 水光天使环甜美风 (Ashima×千代×Anmi · SFW)',
    description: '晶莹水光眼眸与天使环高光发丝，甜美清透商业插画感',
    scope: 'SFW',
    artistString:
      '0.66::artist:ashima (roro046)::, 0.48::artist:qiandaiyiyu::, 0.36::artist:anmi::, year 2024',
    cfgRescaleWarm: 0.1,
    cfgRescaleBright: 0.14,
    ucPrefixWarm: '0.55::overexposed, blown highlights, washed out::',
    ucPrefixBright: '0.75::overexposed, blown highlights, washed out::',
    tailGuardWarm: '-1.3::white background, flat shading, powdery matte texture, orange eyeshadow::',
    tailGuardBright:
      '-1.3::white background, pale sky, flat shading, powdery matte texture, orange eyeshadow::',
    extraUcTerms: 'watercolor (medium), pastel (medium), colored pencil (medium), sketchy, extra ears',
  },
  {
    id: 'style_01',
    shortLabel: '1号 剧场暖金',
    selectLabel: '🎬 1号 剧场版暖金勾边风（米山舞×Ask）',
    slashName: '🎬 1号 剧场暖金勾边风 (米山舞×Ask · SFW)',
    description: '统一暖暗面部光影面与暖金发丝勾边，电影级张力与深邃眼神',
    scope: 'SFW',
    artistString: '0.88::artist:yoneyama mai::, 0.68::artist:ask (askzy)::, year 2024',
    cfgRescaleWarm: 0.18,
    cfgRescaleBright: 0.32,
    ucPrefixWarm: '0.8::overexposed, blown highlights::',
    ucPrefixBright: '1.5::overexposed, bright white glare, lens flare, blown highlights, washed out::',
    tailGuardWarm: '',
    tailGuardBright: '-1.5::white background, bright white sky, green tint, white flowers::',
    extraUcTerms: '',
  },
  {
    id: 'style_03a',
    shortLabel: '3A 史诗BD',
    selectLabel: '⚔️ 3A 奇幻史诗王道 BD 封面风（小山广和×Bunbun×Rella）',
    slashName: '⚔️ 3A 奇幻史诗BD封面风 (小山广和×Bunbun×Rella)',
    description: 'Type-Moon 剧场版级锐利双色块光影切割与魔法粒子摄影感',
    scope: 'SFW',
    artistString:
      '0.70::artist:koyama hirokazu::, 0.48::artist:bunbun::, 0.32::artist:rella::, year 2024',
    cfgRescaleWarm: 0.16,
    cfgRescaleBright: 0.2,
    ucPrefixWarm: '0.75::overexposed, blown highlights, washed out::',
    ucPrefixBright: '0.95::overexposed, blown highlights, washed out, dull colors::',
    tailGuardWarm: '-1.4::white background, flat front lighting, dull colors, tv screencap::',
    tailGuardBright:
      '-1.5::white background, bright white clouds, pale sky, dark murky face, flat tv screencap::',
    extraUcTerms:
      'subtitle, tv broadcast, watercolor (medium), pastel (medium), western oil portrait',
  },
  {
    id: 'style_03b',
    shortLabel: '3B 青春BD',
    selectLabel: '🌤️ 3B 青春新番海报 BD 风（Ogipote×伊右群×Dino）',
    slashName: '🌤️ 3B 青春新番海报BD风 (Ogipote×伊右群×Dino)',
    description: 'CloverWorks 青春新番 BD 封面通透色彩与清亮眼神发丝',
    scope: 'SFW',
    artistString:
      '0.66::artist:ogipote::, 0.48::artist:imigimuru::, 0.38::artist:dino (dinoartforame)::, year 2024',
    cfgRescaleWarm: 0.18,
    cfgRescaleBright: 0.2,
    ucPrefixWarm: '0.95::overexposed, blown highlights, washed out, dull colors::',
    ucPrefixBright: '1.05::overexposed, blown highlights, washed out, dull colors::',
    tailGuardWarm: '-1.4::white background, pale washed-out sky, flat cel shading, tiny distant figure::',
    tailGuardBright:
      '-1.5::heterochromia, tiny distant figure, empty sky above head, white background, flat cel shading::',
    extraUcTerms:
      'heterochromia, subtitle, tv broadcast, watercolor (medium), pastel (medium), western oil portrait',
  },
  {
    id: 'style_08',
    shortLabel: '8号 白昼R18',
    selectLabel: '💦 8号 R18 明亮白昼清透水光风（远坂×Tiv×Mignon×Kairu×Hews · 主力）',
    slashName: '💦 8号 R18明亮白昼清透水光风 (远坂×Tiv×Mignon×Kairu×Hews)',
    description: '明亮白昼细彩线清透冷白皮水光，自动切换私房4画师与硬核5画师(+Hews)增幅',
    scope: 'R18',
    artistString:
      '0.66::artist:toosaka asagi::, 0.26::artist:tiv::, 0.44::artist:mignon::, 0.24::artist:kairunoburogu::, year 2024',
    hardcoreArtistString:
      '0.58::artist:toosaka asagi::, 0.22::artist:tiv::, 0.40::artist:mignon::, 0.28::artist:kairunoburogu::, 0.22::artist:hews::, year 2024',
    cfgRescaleWarm: 0.12,
    cfgRescaleBright: 0.12,
    ucPrefixWarm:
      '0.85::closed mouth, angry, serious, sad, ugly face, distorted face, cross-eyed, crazy eyes::, 0.65::tan, tanlines, orange skin, dark skin, peach skin, yellow skin::, 0.70::flat color, simple shading, white skin, colorless skin::, 0.80::impasto, thick painting, oil painting (medium), realistic, 3d, photorealistic, greasy skin, shiny plastic skin::, 0.70::overexposed, blown highlights, washed out, milky fog, dark room, gloomy, harsh spotlight::',
    ucPrefixBright:
      '0.85::closed mouth, angry, serious, sad, ugly face, distorted face, cross-eyed, crazy eyes::, 0.65::tan, tanlines, orange skin, dark skin, peach skin, yellow skin::, 0.70::flat color, simple shading, white skin, colorless skin::, 0.80::impasto, thick painting, oil painting (medium), realistic, 3d, photorealistic, greasy skin, shiny plastic skin::, 0.70::overexposed, blown highlights, washed out, milky fog, dark room, gloomy, harsh spotlight::',
    tailGuardWarm: '-1.5::backlighting, dark room, night::',
    tailGuardBright: '-1.5::backlighting, dark room, night::',
    extraUcTerms: '',
    stripBaseUcTerms: [
      'flat color',
      'simple shading',
      '3d',
      'realistic',
      'photorealistic',
      'overexposed',
      'washed out',
      'harsh spotlight',
    ],
    artistFirst: true,
    lineHeadTags: 'colored lineart, thin lineart, clean lineart, detailed, sharp focus',
    qualityToggle: true,
    ucPreset: 0,
  },
  {
    id: 'style_02b',
    shortLabel: '2B R18丝缎',
    selectLabel: '🔞 2B R18 晶莹冷艳丝缎风（Ashima×Hiten×千代×Kairu · 瑟瑟推荐）',
    slashName: '🔞 2B R18晶莹冷艳丝缎风 (Ashima×Hiten×千代×Kairu)',
    description: '70%高颜值冷白丝缎主锚 + 30%无码水光肉感辅锚，自动适配轻解与真枪实弹',
    scope: 'R18',
    artistString:
      '0.78::artist:ashima (roro046)::, 0.52::artist:hiten (hitenkei)::, 0.48::artist:qiandaiyiyu::, year 2024',
    hardcoreArtistString:
      '0.76::artist:ashima (roro046)::, 0.48::artist:hiten (hitenkei)::, 0.35::artist:qiandaiyiyu::, 0.30::artist:kairunoburogu::, year 2024',
    cfgRescaleWarm: 0.2,
    cfgRescaleBright: 0.2,
    ucPrefixWarm:
      '1.15::overexposed, harsh spotlight, bright white glare, lens flare, blown highlights, washed out::',
    ucPrefixBright:
      '1.15::overexposed, harsh spotlight, bright white glare, lens flare, blown highlights, washed out::',
    tailGuardWarm: '',
    tailGuardBright: '',
    extraUcTerms: '',
  },
  {
    id: 'style_02a',
    shortLabel: '2A R18暗调',
    selectLabel: '🔞 2A R18 剧场暗面水光风（米山舞×Ask×Mignon×Hews）',
    slashName: '🔞 2A R18剧场暗面水光风 (米山舞×Ask×Mignon×Hews)',
    description: '剧场暗调暖光勾勒汗湿水光肌肤张力，自动适配私房诱惑与无码结合',
    scope: 'R18',
    artistString:
      '0.78::artist:yoneyama mai::, 0.55::artist:ask (askzy)::, 0.45::artist:mignon::, year 2024',
    hardcoreArtistString:
      '0.76::artist:yoneyama mai::, 0.50::artist:ask (askzy)::, 0.42::artist:mignon::, 0.28::artist:hews::, year 2024',
    cfgRescaleWarm: 0.2,
    cfgRescaleBright: 0.2,
    ucPrefixWarm:
      '1.15::overexposed, harsh spotlight, bright white glare, lens flare, blown highlights, washed out::',
    ucPrefixBright:
      '1.15::overexposed, harsh spotlight, bright white glare, lens flare, blown highlights, washed out::',
    tailGuardWarm: '',
    tailGuardBright: '',
    extraUcTerms: '',
  },
];

const STYLE_MAP = new Map<NaiStylePresetId, NaiStylePresetChoice>(
  NAI_STYLE_PRESET_CHOICES.map((c) => [c.id, c]),
);

const HARDCORE_EXPLICIT_PROMPT_RE =
  /\b(?:pussy|open\s+pussy|pink\s+pussy|spread\s+pussy|vaginal|penis|penetration|sex|cowgirl|doggystyle|missionary|mating\s+press|cum|fellatio|oral|paizuri|handjob|footjob|masturbat\w*|fingering|cunnilingus)\b/i;

const BRIGHT_DAYLIGHT_PROMPT_RE =
  /\b(?:sunlit|sunny|beach|ocean|seaside|daylight|clouds?|sky|corridor|terrace|outdoor|garden|conservatory)\b/i;

const EXPLICIT_NIGHT_SCENE_PROMPT_RE =
  /\b(?:night|nighttime|midnight|moonlight|starry\s+sky|evening\s+sky|city\s+lights|twilight)\b/i;

const EXPLICIT_NSFW_PROMPT_RE =
  /\b(?:nsfw|topless|bare\s+breasts?|nipples?|nude|naked)\b/i;

const EXPLICIT_LIGHT_PROMPT_RE =
  /\b(?:sunlight|daylight|moonlight|lighting|lamp|lantern|glow|backlit|backlighting|rim\s+light|spotlight|chiaroscuro|sunlit|sunny|twilight)\b/i;

const EXPLICIT_SCENE_PROMPT_RE =
  /\b(?:bedroom|bathroom|shower|bathtub|classroom|cafe|balcony|beach|ocean|seaside|corridor|terrace|outdoor|garden|conservatory|veranda|living\s+room|sofa|library|forest|courtyard|hall|desk|window)\b/i;

const EXISTING_ARTIST_TAG_RE = /\bartist\s*:/i;

export interface NaiSceneTraits {
  hasExplicitLight: boolean;
  hasExplicitScene: boolean;
  isHardcoreExplicit: boolean;
  isBrightDaylight: boolean;
  isExplicitNight: boolean;
  hasExplicitNsfw: boolean;
}

export function detectNaiSceneTraits(lowerText: string): NaiSceneTraits {
  const isHardcoreExplicit = HARDCORE_EXPLICIT_PROMPT_RE.test(lowerText);
  const isExplicitNight = EXPLICIT_NIGHT_SCENE_PROMPT_RE.test(lowerText);
  const isBrightDaylight = !isExplicitNight && BRIGHT_DAYLIGHT_PROMPT_RE.test(lowerText);
  const hasExplicitNsfw = isHardcoreExplicit || EXPLICIT_NSFW_PROMPT_RE.test(lowerText);
  const hasExplicitLight =
    isBrightDaylight || isExplicitNight || EXPLICIT_LIGHT_PROMPT_RE.test(lowerText);
  const hasExplicitScene =
    isBrightDaylight || isExplicitNight || EXPLICIT_SCENE_PROMPT_RE.test(lowerText);
  return {
    hasExplicitLight,
    hasExplicitScene,
    isHardcoreExplicit,
    isBrightDaylight,
    isExplicitNight,
    hasExplicitNsfw,
  };
}

export function resolveNaiStylePreset(
  raw: string | null | undefined,
): NaiStylePresetChoice | undefined {
  if (!raw) return undefined;
  return STYLE_MAP.get(raw.trim() as NaiStylePresetId);
}

export function formatNaiStyleShortLabel(raw: string | null | undefined): string {
  const found = resolveNaiStylePreset(raw);
  if (!found || found.id === 'none') return '原串直通';
  return found.shortLabel;
}

export interface SelfieAutoStyleSpec {
  presetId: 'style_04a' | 'style_08';
  artistString: string;
  cfgRescale: number;
  ucPrefix: string;
  tailGuard: string;
  extraUcTerms: string;
  stripBaseUcTerms?: readonly string[];
  artistFirst?: boolean;
  lineHeadTags?: string;
  qualityToggle?: boolean;
  ucPreset?: number;
}

const STYLE08_FACE_EXPRESSION_UC_RE =
  /0\.85::closed mouth, angry, serious, sad, ugly face, distorted face, cross-eyed, crazy eyes::,\s*/i;

/**
 * Resolve verified artist string & exposure gear for OC selfies:
 * - SFW -> Style 4A (Ashima x Dino x Ask cold-porcelain silky luster)
 * - R18 -> Stock Style 08 V5 (Toosaka x Tiv x Mignon x Kairu [+0.22 Hews], cfg=0.12, quality_toggle=true, uc_preset=0)
 */
export function resolveSelfieAutoStyleSpec(params: {
  nsfw: boolean;
  isDuo: boolean;
  hasHardcoreExplicit: boolean;
  brightDaylightScene: boolean;
  nightScene?: boolean;
  omitFaceExpressionUc?: boolean;
}): SelfieAutoStyleSpec {
  if (params.nsfw) {
    const preset = STYLE_MAP.get('style_08')!;
    const useHardcore = Boolean(params.isDuo || params.hasHardcoreExplicit);
    const artistString =
      useHardcore && preset.hardcoreArtistString ? preset.hardcoreArtistString : preset.artistString;
    const tailGuard = params.nightScene ? '-1.5::backlighting::' : preset.tailGuardWarm;
    const ucPrefix = params.omitFaceExpressionUc
      ? preset.ucPrefixWarm.replace(STYLE08_FACE_EXPRESSION_UC_RE, '')
      : preset.ucPrefixWarm;
    return {
      presetId: 'style_08',
      artistString,
      cfgRescale: preset.cfgRescaleWarm,
      ucPrefix,
      tailGuard,
      extraUcTerms: preset.extraUcTerms,
      ...(preset.stripBaseUcTerms ? { stripBaseUcTerms: preset.stripBaseUcTerms } : {}),
      ...(preset.artistFirst ? { artistFirst: true } : {}),
      ...(preset.lineHeadTags ? { lineHeadTags: preset.lineHeadTags } : {}),
      ...(preset.qualityToggle !== undefined ? { qualityToggle: preset.qualityToggle } : {}),
      ...(preset.ucPreset !== undefined ? { ucPreset: preset.ucPreset } : {}),
    };
  }

  const preset = STYLE_MAP.get('style_04a')!;
  const isBright = params.brightDaylightScene;
  return {
    presetId: 'style_04a',
    artistString: preset.artistString,
    cfgRescale: isBright ? preset.cfgRescaleBright : preset.cfgRescaleWarm,
    ucPrefix: isBright ? preset.ucPrefixBright : preset.ucPrefixWarm,
    tailGuard: isBright ? preset.tailGuardBright : preset.tailGuardWarm,
    extraUcTerms: preset.extraUcTerms,
    ...(preset.stripBaseUcTerms ? { stripBaseUcTerms: preset.stripBaseUcTerms } : {}),
  };
}

/**
 * Apply a chosen `NaiStylePresetId` onto a processed `/draw` or `/img2img` prompt + negative prompt.
 */
export function applyNaiStylePresetToPrompt(params: {
  styleId: string | null | undefined;
  finalPrompt: string;
  finalNegativePrompt: string;
  charCount?: number;
}): {
  prompt: string;
  negativePrompt: string;
  cfgRescale?: number;
  qualityToggle?: boolean;
  ucPreset?: number;
} {
  const preset = resolveNaiStylePreset(params.styleId);
  if (!preset || preset.id === 'none') {
    return {
      prompt: params.finalPrompt,
      negativePrompt: params.finalNegativePrompt,
    };
  }

  const promptText = params.finalPrompt.trim();
  const traits = detectNaiSceneTraits(promptText.toLowerCase());
  const isHardcore = traits.isHardcoreExplicit;
  const isBright = traits.isBrightDaylight;
  const isExplicitNight = traits.isExplicitNight;
  const hasExplicitNsfw = traits.hasExplicitNsfw;

  const chosenArtist =
    isHardcore && preset.hardcoreArtistString ? preset.hardcoreArtistString : preset.artistString;
  const rawTailGuard = isBright ? preset.tailGuardBright : preset.tailGuardWarm;
  const tailGuard =
    preset.id === 'style_08' && isExplicitNight ? '-1.5::backlighting::' : rawTailGuard;
  const ucPrefix = isBright ? preset.ucPrefixBright : preset.ucPrefixWarm;
  const cfgRescale = isBright ? preset.cfgRescaleBright : preset.cfgRescaleWarm;

  const alreadyHasArtist = EXISTING_ARTIST_TAG_RE.test(promptText);
  let nextPrompt = promptText;
  if (preset.lineHeadTags && !/\bcolored\s+lineart\b/i.test(nextPrompt)) {
    nextPrompt = `${preset.lineHeadTags}, ${nextPrompt}`;
  }
  if (tailGuard && !nextPrompt.includes(tailGuard)) {
    const trimmed = nextPrompt.replace(/,+\s*$/, '');
    nextPrompt = `${trimmed},\n${tailGuard},`;
  }
  if (chosenArtist && !alreadyHasArtist) {
    if (preset.artistFirst) {
      nextPrompt = `${chosenArtist},\n${nextPrompt}`;
    } else {
      const trimmed = nextPrompt.replace(/,+\s*$/, '');
      nextPrompt = `${trimmed},\n\n${chosenArtist}`;
    }
  }

  const baseNegForMerge = preset.stripBaseUcTerms?.length
    ? stripTermsFromNegative(params.finalNegativePrompt, new Set(preset.stripBaseUcTerms))
    : params.finalNegativePrompt;
  const extraNegParts = [ucPrefix, preset.extraUcTerms].filter(Boolean).join(', ');
  let nextNeg = extraNegParts
    ? mergeNegativePrompts(extraNegParts, baseNegForMerge)
    : baseNegForMerge;

  if (hasExplicitNsfw) {
    nextNeg = nextNeg
      .replace(/(?:^|,\s*)nsfw(?=,|$)/gi, '')
      .replace(/^,\s*|\s*,\s*$/g, '');
  }

  if (hasMultiCharacterOrViewCue(nextPrompt, params.charCount ?? 0)) {
    nextNeg = stripExtraCharactersFromNegative(nextNeg);
  }

  return {
    prompt: nextPrompt,
    negativePrompt: nextNeg,
    ...(cfgRescale > 0 ? { cfgRescale } : {}),
    ...(preset.qualityToggle !== undefined ? { qualityToggle: preset.qualityToggle } : {}),
    ...(preset.ucPreset !== undefined ? { ucPreset: preset.ucPreset } : {}),
  };
}
