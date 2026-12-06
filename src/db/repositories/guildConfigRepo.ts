import type Database from 'better-sqlite3';
import { sanitizeStoredUserProfiles } from '../../config/aiProfilesConfig.js';
import {
  cloneDefaultAiRegexRules,
  sanitizeStoredRegexRules,
} from '../../config/aiRegexConfig.js';
import { sanitizeStoredAiSelfieConfig } from '../../types/domainTypes.js';
import {
  createDefaultGuildConfig,
  DEFAULT_AI_CONFIG,
  DEFAULT_CREDIT_LOAN_CONFIG,
  DEFAULT_ECONOMY_CONFIG,
  DEFAULT_GAMES_CONFIG,
  DEFAULT_IMAGE_GEN_CONFIG,
  DEFAULT_LEVELING_CONFIG,
  DEFAULT_MODULES,
  DEFAULT_RPG_CONFIG,
  DEFAULT_TICKET_CONFIG,
  DEFAULT_WELCOME_CONFIG,
  LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT,
  MAX_IMAGE_STEPS,
  VALID_IMAGE_ASPECT_RATIOS,
  type AiChannelOverride,
  type AiConfig,
  type CreditLoanConfig,
  type EconomyConfig,
  type GamesConfig,
  type GuildConfig,
  type ImageAspectRatio,
  type ImageGenConfig,
  type LevelingConfig,
  type ModuleToggles,
  type RpgConfig,
  type TicketConfig,
  type WelcomeConfig,
} from '../../config/defaults.js';

interface GuildConfigRow {
  guild_id: string;
  modules_json: string;
  admin_role_ids_json: string;
  admin_user_ids_json?: string;
  leveling_config_json: string;
  economy_config_json: string;
  welcome_config_json: string;
  ticket_config_json: string;
  games_config_json?: string;
  ai_config_json?: string;
  image_config_json?: string;
  credit_loan_config_json?: string;
  rpg_config_json?: string;
  updated_at: number;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, unknown>;
}

function parseStringArray(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is string => typeof item === 'string');
}

function parseRecord<T extends object>(raw: string, defaults: T): T {
  const obj = parseJsonObject(raw);
  return { ...defaults, ...obj } as T;
}

const LEGACY_DEFAULT_LLM_FALLBACK_MODELS = new Set([
  'pg/gemini-4-carbon',
  'pg/gemini-4-argon',
  'paid/gemini-4-argon',
  'paid/gemini-4-carbon',
]);
const LEGACY_DEFAULT_MAX_TOKENS = 1024;

function normalizeFallbackModelValue(
  raw: unknown,
  modelOverride?: string | null,
): {
  value: string | null | undefined;
  migrated: boolean;
} {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^(none|off|false|-)$/i.test(trimmed)) {
      return { value: null, migrated: false };
    }
    const normalizedOverride = typeof modelOverride === 'string' ? modelOverride.trim() : '';
    if (
      LEGACY_DEFAULT_LLM_FALLBACK_MODELS.has(trimmed) &&
      (!normalizedOverride ||
        normalizedOverride === trimmed ||
        normalizedOverride === 'paid/gemini-4-argon')
    ) {
      return { value: DEFAULT_AI_CONFIG.fallbackModel, migrated: true };
    }
    return { value: trimmed || undefined, migrated: false };
  }
  if (raw === null) {
    return { value: null, migrated: false };
  }
  return { value: undefined, migrated: false };
}

function sanitizeChannelOverrides(raw: unknown): {
  overrides: Record<string, AiChannelOverride>;
  migrated: boolean;
} {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { overrides: {}, migrated: false };
  }
  const result: Record<string, AiChannelOverride> = {};
  let migrated = false;
  for (const [channelId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!channelId.trim() || typeof val !== 'object' || val === null || Array.isArray(val)) {
      continue;
    }
    const item = val as Record<string, unknown>;
    const presetId =
      typeof item['presetId'] === 'string' && item['presetId'].trim()
        ? item['presetId'].trim()
        : undefined;
    const cardId =
      typeof item['cardId'] === 'string' && item['cardId'].trim()
        ? item['cardId'].trim()
        : undefined;
    const modelOverride =
      typeof item['modelOverride'] === 'string' && item['modelOverride'].trim()
        ? item['modelOverride'].trim()
        : item['modelOverride'] === null
          ? null
          : undefined;
    const rawFallback = item['fallbackModel'];
    const parsedFallback = normalizeFallbackModelValue(rawFallback, modelOverride);
    if (parsedFallback.migrated) {
      migrated = true;
    }
    const fallbackModel =
      typeof rawFallback === 'string' && !rawFallback.trim()
        ? null
        : parsedFallback.value;

    if (
      presetId ||
      cardId ||
      modelOverride !== undefined ||
      fallbackModel !== undefined
    ) {
      result[channelId] = {
        ...(presetId ? { presetId } : {}),
        ...(cardId ? { cardId } : {}),
        ...(modelOverride !== undefined ? { modelOverride } : {}),
        ...(fallbackModel !== undefined ? { fallbackModel } : {}),
      };
    }
  }
  return { overrides: result, migrated };
}

function sanitizeBoundedNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  round = false,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(min, Math.min(max, raw));
  return round ? Math.round(clamped) : clamped;
}

function sanitizeNullableString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function sanitizeImageGenConfig(raw: string | undefined): ImageGenConfig {
  const obj = parseJsonObject(raw ?? '{}');
  const rawRatio = obj['defaultAspectRatio'];
  const defaultAspectRatio: ImageAspectRatio =
    typeof rawRatio === 'string' &&
    (VALID_IMAGE_ASPECT_RATIOS as readonly string[]).includes(rawRatio)
      ? (rawRatio as ImageAspectRatio)
      : DEFAULT_IMAGE_GEN_CONFIG.defaultAspectRatio;

  return {
    modelOverride: sanitizeNullableString(obj['modelOverride']),
    defaultAspectRatio,
    defaultSteps: sanitizeBoundedNumber(
      obj['defaultSteps'],
      DEFAULT_IMAGE_GEN_CONFIG.defaultSteps,
      1,
      MAX_IMAGE_STEPS,
      true,
    ),
    defaultScale: sanitizeBoundedNumber(
      obj['defaultScale'],
      DEFAULT_IMAGE_GEN_CONFIG.defaultScale,
      1.0,
      10.0,
    ),
    defaultCfgRescale: Number(
      sanitizeBoundedNumber(
        obj['defaultCfgRescale'],
        DEFAULT_IMAGE_GEN_CONFIG.defaultCfgRescale,
        0,
        1.0,
      ).toFixed(2),
    ),
    defaultPositivePrompt:
      typeof obj['defaultPositivePrompt'] === 'string'
        ? obj['defaultPositivePrompt'].trim().slice(0, 800)
        : DEFAULT_IMAGE_GEN_CONFIG.defaultPositivePrompt,
    defaultNegativePrompt:
      typeof obj['defaultNegativePrompt'] === 'string'
        ? obj['defaultNegativePrompt'].trim() === LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT
          ? DEFAULT_IMAGE_GEN_CONFIG.defaultNegativePrompt
          : obj['defaultNegativePrompt'].trim().slice(0, 2500)
        : DEFAULT_IMAGE_GEN_CONFIG.defaultNegativePrompt,
    cooldownSec: sanitizeBoundedNumber(
      obj['cooldownSec'],
      DEFAULT_IMAGE_GEN_CONFIG.cooldownSec,
      0,
      600,
      true,
    ),
    maxConcurrency: sanitizeBoundedNumber(
      obj['maxConcurrency'],
      DEFAULT_IMAGE_GEN_CONFIG.maxConcurrency,
      1,
      5,
      true,
    ),
    maxPendingQueue: sanitizeBoundedNumber(
      obj['maxPendingQueue'],
      DEFAULT_IMAGE_GEN_CONFIG.maxPendingQueue,
      1,
      20,
      true,
    ),
    forceSpoiler:
      typeof obj['forceSpoiler'] === 'boolean'
        ? obj['forceSpoiler']
        : DEFAULT_IMAGE_GEN_CONFIG.forceSpoiler,
    allowedChannelIds: Array.isArray(obj['allowedChannelIds'])
      ? obj['allowedChannelIds'].filter((id): id is string => typeof id === 'string')
      : [],
    ignoredChannelIds: Array.isArray(obj['ignoredChannelIds'])
      ? obj['ignoredChannelIds'].filter((id): id is string => typeof id === 'string')
      : [],
  };
}

export class GuildConfigRepo {
  constructor(private readonly db: Database.Database) {}

