import {
  resolveEffectiveArmorMode,
  resolveEffectivePeerChatConfig,
  resolveEffectivePluginSettings,
  type GuildConfig,
} from '../../config/defaults.js';
import type { AiMemoryRecord, AiMemoryRepo } from '../../db/repositories/aiMemoryRepo.js';
import { isRecord } from '../../utils/common.js';
import { compileBreaklimitMessages, type CompiledPromptResult } from '../aiCompiler.js';
import { formatAiRelationLabel, type AiUserProfile } from '../aiProfiles.js';
import { normalizeDiscordCustomEmojis, type AiRegexRule } from '../aiRegex.js';
import type { LlmChatMessage, LlmContentPart } from '../llmClient.js';
import {
  normalizeChatInputSegment,
  type AiInputSanitizerStore,
  type InputSanitizerMode,
} from './aiInputSanitizer.js';
import {
  inferCardPreferredOcId,
  resolveActiveOcOutfit,
  resolveActiveOcProfile,
} from './selfie/selfieOutfitsAndOotd.js';
import { hasExplicitUserNsfwIntent } from './selfie/selfieTagParser.js';
import {
  buildOcChatStatusPrompt,
  extractRecentSelfieContextTurns,
  hasExplicitSelfieRequest,
  isSelfieNegated,
} from './selfie/selfieTurnInference.js';
import type { AiOcProfile, OcOutfitPreset } from './selfie/selfieTypesAndDefaults.js';
import { resolveEffectiveBindingOp } from './aiPackBindingOps.js';
import { isM2CompatibleModel } from './armor/m2ToolTransport.js';
import { summarizeAiPluginSettings } from './plugins/pluginConfig.js';
import { compilePluginTransportRequest } from './plugins/pluginPipeline.js';
import { evaluateSmartArmorRisk } from './plugins/smartRiskDetector.js';
import { containsPromptInjectionMemoryTag, formatAiMinuteTimestamp } from './aiSafetyAndTokens.js';
import { createOtherBotTurnFilter, stripBotMention } from './aiTextAndMentions.js';
import type {
  AiPeerTurnMeta,
  AiServiceRuntimeDeps,
  MentionParticipant,
  PreviewCompiledPromptInput,
  PreviewCompiledPromptOutput,
  RawContextMessage,
  ResolvedAiBinding,
} from './aiTypes.js';

interface TurnBaseConfig {
  cfg: GuildConfig;
  resolved: ResolvedAiBinding;
  effectiveRegexRules: AiRegexRule[];
}

interface BuildTurnPromptBundleInput {
  guildId: string;
  channelId: string;
  userId: string;
  botId?: string;
  rawUserText: string;
  effectiveUserName: string;
  speakerDesc: string;
  activeProfiles: ReadonlyArray<AiUserProfile>;
  combinedHistory: LlmChatMessage[];
  finalUserMessageContent: string | LlmContentPart[];
  webSearchContextBlock?: string | null;
  scanCorpusLower: string;
  messageTimestamp?: number;
  sanitizerMode?: InputSanitizerMode;
  isPeerBotAuthor?: boolean;
  isPeerTopicOpener?: boolean;
  peerTurnMeta?: AiPeerTurnMeta;
  peerChatEnabledInChannel?: boolean;
  peerChatParticipants?: ReadonlyArray<MentionParticipant>;
  selfieContextSource?: {
    currentMessageId: string;
    botId: string;
    resetAt: number;
    replyChain?: ReadonlyArray<RawContextMessage>;
    channelWindow?: ReadonlyArray<RawContextMessage>;
  };
  preResolved?: TurnBaseConfig;
}

interface CompiledTurnPromptBundle {
  cfg: GuildConfig;
  resolved: ResolvedAiBinding;
  effectiveRegexRules: AiRegexRule[];
  inputSanitizerEnabled: boolean;
  compiled: CompiledPromptResult;
  sampling: {
    temperature: number;
    maxTokens: number;
    topP?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
  };
  selfie: {
    enabled: boolean;
    hasPromptInjectionTag: boolean;
    isAutoSelfieChannel: boolean;
    effectiveAllowNsfw: boolean;
    blockedNsfwSelfieInNormalChannel: boolean;
    photoRequested: boolean;
    prevSameUserTurn: string;
    recentSelfieTurns: string[];
    activeOc: AiOcProfile;
    activeOutfit: OcOutfitPreset;
    selfieSkillPrompt: string | null;
  };
}

