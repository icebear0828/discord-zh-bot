import type { OcCameraAngle, OcPosePreset } from '../../ocPoseCatalog.js';
import {
  BACK_FOCUS_RE,
  BAREFOOT_LEGWEAR_TAGS,
  BODY_PART_TRIGGER_NOUN_SOURCE,
  DUO_COUPLING_CLOSEUP_RE,
  ensureNsfwOpenCrotchLegwear,
  EXPLICIT_FULL_BODY_OVERRIDE_RE,
  EXPLICIT_HEADLESS_LOWER_MACRO_RE,
  EXPLICIT_LOWER_CLOSEUP_RE,
  EXPLICIT_PANTY_NOUN_RE,
  FOOT_FOCUS_RE,
  GENITAL_FOCUS_RE,
  HIP_ASS_FOCUS_RE,
  LEG_FOCUS_RE,
  PANTIES_ASIDE_RE,
  PANTY_UPSKIRT_FOCUS_RE,
  SOLO_MASTURBATION_FOCUS_RE,
  SPREAD_PUSSY_FOCUS_RE,
  WAIST_FOCUS_RE,
} from './selfieLexicon.js';
import {
  classifyLowerCostumeTraits,
  type LowerPantyMode,
} from './selfieLowerBodyCropper.js';
import type { SelfieSkillSpec } from './selfieTypesAndDefaults.js';

export {
  BACK_FOCUS_RE,
  BODY_PART_TRIGGER_NOUN_SOURCE,
  DUO_COUPLING_CLOSEUP_RE,
  EXPLICIT_HEADLESS_LOWER_MACRO_RE,
  EXPLICIT_LOWER_CLOSEUP_RE,
  EXPLICIT_PANTY_NOUN_RE,
  FOOT_FOCUS_RE,
  GENITAL_FOCUS_RE,
  HIP_ASS_FOCUS_RE,
  LEG_FOCUS_RE,
  PANTIES_ASIDE_RE,
  PANTY_UPSKIRT_FOCUS_RE,
  SOLO_MASTURBATION_FOCUS_RE,
  SPREAD_PUSSY_FOCUS_RE,
  WAIST_FOCUS_RE,
};

const EXPLICIT_BAREFOOT_FOR_FEET_RE =
  /(?:光着?脚|赤足|裸足|不穿袜|没穿袜|光溜溜的小脚|脱掉?[\p{L}]{0,4}袜)/u;

const KEEP_SOCKS_FOR_FEET_RE =
  /(?:穿着|留着|保留)(?:这双|那双)?(?:袜子|过膝袜|长筒袜|丝袜)/u;

const ASSISTANT_EXPLICIT_FOOT_PROMISE_RE =
  /(?:专门|特意|对准|特写|怼到镜头|摆在镜头)[\p{L}\s]{0,12}(?:小?脚丫?子?|玉足|足底|脚心|脚趾)/u;

export type DuoCouplingPosition = 'missionary' | 'cowgirl' | 'doggystyle';

const DOGGYSTYLE_COUPLING_POSE_IDS: ReadonlySet<string> = new Set([
  'duo_p013',
  'duo_p072',
  'duo_p080',
  'duo_p081',
  'duo_p082',
  'duo_p053',
]);

const COWGIRL_COUPLING_POSE_IDS: ReadonlySet<string> = new Set([
  'duo_p023',
  'duo_p018',
  'duo_p062',
  'duo_p009',
]);

export function inferDuoCouplingPosition(
  corpus: string,
  poseHint?: string,
): DuoCouplingPosition {
  const primaryPose = poseHint?.startsWith('pool:')
    ? poseHint.slice(5).split(',')[0]?.trim()
    : poseHint?.trim();
  if (primaryPose && DOGGYSTYLE_COUPLING_POSE_IDS.has(primaryPose)) {
    return 'doggystyle';
  }
  if (primaryPose && COWGIRL_COUPLING_POSE_IDS.has(primaryPose)) {
    return 'cowgirl';
  }
  if (/(?:后入|从后面|从背后|跪趴|趴在|撅起|扶着[\p{L}]{0,3}(?:腰|臀)[\s\S]{0,10}(?:顶|插))/u.test(corpus)) {
    return 'doggystyle';
  }
  if (
    /(?:骑乘|女上位|坐上来|(?:跨坐|骑坐|坐)[\p{L}]{0,3}(?:你|我)(?:身|腰|腿|胯)?上|往下沉|自己[\p{L}]{0,4}动)/u.test(
      corpus,
    )
  ) {
    return 'cowgirl';
  }
  return 'missionary';
}

