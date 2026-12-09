import {
  detectNaiSceneTraits,
  resolveSelfieAutoStyleSpec,
  type SelfieAutoStyleSpec,
} from '../../image/naiStyleCatalog.js';
import { stripTermsFromNegative } from '../../image/prompt/naiPromptMerger.js';
import { mergeNegativePrompts } from '../../imagePromptProcessor.js';
import type { OcPosePreset } from '../../ocPoseCatalog.js';
import {
  dedupePromptTags,
  EXPLICIT_TAG_FILTER_RE,
  MOUTH_BUSY_ACT_RE,
  R18_BUST_OR_SLENDER_CONSTRAINT_RE,
  SERVICE_NON_GENITAL_POV_RE,
  STYLE08_DEFAULT_R18_BEDROOM_SCENE,
  STYLE08_EXPRESSION_WEIGHT_BLOCK,
  STYLE08_MOUTH_BUSY_EXPRESSION_BLOCK,
  STYLE08_PROSE_LEAD,
} from './selfieLexicon.js';
import { cleanUcForLowerCloseUp, type LowerPantyMode } from './selfieLowerBodyCropper.js';
import {
  filterConflictingGarmentGuardTerms,
  type InferredGarmentMods,
} from './selfieOutfitsAndOotd.js';
import {
  extractAnimalSpeciesWord,
  extractGuardInnerTerms,
  removeExtraCharactersFromUc,
  sanitizeFieldTags,
} from './selfieTagParser.js';
import {
  ANTI_CENSOR_NEG15_TERMS,
  ANTI_CENSOR_UC_TAGS,
  ensureTrailingComma,
  NSFW_OUTFIT_EXPOSURE_NEG15_TERMS,
  NSFW_UNDRESS_NEG15_TERMS,
  V5_GRAPHIC_UC,
  V5_SOLO_UC,
  V5_STICKER_UC,
  V5_WATERCOLOR_UC,
  type AiOcProfile,
  type OcOutfitPreset,
  type OcSelfieFraming,
  type OcSelfieStyle,
} from './selfieTypesAndDefaults.js';

type OcSelfieStyleId = OcSelfieStyle;

interface SelfieStyleRule {
  readonly id: OcSelfieStyleId;
  readonly baseUc: string;
  readonly negative20Guard?: string;
  readonly negative12Guard?: string;
  readonly getStyleTags: (opts: { isStyle08Engine: boolean; isLowerCloseUp: boolean }) => string;
}

export interface SelfieSceneCompileContext {
  readonly style: OcSelfieStyleId;
  readonly framing: OcSelfieFraming;
  readonly isLowerCloseUp: boolean;
  readonly isStyle08Engine: boolean;
  readonly effectiveNsfw: boolean;
  readonly stripExplicit: boolean;
  readonly usingCustomOutfit: boolean;
  readonly usingOutfitNsfwCostume: boolean;
  readonly selectedPresetOutfit: OcOutfitPreset;
  readonly effectiveGarmentMods: InferredGarmentMods;
  readonly selectedPose?: OcPosePreset;
  readonly sanitizedExplicitAction: string;
  readonly subjectGender: 'girl' | 'boy' | 'character';
  readonly effectiveAppearance: string;
  readonly shotPantyMode: LowerPantyMode;
  readonly hasExplicitToplessCue: boolean;
  readonly hasExplicitBottomlessCue: boolean;
  readonly isDuo: boolean;
  readonly isYuriDuo: boolean;
}

