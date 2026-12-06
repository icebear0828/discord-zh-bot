import { EmbedBuilder, type MessageCreateOptions } from 'discord.js';
import type { EconomyConfig, GuildConfig } from '../config/defaults.js';
import {
  BANK_ROB_ATTACKER_MIN_ASSETS,
  BANK_ROB_TARGET_MIN,
  MAX_SOLO_GAMBLE_BET,
  ROB_ATTACKER_MIN_ASSETS,
  ROB_TARGET_MIN_COINS,
} from '../config/economyConstants.js';
import {
  evaluateHand,
  formatHand,
  type BlackjackGame,
  type Card,
} from '../services/blackjackService.js';
import type {
  BankInterestResult,
  BankRobResult,
  BankTransferResult,
  DailyResult,
  DiceChoice,
  DiceResult,
  RobResult,
  RobTargetHints,
  SlotsResult,
  WorkResult,
} from '../services/economyService.js';
import type { FortuneDrawResult } from '../services/funService.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import {
  COLORS,
  createErrorEmbed,
  createInfoEmbed,
  createSuccessEmbed,
  formatDurationZh,
} from './embeds.js';
import type { MenuFeedback } from './menuShared.js';

export type EconomyDisplayConfig = Pick<EconomyConfig, 'currencyName' | 'currencyEmoji'>;

export function truncateDescriptionLines(
  lines: readonly string[],
  separator: string,
  footer = '',
  maxLen = 4096,
): string {
  const safeFooter = footer.length > 0 ? footer : '';
  const suffixReserve = 40 + safeFooter.length;
  const budget = Math.max(64, maxLen - suffixReserve);
  const included: string[] = [];
  let used = 0;

  for (const line of lines) {
    const addition = included.length === 0 ? line.length : separator.length + line.length;
    if (used + addition > budget) {
      break;
    }
    included.push(line);
    used += addition;
  }

  const omitted = lines.length - included.length;
  let body = included.join(separator);
  if (omitted > 0) {
    const omittedNotice = `\n…（其余 ${omitted} 项已省略）`;
    body = `${body}${omittedNotice}`;
  }
  const combined = safeFooter ? `${body}${safeFooter}` : body;
  if (combined.length <= maxLen) {
    return combined;
  }
  return `${combined.slice(0, Math.max(0, maxLen - 1))}…`;
}

export function formatWorkResultEmbed(
  res: Extract<WorkResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  const lines = [
    `你${res.story}，赚取了 ${cfg.currencyEmoji} **+${res.reward}** ${cfg.currencyName}！`,
    ...(res.cursed ? ['😈 **衰神符生效！** 本次打工收益减半（已消耗 1 次诅咒）。'] : []),
    `当前钱包余额：**${res.balance}** ${cfg.currencyName}`,
  ];
  const embed = res.cursed
    ? new EmbedBuilder()
        .setColor(COLORS.WARNING)
        .setTitle('💼 打工完成（衰神附体）')
        .setDescription(lines.join('\n'))
        .setTimestamp()
    : createSuccessEmbed('💼 打工完成！', lines.join('\n'));
  return embed;
}

export function formatPocketRobError(
  reason: string,
  targetId: string,
  cfg: EconomyDisplayConfig,
  retryAfterSec = 0,
): string {
  switch (reason) {
    case 'self_target':
      return '不能打劫自己！';
    case 'cooldown':
      return `打劫冷却中，请等待 **${formatDurationZh(retryAfterSec * 1000)}**。`;
    case 'target_shielded':
      return `<@${targetId}> 刚被光顾过，护盾剩余 **${formatDurationZh(retryAfterSec * 1000)}**。`;
    case 'target_too_poor':
      return `<@${targetId}> 钱包太干净了（口袋现金不足 **${ROB_TARGET_MIN_COINS}** ${cfg.currencyName}），放过 TA 吧。`;
    case 'attacker_too_poor':
      return `你的总资产（现金+银行）不足 **${ROB_ATTACKER_MIN_ASSETS}** ${cfg.currencyName}，空口袋无法白嫖打劫！`;
    default:
      return '当前无法执行打劫，请稍后再试。';
  }
}

