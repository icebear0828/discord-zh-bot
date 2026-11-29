const RP_FUTURE_INVITATION_RE =
  /(?:等你过来|快走过来|快扑上来|等你来|下次给你|改天给你)[^，。！？!?,;\n]{0,18}/gu;

const RP_REFUSAL_CLAUSE_RE =
  /(?:才不|不给你|想得美|别想|不肯|拒绝)[^，。！？!?,;\n]{0,18}/gu;

const RP_NSFW_SCENE_RE =
  /(?:褪了个干干净净|全都褪|脱了个精光|脱光|脱掉[\s\S]{0,8}(?:内衣|内裤|吊带|短裤|裙|衣)|一丝不挂|赤裸|全裸|光着身子|露点|乳尖|乳头|粉嫩[\s\S]{0,6}乳|拨弄|挑逗[\s\S]{0,6}敏感|敏感湿滑|软成水|化成水|抽插|顶入|滑入|深入|往深处|深处[\s\S]{0,6}欺负|揉捏|吞吐|含住|湿滑|湿润[\s\S]{0,6}边缘|蜜汁|爱液|高潮|痉挛|绞紧|夹紧|夹的好紧|夹得好紧|分开双腿|拨开|掰开|私处|小穴|嫩穴|蜜穴|白虎穴|硬邦邦|又硬了|勃起|超合金[\s\S]{0,8}进来|真刀真枪|喂饱|骑乘|坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|坐[\p{L}]{0,6}(?:腿|膝|腰|身)上[\s\S]{0,14}动|晃[\p{L}]{0,3}腰|扭[\p{L}]{0,3}腰|起落|沉下去|腿根|后入|传教士|内射)/u;

const RP_SPICY_SCENE_RE =
  /(?:脸颊烫|脸颊发烫|耳根发红|肩带滑|开衫[\s\S]{0,6}滑|锁骨|大腿|撩人|心跳加速|喘息|娇喘|浑身发软|软绵绵|媚眼)/u;

export interface RoleplayAutoSceneTraits {
  nsfw: boolean;
  duo: boolean;
  pose?: string;
  sceneOverride?: string;
}

export function inferRoleplayAutoSceneTraits(params: {
  userContent: string;
  assistantReply: string;
  allowNsfw: boolean;
}): RoleplayAutoSceneTraits {
  const { userContent, assistantReply, allowNsfw } = params;
  const cleanedReply = assistantReply.replace(RP_REFUSAL_CLAUSE_RE, ' ');
  const fullCorpus = `${userContent}\n${cleanedReply}`;
  const activeContactCorpus = `${userContent}\n${cleanedReply.replace(RP_FUTURE_INVITATION_RE, ' ')}`;

  const nsfw = Boolean(allowNsfw && RP_NSFW_SCENE_RE.test(fullCorpus));
  const spicy = Boolean(!nsfw && RP_SPICY_SCENE_RE.test(fullCorpus));

  let duo = false;
  let pose: string | undefined;

  if (
    /(?:坐上来[\p{L}]{0,4}动|自己[\p{L}]{0,4}动|坐[\p{L}]{0,6}(?:腿|膝|腰|身)上[\s\S]{0,14}动|骑乘|跨坐在?你|坐在?你腰上|抓着你的肩膀[\s\S]{0,24}晃|顺着你的意思[\s\S]{0,24}晃)/u.test(
      activeContactCorpus,
    )
  ) {
    duo = true;
    pose = nsfw ? 'duo_p023' : 'duo_p009';
  } else if (/(?:背对着你坐|反向骑乘|背向跨坐)/u.test(activeContactCorpus)) {
    duo = true;
    pose = nsfw ? 'duo_p018' : 'duo_p009';
  } else if (
    /(?:后入|从后面顶|跪趴[\s\S]{0,16}身后|扶着我的腰从背后)/u.test(activeContactCorpus)
  ) {
    duo = true;
    pose = nsfw ? 'duo_p013' : 'duo_p053';
  } else if (
    /(?:压在身下|按在床上|双腕按在|架在你肩上|传教士|正常位|扑倒在床上)/u.test(activeContactCorpus)
  ) {
    duo = true;
    pose = nsfw ? 'duo_p003' : 'duo_p056';
  } else if (
    /(?:坐(?:在)?你(?:腿|膝|怀)上|窝在你怀里|缩进你怀里|靠在你怀里|靠在你肩上|环抱住我|抱紧我|十指紧扣|吻住|亲吻|舌尖交缠)/u.test(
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

  let sceneOverride: string | undefined;
  if (/床|软垫|被窝|枕头|床单|床垫/.test(fullCorpus)) {
    sceneOverride = nsfw
      ? 'dim cozy bedroom, warm bedside lamp light, soft rumpled sheets, shallow depth of field'
      : 'cozy sunlit bedroom, soft bed sheets, warm ambient lighting';
  } else if (/沙发|客厅/.test(fullCorpus)) {
    sceneOverride = 'cozy living room plush sofa, warm ambient lamp light, shallow depth of field';
  } else if (/窗边|窗台|阳光/.test(fullCorpus)) {
    sceneOverride = 'cozy window seat, soft warm window light, sheer curtains, shallow depth of field';
  } else if (/浴室|浴缸|洗完澡|温泉/.test(fullCorpus)) {
    sceneOverride = 'steamy warm bathroom interior, soft ambient glow, dewy atmosphere';
  }

  return {
    nsfw,
    duo,
    ...(pose ? { pose } : {}),
    ...(sceneOverride ? { sceneOverride } : {}),
  };
}
