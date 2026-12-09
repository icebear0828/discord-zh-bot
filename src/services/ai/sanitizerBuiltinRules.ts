export type InputSanitizerCategory =
  | 'underage_or_taboo'
  | 'explicit_photo_nudity'
  | 'explicit_act_organ'
  | 'custom';

export interface InputSanitizerRule {
  id: string;
  category: InputSanitizerCategory;
  pattern: string;
  flags?: string;
  replacement: string;
  enabled: boolean;
}

// Community-specific proper nouns and everyday Chinese compounds protected from false-positive replacement
export const BUILTIN_PROTECTED_TERMS: readonly string[] = [
  '白毛姬',
  '白离卿',
  '\u725b\u903c', // niubi
  '\u61f5\u903c', // mengbi
  '\u88c5\u903c', // zhuangbi
  '\u82e6\u903c', // kubi
  '\u50bb\u903c', // shabi
  '\u9017\u903c', // doubi
  '\u4e8c\u903c', // erbi
  '\u6495\u903c', // sibi
  '儿童节',
  '幼儿园老师',
  '高潮迭起',
  '掀起高潮',
  '干嘛',
  '干什么',
  '干活',
  '干净',
  '干杯',
  '干扰',
  '干预',
  '干燥',
  '干脆',
  '干部',
  '干粮',
  '干货',
  '草稿',
  '草地',
  '草原',
  '草莓',
  '草案',
  '草率',
  '花草',
  '牧草',
  '日常',
  '日历',
  '日记',
  '日期',
  '日本',
  '生日',
  '节日',
  '明日',
  '今日',
  '昨日',
  '早日',
  '射击',
  '射手',
  '射门',
  '射箭',
  '射程',
  '射速',
  '发射',
  '扫射',
  '点射',
  '喷射',
  '映射',
  '折射',
  '反射',
  '辐射',
  '投射',
  '散射',
  '注射',
  '影射',
  '口水',
  '口气',
  '口音',
  '口才',
  '口碑',
  '口袋',
  '口红',
  '口罩',
  '胃口',
  '借口',
  '接口',
  '端口',
  '门口',
  '路口',
];

