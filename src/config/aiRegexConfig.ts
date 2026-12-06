export type AiRegexRuleScope = 'input' | 'output' | 'both';

export interface AiRegexRule {
  id: string;
  label: string;
  pattern: string;
  flags: string;
  replacement: string;
  scope: AiRegexRuleScope;
  enabled: boolean;
}

export interface AiRegexRuleInput {
  label: string;
  pattern: string;
  flags?: string;
  replacement: string;
  scope: AiRegexRuleScope;
}

export const MAX_AI_REGEX_RULES = 30;
export const MAX_AI_REGEX_LABEL_LEN = 32;
export const MAX_AI_REGEX_PATTERN_LEN = 200;
export const MAX_AI_REGEX_REPLACEMENT_LEN = 120;

export interface AiRegexValidationOptions {
  maxLabelLen?: number;
  maxPatternLen?: number;
  maxReplacementLen?: number;
  allowGroupQuantifier?: boolean;
  maxRules?: number;
}

export const PACK_AI_REGEX_VALIDATION_OPTIONS: Readonly<AiRegexValidationOptions> = {
  maxLabelLen: 80,
  maxPatternLen: 2000,
  maxReplacementLen: 500,
  allowGroupQuantifier: true,
  maxRules: 60,
};

const DEFAULT_AI_REGEX_RULES: ReadonlyArray<AiRegexRule> = [
  {
    id: 'cliche_jiqi',
    label: '去八股：极其→特别',
    pattern: '极其',
    flags: 'g',
    replacement: '特别',
    scope: 'output',
    enabled: true,
  },
  {
    id: 'cliche_jinhu',
    label: '去八股：近乎→几乎',
    pattern: '近乎',
    flags: 'g',
    replacement: '几乎',
    scope: 'output',
    enabled: true,
  },
  {
    id: 'cliche_mouth_arc',
    label: '去八股：嘴角勾起弧度',
    pattern:
      '嘴角(?:微微|轻轻|缓缓)?勾起(?:一[抹丝道个])?(?:不易察觉的|淡淡的|玩味的|意味深长的)?弧度',
    flags: 'g',
    replacement: '轻笑了一下',
    scope: 'output',
    enabled: true,
  },
  {
    id: 'cliche_yisi',
    label: '去八股：一丝/一抹→一点',
    pattern:
      '(?:一丝|一抹)(?=不易察觉|难以言喻|笑意|弧度|冷笑|苦笑|涟漪|情绪|凉意|暖意|尴尬)',
    flags: 'g',
    replacement: '一点',
    scope: 'output',
    enabled: true,
  },
  {
    id: 'cliche_air_freeze',
    label: '去八股：空气突然凝固',
    pattern: '空气(?:仿佛|似乎|瞬间|突然)?凝固(?:了(?:一般|似的)?)?',
    flags: 'g',
    replacement: '气氛一时静了下来',
    scope: 'output',
    enabled: true,
  },
  {
    id: 'cliche_body_slop',
    label: '去八股：四肢百骸/生理性',
    pattern: '四肢百骸|生理性地?',
    flags: 'g',
    replacement: '',
    scope: 'output',
    enabled: true,
  },
];

export function cloneDefaultAiRegexRules(): AiRegexRule[] {
  return DEFAULT_AI_REGEX_RULES.map((rule) => ({ ...rule }));
}

const ALLOWED_REGEX_FLAGS = new Set(['g', 'i', 'm', 's', 'u']);
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]/;
const BRACE_QUANTIFIER_AT_START_RE = /^\{\d+,\d*\}/;

function hasUnescapedConsecutiveQuantifier(pattern: string): boolean {
  let inCharClass = false;
  let prevWasQuantifier = false;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      i++;
      prevWasQuantifier = false;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      prevWasQuantifier = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === '+' || ch === '*') {
      if (prevWasQuantifier) return true;
      prevWasQuantifier = true;
      continue;
    }
    if (ch === '{') {
      const braceMatch = BRACE_QUANTIFIER_AT_START_RE.exec(pattern.slice(i));
      if (braceMatch) {
        if (prevWasQuantifier) return true;
        prevWasQuantifier = true;
        i += braceMatch[0].length - 1;
        continue;
      }
    }
    if (ch === '?' && prevWasQuantifier) {
      continue;
    }
    prevWasQuantifier = false;
  }

  return false;
}

export function normalizeRegexFlags(raw?: string): string {
  const input = (raw ?? '').trim().toLowerCase();
  if (!input) return 'gi';
  const picked: string[] = [];
  for (const ch of input) {
    if (ALLOWED_REGEX_FLAGS.has(ch) && !picked.includes(ch)) {
      picked.push(ch);
    }
  }
  if (!picked.includes('g')) {
    picked.unshift('g');
  }
  return picked.join('');
}