export function formatBankRobError(
  reason: string,
  targetId: string,
  cfg: EconomyDisplayConfig,
  retryAfterSec = 0,
): string {
  switch (reason) {
    case 'self_target':
      return '不能抢自己的银行金库！';
    case 'cooldown':
      return `打劫冷却中，请等待 **${formatDurationZh(retryAfterSec * 1000)}**。`;
    case 'target_shielded':
      return `<@${targetId}> 刚被光顾过，护盾剩余 **${formatDurationZh(retryAfterSec * 1000)}**。`;
    case 'target_bank_too_poor':
      return `<@${targetId}> 银行金库存款不足 **${BANK_ROB_TARGET_MIN}** ${cfg.currencyName}，不值得动手。`;
    case 'attacker_too_poor':
      return `你的总资产（现金+银行）不足 **${BANK_ROB_ATTACKER_MIN_ASSETS}** ${cfg.currencyName}，无法发起强抢银行金库！`;
    default:
      return '当前无法执行劫金库，请稍后再试。';
  }
}

interface RobTargetUserLike {
  username?: string | null;
  displayName?: string | null;
  globalName?: string | null;
}

interface RobTargetMemberLike {
  displayName?: string | null;
  nickname?: string | null;
  permissions?: {
    has?: (bit: bigint) => boolean;
  };
  roles?: {
    cache?: {
      keys?: () => Iterable<string>;
      values?: () => Iterable<{ name?: string | null }>;
    };
  };
}

export function checkRobTargetIsAdmin(
  targetId: string,
  member: RobTargetMemberLike | null | undefined,
  guildCfg: Pick<GuildConfig, 'adminRoleIds' | 'adminUserIds'>,
  guildOwnerId?: string | null,
): boolean {
  if (Boolean(guildOwnerId) && guildOwnerId === targetId) {
    return true;
  }
  return isMemberBotAdmin(member, guildCfg, targetId);
}

export function buildRobTargetHints(
  user?: RobTargetUserLike | null,
  member?: RobTargetMemberLike | null,
  isAdmin?: boolean,
): RobTargetHints {
  const displayNames: string[] = [];
  const pushUnique = (list: string[], value: string | null | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !list.includes(trimmed)) {
      list.push(trimmed);
    }
  };
  pushUnique(displayNames, user?.displayName);
  pushUnique(displayNames, user?.username);
  pushUnique(displayNames, user?.globalName);
  pushUnique(displayNames, member?.displayName);
  pushUnique(displayNames, member?.nickname);

  const roleNames: string[] = [];
  if (member?.roles?.cache?.values) {
    for (const role of member.roles.cache.values()) {
      pushUnique(roleNames, role?.name);
    }
  }
  return {
    displayNames,
    roleNames,
    ...(isAdmin !== undefined ? { isAdmin } : {}),
  };
}

export function formatRobFineDetail(
  fineFromPocket: number,
  fineFromBank: number,
  isBank: boolean,
): string {
  if (fineFromBank <= 0) return '';
  const verb = isBank ? '划扣' : '联动划扣';
  return `（扣口袋现金 **${fineFromPocket}** + ${verb}银行存款 **${fineFromBank}**）`;
}

interface RobResultEmbedInput {
  isBank: boolean;
  targetId: string;
  cfg: EconomyDisplayConfig;
  success: boolean;
  amount: number;
  usedLockpick?: boolean;
  bountyClaimed?: number;
  trapped?: boolean;
  easterEggTriggered?: boolean;
  easterEggStory?: string;
  attackerBalance: number;
  attackerBankBalance?: number;
  targetBalance: number;
  fineFromPocket: number;
  fineFromBank: number;
}

