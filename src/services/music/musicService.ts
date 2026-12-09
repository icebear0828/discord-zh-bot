import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type DiscordGatewayAdapterCreator,
} from '@discordjs/voice';
import { BiliMusicClient, BiliMusicError } from './biliMusicClient.js';
import {
  MUSIC_PLAYER_MAX_MISSED_FRAMES,
  resolveTargetOpusBitrateKbps,
  spawnFfmpegOggOpusStream,
  type SpawnedAudioStream,
} from './musicStream.js';
import type {
  BiliAudioStream,
  BiliSearchCandidate,
  BiliVideoMeta,
  LoopMode,
  MusicGuildSnapshot,
  MusicPlaybackStatus,
  MusicTrack,
} from './types.js';

const DEFAULT_MAX_QUEUE_SIZE = 50;
const DEFAULT_IDLE_DISCONNECT_MS = 3 * 60_000;
const DEFAULT_EMPTY_CHANNEL_DISCONNECT_MS = 60_000;
const VOICE_CONNECT_TIMEOUT_MS = 15_000;

export interface MusicTrackResolver {
  searchVideos(keyword: string, limit?: number): Promise<BiliSearchCandidate[]>;
  fetchVideoMeta(ref: { bvid?: string; aid?: number; page?: number }): Promise<BiliVideoMeta>;
  resolveInput(rawInput: string): Promise<BiliVideoMeta>;
  resolveAudioStream(bvid: string, cid: number): Promise<BiliAudioStream>;
}

export interface VoiceSessionCallbacks {
  onPlaying(): void;
  onIdle(): void;
  onError(err: Error): void;
  onDisconnected(): void;
}

export interface VoiceSessionHandle {
  playStream(url: string, headers: Readonly<Record<string, string>>, bitrateKbps?: number): void;
  pause(): boolean;
  unpause(): boolean;
  stop(): void;
  destroy(): void;
}

export interface VoiceConnectParams {
  guildId: string;
  voiceChannelId: string;
  adapterCreator: DiscordGatewayAdapterCreator;
}

export class VoiceChannelConflictError extends Error {
  readonly code = 'different_voice_channel' as const;
  readonly activeChannelId: string;
  readonly requestedChannelId: string;

  constructor(activeChannelId: string, requestedChannelId: string, message?: string) {
    super(
      message ??
        `我已经在 <#${activeChannelId}> 语音频道里啦，请加入同一频道或先退出当前语音频道再试~`,
    );
    this.name = 'VoiceChannelConflictError';
    this.activeChannelId = activeChannelId;
    this.requestedChannelId = requestedChannelId;
  }
}

export function isVoiceChannelConflictError(err: unknown): err is VoiceChannelConflictError {
  if (err instanceof VoiceChannelConflictError) {
    return true;
  }
  return (
    err instanceof Error &&
    'code' in err &&
    (err as { code?: unknown }).code === 'different_voice_channel'
  );
}

export interface VoiceBridge {
  connect(
    params: VoiceConnectParams,
    callbacks: VoiceSessionCallbacks,
  ): Promise<VoiceSessionHandle>;
}

export class DiscordVoiceBridge implements VoiceBridge {
  constructor(private readonly ffmpegPath = 'ffmpeg') {}