export function isValidAiRegexScope(raw: unknown): raw is AiRegexRuleScope {
  return raw === 'input' || raw === 'output' || raw === 'both';
}

type ValidateAiRegexResult =
  | {
      ok: true;
      ruleInput: {
        label: string;
        pattern: string;
        flags: string;
        replacement: string;
        scope: AiRegexRuleScope;
      };
    }
  | {
      ok: false;
      error: string;
    };

export function validateAiRegexRuleInput(
  input: AiRegexRuleInput,
  options?: AiRegexValidationOptions,
): ValidateAiRegexResult {
  const maxLabelLen = options?.maxLabelLen ?? MAX_AI_REGEX_LABEL_LEN;
  const maxPatternLen = options?.maxPatternLen ?? MAX_AI_REGEX_PATTERN_LEN;
  const maxReplacementLen = options?.maxReplacementLen ?? MAX_AI_REGEX_REPLACEMENT_LEN;
  const allowGroupQuantifier = options?.allowGroupQuantifier === true;

  const label = input.label.trim();
  const pattern = input.pattern.trim();
  const replacement = input.replacement;
  const scope = input.scope;

  if (!label || label.length > maxLabelLen) {
    return {
      ok: false,
      error: `规则名称长度需在 1 ~ ${maxLabelLen} 字之间。`,
    };
  }
  if (!pattern || pattern.length > maxPatternLen) {
    return {
      ok: false,
      error: `正则表达式长度需在 1 ~ ${maxPatternLen} 字符之间。`,
    };
  }
  if (replacement.length > maxReplacementLen) {
    return {
      ok: false,
      error: `替换文本长度不能超过 ${maxReplacementLen} 字符。`,
    };
  }
  if (!isValidAiRegexScope(scope)) {
    return { ok: false, error: '生效范围必须为 input、output 或 both。' };
  }

  const rawFlags = (input.flags ?? '').trim().toLowerCase();
  for (const ch of rawFlags) {
    if (!ALLOWED_REGEX_FLAGS.has(ch)) {
      return {
        ok: false,
        error: `不支持的正则标志 \`${ch}\`，仅允许 g / i / m / s / u。`,
      };
    }
  }
  const flags = normalizeRegexFlags(rawFlags);

  if (
    (!allowGroupQuantifier && NESTED_QUANTIFIER_RE.test(pattern)) ||
    hasUnescapedConsecutiveQuantifier(pattern)
  ) {
    return {
      ok: false,
      error: '正则表达式包含嵌套或连续量词，存在回溯卡死风险，请简化表达式。',
    };
  }

  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, flags);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `正则表达式语法无效：${msg}` };
  }

  const emptyMatch = compiled.exec('');
  if (emptyMatch && emptyMatch[0] === '') {
    return {
      ok: false,
      error: '正则表达式不能匹配空字符串，请避免顶层可空表达式。',
    };
  }

  return {
    ok: true,
    ruleInput: {
      label,
      pattern,
      flags,
      replacement,
      scope,
    },
  };
}

export function sanitizeStoredRegexRules(
  raw: unknown,
  options?: AiRegexValidationOptions,
): AiRegexRule[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    return [];
  }

  const maxRules = options?.maxRules ?? MAX_AI_REGEX_RULES;
  const sanitized: AiRegexRule[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawId = typeof obj['id'] === 'string' ? obj['id'].trim() : '';
    const rawLabel = typeof obj['label'] === 'string' ? obj['label'] : '';
    const rawPattern = typeof obj['pattern'] === 'string' ? obj['pattern'] : '';
    const rawFlags = typeof obj['flags'] === 'string' ? obj['flags'] : undefined;
    const rawReplacement = typeof obj['replacement'] === 'string' ? obj['replacement'] : '';
    const rawScope = obj['scope'];
    const enabled = typeof obj['enabled'] === 'boolean' ? obj['enabled'] : true;

    if (!rawId || seenIds.has(rawId) || !isValidAiRegexScope(rawScope)) continue;

    const validated = validateAiRegexRuleInput(
      {
        label: rawLabel,
        pattern: rawPattern,
        flags: rawFlags,
        replacement: rawReplacement,
        scope: rawScope,
      },
      options,
    );
    if (!validated.ok) continue;

    seenIds.add(rawId);
    sanitized.push({
      id: rawId,
      ...validated.ruleInput,
      enabled,
    });

    if (sanitized.length >= maxRules) break;
  }

  return sanitized;
}

export function generateAiRegexRuleId(existingIds: ReadonlySet<string>): string {
  for (let i = 1; i <= 9999; i++) {
    const candidate = `r${i}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `r${Date.now()}`;
}
