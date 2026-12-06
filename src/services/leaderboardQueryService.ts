import type { InviteRepo } from '../db/repositories/inviteRepo.js';
import type { ProfileRepo } from '../db/repositories/profileRepo.js';
import type { CreditLoanService } from './creditLoanService.js';
import type { RpgService } from './rpgService.js';

export type LeaderboardType =
  | 'xp'
  | 'coins'
  | 'invites'
  | 'stat'
  | 'credit'
  | 'deadbeat'
  | 'hustle'
  | 'gambling_profit'
  | 'gambling_loss'
  | 'rpg';

export interface LeaderboardEntry {
  userId: string;
  primaryValue: number;
  secondaryValue: number;
  equippedTitle: string | null;
  totalWon?: number;
  totalLost?: number;
}

export interface LeaderboardPage {
  type: LeaderboardType;
  page: number;
  totalPages: number;
  totalItems: number;
  items: LeaderboardEntry[];
}

export class LeaderboardQueryService {
  constructor(
    private readonly profileRepo: ProfileRepo,
    private readonly inviteRepo: InviteRepo,
    private readonly creditLoanService?: CreditLoanService,
    private readonly rpgService?: RpgService,
  ) {}

  getLeaderboard(
    guildId: string,
    type: LeaderboardType,
    page = 1,
    pageSize = 10,
  ): LeaderboardPage {
    const safePage = Math.max(1, page);
    const offset = (safePage - 1) * pageSize;

    if (type === 'invites') {
      const res = this.inviteRepo.listLeaderboard(guildId, pageSize, offset);
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.inviterId,
          primaryValue: row.inviteCount,
          secondaryValue: 0,
          equippedTitle: null,
        })),
      };
    }

    if (type === 'credit') {
      const res = this.creditLoanService?.getCreditLeaderboard(guildId, pageSize, offset) ?? {
        items: [],
        total: 0,
      };
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.userId,
          primaryValue: row.score,
          secondaryValue: 0,
          equippedTitle: null,
        })),
      };
    }

    if (type === 'deadbeat') {
      const res = this.creditLoanService?.getDeadbeatLeaderboard(guildId, pageSize, offset) ?? {
        items: [],
        total: 0,
      };
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.userId,
          primaryValue: row.totalOverdueDebt,
          secondaryValue: row.score,
          equippedTitle: null,
        })),
      };
    }

    if (type === 'hustle') {
      const res = this.creditLoanService?.getHustleLeaderboard(guildId, pageSize, offset) ?? {
        items: [],
        total: 0,
      };
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.userId,
          primaryValue: row.totalEarned,
          secondaryValue: row.totalCount,
          equippedTitle: null,
        })),
      };
    }

    if (type === 'gambling_profit' || type === 'gambling_loss') {
      const sort = type === 'gambling_profit' ? 'profit' : 'loss';
      const res = this.creditLoanService?.getGamblingLeaderboard(
        guildId,
        sort,
        pageSize,
        offset,
      ) ?? { items: [], total: 0 };
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.userId,
          primaryValue: row.netProfit,
          secondaryValue: row.gamesPlayed,
          equippedTitle: null,
          totalWon: row.totalWon,
          totalLost: row.totalLost,
        })),
      };
    }

    if (type === 'rpg') {
      const res = this.rpgService?.getLeaderboard(guildId, pageSize, offset) ?? {
        items: [],
        total: 0,
      };
      const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
      return {
        type,
        page: Math.min(safePage, totalPages),
        totalPages,
        totalItems: res.total,
        items: res.items.map((row) => ({
          userId: row.userId,
          primaryValue: row.level,
          secondaryValue: row.totalBreakthroughs,
          equippedTitle: null,
        })),
      };
    }

    const res =
      type === 'coins'
        ? this.profileRepo.listLeaderboardByCoins(guildId, pageSize, offset)
        : type === 'stat'
          ? this.profileRepo.listLeaderboardByStat(guildId, pageSize, offset)
          : this.profileRepo.listLeaderboardByXp(guildId, pageSize, offset);

    const totalPages = Math.max(1, Math.ceil(res.total / pageSize));
    return {
      type,
      page: Math.min(safePage, totalPages),
      totalPages,
      totalItems: res.total,
      items: res.items.map((p) => ({
        userId: p.userId,
        primaryValue:
          type === 'coins'
            ? p.coins + p.bankCoins
            : type === 'stat'
              ? p.statValue
              : p.xp,
        secondaryValue: type === 'coins' ? p.bankCoins : p.level,
        equippedTitle: p.equippedTitle,
      })),
    };
  }
}
