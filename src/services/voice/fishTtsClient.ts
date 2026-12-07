import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { formatDateKeyInTz, sleep } from '../../utils/common.js';
import type { FishTtsRuntimeConfig } from './voiceConfigStore.js';

interface GuildDailyQuotaState {
  dateKey: string;
  usedChars: number;
  exceededNotified: boolean;
  exceededAtLimit: number;
}

export class DailyTtsQuotaTracker {
  private readonly states = new Map<string, GuildDailyQuotaState>();
  private readonly timezone: string;
  private readonly nowFn: () => number;

  constructor(timezone = 'Asia/Shanghai', nowFn: () => number = () => Date.now()) {
    this.timezone = timezone;
    this.nowFn = nowFn;
  }

  private getOrResetState(guildId: string): GuildDailyQuotaState {
    const today = formatDateKeyInTz(this.nowFn(), this.timezone);
    const existing = this.states.get(guildId);
    if (!existing || existing.dateKey !== today) {
      const fresh: GuildDailyQuotaState = {
        dateKey: today,
        usedChars: 0,
        exceededNotified: false,
        exceededAtLimit: 0,
      };
      this.states.set(guildId, fresh);
      return fresh;
    }
    return existing;
  }

  getUsedChars(guildId: string): number {
    return this.getOrResetState(guildId).usedChars;
  }

  /**
   * Returns allowed=true if under soft limit, plus newlyExceeded=true once per day when crossing limit.
   */
  tryConsume(
    guildId: string,
    charCount: number,
    softLimit: number,
  ): { allowed: boolean; usedChars: number; newlyExceeded: boolean } {
    const state = this.getOrResetState(guildId);
    const delta = Math.max(0, Math.trunc(charCount));

    if (softLimit <= 0) {
      state.usedChars += delta;
      return { allowed: true, usedChars: state.usedChars, newlyExceeded: false };
    }

    // If an admin hot-reloaded softLimit higher than when the cap tripped, re-open quota.
    if (state.exceededNotified && softLimit > state.exceededAtLimit) {
      state.exceededNotified = false;
      state.exceededAtLimit = 0;
    }

    if (state.exceededNotified || state.usedChars + delta > softLimit) {
      const newlyExceeded = !state.exceededNotified;
      state.exceededNotified = true;
      state.exceededAtLimit = softLimit;
      return {
        allowed: false,
        usedChars: state.usedChars,
        newlyExceeded,
      };
    }

    state.usedChars += delta;
    return {
      allowed: true,
      usedChars: state.usedChars,
      newlyExceeded: false,
    };
  }
}

export interface TtsTurnStreamHandle {
  /** OggOpus Readable stream ready for createAudioResource(stream, { inputType: StreamType.OggOpus }) */
  readonly opusStream: Readable;
  /** Resolves true once the first audio chunk has been written into FFmpeg (so ttsPlayer only ducks music when real audio arrives!). */
  readonly firstAudioReady: Promise<boolean>;
  /** Enqueue next spoken sentence (strictly ordered playback, prefetches up to sentencePrefetchConcurrency in parallel). */
  enqueueSentence(sentence: string): void;
  /** Signal no more sentences will be added for this turn. */
  endInput(): void;
  /** Immediately abort all in-flight Fish HTTP requests + kill FFmpeg process (<10ms). */
  abort(): void;
  readonly completion: Promise<{ synthesizedChars: number; sentenceCount: number }>;
}

export interface FishTtsClientDeps {
  readonly fetchFn?: typeof fetch;
  readonly ffmpegPath?: string;
  readonly spawnFn?: typeof spawn;
  readonly logger?: { warn: (message: string) => void };
}

interface SentenceSlot {
  readonly index: number;
  readonly text: string;
  state: 'queued' | 'fetching' | 'done';
  readonly bufferedChunks: Uint8Array[];
  streamEnded: boolean;
  streamError: Error | null;
  notify: (() => void) | null;
  readonly abortController: AbortController;
}

class FishTtsHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, detail: string) {
    super(`Fish Audio TTS HTTP ${status}${detail ? `: ${detail}` : ''}`);
    this.name = 'FishTtsHttpError';
    this.status = status;
    this.retryable = status === 429 || status >= 500;
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

async function writeChunkWithBackpressure(
  stream: Writable,
  chunk: Uint8Array,
  isAborted: () => boolean,
): Promise<boolean> {
  if (isAborted() || stream.destroyed || stream.writableEnded) {
    return false;
  }
  let ok = false;
  try {
    ok = stream.write(chunk);
  } catch {
    return false;
  }
  if (ok) return true;

  return new Promise<boolean>((resolve) => {
    const onDrain = (): void => {
      cleanup();
      resolve(!isAborted());
    };
    const onCloseOrErr = (): void => {
      cleanup();
      resolve(false);
    };
    const cleanup = (): void => {
      stream.off('drain', onDrain);
      stream.off('close', onCloseOrErr);
      stream.off('error', onCloseOrErr);
    };
    stream.once('drain', onDrain);
    stream.once('close', onCloseOrErr);
    stream.once('error', onCloseOrErr);
  });
}

export class FishTtsClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly ffmpegPath: string;
  private readonly spawnFn: typeof spawn;
  private readonly warnFn: (message: string) => void;

  constructor(apiKey: string | undefined, deps?: FishTtsClientDeps) {
    this.apiKey = apiKey?.trim() ?? '';
    this.fetchFn = deps?.fetchFn ?? globalThis.fetch;
    this.ffmpegPath = deps?.ffmpegPath?.trim() || 'ffmpeg';
    this.spawnFn = deps?.spawnFn ?? spawn;
    this.warnFn = deps?.logger?.warn ?? ((msg: string) => console.warn(msg));
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  async synthesizeSentenceBytes(
    text: string,
    cfg: FishTtsRuntimeConfig,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    if (!this.isConfigured()) {
      throw new Error('Fish Audio TTS API key is not configured');
    }
    const cleanText = text.trim();
    if (!cleanText) {
      throw new Error('Fish Audio TTS text must be non-empty');
    }

    const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    const endpoint = cfg.endpointPath.startsWith('/') ? cfg.endpointPath : `/${cfg.endpointPath}`;
    const url = `${baseUrl}${endpoint}`;

    const payload: Record<string, unknown> = {
      text: cleanText,
      reference_id: cfg.referenceId,
      format: cfg.format,
      latency: cfg.latency,
      normalize: cfg.normalize,
    };
    if (cfg.speed !== 1.0) {
      payload['prosody'] = { speed: cfg.speed };
    }

    const bodyJson = JSON.stringify(payload);
    const maxAttempts = Math.max(1, 1 + Math.max(0, Math.trunc(cfg.maxRetries)));
    let lastError: Error = new Error('Fish Audio TTS request failed');

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('TTS request aborted', 'AbortError');
      }

      const attemptController = new AbortController();
      let timedOut = false;

      const onExternalAbort = (): void => {
        attemptController.abort(signal?.reason);
      };
      if (signal) {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        attemptController.abort(new Error(`Fish TTS timed out after ${cfg.timeoutMs}ms`));
      }, Math.max(1, Math.trunc(cfg.timeoutMs)));
      timeoutTimer.unref();

      const clearTtfbTimer = (): void => {
        clearTimeout(timeoutTimer);
      };
      const cleanupAll = (): void => {
        clearTimeout(timeoutTimer);
        if (signal) {
          signal.removeEventListener('abort', onExternalAbort);
        }
      };

