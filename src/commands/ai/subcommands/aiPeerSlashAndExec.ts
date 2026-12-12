import {
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
  type SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import {
  isPeerChatAllowedInChannel,
  resolveEffectivePeerChatConfig,
  type GuildConfig,
} from '../../../config/defaults.js';
import type { AppContext } from '../../../core/context.js';
import { fetchSendableChannel } from '../../../interactions/menuHelpers.js';
import {
  AiPeerChatCoordinator,
  buildPeerStartNoticeText,
  PEER_STOP_NOTICE_TEXT,
} from '../../../services/ai/aiPeerChatCoordinator.js';
import type {
  GenerateAiReplyResult,
  MentionParticipant,
} from '../../../services/ai/aiTypes.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../../../ui/embeds.js';
import { applyZh } from '../../../ui/localization.js';
import { truncateText } from '../../../ui/menuShared.js';

const fallbackPeerCoordinator = new AiPeerChatCoordinator();

interface ChannelWithPermissionsFor {
  permissionsFor?: (member: GuildMember) => { has(permission: bigint): boolean } | null;
}

interface EligiblePeerCandidate {
  id: string;
  primaryName: string;
  names: string[];
}

function resolvePeerCoordinator(ctx: AppContext): AiPeerChatCoordinator {
  return ctx.services.peerChatCoordinator ?? fallbackPeerCoordinator;
}

function hasChannelViewPermission(
  channel: ChatInputCommandInteraction['channel'],
  member: GuildMember,
): boolean {
  if (!channel || !('permissionsFor' in channel) || typeof channel.permissionsFor !== 'function') {
    return true;
  }
  const perms = (channel as ChannelWithPermissionsFor).permissionsFor?.(member);
  if (!perms) return true;
  return perms.has(PermissionFlagsBits.ViewChannel);
}

async function resolveInteractionSendableChannel(interaction: ChatInputCommandInteraction) {
  const direct = interaction.channel;
  if (direct && typeof direct.isSendable === 'function' && direct.isSendable()) {
    return direct;
  }
  return fetchSendableChannel(interaction.client, interaction.channelId, interaction.guild);
}

async function resolveEligiblePeers(
  interaction: ChatInputCommandInteraction,
  peerBotIds: ReadonlyArray<string>,
  cfg: GuildConfig,
): Promise<EligiblePeerCandidate[]> {
  const profileAliasById = new Map<string, string>();
  for (const profile of cfg.ai.userProfiles) {
    const alias = profile.alias.trim();
    if (alias) {
      profileAliasById.set(profile.userId, alias);
    }
  }

  const membersMgr = interaction.guild?.members;
  const cache = membersMgr?.cache;
  const canFetch = typeof membersMgr?.fetch === 'function';
  const eligible: EligiblePeerCandidate[] = [];

  for (const peerId of peerBotIds) {
    const profileAlias = profileAliasById.get(peerId);
    let member: GuildMember | undefined = cache?.get(peerId);

    if (!member && canFetch) {
      member = (await membersMgr.fetch(peerId).catch(() => null)) ?? undefined;
      if (!member) {
        continue;
      }
    }

    if (member) {
      if (!hasChannelViewPermission(interaction.channel, member)) {
        continue;
      }
      const names = [
        profileAlias,
        member.displayName?.trim(),
        member.user?.displayName?.trim(),
        member.user?.username?.trim(),
      ].filter((name): name is string => Boolean(name));
      const uniqueNames = [...new Set(names)];
      eligible.push({
        id: peerId,
        primaryName: uniqueNames[0] ?? '同伴',
        names: uniqueNames.length > 0 ? uniqueNames : ['同伴'],
      });
      continue;
    }

    const fallbackName = profileAlias ?? '同伴';
    eligible.push({
      id: peerId,
      primaryName: fallbackName,
      names: [fallbackName],
    });
  }

  return eligible;
}

function ensurePeerMentionInFirstChunk(firstChunk: string, peerBotId: string): string {
  const mentionRe = new RegExp(`<@!?${peerBotId}>`);
  if (mentionRe.test(firstChunk)) {
    return firstChunk;
  }
  const prefix = `<@${peerBotId}> `;
  const maxBodyLen = Math.max(1, 2000 - prefix.length);
  return `${prefix}${firstChunk.slice(0, maxBodyLen)}`;
}

export function attachAiPeerSlashGroup(
  builder: SlashCommandSubcommandsOnlyBuilder,
): SlashCommandSubcommandsOnlyBuilder {
  return builder.addSubcommandGroup((group) =>
    applyZh(
      group
        .setName('peer')
        .setDescription('发起、停止或查看双 Bot 同伴互聊小剧场状态')
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('start')
              .setDescription('围绕指定话题发起本频道的双 Bot 互聊小剧场')
              .addStringOption((opt) =>
                applyZh(
                  opt
                    .setName('topic')
                    .setDescription('本场互聊的话题（1~200字）')
                    .setMinLength(1)
                    .setMaxLength(200)
                    .setRequired(true),
                  '话题',
                  '本场互聊的话题（1~200字）',
                ),
              )
              .addIntegerOption((opt) =>
                applyZh(
                  opt
                    .setName('turns')
                    .setDescription('可选，本次小剧场连续轮数上限（2~12）')
                    .setMinValue(2)
                    .setMaxValue(12),
                  '轮数',
                  '可选，本次小剧场连续轮数上限（2~12）',
                ),
              ),
            '开始',
            '围绕指定话题发起本频道的双 Bot 互聊小剧场',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('stop')
              .setDescription('立即中止本频道的双 Bot 互聊（发起人或管理员可用）'),
            '停止',
            '立即中止本频道的双 Bot 互聊（发起人或管理员可用）',
          ),
        )
        .addSubcommand((sub) =>
          applyZh(
            sub
              .setName('status')
              .setDescription('查看本服与当前频道的双 Bot 同伴互聊状态与参数'),
            '状态',
            '查看本服与当前频道的双 Bot 同伴互聊状态与参数',
          ),
        ),
      '互聊',
      '发起、停止或查看双 Bot 同伴互聊小剧场状态',
    ),
  );
}