export function buildDuoCouplingLowerFields(position: DuoCouplingPosition): {
  angle?: OcCameraAngle;
  action: string;
  partnerAction: string;
  sentence: string;
} {
  if (position === 'cowgirl') {
    return {
      angle: 'low',
      action:
        'straddling on top, squatting over viewer, slender waist, wide hips sinking down, thighs spread apart, knees braced on bed, crotch focus, 1.35::vaginal, penis, penetration, pussy juice::, pink pussy, hairless, uncensored, source#sex, cowgirl position',
      partnerAction:
        'pov, lying on back, pelvis, erect penis entering from below, hands resting on her outer thighs, head out of frame, faceless male, target#sex',
      sentence:
        'Low-angle close-up POV looking up from her slender waist to mid-thighs as she straddles on top, clearly showing her glistening hairless pink pussy sinking down around his erect penis at the point of penetration with heads and chests out of frame,',
    };
  }
  if (position === 'doggystyle') {
    return {
      action:
        'on all fours, from behind, arched lower back, slender waist, plump bare ass raised, thighs apart, ass focus, crotch focus, 1.35::vaginal, penis, penetration, pussy from behind, pussy juice::, pink pussy, hairless, uncensored, target#sex, doggystyle',
      partnerAction:
        'pov, behind girl, muscular hips, hands gripping her slender waist, erect penis penetrating from behind, head out of frame, faceless male, source#sex',
      sentence:
        'Close-up POV from behind framing her arched slender waist, plump bare ass, and parted thighs filling the frame, clearly showing his erect penis penetrating her glistening hairless pink pussy from behind as his hands grip her waist with heads out of frame,',
    };
  }
  return {
    angle: 'high',
    action:
      'lying on back on rumpled sheets, slender waist, flat lower abdomen, navel, legs lifted and spread wide, thighs apart, hands out of frame, crotch focus, 1.35::vaginal, penis, penetration, open pussy, pussy juice::, pink pussy, hairless, uncensored, target#sex, missionary',
    partnerAction:
      'pov, between her legs, lower abdomen, erect penis penetrating from below, hands out of frame, head out of frame, faceless male, source#sex',
    sentence:
      'Overhead close-up POV on rumpled sheets with her slender waist and navel extending cleanly from the top edge of the frame down to her wide-parted thighs, clearly showing his erect penis penetrating deeply into her glistening hairless pink pussy,',
  };
}

export function resolveLowerPantyMode(intentText: string, effectiveNsfw: boolean): LowerPantyMode {
  if (!effectiveNsfw) return 'none';
  if (PANTIES_ASIDE_RE.test(intentText)) return 'aside';
  if (
    EXPLICIT_PANTY_NOUN_RE.test(intentText) &&
    !GENITAL_FOCUS_RE.test(intentText) &&
    !SPREAD_PUSSY_FOCUS_RE.test(intentText) &&
    !/(?:脱光|全裸|一丝不挂|不穿内裤|没穿内裤|真空)/u.test(intentText)
  ) {
    return 'panties';
  }
  return 'none';
}

export function hasMatchedCatalogPoseKeyword(
  ocPoses: readonly OcPosePreset[],
  userContent: string,
): boolean {
  const text = userContent.trim();
  if (!text) return false;
  return ocPoses.some((pose) =>
    pose.keywordsZh.some((kw) => kw.length >= 2 && text.includes(kw)),
  );
}

function preferVerticalAspect(aspect: SelfieSkillSpec['aspect']): '2:3' | '3:2' | '9:16' | '16:9' {
  return aspect && aspect !== '1:1' ? aspect : '2:3';
}

