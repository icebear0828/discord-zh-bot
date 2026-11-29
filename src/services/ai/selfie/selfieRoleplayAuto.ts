import type { OcCameraAngle } from '../../ocPoseCatalog.js';
import {
  buildDuoCouplingLowerFields,
  inferDuoCouplingPosition,
} from './selfieBodyFocus.js';

const RP_FUTURE_INVITATION_RE =
  /(?:等你过来|快走过来|快扑上来|等你来|下次给你|改天给你)[^，。！？!?,;\n]{0,18}/gu;

const RP_REFUSAL_CLAUSE_RE =
  /(?:才不|不给你|想得美|别想|不肯|拒绝)[^，。！？!?,;\n]{0,18}/gu;

const RP_NSFW_SCENE_RE =
  /(?:褪了个干干净净|全都褪|脱了个精光|脱光|脱光光|脱掉[\s\S]{0,8}(?:内衣|内裤|吊带|短裤|裙|衣)|(?:没穿|不穿)[\s\S]{0,6}(?:内裤|胖次|衣服)|小内裤都没穿|衣服怎么穿上了|怎么(?:又|还)?穿(?:上|着)?衣服|怎么穿回去了|一丝不挂|赤裸|全裸|光着身子|开裆|露点|乳尖|乳头|粉嫩[\s\S]{0,6}乳|拨弄|挑逗[\s\S]{0,6}敏感|敏感湿滑|软成水|化成水|抽插|顶入|滑入|深入|往深处|往最深处|顶到(?:最)?深处|重重顶进|欺负进来|狠狠欺负|深处[\s\S]{0,6}欺负|揉捏|吞吐|吞没|没入|含住|湿透|湿滑|湿润[\s\S]{0,6}边缘|湿漉漉|蜜汁|爱液|水丝|拉丝|高潮|痉挛|绞紧|夹紧|夹的好紧|夹得好紧|分开双腿|张开腿|拨开|掰开|私处|小穴|嫩穴|蜜穴|白虎穴|穴口|花唇|硬邦邦|又硬了|勃起|超合金[\s\S]{0,8}进来|真刀真枪|喂饱|骑乘|女上位|坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|(?:跨坐|骑坐|坐)[\p{L}]{0,4}(?:你|我)?(?:腿|膝|腰|身|胯)上[\s\S]{0,16}(?:动|沉|晃|吞)|晃[\p{L}]{0,3}腰|扭[\p{L}]{0,3}腰|起落|沉下去|往下沉|腿根|后入|传教士|内射|灌满)/u;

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

  let duo = false;
  let pose: string | undefined;

  if (
    /(?:坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|骑乘|女上位|(?:跨坐|骑坐)[\p{L}]{0,3}(?:你|我)(?:身|腰|腿|胯)?上|坐(?:在)?(?:你|我)(?:腿|膝|腰|身|胯)上[\s\S]{0,16}(?:动|沉|晃|吞)|抓着你的肩膀[\s\S]{0,24}(?:晃|沉|吞)|顺着你的意思[\s\S]{0,24}晃)/u.test(
      activeContactCorpus,
    )
  ) {
    duo = true;
    pose = nsfw ? 'duo_p023' : 'duo_p009';
  } else if (/(?:背对着你坐|反向骑乘|背向跨坐)/u.test(activeContactCorpus)) {
    duo = true;
    pose = nsfw ? 'duo_p018' : 'duo_p009';
  } else if (
    /(?:后入|从后面顶|从背后顶|跪趴[\s\S]{0,16}身后|扶着(?:我|你)的腰从背后)/u.test(
      activeContactCorpus,
    )
  ) {
    duo = true;
    pose = nsfw ? 'duo_p013' : 'duo_p053';
  } else if (
    /(?:压在身下|把你压在|按在床上|双腕按在|架在你肩上|传教士|正常位|扑倒在床上)/u.test(
      activeContactCorpus,
    )
  ) {
    duo = true;
    pose = nsfw ? 'duo_p003' : 'duo_p056';
  } else if (nsfw && RP_DUO_PENETRATION_CONTACT_RE.test(activeContactCorpus)) {
    duo = true;
    pose = 'duo_p003';
  } else if (
    /(?:从(?:后面|背后)(?:搂住|抱住|环抱)|坐(?:在)?(?:你|我)(?:腿|膝|怀)上|窝在你怀里|缩进你怀里|靠在你怀里|靠进你[\s\S]{0,6}胸膛|靠在你肩上|环抱住我|抱紧我|十指紧扣|吻住|亲吻|舌尖交缠)/u.test(
      activeContactCorpus,
    )
  ) {
    duo = true;
    pose = nsfw ? 'duo_p062' : 'duo_p009';
  } else if (nsfw) {
    pose = 'nsfw_open';
  } else if (spicy) {
    pose = 'spicy_curve';
  }

  let framingOverride: 'lower' | undefined;
  let angleOverride: OcCameraAngle | undefined;
  let actionOverride: string | undefined;
  let partnerActionOverride: string | undefined;
  let sentenceOverride: string | undefined;

  const explicitFullRequested = /全身|立绘|从头到脚/.test(userContent);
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
      framingOverride = 'lower';
      actionOverride =
        'from behind, kneeling upright on rumpled sheets, arched lower back, spinal groove, slender waist, wide hips, thighs slightly apart, ass focus, hip focus, bare ass, hands out of frame, 1.3::pussy from behind, pink pussy::, hairless, uncensored';
      sentenceOverride =
        'Close-up framing from behind with her slender arched lower back and spinal groove extending cleanly from the top edge of the frame down to her plump bare ass, parted thighs, and glistening hairless pink pussy with hands out of frame,';
    } else if (!duo && RP_SOLO_GENITAL_CLOSEUP_RE.test(fullCorpus)) {
      framingOverride = 'lower';
      angleOverride = 'front';
      actionOverride =
        'sitting reclined on rumpled sheets, 1.3::m legs, knees bent wide apart, spreading own pussy::, both hands reaching from sides, slender fingers parting labia wide open, slender waist, navel, crotch focus, pussy focus, 1.35::open pussy, pink pussy, pussy juice::, clitoris, hairless, uncensored';
      sentenceOverride =
        'Close-up framing on rumpled sheets with her slender waist and navel at the top edge of the frame and both knees parted wide apart, as both hands reach in cleanly from either side to part and present her glistening smooth hairless pink pussy wide open,';
    }
  }

  let sceneOverride: string | undefined;
  if (/床|软垫|被窝|枕头|床单|床垫/.test(fullCorpus)) {
    sceneOverride = nsfw
      ? 'dim cozy bedroom, dark walnut headboard, warm amber bedside lamp glow, dark velvet cushions, rumpled sheets'
      : 'cozy bedroom interior, dark walnut headboard, warm morning side window light, soft rumpled sheets';
  } else if (/沙发|客厅/.test(fullCorpus)) {
    sceneOverride = 'warm dark-wood living room, deep plush velvet sofa, soft amber lamp light';
  } else if (/窗边|窗台|阳光/.test(fullCorpus)) {
    sceneOverride =
      'cozy dark-wood window seat, warm side window sunlight, sheer curtains, soft golden rim lighting';
  } else if (/浴室|浴缸|洗完澡|温泉/.test(fullCorpus)) {
    sceneOverride = 'steamy warm wooden bath interior, soft amber lantern glow, dewy atmosphere';
  }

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
