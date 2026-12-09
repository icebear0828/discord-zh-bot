import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioResource,
  type CreateAudioPlayerOptions,
  type CreateAudioResourceOptions,
  type DiscordGatewayAdapterCreator,
  type JoinVoiceChannelOptions,
  type PlayerSubscription,
  type VoiceConnection,
  type VoiceReceiver,
} from '@discordjs/voice';
import {
  MusicService,
  type MusicTrackResolver,
} from '../../src/services/music/musicService.js';
import type { SpawnedAudioStream } from '../../src/services/music/musicStream.js';
import type { BiliAudioStream, BiliVideoMeta } from '../../src/services/music/types.js';
import {
  GuildVoiceManager,
  VoiceChannelConflictError,
  type GuildVoiceManagerDeps,
} from '../../src/services/voice/guildVoiceManager.js';

interface FakeAudioPlayer extends EventEmitter {
  readonly options?: CreateAudioPlayerOptions;
  state: { status: AudioPlayerStatus };
  playCalls: Array<AudioResource<unknown>>;
  pauseCalls: boolean[];
  unpauseCalls: number;
  stopCalls: boolean[];
  play(resource: AudioResource<unknown>): void;
  pause(interpolateSilence?: boolean): boolean;
  unpause(): boolean;
  stop(force?: boolean): boolean;
  setStatus(status: AudioPlayerStatus): void;
  emitError(err: Error): void;
}

function createFakeAudioPlayer(options?: CreateAudioPlayerOptions): FakeAudioPlayer {
  const emitter = new EventEmitter() as FakeAudioPlayer;
  Object.defineProperty(emitter, 'options', { value: options, enumerable: true });
  emitter.state = { status: AudioPlayerStatus.Idle };
  emitter.playCalls = [];
  emitter.pauseCalls = [];
  emitter.unpauseCalls = 0;
  emitter.stopCalls = [];

  emitter.setStatus = (status: AudioPlayerStatus) => {
    const oldState = emitter.state;
    emitter.state = { status };
    emitter.emit('stateChange', oldState, emitter.state);
    emitter.emit(status, oldState, emitter.state);
  };

  emitter.play = (resource: AudioResource<unknown>) => {
    emitter.playCalls.push(resource);
    emitter.setStatus(AudioPlayerStatus.Buffering);
  };

  emitter.pause = (interpolateSilence = true) => {
    emitter.pauseCalls.push(interpolateSilence);
    if (emitter.state.status !== AudioPlayerStatus.Playing) {
      return false;
    }
    emitter.setStatus(AudioPlayerStatus.Paused);
    return true;
  };

  emitter.unpause = () => {
    emitter.unpauseCalls += 1;
    if (emitter.state.status !== AudioPlayerStatus.Paused) {
      return false;
    }
    emitter.setStatus(AudioPlayerStatus.Playing);
    return true;
  };

  emitter.stop = (force = false) => {
    emitter.stopCalls.push(force);
    if (emitter.state.status === AudioPlayerStatus.Idle) {
      return false;
    }
    emitter.setStatus(AudioPlayerStatus.Idle);
    return true;
  };

  emitter.emitError = (err: Error) => {
    emitter.emit('error', err);
  };

  return emitter;
}

interface FakeVoiceConnection extends EventEmitter {
  readonly joinOptions: JoinVoiceChannelOptions;
  state: { status: VoiceConnectionStatus };
  receiver: VoiceReceiver;
  subscribedPlayers: FakeAudioPlayer[];
  currentSubscribedPlayer: FakeAudioPlayer | null;
  destroyedCount: number;
  subscribe(player: AudioPlayer): PlayerSubscription;
  destroy(): void;
}

