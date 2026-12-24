import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StickerFormatType } from 'discord.js';
import { detectImageMimeFromBuffer, extractLowerUrlPathname } from '../../utils/imageSniffer.js';

export const GIF_MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** Upload limit of an unboosted guild is 10 MiB; keep headroom for multipart overhead. */
export const GIF_MAX_OUTPUT_BYTES = 9.5 * 1024 * 1024;
export const GIF_MAX_DURATION_SEC = 10;
const GIF_MAX_SOURCES = 4;
const GIF_MAX_INPUT_PIXELS = 50_000_000;
const MAX_CONCURRENT_JOBS = 2;
const USER_COOLDOWN_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 45_000;

const STILL_PROFILES: readonly GifProfile[] = [
  { maxSide: 640, fps: 12 },
  { maxSide: 320, fps: 12 },
];
const ANIMATED_PROFILES: readonly GifProfile[] = [
  { maxSide: 480, fps: 12 },
  { maxSide: 320, fps: 10 },
  { maxSide: 240, fps: 8 },
];

interface GifProfile {
  readonly maxSide: number;
  readonly fps: number;
}

export interface GifInputKind {
  readonly demuxer: 'png_pipe' | 'apng' | 'jpeg_pipe' | 'webp_pipe' | 'gif' | 'mov' | 'matroska';
  readonly animated: boolean;
}

export interface GifSource {
  readonly url: string;
  readonly spoiler: boolean;
}

export interface GifSourceMessage {
  readonly attachments: ReadonlyArray<{
    readonly url: string;
    readonly name: string | null;
    readonly contentType: string | null;
    readonly size: number;
    readonly spoiler: boolean;
  }>;
  readonly embeds: ReadonlyArray<{
    readonly type: string | null;
    readonly imageUrl: string | null;
    readonly videoUrl: string | null;
    readonly thumbnailUrl: string | null;
  }>;
  readonly stickers: ReadonlyArray<{ readonly url: string; readonly format: StickerFormatType }>;
}

export type GifFailureReason =
  | 'download_failed'
  | 'input_too_large'
  | 'unsupported'
  | 'convert_failed'
  | 'output_too_large';

export type GifConvertResult =
  | { readonly ok: true; readonly gif: Buffer }
  | { readonly ok: false; readonly reason: GifFailureReason };

export type GifSlotResult =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly reason: 'busy' | 'cooldown' };

type RunFfmpegFn = (ffmpegPath: string, args: readonly string[]) => Promise<Buffer>;

export interface GifConvertServiceOptions {
  readonly ffmpegPath?: string;
  readonly fetchFn?: (url: string, init: RequestInit) => Promise<Response>;
  readonly runFfmpeg?: RunFfmpegFn;
  readonly nowFn?: () => number;
}

/** Only Discord's own media hosts are ever fetched, which rules out SSRF via embeds. */
export function isDiscordMediaUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'cdn.discordapp.com' || url.hostname.endsWith('.discordapp.net'))
    );
  } catch {
    return false;
  }
}

export function collectGifSources(message: GifSourceMessage): {
  sources: GifSource[];
  hasGif: boolean;
} {
  const sources: GifSource[] = [];
  let hasGif = false;

  for (const att of message.attachments) {
    const mime = att.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
    const pathname = extractLowerUrlPathname(att.name ?? att.url);
    if (mime === 'image/gif' || pathname.endsWith('.gif')) {
      hasGif = true;
    } else if (/^(?:image|video)\//.test(mime) || /\.(?:png|jpe?g|webp|mp4|mov|webm)$/.test(pathname)) {
      sources.push({ url: att.url, spoiler: att.spoiler });
    }
  }

  for (const sticker of message.stickers) {
    if (sticker.format === StickerFormatType.GIF) {
      hasGif = true;
    } else if (sticker.format !== StickerFormatType.Lottie) {
      sources.push({ url: sticker.url, spoiler: false });
    }
  }

  for (const embed of message.embeds) {
    if (embed.type === 'gifv') {
      hasGif = true;
      continue;
    }
    // Rich-card thumbnails are usually avatars or icons, not the content the user wants.
    const candidates = [
      embed.videoUrl,
      embed.imageUrl,
      embed.type === 'rich' ? null : embed.thumbnailUrl,
    ];
    const url = candidates.find((c): c is string => c !== null && isDiscordMediaUrl(c));
    if (!url) continue;
    if (extractLowerUrlPathname(url).endsWith('.gif')) {
      hasGif = true;
    } else {
      sources.push({ url, spoiler: false });
    }
  }

  return { sources: sources.slice(0, GIF_MAX_SOURCES), hasGif };
}

/**
 * The demuxer is chosen from magic bytes and forced on ffmpeg, so uploads disguised as media
 * (e.g. HLS playlists that reference local files) are never probed.
 */
