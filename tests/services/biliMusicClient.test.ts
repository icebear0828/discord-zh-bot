import { describe, expect, it, vi } from 'vitest';
import {
  deriveWbiMixinKey,
  extractWbiKeyFromUrl,
  signWbiParams,
} from '../../src/services/music/biliWbi.js';
import {
  BiliMusicClient,
  BiliMusicError,
  normalizeBiliCookieInput,
  parseBiliDurationSec,
  parseBiliVideoInput,
} from '../../src/services/music/biliMusicClient.js';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...(headers ?? {}) },
  });
}

describe('biliWbi signing', () => {
  it('extracts key stems from wbi_img URLs and computes deterministic w_rid', () => {
    const imgKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
    );
    const subKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
    );
    expect(imgKey).toBe('7cd084941338484aae1ad9425b84077c');
    expect(subKey).toBe('4932caff0ff746eab6f01bf08b70ac45');

    const mixin = deriveWbiMixinKey(imgKey!, subKey!);
    expect(mixin).toBe('ea1db124af3c7062474693fa704f4ff8');

    const signed = signWbiParams(
      { foo: '114', bar: "514!'()*", baz: 1919810 },
      imgKey!,
      subKey!,
      1702204169,
    );
    expect(signed.wts).toBe('1702204169');
    expect(signed.bar).toBe('514');
    expect(signed.w_rid).toMatch(/^[a-f0-9]{32}$/);
  });
});

describe('bili helpers', () => {
  it('normalizes full cookie strings or bare SESSDATA tokens', () => {
    expect(normalizeBiliCookieInput(undefined)).toBe('');
    expect(normalizeBiliCookieInput('   ')).toBe('');
    expect(normalizeBiliCookieInput('abc123%2C456')).toBe('SESSDATA=abc123%2C456');
    expect(normalizeBiliCookieInput('SESSDATA=abc; bili_jct=def;')).toBe(
      'SESSDATA=abc; bili_jct=def',
    );
  });

  it('parses mm:ss and hh:mm:ss durations', () => {
    expect(parseBiliDurationSec('3:45')).toBe(225);
    expect(parseBiliDurationSec('01:02:03')).toBe(3723);
    expect(parseBiliDurationSec('invalid')).toBe(0);
  });

  it('parses direct BV, av, bilibili video URLs with ?p=N, and b23 short links', () => {
    expect(parseBiliVideoInput('BV1GJ411x7h7')).toEqual({
      kind: 'video',
      bvid: 'BV1GJ411x7h7',
      page: 1,
    });
    expect(
      parseBiliVideoInput('https://www.bilibili.com/video/BV1GJ411x7h7/?p=3&vd_source=abc'),
    ).toEqual({
      kind: 'video',
      bvid: 'BV1GJ411x7h7',
      page: 3,
    });
    expect(parseBiliVideoInput('https://m.bilibili.com/video/av170001?p=2')).toEqual({
      kind: 'video',
      aid: 170001,
      page: 2,
    });
    expect(parseBiliVideoInput('快看 https://b23.tv/AbCdEfG 好好听')).toEqual({
      kind: 'short_url',
      url: 'https://b23.tv/AbCdEfG',
    });
    expect(parseBiliVideoInput('周杰伦 晴天')).toEqual({
      kind: 'search',
      keyword: '周杰伦 晴天',
    });
  });
});

