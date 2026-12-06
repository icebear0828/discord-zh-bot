import {
  DEFAULT_AI_CONFIG,
  type AiChannelOverride,
  type AiPersonaPresetKey,
} from '../../config/defaults.js';
import {
  importCardFromUnknownJson,
  importPresetFromUnknownJson,
  type ImportPackOptions,
} from '../stPresetConverter.js';
import type { AiPackStore } from './packs/packDiskStore.js';
import {
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
  DEFAULT_PACK_PRESET_ID,
  isValidPackId,
  slugifyPackId,
  type CharacterCardPack,
  type PackHistoryEntry,
  type PresetPack,
} from './packs/packTypesAndBuiltins.js';
import type { AiServiceRuntimeDeps, ResolvedAiBinding } from './aiTypes.js';

type PackKind = 'preset' | 'card';

interface PackKindMap {
  preset: { pack: PresetPack; sourceFormat: 'native_preset' | 'sillytavern_preset' };
  card: { pack: CharacterCardPack; sourceFormat: 'native_card' | 'sillytavern_card' };
}

type PackOpSet<K extends PackKind> = {
  storeLabel: string;
  displayLabel: string;
  list: (store: AiPackStore) => PackKindMap[K]['pack'][];
  createDefault: () => PackKindMap[K]['pack'];
  get: (store: AiPackStore, id: string) => PackKindMap[K]['pack'] | null;
  builtinFallback: (id: string) => PackKindMap[K]['pack'] | null;
  importUnknown: (
    parsed: unknown,
    opts: ImportPackOptions,
  ) =>
    | { ok: true; pack: PackKindMap[K]['pack']; sourceFormat: PackKindMap[K]['sourceFormat'] }
    | { ok: false; error: string };
  save: (
    store: AiPackStore,
    pack: PackKindMap[K]['pack'],
  ) => { ok: true; pack: PackKindMap[K]['pack']; archivedPrevious: boolean } | { ok: false; error: string };
  rollback: (
    store: AiPackStore,
    id: string,
    file?: string,
  ) => { ok: true; restored: PackKindMap[K]['pack'] } | { ok: false; error: string };
  fromResolved: (binding: ResolvedAiBinding) => PackKindMap[K]['pack'];
};

const PACK_KIND_OPS: { [K in PackKind]: PackOpSet<K> } = {
  preset: {
    storeLabel: '预设',
    displayLabel: '破限预设',
    list: (store) => store.listPresets(),
    createDefault: createBuiltinDefaultPreset,
    get: (store, id) => store.getPreset(id),
    builtinFallback: (id) => (id === DEFAULT_PACK_PRESET_ID ? createBuiltinDefaultPreset() : null),
    importUnknown: importPresetFromUnknownJson,
    save: (store, pack) => store.savePreset(pack),
    rollback: (store, id, file) => store.rollbackPreset(id, file),
    fromResolved: (binding) => binding.preset,
  },
  card: {
    storeLabel: '角色卡',
    displayLabel: '角色卡',
    list: (store) => store.listCards(),
    createDefault: createBuiltinDefaultCard,
    get: (store, id) => store.getCard(id),
    builtinFallback: () => null,
    importUnknown: importCardFromUnknownJson,
    save: (store, pack) => store.saveCard(pack),
    rollback: (store, id, file) => store.rollbackCard(id, file),
    fromResolved: (binding) => binding.card,
  },
};

function findPackByKind<K extends PackKind>(
  packStore: AiPackStore | undefined,
  kind: K,
  id: string,
  allowBuiltinFallback: boolean,
): PackKindMap[K]['pack'] | null {
  const ops = PACK_KIND_OPS[kind];
  return packStore ? ops.get(packStore, id) : allowBuiltinFallback ? ops.builtinFallback(id) : null;
}

function listPacksByKind<K extends PackKind>(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  kind: K,
): PackKindMap[K]['pack'][] {
  const ops = PACK_KIND_OPS[kind];
  return deps.packStore ? ops.list(deps.packStore) : [ops.createDefault()];
}

