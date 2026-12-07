import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type VoiceBasedChannel,
} from 'discord.js';
import type { DiscordGatewayAdapterCreator } from '@discordjs/voice';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import type { VoiceChannelLike, VoiceGuildLike, VoiceTextChannelLike } from '../../services/voice/voiceChatService.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { requireBotAdmin, requireGuildMember } from '../guards.js';

function buildVoiceCommandData() {
  return applyZh(
    new SlashCommandBuilder()
      .setName('voice')
      .setDescription('实时语音聊天加入、退出与状态查看')
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('join')
            .setDescription('邀请机器人加入当前或指定的语音频道开始实时语音聊天（管理员）')
            .addChannelOption((opt) =>
              applyZh(
                opt
                  .setName('channel')
                  .setDescription('指定要加入的语音频道（留空则加入你所在的语音频道）')
                  .addChannelTypes(ChannelType.GuildVoice)
                  .setRequired(false),
                '频道',
                '指定要加入的语音频道（留空默认你当前所在的语音频道）',
              ),
            ),
          '加入',
          '邀请机器人加入语音频道开始实时语音聊天（仅管理员）',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('leave')
            .setDescription('让机器人退出语音频道并释放语音连接（管理员）'),
          '离开',
          '让机器人退出当前语音频道（仅管理员）',
          '離開',
          '讓機器人退出目前語音頻道（僅管理員）',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('status')
            .setDescription('查看当前实时语音聊天状态、触发模式、STT 健康与 TTS 用量'),
          '状态',
          '查看实时语音聊天连接状态与配置摘要',
          '狀態',
          '查看即時語音聊天連線狀態與設定摘要',
        ),
      ),
    '语音',
    '实时语音聊天控制与状态查看',
    '語音',
    '即時語音聊天控制與狀態查看',
  );
}

function checkBotVoiceChannelPermissions(
  guild: Guild,
  voiceChannel: VoiceBasedChannel,
): string | null {
  const me = guild.members.me;
  if (!me) return null;
  const perms = voiceChannel.permissionsFor(me);
  if (!perms) return null;
  const missing: string[] = [];
  if (!perms.has(PermissionFlagsBits.ViewChannel)) missing.push('查看频道');
  if (!perms.has(PermissionFlagsBits.Connect)) missing.push('连接语音频道');
  if (!perms.has(PermissionFlagsBits.Speak)) missing.push('在语音频道说话');
  if (missing.length > 0) {
    return `我在 <#${voiceChannel.id}> 缺少权限：**${missing.join('、')}**，请先开启后再试。`;
  }
  return null;
}

