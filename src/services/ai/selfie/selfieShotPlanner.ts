import type { ImageAspectRatio } from '../../../config/defaults.js';
import { BUILTIN_OC_POSES, type OcPosePreset } from '../../ocPoseCatalog.js';
import { LlmError, type LlmClient, type LlmUsage } from '../../llmClient.js';
import { isSafetyRefusalReply } from '../aiSafetyAndTokens.js';
import {
  BACK_FOCUS_RE,
  buildBodyFocusCorpus,
  DUO_COUPLING_CLOSEUP_RE,
  enforceFootFocusGuardrail,
  enforceGenitalFocusGuardrail,
  FOOT_FOCUS_RE,
  GENITAL_FOCUS_RE,
  hasMatchedCatalogPoseKeyword,
  HIP_ASS_FOCUS_RE,
  LEG_FOCUS_RE,
  PANTIES_ASIDE_RE,
  PANTY_UPSKIRT_FOCUS_RE,
  SOLO_MASTURBATION_FOCUS_RE,
  SPREAD_PUSSY_FOCUS_RE,
  WAIST_FOCUS_RE,
} from './selfieBodyFocus.js';
import { listOcOutfits } from './selfieOutfitsAndOotd.js';
import { compileOcSelfiePrompt } from './selfiePromptCompiler.js';
import { sanitizeFieldTags } from './selfieTagParser.js';
import {
  hasExplicitNonFullFramingRequest,
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
  isFollowupOrGenericRetryTurn,
} from './selfieTurnInference.js';
import {
  isRecord,
  normalizeCameraAngle,
  VALID_ASPECTS,
  type AiOcProfile,
  type CompiledOcSelfiePrompt,
  type OcOutfitPreset,
  type OcSelfieFraming,
  type SelfieSkillSpec,
} from './selfieTypesAndDefaults.js';

const EXTRA_CUSTOM_PROP_CUE_RE =
  /(?:吃|喝|拿|端|啃|咬|舔|弹|玩|写|画|撑|骑|戴着|手里|口中|拿着|抱着(?!你|我|自己|双膝|单膝|头|胸))/u;

const GENERIC_FILLER_STRIP_RE =
  /(?:小姬|白虎姬|白毛姬|帮我|给我|让我|请|麻烦|再|重新|重拍|补拍|再来|换个|换一?[套双条身]|换上?|穿上?|套上?|脱掉?|扒下?|褪下?|露出?|伸出?|掰开|拨开|扒开|张开|分开|无图言屌|无图言吊|无图无真相|图来|搞快点|快发|速度|发来|发我|来看看|看一眼|看看|看下|瞅瞅|瞧瞧|欣赏下?|想看|要看|求看|自拍|合照|情侣照|双人照|单人照|私房照|福利照|福利图|床照|全身照|半身照|特写照|大头照|穿搭照|生活照|近照|美照|靓照|果照|裸照|涩图|色图|黄图|无码图|无码大图|内衣照|泳装照|女仆照|兔女郎照|照片|写真|立绘|表情包|四格|漫画|图片|图呢|照片呢|图|照|全裸|半裸|裸体|脱光|脱衣|一丝不挂|光着|不穿|露奶|露点|露胸|露乳|露逼|露穴|白虎穴?|小穴|嫩穴|蜜穴|骚穴|阴部|下体|下半身|私处|批|逼|翘臀|臀部|屁股|做爱|自慰|内射|口交|乳交|情趣内衣|透视装|真空上阵|掀裙|走光|擦边|色一点|涩一点|更色|更涩|来点刺激|陪睡|抱着睡|黑丝|白丝|肉丝|灰丝|网袜|渔网袜|丝袜|吊带袜|过膝袜|连裤袜|长筒袜|光脚|赤足|裸足|高跟鞋?|袜子|鞋袜|水手服|jk|校服|学院制服|女仆装?|兔女郎|泳装|泳衣|比基尼|死库水|旗袍|护士服?|ol装?|职业装|包臀裙|体操服|运动服|瑜伽裤|巫女服?|修女服?|晚礼服|礼服裙|睡衣|睡裙|居家服|洋装|夏装|和服|振袖|毛衣|皮裙|百褶裙|吊带裙|衬衫|男友衬衫|猫娘装?|新衣服|别的衣服|衣服|穿搭|造型|风格|角度|姿势|动作|全身|半身|上半身|俯拍|仰拍|侧拍|正脸|正面|侧面|从上往下|从下往上|水彩|厚涂|油画|岩彩|金箔|海报|平面|q版|二头身|双人|单人|r18|nsfw|大尺度|无码|尺度大|发|拍|生|出|画|来|赏|给|晒|求|整|看|有没有|卧室|床上|被窝|浴室|教室|海边|咖啡厅?|阳台|一?[张套幅份组个点次些下]|好不好|行不行|别急|快点|你|我|的|了|吧|呀|啊|呢|嘛|哦|么|吗|就|行|在|用|把|和|跟|配|成|上|下|这|那|套|双|条|件|身|\p{P}|\s)+/giu;

