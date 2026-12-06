import type { EmbedBuilder, MessageCreateOptions } from 'discord.js';
import type { AppContext } from '../../../core/context.js';
import type { RobTargetHints } from '../../../services/economyService.js';
import { createErrorEmbed, createSuccessEmbed } from '../../../ui/embeds.js';
import { buildMenuMessage } from '../../../ui/menuBuilder.js';
import type { BuiltMenuMessage, MenuActor, MenuFeedback, MenuView } from '../../../ui/menuShared.js';
import {
  buildRobTargetHints,
  checkRobTargetIsAdmin,
  formatBankInterestFeedback,
  formatBankRobError,
  formatBankRobResultEmbed,
  formatBankTransferFeedback,
  formatPocketRobError,
  formatPocketRobResultEmbed,
  formatRobFineDetail,
  type EconomyDisplayConfig,
} from '../../../ui/soloFormatters.js';
import {
  checkModuleDisabled,
  safeEditOrFollowUp,
  sendPublicBroadcast,
} from '../../menuHelpers.js';
import { dispatchByAction, type ActionRouteTable } from '../subRouter.js';
import {
  buildAmountModal,
  buildRedPacketModal,
  parseDiceChoice,
  updateButtonPage,
  type MenuButtonContext,
  type MenuUserSelectContext,
} from './menuSharedModalsAndParsers.js';

export function runBankTransferAction(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  direction: 'deposit' | 'withdraw',
  amount: number,
): BuiltMenuMessage {
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    return buildMenuMessage(ctx, guildId, actor, { page: 'bank' }, { type: 'error', text: disabledMsg });
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res =
    direction === 'deposit'
      ? ctx.services.economy.deposit(guildId, actor.id, amount)
      : ctx.services.economy.withdraw(guildId, actor.id, amount);

  return buildMenuMessage(
    ctx,
    guildId,
    actor,
    { page: 'bank' },
    formatBankTransferFeedback(direction, res, cfg),
  );
}

async function handleBankButton(input: MenuButtonContext): Promise<boolean> {
  const { ctx, guildId, actor, parts } = input;
  const sub = parts[2];

  if (sub === 'interest') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
    if (disabledMsg) {
      await updateButtonPage(input, { page: 'bank' }, { type: 'error', text: disabledMsg });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    const res = ctx.services.economy.claimBankInterest(guildId, actor.id);
    await updateButtonPage(input, { page: 'bank' }, formatBankInterestFeedback(res, cfg));
    return true;
  }

  if (sub === 'dep' || sub === 'wd') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
    if (disabledMsg) {
      await updateButtonPage(input, { page: 'bank' }, { type: 'error', text: disabledMsg });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    const profile = ctx.repos.profile.getOrCreate(guildId, actor.id);
    const source = sub === 'dep' ? profile.coins : profile.bankCoins;
    const mode = parts[3];
    const amount =
      mode === 'all' ? source : mode === '50' ? Math.floor(source * 0.5) : Math.floor(source * 0.25);

    if (amount < 1) {
      const text =
        sub === 'dep'
          ? `口袋现金不足，按比例计算不足 1 ${cfg.currencyName}，无法存入。`
          : `银行存款不足，按比例计算不足 1 ${cfg.currencyName}，无法取出。`;
      await updateButtonPage(input, { page: 'bank' }, { type: 'error', text });
      return true;
    }

    await input.interaction.update(
      runBankTransferAction(ctx, guildId, actor, sub === 'dep' ? 'deposit' : 'withdraw', amount),
    );
    return true;
  }

  return false;
}