function importPackJsonByKind<K extends PackKind>(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  kind: K,
  rawJsonText: string,
  opts: ImportPackOptions,
):
  | { ok: true; pack: PackKindMap[K]['pack']; sourceFormat: PackKindMap[K]['sourceFormat']; archivedPrevious: boolean }
  | { ok: false; error: string } {
  const ops = PACK_KIND_OPS[kind];
  if (!deps.packStore) {
    return { ok: false, error: `当前环境未挂载磁盘${ops.storeLabel}仓库（AiPackStore）。` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}` };
  }
  const imported = ops.importUnknown(parsed, opts);
  if (!imported.ok) return imported;

  const saved = ops.save(deps.packStore, imported.pack);
  if (!saved.ok) return saved;
  return { ok: true, pack: saved.pack, sourceFormat: imported.sourceFormat, archivedPrevious: saved.archivedPrevious };
}

function exportPackByKind<K extends PackKind>(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'llmClient' | 'packStore'>,
  kind: K,
  guildId: string,
  packId?: string,
  channelId?: string,
): PackKindMap[K]['pack'] | null {
  const trimmed = packId?.trim();
  if (trimmed) return findPackByKind(deps.packStore, kind, trimmed, true);
  return PACK_KIND_OPS[kind].fromResolved(resolveEffectiveBindingOp(deps, guildId, channelId));
}

function rollbackPackByKind<K extends PackKind>(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  kind: K,
  id: string,
  targetFileName?: string,
): { ok: true; restored: PackKindMap[K]['pack'] } | { ok: false; error: string } {
  const ops = PACK_KIND_OPS[kind];
  if (!deps.packStore) {
    return { ok: false, error: `当前环境未挂载磁盘${ops.storeLabel}仓库（AiPackStore）。` };
  }
  return ops.rollback(deps.packStore, id, targetFileName);
}

function resolvePackCandidate<K extends PackKind>(
  packStore: AiPackStore | undefined,
  kind: K,
  packId: string,
): { ok: true; pack: PackKindMap[K]['pack'] } | { ok: false; error: string } {
  const trimmed = packId.trim();
  const found = findPackByKind(packStore, kind, trimmed, true);
  if (!found) {
    return { ok: false, error: `找不到编号为 \`${trimmed}\` 的${PACK_KIND_OPS[kind].displayLabel}。` };
  }
  return { ok: true, pack: found };
}

function validateChannelOverridePack<K extends PackKind>(
  packStore: AiPackStore | undefined,
  kind: K,
  id: string | null | undefined,
): { ok: true } | { ok: false; error: string } {
  if (!id) return { ok: true };
  if (!findPackByKind(packStore, kind, id, false)) {
    return { ok: false, error: `找不到${PACK_KIND_OPS[kind].displayLabel} \`${id}\`。` };
  }
  return { ok: true };
}

export async function downloadTextAttachmentOp(
  deps: Pick<AiServiceRuntimeDeps, 'fetchFn'>,
  url: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const res = await deps.fetchFn(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, error: `下载附件失败（HTTP ${res.status}）。` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0) return { ok: false, error: '上传的附件内容为空。' };
    if (buf.byteLength > maxBytes) {
      return { ok: false, error: `附件体积超出限制（最大允许 ${(maxBytes / 1024 / 1024).toFixed(1)} MB）。` };
    }
    return { ok: true, text: buf.toString('utf8') };
  } catch (err) {
    return { ok: false, error: `读取附件异常：${err instanceof Error ? err.message : String(err)}` };
  }
}

export function listPresetsOp(deps: Pick<AiServiceRuntimeDeps, 'packStore'>): PresetPack[] {
  return listPacksByKind(deps, 'preset');
}

export function listCardsOp(deps: Pick<AiServiceRuntimeDeps, 'packStore'>): CharacterCardPack[] {
  return listPacksByKind(deps, 'card');
}

