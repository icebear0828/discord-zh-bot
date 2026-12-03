import { splitTopLevelTags } from '../../imagePromptProcessor.js';
import {
  DEFAULT_AI_SELFIE_CONFIG,
  DEFAULT_CUSTOM_OC_CONFIG,
  DEFAULT_CUSTOM_OC_WARDROBE,
  ensureTrailingComma,
  normalizeOcAppearance,
  normalizeOcCostumeTier,
  type AiOcProfile,
  type AiSelfieConfig,
  type OcOutfitPreset,
} from './selfieTypesAndDefaults.js';

export function inferCardPreferredOcId(card?: {
  id?: string | null;
  personaName?: string | null;
}): string | undefined {
  if (!card) return undefined;
  const id = card.id?.trim() ?? '';
  const persona = card.personaName?.trim() ?? '';
  if (id === 'baimaoji-sister' || persona === '白毛姬') {
    return 'baimaoji_sister';
  }
  return undefined;
}

export function resolveActiveOcProfile(
  selfieCfg?: AiSelfieConfig,
  externalProfiles: readonly AiOcProfile[] = [],
  preferredAutoOcId?: string,
): AiOcProfile {
  const cfg = selfieCfg ?? DEFAULT_AI_SELFIE_CONFIG;

  if (cfg.ocPreset !== 'custom') {
    if (cfg.ocPreset && cfg.ocPreset !== 'auto') {
      const matched = externalProfiles.find((p) => p.id === cfg.ocPreset);
      if (matched) return matched;
    }
    if ((!cfg.ocPreset || cfg.ocPreset === 'auto') && preferredAutoOcId) {
      const preferred = externalProfiles.find((p) => p.id === preferredAutoOcId);
      if (preferred) return preferred;
    }
    if (externalProfiles.length > 0) {
      return externalProfiles[0]!;
    }
  }

  const normAppearance = normalizeOcAppearance(
    cfg.customOc.appearance || DEFAULT_CUSTOM_OC_CONFIG.appearance,
  );
  const portrait =
    normalizeOcCostumeTier(cfg.customOc.costumePortrait) ||
    normalizeOcCostumeTier(cfg.customOc.costumeUpper) ||
    normalizeOcCostumeTier(cfg.customOc.costumeFull) ||
    DEFAULT_CUSTOM_OC_CONFIG.costumePortrait;
  const upper = normalizeOcCostumeTier(cfg.customOc.costumeUpper) || portrait;
  const full = normalizeOcCostumeTier(cfg.customOc.costumeFull) || upper;
  const guard = cfg.customOc.silhouetteGuard.trim()
    ? ensureTrailingComma(cfg.customOc.silhouetteGuard)
    : '';

  const isDefaultCustomCostume =
    portrait === DEFAULT_CUSTOM_OC_CONFIG.costumePortrait &&
    upper === DEFAULT_CUSTOM_OC_CONFIG.costumeUpper &&
    full === DEFAULT_CUSTOM_OC_CONFIG.costumeFull &&
    !guard;

  return {
    id: 'custom',
    name: cfg.customOc.name.trim() || '自定义专属自设',
    description: '管理员自定义的专属自设外貌与三级景别服饰',
    visualSummaryZh: `自定义专属自设「${cfg.customOc.name.trim() || '自设'}」（外貌与服饰锚点已由后台锁定）`,
    appearance: normAppearance,
    costumePortrait: portrait,
    costumeUpper: upper,
    costumeFull: full,
    silhouetteGuard: guard,
    defaultThemeHint: 'warm natural ambient lighting, soft golden rim lighting, detailed background',
    ...(isDefaultCustomCostume ? { outfits: DEFAULT_CUSTOM_OC_WARDROBE } : {}),
  };
}

export function getOutfitOotdPool(outfit: OcOutfitPreset): 'sfw' | 'nsfw' {
  return outfit.ootdPool ?? (outfit.ootdEligible === false ? 'nsfw' : 'sfw');
}

