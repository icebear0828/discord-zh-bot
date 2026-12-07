import {
  DEFAULT_LLM_MAX_RETRIES,
  DEFAULT_LLM_RATE_LIMIT_MAX_RETRIES,
  type LlmEnvConfig,
} from '../config/env.js';
import { isRecord, sleep } from '../utils/common.js';
import {
  isRetryableGatewayStatus,
  parseRetryAfterHeaderMs,
  resolveGatewayEndpointUrl,
  runGatewayRetryLoop,
  type GatewayAttemptOutcome,
} from '../utils/httpGateway.js';
import {
  accumulateToolCallsFromRecord,
  extractReasoningFromMessageOrDelta,
  extractResponseContent,
  extractSseErrorStatus,
  extractTextFromContentField,
  extractUsage,
  isContextTooLong,
  mergeLlmUsage,
  resolveCompletionWithToolAndThought,
  resolveReturnedModelName,
  type AccumulatedToolCall,
  type LlmUsage,
} from './ai/llmParsingAndUsage.js';

export { mergeLlmUsage, type LlmUsage } from './ai/llmParsingAndUsage.js';

interface LlmTextPart {
  type: 'text';
  text: string;
}

export interface LlmImageUrlPart {
  type: 'image_url';
  image_url: {
    url: string;
  };
}

export type LlmContentPart = LlmTextPart | LlmImageUrlPart;
type LlmMessageContent = string | LlmContentPart[];

export interface LlmGoogleThoughtExtra {
  google?: {
    thoughtSignature?: string;
    thought_signature?: string;
  };
}

export interface LlmSyntheticToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
  signature?: string;
  thoughtSignature?: string;
  thought_signature?: string;
  extra_content?: LlmGoogleThoughtExtra;
}

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: LlmMessageContent | null;
  name?: string;
  tool_call_id?: string;
  thoughtSignature?: string;
  thought_signature?: string;
  extra_content?: LlmGoogleThoughtExtra;
  tool_calls?: LlmSyntheticToolCall[];
}

export interface LlmExpectedToolOutput {
  toolName: string;
  argumentField: string;
}

export interface LlmChatRequestOverride {
  messages?: LlmChatMessage[];
  tools?: ReadonlyArray<LlmToolDefinition>;
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  user?: string;
  omitSamplingParams?: boolean;
  expectedToolOutput?: LlmExpectedToolOutput;
  transformOutputText?: (rawContent: string) => string;
  transportFetchWrapper?: (baseFetch: typeof fetch) => typeof fetch;
}

export interface LlmChatRequest {
  model?: string;
  messages: LlmChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  omitSamplingParams?: boolean;
  user?: string;
  tools?: ReadonlyArray<LlmToolDefinition>;
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  expectedToolOutput?: LlmExpectedToolOutput;
  transformOutputText?: (rawContent: string) => string;
  transportFetchWrapper?: (baseFetch: typeof fetch) => typeof fetch;
  timeoutMs?: number;
  stream?: boolean;
  maxRetries?: number;
  signal?: AbortSignal;
  onStreamTextDelta?: (deltaText: string, accumulatedPlainText: string) => void;
  onStreamReset?: () => void;
  validateContent?: (rawContent: string) => boolean;
  isRefusalContent?: (rawContent: string) => boolean;
  maxRefusalRetries?: number;
  refusalRetryMessages?: LlmChatMessage[];
  buildRefusalRetryOverride?: (
    refusalRetryIndex: number,
  ) => LlmChatRequestOverride | Promise<LlmChatRequestOverride | undefined> | undefined;
  buildThoughtSignatureFallbackOverride?: () =>
    | LlmChatRequestOverride
    | Promise<LlmChatRequestOverride | undefined>
    | undefined;
}

export interface LlmChatResponse {
  content: string;
  reasoningContent?: string;
  model: string;
  attempts: number;
  usage?: LlmUsage;
}

