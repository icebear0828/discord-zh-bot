import { Events, type Client, type VoiceState } from 'discord.js';
import type { AppContext } from '../core/context.js';

export function handleVoiceStateUpdate(
  oldState: VoiceState,
  newState: VoiceState,
  ctx: AppContext,
): void {
  const musicSvc = ctx.services.music;
  if (!musicSvc) return;

  const guild = newState.guild ?? oldState.guild;
  if (!guild) return;

  const snapshot = musicSvc.getSnapshot(guild.id);
  if (!snapshot) return;

  const botVoiceChannel = guild.members.me?.voice.channel ?? null;
  if (!botVoiceChannel) {
    musicSvc.handleVoiceStateUpdate(guild.id, null, 0);
    return;
  }

  let nonBotCount = 0;
  for (const member of botVoiceChannel.members.values()) {
    if (!member.user.bot) {
      nonBotCount++;
    }
  }
  musicSvc.handleVoiceStateUpdate(guild.id, botVoiceChannel.id, nonBotCount);
}

export function registerVoiceStateUpdateEvent(client: Client, ctx: AppContext): void {
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    try {
      handleVoiceStateUpdate(oldState, newState, ctx);
    } catch (err) {
      console.error('[music:voice_state_update]', err);
    }
  });
}
