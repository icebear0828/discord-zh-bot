import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StickerFormatType } from 'discord.js';
import { detectImageMimeFromBuffer, extractLowerUrlPathname } from '../../utils/imageSniffer.js';

export const EMOJI_MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** Discord's hard limit for custom emoji uploads. */
export const EMOJI_MAX_OUTPUT_BYTES = 256 * 1024;
export const EMOJI_MAX_DURATION_SEC = 10;
const EMOJI_MAX_SOURCES = 10;
const EMOJI_MAX_INPUT_PIXELS = 50_000_000;
const MAX_CONCURRENT_JOBS = 2;
const USER_COOLDOWN_MS = 5_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 45_000;

const STILL_PROFILES: readonly EmojiProfile[] = [
  { maxSide: 128, fps: 1, colors: 256 },
  { maxSide: 64, fps: 1, colors: 256 },
];
/** Tried in order until the GIF fits; smoothness and color go before size (emojis render at <=48px). */
const ANIMATED_PROFILES: readonly EmojiProfile[] = [
  { maxSide: 128, fps: 15, colors: 256 },
  { maxSide: 128, fps: 10, colors: 128 },
  { maxSide: 96, fps: 10, colors: 64 },
  { maxSide: 64, fps: 10, colors: 64 },
  { maxSide: 64, fps: 6, colors: 32 },
  { maxSide: 48, fps: 5, colors: 16 },
];

interface EmojiProfile {
  readonly maxSide: number;
  readonly fps: number;
  readonly colors: number;
}

export interface EmojiInputKind {
  readonly demuxer: 'png_pipe' | 'apng' | 'jpeg_pipe' | 'webp_pipe' | 'gif' | 'mov' | 'matroska';
  readonly animated: boolean;
}

export interface EmojiSource {
  readonly url: string;
  readonly name: string | null;
}

export interface EmojiSourceMessage {
  readonly attachments: ReadonlyArray<{
    readonly url: string;
    readonly name: string | null;
    readonly contentType: string | null;
  }>;
  readonly embeds: ReadonlyArray<{
    readonly type: string | null;
    readonly imageUrl: string | null;
    readonly videoUrl: string | null;
    readonly thumbnailUrl: string | null;
  }>;
  readonly stickers: ReadonlyArray<{
    readonly url: string;
    readonly name: string;
    readonly format: StickerFormatType;
  }>;
}

export type EmojiFailureReason =
  | 'download_failed'
  | 'input_too_large'
  | 'unsupported'
  | 'convert_failed'
  | 'output_too_large';

export type EmojiConvertResult =
  | { readonly ok: true; readonly image: Buffer; readonly animated: boolean }
  | { readonly ok: false; readonly reason: EmojiFailureReason };

export type EmojiSlotResult =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly reason: 'busy' | 'cooldown' };

type RunFfmpegFn = (ffmpegPath: string, args: readonly string[]) => Promise<Buffer>;

