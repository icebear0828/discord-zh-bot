import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { formatAiArmorModeShortLabel } from '../config/defaults.js';
import type { AppContext } from '../core/context.js';
import {
  formatAiPluginProfileLabel,
  summarizeAiPluginSettings,
} from '../services/ai/plugins/pluginConfig.js';
import { COLORS } from './embeds.js';
import {
  buttonRow,
  makeButton,
  resolveColor,
  truncateText,
  withFeedback,
  type BuiltMenuMessage,
  type MenuActor,
  type MenuComponentRow,
  type MenuFeedback,
} from './menuShared.js';

export function buildAdminAiPluginsTab(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback?: MenuFeedback,
): BuiltMenuMessage {
  const state = ctx.services.ai.getEffectivePluginState(guildId);
  const p = state.guildPlugins;
  const scripts = state.installedScripts;

  const stStatus =
    p.stScriptBridge.enabled && p.stScriptBridge.scriptId
      ? `✅ 已启用（脚本 \`${p.stScriptBridge.scriptId}\` · 独立 Worker 沙盒）`
      : p.stScriptBridge.scriptId
        ? `⏸️ 已绑定 \`${p.stScriptBridge.scriptId}\`（未开启）`
        : '⏸️ 未开启（使用下方原生模块化插件管线）';

  const description = [
    `⚡ **触发策略 (\`armorMode\`)**：**${formatAiArmorModeShortLabel(state.armorMode)}** ｜ **当前档位**：**${formatAiPluginProfileLabel(p.profile)}**`,
    `🎯 **按需智能挂甲**：${p.smartRiskTrigger ? '✅ 开（日常闲聊 0 注入，仅高危/高热上下文挂甲）' : '⛔ 关（always 频道每轮必挂甲）'} ｜ 💾 **缓存锁前缀**：${p.cacheStablePrefix ? '✅ 开（按频道固定盐值）' : '⛔ 关'}`,
    `🧩 **生效管线**：${summarizeAiPluginSettings(p)}`,
    '',
    '**📦 原生传输插件模块（按优先级编排，零 any、多频道并发安全）**',
    `1. 🧹 **分类器清洗**：${p.promptHygiene.enabled ? '✅ 开（剥离冲突算力头 + 柔化字面标签）' : '⛔ 关'}`,
    `2. 📚 **中性台账稀释**：${p.neutralPadding.enabled ? `✅ 开（${p.neutralPadding.targetChars} 字 · ${p.neutralPadding.placement}）` : '⛔ 关（省 Token）'}`,
    `3. 🔐 **无损输入编码**：${p.inputArmor.enabled ? `✅ 开（\`${p.inputArmor.mode}\`${p.inputArmor.compact ? ' · 省流精简' : ''}${p.inputArmor.maskContext ? ' + ¦微断词' : ''}）` : '⛔ 关'}`,
    `4. 🧠 **原生思考变轨**：${p.cotControl.enabled ? `✅ 开（\`${p.cotControl.mode}\`${p.cotControl.compact ? ' · 省流单头' : ''}${p.cotControl.encourageGuide ? ' + 场景引导' : ''}）` : '⛔ 关'}`,
    `5. 🛠️ **合成工具搬运**：${p.toolTransport.enabled ? `✅ 开（路由 \`${p.toolTransport.routingLevel}\` · ${p.toolTransport.inputTransport ? '双工具' : '单工具'}${p.toolTransport.compact ? ' · 精简Schema' : ''} · 强制=${p.toolTransport.forceToolCall ? '开' : '关'} · 掩护=${p.toolTransport.outerCover ? '开' : '关'}）` : '⛔ 关'}`,
    '',
    `**🔌 外部 SillyTavern 酒馆脚本宿主（已入库 ${scripts.length} 个）**`,
    `• **状态**：${stStatus}`,
    '• 用 `/ai 插件 导入脚本` 上传社区酒馆脚本（如双马尾 `.json`），用 `/ai 插件 脚本参数` 调整开关，支持按频道独立覆写。',
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · AI 传输插件中心`, iconURL: actor.avatarUrl })
    .setTitle('🧩 AI 传输插件管线与外部酒馆脚本宿主')
    .setDescription(withFeedback(truncateText(description, 4000), feedback))
    .setFooter({ text: '🔒 仅管理员可见；频道级独立测试请用 /ai 插件（scope=channel）与 /ai 调试 预览报文' })
    .setTimestamp();

  const profileSelect = new StringSelectMenuBuilder()
    .setCustomId('menu:admin_ai_plugin_profile')
    .setPlaceholder(`🎛️ 一键切换传输插件档位（当前：${p.profile}）...`)
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel('🪶 省流微甲 (slim_m2 · 推荐，省 ~75% Token)')
        .setValue('slim_m2')
        .setDescription('极简 0.10 CoT + 精简双工具 + 缓存锁前缀 + 按需挂甲（闲聊 0 额外开销）')
        .setDefault(p.profile === 'slim_m2'),
      new StringSelectMenuOptionBuilder()
        .setLabel('⚡ 日常极速 (fast)')
        .setValue('fast')
        .setDescription('仅清洗、零额外 Token 开销，遇安全拒答时自动升格省流微甲')
        .setDefault(p.profile === 'fast'),
      new StringSelectMenuOptionBuilder()
        .setLabel('🛡️ 完整 M2 (wenai_m2)')
        .setValue('wenai_m2')
        .setDescription('完整 0.20 四拍 CoT + 完整工具描述 + 按需挂甲（兼容原版双马尾 M2 拓扑）')
        .setDefault(p.profile === 'wenai_m2'),
      new StringSelectMenuOptionBuilder()
        .setLabel('🏰 重甲稀释 (heavy_armor)')
        .setValue('heavy_armor')
        .setDescription('完整 M2 + 2400 字中性台账稀释 + 强制工具调用 + 外层掩护（每轮强开）')
        .setDefault(p.profile === 'heavy_armor'),
    );

  const components: MenuComponentRow[] = [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(profileSelect),
    buttonRow(
      makeButton(
        'menu:admin:ai_plugin_cycle_armor',
        `⚡ 触发: ${formatAiArmorModeShortLabel(state.armorMode)}`,
        state.armorMode === 'always'
          ? ButtonStyle.Primary
          : state.armorMode === 'off'
            ? ButtonStyle.Secondary
            : ButtonStyle.Success,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_hygiene',
        `🧹 清洗: ${p.promptHygiene.enabled ? '开' : '关'}`,
        p.promptHygiene.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_padding',
        `📚 台账: ${p.neutralPadding.enabled ? `${p.neutralPadding.targetChars}字` : '关'}`,
        p.neutralPadding.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_cycle_input',
        `🔐 编码: ${p.inputArmor.enabled ? p.inputArmor.mode : '关'}`,
        p.inputArmor.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_cycle_cot',
        `🧠 CoT: ${p.cotControl.enabled ? p.cotControl.mode : '关'}`,
        p.cotControl.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
    ),
    buttonRow(
      makeButton(
        'menu:admin:ai_plugin_toggle_tool',
        `🛠️ 工具搬运: ${p.toolTransport.enabled ? p.toolTransport.routingLevel : '关'}`,
        p.toolTransport.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_cover',
        `🎭 外层掩护: ${p.toolTransport.outerCover ? '开' : '关'}`,
        p.toolTransport.outerCover ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_force_tool',
        `📌 强制工具: ${p.toolTransport.forceToolCall ? '开' : '关'}`,
        p.toolTransport.forceToolCall ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_smart_risk',
        `🎯 按需挂甲: ${p.smartRiskTrigger ? '开' : '关'}`,
        p.smartRiskTrigger ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_plugin_toggle_st',
        `🔌 ST脚本: ${p.stScriptBridge.enabled && p.stScriptBridge.scriptId ? '开' : '关'}`,
        p.stScriptBridge.enabled && p.stScriptBridge.scriptId
          ? ButtonStyle.Primary
          : ButtonStyle.Secondary,
        !p.stScriptBridge.scriptId,
      ),
    ),
  ];

  if (scripts.length > 0) {
    const scriptSelect = new StringSelectMenuBuilder()
      .setCustomId('menu:admin_ai_plugin_st_script')
      .setPlaceholder('🔌 选择外部酒馆脚本（挂载到独立 Worker 或停用）...')
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel('⏸️ 停用外部脚本（使用原生插件管线）')
          .setValue('__off__')
          .setDescription('关闭外部酒馆脚本宿主，回归原生 TS 插件管线')
          .setDefault(!p.stScriptBridge.enabled || !p.stScriptBridge.scriptId),
        ...scripts.slice(0, 24).map((s) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(truncateText(`🔌 ${s.name} (${s.id})`, 100))
            .setValue(s.id)
            .setDescription(
              truncateText(
                `${(s.contentBytes / 1024).toFixed(1)} KiB · ${s.sourceFormat === 'tavern_script_json' ? '酒馆脚本' : '纯JS'} · SHA ${s.contentSha256.slice(0, 8)}`,
                100,
              ),
            )
            .setDefault(p.stScriptBridge.enabled && p.stScriptBridge.scriptId === s.id),
        ),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(scriptSelect));
  }

  components.push(
    buttonRow(
      makeButton('menu:nav:admin_ai:packs', '📦 预设与版本', ButtonStyle.Primary),
      makeButton('menu:nav:admin_ai:regex', '🔧 正则与反八股', ButtonStyle.Primary),
      makeButton('menu:nav:admin_ai:basic', '🎭 人设与参数', ButtonStyle.Primary),
      makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components };
}
