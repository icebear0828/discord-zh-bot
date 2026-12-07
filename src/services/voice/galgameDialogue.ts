import type { DialogueExtractorRuntimeConfig } from './voiceConfigStore.js';

const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g;
const CAMERA_FOOTNOTE_RE = /\*?[（(]\s*📷[\s\S]*?[）)]\*?/g;
const CONTROL_TAG_RE = /\[(?:SELFIE|MEMORY):[^\]]*\]/gi;
const URL_RE = /https?:\/\/[^\s)）>」』”"]+/gi;
const DISCORD_CUSTOM_EMOJI_RE = /<a?:[a-zA-Z0-9_]{1,64}:\d+>/g;
const DISCORD_ENTITY_TAG_RE = /<(?:@!?|@&|#)\d+>/g;
const SPEAKABLE_CONTENT_RE = /[\p{L}\p{N}]/u;
const CLAUSE_BREAK_CHARS = new Set(['，', ',', '；', ';', '：', ':', '、']);
const STRONG_TERMINATOR_CHARS = new Set(['。', '！', '？', '!', '?']);
const ENDING_PUNCTUATION_RE = /[。！？!?，,；;：:、….~～—]$/;

interface DelimiterPair {
  readonly open: string;
  readonly close: string;
}

interface ParsedQuoteSegment {
  readonly text: string;
  readonly closed: boolean;
}

function unescapeRegexLiteralChar(token: string): string {
  return token.startsWith('\\') && token.length === 2 ? token[1]! : token;
}

/**
 * Derives delimiter pairs (e.g. ['*', '*'], ['（', '）'], ['(', ')']) from
 * configured narrationPatterns regex strings so incremental scanning stays
 * strictly config-driven with zero hardcoded narration syntax.
 */
function extractNarrationDelimiterPairs(patterns: readonly string[]): DelimiterPair[] {
  const pairs: DelimiterPair[] = [];
  const simplePairRe = /^(\\.|[^\\[\]()+*?^$.|])\[\^[^\]]+\][+*?](\\.|[^\\[\]()+*?^$.|])$/;
  for (const raw of patterns) {
    const match = raw.match(simplePairRe);
    if (!match?.[1] || !match[2]) continue;
    const open = unescapeRegexLiteralChar(match[1]);
    const close = unescapeRegexLiteralChar(match[2]);
    if (open && close) {
      pairs.push({ open, close });
    }
  }
  return pairs;
}

export function sanitizeForVoiceDialogue(text: string): string {
  if (!text) return '';
  return text
    .replace(FENCED_CODE_BLOCK_RE, '')
    .replace(CAMERA_FOOTNOTE_RE, '')
    .replace(CONTROL_TAG_RE, '')
    .replace(URL_RE, '')
    .replace(DISCORD_CUSTOM_EMOJI_RE, '')
    .replace(DISCORD_ENTITY_TAG_RE, '');
}

function normalizeSpokenFragment(raw: string): string {
  return raw
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([，。！？；：、,.!?;:])/g, '$1')
    .replace(/([，,、；;：:])(?:\s*[，,、；;：:])+/g, '$1')
    .replace(/^[，,、；;：:\s]+/, '')
    .trim();
}

function hasSpeakableContent(text: string): boolean {
  return SPEAKABLE_CONTENT_RE.test(text);
}

function stripNarrationBlocks(text: string, patterns: readonly string[]): string {
  let out = text;
  for (const pattern of patterns) {
    if (!pattern) continue;
    try {
      const re = new RegExp(pattern, 'g');
      out = out.replace(re, '');
    } catch {
      // Ignore malformed pattern at runtime
    }
  }
  return out;
}

function startsWithAt(text: string, index: number, needle: string): boolean {
  return needle.length > 0 && text.startsWith(needle, index);
}

function findMatchingQuotePair(
  text: string,
  index: number,
  quotePairs: ReadonlyArray<readonly [string, string]>,
): readonly [string, string] | null {
  for (const pair of quotePairs) {
    if (startsWithAt(text, index, pair[0])) {
      return pair;
    }
  }
  return null;
}

