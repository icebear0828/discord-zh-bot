import type { Readable } from 'node:stream';
import {
  EndBehaviorType,
  type AudioReceiveStreamOptions,
} from '@discordjs/voice';
import OpusScript from 'opusscript';

const PCM_SAMPLE_RATE = 16_000;
const PCM_CHANNELS = 1;
const PCM_BYTES_PER_MS = (PCM_SAMPLE_RATE * PCM_CHANNELS * 2) / 1000; // 32 bytes/ms -> 640 bytes per 20ms frame
const DEFAULT_FRAME_MS = 20;

export interface OpusVadConfig {
  readonly silenceDurationMs: number;
  readonly minSpeechDurationMs: number;
  readonly maxUtteranceDurationMs: number;
  readonly rmsSilenceThreshold: number;
  readonly minActiveFrameRatio: number;
}

export interface OpusBargeInConfig {
  readonly enabled: boolean;
  readonly soloContinuousSpeechMs: number;
  readonly multiActiveSpeakerSpeechMs: number;
  readonly bargeInRmsThreshold: number;
  readonly maxGapMs: number;
}

export interface OpusReceiverRuntimeConfig {
  readonly vad: OpusVadConfig;
  readonly bargeIn: OpusBargeInConfig;
}

export interface UtteranceAudioEvent {
  readonly userId: string;
  readonly pcm16kMono: Buffer;
  readonly durationMs: number;
  readonly activeSpeechMs: number;
  readonly activeFrameRatio: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

export interface OpusReceiverCallbacks {
  /** Fired in real time as continuous speech progresses (every 20ms active frame) for 500ms/600ms barge-in. */
  onContinuousSpeechProgress(userId: string, continuousSpeechMs: number): void;
  /** Fired once silenceDurationMs or maxUtteranceDurationMs completes a valid utterance. */
  onUtterance(event: UtteranceAudioEvent): void;
}

export interface OpusDecoderLike {
  decode(buffer: Buffer): Buffer;
  delete(): void;
}

export interface VoiceReceiverLike {
  readonly speaking: {
    on(event: 'start', listener: (userId: string) => void): unknown;
    off(event: 'start', listener: (userId: string) => void): unknown;
    readonly users?: ReadonlyMap<string, number>;
  };
  subscribe(userId: string, options?: Partial<AudioReceiveStreamOptions>): Readable;
}

export interface OpusReceiverPipelineOptions {
  now?: () => number;
  createDecoder?: () => OpusDecoderLike;
}

interface BufferedPcmFrame {
  readonly pcm: Buffer;
  readonly durationMs: number;
}

interface UserStreamState {
  readonly userId: string;
  readonly stream: Readable;
  readonly decoder: OpusDecoderLike;
  decoderDeleted: boolean;
  cleanedUp: boolean;

  // Listeners stored so cleanup detaches cleanly
  onData: (chunk: unknown) => void;
  onError: (err: Error) => void;
  onClose: () => void;
  onEnd: () => void;

  // Utterance VAD buffers
  pcmChunks: Buffer[];
  trailingQuietFrames: BufferedPcmFrame[];
  totalDurationMs: number;
  activeSpeechMs: number;
  totalFrames: number;
  activeFrames: number;
  utteranceStartedAtMs: number;
  lastAudioAtMs: number;
  trailingSilenceMs: number;
  silenceTimer: NodeJS.Timeout | null;