export function listOcOutfits(oc: AiOcProfile): readonly OcOutfitPreset[] {
  if (oc.outfits && oc.outfits.length > 0) {
    return oc.outfits;
  }
  return [
    {
      id: `${oc.id}_default`,
      name: `${oc.name}·招牌穿搭`,
      summaryZh: oc.visualSummaryZh,
      ootdEligible: true,
      ...(oc.bodyAnchors ? { bodyAnchors: oc.bodyAnchors } : {}),
      costumePortrait: oc.costumePortrait,
      costumeUpper: oc.costumeUpper,
      costumeFull: oc.costumeFull,
      silhouetteGuard: oc.silhouetteGuard,
      themeHint: oc.defaultThemeHint,
    },
  ];
}

const dayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function resolveTimezoneDayNumber(nowMs: number, timezone = 'Asia/Shanghai'): number {
  const tzKey = timezone.trim() || 'Asia/Shanghai';
  let fmt = dayFormatterCache.get(tzKey);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: tzKey,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    } catch {
      fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    }
    dayFormatterCache.set(tzKey, fmt);
  }

  const parts = fmt.formatToParts(new Date(nowMs));
  let year = 2026;
  let month = 1;
  let day = 1;
  for (const part of parts) {
    if (part.type === 'year') year = Number.parseInt(part.value, 10) || 2026;
    else if (part.type === 'month') month = Number.parseInt(part.value, 10) || 1;
    else if (part.type === 'day') day = Number.parseInt(part.value, 10) || 1;
  }
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Resolve the active daily OOTD outfit (deterministic per calendar day in `timezone`).
 * Supports three rotation modes (`ootd` SFW pool, `ootd_nsfw` NSFW pool, `ootd_all` full wardrobe)
 * plus explicit single-outfit locking by outfit `id`.
 */
export function resolveActiveOcOutfit(params: {
  oc: AiOcProfile;
  selfieCfg?: AiSelfieConfig;
  nowMs?: number;
  timezone?: string;
}): OcOutfitPreset {
  const { oc, selfieCfg, nowMs = Date.now(), timezone = 'Asia/Shanghai' } = params;
  const outfits = listOcOutfits(oc);
  const mode = selfieCfg?.outfitMode?.trim() || 'ootd';

  let candidatePool: readonly OcOutfitPreset[];
  if (mode === 'ootd') {
    candidatePool = outfits.filter((o) => getOutfitOotdPool(o) === 'sfw');
  } else if (mode === 'ootd_nsfw') {
    candidatePool = outfits.filter((o) => getOutfitOotdPool(o) === 'nsfw');
  } else if (mode === 'ootd_all') {
    candidatePool = outfits;
  } else {
    const locked = outfits.find((o) => o.id === mode);
    if (locked) return locked;
    candidatePool = outfits.filter((o) => getOutfitOotdPool(o) === 'sfw');
  }

  const pool = candidatePool.length > 0 ? candidatePool : outfits;
  const dayNumber = resolveTimezoneDayNumber(nowMs, timezone);
  const offset = Math.max(0, Math.trunc(selfieCfg?.ootdOffset ?? 0));
  const index = (((dayNumber + offset) % pool.length) + pool.length) % pool.length;
  return pool[index]!;
}

const HEADWEAR_CLAUSE_RE =
  /\b(?:straw\s+hat|sun\s+hat|straw\s+sun\s+hat|hat|beret|cap|bonnet|beanie|fedora|sunhat|baseball\s+cap|visor)\b/i;

export function stripHeadwearFromHairAccessory(hairAccessory: string): string {
  const kept = hairAccessory
    .split(',')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && !HEADWEAR_CLAUSE_RE.test(segment));
  return kept.length > 0 ? `${kept.join(', ')},` : '';
}