async function handleEconomyModalTrigger(input: MenuButtonContext): Promise<boolean> {
  const { interaction, ctx, guildId, parts } = input;
  const modalType = parts[2];
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    const fallbackView: MenuView =
      modalType === 'slots'
        ? { page: 'slots' }
        : modalType === 'dice'
          ? { page: 'dice', choice: parseDiceChoice(parts[3]) }
          : modalType === 'bj'
            ? { page: 'bj' }
            : modalType === 'bank_dep' || modalType === 'bank_wd'
              ? { page: 'bank' }
              : { page: 'multi' };
    await updateButtonPage(input, fallbackView, { type: 'error', text: disabledMsg });
    return true;
  }

  if (modalType === 'slots') {
    await interaction.showModal(
      buildAmountModal('menu:modal_sub:slots', '🎰 老虎机自定义下注', '下注金额（正整数）', '例如：200'),
    );
    return true;
  }
  if (modalType === 'dice') {
    const choice = parseDiceChoice(parts[3]);
    await interaction.showModal(
      buildAmountModal(`menu:modal_sub:dice:${choice}`, '🎲 猜大小自定义下注', '下注金额（正整数）', '例如：200'),
    );
    return true;
  }
  if (modalType === 'bj') {
    await interaction.showModal(
      buildAmountModal('menu:modal_sub:bj', '🃏 二十一点自定义下注', '下注金额（正整数）', '例如：200'),
    );
    return true;
  }
  if (modalType === 'bank_dep') {
    await interaction.showModal(
      buildAmountModal('menu:modal_sub:bank_dep', '📥 自定义存入银行', '存入金额（正整数）', '例如：500'),
    );
    return true;
  }
  if (modalType === 'bank_wd') {
    await interaction.showModal(
      buildAmountModal('menu:modal_sub:bank_wd', '📤 自定义从银行取出', '取出金额（正整数）', '例如：500'),
    );
    return true;
  }
  if (modalType === 'redpacket') {
    if (!interaction.channel?.isSendable()) {
      await updateButtonPage(input, { page: 'multi' }, {
        type: 'error',
        text: '当前频道不支持发送公开红包消息，请在普通文字频道中重试。',
      });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    await interaction.showModal(buildRedPacketModal(cfg.currencyName));
    return true;
  }

  return false;
}

const ECONOMY_BANK_BUTTON_ROUTES: ActionRouteTable<MenuButtonContext> = {
  exact: {
    bank: handleBankButton,
    modal: handleEconomyModalTrigger,
  },
};

export async function tryHandleEconomyBankRobButton(input: MenuButtonContext): Promise<boolean> {
  return dispatchByAction(input.parts[1], input, ECONOMY_BANK_BUTTON_ROUTES);
}

async function resolveRobTargetHintsForSelect(
  input: MenuUserSelectContext,
): Promise<RobTargetHints> {
  const { interaction, ctx, guildId, targetId, targetUser } = input;
  const fullCfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const targetMember =
    interaction.guild?.members?.cache?.get(targetId) ??
    (typeof interaction.guild?.members?.fetch === 'function'
      ? await interaction.guild.members.fetch(targetId).catch(() => null)
      : null);
  const isTargetAdmin = checkRobTargetIsAdmin(
    targetId,
    targetMember,
    fullCfg,
    interaction.guild?.ownerId,
  );
  return buildRobTargetHints(targetUser, targetMember, isTargetAdmin);
}

async function guardRobPreconditions(
  input: MenuUserSelectContext,
  botErrorText: string,
  selfErrorText: string,
): Promise<boolean> {
  const { interaction, ctx, guildId, actor, targetId, targetUser } = input;
  const errText = targetUser?.bot
    ? botErrorText
    : targetId === actor.id
      ? selfErrorText
      : checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (!errText) return true;
  await interaction.update(
    buildMenuMessage(ctx, guildId, actor, { page: 'rob' }, { type: 'error', text: errText }),
  );
  return false;
}

interface RobBroadcastInput {
  isBank: boolean;
  actorId: string;
  actorDisplayName: string;
  targetId: string;
  targetName: string;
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
  targetBalanceText: string;
  fineFromBank: number;
  fineFromPocket: number;
  easterEggEmbed: EmbedBuilder;
}

