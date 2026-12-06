import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NAI_NEGATIVE_PROMPT,
  LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT,
} from '../../src/config/defaults.js';
import {
  parseJsonObject,
  parseJsonRecord,
  parseNumberArray,
  parseStringArray,
} from '../../src/db/jsonHelpers.js';
import {
  ensureColumn,
  getUserSchemaVersion,
  LATEST_SCHEMA_VERSION,
  runMigrations,
} from '../../src/db/migrations.js';

describe('src/db/jsonHelpers.ts', () => {
  it('safely parses string and number arrays', () => {
    expect(parseStringArray('["a", 1, "b", null]')).toEqual(['a', 'b']);
    expect(parseStringArray('{"not":"array"}')).toEqual([]);
    expect(parseStringArray('{broken')).toEqual([]);
    expect(parseStringArray(null)).toEqual([]);
    expect(parseStringArray(undefined)).toEqual([]);

    expect(parseNumberArray('[1, 2.5, "x", null, true]')).toEqual([1, 2.5]);
    expect(parseNumberArray('not-json')).toEqual([]);
    expect(parseNumberArray('{}')).toEqual([]);
    expect(parseNumberArray(undefined)).toEqual([]);
  });

  it('safely parses JSON objects and merges records without mutating fallbacks', () => {
    expect(parseJsonObject('{"k":1}')).toEqual({ k: 1 });
    expect(parseJsonObject('[1,2]')).toEqual({});
    expect(parseJsonObject('"str"')).toEqual({});
    expect(parseJsonObject('bad-json')).toEqual({});
    expect(parseJsonObject(null)).toEqual({});

    const fallback = { a: 1, b: 'x' };
    expect(parseJsonRecord('{"b":"y"}', fallback)).toEqual({ a: 1, b: 'y' });
    expect(parseJsonRecord('bad-json', fallback)).toEqual({ a: 1, b: 'x' });
    expect(fallback).toEqual({ a: 1, b: 'x' });
  });
});