function formatRobResultEmbedShared(inp: RobResultEmbedInput): EmbedBuilder {
  const { isBank, targetId, cfg, success, amount, usedLockpick, bountyClaimed, trapped, easterEggTriggered, easterEggStory, attackerBalance, attackerBankBalance, targetBalance, fineFromPocket, fineFromBank } = inp;
  const bountyLine =
    bountyClaimed && bountyClaimed > 0
      ? [`🎯 **通缉令兑现**：额外独吞赏金 **+${bountyClaimed}** ${cfg.currencyName}！`]
      : [];
  const lockTag = usedLockpick ? '（🗝️ 万能撬锁生效）' : '';

  if (success) {
    const lines = [
      isBank
        ? `你${lockTag}突破安保从 <@${targetId}> 的银行金库撬走了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`
        : `你${lockTag}成功从 <@${targetId}> 兜里顺走了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`,
      ...bountyLine,
      isBank
        ? `你的现金：**${attackerBalance}**（银行 **${attackerBankBalance ?? 0}**）｜ 对方金库剩余：**${targetBalance}** ｜ 已触发防盗护盾。`
        : `你的现金：**${attackerBalance}** ${cfg.currencyName} ｜ 对方剩余现金：**${targetBalance}** ｜ 对方已开启防盗护盾。`,
    ];
    return createSuccessEmbed(isBank ? '🏦 银行金库劫案得手！' : '🥷 打劫得手！', lines.join('\n'));
  }

  const fineDetail = formatRobFineDetail(fineFromPocket, fineFromBank, isBank);
  const bankSuffix =
    typeof attackerBankBalance === 'number' && (isBank || fineFromBank > 0 || easterEggTriggered)
      ? `（银行 **${attackerBankBalance}**）`
      : '';
  const selfBalance = isBank
    ? `你的当前现金：**${attackerBalance}**${bankSuffix}`
    : `你的当前现金：**${attackerBalance}** ${cfg.currencyName}${bankSuffix}`;

  if (easterEggTriggered) {
    const fallback = isBank
      ? `🚨 潜入金库失手！你强抢 <@${targetId}> 的银行金库时翻车被捕，重罚赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`
      : `🚨 失手了！你企图打劫 <@${targetId}> 时翻车被抓，向对方赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`;
    const targetSide = isBank
      ? `对方当前金库：**${targetBalance}** ${cfg.currencyName}`
      : `对方当前现金：**${targetBalance}** ${cfg.currencyName}`;
    return createErrorEmbed(
      isBank ? '🚨 抢银行金库翻车被捕！' : '🚨 打劫翻车被抓现行！',
      [
        easterEggStory ?? fallback,
        ...(fineDetail ? [`💸 赔款明细：${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}`] : []),
        `${selfBalance} ｜ ${targetSide}`,
      ].join('\n'),
    );
  }

  const failLine = isBank
    ? trapped
      ? `潜入金库一脚踩中 <@${targetId}> 预设的【🪤 防盗捕兽夹】！重罚赔偿 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`
      : `潜入金库失手！你向 <@${targetId}> 重罚赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}。`
    : trapped
      ? `踩雷了！你一脚踩中 <@${targetId}> 预设的【🪤 防盗捕兽夹】，被反抓重罚赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`
      : `失手了！你向 <@${targetId}> 赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName} 精神损失费${fineDetail}。`;
  return createErrorEmbed(
    isBank
      ? trapped ? '🪤 金库捕兽夹重创劫匪！' : '🚨 抢银行金库翻车被捕！'
      : trapped ? '🪤 踩中捕兽夹！打劫反被重罚！' : '🚨 打劫翻车被抓现行！',
    [failLine, ...(usedLockpick ? ['🗝️ 本次行动已消耗【万能撬锁】。'] : []), selfBalance].join('\n'),
  );
}

export function formatPocketRobResultEmbed(
  res: Extract<RobResult, { ok: true }>,
  targetId: string,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  return formatRobResultEmbedShared({
    isBank: false,
    targetId,
    cfg,
    ...res,
    fineFromPocket: res.fineFromPocket ?? res.amount,
    fineFromBank: res.fineFromBank ?? 0,
  });
}

export function formatBankRobResultEmbed(
  res: Extract<BankRobResult, { ok: true }>,
  targetId: string,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  return formatRobResultEmbedShared({
    isBank: true,
    targetId,
    cfg,
    ...res,
    targetBalance: res.targetBankBalance,
    fineFromPocket: res.fineFromPocket,
    fineFromBank: res.fineFromBank,
  });
}

