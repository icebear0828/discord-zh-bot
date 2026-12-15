import { clampInt, formatDateKeyInTz, isRecord } from '../../../utils/common.js';
import type { LlmChatMessage } from '../../llmClient.js';
import { normalizeUrlForDedupe } from './searxngProvider.js';
import type {
  SearchFastFilterResult,
  SearchLlmClientLike,
  SearchRouterDecision,
  WebSearchRecentTurn,
  WebSearchTimeRange,
} from './searchTypes.js';

export const DEFAULT_ROUTER_TIMEOUT_MS = 6_000;
export const MAX_ROUTER_QUERIES = 2;
export const MAX_ROUTER_FETCH_URLS = 2;

const MAX_RECENT_CONTEXT_TURNS = 3;
const MAX_RECENT_TURN_CHARS = 200;
const MAX_USER_TEXT_CHARS = 600;
const MAX_QUERY_CHARS = 120;

const VALID_TIME_RANGES: ReadonlySet<WebSearchTimeRange> = new Set([
  'day',
  'week',
  'month',
  'year',
]);

const IGNORED_MEDIA_HOSTS = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
  'discordapp.com',
  'discordapp.net',
  'tenor.com',
  'giphy.com',
]);

const IGNORED_MEDIA_HOST_SUFFIXES = [
  '.discordapp.com',
  '.discordapp.net',
  '.tenor.com',
  '.giphy.com',
];

const IGNORED_MEDIA_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg|mp4|mov|webm|mkv|avi|mp3|wav|ogg|flac|m4a)$/i;

const EXPLICIT_SEARCH_TRIGGER_RE =
  /(?:帮我|帮忙|替我|给我|去|上网|联网|网上)?(?:搜索一下|搜一下|查一下|搜一搜|查一查|搜搜|查查|搜下|查下)|(?:帮我|帮忙|替我|给我|上网|联网|网上)(?:搜索|搜|查|查询)|(?:百度|谷歌|必应|google|bing)一下/i;

const HEURISTIC_TRIGGER_STRIP_RE =
  /(?:帮我|帮忙|替我|给我|去|上网|联网|网上)?(?:搜索一下|搜一下|查一下|搜一搜|查一查|搜搜|查查|搜下|查下)|(?:帮我|帮忙|替我|给我|上网|联网|网上)(?:搜索|搜|查|查询)|(?:百度|谷歌|必应|google|bing)一下/gi;

const FACTUAL_SIGNAL_RE =
  /最新|今天|现在|今年|明年|昨天|近期|最近|202\d|价格|多少钱|报价|股价|市值|汇率|金价|油价|币价|天气|气温|台风|攻略|教程|版本|更新|补丁|发售|发布|上市|上线|定档|几号|几点|什么时候|多久|是谁|谁是|什么意思|啥意思|什么梗|真的假的|真假|辟谣|新闻|热搜|头条|排名|排行|榜单|销量|票房|评分|配置|参数|性能|对比|区别|评测|怎么买|哪里买|官网|官方|出处|来源|链接|网址|地址|比分|赛程|冠军|财报|政策|规定/i;

const PURE_GREETING_OR_BANTER_RE =
  /^(?:你好|您好|哈喽|哈罗|hello|hi|hey|早|早安|早上好|中午好|下午好|晚上好|晚安|拜拜|再见|在吗|在不在|在嘛|哈哈+|呵呵+|嘿嘿+|呜呜+|嗯+|哦+|噢+|好滴|好的|好呀|好哒|收到|谢谢你?|感谢|没事|没事儿|草|笑死|确实|懂了|贴贴|抱抱|亲亲|想你了?|爱你|么么哒?|加油|辛苦了)[啊呀呢嘛吧哦喔啦~～！!？?\s]*$/i;

const PURE_BANTER_QUESTION_RE =
  /^(?:你|你们)?(?:在干嘛|干嘛呢|干啥呢|在忙吗|忙吗|吃了吗|吃饭了吗|睡了吗|睡了没|醒了吗|起床了吗|还好吗|怎么了|怎么啦|开心吗|想我了吗|爱我吗|好不好|行不行|可不可以|可以吗|真的吗)[啊呀呢嘛吧~～？?！!\s]*$/i;

