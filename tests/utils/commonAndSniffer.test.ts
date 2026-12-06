import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODULES,
  MODULE_LABEL_MAP,
  MODULE_META,
  MODULE_SLASH_CHOICES,
  type ModuleKey,
} from '../../src/config/defaults.js';
import {
  clampInt,
  clampUnit,
  escapeRegExp,
  formatDateKeyInTz,
  formatMinuteTimestampInTz,
  formatPreviousDateKeyInTz,
  isRecord,
  pickFrom,
  sleep,
} from '../../src/utils/common.js';
import {
  buildDiscordWebpProxyUrl,
  detectImageMimeFromBuffer,
  extractLowerUrlPathname,
  inferImageMimeFromMeta,
  parseImageDimensionsFromBuffer,
} from '../../src/utils/imageSniffer.js';

function makePngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeGifBuffer(width: number, height: number, version: '87a' | '89a' = '89a'): Buffer {
  const buf = Buffer.alloc(10);
  buf.write(`GIF${version}`, 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function makeJpegBuffer(width: number, height: number, sofMarker = 0xc0): Buffer {
  // SOI + APP1(4 bytes payload) + SOF segment + EOI
  const buf = Buffer.alloc(2 + 2 + 6 + 2 + 9 + 2);
  let off = 0;
  buf[off++] = 0xff;
  buf[off++] = 0xd8;
  // APP1 marker
  buf[off++] = 0xff;
  buf[off++] = 0xe1;
  buf.writeUInt16BE(6, off);
  off += 6;
  // SOF marker
  buf[off++] = 0xff;
  buf[off++] = sofMarker;
  buf.writeUInt16BE(9, off); // segLen
  buf[off + 2] = 8; // precision
  buf.writeUInt16BE(height, off + 3);
  buf.writeUInt16BE(width, off + 5);
  off += 9;
  buf[off++] = 0xff;
  buf[off++] = 0xd9;
  return buf;
}

function makeWebpVp8Buffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function makeWebpVp8lBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(17, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(5, 16);
  buf[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(packed >>> 0, 21);
  return buf;
}

function makeWebpVp8xBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wm1 = width - 1;
  const hm1 = height - 1;
  buf[24] = wm1 & 0xff;
  buf[25] = (wm1 >> 8) & 0xff;
  buf[26] = (wm1 >> 16) & 0xff;
  buf[27] = hm1 & 0xff;
  buf[28] = (hm1 >> 8) & 0xff;
  buf[29] = (hm1 >> 16) & 0xff;
  return buf;
}

describe('src/utils/common.ts', () => {
  it('validates plain objects with isRecord', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('str')).toBe(false);
    expect(isRecord(42)).toBe(false);
  });

  it('clamps unit values and integers safely', () => {
    expect(clampUnit(0.5)).toBe(0.5);
    expect(clampUnit(-0.2)).toBe(0);
    expect(clampUnit(1.5)).toBe(1);
    expect(clampUnit(Number.NaN)).toBe(0);
    expect(clampUnit(Number.POSITIVE_INFINITY)).toBe(0);

    expect(clampInt(5.9, 0, 10)).toBe(5);
    expect(clampInt(-5, 0, 10)).toBe(0);
    expect(clampInt(99, 0, 10)).toBe(10);
    expect(clampInt(Number.NaN, 3, 10)).toBe(3);
  });

  it('picks items deterministically with rng callback or numeric roll', () => {
    const items = ['a', 'b', 'c'] as const;
    expect(pickFrom(items, () => 0)).toBe('a');
    expect(pickFrom(items, () => 0.5)).toBe('b');
    expect(pickFrom(items, () => 1)).toBe('c');
    expect(pickFrom(items, 0.999)).toBe('c');
    expect(pickFrom(items, -1)).toBe('a');
    expect(pickFrom(items, Number.NaN)).toBe('a');
    expect(() => pickFrom([])).toThrow(RangeError);
  });

  it('escapes regex metacharacters and resolves sleep', async () => {
    const literal = 'a.b*c+d?e^f$g(h)i[j]k{l}m|n\\o';
    const escaped = escapeRegExp(literal);
    expect(new RegExp(`^${escaped}$`).test(literal)).toBe(true);
    expect(new RegExp(`^${escaped}$`).test(literal.replace('.', 'X'))).toBe(false);
    await expect(sleep(0)).resolves.toBeUndefined();
  });

  it('formats timezone date keys and minute timestamps with caching and fallback', () => {
    // 2026-03-15T16:30:00Z -> 2026-03-16 00:30 in Asia/Shanghai (+8), 2026-03-15 16:30 in UTC
    const ts = Date.UTC(2026, 2, 15, 16, 30, 0);
    expect(formatDateKeyInTz(ts, 'Asia/Shanghai')).toBe('2026-03-16');
    expect(formatPreviousDateKeyInTz(ts, 'Asia/Shanghai')).toBe('2026-03-15');
    expect(formatMinuteTimestampInTz(ts, 'Asia/Shanghai')).toBe('2026-03-16 00:30');

    expect(formatDateKeyInTz(ts, 'UTC')).toBe('2026-03-15');
    expect(formatPreviousDateKeyInTz(ts, 'UTC')).toBe('2026-03-14');
    expect(formatMinuteTimestampInTz(ts, 'UTC')).toBe('2026-03-15 16:30');

    // Invalid timezone gracefully falls back to Asia/Shanghai
    expect(formatDateKeyInTz(ts, 'Invalid/Timezone_XYZ')).toBe('2026-03-16');
    expect(formatMinuteTimestampInTz(ts, 'Invalid/Timezone_XYZ')).toBe('2026-03-16 00:30');
    expect(formatMinuteTimestampInTz(Number.NaN, 'UTC')).toBe('');
  });
});

