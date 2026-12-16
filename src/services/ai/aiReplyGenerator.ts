import {
  resolveEffectiveArmorMode,
  resolveEffectivePluginSettings,
  resolveEffectiveWebSearchEnabled,
  sanitizeAiWebSearchConfig,
} from '../../config/defaults.js';
import { stripCotBlocks } from '../aiCompiler.js';
import type { AiRegexRule } from '../aiRegex.js';
import { mergeAssistantReasoning } from './aiChatArchive.js';
import {
  normalizeChatInputSegment,
  type InputSanitizerMode,
} from './aiInputSanitizer.js';
import { unmaskM2Output } from './armor/m2MaskAndZhuyin.js';
import {
  isM2CompatibleModel,
  supportsSyntheticInputTool,
} from './armor/m2ToolTransport.js';
import { decodeUnicodeEscapes } from './plugins/builtin/inputArmorPlugin.js';
import { stripLeakedNeutralPadding } from './plugins/builtin/neutralPaddingPlugin.js';
import { stripOuterCoverText } from './plugins/builtin/toolTransportPlugin.js';
import { BUILTIN_PLUGIN_PROFILES } from './plugins/pluginConfig.js';
import { compilePluginTransportRequest } from './plugins/pluginPipeline.js';
import { evaluateSmartArmorRisk } from './plugins/smartRiskDetector.js';
import type { AiPluginSettings, AiPluginStepTrace } from './plugins/pluginTypes.js';
import type { StLiveChatFloor } from './plugins/stScriptHost/stScriptHost.js';
import {
  LlmError,
  mergeLlmUsage,
  type LlmChatMessage,
  type LlmChatRequestOverride,
  type LlmChatResponse,
  type LlmContentPart,
  type LlmErrorCode,
  type LlmUsage,
} from '../llmClient.js';
import { splitLeakedEnglishThoughtPrefix } from './llmParsingAndUsage.js';
import type { PresetCotStripConfig } from './packs/packTypesAndBuiltins.js';
import { listBuiltinOcPoses } from './selfie/selfiePresetStore.js';
import { resolveTurnSelfiePromptOp } from './selfie/selfieShotPlanner.js';
import { prepareReplyTurnContext } from './aiHistoryAndVision.js';
import type { MemoryExtractorSpeakerRelation } from './aiMemoryExtractor.js';
import { hasPeerEndTag } from './aiPeerChatCoordinator.js';
import {
  buildRefusalSoftLandingMessages,
  calculateUsageCostUsd,
  computeReplyUsage,
  containsPromptInjectionMemoryTag,
  isFreeTierAiModel,
  isLikelyLeadingRefusalPrefix,
  isPotentiallyIncompleteRefusalPrefix,
  isSafetyRefusalReply,
} from './aiSafetyAndTokens.js';
import {
  buildTurnPromptBundle,
  hasTurnExplicitSelfieRequest,
  resolveTurnBaseConfig,
} from './aiSystemPromptBuilder.js';
import {
  cleanAiOutput,
  downgradeOutgoingPeerMentions,
  extractMemoryTags,
  resolveOutgoingMentions,
  splitDiscordMessage,
} from './aiTextAndMentions.js';
import {
  EMPTY_AI_MEMORY_ONLY_FALLBACK,
  EMPTY_AI_REPLY_FALLBACK,
  EMPTY_AI_SELFIE_ONLY_FALLBACK,
  MAX_DEBUG_TRACES,
  type AiReplyVoiceModeOptions,
  type AiSearchDebugTrace,
  type AiServiceRuntimeDeps,
  type ChannelDebugTrace,
  type ExtractedMemoryTag,
  type GenerateAiReplyInput,
  type GenerateAiReplyResult,
  type RawContextMessage,
} from './aiTypes.js';
import type { WebSearchSourceRef, WebSearchTurnResult } from './search/searchTypes.js';

interface CleanedCompletionResult {
  cotStripped: { cleaned: string; extractedCot: string };
  tags: ExtractedMemoryTag[];
  cleanedText: string;
  modelRequestedPeerEnd: boolean;
  isNonEmpty: boolean;
}

export function createMemoizedCompletionExtractor(
  compute: (rawContent: string) => CleanedCompletionResult,
): (rawContent: string) => CleanedCompletionResult {
  let cached: { rawContent: string; result: CleanedCompletionResult } | null = null;
  return (rawContent: string): CleanedCompletionResult => {
    if (cached !== null && cached.rawContent === rawContent) {
      return cached.result;
    }
    const result = compute(rawContent);
    cached = { rawContent, result };
    return result;
  };
}

