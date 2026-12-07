import {
  AttachmentBuilder,
  type MessageCreateOptions,
} from 'discord.js';
import type { DiscordGatewayAdapterCreator } from '@discordjs/voice';
import type { GuildConfigRepo } from '../../db/repositories/guildConfigRepo.js';
import { buildMusicNowPlayingCard, buildMusicQueueEmbed } from '../../ui/musicCardBuilder.js';
import { isRecord } from '../../utils/common.js';
import { isBotSystemNoticeContent } from '../ai/aiHistoryAndVision.js';
import { resolveDiscordUserMentions } from '../aiRegex.js';
import type { AiService, RawContextMessage } from '../aiService.js';
import type { CompiledOcSelfiePrompt } from '../ai/selfie/selfieTypesAndDefaults.js';
import type { ImageService } from '../imageService.js';
import { parseChatMusicIntent } from '../music/musicIntentParser.js';
import type { MusicService } from '../music/musicService.js';
import { isMemberBotAdmin } from '../permissionService.js';
import {
  DailyTtsQuotaTracker,
  type FishTtsClient,
  type TtsTurnStreamHandle,
} from './fishTtsClient.js';
import {
  IncrementalDialogueExtractor,
} from './galgameDialogue.js';
import {
  GuildVoiceManager,
  isVoiceChannelConflictError,
  type VoiceChatLeaseHandle,
} from './guildVoiceManager.js';
import {
  applyHotwordCorrections,
  classifyVoiceControlAndWake,
} from './hotwordAndWake.js';
import {
  OpusReceiverPipeline,
  type OpusReceiverCallbacks,
  type OpusReceiverRuntimeConfig,
  type UtteranceAudioEvent,
  type VoiceReceiverLike,
} from './opusReceiverPipeline.js';
import type { SherpaSttClient } from './sherpaSttClient.js';
import type {
  VoiceChatConfigStore,
  VoiceChatRuntimeConfig,
} from './voiceConfigStore.js';

export interface VoiceMemberLike {
  readonly id: string;
  readonly displayName: string;
  readonly user: {
    readonly id: string;
    readonly bot: boolean;
    readonly username: string;
    readonly displayName?: string;
    displayAvatarURL?: () => string;
  };
  readonly permissions?: {
    has?: (permission: bigint) => boolean;
  } | null;
  readonly roles?: {
    readonly cache?: {
      keys?: () => Iterable<string>;
    };
  } | null;
}

export interface VoiceTextMessageLike {
  readonly id: string;
  readonly content: string;
  readonly createdTimestamp: number;
  readonly author: {
    readonly id: string;
    readonly bot: boolean;
    readonly username: string;
    readonly displayName?: string;
  };
  readonly member?: {
    readonly displayName: string;
  } | null;
  readonly attachments?: ReadonlyMap<
    string,
    { readonly url: string; readonly contentType?: string | null; readonly name?: string | null }
  >;
  readonly embeds?: readonly unknown[];
  readonly reference?: { readonly messageId?: string | null } | null;
  readonly mentions?: {
    readonly members?: ReadonlyMap<string, { readonly displayName: string }> | null;
    readonly users?: ReadonlyMap<
      string,
      {
        readonly id: string;
        readonly username: string;
        readonly displayName?: string;
        readonly bot?: boolean;
      }
    > | null;
  };
}

export interface VoiceTextChannelLike {
  readonly id: string;
  isSendable?: () => boolean;
  send?: (options: string | MessageCreateOptions) => Promise<unknown>;
  readonly messages?: {
    fetch: (options: { limit: number }) => Promise<ReadonlyMap<string, VoiceTextMessageLike>>;
  };
}

export interface VoiceChannelLike extends VoiceTextChannelLike {
  readonly name?: string;
  readonly bitrate?: number;
  readonly members: ReadonlyMap<string, VoiceMemberLike>;
}

export interface VoiceGuildLike {
  readonly id: string;
  readonly members: {
    readonly cache: ReadonlyMap<string, VoiceMemberLike>;
    fetch?: (userId: string) => Promise<VoiceMemberLike>;
  };
}

export interface OpusReceiverPipelineLike {
  start(): void;
  resetBargeInCounters(): void;
  dispose(): void;
}

export interface VoiceChatServiceDeps {
  readonly enabled: boolean;
  readonly configStore: VoiceChatConfigStore;
  readonly sttClient: SherpaSttClient;
  readonly fishTtsClient: FishTtsClient;
  readonly guildVoiceManager: GuildVoiceManager;
  readonly guildConfigRepo: GuildConfigRepo;
  readonly aiService: Pick<AiService, 'generateReply' | 'isConfigured'>;
  readonly imageService?: Pick<ImageService, 'generateOcSelfie' | 'isConfigured'>;
  readonly musicService?: MusicService;
  readonly timezone?: string;
  readonly quotaTracker?: DailyTtsQuotaTracker;
  readonly nowFn?: () => number;
  readonly createReceiverPipeline?: (
    receiver: VoiceReceiverLike,
    botUserId: string,
    getConfig: () => OpusReceiverRuntimeConfig | null,
    callbacks: OpusReceiverCallbacks,
  ) => OpusReceiverPipelineLike;
  readonly logger?: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string, err?: unknown) => void;
  };
}

export interface JoinVoiceChatParams {
  readonly guildId: string;
  readonly guild: VoiceGuildLike;
  readonly voiceChannel: VoiceChannelLike;
  readonly fallbackTextChannel?: VoiceTextChannelLike | null;
  readonly botUserId: string;
  readonly adapterCreator: DiscordGatewayAdapterCreator;
}

export interface VoiceChatSessionSnapshot {
  readonly guildId: string;
  readonly voiceChannelId: string;
  readonly humanCount: number;
  readonly triggerMode: 'solo_hands_free' | 'multi_wake_word';
  readonly hotWindowActive: boolean;
  readonly hotWindowRemainingSec: number;
  readonly activeTurnSpeakerId: string | null;
  readonly isTtsPlaying: boolean;
  readonly musicActive: boolean;
  readonly llmModelOverride: string | null;
  readonly ttsModel: string;
  readonly dailyTtsUsedChars: number;
  readonly dailyTtsSoftLimit: number;
  readonly rollingTranscriptCount: number;
  readonly connectedAtMs: number;
}

export type JoinVoiceChatResult =
  | {
      readonly ok: true;
      readonly alreadyInChannel: boolean;
      readonly snapshot: VoiceChatSessionSnapshot;
      readonly sttHealthy: boolean;
      readonly warning?: string;
    }
  | {
      readonly ok: false;
      readonly errorCode: 'not_configured' | 'different_voice_channel' | 'connect_failed';
      readonly errorMessage: string;
    };

export interface VoiceChatGuildStatus {
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly unconfiguredReason: string | null;
  readonly session: VoiceChatSessionSnapshot | null;
  readonly sttHealthy: boolean;
  readonly llmModelOverride: string | null;
  readonly ttsModel: string | null;
  readonly dailyTtsUsedChars: number;
  readonly dailyTtsSoftLimit: number;
  readonly hotWindowSec: number;
  readonly soloBargeInMs: number;
  readonly wakeWords: readonly string[];
  readonly musicActive: boolean;
}

