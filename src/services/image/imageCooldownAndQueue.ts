import type { GuildConfig } from '../../config/defaults.js';
import type {
  ImageQueueSnapshot,
  ImageServiceErrorCode,
  QueuedImageJob,
} from './imageTypes.js';

export type ImageGateCheckResult =
  | { ok: true }
  | {
      ok: false;
      errorCode: ImageServiceErrorCode;
      errorMessage: string;
      retryAfterSec?: number;
    };

export interface CooldownCheckResult {
  ok: boolean;
  retryAfterSec?: number;
  prevTimestamp?: number;
}

export class CooldownBucket {
  private readonly lastRunAt = new Map<string, number>();

  constructor(private readonly maxEntriesBeforeSweep = 1000) {}

  private static toKey(guildId: string, userId: string): string {
    return userId ? `${guildId}:${userId}` : guildId;
  }

  get size(): number {
    return this.lastRunAt.size;
  }

  getRemainingSec(
    guildId: string,
    userId: string,
    cooldownSec: number,
    bypass = false,
    nowMs = Date.now(),
  ): number {
    if (bypass) return 0;
    const cooldownMs = Math.max(0, cooldownSec * 1000);
    if (cooldownMs <= 0) return 0;
    const prev = this.lastRunAt.get(CooldownBucket.toKey(guildId, userId));
    if (prev === undefined) return 0;
    const remainingMs = cooldownMs - (nowMs - prev);
    return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
  }

  check(
    guildId: string,
    userId: string,
    cooldownSec: number,
    bypass = false,
    nowMs = Date.now(),
  ): CooldownCheckResult {
    const cooldownMs = Math.max(0, cooldownSec * 1000);
    const prevTimestamp = this.lastRunAt.get(CooldownBucket.toKey(guildId, userId));
    if (!bypass && cooldownMs > 0 && prevTimestamp !== undefined) {
      const elapsed = nowMs - prevTimestamp;
      if (elapsed < cooldownMs) {
        const retryAfterSec = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        return { ok: false, retryAfterSec, prevTimestamp };
      }
    }
    return { ok: true, prevTimestamp };
  }

  mark(guildId: string, userId: string, nowMs = Date.now(), maxTrackMs?: number): void {
    if (maxTrackMs !== undefined && this.lastRunAt.size > this.maxEntriesBeforeSweep) {
      this.sweep(nowMs, maxTrackMs);
    }
    this.lastRunAt.set(CooldownBucket.toKey(guildId, userId), nowMs);
  }

  rollback(
    guildId: string,
    userId: string,
    runTimestamp: number,
    prevTimestamp: number | undefined,
  ): void {
    const key = CooldownBucket.toKey(guildId, userId);
    if (this.lastRunAt.get(key) === runTimestamp) {
      if (prevTimestamp !== undefined) {
        this.lastRunAt.set(key, prevTimestamp);
      } else {
        this.lastRunAt.delete(key);
      }
    }
  }

