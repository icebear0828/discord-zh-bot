import type { ActionRowBuilder, ButtonBuilder, EmbedBuilder } from 'discord.js';
import { MAX_COIN_AMOUNT, PREDICTION_MAX_BET } from '../../config/economyConstants.js';
import type { AppContext } from '../../core/context.js';
import { MAX_CUSTOM_WAGER_LEN } from '../../services/duelArenaService.js';
import type { BossAttackMode } from '../../services/worldEventService.js';
import { buildNumberBombCard, buildRouletteCard } from '../../ui/chaosMenuBuilder.js';
import { buildRouletteDuelCard, buildRpsDuelCard } from '../../ui/duelArenaBuilder.js';
import { buildDuelMessage } from '../../ui/menuBuilder.js';
import {
  buildPredictionCard,
  buildWorldBossCard,
  buildWorldChestCard,
  formatBossAttackLog,
} from '../../ui/worldEventMenuBuilder.js';
import { checkModuleDisabled } from '../menuHelpers.js';

export type CardPayload = ReturnType<typeof buildPredictionCard>;

export function checkWorldAndEconomyModules(ctx: AppContext, guildId: string): string | null {
  return (
    checkModuleDisabled(ctx, guildId, 'worldEvents', '吃瓜与世界事件') ??
    checkModuleDisabled(ctx, guildId, 'economy', '经济系统')
  );
}

export function checkChaosAndEconomyModules(ctx: AppContext, guildId: string): string | null {
  return (
    checkModuleDisabled(ctx, guildId, 'socialGames', '整蛊与博弈') ??
    checkModuleDisabled(ctx, guildId, 'economy', '经济系统')
  );
}

// ---------------------------------------------------------------------------
// World Events (Chest / Boss / Predictions)
// ---------------------------------------------------------------------------

export type ClaimChestOutcome =
  | {
      ok: true;
      amount: number;
      balance: number;
      eventName: string;
      channelId: string;
      messageId: string | null;
      cardPayload: ReturnType<typeof buildWorldChestCard>;
    }
  | {
      ok: false;
      reason: string;
      errorText: string;
      staleCard?: {
        channelId: string;
        messageId: string | null;
        payload: ReturnType<typeof buildWorldChestCard>;
      };
    };

export function executeClaimWorldChest(
  ctx: AppContext,
  guildId: string,
  eventId: number,
  userId: string,
): ClaimChestOutcome {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.claimChest(eventId, userId);
  if (res.ok) {
    return {
      ok: true,
      amount: res.amount,
      balance: res.balance,
      eventName: res.event.name,
      channelId: res.event.channelId,
      messageId: res.event.messageId,
      cardPayload: buildWorldChestCard(res.event, res.participants, cfg),
    };
  }

  if (res.reason === 'expired') {
    ctx.services.worldEvent.expireWorldEventIfDue(eventId);
  }
  const msgMap: Record<typeof res.reason, string> = {
    not_found: '宝箱不存在。',
    not_chest: '该事件不是宝箱。',
    not_active: '手慢啦，宝箱已经被抢光或已消失！',
    expired: '宝箱时间已到消失了。',
    already_claimed: '你已经抢过这个宝箱啦，机会留给其他人吧！',
  };

  let staleCard:
    | {
        channelId: string;
        messageId: string | null;
        payload: ReturnType<typeof buildWorldChestCard>;
      }
    | undefined;
  if (res.reason === 'expired' || res.reason === 'not_active') {
    const detail = ctx.services.worldEvent.getWorldEventDetail(eventId);
    if (detail && detail.event.status !== 'active') {
      staleCard = {
        channelId: detail.event.channelId,
        messageId: detail.event.messageId,
        payload: buildWorldChestCard(detail.event, detail.participants, cfg),
      };
    }
  }

  return { ok: false, reason: res.reason, errorText: msgMap[res.reason], staleCard };
}

export type AttackBossOutcome =
  | {
      ok: true;
      missed: boolean;
      crit: boolean;
      damage: number;
      killed: boolean;
      mvpBonus: number;
      myDust: number;
      petName: string | null;
      petBonus: number;
      rpgHeroLabel: string | null;
      rpgBonus: number;
      channelId: string;
      messageId: string | null;
      cardPayload: ReturnType<typeof buildWorldBossCard>;
    }
  | {
      ok: false;
      reason: string;
      errorText: string;
      staleCard?: {
        channelId: string;
        messageId: string | null;
        payload: ReturnType<typeof buildWorldBossCard>;
      };
    };