interface RollingTranscriptEntry {
  readonly id: string;
  readonly userId: string;
  readonly userName: string;
  readonly text: string;
  readonly timestamp: number;
  discordMessageId?: string;
}

const VOICE_ECHO_TRANSCRIPT_RE = /^🎙️?\s*<@!?(\d+)>[：:]\s*([\s\S]+)$/u;
const VOICE_ECHO_DEDUP_WINDOW_MS = 15_000;

interface GuildVoiceChatSession {
  readonly guildId: string;
  voiceChannelId: string;
  guild: VoiceGuildLike;
  voiceChannel: VoiceChannelLike;
  fallbackTextChannel: VoiceTextChannelLike | null;
  readonly botUserId: string;
  readonly adapterCreator: DiscordGatewayAdapterCreator;
  readonly lease: VoiceChatLeaseHandle;
  readonly receiverPipeline: OpusReceiverPipelineLike;
  readonly sessionAbort: AbortController;
  readonly connectedAtMs: number;

  humanCount: number;
  activeTurnSpeakerId: string | null;
  hotWindowUntilMs: number;
  rollingTranscripts: RollingTranscriptEntry[];
  turnToken: number;
  activeTurnAbort: AbortController | null;
  activeTtsTurn: TtsTurnStreamHandle | null;
  activeTtsPlayingStream: TtsTurnStreamHandle | null;
  emptyChannelTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  disposed: boolean;
}

function countHumanMembers(members: ReadonlyMap<string, VoiceMemberLike>): number {
  let count = 0;
  for (const member of members.values()) {
    if (!member.user.bot) {
      count++;
    }
  }
  return count;
}

function defaultCreateReceiverPipeline(
  receiver: VoiceReceiverLike,
  botUserId: string,
  getConfig: () => OpusReceiverRuntimeConfig | null,
  callbacks: OpusReceiverCallbacks,
): OpusReceiverPipelineLike {
  return new OpusReceiverPipeline(receiver, botUserId, getConfig, callbacks);
}

