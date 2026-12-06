import { isRecord } from '../utils/common.js';

// ---------------------------------------------------------------------------
// Credit & Loan domain types/defaults
// ---------------------------------------------------------------------------

export interface CreditLoanConfig {
  bankLoanMaxCap: number;
  bankLoanMin: number;
  usuryLoanMax: number;
  usuryLoanMin: number;
  usuryDailyRate: number;
  usuryTermDays: number;
  garnishRate: number;
  hustleCooldownSec: number;
  hustleMinMultiplier: number;
  hustleMaxMultiplier: number;
  hustleCreditPenalty: number;
  dailyReviewLimit: number;
  reviewTargetCooldownSec: number;
  reviewTargetDailyCap: number;
}

export const DEFAULT_CREDIT_LOAN_CONFIG: CreditLoanConfig = {
  bankLoanMaxCap: 500_000,
  bankLoanMin: 500,
  usuryLoanMax: 100_000,
  usuryLoanMin: 1_000,
  usuryDailyRate: 0.12,
  usuryTermDays: 2,
  garnishRate: 0.5,
  hustleCooldownSec: 3_600,
  hustleMinMultiplier: 12,
  hustleMaxMultiplier: 14,
  hustleCreditPenalty: 5,
  dailyReviewLimit: 3,
  reviewTargetCooldownSec: 86_400,
  reviewTargetDailyCap: 30,
};

// ---------------------------------------------------------------------------
// RPG domain types/defaults
// ---------------------------------------------------------------------------

export type RpgClassKey = 'warrior' | 'mage' | 'ranger' | 'paladin';
export type RpgItemSlot = 'weapon' | 'armor' | 'accessory';
export type RpgItemRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

export type RpgAffixKind =
  | 'lifesteal'
  | 'combo'
  | 'thorns'
  | 'crit_dmg'
  | 'armor_pen'
  | 'dodge'
  | 'dmg_reduce'
  | 'greed';

export interface RpgAffix {
  kind: RpgAffixKind;
  /** Basis points where 100 bp = 1% */
  valueBp: number;
}

export type RpgLegendaryEffect =
  | 'phoenix_rebirth'
  | 'twin_meteor'
  | 'ancestral_war_cry'
  | 'godslayer_execute'
  | 'titan_aegis'
  | 'abyss_soul_drain';

export const RPG_AFFIX_KINDS: readonly RpgAffixKind[] = [
  'lifesteal',
  'combo',
  'thorns',
  'crit_dmg',
  'armor_pen',
  'dodge',
  'dmg_reduce',
  'greed',
];

export const RPG_LEGENDARY_EFFECTS: readonly RpgLegendaryEffect[] = [
  'phoenix_rebirth',
  'twin_meteor',
  'ancestral_war_cry',
  'godslayer_execute',
  'titan_aegis',
  'abyss_soul_drain',
];

export interface RpgConfig {
  dailyStamina: number;
  staminaPotionPrice: number;
  staminaPotionDailyLimit: number;
  classSwitchCost: number;
  bagCapacity: number;
}

export const DEFAULT_RPG_CONFIG: RpgConfig = {
  dailyStamina: 5,
  staminaPotionPrice: 3000,
  staminaPotionDailyLimit: 3,
  classSwitchCost: 10000,
  bagCapacity: 30,
};

// ---------------------------------------------------------------------------
// Blackjack domain types
// ---------------------------------------------------------------------------

export type Suit = '♠' | '♥' | '♦' | '♣';
export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';

export interface Card {
  rank: Rank;
  suit: Suit;
}

export type BlackjackStatus =
  | 'playing'
  | 'player_blackjack'
  | 'player_bust'
  | 'dealer_bust'
  | 'player_win'
  | 'dealer_win'
  | 'push';

// ---------------------------------------------------------------------------
// NovelAI Image & Style domain types
// ---------------------------------------------------------------------------

export interface NaiCharCaptionCenter {
  x: number;
  y: number;
}

export interface NaiCharCaption {
  char_caption: string;
  uc?: string;
  centers?: readonly NaiCharCaptionCenter[];
}

