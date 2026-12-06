import type { GuildMember, MessageCreateOptions } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { computeRoleDiff } from '../../services/rolePanelService.js';
import type { BuyResult } from '../../services/shopService.js';
import { createSuccessEmbed } from '../../ui/embeds.js';
import { formatShopBuyError } from '../../ui/menuShared.js';

export type ShopPurchaseExecutionResult =
  | {
      ok: true;
      res: Extract<BuyResult, { ok: true }>;
      detail: string;
      highlightBroadcast?: MessageCreateOptions;
      deferred: boolean;
    }
  | {
      ok: false;
      reason: string;
      errorTitle: string;
      errorText: string;
      deferred: boolean;
    };

export function formatShopPurchaseOutcome(
  res: Extract<BuyResult, { ok: true }>,
  actorDisplayName: string,
  lvlCfg: { statName: string; statUnit: string },
  surface: 'slash' | 'menu',
): { detail: string; highlightBroadcast?: MessageCreateOptions } {
  if (res.grantRoleId) {
    return {
      detail:
        surface === 'menu'
          ? `已自动发放身份组 <@&${res.grantRoleId}>。`
          : `已为你发放身份组 <@&${res.grantRoleId}>。`,
    };
  }
  if (res.equippedTitle) {
    return {
      detail:
        surface === 'menu'
          ? `已解锁并自动佩戴称号 **「${res.equippedTitle}」**！`
          : `已为你解锁并自动佩戴称号 **「${res.equippedTitle}」**！`,
    };
  }
  if (res.statBoostResult) {
    const s = res.statBoostResult;
    const header =
      s.outcome === 'crit'
        ? surface === 'menu'
          ? `💥 **触发双倍暴击！** ${lvlCfg.statName} **+${s.delta}** ${lvlCfg.statUnit}`
          : `💥 **触发暴击翻倍！** ${lvlCfg.statName} **+${s.delta}** ${lvlCfg.statUnit}`
        : s.outcome === 'backfire'
          ? `😵 **${surface === 'menu' ? '轻微反噬' : '发生轻微反噬'}！** ${lvlCfg.statName} **${s.delta >= 0 ? `+${s.delta}` : s.delta}** ${lvlCfg.statUnit}`
          : `✨ **${surface === 'menu' ? '效果生效' : '药效生效'}！** ${lvlCfg.statName} **+${s.delta}** ${lvlCfg.statUnit}`;
    const detail =
      surface === 'menu'
        ? `${header}（当前 **${s.newStatValue}** ${lvlCfg.statUnit}，今日剩余 **${s.dailyLimit - s.usedToday}/${s.dailyLimit}** 次）`
        : `${header}\n当前${lvlCfg.statName}：**${s.newStatValue}** ${lvlCfg.statUnit}（今日已用 ${s.usedToday}/${s.dailyLimit} 次）`;
    const highlightBroadcast =
      s.outcome === 'crit'
        ? {
            embeds: [
              createSuccessEmbed(
                '💥 商店道具大暴击！',
                `**${actorDisplayName}** 使用了【**${res.item.name}**】触发 **2x 暴击**，${lvlCfg.statName}暴增 **+${s.delta}** ${lvlCfg.statUnit}（现已达 **${s.newStatValue}** ${lvlCfg.statUnit}）！`,
              ),
            ],
          }
        : undefined;
    return { detail, highlightBroadcast };
  }
  if (res.petXpResult) {
    const p = res.petXpResult;
    return {
      detail: `🐾 出战宠物 **${p.petName}** 获得 **+${p.xpGained} XP**${p.levelsGained > 0 ? `，升级至 **Lv.${p.newLevel}**（连升 ${p.levelsGained} 级）！` : '！'}`,
    };
  }
  if (res.creditBoostResult) {
    const c = res.creditBoostResult;
    return {
      detail:
        surface === 'menu'
          ? `🧾 信用分 **+${c.delta}**（当前 **${c.newScore}** · ${c.tierLabel}，今日剩余 **${c.dailyLimit - c.usedToday}/${c.dailyLimit}** 次）！`
          : `🧾 信用分 **+${c.delta}**（当前 **${c.newScore}** · ${c.tierLabel}，今日已用 ${c.usedToday}/${c.dailyLimit} 次）！`,
    };
  }
  if (res.rpgSupplyResult) {
    const r = res.rpgSupplyResult;
    const parts: string[] = [];
    if (r.staminaGained > 0) parts.push(`恢复体力 **+${r.staminaGained}**（现 **${r.newStamina}** 点）`);
    if (r.droppedItem) parts.push(`获得装备 **[${r.droppedItem.rarity}] ${r.droppedItem.name}**`);
    return {
      detail: `⚔️ 西幻 RPG 补给已${surface === 'menu' ? '到账' : '送达'}：${parts.join('，')}！`,
    };
  }
  if (res.cpAffinityResult) {
    const cp = res.cpAffinityResult;
    const titleNote =
      cp.unlockedTitles.length > 0 ? `（解锁双人称号：**${cp.unlockedTitles.join('、')}**）` : '';
    return {
      detail: `💞 与 <@${cp.partnerId}> 的亲密度 **+${cp.affinityGained}**（现 **${cp.newAffinity}**）${titleNote}！`,
    };
  }
  if (res.mysteryBoxResult) {
    const detail =
      surface === 'menu'
        ? `🎁 **盲盒开启**：${res.mysteryBoxResult.summary}`
        : `🎁 **盲盒开启结果**：${res.mysteryBoxResult.summary}`;
    const highlightBroadcast = res.mysteryBoxResult.isJackpot
      ? {
          embeds: [
            createSuccessEmbed(
              '🎁 神秘盲盒欧皇降临！',
              `**${actorDisplayName}** 开启【**${res.item.name}**】开出大奖！\n${res.mysteryBoxResult.summary}`,
            ),
          ],
        }
      : undefined;
    return { detail, highlightBroadcast };
  }
  if (res.customTitleVoucher) {
    return {
      detail: '🎫 自定义称号券已放入你的 `/背包`，请前往 `/菜单` →「🎒 背包与称号」兑换自拟称号！',
    };
  }
  return {
    detail:
      surface === 'menu'
        ? '道具已放入你的背包，随时可切换到「🎒 背包与称号」激活使用！'
        : '经验卡已放入你的 `/背包`，随时可使用激活！',
  };
}

