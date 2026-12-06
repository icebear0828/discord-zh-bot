import type { ButtonInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { BossAttackMode } from '../../services/worldEventService.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor, MenuFeedback, MenuView } from '../../ui/menuShared.js';
import {
  buildPredictionCard,
  buildPredictionsListView,
} from '../../ui/worldEventMenuBuilder.js';
import { dispatchByAction, type ActionRouteTable } from '../menu/subRouter.js';
import {
  ADMIN_DENIED_FEEDBACK,
  checkModuleDisabled,
  editChannelMessage,
  parsePositiveInt,
  sendPublicBroadcast,
} from '../menuHelpers.js';
import {
  checkWorldAndEconomyModules,
  executeAttackWorldBoss,
  executeCancelPrediction,
  executeClaimWorldChest,
  executeLockPrediction,
} from '../sharedActions/gamesAndDuelActions.js';
import { repostWorldEventCard, spawnAndPostWorldEvent } from './gamesLaunchHelpers.js';
import { buildCreatePredictionModal, buildPredBetModal } from './gamesModalBuilders.js';

interface WorldButtonInput {
  interaction: ButtonInteraction;
  ctx: AppContext;
  guildId: string;
  actor: MenuActor;
  parts: readonly string[];
}

const WORLD_NAV_VIEWS: Readonly<Record<string, MenuView>> = {
  events: { page: 'events' },
  predictions: { page: 'predictions' },
  world_status: { page: 'world_status' },
};

async function updateMenu(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  view: MenuView,
  feedback?: MenuFeedback,
): Promise<true> {
  await interaction.update(buildMenuMessage(ctx, guildId, actor, view, feedback));
  return true;
}

async function handlePredictionControl({
  interaction,
  ctx,
  guildId,
  actor,
  parts,
}: WorldButtonInput): Promise<boolean> {
  const section = parts[1];
  const predId = Number(parts[2]);
  if (!Number.isInteger(predId) || predId <= 0) return false;
  const disabledMsg = checkWorldAndEconomyModules(ctx, guildId);
  if (disabledMsg) {
    return updateMenu(
      interaction,
      ctx,
      guildId,
      actor,
      { page: 'pred_detail', predictionId: predId },
      { type: 'error', text: disabledMsg },
    );
  }
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;

  if (section === 'pred_lock') {
    const res = executeLockPrediction(ctx, guildId, predId, actor.id, Boolean(actor.isAdmin));
    if (res.ok) {
      await editChannelMessage(
        interaction.client,
        res.channelId,
        res.messageId,
        res.cardPayload,
        interaction.guild,
      );
    }
    const feedback: MenuFeedback = res.ok
      ? { type: 'success', text: '🔒 已提前封盘，接下来可从下方下拉菜单宣布胜出结果。' }
      : { type: 'error', text: res.errorText };
    return updateMenu(interaction, ctx, guildId, actor, { page: 'pred_detail', predictionId: predId }, feedback);
  }

  if (section === 'pred_cancel') {
    const res = executeCancelPrediction(ctx, guildId, predId, actor.id, Boolean(actor.isAdmin));
    if (res.ok) {
      await editChannelMessage(
        interaction.client,
        res.channelId,
        res.messageId,
        res.cardPayload,
        interaction.guild,
      );
    }
    const feedback: MenuFeedback = res.ok
      ? { type: 'success', text: `❌ 盘口已作废，全部 **${res.refundCount}** 位下注人已全额退币！` }
      : { type: 'error', text: res.errorText };
    return updateMenu(interaction, ctx, guildId, actor, { page: 'pred_detail', predictionId: predId }, feedback);
  }

  const summary = ctx.services.worldEvent.getPredictionSummary(predId);
  if (!summary) return true;
  if (actor.id !== summary.prediction.creatorId && !actor.isAdmin) {
    return updateMenu(
      interaction,
      ctx,
      guildId,
      actor,
      { page: 'pred_detail', predictionId: predId },
      { type: 'error', text: '仅开盘人或 Bot 管理员可重发盘口卡片。' },
    );
  }
  const oldChannelId = summary.prediction.channelId;
  const oldMessageId = summary.prediction.messageId;
  const broadcast = await sendPublicBroadcast(interaction, {
    content: `📊 <@${summary.prediction.creatorId}> 发起吃瓜盘口「**${summary.prediction.title}**」，快来押注！`,
    ...buildPredictionCard(summary, cfg),
  });
  if (broadcast.sent && broadcast.messageId) {
    const targetChannelId = interaction.channelId ?? oldChannelId;
    ctx.services.worldEvent.bindPredictionMessage(predId, broadcast.messageId, targetChannelId);
    if (oldMessageId && (oldMessageId !== broadcast.messageId || oldChannelId !== targetChannelId)) {
      await editChannelMessage(
        interaction.client,
        oldChannelId,
        oldMessageId,
        { components: [] },
        interaction.guild,
      );
    }
  }
  const feedback: MenuFeedback = broadcast.sent
    ? { type: 'success', text: '📢 吃瓜盘口卡片已发送到当前频道（旧卡片按钮已自动禁用）！' }
    : { type: 'error', text: '发送盘口卡片失败，请检查机器人发言权限。' };
  return updateMenu(interaction, ctx, guildId, actor, { page: 'pred_detail', predictionId: predId }, feedback);
}

async function handleWorldEventSection({
  interaction,
  ctx,
  guildId,
  actor,
  parts,
}: WorldButtonInput): Promise<boolean> {
  const action = parts[2];
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  if (action === 'claim_chest') {
    const disabledMsg = checkWorldAndEconomyModules(ctx, guildId);
    if (disabledMsg) {
      return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, { type: 'error', text: disabledMsg });
    }
    const eventId = Number(parts[3]);
    if (!Number.isInteger(eventId) || eventId <= 0) return false;
    const res = executeClaimWorldChest(ctx, guildId, eventId, actor.id);
    if (res.ok) {
      await editChannelMessage(
        interaction.client,
        res.channelId,
        res.messageId,
        res.cardPayload,
        interaction.guild,
      );
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'world_status' },
        {
          type: 'success',
          text: `🎁 开箱抢到 ${cfg.economy.currencyEmoji} **+${res.amount}** ${cfg.economy.currencyName}！（当前现金 **${res.balance}** ${cfg.economy.currencyName}）`,
        },
      );
    }
    if (res.staleCard) {
      await editChannelMessage(
        interaction.client,
        res.staleCard.channelId,
        res.staleCard.messageId,
        res.staleCard.payload,
        interaction.guild,
      );
    }
    return updateMenu(
      interaction,
      ctx,
      guildId,
      actor,
      { page: 'world_status' },
      { type: 'error', text: res.errorText },
    );
  }

  if (action === 'boss_hit') {
    const disabledMsg = checkWorldAndEconomyModules(ctx, guildId);
    if (disabledMsg) {
      return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, { type: 'error', text: disabledMsg });
    }
    const eventId = Number(parts[3]);
    const mode: BossAttackMode = parts[4] === 'heavy' ? 'heavy' : 'normal';
    if (!Number.isInteger(eventId) || eventId <= 0) return false;

    const res = executeAttackWorldBoss(ctx, guildId, eventId, actor.id, mode);
    if (!res.ok) {
      if (res.staleCard) {
        await editChannelMessage(
          interaction.client,
          res.staleCard.channelId,
          res.staleCard.messageId,
          res.staleCard.payload,
          interaction.guild,
        );
      }
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'world_status' },
        { type: 'error', text: res.errorText },
      );
    }

    await editChannelMessage(
      interaction.client,
      res.channelId,
      res.messageId,
      res.cardPayload,
      interaction.guild,
    );

    const fb: MenuFeedback = res.missed
      ? { type: 'info', text: '💨 蓄力重击空大了！稍后再来补刀！' }
      : {
          type: 'success',
          text: `${res.crit ? '💥 暴击！' : '⚔️ 命中！'}造成 **${res.damage}** 伤害${res.petName ? `（🐾 ${res.petName}助战+${res.petBonus}）` : ''}${res.killed ? `\n🏆 恭喜你拿下尾刀绝杀！额外获得 25% 尾刀奖 **+${res.mvpBonus}** ${cfg.economy.currencyName}！` : ''}`,
        };
    return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, fb);
  }

  if (action === 'post_card') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '吃瓜与世界事件');
    if (disabledMsg) {
      return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, { type: 'error', text: disabledMsg });
    }
    if (!actor.isAdmin) {
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'world_status' },
        { type: 'error', text: '🔒 仅 Bot 管理员可向频道重发世界事件卡片，防止刷屏。' },
      );
    }
    const fb = await repostWorldEventCard(interaction, ctx, guildId, Number(parts[3]));
    return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, fb);
  }

  if (action === 'spawn_chest' || action === 'spawn_boss') {
    if (!actor.isAdmin) {
      return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, ADMIN_DENIED_FEEDBACK);
    }
    const fb = await spawnAndPostWorldEvent(
      interaction,
      ctx,
      guildId,
      action === 'spawn_chest' ? 'chest' : 'boss',
    );
    return updateMenu(interaction, ctx, guildId, actor, { page: 'world_status' }, fb);
  }

  return false;
}

