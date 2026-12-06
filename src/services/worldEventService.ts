import type Database from 'better-sqlite3';
import type { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import type { ProfileRepo } from '../db/repositories/profileRepo.js';
import type { SocialPetRepo } from '../db/repositories/socialPetRepo.js';
import type {
  WorldEvent,
  WorldEventParticipant,
  WorldEventRepo,
} from '../db/repositories/worldEventRepo.js';
import type { CreditLoanService } from './creditLoanService.js';
import {
  attackBossOp,
  claimChestOp,
  expireDueWorldEventsOp,
  expireWorldEventIfDueOp,
  spawnBossOp,
  spawnChestOp,
  tryAutoSpawnOnMessageOp,
} from './worldEvent/worldChestAndBossOps.js';
import type {
  AttackBossResult,
  BossAttackMode,
  ClaimChestResult,
  ExpiredWorldEventResult,
  RpgWorldBossBridge,
  WorldEventOpsDeps,
  WorldEventRuntimeState,
} from './worldEvent/worldEventTypesAndCatalog.js';

export {
  RPG_BOSS_HEAVY_BONUS_CAP,
  RPG_BOSS_NORMAL_BONUS_CAP,
  type BossAttackMode,
  type BossRewardEntry,
  type RpgWorldBossBonus,
  type RpgWorldBossBridge,
} from './worldEvent/worldEventTypesAndCatalog.js';

export class WorldEventService {
  private readonly state: WorldEventRuntimeState;
  private readonly deps: WorldEventOpsDeps;

  constructor(
    db: Database.Database,
    configRepo: GuildConfigRepo,
    profileRepo: ProfileRepo,
    private readonly worldEventRepo: WorldEventRepo,
    socialPetRepo?: SocialPetRepo,
    creditLoanService?: CreditLoanService,
    rpgBridge?: RpgWorldBossBridge,
  ) {
    this.deps = {
      db,
      configRepo,
      profileRepo,
      worldEventRepo,
      socialPetRepo,
      creditLoanService,
    };
    this.state = {
      guildMsgCounts: new Map<string, number>(),
      lastAutoEventAt: new Map<string, number>(),
      rpgBridge,
    };
  }

  setRpgBridge(bridge: RpgWorldBossBridge | undefined): void {
    this.state.rpgBridge = bridge;
  }

  listActiveWorldEvents(guildId: string, limit?: number): WorldEvent[] {
    return this.worldEventRepo.listActiveWorldEvents(guildId, limit);
  }

  getWorldEventDetail(eventId: number): {
    event: WorldEvent;
    participants: WorldEventParticipant[];
  } | null {
    const event = this.worldEventRepo.getWorldEventById(eventId);
    if (!event) return null;
    const participants = this.worldEventRepo.listParticipants(eventId);
    return { event, participants };
  }

  listRecentWorldEvents(guildId: string, limit = 5): WorldEvent[] {
    return this.worldEventRepo.listRecentWorldEvents(guildId, limit);
  }

  tryAutoSpawnOnMessage(
    guildId: string,
    fallbackChannelId: string,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): WorldEvent | null {
    return tryAutoSpawnOnMessageOp(this.deps, this.state, guildId, fallbackChannelId, nowMs, rng);
  }

  spawnChest(
    guildId: string,
    channelId: string,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): WorldEvent {
    return spawnChestOp(this.deps, this.state, guildId, channelId, nowMs, rng);
  }

  spawnBoss(
    guildId: string,
    channelId: string,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): WorldEvent {
    return spawnBossOp(this.deps, this.state, guildId, channelId, nowMs, rng);
  }

  bindWorldEventMessage(eventId: number, messageId: string, channelId?: string): void {
    this.worldEventRepo.bindWorldEventMessage(eventId, messageId, channelId);
  }

  claimChest(
    eventId: number,
    userId: string,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): ClaimChestResult {
    return claimChestOp(this.deps, eventId, userId, nowMs, rng);
  }

  attackBoss(
    eventId: number,
    userId: string,
    mode: BossAttackMode,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): AttackBossResult {
    return attackBossOp(this.deps, this.state, eventId, userId, mode, nowMs, rng);
  }

  expireWorldEventIfDue(eventId: number, nowMs = Date.now()): ExpiredWorldEventResult | null {
    return expireWorldEventIfDueOp(this.deps, eventId, nowMs);
  }

  expireDueWorldEvents(nowMs = Date.now()): ExpiredWorldEventResult[] {
    return expireDueWorldEventsOp(this.deps, nowMs);
  }
}
