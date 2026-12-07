import fs from 'node:fs';
import { isRecord } from '../../utils/common.js';

export type SttLanguage = 'auto' | 'zh' | 'en' | 'ja' | 'ko' | 'yue';

export interface SttRuntimeConfig {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly language: SttLanguage;
  readonly useItn: boolean;
  readonly ignoredNonSpeechEvents: readonly string[];
}

export interface VadRuntimeConfig {
  readonly silenceDurationMs: number;
  readonly minSpeechDurationMs: number;
  readonly maxUtteranceDurationMs: number;
  readonly rmsSilenceThreshold: number;
  readonly minActiveFrameRatio: number;
}

export interface BargeInRuntimeConfig {
  readonly enabled: boolean;
  readonly soloContinuousSpeechMs: number;
  readonly multiActiveSpeakerSpeechMs: number;
  readonly bargeInRmsThreshold: number;
  readonly maxGapMs: number;
}

export type MultiUserHotWindowScope = 'active_speaker' | 'all_speakers';

export interface ConversationRuntimeConfig {
  readonly wakeWords: readonly string[];
  readonly stopPhrases: readonly string[];
  readonly leavePhrases: readonly string[];
  readonly allowNonAdminVoiceLeave: boolean;
  readonly hotWindowSec: number;
  readonly multiUserHotWindowScope: MultiUserHotWindowScope;
  readonly rollingContextMaxTurns: number;
  readonly rollingContextMaxAgeSec: number;
  readonly emptyChannelAutoLeaveSec: number;
  readonly idleAutoLeaveSec: number;
  readonly echoUserTranscriptToTextChat: boolean;
  readonly voiceReplyStyleHint: string;
}

export interface HotwordRegexRule {
  readonly pattern: string;
  readonly flags: string;
  readonly replacement: string;
}

export interface HotwordRuntimeConfig {
  readonly exactReplacements: Readonly<Record<string, string>>;
  readonly regexReplacements: readonly HotwordRegexRule[];
}

export interface VoiceLlmRuntimeConfig {
  readonly modelOverride: string | null;
}

export type FishTtsFormat = 'mp3' | 'opus' | 'wav' | 'pcm';
export type FishTtsLatency = 'normal' | 'balanced';

export interface FishTtsRuntimeConfig {
  readonly baseUrl: string;
  readonly endpointPath: string;
  readonly model: string;
  readonly referenceId: string;
  readonly format: FishTtsFormat;
  readonly latency: FishTtsLatency;
  readonly normalize: boolean;
  readonly speed: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly sentencePrefetchConcurrency: number;
  readonly opusBitrateKbps: number;
  readonly dailyCharSoftLimit: number;
  readonly maxCharsPerTurn: number;
}

export interface DialogueExtractorRuntimeConfig {
  readonly quotePairs: ReadonlyArray<readonly [string, string]>;
  readonly narrationPatterns: readonly string[];
  readonly minSentenceChars: number;
  readonly firstChunkMaxChars: number;
}

export interface VoiceChatRuntimeConfig {
  readonly version: number;
  readonly stt: SttRuntimeConfig;
  readonly vad: VadRuntimeConfig;
  readonly bargeIn: BargeInRuntimeConfig;
  readonly conversation: ConversationRuntimeConfig;
  readonly hotwords: HotwordRuntimeConfig;
  readonly llm: VoiceLlmRuntimeConfig;
  readonly tts: FishTtsRuntimeConfig;
  readonly dialogueExtractor: DialogueExtractorRuntimeConfig;
}

export type VoiceConfigParseResult =
  | { readonly ok: true; readonly config: VoiceChatRuntimeConfig }
  | { readonly ok: false; readonly error: string };

const VALID_STT_LANGUAGES: ReadonlySet<string> = new Set(['auto', 'zh', 'en', 'ja', 'ko', 'yue']);
const VALID_HOT_WINDOW_SCOPES: ReadonlySet<string> = new Set(['active_speaker', 'all_speakers']);
const VALID_TTS_FORMATS: ReadonlySet<string> = new Set(['mp3', 'opus', 'wav', 'pcm']);
const VALID_TTS_LATENCIES: ReadonlySet<string> = new Set(['normal', 'balanced']);

function fail(message: string): VoiceConfigParseResult {
  return { ok: false, error: message };
}