export function executeAttackWorldBoss(
  ctx: AppContext,
  guildId: string,
  eventId: number,
  userId: string,
  mode: BossAttackMode,
): AttackBossOutcome {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.attackBoss(eventId, userId, mode);
  if (!res.ok) {
    if (res.reason === 'expired') {
      ctx.services.worldEvent.expireWorldEventIfDue(eventId);
    }
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到这个世界 Boss。',
      not_boss: '该事件不是世界 Boss。',
      not_active: 'Boss 已经被击败或已撤退啦！',
      expired: '讨伐时间已结束，Boss 已经逃走了！',
      cooldown: `技能冷却中！还需等待 **${res.retryAfterSec ?? 1}** 秒后再出手。`,
    };
    let staleCard:
      | {
          channelId: string;
          messageId: string | null;
          payload: ReturnType<typeof buildWorldBossCard>;
        }
      | undefined;
    if (res.reason === 'expired' || res.reason === 'not_active') {
      const detail = ctx.services.worldEvent.getWorldEventDetail(eventId);
      if (detail && detail.event.status !== 'active') {
        staleCard = {
          channelId: detail.event.channelId,
          messageId: detail.event.messageId,
          payload: buildWorldBossCard(detail.event, detail.participants, cfg),
        };
      }
    }
    return { ok: false, reason: res.reason, errorText: msgMap[res.reason], staleCard };
  }

  const logText = formatBossAttackLog(userId, mode, res, cfg);
  const mvpBonus = Math.floor(res.event.rewardPool * 0.25);
  const myDust = res.rewards.find((r) => r.userId === userId)?.dustAwarded ?? 0;

  return {
    ok: true,
    missed: res.missed,
    crit: res.crit,
    damage: res.damage,
    killed: res.killed,
    mvpBonus,
    myDust,
    petName: res.petName,
    petBonus: res.petBonus,
    rpgHeroLabel: res.rpgHeroLabel,
    rpgBonus: res.rpgBonus,
    channelId: res.event.channelId,
    messageId: res.event.messageId,
    cardPayload: buildWorldBossCard(res.event, res.participants, cfg, logText, res.rewards),
  };
}

export function executeLockPrediction(
  ctx: AppContext,
  guildId: string,
  predId: number,
  actorId: string,
  isAdmin: boolean,
):
  | { ok: true; channelId: string; messageId: string | null; cardPayload: CardPayload }
  | { ok: false; errorText: string } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.lockPrediction(predId, actorId, isAdmin);
  if (!res.ok) {
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到该盘口。',
      no_permission: '只有开盘人或 Bot 管理员才能提前封盘！',
      invalid_status: '当前盘口不是开放状态，无法封盘。',
    };
    return { ok: false, errorText: msgMap[res.reason] };
  }
  return {
    ok: true,
    channelId: res.summary.prediction.channelId,
    messageId: res.summary.prediction.messageId,
    cardPayload: buildPredictionCard(
      res.summary,
      cfg,
      `🔒 已由 <@${actorId}> 封盘，等待宣布胜方结果`,
    ),
  };
}

export function executeCancelPrediction(
  ctx: AppContext,
  guildId: string,
  predId: number,
  actorId: string,
  isAdmin: boolean,
):
  | {
      ok: true;
      refundCount: number;
      channelId: string;
      messageId: string | null;
      cardPayload: CardPayload;
    }
  | { ok: false; errorText: string } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.cancelPrediction(predId, actorId, isAdmin);
  if (!res.ok) {
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到该盘口。',
      no_permission: '只有开盘人或 Bot 管理员才能作废盘口！',
      invalid_status: '该盘口已经结算或已作废。',
    };
    return { ok: false, errorText: msgMap[res.reason] };
  }
  return {
    ok: true,
    refundCount: res.refunds.length,
    channelId: res.summary.prediction.channelId,
    messageId: res.summary.prediction.messageId,
    cardPayload: buildPredictionCard(
      res.summary,
      cfg,
      `❌ 已由 <@${actorId}> 作废，全部 **${res.refunds.length}** 位下注人已全额退币。`,
    ),
  };
}