describe('src/utils/imageSniffer.ts', () => {
  it('strips query/hash and extracts lowercased URL pathnames', () => {
    expect(
      extractLowerUrlPathname(
        'https://cdn.discordapp.com/attachments/1/2/Photo.PNG?ex=6789&is=abcd#frag',
      ),
    ).toBe('/attachments/1/2/photo.png');
    expect(extractLowerUrlPathname('Image.JPG?v=2#top')).toBe('image.jpg');
    expect(extractLowerUrlPathname('https://example.png')).toBe('/');
    expect(extractLowerUrlPathname(null)).toBe('');
  });

  it('infers supported image MIME from metadata with query-stripped URL fallback', () => {
    expect(inferImageMimeFromMeta({ contentType: 'image/jpg; charset=binary' })).toBe('image/jpeg');
    expect(inferImageMimeFromMeta({ contentType: 'image/webp' })).toBe('image/webp');
    expect(
      inferImageMimeFromMeta({
        contentType: 'application/octet-stream',
        url: 'https://cdn.discordapp.com/attachments/1/2/embed.PNG?ex=abc&hm=def',
      }),
    ).toBe('image/png');
    expect(
      inferImageMimeFromMeta({
        proxyUrl: 'https://media.discordapp.net/attachments/1/2/anim.GIF?size=512',
      }),
    ).toBe('image/gif');
    expect(inferImageMimeFromMeta({ contentType: 'application/pdf', name: 'x.png' })).toBeNull();
    expect(inferImageMimeFromMeta({ contentType: 'image/svg+xml', name: 'x.svg' })).toBeNull();
  });

  it('detects magic bytes and parses dimensions for PNG, JPEG, GIF, and WebP variants', () => {
    const png = makePngBuffer(832, 1216);
    expect(detectImageMimeFromBuffer(png)).toBe('image/png');
    expect(parseImageDimensionsFromBuffer(png, 'image/png')).toEqual({ width: 832, height: 1216 });

    const gif = makeGifBuffer(640, 480, '87a');
    expect(detectImageMimeFromBuffer(gif)).toBe('image/gif');
    expect(parseImageDimensionsFromBuffer(gif, 'image/gif')).toEqual({ width: 640, height: 480 });

    const jpeg = makeJpegBuffer(1920, 1080, 0xc2);
    expect(detectImageMimeFromBuffer(jpeg)).toBe('image/jpeg');
    expect(parseImageDimensionsFromBuffer(jpeg, 'image/jpeg')).toEqual({
      width: 1920,
      height: 1080,
    });

    const vp8 = makeWebpVp8Buffer(1024, 768);
    expect(detectImageMimeFromBuffer(vp8)).toBe('image/webp');
    expect(parseImageDimensionsFromBuffer(vp8, 'image/webp')).toEqual({ width: 1024, height: 768 });

    const vp8l = makeWebpVp8lBuffer(512, 512);
    expect(parseImageDimensionsFromBuffer(vp8l, 'image/webp')).toEqual({ width: 512, height: 512 });

    const vp8x = makeWebpVp8xBuffer(2048, 1536);
    expect(parseImageDimensionsFromBuffer(vp8x, 'image/webp')).toEqual({
      width: 2048,
      height: 1536,
    });

    expect(detectImageMimeFromBuffer(Buffer.from('plain text'))).toBeNull();
    expect(parseImageDimensionsFromBuffer(Buffer.alloc(4), 'image/png')).toBeNull();
  });

  it('builds Discord WebP proxy URLs with proportional scaling or format-only when dims unknown', () => {
    const cdnUrl = 'https://cdn.discordapp.com/attachments/10/20/pic.png?ex=111&hm=222';
    const scaled = buildDiscordWebpProxyUrl(cdnUrl, { width: 2560, height: 1280 }, 1280);
    expect(scaled).not.toBeNull();
    const scaledParsed = new URL(scaled!);
    expect(scaledParsed.hostname).toBe('media.discordapp.net');
    expect(scaledParsed.searchParams.get('format')).toBe('webp');
    expect(scaledParsed.searchParams.get('width')).toBe('1280');
    expect(scaledParsed.searchParams.get('height')).toBe('640');
    expect(scaledParsed.searchParams.get('ex')).toBe('111');

    // Does not upscale small images beyond original dimensions
    const small = buildDiscordWebpProxyUrl(cdnUrl, { width: 400, height: 300 }, 1280);
    const smallParsed = new URL(small!);
    expect(smallParsed.searchParams.get('width')).toBe('400');
    expect(smallParsed.searchParams.get('height')).toBe('300');

    // Unknown dimensions: format=webp only, strips stray width/height
    const unknownDims = buildDiscordWebpProxyUrl(
      'https://media.discordapp.net/attachments/10/20/pic.png?width=999',
      null,
      1280,
    );
    const unknownParsed = new URL(unknownDims!);
    expect(unknownParsed.searchParams.get('format')).toBe('webp');
    expect(unknownParsed.searchParams.has('width')).toBe(false);
    expect(unknownParsed.searchParams.has('height')).toBe(false);

    // Rejects non-Discord URLs and malformed URLs
    expect(buildDiscordWebpProxyUrl('https://example.com/a.png', { width: 100, height: 100 }, 1280)).toBeNull();
    expect(buildDiscordWebpProxyUrl('not-a-url', null, 1280)).toBeNull();
  });
});

describe('MODULE_META canonical registry', () => {
  it('covers all 15 ModuleKey entries with label map and slash choices', () => {
    const expectedKeys = Object.keys(DEFAULT_MODULES) as ModuleKey[];
    expect(MODULE_META).toHaveLength(expectedKeys.length);
    for (const key of expectedKeys) {
      expect(MODULE_LABEL_MAP[key]).toBeTruthy();
      expect(MODULE_SLASH_CHOICES.some((c) => c.value === key)).toBe(true);
    }
  });
});
