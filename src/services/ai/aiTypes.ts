import type { AiChannelOverride } from '../../config/defaults.js';
import type { AiPeerChatEnvConfig } from '../../config/env.js';
import type { AiMemoryRepo } from '../../db/repositories/aiMemoryRepo.js';
import type { AiMemoryScopeType } from '../../db/repositories/aiMemoryRepo.js';
import type { GuildConfigRepo } from '../../db/repositories/guildConfigRepo.js';
import type {
  LlmChatMessage,
  LlmClient,
  LlmErrorCode,
  LlmToolDefinition,
} from '../llmClient.js';
import type { AiPackStore } from './packs/packDiskStore.js';
import type { CharacterCardPack, PresetPack } from './packs/packTypesAndBuiltins.js';
import type { AiChatArchiveWriter } from './aiChatArchive.js';
import type { AiInputSanitizerStore } from './aiInputSanitizer.js';
import type { AiMemoryExtractor } from './aiMemoryExtractor.js';
import type { AiPluginProfileId, AiPluginStepTrace } from './plugins/pluginTypes.js';
import type { AiStScriptHost } from './plugins/stScriptHost/stScriptHost.js';
import type { AiStScriptStore } from './plugins/stScriptHost/stScriptStore.js';
import type { AiOcPresetStore } from './selfie/selfiePresetStore.js';
import type { CompiledOcSelfiePrompt } from './selfie/selfieTypesAndDefaults.js';
import type { WebSearchSourceRef } from './search/searchTypes.js';
import type { WebSearchService } from './search/webSearchService.js';

export const MAX_AI_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AI_IMAGES_PER_MESSAGE = 4;
export const MAX_AI_VISION_MAX_SIDE = 1280;
export const AI_VISION_COMPRESS_THRESHOLD_BYTES = 512 * 1024;
export const MAX_DEBUG_TRACES = 200;

export const EMPTY_AI_REPLY_FALLBACK = '嗯？刚才没听清，能再说一遍吗？';
export const EMPTY_AI_MEMORY_ONLY_FALLBACK = '嗯，我记下了。';
export const EMPTY_AI_SELFIE_ONLY_FALLBACK = '喏，刚拍好的。';

export type AttachmentSource = 'current_message' | 'replied_message';

export interface DiscordAttachmentLike {
  url: string;
  proxyUrl?: string | null;
  contentType: string | null;
  size: number | null;
  width?: number | null;
  height?: number | null;
  name?: string | null;
  source?: AttachmentSource;
  authorId?: string | null;
  authorName?: string | null;
  isBotAuthor?: boolean;
}

export interface ContextMentionedUser {
  id: string;
  name: string;
}

export interface RawContextMessage {
  id: string;
  authorId: string;
  authorName: string;
  isBot: boolean;
  content: string;
  createdTimestamp: number;
  hasImages?: boolean;
  hasEmbeds?: boolean;
  replyToMessageId?: string;
  replyToAuthorId?: string;
  replyToAuthorName?: string;
  mentionedUsers?: ContextMentionedUser[];
}

export interface ExtractedMemoryTag {
  category: string;
  content: string;
  scopeHint: AiMemoryScopeType;
}

export interface AiReplyVoiceModeOptions {
  enabled: boolean;
  styleHint?: string;
  modelOverride?: string;
  onCleanTextDelta?: (cleanedSoFar: string) => void;
  onStreamReset?: () => void;
}

export interface AiPeerTurnMeta {
  turnIndex: number;
  maxTurns: number;
  isFinalTurn: boolean;
  topicHint?: string;
}

export interface GenerateAiReplyInput {
  guildId: string;
  channelId: string;
  userId: string;
  userName: string;
  userHandle?: string;
  messageId: string;
  messageTimestamp?: number;
  userContent: string;
  replyToAuthorId?: string;
  replyToAuthorName?: string;
  mentionedUsers?: ContextMentionedUser[];
  replyChain?: RawContextMessage[];
  channelWindow?: RawContextMessage[];
  attachments?: DiscordAttachmentLike[];
  abortSignal?: AbortSignal;
  voiceMode?: AiReplyVoiceModeOptions;
  isPeerBotAuthor?: boolean;
  isPeerTopicOpener?: boolean;
  peerTurnMeta?: AiPeerTurnMeta;
  trustedPeerBotIds?: string[];
  peerChatParticipants?: MentionParticipant[];
  peerChatEnabledInChannel?: boolean;
}

