import { createHash } from 'node:crypto';
import { AI_PERSONA_PRESETS, DEFAULT_AI_CONFIG } from '../../../config/defaults.js';
import type { AiRegexRule } from '../../aiRegex.js';

export type PresetPromptSlot =
  | 'char_identity'
  | 'char_soul'
  | 'example_dialogue'
  | 'group_rules'
  | 'anti_cliche'
  | 'worldbook'
  | 'user_profiles'
  | 'memories'
  | 'chat_history';

export interface PresetPromptBlock {
  id: string;
  name: string;
  enabled: boolean;
  slot?: PresetPromptSlot;
  role?: 'system' | 'user' | 'assistant';
  position?: 'top' | 'depth';
  depth?: number;
  content?: string;
}

interface PresetSamplingConfig {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
}

interface PresetGatewayPolicy {
  mergeTopSystem?: boolean;
  depthSystemStrategy?: 'keep_system' | 'merge_into_user';
}

export interface PresetCotStripConfig {
  enabled: boolean;
  tags: string[];
}

interface PresetPrefillConfig {
  enabled: boolean;
  content: string;
  keepInReply?: boolean;
}

export interface PackVersionMeta {
  parentId?: string;
  targetModels?: string[];
  changelog?: string;
  tags?: string[];
  updatedAt?: string;
}

export interface PresetPack extends PackVersionMeta {
  schemaVersion: 1;
  kind?: 'preset';
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  sampling: PresetSamplingConfig;
  gatewayPolicy?: PresetGatewayPolicy;
  cotStrip: PresetCotStripConfig;
  assistantPrefill: PresetPrefillConfig;
  prompts: PresetPromptBlock[];
  regexRules: AiRegexRule[];
}

export interface LorebookEntry {
  id: string;
  comment: string;
  keys: string[];
  secondaryKeys?: string[];
  constant: boolean;
  position: 'before_char' | 'after_char' | 'depth';
  depth?: number;
  role?: 'system' | 'user' | 'assistant';
  enabled: boolean;
  content: string;
}

export interface CharacterCardPack extends PackVersionMeta {
  schemaVersion: 1;
  kind?: 'card';
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  personaName: string;
  identityPrompt: string;
  soulPrompt: string;
  exampleDialogue: string;
  postHistoryInstructions?: string;
  worldbook: string;
  lorebookEntries: LorebookEntry[];
  regexRules: AiRegexRule[];
}

export interface PackHistoryEntry {
  fileName: string;
  id: string;
  version: string;
  savedAt: number;
  contentHash: string;
  blockCount: number;
  totalChars: number;
  changelog?: string;
}

export interface PresetPackStats {
  blockCount: number;
  enabledBlockCount: number;
  totalChars: number;
  regexCount: number;
}

export interface CardPackStats {
  loreCount: number;
  enabledLoreCount: number;
  totalChars: number;
  regexCount: number;
}

export const DEFAULT_PACK_PRESET_ID = 'default-chat';
const DEFAULT_PACK_CARD_ID = 'community';
export const MAX_PACK_HISTORY_PER_ID = 20;

const VALID_PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export const VALID_SLOTS: ReadonlySet<string> = new Set<PresetPromptSlot>([
  'char_identity',
  'char_soul',
  'example_dialogue',
  'group_rules',
  'anti_cliche',
  'worldbook',
  'user_profiles',
  'memories',
  'chat_history',
]);

export function isValidPackId(id: string): boolean {
  return VALID_PACK_ID_RE.test(id.trim());
}

export function computePackContentHash(pack: PresetPack | CharacterCardPack): string {
  return createHash('sha256').update(JSON.stringify(pack), 'utf8').digest('hex').slice(0, 8);
}

export function computePresetStats(pack: PresetPack): PresetPackStats {
  let enabledBlockCount = 0;
  let totalChars = 0;
  for (const b of pack.prompts) {
    if (b.enabled) enabledBlockCount++;
    if (b.enabled && b.content) {
      totalChars += b.content.length;
    }
  }
  return {
    blockCount: pack.prompts.length,
    enabledBlockCount,
    totalChars,
    regexCount: pack.regexRules.length,
  };
}

export function computeCardStats(pack: CharacterCardPack): CardPackStats {
  let enabledLoreCount = 0;
  let totalChars =
    pack.identityPrompt.length +
    pack.soulPrompt.length +
    pack.exampleDialogue.length +
    (pack.postHistoryInstructions?.length ?? 0) +
    pack.worldbook.length;
  for (const e of pack.lorebookEntries) {
    if (e.enabled) {
      enabledLoreCount++;
      totalChars += e.content.length;
    }
  }
  return {
    loreCount: pack.lorebookEntries.length,
    enabledLoreCount,
    totalChars,
    regexCount: pack.regexRules.length,
  };
}

