import { describe, expect, it, vi } from 'vitest';
import {
  buildGifFfmpegArgs,
  collectGifSources,
  detectGifInput,
  GifConvertService,
  GIF_MAX_INPUT_BYTES,
  GIF_MAX_OUTPUT_BYTES,
  isDiscordMediaUrl,
  type GifSourceMessage,
} from '../../src/services/gif/gifConvertService.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16)]);
const GIF = Buffer.from('GIF89a-fake');
const URL_PNG = 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=1';

function message(over: Partial<GifSourceMessage> = {}): GifSourceMessage {
  return { attachments: [], embeds: [], stickers: [], ...over };
}

function service(
  run: (ffmpeg: string, args: readonly string[]) => Promise<Buffer>,
  body: Buffer = PNG,
  nowFn: () => number = () => 1_000_000,
): { svc: GifConvertService; fetchFn: ReturnType<typeof vi.fn> } {
  const fetchFn = vi.fn(async () => new Response(new Uint8Array(body)));
  return { svc: new GifConvertService({ fetchFn, runFfmpeg: run, nowFn }), fetchFn };
}

describe('collectGifSources', () => {
  it('collects images and videos, keeps spoilers, and flags existing GIFs', () => {
    const res = collectGifSources(
      message({
        attachments: [
          { url: URL_PNG, name: 'a.png', contentType: 'image/png', size: 10, spoiler: true },
          { url: 'https://cdn.discordapp.com/attachments/1/2/b.mp4', name: 'b.mp4', contentType: 'video/mp4', size: 10, spoiler: false },
          { url: 'https://cdn.discordapp.com/attachments/1/2/c.gif', name: 'c.gif', contentType: 'image/gif', size: 10, spoiler: false },
          { url: 'https://cdn.discordapp.com/attachments/1/2/d.zip', name: 'd.zip', contentType: 'application/zip', size: 10, spoiler: false },
        ],
      }),
    );
    expect(res.sources.map((s) => [s.url.includes('b.mp4'), s.spoiler])).toEqual([[false, true], [true, false]]);
    expect(res.hasGif).toBe(true);
  });

  it('uses only Discord-proxied embed media and ignores rich-card thumbnails', () => {
    const proxied = 'https://images-ext-1.discordapp.net/external/x/https/e.com/a.png';
    const res = collectGifSources(
      message({
        embeds: [
          { type: 'image', imageUrl: null, videoUrl: null, thumbnailUrl: proxied },
          { type: 'rich', imageUrl: null, videoUrl: null, thumbnailUrl: proxied },
          { type: 'rich', imageUrl: 'http://127.0.0.1/a.png', videoUrl: null, thumbnailUrl: null },
        ],
      }),
    );
    expect(res.sources).toEqual([{ url: proxied, spoiler: false }]);
  });

  it('treats gifv embeds and GIF stickers as already GIF, skips lottie, accepts PNG stickers', () => {
    const res = collectGifSources(
      message({
        embeds: [{ type: 'gifv', imageUrl: null, videoUrl: null, thumbnailUrl: null }],
        stickers: [
          { url: 'https://cdn.discordapp.com/stickers/1.png', format: 2 },
          { url: 'https://cdn.discordapp.com/stickers/2.json', format: 3 },
        ],
      }),
    );
    expect(res.hasGif).toBe(true);
    expect(res.sources).toEqual([{ url: 'https://cdn.discordapp.com/stickers/1.png', spoiler: false }]);
  });

  it('caps the number of sources per message at 4', () => {
    const att = { url: URL_PNG, name: 'a.png', contentType: 'image/png', size: 1, spoiler: false };
    expect(collectGifSources(message({ attachments: Array(7).fill(att) })).sources).toHaveLength(4);
  });
});

