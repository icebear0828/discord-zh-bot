import type { ImageAspectRatio } from '../../../config/defaults.js';
import { BUILTIN_OC_POSES, type OcCameraAngle, type OcPosePreset } from '../../ocPoseCatalog.js';
import { createOtherBotTurnFilter, stripBotMention } from '../aiTextAndMentions.js';
import { isSafetyRefusalReply } from '../aiSafetyAndTokens.js';
import type { RawContextMessage } from '../aiTypes.js';
import type {
  AiOcProfile,
  OcOutfitPreset,
  OcSelfieFraming,
  OcSelfieStyle,
  SelfieSkillSpec,
} from './selfieTypesAndDefaults.js';
import {
  findShotOutfitPreset,
  getOutfitOotdPool,
  inferGarmentModsFromText,
  inferThemeCostumeFallback,
  listOcOutfits,
  matchesOutfitKeywords,
  matchWardrobeOutfitByKeywords,
} from './selfieOutfitsAndOotd.js';
import {
  applyDeterministicBodyPartFocus,
  BODY_PART_TRIGGER_NOUN_SOURCE,
  EXPLICIT_LOWER_CLOSEUP_RE,
  FOOT_FOCUS_RE,
} from './selfieBodyFocus.js';
import { inferRoleplayAutoSceneTraits } from './selfieRoleplayAuto.js';
import { hasExplicitDuoIntent, hasExplicitUserNsfwIntent } from './selfieTagParser.js';

const GARMENT_TRIGGER_NOUN_SOURCE =
  '(?:黑丝|白丝|肉丝|灰丝|网袜|渔网袜|丝袜|吊带袜|过膝袜|连裤袜|长筒袜|光脚|赤足|裸足|高跟鞋?|水手服|JK|jk|校服|学院制服|女仆装?|兔女郎|泳装|泳衣|比基尼|死库水|旗袍|护士服?|OL装?|职业装|包臀裙|体操服|运动服|瑜伽裤|巫女服?|修女服?|晚礼服|礼服裙|睡衣|睡裙|居家服|洋装|夏装|和服|振袖|毛衣|皮裙|百褶裙|吊带裙|衬衫|男友衬衫|猫娘装?|新衣服|别的衣服)';

const SELFIE_NEGATION_RE =
  /(?:不用|不要|不必|别|无需|甭|禁止|不准|不能|无法|没法)(?:拍照|拍了|再拍|发图|发照|发张|生图|出图|画|拍(?=$|[，。！!？?\s]))|口头说|文字说就行|(?:怎么|咋|如何|为什么|为啥)(?:才能|要|让|叫|不|没)?[\p{L}\p{N}]{0,8}(?:生图|发图|出图|拍照|发照|生成[\p{L}]{0,3}图)|(?:生|发|出|拍|生成)不了[\p{L}]{0,2}(?:图|照)/u;

const USER_SHARING_OWN_IMAGE_RE =
  /(?:我|刚)?(?:发|拍|截|传)了?一?[张套幅个点]?(?:图|截图|照片|图片)?给你(?:看|瞅|鉴|分析)|这[张幅个](?:图|截图|照片|图片)/u;

const DIRECT_SELFIE_NOUN_RE =
  /(?:自拍|合照|情侣照|双人照|单人照|私房照|福利照|福利图|床照|全身照|半身照|特写照|大头照|穿搭照|生活照|近照|美照|靓照|果照|裸照|涩图|色图|黄图|无码图|无码大图|内衣照|泳装照|女仆照|兔女郎照|表情包|四格(?:漫画|图|表情)?)/i;

const DIRECT_SELFIE_SHOOT_RE = new RegExp(
  `(?:俯拍|仰拍|侧拍|合拍|重拍|补拍|抓拍)(?:一?[张套组幅个点次下]|几张|给我|来看看|发来|发我|看看|张?照|照片)|(?<![球网羽苍蝇节慢快一竞流起拍])拍(?!卖|品|板|马屁|手|巴掌|桌子?|脑门|脑袋|胸脯|拍|死|飞|扁|碎|散|掉|走|醒|大腿(?![\\p{L}]*(?:照|图|给我|看看|内侧|根)))(?:一?下|一?[张套组幅个点份]|几张|你的|个)?[\\p{L}\\p{N}\\s，,、的]{0,16}(?:照片|写真|特写|全身|半身|背影|姿势|动作|样子|(?<!截|地|蓝|草)图|给我|来看看|发来|发我|看看|下|张照|${GARMENT_TRIGGER_NOUN_SOURCE}|${BODY_PART_TRIGGER_NOUN_SOURCE})`,
  'u',
);