export const voiceCommand: CommandDefinition = {
  name: 'voice',
  data: buildVoiceCommandData(),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const sub = interaction.options.getSubcommand();
    const voiceChat = ctx.services.voiceChat;

    if (sub === 'status') {
      const guildCtx = await requireGuildMember(interaction);
      if (!guildCtx) return;

      if (!voiceChat) {
        await interaction.reply({
          embeds: [createInfoEmbed('🎙️ 实时语音聊天未初始化', '当前机器人实例未挂载语音聊天服务。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply();
      const status = await voiceChat.getGuildStatus(guildCtx.guildId);
      const session = status.session;

      const modeText = session
        ? session.triggerMode === 'solo_hands_free'
          ? status.soloBargeInMs > 0
            ? `1v1 免唤醒（持续 ${status.soloBargeInMs}ms 语音可打断）`
            : '1v1 免唤醒'
          : `多人唤醒词 + ${status.hotWindowSec}s 活跃说话人热窗口${session.hotWindowActive ? `（剩余 ${session.hotWindowRemainingSec}s）` : ''}`
        : `未连接（多人模式热窗口 ${status.hotWindowSec}s）`;

      const quotaText =
        status.dailyTtsSoftLimit > 0
          ? `${status.dailyTtsUsedChars} / ${status.dailyTtsSoftLimit} 字`
          : `${status.dailyTtsUsedChars} 字（无上限）`;

      const voiceLlmText = status.llmModelOverride
        ? `\`${status.llmModelOverride}\``
        : '默认 (跟随文字频道)';

      const lines = [
        `• **实例状态**：${status.enabled ? (status.configured ? '✅ 已启用并就绪' : `⚠️ 已开启但未就绪（${status.unconfiguredReason ?? '配置异常'}）`) : '⏸️ 当前实例已关闭（VOICE_CHAT_ENABLED=false）'}`,
        `• **当前语音频道**：${session ? `<#${session.voiceChannelId}>（频道内真人 **${session.humanCount}** 人）` : '未连接'}`,
        `• **触发模式**：${modeText}`,
        `• **唤醒词**：${status.wakeWords.length > 0 ? status.wakeWords.map((w) => `\`${w}\``).join(' / ') : '未配置'}`,
        `• **本地 STT 服务**：${status.sttHealthy ? '✅ 在线正常' : '⚠️ 未连通'}`,
        `• **语音 LLM 模型**：${voiceLlmText}`,
        `• **TTS 模型**：\`${status.ttsModel ?? '未配置'}\``,
        `• **今日 TTS 用量**：${quotaText}`,
        `• **点歌共存**：${status.musicActive ? '🎵 放歌中（开口说话时自动避让，说完恢复）' : '空闲'}`,
      ];

      await interaction.editReply({
        embeds: [createInfoEmbed('🎙️ 实时语音聊天状态', lines.join('\n'))],
      });
      return;
    }

    // join and leave are Bot Admin only
    const adminCtx = await requireBotAdmin(interaction, ctx);
    if (!adminCtx) return;

    if (!voiceChat) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 语音服务未就绪', '实时语音聊天服务尚未初始化。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'leave') {
      const left = voiceChat.leaveChannel(adminCtx.guildId, { alsoStopMusic: true });
      if (!left) {
        await interaction.reply({
          embeds: [createInfoEmbed('🎙️ 未在语音频道中', '我现在没有连接任何语音频道哦~')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.reply({
        embeds: [
          createSuccessEmbed(
            '👋 已退出语音频道',
            '已关闭实时语音聊天并释放语音频道连接（如在放歌也已一并停止），想聊随时再叫我~',
          ),
        ],
      });
      return;
    }

    if (sub === 'join') {
      if (!voiceChat.isConfigured()) {
        await interaction.reply({
          embeds: [
            createErrorEmbed(
              '🎙️ 语音聊天未启用',
              voiceChat.getUnconfiguredReason() ?? '实时语音聊天暂未配置完成。',
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const guild = interaction.guild;
      if (!guild) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 仅限服务器内使用', '无法获取当前服务器上下文。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const optChannel = interaction.options.getChannel('channel', false);
      let targetVoiceChannel: VoiceBasedChannel | null = null;
      if (optChannel) {
        const cached = guild.channels.cache.get(optChannel.id);
        if (cached && cached.isVoiceBased()) {
          targetVoiceChannel = cached;
        } else {
          await interaction.reply({
            embeds: [createErrorEmbed('❌ 无效的语音频道', '请选择一个有效的服务器语音频道。')],
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
      } else {
        targetVoiceChannel = adminCtx.member.voice.channel;
      }

      if (!targetVoiceChannel) {
        await interaction.reply({
          embeds: [
            createErrorEmbed(
              '🎙️ 请先进入语音频道',
              '你还没进入语音频道呢，先进一个语音频道或在 `/语音 加入` 中指定频道吧~',
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const permErr = checkBotVoiceChannelPermissions(guild, targetVoiceChannel);
      if (permErr) {
        await interaction.reply({
          embeds: [createErrorEmbed('🎙️ 缺少语音频道权限', permErr)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const botUserId = interaction.client.user?.id;
      if (!botUserId) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 机器人尚未就绪', '无法读取机器人自身用户 ID，请稍后再试。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply();

      const res = await voiceChat.joinChannel({
        guildId: adminCtx.guildId,
        guild: guild as unknown as VoiceGuildLike,
        voiceChannel: targetVoiceChannel as unknown as VoiceChannelLike,
        fallbackTextChannel:
          (interaction.channel as unknown as VoiceTextChannelLike | null) ?? null,
        botUserId,
        adapterCreator: guild.voiceAdapterCreator as unknown as DiscordGatewayAdapterCreator,
      });

      if (!res.ok) {
        await interaction.editReply({
          embeds: [createErrorEmbed('❌ 加入语音失败', res.errorMessage)],
        });
        return;
      }

      const status = await voiceChat.getGuildStatus(adminCtx.guildId);
      const modeDesc =
        res.snapshot.triggerMode === 'solo_hands_free'
          ? '1v1 免唤醒模式（直接开口即可对话）'
          : `多人模式（叫 ${status.wakeWords.map((w) => `\`${w}\``).join(' / ') || '唤醒词'} 触发，随后 ${status.hotWindowSec}s 热窗口免唤醒）`;

      const voiceLlmText = res.snapshot.llmModelOverride
        ? `\`${res.snapshot.llmModelOverride}\``
        : '默认 (跟随文字频道)';

      const lines = [
        `• **频道**：<#${res.snapshot.voiceChannelId}>（当前真人 **${res.snapshot.humanCount}** 人）`,
        `• **模式**：${modeDesc}`,
        `• **本地 STT**：${res.sttHealthy ? '✅ 在线正常' : '⚠️ 暂未连通'}`,
        `• **语音 LLM 模型**：${voiceLlmText}`,
        `• **TTS 模型**：\`${res.snapshot.ttsModel}\``,
      ];
      if (res.warning) {
        lines.push(`\n${res.warning}`);
      }

      await interaction.editReply({
        embeds: [
          createSuccessEmbed(
            res.alreadyInChannel ? '🎙️ 已在当前语音频道' : '🎙️ 已加入语音频道',
            lines.join('\n'),
          ),
        ],
      });
    }
  },
};
