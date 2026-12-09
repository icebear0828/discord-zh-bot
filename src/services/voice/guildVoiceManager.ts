import type { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type PlayerSubscription,
  type VoiceConnection,
  type VoiceReceiver,
} from '@discordjs/voice';
import {
  VoiceChannelConflictError,
  isVoiceChannelConflictError,
  type VoiceBridge,
  type VoiceConnectParams,
  type VoiceSessionCallbacks,
  type VoiceSessionHandle,
} from '../music/musicService.js';
import {
  MUSIC_PLAYER_MAX_MISSED_FRAMES,
  spawnFfmpegOggOpusStream,
  type SpawnedAudioStream,
} from '../music/musicStream.js';

export { VoiceChannelConflictError, isVoiceChannelConflictError };

const DEFAULT_VOICE_CONNECT_TIMEOUT_MS = 15_000;
const RECONNECT_GRACE_MS = 5_000;

export interface VoiceChatLeaseCallbacks {
  onDisconnected(): void;
  onTtsIdle(): void;
  onTtsError(err: Error): void;
}

export interface VoiceChatLeaseHandle {
  readonly guildId: string;
  readonly voiceChannelId: string;
  readonly receiver: VoiceReceiver;
  playTtsOggOpusStream(opusStream: Readable, onCleanup?: () => void): void;
  stopTts(): void;
  isTtsPlaying(): boolean;
  release(): void;
}

export interface GuildVoiceManagerDeps {
  joinVoiceChannel: typeof joinVoiceChannel;
  entersState: typeof entersState;
  createAudioPlayer: typeof createAudioPlayer;
  createAudioResource: typeof createAudioResource;
  spawnMusicStream: typeof spawnFfmpegOggOpusStream;
}

export interface GuildVoiceManagerOptions {
  ffmpegPath?: string;
  connectTimeoutMs?: number;
  deps?: Partial<GuildVoiceManagerDeps>;
}

interface GuildVoiceEntry {
  readonly guildId: string;
  readonly voiceChannelId: string;
  readonly connection: VoiceConnection;
  readonly musicPlayer: AudioPlayer;
  readonly ttsPlayer: AudioPlayer;
  currentSubscription: PlayerSubscription | null;
  subscribedTarget: 'music' | 'tts' | null;
  destroyed: boolean;
  disconnectNotified: boolean;

  // Music lease state
  musicLeaseActive: boolean;
  musicLeaseToken: number;
  musicCallbacks: VoiceSessionCallbacks | null;
  activeMusicStream: SpawnedAudioStream | null;
  musicPausedByUser: boolean;
  musicDuckedByTts: boolean;

  // Voice chat lease state
  voiceChatLeaseActive: boolean;
  voiceChatLeaseToken: number;
  voiceChatCallbacks: VoiceChatLeaseCallbacks | null;
  ttsActive: boolean;
  ttsStreamCleanup: (() => void) | null;
}

interface PendingConnection {
  readonly voiceChannelId: string;
  readonly promise: Promise<GuildVoiceEntry>;
}

export class GuildVoiceManager {
  private readonly ffmpegPath: string;
  private readonly connectTimeoutMs: number;
  private readonly deps: GuildVoiceManagerDeps;
  private readonly entries = new Map<string, GuildVoiceEntry>();
  private readonly pendingConnections = new Map<string, PendingConnection>();

  constructor(options: GuildVoiceManagerOptions = {}) {
    this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_VOICE_CONNECT_TIMEOUT_MS;
    this.deps = {
      joinVoiceChannel: options.deps?.joinVoiceChannel ?? joinVoiceChannel,
      entersState: options.deps?.entersState ?? entersState,
      createAudioPlayer: options.deps?.createAudioPlayer ?? createAudioPlayer,
      createAudioResource: options.deps?.createAudioResource ?? createAudioResource,
      spawnMusicStream: options.deps?.spawnMusicStream ?? spawnFfmpegOggOpusStream,
    };
  }

