import type Database from 'better-sqlite3';
import type { FunRepo, FortuneRecord } from '../db/repositories/funRepo.js';
import type { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import type { ProfileRepo } from '../db/repositories/profileRepo.js';
import { formatDateKeyInTz, pickFrom } from '../utils/common.js';
import type { CreditLoanService } from './creditLoanService.js';

export type InteractionAction = 'pat' | 'hug' | 'cuddle' | 'poke' | 'feed' | 'snowball';

export interface FortuneDrawResult {
  alreadyDrawn: boolean;
  record: FortuneRecord;
  balance: number;
  garnished?: number;
}

interface InteractionResult {
  action: InteractionAction;
  label: string;
  emoji: string;
  verbPhrase: string;
  count: number;
}

const LEGACY_DAILY_BASE = 200;

const LUCK_TIERS: ReadonlyArray<{ tier: string; minBonus: number; maxBonus: number }> = [
  { tier: '大吉', minBonus: 60, maxBonus: 80 },
  { tier: '中吉', minBonus: 45, maxBonus: 65 },
  { tier: '小吉', minBonus: 30, maxBonus: 50 },
  { tier: '吉', minBonus: 25, maxBonus: 40 },
  { tier: '末吉', minBonus: 15, maxBonus: 30 },
  { tier: '小凶', minBonus: 10, maxBonus: 20 },
];

const GOOD_FOR_LIST = [
  '语音吹水',
  '尝试抽奖',
  '买经验卡冲榜',
  '给好友转账',
  '水群聊到热度 2x',
  '玩一局二十一点',
  '领取每日签到',
];

const AVOID_LIST = [
  '强行打劫榜一大佬',
  '梭哈老虎机',
  '熬夜掉头发',
  '在禁经验频道水字数',
  '忘记领签到断连击',
  '冲动买空商店',
];

const ACTION_META: Record<
  InteractionAction,
  { label: string; emoji: string; verbPhrase: string }
> = {
  pat: { label: '摸头', emoji: '🫂', verbPhrase: '轻轻摸了摸' },
  hug: { label: '抱抱', emoji: '🤗', verbPhrase: '给了大大的拥抱' },
  cuddle: { label: '贴贴', emoji: '🥰', verbPhrase: '开心贴贴了' },
  poke: { label: '戳一戳', emoji: '👉', verbPhrase: '调皮地戳了戳' },
  feed: { label: '投喂', emoji: '🍰', verbPhrase: '投喂了一块小蛋糕给' },
  snowball: { label: '丢雪球', emoji: '❄️', verbPhrase: '朝其丢了一颗雪球' },
};

export class FunService {
  constructor(
    private readonly db: Database.Database,
    private readonly profileRepo: ProfileRepo,
    private readonly funRepo: FunRepo,
    private readonly timezone = 'Asia/Shanghai',
    private readonly configRepo?: GuildConfigRepo,
    private readonly creditLoanService?: CreditLoanService,
  ) {}

  drawDailyFortune(
    guildId: string,
    userId: string,
    nowMs = Date.now(),
    rng: () => number = Math.random,
  ): FortuneDrawResult {
    const dateKey = formatDateKeyInTz(nowMs, this.timezone);
    const dailyBase = this.configRepo
      ? Math.max(0, this.configRepo.getOrCreate(guildId).economy.dailyBase)
      : LEGACY_DAILY_BASE;
    const scale = dailyBase > 0 ? Math.max(0.25, dailyBase / LEGACY_DAILY_BASE) : 1;

    return this.db.transaction((): FortuneDrawResult => {
      const existing = this.funRepo.getFortune(guildId, userId, dateKey);
      if (existing) {
        const balance = this.profileRepo.getOrCreate(guildId, userId).coins;
        return { alreadyDrawn: true, record: existing, balance };
      }

      const tierInfo = pickFrom(LUCK_TIERS, rng);
      const goodFor = pickFrom(GOOD_FOR_LIST, rng);
      const avoid = pickFrom(AVOID_LIST, rng);
      const luckyNumber = 1 + Math.min(98, Math.floor(rng() * 99));
      const minBonus = Math.max(1, Math.round(tierInfo.minBonus * scale));
      const maxBonus = Math.max(minBonus, Math.round(tierInfo.maxBonus * scale));
      const bonusCoins = minBonus + Math.floor(rng() * (maxBonus - minBonus + 1));

      const record: FortuneRecord = {
        guildId,
        userId,
        dateKey,
        luckTier: tierInfo.tier,
        goodFor,
        avoid,
        luckyNumber,
        bonusCoins,
        createdAt: nowMs,
      };

      let garnished = 0;
      let netBonus = bonusCoins;
      if (this.creditLoanService && bonusCoins > 0) {
        const garnishRes = this.creditLoanService.garnishIncomingCoins(
          guildId,
          userId,
          bonusCoins,
          'fortune',
          nowMs,
        );
        garnished = garnishRes.garnished;
        netBonus = garnishRes.netAmount;
      }

      this.funRepo.saveFortune(record);
      const updated =
        netBonus > 0
          ? this.profileRepo.addCoins(guildId, userId, netBonus)
          : this.profileRepo.getOrCreate(guildId, userId);

      return {
        alreadyDrawn: false,
        record,
        balance: updated.coins,
        ...(this.creditLoanService ? { garnished } : {}),
      };
    })();
  }

  performInteraction(
    guildId: string,
    actorId: string,
    targetId: string,
    action: InteractionAction,
  ): InteractionResult {
    const count = this.funRepo.incrementInteraction(guildId, actorId, targetId, action);
    const meta = ACTION_META[action];
    return {
      action,
      label: meta.label,
      emoji: meta.emoji,
      verbPhrase: meta.verbPhrase,
      count,
    };
  }
}
