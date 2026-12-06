import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { MAX_COIN_AMOUNT } from '../../config/economyConstants.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { createAndAnnounceOpenDuel } from '../../interactions/sharedActions/gamesAndDuelActions.js';
import { createErrorEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { requireGuildMember, requireModuleEnabled } from '../guards.js';

export const duelCommand: CommandDefinition = {
  name: 'duel',
  data: applyZh(
    new SlashCommandBuilder()
      .setName('duel')
      .setDescription('发起骰子决斗或 1v1 俄罗斯轮盘决斗')
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('dice')
            .setDescription('发起 3 骰押注决斗')
            .addUserOption((opt) =>
              applyZh(
                opt.setName('opponent').setDescription('要挑战的群友').setRequired(true),
                '对手',
                '要挑战的群友',
                '對手',
                '要挑戰的群友',
              ),
            )
            .addIntegerOption((opt) =>
              applyZh(
                opt
                  .setName('bet')
                  .setDescription(`赌注金额（1 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`)
                  .setMinValue(1)
                  .setMaxValue(MAX_COIN_AMOUNT)
                  .setRequired(true),
                '赌注',
                `赌注金额（1 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`,
                '賭注',
                `賭注金額（1 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`,
              ),
            ),
          '骰子',
          '发起 3 骰押注决斗',
          '骰子',
          '發起 3 骰押注決鬥',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('roulette')
            .setDescription('发起 1v1 俄罗斯轮盘押注决斗（支持 1~3 发实弹）')
            .addUserOption((opt) =>
              applyZh(
                opt.setName('opponent').setDescription('要挑战的群友').setRequired(true),
                '对手',
                '要挑战的群友',
                '對手',
                '要挑戰的群友',
              ),
            )
            .addIntegerOption((opt) =>
              applyZh(
                opt
                  .setName('bet')
                  .setDescription(`赌注金额（50 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`)
                  .setMinValue(50)
                  .setMaxValue(MAX_COIN_AMOUNT)
                  .setRequired(true),
                '赌注',
                `赌注金额（50 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`,
                '賭注',
                `賭注金額（50 ~ ${MAX_COIN_AMOUNT.toLocaleString()}）`,
              ),
            )
            .addIntegerOption((opt) =>
              applyZh(
                opt
                  .setName('bullets')
                  .setDescription('6 孔弹巢装入实弹数（默认 1 发）')
                  .addChoices(
                    { name: '1 发实弹', value: 1 },
                    { name: '2 发实弹', value: 2 },
                    { name: '3 发实弹', value: 3 },
                  ),
                '装弹数',
                '6 孔弹巢装入实弹数（默认 1 发）',
                '裝彈數',
                '6 孔彈巢裝入實彈數（預設 1 發）',
              ),
            ),
          '轮盘赌',
          '发起 1v1 俄罗斯轮盘押注决斗（支持 1~3 发实弹）',
          '輪盤賭',
          '發起 1v1 俄羅斯輪盤押注決鬥（支援 1~3 發實彈）',
        ),
      ),
    '决斗',
    '发起骰子决斗或 1v1 俄罗斯轮盘决斗',
    '決鬥',
    '發起骰子決鬥或 1v1 俄羅斯輪盤決鬥',
  ),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;

    const sub = interaction.options.getSubcommand(true);
    const opponent = interaction.options.getUser('opponent', true);
    if (opponent.bot) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 无效对手', '不能向机器人发起决斗，请选择一位真实群友！')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (opponent.id === interaction.user.id) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 无效对手', '不能向自己发起决斗！')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'dice') {
      if (!(await requireModuleEnabled(interaction, ctx, 'economy', '经济系统'))) return;
      const bet = interaction.options.getInteger('bet', true);
      const res = createAndAnnounceOpenDuel(ctx, {
        kind: 'dice',
        guildId: guildCtx.guildId,
        channelId: interaction.channelId,
        challengerId: interaction.user.id,
        opponentId: opponent.id,
        bet,
      });
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 发起失败', res.errorText)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const reply = await interaction.reply({
        ...res.publicPayload,
        withResponse: true,
      });
      const msgId = reply.resource?.message?.id;
      if (msgId) {
        res.bindMessage(msgId);
      }
      return;
    }

    if (sub === 'roulette') {
      if (!(await requireModuleEnabled(interaction, ctx, 'socialGames', '整蛊与博弈'))) return;
      if (!(await requireModuleEnabled(interaction, ctx, 'economy', '经济系统'))) return;

      const bet = interaction.options.getInteger('bet', true);
      const bullets = interaction.options.getInteger('bullets') ?? 1;
      const res = createAndAnnounceOpenDuel(ctx, {
        kind: 'roulette',
        guildId: guildCtx.guildId,
        channelId: interaction.channelId,
        challengerId: interaction.user.id,
        opponentId: opponent.id,
        bullets,
        bet,
      });
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 发起失败', res.errorText)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const reply = await interaction.reply({
        ...res.publicPayload,
        withResponse: true,
      });
      const msgId = reply.resource?.message?.id;
      if (msgId) {
        res.bindMessage(msgId);
      }
    }
  },
};
