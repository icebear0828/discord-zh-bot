import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple, type StdioNull, type StdioPipe } from 'node:child_process';
import { PassThrough, type Readable } from 'node:stream';

export const MIN_OPUS_BITRATE_KBPS = 32;
export const DEFAULT_OPUS_BITRATE_KBPS = 192;
export const MAX_STANDARD_OPUS_BITRATE_KBPS = 192;
export const MAX_HIRES_OPUS_BITRATE_KBPS = 256;
export const MAX_OPUS_BITRATE_KBPS = MAX_HIRES_OPUS_BITRATE_KBPS;
export const HIRES_AUDIO_QUALITY_ID = 30251;
export const DEFAULT_MUSIC_BUFFER_BYTES = 256 * 1024;
export const MUSIC_PLAYER_MAX_MISSED_FRAMES = 50;

export interface SourceAudioFidelity {
  readonly qualityId?: number;
  readonly bandwidthBps?: number;
}

export type SpawnFfmpegFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>,
) => ChildProcessByStdio<null, Readable, Readable>;

export interface SpawnAudioStreamOptions {
  readonly bufferHighWaterMarkBytes?: number;
  readonly spawnFn?: SpawnFfmpegFn;
}

export interface SpawnedAudioStream {
  stream: Readable;
  cleanup(): void;
  getLastErrorText(): string;
}

export function resolveTargetOpusBitrateKbps(
  channelBitrateBps?: number,
  source?: SourceAudioFidelity,
): number {
  const sourceCapKbps =
    source?.qualityId === HIRES_AUDIO_QUALITY_ID
      ? MAX_HIRES_OPUS_BITRATE_KBPS
      : MAX_STANDARD_OPUS_BITRATE_KBPS;

  const channelCapKbps =
    channelBitrateBps && Number.isFinite(channelBitrateBps) && channelBitrateBps > 0
      ? Math.round(channelBitrateBps / 1000)
      : DEFAULT_OPUS_BITRATE_KBPS;

  return Math.max(MIN_OPUS_BITRATE_KBPS, Math.min(sourceCapKbps, channelCapKbps));
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function buildFfmpegHeadersArg(headers: Readonly<Record<string, string>>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    const cleanKey = sanitizeHeaderValue(key).replace(/:/g, '');
    const cleanVal = sanitizeHeaderValue(value);
    if (cleanKey && cleanVal) {
      lines.push(`${cleanKey}: ${cleanVal}`);
    }
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}

export function buildFfmpegOggOpusArgs(
  url: string,
  headers: Readonly<Record<string, string>>,
  bitrateKbps = DEFAULT_OPUS_BITRATE_KBPS,
): string[] {
  const clampedBitrate = Math.max(
    MIN_OPUS_BITRATE_KBPS,
    Math.min(MAX_OPUS_BITRATE_KBPS, Math.round(bitrateKbps)),
  );

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-reconnect',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_on_network_error',
    '1',
    '-reconnect_on_http_error',
    '408,429,5xx',
    '-reconnect_delay_max',
    '5',
    '-rw_timeout',
    '15000000',
  ];

  const headersArg = buildFfmpegHeadersArg(headers);
  if (headersArg) {
    args.push('-headers', headersArg);
  }

  args.push(
    '-i',
    url,
    '-vn',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-c:a',
    'libopus',
    '-b:a',
    `${clampedBitrate}k`,
    '-vbr',
    'constrained',
    '-compression_level',
    '5',
    '-application',
    'audio',
    '-frame_duration',
    '20',
    '-page_duration',
    '40000',
    '-f',
    'ogg',
    'pipe:1',
  );

  return args;
}

export function spawnFfmpegOggOpusStream(
  url: string,
  headers: Readonly<Record<string, string>>,
  ffmpegPath = 'ffmpeg',
  bitrateKbps = DEFAULT_OPUS_BITRATE_KBPS,
  options: SpawnAudioStreamOptions = {},
): SpawnedAudioStream {
  const args = buildFfmpegOggOpusArgs(url, headers, bitrateKbps);
  const spawnFn: SpawnFfmpegFn = options.spawnFn ?? spawn;
  const highWaterMark = Math.max(
    16 * 1024,
    options.bufferHighWaterMarkBytes ?? DEFAULT_MUSIC_BUFFER_BYTES,
  );

  const proc = spawnFn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const bufferedStream = new PassThrough({ highWaterMark });
  let stderrTail = '';
  let cleanedUp = false;
  let finalized = false;
  let stdoutEnded = false;
  let procClosed = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let forceKillTimer: NodeJS.Timeout | null = null;

  proc.stderr.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-1024);
  });

  const finalizeIfReady = (): void => {
    if (finalized || cleanedUp) return;
    if (!procClosed) return;

    if (exitCode !== null && exitCode !== 0) {
      finalized = true;
      const detail = stderrTail.trim();
      console.warn(
        `[music:ffmpeg_exit] code=${exitCode} stderr=${detail || '(empty)'}`,
      );
      const err = new Error(
        detail ? `FFmpeg exited with code ${exitCode}: ${detail}` : `FFmpeg exited with code ${exitCode}`,
      );
      if (!bufferedStream.destroyed) {
        bufferedStream.destroy(err);
      }
      return;
    }

    if (exitSignal) {
      finalized = true;
      const detail = stderrTail.trim();
      console.warn(
        `[music:ffmpeg_exit] signal=${exitSignal} stderr=${detail || '(empty)'}`,
      );
      const err = new Error(
        detail
          ? `FFmpeg terminated by ${exitSignal}: ${detail}`
          : `FFmpeg terminated by ${exitSignal}`,
      );
      if (!bufferedStream.destroyed) {
        bufferedStream.destroy(err);
      }
      return;
    }

    if (!stdoutEnded) return;
    finalized = true;
    if (!bufferedStream.destroyed && !bufferedStream.writableEnded) {
      bufferedStream.end();
    }
  };

  proc.stdout.pipe(bufferedStream, { end: false });
  proc.stdout.on('end', () => {
    stdoutEnded = true;
    finalizeIfReady();
  });
  proc.stdout.on('error', (err) => {
    if (cleanedUp || finalized) return;
    finalized = true;
    if (!bufferedStream.destroyed) {
      bufferedStream.destroy(err);
    }
  });

  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    finalized = true;
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
    proc.stdout.unpipe(bufferedStream);
    if (!bufferedStream.destroyed) {
      bufferedStream.destroy();
    }
    if (!proc.stdout.destroyed) {
      proc.stdout.destroy();
    }
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore already-exited race
      }
      forceKillTimer = setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Ignore
          }
        }
      }, 2_000);
      forceKillTimer.unref();
    }
  };

  proc.on('error', (err) => {
    stderrTail = `${stderrTail}\n${err.message}`.slice(-1024);
    if (cleanedUp || finalized) return;
    finalized = true;
    if (!bufferedStream.destroyed) {
      bufferedStream.destroy(err);
    }
  });

  proc.on('close', (code, signal) => {
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
    procClosed = true;
    exitCode = code;
    exitSignal = signal;
    finalizeIfReady();
  });

  return {
    stream: bufferedStream,
    cleanup,
    getLastErrorText: () => stderrTail.trim(),
  };
}
