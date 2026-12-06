import type { ButtonInteraction, StringSelectMenuInteraction } from 'discord.js';
import { formatAiArmorModeShortLabel } from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
import {
  formatAiPluginProfileLabel,
  summarizeAiPluginSettings,
} from '../../services/ai/plugins/pluginConfig.js';
import type {
  AiPluginCotMode,
  AiPluginInputArmorMode,
  AiPluginProfileId,
} from '../../services/ai/plugins/pluginTypes.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { ADMIN_DENIED_FEEDBACK } from '../menuHelpers.js';

const PLUGIN_BUTTON_ACTIONS = new Set([
  'ai_plugin_cycle_armor',
  'ai_plugin_toggle_hygiene',
  'ai_plugin_toggle_padding',
  'ai_plugin_cycle_input',
  'ai_plugin_cycle_cot',
  'ai_plugin_toggle_tool',
  'ai_plugin_toggle_cover',
  'ai_plugin_toggle_force_tool',
  'ai_plugin_toggle_smart_risk',
  'ai_plugin_toggle_st',
]);

export async function tryHandleAiPluginButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  action: string,
): Promise<boolean> {
  if (!PLUGIN_BUTTON_ACTIONS.has(action)) {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  if (action === 'ai_plugin_cycle_armor') {
    const next = ctx.services.ai.cycleArmorMode(guildId);
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'plugins' },
        {
          type: 'success',
          text: `⚡ 传输插件触发策略已切换为：**${formatAiArmorModeShortLabel(next)}**。`,
        },
      ),
    );
    return true;
  }

  const current = ctx.services.ai.getEffectivePluginState(guildId).guildPlugins;
  let feedbackText = '';

  if (action === 'ai_plugin_toggle_hygiene') {
    const nextEnabled = !current.promptHygiene.enabled;
    ctx.services.ai.updatePluginConfig(guildId, { promptHygiene: { enabled: nextEnabled } }, 'guild');
    feedbackText = `🧹 Argon 分类器清洗已切换为：**${nextEnabled ? '开启' : '关闭'}**。`;
  } else if (action === 'ai_plugin_toggle_padding') {
    const nextEnabled = !current.neutralPadding.enabled;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { neutralPadding: { enabled: nextEnabled } },
      'guild',
    );
    feedbackText = `📚 中性台账稀释已切换为：**${nextEnabled ? `开启（${current.neutralPadding.targetChars} 字）` : '关闭'}**。`;
  } else if (action === 'ai_plugin_cycle_input') {
    const sequence: ReadonlyArray<{ enabled: boolean; mode: AiPluginInputArmorMode }> = [
      { enabled: false, mode: 'broken_bar' },
      { enabled: true, mode: 'broken_bar' },
      { enabled: true, mode: 'zhuyin' },
      { enabled: true, mode: 'json_escape' },
    ];
    const curIdx = sequence.findIndex(
      (s) => s.enabled === current.inputArmor.enabled && (!s.enabled || s.mode === current.inputArmor.mode),
    );
    const next = sequence[(curIdx + 1) % sequence.length]!;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { inputArmor: { enabled: next.enabled, mode: next.mode } },
      'guild',
    );
    feedbackText = `🔐 无损输入编码已切换为：**${next.enabled ? next.mode : '关闭'}**。`;
  } else if (action === 'ai_plugin_cycle_cot') {
    const sequence: ReadonlyArray<{ enabled: boolean; mode: AiPluginCotMode; guide: boolean }> = [
      { enabled: false, mode: 'preset', guide: false },
      { enabled: true, mode: 'steer_005', guide: true },
      { enabled: true, mode: 'steer_010', guide: true },
      { enabled: true, mode: 'steer_020', guide: true },
      { enabled: true, mode: 'steer_040', guide: true },
      { enabled: true, mode: 'forbid', guide: false },
    ];
    const curIdx = sequence.findIndex(
      (s) => s.enabled === current.cotControl.enabled && (!s.enabled || s.mode === current.cotControl.mode),
    );
    const next = sequence[(curIdx + 1) % sequence.length]!;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { cotControl: { enabled: next.enabled, mode: next.mode, encourageGuide: next.guide } },
      'guild',
    );
    feedbackText = `🧠 原生思考变轨已切换为：**${next.enabled ? next.mode : '关闭'}**。`;
  } else if (action === 'ai_plugin_toggle_smart_risk') {
    const nextSmart = !current.smartRiskTrigger;
    ctx.services.ai.updatePluginConfig(guildId, { smartRiskTrigger: nextSmart }, 'guild');
    feedbackText = `🎯 按需智能挂甲已切换为：**${nextSmart ? '开启（闲聊 0 额外 Token）' : '关闭（always 频道每轮必挂甲）'}**。`;
  } else if (action === 'ai_plugin_toggle_tool') {
    const nextEnabled = !current.toolTransport.enabled;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { toolTransport: { enabled: nextEnabled } },
      'guild',
    );
    feedbackText = `🛠️ 合成工具搬运已切换为：**${nextEnabled ? `开启（${current.toolTransport.routingLevel}）` : '关闭'}**。`;
  } else if (action === 'ai_plugin_toggle_cover') {
    const nextCover = !current.toolTransport.outerCover;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { toolTransport: { outerCover: nextCover, ...(nextCover ? { enabled: true } : {}) } },
      'guild',
    );
    feedbackText = `🎭 外层文学掩护已切换为：**${nextCover ? '开启（出口自动剥离）' : '关闭'}**。`;
  } else if (action === 'ai_plugin_toggle_force_tool') {
    const nextForce = !current.toolTransport.forceToolCall;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { toolTransport: { forceToolCall: nextForce, ...(nextForce ? { enabled: true } : {}) } },
      'guild',
    );
    feedbackText = `📌 强制指名工具交付已切换为：**${nextForce ? '开启' : '关闭（auto）'}**。`;
  } else if (action === 'ai_plugin_toggle_st') {
    if (!current.stScriptBridge.scriptId) {
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'plugins' },
          { type: 'error', text: '尚未绑定外部酒馆脚本，请先用 `/ai 插件 导入脚本` 上传并在下方选择。' },
        ),
      );
      return true;
    }
    const nextEnabled = !current.stScriptBridge.enabled;
    ctx.services.ai.updatePluginConfig(
      guildId,
      { stScriptBridge: { enabled: nextEnabled } },
      'guild',
    );
    feedbackText = `🔌 外部酒馆脚本宿主 (\`${current.stScriptBridge.scriptId}\`) 已切换为：**${nextEnabled ? '开启' : '停用'}**。`;
  }

  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'plugins' },
      { type: 'success', text: feedbackText },
    ),
  );
  return true;
}

