import type { ButtonInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { BossAttackMode } from '../../services/worldEventService.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor, MenuFeedback, MenuView } from '../../ui/menuShared.js';
import { dispatchByAction, type ActionRouteTable } from '../menu/subRouter.js';
import {
  ADMIN_DENIED_FEEDBACK,
  checkModuleDisabled,
  editChannelMessage,
} from '../menuHelpers.js';
import {
  checkWorldAndEconomyModules,
  executeAttackWorldBoss,
  executeClaimWorldChest,
} from '../sharedActions/gamesAndDuelActions.js';
import { repostWorldEventCard, spawnAndPostWorldEvent } from './gamesLaunchHelpers.js';

interface WorldButtonInput {
  interaction: ButtonInteraction;
  ctx: AppContext;
  guildId: string;
  actor: MenuActor;
  parts: readonly string[];
}

const WORLD_NAV_VIEWS: Readonly<Record<string, MenuView>> = {
  events: { page: 'world_status' },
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
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '世界事件');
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

const WORLD_ROUTES: ActionRouteTable<WorldButtonInput> = {
  exact: {
    nav: async ({ interaction, ctx, guildId, actor, parts }) => {
      const target = parts[2];
      const nextView = target ? WORLD_NAV_VIEWS[target] : undefined;
      if (!nextView) return false;
      const disabledMsg = checkModuleDisabled(ctx, guildId, 'worldEvents', '世界事件');
      if (disabledMsg) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, { type: 'error', text: disabledMsg });
      }
      return updateMenu(interaction, ctx, guildId, actor, nextView);
    },

    world: handleWorldEventSection,
  },
};

export async function tryHandleWorldAndPredictionButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return dispatchByAction(parts[1], { interaction, ctx, guildId, actor, parts }, WORLD_ROUTES);
}