export function composeOcAppearanceForOutfit(
  oc: AiOcProfile,
  outfit?: OcOutfitPreset,
  options?: { stripHeadwear?: boolean },
): string {
  const sanitizeHair = (raw: string): string =>
    options?.stripHeadwear ? stripHeadwearFromHairAccessory(raw) : raw;

  if (oc.baseAppearance) {
    const rawHairPart = outfit?.hairAccessory?.trim()
      ? outfit.hairAccessory.trim()
      : (oc.defaultHairAccessory?.trim() ?? '');
    const hairPart = rawHairPart ? sanitizeHair(rawHairPart) : '';
    const combined = hairPart ? `${oc.baseAppearance} ${hairPart}` : oc.baseAppearance;
    return normalizeOcAppearance(combined);
  }
  if (outfit?.hairAccessory?.trim()) {
    const hairPart = sanitizeHair(outfit.hairAccessory.trim());
    return hairPart
      ? normalizeOcAppearance(`${oc.appearance} ${hairPart}`)
      : normalizeOcAppearance(oc.appearance);
  }
  return oc.appearance;
}

export function matchesOutfitKeywords(outfit: OcOutfitPreset, rawText: string): boolean {
  const contentLower = rawText.trim().toLowerCase();
  if (!contentLower) return false;
  for (const kw of outfit.keywordsZh ?? []) {
    const kwLower = kw.trim().toLowerCase();
    if (kwLower.length >= 2 && contentLower.includes(kwLower)) {
      return true;
    }
  }
  return false;
}

export function matchWardrobeOutfitByKeywords(
  oc: AiOcProfile,
  rawText: string,
  preferredOutfitId?: string,
): OcOutfitPreset | undefined {
  const contentLower = rawText.trim().toLowerCase();
  if (!contentLower) return undefined;
  let bestMatch: OcOutfitPreset | undefined;
  let bestLen = 0;
  for (const outfit of listOcOutfits(oc)) {
    for (const kw of outfit.keywordsZh ?? []) {
      const kwLower = kw.trim().toLowerCase();
      if (kwLower.length < 2 || !contentLower.includes(kwLower)) continue;
      if (kwLower.length > bestLen) {
        bestMatch = outfit;
        bestLen = kwLower.length;
      } else if (
        kwLower.length === bestLen &&
        preferredOutfitId &&
        outfit.id === preferredOutfitId &&
        bestMatch?.id !== preferredOutfitId
      ) {
        bestMatch = outfit;
      }
    }
  }
  return bestMatch;
}

export function findShotOutfitPreset(params: {
  oc: AiOcProfile;
  activeOutfit?: OcOutfitPreset;
  requestedOutfitId?: string;
  userContent: string;
}): OcOutfitPreset {
  const outfits = listOcOutfits(params.oc);
  const reqId = params.requestedOutfitId?.trim();
  if (reqId) {
    const byId = outfits.find((o) => o.id === reqId);
    if (byId) return byId;
  }

  const byKeyword = matchWardrobeOutfitByKeywords(
    params.oc,
    params.userContent,
    params.activeOutfit?.id,
  );
  if (byKeyword) return byKeyword;

  return params.activeOutfit ?? outfits[0]!;
}

export function hasWardrobeKeywordHit(oc: AiOcProfile, userContent: string): boolean {
  return matchWardrobeOutfitByKeywords(oc, userContent) !== undefined;
}

export interface InferredGarmentMods {
  legwear?: string;
  footwear?: string;
  barefoot?: boolean;
  stripShoes?: boolean;
}

interface LegwearPatternRule {
  regex: RegExp;
  legwear: string;
  barefoot: boolean;
}

const HYPOTHETICAL_CLAUSE_RE =
  /(?:说不定|等会儿|待会儿|如果|要是|下次|改天)[^，。！？!?,;\n]{0,18}/gu;
const REFUSAL_WEAR_CLAUSE_RE =
  /(?:才不穿|不给你穿|才不换|不给你换|不想穿|拒绝穿)[^，。！？!?,;\n]{0,14}/gu;

const BAREFOOT_LEGWEAR_TAGS = 'bare legs, barefoot, no socks, no shoes';