  /** Drop-in VoiceBridge adapter for MusicService (zero breaking changes to MusicService). */
  createMusicVoiceBridge(): VoiceBridge {
    return {
      connect: async (
        params: VoiceConnectParams,
        callbacks: VoiceSessionCallbacks,
      ): Promise<VoiceSessionHandle> => {
        const entry = await this.ensureEntry(params);

        if (entry.musicLeaseActive) {
          this.cleanupMusicStream(entry);
          entry.musicPausedByUser = false;
          entry.musicDuckedByTts = false;
          entry.musicPlayer.stop(true);
        }

        const token = ++entry.musicLeaseToken;
        entry.musicLeaseActive = true;
        entry.musicCallbacks = callbacks;
        entry.musicPausedByUser = false;
        entry.musicDuckedByTts = false;

        if (!entry.ttsActive) {
          this.subscribePlayer(entry, 'music');
        }

        return {
          playStream: (
            url: string,
            headers: Readonly<Record<string, string>>,
            bitrateKbps?: number,
          ) => {
            if (entry.destroyed || !entry.musicLeaseActive || entry.musicLeaseToken !== token) {
              return;
            }
            this.cleanupMusicStream(entry);
            entry.musicPausedByUser = false;
            const spawned = this.deps.spawnMusicStream(url, headers, this.ffmpegPath, bitrateKbps);
            entry.activeMusicStream = spawned;
            const resource = this.deps.createAudioResource(spawned.stream, {
              inputType: StreamType.OggOpus,
            });
            if (entry.ttsActive) {
              // Music buffers & auto-pauses (NoSubscriberBehavior.Pause) until TTS completes.
              entry.musicDuckedByTts = true;
              entry.musicPlayer.play(resource);
            } else {
              entry.musicDuckedByTts = false;
              this.subscribePlayer(entry, 'music');
              entry.musicPlayer.play(resource);
            }
          },
          pause: () => {
            if (entry.destroyed || !entry.musicLeaseActive || entry.musicLeaseToken !== token) {
              return false;
            }
            entry.musicPausedByUser = true;
            entry.musicDuckedByTts = false;
            return entry.musicPlayer.pause(true);
          },
          unpause: () => {
            if (entry.destroyed || !entry.musicLeaseActive || entry.musicLeaseToken !== token) {
              return false;
            }
            entry.musicPausedByUser = false;
            if (entry.ttsActive) {
              // Keep TTS subscribed; resume music automatically once TTS finishes.
              entry.musicDuckedByTts = true;
              return true;
            }
            this.subscribePlayer(entry, 'music');
            return entry.musicPlayer.unpause();
          },
          stop: () => {
            if (entry.destroyed || !entry.musicLeaseActive || entry.musicLeaseToken !== token) {
              return;
            }
            this.cleanupMusicStream(entry);
            entry.musicPausedByUser = false;
            entry.musicDuckedByTts = false;
            entry.musicPlayer.stop(true);
          },
          destroy: () => {
            if (!entry.musicLeaseActive || entry.musicLeaseToken !== token) {
              return;
            }
            entry.musicLeaseActive = false;
            entry.musicCallbacks = null;
            entry.musicPausedByUser = false;
            entry.musicDuckedByTts = false;
            this.cleanupMusicStream(entry);
            entry.musicPlayer.stop(true);
            if (!entry.voiceChatLeaseActive) {
              this.teardownEntry(entry, false);
            }
          },
        };
      },
    };
  }

