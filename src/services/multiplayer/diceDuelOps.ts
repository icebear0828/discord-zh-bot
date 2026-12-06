import { randomBytes } from 'node:crypto';
import {
  DUEL_BOUNTY_MIN_BET,
  DUEL_BOUNTY_MIN_BET_RATIO,
  DUEL_TTL_MS,
  MAX_COIN_AMOUNT,
} from '../../config/economyConstants.js';
import {
  mapDuelRecord,
  type AcceptDuelResult,
  type CreateDuelResult,
  type DeclineDuelResult,
  type DuelChallenge,
  type DuelStatus,
  type MultiplayerDeps,
} from './multiplayerTypes.js';

function loadDuelRaw(deps: MultiplayerDeps, duelId: string): DuelChallenge | null {
  const rec = deps.duelRepo.getById(duelId);
  return rec ? mapDuelRecord(rec) : null;
}

function transitionDuelStatus(
  deps: MultiplayerDeps,
  duelId: string,
  nextStatus: DuelStatus,
  expectedStatus: DuelStatus,
): boolean {
  return deps.duelRepo.updateStatus(duelId, nextStatus, expectedStatus);
}

function generateDuelId(deps: MultiplayerDeps): string {
  let id = randomBytes(4).toString('hex');
  while (deps.duelRepo.getById(id) !== null) {
    id = randomBytes(4).toString('hex');
  }
  return id;
}

export function createDuelOp(
  deps: MultiplayerDeps,
  guildId: string,
  channelId: string,
  challengerId: string,
  opponentId: string,
  bet: number,
  nowMs = Date.now(),
  ttlMs = DUEL_TTL_MS,
): CreateDuelResult {
  if (challengerId === opponentId) {
    return { ok: false, reason: 'self_target' };
  }
  if (!Number.isInteger(bet) || bet <= 0 || bet > MAX_COIN_AMOUNT) {
    return { ok: false, reason: 'invalid_bet' };
  }
  if (bet > 0 && deps.creditLoanService?.isDeadbeatBlocked(guildId, challengerId, nowMs).blocked) {
    return { ok: false, reason: 'deadbeat_blocked' };
  }

  return deps.db.transaction((): CreateDuelResult => {
    const challenger = deps.profileRepo.getOrCreate(guildId, challengerId);
    if (challenger.coins < bet) {
      return { ok: false, reason: 'insufficient_funds' };
    }
    const challengerBalance = challenger.coins - bet;
    deps.profileRepo.save({ ...challenger, coins: challengerBalance });

    const id = generateDuelId(deps);
    const expiresAt = nowMs + ttlMs;
    const created = deps.duelRepo.create({
      id,
      guildId,
      channelId,
      challengerId,
      opponentId,
      bet,
      status: 'pending',
      createdAt: nowMs,
      expiresAt,
    });
    return { ok: true, duel: mapDuelRecord(created), challengerBalance };
  })();
}

export function bindDuelMessageOp(
  deps: MultiplayerDeps,
  duelId: string,
  messageId: string,
): void {
  deps.duelRepo.bindMessageId(duelId, messageId);
}