describe('BiliMusicClient', () => {
  it('bootstraps guest spi/nav WBI keys, searches videos, fetches view, and resolves highest-fidelity DASH audio stream with lower-tier fallbacks', async () => {
    const seenUrls: string[] = [];
    const seenCookies: string[] = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      seenCookies.push(headers.get('cookie') ?? '');

      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'guest-buvid3', b_4: 'guest-buvid4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: -101,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                aid: 1001,
                bvid: 'BV1xx411c7mD',
                title: '周杰伦 <em class="keyword">晴天</em> &amp; Live',
                author: '音乐搬运工',
                pic: '//i0.hdslb.com/bfs/archive/cover.jpg',
                duration: '4:29',
                play: 123456,
              },
            ],
          },
        });
      }
      if (url.includes('/x/web-interface/view')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 1001,
            bvid: 'BV1xx411c7mD',
            title: '周杰伦 晴天 Live',
            pic: 'http://i0.hdslb.com/bfs/archive/cover.jpg',
            duration: 269,
            owner: { name: '音乐搬运工' },
            pages: [
              { cid: 2001, page: 1, part: '晴天 原版', duration: 269 },
              { cid: 2002, page: 2, part: '晴天 伴奏', duration: 260 },
            ],
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl')) {
        return jsonResponse({
          code: 0,
          data: {
            timelength: 269000,
            dash: {
              audio: [
                {
                  id: 30216,
                  bandwidth: 64000,
                  baseUrl: 'https://cdn.example/64k.m4s',
                  backupUrl: ['https://bak.example/64k.m4s'],
                },
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: 'https://cdn.example/192k.m4s',
                  backupUrl: ['https://bak.example/192k.m4s'],
                },
              ],
              flac: {
                audio: {
                  id: 30251,
                  bandwidth: 1200000,
                  baseUrl: 'https://cdn.example/hires.flac',
                  backupUrl: [],
                },
              },
            },
          },
        });
      }
      return jsonResponse({ code: -404, message: 'not found' }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const results = await client.searchVideos('晴天', 5);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      bvid: 'BV1xx411c7mD',
      title: '周杰伦 晴天 & Live',
      artist: '音乐搬运工',
      durationSec: 269,
      coverUrl: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
    });

    const track = await client.fetchVideoMeta({ bvid: 'BV1xx411c7mD', page: 2 });
    expect(track).toMatchObject({
      bvid: 'BV1xx411c7mD',
      cid: 2002,
      page: 2,
      pageTitle: '晴天 伴奏',
      durationSec: 260,
      pageUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    });

    const stream = await client.resolveAudioStream('BV1xx411c7mD', 2002);
    expect(stream.qualityId).toBe(30251);
    expect(stream.qualityLabel).toBe('Hi-Res');
    expect(stream.url).toBe('https://cdn.example/hires.flac');
    expect(stream.backupUrls).toEqual([
      'https://cdn.example/192k.m4s',
      'https://cdn.example/64k.m4s',
    ]);
    expect(stream.headers.Referer).toBe('https://www.bilibili.com/');

    // Ensure guest buvid3 cookie was attached on search/playurl requests
    expect(seenCookies.some((c) => c.includes('buvid3=guest-buvid3'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('w_rid='))).toBe(true);
  });

  it('resolves b23.tv short links safely via redirect Location header', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://b23.tv/Short123') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://www.bilibili.com/video/BV1GJ411x7h7?p=2' },
        });
      }
      if (url.includes('/x/web-interface/view')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 99,
            bvid: 'BV1GJ411x7h7',
            title: '短链歌曲',
            pic: 'https://i0.hdslb.com/p.jpg',
            duration: 180,
            owner: { name: 'UP主' },
            pages: [
              { cid: 11, page: 1, part: 'P1', duration: 90 },
              { cid: 22, page: 2, part: 'P2', duration: 90 },
            ],
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const meta = await client.resolveInput('https://b23.tv/Short123');
    expect(meta.bvid).toBe('BV1GJ411x7h7');
    expect(meta.cid).toBe(22);
    expect(meta.page).toBe(2);
  });

  it('refreshes WBI keys once on -352 risk error and raises friendly BiliMusicError if persistent', async () => {
    let navCalls = 0;
    let searchCalls = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        navCalls++;
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        searchCalls++;
        return jsonResponse({ code: -352, message: '风控校验失败' });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(client.searchVideos('晴天')).rejects.toThrow(BiliMusicError);
    expect(navCalls).toBe(2);
    expect(searchCalls).toBe(2);
  });

  it('automatically skips region-locked (-404) search hits and prefers song-length videos over multi-hour documentaries', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                aid: 1,
                bvid: 'BV1LONG00001',
                title: 'Full Concert Documentary',
                author: 'UP1',
                pic: '//i0.hdslb.com/1.jpg',
                duration: '120:00',
                play: 50000,
              },
              {
                aid: 2,
                bvid: 'BV1DEAD00002',
                title: 'Fearless (Taylor&#x27;s Version)',
                author: 'UP2',
                pic: '//i0.hdslb.com/2.jpg',
                duration: '4:01',
                play: 100000,
              },
              {
                aid: 3,
                bvid: 'BV1GOOD00003',
                title: 'Fearless Live',
                author: 'UP3',
                pic: '//i0.hdslb.com/3.jpg',
                duration: '5:15',
                play: 80000,
              },
            ],
          },
        });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1DEAD00002')) {
        return jsonResponse({ code: -404, message: '啥都木有' });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1GOOD00003')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 3,
            bvid: 'BV1GOOD00003',
            title: 'Fearless Live',
            pic: 'https://i0.hdslb.com/3.jpg',
            duration: 315,
            owner: { name: 'UP3' },
            pages: [{ cid: 3001, page: 1, part: 'P1', duration: 315 }],
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl') && url.includes('BV1GOOD00003')) {
        return jsonResponse({
          code: 0,
          data: {
            timelength: 315000,
            dash: {
              audio: [
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: 'https://cdn.example/good.m4s',
                  backupUrl: [],
                },
              ],
            },
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const searchHits = await client.searchVideos('Taylor swift fearless', 5);
    expect(searchHits[1]?.title).toBe("Fearless (Taylor's Version)");

    const resolved = await client.resolveInput('Taylor swift fearless');
    expect(resolved.bvid).toBe('BV1GOOD00003');
    expect(resolved.title).toBe('Fearless Live');
  });

  it('prefers studio/lossless originals over live versions via ranking and automatic 无损 fallback search', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        if (decodeURIComponent(url).includes('无损')) {
          return jsonResponse({
            code: 0,
            data: {
              result: [
                {
                  aid: 20,
                  bvid: 'BV1STUD00020',
                  title: 'Taylor Swift-Fearless【Hi-Res无损】',
                  author: 'StudioUP',
                  pic: '//i0.hdslb.com/s.jpg',
                  duration: '4:02',
                  play: 20000,
                },
              ],
            },
          });
        }
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                aid: 10,
                bvid: 'BV1LIVE00010',
                title: '霉霉《Fearless》精彩现场！',
                author: 'LiveUP',
                pic: '//i0.hdslb.com/l.jpg',
                duration: '5:15',
                play: 90000,
              },
            ],
          },
        });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1STUD00020')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 20,
            bvid: 'BV1STUD00020',
            title: 'Taylor Swift-Fearless【Hi-Res无损】',
            pic: 'https://i0.hdslb.com/s.jpg',
            duration: 242,
            owner: { name: 'StudioUP' },
            pages: [{ cid: 20001, page: 1, part: 'P1', duration: 242 }],
          },
        });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1LIVE00010')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 10,
            bvid: 'BV1LIVE00010',
            title: '霉霉《Fearless》精彩现场！',
            pic: 'https://i0.hdslb.com/l.jpg',
            duration: 315,
            owner: { name: 'LiveUP' },
            pages: [{ cid: 10001, page: 1, part: 'P1', duration: 315 }],
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl')) {
        return jsonResponse({
          code: 0,
          data: {
            timelength: 242000,
            dash: {
              audio: [
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: 'https://cdn.example/audio.m4s',
                  backupUrl: [],
                },
              ],
            },
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const studioPick = await client.resolveInput('Taylor swift fearless');
    expect(studioPick.bvid).toBe('BV1STUD00020');

    // When user explicitly asks for 现场/Live, keep the live pick without forcing studio fallback
    const livePick = await client.resolveInput('Taylor swift fearless 现场');
    expect(livePick.bvid).toBe('BV1LIVE00010');
  });

  it('reuses short-lived 30s playurl cache after resolveInput probe and refreshes after TTL expiry', async () => {
    let nowMs = 1_700_000_000_000;
    let playurlCalls = 0;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                aid: 101,
                bvid: 'BV1CACH00101',
                title: '晴天 周杰伦 原版无损',
                author: 'StudioUP',
                pic: '//i0.hdslb.com/c.jpg',
                duration: '4:29',
                play: 50000,
              },
            ],
          },
        });
      }
      if (url.includes('/x/web-interface/view')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 101,
            bvid: 'BV1CACH00101',
            title: '晴天 周杰伦 原版无损',
            pic: 'https://i0.hdslb.com/c.jpg',
            duration: 269,
            owner: { name: 'StudioUP' },
            pages: [{ cid: 8888, page: 1, part: 'P1', duration: 269 }],
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl')) {
        playurlCalls++;
        return jsonResponse({
          code: 0,
          data: {
            timelength: 269000,
            dash: {
              audio: [
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: `https://cdn.example/audio-v${playurlCalls}.m4s`,
                  backupUrl: [`https://bak.example/audio-v${playurlCalls}.m4s`],
                },
              ],
            },
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const meta = await client.resolveInput('晴天');
    expect(playurlCalls).toBe(1);

    // Immediate resolveAudioStream reuses the cached stream (0 extra playurl calls)
    const s1 = await client.resolveAudioStream(meta.bvid, meta.cid);
    expect(playurlCalls).toBe(1);
    expect(s1.url).toBe('https://cdn.example/audio-v1.m4s');
    // Mutating returned backupUrls must not corrupt cache
    s1.backupUrls.pop();

    nowMs += 10_000;
    const s2 = await client.resolveAudioStream(meta.bvid, meta.cid);
    expect(playurlCalls).toBe(1);
    expect(s2.backupUrls).toEqual(['https://bak.example/audio-v1.m4s']);

    // After 30s TTL expires, fetches a fresh CDN URL
    nowMs += 25_000;
    const s3 = await client.resolveAudioStream(meta.bvid, meta.cid);
    expect(playurlCalls).toBe(2);
    expect(s3.url).toBe('https://cdn.example/audio-v2.m4s');
  });

  it('demotes studio-listening/speaker-playback videos below genuine studio tracks unless requested', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/web-interface/wbi/search/type')) {
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                aid: 301,
                bvid: 'BV1DEMO00301',
                title: '在百万豪装录音棚大声听DAOKO&米津玄师《打上花火》【Hi-res】',
                author: '录音棚博主',
                pic: '//i0.hdslb.com/demo.jpg',
                duration: '4:46',
                play: 900000,
              },
              {
                aid: 302,
                bvid: 'BV1ORIG00302',
                title: 'DAOKO×米津玄师《打上花火》高音质完整版歌词',
                author: '音乐站',
                pic: '//i0.hdslb.com/orig.jpg',
                duration: '4:49',
                play: 300000,
              },
            ],
          },
        });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1ORIG00302')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 302,
            bvid: 'BV1ORIG00302',
            title: 'DAOKO×米津玄师《打上花火》高音质完整版歌词',
            pic: 'https://i0.hdslb.com/orig.jpg',
            duration: 289,
            owner: { name: '音乐站' },
            pages: [{ cid: 30201, page: 1, part: 'P1', duration: 289 }],
          },
        });
      }
      if (url.includes('/x/web-interface/view') && url.includes('BV1DEMO00301')) {
        return jsonResponse({
          code: 0,
          data: {
            aid: 301,
            bvid: 'BV1DEMO00301',
            title: '在百万豪装录音棚大声听DAOKO&米津玄师《打上花火》【Hi-res】',
            pic: 'https://i0.hdslb.com/demo.jpg',
            duration: 286,
            owner: { name: '录音棚博主' },
            pages: [{ cid: 30101, page: 1, part: 'P1', duration: 286 }],
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl')) {
        return jsonResponse({
          code: 0,
          data: {
            timelength: 289000,
            dash: {
              audio: [
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: 'https://cdn.example/orig.m4s',
                  backupUrl: [],
                },
              ],
            },
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const picked = await client.resolveInput('打上花火');
    expect(picked.bvid).toBe('BV1ORIG00302');

    // Explicit request for 录音棚试听 still allows it
    const explicitDemo = await client.resolveInput('打上花火 录音棚大声听');
    expect(explicitDemo.bvid).toBe('BV1DEMO00301');
  });

  it('prefers bilivideo.com CDN over akamaized.net within the same quality tier while preserving fallback', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/x/frontend/finger/spi')) {
        return jsonResponse({ code: 0, data: { b_3: 'b3', b_4: 'b4' } });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        });
      }
      if (url.includes('/x/player/wbi/playurl')) {
        return jsonResponse({
          code: 0,
          data: {
            timelength: 200000,
            dash: {
              audio: [
                {
                  id: 30280,
                  bandwidth: 192000,
                  baseUrl: 'https://upos-hz-mirrorakam.akamaized.net/192k.m4s',
                  backupUrl: [
                    'https://upos-sz-mirrorcosov.bilivideo.com/192k.m4s',
                    'https://upos-sz-mirrorhw.bilivideo.com/192k.m4s',
                  ],
                },
                {
                  id: 30232,
                  bandwidth: 132000,
                  baseUrl: 'https://upos-sz-mirrorcosov.bilivideo.com/132k.m4s',
                  backupUrl: [],
                },
              ],
            },
          },
        });
      }
      return jsonResponse({ code: -404 }, 404);
    });

    const client = new BiliMusicClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const stream = await client.resolveAudioStream('BV1AKAM00001', 12345);
    expect(stream.url).toBe('https://upos-sz-mirrorcosov.bilivideo.com/192k.m4s');
    expect(stream.backupUrls).toEqual([
      'https://upos-sz-mirrorhw.bilivideo.com/192k.m4s',
      'https://upos-hz-mirrorakam.akamaized.net/192k.m4s',
      'https://upos-sz-mirrorcosov.bilivideo.com/132k.m4s',
    ]);
  });
});
