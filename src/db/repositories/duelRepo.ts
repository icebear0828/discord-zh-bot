import type Database from 'better-sqlite3';
import {
  bindDuelChallengeMessageId,
  cleanupOldFinishedDuelChallenges,
  createDuelChallenge,
  getDuelChallengeById,
  listDuePendingDuelChallenges,
  updateDuelChallengeStatus,
} from './duel/diceDuelQueries.js';
import type {
  DuelChallengeRecord,
  DuelChallengeStatus,
} from './duel/duelTypesAndSchema.js';

export {
  initDuelSchema,
  type DuelChallengeRecord,
} from './duel/duelTypesAndSchema.js';

export class DuelRepo {
  constructor(private readonly db: Database.Database) {}

  create(input: {
    id: string;
    guildId: string;
    channelId: string;
    messageId?: string | null;
    challengerId: string;
    opponentId: string;
    bet: number;
    status?: DuelChallengeStatus;
    createdAt: number;
    expiresAt: number;
  }): DuelChallengeRecord {
    return createDuelChallenge(this.db, input);
  }

  getById(id: string): DuelChallengeRecord | null {
    return getDuelChallengeById(this.db, id);
  }

  bindMessageId(id: string, messageId: string): boolean {
    return bindDuelChallengeMessageId(this.db, id, messageId);
  }

  updateStatus(
    id: string,
    status: DuelChallengeStatus,
    expectedCurrentStatus?: DuelChallengeStatus,
  ): boolean {
    return updateDuelChallengeStatus(this.db, id, status, expectedCurrentStatus);
  }

  listDuePending(nowMs: number): DuelChallengeRecord[] {
    return listDuePendingDuelChallenges(this.db, nowMs);
  }

  cleanupOldFinished(beforeMs: number): number {
    return cleanupOldFinishedDuelChallenges(this.db, beforeMs);
  }
}