  async connect(
    params: VoiceConnectParams,
    callbacks: VoiceSessionCallbacks,
  ): Promise<VoiceSessionHandle> {
    const connection = joinVoiceChannel({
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
      await entersState(connection, VoiceConnectionStatus.Ready, VOICE_CONNECT_TIMEOUT_MS);
    } catch (err) {
      connection.destroy();
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`连接语音频道超时或失败：${reason}`);
    }

    const player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
        maxMissedFrames: MUSIC_PLAYER_MAX_MISSED_FRAMES,
      },
    });
    player.on('stateChange', (oldState, newState) => {
      console.info(`[voice:player:${params.guildId}] ${oldState.status} -> ${newState.status}`);
    });
    connection.subscribe(player);

    let activeStream: SpawnedAudioStream | null = null;
    let destroyed = false;

    const cleanupStream = (): void => {
      if (activeStream) {
        activeStream.cleanup();
        activeStream = null;
      }
    };

    player.on(AudioPlayerStatus.Playing, () => {
      if (!destroyed) callbacks.onPlaying();
    });

    player.on(AudioPlayerStatus.Idle, () => {
      cleanupStream();
      if (!destroyed) callbacks.onIdle();
    });

    player.on('error', (err) => {
      const detail = activeStream?.getLastErrorText();
      cleanupStream();
      if (!destroyed) {
        const enriched = detail ? new Error(`${err.message} (${detail})`) : err;
        callbacks.onError(enriched);
      }
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
      if (destroyed) return;
      void (async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          if (!destroyed) {
            destroyed = true;
            cleanupStream();
            player.stop(true);
            connection.destroy();
            callbacks.onDisconnected();
          }
        }
      })();
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (destroyed) return;
      destroyed = true;
      cleanupStream();
      player.stop(true);
      callbacks.onDisconnected();
    });

    const ffmpegPath = this.ffmpegPath;

    return {
      playStream(url: string, headers: Readonly<Record<string, string>>, bitrateKbps?: number) {
        cleanupStream();
        const spawned = spawnFfmpegOggOpusStream(url, headers, ffmpegPath, bitrateKbps);
        activeStream = spawned;
        const resource = createAudioResource(spawned.stream, {
          inputType: StreamType.OggOpus,
        });
        player.play(resource);
      },
      pause() {
        return player.pause(true);
      },
      unpause() {
        return player.unpause();
      },
      stop() {
        cleanupStream();
        player.stop(true);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cleanupStream();
        player.stop(true);
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
      },
    };
  }
}

export interface MusicServiceOptions {
  voiceBridge?: VoiceBridge;
  ffmpegPath?: string;
  maxQueueSize?: number;
  idleDisconnectMs?: number;
  emptyChannelDisconnectMs?: number;
  onTrackNotice?: (guildId: string, textChannelId: string | null, message: string) => void;
}

export type EnqueueMusicResult =
  | {
      ok: true;
      track: MusicTrack;
      startedImmediately: boolean;
      queuePosition: number;
      snapshot: MusicGuildSnapshot;
    }
  | {
      ok: false;
      errorCode: 'different_voice_channel' | 'queue_full' | 'resolve_failed' | 'connect_failed';
      errorMessage: string;
    };

export type MusicControlResult =
  | {
      ok: true;
      snapshot: MusicGuildSnapshot | null;
      loopMode?: LoopMode;
      skippedTrack?: MusicTrack | null;
      paused?: boolean;
    }
  | {
      ok: false;
      errorCode: 'not_connected' | 'nothing_playing';
      errorMessage: string;
    };

interface GuildMusicSession {
  guildId: string;
  voiceChannelId: string;
  voiceChannelBitrateBps?: number;
  textChannelId: string | null;
  voice: VoiceSessionHandle;
  status: MusicPlaybackStatus;
  loopMode: LoopMode;
  opusBitrateKbps: number;
  current: MusicTrack | null;
  queue: MusicTrack[];
  startedAt: number | null;
  pausedAt: number | null;
  pausedDurationMs: number;
  playbackToken: number;
  hadPlayingState: boolean;
  skipRequested: boolean;
  pendingBackupUrls: string[];
  pendingHeaders: Record<string, string>;
  idleTimer: NodeJS.Timeout | null;
  emptyChannelTimer: NodeJS.Timeout | null;
}

function safeUrlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}

export class MusicService {
  private readonly voiceBridge: VoiceBridge;
  private readonly maxQueueSize: number;
  private readonly idleDisconnectMs: number;
  private readonly emptyChannelDisconnectMs: number;
  private readonly onTrackNotice?: (
    guildId: string,
    textChannelId: string | null,
    message: string,
  ) => void;
  private readonly sessions = new Map<string, GuildMusicSession>();
  private trackSeq = 0;

  constructor(
    private readonly resolver: MusicTrackResolver,
    options: MusicServiceOptions = {},
  ) {
    this.voiceBridge = options.voiceBridge ?? new DiscordVoiceBridge(options.ffmpegPath ?? 'ffmpeg');
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    this.idleDisconnectMs = options.idleDisconnectMs ?? DEFAULT_IDLE_DISCONNECT_MS;
    this.emptyChannelDisconnectMs =
      options.emptyChannelDisconnectMs ?? DEFAULT_EMPTY_CHANNEL_DISCONNECT_MS;
    this.onTrackNotice = options.onTrackNotice;
  }

  static createDefault(options: {
    biliCookie?: string;
    ffmpegPath?: string;
    voiceBridge?: VoiceBridge;
    onTrackNotice?: (guildId: string, textChannelId: string | null, message: string) => void;
  }): MusicService {
    const biliClient = new BiliMusicClient({ cookie: options.biliCookie });
    return new MusicService(biliClient, {
      ffmpegPath: options.ffmpegPath,
      voiceBridge: options.voiceBridge,
      onTrackNotice: options.onTrackNotice,
    });
  }