describe('src/db/migrations.ts', () => {
  it('ensureColumn adds missing columns idempotently and ignores missing tables', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY);');

    ensureColumn(db, 'sample', 'extra_col', 'INTEGER NOT NULL DEFAULT 7');
    ensureColumn(db, 'sample', 'extra_col', 'INTEGER NOT NULL DEFAULT 7');
    ensureColumn(db, 'nonexistent_table', 'foo', 'TEXT');

    const cols = (db.pragma('table_info(sample)') as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['id', 'extra_col']);
    db.close();
  });

  it('upgrades a user_version=0 legacy DB (columns, shop_items CHECK, guild_configs, RPG awakening) once and fast-paths subsequent runs', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE guild_configs (
        guild_id TEXT PRIMARY KEY,
        modules_json TEXT NOT NULL,
        admin_role_ids_json TEXT NOT NULL,
        leveling_config_json TEXT NOT NULL,
        economy_config_json TEXT NOT NULL,
        welcome_config_json TEXT NOT NULL,
        ticket_config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE member_profiles (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        xp INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );

      CREATE TABLE red_packets (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE world_event_participants (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE world_events (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE number_bomb_games (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE predictions (id INTEGER PRIMARY KEY AUTOINCREMENT);

      CREATE TABLE shop_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('role', 'title')),
        price INTEGER NOT NULL CHECK (price >= 0),
        role_id TEXT,
        title_text TEXT,
        boost_multiplier REAL,
        boost_duration_sec INTEGER,
        stock INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE rpg_characters (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        class_key TEXT NOT NULL,
        class_selected INTEGER NOT NULL DEFAULT 0,
        level INTEGER NOT NULL DEFAULT 1,
        xp INTEGER NOT NULL DEFAULT 0,
        stamina INTEGER NOT NULL DEFAULT 5,
        last_stamina_date TEXT,
        stamina_buys_today INTEGER NOT NULL DEFAULT 0,
        max_chapter_cleared INTEGER NOT NULL DEFAULT 0,
        total_clears INTEGER NOT NULL DEFAULT 0,
        total_boss_kills INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );

      CREATE TABLE rpg_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        slot TEXT NOT NULL,
        rarity TEXT NOT NULL,
        base_hp INTEGER NOT NULL DEFAULT 0,
        base_atk INTEGER NOT NULL DEFAULT 0,
        base_def INTEGER NOT NULL DEFAULT 0,
        base_crit_bp INTEGER NOT NULL DEFAULT 0,
        enhance_level INTEGER NOT NULL DEFAULT 0,
        equipped INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE rpg_raids (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL
      );

      CREATE TABLE image_generations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL
      );

      CREATE TABLE image_user_prefs (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);

    // Seed legacy shop item
    db.prepare(
      `INSERT INTO shop_items (guild_id, name, description, type, price, created_at)
       VALUES ('g1', 'Legacy Title', 'old desc', 'title', 100, 1000)`,
    ).run();

    // Seed legacy guild_configs rows (after adding json cols? No — seed before migration, then seed extra cols via raw update if needed)
    // Wait: guild_configs above lacks ai_config_json / image_config_json before v1 runs.
    // Let's also verify a DB that ALREADY has ai_config_json/image_config_json with legacy values!
    db.exec(`
      ALTER TABLE guild_configs ADD COLUMN ai_config_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE guild_configs ADD COLUMN image_config_json TEXT NOT NULL DEFAULT '{}';
    `);

    db.prepare(
      `INSERT INTO guild_configs (
        guild_id, modules_json, admin_role_ids_json, leveling_config_json,
        economy_config_json, welcome_config_json, ticket_config_json,
        ai_config_json, image_config_json, updated_at
      ) VALUES (?, '{}', '[]', '{}', ?, '{}', '{}', ?, ?, 1000)`,
    ).run(
      'g_legacy',
      JSON.stringify({ dailyBase: 100, workMin: 50, workMax: 200, bankInterestMax: 500 }),
      JSON.stringify({
        modelOverride: null,
        fallbackModel: 'pg/gemini-4-carbon',
        maxTokens: 1024,
        channelOverrides: {
          ch1: { fallbackModel: 'paid/gemini-4-carbon' },
          ch2: { fallbackModel: 'custom/keep-me' },
        },
      }),
      JSON.stringify({ defaultNegativePrompt: LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT }),
    );

    db.prepare(
      `INSERT INTO guild_configs (
        guild_id, modules_json, admin_role_ids_json, leveling_config_json,
        economy_config_json, welcome_config_json, ticket_config_json,
        ai_config_json, image_config_json, updated_at
      ) VALUES (?, '{}', '[]', '{}', ?, '{}', '{}', ?, ?, 1000)`,
    ).run(
      'g_custom',
      JSON.stringify({ dailyBase: 800, workMin: 400, workMax: 1200, bankInterestMax: 2000 }),
      JSON.stringify({ modelOverride: 'custom/a', fallbackModel: 'custom/b', maxTokens: 1024 }),
      JSON.stringify({ defaultNegativePrompt: 'my custom negative prompt' }),
    );

    // Seed legacy RPG character & items
    db.prepare(
      `INSERT INTO rpg_characters (
        guild_id, user_id, class_key, class_selected, level, total_boss_kills, updated_at
      ) VALUES ('g1', 'u1', 'warrior', 1, 10, 5, 1000)`,
    ).run();
    db.prepare(
      `INSERT INTO rpg_characters (
        guild_id, user_id, class_key, class_selected, level, total_boss_kills, updated_at
      ) VALUES ('g1', 'u_unselected', 'mage', 0, 1, 0, 1000)`,
    ).run();
    db.prepare(
      `INSERT INTO rpg_items (guild_id, user_id, name, slot, rarity, created_at)
       VALUES ('g1', 'u1', 'Old Blade', 'weapon', 'legendary', 1000)`,
    ).run();
    db.prepare(
      `INSERT INTO rpg_items (guild_id, user_id, name, slot, rarity, created_at)
       VALUES ('g1', 'u1', 'Old Ring', 'accessory', 'common', 1000)`,
    ).run();

    expect(getUserSchemaVersion(db)).toBe(0);
    const first = runMigrations(db);
    expect(first).toEqual({ fromVersion: 0, toVersion: LATEST_SCHEMA_VERSION });
    expect(getUserSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);

    // 1. Verify columns added
    const memberCols = new Set(
      (db.pragma('table_info(member_profiles)') as Array<{ name: string }>).map((c) => c.name),
    );
    expect(memberCols.has('bank_coins')).toBe(true);
    expect(memberCols.has('pet_pvp_xp_daily')).toBe(true);

    const imgPrefCols = new Set(
      (db.pragma('table_info(image_user_prefs)') as Array<{ name: string }>).map((c) => c.name),
    );
    expect(imgPrefCols.has('style_preset')).toBe(true);
    expect(imgPrefCols.has('batch_count')).toBe(true);

    // 2. Verify shop_items rebuilt with cp_affinity and preserved existing row
    db.prepare(
      `INSERT INTO shop_items (guild_id, name, description, type, price, payload_json, created_at)
       VALUES ('g1', 'Ring', 'cp', 'cp_affinity', 500, '{}', 2000)`,
    ).run();
    const shopCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM shop_items').get() as { cnt: number }
    ).cnt;
    expect(shopCount).toBe(2);

    // 3. Verify legacy guild_configs upgraded & custom guild untouched
    const legacyGuild = db
      .prepare('SELECT economy_config_json, ai_config_json, image_config_json FROM guild_configs WHERE guild_id = ?')
      .get('g_legacy') as {
      economy_config_json: string;
      ai_config_json: string;
      image_config_json: string;
    };
    const legacyEcon = parseJsonObject(legacyGuild.economy_config_json);
    expect(legacyEcon['dailyBase']).toBe(5000);
    expect(legacyEcon['workMax']).toBe(5000);
    expect(legacyEcon['bankInterestMax']).toBe(10000);

    const legacyAi = parseJsonObject(legacyGuild.ai_config_json);
    expect(legacyAi['fallbackModel']).toBeNull();
    expect(legacyAi['maxTokens']).toBe(4096);
    const overrides = legacyAi['channelOverrides'] as Record<string, Record<string, unknown>>;
    expect(overrides['ch1']?.['fallbackModel']).toBeNull();
    expect(overrides['ch2']?.['fallbackModel']).toBe('custom/keep-me');

    const legacyImg = parseJsonObject(legacyGuild.image_config_json);
    expect(legacyImg['defaultNegativePrompt']).toBe(DEFAULT_NAI_NEGATIVE_PROMPT);

    const customGuild = db
      .prepare('SELECT economy_config_json, ai_config_json, image_config_json FROM guild_configs WHERE guild_id = ?')
      .get('g_custom') as {
      economy_config_json: string;
      ai_config_json: string;
      image_config_json: string;
    };
    expect(parseJsonObject(customGuild.economy_config_json)['dailyBase']).toBe(800);
    expect(parseJsonObject(customGuild.ai_config_json)['fallbackModel']).toBe('custom/b');
    expect(parseJsonObject(customGuild.ai_config_json)['maxTokens']).toBe(1024);
    expect(parseJsonObject(customGuild.image_config_json)['defaultNegativePrompt']).toBe(
      'my custom negative prompt',
    );

    // 4. Verify RPG character dust backfill & item affix awakening
    const hero = db
      .prepare('SELECT arcane_dust, dust_backfilled FROM rpg_characters WHERE user_id = ?')
      .get('u1') as { arcane_dust: number; dust_backfilled: number };
    expect(hero).toEqual({ arcane_dust: 80, dust_backfilled: 1 }); // 5*8 + 10*4 = 80

    const unselected = db
      .prepare('SELECT arcane_dust, dust_backfilled FROM rpg_characters WHERE user_id = ?')
      .get('u_unselected') as { arcane_dust: number; dust_backfilled: number };
    expect(unselected).toEqual({ arcane_dust: 0, dust_backfilled: 0 });

    const legItem = db
      .prepare('SELECT affixes_json, legendary_effect, affixes_awakened FROM rpg_items WHERE name = ?')
      .get('Old Blade') as {
      affixes_json: string;
      legendary_effect: string | null;
      affixes_awakened: number;
    };
    expect(legItem.affixes_awakened).toBe(1);
    expect(JSON.parse(legItem.affixes_json)).toHaveLength(3);
    expect(legItem.legendary_effect).toBeTruthy();

    const commonItem = db
      .prepare('SELECT affixes_json, legendary_effect, affixes_awakened FROM rpg_items WHERE name = ?')
      .get('Old Ring') as {
      affixes_json: string;
      legendary_effect: string | null;
      affixes_awakened: number;
    };
    expect(commonItem).toEqual({
      affixes_json: '[]',
      legendary_effect: null,
      affixes_awakened: 1,
    });

    // 5. Subsequent runMigrations call is a no-op (does not overwrite intentional small economy)
    db.prepare('UPDATE guild_configs SET economy_config_json = ? WHERE guild_id = ?').run(
      JSON.stringify({ dailyBase: 200, workMax: 300 }),
      'g_legacy',
    );
    const second = runMigrations(db);
    expect(second).toEqual({
      fromVersion: LATEST_SCHEMA_VERSION,
      toVersion: LATEST_SCHEMA_VERSION,
    });
    const afterSecond = db
      .prepare('SELECT economy_config_json FROM guild_configs WHERE guild_id = ?')
      .get('g_legacy') as { economy_config_json: string };
    expect(parseJsonObject(afterSecond.economy_config_json)['dailyBase']).toBe(200);

    db.close();
  });
});
