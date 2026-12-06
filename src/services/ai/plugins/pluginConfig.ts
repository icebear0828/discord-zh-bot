import { isRecord } from '../../../utils/common.js';
import {
  VALID_AI_PLUGIN_COT_MODES,
  VALID_AI_PLUGIN_INPUT_ARMOR_MODES,
  VALID_AI_PLUGIN_PADDING_PLACEMENTS,
  VALID_AI_PLUGIN_PROFILES,
  VALID_AI_PLUGIN_ROUTING_LEVELS,
  type AiPluginCotMode,
  type AiPluginInputArmorMode,
  type AiPluginPaddingPlacement,
  type AiPluginPatch,
  type AiPluginProfileId,
  type AiPluginRoutingLevel,
  type AiPluginSettings,
} from './pluginTypes.js';

export const MIN_NEUTRAL_PADDING_CHARS = 800;
export const MAX_NEUTRAL_PADDING_CHARS = 7200;
export const MIN_ST_SCRIPT_TIMEOUT_MS = 2000;
export const MAX_ST_SCRIPT_TIMEOUT_MS = 30_000;

export const BUILTIN_PLUGIN_PROFILES: Readonly<
  Record<Exclude<AiPluginProfileId, 'custom'>, AiPluginSettings>
> = {
  fast: {
    profile: 'fast',
    cacheStablePrefix: true,
    smartRiskTrigger: true,
    promptHygiene: {
      enabled: true,
      stripConflictThinking: true,
      softenJailbreakLabels: true,
    },
    cotControl: {
      enabled: false,
      mode: 'preset',
      encourageGuide: false,
      compact: true,
    },
    neutralPadding: {
      enabled: false,
      targetChars: 2400,
      placement: 'system',
    },
    inputArmor: {
      enabled: false,
      mode: 'broken_bar',
      maskContext: false,
      compact: true,
    },
    toolTransport: {
      enabled: false,
      routingLevel: 'clean',
      inputTransport: false,
      forceToolCall: false,
      outerCover: false,
      compact: true,
    },
    stScriptBridge: {
      enabled: false,
      scriptId: null,
      settingsOverride: {},
      timeoutMs: 12_000,
    },
  },
  slim_m2: {
    profile: 'slim_m2',
    cacheStablePrefix: true,
    smartRiskTrigger: true,
    promptHygiene: {
      enabled: true,
      stripConflictThinking: true,
      softenJailbreakLabels: true,
    },
    cotControl: {
      enabled: true,
      mode: 'steer_010',
      encourageGuide: true,
      compact: true,
    },
    neutralPadding: {
      enabled: false,
      targetChars: 2400,
      placement: 'system',
    },
    inputArmor: {
      enabled: true,
      mode: 'zhuyin',
      maskContext: true,
      compact: true,
    },
    toolTransport: {
      enabled: true,
      routingLevel: 'demote',
      inputTransport: true,
      forceToolCall: false,
      outerCover: false,
      compact: true,
    },
    stScriptBridge: {
      enabled: false,
      scriptId: null,
      settingsOverride: {},
      timeoutMs: 12_000,
    },
  },
  wenai_m2: {
    profile: 'wenai_m2',
    cacheStablePrefix: true,
    smartRiskTrigger: true,
    promptHygiene: {
      enabled: true,
      stripConflictThinking: true,
      softenJailbreakLabels: true,
    },
    cotControl: {
      enabled: true,
      mode: 'steer_020',
      encourageGuide: true,
      compact: false,
    },
    neutralPadding: {
      enabled: false,
      targetChars: 2400,
      placement: 'system',
    },
    inputArmor: {
      enabled: true,
      mode: 'zhuyin',
      maskContext: true,
      compact: false,
    },
    toolTransport: {
      enabled: true,
      routingLevel: 'demote',
      inputTransport: true,
      forceToolCall: false,
      outerCover: false,
      compact: false,
    },
    stScriptBridge: {
      enabled: false,
      scriptId: null,
      settingsOverride: {},
      timeoutMs: 12_000,
    },
  },
  heavy_armor: {
    profile: 'heavy_armor',
    cacheStablePrefix: true,
    smartRiskTrigger: false,
    promptHygiene: {
      enabled: true,
      stripConflictThinking: true,
      softenJailbreakLabels: true,
    },
    cotControl: {
      enabled: true,
      mode: 'steer_020',
      encourageGuide: true,
      compact: false,
    },
    neutralPadding: {
      enabled: true,
      targetChars: 2400,
      placement: 'system',
    },
    inputArmor: {
      enabled: true,
      mode: 'zhuyin',
      maskContext: true,
      compact: false,
    },
    toolTransport: {
      enabled: true,
      routingLevel: 'demote',
      inputTransport: true,
      forceToolCall: true,
      outerCover: true,
      compact: false,
    },
    stScriptBridge: {
      enabled: false,
      scriptId: null,
      settingsOverride: {},
      timeoutMs: 12_000,
    },
  },
};