      try {
        const response = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
            model: cfg.model,
          },
          body: bodyJson,
          signal: attemptController.signal,
        });

        clearTtfbTimer();

        if (!response.ok) {
          let detail = '';
          try {
            detail = (await response.text()).slice(0, 200).trim();
          } catch {
            // Ignore body read error
          }
          cleanupAll();
          const httpErr = new FishTtsHttpError(response.status, detail);
          lastError = httpErr;
          if (attempt < maxAttempts && httpErr.retryable && !signal?.aborted) {
            await sleep(200 * attempt);
            continue;
          }
          throw httpErr;
        }

        if (!response.body) {
          cleanupAll();
          throw new FishTtsHttpError(502, 'response has no readable body');
        }

        // Keep external abort listener linked while streaming chunks; detach once stream ends/cancels.
        const rawBody = response.body;
        if (!signal) {
          return rawBody;
        }

        const rawReader = rawBody.getReader();
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await rawReader.read();
              if (done) {
                cleanupAll();
                controller.close();
                return;
              }
              if (value && value.byteLength > 0) {
                controller.enqueue(value);
              }
            } catch (err) {
              cleanupAll();
              controller.error(err);
            }
          },
          async cancel(reason) {
            cleanupAll();
            try {
              await rawReader.cancel(reason);
            } catch {
              // Ignore cancel errors
            }
          },
        });
      } catch (err) {
        cleanupAll();
        if (signal?.aborted) {
          throw new DOMException('TTS request aborted', 'AbortError');
        }
        if (err instanceof FishTtsHttpError && !err.retryable) {
          throw err;
        }
        const errorObj = err instanceof Error ? err : new Error(String(err));
        lastError = timedOut ? new Error(`Fish TTS timed out after ${cfg.timeoutMs}ms`) : errorObj;
        if (attempt < maxAttempts && (!isAbortError(err) || timedOut)) {
          await sleep(200 * attempt);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError;
  }

  createTurnStream(cfg: FishTtsRuntimeConfig): TtsTurnStreamHandle {
    const opusStream = new PassThrough();
    const slots: SentenceSlot[] = [];
    const maxConcurrency = Math.max(1, Math.trunc(cfg.sentencePrefetchConcurrency));

    let inputEnded = false;
    let aborted = false;
    let inFlightCount = 0;
    let firstAudioSignaled = false;
    const ffmpegState: {
      proc: ChildProcessByStdio<Writable, Readable, Readable> | null;
      closedPromise: Promise<void> | null;
    } = {
      proc: null,
      closedPromise: null,
    };
    let forceKillTimer: NodeJS.Timeout | null = null;
    let stderrTail = '';
    let wakeConsumer: (() => void) | null = null;

    let resolveFirstAudio!: (ready: boolean) => void;
    const firstAudioReady = new Promise<boolean>((resolve) => {
      resolveFirstAudio = resolve;
    });

    const signalFirstAudio = (ready: boolean): void => {
      if (firstAudioSignaled) return;
      firstAudioSignaled = true;
      resolveFirstAudio(ready);
    };

    const notifyConsumer = (): void => {
      const fn = wakeConsumer;
      wakeConsumer = null;
      fn?.();
    };

    const ensureFfmpegStarted = (): ChildProcessByStdio<Writable, Readable, Readable> => {
      if (ffmpegState.proc) return ffmpegState.proc;

      const bitrateKbps = Math.max(16, Math.round(cfg.opusBitrateKbps));
      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        cfg.format,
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
        `${bitrateKbps}k`,
        '-vbr',
        'on',
        '-application',
        'voip',
        '-frame_duration',
        '20',
        '-f',
        'ogg',
        'pipe:1',
      ];

      const proc = this.spawnFn(this.ffmpegPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      }) as ChildProcessByStdio<Writable, Readable, Readable>;

      ffmpegState.proc = proc;
      proc.stdin.on('error', () => {
        // Ignore EPIPE when FFmpeg exits early on abort()
      });
      proc.stderr.on('data', (chunk: Buffer) => {
        stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-1024);
      });
      proc.stdout.pipe(opusStream);
      proc.stdout.on('error', () => {
        // Ignore stream destruction errors during abort()
      });

      ffmpegState.closedPromise = new Promise<void>((resolve) => {
        const onDone = (): void => {
          if (forceKillTimer) {
            clearTimeout(forceKillTimer);
            forceKillTimer = null;
          }
          resolve();
        };
        proc.once('close', onDone);
        proc.once('error', (err) => {
          stderrTail = `${stderrTail}\n${err.message}`.slice(-1024);
          if (!opusStream.destroyed) {
            opusStream.destroy(err);
          }
          onDone();
        });
      });

      return proc;
    };

    const killFfmpegNow = (): void => {
      const proc = ffmpegState.proc;
      if (!proc) return;
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      if (!proc.stdin.destroyed) {
        proc.stdin.destroy();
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
        }, 250);
        forceKillTimer.unref();
      }
    };

    const startSlotFetch = (slot: SentenceSlot): void => {
      slot.state = 'fetching';
      inFlightCount++;

      void (async () => {
        try {
          const stream = await this.synthesizeSentenceBytes(
            slot.text,
            cfg,
            slot.abortController.signal,
          );
          const reader = stream.getReader();
          try {
            while (!aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                slot.bufferedChunks.push(value);
                const notify = slot.notify;
                slot.notify = null;
                notify?.();
              }
            }
          } finally {
            try {
              reader.releaseLock();
            } catch {
              // Ignore
            }
          }
        } catch (err) {
          if (!aborted && !isAbortError(err)) {
            const errorObj = err instanceof Error ? err : new Error(String(err));
            slot.streamError = errorObj;
            this.warnFn(`[voice:tts] sentence #${slot.index} failed: ${errorObj.message}`);
          }
        } finally {
          slot.state = 'done';
          slot.streamEnded = true;
          inFlightCount = Math.max(0, inFlightCount - 1);
          const notify = slot.notify;
          slot.notify = null;
          notify?.();
          pumpPrefetch();
        }
      })();
    };

    const pumpPrefetch = (): void => {
      if (aborted) return;
      for (const slot of slots) {
        if (inFlightCount >= maxConcurrency) break;
        if (slot.state === 'queued') {
          startSlotFetch(slot);
        }
      }
    };

    const completion = (async (): Promise<{ synthesizedChars: number; sentenceCount: number }> => {
      let nextIndex = 0;
      let synthesizedChars = 0;
      let sentenceCount = 0;

      while (!aborted) {
        if (nextIndex >= slots.length) {
          if (inputEnded) break;
          await new Promise<void>((resolve) => {
            wakeConsumer = resolve;
          });
          continue;
        }

        const slot = slots[nextIndex]!;
        let slotWroteBytes = false;

        while (!aborted) {
          while (slot.bufferedChunks.length > 0 && !aborted) {
            const chunk = slot.bufferedChunks.shift()!;
            const proc = ensureFfmpegStarted();
            const wrote = await writeChunkWithBackpressure(proc.stdin, chunk, () => aborted);
            if (!wrote) break;
            slotWroteBytes = true;
            signalFirstAudio(true);
          }

          if (slot.streamEnded || aborted) break;

          await new Promise<void>((resolve) => {
            slot.notify = resolve;
          });
        }

        if (!aborted && !slot.streamError && slotWroteBytes) {
          synthesizedChars += slot.text.length;
          sentenceCount += 1;
        }

        nextIndex++;
      }

      if (!firstAudioSignaled) {
        signalFirstAudio(false);
      }

      const activeProc = ffmpegState.proc;
      if (activeProc) {
        if (!aborted) {
          if (!activeProc.stdin.destroyed && !activeProc.stdin.writableEnded) {
            activeProc.stdin.end();
          }
          await ffmpegState.closedPromise;
          if (stderrTail.trim() && sentenceCount === 0) {
            this.warnFn(`[voice:tts] ffmpeg stderr: ${stderrTail.trim()}`);
          }
        }
      } else if (!opusStream.destroyed && !opusStream.writableEnded) {
        opusStream.end();
      }

      return { synthesizedChars, sentenceCount };
    })();

    return {
      opusStream,
      firstAudioReady,
      enqueueSentence(sentence: string): void {
        if (aborted || inputEnded) return;
        const clean = sentence.trim();
        if (!clean) return;
        // Warm up FFmpeg on the first enqueued sentence so spawn latency overlaps Fish TTFB.
        ensureFfmpegStarted();
        slots.push({
          index: slots.length,
          text: clean,
          state: 'queued',
          bufferedChunks: [],
          streamEnded: false,
          streamError: null,
          notify: null,
          abortController: new AbortController(),
        });
        pumpPrefetch();
        notifyConsumer();
      },
      endInput(): void {
        if (inputEnded) return;
        inputEnded = true;
        notifyConsumer();
      },
      abort(): void {
        if (aborted) return;
        aborted = true;
        for (const slot of slots) {
          slot.abortController.abort(new DOMException('TTS turn aborted', 'AbortError'));
          const notify = slot.notify;
          slot.notify = null;
          notify?.();
        }
        signalFirstAudio(false);
        killFfmpegNow();
        if (!opusStream.destroyed) {
          opusStream.destroy();
        }
        notifyConsumer();
      },
      completion,
    };
  }
}
