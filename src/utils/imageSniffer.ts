export type SupportedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface DiscordImageAttachmentLike {
  readonly url?: string | null;
  readonly proxyUrl?: string | null;
  readonly contentType?: string | null;
  readonly name?: string | null;
  readonly size?: number | null;
  readonly width?: number | null;
  readonly height?: number | null;
}

const SUPPORTED_IMAGE_MIMES: ReadonlySet<string> = new Set<SupportedImageMime>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const EXT_TO_IMAGE_MIME: ReadonlyArray<readonly [string, SupportedImageMime]> = [
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
];

export function extractLowerUrlPathname(rawUrl: string | null | undefined): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).pathname.toLowerCase();
    } catch {
      // Fall back to stripping query/hash directly when URL is malformed
    }
  }
  return trimmed.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
}

export function inferImageMimeFromMeta(
  att: DiscordImageAttachmentLike,
): SupportedImageMime | null {
  const cleaned = att.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (cleaned === 'image/jpg') {
    return 'image/jpeg';
  }
  if (cleaned && SUPPORTED_IMAGE_MIMES.has(cleaned)) {
    return cleaned as SupportedImageMime;
  }
  if (cleaned && cleaned !== 'application/octet-stream') {
    return null;
  }

  for (const candidate of [
    extractLowerUrlPathname(att.name),
    extractLowerUrlPathname(att.url),
    extractLowerUrlPathname(att.proxyUrl),
  ]) {
    if (!candidate) continue;
    for (const [ext, mime] of EXT_TO_IMAGE_MIME) {
      if (candidate.endsWith(ext)) {
        return mime;
      }
    }
  }
  return null;
}

export function detectImageMimeFromBuffer(buf: Buffer): SupportedImageMime | null {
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

function parseJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 1 < buf.length) {
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      continue;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    const isSofMarker =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSofMarker && segLen >= 7 && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) {
        return { width, height };
      }
      return null;
    }

    offset += segLen;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (
    buf.length < 12 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payload = offset + 8;

    if (chunkId === 'VP8 ' && payload + 10 <= buf.length) {
      if (buf[payload + 3] === 0x9d && buf[payload + 4] === 0x01 && buf[payload + 5] === 0x2a) {
        const width = buf.readUInt16LE(payload + 6) & 0x3fff;
        const height = buf.readUInt16LE(payload + 8) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      }
    } else if (chunkId === 'VP8L' && payload + 5 <= buf.length && buf[payload] === 0x2f) {
      const packed = buf.readUInt32LE(payload + 1);
      const width = (packed & 0x3fff) + 1;
      const height = ((packed >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunkId === 'VP8X' && payload + 10 <= buf.length) {
      const width =
        1 + (buf[payload + 4]! | (buf[payload + 5]! << 8) | (buf[payload + 6]! << 16));
      const height =
        1 + (buf[payload + 7]! | (buf[payload + 8]! << 8) | (buf[payload + 9]! << 16));
      if (width > 0 && height > 0) return { width, height };
    }

    const step = chunkSize + (chunkSize & 1);
    if (step <= 0) break;
    offset = payload + step;
  }
  return null;
}

export function parseImageDimensionsFromBuffer(
  buf: Buffer,
  mime: SupportedImageMime,
): ImageDimensions | null {
  if (mime === 'image/png') {
    if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') {
      return null;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === 'image/gif') {
    if (buf.length < 10) return null;
    const sig = buf.toString('ascii', 0, 6);
    if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === 'image/jpeg') {
    return parseJpegDimensions(buf);
  }

  if (mime === 'image/webp') {
    return parseWebpDimensions(buf);
  }

  return null;
}

function isDiscordProxyHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'media.discordapp.net' || lower.endsWith('.discordapp.net');
}

export function buildDiscordWebpProxyUrl(
  rawUrl: string,
  dims: ImageDimensions | null,
  maxSidePx: number,
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (isDiscordProxyHost(hostLower)) {
    // Already on Discord media proxy host
  } else if (hostLower === 'cdn.discordapp.com' && parsed.pathname.startsWith('/attachments/')) {
    parsed.hostname = 'media.discordapp.net';
  } else {
    return null;
  }

  parsed.searchParams.set('format', 'webp');
  if (
    dims !== null &&
    Number.isFinite(dims.width) &&
    Number.isFinite(dims.height) &&
    dims.width > 0 &&
    dims.height > 0 &&
    Number.isFinite(maxSidePx) &&
    maxSidePx > 0
  ) {
    const w = Math.floor(dims.width);
    const h = Math.floor(dims.height);
    const maxSide = Math.max(1, Math.floor(maxSidePx));
    const scale = Math.min(1, maxSide / Math.max(w, h));
    parsed.searchParams.set('width', String(Math.max(1, Math.round(w * scale))));
    parsed.searchParams.set('height', String(Math.max(1, Math.round(h * scale))));
  } else {
    parsed.searchParams.delete('width');
    parsed.searchParams.delete('height');
  }

  return parsed.toString();
}