const LEGWEAR_NOUN_SOURCE =
  '(?:(?:撕破|撕开|扯破|扯开|破洞|战损|开裆|超薄|油亮|吊带|蝴蝶结|黑色?|白色?|肉色|裸色|灰色?|酒红)?(?:黑丝(?:连裤袜|大腿袜|过膝袜|吊袜带)?|白丝(?:连裤袜|大腿袜|过膝袜|长筒袜|吊袜带|袜)?|黑色(?:丝袜|连裤袜|过膝袜|长筒袜)|白色(?:丝袜|连裤袜|过膝袜|长筒袜)|肉色丝袜|裸色丝袜|肉丝|灰色丝袜|灰丝|渔网袜|黑网袜|网袜|丝袜|连裤袜|裤袜|过膝袜|大腿袜|长筒袜|白及膝袜|及膝袜|吊带袜|小腿袜|棉袜|袜子|鞋袜))';

const OTHER_GARMENT_OBJECT_SOURCE =
  '(?:衣服?|外套|上衣|衬衫|毛衣|裙子?|短裙|裤子?|短裤|内衣|内裤|胖次|胸罩|比基尼|鞋|靴)';

const LEGWEAR_REMOVAL_RES: readonly RegExp[] = [
  // Verb-before-noun removal / absence: 脱黑丝 / 脱掉破洞黑丝 / 彻底剥干净黑丝 / 没了黑丝 / 别穿黑丝 / 不穿黑丝 / 没穿袜子
  new RegExp(
    `(?<!别|不要|不用|不必|不许|不准|不能|没|未)(?:脱掉?|脱下|脱了|脱光|脱去|脱干净|扒下?|扒掉|扒了|褪下?|褪掉|褪去|褪了|褪到底|剥下?|剥掉|剥了|剥离|剥干净|摘下?|摘掉|扔掉|不要(?!脱|扒|褪|剥|摘|扔)穿?|不穿|别穿|没穿|没了|没有(?!脱|扒|褪|剥|摘|扔))[^，。！？!?,;；\\n穿换套配留再又]{0,16}?${LEGWEAR_NOUN_SOURCE}`,
    'gu',
  ),
  // Noun-before-verb (topic-comment / 把-construction) removal / absence:
  // 黑丝脱了吧 / 把黑丝脱了 / 把黑丝完完全全脱干净啦 / 把破洞黑丝从我腿上剥掉 / 破洞黑丝往下卷 / 连一丝黑丝都没剩
  new RegExp(
    `(?:(?:把|将)[^，。！？!?,;；\\n]{0,20}?)?${LEGWEAR_NOUN_SOURCE}[^，。！？!?,;；\\n穿换套配留鞋靴裙衣裤衫]{0,14}?(?:(?<!别|不要|不用|不必|不许|不准|不能|不|没|未)(?:(?:脱|扒|褪|剥|摘|扔)(?!不|(?:掉|了|下)?${OTHER_GARMENT_OBJECT_SOURCE})(?:掉|下(?:来|去)?|了|吧|啦|光|去|干净|离|到底|一边|一旁|开){0,2}|往下(?:卷|褪|扒|脱|拉)|扯(?:下来|掉))|不要了|不用穿了?|别穿了?|不穿了?|没穿|都没(?:剩|留|有|了)|全没了?|没剩|没留)`,
    'gu',
  ),
  // Complaint that stockings are still on: 怎么还穿着黑丝 / 黑丝怎么还没脱
  new RegExp(
    `(?:怎么|咋|为啥|为什么)[^，。！？!?,;；\\n]{0,8}(?:还|又)?(?:穿着|留着|没脱|没剥|没扒)[^，。！？!?,;；\\n穿换套配]{0,10}${LEGWEAR_NOUN_SOURCE}|${LEGWEAR_NOUN_SOURCE}[^，。！？!?,;；\\n穿换套配]{0,6}(?:怎么|咋|为啥|为什么)[^，。！？!?,;；\\n]{0,4}(?:还|又)?(?:没脱|没剥|没扒|穿着)`,
    'gu',
  ),
];