export function formatBlackjackDealerHand(
  dealerHand: readonly Card[],
  finished: boolean,
): string {
  if (!finished) {
    const hiddenCards = Array.from({ length: Math.max(2, dealerHand.length) }, () => '`🂠`').join(
      ' ',
    );
    return `${hiddenCards}（结算前隐藏）`;
  }
  const dealerEval = evaluateHand(dealerHand);
  return `${formatHand(dealerHand)}（总计 **${dealerEval.total}** 点）`;
}

export function buildBlackjackPublicReportEmbed(params: {
  playerId: string;
  playerDisplayName: string;
  playerAvatarUrl?: string;
  game: BlackjackGame;
  cfg: EconomyDisplayConfig;
}): EmbedBuilder {
  const { playerId, playerDisplayName, playerAvatarUrl, game, cfg } = params;
  const playerEval = evaluateHand(game.playerHand);
  const dealerEval = evaluateHand(game.dealerHand);
  const net = game.payout - game.bet;
  const netText = net > 0 ? `+${net}` : `${net}`;

  const headlineMap: Record<BlackjackGame['status'], string> = {
    playing: '对局进行中',
    player_blackjack: '🎉 天胡 Blackjack！',
    player_bust: '💥 玩家爆牌落败',
    dealer_bust: '🎉 庄家爆牌，玩家胜出！',
    player_win: '🎉 玩家点数胜出！',
    dealer_win: '😔 庄家点数胜出',
    push: '🤝 双方平局退注',
  };

  const color =
    net > 0 ? COLORS.SUCCESS : net === 0 ? COLORS.WARNING : COLORS.ERROR;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`🃏 二十一点战报 — ${headlineMap[game.status]}`)
    .setDescription(`玩家：<@${playerId}>（**${playerDisplayName}**）`)
    .addFields(
      {
        name: '🧑 玩家手牌',
        value: `${formatHand(game.playerHand)}（**${playerEval.total}** 点）`,
        inline: true,
      },
      {
        name: '🎩 庄家手牌',
        value: `${formatHand(game.dealerHand)}（**${dealerEval.total}** 点）`,
        inline: true,
      },
      {
        name: '💰 结算明细',
        value: `下注 **${game.bet}** ｜ 返还 ${cfg.currencyEmoji} **${game.payout}** ｜ 净盈亏 **${netText}** ${cfg.currencyName}`,
      },
    )
    .setTimestamp();

  if (playerAvatarUrl) {
    embed.setThumbnail(playerAvatarUrl);
  }
  return embed;
}

export function formatSoloBetError(
  reason: string,
  bet: number,
  currencyName: string,
): string {
  if (reason === 'insufficient_funds') {
    return `你的 ${currencyName} 不足以支付 **${bet}** 下注。`;
  }
  if (reason === 'bet_too_large') {
    return `单局最高下注上限为 **${MAX_SOLO_GAMBLE_BET.toLocaleString()}** ${currencyName}。`;
  }
  if (reason === 'deadbeat_blocked') {
    return '你当前有逾期未还贷款，已被列入失信名单，还清逾期欠款前禁止参与博弈！';
  }
  return '下注金额必须为大于 0 的有效整数。';
}

export function buildSlotsResultEmbed(
  res: Extract<SlotsResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  const reelDisplay = `【 ${res.reels.join('  |  ')} 】`;
  const netText = res.netChange >= 0 ? `+${res.netChange}` : String(res.netChange);
  const desc = [
    reelDisplay,
    `倍率：**${res.multiplier}x** ｜ 返还：**${res.payout}** ${cfg.currencyName}`,
    `净变动：**${netText}** ${cfg.currencyName} ｜ 余额：**${res.balance}**`,
  ].join('\n');

  if (res.netChange > 0) {
    return createSuccessEmbed('🎰 老虎机中奖！', desc);
  }
  if (res.netChange === 0) {
    return createInfoEmbed('🎰 刚好保本', desc);
  }
  return createErrorEmbed('🎰 再接再厉', desc);
}

export function buildSlotsHighlightEmbed(
  playerId: string,
  res: Extract<SlotsResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  const reelDisplay = `【 ${res.reels.join('  |  ')} 】`;
  const title =
    res.multiplier >= 100
      ? '🧊 频道核爆喜报：冰冰冰 100 倍超级大奖！'
      : '🎰 频道喜报：老虎机爆大奖！';
  return createSuccessEmbed(
    title,
    `<@${playerId}> 拉出 ${reelDisplay}（**${res.multiplier}x**），返还 ${cfg.currencyEmoji} **${res.payout}** ${cfg.currencyName}（净赚 **+${res.netChange}**）！`,
  );
}

