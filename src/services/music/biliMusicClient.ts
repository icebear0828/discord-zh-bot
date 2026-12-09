import { buildWbiQueryString, extractWbiKeyFromUrl, signWbiParams } from './biliWbi.js';
import type { BiliAudioStream, BiliSearchCandidate, BiliVideoMeta } from './types.js';

const BILI_API_BASE = 'https://api.bilibili.com';
const BILI_REFERER = 'https://www.bilibili.com/';
const BILI_ORIGIN = 'https://www.bilibili.com';
const BILI_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 15_000;
const WBI_KEY_TTL_MS = 30 * 60_000;
const AUDIO_STREAM_CACHE_TTL_MS = 30_000;
const MAX_AUDIO_STREAM_CACHE_ENTRIES = 32;

const BV_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const AV_RE = /\bav(\d{1,12})\b/i;
const B23_URL_RE = /https?:\/\/(?:b23\.tv|bili2233\.cn)\/[0-9A-Za-z_-]+/i;
const BILI_VIDEO_URL_RE = /https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/[^\s]+/i;

export type ParsedBiliInput =
  | { kind: 'video'; bvid?: string; aid?: number; page: number }
  | { kind: 'short_url'; url: string }
  | { kind: 'search'; keyword: string };

export class BiliMusicError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
  ) {
    super(message);
    this.name = 'BiliMusicError';
  }
}

export interface BiliMusicClientOptions {
  cookie?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowFn?: () => number;
}

interface CachedAudioStreamEntry {
  readonly stream: BiliAudioStream;
  readonly fetchedAt: number;
}

