import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { MAX_SOLO_GAMBLE_BET } from '../../config/economyConstants.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { buildBlackjackResponse } from '../../interactions/menu/handlers/soloGameButtons.js';
import { getActor, sendPublicBroadcast } from '../../interactions/menuHelpers.js';
import { createErrorEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { buildBlackjackView } from '../../ui/menu/soloAndGambleViews.js';
import { formatBlackjackActionError } from '../../ui/soloFormatters.js';
import { requireGuildMember, requireModuleEnabled } from '../guards.js';

export const blackjackCommand: CommandDefinition = {
  name: 'blackjack',
  data: applyZh(
    new SlashCommandBuilder()
      .setName('blackjack')
      .setDescription('开始一局互动二十一点扑克（过程私密，结束公屏战报）')
      .addIntegerOption((opt) =>
        applyZh(
          opt
            .setName('bet')
            .setDescription(`下注金额（1 ~ ${MAX_SOLO_GAMBLE_BET.toLocaleString()}）`)
            .setMinValue(1)
            .setMaxValue(MAX_SOLO_GAMBLE_BET)
            .setRequired(true),
          '下注',
          '下注的星币数量',
        ),
      ),
    '二十一点',
    '开始一局互动二十一点扑克（过程私密，结束公屏战报）',
  ),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;
    if (!(await requireModuleEnabled(interaction, ctx, 'economy', '经济系统'))) return;

    const cfg = ctx.repos.guildConfig.getOrCreate(guildCtx.guildId).economy;
    const actor = getActor(interaction, ctx, guildCtx.guildId);
    const activeGame = ctx.services.blackjack.getActiveGame(guildCtx.guildId, interaction.user.id);
    if (activeGame) {
      await interaction.reply({
        ...buildBlackjackView(
          ctx,
          guildCtx.guildId,
          actor,
          { page: 'bj' },
          {
            type: 'info',
            text: '🔄 检测到你有一局未结束的二十一点，已为你恢复当前牌局继续游戏！',
          },
        ),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const bet = interaction.options.getInteger('bet', true);
    const res = ctx.services.blackjack.startGame(guildCtx.guildId, interaction.user.id, bet);

    if (!res.ok) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '❌ 无法开局',
            formatBlackjackActionError(res.reason, bet, cfg.currencyName),
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const out = buildBlackjackResponse(ctx, guildCtx.guildId, actor, res);
    await interaction.reply({
      ...out.msg,
      flags: MessageFlags.Ephemeral,
    });

    if (out.highlight) {
      await sendPublicBroadcast(interaction, out.highlight);
    }
  },
};
