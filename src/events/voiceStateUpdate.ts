import { Events, type Client, type VoiceState } from 'discord.js';
import type { AppContext } from '../core/context.js';
import type { VoiceChannelLike } from '../services/voice/voiceChatService.js';

export function handleVoiceStateUpdate(
  oldState: VoiceState,
  newState: VoiceState,
  ctx: AppContext,
): void {
  const guild = newState.guild ?? oldState.guild;
  if (!guild) return;

  const musicSvc = ctx.services.music;
  const voiceChatSvc = ctx.services.voiceChat;
  if (!musicSvc && !voiceChatSvc) return;

  const hasMusic = Boolean(musicSvc?.getSnapshot(guild.id));
  const hasVoiceChat = Boolean(voiceChatSvc?.hasActiveSession(guild.id));
  if (!hasMusic && !hasVoiceChat) return;

  const botVoiceChannel = guild.members.me?.voice.channel ?? null;
  if (!botVoiceChannel) {
    if (hasMusic) {
      musicSvc?.handleVoiceStateUpdate(guild.id, null, 0);
    }
    if (hasVoiceChat) {
      voiceChatSvc?.handleVoiceStateUpdate(guild.id, null, 0, null);
    }
    return;
  }

  let nonBotCount = 0;
  for (const member of botVoiceChannel.members.values()) {
    if (!member.user.bot) {
      nonBotCount++;
    }
  }

  if (hasMusic) {
    musicSvc?.handleVoiceStateUpdate(guild.id, botVoiceChannel.id, nonBotCount);
  }
  if (hasVoiceChat) {
    voiceChatSvc?.handleVoiceStateUpdate(
      guild.id,
      botVoiceChannel.id,
      nonBotCount,
      botVoiceChannel as unknown as VoiceChannelLike,
    );
  }
}

export function registerVoiceStateUpdateEvent(client: Client, ctx: AppContext): void {
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    try {
      handleVoiceStateUpdate(oldState, newState, ctx);
    } catch (err) {
      console.error('[voice:voice_state_update]', err);
    }
  });
}
