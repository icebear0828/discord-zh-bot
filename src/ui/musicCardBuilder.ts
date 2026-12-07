import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type {
  BiliSearchCandidate,
  LoopMode,
  MusicGuildSnapshot,
  MusicTrack,
} from '../services/music/types.js';
import { truncateText } from './menuShared.js';
import { COLORS } from './embeds.js';

export function formatTrackDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return '未知';
  const sec = Math.floor(totalSec);
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export function formatLoopModeLabel(mode: LoopMode): string {
  if (mode === 'track') return '单曲循环';
  if (mode === 'queue') return '列表循环';
  return '顺序播放';
}

function formatTrackTitleLine(track: MusicTrack): string {
  const partSuffix = track.pageTitle ? ` · P${track.page} ${track.pageTitle}` : '';
  return truncateText(`${track.title}${partSuffix}`, 100);
}

function formatCompactCount(count: number): string {
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(1)}万`;
  return String(Math.max(0, Math.floor(count)));
}

export function buildMusicNowPlayingCard(
  snapshot: MusicGuildSnapshot,
  notice?: string,
): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const track = snapshot.current;
  const statusBadge =
    snapshot.status === 'paused'
      ? '⏸️ 已暂停'
      : snapshot.status === 'buffering'
        ? '⏳ 缓冲加载中'
        : snapshot.status === 'playing'
          ? '🎶 正在播放'
          : '💤 播放完毕';

  const embed = new EmbedBuilder()
    .setColor(snapshot.status === 'paused' ? COLORS.WARNING : COLORS.FUN)
    .setTitle(`🎵 白虎姬点歌台 · ${statusBadge}`)
    .setTimestamp();

  const lines: string[] = [];
  if (notice) {
    lines.push(notice, '');
  }

  if (track) {
    lines.push(`**[${formatTrackTitleLine(track)}](${track.pageUrl})**`);
    const metaParts = [
      `UP主：**${truncateText(track.artist, 40)}**`,
      `时长：**${formatTrackDuration(track.durationSec)}**`,
      `音质：**${track.qualityLabel ? `${track.qualityLabel} → ` : ''}Opus ${snapshot.opusBitrateKbps}K**`,
    ];
    lines.push(metaParts.join(' ｜ '));
    lines.push(
      `频道：<#${snapshot.voiceChannelId}> ｜ 点歌：<@${track.requestedById}> ｜ 模式：**${formatLoopModeLabel(snapshot.loopMode)}**`,
    );

    if (track.coverUrl) {
      embed.setThumbnail(track.coverUrl);
    }
  } else {
    lines.push(`频道：<#${snapshot.voiceChannelId}>`, '当前队列已放完，输入 `/点歌 播放` 或 `@白虎姬 放首XXX` 继续点歌~');
  }

  if (snapshot.queue.length > 0) {
    const preview = snapshot.queue
      .slice(0, 3)
      .map(
        (item, idx) =>
          `\`${idx + 1}.\` ${truncateText(item.title, 44)} \`[${formatTrackDuration(item.durationSec)}]\``,
      );
    if (snapshot.queue.length > 3) {
      preview.push(`… 还有 **${snapshot.queue.length - 3}** 首待播`);
    }
    embed.addFields({
      name: `📜 接下来播放（共 ${snapshot.queue.length} 首）`,
      value: preview.join('\n'),
    });
  }

  embed.setDescription(lines.join('\n'));
  embed.setFooter({ text: '音源：Bilibili ｜ 无人听歌将自动退房' });

  const isPaused = snapshot.status === 'paused';
  const hasCurrent = track !== null;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('music:toggle_pause')
      .setLabel(isPaused ? '▶️ 继续' : '⏸️ 暂停')
      .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Primary)
      .setDisabled(!hasCurrent),
    new ButtonBuilder()
      .setCustomId('music:skip')
      .setLabel('⏭️ 切歌')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!hasCurrent),
    new ButtonBuilder()
      .setCustomId('music:loop')
      .setLabel(`🔁 ${formatLoopModeLabel(snapshot.loopMode)}`)
      .setStyle(snapshot.loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('music:queue')
      .setLabel(`📜 队列 (${snapshot.queue.length})`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('music:stop')
      .setLabel('⏹️ 停止')
      .setStyle(ButtonStyle.Danger),
  );

  return {
    embeds: [embed],
    components: [row],
  };
}

export function buildMusicSearchSelectCard(
  query: string,
  candidates: readonly BiliSearchCandidate[],
  requesterId: string,
): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder>[];
} {
  const lines = candidates.map(
    (item, idx) =>
      `**${idx + 1}.** [${truncateText(item.title, 56)}](https://www.bilibili.com/video/${item.bvid})\n` +
      `  └ UP主：${truncateText(item.artist, 28)} ｜ 时长：\`${formatTrackDuration(item.durationSec)}\` ｜ 播放：${formatCompactCount(item.playCount)}`,
  );

  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle(`🔎 B站搜歌：「${truncateText(query, 40)}」`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: '请从下方下拉菜单选择要播放的曲目' })
    .setTimestamp();

  const select = new StringSelectMenuBuilder()
    .setCustomId(`music:pick:${requesterId}`)
    .setPlaceholder('选择一首歌加入播放...')
    .addOptions(
      candidates.slice(0, 5).map((item, idx) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(truncateText(`${idx + 1}. ${item.title}`, 95))
          .setValue(item.bvid)
          .setDescription(
            truncateText(`${item.artist} · ${formatTrackDuration(item.durationSec)}`, 95),
          ),
      ),
    );

  return {
    embeds: [embed],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)],
  };
}

export function buildMusicQueueEmbed(snapshot: MusicGuildSnapshot): EmbedBuilder {
  const lines: string[] = [];
  if (snapshot.current) {
    const icon = snapshot.status === 'paused' ? '⏸️' : '🎶';
    lines.push(
      `**正在播放**：${icon} [${truncateText(snapshot.current.title, 60)}](${snapshot.current.pageUrl}) \`[${formatTrackDuration(snapshot.current.durationSec)}]\` — <@${snapshot.current.requestedById}>`,
    );
  } else {
    lines.push('**正在播放**：暂无');
  }

  lines.push(
    `**语音频道**：<#${snapshot.voiceChannelId}> ｜ **循环模式**：${formatLoopModeLabel(snapshot.loopMode)}`,
    '',
  );

  if (snapshot.queue.length === 0) {
    lines.push('队列为空，使用 `/点歌 播放` 或 `@白虎姬 放首XXX` 添加歌曲吧~');
  } else {
    const shown = snapshot.queue.slice(0, 15);
    for (let i = 0; i < shown.length; i++) {
      const item = shown[i]!;
      lines.push(
        `\`${i + 1}.\` [${truncateText(item.title, 48)}](${item.pageUrl}) \`[${formatTrackDuration(item.durationSec)}]\` — <@${item.requestedById}>`,
      );
    }
    if (snapshot.queue.length > shown.length) {
      lines.push(`… 还有 **${snapshot.queue.length - shown.length}** 首`);
    }
    const totalSec = snapshot.queue.reduce((sum, item) => sum + Math.max(0, item.durationSec), 0);
    lines.push('', `队列共 **${snapshot.queue.length}** 首，预计待播时长 **${formatTrackDuration(totalSec)}**`);
  }

  return new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle('📜 当前播放队列')
    .setDescription(lines.join('\n'))
    .setTimestamp();
}