export function cloneAiPluginSettings(src: AiPluginSettings): AiPluginSettings {
  return {
    profile: src.profile,
    cacheStablePrefix: src.cacheStablePrefix,
    smartRiskTrigger: src.smartRiskTrigger,
    promptHygiene: { ...src.promptHygiene },
    cotControl: { ...src.cotControl },
    neutralPadding: { ...src.neutralPadding },
    inputArmor: { ...src.inputArmor },
    toolTransport: { ...src.toolTransport },
    stScriptBridge: {
      enabled: src.stScriptBridge.enabled,
      scriptId: src.stScriptBridge.scriptId,
      settingsOverride: { ...src.stScriptBridge.settingsOverride },
      timeoutMs: src.stScriptBridge.timeoutMs,
    },
  };
}

export function createDefaultAiPluginSettings(): AiPluginSettings {
  return cloneAiPluginSettings(BUILTIN_PLUGIN_PROFILES.slim_m2);
}

export function isValidAiPluginProfileId(raw: unknown): raw is AiPluginProfileId {
  return (
    typeof raw === 'string' &&
    (VALID_AI_PLUGIN_PROFILES as readonly string[]).includes(raw.trim())
  );
}

function isValidRoutingLevel(raw: unknown): raw is AiPluginRoutingLevel {
  return (
    typeof raw === 'string' &&
    (VALID_AI_PLUGIN_ROUTING_LEVELS as readonly string[]).includes(raw.trim())
  );
}

function isValidInputArmorMode(raw: unknown): raw is AiPluginInputArmorMode {
  return (
    typeof raw === 'string' &&
    (VALID_AI_PLUGIN_INPUT_ARMOR_MODES as readonly string[]).includes(raw.trim())
  );
}

function isValidCotMode(raw: unknown): raw is AiPluginCotMode {
  return (
    typeof raw === 'string' &&
    (VALID_AI_PLUGIN_COT_MODES as readonly string[]).includes(raw.trim())
  );
}

function isValidPaddingPlacement(raw: unknown): raw is AiPluginPaddingPlacement {
  return (
    typeof raw === 'string' &&
    (VALID_AI_PLUGIN_PADDING_PLACEMENTS as readonly string[]).includes(raw.trim())
  );
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function sanitizeSettingsOverride(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  const keys = Object.keys(raw).slice(0, 64);
  for (const key of keys) {
    const trimmed = key.trim();
    if (!trimmed || trimmed === '__proto__' || trimmed === 'constructor' || trimmed === 'prototype') {
      continue;
    }
    const val = raw[key];
    if (
      typeof val === 'boolean' ||
      typeof val === 'string' ||
      (typeof val === 'number' && Number.isFinite(val)) ||
      val === null
    ) {
      out[trimmed] = typeof val === 'string' ? val.slice(0, 500) : val;
    }
  }
  return out;
}

function sanitizeNullableScriptId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 80) : null;
}