const DIRECT_SELFIE_VIEW_RE = new RegExp(
  `(?:(?:给我|让我|帮我)?(?:看看|看下|看一眼|瞅瞅|瞧瞧|欣赏下?)|(?:想|要|求)看)(?:你的|你今天?的?|今天?的?|今日(?:的)?|这身|那套)?(?:照片|写真|立绘|穿搭|新衣服|${GARMENT_TRIGGER_NOUN_SOURCE}|${BODY_PART_TRIGGER_NOUN_SOURCE})|(?:给我看|让我看|帮我看|想看|要看|求看|看看|看下|看一眼|瞅瞅|瞧瞧)[\\p{L}\\p{N}\\s，,、的]{0,18}(?:照片|写真|立绘|特写|自拍|(?<!截|地|蓝|草|脑|导|修|改|拼|插|贴|搜|识)图(?!标|鉴|表|层|纸|书|库|床|片软件))|(?<![多好难偷翻查])看(?:你的)?(?:照片|写真)|(?:换|穿|套|脱)[\\p{L}\\p{N}\\s，,、的]{0,14}${GARMENT_TRIGGER_NOUN_SOURCE}[\\p{L}\\p{N}\\s，,、的]{0,10}(?:给我|让我|帮我|发来|发我)?(?:看看|看下|看一眼|瞅瞅|瞧瞧|欣赏|拍)|${GARMENT_TRIGGER_NOUN_SOURCE}[\\p{L}\\p{N}\\s，,、的]{0,6}(?:脱掉?|脱了|脱下|扒下?|扒了|褪下?|褪了|剥掉?|剥了)[\\p{L}\\p{N}\\s，,、的]{0,8}(?:给我|让我|帮我|发来|发我)?(?:看看|看下|看一眼|瞅瞅|瞧瞧|欣赏|拍)`,
  'u',
);

const DIRECT_SELFIE_SEND_RE =
  /(?:发|来|赏|给|晒|求|整|生|出|画)(?:我|给我|帮我)?(?:一?[张套份组幅个点些])[\p{L}\p{N}\s，,、的]{0,12}(?:照片|写真|立绘|Q版|q版|二头身|(?<!截|地|蓝|草|脑|导|修|改|拼|插|贴|搜|识)图(?!标|鉴|表|层|纸|书|库|床|片软件))|(?:发|来|赏|给|晒|求|生|出)(?:我|给我|帮我)?(?:你的|你自己的|今日)?(?:照片|写真|立绘)|(?:(?<!开|转|沙|批|首)发图|(?<!逃|求|原|派|卫|学|人|野|仿|写)生图|(?<!演|输|导|提|退|杰)出图)(?!标|鉴|表|层|纸|书|库|床)/u;

const DIRECT_SELFIE_DRAW_RE = /画一?[张幅个][\p{L}\p{N}\s，,、的]{0,10}(?:你|照片|写真|立绘|(?<!截|地|蓝|草)图)/u;

const RESHOOT_OR_MISSING_PART_RE = new RegExp(
  `(?:重拍|补拍|图呢|照片呢|怎么没图|没发图|衣服怎么穿上了|怎么(?:又|还)?穿(?:上|着)?衣服|没批我看什么|没看到(?:${BODY_PART_TRIGGER_NOUN_SOURCE}|图|照片|脚|腿|脸|批|逼|穴|下半身)|没(?:有)?(?:批|逼|穴|下半身)|(?:${BODY_PART_TRIGGER_NOUN_SOURCE}|下半身|下面|腿|脚|全身|批|逼|小?穴)呢|没拍到|只拍了(?:上半身|脸|头)|镜头拉远|(?:把|把你的)?${BODY_PART_TRIGGER_NOUN_SOURCE}(?:拍|露|伸|放|对准)|换(?:成|成拍)?${BODY_PART_TRIGGER_NOUN_SOURCE})`,
  'u',
);