const DICE_CHOICE_LABEL: Record<DiceChoice, string> = {
  big: '大 (11~17)',
  small: '小 (4~10)',
  triple: '豹子 (三同点 10x)',
};

export function buildDiceResultEmbed(
  choice: DiceChoice,
  bet: number,
  res: Extract<DiceResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  const diceText = res.dice.map((d) => `🎲 **${d}**`).join('  ');
  const outcomeText = res.isTriple
    ? `豹子（${res.sum} 点）`
    : `${res.sum} 点（${res.sum >= 11 ? '大' : '小'}）`;

  return res.won
    ? createSuccessEmbed(
        '🎉 猜大小中奖！',
        [
          `你的投注：**${DICE_CHOICE_LABEL[choice]}** ｜ 下注：**${bet}**`,
          `开奖结果：${diceText} → **${outcomeText}**`,
          `净赚：${cfg.currencyEmoji} **+${res.netChange}** ${cfg.currencyName} ｜ 当前余额：**${res.balance}**`,
        ].join('\n'),
      )
    : createErrorEmbed(
        '💨 差一点就中了',
        [
          `你的投注：**${DICE_CHOICE_LABEL[choice]}** ｜ 下注：**${bet}**`,
          `开奖结果：${diceText} → **${outcomeText}**`,
          `净损：**${res.netChange}** ${cfg.currencyName} ｜ 当前余额：**${res.balance}**`,
        ].join('\n'),
      );
}

export function buildDiceHighlightEmbed(
  playerId: string,
  res: Extract<DiceResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  const diceText = res.dice.map((d) => `🎲 **${d}**`).join('  ');
  return createSuccessEmbed(
    '🎲 频道喜报：豹子通杀！',
    `<@${playerId}> 在猜大小掷出 ${diceText}（**豹子 ${res.sum} 点**），一举净赚 ${cfg.currencyEmoji} **+${res.netChange}** ${cfg.currencyName}！`,
  );
}

export function buildFortuneHighlightEmbed(
  playerId: string,
  res: FortuneDrawResult,
  cfg: EconomyDisplayConfig,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(COLORS.GOLD)
    .setTitle('🎋 频道喜报：今日大吉！')
    .setDescription(
      `<@${playerId}> 今日首抽运势抽中 **【${res.record.luckTier}】**！获赠 ${cfg.currencyEmoji} **+${res.record.bonusCoins}** ${cfg.currencyName}（今日宜：${res.record.goodFor}，幸运数字 **${res.record.luckyNumber}**）！`,
    )
    .setTimestamp();
}

export function formatBlackjackActionError(
  reason: string,
  bet: number | null,
  currencyName: string,
): string {
  switch (reason) {
    case 'invalid_bet':
    case 'bet_too_large':
    case 'deadbeat_blocked':
      return formatSoloBetError(reason, bet ?? 0, currencyName);
    case 'insufficient_funds':
      return bet !== null && bet > 0
        ? formatSoloBetError(reason, bet, currencyName)
        : '口袋现金不足！';
    case 'game_already_active':
      return '你还有一局未结束的二十一点，请先完成当前对局。';
    case 'no_active_game':
      return '当前没有进行中的牌局，请先下注开局。';
    case 'cannot_double':
      return '只能在首轮两张牌时双倍下注。';
    default:
      return '当前牌局操作失败，请重试。';
  }
}