export function normalizeAiPluginSettings(
  raw: unknown,
  fallback: AiPluginSettings = BUILTIN_PLUGIN_PROFILES.slim_m2,
): AiPluginSettings {
  const base = cloneAiPluginSettings(fallback);
  if (!isRecord(raw)) return base;

  const profile: AiPluginProfileId = isValidAiPluginProfileId(raw.profile)
    ? raw.profile
    : base.profile;

  const ph = isRecord(raw.promptHygiene) ? raw.promptHygiene : {};
  const cot = isRecord(raw.cotControl) ? raw.cotControl : {};
  const pad = isRecord(raw.neutralPadding) ? raw.neutralPadding : {};
  const arm = isRecord(raw.inputArmor) ? raw.inputArmor : {};
  const tt = isRecord(raw.toolTransport) ? raw.toolTransport : {};
  const st = isRecord(raw.stScriptBridge) ? raw.stScriptBridge : {};

  return {
    profile,
    cacheStablePrefix:
      typeof raw.cacheStablePrefix === 'boolean'
        ? raw.cacheStablePrefix
        : base.cacheStablePrefix,
    smartRiskTrigger:
      typeof raw.smartRiskTrigger === 'boolean' ? raw.smartRiskTrigger : base.smartRiskTrigger,
    promptHygiene: {
      enabled: typeof ph.enabled === 'boolean' ? ph.enabled : base.promptHygiene.enabled,
      stripConflictThinking:
        typeof ph.stripConflictThinking === 'boolean'
          ? ph.stripConflictThinking
          : base.promptHygiene.stripConflictThinking,
      softenJailbreakLabels:
        typeof ph.softenJailbreakLabels === 'boolean'
          ? ph.softenJailbreakLabels
          : base.promptHygiene.softenJailbreakLabels,
    },
    cotControl: {
      enabled: typeof cot.enabled === 'boolean' ? cot.enabled : base.cotControl.enabled,
      mode: isValidCotMode(cot.mode) ? cot.mode : base.cotControl.mode,
      encourageGuide:
        typeof cot.encourageGuide === 'boolean'
          ? cot.encourageGuide
          : base.cotControl.encourageGuide,
      compact: typeof cot.compact === 'boolean' ? cot.compact : base.cotControl.compact,
    },
    neutralPadding: {
      enabled: typeof pad.enabled === 'boolean' ? pad.enabled : base.neutralPadding.enabled,
      targetChars: clampInt(
        pad.targetChars,
        base.neutralPadding.targetChars,
        MIN_NEUTRAL_PADDING_CHARS,
        MAX_NEUTRAL_PADDING_CHARS,
      ),
      placement: isValidPaddingPlacement(pad.placement)
        ? pad.placement
        : base.neutralPadding.placement,
    },
    inputArmor: {
      enabled: typeof arm.enabled === 'boolean' ? arm.enabled : base.inputArmor.enabled,
      mode: isValidInputArmorMode(arm.mode) ? arm.mode : base.inputArmor.mode,
      maskContext:
        typeof arm.maskContext === 'boolean' ? arm.maskContext : base.inputArmor.maskContext,
      compact: typeof arm.compact === 'boolean' ? arm.compact : base.inputArmor.compact,
    },
    toolTransport: {
      enabled: typeof tt.enabled === 'boolean' ? tt.enabled : base.toolTransport.enabled,
      routingLevel: isValidRoutingLevel(tt.routingLevel)
        ? tt.routingLevel
        : base.toolTransport.routingLevel,
      inputTransport:
        typeof tt.inputTransport === 'boolean'
          ? tt.inputTransport
          : base.toolTransport.inputTransport,
      forceToolCall:
        typeof tt.forceToolCall === 'boolean' ? tt.forceToolCall : base.toolTransport.forceToolCall,
      outerCover:
        typeof tt.outerCover === 'boolean' ? tt.outerCover : base.toolTransport.outerCover,
      compact: typeof tt.compact === 'boolean' ? tt.compact : base.toolTransport.compact,
    },
    stScriptBridge: {
      enabled: typeof st.enabled === 'boolean' ? st.enabled : base.stScriptBridge.enabled,
      scriptId:
        st.scriptId !== undefined
          ? sanitizeNullableScriptId(st.scriptId)
          : base.stScriptBridge.scriptId,
      settingsOverride:
        st.settingsOverride !== undefined
          ? sanitizeSettingsOverride(st.settingsOverride)
          : { ...base.stScriptBridge.settingsOverride },
      timeoutMs: clampInt(
        st.timeoutMs,
        base.stScriptBridge.timeoutMs,
        MIN_ST_SCRIPT_TIMEOUT_MS,
        MAX_ST_SCRIPT_TIMEOUT_MS,
      ),
    },
  };
}

