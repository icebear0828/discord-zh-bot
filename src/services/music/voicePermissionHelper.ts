import {
  PermissionFlagsBits,
  type GuildMember,
  type VoiceBasedChannel,
} from 'discord.js';
import type { DiscordGatewayAdapterCreator } from '@discordjs/voice';

export type VoiceChannelCheckResult =
  | {
      ok: true;
      voiceChannel: VoiceBasedChannel;
      adapterCreator: DiscordGatewayAdapterCreator;
    }
  | {
      ok: false;
      errorMessage: string;
    };

export function checkMemberVoiceReady(member: GuildMember): VoiceChannelCheckResult {
  const voiceChannel = member.voice.channel;
  if (!voiceChannel) {
    return {
      ok: false,
      errorMessage: '你还没进入语音频道呢，先进一个语音频道再点歌吧~',
    };
  }

  const me = member.guild.members.me;
  if (me) {
    const perms = voiceChannel.permissionsFor(me);
    if (perms) {
      const missing: string[] = [];
      if (!perms.has(PermissionFlagsBits.ViewChannel)) missing.push('查看频道');
      if (!perms.has(PermissionFlagsBits.Connect)) missing.push('连接语音频道');
      if (!perms.has(PermissionFlagsBits.Speak)) missing.push('在语音频道说话');
      if (missing.length > 0) {
        return {
          ok: false,
          errorMessage: `我在 <#${voiceChannel.id}> 缺少权限：**${missing.join('、')}**，请让管理员开启后再试。`,
        };
      }
    }
  }

  return {
    ok: true,
    voiceChannel,
    adapterCreator: member.guild.voiceAdapterCreator as unknown as DiscordGatewayAdapterCreator,
  };
}
