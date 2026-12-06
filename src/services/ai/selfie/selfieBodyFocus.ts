import type { OcCameraAngle, OcPosePreset } from '../../ocPoseCatalog.js';
import {
  classifyLowerCostumeTraits,
  type LowerPantyMode,
} from './selfieLowerBodyCropper.js';
import type { SelfieSkillSpec } from './selfieTypesAndDefaults.js';

export const BODY_PART_TRIGGER_NOUN_SOURCE =
  '(?:小?脚丫?子?|玉足|足底|脚心|脚背|脚趾(?:头)?|脚踝|美腿|大长腿|长腿|细腿|白腿|腿照|腿部|大腿(?:根|内侧)|腿根|小腿|(?:你的|这双)腿|下半身|绝对领域|袜口|裙底|胖次|内裤|底裤|丁字裤|锁骨|香肩|美背|后背|腰线|小蛮腰|细腰|小肚子|小腹|肚脐(?:眼)?|马甲线|腋下|翘臀|臀部|屁股|美臀|结合处|交合处|白虎穴|嫩穴|小穴|蜜穴|骚穴|私处|阴部|下体|(?<!审|报|受)批(?!评|判|准|改|发|量|次|注|示|复|阅|文|件|条)|(?:你的)?逼|奶子|酥胸|乳头|自慰|手扣|掰开扣|扣逼|抠逼|扣穴|抠穴|揉(?:小)?豆豆|M掰开手扣|M字?(?:开)?腿)';

export const FOOT_FOCUS_RE =
  /(?:小?脚丫?子?|玉足|足底|脚心|脚趾(?:头)?|脚背|足部|踩镜头|足交|没看到脚|脚呢)/u;

export const LEG_FOCUS_RE =
  /(?:美腿|大长腿|长腿|细腿|白腿|腿部|腿照|大腿(?:根|内侧)?|小腿|看腿|拍腿)/u;

export const BACK_FOCUS_RE = /(?:美背|后背|背影|脊背)/u;

export const WAIST_FOCUS_RE = /(?:马甲线|小蛮腰|细腰|腰线|小肚子|小腹|肚脐(?:眼)?)/u;

export const PANTIES_ASIDE_RE =
  /(?:(?:拨开|扒开|拉开|撩开|勾开)[\p{L}\s，,的]{0,6}(?:内裤|胖次|底裤|丁字裤)|(?:把|将)?(?:内裤|胖次|底裤|丁字裤)[\p{L}\s，,]{0,6}(?:拨到?一?边|扒到?一?边|拨开|扒开|拉开))/iu;

export const EXPLICIT_PANTY_NOUN_RE =
  /(?:胖次|(?<!不穿|没穿|脱掉?|扒下?|褪下?)内裤|底裤|丁字裤|三角裤)/iu;

export const PANTY_UPSKIRT_FOCUS_RE =
  /(?:胖次|(?<!不穿|没穿|脱掉?|扒下?|褪下?)内裤|底裤|丁字裤|三角裤|裙底|掀(?:开|起)?[\p{L}]{0,4}裙)/iu;

export const SPREAD_PUSSY_FOCUS_RE =
  /(?:(?<!内裤|胖次)(?:掰开|拨开|扒开)(?![\p{L}]{0,3}(?:内裤|胖次|底裤|丁字裤))|(?:分开|张开)[\p{L}\s，,]{0,6}(?:双?腿|小?穴|嫩穴|私处|批|逼|露)|(?:把|双|两)?腿[\p{L}]{0,2}(?:张开|分开|掰开)|M字?(?:开腿|腿)[\p{L}\s，,]{0,4}(?:掰开|拨开|扒开)|露(?:出)?(?:小?穴|嫩穴|白虎穴?|私处|阴部|批|逼))/iu;

export const SOLO_MASTURBATION_FOCUS_RE =
  /(?:自慰|手扣|掰开手扣|掰开扣|边掰边扣|单手掰单手扣|扣逼|抠逼|扣穴|抠穴|扣湿|扣出水|揉(?:小)?豆豆|揉阴蒂|摸豆豆|摸下面|(?:手指|指尖)[\p{L}\s，,]{0,6}(?:插进|探入|伸进|抽插|扣|抠|弄)|自己[\p{L}]{0,3}(?:扣|抠|摸|弄))/iu;