export class VoiceChatService {
  private readonly enabled: boolean;
  private readonly configStore: VoiceChatConfigStore;
  private readonly sttClient: SherpaSttClient;
  private readonly fishTtsClient: FishTtsClient;
  private readonly guildVoiceManager: GuildVoiceManager;
  private readonly guildConfigRepo: GuildConfigRepo;
  private readonly aiService: Pick<AiService, 'generateReply' | 'isConfigured'>;
  private readonly imageService?: Pick<ImageService, 'generateOcSelfie' | 'isConfigured'>;
  private readonly musicService?: MusicService;
  private readonly quotaTracker: DailyTtsQuotaTracker;
  private readonly nowFn: () => number;
  private readonly createReceiverPipeline: (
    receiver: VoiceReceiverLike,
    botUserId: string,
    getConfig: () => OpusReceiverRuntimeConfig | null,
    callbacks: OpusReceiverCallbacks,
  ) => OpusReceiverPipelineLike;
  private readonly logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string, err?: unknown) => void;
  };
  private readonly sessions = new Map<string, GuildVoiceChatSession>();
  private turnSeq = 0;

  constructor(deps: VoiceChatServiceDeps) {
    this.enabled = deps.enabled;
    this.configStore = deps.configStore;
    this.sttClient = deps.sttClient;
    this.fishTtsClient = deps.fishTtsClient;
    this.guildVoiceManager = deps.guildVoiceManager;
    this.guildConfigRepo = deps.guildConfigRepo;
    this.aiService = deps.aiService;
    this.imageService = deps.imageService;
    this.musicService = deps.musicService;
    this.nowFn = deps.nowFn ?? (() => Date.now());
    this.quotaTracker =
      deps.quotaTracker ?? new DailyTtsQuotaTracker(deps.timezone ?? 'Asia/Shanghai', this.nowFn);
    this.createReceiverPipeline = deps.createReceiverPipeline ?? defaultCreateReceiverPipeline;
    this.logger = deps.logger ?? {
      info: (msg: string) => console.info(msg),
      warn: (msg: string) => console.warn(msg),
      error: (msg: string, err?: unknown) => console.error(msg, err),
    };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isConfigured(): boolean {
    return this.enabled && this.configStore.getConfig() !== null && this.fishTtsClient.isConfigured();
  }

  getUnconfiguredReason(): string | null {
    if (!this.enabled) {
      return '当前实例未开启实时语音聊天（VOICE_CHAT_ENABLED=false）。';
    }
    if (!this.fishTtsClient.isConfigured()) {
      return '未配置 FISH_API_KEY，无法启用语音合成服务。';
    }
    if (this.configStore.getConfig() === null) {
      return `语音运行时配置未就绪：${this.configStore.getLastError() ?? '配置文件不存在'}`;
    }
    return null;
  }

  hasActiveSession(guildId: string): boolean {
    return this.sessions.has(guildId);
  }

  getSessionSnapshot(guildId: string): VoiceChatSessionSnapshot | null {
    const session = this.sessions.get(guildId);
    if (!session || session.disposed) {
      return null;
    }
    return this.buildSessionSnapshot(session, this.configStore.getConfig());
  }

  async getGuildStatus(guildId: string): Promise<VoiceChatGuildStatus> {
    const cfg = this.configStore.getConfig();
    const sttHealthy = cfg ? await this.sttClient.checkHealth(cfg.stt) : false;
    const session = this.sessions.get(guildId);
    const musicActive = Boolean(
      this.musicService?.getSnapshot(guildId) || this.guildVoiceManager.hasActiveLease(guildId, 'music'),
    );

    return {
      enabled: this.enabled,
      configured: this.isConfigured(),
      unconfiguredReason: this.getUnconfiguredReason(),
      session: session && !session.disposed ? this.buildSessionSnapshot(session, cfg) : null,
      sttHealthy,
      llmModelOverride: cfg?.llm.modelOverride ?? null,
      ttsModel: cfg?.tts.model ?? null,
      dailyTtsUsedChars: this.quotaTracker.getUsedChars(guildId),
      dailyTtsSoftLimit: cfg?.tts.dailyCharSoftLimit ?? 0,
      hotWindowSec: cfg?.conversation.hotWindowSec ?? 0,
      soloBargeInMs: cfg?.bargeIn.soloContinuousSpeechMs ?? 0,
      wakeWords: cfg?.conversation.wakeWords ?? [],
      musicActive,
    };
  }

  async joinChannel(params: JoinVoiceChatParams): Promise<JoinVoiceChatResult> {
    const cfg = this.configStore.getConfig();
    if (!this.isConfigured() || !cfg) {
      return {
        ok: false,
        errorCode: 'not_configured',
        errorMessage: this.getUnconfiguredReason() ?? '实时语音聊天功能暂未配置完成。',
      };
    }

    const existing = this.sessions.get(params.guildId);
    if (existing && !existing.disposed) {
      if (existing.voiceChannelId !== params.voiceChannel.id) {
        return {
          ok: false,
          errorCode: 'different_voice_channel',
          errorMessage: `我已经在 <#${existing.voiceChannelId}> 语音频道里啦，请先让我退出当前语音频道再切换哦~`,
        };
      }
      existing.guild = params.guild;
      existing.voiceChannel = params.voiceChannel;
      if (params.fallbackTextChannel) {
        existing.fallbackTextChannel = params.fallbackTextChannel;
      }
      existing.humanCount = countHumanMembers(params.voiceChannel.members);
      this.refreshIdleTimer(existing, cfg);
      this.syncEmptyChannelTimer(existing, cfg);
      const sttHealthy = await this.sttClient.checkHealth(cfg.stt);
      const warning = sttHealthy
        ? undefined
        : '⚠️ 本地语音识别服务 (STT) 暂未连通，我已留在频道内但暂时无法识别语音。';
      return {
        ok: true,
        alreadyInChannel: true,
        snapshot: this.buildSessionSnapshot(existing, cfg),
        sttHealthy,
        ...(warning ? { warning } : {}),
      };
    }

    let sessionRef: GuildVoiceChatSession | null = null;
    let lease: VoiceChatLeaseHandle;
    try {
      lease = await this.guildVoiceManager.acquireVoiceChatLease(
        {
          guildId: params.guildId,
          voiceChannelId: params.voiceChannel.id,
          adapterCreator: params.adapterCreator,
        },
        {
          onDisconnected: () => {
            const active = sessionRef;
            if (!active || this.sessions.get(params.guildId) !== active) return;
            this.cleanupSession(active, { releaseLease: false, alsoStopMusic: false });
          },
          onTtsIdle: () => {
            const active = sessionRef;
            if (!active || active.disposed || this.sessions.get(params.guildId) !== active) return;
            const finishedStream = active.activeTtsPlayingStream;
            active.activeTtsPlayingStream = null;
            if (active.activeTtsTurn === finishedStream) {
              active.activeTtsTurn = null;
            }
            const liveCfg = this.configStore.getConfig();
            if (liveCfg) {
              if (active.activeTurnSpeakerId !== null) {
                active.hotWindowUntilMs = this.nowFn() + liveCfg.conversation.hotWindowSec * 1000;
              }
              this.refreshIdleTimer(active, liveCfg);
            }
          },
          onTtsError: (err: Error) => {
            const active = sessionRef;
            if (!active || active.disposed || this.sessions.get(params.guildId) !== active) return;
            this.logger.warn(`[voice:tts_player_error] guild=${params.guildId} err=${err.message}`);
            const erroredStream = active.activeTtsPlayingStream;
            active.activeTtsPlayingStream = null;
            if (active.activeTtsTurn === erroredStream) {
              active.activeTtsTurn = null;
            }
            const liveCfg = this.configStore.getConfig();
            if (liveCfg) {
              this.refreshIdleTimer(active, liveCfg);
            }
          },
        },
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
        errorMessage: err instanceof Error ? err.message : '连接语音频道失败，请检查机器人权限。',
      };
    }

    const receiverPipeline = this.createReceiverPipeline(
      lease.receiver,
      params.botUserId,
      () => {
        const liveCfg = this.configStore.getConfig();
        return liveCfg ? { vad: liveCfg.vad, bargeIn: liveCfg.bargeIn } : null;
      },
      {
        onContinuousSpeechProgress: (userId, continuousSpeechMs) => {
          this.handleContinuousSpeechProgress(params.guildId, userId, continuousSpeechMs);
        },
        onUtterance: (event) => {
          void this.handleUtterance(params.guildId, event).catch((err) => {
            this.logger.error(`[voice:utterance_error] guild=${params.guildId}`, err);
          });
        },
      },
    );

    const session: GuildVoiceChatSession = {
      guildId: params.guildId,
      voiceChannelId: params.voiceChannel.id,
      guild: params.guild,
      voiceChannel: params.voiceChannel,
      fallbackTextChannel: params.fallbackTextChannel ?? null,
      botUserId: params.botUserId,
      adapterCreator: params.adapterCreator,
      lease,
      receiverPipeline,
      sessionAbort: new AbortController(),
      connectedAtMs: this.nowFn(),
      humanCount: countHumanMembers(params.voiceChannel.members),
      activeTurnSpeakerId: null,
      hotWindowUntilMs: 0,
      rollingTranscripts: [],
      turnToken: 0,
      activeTurnAbort: null,
      activeTtsTurn: null,
      activeTtsPlayingStream: null,
      emptyChannelTimer: null,
      idleTimer: null,
      disposed: false,
    };

    sessionRef = session;
    this.sessions.set(params.guildId, session);
    receiverPipeline.start();
    this.refreshIdleTimer(session, cfg);
    this.syncEmptyChannelTimer(session, cfg);

    const sttHealthy = await this.sttClient.checkHealth(cfg.stt);
    const warning = sttHealthy
      ? undefined
      : '⚠️ 本地语音识别服务 (STT) 暂未连通，我已进入语音频道但暂时无法识别语音，请检查 zh-stt.service。';

    this.logger.info(
      `[voice:join] guild=${params.guildId} channel=${params.voiceChannel.id} humans=${session.humanCount} sttHealthy=${sttHealthy}`,
    );

    return {
      ok: true,
      alreadyInChannel: false,
      snapshot: this.buildSessionSnapshot(session, cfg),
      sttHealthy,
      ...(warning ? { warning } : {}),
    };
  }

  leaveChannel(
    guildId: string,
    options?: { readonly alsoStopMusic?: boolean; readonly notifyGoodbye?: boolean },
  ): boolean {
    const session = this.sessions.get(guildId);
    const alsoStopMusic = options?.alsoStopMusic ?? false;
    if (!session) {
      if (alsoStopMusic && this.musicService?.getSnapshot(guildId)) {
        this.musicService.stop(guildId);
        return true;
      }
      return false;
    }

    if (options?.notifyGoodbye) {
      void this.sendToVoiceTextChat(session, {
        content: '👋 收到，我先退出语音频道啦，想聊随时再叫我~',
      });
    }

    this.cleanupSession(session, { releaseLease: true, alsoStopMusic });
    return true;
  }

  handleVoiceStateUpdate(
    guildId: string,
    botVoiceChannelId: string | null,
    nonBotMemberCount: number,
    voiceChannel?: VoiceChannelLike | null,
  ): void {
    const session = this.sessions.get(guildId);
    if (!session || session.disposed) {
      return;
    }

    if (!botVoiceChannelId) {
      this.logger.info(`[voice:disconnected_event] guild=${guildId}`);
      this.cleanupSession(session, { releaseLease: true, alsoStopMusic: false });
      return;
    }

    if (session.voiceChannelId !== botVoiceChannelId) {
      session.voiceChannelId = botVoiceChannelId;
    }
    if (voiceChannel) {
      session.voiceChannel = voiceChannel;
    }
    session.humanCount = Math.max(0, Math.trunc(nonBotMemberCount));

    const cfg = this.configStore.getConfig();
    if (cfg) {
      this.syncEmptyChannelTimer(session, cfg);
    }
  }

  dispose(): void {
    for (const session of [...this.sessions.values()]) {
      this.cleanupSession(session, { releaseLease: true, alsoStopMusic: false });
    }
  }

  private handleContinuousSpeechProgress(
    guildId: string,
    userId: string,
    continuousSpeechMs: number,
  ): void {
    const session = this.sessions.get(guildId);
    if (!session || session.disposed) {
      return;
    }

    const cfg = this.configStore.getConfig();
    if (!cfg || !cfg.bargeIn.enabled) {
      return;
    }

    if (!session.lease.isTtsPlaying()) {
      return;
    }

    if (session.humanCount <= 1) {
      if (continuousSpeechMs >= cfg.bargeIn.soloContinuousSpeechMs) {
        this.abortActiveTurn(session, 'barge_in_solo_vad');
      }
      return;
    }

    // Multi-user (>=2 humans): only active turn speaker triggers raw VAD barge-in
    if (
      userId === session.activeTurnSpeakerId &&
      continuousSpeechMs >= cfg.bargeIn.multiActiveSpeakerSpeechMs
    ) {
      this.abortActiveTurn(session, 'barge_in_multi_active_speaker');
    }
  }

  private async handleUtterance(guildId: string, event: UtteranceAudioEvent): Promise<void> {
    const session = this.sessions.get(guildId);
    if (!session || session.disposed) {
      return;
    }

    const cfg = this.configStore.getConfig();
    if (!cfg) {
      return;
    }

    // 1. Noise / short-blip filter
    if (
      event.durationMs < cfg.vad.minSpeechDurationMs ||
      event.activeSpeechMs < cfg.vad.minSpeechDurationMs ||
      event.activeFrameRatio < cfg.vad.minActiveFrameRatio
    ) {
      return;
    }

    // 2. Local STT transcription (never blocked by ongoing AI/TTS turn so stop/wake barge-in stays instant)
    const stt = await this.sttClient.transcribePcm16kMono(
      event.pcm16kMono,
      cfg.stt,
      session.sessionAbort.signal,
    );
    if (session.disposed || this.sessions.get(guildId) !== session) {
      return;
    }
    if (!stt.ok) {
      return;
    }

    const rawText = stt.text.trim();
    if (!rawText) {
      return;
    }

    const ignoredEvents = new Set(
      cfg.stt.ignoredNonSpeechEvents.map((e) => e.trim().toLowerCase()).filter(Boolean),
    );
    if (stt.event && ignoredEvents.has(stt.event.trim().toLowerCase()) && rawText.length <= 1) {
      return;
    }

    // 3. Hotword correction
    const corrected = applyHotwordCorrections(rawText, cfg.hotwords).trim();
    if (!corrected) {
      return;
    }

    // Resolve speaker metadata & permissions
    const member = await this.resolveGuildMember(session, event.userId);
    if (session.disposed || this.sessions.get(guildId) !== session) {
      return;
    }
    const userName =
      member?.displayName?.trim() ||
      member?.user.displayName?.trim() ||
      member?.user.username?.trim() ||
      event.userId;
    const userHandle = member?.user.username?.trim() || userName;
    const guildCfg = this.guildConfigRepo.getOrCreate(guildId);
    const isAdmin = isMemberBotAdmin(member, guildCfg, event.userId);

    // 4. Control phrase & wake word classification
    const match = classifyVoiceControlAndWake(corrected, cfg.conversation);

    if (match.kind === 'leave') {
      if (isAdmin || cfg.conversation.allowNonAdminVoiceLeave) {
        this.leaveChannel(guildId, { alsoStopMusic: true, notifyGoodbye: true });
      } else {
        this.logger.info(
          `[voice:leave_denied] guild=${guildId} user=${userHandle}(${event.userId})`,
        );
      }
      return;
    }

    if (match.kind === 'stop') {
      if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
        this.abortActiveTurn(session, 'stop_phrase');
        this.refreshIdleTimer(session, cfg);
      }
      return;
    }

    const nowMs = this.nowFn();
    const utteranceTs = event.endedAtMs || nowMs;
    const turnMessageId = `voice-${nowMs}-${++this.turnSeq}`;
    const isMultiUser = session.humanCount >= 2;
    let effectivePrompt = corrected;

    if (isMultiUser) {
      if (match.kind === 'wake') {
        if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
          this.abortActiveTurn(session, 'wake_phrase');
        }
        session.activeTurnSpeakerId = event.userId;
        session.hotWindowUntilMs = nowMs + cfg.conversation.hotWindowSec * 1000;
        effectivePrompt = match.strippedContent || corrected;
      } else {
        this.pushRollingTranscript(
          session,
          {
            id: turnMessageId,
            userId: event.userId,
            userName,
            text: corrected,
            timestamp: utteranceTs,
          },
          cfg,
          nowMs,
        );

        const inHotWindow =
          nowMs <= session.hotWindowUntilMs &&
          (cfg.conversation.multiUserHotWindowScope === 'all_speakers' ||
            event.userId === session.activeTurnSpeakerId);

        if (!inHotWindow) {
          return;
        }
        if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
          this.abortActiveTurn(session, 'multi_hot_window_follow_up');
        }
        session.hotWindowUntilMs = nowMs + cfg.conversation.hotWindowSec * 1000;
        effectivePrompt = corrected;
      }
    } else {
      // Solo (1 human): hands-free without wake word
      if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
        this.abortActiveTurn(session, 'solo_new_utterance');
      }
      session.activeTurnSpeakerId = event.userId;
      session.hotWindowUntilMs = nowMs + cfg.conversation.hotWindowSec * 1000;
      effectivePrompt = match.kind === 'wake' ? match.strippedContent || corrected : corrected;
    }

    const rollingEntry = this.pushRollingTranscript(
      session,
      {
        id: turnMessageId,
        userId: event.userId,
        userName,
        text: corrected,
        timestamp: utteranceTs,
      },
      cfg,
      nowMs,
    );
    this.refreshIdleTimer(session, cfg);

    // 5. Spoken Music Intent routing (note: leavePhrases already handled above, so music 'stop' stops music ONLY)
    if (guildCfg.modules.music && this.musicService) {
      const musicIntent = parseChatMusicIntent(effectivePrompt);
      if (musicIntent) {
        await this.handleSpokenMusicIntent(
          session,
          cfg,
          musicIntent,
          event.userId,
          userName,
          corrected,
          rollingEntry,
        );
        return;
      }
    }

    // 6. Full 4a AI Turn + Galgame Dubbing + Non-blocking Async Selfie
    if (!guildCfg.modules.ai || !this.aiService.isConfigured()) {
      await this.sendToVoiceTextChat(session, {
        content: '⚠️ 当前服务器未开启或未配置 AI 对话功能，暂时无法回复语音聊天。',
      });
      return;
    }

    await this.runAiVoiceTurn({
      session,
      cfg,
      userId: event.userId,
      userName,
      userHandle,
      member,
      isAdmin,
      turnMessageId,
      utteranceTs,
      rawSpokenText: corrected,
      rollingEntry,
      effectivePrompt,
      contextWindowMessages: guildCfg.ai.contextWindowMessages,
    });
  }

  private async handleSpokenMusicIntent(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig,
    intent: NonNullable<ReturnType<typeof parseChatMusicIntent>>,
    userId: string,
    userName: string,
    rawSpokenText: string,
    rollingEntry: RollingTranscriptEntry,
  ): Promise<void> {
    const musicSvc = this.musicService;
    if (!musicSvc) return;

    const echoPromise = this.echoUserTranscriptIfEnabled(
      session,
      cfg,
      userId,
      rawSpokenText,
      rollingEntry,
    );
    const sendAfterEcho = async (payload: string | MessageCreateOptions): Promise<void> => {
      await echoPromise;
      await this.sendToVoiceTextChat(session, payload);
    };

    if (intent.action === 'play') {
      const res = await musicSvc.enqueueByQuery({
        guildId: session.guildId,
        voiceChannelId: session.voiceChannelId,
        voiceChannelBitrate: session.voiceChannel.bitrate,
        textChannelId: session.voiceChannel.id,
        adapterCreator: session.adapterCreator,
        query: intent.query,
        requestedById: userId,
        requestedByName: userName,
      });

      if (!res.ok) {
        await sendAfterEcho({ content: `⚠️ ${res.errorMessage}` });
        this.speakShortNotification(session, cfg, '哎呀，这首歌没找到或者放不了，换一首试试吧。');
        return;
      }

      const notice = res.startedImmediately
        ? `🎵 语音点播成功，正在播放 **${res.track.title}**~`
        : `🎵 已将 **${res.track.title}** 加入队列第 **#${res.queuePosition}** 位~`;
      await sendAfterEcho(buildMusicNowPlayingCard(res.snapshot, notice));

      const spokenAck = res.startedImmediately
        ? `好呀，这就给你放${res.track.title}。`
        : `收到啦，已经把${res.track.title}排进第${res.queuePosition}首了。`;
      this.speakShortNotification(session, cfg, spokenAck);
      return;
    }

    if (intent.action === 'skip') {
      const res = musicSvc.skip(session.guildId);
      await sendAfterEcho({
        content: res.ok
          ? `⏭️ 已跳过 **${res.skippedTrack?.title ?? '当前歌曲'}**~`
          : `⚠️ ${res.errorMessage}`,
      });
      this.speakShortNotification(
        session,
        cfg,
        res.ok ? '好嘞，已经切下一首啦。' : '现在还没在放歌呢。',
      );
      return;
    }

    if (intent.action === 'pause' || intent.action === 'resume') {
      const res = musicSvc.togglePause(session.guildId, intent.action === 'pause');
      if (!res.ok || !res.snapshot) {
        await sendAfterEcho({
          content: `⚠️ ${res.ok ? '当前没有正在播放的歌曲。' : res.errorMessage}`,
        });
        this.speakShortNotification(session, cfg, '现在还没在放歌呢。');
        return;
      }
      await sendAfterEcho(
        buildMusicNowPlayingCard(
          res.snapshot,
          res.paused ? '⏸️ 已暂停音乐播放~' : '▶️ 已恢复音乐播放~',
        ),
      );
      this.speakShortNotification(
        session,
        cfg,
        res.paused ? '好呀，先暂停放歌。' : '继续放歌咯。',
      );
      return;
    }

    if (intent.action === 'stop') {
      // Stop music ONLY; keep VoiceChatService lease active!
      const res = musicSvc.stop(session.guildId);
      await sendAfterEcho({
        content: res.ok
          ? '⏹️ 已停止音乐播放，我还在语音频道里陪你聊天哦~'
          : `⚠️ ${res.errorMessage}`,
      });
      this.speakShortNotification(
        session,
        cfg,
        res.ok ? '好呀，歌停掉了，我还在语音里陪你呢。' : '现在本来就没有在放歌哦。',
      );
      return;
    }

    if (intent.action === 'queue') {
      const snap = musicSvc.getSnapshot(session.guildId);
      if (!snap) {
        await sendAfterEcho({ content: '🎵 当前没有正在播放的歌曲哦~' });
        this.speakShortNotification(session, cfg, '当前歌单是空的哦。');
        return;
      }
      await sendAfterEcho({ embeds: [buildMusicQueueEmbed(snap)] });
      const spokenAck = snap.current
        ? `现在正在放${snap.current.title}，后面还有${snap.queue.length}首。`
        : '当前歌单是空的哦。';
      this.speakShortNotification(session, cfg, spokenAck);
    }
  }

  private speakShortNotification(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig,
    sentence: string,
  ): void {
    const clean = sentence.trim().slice(0, cfg.tts.maxCharsPerTurn);
    if (!clean || session.disposed) return;

    const quota = this.quotaTracker.tryConsume(
      session.guildId,
      clean.length,
      cfg.tts.dailyCharSoftLimit,
    );
    if (!quota.allowed) {
      if (quota.newlyExceeded) {
        void this.sendToVoiceTextChat(session, {
          content: `ℹ️ 今日语音合成字符已达软上限（${cfg.tts.dailyCharSoftLimit} 字），本服今日后续回复将仅以文字形式发送。`,
        });
      }
      return;
    }

    if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
      this.abortActiveTurn(session, 'superseded_by_notification');
    }

    const turnToken = ++session.turnToken;
    const turnStream = this.fishTtsClient.createTurnStream(cfg.tts);
    session.activeTtsTurn = turnStream;
    void this.attachTtsWhenReady(session, turnToken, turnStream, session.sessionAbort.signal);
    turnStream.enqueueSentence(clean);
    turnStream.endInput();
  }

  private async runAiVoiceTurn(params: {
    readonly session: GuildVoiceChatSession;
    readonly cfg: VoiceChatRuntimeConfig;
    readonly userId: string;
    readonly userName: string;
    readonly userHandle: string;
    readonly member: VoiceMemberLike | null;
    readonly isAdmin: boolean;
    readonly turnMessageId: string;
    readonly utteranceTs: number;
    readonly rawSpokenText: string;
    readonly rollingEntry: RollingTranscriptEntry;
    readonly effectivePrompt: string;
    readonly contextWindowMessages: number;
  }): Promise<void> {
    const {
      session,
      cfg,
      userId,
      userName,
      userHandle,
      member,
      isAdmin,
      turnMessageId,
      utteranceTs,
      rawSpokenText,
      rollingEntry,
      effectivePrompt,
      contextWindowMessages,
    } = params;

    const turnAbort = new AbortController();
    const onSessionAbort = (): void => {
      turnAbort.abort(session.sessionAbort.signal.reason);
    };
    if (session.sessionAbort.signal.aborted) {
      return;
    }
    if (session.activeTurnAbort !== null || session.activeTtsTurn !== null || session.lease.isTtsPlaying()) {
      this.abortActiveTurn(session, 'superseded_by_new_ai_turn');
    }
    session.sessionAbort.signal.addEventListener('abort', onSessionAbort, { once: true });

    const turnToken = ++session.turnToken;
    session.activeTurnAbort = turnAbort;

    const turnState: {
      stream: TtsTurnStreamHandle | null;
      quotaBlocked: boolean;
      quotaNoticeSent: boolean;
    } = {
      stream: null,
      quotaBlocked: false,
      quotaNoticeSent: false,
    };

    const enqueueSpokenSentence = (sentence: string): void => {
      if (
        session.disposed ||
        turnAbort.signal.aborted ||
        session.turnToken !== turnToken ||
        turnState.quotaBlocked
      ) {
        return;
      }

      const quota = this.quotaTracker.tryConsume(
        session.guildId,
        sentence.length,
        cfg.tts.dailyCharSoftLimit,
      );
      if (!quota.allowed) {
        turnState.quotaBlocked = true;
        if (quota.newlyExceeded && !turnState.quotaNoticeSent) {
          turnState.quotaNoticeSent = true;
          void this.sendToVoiceTextChat(session, {
            content: `ℹ️ 今日语音合成字符已达软上限（${cfg.tts.dailyCharSoftLimit} 字），本服今日后续回复将仅以文字形式发送。`,
          });
        }
        return;
      }

      if (!turnState.stream) {
        const created = this.fishTtsClient.createTurnStream(cfg.tts);
        turnState.stream = created;
        session.activeTtsTurn = created;
        void this.attachTtsWhenReady(session, turnToken, created, turnAbort.signal);
      }
      turnState.stream.enqueueSentence(sentence);
    };

    let extractor = new IncrementalDialogueExtractor(
      cfg.dialogueExtractor,
      cfg.tts.maxCharsPerTurn,
      enqueueSpokenSentence,
    );

    try {
      // Fetch VC history BEFORE echoing the current turn so messages.fetch never pulls it back as a duplicate
      const channelWindow = await this.buildUnifiedChannelWindow(
        session,
        cfg,
        contextWindowMessages,
        turnMessageId,
      );
      if (session.disposed || turnAbort.signal.aborted || session.turnToken !== turnToken) {
        return;
      }

      // Kick off LLM generation FIRST (0 ms TTFB overhead), then fire silent user transcript echo in parallel
      const replyPromise = this.aiService.generateReply(
        {
          guildId: session.guildId,
          channelId: session.voiceChannelId,
          userId,
          userName,
          userHandle,
          messageId: turnMessageId,
          messageTimestamp: utteranceTs,
          userContent: effectivePrompt,
          channelWindow,
          abortSignal: turnAbort.signal,
          voiceMode: {
            enabled: true,
            ...(cfg.conversation.voiceReplyStyleHint
              ? { styleHint: cfg.conversation.voiceReplyStyleHint }
              : {}),
            ...(cfg.llm.modelOverride ? { modelOverride: cfg.llm.modelOverride } : {}),
            onCleanTextDelta: (cleanedSoFar) => {
              if (turnAbort.signal.aborted || session.turnToken !== turnToken) return;
              extractor.pushCleanedSoFar(cleanedSoFar);
            },
            onStreamReset: () => {
              if (turnState.stream) {
                turnState.stream.abort();
                if (session.activeTtsTurn === turnState.stream) {
                  session.activeTtsTurn = null;
                }
                turnState.stream = null;
              }
              if (session.lease.isTtsPlaying()) {
                session.lease.stopTts();
              }
              extractor = new IncrementalDialogueExtractor(
                cfg.dialogueExtractor,
                cfg.tts.maxCharsPerTurn,
                enqueueSpokenSentence,
              );
            },
          },
        },
        session.botUserId,
      );

      const echoPromise = this.echoUserTranscriptIfEnabled(
        session,
        cfg,
        userId,
        rawSpokenText,
        rollingEntry,
      );

      const res = await replyPromise;

      if (session.disposed || turnAbort.signal.aborted || session.turnToken !== turnToken) {
        turnState.stream?.abort();
        return;
      }

      if (!res.ok) {
        turnState.stream?.abort();
        if (session.activeTtsTurn === turnState.stream) {
          session.activeTtsTurn = null;
        }
        if (res.errorCode === 'aborted') {
          return;
        }
        this.logger.warn(
          `[voice:ai_error] code=${res.errorCode} guild=${session.guildId} user=${userHandle}(${userId}) msg=${res.errorMessage}`,
        );
        await echoPromise;
        await this.sendToVoiceTextChat(session, {
          content: `⚠️ ${res.errorMessage}`,
        });
        return;
      }

      // Flush remaining streaming sentences OR extract full validated post-refusal sentences
      extractor.finish(res.spokenReplySourceText);
      turnState.stream?.endInput();

      session.hotWindowUntilMs = this.nowFn() + cfg.conversation.hotWindowSec * 1000;
      this.refreshIdleTimer(session, cfg);

      // Ensure user transcript echo lands ABOVE the bot reply in strict chronological order
      await echoPromise;
      if (session.disposed || turnAbort.signal.aborted || session.turnToken !== turnToken) {
        return;
      }

      // Immediately post full Galgame prose to VC built-in text chat
      for (const chunk of res.chunks) {
        if (!chunk) continue;
        const allowedUsers = res.allowedMentionUserIds.filter((id) => chunk.includes(`<@${id}>`));
        await this.sendToVoiceTextChat(session, {
          content: chunk,
          allowedMentions: { parse: [], users: allowedUsers },
        });
      }

      // Non-blocking async OC selfie generation & posting to VC text chat
      if (res.selfiePrompt && this.imageService?.isConfigured()) {
        void this.generateAndSendSelfieAsync({
          session,
          selfiePrompt: res.selfiePrompt,
          userId,
          userName,
          userHandle,
          authorAvatarUrl: member?.user.displayAvatarURL?.(),
          isAdmin,
        });
      }
    } finally {
      session.sessionAbort.signal.removeEventListener('abort', onSessionAbort);
      if (session.activeTurnAbort === turnAbort) {
        session.activeTurnAbort = null;
      }
    }
  }

  private async attachTtsWhenReady(
    session: GuildVoiceChatSession,
    turnToken: number,
    turnStream: TtsTurnStreamHandle,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const ready = await turnStream.firstAudioReady;
      if (
        !ready ||
        session.disposed ||
        signal.aborted ||
        session.turnToken !== turnToken ||
        this.sessions.get(session.guildId) !== session ||
        session.activeTtsTurn !== turnStream
      ) {
        turnStream.abort();
        return;
      }

      session.receiverPipeline.resetBargeInCounters();
      session.activeTtsPlayingStream = turnStream;
      session.lease.playTtsOggOpusStream(turnStream.opusStream, () => {
        turnStream.abort();
      });
    } catch (err) {
      turnStream.abort();
      this.logger.warn(
        `[voice:tts_attach_error] guild=${session.guildId} err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async generateAndSendSelfieAsync(params: {
    readonly session: GuildVoiceChatSession;
    readonly selfiePrompt: CompiledOcSelfiePrompt;
    readonly userId: string;
    readonly userName: string;
    readonly userHandle: string;
    readonly authorAvatarUrl?: string;
    readonly isAdmin: boolean;
  }): Promise<void> {
    const { session, selfiePrompt, userId, userName, userHandle, authorAvatarUrl, isAdmin } = params;
    const imageSvc = this.imageService;
    if (!imageSvc) return;

    try {
      const selfieRes = await imageSvc.generateOcSelfie({
        guildId: session.guildId,
        channelId: session.voiceChannelId,
        userId,
        authorName: userName,
        ...(authorAvatarUrl ? { authorAvatarUrl } : {}),
        prompt: selfiePrompt.prompt,
        negativePrompt: selfiePrompt.negativePrompt,
        charCaptions: selfiePrompt.charCaptions,
        aspectRatio: selfiePrompt.aspectRatio,
        steps: selfiePrompt.steps,
        scale: selfiePrompt.scale,
        cfgRescale: selfiePrompt.cfgRescale,
        ...(selfiePrompt.qualityToggle !== undefined
          ? { qualityToggle: selfiePrompt.qualityToggle }
          : {}),
        ...(selfiePrompt.ucPreset !== undefined ? { ucPreset: selfiePrompt.ucPreset } : {}),
        spoiler: selfiePrompt.spoiler,
        isAdmin,
      });

      if (!selfieRes.ok) {
        this.logger.info(
          `[voice:selfie_skip] code=${selfieRes.errorCode} guild=${session.guildId} user=${userHandle}(${userId}) msg=${selfieRes.errorMessage}`,
        );
        return;
      }

      const attachment = new AttachmentBuilder(selfieRes.buffer, {
        name: `oc-selfie-${selfieRes.record.id}.png`,
      });
      if (selfieRes.record.spoiler) {
        attachment.setSpoiler(true);
      }

      await this.sendToVoiceTextChat(session, {
        files: [attachment],
      });
    } catch (err) {
      this.logger.error(`[voice:selfie_error] guild=${session.guildId}`, err);
    }
  }

  private async buildUnifiedChannelWindow(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig,
    contextWindowMessages: number,
    excludeMessageId: string,
  ): Promise<RawContextMessage[]> {
    const byId = new Map<string, RawContextMessage>();
    const fetchedNonBotMessages: RawContextMessage[] = [];

    const resolveUserDisplayName = (msg: VoiceTextMessageLike, uid: string): string | null => {
      const fromMention = msg.mentions?.members?.get(uid)?.displayName;
      if (fromMention?.trim()) return fromMention.trim();
      const fromCache = session.guild.members.cache.get(uid)?.displayName;
      if (fromCache?.trim()) return fromCache.trim();
      const fromVc = session.voiceChannel.members.get(uid)?.displayName;
      if (fromVc?.trim()) return fromVc.trim();
      const fromUser = msg.mentions?.users?.get(uid);
      return (fromUser?.displayName ?? fromUser?.username)?.trim() || null;
    };

    // 1. Fetch recent VC built-in text chat history
    if (contextWindowMessages > 0 && session.voiceChannel.messages?.fetch) {
      try {
        const fetched = await session.voiceChannel.messages.fetch({
          limit: Math.min(50, contextWindowMessages + 10),
        });
        for (const msg of fetched.values()) {
          if (msg.id === excludeMessageId) continue;

          // Match echoed user voice transcripts on RAW msg.content BEFORE resolveDiscordUserMentions
          if (msg.author.id === session.botUserId) {
            const echoMatch = VOICE_ECHO_TRANSCRIPT_RE.exec(msg.content.trim());
            if (echoMatch) {
              const uid = echoMatch[1]!;
              const rawBody = echoMatch[2]!.trim();
              if (!rawBody) continue;
              const transcriptBody = resolveDiscordUserMentions(rawBody, session.botUserId, (mentionId) =>
                resolveUserDisplayName(msg, mentionId),
              ).trim();
              if (!transcriptBody) continue;
              const reconstructed: RawContextMessage = {
                id: msg.id,
                authorId: uid,
                authorName: resolveUserDisplayName(msg, uid) ?? uid,
                isBot: false,
                content: transcriptBody,
                createdTimestamp: msg.createdTimestamp,
              };
              byId.set(msg.id, reconstructed);
              fetchedNonBotMessages.push(reconstructed);
              continue;
            }
          }

          const isBotMsg = msg.author.bot || msg.author.id === session.botUserId;
          const hasEmbeds = Array.isArray(msg.embeds) && msg.embeds.length > 0;
          if (isBotMsg && (hasEmbeds || isBotSystemNoticeContent(msg.content))) {
            continue;
          }

          const content = resolveDiscordUserMentions(msg.content, session.botUserId, (uid) =>
            resolveUserDisplayName(msg, uid),
          );
          const rawEntry: RawContextMessage = {
            id: msg.id,
            authorId: msg.author.id,
            authorName:
              msg.member?.displayName ?? msg.author.displayName ?? msg.author.username,
            isBot: isBotMsg,
            content,
            createdTimestamp: msg.createdTimestamp,
            hasImages: Boolean(msg.attachments && msg.attachments.size > 0),
            hasEmbeds,
          };
          byId.set(msg.id, rawEntry);
          if (!isBotMsg) {
            fetchedNonBotMessages.push(rawEntry);
          }
        }
      } catch {
        // Missing ReadMessageHistory permission in VC text chat — fall back to rolling transcripts only
      }
    }

    // 2. Merge rolling spoken transcripts chronologically with dedup against fetched echo messages
    this.pruneRollingTranscripts(session, cfg, this.nowFn());
    for (const entry of session.rollingTranscripts) {
      if (entry.id === excludeMessageId || byId.has(entry.id)) continue;
      if (entry.discordMessageId && byId.has(entry.discordMessageId)) continue;
      const trimmedText = entry.text.trim();
      const duplicateInFetched = fetchedNonBotMessages.some(
        (m) =>
          m.authorId === entry.userId &&
          m.content.trim() === trimmedText &&
          Math.abs(m.createdTimestamp - entry.timestamp) <= VOICE_ECHO_DEDUP_WINDOW_MS,
      );
      if (duplicateInFetched) continue;
      byId.set(entry.id, {
        id: entry.id,
        authorId: entry.userId,
        authorName: entry.userName,
        isBot: false,
        content: entry.text,
        createdTimestamp: entry.timestamp,
      });
    }

    // 3. Sort chronologically and drop leading orphan bot replies before the first human turn
    const sorted = [...byId.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    const firstHumanIdx = sorted.findIndex(
      (m) => !m.isBot && m.authorId !== session.botUserId,
    );
    if (firstHumanIdx < 0) {
      return [];
    }
    return firstHumanIdx > 0 ? sorted.slice(firstHumanIdx) : sorted;
  }

  private pushRollingTranscript(
    session: GuildVoiceChatSession,
    entry: RollingTranscriptEntry,
    cfg: VoiceChatRuntimeConfig,
    nowMs: number,
  ): RollingTranscriptEntry {
    let stored = session.rollingTranscripts.find((t) => t.id === entry.id);
    if (!stored) {
      stored = entry;
      session.rollingTranscripts.push(stored);
    }
    this.pruneRollingTranscripts(session, cfg, nowMs);
    return stored;
  }

  private pruneRollingTranscripts(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig,
    nowMs: number,
  ): void {
    const maxAgeMs = Math.max(0, cfg.conversation.rollingContextMaxAgeSec * 1000);
    const maxTurns = Math.max(0, cfg.conversation.rollingContextMaxTurns);
    if (maxTurns === 0) {
      session.rollingTranscripts.length = 0;
      return;
    }

    const minTs = nowMs - maxAgeMs;
    session.rollingTranscripts = session.rollingTranscripts.filter(
      (entry) => maxAgeMs === 0 || entry.timestamp >= minTs,
    );
    if (session.rollingTranscripts.length > maxTurns) {
      session.rollingTranscripts.splice(0, session.rollingTranscripts.length - maxTurns);
    }
  }

  private abortActiveTurn(session: GuildVoiceChatSession, reason: string): void {
    session.turnToken++;

    if (session.activeTurnAbort) {
      session.activeTurnAbort.abort(new DOMException(reason, 'AbortError'));
      session.activeTurnAbort = null;
    }

    if (session.activeTtsTurn) {
      session.activeTtsTurn.abort();
      session.activeTtsTurn = null;
    }
    session.activeTtsPlayingStream = null;

    session.lease.stopTts();
    session.receiverPipeline.resetBargeInCounters();

    this.logger.info(`[voice:barge_in] guild=${session.guildId} reason=${reason}`);
  }

  private refreshIdleTimer(session: GuildVoiceChatSession, cfg: VoiceChatRuntimeConfig): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    const idleSec = cfg.conversation.idleAutoLeaveSec;
    if (idleSec <= 0 || session.disposed) {
      return;
    }

    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      if (session.disposed || this.sessions.get(session.guildId) !== session) {
        return;
      }
      this.logger.info(`[voice:idle_leave] guild=${session.guildId} idleSec=${idleSec}`);
      void this.sendToVoiceTextChat(session, {
        content: '💤 语音频道好久没动静啦，我先退房休息，想聊随时再叫我哦~',
      });
      this.cleanupSession(session, { releaseLease: true, alsoStopMusic: false });
    }, idleSec * 1000);
    session.idleTimer.unref();
  }

  private syncEmptyChannelTimer(session: GuildVoiceChatSession, cfg: VoiceChatRuntimeConfig): void {
    if (session.humanCount > 0) {
      if (session.emptyChannelTimer) {
        clearTimeout(session.emptyChannelTimer);
        session.emptyChannelTimer = null;
      }
      return;
    }

    const emptySec = cfg.conversation.emptyChannelAutoLeaveSec;
    if (emptySec <= 0 || session.emptyChannelTimer || session.disposed) {
      return;
    }

    session.emptyChannelTimer = setTimeout(() => {
      session.emptyChannelTimer = null;
      if (
        session.disposed ||
        this.sessions.get(session.guildId) !== session ||
        session.humanCount > 0
      ) {
        return;
      }
      this.logger.info(`[voice:empty_leave] guild=${session.guildId} emptySec=${emptySec}`);
      void this.sendToVoiceTextChat(session, {
        content: '🔇 语音频道里已经没人啦，我先退房休息咯~',
      });
      this.cleanupSession(session, { releaseLease: true, alsoStopMusic: false });
    }, emptySec * 1000);
    session.emptyChannelTimer.unref();
  }

  private cleanupSession(
    session: GuildVoiceChatSession,
    options: { readonly releaseLease: boolean; readonly alsoStopMusic: boolean },
  ): void {
    if (session.disposed) {
      return;
    }
    session.disposed = true;

    if (this.sessions.get(session.guildId) === session) {
      this.sessions.delete(session.guildId);
    }

    if (session.emptyChannelTimer) {
      clearTimeout(session.emptyChannelTimer);
      session.emptyChannelTimer = null;
    }
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }

    session.turnToken++;
    session.sessionAbort.abort(new DOMException('voice session ended', 'AbortError'));

    if (session.activeTurnAbort) {
      session.activeTurnAbort.abort(new DOMException('voice session ended', 'AbortError'));
      session.activeTurnAbort = null;
    }
    if (session.activeTtsTurn) {
      session.activeTtsTurn.abort();
      session.activeTtsTurn = null;
    }
    session.activeTtsPlayingStream = null;

    try {
      session.receiverPipeline.dispose();
    } catch {
      // Ignore pipeline teardown errors
    }

    if (options.releaseLease) {
      try {
        session.lease.release();
      } catch {
        // Ignore lease release errors
      }
    }

    if (options.alsoStopMusic && this.musicService?.getSnapshot(session.guildId)) {
      this.musicService.stop(session.guildId);
    }
  }

  private async resolveGuildMember(
    session: GuildVoiceChatSession,
    userId: string,
  ): Promise<VoiceMemberLike | null> {
    const fromVc = session.voiceChannel.members.get(userId);
    if (fromVc) return fromVc;
    const fromCache = session.guild.members.cache.get(userId);
    if (fromCache) return fromCache;
    if (session.guild.members.fetch) {
      try {
        return await session.guild.members.fetch(userId);
      } catch {
        return null;
      }
    }
    return null;
  }

  private async echoUserTranscriptIfEnabled(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig,
    userId: string,
    transcriptText: string,
    rollingEntry: RollingTranscriptEntry,
  ): Promise<string | null> {
    if (!cfg.conversation.echoUserTranscriptToTextChat) {
      return null;
    }
    const cleanText = transcriptText.trim();
    if (!cleanText || session.disposed) {
      return null;
    }
    const sentId = await this.sendToVoiceTextChat(session, {
      content: `🎙️ <@${userId}>：${cleanText}`,
      allowedMentions: { parse: [] },
    });
    if (sentId) {
      rollingEntry.discordMessageId = sentId;
    }
    return sentId;
  }

  private async sendToVoiceTextChat(
    session: GuildVoiceChatSession,
    payload: string | MessageCreateOptions,
  ): Promise<string | null> {
    const targets: VoiceTextChannelLike[] = [];
    if (session.voiceChannel.send && session.voiceChannel.isSendable?.() !== false) {
      targets.push(session.voiceChannel);
    }
    if (
      session.fallbackTextChannel &&
      session.fallbackTextChannel.id !== session.voiceChannel.id &&
      session.fallbackTextChannel.send &&
      session.fallbackTextChannel.isSendable?.() !== false
    ) {
      targets.push(session.fallbackTextChannel);
    }

    for (const target of targets) {
      try {
        const sent = await target.send?.(payload);
        if (isRecord(sent) && typeof sent['id'] === 'string' && sent['id'].trim()) {
          return sent['id'];
        }
        return null;
      } catch (err) {
        this.logger.warn(
          `[voice:text_send_failed] guild=${session.guildId} channel=${target.id} err=${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return null;
  }

  private buildSessionSnapshot(
    session: GuildVoiceChatSession,
    cfg: VoiceChatRuntimeConfig | null,
  ): VoiceChatSessionSnapshot {
    const nowMs = this.nowFn();
    const remainingMs = Math.max(0, session.hotWindowUntilMs - nowMs);
    const musicActive = Boolean(
      this.musicService?.getSnapshot(session.guildId) ||
        this.guildVoiceManager.hasActiveLease(session.guildId, 'music'),
    );

    return {
      guildId: session.guildId,
      voiceChannelId: session.voiceChannelId,
      humanCount: session.humanCount,
      triggerMode: session.humanCount >= 2 ? 'multi_wake_word' : 'solo_hands_free',
      hotWindowActive: remainingMs > 0,
      hotWindowRemainingSec: Math.ceil(remainingMs / 1000),
      activeTurnSpeakerId: session.activeTurnSpeakerId,
      isTtsPlaying: session.lease.isTtsPlaying(),
      musicActive,
      llmModelOverride: cfg?.llm.modelOverride ?? null,
      ttsModel: cfg?.tts.model ?? 'unknown',
      dailyTtsUsedChars: this.quotaTracker.getUsedChars(session.guildId),
      dailyTtsSoftLimit: cfg?.tts.dailyCharSoftLimit ?? 0,
      rollingTranscriptCount: session.rollingTranscripts.length,
      connectedAtMs: session.connectedAtMs,
    };
  }
}
