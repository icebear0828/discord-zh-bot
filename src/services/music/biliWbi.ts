import { createHash } from 'node:crypto';

const MIXIN_KEY_ENC_TAB: readonly number[] = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const WBI_FILTER_RE = /[!'()*]/g;

export function extractWbiKeyFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    if (!segment) return null;
    const dotIdx = segment.lastIndexOf('.');
    const stem = dotIdx > 0 ? segment.slice(0, dotIdx) : segment;
    return stem.trim() || null;
  } catch {
    return null;
  }
}

export function deriveWbiMixinKey(imgKey: string, subKey: string): string {
  const raw = `${imgKey}${subKey}`;
  let out = '';
  for (const idx of MIXIN_KEY_ENC_TAB) {
    if (idx < raw.length) {
      out += raw[idx];
      if (out.length >= 32) break;
    }
  }
  return out;
}

export function buildWbiQueryString(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key] ?? '')}`)
    .join('&');
}

export function signWbiParams(
  params: Readonly<Record<string, string | number>>,
  imgKey: string,
  subKey: string,
  timestampSec = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const mixinKey = deriveWbiMixinKey(imgKey, subKey);
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    normalized[key] = String(value).replace(WBI_FILTER_RE, '');
  }
  normalized.wts = String(timestampSec);

  const query = buildWbiQueryString(normalized);
  const wRid = createHash('md5').update(`${query}${mixinKey}`).digest('hex');

  return {
    ...normalized,
    w_rid: wRid,
  };
}
