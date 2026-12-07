import type { Client, Message } from 'discord.js';
import type { AppContext } from '../core/context.js';
import { stripBotMention } from '../services/aiService.js';
import { parseChatMusicIntent } from '../services/music/musicIntentParser.js';
import { checkMemberVoiceReady } from '../services/music/voicePermissionHelper.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import { buildMusicNowPlayingCard, buildMusicQueueEmbed } from '../ui/musicCardBuilder.js';

export async function handleChatMusicMessage(
  client: Client,
  message: Message,
  ctx: AppContext,
): Promise<boolean> {
  if (!message.guild || !message.member) return false;
  const botId = client.user?.id;
  if (!botId) return false;
  const musicSvc = ctx.services.music;
  if (!musicSvc) return false;

  if (!message.mentions.users.has(botId)) {
    return false;
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(message.guild.id);
  if (!cfg.modules.music) {
    return false;
  }

  const stripped = stripBotMention(message.content, botId);
  const intent = parseChatMusicIntent(stripped);
  if (!intent) {
    return false;
  }

  const replyOpts = {
    allowedMentions: { parse: [] as [], repliedUser: true },
    failIfNotExists: false,
  };

  if (intent.action === 'play') {
    const voiceCheck = checkMemberVoiceReady(message.member);
    if (!voiceCheck.ok) {
      await message.reply({
        content: `🎙️ ${voiceCheck.errorMessage}`,
        ...replyOpts,
      });
      return true;
    }

    if (message.channel.isSendable()) {
      await message.channel.sendTyping().catch(() => undefined);
    }

    const res = await musicSvc.enqueueByQuery({
      guildId: message.guild.id,
      voiceChannelId: voiceCheck.voiceChannel.id,
      voiceChannelBitrate: voiceCheck.voiceChannel.bitrate,
      textChannelId: message.channelId,
      adapterCreator: voiceCheck.adapterCreator,
      query: intent.query,
      requestedById: message.author.id,
      requestedByName: message.member.displayName,
    });

    if (!res.ok) {
      await message.reply({
        content: `⚠️ ${res.errorMessage}`,
        ...replyOpts,
      });
      return true;
    }

    const intro = res.startedImmediately
      ? `🎵 好呀，这就进 <#${res.snapshot.voiceChannelId}> 放 **${res.track.title}**~`
      : `🎵 收到啦，已把 **${res.track.title}** 排进第 **#${res.queuePosition}** 首咯~`;

    await message.reply({
      content: intro,
      ...buildMusicNowPlayingCard(res.snapshot),
      ...replyOpts,
    });
    return true;
  }

  const snapshot = musicSvc.getSnapshot(message.guild.id);
  if (intent.action === 'queue') {
    if (!snapshot) {
      await message.reply({
        content: '🎵 现在还没在语音频道放歌呢，直接 `@我 放首晴天` 就能开播哦~',
        ...replyOpts,
      });
      return true;
    }
    await message.reply({
      embeds: [buildMusicQueueEmbed(snapshot)],
      ...replyOpts,
    });
    return true;
  }

  if (!snapshot) {
    await message.reply({
      content: '🎵 我现在还没在语音频道放歌呢~',
      ...replyOpts,
    });
    return true;
  }

  const isAdmin = isMemberBotAdmin(message.member, cfg, message.author.id);
  const inSameVoice = message.member.voice.channelId === snapshot.voiceChannelId;
  if (!isAdmin && !inSameVoice) {
    await message.reply({
      content: `🎙️ 先进入 <#${snapshot.voiceChannelId}> 才能让我切歌、暂停或停歌哦~`,
      ...replyOpts,
    });
    return true;
  }

  if (intent.action === 'skip') {
    const res = musicSvc.skip(message.guild.id);
    await message.reply({
      content: res.ok
        ? `⏭️ 好嘞，已跳过 **${res.skippedTrack?.title ?? '当前歌曲'}**~`
        : `⚠️ ${res.errorMessage}`,
      ...replyOpts,
    });
    return true;
  }

  if (intent.action === 'pause' || intent.action === 'resume') {
    const res = musicSvc.togglePause(message.guild.id, intent.action === 'pause');
    if (!res.ok || !res.snapshot) {
      await message.reply({
        content: `⚠️ ${res.ok ? '当前没有正在播放的歌曲。' : res.errorMessage}`,
        ...replyOpts,
      });
      return true;
    }
    await message.reply({
      content: res.paused ? '⏸️ 已先帮你暂停放歌咯~' : '▶️ 继续播放啦~',
      ...buildMusicNowPlayingCard(res.snapshot),
      ...replyOpts,
    });
    return true;
  }

  if (intent.action === 'stop') {
    const res = musicSvc.stop(message.guild.id);
    await message.reply({
      content: res.ok
        ? '⏹️ 好呀，已经停掉音乐并退出语音频道啦，想听再叫我~'
        : `⚠️ ${res.errorMessage}`,
      ...replyOpts,
    });
    return true;
  }

  return false;
}