export const SELFIE_STYLE_CONFIG: Record<OcSelfieStyleId, SelfieStyleRule> = {
  anime: {
    id: 'anime',
    baseUc: V5_SOLO_UC,
    getStyleTags: ({ isStyle08Engine, isLowerCloseUp }) =>
      isStyle08Engine
        ? isLowerCloseUp
          ? 'very pale rosy-white skin, subtle dewy sheen, sweat, shiny wet skin, crisp morning side sunlight, soft airy daylight, detailed, sharp focus'
          : 'sparkling eyes, detailed eyes, long eyelashes, fine hair strands, very pale rosy-white skin, subtle dewy sheen, sweat, shiny wet skin, crisp morning side sunlight, soft airy daylight, detailed, sharp focus'
        : isLowerCloseUp
          ? 'very pale rosy-white skin, crisp natural side sunlight, soft airy daylight, clean anime coloring, detailed, sharp focus'
          : 'sparkling eyes, detailed eyes, long eyelashes, fine hair strands, very pale rosy-white skin, crisp natural side sunlight, soft airy daylight, clean anime coloring, detailed, sharp focus',
  },
  watercolor: {
    id: 'watercolor',
    baseUc: V5_WATERCOLOR_UC,
    negative12Guard: 'glossy digital shading, 3d render',
    getStyleTags: () =>
      'soft diffused daylight, watercolor (medium), traditional media, delicate ink outlines, soft watercolor wash, visible cold-press paper texture, bleeding pigment edges',
  },
  graphic: {
    id: 'graphic',
    baseUc: V5_GRAPHIC_UC,
    negative12Guard: 'soft airbrush gradient',
    getStyleTags: () =>
      'flat color, bold graphic illustration, clean crisp lineart, cel shading, art nouveau ornamental frame, sharp focus',
  },
  impasto: {
    id: 'impasto',
    baseUc: V5_SOLO_UC,
    negative20Guard:
      '-2.0::realistic, photorealistic, western oil portrait, nosebleed, realistic nose, 3d, doll::',
    negative12Guard: 'flat cel shading',
    getStyleTags: () =>
      'anime style, painterly, rich visible brushstrokes, thick impasto highlights, dramatic warm golden rim lighting, warm chiaroscuro, no lineart, sharp focus',
  },
  nihonga: {
    id: 'nihonga',
    baseUc: V5_GRAPHIC_UC,
    negative12Guard: 'glossy 3d shading, modern background',
    getStyleTags: () =>
      'nihonga, traditional Japanese mineral pigment painting, sumi ink fine linework, matte granular washi paper texture, metallic gold leaf accents, gold leaf folding byobu screen, flat atmospheric perspective',
  },
};

export function stripR18BustConstraints(raw: string): string {
  return raw
    .replace(R18_BUST_OR_SLENDER_CONSTRAINT_RE, '')
    .replace(/,\s*,+/g, ',')
    .replace(/^,\s*|\s*,\s*$/g, '');
}

export function pickStyle08ExprBlock(actionText: string): string {
  return MOUTH_BUSY_ACT_RE.test(actionText)
    ? STYLE08_MOUTH_BUSY_EXPRESSION_BLOCK
    : STYLE08_EXPRESSION_WEIGHT_BLOCK;
}

export function resolveNudityActionPrefix(
  ctx: SelfieSceneCompileContext,
  sanitizedAction: string,
): string {
  if (ctx.isLowerCloseUp) {
    if (!ctx.hasExplicitBottomlessCue || /\bpussy\b/i.test(sanitizedAction)) return '';
    return /\b(?:from\s+behind|top-down\s+bottom-up|bent\s+over|ass\s+focus)\b/i.test(sanitizedAction)
      ? 'bottomless, bare ass, pussy from behind, pink pussy, hairless, uncensored'
      : 'bottomless, bare hips, spread thighs, 1.3::open pussy, pink pussy::, hairless, uncensored';
  }
  if (!ctx.hasExplicitToplessCue) return '';
  if (
    ctx.hasExplicitBottomlessCue &&
    !SERVICE_NON_GENITAL_POV_RE.test(sanitizedAction) &&
    !/\bpussy\b/i.test(sanitizedAction)
  ) {
    if (/\b(?:from\s+behind|top-down\s+bottom-up|bent\s+over|on\s+all\s+fours)\b/i.test(sanitizedAction)) {
      return 'topless, bare breasts, nipples, bottomless, bare ass, pussy from behind, hairless, uncensored';
    }
    return ctx.isDuo
      ? 'topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, uncensored'
      : 'topless, bare breasts, nipples, bottomless, spread legs, 1.2::open pussy, pink pussy::, hairless, uncensored';
  }
  return 'topless, bare breasts, nipples';
}

const STYLE08_HAIR_TONE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:silver|white|platinum)\b/, 'periwinkle-silver'],
  [/\b(?:blonde|golden|flaxen|yellow)\b/, 'pale-gold'],
  [/\b(?:pink|rose)\b/, 'soft-rose'],
  [/\b(?:brown|chestnut|auburn|brunette)\b/, 'chestnut-brown'],
  [/\b(?:red|crimson|scarlet)\b/, 'crimson-rose'],
  [/\b(?:black|obsidian|charcoal)\b/, 'ink-black'],
  [/\b(?:dark|navy|violet|purple|blue)\b/, 'cool-indigo'],
];