export async function executeShopPurchaseAndDeliverRole(params: {
  ctx: AppContext;
  guildId: string;
  userId: string;
  actorDisplayName: string;
  itemId: number;
  ownedRoleIds?: ReadonlySet<string>;
  resolveMember: () => Promise<GuildMember | null>;
  onBeforeRoleDelivery?: () => Promise<void>;
  surface: 'slash' | 'menu';
}): Promise<ShopPurchaseExecutionResult> {
  const {
    ctx,
    guildId,
    userId,
    actorDisplayName,
    itemId,
    ownedRoleIds,
    resolveMember,
    onBeforeRoleDelivery,
    surface,
  } = params;
  const guildCfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const cfg = guildCfg.economy;
  const lvlCfg = guildCfg.leveling;

  const res = ctx.services.shop.buyItem(
    guildId,
    userId,
    itemId,
    Date.now(),
    Math.random,
    ownedRoleIds,
  );
  if (!res.ok) {
    return {
      ok: false,
      reason: res.reason,
      errorTitle: '❌ 购买失败',
      errorText: formatShopBuyError(res.reason, cfg.currencyName, res.dailyLimit, res.requiredRoleId),
      deferred: false,
    };
  }

  let deferred = false;
  if (res.grantRoleId) {
    if (onBeforeRoleDelivery) {
      await onBeforeRoleDelivery();
      deferred = true;
    }
    const member = await resolveMember();
    if (!member) {
      ctx.services.shop.refundRolePurchase(guildId, userId, res.item.id, res.finalPrice ?? res.item.price);
      return {
        ok: false,
        reason: 'member_not_found',
        errorTitle: '⚠️ 购买失败（已自动退款）',
        errorText: '无法获取成员身份信息，已自动全额退款。',
        deferred,
      };
    }

    if (member.roles.cache.has(res.grantRoleId)) {
      ctx.services.shop.refundRolePurchase(guildId, userId, res.item.id, res.finalPrice ?? res.item.price);
      return {
        ok: false,
        reason: 'already_owned',
        errorTitle: '❌ 无需重复购买',
        errorText: formatShopBuyError('already_owned', cfg.currencyName),
        deferred,
      };
    }

    try {
      await member.roles.add(res.grantRoleId, `购买商店商品 #${res.item.id}`);
    } catch {
      ctx.services.shop.refundRolePurchase(guildId, userId, res.item.id, res.finalPrice ?? res.item.price);
      return {
        ok: false,
        reason: 'role_grant_failed',
        errorTitle: '⚠️ 身份组发放失败（已自动退款）',
        errorText: `身份组发放失败（机器人权限不足或身份组层级过低），已自动全额退还${cfg.currencyName}与库存。请联系管理员调高 Bot 身份组顺序。`,
        deferred,
      };
    }
  }

  const { detail, highlightBroadcast } = formatShopPurchaseOutcome(
    res,
    actorDisplayName,
    lvlCfg,
    surface,
  );
  return { ok: true, res, detail, highlightBroadcast, deferred };
}

