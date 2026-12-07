import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { AppContext, CommandDefinition } from '../../core/context.js';
import { checkMemberVoiceReady } from '../../services/music/voicePermissionHelper.js';
import type { LoopMode } from '../../services/music/types.js';
import { createErrorEmbed, createInfoEmbed, createSuccessEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import {
  buildMusicNowPlayingCard,
  buildMusicQueueEmbed,
  buildMusicSearchSelectCard,
  formatLoopModeLabel,
} from '../../ui/musicCardBuilder.js';
import {
  checkMemberIsBotAdmin,
  requireGuildMember,
  requireModuleEnabled,
} from '../guards.js';

function buildMusicCommandData() {
  return applyZh(
    new SlashCommandBuilder()
      .setName('music')
      .setDescription('B站语音点歌与播放器控制')
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('play')
            .setDescription('搜索歌名或粘贴 B站链接 / BV号 直接播放或加入队列')
            .addStringOption((opt) =>
              applyZh(
                opt
                  .setName('query')
                  .setDescription('歌名、歌手关键词、BV号或 B站视频/b23.tv 链接')
                  .setMinLength(1)
                  .setMaxLength(200)
                  .setRequired(true),
                '歌曲',
                '歌名、关键词、BV号或 B站视频链接',
              ),
            ),
          '播放',
          '搜索歌名或粘贴 B站链接 / BV号 直接播放',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('search')
            .setDescription('在 B站搜索前 5 首候选歌曲并手动选择播放')
            .addStringOption((opt) =>
              applyZh(
                opt
                  .setName('query')
                  .setDescription('搜索关键词（歌名、歌手、版本等）')
                  .setMinLength(1)
                  .setMaxLength(120)
                  .setRequired(true),
                '关键词',
                '搜歌关键词（歌名、歌手、Live/翻唱等）',
              ),
            ),
          '搜索',
          '在 B站搜索候选歌曲并手动挑一首播放',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('now').setDescription('查看当前正在播放的歌曲与控制面板'),
          '当前',
          '查看当前播放歌曲与控制面板',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('queue').setDescription('查看当前播放队列'),
          '队列',
          '查看待播歌单队列',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('skip').setDescription('跳过当前歌曲，播放下一首'),
          '切歌',
          '跳过当前歌曲并播放下一首',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('pause').setDescription('暂停或继续当前播放'),
          '暂停',
          '暂停或恢复当前播放',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub
            .setName('loop')
            .setDescription('切换循环模式（顺序 / 单曲 / 列表）')
            .addStringOption((opt) =>
              applyZh(
                opt
                  .setName('mode')
                  .setDescription('指定循环模式（留空则依次切换）')
                  .setRequired(false)
                  .addChoices(
                    { name: '顺序播放（关闭循环）', value: 'off' },
                    { name: '单曲循环', value: 'track' },
                    { name: '列表循环', value: 'queue' },
                  ),
                '模式',
                '循环模式（留空自动切换下一档）',
              ),
            ),
          '循环',
          '设置或切换循环播放模式',
        ),
      )
      .addSubcommand((sub) =>
        applyZh(
          sub.setName('stop').setDescription('停止播放、清空队列并退出语音频道'),
          '停止',
          '停止播放并退出语音频道',
        ),
      ),
    '点歌',
    'B站语音点歌与播放器控制',
    '點歌',
    'B站語音點歌與播放器控制',
  );
}

function checkSameVoiceOrAdmin(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  botVoiceChannelId: string,
): boolean {
  if (!interaction.inCachedGuild()) return false;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  if (checkMemberIsBotAdmin(interaction.member, cfg)) return true;
  return interaction.member.voice.channelId === botVoiceChannelId;
}

