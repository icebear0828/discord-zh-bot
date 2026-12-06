import type { GuildMember } from 'discord.js';
import type { ModuleKey } from '../../../config/defaults.js';
import { formatDurationZh } from '../../../ui/embeds.js';
import { buildMenuMessage } from '../../../ui/menuBuilder.js';
import { formatShopBuyError, type MenuFeedback, type MenuView } from '../../../ui/menuShared.js';
import {
  ADMIN_DENIED_FEEDBACK,
  checkModuleDisabled,
  parsePositiveInt,
  safeEditOrFollowUp,
  sendPublicBroadcast,
} from '../../menuHelpers.js';
import { executeShopPurchaseAndDeliverRole } from '../../sharedActions/shopAndRoleActions.js';
import { dispatchByAction, type ActionRouteTable } from '../subRouter.js';
import {
  buildCustomTitleModal,
  LEADERBOARD_MODULE_MAP,
  parseLeaderboardType,
  parseSocialAction,
  VALID_MODULE_KEYS,
  type MenuStringSelectContext,
} from './menuSharedModalsAndParsers.js';

async function updateSelectPage(
  input: MenuStringSelectContext,
  view: MenuView,
  feedback?: MenuFeedback,
): Promise<void> {
  await input.interaction.update(
    buildMenuMessage(input.ctx, input.guildId, input.actor, view, feedback),
  );
}

async function handleLeaderboardSelect(input: MenuStringSelectContext): Promise<void> {
  const { ctx, guildId, selected } = input;
  if (!selected) return;
  if (selected === 'cp_lb') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'petsAndCp', '关系与宠物');
    if (disabledMsg) {
      await updateSelectPage(input, { page: 'home' }, { type: 'error', text: disabledMsg });
      return;
    }
    await updateSelectPage(input, { page: 'cp_lb', lbPage: 1 });
    return;
  }
  if (selected === 'bounty') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'socialGames', '整蛊与博弈');
    if (disabledMsg) {
      await updateSelectPage(input, { page: 'home' }, { type: 'error', text: disabledMsg });
      return;
    }
    await updateSelectPage(input, { page: 'bounty' });
    return;
  }
  const lbType = parseLeaderboardType(selected);
  const mod = LEADERBOARD_MODULE_MAP[lbType];
  const disabledMsg = checkModuleDisabled(ctx, guildId, mod.key, mod.name);
  if (disabledMsg) {
    await updateSelectPage(input, { page: 'home' }, { type: 'error', text: disabledMsg });
    return;
  }
  await updateSelectPage(input, { page: 'leaderboard', lbType, lbPage: 1 });
}

async function handleAdminToggleModSelect(input: MenuStringSelectContext): Promise<void> {
  const { ctx, guildId, actor, selected } = input;
  if (!actor.isAdmin) {
    await updateSelectPage(input, { page: 'home' }, ADMIN_DENIED_FEEDBACK);
    return;
  }
  if (!selected || !VALID_MODULE_KEYS.has(selected)) {
    await updateSelectPage(input, { page: 'admin_mod' }, { type: 'error', text: '无效的功能模块标识。' });
    return;
  }
  const modKey = selected as ModuleKey;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const next = !cfg.modules[modKey];
  ctx.repos.guildConfig.updateModules(guildId, { ...cfg.modules, [modKey]: next });
  await updateSelectPage(input, { page: 'admin_mod' }, {
    type: 'success',
    text: `已将模块 **${modKey}** 切换为：**${next ? '开启' : '关闭'}**。`,
  });
}

async function handleSocialActSelect(input: MenuStringSelectContext): Promise<void> {
  const disabledMsg = checkModuleDisabled(input.ctx, input.guildId, 'fun', '娱乐互动');
  if (disabledMsg) {
    await updateSelectPage(input, { page: 'home' }, { type: 'error', text: disabledMsg });
    return;
  }
  await updateSelectPage(input, { page: 'social', action: parseSocialAction(input.selected) });
}