function applySimpleFocusDefaults(
  spec: SelfieSkillSpec,
  defaults: {
    framing: 'full' | 'lower';
    angle?: OcCameraAngle;
    action: string;
    sentence: string;
  },
): SelfieSkillSpec {
  const next: SelfieSkillSpec = {
    ...spec,
    framing: defaults.framing,
    aspect: preferVerticalAspect(spec.aspect),
    ...(defaults.angle ? { angle: spec.angle ?? defaults.angle } : {}),
  };
  delete next.pose;
  if (!next.action) {
    next.action = defaults.action;
  }
  if (!next.sentence) {
    next.sentence = defaults.sentence;
  }
  return next;
}

export function enforceFootFocusGuardrail(
  spec: SelfieSkillSpec,
  focusCorpus: string,
  options?: { hasCatalogPoseKeyword?: boolean; overwriteActionIfMissing?: boolean },
): SelfieSkillSpec {
  const next: SelfieSkillSpec = {
    ...spec,
    framing: 'full',
    aspect: preferVerticalAspect(spec.aspect),
  };

  const hasExplicitBarefoot = EXPLICIT_BAREFOOT_FOR_FEET_RE.test(focusCorpus);
  const hasActiveStockings = Boolean(next.legwear && !next.barefoot);
  const hasKeepSocksHint = KEEP_SOCKS_FOR_FEET_RE.test(focusCorpus);
  const wearingStockings = !hasExplicitBarefoot && (hasActiveStockings || hasKeepSocksHint);

  if (wearingStockings) {
    delete next.barefoot;
    next.stripShoes = true;
  } else {
    next.barefoot = true;
    next.legwear = BAREFOOT_LEGWEAR_TAGS;
    delete next.stripShoes;
  }

  if (next.duo) {
    return next;
  }

  const overwriteAction = options?.overwriteActionIfMissing ?? true;
  if (overwriteAction && !options?.hasCatalogPoseKeyword) {
    delete next.pose;
    const footTerm = wearingStockings ? 'stockinged feet' : 'barefoot';
    if (!next.angle) {
      next.angle = /仰拍|倒过来|踩|脚底|脚心|足底/u.test(focusCorpus) ? 'low' : 'front';
    }
    if (!next.action) {
      next.action = next.nsfw
        ? `sitting on bed, legs extended forward toward viewer, ${footTerm}, soles, toes, feet focus, presenting feet, foreshortening, heavy blush, parted lips, sultry gaze at viewer`
        : `sitting on floor, leaning back slightly, legs extended forward toward viewer, ${footTerm}, soles, toes, feet focus, presenting feet, foreshortening, shy blush, looking at viewer`;
    } else if (!/\b(?:feet\s+focus|soles|toes)\b/i.test(next.action)) {
      next.action = `${footTerm}, feet focus, soles, toes, presenting feet, foreshortening, ${next.action}`;
    }
    if (!next.sentence) {
      next.sentence = wearingStockings
        ? 'Sitting comfortably and extending both legs straight toward the camera, the girl presents her stocking-clad feet, soles, and toes clearly in the foreground with a shy blush,'
        : 'Sitting comfortably and extending both legs straight toward the camera, the girl presents her bare soles and toes clearly in the foreground with a shy blush,';
    }
  }

  return next;
}