  async search(query: string, limit = 5): Promise<BiliSearchCandidate[]> {
    return this.resolver.searchVideos(query, limit);
  }

  async enqueueByQuery(params: {
    guildId: string;
    voiceChannelId: string;
    voiceChannelBitrate?: number;
    textChannelId: string | null;
    adapterCreator: DiscordGatewayAdapterCreator;
    query: string;
    requestedById: string;
    requestedByName: string;
  }): Promise<EnqueueMusicResult> {
    let meta: BiliVideoMeta;
    try {
      meta = await this.resolver.resolveInput(params.query);
    } catch (err) {
      const msg =
        err instanceof BiliMusicError
          ? err.message
          : `解析歌曲失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, errorCode: 'resolve_failed', errorMessage: msg };
    }

    return this.enqueueResolvedMeta({
      ...params,
      meta,
    });
  }

  async enqueueByBvid(params: {
    guildId: string;
    voiceChannelId: string;
    voiceChannelBitrate?: number;
    textChannelId: string | null;
    adapterCreator: DiscordGatewayAdapterCreator;
    bvid: string;
    page?: number;
    requestedById: string;
    requestedByName: string;
  }): Promise<EnqueueMusicResult> {
    let meta: BiliVideoMeta;
    try {
      meta = await this.resolver.fetchVideoMeta({ bvid: params.bvid, page: params.page ?? 1 });
    } catch (err) {
      const msg =
        err instanceof BiliMusicError
          ? err.message
          : `获取歌曲信息失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, errorCode: 'resolve_failed', errorMessage: msg };
    }