function buildRobMenuOutcome(inp: RobBroadcastInput): {
  broadcastPayload: MessageCreateOptions;
  buildFeedback: (broadcastSent: boolean) => MenuFeedback;
} {
  const {
    isBank, actorId, actorDisplayName, targetId, targetName, cfg, success, amount,
    usedLockpick, bountyClaimed, trapped, easterEggTriggered, easterEggStory,
    attackerBalance, attackerBankBalance, targetBalanceText, fineFromBank, fineFromPocket, easterEggEmbed,
  } = inp;
  const hasBounty = Boolean(success && bountyClaimed && bountyClaimed > 0);
  const fineDetail = !success ? formatRobFineDetail(fineFromPocket, fineFromBank, isBank) : '';
  const bankSuffix =
    !success && typeof attackerBankBalance === 'number' && (isBank || fineFromBank > 0 || easterEggTriggered)
      ? `（银行 **${attackerBankBalance}**）`
      : '';
  const lockTag = usedLockpick ? '（🗝️ 使用万能撬锁）' : '';
  const bountyLine = hasBounty && bountyClaimed
    ? [`🎯 **通缉令兑现**：${isBank ? '顺手' : '成功'}击破通缉目标，额外独吞赏金 **+${bountyClaimed}** ${cfg.currencyName}！`]
    : [];

  let broadcastPayload: MessageCreateOptions;
  if (success) {
    const content = isBank
      ? hasBounty
        ? `🏦💥 <@${actorId}> 潜入银行金库撬开了 <@${targetId}> 的保险柜，劫走 **${amount}** ${cfg.currencyName} 并领走悬赏 **+${bountyClaimed}**！`
        : `🏦💥 **${actorDisplayName}** 强攻银行金库得手，从 **${targetName}** 的保险柜里撬走了 **${amount}** ${cfg.currencyName}！`
      : hasBounty
        ? `🥷 <@${actorId}> 抢了 <@${targetId}> **${amount}** ${cfg.currencyName}！顺手领走通缉赏金 **+${bountyClaimed}**！`
        : `🥷 **${actorDisplayName}** 抢了 **${targetName}** **${amount}** ${cfg.currencyName}！`;
    const body = [
      isBank
        ? `<@${actorId}>${lockTag} 突破重重安保，从 <@${targetId}> 的银行金库撬走了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`
        : `<@${actorId}>${lockTag} 从 <@${targetId}> 的口袋里抢走了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}！`,
      ...bountyLine,
      isBank
        ? `${targetBalanceText} ｜ 劫匪当前现金：**${attackerBalance}**（银行 **${attackerBankBalance ?? 0}**）`
        : `${targetBalanceText} ｜ 抢劫者当前现金：**${attackerBalance}**`,
      isBank
        ? `🛡️ <@${targetId}> 已触发金库最高级别防盗护盾！`
        : `🛡️ <@${targetId}> 已自动触发防盗护盾（快把现金存进银行降低风险吧！）`,
    ].join('\n');
    broadcastPayload = {
      allowedMentions: hasBounty ? { users: [targetId] } : { parse: [] },
      content,
      embeds: [createSuccessEmbed(isBank ? '🏦 频道快报：银行金库大劫案！' : '🥷 频道快报：抢钱得手！', body)],
    };
  } else if (easterEggTriggered) {
    broadcastPayload = {
      allowedMentions: { parse: [] },
      content: isBank
        ? `🚨🏦 **${actorDisplayName}** 强抢 **${targetName}** 的银行金库触发警报被捕，重罚赔偿 **${amount}** ${cfg.currencyName}！`
        : `🚨 **${actorDisplayName}** 抢 **${targetName}** 翻车被抓，反赔了 **${amount}** ${cfg.currencyName}！`,
      embeds: [easterEggEmbed],
    };
  } else {
    const title = isBank
      ? trapped ? '🪤 频道快报：金库捕兽夹重创劫匪！' : '🚨 频道快报：抢银行金库翻车被捕！'
      : trapped ? '🪤 频道快报：捕兽夹反抓小偷！' : '🚨 频道快报：抢钱翻车现场！';
    const content = isBank
      ? trapped
        ? `🪤🏦 **${actorDisplayName}** 强闯 **${targetName}** 的银行金库一脚踩中防盗捕兽夹，被重罚 **${amount}** ${cfg.currencyName}！`
        : `🚨🏦 **${actorDisplayName}** 强抢 **${targetName}** 的银行金库触发警报被捕，重罚赔偿 **${amount}** ${cfg.currencyName}！`
      : trapped
        ? `🪤 **${actorDisplayName}** 偷 **${targetName}** 时一脚踩中防盗捕兽夹，双倍赔了 **${amount}** ${cfg.currencyName}！`
        : `🚨 **${actorDisplayName}** 抢 **${targetName}** 翻车被抓，反赔了 **${amount}** ${cfg.currencyName}！`;
    const body = [
      isBank
        ? trapped
          ? `<@${actorId}> 潜入 <@${targetId}> 的银行金库时触发【🪤 捕兽夹】与金库电网，被强制重罚 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`
          : `<@${actorId}> 企图爆破 <@${targetId}> 的银行金库时被巡逻警卫当场抓获，重罚赔偿 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`
        : trapped
          ? `<@${actorId}> 偷钱时一头撞进 <@${targetId}> 预设的【🪤 捕兽夹】，被反抓双倍赔款 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`
          : `<@${actorId}> 企图打劫 <@${targetId}> 时翻车被抓，现场赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}！`,
      ...(!isBank && usedLockpick ? ['🗝️ 本次行动已消耗【万能撬锁】。'] : []),
      `${isBank ? '劫匪剩余现金' : '抢劫者当前现金'}：**${attackerBalance}**${bankSuffix} ｜ ${targetBalanceText}`,
    ].join('\n');
    broadcastPayload = { allowedMentions: { parse: [] }, content, embeds: [createErrorEmbed(title, body)] };
  }

  const buildFeedback = (broadcastSent: boolean): MenuFeedback => {
    const warn = broadcastSent ? '' : '\n⚠️ 当前频道未能发出公开快报，请检查机器人发言权限。';
    const bountyNote = bountyClaimed ? `，并兑现悬赏 **+${bountyClaimed}**` : '';
    const lockNote = usedLockpick ? '（🗝️ 撬锁生效）' : '';
    if (success) {
      return {
        type: 'success',
        text: isBank
          ? `🏦 金库劫案得手！${lockNote}从 <@${targetId}> 银行金库撬走 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${bountyNote}，你的现金：**${attackerBalance}**。${warn}`
          : `🥷 打劫得手！${lockNote}从 <@${targetId}> 口袋顺走了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${bountyNote}，你的现金：**${attackerBalance}**。${warn}`,
      };
    }
    if (easterEggTriggered) {
      const fallback = `${isBank ? '🚨 抢金库翻车被抓！' : '🚨 打劫翻车被抓现行！'}向 <@${targetId}> 赔偿了 ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}。`;
      return {
        type: 'error',
        text: `${easterEggStory ?? fallback}${fineDetail ? `\n💸 扣款明细：${fineDetail}` : ''}\n你的当前现金：**${attackerBalance}**${bankSuffix}。${warn}`,
      };
    }
    const failPrefix = isBank
      ? trapped
        ? `🪤 金库踩雷！触发对方【捕兽夹】，重罚赔偿 <@${targetId}>`
        : `🚨 抢金库触发警报被抓！向 <@${targetId}> 赔偿了`
      : trapped
        ? `🪤 踩雷了！对方提前埋了【捕兽夹】，强制翻倍赔偿 <@${targetId}>`
        : `🚨 打劫翻车被抓现行！向 <@${targetId}> 赔偿了`;
    return {
      type: 'error',
      text: `${failPrefix} ${cfg.currencyEmoji} **${amount}** ${cfg.currencyName}${fineDetail}，你的现金：**${attackerBalance}**${bankSuffix}。${warn}`,
    };
  };

  return { broadcastPayload, buildFeedback };
}

