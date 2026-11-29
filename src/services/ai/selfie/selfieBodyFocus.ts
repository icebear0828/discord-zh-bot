import type { OcPosePreset } from '../../ocPoseCatalog.js';
import type { SelfieSkillSpec } from './selfieTypesAndDefaults.js';

export const BODY_PART_TRIGGER_NOUN_SOURCE =
  '(?:小?脚丫?子?|玉足|足底|脚心|脚背|脚趾(?:头)?|脚踝|美腿|大长腿|长腿|细腿|白腿|腿照|腿部|大腿(?:根|内侧)|小腿|(?:你的|这双)腿|锁骨|香肩|美背|后背|腰线|小蛮腰|细腰|小肚子|小腹|肚脐(?:眼)?|马甲线|腋下|翘臀|臀部|屁股|美臀|白虎穴|嫩穴|小穴|蜜穴|骚穴|私处|阴部|下体|(?<!审|报|受)批(?!评|判|准|改|发|量|次|注|示|复|阅|文|件|条)|(?:你的)?逼|奶子|酥胸|乳头)';

export const FOOT_FOCUS_RE =
  /(?:小?脚丫?子?|玉足|足底|脚心|脚趾(?:头)?|脚背|足部|踩镜头|足交|没看到脚|脚呢)/u;

export const LEG_FOCUS_RE =
  /(?:美腿|大长腿|长腿|细腿|白腿|腿部|腿照|大腿(?:根|内侧)?|小腿|看腿|拍腿)/u;

export const BACK_FOCUS_RE = /(?:美背|后背|背影|脊背)/u;

export const WAIST_FOCUS_RE = /(?:马甲线|小蛮腰|细腰|腰线|小肚子|小腹|肚脐(?:眼)?)/u;

export const SPREAD_PUSSY_FOCUS_RE =
  /(?:掰开|拨开|扒开|(?:分开|张开)[\p{L}\s，,]{0,6}(?:双?腿|小?穴|嫩穴|私处|批|逼|露)|(?:把|双|两)?腿[\p{L}]{0,2}(?:张开|分开|掰开)|M字(?:开腿|腿)|露(?:出)?(?:小?穴|嫩穴|白虎穴?|私处|阴部|批|逼))/iu;

export const GENITAL_FOCUS_RE =
  /(?:白虎(?!姬)|白虎穴|嫩穴|小穴|蜜穴|骚穴|私处|阴部|下体|(?<!审|报|受)批(?!评|判|准|改|发|量|次|注|示|复|阅|文|件|条)|(?:看|拍|露)[\p{L}]{0,4}逼|没看到(?:批|逼|穴|下面|下半身)|没有(?:批|逼|穴|下半身)|没(?:批|逼)|(?:下半身|下面|批|逼|小?穴)呢)/iu;

export const HIP_ASS_FOCUS_RE = /(?:翘臀|臀部|屁股|美臀|后庭)/u;

const EXPLICIT_BAREFOOT_FOR_FEET_RE =
  /(?:光着?脚|赤足|裸足|不穿袜|没穿袜|光溜溜的小脚|脱掉?[\p{L}]{0,4}袜)/u;

const KEEP_SOCKS_FOR_FEET_RE =
  /(?:穿着|留着|保留)(?:这双|那双)?(?:袜子|过膝袜|长筒袜|丝袜)/u;

const ASSISTANT_EXPLICIT_FOOT_PROMISE_RE =
  /(?:专门|特意|对准|特写|怼到镜头|摆在镜头)[\p{L}\s]{0,12}(?:小?脚丫?子?|玉足|足底|脚心|脚趾)/u;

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
  const next: SelfieSkillSpec = {
    ...spec,
    framing: 'full',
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
    return next;
  }

  delete next.pose;
  next.angle = next.angle ?? 'front';

  if (SPREAD_PUSSY_FOCUS_RE.test(focusCorpus)) {
    next.action =
      'lying on back on soft bed, legs spread wide, m legs, knees bent apart, spreading own pussy with fingers, open pussy, pink pussy, hairless, pussy focus, uncensored, lower body focus, heavy blush, parted lips, misty eyes, looking at viewer';
    next.sentence =
      'Reclining back on soft sheets with both legs parted wide toward the camera, the blushing girl gently uses her fingers to part and present her smooth hairless pink pussy clearly in full view,';
  } else {
    next.action =
      'sitting on soft bed, leaning back on hands, m legs, legs spread apart, bottomless, open pussy, pink pussy, hairless, pussy focus, uncensored, heavy blush, shy alluring gaze, looking at viewer';
    next.sentence =
      'Seated leaning back on soft bedding with her knees parted open toward the camera, the blushing girl clearly reveals her smooth hairless pink pussy and slender legs from head to toe,';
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
}): SelfieSkillSpec {
  const { spec } = params;
  const { focusCorpus, hasCatalogPoseKeyword, isChibiOrSticker } = buildBodyFocusCorpus(params);

  if (
    !isChibiOrSticker &&
    spec.nsfw &&
    (SPREAD_PUSSY_FOCUS_RE.test(focusCorpus) || GENITAL_FOCUS_RE.test(focusCorpus))
  ) {
    return enforceGenitalFocusGuardrail(spec, focusCorpus);
  }

  if (!isChibiOrSticker && FOOT_FOCUS_RE.test(focusCorpus)) {
    return enforceFootFocusGuardrail(spec, focusCorpus, {
      hasCatalogPoseKeyword,
      overwriteActionIfMissing: true,
    });
  }

  if (spec.duo || hasCatalogPoseKeyword || isChibiOrSticker || spec.framing === 'portrait') {
    return spec;
  }

  if (HIP_ASS_FOCUS_RE.test(focusCorpus)) {
    const next: SelfieSkillSpec = {
      ...spec,
      framing: 'full',
      aspect: spec.aspect && spec.aspect !== '1:1' ? spec.aspect : '2:3',
      angle: spec.angle ?? 'three_quarter',
    };
    delete next.pose;
    if (!next.action) {
      next.action = next.nsfw
        ? 'on all fours on bed, top-down bottom-up, arched back, ass up, presenting ass, bare ass, pussy from behind, hairless, uncensored, looking back over shoulder at viewer, heavy blush'
        : 'standing from behind, contrapposto, hip popped, emphasizes hip curve, looking back over shoulder at viewer, playful blush';
    }
    if (!next.sentence) {
      next.sentence = next.nsfw
        ? 'Kneeling on soft sheets with her back deeply arched and hips raised toward the camera, the blushing girl glances back over her shoulder presenting her bare hips and hairless pussy from behind,'
        : 'Turned away from the camera in a graceful stance that highlights her hips and legs, the girl glances playfully back over her shoulder,';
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