function readRecord(parent: Record<string, unknown>, key: string, prefix: string): Record<string, unknown> | string {
  const value = parent[key];
  if (!isRecord(value)) {
    return `${prefix}${key} must be an object`;
  }
  return value;
}

function readNonEmptyString(parent: Record<string, unknown>, key: string, prefix: string): string | { err: string } {
  const value = parent[key];
  if (typeof value !== 'string' || !value.trim()) {
    return { err: `${prefix}${key} must be a non-empty string` };
  }
  return value.trim();
}

function readString(parent: Record<string, unknown>, key: string, prefix: string): string | { err: string } {
  const value = parent[key];
  if (typeof value !== 'string') {
    return { err: `${prefix}${key} must be a string` };
  }
  return value;
}

function readBoolean(parent: Record<string, unknown>, key: string, prefix: string): boolean | { err: string } {
  const value = parent[key];
  if (typeof value !== 'boolean') {
    return { err: `${prefix}${key} must be a boolean` };
  }
  return value;
}

function readNumber(
  parent: Record<string, unknown>,
  key: string,
  prefix: string,
  bounds: { min?: number; exclusiveMin?: number; max?: number; integer?: boolean },
): number | { err: string } {
  const value = parent[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { err: `${prefix}${key} must be a finite number` };
  }
  if (bounds.integer && !Number.isInteger(value)) {
    return { err: `${prefix}${key} must be an integer` };
  }
  if (bounds.min !== undefined && value < bounds.min) {
    return { err: `${prefix}${key} must be >= ${bounds.min}` };
  }
  if (bounds.exclusiveMin !== undefined && value <= bounds.exclusiveMin) {
    return { err: `${prefix}${key} must be > ${bounds.exclusiveMin}` };
  }
  if (bounds.max !== undefined && value > bounds.max) {
    return { err: `${prefix}${key} must be <= ${bounds.max}` };
  }
  return value;
}

function readStringArray(
  parent: Record<string, unknown>,
  key: string,
  prefix: string,
): readonly string[] | { err: string } {
  const value = parent[key];
  if (!Array.isArray(value)) {
    return { err: `${prefix}${key} must be an array of strings` };
  }
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'string' || !item.trim()) {
      return { err: `${prefix}${key}[${i}] must be a non-empty string` };
    }
    result.push(item.trim());
  }
  return result;
}

function readHttpUrl(parent: Record<string, unknown>, key: string, prefix: string): string | { err: string } {
  const raw = readNonEmptyString(parent, key, prefix);
  if (typeof raw !== 'string') return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { err: `${prefix}${key} must use http:// or https://` };
    }
  } catch {
    return { err: `${prefix}${key} must be a valid URL` };
  }
  return raw.replace(/\/+$/, '');
}

function isErrObj(val: unknown): val is { err: string } {
  return isRecord(val) && typeof val['err'] === 'string';
}