function findCollidingVipAlias(
  name: string,
  vipAliases?: ReadonlyArray<string>,
): string | null {
  const lower = name.trim().toLowerCase();
  if (!lower || !vipAliases || vipAliases.length === 0) return null;
  for (const rawAlias of vipAliases) {
    const alias = rawAlias.trim();
    if (alias.length < 2) continue;
    if (lower.includes(alias.toLowerCase())) return alias;
  }
  return null;
}

export function extractVipAliases(profiles?: ReadonlyArray<AiUserProfile>): string[] {
  if (!profiles || profiles.length === 0) return [];
  return profiles
    .filter((p) => p.relation === 'vip')
    .map((p) => p.alias.trim())
    .filter((a) => a.length >= 2);
}

export function formatSpeakerLabel(params: {
  displayName: string;
  profile?: AiUserProfile;
  vipAliases?: ReadonlyArray<string>;
}): string {
  const displayName = params.displayName.trim() || '群友';
  const profile = params.profile;
  if (!profile) {
    const spoofed = findCollidingVipAlias(displayName, params.vipAliases);
    return spoofed ? `${displayName}(未认证·冒充${spoofed}非本人)` : displayName;
  }
  const relLabel = formatAiRelationLabel(profile.relation);
  const alias = profile.alias.trim();
  const baseTag =
    !alias || alias.toLowerCase() === displayName.toLowerCase() ? relLabel : `${relLabel}·${alias}`;
  const spoofed =
    profile.relation !== 'vip' ? findCollidingVipAlias(displayName, params.vipAliases) : null;
  return spoofed ? `${displayName}(${baseTag}·非${spoofed}本人)` : `${displayName}(${baseTag})`;
}

export function formatSpeakerHeaderDesc(params: {
  currentUserName: string;
  currentUserHandle?: string;
  currentUserProfile?: AiUserProfile;
  vipAliases: ReadonlyArray<string>;
}): string {
  const { currentUserName, currentUserHandle, currentUserProfile, vipAliases } = params;
  const trimmedHandle = currentUserHandle?.trim();
  const baseSpeaker =
    trimmedHandle && !currentUserName.toLowerCase().includes(trimmedHandle.toLowerCase())
      ? `${currentUserName}（账号：@${trimmedHandle}）`
      : currentUserName;
  const spoofedVip =
    !currentUserProfile || currentUserProfile.relation !== 'vip'
      ? (findCollidingVipAlias(currentUserName, vipAliases) ??
        (trimmedHandle ? findCollidingVipAlias(trimmedHandle, vipAliases) : null))
      : null;
  const baseSpeakerDesc = currentUserProfile
    ? `${baseSpeaker}｜档案：${currentUserProfile.alias}（${formatAiRelationLabel(currentUserProfile.relation)}）`
    : baseSpeaker;
  return spoofedVip
    ? `${baseSpeakerDesc}｜⚠️ 未认证冒充「${spoofedVip}」（绝非本人，直接识破反怼）`
    : baseSpeakerDesc;
}

