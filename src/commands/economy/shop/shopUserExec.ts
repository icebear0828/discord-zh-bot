import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { AppContext } from '../../../core/context.js';
import { executeShopPurchaseAndDeliverRole } from '../../../interactions/sharedActions/shopAndRoleActions.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createSuccessEmbed,
} from '../../../ui/embeds.js';
import { formatShopItemTag } from '../../../ui/menuShared.js';
import { truncateDescriptionLines } from '../../../ui/soloFormatters.js';

export async function executeShopList(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
): Promise<void> {
  const guildCfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const cfg = guildCfg.economy;
  const lvlCfg = guildCfg.leveling;

  const items = ctx.services.shop.listItems(guildId);
  if (items.length === 0) {
    await interaction.reply({
      embeds: [
        createInfoEmbed(
          '🛒 服务器商店',
          '商店目前空空如也，管理员可使用 `/菜单` → 管理后台「🛒 商店管理」或 `/商店 上架*` 添加商品。',
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const lines = items.map((item) => {
    const stockText = item.stock === null ? '无限' : `剩 ${item.stock}`;
    const typeTag = formatShopItemTag(item, lvlCfg.statName, lvlCfg.statUnit);
    return `**#${item.id} ${item.name}** — ${cfg.currencyEmoji} **${item.price}** ${cfg.currencyName}（${stockText}）\n> ${typeTag}${item.description ? ` · ${item.description}` : ''}`;
  });
  const desc = truncateDescriptionLines(
    lines,
    '\n\n',
    '\n\n使用 `/商店 购买 编号` 或前往 `/菜单` →「🛒 商店」购买。',
  );

  await interaction.reply({
    embeds: [createInfoEmbed('🛒 服务器商店', desc)],
    flags: MessageFlags.Ephemeral,
  });
}

export async function executeShopBuy(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildCtx: { guildId: string; member: GuildMember },
): Promise<void> {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildCtx.guildId).economy;
  const itemId = interaction.options.getInteger('id', true);
  const targetItem = ctx.repos.shop.getItemById(guildCtx.guildId, itemId);
  if (
    targetItem?.type === 'role' &&
    targetItem.roleId &&
    guildCtx.member.roles.cache.has(targetItem.roleId)
  ) {
    await interaction.reply({
      embeds: [
        createErrorEmbed(
          '❌ 无需重复购买',
          `你已经拥有身份组 <@&${targetItem.roleId}> 了（本次未扣款、未扣库存）。`,
        ),
      ],
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const ownedRoleIds = new Set<string>(guildCtx.member.roles.cache.keys());
  const result = await executeShopPurchaseAndDeliverRole({
    ctx,
    guildId: guildCtx.guildId,
    userId: interaction.user.id,
    actorDisplayName: interaction.user.displayName,
    itemId,
    ownedRoleIds,
    resolveMember: async () => guildCtx.member,
    surface: 'slash',
  });

  if (!result.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed(result.errorTitle, result.errorText)],
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({
    embeds: [
      createSuccessEmbed(
        '🛍️ 购买成功！',
        `已购买 **${result.res.item.name}**（花费 ${cfg.currencyEmoji} ${result.res.finalPrice}）\n${result.detail}\n剩余余额：**${result.res.balance}** ${cfg.currencyName}`,
      ),
    ],
    allowedMentions: { parse: [] },
  });
}