export const NAI_STYLE_PRESET_IDS = [
  'none',
  'style_04a',
  'style_04b',
  'style_01',
  'style_03a',
  'style_03b',
  'style_08',
  'style_02b',
  'style_02a',
] as const;

export type NaiStylePresetId = (typeof NAI_STYLE_PRESET_IDS)[number];

const NAI_STYLE_PRESET_ID_SET: ReadonlySet<string> = new Set<string>(NAI_STYLE_PRESET_IDS);

export function isValidNaiStylePresetId(raw: unknown): raw is NaiStylePresetId {
  return typeof raw === 'string' && NAI_STYLE_PRESET_ID_SET.has(raw.trim());
}

// ---------------------------------------------------------------------------
// AI OC Selfie domain types/defaults/sanitizer
// ---------------------------------------------------------------------------

export type OcCameraAngle = 'front' | 'three_quarter' | 'high' | 'low' | 'side';

export type OcPoseTier = 'sfw' | 'spicy' | 'nsfw' | 'duo_hug' | 'duo_nsfw';

export type OcPoseCluster =
  | 'cute_heart'
  | 'cute_peace'
  | 'cute_face'
  | 'cute_playful'
  | 'cute_shy'
  | 'stand_casual'
  | 'stand_lookback'
  | 'sit_relaxed'
  | 'sit_girl'
  | 'squat_kneel'
  | 'lie_casual'
  | 'spicy_upper'
  | 'spicy_curve'
  | 'nsfw_tease'
  | 'nsfw_open'
  | 'nsfw_present'
  | 'nsfw_spread'
  | 'nsfw_masturbate'
  | 'duo_cuddle'
  | 'duo_intimate';

export type AiOcPresetKey = string;
export type OcSelfieFraming = 'portrait' | 'upper' | 'lower' | 'full' | 'chibi' | 'sticker_pack';
export type OcSelfieStyle = 'anime' | 'watercolor' | 'graphic' | 'impasto' | 'nihonga';

export interface AiCustomOcConfig {
  name: string;
  appearance: string;
  costumePortrait: string;
  costumeUpper: string;
  costumeFull: string;
  silhouetteGuard: string;
}

export interface AiSelfieConfig {
  enabled: boolean;
  modelOverride?: string | null;
  ocPreset: AiOcPresetKey;
  outfitMode?: string;
  ootdOffset?: number;
  cooldownSec: number;
  allowNsfw: boolean;
  autoChannelIds?: string[];
  customOc: AiCustomOcConfig;
}

export const VALID_OC_PRESET_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;

export const DEFAULT_CUSTOM_OC_CONFIG: AiCustomOcConfig = {
  name: '默认自设',
  appearance:
    'girl, long dark hair, bright eyes, full wispy bangs, wispy sidelocks, fair skin, slender figure,',
  costumePortrait: 'white collared blouse, dark ribbon tie, tailored cardigan over shoulders,',
  costumeUpper:
    'white collared blouse, dark ribbon tie, tailored cardigan, pleated mini skirt, thighhighs,',
  costumeFull:
    'white collared blouse, dark ribbon tie, tailored cardigan, pleated mini skirt, thighhighs, dark leather loafers,',
  silhouetteGuard: '',
};

export const DEFAULT_AI_SELFIE_CONFIG: AiSelfieConfig = {
  enabled: true,
  modelOverride: null,
  ocPreset: 'auto',
  outfitMode: 'ootd',
  ootdOffset: 0,
  cooldownSec: 20,
  allowNsfw: true,
  autoChannelIds: [],
  customOc: { ...DEFAULT_CUSTOM_OC_CONFIG },
};

