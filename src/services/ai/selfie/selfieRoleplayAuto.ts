import type { OcCameraAngle } from '../../ocPoseCatalog.js';
import {
  buildDuoCouplingLowerFields,
  inferDuoCouplingPosition,
} from './selfieBodyFocus.js';
import {
  EXPLICIT_FULL_BODY_OVERRIDE_RE,
  RP_REFUSAL_CLAUSE_RE,
  STYLE08_DEFAULT_R18_BEDROOM_SCENE,
} from './selfieLexicon.js';

const RP_FUTURE_INVITATION_RE =
  /(?:等你过来|快走过来|快扑上来|等你来|下次给你|改天给你)[^，。！？!?,;\n]{0,18}/gu;

const RP_NSFW_SCENE_RE =
  /(?:褪了个干干净净|全都褪|脱了个精光|脱光|脱光光|脱掉[\s\S]{0,8}(?:内衣|内裤|吊带|短裤|裙|衣)|(?:没穿|不穿)[\s\S]{0,6}(?:内裤|胖次|衣服)|小内裤都没穿|衣服怎么穿上了|怎么(?:又|还)?穿(?:上|着)?衣服|怎么穿回去了|一丝不挂|赤裸|全裸|光着身子|开裆|露点|乳尖|乳头|粉嫩[\s\S]{0,6}乳|拨弄|挑逗[\s\S]{0,6}敏感|敏感湿滑|软成水|化成水|抽插|顶入|滑入|深入|往深处|往最深处|顶到(?:最)?深处|重重顶进|欺负进来|狠狠欺负|深处[\s\S]{0,6}欺负|揉捏|吞吐|吞没|没入|含住|湿透|湿滑|湿润[\s\S]{0,6}边缘|湿漉漉|蜜汁|爱液|水丝|拉丝|高潮|痉挛|绞紧|夹紧|夹的好紧|夹得好紧|分开双腿|张开腿|拨开|掰开|私处|小穴|嫩穴|蜜穴|白虎穴|穴口|花唇|硬邦邦|又硬了|勃起|真刀真枪|喂饱|骑乘|女上位|反骑|坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|(?:跨坐|骑坐|坐)[\p{L}]{0,4}(?:你|我)?(?:腿|膝|腰|身|胯)上[\s\S]{0,16}(?:动|沉|晃|吞)|晃[\p{L}]{0,3}腰|扭[\p{L}]{0,3}腰|起落|沉下去|往下沉|腿根|后入|传教士|内射|灌满|口交|深喉|吃鸡巴|舔肉棒|帮我口|乳交|夹乳|胸推|手交|撸杆|撸管|帮我撸|足交|用脚夹|颜射|射脸|射一脸|射胸|丝带缚腕|绑在?床头|手腕绑|捆绑|俯卧压床|侧卧抬腿|侧入|抱腿深压|种付压|压腕|火车便当|悬空抱干|悬空干|推倒在|按在玻璃上|浴缸沿|壁咚[\s\S]{0,18}(?:操|干|顶|插)|按在墙上[\s\S]{0,16}(?:操|干|顶|插)|站着(?:操|干)|顶进去|操你|干你)/u;

const RP_EXPLICIT_PUT_CLOTHES_ON_RESET_RE =
  /(?:把衣服穿上|穿上衣服|穿好衣服|把裙子穿好|换回日常|穿整齐|出门逛街|去上班|去上学|早安|早上好)/u;

const RP_SPICY_SCENE_RE =
  /(?:脸颊烫|脸颊发烫|耳根发红|肩带滑|开衫[\s\S]{0,6}滑|锁骨|大腿|撩人|心跳加速|喘息|娇喘|浑身发软|软绵绵|媚眼)/u;

const RP_DUO_PENETRATION_CONTACT_RE =
  /(?:往最?深处[\s\S]{0,8}顶|重重顶进|整根没入|没入[\s\S]{0,8}(?:深处|穴)|吞进(?:去|小?穴)|交合处|结合处|抽插[\s\S]{0,10}(?:你|我|穴)|顶进[\s\S]{0,8}(?:小?穴|深处|里面))/u;