export function reloadPacksOp(deps: Pick<AiServiceRuntimeDeps, 'packStore'>): { presets: number; cards: number } {
  return deps.packStore ? deps.packStore.reloadAll() : { presets: 1, cards: 1 };
}

export function listPackHistoryOp(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  kind: PackKind,
  id: string,
): PackHistoryEntry[] {
  return deps.packStore ? deps.packStore.listHistory(kind, id) : [];
}

export function importPresetJsonOp(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  rawJsonText: string,
  opts: ImportPackOptions = {},
):
  | { ok: true; pack: PresetPack; sourceFormat: 'native_preset' | 'sillytavern_preset'; archivedPrevious: boolean }
  | { ok: false; error: string } {
  return importPackJsonByKind(deps, 'preset', rawJsonText, opts);
}

export function importCardJsonOp(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  rawJsonText: string,
  opts: ImportPackOptions = {},
):
  | { ok: true; pack: CharacterCardPack; sourceFormat: 'native_card' | 'sillytavern_card'; archivedPrevious: boolean }
  | { ok: false; error: string } {
  return importPackJsonByKind(deps, 'card', rawJsonText, opts);
}

export function exportPresetOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'llmClient' | 'packStore'>,
  guildId: string,
  presetId?: string,
  channelId?: string,
): PresetPack | null {
  return exportPackByKind(deps, 'preset', guildId, presetId, channelId);
}

export function exportCardOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'llmClient' | 'packStore'>,
  guildId: string,
  cardId?: string,
  channelId?: string,
): CharacterCardPack | null {
  return exportPackByKind(deps, 'card', guildId, cardId, channelId);
}

export function rollbackPresetOp(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  id: string,
  targetFileName?: string,
): { ok: true; restored: PresetPack } | { ok: false; error: string } {
  return rollbackPackByKind(deps, 'preset', id, targetFileName);
}

export function rollbackCardOp(
  deps: Pick<AiServiceRuntimeDeps, 'packStore'>,
  id: string,
  targetFileName?: string,
): { ok: true; restored: CharacterCardPack } | { ok: false; error: string } {
  return rollbackPackByKind(deps, 'card', id, targetFileName);
}

export function setGuildActivePresetOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'packStore'>,
  guildId: string,
  presetId: string,
): { ok: true; preset: PresetPack } | { ok: false; error: string } {
  const found = resolvePackCandidate(deps.packStore, 'preset', presetId);
  if (!found.ok) return found;
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  deps.guildConfigRepo.updateAi(guildId, { ...cfg.ai, activePresetId: found.pack.id });
  return { ok: true, preset: found.pack };
}

export function setGuildActiveCardOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'packStore'>,
  guildId: string,
  cardId: string,
): { ok: true; card: CharacterCardPack } | { ok: false; error: string } {
  const found = resolvePackCandidate(deps.packStore, 'card', cardId);
  if (!found.ok) return found;
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const nextPreset: AiPersonaPresetKey =
    found.pack.id === 'community' ||
    found.pack.id === 'roast' ||
    found.pack.id === 'assistant' ||
    found.pack.id === 'beauty'
      ? found.pack.id
      : 'custom';
  deps.guildConfigRepo.updateAi(guildId, {
    ...cfg.ai,
    preset: nextPreset,
    activeCardId: found.pack.id,
    personaName: found.pack.personaName,
    identityPrompt: found.pack.identityPrompt,
    soulPrompt: found.pack.soulPrompt,
    worldbook: found.pack.worldbook || cfg.ai.worldbook,
  });
  return { ok: true, card: found.pack };
}

