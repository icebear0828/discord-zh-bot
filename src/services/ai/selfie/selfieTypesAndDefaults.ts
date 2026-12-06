import type { ImageAspectRatio } from '../../../config/defaults.js';
import {
  DEFAULT_AI_SELFIE_CONFIG,
  DEFAULT_CUSTOM_OC_CONFIG,
  VALID_OC_PRESET_ID_RE,
  type AiCustomOcConfig,
  type AiOcPresetKey,
  type AiSelfieConfig,
  type OcSelfieFraming,
  type OcSelfieStyle,
} from '../../../types/domainTypes.js';
import { isRecord } from '../../../utils/common.js';
import type { NaiCharCaption } from '../../imageClient.js';
import { sanitizeTagSegment, splitTopLevelTags } from '../../imagePromptProcessor.js';
import {
  OC_CAMERA_ANGLE_TAGS,
  type OcCameraAngle,
  type OcPoseCluster,
  type OcPosePreset,
  type OcPoseTier,
} from '../../ocPoseCatalog.js';
import {
  EXPLICIT_DUO_INTENT_RE,
  EXPLICIT_FULL_NUDE_REQUEST_RE,
  EXPLICIT_NUDITY_OUTFIT_TAG_RE,
  EXPLICIT_TAG_FILTER_RE,
  EXPLICIT_USER_NSFW_RE,
  SPICY_POSE_HINT_RE,
  USER_UNDRESS_INTENT_RE,
  YURI_DUO_RE,
} from './selfieLexicon.js';

export {
  DEFAULT_AI_SELFIE_CONFIG,
  DEFAULT_CUSTOM_OC_CONFIG,
  EXPLICIT_DUO_INTENT_RE,
  EXPLICIT_FULL_NUDE_REQUEST_RE,
  EXPLICIT_NUDITY_OUTFIT_TAG_RE,
  EXPLICIT_TAG_FILTER_RE,
  EXPLICIT_USER_NSFW_RE,
  isRecord,
  OC_CAMERA_ANGLE_TAGS,
  SPICY_POSE_HINT_RE,
  USER_UNDRESS_INTENT_RE,
  VALID_OC_PRESET_ID_RE,
  YURI_DUO_RE,
  type AiCustomOcConfig,
  type AiOcPresetKey,
  type AiSelfieConfig,
  type OcCameraAngle,
  type OcPoseCluster,
  type OcPosePreset,
  type OcPoseTier,
  type OcSelfieFraming,
  type OcSelfieStyle,
};

export interface OcOutfitPreset {
  id: string;
  name: string;
  summaryZh: string;
  ootdEligible: boolean;
  ootdPool?: 'sfw' | 'nsfw';
  hairAccessory?: string;
  bodyAnchors?: string;
  costumeNsfw?: string;
  costumePortrait: string;
  costumeUpper: string;
  costumeFull: string;
  silhouetteGuard: string;
  themeHint?: string;
  keywordsZh?: readonly string[];
}

export interface AiOcProfile {
  id: string;
  name: string;
  description: string;
  visualSummaryZh: string;
  baseAppearanceZh?: string;
  baseAppearance?: string;
  defaultHairAccessory?: string;
  bodyAnchors?: string;
  costumeNsfw?: string;
  appearance: string;
  costumePortrait: string;
  costumeUpper: string;
  costumeFull: string;
  silhouetteGuard: string;
  defaultThemeHint: string;
  outfits?: readonly OcOutfitPreset[];
}

export interface SelfieSkillSpec {
  framing?: OcSelfieFraming;
  aspect?: ImageAspectRatio;
  style?: OcSelfieStyle;
  pose?: string;
  angle?: OcCameraAngle;
  outfitId?: string;
  scene?: string;
  action?: string;
  sentence?: string;
  animal?: string;
  outfit?: string;
  legwear?: string;
  footwear?: string;
  barefoot?: boolean;
  stripShoes?: boolean;
  partnerAction?: string;
  partnerOutfit?: string;
  duo?: boolean;
  nsfw?: boolean;
}

export interface CompiledOcSelfiePrompt {
  prompt: string;
  negativePrompt: string;
  charCaptions: NaiCharCaption[];
  aspectRatio: ImageAspectRatio;
  steps: number;
  scale: number;
  cfgRescale: number;
  qualityToggle?: boolean;
  ucPreset?: number;
  nsfw: boolean;
  spoiler: boolean;
  framing: OcSelfieFraming;
  style: OcSelfieStyle;
  poseId?: string;
  outfitId?: string;
}

// Shared core components for NovelAI V5 Undesired Content (UC) presets
export const V5_SOLO_UC_CORE = {
  heavyHands:
    'extra fingers, extra toes, extra digits, fewer digits, fused fingers, mutated hands, poorly drawn hands, claw',
  heavyRender: 'deformed, 3d, realistic, photorealistic',
  qualityTail:
    'scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, displeasing, chromatic aberration, dithering',
  anatomyTail: '@_@, bad anatomy, bad hands',
} as const;