function findMatchingNarrationPair(
  text: string,
  index: number,
  narrationPairs: readonly DelimiterPair[],
): DelimiterPair | null {
  for (const pair of narrationPairs) {
    if (startsWithAt(text, index, pair.open)) {
      return pair;
    }
  }
  return null;
}

function extractQuotedSpansFromCleanText(
  withoutNarration: string,
  quotePairs: ReadonlyArray<readonly [string, string]>,
): ParsedQuoteSegment[] {
  const segments: ParsedQuoteSegment[] = [];
  let i = 0;

  while (i < withoutNarration.length) {
    const pair = findMatchingQuotePair(withoutNarration, i, quotePairs);
    if (!pair) {
      i++;
      continue;
    }
    const [open, close] = pair;
    const contentStart = i + open.length;
    let closeIdx = -1;
    let search = contentStart;
    while (search < withoutNarration.length) {
      if (withoutNarration[search] === '\\' && open === close) {
        search += 2;
        continue;
      }
      if (startsWithAt(withoutNarration, search, close)) {
        closeIdx = search;
        break;
      }
      search++;
    }

    if (closeIdx >= 0) {
      const inner = normalizeSpokenFragment(withoutNarration.slice(contentStart, closeIdx));
      if (inner && hasSpeakableContent(inner)) {
        segments.push({ text: inner, closed: true });
      }
      i = closeIdx + close.length;
    } else {
      // Unclosed trailing quote in truncated final reply
      const inner = normalizeSpokenFragment(withoutNarration.slice(contentStart));
      if (inner && hasSpeakableContent(inner)) {
        segments.push({ text: inner, closed: true });
      }
      break;
    }
  }

  return segments;
}

function splitTerminatedPieces(
  text: string,
  closed: boolean,
): { readonly terminated: readonly string[]; readonly openTail: string } {
  const terminated: string[] = [];
  let start = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\n') {
      const piece = normalizeSpokenFragment(text.slice(start, i));
      if (piece) terminated.push(piece);
      while (i < text.length && text[i] === '\n') i++;
      start = i;
      continue;
    }

    if (STRONG_TERMINATOR_CHARS.has(ch)) {
      let end = i + 1;
      while (end < text.length && STRONG_TERMINATOR_CHARS.has(text[end]!)) {
        end++;
      }
      const piece = normalizeSpokenFragment(text.slice(start, end));
      if (piece) terminated.push(piece);
      i = end;
      start = end;
      continue;
    }

    if (ch === '…') {
      let end = i + 1;
      while (end < text.length && text[end] === '…') {
        end++;
      }
      const ellipsisLen = end - i;
      // Hold a single trailing '…' when streaming in case the second '…' of '……' hasn't arrived yet.
      if (!closed && end === text.length && ellipsisLen === 1) {
        break;
      }
      if (ellipsisLen >= 2) {
        const piece = normalizeSpokenFragment(text.slice(start, end));
        if (piece) terminated.push(piece);
        i = end;
        start = end;
        continue;
      }
      i = end;
      continue;
    }

    i++;
  }

  const tail = normalizeSpokenFragment(text.slice(start));
  if (closed) {
    if (tail) terminated.push(tail);
    return { terminated, openTail: '' };
  }
  return { terminated, openTail: tail };
}

function splitAtFirstChunkBoundary(
  text: string,
  minSentenceChars: number,
  firstChunkMaxChars: number,
  allowHardSplit: boolean,
): { readonly head: string; readonly rest: string } | null {
  if (text.length <= firstChunkMaxChars) {
    return null;
  }

  let bestClauseEnd = -1;
  const upper = Math.min(text.length, firstChunkMaxChars);
  for (let i = upper - 1; i >= minSentenceChars - 1; i--) {
    if (CLAUSE_BREAK_CHARS.has(text[i]!)) {
      bestClauseEnd = i + 1;
      break;
    }
  }

  if (bestClauseEnd > 0) {
    return {
      head: text.slice(0, bestClauseEnd).trim(),
      rest: text.slice(bestClauseEnd).trimStart(),
    };
  }

  if (allowHardSplit) {
    return {
      head: text.slice(0, firstChunkMaxChars).trim(),
      rest: text.slice(firstChunkMaxChars).trimStart(),
    };
  }

  return null;
}

