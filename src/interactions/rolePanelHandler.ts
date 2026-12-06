import {
  MessageFlags,
  type ButtonInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { AppContext } from '../core/context.js';
import { createErrorEmbed, createSuccessEmbed } from '../ui/embeds.js';
import { applyRolePanelDiff } from './sharedActions/shopAndRoleActions.js';

async function executeRolePanelInteraction(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  ctx: AppContext,
  panelId: number,
  selectedRoleIds: readonly string[],
  trigger: 'button' | 'select',
): Promise<void> {
  if (!interaction.guildId || !interaction.inCachedGuild()) return;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const cfg = ctx.repos.guildConfig.getOrCreate(interaction.guildId);
  if (!cfg.modules.rolePanels) {
    await interaction.editReply({
      embeds: [createErrorEmbed('🚫 模块未开启', '当前服务器暂未开启自助身份组功能。')],
    });
    return;
  }

  const res = await applyRolePanelDiff({
    ctx,
    guildId: interaction.guildId,
    panelId,
    member: interaction.member,
    selectedRoleIds,
    trigger,
    reason: `自助身份组面板 #${panelId}`,
  });

  if (!res.ok) {
    await interaction.editReply({
      embeds: [createErrorEmbed(res.errorTitle, res.errorText)],
    });
    return;
  }

  await interaction.editReply({
    embeds: [
      createSuccessEmbed('🎭 身份组已更新', res.summaryText ?? '当前身份组状态未发生变更。'),
    ],
  });
}

export async function handleRolePanelButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  const [, , panelIdStr, roleId] = interaction.customId.split(':');
  const panelId = Number(panelIdStr);
  if (!Number.isFinite(panelId) || !roleId) return;
  await executeRolePanelInteraction(interaction, ctx, panelId, [roleId], 'button');
}

export async function handleRolePanelSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
): Promise<void> {
  const [, , panelIdStr] = interaction.customId.split(':');
  const panelId = Number(panelIdStr);
  if (!Number.isFinite(panelId)) return;
  await executeRolePanelInteraction(interaction, ctx, panelId, interaction.values, 'select');
}
