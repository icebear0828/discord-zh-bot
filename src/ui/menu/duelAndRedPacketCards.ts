import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  UserSelectMenuBuilder,
} from 'discord.js';
import type { EconomyConfig } from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
import type { RedPacket, RedPacketClaim } from '../../db/repositories/redPacketRepo.js';
import type { AcceptDuelResult, DuelChallenge } from '../../services/multiplayerService.js';
import { COLORS } from '../embeds.js';
import {
  buttonRow,
  makeButton,
  resolveColor,
  truncateText,
  withFeedback,
  type BuiltButtonMessage,
  type BuiltMenuMessage,
  type MenuActor,
  type MenuFeedback,
} from '../menuShared.js';

export function buildDuelLobbyView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback: MenuFeedback | undefined,
): BuiltMenuMessage {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const profile = ctx.repos.profile.getOrCreate(guildId, actor.id);

  const description = [
    `${cfg.currencyEmoji} 你的口袋现金：**${profile.coins.toLocaleString()}** ${cfg.currencyName}`,
    '',
    '**⚔️ 两大决斗模式：**',
    `1. **🎲 骰子决斗**：各掷 3 颗骰子比拼总点数，押注 1 ~ 10 亿 ${cfg.currencyName}，击败通缉目标还可兑现悬赏。`,
    `2. **🔫 1v1 俄罗斯轮盘**：6 孔装 **1~3 发**实弹，押注 50 ~ 10 亿 ${cfg.currencyName}，对手应战立即装弹开火（30 秒超时自动代扣）。`,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.WARNING, feedback))
    .setAuthor({ name: `${actor.displayName} · 决斗大厅`, iconURL: actor.avatarUrl })
    .setTitle('⚔️ 多人决斗大厅')
    .setDescription(withFeedback(description, feedback))
    .setFooter({ text: '📢 公开互动：也可直接使用 /决斗 指令快速发起骰子决斗或 1v1 轮盘' })
    .setTimestamp();

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId('menu:user:duel')
          .setPlaceholder('🎲 选择群友发起「骰子决斗」...')
          .setMinValues(1)
          .setMaxValues(1),
      ),
      new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId('menu:user:roulette_duel')
          .setPlaceholder('🔫 选择群友发起「1v1 俄罗斯轮盘」...')
          .setMinValues(1)
          .setMaxValues(1),
      ),
      buttonRow(
        makeButton('menu:nav:roulette', '🔫 多人轮盘大厅', ButtonStyle.Danger),
        makeButton('menu:nav:duel', '🔄 刷新大厅', ButtonStyle.Secondary),
        makeButton('menu:nav:multi', '⬅️ 多人博弈', ButtonStyle.Secondary),
        makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
      ),
    ],
  };
}

