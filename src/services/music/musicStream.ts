import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

export const MIN_OPUS_BITRATE_KBPS = 128;
export const DEFAULT_OPUS_BITRATE_KBPS = 256;
export const MAX_OPUS_BITRATE_KBPS = 384;

export interface SpawnedAudioStream {
  stream: Readable;
  cleanup(): void;
  getLastErrorText(): string;
}

export function resolveTargetOpusBitrateKbps(channelBitrateBps?: number): number {
  if (!channelBitrateBps || !Number.isFinite(channelBitrateBps) || channelBitrateBps <= 0) {
    return DEFAULT_OPUS_BITRATE_KBPS;
  }
  const kbps = Math.round(channelBitrateBps / 1000);
  return Math.max(MIN_OPUS_BITRATE_KBPS, Math.min(MAX_OPUS_BITRATE_KBPS, kbps));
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

export function spawnFfmpegOggOpusStream(
  url: string,
  headers: Readonly<Record<string, string>>,
  ffmpegPath = 'ffmpeg',
  bitrateKbps = DEFAULT_OPUS_BITRATE_KBPS,
): SpawnedAudioStream {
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
    '-reconnect_delay_max',
    '5',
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
    'on',
    '-compression_level',
    '10',
    '-application',
    'audio',
    '-frame_duration',
    '20',
    '-f',
    'ogg',
    'pipe:1',
  );

  const proc: ChildProcessByStdio<null, Readable, Readable> = spawn(ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrTail = '';
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-1024);
  });

  let cleanedUp = false;
  let forceKillTimer: NodeJS.Timeout | null = null;

  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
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
    if (!proc.stdout.destroyed) {
      proc.stdout.destroy(err);
    }
  });

  proc.on('close', () => {
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
  });

  return {
    stream: proc.stdout,
    cleanup,
    getLastErrorText: () => stderrTail.trim(),
  };
}
