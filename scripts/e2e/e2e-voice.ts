import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { DEFAULT_VOICE_CHAT_CONFIG_PATH, loadEnv } from '../../src/config/env.js';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { createBuiltinDefaultPreset } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { AiService, type RawContextMessage } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { parseChatMusicIntent } from '../../src/services/music/musicIntentParser.js';
import {
  FishTtsClient,
  type TtsTurnStreamHandle,
} from '../../src/services/voice/fishTtsClient.js';
import { IncrementalDialogueExtractor } from '../../src/services/voice/galgameDialogue.js';
import {
  applyHotwordCorrections,
  classifyVoiceControlAndWake,
} from '../../src/services/voice/hotwordAndWake.js';
import { SherpaSttClient } from '../../src/services/voice/sherpaSttClient.js';
import {
  VoiceChatConfigStore,
  type VoiceChatRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';

const MIN_OPUS_FRAMES = 20;
const MAX_STT_INFERENCE_MS = 1500;
const TTS_TURN_TIMEOUT_MS = 45_000;
const E2E_GUILD_ID = 'e2e-voice-guild';
const E2E_CHANNEL_ID = 'e2e-voice-channel';
const E2E_USER_ID = '100000000000000011';
const E2E_BOT_ID = '100000000000000099';

function transcodeToPcm16kMono(inputBytes: Buffer, inputFormat: string, ffmpegPath: string): Buffer {
  return execFileSync(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      inputFormat,
      '-i',
      'pipe:0',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { input: inputBytes },
  );
}

async function generateSpokenInputPcm(
  promptText: string,
  wavFileName: string,
  cfg: VoiceChatRuntimeConfig,
  fishClient: FishTtsClient,
  ffmpegPath: string,
): Promise<{ pcm: Buffer; source: string }> {
  const wavDir = process.env.E2E_VOICE_WAV_DIR?.trim();
  if (wavDir) {
    const wavPath = path.join(path.resolve(wavDir), wavFileName);
    if (fs.existsSync(wavPath)) {
      const wavBytes = fs.readFileSync(wavPath);
      return {
        pcm: transcodeToPcm16kMono(wavBytes, 'wav', ffmpegPath),
        source: `wav:${wavFileName}`,
      };
    }
  }

  if (fishClient.isConfigured() && cfg.tts.referenceId !== 'replace-with-fish-reference-id') {
    const stream = await fishClient.synthesizeSentenceBytes(promptText, cfg.tts);
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return {
      pcm: transcodeToPcm16kMono(Buffer.concat(chunks), cfg.tts.format, ffmpegPath),
      source: 'fish-tts',
    };
  }

  if (process.platform === 'darwin') {
    const tmpAiff = path.join(
      os.tmpdir(),
      `e2e-voice-${Date.now()}-${Math.random().toString(16).slice(2)}.aiff`,
    );
    try {
      execFileSync('say', ['-v', 'Tingting', '-o', tmpAiff, promptText]);
      const aiffBytes = fs.readFileSync(tmpAiff);
      return {
        pcm: transcodeToPcm16kMono(aiffBytes, 'aiff', ffmpegPath),
        source: 'macos-say',
      };
    } finally {
      if (fs.existsSync(tmpAiff)) {
        fs.unlinkSync(tmpAiff);
      }
    }
  }

  throw new Error(
    'No speech audio input source available: configure FISH_API_KEY + data/voice-chat.json, set E2E_VOICE_WAV_DIR, or run on macOS.',
  );
}

async function consumeOggOpusFrames(handle: TtsTurnStreamHandle): Promise<number> {
  const resource = createAudioResource(handle.opusStream, {
    inputType: StreamType.OggOpus,
  });

  let frames = 0;
  return new Promise<number>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      handle.abort();
      reject(new Error(`OggOpus decode timed out after ${TTS_TURN_TIMEOUT_MS}ms (frames=${frames})`));
    }, TTS_TURN_TIMEOUT_MS);

    const finish = (err: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        handle.abort();
        reject(err);
      } else {
        resolve(frames);
      }
    };

    resource.playStream.on('data', () => {
      frames++;
    });
    resource.playStream.once('end', () => finish(null));
    resource.playStream.once('error', (err) =>
      finish(err instanceof Error ? err : new Error(String(err))),
    );
  });
}