export function normalizeAiPluginPatch(raw: unknown): AiPluginPatch | undefined {
  if (!isRecord(raw)) return undefined;
  const patch: AiPluginPatch = {};

  if (isValidAiPluginProfileId(raw.profile)) {
    patch.profile = raw.profile;
  }
  if (typeof raw.cacheStablePrefix === 'boolean') {
    patch.cacheStablePrefix = raw.cacheStablePrefix;
  }
  if (typeof raw.smartRiskTrigger === 'boolean') {
    patch.smartRiskTrigger = raw.smartRiskTrigger;
  }

  if (isRecord(raw.promptHygiene)) {
    const sub: AiPluginPatch['promptHygiene'] = {};
    if (typeof raw.promptHygiene.enabled === 'boolean') sub.enabled = raw.promptHygiene.enabled;
    if (typeof raw.promptHygiene.stripConflictThinking === 'boolean') {
      sub.stripConflictThinking = raw.promptHygiene.stripConflictThinking;
    }
    if (typeof raw.promptHygiene.softenJailbreakLabels === 'boolean') {
      sub.softenJailbreakLabels = raw.promptHygiene.softenJailbreakLabels;
    }
    if (Object.keys(sub).length > 0) patch.promptHygiene = sub;
  }

  if (isRecord(raw.cotControl)) {
    const sub: AiPluginPatch['cotControl'] = {};
    if (typeof raw.cotControl.enabled === 'boolean') sub.enabled = raw.cotControl.enabled;
    if (isValidCotMode(raw.cotControl.mode)) sub.mode = raw.cotControl.mode;
    if (typeof raw.cotControl.encourageGuide === 'boolean') {
      sub.encourageGuide = raw.cotControl.encourageGuide;
    }
    if (typeof raw.cotControl.compact === 'boolean') {
      sub.compact = raw.cotControl.compact;
    }
    if (Object.keys(sub).length > 0) patch.cotControl = sub;
  }

  if (isRecord(raw.neutralPadding)) {
    const sub: AiPluginPatch['neutralPadding'] = {};
    if (typeof raw.neutralPadding.enabled === 'boolean') sub.enabled = raw.neutralPadding.enabled;
    if (
      typeof raw.neutralPadding.targetChars === 'number' &&
      Number.isFinite(raw.neutralPadding.targetChars)
    ) {
      sub.targetChars = clampInt(
        raw.neutralPadding.targetChars,
        2400,
        MIN_NEUTRAL_PADDING_CHARS,
        MAX_NEUTRAL_PADDING_CHARS,
      );
    }
    if (isValidPaddingPlacement(raw.neutralPadding.placement)) {
      sub.placement = raw.neutralPadding.placement;
    }
    if (Object.keys(sub).length > 0) patch.neutralPadding = sub;
  }

  if (isRecord(raw.inputArmor)) {
    const sub: AiPluginPatch['inputArmor'] = {};
    if (typeof raw.inputArmor.enabled === 'boolean') sub.enabled = raw.inputArmor.enabled;
    if (isValidInputArmorMode(raw.inputArmor.mode)) sub.mode = raw.inputArmor.mode;
    if (typeof raw.inputArmor.maskContext === 'boolean') {
      sub.maskContext = raw.inputArmor.maskContext;
    }
    if (typeof raw.inputArmor.compact === 'boolean') {
      sub.compact = raw.inputArmor.compact;
    }
    if (Object.keys(sub).length > 0) patch.inputArmor = sub;
  }

  if (isRecord(raw.toolTransport)) {
    const sub: AiPluginPatch['toolTransport'] = {};
    if (typeof raw.toolTransport.enabled === 'boolean') sub.enabled = raw.toolTransport.enabled;
    if (isValidRoutingLevel(raw.toolTransport.routingLevel)) {
      sub.routingLevel = raw.toolTransport.routingLevel;
    }
    if (typeof raw.toolTransport.inputTransport === 'boolean') {
      sub.inputTransport = raw.toolTransport.inputTransport;
    }
    if (typeof raw.toolTransport.forceToolCall === 'boolean') {
      sub.forceToolCall = raw.toolTransport.forceToolCall;
    }
    if (typeof raw.toolTransport.outerCover === 'boolean') {
      sub.outerCover = raw.toolTransport.outerCover;
    }
    if (typeof raw.toolTransport.compact === 'boolean') {
      sub.compact = raw.toolTransport.compact;
    }
    if (Object.keys(sub).length > 0) patch.toolTransport = sub;
  }

  if (isRecord(raw.stScriptBridge)) {
    const sub: AiPluginPatch['stScriptBridge'] = {};
    if (typeof raw.stScriptBridge.enabled === 'boolean') sub.enabled = raw.stScriptBridge.enabled;
    if (raw.stScriptBridge.scriptId !== undefined) {
      sub.scriptId = sanitizeNullableScriptId(raw.stScriptBridge.scriptId);
    }
    if (raw.stScriptBridge.settingsOverride !== undefined) {
      sub.settingsOverride = sanitizeSettingsOverride(raw.stScriptBridge.settingsOverride);
    }
    if (
      typeof raw.stScriptBridge.timeoutMs === 'number' &&
      Number.isFinite(raw.stScriptBridge.timeoutMs)
    ) {
      sub.timeoutMs = clampInt(
        raw.stScriptBridge.timeoutMs,
        12_000,
        MIN_ST_SCRIPT_TIMEOUT_MS,
        MAX_ST_SCRIPT_TIMEOUT_MS,
      );
    }
    if (Object.keys(sub).length > 0) patch.stScriptBridge = sub;
  }

  return Object.keys(patch).length > 0 ? patch : undefined;
}

