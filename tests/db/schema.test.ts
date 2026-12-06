import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_NAI_NEGATIVE_PROMPT,
  DEFAULT_NAI_POSITIVE_PROMPT,
  LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT,
} from '../../src/config/defaults.js';
import { createDatabase } from '../../src/db/database.js';
import { LATEST_SCHEMA_VERSION, runMigrations } from '../../src/db/migrations.js';
import { initSchema } from '../../src/db/schema.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { GiveawayRepo } from '../../src/db/repositories/giveawayRepo.js';
import { ImageRepo } from '../../src/db/repositories/imageRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { initRpgSchema, RpgRepo } from '../../src/db/repositories/rpgRepo.js';

describe('database schema', () => {
  it('initializes schema idempotently, enables foreign keys, and configures WAL for file DBs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhbot-db-'));
    const dbFile = join(dir, 'nested', 'bot.db');
    try {
      const db = createDatabase(dbFile);
      initSchema(db);

      const journalMode = db.pragma('journal_mode', { simple: true });
      const fk = db.pragma('foreign_keys', { simple: true });
      const userVersion = db.pragma('user_version', { simple: true });
      expect(String(journalMode).toLowerCase()).toBe('wal');
      expect(fk).toBe(1);
      expect(userVersion).toBe(LATEST_SCHEMA_VERSION);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>;
      const names = tables.map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'guild_configs',
          'member_profiles',
          'level_role_rewards',
          'shop_items',
          'user_inventory',
          'fun_fortunes',
          'fun_interactions',
          'giveaways',
          'giveaway_entries',
          'invite_records',
          'red_packets',
          'red_packet_claims',
          'user_props',
          'user_effects',
          'bounties',
          'roulette_games',
          'number_bomb_games',
          'world_events',
          'world_event_participants',
          'relationships',
          'relationship_proposals',
          'user_pets',
          'pet_battles',
          'ai_memories',
          'ai_channel_resets',
          'image_generations',
          'image_user_prefs',
          'interaction_logs',
          'blackjack_games',
          'duel_challenges',
          'credit_accounts',
          'credit_logs',
          'credit_reviews',
          'loans',
          'hustle_stats',
          'gambling_stats',
          'rpg_characters',
          'rpg_items',
          'rpg_trials',
          'rpg_duels',
          'rpg_raids',
        ]),
      );
      expect(names).not.toContain('rpg_runs');
      expect(names).not.toContain('tickets');
      expect(names).not.toContain('role_panels');
      expect(names).not.toContain('role_panel_options');
      expect(names).not.toContain('predictions');
      expect(names).not.toContain('prediction_bets');
      expect(names).not.toContain('rps_duels');
      expect(names).not.toContain('duel_roulettes');
      expect(names).not.toContain('nickname_locks');

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates default guild config, strips retired module keys from legacy JSON, and cascades deletes on giveaways', () => {
    const db = createDatabase(':memory:');
    const configRepo = new GuildConfigRepo(db);
    const giveawayRepo = new GiveawayRepo(db);

    const cfg = configRepo.getOrCreate('g1');
    expect(cfg.modules.leveling).toBe(true);
    expect(cfg.economy.currencyName).toBe('星币');
    expect(cfg.leveling.heatMaxMultiplier).toBe(2.0);

    configRepo.updateModules('g1', { ...cfg.modules, giveaways: false });
    expect(configRepo.getOrCreate('g1').modules.giveaways).toBe(false);

    // Production DB compatibility: legacy modules_json containing removed tickets/rolePanels keys loads cleanly
    db.prepare('UPDATE guild_configs SET modules_json = ? WHERE guild_id = ?').run(
      JSON.stringify({ leveling: true, economy: false, tickets: true, rolePanels: true }),
      'g1',
    );
    const sanitized = configRepo.getOrCreate('g1');
    expect(sanitized.modules.economy).toBe(false);
    expect(sanitized.modules.leveling).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(sanitized.modules, 'tickets')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized.modules, 'rolePanels')).toBe(false);

    const gw = giveawayRepo.create({
      guildId: 'g1',
      channelId: 'c1',
      messageId: 'm1',
      hostId: 'u1',
      prize: '月卡',
      winnerCount: 1,
      minLevel: 0,
      requiredRoleId: null,
      endsAt: Date.now() + 60_000,
    });
    giveawayRepo.addEntry(gw.id, 'u2', Date.now());
    expect(giveawayRepo.countEntries(gw.id)).toBe(1);

    db.prepare('DELETE FROM giveaways WHERE id = ?').run(gw.id);
    expect(giveawayRepo.countEntries(gw.id)).toBe(0);

    db.close();
  });

  it('migrates legacy v1 member_profiles table by adding bank_coins and last_bank_interest_date while preserving existing rows', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE member_profiles (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        xp INTEGER NOT NULL DEFAULT 0,
        level INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        voice_minutes INTEGER NOT NULL DEFAULT 0,
        coins INTEGER NOT NULL DEFAULT 0,
        daily_streak INTEGER NOT NULL DEFAULT 0,
        last_daily_date TEXT,
        last_work_at INTEGER NOT NULL DEFAULT 0,
        last_rob_at INTEGER NOT NULL DEFAULT 0,
        rob_shield_until INTEGER NOT NULL DEFAULT 0,
        equipped_title TEXT,
        xp_boost_multiplier REAL NOT NULL DEFAULT 1.0,
        xp_boost_expires_at INTEGER NOT NULL DEFAULT 0,
        heat_streak INTEGER NOT NULL DEFAULT 0,
        last_xp_at INTEGER NOT NULL DEFAULT 0,
        hour_window_start INTEGER NOT NULL DEFAULT 0,
        hour_xp_earned INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );
      INSERT INTO member_profiles (guild_id, user_id, coins) VALUES ('g1', 'u1', 500);
    `);

    initSchema(db);
    runMigrations(db);
    // Idempotent second call should also succeed
    initSchema(db);
    runMigrations(db);

    const cols = db.pragma('table_info(member_profiles)') as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('bank_coins');
    expect(colNames).toContain('last_bank_interest_date');
    expect(colNames).toContain('card_nickname');
    expect(colNames).toContain('card_tag');
    expect(colNames).toContain('card_bio');
    expect(colNames).toContain('card_color');
    expect(colNames).toContain('level_offset');
    expect(colNames).toContain('stat_value');

    const row = db
      .prepare('SELECT coins, bank_coins, last_bank_interest_date FROM member_profiles WHERE guild_id = ? AND user_id = ?')
      .get('g1', 'u1') as {
      coins: number;
      bank_coins: number;
      last_bank_interest_date: string | null;
    };
    expect(row.coins).toBe(500);
    expect(row.bank_coins).toBe(0);
    expect(row.last_bank_interest_date).toBeNull();

    const profileRepo = new ProfileRepo(db);
    const profile = profileRepo.getOrCreate('g1', 'u1');
    expect(profile.coins).toBe(500);
    expect(profile.bankCoins).toBe(0);
    expect(profile.lastBankInterestDate).toBeNull();
    expect(profile.cardNickname).toBeNull();

    const updatedCard = profileRepo.updateCard('g1', 'u1', {
      cardNickname: '测试大佬',
      cardTag: '深夜巡逻员',
      cardBio: '摸鱼第一名',
      cardColor: '#9B59B6',
    });
    expect(updatedCard.cardNickname).toBe('测试大佬');
    expect(updatedCard.cardTag).toBe('深夜巡逻员');
    expect(updatedCard.cardBio).toBe('摸鱼第一名');
    expect(updatedCard.cardColor).toBe('#9B59B6');

    const reloaded = profileRepo.getOrCreate('g1', 'u1');
    expect(reloaded.cardNickname).toBe('测试大佬');
    expect(reloaded.cardColor).toBe('#9B59B6');

    const cleared = profileRepo.updateCard('g1', 'u1', {
      cardNickname: null,
      cardTag: null,
      cardBio: null,
      cardColor: null,
    });
    expect(cleared.cardNickname).toBeNull();
    expect(profileRepo.getOrCreate('g1', 'u1').cardBio).toBeNull();

    const withStat = profileRepo.setStatValue('g1', 'u1', 114514);
    expect(withStat.statValue).toBe(114514);
    expect(profileRepo.getOrCreate('g1', 'u1').statValue).toBe(114514);

    db.close();
  });

  it('migrates legacy v1 guild_configs table by adding admin_user_ids_json and supports updateAdminUsers', () => {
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
      INSERT INTO guild_configs VALUES (
        'g1', '{}', '[]', '{}', '{}', '{}', '{}', 1000
      );
    `);

    initSchema(db);
    runMigrations(db);
    initSchema(db);
    runMigrations(db);

    const cols = db.pragma('table_info(guild_configs)') as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('admin_user_ids_json');
    expect(colNames).toContain('games_config_json');
    expect(colNames).toContain('ai_config_json');
    expect(colNames).toContain('image_config_json');
    expect(colNames).toContain('credit_loan_config_json');
    expect(colNames).toContain('rpg_config_json');

    const repo = new GuildConfigRepo(db);
    expect(repo.getOrCreate('g1').adminUserIds).toEqual([]);
    expect(repo.getOrCreate('g1').games.petGachaPrice).toBe(500);
    expect(repo.getOrCreate('g1').modules.socialGames).toBe(true);
    expect(repo.getOrCreate('g1').modules.ai).toBe(true);
    expect(repo.getOrCreate('g1').modules.imageGen).toBe(true);
    expect(repo.getOrCreate('g1').modules.creditLoan).toBe(true);
    expect(repo.getOrCreate('g1').modules.rpg).toBe(true);
    expect(repo.getOrCreate('g1').ai.preset).toBe('community');
    expect(DEFAULT_NAI_POSITIVE_PROMPT).toBe('nsfw');
    expect(DEFAULT_NAI_POSITIVE_PROMPT).not.toContain('rating:explicit');
    expect(DEFAULT_NAI_NEGATIVE_PROMPT).toContain(
      '2::extra characters, extra fingers, extra toes, logo, watermark, signature, deformed, ::, lowres, blurry',
    );
    expect(DEFAULT_NAI_NEGATIVE_PROMPT).toContain(
      'censored, mosaic censoring, bar censor, light censor, pointillism censor',
    );
    expect(DEFAULT_NAI_NEGATIVE_PROMPT).not.toContain('{bad}');
    expect(DEFAULT_NAI_NEGATIVE_PROMPT).not.toContain('[abstract]');
    expect(repo.getOrCreate('g1').imageGen).toEqual({
      modelOverride: null,
      defaultAspectRatio: '2:3',
      defaultSteps: 28,
      defaultScale: 5.0,
      defaultCfgRescale: 0,
      defaultPositivePrompt: DEFAULT_NAI_POSITIVE_PROMPT,
      defaultNegativePrompt: DEFAULT_NAI_NEGATIVE_PROMPT,
      cooldownSec: 15,
      maxConcurrency: 1,
      maxPendingQueue: 6,
      forceSpoiler: false,
      allowedChannelIds: [],
      ignoredChannelIds: [],
    });
    expect(repo.getOrCreate('g1').creditLoan.garnishRate).toBe(0.5);
    expect(repo.getOrCreate('g1').rpg.dailyStamina).toBe(5);
    repo.updateAdminUsers('g1', ['u100', 'u200']);
    expect(repo.getOrCreate('g1').adminUserIds).toEqual(['u100', 'u200']);
    repo.updateImageGen('g1', {
      ...repo.getOrCreate('g1').imageGen,
      defaultSteps: 24,
      forceSpoiler: true,
      allowedChannelIds: ['ch1'],
    });
    expect(repo.getOrCreate('g1').imageGen.defaultSteps).toBe(24);
    expect(repo.getOrCreate('g1').imageGen.forceSpoiler).toBe(true);
    expect(repo.getOrCreate('g1').imageGen.allowedChannelIds).toEqual(['ch1']);

    db.close();
  });

  it('persists image generation records, summarizes usage, and enforces rolling guild retention', () => {
    const db = createDatabase(':memory:');
    const imageRepo = new ImageRepo(db);

    const rec1 = imageRepo.create({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      rawPrompt: '银发少女',
      finalPrompt: 'silver hair girl',
      negativePrompt: 'lowres',
      aspectRatio: '2:3',
      steps: 28,
      scale: 5.0,
      seed: 12345,
      spoiler: false,
      ephemeral: false,
      model: 'nai/nai-diffusion-5-full',
      status: 'ok',
      errorCode: null,
      latencyMs: 18500,
      createdAt: 1_000,
    });
    expect(imageRepo.getById(rec1.id)).toEqual(rec1);

    imageRepo.create({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u2',
      rawPrompt: 'cat',
      finalPrompt: 'cat',
      negativePrompt: '',
      aspectRatio: '1:1',
      steps: 20,
      scale: 5.0,
      seed: null,
      spoiler: true,
      ephemeral: true,
      model: 'nai/nai-diffusion-5-full',
      status: 'error',
      errorCode: 'timeout',
      latencyMs: 90000,
      createdAt: 2_000,
    });

    const summary = imageRepo.getUsageSummary('g1', 500);
    expect(summary).toEqual({
      totalCalls: 2,
      okCalls: 1,
      errorCalls: 1,
      avgLatencyMs: 54250,
    });
    const recent = imageRepo.listRecent('g1', 10);
    expect(recent).toHaveLength(2);
    expect(recent[0]?.id).toBeGreaterThan(recent[1]!.id);

    const userHistory = imageRepo.listByUser('g1', 'u1', 15);
    expect(userHistory).toHaveLength(1);
    expect(userHistory[0]?.id).toBe(rec1.id);
    expect(imageRepo.listByUser('g1', 'u2', 15)).toHaveLength(0);

    expect(imageRepo.getUserPrefs('g1', 'u1')).toMatchObject({
      guildId: 'g1',
      userId: 'u1',
      aspectRatio: null,
      steps: null,
      scale: null,
      batchCount: null,
      negativePrompt: '',
      spoiler: false,
      ephemeral: false,
    });

    const savedPref = imageRepo.upsertUserPrefs('g1', 'u1', {
      aspectRatio: '16:9',
      steps: 40,
      scale: 6.5,
      batchCount: 9,
      negativePrompt: 'lowres, bad hands',
      spoiler: true,
      ephemeral: true,
    });
    expect(savedPref).toMatchObject({
      aspectRatio: '16:9',
      steps: 28,
      scale: 6.5,
      batchCount: 5,
      negativePrompt: 'lowres, bad hands',
      spoiler: true,
      ephemeral: true,
    });
    expect(imageRepo.getUserPrefs('g1', 'u1')).toMatchObject({
      aspectRatio: '16:9',
      steps: 28,
      scale: 6.5,
      batchCount: 5,
      negativePrompt: 'lowres, bad hands',
      spoiler: true,
      ephemeral: true,
    });

    const validBatchPref = imageRepo.upsertUserPrefs('g1', 'u1', { batchCount: 3 });
    expect(validBatchPref.batchCount).toBe(3);

    imageRepo.resetUserPrefs('g1', 'u1');
    expect(imageRepo.getUserPrefs('g1', 'u1')).toMatchObject({
      aspectRatio: null,
      steps: null,
      scale: null,
      batchCount: null,
      negativePrompt: '',
      spoiler: false,
      ephemeral: false,
    });

    // Idempotent migration adds batch_count to legacy image_user_prefs tables
    const legacyImgDb = new Database(':memory:');
    legacyImgDb.exec(`
      CREATE TABLE image_generations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        raw_prompt TEXT NOT NULL,
        final_prompt TEXT NOT NULL,
        negative_prompt TEXT NOT NULL DEFAULT '',
        aspect_ratio TEXT NOT NULL,
        steps INTEGER NOT NULL,
        scale REAL NOT NULL,
        seed INTEGER,
        spoiler INTEGER NOT NULL DEFAULT 0,
        ephemeral INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
        error_code TEXT,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE image_user_prefs (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        aspect_ratio TEXT,
        steps INTEGER,
        scale REAL,
        negative_prompt TEXT NOT NULL DEFAULT '',
        spoiler INTEGER NOT NULL DEFAULT 0,
        ephemeral INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
    runMigrations(legacyImgDb);
    const migratedRepo = new ImageRepo(legacyImgDb);
    const migratedCols = (
      legacyImgDb.pragma('table_info(image_user_prefs)') as Array<{ name: string }>
    ).map((c) => c.name);
    expect(migratedCols).toContain('batch_count');
    const migratedGenCols = (
      legacyImgDb.pragma('table_info(image_generations)') as Array<{ name: string }>
    ).map((c) => c.name);
    expect(migratedGenCols).toEqual(expect.arrayContaining(['char_captions_json', 'use_coords']));
    const charRec = migratedRepo.create({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      rawPrompt: '2girls, sunset',
      finalPrompt: 'nsfw, 2girls, sunset',
      negativePrompt: 'lowres',
      charCaptions: [
        { char_caption: 'girl, silver hair', uc: 'glasses', centers: [{ x: 0.3, y: 0.5 }] },
        { char_caption: 'girl, black hair', centers: [{ x: 0.7, y: 0.5 }] },
      ],
      useCoords: true,
      aspectRatio: '3:2',
      steps: 28,
      scale: 5.0,
      seed: 888,
      spoiler: false,
      ephemeral: false,
      model: 'nai/nai-diffusion-5-full',
      status: 'ok',
      errorCode: null,
      latencyMs: 5000,
    });
    expect(migratedRepo.getById(charRec.id)).toMatchObject({
      useCoords: true,
      charCaptions: [
        { char_caption: 'girl, silver hair', uc: 'glasses', centers: [{ x: 0.3, y: 0.5 }] },
        { char_caption: 'girl, black hair', centers: [{ x: 0.7, y: 0.5 }] },
      ],
    });
    expect(migratedRepo.upsertUserPrefs('g1', 'u1', { batchCount: 4 }).batchCount).toBe(4);
    legacyImgDb.close();

    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_image_generations_guild_created',
        'idx_image_generations_user_created',
      ]),
    );

    db.close();
  });

  it('migrates legacy shop_items table cleanly while preserving rows and enabling new item types', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE shop_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('role', 'title', 'xp_boost')),
        price INTEGER NOT NULL CHECK (price >= 0),
        role_id TEXT,
        title_text TEXT,
        boost_multiplier REAL,
        boost_duration_sec INTEGER,
        stock INTEGER,
        created_at INTEGER NOT NULL
      );
      INSERT INTO shop_items (guild_id, name, description, type, price, role_id, created_at)
      VALUES ('g1', '旧VIP', '老数据', 'role', 500, 'r1', 1000);
    `);

    initSchema(db);
    runMigrations(db);
    initSchema(db);
    runMigrations(db);

    const shopCols = (db.pragma('table_info(shop_items)') as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(shopCols).toContain('payload_json');

    const legacy = db
      .prepare('SELECT id, name, type, price, payload_json FROM shop_items WHERE guild_id = ?')
      .get('g1') as { id: number; name: string; type: string; price: number; payload_json: string };
    expect(legacy).toEqual({
      id: 1,
      name: '旧VIP',
      type: 'role',
      price: 500,
      payload_json: '{}',
    });

    for (const newType of [
      'stat_boost',
      'custom_title',
      'pet_xp',
      'mystery_box',
      'credit_boost',
      'rpg_supply',
      'cp_affinity',
    ] as const) {
      expect(() =>
        db
          .prepare(
            "INSERT INTO shop_items (guild_id, name, description, type, price, payload_json, created_at) VALUES ('g1', ?, '新类型', ?, 100, '{}', 2000)",
          )
          .run(`商品_${newType}`, newType),
      ).not.toThrow();
    }

    const profCols = (db.pragma('table_info(member_profiles)') as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(profCols).toContain('last_stat_boost_date');
    expect(profCols).toContain('stat_boost_daily_count');
    expect(profCols).toContain('last_credit_boost_date');
    expect(profCols).toContain('credit_boost_daily_count');

    db.close();
  });

  it('idempotently migrates legacy tables with all Wave 1 columns while preserving existing data', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE member_profiles (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        xp INTEGER NOT NULL DEFAULT 0,
        level INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        voice_minutes INTEGER NOT NULL DEFAULT 0,
        coins INTEGER NOT NULL DEFAULT 0,
        daily_streak INTEGER NOT NULL DEFAULT 0,
        last_daily_date TEXT,
        last_work_at INTEGER NOT NULL DEFAULT 0,
        last_rob_at INTEGER NOT NULL DEFAULT 0,
        rob_shield_until INTEGER NOT NULL DEFAULT 0,
        equipped_title TEXT,
        xp_boost_multiplier REAL NOT NULL DEFAULT 1.0,
        xp_boost_expires_at INTEGER NOT NULL DEFAULT 0,
        heat_streak INTEGER NOT NULL DEFAULT 0,
        last_xp_at INTEGER NOT NULL DEFAULT 0,
        hour_window_start INTEGER NOT NULL DEFAULT 0,
        hour_xp_earned INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (guild_id, user_id)
      );
      INSERT INTO member_profiles (guild_id, user_id, coins) VALUES ('g1', 'u1', 777);

      CREATE TABLE red_packets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        sender_id TEXT NOT NULL,
        total_amount INTEGER NOT NULL CHECK (total_amount >= 1),
        remaining_amount INTEGER NOT NULL CHECK (remaining_amount >= 0),
        total_count INTEGER NOT NULL CHECK (total_count >= 1),
        remaining_count INTEGER NOT NULL CHECK (remaining_count >= 0),
        greeting TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'finished', 'expired')),
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO red_packets (
        guild_id, channel_id, sender_id, total_amount, remaining_amount,
        total_count, remaining_count, greeting, status, expires_at, created_at
      ) VALUES ('g1', 'c1', 'u1', 500, 500, 5, 5, 'legacy', 'open', 99999, 1000);

      CREATE TABLE world_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        event_type TEXT NOT NULL CHECK (event_type IN ('chest', 'boss')),
        name TEXT NOT NULL,
        flavor TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'expired')),
        max_hp INTEGER NOT NULL DEFAULT 0,
        current_hp INTEGER NOT NULL DEFAULT 0,
        reward_pool INTEGER NOT NULL CHECK (reward_pool >= 0),
        total_shares INTEGER NOT NULL DEFAULT 0,
        remaining_shares INTEGER NOT NULL DEFAULT 0,
        remaining_amount INTEGER NOT NULL DEFAULT 0,
        killer_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      INSERT INTO world_events (
        guild_id, channel_id, event_type, name, flavor, status,
        max_hp, current_hp, reward_pool, created_at, expires_at
      ) VALUES ('g1', 'c1', 'boss', '旧Boss', '说明', 'active', 1000, 800, 3000, 1000, 99999);

      CREATE TABLE world_event_participants (
        event_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        damage_or_reward INTEGER NOT NULL DEFAULT 0,
        hits INTEGER NOT NULL DEFAULT 0,
        last_action_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (event_id, user_id)
      );
      INSERT INTO world_event_participants (event_id, user_id, damage_or_reward, hits, last_action_at)
      VALUES (1, 'u1', 200, 2, 2000);

      CREATE TABLE number_bomb_games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        host_id TEXT NOT NULL,
        penalty INTEGER NOT NULL CHECK (penalty >= 1),
        min_bound INTEGER NOT NULL,
        max_bound INTEGER NOT NULL,
        secret_number INTEGER NOT NULL,
        last_guesser_id TEXT,
        participants_json TEXT NOT NULL DEFAULT '[]',
        guesses_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK (status IN ('open', 'exploded', 'cancelled')),
        loser_id TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      INSERT INTO number_bomb_games (
        guild_id, channel_id, host_id, penalty, min_bound, max_bound,
        secret_number, status, created_at, expires_at
      ) VALUES ('g1', 'c1', 'u1', 300, 1, 100, 42, 'open', 1000, 99999);
    `);

    // Must succeed twice idempotently without losing legacy rows
    initSchema(db);
    runMigrations(db);
    initSchema(db);
    runMigrations(db);

    const getColNames = (table: string): string[] =>
      (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);

    expect(getColNames('member_profiles')).toEqual(
      expect.arrayContaining(['last_pet_work_at', 'pet_pvp_xp_date', 'pet_pvp_xp_daily']),
    );
    expect(getColNames('red_packets')).toContain('system_funded');
    expect(getColNames('world_event_participants')).toContain('next_attack_at');
    expect(getColNames('world_events')).toContain('rewards_json');
    expect(getColNames('number_bomb_games')).toContain('payouts_json');

    const profileRow = db
      .prepare(
        'SELECT coins, last_pet_work_at, pet_pvp_xp_date, pet_pvp_xp_daily FROM member_profiles WHERE guild_id = ? AND user_id = ?',
      )
      .get('g1', 'u1') as {
      coins: number;
      last_pet_work_at: number;
      pet_pvp_xp_date: string;
      pet_pvp_xp_daily: number;
    };
    expect(profileRow).toEqual({
      coins: 777,
      last_pet_work_at: 0,
      pet_pvp_xp_date: '',
      pet_pvp_xp_daily: 0,
    });

    const packetRow = db
      .prepare('SELECT greeting, system_funded FROM red_packets WHERE id = 1')
      .get() as { greeting: string; system_funded: number };
    expect(packetRow).toEqual({ greeting: 'legacy', system_funded: 0 });

    const eventRow = db
      .prepare('SELECT name, rewards_json FROM world_events WHERE id = 1')
      .get() as { name: string; rewards_json: string };
    expect(eventRow).toEqual({ name: '旧Boss', rewards_json: '[]' });

    const partRow = db
      .prepare('SELECT damage_or_reward, next_attack_at FROM world_event_participants WHERE event_id = 1 AND user_id = ?')
      .get('u1') as { damage_or_reward: number; next_attack_at: number };
    expect(partRow).toEqual({ damage_or_reward: 200, next_attack_at: 0 });

    const bombRow = db
      .prepare('SELECT penalty, payouts_json FROM number_bomb_games WHERE id = 1')
      .get() as { penalty: number; payouts_json: string };
    expect(bombRow).toEqual({ penalty: 300, payouts_json: '[]' });

    // Verify new tables & indexes exist
    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
      expect(indexes).toEqual(
        expect.arrayContaining([
          'idx_blackjack_games_expires',
          'idx_duel_challenges_status_exp',
          'idx_interaction_logs_created_at',
          'idx_rpg_characters_realm_lb',
          'idx_rpg_trials_status_expires',
          'idx_rpg_trials_guild_user_status',
        ]),
      );

    db.close();
  });

  it('idempotently migrates legacy rpg_characters without losing characters or items and supports rpg_trials CRUD', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE rpg_characters (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        class_key TEXT NOT NULL CHECK (class_key IN ('warrior', 'mage', 'ranger', 'paladin')),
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
      INSERT INTO rpg_characters (
        guild_id, user_id, class_key, class_selected, level, xp, stamina,
        last_stamina_date, stamina_buys_today, max_chapter_cleared, total_clears, total_boss_kills, updated_at
      ) VALUES ('g1', 'legacy-hero', 'mage', 1, 15, 420, 8, '2026-11-25', 1, 6, 12, 12, 50000);
    `);

    initRpgSchema(db);
    runMigrations(db);
    initRpgSchema(db);
    runMigrations(db);

    const rpgRepo = new RpgRepo(db);
    const char = rpgRepo.getCharacter('g1', 'legacy-hero');
    expect(char).toMatchObject({
      guildId: 'g1',
      userId: 'legacy-hero',
      classKey: 'mage',
      classSelected: true,
      level: 15,
      xp: 420,
      stamina: 8,
      maxChapterCleared: 6,
      lastIdleClaimAt: 0,
      injuredUntil: 0,
      breakthroughPity: 0,
      totalBreakthroughs: 0,
      promoPills: 0,
      guardElixirs: 0,
      pillBuysToday: 0,
      elixirBuysToday: 0,
      trialPillsStaged: 0,
      trialUseGuard: false,
      arcaneDust: 156,
      dustBackfilled: true,
      abyssClearedTier: 0,
      arenaRating: 1000,
      arenaFightsToday: 0,
      arenaRewardDate: null,
      coopTicketsToday: 0,
      updatedAt: 50000,
    });

    const duel = rpgRepo.createDuel({
      guildId: 'g1',
      channelId: 'ch-game',
      challengerId: 'legacy-hero',
      opponentId: null,
      rulesMode: 'equalized',
      betAmount: 5000,
      createdAt: 100_000,
      expiresAt: 700_000,
    });
    expect(duel.status).toBe('pending');
    rpgRepo.bindDuelMessage(duel.id, 'msg-d-1');
    expect(rpgRepo.getPendingDuelForUser('g1', 'legacy-hero')?.messageId).toBe('msg-d-1');
    expect(rpgRepo.listDuePendingDuels(700_000)).toHaveLength(1);

    const raid = rpgRepo.createRaid({
      guildId: 'g1',
      channelId: 'ch-game',
      leaderId: 'legacy-hero',
      tier: 2,
      bossName: '骸骨领主',
      bossMaxHp: 5000,
      createdAt: 100_000,
      expiresAt: 280_000,
    });
    expect(raid.status).toBe('recruiting');
    rpgRepo.bindRaidMessage(raid.id, 'msg-r-1');
    expect(rpgRepo.getRecruitingRaidForLeader('g1', 'legacy-hero')?.messageId).toBe('msg-r-1');
    expect(rpgRepo.listDueRecruitingRaids(280_000)).toHaveLength(1);

    const trial = rpgRepo.createTrial({
      guildId: 'g1',
      channelId: 'ch-game',
      userId: 'legacy-hero',
      fromLevel: 18,
      targetTier: 3,
      pillsUsed: 2,
      usedGuard: true,
      baseChanceBp: 7500,
      createdAt: 100_000,
      expiresAt: 160_000,
    });
    expect(trial.status).toBe('pending');
    expect(trial.usedGuard).toBe(true);
    rpgRepo.bindTrialMessage(trial.id, 'msg-t-1');
    expect(rpgRepo.getPendingTrialForUser('g1', 'legacy-hero')?.messageId).toBe('msg-t-1');
    expect(rpgRepo.listDuePendingTrials(160_000)).toHaveLength(1);

    db.close();
  });

  it('preserves legacy rpg_runs table and its rows when initSchema runs on an existing DB', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE rpg_runs (guild_id TEXT);
      INSERT INTO rpg_runs (guild_id) VALUES ('g-legacy');
    `);

    initSchema(db);
    runMigrations(db);
    initSchema(db);
    runMigrations(db);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rpg_runs'")
      .all() as Array<{ name: string }>;
    expect(tables).toHaveLength(1);

    const rows = db.prepare('SELECT guild_id FROM rpg_runs').all() as Array<{ guild_id: string }>;
    expect(rows).toEqual([{ guild_id: 'g-legacy' }]);

    db.close();
  });

  it('upgrades a user_version=0 legacy SQLite file on createDatabase and preserves intentional small admin economy afterwards', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhbot-legacy-file-'));
    const dbFile = join(dir, 'legacy.db');
    try {
      const legacyDb = new Database(dbFile);
      legacyDb.exec(`
        CREATE TABLE guild_configs (
          guild_id TEXT PRIMARY KEY,
          modules_json TEXT NOT NULL,
          admin_role_ids_json TEXT NOT NULL,
          leveling_config_json TEXT NOT NULL,
          economy_config_json TEXT NOT NULL,
          welcome_config_json TEXT NOT NULL,
          ticket_config_json TEXT NOT NULL,
          ai_config_json TEXT NOT NULL DEFAULT '{}',
          image_config_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE rpg_characters (
          guild_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          class_key TEXT NOT NULL CHECK (class_key IN ('warrior', 'mage', 'ranger', 'paladin')),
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
          slot TEXT NOT NULL CHECK (slot IN ('weapon', 'armor', 'accessory')),
          rarity TEXT NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'epic', 'legendary')),
          base_hp INTEGER NOT NULL DEFAULT 0,
          base_atk INTEGER NOT NULL DEFAULT 0,
          base_def INTEGER NOT NULL DEFAULT 0,
          base_crit_bp INTEGER NOT NULL DEFAULT 0,
          enhance_level INTEGER NOT NULL DEFAULT 0,
          equipped INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO guild_configs (
            guild_id, modules_json, admin_role_ids_json, leveling_config_json,
            economy_config_json, welcome_config_json, ticket_config_json,
            ai_config_json, image_config_json, updated_at
          ) VALUES (?, '{}', '[]', '{}', ?, '{}', '{}', '{}', ?, 1000)`,
        )
        .run(
          'g_old',
          JSON.stringify({ dailyBase: 200, workMin: 80, workMax: 220, bankInterestMax: 500 }),
          JSON.stringify({ defaultNegativePrompt: LEGACY_DEFAULT_NAI_NEGATIVE_PROMPT }),
        );
      legacyDb
        .prepare(
          `INSERT INTO rpg_characters (
            guild_id, user_id, class_key, class_selected, level, xp, stamina,
            last_stamina_date, stamina_buys_today, max_chapter_cleared, total_clears, total_boss_kills, updated_at
          ) VALUES ('g_old', 'u_old', 'warrior', 1, 10, 0, 5, NULL, 0, 2, 5, 5, 1000)`,
        )
        .run();
      legacyDb
        .prepare(
          `INSERT INTO rpg_items (
            guild_id, user_id, name, slot, rarity, base_hp, base_atk, base_def, base_crit_bp, enhance_level, equipped, created_at
          ) VALUES ('g_old', 'u_old', '古剑', 'weapon', 'legendary', 100, 120, 10, 500, 0, 1, 1000)`,
        )
        .run();
      expect(legacyDb.pragma('user_version', { simple: true })).toBe(0);
      legacyDb.close();

      // Opening with createDatabase runs v1 migrations and advances user_version to 1
      const upgradedDb = createDatabase(dbFile);
      expect(upgradedDb.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);

      const guildRepo = new GuildConfigRepo(upgradedDb);
      const upgradedCfg = guildRepo.getOrCreate('g_old');
      expect(upgradedCfg.economy.dailyBase).toBe(5000);
      expect(upgradedCfg.economy.workMax).toBe(5000);
      expect(upgradedCfg.imageGen.defaultNegativePrompt).toBe(DEFAULT_NAI_NEGATIVE_PROMPT);

      const rpgRepo = new RpgRepo(upgradedDb);
      const hero = rpgRepo.getCharacter('g_old', 'u_old');
      expect(hero?.arcaneDust).toBe(80);
      expect(hero?.dustBackfilled).toBe(true);
      const items = rpgRepo.listItems('g_old', 'u_old');
      expect(items[0]?.affixesAwakened).toBe(true);
      expect(items[0]?.affixes).toHaveLength(3);
      expect(items[0]?.legendaryEffect).not.toBeNull();

      // Intentional small admin economy settings survive getOrCreate() and DB reopen!
      guildRepo.updateEconomy('g_old', {
        ...upgradedCfg.economy,
        dailyBase: 200,
        workMax: 300,
      });
      expect(guildRepo.getOrCreate('g_old').economy).toMatchObject({
        dailyBase: 200,
        workMax: 300,
      });
      upgradedDb.close();

      const reopenedDb = createDatabase(dbFile);
      const reopenedRepo = new GuildConfigRepo(reopenedDb);
      expect(reopenedRepo.getOrCreate('g_old').economy).toMatchObject({
        dailyBase: 200,
        workMax: 300,
      });
      reopenedDb.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates v1 roulette_games cleanly to v2 with multi-bullet and directed 1v1 columns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhbot-mig-v2-'));
    const dbFile = join(dir, 'v1.db');
    try {
      const legacyDb = new Database(dbFile);
      legacyDb.pragma('user_version = 1');
      legacyDb.exec(`
        CREATE TABLE roulette_games (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          message_id TEXT,
          host_id TEXT NOT NULL,
          entry_fee INTEGER NOT NULL CHECK (entry_fee >= 1),
          max_players INTEGER NOT NULL CHECK (max_players BETWEEN 2 AND 6),
          status TEXT NOT NULL CHECK (status IN ('recruiting', 'playing', 'finished', 'cancelled')),
          players_json TEXT NOT NULL,
          alive_json TEXT NOT NULL,
          turn_index INTEGER NOT NULL DEFAULT 0,
          chamber_pos INTEGER NOT NULL DEFAULT 0,
          bullet_pos INTEGER NOT NULL DEFAULT 0,
          turn_deadline INTEGER NOT NULL DEFAULT 0,
          winner_id TEXT,
          log_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO roulette_games (
          guild_id, channel_id, message_id, host_id, entry_fee, max_players,
          status, players_json, alive_json, turn_index, chamber_pos, bullet_pos,
          turn_deadline, winner_id, log_json, created_at, updated_at
        ) VALUES (
          'g1', 'c1', 'm1', 'u1', 200, 4,
          'playing', '["u1","u2"]', '["u1","u2"]', 0, 1, 4,
          9999999999999, NULL, '["legacy"]', 1000, 1000
        );
      `);
      legacyDb.close();

      const upgradedDb = createDatabase(dbFile);
      expect(upgradedDb.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(2);

      const chaosRepo = new ChaosRepo(upgradedDb);
      const game = chaosRepo.getRouletteById(1);
      expect(game).not.toBeNull();
      expect(game?.bulletCount).toBe(1);
      expect(game?.bulletPositions).toEqual([4]);
      expect(game?.invitedOpponentId).toBeNull();
      upgradedDb.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