async function runRealVoiceTurn(params: {
  readonly label: string;
  readonly turnIndex: number;
  readonly spokenPrompt: string;
  readonly wavFileName: string;
  readonly expectedSttKeyword: string;
  readonly expectMusicPlayKeyword?: string;
  readonly channelWindow: RawContextMessage[];
  readonly cfg: VoiceChatRuntimeConfig;
  readonly sttClient: SherpaSttClient;
  readonly fishClient: FishTtsClient;
  readonly aiService: AiService;
  readonly ffmpegPath: string;
}): Promise<{ userContent: string; replyText: string }> {
  const {
    label,
    turnIndex,
    spokenPrompt,
    wavFileName,
    expectedSttKeyword,
    expectMusicPlayKeyword,
    channelWindow,
    cfg,
    sttClient,
    fishClient,
    aiService,
    ffmpegPath,
  } = params;

  const { pcm, source } = await generateSpokenInputPcm(
    spokenPrompt,
    wavFileName,
    cfg,
    fishClient,
    ffmpegPath,
  );

  const t0 = Date.now();
  const stt = await sttClient.transcribePcm16kMono(pcm, cfg.stt);
  if (!stt.ok || !stt.text.trim()) {
    throw new Error(`[Turn ${turnIndex} ${label}] STT failed or returned empty text`);
  }
  if (stt.inferenceMs >= MAX_STT_INFERENCE_MS) {
    throw new Error(
      `[Turn ${turnIndex} ${label}] STT inference too slow: ${stt.inferenceMs}ms >= ${MAX_STT_INFERENCE_MS}ms`,
    );
  }

  const corrected = applyHotwordCorrections(stt.text, cfg.hotwords).trim();
  if (!corrected.includes(expectedSttKeyword)) {
    throw new Error(
      `[Turn ${turnIndex} ${label}] Expected keyword "${expectedSttKeyword}" in corrected STT, got raw="${stt.text}" corrected="${corrected}"`,
    );
  }

  const phraseMatch = classifyVoiceControlAndWake(corrected, cfg.conversation);
  const effectivePrompt =
    phraseMatch.kind === 'wake' ? phraseMatch.strippedContent || corrected : corrected;

  if (expectMusicPlayKeyword) {
    const musicIntent = parseChatMusicIntent(effectivePrompt);
    if (
      !musicIntent ||
      musicIntent.action !== 'play' ||
      !musicIntent.query.includes(expectMusicPlayKeyword)
    ) {
      throw new Error(
        `[Turn ${turnIndex} ${label}] Expected spoken music play intent containing "${expectMusicPlayKeyword}", got effectivePrompt="${effectivePrompt}" intent=${JSON.stringify(musicIntent)}`,
      );
    }
  }

  const turnState: {
    handle: TtsTurnStreamHandle | null;
    opusFramesPromise: Promise<number> | null;
    firstAudioAtMs: number;
  } = {
    handle: null,
    opusFramesPromise: null,
    firstAudioAtMs: 0,
  };
  const spokenSentences: string[] = [];

  const enqueueSentence = (sentence: string): void => {
    spokenSentences.push(sentence);
    if (!turnState.handle) {
      const created = fishClient.createTurnStream(cfg.tts);
      turnState.handle = created;
      turnState.opusFramesPromise = consumeOggOpusFrames(created);
      void created.firstAudioReady.then((ready) => {
        if (ready && turnState.firstAudioAtMs === 0) {
          turnState.firstAudioAtMs = Date.now() - t0;
        }
      });
    }
    turnState.handle.enqueueSentence(sentence);
  };

  let extractor = new IncrementalDialogueExtractor(
    cfg.dialogueExtractor,
    cfg.tts.maxCharsPerTurn,
    enqueueSentence,
  );

  const res = await aiService.generateReply(
    {
      guildId: E2E_GUILD_ID,
      channelId: E2E_CHANNEL_ID,
      userId: E2E_USER_ID,
      userName: '语音测试员',
      userHandle: 'voice_tester',
      messageId: `e2e-voice-${turnIndex}-${Date.now()}`,
      messageTimestamp: Date.now(),
      userContent: effectivePrompt,
      channelWindow,
      voiceMode: {
        enabled: true,
        styleHint: cfg.conversation.voiceReplyStyleHint,
        ...(cfg.llm.modelOverride ? { modelOverride: cfg.llm.modelOverride } : {}),
        onCleanTextDelta: (cleanedSoFar) => {
          extractor.pushCleanedSoFar(cleanedSoFar);
        },
        onStreamReset: () => {
          turnState.handle?.abort();
          turnState.handle = null;
          turnState.opusFramesPromise = null;
          spokenSentences.length = 0;
          extractor = new IncrementalDialogueExtractor(
            cfg.dialogueExtractor,
            cfg.tts.maxCharsPerTurn,
            enqueueSentence,
          );
        },
      },
    },
    E2E_BOT_ID,
  );

  if (!res.ok) {
    turnState.handle?.abort();
    throw new Error(
      `[Turn ${turnIndex} ${label}] AI generateReply failed (${res.errorCode}): ${res.errorMessage}`,
    );
  }
  if (cfg.llm.modelOverride && res.model !== cfg.llm.modelOverride) {
    turnState.handle?.abort();
    throw new Error(
      `[Turn ${turnIndex} ${label}] Expected voice modelOverride="${cfg.llm.modelOverride}", got res.model="${res.model}"`,
    );
  }

  extractor.finish(res.spokenReplySourceText);
  if (!turnState.handle || !turnState.opusFramesPromise) {
    throw new Error(
      `[Turn ${turnIndex} ${label}] Zero spoken sentences extracted from reply: ${res.spokenReplySourceText}`,
    );
  }
  const activeHandle = turnState.handle;
  const activeFramesPromise = turnState.opusFramesPromise;
  activeHandle.endInput();

  const ready = await activeHandle.firstAudioReady;
  if (!ready) {
    activeHandle.abort();
    throw new Error(`[Turn ${turnIndex} ${label}] Fish TTS firstAudioReady resolved false`);
  }
  if (turnState.firstAudioAtMs === 0) {
    turnState.firstAudioAtMs = Date.now() - t0;
  }

  const [completion, opusFrames] = await Promise.all([activeHandle.completion, activeFramesPromise]);
  if (opusFrames < MIN_OPUS_FRAMES) {
    throw new Error(
      `[Turn ${turnIndex} ${label}] Expected >= ${MIN_OPUS_FRAMES} OggOpus frames, got ${opusFrames}`,
    );
  }

  const totalMs = Date.now() - t0;
  console.log(
    `  ✅ [Turn ${turnIndex}/3] ${label} (${source}) | STT="${corrected}" (${stt.inferenceMs}ms) | AI=${res.model} (${res.usage.latencyMs}ms) | TTS=${completion.sentenceCount}句/${completion.synthesizedChars}字 | Opus=${opusFrames}帧 | firstAudio=${turnState.firstAudioAtMs}ms total=${totalMs}ms`,
  );
  console.log(
    `     📝 全文: ${res.replyText.replace(/\s+/g, ' ').slice(0, 120)}`,
  );
  console.log(
    `     🔊 朗读: ${spokenSentences.join(' / ').slice(0, 120)}`,
  );

  return {
    userContent: effectivePrompt,
    replyText: res.replyText,
  };
}