export function buildDuelMessage(
  duel: DuelChallenge,
  economyCfg: EconomyConfig,
  result?: Extract<AcceptDuelResult, { ok: true }>,
): BuiltButtonMessage {
  if (duel.status === 'pending') {
    const expUnix = Math.floor(duel.expiresAt / 1000);
    const embed = new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle('⚔️ 骰子决斗挑战')
      .setDescription(
        [
          `<@${duel.challengerId}> 向 <@${duel.opponentId}> 发起了骰子决斗！`,
          `赌注金额：${economyCfg.currencyEmoji} **${duel.bet}** ${economyCfg.currencyName}`,
          '',
          '规则：双方各掷 3 颗骰子比较总点数，大者赢走全部赌注；平局双方不扣款。',
          `⏳ 有效期：<t:${expUnix}:R>`,
        ].join('\n'),
      )
      .setFooter({ text: `决斗编号 #${duel.id}` })
      .setTimestamp();

    return {
      embeds: [embed],
      components: [
        buttonRow(
          makeButton(`mp:duel:accept:${duel.id}`, '⚔️ 接受决斗', ButtonStyle.Success),
          makeButton(`mp:duel:decline:${duel.id}`, '🏃 认怂拒绝', ButtonStyle.Danger),
        ),
      ],
    };
  }

  if (duel.status === 'completed' && result) {
    const challengerDiceText = result.challengerDice.map((d) => `🎲 **${d}**`).join(' ');
    const opponentDiceText = result.opponentDice.map((d) => `🎲 **${d}**`).join(' ');
    const outcomeLine = result.tie
      ? `🤝 **双方平局！** 赌注 **${duel.bet}** ${economyCfg.currencyName} 各自保留。`
      : [
          `🏆 胜者：<@${result.winnerId}> 赢得 ${economyCfg.currencyEmoji} **+${duel.bet}** ${economyCfg.currencyName}！`,
          ...(result.bountyClaimed && result.bountyClaimed > 0
            ? [`🎯 顺手击毙通缉犯 <@${result.loserId}>，额外独吞悬赏赏金 **+${result.bountyClaimed}** ${economyCfg.currencyName}！`]
            : []),
        ].join('\n');

    const embed = new EmbedBuilder()
      .setColor(result.tie ? COLORS.WARNING : COLORS.SUCCESS)
      .setTitle('⚔️ 骰子决斗已结算')
      .setDescription(
        [
          `<@${duel.challengerId}>：${challengerDiceText} → 总计 **${result.challengerSum}** 点`,
          `<@${duel.opponentId}>：${opponentDiceText} → 总计 **${result.opponentSum}** 点`,
          '',
          outcomeLine,
        ].join('\n'),
      )
      .setFooter({ text: `决斗编号 #${duel.id}` })
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  if (duel.status === 'expired') {
    const embed = new EmbedBuilder()
      .setColor(COLORS.WARNING)
      .setTitle('⌛ 骰子决斗已过期')
      .setDescription(
        `<@${duel.challengerId}> 向 <@${duel.opponentId}> 发起的 **${duel.bet}** ${economyCfg.currencyName} 决斗已超时失效。`,
      )
      .setFooter({ text: `决斗编号 #${duel.id}` })
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.ERROR)
    .setTitle('🏃 骰子决斗已拒绝')
    .setDescription(
      `<@${duel.challengerId}> 向 <@${duel.opponentId}> 发起的 **${duel.bet}** ${economyCfg.currencyName} 决斗已被取消或拒绝。`,
    )
    .setFooter({ text: `决斗编号 #${duel.id}` })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}

const MAX_VISIBLE_RED_PACKET_CLAIMS = 25;

export function buildRedPacketMessage(
  packet: RedPacket,
  claims: readonly RedPacketClaim[],
  bestLuckUserId: string | null,
  economyCfg: EconomyConfig,
): BuiltButtonMessage {
  const visibleClaims = claims.slice(0, MAX_VISIBLE_RED_PACKET_CLAIMS);
  const claimLines = visibleClaims.map((c) => {
    const crown = packet.status === 'finished' && bestLuckUserId === c.userId ? '👑 ' : '• ';
    return `${crown}<@${c.userId}> 抢到了 ${economyCfg.currencyEmoji} **${c.amount}** ${economyCfg.currencyName}`;
  });
  if (claims.length > MAX_VISIBLE_RED_PACKET_CLAIMS) {
    claimLines.push(`*… 仅展示前 ${MAX_VISIBLE_RED_PACKET_CLAIMS} 条，共 ${claims.length} 人已领*`);
  }

  if (packet.status === 'open') {
    const expUnix = Math.floor(packet.expiresAt / 1000);
    const description = [
      `发红包人：<@${packet.senderId}>`,
      `红包总额：${economyCfg.currencyEmoji} **${packet.totalAmount}** ${economyCfg.currencyName} ｜ 共 **${packet.totalCount}** 份`,
      `剩余进度：还剩 **${packet.remainingCount} / ${packet.totalCount}** 份（剩余 ${packet.remainingAmount} ${economyCfg.currencyName}）`,
      `⏳ 过期时间：<t:${expUnix}:R>`,
      ...(claimLines.length > 0 ? ['', '**领取记录：**', ...claimLines] : []),
    ].join('\n');

    const embed = new EmbedBuilder()
      .setColor(COLORS.ERROR)
      .setTitle(truncateText(`🧧 ${packet.greeting}`, 256))
      .setDescription(truncateText(description, 4096))
      .setFooter({ text: `红包编号 #${packet.id}` })
      .setTimestamp();

    return {
      embeds: [embed],
      components: [
        buttonRow(
          makeButton(
            `mp:rp:claim:${packet.id}`,
            `🧧 抢红包 (剩余 ${packet.remainingCount}/${packet.totalCount} 份)`,
            ButtonStyle.Danger,
          ),
        ),
      ],
    };
  }

  if (packet.status === 'finished') {
    const description = [
      `发红包人：<@${packet.senderId}> ｜ 祝福语：${packet.greeting}`,
      `红包总额：${economyCfg.currencyEmoji} **${packet.totalAmount}** ${economyCfg.currencyName}（共 ${packet.totalCount} 份已全部分发）`,
      `👑 手气最佳：${bestLuckUserId ? `<@${bestLuckUserId}>` : '无'}`,
      ...(claimLines.length > 0 ? ['', '**领取详情：**', ...claimLines] : []),
    ].join('\n');

    const embed = new EmbedBuilder()
      .setColor(COLORS.GOLD)
      .setTitle('🧧 红包已被抢光啦！')
      .setDescription(truncateText(description, 4096))
      .setFooter({ text: `红包编号 #${packet.id}` })
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  const claimedCount = packet.totalCount - packet.remainingCount;
  const description = [
    `发红包人：<@${packet.senderId}> ｜ 祝福语：${packet.greeting}`,
    `共 **${packet.totalCount}** 份（已领取 **${claimedCount}** 份），剩余 **${packet.remainingAmount}** ${economyCfg.currencyName} 已退回发红包人。`,
    ...(claimLines.length > 0 ? ['', '**已领取记录：**', ...claimLines] : []),
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(COLORS.WARNING)
    .setTitle('⌛ 红包已过期')
    .setDescription(truncateText(description, 4096))
    .setFooter({ text: `红包编号 #${packet.id}` })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}