export const GENITAL_FOCUS_RE =
  /(?:白虎(?!姬)|白虎穴|嫩穴|小穴|蜜穴|骚穴|私处|阴部|下体|(?<!审|报|受)批(?!评|判|准|改|发|量|次|注|示|复|阅|文|件|条)|(?:看|拍|露)[\p{L}]{0,4}逼|没看到(?:批|逼|穴|下面|下半身)|没有(?:批|逼|穴|下半身)|没(?:批|逼)|(?:下半身|下面|批|逼|小?穴)呢|衣服怎么穿上了|怎么(?:又|还)?穿(?:上|着)?衣服|M字?(?:开腿|腿))/iu;

export const EXPLICIT_HEADLESS_LOWER_MACRO_RE =
  /(?:局部微距|微距特写|(?:只拍|只要|光拍|仅拍)(?:下半身|下面|腿根|私处|小?穴|批|逼)|不(?:要|用|准)?(?:拍脸|露脸|看脸|拍头))/iu;

export const DUO_COUPLING_CLOSEUP_RE =
  /(?:交合处|结合处|连在一起的地方|吞进去(?:的地方|的样子)?|(?:插入|抽插|顶进)[\p{L}\s，,的]{0,8}(?:特写|近景|地方|样子))/iu;

export const HIP_ASS_FOCUS_RE = /(?:翘臀|臀部|屁股|美臀|后庭)/u;

export const EXPLICIT_LOWER_CLOSEUP_RE =
  /(?:(?:下半身|下面|胯部|腿根|大腿(?:根|内侧)?|绝对领域|袜口|勒肉|丝袜|黑丝|白丝|裙摆|裙底|胖次|内裤|底裤|丁字裤|私处|小?穴|白虎穴?|嫩穴|蜜穴|批|逼|屁股|翘臀|美臀|结合处|交合处|插入)[\p{L}\s，,的]{0,8}(?:特写(?:照)?|近照|近景|微距|怼近)|(?:特写(?:照)?|近距离|怼近|拉近)[\p{L}\s，,的]{0,10}(?:下半身|下面|胯部|大腿|绝对领域|袜口|丝袜|黑丝|白丝|裙底|胖次|内裤|私处|小?穴|白虎|批|逼|屁股|翘臀|结合处|交合处)|(?:看看|看下|拍|发|来)(?:一?张|一下)?(?:你的|我们)?(?:下半身|绝对领域|大腿根|大腿内侧|裙底|胖次|内裤|底裤|丁字裤|交合处|结合处))/iu;

const EXPLICIT_FULL_BODY_OVERRIDE_RE = /(?:全身|立绘|从头到脚)/u;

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

