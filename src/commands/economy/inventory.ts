import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { MAX_TITLE_LENGTH } from '../../services/titleService.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createSuccessEmbed,
  formatDurationZh,
} from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { formatInventoryTypeLabel } from '../../ui/menuShared.js';
import { truncateDescriptionLines } from '../../ui/soloFormatters.js';
import { requireBotAdmin, requireGuildMember, requireModuleEnabled } from '../guards.js';

export const inventoryCommand: CommandDefinition = {
  name: 'inventory',
  data: applyZh(
    new SlashCommandBuilder()
      .setName('inventory')
      .setDescription('查看背包道具、激活经验卡或管理专属称号')
      .addSubcommand((sub) =>
        applyZh(sub.setName('list').setDescription('查看我拥有的道具与称号'), '列表', '查看我拥有的道具与称号'),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('use')
            .setDescription('使用背包中的道具（激活经验卡、佩戴称号或兑换自定义称号券）')
            .addIntegerOption((opt) =>
              applyZh(
                opt.setName('id').setDescription('背包道具编号').setMinValue(1).setRequired(true),
                '编号',
                '背包中显示的道具编号',
              ),
            )
            .addStringOption((opt) =>
              applyZh(
                opt
                  .setName('title')
                  .setDescription(`兑换自定义称号券时填写的自拟称号（1~${MAX_TITLE_LENGTH}字，可选）`)
                  .setMinLength(1)
                  .setMaxLength(MAX_TITLE_LENGTH),
                '称号文本',
                '使用自定义称号券时要兑换的称号内容',
              ),
            ),
          '使用',
          '使用背包中的道具',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('clear').setDescription('卸下当前佩戴的专属称号'),
          '卸下称号',
          '卸下当前佩戴的专属称号',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('grant')
            .setDescription('【管理】直接授予指定成员一个专属称号')
            .addUserOption((opt) =>
              applyZh(opt.setName('user').setDescription('目标成员').setRequired(true), '用户', '接收称号的成员'),
            )
            .addStringOption((opt) =>
              applyZh(
                opt
                  .setName('name')
                  .setDescription(`称号文本（1~${MAX_TITLE_LENGTH}字）`)
                  .setMinLength(1)
                  .setMaxLength(MAX_TITLE_LENGTH)
                  .setRequired(true),
                '名称',
                '称号文字',
              ),
            ),
          '授予称号',
          '【管理】直接授予指定成员一个专属称号',
        ),
      ),
    '背包',
    '查看背包道具、激活经验卡或管理专属称号',
  ),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;

    const sub = interaction.options.getSubcommand();

    if (sub === 'grant') {
      const adminCtx = await requireBotAdmin(interaction, ctx);
      if (!adminCtx) return;

      const user = interaction.options.getUser('user', true);
      if (user.bot) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 无法授予', '不能给机器人授予专属称号，请选择真实群友。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const name = interaction.options.getString('name', true);
      const granted = ctx.services.title.grantTitle(adminCtx.guildId, user.id, name);
      if (!granted.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 称号无效', `称号长度需在 1 ~ ${MAX_TITLE_LENGTH} 个字之间。`)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [
          createSuccessEmbed(
            granted.created ? '✅ 称号授予成功' : 'ℹ️ 成员已拥有该称号',
            `已为 <@${user.id}> 添加称号 **「${granted.title}」**。`,
          ),
        ],
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (!(await requireModuleEnabled(interaction, ctx, 'economy', '经济系统'))) return;

    if (sub === 'clear') {
      ctx.services.title.clearTitle(guildCtx.guildId, interaction.user.id);
      await interaction.reply({
        embeds: [createSuccessEmbed('✅ 已卸下称号', '已清除当前佩戴的展示称号。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'list') {
      const profile = ctx.repos.profile.getOrCreate(guildCtx.guildId, interaction.user.id);
      const items = ctx.services.shop.listInventory(guildCtx.guildId, interaction.user.id);
      if (items.length === 0) {
        await interaction.reply({
          embeds: [createInfoEmbed('🎒 我的背包', '背包里还没有道具，去 `/商店 列表` 逛逛吧！')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const lines = items.map((item) => {
        const typeLabel = formatInventoryTypeLabel(item.itemType);
        const equippedTag =
          item.itemType === 'title' && profile.equippedTitle === item.itemName
            ? ' **(当前佩戴)**'
            : '';
        return `**#${item.id}** [${typeLabel}] **${item.itemName}** × ${item.quantity}${equippedTag}`;
      });
      const desc = truncateDescriptionLines(
        lines,
        '\n',
        '\n\n使用 `/背包 使用 编号` 激活经验卡/佩戴称号，`/背包 卸下称号` 清除佩戴；兑换自定义称号券请附带 `称号文本` 参数或前往 `/菜单` →「🎒 背包与称号」。',
      );
      await interaction.reply({
        embeds: [createInfoEmbed('🎒 我的背包', desc)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'use') {
      const invId = interaction.options.getInteger('id', true);
      const customTitle = interaction.options.getString('title');
      const existing = ctx.repos.shop.getInventoryItem(guildCtx.guildId, interaction.user.id, invId);

      if (existing && existing.quantity > 0 && existing.itemType === 'custom_title') {
        if (!customTitle || customTitle.trim().length === 0) {
          await interaction.reply({
            embeds: [
              createErrorEmbed(
                '✍️ 请提供称号文本',
                `道具 **#${invId}** 是自定义称号券，请使用 \`/背包 使用 编号:${invId} 称号文本:你的称号\`（1~${MAX_TITLE_LENGTH}字）直接兑换，或在 \`/菜单\` →「🎒 背包与称号」弹窗兑换。`,
              ),
            ],
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        const redeemRes = ctx.services.shop.redeemCustomTitleVoucher(
          guildCtx.guildId,
          interaction.user.id,
          invId,
          customTitle,
        );
        if (!redeemRes.ok) {
          const reasonMap: Record<typeof redeemRes.reason, string> = {
            not_found: '未找到该自定义称号券或数量不足。',
            unsupported_item: '该道具不支持此操作。',
            already_owned: `你已经拥有称号「${customTitle.trim()}」了，请换一个独一无二的称号。`,
            invalid_title: `自定义称号长度需在 1 ~ ${MAX_TITLE_LENGTH} 个字之间。`,
            boost_multiplier_conflict: '当前经验卡倍率冲突。',
          };
          await interaction.reply({
            embeds: [createErrorEmbed('❌ 兑换失败', reasonMap[redeemRes.reason])],
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        await interaction.reply({
          embeds: [
            createSuccessEmbed(
              '🏷️ 自定义称号已兑换并佩戴！',
              `已消耗称号券，为你解锁并自动佩戴专属称号 **「${redeemRes.equippedTitle}」**！`,
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const res = ctx.services.shop.useInventoryItem(
        guildCtx.guildId,
        interaction.user.id,
        invId,
      );

      if (!res.ok) {
        let errText = '未找到该背包道具或数量不足。';
        if (res.reason === 'unsupported_item') {
          errText = '自定义称号券请使用 `/背包 使用 编号 称号文本` 或前往 `/菜单` →「🎒 背包与称号」兑换。';
        } else if (res.reason === 'boost_multiplier_conflict') {
          const remainMs = Math.max(0, (res.activeBoostExpiresAt ?? 0) - Date.now());
          errText = `当前已有 **${res.activeBoostMultiplier ?? ''}x** 经验加成卡生效中（剩余 ${formatDurationZh(remainMs)}），不同倍率经验卡不可混叠使用，请等待当前加成结束后再激活！`;
        }
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 使用失败', errText)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (res.boostMultiplier && res.boostExpiresAt) {
        const remaining = Math.max(0, res.boostExpiresAt - Date.now());
        await interaction.reply({
          embeds: [
            createSuccessEmbed(
              '⚡ 经验加成卡已激活！',
              `已生效 **${res.boostMultiplier}x** 经验倍率，剩余持续时间：**${formatDurationZh(remaining)}**。`,
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (res.equippedTitle) {
        await interaction.reply({
          embeds: [
            createSuccessEmbed('🏷️ 称号已佩戴', `已将当前展示称号切换为 **「${res.equippedTitle}」**。`),
          ],
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  },
};