function buildV5UcPreset(spec: {
  heavyPrefix?: readonly string[];
  heavyMiddle?: readonly string[];
  heavySuffix?: readonly string[];
  tailLight?: readonly string[];
  includeFilmGrain?: boolean;
  includeHalftone?: boolean;
  includeMultipleViews?: boolean;
  tailPage?: readonly string[];
  includeNeckGuards?: boolean;
}): string {
  const heavy = [
    ...(spec.heavyPrefix ?? []),
    V5_SOLO_UC_CORE.heavyHands,
    ...(spec.heavyMiddle ?? []),
    V5_SOLO_UC_CORE.heavyRender,
    ...(spec.heavySuffix ?? []),
  ].join(', ');
  const tail = [
    'lowres, blurry, out of focus',
    ...(spec.tailLight ?? []),
    'artistic error',
    ...(spec.includeFilmGrain ? ['film grain'] : []),
    V5_SOLO_UC_CORE.qualityTail,
    ...(spec.includeHalftone ? ['halftone, screentone'] : []),
    ...(spec.includeMultipleViews ? ['multiple views'] : []),
    'too many watermarks',
    ...(spec.tailPage ?? []),
    V5_SOLO_UC_CORE.anatomyTail,
    ...(spec.includeNeckGuards ? ['long neck, twisted neck'] : []),
    'mismatched pupils',
  ].join(', ');
  return `2::${heavy}, ::, ${tail}`;
}

export const V5_SOLO_UC = buildV5UcPreset({
  heavyPrefix: ['extra characters'],
  heavyMiddle: [
    'extra arms, extra legs, fused legs, duplicate object, hair over eyes, obscured eyes, logo, watermark, signature, text',
  ],
  heavySuffix: [
    'anime screencap, flat color, simple shading, retro artstyle, 1990s (style), 2000s (style)',
  ],
  tailLight: ['overexposed, washed out, harsh spotlight'],
  includeFilmGrain: true,
  includeHalftone: true,
  includeMultipleViews: true,
  tailPage: ['negative space, blank page'],
  includeNeckGuards: true,
});

export const V5_WATERCOLOR_UC = buildV5UcPreset({
  heavyPrefix: ['extra characters'],
  heavyMiddle: ['extra arms, duplicate object, hair over eyes, logo, watermark, signature, text'],
  tailLight: ['harsh spotlight'],
  includeFilmGrain: false,
  includeHalftone: true,
  includeMultipleViews: true,
  includeNeckGuards: true,
});

export const V5_GRAPHIC_UC = buildV5UcPreset({
  heavyPrefix: ['extra characters'],
  heavyMiddle: ['extra arms, watermark, signature'],
  tailLight: ['overexposed, washed out'],
  includeFilmGrain: true,
  includeHalftone: false,
  includeMultipleViews: false,
  tailPage: ['blank page'],
  includeNeckGuards: true,
});

export const V5_STICKER_UC = buildV5UcPreset({
  heavyMiddle: ['logo, watermark, signature'],
  tailLight: ['overexposed, washed out'],
  includeFilmGrain: true,
  includeHalftone: true,
  includeMultipleViews: false,
  tailPage: ['blank page'],
  includeNeckGuards: false,
});

export const ANTI_CENSOR_UC_TAGS =
  'censored, mosaic censoring, bar censor, light censor, pointillism censor';

export const ANTI_CENSOR_NEG15_TERMS = 'censored, mosaic censoring, bar censor';

export const NSFW_UNDRESS_NEG15_TERMS =
  'bra, bikini, lingerie covering breasts, camisole, shirt, halter top, qipao, dress, skirt, panties, shorts, underwear, pubic hair, covering crotch, hands covering crotch, convenient censoring, detached sleeves';

export const NSFW_OUTFIT_EXPOSURE_NEG15_TERMS =
  'covering breasts, covering nipples, hands covering breasts, pasties, nippleless, covering crotch, hands covering crotch, panties covering pussy, underwear covering crotch, convenient censoring, pubic hair';

export const R18_POSITIVE_PREFIX = 'nsfw';

export const DEFAULT_NSFW_BODY_ANCHORS = 'smooth dewy skin, slender waist, curvy,';

export const DEFAULT_COSTUME_NSFW =
  'completely nude, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no bra, no panties,';