  /**
   * Acquire or join VoiceConnection for VoiceChatService in the same channel.
   * Rejects with VoiceChannelConflictError if another lease holds a different channel.
   */
  async acquireVoiceChatLease(
    params: VoiceConnectParams,
    callbacks: VoiceChatLeaseCallbacks,
  ): Promise<VoiceChatLeaseHandle> {
    const entry = await this.ensureEntry(params);

    if (entry.voiceChatLeaseActive) {
      const wasActive = entry.ttsActive;
      entry.ttsActive = false;
      this.cleanupTtsStream(entry);
      entry.ttsPlayer.stop(true);
      if (wasActive || entry.musicDuckedByTts) {
        this.restoreMusicAfterTts(entry);
      }
    }

    const token = ++entry.voiceChatLeaseToken;
    entry.voiceChatLeaseActive = true;
    entry.voiceChatCallbacks = callbacks;

    return {
      guildId: entry.guildId,
      voiceChannelId: entry.voiceChannelId,
      receiver: entry.connection.receiver,
      playTtsOggOpusStream: (opusStream: Readable, onCleanup?: () => void) => {
        if (
          entry.destroyed ||
          !entry.voiceChatLeaseActive ||
          entry.voiceChatLeaseToken !== token
        ) {
          this.invokeCleanupSafely(onCleanup);
          return;
        }

        // Replace an in-flight TTS stream without flickering music back on between streams.
        if (entry.ttsActive) {
          entry.ttsActive = false;
          this.cleanupTtsStream(entry);
          entry.ttsPlayer.stop(true);
        }

        const musicStatus = entry.musicPlayer.state.status;
        if (
          entry.musicLeaseActive &&
          !entry.musicPausedByUser &&
          (musicStatus === AudioPlayerStatus.Playing ||
            musicStatus === AudioPlayerStatus.Buffering ||
            musicStatus === AudioPlayerStatus.AutoPaused)
        ) {
          entry.musicDuckedByTts = true;
          entry.musicPlayer.pause(true);
        }

        entry.ttsActive = true;
        entry.ttsStreamCleanup = onCleanup ?? null;
        this.subscribePlayer(entry, 'tts');
        const resource = this.deps.createAudioResource(opusStream, {
          inputType: StreamType.OggOpus,
        });
        entry.ttsPlayer.play(resource);
      },
      stopTts: () => {
        if (
          entry.destroyed ||
          !entry.voiceChatLeaseActive ||
          entry.voiceChatLeaseToken !== token
        ) {
          return;
        }
        const wasActive = entry.ttsActive;
        entry.ttsActive = false;
        this.cleanupTtsStream(entry);
        entry.ttsPlayer.stop(true);
        if (wasActive || entry.musicDuckedByTts) {
          this.restoreMusicAfterTts(entry);
        }
      },
      isTtsPlaying: () => {
        return (
          !entry.destroyed &&
          entry.voiceChatLeaseActive &&
          entry.voiceChatLeaseToken === token &&
          entry.ttsActive
        );
      },
      release: () => {
        if (!entry.voiceChatLeaseActive || entry.voiceChatLeaseToken !== token) {
          return;
        }
        entry.voiceChatLeaseActive = false;
        entry.voiceChatCallbacks = null;
        const wasTtsActive = entry.ttsActive;
        entry.ttsActive = false;
        this.cleanupTtsStream(entry);
        entry.ttsPlayer.stop(true);

        if (!entry.musicLeaseActive) {
          this.teardownEntry(entry, false);
          return;
        }
        if (wasTtsActive || entry.musicDuckedByTts || entry.subscribedTarget === 'tts') {
          this.restoreMusicAfterTts(entry);
        }
      },
    };
  }

  getActiveChannelId(guildId: string): string | null {
    const entry = this.entries.get(guildId);
    if (!entry || entry.destroyed) {
      return null;
    }
    if (!entry.musicLeaseActive && !entry.voiceChatLeaseActive) {
      return null;
    }
    return entry.voiceChannelId;
  }

  hasActiveLease(guildId: string, kind?: 'music' | 'voiceChat'): boolean {
    const entry = this.entries.get(guildId);
    if (!entry || entry.destroyed) {
      return false;
    }
    if (kind === 'music') {
      return entry.musicLeaseActive;
    }
    if (kind === 'voiceChat') {
      return entry.voiceChatLeaseActive;
    }
    return entry.musicLeaseActive || entry.voiceChatLeaseActive;
  }

  dispose(): void {
    this.pendingConnections.clear();
    for (const entry of [...this.entries.values()]) {
      this.teardownEntry(entry, false);
    }
  }

