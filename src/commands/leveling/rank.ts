import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { createErrorEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { buildPublicRankEmbed } from '../../ui/menu/rankAndLeaderboardViews.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { requireGuildMember, requireModuleEnabled } from '../guards.js';

export const rankCommand: CommandDefinition = {
  name: 'rank',
  data: applyZh(
    new SlashCommandBuilder()
      .setName('rank')
      .setDescription('查看自己或指定成员的等级、经验进度与活跃热度')
      .addUserOption((opt) =>
        applyZh(
          opt.setName('user').setDescription('要查看的成员（留空则看自己）'),
          '用户',
          '要查看的成员（留空则看自己）',
        ),
      ),
    '等级',
    '查看自己或指定成员的等级、经验进度与活跃热度',
  ),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;
    if (!(await requireModuleEnabled(interaction, ctx, 'leveling', '等级与热度'))) return;

    const target = interaction.options.getUser('user') ?? interaction.user;
    if (target.bot) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 无法查询', '机器人没有等级名片，请选择真实群友查询。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const targetActor: MenuActor = {
      id: target.id,
      displayName: target.displayName,
      avatarUrl: target.displayAvatarURL(),
      isAdmin: false,
    };
    const embed = buildPublicRankEmbed(ctx, guildCtx.guildId, targetActor);

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
