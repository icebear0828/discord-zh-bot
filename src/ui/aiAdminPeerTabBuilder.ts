import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  UserSelectMenuBuilder,
} from 'discord.js';
import {
  AI_PEER_CHAT_MAX_BOT_IDS,
  resolveEffectivePeerChatConfig,
} from '../config/defaults.js';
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

export function buildAdminAiPeerTab(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback?: MenuFeedback,
): BuiltMenuMessage {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const envDefaults = ctx.peerChatEnvDefaults ?? ctx.services.peerChatCoordinator?.getEnvDefaults();
  const peer = resolveEffectivePeerChatConfig(cfg.ai, envDefaults);
  const usingEnvDefaults = Boolean(envDefaults && cfg.ai.peerChat?.configured !== true);

  const botsText =
    peer.peerBotIds.length > 0
      ? peer.peerBotIds.map((id) => `<@${id}>`).join('、')
      : '未配置（请在下方选择信任同伴 Bot 账号）';
  const allowedText =
    peer.allowedChannelIds.length > 0
      ? peer.allowedChannelIds.map((id) => `<#${id}>`).join('、')
      : '未限定（默认跟随 AI 现有频道规则）';
  const ignoredText =
    peer.ignoredChannelIds.length > 0
      ? peer.ignoredChannelIds.map((id) => `<#${id}>`).join('、')
      : '无';

  const sourceHint = usingEnvDefaults
    ? '（当前继承 `.env` 默认值，任意后台改动将写入本服覆盖）'
    : cfg.ai.peerChat?.configured === true
      ? '（已由本服管理后台独立配置）'
      : '（默认关闭）';

  const description = [
    `🤝 **互聊总开关**：${peer.enabled ? '✅ 已开启' : '⛔ 已关闭'}${sourceHint}`,
    `🤖 **信任同伴白名单**（${peer.peerBotIds.length}/${AI_PEER_CHAT_MAX_BOT_IDS}）：${botsText}`,
    `🔁 **防死循环与节奏**：连续上限 **${peer.maxConsecutiveTurns}** 轮 ｜ 拟人延迟 **${peer.minReplyDelayMs} ~ ${peer.maxReplyDelayMs}ms** ｜ 错峰接力超时 **${peer.dualMentionWaitTimeoutMs}ms**`,
    `⏱️ **小剧场冷却**：\`/ai 互聊 开始\` 频道冷却 **${peer.startCooldownSec}s** ｜ 📸 **互聊显式 SFW 自拍**：${peer.allowPeerSelfie ? '✅ 允许（禁 #wa 自动跟图与 R18）' : '⛔ 关闭'}`,
    `📌 **互聊独立白名单频道**：${allowedText}`,
    `🔕 **互聊独立屏蔽频道**：${ignoredText}`,
    '',
    '💡 群友可在允许频道用 `/ai 互聊 开始` / `/ai 互聊 停止` / `/ai 互聊 状态` 互动，或同时 `@` 双方 / `@共享身份组` 触发错峰接力。',
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · 双 Bot 同伴互聊配置`, iconURL: actor.avatarUrl })
    .setTitle('🤝 AI 双 Bot 同伴互聊管理')
    .setDescription(withFeedback(truncateText(description, 4000), feedback))
    .setFooter({ text: '🔒 仅管理员可见；两实例零 IPC 纯消息流协作，互聊自动禁写长期记忆与 R18' })
    .setTimestamp();

  const peerBotSelect = new UserSelectMenuBuilder()
    .setCustomId('menu:user:admin_ai_peer_bots')
    .setPlaceholder('🤖 选择信任同伴 Bot 白名单（仅保留 Bot，清空即移除）...')
    .setMinValues(0)
    .setMaxValues(AI_PEER_CHAT_MAX_BOT_IDS);
  if (peer.peerBotIds.length > 0) {
    peerBotSelect.setDefaultUsers(peer.peerBotIds.slice(0, AI_PEER_CHAT_MAX_BOT_IDS));
  }

  const peerAllowedSelect = new ChannelSelectMenuBuilder()
    .setCustomId('menu:chan:admin_ai_peer_allowed')
    .setPlaceholder('📌 可选：设置互聊独立白名单频道（清空即跟随 AI 范围）...')
    .setChannelTypes(
      ChannelType.GuildText,
      ChannelType.PublicThread,
      ChannelType.PrivateThread,
    )
    .setMinValues(0)
    .setMaxValues(10);
  if (peer.allowedChannelIds.length > 0) {
    peerAllowedSelect.setDefaultChannels(peer.allowedChannelIds.slice(0, 10));
  }

  const peerIgnoreSelect = new ChannelSelectMenuBuilder()
    .setCustomId('menu:chan:admin_ai_peer_ignore')
    .setPlaceholder('🔕 可选：设置互聊独立屏蔽频道（清空即取消）...')
    .setChannelTypes(
      ChannelType.GuildText,
      ChannelType.PublicThread,
      ChannelType.PrivateThread,
    )
    .setMinValues(0)
    .setMaxValues(10);
  if (peer.ignoredChannelIds.length > 0) {
    peerIgnoreSelect.setDefaultChannels(peer.ignoredChannelIds.slice(0, 10));
  }

  const components: MenuComponentRow[] = [
    new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(peerBotSelect),
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(peerAllowedSelect),
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(peerIgnoreSelect),
    buttonRow(
      makeButton(
        'menu:admin:ai_peer_toggle',
        `🤝 互聊总开关: ${peer.enabled ? '开' : '关'}`,
        peer.enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton('menu:modal:admin_ai_peer_params', '⚙️ 轮次与延迟参数', ButtonStyle.Primary),
      makeButton(
        'menu:admin:ai_peer_toggle_selfie',
        `📸 互聊显式自拍: ${peer.allowPeerSelfie ? '开' : '关'}`,
        peer.allowPeerSelfie ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin:ai_peer_clear_bots',
        '🧹 清空白名单',
        ButtonStyle.Danger,
        peer.peerBotIds.length === 0,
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