export function acceptDuelOp(
  deps: MultiplayerDeps,
  duelId: string,
  acceptorId: string,
  nowMs = Date.now(),
  rng: () => number = Math.random,
): AcceptDuelResult {
  return deps.db.transaction((): AcceptDuelResult => {
    const duel = loadDuelRaw(deps, duelId);
    if (!duel) {
      return { ok: false, reason: 'not_found' };
    }
    if (duel.status === 'expired') {
      return { ok: false, reason: 'expired' };
    }
    if (duel.status !== 'pending') {
      return { ok: false, reason: 'already_resolved' };
    }
    if (duel.expiresAt <= nowMs) {
      if (transitionDuelStatus(deps, duel.id, 'expired', 'pending')) {
        deps.profileRepo.addCoins(duel.guildId, duel.challengerId, duel.bet);
      }
      return { ok: false, reason: 'expired' };
    }
    if (acceptorId !== duel.opponentId) {
      return { ok: false, reason: 'not_opponent' };
    }
    if (
      duel.bet > 0 &&
      (deps.creditLoanService?.isDeadbeatBlocked(duel.guildId, acceptorId, nowMs).blocked ||
        deps.creditLoanService?.isDeadbeatBlocked(duel.guildId, duel.challengerId, nowMs).blocked)
    ) {
      return { ok: false, reason: 'deadbeat_blocked' };
    }

    const challenger = deps.profileRepo.getOrCreate(duel.guildId, duel.challengerId);
    const opponent = deps.profileRepo.getOrCreate(duel.guildId, duel.opponentId);
    if (opponent.coins < duel.bet) {
      return { ok: false, reason: 'opponent_insufficient_funds' };
    }

    if (!transitionDuelStatus(deps, duel.id, 'completed', 'pending')) {
      return { ok: false, reason: 'already_resolved' };
    }

    const rollDie = (): number => 1 + Math.min(5, Math.max(0, Math.floor(rng() * 6)));
    const challengerDice: [number, number, number] = [rollDie(), rollDie(), rollDie()];
    const opponentDice: [number, number, number] = [rollDie(), rollDie(), rollDie()];
    const challengerSum = challengerDice[0] + challengerDice[1] + challengerDice[2];
    const opponentSum = opponentDice[0] + opponentDice[1] + opponentDice[2];

    let challengerBalance = challenger.coins;
    let opponentBalance = opponent.coins;
    let tie = false;
    let winnerId: string | null = null;
    let loserId: string | null = null;
    let bountyClaimed = 0;

    const tryClaimBounty = (loser: string, winner: string): number => {
      if (!deps.chaosRepo) return 0;
      const openBounty = deps.chaosRepo.getOpenBountyTotal(duel.guildId, loser);
      if (openBounty <= 0) return 0;
      const minBet = Math.max(
        DUEL_BOUNTY_MIN_BET,
        Math.floor(openBounty * DUEL_BOUNTY_MIN_BET_RATIO),
      );
      if (duel.bet < minBet) return 0;
      return deps.chaosRepo.claimOpenBounties(duel.guildId, loser, winner, nowMs);
    };

    // Challenger's bet was already frozen/deducted at createDuel.
    if (challengerSum === opponentSum) {
      tie = true;
      challengerBalance = challenger.coins + duel.bet;
      deps.profileRepo.save({ ...challenger, coins: challengerBalance });
    } else if (challengerSum > opponentSum) {
      winnerId = duel.challengerId;
      loserId = duel.opponentId;
      bountyClaimed = tryClaimBounty(loserId, winnerId);
      challengerBalance = challenger.coins + duel.bet * 2 + bountyClaimed;
      opponentBalance = opponent.coins - duel.bet;
      deps.profileRepo.save({ ...challenger, coins: challengerBalance });
      deps.profileRepo.save({ ...opponent, coins: opponentBalance });
    } else {
      winnerId = duel.opponentId;
      loserId = duel.challengerId;
      bountyClaimed = tryClaimBounty(loserId, winnerId);
      challengerBalance = challenger.coins;
      opponentBalance = opponent.coins + duel.bet + bountyClaimed;
      deps.profileRepo.save({ ...opponent, coins: opponentBalance });
    }

    if (!tie && winnerId && loserId && duel.bet > 0) {
      deps.creditLoanService?.recordGamblingResult(
        duel.guildId,
        winnerId,
        duel.bet,
        duel.bet,
        nowMs,
      );
      deps.creditLoanService?.recordGamblingResult(
        duel.guildId,
        loserId,
        duel.bet,
        -duel.bet,
        nowMs,
      );
    }

    return {
      ok: true,
      duel: { ...duel, status: 'completed' },
      challengerDice,
      challengerSum,
      opponentDice,
      opponentSum,
      tie,
      winnerId,
      loserId,
      challengerBalance,
      opponentBalance,
      ...(bountyClaimed > 0 ? { bountyClaimed } : {}),
    };
  })();
}

export function declineDuelOp(
  deps: MultiplayerDeps,
  duelId: string,
  actorId: string,
  nowMs = Date.now(),
): DeclineDuelResult {
  return deps.db.transaction((): DeclineDuelResult => {
    const duel = loadDuelRaw(deps, duelId);
    if (!duel) {
      return { ok: false, reason: 'not_found' };
    }
    if (duel.status === 'expired') {
      return { ok: false, reason: 'expired' };
    }
    if (duel.status !== 'pending') {
      return { ok: false, reason: 'already_resolved' };
    }
    if (duel.expiresAt <= nowMs) {
      if (transitionDuelStatus(deps, duel.id, 'expired', 'pending')) {
        deps.profileRepo.addCoins(duel.guildId, duel.challengerId, duel.bet);
      }
      return { ok: false, reason: 'expired' };
    }
    if (actorId !== duel.opponentId && actorId !== duel.challengerId) {
      return { ok: false, reason: 'not_participant' };
    }

    if (!transitionDuelStatus(deps, duel.id, 'declined', 'pending')) {
      return { ok: false, reason: 'already_resolved' };
    }
    deps.profileRepo.addCoins(duel.guildId, duel.challengerId, duel.bet);

    return { ok: true, duel: { ...duel, status: 'declined' }, refunded: duel.bet };
  })();
}

export function expireDuelIfDueOp(
  deps: MultiplayerDeps,
  duelId: string,
  nowMs = Date.now(),
): DuelChallenge | null {
  return deps.db.transaction((): DuelChallenge | null => {
    const duel = loadDuelRaw(deps, duelId);
    if (!duel || duel.status !== 'pending' || duel.expiresAt > nowMs) {
      return null;
    }
    if (!transitionDuelStatus(deps, duel.id, 'expired', 'pending')) {
      return null;
    }
    deps.profileRepo.addCoins(duel.guildId, duel.challengerId, duel.bet);
    return { ...duel, status: 'expired' };
  })();
}

export function expireDueDuelsOp(
  deps: MultiplayerDeps,
  nowMs = Date.now(),
): DuelChallenge[] {
  const expired: DuelChallenge[] = [];
  const due = deps.duelRepo.listDuePending(nowMs);
  for (const item of due) {
    const res = expireDuelIfDueOp(deps, item.id, nowMs);
    if (res) expired.push(res);
  }
  return expired;
}

export function getDuelOp(
  deps: MultiplayerDeps,
  duelId: string,
  nowMs = Date.now(),
): DuelChallenge | null {
  const duel = loadDuelRaw(deps, duelId);
  if (!duel) {
    return null;
  }
  if (duel.status === 'pending' && duel.expiresAt <= nowMs) {
    const expired = expireDuelIfDueOp(deps, duel.id, nowMs);
    if (expired) return expired;
  }
  const latest = loadDuelRaw(deps, duelId);
  return latest ? { ...latest } : null;
}