const LEADING_ENG_THOUGHT_HEADING_RE = /^\*\*[A-Z][A-Za-z0-9 &/'’-]{1,76}\*\*\s*\n/;
const INCOMPLETE_ENG_THOUGHT_HEADING_RE = /^\*\*[A-Z][A-Za-z0-9 &/'’-]{0,76}\*{0,2}\s*$/;
const TRAILING_UNCLOSED_INTERNAL_TAG_RE =
  /\[(?:MEMORY|VOICE|IMAGE|USAGE|SELFIE|OC_IMAGE|PEER_END)(?::[^\]]*)?$/i;

export function buildRecentRawHistoryForRisk(params: {
  replyChain?: ReadonlyArray<RawContextMessage>;
  channelWindow?: ReadonlyArray<RawContextMessage>;
  currentMessageId: string;
  botId: string;
  resetAt: number;
}): LlmChatMessage[] {
  const { replyChain = [], channelWindow = [], currentMessageId, botId, resetAt } = params;
  const dedupedRiskHistory = new Map<string, RawContextMessage>();
  for (const m of [...replyChain, ...channelWindow]) {
    if (m.id === currentMessageId || m.createdTimestamp <= resetAt) continue;
    if (!dedupedRiskHistory.has(m.id)) {
      dedupedRiskHistory.set(m.id, m);
    }
  }
  return [...dedupedRiskHistory.values()]
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .slice(-2)
    .map((m) => ({
      role: m.authorId === botId ? ('assistant' as const) : ('user' as const),
      content: m.content,
    }));
}

function appendVoiceStyleHintToUserContent(
  content: string | LlmContentPart[],
  voiceMode?: AiReplyVoiceModeOptions,
): string | LlmContentPart[] {
  if (!voiceMode?.enabled) {
    return content;
  }
  const styleHint = voiceMode.styleHint?.trim();
  if (!styleHint) {
    return content;
  }
  if (typeof content === 'string') {
    return `${content}\n\n${styleHint}`;
  }
  let appended = false;
  const updated = content.map((part) => {
    if (!appended && part.type === 'text') {
      appended = true;
      return { type: 'text' as const, text: `${part.text}\n\n${styleHint}` };
    }
    return part;
  });
  return appended ? updated : [{ type: 'text' as const, text: styleHint }, ...content];
}

function isPartialLeadingCotOpenTag(trimmedStart: string, cotTags: ReadonlyArray<string>): boolean {
  if (!trimmedStart.startsWith('<') || trimmedStart.length > 32) {
    return false;
  }
  const lower = trimmedStart.toLowerCase();
  if ('<|channel>thought'.startsWith(lower) || '<|thought|>'.startsWith(lower)) {
    return true;
  }
  return cotTags.some(
    (tag) => `<${tag}>`.startsWith(lower) || (lower.startsWith(`<${tag} `) && !lower.includes('>')),
  );
}

function findEarliestUnclosedCotMarkerIndex(
  text: string,
  cotTags: ReadonlyArray<string>,
): number {
  let earliest = -1;
  const record = (idx: number): void => {
    if (idx >= 0 && (earliest < 0 || idx < earliest)) {
      earliest = idx;
    }
  };

  record(text.search(/<\|channel>thought\b/i));
  record(text.search(/<\|thought\|>/i));
  if (cotTags.length > 0) {
    const xmlOpenRe = new RegExp(`<(?:${cotTags.join('|')})(?:\\s[^>]*)?>`, 'i');
    record(text.search(xmlOpenRe));
  }
  return earliest;
}

function extractStreamableVisibleText(params: {
  accumulatedPlainText: string;
  renderedPrefill: string | null;
  keepPrefillInReply: boolean;
  cotStrip: PresetCotStripConfig;
  personaName: string;
  effectiveRegexRules: ReadonlyArray<AiRegexRule>;
}): { ready: boolean; cleanedSoFar: string; extractedCotLen: number } {
  const {
    accumulatedPlainText,
    renderedPrefill,
    keepPrefillInReply,
    cotStrip,
    personaName,
    effectiveRegexRules,
  } = params;

  const combinedRaw =
    renderedPrefill !== null ? `${renderedPrefill}${accumulatedPlainText}` : accumulatedPlainText;
  const cotStripped = stripCotBlocks(combinedRaw, cotStrip);
  let working = cotStripped.cleaned.trimStart();

  if (!working) {
    return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
  }

  if (cotStrip.enabled) {
    const cotTags = [
      ...new Set(
        [...cotStrip.tags, 'thought']
          .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase())
          .filter(Boolean),
      ),
    ];

    const unclosedIdx = findEarliestUnclosedCotMarkerIndex(working, cotTags);
    if (unclosedIdx === 0) {
      return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
    }
    if (unclosedIdx > 0) {
      working = working.slice(0, unclosedIdx).trimEnd();
    } else if (isPartialLeadingCotOpenTag(working, cotTags)) {
      return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
    }
  }

  if (!working) {
    return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
  }

  // Wait out leaked English Gemini thought headers (`**Heading**\n\nEnglish paragraph...`)
  if (working === '*' || working === '**' || INCOMPLETE_ENG_THOUGHT_HEADING_RE.test(working)) {
    return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
  }
  if (LEADING_ENG_THOUGHT_HEADING_RE.test(working)) {
    const split = splitLeakedEnglishThoughtPrefix(working);
    if (!split.extractedThought) {
      return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
    }
    if (
      /^[A-Za-z]{2,}\s+[A-Za-z]/.test(split.remainingText) &&
      !isLikelyLeadingRefusalPrefix(split.remainingText)
    ) {
      return { ready: false, cleanedSoFar: '', extractedCotLen: cotStripped.extractedCot.length };
    }
    working = split.remainingText;
  }

  if (renderedPrefill !== null && !keepPrefillInReply) {
    const trimmedPrefill = renderedPrefill.trim();
    if (trimmedPrefill && working.startsWith(trimmedPrefill)) {
      working = working.slice(trimmedPrefill.length).trimStart();
    }
  }

  working = working.replace(TRAILING_UNCLOSED_INTERNAL_TAG_RE, '');
  const cleanedSoFar = cleanAiOutput(working, personaName, effectiveRegexRules);
  return {
    ready: true,
    cleanedSoFar,
    extractedCotLen: cotStripped.extractedCot.length,
  };
}

function saveChannelDebugTrace(
  debugTraces: Map<string, ChannelDebugTrace>,
  trace: ChannelDebugTrace,
): void {
  const key = `${trace.guildId}:${trace.channelId}`;
  if (debugTraces.has(key)) {
    debugTraces.delete(key);
  } else if (debugTraces.size >= MAX_DEBUG_TRACES) {
    const oldestKey = debugTraces.keys().next().value;
    if (oldestKey !== undefined) {
      debugTraces.delete(oldestKey);
    }
  }
  debugTraces.set(key, trace);
}

export async function generateAiReplyOp(
  deps: AiServiceRuntimeDeps,
  input: GenerateAiReplyInput,
  botId = 'bot',
): Promise<GenerateAiReplyResult> {
  const baseConfig = resolveTurnBaseConfig(deps, input.guildId, input.channelId);
  const { cfg, resolved, effectiveRegexRules } = baseConfig;
  const aiCfg = cfg.ai;
  const voiceModelOverride = input.voiceMode?.enabled ? input.voiceMode.modelOverride?.trim() : '';
  const effectiveModel = voiceModelOverride || resolved.effectiveModel;
  const effectiveFallbackModel =
    resolved.effectiveFallbackModel && resolved.effectiveFallbackModel !== effectiveModel
      ? resolved.effectiveFallbackModel
      : null;

  if (!deps.llmClient.isConfigured() || !effectiveModel) {
    return {
      ok: false,
      errorCode: 'not_configured',
      errorMessage: 'AI 对话功能暂未配置完成，请联系服务器管理员检查服务设置。',
    };
  }

  if (input.abortSignal?.aborted) {
    return {
      ok: false,
      errorCode: 'aborted',
      errorMessage: 'AI 回复已被中止。',
      errorDetail: 'LLM request aborted by caller signal',
    };
  }

  const resetAt = deps.aiMemoryRepo.getChannelResetAt(input.guildId, input.channelId);
  const configuredArmorMode = resolveEffectiveArmorMode(aiCfg, input.channelId);
  const effectivePluginSettings = resolveEffectivePluginSettings(aiCfg, input.channelId);
  const activeStScript =
    effectivePluginSettings.stScriptBridge.enabled &&
    effectivePluginSettings.stScriptBridge.scriptId &&
    deps.stScriptHost
      ? deps.stScriptStore?.getScript(effectivePluginSettings.stScriptBridge.scriptId) ?? null
      : null;
  const effectiveArmorMode =
    isM2CompatibleModel(effectiveModel) || activeStScript !== null ? configuredArmorMode : 'off';
  const recentRawHistoryForRisk = buildRecentRawHistoryForRisk({
    replyChain: input.replyChain,
    channelWindow: input.channelWindow,
    currentMessageId: input.messageId,
    botId,
    resetAt,
  });
  const smartRiskEval = evaluateSmartArmorRisk({
    rawUserText: input.userContent,
    recentHistory: recentRawHistoryForRisk,
  });
  const engageArmorOnFirstAttempt =
    effectiveArmorMode === 'always' &&
    (!effectivePluginSettings.smartRiskTrigger || smartRiskEval.highRisk);
  const losslessSanitizerMode: InputSanitizerMode =
    aiCfg.inputSanitizerEnabled !== false ? 'tier1_only' : 'off';

  const turnCtx = await prepareReplyTurnContext({
    input,
    aiCfg,
    botId,
    resetAt,
    timezone: deps.timezone,
    effectiveRegexRules,
    ...(engageArmorOnFirstAttempt ? { sanitizerMode: losslessSanitizerMode } : {}),
    sanitizerStore: deps.inputSanitizerStore,
    fetchFn: deps.fetchFn,
  });
  if (input.abortSignal?.aborted) {
    return {
      ok: false,
      errorCode: 'aborted',
      errorMessage: 'AI 回复已被中止。',
      errorDetail: 'LLM request aborted by caller signal',
    };
  }
  const { rawUserText } = turnCtx;
  const selfieContextSource = {
    currentMessageId: input.messageId,
    botId,
    resetAt,
    replyChain: input.replyChain,
    channelWindow: input.channelWindow,
  };

  let searchRes: WebSearchTurnResult | null = null;
  let searchTrace: AiSearchDebugTrace | undefined;
  if (deps.webSearchService?.isEnabled()) {
    let skippedReason: string | undefined;
    if (input.isPeerBotAuthor || input.isPeerTopicOpener) {
      skippedReason = 'peer_bot';
    } else if (!resolveEffectiveWebSearchEnabled(aiCfg, input.channelId)) {
      skippedReason = 'channel_disabled';
    } else if (containsPromptInjectionMemoryTag(rawUserText)) {
      skippedReason = 'prompt_injection';
    } else if (
      hasTurnExplicitSelfieRequest({
        userId: input.userId,
        rawUserText,
        selfieContextSource,
      })
    ) {
      skippedReason = 'selfie_request';
    }

    if (skippedReason) {
      searchTrace = {
        searched: false,
        usedDirectUrl: false,
        queries: [],
        latencyMs: 0,
        cacheHit: false,
        skippedReason,
      };
    } else {
      try {
        searchRes = await deps.webSearchService.runTurn({
          rawUserText,
          recentContext: turnCtx.recentSearchContext,
          timezone: deps.timezone,
          ...(input.messageTimestamp !== undefined ? { nowMs: input.messageTimestamp } : {}),
          voiceMode: Boolean(input.voiceMode?.enabled),
          ...(input.abortSignal ? { signal: input.abortSignal } : {}),
        });
        searchTrace = {
          searched: searchRes.searched,
          usedDirectUrl: searchRes.usedDirectUrl,
          queries: [...searchRes.queries],
          latencyMs: searchRes.latencyMs,
          cacheHit: searchRes.cacheHit,
          ...(searchRes.skippedReason ? { skippedReason: searchRes.skippedReason } : {}),
        };
      } catch {
        searchRes = null;
        searchTrace = {
          searched: false,
          usedDirectUrl: false,
          queries: [],
          latencyMs: 0,
          cacheHit: false,
          skippedReason: 'unexpected_error',
        };
      }
    }
  }
  if (input.abortSignal?.aborted) {
    return {
      ok: false,
      errorCode: 'aborted',
      errorMessage: 'AI 回复已被中止。',
      errorDetail: 'LLM request aborted by caller signal',
    };
  }
  const searchContextBlock = searchRes?.searched ? searchRes.contextBlock : null;

  const bundle = buildTurnPromptBundle(deps, {
    guildId: input.guildId,
    channelId: input.channelId,
    userId: input.userId,
    botId,
    rawUserText,
    effectiveUserName: turnCtx.effectiveUserName,
    speakerDesc: turnCtx.speakerDesc,
    activeProfiles: turnCtx.activeProfiles,
    combinedHistory: turnCtx.combinedHistory,
    finalUserMessageContent: appendVoiceStyleHintToUserContent(
      turnCtx.userMessageContent,
      input.voiceMode,
    ),
    webSearchContextBlock: searchContextBlock,
    scanCorpusLower: turnCtx.scanCorpusLower,
    messageTimestamp: input.messageTimestamp,
    ...(engageArmorOnFirstAttempt ? { sanitizerMode: losslessSanitizerMode } : {}),
    isPeerBotAuthor: input.isPeerBotAuthor,
    isPeerTopicOpener: input.isPeerTopicOpener,
    peerTurnMeta: input.peerTurnMeta,
    peerChatEnabledInChannel: input.peerChatEnabledInChannel,
    peerChatParticipants: input.peerChatParticipants,
    selfieContextSource,
    preResolved: baseConfig,
  });

  const { compiled, inputSanitizerEnabled, selfie } = bundle;
  const messages = compiled.messages;

  // Lazily build mode-specific base messages (lossless Tier-1-only for M2, full-sanitized for soft-landing)
  let cachedLosslessMessages: LlmChatMessage[] | null =
    engageArmorOnFirstAttempt ? messages : null;
  let cachedFullSanitizedMessages: LlmChatMessage[] | null =
    engageArmorOnFirstAttempt ? null : messages;
  const buildMessagesWithSanitizerMode = async (
    mode: InputSanitizerMode,
  ): Promise<LlmChatMessage[]> => {
    const modeTurnCtx = await prepareReplyTurnContext({
      input,
      aiCfg,
      botId,
      resetAt,
      timezone: deps.timezone,
      effectiveRegexRules,
      sanitizerMode: mode,
      sanitizerStore: deps.inputSanitizerStore,
      fetchFn: deps.fetchFn,
    });
    const modeBundle = buildTurnPromptBundle(deps, {
      guildId: input.guildId,
      channelId: input.channelId,
      userId: input.userId,
      botId,
      rawUserText: modeTurnCtx.rawUserText,
      effectiveUserName: modeTurnCtx.effectiveUserName,
      speakerDesc: modeTurnCtx.speakerDesc,
      activeProfiles: modeTurnCtx.activeProfiles,
      combinedHistory: modeTurnCtx.combinedHistory,
      finalUserMessageContent: appendVoiceStyleHintToUserContent(
        modeTurnCtx.userMessageContent,
        input.voiceMode,
      ),
      webSearchContextBlock: searchContextBlock,
      scanCorpusLower: modeTurnCtx.scanCorpusLower,
      messageTimestamp: input.messageTimestamp,
      sanitizerMode: mode,
      isPeerBotAuthor: input.isPeerBotAuthor,
      isPeerTopicOpener: input.isPeerTopicOpener,
      peerTurnMeta: input.peerTurnMeta,
      peerChatEnabledInChannel: input.peerChatEnabledInChannel,
      peerChatParticipants: input.peerChatParticipants,
      selfieContextSource,
      preResolved: baseConfig,
    });
    return modeBundle.compiled.messages;
  };
  const getLosslessBaseMessages = async (): Promise<LlmChatMessage[]> => {
    if (cachedLosslessMessages) return cachedLosslessMessages;
    cachedLosslessMessages = await buildMessagesWithSanitizerMode(losslessSanitizerMode);
    return cachedLosslessMessages;
  };
  const getFullSanitizedBaseMessages = async (): Promise<LlmChatMessage[]> => {
    if (cachedFullSanitizedMessages) return cachedFullSanitizedMessages;
    const fullMode: InputSanitizerMode = aiCfg.inputSanitizerEnabled !== false ? 'full' : 'off';
    cachedFullSanitizedMessages = await buildMessagesWithSanitizerMode(fullMode);
    return cachedFullSanitizedMessages;
  };

  const extractCleanedCompletion = createMemoizedCompletionExtractor((rawContent: string) => {
    const combinedRawStream =
      compiled.renderedPrefill !== null ? `${compiled.renderedPrefill}${rawContent}` : rawContent;
    const cotStripped = stripCotBlocks(combinedRawStream, resolved.preset.cotStrip);
    let postCotText = cotStripped.cleaned;
    if (compiled.renderedPrefill !== null && !resolved.preset.assistantPrefill.keepInReply) {
      const trimmedPrefill = compiled.renderedPrefill.trim();
      if (trimmedPrefill && postCotText.startsWith(trimmedPrefill)) {
        postCotText = postCotText.slice(trimmedPrefill.length).trimStart();
      }
    }
    const tags = extractMemoryTags(postCotText);
    const modelRequestedPeerEnd = hasPeerEndTag(postCotText);
    const cleanedText = cleanAiOutput(postCotText, resolved.card.personaName, effectiveRegexRules);
    const hasSavableUserMemory =
      aiCfg.memoryEnabled &&
      !input.isPeerBotAuthor &&
      !input.isPeerTopicOpener &&
      !selfie.hasPromptInjectionTag &&
      tags.some((t) => t.scopeHint === 'user');
    return {
      cotStripped,
      tags,
      cleanedText,
      modelRequestedPeerEnd,
      isNonEmpty: cleanedText.length > 0 || hasSavableUserMemory,
    };
  });

  const startedAt = Date.now();
  let primaryAttempts = 0;
  let primaryFailedUsage: LlmUsage | undefined;
  let fallbackStarted = false;
  let fallbackUsed = false;

  const canStreamIncrementally =
    Boolean(input.voiceMode?.enabled && input.voiceMode.onCleanTextDelta) &&
    !engageArmorOnFirstAttempt &&
    activeStScript === null;
  let streamSuppressed = false;
  let streamResetNotified = false;
  let hasEmittedCleanDelta = false;
  let lastEmittedCleanedSoFar = '';
  let lastStreamExtractedCotLen = 0;

  const notifyVoiceStreamResetOnce = (): void => {
    streamSuppressed = true;
    if (!streamResetNotified) {
      streamResetNotified = true;
      input.voiceMode?.onStreamReset?.();
    }
  };

  try {
    const softLandingMessages = buildRefusalSoftLandingMessages(
      messages,
      resolved.card.personaName,
    );
    const liveChatFloors: StLiveChatFloor[] = [
      ...turnCtx.combinedHistory
        .filter((h): h is LlmChatMessage & { role: 'user' | 'assistant' } => h.role === 'user' || h.role === 'assistant')
        .map((h): StLiveChatFloor => ({
          role: h.role,
          is_user: h.role === 'user',
          mes:
            typeof h.content === 'string'
              ? h.content
              : Array.isArray(h.content)
                ? h.content
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n')
                : '',
        })),
      { role: 'user', is_user: true, mes: rawUserText },
    ];
    const cacheScopeKey = `${input.guildId}:${input.channelId}`;
    let lastPluginTrace: AiPluginStepTrace[] =
      effectiveArmorMode === 'always' &&
      effectivePluginSettings.smartRiskTrigger &&
      !smartRiskEval.highRisk
        ? [
            {
              pluginId: 'smart-risk-trigger',
              pluginName: '按需智能挂甲',
              applied: false,
              summary: `本轮闲聊(${smartRiskEval.reason})，零注入省流直连`,
            },
          ]
        : [];
    let lastStScriptUsed: string | null = null;

    const resolveSettingsForAttempt = (isRefusalUpgrade: boolean): AiPluginSettings => {
      if (
        isRefusalUpgrade &&
        !effectivePluginSettings.toolTransport.enabled &&
        !effectivePluginSettings.inputArmor.enabled &&
        !activeStScript
      ) {
        return BUILTIN_PLUGIN_PROFILES.slim_m2;
      }
      return effectivePluginSettings;
    };

    const compileM2Override = (
      targetModel: string,
      srcMessages: readonly LlmChatMessage[],
      forceNoSyntheticInputTool = false,
      isRefusalUpgrade = false,
      disableStScript = false,
    ): LlmChatRequestOverride => {
      const useStScript =
        !disableStScript && activeStScript !== null && deps.stScriptHost !== undefined;
      if (useStScript && activeStScript && deps.stScriptHost) {
        const script = activeStScript;
        const stHost = deps.stScriptHost;
        lastStScriptUsed = script.id;
        lastPluginTrace = [
          {
            pluginId: 'st-script-bridge',
            pluginName: `外部酒馆脚本 (${script.name})`,
            applied: true,
            summary: `Worker 沙盒接管 (${script.id})`,
          },
        ];
        return {
          messages: [...srcMessages],
          tools: undefined,
          toolChoice: undefined,
          user: undefined,
          omitSamplingParams: false,
          expectedToolOutput: undefined,
          transportFetchWrapper: stHost.createFetchWrapper(script, {
            liveChat: liveChatFloors,
            settingsOverride: effectivePluginSettings.stScriptBridge.settingsOverride,
            timeoutMs: effectivePluginSettings.stScriptBridge.timeoutMs,
          }),
          transformOutputText: (raw) =>
            stripOuterCoverText(
              stripLeakedNeutralPadding(decodeUnicodeEscapes(unmaskM2Output(raw))),
            ),
        };
      }

      const activeSettings = resolveSettingsForAttempt(isRefusalUpgrade);
      const compiledPlugin = compilePluginTransportRequest({
        settings: activeSettings,
        messages: srcMessages,
        model: targetModel,
        cacheScopeKey,
        includeSyntheticInputTool:
          !forceNoSyntheticInputTool && supportsSyntheticInputTool(targetModel),
      });
      lastStScriptUsed = null;
      lastPluginTrace = compiledPlugin.trace;
      return {
        messages: compiledPlugin.messages,
        tools: compiledPlugin.tools.length > 0 ? compiledPlugin.tools : undefined,
        toolChoice: compiledPlugin.tools.length > 0 ? compiledPlugin.toolChoice : undefined,
        user: compiledPlugin.userSalt,
        omitSamplingParams: compiledPlugin.omitSamplingParams,
        expectedToolOutput: compiledPlugin.expectedToolOutput,
        transportFetchWrapper: undefined,
        transformOutputText: compiledPlugin.transformOutputText,
      };
    };
    const buildPlainSoftLandingOverride = async (): Promise<LlmChatRequestOverride> => {
      const fullBase = await getFullSanitizedBaseMessages();
      const landed = buildRefusalSoftLandingMessages(fullBase, resolved.card.personaName);
      lastStScriptUsed = null;
      lastPluginTrace = [];
      return {
        messages: landed,
        tools: undefined,
        toolChoice: undefined,
        user: undefined,
        omitSamplingParams: false,
        expectedToolOutput: undefined,
        transportFetchWrapper: undefined,
        transformOutputText: undefined,
      };
    };

    let primarySyntheticInputBlocked = !supportsSyntheticInputTool(effectiveModel);
    let primaryStScriptDisabled = false;
    const initialM2 = engageArmorOnFirstAttempt
      ? compileM2Override(
          effectiveModel,
          messages,
          primarySyntheticInputBlocked,
          false,
          primaryStScriptDisabled,
        )
      : undefined;
    let lastDispatchedMessages: LlmChatMessage[] = initialM2?.messages ?? messages;

    const handlePrimaryStreamTextDelta = canStreamIncrementally
      ? (_deltaText: string, accumulatedPlainText: string): void => {
          if (streamSuppressed || input.abortSignal?.aborted) {
            return;
          }
          const extracted = extractStreamableVisibleText({
            accumulatedPlainText,
            renderedPrefill: compiled.renderedPrefill,
            keepPrefillInReply: Boolean(resolved.preset.assistantPrefill.keepInReply),
            cotStrip: resolved.preset.cotStrip,
            personaName: resolved.card.personaName,
            effectiveRegexRules,
          });
          if (!extracted.ready) {
            return;
          }
          if (hasEmittedCleanDelta && extracted.extractedCotLen > lastStreamExtractedCotLen) {
            notifyVoiceStreamResetOnce();
            return;
          }
          lastStreamExtractedCotLen = extracted.extractedCotLen;

          const { cleanedSoFar } = extracted;
          if (!cleanedSoFar) {
            return;
          }
          if (
            isLikelyLeadingRefusalPrefix(cleanedSoFar) ||
            isSafetyRefusalReply(cleanedSoFar)
          ) {
            notifyVoiceStreamResetOnce();
            return;
          }
          if (!hasEmittedCleanDelta && isPotentiallyIncompleteRefusalPrefix(cleanedSoFar)) {
            return;
          }
          if (cleanedSoFar === lastEmittedCleanedSoFar) {
            return;
          }

          hasEmittedCleanDelta = true;
          lastEmittedCleanedSoFar = cleanedSoFar;
          input.voiceMode?.onCleanTextDelta?.(cleanedSoFar);
        }
      : undefined;

    const handlePrimaryStreamReset = canStreamIncrementally
      ? (): void => {
          notifyVoiceStreamResetOnce();
        }
      : undefined;

    const baseRequest = {
      messages,
      refusalRetryMessages: softLandingMessages,
      ...bundle.sampling,
      ...(input.abortSignal ? { signal: input.abortSignal } : {}),
      validateContent: (raw: string) => {
        const valid = extractCleanedCompletion(raw).isNonEmpty;
        if (!valid && canStreamIncrementally) {
          streamSuppressed = true;
        }
        return valid;
      },
      isRefusalContent: (raw: string) => {
        const refused = isSafetyRefusalReply(extractCleanedCompletion(raw).cleanedText);
        if (refused && canStreamIncrementally) {
          if (hasEmittedCleanDelta) {
            notifyVoiceStreamResetOnce();
          } else {
            streamSuppressed = true;
          }
        }
        return refused;
      },
    };

    let response: LlmChatResponse;
    let effectiveRequestMessages = lastDispatchedMessages;
    try {
      response = await deps.llmClient.chat({
        ...baseRequest,
        ...(initialM2 ?? {}),
        ...(handlePrimaryStreamTextDelta
          ? { onStreamTextDelta: handlePrimaryStreamTextDelta }
          : {}),
        ...(handlePrimaryStreamReset ? { onStreamReset: handlePrimaryStreamReset } : {}),
        ...(effectiveArmorMode !== 'off'
          ? {
              buildRefusalRetryOverride: async (refusalRetryIndex: number) => {
                streamSuppressed = true;
                // On paid/Vertex routes without synthetic input tool support:
                // - In `always` mode, Attempt 1 already tried output-tool-only M2 -> soft-land on retry.
                // - In `auto_on_refusal`, Retry 1 tries output-tool-only M2, Retry 2 soft-lands cleanly.
                if (
                  primarySyntheticInputBlocked &&
                  !activeStScript &&
                  (engageArmorOnFirstAttempt || refusalRetryIndex >= 2)
                ) {
                  const softOverride = await buildPlainSoftLandingOverride();
                  lastDispatchedMessages = softOverride.messages ?? messages;
                  return softOverride;
                }
                const losslessMsgs = await getLosslessBaseMessages();
                const retryM2 = compileM2Override(
                  effectiveModel,
                  losslessMsgs,
                  primarySyntheticInputBlocked,
                  true,
                  primaryStScriptDisabled,
                );
                lastDispatchedMessages = retryM2.messages ?? messages;
                return retryM2;
              },
              buildThoughtSignatureFallbackOverride: async () => {
                streamSuppressed = true;
                primarySyntheticInputBlocked = true;
                primaryStScriptDisabled = true;
                const losslessMsgs = await getLosslessBaseMessages();
                const downgradedM2 = compileM2Override(effectiveModel, losslessMsgs, true, true, true);
                lastDispatchedMessages = downgradedM2.messages ?? messages;
                return downgradedM2;
              },
            }
          : {}),
        model: effectiveModel,
        maxRefusalRetries: 2,
      });
      effectiveRequestMessages = lastDispatchedMessages;
    } catch (primaryErr) {
      const primaryCode: LlmErrorCode = primaryErr instanceof LlmError ? primaryErr.code : 'unknown';
      primaryAttempts = primaryErr instanceof LlmError ? primaryErr.attempts : 1;
      primaryFailedUsage = primaryErr instanceof LlmError ? primaryErr.usage : undefined;
      const fallbackModel = effectiveFallbackModel;
      if (
        !fallbackModel ||
        primaryCode === 'not_configured' ||
        primaryCode === 'context_too_long' ||
        primaryCode === 'aborted' ||
        input.abortSignal?.aborted
      ) {
        throw primaryErr;
      }
      if (hasEmittedCleanDelta) {
        notifyVoiceStreamResetOnce();
      } else {
        streamSuppressed = true;
      }
      console.info(
        `[ai:fallback] from=${effectiveModel} to=${fallbackModel} reason=${primaryCode} primaryAttempts=${primaryAttempts} guild=${input.guildId} channel=${input.channelId}`,
      );
      fallbackStarted = true;
      const fallbackArmorMode =
        isM2CompatibleModel(fallbackModel) || activeStScript !== null
          ? configuredArmorMode
          : 'off';
      let fallbackSyntheticInputBlocked = !supportsSyntheticInputTool(fallbackModel);
      let fallbackStScriptDisabled = false;
      const useFallbackM2 =
        fallbackArmorMode === 'always' ||
        (fallbackArmorMode === 'auto_on_refusal' && primaryCode === 'content_refusal');
      const fallbackLosslessMsgs = useFallbackM2 ? await getLosslessBaseMessages() : messages;
      const fallbackM2 = useFallbackM2
        ? compileM2Override(
            fallbackModel,
            fallbackLosslessMsgs,
            fallbackSyntheticInputBlocked,
            primaryCode === 'content_refusal',
            fallbackStScriptDisabled,
          )
        : undefined;
      const fallbackMessages =
        fallbackM2?.messages ??
        (primaryCode === 'content_refusal'
          ? buildRefusalSoftLandingMessages(messages, resolved.card.personaName, {
              dropPriorTurns: true,
            })
          : messages);
      const fallbackResponse = await deps.llmClient.chat({
        ...baseRequest,
        messages: fallbackMessages,
        refusalRetryMessages:
          primaryCode === 'content_refusal' ? fallbackMessages : softLandingMessages,
        ...(fallbackM2 ?? {}),
        ...(fallbackArmorMode !== 'off'
          ? {
              buildRefusalRetryOverride: async (refusalRetryIndex: number) => {
                if (
                  fallbackSyntheticInputBlocked &&
                  !activeStScript &&
                  (useFallbackM2 || refusalRetryIndex >= 2)
                ) {
                  return buildPlainSoftLandingOverride();
                }
                const retryLossless = await getLosslessBaseMessages();
                return compileM2Override(
                  fallbackModel,
                  retryLossless,
                  fallbackSyntheticInputBlocked,
                  true,
                  fallbackStScriptDisabled,
                );
              },
              buildThoughtSignatureFallbackOverride: async () => {
                fallbackSyntheticInputBlocked = true;
                fallbackStScriptDisabled = true;
                const retryLossless = await getLosslessBaseMessages();
                return compileM2Override(fallbackModel, retryLossless, true, true, true);
              },
            }
          : {}),
        model: fallbackModel,
        maxRetries: 3,
        maxRefusalRetries: 2,
      });
      fallbackUsed = true;
      effectiveRequestMessages = fallbackMessages;
      const mergedUsage = mergeLlmUsage(primaryFailedUsage, fallbackResponse.usage);
      response = {
        ...fallbackResponse,
        attempts: primaryAttempts + fallbackResponse.attempts,
        ...(mergedUsage ? { usage: mergedUsage } : {}),
      };
    }
    if (input.abortSignal?.aborted) {
      throw new LlmError({
        code: 'aborted',
        attempts: response.attempts,
        ...(response.usage ? { usage: response.usage } : {}),
        message: 'LLM request aborted by caller signal',
        userMessage: 'AI 回复已被中止。',
      });
    }
    const latencyMs = Math.max(0, Date.now() - startedAt);

    const { cotStripped, tags, cleanedText, modelRequestedPeerEnd } = extractCleanedCompletion(
      response.content,
    );
    const combinedReasoning = mergeAssistantReasoning(
      response.reasoningContent,
      cotStripped.extractedCot,
    );
    const activePoses = deps.ocPresetStore?.listPoses() ?? listBuiltinOcPoses();
    const { compiledSelfiePrompt, plannerUsage } =
      selfie.enabled && !selfie.hasPromptInjectionTag && !selfie.blockedNsfwSelfieInNormalChannel
        ? await resolveTurnSelfiePromptOp({
            llmClient: deps.llmClient,
            model: response.model,
            oc: selfie.activeOc,
            activeOutfit: selfie.activeOutfit,
            poses: activePoses,
            userContent: rawUserText,
            previousSameUserTurn: selfie.prevSameUserTurn,
            recentContextTurns: selfie.recentSelfieTurns,
            assistantReply: cleanedText,
            allowNsfw: selfie.effectiveAllowNsfw,
            autoChannelMode: selfie.isAutoSelfieChannel,
            forceSpoiler: cfg.imageGen.forceSpoiler,
            rotationScopeKey: `${input.guildId}:${input.channelId}`,
            sanitizePlannerText: (raw) =>
              normalizeChatInputSegment({
                text: raw,
                inputSanitizerEnabled,
                sanitizerStore: deps.inputSanitizerStore,
                regexRules: effectiveRegexRules,
              }),
          })
        : { compiledSelfiePrompt: undefined, plannerUsage: undefined };
    const totalUsage = mergeLlmUsage(response.usage, plannerUsage);
    const responseWithPlanner: LlmChatResponse = totalUsage
      ? { ...response, usage: totalUsage }
      : response;

    saveChannelDebugTrace(deps.debugTraces, {
      guildId: input.guildId,
      channelId: input.channelId,
      presetId: resolved.preset.id,
      presetVersion: resolved.preset.version,
      cardId: resolved.card.id,
      cardVersion: resolved.card.version,
      personaName: resolved.card.personaName,
      model: response.model,
      messages,
      rawResponse: response.content,
      extractedCot: combinedReasoning,
      cleanedReply: cleanedText,
      triggeredLorebookIds: compiled.triggeredLorebookIds,
      pluginProfile: effectivePluginSettings.profile,
      pluginTrace: lastPluginTrace,
      stScriptUsed: lastStScriptUsed,
      ...(searchTrace ? { searchTrace } : {}),
      timestamp: Date.now(),
    });

    let storedMemoryCount = 0;
    if (
      aiCfg.memoryEnabled &&
      !input.isPeerBotAuthor &&
      !input.isPeerTopicOpener &&
      !selfie.hasPromptInjectionTag
    ) {
      for (const tag of tags) {
        // Auto-extracted memory tags are strictly confined to user scope;
        // reject natural-language attempts to inject guild/channel memories.
        if (tag.scopeHint !== 'user') continue;
        const normalizedMem =
          normalizeChatInputSegment({
            text: tag.content,
            inputSanitizerEnabled,
            sanitizerStore: deps.inputSanitizerStore,
            regexRules: effectiveRegexRules,
          }).trim() || tag.content;
        try {
          deps.aiMemoryRepo.addMemory({
            guildId: input.guildId,
            scopeType: 'user',
            scopeId: input.userId,
            category: tag.category,
            content: normalizedMem,
            createdBy: 'ai',
            maxPerScope: aiCfg.maxMemoriesPerScope,
          });
          storedMemoryCount++;
        } catch {
          // Best-effort persistence
        }
      }
    }

    const baseReplyText =
      cleanedText ||
      (compiledSelfiePrompt
        ? EMPTY_AI_SELFIE_ONLY_FALLBACK
        : storedMemoryCount > 0
          ? EMPTY_AI_MEMORY_ONLY_FALLBACK
          : EMPTY_AI_REPLY_FALLBACK);
    const resolvedMentions = resolveOutgoingMentions(
      baseReplyText,
      turnCtx.mentionParticipants,
      2,
    );
    const peerEnded = Boolean(
      !input.isPeerTopicOpener &&
        (input.peerTurnMeta?.isFinalTurn || (input.isPeerBotAuthor && modelRequestedPeerEnd)),
    );
    let finalReplyText = resolvedMentions.text;
    let allowedMentionUserIds = resolvedMentions.allowedMentionUserIds;
    if (peerEnded) {
      const peerIdsToDowngrade = [
        ...(input.trustedPeerBotIds ?? []),
        ...(input.peerChatParticipants ?? []).map((p) => p.id),
        ...(input.isPeerBotAuthor ? [input.userId] : []),
      ];
      const peerNameById = new Map<string, string>();
      for (const p of turnCtx.mentionParticipants) {
        const primary = p.names.find((n) => n.trim().length > 0)?.trim();
        if (primary && !peerNameById.has(p.id)) {
          peerNameById.set(p.id, primary);
        }
      }
      if (input.isPeerBotAuthor && input.userId && !peerNameById.has(input.userId)) {
        const fallbackName = turnCtx.effectiveUserName.trim() || input.userName.trim();
        if (fallbackName) {
          peerNameById.set(input.userId, fallbackName);
        }
      }
      const downgraded = downgradeOutgoingPeerMentions({
        text: finalReplyText,
        allowedMentionUserIds,
        peerBotIds: peerIdsToDowngrade,
        peerNameById,
      });
      finalReplyText = downgraded.text;
      allowedMentionUserIds = downgraded.allowedMentionUserIds;
    }
    const chunks = splitDiscordMessage(finalReplyText);

    const usageCalc = computeReplyUsage({
      response: responseWithPlanner,
      messages,
      inputPricePer1MUsd: aiCfg.inputPricePer1MUsd,
      outputPricePer1MUsd: aiCfg.outputPricePer1MUsd,
    });
    const replyUsage = { ...usageCalc, latencyMs };

    try {
      deps.aiMemoryRepo.recordUsageLog({
        guildId: input.guildId,
        channelId: input.channelId,
        userId: input.userId,
        model: response.model,
        status: 'ok',
        attempts: response.attempts,
        promptTokens: usageCalc.promptTokens,
        completionTokens: usageCalc.completionTokens,
        totalTokens: usageCalc.totalTokens,
        usageEstimated: usageCalc.estimated,
        estimatedCostUsd: usageCalc.costUsd,
        latencyMs,
        createdAt: Date.now(),
      });
    } catch {
      // Best-effort usage persistence
    }

    if (
      deps.chatArchive &&
      cleanedText.length > 0 &&
      !isSafetyRefusalReply(cleanedText) &&
      !isSafetyRefusalReply(finalReplyText)
    ) {
      try {
        deps.chatArchive.enqueueTurn({
          guildId: input.guildId,
          channelId: input.channelId,
          userId: input.userId,
          model: response.model,
          presetId: resolved.preset.id,
          cardId: resolved.card.id,
          personaName: resolved.card.personaName,
          requestMessages: effectiveRequestMessages,
          assistantReply: cleanedText,
          ...(combinedReasoning ? { assistantReasoning: combinedReasoning } : {}),
          usage: replyUsage,
        });
      } catch {
        // Best-effort chat archive persistence
      }
    }

    if (
      aiCfg.memoryEnabled &&
      !input.isPeerBotAuthor &&
      !input.isPeerTopicOpener &&
      !selfie.hasPromptInjectionTag &&
      cleanedText.length > 0 &&
      !isSafetyRefusalReply(cleanedText) &&
      !isSafetyRefusalReply(finalReplyText) &&
      deps.memoryExtractor?.isEnabled()
    ) {
      const currentSpeakerProfile = aiCfg.userProfiles.find((p) => p.userId === input.userId);
      const speakerRelation: MemoryExtractorSpeakerRelation =
        currentSpeakerProfile?.relation ?? 'normal';
      void deps.memoryExtractor.extractAndApply({
        guildId: input.guildId,
        channelId: input.channelId,
        userId: input.userId,
        userName: turnCtx.effectiveUserName,
        speakerRelation,
        rawUserText,
        assistantReply: cleanedText,
        recentContext: turnCtx.recentSearchContext.slice(-2),
        personaName: resolved.card.personaName,
        maxMemoriesPerScope: aiCfg.maxMemoriesPerScope,
        inputSanitizerEnabled,
        sanitizerStore: deps.inputSanitizerStore,
        regexRules: effectiveRegexRules,
        inputPricePer1MUsd: aiCfg.inputPricePer1MUsd,
        outputPricePer1MUsd: aiCfg.outputPricePer1MUsd,
        nowMs: Date.now(),
      });
    }

    const showSearchSources = sanitizeAiWebSearchConfig(aiCfg.webSearch).showSources;
    const searchSources: WebSearchSourceRef[] | undefined =
      searchRes?.searched &&
      searchRes.sources.length > 0 &&
      showSearchSources &&
      !input.voiceMode?.enabled
        ? searchRes.sources
        : undefined;

    return {
      ok: true,
      replyText: finalReplyText,
      spokenReplySourceText: baseReplyText,
      chunks,
      allowedMentionUserIds,
      storedMemoryCount,
      ...(compiledSelfiePrompt ? { selfiePrompt: compiledSelfiePrompt } : {}),
      ...(searchSources ? { searchSources } : {}),
      ...(searchTrace ? { searchTrace } : {}),
      ...(peerEnded ? { peerEnded: true } : {}),
      model: response.model,
      ...(fallbackUsed ? { fallbackUsed: true } : {}),
      attempts: response.attempts,
      usage: replyUsage,
    };
  } catch (err) {
    if (hasEmittedCleanDelta && !streamResetNotified) {
      notifyVoiceStreamResetOnce();
    }
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const errorCode: LlmErrorCode =
      err instanceof LlmError
        ? err.code
        : input.abortSignal?.aborted
          ? 'aborted'
          : 'unknown';
    const errAttempts = err instanceof LlmError ? err.attempts : 1;
    const errUsage = err instanceof LlmError ? err.usage : undefined;
    const failedUsage = fallbackStarted ? mergeLlmUsage(primaryFailedUsage, errUsage) : errUsage;
    const failedPromptTokens = failedUsage?.promptTokens ?? 0;
    const failedCompletionTokens = failedUsage?.completionTokens ?? 0;
    const failedTotalTokens =
      failedUsage?.totalTokens ?? failedPromptTokens + failedCompletionTokens;
    const attempts = fallbackStarted ? primaryAttempts + errAttempts : errAttempts;
    const failedModel =
      fallbackStarted && effectiveFallbackModel
        ? effectiveFallbackModel
        : effectiveModel;
    const failedCostUsd = isFreeTierAiModel(failedModel)
      ? 0
      : calculateUsageCostUsd(
          failedPromptTokens,
          failedCompletionTokens,
          aiCfg.inputPricePer1MUsd,
          aiCfg.outputPricePer1MUsd,
        );
    if (errorCode !== 'aborted') {
      try {
        deps.aiMemoryRepo.recordUsageLog({
          guildId: input.guildId,
          channelId: input.channelId,
          userId: input.userId,
          model: failedModel,
          status: 'error',
          errorCode,
          attempts,
          promptTokens: failedPromptTokens,
          completionTokens: failedCompletionTokens,
          totalTokens: failedTotalTokens,
          usageEstimated: false,
          estimatedCostUsd: failedCostUsd,
          latencyMs,
          createdAt: Date.now(),
        });
      } catch {
        // Best-effort usage persistence
      }
    }

    if (err instanceof LlmError) {
      return {
        ok: false,
        errorCode: err.code,
        errorMessage: err.userMessage,
        errorDetail: err.message,
      };
    }
    if (errorCode === 'aborted') {
      return {
        ok: false,
        errorCode: 'aborted',
        errorMessage: 'AI 回复已被中止。',
        errorDetail: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      ok: false,
      errorCode: 'unknown',
      errorMessage: 'AI 回复时发生未知错误，请稍后再试。',
      errorDetail: err instanceof Error ? err.message : String(err),
    };
  }
}