export function enforceGenitalFocusGuardrail(
  spec: SelfieSkillSpec,
  focusCorpus: string,
): SelfieSkillSpec {
  if (!spec.nsfw) {
    return spec;
  }
  const forceHeadlessMacro =
    !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus) &&
    EXPLICIT_HEADLESS_LOWER_MACRO_RE.test(focusCorpus);
  const targetFraming = spec.duo
    ? EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus)
      ? 'full'
      : 'lower'
    : forceHeadlessMacro
      ? 'lower'
      : 'full';
  const next: SelfieSkillSpec = {
    ...spec,
    framing: targetFraming,
    aspect: preferVerticalAspect(spec.aspect),
  };

  if (next.legwear) {
    next.legwear = ensureNsfwOpenCrotchLegwear(next.legwear);
  }

  if (next.duo) {
    if (targetFraming === 'lower' && (!next.action || !next.partnerAction)) {
      const pos = inferDuoCouplingPosition(focusCorpus, next.pose);
      const fields = buildDuoCouplingLowerFields(pos);
      if (fields.angle) {
        next.angle = fields.angle;
      } else {
        delete next.angle;
      }
      next.action = fields.action;
      next.partnerAction = fields.partnerAction;
      next.sentence = fields.sentence;
    }
    return next;
  }

  const isMasturbate = SOLO_MASTURBATION_FOCUS_RE.test(focusCorpus);
  const isSpreadPussy = SPREAD_PUSSY_FOCUS_RE.test(focusCorpus);
  const isPantiesAside = PANTIES_ASIDE_RE.test(focusCorpus);

  if (targetFraming === 'lower') {
    delete next.pose;
    next.angle = next.angle ?? (isSpreadPussy || isMasturbate ? 'front' : 'low');
    if (isPantiesAside) {
      next.action =
        'lying on back on rumpled sheets, m legs, legs spread wide, thighs apart, slender waist, navel, one hand pulling lace panties aside, panties aside, crotch focus, pussy focus, 1.15::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      next.sentence =
        'Close-up framing from her slender waist down to her wide-parted thighs as her slender fingers pull her white lace panties aside to reveal her glistening smooth hairless pink pussy,';
    } else if (isMasturbate) {
      next.action =
        'lying on back on rumpled sheets, m legs, knees bent wide apart, female masturbation, fingering own pussy, slender waist, navel, crotch focus, pussy focus, 1.15::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      next.sentence =
        'Close-up framing from her slender waist down to her wide-parted knees as her slender fingers tease her glistening smooth hairless pink pussy,';
    } else if (isSpreadPussy) {
      next.action =
        'sitting reclined on rumpled sheets, m legs, knees bent wide apart, spreading own pussy, slender fingers parting labia, slender waist, navel, crotch focus, pussy focus, 1.15::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      next.sentence =
        'Close-up framing on rumpled sheets from her slender waist down to her wide-parted knees as her fingers gently part her glistening smooth hairless pink pussy,';
    } else {
      next.action =
        'lying on back on rumpled sheets, m legs, legs spread wide apart, slender waist, navel, wide hips, hands out of frame, crotch focus, pussy focus, 1.15::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      next.sentence =
        'Low-angle close-up framing on rumpled sheets from her slender waist down between her wide-spread symmetrical thighs showcasing her glistening smooth hairless pink pussy with hands out of frame,';
    }
    return next;
  }

  // Plan A (Default for all solo R18 genital / M-legs / spread / fingering):
  // Route into curated full-character foreshortened poses so her blushing face,
  // hair, bare breasts, AND wide-open foreground pussy are rendered together!
  if (next.action) {
    delete next.pose;
    if (!/\bopen\s+pussy\b/i.test(next.action)) {
      const tagPrefix = isMasturbate
        ? 'm legs, foreshortening, female masturbation, fingering own pussy, 1.15::open pussy, pink pussy, pussy juice::, hairless, uncensored'
        : isSpreadPussy
          ? 'm legs, foreshortening, spreading own pussy, pussy focus, 1.15::open pussy, pink pussy, pussy juice::, hairless, uncensored'
          : 'm legs, foreshortening, pussy focus, 1.15::open pussy, pink pussy::, hairless, uncensored';
      next.action = `${tagPrefix}, ${next.action}`;
    }
    return next;
  }

  delete next.sentence;
  if (isPantiesAside) {
    next.pose = 'full_nsfw_p091';
  } else if (isMasturbate) {
    next.pose =
      isSpreadPussy || /(?:掰开|拨开|扒开)/.test(focusCorpus)
        ? 'full_nsfw_p081'
        : 'nsfw_masturbate';
  } else if (isSpreadPussy) {
    next.pose = 'nsfw_spread';
  } else {
    next.pose = 'nsfw_present';
  }

  return next;
}