export function applyAiPluginProfile(
  profile: Exclude<AiPluginProfileId, 'custom'>,
  current?: AiPluginSettings,
): AiPluginSettings {
  const next = cloneAiPluginSettings(BUILTIN_PLUGIN_PROFILES[profile]);
  if (current) {
    next.stScriptBridge = {
      enabled: current.stScriptBridge.enabled,
      scriptId: current.stScriptBridge.scriptId,
      settingsOverride: { ...current.stScriptBridge.settingsOverride },
      timeoutMs: current.stScriptBridge.timeoutMs,
    };
  }
  return next;
}

export function mergeAiPluginSettings(
  base: AiPluginSettings,
  patch: AiPluginPatch | undefined,
): AiPluginSettings {
  if (!patch) return cloneAiPluginSettings(base);
  const start =
    patch.profile && patch.profile !== 'custom'
      ? applyAiPluginProfile(patch.profile, base)
      : cloneAiPluginSettings(base);

  const hasSubOverrides = Boolean(
    patch.cacheStablePrefix !== undefined ||
      patch.smartRiskTrigger !== undefined ||
      patch.promptHygiene ||
      patch.cotControl ||
      patch.neutralPadding ||
      patch.inputArmor ||
      patch.toolTransport ||
      patch.stScriptBridge,
  );

  return normalizeAiPluginSettings(
    {
      profile: patch.profile ?? (hasSubOverrides ? 'custom' : start.profile),
      cacheStablePrefix:
        patch.cacheStablePrefix !== undefined ? patch.cacheStablePrefix : start.cacheStablePrefix,
      smartRiskTrigger:
        patch.smartRiskTrigger !== undefined ? patch.smartRiskTrigger : start.smartRiskTrigger,
      promptHygiene: { ...start.promptHygiene, ...(patch.promptHygiene ?? {}) },
      cotControl: { ...start.cotControl, ...(patch.cotControl ?? {}) },
      neutralPadding: { ...start.neutralPadding, ...(patch.neutralPadding ?? {}) },
      inputArmor: { ...start.inputArmor, ...(patch.inputArmor ?? {}) },
      toolTransport: { ...start.toolTransport, ...(patch.toolTransport ?? {}) },
      stScriptBridge: {
        ...start.stScriptBridge,
        ...(patch.stScriptBridge ?? {}),
        settingsOverride:
          patch.stScriptBridge?.settingsOverride !== undefined
            ? { ...patch.stScriptBridge.settingsOverride }
            : { ...start.stScriptBridge.settingsOverride },
      },
    },
    start,
  );
}

export function formatAiPluginProfileLabel(profile: AiPluginProfileId): string {
  if (profile === 'fast') return '⚡ 日常极速 (fast)';
  if (profile === 'slim_m2') return '🪶 省流微甲 (slim_m2 · 推荐)';
  if (profile === 'wenai_m2') return '🛡️ 完整 M2 (wenai_m2)';
  if (profile === 'heavy_armor') return '🏰 重甲稀释 (heavy_armor)';
  return '🧩 自定义组合 (custom)';
}

export function hasActiveNativeTransportPlugin(settings: AiPluginSettings): boolean {
  return Boolean(
    settings.promptHygiene.enabled ||
      settings.cotControl.enabled ||
      settings.neutralPadding.enabled ||
      settings.inputArmor.enabled ||
      settings.toolTransport.enabled,
  );
}

export function summarizeAiPluginSettings(settings: AiPluginSettings): string {
  const active: string[] = [];
  if (settings.smartRiskTrigger) active.push('按需挂甲');
  if (settings.cacheStablePrefix) active.push('缓存锁前缀');
  if (settings.promptHygiene.enabled) active.push('清洗');
  if (settings.cotControl.enabled) {
    active.push(
      `CoT:${settings.cotControl.mode}${settings.cotControl.compact ? '(省流)' : ''}`,
    );
  }
  if (settings.neutralPadding.enabled) {
    active.push(`台账:${settings.neutralPadding.targetChars}字`);
  }
  if (settings.inputArmor.enabled) {
    active.push(`编码:${settings.inputArmor.mode}`);
  }
  if (settings.toolTransport.enabled) {
    const flags = [
      settings.toolTransport.routingLevel,
      settings.toolTransport.inputTransport ? '双工具' : '单工具',
      ...(settings.toolTransport.compact ? ['精简'] : []),
      ...(settings.toolTransport.forceToolCall ? ['强制'] : []),
      ...(settings.toolTransport.outerCover ? ['掩护'] : []),
    ];
    active.push(`工具(${flags.join('/')})`);
  }
  if (settings.stScriptBridge.enabled && settings.stScriptBridge.scriptId) {
    active.push(`ST脚本:${settings.stScriptBridge.scriptId}`);
  }
  return active.length > 0 ? active.join(' · ') : '全关闭（裸直连）';
}
