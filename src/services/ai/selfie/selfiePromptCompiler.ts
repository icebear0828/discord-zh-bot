import type { ImageAspectRatio } from '../../../config/defaults.js';
import type { NaiCharCaption } from '../../imageClient.js';
import type { SelfieAutoStyleSpec } from '../../image/naiStyleCatalog.js';
import { BUILTIN_OC_POSES, OC_CAMERA_ANGLE_TAGS, type OcCameraAngle, type OcPosePreset } from '../../ocPoseCatalog.js';
import { resolveLowerPantyMode } from './selfieBodyFocus.js';
import {
  ensureNsfwOpenCrotchLegwear, EXPLICIT_FULL_NUDE_REQUEST_RE, EXPLICIT_NUDITY_OUTFIT_TAG_RE,
  SPICY_POSE_HINT_RE, STYLE08_CHAR_FACE_SKIN_ANCHORS, STYLE08_CHAR_LOWER_SKIN_ANCHORS,
  USER_UNDRESS_INTENT_RE, YURI_DUO_RE,
} from './selfieLexicon.js';
import { buildLowerBodyCharacterAppearance, buildLowerBodyCostumeLine } from './selfieLowerBodyCropper.js';
import {
  applyGarmentModsToCostume, composeOcAppearanceForOutfit, findShotOutfitPreset,
  getOutfitOotdPool, inferGarmentModsFromText, type InferredGarmentMods,
} from './selfieOutfitsAndOotd.js';
import { selectCatalogPose } from './selfiePoseSelector.js';
import {
  buildFramingTags, buildSentenceBlock, buildTrailingNegativeGuards,
  finalizeSelfieNegativePrompt, pickStyle08ExprBlock, resolveAutoStyleForSelfie,
  resolveNudityActionPrefix, resolveSanitizedScene, SELFIE_STYLE_CONFIG, stripR18BustConstraints,
  type SelfieSceneCompileContext,
} from './selfieStyleAndSceneCompiler.js';
import {
  hasExplicitDuoIntent, hasExplicitUserNsfwIntent, inferGenderSubject, sanitizeFieldTags,
} from './selfieTagParser.js';
import {
  DEFAULT_COSTUME_NSFW, DEFAULT_NSFW_BODY_ANCHORS, ensureTrailingComma,
  normalizeOcAppearance, normalizeOcCostumeTier, R18_POSITIVE_PREFIX,
  type AiOcProfile, type CompiledOcSelfiePrompt, type OcOutfitPreset,
  type OcSelfieFraming, type OcSelfieStyle, type SelfieSkillSpec,
} from './selfieTypesAndDefaults.js';

export interface CompileOcSelfiePromptParams {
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
}

interface ResolvedCostumeAndPoseState extends SelfieSceneCompileContext {
  sanitizedPartnerOutfit: string;
  sanitizedPartnerAction: string;
  countTag: '1girl' | '1boy' | '1other';
  aspectRatio: ImageAspectRatio;
  selectedCostumeLine: string;
  sfwUpperCostumeForLower: string;
}

interface AssembledMasterPrompt {
  prompt: string;
  charCaptions: NaiCharCaption[];
  autoStyleSpec?: SelfieAutoStyleSpec;
}

const DEFAULT_ASPECT_BY_FRAMING: Record<OcSelfieFraming, ImageAspectRatio> = {
  portrait: '1:1', upper: '2:3', lower: '2:3', full: '2:3', chibi: '1:1', sticker_pack: '1:1',
};

const EXPLICIT_REMOVE_HEADWEAR_RE =
  /(?:摘(?:下|掉)?.*帽|脱(?:下|掉)?帽|不(?:要|戴).*帽|别戴.*帽|\b(?:no\s+hat|without\s+hat|hat\s+removed)\b)/i;

const EXPLICIT_KEEP_HEADWEAR_RE =
  /(?:草帽|贝雷帽|戴(?:着)?帽|帽子|\b(?:straw\s+hat|sun\s+hat|hat|beret|cap|bonnet|beanie|fedora|sunhat)\b)/i;

/**
 * Stage 1: Resolve safety gates, outfit tier, garment modifications, catalog pose, framing, and appearance.
 */