function truncateToCharBudget(text: string, budget: number, minSentenceChars: number): string {
  if (budget <= 0) return '';
  if (text.length <= budget) return text;
  const sliced = text.slice(0, budget);
  for (let i = sliced.length - 1; i >= Math.min(minSentenceChars - 1, sliced.length - 1); i--) {
    const ch = sliced[i]!;
    if (STRONG_TERMINATOR_CHARS.has(ch) || CLAUSE_BREAK_CHARS.has(ch)) {
      const candidate = sliced.slice(0, i + 1).trim();
      if (candidate.length >= minSentenceChars) {
        return candidate;
      }
      break;
    }
  }
  return sliced.trim();
}

function chunkSpokenSegments(
  segments: readonly ParsedQuoteSegment[],
  cfg: DialogueExtractorRuntimeConfig,
  maxCharsPerTurn: number,
  isFinal: boolean,
): string[] {
  if (maxCharsPerTurn <= 0 || segments.length === 0) {
    return [];
  }

  const emitted: string[] = [];
  let emittedChars = 0;
  let budgetExhausted = false;
  let pending = '';

  const emitChunk = (raw: string): void => {
    if (budgetExhausted) return;
    const chunk = normalizeSpokenFragment(raw);
    if (!chunk || !hasSpeakableContent(chunk)) return;
    const remaining = maxCharsPerTurn - emittedChars;
    if (remaining <= 0) {
      budgetExhausted = true;
      return;
    }
    if (chunk.length > remaining) {
      const truncated = truncateToCharBudget(chunk, remaining, cfg.minSentenceChars);
      if (truncated && hasSpeakableContent(truncated)) {
        emitted.push(truncated);
        emittedChars += truncated.length;
      }
      budgetExhausted = true;
      return;
    }
    emitted.push(chunk);
    emittedChars += chunk.length;
    if (emittedChars >= maxCharsPerTurn) {
      budgetExhausted = true;
    }
  };

  const flushLongFirstPending = (allowHardSplit: boolean): void => {
    while (!budgetExhausted && emitted.length === 0 && pending.length > cfg.firstChunkMaxChars) {
      const split = splitAtFirstChunkBoundary(
        pending,
        cfg.minSentenceChars,
        cfg.firstChunkMaxChars,
        allowHardSplit,
      );
      if (!split) break;
      emitChunk(split.head);
      pending = split.rest;
    }
  };

  for (let segIdx = 0; segIdx < segments.length && !budgetExhausted; segIdx++) {
    const seg = segments[segIdx]!;
    const { terminated, openTail } = splitTerminatedPieces(seg.text, seg.closed);

    for (let pieceIdx = 0; pieceIdx < terminated.length && !budgetExhausted; pieceIdx++) {
      const piece = terminated[pieceIdx]!;
      if (!piece) continue;
      if (pending) {
        const needsJoiner = pieceIdx === 0 && !ENDING_PUNCTUATION_RE.test(pending);
        pending = needsJoiner ? `${pending}，${piece}` : `${pending}${piece}`;
      } else {
        pending = piece;
      }

      flushLongFirstPending(true);
      if (!budgetExhausted && pending.length >= cfg.minSentenceChars) {
        emitChunk(pending);
        pending = '';
      }
    }

    if (!seg.closed && openTail && !budgetExhausted && emitted.length === 0) {
      const combined = pending
        ? ENDING_PUNCTUATION_RE.test(pending)
          ? `${pending}${openTail}`
          : `${pending}，${openTail}`
        : openTail;
      const split = splitAtFirstChunkBoundary(
        combined,
        cfg.minSentenceChars,
        cfg.firstChunkMaxChars,
        false,
      );
      if (split) {
        emitChunk(split.head);
        pending = '';
      }
    }
  }

  if (isFinal && !budgetExhausted && pending) {
    flushLongFirstPending(true);
    if (!budgetExhausted && pending) {
      emitChunk(pending);
    }
  }

  return emitted;
}

