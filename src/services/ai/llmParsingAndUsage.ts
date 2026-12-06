import { isRecord } from '../../utils/common.js';

export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

export function extractUsage(rawUsage: unknown): LlmUsage | undefined {
  if (!isRecord(rawUsage)) return undefined;

  const promptTokens =
    readNonNegativeInt(rawUsage.prompt_tokens) ?? readNonNegativeInt(rawUsage.input_tokens);
  const rawCompletionTokens =
    readNonNegativeInt(rawUsage.completion_tokens) ?? readNonNegativeInt(rawUsage.output_tokens);
  const rawTotalTokens = readNonNegativeInt(rawUsage.total_tokens);

  const compDetails = isRecord(rawUsage.completion_tokens_details)
    ? rawUsage.completion_tokens_details
    : isRecord(rawUsage.output_tokens_details)
      ? rawUsage.output_tokens_details
      : undefined;
  const explicitReasoning =
    (compDetails ? readNonNegativeInt(compDetails.reasoning_tokens) : undefined) ??
    readNonNegativeInt(rawUsage.thoughts_token_count);

  let completionTokens = rawCompletionTokens;
  let reasoningTokens = explicitReasoning;

  // If an upstream reports visible completion_tokens separately from total_tokens
  // (e.g. total = prompt + visible_completion + thoughts), lift completionTokens
  // so billed thinking tokens are never dropped.
  if (
    promptTokens !== undefined &&
    rawCompletionTokens !== undefined &&
    rawTotalTokens !== undefined &&
    rawTotalTokens > promptTokens + rawCompletionTokens
  ) {
    const inferredReasoning = rawTotalTokens - promptTokens - rawCompletionTokens;
    completionTokens = rawTotalTokens - promptTokens;
    if (reasoningTokens === undefined) {
      reasoningTokens = inferredReasoning;
    }
  }

  const totalTokens =
    rawTotalTokens ??
    (promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    reasoningTokens === undefined
  ) {
    return undefined;
  }

  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined && reasoningTokens > 0 ? { reasoningTokens } : {}),
  };
}

export function mergeLlmUsage(a?: LlmUsage, b?: LlmUsage): LlmUsage | undefined {
  if (!a && !b) return undefined;
  if (!a) return { ...b };
  if (!b) return { ...a };

  const hasPrompt = a.promptTokens !== undefined || b.promptTokens !== undefined;
  const hasCompletion = a.completionTokens !== undefined || b.completionTokens !== undefined;
  const hasTotal = a.totalTokens !== undefined || b.totalTokens !== undefined;
  const hasReasoning = a.reasoningTokens !== undefined || b.reasoningTokens !== undefined;

  const promptTokens = hasPrompt ? (a.promptTokens ?? 0) + (b.promptTokens ?? 0) : undefined;
  const completionTokens = hasCompletion
    ? (a.completionTokens ?? 0) + (b.completionTokens ?? 0)
    : undefined;
  const totalTokens = hasTotal
    ? (a.totalTokens ?? (a.promptTokens ?? 0) + (a.completionTokens ?? 0)) +
      (b.totalTokens ?? (b.promptTokens ?? 0) + (b.completionTokens ?? 0))
    : promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined;
  const reasoningTokens = hasReasoning
    ? (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0)
    : undefined;

  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined && reasoningTokens > 0 ? { reasoningTokens } : {}),
  };
}

export function resolveReturnedModelName(requestedModel: string, upstreamModel?: string): string {
  const reqTrimmed = requestedModel.trim();
  const upTrimmed = upstreamModel?.trim();
  if (!upTrimmed) return reqTrimmed;
  const slashIdx = reqTrimmed.indexOf('/');
  if (slashIdx > 0 && reqTrimmed.slice(slashIdx + 1) === upTrimmed) {
    return reqTrimmed;
  }
  return upTrimmed;
}

export function extractTextFromContentField(rawContent: unknown): string {
  if (typeof rawContent === 'string') {
    return rawContent;
  }
  if (Array.isArray(rawContent)) {
    const texts: string[] = [];
    for (const part of rawContent) {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        texts.push(part.text);
      }
    }
    return texts.join('');
  }
  return '';
}

function extractReasoningTextValue(raw: unknown): string {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (isRecord(item)) {
        if (typeof item.text === 'string') {
          parts.push(item.text);
        } else if (typeof item.thinking === 'string') {
          parts.push(item.thinking);
        } else if (typeof item.reasoning === 'string') {
          parts.push(item.reasoning);
        }
      }
    }
    return parts.join('');
  }
  return '';
}

