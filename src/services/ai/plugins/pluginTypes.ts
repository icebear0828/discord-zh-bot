import type {
  LlmChatMessage,
  LlmExpectedToolOutput,
  LlmToolDefinition,
} from '../../llmClient.js';

export const VALID_AI_PLUGIN_PROFILES = [
  'fast',
  'slim_m2',
  'wenai_m2',
  'heavy_armor',
  'custom',
] as const;
export type AiPluginProfileId = (typeof VALID_AI_PLUGIN_PROFILES)[number];

export const VALID_AI_PLUGIN_ROUTING_LEVELS = ['off', 'clean', 'demote'] as const;
export type AiPluginRoutingLevel = (typeof VALID_AI_PLUGIN_ROUTING_LEVELS)[number];

export const VALID_AI_PLUGIN_INPUT_ARMOR_MODES = ['broken_bar', 'zhuyin', 'json_escape'] as const;
export type AiPluginInputArmorMode = (typeof VALID_AI_PLUGIN_INPUT_ARMOR_MODES)[number];

export const VALID_AI_PLUGIN_COT_MODES = [
  'preset',
  'steer_005',
  'steer_010',
  'steer_020',
  'steer_040',
  'forbid',
] as const;
export type AiPluginCotMode = (typeof VALID_AI_PLUGIN_COT_MODES)[number];

export const VALID_AI_PLUGIN_PADDING_PLACEMENTS = ['system', 'both'] as const;
export type AiPluginPaddingPlacement = (typeof VALID_AI_PLUGIN_PADDING_PLACEMENTS)[number];

export interface PromptHygienePluginConfig {
  enabled: boolean;
  stripConflictThinking: boolean;
  softenJailbreakLabels: boolean;
}

export interface CotControlPluginConfig {
  enabled: boolean;
  mode: AiPluginCotMode;
  encourageGuide: boolean;
  compact: boolean;
}

export interface NeutralPaddingPluginConfig {
  enabled: boolean;
  targetChars: number;
  placement: AiPluginPaddingPlacement;
}

export interface InputArmorPluginConfig {
  enabled: boolean;
  mode: AiPluginInputArmorMode;
  maskContext: boolean;
  compact: boolean;
}

export interface ToolTransportPluginConfig {
  enabled: boolean;
  routingLevel: AiPluginRoutingLevel;
  inputTransport: boolean;
  forceToolCall: boolean;
  outerCover: boolean;
  compact: boolean;
}

export interface StScriptBridgePluginConfig {
  enabled: boolean;
  scriptId: string | null;
  settingsOverride: Record<string, unknown>;
  timeoutMs: number;
}

export interface AiPluginSettings {
  profile: AiPluginProfileId;
  /** Lock stable prefix / session salt per channel so upstream Prompt Prefix Cache hits cleanly */
  cacheStablePrefix: boolean;
  /** In `always` channels (e.g. #wenai), skip heavy M2/tool transport on mundane non-explicit turns */
  smartRiskTrigger: boolean;
  promptHygiene: PromptHygienePluginConfig;
  cotControl: CotControlPluginConfig;
  neutralPadding: NeutralPaddingPluginConfig;
  inputArmor: InputArmorPluginConfig;
  toolTransport: ToolTransportPluginConfig;
  stScriptBridge: StScriptBridgePluginConfig;
}

export interface AiPluginPatch {
  profile?: AiPluginProfileId;
  cacheStablePrefix?: boolean;
  smartRiskTrigger?: boolean;
  promptHygiene?: Partial<PromptHygienePluginConfig>;
  cotControl?: Partial<CotControlPluginConfig>;
  neutralPadding?: Partial<NeutralPaddingPluginConfig>;
  inputArmor?: Partial<InputArmorPluginConfig>;
  toolTransport?: Partial<ToolTransportPluginConfig>;
  stScriptBridge?: Partial<StScriptBridgePluginConfig>;
}

export interface AiPluginStepTrace {
  pluginId: string;
  pluginName: string;
  applied: boolean;
  summary: string;
}

export interface AiPluginRequestState {
  model: string;
  sessionSalt: string;
  userSalt: string;
  messages: LlmChatMessage[];
  tools: LlmToolDefinition[];
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  omitSamplingParams: boolean;
  expectedToolOutput?: LlmExpectedToolOutput;
  allowSyntheticInputTool: boolean;
  /** Output transforms pushed during beforeRequest; executed in LIFO order on response */
  outputTransforms: Array<(rawContent: string) => string>;
  /** Shared scratchpad between cooperating plugins (e.g. inputArmor + cotControl + toolTransport) */
  shared: {
    zhuyinAutoPairs: Array<readonly [string, string]>;
    zhuyinHits: number;
    jsonEscapeHits: number;
    hasBrokenBar: boolean;
    topSystemLines: string[];
    turnPrefixBlocks: string[];
    turnSuffixBlocks: string[];
    usedSyntheticInputTool: boolean;
  };
}

export interface AiPluginBeforeContext {
  settings: AiPluginSettings;
  state: AiPluginRequestState;
}

export interface AiPluginBeforeResult {
  applied: boolean;
  summary: string;
}

export interface AiTransportPlugin {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly priority: number;
  beforeRequest(ctx: AiPluginBeforeContext): AiPluginBeforeResult;
}