export function extractGalgameSpokenSentences(
  cleanedReplyText: string,
  cfg: DialogueExtractorRuntimeConfig,
  maxCharsPerTurn: number,
): string[] {
  if (!cleanedReplyText.trim() || maxCharsPerTurn <= 0) {
    return [];
  }

  const sanitized = sanitizeForVoiceDialogue(cleanedReplyText);
  // Pass 1: Strip narration blocks FIRST so inner-monologue quotes inside *...* or （...） are never spoken.
  const withoutNarration = stripNarrationBlocks(sanitized, cfg.narrationPatterns);

  // Pass 2: Extract quoted dialogue spans.
  const quotedSegments = extractQuotedSpansFromCleanText(withoutNarration, cfg.quotePairs);
  if (quotedSegments.length > 0) {
    return chunkSpokenSegments(quotedSegments, cfg, maxCharsPerTurn, true);
  }

  // Pass 3: Fallback when reply contains zero quotes — speak stripped non-narration body text.
  const fallbackBody = normalizeSpokenFragment(withoutNarration);
  if (!fallbackBody || !hasSpeakableContent(fallbackBody)) {
    return [];
  }
  return chunkSpokenSegments([{ text: fallbackBody, closed: true }], cfg, maxCharsPerTurn, true);
}

interface StreamingScanResult {
  readonly hasSeenQuote: boolean;
  readonly segments: readonly ParsedQuoteSegment[];
}

function scanStreamingQuotedSegments(
  cleanedSoFar: string,
  cfg: DialogueExtractorRuntimeConfig,
  narrationPairs: readonly DelimiterPair[],
): StreamingScanResult {
  // Pre-strip only complete non-streaming artifacts; incomplete trailing tokens are guarded in the scan loop.
  const text = sanitizeForVoiceDialogue(cleanedSoFar);
  const segments: ParsedQuoteSegment[] = [];
  let hasSeenQuote = false;

  let i = 0;
  let activeQuote: readonly [string, string] | null = null;
  let activeNarrationClose: string | null = null;
  let quoteBuf = '';

  while (i < text.length) {
    // Handle fenced code block starts (complete ones were stripped, an unclosed ``` halts scanning at tail)
    if (text.startsWith('```', i)) {
      const closeFence = text.indexOf('```', i + 3);
      if (closeFence < 0) break;
      i = closeFence + 3;
      continue;
    }

    // Inside narration (either outside quote or nested inside quote)
    if (activeNarrationClose !== null) {
      if (startsWithAt(text, i, activeNarrationClose)) {
        i += activeNarrationClose.length;
        activeNarrationClose = null;
      } else {
        i++;
      }
      continue;
    }

    if (activeQuote === null) {
      // Outside quote: check narration openers first so quotes inside *...* / （...） are ignored
      const narrationPair = findMatchingNarrationPair(text, i, narrationPairs);
      if (narrationPair) {
        activeNarrationClose = narrationPair.close;
        i += narrationPair.open.length;
        continue;
      }

      const quotePair = findMatchingQuotePair(text, i, cfg.quotePairs);
      if (quotePair) {
        hasSeenQuote = true;
        activeQuote = quotePair;
        quoteBuf = '';
        i += quotePair[0].length;
        continue;
      }

      i++;
      continue;
    }

    // Inside an open quote
    const [open, close] = activeQuote;

    // Handle escaped same-char quote
    if (open === close && text[i] === '\\' && i + 1 < text.length) {
      quoteBuf += text[i + 1]!;
      i += 2;
      continue;
    }

    // Closing quote delimiter
    if (startsWithAt(text, i, close)) {
      const normalized = normalizeSpokenFragment(quoteBuf);
      if (normalized && hasSpeakableContent(normalized)) {
        segments.push({ text: normalized, closed: true });
      }
      activeQuote = null;
      quoteBuf = '';
      i += close.length;
      continue;
    }

    // Nested stage direction inside quote (e.g. *撇嘴* or （小声）)
    const nestedNarration = findMatchingNarrationPair(text, i, narrationPairs);
    if (nestedNarration) {
      activeNarrationClose = nestedNarration.close;
      i += nestedNarration.open.length;
      continue;
    }

    // Guard incomplete trailing Discord tags, control tags, or URLs while streaming
    const ch = text[i]!;
    if (ch === '<') {
      const closeAngle = text.indexOf('>', i + 1);
      if (closeAngle < 0) break;
    } else if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket < 0) break;
    } else if (
      (ch === 'h' || ch === 'H') &&
      /^https?:\/\/[^\s]*$/i.test(text.slice(i))
    ) {
      break;
    }

    quoteBuf += ch;
    i++;
  }

  if (activeQuote !== null && activeNarrationClose === null) {
    const normalized = normalizeSpokenFragment(quoteBuf);
    if (normalized && hasSpeakableContent(normalized)) {
      segments.push({ text: normalized, closed: false });
    }
  }

  return { hasSeenQuote, segments };
}

