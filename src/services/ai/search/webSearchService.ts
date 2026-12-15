import { clampInt, formatDateKeyInTz } from '../../../utils/common.js';
import {
  SearxngSearchProvider,
  extractDomainFromUrl,
  normalizeUrlForDedupe,
} from './searxngProvider.js';
import { decideSearchWithLlm, evaluateSearchFastFilter } from './searchRouter.js';
import type {
  FetchedWebPage,
  SearchLlmClientLike,
  SearchProvider,
  SearchResultItem,
  WebPageFetchOptions,
  WebPageFetchResult,
  WebSearchRecentTurn,
  WebSearchRuntimeConfig,
  WebSearchSourceRef,
  WebSearchTurnInput,
  WebSearchTurnResult,
} from './searchTypes.js';
import {
  DEFAULT_FETCH_MAX_CHARS,
  DEFAULT_FETCH_TIMEOUT_MS,
  fetchWebPage,
} from './webPageFetcher.js';

export const DEFAULT_SEARCH_TIMEOUT_MS = 6_000;
export const DEFAULT_SEARCH_CACHE_TTL_MS = 5 * 60_000;
export const DEFAULT_SEARCH_CACHE_MAX_ENTRIES = 200;

const THIN_SNIPPETS_TOTAL_CHARS = 100;
const THIN_SNIPPETS_AVG_CHARS = 35;
const MIN_BUDGET_FOR_CONDITIONAL_FETCH_MS = 800;
const MAX_CONTEXT_BLOCK_CHARS = 4_500;
const MAX_FOOTNOTE_SOURCES = 3;
const MAX_FOOTNOTE_LABEL_CHARS = 32;

const SEARCH_SOURCES_FOOTNOTE_TRAILING_RE =
  /(?:(?:\r?\n)+|^)-#\s*🔍\s*参考[：:][^\r\n]*\s*$/u;

type SearchCacheEntryValue =
  | { kind: 'turn'; value: WebSearchTurnResult }
  | { kind: 'query'; value: SearchResultItem[] }
  | { kind: 'page'; value: FetchedWebPage };

interface CacheEntry {
  value: SearchCacheEntryValue;
  expiresAt: number;
}

class BoundedTtlCache {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string, nowMs: number): SearchCacheEntryValue | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (nowMs >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: SearchCacheEntryValue, nowMs: number): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      value,
      expiresAt: nowMs + this.ttlMs,
    });
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (nowMs >= entry.expiresAt) {
        this.entries.delete(key);
      }
    }
  }
}

export type FetchWebPageFn = (
  url: string,
  options?: WebPageFetchOptions,
) => Promise<WebPageFetchResult>;

export interface WebSearchServiceDeps {
  llmClient?: SearchLlmClientLike;
  provider?: SearchProvider;
  fetchPageFn?: FetchWebPageFn;
  nowFn?: () => number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
}

function stripControlCharacters(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    out += text[i]!;
  }
  return out;
}

function sanitizeInlineControlChars(text: string): string {
  return stripControlCharacters(text)
    .replace(/\[\/?联网参考资料[^\]]*\]/g, '')
    .trim();
}