const RP_DUO_COUPLING_CLOSEUP_RE =
  /(?:特写|近距离|怼近|看(?:看)?下面|连在一起的地方|吞进去(?:的地方|的样子)?|交合处|结合处|穴口|花唇|肉壁|撑开|整根没入|拉出[\s\S]{0,6}水丝|拉丝|爱液[\s\S]{0,8}(?:溢出|流)|内射|灌满)/u;

const RP_SOLO_GENITAL_CLOSEUP_RE =
  /(?:(?:近距离|凑近|特写)[\s\S]{0,10}(?:小?穴|嫩穴|蜜穴|私处|下面|白虎)|分开双腿[\s\S]{0,16}(?:拨开|掰开|花唇|小?穴|嫩穴|私处)|(?:手指|指尖)[\s\S]{0,8}(?:轻轻)?(?:拨开|掰开|探入)[\s\S]{0,10}(?:花唇|小?穴|嫩穴|蜜穴|私处))/u;

const RP_ASS_CLOSEUP_RE =
  /(?:(?:翘臀|屁股|美臀)[\p{L}\s]{0,4}特写|(?:撅起|翘起)[\s\S]{0,8}(?:屁股|翘臀|臀瓣)|拍打[\s\S]{0,8}(?:屁股|翘臀|臀肉))/u;

export interface RoleplayActionRule {
  readonly requireNsfw?: boolean;
  readonly pattern: RegExp;
  readonly duo: boolean;
  readonly nsfwPose: string;
  readonly sfwPose?: string;
}