/**
 * Streaming Galgame dialogue extractor.
 * Never leaks unstarred narration before the first opening quote or quotes nested
 * inside narration blocks, and produces output consistent with extractGalgameSpokenSentences.
 */
export class IncrementalDialogueExtractor {
  private readonly narrationPairs: readonly DelimiterPair[];
  private emittedCount = 0;
  private emittedChars = 0;
  private finished = false;

  constructor(
    private readonly cfg: DialogueExtractorRuntimeConfig,
    private readonly maxCharsPerTurn: number,
    private readonly onSentence: (sentence: string) => void,
  ) {
    this.narrationPairs = extractNarrationDelimiterPairs(cfg.narrationPatterns);
  }

  pushCleanedSoFar(cleanedSoFar: string): void {
    if (this.finished || this.maxCharsPerTurn <= 0 || !cleanedSoFar) {
      return;
    }

    const scan = scanStreamingQuotedSegments(cleanedSoFar, this.cfg, this.narrationPairs);
    // Anti-unstarred-narration rule: emit NOTHING during streaming until a real quote opens.
    if (!scan.hasSeenQuote || scan.segments.length === 0) {
      return;
    }

    const readyChunks = chunkSpokenSegments(scan.segments, this.cfg, this.maxCharsPerTurn, false);
    this.emitNewChunks(readyChunks);
  }

  finish(finalCleanedText: string): void {
    if (this.finished) return;
    this.finished = true;
    if (this.maxCharsPerTurn <= 0) return;

    const finalChunks = extractGalgameSpokenSentences(
      finalCleanedText,
      this.cfg,
      this.maxCharsPerTurn,
    );
    this.emitNewChunks(finalChunks);
  }

  getEmittedCharCount(): number {
    return this.emittedChars;
  }

  private emitNewChunks(chunks: readonly string[]): void {
    while (this.emittedCount < chunks.length) {
      const sentence = chunks[this.emittedCount]!;
      const remaining = this.maxCharsPerTurn - this.emittedChars;
      if (remaining <= 0) {
        this.emittedCount = chunks.length;
        return;
      }
      const bounded =
        sentence.length > remaining
          ? truncateToCharBudget(sentence, remaining, this.cfg.minSentenceChars)
          : sentence;
      this.emittedCount++;
      if (bounded && hasSpeakableContent(bounded)) {
        this.emittedChars += bounded.length;
        this.onSentence(bounded);
      }
    }
  }
}