export async function executeAiPeerGroup(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  cfg: GuildConfig,
  member: GuildMember,
  sub: string,
  isAdmin: boolean,
): Promise<void> {
  const coordinator = resolvePeerCoordinator(ctx);
  const selfBotId = interaction.client?.user?.id;
  const envDefaults = ctx.peerChatEnvDefaults ?? coordinator.getEnvDefaults();
  const effectivePeerCfg = resolveEffectivePeerChatConfig(cfg.ai, envDefaults, selfBotId);
  const channelAllowed = isPeerChatAllowedInChannel(
    cfg,
    interaction.channelId,
    envDefaults,
    selfBotId,
  );

  if (sub === 'status') {
    const usingEnvDefaults = Boolean(envDefaults && cfg.ai.peerChat?.configured !== true);
    const snapshot = coordinator.getChannelStatusSnapshot(
      interaction.channelId,
      effectivePeerCfg.startCooldownSec,
    );
    const peerListText =
      effectivePeerCfg.peerBotIds.length > 0
        ? effectivePeerCfg.peerBotIds.map((id) => `<@${id}>`).join('、')
        : '未配置';
    const sourceText = usingEnvDefaults
      ? '`.env` 默认配置生效中'
      : cfg.ai.peerChat?.configured === true
        ? '管理后台 GuildConfig 已覆盖'
        : '默认配置（未开启）';
    const cooldownText =
      snapshot.cooldownRemainingSec > 0
        ? `冷却中（剩余 **${snapshot.cooldownRemainingSec}s** / 总计 ${effectivePeerCfg.startCooldownSec}s）`
        : `就绪（频道冷却 ${effectivePeerCfg.startCooldownSec}s）`;
    const turnsText =
      snapshot.overrideMaxTurns !== null
        ? `默认 **${effectivePeerCfg.maxConsecutiveTurns}** 轮 ｜ 本场临时上限 **${snapshot.overrideMaxTurns}** 轮`
        : `**${effectivePeerCfg.maxConsecutiveTurns}** 轮`;

    const lines = [
      `• **互聊总开关**：${effectivePeerCfg.enabled ? '✅ 已开启' : '⛔ 已关闭'}（${sourceText}）`,
      `• **当前频道状态**：${channelAllowed ? '✅ 允许双 Bot 互聊' : '⛔ 当前频道不允许互聊（受频道规则或开关限制）'}`,
      `• **信任同伴白名单**：${peerListText}`,
      `• **连续轮次上限**：${turnsText}`,
      `• **拟人延迟范围**：**${effectivePeerCfg.minReplyDelayMs}ms ~ ${effectivePeerCfg.maxReplyDelayMs}ms** ｜ 错峰超时 **${effectivePeerCfg.dualMentionWaitTimeoutMs}ms**`,
      `• **互聊显式 SFW 自拍**：${effectivePeerCfg.allowPeerSelfie ? '✅ 允许（禁 #wa 自动跟图与 R18）' : '⛔ 关闭'}`,
      `• **发起小剧场冷却**：${cooldownText}`,
      `• **频道实时快照**：发起人 ${snapshot.starterUserId ? `<@${snapshot.starterUserId}>` : '无'} ｜ 等待中延迟 **${snapshot.activeDelayCount}** ｜ 错峰等待 **${snapshot.pendingDualMentionCount}** ｜ 代际 \`#${snapshot.generation}\``,
    ];

    await interaction.reply({
      embeds: [createInfoEmbed('🤝 双 Bot 同伴互聊状态', truncateText(lines.join('\n'), 4000))],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'stop') {
    const starterUserId = coordinator.getChannelStarterUserId(interaction.channelId);
    if (!isAdmin && starterUserId !== interaction.user.id) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '🔒 权限不足',
            '只有本频道互聊小剧场的发起人或管理员才能执行 `/ai 互聊 停止` 急停操作。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const stopStats = coordinator.triggerChannelStop(interaction.channelId);
    const sendableChannel = await resolveInteractionSendableChannel(interaction);
    let broadcastSent = false;
    if (sendableChannel) {
      try {
        await sendableChannel.send({
          content: PEER_STOP_NOTICE_TEXT,
          allowedMentions: { parse: [] },
        });
        broadcastSent = true;
      } catch {
        broadcastSent = false;
      }
    }

    const cancelSummary = `已取消延迟任务 ${stopStats.cancelledDelays} 个、错峰等待 ${stopStats.cancelledDualMentions} 个、中止生成 ${stopStats.abortedTurns} 个。`;
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '🛑 已暂停本频道的双 Bot 互聊',
          broadcastSent
            ? `已向频道广播跨进程急停信号，同伴 Bot 将同步停手。\n${cancelSummary}`
            : `已在本地中止本频道互聊队列（未能向频道发送公开急停提示，请检查频道发言权限）。\n${cancelSummary}`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'start') {
    const topic = interaction.options.getString('topic', true).trim();
    const requestedTurns = interaction.options.getInteger('turns');

    if (!topic) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 话题不能为空', '请提供一个有效的互聊话题（1~200字）。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!ctx.services.ai.isConfigured()) {
      await interaction.reply({
        embeds: [
          createErrorEmbed('❌ AI 服务未就绪', '当前尚未配置 AI 对话网关，无法发起双 Bot 互聊。'),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!effectivePeerCfg.enabled) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⛔ 同伴互聊未开启',
            '当前服务器尚未开启双 Bot 同伴互聊，请联系管理员前往 `/菜单 → AI 配置 → 频道范围 → 🤝 同伴互聊` 开启。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!channelAllowed) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⛔ 当前频道不支持互聊',
            '当前频道未开放双 Bot 互聊（可能被 AI 或同伴互聊的频道白名单/屏蔽列表限制）。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (effectivePeerCfg.peerBotIds.length === 0) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⚠️ 未配置信任同伴',
            '当前服务器尚未配置任何信任同伴 Bot 白名单，请联系管理员在后台添加同伴 Bot 后再试。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cooldown = coordinator.checkStartCooldown(
      interaction.channelId,
      effectivePeerCfg.startCooldownSec,
    );
    if (!cooldown.allowed) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⏳ 互聊小剧场冷却中',
            `本频道刚发起过互聊小剧场，请 **${cooldown.retryAfterSec} 秒**后再试（频道冷却：${effectivePeerCfg.startCooldownSec}s）。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const sendableChannel = await resolveInteractionSendableChannel(interaction);
    if (!sendableChannel) {
      await interaction.reply({
        embeds: [
          createErrorEmbed('❌ 无法发送消息', '当前频道不支持发送消息，无法发起双 Bot 互聊。'),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const eligiblePeers = await resolveEligiblePeers(interaction, effectivePeerCfg.peerBotIds, cfg);
    const targetPeer = eligiblePeers[0];
    if (!targetPeer) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⚠️ 本频道暂无可见同伴',
            '信任白名单中的同伴 Bot 当前不在此频道可见（请确认同伴 Bot 已入服且拥有本频道查看权限）。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const maxAllowedOverride = Math.min(
      12,
      Math.max(effectivePeerCfg.maxConsecutiveTurns * 2, 10),
    );
    const targetTurns =
      requestedTurns !== null
        ? Math.max(2, Math.min(maxAllowedOverride, requestedTurns))
        : effectivePeerCfg.maxConsecutiveTurns;

    coordinator.setChannelTurnOverride(
      interaction.channelId,
      targetTurns,
      interaction.user.id,
      effectivePeerCfg.startCooldownSec,
    );

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const starterName =
      member.displayName?.trim() || interaction.user.displayName?.trim() || interaction.user.username;
    const peerChatParticipants: MentionParticipant[] = eligiblePeers.map((peer) => ({
      id: peer.id,
      names: peer.names,
    }));
    const openerPrompt = [
      `群友「${starterName}」想看你和 @${targetPeer.primaryName} 聊聊这个话题：「${topic}」。`,
      `请你以自己一贯的性格和语气，自然地向 @${targetPeer.primaryName} 搭话并抛出一个轻松有趣的开场白，引导对方接话。不要提及指令、系统或互聊规则。`,
    ].join('\n');

    let res: GenerateAiReplyResult;
    try {
      res = await ctx.services.ai.generateReply(
        {
          guildId,
          channelId: interaction.channelId,
          userId: interaction.user.id,
          userName: starterName,
          userHandle: interaction.user.username,
          messageId: interaction.id,
          messageTimestamp: Date.now(),
          userContent: openerPrompt,
          mentionedUsers: [{ id: targetPeer.id, name: targetPeer.primaryName }],
          peerChatEnabledInChannel: true,
          trustedPeerBotIds: [...effectivePeerCfg.peerBotIds],
          peerChatParticipants,
          isPeerTopicOpener: true,
          peerTurnMeta: {
            turnIndex: 1,
            maxTurns: targetTurns,
            isFinalTurn: false,
            topicHint: topic,
          },
        },
        selfBotId,
      );
    } catch (err) {
      coordinator.clearChannelTurnOverride(interaction.channelId);
      const detail = err instanceof Error ? err.message : String(err);
      await interaction.editReply({
        embeds: [createErrorEmbed('❌ 发起互聊失败', `生成开场白出错：${truncateText(detail, 240)}`)],
      });
      return;
    }

    if (!res.ok) {
      coordinator.clearChannelTurnOverride(interaction.channelId);
      await interaction.editReply({
        embeds: [createErrorEmbed('❌ 发起互聊失败', res.errorMessage)],
      });
      return;
    }

    const rawChunks = res.chunks.length > 0 ? res.chunks : [res.replyText];
    const firstChunk = ensurePeerMentionInFirstChunk(rawChunks[0] ?? '', targetPeer.id);
    const allowedUsers = [...new Set([...res.allowedMentionUserIds, targetPeer.id])];
    const startBannerText = buildPeerStartNoticeText(topic, targetTurns);

    try {
      await sendableChannel.send({
        content: startBannerText,
        allowedMentions: { parse: [] },
      });
      await sendableChannel.send({
        content: firstChunk,
        allowedMentions: { parse: [], users: allowedUsers },
      });
      for (const extraChunk of rawChunks.slice(1)) {
        if (!extraChunk.trim()) continue;
        await sendableChannel.send({
          content: extraChunk,
          allowedMentions: { parse: [], users: res.allowedMentionUserIds },
        });
      }
    } catch (err) {
      coordinator.clearChannelTurnOverride(interaction.channelId);
      const detail = err instanceof Error ? err.message : String(err);
      await interaction.editReply({
        embeds: [
          createErrorEmbed(
            '❌ 发送开场白失败',
            `无法在本频道发送消息（请检查 Bot 发言权限）：${truncateText(detail, 200)}`,
          ),
        ],
      });
      return;
    }

    await interaction.editReply({
      embeds: [
        createSuccessEmbed(
          '🤝 双 Bot 互聊小剧场已开启',
          [
            `• **开场话题**：${truncateText(topic, 120)}`,
            `• **受邀同伴**：<@${targetPeer.id}>`,
            `• **本场轮次上限**：**${targetTurns}** 轮`,
            `• **随时停止**：可执行 \`/ai 互聊 停止\` 一键急停，或直接在频道发言自然打断。`,
          ].join('\n'),
        ),
      ],
    });
  }
}