  private async ensureEntry(params: VoiceConnectParams): Promise<GuildVoiceEntry> {
    const existing = this.entries.get(params.guildId);
    if (existing && !existing.destroyed) {
      if (existing.voiceChannelId !== params.voiceChannelId) {
        if (existing.musicLeaseActive || existing.voiceChatLeaseActive) {
          throw new VoiceChannelConflictError(existing.voiceChannelId, params.voiceChannelId);
        }
        this.teardownEntry(existing, false);
      } else {
        return existing;
      }
    }

    const pending = this.pendingConnections.get(params.guildId);
    if (pending) {
      if (pending.voiceChannelId !== params.voiceChannelId) {
        throw new VoiceChannelConflictError(pending.voiceChannelId, params.voiceChannelId);
      }
      const resolved = await pending.promise;
      if (!resolved.destroyed) {
        return resolved;
      }
    }

    const connectPromise = this.createEntry(params);
    this.pendingConnections.set(params.guildId, {
      voiceChannelId: params.voiceChannelId,
      promise: connectPromise,
    });

    try {
      return await connectPromise;
    } finally {
      if (this.pendingConnections.get(params.guildId)?.promise === connectPromise) {
        this.pendingConnections.delete(params.guildId);
      }
    }
  }

  private async createEntry(params: VoiceConnectParams): Promise<GuildVoiceEntry> {
    const connection = this.deps.joinVoiceChannel({
      channelId: params.voiceChannelId,
      guildId: params.guildId,
      adapterCreator: params.adapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    connection.on('error', (err) => {
      console.error(`[voice:error:${params.guildId}]`, err);
    });

    try {
      await this.deps.entersState(
        connection,
        VoiceConnectionStatus.Ready,
        this.connectTimeoutMs,
      );
    } catch (err) {
      try {
        connection.destroy();
      } catch {
        // Ignore destroy race
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`连接语音频道超时或失败：${reason}`);
    }

    const musicPlayer = this.deps.createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
        maxMissedFrames: MUSIC_PLAYER_MAX_MISSED_FRAMES,
      },
    });
    const ttsPlayer = this.deps.createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Stop,
      },
    });

    const entry: GuildVoiceEntry = {
      guildId: params.guildId,
      voiceChannelId: params.voiceChannelId,
      connection,
      musicPlayer,
      ttsPlayer,
      currentSubscription: null,
      subscribedTarget: null,
      destroyed: false,
      disconnectNotified: false,
      musicLeaseActive: false,
      musicLeaseToken: 0,
      musicCallbacks: null,
      activeMusicStream: null,
      musicPausedByUser: false,
      musicDuckedByTts: false,
      voiceChatLeaseActive: false,
      voiceChatLeaseToken: 0,
      voiceChatCallbacks: null,
      ttsActive: false,
      ttsStreamCleanup: null,
    };

    musicPlayer.on('stateChange', (oldState, newState) => {
      console.info(
        `[voice:music_player:${params.guildId}] ${oldState.status} -> ${newState.status}`,
      );
    });

    musicPlayer.on(AudioPlayerStatus.Playing, () => {
      if (!entry.destroyed && entry.musicLeaseActive) {
        entry.musicCallbacks?.onPlaying();
      }
    });

    musicPlayer.on(AudioPlayerStatus.Idle, () => {
      this.cleanupMusicStream(entry);
      entry.musicPausedByUser = false;
      entry.musicDuckedByTts = false;
      if (!entry.destroyed && entry.musicLeaseActive) {
        entry.musicCallbacks?.onIdle();
      }
    });

    musicPlayer.on('error', (err) => {
      const detail = entry.activeMusicStream?.getLastErrorText();
      this.cleanupMusicStream(entry);
      entry.musicPausedByUser = false;
      entry.musicDuckedByTts = false;
      if (!entry.destroyed && entry.musicLeaseActive) {
        const enriched = detail ? new Error(`${err.message} (${detail})`) : err;
        entry.musicCallbacks?.onError(enriched);
      }
    });

    ttsPlayer.on(AudioPlayerStatus.Idle, () => {
      if (!entry.ttsActive) {
        return;
      }
      entry.ttsActive = false;
      this.cleanupTtsStream(entry);
      this.restoreMusicAfterTts(entry);
      if (!entry.destroyed && entry.voiceChatLeaseActive) {
        entry.voiceChatCallbacks?.onTtsIdle();
      }
    });

    ttsPlayer.on('error', (err) => {
      const wasActive = entry.ttsActive;
      entry.ttsActive = false;
      this.cleanupTtsStream(entry);
      this.restoreMusicAfterTts(entry);
      if (!entry.destroyed && entry.voiceChatLeaseActive && wasActive) {
        entry.voiceChatCallbacks?.onTtsError(err);
      }
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
      if (entry.destroyed) {
        return;
      }
      void (async () => {
        try {
          await Promise.race([
            this.deps.entersState(connection, VoiceConnectionStatus.Signalling, RECONNECT_GRACE_MS),
            this.deps.entersState(connection, VoiceConnectionStatus.Connecting, RECONNECT_GRACE_MS),
          ]);
        } catch {
          if (!entry.destroyed) {
            this.teardownEntry(entry, true);
          }
        }
      })();
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (!entry.destroyed) {
        this.teardownEntry(entry, true);
      }
    });

    this.entries.set(params.guildId, entry);
    return entry;
  }

  private subscribePlayer(entry: GuildVoiceEntry, target: 'music' | 'tts'): void {
    if (entry.destroyed) {
      return;
    }
    if (entry.subscribedTarget === target && entry.currentSubscription !== null) {
      return;
    }
    const player = target === 'tts' ? entry.ttsPlayer : entry.musicPlayer;
    entry.currentSubscription = entry.connection.subscribe(player) ?? null;
    entry.subscribedTarget = target;
  }

  private restoreMusicAfterTts(entry: GuildVoiceEntry): void {
    if (entry.destroyed) {
      return;
    }
    const shouldUnpause = entry.musicDuckedByTts && !entry.musicPausedByUser;
    entry.musicDuckedByTts = false;
    if (!entry.musicLeaseActive) {
      return;
    }

    if (
      !entry.musicPausedByUser ||
      entry.musicPlayer.state.status === AudioPlayerStatus.Paused
    ) {
      this.subscribePlayer(entry, 'music');
    }
    if (shouldUnpause) {
      entry.musicPlayer.unpause();
    }
  }

  private cleanupMusicStream(entry: GuildVoiceEntry): void {
    const stream = entry.activeMusicStream;
    entry.activeMusicStream = null;
    if (stream) {
      try {
        stream.cleanup();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private cleanupTtsStream(entry: GuildVoiceEntry): void {
    const fn = entry.ttsStreamCleanup;
    entry.ttsStreamCleanup = null;
    this.invokeCleanupSafely(fn ?? undefined);
  }

  private invokeCleanupSafely(fn?: () => void): void {
    if (!fn) {
      return;
    }
    try {
      fn();
    } catch {
      // Ignore cleanup errors
    }
  }

  private teardownEntry(entry: GuildVoiceEntry, notifyCallbacks: boolean): void {
    if (entry.destroyed) {
      return;
    }
    entry.destroyed = true;
    if (this.entries.get(entry.guildId) === entry) {
      this.entries.delete(entry.guildId);
    }

    const musicCallbacks = entry.musicLeaseActive ? entry.musicCallbacks : null;
    const voiceChatCallbacks = entry.voiceChatLeaseActive ? entry.voiceChatCallbacks : null;

    entry.musicLeaseActive = false;
    entry.voiceChatLeaseActive = false;
    entry.musicCallbacks = null;
    entry.voiceChatCallbacks = null;
    entry.ttsActive = false;
    entry.musicPausedByUser = false;
    entry.musicDuckedByTts = false;

    this.cleanupMusicStream(entry);
    this.cleanupTtsStream(entry);

    try {
      entry.musicPlayer.stop(true);
    } catch {
      // Ignore stop error on teardown
    }
    try {
      entry.ttsPlayer.stop(true);
    } catch {
      // Ignore stop error on teardown
    }

    if (entry.currentSubscription) {
      try {
        entry.currentSubscription.unsubscribe();
      } catch {
        // Ignore unsubscribe error
      }
      entry.currentSubscription = null;
      entry.subscribedTarget = null;
    }

    if (entry.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      try {
        entry.connection.destroy();
      } catch {
        // Ignore destroy race
      }
    }

    if (notifyCallbacks && !entry.disconnectNotified) {
      entry.disconnectNotified = true;
      try {
        musicCallbacks?.onDisconnected();
      } catch (err) {
        console.error(`[voice:disconnect_music_cb:${entry.guildId}]`, err);
      }
      try {
        voiceChatCallbacks?.onDisconnected();
      } catch (err) {
        console.error(`[voice:disconnect_voice_cb:${entry.guildId}]`, err);
      }
    }
  }
}