export function executeSettlePrediction(
  ctx: AppContext,
  guildId: string,
  predId: number,
  actorId: string,
  isAdmin: boolean,
  winningOption: number,
):
  | {
      ok: true;
      note: string;
      winLabel: string;
      channelId: string;
      messageId: string | null;
      cardPayload: CardPayload;
    }
  | { ok: false; errorText: string } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.settlePrediction(predId, actorId, isAdmin, winningOption);
  if (!res.ok) {
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到该盘口。',
      no_permission: '只有开盘人或 Bot 管理员才能公布结果并结算！',
      not_locked: '请先封盘（锁定押注）后再公布胜出结果并结算！',
      invalid_status: '该盘口已结算或已作废。',
      invalid_option: '无效的胜出选项。',
    };
    return { ok: false, errorText: msgMap[res.reason] };
  }
  const winLabel = res.summary.prediction.options[res.winningOption] ?? '';
  const note = res.refundedNoWinner
    ? `🏆 胜方：**${winLabel}**（无人押中，已全额退还全部押注）`
    : `🏆 胜方：**${winLabel}** ｜ 奖池 **${res.totalPool}** ${cfg.currencyName} 已派发给 **${res.payouts.length}** 位赢家！`;
  return {
    ok: true,
    note,
    winLabel,
    channelId: res.summary.prediction.channelId,
    messageId: res.summary.prediction.messageId,
    cardPayload: buildPredictionCard(res.summary, cfg, note),
  };
}

export function executePlacePredictionBet(
  ctx: AppContext,
  guildId: string,
  predId: number,
  userId: string,
  optionIndex: number,
  amount: number,
):
  | {
      ok: true;
      optName: string;
      betAmount: number;
      balance: number;
      channelId: string;
      messageId: string | null;
      cardPayload: CardPayload;
    }
  | {
      ok: false;
      errorText: string;
      staleCard?: { channelId: string; messageId: string | null; payload: CardPayload };
    } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.worldEvent.placeBet({
    predictionId: predId,
    userId,
    optionIndex,
    amount,
  });
  if (!res.ok) {
    let staleCard: { channelId: string; messageId: string | null; payload: CardPayload } | undefined;
    if (res.reason === 'closed' || res.reason === 'not_open') {
      const latest = ctx.services.worldEvent.getPredictionSummary(predId);
      if (latest) {
        staleCard = {
          channelId: latest.prediction.channelId,
          messageId: latest.prediction.messageId,
          payload: buildPredictionCard(latest, cfg),
        };
      }
    }
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到该吃瓜盘口。',
      not_open: '盘口已封盘或已结算，无法继续押注。',
      closed: '盘口已经到封盘时间啦！',
      creator_cannot_bet: '开盘人不能押注自己发起的盘口，以保证公平！',
      invalid_option: '选项无效。',
      invalid_amount: `下注金额必须为 1 ~ ${PREDICTION_MAX_BET.toLocaleString()} ${cfg.currencyName}。`,
      insufficient_funds: `你的口袋现金不足以押注 **${amount}** ${cfg.currencyName}。`,
      deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清逾期欠款前禁止参与吃瓜押注！',
    };
    return { ok: false, errorText: msgMap[res.reason], staleCard };
  }
  const optName = res.summary.prediction.options[optionIndex] ?? '';
  return {
    ok: true,
    optName,
    betAmount: res.betAmount,
    balance: res.balance,
    channelId: res.summary.prediction.channelId,
    messageId: res.summary.prediction.messageId,
    cardPayload: buildPredictionCard(res.summary, cfg),
  };
}

// ---------------------------------------------------------------------------
// Chaos Roulette & Number Bomb
// ---------------------------------------------------------------------------

