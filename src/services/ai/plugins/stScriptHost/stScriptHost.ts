import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { isRecord } from '../../../../utils/common.js';
import type { StoredStScript } from './stScriptStore.js';
import { ST_SCRIPT_WORKER_SOURCE } from './stScriptWorkerSource.js';

export interface StLiveChatFloor {
  role: 'user' | 'assistant';
  is_user: boolean;
  mes: string;
}

export interface StScriptTransformOptions {
  liveChat: ReadonlyArray<StLiveChatFloor>;
  settingsOverride: Record<string, unknown>;
  timeoutMs: number;
}

export interface StScriptDryRunResult {
  outBody: string;
  detectedApis: string[];
  durationMs: number;
}

interface OutgoingCapture {
  outUrl: string;
  outBody: string;
  outHeaders: Record<string, string>;
}

interface ResponseCompletePayload {
  status: number;
  contentType: string;
  bodyText: string;
}

interface InFlightRequest {
  resolveOutgoing?: (value: OutgoingCapture) => void;
  rejectOutgoing?: (err: Error) => void;
  resolveResponse?: (value: ResponseCompletePayload) => void;
  rejectResponse?: (err: Error) => void;
}

class ManagedStWorker {
  readonly sha256: string;
  readonly worker: Worker;
  detectedApis: string[] = [];
  private readyPromise: Promise<void>;
  private disposed = false;
  private beginMutex: Promise<void> = Promise.resolve();
  private readonly inFlight = new Map<string, InFlightRequest>();

  constructor(script: StoredStScript) {
    this.sha256 = script.contentSha256;
    this.worker = new Worker(ST_SCRIPT_WORKER_SOURCE, {
      eval: true,
      workerData: {
        scriptId: script.id,
        scriptName: script.name,
        scriptCode: script.content,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 192,
        maxYoungGenerationSizeMb: 48,
      },
    });

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const readyTimer = setTimeout(() => {
        reject(new Error(`ST script "${script.id}" initialization timeout`));
      }, 10_000);

      const onMsg = (raw: unknown): void => {
        if (!isRecord(raw)) return;
        const type = raw.type;
        if (type === 'ready') {
          clearTimeout(readyTimer);
          this.detectedApis = Array.isArray(raw.detectedApis)
            ? raw.detectedApis.filter((x): x is string => typeof x === 'string')
            : [];
          resolve();
          return;
        }

        const reqId = typeof raw.requestId === 'string' ? raw.requestId : '';
        const slot = reqId ? this.inFlight.get(reqId) : undefined;
        if (!slot) return;

        if (type === 'outgoingCaptured') {
          const resolveOut = slot.resolveOutgoing;
          slot.resolveOutgoing = undefined;
          slot.rejectOutgoing = undefined;
          resolveOut?.({
            outUrl: typeof raw.outUrl === 'string' ? raw.outUrl : '',
            outBody: typeof raw.outBody === 'string' ? raw.outBody : '',
            outHeaders: isRecord(raw.outHeaders)
              ? Object.fromEntries(
                  Object.entries(raw.outHeaders).map(([k, v]) => [k, String(v)]),
                )
              : {},
          });
          return;
        }

        if (type === 'responseComplete') {
          this.inFlight.delete(reqId);
          slot.resolveResponse?.({
            status: typeof raw.status === 'number' ? raw.status : 200,
            contentType:
              typeof raw.contentType === 'string' ? raw.contentType : 'text/event-stream',
            bodyText: typeof raw.bodyText === 'string' ? raw.bodyText : '',
          });
          return;
        }

        if (type === 'requestError') {
          this.inFlight.delete(reqId);
          const err = new Error(
            typeof raw.message === 'string' ? raw.message : 'ST script worker request failed',
          );
          slot.rejectOutgoing?.(err);
          slot.rejectResponse?.(err);
        }
      };

      this.worker.on('message', onMsg);
      this.worker.on('error', (err) => {
        clearTimeout(readyTimer);
        this.failAll(err);
        reject(err);
      });
      this.worker.on('exit', (code) => {
        clearTimeout(readyTimer);
        if (!this.disposed) {
          const exitErr = new Error(`ST script worker exited unexpectedly (code=${code})`);
          this.failAll(exitErr);
          reject(exitErr);
        }
      });
    });
  }

  private failAll(err: Error): void {
    for (const slot of this.inFlight.values()) {
      slot.rejectOutgoing?.(err);
      slot.rejectResponse?.(err);
    }
    this.inFlight.clear();
  }

  isAlive(): boolean {
    return !this.disposed;
  }

  async ensureReady(): Promise<void> {
    await this.readyPromise;
  }

  async beginRequest(params: {
    url: string;
    headers: Record<string, string>;
    body: string;
    liveChat: ReadonlyArray<StLiveChatFloor>;
    settingsOverride: Record<string, unknown>;
    timeoutMs: number;
  }): Promise<{ requestId: string; outgoing: OutgoingCapture }> {
    await this.ensureReady();

    let releaseLock!: () => void;
    const prev = this.beginMutex;
    this.beginMutex = new Promise<void>((r) => {
      releaseLock = r;
    });

    await prev;
    const requestId = `st_${crypto.randomBytes(6).toString('hex')}`;

    try {
      const outgoing = await new Promise<OutgoingCapture>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.inFlight.delete(requestId);
          reject(new Error(`ST script outgoing transform timeout (${params.timeoutMs}ms)`));
        }, params.timeoutMs);

        this.inFlight.set(requestId, {
          resolveOutgoing: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          rejectOutgoing: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });

        this.worker.postMessage({
          type: 'beginRequest',
          requestId,
          url: params.url,
          headers: params.headers,
          body: params.body,
          liveChat: params.liveChat,
          settingsOverride: params.settingsOverride,
        });
      });
      return { requestId, outgoing };
    } finally {
      releaseLock();
    }
  }

  async feedResponse(params: {
    requestId: string;
    status: number;
    contentType: string;
    bodyText: string;
    timeoutMs: number;
  }): Promise<ResponseCompletePayload> {
    const slot = this.inFlight.get(params.requestId);
    if (!slot) {
      throw new Error('ST script worker lost in-flight request state');
    }
    return new Promise<ResponseCompletePayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inFlight.delete(params.requestId);
        reject(new Error(`ST script response unmask timeout (${params.timeoutMs}ms)`));
      }, params.timeoutMs);

      slot.resolveResponse = (val) => {
        clearTimeout(timer);
        resolve(val);
      };
      slot.rejectResponse = (err) => {
        clearTimeout(timer);
        reject(err);
      };

      this.worker.postMessage({
        type: 'feedResponse',
        requestId: params.requestId,
        status: params.status,
        contentType: params.contentType,
        bodyText: params.bodyText,
      });
    });
  }

  abortRequest(requestId: string): void {
    this.inFlight.delete(requestId);
    if (!this.disposed) {
      this.worker.postMessage({ type: 'abortRequest', requestId });
    }
  }

  async terminate(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new Error('ST script worker terminated'));
    await this.worker.terminate();
  }
}

