import path from 'node:path';
import dotenv from 'dotenv';
import { createAudioResource, StreamType } from '@discordjs/voice';
import {
  FishTtsClient,
  type TtsTurnStreamHandle,
} from '../../src/services/voice/fishTtsClient.js';
import { extractGalgameSpokenSentences } from '../../src/services/voice/galgameDialogue.js';
import { VoiceChatConfigStore } from '../../src/services/voice/voiceConfigStore.js';

dotenv.config();

const MIN_OPUS_FRAMES = 20;
const TURN_TIMEOUT_MS = 30_000;

interface TurnVerifyResult {
  readonly ttfbMs: number;
  readonly totalMs: number;
  readonly opusFrames: number;
  readonly sentenceCount: number;
  readonly synthesizedChars: number;
}

async function verifyTtsTurnStream(
  handle: TtsTurnStreamHandle,
  sentences: readonly string[],
): Promise<TurnVerifyResult> {
  const startedAt = Date.now();
  const resource = createAudioResource(handle.opusStream, {
    inputType: StreamType.OggOpus,
  });

  let opusFrames = 0;
  let timer: NodeJS.Timeout | null = null;

  const playStreamDone = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null): void => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (err) {
        handle.abort();
        reject(err);
      } else {
        resolve();
      }
    };

    timer = setTimeout(() => {
      finish(
        new Error(
          `TTS OggOpus decode timed out after ${TURN_TIMEOUT_MS}ms (frames=${opusFrames})`,
        ),
      );
    }, TURN_TIMEOUT_MS);

    resource.playStream.on('data', () => {
      opusFrames++;
    });
    resource.playStream.once('end', () => finish(null));
    resource.playStream.once('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
  });

  for (const sentence of sentences) {
    handle.enqueueSentence(sentence);
  }
  handle.endInput();

  const ready = await handle.firstAudioReady;
  const ttfbMs = Date.now() - startedAt;
  if (!ready) {
    handle.abort();
    throw new Error('Fish Audio turn resolved firstAudioReady=false (zero audio received)');
  }

  const [completion] = await Promise.all([handle.completion, playStreamDone]);
  const totalMs = Date.now() - startedAt;

  if (opusFrames < MIN_OPUS_FRAMES) {
    throw new Error(`Expected >= ${MIN_OPUS_FRAMES} decoded Opus frames, got ${opusFrames}`);
  }

  return {
    ttfbMs,
    totalMs,
    opusFrames,
    sentenceCount: completion.sentenceCount,
    synthesizedChars: completion.synthesizedChars,
  };
}

async function main(): Promise<void> {
  const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  const configPath = path.resolve(
    process.env.VOICE_CHAT_CONFIG_PATH?.trim() || './data/voice-chat.json',
  );
  const store = new VoiceChatConfigStore(configPath);
  const cfg = store.getConfig();
  if (!cfg) {
    throw new Error(`Failed to load voice config (${configPath}): ${store.getLastError()}`);
  }

  const fishClient = new FishTtsClient(process.env.FISH_API_KEY, { ffmpegPath });
  if (!fishClient.isConfigured()) {
    throw new Error('FISH_API_KEY is missing in environment / .env');
  }
  if (cfg.tts.referenceId === 'replace-with-fish-reference-id') {
    throw new Error(
      `tts.referenceId in ${configPath} is still the example placeholder; configure a real referenceId in data/voice-chat.json`,
    );
  }

  const galgameReply =
    '*微微偏过头，耳尖悄悄泛红*（心里其实很期待今晚的聊天）「哼，你这家伙终于舍得进语音找我啦？今天晚上想听点什么歌，或者随便聊点什么都可以哦！」';
  const galgameSentences = extractGalgameSpokenSentences(
    galgameReply,
    cfg.dialogueExtractor,
    cfg.tts.maxCharsPerTurn,
  );
  if (galgameSentences.length === 0) {
    throw new Error('extractGalgameSpokenSentences returned 0 sentences for Galgame test reply');
  }

  const turns: ReadonlyArray<{ label: string; sentences: readonly string[] }> = [
    {
      label: '单句流式合成 #1',
      sentences: ['哼，你这家伙终于舍得进语音频道找我聊天啦？'],
    },
    {
      label: '多句并行预取拼接 #2',
      sentences: [
        '第一句先打个招呼，语音连线已经完全通畅啦！',
        '第二句顺便测试一下多句并行预取和无缝拼接的效果。',
        '第三句说完就可以直接切回背景音乐继续播放咯！',
      ],
    },
    {
      label: 'Galgame 提取 + 流式配音 #3',
      sentences: galgameSentences,
    },
  ];

  console.log(
    `[e2e:tts] 开始真实 Fish Audio 流式 TTS + FFmpeg OggOpus 端到端校验（共 ${turns.length} 轮，model=${cfg.tts.model}，format=${cfg.tts.format}，prefetch=${cfg.tts.sentencePrefetchConcurrency}）`,
  );

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    const handle = fishClient.createTurnStream(cfg.tts);
    const result = await verifyTtsTurnStream(handle, turn.sentences);
    if (result.sentenceCount !== turn.sentences.length) {
      throw new Error(
        `[Turn ${i + 1} ${turn.label}] 期望合成 ${turn.sentences.length} 句，实际 ${result.sentenceCount} 句`,
      );
    }

    console.log(
      `  ✅ [${i + 1}/${turns.length}] ${turn.label} | ${result.sentenceCount} 句 (${result.synthesizedChars} 字) | 解码 ${result.opusFrames} Opus 帧 | TTFB=${result.ttfbMs}ms total=${result.totalMs}ms`,
    );
  }

  console.log(`[e2e:tts] 🎉 全部 ${turns.length}/${turns.length} 轮真实 Fish Audio 流式 TTS 管线校验通过！`);
}

main().catch((err) => {
  console.error('[e2e:tts] ❌ 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
