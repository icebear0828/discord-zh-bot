import {
  cloneDefaultAiRegexRules,
  generateAiRegexRuleId,
  isValidAiRegexScope,
  MAX_AI_REGEX_LABEL_LEN,
  MAX_AI_REGEX_PATTERN_LEN,
  MAX_AI_REGEX_REPLACEMENT_LEN,
  MAX_AI_REGEX_RULES,
  normalizeRegexFlags,
  PACK_AI_REGEX_VALIDATION_OPTIONS,
  sanitizeStoredRegexRules,
  validateAiRegexRuleInput,
  type AiRegexRule,
  type AiRegexRuleInput,
  type AiRegexRuleScope,
  type AiRegexValidationOptions,
} from '../config/aiRegexConfig.js';

export {
  cloneDefaultAiRegexRules,
  generateAiRegexRuleId,
  isValidAiRegexScope,
  MAX_AI_REGEX_LABEL_LEN,
  MAX_AI_REGEX_PATTERN_LEN,
  MAX_AI_REGEX_REPLACEMENT_LEN,
  MAX_AI_REGEX_RULES,
  normalizeRegexFlags,
  PACK_AI_REGEX_VALIDATION_OPTIONS,
  sanitizeStoredRegexRules,
  validateAiRegexRuleInput,
  type AiRegexRule,
  type AiRegexRuleInput,
  type AiRegexRuleScope,
  type AiRegexValidationOptions,
};

export const GLOBAL_ANTI_CLICHE_PROMPT = [
  '## 去 AI 味与反八股',
  '- 说人话，禁用“极其/近乎/一丝/一抹/嘴角勾起弧度/空气突然凝固/四肢百骸/生理性/总而言之/收到啦/随时待命”等八股文和客服套话。',
  '- 禁用“还留着过年/属于是/白瞎/绝绝子”等油腻烂梗，也别把“给我撑腰/我是来护短的”之类人设词挂嘴边念出来。',
].join('\n');

const DISCORD_CUSTOM_EMOJI_RE = /<a?:([a-zA-Z0-9_]{1,64}):\d{15,22}>/g;

export function normalizeDiscordCustomEmojis(text: string): string {
  if (!text || !text.includes('<')) return text;
  return text.replace(DISCORD_CUSTOM_EMOJI_RE, (_match, name: string) => `:${name}:`);
}

function applyRulesToPlainSegment(
  text: string,
  rules: ReadonlyArray<AiRegexRule>,
  stage: 'input' | 'output',
): string {
  let out = text;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.scope !== stage && rule.scope !== 'both') continue;
    try {
      const flags = normalizeRegexFlags(rule.flags);
      const re = new RegExp(rule.pattern, flags);
      out = out.replace(re, rule.replacement);
    } catch {
      // Skip malformed rule at runtime so chat flow never crashes
    }
  }
  return out;
}

const CODE_BLOCK_SPLIT_RE = /(```[\s\S]*?```)/g;

export function applyAiRegexRules(
  text: string,
  rules: ReadonlyArray<AiRegexRule>,
  stage: 'input' | 'output',
  opts?: { preserveCodeBlocks?: boolean },
): string {
  if (!text || rules.length === 0) return text;
  const activeRules = rules.filter(
    (rule) => rule.enabled && (rule.scope === stage || rule.scope === 'both'),
  );
  if (activeRules.length === 0) return text;

  if (!opts?.preserveCodeBlocks || !text.includes('```')) {
    return applyRulesToPlainSegment(text, activeRules, stage);
  }

  const parts = text.split(CODE_BLOCK_SPLIT_RE);
  return parts
    .map((part) => {
      if (part.startsWith('```') && part.endsWith('```') && part.length >= 6) {
        return part;
      }
      return applyRulesToPlainSegment(part, activeRules, stage);
    })
    .join('');
}

export function resolveDiscordUserMentions(
  text: string,
  botId: string,
  resolveName: (userId: string) => string | null | undefined,
): string {
  if (!text || !text.includes('<@')) return text;
  return text.replace(/<@!?(\d+)>/g, (match, userId: string) => {
    if (userId === botId) return match;
    const resolved = resolveName(userId)?.trim();
    return resolved ? `@${resolved}` : match;
  });
}

export function resolveDiscordRoleMentions(
  text: string,
  resolveName: (roleId: string) => string | null | undefined,
): string {
  if (!text || !text.includes('<@&')) return text;
  return text.replace(/<@&(\d+)>/g, (match, roleId: string) => {
    const resolved = resolveName(roleId)?.trim();
    return resolved ? `@${resolved}` : match;
  });
}
