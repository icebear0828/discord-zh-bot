import type {
  DuelChallengeRecord,
  DuelChallengeSqlRow,
  DuelChallengeStatus,
} from './duelTypesAndSchema.js';

const VALID_DUEL_STATUSES = new Set<string>(['pending', 'completed', 'declined', 'expired']);

function parseDuelStatus(value: string): DuelChallengeStatus {
  if (VALID_DUEL_STATUSES.has(value)) {
    return value as DuelChallengeStatus;
  }
  return 'pending';
}

export function mapDuelChallengeRow(row: DuelChallengeSqlRow): DuelChallengeRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    challengerId: row.challenger_id,
    opponentId: row.opponent_id,
    bet: row.bet,
    status: parseDuelStatus(row.status),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}
