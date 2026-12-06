import type Database from 'better-sqlite3';

const WORLD_EVENT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS world_events (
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
  rewards_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_world_events_active
  ON world_events (guild_id, status, expires_at);

CREATE TABLE IF NOT EXISTS world_event_participants (
  event_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  damage_or_reward INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  last_action_at INTEGER NOT NULL DEFAULT 0,
  next_attack_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES world_events(id) ON DELETE CASCADE
);
`;

export function initWorldEventSchema(db: Database.Database): void {
  db.exec(WORLD_EVENT_SCHEMA_SQL);
}

type WorldEventType = 'chest' | 'boss';
type WorldEventStatus = 'active' | 'completed' | 'expired';

export interface WorldEvent {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  eventType: WorldEventType;
  name: string;
  flavor: string;
  status: WorldEventStatus;
  maxHp: number;
  currentHp: number;
  rewardPool: number;
  totalShares: number;
  remainingShares: number;
  remainingAmount: number;
  killerId: string | null;
  rewardsJson: string;
  createdAt: number;
  expiresAt: number;
}

export interface WorldEventParticipant {
  eventId: number;
  userId: string;
  damageOrReward: number;
  hits: number;
  lastActionAt: number;
  nextAttackAt: number;
}

interface WorldEventSqlRow {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  event_type: WorldEventType;
  name: string;
  flavor: string;
  status: WorldEventStatus;
  max_hp: number;
  current_hp: number;
  reward_pool: number;
  total_shares: number;
  remaining_shares: number;
  remaining_amount: number;
  killer_id: string | null;
  rewards_json?: string;
  created_at: number;
  expires_at: number;
}

interface WorldEventParticipantSqlRow {
  event_id: number;
  user_id: string;
  damage_or_reward: number;
  hits: number;
  last_action_at: number;
  next_attack_at?: number;
}

function mapWorldEvent(row: WorldEventSqlRow): WorldEvent {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    eventType: row.event_type,
    name: row.name,
    flavor: row.flavor,
    status: row.status,
    maxHp: row.max_hp,
    currentHp: row.current_hp,
    rewardPool: row.reward_pool,
    totalShares: row.total_shares,
    remainingShares: row.remaining_shares,
    remainingAmount: row.remaining_amount,
    killerId: row.killer_id,
    rewardsJson: row.rewards_json ?? '[]',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function mapParticipant(row: WorldEventParticipantSqlRow): WorldEventParticipant {
  return {
    eventId: row.event_id,
    userId: row.user_id,
    damageOrReward: row.damage_or_reward,
    hits: row.hits,
    lastActionAt: row.last_action_at,
    nextAttackAt: row.next_attack_at ?? 0,
  };
}

export class WorldEventRepo {
  constructor(private readonly db: Database.Database) {}

  createWorldEvent(input: {
    guildId: string;
    channelId: string;
    eventType: WorldEventType;
    name: string;
    flavor: string;
    maxHp: number;
    currentHp: number;
    rewardPool: number;
    totalShares: number;
    remainingShares: number;
    remainingAmount: number;
    createdAt: number;
    expiresAt: number;
  }): WorldEvent {
    const res = this.db
      .prepare(
        `INSERT INTO world_events (
          guild_id, channel_id, message_id, event_type, name, flavor, status,
          max_hp, current_hp, reward_pool, total_shares, remaining_shares,
          remaining_amount, killer_id, created_at, expires_at
        ) VALUES (?, ?, NULL, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        input.guildId,
        input.channelId,
        input.eventType,
        input.name,
        input.flavor,
        input.maxHp,
        input.currentHp,
        input.rewardPool,
        input.totalShares,
        input.remainingShares,
        input.remainingAmount,
        input.createdAt,
        input.expiresAt,
      );
    const created = this.getWorldEventById(Number(res.lastInsertRowid));
    if (!created) throw new Error('Failed to load created world event');
    return created;
  }

  bindWorldEventMessage(eventId: number, messageId: string, channelId?: string): void {
    if (channelId !== undefined) {
      this.db
        .prepare('UPDATE world_events SET message_id = ?, channel_id = ? WHERE id = ?')
        .run(messageId, channelId, eventId);
      return;
    }
    this.db
      .prepare('UPDATE world_events SET message_id = ? WHERE id = ?')
      .run(messageId, eventId);
  }

  getWorldEventById(eventId: number): WorldEvent | null {
    const row = this.db
      .prepare('SELECT * FROM world_events WHERE id = ?')
      .get(eventId) as WorldEventSqlRow | undefined;
    return row ? mapWorldEvent(row) : null;
  }

  getActiveWorldEvent(guildId: string): WorldEvent | null {
    const row = this.db
      .prepare("SELECT * FROM world_events WHERE guild_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
      .get(guildId) as WorldEventSqlRow | undefined;
    return row ? mapWorldEvent(row) : null;
  }

  listActiveWorldEvents(guildId: string, limit?: number): WorldEvent[] {
    if (limit !== undefined) {
      const safeLimit = Math.max(1, Math.floor(limit));
      const rows = this.db
        .prepare(
          "SELECT * FROM world_events WHERE guild_id = ? AND status = 'active' ORDER BY id DESC LIMIT ?",
        )
        .all(guildId, safeLimit) as WorldEventSqlRow[];
      return rows.map(mapWorldEvent);
    }
    const rows = this.db
      .prepare("SELECT * FROM world_events WHERE guild_id = ? AND status = 'active' ORDER BY id DESC")
      .all(guildId) as WorldEventSqlRow[];
    return rows.map(mapWorldEvent);
  }

  listRecentWorldEvents(guildId: string, limit = 5): WorldEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM world_events WHERE guild_id = ? ORDER BY id DESC LIMIT ?')
      .all(guildId, limit) as WorldEventSqlRow[];
    return rows.map(mapWorldEvent);
  }

  listDueWorldEvents(nowMs: number): WorldEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM world_events WHERE status = 'active' AND expires_at <= ? ORDER BY expires_at ASC")
      .all(nowMs) as WorldEventSqlRow[];
    return rows.map(mapWorldEvent);
  }

  saveWorldEvent(event: WorldEvent): void {
    this.db
      .prepare(
        `UPDATE world_events SET
          status = ?, current_hp = ?, remaining_shares = ?, remaining_amount = ?,
          killer_id = ?, rewards_json = ?
         WHERE id = ?`,
      )
      .run(
        event.status,
        event.currentHp,
        event.remainingShares,
        event.remainingAmount,
        event.killerId,
        event.rewardsJson,
        event.id,
      );
  }

  getParticipant(eventId: number, userId: string): WorldEventParticipant | null {
    const row = this.db
      .prepare('SELECT * FROM world_event_participants WHERE event_id = ? AND user_id = ?')
      .get(eventId, userId) as WorldEventParticipantSqlRow | undefined;
    return row ? mapParticipant(row) : null;
  }

  listParticipants(eventId: number): WorldEventParticipant[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM world_event_participants WHERE event_id = ? ORDER BY damage_or_reward DESC, last_action_at ASC',
      )
      .all(eventId) as WorldEventParticipantSqlRow[];
    return rows.map(mapParticipant);
  }

  upsertParticipant(input: {
    eventId: number;
    userId: string;
    delta: number;
    hitsDelta: number;
    actionAt: number;
    nextAttackAt?: number;
  }): void {
    const hasNextAttackAt = input.nextAttackAt !== undefined;
    const nextAttackAtVal = input.nextAttackAt ?? 0;
    this.db
      .prepare(
        `INSERT INTO world_event_participants (
          event_id, user_id, damage_or_reward, hits, last_action_at, next_attack_at
        )
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(event_id, user_id) DO UPDATE SET
           damage_or_reward = damage_or_reward + excluded.damage_or_reward,
           hits = hits + excluded.hits,
           last_action_at = excluded.last_action_at,
           next_attack_at = CASE WHEN ? = 1 THEN excluded.next_attack_at ELSE world_event_participants.next_attack_at END`,
      )
      .run(
        input.eventId,
        input.userId,
        input.delta,
        input.hitsDelta,
        input.actionAt,
        nextAttackAtVal,
        hasNextAttackAt ? 1 : 0,
      );
  }
}
