import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MusicService,
  type MusicTrackResolver,
  type VoiceBridge,
  type VoiceSessionHandle,
  type VoiceSessionCallbacks,
} from '../../src/services/music/musicService.js';
import { resolveTargetOpusBitrateKbps } from '../../src/services/music/musicStream.js';
import type { BiliAudioStream, BiliVideoMeta } from '../../src/services/music/types.js';

interface FakeVoiceSession {
  guildId: string;
  voiceChannelId: string;
  callbacks: VoiceSessionCallbacks;
  playedUrls: string[];
  playedBitrates: Array<number | undefined>;
  paused: boolean;
  destroyed: boolean;
  stopCount: number;
  handle: VoiceSessionHandle;
  emitPlaying(): void;
  emitIdle(): void;
  emitError(err: Error): void;
  emitDisconnected(): void;
}

function createFakeVoiceBridge(): {
  bridge: VoiceBridge;
  sessions: Map<string, FakeVoiceSession>;
} {
  const sessions = new Map<string, FakeVoiceSession>();

  const bridge: VoiceBridge = {
    async connect(params, callbacks) {
      const state: FakeVoiceSession = {
        guildId: params.guildId,
        voiceChannelId: params.voiceChannelId,
        callbacks,
        playedUrls: [],
        playedBitrates: [],
        paused: false,
        destroyed: false,
        stopCount: 0,
        handle: {
          playStream(url, _headers, bitrateKbps) {
            state.playedUrls.push(url);
            state.playedBitrates.push(bitrateKbps);
            state.paused = false;
          },
          pause() {
            state.paused = true;
            return true;
          },
          unpause() {
            state.paused = false;
            return true;
          },
          stop() {
            state.stopCount++;
            state.callbacks.onIdle();
          },
          destroy() {
            state.destroyed = true;
          },
        },
        emitPlaying() {
          state.callbacks.onPlaying();
        },
        emitIdle() {
          state.callbacks.onIdle();
        },
        emitError(err: Error) {
          state.callbacks.onError(err);
        },
        emitDisconnected() {
          state.callbacks.onDisconnected();
        },
      };
      sessions.set(params.guildId, state);
      return state.handle;
    },
  };

  return { bridge, sessions };
}

function makeMeta(id: number): BiliVideoMeta {
  return {
    bvid: `BV1TEST0000${id}`,
    aid: 1000 + id,
    cid: 2000 + id,
    page: 1,
    title: `测试歌曲 ${id}`,
    artist: `UP主 ${id}`,
    durationSec: 180 + id,
    coverUrl: `https://i0.hdslb.com/${id}.jpg`,
    pageUrl: `https://www.bilibili.com/video/BV1TEST0000${id}`,
  };
}

function makeStream(id: number): BiliAudioStream {
  return {
    url: `https://cdn.example/main-${id}.m4s`,
    backupUrls: [`https://cdn.example/backup-${id}.m4s`],
    headers: { Referer: 'https://www.bilibili.com/' },
    qualityId: 30280,
    qualityLabel: '192K',
    bandwidth: 192000,
    durationSec: 180 + id,
  };
}

function createFakeResolver(metas: Record<string, BiliVideoMeta>): MusicTrackResolver {
  return {
    async searchVideos(keyword) {
      const m = metas[keyword];
      return m
        ? [
            {
              bvid: m.bvid,
              aid: m.aid,
              title: m.title,
              artist: m.artist,
              durationSec: m.durationSec,
              coverUrl: m.coverUrl,
              playCount: 100,
            },
          ]
        : [];
    },
    async fetchVideoMeta(ref) {
      const found = Object.values(metas).find((m) => m.bvid === ref.bvid);
      if (!found) throw new Error('not found');
      return found;
    },
    async resolveInput(raw) {
      const found = metas[raw];
      if (!found) throw new Error(`unknown query: ${raw}`);
      return found;
    },
    async resolveAudioStream(bvid) {
      const num = Number(bvid.slice(-1)) || 1;
      return makeStream(num);
    },
  };
}