export async function handlePocketRobUserSelect(input: MenuUserSelectContext): Promise<void> {
  if (!(await guardRobPreconditions(input, '机器人没有钱包，换个真实群友试试吧！', '不能打劫自己！'))) {
    return;
  }
  const { interaction, ctx, guildId, actor, targetId, targetUser } = input;

  await interaction.deferUpdate();
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const targetHints = await resolveRobTargetHintsForSelect(input);
  const res = ctx.services.economy.rob(guildId, actor.id, targetId, Date.now(), Math.random, targetHints);
  if (!res.ok) {
    await safeEditOrFollowUp(
      interaction,
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'rob' },
        { type: 'error', text: formatPocketRobError(res.reason, targetId, cfg, res.retryAfterSec) },
      ),
    );
    return;
  }

  const { broadcastPayload, buildFeedback } = buildRobMenuOutcome({
    isBank: false,
    actorId: actor.id,
    actorDisplayName: actor.displayName,
    targetId,
    targetName: targetUser?.displayName ?? '群友',
    cfg,
    ...res,
    targetBalanceText: `${res.success ? '受害者剩余现金' : '受害者当前现金'}：**${res.targetBalance}**`,
    fineFromBank: !res.success ? (res.fineFromBank ?? 0) : 0,
    fineFromPocket: !res.success ? (res.fineFromPocket ?? res.amount) : 0,
    easterEggEmbed: formatPocketRobResultEmbed(res, targetId, cfg),
  });
  const broadcast = await sendPublicBroadcast(interaction, broadcastPayload);
  await safeEditOrFollowUp(
    interaction,
    buildMenuMessage(ctx, guildId, actor, { page: 'rob' }, buildFeedback(broadcast.sent)),
  );
}

