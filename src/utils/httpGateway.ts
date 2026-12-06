import { sleep } from './common.js';

export interface GatewayRetryOptions {
  readonly maxRetries: number;
  readonly maxRateLimitRetries?: number;
  readonly retryDelaysMs: readonly number[];
  readonly maxTotalDurationMs?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly nowFn?: () => number;
}

export interface GatewayAttemptContext {
  readonly attempt: number;
  readonly remainingWallMs: number | undefined;
}

export type GatewayAttemptOutcome<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | {
      readonly kind: 'retry';
      readonly isRateLimit?: boolean;
      readonly retryAfterMs?: number | null;
      readonly maxDelayMs?: number;
      readonly lastError: Error;
    }
  | { readonly kind: 'fail'; readonly error: Error };

const MIN_RETRY_AFTER_MS = 500;
const MAX_RETRY_AFTER_MS = 15_000;

export function resolveGatewayEndpointUrl(baseUrl: string, suffixPath: `/${string}`): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  const normalizedSuffix = suffixPath.replace(/\/+$/, '');
  if (normalizedSuffix && cleaned.endsWith(normalizedSuffix)) {
    return cleaned;
  }
  return `${cleaned}${normalizedSuffix}`;
}

function isContextTooLongResponse(status: number, lowerBody: string): boolean {
  return (
    status === 413 ||
    (status === 400 &&
      (lowerBody.includes('context_length') ||
        lowerBody.includes('maximum context') ||
        lowerBody.includes('too many tokens') ||
        lowerBody.includes('token limit')))
  );
}

function hasUpstreamPoolErrorCue(lowerBody: string): boolean {
  return (
    lowerBody.includes('upstream_http_error') ||
    lowerBody.includes('upstream error') ||
    lowerBody.includes('上游 http') ||
    lowerBody.includes('上游错误') ||
    lowerBody.includes('no available account') ||
    lowerBody.includes('account_unavailable') ||
    lowerBody.includes('channel_error')
  );
}

export function isRetryableGatewayStatus(status: number, bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  if (isContextTooLongResponse(status, lower)) {
    return false;
  }
  if (status === 429 || status === 408 || status === 409 || status === 425 || status >= 500) {
    return true;
  }
  if ((status === 400 || status === 401 || status === 403) && hasUpstreamPoolErrorCue(lower)) {
    return true;
  }
  return false;
}

export function parseRetryAfterHeaderMs(
  headerValue: string | null,
  nowMs = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (!Number.isFinite(sec)) return null;
    return Math.max(MIN_RETRY_AFTER_MS, Math.min(MAX_RETRY_AFTER_MS, Math.round(sec * 1000)));
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - nowMs;
    if (delta <= 0) return MIN_RETRY_AFTER_MS;
    return Math.max(MIN_RETRY_AFTER_MS, Math.min(MAX_RETRY_AFTER_MS, delta));
  }

  return null;
}

export async function runGatewayRetryLoop<T>(
  options: GatewayRetryOptions,
  executeAttempt: (ctx: GatewayAttemptContext) => Promise<GatewayAttemptOutcome<T>>,
): Promise<T> {
  const sleepFn = options.sleepFn ?? sleep;
  const nowFn = options.nowFn ?? Date.now;
  const maxRetries = Math.max(0, Math.floor(options.maxRetries));
  const maxRateLimitRetries =
    options.maxRateLimitRetries !== undefined
      ? Math.max(0, Math.min(maxRetries, Math.floor(options.maxRateLimitRetries)))
      : maxRetries;
  const maxTotalDurationMs =
    options.maxTotalDurationMs !== undefined
      ? Math.max(0, options.maxTotalDurationMs)
      : undefined;
  const totalAttempts = maxRetries + 1;
  const startedAt = nowFn();
  let rateLimitRetriesUsed = 0;

  const getFallbackDelayMs = (attempt: number): number => {
    if (options.retryDelaysMs.length === 0) return 0;
    return (
      options.retryDelaysMs[attempt - 1] ??
      options.retryDelaysMs[options.retryDelaysMs.length - 1] ??
      0
    );
  };

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    const elapsedMs = Math.max(0, nowFn() - startedAt);
    const remainingWallMs =
      maxTotalDurationMs !== undefined ? Math.max(0, maxTotalDurationMs - elapsedMs) : undefined;
    const outcome = await executeAttempt({ attempt, remainingWallMs });

    if (outcome.kind === 'ok') {
      return outcome.value;
    }
    if (outcome.kind === 'fail') {
      throw outcome.error;
    }

    if (attempt >= totalAttempts) {
      throw outcome.lastError;
    }
    if (outcome.isRateLimit && rateLimitRetriesUsed >= maxRateLimitRetries) {
      throw outcome.lastError;
    }

    let delayMs =
      outcome.retryAfterMs !== undefined && outcome.retryAfterMs !== null
        ? Math.max(0, outcome.retryAfterMs)
        : getFallbackDelayMs(attempt);
    if (outcome.maxDelayMs !== undefined && Number.isFinite(outcome.maxDelayMs)) {
      delayMs = Math.min(delayMs, Math.max(0, outcome.maxDelayMs));
    }

    if (
      maxTotalDurationMs !== undefined &&
      nowFn() - startedAt + delayMs > maxTotalDurationMs
    ) {
      throw outcome.lastError;
    }

    if (outcome.isRateLimit) {
      rateLimitRetriesUsed += 1;
    }
    await sleepFn(delayMs);
  }

  throw new Error('Unexpected gateway retry loop termination');
}