export function parseVoiceChatRuntimeConfig(raw: unknown): VoiceConfigParseResult {
  if (!isRecord(raw)) {
    return fail('root config must be a JSON object');
  }

  const version = readNumber(raw, 'version', '', { min: 1, integer: true });
  if (isErrObj(version)) return fail(version.err);

  // stt
  const sttObj = readRecord(raw, 'stt', '');
  if (typeof sttObj === 'string') return fail(sttObj);
  const sttBaseUrl = readHttpUrl(sttObj, 'baseUrl', 'stt.');
  if (isErrObj(sttBaseUrl)) return fail(sttBaseUrl.err);
  const sttTimeoutMs = readNumber(sttObj, 'timeoutMs', 'stt.', { exclusiveMin: 0 });
  if (isErrObj(sttTimeoutMs)) return fail(sttTimeoutMs.err);
  const sttLanguageRaw = readNonEmptyString(sttObj, 'language', 'stt.');
  if (isErrObj(sttLanguageRaw)) return fail(sttLanguageRaw.err);
  if (!VALID_STT_LANGUAGES.has(sttLanguageRaw)) {
    return fail(`stt.language must be one of: ${[...VALID_STT_LANGUAGES].join(', ')}`);
  }
  const sttUseItn = readBoolean(sttObj, 'useItn', 'stt.');
  if (isErrObj(sttUseItn)) return fail(sttUseItn.err);
  const ignoredNonSpeechEvents = readStringArray(sttObj, 'ignoredNonSpeechEvents', 'stt.');
  if (isErrObj(ignoredNonSpeechEvents)) return fail(ignoredNonSpeechEvents.err);

  // vad
  const vadObj = readRecord(raw, 'vad', '');
  if (typeof vadObj === 'string') return fail(vadObj);
  const silenceDurationMs = readNumber(vadObj, 'silenceDurationMs', 'vad.', { exclusiveMin: 0 });
  if (isErrObj(silenceDurationMs)) return fail(silenceDurationMs.err);
  const minSpeechDurationMs = readNumber(vadObj, 'minSpeechDurationMs', 'vad.', { exclusiveMin: 0 });
  if (isErrObj(minSpeechDurationMs)) return fail(minSpeechDurationMs.err);
  const maxUtteranceDurationMs = readNumber(vadObj, 'maxUtteranceDurationMs', 'vad.', {
    min: minSpeechDurationMs,
  });
  if (isErrObj(maxUtteranceDurationMs)) return fail(maxUtteranceDurationMs.err);
  const rmsSilenceThreshold = readNumber(vadObj, 'rmsSilenceThreshold', 'vad.', { min: 0 });
  if (isErrObj(rmsSilenceThreshold)) return fail(rmsSilenceThreshold.err);
  const minActiveFrameRatio = readNumber(vadObj, 'minActiveFrameRatio', 'vad.', { min: 0, max: 1 });
  if (isErrObj(minActiveFrameRatio)) return fail(minActiveFrameRatio.err);

  // bargeIn
  const bargeObj = readRecord(raw, 'bargeIn', '');
  if (typeof bargeObj === 'string') return fail(bargeObj);
  const bargeEnabled = readBoolean(bargeObj, 'enabled', 'bargeIn.');
  if (isErrObj(bargeEnabled)) return fail(bargeEnabled.err);
  const soloContinuousSpeechMs = readNumber(bargeObj, 'soloContinuousSpeechMs', 'bargeIn.', {
    exclusiveMin: 0,
  });
  if (isErrObj(soloContinuousSpeechMs)) return fail(soloContinuousSpeechMs.err);
  const multiActiveSpeakerSpeechMs = readNumber(bargeObj, 'multiActiveSpeakerSpeechMs', 'bargeIn.', {
    exclusiveMin: 0,
  });
  if (isErrObj(multiActiveSpeakerSpeechMs)) return fail(multiActiveSpeakerSpeechMs.err);
  const bargeInRmsThreshold = readNumber(bargeObj, 'bargeInRmsThreshold', 'bargeIn.', { min: 0 });
  if (isErrObj(bargeInRmsThreshold)) return fail(bargeInRmsThreshold.err);
  const maxGapMs = readNumber(bargeObj, 'maxGapMs', 'bargeIn.', { min: 0 });
  if (isErrObj(maxGapMs)) return fail(maxGapMs.err);

  // conversation
  const convObj = readRecord(raw, 'conversation', '');
  if (typeof convObj === 'string') return fail(convObj);
  const wakeWords = readStringArray(convObj, 'wakeWords', 'conversation.');
  if (isErrObj(wakeWords)) return fail(wakeWords.err);
  const stopPhrases = readStringArray(convObj, 'stopPhrases', 'conversation.');
  if (isErrObj(stopPhrases)) return fail(stopPhrases.err);
  const leavePhrases = readStringArray(convObj, 'leavePhrases', 'conversation.');
  if (isErrObj(leavePhrases)) return fail(leavePhrases.err);
  const allowNonAdminVoiceLeave = readBoolean(convObj, 'allowNonAdminVoiceLeave', 'conversation.');
  if (isErrObj(allowNonAdminVoiceLeave)) return fail(allowNonAdminVoiceLeave.err);
  const hotWindowSec = readNumber(convObj, 'hotWindowSec', 'conversation.', { min: 0 });
  if (isErrObj(hotWindowSec)) return fail(hotWindowSec.err);
  const hotScopeRaw = readNonEmptyString(convObj, 'multiUserHotWindowScope', 'conversation.');
  if (isErrObj(hotScopeRaw)) return fail(hotScopeRaw.err);
  if (!VALID_HOT_WINDOW_SCOPES.has(hotScopeRaw)) {
    return fail(
      `conversation.multiUserHotWindowScope must be one of: ${[...VALID_HOT_WINDOW_SCOPES].join(', ')}`,
    );
  }
  const rollingContextMaxTurns = readNumber(convObj, 'rollingContextMaxTurns', 'conversation.', {
    min: 0,
    integer: true,
  });
  if (isErrObj(rollingContextMaxTurns)) return fail(rollingContextMaxTurns.err);
  const rollingContextMaxAgeSec = readNumber(convObj, 'rollingContextMaxAgeSec', 'conversation.', {
    min: 0,
  });
  if (isErrObj(rollingContextMaxAgeSec)) return fail(rollingContextMaxAgeSec.err);
  const emptyChannelAutoLeaveSec = readNumber(convObj, 'emptyChannelAutoLeaveSec', 'conversation.', {
    min: 0,
  });
  if (isErrObj(emptyChannelAutoLeaveSec)) return fail(emptyChannelAutoLeaveSec.err);
  const idleAutoLeaveSec = readNumber(convObj, 'idleAutoLeaveSec', 'conversation.', { min: 0 });
  if (isErrObj(idleAutoLeaveSec)) return fail(idleAutoLeaveSec.err);
  let echoUserTranscriptToTextChat = true;
  if (convObj['echoUserTranscriptToTextChat'] !== undefined) {
    const parsedEcho = readBoolean(convObj, 'echoUserTranscriptToTextChat', 'conversation.');
    if (isErrObj(parsedEcho)) return fail(parsedEcho.err);
    echoUserTranscriptToTextChat = parsedEcho;
  }
  const voiceReplyStyleHint = readString(convObj, 'voiceReplyStyleHint', 'conversation.');
  if (isErrObj(voiceReplyStyleHint)) return fail(voiceReplyStyleHint.err);

  // hotwords
  const hwObj = readRecord(raw, 'hotwords', '');
  if (typeof hwObj === 'string') return fail(hwObj);
  const exactObj = readRecord(hwObj, 'exactReplacements', 'hotwords.');
  if (typeof exactObj === 'string') return fail(exactObj);
  const exactReplacements: Record<string, string> = {};
  for (const [k, v] of Object.entries(exactObj)) {
    if (!k.trim()) {
      return fail('hotwords.exactReplacements keys must be non-empty strings');
    }
    if (typeof v !== 'string') {
      return fail(`hotwords.exactReplacements["${k}"] must be a string`);
    }
    exactReplacements[k] = v;
  }
  const regexListRaw = hwObj['regexReplacements'];
  if (!Array.isArray(regexListRaw)) {
    return fail('hotwords.regexReplacements must be an array');
  }
  const regexReplacements: HotwordRegexRule[] = [];
  for (let i = 0; i < regexListRaw.length; i++) {
    const item = regexListRaw[i];
    if (!isRecord(item)) {
      return fail(`hotwords.regexReplacements[${i}] must be an object`);
    }
    const pattern = readNonEmptyString(item, 'pattern', `hotwords.regexReplacements[${i}].`);
    if (isErrObj(pattern)) return fail(pattern.err);
    const flags = readString(item, 'flags', `hotwords.regexReplacements[${i}].`);
    if (isErrObj(flags)) return fail(flags.err);
    const replacement = readString(item, 'replacement', `hotwords.regexReplacements[${i}].`);
    if (isErrObj(replacement)) return fail(replacement.err);
    regexReplacements.push({ pattern, flags, replacement });
  }

  // llm (optional for backward compatibility; defaults to { modelOverride: null })
  let llmModelOverride: string | null = null;
  if (raw['llm'] !== undefined) {
    const llmObj = readRecord(raw, 'llm', '');
    if (typeof llmObj === 'string') return fail(llmObj);
    const overrideRaw = llmObj['modelOverride'];
    if (overrideRaw === null) {
      llmModelOverride = null;
    } else if (typeof overrideRaw === 'string' && overrideRaw.trim()) {
      llmModelOverride = overrideRaw.trim();
    } else {
      return fail('llm.modelOverride must be null or a non-empty string');
    }
  }

  // tts
  const ttsObj = readRecord(raw, 'tts', '');
  if (typeof ttsObj === 'string') return fail(ttsObj);
  const ttsBaseUrl = readHttpUrl(ttsObj, 'baseUrl', 'tts.');
  if (isErrObj(ttsBaseUrl)) return fail(ttsBaseUrl.err);
  const endpointPathRaw = readNonEmptyString(ttsObj, 'endpointPath', 'tts.');
  if (isErrObj(endpointPathRaw)) return fail(endpointPathRaw.err);
  const endpointPath = endpointPathRaw.startsWith('/') ? endpointPathRaw : `/${endpointPathRaw}`;
  const model = readNonEmptyString(ttsObj, 'model', 'tts.');
  if (isErrObj(model)) return fail(model.err);
  const referenceId = readNonEmptyString(ttsObj, 'referenceId', 'tts.');
  if (isErrObj(referenceId)) return fail(referenceId.err);
  const formatRaw = readNonEmptyString(ttsObj, 'format', 'tts.');
  if (isErrObj(formatRaw)) return fail(formatRaw.err);
  if (!VALID_TTS_FORMATS.has(formatRaw)) {
    return fail(`tts.format must be one of: ${[...VALID_TTS_FORMATS].join(', ')}`);
  }
  const latencyRaw = readNonEmptyString(ttsObj, 'latency', 'tts.');
  if (isErrObj(latencyRaw)) return fail(latencyRaw.err);
  if (!VALID_TTS_LATENCIES.has(latencyRaw)) {
    return fail(`tts.latency must be one of: ${[...VALID_TTS_LATENCIES].join(', ')}`);
  }
  const normalize = readBoolean(ttsObj, 'normalize', 'tts.');
  if (isErrObj(normalize)) return fail(normalize.err);
  const speed = readNumber(ttsObj, 'speed', 'tts.', { exclusiveMin: 0 });
  if (isErrObj(speed)) return fail(speed.err);
  const ttsTimeoutMs = readNumber(ttsObj, 'timeoutMs', 'tts.', { exclusiveMin: 0 });
  if (isErrObj(ttsTimeoutMs)) return fail(ttsTimeoutMs.err);
  const maxRetries = readNumber(ttsObj, 'maxRetries', 'tts.', { min: 0, integer: true });
  if (isErrObj(maxRetries)) return fail(maxRetries.err);
  const sentencePrefetchConcurrency = readNumber(ttsObj, 'sentencePrefetchConcurrency', 'tts.', {
    min: 1,
    integer: true,
  });
  if (isErrObj(sentencePrefetchConcurrency)) return fail(sentencePrefetchConcurrency.err);
  const opusBitrateKbps = readNumber(ttsObj, 'opusBitrateKbps', 'tts.', { exclusiveMin: 0 });
  if (isErrObj(opusBitrateKbps)) return fail(opusBitrateKbps.err);
  const dailyCharSoftLimit = readNumber(ttsObj, 'dailyCharSoftLimit', 'tts.', {
    min: 0,
    integer: true,
  });
  if (isErrObj(dailyCharSoftLimit)) return fail(dailyCharSoftLimit.err);
  const maxCharsPerTurn = readNumber(ttsObj, 'maxCharsPerTurn', 'tts.', {
    min: 1,
    integer: true,
  });
  if (isErrObj(maxCharsPerTurn)) return fail(maxCharsPerTurn.err);

  // dialogueExtractor
  const dlgObj = readRecord(raw, 'dialogueExtractor', '');
  if (typeof dlgObj === 'string') return fail(dlgObj);
  const quotePairsRaw = dlgObj['quotePairs'];
  if (!Array.isArray(quotePairsRaw) || quotePairsRaw.length === 0) {
    return fail('dialogueExtractor.quotePairs must be a non-empty array of [open, close] tuples');
  }
  const quotePairs: Array<readonly [string, string]> = [];
  for (let i = 0; i < quotePairsRaw.length; i++) {
    const pair = quotePairsRaw[i];
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== 'string' ||
      typeof pair[1] !== 'string' ||
      !pair[0] ||
      !pair[1]
    ) {
      return fail(`dialogueExtractor.quotePairs[${i}] must be a 2-tuple of non-empty strings`);
    }
    quotePairs.push([pair[0], pair[1]]);
  }
  const narrationPatterns = readStringArray(dlgObj, 'narrationPatterns', 'dialogueExtractor.');
  if (isErrObj(narrationPatterns)) return fail(narrationPatterns.err);
  const minSentenceChars = readNumber(dlgObj, 'minSentenceChars', 'dialogueExtractor.', {
    min: 1,
    integer: true,
  });
  if (isErrObj(minSentenceChars)) return fail(minSentenceChars.err);
  const firstChunkMaxChars = readNumber(dlgObj, 'firstChunkMaxChars', 'dialogueExtractor.', {
    min: 1,
    integer: true,
  });
  if (isErrObj(firstChunkMaxChars)) return fail(firstChunkMaxChars.err);

  return {
    ok: true,
    config: {
      version,
      stt: {
        baseUrl: sttBaseUrl,
        timeoutMs: sttTimeoutMs,
        language: sttLanguageRaw as SttLanguage,
        useItn: sttUseItn,
        ignoredNonSpeechEvents,
      },
      vad: {
        silenceDurationMs,
        minSpeechDurationMs,
        maxUtteranceDurationMs,
        rmsSilenceThreshold,
        minActiveFrameRatio,
      },
      bargeIn: {
        enabled: bargeEnabled,
        soloContinuousSpeechMs,
        multiActiveSpeakerSpeechMs,
        bargeInRmsThreshold,
        maxGapMs,
      },
      conversation: {
        wakeWords,
        stopPhrases,
        leavePhrases,
        allowNonAdminVoiceLeave,
        hotWindowSec,
        multiUserHotWindowScope: hotScopeRaw as MultiUserHotWindowScope,
        rollingContextMaxTurns,
        rollingContextMaxAgeSec,
        emptyChannelAutoLeaveSec,
        idleAutoLeaveSec,
        echoUserTranscriptToTextChat,
        voiceReplyStyleHint,
      },
      hotwords: {
        exactReplacements,
        regexReplacements,
      },
      llm: {
        modelOverride: llmModelOverride,
      },
      tts: {
        baseUrl: ttsBaseUrl,
        endpointPath,
        model,
        referenceId,
        format: formatRaw as FishTtsFormat,
        latency: latencyRaw as FishTtsLatency,
        normalize,
        speed,
        timeoutMs: ttsTimeoutMs,
        maxRetries,
        sentencePrefetchConcurrency,
        opusBitrateKbps,
        dailyCharSoftLimit,
        maxCharsPerTurn,
      },
      dialogueExtractor: {
        quotePairs,
        narrationPatterns,
        minSentenceChars,
        firstChunkMaxChars,
      },
    },
  };
}

