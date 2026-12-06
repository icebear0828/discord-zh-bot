import { VALID_IMAGE_ASPECT_RATIOS, type ImageAspectRatio } from '../../config/defaults.js';
import {
  detectImageMimeFromBuffer,
  inferImageMimeFromMeta,
  parseImageDimensionsFromBuffer,
  type ImageDimensions,
} from '../../utils/imageSniffer.js';

export type { ImageDimensions };

export const MAX_INIT_IMAGE_BYTES = 10 * 1024 * 1024;
export const INIT_IMAGE_FETCH_TIMEOUT_MS = 15_000;

export const ALLOWED_INIT_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const OPUS_RATIO_TABLE: ReadonlyArray<{ ratio: ImageAspectRatio; value: number }> = [
  { ratio: '2:3', value: 832 / 1216 },
  { ratio: '3:2', value: 1216 / 832 },
  { ratio: '1:1', value: 1024 / 1024 },
  { ratio: '9:16', value: 768 / 1344 },
  { ratio: '16:9', value: 1344 / 768 },
];

export interface InitAttachmentLike {
  url: string;
  fallbackUrl?: string | null;
  contentType?: string | null;
  size?: number | null;
  name?: string | null;
}

export type InitAttachmentValidationResult =
  | { ok: true; mime: string }
  | { ok: false; errorMessage: string };

export type DownloadInitImageResult =
  | {
      ok: true;
      dataUrl: string;
      width: number | null;
      height: number | null;
      inferredAspectRatio: ImageAspectRatio | null;
    }
  | { ok: false; errorMessage: string };

/**
 * Extracts pixel dimensions directly from PNG, JPEG, WebP, or GIF file headers
 * without pulling in native image dependencies.
 */
export function extractImageDimensions(buf: Buffer): ImageDimensions | null {
  const mime = detectImageMimeFromBuffer(buf);
  if (!mime) return null;
  return parseImageDimensionsFromBuffer(buf, mime);
}

/**
 * Maps arbitrary source image dimensions to the closest NovelAI Opus 0-Anlas aspect ratio.
 */
export function inferClosestImageAspectRatio(width: number, height: number): ImageAspectRatio {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return VALID_IMAGE_ASPECT_RATIOS[0];
  }
  const actualRatio = width / height;
  let best = OPUS_RATIO_TABLE[0]!;
  let bestDist = Infinity;
  for (const candidate of OPUS_RATIO_TABLE) {
    const dist = Math.abs(Math.log(actualRatio / candidate.value));
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best.ratio;
}

export function validateInitAttachmentMeta(
  attachment: InitAttachmentLike,
): InitAttachmentValidationResult {
  if (typeof attachment.size === 'number' && attachment.size > MAX_INIT_IMAGE_BYTES) {
    const mb = (attachment.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      errorMessage: `垫图文件过大（${mb} MB），最大支持 ${MAX_INIT_IMAGE_BYTES / (1024 * 1024)} MB 以内的 PNG / JPG / WebP / GIF 图片。`,
    };
  }

  const mime = inferImageMimeFromMeta({
    contentType: attachment.contentType,
    name: attachment.name,
    url: attachment.url,
    proxyUrl: attachment.fallbackUrl,
  });
  if (!mime || !ALLOWED_INIT_IMAGE_MIMES.has(mime)) {
    return {
      ok: false,
      errorMessage: '请上传受支持的图片格式（PNG / JPG / WebP / GIF）。',
    };
  }

  return { ok: true, mime };
}

/**
 * Validates and downloads a Discord attachment (or message image) into a Base64 data URL
 * along with extracted dimensions and best-matching Opus 0-Anlas aspect ratio.
 */
export async function downloadInitImageAttachment(
  attachment: InitAttachmentLike,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<DownloadInitImageResult> {
  const metaCheck = validateInitAttachmentMeta(attachment);
  if (!metaCheck.ok) {
    return metaCheck;
  }

  const url = attachment.url?.trim() ?? '';
  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    return {
      ok: false,
      errorMessage: '无效的垫图链接，无法下载底图。',
    };
  }

  const candidateUrls = [url];
  const fallbackUrl = attachment.fallbackUrl?.trim() ?? '';
  if (
    fallbackUrl &&
    fallbackUrl !== url &&
    (fallbackUrl.startsWith('https://') || fallbackUrl.startsWith('http://'))
  ) {
    candidateUrls.push(fallbackUrl);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INIT_IMAGE_FETCH_TIMEOUT_MS);

  try {
    let lastStatus = 0;
    let buf: Buffer | null = null;

    for (const targetUrl of candidateUrls) {
      const res = await fetchFn(targetUrl, { signal: controller.signal });
      if (!res.ok) {
        lastStatus = res.status;
        continue;
      }
      buf = Buffer.from(await res.arrayBuffer());
      break;
    }

    if (!buf) {
      return {
        ok: false,
        errorMessage: `下载垫图失败（HTTP ${lastStatus}），请稍后重试或重新上传图片。`,
      };
    }
    if (buf.length === 0) {
      return {
        ok: false,
        errorMessage: '下载到的垫图内容为空，请重新上传图片。',
      };
    }
    if (buf.length > MAX_INIT_IMAGE_BYTES) {
      const mb = (buf.length / (1024 * 1024)).toFixed(1);
      return {
        ok: false,
        errorMessage: `垫图体积超过上限（${mb} MB > ${MAX_INIT_IMAGE_BYTES / (1024 * 1024)} MB）。`,
      };
    }

    const sniffedMime = detectImageMimeFromBuffer(buf);
    const resolvedMime = sniffedMime ?? metaCheck.mime;
    if (!ALLOWED_INIT_IMAGE_MIMES.has(resolvedMime)) {
      return {
        ok: false,
        errorMessage: '无法识别该垫图的图片编码，仅支持 PNG / JPG / WebP / GIF。',
      };
    }

    const dims = extractImageDimensions(buf);
    const inferredAspectRatio = dims ? inferClosestImageAspectRatio(dims.width, dims.height) : null;

    return {
      ok: true,
      dataUrl: `data:${resolvedMime};base64,${buf.toString('base64')}`,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      inferredAspectRatio,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      errorMessage: isAbort
        ? '下载垫图超时，请检查网络或重新上传图片后再试。'
        : '下载垫图时发生异常，请稍后重试。',
    };
  } finally {
    clearTimeout(timer);
  }
}
