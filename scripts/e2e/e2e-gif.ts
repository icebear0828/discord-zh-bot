import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { REST, Routes } from 'discord.js';
import { loadEnv } from '../../src/config/env.js';
import { GifConvertService } from '../../src/services/gif/gifConvertService.js';
import { parseImageDimensionsFromBuffer } from '../../src/utils/imageSniffer.js';

interface ApiAttachment {
  url: string;
  content_type?: string;
  width?: number;
  height?: number;
}
interface ApiMessage {
  id: string;
  attachments: ApiAttachment[];
}

const SAMPLES: ReadonlyArray<{ name: string; args: readonly string[] }> = [
  { name: 'still.png', args: ['-f', 'lavfi', '-i', 'color=red@0.0:s=900x600,format=rgba,drawbox=x=200:y=150:w=400:h=300:color=blue@1:t=fill:replace=1', '-frames:v', '1'] },
  { name: 'photo.jpg', args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1'] },
  { name: 'clip.mp4', args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12', '-pix_fmt', 'yuv420p'] },
];

/** Round-trips samples through the real Discord CDN; set E2E_CHANNEL_ID to a private test channel. */
async function run(): Promise<void> {
  const channelId = process.env.E2E_CHANNEL_ID?.trim();
  if (!channelId) throw new Error('E2E_CHANNEL_ID is required');
  const env = loadEnv();
  const ffmpeg = env.music?.ffmpegPath?.trim() || 'ffmpeg';
  const rest = new REST().setToken(env.discordToken);
  const svc = new GifConvertService({ ffmpegPath: ffmpeg });
  const dir = mkdtempSync(path.join(tmpdir(), 'e2e-gif-'));
  const posted: string[] = [];

  const upload = async (name: string, data: Buffer): Promise<ApiAttachment> => {
    const msg = (await rest.post(Routes.channelMessages(channelId), {
      body: { flags: 4096 },
      files: [{ name, data }],
    })) as ApiMessage;
    posted.push(msg.id);
    const att = msg.attachments[0];
    if (!att) throw new Error('upload returned no attachment');
    return att;
  };

  try {
    for (const [i, sample] of SAMPLES.entries()) {
      const file = path.join(dir, sample.name);
      execFileSync(ffmpeg, ['-loglevel', 'error', '-y', ...sample.args, file]);
      const source = await upload(sample.name, readFileSync(file));
      const start = Date.now();
      const res = await svc.convert({ url: source.url, spoiler: false });
      if (!res.ok) throw new Error(`${sample.name}: ${res.reason}`);
      const elapsed = Date.now() - start;
      const dims = parseImageDimensionsFromBuffer(res.gif, 'image/gif');
      const out = await upload(`${sample.name}.gif`, res.gif);
      if (out.content_type !== 'image/gif' || !out.width) {
        throw new Error(`${sample.name}: Discord did not recognize a GIF (${out.content_type})`);
      }
      console.log(
        `[e2e:gif #${i + 1}/${SAMPLES.length}] OK ${sample.name} -> ${out.content_type} ${dims?.width}x${dims?.height} ${(res.gif.length / 1024).toFixed(0)}KB ${elapsed}ms`,
      );
    }
  } finally {
    for (const id of posted) {
      await rest.delete(Routes.channelMessage(channelId, id)).catch(() => undefined);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('[e2e:gif] FAILED', err);
  process.exit(1);
});