export function enforceFootFocusGuardrail(
  spec: SelfieSkillSpec,
  focusCorpus: string,
  options?: { hasCatalogPoseKeyword?: boolean; overwriteActionIfMissing?: boolean },
): SelfieSkillSpec {
  const next: SelfieSkillSpec = {
    ...spec,
    framing: 'full',
    aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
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
    next.legwear = 'bare legs, barefoot, no socks, no shoes';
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
    aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
  };

  if (
    next.legwear &&
    /\b(?:pantyhose|tights)\b/i.test(next.legwear) &&
    !/\b(?:torn|ripped|crotchless|open\s+crotch)\b/i.test(next.legwear)
  ) {
    next.legwear = `open crotch, torn ${next.legwear}`;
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
  // Route into curated full-character foreshortened poses in `BUILTIN_OC_POSES` so her blushing face,
  // silver hair, bare breasts, AND wide-open foreground pussy are rendered together at full beauty!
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

  if (
    !isChibiOrSticker &&
    spec.nsfw &&
    (PANTIES_ASIDE_RE.test(focusCorpus) ||
      SOLO_MASTURBATION_FOCUS_RE.test(focusCorpus) ||
      SPREAD_PUSSY_FOCUS_RE.test(focusCorpus) ||
      GENITAL_FOCUS_RE.test(focusCorpus) ||
      (spec.duo && DUO_COUPLING_CLOSEUP_RE.test(focusCorpus)))
  ) {
    return enforceGenitalFocusGuardrail(spec, focusCorpus);
  }

  if (!isChibiOrSticker && FOOT_FOCUS_RE.test(focusCorpus)) {
    return enforceFootFocusGuardrail(spec, focusCorpus, {
      hasCatalogPoseKeyword,
      overwriteActionIfMissing: true,
    });
  }

  if (
    !isChibiOrSticker &&
    !spec.duo &&
    !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus) &&
    (EXPLICIT_PANTY_NOUN_RE.test(focusCorpus) ||
      (PANTY_UPSKIRT_FOCUS_RE.test(focusCorpus) &&
        (!spec.nsfw || !/(?:色图|涩图|黄图|果照|裸照|下面|小?穴|白虎|批|逼|脱)/iu.test(focusCorpus))))
  ) {
    if (!EXPLICIT_PANTY_NOUN_RE.test(focusCorpus) && spec.nsfw) {
      return enforceGenitalFocusGuardrail(spec, focusCorpus);
    }
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'lower',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
      angle: spec.angle ?? 'low',
    };
    delete next.pose;
    if (!next.action) {
      next.action =
        'standing, lifted skirt, wind-lifted pleated skirt hem, hands out of frame, panties focus, hip focus, white lace panties, slender waist, shapely thighs, crease';
    }
    if (!next.sentence) {
      next.sentence =
        'Low-angle close-up framing with her slender waist at the top edge of the frame down to mid-thighs as her pleated skirt hem lifts slightly to reveal her delicate white lace panties and smooth thighs in crisp detail with hands out of frame,';
    }
    return next;
  }

  if (spec.duo || (hasCatalogPoseKeyword && spec.framing !== 'lower') || isChibiOrSticker || spec.framing === 'portrait') {
    return spec;
  }

  if (HIP_ASS_FOCUS_RE.test(focusCorpus)) {
    const forceHeadlessMacro =
      !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus) &&
      EXPLICIT_HEADLESS_LOWER_MACRO_RE.test(focusCorpus);
    if (spec.nsfw && !forceHeadlessMacro) {
      const next: SelfieSkillSpec = {
        ...spec,
        framing: 'full',
        aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
        pose: 'full_nsfw_p092',
      };
      delete next.action;
      delete next.sentence;
      return next;
    }
    const keepFull = EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus);
    const next: SelfieSkillSpec = {
      ...spec,
      framing: keepFull ? 'full' : 'lower',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
      ...(keepFull ? { angle: spec.angle ?? 'three_quarter' } : spec.angle ? { angle: spec.angle } : {}),
    };
    delete next.pose;
    if (!next.action) {
      next.action = next.nsfw
        ? 'from behind, kneeling upright on rumpled sheets, arched lower back, spinal groove, slender waist, wide hips, thighs slightly apart, ass focus, hip focus, bare ass, hands out of frame, 1.15::pussy from behind, pink pussy::, hairless, uncensored'
        : keepFull
          ? 'standing from behind, contrapposto, hip popped, emphasizes hip curve, looking back over shoulder at viewer, playful blush'
          : 'from behind, standing, slight hip tilt, slender waist, ass focus, hip focus, hands out of frame, smooth thighs';
    }
    if (!next.sentence) {
      next.sentence = next.nsfw
        ? 'Close-up framing from behind with her slender arched lower back and spinal groove extending cleanly from the top edge of the frame down to her plump bare ass, parted thighs, and glistening hairless pink pussy with hands out of frame,'
        : keepFull
          ? 'Turned away from the camera in a graceful stance that highlights her hips and legs, the girl glances playfully back over her shoulder,'
          : 'Close-up framing from behind with her slender waist extending from the top edge of the frame down across her hips and upper thighs with hands out of frame,';
    }
    return next;
  }

  if (
    (EXPLICIT_LOWER_CLOSEUP_RE.test(focusCorpus) || spec.framing === 'lower') &&
    !EXPLICIT_FULL_BODY_OVERRIDE_RE.test(focusCorpus)
  ) {
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'lower',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
      angle: spec.angle ?? 'front',
    };
    delete next.pose;
    const combinedCostumeHint = [next.legwear ?? '', next.outfit ?? '', effectiveCostumeHint]
      .filter(Boolean)
      .join(', ');
    const { legwearKind, bottomKind } = classifyLowerCostumeTraits(
      next.legwear ? `${effectiveCostumeHint}, ${next.legwear}` : combinedCostumeHint,
    );
    const effectiveLegwearKind = next.legwear
      ? classifyLowerCostumeTraits(next.legwear).legwearKind
      : legwearKind;

    if (!next.action) {
      if (next.nsfw) {
        next.action =
          'lying on back on soft rumpled sheets, m legs, thighs spread wide apart, slender waist, navel, wide hips, hands out of frame, crotch focus, pussy focus, 1.35::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      } else if (effectiveLegwearKind === 'pantyhose') {
        next.action =
          'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, pantyhose thighs, nylon sheen, slender waist, smooth thighs';
      } else if (effectiveLegwearKind === 'thighhighs') {
        next.action =
          bottomKind === 'skirt'
            ? 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, zettai ryouiki, skindentation, pleated skirt hem, thighhigh cuffs, slender waist, smooth thighs'
            : 'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, thighhigh cuffs, skindentation, slender waist, smooth thighs';
      } else {
        next.action =
          'standing, contrapposto, slight hip tilt, hands out of frame, hip focus, slender waist, smooth bare thighs';
      }
    }
    if (!next.sentence) {
      if (next.nsfw) {
        next.sentence =
          'Close-up framing from her slender waist and navel down to her wide-parted mid-thighs filling the frame, showcasing her bare hips and smooth hairless pink pussy with her head, chest, and hands out of frame,';
      } else if (effectiveLegwearKind === 'pantyhose') {
        next.sentence =
          'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing the smooth sheen of her tights-clad hips and thighs in crisp detail with her head, chest, and hands out of frame,';
      } else if (effectiveLegwearKind === 'thighhighs') {
        next.sentence =
          'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing her soft bare thigh skin and symmetrical thighhigh cuffs in crisp detail with her head, chest, and hands out of frame,';
      } else {
        next.sentence =
          'Close-up framing from her slender waist down to mid-thighs filling the frame, showcasing her hips and smooth bare upper thighs in crisp detail with her head, chest, and hands out of frame,';
      }
    }
    return next;
  }

  if (LEG_FOCUS_RE.test(focusCorpus)) {
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'full',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
    };
    delete next.pose;
    if (!next.action) {
      next.action =
        'sitting gracefully, legs extended to showcase long slender legs, thighs, legs focus, gentle smile, looking at viewer';
    }
    if (!next.sentence) {
      next.sentence =
        'Seated gracefully with her legs stretched out cleanly in full view, the girl gazes warmly at the camera,';
    }
    return next;
  }

  if (BACK_FOCUS_RE.test(focusCorpus)) {
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'full',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
      angle: spec.angle ?? 'three_quarter',
    };
    delete next.pose;
    if (!next.action) {
      next.action =
        'from behind, turned away showing smooth back, looking back over shoulder at viewer, hair swept aside, gentle blush';
    }
    if (!next.sentence) {
      next.sentence =
        'Seen from behind with her hair swept softly to one side, the girl turns her head back over her shoulder toward the camera,';
    }
    return next;
  }

  if (WAIST_FOCUS_RE.test(focusCorpus)) {
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'full',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
    };
    delete next.pose;
    if (!next.action) {
      next.action =
        'standing, slight hip tilt, midriff focus, navel, slender waist, one hand raised brushing hair, confident blush, looking at viewer';
    }
    if (!next.sentence) {
      next.sentence =
        'Standing with a subtle curve to highlight her slender waist, the girl glances playfully toward the viewer,';
    }
    return next;
  }

  return spec;
}