const WORLD_AND_PRED_ROUTES: ActionRouteTable<WorldButtonInput> = {
  exact: {
    nav: async ({ interaction, ctx, guildId, actor, parts }) => {
      const target = parts[2];
      const nextView = target ? WORLD_NAV_VIEWS[target] : undefined;
      if (!nextView) return false;
      const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '吃瓜与世界事件');
      if (disabledMsg) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, { type: 'error', text: disabledMsg });
      }
      return updateMenu(interaction, ctx, guildId, actor, nextView);
    },

    pred_page: async ({ interaction, ctx, guildId, actor, parts }) => {
      const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '吃瓜与世界事件');
      if (disabledMsg) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, { type: 'error', text: disabledMsg });
      }
      const nextPage = parsePositiveInt(parts[2] ?? '') ?? 1;
      await interaction.update(buildPredictionsListView(ctx, guildId, actor, undefined, nextPage));
      return true;
    },

    pred_view: async ({ interaction, ctx, guildId, actor, parts }) => {
      const predId = Number(parts[2]);
      if (!Number.isInteger(predId) || predId <= 0) return false;
      const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '吃瓜与世界事件');
      if (disabledMsg) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, { type: 'error', text: disabledMsg });
      }
      ctx.services.worldEvent.lockPredictionIfDue(predId);
      return updateMenu(interaction, ctx, guildId, actor, { page: 'pred_detail', predictionId: predId });
    },

    pred_bet: async ({ interaction, ctx, guildId, actor, parts }) => {
      const predId = Number(parts[2]);
      const optIdx = Number(parts[3]);
      if (!Number.isInteger(predId) || !Number.isInteger(optIdx)) return false;

      const disabledMsg = checkWorldAndEconomyModules(ctx, guildId);
      if (disabledMsg) {
        return updateMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'pred_detail', predictionId: predId },
          { type: 'error', text: disabledMsg },
        );
      }

      ctx.services.worldEvent.lockPredictionIfDue(predId);
      const summary = ctx.services.worldEvent.getPredictionSummary(predId);
      const optLabel = summary?.prediction.options[optIdx];
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
      if (!summary || !optLabel || summary.prediction.status !== 'open') {
        if (summary) {
          await editChannelMessage(
            interaction.client,
            summary.prediction.channelId,
            summary.prediction.messageId,
            buildPredictionCard(summary, cfg),
            interaction.guild,
          );
        }
        return updateMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'pred_detail', predictionId: predId },
          { type: 'error', text: '该盘口当前不可下注或已封盘。' },
        );
      }
      if (summary.prediction.creatorId === actor.id) {
        return updateMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'pred_detail', predictionId: predId },
          { type: 'error', text: '开盘人不能押注自己发起的盘口，以保证公平！' },
        );
      }

      await interaction.showModal(buildPredBetModal(predId, optIdx, optLabel, cfg.currencyName));
      return true;
    },

    pred_lock: handlePredictionControl,
    pred_cancel: handlePredictionControl,
    pred_post: handlePredictionControl,
    world: handleWorldEventSection,

    modal: async ({ interaction, ctx, guildId, actor, parts }) => {
      if (parts[2] !== 'pred_create') return false;
      const disabledMsg = checkWorldAndEconomyModules(ctx, guildId);
      if (disabledMsg) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'predictions' }, { type: 'error', text: disabledMsg });
      }
      await interaction.showModal(buildCreatePredictionModal());
      return true;
    },
  },
};

export async function tryHandleWorldAndPredictionButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return dispatchByAction(parts[1], { interaction, ctx, guildId, actor, parts }, WORLD_AND_PRED_ROUTES);
}