export function buildBodyFocusCorpus(params: {
  spec: SelfieSkillSpec;
  ocPoses: readonly OcPosePreset[];
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  isFollowupTurn: boolean;
}): { focusCorpus: string; hasCatalogPoseKeyword: boolean; isChibiOrSticker: boolean } {
  const {
    spec,
    ocPoses,
    userContent,
    previousSameUserTurn,
    recentContextTurns = [],
    assistantReply,
    isFollowupTurn,
  } = params;

  const hasCatalogPoseKeyword = hasMatchedCatalogPoseKeyword(ocPoses, userContent);
  const isChibiOrSticker = spec.framing === 'chibi' || spec.framing === 'sticker_pack';
  const hasExplicitPortrait = spec.framing === 'portrait';

  const canInheritFromContext =
    isFollowupTurn && !hasCatalogPoseKeyword && !isChibiOrSticker && !hasExplicitPortrait;
  const focusCorpus = canInheritFromContext
    ? [
        userContent,
        previousSameUserTurn ?? '',
        ...recentContextTurns.slice(0, 4),
        assistantReply,
      ]
        .filter(Boolean)
        .join('\n')
    : ASSISTANT_EXPLICIT_FOOT_PROMISE_RE.test(assistantReply) &&
        (!spec.nsfw || FOOT_FOCUS_RE.test(userContent)) &&
        !hasCatalogPoseKeyword &&
        !isChibiOrSticker &&
        !hasExplicitPortrait
      ? `${userContent}\n${assistantReply}`
      : userContent;

  return { focusCorpus, hasCatalogPoseKeyword, isChibiOrSticker };
}

interface BodyFocusContext {
  readonly spec: SelfieSkillSpec;
  readonly focusCorpus: string;
  readonly hasCatalogPoseKeyword: boolean;
  readonly isChibiOrSticker: boolean;
  readonly effectiveCostumeHint: string;
}

interface BodyFocusRule {
  readonly id: string;
  readonly soloOnly?: boolean;
  readonly match: (ctx: BodyFocusContext) => boolean;
  readonly apply: (ctx: BodyFocusContext) => SelfieSkillSpec;
}

function buildOutfitAwareLowerSpec(ctx: BodyFocusContext): SelfieSkillSpec {
  const { spec, effectiveCostumeHint } = ctx;
  const combinedCostumeHint = [spec.legwear ?? '', spec.outfit ?? '', effectiveCostumeHint]
    .filter(Boolean)
    .join(', ');
  const { legwearKind, bottomKind } = classifyLowerCostumeTraits(
    spec.legwear ? `${effectiveCostumeHint}, ${spec.legwear}` : combinedCostumeHint,
  );
  const effectiveLegwearKind = spec.legwear
    ? classifyLowerCostumeTraits(spec.legwear).legwearKind
    : legwearKind;

  const action = spec.nsfw
    ? 'lying on back on soft rumpled sheets, m legs, thighs spread wide apart, slender waist, navel, wide hips, hands out of frame, crotch focus, pussy focus, 1.35::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored'
    : effectiveLegwearKind === 'pantyhose'
      ? 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, pantyhose thighs, nylon sheen, slender waist, smooth thighs'
      : effectiveLegwearKind === 'thighhighs'
        ? bottomKind === 'skirt'
          ? 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, zettai ryouiki, skindentation, pleated skirt hem, thighhigh cuffs, slender waist, smooth thighs'
          : 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, thighhigh cuffs, skindentation, slender waist, smooth thighs'
        : 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, slender waist, smooth bare thighs';

  const sentence = spec.nsfw
    ? 'Close-up framing from her slender waist and navel down to her wide-parted mid-thighs filling the frame, showcasing her bare hips and smooth hairless pink pussy with her head, chest, and hands out of frame,'
    : effectiveLegwearKind === 'pantyhose'
      ? 'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing the smooth sheen of her tights-clad hips and thighs in crisp detail with her head, chest, and hands out of frame,'
      : effectiveLegwearKind === 'thighhighs'
        ? 'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing her soft bare thigh skin and symmetrical thighhigh cuffs in crisp detail with her head, chest, and hands out of frame,'
        : 'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing her hips and smooth bare upper thighs in crisp detail with her head, chest, and hands out of frame,';

  return applySimpleFocusDefaults(spec, { framing: 'lower', angle: 'front', action, sentence });
}