function createFakeVoiceConnection(joinOptions: JoinVoiceChannelOptions): FakeVoiceConnection {
  const emitter = new EventEmitter() as FakeVoiceConnection;
  Object.defineProperty(emitter, 'joinOptions', { value: joinOptions, enumerable: true });
  emitter.state = { status: VoiceConnectionStatus.Ready };
  emitter.receiver = {
    speaking: new EventEmitter(),
    subscribe: vi.fn(),
  } as unknown as VoiceReceiver;
  emitter.subscribedPlayers = [];
  emitter.currentSubscribedPlayer = null;
  emitter.destroyedCount = 0;

  emitter.subscribe = (player: AudioPlayer) => {
    const fakePlayer = player as unknown as FakeAudioPlayer;
    emitter.subscribedPlayers.push(fakePlayer);
    emitter.currentSubscribedPlayer = fakePlayer;
    const subscription = {
      connection: emitter as unknown as VoiceConnection,
      player,
      unsubscribe() {
        if (emitter.currentSubscribedPlayer === fakePlayer) {
          emitter.currentSubscribedPlayer = null;
        }
      },
    } as unknown as PlayerSubscription;
    return subscription;
  };

  emitter.destroy = () => {
    emitter.destroyedCount += 1;
    emitter.state = { status: VoiceConnectionStatus.Destroyed };
    emitter.emit(VoiceConnectionStatus.Destroyed);
  };

  return emitter;
}

interface Harness {
  manager: GuildVoiceManager;
  connections: FakeVoiceConnection[];
  players: FakeAudioPlayer[];
  spawnedMusicCleanups: ReturnType<typeof vi.fn>[];
  createdResources: Array<{ input: unknown; options?: CreateAudioResourceOptions<unknown> }>;
}

function createHarness(): Harness {
  const connections: FakeVoiceConnection[] = [];
  const players: FakeAudioPlayer[] = [];
  const spawnedMusicCleanups: ReturnType<typeof vi.fn>[] = [];
  const createdResources: Array<{ input: unknown; options?: CreateAudioResourceOptions<unknown> }> =
    [];

  const deps: GuildVoiceManagerDeps = {
    joinVoiceChannel: ((options: JoinVoiceChannelOptions) => {
      const conn = createFakeVoiceConnection(options);
      connections.push(conn);
      return conn as unknown as VoiceConnection;
    }) as unknown as GuildVoiceManagerDeps['joinVoiceChannel'],
    entersState: (async (target: unknown) => target) as unknown as GuildVoiceManagerDeps['entersState'],
    createAudioPlayer: ((options?: CreateAudioPlayerOptions) => {
      const player = createFakeAudioPlayer(options);
      players.push(player);
      return player as unknown as AudioPlayer;
    }) as unknown as GuildVoiceManagerDeps['createAudioPlayer'],
    createAudioResource: ((
      input: unknown,
      options?: CreateAudioResourceOptions<unknown>,
    ) => {
      createdResources.push({ input, options });
      return { playStream: input, metadata: options?.metadata } as unknown as AudioResource<unknown>;
    }) as unknown as GuildVoiceManagerDeps['createAudioResource'],
    spawnMusicStream: (() => {
      const cleanup = vi.fn();
      spawnedMusicCleanups.push(cleanup);
      const stream = new PassThrough();
      const spawned: SpawnedAudioStream = {
        stream,
        cleanup,
        getLastErrorText: () => '',
      };
      return spawned;
    }) as unknown as GuildVoiceManagerDeps['spawnMusicStream'],
  };

  const manager = new GuildVoiceManager({ deps });
  return { manager, connections, players, spawnedMusicCleanups, createdResources };
}

const dummyAdapter = {} as unknown as DiscordGatewayAdapterCreator;

function makeMeta(id: number): BiliVideoMeta {
  return {
    bvid: `BV1GVM0000${id}`,
    aid: 100 + id,
    cid: 200 + id,
    page: 1,
    title: `测试曲目 ${id}`,
    artist: '测试歌手',
    durationSec: 180,
    coverUrl: 'https://i0.hdslb.com/cover.jpg',
    pageUrl: `https://www.bilibili.com/video/BV1GVM0000${id}`,
  };
}

function makeAudioStream(id: number): BiliAudioStream {
  return {
    url: `https://cdn.example/audio-${id}.m4s`,
    backupUrls: [],
    headers: { Referer: 'https://www.bilibili.com/' },
    qualityId: 30280,
    qualityLabel: '192K',
    bandwidth: 192000,
    durationSec: 180,
  };
}