export function formatBlackjackOutcomeFeedback(
  game: BlackjackGame,
  balance: number,
  currencyName: string,
): MenuFeedback {
  const net = game.payout - game.bet;
  switch (game.status) {
    case 'playing':
      return { type: 'info', text: '请选择你的操作：要牌、停牌或双倍下注（15 分钟未操作将自动退注）。' };
    case 'player_blackjack':
      return {
        type: 'success',
        text: `🎉 天胡 Blackjack！返还 **${game.payout}** ${currencyName}（净赚 **+${net}**），当前现金 **${balance}**。`,
      };
    case 'dealer_bust':
      return {
        type: 'success',
        text: `🎉 庄家爆牌！返还 **${game.payout}** ${currencyName}（净赚 **+${net}**），当前现金 **${balance}**。`,
      };
    case 'player_win':
      return {
        type: 'success',
        text: `🎉 你的点数更大！返还 **${game.payout}** ${currencyName}（净赚 **+${net}**），当前现金 **${balance}**。`,
      };
    case 'push':
      return {
        type: 'info',
        text: `🤝 双方平局！全额返还下注 **${game.payout}** ${currencyName}（净变动 **0**），当前现金 **${balance}**。`,
      };
    case 'player_bust':
      return {
        type: 'error',
        text: `💥 爆牌了（超过 21 点），庄家获胜（返还 **0**，净损 **${net}** ${currencyName}）。当前现金 **${balance}** ${currencyName}。`,
      };
    case 'dealer_win':
      return {
        type: 'error',
        text: `😔 庄家点数更大，本局失利（返还 **0**，净损 **${net}** ${currencyName}）。当前现金 **${balance}** ${currencyName}。`,
      };
  }
}

export function formatSlotsMenuOutcome(
  actorId: string,
  res: Extract<SlotsResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): { feedback: MenuFeedback; highlight?: MessageCreateOptions } {
  const reelDisplay = `【 ${res.reels.join('  |  ')} 】`;
  const netStr = res.netChange >= 0 ? `+${res.netChange}` : String(res.netChange);
  const feedback: MenuFeedback = {
    type: res.netChange > 0 ? 'success' : res.netChange === 0 ? 'info' : 'error',
    text: `${reelDisplay}\n倍率：**${res.multiplier}x** ｜ 返还：**${res.payout}** ${cfg.currencyName} ｜ 净变动：**${netStr}** ｜ 现金：**${res.balance}**`,
  };
  const highlight: MessageCreateOptions | undefined =
    res.multiplier >= 4
      ? {
          content:
            res.multiplier >= 100
              ? `🧊 核爆级欧皇降临！<@${actorId}> 在老虎机转出 ${reelDisplay}（${res.multiplier}x 冰冰冰大奖），狂赚 **+${res.netChange}** ${cfg.currencyName}！`
              : `🎰 欧皇降临！<@${actorId}> 在老虎机转出 ${reelDisplay}（${res.multiplier}x），狂赚 **+${res.netChange}** ${cfg.currencyName}！`,
          embeds: [buildSlotsHighlightEmbed(actorId, res, cfg)],
        }
      : undefined;
  return { feedback, highlight };
}

export function formatDiceMenuOutcome(
  actorId: string,
  res: Extract<DiceResult, { ok: true }>,
  cfg: EconomyDisplayConfig,
): { feedback: MenuFeedback; highlight?: MessageCreateOptions } {
  const diceText = res.dice.map((d) => `🎲 **${d}**`).join(' ');
  const outcome = res.isTriple
    ? `豹子（${res.sum} 点）`
    : `${res.sum} 点（${res.sum >= 11 ? '大' : '小'}）`;
  const netStr = res.netChange >= 0 ? `+${res.netChange}` : String(res.netChange);
  const feedback: MenuFeedback = {
    type: res.won ? 'success' : 'error',
    text: `开骰：${diceText} → **${outcome}**\n${res.won ? '中奖！' : '未中奖，'}净变动：**${netStr}** ${cfg.currencyName} ｜ 现金：**${res.balance}**`,
  };
  const highlight: MessageCreateOptions | undefined =
    res.won && res.isTriple
      ? {
          content: `🎲 欧皇降临！<@${actorId}> 在猜大小押中豹子（10x），狂赚 **+${res.netChange}** ${cfg.currencyName}！`,
          embeds: [buildDiceHighlightEmbed(actorId, res, cfg)],
        }
      : undefined;
  return { feedback, highlight };
}

export function formatDailyMenuFeedback(
  res: DailyResult,
  cfg: EconomyDisplayConfig,
): MenuFeedback {
  return res.ok
    ? {
        type: 'success',
        text: `每日签到成功！获得 ${cfg.currencyEmoji} **+${res.reward}** ${cfg.currencyName}${res.bonus > 0 ? `（含连签加成 +${res.bonus}）` : ''}，已连签 **${res.streak}** 天！`,
      }
    : {
        type: 'error',
        text: `今天已经签过到啦（已连签 **${res.streak}** 天），请明天再来！`,
      };
}

