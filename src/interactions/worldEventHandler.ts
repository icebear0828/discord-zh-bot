import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { PREDICTION_MAX_BET } from '../config/economyConstants.js';
import type { AppContext } from '../core/context.js';
import type { BossAttackMode } from '../services/worldEventService.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../ui/embeds.js';
import { truncateText } from '../ui/menuShared.js';
import { buildPredictionCard } from '../ui/worldEventMenuBuilder.js';
import {
  editChannelMessage,
  isInteractionAdmin,
  parsePositiveInt,
  updatePublicCardFromModal,
} from './menuHelpers.js';
import {
  executeAttackWorldBoss,
  executeCancelPrediction,
  executeClaimWorldChest,
  executeLockPrediction,
  executePlacePredictionBet,
  executeSettlePrediction,
} from './sharedActions/gamesAndDuelActions.js';

export function buildPredictionBetModal(
  customId: string,
  optionLabel: string,
  currencyName = '星币',
): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId('amount')
    .setLabel(truncateText(`押注「${optionLabel.slice(0, 16)}」金额 (${currencyName})`, 45))
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(12)
    .setPlaceholder(`1 ~ ${PREDICTION_MAX_BET.toLocaleString()}`)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle('📊 吃瓜盘口下注')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

export async function handleWorldEventButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  const parts = interaction.customId.split(':');
  const category = parts[1];
  const action = parts[2];

  if (category === 'pred') {
    const predId = Number(parts[3]);
    if (!Number.isInteger(predId) || predId <= 0) return;

    if (action === 'bet') {
      if (!cfg.modules.worldEvents || !cfg.modules.economy) {
        await interaction.reply({
          embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const optIdx = Number(parts[4]);
      const summary = ctx.services.worldEvent.getPredictionSummary(predId);
      if (
        !summary ||
        summary.prediction.status !== 'open' ||
        summary.prediction.closesAt <= Date.now()
      ) {
        if (summary && summary.prediction.status === 'open' && summary.prediction.closesAt <= Date.now()) {
          ctx.services.worldEvent.lockPredictionIfDue(predId);
        }
        await interaction.reply({
          embeds: [createErrorEmbed('🔒 无法下注', '该吃瓜盘口已封盘或已结束！')],
          flags: MessageFlags.Ephemeral,
        });
        const latest = ctx.services.worldEvent.getPredictionSummary(predId);
        if (latest) {
          await interaction.message
            .edit(buildPredictionCard(latest, cfg.economy))
            .catch(() => undefined);
        }
        return;
      }

      if (summary.prediction.creatorId === interaction.user.id) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 无法下注', '开盘人不能押注自己发起的盘口，以保证公平！')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const optLabel = summary.prediction.options[optIdx];
      if (!optLabel) return;

      await interaction.showModal(
        buildPredictionBetModal(
          `ev:pred_bet_sub:${predId}:${optIdx}`,
          optLabel,
          cfg.economy.currencyName,
        ),
      );
      return;
    }

    if (action === 'refresh') {
      if (!cfg.modules.worldEvents) {
        await interaction.reply({
          embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件模块。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      ctx.services.worldEvent.lockPredictionIfDue(predId);
      const summary = ctx.services.worldEvent.getPredictionSummary(predId);
      if (!summary) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 找不到盘口', '该盘口不存在。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.update(buildPredictionCard(summary, cfg.economy));
      return;
    }

    if (action === 'lock' || action === 'cancel') {
      if (!cfg.modules.worldEvents || !cfg.modules.economy) {
        await interaction.reply({
          embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const isAdmin = isInteractionAdmin(interaction, ctx, guildId);
      const res =
        action === 'lock'
          ? executeLockPrediction(ctx, guildId, predId, interaction.user.id, isAdmin)
          : executeCancelPrediction(ctx, guildId, predId, interaction.user.id, isAdmin);
      if (!res.ok) {
        await interaction.reply({
          embeds: [
            createErrorEmbed(action === 'lock' ? '❌ 封盘失败' : '❌ 作废失败', res.errorText),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.update(res.cardPayload);
      return;
    }
  }

  if (category === 'chest' && action === 'claim') {
    if (!cfg.modules.worldEvents || !cfg.modules.economy) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const eventId = Number(parts[3]);
    if (!Number.isInteger(eventId) || eventId <= 0) return;

    const res = executeClaimWorldChest(ctx, guildId, eventId, interaction.user.id);
    if (res.ok) {
      await interaction.update(res.cardPayload);
      await interaction.followUp({
        embeds: [
          createSuccessEmbed(
            '🎁 开箱成功！',
            `你从「${res.eventName}」抢到了 ${cfg.economy.currencyEmoji} **+${res.amount}** ${cfg.economy.currencyName}！\n当前现金：**${res.balance}** ${cfg.economy.currencyName}`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      embeds: [createErrorEmbed('❌ 无法开箱', res.errorText)],
      flags: MessageFlags.Ephemeral,
    });
    if (res.staleCard) {
      await interaction.message.edit(res.staleCard.payload).catch(() => undefined);
    }
    return;
  }

  if (category === 'boss' && action === 'hit') {
    if (!cfg.modules.worldEvents || !cfg.modules.economy) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const eventId = Number(parts[3]);
    const mode: BossAttackMode = parts[4] === 'heavy' ? 'heavy' : 'normal';
    if (!Number.isInteger(eventId) || eventId <= 0) return;

    const res = executeAttackWorldBoss(ctx, guildId, eventId, interaction.user.id, mode);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('⏳ 无法出手', res.errorText)],
        flags: MessageFlags.Ephemeral,
      });
      if (res.staleCard) {
        await interaction.message.edit(res.staleCard.payload).catch(() => undefined);
      }
      return;
    }

    await interaction.update(res.cardPayload);

    const bonusParts: string[] = [];
    if (res.petName) {
      bonusParts.push(`出战宠物「${res.petName}」助战 +${res.petBonus}`);
    }
    if (res.rpgBonus > 0) {
      bonusParts.push(
        `${res.rpgHeroLabel ? `勇者「${res.rpgHeroLabel}」` : 'RPG 勇者'}增伤 +${res.rpgBonus}`,
      );
    }
    const bonusText = bonusParts.length > 0 ? `（含${bonusParts.join('，')}）` : '';
    const killText = res.killed
      ? `\n🏆 **恭喜你拿下尾刀绝杀！额外获得 25% 尾刀奖 +${res.mvpBonus} ${cfg.economy.currencyName}${res.myDust > 0 ? `，掉落 ✨ 魔尘 +${res.myDust}` : ''}！**`
      : '';
    await interaction.followUp({
      embeds: [
        res.missed
          ? createInfoEmbed('💨 蓄力重击空大了！', '差一点就命中了，等冷却结束再来一击！')
          : createSuccessEmbed(
              res.crit ? '💥 暴击命中！' : '⚔️ 攻击命中！',
              `造成 **${res.damage}** 点伤害${bonusText}！${killText}`,
            ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }
}

export async function handleWorldEventStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  const parts = interaction.customId.split(':');
  if (parts[1] !== 'pred' || parts[2] !== 'settle') return;
  const predId = Number(parts[3]);
  const winningOption = Number(interaction.values[0]);
  if (!Number.isInteger(predId) || !Number.isInteger(winningOption)) return;

  if (!cfg.modules.worldEvents || !cfg.modules.economy) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const isAdmin = isInteractionAdmin(interaction, ctx, guildId);
  const res = executeSettlePrediction(
    ctx,
    guildId,
    predId,
    interaction.user.id,
    isAdmin,
    winningOption,
  );
  if (!res.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 结算失败', res.errorText)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.update(res.cardPayload);
}

export async function handleWorldEventModal(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  const parts = interaction.customId.split(':');
  if (parts[1] !== 'pred_bet_sub') return;

  const predId = Number(parts[2]);
  const optionIndex = Number(parts[3]);
  if (!Number.isInteger(predId) || !Number.isInteger(optionIndex)) return;

  if (!cfg.modules.worldEvents || !cfg.modules.economy) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭吃瓜与世界事件或经济系统。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const amount = parsePositiveInt(interaction.fields.getTextInputValue('amount'));
  if (!amount) {
    await interaction.reply({
      embeds: [
        createErrorEmbed(
          '❌ 金额无效',
          `下注金额必须是 1 ~ ${PREDICTION_MAX_BET.toLocaleString()} ${cfg.economy.currencyName} 的正整数。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const res = executePlacePredictionBet(ctx, guildId, predId, interaction.user.id, optionIndex, amount);
  if (!res.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 下注失败', res.errorText)],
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

  const personalEmbed = createSuccessEmbed(
    '✅ 下注成功！',
    `已在盘口 #${predId} 押注「**${res.optName}**」${cfg.economy.currencyEmoji} **${res.betAmount}** ${cfg.economy.currencyName}，剩余现金：**${res.balance}** ${cfg.economy.currencyName}。`,
  );
  await updatePublicCardFromModal(
    interaction,
    { channelId: res.channelId, messageId: res.messageId },
    res.cardPayload,
    personalEmbed,
  );
}
