import { EventEmitter } from 'node:events';
import { execFileSync, type ChildProcessByStdio, type spawn as nodeSpawn } from 'node:child_process';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DailyTtsQuotaTracker,
  FishTtsClient,
} from '../../src/services/voice/fishTtsClient.js';
import { SherpaSttClient } from '../../src/services/voice/sherpaSttClient.js';
import type {
  FishTtsRuntimeConfig,
  SttRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';

const STT_CFG: SttRuntimeConfig = {
  baseUrl: 'http://127.0.0.1:18765',
  timeoutMs: 3000,
  language: 'auto',
  useItn: true,
  ignoredNonSpeechEvents: ['BGM', 'Applause'],
};

const TTS_CFG: FishTtsRuntimeConfig = {
  baseUrl: 'https://api.fish.audio',
  endpointPath: '/v1/tts',
  model: 'test-fish-model',
  referenceId: 'test-ref-id-123',
  format: 'mp3',
  latency: 'balanced',
  normalize: true,
  speed: 1.0,
  timeoutMs: 5000,
  maxRetries: 1,
  sentencePrefetchConcurrency: 2,
  opusBitrateKbps: 128,
  dailyCharSoftLimit: 20000,
  maxCharsPerTurn: 500,
};

function makeByteStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

interface FakeFfmpegHarness {
  spawnFn: typeof nodeSpawn;
  spawnedArgs: string[][];
  writtenOrder: string[];
  killCalls: Array<NodeJS.Signals | number | undefined>;
}

function createFakeFfmpegHarness(): FakeFfmpegHarness {
  const spawnedArgs: string[][] = [];
  const writtenOrder: string[] = [];
  const killCalls: Array<NodeJS.Signals | number | undefined> = [];

  const spawnFn = ((_cmd: string, args: readonly string[]) => {
    spawnedArgs.push([...args]);
    const proc = new EventEmitter() as ChildProcessByStdio<Writable, Readable, Readable>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();

    stdin.on('data', (chunk: Buffer) => {
      writtenOrder.push(chunk.toString('utf8'));
      stdout.write(Buffer.concat([Buffer.from('OGG:'), chunk]));
    });
    stdin.on('end', () => {
      stdout.end();
      Object.defineProperty(proc, 'exitCode', { value: 0, configurable: true });
      proc.emit('close', 0, null);
    });

    Object.defineProperty(proc, 'stdin', { value: stdin });
    Object.defineProperty(proc, 'stdout', { value: stdout });
    Object.defineProperty(proc, 'stderr', { value: stderr });
    Object.defineProperty(proc, 'exitCode', { value: null, configurable: true, writable: true });
    Object.defineProperty(proc, 'killed', { value: false, configurable: true, writable: true });

    proc.kill = ((signal?: NodeJS.Signals | number) => {
      killCalls.push(signal);
      Object.defineProperty(proc, 'killed', { value: true, configurable: true });
      Object.defineProperty(proc, 'exitCode', { value: 137, configurable: true });
      if (!stdout.destroyed) stdout.destroy();
      if (!stdin.destroyed) stdin.destroy();
      proc.emit('close', null, typeof signal === 'string' ? signal : 'SIGKILL');
      return true;
    }) as typeof proc.kill;

    return proc;
  }) as unknown as typeof nodeSpawn;

  return { spawnFn, spawnedArgs, writtenOrder, killCalls };
}

describe('SherpaSttClient', () => {
  it('checks /health and returns true when ok: true, false on error', async () => {
    const okFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('http://127.0.0.1:18765/health');
      return new Response(JSON.stringify({ ok: true, model: 'sense-voice-small-int8' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const client = new SherpaSttClient({ fetchFn: okFetch });
    expect(await client.checkHealth(STT_CFG)).toBe(true);

    const failFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const failingClient = new SherpaSttClient({ fetchFn: failFetch });
    expect(await failingClient.checkHealth(STT_CFG)).toBe(false);
  });

  it('posts raw 16kHz PCM to /transcribe and parses cleaned transcription JSON', async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toContain('http://127.0.0.1:18765/transcribe');
      expect(init?.method).toBe('POST');
      const headers = new Headers(init?.headers);
      expect(headers.get('content-type')).toBe('audio/pcm');
      return new Response(
        JSON.stringify({
          ok: true,
          text: '<|zh|>你好世界。',
          language: 'zh',
          emotion: 'NEUTRAL',
          event: 'Speech',
          durationSec: 1.5,
          inferenceMs: 38.4,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const client = new SherpaSttClient({ fetchFn });
    const pcm = Buffer.alloc(3200);
    const result = await client.transcribePcm16kMono(pcm, STT_CFG);

    expect(result).toEqual({
      ok: true,
      text: '你好世界。',
      language: 'zh',
      emotion: 'NEUTRAL',
      event: 'Speech',
      durationSec: 1.5,
      inferenceMs: 38.4,
    });
  });

  it('returns ok: false cleanly on empty PCM or non-200 response', async () => {
    const fetchFn = vi.fn(async () => new Response('Server error', { status: 500 })) as unknown as typeof fetch;
    const client = new SherpaSttClient({ fetchFn });

    const emptyRes = await client.transcribePcm16kMono(Buffer.alloc(0), STT_CFG);
    expect(emptyRes.ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();

    const errRes = await client.transcribePcm16kMono(Buffer.alloc(640), STT_CFG);
    expect(errRes.ok).toBe(false);
  });
});

describe('FishTtsClient', () => {
  it('sends exact Fish Audio protocol headers and JSON body (omitting prosody at speed=1.0, including it otherwise)', async () => {
    const capturedCalls: Array<{
      url: string;
      headers: Headers;
      body: Record<string, unknown>;
    }> = [];

    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedCalls.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(makeByteStream([new Uint8Array([0xff, 0xfb, 0x90, 0xc4])]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }) as unknown as typeof fetch;

    const client = new FishTtsClient('test-fish-api-key', { fetchFn });
    expect(client.isConfigured()).toBe(true);

    const stream1 = await client.synthesizeSentenceBytes('第一句测试。', TTS_CFG);
    const reader1 = stream1.getReader();
    const first = await reader1.read();
    expect(first.done).toBe(false);

    expect(capturedCalls[0]?.url).toBe('https://api.fish.audio/v1/tts');
    expect(capturedCalls[0]?.headers.get('authorization')).toBe('Bearer test-fish-api-key');
    expect(capturedCalls[0]?.headers.get('content-type')).toBe('application/json');
    expect(capturedCalls[0]?.headers.get('model')).toBe('test-fish-model');
    expect(capturedCalls[0]?.body).toEqual({
      text: '第一句测试。',
      reference_id: 'test-ref-id-123',
      format: 'mp3',
      latency: 'balanced',
      normalize: true,
    });

    await client.synthesizeSentenceBytes('加速测试。', { ...TTS_CFG, speed: 1.15 });
    expect(capturedCalls[1]?.body['prosody']).toEqual({ speed: 1.15 });
  });

  it('prefetches up to sentencePrefetchConcurrency in parallel and pipes into FFmpeg in strict 0, 1, 2 order', async () => {
    const resolvers = new Map<string, () => void>();
    const startedTexts: string[] = [];
    let activeFetches = 0;
    let peakActiveFetches = 0;

    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as { text: string };
      startedTexts.push(parsed.text);
      activeFetches++;
      peakActiveFetches = Math.max(peakActiveFetches, activeFetches);

      await new Promise<void>((resolve) => {
        resolvers.set(parsed.text, resolve);
      });

      activeFetches--;
      return new Response(makeByteStream([Buffer.from(`[AUDIO:${parsed.text}]`)]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }) as unknown as typeof fetch;

    const harness = createFakeFfmpegHarness();
    const client = new FishTtsClient('test-fish-api-key', {
      fetchFn,
      spawnFn: harness.spawnFn,
    });

    const handle = client.createTurnStream({ ...TTS_CFG, sentencePrefetchConcurrency: 2 });
    const outputChunks: Buffer[] = [];
    handle.opusStream.on('data', (chunk: Buffer) => outputChunks.push(chunk));

    handle.enqueueSentence('S0');
    handle.enqueueSentence('S1');
    handle.enqueueSentence('S2');
    handle.endInput();

    // Wait microtasks so scheduler launches first 2 concurrent fetches (NOT S2 yet!)
    await Promise.resolve();
    await Promise.resolve();
    expect(startedTexts).toEqual(['S0', 'S1']);
    expect(peakActiveFetches).toBe(2);

    // Resolve S1 BEFORE S0! S1 must buffer and NOT write to FFmpeg before S0.
    resolvers.get('S1')?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(harness.writtenOrder).toEqual([]);
    // Once S1 finishes fetching, S2 starts prefetching (concurrency=2)
    expect(startedTexts).toEqual(['S0', 'S1', 'S2']);

    // Resolve S2 before S0 too
    resolvers.get('S2')?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(harness.writtenOrder).toEqual([]);

    // Finally resolve S0 -> strict 0, 1, 2 write order into FFmpeg!
    resolvers.get('S0')?.();

    expect(await handle.firstAudioReady).toBe(true);
    const completion = await handle.completion;
    expect(completion).toEqual({ synthesizedChars: 6, sentenceCount: 3 });
    expect(harness.writtenOrder).toEqual(['[AUDIO:S0]', '[AUDIO:S1]', '[AUDIO:S2]']);

    // Verify exact FFmpeg args
    expect(harness.spawnedArgs[0]).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'mp3',
      '-i',
      'pipe:0',
      '-vn',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-c:a',
      'libopus',
      '-b:a',
      '128k',
      '-vbr',
      'on',
      '-application',
      'voip',
      '-frame_duration',
      '20',
      '-f',
      'ogg',
      'pipe:1',
    ]);
  });

  it('abort() cancels in-flight fetch requests, kills FFmpeg immediately, and resolves firstAudioReady(false)', async () => {
    const abortedSignals: boolean[] = [];

    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          abortedSignals.push(true);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal?.addEventListener(
          'abort',
          () => {
            abortedSignals.push(true);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    }) as unknown as typeof fetch;

    const harness = createFakeFfmpegHarness();
    const client = new FishTtsClient('test-fish-api-key', {
      fetchFn,
      spawnFn: harness.spawnFn,
    });

    const handle = client.createTurnStream(TTS_CFG);
    handle.enqueueSentence('正在说话时被打断了');
    await Promise.resolve();

    const t0 = Date.now();
    handle.abort();
    const firstReady = await handle.firstAudioReady;
    const completion = await handle.completion;
    const elapsedMs = Date.now() - t0;

    expect(firstReady).toBe(false);
    expect(abortedSignals).toEqual([true]);
    expect(harness.killCalls.length).toBeGreaterThanOrEqual(1);
    expect(completion).toEqual({ synthesizedChars: 0, sentenceCount: 0 });
    expect(elapsedMs).toBeLessThan(100);
  });

  it('resolves firstAudioReady(false) cleanly without spawning FFmpeg when turn has 0 sentences', async () => {
    const harness = createFakeFfmpegHarness();
    const client = new FishTtsClient('test-fish-api-key', {
      fetchFn: vi.fn() as unknown as typeof fetch,
      spawnFn: harness.spawnFn,
    });

    const handle = client.createTurnStream(TTS_CFG);
    handle.endInput();

    expect(await handle.firstAudioReady).toBe(false);
    expect(await handle.completion).toEqual({ synthesizedChars: 0, sentenceCount: 0 });
    expect(harness.spawnedArgs).toHaveLength(0);
  });

  it('retries retryable 5xx responses once and fails fast on non-retryable 402', async () => {
    let attempts = 0;
    const retryFetch = vi.fn(async () => {
      attempts++;
      if (attempts === 1) {
        return new Response('temporary overload', { status: 503 });
      }
      return new Response(makeByteStream([new Uint8Array([0xff, 0xfb])]), { status: 200 });
    }) as unknown as typeof fetch;

    const retryClient = new FishTtsClient('test-fish-api-key', { fetchFn: retryFetch });
    const stream = await retryClient.synthesizeSentenceBytes('重试成功测试', {
      ...TTS_CFG,
      maxRetries: 1,
    });
    expect(attempts).toBe(2);
    await stream.cancel();

    let paymentAttempts = 0;
    const paymentFetch = vi.fn(async () => {
      paymentAttempts++;
      return new Response('Insufficient credit', { status: 402 });
    }) as unknown as typeof fetch;

    const failClient = new FishTtsClient('test-fish-api-key', { fetchFn: paymentFetch });
    await expect(
      failClient.synthesizeSentenceBytes('额度错误测试', { ...TTS_CFG, maxRetries: 2 }),
    ).rejects.toThrow(/HTTP 402/);
    expect(paymentAttempts).toBe(1);
  });

  it('transcodes concatenated MP3 sentences through real ffmpeg into valid OggS Opus output', async () => {
    // Generate two tiny real MP3 buffers (0.2s sine waves) via local ffmpeg
    const mp3Clip1 = execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=0.2',
      '-ac',
      '1',
      '-ar',
      '44100',
      '-f',
      'mp3',
      'pipe:1',
    ]);
    const mp3Clip2 = execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:duration=0.2',
      '-ac',
      '1',
      '-ar',
      '44100',
      '-f',
      'mp3',
      'pipe:1',
    ]);

    let callIdx = 0;
    const fetchFn = vi.fn(async () => {
      const clip = callIdx++ === 0 ? mp3Clip1 : mp3Clip2;
      return new Response(makeByteStream([new Uint8Array(clip)]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }) as unknown as typeof fetch;

    const client = new FishTtsClient('test-fish-api-key', { fetchFn });
    const handle = client.createTurnStream(TTS_CFG);

    const oggChunks: Buffer[] = [];
    const outputDone = new Promise<void>((resolve, reject) => {
      handle.opusStream.on('data', (c: Buffer) => oggChunks.push(c));
      handle.opusStream.once('end', resolve);
      handle.opusStream.once('error', reject);
    });

    handle.enqueueSentence('第一句真实转码');
    handle.enqueueSentence('第二句真实转码');
    handle.endInput();

    expect(await handle.firstAudioReady).toBe(true);
    const [completion] = await Promise.all([handle.completion, outputDone]);
    expect(completion).toEqual({ synthesizedChars: 14, sentenceCount: 2 });

    const oggBuffer = Buffer.concat(oggChunks);
    expect(oggBuffer.length).toBeGreaterThan(200);
    expect(oggBuffer.subarray(0, 4).toString('ascii')).toBe('OggS');
  });
});

describe('DailyTtsQuotaTracker', () => {
  it('soft-caps at configured limit, flags newlyExceeded exactly once per day, and resets on next Asia/Shanghai date', () => {
    // 2026-05-01 23:59:00 Asia/Shanghai = 2026-05-01T15:59:00Z
    let nowMs = Date.parse('2026-05-01T15:59:00Z');
    const tracker = new DailyTtsQuotaTracker('Asia/Shanghai', () => nowMs);

    expect(tracker.getUsedChars('guild-1')).toBe(0);

    expect(tracker.tryConsume('guild-1', 60, 100)).toEqual({
      allowed: true,
      usedChars: 60,
      newlyExceeded: false,
    });
    expect(tracker.getUsedChars('guild-1')).toBe(60);

    // Crossing the soft limit returns allowed=false and newlyExceeded=true once
    expect(tracker.tryConsume('guild-1', 50, 100)).toEqual({
      allowed: false,
      usedChars: 60,
      newlyExceeded: true,
    });

    // Subsequent attempts on the same day keep newlyExceeded=false
    expect(tracker.tryConsume('guild-1', 10, 100)).toEqual({
      allowed: false,
      usedChars: 60,
      newlyExceeded: false,
    });

    // Other guild is isolated
    expect(tracker.tryConsume('guild-2', 40, 100)).toEqual({
      allowed: true,
      usedChars: 40,
      newlyExceeded: false,
    });

    // Advance 2 minutes -> 2026-05-02 00:01:00 Asia/Shanghai (next day!)
    nowMs = Date.parse('2026-05-01T16:01:00Z');
    expect(tracker.getUsedChars('guild-1')).toBe(0);
    expect(tracker.tryConsume('guild-1', 80, 100)).toEqual({
      allowed: true,
      usedChars: 80,
      newlyExceeded: false,
    });
  });
});
