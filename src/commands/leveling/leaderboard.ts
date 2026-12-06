import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { applyZh } from '../../ui/localization.js';
import {
  buildLeaderboardView,
  LEADERBOARD_MODULE_MAP,
  parseLeaderboardType,
} from '../../ui/menu/rankAndLeaderboardViews.js';
import { requireGuildMember, requireModuleEnabled } from '../guards.js';

export { LEADERBOARD_MODULE_MAP, parseLeaderboardType };

export const leaderboardCommand: CommandDefinition = {
  name: 'leaderboard',
  data: applyZh(
    new SlashCommandBuilder()
      .setName('leaderboard')
      .setDescription('查看经验、星币、成长或邀请排行榜')
      .addStringOption((opt) =>
        applyZh(
          opt
            .setName('type')
            .setDescription('排行榜类型')
            .addChoices(
              { name: '经验等级榜', value: 'xp' },
              { name: '星币富豪榜', value: 'coins' },
              { name: '成长数值榜', value: 'stat' },
              { name: '邀请贡献榜', value: 'invites' },
              { name: '信用分红榜', value: 'credit' },
              { name: '失信老赖黑榜', value: 'deadbeat' },
              { name: '下海捞金榜', value: 'hustle' },
              { name: '赌神盈利榜', value: 'gambling_profit' },
              { name: '慈善赌圣亏损榜', value: 'gambling_loss' },
              { name: 'RPG地牢榜', value: 'rpg' },
            ),
          '类型',
          '选择要查看的排行榜类型',
        ),
      ),
    '排行榜',
    '查看经验、星币、成长或邀请排行榜',
  ),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;

    const type = parseLeaderboardType(interaction.options.getString('type'));

    const modInfo = LEADERBOARD_MODULE_MAP[type];
    if (!(await requireModuleEnabled(interaction, ctx, modInfo.key, modInfo.name))) return;

    await interaction.reply({
      ...buildLeaderboardView(ctx, guildCtx.guildId, type, 1, undefined),
      flags: MessageFlags.Ephemeral,
    });
  },
};
