import {
  resolveEffectiveArmorMode,
  resolveEffectivePluginSettings,
  type AiArmorMode,
  type AiChannelOverride,
} from '../../config/defaults.js';
import {
  applyAiPluginProfile,
  mergeAiPluginSettings,
  normalizeAiPluginPatch,
  normalizeAiPluginSettings,
} from './plugins/pluginConfig.js';
import type {
  AiPluginPatch,
  AiPluginProfileId,
  AiPluginSettings,
} from './plugins/pluginTypes.js';
import type { StoredStScriptMeta } from './plugins/stScriptHost/stScriptStore.js';
import type { AiServiceRuntimeDeps } from './aiTypes.js';

export interface EffectivePluginState {
  armorMode: AiArmorMode;
  guildPlugins: AiPluginSettings;
  effectivePlugins: AiPluginSettings;
  isChannelOverridden: boolean;
  channelPatch?: AiPluginPatch;
  installedScripts: StoredStScriptMeta[];
}

export function getEffectivePluginStateOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  channelId?: string,
): EffectivePluginState {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const guildPlugins = normalizeAiPluginSettings(cfg.ai.plugins);
  const chPatch = channelId ? cfg.ai.channelOverrides?.[channelId]?.plugins ?? undefined : undefined;
  return {
    armorMode: resolveEffectiveArmorMode(cfg.ai, channelId),
    guildPlugins,
    effectivePlugins: resolveEffectivePluginSettings(cfg.ai, channelId),
    isChannelOverridden: Boolean(chPatch),
    ...(chPatch ? { channelPatch: chPatch } : {}),
    installedScripts: deps.stScriptStore?.listScripts() ?? [],
  };
}

function updateChannelPluginOverride(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  channelId: string,
  nextPatch: AiPluginPatch | undefined,
): void {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const overrides: Record<string, AiChannelOverride> = { ...(cfg.ai.channelOverrides ?? {}) };
  const existing = { ...(overrides[channelId] ?? {}) };
  if (nextPatch && Object.keys(nextPatch).length > 0) {
    existing.plugins = nextPatch;
    overrides[channelId] = existing;
  } else {
    delete existing.plugins;
    if (Object.keys(existing).length === 0) {
      delete overrides[channelId];
    } else {
      overrides[channelId] = existing;
    }
  }
  deps.guildConfigRepo.updateAi(guildId, {
    ...cfg.ai,
    channelOverrides: overrides,
  });
}

export function setPluginProfileOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  profile: Exclude<AiPluginProfileId, 'custom'>,
  scope: 'guild' | 'channel',
  channelId?: string,
): AiPluginSettings {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const guildPlugins = normalizeAiPluginSettings(cfg.ai.plugins);
  if (scope === 'channel' && channelId) {
    const existingPatch = cfg.ai.channelOverrides?.[channelId]?.plugins ?? undefined;
    const nextPatch: AiPluginPatch = {
      profile,
      ...(existingPatch?.stScriptBridge ? { stScriptBridge: existingPatch.stScriptBridge } : {}),
    };
    updateChannelPluginOverride(deps, guildId, channelId, nextPatch);
    return resolveEffectivePluginSettings(deps.guildConfigRepo.getOrCreate(guildId).ai, channelId);
  }

  const nextGuild = applyAiPluginProfile(profile, guildPlugins);
  deps.guildConfigRepo.updateAi(guildId, {
    ...cfg.ai,
    plugins: nextGuild,
  });
  return nextGuild;
}

