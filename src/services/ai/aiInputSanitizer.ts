import fs from 'node:fs';
import { escapeRegExp, isRecord } from '../../utils/common.js';
import { applyAiRegexRules, normalizeRegexFlags, type AiRegexRule } from '../aiRegex.js';
import {
  BUILTIN_INPUT_SANITIZER_RULES,
  BUILTIN_PROTECTED_TERMS,
  type InputSanitizerCategory,
  type InputSanitizerRule,
} from './sanitizerBuiltinRules.js';

export { BUILTIN_PROTECTED_TERMS };

export type InputSanitizerMode = 'full' | 'tier1_only' | 'off';

interface CompiledSanitizerRule {
  id: string;
  category: InputSanitizerCategory;
  regex: RegExp;
  replacement: string;
}

function compileRules(rules: readonly InputSanitizerRule[]): CompiledSanitizerRule[] {
  const compiled: CompiledSanitizerRule[] = [];
  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern.trim()) continue;
    try {
      const regex = new RegExp(rule.pattern, normalizeRegexFlags(rule.flags));
      if (regex.exec('')?.[0] === '') continue;
      compiled.push({
        id: rule.id,
        category: rule.category,
        regex,
        replacement: rule.replacement,
      });
    } catch {
      // Ignore malformed custom rule so chat flow never fails
    }
  }
  return compiled;
}

function buildProtectionRegex(protectedTerms: readonly string[]): RegExp {
  const uniqueSorted = [...new Set(protectedTerms.map((t) => t.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const literalBranches = uniqueSorted.map(escapeRegExp);
  const structuralBranches = [
    '```[\\s\\S]*?```',
    'https?:\\/\\/\\S+',
    '<(?:@!?|@&|#)\\d{15,22}>',
    ':[a-zA-Z0-9_]{1,64}:',
  ];
  return new RegExp([...structuralBranches, ...literalBranches].join('|'), 'g');
}

interface CompiledSanitizerBundle {
  protectRegex: RegExp;
  rules: CompiledSanitizerRule[];
}

const DEFAULT_COMPILED_BUNDLE: CompiledSanitizerBundle = {
  protectRegex: buildProtectionRegex(BUILTIN_PROTECTED_TERMS),
  rules: compileRules(BUILTIN_INPUT_SANITIZER_RULES),
};

function isValidCategory(val: unknown): val is InputSanitizerCategory {
  return (
    val === 'underage_or_taboo' ||
    val === 'explicit_photo_nudity' ||
    val === 'explicit_act_organ' ||
    val === 'custom'
  );
}

/**
 * Hot-reloadable external pack store for `data/ai-packs/input-sanitizer.json`.
 */
export class AiInputSanitizerStore {
  private lastMtimeMs = -1;
  private cachedBundle: CompiledSanitizerBundle = DEFAULT_COMPILED_BUNDLE;

  constructor(private readonly filePath: string) {}

  getCompiledBundle(): CompiledSanitizerBundle {
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.mtimeMs === this.lastMtimeMs) {
        return this.cachedBundle;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) {
        this.lastMtimeMs = stat.mtimeMs;
        this.cachedBundle = DEFAULT_COMPILED_BUNDLE;
        return this.cachedBundle;
      }
      const customProtected = Array.isArray(parsed['protectedTerms'])
        ? parsed['protectedTerms'].filter(
            (t): t is string => typeof t === 'string' && Boolean(t.trim()),
          )
        : [];
      const mergedRulesMap = new Map<string, InputSanitizerRule>(
        BUILTIN_INPUT_SANITIZER_RULES.map((r) => [r.id, r]),
      );
      if (Array.isArray(parsed['rules'])) {
        for (const item of parsed['rules']) {
          if (!isRecord(item)) continue;
          const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
          const pattern = typeof item['pattern'] === 'string' ? item['pattern'].trim() : '';
          const replacement = typeof item['replacement'] === 'string' ? item['replacement'] : '';
          const enabled = typeof item['enabled'] === 'boolean' ? item['enabled'] : true;
          const flags = typeof item['flags'] === 'string' ? item['flags'] : 'gi';
          const category = isValidCategory(item['category']) ? item['category'] : 'custom';
          if (!id) continue;
          const existing = mergedRulesMap.get(id);
          if (!enabled && existing) {
            mergedRulesMap.set(id, { ...existing, enabled: false });
            continue;
          }
          if (!pattern) continue;
          mergedRulesMap.set(id, { id, category, pattern, flags, replacement, enabled });
        }
      }

      this.cachedBundle = {
        protectRegex: buildProtectionRegex([...BUILTIN_PROTECTED_TERMS, ...customProtected]),
        rules: compileRules([...mergedRulesMap.values()]),
      };
      this.lastMtimeMs = stat.mtimeMs;
      return this.cachedBundle;
    } catch {
      this.lastMtimeMs = -1;
      this.cachedBundle = DEFAULT_COMPILED_BUNDLE;
      return this.cachedBundle;
    }
  }
}

const PLACEHOLDER_RESTORE_RE = /\uE000(\d+)\uE001/g;

/**
 * Deterministic input-only softener for text sent to the chat LLM.
 * Never call this on LLM outputs or on rawUserText consumed by the NAI V5 selfie compiler.
 */
export function sanitizeLlmInputText(
  text: string,
  options?: { store?: AiInputSanitizerStore; mode?: InputSanitizerMode },
): string {
  const mode = options?.mode ?? 'full';
  if (!text || mode === 'off') return text;
  const bundle = options?.store ? options.store.getCompiledBundle() : DEFAULT_COMPILED_BUNDLE;
  const activeRules =
    mode === 'tier1_only'
      ? bundle.rules.filter((r) => r.category === 'underage_or_taboo')
      : bundle.rules;
  if (activeRules.length === 0) return text;

  const cleanInput = text.replace(/[\uE000\uE001]/g, '');
  const maskedValues: string[] = [];
  const masked = cleanInput.replace(bundle.protectRegex, (match) => {
    const idx = maskedValues.length;
    maskedValues.push(match);
    return `\uE000${idx}\uE001`;
  });

  let transformed = masked;
  for (const rule of activeRules) {
    transformed = transformed.replace(rule.regex, rule.replacement);
  }

  if (maskedValues.length === 0) {
    return transformed;
  }
  return transformed.replace(PLACEHOLDER_RESTORE_RE, (_full, idxStr: string) => {
    const idx = Number(idxStr);
    return maskedValues[idx] ?? '';
  });
}

/**
 * Run input sanitizer (if enabled) followed by input-stage custom regex rules.
 */
export function normalizeChatInputSegment(params: {
  text: string;
  inputSanitizerEnabled?: boolean;
  sanitizerMode?: InputSanitizerMode;
  sanitizerStore?: AiInputSanitizerStore;
  regexRules?: ReadonlyArray<AiRegexRule>;
}): string {
  const {
    text,
    inputSanitizerEnabled = true,
    sanitizerMode,
    sanitizerStore,
    regexRules,
  } = params;
  if (!text) return text;
  const effectiveMode: InputSanitizerMode =
    sanitizerMode ?? (inputSanitizerEnabled ? 'full' : 'off');
  const sanitized =
    effectiveMode !== 'off'
      ? sanitizeLlmInputText(text, { store: sanitizerStore, mode: effectiveMode })
      : text;
  if (regexRules && regexRules.length > 0) {
    return applyAiRegexRules(sanitized, regexRules, 'input');
  }
  return sanitized;
}
