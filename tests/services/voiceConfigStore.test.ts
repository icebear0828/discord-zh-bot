import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VoiceChatConfigStore,
  parseVoiceChatRuntimeConfig,
  type VoiceChatRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';

function createValidConfigObject(): Record<string, unknown> {
  return {
    version: 1,
    stt: {
      baseUrl: 'http://127.0.0.1:18765/',
      timeoutMs: 8000,
      language: 'auto',
      useItn: true,
      ignoredNonSpeechEvents: ['BGM', 'Applause', 'Laughter'],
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
      wakeWords: ['小助手'],
      stopPhrases: ['闭嘴', '别说了'],
      leavePhrases: ['退出语音', '下麦'],
      allowNonAdminVoiceLeave: false,
      hotWindowSec: 25,
      multiUserHotWindowScope: 'active_speaker',
      rollingContextMaxTurns: 15,
      rollingContextMaxAgeSec: 300,
      emptyChannelAutoLeaveSec: 60,
      idleAutoLeaveSec: 600,
      voiceReplyStyleHint: '[语音提示]',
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
      baseUrl: 'https://api.fish.audio/',
      endpointPath: '/v1/tts',
      model: 'test-tts-model',
      referenceId: 'test-ref-id-001',
      format: 'mp3',
      latency: 'balanced',
      normalize: true,
      speed: 1.0,
      timeoutMs: 15000,
      maxRetries: 1,
      sentencePrefetchConcurrency: 2,
      opusBitrateKbps: 128,
      dailyCharSoftLimit: 20000,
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
      minSentenceChars: 6,
      firstChunkMaxChars: 36,
    },
  };
}

