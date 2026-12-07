export type MusicSource = 'bilibili';

export type LoopMode = 'off' | 'track' | 'queue';

export type MusicPlaybackStatus = 'idle' | 'buffering' | 'playing' | 'paused';

export interface MusicEnvConfig {
  biliCookie?: string;
  ffmpegPath?: string;
}

export interface BiliSearchCandidate {
  bvid: string;
  aid: number;
  title: string;
  artist: string;
  durationSec: number;
  coverUrl: string;
  playCount: number;
}

export interface BiliVideoMeta {
  bvid: string;
  aid: number;
  cid: number;
  page: number;
  pageTitle?: string;
  title: string;
  artist: string;
  durationSec: number;
  coverUrl: string;
  pageUrl: string;
}

export interface BiliAudioStream {
  url: string;
  backupUrls: string[];
  headers: Record<string, string>;
  qualityId: number;
  qualityLabel: string;
  bandwidth: number;
  durationSec: number;
}

export interface MusicTrack extends BiliVideoMeta {
  id: string;
  source: MusicSource;
  requestedById: string;
  requestedByName: string;
  requestedAt: number;
  qualityLabel?: string;
}

export interface MusicGuildSnapshot {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string | null;
  status: MusicPlaybackStatus;
  loopMode: LoopMode;
  opusBitrateKbps: number;
  current: MusicTrack | null;
  queue: MusicTrack[];
  startedAt: number | null;
  pausedAt: number | null;
  pausedDurationMs: number;
}