export interface EmojiConvertServiceOptions {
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

export function collectEmojiSources(message: EmojiSourceMessage): EmojiSource[] {
  const sources: EmojiSource[] = [];

  for (const att of message.attachments) {
    const mime = att.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
    const pathname = extractLowerUrlPathname(att.name ?? att.url);
    if (/^(?:image|video)\//.test(mime) || /\.(?:png|jpe?g|webp|gif|mp4|mov|webm)$/.test(pathname)) {
      sources.push({ url: att.url, name: att.name });
    }
  }

  for (const sticker of message.stickers) {
    if (sticker.format !== StickerFormatType.Lottie) {
      sources.push({ url: sticker.url, name: sticker.name });
    }
  }

  for (const embed of message.embeds) {
    // Rich-card thumbnails are usually avatars or icons, not the content the user wants.
    const candidates = [
      embed.videoUrl,
      embed.imageUrl,
      embed.type === 'rich' ? null : embed.thumbnailUrl,
    ];
    const url = candidates.find((c): c is string => c !== null && isDiscordMediaUrl(c));
    if (url) sources.push({ url, name: null });
  }

  return sources.slice(0, EMOJI_MAX_SOURCES);
}

/** Discord only accepts 2-32 ASCII letters, digits and underscores. */
export function isValidEmojiName(name: string): boolean {
  return /^\w{2,32}$/.test(name);
}

export function suggestEmojiName(sourceName: string | null, fallbackId: string): string {
  const cleaned = (sourceName ?? '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\W+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return isValidEmojiName(cleaned) ? cleaned : `emoji_${fallbackId.slice(-6)}`;
}

/**
 * The demuxer is chosen from magic bytes and forced on ffmpeg, so uploads disguised as media
 * (e.g. HLS playlists that reference local files) are never probed.
 */
export function detectEmojiInput(buf: Buffer): EmojiInputKind | null {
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

export function buildEmojiFfmpegArgs(
  inputPath: string,
  input: EmojiInputKind,
  profile: EmojiProfile,
): string[] {
  const side = profile.maxSide;
  const scale = `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease:flags=lanczos`;
  const output = input.animated
    ? [
        '-filter_complex',
        `[0:v:0]fps=${profile.fps},${scale},split[a][b];[a]palettegen=max_colors=${profile.colors}:reserve_transparent=1[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:alpha_threshold=128`,
        '-loop',
        '0',
        '-f',
        'gif',
      ]
    : ['-map', '0:v:0', '-frames:v', '1', '-vf', `${scale},format=rgba`, '-c:v', 'png', '-f', 'image2pipe'];
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-protocol_whitelist',
    'file',
    '-max_pixels',
    String(EMOJI_MAX_INPUT_PIXELS),
    '-f',
    input.demuxer,
    ...(input.animated ? ['-t', String(EMOJI_MAX_DURATION_SEC)] : []),
    '-i',
    inputPath,
    '-an',
    ...output,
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

export class EmojiConvertService {
  private readonly ffmpegPath: string;
  private readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  private readonly runFfmpeg: RunFfmpegFn;
  private readonly nowFn: () => number;
  private readonly lastUsedAt = new Map<string, number>();
  private activeJobs = 0;

  constructor(options: EmojiConvertServiceOptions = {}) {
    this.ffmpegPath = options.ffmpegPath?.trim() || 'ffmpeg';
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.runFfmpeg = options.runFfmpeg ?? runFfmpegProcess;
    this.nowFn = options.nowFn ?? Date.now;
  }

  acquire(userId: string): EmojiSlotResult {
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

  async convert(source: EmojiSource): Promise<EmojiConvertResult> {
    if (!isDiscordMediaUrl(source.url)) return { ok: false, reason: 'download_failed' };

    let data: Buffer | null;
    try {
      const res = await this.fetchFn(source.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`[emoji:download] status=${res.status}`);
        return { ok: false, reason: 'download_failed' };
      }
      data = await readBodyLimited(res, EMOJI_MAX_INPUT_BYTES);
    } catch (err) {
      console.warn(`[emoji:download] ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'download_failed' };
    }
    if (!data) return { ok: false, reason: 'input_too_large' };

    const input = detectEmojiInput(data);
    if (!input) return { ok: false, reason: 'unsupported' };

    let dir: string | null = null;
    try {
      // MP4 files may keep their index at the end, so ffmpeg needs a seekable file.
      dir = await mkdtemp(path.join(tmpdir(), 'zhbot-emoji-'));
      const inputPath = path.join(dir, 'input');
      await writeFile(inputPath, data);
      for (const profile of input.animated ? ANIMATED_PROFILES : STILL_PROFILES) {
        const image = await this.runFfmpeg(
          this.ffmpegPath,
          buildEmojiFfmpegArgs(inputPath, input, profile),
        );
        if (image.length === 0) return { ok: false, reason: 'convert_failed' };
        if (image.length <= EMOJI_MAX_OUTPUT_BYTES) {
          return { ok: true, image, animated: input.animated };
        }
      }
      return { ok: false, reason: 'output_too_large' };
    } catch (err) {
      console.warn(`[emoji:ffmpeg] ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, reason: 'convert_failed' };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
