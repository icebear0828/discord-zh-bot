// Shared regexes, token sets, clause utilities, and Style 08 constants for the OC selfie engine.

export function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function splitPromptClauses(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

export function dedupePromptTags(chunks: readonly string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    for (const term of splitPromptClauses(chunk)) {
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(term);
    }
  }
  return out.join(', ');
}

// === Shared refusal / hypothetical / negation / framing clauses ===

export const RP_REFUSAL_CLAUSE_RE =
  /(?:才不|不给你|想得美|别想|不肯|拒绝)[^，。！？!?,;\n]{0,18}/gu;

export const HYPOTHETICAL_CLAUSE_RE =
  /(?:说不定|等会儿|待会儿|如果|要是|下次|改天)[^，。！？!?,;\n]{0,18}/gu;

export const REFUSAL_WEAR_CLAUSE_RE =
  /(?:才不穿|不给你穿|才不换|不给你换|不想穿|拒绝穿)[^，。！？!?,;\n]{0,14}/gu;

export const EXPLICIT_FULL_BODY_OVERRIDE_RE = /(?:全身|立绘|从头到脚)/u;

export const EXPLICIT_NON_FULL_FRAMING_RE =
  /(?:四格|表情包|\bsticker\b|\bchibi\b|q版|二头身|大头|脸部特写|特写照|怼脸|头像|半身|上半身)/i;

export const SELFIE_NEGATION_RE =
  /(?:不用|不要|不必|别|无需|甭|禁止|不准|不能|无法|没法)(?:拍照|拍了|再拍|发图|发照|发张|生图|出图|画|拍(?=$|[，。！!？?\s]))|口头说|文字说就行|(?:怎么|咋|如何|为什么|为啥)(?:才能|要|让|叫|不|没)?[\p{L}\p{N}]{0,8}(?:生图|发图|出图|拍照|发照|生成[\p{L}]{0,3}图)|(?:生|发|出|拍|生成)不了[\p{L}]{0,2}(?:图|照)/u;

// === Shared legwear / footwear / headwear / lower-garment token sets ===

export const BAREFOOT_LEGWEAR_TAGS = 'bare legs, barefoot, no socks, no shoes';

export const GARMENT_TRIGGER_NOUN_SOURCE =
  '(?:黑丝|白丝|肉丝|灰丝|网袜|渔网袜|丝袜|吊带袜|过膝袜|连裤袜|长筒袜|光脚|赤足|裸足|高跟鞋?|水手服|JK|jk|校服|学院制服|女仆装?|兔女郎|泳装|泳衣|比基尼|死库水|旗袍|护士服?|OL装?|职业装|包臀裙|体操服|运动服|瑜伽裤|巫女服?|修女服?|晚礼服|礼服裙|睡衣|睡裙|居家服|洋装|夏装|和服|振袖|毛衣|皮裙|百褶裙|吊带裙|衬衫|男友衬衫|猫娘装?|新衣服|别的衣服)';

export const HEADWEAR_CLAUSE_RE =
  /\b(?:straw\s+hat|sun\s+hat|straw\s+sun\s+hat|hat|beret|cap|bonnet|beanie|fedora|sunhat|baseball\s+cap|visor)\b/i;

export const PANTYHOSE_OR_TIGHTS_RE = /\b(?:pantyhose|tights)\b/i;

export const TORN_OR_OPEN_CROTCH_RE = /\b(?:torn|ripped|crotchless|open\s+crotch)\b/i;

export const THIGHHIGHS_OR_STOCKINGS_RE = /\b(?:thighhighs?|thigh-high|stockings?|garter)\b/i;

export const EXISTING_LEGWEAR_TAG_RE =
  /\b(?:thighhighs?|thigh-high\s+socks?|knee-high\s+socks?|over-the-knee\s+(?:[\w-]+\s+)*socks?|ankle\s+socks?|lounge\s+socks?|tabi\s+socks?|socks?|stockings?|pantyhose|tights|legwear|garter\s+straps?|garter\s+belt|bare\s+(?:[\w-]+\s+){0,2}legs?|no\s+socks?|vertical\s+diamond\s+motif\s+along\s+shins)\b/i;

export const EXISTING_FOOTWEAR_TAG_RE =
  /\b(?:boots?|shoes?|loafers?|sandals?|pumps?|heels?|mary\s+janes?|sneakers?|slippers?|bare\s+(?:[\w-]+\s+){0,2}feet|barefoot|no\s+shoes?)\b/i;

export const BARE_FOOT_ONLY_TAG_RE = /\b(?:bare\s+(?:[\w-]+\s+){0,2}feet|barefoot)\b/i;

export const GUARD_WEARING_LEGWEAR_RE = /\b(?:thighhighs?|stockings?|tights|pantyhose|legwear|socks?)\b/i;

export const GUARD_BARE_LEGWEAR_RE =
  /\b(?:bare\s+(?:[\w-]+\s+){0,2}legs?|bare\s+(?:[\w-]+\s+){0,2}feet|barefoot)\b/i;

