import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import { formatAiArmorModeShortLabel } from '../../../config/defaults.js';
import type { AppContext } from '../../../core/context.js';
import {
  formatAiPluginProfileLabel,
  summarizeAiPluginSettings,
} from '../../../services/ai/plugins/pluginConfig.js';
import type {
  AiPluginCotMode,
  AiPluginInputArmorMode,
  AiPluginPaddingPlacement,
  AiPluginPatch,
  AiPluginProfileId,
  AiPluginRoutingLevel,
} from '../../../services/ai/plugins/pluginTypes.js';
import { MAX_ST_SCRIPT_BYTES } from '../../../services/ai/plugins/stScriptHost/stScriptStore.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../../../ui/embeds.js';
import { applyZh } from '../../../ui/localization.js';
import { truncateText } from '../../../ui/menuShared.js';
import { isRecord } from '../../../utils/common.js';

const SCOPE_CHOICES: ReadonlyArray<{ name: string; value: 'guild' | 'channel' }> = [
  { name: '🌐 全服默认生效 (guild)', value: 'guild' },
  { name: '🧪 仅当前频道独立覆写 (channel)', value: 'channel' },
];

const PROFILE_CHOICES: ReadonlyArray<{
  name: string;
  value: Exclude<AiPluginProfileId, 'custom'>;
}> = [
  { name: '🪶 省流微甲 (slim_m2 · 推荐，省 ~75% Token)', value: 'slim_m2' },
  { name: '⚡ 日常极速 (fast · 仅清洗)', value: 'fast' },
  { name: '🛡️ 完整 M2 (wenai_m2 · 0.20 四拍完整版)', value: 'wenai_m2' },
  { name: '🏰 重甲稀释 (heavy_armor · 台账+掩护+强制工具)', value: 'heavy_armor' },
];

const PLUGIN_KEY_CHOICES: ReadonlyArray<{ name: string; value: string }> = [
  { name: '🎯 按需智能挂甲 (smart_risk_trigger)', value: 'smart_risk_trigger' },
  { name: '💾 缓存前缀锁定 (cache_stable_prefix)', value: 'cache_stable_prefix' },
  { name: '🧹 分类器清洗 (prompt_hygiene)', value: 'prompt_hygiene' },
  { name: '🧠 原生思考变轨 (cot_control)', value: 'cot_control' },
  { name: '📚 中性台账稀释 (neutral_padding)', value: 'neutral_padding' },
  { name: '🔐 无损输入编码 (input_armor)', value: 'input_armor' },
  { name: '🛠️ 合成工具搬运 (tool_transport)', value: 'tool_transport' },
  { name: '🎭 外层文学掩护 (outer_cover)', value: 'outer_cover' },
  { name: '📌 强制指名工具 (force_tool_call)', value: 'force_tool_call' },
];

const SCRIPT_ACTIVATE_CHOICES: ReadonlyArray<{
  name: string;
  value: 'none' | 'channel' | 'guild';
}> = [
  { name: '📥 仅入库保存（不立即挂载）', value: 'none' },
  { name: '🧪 立即挂载到当前频道测试', value: 'channel' },
  { name: '🌐 立即设为全服启用', value: 'guild' },
];

