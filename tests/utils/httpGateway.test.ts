import { describe, expect, it, vi } from 'vitest';
import {
  isRetryableGatewayStatus,
  parseRetryAfterHeaderMs,
  resolveGatewayEndpointUrl,
  runGatewayRetryLoop,
} from '../../src/utils/httpGateway.js';

describe('src/utils/httpGateway.ts', () => {
  it('resolves gateway endpoint URLs without duplicating suffix paths', () => {
    expect(resolveGatewayEndpointUrl('https://gw.example.com/v1', '/chat/completions')).toBe(
      'https://gw.example.com/v1/chat/completions',
    );
    expect(resolveGatewayEndpointUrl('https://gw.example.com/v1///', '/images/generations')).toBe(
      'https://gw.example.com/v1/images/generations',
    );
    expect(
      resolveGatewayEndpointUrl('https://gw.example.com/v1/chat/completions/', '/chat/completions'),
    ).toBe('https://gw.example.com/v1/chat/completions');
  });

  it('classifies retryable gateway statuses and upstream pool errors', () => {
    expect(isRetryableGatewayStatus(429, 'rate limit')).toBe(true);
    expect(isRetryableGatewayStatus(408, 'timeout')).toBe(true);
    expect(isRetryableGatewayStatus(409, 'conflict')).toBe(true);
    expect(isRetryableGatewayStatus(425, 'too early')).toBe(true);
    expect(isRetryableGatewayStatus(500, 'internal')).toBe(true);
    expect(isRetryableGatewayStatus(503, 'unavailable')).toBe(true);

    expect(isRetryableGatewayStatus(400, '{"error":"upstream_http_error"}')).toBe(true);
    expect(isRetryableGatewayStatus(401, 'Upstream Error from pool')).toBe(true);
    expect(isRetryableGatewayStatus(403, 'no available account right now')).toBe(true);
    expect(isRetryableGatewayStatus(403, 'channel_error')).toBe(true);

    expect(isRetryableGatewayStatus(400, 'context_length exceeded')).toBe(false);
    expect(isRetryableGatewayStatus(413, 'payload too large')).toBe(false);
    expect(isRetryableGatewayStatus(400, 'invalid json schema')).toBe(false);
    expect(isRetryableGatewayStatus(401, 'invalid api key')).toBe(false);
    expect(isRetryableGatewayStatus(404, 'model not found')).toBe(false);
  });

  it('parses numeric and HTTP-date Retry-After headers within [500ms, 15000ms]', () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(parseRetryAfterHeaderMs('3', now)).toBe(3000);
    expect(parseRetryAfterHeaderMs('0.1', now)).toBe(500);
    expect(parseRetryAfterHeaderMs('90', now)).toBe(15_000);

    const future5s = new Date(now + 5000).toUTCString();
    expect(parseRetryAfterHeaderMs(future5s, now)).toBe(5000);

    const past = new Date(now - 5000).toUTCString();
    expect(parseRetryAfterHeaderMs(past, now)).toBe(500);

    const future60s = new Date(now + 60_000).toUTCString();
    expect(parseRetryAfterHeaderMs(future60s, now)).toBe(15_000);

    expect(parseRetryAfterHeaderMs(null, now)).toBeNull();
    expect(parseRetryAfterHeaderMs('', now)).toBeNull();
    expect(parseRetryAfterHeaderMs('not-a-date', now)).toBeNull();
  });

  it('retries until success and respects retry delays, retryAfterMs, and maxDelayMs', async () => {
    const sleeps: number[] = [];
    let calls = 0;

    const value = await runGatewayRetryLoop(
      {
        maxRetries: 3,
        retryDelaysMs: [1000, 2000],
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      },
      async ({ attempt }) => {
        calls += 1;
        if (attempt === 1) {
          return {
            kind: 'retry',
            retryAfterMs: 4500,
            maxDelayMs: 3000,
            lastError: new Error('first fail'),
          };
        }
        if (attempt === 2) {
          return {
            kind: 'retry',
            lastError: new Error('second fail'),
          };
        }
        return { kind: 'ok', value: `ok-on-${attempt}` };
      },
    );

    expect(value).toBe('ok-on-3');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([3000, 2000]);
  });

  it('aborts immediately on fatal outcomes and enforces rate-limit retry cap', async () => {
    const sleepSpy = vi.fn(async () => undefined);
    await expect(
      runGatewayRetryLoop(
        { maxRetries: 5, retryDelaysMs: [100], sleepFn: sleepSpy },
        async () => ({ kind: 'fail', error: new Error('fatal 400') }),
      ),
    ).rejects.toThrow('fatal 400');
    expect(sleepSpy).not.toHaveBeenCalled();

    const rlSleeps: number[] = [];
    await expect(
      runGatewayRetryLoop(
        {
          maxRetries: 5,
          maxRateLimitRetries: 1,
          retryDelaysMs: [500, 1000],
          sleepFn: async (ms) => {
            rlSleeps.push(ms);
          },
        },
        async ({ attempt }) => ({
          kind: 'retry',
          isRateLimit: true,
          lastError: new Error(`rl-${attempt}`),
        }),
      ),
    ).rejects.toThrow('rl-2');
    expect(rlSleeps).toEqual([500]);
  });

  it('stops retrying when next delay exceeds maxTotalDurationMs', async () => {
    let now = 1000;
    const seenRemaining: Array<number | undefined> = [];
    const sleeps: number[] = [];

    await expect(
      runGatewayRetryLoop(
        {
          maxRetries: 5,
          retryDelaysMs: [400, 800],
          maxTotalDurationMs: 1000,
          nowFn: () => now,
          sleepFn: async (ms) => {
            sleeps.push(ms);
            now += ms;
          },
        },
        async ({ attempt, remainingWallMs }) => {
          seenRemaining.push(remainingWallMs);
          now += 100;
          return { kind: 'retry', lastError: new Error(`timeout-${attempt}`) };
        },
      ),
    ).rejects.toThrow('timeout-2');

    // Attempt 1: elapsed 100 + delay 400 = 500 <= 1000 -> sleeps 400 (now=1500)
    // Attempt 2: elapsed 600 + delay 800 = 1400 > 1000 -> throws immediately
    expect(sleeps).toEqual([400]);
    expect(seenRemaining).toEqual([1000, 500]);
  });
});
