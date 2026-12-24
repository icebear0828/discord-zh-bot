import { describe, expect, it, vi } from 'vitest';
import {
  buildEmojiFfmpegArgs,
  collectEmojiSources,
  detectEmojiInput,
  EmojiConvertService,
  EMOJI_MAX_INPUT_BYTES,
  EMOJI_MAX_OUTPUT_BYTES,
  isDiscordMediaUrl,
  isValidEmojiName,
  suggestEmojiName,
  type EmojiSourceMessage,
} from '../../src/services/emoji/emojiConvertService.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16)]);
const GIF = Buffer.from('GIF89a-fake');
const URL_PNG = 'https://cdn.discordapp.com/attachments/1/2/a.png?ex=1';

function message(over: Partial<EmojiSourceMessage> = {}): EmojiSourceMessage {
  return { attachments: [], embeds: [], stickers: [], ...over };
}

function service(
  run: (ffmpeg: string, args: readonly string[]) => Promise<Buffer>,
  body: Buffer = PNG,
  nowFn: () => number = () => 1_000_000,
): { svc: EmojiConvertService; fetchFn: ReturnType<typeof vi.fn> } {
  const fetchFn = vi.fn(async () => new Response(new Uint8Array(body)));
  return { svc: new EmojiConvertService({ fetchFn, runFfmpeg: run, nowFn }), fetchFn };
}

describe('collectEmojiSources', () => {
  const att = (name: string, contentType: string) => ({
    url: `https://cdn.discordapp.com/attachments/1/2/${name}`,
    name,
    contentType,
  });

  it('collects images, GIFs and videos but not other files', () => {
    const res = collectEmojiSources(
      message({
        attachments: [
          att('a.png', 'image/png'),
          att('b.mp4', 'video/mp4'),
          att('c.gif', 'image/gif'),
          att('d.zip', 'application/zip'),
        ],
      }),
    );
    expect(res.map((s) => s.name)).toEqual(['a.png', 'b.mp4', 'c.gif']);
  });

  it('uses only Discord-proxied embeds (incl. Tenor video) and ignores rich thumbnails', () => {
    const proxied = 'https://images-ext-1.discordapp.net/external/x/https/media.tenor.com/a.mp4';
    const none = { imageUrl: null, videoUrl: null, thumbnailUrl: null };
    const res = collectEmojiSources(
      message({
        embeds: [
          { ...none, type: 'gifv', videoUrl: proxied },
          { ...none, type: 'rich', thumbnailUrl: proxied },
          { ...none, type: 'rich', imageUrl: 'http://127.0.0.1/a.png' },
        ],
      }),
    );
    expect(res).toEqual([{ url: proxied, name: null }]);
  });

  it('skips lottie stickers and caps the number of sources', () => {
    const sticker = { url: 'https://cdn.discordapp.com/stickers/1.png', name: 'hi' };
    expect(
      collectEmojiSources(message({ stickers: [{ ...sticker, format: 2 }, { ...sticker, format: 3 }] })),
    ).toEqual([sticker]);
    expect(
      collectEmojiSources(message({ attachments: Array(15).fill(att('a.png', 'image/png')) })),
    ).toHaveLength(10);
  });
});

describe('emoji names', () => {
  it('validates and suggests Discord-safe names', () => {
    expect(['ok_1', 'a', '中文名', 'x'.repeat(33), 'a-b'].map(isValidEmojiName)).toEqual([true, false, false, false, false]);
    expect(suggestEmojiName('happy cat-1.gif', '123456789')).toBe('happy_cat_1');
    expect(suggestEmojiName('猫猫.gif', '123456789')).toBe('emoji_456789');
    expect(suggestEmojiName(null, '123456789')).toBe('emoji_456789');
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
    expect(detectEmojiInput(PNG)).toEqual({ demuxer: 'png_pipe', animated: false });
    expect(detectEmojiInput(Buffer.concat([PNG, Buffer.from('acTL')]))).toEqual({ demuxer: 'apng', animated: true });
    expect(detectEmojiInput(MP4)).toEqual({ demuxer: 'mov', animated: true });
    expect(detectEmojiInput(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toEqual({ demuxer: 'matroska', animated: true });
    expect(detectEmojiInput(Buffer.from('#EXTM3U\nfile:///etc/passwd'))).toBeNull();
  });

  it('restricts protocols, and limits duration only for animated input', () => {
    const still = buildEmojiFfmpegArgs('/t/in', { demuxer: 'png_pipe', animated: false }, { maxSide: 128, fps: 1, colors: 256 });
    const video = buildEmojiFfmpegArgs('/t/in', { demuxer: 'mov', animated: true }, { maxSide: 128, fps: 12, colors: 64 });
    expect(still[still.indexOf('-protocol_whitelist') + 1]).toBe('file');
    expect(still).toContain('-frames:v');
    expect(video[video.indexOf('-t') + 1]).toBe('10');
    expect(video.join(' ')).toContain('fps=12');
  });
});

describe('EmojiConvertService', () => {
  it('converts an image', async () => {
    const { svc } = service(async () => GIF);
    expect(await svc.convert({ url: URL_PNG, name: null })).toEqual({ ok: true, image: GIF, animated: false });
  });

  it('retries smaller when the output is over the upload limit, then gives up', async () => {
    const big = Buffer.alloc(EMOJI_MAX_OUTPUT_BYTES + 1);
    const run = vi.fn().mockResolvedValueOnce(big).mockResolvedValue(GIF);
    expect((await service(run, MP4).svc.convert({ url: URL_PNG, name: null })).ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(await service(async () => big, MP4).svc.convert({ url: URL_PNG, name: null })).toEqual({
      ok: false,
      reason: 'output_too_large',
    });
  });

  it('rejects foreign hosts without fetching, oversized bodies, unknown formats and ffmpeg failures', async () => {
    const a = service(async () => GIF);
    expect(await a.svc.convert({ url: 'https://e.com/a.png', name: null })).toEqual({ ok: false, reason: 'download_failed' });
    expect(a.fetchFn).not.toHaveBeenCalled();
    const huge = service(async () => GIF, Buffer.alloc(EMOJI_MAX_INPUT_BYTES + 1));
    expect(await huge.svc.convert({ url: URL_PNG, name: null })).toEqual({ ok: false, reason: 'input_too_large' });
    const text = service(async () => GIF, Buffer.from('hello'));
    expect(await text.svc.convert({ url: URL_PNG, name: null })).toEqual({ ok: false, reason: 'unsupported' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bad = service(async () => Promise.reject(new Error('boom')));
    expect(await bad.svc.convert({ url: URL_PNG, name: null })).toEqual({ ok: false, reason: 'convert_failed' });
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