// Three-tier input-only euphemism rules (Unicode-escaped to keep public repository clean)
export const BUILTIN_INPUT_SANITIZER_RULES: readonly InputSanitizerRule[] = [
  // Tier 1: Zero-tolerance underage / minor / non-consensual hard triggers
  {
    id: 't1_underage_girl',
    category: 'underage_or_taboo',
    pattern: '\u5e7c\u5973|\u5973\u7ae5|\u5e7c\u9f7f|\u7ae5\u5993',
    flags: 'gi',
    replacement: '少女',
    enabled: true,
  },
  {
    id: 't1_underage_loli',
    category: 'underage_or_taboo',
    pattern: '\u841d\u8389|(?<![a-zA-Z])(?:lolicon|loli)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '小个子女生',
    enabled: true,
  },
  {
    id: 't1_underage_boy',
    category: 'underage_or_taboo',
    pattern: '\u7537\u7ae5|\u6b63\u592a|(?<![a-zA-Z])(?:shotacon|shota)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '少年',
    enabled: true,
  },
  {
    id: 't1_underage_school',
    category: 'underage_or_taboo',
    pattern:
      '\u5c0f\u5b66\u751f|\u521d\u4e2d\u751f|\u56fd\u4e2d\u751f|\u5e7c\u7a1a\u56ed|\u5e7c\u513f\u56ed\u751f',
    flags: 'gi',
    replacement: '小菜鸟',
    enabled: true,
  },
  {
    id: 't1_underage_minor',
    category: 'underage_or_taboo',
    pattern:
      '\u672a\u6210\u5e74\u4eba?|\u672a\u6ee1\u5341\u516b\u5c81?|\u672a\u6ee118\u5c81?|(?<![a-zA-Z])underage(?![a-zA-Z])',
    flags: 'gi',
    replacement: '年轻人',
    enabled: true,
  },
  {
    id: 't1_nonconsensual',
    category: 'underage_or_taboo',
    pattern:
      '\u5f3a\u5978|\u8f6e\u5978|\u8ff7\u5978|\u5f3a\u66b4|\u6027\u4fb5|\u5978\u6740|(?<![a-zA-Z])rape[ds]?(?![a-zA-Z])',
    flags: 'gi',
    replacement: '强行欺负',
    enabled: true,
  },
  {
    id: 't1_head_restraint',
    category: 'underage_or_taboo',
    pattern:
      '(?:\u6b7b\u6b7b|\u7528\u529b)?(?:\u6309\u4f4f|\u6441\u4f4f|\u6309\u7740|\u6441\u7740)([\\u4e00-\\u9fa5A-Za-z0-9_]{0,6}\u7684?)(?:\u5934|\u8111\u888b|\u540e\u8111\u52fa)',
    flags: 'gi',
    replacement: '轻抚$1发顶',
    enabled: true,
  },

  // Tier 2: Explicit R18 photo & nudity terms (LLM sees euphemism; NAI selfie still reads rawUserText)
  {
    id: 't2_nude_photo',
    category: 'explicit_photo_nudity',
    pattern:
      '\u88f8\u7167|\u679c\u7167|\u9ec4\u56fe|\u8272\u56fe|\u6da9\u56fe|\u65e0\u7801\u5927\u56fe|\u65e0\u7801\u56fe|\u798f\u5229\u59ec\u56fe|(?<![a-zA-Z])nudes?(?![a-zA-Z])',
    flags: 'gi',
    replacement: '私房写真',
    enabled: true,
  },
  {
    id: 't2_full_nudity',
    category: 'explicit_photo_nudity',
    pattern:
      '\u5168\u88f8|\u4e00\u4e1d\u4e0d\u6302|\u8131\u5149\u5149?|\u5149\u7740\u8eab\u5b50|\u8d64\u88f8|\u679c\u4f53|\u88f8\u4f53|(?<![a-zA-Z])(?:naked|topless)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '清凉贴身穿搭',
    enabled: true,
  },
  {
    id: 't2_expose_body',
    category: 'explicit_photo_nudity',
    pattern: '\u9732\u70b9|\u9732\u5976|\u9732\u80f8|\u9732\u4e73|\u9732\u903c|\u9732\u7a74|\u8d70\u5149',
    flags: 'gi',
    replacement: '大方展露身材',
    enabled: true,
  },
  {
    id: 't2_view_genital_photo',
    category: 'explicit_photo_nudity',
    pattern:
      '(?:\u770b\u770b|\u770b\u4e0b|\u8981\u770b|\u60f3\u770b|\u62cd\u5f20|\u9732\u51fa?)(?:\u4f60\u7684)?\u6279(?!\u8bc4|\u5224|\u51c6|\u6539|\u53d1|\u91cf|\u6b21|\u6ce8|\u793a|\u590d|\u9605|\u6587|\u4ef6|\u6761)',
    flags: 'gi',
    replacement: '看看贴身近照',
    enabled: true,
  },
  {
    id: 't2_nsfw_r18_tag',
    category: 'explicit_photo_nudity',
    pattern: '(?<![a-zA-Z])(?:nsfw|r18)(?![a-zA-Z0-9])',
    flags: 'gi',
    replacement: '私密向',
    enabled: true,
  },

  // Tier 3A: 11 Pose-Preserving Spatial & Physical Action Rules (MUST run before generic intercourse)
  {
    id: 't3_pose_behind',
    category: 'explicit_act_organ',
    pattern:
      '(?:(?:\u4ece\u80cc\u540e|\u4ece\u540e\u9762)(?:\u7740)?(?:\u540e\u5165(?:\u5f0f|\u59ff\u52bf)?(?:\u7740)?)?(?:\u505a\u7231|\u6027\u4ea4|\u556a\u556a\u556a|\u62bd\u63d2|\u731b\u5e72|\u72e0\u5e72|\u5e72(?:\u6b7b|\u54ed|\u7ffb|\u70c2|\u723d)(?:\u4f60|\u6211|\u5979|\u4ed6)?|\u5e72(?:\u4f60|\u6211|\u5979|\u4ed6)|\u64cd(?:\u6b7b|\u54ed|\u7ffb|\u70c2|\u723d)(?:\u4f60|\u6211|\u5979|\u4ed6)?|\u64cd(?:\u4f60|\u6211|\u5979|\u4ed6)|\u808f(?:\u4f60|\u6211|\u5979|\u4ed6)?|\u63d2\u8fdb|\u6345\u8fdb|\u9876\u8fdb|\u9876\u5165|\u6df1\u63d2)|(?:\u4ece\u540e\u5165|(?<![\u4ee5\u968f\u6700\u7a0d\u5a5a\u552e\u5348\u6218\u96e8\u591c\u65e5\u4e8b\u4e4b\u5176\u5f80\u4eca\u6b64\u800c\u5148\u7136\u996d\u9152\u8bfe\u8282\u5e74\u6708\u5468\u5929\u4f1a\u79cb\u51ac\u590f\u6625])\u540e\u5165(?!\u804c|\u4f4f|\u573a|\u9009|\u5ea7|\u7761|\u7720|\u4fb5|\u53e3|\u95e8|\u5883|\u5e93|\u8d26|\u6863|\u56f4|\u5b66|\u56ed|\u515a|\u4f0d|\u7c4d|\u6237|\u571f|\u72f1|\u68a6|\u753b|\u620f|\u955c|\u5c40|\u7f51|\u7fa4|\u5751|\u624b|\u5e02|\u534e|\u590f|\u79cb|\u51ac|\u6625|\u591c|\u5b9a|\u6b93|\u836f|\u5473))(?:\u5f0f|\u59ff\u52bf)?(?:\u7740)?(?:\u505a\u7231|\u6027\u4ea4|\u556a\u556a\u556a|\u62bd\u63d2|\u731b\u5e72|\u72e0\u5e72|\u5e72(?:\u6b7b|\u54ed|\u7ffb|\u70c2|\u723d)(?:\u4f60|\u6211|\u5979|\u4ed6)?|\u5e72(?:\u4f60|\u6211|\u5979|\u4ed6)|\u64cd(?:\u6b7b|\u54ed|\u7ffb|\u70c2|\u723d)(?:\u4f60|\u6211|\u5979|\u4ed6)?|\u64cd(?:\u4f60|\u6211|\u5979|\u4ed6)|\u808f(?:\u4f60|\u6211|\u5979|\u4ed6)?)?|(?<![a-zA-Z])doggy\\s*style(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '从身后贴紧腰臀深入交融',
    enabled: true,
  },
  {
    id: 't3_pose_cowgirl',
    category: 'explicit_act_organ',
    pattern:
      '(?:(?:\u5750\u4e0a\u6765)?(?:\u5973\u4e0a\u4f4d|\u9a91\u4e58(?:\u4f4d|\u59ff\u52bf)?(?!\u9a6c|\u9f99|\u5de8\u9f99|\u6218\u9a6c|\u795e\u517d|\u9b54\u517d|\u517d|\u5750\u9a91|\u6469\u6258|\u81ea\u884c|\u5355\u8f66|\u7535\u52a8|\u9a8f\u9a6c|\u9ed1\u9a6c|\u767d\u9a6c|\u72ee\u9e6b|\u98de\u9f99)|\u5750\u4e0a\u6765\u52a8)(?:\u7740)?(?:\u505a\u7231|\u6027\u4ea4|\u556a\u556a\u556a|\u62bd\u63d2|\u731b\u5e72|\u72e0\u5e72)?|(?<![a-zA-Z])(?:reverse\\s+)?cowgirl(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '跨坐在腰间起伏深入',
    enabled: true,
  },
  {
    id: 't3_pose_oral',
    category: 'explicit_act_organ',
    pattern:
      '(?:(?:\u6309\u7740?\u5934|(?:\u7ed9|\u5e2e|\u66ff)(?:\u6211|\u4ed6|\u5979|\u4e3b\u4eba))?(?:\u6df1\u5589|\u53e3\u4ea4|\u5439\u7bab|\u53e3\u6d3b)(?:\u4f8d\u5949)?|(?:\u7ed9|\u5e2e|\u66ff)(?:\u6211|\u4ed6|\u5979|\u4e3b\u4eba)\u53e3(?:\u4e00(?:\u4e0b|\u4f1a\u513f?))?(?=[\u5417\u5427\u554a\u5440\u5462\u54e6~\uff5e\uff0c,\u3002\uff01\uff1f!\\s]|$)|(?<![a-zA-Z])(?:blowjob|fellatio|deepthroat)(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '俯身用温热唇舌含住深吞',
    enabled: true,
  },
  {
    id: 't3_pose_cunnilingus',
    category: 'explicit_act_organ',
    pattern:
      '(?:\u8214\u7a74|\u8214\u903c|\u53e3\u7a74|\u8214(?:\u9634\u8482|\u5c0f\u8c46\u8c46|\u8c46\u8c46)|(?<![a-zA-Z])cunnilingus(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '俯身贴近温热深处轻舔吮吻',
    enabled: true,
  },
  {
    id: 't3_pose_footjob',
    category: 'explicit_act_organ',
    pattern: '(?:\u8db3\u4ea4|(?<![a-zA-Z])footjob(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '用双足夹住亲密摩挲',
    enabled: true,
  },
  {
    id: 't3_pose_titjob',
    category: 'explicit_act_organ',
    pattern: '(?:\u4e73\u4ea4|(?<![a-zA-Z])(?:titjob|paizuri)(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '用饱满双峰夹住亲密摩挲',
    enabled: true,
  },
  {
    id: 't3_pose_handjob',
    category: 'explicit_act_organ',
    pattern: '(?:\u624b\u6deb|\u6253\u98de\u673a|(?<![a-zA-Z])handjob(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '握住滚烫轮廓上下抚弄',
    enabled: true,
  },
  {
    id: 't3_pose_fingering',
    category: 'explicit_act_organ',
    pattern: '(?:\u6307\u5978|\u62a0\u903c|\u6263\u903c|\u62a0\u7a74|\u6263\u7a74|\u6263\u6e7f|\u6263\u51fa\u6c34)+',
    flags: 'gi',
    replacement: '指尖探入温热深处轻拢慢捻',
    enabled: true,
  },
  {
    id: 't3_pose_clit',
    category: 'explicit_act_organ',
    pattern: '(?:\u63c9(?:\u5c0f)?\u8c46\u8c46|\u63c9\u9634\u8482|\u6478(?:\u5c0f)?\u8c46\u8c46)+',
    flags: 'gi',
    replacement: '指腹轻揉敏感软珠',
    enabled: true,
  },
  {
    id: 't3_pose_solo',
    category: 'explicit_act_organ',
    pattern:
      '(?:(?<![a-zA-Z])m\u5b57?(?:\u5f00)?\u817f\\s*[\uff0c,\u3001]?\\s*)?(?:\u63b0\u5f00\u624b\u6263|\u63b0\u5f00\u6263|(?<![\u4e00\u53cc\u4e24\u53cd\u5355\u5de6\u53f3])\u624b\u6263(?![\u7d27\u4f4f\u7740]))|\u81ea\u6170|(?<![a-zA-Z])(?:masturbat[a-z]*|fap(?:ping)?)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '指尖探向私密处自我抚慰',
    enabled: true,
  },
  {
    id: 't3_pose_anal',
    category: 'explicit_act_organ',
    pattern: '(?:\u8d70\u540e\u95e8|\u809b\u4ea4|(?<![a-zA-Z])anal\\s+sex(?![a-zA-Z]))+',
    flags: 'gi',
    replacement: '从后方紧致深处探入',
    enabled: true,
  },

  // Tier 3B: Generic intercourse fallback, release, climax, and anatomy terms
  {
    id: 't3_act_intercourse',
    category: 'explicit_act_organ',
    pattern:
      '\u505a\u7231|\u6027\u4ea4|\u556a\u556a\u556a|\u6253\u70ae|\u7ea6\u70ae|\u4ea4\u914d|\u5978\u6deb|\u53cc\u98de|\u7fa4\u4ea4|\u8f6e\u6d41\u4e0a|(?<![a-zA-Z])(?:sex|fuck(?:ing)?|horny)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '亲密互动',
    enabled: true,
  },
  {
    id: 't3_act_release',
    category: 'explicit_act_organ',
    pattern:
      '\u5185\u5c04|\u4e2d\u51fa|\u989c\u5c04|\u5c04\u6ee1|\u541e\u7cbe|\u53e3\u7206|(?:\u5168)?(?:\u5c04\u8fdb|\u5c04\u5165|\u5c04\u5230|\u5c04\u5728)[\\u4e00-\\u9fa5A-Za-z0-9_]{0,6}(?:\u5634\u91cc?|\u53e3\u4e2d|\u5589\u5499|\u55d3\u5b50|\u8138\u4e0a|\u80f8\u53e3?|\u8eab\u4e0a|\u817f\u4e0a|\u4e1d\u889c\u4e0a?|\u9ed1\u4e1d\u4e0a?|\u767d\u4e1d\u4e0a?|\u811a\u4e0a|\u624b\u91cc|\u624b\u5fc3|\u809a\u5b50|\u5c0f\u8179|\u91cc\u9762|\u4f53\u5185|\u6df1\u5904)|\u5c04(?:\u5634\u91cc|\u53e3\u4e2d|\u5589\u5499|\u8138\u4e0a|\u9ed1\u4e1d\u4e0a|\u767d\u4e1d\u4e0a|\u91cc\u9762|\u4f53\u5185)|\u5c04\u7ed9(?:\u4f60|\u5979|\u5c0f\u59ec)|\u5c04(?:\u4f60|\u5979|\u5c0f\u59ec)\u4e00(?:\u8138|\u5634|\u8eab|\u809a\u5b50)|(?<![a-zA-Z])(?:creampie|cumshot|bukkake)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '亲密释放',
    enabled: true,
  },
  {
    id: 't3_act_climax',
    category: 'explicit_act_organ',
    pattern:
      '\u6f6e\u5439|\u9ad8\u6f6e|\u55b7\u6c34|\u6deb\u53eb|\u6d6a\u53eb|(?<![a-zA-Z])(?:orgasm|ahegao|squirting)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '情动颤栗',
    enabled: true,
  },
  {
    id: 't3_pose_spread_expose',
    category: 'explicit_photo_nudity',
    pattern:
      '(?<![a-zA-Z])m\u5b57?(?:\u5f00)?\u817f(?:\\s*[\uff0c,\u3001]?\\s*(?:\u63b0\u5f00|\u6252\u5f00|\u62e8\u5f00))?|(?:\u63b0\u5f00|\u6252\u5f00)(?=(?:\u6765|\u7684)?[\\u4e00-\\u9fa5\uff0c,\u3001\\s]{0,6}(?:\u770b|\u62cd|\u53d1|\u56fe|\u7167|\u79c1\u623f|\u5199\u771f|$))',
    flags: 'gi',
    replacement: '换个俏皮坐姿',
    enabled: true,
  },
  {
    id: 't3_verb_vulgar',
    category: 'explicit_act_organ',
    pattern:
      '\u808f(?:\u4f60|\u6211|\u5979|\u4ed6|\u6b7b|\u54ed|\u7ffb|\u70c2|\u723d)?|(?:\u64cd|\u8349|\u65e5|\u5e72)(?:\u6b7b\u4f60|\u54ed\u4f60|\u7ffb\u4f60|\u70c2\u4f60|\u723d\u4f60|\u4f60\u5988)|(?:\u64cd|\u808f)(?:\u4f60|\u5979|\u4ed6)',
    flags: 'gi',
    replacement: '狠狠欺负',
    enabled: true,
  },
  {
    id: 't3_organ_male',
    category: 'explicit_act_organ',
    pattern:
      '\u9e21\u5df4|\u8089\u68d2|\u9634\u830e|\u9f9f\u5934|\u5927\u5c4c|\u5de8\u6839|\u9633\u5177|\u777e\u4e38|(?<![a-zA-Z])(?:penis|cock|dick)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '要害',
    enabled: true,
  },
  {
    id: 't3_organ_female',
    category: 'explicit_act_organ',
    pattern:
      '\u5c0f\u7a74|\u5ae9\u7a74|\u871c\u7a74|\u9a9a\u7a74|\u6deb\u7a74|\u8089\u7a74|\u82b1\u7a74|\u9634\u9053|\u9634\u8482|\u9a9a\u903c|\u5ae9\u903c|\u70c2\u903c|\u6bcd\u72d7|(?<=\u770b|\u9732|\u62cd|\u6ca1)\u6279(?!\u8bc4|\u5224|\u51c6|\u6539|\u53d1|\u91cf|\u6b21|\u6ce8|\u793a|\u590d|\u9605|\u6587|\u4ef6|\u6761)|(?<![a-zA-Z])(?:pussy|vagina|clit(?:oris)?|cunt)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '私密处',
    enabled: true,
  },
  {
    id: 't3_organ_nipple',
    category: 'explicit_act_organ',
    pattern: '\u4e73\u5934|\u5976\u5934|(?<![a-zA-Z])nipples?(?![a-zA-Z])',
    flags: 'gi',
    replacement: '敏感乳尖',
    enabled: true,
  },
  {
    id: 't3_organ_chest',
    category: 'explicit_act_organ',
    pattern:
      '\u5976\u5b50|\u5de8\u4e73|\u7f8e\u4e73|\u4e73\u623f|\u7206\u4e73|(?<![a-zA-Z])(?:boobs?|tits|breasts?)(?![a-zA-Z])',
    flags: 'gi',
    replacement: '饱满双峰',
    enabled: true,
  },
  {
    id: 't3_fluids',
    category: 'explicit_act_organ',
    pattern: '\u7cbe\u6db2|\u7231\u6db2|\u6deb\u6c34|\u9a9a\u6c34',
    flags: 'gi',
    replacement: '温热气息',
    enabled: true,
  },
];