export function bumpPatchVersion(version: string): string {
  const trimmed = version.trim().replace(/^v/i, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(trimmed);
  if (m) {
    const major = Number.parseInt(m[1]!, 10);
    const minor = Number.parseInt(m[2]!, 10);
    const patch = Number.parseInt(m[3]!, 10);
    return `${major}.${minor}.${patch + 1}`;
  }
  const m2 = /^(\d+)\.(\d+)$/.exec(trimmed);
  if (m2) {
    return `${m2[1]}.${m2[2]}.1`;
  }
  return trimmed ? `${trimmed.slice(0, 28)}.1` : '1.0.1';
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] | null => {
    const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(v.trim());
    if (!m) return null;
    return [
      Number.parseInt(m[1]!, 10),
      Number.parseInt(m[2]!, 10),
      m[3] ? Number.parseInt(m[3], 10) : 0,
    ];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa && pb) {
    for (let i = 0; i < 3; i++) {
      if (pa[i]! !== pb[i]!) return pa[i]! - pb[i]!;
    }
    return 0;
  }
  return a.localeCompare(b);
}

export function slugifyPackId(raw: string, fallback = 'custom-pack'): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii && isValidPackId(ascii)) {
    return ascii;
  }
  let hash = 0;
  for (const ch of raw) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  }
  const candidate = hash > 0 ? `${fallback}-${hash.toString(36).slice(0, 6)}` : fallback;
  return isValidPackId(candidate) ? candidate : 'custom-pack';
}

export function createBuiltinDefaultPreset(): PresetPack {
  return {
    schemaVersion: 1,
    kind: 'preset',
    id: DEFAULT_PACK_PRESET_ID,
    name: '标准群聊对话预设（默认）',
    version: '1.0.0',
    author: 'system',
    description: '与经典单顶置 System 100% 逐字兼容的标准编排预设，内置跨行 CoT 标签剥离保护。',
    sampling: {},
    gatewayPolicy: {
      mergeTopSystem: true,
      depthSystemStrategy: 'keep_system',
    },
    cotStrip: {
      enabled: true,
      tags: ['think', 'thinking'],
    },
    assistantPrefill: {
      enabled: false,
      content: '',
      keepInReply: false,
    },
    prompts: [
      {
        id: 'slot_char_identity',
        name: '角色身份设定',
        enabled: true,
        slot: 'char_identity',
      },
      {
        id: 'slot_char_soul',
        name: '说话风格准则',
        enabled: true,
        slot: 'char_soul',
      },
      {
        id: 'slot_example_dialogue',
        name: '对话示例',
        enabled: true,
        slot: 'example_dialogue',
      },
      {
        id: 'slot_group_rules',
        name: '群聊主语与防戏耍规则',
        enabled: true,
        slot: 'group_rules',
      },
      {
        id: 'slot_anti_cliche',
        name: '去 AI 味与反八股',
        enabled: true,
        slot: 'anti_cliche',
      },
      {
        id: 'slot_worldbook',
        name: '世界书（常驻与关键词词条）',
        enabled: true,
        slot: 'worldbook',
      },
      {
        id: 'slot_user_profiles',
        name: '出场人物关系档案',
        enabled: true,
        slot: 'user_profiles',
      },
      {
        id: 'slot_memories',
        name: '三级长期记忆与记忆规则',
        enabled: true,
        slot: 'memories',
      },
      {
        id: 'slot_chat_history',
        name: '对话历史与当前轮次',
        enabled: true,
        slot: 'chat_history',
      },
    ],
    regexRules: [],
  };
}

export function createBuiltinDefaultCard(): CharacterCardPack {
  const community = AI_PERSONA_PRESETS.community;
  return {
    schemaVersion: 1,
    kind: 'card',
    id: DEFAULT_PACK_CARD_ID,
    name: '社区看板娘·星奈（默认示例）',
    version: '1.0.0',
    author: 'system',
    description: '松弛有梗的社区群聊伙伴，兼顾日常接话与实用解答。',
    personaName: community.personaName,
    identityPrompt: community.identityPrompt,
    soulPrompt: community.soulPrompt,
    exampleDialogue: '',
    worldbook: DEFAULT_AI_CONFIG.worldbook,
    lorebookEntries: [],
    regexRules: [],
  };
}