const PLANNER_SYSTEM_PROMPT = [
  'You are a technical NovelAI V5 shot-composition compiler. Convert the requested photo/pose/focus into a single raw JSON object (no markdown, no explanation).',
  'Schema:',
  '{"framing":"portrait|upper|full|chibi","aspect":"2:3|3:2|1:1|9:16|16:9","angle":"front|three_quarter|high|low|side","action":"english danbooru tags","partnerAction":"optional duo tags","scene":"english background and lighting tags","sentence":"one concise natural English sentence ending with a comma","barefoot":false,"stripShoes":false}',
  'Rules:',
  '1. Default to "upper" (cowboy shot, 2:3 vertical) for casual selfies, table/cafe props, and intimate interaction so the face and expression are crisp and detailed; use "full" (2:3) when showcasing outfits, legwear, shoes, feet, or full-body standing/crouching poses; use "portrait" only for explicit headshots.',
  '2. For feet focus requests, include Danbooru tags such as "feet focus, soles, toes, presenting feet, foreshortening" in "action", set "barefoot": true unless stockings are active, and set "stripShoes": true if stockings should stay on without shoes.',
  '3. Put ONLY pose, gesture, expression, gaze, held objects, and camera interaction in "action" and "sentence". NEVER repeat hair color, eye color, or clothing descriptions (character appearance and outfit are injected separately).',
  '4. "sentence" MUST contain zero double-quote characters inside and MUST end with a trailing comma.',
].join('\n');

function extractRemainingSpecificCue(text: string, oc?: AiOcProfile): string {
  let stripped = text.trim();
  if (!stripped) return '';
  if (oc) {
    const kws = listOcOutfits(oc)
      .flatMap((o) => o.keywordsZh ?? [])
      .filter((k) => k.trim().length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const kw of kws) {
      stripped = stripped.replaceAll(kw, ' ');
      stripped = stripped.replaceAll(kw.toLowerCase(), ' ');
    }
  }
  return stripped.replace(GENERIC_FILLER_STRIP_RE, '').trim();
}

