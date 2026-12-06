import { isRecord } from '../../../utils/common.js';
import {
  generateAiRegexRuleId,
  PACK_AI_REGEX_VALIDATION_OPTIONS,
  validateAiRegexRuleInput,
  type AiRegexRule,
  type AiRegexRuleScope,
} from '../../aiRegex.js';

function parseSlashRegexString(raw: string): { pattern: string; flags: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
    const lastSlash = trimmed.lastIndexOf('/');
    return {
      pattern: trimmed.slice(1, lastSlash),
      flags: trimmed.slice(lastSlash + 1) || 'gi',
    };
  }
  return { pattern: trimmed, flags: 'gi' };
}

export function extractStRegexScriptsFromExtensions(extensions: unknown): unknown {
  if (!isRecord(extensions)) return undefined;
  const direct = extensions['regex_scripts'];
  if (Array.isArray(direct) && direct.length > 0) {
    return direct;
  }
  const spreset = extensions['SPreset'];
  if (isRecord(spreset)) {
    const binding = spreset['RegexBinding'];
    if (isRecord(binding) && Array.isArray(binding['regexes'])) {
      return binding['regexes'];
    }
  }
  return direct;
}

export function convertStRegexScripts(rawScripts: unknown): AiRegexRule[] {
  if (!Array.isArray(rawScripts)) return [];
  const rules: AiRegexRule[] = [];
  const seenIds = new Set<string>();
  const maxLabelLen = PACK_AI_REGEX_VALIDATION_OPTIONS.maxLabelLen ?? 80;
  const maxReplacementLen = PACK_AI_REGEX_VALIDATION_OPTIONS.maxReplacementLen ?? 500;
  const maxRules = PACK_AI_REGEX_VALIDATION_OPTIONS.maxRules ?? 60;

  for (const item of rawScripts) {
    if (rules.length >= maxRules) break;
    if (!isRecord(item)) continue;

    const findRegex = typeof item['findRegex'] === 'string' ? item['findRegex'].trim() : '';
    if (!findRegex) continue;

    const markdownOnly = item['markdownOnly'] === true;
    const promptOnly = item['promptOnly'] === true;
    // Skip web-only HTML/Markdown display regexes (such as <details> CoT folding cards)
    // and invalid markdownOnly+promptOnly rules so raw HTML never leaks into Discord messages.
    if (markdownOnly) continue;

    // SillyTavern placement: 1 = USER_INPUT, 2 = AI_OUTPUT
    let scope: AiRegexRuleScope = 'output';
    let hasIn = false;
    let hasOut = false;
    if (Array.isArray(item['placement'])) {
      hasIn = item['placement'].includes(1);
      hasOut = item['placement'].includes(2);
      if (hasIn && hasOut) scope = 'both';
      else if (hasIn) scope = 'input';
      else scope = 'output';
    } else {
      hasOut = true;
    }

    // Skip ST AI-history prompt-only rules (placement:[2], promptOnly:true):
    // Discord Bot strips CoT natively and running history-cleanup rules on live output
    // would swallow refusal replies before safety refusal detection runs.
    if (promptOnly && !hasIn && hasOut) continue;

    const label =
      typeof item['scriptName'] === 'string' && item['scriptName'].trim()
        ? item['scriptName'].trim().slice(0, maxLabelLen)
        : 'ST导入规则';
    const rawReplace = typeof item['replaceString'] === 'string' ? item['replaceString'] : '';
    const replaceString = rawReplace
      .replace(/\{\{match\}\}/gi, '$&')
      .slice(0, maxReplacementLen);
    const disabled = item['disabled'] === true;

    const parsedRe = parseSlashRegexString(findRegex);
    const validated = validateAiRegexRuleInput(
      {
        label,
        pattern: parsedRe.pattern,
        flags: parsedRe.flags,
        replacement: replaceString,
        scope,
      },
      PACK_AI_REGEX_VALIDATION_OPTIONS,
    );
    if (!validated.ok) continue;

    const id = generateAiRegexRuleId(seenIds);
    seenIds.add(id);
    rules.push({
      id,
      ...validated.ruleInput,
      enabled: !disabled,
    });
  }

  return rules;
}
