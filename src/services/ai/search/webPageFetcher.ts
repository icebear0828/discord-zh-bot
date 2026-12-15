import { lookup as nodeDnsLookup } from 'node:dns/promises';
import { isIP, isIPv4, isIPv6 } from 'node:net';
import { clampInt } from '../../../utils/common.js';
import type {
  FetchedWebPage,
  WebPageFetchOptions,
  WebPageFetchResult,
} from './searchTypes.js';

export const DEFAULT_FETCH_TIMEOUT_MS = 4_000;
export const DEFAULT_FETCH_MAX_BYTES = 512 * 1024;
export const DEFAULT_FETCH_MAX_CHARS = 1_500;
export const DEFAULT_FETCH_MAX_REDIRECTS = 3;
export const DEFAULT_FETCH_CONCURRENCY = 2;

export interface DnsLookupEntry {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<ReadonlyArray<DnsLookupEntry>>;

export interface WebPageFetcherDeps {
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/plain',
]);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.localdomain',
];

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  yen: '¥',
  euro: '€',
  pound: '£',
  times: '×',
  divide: '÷',
};

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await nodeDnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family,
  }));
};

function isBlockedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function isBlockedIpv4Words(hiWord: number, loWord: number): boolean {
  const a = (hiWord >>> 8) & 0xff;
  const b = hiWord & 0xff;
  const c = (loWord >>> 8) & 0xff;
  const d = loWord & 0xff;
  return isBlockedIpv4Octets(a, b, c, d);
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function expandIpv6ToWords(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const ipv4Tail = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!ipv4Tail) return null;
    const hi = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16);
    const lo = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const words: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      words.push(Number.parseInt(token, 16));
    }
    return words;
  };

  if (doubleColonParts.length === 1) {
    const words = parseSegment(doubleColonParts[0]!);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSegment(doubleColonParts[0]!);
  const right = parseSegment(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  let ip = rawIp.trim();
  if (!ip) return true;
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  // Scoped IPv6 address (e.g. fe80::1%en0) is always link-local / host-scoped.
  if (ip.includes('%')) return true;

  if (isIPv4(ip)) {
    const octets = parseIpv4Octets(ip);
    if (!octets) return true;
    return isBlockedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }

  if (isIPv6(ip)) {
    const words = expandIpv6ToWords(ip);
    if (!words || words.length !== 8) return true;
    const w0 = words[0]!;
    const w1 = words[1]!;
    const w2 = words[2]!;
    const w3 = words[3]!;
    const w4 = words[4]!;
    const w5 = words[5]!;
    const w6 = words[6]!;
    const w7 = words[7]!;

    const allZeroPrefix5 = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0;

    // Unspecified (::) and loopback (::1) and deprecated IPv4-compatible (::/96)
    if (allZeroPrefix5 && w5 === 0) {
      return true;
    }

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (allZeroPrefix5 && w5 === 0xffff) {
      return isBlockedIpv4Words(w6, w7);
    }

    // IPv4-translated (::ffff:0:0:0/96)
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
      return isBlockedIpv4Words(w6, w7);
    }

    // NAT64 well-known prefix (64:ff9b::/96)
    if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
      return isBlockedIpv4Words(w6, w7);
    }

    // NAT64 local-use prefix (64:ff9b:1::/48)
    if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) {
      return true;
    }

    // Discard-only (100::/64)
    if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) {
      return true;
    }

    // Teredo (2001::/32), benchmarking (2001:2::/48), documentation (2001:db8::/32)
    if (w0 === 0x2001 && (w1 === 0x0000 || (w1 === 0x0002 && w2 === 0x0000) || w1 === 0x0db8)) {
      return true;
    }

    // 6to4 (2002::/16) embeds IPv4 in w1..w2
    if (w0 === 0x2002) {
      return isBlockedIpv4Words(w1, w2);
    }

    // Unique local address fc00::/7
    if ((w0 & 0xfe00) === 0xfc00) return true;

    // Link-local fe80::/10 and deprecated site-local fec0::/10
    if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) return true;

    // Multicast ff00::/8
    if ((w0 & 0xff00) === 0xff00) return true;

    return false;
  }

  // Fail closed for unrecognized IP strings.
  return true;
}

function unbracketHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return lower.slice(1, -1);
  }
  return lower;
}

function isBlockedHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (BLOCKED_HOSTNAMES.has(hostname)) return true;
  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (hostname.endsWith(suffix)) return true;
  }
  return false;
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    const err = new Error('Operation aborted');
    err.name = 'AbortError';
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function validateFetchTargetUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
  signal?: AbortSignal,
): Promise<{ ok: true; url: URL; domain: string } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported_protocol' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'credentials_not_allowed' };
  }

  const host = unbracketHostname(parsed.hostname);
  if (!host || isBlockedHostname(host)) {
    return { ok: false, reason: 'ssrf_blocked_host' };
  }

  if (host.includes('%')) {
    return { ok: false, reason: 'ssrf_blocked_ip' };
  }

  if (isIP(host) !== 0) {
    if (isBlockedIpAddress(host)) {
      return { ok: false, reason: 'ssrf_blocked_ip' };
    }
    return {
      ok: true,
      url: parsed,
      domain: host.replace(/^www\./, ''),
    };
  }

  let addresses: ReadonlyArray<DnsLookupEntry>;
  try {
    addresses = await raceWithSignal(dnsLookup(host), signal);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, reason: 'timeout' };
    }
    return { ok: false, reason: 'dns_lookup_failed' };
  }

  if (addresses.length === 0) {
    return { ok: false, reason: 'dns_lookup_empty' };
  }

  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      return { ok: false, reason: 'ssrf_blocked_ip' };
    }
  }

  return {
    ok: true,
    url: parsed,
    domain: host.replace(/^www\./, ''),
  };
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(
    /&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|([a-zA-Z]{2,10}));/g,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        if (
          Number.isInteger(codePoint) &&
          codePoint > 0 &&
          codePoint <= 0x10ffff &&
          (codePoint < 0xd800 || codePoint > 0xdfff)
        ) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
      if (dec !== undefined) {
        const codePoint = Number.parseInt(dec, 10);
        if (
          Number.isInteger(codePoint) &&
          codePoint > 0 &&
          codePoint <= 0x10ffff &&
          (codePoint < 0xd800 || codePoint > 0xdfff)
        ) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
      if (named !== undefined) {
        const resolved = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (resolved !== undefined) {
          return resolved;
        }
      }
      return match;
    },
  );
}

function normalizeExtractedWhitespace(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\t\f\v \u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines.join('\n');
}

