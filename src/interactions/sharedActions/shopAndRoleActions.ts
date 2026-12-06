import type { GuildMember, MessageCreateOptions } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { BuyResult } from '../../services/shopService.js';
import { createSuccessEmbed } from '../../ui/embeds.js';
import { formatShopBuyError } from '../../ui/menuShared.js';

type ShopPurchaseExecutionResult =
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

function formatShopPurchaseOutcome(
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