export const ROLEPLAY_ACTION_RULES: readonly RoleplayActionRule[] = [
  // 1. High-specificity R18 service / bondage / environment-anchored acts
  {
    requireNsfw: true,
    pattern: /(?:颜射|射你?一脸|射脸上|射满[\s\S]{0,6}(?:脸|胸)|射在脸上)/u,
    duo: true,
    nsfwPose: 'duo_p070',
  },
  {
    requireNsfw: true,
    pattern: /(?:足交|丝袜足交|用[\p{L}]{0,4}脚[\s\S]{0,6}(?:夹|踩|撸|磨|弄))/u,
    duo: true,
    nsfwPose: 'duo_p069',
  },
  {
    requireNsfw: true,
    pattern: /(?:乳交|夹乳|胸推|用[\p{L}]{0,4}(?:胸|大?奶)[\s\S]{0,6}(?:夹|蹭|撸|揉搓))/u,
    duo: true,
    nsfwPose: 'pool:duo_p066,duo_p067',
  },
  {
    requireNsfw: true,
    pattern:
      /(?:口交|深喉|吃鸡巴|帮我口|含住[\s\S]{0,6}(?:肉棒|鸡巴|龟头|硬)|舔[\s\S]{0,6}(?:肉棒|鸡巴|龟头|杆))/u,
    duo: true,
    nsfwPose: 'pool:duo_p064,duo_p065',
  },
  {
    requireNsfw: true,
    pattern: /(?:手交|双手手交|撸杆|撸管|帮我撸|打飞机|握住[\s\S]{0,6}(?:肉棒|鸡巴))/u,
    duo: true,
    nsfwPose: 'pool:duo_p068,duo_p065',
  },
  {
    requireNsfw: true,
    pattern: /(?:丝带缚腕|红丝带[\s\S]{0,6}绑|绑在?床头|手腕绑|捆绑)/u,
    duo: true,
    nsfwPose: 'duo_p071',
  },
  {
    requireNsfw: true,
    pattern: /(?:俯卧压床|压床后入|压扁[\s\S]{0,6}趴|趴在床上[\s\S]{0,8}压)/u,
    duo: true,
    nsfwPose: 'duo_p072',
  },
  {
    requireNsfw: true,
    pattern: /(?:侧卧抬腿|侧卧后入|侧入|侧躺[\s\S]{0,8}(?:抬腿|操|顶|插))/u,
    duo: true,
    nsfwPose: 'duo_p073',
  },
  {
    requireNsfw: true,
    pattern: /(?:抱腿深压|种付压|折腰深压|双腿[\s\S]{0,6}(?:抱起|压在胸前))/u,
    duo: true,
    nsfwPose: 'duo_p074',
  },
  {
    requireNsfw: true,
    pattern: /(?:压腕|双手[\s\S]{0,6}按在?(?:头顶|枕头)|按住(?:你|我)?手腕)/u,
    duo: true,
    nsfwPose: 'duo_p075',
  },
  {
    requireNsfw: true,
    pattern: /(?:火车便当|悬空抱干|悬空干|悬空操|抱起来[\s\S]{0,6}(?:干|操|顶|插))/u,
    duo: true,
    nsfwPose: 'duo_p076',
  },
  {
    requireNsfw: true,
    pattern: /(?:壁咚|按在墙上|抵在墙上|推墙[\s\S]{0,8}(?:结合|操|干|顶|插))/u,
    duo: true,
    nsfwPose: 'duo_p077',
  },
  {
    requireNsfw: true,
    pattern: /(?:淋浴[\s\S]{0,12}玻璃|按在玻璃上|贴在[\s\S]{0,6}玻璃)/u,
    duo: true,
    nsfwPose: 'duo_p078',
  },
  {
    requireNsfw: true,
    pattern: /(?:浴缸[\s\S]{0,10}(?:沿|弯腰|后入|后面)|扶着?浴缸)/u,
    duo: true,
    nsfwPose: 'duo_p079',
  },
  {
    requireNsfw: true,
    pattern: /(?:教室|课桌|书桌)[\s\S]{0,14}(?:推倒|操|干|顶|插|后入)/u,
    duo: true,
    nsfwPose: 'duo_p080',
  },
  {
    requireNsfw: true,
    pattern: /(?:沙发)[\s\S]{0,14}(?:后入|趴|扶手|靠背|从后面)/u,
    duo: true,
    nsfwPose: 'duo_p081',
  },
  {
    requireNsfw: true,
    pattern: /(?:窗边|窗台|窗框)[\s\S]{0,14}(?:后入|站立|从后面|扶着)/u,
    duo: true,
    nsfwPose: 'duo_p082',
  },
  {
    requireNsfw: true,
    pattern:
      /(?:背后[\s\S]{0,10}揉(?:胸|乳|奶)|从后面(?:搂|抱)[\s\S]{0,10}揉(?:胸|乳|奶))/u,
    duo: true,
    nsfwPose: 'duo_p083',
  },
  // 2. General duo intimacy / cuddle position pools
  {
    pattern: /(?:背对着你坐|反向骑乘|背向跨坐|反骑)/u,
    duo: true,
    nsfwPose: 'duo_p018',
    sfwPose: 'duo_p009',
  },
  {
    pattern:
      /(?:坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|骑乘|女上位|(?:跨坐|骑坐)[\p{L}]{0,3}(?:你|我)(?:身|腰|腿|胯)?上|坐(?:在)?(?:你|我)(?:腿|膝|腰|身|胯)上[\s\S]{0,16}(?:动|沉|晃|吞)|抓着你的肩膀[\s\S]{0,24}(?:晃|沉|吞)|顺着你的意思[\s\S]{0,24}晃)/u,
    duo: true,
    nsfwPose: 'pool:duo_p023,duo_p018,duo_p062',
    sfwPose: 'duo_p009',
  },
  {
    pattern: /(?:后入|从后面顶|从背后顶|跪趴[\s\S]{0,16}身后|扶着(?:我|你)的腰从背后)/u,
    duo: true,
    nsfwPose: 'pool:duo_p013,duo_p072,duo_p082,duo_p081',
    sfwPose: 'duo_p053',
  },
  {
    pattern: /(?:压在身下|把你压在|按在床上|双腕按在|架在你肩上|传教士|正常位|扑倒在床上)/u,
    duo: true,
    nsfwPose: 'pool:duo_p003,duo_p074,duo_p075',
    sfwPose: 'duo_p056',
  },
  {
    requireNsfw: true,
    pattern: RP_DUO_PENETRATION_CONTACT_RE,
    duo: true,
    nsfwPose: 'pool:duo_p003,duo_p074,duo_p023,duo_p013',
  },
  {
    pattern:
      /(?:从(?:后面|背后)(?:搂住|抱住|环抱)|坐(?:在)?(?:你|我)(?:腿|膝|怀)上|窝在你怀里|缩进你怀里|靠在你怀里|靠进你[\s\S]{0,6}胸膛|靠在你肩上|环抱住我|抱紧我|十指紧扣|吻住|亲吻|舌尖交缠)/u,
    duo: true,
    nsfwPose: 'pool:duo_p062,duo_p083,duo_p073',
    sfwPose: 'duo_p009',
  },
];