export function detectGifInput(buf: Buffer): GifInputKind | null {
  switch (detectImageMimeFromBuffer(buf)) {
    case 'image/png':
      return buf.includes('acTL')
        ? { demuxer: 'apng', animated: true }
        : { demuxer: 'png_pipe', animated: false };
    case 'image/jpeg':
      return { demuxer: 'jpeg_pipe', animated: false };
    case 'image/webp':
      return { demuxer: 'webp_pipe', animated: false };
    case 'image/gif':
      return { demuxer: 'gif', animated: true };
    case null:
      break;
  }
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    return { demuxer: 'mov', animated: true };
  }
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x1a45dfa3) {
    return { demuxer: 'matroska', animated: true };
  }
  return null;
}

export function buildGifFfmpegArgs(
  inputPath: string,
  input: GifInputKind,
  profile: GifProfile,
): string[] {
  const side = profile.maxSide;
  const filters = [
    ...(input.animated ? [`fps=${profile.fps}`] : []),
    `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease:flags=lanczos`,
  ].join(',');
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-protocol_whitelist',
    'file',
    '-max_pixels',
    String(GIF_MAX_INPUT_PIXELS),
    '-f',
    input.demuxer,
    ...(input.animated ? ['-t', String(GIF_MAX_DURATION_SEC)] : []),
    '-i',
    inputPath,
    '-an',
    ...(input.animated ? [] : ['-frames:v', '1']),
    '-filter_complex',
    `[0:v:0]${filters},split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=dither=sierra2_4a:alpha_threshold=128`,
    '-loop',
    '0',
    '-f',
    'gif',
    'pipe:1',
  ];
}

const runFfmpegProcess: RunFfmpegFn = (ffmpegPath, args) =>
  new Promise((resolve, reject) => {
    execFile(
      ffmpegPath,
      [...args],
      {
        encoding: 'buffer',
        timeout: FFMPEG_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.toString('utf8').trim().slice(-500);
          reject(new Error(detail || `ffmpeg failed: code=${String(err.code)} signal=${String(err.signal)}`));
        } else {
          resolve(stdout);
        }
      },
    );
  });

/** Returns null as soon as the body exceeds the limit, without buffering the rest. */
async function readBodyLimited(res: Response, maxBytes: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export class GifConvertService {
  private readonly ffmpegPath: string;
  private readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  private readonly runFfmpeg: RunFfmpegFn;
  private readonly nowFn: () => number;
  private readonly lastUsedAt = new Map<string, number>();
  private activeJobs = 0;

  constructor(options: GifConvertServiceOptions = {}) {
    this.ffmpegPath = options.ffmpegPath?.trim() || 'ffmpeg';
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.runFfmpeg = options.runFfmpeg ?? runFfmpegProcess;
    this.nowFn = options.nowFn ?? Date.now;
  }

  acquire(userId: string): GifSlotResult {
    const now = this.nowFn();
    for (const [id, at] of this.lastUsedAt) {
      if (now - at >= USER_COOLDOWN_MS) this.lastUsedAt.delete(id);
    }
    if (this.lastUsedAt.has(userId)) return { ok: false, reason: 'cooldown' };
    if (this.activeJobs >= MAX_CONCURRENT_JOBS) return { ok: false, reason: 'busy' };

    this.lastUsedAt.set(userId, now);
    this.activeJobs += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.activeJobs -= 1;
      },
    };
  }

  async convert(source: GifSource): Promise<GifConvertResult> {
    if (!isDiscordMediaUrl(source.url)) return { ok: false, reason: 'download_failed' };

    let data: Buffer | null;
    try {
      const res = await this.fetchFn(source.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`[gif:download] status=${res.status}`);
        return { ok: false, reason: 'download_failed' };
      }
      data = await readBodyLimited(res, GIF_MAX_INPUT_BYTES);
    } catch (err) {
      console.warn(`[gif:download] ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'download_failed' };
    }
    if (!data) return { ok: false, reason: 'input_too_large' };

    const input = detectGifInput(data);
    if (!input) return { ok: false, reason: 'unsupported' };

    let dir: string | null = null;
    try {
      // MP4 files may keep their index at the end, so ffmpeg needs a seekable file.
      dir = await mkdtemp(path.join(tmpdir(), 'zhbot-gif-'));
      const inputPath = path.join(dir, 'input');
      await writeFile(inputPath, data);
      for (const profile of input.animated ? ANIMATED_PROFILES : STILL_PROFILES) {
        const gif = await this.runFfmpeg(
          this.ffmpegPath,
          buildGifFfmpegArgs(inputPath, input, profile),
        );
        if (gif.length === 0) return { ok: false, reason: 'convert_failed' };
        if (gif.length <= GIF_MAX_OUTPUT_BYTES) return { ok: true, gif };
      }
      return { ok: false, reason: 'output_too_large' };
    } catch (err) {
      console.warn(`[gif:ffmpeg] ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'convert_failed' };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
