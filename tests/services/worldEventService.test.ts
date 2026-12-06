import { describe, expect, it } from 'vitest';
import { PET_BOSS_BONUS_CAP } from '../../src/config/economyConstants.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { SocialPetRepo } from '../../src/db/repositories/socialPetRepo.js';
import { WorldEventRepo } from '../../src/db/repositories/worldEventRepo.js';
import { WorldEventService } from '../../src/services/worldEventService.js';

function createFixture() {
  const db = createDatabase(':memory:');
  const configRepo = new GuildConfigRepo(db);
  const profileRepo = new ProfileRepo(db);
  const worldEventRepo = new WorldEventRepo(db);
  const socialPetRepo = new SocialPetRepo(db);
  const worldEvent = new WorldEventService(
    db,
    configRepo,
    profileRepo,
    worldEventRepo,
    socialPetRepo,
  );
  return { db, configRepo, profileRepo, worldEventRepo, socialPetRepo, worldEvent };
}

describe('WorldEventService (chest, boss, auto-spawn)', () => {
  it('caps Boss pet assist, enforces independent nextAttackAt cooldowns, snapshots rewardsJson, respects economy module on auto-spawn, and supports single-ID expire', () => {
    const { db, configRepo, profileRepo, socialPetRepo, worldEvent } = createFixture();
    const cfg = configRepo.getOrCreate('g1');
    configRepo.updateGames('g1', {
      ...cfg.games,
      eventMsgThreshold: 3,
      eventCooldownSec: 60,
      chestShares: 2,
      chestRewardMin: 500,
      chestRewardMax: 500,
      bossBaseHp: 250,
      bossRewardPool: 1000,
    });

    // Auto-spawn disabled when economy module is off
    configRepo.updateModules('g1', { ...cfg.modules, economy: false });
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'c1', 500, () => 0.1)).toBeNull();
    configRepo.updateModules('g1', { ...cfg.modules, economy: true });

    // 3rd message triggers auto spawn chest
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'c1', 1000, () => 0.1)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'c1', 2000, () => 0.1)).toBeNull();
    const chest = worldEvent.tryAutoSpawnOnMessage('g1', 'c1', 3000, () => 0.1);
    expect(chest).not.toBeNull();
    expect(chest?.eventType).toBe('chest');

    if (chest) {
      const c1 = worldEvent.claimChest(chest.id, 'u1', 4000, () => 0.5);
      expect(c1.ok).toBe(true);
      expect(worldEvent.claimChest(chest.id, 'u1', 4100)).toEqual({
        ok: false,
        reason: 'already_claimed',
      });
      const c2 = worldEvent.claimChest(chest.id, 'u2', 4200);
      expect(c2.ok).toBe(true);
      if (c1.ok && c2.ok) {
        expect(c1.amount + c2.amount).toBe(500);
        expect(c2.event.status).toBe('completed');
      }
    }

    // Once eventChannelId is bound, messages from OTHER channels neither count nor spawn
    configRepo.updateGames('g1', {
      ...configRepo.getOrCreate('g1').games,
      eventChannelId: 'ch-game-chat',
    });
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-draw', 100_000, () => 0.9)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-draw', 101_000, () => 0.9)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-draw', 102_000, () => 0.9)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-draw', 103_000, () => 0.9)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-game-chat', 104_000, () => 0.9)).toBeNull();
    expect(worldEvent.tryAutoSpawnOnMessage('g1', 'ch-game-chat', 105_000, () => 0.9)).toBeNull();
    const bossInGameChat = worldEvent.tryAutoSpawnOnMessage('g1', 'ch-game-chat', 106_000, () => 0.9);
    expect(bossInGameChat).not.toBeNull();
    expect(bossInGameChat?.channelId).toBe('ch-game-chat');
    if (bossInGameChat) {
      worldEvent.expireWorldEventIfDue(bossInGameChat.id, 106_000 + 20 * 60_000);
    }
    configRepo.updateGames('g1', {
      ...configRepo.getOrCreate('g1').games,
      eventChannelId: null,
    });

    socialPetRepo.createPet({
      guildId: 'g1',
      ownerId: 'u1',
      speciesKey: 'dino',
      nickname: '满级暴龙',
      rarity: 'SSR',
      hp: 2000,
      atk: 9999,
      spd: 200,
      critRate: 0.2,
      trait: '暴躁',
      isActive: true,
      createdAt: 5000,
    });

    const u1BeforeBoss = profileRepo.getOrCreate('g1', 'u1').coins;
    const boss = worldEvent.spawnBoss('g1', 'c1', 100_000, () => 0.5);
    expect(worldEvent.listActiveWorldEvents('g1')).toHaveLength(1);

    worldEvent.bindWorldEventMessage(boss.id, 'msg-boss-1', 'c-boss-new');
    expect(worldEvent.getWorldEventDetail(boss.id)?.event.channelId).toBe('c-boss-new');

    const heavyMiss = worldEvent.attackBoss(boss.id, 'u2', 'heavy', 101_000, () => 0.1);
    expect(heavyMiss.ok).toBe(true);
    expect(worldEvent.attackBoss(boss.id, 'u2', 'normal', 114_000, () => 0.5)).toMatchObject({
      ok: false,
      reason: 'cooldown',
    });
    expect(worldEvent.attackBoss(boss.id, 'u2', 'normal', 126_000, () => 0.5).ok).toBe(true);

    const hit1 = worldEvent.attackBoss(boss.id, 'u1', 'normal', 103_000, () => 0.5);
    expect(hit1.ok).toBe(true);
    if (hit1.ok) {
      expect(hit1.petBonus).toBe(PET_BOSS_BONUS_CAP);
    }

    const killHit = worldEvent.attackBoss(boss.id, 'u1', 'heavy', 116_000, () => 0.99);
    expect(killHit.ok).toBe(true);
    if (killHit.ok) {
      expect(killHit.killed).toBe(true);
      expect(killHit.rewards.length).toBeGreaterThanOrEqual(1);
      const saved = worldEvent.getWorldEventDetail(boss.id);
      expect(saved?.event.rewardsJson).toBe(JSON.stringify(killHit.rewards));
      expect(profileRepo.getOrCreate('g1', 'u1').coins).toBeGreaterThan(u1BeforeBoss);
    }

    const bossA = worldEvent.spawnBoss('g1', 'c1', 200_000, () => 0.2);
    const bossB = worldEvent.spawnBoss('g1', 'c1', 200_000, () => 0.3);
    expect(worldEvent.listActiveWorldEvents('g1')).toHaveLength(2);
    worldEvent.attackBoss(bossA.id, 'u3', 'normal', 201_000, () => 0.5);

    const expiredA = worldEvent.expireWorldEventIfDue(bossA.id, 200_000 + 11 * 60 * 1000);
    expect(expiredA).not.toBeNull();
    expect(expiredA?.consolations).toHaveLength(1);
    expect(expiredA?.event.rewardsJson).toBe(JSON.stringify(expiredA?.consolations));
    expect(profileRepo.getOrCreate('g1', 'u3').coins).toBeGreaterThanOrEqual(30);
    expect(worldEvent.getWorldEventDetail(bossB.id)?.event.status).toBe('active');

    db.close();
  });
});
