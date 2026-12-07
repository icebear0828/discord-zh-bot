import { isRecord } from '../../utils/common.js';
import type { SttRuntimeConfig } from './voiceConfigStore.js';

export interface SttTranscribeResult {
  readonly ok: boolean;
  readonly text: string;
  readonly language: string;
  readonly emotion: string;
  readonly event: string;
  readonly durationSec: number;
  readonly inferenceMs: number;
}

const EMPTY_FAIL_RESULT: SttTranscribeResult = {
  ok: false,
  text: '',
  language: '',
  emotion: '',
  event: '',
  durationSec: 0,
  inferenceMs: 0,
};

const RESIDUAL_SPECIAL_TAG_RE = /<\|[^|]*\|>/g;

function stripResidualSpecialTags(raw: string): string {
  return raw.replace(RESIDUAL_SPECIAL_TAG_RE, '').trim();
}

function linkTimeoutAndSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { readonly controller: AbortController; readonly cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`STT request timed out after ${timeoutMs}ms`));
  }, Math.max(1, Math.trunc(timeoutMs)));
  timer.unref();

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export class SherpaSttClient {
  private readonly fetchFn: typeof fetch;

  constructor(deps?: { fetchFn?: typeof fetch }) {
    this.fetchFn = deps?.fetchFn ?? globalThis.fetch;
  }

  async checkHealth(cfg: SttRuntimeConfig): Promise<boolean> {
    const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    const { controller, cleanup } = linkTimeoutAndSignal(cfg.timeoutMs);
    try {
      const response = await this.fetchFn(`${baseUrl}/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!response.ok) return false;
      const body: unknown = await response.json();
      return isRecord(body) && body['ok'] === true;
    } catch {
      return false;
    } finally {
      cleanup();
    }
  }

  async transcribePcm16kMono(
    pcm16leBuffer: Buffer,
    cfg: SttRuntimeConfig,
    signal?: AbortSignal,
  ): Promise<SttTranscribeResult> {
    if (pcm16leBuffer.length === 0 || signal?.aborted) {
      return EMPTY_FAIL_RESULT;
    }

    const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    const url = `${baseUrl}/transcribe?language=${encodeURIComponent(cfg.language)}&use_itn=${cfg.useItn ? '1' : '0'}`;
    const { controller, cleanup } = linkTimeoutAndSignal(cfg.timeoutMs, signal);

    try {
      const payload = new Uint8Array(pcm16leBuffer.byteLength);
      payload.set(pcm16leBuffer);
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/pcm',
        },
        body: payload,
        signal: controller.signal,
      });

      if (!response.ok) {
        return EMPTY_FAIL_RESULT;
      }

      const raw: unknown = await response.json();
      if (!isRecord(raw) || raw['ok'] !== true) {
        return EMPTY_FAIL_RESULT;
      }

      const text = typeof raw['text'] === 'string' ? stripResidualSpecialTags(raw['text']) : '';
      const language =
        typeof raw['language'] === 'string' ? stripResidualSpecialTags(raw['language']) : '';
      const emotion =
        typeof raw['emotion'] === 'string' ? stripResidualSpecialTags(raw['emotion']) : '';
      const event = typeof raw['event'] === 'string' ? stripResidualSpecialTags(raw['event']) : '';
      const durationSec =
        typeof raw['durationSec'] === 'number' && Number.isFinite(raw['durationSec'])
          ? raw['durationSec']
          : 0;
      const inferenceMs =
        typeof raw['inferenceMs'] === 'number' && Number.isFinite(raw['inferenceMs'])
          ? raw['inferenceMs']
          : 0;

      return {
        ok: true,
        text,
        language,
        emotion,
        event,
        durationSec,
        inferenceMs,
      };
    } catch {
      return EMPTY_FAIL_RESULT;
    } finally {
      cleanup();
    }
  }
}
