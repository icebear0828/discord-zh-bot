import {
  MessageFlags,
  type ButtonInteraction,
  type GuildMember,
  type StringSelectMenuInteraction,
} from 'discord.js';
import type { AppContext } from '../core/context.js';
import { checkMemberVoiceReady } from '../services/music/voicePermissionHelper.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import { createErrorEmbed, createSuccessEmbed } from '../ui/embeds.js';
import {
  buildMusicNowPlayingCard,
  buildMusicQueueEmbed,
  formatLoopModeLabel,
} from '../ui/musicCardBuilder.js';
import { checkModuleDisabled } from './menuHelpers.js';

function getMemberFromInteraction(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
): GuildMember | null {
  if (interaction.inCachedGuild()) {
    return interaction.member;
  }
  return null;
}

export async function handleMusicButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;

  const disabledMsg = checkModuleDisabled(ctx, guildId, 'music', '语音点歌');
  if (disabledMsg) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const musicSvc = ctx.services.music;
  if (!musicSvc) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 点歌服务未就绪', '语音点歌服务尚未初始化。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const action = interaction.customId.slice('music:'.length);
  const snapshot = musicSvc.getSnapshot(guildId);
  if (!snapshot) {
    await interaction.reply({
      embeds: [createErrorEmbed('🎵 点歌台已关闭', '当前没有正在进行的语音播放会话，可重新 `/点歌 播放`。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'queue') {
    await interaction.reply({
      embeds: [buildMusicQueueEmbed(snapshot)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = getMemberFromInteraction(interaction);
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const isAdmin = isMemberBotAdmin(member, cfg, interaction.user.id);
  const inSameVoice = member?.voice.channelId === snapshot.voiceChannelId;

  if (!isAdmin && !inSameVoice) {
    await interaction.reply({
      embeds: [
        createErrorEmbed(
          '🎙️ 请先进入同个语音频道',
          `需要进入 <#${snapshot.voiceChannelId}> 才能控制播放器哦。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'toggle_pause') {
    const res = musicSvc.togglePause(guildId);
    if (!res.ok || !res.snapshot) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 操作失败', res.ok ? '当前未播放歌曲。' : res.errorMessage)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.update(
      buildMusicNowPlayingCard(
        res.snapshot,
        res.paused
          ? `⏸️ <@${interaction.user.id}> 暂停了播放`
          : `▶️ <@${interaction.user.id}> 恢复了播放`,
      ),
    );
    return;
  }

  if (action === 'loop') {
    const res = musicSvc.cycleLoopMode(guildId);
    if (!res.ok || !res.snapshot || !res.loopMode) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 操作失败', res.ok ? '当前未连接语音。' : res.errorMessage)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.update(
      buildMusicNowPlayingCard(
        res.snapshot,
        `🔁 <@${interaction.user.id}> 切换为 **${formatLoopModeLabel(res.loopMode)}**`,
      ),
    );
    return;
  }

  if (action === 'skip') {
    const res = musicSvc.skip(guildId);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 切歌失败', res.errorMessage)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    // Give async next-track resolution a brief tick so the card reflects the incoming track
    await interaction.deferUpdate();
    await new Promise((resolve) => setTimeout(resolve, 250));
    const refreshed = musicSvc.getSnapshot(guildId);
    if (refreshed) {
      await interaction.editReply(
        buildMusicNowPlayingCard(
          refreshed,
          `⏭️ <@${interaction.user.id}> 跳过了 **${res.skippedTrack?.title ?? '上一首'}**`,
        ),
      );
    } else {
      await interaction.editReply({
        embeds: [createSuccessEmbed('⏭️ 已切歌', '队列已全部播放完毕~')],
        components: [],
      });
    }
    return;
  }

  if (action === 'stop') {
    const res = musicSvc.stop(guildId);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 停止失败', res.errorMessage)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.update({
      embeds: [
        createSuccessEmbed(
          '⏹️ 已停止播放',
          `<@${interaction.user.id}> 已停止放歌并让白虎姬退出语音频道。`,
        ),
      ],
      components: [],
    });
  }
}

export async function handleMusicStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;

  const disabledMsg = checkModuleDisabled(ctx, guildId, 'music', '语音点歌');
  if (disabledMsg) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const musicSvc = ctx.services.music;
  if (!musicSvc) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 点歌服务未就绪', '语音点歌服务尚未初始化。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const parts = interaction.customId.split(':');
  if (parts[1] !== 'pick') return;

  const requesterId = parts[2];
  if (requesterId && requesterId !== interaction.user.id) {
    await interaction.reply({
      embeds: [createErrorEmbed('🔒 这不是你的搜歌面板', '请使用自己的 `/点歌 搜索` 来选歌哦。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = getMemberFromInteraction(interaction);
  if (!member) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 仅限服务器内使用', '无法读取你的语音状态，请重试。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const voiceCheck = checkMemberVoiceReady(member);
  if (!voiceCheck.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('🎙️ 无法加入语音', voiceCheck.errorMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const bvid = interaction.values[0]?.trim();
  if (!bvid) return;

  await interaction.deferUpdate();
  const res = await musicSvc.enqueueByBvid({
    guildId,
    voiceChannelId: voiceCheck.voiceChannel.id,
    voiceChannelBitrate: voiceCheck.voiceChannel.bitrate,
    textChannelId: interaction.channelId,
    adapterCreator: voiceCheck.adapterCreator,
    bvid,
    requestedById: interaction.user.id,
    requestedByName: member.displayName,
  });

  if (!res.ok) {
    await interaction.followUp({
      embeds: [createErrorEmbed('❌ 点歌失败', res.errorMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const notice = res.startedImmediately
    ? `✨ <@${interaction.user.id}> 选择了 **${res.track.title}**，马上开播~`
    : `➕ <@${interaction.user.id}> 已将 **[${res.track.title}](${res.track.pageUrl})** 加入队列第 **#${res.queuePosition}** 位`;

  await interaction.editReply(buildMusicNowPlayingCard(res.snapshot, notice));
}
