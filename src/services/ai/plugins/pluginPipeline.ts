import crypto from 'node:crypto';
import { supportsSyntheticInputTool } from '../armor/m2ToolTransport.js';
import type {
  LlmChatMessage,
  LlmContentPart,
  LlmExpectedToolOutput,
  LlmToolDefinition,
} from '../../llmClient.js';
import { cotControlPlugin } from './builtin/cotControlPlugin.js';
import { inputArmorPlugin } from './builtin/inputArmorPlugin.js';
import { neutralPaddingPlugin } from './builtin/neutralPaddingPlugin.js';
import { promptHygienePlugin } from './builtin/promptHygienePlugin.js';
import { toolTransportPlugin } from './builtin/toolTransportPlugin.js';
import type {
  AiPluginRequestState,
  AiPluginSettings,
  AiPluginStepTrace,
  AiTransportPlugin,
} from './pluginTypes.js';

export const BUILTIN_TRANSPORT_PLUGINS: readonly AiTransportPlugin[] = [
  promptHygienePlugin,
  neutralPaddingPlugin,
  inputArmorPlugin,
  cotControlPlugin,
  toolTransportPlugin,
].sort((a, b) => a.priority - b.priority);

function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function stableHex(seed: string, length: number): string {
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, length);
}

function cloneMessages(messages: readonly LlmChatMessage[]): LlmChatMessage[] {
  return messages.map((msg) => ({
    ...msg,
    content: Array.isArray(msg.content) ? msg.content.map((p) => ({ ...p })) : msg.content,
  }));
}

function applyRemainingTurnWrappers(state: AiPluginRequestState): void {
  const prefixes = state.shared.turnPrefixBlocks;
  const suffixes = state.shared.turnSuffixBlocks;
  if (prefixes.length === 0 && suffixes.length === 0) return;

  let lastUserIdx = -1;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    if (state.messages[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return;

  const target = state.messages[lastUserIdx]!;
  if (typeof target.content === 'string') {
    const parts = [...prefixes, target.content, ...suffixes].filter(Boolean);
    state.messages[lastUserIdx] = { ...target, content: parts.join('\n\n') };
  } else if (Array.isArray(target.content)) {
    const nextParts: LlmContentPart[] = [
      ...(prefixes.length > 0 ? [{ type: 'text' as const, text: `${prefixes.join('\n\n')}\n\n` }] : []),
      ...target.content,
      ...(suffixes.length > 0 ? [{ type: 'text' as const, text: `\n\n${suffixes.join('\n\n')}` }] : []),
    ];
    state.messages[lastUserIdx] = { ...target, content: nextParts };
  }
}

function applyTopSystemLines(state: AiPluginRequestState): void {
  const lines = state.shared.topSystemLines.filter((l) => l.trim().length > 0);
  if (lines.length === 0) return;
  const headerText = lines.join('\n');

  const first = state.messages[0];
  if (first && first.role === 'system' && typeof first.content === 'string') {
    state.messages[0] = {
      ...first,
      content: first.content.trim() ? `${headerText}\n\n${first.content}` : headerText,
    };
    return;
  }

  state.messages = [{ role: 'system', content: headerText }, ...state.messages];
}

export interface CompiledPluginTransportRequest {
  messages: LlmChatMessage[];
  tools: LlmToolDefinition[];
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  userSalt: string;
  omitSamplingParams: boolean;
  expectedToolOutput?: LlmExpectedToolOutput;
  usedSyntheticInputTool: boolean;
  transformOutputText: (rawContent: string) => string;
  trace: AiPluginStepTrace[];
}

export function compilePluginTransportRequest(params: {
  settings: AiPluginSettings;
  messages: readonly LlmChatMessage[];
  model: string;
  sessionSalt?: string;
  cacheScopeKey?: string;
  includeSyntheticInputTool?: boolean;
  plugins?: readonly AiTransportPlugin[];
}): CompiledPluginTransportRequest {
  const plugins = params.plugins
    ? [...params.plugins].sort((a, b) => a.priority - b.priority)
    : BUILTIN_TRANSPORT_PLUGINS;

  const stableKey = params.cacheScopeKey?.trim();
  const useStableSalt = Boolean(params.settings.cacheStablePrefix && stableKey);
  const sessionSalt =
    params.sessionSalt?.trim() ||
    (useStableSalt ? `SID_${stableHex(`sid:${stableKey}`, 8)}` : `SID_${randomHex(8)}`);
  const userSalt = useStableSalt
    ? `u_${stableHex(`usr:${stableKey}`, 12)}`
    : `u_${randomHex(12)}`;

  const state: AiPluginRequestState = {
    model: params.model,
    sessionSalt,
    userSalt,
    messages: cloneMessages(params.messages),
    tools: [],
    omitSamplingParams: false,
    allowSyntheticInputTool:
      params.includeSyntheticInputTool ?? supportsSyntheticInputTool(params.model),
    outputTransforms: [],
    shared: {
      zhuyinAutoPairs: [],
      zhuyinHits: 0,
      jsonEscapeHits: 0,
      hasBrokenBar: false,
      topSystemLines: [],
      turnPrefixBlocks: [],
      turnSuffixBlocks: [],
      usedSyntheticInputTool: false,
    },
  };

  const trace: AiPluginStepTrace[] = [];
  for (const plugin of plugins) {
    const res = plugin.beforeRequest({ settings: params.settings, state });
    trace.push({
      pluginId: plugin.id,
      pluginName: plugin.name,
      applied: res.applied,
      summary: res.summary,
    });
  }

  applyRemainingTurnWrappers(state);
  applyTopSystemLines(state);

  const transforms = [...state.outputTransforms].reverse();
  const transformOutputText = (rawContent: string): string => {
    let out = rawContent;
    for (const fn of transforms) {
      out = fn(out);
    }
    return out;
  };

  return {
    messages: state.messages,
    tools: state.tools,
    ...(state.toolChoice !== undefined ? { toolChoice: state.toolChoice } : {}),
    userSalt: state.userSalt,
    omitSamplingParams: state.omitSamplingParams,
    ...(state.expectedToolOutput ? { expectedToolOutput: state.expectedToolOutput } : {}),
    usedSyntheticInputTool: state.shared.usedSyntheticInputTool,
    transformOutputText,
    trace,
  };
}
