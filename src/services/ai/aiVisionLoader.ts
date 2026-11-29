import type { LlmImageUrlPart } from '../llmClient.js';
import {
  AI_VISION_COMPRESS_THRESHOLD_BYTES,
  MAX_AI_IMAGE_BYTES,
  MAX_AI_IMAGES_PER_MESSAGE,
  MAX_AI_VISION_MAX_SIDE,
  type DiscordAttachmentLike,
} from './aiTypes.js';

const EXT_TO_IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function extractLowerPathname(raw: string | null | undefined): string {
  return (raw ?? '').trim().split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
}

export function inferAttachmentImageMime(att: DiscordAttachmentLike): string | null {
  const cleaned = att.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (cleaned === 'image/jpg') {
    return 'image/jpeg';
  }
  if (cleaned.startsWith('image/')) {
    return cleaned;
  }
  if (cleaned && cleaned !== 'application/octet-stream') {
    return null;
  }

  for (const candidate of [
    extractLowerPathname(att.name),
    extractLowerPathname(att.url),
    extractLowerPathname(att.proxyUrl),
  ]) {
    if (!candidate) continue;
    for (const [ext, mime] of Object.entries(EXT_TO_IMAGE_MIME)) {
      if (candidate.endsWith(ext)) {
        return mime;
      }
    }
  }
  return null;
}

export function hasImageAttachmentCandidate(
  attachments: ReadonlyArray<DiscordAttachmentLike> | undefined,
): boolean {
  if (!attachments || attachments.length === 0) return false;
  return attachments.some(
    (att) => (att.size === null || att.size > 0) && inferAttachmentImageMime(att) !== null,
  );
}

export function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6) {
    const sig6 = buf.toString('ascii', 0, 6);
    if (sig6 === 'GIF87a' || sig6 === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function isDiscordProxyHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'media.discordapp.net' || lower.endsWith('.discordapp.net');
}

function resolveDiscordMediaProxyUrl(att: DiscordAttachmentLike): string | null {
  for (const raw of [att.proxyUrl, att.url]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (isDiscordProxyHost(parsed.hostname)) {
        return parsed.toString();
      }
      if (
        parsed.hostname.toLowerCase() === 'cdn.discordapp.com' &&
        parsed.pathname.startsWith('/attachments/')
      ) {
        parsed.hostname = 'media.discordapp.net';
        return parsed.toString();
      }
    } catch {
      // Ignore malformed URL
    }
  }
  return null;
}

function buildVisionFetchCandidates(att: DiscordAttachmentLike, declaredMime: string): string[] {
  if (typeof att.size === 'number' && att.size <= 0) {
    return [];
  }

  const proxyBase = resolveDiscordMediaProxyUrl(att);
  const width = typeof att.width === 'number' && att.width > 0 ? Math.floor(att.width) : null;
  const height = typeof att.height === 'number' && att.height > 0 ? Math.floor(att.height) : null;
  const hasValidDims = width !== null && height !== null;
  const exceedsSide =
    hasValidDims && Math.max(width, height) > MAX_AI_VISION_MAX_SIDE;
  const exceedsBytesCap = typeof att.size === 'number' && att.size > MAX_AI_IMAGE_BYTES;
  const shouldCompress =
    typeof att.size === 'number' && att.size > AI_VISION_COMPRESS_THRESHOLD_BYTES;

  const urls: string[] = [];
  const pushUnique = (candidate: string | null | undefined): void => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) return;
    if (!urls.includes(trimmed)) {
      urls.push(trimmed);
    }
  };

  if (proxyBase && declaredMime !== 'image/gif' && (exceedsSide || exceedsBytesCap || shouldCompress)) {
    try {
      const scaled = new URL(proxyBase);
      scaled.searchParams.set('format', 'webp');
      if (hasValidDims) {
        const scale = Math.min(1, MAX_AI_VISION_MAX_SIDE / Math.max(width, height));
        scaled.searchParams.set('width', String(Math.max(1, Math.round(width * scale))));
        scaled.searchParams.set('height', String(Math.max(1, Math.round(height * scale))));
      }
      pushUnique(scaled.toString());
    } catch {
      // Fall through to raw URL candidates if URL construction fails
    }
  }

  if (!exceedsBytesCap) {
    pushUnique(att.url);
    pushUnique(att.proxyUrl);
  }

  return urls;
}

export async function loadImageParts(
  attachments: ReadonlyArray<DiscordAttachmentLike>,
  fetchFn: typeof fetch = fetch,
): Promise<LlmImageUrlPart[]> {
  const candidates: Array<{ att: DiscordAttachmentLike; declaredMime: string }> = [];
  for (const att of attachments) {
    if (typeof att.size === 'number' && att.size <= 0) continue;
    const declaredMime = inferAttachmentImageMime(att);
    if (!declaredMime) continue;
    candidates.push({ att, declaredMime });
    if (candidates.length >= MAX_AI_IMAGES_PER_MESSAGE) break;
  }

  if (candidates.length === 0) return [];

  const parts: LlmImageUrlPart[] = [];
  for (const { att, declaredMime } of candidates) {
    const candidateUrls = buildVisionFetchCandidates(att, declaredMime);
    let loaded = false;

    for (const targetUrl of candidateUrls) {
      try {
        const res = await fetchFn(targetUrl, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > MAX_AI_IMAGE_BYTES) continue;

        const sniffedMime = detectImageMimeFromBuffer(buf);
        const rawRespMime = res.headers?.get?.('content-type')?.split(';')[0]?.trim().toLowerCase();
        const respMime =
          rawRespMime === 'image/jpg'
            ? 'image/jpeg'
            : rawRespMime && rawRespMime.startsWith('image/')
              ? rawRespMime
              : null;
        const resolvedMime = sniffedMime ?? respMime ?? declaredMime;

        parts.push({
          type: 'image_url',
          image_url: {
            url: `data:${resolvedMime};base64,${buf.toString('base64')}`,
          },
        });
        loaded = true;
        break;
      } catch {
        // Try next candidate URL or fall through to skip
      }
    }

    if (!loaded) {
      console.info(
        `[ai:vision_skip] name=${att.name ?? 'unnamed'} size=${att.size ?? 'unknown'} urls=${candidateUrls.length}`,
      );
    }
  }

  return parts;
}