    return this.enqueueResolvedMeta({
      ...params,
      meta,
    });
  }

  private async enqueueResolvedMeta(params: {
    guildId: string;
    voiceChannelId: string;
    voiceChannelBitrate?: number;
    textChannelId: string | null;
    adapterCreator: DiscordGatewayAdapterCreator;
    meta: BiliVideoMeta;
    requestedById: string;
    requestedByName: string;
  }): Promise<EnqueueMusicResult> {
    let session = this.sessions.get(params.guildId);
    if (session && session.voiceChannelId !== params.voiceChannelId) {
      if (session.status !== 'idle' || session.current !== null) {
        return {
          ok: false,
          errorCode: 'different_voice_channel',
          errorMessage: `我已经在 <#${session.voiceChannelId}> 放歌啦，进来一起听或者等当前播放结束再点吧~`,
        };
      }
      this.destroySession(params.guildId);
      session = undefined;
    }

    if (session && session.queue.length >= this.maxQueueSize) {
      return {
        ok: false,
        errorCode: 'queue_full',
        errorMessage: `播放队列已满（最多 ${this.maxQueueSize} 首），等放完几首再点吧。`,
      };
    }

    if (!session) {
      try {
        session = await this.createSession(
          params.guildId,
          params.voiceChannelId,
          params.voiceChannelBitrate,
          params.textChannelId,
          params.adapterCreator,
        );
      } catch (err) {
        if (isVoiceChannelConflictError(err)) {
          return {
            ok: false,
            errorCode: 'different_voice_channel',
            errorMessage: err.message,
          };
        }
        return {
          ok: false,
          errorCode: 'connect_failed',
          errorMessage: err instanceof Error ? err.message : '无法加入语音频道，请检查机器人连接/说话权限。',
        };
      }
    } else {
      if (params.textChannelId) {
        session.textChannelId = params.textChannelId;
      }
      if (params.voiceChannelBitrate) {
        session.voiceChannelBitrateBps = params.voiceChannelBitrate;
        if (session.current === null && session.status === 'idle') {
          session.opusBitrateKbps = resolveTargetOpusBitrateKbps(params.voiceChannelBitrate);
        }
      }
    }

    this.clearIdleTimer(session);
    this.clearEmptyChannelTimer(session);

    const track: MusicTrack = {
      ...params.meta,
      id: `${params.meta.bvid}:${params.meta.cid}:${Date.now()}:${++this.trackSeq}`,
      source: 'bilibili',
      requestedById: params.requestedById,
      requestedByName: params.requestedByName,
      requestedAt: Date.now(),
    };

    const shouldStartNow = session.current === null && session.status === 'idle';
    if (shouldStartNow) {
      session.current = track;
      session.status = 'buffering';
      const started = await this.startTrackPlayback(session, track);
      if (!started.ok) {
        session.current = null;
        session.status = 'idle';
        this.scheduleIdleDisconnect(session);
        return {
          ok: false,
          errorCode: 'resolve_failed',
          errorMessage: started.errorMessage,
        };
      }
      return {
        ok: true,
        track,
        startedImmediately: true,
        queuePosition: 0,
        snapshot: this.buildSnapshot(session),
      };
    }

    session.queue.push(track);
    return {
      ok: true,
      track,
      startedImmediately: false,
      queuePosition: session.queue.length,
      snapshot: this.buildSnapshot(session),
    };
  }

  private async createSession(
    guildId: string,
    voiceChannelId: string,
    voiceChannelBitrateBps: number | undefined,
    textChannelId: string | null,
    adapterCreator: DiscordGatewayAdapterCreator,
  ): Promise<GuildMusicSession> {
    let sessionRef: GuildMusicSession | null = null;

    const voice = await this.voiceBridge.connect(
      { guildId, voiceChannelId, adapterCreator },
      {
        onPlaying: () => {
          const s = sessionRef;
          if (!s || this.sessions.get(guildId) !== s) return;
          s.hadPlayingState = true;
          s.status = 'playing';
          if (s.startedAt === null) {
            s.startedAt = Date.now();
          }
          if (s.pausedAt !== null) {
            s.pausedDurationMs += Date.now() - s.pausedAt;
            s.pausedAt = null;
          }
        },
        onIdle: () => {
          const s = sessionRef;
          if (!s || this.sessions.get(guildId) !== s) return;
          void this.handleTrackFinished(s);
        },
        onError: (err) => {
          const s = sessionRef;
          if (!s || this.sessions.get(guildId) !== s) return;
          void this.handlePlaybackError(s, err);
        },
        onDisconnected: () => {
          const s = sessionRef;
          if (!s || this.sessions.get(guildId) !== s) return;
          this.destroySession(guildId);
        },
      },
    );

    const session: GuildMusicSession = {
      guildId,
      voiceChannelId,
      ...(voiceChannelBitrateBps ? { voiceChannelBitrateBps } : {}),
      textChannelId,
      voice,
      status: 'idle',
      loopMode: 'off',
      opusBitrateKbps: resolveTargetOpusBitrateKbps(voiceChannelBitrateBps),
      current: null,
      queue: [],
      startedAt: null,
      pausedAt: null,
      pausedDurationMs: 0,
      playbackToken: 0,
      hadPlayingState: false,
      skipRequested: false,
      pendingBackupUrls: [],
      pendingHeaders: {},
      idleTimer: null,
      emptyChannelTimer: null,
    };
    sessionRef = session;
    this.sessions.set(guildId, session);
    return session;
  }

  private async startTrackPlayback(
    session: GuildMusicSession,
    track: MusicTrack,
  ): Promise<{ ok: true } | { ok: false; errorMessage: string }> {
    const token = ++session.playbackToken;
    session.current = track;
    session.status = 'buffering';
    session.hadPlayingState = false;
    session.skipRequested = false;
    session.startedAt = null;
    session.pausedAt = null;
    session.pausedDurationMs = 0;
    session.pendingBackupUrls = [];
    session.pendingHeaders = {};

    let stream: BiliAudioStream;
    try {
      stream = await this.resolver.resolveAudioStream(track.bvid, track.cid);
    } catch (err) {
      const msg =
        err instanceof BiliMusicError
          ? err.message
          : `解析音频流失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, errorMessage: msg };
    }

    if (this.sessions.get(session.guildId) !== session || session.playbackToken !== token) {
      return { ok: false, errorMessage: '播放已切换或取消。' };
    }

    track.qualityLabel = stream.qualityLabel;
    if (track.durationSec <= 0 && stream.durationSec > 0) {
      track.durationSec = stream.durationSec;
    }

    const targetBitrateKbps = resolveTargetOpusBitrateKbps(session.voiceChannelBitrateBps, {
      qualityId: stream.qualityId,
      bandwidthBps: stream.bandwidth,
    });
    session.opusBitrateKbps = targetBitrateKbps;

    const chLabel = session.voiceChannelBitrateBps
      ? `${Math.round(session.voiceChannelBitrateBps / 1000)}k`
      : 'default';
    console.info(
      `[music:play] guild=${session.guildId} bvid=${track.bvid} src=${stream.qualityLabel}(${Math.round(stream.bandwidth / 1000)}k) -> opus=${targetBitrateKbps}k(CVBR) ch=${chLabel} host=${safeUrlHost(stream.url)}`,
    );

    session.pendingBackupUrls = [...stream.backupUrls];
    session.pendingHeaders = { ...stream.headers };
    session.voice.playStream(stream.url, stream.headers, targetBitrateKbps);
    return { ok: true };
  }

  private async handlePlaybackError(session: GuildMusicSession, err: Error): Promise<void> {
    console.warn(`[music:stream_error] guild=${session.guildId} track=${session.current?.bvid ?? '-'} err=${err.message}`);

    // If failed before entering Playing and we still have backup CDN URLs, try next backup immediately
    if (!session.hadPlayingState && session.pendingBackupUrls.length > 0) {
      const nextUrl = session.pendingBackupUrls.shift();
      if (nextUrl) {
        console.info(
          `[music:cdn_fallback] guild=${session.guildId} track=${session.current?.bvid ?? '-'} nextHost=${safeUrlHost(nextUrl)} remaining=${session.pendingBackupUrls.length}`,
        );
        session.voice.playStream(nextUrl, session.pendingHeaders, session.opusBitrateKbps);
        return;
      }
    }

    const failedTitle = session.current?.title ?? '当前歌曲';
    this.onTrackNotice?.(
      session.guildId,
      session.textChannelId,
      `⚠️ **${failedTitle}** 音频流中断，已自动尝试切换下一首。`,
    );
    await this.advanceQueue(session, true);
  }

  private async handleTrackFinished(session: GuildMusicSession): Promise<void> {
    const forceAdvance = session.skipRequested;
    session.skipRequested = false;
    await this.advanceQueue(session, forceAdvance);
  }

  private async advanceQueue(session: GuildMusicSession, forceAdvance: boolean): Promise<void> {
    if (this.sessions.get(session.guildId) !== session) return;

    const finished = session.current;
    let nextTrack: MusicTrack | null = null;

    if (!forceAdvance && session.loopMode === 'track' && finished) {
      nextTrack = finished;
    } else {
      if (session.loopMode === 'queue' && finished) {
        session.queue.push(finished);
      }
      nextTrack = session.queue.shift() ?? null;
    }

    while (nextTrack) {
      const started = await this.startTrackPlayback(session, nextTrack);
      if (started.ok) {
        return;
      }
      if (this.sessions.get(session.guildId) !== session) {
        return;
      }
      this.onTrackNotice?.(
        session.guildId,
        session.textChannelId,
        `⚠️ **${nextTrack.title}** 无法播放（${started.errorMessage}），已跳过。`,
      );
      nextTrack = session.queue.shift() ?? null;
    }

    session.current = null;
    session.status = 'idle';
    session.startedAt = null;
    session.pausedAt = null;
    session.pausedDurationMs = 0;
    session.pendingBackupUrls = [];
    this.scheduleIdleDisconnect(session);
  }

  togglePause(guildId: string, desiredPaused?: boolean): MusicControlResult {
    const session = this.sessions.get(guildId);
    if (!session) {
      return { ok: false, errorCode: 'not_connected', errorMessage: '当前没有在语音频道放歌哦。' };
    }
    if (!session.current) {
      return { ok: false, errorCode: 'nothing_playing', errorMessage: '当前没有正在播放的歌曲。' };
    }

    const shouldPause = desiredPaused ?? session.status !== 'paused';
    if (shouldPause) {
      if (session.status !== 'paused') {
        session.voice.pause();
        session.status = 'paused';
        session.pausedAt = Date.now();
      }
      return { ok: true, paused: true, snapshot: this.buildSnapshot(session) };
    }

    if (session.status === 'paused') {
      session.voice.unpause();
      if (session.pausedAt !== null) {
        session.pausedDurationMs += Date.now() - session.pausedAt;
        session.pausedAt = null;
      }
      session.status = 'playing';
    }
    return { ok: true, paused: false, snapshot: this.buildSnapshot(session) };
  }

  skip(guildId: string): MusicControlResult {
    const session = this.sessions.get(guildId);
    if (!session) {
      return { ok: false, errorCode: 'not_connected', errorMessage: '当前没有在语音频道放歌哦。' };
    }
    if (!session.current) {
      return { ok: false, errorCode: 'nothing_playing', errorMessage: '当前没有正在播放的歌曲可切。' };
    }

    const skippedTrack = session.current;
    session.skipRequested = true;
    session.pendingBackupUrls = [];
    session.voice.stop();
    return {
      ok: true,
      skippedTrack,
      snapshot: this.buildSnapshot(session),
    };
  }

  setLoopMode(guildId: string, mode: LoopMode): MusicControlResult {
    const session = this.sessions.get(guildId);
    if (!session) {
      return { ok: false, errorCode: 'not_connected', errorMessage: '当前没有在语音频道放歌哦。' };
    }
    session.loopMode = mode;
    return { ok: true, loopMode: mode, snapshot: this.buildSnapshot(session) };
  }

  cycleLoopMode(guildId: string): MusicControlResult {
    const session = this.sessions.get(guildId);
    if (!session) {
      return { ok: false, errorCode: 'not_connected', errorMessage: '当前没有在语音频道放歌哦。' };
    }
    const next: LoopMode =
      session.loopMode === 'off' ? 'track' : session.loopMode === 'track' ? 'queue' : 'off';
    session.loopMode = next;
    return { ok: true, loopMode: next, snapshot: this.buildSnapshot(session) };
  }

  stop(guildId: string): MusicControlResult {
    const session = this.sessions.get(guildId);
    if (!session) {
      return { ok: false, errorCode: 'not_connected', errorMessage: '当前没有在语音频道里哦。' };
    }
    this.destroySession(guildId);
    return { ok: true, snapshot: null };
  }

  getSnapshot(guildId: string): MusicGuildSnapshot | null {
    const session = this.sessions.get(guildId);
    return session ? this.buildSnapshot(session) : null;
  }

  handleVoiceStateUpdate(
    guildId: string,
    botVoiceChannelId: string | null,
    nonBotMemberCount: number,
  ): void {
    const session = this.sessions.get(guildId);
    if (!session) return;

    if (!botVoiceChannelId) {
      this.destroySession(guildId);
      return;
    }

    if (session.voiceChannelId !== botVoiceChannelId) {
      session.voiceChannelId = botVoiceChannelId;
    }

    if (nonBotMemberCount <= 0) {
      if (!session.emptyChannelTimer) {
        session.emptyChannelTimer = setTimeout(() => {
          if (this.sessions.get(guildId) === session) {
            this.onTrackNotice?.(
              guildId,
              session.textChannelId,
              '🔇 语音频道里没人听歌啦，白虎姬先退房休息咯~',
            );
            this.destroySession(guildId);
          }
        }, this.emptyChannelDisconnectMs);
        session.emptyChannelTimer.unref();
      }
    } else {
      this.clearEmptyChannelTimer(session);
    }
  }

  dispose(): void {
    for (const guildId of [...this.sessions.keys()]) {
      this.destroySession(guildId);
    }
  }

  private buildSnapshot(session: GuildMusicSession): MusicGuildSnapshot {
    return {
      guildId: session.guildId,
      voiceChannelId: session.voiceChannelId,
      textChannelId: session.textChannelId,
      status: session.status,
      loopMode: session.loopMode,
      opusBitrateKbps: session.opusBitrateKbps,
      current: session.current ? { ...session.current } : null,
      queue: session.queue.map((t) => ({ ...t })),
      startedAt: session.startedAt,
      pausedAt: session.pausedAt,
      pausedDurationMs: session.pausedDurationMs,
    };
  }

  private clearIdleTimer(session: GuildMusicSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  }

  private clearEmptyChannelTimer(session: GuildMusicSession): void {
    if (session.emptyChannelTimer) {
      clearTimeout(session.emptyChannelTimer);
      session.emptyChannelTimer = null;
    }
  }

  private scheduleIdleDisconnect(session: GuildMusicSession): void {
    this.clearIdleTimer(session);
    session.idleTimer = setTimeout(() => {
      if (this.sessions.get(session.guildId) === session && session.current === null) {
        this.destroySession(session.guildId);
      }
    }, this.idleDisconnectMs);
    session.idleTimer.unref();
  }

  private destroySession(guildId: string): void {
    const session = this.sessions.get(guildId);
    if (!session) return;
    this.sessions.delete(guildId);
    session.playbackToken++;
    this.clearIdleTimer(session);
    this.clearEmptyChannelTimer(session);
    session.queue.length = 0;
    session.current = null;
    session.status = 'idle';
    try {
      session.voice.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}
