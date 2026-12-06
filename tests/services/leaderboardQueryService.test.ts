import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { CreditLoanRepo } from '../../src/db/repositories/creditLoanRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { InviteRepo } from '../../src/db/repositories/inviteRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { RpgRepo } from '../../src/db/repositories/rpgRepo.js';
import { SocialPetRepo } from '../../src/db/repositories/socialPetRepo.js';
import { CreditLoanService } from '../../src/services/creditLoanService.js';
import { LeaderboardQueryService } from '../../src/services/leaderboardQueryService.js';
import { RpgService } from '../../src/services/rpgService.js';

describe('LeaderboardQueryService', () => {
  it('aggregates all 10 leaderboard types cleanly and clamps out-of-range page numbers', () => {
    const db = createDatabase(':memory:');
    const configRepo = new GuildConfigRepo(db);
    const profileRepo = new ProfileRepo(db);
    const inviteRepo = new InviteRepo(db);
    const chaosRepo = new ChaosRepo(db);
    const creditLoanRepo = new CreditLoanRepo(db);
    const rpgRepo = new RpgRepo(db);
    const socialPetRepo = new SocialPetRepo(db);

    const creditLoan = new CreditLoanService(
      db,
      configRepo,
      profileRepo,
      creditLoanRepo,
      'Asia/Shanghai',
      chaosRepo,
    );
    const rpg = new RpgService(db, rpgRepo, profileRepo, {
      timezone: 'Asia/Shanghai',
      guildConfigRepo: configRepo,
      socialPetRepo,
      creditLoanService: creditLoan,
    });
    const lb = new LeaderboardQueryService(profileRepo, inviteRepo, creditLoan, rpg);

    const now = Date.UTC(2026, 4, 10, 4, 0, 0);

    // Seed XP, coins, stat, equippedTitle
    profileRepo.save({
      ...profileRepo.getOrCreate('g1', 'u1'),
      xp: 5000,
      level: 8,
      coins: 1000,
      bankCoins: 2000,
      statValue: 42,
      equippedTitle: '榜一大哥',
    });
    profileRepo.save({
      ...profileRepo.getOrCreate('g1', 'u2'),
      xp: 1200,
      level: 4,
      coins: 100_000,
      bankCoins: 500,
      statValue: 10,
    });

    // Seed invites
    inviteRepo.recordInvite({
      guildId: 'g1',
      inviterId: 'u1',
      inviteeId: 'guest-1',
      inviteCode: 'CODE1',
      joinedAt: now,
    });
    inviteRepo.recordInvite({
      guildId: 'g1',
      inviterId: 'u1',
      inviteeId: 'guest-2',
      inviteCode: 'CODE1',
      joinedAt: now + 1,
    });

    // Seed credit / deadbeat / hustle / gambling / rpg
    creditLoan.adjustCredit('g1', 'u1', 120, 'good', now);
    creditLoan.adjustCredit('g1', 'u3', -450, 'bad', now);
    creditLoan.sellButt('g1', 'u1', now, () => 0.5);
    creditLoan.recordGamblingResult('g1', 'u1', 500, 1500, now);
    creditLoan.recordGamblingResult('g1', 'u2', 1000, -1000, now);
    rpg.chooseOrSwitchClass('g1', 'u1', 'mage', now);

    expect(lb.getLeaderboard('g1', 'xp').items[0]).toMatchObject({
      userId: 'u1',
      primaryValue: 5000,
      secondaryValue: 8,
      equippedTitle: '榜一大哥',
    });
    expect(lb.getLeaderboard('g1', 'coins').items[0]).toMatchObject({
      userId: 'u2',
      primaryValue: 100_500,
      secondaryValue: 500,
    });
    expect(lb.getLeaderboard('g1', 'stat').items[0]).toMatchObject({
      userId: 'u1',
      primaryValue: 42,
    });
    expect(lb.getLeaderboard('g1', 'invites').items[0]).toMatchObject({
      userId: 'u1',
      primaryValue: 2,
    });
    expect(lb.getLeaderboard('g1', 'credit').items[0]?.userId).toBe('u1');
    expect(lb.getLeaderboard('g1', 'deadbeat').items.map((i) => i.userId)).toContain('u3');
    expect(lb.getLeaderboard('g1', 'hustle').items[0]?.userId).toBe('u1');
    expect(lb.getLeaderboard('g1', 'gambling_profit').items[0]).toMatchObject({
      userId: 'u1',
      primaryValue: 1500,
    });
    expect(lb.getLeaderboard('g1', 'gambling_loss').items[0]).toMatchObject({
      userId: 'u2',
      primaryValue: -1000,
    });
    expect(lb.getLeaderboard('g1', 'rpg').items[0]?.userId).toBe('u1');

    // Out-of-range page numbers clamp cleanly
    const clamped = lb.getLeaderboard('g1', 'xp', 999, 10);
    expect(clamped.page).toBe(1);
    expect(clamped.totalPages).toBe(1);

    db.close();
  });
});
