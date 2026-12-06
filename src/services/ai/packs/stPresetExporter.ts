import crypto from 'node:crypto';
import { GLOBAL_ANTI_CLICHE_PROMPT, type AiRegexRule } from '../../aiRegex.js';
import type { PresetPack, PresetPromptBlock, PresetPromptSlot } from './packTypesAndBuiltins.js';
import {
  STANDARD_ST_COT_REGEX_SCRIPTS,
  type SillyTavernRegexScript,
} from './stStandardRegexScripts.js';

export type { SillyTavernRegexScript };

export interface SillyTavernPromptEntry {
  identifier: string;
  name: string;
  system_prompt: boolean;
  enabled: boolean;
  marker: boolean;
  role: 'system' | 'user' | 'assistant';
  content: string;
  injection_position: 0 | 1;
  injection_depth: number;
  injection_order: number;
  forbid_overrides: boolean;
  injection_trigger: string[];
}

export interface SillyTavernPromptOrderEntry {
  identifier: string;
  enabled: boolean;
}

export interface SillyTavernPromptOrderGroup {
  character_id: number;
  order: SillyTavernPromptOrderEntry[];
}

export interface SillyTavernPresetJson {
  chat_completion_source: 'custom';
  openai_model: string;
  custom_model: string;
  temperature: number;
  frequency_penalty: number;
  presence_penalty: number;
  top_p: number;
  top_k: number;
  top_a: number;
  min_p: number;
  repetition_penalty: number;
  openai_max_context: number;
  openai_max_tokens: number;
  wrap_in_quotes: boolean;
  names_behavior: number;
  send_if_empty: string;
  impersonation_prompt: string;
  new_chat_prompt: string;
  new_group_chat_prompt: string;
  new_example_chat_prompt: string;
  continue_nudge_prompt: string;
  bias_preset_selected: string;
  max_context_unlocked: boolean;
  wi_format: string;
  scenario_format: string;
  personality_format: string;
  group_nudge_prompt: string;
  stream_openai: boolean;
  show_thoughts: boolean;
  reasoning_effort: string;
  enable_web_search: boolean;
  request_images: boolean;
  seed: number;
  n: number;
  use_sysprompt: boolean;
  squash_system_messages: boolean;
  media_inlining: boolean;
  inline_image_quality: string;
  continue_prefill: boolean;
  continue_postfix: string;
  function_calling: boolean;
  assistant_prefill: string;
  assistant_impersonation: string;
  prompts: SillyTavernPromptEntry[];
  prompt_order: SillyTavernPromptOrderGroup[];
  extensions: {
    regex_scripts: SillyTavernRegexScript[];
  };
}

const DISCORD_ONLY_SLOTS: ReadonlySet<PresetPromptSlot> = new Set<PresetPromptSlot>([
  'group_rules',
  'user_profiles',
  'memories',
]);

const ST_MARKER_NAMES: Readonly<Record<string, string>> = {
  worldInfoBefore: 'World Info (before)',
  personaDescription: 'Persona Description',
  charDescription: 'Char Description',
  charPersonality: 'Char Personality',
  scenario: 'Scenario',
  worldInfoAfter: 'World Info (after)',
  dialogueExamples: 'Chat Examples',
  chatHistory: 'Chat History',
};

const CANONICAL_ST_MARKER_ORDER: readonly string[] = [
  'worldInfoBefore',
  'personaDescription',
  'charDescription',
  'charPersonality',
  'scenario',
  'worldInfoAfter',
  'dialogueExamples',
  'chatHistory',
];

const RESERVED_MARKER_IDS: ReadonlySet<string> = new Set<string>(CANONICAL_ST_MARKER_ORDER);

function makeMarkerPrompt(identifier: string, enabled = true): SillyTavernPromptEntry {
  return {
    identifier,
    name: ST_MARKER_NAMES[identifier] ?? identifier,
    system_prompt: true,
    enabled,
    marker: true,
    role: 'system',
    content: '',
    injection_position: 0,
    injection_depth: 4,
    injection_order: 100,
    forbid_overrides: false,
    injection_trigger: [],
  };
}

function buildDeterministicUuid(seed: string, used: ReadonlySet<string>): string {
  let salt = 0;
  for (;;) {
    const hex = crypto
      .createHash('sha256')
      .update(salt === 0 ? seed : `${seed}:${salt}`)
      .digest('hex');
    const uuid = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      `4${hex.slice(13, 16)}`,
      `8${hex.slice(17, 20)}`,
      hex.slice(20, 32),
    ].join('-');
    if (!used.has(uuid)) return uuid;
    salt++;
  }
}