  // Real-time barge-in continuous speech tracker
  bargeInContinuousMs: number;
  bargeInGapMs: number;
  bargeInLastActiveAtMs: number;
}

export function isDiscordSilenceFrame(packet: Buffer): boolean {
  return (
    packet.length === 3 &&
    packet[0] === 0xf8 &&
    packet[1] === 0xff &&
    packet[2] === 0xfe
  );
}

export function computePcm16LeRms(pcm: Buffer): number {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

function defaultCreateOpusDecoder(): OpusDecoderLike {
  return new OpusScript(PCM_SAMPLE_RATE, PCM_CHANNELS, OpusScript.Application.VOIP);
}

export class OpusReceiverPipeline {
  private readonly now: () => number;
  private readonly createDecoder: () => OpusDecoderLike;
  private readonly userStreams = new Map<string, UserStreamState>();
  private started = false;
  private disposed = false;

  private readonly handleSpeakingStart = (userId: string): void => {
    this.ensureUserSubscription(userId);
  };

  constructor(
    private readonly receiver: VoiceReceiverLike,
    private readonly botUserId: string,
    private readonly getConfig: () => OpusReceiverRuntimeConfig | null,
    private readonly callbacks: OpusReceiverCallbacks,
    options: OpusReceiverPipelineOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.createDecoder = options.createDecoder ?? defaultCreateOpusDecoder;
  }

  start(): void {
    if (this.disposed || this.started) {
      return;
    }
    this.started = true;
    this.receiver.speaking.on('start', this.handleSpeakingStart);

    // Subscribe to anyone already marked as speaking when pipeline attaches.
    if (this.receiver.speaking.users) {
      for (const userId of this.receiver.speaking.users.keys()) {
        this.ensureUserSubscription(userId);
      }
    }
  }

  /** Reset barge-in continuous speech counter for all users (called when a new TTS turn starts). */
  resetBargeInCounters(): void {
    for (const state of this.userStreams.values()) {
      state.bargeInContinuousMs = 0;
      state.bargeInGapMs = 0;
      state.bargeInLastActiveAtMs = 0;
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.started) {
      this.started = false;
      this.receiver.speaking.off('start', this.handleSpeakingStart);
    }

    for (const [userId, state] of [...this.userStreams.entries()]) {
      this.cleanupUserStream(userId, state, { destroyStream: true });
    }
    this.userStreams.clear();
  }

  private ensureUserSubscription(userId: string): void {
    if (this.disposed || !this.started) {
      return;
    }
    if (!userId || userId === this.botUserId) {
      return;
    }
    const existing = this.userStreams.get(userId);
    if (existing) {
      if (!existing.cleanedUp && !existing.stream.destroyed) {
        return;
      }
      this.cleanupUserStream(userId, existing, { destroyStream: false });
    }

    const stream = this.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.Manual },
    });
    const decoder = this.createDecoder();

    const state: UserStreamState = {
      userId,
      stream,
      decoder,
      decoderDeleted: false,
      cleanedUp: false,
      onData: () => undefined,
      onError: () => undefined,
      onClose: () => undefined,
      onEnd: () => undefined,
      pcmChunks: [],
      trailingQuietFrames: [],
      totalDurationMs: 0,
      activeSpeechMs: 0,
      totalFrames: 0,
      activeFrames: 0,
      utteranceStartedAtMs: 0,
      lastAudioAtMs: 0,
      trailingSilenceMs: 0,
      silenceTimer: null,
      bargeInContinuousMs: 0,
      bargeInGapMs: 0,
      bargeInLastActiveAtMs: 0,
    };

    state.onData = (chunk: unknown) => {
      this.handlePacket(state, chunk);
    };
    state.onError = (err: Error) => {
      // DAVE MLS transitions can destroy AudioReceiveStream with decryption errors.
      // Never propagate uncaught; clean up cleanly so next speaking.start re-subscribes.
      console.warn(`[voice:receiver_error] user=${userId} err=${err.message}`);
      this.cleanupUserStream(userId, state, { destroyStream: false });
    };
    state.onClose = () => {
      this.cleanupUserStream(userId, state, { destroyStream: false });
    };
    state.onEnd = () => {
      this.cleanupUserStream(userId, state, { destroyStream: false });
    };

    stream.on('error', state.onError);
    stream.on('data', state.onData);
    stream.on('close', state.onClose);
    stream.on('end', state.onEnd);