function truncateTextWithEllipsis(text: string, maxChars: number): { text: string; truncated: boolean } {
  const safeCap = Math.max(100, Math.trunc(maxChars));
  if (text.length <= safeCap) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, safeCap).trimEnd()}…`,
    truncated: true,
  };
}

export function extractReadableTextFromHtml(
  html: string,
  maxChars = DEFAULT_FETCH_MAX_CHARS,
): { title: string; text: string; truncated: boolean } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch?.[1] ?? '';
  const title = normalizeExtractedWhitespace(
    decodeHtmlEntities(rawTitle.replace(/<[^>]+>/g, ' ')),
  )
    .replace(/\n+/g, ' ')
    .slice(0, 160);

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Strip self-closing noisy tags first so they never match paired or unclosed-EOF regexes.
    .replace(
      /<(?:script|style|noscript|svg|nav|footer|template|iframe)\b[^>]*\/\s*>/gi,
      ' ',
    )
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, ' ')
    // Handle unclosed noisy blocks when response stream was cut mid-tag by byte cap.
    .replace(
      /<(?:script|style|noscript|svg|nav|footer|template|iframe)\b[^>]*>[\s\S]*$/i,
      ' ',
    )
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote|main|header|dd|dt)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  cleaned = decodeHtmlEntities(cleaned);
  const normalized = normalizeExtractedWhitespace(cleaned);
  const { text, truncated } = truncateTextWithEllipsis(normalized, maxChars);
  return { title, text, truncated };
}

function parseContentTypeHeader(rawHeader: string | null): {
  mimeType: string;
  charset: string;
} {
  if (!rawHeader) {
    return { mimeType: '', charset: 'utf-8' };
  }
  const parts = rawHeader.split(';').map((p) => p.trim());
  const mimeType = (parts[0] ?? '').toLowerCase();
  let charset = 'utf-8';
  for (let i = 1; i < parts.length; i += 1) {
    const match = /^charset\s*=\s*"?([^"\s;]+)"?$/i.exec(parts[i] ?? '');
    if (match?.[1]) {
      charset = match[1].toLowerCase();
      break;
    }
  }
  return { mimeType, charset };
}

function decodeBytesWithCharset(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

async function readBodyTextWithByteCap(
  response: Response,
  maxBytes: number,
  charset: string,
  signal: AbortSignal,
): Promise<{ text: string; byteTruncated: boolean }> {
  const safeCap = Math.max(1024, Math.trunc(maxBytes));
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    const byteTruncated = buf.byteLength > safeCap;
    const sliced = byteTruncated ? buf.subarray(0, safeCap) : buf;
    return {
      text: decodeBytesWithCharset(sliced, charset),
      byteTruncated,
    };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let byteTruncated = false;

  const onAbort = (): void => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (totalBytes + value.byteLength > safeCap) {
        const remaining = safeCap - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        byteTruncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Reader already released or cancelled.
    }
  }

  if (signal.aborted) {
    const err = new Error('Fetch stream aborted');
    err.name = 'AbortError';
    throw err;
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: decodeBytesWithCharset(combined, charset),
    byteTruncated,
  };
}

export async function fetchWebPage(
  rawUrl: string,
  options: WebPageFetchOptions = {},
  deps: WebPageFetcherDeps = {},
): Promise<WebPageFetchResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;
  const timeoutMs = clampInt(options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS, 20, 30_000);
  const maxBytes = clampInt(options.maxBytes ?? DEFAULT_FETCH_MAX_BYTES, 4 * 1024, 2 * 1024 * 1024);
  const maxChars = clampInt(options.maxChars ?? DEFAULT_FETCH_MAX_CHARS, 200, 6_000);
  const maxRedirects = clampInt(options.maxRedirects ?? DEFAULT_FETCH_MAX_REDIRECTS, 0, 5);

  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;

  const onCallerAbort = (): void => {
    callerAborted = true;
    controller.abort(options.signal?.reason);
  };
  if (options.signal) {
    if (options.signal.aborted) {
      return { ok: false, url: rawUrl, reason: 'aborted' };
    }
    options.signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let currentUrl = rawUrl.trim();
    let currentDomain = '';
    let redirectsUsed = 0;

    for (;;) {
      const validation = await validateFetchTargetUrl(currentUrl, dnsLookup, controller.signal);
      if (!validation.ok) {
        if (callerAborted) return { ok: false, url: rawUrl, reason: 'aborted' };
        if (timedOut) return { ok: false, url: rawUrl, reason: 'timeout' };
        return { ok: false, url: rawUrl, reason: validation.reason };
      }
      currentUrl = validation.url.toString();
      currentDomain = validation.domain;

      let response: Response;
      try {
        response = await fetchFn(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'User-Agent': 'Mozilla/5.0 (compatible; zh-discord-bot/1.0)',
          },
        });
      } catch {
        if (callerAborted) return { ok: false, url: rawUrl, reason: 'aborted' };
        if (timedOut) return { ok: false, url: rawUrl, reason: 'timeout' };
        return { ok: false, url: rawUrl, reason: 'network_error' };
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location')?.trim();
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          return { ok: false, url: rawUrl, reason: 'redirect_missing_location' };
        }
        if (redirectsUsed >= maxRedirects) {
          return { ok: false, url: rawUrl, reason: 'too_many_redirects' };
        }
        try {
          currentUrl = new URL(location, currentUrl).toString();
        } catch {
          return { ok: false, url: rawUrl, reason: 'invalid_redirect_url' };
        }
        redirectsUsed += 1;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, url: rawUrl, reason: `http_${response.status}` };
      }

      const { mimeType, charset } = parseContentTypeHeader(response.headers.get('content-type'));
      if (!ALLOWED_CONTENT_TYPES.has(mimeType)) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, url: rawUrl, reason: 'unsupported_content_type' };
      }

      let rawBodyText: string;
      let byteTruncated: boolean;
      try {
        const readResult = await readBodyTextWithByteCap(
          response,
          maxBytes,
          charset,
          controller.signal,
        );
        rawBodyText = readResult.text;
        byteTruncated = readResult.byteTruncated;
      } catch {
        if (callerAborted) return { ok: false, url: rawUrl, reason: 'aborted' };
        if (timedOut) return { ok: false, url: rawUrl, reason: 'timeout' };
        return { ok: false, url: rawUrl, reason: 'read_error' };
      }

      if (mimeType === 'text/plain') {
        const normalizedPlain = normalizeExtractedWhitespace(rawBodyText);
        const { text, truncated } = truncateTextWithEllipsis(normalizedPlain, maxChars);
        if (!text) {
          return { ok: false, url: rawUrl, reason: 'empty_content' };
        }
        return {
          ok: true,
          page: {
            url: rawUrl,
            finalUrl: currentUrl,
            domain: currentDomain,
            title: currentDomain,
            text,
            contentType: mimeType,
            truncated: truncated || byteTruncated,
          },
        };
      }

      const extracted = extractReadableTextFromHtml(rawBodyText, maxChars);
      if (!extracted.text) {
        return { ok: false, url: rawUrl, reason: 'empty_content' };
      }

      return {
        ok: true,
        page: {
          url: rawUrl,
          finalUrl: currentUrl,
          domain: currentDomain,
          title: extracted.title || currentDomain,
          text: extracted.text,
          contentType: mimeType,
          truncated: extracted.truncated || byteTruncated,
        },
      };
    }
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

export async function fetchWebPages(
  urls: ReadonlyArray<string>,
  options: WebPageFetchOptions & { maxPages?: number; concurrency?: number } = {},
  deps: WebPageFetcherDeps = {},
): Promise<FetchedWebPage[]> {
  const maxPages = clampInt(options.maxPages ?? DEFAULT_FETCH_CONCURRENCY, 0, 4);
  if (maxPages === 0 || urls.length === 0) return [];

  const concurrency = clampInt(options.concurrency ?? DEFAULT_FETCH_CONCURRENCY, 1, 2);
  const seen = new Set<string>();
  const targetUrls: string[] = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    targetUrls.push(trimmed);
    if (targetUrls.length >= maxPages) break;
  }

  const results: Array<FetchedWebPage | null> = new Array<FetchedWebPage | null>(
    targetUrls.length,
  ).fill(null);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < targetUrls.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const url = targetUrls[idx];
      if (!url) continue;
      const fetched = await fetchWebPage(url, options, deps);
      if (fetched.ok) {
        results[idx] = fetched.page;
      }
    }
  };

  const workerCount = Math.min(concurrency, targetUrls.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results.filter((page): page is FetchedWebPage => page !== null);
}