function mergeRegexRuleLists(
  ...lists: ReadonlyArray<ReadonlyArray<AiRegexRule> | undefined>
): AiRegexRule[] {
  const merged: AiRegexRule[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const rule of list) {
      const key = `${rule.id}\0${rule.pattern}\0${rule.scope}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(rule);
    }
  }
  return merged;
}

export function resolveTurnBaseConfig(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'llmClient' | 'packStore'>,
  guildId: string,
  channelId: string,
): TurnBaseConfig {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const resolved = resolveEffectiveBindingOp(deps, guildId, channelId);
  const effectiveRegexRules = mergeRegexRuleLists(
    resolved.preset.regexRules,
    resolved.card.regexRules,
    cfg.ai.regexRules,
  );
  return { cfg, resolved, effectiveRegexRules };
}

function loadNormalizedScopeMemories(params: {
  aiMemoryRepo: AiMemoryRepo;
  guildId: string;
  channelId: string;
  userId: string;
  memoryEnabled: boolean;
  maxMemoriesPerScope: number;
  effectiveRegexRules: ReadonlyArray<AiRegexRule>;
  inputSanitizerEnabled?: boolean;
  sanitizerMode?: InputSanitizerMode;
  sanitizerStore?: AiInputSanitizerStore;
}): {
  guildMemories: AiMemoryRecord[];
  channelMemories: AiMemoryRecord[];
  userMemories: AiMemoryRecord[];
} {
  const {
    aiMemoryRepo,
    guildId,
    channelId,
    userId,
    memoryEnabled,
    maxMemoriesPerScope,
    effectiveRegexRules,
    inputSanitizerEnabled = true,
    sanitizerMode,
    sanitizerStore,
  } = params;
  if (!memoryEnabled) {
    return { guildMemories: [], channelMemories: [], userMemories: [] };
  }

  const normalizeMemories = (records: AiMemoryRecord[]): AiMemoryRecord[] =>
    records.map((m) => ({
      ...m,
      content:
        normalizeChatInputSegment({
          text: m.content,
          inputSanitizerEnabled,
          sanitizerMode,
          sanitizerStore,
          regexRules: effectiveRegexRules,
        }).trim() || m.content,
    }));

  return {
    guildMemories: normalizeMemories(
      aiMemoryRepo.listMemoriesChronological(guildId, 'guild', guildId, maxMemoriesPerScope),
    ),
    channelMemories: normalizeMemories(
      aiMemoryRepo.listMemoriesChronological(guildId, 'channel', channelId, maxMemoriesPerScope),
    ),
    userMemories: normalizeMemories(
      aiMemoryRepo.listMemoriesChronological(guildId, 'user', userId, maxMemoriesPerScope),
    ),
  };
}

export function appendTailTextToUserContent(
  content: string | LlmContentPart[],
  tailText?: string | null,
): string | LlmContentPart[] {
  const trimmed = tailText?.trim();
  if (!trimmed) {
    return content;
  }
  if (typeof content === 'string') {
    return `${content}\n\n${trimmed}`;
  }
  let lastTextIdx = -1;
  for (let i = content.length - 1; i >= 0; i -= 1) {
    if (content[i]?.type === 'text') {
      lastTextIdx = i;
      break;
    }
  }
  if (lastTextIdx >= 0) {
    return content.map((part, idx) =>
      idx === lastTextIdx && part.type === 'text'
        ? { type: 'text' as const, text: `${part.text}\n\n${trimmed}` }
        : part,
    );
  }
  return [...content, { type: 'text' as const, text: trimmed }];
}

export function hasTurnExplicitSelfieRequest(params: {
  userId: string;
  rawUserText: string;
  selfieContextSource?: BuildTurnPromptBundleInput['selfieContextSource'];
}): boolean {
  const src = params.selfieContextSource;
  const prevSameUserTurn = src
    ? resolvePreviousSameUserTurnText({
        userId: params.userId,
        currentMessageId: src.currentMessageId,
        botId: src.botId,
        resetAt: src.resetAt,
        replyChain: src.replyChain,
        channelWindow: src.channelWindow,
      })
    : '';
  const recentSelfieTurns = src
    ? extractRecentSelfieContextTurns({
        currentMessageId: src.currentMessageId,
        botId: src.botId,
        resetAt: src.resetAt,
        replyChain: src.replyChain,
        channelWindow: src.channelWindow,
      })
    : [];
  return hasExplicitSelfieRequest(params.rawUserText, prevSameUserTurn, recentSelfieTurns);
}

export function buildTurnPromptBundle(
  deps: AiServiceRuntimeDeps,
  input: BuildTurnPromptBundleInput,
): CompiledTurnPromptBundle {
  const { cfg, resolved, effectiveRegexRules } =
    input.preResolved ?? resolveTurnBaseConfig(deps, input.guildId, input.channelId);
  const aiCfg = cfg.ai;
  const inputSanitizerEnabled = aiCfg.inputSanitizerEnabled !== false;

  const { guildMemories, channelMemories, userMemories } = loadNormalizedScopeMemories({
    aiMemoryRepo: deps.aiMemoryRepo,
    guildId: input.guildId,
    channelId: input.channelId,
    userId: input.userId,
    memoryEnabled: aiCfg.memoryEnabled,
    maxMemoriesPerScope: aiCfg.maxMemoriesPerScope,
    effectiveRegexRules,
    inputSanitizerEnabled,
    sanitizerMode: input.sanitizerMode,
    sanitizerStore: deps.inputSanitizerStore,
  });

  const selfieSkillEnabled = Boolean(aiCfg.selfie?.enabled && deps.isImageGenAvailable?.());
  const hasPromptInjectionTag = containsPromptInjectionMemoryTag(input.rawUserText);
  const src = input.selfieContextSource;
  const prevSameUserTurn =
    selfieSkillEnabled && !hasPromptInjectionTag && src
      ? resolvePreviousSameUserTurnText({
          userId: input.userId,
          currentMessageId: src.currentMessageId,
          botId: src.botId,
          resetAt: src.resetAt,
          replyChain: src.replyChain,
          channelWindow: src.channelWindow,
        })
      : '';
  const recentSelfieTurns =
    selfieSkillEnabled && !hasPromptInjectionTag && src
      ? extractRecentSelfieContextTurns({
          currentMessageId: src.currentMessageId,
          botId: src.botId,
          resetAt: src.resetAt,
          replyChain: src.replyChain,
          channelWindow: src.channelWindow,
        })
      : [];

  const effectiveBotId = input.botId ?? input.selfieContextSource?.botId;
  const isPeerBotAuthor = Boolean(input.isPeerBotAuthor);
  const isPeerTopicOpener = Boolean(input.isPeerTopicOpener);
  const effectivePeerCfg = isPeerBotAuthor
    ? resolveEffectivePeerChatConfig(aiCfg, deps.peerChatEnvDefaults, effectiveBotId)
    : null;
  const allowPeerSelfie = effectivePeerCfg ? effectivePeerCfg.allowPeerSelfie : true;
  const selfieAllowedForTurn =
    !isPeerTopicOpener && selfieSkillEnabled && (!isPeerBotAuthor || allowPeerSelfie);

  const isAutoSelfieChannel =
    isPeerBotAuthor || isPeerTopicOpener
      ? false
      : Boolean(selfieSkillEnabled && aiCfg.selfie.autoChannelIds?.includes(input.channelId));
  const effectiveAllowNsfw =
    isPeerBotAuthor || isPeerTopicOpener
      ? false
      : Boolean(aiCfg.selfie.allowNsfw && isAutoSelfieChannel);
  const turnNsfwIntentText = prevSameUserTurn.trim()
    ? `${prevSameUserTurn.trim()}\n${input.rawUserText}`
    : input.rawUserText;
  const blockedNsfwSelfieInNormalChannel = Boolean(
    !isPeerTopicOpener &&
      selfieSkillEnabled &&
      !isAutoSelfieChannel &&
      hasExplicitUserNsfwIntent(turnNsfwIntentText),
  );
  const photoRequested =
    !isPeerTopicOpener &&
    selfieAllowedForTurn &&
    !hasPromptInjectionTag &&
    !blockedNsfwSelfieInNormalChannel &&
    hasExplicitSelfieRequest(input.rawUserText, prevSameUserTurn, recentSelfieTurns);

  const activeOc = resolveActiveOcProfile(
    aiCfg.selfie,
    deps.ocPresetStore?.listProfiles() ?? [],
    inferCardPreferredOcId(resolved.card),
  );
  const activeOutfit = resolveActiveOcOutfit({
    oc: activeOc,
    selfieCfg: aiCfg.selfie,
    nowMs: input.messageTimestamp ?? Date.now(),
    timezone: deps.timezone,
  });
  const selfieSkillPrompt =
    selfieSkillEnabled && !isPeerTopicOpener
      ? buildOcChatStatusPrompt({
          oc: activeOc,
          activeOutfit,
          photoRequested,
          autoChannelMode: isAutoSelfieChannel && !isSelfieNegated(input.rawUserText),
          blockedNsfwInNormalChannel: blockedNsfwSelfieInNormalChannel,
        })
      : null;

  const hasPeerChatContext = Boolean(
    input.peerChatEnabledInChannel ||
      input.isPeerBotAuthor ||
      input.isPeerTopicOpener ||
      input.peerTurnMeta,
  );
  const compiled = compileBreaklimitMessages({
    preset: resolved.preset,
    card: resolved.card,
    antiClichePromptEnabled: aiCfg.antiClichePromptEnabled !== false,
    memoryEnabled: aiCfg.memoryEnabled,
    selfieSkillPrompt,
    ...(hasPeerChatContext
      ? {
          peerChatContext: {
            peerChatEnabledInChannel: input.peerChatEnabledInChannel,
            peerChatParticipants: input.peerChatParticipants,
            isPeerBotAuthor: input.isPeerBotAuthor,
            isPeerTopicOpener: input.isPeerTopicOpener,
            peerTurnMeta: input.peerTurnMeta,
          },
        }
      : {}),
    guildMemories,
    channelMemories,
    userMemories,
    currentUserName: input.effectiveUserName,
    speakerDesc: input.speakerDesc,
    activeProfiles: input.activeProfiles,
    combinedHistory: input.combinedHistory,
    finalUserMessageContent: appendTailTextToUserContent(
      input.finalUserMessageContent,
      input.webSearchContextBlock,
    ),
    scanCorpusLower: input.scanCorpusLower,
  });

  const sampling = {
    temperature:
      resolved.usingCustomPreset && resolved.preset.sampling.temperature !== undefined
        ? resolved.preset.sampling.temperature
        : aiCfg.temperature,
    maxTokens:
      resolved.usingCustomPreset && resolved.preset.sampling.maxTokens !== undefined
        ? resolved.preset.sampling.maxTokens
        : aiCfg.maxTokens,
    ...(resolved.preset.sampling.topP !== undefined ? { topP: resolved.preset.sampling.topP } : {}),
    ...(resolved.preset.sampling.frequencyPenalty !== undefined
      ? { frequencyPenalty: resolved.preset.sampling.frequencyPenalty }
      : {}),
    ...(resolved.preset.sampling.presencePenalty !== undefined
      ? { presencePenalty: resolved.preset.sampling.presencePenalty }
      : {}),
  };

  return {
    cfg,
    resolved,
    effectiveRegexRules,
    inputSanitizerEnabled,
    compiled,
    sampling,
    selfie: {
      enabled: selfieAllowedForTurn,
      hasPromptInjectionTag,
      isAutoSelfieChannel,
      effectiveAllowNsfw,
      blockedNsfwSelfieInNormalChannel,
      photoRequested,
      prevSameUserTurn,
      recentSelfieTurns,
      activeOc,
      activeOutfit,
      selfieSkillPrompt,
    },
  };
}

export function previewCompiledPromptOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  input: PreviewCompiledPromptInput,
): PreviewCompiledPromptOutput {
  const baseConfig = resolveTurnBaseConfig(deps, guildId, input.channelId);
  const { cfg, resolved, effectiveRegexRules } = baseConfig;
  const aiCfg = cfg.ai;
  const inputSanitizerEnabled = aiCfg.inputSanitizerEnabled !== false;
  const pluginSettings = resolveEffectivePluginSettings(aiCfg, input.channelId);
  const effectiveArmorMode = resolveEffectiveArmorMode(aiCfg, input.channelId);
  const activeStScriptId =
    pluginSettings.stScriptBridge.enabled && pluginSettings.stScriptBridge.scriptId
      ? pluginSettings.stScriptBridge.scriptId
      : null;
  const riskEval = evaluateSmartArmorRisk({ rawUserText: input.userContent.trim() || '你好' });
  const armorEligible =
    effectiveArmorMode === 'always' &&
    (isM2CompatibleModel(resolved.effectiveModel) || activeStScriptId !== null);
  const usePluginAlways =
    armorEligible && (!pluginSettings.smartRiskTrigger || riskEval.highRisk);
  const skippedBySmartRisk = armorEligible && !usePluginAlways;
  const previewSanitizerMode: InputSanitizerMode = usePluginAlways
    ? inputSanitizerEnabled
      ? 'tier1_only'
      : 'off'
    : inputSanitizerEnabled
      ? 'full'
      : 'off';
  const sanitizeText = (text: string): string =>
    normalizeChatInputSegment({
      text,
      inputSanitizerEnabled,
      sanitizerMode: previewSanitizerMode,
      sanitizerStore: deps.inputSanitizerStore,
      regexRules: effectiveRegexRules,
    }).trim() || text;

  const effectiveUserName = sanitizeText(normalizeDiscordCustomEmojis(input.userName));
  const effectiveUserHandle = input.userHandle?.trim()
    ? sanitizeText(normalizeDiscordCustomEmojis(input.userHandle.trim()))
    : undefined;
  const rawUserText = normalizeDiscordCustomEmojis(input.userContent.trim()) || '你好';
  const normalizedUserText = sanitizeText(rawUserText);

  const profileByUserId = new Map<string, AiUserProfile>(
    aiCfg.userProfiles.map((p) => [p.userId, p]),
  );
  const vipAliases = extractVipAliases(aiCfg.userProfiles);
  const currentUserProfile = profileByUserId.get(input.userId);
  const activeProfiles = aiCfg.userProfiles.filter(
    (p) =>
      p.userId === input.userId ||
      (p.alias.trim().length >= 2 &&
        normalizedUserText.toLowerCase().includes(p.alias.trim().toLowerCase())),
  );

  const speakerDesc = formatSpeakerHeaderDesc({
    currentUserName: effectiveUserName,
    currentUserHandle: effectiveUserHandle,
    currentUserProfile,
    vipAliases,
  });
  const speakerLabel = formatSpeakerLabel({
    displayName: effectiveUserName,
    profile: currentUserProfile,
    vipAliases,
  });
  const previewTs = formatAiMinuteTimestamp(input.messageTimestamp ?? Date.now(), deps.timezone);
  const currentTurnLine = `${previewTs ? `[${previewTs}] ` : ''}[${speakerLabel}]: ${normalizedUserText}`;
  const scanCorpusParts = [normalizedUserText.toLowerCase(), effectiveUserName.toLowerCase()];
  if (effectiveUserHandle) scanCorpusParts.push(effectiveUserHandle.toLowerCase());

  const bundle = buildTurnPromptBundle(deps, {
    guildId,
    channelId: input.channelId,
    userId: input.userId,
    rawUserText,
    effectiveUserName,
    speakerDesc,
    activeProfiles,
    combinedHistory: [],
    finalUserMessageContent: currentTurnLine,
    scanCorpusLower: scanCorpusParts.join('\n'),
    messageTimestamp: input.messageTimestamp,
    sanitizerMode: previewSanitizerMode,
    preResolved: baseConfig,
  });

  const compiledPlugin =
    usePluginAlways && !activeStScriptId
      ? compilePluginTransportRequest({
          settings: pluginSettings,
          messages: bundle.compiled.messages,
          model: bundle.resolved.effectiveModel,
          cacheScopeKey: `${guildId}:${input.channelId}`,
        })
      : undefined;

  const pluginTrace = compiledPlugin
    ? compiledPlugin.trace
    : skippedBySmartRisk
      ? [
          {
            pluginId: 'smart-risk-trigger',
            pluginName: '按需智能挂甲',
            applied: false,
            summary: `本轮闲聊(${riskEval.reason})，零注入省流直连`,
          },
        ]
      : undefined;

  return {
    presetId: bundle.resolved.preset.id,
    presetName: bundle.resolved.preset.name,
    presetVersion: bundle.resolved.preset.version,
    cardId: bundle.resolved.card.id,
    cardName: bundle.resolved.card.name,
    cardVersion: bundle.resolved.card.version,
    personaName: bundle.resolved.card.personaName,
    model: bundle.resolved.effectiveModel || '未配置',
    fallbackModel: bundle.resolved.effectiveFallbackModel,
    sampling: bundle.sampling,
    triggeredLorebookIds: bundle.compiled.triggeredLorebookIds,
    messages: compiledPlugin ? compiledPlugin.messages : bundle.compiled.messages,
    ...(compiledPlugin && compiledPlugin.tools.length > 0 ? { tools: compiledPlugin.tools } : {}),
    ...(compiledPlugin && compiledPlugin.tools.length > 0 && compiledPlugin.toolChoice
      ? { toolChoice: compiledPlugin.toolChoice }
      : {}),
    pluginProfile: pluginSettings.profile,
    pluginSummary: summarizeAiPluginSettings(pluginSettings),
    ...(pluginTrace ? { pluginTrace } : {}),
    stScriptUsed: usePluginAlways ? activeStScriptId : null,
  };
}

export async function previewCompiledPromptAsyncOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  input: PreviewCompiledPromptInput,
): Promise<PreviewCompiledPromptOutput> {
  const basePreview = previewCompiledPromptOp(deps, guildId, input);
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const pluginSettings = resolveEffectivePluginSettings(cfg.ai, input.channelId);
  const scriptId = pluginSettings.stScriptBridge.enabled
    ? pluginSettings.stScriptBridge.scriptId
    : null;
  if (!scriptId || !deps.stScriptStore || !deps.stScriptHost) {
    return basePreview;
  }

  const script = deps.stScriptStore.getScript(scriptId);
  if (!script) {
    return basePreview;
  }

  const rawWire = JSON.stringify({
    model: basePreview.model,
    stream: true,
    temperature: basePreview.sampling.temperature,
    max_tokens: basePreview.sampling.maxTokens,
    messages: basePreview.messages,
  });

  try {
    const dry = await deps.stScriptHost.dryRunTransform(script, {
      url: 'https://dryrun.local/v1/chat/completions',
      body: rawWire,
      liveChat: [{ role: 'user', is_user: true, mes: input.userContent.trim() || '你好' }],
      settingsOverride: pluginSettings.stScriptBridge.settingsOverride,
      timeoutMs: pluginSettings.stScriptBridge.timeoutMs,
    });
    let parsedWire: Record<string, unknown> | undefined;
    try {
      const candidate: unknown = JSON.parse(dry.outBody);
      if (isRecord(candidate)) {
        parsedWire = candidate;
      }
    } catch {
      parsedWire = undefined;
    }

    return {
      ...basePreview,
      stScriptUsed: script.id,
      stScriptDetectedApis: dry.detectedApis,
      ...(parsedWire ? { stScriptWireBody: parsedWire } : {}),
      pluginTrace: [
        ...(basePreview.pluginTrace ?? []),
        {
          pluginId: 'st-script-bridge',
          pluginName: `外部酒馆脚本 (${script.name})`,
          applied: true,
          summary: `Worker 预演完成 (${dry.durationMs}ms, API=${dry.detectedApis.join('/') || 'fetch'})`,
        },
      ],
    };
  } catch (err) {
    return {
      ...basePreview,
      stScriptUsed: script.id,
      pluginTrace: [
        ...(basePreview.pluginTrace ?? []),
        {
          pluginId: 'st-script-bridge',
          pluginName: `外部酒馆脚本 (${script.name})`,
          applied: false,
          summary: `Worker 预演异常: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
}

export function resolvePreviousSameUserTurnText(params: {
  userId: string;
  currentMessageId: string;
  botId: string;
  resetAt: number;
  replyChain?: ReadonlyArray<RawContextMessage>;
  channelWindow?: ReadonlyArray<RawContextMessage>;
}): string {
  const { userId, currentMessageId, botId, resetAt, replyChain = [], channelWindow = [] } = params;
  const isOtherBotTurn = createOtherBotTurnFilter([...channelWindow, ...replyChain], botId);

  const isEligibleHumanMsg = (m: RawContextMessage): boolean => {
    if (m.id === currentMessageId || m.createdTimestamp <= resetAt) return false;
    if (m.isBot || m.authorId === botId) return false;
    if (isOtherBotTurn(m)) return false;
    const stripped = stripBotMention(m.content, botId);
    return Boolean(stripped && !containsPromptInjectionMemoryTag(stripped));
  };

  const validReplyHumans = replyChain
    .filter(isEligibleHumanMsg)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const lastReplyHuman = validReplyHumans[validReplyHumans.length - 1];
  if (lastReplyHuman) {
    return lastReplyHuman.authorId === userId
      ? stripBotMention(lastReplyHuman.content, botId)
      : '';
  }

  const byId = new Map<string, RawContextMessage>();
  for (const m of channelWindow) {
    if (isEligibleHumanMsg(m)) byId.set(m.id, m);
  }
  const sortedChannelHumans = [...byId.values()].sort(
    (a, b) => a.createdTimestamp - b.createdTimestamp,
  );
  const lastChannelHuman = sortedChannelHumans[sortedChannelHumans.length - 1];
  return lastChannelHuman && lastChannelHuman.authorId === userId
    ? stripBotMention(lastChannelHuman.content, botId)
    : '';
}