const BODY_FOCUS_RULES: readonly BodyFocusRule[] = [
  {
    id: 'nsfw_genital_or_coupling',
    match: ({ spec, focusCorpus, isChibiOrSticker }) =>
      !isChibiOrSticker &&
      Boolean(spec.nsfw) &&
      (PANTIES_ASIDE_RE.test(focusCorpus) ||
        SOLO_MASTURBATION_FOCUS_RE.test(focusCorpus) ||
        SPREAD_PUSSY_FOCUS_RE.test(focusCorpus) ||
        GENITAL_FOCUS_RE.test(focusCorpus) ||
        (Boolean(spec.duo) && DUO_COUPLING_CLOSEUP_RE.test(focusCorpus))),
    apply: ({ spec, focusCorpus }) => enforceGenitalFocusGuardrail(spec, focusCorpus),
  },
  {
    id: 'foot_focus',
    match: ({ focusCorpus, isChibiOrSticker }) => !isChibiOrSticker && FOOT_FOCUS_RE.test(focusCorpus),
    apply: ({ spec, focusCorpus, hasCatalogPoseKeyword }) =>
      enforceFootFocusGuardrail(spec, focusCorpus, {
        hasCatalogPoseKeyword,
        overwriteActionIfMissing: true,
      }),
  },
  {
    id: 'panty_upskirt',
    match: ({ spec, focusCorpus, isChibiOrSticker }) =>
      !isChibiOrSticker &&
      !spec.duo &&
      !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus) &&
      (EXPLICIT_PANTY_NOUN_RE.test(focusCorpus) ||
        (PANTY_UPSKIRT_FOCUS_RE.test(focusCorpus) &&
          (!spec.nsfw || !/(?:色图|涩图|黄图|果照|裸照|下面|小?穴|白虎|批|逼|脱)/iu.test(focusCorpus)))),
    apply: ({ spec, focusCorpus }) => {
      if (!EXPLICIT_PANTY_NOUN_RE.test(focusCorpus) && spec.nsfw) {
        return enforceGenitalFocusGuardrail(spec, focusCorpus);
      }
      return applySimpleFocusDefaults(spec, {
        framing: 'lower',
        angle: 'low',
        action:
          'standing, lifted skirt, wind-lifted pleated skirt hem, hands out of frame, panties focus, hip focus, white lace panties, slender waist, shapely thighs, crease',
        sentence:
          'Low-angle close-up framing with her slender waist at the top edge of the frame down to mid-thighs as her pleated skirt hem lifts slightly to reveal her delicate white lace panties and smooth thighs in crisp detail with hands out of frame,',
      });
    },
  },
  {
    id: 'hip_ass_focus',
    soloOnly: true,
    match: ({ focusCorpus }) => HIP_ASS_FOCUS_RE.test(focusCorpus),
    apply: ({ spec, focusCorpus }) => {
      const forceHeadlessMacro =
        !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus) &&
        EXPLICIT_HEADLESS_LOWER_MACRO_RE.test(focusCorpus);
      if (spec.nsfw && !forceHeadlessMacro) {
        const next: SelfieSkillSpec = {
          ...spec,
          framing: 'full',
          aspect: preferVerticalAspect(spec.aspect),
          pose: 'full_nsfw_p092',
        };
        delete next.action;
        delete next.sentence;
        return next;
      }
      const keepFull = EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus);
      return applySimpleFocusDefaults(spec, {
        framing: keepFull ? 'full' : 'lower',
        ...(keepFull ? { angle: 'three_quarter' as const } : {}),
        action: spec.nsfw
          ? 'from behind, kneeling upright on rumpled sheets, arched lower back, spinal groove, slender waist, wide hips, thighs slightly apart, ass focus, hip focus, bare ass, hands out of frame, 1.15::pussy from behind, pink pussy::, hairless, uncensored'
          : keepFull
            ? 'standing from behind, contrapposto, hip popped, emphasizes hip curve, looking back over shoulder at viewer, playful blush'
            : 'from behind, standing, slight hip tilt, slender waist, ass focus, hip focus, hands out of frame, smooth thighs',
        sentence: spec.nsfw
          ? 'Close-up framing from behind with her slender arched lower back and spinal groove extending cleanly from the top edge of the frame down to her plump bare ass, parted thighs, and glistening hairless pink pussy with hands out of frame,'
          : keepFull
            ? 'Turned away from the camera in a graceful stance that highlights her hips and legs, the girl glances playfully back over her shoulder,'
            : 'Close-up framing from behind with her slender waist extending from the top edge of the frame down across her hips and upper thighs with hands out of frame,',
      });
    },
  },
  {
    id: 'explicit_lower_closeup',
    soloOnly: true,
    match: ({ spec, focusCorpus }) =>
      (EXPLICIT_LOWER_CLOSEUP_RE.test(focusCorpus) || spec.framing === 'lower') &&
      !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus),
    apply: buildOutfitAwareLowerSpec,
  },
  {
    id: 'leg_focus',
    soloOnly: true,
    match: ({ focusCorpus }) => LEG_FOCUS_RE.test(focusCorpus),
    apply: ({ spec }) =>
      applySimpleFocusDefaults(spec, {
        framing: 'full',
        action:
          'sitting gracefully, legs extended to showcase long slender legs, thighs, legs focus, gentle smile, looking at viewer',
        sentence:
          'Seated gracefully with her legs stretched out cleanly in full view, the girl gazes warmly at the camera,',
      }),
  },
  {
    id: 'back_focus',
    soloOnly: true,
    match: ({ focusCorpus }) => BACK_FOCUS_RE.test(focusCorpus),
    apply: ({ spec }) =>
      applySimpleFocusDefaults(spec, {
        framing: 'full',
        angle: 'three_quarter',
        action:
          'from behind, turned away showing smooth back, looking back over shoulder at viewer, hair swept aside, gentle blush',
        sentence:
          'Seen from behind with her hair swept softly to one side, the girl turns her head back over her shoulder toward the camera,',
      }),
  },
  {
    id: 'waist_focus',
    soloOnly: true,
    match: ({ focusCorpus }) => WAIST_FOCUS_RE.test(focusCorpus),
    apply: ({ spec }) =>
      applySimpleFocusDefaults(spec, {
        framing: 'full',
        action:
          'standing, slight hip tilt, midriff focus, navel, slender waist, one hand raised brushing hair, confident blush, looking at viewer',
        sentence:
          'Standing with a subtle curve to highlight her slender waist, the girl glances playfully toward the viewer,',
      }),
  },
];

export function resolveBodyFocusPlan(ctx: BodyFocusContext): SelfieSkillSpec {
  const skipSoloRules =
    Boolean(ctx.spec.duo) ||
    (ctx.hasCatalogPoseKeyword && ctx.spec.framing !== 'lower') ||
    ctx.isChibiOrSticker ||
    ctx.spec.framing === 'portrait';

  for (const rule of BODY_FOCUS_RULES) {
    if (rule.soloOnly && skipSoloRules) continue;
    if (rule.match(ctx)) {
      return rule.apply(ctx);
    }
  }
  return ctx.spec;
}

export function applyDeterministicBodyPartFocus(params: {
  spec: SelfieSkillSpec;
  ocPoses: readonly OcPosePreset[];
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  isFollowupTurn: boolean;
  effectiveCostumeHint?: string;
}): SelfieSkillSpec {
  const { spec, effectiveCostumeHint = '' } = params;
  const { focusCorpus, hasCatalogPoseKeyword, isChibiOrSticker } = buildBodyFocusCorpus(params);
  return resolveBodyFocusPlan({
    spec,
    focusCorpus,
    hasCatalogPoseKeyword,
    isChibiOrSticker,
    effectiveCostumeHint,
  });
}
