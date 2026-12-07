import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentBuilder, PermissionFlagsBits, type MessageCreateOptions } from 'discord.js';
import type { DiscordGatewayAdapterCreator, VoiceReceiver } from '@discordjs/voice';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import type { AiService, GenerateAiReplyInput, GenerateAiReplyResult } from '../../src/services/aiService.js';
import type { ImageService } from '../../src/services/imageService.js';
import {
  MusicService,
  type MusicTrackResolver,
  type VoiceBridge,
} from '../../src/services/music/musicService.js';
import {
  DailyTtsQuotaTracker,
  type FishTtsClient,
  type TtsTurnStreamHandle,
} from '../../src/services/voice/fishTtsClient.js';
import type {
  GuildVoiceManager,
  VoiceChatLeaseCallbacks,
  VoiceChatLeaseHandle,
} from '../../src/services/voice/guildVoiceManager.js';
import type {
  OpusReceiverCallbacks,
  UtteranceAudioEvent,
} from '../../src/services/voice/opusReceiverPipeline.js';
import type { SherpaSttClient, SttTranscribeResult } from '../../src/services/voice/sherpaSttClient.js';
import {
  VoiceChatConfigStore,
  type VoiceChatRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';
import {
  VoiceChatService,
  type OpusReceiverPipelineLike,
  type VoiceChannelLike,
  type VoiceGuildLike,
  type VoiceMemberLike,
  type VoiceTextMessageLike,
} from '../../src/services/voice/voiceChatService.js';

function createSampleConfig(overrides?: {
  dailyCharSoftLimit?: number;
  emptyChannelAutoLeaveSec?: number;
  idleAutoLeaveSec?: number;
  hotWindowSec?: number;
  allowNonAdminVoiceLeave?: boolean;
  echoUserTranscriptToTextChat?: boolean;
  llmModelOverride?: string | null;
}): VoiceChatRuntimeConfig {
  return {
    version: 1,
    llm: {
      modelOverride: overrides?.llmModelOverride ?? null,
    },
    stt: {
      baseUrl: 'http://127.0.0.1:18765',
      timeoutMs: 5000,
      language: 'auto',
      useItn: true,
      ignoredNonSpeechEvents: ['BGM', 'Laughter', 'Cough'],
    },
    vad: {
      silenceDurationMs: 550,
      minSpeechDurationMs: 280,
      maxUtteranceDurationMs: 25000,
      rmsSilenceThreshold: 180,
      minActiveFrameRatio: 0.2,
    },
    bargeIn: {
      enabled: true,
      soloContinuousSpeechMs: 500,
      multiActiveSpeakerSpeechMs: 600,
      bargeInRmsThreshold: 350,
      maxGapMs: 160,
    },
    conversation: {
      wakeWords: ['小助手', '助手君'],
      stopPhrases: ['闭嘴', '别说了', '停一下'],
      leavePhrases: ['退出语音', '退语音', '下麦'],
      allowNonAdminVoiceLeave: overrides?.allowNonAdminVoiceLeave ?? false,
      hotWindowSec: overrides?.hotWindowSec ?? 25,
      multiUserHotWindowScope: 'active_speaker',
      rollingContextMaxTurns: 15,
      rollingContextMaxAgeSec: 300,
      emptyChannelAutoLeaveSec: overrides?.emptyChannelAutoLeaveSec ?? 60,
      idleAutoLeaveSec: overrides?.idleAutoLeaveSec ?? 600,
      echoUserTranscriptToTextChat: overrides?.echoUserTranscriptToTextChat ?? true,
      voiceReplyStyleHint: '[语音通话提示：请将台词写在「」内]',
    },
    hotwords: {
      exactReplacements: {
        小住手: '小助手',
      },
      regexReplacements: [
        {
          pattern: '却魂|雀混',
          flags: 'g',
          replacement: '雀魂',
        },
      ],
    },
    tts: {
      baseUrl: 'https://api.fish.audio',
      endpointPath: '/v1/tts',
      model: 'test-model',
      referenceId: 'test-ref-id',
      format: 'mp3',
      latency: 'balanced',
      normalize: true,
      speed: 1.0,
      timeoutMs: 15000,
      maxRetries: 1,
      sentencePrefetchConcurrency: 2,
      opusBitrateKbps: 128,
      dailyCharSoftLimit: overrides?.dailyCharSoftLimit ?? 20000,
      maxCharsPerTurn: 500,
    },
    dialogueExtractor: {
      quotePairs: [
        ['「', '」'],
        ['『', '』'],
        ['“', '”'],
        ['"', '"'],
      ],
      narrationPatterns: ['\\*[^*]+\\*', '（[^）]*）', '\\([^)]*\\)'],
      minSentenceChars: 4,
      firstChunkMaxChars: 36,
    },
  };
}

interface FakeTtsTurnRecord {
  readonly sentences: string[];
  ended: boolean;
  aborted: boolean;
  readonly handle: TtsTurnStreamHandle;
  resolveFirstAudio: (ready: boolean) => void;
}

interface HarnessOptions {
  enabled?: boolean;
  configOverrides?: Parameters<typeof createSampleConfig>[0];
  missingConfigFile?: boolean;
  fishConfigured?: boolean;
  sttHealthy?: boolean;
  autoResolveFirstAudio?: boolean;
  humanMembers?: VoiceMemberLike[];
  aiGenerateReply?: (
    input: GenerateAiReplyInput,
    botId: string,
  ) => Promise<GenerateAiReplyResult>;
  generateOcSelfie?: ImageService['generateOcSelfie'];
  withMusic?: boolean;
  fetchedMessages?: VoiceTextMessageLike[];
  onBeforeSend?: (payload: string | MessageCreateOptions) => Promise<void>;
}

function makeMember(
  id: string,
  displayName: string,
  options?: { bot?: boolean; isAdmin?: boolean },
): VoiceMemberLike {
  const isAdmin = options?.isAdmin ?? false;
  return {
    id,
    displayName,
    user: {
      id,
      bot: options?.bot ?? false,
      username: displayName.toLowerCase(),
      displayName,
      displayAvatarURL: () => `https://cdn.example.invalid/avatar/${id}.png`,
    },
    permissions: {
      has: (perm: bigint) => isAdmin && perm === PermissionFlagsBits.Administrator,
    },
    roles: {
      cache: {
        keys: () => [],
      },
    },
  };
}

function makeUtterance(userId: string, overrides?: Partial<UtteranceAudioEvent>): UtteranceAudioEvent {
  return {
    userId,
    pcm16kMono: Buffer.alloc(640 * 20, 1),
    durationMs: 600,
    activeSpeechMs: 500,
    activeFrameRatio: 0.8,
    startedAtMs: 1000,
    endedAtMs: 1600,
    ...overrides,
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createHarness(opts: HarnessOptions = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-bot-vcs-test-'));
  tempDirs.push(tmpDir);
  const cfgPath = path.join(tmpDir, 'voice-chat.json');
  if (!opts.missingConfigFile) {
    fs.writeFileSync(cfgPath, JSON.stringify(createSampleConfig(opts.configOverrides), null, 2), 'utf8');
  }

  const db = createDatabase(':memory:');
  const guildConfigRepo = new GuildConfigRepo(db);
  const configStore = new VoiceChatConfigStore(cfgPath);

  let nowMs = 1_700_000_000_000;
  const advanceNow = (deltaMs: number): void => {
    nowMs += deltaMs;
  };

  let sttQueue: SttTranscribeResult[] = [];
  const sttCalls: Buffer[] = [];
  const sttClient = {
    checkHealth: vi.fn(async () => opts.sttHealthy ?? true),
    transcribePcm16kMono: vi.fn(async (pcm: Buffer): Promise<SttTranscribeResult> => {
      sttCalls.push(pcm);
      const next = sttQueue.shift();
      return (
        next ?? {
          ok: true,
          text: '默认语音输入',
          language: 'zh',
          emotion: 'NEUTRAL',
          event: 'Speech',
          durationSec: 1.0,
          inferenceMs: 35,
        }
      );
    }),
  } as unknown as SherpaSttClient;

  const ttsTurns: FakeTtsTurnRecord[] = [];
  const fishTtsClient = {
    isConfigured: vi.fn(() => opts.fishConfigured ?? true),
    createTurnStream: vi.fn((): TtsTurnStreamHandle => {
      const opusStream = new PassThrough();
      const firstAudioDeferred = createDeferred<boolean>();
      const completionDeferred = createDeferred<{ synthesizedChars: number; sentenceCount: number }>();
      let firstAudioResolved = false;

      const record: FakeTtsTurnRecord = {
        sentences: [],
        ended: false,
        aborted: false,
        resolveFirstAudio: (ready: boolean) => {
          if (!firstAudioResolved) {
            firstAudioResolved = true;
            firstAudioDeferred.resolve(ready);
          }
        },
        handle: {
          opusStream,
          firstAudioReady: firstAudioDeferred.promise,
          enqueueSentence: (sentence: string) => {
            if (record.aborted || record.ended) return;
            record.sentences.push(sentence);
            if (opts.autoResolveFirstAudio ?? true) {
              record.resolveFirstAudio(true);
            }
          },
          endInput: () => {
            if (record.ended) return;
            record.ended = true;
            if (record.sentences.length === 0) {
              record.resolveFirstAudio(false);
            }
            completionDeferred.resolve({
              synthesizedChars: record.sentences.reduce((sum, s) => sum + s.length, 0),
              sentenceCount: record.sentences.length,
            });
            opusStream.end();
          },
          abort: () => {
            if (record.aborted) return;
            record.aborted = true;
            record.resolveFirstAudio(false);
            completionDeferred.resolve({
              synthesizedChars: 0,
              sentenceCount: 0,
            });
            if (!opusStream.destroyed) {
              opusStream.destroy();
            }
          },
          completion: completionDeferred.promise,
        },
      };
      ttsTurns.push(record);
      return record.handle;
    }),
  } as unknown as FishTtsClient;

  let leasePlaying = false;
  let leaseReleased = false;
  let leaseCallbacks: VoiceChatLeaseCallbacks | null = null;
  const playTtsSpy = vi.fn((_stream: Readable, _onCleanup?: () => void) => {
    leasePlaying = true;
  });
  const stopTtsSpy = vi.fn(() => {
    leasePlaying = false;
  });
  const releaseLeaseSpy = vi.fn(() => {
    leasePlaying = false;
    leaseReleased = true;
  });

  const guildVoiceManager = {
    acquireVoiceChatLease: vi.fn(
      async (params: { guildId: string; voiceChannelId: string }, callbacks: VoiceChatLeaseCallbacks): Promise<VoiceChatLeaseHandle> => {
        leaseCallbacks = callbacks;
        leaseReleased = false;
        return {
          guildId: params.guildId,
          voiceChannelId: params.voiceChannelId,
          receiver: {} as VoiceReceiver,
          playTtsOggOpusStream: playTtsSpy,
          stopTts: stopTtsSpy,
          isTtsPlaying: () => leasePlaying,
          release: releaseLeaseSpy,
        };
      },
    ),
    hasActiveLease: vi.fn((_guildId: string, kind?: 'music' | 'voiceChat') => {
      if (kind === 'voiceChat') return !leaseReleased && leaseCallbacks !== null;
      return false;
    }),
    getActiveChannelId: vi.fn(() => null),
    dispose: vi.fn(),
  } as unknown as GuildVoiceManager;

  let receiverCallbacks: OpusReceiverCallbacks | null = null;
  const receiverStartSpy = vi.fn();
  const receiverResetBargeInSpy = vi.fn();
  const receiverDisposeSpy = vi.fn();
  const createReceiverPipeline = vi.fn(
    (
      _receiver: unknown,
      _botUserId: string,
      _getConfig: unknown,
      callbacks: OpusReceiverCallbacks,
    ): OpusReceiverPipelineLike => {
      receiverCallbacks = callbacks;
      return {
        start: receiverStartSpy,
        resetBargeInCounters: receiverResetBargeInSpy,
        dispose: receiverDisposeSpy,
      };
    },
  );

  const aiCalls: GenerateAiReplyInput[] = [];
  const defaultAiReply = async (input: GenerateAiReplyInput): Promise<GenerateAiReplyResult> => {
    const fullReply = '*微微挑眉*「哼，听到你说话啦！」';
    input.voiceMode?.onCleanTextDelta?.('*微微挑眉*「哼，听到你说话啦！」');
    return {
      ok: true,
      replyText: fullReply,
      spokenReplySourceText: fullReply,
      chunks: [fullReply],
      allowedMentionUserIds: [],
      storedMemoryCount: 0,
      model: 'paid/gemini-4-argon',
      attempts: 1,
      usage: {
        promptTokens: 50,
        completionTokens: 20,
        totalTokens: 70,
        estimated: false,
        costUsd: 0,
        latencyMs: 120,
      },
    };
  };
  const aiService: Pick<AiService, 'generateReply' | 'isConfigured'> = {
    isConfigured: vi.fn(() => true),
    generateReply: vi.fn(async (input: GenerateAiReplyInput, botId: string) => {
      aiCalls.push(input);
      return (opts.aiGenerateReply ?? defaultAiReply)(input, botId);
    }),
  };

  const imageService: Pick<ImageService, 'generateOcSelfie' | 'isConfigured'> = {
    isConfigured: vi.fn(() => true),
    generateOcSelfie: vi.fn(
      opts.generateOcSelfie ??
        (async () => ({
          ok: true,
          buffer: Buffer.from('fake-png-bytes'),
          record: {
            id: 42,
            guildId: 'g1',
            channelId: 'vc1',
            userId: 'u1',
            prompt: 'test prompt',
            negativePrompt: 'test uc',
            model: 'nai/nai-diffusion-5-full',
            aspectRatio: '2:3',
            width: 832,
            height: 1216,
            seed: 123,
            steps: 23,
            scale: 5,
            cfgRescale: 0,
            spoiler: true,
            latencyMs: 1200,
            createdAt: Date.now(),
          },
        })),
    ),
  };

  let musicService: MusicService | undefined;
  if (opts.withMusic) {
    const musicBridge: VoiceBridge = {
      async connect(_params, callbacks) {
        return {
          playStream() {
            callbacks.onPlaying();
          },
          pause() {
            return true;
          },
          unpause() {
            return true;
          },
          stop() {
            callbacks.onIdle();
          },
          destroy() {
            // noop
          },
        };
      },
    };
    const resolver: MusicTrackResolver = {
      async searchVideos() {
        return [];
      },
      async fetchVideoMeta(ref) {
        return {
          bvid: ref.bvid ?? 'BV1TEST00001',
          aid: 1,
          cid: 101,
          page: 1,
          title: '晴天',
          artist: '周杰伦',
          durationSec: 269,
          coverUrl: 'https://i0.hdslb.com/cover.jpg',
          pageUrl: 'https://www.bilibili.com/video/BV1TEST00001',
        };
      },
      async resolveInput(raw) {
        return {
          bvid: 'BV1TEST00001',
          aid: 1,
          cid: 101,
          page: 1,
          title: raw,
          artist: '周杰伦',
          durationSec: 269,
          coverUrl: 'https://i0.hdslb.com/cover.jpg',
          pageUrl: 'https://www.bilibili.com/video/BV1TEST00001',
        };
      },
      async resolveAudioStream() {
        return {
          url: 'https://cdn.example.invalid/audio.m4s',
          backupUrls: [],
          headers: { Referer: 'https://www.bilibili.com/' },
          qualityId: 30280,
          qualityLabel: '192K',
          bandwidth: 192000,
          durationSec: 269,
        };
      },
    };
    musicService = new MusicService(resolver, { voiceBridge: musicBridge });
  }

  const quotaTracker = new DailyTtsQuotaTracker('Asia/Shanghai', () => nowMs);
  const service = new VoiceChatService({
    enabled: opts.enabled ?? true,
    configStore,
    sttClient,
    fishTtsClient,
    guildVoiceManager,
    guildConfigRepo,
    aiService,
    imageService,
    musicService,
    timezone: 'Asia/Shanghai',
    quotaTracker,
    nowFn: () => nowMs,
    createReceiverPipeline,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  });

  const sentMessages: Array<string | MessageCreateOptions> = [];
  let fetchedMessagesList: VoiceTextMessageLike[] = [...(opts.fetchedMessages ?? [])];
  const membersMap = new Map<string, VoiceMemberLike>();
  const initialHumans = opts.humanMembers ?? [makeMember('u1', '用户甲', { isAdmin: true })];
  for (const m of initialHumans) {
    membersMap.set(m.id, m);
  }
  membersMap.set('bot1', makeMember('bot1', 'Bot', { bot: true }));

  const voiceChannel: VoiceChannelLike = {
    id: 'vc1',
    name: '语音聊天室',
    bitrate: 384_000,
    members: membersMap,
    isSendable: () => true,
    send: vi.fn(async (payload: string | MessageCreateOptions) => {
      if (opts.onBeforeSend) {
        await opts.onBeforeSend(payload);
      }
      sentMessages.push(payload);
      return { id: `sent-${sentMessages.length}` };
    }),
    messages: {
      fetch: vi.fn(async () => new Map(fetchedMessagesList.map((m) => [m.id, m]))),
    },
  };

  const guild: VoiceGuildLike = {
    id: 'g1',
    members: {
      cache: membersMap,
    },
  };

  const joinDefault = async () =>
    service.joinChannel({
      guildId: 'g1',
      guild,
      voiceChannel,
      botUserId: 'bot1',
      adapterCreator: (() => ({})) as unknown as DiscordGatewayAdapterCreator,
    });

  const triggerUtterance = async (event: UtteranceAudioEvent): Promise<void> => {
    if (!receiverCallbacks) throw new Error('receiverPipeline not started');
    receiverCallbacks.onUtterance(event);
    // Allow microtasks / async pipeline to settle
    await new Promise((r) => setTimeout(r, 15));
  };

  const triggerSpeechProgress = (userId: string, continuousMs: number): void => {
    if (!receiverCallbacks) throw new Error('receiverPipeline not started');
    receiverCallbacks.onContinuousSpeechProgress(userId, continuousMs);
  };

  return {
    service,
    guildConfigRepo,
    sttClient,
    sttCalls,
    setSttQueue: (items: SttTranscribeResult[]) => {
      sttQueue = [...items];
    },
    fishTtsClient,
    ttsTurns,
    guildVoiceManager,
    playTtsSpy,
    stopTtsSpy,
    releaseLeaseSpy,
    setLeasePlaying: (playing: boolean) => {
      leasePlaying = playing;
    },
    emitTtsIdle: () => {
      leasePlaying = false;
      leaseCallbacks?.onTtsIdle();
    },
    emitDisconnected: () => {
      leasePlaying = false;
      leaseCallbacks?.onDisconnected();
    },
    receiverStartSpy,
    receiverResetBargeInSpy,
    receiverDisposeSpy,
    aiService,
    aiCalls,
    imageService,
    musicService,
    voiceChannel,
    guild,
    membersMap,
    sentMessages,
    setFetchedMessages: (msgs: VoiceTextMessageLike[]) => {
      fetchedMessagesList = [...msgs];
    },
    joinDefault,
    triggerUtterance,
    triggerSpeechProgress,
    advanceNow,
    quotaTracker,
  };
}

describe('VoiceChatService orchestrator', () => {
  it('enforces VOICE_CHAT_ENABLED, config file presence, and Fish API key gating', async () => {
    const disabled = createHarness({ enabled: false });
    expect(disabled.service.isConfigured()).toBe(false);
    const res1 = await disabled.joinDefault();
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.errorCode).toBe('not_configured');

    const noCfg = createHarness({ missingConfigFile: true });
    expect(noCfg.service.isConfigured()).toBe(false);

    const noFish = createHarness({ fishConfigured: false });
    expect(noFish.service.isConfigured()).toBe(false);
  });

  it('supports 1v1 hands-free Galgame dubbing, immediate text post, and 500ms VAD barge-in', async () => {
    const h = createHarness();
    const joinRes = await h.joinDefault();
    expect(joinRes.ok).toBe(true);
    expect(h.receiverStartSpy).toHaveBeenCalledOnce();

    h.setSttQueue([
      {
        ok: true,
        text: '今晚去打却魂吗？',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.2,
        inferenceMs: 40,
      },
    ]);

    await h.triggerUtterance(makeUtterance('u1'));

    // Hotword regex replaced 却魂 -> 雀魂 before reaching AI
    expect(h.aiCalls).toHaveLength(1);
    expect(h.aiCalls[0]?.userContent).toBe('今晚去打雀魂吗？');
    expect(h.aiCalls[0]?.voiceMode?.enabled).toBe(true);
    expect(h.aiCalls[0]?.voiceMode?.styleHint).toContain('「」');

    // Silent user voice transcript echo posted first, followed by full Galgame prose
    expect(h.sentMessages).toHaveLength(2);
    const echoPost = h.sentMessages[0] as MessageCreateOptions;
    expect(echoPost.content).toBe('🎙️ <@u1>：今晚去打雀魂吗？');
    expect(echoPost.allowedMentions).toEqual({ parse: [] });
    const replyPost = h.sentMessages[1];
    expect(typeof replyPost === 'object' ? replyPost.content : replyPost).toContain('*微微挑眉*');

    // Fish TTS spoke ONLY dialogue inside 「」 (narration excluded!) and played after firstAudioReady
    expect(h.ttsTurns).toHaveLength(1);
    expect(h.ttsTurns[0]?.sentences).toEqual(['哼，听到你说话啦！']);
    expect(h.ttsTurns[0]?.ended).toBe(true);
    expect(h.playTtsSpy).toHaveBeenCalledOnce();

    // 1v1 VAD barge-in: 480ms does NOT interrupt, 500ms DOES interrupt
    h.setLeasePlaying(true);
    h.triggerSpeechProgress('u1', 480);
    expect(h.stopTtsSpy).not.toHaveBeenCalled();

    h.triggerSpeechProgress('u1', 500);
    expect(h.stopTtsSpy).toHaveBeenCalledOnce();
    expect(h.ttsTurns[0]?.aborted).toBe(true);
  });

  it('handles multi-user silent rolling buffer, wake word, 25s active-speaker hot window, 600ms VAD & any-user stop/wake barge-in', async () => {
    const h = createHarness({
      humanMembers: [
        makeMember('u1', '用户甲', { isAdmin: true }),
        makeMember('u2', '用户乙', { isAdmin: false }),
      ],
    });
    const joinRes = await h.joinDefault();
    expect(joinRes.ok).toBe(true);
    if (joinRes.ok) {
      expect(joinRes.snapshot.humanCount).toBe(2);
      expect(joinRes.snapshot.triggerMode).toBe('multi_wake_word');
    }

    // 1. User B speaks casually without wake word -> buffered silently, NO AI call
    h.setSttQueue([
      {
        ok: true,
        text: '我刚在却魂里连吃三个四位',
        language: 'zh',
        emotion: 'SAD',
        event: 'Speech',
        durationSec: 1.5,
        inferenceMs: 38,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2', { endedAtMs: 1_700_000_000_000 }));
    expect(h.aiCalls).toHaveLength(0);
    expect(h.service.getSessionSnapshot('g1')?.rollingTranscriptCount).toBe(1);

    // 2. User A wakes bot -> AI receives User B's buffered transcript in channelWindow!
    h.advanceNow(3000);
    h.setSttQueue([
      {
        ok: true,
        text: '小住手，快安慰一下他吧',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.4,
        inferenceMs: 42,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u1', { endedAtMs: 1_700_000_003_000 }));
    expect(h.aiCalls).toHaveLength(1);
    expect(h.aiCalls[0]?.userContent).toBe('快安慰一下他吧');
    expect(
      h.aiCalls[0]?.channelWindow?.some((m) => m.authorId === 'u2' && m.content.includes('雀魂')),
    ).toBe(true);

    // Finish TTS playback so hot window refreshes cleanly
    h.emitTtsIdle();

    // 3. Within 25s hot window: User B (non-active speaker) stays silent; User A (active speaker) triggers hands-free!
    h.advanceNow(5000);
    h.setSttQueue([
      {
        ok: true,
        text: '哈哈我只是路过插一句',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2', { endedAtMs: 1_700_000_008_000 }));
    expect(h.aiCalls).toHaveLength(1);

    h.advanceNow(2000);
    h.setSttQueue([
      {
        ok: true,
        text: '那下一把要不要换个运势',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.1,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u1', { endedAtMs: 1_700_000_010_000 }));
    expect(h.aiCalls).toHaveLength(2);

    // 4. Multi-user VAD barge-in: during TTS playback, other user u2 >= 600ms does NOT interrupt;
    // active speaker u1 at 580ms does NOT interrupt; active speaker u1 at 600ms DOES interrupt!
    h.setLeasePlaying(true);
    h.triggerSpeechProgress('u2', 800);
    expect(h.stopTtsSpy).not.toHaveBeenCalled();

    h.triggerSpeechProgress('u1', 580);
    expect(h.stopTtsSpy).not.toHaveBeenCalled();

    h.triggerSpeechProgress('u1', 600);
    expect(h.stopTtsSpy).toHaveBeenCalledTimes(1);

    // 5. Any-user stop phrase ("闭嘴") from non-active user u2 interrupts TTS!
    h.setLeasePlaying(true);
    h.setSttQueue([
      {
        ok: true,
        text: '闭嘴',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 0.5,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.stopTtsSpy).toHaveBeenCalledTimes(2);
    expect(h.aiCalls).toHaveLength(2);

    // 6. Any-user wake phrase from u2 during TTS interrupts TTS AND switches activeTurnSpeakerId to u2!
    h.setLeasePlaying(true);
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，该我说话了',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.stopTtsSpy).toHaveBeenCalledTimes(3);
    expect(h.aiCalls).toHaveLength(3);
    expect(h.service.getSessionSnapshot('g1')?.activeTurnSpeakerId).toBe('u2');

    // 7. After hot window expires (>25s), u2 without wake word no longer triggers
    h.emitTtsIdle();
    h.advanceNow(26_000);
    h.setSttQueue([
      {
        ok: true,
        text: '热窗口过期后的闲聊',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.aiCalls).toHaveLength(3);
  });

  it('routes spoken music intent to MusicService and keeps voice chat alive on spoken music stop', async () => {
    const h = createHarness({
      withMusic: true,
      humanMembers: [
        makeMember('u1', '管理员', { isAdmin: true }),
        makeMember('u2', '普通群友', { isAdmin: false }),
      ],
    });
    await h.joinDefault();

    // Non-admin says wake + music request -> MusicService.enqueueByQuery runs, AI is NOT called
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，放首晴天。',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.2,
        inferenceMs: 35,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.aiCalls).toHaveLength(0);
    expect(h.musicService?.getSnapshot('g1')?.current?.title).toBe('晴天');
    expect(h.ttsTurns).toHaveLength(1);
    expect(h.ttsTurns[0]?.sentences[0]).toContain('晴天');

    // Spoken "停止播放" stops music ONLY — voice chat stays connected!
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，停止播放',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.musicService?.getSnapshot('g1')).toBeNull();
    expect(h.service.hasActiveSession('g1')).toBe(true);

    // Non-admin spoken leave ("退出语音") is ignored when allowNonAdminVoiceLeave=false
    h.setSttQueue([
      {
        ok: true,
        text: '退出语音',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 0.9,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u2'));
    expect(h.service.hasActiveSession('g1')).toBe(true);

    // Admin spoken leave ("退出语音") leaves VC and releases lease
    h.setSttQueue([
      {
        ok: true,
        text: '退出语音',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 0.9,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u1'));
    expect(h.service.hasActiveSession('g1')).toBe(false);
    expect(h.releaseLeaseSpy).toHaveBeenCalledOnce();
  });

  it('posts Galgame text immediately and sends async OC selfie with spoiler without blocking voice turn', async () => {
    const selfieDeferred = createDeferred<Awaited<ReturnType<ImageService['generateOcSelfie']>>>();
    const h = createHarness({
      aiGenerateReply: async (input) => {
        const reply = '*比了个耶*「喏，拍给你看！」';
        input.voiceMode?.onCleanTextDelta?.(reply);
        return {
          ok: true,
          replyText: reply,
          spokenReplySourceText: reply,
          chunks: [reply],
          allowedMentionUserIds: [],
          storedMemoryCount: 0,
          selfiePrompt: {
            prompt: '1girl, solo, peace sign',
            negativePrompt: 'lowres',
            aspectRatio: '2:3',
            steps: 23,
            scale: 5,
            cfgRescale: 0,
            spoiler: true,
          },
          model: 'paid/gemini-4-argon',
          attempts: 1,
          usage: {
            promptTokens: 50,
            completionTokens: 20,
            totalTokens: 70,
            estimated: false,
            costUsd: 0,
            latencyMs: 100,
          },
        };
      },
      generateOcSelfie: () => selfieDeferred.promise,
    });
    await h.joinDefault();

    h.setSttQueue([
      {
        ok: true,
        text: '拍张照看看',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 0.9,
        inferenceMs: 30,
      },
    ]);

    await h.triggerUtterance(makeUtterance('u1'));

    // Silent user echo & Galgame text & TTS already dispatched BEFORE selfie finishes!
    expect(h.sentMessages).toHaveLength(2);
    expect((h.sentMessages[0] as MessageCreateOptions).content).toBe('🎙️ <@u1>：拍张照看看');
    expect(h.playTtsSpy).toHaveBeenCalledOnce();
    expect(h.imageService.generateOcSelfie).toHaveBeenCalledOnce();

    // Now resolve async selfie and verify spoiler attachment arrives in VC text chat
    selfieDeferred.resolve({
      ok: true,
      buffer: Buffer.from('fake-png-bytes'),
      record: {
        id: 88,
        guildId: 'g1',
        channelId: 'vc1',
        userId: 'u1',
        prompt: '1girl',
        negativePrompt: 'lowres',
        model: 'nai/nai-diffusion-5-full',
        aspectRatio: '2:3',
        width: 832,
        height: 1216,
        seed: 7,
        steps: 23,
        scale: 5,
        cfgRescale: 0,
        spoiler: true,
        latencyMs: 1100,
        createdAt: Date.now(),
      },
    });
    await new Promise((r) => setTimeout(r, 15));

    expect(h.sentMessages).toHaveLength(3);
    const selfieMsg = h.sentMessages[2] as MessageCreateOptions;
    expect(selfieMsg.embeds).toBeUndefined();
    const files = selfieMsg.files as AttachmentBuilder[];
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('SPOILER_oc-selfie-88.png');
  });

  it('aborts partial TTS on onStreamReset and enforces daily TTS soft cap gracefully', async () => {
    const h = createHarness({
      configOverrides: { dailyCharSoftLimit: 12 },
      aiGenerateReply: async (input) => {
        // Simulate first attempt emitting a chunk, then resetting for retry, then armored final reply
        input.voiceMode?.onCleanTextDelta?.('「第一句试探文本！」');
        input.voiceMode?.onStreamReset?.();
        return {
          ok: true,
          replyText: '*轻哼一声*「最终重试通过的合法台词！」',
          spokenReplySourceText: '*轻哼一声*「最终重试通过的合法台词！」',
          chunks: ['*轻哼一声*「最终重试通过的合法台词！」'],
          allowedMentionUserIds: [],
          storedMemoryCount: 0,
          model: 'paid/gemini-4-argon',
          attempts: 2,
          usage: {
            promptTokens: 50,
            completionTokens: 20,
            totalTokens: 70,
            estimated: false,
            costUsd: 0,
            latencyMs: 150,
          },
        };
      },
    });
    await h.joinDefault();

    await h.triggerUtterance(makeUtterance('u1'));

    // First TTS turn was aborted on onStreamReset
    expect(h.ttsTurns[0]?.aborted).toBe(true);
    // Second sentence exceeded remaining soft limit (12 chars), so no second TTS stream played and soft cap notice posted
    expect(h.ttsTurns).toHaveLength(1);
    expect(
      h.sentMessages.some((m) =>
        (typeof m === 'string' ? m : m.content ?? '').includes('语音合成字符已达软上限'),
      ),
    ).toBe(true);
  });

  it('auto-leaves after 60s empty channel and 10min idle timers, and cleans up on forced disconnect', async () => {
    vi.useFakeTimers();
    const h = createHarness({
      configOverrides: {
        emptyChannelAutoLeaveSec: 60,
        idleAutoLeaveSec: 600,
      },
    });

    await h.joinDefault();
    expect(h.service.hasActiveSession('g1')).toBe(true);

    // Channel becomes empty -> stays connected at 59s, auto-leaves at 60s
    h.service.handleVoiceStateUpdate('g1', 'vc1', 0, h.voiceChannel);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(h.service.hasActiveSession('g1')).toBe(true);

    // Someone joins back before 60s -> cancels empty timer!
    h.service.handleVoiceStateUpdate('g1', 'vc1', 1, h.voiceChannel);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.service.hasActiveSession('g1')).toBe(true);

    // Idle auto-leave after 600s total (already elapsed 64s, advance remaining 540s)
    await vi.advanceTimersByTimeAsync(540_000);
    expect(h.service.hasActiveSession('g1')).toBe(false);
    expect(h.receiverDisposeSpy).toHaveBeenCalledTimes(1);

    // Re-join and verify empty channel 60s auto-leave fires cleanly
    await h.joinDefault();
    expect(h.service.hasActiveSession('g1')).toBe(true);
    h.service.handleVoiceStateUpdate('g1', 'vc1', 0, h.voiceChannel);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.service.hasActiveSession('g1')).toBe(false);

    // Re-join and verify forced disconnect cleans up immediately
    await h.joinDefault();
    expect(h.service.hasActiveSession('g1')).toBe(true);
    h.service.handleVoiceStateUpdate('g1', null, 0, null);
    expect(h.service.hasActiveSession('g1')).toBe(false);
  });

  it('cleanly aborts overlapping Turn 1 on multi-user hot-window follow-up without dropping Turn 2 TTS', async () => {
    const turn1Deferred = createDeferred<GenerateAiReplyResult>();
    const turn1Signals: AbortSignal[] = [];
    let callIdx = 0;

    const h = createHarness({
      autoResolveFirstAudio: false,
      humanMembers: [
        makeMember('u1', '用户甲', { isAdmin: true }),
        makeMember('u2', '用户乙', { isAdmin: false }),
      ],
      aiGenerateReply: async (input) => {
        callIdx++;
        if (callIdx === 1) {
          if (input.abortSignal) turn1Signals.push(input.abortSignal);
          // Turn 1 emits an early streaming sentence and starts TTS, then stays in-flight
          input.voiceMode?.onCleanTextDelta?.('「第一轮正在说很长的话！」');
          return turn1Deferred.promise;
        }
        const reply2 = '「第二轮热窗口追问的回复！」';
        input.voiceMode?.onCleanTextDelta?.(reply2);
        return {
          ok: true,
          replyText: reply2,
          spokenReplySourceText: reply2,
          chunks: [reply2],
          allowedMentionUserIds: [],
          storedMemoryCount: 0,
          model: 'paid/gemini-4-argon',
          attempts: 1,
          usage: {
            promptTokens: 30,
            completionTokens: 15,
            totalTokens: 45,
            estimated: false,
            costUsd: 0,
            latencyMs: 80,
          },
        };
      },
    });
    await h.joinDefault();

    // Turn 1: u1 wakes bot in multi-user mode; TTS starts playing while LLM is still streaming
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，给我讲个长故事',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.2,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u1', { endedAtMs: 1_700_000_000_000 }));
    expect(h.ttsTurns).toHaveLength(1);
    h.ttsTurns[0]!.resolveFirstAudio(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(h.playTtsSpy).toHaveBeenCalledTimes(1);

    // Turn 2: short hot-window follow-up from active speaker u1 (no wake word, no 600ms VAD barge-in)
    h.advanceNow(2000);
    h.setSttQueue([
      {
        ok: true,
        text: '换个短一点的笑话吧',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 0.9,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance('u1', { endedAtMs: 1_700_000_002_000 }));

    // Turn 1 LLM signal and Turn 1 TTS stream MUST have been aborted before Turn 2 started
    expect(turn1Signals[0]?.aborted).toBe(true);
    expect(h.ttsTurns[0]?.aborted).toBe(true);
    expect(h.stopTtsSpy).toHaveBeenCalledTimes(1);
    expect(h.ttsTurns).toHaveLength(2);

    // Even if a stale onTtsIdle fires while Turn 2 is awaiting firstAudioReady, Turn 2 TTS MUST NOT be dropped!
    h.emitTtsIdle();
    h.ttsTurns[1]!.resolveFirstAudio(true);
    await new Promise((r) => setTimeout(r, 15));

    expect(h.ttsTurns[1]?.aborted).toBe(false);
    expect(h.ttsTurns[1]?.sentences).toEqual(['第二轮热窗口追问的回复！']);
    expect(h.playTtsSpy).toHaveBeenCalledTimes(2);

    // Cleanly settle Turn 1 deferred
    turn1Deferred.resolve({
      ok: false,
      errorCode: 'aborted',
      errorMessage: 'aborted',
    });
  });

  it('forwards cfg.llm.modelOverride in voiceMode and exposes it in guild status and session snapshot', async () => {
    const withOverride = createHarness({
      configOverrides: { llmModelOverride: 'paid/gemini-voice-fast' },
    });
    const joinRes = await withOverride.joinDefault();
    expect(joinRes.ok).toBe(true);
    if (joinRes.ok) {
      expect(joinRes.snapshot.llmModelOverride).toBe('paid/gemini-voice-fast');
    }

    const statusWithOverride = await withOverride.service.getGuildStatus('g1');
    expect(statusWithOverride.llmModelOverride).toBe('paid/gemini-voice-fast');

    withOverride.setSttQueue([
      {
        ok: true,
        text: '测试语音模型切换',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await withOverride.triggerUtterance(makeUtterance('u1'));
    expect(withOverride.aiCalls).toHaveLength(1);
    expect(withOverride.aiCalls[0]?.voiceMode?.modelOverride).toBe('paid/gemini-voice-fast');

    // Without override (null), voiceMode.modelOverride is omitted and status reports null
    const withoutOverride = createHarness({
      configOverrides: { llmModelOverride: null },
    });
    const joinDefaultRes = await withoutOverride.joinDefault();
    expect(joinDefaultRes.ok).toBe(true);
    if (joinDefaultRes.ok) {
      expect(joinDefaultRes.snapshot.llmModelOverride).toBeNull();
    }
    const statusDefault = await withoutOverride.service.getGuildStatus('g1');
    expect(statusDefault.llmModelOverride).toBeNull();

    withoutOverride.setSttQueue([
      {
        ok: true,
        text: '默认语音模型测试',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await withoutOverride.triggerUtterance(makeUtterance('u1'));
    expect(withoutOverride.aiCalls).toHaveLength(1);
    expect(withoutOverride.aiCalls[0]?.voiceMode?.modelOverride).toBeUndefined();
  });

  it('echoes engaged voice turns silently BEFORE bot replies with zero current-turn duplication, and skips echo when disabled or on silent multi-user chatter', async () => {
    const events: string[] = [];
    const uid1 = '100000000000000001';
    const uid2 = '100000000000000002';

    const h = createHarness({
      withMusic: true,
      humanMembers: [
        makeMember(uid1, '用户甲', { isAdmin: true }),
        makeMember(uid2, '用户乙', { isAdmin: false }),
      ],
      onBeforeSend: async (payload) => {
        const content = typeof payload === 'string' ? payload : payload.content ?? '';
        if (content.startsWith('🎙️')) {
          events.push('echo:start');
          // Simulate Discord REST latency on echo send to prove reply waits for echo completion
          await new Promise((r) => setTimeout(r, 25));
          events.push('echo:done');
        } else if (content) {
          events.push(`bot_post:${content.slice(0, 8)}`);
        } else {
          events.push('bot_post:embed');
        }
      },
      aiGenerateReply: async (input) => {
        events.push('ai:start');
        const reply = '*歪了歪头*「嗯，收到啦！」';
        input.voiceMode?.onCleanTextDelta?.(reply);
        return {
          ok: true,
          replyText: reply,
          spokenReplySourceText: reply,
          chunks: [reply],
          allowedMentionUserIds: [],
          storedMemoryCount: 0,
          model: 'paid/gemini-4-argon',
          attempts: 1,
          usage: {
            promptTokens: 30,
            completionTokens: 15,
            totalTokens: 45,
            estimated: false,
            costUsd: 0,
            latencyMs: 50,
          },
        };
      },
    });
    await h.joinDefault();

    // 1. Multi-user silent background chatter (!inHotWindow) -> MUST NOT echo to VC text chat
    h.setSttQueue([
      {
        ok: true,
        text: '旁边的路人甲闲聊一句',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid2, { endedAtMs: 1_700_000_000_000 }));
    expect(h.aiCalls).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);

    // 2. Engaged wake turn -> fetch runs BEFORE echo, echo starts in parallel with AI, reply waits for echo
    h.advanceNow(2000);
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，今天打却魂吗？',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.2,
        inferenceMs: 30,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid1, { endedAtMs: 1_700_000_002_000 }));
    await new Promise((r) => setTimeout(r, 35));

    expect(h.aiCalls).toHaveLength(1);
    // Current turn MUST NOT be duplicated inside channelWindow
    expect(
      h.aiCalls[0]?.channelWindow?.some((m) => m.content.includes('今天打雀魂吗')),
    ).toBe(false);
    // Silent background chatter from uid2 IS still preserved in channelWindow
    expect(
      h.aiCalls[0]?.channelWindow?.some((m) => m.authorId === uid2 && m.content === '旁边的路人甲闲聊一句'),
    ).toBe(true);
    // Strict ordering: ai:start kicked off BEFORE echo finishes, and bot reply sent STRICTLY AFTER echo:done
    expect(events.indexOf('ai:start')).toBeLessThan(events.indexOf('echo:done'));
    expect(events.indexOf('echo:done')).toBeLessThan(events.indexOf('bot_post:*歪了歪头*「嗯'));

    expect(h.sentMessages).toHaveLength(2);
    expect(h.sentMessages[0]).toEqual({
      content: `🎙️ <@${uid1}>：小助手，今天打雀魂吗？`,
      allowedMentions: { parse: [] },
    });
    expect((h.sentMessages[1] as MessageCreateOptions).content).toBe('*歪了歪头*「嗯，收到啦！」');

    // 3. Spoken music intent ALSO echoes silently BEFORE the music card
    h.advanceNow(2000);
    h.setSttQueue([
      {
        ok: true,
        text: '小助手，放首晴天。',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.1,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid1, { endedAtMs: 1_700_000_004_000 }));
    await new Promise((r) => setTimeout(r, 35));

    expect(h.sentMessages).toHaveLength(4);
    expect(h.sentMessages[2]).toEqual({
      content: `🎙️ <@${uid1}>：小助手，放首晴天。`,
      allowedMentions: { parse: [] },
    });
    const musicCardMsg = h.sentMessages[3] as MessageCreateOptions;
    expect(musicCardMsg.embeds).toHaveLength(1);
    expect(events.lastIndexOf('echo:done')).toBeLessThan(events.lastIndexOf('bot_post:embed'));

    // 4. echoUserTranscriptToTextChat: false disables user echo completely
    const disabledEcho = createHarness({
      configOverrides: { echoUserTranscriptToTextChat: false },
    });
    await disabledEcho.joinDefault();
    disabledEcho.setSttQueue([
      {
        ok: true,
        text: '关闭回显测试',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await disabledEcho.triggerUtterance(makeUtterance('u1'));
    expect(disabledEcho.sentMessages).toHaveLength(1);
    expect((disabledEcho.sentMessages[0] as MessageCreateOptions).content).toContain('*微微挑眉*');
  });

  it('reconstructs echoed user transcripts on leave/rejoin, drops leading orphan bot replies & system notices, and deduplicates against rollingTranscripts', async () => {
    const uid1 = '100000000000000001';
    const uid2 = '100000000000000002';
    const member1 = makeMember(uid1, '用户甲', { isAdmin: true });
    const member2 = makeMember(uid2, '用户乙', { isAdmin: false });

    const fetchedOnRejoin: VoiceTextMessageLike[] = [
      {
        id: 'old-orphan-bot',
        content: '*轻哼一声*「这是修复前遗留的孤立机器人回复」',
        createdTimestamp: 1_700_000_001_000,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
      {
        id: 'sys-leave-msg',
        content: '🔇 语音频道里已经没人啦，我先退房休息咯~',
        createdTimestamp: 1_700_000_002_000,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
      {
        id: 'echo-prev-1',
        content: `🎙️ <@${uid1}>：上一句提到 <@${uid2}> 了吗`,
        createdTimestamp: 1_700_000_003_000,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
        mentions: {
          members: new Map([
            [uid1, { displayName: '用户甲' }],
            [uid2, { displayName: '用户乙' }],
          ]),
        },
      },
      {
        id: 'bot-reply-1',
        content: '*微微挑眉*「提到了呀！」',
        createdTimestamp: 1_700_000_004_000,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
      {
        id: 'sys-idle-msg',
        content: '💤 语音频道好久没动静啦，我先退房休息，想聊随时再叫我哦~',
        createdTimestamp: 1_700_000_005_000,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
    ];

    const h = createHarness({
      humanMembers: [member1],
      fetchedMessages: fetchedOnRejoin,
    });
    // Ensure guild cache has member2 even though only member1 is currently in VC
    h.membersMap.set(uid2, member2);
    // Simulate solo VC with only uid1 (keep member2 in guild cache separately)
    const soloMembers = new Map<string, VoiceMemberLike>([
      [uid1, member1],
      ['bot1', makeMember('bot1', 'Bot', { bot: true })],
    ]);
    Object.defineProperty(h.voiceChannel, 'members', { value: soloMembers });

    await h.joinDefault();

    // Fresh session after leave/rejoin has empty rollingTranscripts
    expect(h.service.getSessionSnapshot('g1')?.rollingTranscriptCount).toBe(0);

    // Turn 1 after rejoin
    h.advanceNow(10_000);
    h.setSttQueue([
      {
        ok: true,
        text: '那我们继续聊吧',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid1, { endedAtMs: 1_700_000_010_000 }));

    expect(h.aiCalls).toHaveLength(1);
    expect(h.aiCalls[0]?.channelWindow).toEqual([
      {
        id: 'echo-prev-1',
        authorId: uid1,
        authorName: '用户甲',
        isBot: false,
        content: '上一句提到 @用户乙 了吗',
        createdTimestamp: 1_700_000_003_000,
      },
      {
        id: 'bot-reply-1',
        authorId: 'bot1',
        authorName: '白虎姬',
        isBot: true,
        content: '*微微挑眉*「提到了呀！」',
        createdTimestamp: 1_700_000_004_000,
        hasImages: false,
        hasEmbeds: false,
      },
    ]);

    // Turn 2: Discord VC text chat now includes Turn 1's echoed message ('sent-1') and bot reply ('sent-2').
    // Verify in-memory rollingTranscript for Turn 1 is deduplicated cleanly (exact discordMessageId match)!
    h.setFetchedMessages([
      ...fetchedOnRejoin,
      {
        id: 'sent-1',
        content: `🎙️ <@${uid1}>：那我们继续聊吧`,
        createdTimestamp: 1_700_000_010_100,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
      {
        id: 'sent-2',
        content: '*微微挑眉*「哼，听到你说话啦！」',
        createdTimestamp: 1_700_000_010_500,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
    ]);

    h.advanceNow(5_000);
    h.setSttQueue([
      {
        ok: true,
        text: '第三句验证去重',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid1, { endedAtMs: 1_700_000_015_000 }));

    expect(h.aiCalls).toHaveLength(2);
    const turn2Window = h.aiCalls[1]?.channelWindow ?? [];
    const matchingTurn1 = turn2Window.filter((m) => m.content === '那我们继续聊吧');
    expect(matchingTurn1).toHaveLength(1);
    expect(matchingTurn1[0]?.authorId).toBe(uid1);
    expect(matchingTurn1[0]?.isBot).toBe(false);

    // Also verify timestamp+author+content fallback dedup when fetched message ID differs from recorded discordMessageId
    h.setFetchedMessages([
      {
        id: 'external-id-different-from-sent-3',
        content: `🎙️ <@${uid1}>：第三句验证去重`,
        createdTimestamp: 1_700_000_015_200,
        author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
      },
    ]);
    h.advanceNow(4_000);
    h.setSttQueue([
      {
        ok: true,
        text: '第四句验证时间窗去重',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await h.triggerUtterance(makeUtterance(uid1, { endedAtMs: 1_700_000_019_000 }));
    expect(h.aiCalls).toHaveLength(3);
    const matchingTurn2 = (h.aiCalls[2]?.channelWindow ?? []).filter(
      (m) => m.content === '第三句验证去重',
    );
    expect(matchingTurn2).toHaveLength(1);

    // Edge case: VC text history has ONLY orphan bot replies + system notices (no human messages) -> empty window
    const hOnlyOrphans = createHarness({
      humanMembers: [makeMember(uid1, '用户甲', { isAdmin: true })],
      fetchedMessages: [
        {
          id: 'orphan-1',
          content: '旧孤立回复一',
          createdTimestamp: 1_700_000_001_000,
          author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
        },
        {
          id: 'orphan-2',
          content: '🔇 语音频道里已经没人啦，我先退房休息咯~',
          createdTimestamp: 1_700_000_002_000,
          author: { id: 'bot1', bot: true, username: 'bot', displayName: '白虎姬' },
        },
      ],
    });
    await hOnlyOrphans.joinDefault();
    hOnlyOrphans.setSttQueue([
      {
        ok: true,
        text: '你好呀',
        language: 'zh',
        emotion: 'NEUTRAL',
        event: 'Speech',
        durationSec: 1.0,
        inferenceMs: 25,
      },
    ]);
    await hOnlyOrphans.triggerUtterance(makeUtterance(uid1));
    expect(hOnlyOrphans.aiCalls).toHaveLength(1);
    expect(hOnlyOrphans.aiCalls[0]?.channelWindow).toEqual([]);
  });
});