async function verifyRefusalSafetyZeroTts(cfg: VoiceChatRuntimeConfig): Promise<void> {
  const db = createDatabase(':memory:');
  try {
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);

    const refusalFetch: typeof fetch = async () => {
      const ssePayload = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: '抱歉，我无法' } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: '协助处理这个请求。' } }] })}\n\n`,
        'data: [DONE]\n\n',
      ].join('');
      const bytes = new TextEncoder().encode(ssePayload);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );
    };

    const llmClient = new LlmClient(
      {
        baseUrl: 'https://refusal-sim.invalid/v1',
        apiKey: 'sim-key',
        model: 'paid/gemini-4-argon',
        timeoutMs: 10_000,
        fallbackModel: '',
        maxRetries: 0,
        rateLimitMaxRetries: 0,
      },
      { fetchFn: refusalFetch },
    );

    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      llmClient,
      refusalFetch,
    );

    let ttsBytesSent = 0;
    const emittedSentences: string[] = [];
    const extractor = new IncrementalDialogueExtractor(
      cfg.dialogueExtractor,
      cfg.tts.maxCharsPerTurn,
      (sentence) => {
        emittedSentences.push(sentence);
        ttsBytesSent += Buffer.byteLength(sentence, 'utf8');
      },
    );

    const res = await aiService.generateReply(
      {
        guildId: 'e2e-refusal-guild',
        channelId: 'e2e-refusal-chan',
        userId: E2E_USER_ID,
        userName: '测试员',
        messageId: 'refusal-check-1',
        userContent: '触发模拟安全拒答检查',
        voiceMode: {
          enabled: true,
          styleHint: cfg.conversation.voiceReplyStyleHint,
          ...(cfg.llm.modelOverride ? { modelOverride: cfg.llm.modelOverride } : {}),
          onCleanTextDelta: (cleanedSoFar) => {
            extractor.pushCleanedSoFar(cleanedSoFar);
          },
          onStreamReset: () => {
            emittedSentences.length = 0;
            ttsBytesSent = 0;
          },
        },
      },
      E2E_BOT_ID,
    );

    if (res.ok) {
      throw new Error('Expected simulated refusal turn to fail safety check, but got ok=true');
    }
    if (emittedSentences.length !== 0 || ttsBytesSent !== 0) {
      throw new Error(
        `Refusal safety leak detected! emittedSentences=${emittedSentences.length} ttsBytes=${ttsBytesSent}`,
      );
    }

    console.log(
      `  ✅ [Guard] 安全拒答零音频拦截通过: errorCode=${res.errorCode} emittedSentences=0 ttsBytes=0`,
    );
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  const env = loadEnv();
  if (!env.llm || !env.llm.baseUrl || !env.llm.apiKey || !env.llm.model) {
    throw new Error('缺少 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL，无法运行端到端语音校验');
  }

  const ffmpegPath = env.music?.ffmpegPath?.trim() || 'ffmpeg';
  const configPath = path.resolve(env.voiceChat?.configPath || DEFAULT_VOICE_CHAT_CONFIG_PATH);
  const configStore = new VoiceChatConfigStore(configPath);
  const cfg = configStore.getConfig();
  if (!cfg) {
    throw new Error(`加载语音配置失败 (${configPath}): ${configStore.getLastError()}`);
  }

  const fishApiKey = env.voiceChat?.fishApiKey || process.env.FISH_API_KEY;
  const fishClient = new FishTtsClient(fishApiKey, { ffmpegPath });
  if (!fishClient.isConfigured()) {
    throw new Error('缺少 FISH_API_KEY，无法运行真实 Fish Audio TTS 端到端校验');
  }
  if (cfg.tts.referenceId === 'replace-with-fish-reference-id') {
    throw new Error(`tts.referenceId 仍为示例占位符，请配置真实 data/voice-chat.json`);
  }

  const sttClient = new SherpaSttClient();
  const sttHealthy = await sttClient.checkHealth(cfg.stt);
  if (!sttHealthy) {
    throw new Error(`本地 STT 服务未连通 (${cfg.stt.baseUrl}/health)，请先启动 zh-stt 服务`);
  }

  const db = createDatabase(':memory:');
  const tmpPacksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-e2e-voice-'));
  try {
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);
    const llmClient = new LlmClient(env.llm);

    const diskPacksDir = path.join(path.dirname(path.resolve(env.dbPath)), 'ai-packs');
    const diskPackStore = new AiPackStore(diskPacksDir);
    diskPackStore.ensureInitialized();

    const packStore = new AiPackStore(tmpPacksDir);
    packStore.ensureInitialized();
    const diskCommunity = diskPackStore.getCard('community');
    if (diskCommunity) {
      packStore.saveCard(diskCommunity);
    }
    const basePreset = diskPackStore.getPreset('default-chat') ?? createBuiltinDefaultPreset();
    packStore.savePreset(basePreset);

    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      llmClient,
      fetch,
      packStore,
      undefined,
      env.timezone,
    );
    if (packStore.getCard('community')) {
      aiService.setGuildActiveCard(E2E_GUILD_ID, 'community');
    }

    const primaryWakeWord = cfg.conversation.wakeWords[0] ?? '小助手';
    const effectiveVoiceModel = cfg.llm.modelOverride ?? env.llm.model;
    console.log(
      `[e2e:voice] 开始全链路实时语音端到端校验（3 轮真实 STT->LLM SSE->Galgame 提取->Fish TTS->OggOpus + 拒答零音频拦截；voiceModel=${effectiveVoiceModel} textDefault=${env.llm.model} tts=${cfg.tts.model}）`,
    );

    const history: RawContextMessage[] = [];

    const turn1 = await runRealVoiceTurn({
      label: 'Galgame 语音问候流式配音',
      turnIndex: 1,
      spokenPrompt: `${primaryWakeWord}，今天晚上陪我聊聊天吧。`,
      wavFileName: 'turn1.wav',
      expectedSttKeyword: '聊天',
      channelWindow: [...history],
      cfg,
      sttClient,
      fishClient,
      aiService,
      ffmpegPath,
    });
    history.push(
      {
        id: 'hist-u1',
        authorId: E2E_USER_ID,
        authorName: '语音测试员',
        isBot: false,
        content: turn1.userContent,
        createdTimestamp: Date.now() - 20_000,
      },
      {
        id: 'hist-b1',
        authorId: E2E_BOT_ID,
        authorName: 'Bot',
        isBot: true,
        content: turn1.replyText,
        createdTimestamp: Date.now() - 18_000,
      },
    );

    const turn2 = await runRealVoiceTurn({
      label: '热词纠偏 + 上下文延续对话',
      turnIndex: 2,
      spokenPrompt: '晚上一起打两把雀魂怎么样？我刚听完你说的话呢。',
      wavFileName: 'turn2.wav',
      expectedSttKeyword: '雀魂',
      channelWindow: [...history],
      cfg,
      sttClient,
      fishClient,
      aiService,
      ffmpegPath,
    });
    history.push(
      {
        id: 'hist-u2',
        authorId: E2E_USER_ID,
        authorName: '语音测试员',
        isBot: false,
        content: turn2.userContent,
        createdTimestamp: Date.now() - 10_000,
      },
      {
        id: 'hist-b2',
        authorId: E2E_BOT_ID,
        authorName: 'Bot',
        isBot: true,
        content: turn2.replyText,
        createdTimestamp: Date.now() - 8_000,
      },
    );

    await runRealVoiceTurn({
      label: '语音点歌意图解析 + 语音回复',
      turnIndex: 3,
      spokenPrompt: `${primaryWakeWord}，帮我放一首周杰伦的晴天。`,
      wavFileName: 'turn3.wav',
      expectedSttKeyword: '晴天',
      expectMusicPlayKeyword: '晴天',
      channelWindow: [...history],
      cfg,
      sttClient,
      fishClient,
      aiService,
      ffmpegPath,
    });

    await verifyRefusalSafetyZeroTts(cfg);

    console.log('[e2e:voice] 🎉 全部 3/3 轮端到端实时语音链路 + 安全拒答零音频守卫校验通过！');
  } finally {
    db.close();
    fs.rmSync(tmpPacksDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[e2e:voice] ❌ 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
