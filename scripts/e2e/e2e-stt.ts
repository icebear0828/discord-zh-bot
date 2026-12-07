import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { FishTtsClient } from '../../src/services/voice/fishTtsClient.js';
import { applyHotwordCorrections } from '../../src/services/voice/hotwordAndWake.js';
import { SherpaSttClient } from '../../src/services/voice/sherpaSttClient.js';
import {
  VoiceChatConfigStore,
  type VoiceChatRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';

dotenv.config();

const MAX_INFERENCE_MS = 1500;

interface SttE2eCase {
  readonly label: string;
  readonly promptText: string;
  readonly expectedKeyword: string;
  readonly wavFileName: string;
}

function resolveConfigPath(): string {
  const fromEnv = process.env.VOICE_CHAT_CONFIG_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const runtimePath = path.resolve('./data/voice-chat.json');
  if (fs.existsSync(runtimePath)) return runtimePath;
  return path.resolve('./config/voice-chat.example.json');
}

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

async function generateSpokenPcm16kMono(
  testCase: SttE2eCase,
  cfg: VoiceChatRuntimeConfig,
  fishClient: FishTtsClient,
  ffmpegPath: string,
): Promise<{ pcm: Buffer; source: string }> {
  // Option 1: Pre-recorded WAV directory if explicitly provided
  const wavDir = process.env.E2E_STT_WAV_DIR?.trim();
  if (wavDir) {
    const wavPath = path.join(path.resolve(wavDir), testCase.wavFileName);
    if (fs.existsSync(wavPath)) {
      const wavBytes = fs.readFileSync(wavPath);
      return {
        pcm: transcodeToPcm16kMono(wavBytes, 'wav', ffmpegPath),
        source: `wav:${testCase.wavFileName}`,
      };
    }
  }

  // Option 2: Real Fish Audio TTS -> 16kHz mono s16le PCM (works on both macOS and headless Linux)
  if (fishClient.isConfigured() && cfg.tts.referenceId !== 'replace-with-fish-reference-id') {
    const stream = await fishClient.synthesizeSentenceBytes(testCase.promptText, cfg.tts);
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
    const audioBytes = Buffer.concat(chunks);
    return {
      pcm: transcodeToPcm16kMono(audioBytes, cfg.tts.format, ffmpegPath),
      source: 'fish-tts',
    };
  }

  // Option 3: macOS native Chinese TTS fallback (`say`)
  if (process.platform === 'darwin') {
    const tmpAiff = path.join(os.tmpdir(), `e2e-stt-${Date.now()}-${Math.random().toString(16).slice(2)}.aiff`);
    try {
      execFileSync('say', ['-v', 'Tingting', '-o', tmpAiff, testCase.promptText]);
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
    'No speech audio source available: configure FISH_API_KEY + data/voice-chat.json, or set E2E_STT_WAV_DIR, or run on macOS.',
  );
}

async function main(): Promise<void> {
  const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  const configPath = resolveConfigPath();
  const store = new VoiceChatConfigStore(configPath);
  const cfg = store.getConfig();
  if (!cfg) {
    throw new Error(`Failed to load voice config (${configPath}): ${store.getLastError()}`);
  }

  const sttClient = new SherpaSttClient();
  const healthy = await sttClient.checkHealth(cfg.stt);
  if (!healthy) {
    throw new Error(
      `Local STT sidecar is not healthy at ${cfg.stt.baseUrl}/health. Start stt-service first.`,
    );
  }

  const fishClient = new FishTtsClient(process.env.FISH_API_KEY, { ffmpegPath });
  const primaryWakeWord = cfg.conversation.wakeWords[0] ?? '小助手';

  const cases: readonly SttE2eCase[] = [
    {
      label: '唤醒词问候 #1',
      promptText: `${primaryWakeWord}，今天晚上我们去吃火锅吧。`,
      expectedKeyword: '火锅',
      wavFileName: 'case1.wav',
    },
    {
      label: '社区术语/热词 #2',
      promptText: '晚上一起打两把雀魂怎么样？',
      expectedKeyword: '雀魂',
      wavFileName: 'case2.wav',
    },
    {
      label: '语音点歌请求 #3',
      promptText: `${primaryWakeWord}，帮我放一首周杰伦的晴天。`,
      expectedKeyword: '晴天',
      wavFileName: 'case3.wav',
    },
  ];

  console.log(
    `[e2e:stt] 开始本地 sherpa-onnx STT 端到端校验（共 ${cases.length} 轮，endpoint=${cfg.stt.baseUrl}，config=${path.basename(configPath)}）`,
  );

  for (let i = 0; i < cases.length; i++) {
    const testCase = cases[i]!;
    const { pcm, source } = await generateSpokenPcm16kMono(testCase, cfg, fishClient, ffmpegPath);

    const t0 = Date.now();
    const res = await sttClient.transcribePcm16kMono(pcm, cfg.stt);
    const rttMs = Date.now() - t0;

    if (!res.ok) {
      throw new Error(`[Case ${i + 1} ${testCase.label}] STT 返回 ok=false`);
    }

    const corrected = applyHotwordCorrections(res.text, cfg.hotwords);
    if (!corrected) {
      throw new Error(`[Case ${i + 1} ${testCase.label}] STT 识别结果为空`);
    }
    if (!corrected.includes(testCase.expectedKeyword)) {
      throw new Error(
        `[Case ${i + 1} ${testCase.label}] 期望包含关键词「${testCase.expectedKeyword}」，实际 raw="${res.text}" corrected="${corrected}"`,
      );
    }
    if (res.inferenceMs >= MAX_INFERENCE_MS) {
      throw new Error(
        `[Case ${i + 1} ${testCase.label}] 推理耗时过高: ${res.inferenceMs}ms >= ${MAX_INFERENCE_MS}ms`,
      );
    }

    console.log(
      `  ✅ [${i + 1}/${cases.length}] ${testCase.label} (${source}, ${res.durationSec.toFixed(2)}s) -> raw="${res.text}" | corrected="${corrected}" | lang=${res.language} event=${res.event} | infer=${res.inferenceMs}ms rtt=${rttMs}ms`,
    );
  }

  console.log(`[e2e:stt] 🎉 全部 ${cases.length}/${cases.length} 轮本地 STT 真实语音识别校验通过！`);
}

main().catch((err) => {
  console.error('[e2e:stt] ❌ 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