function formatStFindRegex(pattern: string, flags: string): string {
  let escaped = '';
  let inEscape = false;
  for (const ch of pattern) {
    if (inEscape) {
      escaped += ch;
      inEscape = false;
    } else if (ch === '\\') {
      escaped += ch;
      inEscape = true;
    } else if (ch === '/') {
      escaped += '\\/';
    } else {
      escaped += ch;
    }
  }
  return `/${escaped}/${flags || 'gi'}`;
}

function convertBotRegexRulesToStScripts(
  packId: string,
  rules: ReadonlyArray<AiRegexRule>,
): SillyTavernRegexScript[] {
  const out: SillyTavernRegexScript[] = STANDARD_ST_COT_REGEX_SCRIPTS.map((s) => ({
    ...s,
    trimStrings: [...s.trimStrings],
    placement: [...s.placement],
  }));
  const seenUuids = new Set<string>(out.map((s) => s.id));

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    const id = buildDeterministicUuid(`${packId}:${rule.id}:${i}:${rule.pattern}`, seenUuids);
    seenUuids.add(id);

    const isInputOnly = rule.scope === 'input';
    const placement = rule.scope === 'input' ? [1] : rule.scope === 'output' ? [2] : [1, 2];

    out.push({
      id,
      scriptName: rule.label.trim() || rule.id,
      findRegex: formatStFindRegex(rule.pattern, rule.flags),
      replaceString: rule.replacement,
      trimStrings: [],
      placement,
      disabled: !rule.enabled,
      markdownOnly: false,
      promptOnly: isInputOnly,
      runOnEdit: !isInputOnly,
      substituteRegex: 0,
      minDepth: null,
      maxDepth: null,
    });
  }

  return out;
}

