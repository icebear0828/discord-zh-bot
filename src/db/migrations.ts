import type Database from 'better-sqlite3';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_ECONOMY_CONFIG,
  DEFAULT_NAI_NEGATIVE_PROMPT,
  LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT,
  type AiChannelOverride,
  type EconomyConfig,
} from '../config/defaults.js';
import { awakenLegacyItemAffixes } from '../config/rpgAffixCatalog.js';
import type { RpgItemRarity } from '../types/domainTypes.js';
import { isRecord } from '../utils/common.js';
import { parseJsonObject, parseJsonRecord } from './jsonHelpers.js';

export const LATEST_SCHEMA_VERSION = 2;

interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: Database.Database) => void;
}

const LEGACY_DEFAULT_LLM_FALLBACK_MODELS: ReadonlySet<string> = new Set([
  'pg/gemini-4-carbon',
  'pg/gemini-4-argon',
  'paid/gemini-4-argon',
  'paid/gemini-4-carbon',
]);
const LEGACY_DEFAULT_MAX_TOKENS = 1024;

const VALID_RPG_RARITIES: ReadonlySet<string> = new Set<RpgItemRarity>([
  'common',
  'uncommon',
  'rare',
  'epic',
  'legendary',
]);

const V1_ENSURE_COLUMNS: ReadonlyArray<readonly [table: string, column: string, definition: string]> = [
  // Core schema.ts (26 columns)
  ['guild_configs', 'admin_user_ids_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['guild_configs', 'games_config_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['guild_configs', 'ai_config_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['guild_configs', 'image_config_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['guild_configs', 'credit_loan_config_json', "TEXT NOT NULL DEFAULT '{}'"],
  ['guild_configs', 'rpg_config_json', "TEXT NOT NULL DEFAULT '{}'"],

  ['member_profiles', 'bank_coins', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'last_bank_interest_date', 'TEXT'],
  ['member_profiles', 'card_nickname', 'TEXT'],
  ['member_profiles', 'card_tag', 'TEXT'],
  ['member_profiles', 'card_bio', 'TEXT'],
  ['member_profiles', 'card_color', 'TEXT'],
  ['member_profiles', 'level_offset', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'stat_value', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'last_stat_boost_date', 'TEXT'],
  ['member_profiles', 'stat_boost_daily_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'last_credit_boost_date', 'TEXT'],
  ['member_profiles', 'credit_boost_daily_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'last_pet_work_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['member_profiles', 'pet_pvp_xp_date', "TEXT NOT NULL DEFAULT ''"],
  ['member_profiles', 'pet_pvp_xp_daily', 'INTEGER NOT NULL DEFAULT 0'],

  ['red_packets', 'system_funded', 'INTEGER NOT NULL DEFAULT 0'],
  ['world_event_participants', 'next_attack_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['world_events', 'rewards_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['number_bomb_games', 'payouts_json', "TEXT NOT NULL DEFAULT '[]'"],

  // RPG rpg/schema.ts (23 columns)
  ['rpg_characters', 'last_idle_claim_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'injured_until', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'breakthrough_pity', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'total_breakthroughs', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'promo_pills', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'guard_elixirs', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'pill_buys_today', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'elixir_buys_today', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'trial_pills_staged', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'trial_use_guard', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'arcane_dust', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'dust_backfilled', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'abyss_cleared_tier', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'arena_rating', 'INTEGER NOT NULL DEFAULT 1000'],
  ['rpg_characters', 'arena_fights_today', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_characters', 'arena_reward_date', 'TEXT'],
  ['rpg_characters', 'coop_tickets_today', 'INTEGER NOT NULL DEFAULT 0'],

  ['rpg_items', 'affixes_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['rpg_items', 'legendary_effect', 'TEXT'],
  ['rpg_items', 'locked', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_items', 'affixes_awakened', 'INTEGER NOT NULL DEFAULT 0'],

  ['rpg_raids', 'boss_max_hp', 'INTEGER NOT NULL DEFAULT 0'],
  ['rpg_raids', 'boss_remaining_hp', 'INTEGER NOT NULL DEFAULT 0'],

  // Image imageRepo.ts (7 columns)
  ['image_generations', 'char_captions_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['image_generations', 'use_coords', 'INTEGER NOT NULL DEFAULT 0'],
  ['image_generations', 'strength', 'REAL'],
  ['image_generations', 'noise', 'REAL'],

  ['image_user_prefs', 'batch_count', 'INTEGER'],
  ['image_user_prefs', 'model', 'TEXT'],
  ['image_user_prefs', 'style_preset', 'TEXT'],
];

export function ensureColumn(
  db: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const cols = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  if (cols.length === 0) {
    return;
  }
  if (!cols.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export function getUserSchemaVersion(db: Database.Database): number {
  const raw = db.pragma('user_version', { simple: true });
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : 0;
}

function tableExists(db: Database.Database, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { found?: number } | undefined;
  return row?.found === 1;
}

function rebuildShopItemsTableIfNeeded(db: Database.Database): void {
  const shopTableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'shop_items'")
    .get() as { sql?: string } | undefined;
  if (!shopTableRow?.sql) {
    return;
  }

  const shopCols = db.pragma('table_info(shop_items)') as Array<{ name: string }>;
  const shopColNames = new Set(shopCols.map((col) => col.name));
  if (shopColNames.has('payload_json') && shopTableRow.sql.includes('cp_affinity')) {
    return;
  }

  const payloadSelect = shopColNames.has('payload_json') ? "COALESCE(payload_json, '{}')" : "'{}'";
  db.exec(`
    CREATE TABLE shop_items_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('role', 'title', 'xp_boost', 'stat_boost', 'custom_title', 'pet_xp', 'mystery_box', 'credit_boost', 'rpg_supply', 'cp_affinity')),
      price INTEGER NOT NULL CHECK (price >= 0),
      role_id TEXT,
      title_text TEXT,
      boost_multiplier REAL,
      boost_duration_sec INTEGER,
      stock INTEGER,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    INSERT INTO shop_items_new (
      id, guild_id, name, description, type, price,
      role_id, title_text, boost_multiplier, boost_duration_sec, stock, payload_json, created_at
    )
    SELECT
      id, guild_id, name, description, type, price,
      role_id, title_text, boost_multiplier, boost_duration_sec, stock, ${payloadSelect}, created_at
    FROM shop_items;
    DROP TABLE shop_items;
    ALTER TABLE shop_items_new RENAME TO shop_items;
    CREATE INDEX IF NOT EXISTS idx_shop_items_guild ON shop_items (guild_id, id);
  `);
}

function normalizeLegacyFallbackModel(
  raw: unknown,
  modelOverride?: string | null,
): { value: string | null | undefined; migrated: boolean } {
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

function migrateLegacyChannelOverrides(raw: unknown): {
  overrides: Record<string, AiChannelOverride>;
  migrated: boolean;
} {
  if (!isRecord(raw)) {
    return { overrides: {}, migrated: false };
  }
  const result: Record<string, AiChannelOverride> = {};
  let migrated = false;

  for (const [channelId, val] of Object.entries(raw)) {
    if (!channelId.trim() || !isRecord(val)) {
      continue;
    }
    const presetId =
      typeof val['presetId'] === 'string' && val['presetId'].trim()
        ? val['presetId'].trim()
        : undefined;
    const cardId =
      typeof val['cardId'] === 'string' && val['cardId'].trim()
        ? val['cardId'].trim()
        : undefined;
    const modelOverride =
      typeof val['modelOverride'] === 'string' && val['modelOverride'].trim()
        ? val['modelOverride'].trim()
        : val['modelOverride'] === null
          ? null
          : undefined;
    const rawFallback = val['fallbackModel'];
    const parsedFallback = normalizeLegacyFallbackModel(rawFallback, modelOverride);
    if (parsedFallback.migrated) {
      migrated = true;
    }
    const fallbackModel =
      typeof rawFallback === 'string' && !rawFallback.trim() ? null : parsedFallback.value;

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

function upgradeLegacyGuildConfigs(db: Database.Database): void {
  if (!tableExists(db, 'guild_configs')) {
    return;
  }

  const rows = db
    .prepare(
      'SELECT guild_id, economy_config_json, ai_config_json, image_config_json FROM guild_configs',
    )
    .all() as Array<{
    guild_id: string;
    economy_config_json: string;
    ai_config_json: string;
    image_config_json: string;
  }>;

  const updateEconomyStmt = db.prepare(
    'UPDATE guild_configs SET economy_config_json = ?, updated_at = ? WHERE guild_id = ?',
  );
  const updateAiStmt = db.prepare(
    'UPDATE guild_configs SET ai_config_json = ?, updated_at = ? WHERE guild_id = ?',
  );
  const updateImageStmt = db.prepare(
    'UPDATE guild_configs SET image_config_json = ?, updated_at = ? WHERE guild_id = ?',
  );
  const nowMs = Date.now();

  for (const row of rows) {
    // 1. Legacy small economy inflation bump
    const economy = parseJsonRecord<EconomyConfig>(row.economy_config_json, {
      ...DEFAULT_ECONOMY_CONFIG,
    });
    if (economy.dailyBase <= 500 && economy.workMax <= 500) {
      const upgradedEconomy: EconomyConfig = {
        ...economy,
        dailyBase: 5000,
        dailyStreakBonus: 1000,
        dailyMaxStreakBonus: 10000,
        workMin: 2000,
        workMax: 5000,
        bankInterestMax: Math.max(economy.bankInterestMax, 10000),
      };
      updateEconomyStmt.run(JSON.stringify(upgradedEconomy), nowMs, row.guild_id);
    }

    // 2. Legacy AI fallbackModel / maxTokens / channelOverrides cleanup
    const rawAiObj = parseJsonObject(row.ai_config_json);
    const rawModelOverride =
      typeof rawAiObj['modelOverride'] === 'string' && rawAiObj['modelOverride'].trim()
        ? rawAiObj['modelOverride'].trim()
        : null;
    const parsedFallback = normalizeLegacyFallbackModel(rawAiObj['fallbackModel'], rawModelOverride);
    const fallbackModel =
      parsedFallback.value !== undefined
        ? parsedFallback.value
        : DEFAULT_AI_CONFIG.fallbackModel;
    const maxTokensMigrated =
      parsedFallback.migrated && rawAiObj['maxTokens'] === LEGACY_DEFAULT_MAX_TOKENS;
    const migratedOverrides = migrateLegacyChannelOverrides(rawAiObj['channelOverrides']);

    if (parsedFallback.migrated || maxTokensMigrated || migratedOverrides.migrated) {
      const migratedRawAi: Record<string, unknown> = {
        ...rawAiObj,
        ...(parsedFallback.migrated ? { fallbackModel } : {}),
        ...(maxTokensMigrated ? { maxTokens: DEFAULT_AI_CONFIG.maxTokens } : {}),
        ...(migratedOverrides.migrated ? { channelOverrides: migratedOverrides.overrides } : {}),
      };
      updateAiStmt.run(JSON.stringify(migratedRawAi), nowMs, row.guild_id);
    }

    // 3. Legacy NAI negative prompt upgrade
    const rawImageObj = parseJsonObject(row.image_config_json);
    if (
      typeof rawImageObj['defaultNegativePrompt'] === 'string' &&
      rawImageObj['defaultNegativePrompt'].trim() === LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT
    ) {
      const migratedImageObj: Record<string, unknown> = {
        ...rawImageObj,
        defaultNegativePrompt: DEFAULT_NAI_NEGATIVE_PROMPT,
      };
      updateImageStmt.run(JSON.stringify(migratedImageObj), nowMs, row.guild_id);
    }
  }
}

function awakenLegacyRpgData(db: Database.Database): void {
  if (tableExists(db, 'rpg_characters')) {
    const chars = db
      .prepare(
        `SELECT guild_id, user_id, level, total_boss_kills
         FROM rpg_characters
         WHERE class_selected = 1 AND dust_backfilled = 0
         ORDER BY guild_id ASC, user_id ASC`,
      )
      .all() as Array<{
      guild_id: string;
      user_id: string;
      level: number;
      total_boss_kills: number;
    }>;

    const backfillStmt = db.prepare(
      `UPDATE rpg_characters
       SET arcane_dust = arcane_dust + ?, dust_backfilled = 1
       WHERE guild_id = ? AND user_id = ? AND dust_backfilled = 0`,
    );

    for (const ch of chars) {
      const dustToAdd = Math.max(25, ch.total_boss_kills * 8 + ch.level * 4);
      backfillStmt.run(dustToAdd, ch.guild_id, ch.user_id);
    }
  }

  if (tableExists(db, 'rpg_items')) {
    const items = db
      .prepare('SELECT id, rarity FROM rpg_items WHERE affixes_awakened = 0 ORDER BY id ASC')
      .all() as Array<{ id: number; rarity: string }>;

    const updateItemStmt = db.prepare(
      'UPDATE rpg_items SET affixes_json = ?, legendary_effect = ?, affixes_awakened = 1 WHERE id = ?',
    );

    for (const item of items) {
      const rarity: RpgItemRarity = VALID_RPG_RARITIES.has(item.rarity)
        ? (item.rarity as RpgItemRarity)
        : 'common';
      const awakened = awakenLegacyItemAffixes({ id: item.id, rarity });
      updateItemStmt.run(JSON.stringify(awakened.affixes), awakened.legendaryEffect, item.id);
    }
  }
}

const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: 'baseline_columns_and_data_upgrades',
    up(db) {
      for (const [table, column, definition] of V1_ENSURE_COLUMNS) {
        ensureColumn(db, table, column, definition);
      }

      if (tableExists(db, 'rpg_characters')) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_rpg_characters_realm_lb
            ON rpg_characters (guild_id, level DESC, xp DESC, total_breakthroughs DESC, total_boss_kills DESC);

          CREATE INDEX IF NOT EXISTS idx_rpg_characters_arena_lb
            ON rpg_characters (guild_id, class_selected, arena_rating DESC, level DESC, total_boss_kills DESC);
        `);
      }

      rebuildShopItemsTableIfNeeded(db);
      upgradeLegacyGuildConfigs(db);
      awakenLegacyRpgData(db);
    },
  },
  {
    version: 2,
    name: 'unified_roulette_bullets_and_1v1_invite',
    up(db) {
      ensureColumn(db, 'roulette_games', 'bullet_count', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'roulette_games', 'bullet_positions_json', "TEXT NOT NULL DEFAULT '[]'");
      ensureColumn(db, 'roulette_games', 'invited_opponent_id', 'TEXT');
    },
  },
];

export function runMigrations(db: Database.Database): { fromVersion: number; toVersion: number } {
  const fromVersion = getUserSchemaVersion(db);
  if (fromVersion >= LATEST_SCHEMA_VERSION) {
    return { fromVersion, toVersion: fromVersion };
  }

  let currentVersion = fromVersion;
  const pending = SCHEMA_MIGRATIONS.filter((migration) => migration.version > fromVersion).sort(
    (a, b) => a.version - b.version,
  );

  for (const migration of pending) {
    db.transaction(() => {
      migration.up(db);
      db.pragma(`user_version = ${migration.version}`);
    })();
    currentVersion = migration.version;
  }

  return { fromVersion, toVersion: currentVersion };
}
