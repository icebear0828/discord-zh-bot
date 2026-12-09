import dotenv from 'dotenv';
import { createAudioResource, StreamType } from '@discordjs/voice';
import { BiliMusicClient } from '../../src/services/music/biliMusicClient.js';
import {
  resolveTargetOpusBitrateKbps,
  spawnFfmpegOggOpusStream,
} from '../../src/services/music/musicStream.js';

dotenv.config();

const TARGET_OPUS_FRAMES = 20;
const STREAM_TIMEOUT_MS = 20_000;

async function verifyOpusStreamDecodes(
  url: string,
  headers: Record<string, string>,
  ffmpegPath: string,
  bitrateKbps: number,
): Promise<{ frames: number; maxFrameBytes: number }> {
  return new Promise<{ frames: number; maxFrameBytes: number }>((resolve, reject) => {
    const spawned = spawnFfmpegOggOpusStream(url, headers, ffmpegPath, bitrateKbps);
    const resource = createAudioResource(spawned.stream, {
      inputType: StreamType.OggOpus,
    });

    let frames = 0;
    let maxFrameBytes = 0;
    let settled = false;

    const finish = (err: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      spawned.cleanup();
      if (err) {
        reject(err);
      } else {
        resolve({ frames, maxFrameBytes });
      }
    };

    const timer = setTimeout(() => {
      const detail = spawned.getLastErrorText();
      finish(
        new Error(
          `FFmpeg OggOpus decode timed out after ${STREAM_TIMEOUT_MS}ms (frames=${frames}${detail ? `, stderr=${detail}` : ''})`,
        ),
      );
    }, STREAM_TIMEOUT_MS);

    resource.playStream.on('data', (chunk: Buffer) => {
      frames++;
      if (chunk.length > maxFrameBytes) {
        maxFrameBytes = chunk.length;
      }
      if (frames >= TARGET_OPUS_FRAMES) {
        finish(null);
      }
    });

    resource.playStream.on('error', (err) => {
      const detail = spawned.getLastErrorText();
      finish(new Error(`${err.message}${detail ? ` (${detail})` : ''}`));
    });

    resource.playStream.on('end', () => {
      if (frames >= 5) {
        finish(null);
      } else {
        const detail = spawned.getLastErrorText();
        finish(
          new Error(
            `Stream ended early with only ${frames} Opus frames${detail ? ` (${detail})` : ''}`,
          ),
        );
      }
    });
  });
}

async function main(): Promise<void> {
  const ffmpegPath = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  const client = new BiliMusicClient({ cookie: process.env.BILI_COOKIE });

  const cases: ReadonlyArray<{ label: string; input: string }> = [
    { label: '关键词搜索 #1（周杰伦 晴天）', input: '周杰伦 晴天' },
    { label: '关键词搜索 #2（起风了）', input: '起风了 买辣椒也用券' },
    { label: '关键词搜索 #3（恋爱循环）', input: '恋爱循环' },
    { label: '地区受限自动跳过 #4（Taylor swift fearless）', input: 'Taylor swift fearless' },
    { label: '直链解析 #5（BV1ft4y1G7so）', input: 'https://www.bilibili.com/video/BV1ft4y1G7so?p=1' },
  ];

  console.log(
    `[e2e:music] 开始真实 B站搜歌 + DASH 音频流 + FFmpeg OggOpus 端到端校验（共 ${cases.length} 轮，cookie=${client.hasAuthCookie() ? '已配置' : '游客态'}）`,
  );

  for (let i = 0; i < cases.length; i++) {
    const testCase = cases[i]!;
    const startMs = Date.now();
    const meta = await client.resolveInput(testCase.input);
    const stream = await client.resolveAudioStream(meta.bvid, meta.cid);
    const urls = [stream.url, ...stream.backupUrls];

    const targetBitrateKbps = resolveTargetOpusBitrateKbps(384_000, {
      qualityId: stream.qualityId,
      bandwidthBps: stream.bandwidth,
    });

    let frames = 0;
    let maxFrameBytes = 0;
    let lastErr: Error | null = null;
    for (const candidateUrl of urls) {
      try {
        const stats = await verifyOpusStreamDecodes(
          candidateUrl,
          stream.headers,
          ffmpegPath,
          targetBitrateKbps,
        );
        frames = stats.frames;
        maxFrameBytes = stats.maxFrameBytes;
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (lastErr) {
      throw new Error(`[Case ${i + 1} ${testCase.label}] 音频拉流/转码失败: ${lastErr.message}`);
    }
    if (maxFrameBytes > 1100) {
      throw new Error(
        `[Case ${i + 1} ${testCase.label}] Opus 单帧过大 (${maxFrameBytes}B > 1100B @ ${targetBitrateKbps}k CVBR)`,
      );
    }

    const elapsedMs = Date.now() - startMs;
    console.log(
      `  ✅ [${i + 1}/${cases.length}] ${testCase.label} -> ${meta.bvid} 「${meta.title}」 (${meta.artist}, ${stream.qualityLabel} -> Opus ${targetBitrateKbps}K CVBR) | 解码 ${frames} Opus 帧 (max=${maxFrameBytes}B) | ${elapsedMs}ms`,
    );
  }

  console.log(`[e2e:music] 🎉 全部 ${cases.length}/${cases.length} 轮真实 B站语音播放管线校验通过！`);
}

main().catch((err) => {
  console.error('[e2e:music] ❌ 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