export function attachAiPluginSlashGroup(
  builder: SlashCommandSubcommandsOnlyBuilder,
): SlashCommandSubcommandsOnlyBuilder {
  return builder.addSubcommandGroup((group) =>
    applyZh(
      group
        .setName('plugin')
        .setDescription('管理员管理 AI 传输插件管线与外部酒馆脚本宿主')
        .addSubcommand((sub) =>
          applyZh(
            sub.setName('status').setDescription('查看当前频道与全服生效的传输插件及外部脚本状态'),
            '状态',
            '查看当前频道与全服生效的传输插件及外部脚本状态',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('profile')
              .setDescription('一键切换传输插件预设档位（日常极速 / 文爱M2 / 重甲稀释）')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('name')
                    .setDescription('选择插件预设档位')
                    .addChoices(...PROFILE_CHOICES)
                    .setRequired(true),
                  '档位',
                  '选择要应用的插件组合档位',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('scope')
                    .setDescription('生效范围（默认 guild 全服生效）')
                    .addChoices(...SCOPE_CHOICES),
                  '范围',
                  '选择全服生效或仅当前频道独立覆写',
                ),
              ),
            '预设档位',
            '一键切换传输插件预设档位',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('set')
              .setDescription('细粒度开关或调节单个内置传输插件参数')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('plugin')
                    .setDescription('选择要调整的插件模块')
                    .addChoices(...PLUGIN_KEY_CHOICES)
                    .setRequired(true),
                  '插件',
                  '选择要调整的内置传输插件模块',
                ),
              )
              .addBooleanOption((opt) =>
                applyZh(
                  opt.setName('enabled').setDescription('开启或关闭该插件模块'),
                  '启用',
                  '开启或关闭该插件模块',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('mode')
                    .setDescription(
                      '子模式（编码:broken_bar/zhuyin/json_escape | CoT:preset/steer_020/steer_040/forbid | 路由:off/clean/demote）',
                    )
                    .setMaxLength(32),
                  '模式',
                  '填写该插件支持的子模式名称',
                ),
              )
              .addIntegerOption((opt) =>
                applyZh(
                  opt
                    .setName('value')
                    .setDescription('可选数值参数（如台账稀释字数 800~7200）')
                    .setMinValue(1)
                    .setMaxValue(30000),
                  '数值',
                  '可选数值参数（如台账字数 800~7200）',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('scope')
                    .setDescription('生效范围（默认 guild 全服生效）')
                    .addChoices(...SCOPE_CHOICES),
                  '范围',
                  '选择全服生效或仅当前频道覆写',
                ),
              ),
            '调参',
            '细粒度开关或调节单个内置传输插件参数',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('clear_override')
              .setDescription('清除当前频道的插件独立覆写，恢复继承全服配置'),
            '清除频道覆写',
            '清除当前频道的插件独立覆写，恢复继承全服配置',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('script_import')
              .setDescription('上传酒馆拦截器脚本（TavernHelper JSON 或 .js，上限 4 MiB）')
              .addAttachmentOption((opt) =>
                applyZh(
                  opt
                    .setName('file')
                    .setDescription('上传酒馆脚本 .json 或 .js 文件')
                    .setRequired(true),
                  '文件',
                  '上传酒馆脚本 .json（如双马尾插件）或 .js 文件',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('id')
                    .setDescription('可选指定脚本 ID（英文字母/数字/连字符）')
                    .setMaxLength(64),
                  '编号',
                  '可选指定保存的脚本 ID',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('activate')
                    .setDescription('导入后是否立即启用该脚本宿主')
                    .addChoices(...SCRIPT_ACTIVATE_CHOICES),
                  '立即启用',
                  '选择导入后仅保存、挂载当前频道或全服启用',
                ),
              ),
            '导入脚本',
            '上传酒馆脚本 JSON 或 JS 文件到独立 Worker 宿主库',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub.setName('script_list').setDescription('查看已入库的全部外部酒馆脚本列表'),
            '脚本列表',
            '查看已入库的全部外部酒馆脚本列表',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('script_use')
              .setDescription('为全服或当前频道挂载指定外部酒馆脚本，或填 off 停用')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('id')
                    .setDescription('脚本 ID（填 off 停用外部脚本宿主）')
                    .setMinLength(1)
                    .setMaxLength(64)
                    .setRequired(true),
                  '编号',
                  '要启用的外部脚本 ID，填 off 停用',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('scope')
                    .setDescription('生效范围（默认 channel 仅当前频道测试）')
                    .addChoices(...SCOPE_CHOICES),
                  '范围',
                  '建议先在当前频道独立测试再推广全服',
                ),
              ),
            '挂载脚本',
            '挂载或停用外部酒馆脚本 Worker 宿主',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('script_config')
              .setDescription('以 JSON 对象覆写外部酒馆脚本配置项（如双马尾开关）')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('json')
                    .setDescription(
                      'JSON 配置对象，例如 {"encourageGuideEnabled":true,"toolTransport":true,"routingLevel":"demote"}',
                    )
                    .setMinLength(2)
                    .setMaxLength(1500)
                    .setRequired(true),
                  '配置',
                  '要透传给外部脚本的 JSON 键值覆写对象（填 {} 清空）',
                ),
              )
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('scope')
                    .setDescription('生效范围（默认 channel 仅当前频道）')
                    .addChoices(...SCOPE_CHOICES),
                  '范围',
                  '选择全服生效或仅当前频道覆写',
                ),
              ),
            '脚本参数',
            '覆写外部酒馆脚本的运行时配置参数',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('script_delete')
              .setDescription('删除指定已入库的外部酒馆脚本并自动解绑')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('id')
                    .setDescription('要删除的脚本 ID')
                    .setMinLength(1)
                    .setMaxLength(64)
                    .setRequired(true),
                  '编号',
                  '要删除的外部酒馆脚本 ID',
                ),
              ),
            '删除脚本',
            '删除已入库的外部酒馆脚本并自动解绑',
          ),
        ),
      '插件',
      '管理 AI 传输插件管线与外部酒馆脚本宿主',
    ),
  );
}

