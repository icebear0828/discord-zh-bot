import { MessageFlags, type ButtonInteraction } from 'discord.js';
import type { AppContext } from '../core/context.js';
import type { BossAttackMode } from '../services/worldEventService.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../ui/embeds.js';
import {
  executeAttackWorldBoss,
  executeClaimWorldChest,
} from './sharedActions/gamesAndDuelActions.js';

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

  if (category === 'chest' && action === 'claim') {
    if (!cfg.modules.worldEvents || !cfg.modules.economy) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭世界事件或经济系统。')],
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
        embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器已关闭世界事件或经济系统。')],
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