describe('input safety', () => {
  it('only allows https Discord media hosts', () => {
    expect(isDiscordMediaUrl(URL_PNG)).toBe(true);
    expect(isDiscordMediaUrl('http://cdn.discordapp.com/a.png')).toBe(false);
    expect(isDiscordMediaUrl('https://cdn.discordapp.com.evil.com/a.png')).toBe(false);
    expect(isDiscordMediaUrl('https://evildiscordapp.net/a.png')).toBe(false);
    expect(isDiscordMediaUrl('nope')).toBe(false);
  });

  it('forces a demuxer from magic bytes and rejects playlists', () => {
    expect(detectGifInput(PNG)).toEqual({ demuxer: 'png_pipe', animated: false });
    expect(detectGifInput(Buffer.concat([PNG, Buffer.from('acTL')]))).toEqual({ demuxer: 'apng', animated: true });
    expect(detectGifInput(MP4)).toEqual({ demuxer: 'mov', animated: true });
    expect(detectGifInput(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toEqual({ demuxer: 'matroska', animated: true });
    expect(detectGifInput(Buffer.from('#EXTM3U\nfile:///etc/passwd'))).toBeNull();
  });

  it('restricts protocols, and limits duration only for animated input', () => {
    const still = buildGifFfmpegArgs('/t/in', { demuxer: 'png_pipe', animated: false }, { maxSide: 640, fps: 12 });
    const video = buildGifFfmpegArgs('/t/in', { demuxer: 'mov', animated: true }, { maxSide: 480, fps: 12 });
    expect(still[still.indexOf('-protocol_whitelist') + 1]).toBe('file');
    expect(still).toContain('-frames:v');
    expect(video[video.indexOf('-t') + 1]).toBe('10');
    expect(video.join(' ')).toContain('fps=12');
  });
});

describe('GifConvertService', () => {
  it('converts an image', async () => {
    const { svc } = service(async () => GIF);
    expect(await svc.convert({ url: URL_PNG, spoiler: false })).toEqual({ ok: true, gif: GIF });
  });

  it('retries smaller when the output is over the upload limit, then gives up', async () => {
    const big = Buffer.alloc(GIF_MAX_OUTPUT_BYTES + 1);
    const run = vi.fn().mockResolvedValueOnce(big).mockResolvedValue(GIF);
    expect((await service(run, MP4).svc.convert({ url: URL_PNG, spoiler: false })).ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(await service(async () => big, MP4).svc.convert({ url: URL_PNG, spoiler: false })).toEqual({
      ok: false,
      reason: 'output_too_large',
    });
  });

  it('rejects foreign hosts without fetching, oversized bodies, unknown formats and ffmpeg failures', async () => {
    const a = service(async () => GIF);
    expect(await a.svc.convert({ url: 'https://e.com/a.png', spoiler: false })).toEqual({ ok: false, reason: 'download_failed' });
    expect(a.fetchFn).not.toHaveBeenCalled();
    const huge = service(async () => GIF, Buffer.alloc(GIF_MAX_INPUT_BYTES + 1));
    expect(await huge.svc.convert({ url: URL_PNG, spoiler: false })).toEqual({ ok: false, reason: 'input_too_large' });
    const text = service(async () => GIF, Buffer.from('hello'));
    expect(await text.svc.convert({ url: URL_PNG, spoiler: false })).toEqual({ ok: false, reason: 'unsupported' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bad = service(async () => Promise.reject(new Error('boom')));
    expect(await bad.svc.convert({ url: URL_PNG, spoiler: false })).toEqual({ ok: false, reason: 'convert_failed' });
    warn.mockRestore();
  });

  it('limits per-user cooldown and global concurrency, and releases slots', () => {
    let now = 1_000_000;
    const { svc } = service(async () => GIF, PNG, () => now);
    const r1 = svc.acquire('u1');
    const r2 = svc.acquire('u2');
    expect(r1.ok && r2.ok).toBe(true);
    expect(svc.acquire('u3')).toEqual({ ok: false, reason: 'busy' });
    if (r1.ok) {
      r1.release();
      r1.release();
    }
    expect(svc.acquire('u1')).toEqual({ ok: false, reason: 'cooldown' });
    expect(svc.acquire('u3').ok).toBe(true);
    expect(svc.acquire('u4')).toEqual({ ok: false, reason: 'busy' });
    now += 60_000;
    if (r2.ok) r2.release();
    expect(svc.acquire('u1').ok).toBe(true);
  });
});