const EXPLICIT_BARE_LEGS_FEET_RE =
  /(?:光着?脚丫?|赤足|裸足|光着?腿(?!神器)|裸腿|赤裸(?:光滑的)?(?:玉腿|长腿|双腿))/gu;

const LEGWEAR_RULES: readonly LegwearPatternRule[] = [
  {
    regex:
      /(?:撕破|撕开|扯破|扯开|破洞|战损)[\p{L}]{0,4}(?:黑丝|丝袜)|(?:黑丝|丝袜)[\p{L}]{0,4}(?:撕破|撕开|扯破|扯开|破洞)/gu,
    legwear: 'torn sheer black pantyhose, ripped black nylon tights',
    barefoot: false,
  },
  {
    regex:
      /(?:吊带黑丝|黑丝吊袜带|黑丝大腿袜|黑丝过膝袜|黑色过膝袜|黑色长筒袜)/gu,
    legwear: 'sheer black lace-top thighhigh stockings, garter straps',
    barefoot: false,
  },
  {
    regex: /(?:超薄黑丝|油亮黑丝|黑丝连裤袜|黑色丝袜|黑色连裤袜|黑丝)/gu,
    legwear: 'sheer black pantyhose, black nylon tights',
    barefoot: false,
  },
  {
    regex:
      /(?:撕破|撕开|扯破|扯开|开裆|破洞|战损)[\p{L}]{0,4}白丝|白丝[\p{L}]{0,4}(?:撕破|撕开|扯破|扯开|开裆|破洞)/gu,
    legwear: 'crotchless sheer white pantyhose',
    barefoot: false,
  },
  {
    regex:
      /(?:吊带白丝|白丝吊袜带|蝴蝶结白丝(?:袜)?|白丝大腿袜|白丝过膝袜|白色过膝袜|白色长筒袜|白丝长筒袜|白及膝袜)/gu,
    legwear: 'sheer white lace-top thighhigh stockings',
    barefoot: false,
  },
  {
    regex: /(?:超薄白丝|白丝连裤袜|白色丝袜|白色连裤袜|白丝)/gu,
    legwear: 'sheer white pantyhose',
    barefoot: false,
  },
  {
    regex: /(?:肉色丝袜|裸色丝袜|肉丝)/gu,
    legwear: 'sheer nude pantyhose, skin-tone nylon tights',
    barefoot: false,
  },
  {
    regex: /(?:灰色丝袜|灰丝)/gu,
    legwear: 'sheer grey pantyhose, grey tights',
    barefoot: false,
  },
  {
    regex: /(?:渔网袜|黑网袜|网袜)/gu,
    legwear: 'black fishnet pantyhose, fishnet stockings',
    barefoot: false,
  },
  {
    regex: /(?:换上?|穿上?|套上?)(?:这双|那条|一条|一双)?丝袜/gu,
    legwear: 'sheer black pantyhose, black nylon tights',
    barefoot: false,
  },
];

const FOOTWEAR_REMOVAL_RES: readonly RegExp[] = [
  /(?<!别|不要|不用|不必|不许|不准|不能|没|未)(?:脱掉?|脱下|脱了|剥掉?|踢掉|甩掉|不要(?!脱|扒|褪|剥|摘|扔)穿?|不穿|别穿|没穿)[^，。！？!?,;；\n穿换套配留再又]{0,8}?(?:白高跟|黑高跟|细高跟|高跟鞋?|靴子?|短靴|长靴|皮鞋|鞋子?)/gu,
  /(?:(?:把|将)[^，。！？!?,;；\n]{0,8}?)?(?:白高跟|黑高跟|细高跟|高跟鞋?|靴子?|短靴|长靴|皮鞋|鞋子?)[^，。！？!?,;；\n穿换套配留]{0,8}?(?:(?<!别|不要|不用|不必|不许|不准|不能|不|没|未)(?:(?:脱|剥|踢|甩|扔)(?!不)(?:掉|下(?:来|去)?|了|吧|啦|光|一边|一旁){0,2})|不要了|不用穿了?|别穿了?|不穿了?|没穿)/gu,
];

