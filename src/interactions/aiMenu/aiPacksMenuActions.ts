import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { computePackContentHash } from '../../services/ai/packs/packTypesAndBuiltins.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { ADMIN_DENIED_FEEDBACK } from '../menuHelpers.js';

export async function tryHandleAiPacksButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  const action = parts[2];
  if (
    action !== 'ai_packs_reload' &&
    action !== 'ai_packs_preview' &&
    action !== 'ai_packs_rollback_confirm'
  ) {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  if (action === 'ai_packs_reload') {
    const stats = ctx.services.ai.reloadPacks();
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'packs' },
        {
          type: 'success',
          text: `已重新扫描磁盘仓库：共加载 **${stats.presets}** 套预设、**${stats.cards}** 张角色卡、**${stats.scripts}** 个脚本。`,
        },
      ),
    );
    return true;
  }

  if (action === 'ai_packs_preview') {
    const targetRef = parts[3] || '1';
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'packs', packTargetSnapshot: targetRef },
        {
          type: 'info',
          text: `已加载快照 \`#${targetRef}\` 与当前版本的差异对比，确认无误后点击下方「✅ 确认回滚」即可恢复。`,
        },
      ),
    );
    return true;
  }

  const targetRef = parts[3]?.trim() ?? '';
  const binding = ctx.services.ai.resolveEffectiveBinding(guildId);
  const res = ctx.services.ai.rollbackPreset(binding.preset.id, targetRef || undefined);
  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'packs' },
      res.ok
        ? {
            type: 'success',
            text: `已将预设 \`${res.restored.id}\` 回滚至快照（\`v${res.restored.version}\` \`#${res.restoredFrom.contentHash}\`）。`,
          }
        : { type: 'error', text: res.error },
    ),
  );
  return true;
}

export async function tryHandleAiPacksStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  if (parts[1] !== 'admin_ai_packs_preset' && parts[1] !== 'admin_ai_packs_snapshot') {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  const chosen = interaction.values[0] ?? '';

  if (parts[1] === 'admin_ai_packs_preset') {
    const res = ctx.services.ai.setGuildActivePreset(guildId, chosen);
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'packs' },
        res.ok
          ? {
              type: 'success',
              text: `已将全服默认预设切换为：**${res.preset.name}**（\`${res.preset.id}@v${res.preset.version}\` \`#${computePackContentHash(res.preset)}\`）。`,
            }
          : { type: 'error', text: res.error },
      ),
    );
    return true;
  }

  if (chosen.startsWith('snap:')) {
    const snapRef = chosen.slice('snap:'.length).trim();
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'packs', packTargetSnapshot: snapRef },
        {
          type: 'info',
          text: `已选中历史快照 \`#${snapRef}\`，请在上方核对差异后点击「✅ 确认回滚」。`,
        },
      ),
    );
    return true;
  }

  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'packs' },
      { type: 'error', text: '无效的快照选项。' },
    ),
  );
  return true;
}