const FOLLOWUP_SELFIE_RE = new RegExp(
  `(?:再来一?[张套份组个]|再拍一?[张套个]?|再发一?[张套个]?|再生一?[张套个]?|换个(?:角度|姿势|动作|衣服|穿搭|造型|风格)|换一?[套身](?:衣服|再来|拍)?|重新拍|(?:换|穿)(?:成|上|条|双|件|身|套)?${GARMENT_TRIGGER_NOUN_SOURCE}|(?:脱掉?|脱下|脱了|扒下?|扒掉|褪下?|褪掉|剥掉?|剥了|不穿|别穿)(?:这双|那双|你的)?(?:袜子|丝袜|黑丝|白丝|肉丝|灰丝|网袜|渔网袜|过膝袜|长筒袜|连裤袜|吊带袜|鞋袜|高跟鞋?)|(?:袜子|丝袜|黑丝|白丝|肉丝|灰丝|网袜|渔网袜|过膝袜|长筒袜|连裤袜|吊带袜|鞋袜|高跟鞋?)(?:脱掉?|脱了|脱吧|脱下|扒了|扒掉|褪了|褪掉|剥了|剥掉|不要了|别穿了|不穿了)|光脚|赤足|裸足|光腿|裸腿|M字?(?:开)?腿|掰开|拨开|扒开|手扣|扣逼|抠逼|扣穴|抠穴|自慰|揉(?:小)?豆豆|${RESHOOT_OR_MISSING_PART_RE.source})`,
  'u',
);

const SHORT_CONFIRM_VIEW_FOLLOWUP_RE =
  /^(?:看看|看下|看一眼|给我看|图呢|照片呢|发出来|发图|快发|快拍|好呀?|好的|行啊?|可以|来吧?|整一张|安排)[~～!！。？?\s]*$/u;

const GENERIC_RETRY_NUDGE_RE =
  /^(?:发图|发张图|发个图|发照片|给我看图|给我看照片|让我看看|看看图|来张图|看图|再发一张|重拍|补拍|图呢|照片呢)(?:[，,、\s]*(?:发图|给我看图|给我看|发出来|快发|看看))*[!！~～。\s]*$/u;

const BOT_PHOTO_PROMISE_RE =
  /(?:我这就|马上|立刻|重新|现|再给你|特意给你|专门给你|这就去)?(?:重拍|补拍|现拍|拍一?[张套份]|拍给你|发给你|换一?[套双条].{0,8}拍|仰拍|俯拍|特写大图|拍下来啦)|(?:深夜福利|热乎出炉)[\s\S]{0,16}(?:递到|奉上|给你)|(?:镜头|前置摄像头|快门).{0,16}(?:重拍|对焦|拉远|裁出画框|吞我图|发不出来|按冒烟)|(?:整双|那双|这双|把|连)?[\p{L}\p{N}]{0,10}(?:脚丫|脚趾|脚心|脚背|照片|自拍)[\s\S]{0,18}(?:摆在镜头|怼到镜头|拍得清清楚楚|露出来了|奉上)/u;

const SOLO_GRANT_OVERRIDE_RE =
  /(?:单人照|只(?:拍|给|发)[\s\S]{0,6}(?:单人|我自己)|赏你一?[张套]|拍给你|发给你|拿去(?:看|用)|给你看一眼|偷偷看一眼|换给你看)/;

const FULL_PHOTO_REFUSAL_RE =
  /(?:不拍给你|才不拍|不给[\s\S]{0,6}拍|不发[\s\S]{0,6}(?:照|图|自拍)|才不发|想得美[\s\S]{0,12}不(?:拍|发|给)|没门[\s\S]{0,10}不(?:拍|发)|拒绝发照)/;

const DUO_REFUSAL_RE =
  /(?:谁要跟你(?:拍|合)|才不跟你(?:拍|合|抱)|不跟你(?:拍|合)|只(?:给|肯|能)[\s\S]{0,8}单人|单人照|自己一个人拍|别想[\s\S]{0,8}合照)/;

function matchesDirectSelfieRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (SELFIE_NEGATION_RE.test(trimmed)) return false;
  if (USER_SHARING_OWN_IMAGE_RE.test(trimmed) && !/(?:自拍|你的|你自己的)/.test(trimmed)) {
    return false;
  }
  return (
    DIRECT_SELFIE_NOUN_RE.test(trimmed) ||
    DIRECT_SELFIE_SHOOT_RE.test(trimmed) ||
    DIRECT_SELFIE_VIEW_RE.test(trimmed) ||
    DIRECT_SELFIE_SEND_RE.test(trimmed) ||
    DIRECT_SELFIE_DRAW_RE.test(trimmed)
  );
}

export function isFollowupOrGenericRetryTurn(userContent: string): boolean {
  const trimmed = userContent.trim();
  if (!trimmed) return false;
  return (
    SHORT_CONFIRM_VIEW_FOLLOWUP_RE.test(trimmed) ||
    GENERIC_RETRY_NUDGE_RE.test(trimmed) ||
    (FOLLOWUP_SELFIE_RE.test(trimmed) && !matchesDirectSelfieRequest(trimmed))
  );
}