interface RoleplaySceneRule {
  readonly pattern: RegExp;
  readonly nsfwScene: string;
  readonly sfwScene: string;
}

const ROLEPLAY_SCENE_RULES: readonly RoleplaySceneRule[] = [
  {
    pattern: /淋浴|玻璃门|花洒/,
    nsfwScene:
      'bright sunlit glass shower stall, clear water-beaded glass shower door, rising light steam, crisp morning daylight',
    sfwScene: 'bright modern glass shower room, light steam, morning sunlight',
  },
  {
    pattern: /教室|课桌|书桌/,
    nsfwScene:
      'bright sunlit classroom interior, wooden school desk, clear blue sky through side window, crisp afternoon daylight',
    sfwScene: 'sunlit school classroom interior, wooden desks, warm afternoon side window light',
  },
  {
    pattern: /浴缸|泡澡|浴室|洗完澡|温泉/,
    nsfwScene:
      'bright sunlit steamy bathroom, dark charcoal stone bathtub rim, clear daylight through frosted side window, glass shower droplets, dewy atmosphere',
    sfwScene: 'steamy warm wooden bath interior, soft amber lantern glow, dewy atmosphere',
  },
  {
    pattern: /沙发|客厅/,
    nsfwScene:
      'bright sunlit modern living room, deep navy plush sofa, light oak wall, crisp side window daylight',
    sfwScene: 'warm dark-wood living room, deep plush velvet sofa, soft amber lamp light',
  },
  {
    pattern: /窗边|窗台|窗框|阳光/,
    nsfwScene:
      'light oak wall beside sunlit wooden window, sheer white curtains, clear blue sky outside side window, crisp morning side sunlight',
    sfwScene:
      'cozy dark-wood window seat, warm side window sunlight, sheer curtains, soft golden rim lighting',
  },
  {
    pattern: /床|软垫|被窝|枕头|床单|床垫/,
    nsfwScene: STYLE08_DEFAULT_R18_BEDROOM_SCENE,
    sfwScene:
      'cozy bedroom interior, dark walnut headboard, warm morning side window light, soft rumpled sheets',
  },
];

function evaluateRoleplayActionRules(
  corpus: string,
  nsfw: boolean,
  spicy: boolean,
): { duo: boolean; pose?: string } {
  for (const rule of ROLEPLAY_ACTION_RULES) {
    if (rule.requireNsfw && !nsfw) continue;
    if (rule.pattern.test(corpus)) {
      return {
        duo: rule.duo,
        pose: nsfw ? rule.nsfwPose : (rule.sfwPose ?? rule.nsfwPose),
      };
    }
  }
  if (nsfw) return { duo: false, pose: 'nsfw_open' };
  if (spicy) return { duo: false, pose: 'spicy_curve' };
  return { duo: false };
}