function allocateUniqueIdentifier(rawId: string, used: Set<string>, fallbackIdx: number): string {
  const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]+/g, '_') || `prompt_${fallbackIdx}`;
  let candidate = RESERVED_MARKER_IDS.has(cleaned) ? `custom_${cleaned}` : cleaned;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${cleaned}_${suffix}`;
    suffix++;
  }
  used.add(candidate);
  return candidate;
}

function convertPromptsToSt(blocks: ReadonlyArray<PresetPromptBlock>): SillyTavernPromptEntry[] {
  const prompts: SillyTavernPromptEntry[] = [];
  const usedIds = new Set<string>();
  const emittedMarkers = new Set<string>();
  const depthCountByDepth = new Map<number, number>();
  let pendingWorldInfoAfterEnabled: boolean | null = null;

  const pushMarker = (markerId: string, enabled = true): void => {
    if (emittedMarkers.has(markerId)) return;
    emittedMarkers.add(markerId);
    usedIds.add(markerId);
    prompts.push(makeMarkerPrompt(markerId, enabled));
  };

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (block.slot && DISCORD_ONLY_SLOTS.has(block.slot)) {
      continue;
    }

    if (block.slot === 'worldbook') {
      if (!emittedMarkers.has('charDescription')) {
        pushMarker('worldInfoBefore', block.enabled);
        pendingWorldInfoAfterEnabled = block.enabled;
      } else {
        pushMarker('worldInfoAfter', block.enabled);
      }
      continue;
    }

    if (block.slot === 'char_identity') {
      pushMarker('personaDescription', true);
      pushMarker('charDescription', block.enabled);
      continue;
    }

    if (block.slot === 'char_soul') {
      pushMarker('charPersonality', block.enabled);
      pushMarker('scenario', true);
      if (pendingWorldInfoAfterEnabled !== null) {
        pushMarker('worldInfoAfter', pendingWorldInfoAfterEnabled);
        pendingWorldInfoAfterEnabled = null;
      }
      continue;
    }

    if (block.slot === 'example_dialogue') {
      pushMarker('dialogueExamples', block.enabled);
      continue;
    }

    if (block.slot === 'chat_history') {
      pushMarker('chatHistory', block.enabled);
      continue;
    }

    if (block.slot === 'anti_cliche') {
      const ident = allocateUniqueIdentifier(
        block.id === 'slot_anti_cliche' ? 'anti_cliche' : block.id,
        usedIds,
        i + 1,
      );
      prompts.push({
        identifier: ident,
        name: block.name || ident,
        system_prompt: false,
        enabled: block.enabled,
        marker: false,
        role: block.role ?? 'system',
        content: block.content?.trim() || GLOBAL_ANTI_CLICHE_PROMPT,
        injection_position: 0,
        injection_depth: 4,
        injection_order: 100,
        forbid_overrides: false,
        injection_trigger: [],
      });
      continue;
    }

    const isDepth = block.position === 'depth';
    const depth = isDepth ? Math.max(0, Math.min(100, Math.floor(block.depth ?? 0))) : 4;
    const sameDepthCount = isDepth ? (depthCountByDepth.get(depth) ?? 0) : 0;
    if (isDepth) {
      depthCountByDepth.set(depth, sameDepthCount + 1);
    }
    const ident = allocateUniqueIdentifier(block.id, usedIds, i + 1);

    prompts.push({
      identifier: ident,
      name: block.name || ident,
      system_prompt: ident === 'main',
      enabled: block.enabled,
      marker: false,
      role: block.role ?? 'system',
      content: block.content ?? '',
      injection_position: isDepth ? 1 : 0,
      injection_depth: depth,
      injection_order: isDepth ? Math.max(1, 100 - sameDepthCount * 5) : 100,
      forbid_overrides: false,
      injection_trigger: [],
    });
  }

  // Ensure all 8 canonical ST markers exist in logical positions
  for (let mIdx = 0; mIdx < CANONICAL_ST_MARKER_ORDER.length; mIdx++) {
    const markerId = CANONICAL_ST_MARKER_ORDER[mIdx]!;
    if (emittedMarkers.has(markerId)) continue;
    emittedMarkers.add(markerId);
    usedIds.add(markerId);

    // Insert right before the first subsequent canonical marker already present,
    // or right after the closest preceding canonical marker, or before the first depth block.
    let insertIdx = -1;
    for (let next = mIdx + 1; next < CANONICAL_ST_MARKER_ORDER.length; next++) {
      const idx = prompts.findIndex((p) => p.identifier === CANONICAL_ST_MARKER_ORDER[next]);
      if (idx >= 0) {
        insertIdx = idx;
        break;
      }
    }
    if (insertIdx < 0) {
      for (let prev = mIdx - 1; prev >= 0; prev--) {
        const idx = prompts.findIndex((p) => p.identifier === CANONICAL_ST_MARKER_ORDER[prev]);
        if (idx >= 0) {
          insertIdx = idx + 1;
          break;
        }
      }
    }
    if (insertIdx < 0) {
      const firstDepthIdx = prompts.findIndex((p) => p.injection_position === 1);
      insertIdx = firstDepthIdx >= 0 ? firstDepthIdx : prompts.length;
    }

    const enabled =
      markerId === 'worldInfoAfter' && pendingWorldInfoAfterEnabled !== null
        ? pendingWorldInfoAfterEnabled
        : true;
    prompts.splice(insertIdx, 0, makeMarkerPrompt(markerId, enabled));
  }

  return prompts;
}

export function exportPresetToSillyTavernJson(pack: PresetPack): SillyTavernPresetJson {
  const prompts = convertPromptsToSt(pack.prompts);
  const order: SillyTavernPromptOrderEntry[] = prompts.map((p) => ({
    identifier: p.identifier,
    enabled: p.enabled,
  }));

  return {
    chat_completion_source: 'custom',
    openai_model: '',
    custom_model: '',
    temperature: pack.sampling.temperature ?? 0.95,
    frequency_penalty: pack.sampling.frequencyPenalty ?? 0,
    presence_penalty: pack.sampling.presencePenalty ?? 0,
    top_p: pack.sampling.topP ?? 0.95,
    top_k: 0,
    top_a: 0,
    min_p: 0,
    repetition_penalty: 1,
    openai_max_context: 65536,
    openai_max_tokens: pack.sampling.maxTokens ?? 4096,
    wrap_in_quotes: false,
    names_behavior: 0,
    send_if_empty: '',
    impersonation_prompt:
      '[请以 {{user}} 的第一人称视角写出下一句自然回应，贴合角色口吻与当前情境，不要替 {{char}} 做决定。]',
    new_chat_prompt: '',
    new_group_chat_prompt: '',
    new_example_chat_prompt: '[对话示例开始]',
    continue_nudge_prompt: '[顺着上一句末尾的语气与动作自然续写，不要重复已经写过的段落。]',
    bias_preset_selected: 'Default (none)',
    max_context_unlocked: true,
    wi_format: '{0}',
    scenario_format: '[当前情境]\n{{scenario}}',
    personality_format: '[角色性格]\n{{personality}}',
    group_nudge_prompt: '[请以 {{char}} 的身份自然接话。]',
    stream_openai: true,
    show_thoughts: true,
    reasoning_effort: 'low',
    enable_web_search: false,
    request_images: false,
    seed: -1,
    n: 1,
    use_sysprompt: true,
    squash_system_messages: false,
    media_inlining: true,
    inline_image_quality: 'auto',
    continue_prefill: false,
    continue_postfix: ' ',
    function_calling: false,
    assistant_prefill: pack.assistantPrefill.enabled ? pack.assistantPrefill.content : '',
    assistant_impersonation: '',
    prompts,
    prompt_order: [
      { character_id: 100000, order: order.map((item) => ({ ...item })) },
      { character_id: 100001, order: order.map((item) => ({ ...item })) },
    ],
    extensions: {
      regex_scripts: convertBotRegexRulesToStScripts(pack.id, pack.regexRules),
    },
  };
}