export const musicCommand: CommandDefinition = {
  name: 'music',
  data: buildMusicCommandData(),
  async execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
    const guildCtx = await requireGuildMember(interaction);
    if (!guildCtx) return;

    const moduleEnabled = await requireModuleEnabled(interaction, ctx, 'music', '语音点歌');
    if (!moduleEnabled) return;

    const musicSvc = ctx.services.music;
    if (!musicSvc) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 点歌服务未就绪', '语音点歌服务尚未初始化，请联系管理员。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const sub = interaction.options.getSubcommand();

    if (sub === 'play') {
      const voiceCheck = checkMemberVoiceReady(guildCtx.member);
      if (!voiceCheck.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('🎙️ 无法加入语音', voiceCheck.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const query = interaction.options.getString('query', true).trim();
      await interaction.deferReply();

      const res = await musicSvc.enqueueByQuery({
        guildId: guildCtx.guildId,
        voiceChannelId: voiceCheck.voiceChannel.id,
        voiceChannelBitrate: voiceCheck.voiceChannel.bitrate,
        textChannelId: interaction.channelId,
        adapterCreator: voiceCheck.adapterCreator,
        query,
        requestedById: interaction.user.id,
        requestedByName: guildCtx.member.displayName,
      });

      if (!res.ok) {
        await interaction.editReply({
          embeds: [createErrorEmbed('❌ 点歌失败', res.errorMessage)],
        });
        return;
      }

      const notice = res.startedImmediately
        ? `✨ <@${interaction.user.id}> 点播了 **${res.track.title}**，马上开播~`
        : `➕ <@${interaction.user.id}> 已将 **[${res.track.title}](${res.track.pageUrl})** 加入队列第 **#${res.queuePosition}** 位`;

      await interaction.editReply(buildMusicNowPlayingCard(res.snapshot, notice));
      return;
    }

    if (sub === 'search') {
      const voiceCheck = checkMemberVoiceReady(guildCtx.member);
      if (!voiceCheck.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('🎙️ 无法点歌', voiceCheck.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const query = interaction.options.getString('query', true).trim();
      await interaction.deferReply();

      try {
        const candidates = await musicSvc.search(query, 5);
        if (candidates.length === 0) {
          await interaction.editReply({
            embeds: [createErrorEmbed('🔎 没搜到歌曲', `B站没有找到「${query}」相关视频，换个关键词试试吧~`)],
          });
          return;
        }
        await interaction.editReply(buildMusicSearchSelectCard(query, candidates, interaction.user.id));
      } catch (err) {
        await interaction.editReply({
          embeds: [
            createErrorEmbed(
              '❌ 搜歌失败',
              err instanceof Error ? err.message : '请求 B站搜索接口失败，请稍后再试。',
            ),
          ],
        });
      }
      return;
    }

    if (sub === 'now') {
      const snapshot = musicSvc.getSnapshot(guildCtx.guildId);
      if (!snapshot) {
        await interaction.reply({
          embeds: [createInfoEmbed('🎵 点歌台空闲中', '当前没有在语音频道放歌，输入 `/点歌 播放` 或 `@白虎姬 放首XXX` 来一首吧~')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply(buildMusicNowPlayingCard(snapshot));
      return;
    }

    if (sub === 'queue') {
      const snapshot = musicSvc.getSnapshot(guildCtx.guildId);
      if (!snapshot) {
        await interaction.reply({
          embeds: [createInfoEmbed('📜 播放队列为空', '当前没有在语音频道放歌哦。')],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({ embeds: [buildMusicQueueEmbed(snapshot)] });
      return;
    }

    const existing = musicSvc.getSnapshot(guildCtx.guildId);
    if (!existing) {
      await interaction.reply({
        embeds: [createErrorEmbed('🎵 未在放歌', '白虎姬当前没有在语音频道放歌哦。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!checkSameVoiceOrAdmin(interaction, ctx, guildCtx.guildId, existing.voiceChannelId)) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '🎙️ 请先进入同个语音频道',
            `需要进入 <#${existing.voiceChannelId}> 才能操作切歌、暂停或停止哦。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'skip') {
      const res = musicSvc.skip(guildCtx.guildId);
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 切歌失败', res.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [
          createSuccessEmbed(
            '⏭️ 已切歌',
            `已跳过 **${res.skippedTrack?.title ?? '当前歌曲'}**。`,
          ),
        ],
      });
      return;
    }

    if (sub === 'pause') {
      const res = musicSvc.togglePause(guildCtx.guildId);
      if (!res.ok || !res.snapshot) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 操作失败', res.ok ? '当前未播放歌曲。' : res.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply(
        buildMusicNowPlayingCard(
          res.snapshot,
          res.paused ? `⏸️ <@${interaction.user.id}> 暂停了播放` : `▶️ <@${interaction.user.id}> 恢复了播放`,
        ),
      );
      return;
    }

    if (sub === 'loop') {
      const rawMode = interaction.options.getString('mode', false) as LoopMode | null;
      const res = rawMode
        ? musicSvc.setLoopMode(guildCtx.guildId, rawMode)
        : musicSvc.cycleLoopMode(guildCtx.guildId);
      if (!res.ok || !res.snapshot || !res.loopMode) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 切换循环失败', res.ok ? '当前未连接语音。' : res.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply(
        buildMusicNowPlayingCard(
          res.snapshot,
          `🔁 已切换为 **${formatLoopModeLabel(res.loopMode)}**`,
        ),
      );
      return;
    }

    if (sub === 'stop') {
      const res = musicSvc.stop(guildCtx.guildId);
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 停止失败', res.errorMessage)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [createSuccessEmbed('⏹️ 已停止播放', '已清空队列并退出语音频道，想听歌随时再叫我~')],
      });
    }
  },
};