export function shouldRunSidecarShotPlanner(params: {
  baseSpec: SelfieSkillSpec;
  oc?: AiOcProfile;
  ocPoses?: readonly OcPosePreset[];
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  isFollowupTurn?: boolean;
  autoChannelMode?: boolean;
}): boolean {
  const {
    baseSpec,
    oc,
    ocPoses = BUILTIN_OC_POSES,
    userContent,
    previousSameUserTurn,
    recentContextTurns = [],
    assistantReply,
    isFollowupTurn = false,
    autoChannelMode = false,
  } = params;

  if (baseSpec.framing === 'sticker_pack') {
    return false;
  }
  if (baseSpec.framing === 'lower' && !EXTRA_CUSTOM_PROP_CUE_RE.test(userContent)) {
    return false;
  }
  if (
    autoChannelMode &&
    !hasExplicitSelfieRequest(userContent, previousSameUserTurn, recentContextTurns)
  ) {
    return false;
  }

  const { focusCorpus, hasCatalogPoseKeyword, isChibiOrSticker } = buildBodyFocusCorpus({
    spec: baseSpec,
    ocPoses,
    userContent,
    previousSameUserTurn,
    recentContextTurns,
    assistantReply,
    isFollowupTurn,
  });

  if (
    !isChibiOrSticker &&
    baseSpec.nsfw &&
    (PANTIES_ASIDE_RE.test(focusCorpus) ||
      PANTY_UPSKIRT_FOCUS_RE.test(focusCorpus) ||
      SOLO_MASTURBATION_FOCUS_RE.test(focusCorpus) ||
      SPREAD_PUSSY_FOCUS_RE.test(focusCorpus) ||
      GENITAL_FOCUS_RE.test(focusCorpus) ||
      DUO_COUPLING_CLOSEUP_RE.test(focusCorpus) ||
      HIP_ASS_FOCUS_RE.test(focusCorpus)) &&
    !EXTRA_CUSTOM_PROP_CUE_RE.test(userContent)
  ) {
    return false;
  }

  if (
    !isChibiOrSticker &&
    (FOOT_FOCUS_RE.test(focusCorpus) ||
      LEG_FOCUS_RE.test(focusCorpus) ||
      BACK_FOCUS_RE.test(focusCorpus) ||
      WAIST_FOCUS_RE.test(focusCorpus))
  ) {
    return true;
  }

  if (hasCatalogPoseKeyword && !EXTRA_CUSTOM_PROP_CUE_RE.test(userContent)) {
    return false;
  }

  if (extractRemainingSpecificCue(userContent, oc).length >= 2) {
    return true;
  }

  if (
    isFollowupTurn &&
    previousSameUserTurn?.trim() &&
    !hasMatchedCatalogPoseKeyword(ocPoses, previousSameUserTurn) &&
    extractRemainingSpecificCue(previousSameUserTurn, oc).length >= 2
  ) {
    return true;
  }

  return false;
}

function parsePlannedShotJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parsePlannerFraming(raw: unknown): OcSelfieFraming | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v === 'portrait' || v === 'close_up' || v === 'closeup') return 'portrait';
  if (v === 'upper' || v === 'upper_body' || v === 'cowboy_shot') return 'upper';
  if (v === 'lower' || v === 'lower_body') return 'lower';
  if (v === 'full' || v === 'full_body' || v === 'fullbody') return 'full';
  if (v === 'chibi') return 'chibi';
  return undefined;
}