export function hasExplicitSelfieRequest(
  userContent: string,
  previousSameUserTurn?: string,
  recentContextTurns?: readonly string[],
): boolean {
  const trimmed = userContent.trim();
  if (!trimmed) return false;
  if (SELFIE_NEGATION_RE.test(trimmed)) return false;
  if (matchesDirectSelfieRequest(trimmed)) return true;

  const latestContext = recentContextTurns?.[0]?.trim() ?? '';
  const hasRecentPhotoPromise =
    Boolean(latestContext) &&
    BOT_PHOTO_PROMISE_RE.test(latestContext) &&
    !didAssistantRefuseAllPhoto(latestContext);

  if (SHORT_CONFIRM_VIEW_FOLLOWUP_RE.test(trimmed) && hasRecentPhotoPromise) {
    return true;
  }

  const prevTrimmed = previousSameUserTurn?.trim() ?? '';
  const hasRecentPhotoOrPromise = Boolean(
    recentContextTurns
      ?.slice(0, 4)
      .some(
        (t) =>
          matchesDirectSelfieRequest(t) ||
          (BOT_PHOTO_PROMISE_RE.test(t) && !didAssistantRefuseAllPhoto(t)),
      ),
  );

  if (RESHOOT_OR_MISSING_PART_RE.test(trimmed)) {
    if (prevTrimmed && (matchesDirectSelfieRequest(prevTrimmed) || FOLLOWUP_SELFIE_RE.test(prevTrimmed))) {
      return true;
    }
    if (hasRecentPhotoOrPromise) {
      return true;
    }
  }

  if (FOLLOWUP_SELFIE_RE.test(trimmed) && prevTrimmed) {
    if (matchesDirectSelfieRequest(prevTrimmed)) {
      return true;
    }
    if (FOLLOWUP_SELFIE_RE.test(prevTrimmed) && hasRecentPhotoOrPromise) {
      return true;
    }
  }
  return false;
}

export function didAssistantRefuseAllPhoto(replyText: string): boolean {
  const trimmed = replyText.trim();
  if (!trimmed) return false;
  if (
    SOLO_GRANT_OVERRIDE_RE.test(trimmed) &&
    !/(?:不拍给你|才不拍给你|不发给你|才不发给你)/.test(trimmed)
  ) {
    return false;
  }
  return FULL_PHOTO_REFUSAL_RE.test(trimmed);
}

export function didAssistantRefuseDuo(replyText: string): boolean {
  const trimmed = replyText.trim();
  if (!trimmed) return false;
  return DUO_REFUSAL_RE.test(trimmed);
}

const RESET_TO_OOTD_RE =
  /(?:换回|穿回)(?:今天?的?|今日|原来?的?|日常)(?:衣服|穿搭|那套)/u;
const ASKING_TODAY_OOTD_RE = /(?:今天?的?|今日(?:的)?)(?:穿搭|衣服|ootd)/i;
const EXPLICIT_OUTFIT_CHANGE_ACTION_RE =
  /(?:换上?|穿上?|套上?|脱掉?|脱下|脱了|扒下?|扒掉|扒了|褪下?|褪掉|褪了|剥下?|剥掉|剥了|剥干净|不穿|别穿|没穿|光着?脚|赤足|裸足|光腿|裸腿|穿好|换好|换成)/u;
const REPLY_OUTFIT_REFUSAL_CLAUSE_RE =
  /(?:才不|不给你|想得美|别想|不肯|拒绝)[^，。！？!?,;\n]{0,18}/gu;