export interface AiReplyUsageInfo {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimated: boolean;
  costUsd: number;
  latencyMs: number;
}

export interface AiSearchDebugTrace {
  searched: boolean;
  usedDirectUrl: boolean;
  queries: string[];
  latencyMs: number;
  cacheHit: boolean;
  skippedReason?: string;
}

export type GenerateAiReplyResult =
  | {
      ok: true;
      replyText: string;
      spokenReplySourceText: string;
      chunks: string[];
      allowedMentionUserIds: string[];
      storedMemoryCount: number;
      selfiePrompt?: CompiledOcSelfiePrompt;
      searchSources?: WebSearchSourceRef[];
      searchTrace?: AiSearchDebugTrace;
      peerEnded?: boolean;
      model: string;
      fallbackUsed?: boolean;
      attempts: number;
      usage: AiReplyUsageInfo;
    }
  | {
      ok: false;
      errorCode: LlmErrorCode;
      errorMessage: string;
      errorDetail?: string;
    };

export interface MentionParticipant {
  id: string;
  names: string[];
}

export interface ResolveOutgoingMentionsResult {
  text: string;
  allowedMentionUserIds: string[];
}

export interface ChannelDebugTrace {
  guildId: string;
  channelId: string;
  presetId: string;
  presetVersion: string;
  cardId: string;
  cardVersion: string;
  personaName: string;
  model: string;
  messages: LlmChatMessage[];
  rawResponse: string;
  extractedCot: string;
  cleanedReply: string;
  triggeredLorebookIds: string[];
  pluginProfile?: AiPluginProfileId;
  pluginTrace?: AiPluginStepTrace[];
  stScriptUsed?: string | null;
  searchTrace?: AiSearchDebugTrace;
  timestamp: number;
}

export interface PreviewCompiledPromptInput {
  channelId: string;
  userId: string;
  userName: string;
  userHandle?: string;
  userContent: string;
  messageTimestamp?: number;
}

export interface PreviewCompiledPromptOutput {
  presetId: string;
  presetName: string;
  presetVersion: string;
  cardId: string;
  cardName: string;
  cardVersion: string;
  personaName: string;
  model: string;
  fallbackModel: string | null;
  sampling: {
    temperature: number;
    maxTokens: number;
    topP?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
  };
  triggeredLorebookIds: string[];
  messages: LlmChatMessage[];
  tools?: LlmToolDefinition[];
  toolChoice?: 'auto' | { type: 'function'; function: { name: string } };
  pluginProfile?: AiPluginProfileId;
  pluginSummary?: string;
  pluginTrace?: AiPluginStepTrace[];
  stScriptUsed?: string | null;
  stScriptDetectedApis?: string[];
  stScriptWireBody?: Record<string, unknown>;
}

export interface ResolvedAiBinding {
  preset: PresetPack;
  card: CharacterCardPack;
  effectiveModel: string;
  effectiveFallbackModel: string | null;
  usingCustomPreset: boolean;
  isChannelOverridden: boolean;
  channelOverride?: AiChannelOverride;
}

export interface AiServiceRuntimeDeps {
  guildConfigRepo: GuildConfigRepo;
  aiMemoryRepo: AiMemoryRepo;
  llmClient: LlmClient;
  fetchFn: typeof fetch;
  packStore?: AiPackStore;
  ocPresetStore?: AiOcPresetStore;
  inputSanitizerStore?: AiInputSanitizerStore;
  stScriptStore?: AiStScriptStore;
  stScriptHost?: AiStScriptHost;
  chatArchive?: AiChatArchiveWriter;
  isImageGenAvailable?: () => boolean;
  peerChatEnvDefaults?: AiPeerChatEnvConfig;
  webSearchService?: WebSearchService;
  memoryExtractor?: AiMemoryExtractor;
  timezone: string;
  debugTraces: Map<string, ChannelDebugTrace>;
}