const FOOTWEAR_WEAR_RULES: readonly { regex: RegExp; footwear: string }[] = [
  { regex: /白高跟/gu, footwear: 'glossy white stiletto high heels' },
  { regex: /黑高跟|细高跟|高跟鞋/gu, footwear: 'glossy black stiletto high heels' },
];

function maskRegexSpans(
  input: string,
  regexes: readonly RegExp[],
): { masked: string; maxEndIdx: number } {
  let maxEndIdx = -1;
  let current = input;
  for (const regex of regexes) {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(current)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const endIdx = m.index + m[0].length;
      if (endIdx > maxEndIdx) {
        maxEndIdx = endIdx;
      }
      // Replace by UTF-16 code-unit length so subsequent indices remain aligned
      const start = m.index;
      current = `${current.slice(0, start)}${' '.repeat(m[0].length)}${current.slice(endIdx)}`;
    }
  }
  return { masked: current, maxEndIdx };
}

export function inferGarmentModsFromText(rawText: string): InferredGarmentMods {
  const cleaned = rawText
    .replace(HYPOTHETICAL_CLAUSE_RE, ' ')
    .replace(REFUSAL_WEAR_CLAUSE_RE, ' ')
    .trim();
  if (!cleaned) return {};

  // 1. Detect & mask legwear removal / absence clauses BEFORE positive rules so
  //    nouns inside "黑丝脱了吧" / "把破洞黑丝剥掉" / "连一丝黑丝都没剩" cannot fire positive rules.
  const { masked: maskedLegwearText, maxEndIdx: removalEndIdx } = maskRegexSpans(
    cleaned,
    LEGWEAR_REMOVAL_RES,
  );
  let bestEndIdx = removalEndIdx;
  let chosen: { legwear: string; barefoot: boolean } | undefined =
    removalEndIdx >= 0 ? { legwear: BAREFOOT_LEGWEAR_TAGS, barefoot: true } : undefined;

  EXPLICIT_BARE_LEGS_FEET_RE.lastIndex = 0;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = EXPLICIT_BARE_LEGS_FEET_RE.exec(maskedLegwearText)) !== null) {
    const endIdx = bareMatch.index + bareMatch[0].length;
    if (endIdx > bestEndIdx) {
      bestEndIdx = endIdx;
      chosen = { legwear: BAREFOOT_LEGWEAR_TAGS, barefoot: true };
    }
  }

  for (const rule of LEGWEAR_RULES) {
    rule.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(maskedLegwearText)) !== null) {
      const endIdx = m.index + m[0].length;
      if (endIdx > bestEndIdx) {
        bestEndIdx = endIdx;
        chosen = { legwear: rule.legwear, barefoot: rule.barefoot };
      }
    }
  }

  let footwear: string | undefined;
  let stripShoes = false;
  if (!chosen?.barefoot) {
    const { masked: maskedFootwearText, maxEndIdx: footwearRemovalEndIdx } = maskRegexSpans(
      cleaned,
      FOOTWEAR_REMOVAL_RES,
    );
    let bestFootwearEndIdx = footwearRemovalEndIdx;
    if (footwearRemovalEndIdx >= 0) {
      stripShoes = true;
    }
    for (const rule of FOOTWEAR_WEAR_RULES) {
      rule.regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.regex.exec(maskedFootwearText)) !== null) {
        const endIdx = m.index + m[0].length;
        if (endIdx > bestFootwearEndIdx) {
          bestFootwearEndIdx = endIdx;
          footwear = rule.footwear;
          stripShoes = false;
        }
      }
    }
  }

  return {
    ...(chosen ? { legwear: chosen.legwear, barefoot: chosen.barefoot } : {}),
    ...(footwear ? { footwear } : {}),
    ...(stripShoes ? { stripShoes: true } : {}),
  };
}