interface WbiKeyState {
  imgKey: string;
  subKey: string;
  fetchedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/<em\s+class="keyword">/gi, '')
    .replace(/<\/em>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`;
  return trimmed;
}

export function normalizeBiliCookieInput(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  if (!trimmed.includes('=')) {
    return `SESSDATA=${trimmed}`;
  }
  return trimmed
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('; ');
}

export function parseBiliDurationSec(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return 0;
  const parts = text.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) {
    return Math.floor(parts[0]! * 60 + parts[1]!);
  }
  if (parts.length === 3) {
    return Math.floor(parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
  }
  return 0;
}

function extractPageFromUrlText(text: string): number {
  const match = text.match(/[?&]p=(\d+)/i);
  if (!match?.[1]) return 1;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export function parseBiliVideoInput(rawInput: string): ParsedBiliInput {
  const trimmed = rawInput.trim();
  const biliUrlMatch = trimmed.match(BILI_VIDEO_URL_RE);
  const urlCandidate = biliUrlMatch?.[0] ?? trimmed;

  const bvMatch = urlCandidate.match(BV_RE);
  if (bvMatch?.[1]) {
    return {
      kind: 'video',
      bvid: bvMatch[1],
      page: extractPageFromUrlText(urlCandidate),
    };
  }

  const avMatch = urlCandidate.match(AV_RE);
  if (avMatch?.[1]) {
    return {
      kind: 'video',
      aid: Number(avMatch[1]),
      page: extractPageFromUrlText(urlCandidate),
    };
  }

  const b23Match = trimmed.match(B23_URL_RE);
  if (b23Match?.[0]) {
    return {
      kind: 'short_url',
      url: b23Match[0],
    };
  }

  return {
    kind: 'search',
    keyword: trimmed,
  };
}

function qualityLabelFromId(qualityId: number, bandwidth: number): string {
  switch (qualityId) {
    case 30251:
      return 'Hi-Res';
    case 30280:
      return '192K';
    case 30232:
      return '132K';
    case 30216:
      return '64K';
    case 30250:
      return '杜比';
    default:
      return bandwidth > 0 ? `${Math.round(bandwidth / 1000)}K` : '标准';
  }
}

function scoreCdnUrlPriority(rawUrl: string): number {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    // Akamai overseas mirror frequently rejects datacenter/FFmpeg requests with HTTP 403;
    // prefer Bilibili's own bilivideo.com mirrors first and keep akamaized.net as fallback.
    if (host.endsWith('.akamaized.net') || host.includes('mirrorakam')) return 2;
    if (host.endsWith('.bilivideo.com') || host.endsWith('.bilivideo.cn')) return 0;
    return 1;
  } catch {
    return 1;
  }
}

function prioritizeCdnUrls(urls: readonly string[]): string[] {
  const unique = [...new Set(urls.filter((u) => u.length > 0))];
  return unique
    .map((url, idx) => ({ url, idx, prio: scoreCdnUrlPriority(url) }))
    .sort((a, b) => (a.prio !== b.prio ? a.prio - b.prio : a.idx - b.idx))
    .map((item) => item.url);
}

function parseCookiePairs(cookieHeader: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (key && value) {
      map.set(key, value);
    }
  }
  return map;
}

function serializeCookiePairs(map: ReadonlyMap<string, string>): string {
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

export class BiliMusicClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly nowFn: () => number;
  private readonly cookiePairs: Map<string, string>;
  private readonly audioStreamCache = new Map<string, CachedAudioStreamEntry>();
  private wbiState: WbiKeyState | null = null;
  private guestCookieWarmed = false;

  constructor(options: BiliMusicClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.cookiePairs = parseCookiePairs(normalizeBiliCookieInput(options.cookie));
  }

  hasAuthCookie(): boolean {
    return this.cookiePairs.has('SESSDATA');
  }

  private buildCookieHeader(): string {
    return serializeCookiePairs(this.cookiePairs);
  }

  private buildHeaders(includeCookie = true): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      'User-Agent': BILI_USER_AGENT,
      Referer: BILI_REFERER,
      Origin: BILI_ORIGIN,
    };
    if (includeCookie) {
      const cookie = this.buildCookieHeader();
      if (cookie) {
        headers.Cookie = cookie;
      }
    }
    return headers;
  }

  private async fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new BiliMusicError('请求 B站接口超时，请稍后再试。');
      }
      throw new BiliMusicError(
        `请求 B站接口失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private captureSetCookies(res: Response): void {
    const headersObj = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies =
      typeof headersObj.getSetCookie === 'function'
        ? headersObj.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];

    for (const entry of setCookies) {
      const firstPart = entry.split(';', 1)[0]?.trim() ?? '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      if (key && value && !this.cookiePairs.has(key)) {
        this.cookiePairs.set(key, value);
      }
    }
  }

  private async ensureGuestCookies(): Promise<void> {
    if (this.guestCookieWarmed || this.cookiePairs.has('buvid3')) {
      this.guestCookieWarmed = true;
      return;
    }

    try {
      const spiRes = await this.fetchWithTimeout(`${BILI_API_BASE}/x/frontend/finger/spi`, {
        headers: this.buildHeaders(true),
      });
      this.captureSetCookies(spiRes);
      if (spiRes.ok) {
        const json: unknown = await spiRes.json();
        if (isRecord(json) && isRecord(json.data)) {
          const b3 = asString(json.data.b_3);
          const b4 = asString(json.data.b_4);
          if (b3) this.cookiePairs.set('buvid3', b3);
          if (b4) this.cookiePairs.set('buvid4', b4);
        }
      }
    } catch {
      // Non-fatal; nav or direct request may still succeed
    }

    this.guestCookieWarmed = true;
  }

  private cloneAudioStream(stream: BiliAudioStream): BiliAudioStream {
    return {
      ...stream,
      backupUrls: [...stream.backupUrls],
      headers: { ...stream.headers },
    };
  }

  private getCachedAudioStream(cacheKey: string): BiliAudioStream | null {
    const entry = this.audioStreamCache.get(cacheKey);
    if (!entry) return null;
    if (this.nowFn() - entry.fetchedAt >= AUDIO_STREAM_CACHE_TTL_MS) {
      this.audioStreamCache.delete(cacheKey);
      return null;
    }
    return this.cloneAudioStream(entry.stream);
  }

  private setCachedAudioStream(cacheKey: string, stream: BiliAudioStream): void {
    const now = this.nowFn();
    for (const [key, entry] of this.audioStreamCache.entries()) {
      if (now - entry.fetchedAt >= AUDIO_STREAM_CACHE_TTL_MS) {
        this.audioStreamCache.delete(key);
      }
    }
    if (this.audioStreamCache.size >= MAX_AUDIO_STREAM_CACHE_ENTRIES) {
      const oldestKey = this.audioStreamCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.audioStreamCache.delete(oldestKey);
      }
    }
    this.audioStreamCache.set(cacheKey, {
      stream: this.cloneAudioStream(stream),
      fetchedAt: now,
    });
  }

  private async ensureWbiKeys(forceRefresh = false): Promise<WbiKeyState> {
    const now = this.nowFn();
    if (!forceRefresh && this.wbiState && now - this.wbiState.fetchedAt < WBI_KEY_TTL_MS) {
      return this.wbiState;
    }

    await this.ensureGuestCookies();
    const res = await this.fetchWithTimeout(`${BILI_API_BASE}/x/web-interface/nav`, {
      headers: this.buildHeaders(true),
    });
    this.captureSetCookies(res);
    if (!res.ok) {
      throw new BiliMusicError(`获取 B站 WBI 密钥失败（HTTP ${res.status}）。`, res.status);
    }

    const json: unknown = await res.json();
    const data = isRecord(json) && isRecord(json.data) ? json.data : null;
    const wbiImg = data && isRecord(data.wbi_img) ? data.wbi_img : null;
    const imgKey = extractWbiKeyFromUrl(asString(wbiImg?.img_url));
    const subKey = extractWbiKeyFromUrl(asString(wbiImg?.sub_url));

    if (!imgKey || !subKey) {
      throw new BiliMusicError('未能从 B站返回中解析出 WBI 签名密钥。');
    }

    this.wbiState = { imgKey, subKey, fetchedAt: now };
    return this.wbiState;
  }

  private async getApiJson(
    apiPath: string,
    params: Readonly<Record<string, string | number>>,
    requiresWbi: boolean,
    allowWbiRetry = true,
  ): Promise<Record<string, unknown>> {
    await this.ensureGuestCookies();

    let queryString: string;
    if (requiresWbi) {
      const keys = await this.ensureWbiKeys(false);
      const signed = signWbiParams(params, keys.imgKey, keys.subKey);
      queryString = buildWbiQueryString(signed);
    } else {
      const normalized: Record<string, string> = {};
      for (const [key, value] of Object.entries(params)) {
        normalized[key] = String(value);
      }
      queryString = buildWbiQueryString(normalized);
    }

    const url = queryString ? `${BILI_API_BASE}${apiPath}?${queryString}` : `${BILI_API_BASE}${apiPath}`;
    const res = await this.fetchWithTimeout(url, {
      headers: this.buildHeaders(true),
    });
    this.captureSetCookies(res);

    if ((res.status === 403 || res.status === 412) && requiresWbi && allowWbiRetry) {
      await this.ensureWbiKeys(true);
      return this.getApiJson(apiPath, params, requiresWbi, false);
    }
    if (!res.ok) {
      throw new BiliMusicError(`B站接口请求失败（HTTP ${res.status}）。`, res.status);
    }

    const rawJson: unknown = await res.json();
    if (!isRecord(rawJson)) {
      throw new BiliMusicError('B站接口返回格式异常。');
    }

    const code = asNumber(rawJson.code);
    if (code !== 0) {
      if ((code === -352 || code === -403) && requiresWbi && allowWbiRetry) {
        await this.ensureWbiKeys(true);
        return this.getApiJson(apiPath, params, requiresWbi, false);
      }
      const message = asString(rawJson.message) || `错误码 ${code}`;
      if (code === -352 || code === -412) {
        throw new BiliMusicError(
          `触发了 B站风控校验（${code}），可稍后再试或直接粘贴 BV 号/视频链接点歌。`,
          code,
        );
      }
      if (code === -404 || code === 62002) {
        throw new BiliMusicError('找不到该 B站视频（可能已删除或设为仅限部分地区观看）。', code);
      }
      throw new BiliMusicError(`B站接口返回错误（${code}）：${message}`, code);
    }

    return rawJson;
  }

  async resolveShortUrl(shortUrl: string): Promise<{ bvid?: string; aid?: number; page: number }> {
    const parsedUrl = new URL(shortUrl);
    if (parsedUrl.hostname !== 'b23.tv' && parsedUrl.hostname !== 'bili2233.cn') {
      throw new BiliMusicError('仅支持解析 b23.tv 官方短链。');
    }

    const res = await this.fetchWithTimeout(shortUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': BILI_USER_AGENT,
      },
    });
    const location = res.headers.get('location') ?? res.url ?? '';
    const parsed = parseBiliVideoInput(location);
    if (parsed.kind !== 'video') {
      throw new BiliMusicError('该短链未指向有效的 B站视频。');
    }
    return {
      ...(parsed.bvid ? { bvid: parsed.bvid } : {}),
      ...(parsed.aid ? { aid: parsed.aid } : {}),
      page: parsed.page,
    };
  }

  async searchVideos(keyword: string, limit = 5): Promise<BiliSearchCandidate[]> {
    const cleanKeyword = keyword.trim();
    if (!cleanKeyword) {
      return [];
    }

    const json = await this.getApiJson(
      '/x/web-interface/wbi/search/type',
      {
        search_type: 'video',
        keyword: cleanKeyword,
        order: 'totalrank',
        page: 1,
      },
      true,
    );

    const data = isRecord(json.data) ? json.data : null;
    const rawList = Array.isArray(data?.result) ? data.result : [];
    const results: BiliSearchCandidate[] = [];

    for (const item of rawList) {
      if (!isRecord(item)) continue;
      const bvid = asString(item.bvid).trim();
      const aid = asNumber(item.aid || item.id);
      if (!bvid) continue;
      const title = decodeHtmlEntities(asString(item.title));
      if (!title) continue;
      results.push({
        bvid,
        aid,
        title,
        artist: decodeHtmlEntities(asString(item.author)) || '未知UP主',
        durationSec: parseBiliDurationSec(asString(item.duration)),
        coverUrl: normalizeHttpUrl(asString(item.pic)),
        playCount: asNumber(item.play),
      });
      if (results.length >= Math.max(1, Math.min(20, limit))) {
        break;
      }
    }

    return results;
  }

  async fetchVideoMeta(ref: { bvid?: string; aid?: number; page?: number }): Promise<BiliVideoMeta> {
    if (!ref.bvid && !ref.aid) {
      throw new BiliMusicError('缺少 B站视频 BV/AV 标识。');
    }

    const params: Record<string, string | number> = {};
    if (ref.bvid) params.bvid = ref.bvid;
    else if (ref.aid) params.aid = ref.aid;

    const json = await this.getApiJson('/x/web-interface/view', params, false);
    const data = isRecord(json.data) ? json.data : null;
    if (!data) {
      throw new BiliMusicError('无法读取 B站视频详情。');
    }

    const bvid = asString(data.bvid) || ref.bvid || '';
    const aid = asNumber(data.aid) || ref.aid || 0;
    const owner = isRecord(data.owner) ? data.owner : null;
    const rawPages = Array.isArray(data.pages) ? data.pages.filter(isRecord) : [];
    if (!bvid || rawPages.length === 0) {
      throw new BiliMusicError('该视频没有可播放的音频分P。');
    }

    const requestedPage = ref.page && ref.page >= 1 ? ref.page : 1;
    const selectedPage =
      rawPages.find((p) => asNumber(p.page) === requestedPage) ?? rawPages[0]!;

    const cid = asNumber(selectedPage.cid);
    const pageNum = asNumber(selectedPage.page) || 1;
    const pageTitle = asString(selectedPage.part).trim();
    const pageDuration = asNumber(selectedPage.duration) || asNumber(data.duration);

    if (cid <= 0) {
      throw new BiliMusicError('该视频缺少有效 CID，无法解析音频流。');
    }

    const baseUrl = `https://www.bilibili.com/video/${bvid}`;
    return {
      bvid,
      aid,
      cid,
      page: pageNum,
      ...(pageTitle && rawPages.length > 1 ? { pageTitle } : {}),
      title: decodeHtmlEntities(asString(data.title)) || bvid,
      artist: decodeHtmlEntities(asString(owner?.name)) || '未知UP主',
      durationSec: Math.max(0, Math.floor(pageDuration)),
      coverUrl: normalizeHttpUrl(asString(data.pic)),
      pageUrl: pageNum > 1 ? `${baseUrl}?p=${pageNum}` : baseUrl,
    };
  }

  private rankSearchCandidates(
    candidates: readonly BiliSearchCandidate[],
    keyword: string,
  ): Array<{ candidate: BiliSearchCandidate; isPreferredStudio: boolean }> {
    const wantsLongForm = /(专辑|合集|演唱会|纪录片|全集|循环|串烧|小时|album|concert|full)/i.test(
      keyword,
    );
    const wantsLiveOrVariant =
      /(现场|live|演唱会|翻唱|cover|伴奏|弹唱|钢琴版|吉他版|remix|dj|教学|跟唱|录音棚.*(?:试听|大声听|沉浸|体验)|(?:百万|豪装).*录音棚|(?:音箱|音响|耳机|黑胶|车载|环绕|全景声).*(?:试听|实录|外放)|外放实录)/i.test(
        keyword,
      );
    const liveOrVariantRe =
      /(现场|live|演唱会|翻唱|cover|伴奏|弹唱|钢琴版|吉他版|教学|教唱|跟唱|reaction|盘点|有氧|拉伸|健身|纪录片|剪辑|remix|dj版|录音棚.*(?:试听|大声听|沉浸|体验)|(?:百万|豪装).*录音棚|(?:音箱|音响|耳机|黑胶|车载|环绕|全景声).*(?:试听|实录|外放)|外放实录)/i;
    const studioPositiveRe = /(无损|hi-?res|flac|原版|完整版|纯享|音频|歌词|官方|mv)/i;

    const scored = candidates.map((candidate, index) => {
      const dur = candidate.durationSec;
      const isSongLength = dur >= 60 && dur <= 600;
      const isLiveOrVariant = liveOrVariantRe.test(candidate.title);
      const isStudioTagged = studioPositiveRe.test(candidate.title);

      let score = 0;
      if (!wantsLongForm) {
        if (isSongLength) score += 100;
        else if (dur > 600 && dur <= 1200) score += 30;
        else if (dur > 0 && dur < 60) score += 10;
        else score -= 80;
      }
      if (!wantsLiveOrVariant) {
        if (isLiveOrVariant) score -= 50;
        else score += 35;
        if (isStudioTagged && !isLiveOrVariant) score += 20;
      }
      // Small tie-breaker preserving Bilibili's original relevance order
      score -= index * 0.5;

      return {
        candidate,
        score,
        isPreferredStudio: isSongLength && !isLiveOrVariant,
      };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.map(({ candidate, isPreferredStudio }) => ({ candidate, isPreferredStudio }));
  }

  private async probePlayableMeta(bvid: string): Promise<BiliVideoMeta> {
    const meta = await this.fetchVideoMeta({ bvid, page: 1 });
    await this.resolveAudioStream(meta.bvid, meta.cid);
    return meta;
  }

  async resolveInput(rawInput: string): Promise<BiliVideoMeta> {
    const parsed = parseBiliVideoInput(rawInput);
    if (parsed.kind === 'video') {
      return this.fetchVideoMeta(parsed);
    }
    if (parsed.kind === 'short_url') {
      const resolved = await this.resolveShortUrl(parsed.url);
      return this.fetchVideoMeta(resolved);
    }

    const candidates = await this.searchVideos(parsed.keyword, 10);
    if (candidates.length === 0) {
      throw new BiliMusicError(`在 B站没有搜到「${parsed.keyword}」相关歌曲，换个关键词或直接贴 BV 号试试吧。`);
    }

    const wantsLiveOrVariant =
      /(现场|live|演唱会|翻唱|cover|伴奏|弹唱|钢琴版|吉他版|remix|dj|教学|跟唱|专辑|合集|纪录片|录音棚.*(?:试听|大声听|沉浸|体验)|(?:百万|豪装).*录音棚|(?:音箱|音响|耳机|黑胶|车载|环绕|全景声).*(?:试听|实录|外放)|外放实录)/i.test(
        parsed.keyword,
      );
    const ranked = this.rankSearchCandidates(candidates, parsed.keyword);
    const probedBvids = new Set<string>();
    let fallbackMeta: BiliVideoMeta | null = null;
    let lastErr: unknown = null;

    for (const entry of ranked) {
      probedBvids.add(entry.candidate.bvid);
      try {
        const meta = await this.probePlayableMeta(entry.candidate.bvid);
        if (wantsLiveOrVariant || entry.isPreferredStudio) {
          return meta;
        }
        // Keep the first playable Live/long candidate as a safety fallback while checking for a studio version
        if (!fallbackMeta) {
          fallbackMeta = meta;
          break;
        }
      } catch (err) {
        lastErr = err;
        if (err instanceof BiliMusicError && (err.code === -352 || err.code === -412)) {
          throw err;
        }
      }
    }

    // If pass 1 only found a Live/variant/long video (or all blocked), try one targeted "无损" search for a studio single
    if (!wantsLiveOrVariant && !parsed.keyword.includes('无损')) {
      try {
        const studioCandidates = await this.searchVideos(`${parsed.keyword} 无损`, 10);
        const studioRanked = this.rankSearchCandidates(studioCandidates, parsed.keyword);
        for (const entry of studioRanked) {
          if (!entry.isPreferredStudio || probedBvids.has(entry.candidate.bvid)) continue;
          probedBvids.add(entry.candidate.bvid);
          try {
            return await this.probePlayableMeta(entry.candidate.bvid);
          } catch (err) {
            lastErr = err;
            if (err instanceof BiliMusicError && (err.code === -352 || err.code === -412)) {
              break;
            }
          }
        }
      } catch {
        // Non-fatal; fall back to pass-1 playable track if we have one
      }
    }

    if (fallbackMeta) {
      return fallbackMeta;
    }

    if (lastErr instanceof BiliMusicError) {
      throw new BiliMusicError(
        `搜到的前 ${probedBvids.size} 条「${parsed.keyword}」视频均因版权/地区限制无法播放，试试换个关键词（如加 无损/原版/Live）或用 \`/点歌 搜索\` 手动挑选。`,
        lastErr.code,
      );
    }
    throw new BiliMusicError(`暂时无法播放「${parsed.keyword}」，请换个关键词或直接贴 BV 号再试。`);
  }

  async resolveAudioStream(bvid: string, cid: number): Promise<BiliAudioStream> {
    const cacheKey = `${bvid}:${cid}`;
    const cached = this.getCachedAudioStream(cacheKey);
    if (cached) {
      return cached;
    }

    const json = await this.getApiJson(
      '/x/player/wbi/playurl',
      {
        bvid,
        cid,
        fnval: 4048,
        fnver: 0,
        qn: 80,
        fourk: 1,
      },
      true,
    );

    const data = isRecord(json.data) ? json.data : null;
    const dash = data && isRecord(data.dash) ? data.dash : null;
    const rawAudios = Array.isArray(dash?.audio) ? dash.audio.filter(isRecord) : [];

    interface Candidate {
      url: string;
      backupUrls: string[];
      qualityId: number;
      bandwidth: number;
      isFlac: boolean;
    }

    const mapCandidate = (obj: Record<string, unknown>, isFlac: boolean): Candidate | null => {
      const url = asString(obj.baseUrl) || asString(obj.base_url);
      if (!url) return null;
      const backupsRaw = [
        ...(Array.isArray(obj.backupUrl) ? obj.backupUrl : []),
        ...(Array.isArray(obj.backup_url) ? obj.backup_url : []),
      ];
      const backupUrls = [
        ...new Set(backupsRaw.filter((u): u is string => typeof u === 'string' && u.length > 0)),
      ];
      return {
        url,
        backupUrls,
        qualityId: asNumber(obj.id),
        bandwidth: asNumber(obj.bandwidth),
        isFlac,
      };
    };

    const candidates: Candidate[] = rawAudios
      .map((item) => mapCandidate(item, false))
      .filter((item): item is Candidate => item !== null);

    const flacObj = dash && isRecord(dash.flac) && isRecord(dash.flac.audio) ? dash.flac.audio : null;
    if (flacObj) {
      const flacCandidate = mapCandidate(flacObj, true);
      if (flacCandidate) candidates.push(flacCandidate);
    }

    if (candidates.length === 0) {
      // Fallback for legacy durl-only responses (rare on modern Bilibili)
      const durlList = Array.isArray(data?.durl) ? data.durl.filter(isRecord) : [];
      const firstDurl = durlList[0];
      const durl = firstDurl ? asString(firstDurl.url) : '';
      if (!durl) {
        throw new BiliMusicError('该视频暂无可用音频流（可能需要大会员或有地区版权限制）。');
      }
      const backupsRaw = Array.isArray(firstDurl?.backup_url) ? firstDurl.backup_url : [];
      const backupUrls = backupsRaw.filter((u): u is string => typeof u === 'string' && u.length > 0);
      const result: BiliAudioStream = {
        url: durl,
        backupUrls,
        headers: this.buildPlaybackHeaders(),
        qualityId: 0,
        qualityLabel: '标准',
        bandwidth: 0,
        durationSec: Math.floor(asNumber(data?.timelength) / 1000),
      };
      this.setCachedAudioStream(cacheKey, result);
      return this.cloneAudioStream(result);
    }

    // Prefer highest-fidelity available audio stream (Hi-Res FLAC -> 192K -> 132K -> 64K)
    // and append lower-tier fallback URLs in backupUrls so stream errors degrade gracefully.
    const rankQuality = (id: number): number => {
      if (id === 30251) return 5;
      if (id === 30280) return 4;
      if (id === 30232) return 3;
      if (id === 30216) return 2;
      return 1;
    };
    candidates.sort((a, b) => {
      const diff = rankQuality(b.qualityId) - rankQuality(a.qualityId);
      return diff !== 0 ? diff : b.bandwidth - a.bandwidth;
    });

    const chosen = candidates[0]!;
    const chosenOrderedUrls = prioritizeCdnUrls([chosen.url, ...chosen.backupUrls]);
    const primaryUrl = chosenOrderedUrls[0] ?? chosen.url;
    const lowerTierUrls = candidates
      .slice(1)
      .map((c) => prioritizeCdnUrls([c.url, ...c.backupUrls])[0] ?? c.url)
      .filter((u) => u && u !== primaryUrl);
    const mergedBackups = [...new Set([...chosenOrderedUrls.slice(1), ...lowerTierUrls])].filter(
      (u) => u !== primaryUrl,
    );

    const result: BiliAudioStream = {
      url: primaryUrl,
      backupUrls: mergedBackups,
      headers: this.buildPlaybackHeaders(),
      qualityId: chosen.qualityId,
      qualityLabel: qualityLabelFromId(chosen.qualityId, chosen.bandwidth),
      bandwidth: chosen.bandwidth,
      durationSec: Math.floor(asNumber(data?.timelength) / 1000),
    };
    this.setCachedAudioStream(cacheKey, result);
    return this.cloneAudioStream(result);
  }

  private buildPlaybackHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Referer: BILI_REFERER,
      Origin: BILI_ORIGIN,
      'User-Agent': BILI_USER_AGENT,
    };
    const cookie = this.buildCookieHeader();
    if (cookie) {
      headers.Cookie = cookie;
    }
    return headers;
  }
}