const dummyAdapter = {} as unknown as Parameters<MusicService['enqueueByQuery']>[0]['adapterCreator'];

describe('MusicService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to voice channel, plays first track, queues second track, and advances on skip/idle', async () => {
    const { bridge, sessions } = createFakeVoiceBridge();
    const resolver = createFakeResolver({
      song1: makeMeta(1),
      song2: makeMeta(2),
    });
    const service = new MusicService(resolver, {
      voiceBridge: bridge,
      idleDisconnectMs: 60_000,
      emptyChannelDisconnectMs: 30_000,
    });

    const r1 = await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.startedImmediately).toBe(true);
    expect(r1.track.title).toBe('测试歌曲 1');

    const vs = sessions.get('g1')!;
    expect(vs.playedUrls).toEqual(['https://cdn.example/main-1.m4s']);
    vs.emitPlaying();
    expect(service.getSnapshot('g1')?.status).toBe('playing');

    const r2 = await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song2',
      requestedById: 'u2',
      requestedByName: 'Bob',
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.startedImmediately).toBe(false);
    expect(r2.queuePosition).toBe(1);
    expect(service.getSnapshot('g1')?.queue).toHaveLength(1);

    const skipRes = service.skip('g1');
    expect(skipRes.ok).toBe(true);
    // Wait a microtask for async stream resolution of song2
    await new Promise((r) => setTimeout(r, 10));

    expect(vs.playedUrls).toEqual([
      'https://cdn.example/main-1.m4s',
      'https://cdn.example/main-2.m4s',
    ]);
    expect(service.getSnapshot('g1')?.current?.title).toBe('测试歌曲 2');

    service.dispose();
  });

  it('falls back to backupUrl when primary audio URL fails before Playing', async () => {
    const { bridge, sessions } = createFakeVoiceBridge();
    const resolver = createFakeResolver({ song1: makeMeta(1) });
    const service = new MusicService(resolver, { voiceBridge: bridge });

    await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });

    const vs = sessions.get('g1')!;
    expect(vs.playedUrls).toEqual(['https://cdn.example/main-1.m4s']);

    vs.emitError(new Error('403 forbidden on primary cdn'));
    await new Promise((r) => setTimeout(r, 10));

    expect(vs.playedUrls).toEqual([
      'https://cdn.example/main-1.m4s',
      'https://cdn.example/backup-1.m4s',
    ]);
    expect(service.getSnapshot('g1')?.current?.title).toBe('测试歌曲 1');

    service.dispose();
  });

  it('rejects enqueue from a different voice channel while busy, and supports pause/resume/loop/stop', async () => {
    const { bridge, sessions } = createFakeVoiceBridge();
    const resolver = createFakeResolver({ song1: makeMeta(1), song2: makeMeta(2) });
    const service = new MusicService(resolver, { voiceBridge: bridge });

    await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    const vs = sessions.get('g1')!;
    vs.emitPlaying();

    const wrongVc = await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc2',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song2',
      requestedById: 'u2',
      requestedByName: 'Bob',
    });
    expect(wrongVc.ok).toBe(false);
    if (!wrongVc.ok) {
      expect(wrongVc.errorCode).toBe('different_voice_channel');
    }

    const p1 = service.togglePause('g1');
    expect(p1.ok).toBe(true);
    expect(service.getSnapshot('g1')?.status).toBe('paused');

    const p2 = service.togglePause('g1');
    expect(p2.ok).toBe(true);
    expect(service.getSnapshot('g1')?.status).toBe('playing');

    const loop1 = service.cycleLoopMode('g1');
    expect(loop1.ok && loop1.loopMode === 'track').toBe(true);
    // Natural idle under track loop replays song1
    vs.emitIdle();
    await new Promise((r) => setTimeout(r, 10));
    expect(vs.playedUrls).toEqual([
      'https://cdn.example/main-1.m4s',
      'https://cdn.example/main-1.m4s',
    ]);

    const stopRes = service.stop('g1');
    expect(stopRes.ok).toBe(true);
    expect(vs.destroyed).toBe(true);
    expect(service.getSnapshot('g1')).toBeNull();
  });

  it('auto-leaves when voice channel stays empty for configured duration', async () => {
    vi.useFakeTimers();
    const { bridge, sessions } = createFakeVoiceBridge();
    const resolver = createFakeResolver({ song1: makeMeta(1) });
    const service = new MusicService(resolver, {
      voiceBridge: bridge,
      emptyChannelDisconnectMs: 5_000,
    });

    await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    const vs = sessions.get('g1')!;
    vs.emitPlaying();

    service.handleVoiceStateUpdate('g1', 'vc1', 0);
    vi.advanceTimersByTime(4_999);
    expect(service.getSnapshot('g1')).not.toBeNull();

    vi.advanceTimersByTime(10);
    expect(vs.destroyed).toBe(true);
    expect(service.getSnapshot('g1')).toBeNull();
  });

  it('caps Opus bitrate by both source fidelity (192k lossy / 256k Hi-Res) and channel bitrate', async () => {
    expect(resolveTargetOpusBitrateKbps(undefined)).toBe(192);
    expect(resolveTargetOpusBitrateKbps(64_000, { qualityId: 30280 })).toBe(64);
    expect(resolveTargetOpusBitrateKbps(384_000, { qualityId: 30280 })).toBe(192);
    expect(resolveTargetOpusBitrateKbps(384_000, { qualityId: 30251 })).toBe(256);
    expect(resolveTargetOpusBitrateKbps(128_000, { qualityId: 30251 })).toBe(128);

    const { bridge, sessions } = createFakeVoiceBridge();
    const resolver = createFakeResolver({ song1: makeMeta(1), song2: makeMeta(2) });
    const origResolveStream = resolver.resolveAudioStream.bind(resolver);
    resolver.resolveAudioStream = async (bvid, cid) => {
      const base = await origResolveStream(bvid, cid);
      if (bvid === 'BV1TEST00002') {
        return {
          ...base,
          qualityId: 30251,
          qualityLabel: 'Hi-Res',
          bandwidth: 1_200_000,
        };
      }
      return base;
    };
    const service = new MusicService(resolver, { voiceBridge: bridge });

    // Standard 192K source in 384k channel -> 192k CVBR (never overshoots to 384k)
    const res1 = await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      voiceChannelBitrate: 384_000,
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.snapshot.opusBitrateKbps).toBe(192);
    }

    // Queue Hi-Res FLAC source in the same 384k channel -> scales up to 256k CVBR
    await service.enqueueByQuery({
      guildId: 'g1',
      voiceChannelId: 'vc1',
      voiceChannelBitrate: 384_000,
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song2',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    service.skip('g1');
    await new Promise((r) => setTimeout(r, 10));

    expect(sessions.get('g1')?.playedBitrates).toEqual([192, 256]);
    expect(service.getSnapshot('g1')?.opusBitrateKbps).toBe(256);

    // Low-bitrate 64k channel (e.g. General) -> strictly capped at 64k
    const service64 = new MusicService(resolver, { voiceBridge: bridge });
    const res64 = await service64.enqueueByQuery({
      guildId: 'g2',
      voiceChannelId: 'vc64',
      voiceChannelBitrate: 64_000,
      textChannelId: 'tc1',
      adapterCreator: dummyAdapter,
      query: 'song1',
      requestedById: 'u1',
      requestedByName: 'Alice',
    });
    expect(res64.ok).toBe(true);
    if (res64.ok) {
      expect(res64.snapshot.opusBitrateKbps).toBe(64);
    }
    expect(sessions.get('g2')?.playedBitrates).toEqual([64]);

    service.dispose();
    service64.dispose();
  });
});