function createFakeResolver(metas: Record<string, BiliVideoMeta>): MusicTrackResolver {
  return {
    async searchVideos() {
      return [];
    },
    async fetchVideoMeta(ref) {
      const found = Object.values(metas).find((m) => m.bvid === ref.bvid);
      if (!found) throw new Error('not found');
      return found;
    },
    async resolveInput(query) {
      const found = metas[query];
      if (!found) throw new Error(`unknown query: ${query}`);
      return found;
    },
    async resolveAudioStream() {
      return makeAudioStream(1);
    },
  };
}

describe('GuildVoiceManager', () => {
  it('shares a single VoiceConnection with selfDeaf=false and configures Pause/Stop players', async () => {
    const { manager, connections, players } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();

    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );

    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );

    expect(connections).toHaveLength(1);
    expect(connections[0]?.joinOptions).toMatchObject({
      guildId: 'g1',
      channelId: 'vc1',
      selfDeaf: false,
      selfMute: false,
    });
    expect(players).toHaveLength(2);
    expect(players[0]?.options?.behaviors?.noSubscriber).toBe(NoSubscriberBehavior.Pause);
    expect(players[0]?.options?.behaviors?.maxMissedFrames).toBe(50);
    expect(players[1]?.options?.behaviors?.noSubscriber).toBe(NoSubscriberBehavior.Stop);
    expect(voiceLease.receiver).toBe(connections[0]?.receiver);
    expect(manager.getActiveChannelId('g1')).toBe('vc1');
    expect(manager.hasActiveLease('g1', 'music')).toBe(true);
    expect(manager.hasActiveLease('g1', 'voiceChat')).toBe(true);

    musicHandle.destroy();
    voiceLease.release();
  });

  it('rejects cross-channel leases with VoiceChannelConflictError and integrates cleanly with MusicService', async () => {
    const { manager } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();

    // Case 1: Music holds vc1 -> VoiceChat attempting vc2 fails with VoiceChannelConflictError
    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );

    await expect(
      manager.acquireVoiceChatLease(
        { guildId: 'g1', voiceChannelId: 'vc2', adapterCreator: dummyAdapter },
        {
          onDisconnected: vi.fn(),
          onTtsIdle: vi.fn(),
          onTtsError: vi.fn(),
        },
      ),
    ).rejects.toBeInstanceOf(VoiceChannelConflictError);

    musicHandle.destroy();

    // Case 2: VoiceChat holds vc1 -> MusicService attempting vc2 returns errorCode: 'different_voice_channel'
    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );

    const musicService = new MusicService(createFakeResolver({ song1: makeMeta(1) }), {
      voiceBridge: manager.createMusicVoiceBridge(),
    });
    const res = await musicService.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc2',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe('different_voice_channel');
      expect(res.errorMessage).toContain('vc1');
    }

    musicService.dispose();
    voiceLease.release();
  });

  it('ducks playing music when TTS plays and restores & unpauses music when TTS finishes', async () => {
    const { manager, connections, players, createdResources } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();
    const onTtsIdle = vi.fn();

    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );
    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle,
        onTtsError: vi.fn(),
      },
    );

    const conn = connections[0]!;
    const musicPlayer = players[0]!;
    const ttsPlayer = players[1]!;

    musicHandle.playStream('https://cdn.example/1.m4s', {});
    musicPlayer.setStatus(AudioPlayerStatus.Playing);
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);

    const ttsCleanup = vi.fn();
    const ttsStream = new PassThrough();
    voiceLease.playTtsOggOpusStream(ttsStream, ttsCleanup);

    expect(voiceLease.isTtsPlaying()).toBe(true);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);
    expect(conn.currentSubscribedPlayer).toBe(ttsPlayer);
    expect(createdResources.at(-1)?.options?.inputType).toBe(StreamType.OggOpus);

    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    ttsPlayer.setStatus(AudioPlayerStatus.Idle);

    expect(voiceLease.isTtsPlaying()).toBe(false);
    expect(ttsCleanup).toHaveBeenCalledTimes(1);
    expect(onTtsIdle).toHaveBeenCalledTimes(1);
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);
    expect(musicPlayer.unpauseCalls).toBe(1);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    manager.dispose();
  });

  it('respects user manual pause before and during TTS playback', async () => {
    const { manager, connections, players } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();

    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );
    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );

    const conn = connections[0]!;
    const musicPlayer = players[0]!;
    const ttsPlayer = players[1]!;

    // User pauses music BEFORE TTS
    musicHandle.playStream('https://cdn.example/1.m4s', {});
    musicPlayer.setStatus(AudioPlayerStatus.Playing);
    expect(musicHandle.pause()).toBe(true);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    voiceLease.playTtsOggOpusStream(new PassThrough());
    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    ttsPlayer.setStatus(AudioPlayerStatus.Idle);

    expect(musicPlayer.unpauseCalls).toBe(0);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    // User resumes -> TTS starts ducking -> user manually pauses DURING TTS -> TTS ends
    expect(musicHandle.unpause()).toBe(true);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    voiceLease.playTtsOggOpusStream(new PassThrough());
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);
    musicHandle.pause();

    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    ttsPlayer.setStatus(AudioPlayerStatus.Idle);

    // Still paused because user explicitly paused during TTS
    expect(musicPlayer.unpauseCalls).toBe(1);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    // User calls unpause DURING TTS -> deferred until TTS ends, does not hijack ttsPlayer
    voiceLease.playTtsOggOpusStream(new PassThrough());
    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    expect(musicHandle.unpause()).toBe(true);
    expect(conn.currentSubscribedPlayer).toBe(ttsPlayer);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    ttsPlayer.setStatus(AudioPlayerStatus.Idle);
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    manager.dispose();
  });

  it('restores music on ttsPlayer error, stopTts(), and playStream started during TTS', async () => {
    const { manager, connections, players } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();
    const onTtsError = vi.fn();
    const onTtsIdle = vi.fn();

    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle,
        onTtsError,
      },
    );
    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );

    const conn = connections[0]!;
    const musicPlayer = players[0]!;
    const ttsPlayer = players[1]!;

    // Start TTS first, then enqueue/play music (e.g. spoken "放首晴天")
    voiceLease.playTtsOggOpusStream(new PassThrough());
    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    musicHandle.playStream('https://cdn.example/song.m4s', {});
    expect(conn.currentSubscribedPlayer).toBe(ttsPlayer);
    // Simulate AutoPaused when buffered with no subscriber
    musicPlayer.setStatus(AudioPlayerStatus.Paused);

    // TTS stops via stopTts() -> music takes over immediately without firing onTtsIdle
    voiceLease.stopTts();
    expect(voiceLease.isTtsPlaying()).toBe(false);
    expect(onTtsIdle).not.toHaveBeenCalled();
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    // TTS plays again and hits error -> music restores and onTtsError fires
    const errCleanup = vi.fn();
    voiceLease.playTtsOggOpusStream(new PassThrough(), errCleanup);
    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    const boom = new Error('tts ffmpeg crash');
    ttsPlayer.emitError(boom);

    expect(errCleanup).toHaveBeenCalledTimes(1);
    expect(onTtsError).toHaveBeenCalledWith(boom);
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    manager.dispose();
  });

  it('destroys VoiceConnection only when BOTH leases are released, or on Discord disconnect', async () => {
    const { manager, connections, players } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();

    // Scenario A: release music first, then voiceChat
    const musicHandle = await musicBridge.connect(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );
    const voiceLease = await manager.acquireVoiceChatLease(
      { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );

    const conn1 = connections[0]!;
    musicHandle.destroy();
    expect(conn1.destroyedCount).toBe(0);
    expect(manager.hasActiveLease('g1', 'music')).toBe(false);
    expect(manager.hasActiveLease('g1', 'voiceChat')).toBe(true);
    expect(manager.getActiveChannelId('g1')).toBe('vc1');

    voiceLease.release();
    expect(conn1.destroyedCount).toBe(1);
    expect(manager.hasActiveLease('g1')).toBe(false);
    expect(manager.getActiveChannelId('g1')).toBeNull();

    // Scenario B: release voiceChat mid-TTS while music is active -> music restored, connection stays alive
    const musicHandle2 = await musicBridge.connect(
      { guildId: 'g2', voiceChannelId: 'vc2', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: vi.fn(),
      },
    );
    const voiceLease2 = await manager.acquireVoiceChatLease(
      { guildId: 'g2', voiceChannelId: 'vc2', adapterCreator: dummyAdapter },
      {
        onDisconnected: vi.fn(),
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );
    const conn2 = connections[1]!;
    const musicPlayer2 = players[2]!;
    musicHandle2.playStream('https://cdn.example/2.m4s', {});
    musicPlayer2.setStatus(AudioPlayerStatus.Playing);
    voiceLease2.playTtsOggOpusStream(new PassThrough());
    expect(musicPlayer2.state.status).toBe(AudioPlayerStatus.Paused);

    voiceLease2.release();
    expect(conn2.destroyedCount).toBe(0);
    expect(conn2.currentSubscribedPlayer).toBe(musicPlayer2);
    expect(musicPlayer2.state.status).toBe(AudioPlayerStatus.Playing);
    expect(manager.hasActiveLease('g2', 'music')).toBe(true);
    expect(manager.hasActiveLease('g2', 'voiceChat')).toBe(false);

    musicHandle2.destroy();
    expect(conn2.destroyedCount).toBe(1);
    expect(manager.hasActiveLease('g2')).toBe(false);

    // Scenario C: external Discord Destroyed notifies both leases
    const onMusicDisc = vi.fn();
    const onVoiceDisc = vi.fn();
    await musicBridge.connect(
      { guildId: 'g3', voiceChannelId: 'vc3', adapterCreator: dummyAdapter },
      {
        onPlaying: vi.fn(),
        onIdle: vi.fn(),
        onError: vi.fn(),
        onDisconnected: onMusicDisc,
      },
    );
    await manager.acquireVoiceChatLease(
      { guildId: 'g3', voiceChannelId: 'vc3', adapterCreator: dummyAdapter },
      {
        onDisconnected: onVoiceDisc,
        onTtsIdle: vi.fn(),
        onTtsError: vi.fn(),
      },
    );

    const conn3 = connections[2]!;
    conn3.destroy();
    expect(onMusicDisc).toHaveBeenCalledTimes(1);
    expect(onVoiceDisc).toHaveBeenCalledTimes(1);
    expect(manager.hasActiveLease('g3')).toBe(false);
  });

  it('handles concurrent same-channel connects without duplicate joins and back-to-back TTS without flickering music', async () => {
    const { manager, connections, players } = createHarness();
    const musicBridge = manager.createMusicVoiceBridge();

    const [musicHandle, voiceLease] = await Promise.all([
      musicBridge.connect(
        { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
        {
          onPlaying: vi.fn(),
          onIdle: vi.fn(),
          onError: vi.fn(),
          onDisconnected: vi.fn(),
        },
      ),
      manager.acquireVoiceChatLease(
        { guildId: 'g1', voiceChannelId: 'vc1', adapterCreator: dummyAdapter },
        {
          onDisconnected: vi.fn(),
          onTtsIdle: vi.fn(),
          onTtsError: vi.fn(),
        },
      ),
    ]);

    expect(connections).toHaveLength(1);
    const conn = connections[0]!;
    const musicPlayer = players[0]!;
    const ttsPlayer = players[1]!;

    musicHandle.playStream('https://cdn.example/1.m4s', {});
    musicPlayer.setStatus(AudioPlayerStatus.Playing);

    // Back-to-back TTS streams: first is replaced by second without unpausing music in between
    const cleanup1 = vi.fn();
    const cleanup2 = vi.fn();
    voiceLease.playTtsOggOpusStream(new PassThrough(), cleanup1);
    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Paused);

    voiceLease.playTtsOggOpusStream(new PassThrough(), cleanup2);
    expect(cleanup1).toHaveBeenCalledTimes(1);
    expect(musicPlayer.unpauseCalls).toBe(0);
    expect(conn.currentSubscribedPlayer).toBe(ttsPlayer);

    ttsPlayer.setStatus(AudioPlayerStatus.Playing);
    ttsPlayer.setStatus(AudioPlayerStatus.Idle);

    expect(cleanup2).toHaveBeenCalledTimes(1);
    expect(conn.currentSubscribedPlayer).toBe(musicPlayer);
    expect(musicPlayer.unpauseCalls).toBe(1);
    expect(musicPlayer.state.status).toBe(AudioPlayerStatus.Playing);

    manager.dispose();
  });
});
