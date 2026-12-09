import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MUSIC_BUFFER_BYTES,
  HIRES_AUDIO_QUALITY_ID,
  MAX_HIRES_OPUS_BITRATE_KBPS,
  MAX_STANDARD_OPUS_BITRATE_KBPS,
  MIN_OPUS_BITRATE_KBPS,
  buildFfmpegOggOpusArgs,
  resolveTargetOpusBitrateKbps,
  spawnFfmpegOggOpusStream,
  type SpawnFfmpegFn,
} from '../../src/services/music/musicStream.js';

interface FakeFfmpegProc extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  killed: boolean;
  killCalls: Array<NodeJS.Signals | number | undefined>;
  kill(signal?: NodeJS.Signals | number): boolean;
}

function createFakeFfmpegProc(): FakeFfmpegProc {
  const proc = new EventEmitter() as FakeFfmpegProc;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.exitCode = null;
  proc.killed = false;
  proc.killCalls = [];
  proc.kill = (signal?: NodeJS.Signals | number) => {
    proc.killCalls.push(signal);
    proc.killed = true;
    return true;
  };
  return proc;
}

describe('musicStream', () => {
  it('computes adaptive Opus bitrate capped by both source fidelity and voice channel bitrate', () => {
    // 384k voice channel: lossy 192K source caps at 192k, Hi-Res FLAC (30251) scales up to 256k
    expect(resolveTargetOpusBitrateKbps(384_000, { qualityId: 30280, bandwidthBps: 192_000 })).toBe(
      MAX_STANDARD_OPUS_BITRATE_KBPS,
    );
    expect(
      resolveTargetOpusBitrateKbps(384_000, {
        qualityId: HIRES_AUDIO_QUALITY_ID,
        bandwidthBps: 1_200_000,
      }),
    ).toBe(MAX_HIRES_OPUS_BITRATE_KBPS);

    // Never exceeds low-bitrate channels like 64k General or 96k/128k rooms
    expect(resolveTargetOpusBitrateKbps(64_000, { qualityId: 30280 })).toBe(64);
    expect(resolveTargetOpusBitrateKbps(64_000, { qualityId: HIRES_AUDIO_QUALITY_ID })).toBe(64);
    expect(resolveTargetOpusBitrateKbps(96_000, { qualityId: 30280 })).toBe(96);
    expect(resolveTargetOpusBitrateKbps(128_000, { qualityId: HIRES_AUDIO_QUALITY_ID })).toBe(128);

    // Unknown channel bitrate falls back to 192k safe default; extreme low clamps to floor
    expect(resolveTargetOpusBitrateKbps(undefined)).toBe(192);
    expect(resolveTargetOpusBitrateKbps(undefined, { qualityId: HIRES_AUDIO_QUALITY_ID })).toBe(
      192,
    );
    expect(resolveTargetOpusBitrateKbps(16_000)).toBe(MIN_OPUS_BITRATE_KBPS);
  });

  it('builds resilient CVBR libopus + low-latency Ogg page FFmpeg arguments', () => {
    const args = buildFfmpegOggOpusArgs(
      'https://cdn.example/audio.m4s',
      { Referer: 'https://www.bilibili.com/', 'User-Agent': 'TestAgent' },
      192,
    );

    expect(args).toContain('-reconnect_on_network_error');
    expect(args).toContain('-reconnect_on_http_error');
    expect(args[args.indexOf('-reconnect_on_http_error') + 1]).toBe('408,429,5xx');
    expect(args).toContain('-rw_timeout');
    expect(args[args.indexOf('-rw_timeout') + 1]).toBe('15000000');

    expect(args[args.indexOf('-b:a') + 1]).toBe('192k');
    expect(args[args.indexOf('-vbr') + 1]).toBe('constrained');
    expect(args[args.indexOf('-compression_level') + 1]).toBe('5');
    expect(args[args.indexOf('-frame_duration') + 1]).toBe('20');
    expect(args[args.indexOf('-page_duration') + 1]).toBe('40000');

    // Bitrate is clamped at global MAX_HIRES_OPUS_BITRATE_KBPS (256k), never 384k
    const clampedArgs = buildFfmpegOggOpusArgs('https://cdn.example/audio.m4s', {}, 384);
    expect(clampedArgs[clampedArgs.indexOf('-b:a') + 1]).toBe(`${MAX_HIRES_OPUS_BITRATE_KBPS}k`);
  });

  it('buffers FFmpeg stdout with 256KB PassThrough and ends cleanly on exit code 0', async () => {
    const fakeProc = createFakeFfmpegProc();
    const spawnFn: SpawnFfmpegFn = vi.fn(
      () => fakeProc as unknown as ChildProcessByStdio<null, Readable, Readable>,
    );

    const spawned = spawnFfmpegOggOpusStream(
      'https://cdn.example/audio.m4s',
      { Referer: 'https://www.bilibili.com/' },
      'ffmpeg',
      192,
      { spawnFn },
    );

    expect(spawned.stream.readableHighWaterMark).toBeGreaterThanOrEqual(DEFAULT_MUSIC_BUFFER_BYTES);

    const received: Buffer[] = [];
    const errors: Error[] = [];
    const ended = new Promise<void>((resolve) => {
      spawned.stream.on('data', (chunk: Buffer) => received.push(Buffer.from(chunk)));
      spawned.stream.on('error', (err) => errors.push(err));
      spawned.stream.on('end', () => resolve());
    });

    fakeProc.stdout.write(Buffer.from('OggS-part-1'));
    fakeProc.stdout.write(Buffer.from('OggS-part-2'));
    fakeProc.stdout.end();
    fakeProc.exitCode = 0;
    fakeProc.emit('close', 0, null);

    await ended;
    expect(errors).toHaveLength(0);
    expect(Buffer.concat(received).toString('utf8')).toBe('OggS-part-1OggS-part-2');
  });

  it('propagates non-zero FFmpeg exit codes with stderr detail as stream errors instead of silent EOF', async () => {
    const fakeProc = createFakeFfmpegProc();
    const spawnFn: SpawnFfmpegFn = vi.fn(
      () => fakeProc as unknown as ChildProcessByStdio<null, Readable, Readable>,
    );

    const spawned = spawnFfmpegOggOpusStream(
      'https://cdn.example/403.m4s',
      {},
      'ffmpeg',
      192,
      { spawnFn },
    );

    const errPromise = new Promise<Error>((resolve) => {
      spawned.stream.once('error', (err) => resolve(err));
    });

    // Simulate HTTP 403 where FFmpeg logs stderr, closes stdout (EOF), then exits with code 1
    fakeProc.stderr.write('Server returned 403 Forbidden (access denied)\n');
    fakeProc.stdout.end();
    await new Promise((r) => setTimeout(r, 5));
    fakeProc.exitCode = 1;
    fakeProc.emit('close', 1, null);

    const err = await errPromise;
    expect(err.message).toContain('FFmpeg exited with code 1');
    expect(err.message).toContain('403 Forbidden');
    expect(spawned.getLastErrorText()).toContain('403 Forbidden');
  });

  it('does not emit spurious errors when cleanup terminates FFmpeg intentionally', async () => {
    const fakeProc = createFakeFfmpegProc();
    const spawnFn: SpawnFfmpegFn = vi.fn(
      () => fakeProc as unknown as ChildProcessByStdio<null, Readable, Readable>,
    );

    const spawned = spawnFfmpegOggOpusStream(
      'https://cdn.example/audio.m4s',
      {},
      'ffmpeg',
      192,
      { spawnFn },
    );

    const errors: Error[] = [];
    spawned.stream.on('error', (err) => errors.push(err));

    spawned.cleanup();
    fakeProc.exitCode = 143;
    fakeProc.emit('close', 143, 'SIGTERM');

    await new Promise((r) => setTimeout(r, 10));
    expect(fakeProc.killCalls).toContain('SIGTERM');
    expect(errors).toHaveLength(0);
  });
});