export type LlmErrorCode =
  | 'not_configured'
  | 'rate_limited'
  | 'service_unavailable'
  | 'timeout'
  | 'aborted'
  | 'auth_error'
  | 'context_too_long'
  | 'bad_request'
  | 'network_error'
  | 'empty_response'
  | 'content_refusal'
  | 'unknown';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;
  readonly attempts: number;
  readonly userMessage: string;
  readonly usage?: LlmUsage;

  constructor(params: {
    code: LlmErrorCode;
    message: string;
    userMessage: string;
    attempts: number;
    status?: number;
    usage?: LlmUsage;
  }) {
    super(params.message);
    this.name = 'LlmError';
    this.code = params.code;
    this.status = params.status;
    this.attempts = params.attempts;
    this.userMessage = params.userMessage;
    this.usage = params.usage;
  }
}

interface LlmClientDeps {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  maxRetries?: number;
  maxRateLimitRetries?: number;
  maxTotalDurationMs?: number;
}

const DEFAULT_MAX_RETRIES = DEFAULT_LLM_MAX_RETRIES;
const DEFAULT_MAX_RATE_LIMIT_RETRIES = DEFAULT_LLM_RATE_LIMIT_MAX_RETRIES;
const DEFAULT_RETRY_DELAYS_MS = [
  1200,
  2500,
  4000,
  6000,
  8000,
  10_000,
  12_000,
  15_000,
] as const;

const EMPTY_RESPONSE_MAX_DELAY_MS = 3000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_MAX_TOTAL_DURATION_MS = 120_000;

class SseUpstreamError extends Error {
  readonly status: number;
  readonly bodyText: string;

  constructor(status: number, bodyText: string) {
    super(`SSE upstream error ${status}: ${bodyText.slice(0, 200)}`);
    this.name = 'SseUpstreamError';
    this.status = status;
    this.bodyText = bodyText;
  }
}

export function resolveChatCompletionsUrl(baseUrl: string): string {
  return resolveGatewayEndpointUrl(baseUrl, '/chat/completions');
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs = Date.now(),
): number | null {
  return parseRetryAfterHeaderMs(headerValue, nowMs);
}

export function isThoughtSignatureBadRequest(status: number, bodyText: string): boolean {
  if (status !== 400) return false;
  return /thought[_-]?signature/i.test(bodyText);
}

function mapHttpError(
  status: number,
  bodyText: string,
  attempts: number,
  usage?: LlmUsage,
): LlmError {
  if (status === 429) {
    return new LlmError({
      code: 'rate_limited',
      status,
      attempts,
      ...(usage ? { usage } : {}),
      message: `LLM HTTP 429: ${bodyText.slice(0, 200)}`,
      userMessage: 'AI 当前请求人数较多（429 限流），已自动重试仍未成功，请稍等几秒再试。',
    });
  }
  if (status >= 500 || status === 408 || status === 409 || status === 425) {
    return new LlmError({
      code: 'service_unavailable',
      status,
      attempts,
      ...(usage ? { usage } : {}),
      message: `LLM HTTP ${status}: ${bodyText.slice(0, 200)}`,
      userMessage: `AI 服务高峰繁忙或网关暂时不可用（HTTP ${status}），已自动重试仍失败，请稍后再试。`,
    });
  }
  if (status === 401 || status === 403) {
    return new LlmError({
      code: 'auth_error',
      status,
      attempts,
      ...(usage ? { usage } : {}),
      message: `LLM HTTP ${status}: ${bodyText.slice(0, 200)}`,
      userMessage: 'AI 网关鉴权失败（401/403），请联系管理员检查服务配置。',
    });
  }
  if (isContextTooLong(status, bodyText)) {
    return new LlmError({
      code: 'context_too_long',
      status,
      attempts,
      ...(usage ? { usage } : {}),
      message: `LLM HTTP ${status}: ${bodyText.slice(0, 200)}`,
      userMessage: '当前对话上下文过长，请发送 `/ai 重置` 清空历史上下文后再试。',
    });
  }
  if (status >= 400 && status < 500) {
    return new LlmError({
      code: 'bad_request',
      status,
      attempts,
      ...(usage ? { usage } : {}),
      message: `LLM HTTP ${status}: ${bodyText.slice(0, 200)}`,
      userMessage: `AI 请求参数或模型配置异常（HTTP ${status}），请检查模型名称或输入内容。`,
    });
  }
  return new LlmError({
    code: 'unknown',
    status,
    attempts,
    ...(usage ? { usage } : {}),
    message: `LLM HTTP ${status}: ${bodyText.slice(0, 200)}`,
    userMessage: `AI 服务返回未知异常（HTTP ${status}），请稍后再试。`,
  });
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'AbortError' || err.name === 'TimeoutError';
}