describe('VoiceChatConfigStore', () => {
  const tempDirs: string[] = [];

  function makeTempFilePath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cfg-test-'));
    tempDirs.push(dir);
    return path.join(dir, 'voice-chat.json');
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads valid JSON config and normalizes trailing slashes on URLs', () => {
    const filePath = makeTempFilePath();
    fs.writeFileSync(filePath, JSON.stringify(createValidConfigObject(), null, 2), 'utf8');

    const store = new VoiceChatConfigStore(filePath);
    expect(store.getFilePath()).toBe(filePath);

    const cfg = store.getConfig();
    expect(cfg).not.toBeNull();
    expect(store.getLastError()).toBeNull();
    expect(cfg?.version).toBe(1);
    expect(cfg?.stt.baseUrl).toBe('http://127.0.0.1:18765');
    expect(cfg?.tts.baseUrl).toBe('https://api.fish.audio');
    expect(cfg?.tts.model).toBe('test-tts-model');
    expect(cfg?.tts.referenceId).toBe('test-ref-id-001');
    expect(cfg?.conversation.wakeWords).toEqual(['小助手']);
    expect(cfg?.vad.silenceDurationMs).toBe(550);
  });

  it('parses the committed config/voice-chat.example.json cleanly', () => {
    const examplePath = path.resolve(process.cwd(), 'config/voice-chat.example.json');
    const store = new VoiceChatConfigStore(examplePath);
    const cfg = store.getConfig();
    expect(cfg).not.toBeNull();
    expect(store.getLastError()).toBeNull();
    expect(cfg?.tts.referenceId).toBe('replace-with-fish-reference-id');
    expect(cfg?.conversation.wakeWords).toEqual(['小助手']);
    expect(cfg?.conversation.echoUserTranscriptToTextChat).toBe(true);
    expect(cfg?.conversation.rollingContextMaxAgeSec).toBe(1800);
    expect(cfg?.llm.modelOverride).toBeNull();
  });

  it('parses conversation.echoUserTranscriptToTextChat as boolean with backward-compatible true default and rejects invalid types', () => {
    // 1. Omitted -> defaults cleanly to true
    const omitted = createValidConfigObject();
    delete (omitted['conversation'] as Record<string, unknown>)['echoUserTranscriptToTextChat'];
    const omittedRes = parseVoiceChatRuntimeConfig(omitted);
    expect(omittedRes.ok).toBe(true);
    if (omittedRes.ok) {
      expect(omittedRes.config.conversation.echoUserTranscriptToTextChat).toBe(true);
    }

    // 2. Explicit true -> true
    const explicitTrue = createValidConfigObject();
    (explicitTrue['conversation'] as Record<string, unknown>)['echoUserTranscriptToTextChat'] = true;
    const trueRes = parseVoiceChatRuntimeConfig(explicitTrue);
    expect(trueRes.ok).toBe(true);
    if (trueRes.ok) {
      expect(trueRes.config.conversation.echoUserTranscriptToTextChat).toBe(true);
    }

    // 3. Explicit false -> false
    const explicitFalse = createValidConfigObject();
    (explicitFalse['conversation'] as Record<string, unknown>)['echoUserTranscriptToTextChat'] = false;
    const falseRes = parseVoiceChatRuntimeConfig(explicitFalse);
    expect(falseRes.ok).toBe(true);
    if (falseRes.ok) {
      expect(falseRes.config.conversation.echoUserTranscriptToTextChat).toBe(false);
    }

    // 4. Invalid non-boolean values -> rejected
    const invalidValues: unknown[] = [null, 'true', 'false', 1, 0, {}, []];
    for (const badVal of invalidValues) {
      const candidate = createValidConfigObject();
      (candidate['conversation'] as Record<string, unknown>)['echoUserTranscriptToTextChat'] = badVal;
      const res = parseVoiceChatRuntimeConfig(candidate);
      expect(res.ok, `expected invalid echoUserTranscriptToTextChat=${JSON.stringify(badVal)}`).toBe(false);
    }
  });

  it('parses llm.modelOverride as trimmed string, null, omitted backward-compatible default, and rejects invalid values', () => {
    // 1. Omitted llm section -> defaults cleanly to { modelOverride: null }
    const omitted = createValidConfigObject();
    delete omitted['llm'];
    const omittedRes = parseVoiceChatRuntimeConfig(omitted);
    expect(omittedRes.ok).toBe(true);
    if (omittedRes.ok) {
      expect(omittedRes.config.llm).toEqual({ modelOverride: null });
    }

    // 2. Explicit null -> { modelOverride: null }
    const explicitNull = createValidConfigObject();
    explicitNull['llm'] = { modelOverride: null };
    const nullRes = parseVoiceChatRuntimeConfig(explicitNull);
    expect(nullRes.ok).toBe(true);
    if (nullRes.ok) {
      expect(nullRes.config.llm).toEqual({ modelOverride: null });
    }

    // 3. Trimmed non-empty string -> preserved trimmed value
    const explicitModel = createValidConfigObject();
    explicitModel['llm'] = { modelOverride: '  paid/gemini-voice-fast  ' };
    const modelRes = parseVoiceChatRuntimeConfig(explicitModel);
    expect(modelRes.ok).toBe(true);
    if (modelRes.ok) {
      expect(modelRes.config.llm).toEqual({ modelOverride: 'paid/gemini-voice-fast' });
    }

    // 4. Invalid types / empty string / missing field -> rejected
    const invalidCases: unknown[] = [
      null,
      'paid/gemini-voice-fast',
      {},
      { modelOverride: '' },
      { modelOverride: '   ' },
      { modelOverride: 123 },
      { modelOverride: true },
    ];
    for (const badLlm of invalidCases) {
      const candidate = createValidConfigObject();
      candidate['llm'] = badLlm;
      const res = parseVoiceChatRuntimeConfig(candidate);
      expect(res.ok, `expected invalid llm=${JSON.stringify(badLlm)}`).toBe(false);
    }
  });

  it('returns null and sets diagnostic lastError when file is missing at boot', () => {
    const filePath = makeTempFilePath();
    const store = new VoiceChatConfigStore(filePath);

    expect(store.getConfig()).toBeNull();
    expect(store.getLastError()).toMatch(/not found|ENOENT|missing/i);
  });

  it('returns null at boot when schema validation fails', () => {
    const filePath = makeTempFilePath();
    const invalid = createValidConfigObject();
    delete invalid['tts'];
    fs.writeFileSync(filePath, JSON.stringify(invalid), 'utf8');

    const store = new VoiceChatConfigStore(filePath);
    expect(store.getConfig()).toBeNull();
    expect(store.getLastError()).toMatch(/tts/i);
  });

  it('hot-reloads updated wakeWords and thresholds when mtimeMs changes', () => {
    const filePath = makeTempFilePath();
    const initial = createValidConfigObject();
    fs.writeFileSync(filePath, JSON.stringify(initial), 'utf8');
    const baseTime = new Date(Date.now() - 10_000);
    fs.utimesSync(filePath, baseTime, baseTime);

    const store = new VoiceChatConfigStore(filePath);
    const first = store.getConfig();
    expect(first?.conversation.wakeWords).toEqual(['小助手']);
    expect(first?.vad.silenceDurationMs).toBe(550);

    // Same mtime returns cached reference
    expect(store.getConfig()).toBe(first);

    // Modify file and bump mtime
    const updated = createValidConfigObject();
    (updated['conversation'] as Record<string, unknown>)['wakeWords'] = ['白虎姬', '小姬'];
    (updated['vad'] as Record<string, unknown>)['silenceDurationMs'] = 700;
    (updated['bargeIn'] as Record<string, unknown>)['soloContinuousSpeechMs'] = 450;
    fs.writeFileSync(filePath, JSON.stringify(updated), 'utf8');
    const newerTime = new Date(Date.now() + 5_000);
    fs.utimesSync(filePath, newerTime, newerTime);

    const reloaded = store.getConfig();
    expect(reloaded).not.toBe(first);
    expect(reloaded?.conversation.wakeWords).toEqual(['白虎姬', '小姬']);
    expect(reloaded?.vad.silenceDurationMs).toBe(700);
    expect(reloaded?.bargeIn.soloContinuousSpeechMs).toBe(450);
    expect(store.getLastError()).toBeNull();
  });

  it('retains last known-good config and logs warning when hot-reload introduces malformed JSON', () => {
    const filePath = makeTempFilePath();
    fs.writeFileSync(filePath, JSON.stringify(createValidConfigObject()), 'utf8');
    const t1 = new Date(Date.now() - 10_000);
    fs.utimesSync(filePath, t1, t1);

    const warnSpy = vi.fn();
    const store = new VoiceChatConfigStore(filePath, { logger: { warn: warnSpy } });
    const goodCfg: VoiceChatRuntimeConfig | null = store.getConfig();
    expect(goodCfg).not.toBeNull();

    // Corrupt JSON on hot reload
    fs.writeFileSync(filePath, '{ broken json !!!', 'utf8');
    const t2 = new Date(Date.now() + 2_000);
    fs.utimesSync(filePath, t2, t2);

    const afterCorrupt = store.getConfig();
    expect(afterCorrupt).toBe(goodCfg);
    expect(store.getLastError()).toMatch(/JSON|parse/i);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Subsequent calls with same broken mtime should not spam warnings
    expect(store.getConfig()).toBe(goodCfg);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Fixing the JSON recovers cleanly
    const fixed = createValidConfigObject();
    (fixed['tts'] as Record<string, unknown>)['opusBitrateKbps'] = 96;
    fs.writeFileSync(filePath, JSON.stringify(fixed), 'utf8');
    const t3 = new Date(Date.now() + 5_000);
    fs.utimesSync(filePath, t3, t3);

    const recovered = store.getConfig();
    expect(recovered?.tts.opusBitrateKbps).toBe(96);
    expect(store.getLastError()).toBeNull();
  });

  it('validates enum and numeric bounds strictly in parseVoiceChatRuntimeConfig', () => {
    const badLang = createValidConfigObject();
    (badLang['stt'] as Record<string, unknown>)['language'] = 'fr';
    expect(parseVoiceChatRuntimeConfig(badLang).ok).toBe(false);

    const badRatio = createValidConfigObject();
    (badRatio['vad'] as Record<string, unknown>)['minActiveFrameRatio'] = 1.5;
    expect(parseVoiceChatRuntimeConfig(badRatio).ok).toBe(false);

    const badScope = createValidConfigObject();
    (badScope['conversation'] as Record<string, unknown>)['multiUserHotWindowScope'] = 'invalid';
    expect(parseVoiceChatRuntimeConfig(badScope).ok).toBe(false);

    const badConcurrency = createValidConfigObject();
    (badConcurrency['tts'] as Record<string, unknown>)['sentencePrefetchConcurrency'] = 0;
    expect(parseVoiceChatRuntimeConfig(badConcurrency).ok).toBe(false);

    const badQuotePairs = createValidConfigObject();
    (badQuotePairs['dialogueExtractor'] as Record<string, unknown>)['quotePairs'] = [['「']];
    expect(parseVoiceChatRuntimeConfig(badQuotePairs).ok).toBe(false);
  });
});