export const GUARD_WEARING_FOOTWEAR_RE = /\b(?:shoes?|boots?|heels?|loafers?|sandals?|pumps?)\b/i;

export const HEAD_AND_UPPER_APPEARANCE_TAG_RE =
  /\b(?:hair|bangs|sidelocks|ahoge|updo|ponytail|twin\s*tails|twintails|braids?|bun|tendrils?|eyes?|pupils?|highlights|mole|freckles|glasses|earrings?|studs?|temple|forehead|cheeks?|lips?|mouth|chin|face|facial|headband|hairclip|hairpin|barrette|hair\s+ornament|beret|hat|cap|ribbon\s+bow|suzu\s+bell|camellia\s+flower|amethyst\s+gem|butterfly|breasts?|chest|cleavage|collarbone|shoulders?|neck)\b/i;

export const UPPER_GARMENT_OR_BREAST_TAG_RE =
  /\b(?:throat|neck|necklace|choker|collar|neckerchief|necktie|bowtie|brooch|clasp|shoulders?|spaghetti\s+straps?|shoulder\s+straps?|camisole\s+strap|crossbody|mini\s+bag|shawl|cover-up|sleeves?|sleeve|cuffs?|wristlets?|wrist|gloves?|halter\s+top|crop\s+top|knit\s+top|summer\s+top|serafuku\s+top|blouse|shirt|sweater|cardigan|jacket|blazer|coat|capelet|cloak|bodice|corset|sweetheart\s+cups?|camisole(?!\s+mini)|bra|bralette|topless|bare\s+breasts?|breasts?|nipples?|underbust|torso\s+and\s+hips|obi\s+sash|obi)\b/i;

export const DISTAL_FOOTWEAR_OR_SHIN_TAG_RE =
  /\b(?:shoes?|boots?|loafers?|sandals?|pumps?|heels?|mary\s+janes?|sneakers?|slippers?|anklet|ankle\s+straps?|ankle\s+socks?|knee-high\s+socks?|over-the-knee|tabi\s+socks?|shins?|calves|calf|bare\s+feet|bare\s+indoor\s+feet|barefoot|no\s+shoes?)\b/i;

export const EYE_OR_HEAD_UC_NOISE_RE =
  /\b(?:hair over eyes|obscured eyes|mismatched pupils|long neck|twisted neck),\s*/gi;

export function ensureNsfwOpenCrotchLegwear(legwear: string): string {
  if (PANTYHOSE_OR_TIGHTS_RE.test(legwear) && !TORN_OR_OPEN_CROTCH_RE.test(legwear)) {
    return `open crotch, torn ${legwear}`;
  }
  return legwear;
}

// === Shared NSFW / Duo / Body-Part detectors ===

export const EXPLICIT_FULL_NUDE_REQUEST_RE =
  /(?:脱光|全裸|一丝不挂|光着身子|赤身裸体|全身脱掉|衣服全?脱掉|把衣服脱了|不穿衣服|连衣服都没穿|\b(?:completely\s+nude|fully\s+nude|strip\s+naked|all\s+clothes\s+off)\b)/i;

export const EXPLICIT_NUDITY_OUTFIT_TAG_RE =
  /\b(?:nude|naked|topless|bare\s+breasts?|nipples?)\b/i;

export const USER_UNDRESS_INTENT_RE =
  /(?:脱|全裸|裸|果体|不穿|一丝不挂|光着|露胸|露点|露奶|色图|涩图|瑟瑟|r18|nsfw|nude|naked|topless)/i;

export const EXPLICIT_USER_NSFW_RE =
  /(?:\br18g?\b|\bnsfw\b|\bhentai\b|\bnude\b|\bnaked\b|\btopless\b|\bbottomless\b|\bsex\b|\berotic\b|\blewd\b|涩图|色图|瑟瑟|涩涩|黄图|裸体|全裸|半裸|脱光|脱衣|脱掉|脱下|不穿|私房(?:照|写真)|床照|福利照|福利图|深夜福利|衣服怎么穿上了|怎么(?:又|还)?穿(?:上|着)?衣服|没批|色一点|涩一点|更色|更涩|过分一点|来点刺激|大尺度|尺度大|内衣照|无码|露奶|露点|露胸|露逼|露穴|露乳|白虎(?!姬)|白虎穴|小穴|嫩穴|蜜穴|骚穴|阴部|下体|(?<!审|报|受)批(?!评|判|准|改|发|量|次|注|示|复|阅|文|件|条)|掰开|拨开|扒开|张开腿|分开腿|(?:把|双|两)?腿[\p{L}]{0,2}(?:张开|分开|掰开)|M字?(?:腿|开腿|掰开|手扣)|私处|做爱|后入|骑乘|传教士|正常位|交合处?|结合处|抽插|自慰|手扣|掰开扣|扣逼|抠逼|扣穴|抠穴|扣湿|扣出水|揉(?:小)?豆豆|揉阴蒂|摸豆豆|摸下面|手指插|插手指|自己(?:扣|抠|摸)|内射|口交|深喉|舔肉棒|吃鸡巴|帮我口|乳交|夹乳|胸推|手交|撸杆|撸管|帮我撸|足交|颜射|射脸|射一脸|射胸|丝带缚腕|捆绑|绑床头|俯卧压床|侧卧抬腿|侧入|抱腿深压|种付压|压腕|火车便当|悬空抱干|淋浴贴玻璃|浴缸后入|情趣内衣|透视装|真空上阵|胖次|内裤|底裤|丁字裤|裙底|掀裙|走光|擦边)/iu;