    this.userStreams.set(userId, state);
  }

  private handlePacket(state: UserStreamState, chunk: unknown): void {
    if (this.disposed || state.cleanedUp) {
      return;
    }

    let packet: Buffer;
    if (Buffer.isBuffer(chunk)) {
      packet = chunk;
    } else if (chunk instanceof Uint8Array) {
      packet = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    } else {
      return;
    }

    if (packet.length === 0) {
      return;
    }

    const cfg = this.getConfig();
    if (!cfg) {
      return;
    }

    const nowMs = this.now();

    if (isDiscordSilenceFrame(packet)) {
      this.handleSilenceFrame(state, cfg, DEFAULT_FRAME_MS);
      return;
    }

    if (packet.length > OpusScript.MAX_PACKET_SIZE) {
      return;
    }

    let pcm: Buffer;
    try {
      pcm = state.decoder.decode(packet);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[voice:opus_decode_error] user=${state.userId} err=${msg}`);
      return;
    }

    if (pcm.length === 0) {
      return;
    }

    const frameDurationMs = Math.max(1, Math.round(pcm.length / PCM_BYTES_PER_MS));
    const rms = computePcm16LeRms(pcm);

    // 1. Real-time barge-in continuous speech tracking
    this.updateBargeIn(state, cfg.bargeIn, rms, frameDurationMs, nowMs);

    // 2. Utterance VAD tracking
    const isVadActive = rms >= cfg.vad.rmsSilenceThreshold;

    if (isVadActive) {
      if (state.pcmChunks.length === 0) {
        state.utteranceStartedAtMs = nowMs;
      } else if (state.trailingQuietFrames.length > 0) {
        // Previous quiet frames turned out to be a brief mid-utterance pause; commit them.
        for (const quiet of state.trailingQuietFrames) {
          state.pcmChunks.push(quiet.pcm);
          state.totalDurationMs += quiet.durationMs;
          state.totalFrames += 1;
        }
        state.trailingQuietFrames.length = 0;
      }

      state.pcmChunks.push(pcm);
      state.totalDurationMs += frameDurationMs;
      state.activeSpeechMs += frameDurationMs;
      state.totalFrames += 1;
      state.activeFrames += 1;
      state.trailingSilenceMs = 0;
      state.lastAudioAtMs = nowMs;

      this.armSilenceTimer(state, cfg.vad.silenceDurationMs);

      if (state.totalDurationMs >= cfg.vad.maxUtteranceDurationMs) {
        this.flushUtterance(state);
      }
      return;
    }

    // Quiet decoded frame (rms < rmsSilenceThreshold)
    if (state.pcmChunks.length === 0) {
      return;
    }

    state.trailingQuietFrames.push({ pcm, durationMs: frameDurationMs });
    state.trailingSilenceMs += frameDurationMs;
    if (state.trailingSilenceMs >= cfg.vad.silenceDurationMs) {
      this.flushUtterance(state);
    }
  }

  private handleSilenceFrame(
    state: UserStreamState,
    cfg: OpusReceiverRuntimeConfig,
    frameDurationMs: number,
  ): void {
    if (state.bargeInContinuousMs > 0) {
      state.bargeInGapMs += frameDurationMs;
      if (state.bargeInGapMs > cfg.bargeIn.maxGapMs) {
        state.bargeInContinuousMs = 0;
        state.bargeInGapMs = 0;
        state.bargeInLastActiveAtMs = 0;
      }
    }

    if (state.pcmChunks.length === 0) {
      return;
    }

    state.trailingSilenceMs += frameDurationMs;
    if (state.trailingSilenceMs >= cfg.vad.silenceDurationMs) {
      this.flushUtterance(state);
    }
  }

  private updateBargeIn(
    state: UserStreamState,
    bargeInCfg: OpusBargeInConfig,
    rms: number,
    frameDurationMs: number,
    nowMs: number,
  ): void {
    const isBargeInActive = rms >= bargeInCfg.bargeInRmsThreshold;
    if (!isBargeInActive) {
      if (state.bargeInContinuousMs > 0) {
        state.bargeInGapMs += frameDurationMs;
        if (state.bargeInGapMs > bargeInCfg.maxGapMs) {
          state.bargeInContinuousMs = 0;
          state.bargeInGapMs = 0;
          state.bargeInLastActiveAtMs = 0;
        }
      }
      return;
    }

    if (state.bargeInContinuousMs > 0) {
      const wallGapExceeded =
        state.bargeInLastActiveAtMs > 0 &&
        nowMs - state.bargeInLastActiveAtMs > bargeInCfg.maxGapMs;
      if (state.bargeInGapMs > bargeInCfg.maxGapMs || wallGapExceeded) {
        state.bargeInContinuousMs = 0;
      }
    }

    state.bargeInGapMs = 0;
    state.bargeInLastActiveAtMs = nowMs;
    state.bargeInContinuousMs += frameDurationMs;

    if (bargeInCfg.enabled) {
      try {
        this.callbacks.onContinuousSpeechProgress(state.userId, state.bargeInContinuousMs);
      } catch (err) {
        console.error(`[voice:barge_in_cb_error] user=${state.userId}`, err);
      }
    }
  }

  private armSilenceTimer(state: UserStreamState, silenceDurationMs: number): void {
    this.clearSilenceTimer(state);
    const delayMs = Math.max(1, silenceDurationMs);
    state.silenceTimer = setTimeout(() => {
      state.silenceTimer = null;
      if (!this.disposed && !state.cleanedUp) {
        this.flushUtterance(state);
      }
    }, delayMs);
    state.silenceTimer.unref();
  }

  private clearSilenceTimer(state: UserStreamState): void {
    if (state.silenceTimer) {
      clearTimeout(state.silenceTimer);
      state.silenceTimer = null;
    }
  }

  private flushUtterance(state: UserStreamState): void {
    this.clearSilenceTimer(state);
    if (state.pcmChunks.length === 0) {
      state.trailingQuietFrames.length = 0;
      state.trailingSilenceMs = 0;
      return;
    }

    const chunks = state.pcmChunks;
    const durationMs = state.totalDurationMs;
    const activeSpeechMs = state.activeSpeechMs;
    const activeFrameRatio = state.totalFrames > 0 ? state.activeFrames / state.totalFrames : 0;
    const startedAtMs = state.utteranceStartedAtMs;
    const endedAtMs = state.lastAudioAtMs || this.now();

    state.pcmChunks = [];
    state.trailingQuietFrames = [];
    state.totalDurationMs = 0;
    state.activeSpeechMs = 0;
    state.totalFrames = 0;
    state.activeFrames = 0;
    state.utteranceStartedAtMs = 0;
    state.trailingSilenceMs = 0;

    const cfg = this.getConfig();
    if (cfg) {
      if (
        durationMs < cfg.vad.minSpeechDurationMs ||
        activeSpeechMs < cfg.vad.minSpeechDurationMs ||
        activeFrameRatio < cfg.vad.minActiveFrameRatio
      ) {
        return;
      }
    }

    const pcm16kMono = Buffer.concat(chunks);
    try {
      this.callbacks.onUtterance({
        userId: state.userId,
        pcm16kMono,
        durationMs,
        activeSpeechMs,
        activeFrameRatio,
        startedAtMs,
        endedAtMs,
      });
    } catch (err) {
      console.error(`[voice:utterance_cb_error] user=${state.userId}`, err);
    }
  }

  private cleanupUserStream(
    userId: string,
    state: UserStreamState,
    options: { destroyStream: boolean },
  ): void {
    if (state.cleanedUp) {
      return;
    }
    state.cleanedUp = true;

    if (this.userStreams.get(userId) === state) {
      this.userStreams.delete(userId);
    }

    this.clearSilenceTimer(state);
    state.pcmChunks.length = 0;
    state.trailingQuietFrames.length = 0;

    state.stream.off('data', state.onData);
    state.stream.off('close', state.onClose);
    state.stream.off('end', state.onEnd);

    if (options.destroyStream && !state.stream.destroyed) {
      try {
        state.stream.destroy();
      } catch {
        // Ignore stream destroy error
      }
    }

    this.deleteDecoder(state);
  }

  private deleteDecoder(state: UserStreamState): void {
    if (state.decoderDeleted) {
      return;
    }
    state.decoderDeleted = true;
    try {
      state.decoder.delete();
    } catch {
      // Ignore WASM teardown error
    }
  }
}