  getOrCreate(guildId: string): GuildConfig {
    const row = this.db
      .prepare('SELECT * FROM guild_configs WHERE guild_id = ?')
      .get(guildId) as GuildConfigRow | undefined;

    if (row) {
      const levelingRaw = parseRecord<LevelingConfig>(row.leveling_config_json, {
        ...DEFAULT_LEVELING_CONFIG,
        allowedChannelIds: [],
        ignoredChannelIds: [],
        channelMultipliers: {},
      });
      let economy = parseRecord<EconomyConfig>(row.economy_config_json, {
        ...DEFAULT_ECONOMY_CONFIG,
      });
      if (economy.dailyBase <= 500 && economy.workMax <= 500) {
        economy = {
          ...economy,
          dailyBase: 5000,
          dailyStreakBonus: 1000,
          dailyMaxStreakBonus: 10000,
          workMin: 2000,
          workMax: 5000,
          bankInterestMax: Math.max(economy.bankInterestMax, 10000),
        };
        this.db
          .prepare(
            'UPDATE guild_configs SET economy_config_json = ?, updated_at = ? WHERE guild_id = ?',
          )
          .run(JSON.stringify(economy), Date.now(), row.guild_id);
      }
      return {
        guildId: row.guild_id,
        modules: parseRecord<ModuleToggles>(row.modules_json, { ...DEFAULT_MODULES }),
        adminRoleIds: parseStringArray(row.admin_role_ids_json),
        adminUserIds: parseStringArray(row.admin_user_ids_json ?? '[]'),
        leveling: {
          ...levelingRaw,
          allowedChannelIds: Array.isArray(levelingRaw.allowedChannelIds)
            ? levelingRaw.allowedChannelIds
            : [],
          ignoredChannelIds: Array.isArray(levelingRaw.ignoredChannelIds)
            ? levelingRaw.ignoredChannelIds
            : [],
          channelMultipliers:
            typeof levelingRaw.channelMultipliers === 'object' &&
            levelingRaw.channelMultipliers !== null
              ? levelingRaw.channelMultipliers
              : {},
        },
        economy,
        welcome: parseRecord<WelcomeConfig>(row.welcome_config_json, {
          ...DEFAULT_WELCOME_CONFIG,
          autoRoleIds: [],
        }),
        ticket: parseRecord<TicketConfig>(row.ticket_config_json, {
          ...DEFAULT_TICKET_CONFIG,
          staffRoleIds: [],
        }),
        games: parseRecord<GamesConfig>(row.games_config_json ?? '{}', {
          ...DEFAULT_GAMES_CONFIG,
        }),
        ai: (() => {
          const rawAiObj = parseJsonObject(row.ai_config_json ?? '{}');
          const aiRaw = parseRecord<AiConfig>(row.ai_config_json ?? '{}', {
            ...DEFAULT_AI_CONFIG,
            regexRules: cloneDefaultAiRegexRules(),
            userProfiles: [],
            freeChatChannelIds: [],
            allowedChannelIds: [],
            ignoredChannelIds: [],
          });
          const parsedRules = sanitizeStoredRegexRules(rawAiObj['regexRules']);
          const parsedProfiles = sanitizeStoredUserProfiles(rawAiObj['userProfiles']);
          const rawInputPrice = rawAiObj['inputPricePer1MUsd'];
          const rawOutputPrice = rawAiObj['outputPricePer1MUsd'];
          const rawActivePresetId = rawAiObj['activePresetId'];
          const rawActiveCardId = rawAiObj['activeCardId'];
          const rawModelOverride = sanitizeNullableString(rawAiObj['modelOverride']);
          const rawFallbackModel = rawAiObj['fallbackModel'];
          const parsedFallback = normalizeFallbackModelValue(rawFallbackModel, rawModelOverride);
          const fallbackModel =
            parsedFallback.value !== undefined
              ? parsedFallback.value
              : DEFAULT_AI_CONFIG.fallbackModel;
          const maxTokensMigrated =
            parsedFallback.migrated && rawAiObj['maxTokens'] === LEGACY_DEFAULT_MAX_TOKENS;
          const maxTokens = maxTokensMigrated ? DEFAULT_AI_CONFIG.maxTokens : aiRaw.maxTokens;
          const sanitizedChannelOverrides = sanitizeChannelOverrides(rawAiObj['channelOverrides']);
          if (parsedFallback.migrated || maxTokensMigrated || sanitizedChannelOverrides.migrated) {
            const migratedRawAi: Record<string, unknown> = {
              ...rawAiObj,
              ...(parsedFallback.migrated ? { fallbackModel } : {}),
              ...(maxTokensMigrated ? { maxTokens } : {}),
              ...(sanitizedChannelOverrides.migrated
                ? { channelOverrides: sanitizedChannelOverrides.overrides }
                : {}),
            };
            this.db
              .prepare(
                'UPDATE guild_configs SET ai_config_json = ?, updated_at = ? WHERE guild_id = ?',
              )
              .run(JSON.stringify(migratedRawAi), Date.now(), row.guild_id);
          }
          return {
            ...aiRaw,
            maxTokens,
            activePresetId:
              typeof rawActivePresetId === 'string' && rawActivePresetId.trim()
                ? rawActivePresetId.trim()
                : null,
            activeCardId:
              typeof rawActiveCardId === 'string' && rawActiveCardId.trim()
                ? rawActiveCardId.trim()
                : null,
            fallbackModel,
            channelOverrides: sanitizedChannelOverrides.overrides,
            inputPricePer1MUsd:
              typeof rawInputPrice === 'number' && Number.isFinite(rawInputPrice) && rawInputPrice >= 0
                ? rawInputPrice
                : 0,
            outputPricePer1MUsd:
              typeof rawOutputPrice === 'number' && Number.isFinite(rawOutputPrice) && rawOutputPrice >= 0
                ? rawOutputPrice
                : 0,
            antiClichePromptEnabled:
              typeof rawAiObj['antiClichePromptEnabled'] === 'boolean'
                ? rawAiObj['antiClichePromptEnabled']
                : true,
            inputSanitizerEnabled:
              typeof rawAiObj['inputSanitizerEnabled'] === 'boolean'
                ? rawAiObj['inputSanitizerEnabled']
                : true,
            regexRules: parsedRules !== undefined ? parsedRules : cloneDefaultAiRegexRules(),
            userProfiles: parsedProfiles,
            selfie: sanitizeStoredAiSelfieConfig(rawAiObj['selfie']),
            freeChatChannelIds: Array.isArray(aiRaw.freeChatChannelIds)
              ? aiRaw.freeChatChannelIds.filter((id): id is string => typeof id === 'string')
              : [],
            allowedChannelIds: Array.isArray(aiRaw.allowedChannelIds)
              ? aiRaw.allowedChannelIds.filter((id): id is string => typeof id === 'string')
              : [],
            ignoredChannelIds: Array.isArray(aiRaw.ignoredChannelIds)
              ? aiRaw.ignoredChannelIds.filter((id): id is string => typeof id === 'string')
              : [],
          };
        })(),
        imageGen: sanitizeImageGenConfig(row.image_config_json),
        creditLoan: parseRecord<CreditLoanConfig>(row.credit_loan_config_json ?? '{}', {
          ...DEFAULT_CREDIT_LOAN_CONFIG,
        }),
        rpg: parseRecord<RpgConfig>(row.rpg_config_json ?? '{}', {
          ...DEFAULT_RPG_CONFIG,
        }),
        updatedAt: row.updated_at,
      };
    }

    const created = createDefaultGuildConfig(guildId);
    this.db
      .prepare(
        `INSERT INTO guild_configs (
          guild_id, modules_json, admin_role_ids_json, admin_user_ids_json,
          leveling_config_json, economy_config_json,
          welcome_config_json, ticket_config_json, games_config_json, ai_config_json,
          image_config_json, credit_loan_config_json, rpg_config_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.guildId,
        JSON.stringify(created.modules),
        JSON.stringify(created.adminRoleIds),
        JSON.stringify(created.adminUserIds),
        JSON.stringify(created.leveling),
        JSON.stringify(created.economy),
        JSON.stringify(created.welcome),
        JSON.stringify(created.ticket),
        JSON.stringify(created.games),
        JSON.stringify(created.ai),
        JSON.stringify(created.imageGen),
        JSON.stringify(created.creditLoan),
        JSON.stringify(created.rpg),
        created.updatedAt,
      );
    return created;
  }

  updateModules(guildId: string, modules: ModuleToggles): void {
    this.getOrCreate(guildId);
    this.db
      .prepare('UPDATE guild_configs SET modules_json = ?, updated_at = ? WHERE guild_id = ?')
      .run(JSON.stringify(modules), Date.now(), guildId);
  }

  updateAdminRoles(guildId: string, adminRoleIds: string[]): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET admin_role_ids_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(adminRoleIds), Date.now(), guildId);
  }

  updateAdminUsers(guildId: string, adminUserIds: string[]): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET admin_user_ids_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(adminUserIds), Date.now(), guildId);
  }

  updateLeveling(guildId: string, leveling: LevelingConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET leveling_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(leveling), Date.now(), guildId);
  }

  updateEconomy(guildId: string, economy: EconomyConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET economy_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(economy), Date.now(), guildId);
  }

  updateWelcome(guildId: string, welcome: WelcomeConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET welcome_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(welcome), Date.now(), guildId);
  }

  updateTicket(guildId: string, ticket: TicketConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET ticket_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(ticket), Date.now(), guildId);
  }

  updateGames(guildId: string, games: GamesConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET games_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(games), Date.now(), guildId);
  }

  updateAi(guildId: string, ai: AiConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET ai_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(ai), Date.now(), guildId);
  }

  updateImageGen(guildId: string, imageGen: ImageGenConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET image_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(imageGen), Date.now(), guildId);
  }

  updateCreditLoan(guildId: string, creditLoan: CreditLoanConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET credit_loan_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(creditLoan), Date.now(), guildId);
  }

  updateRpg(guildId: string, rpg: RpgConfig): void {
    this.getOrCreate(guildId);
    this.db
      .prepare(
        'UPDATE guild_configs SET rpg_config_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(rpg), Date.now(), guildId);
  }

  incrementTicketCounter(guildId: string): number {
    const cfg = this.getOrCreate(guildId);
    const nextCounter = cfg.ticket.counter + 1;
    this.updateTicket(guildId, { ...cfg.ticket, counter: nextCounter });
    return nextCounter;
  }
}
