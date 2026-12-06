import type { ImageAspectRatio } from '../../../config/defaults.js';
import type { NaiCharCaption } from '../../imageClient.js';
import { resolveSelfieAutoStyleSpec } from '../../image/naiStyleCatalog.js';
import { stripTermsFromNegative } from '../../image/prompt/naiPromptMerger.js';
import { mergeNegativePrompts } from '../../imagePromptProcessor.js';
import { BUILTIN_OC_POSES, OC_CAMERA_ANGLE_TAGS, type OcCameraAngle, type OcPosePreset } from '../../ocPoseCatalog.js';
import {
  ANTI_CENSOR_NEG15_TERMS, ANTI_CENSOR_UC_TAGS, DEFAULT_COSTUME_NSFW, DEFAULT_NSFW_BODY_ANCHORS,
  ensureTrailingComma, EXPLICIT_FULL_NUDE_REQUEST_RE, EXPLICIT_NUDITY_OUTFIT_TAG_RE,
  EXPLICIT_TAG_FILTER_RE, normalizeOcAppearance, normalizeOcCostumeTier,
  NSFW_OUTFIT_EXPOSURE_NEG15_TERMS, NSFW_UNDRESS_NEG15_TERMS, R18_POSITIVE_PREFIX,
  SPICY_POSE_HINT_RE, USER_UNDRESS_INTENT_RE, V5_GRAPHIC_UC, V5_SOLO_UC, V5_STICKER_UC,
  V5_WATERCOLOR_UC, YURI_DUO_RE,
  type AiOcProfile, type CompiledOcSelfiePrompt, type OcOutfitPreset, type OcSelfieFraming, type OcSelfieStyle, type SelfieSkillSpec,
} from './selfieTypesAndDefaults.js';
import { resolveLowerPantyMode } from './selfieBodyFocus.js';
import {
  buildLowerBodyCharacterAppearance,
  buildLowerBodyCostumeLine,
  cleanUcForLowerCloseUp,
} from './selfieLowerBodyCropper.js';
import { applyGarmentModsToCostume, composeOcAppearanceForOutfit, filterConflictingGarmentGuardTerms, findShotOutfitPreset, getOutfitOotdPool, inferGarmentModsFromText } from './selfieOutfitsAndOotd.js';
import { extractAnimalSpeciesWord, extractGuardInnerTerms, hasExplicitDuoIntent, hasExplicitUserNsfwIntent, inferGenderSubject, removeExtraCharactersFromUc, sanitizeFieldTags } from './selfieTagParser.js';
import { selectCatalogPose } from './selfiePoseSelector.js';

const STYLE08_CHAR_FACE_SKIN_ANCHORS =
  'sparkling eyes, detailed eyes, long eyelashes, fine hair strands, very pale white skin, subtle dewy sheen on collarbone and breasts, sweat, shiny wet skin,';

const STYLE08_CHAR_LOWER_SKIN_ANCHORS = 'very pale white skin, subtle dewy sheen, sweat, shiny wet skin,';

const STYLE08_EXPRESSION_WEIGHT_BLOCK =
  '1.25::half-closed eyes, heart-shaped pupils, watery eyes, tears, heavy blush, full-face blush, sweat, sweat drops on face, wet hair strands on cheeks, parted lips, panting::';

const STYLE08_MOUTH_BUSY_EXPRESSION_BLOCK =
  '1.25::half-closed eyes, heart-shaped pupils, watery eyes, tears, heavy blush, full-face blush, sweat, sweat drops on face, wet hair strands on cheeks::';

const SERVICE_NON_GENITAL_POV_RE =
  /\b(?:fellatio|sucking|cheek\s+bulge|licking\s+penis|tongue\s+on\s+penis|paizuri|handjob|footjob|facial|bukkake|oral)\b/i;

const MOUTH_BUSY_ACT_RE =
  /\b(?:fellatio|sucking|cheek\s+bulge|tongue\s+on\s+penis|licking\s+penis|tongue\s+out|biting\s+lower\s+lip)\b/i;

const R18_BUST_OR_SLENDER_CONSTRAINT_RE =
  /,?\s*\b(?:athletic\s+)?(?:slender\s+figure|medium\s+breasts|small\s+breasts|flat\s+chest)\b/gi;

function stripR18BustConstraints(raw: string): string {
  return raw
    .replace(R18_BUST_OR_SLENDER_CONSTRAINT_RE, '')
    .replace(/,\s*,+/g, ',')
    .replace(/^,\s*|\s*,\s*$/g, '');
}

function inferStyle08HairLineTone(appearance: string): string {
  const lower = appearance.toLowerCase();
  if (/\b(?:silver|white|platinum)\b/.test(lower)) return 'periwinkle-silver';
  if (/\b(?:blonde|golden|flaxen|yellow)\b/.test(lower)) return 'pale-gold';
  if (/\b(?:pink|rose)\b/.test(lower)) return 'soft-rose';
  if (/\b(?:brown|chestnut|auburn|brunette)\b/.test(lower)) return 'chestnut-brown';
  if (/\b(?:red|crimson|scarlet)\b/.test(lower)) return 'crimson-rose';
  if (/\b(?:black|dark|navy|violet|purple|blue)\b/.test(lower)) return 'cool-indigo';
  return 'silky';
}

