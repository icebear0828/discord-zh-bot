import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import type { AppContext } from '../core/context.js';
import { buildNumberBombCard } from '../ui/chaosMenuBuilder.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../ui/embeds.js';
import { truncateText } from '../ui/menuShared.js';
import {
  editChannelMessage,
  isInteractionAdmin,
  parseIntInRange,
  updatePublicCardFromModal,
} from './menuHelpers.js';
import {
  executeGuessNumberBomb,
  executeJoinRoulette,
  executeRouletteTurnAction,
} from './sharedActions/gamesAndDuelActions.js';

export function buildBombGuessModal(
  customId: string,
  minBound: number,
  maxBound: number,
  penalty: number,
  currencyName = '星币',
): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId('guess')
    .setLabel(truncateText(`猜数字 (${minBound}~${maxBound})，踩雷罚 ${penalty} ${currencyName}`, 45))
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(4)
    .setPlaceholder(`请输入 ${minBound} 到 ${maxBound} 之间的整数`)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle('💣 数字炸弹抢猜')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

export async function handleChaosButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  const parts = interaction.customId.split(':');
  const category = parts[1];
  const action = parts[2];
  const gameId = Number(parts[3]);
  if (!Number.isInteger(gameId) || gameId <= 0) return;

  if (category === 'rl') {
    if (!cfg.modules.socialGames || !cfg.modules.economy) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭整蛊与博弈或经济系统。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === 'join') {
      const res = executeJoinRoulette(ctx, guildId, gameId, interaction.user.id);
      if (res.ok) {
        await interaction.update(res.cardPayload);
        await interaction.followUp({
          embeds: [
            createSuccessEmbed(
              res.autoStarted ? '🔫 已应战开局！' : '🪑 成功上桌！',
              `${res.autoStarted ? '已装填实弹立即开火！' : ''}已扣除入场费 ${cfg.economy.currencyEmoji} **${res.entryFee}** ${cfg.economy.currencyName}，当前现金 **${res.balance}** ${cfg.economy.currencyName}。`,
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 无法上桌', res.errorText)],
        flags: MessageFlags.Ephemeral,
      });
      if (res.staleCard) {
        await interaction.message.edit(res.staleCard.payload).catch(() => undefined);
      }
      return;
    }

    if (action === 'leave' || action === 'start' || action === 'cancel' || action === 'fire') {
      const isAdmin = isInteractionAdmin(interaction, ctx, guildId);
      const res = executeRouletteTurnAction(ctx, guildId, gameId, interaction.user.id, isAdmin, action);
      if (res.ok) {
        await interaction.update(res.cardPayload);
        if (res.followUpInfo) {
          await interaction.followUp({
            embeds: [createInfoEmbed(res.followUpInfo.title, res.followUpInfo.description)],
            flags: MessageFlags.Ephemeral,
          });
        }
        return;
      }
      await interaction.reply({
        embeds: [createErrorEmbed(res.errorTitle, res.errorText)],
        flags: MessageFlags.Ephemeral,
      });
      if (res.staleCard) {
        await interaction.message.edit(res.staleCard).catch(() => undefined);
      }
      return;
    }
  }

  if (category === 'bomb' && action === 'guess') {
    if (!cfg.modules.socialGames || !cfg.modules.economy) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭整蛊与博弈或经济系统。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const game = ctx.services.chaos.getNumberBomb(gameId);
    if (!game || game.status !== 'open' || game.expiresAt <= Date.now()) {
      if (game && game.status === 'open' && game.expiresAt <= Date.now()) {
        ctx.services.chaos.expireNumberBombIfDue(gameId);
      }
      await interaction.reply({
        embeds: [createErrorEmbed('⌛ 炸弹已结束', '这颗数字炸弹已经引爆或过期啦！')],
        flags: MessageFlags.Ephemeral,
      });
      const latest = ctx.services.chaos.getNumberBomb(gameId);
      if (latest) {
        await interaction.message.edit(buildNumberBombCard(latest, cfg.economy)).catch(() => undefined);
      }
      return;
    }

    await interaction.showModal(
      buildBombGuessModal(
        `ch:bomb_sub:${game.id}`,
        game.minBound,
        game.maxBound,
        game.penalty,
        cfg.economy.currencyName,
      ),
    );
  }
}

export async function handleChaosModal(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  const parts = interaction.customId.split(':');
  const modalType = parts[1];
  const gameId = Number(parts[2]);
  if (modalType !== 'bomb_sub' || !Number.isInteger(gameId) || gameId <= 0) return;

  if (!cfg.modules.socialGames || !cfg.modules.economy) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭整蛊与博弈或经济系统。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guess = parseIntInRange(interaction.fields.getTextInputValue('guess'), 1, 100);
  if (guess === null) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 无效数字', '请输入当前安全区间内的有效整数。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const res = executeGuessNumberBomb(ctx, guildId, gameId, interaction.user.id, guess);
  if (!res.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 无法猜数', res.errorText)],
      flags: MessageFlags.Ephemeral,
    });
    if (res.staleCard) {
      await editChannelMessage(
        interaction.client,
        res.staleCard.channelId,
        res.staleCard.messageId,
        res.staleCard.payload,
        interaction.guild,
      );
    }
    return;
  }

  const personalEmbed = res.exploded
    ? createErrorEmbed(
        '💥 你踩雷啦！',
        `数字 **${res.guess}** 正是炸弹！已扣除罚金 **${res.penaltyPaid}** ${cfg.economy.currencyName}！`,
      )
    : createSuccessEmbed(
        '😅 安全过关！',
        `你猜了 **${res.guess}**，安全区间已缩小至 **[${res.minBound} ~ ${res.maxBound}]**！`,
      );

  await updatePublicCardFromModal(
    interaction,
    { channelId: res.channelId, messageId: res.messageId },
    res.cardPayload,
    personalEmbed,
  );
}