const SELFIE_REQUEST_RE =
  /(?:(?:发张|拍张|来张|给(?:我|大家)?拍|看看|看下|换套衣服|换身衣服).{0,8}(?:自拍|照|照片|涩图|色图|腿|脚|胸|丝袜|胖次|穿搭)|(?:自拍|拍照|拍张照|涩图|色图)(?:好不好|行不行|可不可以|给我|看看|发我|一下)?$)/i;

const URL_CANDIDATE_RE = /https?:\/\/[^\s<>"'`“”‘’「」『』【】，。！？；：、]+/gi;

const DISCORD_TOKEN_RE = /<a?:\w+:\d+>|<@!?\d+>|<#\d+>|<@&\d+>/g;

function trimUrlTrailingPunctuation(rawCandidate: string): string {
  let candidate = rawCandidate.trim();
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (!last) break;
    if ('.,!?;:]}>，。！？；：、】）》」』'.includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const openCount = (candidate.match(/\(/g) ?? []).length;
      const closeCount = (candidate.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return candidate;
}

function isIgnoredMediaUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (IGNORED_MEDIA_HOSTS.has(host)) return true;
  for (const suffix of IGNORED_MEDIA_HOST_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }
  if (IGNORED_MEDIA_EXT_RE.test(parsed.pathname)) {
    return true;
  }
  return false;
}

export function extractFetchableUrls(rawUserText: string): string[] {
  const matches = rawUserText.match(URL_CANDIDATE_RE);
  if (!matches || matches.length === 0) return [];

  const seen = new Set<string>();
  const urls: string[] = [];

  for (const rawMatch of matches) {
    const cleaned = trimUrlTrailingPunctuation(rawMatch);
    if (!cleaned) continue;
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (isIgnoredMediaUrl(parsed)) continue;

    const dedupeKey = normalizeUrlForDedupe(parsed.toString());
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    urls.push(parsed.toString());
  }

  return urls;
}

function stripNonTextNoise(rawUserText: string): string {
  return rawUserText
    .replace(URL_CANDIDATE_RE, ' ')
    .replace(DISCORD_TOKEN_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildHeuristicQuery(rawUserText: string): string {
  const stripped = stripNonTextNoise(rawUserText)
    .replace(HEURISTIC_TRIGGER_STRIP_RE, ' ')
    .replace(/^(?:一下|下|关于|帮我|给我|请|请问|那个|这个)\s*/i, '')
    .replace(/^[\s,，:：。!！?？~～]+|[\s,，:：。!！?？~～]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, MAX_QUERY_CHARS);
}

export function evaluateSearchFastFilter(
  rawUserText: string,
  options: { voiceMode?: boolean } = {},
): SearchFastFilterResult {
  const trimmed = rawUserText.trim();
  if (!trimmed) {
    return {
      shouldRoute: false,
      explicitTrigger: false,
      directUrls: [],
      reason: 'empty',
    };
  }

  const explicitTrigger = EXPLICIT_SEARCH_TRIGGER_RE.test(trimmed);
  const directUrls = extractFetchableUrls(trimmed);
  const heuristicQuery = buildHeuristicQuery(trimmed);

  if (options.voiceMode) {
    if (explicitTrigger) {
      return {
        shouldRoute: true,
        explicitTrigger: true,
        directUrls,
        reason: 'explicit_trigger',
        ...(heuristicQuery ? { heuristicQuery } : {}),
      };
    }
    return {
      shouldRoute: false,
      explicitTrigger: false,
      directUrls: [],
      reason: 'voice_no_explicit_trigger',
    };
  }

  if (explicitTrigger) {
    return {
      shouldRoute: true,
      explicitTrigger: true,
      directUrls,
      reason: 'explicit_trigger',
      ...(heuristicQuery ? { heuristicQuery } : {}),
    };
  }

  if (directUrls.length > 0) {
    return {
      shouldRoute: true,
      explicitTrigger: false,
      directUrls,
      reason: 'direct_url',
      ...(heuristicQuery ? { heuristicQuery } : {}),
    };
  }

  const plainText = stripNonTextNoise(trimmed);
  if (!plainText) {
    return {
      shouldRoute: false,
      explicitTrigger: false,
      directUrls: [],
      reason: 'empty',
    };
  }

  if (PURE_GREETING_OR_BANTER_RE.test(plainText) || PURE_BANTER_QUESTION_RE.test(plainText)) {
    return {
      shouldRoute: false,
      explicitTrigger: false,
      directUrls: [],
      reason: 'banter_or_greeting',
    };
  }

  if (SELFIE_REQUEST_RE.test(plainText)) {
    return {
      shouldRoute: false,
      explicitTrigger: false,
      directUrls: [],
      reason: 'selfie_request',
    };
  }

  if (FACTUAL_SIGNAL_RE.test(plainText)) {
    return {
      shouldRoute: true,
      explicitTrigger: false,
      directUrls: [],
      reason: 'factual_signal',
      ...(heuristicQuery ? { heuristicQuery } : {}),
    };
  }

  if (/[?？]/.test(plainText) && plainText.length >= 4) {
    return {
      shouldRoute: true,
      explicitTrigger: false,
      directUrls: [],
      reason: 'question_signal',
      ...(heuristicQuery ? { heuristicQuery } : {}),
    };
  }

  return {
    shouldRoute: false,
    explicitTrigger: false,
    directUrls: [],
    reason: 'no_signal',
  };
}

export interface DecideSearchWithLlmParams {
  llmClient: SearchLlmClientLike;
  routerModel: string;
  rawUserText: string;
  recentContext?: ReadonlyArray<WebSearchRecentTurn>;
  timezone: string;
  nowMs?: number;
  fastFilter: SearchFastFilterResult;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function buildRouterMessages(params: {
  dateKey: string;
  timezone: string;
  rawUserText: string;
  recentContext?: ReadonlyArray<WebSearchRecentTurn>;
  directUrls: ReadonlyArray<string>;
}): LlmChatMessage[] {
  const systemPrompt = [
    '你是 Discord 聊天机器人的联网搜索路由器。',
    '判断用户最新消息是否需要联网搜索或读取用户提供的网页链接，并生成简洁高信息密度的搜索词。',
    '规则：',
    '1. 闲聊、情绪互动、角色扮演、主观建议、写文案或上下文已明确回答的内容 => needSearch=false。',
    '2. 实时信息、新闻、价格、股价、汇率、天气、发售/更新、攻略、事实核查、明确要求搜索、或需阅读用户提供的链接 => needSearch=true。',
    '3. queries 最多 2 条，每条简短精准，必要时结合最近对话补全代词指代；仅需读取链接时 queries 可为空数组。',
    '4. fetchUrls 最多 2 条，且只能从用户消息里实际给出的链接中选择，禁止编造链接。',
    '5. timeRange 仅在强时效需求时填写："day"|"week"|"month"|"year"，否则省略。',
    '6. 只输出严格 JSON 对象，禁止 Markdown 代码块与任何解释：{"needSearch":boolean,"queries":string[],"fetchUrls"?:string[],"timeRange"?:"day"|"week"|"month"|"year"}',
  ].join('\n');

  const contextLines: string[] = [];
  const compactRecent = (params.recentContext ?? []).slice(-MAX_RECENT_CONTEXT_TURNS);
  for (const turn of compactRecent) {
    const cleanTurn = turn.text.replace(/\s+/g, ' ').trim().slice(0, MAX_RECENT_TURN_CHARS);
    if (!cleanTurn) continue;
    const roleLabel = turn.role === 'assistant' ? '助手' : '用户';
    contextLines.push(`${roleLabel}：${cleanTurn}`);
  }

  const userLines: string[] = [
    `当前日期：${params.dateKey}（时区：${params.timezone || 'Asia/Shanghai'}）`,
  ];
  if (contextLines.length > 0) {
    userLines.push('最近对话：', ...contextLines);
  }
  if (params.directUrls.length > 0) {
    userLines.push(`消息中的网页链接：${params.directUrls.slice(0, MAX_ROUTER_FETCH_URLS).join(' , ')}`);
  }
  userLines.push(`用户最新消息：${params.rawUserText.trim().slice(0, MAX_USER_TEXT_CHARS)}`);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userLines.join('\n') },
  ];
}

function stripFencesAndExtractJsonText(rawContent: string): string {
  const withoutThink = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(withoutThink);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return withoutThink;
}

function parseRouterJsonRecord(rawContent: string): Record<string, unknown> | null {
  const stripped = stripFencesAndExtractJsonText(rawContent);
  if (!stripped) return null;

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(stripped);
  if (direct) return direct;

  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParse(stripped.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

function parseTimeRange(raw: unknown): WebSearchTimeRange | undefined {
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (VALID_TIME_RANGES.has(lower as WebSearchTimeRange)) {
    return lower as WebSearchTimeRange;
  }
  return undefined;
}

function sanitizeRouterQueries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_ROUTER_QUERIES) break;
  }
  return out;
}

function sanitizeRouterFetchUrls(
  raw: unknown,
  allowedDirectUrls: ReadonlyArray<string>,
): string[] {
  if (!Array.isArray(raw) || allowedDirectUrls.length === 0) return [];
  const allowedByNormalized = new Map<string, string>();
  for (const allowed of allowedDirectUrls) {
    allowedByNormalized.set(normalizeUrlForDedupe(allowed), allowed);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const norm = normalizeUrlForDedupe(trimmed);
    const canonical = allowedByNormalized.get(norm);
    if (!canonical || seen.has(norm)) continue;
    seen.add(norm);
    out.push(canonical);
    if (out.length >= MAX_ROUTER_FETCH_URLS) break;
  }
  return out;
}

function buildFallbackDecision(
  fastFilter: SearchFastFilterResult,
  routerModel: string,
  rawReason: string,
): SearchRouterDecision {
  const fetchUrls = fastFilter.directUrls.slice(0, MAX_ROUTER_FETCH_URLS);
  if (fastFilter.explicitTrigger || fetchUrls.length > 0) {
    const queries: string[] = [];
    if (fastFilter.explicitTrigger && fastFilter.heuristicQuery) {
      queries.push(fastFilter.heuristicQuery);
    }
    if (queries.length > 0 || fetchUrls.length > 0) {
      return {
        needSearch: true,
        queries,
        fetchUrls,
        fallbackUsed: true,
        routerModel,
        rawReason,
      };
    }
  }

  return {
    needSearch: false,
    queries: [],
    fetchUrls: [],
    fallbackUsed: true,
    routerModel,
    rawReason,
  };
}

export async function decideSearchWithLlm(
  params: DecideSearchWithLlmParams,
): Promise<SearchRouterDecision> {
  const routerModel = params.routerModel.trim();
  if (!routerModel || !params.llmClient.isConfigured()) {
    return buildFallbackDecision(params.fastFilter, routerModel, 'router_not_configured');
  }

  const nowMs = params.nowMs ?? Date.now();
  const dateKey = formatDateKeyInTz(nowMs, params.timezone);
  const timeoutMs = clampInt(params.timeoutMs ?? DEFAULT_ROUTER_TIMEOUT_MS, 200, DEFAULT_ROUTER_TIMEOUT_MS);

  const messages = buildRouterMessages({
    dateKey,
    timezone: params.timezone,
    rawUserText: params.rawUserText,
    recentContext: params.recentContext,
    directUrls: params.fastFilter.directUrls,
  });

  let rawContent: string;
  let actualModel = routerModel;
  try {
    const response = await params.llmClient.chat({
      model: routerModel,
      messages,
      stream: false,
      maxTokens: 180,
      temperature: 0.1,
      timeoutMs,
      maxRetries: 1,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    rawContent = response.content;
    if (response.model.trim()) {
      actualModel = response.model.trim();
    }
  } catch {
    return buildFallbackDecision(params.fastFilter, routerModel, 'router_request_failed');
  }

  const parsed = parseRouterJsonRecord(rawContent);
  if (!parsed || typeof parsed.needSearch !== 'boolean') {
    return buildFallbackDecision(params.fastFilter, actualModel, 'router_invalid_json');
  }

  if (!parsed.needSearch) {
    return {
      needSearch: false,
      queries: [],
      fetchUrls: [],
      fallbackUsed: false,
      routerModel: actualModel,
    };
  }

  const queries = sanitizeRouterQueries(parsed.queries);
  let fetchUrls = sanitizeRouterFetchUrls(parsed.fetchUrls, params.fastFilter.directUrls);
  const timeRange = parseTimeRange(parsed.timeRange);

  if (queries.length === 0 && fetchUrls.length === 0) {
    if (params.fastFilter.directUrls.length > 0) {
      fetchUrls = params.fastFilter.directUrls.slice(0, MAX_ROUTER_FETCH_URLS);
    } else if (params.fastFilter.heuristicQuery) {
      queries.push(params.fastFilter.heuristicQuery);
    } else {
      return {
        needSearch: false,
        queries: [],
        fetchUrls: [],
        fallbackUsed: false,
        routerModel: actualModel,
        rawReason: 'router_empty_targets',
      };
    }
  }

  return {
    needSearch: true,
    queries,
    fetchUrls,
    ...(timeRange ? { timeRange } : {}),
    fallbackUsed: false,
    routerModel: actualModel,
  };
}
