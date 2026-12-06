import { stripExtraCharactersFromNegative } from '../../image/prompt/naiPromptMerger.js';
import { sanitizeTagSegment, splitTopLevelTags } from '../../imagePromptProcessor.js';
import {
  escapeRegexLiteral,
  EXPLICIT_DUO_INTENT_RE,
  EXPLICIT_TAG_FILTER_RE,
  EXPLICIT_USER_NSFW_RE,
} from './selfieLexicon.js';

const SELFIE_SKILL_TAG_RE = /\[(?:SELFIE|OC_IMAGE)\s*:(?:\s*\{[\s\S]*?\}\s*\]|[^\]]*\])/gi;

export function stripSelfieSkillTags(raw: string): string {
  return raw.replace(SELFIE_SKILL_TAG_RE, '');
}

export function hasExplicitUserNsfwIntent(userContent: string): boolean {
  return EXPLICIT_USER_NSFW_RE.test(userContent);
}

export function hasExplicitDuoIntent(userContent: string): boolean {
  return EXPLICIT_DUO_INTENT_RE.test(userContent);
}

export function sanitizeFieldTags(raw: string | undefined, stripExplicit: boolean): string {
  if (!raw?.trim()) return '';
  const tags = splitTopLevelTags(sanitizeTagSegment(raw));
  const kept = tags.filter((tag) => {
    const lower = tag.trim().toLowerCase();
    if (!lower) return false;
    // Strip count tags that belong at start of Base Prompt
    if (/^\d*(?:girls?|boys?|others?)$/.test(lower) || lower === 'solo') {
      return false;
    }
    // Strip manual quality boilerplate (upstream image gateway applies quality tags automatically)
    if (
      lower === 'masterpiece' ||
      lower === 'best quality' ||
      lower === 'very aesthetic' ||
      lower === 'amazing quality' ||
      lower === 'no text'
    ) {
      return false;
    }
    // Strip unverified V3/V4 artist weight soup
    if (lower.includes('artist:')) {
      return false;
    }
    if (stripExplicit && EXPLICIT_TAG_FILTER_RE.test(lower)) {
      return false;
    }
    return true;
  });
  return kept.join(', ');
}

export function inferGenderSubject(appearance: string): 'girl' | 'boy' | 'character' {
  const first = appearance.trim().split(',')[0]?.trim().toLowerCase();
  if (first === 'boy') return 'boy';
  if (first === 'other') return 'character';
  return 'girl';
}

export function extractAnimalSpeciesWord(animalTag: string): string | null {
  const lower = animalTag.toLowerCase();
  const known = ['cat', 'dog', 'fox', 'rabbit', 'bunny', 'wolf', 'bird', 'owl', 'tiger', 'hamster'];
  for (const word of known) {
    if (new RegExp(`\\b${escapeRegexLiteral(word)}\\b`).test(lower)) {
      return word === 'bunny' ? 'rabbit' : word;
    }
  }
  return null;
}

export function extractGuardInnerTerms(
  guardRaw: string,
): Array<{ weight: string; terms: string }> {
  const trimmed = guardRaw.trim().replace(/,+$/, '').trim();
  if (!trimmed) return [];
  const matches = [...trimmed.matchAll(/(-?\d+(?:\.\d+)?)::([\s\S]*?)::/g)];
  if (matches.length > 0) {
    return matches
      .map((m) => ({
        weight: m[1]!,
        terms: sanitizeTagSegment(m[2]!),
      }))
      .filter((x) => Boolean(x.terms));
  }
  const plain = sanitizeTagSegment(trimmed);
  return plain ? [{ weight: '-1.2', terms: plain }] : [];
}

export function removeExtraCharactersFromUc(uc: string): string {
  return stripExtraCharactersFromNegative(uc);
}