const EXISTING_LEGWEAR_TAG_RE =
  /\b(?:thighhighs?|thigh-high\s+socks?|knee-high\s+socks?|over-the-knee\s+(?:[\w-]+\s+)*socks?|ankle\s+socks?|lounge\s+socks?|tabi\s+socks?|socks?|stockings?|pantyhose|tights|legwear|garter\s+straps?|garter\s+belt|bare\s+(?:[\w-]+\s+){0,2}legs?|no\s+socks?|vertical\s+diamond\s+motif\s+along\s+shins)\b/i;

const EXISTING_FOOTWEAR_TAG_RE =
  /\b(?:boots?|shoes?|loafers?|sandals?|pumps?|heels?|mary\s+janes?|sneakers?|slippers?|bare\s+(?:[\w-]+\s+){0,2}feet|barefoot|no\s+shoes?)\b/i;

const BARE_FOOT_ONLY_TAG_RE = /\b(?:bare\s+(?:[\w-]+\s+){0,2}feet|barefoot)\b/i;

export function applyGarmentModsToCostume(
  costumeLine: string,
  mods: InferredGarmentMods,
): string {
  if (!mods.legwear && !mods.footwear && !mods.barefoot && !mods.stripShoes) {
    return costumeLine;
  }
  const tags = splitTopLevelTags(costumeLine);
  const bodyTags: string[] = [];
  const keptFootwearTags: string[] = [];

  for (const rawTag of tags) {
    const tag = rawTag.trim();
    if (!tag) continue;
    if ((mods.legwear || mods.barefoot) && EXISTING_LEGWEAR_TAG_RE.test(tag)) {
      continue;
    }
    if (EXISTING_FOOTWEAR_TAG_RE.test(tag)) {
      if (mods.barefoot || mods.footwear || mods.stripShoes) {
        continue;
      }
      if (mods.legwear && BARE_FOOT_ONLY_TAG_RE.test(tag)) {
        continue;
      }
      keptFootwearTags.push(tag);
      continue;
    }
    bodyTags.push(tag);
  }

  if (mods.legwear) {
    bodyTags.push(...splitTopLevelTags(mods.legwear));
  }
  if (mods.footwear && !mods.barefoot) {
    bodyTags.push(...splitTopLevelTags(mods.footwear));
  } else if (mods.stripShoes && !mods.barefoot) {
    bodyTags.push('no shoes');
  }
  bodyTags.push(...keptFootwearTags);

  return ensureTrailingComma(bodyTags.join(', '));
}

const GUARD_WEARING_LEGWEAR_RE = /\b(?:thighhighs?|stockings?|tights|pantyhose|legwear|socks?)\b/i;
const GUARD_BARE_LEGWEAR_RE =
  /\b(?:bare\s+(?:[\w-]+\s+){0,2}legs?|bare\s+(?:[\w-]+\s+){0,2}feet|barefoot)\b/i;
const GUARD_WEARING_FOOTWEAR_RE = /\b(?:shoes?|boots?|heels?|loafers?|sandals?|pumps?)\b/i;

export function filterConflictingGarmentGuardTerms(
  terms: string,
  mods: InferredGarmentMods,
): string {
  if (!mods.legwear && !mods.footwear && !mods.barefoot && !mods.stripShoes) {
    return terms;
  }
  const kept = terms
    .split(',')
    .map((t) => t.trim())
    .filter((t) => {
      if (!t) return false;
      if (mods.barefoot && GUARD_BARE_LEGWEAR_RE.test(t)) return false;
      if (mods.legwear && !mods.barefoot && GUARD_WEARING_LEGWEAR_RE.test(t)) return false;
      if (mods.footwear && !mods.barefoot && GUARD_WEARING_FOOTWEAR_RE.test(t)) return false;
      return true;
    });
  return kept.join(', ');
}

