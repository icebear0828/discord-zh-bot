import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { REST, Routes } from 'discord.js';
import { loadEnv } from '../../src/config/env.js';
import { EmojiConvertService } from '../../src/services/emoji/emojiConvertService.js';

interface ApiAttachment {
  url: string;
}
interface ApiEmoji {
  id: string;
  name: string;
  animated: boolean;
}
interface ApiMessage {
  id: string;
  attachments: ApiAttachment[];
}

const SAMPLES: ReadonlyArray<{ name: string; animated: boolean; args: readonly string[] }> = [
  { name: 'still.png', animated: false, args: ['-f', 'lavfi', '-i', 'color=red@0.0:s=900x600,format=rgba,drawbox=x=200:y=150:w=400:h=300:color=blue@1:t=fill:replace=1', '-frames:v', '1'] },
  { name: 'loop.gif', animated: true, args: ['-f', 'lavfi', '-i', 'testsrc2=s=480x480:r=15:d=3'] },
  { name: 'clip.mp4', animated: true, args: ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12', '-pix_fmt', 'yuv420p'] },
];

/** Creates real emojis from samples on the Discord CDN, then deletes them; set E2E_CHANNEL_ID to a private test channel. */
async function run(): Promise<void> {
  const channelId = process.env.E2E_CHANNEL_ID?.trim();
  if (!channelId) throw new Error('E2E_CHANNEL_ID is required');
  const env = loadEnv();
  const ffmpeg = env.music?.ffmpegPath?.trim() || 'ffmpeg';
  const rest = new REST().setToken(env.discordToken);
  const svc = new EmojiConvertService({ ffmpegPath: ffmpeg });
  const dir = mkdtempSync(path.join(tmpdir(), 'e2e-emoji-'));
  const posted: string[] = [];
  const created: string[] = [];
  const { guild_id: guildId } = (await rest.get(Routes.channel(channelId))) as { guild_id: string };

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
      const res = await svc.convert({ url: source.url, name: sample.name });
      if (!res.ok) throw new Error(`${sample.name}: ${res.reason}`);
      const convertMs = Date.now() - start;
      const mime = res.animated ? 'image/gif' : 'image/png';
      const emoji = (await rest.post(Routes.guildEmojis(guildId), {
        body: { name: `e2e_tmp_${i + 1}`, image: `data:${mime};base64,${res.image.toString('base64')}` },
      })) as ApiEmoji;
      created.push(emoji.id);
      if (emoji.animated !== sample.animated) {
        throw new Error(`${sample.name}: expected animated=${sample.animated}, got ${emoji.animated}`);
      }
      console.log(
        `[e2e:emoji #${i + 1}/${SAMPLES.length}] OK ${sample.name} -> :${emoji.name}: animated=${emoji.animated} ${(res.image.length / 1024).toFixed(0)}KB convert=${convertMs}ms`,
      );
    }
  } finally {
    for (const id of created) {
      await rest.delete(Routes.guildEmoji(guildId, id)).catch((err: unknown) => {
        console.error(`[e2e:emoji] cleanup failed for emoji ${id}`, err);
      });
    }
    for (const id of posted) {
      await rest.delete(Routes.channelMessage(channelId, id)).catch(() => undefined);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

void run().catch((err) => {
  console.error('[e2e:emoji] FAILED', err);
  process.exit(1);
});