export function extractReasoningFromMessageOrDelta(record: Record<string, unknown>): string {
  const fromReasoningContent = extractReasoningTextValue(record.reasoning_content);
  if (fromReasoningContent) {
    return fromReasoningContent;
  }
  const fromReasoning = extractReasoningTextValue(record.reasoning);
  if (fromReasoning) {
    return fromReasoning;
  }
  if (Array.isArray(record.content)) {
    const thoughtParts: string[] = [];
    for (const part of record.content) {
      if (!isRecord(part)) continue;
      if (part.type === 'thinking' && typeof part.thinking === 'string') {
        thoughtParts.push(part.thinking);
      } else if (part.type === 'reasoning') {
        if (typeof part.text === 'string') {
          thoughtParts.push(part.text);
        } else if (typeof part.reasoning === 'string') {
          thoughtParts.push(part.reasoning);
        }
      }
    }
    return thoughtParts.join('');
  }
  return '';
}

export interface AccumulatedToolCall {
  name: string;
  arguments: string;
}

export function accumulateToolCallsFromRecord(
  record: Record<string, unknown>,
  acc: Map<number, AccumulatedToolCall>,
): void {
  const rawCalls = record.tool_calls;
  if (!Array.isArray(rawCalls)) return;
  for (let i = 0; i < rawCalls.length; i++) {
    const item = rawCalls[i];
    if (!isRecord(item)) continue;
    const idx =
      typeof item.index === 'number' && Number.isInteger(item.index) && item.index >= 0
        ? item.index
        : i;
    const existing = acc.get(idx) ?? { name: '', arguments: '' };
    const fn = isRecord(item.function) ? item.function : undefined;
    if (fn) {
      if (typeof fn.name === 'string' && fn.name.trim()) {
        existing.name = fn.name.trim();
      }
      if (typeof fn.arguments === 'string' && fn.arguments) {
        existing.arguments += fn.arguments;
      }
    }
    acc.set(idx, existing);
  }
}

export function extractToolResponseArgument(rawArgs: string, fieldName: string): string | null {
  const trimmed = rawArgs.trim();
  if (!trimmed) return null;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed) && typeof parsed[fieldName] === 'string') {
      return parsed[fieldName];
    }
  } catch {
    // Fall back to incremental/truncated JSON string scanner below
  }

  const keyPattern = new RegExp(`"${fieldName.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}"\\s*:\\s*"`);
  const match = keyPattern.exec(trimmed);
  if (!match) return null;

  let pos = match.index + match[0].length;
  let out = '';
  while (pos < trimmed.length) {
    const ch = trimmed[pos]!;
    if (ch === '"') {
      break;
    }
    if (ch === '\\') {
      pos += 1;
      if (pos >= trimmed.length) break;
      const esc = trimmed[pos]!;
      if (esc === 'n') out += '\n';
      else if (esc === 'r') out += '\r';
      else if (esc === 't') out += '\t';
      else if (esc === 'b') out += '\b';
      else if (esc === 'f') out += '\f';
      else if (esc === '"' || esc === '\\' || esc === '/') out += esc;
      else if (esc === 'u' && pos + 4 < trimmed.length) {
        const hex = trimmed.slice(pos + 1, pos + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          pos += 4;
        } else {
          out += esc;
        }
      } else {
        out += esc;
      }
    } else {
      out += ch;
    }
    pos += 1;
  }

  return out || null;
}