export function extractRecentSelfieContextTurns(params: {
  currentMessageId: string;
  botId: string;
  resetAt: number;
  replyChain?: ReadonlyArray<RawContextMessage>;
  channelWindow?: ReadonlyArray<RawContextMessage>;
  maxTurns?: number;
}): string[] {
  const {
    currentMessageId,
    botId,
    resetAt,
    replyChain = [],
    channelWindow = [],
    maxTurns = 6,
  } = params;
  const allContextMsgs = [...channelWindow, ...replyChain];
  const isOtherBotTurn = createOtherBotTurnFilter(allContextMsgs, botId);
  const byId = new Map<string, RawContextMessage>();
  for (const m of allContextMsgs) {
    if (m.id === currentMessageId || m.createdTimestamp <= resetAt) continue;
    if (isOtherBotTurn(m)) continue;
    if ((m.isBot || m.authorId === botId) && m.hasEmbeds) continue;
    byId.set(m.id, m);
  }
  const sortedDesc = [...byId.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
  const out: string[] = [];
  for (const m of sortedDesc) {
    const stripped = stripBotMention(m.content, botId).trim();
    if (!stripped || stripped.startsWith('⚠️') || isSafetyRefusalReply(stripped)) continue;
    out.push(stripped);
    if (out.length >= maxTurns) break;
  }
  return out;
}

function inferAnimalCompanion(userContent: string): string | undefined {
  if (/(?:抱|撸|摸|陪|同框|一只)[\s\S]{0,6}(?:小?猫咪?|橘猫|白猫|黑猫)/.test(userContent)) {
    return 'cat';
  }
  if (/(?:抱|撸|摸|陪|同框|一只)[\s\S]{0,6}(?:柴犬|小?狗|狗狗|金毛)/.test(userContent)) {
    return 'dog';
  }
  if (/(?:抱|撸|摸|陪|同框|一只)[\s\S]{0,6}(?:小?白兔|兔子)/.test(userContent)) {
    return 'rabbit';
  }
  if (/(?:抱|撸|摸|陪|同框|一只)[\s\S]{0,6}(?:小?狐狸)/.test(userContent)) {
    return 'fox';
  }
  return undefined;
}

function inferSceneTags(userContent: string, nsfw: boolean): string {
  if (/卧室|床上|被窝|枕头|床照|私房/.test(userContent)) {
    return nsfw
      ? 'light oak headboard, white pillows, deep slate-blue bedsheets, sunlit wooden window at right, bright sunlit morning bedroom, clear blue sky outside side window, crisp morning side sunlight, soft airy daylight'
      : 'cozy bedroom interior, dark walnut headboard, warm side window light, soft rumpled sheets';
  }
  if (/浴室|洗澡|泡澡|温泉|浴缸/.test(userContent)) {
    return nsfw
      ? 'bright sunlit steamy bathroom, dark charcoal stone bath rim, clear daylight through frosted side window, glass shower droplets, dewy atmosphere'
      : 'steamy warm wooden bathroom, soft amber ambient glow, water droplets';
  }
  if (/教室|课桌|学校|走廊/.test(userContent)) {
    return nsfw
      ? 'bright sunlit classroom interior, wooden school desk, clear blue sky through side window, crisp daylight'
      : 'sunlit dark-wood school corridor, warm afternoon side window light';
  }
  if (/海边|沙滩|大海|泳池/.test(userContent)) {
    return 'sparkling turquoise ocean shoreline, vibrant cobalt-blue summer sky, warm sunlight';
  }
  if (/咖啡|下午茶|甜品/.test(userContent)) {
    return nsfw
      ? 'bright sunlit wooden cafe interior, crisp morning side window sunlight, clear blue sky outside'
      : 'cozy dark-walnut cafe interior, warm side window sunlight, dark wooden table';
  }
  if (/阳台|天台|夜色|夜景/.test(userContent)) {
    return 'twilight balcony, deep evening sky, warm golden bokeh city lights, gentle breeze';
  }
  return nsfw
    ? 'light oak headboard, white pillows, deep slate-blue bedsheets, sunlit wooden window at right, bright sunlit morning bedroom, clear blue sky outside side window, crisp morning side sunlight, soft airy daylight'
    : 'rich dark walnut wood interior, warm side window sunlight, soft golden rim lighting';
}

const FULL_BODY_OUTFIT_OR_LOWER_CUE_RE = new RegExp(
  `(?:穿搭|这身|那套|新衣服|换一?[套身]|衣柜|鞋|靴|下半身|腿呢|脚呢|批呢|没看到(?:脚|腿|批|逼|穴|下半身)|${GARMENT_TRIGGER_NOUN_SOURCE})`,
  'u',
);

const EXPLICIT_NON_FULL_FRAMING_RE =
  /(?:四格|表情包|\bsticker\b|\bchibi\b|q版|二头身|大头|脸部特写|特写照|怼脸|头像|半身|上半身)/i;

export function hasExplicitNonFullFramingRequest(userContent: string): boolean {
  return EXPLICIT_NON_FULL_FRAMING_RE.test(userContent);
}

export function isSelfieNegated(userContent: string): boolean {
  const trimmed = userContent.trim();
  return Boolean(trimmed && SELFIE_NEGATION_RE.test(trimmed));
}

export function inferOcSelfieSpecFromTurn(params: {
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  poses?: readonly OcPosePreset[];
  userContent: string;
  previousSameUserTurn?: string;
  recentContextTurns?: readonly string[];
  assistantReply: string;
  allowNsfw: boolean;
  autoChannelMode?: boolean;
}): SelfieSkillSpec | null {
  const {
    oc,
    activeOutfit,
    poses = BUILTIN_OC_POSES,
    userContent,
    previousSameUserTurn,
    recentContextTurns = [],
    assistantReply,
    allowNsfw,
    autoChannelMode = false,
  } = params;
  if (isSelfieNegated(userContent)) {
    return null;
  }
  const explicitRequest = hasExplicitSelfieRequest(
    userContent,
    previousSameUserTurn,
    recentContextTurns,
  );
  if (!autoChannelMode && !explicitRequest) {
    return null;
  }
  if (explicitRequest && didAssistantRefuseAllPhoto(assistantReply)) {
    return null;
  }

  const isFollowupTurn = isFollowupOrGenericRetryTurn(userContent);
  const intentText = previousSameUserTurn?.trim()
    ? `${previousSameUserTurn.trim()}\n${userContent}`
    : userContent;

  let framing: OcSelfieFraming | undefined;
  let aspect: ImageAspectRatio | undefined;
  if (/四格|表情包|\bsticker\b/i.test(userContent)) {
    framing = 'sticker_pack';
    aspect = '1:1';
  } else if (/\bchibi\b|q版|二头身/i.test(userContent)) {
    framing = 'chibi';
    aspect = '1:1';
  } else if (/全身|立绘|从头到脚|全身照/.test(userContent)) {
    framing = 'full';
    aspect = '2:3';
  } else if (
    EXPLICIT_LOWER_CLOSEUP_RE.test(userContent) &&
    !FOOT_FOCUS_RE.test(userContent)
  ) {
    framing = 'lower';
    aspect = '2:3';
  } else if (
    /大头|脸部特写|特写照|怼脸|头像/.test(userContent) &&
    !FOOT_FOCUS_RE.test(userContent)
  ) {
    framing = 'portrait';
    aspect = '1:1';
  } else if (/半身|上半身/.test(userContent)) {
    framing = 'upper';
    aspect = '2:3';
  }

  let style: OcSelfieStyle = 'anime';
  if (/水彩/.test(userContent)) style = 'watercolor';
  else if (/厚涂|油画/.test(userContent)) style = 'impasto';
  else if (/岩彩|金箔/.test(userContent)) style = 'nihonga';
  else if (/平面|海报/.test(userContent)) style = 'graphic';

  let angle: OcCameraAngle | undefined;
  if (/俯拍|从上往下|高角度/.test(userContent)) angle = 'high';
  else if (/仰拍|从下往上|低角度/.test(userContent)) angle = 'low';
  else if (/侧脸|侧面|侧拍/.test(userContent)) angle = 'side';
  else if (/正脸|正面/.test(userContent)) angle = 'front';

  const isChibiOrSticker = framing === 'chibi' || framing === 'sticker_pack';
  const rpTraits =
    autoChannelMode && !isChibiOrSticker
      ? inferRoleplayAutoSceneTraits({
          userContent,
          assistantReply,
          recentContextTurns,
          allowNsfw,
        })
      : undefined;

  const nsfw = Boolean(
    allowNsfw &&
      !isChibiOrSticker &&
      (hasExplicitUserNsfwIntent(intentText) || Boolean(rpTraits?.nsfw)),
  );
  const duo = Boolean(
    !isChibiOrSticker &&
      !didAssistantRefuseDuo(assistantReply) &&
      (hasExplicitDuoIntent(intentText) || Boolean(rpTraits?.duo)),
  );

  // Resolve full outfit + partial legwear/footwear overrides across current turn, previous turn, Bot confirmation, and recent context
  let resolvedOutfitId: string | undefined;
  let fallbackThemeOutfit: string | undefined;
  let garmentMods: {
    legwear?: string;
    footwear?: string;
    barefoot?: boolean;
    stripShoes?: boolean;
  } = {};

  if (!RESET_TO_OOTD_RE.test(userContent)) {
    const cleanedReplyForOutfit = assistantReply.replace(REPLY_OUTFIT_REFUSAL_CLAUSE_RE, ' ');
    const candidates: Array<{ text: string; source: 'user' | 'prev' | 'reply' | 'history' }> = [
      { text: userContent, source: 'user' },
      ...(previousSameUserTurn?.trim()
        ? [{ text: previousSameUserTurn.trim(), source: 'prev' as const }]
        : []),
      ...(cleanedReplyForOutfit.trim()
        ? [{ text: cleanedReplyForOutfit.trim(), source: 'reply' as const }]
        : []),
      ...recentContextTurns.map((t) => ({ text: t, source: 'history' as const })),
    ];

    const baseReferenceCostume = nsfw
      ? (activeOutfit?.costumeNsfw || oc.costumeNsfw || '')
      : (activeOutfit?.costumeFull || oc.costumeFull || '');
    const baseHasWhiteLegwear =
      /\bwhite\s+(?:[\w-]+\s+)*(?:thighhighs?|stockings?|socks?|tights|pantyhose)\b/i.test(
        baseReferenceCostume,
      );
    const baseHasBlackLegwear =
      /\bblack\s+(?:[\w-]+\s+)*(?:thighhighs?|stockings?|socks?|tights|pantyhose)\b/i.test(
        baseReferenceCostume,
      );

    for (const cand of candidates) {
      if (cand.source === 'history' && !EXPLICIT_OUTFIT_CHANGE_ACTION_RE.test(cand.text)) {
        continue;
      }
      if (!resolvedOutfitId && !fallbackThemeOutfit) {
        const matchedWardrobe = matchWardrobeOutfitByKeywords(oc, cand.text, activeOutfit?.id);
        if (matchedWardrobe) {
          const isReplyDescribingActiveOotd =
            cand.source === 'reply' &&
            (Boolean(activeOutfit && matchesOutfitKeywords(activeOutfit, cand.text)) ||
              ASKING_TODAY_OOTD_RE.test(userContent));
          if (
            cand.source !== 'reply' ||
            (!isReplyDescribingActiveOotd &&
              matchedWardrobe.id !== activeOutfit?.id &&
              EXPLICIT_OUTFIT_CHANGE_ACTION_RE.test(cand.text))
          ) {
            resolvedOutfitId = matchedWardrobe.id;
          }
        } else if (
          cand.source !== 'reply' &&
          (!nsfw || cand.source === 'user' || cand.source === 'prev')
        ) {
          const themeHit = inferThemeCostumeFallback(cand.text, nsfw);
          if (themeHit) {
            fallbackThemeOutfit = themeHit;
          }
        }
      }
      if (
        !garmentMods.legwear &&
        !garmentMods.footwear &&
        !garmentMods.barefoot &&
        !garmentMods.stripShoes
      ) {
        const mods = inferGarmentModsFromText(cand.text);
        if (mods.legwear || mods.footwear || mods.barefoot || mods.stripShoes) {
          if (cand.source === 'reply' && mods.legwear && !mods.barefoot) {
            const replyMentionsExplicitTights = /(?:连裤袜|裤袜|开裆)/.test(cand.text);
            const isSameWhite = baseHasWhiteLegwear && /\bwhite\b/i.test(mods.legwear);
            const isSameBlack = baseHasBlackLegwear && /\bblack\b/i.test(mods.legwear);
            if (!replyMentionsExplicitTights && (isSameWhite || isSameBlack)) {
              continue;
            }
          }
          garmentMods = mods;
        }
      }
    }
  }

  if (!framing) {
    if (rpTraits?.framingOverride === 'lower') {
      framing = 'lower';
      aspect = '2:3';
    } else {
      const isAutoBedDuo = Boolean(autoChannelMode && duo && nsfw);
      const wantsFullBodyShowcase = isAutoBedDuo
        ? false
        : Boolean(
            FULL_BODY_OUTFIT_OR_LOWER_CUE_RE.test(intentText) ||
              resolvedOutfitId ||
              fallbackThemeOutfit ||
              garmentMods.legwear ||
              garmentMods.footwear ||
              garmentMods.barefoot ||
              (!autoChannelMode && !duo && nsfw),
          );
      framing = wantsFullBodyShowcase ? 'full' : 'upper';
      aspect = '2:3';
    }
  }

  const pose: string | undefined = rpTraits?.pose
    ? rpTraits.pose
    : duo
      ? nsfw
        ? 'duo_intimate'
        : 'duo_cuddle'
      : nsfw
        ? 'nsfw_open'
        : undefined;

  const animal = inferAnimalCompanion(userContent);
  const scene = rpTraits?.sceneOverride ?? inferSceneTags(userContent, nsfw);
  const effectiveAngle = angle ?? rpTraits?.angleOverride;
  const resolvedShotOutfit = findShotOutfitPreset({
    oc,
    activeOutfit,
    requestedOutfitId: resolvedOutfitId,
    userContent,
  });

  const baseSpec: SelfieSkillSpec = {
    ...(framing ? { framing } : {}),
    ...(aspect ? { aspect } : {}),
    style,
    ...(pose ? { pose } : {}),
    ...(effectiveAngle ? { angle: effectiveAngle } : {}),
    ...(resolvedOutfitId ? { outfitId: resolvedOutfitId } : {}),
    scene,
    ...(rpTraits?.actionOverride ? { action: rpTraits.actionOverride } : {}),
    ...(rpTraits?.partnerActionOverride ? { partnerAction: rpTraits.partnerActionOverride } : {}),
    ...(rpTraits?.sentenceOverride ? { sentence: rpTraits.sentenceOverride } : {}),
    ...(fallbackThemeOutfit ? { outfit: fallbackThemeOutfit } : {}),
    ...(garmentMods.legwear ? { legwear: garmentMods.legwear } : {}),
    ...(garmentMods.footwear ? { footwear: garmentMods.footwear } : {}),
    ...(garmentMods.barefoot ? { barefoot: true } : {}),
    ...(garmentMods.stripShoes ? { stripShoes: true } : {}),
    ...(animal ? { animal } : {}),
    ...(duo ? { duo: true } : {}),
    nsfw,
  };

  return applyDeterministicBodyPartFocus({
    spec: baseSpec,
    ocPoses: poses,
    userContent,
    previousSameUserTurn,
    recentContextTurns,
    assistantReply,
    isFollowupTurn,
    effectiveCostumeHint: resolvedShotOutfit.costumeUpper,
  });
}

export function buildOcChatStatusPrompt(params: {
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  photoRequested?: boolean;
  autoChannelMode?: boolean;
  blockedNsfwInNormalChannel?: boolean;
}): string {
  const {
    oc,
    activeOutfit,
    photoRequested = false,
    autoChannelMode = false,
    blockedNsfwInNormalChannel = false,
  } = params;
  const outfits = listOcOutfits(oc);
  const currentOutfit = activeOutfit ?? outfits[0]!;
  const coreAppearanceText = oc.baseAppearanceZh ?? oc.visualSummaryZh;
  const isNsfwPoolOutfit = getOutfitOotdPool(currentOutfit) === 'nsfw';
  const outfitStatusLine = isNsfwPoolOutfit
    ? autoChannelMode
      ? `- 今日初始穿搭（NSFW 情趣专场 OOTD）：**${currentOutfit.name}**（${currentOutfit.summaryZh}）。日常或暧昧开场可直接参考并娇羞展示这套情趣穿搭；若剧情中已进一步宽衣解带或彻底褪去衣物，请顺承最新亲密状态描写。`
      : `- 今日私下穿搭（NSFW 情趣专场 OOTD）：**${currentOutfit.name}**（${currentOutfit.summaryZh}）。普通闲聊没问穿搭时绝不主动提起；双标反差规则：若核心偏爱正主（黑屌王）问起或调侃今天穿什么，请娇羞勾人地如实坦白这套情趣穿搭细节；若普通群友在公屏打听今天穿什么，请傲娇嘴硬打马虎眼敷衍过去（如说是商业机密或普通居家服、少打听），除非对方明确点名要看照片/自拍才害羞配合；若近期对话中已应要求临时换装，顺承最新状态。`
    : autoChannelMode
      ? `- 今日初始穿搭（OOTD）：**${currentOutfit.name}**（${currentOutfit.summaryZh}）。日常开场可参考这套；若当前剧情中你已经宽衣解带或褪去衣物，请保持褪衣后的亲密状态顺承描写，除非对方明确要求，不要在亲密中途无故把日常外衣或鞋子重新穿回身上。`
      : `- 今日初始穿搭（OOTD）：**${currentOutfit.name}**（${currentOutfit.summaryZh}）。群友平时问你今天穿什么按这套回答，普通闲聊、插科打诨或对方没聊到穿搭时绝不主动提起衣服或配饰；若近期对话中你已应群友要求临时换装或更换丝袜/鞋袜（如换黑丝、白丝、水手服等），请顺承最新换装状态自然接话。`;
  const lines = [
    '## 今日外貌与穿搭状态（供日常聊天自然参考）',
    `- 固定外貌特征：${coreAppearanceText}。`,
    outfitStatusLine,
  ];
  if (photoRequested) {
    lines.push(
      '- 当前群友想看你的随手自拍或表情（相机快门已就绪）：请按你的人设与对该群友的态度自然回复 1~3 句中文（愿意配合就自然答应，拒绝或只肯单人出镜不肯双人同框就直接口头表明；无需在正文输出任何英文提示词或生图标签）。',
    );
  } else if (blockedNsfwInNormalChannel) {
    lines.push(
      '- 当前为普通公共频道，未触发相机快门（系统已拦截露骨私密部位出图，本轮绝不会附带任何图片附件）：请按人设直接调侃、回怼或拒绝当众发这种私密照，严禁在回复中答应“给你看/拍给你看”或伪造 `[图片]` 占位符。',
    );
  } else if (!autoChannelMode) {
    lines.push(
      '- 当前这条消息未触发相机快门（本轮不会自动附带图片附件）：请正常按人设自然接话，不要在回复中声称“照片已经发出来了/拿去看吧”；若你想提议拍照可先口头询问对方。',
    );
  }
  return lines.join('\n');
}
