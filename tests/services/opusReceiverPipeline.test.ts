import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import OpusScript from 'opusscript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OpusReceiverPipeline,
  computePcm16LeRms,
  isDiscordSilenceFrame,
  type OpusBargeInConfig,
  type OpusDecoderLike,
  type OpusReceiverRuntimeConfig,
  type OpusVadConfig,
  type UtteranceAudioEvent,
  type VoiceReceiverLike,
} from '../../src/services/voice/opusReceiverPipeline.js';

const DISCORD_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

function createDefaultConfig(overrides?: {
  vad?: Partial<OpusVadConfig>;
  bargeIn?: Partial<OpusBargeInConfig>;
}): OpusReceiverRuntimeConfig {
  return {
    vad: {
      silenceDurationMs: 550,
      minSpeechDurationMs: 280,
      maxUtteranceDurationMs: 25_000,
      rmsSilenceThreshold: 180,
      minActiveFrameRatio: 0.2,
      ...overrides?.vad,
    },
    bargeIn: {
      enabled: true,
      soloContinuousSpeechMs: 500,
      multiActiveSpeakerSpeechMs: 600,
      bargeInRmsThreshold: 350,
      maxGapMs: 160,
      ...overrides?.bargeIn,
    },
  };
}

/**
 * Encodes 20ms frames of 48kHz stereo PCM using real opusscript (matching Discord RTP Opus).
 */
function encodeReal48kStereoOpusFrames(
  frameCount: number,
  amplitude: number,
  frequencyHz = 440,
): Buffer[] {
  const encoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  try {
    const frames: Buffer[] = [];
    const samplesPerFrame = 960; // 20ms @ 48kHz
    for (let f = 0; f < frameCount; f++) {
      const pcm = Buffer.alloc(samplesPerFrame * 2 * 2);
      if (amplitude > 0) {
        for (let i = 0; i < samplesPerFrame; i++) {
          const sampleIdx = f * samplesPerFrame + i;
          const val = Math.round(
            amplitude * Math.sin((2 * Math.PI * frequencyHz * sampleIdx) / 48000),
          );
          pcm.writeInt16LE(val, i * 4);
          pcm.writeInt16LE(val, i * 4 + 2);
        }
      }
      frames.push(encoder.encode(pcm, samplesPerFrame));
    }
    return frames;
  } finally {
    encoder.delete();
  }
}

interface FakeVoiceReceiver {
  receiver: VoiceReceiverLike;
  speaking: EventEmitter;
  streamsByUser: Map<string, PassThrough[]>;
  emitSpeakingStart(userId: string): PassThrough;
}

function createFakeVoiceReceiver(): FakeVoiceReceiver {
  const speaking = new EventEmitter();
  const activeStreams = new Map<string, PassThrough>();
  const streamsByUser = new Map<string, PassThrough[]>();

  const receiver: VoiceReceiverLike = {
    speaking,
    subscribe(userId: string) {
      const existing = activeStreams.get(userId);
      if (existing && !existing.destroyed) {
        return existing;
      }
      const stream = new PassThrough({ objectMode: true });
      stream.once('close', () => {
        if (activeStreams.get(userId) === stream) {
          activeStreams.delete(userId);
        }
      });
      activeStreams.set(userId, stream);
      const list = streamsByUser.get(userId) ?? [];
      list.push(stream);
      streamsByUser.set(userId, list);
      return stream;
    },
  };

  return {
    receiver,
    speaking,
    streamsByUser,
    emitSpeakingStart(userId: string): PassThrough {
      speaking.emit('start', userId);
      const list = streamsByUser.get(userId);
      const latest = list?.at(-1);
      if (!latest) {
        throw new Error(`No stream subscribed for user ${userId}`);
      }
      return latest;
    },
  };
}

function createTrackedRealDecoderFactory(): {
  createDecoder: () => OpusDecoderLike;
  stats: { created: number; deleted: number };
} {
  const stats = { created: 0, deleted: 0 };
  return {
    stats,
    createDecoder() {
      stats.created += 1;
      const real = new OpusScript(16000, 1, OpusScript.Application.VOIP);
      return {
        decode(buffer: Buffer): Buffer {
          return real.decode(buffer);
        },
        delete(): void {
          stats.deleted += 1;
          real.delete();
        },
      };
    },
  };
}