export function executeJoinRoulette(
  ctx: AppContext,
  guildId: string,
  gameId: number,
  userId: string,
):
  | {
      ok: true;
      entryFee: number;
      balance: number;
      channelId: string;
      messageId: string | null;
      cardPayload: ReturnType<typeof buildRouletteCard>;
    }
  | {
      ok: false;
      errorText: string;
      staleCard?: {
        channelId: string;
        messageId: string | null;
        payload: ReturnType<typeof buildRouletteCard>;
      };
    } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.chaos.joinRoulette(gameId, userId);
  if (res.ok) {
    return {
      ok: true,
      entryFee: res.game.entryFee,
      balance: res.balance,
      channelId: res.game.channelId,
      messageId: res.game.messageId,
      cardPayload: buildRouletteCard(res.game, cfg),
    };
  }
  const latest = ctx.services.chaos.getRoulette(gameId);
  const staleCard =
    latest && latest.status !== 'recruiting'
      ? {
          channelId: latest.channelId,
          messageId: latest.messageId,
          payload: buildRouletteCard(latest, cfg),
        }
      : undefined;
  const msgMap: Record<typeof res.reason, string> = {
    not_found: '找不到这个轮盘房间。',
    not_recruiting: '该轮盘局已经开局或已结束！',
    expired: '该轮盘招募已超时自动解散，已上桌成员的入场费已原路退回。',
    already_joined: '你已经在这桌牌局里啦！',
    room_full: '桌位已满！',
    insufficient_funds: `你的口袋现金不足以支付本桌入场费（${cfg.currencyName}）。`,
    deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清逾期欠款前禁止参加轮盘！',
  };
  return { ok: false, errorText: msgMap[res.reason], staleCard };
}

export function executeRouletteTurnAction(
  ctx: AppContext,
  guildId: string,
  gameId: number,
  actorId: string,
  isAdmin: boolean,
  action: 'leave' | 'start' | 'cancel' | 'fire',
):
  | {
      ok: true;
      cardPayload: ReturnType<typeof buildRouletteCard>;
      followUpInfo?: { title: string; description: string };
    }
  | {
      ok: false;
      errorTitle: string;
      errorText: string;
      staleCard?: ReturnType<typeof buildRouletteCard>;
    } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const getStaleIfNot = (expectedStatus: 'recruiting' | 'playing') => {
    const latest = ctx.services.chaos.getRoulette(gameId);
    return latest && latest.status !== expectedStatus ? buildRouletteCard(latest, cfg) : undefined;
  };

  if (action === 'leave') {
    const res = ctx.services.chaos.leaveRoulette(gameId, actorId);
    if (res.ok) {
      return {
        ok: true,
        cardPayload: buildRouletteCard(res.game, cfg),
        followUpInfo: {
          title: '🚪 已离开牌桌',
          description: res.cancelled
            ? '房主离开已解散房间，全部成员入场费已原路退回。'
            : `已退回你的入场费 **${res.refunded}** ${cfg.currencyName}。`,
        },
      };
    }
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到这个轮盘房间。',
      not_recruiting: '只有招募中的牌局才能退出。',
      expired: '该轮盘招募已超时自动解散，入场费已退回。',
      not_joined: '你并不在这桌招募名单中。',
    };
    return {
      ok: false,
      errorTitle: '❌ 无法退出',
      errorText: msgMap[res.reason],
      staleCard: getStaleIfNot('recruiting'),
    };
  }

  if (action === 'start') {
    const res = ctx.services.chaos.startRoulette(gameId, actorId, isAdmin);
    if (res.ok) return { ok: true, cardPayload: buildRouletteCard(res.game, cfg) };
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到这个轮盘房间。',
      not_recruiting: '该轮盘局已经开局或已结束。',
      expired: '该轮盘招募已超时自动解散，入场费已退回。',
      no_permission: '只有房主或 Bot 管理员才能开局！',
      not_enough_players: '至少需要 2 名玩家上桌才能开局！',
    };
    return {
      ok: false,
      errorTitle: '❌ 无法开局',
      errorText: msgMap[res.reason],
      staleCard: getStaleIfNot('recruiting'),
    };
  }

  if (action === 'cancel') {
    const res = ctx.services.chaos.cancelRoulette(gameId, actorId, isAdmin);
    if (res.ok) return { ok: true, cardPayload: buildRouletteCard(res.game, cfg) };
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到这个轮盘房间。',
      not_recruiting: '只能取消招募中的房间。',
      expired: '该轮盘招募已超时自动解散，入场费已退回。',
      no_permission: '只有房主或 Bot 管理员才能散桌！',
    };
    return {
      ok: false,
      errorTitle: '❌ 无法取消',
      errorText: msgMap[res.reason],
      staleCard: getStaleIfNot('recruiting'),
    };
  }

  const res = ctx.services.chaos.pullTrigger(gameId, actorId);
  if (res.ok) return { ok: true, cardPayload: buildRouletteCard(res.game, cfg) };
  const msgMap: Record<typeof res.reason, string> = {
    not_found: '找不到这个轮盘局。',
    not_playing: '这局轮盘还未开局或已经结束啦！',
    not_your_turn: '还没轮到你扣扳机，请等待当前回合玩家！',
  };
  return {
    ok: false,
    errorTitle: '⏳ 请稍等',
    errorText: msgMap[res.reason],
    staleCard: getStaleIfNot('playing'),
  };
}