export const EXPLICIT_DUO_INTENT_RE =
  /(?:双人|合照|情侣照|双女主?|百合|\b2girls\b|\b1boy\b|和我一起|跟我一起|抱抱我|抱着你|抱着我|环抱你|从背后抱|背后环抱|坐我腿上|坐在?膝上|坐怀|公主抱|横抱你|壁咚|耳边低语|十指紧扣|相拥|贴脸依偎|同眠|抱着睡|骑乘位?|反骑|传教士|正常位|后入位?|侧入位?|侧卧抬腿|俯卧压床|抱腿深压|种付压|压腕|火车便当|悬空抱干|口交|深喉|帮我口|吃鸡巴|舔肉棒|乳交|夹乳|胸推|手交|撸杆|撸管|帮我撸|足交|颜射|射脸|射一脸|射胸|丝带缚腕|绑床头|淋浴贴玻璃|浴缸后入|双人瑟瑟|双人涩图|和我做爱|跟我做爱)/i;

export const YURI_DUO_RE = /(?:百合|双女主?|女女|\b2girls\b|\byuri\b|闺蜜贴贴|两个女孩)/i;

export const SPICY_POSE_HINT_RE =
  /(?:性感|撩人|魅惑|曲线|事业线|显身材|火辣|诱惑|顶胯|翘臀|S形|兔女郎|纯欲)/i;

export const EXPLICIT_TAG_FILTER_RE =
  /\b(?:nsfw|uncensored|rating\s*:\s*explicit|rating\s*:\s*questionable|completely\s+nude|nude|naked|topless|bottomless|nipples?|areolae?|pussy|open\s+pussy|pussy\s+focus|cleft\s+of\s+venus|bare\s+ass|crotchless|vaginal?|penis|cum|sex|masturbat\w*|fingering|clitoris|spread\s+legs|exposed\s+breasts?|bare\s+breasts?|cameltoe|anus|asshole)\b/i;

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

export const SPECIALIZED_NSFW_POSE_CLUSTERS: ReadonlySet<string> = new Set([
  'nsfw_present',
  'nsfw_spread',
  'nsfw_masturbate',
]);

// === Shared Style 08 prose & default scene constants ===

export const STYLE08_DEFAULT_R18_BEDROOM_SCENE =
  'light oak headboard, white pillows, deep slate-blue bedsheets, sunlit wooden window at right, bright sunlit morning bedroom, clear blue sky outside side window, crisp morning side sunlight, soft airy daylight';

export const STYLE08_PROSE_LEAD =
  'A bright airy anime illustration with delicate colored lineart and soft translucent cel shading';

export const STYLE08_CHAR_FACE_SKIN_ANCHORS =
  'sparkling eyes, detailed eyes, long eyelashes, fine hair strands, very pale white skin, subtle dewy sheen on collarbone and breasts, sweat, shiny wet skin,';

export const STYLE08_CHAR_LOWER_SKIN_ANCHORS =
  'very pale white skin, subtle dewy sheen, sweat, shiny wet skin,';

export const STYLE08_EXPRESSION_WEIGHT_BLOCK =
  '1.25::half-closed eyes, heart-shaped pupils, watery eyes, tears, heavy blush, full-face blush, sweat, sweat drops on face, wet hair strands on cheeks, parted lips, panting::';

export const STYLE08_MOUTH_BUSY_EXPRESSION_BLOCK =
  '1.25::half-closed eyes, heart-shaped pupils, watery eyes, tears, heavy blush, full-face blush, sweat, sweat drops on face, wet hair strands on cheeks::';

export const SERVICE_NON_GENITAL_POV_RE =
  /\b(?:fellatio|sucking|cheek\s+bulge|licking\s+penis|tongue\s+on\s+penis|paizuri|handjob|footjob|facial|bukkake|oral)\b/i;

export const MOUTH_BUSY_ACT_RE =
  /\b(?:fellatio|sucking|cheek\s+bulge|tongue\s+on\s+penis|licking\s+penis|tongue\s+out|biting\s+lower\s+lip)\b/i;

export const R18_BUST_OR_SLENDER_CONSTRAINT_RE =
  /,?\s*\b(?:athletic\s+)?(?:slender\s+figure|medium\s+breasts|small\s+breasts|flat\s+chest)\b/gi;