async function handleShopBuySelect(input: MenuStringSelectContext): Promise<void> {
  const { interaction, ctx, guildId, actor, parts, selected } = input;
  const listPage = parsePositiveInt(parts[2] ?? '') ?? 1;
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    await updateSelectPage(input, { page: 'shop', listPage }, { type: 'error', text: disabledMsg });
    return;
  }

  const itemId = parsePositiveInt(selected ?? '');
  if (!itemId) {
    await updateSelectPage(input, { page: 'shop', listPage }, { type: 'error', text: '无效的商品编号。' });
    return;
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const item = ctx.repos.shop.getItemById(guildId, itemId);

  if (item?.type === 'custom_title') {
    if (item.stock !== null && item.stock <= 0) {
      await updateSelectPage(input, { page: 'shop', listPage }, {
        type: 'error',
        text: formatShopBuyError('out_of_stock', cfg.currencyName),
      });
      return;
    }
    const profile = ctx.repos.profile.getOrCreate(guildId, actor.id);
    if (profile.coins < item.price) {
      await updateSelectPage(input, { page: 'shop', listPage }, {
        type: 'error',
        text: formatShopBuyError('insufficient_funds', cfg.currencyName),
      });
      return;
    }
    await interaction.showModal(buildCustomTitleModal(`menu:modal_sub:shop_custom_title:${item.id}`));
    return;
  }

  const ownedRoleIds = actor.roleIds ? new Set(actor.roleIds) : undefined;
  const result = await executeShopPurchaseAndDeliverRole({
    ctx,
    guildId,
    userId: actor.id,
    actorDisplayName: actor.displayName,
    itemId,
    ownedRoleIds,
    onBeforeRoleDelivery: async () => {
      await interaction.deferUpdate();
    },
    resolveMember: async (): Promise<GuildMember | null> => {
      if (interaction.inCachedGuild()) return interaction.member;
      if (interaction.guild) {
        return interaction.guild.members.fetch(actor.id).catch(() => null);
      }
      return null;
    },
    surface: 'menu',
  });

  if (!result.ok) {
    const errMsg = buildMenuMessage(ctx, guildId, actor, { page: 'shop', listPage }, {
      type: 'error',
      text: result.errorText,
    });
    if (result.deferred) {
      await safeEditOrFollowUp(interaction, errMsg);
    } else {
      await interaction.update(errMsg);
    }
    return;
  }

  const okMsg = buildMenuMessage(ctx, guildId, actor, { page: 'shop', listPage }, {
    type: 'success',
    text: `购买成功：**${result.res.item.name}**（花费 ${cfg.currencyEmoji} ${result.res.finalPrice}）\n${result.detail}\n剩余现金：**${result.res.balance}**。`,
  });
  if (result.deferred) {
    await safeEditOrFollowUp(interaction, okMsg);
  } else {
    await interaction.update(okMsg);
  }
  if (result.highlightBroadcast) {
    await sendPublicBroadcast(interaction, result.highlightBroadcast);
  }
}

async function handleBagUseSelect(input: MenuStringSelectContext): Promise<void> {
  const { interaction, ctx, guildId, actor, parts, selected } = input;
  const listPage = parsePositiveInt(parts[2] ?? '') ?? 1;
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    await updateSelectPage(input, { page: 'bag', listPage }, { type: 'error', text: disabledMsg });
    return;
  }

  const invId = parsePositiveInt(selected ?? '');
  if (!invId) {
    await updateSelectPage(input, { page: 'bag', listPage }, { type: 'error', text: '无效的背包道具编号。' });
    return;
  }

  const existingInv = ctx.repos.shop.getInventoryItem(guildId, actor.id, invId);
  if (existingInv?.itemType === 'custom_title' && existingInv.quantity > 0) {
    await interaction.showModal(buildCustomTitleModal(`menu:modal_sub:bag_custom_title:${existingInv.id}`));
    return;
  }

  const res = ctx.services.shop.useInventoryItem(guildId, actor.id, invId);
  if (!res.ok) {
    const errMap: Record<string, string> = {
      not_found: '未找到该道具或数量不足。',
      unsupported_item: '该道具暂不支持在此直接使用。',
      boost_multiplier_conflict:
        '当前已有不同倍率的经验加成卡生效中，需等待当前经验卡到期后再使用其他倍率卡（未消耗）。',
    };
    await updateSelectPage(input, { page: 'bag', listPage }, {
      type: 'error',
      text: errMap[res.reason] ?? '未找到该道具或数量不足。',
    });
    return;
  }

  const text =
    res.boostMultiplier && res.boostExpiresAt
      ? `⚡ 经验加成卡已激活！生效 **${res.boostMultiplier}x** 倍率，剩余 **${formatDurationZh(Math.max(0, res.boostExpiresAt - Date.now()))}**。`
      : res.equippedTitle
        ? `🏷️ 已将展示称号切换为 **「${res.equippedTitle}」**！`
        : '道具使用成功！';

  await updateSelectPage(input, { page: 'bag', listPage }, { type: 'success', text });
}

const STRING_SELECT_ROUTES: ActionRouteTable<MenuStringSelectContext> = {
  exact: {
    lb_select: handleLeaderboardSelect,
    admin_toggle_mod: handleAdminToggleModSelect,
    social_act: handleSocialActSelect,
    shop_buy: handleShopBuySelect,
    bag_use: handleBagUseSelect,
  },
};

export async function tryHandleMenuStringSelect(input: MenuStringSelectContext): Promise<boolean> {
  return dispatchByAction(input.parts[1], input, STRING_SELECT_ROUTES);
}