export function formatWorkMenuFeedback(
  res: WorkResult,
  cfg: EconomyDisplayConfig,
): MenuFeedback {
  return res.ok
    ? {
        type: 'success',
        text: `你${res.story}，赚取了 ${cfg.currencyEmoji} **+${res.reward}** ${cfg.currencyName}！${res.cursed ? '\n🧿 *（你中了衰神符诅咒，本次打工收益已减半！）*' : ''}`,
      }
    : {
        type: 'error',
        text: `打工冷却中，还需等待 **${formatDurationZh(res.retryAfterSec * 1000)}**。`,
      };
}

export function formatFortuneMenuOutcome(
  actorId: string,
  res: FortuneDrawResult,
  cfg: EconomyDisplayConfig,
): { feedback: MenuFeedback; highlight?: MessageCreateOptions } {
  const garnished = res.garnished ?? 0;
  const netCoins = Math.max(0, res.record.bonusCoins - garnished);
  const garnishLine =
    !res.alreadyDrawn && garnished > 0
      ? `\n⚖️ *（因逾期欠款，系统自动强制划扣 **${garnished}** ${cfg.currencyName} 抵债，实到 **+${netCoins}**）*`
      : '';
  const feedback: MenuFeedback = {
    type: res.alreadyDrawn ? 'info' : 'success',
    text: [
      `🎋 今日运势：**【${res.record.luckTier}】**${res.alreadyDrawn ? '（今日已抽签）' : ` · 首抽获赠 ${cfg.currencyEmoji} **+${res.record.bonusCoins}** ${cfg.currencyName}！`}${garnishLine}`,
      `🟢 宜：${res.record.goodFor} ｜ 🔴 忌：${res.record.avoid} ｜ 🔢 幸运数字：**${res.record.luckyNumber}**`,
    ].join('\n'),
  };
  const highlight: MessageCreateOptions | undefined =
    !res.alreadyDrawn && res.record.luckTier === '大吉'
      ? {
          content: `🎋 欧皇抽签！<@${actorId}> 今日抽到【大吉】，获赠 **+${res.record.bonusCoins}** ${cfg.currencyName}！`,
          embeds: [buildFortuneHighlightEmbed(actorId, res, cfg)],
        }
      : undefined;
  return { feedback, highlight };
}

export function formatBankTransferFeedback(
  direction: 'deposit' | 'withdraw',
  res: BankTransferResult,
  cfg: EconomyDisplayConfig,
): MenuFeedback {
  if (!res.ok) {
    const text =
      res.reason === 'insufficient_funds'
        ? direction === 'deposit'
          ? '口袋现金余额不足，无法存入该金额。'
          : '银行存款余额不足，无法取出该金额。'
        : '请输入有效的正整数金额。';
    return { type: 'error', text };
  }
  const verb = direction === 'deposit' ? '存入银行' : '从银行取出';
  return {
    type: 'success',
    text: `已成功${verb} ${cfg.currencyEmoji} **${res.amount}** ${cfg.currencyName}！（现金 **${res.coins}** ｜ 银行 **${res.bankCoins}**）`,
  };
}

export function formatBankInterestFeedback(
  res: BankInterestResult,
  cfg: EconomyDisplayConfig & Pick<EconomyConfig, 'bankInterestMinDeposit'>,
): MenuFeedback {
  if (res.ok) {
    return {
      type: 'success',
      text: `成功领取今日银行利息 ${cfg.currencyEmoji} **+${res.interest}** ${cfg.currencyName}！当前银行存款：**${res.bankCoins}**。`,
    };
  }
  return res.reason === 'already_claimed'
    ? { type: 'error', text: '你今天已经领过银行利息啦，请明天再来！' }
    : {
        type: 'error',
        text: `银行存款需至少达到 **${res.minDeposit ?? cfg.bankInterestMinDeposit}** ${cfg.currencyName} 才可领取每日利息。`,
      };
}