export async function planSpecificSelfieShot(params: {
  llmClient: LlmClient;
  model: string;
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  ocPoses?: readonly OcPosePreset[];
  baseSpec: SelfieSkillSpec;
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  isFollowupTurn?: boolean;
  sanitizePlannerText?: (raw: string) => string;
}): Promise<{ spec: SelfieSkillSpec; usage?: LlmUsage }> {
  const {
    llmClient,
    model,
    oc,
    activeOutfit,
    ocPoses = BUILTIN_OC_POSES,
    baseSpec,
    userContent,
    previousSameUserTurn,
    recentContextTurns = [],
    assistantReply,
    isFollowupTurn = false,
    sanitizePlannerText = (raw: string) => raw,
  } = params;

  const { focusCorpus, hasCatalogPoseKeyword } = buildBodyFocusCorpus({
    spec: baseSpec,
    ocPoses,
    userContent,
    previousSameUserTurn,
    recentContextTurns,
    assistantReply,
    isFollowupTurn,
  });

  const recentLines = recentContextTurns
    .slice(0, 3)
    .reverse()
    .map((line, i) => `Turn-${i + 1}: ${sanitizePlannerText(line).replace(/\s+/g, ' ').slice(0, 160)}`);
  const userPrompt = [
    `Outfit summary: ${activeOutfit?.summaryZh ?? oc.visualSummaryZh}`,
    `Active legwear override: ${baseSpec.legwear ?? 'outfit default'}`,
    `Mode: duo=${Boolean(baseSpec.duo)}, nsfw=${Boolean(baseSpec.nsfw)}`,
    ...(recentLines.length > 0 ? [`Recent context:\n${recentLines.join('\n')}`] : []),
    `User request: ${sanitizePlannerText(userContent).trim()}`,
    `Character reply: ${sanitizePlannerText(assistantReply).trim().slice(0, 260)}`,
  ].join('\n');

  let rawContent = '';
  let usage: LlmUsage | undefined;
  try {
    const res = await llmClient.chat({
      model,
      messages: [
        { role: 'system', content: PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      maxTokens: 1024,
      timeoutMs: 18_000,
      maxRetries: 1,
      maxRefusalRetries: 0,
      isRefusalContent: (raw) => isSafetyRefusalReply(raw),
    });
    rawContent = res.content;
    usage = res.usage;
  } catch (err) {
    const errUsage = err instanceof LlmError ? err.usage : undefined;
    const msg = err instanceof Error ? err.message.slice(0, 160) : String(err);
    console.info(`[ai:selfie_planner_fallback] reason=llm_error msg=${msg}`);
    return { spec: baseSpec, ...(errUsage ? { usage: errUsage } : {}) };
  }

  const parsed = parsePlannedShotJson(rawContent);
  if (!parsed) {
    console.info('[ai:selfie_planner_fallback] reason=invalid_json');
    return { spec: baseSpec, ...(usage ? { usage } : {}) };
  }

  const stripExplicit = !baseSpec.nsfw;
  const plannedFraming = parsePlannerFraming(parsed['framing']);
  const rawAspect = typeof parsed['aspect'] === 'string' ? parsed['aspect'].trim() : '';
  const plannedAspect = VALID_ASPECTS.has(rawAspect) ? (rawAspect as ImageAspectRatio) : undefined;
  const plannedAngle = normalizeCameraAngle(parsed['angle']);
  const plannedAction =
    typeof parsed['action'] === 'string'
      ? sanitizeFieldTags(parsed['action'].slice(0, 420), stripExplicit)
      : '';
  const plannedPartnerAction =
    baseSpec.duo && typeof parsed['partnerAction'] === 'string'
      ? sanitizeFieldTags(parsed['partnerAction'].slice(0, 420), stripExplicit)
      : '';
  const plannedScene =
    typeof parsed['scene'] === 'string'
      ? sanitizeFieldTags(parsed['scene'].slice(0, 320), stripExplicit)
      : '';
  const rawSentence =
    typeof parsed['sentence'] === 'string'
      ? parsed['sentence'].replace(/"/g, '').replace(/\s+/g, ' ').trim().slice(0, 360)
      : '';
  const plannedSentence = rawSentence ? `${rawSentence.replace(/[,。.]$/, '').trim()},` : '';

  const allowNonFullFraming = hasExplicitNonFullFramingRequest(userContent);
  const lockedFullByBase = baseSpec.framing === 'full' && !allowNonFullFraming;
  const lockedLowerByBase = baseSpec.framing === 'lower';
  const resolvedFraming: OcSelfieFraming =
    baseSpec.framing === 'chibi'
      ? 'chibi'
      : lockedLowerByBase
        ? 'lower'
        : lockedFullByBase
          ? 'full'
          : plannedFraming === 'portrait' && !allowNonFullFraming
            ? (baseSpec.framing ?? 'upper')
            : (plannedFraming ?? baseSpec.framing ?? 'upper');
  const merged: SelfieSkillSpec = {
    ...baseSpec,
    framing: resolvedFraming,
    ...(plannedAspect
      ? {
          aspect:
            !allowNonFullFraming && plannedAspect !== '2:3' && plannedAspect !== '9:16'
              ? '2:3'
              : plannedAspect,
        }
      : {}),
    ...(plannedAngle ? { angle: plannedAngle } : {}),
    ...(plannedAction ? { action: plannedAction } : {}),
    ...(plannedPartnerAction ? { partnerAction: plannedPartnerAction } : {}),
    ...(plannedScene ? { scene: plannedScene } : {}),
    ...(plannedSentence ? { sentence: plannedSentence } : {}),
  };
  if (merged.action && !merged.duo) {
    delete merged.pose;
  }
  if (parsed['stripShoes'] === true && !merged.barefoot) {
    merged.stripShoes = true;
  }
  if (parsed['barefoot'] === true && !baseSpec.legwear) {
    merged.barefoot = true;
    merged.legwear = 'bare legs, barefoot, no socks, no shoes';
  }
  if (merged.framing === 'full' && (!plannedAspect || merged.aspect === '1:1')) {
    merged.aspect = '2:3';
  }

  if (
    baseSpec.nsfw &&
    (SPREAD_PUSSY_FOCUS_RE.test(focusCorpus) || GENITAL_FOCUS_RE.test(focusCorpus))
  ) {
    return {
      spec: enforceGenitalFocusGuardrail(merged, focusCorpus),
      ...(usage ? { usage } : {}),
    };
  }
  if (FOOT_FOCUS_RE.test(focusCorpus)) {
    return {
      spec: enforceFootFocusGuardrail(merged, focusCorpus, {
        hasCatalogPoseKeyword,
        overwriteActionIfMissing: true,
      }),
      ...(usage ? { usage } : {}),
    };
  }
  if (LEG_FOCUS_RE.test(focusCorpus) || BACK_FOCUS_RE.test(focusCorpus)) {
    merged.framing = 'full';
    if (!merged.aspect || merged.aspect === '1:1') merged.aspect = '2:3';
  }

  return { spec: merged, ...(usage ? { usage } : {}) };
}

export async function resolveTurnSelfiePromptOp(params: {
  llmClient: LlmClient;
  model: string;
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  poses: readonly OcPosePreset[];
  extractedTagSpec: SelfieSkillSpec | null;
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  allowNsfw: boolean;
  autoChannelMode?: boolean;
  forceSpoiler: boolean;
  rotationScopeKey: string;
  sanitizePlannerText?: (raw: string) => string;
}): Promise<{ compiledSelfiePrompt?: CompiledOcSelfiePrompt; plannerUsage?: LlmUsage }> {
  const {
    llmClient,
    model,
    oc,
    activeOutfit,
    poses,
    extractedTagSpec,
    userContent,
    previousSameUserTurn,
    recentContextTurns = [],
    assistantReply,
    allowNsfw,
    autoChannelMode = false,
    forceSpoiler,
    rotationScopeKey,
    sanitizePlannerText,
  } = params;

  const baseSpec =
    extractedTagSpec ??
    inferOcSelfieSpecFromTurn({
      oc,
      activeOutfit,
      poses,
      userContent,
      previousSameUserTurn,
      recentContextTurns,
      assistantReply,
      allowNsfw,
      autoChannelMode,
    });
  if (!baseSpec) {
    return {};
  }

  const isFollowupTurn = isFollowupOrGenericRetryTurn(userContent);
  let finalSpec = baseSpec;
  let plannerUsage: LlmUsage | undefined;

  if (
    extractedTagSpec === null &&
    shouldRunSidecarShotPlanner({
      baseSpec,
      oc,
      ocPoses: poses,
      userContent,
      previousSameUserTurn,
      recentContextTurns,
      assistantReply,
      isFollowupTurn,
      autoChannelMode,
    })
  ) {
    const planned = await planSpecificSelfieShot({
      llmClient,
      model,
      oc,
      activeOutfit,
      ocPoses: poses,
      baseSpec,
      userContent,
      previousSameUserTurn,
      recentContextTurns,
      assistantReply,
      isFollowupTurn,
      sanitizePlannerText,
    });
    finalSpec = planned.spec;
    plannerUsage = planned.usage;
  }

  const intentText = previousSameUserTurn?.trim()
    ? `${previousSameUserTurn.trim()}\n${userContent}`
    : userContent;

  const compiledSelfiePrompt = compileOcSelfiePrompt({
    oc,
    activeOutfit,
    poses,
    spec: finalSpec,
    userContent,
    intentText,
    allowNsfw,
    allowTrustedSpecIntent: autoChannelMode,
    forceSpoiler,
    rotationScopeKey,
  });

  return {
    compiledSelfiePrompt,
    ...(plannerUsage ? { plannerUsage } : {}),
  };
}