  sweep(nowMs: number, maxTrackMs: number): number {
    let removed = 0;
    for (const [key, ts] of this.lastRunAt.entries()) {
      if (nowMs - ts >= maxTrackMs) {
        this.lastRunAt.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export class ImageCooldownAndQueue {
  private readonly drawCooldown = new CooldownBucket();
  private readonly selfieCooldown = new CooldownBucket();
  private readonly queue: QueuedImageJob[] = [];
  private activeCount = 0;

  getQueueSnapshot(): ImageQueueSnapshot {
    return { running: this.activeCount, pending: this.queue.length };
  }

  getUserCooldownRemainingSec(
    guildId: string,
    userId: string,
    cooldownSec: number,
    isAdmin = false,
    nowMs = Date.now(),
  ): number {
    return this.drawCooldown.getRemainingSec(guildId, userId, cooldownSec, isAdmin, nowMs);
  }

  checkChannelAllowed(cfg: GuildConfig, channelId: string): ImageGateCheckResult {
    if (!cfg.modules.imageGen) {
      return {
        ok: false,
        errorCode: 'module_disabled',
        errorMessage: '当前服务器已关闭 **AI 绘图** 模块，请联系管理员开启。',
      };
    }
    if (cfg.imageGen.ignoredChannelIds.includes(channelId)) {
      return {
        ok: false,
        errorCode: 'channel_ignored',
        errorMessage: '当前频道已被管理员设置为禁用 AI 生图。',
      };
    }
    if (
      cfg.imageGen.allowedChannelIds.length > 0 &&
      !cfg.imageGen.allowedChannelIds.includes(channelId)
    ) {
      const allowedList = cfg.imageGen.allowedChannelIds.map((id) => `<#${id}>`).join('、');
      return {
        ok: false,
        errorCode: 'channel_not_allowed',
        errorMessage: `当前频道未开放 AI 生图，请前往指定频道使用：${allowedList}`,
      };
    }
    return { ok: true };
  }

  private checkBucket(
    bucket: CooldownBucket,
    cooldownKey: string,
    cooldownSec: number,
    isAdmin: boolean,
    nowMs: number,
    formatMessage: (retryAfterSec: number) => string,
  ): ImageGateCheckResult & { prevTimestamp?: number } {
    const res = bucket.check(cooldownKey, '', cooldownSec, isAdmin, nowMs);
    if (!res.ok) {
      const retryAfterSec = res.retryAfterSec ?? 1;
      return { ok: false, errorCode: 'cooldown', retryAfterSec, errorMessage: formatMessage(retryAfterSec) };
    }
    return { ok: true, prevTimestamp: res.prevTimestamp };
  }

  checkDrawCooldown(
    cooldownKey: string,
    cooldownSec: number,
    isAdmin: boolean,
    nowMs = Date.now(),
  ): ImageGateCheckResult & { prevTimestamp?: number } {
    return this.checkBucket(
      this.drawCooldown,
      cooldownKey,
      cooldownSec,
      isAdmin,
      nowMs,
      (sec) => `画师还在喘气中，请等待 **${sec} 秒**后再试。`,
    );
  }

  checkSelfieCooldown(
    cooldownKey: string,
    cooldownSec: number,
    isAdmin: boolean,
    nowMs = Date.now(),
  ): ImageGateCheckResult & { prevTimestamp?: number } {
    return this.checkBucket(
      this.selfieCooldown,
      cooldownKey,
      cooldownSec,
      isAdmin,
      nowMs,
      (sec) => `相机刚拍完还在冷却中，请等待 **${sec} 秒**后再拍。`,
    );
  }

  checkQueueCapacity(maxConcurrencyRaw: number, maxPendingRaw: number): ImageGateCheckResult {
    const maxConcurrency = Math.max(1, Math.min(5, maxConcurrencyRaw));
    const maxPending = Math.max(1, Math.min(20, maxPendingRaw));
    if (this.activeCount >= maxConcurrency && this.queue.length >= maxPending) {
      return {
        ok: false,
        errorCode: 'queue_full',
        errorMessage: `当前生图排队已满（正在生成 ${this.activeCount} 张 / 排队 ${this.queue.length} 张），请稍后再试。`,
      };
    }
    return { ok: true };
  }

  recordDrawRun(cooldownKey: string, nowMs: number, maxCooldownMs: number): void {
    this.drawCooldown.mark(cooldownKey, '', nowMs, maxCooldownMs);
  }

  rollbackDrawCooldown(cooldownKey: string, runTimestamp: number, prevTimestamp: number | undefined): void {
    this.drawCooldown.rollback(cooldownKey, '', runTimestamp, prevTimestamp);
  }

  recordSelfieRun(cooldownKey: string, nowMs: number, maxCooldownMs: number): void {
    this.selfieCooldown.mark(cooldownKey, '', nowMs, maxCooldownMs);
  }

  rollbackSelfieCooldown(cooldownKey: string, runTimestamp: number, prevTimestamp: number | undefined): void {
    this.selfieCooldown.rollback(cooldownKey, '', runTimestamp, prevTimestamp);
  }

  enqueue(maxConcurrency: number, run: () => Promise<void>): void {
    this.queue.push({ run });
    this.drainQueue(maxConcurrency);
  }

  private drainQueue(maxConcurrency: number): void {
    const limit = Math.max(1, Math.min(5, Math.floor(maxConcurrency)));
    while (this.activeCount < limit && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) continue;
      this.activeCount++;
      void next.run().finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        const latestLimit = Math.max(1, Math.min(5, Math.floor(maxConcurrency)));
        this.drainQueue(latestLimit);
      });
    }
  }
}