function normalizeInitHeaders(headers: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export class AiStScriptHost {
  private readonly pool = new Map<string, ManagedStWorker>();

  private async getWorker(script: StoredStScript): Promise<ManagedStWorker> {
    const existing = this.pool.get(script.id);
    if (existing && existing.isAlive() && existing.sha256 === script.contentSha256) {
      return existing;
    }
    if (existing) {
      this.pool.delete(script.id);
      await existing.terminate().catch(() => {});
    }
    const created = new ManagedStWorker(script);
    this.pool.set(script.id, created);
    try {
      await created.ensureReady();
      return created;
    } catch (err) {
      this.pool.delete(script.id);
      await created.terminate().catch(() => {});
      throw err;
    }
  }

  private async resetWorker(scriptId: string): Promise<void> {
    const existing = this.pool.get(scriptId);
    if (!existing) return;
    this.pool.delete(scriptId);
    await existing.terminate().catch(() => {});
  }

  async dryRunTransform(
    script: StoredStScript,
    params: {
      url: string;
      body: string;
      liveChat: ReadonlyArray<StLiveChatFloor>;
      settingsOverride: Record<string, unknown>;
      timeoutMs: number;
    },
  ): Promise<StScriptDryRunResult> {
    const t0 = Date.now();
    const worker = await this.getWorker(script);
    try {
      const { requestId, outgoing } = await worker.beginRequest({
        url: params.url,
        headers: { 'Content-Type': 'application/json' },
        body: params.body,
        liveChat: params.liveChat,
        settingsOverride: params.settingsOverride,
        timeoutMs: params.timeoutMs,
      });
      worker.abortRequest(requestId);
      return {
        outBody: outgoing.outBody,
        detectedApis: [...worker.detectedApis],
        durationMs: Math.max(0, Date.now() - t0),
      };
    } catch (err) {
      await this.resetWorker(script.id);
      throw err;
    }
  }

  createFetchWrapper(
    script: StoredStScript,
    opts: StScriptTransformOptions,
  ): (baseFetch: typeof fetch) => typeof fetch {
    return (baseFetch: typeof fetch): typeof fetch => {
      return async (input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const rawBody = typeof init?.body === 'string' ? init.body : '';
        const headers = normalizeInitHeaders(init?.headers);

        const worker = await this.getWorker(script);
        let requestId = '';
        let outgoing: OutgoingCapture;
        try {
          const started = await worker.beginRequest({
            url,
            headers,
            body: rawBody,
            liveChat: opts.liveChat,
            settingsOverride: opts.settingsOverride,
            timeoutMs: opts.timeoutMs,
          });
          requestId = started.requestId;
          outgoing = started.outgoing;
        } catch (err) {
          await this.resetWorker(script.id);
          throw err;
        }

        let upstreamRes: Response;
        try {
          upstreamRes = await baseFetch(input, {
            ...init,
            body: outgoing.outBody || rawBody,
          });
        } catch (err) {
          worker.abortRequest(requestId);
          throw err;
        }

        if (!upstreamRes.ok) {
          worker.abortRequest(requestId);
          return upstreamRes;
        }

        const upstreamContentType =
          upstreamRes.headers.get('content-type') || 'text/event-stream';
        let rawResText = '';
        try {
          rawResText = await upstreamRes.text();
        } catch (err) {
          worker.abortRequest(requestId);
          throw err;
        }

        try {
          const restored = await worker.feedResponse({
            requestId,
            status: upstreamRes.status,
            contentType: upstreamContentType,
            bodyText: rawResText,
            timeoutMs: opts.timeoutMs,
          });
          return new Response(restored.bodyText, {
            status: restored.status,
            headers: { 'Content-Type': restored.contentType },
          });
        } catch (err) {
          await this.resetWorker(script.id);
          throw err;
        }
      };
    };
  }

  async evictScript(scriptId: string): Promise<void> {
    await this.resetWorker(scriptId);
  }

  async dispose(): Promise<void> {
    const entries = [...this.pool.values()];
    this.pool.clear();
    await Promise.allSettled(entries.map((w) => w.terminate()));
  }
}