function sanitizeFootnoteLabel(rawLabel: string): string {
  const cleaned = rawLabel
    .replace(/[\r\n[\]()<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '来源';
  return cleaned.length <= MAX_FOOTNOTE_LABEL_CHARS
    ? cleaned
    : `${cleaned.slice(0, MAX_FOOTNOTE_LABEL_CHARS - 1)}…`;
}

function sanitizeFootnoteUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s<>]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function formatSearchSourcesFootnote(
  sources: ReadonlyArray<WebSearchSourceRef>,
  maxSources = MAX_FOOTNOTE_SOURCES,
): string {
  const limit = clampInt(maxSources, 1, MAX_FOOTNOTE_SOURCES);
  const seenUrls = new Set<string>();
  const seenDomains = new Set<string>();
  const picked: Array<{ label: string; url: string }> = [];

  for (const source of sources) {
    const safeUrl = sanitizeFootnoteUrl(source.url);
    if (!safeUrl) continue;
    const normUrl = normalizeUrlForDedupe(safeUrl);
    if (seenUrls.has(normUrl)) continue;

    const domain = (source.domain.trim() || extractDomainFromUrl(safeUrl)).toLowerCase();
    if (domain && seenDomains.has(domain)) continue;

    seenUrls.add(normUrl);
    if (domain) seenDomains.add(domain);
    picked.push({
      label: sanitizeFootnoteLabel(domain || source.title || '来源'),
      url: safeUrl,
    });
    if (picked.length >= limit) break;
  }

  if (picked.length === 0) return '';
  const links = picked.map((item) => `[${item.label}](<${item.url}>)`).join(' · ');
  return `-# 🔍 参考：${links}`;
}

export function stripSearchSourcesFootnote(text: string): string {
  if (!text) return text;
  const stripped = text.replace(SEARCH_SOURCES_FOOTNOTE_TRAILING_RE, '');
  return stripped.length === text.length ? text : stripped.trimEnd();
}

export function buildWebSearchContextBlock(params: {
  dateKey: string;
  results: ReadonlyArray<SearchResultItem>;
  pages: ReadonlyArray<FetchedWebPage>;
}): string {
  const lines: string[] = [
    `[联网参考资料（当前日期：${params.dateKey}）]`,
    '以下为本轮联网检索/抓取到的实时资料，供你核对事实：',
  ];

  if (params.results.length > 0) {
    let index = 1;
    for (const item of params.results) {
      const title = sanitizeInlineControlChars(item.title) || item.domain;
      const domain = sanitizeInlineControlChars(item.domain);
      const datePart = item.publishedDate ? `｜${sanitizeInlineControlChars(item.publishedDate)}` : '';
      lines.push(`${index}. ${title}（${domain}${datePart}）`);
      const snippet = sanitizeInlineControlChars(item.snippet);
      if (snippet) {
        lines.push(`   摘要：${snippet}`);
      }
      lines.push(`   链接：${item.url}`);
      index += 1;
    }
  }

  if (params.pages.length > 0) {
    lines.push('[抓取网页正文摘录]');
    for (const page of params.pages) {
      const title = sanitizeInlineControlChars(page.title) || page.domain;
      const domain = sanitizeInlineControlChars(page.domain);
      const body = sanitizeInlineControlChars(page.text).slice(0, DEFAULT_FETCH_MAX_CHARS);
      lines.push(`- ${title}（${domain}｜${page.finalUrl}）`);
      if (body) {
        lines.push(body);
      }
    }
  }

  const instructions = [
    '使用要求：',
    '- 请保持原本角色人设与口吻自然回答，不要像搜索引擎一样机械播报。',
    '- 仅依据上述已核实事实作答；若资料缺失、过时或相互冲突，请用符合角色口吻的方式坦诚说明，严禁编造数字、日期或来源。',
    '- 不要在回复末尾手动附加参考链接或来源脚注（系统会自动附带来源小字）。',
  ];

  const footerBlock = instructions.join('\n');
  const maxBodyChars = Math.max(600, MAX_CONTEXT_BLOCK_CHARS - footerBlock.length - 4);
  let bodyBlock = lines.join('\n');
  if (bodyBlock.length > maxBodyChars) {
    bodyBlock = `${bodyBlock.slice(0, maxBodyChars).trimEnd()}…`;
  }

  return `${bodyBlock}\n${footerBlock}`;
}

function areSnippetsThin(results: ReadonlyArray<SearchResultItem>): boolean {
  if (results.length === 0) return false;
  let totalChars = 0;
  for (const item of results) {
    totalChars += item.snippet.trim().length;
  }
  const avgChars = totalChars / results.length;
  return totalChars < THIN_SNIPPETS_TOTAL_CHARS || avgChars < THIN_SNIPPETS_AVG_CHARS;
}

function buildContextDigest(recentContext?: ReadonlyArray<WebSearchRecentTurn>): string {
  if (!recentContext || recentContext.length === 0) return '';
  return recentContext
    .slice(-3)
    .map((t) => `${t.role}:${t.text.replace(/\s+/g, ' ').trim().slice(0, 80)}`)
    .join('|');
}

function cloneTurnResult(result: WebSearchTurnResult, latencyMs: number, cacheHit: boolean): WebSearchTurnResult {
  return {
    ...result,
    queries: [...result.queries],
    sources: result.sources.map((s) => ({ ...s })),
    latencyMs,
    cacheHit,
  };
}

function collectSources(
  results: ReadonlyArray<SearchResultItem>,
  pages: ReadonlyArray<FetchedWebPage>,
  preferPagesFirst: boolean,
): WebSearchSourceRef[] {
  const seen = new Set<string>();
  const out: WebSearchSourceRef[] = [];

  const pushRef = (ref: WebSearchSourceRef): void => {
    const safeUrl = sanitizeFootnoteUrl(ref.url);
    if (!safeUrl) return;
    const norm = normalizeUrlForDedupe(safeUrl);
    if (seen.has(norm)) return;
    seen.add(norm);
    out.push({
      title: ref.title || ref.domain,
      domain: ref.domain || extractDomainFromUrl(safeUrl),
      url: safeUrl,
    });
  };

  const pageRefs: WebSearchSourceRef[] = pages.map((page) => ({
    title: page.title || page.domain,
    domain: page.domain,
    url: page.finalUrl || page.url,
  }));
  const searchRefs: WebSearchSourceRef[] = results.map((item) => ({
    title: item.title,
    domain: item.domain,
    url: item.url,
  }));

  if (preferPagesFirst) {
    for (const ref of pageRefs) pushRef(ref);
    for (const ref of searchRefs) pushRef(ref);
  } else {
    for (const ref of searchRefs) pushRef(ref);
    for (const ref of pageRefs) pushRef(ref);
  }

  return out;
}

export class WebSearchService {
  private readonly config: WebSearchRuntimeConfig;
  private readonly llmClient?: SearchLlmClientLike;
  private readonly provider: SearchProvider | null;
  private readonly fetchPageFn: FetchWebPageFn;
  private readonly nowFn: () => number;
  private readonly cache: BoundedTtlCache;

  constructor(config: WebSearchRuntimeConfig, deps: WebSearchServiceDeps = {}) {
    this.config = {
      enabled: Boolean(config.enabled),
      baseUrl: config.baseUrl.trim().replace(/\/+$/, ''),
      routerModel: config.routerModel.trim(),
      timeoutMs: clampInt(config.timeoutMs || DEFAULT_SEARCH_TIMEOUT_MS, 500, 30_000),
      maxResults: clampInt(config.maxResults || 6, 1, 12),
      maxFetchPages: clampInt(config.maxFetchPages ?? 2, 0, 4),
    };
    this.llmClient = deps.llmClient;
    this.provider =
      deps.provider ??
      (this.config.baseUrl
        ? new SearxngSearchProvider({
            baseUrl: this.config.baseUrl,
            defaultMaxResults: this.config.maxResults,
            defaultTimeoutMs: this.config.timeoutMs,
          })
        : null);
    this.fetchPageFn = deps.fetchPageFn ?? ((url, options) => fetchWebPage(url, options));
    this.nowFn = deps.nowFn ?? Date.now;
    this.cache = new BoundedTtlCache(
      clampInt(deps.cacheTtlMs ?? DEFAULT_SEARCH_CACHE_TTL_MS, 1_000, 60 * 60_000),
      clampInt(deps.maxCacheEntries ?? DEFAULT_SEARCH_CACHE_MAX_ENTRIES, 10, 2_000),
    );
  }

  isEnabled(): boolean {
    return this.config.enabled && this.provider !== null;
  }

  getConfig(): Readonly<WebSearchRuntimeConfig> {
    return this.config;
  }

  clearCache(): void {
    this.cache.clear();
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  async runTurn(input: WebSearchTurnInput): Promise<WebSearchTurnResult> {
    const wallStartedMs = this.nowFn();
    const effectiveNowMs = input.nowMs ?? wallStartedMs;
    const elapsedMs = (): number => Math.max(0, this.nowFn() - wallStartedMs);

    const makeSkipped = (
      skippedReason: string,
      extra?: Partial<Pick<WebSearchTurnResult, 'usedDirectUrl' | 'queries' | 'routerModel'>>,
    ): WebSearchTurnResult => ({
      searched: false,
      usedDirectUrl: extra?.usedDirectUrl ?? false,
      queries: extra?.queries ?? [],
      contextBlock: null,
      sources: [],
      ...(extra?.routerModel ? { routerModel: extra.routerModel } : {}),
      latencyMs: elapsedMs(),
      cacheHit: false,
      skippedReason,
    });

    if (!this.config.enabled) {
      return makeSkipped('disabled');
    }
    if (!this.provider) {
      return makeSkipped('not_configured');
    }
    if (input.signal?.aborted) {
      return makeSkipped('aborted');
    }

    const fastFilter = evaluateSearchFastFilter(input.rawUserText, {
      voiceMode: Boolean(input.voiceMode),
    });
    if (!fastFilter.shouldRoute) {
      return makeSkipped(fastFilter.reason);
    }

    const dateKey = formatDateKeyInTz(effectiveNowMs, input.timezone);
    const turnCacheKey = `turn:${input.voiceMode ? 'v' : 't'}:${dateKey}:${input.rawUserText.replace(/\s+/g, ' ').trim().toLowerCase()}:${buildContextDigest(input.recentContext)}`;
    const cachedTurn = this.cache.get(turnCacheKey, effectiveNowMs);
    if (cachedTurn?.kind === 'turn') {
      return cloneTurnResult(cachedTurn.value, elapsedMs(), true);
    }

    const budgetMs = this.config.timeoutMs;
    const deadlineWallMs = wallStartedMs + budgetMs;
    const remainingBudgetMs = (): number => Math.max(0, deadlineWallMs - this.nowFn());

    const turnController = new AbortController();
    let timedOut = false;
    const onCallerAbort = (): void => {
      turnController.abort(input.signal?.reason);
    };
    if (input.signal) {
      input.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const turnTimer = setTimeout(() => {
      timedOut = true;
      turnController.abort();
    }, budgetMs);

    try {
      const decision = this.llmClient
        ? await decideSearchWithLlm({
            llmClient: this.llmClient,
            routerModel: this.config.routerModel,
            rawUserText: input.rawUserText,
            recentContext: input.recentContext,
            timezone: input.timezone,
            nowMs: effectiveNowMs,
            fastFilter,
            timeoutMs: Math.min(6_000, Math.max(200, remainingBudgetMs())),
            signal: turnController.signal,
          })
        : {
            needSearch: fastFilter.explicitTrigger || fastFilter.directUrls.length > 0,
            queries:
              fastFilter.explicitTrigger && fastFilter.heuristicQuery
                ? [fastFilter.heuristicQuery]
                : [],
            fetchUrls: fastFilter.directUrls.slice(0, 2),
            fallbackUsed: true,
            routerModel: this.config.routerModel || undefined,
            rawReason: 'no_llm_client',
          };

      if (input.signal?.aborted) {
        return makeSkipped('aborted', { routerModel: decision.routerModel });
      }
      if (timedOut || remainingBudgetMs() <= 0) {
        return makeSkipped('timeout', {
          queries: decision.queries,
          usedDirectUrl: decision.fetchUrls.length > 0,
          routerModel: decision.routerModel,
        });
      }

      if (!decision.needSearch || (decision.queries.length === 0 && decision.fetchUrls.length === 0)) {
        return makeSkipped('router_not_needed', { routerModel: decision.routerModel });
      }

      let executedNetwork = false;
      let hitAnyCache = false;
      let hadProviderError = false;

      const queryResultsMap = new Map<string, SearchResultItem>();

      const runSingleQuery = async (query: string): Promise<void> => {
        const queryKey = `query:${query.toLowerCase()}::${decision.timeRange ?? 'any'}::${this.config.maxResults}`;
        const cachedQuery = this.cache.get(queryKey, effectiveNowMs);
        let items: SearchResultItem[];
        if (cachedQuery?.kind === 'query') {
          hitAnyCache = true;
          items = cachedQuery.value;
        } else {
          const leftMs = remainingBudgetMs();
          if (leftMs <= 100 || turnController.signal.aborted) {
            hadProviderError = true;
            return;
          }
          executedNetwork = true;
          try {
            items = await this.provider!.search({
              query,
              ...(decision.timeRange ? { timeRange: decision.timeRange } : {}),
              maxResults: this.config.maxResults,
              timeoutMs: leftMs,
              signal: turnController.signal,
            });
            if (items.length > 0) {
              this.cache.set(queryKey, { kind: 'query', value: items }, effectiveNowMs);
            }
          } catch {
            hadProviderError = true;
            return;
          }
        }

        for (const item of items) {
          const dedupeKey = normalizeUrlForDedupe(item.url);
          if (!queryResultsMap.has(dedupeKey)) {
            queryResultsMap.set(dedupeKey, item);
          }
        }
      };

      const fetchSinglePageCached = async (url: string): Promise<FetchedWebPage | null> => {
        const pageKey = `page:${normalizeUrlForDedupe(url)}`;
        const cachedPage = this.cache.get(pageKey, effectiveNowMs);
        if (cachedPage?.kind === 'page') {
          hitAnyCache = true;
          return cachedPage.value;
        }
        const leftMs = remainingBudgetMs();
        if (leftMs <= 200 || turnController.signal.aborted) {
          return null;
        }
        executedNetwork = true;
        try {
          const res = await this.fetchPageFn(url, {
            timeoutMs: Math.min(DEFAULT_FETCH_TIMEOUT_MS, leftMs),
            maxChars: DEFAULT_FETCH_MAX_CHARS,
            signal: turnController.signal,
          });
          if (res.ok) {
            this.cache.set(pageKey, { kind: 'page', value: res.page }, effectiveNowMs);
            return res.page;
          }
          return null;
        } catch {
          return null;
        }
      };

      const maxFetchPages = Math.min(this.config.maxFetchPages, 2);
      const directUrlsToFetch = maxFetchPages > 0 ? decision.fetchUrls.slice(0, maxFetchPages) : [];
      const fetchedPages: FetchedWebPage[] = [];

      // Execute search queries and any direct URL fetches in parallel within the turn budget.
      const [, directFetchOutcomes] = await Promise.all([
        Promise.allSettled(decision.queries.map((q) => runSingleQuery(q))),
        Promise.all(directUrlsToFetch.map((url) => fetchSinglePageCached(url))),
      ]);

      for (const page of directFetchOutcomes) {
        if (page) fetchedPages.push(page);
      }

      const mergedResults = Array.from(queryResultsMap.values()).slice(0, this.config.maxResults);

      // Conditional page fetch: only when no direct URLs were requested AND search snippets are thin.
      if (
        directUrlsToFetch.length === 0 &&
        maxFetchPages > 0 &&
        mergedResults.length > 0 &&
        areSnippetsThin(mergedResults) &&
        remainingBudgetMs() >= MIN_BUDGET_FOR_CONDITIONAL_FETCH_MS &&
        !turnController.signal.aborted
      ) {
        const candidateUrls = mergedResults.slice(0, maxFetchPages).map((r) => r.url);
        const fallbackPages = await Promise.all(
          candidateUrls.map((url) => fetchSinglePageCached(url)),
        );
        for (const page of fallbackPages) {
          if (page) fetchedPages.push(page);
        }
      }

      const usedDirectUrl = directUrlsToFetch.length > 0;

      if (mergedResults.length === 0 && fetchedPages.length === 0) {
        const reason = timedOut
          ? 'timeout'
          : hadProviderError
            ? 'search_failed'
            : 'no_results';
        return makeSkipped(reason, {
          usedDirectUrl,
          queries: decision.queries,
          routerModel: decision.routerModel,
        });
      }

      const sources = collectSources(mergedResults, fetchedPages, usedDirectUrl);
      const contextBlock = buildWebSearchContextBlock({
        dateKey,
        results: mergedResults,
        pages: fetchedPages,
      });

      const cacheHit = hitAnyCache && !executedNetwork;
      const turnResult: WebSearchTurnResult = {
        searched: true,
        usedDirectUrl,
        queries: [...decision.queries],
        contextBlock,
        sources,
        ...(decision.routerModel ? { routerModel: decision.routerModel } : {}),
        latencyMs: elapsedMs(),
        cacheHit,
      };

      this.cache.set(turnCacheKey, { kind: 'turn', value: turnResult }, effectiveNowMs);
      return cloneTurnResult(turnResult, turnResult.latencyMs, cacheHit);
    } catch {
      return makeSkipped(timedOut ? 'timeout' : 'unexpected_error');
    } finally {
      clearTimeout(turnTimer);
      if (input.signal) {
        input.signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }
}
