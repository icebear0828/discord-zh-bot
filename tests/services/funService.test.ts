import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { CreditLoanRepo } from '../../src/db/repositories/creditLoanRepo.js';
import { FunRepo } from '../../src/db/repositories/funRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { CreditLoanService } from '../../src/services/creditLoanService.js';
import { FunService } from '../../src/services/funService.js';

describe('funService', () => {
  it('draws daily fortune once per day, grants legacy baseline bonus without configRepo, and tracks interactions', () => {
    const db = createDatabase(':memory:');
    const profileRepo = new ProfileRepo(db);
    const funRepo = new FunRepo(db);
    const svc = new FunService(db, profileRepo, funRepo, 'Asia/Shanghai');

    const now = Date.UTC(2026, 4, 1, 4, 0, 0);
    const f1 = svc.drawDailyFortune('g1', 'u1', now, () => 0.0);
    expect(f1.alreadyDrawn).toBe(false);
    expect(f1.record.luckTier).toBe('大吉');
    expect(f1.record.bonusCoins).toBeGreaterThanOrEqual(60);
    expect(f1.record.bonusCoins).toBeLessThanOrEqual(80);
    expect(profileRepo.getOrCreate('g1', 'u1').coins).toBe(f1.record.bonusCoins);

    // Second draw on same day returns cached fortune without extra coins
    const f2 = svc.drawDailyFortune('g1', 'u1', now + 3600_000, () => 0.9);
    expect(f2.alreadyDrawn).toBe(true);
    expect(f2.record.luckTier).toBe(f1.record.luckTier);
    expect(profileRepo.getOrCreate('g1', 'u1').coins).toBe(f1.record.bonusCoins);

    // Interactions accumulate
    const i1 = svc.performInteraction('g1', 'u1', 'u2', 'pat');
    const i2 = svc.performInteraction('g1', 'u1', 'u2', 'pat');
    expect(i1.count).toBe(1);
    expect(i2.count).toBe(2);

    db.close();
  });

  it('scales daily fortune reward with inflated guild dailyBase and garnishes overdue deadbeat loans', () => {
    const db = createDatabase(':memory:');
    const configRepo = new GuildConfigRepo(db);
    const profileRepo = new ProfileRepo(db);
    const funRepo = new FunRepo(db);
    const chaosRepo = new ChaosRepo(db);
    const creditLoanRepo = new CreditLoanRepo(db);
    const creditLoan = new CreditLoanService(
      db,
      configRepo,
      profileRepo,
      creditLoanRepo,
      'Asia/Shanghai',
      chaosRepo,
    );
    const svc = new FunService(db, profileRepo, funRepo, 'Asia/Shanghai', configRepo, creditLoan);

    // Default dailyBase is 5000 (25x of legacy 200) -> 大吉 grants 1500..2000
    const t0 = Date.UTC(2026, 4, 2, 4, 0, 0);
    const normalDraw = svc.drawDailyFortune('g1', 'clean-user', t0, () => 0.0);
    expect(normalDraw.alreadyDrawn).toBe(false);
    expect(normalDraw.record.luckTier).toBe('大吉');
    expect(normalDraw.record.bonusCoins).toBe(1500);
    expect(normalDraw.garnished).toBe(0);
    expect(profileRepo.getOrCreate('g1', 'clean-user').coins).toBe(1500);

    // Create an overdue loan for deadbeat user so fortune income is garnished
    const loan = creditLoan.takeBankLoan('g1', 'deadbeat', 2000, 3, t0);
    expect(loan.ok).toBe(true);
    // Spend pocket coins so balance starts at 0
    profileRepo.save({ ...profileRepo.getOrCreate('g1', 'deadbeat'), coins: 0 });
    const overdueTime = t0 + 10 * 86_400_000;
    creditLoan.processOverdueLoans(overdueTime);

    const garnishedDraw = svc.drawDailyFortune('g1', 'deadbeat', overdueTime, () => 0.0);
    expect(garnishedDraw.alreadyDrawn).toBe(false);
    expect(garnishedDraw.record.bonusCoins).toBe(1500);
    expect(garnishedDraw.garnished).toBeGreaterThan(0);
    expect(garnishedDraw.balance).toBe(1500 - (garnishedDraw.garnished ?? 0));
    expect(profileRepo.getOrCreate('g1', 'deadbeat').coins).toBe(garnishedDraw.balance);

    db.close();
  });
});