export function updatePluginConfigOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  patch: AiPluginPatch,
  scope: 'guild' | 'channel',
  channelId?: string,
): { ok: true; settings: AiPluginSettings } | { ok: false; error: string } {
  const normalizedPatch = normalizeAiPluginPatch(patch);
  if (!normalizedPatch) {
    return { ok: false, error: '未提供有效的插件参数修改项。' };
  }

  if (normalizedPatch.stScriptBridge?.scriptId) {
    const exists = deps.stScriptStore?.getScript(normalizedPatch.stScriptBridge.scriptId);
    if (!exists) {
      return {
        ok: false,
        error: `找不到名为 \`${normalizedPatch.stScriptBridge.scriptId}\` 的外部酒馆脚本，请先用 \`/ai plugin script_import\` 上传。`,
      };
    }
  }

  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const guildPlugins = normalizeAiPluginSettings(cfg.ai.plugins);

  if (scope === 'channel' && channelId) {
    const currentEffective = resolveEffectivePluginSettings(cfg.ai, channelId);
    const mergedTarget = mergeAiPluginSettings(currentEffective, normalizedPatch);
    const existingChPatch = cfg.ai.channelOverrides?.[channelId]?.plugins ?? {};
    const hadConcreteProfile =
      existingChPatch.profile !== undefined && existingChPatch.profile !== 'custom';
    const combinedPatch: AiPluginPatch =
      hadConcreteProfile && !normalizedPatch.profile
        ? {
            profile: 'custom',
            cacheStablePrefix: mergedTarget.cacheStablePrefix,
            smartRiskTrigger: mergedTarget.smartRiskTrigger,
            promptHygiene: { ...mergedTarget.promptHygiene },
            cotControl: { ...mergedTarget.cotControl },
            neutralPadding: { ...mergedTarget.neutralPadding },
            inputArmor: { ...mergedTarget.inputArmor },
            toolTransport: { ...mergedTarget.toolTransport },
            stScriptBridge: {
              ...mergedTarget.stScriptBridge,
              settingsOverride: { ...mergedTarget.stScriptBridge.settingsOverride },
            },
          }
        : {
            ...existingChPatch,
            ...normalizedPatch,
            profile: normalizedPatch.profile ?? 'custom',
            ...(normalizedPatch.promptHygiene
              ? {
                  promptHygiene: {
                    ...(existingChPatch.promptHygiene ?? {}),
                    ...normalizedPatch.promptHygiene,
                  },
                }
              : {}),
            ...(normalizedPatch.cotControl
              ? {
                  cotControl: {
                    ...(existingChPatch.cotControl ?? {}),
                    ...normalizedPatch.cotControl,
                  },
                }
              : {}),
            ...(normalizedPatch.neutralPadding
              ? {
                  neutralPadding: {
                    ...(existingChPatch.neutralPadding ?? {}),
                    ...normalizedPatch.neutralPadding,
                  },
                }
              : {}),
            ...(normalizedPatch.inputArmor
              ? {
                  inputArmor: {
                    ...(existingChPatch.inputArmor ?? {}),
                    ...normalizedPatch.inputArmor,
                  },
                }
              : {}),
            ...(normalizedPatch.toolTransport
              ? {
                  toolTransport: {
                    ...(existingChPatch.toolTransport ?? {}),
                    ...normalizedPatch.toolTransport,
                  },
                }
              : {}),
            ...(normalizedPatch.stScriptBridge
              ? {
                  stScriptBridge: {
                    ...(existingChPatch.stScriptBridge ?? {}),
                    ...normalizedPatch.stScriptBridge,
                  },
                }
              : {}),
          };
    updateChannelPluginOverride(deps, guildId, channelId, combinedPatch);
    return { ok: true, settings: mergedTarget };
  }

  const nextGuild = mergeAiPluginSettings(guildPlugins, normalizedPatch);
  deps.guildConfigRepo.updateAi(guildId, {
    ...cfg.ai,
    plugins: nextGuild,
  });
  return { ok: true, settings: nextGuild };
}

export function clearChannelPluginOverrideOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  channelId: string,
): boolean {
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  if (!cfg.ai.channelOverrides?.[channelId]?.plugins) {
    return false;
  }
  updateChannelPluginOverride(deps, guildId, channelId, undefined);
  return true;
}

export function listStScriptsOp(deps: AiServiceRuntimeDeps): StoredStScriptMeta[] {
  return deps.stScriptStore?.listScripts() ?? [];
}

export function importStScriptOp(
  deps: AiServiceRuntimeDeps,
  rawText: string,
  opts: { idOverride?: string; fileName?: string } = {},
): { ok: true; meta: StoredStScriptMeta } | { ok: false; error: string } {
  if (!deps.stScriptStore) {
    return { ok: false, error: '当前运行模式未启用磁盘脚本存储目录（内存数据库模式）。' };
  }
  const imported = deps.stScriptStore.importScript(rawText, opts);
  if (imported.ok) {
    void deps.stScriptHost?.evictScript(imported.meta.id);
  }
  return imported;
}

export async function deleteStScriptOp(
  deps: AiServiceRuntimeDeps,
  guildId: string,
  scriptId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!deps.stScriptStore) {
    return { ok: false, error: '当前未启用磁盘脚本目录。' };
  }
  const deleted = deps.stScriptStore.deleteScript(scriptId);
  if (!deleted) {
    return { ok: false, error: `未找到编号为 \`${scriptId}\` 的外部酒馆脚本。` };
  }
  await deps.stScriptHost?.evictScript(scriptId);

  // Detach from guild or channel overrides if referencing the deleted script
  const cfg = deps.guildConfigRepo.getOrCreate(guildId);
  const guildPlugins = normalizeAiPluginSettings(cfg.ai.plugins);
  let changed = false;
  if (guildPlugins.stScriptBridge.scriptId === scriptId) {
    guildPlugins.stScriptBridge.scriptId = null;
    guildPlugins.stScriptBridge.enabled = false;
    changed = true;
  }
  const nextOverrides: Record<string, AiChannelOverride> = { ...(cfg.ai.channelOverrides ?? {}) };
  for (const [chId, ov] of Object.entries(nextOverrides)) {
    if (ov.plugins?.stScriptBridge?.scriptId === scriptId) {
      nextOverrides[chId] = {
        ...ov,
        plugins: {
          ...ov.plugins,
          stScriptBridge: {
            ...ov.plugins.stScriptBridge,
            scriptId: null,
            enabled: false,
          },
        },
      };
      changed = true;
    }
  }
  if (changed) {
    deps.guildConfigRepo.updateAi(guildId, {
      ...cfg.ai,
      plugins: guildPlugins,
      channelOverrides: nextOverrides,
    });
  }
  return { ok: true };
}
