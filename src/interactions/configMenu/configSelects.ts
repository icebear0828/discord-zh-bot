import type {
  ChannelSelectMenuInteraction,
  RoleSelectMenuInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor, MenuFeedback, MenuView } from '../../ui/menuShared.js';
import { dispatchByAction, type ActionRouteTable } from '../menu/subRouter.js';
import {
  ADMIN_DENIED_FEEDBACK,
  parsePositiveInt,
} from '../menuHelpers.js';
import { buildLevelRewardAddModal } from './configModalBuilders.js';
import { buildShopRoleModal } from './configShopModalBuilders.js';

interface StringSelectInput {
  interaction: StringSelectMenuInteraction;
  ctx: AppContext;
  guildId: string;
  actor: MenuActor;
  parts: readonly string[];
  selected: string | undefined;
}

async function updateMenu(
  interaction: StringSelectMenuInteraction | ChannelSelectMenuInteraction | RoleSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  view: MenuView,
  feedback?: MenuFeedback,
): Promise<true> {
  await interaction.update(buildMenuMessage(ctx, guildId, actor, view, feedback));
  return true;
}

const STRING_SELECT_ROUTES: ActionRouteTable<StringSelectInput> = {
  exact: {
    admin_shop_del: async ({ interaction, ctx, guildId, actor, parts, selected }) => {
      if (!actor.isAdmin) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK);
      }
      const listPage = parsePositiveInt(parts[2] ?? '') ?? 1;
      const itemId = parsePositiveInt(selected ?? '');
      if (!itemId) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'admin_shop', listPage }, { type: 'error', text: '无效的商品编号。' });
      }
      const targetItem = ctx.repos.shop.getItemById(guildId, itemId);
      if (!targetItem) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'admin_shop', listPage }, { type: 'error', text: `未找到商品 **#${itemId}**。` });
      }
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'admin_shop', listPage, confirmDeleteItemId: itemId },
        {
          type: 'info',
          text: `⚠️ 确认下架商店商品 **#${targetItem.id}「${targetItem.name}」**？点击下方「✅ 确认下架」完成操作。`,
        },
      );
    },

    admin_lvl_reward_del: async ({ interaction, ctx, guildId, actor, parts, selected }) => {
      if (!actor.isAdmin) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK);
      }
      const listPage = parsePositiveInt(parts[2] ?? '') ?? 1;
      const level = parsePositiveInt(selected ?? '');
      if (!level) {
        return updateMenu(interaction, ctx, guildId, actor, { page: 'admin_lvl_rewards', listPage }, { type: 'error', text: '无效的等级参数。' });
      }
      const removed = ctx.repos.profile.removeLevelReward(guildId, level);
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'admin_lvl_rewards', listPage },
        removed
          ? { type: 'success', text: `已移除 **Lv.${level}** 的升级身份组奖励。` }
          : { type: 'error', text: `未找到 Lv.${level} 的奖励记录。` },
      );
    },
  },
};

export async function tryHandleConfigMenuStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return dispatchByAction(
    parts[1],
    { interaction, ctx, guildId, actor, parts, selected: interaction.values[0] },
    STRING_SELECT_ROUTES,
  );
}

export async function tryHandleConfigMenuChannelSelect(
  interaction: ChannelSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  if (parts[1] !== 'chan') {
    return false;
  }
  const target = parts[2];
  if (target !== 'admin_lvl_announce' && target !== 'admin_games_event') {
    return false;
  }

  if (!actor.isAdmin) {
    return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK);
  }

  const channelId = interaction.values[0] ?? null;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  if (target === 'admin_lvl_announce') {
    ctx.repos.guildConfig.updateLeveling(guildId, {
      ...cfg.leveling,
      announceChannelId: channelId,
    });
    return updateMenu(
      interaction,
      ctx,
      guildId,
      actor,
      { page: 'admin_lvl' },
      {
        type: 'success',
        text: channelId
          ? `已将升级播报频道设为 <#${channelId}>。`
          : '已清空固定升级播报频道，将在成员当前发言频道发送通知。',
      },
    );
  }

  ctx.repos.guildConfig.updateGames(guildId, {
    ...cfg.games,
    eventChannelId: channelId,
  });
  return updateMenu(
    interaction,
    ctx,
    guildId,
    actor,
    { page: 'admin_games' },
    {
      type: 'success',
      text: channelId
        ? `已将世界事件指定频道设为 <#${channelId}>。`
        : '已清空世界事件指定频道，将自动锁定 #游戏聊天（未找到则暂停刷出）。',
    },
  );
}

export async function tryHandleConfigMenuRoleSelect(
  interaction: RoleSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  const actionType = parts[2];
  if (actionType !== 'admin_lvl_reward_add' && actionType !== 'admin_shop_add_role') {
    return false;
  }

  if (!actor.isAdmin) {
    return updateMenu(interaction, ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK);
  }

  const roleId = interaction.values[0];
  if (!roleId) return true;
  const selectedRole = interaction.roles.get(roleId);

  if (actionType === 'admin_shop_add_role') {
    if (roleId === guildId || selectedRole?.managed) {
      return updateMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'admin_shop' },
        { type: 'error', text: '不能将 `@everyone` 或机器人/系统托管身份组上架到商店。' },
      );
    }
    const defaultName = selectedRole?.name ? `身份组：${selectedRole.name}` : '';
    await interaction.showModal(buildShopRoleModal(roleId, defaultName));
    return true;
  }

  if (roleId === guildId || selectedRole?.managed) {
    return updateMenu(
      interaction,
      ctx,
      guildId,
      actor,
      { page: 'admin_lvl_rewards' },
      { type: 'error', text: '不能将 `@everyone` 或机器人/系统托管身份组设为升级奖励。' },
    );
  }
  await interaction.showModal(buildLevelRewardAddModal(roleId));
  return true;
}