export async function handleBankRobUserSelect(input: MenuUserSelectContext): Promise<void> {
  if (!(await guardRobPreconditions(input, '机器人没有银行金库，换个真实群友试试吧！', '不能抢自己的银行金库！'))) {
    return;
  }
  const { interaction, ctx, guildId, actor, targetId, targetUser } = input;

  await interaction.deferUpdate();
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const targetHints = await resolveRobTargetHintsForSelect(input);
  const res = ctx.services.economy.robBank(guildId, actor.id, targetId, Date.now(), Math.random, targetHints);
  if (!res.ok) {
    await safeEditOrFollowUp(
      interaction,
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'rob' },
        { type: 'error', text: formatBankRobError(res.reason, targetId, cfg, res.retryAfterSec) },
      ),
    );
    return;
  }

  const { broadcastPayload, buildFeedback } = buildRobMenuOutcome({
    isBank: true,
    actorId: actor.id,
    actorDisplayName: actor.displayName,
    targetId,
    targetName: targetUser?.displayName ?? '群友',
    cfg,
    ...res,
    targetBalanceText: `${res.success ? '受害者剩余金库' : '受害者当前金库'}：**${res.targetBankBalance}**`,
    fineFromBank: !res.success ? (res.fineFromBank ?? 0) : 0,
    fineFromPocket: !res.success ? (res.fineFromPocket ?? 0) : 0,
    easterEggEmbed: formatBankRobResultEmbed(res, targetId, cfg),
  });
  const broadcast = await sendPublicBroadcast(interaction, broadcastPayload);
  await safeEditOrFollowUp(
    interaction,
    buildMenuMessage(ctx, guildId, actor, { page: 'rob' }, buildFeedback(broadcast.sent)),
  );
}
