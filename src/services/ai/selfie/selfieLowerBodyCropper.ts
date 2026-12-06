import { splitTopLevelTags } from '../../imagePromptProcessor.js';
import {
  DISTAL_FOOTWEAR_OR_SHIN_TAG_RE,
  EYE_OR_HEAD_UC_NOISE_RE,
  HEAD_AND_UPPER_APPEARANCE_TAG_RE,
  PANTYHOSE_OR_TIGHTS_RE,
  THIGHHIGHS_OR_STOCKINGS_RE,
  UPPER_GARMENT_OR_BREAST_TAG_RE,
} from './selfieLexicon.js';
import { ensureTrailingComma } from './selfieTypesAndDefaults.js';

export type LowerLegwearKind = 'pantyhose' | 'thighhighs' | 'bare';
export type LowerBottomKind = 'skirt' | 'shorts' | 'leotard' | 'dress' | 'none';
export type LowerPantyMode = 'none' | 'panties' | 'aside';

export function classifyLowerCostumeTraits(costumeLine: string): {
  legwearKind: LowerLegwearKind;
  bottomKind: LowerBottomKind;
} {
  const lower = costumeLine.toLowerCase();
  const legwearKind: LowerLegwearKind = PANTYHOSE_OR_TIGHTS_RE.test(lower)
    ? 'pantyhose'
    : THIGHHIGHS_OR_STOCKINGS_RE.test(lower)
      ? 'thighhighs'
      : 'bare';

  const bottomKind: LowerBottomKind = /\bskirt\b/.test(lower)
    ? 'skirt'
    : /\bshorts\b/.test(lower)
      ? 'shorts'
      : /\bleotard\b/.test(lower)
        ? 'leotard'
        : /\b(?:dress|negligee)\b/.test(lower)
          ? 'dress'
          : 'none';

  return { legwearKind, bottomKind };
}

/**
 * Strip head, hair, eye, facial-mole, and breast anchors from Character 1 Line 1
 * when compiling a `lower` (waist-to-thigh close-up) shot so NAI V5 does not zoom out
 * to fit off-frame head ornaments or eyes, while preserving a natural slender waist-to-hip curve.
 */
export function buildLowerBodyCharacterAppearance(
  effectiveAppearance: string,
  effectiveNsfw = false,
): string {
  const tags = splitTopLevelTags(effectiveAppearance);
  let gender: 'girl' | 'boy' | 'other' = 'girl';
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const raw of tags) {
    const t = raw.trim();
    const lower = t.toLowerCase();
    if (!lower) continue;
    if (lower === 'girl' || lower === 'boy' || lower === 'other') {
      gender = lower;
      continue;
    }
    if (HEAD_AND_UPPER_APPEARANCE_TAG_RE.test(lower)) {
      continue;
    }
    if (!seen.has(lower)) {
      seen.add(lower);
      kept.push(t);
    }
  }

  const anchors = effectiveNsfw
    ? ['slender waist', 'wide hips', 'smooth thighs']
    : ['slender waist', 'shapely hips', 'smooth thighs'];
  for (const extra of anchors) {
    if (!seen.has(extra)) {
      seen.add(extra);
      kept.push(extra);
    }
  }

  return ensureTrailingComma([gender, ...kept].join(', '));
}

/**
 * Strip throat clasps, tops, sleeves, obi sashes, breast tags, shins, and distal shoes from
 * Character 1 Line 2 for `lower` close-up framing so attention concentrates on waist, hips,
 * groin/skirt, and symmetrical upper-to-mid thighs.
 */
export function buildLowerBodyCostumeLine(
  selectedCostumeLine: string,
  effectiveNsfw: boolean,
  options?: { pantyMode?: LowerPantyMode; sfwFallbackCostumeLine?: string },
): string {
  const pantyMode = options?.pantyMode ?? 'none';
  const sourceLine =
    pantyMode === 'panties' && options?.sfwFallbackCostumeLine
      ? options.sfwFallbackCostumeLine
      : selectedCostumeLine;
  const tags = splitTopLevelTags(sourceLine);
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const raw of tags) {
    const t = raw.trim();
    const lower = t.toLowerCase();
    if (!lower) continue;
    if (UPPER_GARMENT_OR_BREAST_TAG_RE.test(lower)) continue;
    if (DISTAL_FOOTWEAR_OR_SHIN_TAG_RE.test(lower)) continue;
    if (
      (pantyMode === 'panties' || pantyMode === 'aside') &&
      /\b(?:bottomless|no\s+panties)\b/i.test(lower)
    ) {
      continue;
    }
    if (!seen.has(lower)) {
      seen.add(lower);
      kept.push(t);
    }
  }

  const joinedLower = kept.join(', ').toLowerCase();
  const hasThighhighs = /\b(?:thighhighs?|stockings?)\b/.test(joinedLower);

  if (pantyMode === 'panties') {
    for (const tag of ['white lace panties with small crimson ribbon bow', 'panties']) {
      if (!seen.has(tag) && !joinedLower.includes('panties')) {
        seen.add(tag);
        kept.unshift(tag);
      }
    }
  } else if (pantyMode === 'aside') {
    for (const tag of [
      'white lace panties pulled aside',
      'panties aside',
      'pussy',
      'pink pussy',
      'hairless',
    ]) {
      if (!seen.has(tag) && !joinedLower.includes(tag)) {
        seen.add(tag);
        kept.unshift(tag);
      }
    }
  } else if (effectiveNsfw) {
    for (const reqTag of ['bottomless', 'bare hips', 'pussy', 'pink pussy', 'hairless', 'no panties']) {
      if (!seen.has(reqTag) && !joinedLower.includes(reqTag)) {
        seen.add(reqTag);
        kept.unshift(reqTag);
      }
    }
  }

  if (hasThighhighs) {
    if (!seen.has('matching thighhighs')) {
      kept.push('matching thighhighs');
    }
    if (!seen.has('skindentation')) {
      kept.push('skindentation');
    }
  }

  if (kept.length === 0) {
    if (pantyMode === 'panties') {
      return 'pleated mini skirt, white lace panties, thighhighs, matching thighhighs, skindentation,';
    }
    return effectiveNsfw
      ? 'bottomless, bare hips, pussy, pink pussy, hairless, no panties,'
      : 'pleated mini skirt, thighhighs, matching thighhighs, skindentation,';
  }

  return ensureTrailingComma(kept.join(', '));
}

export function cleanUcForLowerCloseUp(uc: string): string {
  return uc.replace(EYE_OR_HEAD_UC_NOISE_RE, '');
}