function buildPluginPatchFromSet(params: {
  plugin: string;
  enabled: boolean | null;
  mode: string | null;
  value: number | null;
}): { ok: true; patch: AiPluginPatch } | { ok: false; error: string } {
  const { plugin, enabled, mode, value } = params;
  const trimmedMode = mode?.trim().toLowerCase() ?? null;

  if (plugin === 'smart_risk_trigger') {
    return {
      ok: true,
      patch: { smartRiskTrigger: enabled ?? true },
    };
  }

  if (plugin === 'cache_stable_prefix') {
    return {
      ok: true,
      patch: { cacheStablePrefix: enabled ?? true },
    };
  }

  if (plugin === 'prompt_hygiene') {
    if (enabled === null && !trimmedMode) {
      return { ok: false, error: '请至少指定 `enabled`（开/关）或 `mode`（strict/soft）。' };
    }
    return {
      ok: true,
      patch: {
        promptHygiene: {
          ...(enabled !== null ? { enabled } : {}),
          ...(trimmedMode === 'strip_only'
            ? { stripConflictThinking: true, softenJailbreakLabels: false }
            : trimmedMode === 'full'
              ? { stripConflictThinking: true, softenJailbreakLabels: true }
              : {}),
        },
      },
    };
  }

  if (plugin === 'cot_control') {
    const validModes: readonly AiPluginCotMode[] = [
      'preset',
      'steer_005',
      'steer_010',
      'steer_020',
      'steer_040',
      'forbid',
    ];
    if (trimmedMode && !(validModes as readonly string[]).includes(trimmedMode)) {
      return {
        ok: false,
        error:
          '`cot_control` 支持的 mode：`preset` / `steer_005` / `steer_010` / `steer_020` / `steer_040` / `forbid`。',
      };
    }
    return {
      ok: true,
      patch: {
        cotControl: {
          ...(enabled !== null ? { enabled } : trimmedMode ? { enabled: true } : {}),
          ...(trimmedMode ? { mode: trimmedMode as AiPluginCotMode } : {}),
          ...(trimmedMode === 'forbid' ? { encourageGuide: false } : {}),
        },
      },
    };
  }

  if (plugin === 'neutral_padding') {
    const validPlacements: readonly AiPluginPaddingPlacement[] = ['system', 'both'];
    if (trimmedMode && !(validPlacements as readonly string[]).includes(trimmedMode)) {
      return {
        ok: false,
        error: '`neutral_padding` 支持的 mode：`system`（仅系统区）或 `both`（系统+本轮尾注）。',
      };
    }
    return {
      ok: true,
      patch: {
        neutralPadding: {
          ...(enabled !== null ? { enabled } : value !== null || trimmedMode ? { enabled: true } : {}),
          ...(trimmedMode ? { placement: trimmedMode as AiPluginPaddingPlacement } : {}),
          ...(value !== null ? { targetChars: value } : {}),
        },
      },
    };
  }

  if (plugin === 'input_armor') {
    const validModes: readonly AiPluginInputArmorMode[] = ['broken_bar', 'zhuyin', 'json_escape'];
    if (trimmedMode && !(validModes as readonly string[]).includes(trimmedMode)) {
      return {
        ok: false,
        error: '`input_armor` 支持的 mode：`broken_bar`（微断词）/ `zhuyin`（注音）/ `json_escape`（\\uXXXX 码点）。',
      };
    }
    return {
      ok: true,
      patch: {
        inputArmor: {
          ...(enabled !== null ? { enabled } : trimmedMode ? { enabled: true } : {}),
          ...(trimmedMode ? { mode: trimmedMode as AiPluginInputArmorMode } : {}),
        },
      },
    };
  }

  if (plugin === 'tool_transport') {
    const validRouting: readonly AiPluginRoutingLevel[] = ['off', 'clean', 'demote'];
    if (trimmedMode && !(validRouting as readonly string[]).includes(trimmedMode)) {
      return {
        ok: false,
        error: '`tool_transport` 支持的 mode：`off` / `clean` / `demote`（System 降级）。',
      };
    }
    return {
      ok: true,
      patch: {
        toolTransport: {
          ...(enabled !== null ? { enabled } : trimmedMode ? { enabled: true } : {}),
          ...(trimmedMode ? { routingLevel: trimmedMode as AiPluginRoutingLevel } : {}),
        },
      },
    };
  }

  if (plugin === 'outer_cover') {
    return {
      ok: true,
      patch: {
        toolTransport: {
          outerCover: enabled ?? true,
          ...(enabled === true ? { enabled: true } : {}),
        },
      },
    };
  }

  if (plugin === 'force_tool_call') {
    return {
      ok: true,
      patch: {
        toolTransport: {
          forceToolCall: enabled ?? true,
          ...(enabled === true ? { enabled: true } : {}),
        },
      },
    };
  }

  return { ok: false, error: `未知插件键：\`${plugin}\`` };
}