export function sanitizeStoredAiSelfieConfig(raw: unknown): AiSelfieConfig {
  if (!isRecord(raw)) {
    return {
      ...DEFAULT_AI_SELFIE_CONFIG,
      autoChannelIds: [],
      customOc: { ...DEFAULT_CUSTOM_OC_CONFIG },
    };
  }

  const enabled =
    typeof raw['enabled'] === 'boolean' ? raw['enabled'] : DEFAULT_AI_SELFIE_CONFIG.enabled;
  const rawModelOverride =
    typeof raw['modelOverride'] === 'string' ? raw['modelOverride'].trim().slice(0, 120) : '';
  const modelOverride = rawModelOverride ? rawModelOverride : null;
  const rawPreset = typeof raw['ocPreset'] === 'string' ? raw['ocPreset'].trim() : '';
  const ocPreset: AiOcPresetKey =
    rawPreset === 'auto' || rawPreset === 'custom' || VALID_OC_PRESET_ID_RE.test(rawPreset)
      ? rawPreset
      : DEFAULT_AI_SELFIE_CONFIG.ocPreset;
  const rawOutfitMode = typeof raw['outfitMode'] === 'string' ? raw['outfitMode'].trim() : '';
  const outfitMode =
    rawOutfitMode === 'ootd' ||
    rawOutfitMode === 'ootd_nsfw' ||
    rawOutfitMode === 'ootd_all' ||
    VALID_OC_PRESET_ID_RE.test(rawOutfitMode)
      ? rawOutfitMode
      : 'ootd';
  const ootdOffset =
    typeof raw['ootdOffset'] === 'number' && Number.isFinite(raw['ootdOffset'])
      ? Math.max(0, Math.min(10_000, Math.trunc(raw['ootdOffset'])))
      : 0;
  const cooldownSec =
    typeof raw['cooldownSec'] === 'number' && Number.isFinite(raw['cooldownSec'])
      ? Math.max(0, Math.min(600, Math.round(raw['cooldownSec'])))
      : DEFAULT_AI_SELFIE_CONFIG.cooldownSec;
  const allowNsfw =
    typeof raw['allowNsfw'] === 'boolean' ? raw['allowNsfw'] : DEFAULT_AI_SELFIE_CONFIG.allowNsfw;
  const autoChannelIds = Array.isArray(raw['autoChannelIds'])
    ? [
        ...new Set(
          raw['autoChannelIds']
            .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
            .map((x) => x.trim().slice(0, 32)),
        ),
      ].slice(0, 10)
    : [];

  const rawCustom = isRecord(raw['customOc']) ? raw['customOc'] : {};
  const name =
    typeof rawCustom['name'] === 'string' && rawCustom['name'].trim()
      ? rawCustom['name'].trim().slice(0, 40)
      : DEFAULT_CUSTOM_OC_CONFIG.name;
  const appearance =
    typeof rawCustom['appearance'] === 'string' && rawCustom['appearance'].trim()
      ? rawCustom['appearance'].trim().slice(0, 1500)
      : DEFAULT_CUSTOM_OC_CONFIG.appearance;
  const costumePortrait =
    typeof rawCustom['costumePortrait'] === 'string'
      ? rawCustom['costumePortrait'].trim().slice(0, 1500)
      : DEFAULT_CUSTOM_OC_CONFIG.costumePortrait;
  const costumeUpper =
    typeof rawCustom['costumeUpper'] === 'string'
      ? rawCustom['costumeUpper'].trim().slice(0, 1800)
      : DEFAULT_CUSTOM_OC_CONFIG.costumeUpper;
  const costumeFull =
    typeof rawCustom['costumeFull'] === 'string'
      ? rawCustom['costumeFull'].trim().slice(0, 2000)
      : DEFAULT_CUSTOM_OC_CONFIG.costumeFull;
  const silhouetteGuard =
    typeof rawCustom['silhouetteGuard'] === 'string'
      ? rawCustom['silhouetteGuard'].trim().slice(0, 400)
      : DEFAULT_CUSTOM_OC_CONFIG.silhouetteGuard;

  return {
    enabled,
    modelOverride,
    ocPreset,
    outfitMode,
    ootdOffset,
    cooldownSec,
    allowNsfw,
    autoChannelIds,
    customOc: {
      name,
      appearance,
      costumePortrait,
      costumeUpper,
      costumeFull,
      silhouetteGuard,
    },
  };
}