export function setChannelOverrideOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'packStore'>,
  guildId: string,
  channelId: string,
  override: AiChannelOverride,
): { ok: true; override: AiChannelOverride } | { ok: false; error: string } {
  const presetCheck = validateChannelOverridePack(deps.packStore, 'preset', override.presetId);
  if (!presetCheck.ok) return presetCheck;
  const cardCheck = validateChannelOverridePack(deps.packStore, 'card', override.cardId);
  if (!cardCheck.ok) return cardCheck;

  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const existingOverrides = { ...(cfg.ai.channelOverrides ?? {}) };
  const merged: AiChannelOverride = {
    ...(existingOverrides[channelId] ?? {}),
    ...(override.presetId !== undefined ? { presetId: override.presetId } : {}),
    ...(override.cardId !== undefined ? { cardId: override.cardId } : {}),
    ...(override.modelOverride !== undefined ? { modelOverride: override.modelOverride } : {}),
    ...(override.fallbackModel !== undefined ? { fallbackModel: override.fallbackModel } : {}),
    ...(override.armorMode !== undefined ? { armorMode: override.armorMode } : {}),
  };
  existingOverrides[channelId] = merged;
  deps.guildConfigRepo.updateAi(guildId, { ...cfg.ai, channelOverrides: existingOverrides });
  return { ok: true, override: merged };
}

export function clearChannelOverrideOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo'>,
  guildId: string,
  channelId: string,
): boolean {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const existingOverrides = { ...(cfg.ai.channelOverrides ?? {}) };
  if (!(channelId in existingOverrides)) return false;
  delete existingOverrides[channelId];
  deps.guildConfigRepo.updateAi(guildId, { ...cfg.ai, channelOverrides: existingOverrides });
  return true;
}

export function saveCustomPersonaOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'packStore'>,
  guildId: string,
  input: { personaName: string; identityPrompt: string; soulPrompt: string; worldbook: string },
): { activeCardId: string | null } {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  let nextActiveCardId: string | null = null;

  if (deps.packStore) {
    const customCardId = slugifyPackId(`custom-guild-${guildId.slice(-6)}`, 'custom-card');
    const existing = deps.packStore.getCard(customCardId);
    const saved = deps.packStore.saveCard({
      schemaVersion: 1,
      kind: 'card',
      id: customCardId,
      name: `✍️ ${input.personaName}（自定义人设）`,
      version: existing?.version ?? '1.0.0',
      personaName: input.personaName,
      identityPrompt: input.identityPrompt,
      soulPrompt: input.soulPrompt,
      exampleDialogue: existing?.exampleDialogue ?? '',
      ...(existing?.postHistoryInstructions
        ? { postHistoryInstructions: existing.postHistoryInstructions }
        : {}),
      worldbook: input.worldbook,
      lorebookEntries: existing?.lorebookEntries ?? [],
      regexRules: existing?.regexRules ?? [],
    });
    if (saved.ok) nextActiveCardId = saved.pack.id;
  }

  deps.guildConfigRepo.updateAi(guildId, {
    ...cfg.ai,
    preset: 'custom',
    activeCardId: nextActiveCardId,
    personaName: input.personaName,
    identityPrompt: input.identityPrompt,
    soulPrompt: input.soulPrompt,
    worldbook: input.worldbook,
  });
  return { activeCardId: nextActiveCardId };
}

export function migrateLegacyGuildConfigToPacksOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'packStore'>,
  guildId: string,
): void {
  if (!deps.packStore) return;
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const aiCfg = cfg.ai;
  if (aiCfg.activeCardId && deps.packStore.getCard(aiCfg.activeCardId)) return;

  // Only bind an existing disk card when preset is NOT 'custom' and prompts match identically
  if (aiCfg.preset !== 'custom') {
    const matchedDiskCard = deps.packStore
      .listCards()
      .find(
        (c) =>
          c.personaName === aiCfg.personaName &&
          c.identityPrompt.trim() === aiCfg.identityPrompt.trim() &&
          c.soulPrompt.trim() === aiCfg.soulPrompt.trim(),
      );
    if (matchedDiskCard) {
      deps.guildConfigRepo.updateAi(guildId, {
        ...aiCfg,
        activeCardId: matchedDiskCard.id,
        activePresetId: aiCfg.activePresetId || DEFAULT_PACK_PRESET_ID,
      });
      return;
    }
  }

  const isNonDefault =
    aiCfg.preset === 'custom' ||
    aiCfg.personaName !== DEFAULT_AI_CONFIG.personaName ||
    aiCfg.identityPrompt !== DEFAULT_AI_CONFIG.identityPrompt ||
    aiCfg.soulPrompt !== DEFAULT_AI_CONFIG.soulPrompt;
  if (!isNonDefault) return;

  const cardId =
    isValidPackId(aiCfg.preset) && aiCfg.preset !== 'custom' && !deps.packStore.getCard(aiCfg.preset)
      ? aiCfg.preset
      : slugifyPackId(`custom-guild-${guildId.slice(-6)}`, 'migrated-card');
  const saved = deps.packStore.saveCard({
    schemaVersion: 1,
    kind: 'card',
    id: cardId,
    name:
      aiCfg.preset === 'custom'
        ? `✍️ ${aiCfg.personaName}（自定义人设）`
        : `${aiCfg.personaName}（存量自动迁入）`,
    version: '1.0.0',
    personaName: aiCfg.personaName,
    identityPrompt: aiCfg.identityPrompt,
    soulPrompt: aiCfg.soulPrompt,
    exampleDialogue: '',
    worldbook: aiCfg.worldbook,
    lorebookEntries: [],
    regexRules: [],
  });
  if (saved.ok) {
    deps.guildConfigRepo.updateAi(guildId, {
      ...aiCfg,
      activeCardId: saved.pack.id,
      activePresetId: aiCfg.activePresetId || DEFAULT_PACK_PRESET_ID,
    });
  }
}

export function resolveEffectiveBindingOp(
  deps: Pick<AiServiceRuntimeDeps, 'guildConfigRepo' | 'llmClient' | 'packStore'>,
  guildId: string,
  channelId?: string,
): ResolvedAiBinding {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const aiCfg = cfg.ai;
  const chOverride = channelId ? aiCfg.channelOverrides?.[channelId] : undefined;

  const requestedPresetId = chOverride?.presetId || aiCfg.activePresetId || DEFAULT_PACK_PRESET_ID;
  const presetFromStore = findPackByKind(deps.packStore, 'preset', requestedPresetId, false);
  const preset = presetFromStore ?? createBuiltinDefaultPreset();
  const usingCustomPreset = Boolean(presetFromStore && presetFromStore.id !== DEFAULT_PACK_PRESET_ID);

  const requestedCardId = chOverride?.cardId || aiCfg.activeCardId || null;
  const cardFromStore = requestedCardId ? findPackByKind(deps.packStore, 'card', requestedCardId, false) : null;

  const card: CharacterCardPack = cardFromStore ?? {
    schemaVersion: 1,
    kind: 'card',
    id: aiCfg.preset || 'inline-guild-config',
    name: aiCfg.personaName,
    version: '1.0.0',
    personaName: aiCfg.personaName,
    identityPrompt: aiCfg.identityPrompt,
    soulPrompt: aiCfg.soulPrompt,
    exampleDialogue: '',
    worldbook: aiCfg.worldbook,
    lorebookEntries: [],
    regexRules: [],
  };

  const effectiveModel =
    chOverride?.modelOverride?.trim() || aiCfg.modelOverride?.trim() || deps.llmClient.getDefaultModel();

  const rawFallback =
    chOverride?.fallbackModel !== undefined
      ? chOverride.fallbackModel
      : aiCfg.fallbackModel?.trim() || deps.llmClient.getFallbackModel() || null;
  const normalizedFallback = rawFallback?.trim() || null;
  const effectiveFallbackModel =
    normalizedFallback && normalizedFallback !== effectiveModel ? normalizedFallback : null;

  return {
    preset,
    card,
    effectiveModel,
    effectiveFallbackModel,
    usingCustomPreset,
    isChannelOverridden: Boolean(chOverride),
    ...(chOverride ? { channelOverride: chOverride } : {}),
  };
}