export interface VoiceConfigStoreOptions {
  readonly logger?: { warn: (message: string) => void };
}

/**
 * File-first mtime-hot-reloading config store for external `data/voice-chat.json`.
 * Retains last known-good snapshot if a subsequent hot-reload edit is invalid.
 */
export class VoiceChatConfigStore {
  private lastCheckedMtimeMs = -1;
  private cachedConfig: VoiceChatRuntimeConfig | null = null;
  private lastError: string | null = null;
  private readonly warnFn: (message: string) => void;

  constructor(
    private readonly filePath: string,
    options?: VoiceConfigStoreOptions,
  ) {
    this.warnFn = options?.logger?.warn ?? ((msg: string) => console.warn(msg));
  }

  getFilePath(): string {
    return this.filePath;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getConfig(): VoiceChatRuntimeConfig | null {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const errMsg =
        code === 'ENOENT'
          ? `Voice chat config file not found: ${this.filePath}`
          : `Failed to stat voice chat config (${this.filePath}): ${err instanceof Error ? err.message : String(err)}`;
      if (this.cachedConfig !== null && this.lastError !== errMsg) {
        this.warnFn(`[voice:config] ${errMsg}; retaining last known-good config`);
      }
      this.lastError = errMsg;
      this.lastCheckedMtimeMs = -1;
      return this.cachedConfig;
    }

    if (stat.mtimeMs === this.lastCheckedMtimeMs) {
      return this.cachedConfig;
    }

    this.lastCheckedMtimeMs = stat.mtimeMs;

    let parsedJson: unknown;
    try {
      const rawText = fs.readFileSync(this.filePath, 'utf8');
      parsedJson = JSON.parse(rawText) as unknown;
    } catch (err) {
      const errMsg = `Failed to parse voice chat config JSON (${this.filePath}): ${err instanceof Error ? err.message : String(err)}`;
      this.lastError = errMsg;
      if (this.cachedConfig !== null) {
        this.warnFn(`[voice:config] ${errMsg}; retaining last known-good config`);
      }
      return this.cachedConfig;
    }

    const validated = parseVoiceChatRuntimeConfig(parsedJson);
    if (!validated.ok) {
      const errMsg = `Invalid voice chat config (${this.filePath}): ${validated.error}`;
      this.lastError = errMsg;
      if (this.cachedConfig !== null) {
        this.warnFn(`[voice:config] ${errMsg}; retaining last known-good config`);
      }
      return this.cachedConfig;
    }

    this.cachedConfig = validated.config;
    this.lastError = null;
    return this.cachedConfig;
  }
}