function lowercaseSentenceLead(sentence: string): string {
  const cleaned = sentence.trim().replace(/[.,]+$/, '').trim();
  if (!cleaned) return '';
  if (/^(?:POV|NAI)\b/.test(cleaned)) return cleaned;
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

/**
 * Deterministically compile a `SelfieSkillSpec` + `AiOcProfile` into a verified
 * NovelAI V5 OC Pipeline payload (4-part Base Prompt + Character Captions + Scene UC).
 */
export function compileOcSelfiePrompt(params: {
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  poses?: readonly OcPosePreset[];
  spec: SelfieSkillSpec;
  userContent: string;
  intentText?: string;
  allowNsfw: boolean;
  allowTrustedSpecIntent?: boolean;
  forceSpoiler?: boolean;
  rotationScopeKey?: string;
}): CompiledOcSelfiePrompt {
  const {
    oc,
    activeOutfit,
    poses = BUILTIN_OC_POSES,
    spec,
    userContent,
    intentText,
    allowNsfw,
    allowTrustedSpecIntent = false,
    forceSpoiler = false,
    rotationScopeKey = 'default',
  } = params;
  const effectiveIntentText = intentText ?? userContent;
  const hasExplicitFraming = spec.framing !== undefined;
  const requestedFraming: OcSelfieFraming = spec.framing ?? 'full';

  // Dual-gate NSFW check: requires config allowNsfw + spec.nsfw + explicit user NSFW intent (or auto-RP channel intent)
  const effectiveNsfw = Boolean(
    allowNsfw &&
      spec.nsfw === true &&
      requestedFraming !== 'chibi' &&
      requestedFraming !== 'sticker_pack' &&
      (allowTrustedSpecIntent || hasExplicitUserNsfwIntent(effectiveIntentText)),
  );
  const stripExplicit = !effectiveNsfw;

  // Resolve shot outfit (per-shot override -> keyword hit -> active daily OOTD -> default outfit #0)
  const selectedPresetOutfit = findShotOutfitPreset({
    oc,
    activeOutfit,
    requestedOutfitId: spec.outfitId,
    userContent,
  });
  const rawSanitizedCustomOutfit = sanitizeFieldTags(spec.outfit, stripExplicit);
  const ignoreModestCustomOutfit = Boolean(
    effectiveNsfw &&
      rawSanitizedCustomOutfit &&
      !EXPLICIT_NUDITY_OUTFIT_TAG_RE.test(rawSanitizedCustomOutfit) &&
      USER_UNDRESS_INTENT_RE.test(effectiveIntentText),
  );
  const sanitizedCustomOutfit = ignoreModestCustomOutfit ? '' : rawSanitizedCustomOutfit;
  const usingCustomOutfit = Boolean(sanitizedCustomOutfit);
  const sanitizedExplicitAction = sanitizeFieldTags(spec.action, stripExplicit);
  const sanitizedPartnerOutfit = sanitizeFieldTags(spec.partnerOutfit, stripExplicit);
  const sanitizedPartnerAction = sanitizeFieldTags(spec.partnerAction, stripExplicit);

  // Dual-gate Duo check: requires BOTH explicit user duo request AND LLM agreeing via duo_* pose / pool:duo_* / duo:true
  const llmAgreedDuo = Boolean(
    spec.duo === true || (spec.pose && /^(?:duo_|pool:duo_)/i.test(spec.pose.trim())),
  );
  const allowDuo = Boolean(
    requestedFraming !== 'chibi' &&
      requestedFraming !== 'sticker_pack' &&
      llmAgreedDuo &&
      (allowTrustedSpecIntent || hasExplicitDuoIntent(effectiveIntentText)),
  );
  const allowSpicy = Boolean(
    effectiveNsfw ||
      getOutfitOotdPool(selectedPresetOutfit) === 'nsfw' ||
      SPICY_POSE_HINT_RE.test(effectiveIntentText),
  );

  // Resolve catalog pose when `spec.pose` is specified, `allowDuo` is active, or free-form `spec.action` is omitted
  const hasFreeformActionOnly = Boolean(
    sanitizedExplicitAction && (!spec.pose?.trim() || requestedFraming === 'lower') && !allowDuo,
  );
  const selectedPoseResult =
    requestedFraming === 'chibi' || requestedFraming === 'sticker_pack' || hasFreeformActionOnly
      ? undefined
      : selectCatalogPose({
          poses,
          framing: requestedFraming === 'lower' ? 'upper' : requestedFraming,
          hasExplicitFraming,
          requestedPose: spec.pose,
          userContent,
          effectiveNsfw,
          allowDuo,
          allowSpicy,
          scopeKey: rotationScopeKey,
        });
  const selectedPose = selectedPoseResult?.pose;
  const poseMatchKind = selectedPoseResult?.matchKind;

  const isDuo = Boolean(
    (selectedPose && (selectedPose.tier === 'duo_hug' || selectedPose.tier === 'duo_nsfw')) ||
      (requestedFraming === 'lower' && allowDuo),
  );

  const shouldUpgradeToFullFraming = Boolean(
    requestedFraming !== 'chibi' &&
      requestedFraming !== 'sticker_pack' &&
      requestedFraming !== 'lower' &&
      selectedPose?.framing === 'full' &&
      (!hasExplicitFraming || poseMatchKind === 'id' || poseMatchKind === 'keyword'),
  );
  const framing: OcSelfieFraming = shouldUpgradeToFullFraming ? 'full' : requestedFraming;
  const style: OcSelfieStyle =
    framing === 'chibi' || framing === 'sticker_pack' ? 'anime' : (spec.style ?? 'anime');

  const explicitRemoveHeadwear =
    /(?:摘(?:下|掉)?.*帽|脱(?:下|掉)?帽|不(?:要|戴).*帽|别戴.*帽|\b(?:no\s+hat|without\s+hat|hat\s+removed)\b)/i.test(
      effectiveIntentText,
    );
  const explicitKeepHeadwear =
    !explicitRemoveHeadwear &&
    /(?:草帽|贝雷帽|戴(?:着)?帽|帽子|\b(?:straw\s+hat|sun\s+hat|hat|beret|cap|bonnet|beanie|fedora|sunhat)\b)/i.test(
      effectiveIntentText,
    );
  const shouldStripHeadwear = explicitRemoveHeadwear || (effectiveNsfw && !explicitKeepHeadwear);

  const isStyle08Engine = Boolean(
    effectiveNsfw && style === 'anime' && framing !== 'chibi' && framing !== 'sticker_pack',
  );
  const baseEffectiveAppearance = composeOcAppearanceForOutfit(
    oc,
    usingCustomOutfit ? undefined : selectedPresetOutfit,
    { stripHeadwear: shouldStripHeadwear },
  );
  const nsfwBodyAnchors =
    selectedPresetOutfit.bodyAnchors || oc.bodyAnchors || DEFAULT_NSFW_BODY_ANCHORS;
  const effectiveAppearance = effectiveNsfw
    ? isStyle08Engine
      ? normalizeOcAppearance(
          `${stripR18BustConstraints(baseEffectiveAppearance)}, ${stripR18BustConstraints(nsfwBodyAnchors)}, ${STYLE08_CHAR_FACE_SKIN_ANCHORS}`,
        )
      : normalizeOcAppearance(`${baseEffectiveAppearance} ${nsfwBodyAnchors}`)
    : baseEffectiveAppearance;
  const subjectGender = inferGenderSubject(effectiveAppearance);
  const countTag =
    subjectGender === 'boy' ? '1boy' : subjectGender === 'character' ? '1other' : '1girl';

  // Resolve default aspect ratio matched to framing when omitted (2:3 vertical maximizes subject height on cowboy & full shots)
  const defaultAspectByFraming: Record<OcSelfieFraming, ImageAspectRatio> = {
    portrait: '1:1',
    upper: '2:3',
    lower: '2:3',
    full: '2:3',
    chibi: '1:1',
    sticker_pack: '1:1',
  };
  const aspectRatio: ImageAspectRatio =
    framing === 'sticker_pack'
      ? '1:1'
      : shouldUpgradeToFullFraming && requestedFraming === 'portrait' && spec.aspect === '1:1'
        ? '2:3'
        : (spec.aspect ?? defaultAspectByFraming[framing]);

  // Select framing-matched Costume Tier:
  // Tier 1 (SFW): selectedPresetOutfit.costumePortrait / Upper / Full
  // Tier 2 (NSFW erotic outfit): selectedPresetOutfit.costumeNsfw when present and NOT an explicit full-naked request
  // Tier 3 (NSFW full-naked strip): oc.costumeNsfw || DEFAULT_COSTUME_NSFW
  const explicitFullNudeRequested = EXPLICIT_FULL_NUDE_REQUEST_RE.test(effectiveIntentText);
  const normalizedOutfitCostumeNsfw = selectedPresetOutfit.costumeNsfw?.trim()
    ? normalizeOcCostumeTier(selectedPresetOutfit.costumeNsfw)
    : '';
  const usingOutfitNsfwCostume = Boolean(
    effectiveNsfw && !usingCustomOutfit && !explicitFullNudeRequested && normalizedOutfitCostumeNsfw,
  );
  const nsfwPresetCostume = effectiveNsfw
    ? usingOutfitNsfwCostume
      ? normalizedOutfitCostumeNsfw
      : normalizeOcCostumeTier(oc.costumeNsfw || '') || DEFAULT_COSTUME_NSFW
    : '';
  const baseCostumeLine = usingCustomOutfit
    ? ensureTrailingComma(sanitizedCustomOutfit)
    : effectiveNsfw
      ? nsfwPresetCostume
      : framing === 'portrait'
        ? selectedPresetOutfit.costumePortrait
        : framing === 'full' || framing === 'chibi'
          ? selectedPresetOutfit.costumeFull
          : selectedPresetOutfit.costumeUpper;
  const rawGarmentMods =
    spec.legwear || spec.footwear || spec.barefoot || spec.stripShoes
      ? {
          ...(spec.legwear ? { legwear: sanitizeFieldTags(spec.legwear, true) } : {}),
          ...(spec.footwear ? { footwear: sanitizeFieldTags(spec.footwear, true) } : {}),
          ...(spec.barefoot ? { barefoot: true } : {}),
          ...(spec.stripShoes ? { stripShoes: true } : {}),
        }
      : inferGarmentModsFromText(userContent);
  const isLowerCloseUp = framing === 'lower';
  const shotPantyMode =
    isLowerCloseUp || framing === 'full'
      ? resolveLowerPantyMode(effectiveIntentText, effectiveNsfw)
      : 'none';
  const effectiveGarmentMods =
    effectiveNsfw &&
    shotPantyMode !== 'panties' &&
    rawGarmentMods.legwear &&
    /\b(?:pantyhose|tights)\b/i.test(rawGarmentMods.legwear) &&
    !/\b(?:torn|ripped|crotchless|open\s+crotch)\b/i.test(rawGarmentMods.legwear)
      ? { ...rawGarmentMods, legwear: `open crotch, torn ${rawGarmentMods.legwear}` }
      : rawGarmentMods;
  const selectedCostumeLine = applyGarmentModsToCostume(baseCostumeLine, effectiveGarmentMods);
  const sfwUpperCostumeForLower = isLowerCloseUp
    ? applyGarmentModsToCostume(selectedPresetOutfit.costumeUpper, effectiveGarmentMods)
    : '';
  const hasExplicitToplessCue =
    effectiveNsfw && !isLowerCloseUp && /\b(?:topless|bare\s+breasts?)\b/i.test(selectedCostumeLine);
  const hasExplicitBottomlessCue =
    effectiveNsfw &&
    shotPantyMode !== 'panties' &&
    (framing === 'full' || framing === 'upper' || isLowerCloseUp) &&
    /\b(?:bottomless|pussy|completely\s+nude|no\s+panties)\b/i.test(selectedCostumeLine);

  const rawLowerAppearance = isLowerCloseUp
    ? buildLowerBodyCharacterAppearance(effectiveAppearance, effectiveNsfw)
    : effectiveAppearance;
  const effectiveCharAppearance =
    isLowerCloseUp && isStyle08Engine
      ? normalizeOcAppearance(`${rawLowerAppearance} ${STYLE08_CHAR_LOWER_SKIN_ANCHORS}`)
      : rawLowerAppearance;
  const fullWithPantiesAsideCostume =
    !isLowerCloseUp && shotPantyMode === 'aside'
      ? ensureTrailingComma(
          `${selectedCostumeLine.replace(/,?\s*\bno\s+panties\b/gi, '').replace(/,+\s*$/, '')}, white lace panties pulled aside, panties aside`,
        )
      : selectedCostumeLine;
  const effectiveCharCostume = isLowerCloseUp
    ? buildLowerBodyCostumeLine(selectedCostumeLine, effectiveNsfw, {
        pantyMode: shotPantyMode,
        sfwFallbackCostumeLine: sfwUpperCostumeForLower,
      })
    : fullWithPantiesAsideCostume;
  const primaryCharCaption = `${effectiveCharAppearance}\n${effectiveCharCostume}`.trim();
  const charCaptions: NaiCharCaption[] = [{ char_caption: primaryCharCaption }];

  const isYuriDuo = isDuo && YURI_DUO_RE.test(effectiveIntentText);
  if (isDuo) {
    if (isLowerCloseUp) {
      if (isYuriDuo) {
        charCaptions.push({
          char_caption:
            'girl, head out of frame, shoulders out of frame, slender waist and thighs,\nbare hips and thighs,',
        });
      } else {
        charCaptions.push({
          char_caption:
            'boy, faceless male, head out of frame, shoulders out of frame, muscular lower abdomen and hips,\nnude lower body, penis,',
        });
      }
    } else if (isYuriDuo) {
      const partnerGirlCostume = sanitizedPartnerOutfit
        ? ensureTrailingComma(sanitizedPartnerOutfit)
        : effectiveNsfw
          ? 'loosely draped white silk camisole slipping off shoulder,'
          : 'simple cream knit cardigan, dark skirt,';
      charCaptions.push({
        char_caption: `girl, shoulder-length soft brown hair, gentle demeanor, face partially out of frame,\n${partnerGirlCostume}`,
      });
    } else {
      const partnerBoyCostume = sanitizedPartnerOutfit
        ? ensureTrailingComma(sanitizedPartnerOutfit)
        : effectiveNsfw
          ? selectedPose?.tier === 'duo_nsfw'
            ? 'unbuttoned open dark shirt, muscular shoulders, nude lower body, penis,'
            : 'unbuttoned open dark shirt, muscular shoulders,'
          : 'casual dark button-up shirt with rolled sleeves, dark trousers,';
      charCaptions.push({
        char_caption: `boy, faceless male, hair shadowing eyes, face out of frame, tall build,\n${partnerBoyCostume}`,
      });
    }
  }

  // Animal presence rule (omit `solo` and add anti-chimera ear/tail negative guard)
  const sanitizedAnimal =
    framing === 'sticker_pack' || isDuo ? '' : sanitizeFieldTags(spec.animal, true);
  const hasAnimal = Boolean(sanitizedAnimal);

  const STYLE08_DEFAULT_R18_BEDROOM_SCENE =
    'light oak headboard, white pillows, deep slate-blue bedsheets, sunlit wooden window at right, bright sunlit morning bedroom, clear blue sky outside side window, crisp morning side sunlight, soft airy daylight';
  const fallbackThemeHint = effectiveNsfw
    ? STYLE08_DEFAULT_R18_BEDROOM_SCENE
    : selectedPresetOutfit.themeHint || oc.defaultThemeHint;
  const rawSanitizedScene = sanitizeFieldTags(spec.scene, stripExplicit) || fallbackThemeHint;
  // Strip distant upper-wall furniture (`headboard`, `pillows`) on `lower` close-ups so NAI V5
  // extends the waist cleanly to the top border of the frame instead of truncating the torso mid-canvas!
  const sanitizedScene = isLowerCloseUp
    ? rawSanitizedScene
        .replace(/\b(?:dark\s+walnut|light\s+oak)\s+headboard,?\s*/gi, '')
        .replace(/\bheadboard,?\s*/gi, '')
        .replace(
          /\b(?:dark\s+velvet\s+cushions|plush\s+(?:white\s+)?pillows|soft\s+satin\s+pillows|white\s+pillows),?\s*/gi,
          effectiveNsfw ? 'rumpled deep slate-blue bedsheets, ' : 'soft rumpled silk sheets, ',
        )
        .replace(/,\s*,+/g, ',')
        .replace(/^,\s*|\s*,\s*$/g, '') ||
      (effectiveNsfw
        ? 'bright sunlit morning bedroom, rumpled deep slate-blue bedsheets, crisp morning side sunlight, soft airy daylight'
        : 'cozy bedroom interior, soft rumpled silk sheets, warm morning side window light')
    : rawSanitizedScene;
  const sanitizedAction =
    sanitizedExplicitAction ||
    selectedPose?.actionTags ||
    'gentle smile, blush, looking at viewer';

  // Part 1: Count + Animal/Solo + Scene/Setting
  const headTags: string[] = [];
  if (effectiveNsfw) {
    headTags.push(R18_POSITIVE_PREFIX);
  }
  if (framing === 'sticker_pack') {
    headTags.push(
      `${countTag}, chibi, chibi only, multiple views, sticker, white outline, warm ivory background`,
    );
  } else if (framing === 'chibi') {
    headTags.push(
      hasAnimal ? `${countTag}, ${sanitizedAnimal}, chibi` : `${countTag}, solo, chibi`,
    );
    headTags.push(sanitizedScene);
  } else if (isDuo) {
    headTags.push(isYuriDuo ? '2girls, yuri' : '1girl, 1boy, heterosexual');
    headTags.push(sanitizedScene);
  } else {
    headTags.push(hasAnimal ? `${countTag}, ${sanitizedAnimal}` : `${countTag}, solo`);
    headTags.push(sanitizedScene);
  }
  const line1 = `${headTags.filter(Boolean).join(', ')},`;

  // Part 2: Pose/Action + Framing + Camera Angle + Style/Medium + Focus
  const combinedActionCue = `${sanitizedAction} ${sanitizedPartnerAction}`;
  const hasFromBehindInAction = /\bfrom\s+behind\b/i.test(combinedActionCue);
  const effectiveAngle: OcCameraAngle | undefined =
    isLowerCloseUp && isDuo && sanitizedExplicitAction
      ? spec.angle
      : hasFromBehindInAction && !spec.angle
        ? undefined
        : (spec.angle ?? selectedPose?.defaultAngle);
  const angleTag = effectiveAngle ? OC_CAMERA_ANGLE_TAGS[effectiveAngle] : undefined;

  const upperFramingTag = isStyle08Engine
    ? `close-up, upper body, thighs, pov, ${angleTag ?? 'three-quarter view'}`
    : effectiveNsfw
      ? `cowboy shot, thighs, ${angleTag ?? 'three-quarter view'}`
      : `cowboy shot, upper body, ${angleTag ?? 'three-quarter view'}`;
  const lowerAngleSegment = hasFromBehindInAction
    ? [isDuo ? 'from behind' : '', angleTag ?? ''].filter(Boolean).join(', ')
    : (angleTag ?? 'straight on');
  const lowerDuoCameraCue = isDuo && effectiveNsfw ? ', pov, crotch focus' : '';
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

  const styleTagsMap: Record<OcSelfieStyle, string> = {
    anime: isStyle08Engine
      ? isLowerCloseUp
        ? 'very pale rosy-white skin, subtle dewy sheen, sweat, shiny wet skin, crisp morning side sunlight, soft airy daylight, detailed, sharp focus'
        : 'sparkling eyes, detailed eyes, long eyelashes, fine hair strands, very pale rosy-white skin, subtle dewy sheen, sweat, shiny wet skin, crisp morning side sunlight, soft airy daylight, detailed, sharp focus'
      : isLowerCloseUp
        ? 'warm directional lighting, soft golden rim lighting, luminous dewy skin luster, sharp focus'
        : 'warm directional lighting, soft golden rim lighting, detailed eyes, luminous skin luster, sharp focus',
    watercolor:
      'soft diffused daylight, watercolor (medium), traditional media, delicate ink outlines, soft watercolor wash, visible cold-press paper texture, bleeding pigment edges',
    graphic:
      'flat color, bold graphic illustration, clean crisp lineart, cel shading, art nouveau ornamental frame, sharp focus',
    impasto:
      'anime style, painterly, rich visible brushstrokes, thick impasto highlights, dramatic warm golden rim lighting, warm chiaroscuro, no lineart, sharp focus',
    nihonga:
      'nihonga, traditional Japanese mineral pigment painting, sumi ink fine linework, matte granular washi paper texture, metallic gold leaf accents, gold leaf folding byobu screen, flat atmospheric perspective',
  };

  // Per NAI V5 multi-character SOP: in 2-person shots, individual pose/expression tags go in Character N: lines!
  const isNonGenitalServiceAct = SERVICE_NON_GENITAL_POV_RE.test(sanitizedAction);
  const nudityActionPrefix = isLowerCloseUp
    ? hasExplicitBottomlessCue && !/\bpussy\b/i.test(sanitizedAction)
      ? /\b(?:from\s+behind|top-down\s+bottom-up|bent\s+over|ass\s+focus)\b/i.test(sanitizedAction)
        ? 'bottomless, bare ass, pussy from behind, pink pussy, hairless, uncensored'
        : 'bottomless, bare hips, spread thighs, 1.3::open pussy, pink pussy::, hairless, uncensored'
      : ''
    : hasExplicitToplessCue
      ? hasExplicitBottomlessCue && !isNonGenitalServiceAct && !/\bpussy\b/i.test(sanitizedAction)
        ? /\b(?:from\s+behind|top-down\s+bottom-up|bent\s+over|on\s+all\s+fours)\b/i.test(
            sanitizedAction,
          )
          ? 'topless, bare breasts, nipples, bottomless, bare ass, pussy from behind, hairless, uncensored'
          : isDuo
            ? 'topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, uncensored'
            : 'topless, bare breasts, nipples, bottomless, spread legs, 1.2::open pussy, pink pussy::, hairless, uncensored'
        : 'topless, bare breasts, nipples'
      : '';
  const soloBaseAction = nudityActionPrefix
    ? `${nudityActionPrefix}, ${sanitizedAction}`
    : sanitizedAction;
  const pickStyle08ExprBlock = (actionText: string): string =>
    MOUTH_BUSY_ACT_RE.test(actionText)
      ? STYLE08_MOUTH_BUSY_EXPRESSION_BLOCK
      : STYLE08_EXPRESSION_WEIGHT_BLOCK;
  const soloEffectiveAction =
    isStyle08Engine && !isLowerCloseUp && !isDuo && !/\bheart-shaped pupils\b/i.test(soloBaseAction)
      ? `${soloBaseAction}, ${pickStyle08ExprBlock(soloBaseAction)}`
      : soloBaseAction;
  const line2 =
    framing === 'sticker_pack'
      ? `${framingTagsMap.sticker_pack},`
      : framing === 'chibi'
        ? `${sanitizedAction}, ${framingTagsMap.chibi},`
        : isDuo
          ? `${framingTagsMap[framing]}, ${styleTagsMap[style]},`
          : `${soloEffectiveAction}, ${framingTagsMap[framing]}, ${styleTagsMap[style]},`;

  // Part 3: Natural-language binding sentence(s)
  let rawSentence = (spec.sentence ?? '').trim();
  if (stripExplicit && EXPLICIT_TAG_FILTER_RE.test(rawSentence)) {
    rawSentence = '';
  }
  let sentenceBlock = '';
  if (framing === 'sticker_pack' && !rawSentence) {
    sentenceBlock = [
      `Top-left chibi sticker: waving one hand cheerfully with a bright smile (${sanitizedAction}),`,
      'Top-right chibi sticker: puffed cheeks pouting grumpy face with arms crossed,',
      'Bottom-left chibi sticker: sipping happily from a warm teacup with closed-eyes smile,',
      'Bottom-right chibi sticker: surprised blushing face covering mouth with both tiny hands,',
    ].join('\n');
  } else if (rawSentence) {
    sentenceBlock = ensureTrailingComma(rawSentence.replace(/\.$/, ''));
  } else if (selectedPose) {
    sentenceBlock = ensureTrailingComma(selectedPose.sentence.replace(/\.$/, ''));
  } else {
    const nounPhrase = subjectGender === 'boy' ? 'The boy' : 'The girl';
    sentenceBlock = `${nounPhrase} poses naturally (${sanitizedAction}) in ${sanitizedScene},`;
  }

  const nightScene =
    /\b(?:night|nighttime|midnight|moonlight|starry\s+sky|evening\s+sky|city\s+lights|twilight)\b/i.test(
      sanitizedScene,
    );
  if (isStyle08Engine) {
    const bodySentence = lowercaseSentenceLead(sentenceBlock);
    const hasLightOakRoom =
      !isLowerCloseUp &&
      !nightScene &&
      /\b(?:bedroom|headboard|bedsheets)\b/i.test(sanitizedScene) &&
      !/\blight oak headboard\b/i.test(bodySentence);
    const roomAnchorPrefix = hasLightOakRoom
      ? 'with a light oak headboard behind her and a sunlit wooden window on the right, '
      : '';
    const lineA = `A bright airy anime illustration with delicate colored lineart and soft translucent cel shading, ${roomAnchorPrefix}${bodySentence},`;
    const hairLineTone = inferStyle08HairLineTone(effectiveAppearance);
    const lightLead = nightScene
      ? 'Soft atmospheric side light casts faint lavender-pink shadows'
      : 'Clear morning sunlight from the right side window casts faint lavender-pink shadows';
    const lineB = isLowerCloseUp
      ? `${lightLead} across her very pale rosy-white skin and a subtle dewy water-light sheen along her hips and wet thighs,`
      : `${lightLead} across her very pale rosy-white skin, many fine hair strands drawn with thin ${hairLineTone} lines and white highlight streaks, and a subtle dewy water-light sheen along her flushed cheeks, bare breasts, slender waist, and glistening thighs,`;
    sentenceBlock = `${lineA}\n${lineB}`;
  }

  // Part 4: Trailing negative weight guards (silhouette + pose + framing + style + animal + anti-censor)
  const negBlocks: string[] = [];
  if (style === 'impasto') {
    negBlocks.push(
      '-2.0::realistic, photorealistic, western oil portrait, nosebleed, realistic nose, 3d, doll::',
    );
  }

  const neg15Terms: string[] = [];
  const neg12Terms: string[] = [];

  // In NSFW mode or custom outfit mode, omit daywear silhouetteGuard (which may forbid bare shoulders/legs)
  const activeGuard = effectiveNsfw || usingCustomOutfit ? '' : selectedPresetOutfit.silhouetteGuard;
  if (activeGuard) {
    for (const block of extractGuardInnerTerms(activeGuard)) {
      const filteredTerms = filterConflictingGarmentGuardTerms(block.terms, effectiveGarmentMods);
      if (!filteredTerms) continue;
      if (block.weight === '-1.5') {
        neg15Terms.push(filteredTerms);
      } else if (block.weight === '-1.2') {
        neg12Terms.push(filteredTerms);
      } else {
        negBlocks.push(`${block.weight}::${filteredTerms}::`);
      }
    }
  }

  if (selectedPose?.guard && !sanitizedExplicitAction) {
    for (const block of extractGuardInnerTerms(selectedPose.guard)) {
      if (block.weight === '-1.5') {
        neg15Terms.push(block.terms);
      } else if (block.weight === '-1.2') {
        neg12Terms.push(block.terms);
      } else {
        negBlocks.push(`${block.weight}::${block.terms}::`);
      }
    }
  }

  if (framing === 'sticker_pack') {
    neg15Terms.push('comic panels, speech bubble');
  }
  if (framing === 'full') {
    neg15Terms.push('cropped legs, cropped feet, out of frame');
  } else if (framing === 'lower') {
    neg15Terms.push('full body, wide shot, head, face, hair ornament, portrait, chest, cleavage, feet, shoes');
    const lowerIntentionallyShowsHands =
      /\b(?:spreading\s+own|parting\s+labia|lifting\s+skirt|pulling\s+(?:lace\s+)?panties|gripping|resting\s+on\s+her)\b/i.test(
        combinedActionCue,
      ) ||
      (!/\bhands\s+out\s+of\s+frame\b/i.test(combinedActionCue) &&
        /\b(?:hand|hands|fingers?)\b/i.test(combinedActionCue));
    if (!lowerIntentionallyShowsHands) {
      neg15Terms.push('hands, fingers, arms');
    }
  }
  if (hasAnimal) {
    const species = extractAnimalSpeciesWord(sanitizedAnimal);
    if (species) {
      neg15Terms.push(`${species} ears on ${subjectGender}`);
    }
    neg15Terms.push(`animal ears on ${subjectGender}`, `tail on ${subjectGender}`);
  }
  const intentionalCrotchHandPlay =
    /\b(?:spreading\s+own\s+pussy|spreading\s+pussy|parting\s+labia|fingering|masturbat\w*|rubbing\s+clitoris|panties\s+aside|pulling\s+(?:white\s+)?lace\s+panties)\b/i.test(
      combinedActionCue,
    );
  if (effectiveNsfw && !usingCustomOutfit) {
    let undressNegTerms: string;
    if (usingOutfitNsfwCostume) {
      undressNegTerms =
        shotPantyMode === 'panties' || shotPantyMode === 'aside'
          ? NSFW_OUTFIT_EXPOSURE_NEG15_TERMS.replace(
              /,\s*(?:panties\s+covering\s+pussy|underwear\s+covering\s+crotch)\b/gi,
              '',
            )
          : NSFW_OUTFIT_EXPOSURE_NEG15_TERMS;
    } else {
      undressNegTerms =
        shotPantyMode === 'panties'
          ? NSFW_UNDRESS_NEG15_TERMS.replace(
              /,\s*(?:skirt|panties|shorts|underwear)\b/gi,
              '',
            )
          : shotPantyMode === 'aside'
            ? NSFW_UNDRESS_NEG15_TERMS.replace(/,\s*(?:panties|underwear)\b/gi, '')
            : NSFW_UNDRESS_NEG15_TERMS;
    }
    if (intentionalCrotchHandPlay) {
      undressNegTerms = undressNegTerms.replace(
        /,\s*(?:covering\s+crotch|hands\s+covering\s+crotch)\b/gi,
        '',
      );
    }
    neg15Terms.push(undressNegTerms);
  }
  if (effectiveNsfw) {
    neg15Terms.push(ANTI_CENSOR_NEG15_TERMS);
    if (isStyle08Engine && isDuo && !isYuriDuo) {
      neg15Terms.push('dark-skinned male, male head');
    }
  }

  if (style === 'watercolor') {
    neg12Terms.push('glossy digital shading, 3d render');
  } else if (style === 'graphic') {
    neg12Terms.push('soft airbrush gradient');
  } else if (style === 'impasto') {
    neg12Terms.push('flat cel shading');
  } else if (style === 'nihonga') {
    neg12Terms.push('glossy 3d shading, modern background');
  }
  if (framing !== 'portrait' && framing !== 'chibi' && framing !== 'sticker_pack') {
    if (effectiveGarmentMods.barefoot) {
      neg12Terms.push('pantyhose, stockings, tights, thighhighs, socks, shoes, boots');
    } else if (effectiveGarmentMods.stripShoes) {
      neg12Terms.push('shoes, boots, high heels');
    }
  }

  const useVerifiedArtistEngine =
    style === 'anime' && framing !== 'chibi' && framing !== 'sticker_pack';
  const brightDaylightScene =
    /\b(?:sunlit|sunny|beach|ocean|seaside|daylight|corridor|terrace|conservatory)\b/i.test(
      sanitizedScene,
    );
  const hasHardcoreExplicit = Boolean(
    effectiveNsfw &&
      (hasExplicitBottomlessCue ||
        /\b(?:pussy|spread\s+pussy|vaginal|penis|penetration|sex|cowgirl|doggystyle|missionary|mating\s+press|cum|fellatio|oral|paizuri|handjob|footjob|masturbat\w*|fingering|cunnilingus)\b/i.test(
          `${sanitizedAction} ${sanitizedPartnerAction}`,
        )),
  );
  const autoStyleSpec = useVerifiedArtistEngine
    ? resolveSelfieAutoStyleSpec({
        nsfw: effectiveNsfw,
        isDuo,
        hasHardcoreExplicit,
        brightDaylightScene,
        nightScene,
        omitFaceExpressionUc: isLowerCloseUp,
        ocProfileId: oc.id,
      })
    : undefined;

  const dedupeNegChunkTerms = (chunks: readonly string[]): string => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const chunk of chunks) {
      for (const raw of chunk.split(',')) {
        const term = raw.trim();
        if (!term) continue;
        const key = term.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(term);
      }
    }
    return out.join(', ');
  };

  if (neg15Terms.length > 0) {
    negBlocks.push(`-1.5::${dedupeNegChunkTerms(neg15Terms)}::`);
  }
  if (neg12Terms.length > 0) {
    negBlocks.push(`-1.2::${dedupeNegChunkTerms(neg12Terms)}::`);
  }
  if (autoStyleSpec?.tailGuard) {
    negBlocks.push(autoStyleSpec.tailGuard);
  }

  const trailingGuardLine = negBlocks.length > 0 ? `${negBlocks.join(', ')},` : '';

  const effectiveLine1 = autoStyleSpec?.lineHeadTags ? `${autoStyleSpec.lineHeadTags}, ${line1}` : line1;
  const promptLines =
    autoStyleSpec?.artistFirst && autoStyleSpec.artistString
      ? [`${autoStyleSpec.artistString},`, effectiveLine1, line2, '', sentenceBlock]
      : [effectiveLine1, line2, '', sentenceBlock];
  if (trailingGuardLine) {
    promptLines.push(trailingGuardLine);
  }

  if (isDuo && (selectedPose || isLowerCloseUp)) {
    const primaryPrefix =
      subjectGender === 'boy' ? 'boy' : subjectGender === 'character' ? 'other' : 'girl';
    const rawPrimaryActions =
      sanitizedExplicitAction || selectedPose?.actionTags || 'crotch focus, spread thighs';
    const basePrimaryActions = nudityActionPrefix
      ? `${nudityActionPrefix}, ${rawPrimaryActions}`
      : rawPrimaryActions;
    const primaryActions =
      isStyle08Engine && !isLowerCloseUp && !/\bheart-shaped pupils\b/i.test(basePrimaryActions)
        ? `${basePrimaryActions}, ${pickStyle08ExprBlock(basePrimaryActions)}`
        : basePrimaryActions;
    const partnerPrefix = isYuriDuo ? 'girl' : 'boy, faceless male';
    const partnerActions =
      sanitizedPartnerAction || selectedPose?.partnerActionTags || 'holding girl gently, mutual#hug';
    promptLines.push(
      '',
      `Character 1: ${primaryPrefix}, ${ensureTrailingComma(primaryActions)}`,
      `Character 2: ${partnerPrefix}, ${ensureTrailingComma(partnerActions)}`,
    );
  }

  if (autoStyleSpec?.artistString && !autoStyleSpec.artistFirst) {
    promptLines.push('', autoStyleSpec.artistString);
  }

  const finalPrompt = promptLines.join('\n');

  // Select Undesired Content (UC) preset (remove `extra characters` when rendering 2-character duo!)
  const rawBaseUc =
    framing === 'sticker_pack'
      ? V5_STICKER_UC
      : framing === 'chibi' || style === 'graphic' || style === 'nihonga'
        ? V5_GRAPHIC_UC
        : style === 'watercolor'
          ? V5_WATERCOLOR_UC
          : V5_SOLO_UC;
  const baseUc = isDuo ? removeExtraCharactersFromUc(rawBaseUc) : rawBaseUc;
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
    framing === 'full'
      ? `${styleMergedUc}, 1.5::cowboy shot, upper body, close-up, cropped legs, cropped feet::`
      : framing === 'lower'
        ? `${cleanUcForLowerCloseUp(styleMergedUc)}, 1.6::full body, wide shot, head, face, eyes, hair ornament, portrait, breasts, chest, nipples, collarbone, feet, shoes, shins::`
        : styleMergedUc;
  const finalNegativePrompt = effectiveNsfw
    ? `${ucWithAntiCrop}, ${ANTI_CENSOR_UC_TAGS}`
    : ucWithAntiCrop;

  return {
    prompt: finalPrompt,
    negativePrompt: finalNegativePrompt,
    charCaptions,
    aspectRatio,
    steps: 28,
    scale: 5.0,
    cfgRescale: autoStyleSpec?.cfgRescale ?? 0,
    ...(autoStyleSpec?.qualityToggle !== undefined
      ? { qualityToggle: autoStyleSpec.qualityToggle }
      : {}),
    ...(autoStyleSpec?.ucPreset !== undefined ? { ucPreset: autoStyleSpec.ucPreset } : {}),
    nsfw: effectiveNsfw,
    spoiler: Boolean(forceSpoiler || effectiveNsfw),
    framing,
    style,
    ...(selectedPose ? { poseId: selectedPose.id } : {}),
    ...(!usingCustomOutfit ? { outfitId: selectedPresetOutfit.id } : {}),
  };
}
