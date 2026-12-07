import { PermissionFlagsBits, type Client, type Message } from 'discord.js';
import type { DiscordGatewayAdapterCreator } from '@discordjs/voice';
import type { AppContext } from '../core/context.js';
import { stripBotMention } from '../services/aiService.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import type {
  VoiceChannelLike,
  VoiceGuildLike,
  VoiceTextChannelLike,
} from '../services/voice/voiceChatService.js';

export type ChatVoiceIntent =
  | { readonly action: 'join' }
  | { readonly action: 'leave' };

const VOICE_JOIN_RE =
  /^(?:请|麻烦|快|帮我|过来|跟我|一起|来)?(?:来语音|进语音|加入语音|进语音频道|来语音频道|加入语音频道|来语音聊天|进语音聊天|进房聊天|上麦|陪我语音)[吧呀啊呢嘛啦哦哈~！!。.?？]*$/;

const VOICE_LEAVE_RE =
  /^(?:请|麻烦|快|帮我)?(?:退语音|退出语音|离开语音|退出语音频道|离开语音频道|下麦)[吧呀啊呢嘛啦哦哈~！!。.?？]*$/;

export function parseChatVoiceIntent(rawText: string): ChatVoiceIntent | null {
  const text = rawText.trim().replace(/\s+/g, '');
  if (!text || text.length > 48) {
    return null;
  }
  if (VOICE_JOIN_RE.test(text)) {
    return { action: 'join' };
  }
  if (VOICE_LEAVE_RE.test(text)) {
    return { action: 'leave' };
  }
  return null;
}

export function hasChatVoiceIntent(client: Client, message: Message): boolean {
  const botId = client.user?.id;
  if (!botId || !message.mentions.users.has(botId)) {
    return false;
  }
  return parseChatVoiceIntent(stripBotMention(message.content, botId)) !== null;
}

export async function handleChatVoiceMessage(
  client: Client,
  message: Message,
  ctx: AppContext,
): Promise<boolean> {
  if (!message.guild || !message.member) return false;
  const botId = client.user?.id;
  if (!botId) return false;

  const voiceChat = ctx.services.voiceChat;
  if (!voiceChat || !voiceChat.isEnabled()) {
    return false;
  }

  if (!message.mentions.users.has(botId)) {
    return false;
  }

  const stripped = stripBotMention(message.content, botId);
  const intent = parseChatVoiceIntent(stripped);
  if (!intent) {
    return false;
  }

  // If voiceChat is NOT active and music IS active, let chatMusicHandler handle music-only leave phrases.
  if (
    intent.action === 'leave' &&
    !voiceChat.hasActiveSession(message.guild.id) &&
    ctx.services.music?.getSnapshot(message.guild.id)
  ) {
    return false;
  }

  const replyOpts = {
    allowedMentions: { parse: [] as [], repliedUser: true },
    failIfNotExists: false,
  };

  const cfg = ctx.repos.guildConfig.getOrCreate(message.guild.id);
  const isAdmin = isMemberBotAdmin(message.member, cfg, message.author.id);
  if (!isAdmin) {
    await message.reply({
      content: '🔒 仅服务器管理员或 Bot 管理员可以让我加入或退出实时语音聊天哦~',
      ...replyOpts,
    });
    return true;
  }

  if (intent.action === 'leave') {
    const left = voiceChat.leaveChannel(message.guild.id, { alsoStopMusic: true });
    await message.reply({
      content: left
        ? '👋 好呀，我已经退出语音频道啦，想聊随时再叫我~'
        : '🎙️ 我现在还没在语音频道里哦~',
      ...replyOpts,
    });
    return true;
  }

  if (!voiceChat.isConfigured()) {
    await message.reply({
      content: `⚠️ ${voiceChat.getUnconfiguredReason() ?? '实时语音聊天功能暂未配置完成。'}`,
      ...replyOpts,
    });
    return true;
  }

  const voiceChannel = message.member.voice.channel;
  if (!voiceChannel) {
    await message.reply({
      content: '🎙️ 你还没进入语音频道呢，先进一个语音频道再叫我过来吧~',
      ...replyOpts,
    });
    return true;
  }

  const me = message.guild.members.me;
  if (me) {
    const perms = voiceChannel.permissionsFor(me);
    if (perms) {
      const missing: string[] = [];
      if (!perms.has(PermissionFlagsBits.ViewChannel)) missing.push('查看频道');
      if (!perms.has(PermissionFlagsBits.Connect)) missing.push('连接语音频道');
      if (!perms.has(PermissionFlagsBits.Speak)) missing.push('在语音频道说话');
      if (missing.length > 0) {
        await message.reply({
          content: `🎙️ 我在 <#${voiceChannel.id}> 缺少权限：**${missing.join('、')}**，请开启后再试。`,
          ...replyOpts,
        });
        return true;
      }
    }
  }

  const res = await voiceChat.joinChannel({
    guildId: message.guild.id,
    guild: message.guild as unknown as VoiceGuildLike,
    voiceChannel: voiceChannel as unknown as VoiceChannelLike,
    fallbackTextChannel: message.channel as unknown as VoiceTextChannelLike,
    botUserId: botId,
    adapterCreator: message.guild.voiceAdapterCreator as unknown as DiscordGatewayAdapterCreator,
  });

  if (!res.ok) {
    await message.reply({
      content: `⚠️ ${res.errorMessage}`,
      ...replyOpts,
    });
    return true;
  }

  const modeTip =
    res.snapshot.triggerMode === 'solo_hands_free'
      ? '1v1 免唤醒模式，直接开口就能聊~'
      : '多人模式，叫我名字即可唤醒对话~';
  const warnSuffix = res.warning ? `\n${res.warning}` : '';

  await message.reply({
    content: `🎙️ 好呀，我已经进 <#${res.snapshot.voiceChannelId}> 啦（${modeTip}）${warnSuffix}`,
    ...replyOpts,
  });
  return true;
}
