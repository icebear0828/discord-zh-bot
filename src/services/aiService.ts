import path from 'node:path';
import type { AiArmorMode, AiChannelOverride } from '../config/defaults.js';
import type { AiPeerChatEnvConfig } from '../config/env.js';
import type {
  AiMemoryRecord,
  AiMemoryRepo,
  AiMemoryScopeType,
  AiUsageLogRecord,
  AiUsageSummary,
} from '../db/repositories/aiMemoryRepo.js';
import type { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import type { AiPackStore } from './ai/packs/packDiskStore.js';
import type {
  CharacterCardPack,
  PackHistoryEntry,
  PresetPack,
} from './ai/packs/packTypesAndBuiltins.js';
import { AiOcPresetStore, listBuiltinOcPoses } from './ai/selfie/selfiePresetStore.js';
import {
  inferCardPreferredOcId,
  resolveActiveOcOutfit,
  resolveActiveOcProfile,
} from './ai/selfie/selfieOutfitsAndOotd.js';
import type {
  AiOcProfile,
  AiSelfieConfig,
  OcOutfitPreset,
  OcPosePreset,
} from './ai/selfie/selfieTypesAndDefaults.js';
import type { AiUserProfile, AiUserRelation } from './aiProfiles.js';
import type { AiRegexRule, AiRegexRuleInput } from './aiRegex.js';
import type { ImportPackOptions } from './stPresetConverter.js';
import type { LlmClient } from './llmClient.js';
import {
  addMemoryOp,
  addRegexRuleOp,
  clearMemoriesOp,
  clearUsageLogsOp,
  countMemoriesOp,
  cycleArmorModeOp,
  deleteMemoryOp,
  deleteRegexRuleOp,
  deleteUserProfileOp,
  getChannelResetAtOp,
  getMemoryByIdOp,
  getUsageSummaryOp,
  listMemoriesOp,
  listRecentUsageLogsOp,
  listUserProfilesOp,
  previewRegexRulesOp,
  resetChannelContextOp,
  resetRegexRulesOp,
  toggleAntiClichePromptOp,
  toggleInputSanitizerOp,
  toggleRegexRuleOp,
  updatePricingOp,
  upsertUserProfileOp,
} from './ai/aiMemoryRegexProfileOps.js';
import { AiInputSanitizerStore } from './ai/aiInputSanitizer.js';
import { AiChatArchiveWriter, formatArchiveDateKey } from './ai/aiChatArchive.js';
import {
  clearChannelPluginOverrideOp,
  deleteStScriptOp,
  getEffectivePluginStateOp,
  importStScriptOp,
  listStScriptsOp,
  setPluginProfileOp,
  updatePluginConfigOp,
  type EffectivePluginState,
} from './ai/aiPluginOps.js';
import type {
  AiPluginPatch,
  AiPluginProfileId,
  AiPluginSettings,
} from './ai/plugins/pluginTypes.js';
import { AiStScriptHost } from './ai/plugins/stScriptHost/stScriptHost.js';
import {
  AiStScriptStore,
  type StoredStScriptMeta,
} from './ai/plugins/stScriptHost/stScriptStore.js';
import {
  clearChannelOverrideOp,
  diffCardsOp,
  diffPresetsOp,
  downloadTextAttachmentOp,
  exportCardOp,
  exportPresetOp,
  getCardSnapshotOp,
  getPresetSnapshotOp,
  importCardJsonOp,
  importPresetJsonOp,
  listCardsOp,
  listPackHistoryOp,
  listPresetsOp,
  migrateLegacyGuildConfigToPacksOp,
  reloadPacksOp,
  resolveEffectiveBindingOp,
  rollbackCardOp,
  rollbackPresetOp,
  saveCustomPersonaOp,
  setChannelOverrideOp,
  setGuildActiveCardOp,
  setGuildActivePresetOp,
  type DiffPackOpSuccess,
} from './ai/aiPackBindingOps.js';
import { generateAiReplyOp } from './ai/aiReplyGenerator.js';
import type { AiMemoryExtractor } from './ai/aiMemoryExtractor.js';
import type { WebSearchService } from './ai/search/webSearchService.js';
import {
  previewCompiledPromptAsyncOp,
  previewCompiledPromptOp,
} from './ai/aiSystemPromptBuilder.js';
import { shouldTriggerAi } from './ai/aiTextAndMentions.js';
import type {
  AiServiceRuntimeDeps,
  ChannelDebugTrace,
  GenerateAiReplyInput,
  GenerateAiReplyResult,
  PreviewCompiledPromptInput,
  PreviewCompiledPromptOutput,
  ResolvedAiBinding,
} from './ai/aiTypes.js';

export {
  MAX_AI_IMAGE_BYTES,
  type AttachmentSource,
  type ContextMentionedUser,
  type DiscordAttachmentLike,
  type RawContextMessage,
} from './ai/aiTypes.js';

export { formatAiMinuteTimestamp, isSafetyRefusalReply } from './ai/aiSafetyAndTokens.js';

export {
  cleanAiOutput,
  extractMemoryTags,
  resolveOutgoingMentions,
  shouldTriggerAi,
  splitDiscordMessage,
  stripBotMention,
} from './ai/aiTextAndMentions.js';

export {
  inferAttachmentImageMime,
  loadImageParts,
  mergeConversationHistory,
} from './ai/aiHistoryAndVision.js';

export { AiChatArchiveWriter, formatArchiveDateKey };

export class AiService {
  private readonly debugTraces = new Map<string, ChannelDebugTrace>();
  private readonly ocPresetStore?: AiOcPresetStore;
  private readonly inputSanitizerStore?: AiInputSanitizerStore;
  private readonly stScriptStore?: AiStScriptStore;
  private readonly stScriptHost: AiStScriptHost;
  private readonly deps: AiServiceRuntimeDeps;

  constructor(
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly aiMemoryRepo: AiMemoryRepo,
    private readonly llmClient: LlmClient,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly packStore?: AiPackStore,
    private readonly isImageGenAvailable?: () => boolean,
    private readonly timezone = 'Asia/Shanghai',
    private readonly chatArchive?: AiChatArchiveWriter,
    ocPresetStoreOverride?: AiOcPresetStore,
    stScriptStoreOverride?: AiStScriptStore,
    stScriptHostOverride?: AiStScriptHost,
    private readonly peerChatEnvDefaults?: AiPeerChatEnvConfig,
    private readonly webSearchService?: WebSearchService,
    private readonly memoryExtractor?: AiMemoryExtractor,
  ) {
    if (ocPresetStoreOverride) {
      this.ocPresetStore = ocPresetStoreOverride;
    } else if (packStore) {
      this.ocPresetStore = new AiOcPresetStore(
        path.join(packStore.getBaseDir(), 'oc-presets.json'),
      );
    }
    if (packStore) {
      this.inputSanitizerStore = new AiInputSanitizerStore(
        path.join(packStore.getBaseDir(), 'input-sanitizer.json'),
      );
    }
    if (stScriptStoreOverride) {
      this.stScriptStore = stScriptStoreOverride;
    } else if (packStore) {
      this.stScriptStore = new AiStScriptStore(path.join(packStore.getBaseDir(), 'scripts'));
    }
    this.stScriptHost = stScriptHostOverride ?? new AiStScriptHost();
    this.deps = {
      guildConfigRepo: this.guildConfigRepo,
      aiMemoryRepo: this.aiMemoryRepo,
      llmClient: this.llmClient,
      fetchFn: this.fetchFn,
      ...(this.packStore ? { packStore: this.packStore } : {}),
      ...(this.ocPresetStore ? { ocPresetStore: this.ocPresetStore } : {}),
      ...(this.inputSanitizerStore ? { inputSanitizerStore: this.inputSanitizerStore } : {}),
      ...(this.stScriptStore ? { stScriptStore: this.stScriptStore } : {}),
      stScriptHost: this.stScriptHost,
      ...(this.chatArchive ? { chatArchive: this.chatArchive } : {}),
      ...(this.isImageGenAvailable ? { isImageGenAvailable: this.isImageGenAvailable } : {}),
      ...(this.peerChatEnvDefaults ? { peerChatEnvDefaults: this.peerChatEnvDefaults } : {}),
      ...(this.webSearchService ? { webSearchService: this.webSearchService } : {}),
      ...(this.memoryExtractor ? { memoryExtractor: this.memoryExtractor } : {}),
      timezone: this.timezone,
      debugTraces: this.debugTraces,
    };
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([
      this.stScriptHost.dispose(),
      this.flushPendingMemoryExtractions(),
    ]);
  }

  getPeerChatEnvDefaults(): AiPeerChatEnvConfig | undefined {
    return this.deps.peerChatEnvDefaults;
  }

  getWebSearchService(): WebSearchService | undefined {
    return this.deps.webSearchService;
  }

  getMemoryExtractor(): AiMemoryExtractor | undefined {
    return this.deps.memoryExtractor;
  }

  async flushPendingMemoryExtractions(): Promise<void> {
    await this.deps.memoryExtractor?.flushPending();
  }

  listOcProfiles(): AiOcProfile[] {
    return this.ocPresetStore?.listProfiles() ?? [];
  }

  listOcPoses(): readonly OcPosePreset[] {
    return this.ocPresetStore?.listPoses() ?? listBuiltinOcPoses();
  }

  resolveActiveOcProfile(selfieCfg?: AiSelfieConfig, guildId?: string): AiOcProfile {
    const effectiveCfg =
      selfieCfg ?? (guildId ? this.guildConfigRepo.getOrCreate(guildId).ai.selfie : undefined);
    const preferredAutoOcId = guildId
      ? inferCardPreferredOcId(this.resolveEffectiveBinding(guildId).card)
      : undefined;
    return resolveActiveOcProfile(effectiveCfg, this.listOcProfiles(), preferredAutoOcId);
  }

  resolveActiveOcOutfit(
    selfieCfg?: AiSelfieConfig,
    nowMs = Date.now(),
    guildId?: string,
  ): OcOutfitPreset {
    const effectiveCfg =
      selfieCfg ?? (guildId ? this.guildConfigRepo.getOrCreate(guildId).ai.selfie : undefined);
    const oc = this.resolveActiveOcProfile(effectiveCfg, guildId);
    return resolveActiveOcOutfit({
      oc,
      selfieCfg: effectiveCfg,
      nowMs,
      timezone: this.timezone,
    });
  }

  getPackStore(): AiPackStore | undefined {
    return this.packStore;
  }

  async downloadTextAttachment(
    url: string,
    maxBytes = 2 * 1024 * 1024,
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    return downloadTextAttachmentOp(this.deps, url, maxBytes);
  }

  listPresets(): PresetPack[] {
    return listPresetsOp(this.deps);
  }

  listCards(): CharacterCardPack[] {
    return listCardsOp(this.deps);
  }

  reloadPacks(): { presets: number; cards: number; scripts: number } {
    const base = reloadPacksOp(this.deps);
    const scripts = this.stScriptStore?.reload() ?? 0;
    return { ...base, scripts };
  }

  listPackHistory(kind: 'preset' | 'card', id: string): PackHistoryEntry[] {
    return listPackHistoryOp(this.deps, kind, id);
  }

  importPresetJson(
    rawJsonText: string,
    opts: ImportPackOptions = {},
  ):
    | {
        ok: true;
        pack: PresetPack;
        sourceFormat: 'native_preset' | 'sillytavern_preset';
        archivedPrevious: boolean;
      }
    | { ok: false; error: string } {
    return importPresetJsonOp(this.deps, rawJsonText, opts);
  }

  importCardJson(
    rawJsonText: string,
    opts: ImportPackOptions = {},
  ):
    | {
        ok: true;
        pack: CharacterCardPack;
        sourceFormat: 'native_card' | 'sillytavern_card';
        archivedPrevious: boolean;
      }
    | { ok: false; error: string } {
    return importCardJsonOp(this.deps, rawJsonText, opts);
  }

  exportPreset(guildId: string, presetId?: string, channelId?: string): PresetPack | null {
    return exportPresetOp(this.deps, guildId, presetId, channelId);
  }

  exportCard(guildId: string, cardId?: string, channelId?: string): CharacterCardPack | null {
    return exportCardOp(this.deps, guildId, cardId, channelId);
  }

  rollbackPreset(
    id: string,
    selector?: string,
  ):
    | {
        ok: true;
        restored: PresetPack;
        restoredFrom: PackHistoryEntry;
        archivedPrevious: boolean;
      }
    | { ok: false; error: string } {
    return rollbackPresetOp(this.deps, id, selector);
  }

  rollbackCard(
    id: string,
    selector?: string,
  ):
    | {
        ok: true;
        restored: CharacterCardPack;
        restoredFrom: PackHistoryEntry;
        archivedPrevious: boolean;
      }
    | { ok: false; error: string } {
    return rollbackCardOp(this.deps, id, selector);
  }

  getPresetSnapshot(
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry; pack: PresetPack } | { ok: false; error: string } {
    return getPresetSnapshotOp(this.deps, id, selector);
  }

  getCardSnapshot(
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry; pack: CharacterCardPack } | { ok: false; error: string } {
    return getCardSnapshotOp(this.deps, id, selector);
  }

  diffPresets(
    id: string,
    against?: string,
  ): DiffPackOpSuccess<'preset'> | { ok: false; error: string } {
    return diffPresetsOp(this.deps, id, against);
  }

  diffCards(
    id: string,
    against?: string,
  ): DiffPackOpSuccess<'card'> | { ok: false; error: string } {
    return diffCardsOp(this.deps, id, against);
  }

  setGuildActivePreset(
    guildId: string,
    presetId: string,
  ): { ok: true; preset: PresetPack } | { ok: false; error: string } {
    return setGuildActivePresetOp(this.deps, guildId, presetId);
  }

  setGuildActiveCard(
    guildId: string,
    cardId: string,
  ): { ok: true; card: CharacterCardPack } | { ok: false; error: string } {
    return setGuildActiveCardOp(this.deps, guildId, cardId);
  }

  setChannelOverride(
    guildId: string,
    channelId: string,
    override: AiChannelOverride,
  ): { ok: true; override: AiChannelOverride } | { ok: false; error: string } {
    return setChannelOverrideOp(this.deps, guildId, channelId, override);
  }

  clearChannelOverride(guildId: string, channelId: string): boolean {
    return clearChannelOverrideOp(this.deps, guildId, channelId);
  }

  migrateLegacyGuildConfigToPacks(guildId: string): void {
    migrateLegacyGuildConfigToPacksOp(this.deps, guildId);
  }

  saveCustomPersona(
    guildId: string,
    input: {
      personaName: string;
      identityPrompt: string;
      soulPrompt: string;
      worldbook: string;
    },
  ): { activeCardId: string | null } {
    return saveCustomPersonaOp(this.deps, guildId, input);
  }

  resolveEffectiveBinding(guildId: string, channelId?: string): ResolvedAiBinding {
    return resolveEffectiveBindingOp(this.deps, guildId, channelId);
  }

  getLastChannelDebugTrace(guildId: string, channelId: string): ChannelDebugTrace | null {
    return this.debugTraces.get(`${guildId}:${channelId}`) ?? null;
  }

  previewCompiledPrompt(
    guildId: string,
    input: PreviewCompiledPromptInput,
  ): PreviewCompiledPromptOutput {
    return previewCompiledPromptOp(this.deps, guildId, input);
  }

  async previewCompiledPromptAsync(
    guildId: string,
    input: PreviewCompiledPromptInput,
  ): Promise<PreviewCompiledPromptOutput> {
    return previewCompiledPromptAsyncOp(this.deps, guildId, input);
  }

  getEffectivePluginState(guildId: string, channelId?: string): EffectivePluginState {
    return getEffectivePluginStateOp(this.deps, guildId, channelId);
  }

  setPluginProfile(
    guildId: string,
    profile: Exclude<AiPluginProfileId, 'custom'>,
    scope: 'guild' | 'channel' = 'guild',
    channelId?: string,
  ): AiPluginSettings {
    return setPluginProfileOp(this.deps, guildId, profile, scope, channelId);
  }

  updatePluginConfig(
    guildId: string,
    patch: AiPluginPatch,
    scope: 'guild' | 'channel' = 'guild',
    channelId?: string,
  ): { ok: true; settings: AiPluginSettings } | { ok: false; error: string } {
    return updatePluginConfigOp(this.deps, guildId, patch, scope, channelId);
  }

  clearChannelPluginOverride(guildId: string, channelId: string): boolean {
    return clearChannelPluginOverrideOp(this.deps, guildId, channelId);
  }

  listStScripts(): StoredStScriptMeta[] {
    return listStScriptsOp(this.deps);
  }

  importStScript(
    rawText: string,
    opts: { idOverride?: string; fileName?: string } = {},
  ): { ok: true; meta: StoredStScriptMeta } | { ok: false; error: string } {
    return importStScriptOp(this.deps, rawText, opts);
  }

  async deleteStScript(
    guildId: string,
    scriptId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return deleteStScriptOp(this.deps, guildId, scriptId);
  }

  isConfigured(): boolean {
    return this.llmClient.isConfigured();
  }

  getDefaultModel(): string {
    return this.llmClient.getDefaultModel();
  }

  getFallbackModel(): string {
    return this.llmClient.getFallbackModel();
  }

  shouldTrigger(params: {
    guildId: string;
    channelId: string;
    isMentioned: boolean;
    isReplyToBot: boolean;
  }): boolean {
    const cfg = this.guildConfigRepo.getOrCreate(params.guildId);
    return shouldTriggerAi({
      cfg,
      channelId: params.channelId,
      isMentioned: params.isMentioned,
      isReplyToBot: params.isReplyToBot,
    });
  }

  getChannelResetAt(guildId: string, channelId: string): number {
    return getChannelResetAtOp(this.deps, guildId, channelId);
  }

  resetChannelContext(guildId: string, channelId: string, nowMs = Date.now()): void {
    resetChannelContextOp(this.deps, guildId, channelId, nowMs);
  }

  listMemories(
    guildId: string,
    scopeType: AiMemoryScopeType,
    scopeId: string,
    limit = 30,
  ): AiMemoryRecord[] {
    return listMemoriesOp(this.deps, guildId, scopeType, scopeId, limit);
  }

  addMemory(input: {
    guildId: string;
    scopeType: AiMemoryScopeType;
    scopeId: string;
    category: string;
    content: string;
    createdBy: string;
  }): AiMemoryRecord {
    return addMemoryOp(this.deps, input);
  }

  getMemoryById(guildId: string, id: number): AiMemoryRecord | null {
    return getMemoryByIdOp(this.deps, guildId, id);
  }

  deleteMemory(guildId: string, id: number): boolean {
    return deleteMemoryOp(this.deps, guildId, id);
  }

  clearMemories(guildId: string, scopeType: AiMemoryScopeType, scopeId: string): number {
    return clearMemoriesOp(this.deps, guildId, scopeType, scopeId);
  }

  countMemories(guildId: string): {
    total: number;
    user: number;
    channel: number;
    guild: number;
  } {
    return countMemoriesOp(this.deps, guildId);
  }

  addRegexRule(
    guildId: string,
    input: AiRegexRuleInput,
  ): { ok: true; rule: AiRegexRule } | { ok: false; error: string } {
    return addRegexRuleOp(this.deps, guildId, input);
  }

  toggleRegexRule(
    guildId: string,
    ruleId: string,
  ): { ok: true; rule: AiRegexRule } | { ok: false; error: string } {
    return toggleRegexRuleOp(this.deps, guildId, ruleId);
  }

  deleteRegexRule(
    guildId: string,
    ruleId: string,
  ): { ok: true; rule: AiRegexRule } | { ok: false; error: string } {
    return deleteRegexRuleOp(this.deps, guildId, ruleId);
  }

  resetRegexRules(guildId: string): AiRegexRule[] {
    return resetRegexRulesOp(this.deps, guildId);
  }

  toggleAntiClichePrompt(guildId: string): boolean {
    return toggleAntiClichePromptOp(this.deps, guildId);
  }

  toggleInputSanitizer(guildId: string): boolean {
    return toggleInputSanitizerOp(this.deps, guildId);
  }

  cycleArmorMode(guildId: string): AiArmorMode {
    return cycleArmorModeOp(this.deps, guildId);
  }

  previewRegexRules(
    guildId: string,
    text: string,
    stage: 'input' | 'output',
  ): { before: string; after: string; changed: boolean } {
    return previewRegexRulesOp(this.deps, guildId, text, stage);
  }

  getUsageSummary(guildId: string, windowHours: number, nowMs = Date.now()): AiUsageSummary {
    return getUsageSummaryOp(this.deps, guildId, windowHours, nowMs);
  }

  listRecentUsageLogs(guildId: string, limit = 10): AiUsageLogRecord[] {
    return listRecentUsageLogsOp(this.deps, guildId, limit);
  }

  clearUsageLogs(guildId: string): number {
    return clearUsageLogsOp(this.deps, guildId);
  }

  updatePricing(guildId: string, inputPricePer1MUsd: number, outputPricePer1MUsd: number): void {
    updatePricingOp(this.deps, guildId, inputPricePer1MUsd, outputPricePer1MUsd);
  }

  listUserProfiles(guildId: string): AiUserProfile[] {
    return listUserProfilesOp(this.deps, guildId);
  }

  upsertUserProfile(
    guildId: string,
    input: { userId: string; alias: string; relation: AiUserRelation | string; note?: string },
  ): { ok: true; profile: AiUserProfile; updated: boolean } | { ok: false; error: string } {
    return upsertUserProfileOp(this.deps, guildId, input);
  }

  deleteUserProfile(
    guildId: string,
    userId: string,
  ): { ok: true; profile: AiUserProfile } | { ok: false; error: string } {
    return deleteUserProfileOp(this.deps, guildId, userId);
  }

  async generateReply(
    input: GenerateAiReplyInput,
    botId = 'bot',
  ): Promise<GenerateAiReplyResult> {
    return generateAiReplyOp(this.deps, input, botId);
  }
}