export function executeGuessNumberBomb(
  ctx: AppContext,
  guildId: string,
  gameId: number,
  userId: string,
  guess: number,
):
  | {
      ok: true;
      exploded: boolean;
      guess: number;
      penaltyPaid: number;
      minBound: number;
      maxBound: number;
      channelId: string;
      messageId: string | null;
      cardPayload: ReturnType<typeof buildNumberBombCard>;
    }
  | {
      ok: false;
      errorText: string;
      staleCard?: {
        channelId: string;
        messageId: string | null;
        payload: ReturnType<typeof buildNumberBombCard>;
      };
    } {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.chaos.guessNumberBomb(gameId, userId, guess);
  if (!res.ok) {
    let staleCard:
      | {
          channelId: string;
          messageId: string | null;
          payload: ReturnType<typeof buildNumberBombCard>;
        }
      | undefined;
    if (res.reason === 'expired' || res.reason === 'not_open') {
      const latest = ctx.services.chaos.getNumberBomb(gameId);
      if (latest) {
        staleCard = {
          channelId: latest.channelId,
          messageId: latest.messageId,
          payload: buildNumberBombCard(latest, cfg),
        };
      }
    }
    const msgMap: Record<typeof res.reason, string> = {
      not_found: '找不到这颗数字炸弹。',
      not_open: '这颗炸弹已经引爆或拆除了！',
      expired: '这颗炸弹已经超时过期！',
      invalid_guess: `请输入当前区间 **${res.minBound} ~ ${res.maxBound}** 之间的整数！`,
      consecutive_guess: '规则规定不能连续猜两次，等别人先猜一次吧！',
      insufficient_funds: `你的口袋现金不足 **${res.penalty}** ${cfg.currencyName}，无法参与抢猜（防白嫖）！`,
      deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清逾期欠款前禁止参与数字炸弹！',
    };
    return { ok: false, errorText: msgMap[res.reason], staleCard };
  }
  return {
    ok: true,
    exploded: res.exploded,
    guess: res.guess,
    penaltyPaid: res.penaltyPaid,
    minBound: res.game.minBound,
    maxBound: res.game.maxBound,
    channelId: res.game.channelId,
    messageId: res.game.messageId,
    cardPayload: buildNumberBombCard(res.game, cfg, res.payouts),
  };
}

// ---------------------------------------------------------------------------
// Duel Creation & Announcement (RPS / 1v1 Roulette / Dice)
// ---------------------------------------------------------------------------

export type CreateOpenDuelParams =
  | {
      kind: 'dice';
      guildId: string;
      channelId: string;
      challengerId: string;
      opponentId: string;
      bet: number;
    }
  | {
      kind: 'rps';
      guildId: string;
      channelId: string;
      challengerId: string;
      opponentId: string;
      renameHours: number;
      bet: number;
    }
  | {
      kind: 'roulette';
      guildId: string;
      channelId: string;
      challengerId: string;
      opponentId: string;
      bullets: number;
      bet: number;
      renameHours: number;
      timeoutMinutes: number;
      customWager: string;
    };