function resolveCostumeAndPoseState(
  params: CompileOcSelfiePromptParams,
): ResolvedCostumeAndPoseState {
  const {
    oc, activeOutfit, poses = BUILTIN_OC_POSES, spec, userContent, intentText,
    allowNsfw, allowTrustedSpecIntent = false, rotationScopeKey = 'default',
  } = params;

  const effectiveIntentText = intentText ?? userContent;
  const hasExplicitFraming = spec.framing !== undefined;
  const requestedFraming: OcSelfieFraming = spec.framing ?? 'full';
  const effectiveNsfw = Boolean(
    allowNsfw &&
      spec.nsfw === true &&
      requestedFraming !== 'chibi' &&
      requestedFraming !== 'sticker_pack' &&
      (allowTrustedSpecIntent || hasExplicitUserNsfwIntent(effectiveIntentText)),
  );
  const stripExplicit = !effectiveNsfw;

  const selectedPresetOutfit = findShotOutfitPreset({
    oc, activeOutfit, requestedOutfitId: spec.outfitId, userContent,
  });
  const rawCustomOutfit = sanitizeFieldTags(spec.outfit, stripExplicit);
  const ignoreModestCustomOutfit = Boolean(
    effectiveNsfw &&
      rawCustomOutfit &&
      !EXPLICIT_NUDITY_OUTFIT_TAG_RE.test(rawCustomOutfit) &&
      USER_UNDRESS_INTENT_RE.test(effectiveIntentText),
  );
  const sanitizedCustomOutfit = ignoreModestCustomOutfit ? '' : rawCustomOutfit;
  const usingCustomOutfit = Boolean(sanitizedCustomOutfit);
  const sanitizedExplicitAction = sanitizeFieldTags(spec.action, stripExplicit);
  const sanitizedPartnerOutfit = sanitizeFieldTags(spec.partnerOutfit, stripExplicit);
  const sanitizedPartnerAction = sanitizeFieldTags(spec.partnerAction, stripExplicit);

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
  const isYuriDuo = isDuo && YURI_DUO_RE.test(effectiveIntentText);

  const shouldUpgradeToFullFraming = Boolean(
    requestedFraming !== 'chibi' &&
      requestedFraming !== 'sticker_pack' &&
      requestedFraming !== 'lower' &&
      selectedPose?.framing === 'full' &&
      (!hasExplicitFraming || poseMatchKind === 'id' || poseMatchKind === 'keyword'),
  );
  const framing: OcSelfieFraming = shouldUpgradeToFullFraming ? 'full' : requestedFraming;
  const isLowerCloseUp = framing === 'lower';
  const style: OcSelfieStyle =
    framing === 'chibi' || framing === 'sticker_pack' ? 'anime' : (spec.style ?? 'anime');
  const isStyle08Engine = Boolean(
    effectiveNsfw && style === 'anime' && framing !== 'chibi' && framing !== 'sticker_pack',
  );

  const explicitRemoveHeadwear = EXPLICIT_REMOVE_HEADWEAR_RE.test(effectiveIntentText);
  const shouldStripHeadwear =
    explicitRemoveHeadwear || (effectiveNsfw && !EXPLICIT_KEEP_HEADWEAR_RE.test(effectiveIntentText));
  const baseEffectiveAppearance = composeOcAppearanceForOutfit(
    oc,
    usingCustomOutfit ? undefined : selectedPresetOutfit,
    { stripHeadwear: shouldStripHeadwear },
  );
  const nsfwBodyAnchors = selectedPresetOutfit.bodyAnchors || oc.bodyAnchors || DEFAULT_NSFW_BODY_ANCHORS;
  const effectiveAppearance = effectiveNsfw
    ? isStyle08Engine
      ? normalizeOcAppearance(
          `${stripR18BustConstraints(baseEffectiveAppearance)}, ${stripR18BustConstraints(nsfwBodyAnchors)}, ${STYLE08_CHAR_FACE_SKIN_ANCHORS}`,
        )
      : normalizeOcAppearance(`${baseEffectiveAppearance} ${nsfwBodyAnchors}`)
    : baseEffectiveAppearance;
  const subjectGender = inferGenderSubject(effectiveAppearance);
  const countTag = subjectGender === 'boy' ? '1boy' : subjectGender === 'character' ? '1other' : '1girl';
  const aspectRatio: ImageAspectRatio =
    framing === 'sticker_pack'
      ? '1:1'
      : shouldUpgradeToFullFraming && requestedFraming === 'portrait' && spec.aspect === '1:1'
        ? '2:3'
        : (spec.aspect ?? DEFAULT_ASPECT_BY_FRAMING[framing]);

  const normalizedOutfitCostumeNsfw = selectedPresetOutfit.costumeNsfw?.trim()
    ? normalizeOcCostumeTier(selectedPresetOutfit.costumeNsfw)
    : '';
  const usingOutfitNsfwCostume = Boolean(
    effectiveNsfw &&
      !usingCustomOutfit &&
      !EXPLICIT_FULL_NUDE_REQUEST_RE.test(effectiveIntentText) &&
      normalizedOutfitCostumeNsfw,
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

  const rawGarmentMods: InferredGarmentMods =
    spec.legwear || spec.footwear || spec.barefoot || spec.stripShoes
      ? {
          ...(spec.legwear ? { legwear: sanitizeFieldTags(spec.legwear, true) } : {}),
          ...(spec.footwear ? { footwear: sanitizeFieldTags(spec.footwear, true) } : {}),
          ...(spec.barefoot ? { barefoot: true } : {}),
          ...(spec.stripShoes ? { stripShoes: true } : {}),
        }
      : inferGarmentModsFromText(userContent);
  const shotPantyMode =
    isLowerCloseUp || framing === 'full' ? resolveLowerPantyMode(effectiveIntentText, effectiveNsfw) : 'none';
  const effectiveGarmentMods: InferredGarmentMods =
    effectiveNsfw && shotPantyMode !== 'panties' && rawGarmentMods.legwear
      ? { ...rawGarmentMods, legwear: ensureNsfwOpenCrotchLegwear(rawGarmentMods.legwear) }
      : rawGarmentMods;

  const selectedCostumeLine = applyGarmentModsToCostume(baseCostumeLine, effectiveGarmentMods);
  const sfwUpperCostumeForLower = isLowerCloseUp
    ? applyGarmentModsToCostume(selectedPresetOutfit.costumeUpper, effectiveGarmentMods)
    : '';

  return {
    effectiveNsfw, stripExplicit, selectedPresetOutfit, usingCustomOutfit, usingOutfitNsfwCostume,
    sanitizedExplicitAction, sanitizedPartnerOutfit, sanitizedPartnerAction,
    ...(selectedPose ? { selectedPose } : {}),
    isDuo, isYuriDuo, framing, isLowerCloseUp, style, isStyle08Engine,
    effectiveAppearance, subjectGender, countTag, aspectRatio, shotPantyMode,
    effectiveGarmentMods, selectedCostumeLine, sfwUpperCostumeForLower,
    hasExplicitToplessCue:
      effectiveNsfw && !isLowerCloseUp && /\b(?:topless|bare\s+breasts?)\b/i.test(selectedCostumeLine),
    hasExplicitBottomlessCue:
      effectiveNsfw &&
      shotPantyMode !== 'panties' &&
      (framing === 'full' || framing === 'upper' || isLowerCloseUp) &&
      /\b(?:bottomless|pussy|completely\s+nude|no\s+panties)\b/i.test(selectedCostumeLine),
  };
}

function buildCharacterCaptions(state: ResolvedCostumeAndPoseState): NaiCharCaption[] {
  const rawLowerAppearance = state.isLowerCloseUp
    ? buildLowerBodyCharacterAppearance(state.effectiveAppearance, state.effectiveNsfw)
    : state.effectiveAppearance;
  const effectiveCharAppearance =
    state.isLowerCloseUp && state.isStyle08Engine
      ? normalizeOcAppearance(`${rawLowerAppearance} ${STYLE08_CHAR_LOWER_SKIN_ANCHORS}`)
      : rawLowerAppearance;
  const fullWithPantiesAsideCostume =
    !state.isLowerCloseUp && state.shotPantyMode === 'aside'
      ? ensureTrailingComma(
          `${state.selectedCostumeLine.replace(/,?\s*\bno\s+panties\b/gi, '').replace(/,+\s*$/, '')}, white lace panties pulled aside, panties aside`,
        )
      : state.selectedCostumeLine;
  const effectiveCharCostume = state.isLowerCloseUp
    ? buildLowerBodyCostumeLine(state.selectedCostumeLine, state.effectiveNsfw, {
        pantyMode: state.shotPantyMode,
        sfwFallbackCostumeLine: state.sfwUpperCostumeForLower,
      })
    : fullWithPantiesAsideCostume;
  const charCaptions: NaiCharCaption[] = [
    { char_caption: `${effectiveCharAppearance}\n${effectiveCharCostume}`.trim() },
  ];
  if (!state.isDuo) return charCaptions;

  if (state.isLowerCloseUp) {
    charCaptions.push({
      char_caption: state.isYuriDuo
        ? 'girl, head out of frame, shoulders out of frame, slender waist and thighs,\nbare hips and thighs,'
        : 'boy, faceless male, head out of frame, shoulders out of frame, muscular lower abdomen and hips,\nnude lower body, penis,',
    });
  } else if (state.isYuriDuo) {
    const partnerGirlCostume = state.sanitizedPartnerOutfit
      ? ensureTrailingComma(state.sanitizedPartnerOutfit)
      : state.effectiveNsfw
        ? 'loosely draped white silk camisole slipping off shoulder,'
        : 'simple cream knit cardigan, dark skirt,';
    charCaptions.push({
      char_caption: `girl, shoulder-length soft brown hair, gentle demeanor, face partially out of frame,\n${partnerGirlCostume}`,
    });
  } else {
    const partnerBoyCostume = state.sanitizedPartnerOutfit
      ? ensureTrailingComma(state.sanitizedPartnerOutfit)
      : state.effectiveNsfw
        ? state.selectedPose?.tier === 'duo_nsfw'
          ? 'unbuttoned open dark shirt, muscular shoulders, nude lower body, penis,'
          : 'unbuttoned open dark shirt, muscular shoulders,'
        : 'casual dark button-up shirt with rolled sleeves, dark trousers,';
    charCaptions.push({
      char_caption: `boy, faceless male, hair shadowing eyes, face out of frame, tall build,\n${partnerBoyCostume}`,
    });
  }
  return charCaptions;
}

/**
 * Stage 2: Assemble Character Captions, scene/action lines, prose sentences, and trailing negative guards.
 */
function assembleCharacterSlotsAndMasterPrompt(
  state: ResolvedCostumeAndPoseState,
  params: CompileOcSelfiePromptParams,
): AssembledMasterPrompt {
  const { oc, spec } = params;
  const charCaptions = buildCharacterCaptions(state);
  const sanitizedAnimal =
    state.framing === 'sticker_pack' || state.isDuo ? '' : sanitizeFieldTags(spec.animal, true);
  const sanitizedScene = resolveSanitizedScene(state, oc, spec.scene);
  const sanitizedAction =
    state.sanitizedExplicitAction || state.selectedPose?.actionTags || 'gentle smile, blush, looking at viewer';

  const headTags: string[] = state.effectiveNsfw ? [R18_POSITIVE_PREFIX] : [];
  if (state.framing === 'sticker_pack') {
    headTags.push(`${state.countTag}, chibi, chibi only, multiple views, sticker, white outline, warm ivory background`);
  } else if (state.framing === 'chibi') {
    headTags.push(sanitizedAnimal ? `${state.countTag}, ${sanitizedAnimal}, chibi` : `${state.countTag}, solo, chibi`, sanitizedScene);
  } else if (state.isDuo) {
    headTags.push(state.isYuriDuo ? '2girls, yuri' : '1girl, 1boy, heterosexual', sanitizedScene);
  } else {
    headTags.push(sanitizedAnimal ? `${state.countTag}, ${sanitizedAnimal}` : `${state.countTag}, solo`, sanitizedScene);
  }
  const line1 = `${headTags.filter(Boolean).join(', ')},`;

  const combinedActionCue = `${sanitizedAction} ${state.sanitizedPartnerAction}`;
  const hasFromBehindInAction = /\bfrom\s+behind\b/i.test(combinedActionCue);
  const effectiveAngle: OcCameraAngle | undefined =
    state.isLowerCloseUp && state.isDuo && state.sanitizedExplicitAction
      ? spec.angle
      : hasFromBehindInAction && !spec.angle
        ? undefined
        : (spec.angle ?? state.selectedPose?.defaultAngle);
  const angleTag = effectiveAngle ? OC_CAMERA_ANGLE_TAGS[effectiveAngle] : undefined;

  const framingTags = buildFramingTags(state, angleTag, hasFromBehindInAction);
  const styleTags = SELFIE_STYLE_CONFIG[state.style].getStyleTags({
    isStyle08Engine: state.isStyle08Engine,
    isLowerCloseUp: state.isLowerCloseUp,
  });

  const nudityActionPrefix = resolveNudityActionPrefix(state, sanitizedAction);
  const soloBaseAction = nudityActionPrefix ? `${nudityActionPrefix}, ${sanitizedAction}` : sanitizedAction;
  const soloEffectiveAction =
    state.isStyle08Engine && !state.isLowerCloseUp && !state.isDuo && !/\bheart-shaped pupils\b/i.test(soloBaseAction)
      ? `${soloBaseAction}, ${pickStyle08ExprBlock(soloBaseAction)}`
      : soloBaseAction;
  const line2 =
    state.framing === 'sticker_pack'
      ? `${framingTags},`
      : state.framing === 'chibi'
        ? `${sanitizedAction}, ${framingTags},`
        : state.isDuo
          ? `${framingTags}, ${styleTags},`
          : `${soloEffectiveAction}, ${framingTags}, ${styleTags},`;

  const { autoStyleSpec, nightScene } = resolveAutoStyleForSelfie(state, sanitizedScene, combinedActionCue);
  const sentenceBlock = buildSentenceBlock(state, spec.sentence, sanitizedAction, sanitizedScene, nightScene);
  const trailingGuardLine = buildTrailingNegativeGuards(state, combinedActionCue, sanitizedAnimal, autoStyleSpec);

  const effectiveLine1 = autoStyleSpec?.lineHeadTags ? `${autoStyleSpec.lineHeadTags}, ${line1}` : line1;
  const promptLines =
    autoStyleSpec?.artistFirst && autoStyleSpec.artistString
      ? [`${autoStyleSpec.artistString},`, effectiveLine1, line2, '', sentenceBlock]
      : [effectiveLine1, line2, '', sentenceBlock];
  if (trailingGuardLine) promptLines.push(trailingGuardLine);

  if (state.isDuo && (state.selectedPose || state.isLowerCloseUp)) {
    const primaryPrefix = state.subjectGender === 'boy' ? 'boy' : state.subjectGender === 'character' ? 'other' : 'girl';
    const rawPrimary = state.sanitizedExplicitAction || state.selectedPose?.actionTags || 'crotch focus, spread thighs';
    const basePrimary = nudityActionPrefix ? `${nudityActionPrefix}, ${rawPrimary}` : rawPrimary;
    const primaryActions =
      state.isStyle08Engine && !state.isLowerCloseUp && !/\bheart-shaped pupils\b/i.test(basePrimary)
        ? `${basePrimary}, ${pickStyle08ExprBlock(basePrimary)}`
        : basePrimary;
    const partnerPrefix = state.isYuriDuo ? 'girl' : 'boy, faceless male';
    const partnerActions =
      state.sanitizedPartnerAction || state.selectedPose?.partnerActionTags || 'holding girl gently, mutual#hug';
    promptLines.push(
      '',
      `Character 1: ${primaryPrefix}, ${ensureTrailingComma(primaryActions)}`,
      `Character 2: ${partnerPrefix}, ${ensureTrailingComma(partnerActions)}`,
    );
  }
  if (autoStyleSpec?.artistString && !autoStyleSpec.artistFirst) {
    promptLines.push('', autoStyleSpec.artistString);
  }

  return { prompt: promptLines.join('\n'), charCaptions, autoStyleSpec };
}

/**
 * Stage 3: Finalize Undesired Content (UC), exposure parameters, and compiled prompt metadata.
 */
function finalizeNegativePromptAndDimensions(
  state: ResolvedCostumeAndPoseState,
  assembled: AssembledMasterPrompt,
  forceSpoiler: boolean,
): CompiledOcSelfiePrompt {
  return {
    prompt: assembled.prompt,
    negativePrompt: finalizeSelfieNegativePrompt(state, assembled.autoStyleSpec),
    charCaptions: assembled.charCaptions,
    aspectRatio: state.aspectRatio,
    steps: 28,
    scale: 5.0,
    cfgRescale: assembled.autoStyleSpec?.cfgRescale ?? 0,
    ...(assembled.autoStyleSpec?.qualityToggle !== undefined
      ? { qualityToggle: assembled.autoStyleSpec.qualityToggle }
      : {}),
    ...(assembled.autoStyleSpec?.ucPreset !== undefined
      ? { ucPreset: assembled.autoStyleSpec.ucPreset }
      : {}),
    nsfw: state.effectiveNsfw,
    spoiler: Boolean(forceSpoiler || state.effectiveNsfw),
    framing: state.framing,
    style: state.style,
    ...(state.selectedPose ? { poseId: state.selectedPose.id } : {}),
    ...(!state.usingCustomOutfit ? { outfitId: state.selectedPresetOutfit.id } : {}),
  };
}

/**
 * Deterministically compile a `SelfieSkillSpec` + `AiOcProfile` into a verified
 * NovelAI V5 OC Pipeline payload (4-part Base Prompt + Character Captions + Scene UC).
 */
export function compileOcSelfiePrompt(
  params: CompileOcSelfiePromptParams,
): CompiledOcSelfiePrompt {
  const state = resolveCostumeAndPoseState(params);
  const assembled = assembleCharacterSlotsAndMasterPrompt(state, params);
  return finalizeNegativePromptAndDimensions(state, assembled, Boolean(params.forceSpoiler));
}