const LEADING_ENG_THOUGHT_HEADING_RE = /^\*\*[A-Z][A-Za-z0-9 &/'’-]{1,76}\*\*\s*\n/;
const CJK_MAIN_PROSE_RE = /[\u4e00-\u9fff]/;

/**
 * Splits gateway-leaked English Gemini thought summaries (`**Heading**\n\nEnglish paragraph...`)
 * from trailing Chinese reply/refusal prose when a reverse proxy emits thought parts inside `delta.content`.
 */
export function splitLeakedEnglishThoughtPrefix(rawText: string): {
  extractedThought: string;
  remainingText: string;
} {
  const trimmed = rawText.trim();
  if (!LEADING_ENG_THOUGHT_HEADING_RE.test(trimmed)) {
    return { extractedThought: '', remainingText: trimmed };
  }

  const blocks = trimmed.split(/\n{2,}/);
  const thoughtBlocks: string[] = [];
  let idx = 0;
  while (idx < blocks.length) {
    const blk = blocks[idx]!.trim();
    if (!blk) {
      idx += 1;
      continue;
    }
    const isHeading = /^\*\*[A-Z][A-Za-z0-9 &/'’-]{1,76}\*\*$/.test(blk);
    if (isHeading) {
      thoughtBlocks.push(blk);
      idx += 1;
      continue;
    }
    // English reasoning paragraph: mostly ASCII, may quote a few short Chinese tokens in quotes,
    // whereas real Chinese reply starts directly without English meta-narration.
    const cjkChars = (blk.match(/[\u4e00-\u9fff]/g) ?? []).length;
    const latinWords = (blk.match(/\b[A-Za-z]{2,}\b/g) ?? []).length;
    if (thoughtBlocks.length > 0 && latinWords >= 6 && cjkChars < latinWords * 2) {
      thoughtBlocks.push(blk);
      idx += 1;
      continue;
    }
    break;
  }

  const remaining = blocks.slice(idx).join('\n\n').trim();
  if (!remaining || !CJK_MAIN_PROSE_RE.test(remaining)) {
    return { extractedThought: '', remainingText: trimmed };
  }
  return {
    extractedThought: thoughtBlocks.join('\n\n').trim(),
    remainingText: remaining,
  };
}

export function resolveCompletionWithToolAndThought(params: {
  plainContent: string;
  apiReasoning: string;
  toolCalls: ReadonlyMap<number, AccumulatedToolCall>;
  expectedToolOutput?: { toolName: string; argumentField: string };
}): { content: string; reasoningContent?: string } {
  const { plainContent, apiReasoning, toolCalls, expectedToolOutput } = params;
  const reasoningSegments: string[] = [];
  if (apiReasoning.trim()) {
    reasoningSegments.push(apiReasoning.trim());
  }

  if (expectedToolOutput) {
    for (const call of toolCalls.values()) {
      if (
        (!call.name || call.name === expectedToolOutput.toolName) &&
        call.arguments.trim()
      ) {
        const extractedArg = extractToolResponseArgument(
          call.arguments,
          expectedToolOutput.argumentField,
        );
        if (extractedArg && extractedArg.trim()) {
          if (plainContent.trim()) {
            reasoningSegments.push(plainContent.trim());
          }
          const mergedReasoning = reasoningSegments.join('\n\n').trim();
          return {
            content: extractedArg.trim(),
            ...(mergedReasoning ? { reasoningContent: mergedReasoning } : {}),
          };
        }
      }
    }
  }

  const split = splitLeakedEnglishThoughtPrefix(plainContent);
  if (split.extractedThought) {
    reasoningSegments.push(split.extractedThought);
  }
  const mergedReasoning = reasoningSegments.join('\n\n').trim();
  return {
    content: split.remainingText,
    ...(mergedReasoning ? { reasoningContent: mergedReasoning } : {}),
  };
}

export function extractResponseContent(
  data: unknown,
  expectedToolOutput?: { toolName: string; argumentField: string },
): {
  content: string;
  reasoningContent?: string;
  model?: string;
  usage?: LlmUsage;
  finishReason?: string;
} {
  if (!isRecord(data)) {
    return { content: '' };
  }

  const model = typeof data.model === 'string' ? data.model : undefined;
  const usage = extractUsage(data.usage);

  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { content: '', model, usage };
  }

  const first = choices[0];
  if (!isRecord(first)) {
    return { content: '', model, usage };
  }

  const finishReason =
    typeof first.finish_reason === 'string' && first.finish_reason.trim()
      ? first.finish_reason.trim()
      : undefined;

  const msg = first.message;
  if (!isRecord(msg)) {
    return { content: '', model, usage, finishReason };
  }

  const text = extractTextFromContentField(msg.content).trim();
  const reasoning = extractReasoningFromMessageOrDelta(msg).trim();
  const toolCalls = new Map<number, AccumulatedToolCall>();
  accumulateToolCallsFromRecord(msg, toolCalls);
  const resolved = resolveCompletionWithToolAndThought({
    plainContent: text,
    apiReasoning: reasoning,
    toolCalls,
    expectedToolOutput,
  });

  return {
    content: resolved.content,
    ...(resolved.reasoningContent ? { reasoningContent: resolved.reasoningContent } : {}),
    model,
    usage,
    finishReason,
  };
}

export function isContextTooLong(status: number, bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  return (
    status === 413 ||
    (status === 400 &&
      (lower.includes('context_length') ||
        lower.includes('maximum context') ||
        lower.includes('too many tokens') ||
        lower.includes('token limit')))
  );
}

export function extractSseErrorStatus(errObj: Record<string, unknown>): number {
  if (typeof errObj.status === 'number' && Number.isFinite(errObj.status)) {
    return errObj.status;
  }
  if (typeof errObj.status_code === 'number' && Number.isFinite(errObj.status_code)) {
    return errObj.status_code;
  }
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const httpMatch = /HTTP\s+(\d{3})/i.exec(msg);
  if (httpMatch?.[1]) {
    const parsed = Number(httpMatch[1]);
    if (Number.isFinite(parsed) && parsed >= 400 && parsed <= 599) {
      return parsed;
    }
  }
  const combined = `${code} ${msg}`.toLowerCase();
  if (combined.includes('rate_limit') || combined.includes('too many requests') || combined.includes('429')) {
    return 429;
  }
  return 502;
}