export interface DuelCardPublicPayload {
  allowedMentions: { users: string[] };
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export type CreateOpenDuelResult =
  | {
      ok: true;
      duelId: string;
      publicPayload: DuelCardPublicPayload;
      bindMessage: (messageId: string) => void;
      rollback: () => void;
    }
  | { ok: false; errorText: string };

export function createAndAnnounceOpenDuel(
  ctx: AppContext,
  params: CreateOpenDuelParams,
): CreateOpenDuelResult {
  const cfg = ctx.repos.guildConfig.getOrCreate(params.guildId).economy;

  if (params.kind === 'dice') {
    const res = ctx.services.multiplayer.createDuel(
      params.guildId,
      params.channelId,
      params.challengerId,
      params.opponentId,
      params.bet,
    );
    if (!res.ok) {
      const msgMap: Record<typeof res.reason, string> = {
        self_target: '不能向自己发起决斗！',
        invalid_bet: `赌注必须在 1 ~ ${MAX_COIN_AMOUNT.toLocaleString()} 之间。`,
        insufficient_funds: `你的口袋现金不足以支付 **${params.bet}** ${cfg.currencyName} 赌注。`,
        deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清欠款前禁止参与带赌注决斗！',
      };
      return { ok: false, errorText: msgMap[res.reason] };
    }
    return {
      ok: true,
      duelId: res.duel.id,
      publicPayload: {
        allowedMentions: { users: [params.opponentId] },
        content: `⚔️ <@${params.opponentId}>，你收到了一条骰子决斗挑战！`,
        ...buildDuelMessage(res.duel, cfg),
      },
      bindMessage: (msgId) => ctx.services.multiplayer.bindDuelMessage(res.duel.id, msgId),
      rollback: () => ctx.services.multiplayer.declineDuel(res.duel.id, params.challengerId),
    };
  }

  const arena = ctx.services.duelArena;
  if (params.kind === 'rps') {
    const res = arena.createRpsDuel({
      guildId: params.guildId,
      channelId: params.channelId,
      challengerId: params.challengerId,
      opponentId: params.opponentId,
      renameHours: params.renameHours,
      bet: params.bet,
    });
    if (!res.ok) {
      const msgMap: Record<typeof res.reason, string> = {
        self_target: '不能向自己发起决斗！',
        invalid_bet: `附加赌注必须在 0 ~ ${MAX_COIN_AMOUNT.toLocaleString()} 之间。`,
        invalid_rename_hours: '改名时长仅支持 1 / 6 / 24 小时。',
        insufficient_funds: `你的口袋现金不足以支付 **${params.bet}** ${cfg.currencyName} 赌注。`,
        deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清欠款前禁止发起带赌注决斗！',
      };
      return { ok: false, errorText: msgMap[res.reason] };
    }
    return {
      ok: true,
      duelId: res.duel.id,
      publicPayload: {
        allowedMentions: { users: [params.opponentId] },
        content: `✊✌️🖐️ <@${params.opponentId}>，你收到了一条石头剪刀布 Bo5 决斗挑战！`,
        ...buildRpsDuelCard(res.duel, cfg),
      },
      bindMessage: (msgId) => arena.bindRpsMessage(res.duel.id, msgId),
      rollback: () => arena.declineRpsDuel(res.duel.id, params.challengerId),
    };
  }

  const res = arena.createRouletteDuel({
    guildId: params.guildId,
    channelId: params.channelId,
    challengerId: params.challengerId,
    opponentId: params.opponentId,
    bullets: params.bullets,
    bet: params.bet,
    renameHours: params.renameHours,
    timeoutMinutes: params.timeoutMinutes,
    customWager: params.customWager,
  });
  if (!res.ok) {
    const msgMap: Record<typeof res.reason, string> = {
      self_target: '不能向自己发起 1v1 俄罗斯轮盘！',
      invalid_bullets: '实弹数必须为 1~3 发。',
      invalid_bet: `赌注必须在 0 ~ ${MAX_COIN_AMOUNT.toLocaleString()} 之间。`,
      invalid_rename_hours: '改名时长仅支持 0/1/6/24 小时。',
      invalid_timeout_minutes: '禁言时长仅支持 0/5/10/30 分钟。',
      invalid_custom_wager: `文字赌约不得超过 ${MAX_CUSTOM_WAGER_LEN} 字。`,
      no_stake: `请至少选择一项赌注（${cfg.currencyName}、改名时长、禁言时长或文字赌约）！`,
      insufficient_funds: `你的口袋现金不足以支付 **${params.bet}** ${cfg.currencyName} 赌注。`,
      deadbeat_blocked: '你当前有逾期未还贷款，已被列入失信名单，还清欠款前禁止发起带赌注轮盘！',
    };
    return { ok: false, errorText: msgMap[res.reason] };
  }
  return {
    ok: true,
    duelId: res.duel.id,
    publicPayload: {
      allowedMentions: { users: [params.opponentId] },
      content: `🔫 <@${params.opponentId}>，你收到了一条 1v1 俄罗斯轮盘生死赌局挑战！`,
      ...buildRouletteDuelCard(res.duel, cfg),
    },
    bindMessage: (msgId) => arena.bindRouletteDuelMessage(res.duel.id, msgId),
    rollback: () => arena.declineRouletteDuel(res.duel.id, params.challengerId),
  };
}