function matchStyle08HairTone(text: string): string | undefined {
  for (const [pattern, tone] of STYLE08_HAIR_TONE_RULES) {
    if (pattern.test(text)) return tone;
  }
  return undefined;
}

function inferStyle08HairLineTone(appearance: string): string {
  const clauses = appearance
    .toLowerCase()
    .split(/[,;]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  const hairClauses = clauses
    .filter(
      (c) =>
        /\b(?:hair|twintails|ponytail|braids?|waves?|tendrils?|locks?|bangs|sidelocks)\b/.test(c) &&
        !/\b(?:hairpins?|hairclips?|hair\s*ornaments?|hairbands?|headbands?|skin|eyes?|eyelashes)\b/.test(c),
    )
    .join(', ');
  if (hairClauses) {
    const matched = matchStyle08HairTone(hairClauses);
    if (matched) return matched;
  }
  const nonSkinEyeClauses = clauses
    .filter((c) => !/\b(?:skin|eyes?|eyelashes|earrings?|hairpins?|hairclips?|glasses)\b/.test(c))
    .join(', ');
  return matchStyle08HairTone(nonSkinEyeClauses) ?? 'silky';
}

function lowercaseSentenceLead(sentence: string): string {
  const cleaned = sentence.trim().replace(/[.,]+$/, '').trim();
  if (!cleaned) return '';
  return /^(?:POV|NAI)\b/.test(cleaned) ? cleaned : cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

export function resolveSanitizedScene(
  ctx: SelfieSceneCompileContext,
  oc: AiOcProfile,
  rawScene?: string,
): string {
  const fallbackThemeHint = ctx.effectiveNsfw
    ? STYLE08_DEFAULT_R18_BEDROOM_SCENE
    : ctx.selectedPresetOutfit.themeHint || oc.defaultThemeHint;
  const sanitized = sanitizeFieldTags(rawScene, ctx.stripExplicit) || fallbackThemeHint;
  if (!ctx.isLowerCloseUp) return sanitized;

  return (
    sanitized
      .replace(/\b(?:dark\s+walnut|light\s+oak)\s+headboard,?\s*/gi, '')
      .replace(/\bheadboard,?\s*/gi, '')
      .replace(
        /\b(?:dark\s+velvet\s+cushions|plush\s+(?:white\s+)?pillows|soft\s+satin\s+pillows|white\s+pillows),?\s*/gi,
        ctx.effectiveNsfw ? 'rumpled deep slate-blue bedsheets, ' : 'soft rumpled silk sheets, ',
      )
      .replace(/,\s*,+/g, ',')
      .replace(/^,\s*|\s*,\s*$/g, '') ||
    (ctx.effectiveNsfw
      ? 'bright sunlit morning bedroom, rumpled deep slate-blue bedsheets, crisp morning side sunlight, soft airy daylight'
      : 'cozy bedroom interior, soft rumpled silk sheets, warm morning side window light')
  );
}

export function buildFramingTags(
  ctx: SelfieSceneCompileContext,
  angleTag: string | undefined,
  hasFromBehindInAction: boolean,
): string {
  const upperFramingTag = ctx.isStyle08Engine
    ? `close-up, upper body, thighs, pov, ${angleTag ?? 'three-quarter view'}`
    : ctx.effectiveNsfw
      ? `cowboy shot, thighs, ${angleTag ?? 'three-quarter view'}`
      : `cowboy shot, upper body, ${angleTag ?? 'three-quarter view'}`;
  const lowerAngleSegment = hasFromBehindInAction
    ? [ctx.isDuo ? 'from behind' : '', angleTag ?? ''].filter(Boolean).join(', ')
    : (angleTag ?? 'straight on');
  const lowerDuoCameraCue = ctx.isDuo && ctx.effectiveNsfw ? ', pov, crotch focus' : '';

  const framingTagsMap: Record<OcSelfieFraming, string> = {
    portrait: `portrait, close-up, upper body, ${angleTag ?? 'three-quarter view'}`,
    upper: upperFramingTag,
    lower: [
      `1.35::lower body, close-up::, waist to thighs, head out of frame, shoulders out of frame, breasts out of frame, feet out of frame${lowerDuoCameraCue}`,
      lowerAngleSegment,
    ]
      .filter(Boolean)
      .join(', '),
    full: `1.3::full body, head to toe::, legs, feet, ${angleTag ?? 'straight on'}`,
    chibi:
      'full body chibi, straight on, clean crisp lineart, vibrant warm lighting, sharp focus, sticker style',
    sticker_pack:
      'four separate die-cut chibi stickers arranged neatly in a 2x2 layout, clean crisp lineart, vibrant anime coloring, sharp focus',
  };
  return framingTagsMap[ctx.framing];
}

export function buildSentenceBlock(
  ctx: SelfieSceneCompileContext,
  rawSpecSentence: string | undefined,
  sanitizedAction: string,
  sanitizedScene: string,
  nightScene: boolean,
): string {
  let rawSentence = (rawSpecSentence ?? '').trim();
  if (ctx.stripExplicit && EXPLICIT_TAG_FILTER_RE.test(rawSentence)) rawSentence = '';

  let sentenceBlock = '';
  if (ctx.framing === 'sticker_pack' && !rawSentence) {
    sentenceBlock = [
      `Top-left chibi sticker: waving one hand cheerfully with a bright smile (${sanitizedAction}),`,
      'Top-right chibi sticker: puffed cheeks pouting grumpy face with arms crossed,',
      'Bottom-left chibi sticker: sipping happily from a warm teacup with closed-eyes smile,',
      'Bottom-right chibi sticker: surprised blushing face covering mouth with both tiny hands,',
    ].join('\n');
  } else if (rawSentence) {
    sentenceBlock = ensureTrailingComma(rawSentence.replace(/\.$/, ''));
  } else if (ctx.selectedPose) {
    sentenceBlock = ensureTrailingComma(ctx.selectedPose.sentence.replace(/\.$/, ''));
  } else {
    const nounPhrase = ctx.subjectGender === 'boy' ? 'The boy' : 'The girl';
    sentenceBlock = `${nounPhrase} poses naturally (${sanitizedAction}) in ${sanitizedScene},`;
  }

  const useStyle08Prose =
    ctx.style === 'anime' && ctx.framing !== 'chibi' && ctx.framing !== 'sticker_pack';
  if (!useStyle08Prose) return sentenceBlock;

  const bodySentence = lowercaseSentenceLead(sentenceBlock);
  const hasLightOakRoom =
    ctx.isStyle08Engine &&
    !ctx.isLowerCloseUp &&
    !nightScene &&
    /\b(?:bedroom|headboard|bedsheets)\b/i.test(sanitizedScene) &&
    !/\blight oak headboard\b/i.test(bodySentence);
  const roomAnchorPrefix = hasLightOakRoom
    ? 'with a light oak headboard behind her and a sunlit wooden window on the right, '
    : '';
  const lineA = `${STYLE08_PROSE_LEAD}, ${roomAnchorPrefix}${bodySentence},`;
  const hairLineTone = inferStyle08HairLineTone(ctx.effectiveAppearance);
  const hairHighlightPhrase =
    hairLineTone === 'ink-black'
      ? 'subtle neutral dark highlights'
      : 'crisp white highlight streaks';
  const lightLead = nightScene
    ? 'Soft atmospheric side light casts faint lavender-pink shadows'
    : 'Clear morning sunlight from the right side window casts faint lavender-pink shadows';
  const lineB = ctx.isStyle08Engine
    ? ctx.isLowerCloseUp
      ? `${lightLead} across her very pale rosy-white skin and a subtle dewy water-light sheen along her hips and wet thighs,`
      : `${lightLead} across her very pale rosy-white skin, many fine hair strands drawn with thin ${hairLineTone} lines and ${hairHighlightPhrase}, and a subtle dewy water-light sheen along her flushed cheeks, bare breasts, slender waist, and glistening thighs,`
    : ctx.isLowerCloseUp
      ? `${lightLead} across her very pale rosy-white skin with clean translucent cel shading,`
      : `${lightLead} across her very pale rosy-white skin, with many fine hair strands drawn with thin ${hairLineTone} lines and ${hairHighlightPhrase},`;
  return `${lineA}\n${lineB}`;
}

export function resolveAutoStyleForSelfie(
  ctx: SelfieSceneCompileContext,
  sanitizedScene: string,
  combinedActionCue: string,
): { autoStyleSpec?: SelfieAutoStyleSpec; nightScene: boolean } {
  const sceneTraits = detectNaiSceneTraits(sanitizedScene.toLowerCase());
  const actionTraits = detectNaiSceneTraits(combinedActionCue.toLowerCase());
  const useVerifiedArtistEngine =
    ctx.style === 'anime' && ctx.framing !== 'chibi' && ctx.framing !== 'sticker_pack';
  if (!useVerifiedArtistEngine) {
    return { nightScene: sceneTraits.isExplicitNight };
  }

  const hasHardcoreExplicit = Boolean(
    ctx.effectiveNsfw && (ctx.hasExplicitBottomlessCue || actionTraits.isHardcoreExplicit),
  );
  const autoStyleSpec = resolveSelfieAutoStyleSpec({
    nsfw: ctx.effectiveNsfw,
    isDuo: ctx.isDuo,
    hasHardcoreExplicit,
    brightDaylightScene: sceneTraits.isBrightDaylight,
    nightScene: sceneTraits.isExplicitNight,
    omitFaceExpressionUc: ctx.isLowerCloseUp,
  });
  return { autoStyleSpec, nightScene: sceneTraits.isExplicitNight };
}

export function buildTrailingNegativeGuards(
  ctx: SelfieSceneCompileContext,
  combinedActionCue: string,
  sanitizedAnimal: string,
  autoStyleSpec?: SelfieAutoStyleSpec,
): string {
  const styleRule = SELFIE_STYLE_CONFIG[ctx.style];
  const negBlocks: string[] = styleRule.negative20Guard ? [styleRule.negative20Guard] : [];
  const neg15Terms: string[] = [];
  const neg12Terms: string[] = [];

  const appendGuard = (weight: string, terms: string): void => {
    if (weight === '-1.5') neg15Terms.push(terms);
    else if (weight === '-1.2') neg12Terms.push(terms);
    else negBlocks.push(`${weight}::${terms}::`);
  };

  const activeGuard = ctx.effectiveNsfw || ctx.usingCustomOutfit ? '' : ctx.selectedPresetOutfit.silhouetteGuard;
  if (activeGuard) {
    for (const block of extractGuardInnerTerms(activeGuard)) {
      const filtered = filterConflictingGarmentGuardTerms(block.terms, ctx.effectiveGarmentMods);
      if (filtered) appendGuard(block.weight, filtered);
    }
  }
  if (ctx.selectedPose?.guard && !ctx.sanitizedExplicitAction) {
    for (const block of extractGuardInnerTerms(ctx.selectedPose.guard)) {
      appendGuard(block.weight, block.terms);
    }
  }

  if (ctx.framing === 'sticker_pack') neg15Terms.push('comic panels, speech bubble');
  if (ctx.framing === 'full') {
    neg15Terms.push('cropped legs, cropped feet, out of frame');
  } else if (ctx.framing === 'lower') {
    neg15Terms.push(
      'full body, wide shot, head, face, hair ornament, portrait, chest, cleavage, feet, shoes',
    );
    const lowerShowsHands =
      /\b(?:spreading\s+own|parting\s+labia|lifting\s+skirt|pulling\s+(?:lace\s+)?panties|gripping|resting\s+on\s+her)\b/i.test(
        combinedActionCue,
      ) ||
      (!/\bhands\s+out\s+of\s+frame\b/i.test(combinedActionCue) &&
        /\b(?:hand|hands|fingers?)\b/i.test(combinedActionCue));
    if (!lowerShowsHands) neg15Terms.push('hands, fingers, arms');
  }
  if (sanitizedAnimal) {
    const species = extractAnimalSpeciesWord(sanitizedAnimal);
    if (species) neg15Terms.push(`${species} ears on ${ctx.subjectGender}`);
    neg15Terms.push(`animal ears on ${ctx.subjectGender}`, `tail on ${ctx.subjectGender}`);
  }

  const intentionalCrotchHandPlay =
    /\b(?:spreading\s+own\s+pussy|spreading\s+pussy|parting\s+labia|fingering|masturbat\w*|rubbing\s+clitoris|panties\s+aside|pulling\s+(?:white\s+)?lace\s+panties)\b/i.test(
      combinedActionCue,
    );
  if (ctx.effectiveNsfw && !ctx.usingCustomOutfit) {
    let undressNeg = ctx.usingOutfitNsfwCostume
      ? ctx.shotPantyMode === 'panties' || ctx.shotPantyMode === 'aside'
        ? NSFW_OUTFIT_EXPOSURE_NEG15_TERMS.replace(
            /,\s*(?:panties\s+covering\s+pussy|underwear\s+covering\s+crotch)\b/gi,
            '',
          )
        : NSFW_OUTFIT_EXPOSURE_NEG15_TERMS
      : ctx.shotPantyMode === 'panties'
        ? NSFW_UNDRESS_NEG15_TERMS.replace(/,\s*(?:skirt|panties|shorts|underwear)\b/gi, '')
        : ctx.shotPantyMode === 'aside'
          ? NSFW_UNDRESS_NEG15_TERMS.replace(/,\s*(?:panties|underwear)\b/gi, '')
          : NSFW_UNDRESS_NEG15_TERMS;
    if (intentionalCrotchHandPlay) {
      undressNeg = undressNeg.replace(/,\s*(?:covering\s+crotch|hands\s+covering\s+crotch)\b/gi, '');
    }
    neg15Terms.push(undressNeg);
  }
  if (ctx.effectiveNsfw) {
    neg15Terms.push(ANTI_CENSOR_NEG15_TERMS);
    if (ctx.isStyle08Engine && ctx.isDuo && !ctx.isYuriDuo) {
      neg15Terms.push('dark-skinned male, male head');
    }
  }

  if (styleRule.negative12Guard) neg12Terms.push(styleRule.negative12Guard);
  if (ctx.framing !== 'portrait' && ctx.framing !== 'chibi' && ctx.framing !== 'sticker_pack') {
    if (ctx.effectiveGarmentMods.barefoot) {
      neg12Terms.push('pantyhose, stockings, tights, thighhighs, socks, shoes, boots');
    } else if (ctx.effectiveGarmentMods.stripShoes) {
      neg12Terms.push('shoes, boots, high heels');
    }
  }

  if (neg15Terms.length > 0) negBlocks.push(`-1.5::${dedupePromptTags(neg15Terms)}::`);
  if (neg12Terms.length > 0) negBlocks.push(`-1.2::${dedupePromptTags(neg12Terms)}::`);
  if (autoStyleSpec?.tailGuard) negBlocks.push(autoStyleSpec.tailGuard);

  return negBlocks.length > 0 ? `${negBlocks.join(', ')},` : '';
}

export function finalizeSelfieNegativePrompt(
  ctx: SelfieSceneCompileContext,
  autoStyleSpec?: SelfieAutoStyleSpec,
): string {
  const rawBaseUc =
    ctx.framing === 'sticker_pack'
      ? V5_STICKER_UC
      : ctx.framing === 'chibi'
        ? V5_GRAPHIC_UC
        : SELFIE_STYLE_CONFIG[ctx.style].baseUc;
  const baseUc = ctx.isDuo ? removeExtraCharactersFromUc(rawBaseUc) : rawBaseUc;
  const normalizedBaseUc = autoStyleSpec?.stripBaseUcTerms?.length
    ? stripTermsFromNegative(baseUc, new Set(autoStyleSpec.stripBaseUcTerms))
    : baseUc;
  const styleMergedUc = autoStyleSpec
    ? mergeNegativePrompts(
        [autoStyleSpec.ucPrefix, autoStyleSpec.extraUcTerms].filter(Boolean).join(', '),
        normalizedBaseUc,
      )
    : normalizedBaseUc;
  const ucWithAntiCrop =
    ctx.framing === 'full'
      ? `${styleMergedUc}, 1.5::cowboy shot, upper body, close-up, cropped legs, cropped feet::`
      : ctx.framing === 'lower'
        ? `${cleanUcForLowerCloseUp(styleMergedUc)}, 1.6::full body, wide shot, head, face, eyes, hair ornament, portrait, breasts, chest, nipples, collarbone, feet, shoes, shins::`
        : styleMergedUc;
  return ctx.effectiveNsfw ? `${ucWithAntiCrop}, ${ANTI_CENSOR_UC_TAGS}` : ucWithAntiCrop;
}