export function inferThemeCostumeFallback(userContent: string, nsfw: boolean): string | undefined {
  if (/兔女郎/.test(userContent)) {
    return nsfw
      ? 'playboy bunny, bunny ears headband, bowtie collar, wrist cuffs, open crotch fishnet pantyhose, micro bunny leotard pulled aside, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless'
      : 'playboy bunny, bunny ears headband, strapless velvet bunny leotard, bowtie collar, wrist cuffs, sheer pantyhose';
  }
  if (/女仆/.test(userContent)) {
    return nsfw
      ? 'french maid, maid headdress, ribbon choker, open frilly apron, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, garter stockings'
      : 'classic maid dress, white frilly apron, maid headdress, ribbon choker, thighhighs';
  }
  if (/死库水/.test(userContent)) {
    return nsfw
      ? 'school swimsuit pulled aside, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, wet skin'
      : 'navy one-piece school swimsuit, bare shoulders, wet skin';
  }
  if (/比基尼|泳装|泳衣/.test(userContent)) {
    return nsfw
      ? 'micro bikini untied, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties'
      : 'halter bikini swimsuit, bare shoulders, midriff';
  }
  if (/旗袍/.test(userContent)) {
    return nsfw
      ? 'unbuttoned high-slit qipao, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, pelvic curtain lifted'
      : 'fitted floral brocade qipao, mandarin collar, high side slit';
  }
  if (/护士/.test(userContent)) {
    return nsfw
      ? 'unbuttoned nurse dress open, nurse cap, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, white thighhigh stockings'
      : 'fitted white nurse uniform, nurse cap, white thighhighs';
  }
  if (/(?<![a-zA-Z])ol(?:装|制服)?|职业装|秘书装|包臀裙|西装套裙/i.test(userContent)) {
    return nsfw
      ? 'unbuttoned white dress shirt open, black pencil mini skirt pushed up, torn open-crotch sheer black pantyhose, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties'
      : 'fitted white collared dress shirt, black pencil mini skirt, sheer black pantyhose, black stiletto heels';
  }
  if (/体操服|运动服|瑜伽裤|健身服/.test(userContent)) {
    return nsfw
      ? 'pulled-up athletic crop top, yoga shorts pulled down, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties'
      : 'sleeveless athletic crop top, high-waisted fitted yoga shorts, toned midriff, sneakers';
  }
  if (/巫女/.test(userContent)) {
    return nsfw
      ? 'loosened white miko kosode off shoulders, crimson hakama untied and open, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties'
      : 'traditional red and white miko shrine maiden attire, detached white sleeves, crimson hakama skirt, white tabi socks';
  }
  if (/修女/.test(userContent)) {
    return nsfw
      ? 'open black nun habit, nun veil, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, garter thighhigh stockings'
      : 'black and white gothic nun habit, nun veil, gold cross necklace, high side slit skirt, sheer thighhighs';
  }
  if (/晚礼服|礼服裙|抹胸裙/.test(userContent)) {
    return nsfw
      ? 'strapless satin evening dress pulled down, high slit open, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties'
      : 'elegant strapless satin evening dress, bare shoulders, high side slit, long gloves';
  }
  if (/情趣内衣|蕾丝内衣|黑蕾丝内衣|白蕾丝内衣|内衣秀/.test(userContent)) {
    return nsfw
      ? 'unfastened sheer black lace lingerie, open bra, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, garter straps, sheer black stockings'
      : 'delicate black floral lace bralette and matching lace trim shorts, sheer silk robe draped over shoulders, garter stockings';
  }
  if (/男友衬衫|大衬衫/.test(userContent)) {
    return nsfw
      ? 'unbuttoned oversized white dress shirt completely open, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no bra, no panties'
      : 'oversized white button-up boyfriend shirt, bare shoulders, shirt hem covering hips, bare legs';
  }
  if (/猫娘/.test(userContent)) {
    return nsfw
      ? 'black cat ears headband, bell ribbon choker, topless, bare breasts, nipples, bottomless, pussy, pink pussy, hairless, no panties, cat tail ornament, thighhighs'
      : 'black cat ears headband, bell ribbon choker, frilly off-shoulder crop top, pleated mini skirt, cat tail ornament, thighhighs';
  }
  return undefined;
}