function resolveRoleplaySceneOverride(corpus: string, nsfw: boolean): string | undefined {
  for (const rule of ROLEPLAY_SCENE_RULES) {
    if (rule.pattern.test(corpus)) {
      return nsfw ? rule.nsfwScene : rule.sfwScene;
    }
  }
  return undefined;
}

export interface RoleplayAutoSceneTraits {
  nsfw: boolean;
  duo: boolean;
  pose?: string;
  framingOverride?: 'lower';
  angleOverride?: OcCameraAngle;
  actionOverride?: string;
  partnerActionOverride?: string;
  sentenceOverride?: string;
  sceneOverride?: string;
}

export function inferRoleplayAutoSceneTraits(params: {
  userContent: string;
  assistantReply: string;
  recentContextTurns?: readonly string[];
  allowNsfw: boolean;
}): RoleplayAutoSceneTraits {
  const { userContent, assistantReply, recentContextTurns = [], allowNsfw } = params;
  const cleanedReply = assistantReply.replace(RP_REFUSAL_CLAUSE_RE, ' ');
  const fullCorpus = `${userContent}\n${cleanedReply}`;
  const activeContactCorpus = `${userContent}\n${cleanedReply.replace(RP_FUTURE_INVITATION_RE, ' ')}`;

  // Once naked/sexual bed play is active in recent #文爱区 turns, keep NSFW undressed state
  // across affectionate/short replies ("真乖😍", "从后面搂住你", "好美") unless user explicitly dresses/resets!
  const hasRecentNsfwContinuity = Boolean(
    !RP_EXPLICIT_PUT_CLOTHES_ON_RESET_RE.test(fullCorpus) &&
      recentContextTurns.slice(0, 5).some((t) => RP_NSFW_SCENE_RE.test(t)),
  );
  const nsfw = Boolean(
    allowNsfw && (RP_NSFW_SCENE_RE.test(fullCorpus) || hasRecentNsfwContinuity),
  );
  const spicy = Boolean(!nsfw && RP_SPICY_SCENE_RE.test(fullCorpus));

  const actionMatch = evaluateRoleplayActionRules(activeContactCorpus, nsfw, spicy);
  const duo = actionMatch.duo;
  let pose = actionMatch.pose;

  let framingOverride: 'lower' | undefined;
  let angleOverride: OcCameraAngle | undefined;
  let actionOverride: string | undefined;
  let partnerActionOverride: string | undefined;
  let sentenceOverride: string | undefined;

  const explicitFullRequested = EXPLICIT_FULL_BODY_OVERRIDE_RE.test(userContent);
  if (nsfw && !explicitFullRequested) {
    if (duo && RP_DUO_COUPLING_CLOSEUP_RE.test(activeContactCorpus)) {
      framingOverride = 'lower';
      const pos = inferDuoCouplingPosition(activeContactCorpus, pose);
      const fields = buildDuoCouplingLowerFields(pos);
      angleOverride = fields.angle;
      actionOverride = fields.action;
      partnerActionOverride = fields.partnerAction;
      sentenceOverride = fields.sentence;
    } else if (!duo && RP_ASS_CLOSEUP_RE.test(fullCorpus)) {
      pose = 'full_nsfw_p092';
    } else if (!duo && RP_SOLO_GENITAL_CLOSEUP_RE.test(fullCorpus)) {
      pose = 'nsfw_spread';
    }
  }

  const sceneOverride = resolveRoleplaySceneOverride(fullCorpus, nsfw);

  return {
    nsfw,
    duo,
    ...(pose ? { pose } : {}),
    ...(framingOverride ? { framingOverride } : {}),
    ...(angleOverride ? { angleOverride } : {}),
    ...(actionOverride ? { actionOverride } : {}),
    ...(partnerActionOverride ? { partnerActionOverride } : {}),
    ...(sentenceOverride ? { sentenceOverride } : {}),
    ...(sceneOverride ? { sceneOverride } : {}),
  };
}
