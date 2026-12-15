import { clampInt, isRecord } from '../../../utils/common.js';
import type {
  SearchProvider,
  SearchQueryRequest,
  SearchResultItem,
} from './searchTypes.js';
import { decodeHtmlEntities } from './webPageFetcher.js';

export const DEFAULT_SEARXNG_LANGUAGE = 'zh-CN';
export const DEFAULT_SEARXNG_MAX_RESULTS = 6;
export const DEFAULT_SEARXNG_TIMEOUT_MS = 5_000;

const MAX_TITLE_CHARS = 160;
const MAX_SNIPPET_CHARS = 360;

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'spm',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'ref_src',
  'mc_cid',
  'mc_eid',
  'igshid',
]);

export interface SearxngProviderConfig {
  baseUrl: string;
  defaultLanguage?: string;
  defaultMaxResults?: number;
  defaultTimeoutMs?: number;
}

export interface SearxngProviderDeps {
  fetchFn?: typeof fetch;
}

export function extractDomainFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function normalizeUrlForDedupe(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return rawUrl.trim().toLowerCase();
  }

  parsed.hash = '';

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    const lowerKey = key.toLowerCase();
    if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      continue;
    }
    keptParams.push([key, value]);
  }
  keptParams.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });

  parsed.search = '';
  for (const [key, value] of keptParams) {
    parsed.searchParams.append(key, value);
  }

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  return parsed.toString();
}

function cleanTextField(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  const withoutTags = raw.replace(/<[^>]+>/g, '');
  const decoded = decodeHtmlEntities(withoutTags);
  const normalized = decoded.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

function parseHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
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

export function parseSearxngResults(
  payload: unknown,
  maxResults = DEFAULT_SEARXNG_MAX_RESULTS,
): SearchResultItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    return [];
  }

  const limit = clampInt(maxResults, 1, 12);
  const deduped = new Map<string, SearchResultItem>();

  for (const rawItem of payload.results) {
    if (!isRecord(rawItem)) continue;
    const url = parseHttpUrl(rawItem.url);
    if (!url) continue;

    const domain = extractDomainFromUrl(url);
    if (!domain) continue;

    const title = cleanTextField(rawItem.title, MAX_TITLE_CHARS);
    const snippet = cleanTextField(
      rawItem.content ?? rawItem.snippet ?? rawItem.description,
      MAX_SNIPPET_CHARS,
    );
    if (!title && !snippet) continue;

    const publishedRaw =
      typeof rawItem.publishedDate === 'string'
        ? rawItem.publishedDate.trim()
        : typeof rawItem.pubdate === 'string'
          ? rawItem.pubdate.trim()
          : '';
    const publishedDate = publishedRaw ? publishedRaw.slice(0, 40) : undefined;

    const engines = Array.isArray(rawItem.engines)
      ? rawItem.engines
          .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
          .map((e) => e.trim())
      : undefined;

    const score =
      typeof rawItem.score === 'number' && Number.isFinite(rawItem.score)
        ? rawItem.score
        : undefined;

    const item: SearchResultItem = {
      title: title || domain,
      url,
      domain,
      snippet,
      ...(publishedDate ? { publishedDate } : {}),
      ...(engines && engines.length > 0 ? { engines } : {}),
      ...(score !== undefined ? { score } : {}),
    };

    const dedupeKey = normalizeUrlForDedupe(url);
    const existing = deduped.get(dedupeKey);
    if (!existing) {
      deduped.set(dedupeKey, item);
      continue;
    }

    const existingScore = existing.score ?? 0;
    const incomingScore = item.score ?? 0;
    const preferIncoming =
      incomingScore > existingScore ||
      (incomingScore === existingScore && item.snippet.length > existing.snippet.length);

    if (preferIncoming) {
      deduped.set(dedupeKey, {
        ...item,
        snippet: item.snippet || existing.snippet,
        publishedDate: item.publishedDate ?? existing.publishedDate,
        engines: item.engines ?? existing.engines,
      });
    } else {
      deduped.set(dedupeKey, {
        ...existing,
        snippet: existing.snippet || item.snippet,
        publishedDate: existing.publishedDate ?? item.publishedDate,
        engines: existing.engines ?? item.engines,
      });
    }
  }

  return Array.from(deduped.values()).slice(0, limit);
}

export class SearxngSearchProvider implements SearchProvider {
  readonly name = 'searxng';
  private readonly baseUrl: string;
  private readonly defaultLanguage: string;
  private readonly defaultMaxResults: number;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: SearxngProviderConfig, deps: SearxngProviderDeps = {}) {
    this.baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
    this.defaultLanguage = config.defaultLanguage?.trim() || DEFAULT_SEARXNG_LANGUAGE;
    this.defaultMaxResults = clampInt(
      config.defaultMaxResults ?? DEFAULT_SEARXNG_MAX_RESULTS,
      1,
      12,
    );
    this.defaultTimeoutMs = clampInt(
      config.defaultTimeoutMs ?? DEFAULT_SEARXNG_TIMEOUT_MS,
      200,
      30_000,
    );
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  buildSearchUrl(request: SearchQueryRequest): string {
    if (!this.baseUrl) {
      throw new Error('SearXNG baseUrl is not configured');
    }
    const endpoint = this.baseUrl.endsWith('/search')
      ? this.baseUrl
      : `${this.baseUrl}/search`;
    const url = new URL(endpoint);
    url.searchParams.set('q', request.query.trim());
    url.searchParams.set('format', 'json');
    url.searchParams.set('language', request.language?.trim() || this.defaultLanguage);
    if (request.timeRange) {
      url.searchParams.set('time_range', request.timeRange);
    }
    return url.toString();
  }

  async search(request: SearchQueryRequest): Promise<SearchResultItem[]> {
    const query = request.query.trim();
    if (!query) return [];

    const endpointUrl = this.buildSearchUrl({ ...request, query });
    const timeoutMs = clampInt(request.timeoutMs ?? this.defaultTimeoutMs, 100, 30_000);
    const maxResults = clampInt(request.maxResults ?? this.defaultMaxResults, 1, 12);

    const controller = new AbortController();
    const onCallerAbort = (): void => {
      controller.abort(request.signal?.reason);
    };
    if (request.signal) {
      if (request.signal.aborted) {
        const err = new Error('Search request aborted');
        err.name = 'AbortError';
        throw err;
      }
      request.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      const response = await this.fetchFn(endpointUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'zh-discord-bot/1.0',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`SearXNG HTTP ${response.status}: ${errText.slice(0, 200)}`);
      }

      const json: unknown = await response.json();
      return parseSearxngResults(json, maxResults);
    } finally {
      clearTimeout(timer);
      if (request.signal) {
        request.signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }
}