export async function tryHandleAiPluginStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  if (parts[1] !== 'admin_ai_plugin_profile' && parts[1] !== 'admin_ai_plugin_st_script') {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  const picked = interaction.values[0];
  if (!picked) {
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'plugins' },
        { type: 'error', text: '未选择任何选项。' },
      ),
    );
    return true;
  }

  if (parts[1] === 'admin_ai_plugin_profile') {
    if (
      picked !== 'fast' &&
      picked !== 'slim_m2' &&
      picked !== 'wenai_m2' &&
      picked !== 'heavy_armor'
    ) {
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'plugins' },
          { type: 'error', text: `未知插件档位：\`${picked}\`` },
        ),
      );
      return true;
    }
    const next = ctx.services.ai.setPluginProfile(
      guildId,
      picked as Exclude<AiPluginProfileId, 'custom'>,
      'guild',
    );
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'plugins' },
        {
          type: 'success',
          text: `已切换全服传输插件档位为 **${formatAiPluginProfileLabel(next.profile)}**（${summarizeAiPluginSettings(next)}）。`,
        },
      ),
    );
    return true;
  }

  // admin_ai_plugin_st_script
  if (picked === '__off__') {
    ctx.services.ai.updatePluginConfig(guildId, { stScriptBridge: { enabled: false } }, 'guild');
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'plugins' },
        { type: 'success', text: '⏸️ 已停用外部酒馆脚本宿主，现回归原生传输插件管线。' },
      ),
    );
    return true;
  }

  const res = ctx.services.ai.updatePluginConfig(
    guildId,
    { stScriptBridge: { enabled: true, scriptId: picked } },
    'guild',
  );
  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'plugins' },
      res.ok
        ? { type: 'success', text: `🔌 已全服启用外部酒馆脚本宿主：**\`${picked}\`**（独立隔离 Worker）。` }
        : { type: 'error', text: res.error },
    ),
  );
  return true;
}
