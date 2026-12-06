import {
  buildDiscordWebpProxyUrl,
  detectImageMimeFromBuffer,
  inferImageMimeFromMeta,
} from '../../utils/imageSniffer.js';
import type { LlmImageUrlPart } from '../llmClient.js';
import {
  AI_VISION_COMPRESS_THRESHOLD_BYTES,
  MAX_AI_IMAGE_BYTES,
  MAX_AI_IMAGES_PER_MESSAGE,
  MAX_AI_VISION_MAX_SIDE,
  type DiscordAttachmentLike,
} from './aiTypes.js';

export { detectImageMimeFromBuffer };

export function inferAttachmentImageMime(att: DiscordAttachmentLike): string | null {
  return inferImageMimeFromMeta(att);
}

export function hasImageAttachmentCandidate(
  attachments: ReadonlyArray<DiscordAttachmentLike> | undefined,
): boolean {
  if (!attachments || attachments.length === 0) return false;
  return attachments.some(
    (att) => (att.size === null || att.size > 0) && inferAttachmentImageMime(att) !== null,
  );
}

function buildVisionFetchCandidates(att: DiscordAttachmentLike, declaredMime: string): string[] {
  if (typeof att.size === 'number' && att.size <= 0) {
    return [];
  }

  const width = typeof att.width === 'number' && att.width > 0 ? Math.floor(att.width) : null;
  const height = typeof att.height === 'number' && att.height > 0 ? Math.floor(att.height) : null;
  const dims = width !== null && height !== null ? { width, height } : null;
  const exceedsSide = dims !== null && Math.max(dims.width, dims.height) > MAX_AI_VISION_MAX_SIDE;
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

  if (declaredMime !== 'image/gif' && (exceedsSide || exceedsBytesCap || shouldCompress)) {
    for (const raw of [att.proxyUrl, att.url]) {
      if (!raw) continue;
      const webpUrl = buildDiscordWebpProxyUrl(raw, dims, MAX_AI_VISION_MAX_SIDE);
      if (webpUrl) {
        pushUnique(webpUrl);
        break;
      }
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
