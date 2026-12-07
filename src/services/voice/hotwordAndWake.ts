import { escapeRegExp } from '../../utils/common.js';
import type {
  ConversationRuntimeConfig,
  HotwordRuntimeConfig,
} from './voiceConfigStore.js';

export type VoicePhraseMatch =
  | { readonly kind: 'leave' }
  | { readonly kind: 'stop' }
  | { readonly kind: 'wake'; readonly strippedContent: string; readonly wakeWord: string }
  | { readonly kind: 'none'; readonly text: string };

const LEADING_PUNCT_RE = /^[\s，,。.！!？?、：:；;~～—…·"“”'‘’「」『』()（）【】]+/;
const TRAILING_PUNCT_RE = /[\s，,。.！!？?、：:；;~～—…·"“”'‘’「」『』()（）【】]+$/;
const TRAILING_SOFT_STOP_RE = /[。.，,、\s]+$/;
const LEADING_INTERJECTION_RE = /^(?:喂|哎|诶|唉|嗨|哈喽|你好|hey|hi)/i;
const LEADING_POLITE_CMD_RE = /^(?:请|麻烦|帮我|给我|快|先|赶紧|赶快)+/;
const TRAILING_PARTICLES_RE = /(?:吧|呀|啊|呢|嘛|啦|哦|哈|咯|呗|了)+$/;
const VALID_REGEX_FLAG_RE = /[^gimsuy]/g;

function sanitizeRegexFlags(rawFlags: string): string {
  const unique = new Set(rawFlags.replace(VALID_REGEX_FLAG_RE, '').split(''));
  return [...unique].join('');
}

export function applyHotwordCorrections(rawText: string, cfg: HotwordRuntimeConfig): string {
  if (!rawText) return rawText;

  let text = rawText;

  // Step 1: Single-pass longest-first exact replacements
  const exactEntries = Object.entries(cfg.exactReplacements)
    .filter(([key]) => key.length > 0)
    .sort((a, b) => b[0].length - a[0].length);

  if (exactEntries.length > 0) {
    const exactMap = new Map<string, string>();
    const lowerMap = new Map<string, string>();
    for (const [from, to] of exactEntries) {
      exactMap.set(from, to);
      const lowerKey = from.toLowerCase();
      if (!lowerMap.has(lowerKey)) {
        lowerMap.set(lowerKey, to);
      }
    }
    const alternation = exactEntries.map(([key]) => escapeRegExp(key)).join('|');
    const exactRe = new RegExp(alternation, 'gi');
    text = text.replace(exactRe, (matched) => {
      return exactMap.get(matched) ?? lowerMap.get(matched.toLowerCase()) ?? matched;
    });
  }

  // Step 2: Regex homophone replacements (skip malformed rules safely)
  for (const rule of cfg.regexReplacements) {
    if (!rule.pattern) continue;
    try {
      const re = new RegExp(rule.pattern, sanitizeRegexFlags(rule.flags));
      if (re.exec('')?.[0] === '') continue;
      text = text.replace(re, rule.replacement);
    } catch {
      // Ignore malformed hotword regex so STT pipeline never throws
    }
  }

  return text;
}

function stripLeadingInterjection(text: string): string {
  let out = text.replace(LEADING_PUNCT_RE, '');
  const match = out.match(LEADING_INTERJECTION_RE);
  if (match) {
    const after = out.slice(match[0].length);
    if (!after || LEADING_PUNCT_RE.test(after)) {
      out = after.replace(LEADING_PUNCT_RE, '');
    }
  }
  return out;
}

function stripLeadingWakeWord(
  text: string,
  sortedWakeWords: readonly string[],
): { readonly matchedWakeWord: string | null; readonly rest: string } {
  const afterInterjection = stripLeadingInterjection(text);
  const candidates = [afterInterjection];

  // Also support no-comma vocative interjection immediately before wake word (e.g. "喂白虎姬")
  const trimmedLeading = text.replace(LEADING_PUNCT_RE, '');
  const interjectionMatch = trimmedLeading.match(LEADING_INTERJECTION_RE);
  if (interjectionMatch) {
    const glued = trimmedLeading.slice(interjectionMatch[0].length);
    if (glued && glued !== afterInterjection) {
      candidates.push(glued);
    }
  }

  for (const candidate of candidates) {
    const lowerCandidate = candidate.toLowerCase();
    for (const wake of sortedWakeWords) {
      const lowerWake = wake.toLowerCase();
      if (lowerCandidate.startsWith(lowerWake)) {
        const rest = candidate.slice(wake.length).replace(LEADING_PUNCT_RE, '');
        return { matchedWakeWord: wake, rest };
      }
    }
  }

  return { matchedWakeWord: null, rest: afterInterjection };
}

function matchesAnchoredCommandPhrase(
  rawText: string,
  phrases: readonly string[],
  sortedWakeWords: readonly string[],
): boolean {
  if (phrases.length === 0) return false;
  const normalizedPhrases = new Set(
    phrases.map((p) => p.trim().toLowerCase()).filter(Boolean),
  );
  if (normalizedPhrases.size === 0) return false;

  const { rest: afterWake } = stripLeadingWakeWord(rawText, sortedWakeWords);
  const baseCandidates = new Set<string>();

  for (const variant of [stripLeadingInterjection(rawText), afterWake]) {
    const cleaned = variant.replace(LEADING_PUNCT_RE, '').replace(TRAILING_PUNCT_RE, '').trim();
    if (!cleaned) continue;
    baseCandidates.add(cleaned.toLowerCase());

    const withoutPolite = cleaned.replace(LEADING_POLITE_CMD_RE, '').trim();
    if (withoutPolite) {
      baseCandidates.add(withoutPolite.toLowerCase());
    }

    const withoutParticles = cleaned.replace(TRAILING_PARTICLES_RE, '').trim();
    if (withoutParticles) {
      baseCandidates.add(withoutParticles.toLowerCase());
    }

    const withoutBoth = withoutPolite.replace(TRAILING_PARTICLES_RE, '').trim();
    if (withoutBoth) {
      baseCandidates.add(withoutBoth.toLowerCase());
    }
  }

  for (const candidate of baseCandidates) {
    if (normalizedPhrases.has(candidate)) {
      return true;
    }
  }

  return false;
}

export function classifyVoiceControlAndWake(
  correctedText: string,
  cfg: ConversationRuntimeConfig,
): VoicePhraseMatch {
  const trimmed = correctedText.trim();
  if (!trimmed) {
    return { kind: 'none', text: '' };
  }

  const sortedWakeWords = [...cfg.wakeWords]
    .map((w) => w.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  // 1. Leave phrases (anchored whole-utterance command check)
  if (matchesAnchoredCommandPhrase(trimmed, cfg.leavePhrases, sortedWakeWords)) {
    return { kind: 'leave' };
  }

  // 2. Stop phrases (anchored whole-utterance command check; never false-matches mid-sentence)
  if (matchesAnchoredCommandPhrase(trimmed, cfg.stopPhrases, sortedWakeWords)) {
    return { kind: 'stop' };
  }

  // 3. Wake words (prefix -> suffix -> mid-sentence substring, longest wake word first)
  if (sortedWakeWords.length > 0) {
    const prefixCheck = stripLeadingWakeWord(trimmed, sortedWakeWords);
    if (prefixCheck.matchedWakeWord !== null) {
      const strippedContent = prefixCheck.rest.replace(TRAILING_SOFT_STOP_RE, '').trim();
      return {
        kind: 'wake',
        wakeWord: prefixCheck.matchedWakeWord,
        strippedContent,
      };
    }

    // Check vocative suffix (e.g. "切歌吧，小姬。")
    const withoutTrailingPunct = trimmed.replace(TRAILING_PUNCT_RE, '');
    const lowerNoTrail = withoutTrailingPunct.toLowerCase();
    for (const wake of sortedWakeWords) {
      const lowerWake = wake.toLowerCase();
      if (lowerNoTrail.endsWith(lowerWake)) {
        const beforeWake = withoutTrailingPunct.slice(0, withoutTrailingPunct.length - wake.length);
        const strippedContent = beforeWake.replace(TRAILING_SOFT_STOP_RE, '').trim();
        return {
          kind: 'wake',
          wakeWord: wake,
          strippedContent,
        };
      }
    }

    // Check mid-sentence wake word mention (preserve full utterance text)
    const lowerFull = trimmed.toLowerCase();
    for (const wake of sortedWakeWords) {
      if (lowerFull.includes(wake.toLowerCase())) {
        return {
          kind: 'wake',
          wakeWord: wake,
          strippedContent: trimmed,
        };
      }
    }
  }

  return { kind: 'none', text: trimmed };
}