describe('OpusReceiverPipeline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('decodes real 48kHz stereo opusscript frames to 640-byte 16kHz mono PCM and ignores botUserId', () => {
    vi.useFakeTimers();
    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const utterances: UtteranceAudioEvent[] = [];
    const cfg = createDefaultConfig();

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: vi.fn(),
        onUtterance: (ev) => utterances.push(ev),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    // Bot's own speaking events must be ignored completely
    fake.speaking.emit('start', 'bot-self');
    expect(fake.streamsByUser.has('bot-self')).toBe(false);

    // 20 frames * 20ms = 400ms of real 440Hz audio
    const speechFrames = encodeReal48kStereoOpusFrames(20, 10_000, 440);
    const stream = fake.emitSpeakingStart('u1');
    for (const frame of speechFrames) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }

    expect(utterances).toHaveLength(0);
    // Advance past silenceDurationMs (550ms)
    vi.advanceTimersByTime(560);

    expect(utterances).toHaveLength(1);
    const ev = utterances[0]!;
    expect(ev.userId).toBe('u1');
    expect(ev.pcm16kMono.length).toBe(20 * 640);
    expect(ev.durationMs).toBe(400);
    expect(ev.activeSpeechMs).toBe(400);
    expect(ev.activeFrameRatio).toBe(1);
    expect(computePcm16LeRms(ev.pcm16kMono)).toBeGreaterThan(5_000);

    pipeline.dispose();
    expect(stats.created).toBe(1);
    expect(stats.deleted).toBe(1);
  });

  it('ignores 3-byte Discord silence frames (0xf8 0xff 0xfe) and filters short/low-activity noise', () => {
    vi.useFakeTimers();
    expect(isDiscordSilenceFrame(DISCORD_SILENCE_FRAME)).toBe(true);
    expect(isDiscordSilenceFrame(Buffer.from([0xf8, 0xff]))).toBe(false);

    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const utterances: UtteranceAudioEvent[] = [];
    const bargeInCalls: Array<{ userId: string; ms: number }> = [];
    const cfg = createDefaultConfig({
      vad: { minSpeechDurationMs: 280, silenceDurationMs: 550, minActiveFrameRatio: 0.2 },
    });

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: (userId, ms) => bargeInCalls.push({ userId, ms }),
        onUtterance: (ev) => utterances.push(ev),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    const stream = fake.emitSpeakingStart('u1');

    // Pure Discord silence frames produce zero speech and zero barge-in progress
    for (let i = 0; i < 40; i++) {
      stream.write(DISCORD_SILENCE_FRAME);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(600);
    expect(utterances).toHaveLength(0);
    expect(bargeInCalls).toHaveLength(0);

    // Too-short burst (10 frames = 200ms < 280ms minSpeechDurationMs) -> dropped
    const shortBurst = encodeReal48kStereoOpusFrames(10, 8_000);
    for (const frame of shortBurst) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(600);
    expect(utterances).toHaveLength(0);

    // Valid speech (16 frames = 320ms) followed by 5 Discord silence frames
    const validSpeech = encodeReal48kStereoOpusFrames(16, 8_000);
    for (const frame of validSpeech) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    for (let i = 0; i < 5; i++) {
      stream.write(DISCORD_SILENCE_FRAME);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(500);

    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.pcm16kMono.length).toBe(16 * 640);
    expect(utterances[0]?.activeSpeechMs).toBe(320);

    pipeline.dispose();
    expect(stats.deleted).toBe(stats.created);
  });

  it('tracks real-time continuous speech for 500ms/600ms barge-in and resets after >maxGapMs silence', () => {
    vi.useFakeTimers();
    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const progressLog: Array<{ userId: string; ms: number }> = [];
    const cfg = createDefaultConfig({
      bargeIn: {
        enabled: true,
        soloContinuousSpeechMs: 500,
        multiActiveSpeakerSpeechMs: 600,
        bargeInRmsThreshold: 350,
        maxGapMs: 160,
      },
    });

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: (userId, ms) => progressLog.push({ userId, ms }),
        onUtterance: vi.fn(),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    const stream = fake.emitSpeakingStart('u1');

    // 30 loud frames = 600ms continuous speech -> crosses both 500ms and 600ms
    const loud30 = encodeReal48kStereoOpusFrames(30, 10_000);
    for (const frame of loud30) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    const msValues = progressLog.map((p) => p.ms);
    expect(msValues).toContain(500);
    expect(msValues.at(-1)).toBe(600);

    // Silence gap > maxGapMs (180ms via wall-clock gap) must reset counter
    progressLog.length = 0;
    vi.advanceTimersByTime(200);

    const loud10 = encodeReal48kStereoOpusFrames(10, 10_000);
    for (const frame of loud10) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    expect(progressLog[0]?.ms).toBe(20);
    expect(progressLog.at(-1)?.ms).toBe(200);

    // Silence gap > maxGapMs via 9 Discord silence frames (180ms) must also reset counter
    progressLog.length = 0;
    for (let i = 0; i < 9; i++) {
      stream.write(DISCORD_SILENCE_FRAME);
      vi.advanceTimersByTime(20);
    }
    const loud5 = encodeReal48kStereoOpusFrames(5, 10_000);
    for (const frame of loud5) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    expect(progressLog[0]?.ms).toBe(20);
    expect(progressLog.at(-1)?.ms).toBe(100);

    // Explicit resetBargeInCounters() resets immediately
    progressLog.length = 0;
    pipeline.resetBargeInCounters();
    const loud3 = encodeReal48kStereoOpusFrames(3, 10_000);
    for (const frame of loud3) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }
    expect(progressLog.map((p) => p.ms)).toEqual([20, 40, 60]);

    pipeline.dispose();
    expect(stats.deleted).toBe(stats.created);
  });

  it('recovers cleanly from DAVE E2EE stream.destroy(err), frees old WASM decoder, and re-subscribes on next speaking start', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const utterances: UtteranceAudioEvent[] = [];
    const cfg = createDefaultConfig();

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: vi.fn(),
        onUtterance: (ev) => utterances.push(ev),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    // First speaking session hits simulated DAVE MLS decryption error
    const stream1 = fake.emitSpeakingStart('u1');
    const preErrorFrames = encodeReal48kStereoOpusFrames(5, 9_000);
    for (const frame of preErrorFrames) {
      stream1.write(frame);
      vi.advanceTimersByTime(20);
    }

    expect(stats.created).toBe(1);
    expect(stats.deleted).toBe(0);

    // Simulate @discordjs/voice VoiceReceiver.onUdpMessage catch -> stream.destroy(err)
    expect(() => stream1.destroy(new Error('DAVE MLS decrypt failed'))).not.toThrow();
    // Node streams emit 'error' and 'close' on nextTick after destroy(err)
    await new Promise<void>((resolve) => process.nextTick(resolve));

    expect(stats.deleted).toBe(1);
    expect(warnSpy).toHaveBeenCalled();

    // Next speaking start automatically re-subscribes with a fresh OpusScript decoder
    const stream2 = fake.emitSpeakingStart('u1');
    expect(stream2).not.toBe(stream1);
    expect(stats.created).toBe(2);

    const postRecoveryFrames = encodeReal48kStereoOpusFrames(18, 9_000);
    for (const frame of postRecoveryFrames) {
      stream2.write(frame);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(600);

    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.userId).toBe('u1');
    expect(utterances[0]?.pcm16kMono.length).toBe(18 * 640);
    expect(utterances[0]?.activeSpeechMs).toBe(360);

    pipeline.dispose();
    expect(stats.created).toBe(2);
    expect(stats.deleted).toBe(2);
    warnSpy.mockRestore();
  });

  it('drops low activeFrameRatio intermittent noise and survives corrupt/oversized Opus packets', () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const utterances: UtteranceAudioEvent[] = [];
    const cfg = createDefaultConfig({
      vad: {
        minSpeechDurationMs: 280,
        minActiveFrameRatio: 0.5,
        silenceDurationMs: 550,
      },
    });

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: vi.fn(),
        onUtterance: (ev) => utterances.push(ev),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    const stream = fake.emitSpeakingStart('u1');

    // Corrupt oversized packet and malformed packet must not crash pipeline
    stream.write(Buffer.alloc(OpusScript.MAX_PACKET_SIZE + 100, 0xaa));
    stream.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));

    // Intermittent clicks: 2 loud + 20 quiet + 2 loud => 4 active / 24 total = 0.167 < 0.50 -> dropped
    const loud2 = encodeReal48kStereoOpusFrames(2, 9_000);
    const quiet20 = encodeReal48kStereoOpusFrames(20, 0);
    for (const f of loud2) {
      stream.write(f);
      vi.advanceTimersByTime(20);
    }
    for (const f of quiet20) {
      stream.write(f);
      vi.advanceTimersByTime(20);
    }
    for (const f of loud2) {
      stream.write(f);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(600);
    expect(utterances).toHaveLength(0);

    // Subsequent valid speech still decodes normally
    const valid16 = encodeReal48kStereoOpusFrames(16, 9_000);
    for (const f of valid16) {
      stream.write(f);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(600);
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.activeSpeechMs).toBe(320);

    pipeline.dispose();
    expect(stats.deleted).toBe(stats.created);
    warnSpy.mockRestore();
  });

  it('forces flush at maxUtteranceDurationMs without waiting for silence', () => {
    vi.useFakeTimers();
    const fake = createFakeVoiceReceiver();
    const { createDecoder, stats } = createTrackedRealDecoderFactory();
    const utterances: UtteranceAudioEvent[] = [];
    const cfg = createDefaultConfig({
      vad: {
        minSpeechDurationMs: 200,
        maxUtteranceDurationMs: 400,
        silenceDurationMs: 550,
      },
    });

    const pipeline = new OpusReceiverPipeline(
      fake.receiver,
      'bot-self',
      () => cfg,
      {
        onContinuousSpeechProgress: vi.fn(),
        onUtterance: (ev) => utterances.push(ev),
      },
      { now: () => Date.now(), createDecoder },
    );
    pipeline.start();

    const stream = fake.emitSpeakingStart('u1');
    const frames = encodeReal48kStereoOpusFrames(22, 9_000); // 440ms continuous
    for (const frame of frames) {
      stream.write(frame);
      vi.advanceTimersByTime(20);
    }

    // Should have flushed right at 400ms (20 frames) without waiting 550ms silence!
    expect(utterances).toHaveLength(1);
    expect(utterances[0]?.durationMs).toBe(400);
    expect(utterances[0]?.pcm16kMono.length).toBe(20 * 640);

    pipeline.dispose();
    expect(stats.deleted).toBe(stats.created);
  });
});