export const DEFAULT_CUSTOM_OC_WARDROBE: readonly OcOutfitPreset[] = [
  {
    id: 'custom_default',
    name: '🎀 经典开衫学院服',
    summaryZh: '白衬衫配深色丝带领结、修身针织开衫与百褶短裙乐福鞋',
    ootdEligible: true,
    keywordsZh: ['学院服', '校服', '白衬衫', '百褶裙'],
    costumePortrait: DEFAULT_CUSTOM_OC_CONFIG.costumePortrait,
    costumeUpper: DEFAULT_CUSTOM_OC_CONFIG.costumeUpper,
    costumeFull: DEFAULT_CUSTOM_OC_CONFIG.costumeFull,
    silhouetteGuard: '',
  },
  {
    id: 'custom_urban',
    name: '🏙️ 假日针织贝雷私服',
    summaryZh: '软呢贝雷帽、米白露肩针织衫与高腰短裙短靴',
    ootdEligible: true,
    keywordsZh: ['都市私服', '私服', '贝雷帽', '针织衫', '露肩毛衣'],
    hairAccessory: 'wool beret tilted slightly on head,',
    costumePortrait: 'cream off-shoulder ribbed knit sweater, delicate silver pendant necklace,',
    costumeUpper:
      'cream off-shoulder ribbed knit sweater, high-waisted dark pleated skirt, sheer black tights,',
    costumeFull:
      'cream off-shoulder ribbed knit sweater, high-waisted dark pleated skirt, sheer black tights, black ankle boots,',
    silhouetteGuard: '-1.2::school uniform, tie::,',
  },
  {
    id: 'custom_cozy',
    name: '🛋️ 暖绒宽松居家服',
    summaryZh: '柔顺披肩散发、丝质吊带配宽松针织长开衫与家居短裤',
    ootdEligible: true,
    keywordsZh: ['居家服', '睡衣', '家居短裤', '慵懒开衫'],
    costumePortrait: 'soft pastel camisole top, oversized cream knit lounge cardigan,',
    costumeUpper:
      'soft pastel camisole top, oversized cream knit lounge cardigan, matching lounge shorts,',
    costumeFull:
      'soft pastel camisole top, oversized cream knit lounge cardigan, matching lounge shorts, bare feet,',
    silhouetteGuard: '-1.2::shoes, boots, formal blazer::,',
  },
];

export const VALID_ASPECTS: ReadonlySet<string> = new Set<ImageAspectRatio>([
  '2:3',
  '3:2',
  '1:1',
  '9:16',
  '16:9',
]);

export const VALID_PO_CLUSTERS: ReadonlySet<string> = new Set<OcPoseCluster>([
  'cute_heart',
  'cute_peace',
  'cute_face',
  'cute_playful',
  'cute_shy',
  'stand_casual',
  'stand_lookback',
  'sit_relaxed',
  'sit_girl',
  'squat_kneel',
  'lie_casual',
  'spicy_upper',
  'spicy_curve',
  'nsfw_tease',
  'nsfw_open',
  'nsfw_present',
  'nsfw_spread',
  'nsfw_masturbate',
  'duo_cuddle',
  'duo_intimate',
]);

export function ensureTrailingComma(text: string): string {
  const trimmed = text.trim().replace(/,+$/, '').trim();
  return trimmed ? `${trimmed},` : '';
}

export function normalizeCameraAngle(raw: unknown): OcCameraAngle | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'front' || v === 'straight_on') return 'front';
  if (v === 'three_quarter' || v === 'diag' || v === 'diagonal' || v === '3/4') {
    return 'three_quarter';
  }
  if (v === 'high' || v === 'from_above' || v === 'high_angle' || v === 'overhead') return 'high';
  if (v === 'low' || v === 'from_below' || v === 'low_angle') return 'low';
  if (v === 'side' || v === 'profile' || v === 'from_side') return 'side';
  return undefined;
}

/**
 * Normalize OC Character 1 Line 1 (`OC_APPEARANCE`):
 * Strictly start with `girl,` / `boy,` / `other,` and strip `1girl`/`1boy`/`solo` count tags
 * per NovelAI V5 multi-character / Character 1 SOP.
 */
export function normalizeOcAppearance(raw: string): string {
  const tags = splitTopLevelTags(sanitizeTagSegment(raw));
  let genderNoun: 'girl' | 'boy' | 'other' = 'girl';
  const filtered: string[] = [];
  const seen = new Set<string>();

  for (const tag of tags) {
    const trimmed = tag.trim();
    const lower = trimmed.toLowerCase();
    if (!lower || lower === 'solo') continue;
    if (/^\d*girls?$/.test(lower) || lower === 'female' || lower === 'woman') {
      genderNoun = 'girl';
      continue;
    }
    if (/^\d*boys?$/.test(lower) || lower === 'male' || lower === 'man') {
      genderNoun = 'boy';
      continue;
    }
    if (lower === 'other' || lower === '1other') {
      genderNoun = 'other';
      continue;
    }
    if (seen.has(lower)) continue;
    seen.add(lower);
    filtered.push(trimmed);
  }

  return ensureTrailingComma([genderNoun, ...filtered].join(', '));
}

export function normalizeOcCostumeTier(raw: string): string {
  const cleaned = sanitizeTagSegment(raw);
  return ensureTrailingComma(cleaned);
}
