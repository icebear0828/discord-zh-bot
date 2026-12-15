import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
} from 'discord.js';
import { sanitizeAiWebSearchConfig } from '../config/defaults.js';
import type { AppContext } from '../core/context.js';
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

export function buildAdminAiSearchTab(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback?: MenuFeedback,
): BuiltMenuMessage {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const webSearch = sanitizeAiWebSearchConfig(cfg.ai.webSearch);
  const searchEnv = ctx.searchEnv;
  const sidecarReady = Boolean(searchEnv?.enabled && searchEnv.baseUrl);

  const sidecarStatusLine = sidecarReady
    ? `✅ 已就绪（\`${searchEnv!.baseUrl}\` ｜ 路由模型 \`${searchEnv!.routerModel}\`）`
    : searchEnv && searchEnv.baseUrl && !searchEnv.enabled
      ? `⏸️ 侧车已关闭（\`SEARCH_ENABLED=false\` ｜ 地址 \`${searchEnv.baseUrl}\` ｜ 路由模型 \`${searchEnv.routerModel}\`）`
      : searchEnv && searchEnv.enabled && !searchEnv.baseUrl
        ? `⚠️ 已开启但未配置 \`SEARCH_BASE_URL\`（路由模型 \`${searchEnv.routerModel}\`）`
        : '⚠️ 未配置（需在 `.env` 配置 `SEARCH_BASE_URL` 并启动本地 SearXNG 侧车）';

  const allowedText =
    webSearch.allowedChannelIds.length > 0
      ? webSearch.allowedChannelIds.map((id) => `<#${id}>`).join('、')
      : '未限定（默认跟随 AI 允许频道范围）';
  const ignoredText =
    webSearch.ignoredChannelIds.length > 0
      ? webSearch.ignoredChannelIds.map((id) => `<#${id}>`).join('、')
      : '无';

  const autoSelfieChannels = cfg.ai.selfie?.autoChannelIds ?? [];
  const channelOverrides = Object.entries(cfg.ai.channelOverrides ?? {}).filter(
    ([, override]) => typeof override.webSearchEnabled === 'boolean',
  );

  const descriptionLines = [
    `🔌 **侧车环境状态**：${sidecarStatusLine}`,
    ...(searchEnv
      ? [
          `⚙️ **侧车运行参数**：超时 **${searchEnv.timeoutMs}ms** ｜ 结果上限 **${searchEnv.maxResults}** 条 ｜ 正文抓取上限 **${searchEnv.maxFetchPages}** 页`,
        ]
      : []),
    `🌐 **本服联网搜索开关**：${webSearch.enabled ? (sidecarReady ? '✅ 已开启' : '🟡 已开启（等待侧车就绪后生效）') : '⛔ 已关闭'}`,
    `📎 **回复参考来源小字**：${webSearch.showSources ? '✅ 显示（在回复末尾附 `-# 🔍 参考：...` 小字）' : '🙈 隐藏（仅作模型参考，不展示小字）'}`,
    `📌 **搜索白名单频道**：${allowedText}`,
    `🔕 **搜索屏蔽频道**：${ignoredText}`,
    ...(autoSelfieChannels.length > 0
      ? [
          `🔞 **自动跟图频道默认关闭**：${autoSelfieChannels.map((id) => `<#${id}>`).join('、')}（默认不联网，避免打断沉浸角色扮演；仅频道覆盖显式开启时例外）`,
        ]
      : []),
    ...(channelOverrides.length > 0
      ? [
          `🧪 **频道级显式覆盖**：${channelOverrides.map(([chId, ov]) => `<#${chId}>（${ov.webSearchEnabled ? '强制开' : '强制关'}）`).join('、')}`,
        ]
      : []),
    '',
    '💡 实际生效需同时满足「侧车已就绪」与「本服联网搜索开启」；普通闲聊 0ms 跳过，语音模式下仅响应显式搜索口令。',
  ];

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · AI 联网搜索配置`, iconURL: actor.avatarUrl })
    .setTitle('🌐 AI 联网搜索管理（SearXNG 侧车）')
    .setDescription(withFeedback(truncateText(descriptionLines.join('\n'), 4000), feedback))
    .setFooter({ text: '🔒 仅管理员可见；修改立即生效，自动跟图频道默认关闭联网搜索' })
    .setTimestamp();

  const allowedSelect = new ChannelSelectMenuBuilder()
    .setCustomId('menu:chan:admin_ai_search_allowed')
    .setPlaceholder('📌 可选：设置联网搜索白名单频道（清空即跟随 AI 范围）...')
    .setChannelTypes(
      ChannelType.GuildText,
      ChannelType.PublicThread,
      ChannelType.PrivateThread,
    )
    .setMinValues(0)
    .setMaxValues(10);
  if (webSearch.allowedChannelIds.length > 0) {
    allowedSelect.setDefaultChannels(webSearch.allowedChannelIds.slice(0, 10));
  }

  const ignoreSelect = new ChannelSelectMenuBuilder()
    .setCustomId('menu:chan:admin_ai_search_ignore')
    .setPlaceholder('🔕 可选：设置联网搜索屏蔽频道（清空即取消）...')
    .setChannelTypes(
      ChannelType.GuildText,
      ChannelType.PublicThread,
      ChannelType.PrivateThread,
    )
    .setMinValues(0)
    .setMaxValues(10);
  if (webSearch.ignoredChannelIds.length > 0) {
    ignoreSelect.setDefaultChannels(webSearch.ignoredChannelIds.slice(0, 10));
  }

  const components: MenuComponentRow[] = [
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(allowedSelect),
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(ignoreSelect),
    buttonRow(
      makeButton(
        'menu:admin:ai_search_toggle',
        `🌐 联网搜索: ${webSearch.enabled ? '开' : '关'}`,
        webSearch.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_search_toggle_sources',
        `📎 参考来源小字: ${webSearch.showSources ? '显示' : '隐藏'}`,
        webSearch.showSources ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_search_clear_channels',
        '🧹 清空频道限制',
        ButtonStyle.Secondary,
        webSearch.allowedChannelIds.length === 0 && webSearch.ignoredChannelIds.length === 0,
      ),
    ),
    buttonRow(
      makeButton('menu:nav:admin_ai:channels', '🔕 频道范围', ButtonStyle.Secondary),
      makeButton('menu:nav:admin_ai:basic', '🎭 人设与参数', ButtonStyle.Primary),
      makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  ];

  return { embeds: [embed], components };
}