export async function executeAiPluginGroup(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  sub: string,
): Promise<void> {
  if (sub === 'status') {
    const state = ctx.services.ai.getEffectivePluginState(guildId, interaction.channelId);
    const eff = state.effectivePlugins;
    const scriptLines =
      state.installedScripts.length > 0
        ? state.installedScripts
            .slice(0, 10)
            .map(
              (s) =>
                `• \`${s.id}\` — **${s.name}**（${(s.contentBytes / 1024).toFixed(1)} KiB · ${s.sourceFormat === 'tavern_script_json' ? '酒馆脚本' : '纯JS'}）`,
            )
            .join('\n')
        : '*(尚未上传外部酒馆脚本，可用 `/ai 插件 导入脚本` 上传)*';

    const overrideJson =
      Object.keys(eff.stScriptBridge.settingsOverride).length > 0
        ? `\`${truncateText(JSON.stringify(eff.stScriptBridge.settingsOverride), 180)}\``
        : '默认';

    await interaction.reply({
      embeds: [
        createInfoEmbed(
          '🧩 AI 传输插件管线状态',
          [
            `• **生效范围**：${state.isChannelOverridden ? `🧪 当前频道 <#${interaction.channelId}> 独立覆写` : '🌐 继承全服默认'}`,
            `• **触发策略 (\`armorMode\`)**：**${formatAiArmorModeShortLabel(state.armorMode)}**`,
            `• **当前预设档位**：**${formatAiPluginProfileLabel(eff.profile)}**`,
            `• **省流策略**：🎯 按需智能挂甲=${eff.smartRiskTrigger ? '✅ 开' : '⛔ 关'} ｜ 💾 缓存锁前缀=${eff.cacheStablePrefix ? '✅ 开' : '⛔ 关'}`,
            `• **管线摘要**：${summarizeAiPluginSettings(eff)}`,
            '',
            '**📦 原生插件模块明细**',
            `1. 🧹 分类器清洗：${eff.promptHygiene.enabled ? '✅ 开' : '⛔ 关'}`,
            `2. 🧠 原生思考变轨：${eff.cotControl.enabled ? `✅ 开（\`${eff.cotControl.mode}\`${eff.cotControl.encourageGuide ? ' + 场景引导' : ''}）` : '⛔ 关'}`,
            `3. 📚 中性台账稀释：${eff.neutralPadding.enabled ? `✅ 开（${eff.neutralPadding.targetChars} 字 · ${eff.neutralPadding.placement}）` : '⛔ 关'}`,
            `4. 🔐 无损输入编码：${eff.inputArmor.enabled ? `✅ 开（\`${eff.inputArmor.mode}\`${eff.inputArmor.maskContext ? ' + 上下文微断词' : ''}）` : '⛔ 关'}`,
            `5. 🛠️ 合成工具搬运：${eff.toolTransport.enabled ? `✅ 开（路由=\`${eff.toolTransport.routingLevel}\` · ${eff.toolTransport.inputTransport ? '双工具' : '单工具'} · 强制=${eff.toolTransport.forceToolCall ? '是' : '否'} · 外层掩护=${eff.toolTransport.outerCover ? '是' : '否'}）` : '⛔ 关'}`,
            '',
            '**🔌 外部酒馆脚本 Worker 宿主（实验）**',
            `• **状态**：${eff.stScriptBridge.enabled && eff.stScriptBridge.scriptId ? `✅ 已接管（脚本 \`${eff.stScriptBridge.scriptId}\`，超时 ${eff.stScriptBridge.timeoutMs}ms）` : '⏸️ 未启用（使用原生管线）'}`,
            `• **参数覆写**：${overrideJson}`,
            '',
            '**📚 已入库外部脚本**',
            scriptLines,
          ].join('\n'),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'profile') {
    const name = interaction.options.getString('name', true) as Exclude<AiPluginProfileId, 'custom'>;
    const scope = (interaction.options.getString('scope') ?? 'guild') as 'guild' | 'channel';
    const next = ctx.services.ai.setPluginProfile(guildId, name, scope, interaction.channelId);
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '🧩 已切换插件预设档位',
          [
            `• **作用域**：${scope === 'channel' ? `🧪 当前频道 <#${interaction.channelId}>` : '🌐 全服默认'}`,
            `• **生效档位**：**${formatAiPluginProfileLabel(next.profile)}**`,
            `• **管线摘要**：${summarizeAiPluginSettings(next)}`,
          ].join('\n'),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'set') {
    const plugin = interaction.options.getString('plugin', true);
    const enabled = interaction.options.getBoolean('enabled');
    const mode = interaction.options.getString('mode');
    const value = interaction.options.getInteger('value');
    const scope = (interaction.options.getString('scope') ?? 'guild') as 'guild' | 'channel';

    const built = buildPluginPatchFromSet({ plugin, enabled, mode, value });
    if (!built.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 参数无效', built.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const res = ctx.services.ai.updatePluginConfig(
      guildId,
      built.patch,
      scope,
      interaction.channelId,
    );
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 更新插件参数失败', res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '✅ 已更新传输插件参数',
          [
            `• **作用域**：${scope === 'channel' ? `🧪 当前频道 <#${interaction.channelId}>` : '🌐 全服默认'}`,
            `• **当前管线**：${summarizeAiPluginSettings(res.settings)}`,
            '提示：可运行 `/ai 调试 预览报文` 即时核查改写后的完整报文与工具定义。',
          ].join('\n'),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'clear_override') {
    const cleared = ctx.services.ai.clearChannelPluginOverride(guildId, interaction.channelId);
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '🧹 已清除频道插件覆写',
          cleared
            ? `频道 <#${interaction.channelId}> 已清除独立插件覆盖，现恢复跟随全服默认配置。`
            : `频道 <#${interaction.channelId}> 当前未设置独立插件覆写。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'script_list') {
    const scripts = ctx.services.ai.listStScripts();
    const state = ctx.services.ai.getEffectivePluginState(guildId, interaction.channelId);
    const activeId = state.effectivePlugins.stScriptBridge.enabled
      ? state.effectivePlugins.stScriptBridge.scriptId
      : null;

    const desc =
      scripts.length > 0
        ? scripts
            .map((s) => {
              const badge = s.id === activeId ? '✅ **[本频道启用中]** ' : '';
              return `${badge}\`${s.id}\` — **${s.name}**\n  大小：${(s.contentBytes / 1024).toFixed(1)} KiB ｜ 格式：\`${s.sourceFormat}\` ｜ SHA：\`${s.contentSha256.slice(0, 8)}\``;
            })
            .join('\n')
        : '当前磁盘 `data/ai-packs/scripts/` 中暂无外部酒馆脚本。\n管理员可使用 `/ai 插件 导入脚本` 上传 TavernHelper 导出的 `.json` 或 `.js` 脚本。';

    await interaction.reply({
      embeds: [createInfoEmbed(`🔌 外部酒馆脚本库（共 ${scripts.length} 个）`, desc)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'script_import') {
    const file = interaction.options.getAttachment('file', true);
    const idOverride = interaction.options.getString('id')?.trim() || undefined;
    const activate = (interaction.options.getString('activate') ?? 'none') as
      | 'none'
      | 'channel'
      | 'guild';

    if (file.size > MAX_ST_SCRIPT_BYTES) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '❌ 文件过大',
            `脚本体积 ${(file.size / 1024 / 1024).toFixed(2)} MiB 超过上限 ${MAX_ST_SCRIPT_BYTES / 1024 / 1024} MiB。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const downloaded = await ctx.services.ai.downloadTextAttachment(file.url, MAX_ST_SCRIPT_BYTES);
    if (!downloaded.ok) {
      await interaction.editReply({
        embeds: [createErrorEmbed('❌ 下载附件失败', downloaded.error)],
      });
      return;
    }

    const imported = ctx.services.ai.importStScript(downloaded.text, {
      ...(idOverride ? { idOverride } : {}),
      fileName: file.name,
    });
    if (!imported.ok) {
      await interaction.editReply({
        embeds: [createErrorEmbed('❌ 导入外部酒馆脚本失败', imported.error)],
      });
      return;
    }

    let activateNote = '已保存至私有脚本库（尚未挂载，可用 `/ai 插件 挂载脚本` 开启）。';
    if (activate === 'channel' || activate === 'guild') {
      const bindRes = ctx.services.ai.updatePluginConfig(
        guildId,
        {
          stScriptBridge: {
            enabled: true,
            scriptId: imported.meta.id,
          },
        },
        activate,
        interaction.channelId,
      );
      if (bindRes.ok) {
        activateNote =
          activate === 'channel'
            ? `🧪 已立即挂载到当前频道 <#${interaction.channelId}> 的独立 Worker 宿主！`
            : '🌐 已立即设为全服启用的外部酒馆脚本宿主！';
      }
    }

    await interaction.editReply({
      embeds: [
        createSuccessEmbed(
          '🔌 外部酒馆脚本导入成功',
          [
            `• **脚本 ID**：\`${imported.meta.id}\``,
            `• **脚本名称**：**${imported.meta.name}**`,
            `• **格式 / 体积**：\`${imported.meta.sourceFormat}\` ｜ ${(imported.meta.contentBytes / 1024).toFixed(1)} KiB ｜ SHA \`${imported.meta.contentSha256.slice(0, 8)}\``,
            `• **挂载状态**：${activateNote}`,
            '',
            '提示：可用 `/ai 插件 脚本参数` 透传开关 JSON（如双马尾 M2 档：`{"encourageGuideEnabled":true,"toolTransport":true,"toolInputTransport":true,"routingLevel":"demote"}`），再运行 `/ai 调试 预览报文` 验证出站线缆报文。',
          ].join('\n'),
        ),
      ],
    });
    return;
  }

  if (sub === 'script_use') {
    const id = interaction.options.getString('id', true).trim();
    const scope = (interaction.options.getString('scope') ?? 'channel') as 'guild' | 'channel';
    const isOff = /^(?:off|none|disable|false|-)$/i.test(id);

    const res = ctx.services.ai.updatePluginConfig(
      guildId,
      {
        stScriptBridge: isOff
          ? { enabled: false }
          : { enabled: true, scriptId: id },
      },
      scope,
      interaction.channelId,
    );
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 挂载脚本失败', res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          isOff ? '⏸️ 已停用外部酒馆脚本宿主' : '🔌 已挂载外部酒馆脚本宿主',
          isOff
            ? `${scope === 'channel' ? `当前频道 <#${interaction.channelId}>` : '全服默认'} 已切回原生传输插件管线（${summarizeAiPluginSettings(res.settings)}）。`
            : `${scope === 'channel' ? `当前频道 <#${interaction.channelId}>` : '全服默认'} 已启用外部脚本 \`${id}\`（运行于独立隔离 Worker）。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'script_config') {
    const rawJson = interaction.options.getString('json', true).trim();
    const scope = (interaction.options.getString('scope') ?? 'channel') as 'guild' | 'channel';
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '❌ JSON 格式错误',
            '请传入合法的 JSON 对象，例如：`{"encourageGuideEnabled":true,"toolTransport":true,"routingLevel":"demote"}`。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (!isRecord(parsed)) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 格式错误', '脚本配置必须是 JSON 对象 `{ ... }`。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const res = ctx.services.ai.updatePluginConfig(
      guildId,
      { stScriptBridge: { settingsOverride: parsed } },
      scope,
      interaction.channelId,
    );
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 保存脚本参数失败', res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '⚙️ 已更新外部酒馆脚本参数覆写',
          [
            `• **作用域**：${scope === 'channel' ? `🧪 当前频道 <#${interaction.channelId}>` : '🌐 全服默认'}`,
            `• **已生效参数**：\`${truncateText(JSON.stringify(res.settings.stScriptBridge.settingsOverride), 400)}\``,
          ].join('\n'),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'script_delete') {
    const id = interaction.options.getString('id', true).trim();
    const res = await ctx.services.ai.deleteStScript(guildId, id);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 删除失败', res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '🗑️ 已删除外部酒馆脚本',
          `已从私有目录移除脚本 \`${id}\`，并终止其隔离 Worker 进程及解除引用绑定。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }
}
