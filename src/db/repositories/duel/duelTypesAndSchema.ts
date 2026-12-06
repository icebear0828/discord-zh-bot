import type Database from 'better-sqlite3';

const DUEL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS duel_challenges (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  challenger_id TEXT NOT NULL,
  opponent_id TEXT NOT NULL,
  bet INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_duel_challenges_status_exp
  ON duel_challenges (status, expires_at);
`;

export function initDuelSchema(db: Database.Database): void {
  db.exec(DUEL_SCHEMA_SQL);
}

export type DuelChallengeStatus = 'pending' | 'completed' | 'declined' | 'expired';

export interface DuelChallengeRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  challengerId: string;
  opponentId: string;
  bet: number;
  status: DuelChallengeStatus;
  createdAt: number;
  expiresAt: number;
}

export interface DuelChallengeSqlRow {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  challenger_id: string;
  opponent_id: string;
  bet: number;
  status: string;
  created_at: number;
  expires_at: number;
}