export type ApplyRolePanelDiffResult =
  | {
      ok: true;
      added: string[];
      removed: string[];
      nextRoleIds: string[];
      summaryText: string | null;
    }
  | {
      ok: false;
      reason: 'panel_not_found' | 'role_api_error';
      errorTitle: string;
      errorText: string;
    };

/**
 * Applies role-panel add/remove diffs against Discord member roles.
 * IMPORTANT (Discord 10062 rule): Callers MUST defer (`deferReply` / `deferUpdate`)
 * BEFORE invoking this helper.
 */
export async function applyRolePanelDiff(params: {
  ctx: AppContext;
  guildId: string;
  panelId: number;
  member: GuildMember;
  selectedRoleIds: readonly string[];
  trigger: 'button' | 'select';
  reason: string;
}): Promise<ApplyRolePanelDiffResult> {
  const { ctx, guildId, panelId, member, selectedRoleIds, trigger, reason } = params;
  const data = ctx.services.rolePanel.getPanelWithOptions(guildId, panelId);
  if (!data) {
    return {
      ok: false,
      reason: 'panel_not_found',
      errorTitle: '❌ 面板不存在',
      errorText: '该自助身份组面板已被管理员删除。',
    };
  }

  const panelRoleIds = data.options.map((o) => o.roleId);
  const currentRoles = [...member.roles.cache.keys()];
  const diff = computeRoleDiff(
    panelRoleIds,
    currentRoles,
    selectedRoleIds,
    trigger,
    data.panel.selectionMode,
  );

  try {
    if (diff.toRemove.length > 0) {
      await member.roles.remove(diff.toRemove, reason);
    }
    if (diff.toAdd.length > 0) {
      await member.roles.add(diff.toAdd, reason);
    }
  } catch {
    return {
      ok: false,
      reason: 'role_api_error',
      errorTitle: '⚠️ 身份组更新失败',
      errorText:
        '身份组更新失败：机器人缺少「管理身份组」权限，或 Bot 自身身份组排序低于目标身份组。请联系管理员在服务器设置中把 Bot 身份组拖动到目标身份组上方。',
    };
  }

  const removeSet = new Set(diff.toRemove);
  const nextRoleIds = [
    ...new Set([...currentRoles.filter((id) => !removeSet.has(id)), ...diff.toAdd]),
  ];
  const changeParts: string[] = [];
  if (diff.toAdd.length > 0) {
    changeParts.push(`✅ 已领取：${diff.toAdd.map((r) => `<@&${r}>`).join('、')}`);
  }
  if (diff.toRemove.length > 0) {
    changeParts.push(`➖ 已移除：${diff.toRemove.map((r) => `<@&${r}>`).join('、')}`);
  }

  return {
    ok: true,
    added: diff.toAdd,
    removed: diff.toRemove,
    nextRoleIds,
    summaryText: changeParts.length > 0 ? changeParts.join('\n') : null,
  };
}