function createAbortedLlmError(attempts: number, usage?: LlmUsage): LlmError {
  return new LlmError({
    code: 'aborted',
    attempts,
    ...(usage ? { usage } : {}),
    message: 'LLM request aborted by caller signal',
    userMessage: 'AI 回复已被中止。',
  });
}

export class LlmClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;
  private readonly maxRetries: number;
  private readonly maxRateLimitRetries: number;
  private readonly maxTotalDurationMs: number;

  constructor(
    private readonly config: LlmEnvConfig | undefined,
    deps: LlmClientDeps = {},
  ) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.sleepFn = deps.sleepFn ?? sleep;
    this.nowFn = deps.nowFn ?? Date.now;
    const rawMaxRetries = deps.maxRetries ?? config?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.maxRetries = Math.max(0, Math.min(15, Math.floor(rawMaxRetries)));
    const rawRateLimitRetries =
      deps.maxRateLimitRetries ?? config?.rateLimitMaxRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES;
    this.maxRateLimitRetries = Math.max(0, Math.min(15, Math.floor(rawRateLimitRetries)));
    this.maxTotalDurationMs = Math.max(1_000, deps.maxTotalDurationMs ?? DEFAULT_MAX_TOTAL_DURATION_MS);
  }

  isConfigured(): boolean {
    return Boolean(this.config?.baseUrl && this.config.apiKey);
  }

  getDefaultModel(): string {
    return this.config?.model ?? '';
  }

  getFallbackModel(): string {
    return this.config?.fallbackModel?.trim() ?? '';
  }

  private async readSseStream(
    res: Response,
    timeoutMs: number,
    controller: AbortController,
    onTimedOut: () => void,
    expectedToolOutput?: LlmExpectedToolOutput,
    onTextDelta?: (deltaText: string, accumulatedPlainText: string) => void,
  ): Promise<{
    content: string;
    reasoningContent?: string;
    model?: string;
    usage?: LlmUsage;
    finishReason?: string;
  }> {
    const body = res.body;
    if (!body) {
      return { content: '' };
    }

    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    const idleTimeoutMs = Math.min(timeoutMs, DEFAULT_STREAM_IDLE_TIMEOUT_MS);
    const totalStreamTimeoutMs = Math.max(timeoutMs * 3, 180_000);

    let idleTimer: NodeJS.Timeout | undefined;
    const resetIdleTimer = (): void => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        onTimedOut();
        controller.abort();
      }, idleTimeoutMs);
    };

    const totalTimer = setTimeout(() => {
      onTimedOut();
      controller.abort();
    }, totalStreamTimeoutMs);

    const onControllerAbort = (): void => {
      void reader.cancel(controller.signal.reason).catch(() => undefined);
    };
    if (controller.signal.aborted) {
      onControllerAbort();
    } else {
      controller.signal.addEventListener('abort', onControllerAbort, { once: true });
    }

    const contentParts: string[] = [];
    let accumulatedPlainText = '';
    const reasoningParts: string[] = [];
    const toolCalls = new Map<number, AccumulatedToolCall>();
    let resolvedModel: string | undefined;
    let usage: LlmUsage | undefined;
    let finishReason: string | undefined;
    let lineBuffer = '';
    let doneSeen = false;

    const processLine = (rawLine: string): void => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.trim() || line.startsWith(':') || !line.startsWith('data:')) {
        return;
      }
      const payload = line.slice(5).trim();
      if (!payload) return;
      if (payload === '[DONE]') {
        doneSeen = true;
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;

      if (isRecord(parsed.error)) {
        const status = extractSseErrorStatus(parsed.error);
        throw new SseUpstreamError(status, JSON.stringify({ error: parsed.error }));
      }

      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        resolvedModel = parsed.model;
      }
      const frameUsage = extractUsage(parsed.usage);
      if (frameUsage) {
        usage = frameUsage;
      }

      const choices = parsed.choices;
      if (!Array.isArray(choices) || choices.length === 0) return;
      const first = choices[0];
      if (!isRecord(first)) return;

      if (typeof first.finish_reason === 'string' && first.finish_reason.trim()) {
        finishReason = first.finish_reason.trim();
      }

      if (isRecord(first.delta)) {
        const chunkText = extractTextFromContentField(first.delta.content);
        if (chunkText) {
          contentParts.push(chunkText);
          accumulatedPlainText += chunkText;
          onTextDelta?.(chunkText, accumulatedPlainText);
        }
        const chunkReasoning = extractReasoningFromMessageOrDelta(first.delta);
        if (chunkReasoning) {
          reasoningParts.push(chunkReasoning);
        }
        accumulateToolCallsFromRecord(first.delta, toolCalls);
      } else if (isRecord(first.message)) {
        const msgText = extractTextFromContentField(first.message.content);
        if (msgText) {
          contentParts.push(msgText);
        }
        const msgReasoning = extractReasoningFromMessageOrDelta(first.message);
        if (msgReasoning) {
          reasoningParts.push(msgReasoning);
        }
        accumulateToolCallsFromRecord(first.message, toolCalls);
      }
    };

    try {
      while (!doneSeen && !controller.signal.aborted) {
        resetIdleTimer();
        const { done, value } = await reader.read();
        if (controller.signal.aborted) {
          break;
        }
        if (done) break;
        if (value) {
          lineBuffer += decoder.decode(value, { stream: true });
          const lines = lineBuffer.split('\n');
          lineBuffer = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line);
            if (doneSeen || controller.signal.aborted) break;
          }
        }
      }
      if (!doneSeen && !controller.signal.aborted) {
        lineBuffer += decoder.decode();
        if (lineBuffer.trim()) {
          processLine(lineBuffer);
        }
      }
    } finally {
      controller.signal.removeEventListener('abort', onControllerAbort);
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
      }
      if (totalTimer !== undefined) {
        clearTimeout(totalTimer);
      }
      try {
        reader.releaseLock();
      } catch {
        // Stream reader may already be released or cancelled on abort
      }
    }

    if (controller.signal.aborted) {
      const abortErr = new Error('LLM SSE stream aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const resolved = resolveCompletionWithToolAndThought({
      plainContent: contentParts.join('').trim(),
      apiReasoning: reasoningParts.join('').trim(),
      toolCalls,
      expectedToolOutput,
    });
    return {
      content: resolved.content,
      ...(resolved.reasoningContent ? { reasoningContent: resolved.reasoningContent } : {}),
      model: resolvedModel,
      usage,
      finishReason,
    };
  }

  async chat(request: LlmChatRequest): Promise<LlmChatResponse> {
    if (!this.config || !this.config.baseUrl || !this.config.apiKey) {
      throw new LlmError({
        code: 'not_configured',
        attempts: 0,
        message: 'LLM_BASE_URL or LLM_API_KEY is not configured',
        userMessage: 'AI 功能尚未配置网关地址或密钥（`.env` 中的 `LLM_BASE_URL` / `LLM_API_KEY`）。',
      });
    }

    const model = request.model?.trim() || this.config.model;
    if (!model) {
      throw new LlmError({
        code: 'not_configured',
        attempts: 0,
        message: 'LLM model is not configured',
        userMessage: 'AI 模型尚未配置，请在 `.env` 设置 `LLM_MODEL` 或在后台指定模型。',
      });
    }

    if (request.signal?.aborted) {
      throw createAbortedLlmError(0);
    }

    const url = resolveChatCompletionsUrl(this.config.baseUrl);
    const apiKey = this.config.apiKey;
    const timeoutMs = request.timeoutMs ?? this.config.timeoutMs;
    const effectiveMaxRetries =
      request.maxRetries !== undefined
        ? Math.max(0, Math.min(this.maxRetries, Math.floor(request.maxRetries)))
        : this.maxRetries;
    const effectiveRateLimitCap = Math.min(effectiveMaxRetries, this.maxRateLimitRetries);
    const effectiveRefusalCap = Math.min(
      effectiveMaxRetries,
      Math.max(0, Math.floor(request.maxRefusalRetries ?? 0)),
    );
    const useStream = request.stream ?? true;
    let refusalRetriesUsed = 0;
    let thoughtSigFallbackUsed = false;
    let pendingThoughtSigOverride: LlmChatRequestOverride | undefined;
    let accumulatedUsage: LlmUsage | undefined;
    let emittedDeltaInPreviousAttempt = false;

    const callerSignal = request.signal;
    const abortAwareSleepFn = callerSignal
      ? (ms: number): Promise<void> => {
          if (callerSignal.aborted) {
            return Promise.resolve();
          }
          if (this.sleepFn === sleep) {
            return new Promise<void>((resolve) => {
              const onAbort = (): void => {
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(() => {
                callerSignal.removeEventListener('abort', onAbort);
                resolve();
              }, ms);
              callerSignal.addEventListener('abort', onAbort, { once: true });
            });
          }
          return new Promise<void>((resolve, reject) => {
            const onAbort = (): void => {
              resolve();
            };
            callerSignal.addEventListener('abort', onAbort, { once: true });
            this.sleepFn(ms).then(
              () => {
                callerSignal.removeEventListener('abort', onAbort);
                resolve();
              },
              (err: unknown) => {
                callerSignal.removeEventListener('abort', onAbort);
                reject(err);
              },
            );
          });
        }
      : this.sleepFn;

    return runGatewayRetryLoop<LlmChatResponse>(
      {
        maxRetries: effectiveMaxRetries,
        maxRateLimitRetries: effectiveRateLimitCap,
        retryDelaysMs: DEFAULT_RETRY_DELAYS_MS,
        maxTotalDurationMs: this.maxTotalDurationMs,
        sleepFn: abortAwareSleepFn,
        nowFn: this.nowFn,
      },
      async ({ attempt }): Promise<GatewayAttemptOutcome<LlmChatResponse>> => {
        if (callerSignal?.aborted) {
          return {
            kind: 'fail',
            error: createAbortedLlmError(Math.max(0, attempt - 1), accumulatedUsage),
          };
        }

        if (attempt > 1 && emittedDeltaInPreviousAttempt) {
          emittedDeltaInPreviousAttempt = false;
          request.onStreamReset?.();
        }

        const retryOverride =
          pendingThoughtSigOverride !== undefined
            ? pendingThoughtSigOverride
            : refusalRetriesUsed > 0 && request.buildRefusalRetryOverride
              ? await request.buildRefusalRetryOverride(refusalRetriesUsed)
              : undefined;
        if (callerSignal?.aborted) {
          return {
            kind: 'fail',
            error: createAbortedLlmError(Math.max(0, attempt - 1), accumulatedUsage),
          };
        }

        const controller = new AbortController();
        let timedOut = false;
        let callerAborted = false;
        const onCallerAbort = (): void => {
          callerAborted = true;
          controller.abort(callerSignal?.reason);
        };
        if (callerSignal) {
          if (callerSignal.aborted) {
            callerAborted = true;
            controller.abort(callerSignal.reason);
          } else {
            callerSignal.addEventListener('abort', onCallerAbort, { once: true });
          }
        }

        let ttfbTimer: NodeJS.Timeout | undefined = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);

        try {
          const activeMessages =
            retryOverride?.messages ??
            (refusalRetriesUsed > 0 && request.refusalRetryMessages
              ? request.refusalRetryMessages
              : request.messages);
          const activeTools =
            retryOverride && 'tools' in retryOverride ? retryOverride.tools : request.tools;
          const activeToolChoice =
            retryOverride && 'toolChoice' in retryOverride
              ? retryOverride.toolChoice
              : request.toolChoice;
          const activeUser =
            retryOverride && 'user' in retryOverride ? retryOverride.user : request.user;
          const activeOmitSampling = Boolean(
            retryOverride && 'omitSamplingParams' in retryOverride
              ? retryOverride.omitSamplingParams
              : request.omitSamplingParams,
          );
          const activeExpectedTool =
            retryOverride && 'expectedToolOutput' in retryOverride
              ? retryOverride.expectedToolOutput
              : request.expectedToolOutput;
          const activeTransformOutput =
            retryOverride && 'transformOutputText' in retryOverride
              ? retryOverride.transformOutputText
              : request.transformOutputText;
          const activeFetchWrapper =
            retryOverride && 'transportFetchWrapper' in retryOverride
              ? retryOverride.transportFetchWrapper
              : request.transportFetchWrapper;
          const attemptFetch = activeFetchWrapper ? activeFetchWrapper(this.fetchFn) : this.fetchFn;

          const res = await attemptFetch(url, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model,
              stream: useStream,
              messages: activeMessages,
              ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
              ...(!activeOmitSampling && request.temperature !== undefined
                ? { temperature: request.temperature }
                : {}),
              ...(!activeOmitSampling && request.topP !== undefined ? { top_p: request.topP } : {}),
              ...(!activeOmitSampling && request.frequencyPenalty !== undefined
                ? { frequency_penalty: request.frequencyPenalty }
                : {}),
              ...(!activeOmitSampling && request.presencePenalty !== undefined
                ? { presence_penalty: request.presencePenalty }
                : {}),
              ...(activeUser ? { user: activeUser } : {}),
              ...(activeTools && activeTools.length > 0 ? { tools: activeTools } : {}),
              ...(activeTools && activeTools.length > 0 && activeToolChoice !== undefined
                ? { tool_choice: activeToolChoice }
                : {}),
            }),
            signal: controller.signal,
          });

          clearTimeout(ttfbTimer);
          ttfbTimer = undefined;

          if (callerAborted || callerSignal?.aborted) {
            return { kind: 'fail', error: createAbortedLlmError(attempt, accumulatedUsage) };
          }

          if (!res.ok) {
            const bodyText = await res.text().catch(() => '');
            if (callerAborted || callerSignal?.aborted) {
              return { kind: 'fail', error: createAbortedLlmError(attempt, accumulatedUsage) };
            }
            const httpErr = mapHttpError(res.status, bodyText, attempt, accumulatedUsage);
            if (
              !thoughtSigFallbackUsed &&
              request.buildThoughtSignatureFallbackOverride &&
              isThoughtSignatureBadRequest(res.status, bodyText)
            ) {
              thoughtSigFallbackUsed = true;
              const fallbackOverride = await request.buildThoughtSignatureFallbackOverride();
              if (fallbackOverride) {
                pendingThoughtSigOverride = fallbackOverride;
                return {
                  kind: 'retry',
                  maxDelayMs: 50,
                  lastError: httpErr,
                };
              }
            }
            if (isRetryableGatewayStatus(res.status, bodyText)) {
              const isRateLimit = res.status === 429;
              const retryAfterMs = isRateLimit
                ? parseRetryAfterHeaderMs(res.headers.get('retry-after'), this.nowFn())
                : null;
              return {
                kind: 'retry',
                isRateLimit,
                retryAfterMs,
                lastError: httpErr,
              };
            }
            return { kind: 'fail', error: httpErr };
          }

          const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
          let extracted: {
            content: string;
            reasoningContent?: string;
            model?: string;
            usage?: LlmUsage;
            finishReason?: string;
          };
          if (contentType.includes('text/event-stream') && res.body) {
            const streamDeltaCallback =
              !activeExpectedTool && !activeTransformOutput && request.onStreamTextDelta
                ? (deltaText: string, accumulatedPlainText: string): void => {
                    emittedDeltaInPreviousAttempt = true;
                    request.onStreamTextDelta?.(deltaText, accumulatedPlainText);
                  }
                : undefined;
            extracted = await this.readSseStream(
              res,
              timeoutMs,
              controller,
              () => {
                timedOut = true;
              },
              activeExpectedTool,
              streamDeltaCallback,
            );
          } else {
            const bodyTimer = setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, Math.min(timeoutMs, DEFAULT_STREAM_IDLE_TIMEOUT_MS));
            try {
              const json: unknown = await res.json();
              extracted = extractResponseContent(json, activeExpectedTool);
            } finally {
              clearTimeout(bodyTimer);
            }
          }

          if (callerAborted || callerSignal?.aborted) {
            return { kind: 'fail', error: createAbortedLlmError(attempt, accumulatedUsage) };
          }

          if (extracted.content && activeTransformOutput) {
            extracted = {
              ...extracted,
              content: activeTransformOutput(extracted.content).trim(),
            };
          }

          accumulatedUsage = mergeLlmUsage(accumulatedUsage, extracted.usage);

          const isValid =
            Boolean(extracted.content) &&
            (!request.validateContent || request.validateContent(extracted.content));
          if (!isValid) {
            const finishPart = extracted.finishReason
              ? ` (finish_reason=${extracted.finishReason})`
              : '';
            return {
              kind: 'retry',
              maxDelayMs: EMPTY_RESPONSE_MAX_DELAY_MS,
              lastError: new LlmError({
                code: 'empty_response',
                status: res.status,
                attempts: attempt,
                ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
                message: extracted.content
                  ? `LLM returned empty content after CoT/output validation${finishPart}`
                  : `LLM returned empty content${finishPart}`,
                userMessage: 'AI 返回了空内容，已自动重试仍为空，请换个问法或稍后再试。',
              }),
            };
          }

          if (request.isRefusalContent && request.isRefusalContent(extracted.content)) {
            const refusalErr = new LlmError({
              code: 'content_refusal',
              status: res.status,
              attempts: attempt,
              ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
              message: `LLM returned safety policy refusal: ${extracted.content.slice(0, 200)}`,
              userMessage: 'AI 触发了上游内容安全拦截，主备模型均无法生成回复，请换个表达方式再试。',
            });
            if (refusalRetriesUsed < effectiveRefusalCap) {
              refusalRetriesUsed += 1;
              pendingThoughtSigOverride = undefined;
              return {
                kind: 'retry',
                maxDelayMs: EMPTY_RESPONSE_MAX_DELAY_MS,
                lastError: refusalErr,
              };
            }
            return { kind: 'fail', error: refusalErr };
          }

          return {
            kind: 'ok',
            value: {
              content: extracted.content,
              ...(extracted.reasoningContent ? { reasoningContent: extracted.reasoningContent } : {}),
              model: resolveReturnedModelName(model, extracted.model),
              attempts: attempt,
              ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
            },
          };
        } catch (err) {
          if (callerAborted || callerSignal?.aborted) {
            return { kind: 'fail', error: createAbortedLlmError(attempt, accumulatedUsage) };
          }
          if (err instanceof LlmError) {
            return { kind: 'fail', error: err };
          }
          if (err instanceof SseUpstreamError) {
            const sseErr = mapHttpError(err.status, err.bodyText, attempt, accumulatedUsage);
            if (
              !thoughtSigFallbackUsed &&
              request.buildThoughtSignatureFallbackOverride &&
              isThoughtSignatureBadRequest(err.status, err.bodyText)
            ) {
              thoughtSigFallbackUsed = true;
              const fallbackOverride = await request.buildThoughtSignatureFallbackOverride();
              if (fallbackOverride) {
                pendingThoughtSigOverride = fallbackOverride;
                return {
                  kind: 'retry',
                  maxDelayMs: 50,
                  lastError: sseErr,
                };
              }
            }
            if (isRetryableGatewayStatus(err.status, err.bodyText)) {
              return {
                kind: 'retry',
                isRateLimit: err.status === 429,
                lastError: sseErr,
              };
            }
            return { kind: 'fail', error: sseErr };
          }

          const isTimedOut = timedOut || isTimeoutError(err);
          if (isTimedOut) {
            return {
              kind: 'retry',
              lastError: new LlmError({
                code: 'timeout',
                attempts: attempt,
                ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
                message: `LLM request timed out after ${timeoutMs}ms`,
                userMessage: 'AI 响应超时，已自动重试仍未完成，请稍后再试。',
              }),
            };
          }
          const detail = err instanceof Error ? err.message : String(err);
          return {
            kind: 'retry',
            lastError: new LlmError({
              code: 'network_error',
              attempts: attempt,
              ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
              message: `LLM network error: ${detail}`,
              userMessage: '连接 AI 网关失败（网络波动或服务暂不可达），请稍后再试。',
            }),
          };
        } finally {
          if (ttfbTimer !== undefined) {
            clearTimeout(ttfbTimer);
          }
          if (callerSignal) {
            callerSignal.removeEventListener('abort', onCallerAbort);
          }
        }
      },
    );
  }
}
