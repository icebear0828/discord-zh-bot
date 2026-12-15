import { describe, expect, it, vi } from 'vitest';
import type { LlmChatRequest, LlmChatResponse } from '../../src/services/llmClient.js';
import {
  SearxngSearchProvider,
  extractDomainFromUrl,
  normalizeUrlForDedupe,
  parseSearxngResults,
} from '../../src/services/ai/search/searxngProvider.js';
import {
  decideSearchWithLlm,
  evaluateSearchFastFilter,
  extractFetchableUrls,
} from '../../src/services/ai/search/searchRouter.js';
import type {
  FetchedWebPage,
  SearchLlmClientLike,
  SearchProvider,
  SearchQueryRequest,
  SearchResultItem,
  WebPageFetchResult,
  WebSearchRuntimeConfig,
} from '../../src/services/ai/search/searchTypes.js';
import {
  decodeHtmlEntities,
  extractReadableTextFromHtml,
  fetchWebPage,
  fetchWebPages,
  isBlockedIpAddress,
  validateFetchTargetUrl,
  type DnsLookupFn,
} from '../../src/services/ai/search/webPageFetcher.js';
import {
  WebSearchService,
  buildWebSearchContextBlock,
  formatSearchSourcesFootnote,
  stripSearchSourcesFootnote,
} from '../../src/services/ai/search/webSearchService.js';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function makeHtmlResponse(
  html: string,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...headers,
    },
  });
}

function makeStubLlm(
  handler: (request: LlmChatRequest) => Promise<LlmChatResponse>,
  configured = true,
): SearchLlmClientLike {
  return {
    isConfigured: () => configured,
    chat: handler,
  };
}

const DEFAULT_CONFIG: WebSearchRuntimeConfig = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:18766',
  routerModel: 'paid/gemini-3.5-flash-lite',
  timeoutMs: 6000,
  maxResults: 6,
  maxFetchPages: 2,
};

describe('evaluateSearchFastFilter', () => {
  it('allows only explicit search triggers in voiceMode and skips banter/questions/URLs', () => {
    const explicitInputs = [
      '帮我查一下今天金价多少',
      '搜一下英伟达最新显卡',
      '搜索一下 TypeScript 5.8 新特性',
      '查一下明天北京天气',
      '联网查一下这个消息是真的吗',
      '上网查下任天堂新主机发售日',
      '百度一下怎么买更划算',
      '谷歌一下 OpenAI 最新模型',
      '搜搜最近有什么好玩的单机游戏',
      '查查美元兑人民币汇率',
    ];
    for (const text of explicitInputs) {
      const res = evaluateSearchFastFilter(text, { voiceMode: true });
      expect(res.shouldRoute, text).toBe(true);
      expect(res.explicitTrigger, text).toBe(true);
      expect(res.reason, text).toBe('explicit_trigger');
      expect(res.heuristicQuery?.length ?? 0, text).toBeGreaterThan(0);
    }

    const skippedVoiceInputs = [
      '你好呀',
      '今天天气怎么样？',
      'RTX 5090 现在多少钱？',
      '哈哈哈哈太好笑了',
      '看看这个 https://example.com/news/1',
      '帮我拍张自拍好不好？',
    ];
    for (const text of skippedVoiceInputs) {
      const res = evaluateSearchFastFilter(text, { voiceMode: true });
      expect(res.shouldRoute, text).toBe(false);
      expect(res.reason, text).toBe('voice_no_explicit_trigger');
    }
  });

  it('skips pure greetings, banter, short interjections, and selfie requests in text mode', () => {
    const banterInputs = [
      '',
      '   ',
      '你好',
      '早安呀',
      '晚安~',
      '哈哈哈',
      '在吗？',
      '干嘛呢？',
      '吃饭了吗？',
      '睡了吗？',
      '谢谢你呀',
      '贴贴',
      '抱抱',
      '好不好？',
      '发张自拍给我看看？',
      '拍张照好不好？',
      '看看丝袜？',
      '发张涩图',
    ];
    for (const text of banterInputs) {
      const res = evaluateSearchFastFilter(text);
      expect(res.shouldRoute, text).toBe(false);
    }
  });

  it('passes explicit triggers, factual/timeliness signals, and substantive questions in text mode', () => {
    const factualInputs = [
      '最新 iPhone 价格是多少',
      '今天上海天气',
      '2026 年笔记本配置推荐对比',
      '英伟达股价现在多少',
      '日元汇率',
      '艾尔登法环 DLC 攻略',
      'Switch 2 什么时候发售',
      '这个梗什么意思',
      '网传的新闻真的假的，辟谣了吗',
      '原神新版本更新了什么',
      '官网链接给一下',
      'Rust 和 Go 在高并发场景下区别大吗？',
      'How does SQLite WAL mode work?',
    ];
    for (const text of factualInputs) {
      const res = evaluateSearchFastFilter(text);
      expect(res.shouldRoute, text).toBe(true);
    }
  });

  it('extracts direct webpage URLs while ignoring Discord CDN, Tenor, Giphy, and raw media links', () => {
    const withDirectUrl = evaluateSearchFastFilter(
      '帮我看看这篇 <https://example.com/posts/2026-release>，还有 https://en.wikipedia.org/wiki/Rust_(programming_language)',
    );
    expect(withDirectUrl.shouldRoute).toBe(true);
    expect(withDirectUrl.reason).toBe('direct_url');
    expect(withDirectUrl.directUrls).toEqual([
      'https://example.com/posts/2026-release',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
    ]);

    const mediaOnly = [
      'https://cdn.discordapp.com/attachments/123/456/selfie.png',
      'https://media.discordapp.net/attachments/123/456/cat.webp?width=500',
      'https://cdn.discordapp.com/emojis/999999999.gif',
      'https://tenor.com/view/funny-cat-gif-12345',
      'https://media.tenor.com/abc/cat.mp4',
      'https://giphy.com/gifs/abc123',
      'https://media.giphy.com/media/abc/giphy.gif',
      'https://example.com/assets/banner.jpg',
    ];
    for (const url of mediaOnly) {
      expect(extractFetchableUrls(url), url).toEqual([]);
      const res = evaluateSearchFastFilter(url);
      expect(res.shouldRoute, url).toBe(false);
    }
  });
});

describe('SSRF protection & webPageFetcher', () => {
  it('blocks private, loopback, link-local, unspecified, multicast, CGNAT, ULA, and IPv4-mapped IPv6 addresses', () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.1.254',
      '169.254.169.254',
      '169.254.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '0.0.0.0',
      '0.10.20.30',
      '224.0.0.1',
      '239.255.255.250',
      '240.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%en0',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::ffff:172.16.0.5',
      '::ffff:192.168.1.1',
      '::ffff:169.254.169.254',
      '::ffff:100.64.0.1',
      '64:ff9b::127.0.0.1',
      '2002:7f00:0001::1',
      '0:0:0:0:0:0:0:1',
      '2001:db8::1',
      'not-an-ip',
    ];
    for (const ip of blockedIps) {
      expect(isBlockedIpAddress(ip), ip).toBe(true);
    }

    const allowedIps = [
      '8.8.8.8',
      '1.1.1.1',
      '93.184.216.34',
      '172.15.255.255',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '2001:4860:4860::8888',
      '::ffff:93.184.216.34',
    ];
    for (const ip of allowedIps) {
      expect(isBlockedIpAddress(ip), ip).toBe(false);
    }
  });

  it('rejects non-HTTP protocols, credentials, localhost, shorthand loopback IPs, and DNS records containing private IPs', async () => {
    const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
    const mixedDns: DnsLookupFn = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.8', family: 4 },
    ];
    const ipv6PrivateDns: DnsLookupFn = async () => [
      { address: '::ffff:127.0.0.1', family: 6 },
    ];

    const rejectedUrls = [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'javascript:alert(1)',
      'http://user:pass@example.com/',
      'http://localhost:18766/search',
      'http://sub.localhost/test',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://127.1/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://localhost./test',
      'http://[::1]:8080/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://169.254.169.254/latest/meta-data/',
    ];
    for (const url of rejectedUrls) {
      const check = await validateFetchTargetUrl(url, publicDns);
      expect(check.ok, url).toBe(false);
    }

    const mixedCheck = await validateFetchTargetUrl('https://dual.example.com/page', mixedDns);
    expect(mixedCheck.ok).toBe(false);

    const v6Check = await validateFetchTargetUrl('https://v6.example.com/page', ipv6PrivateDns);
    expect(v6Check.ok).toBe(false);

    const okCheck = await validateFetchTargetUrl('https://example.com/page', publicDns);
    expect(okCheck.ok).toBe(true);
  });

  it('handles redirects manually, re-validating every hop for SSRF and capping at 3 hops', async () => {
    const dnsLookup: DnsLookupFn = async (hostname) => {
      if (hostname === 'internal.evil.test') {
        return [{ address: '169.254.169.254', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    };

    const fetchCalls: string[] = [];
    const redirectToLoopbackFetch: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('manual');
      const url = String(input);
      fetchCalls.push(url);
      return new Response(null, {
        status: 302,
        headers: { Location: 'http://127.0.0.1:18766/secret' },
      });
    };

    const blockedDirect = await fetchWebPage(
      'https://public.example.com/start',
      {},
      { fetchFn: redirectToLoopbackFetch, dnsLookup },
    );
    expect(blockedDirect.ok).toBe(false);
    expect(fetchCalls).toEqual(['https://public.example.com/start']);

    const redirectToPrivateDnsFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://public.example.com/a') {
        return new Response(null, {
          status: 301,
          headers: { Location: 'https://internal.evil.test/meta' },
        });
      }
      throw new Error('Should not have fetched private redirect target');
    };
    const blockedDnsHop = await fetchWebPage(
      'https://public.example.com/a',
      {},
      { fetchFn: redirectToPrivateDnsFetch, dnsLookup },
    );
    expect(blockedDnsHop.ok).toBe(false);

    let hopCount = 0;
    const tooManyHopsFetch: typeof fetch = async () => {
      hopCount += 1;
      return new Response(null, {
        status: 302,
        headers: { Location: `https://public.example.com/hop-${hopCount}` },
      });
    };
    const tooManyRes = await fetchWebPage(
      'https://public.example.com/hop-0',
      { maxRedirects: 3 },
      { fetchFn: tooManyHopsFetch, dnsLookup },
    );
    expect(tooManyRes.ok).toBe(false);
    if (!tooManyRes.ok) {
      expect(tooManyRes.reason).toBe('too_many_redirects');
    }

    const validRedirectFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://public.example.com/old') {
        return new Response(null, {
          status: 302,
          headers: { Location: '/new-article' },
        });
      }
      return makeHtmlResponse(
        '<html><head><title>New Article</title></head><body><p>Redirected content works.</p></body></html>',
      );
    };
    const okRedirect = await fetchWebPage(
      'https://public.example.com/old',
      {},
      { fetchFn: validRedirectFetch, dnsLookup },
    );
    expect(okRedirect.ok).toBe(true);
    if (okRedirect.ok) {
      expect(okRedirect.page.finalUrl).toBe('https://public.example.com/new-article');
      expect(okRedirect.page.title).toBe('New Article');
      expect(okRedirect.page.text).toContain('Redirected content works.');
    }
  });

  it('strips noisy HTML tags, decodes entities, truncates cleanly, enforces byte cap, content-type, and timeout', async () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>  RTX 5090 &amp; Specs &#x2014; Demo </title>
          <style>body { color: red; }</style>
          <script>window.__secret = "ignore me";</script>
        </head>
        <body>
          <nav>Home | News | Login</nav>
          <!-- secret comment -->
          <svg><text>SVG icon text</text></svg>
          <noscript>Please enable JS</noscript>
          <main>
            <h1>RTX 5090 发布详情</h1>
            <p>售价 &yen;16499 起，性能提升 &gt; 30%&nbsp;&amp; 支持 DLSS 4。</p>
            <p>Numeric entities: &#65;&#x4E2D;&#x6587; &quot;quoted&quot;.</p>
          </main>
          <footer>Copyright 2026 All Rights Reserved</footer>
        </body>
      </html>
    `;
    const extracted = extractReadableTextFromHtml(html, 1500);
    expect(extracted.title).toBe('RTX 5090 & Specs — Demo');
    expect(extracted.text).toContain('RTX 5090 发布详情');
    expect(extracted.text).toContain('售价 ¥16499 起，性能提升 > 30% & 支持 DLSS 4。');
    expect(extracted.text).toContain('Numeric entities: A中文 "quoted".');
    expect(extracted.text).not.toContain('ignore me');
    expect(extracted.text).not.toContain('color: red');
    expect(extracted.text).not.toContain('Home | News | Login');
    expect(extracted.text).not.toContain('SVG icon text');
    expect(extracted.text).not.toContain('Please enable JS');
    expect(extracted.text).not.toContain('Copyright 2026');
    expect(extracted.truncated).toBe(false);

    expect(decodeHtmlEntities('&lt;tag&gt; &apos;ok&apos; &#97; &#x62;')).toBe("<tag> 'ok' a b");

    // Truncation at maxChars
    const longHtml = `<p>${'甲'.repeat(2000)}</p>`;
    const capped = extractReadableTextFromHtml(longHtml, 1500);
    expect(capped.truncated).toBe(true);
    expect(capped.text.length).toBeLessThanOrEqual(1501);

    const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

    // Rejects unsupported content types
    const pdfRes = await fetchWebPage(
      'https://example.com/doc.pdf',
      {},
      {
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response('%PDF-1.7 binary', {
            status: 200,
            headers: { 'Content-Type': 'application/pdf' },
          }),
      },
    );
    expect(pdfRes.ok).toBe(false);
    if (!pdfRes.ok) {
      expect(pdfRes.reason).toBe('unsupported_content_type');
    }

    // Streaming 512 KiB byte cap stops reading early
    let chunksPulled = 0;
    const chunkPayload = new TextEncoder().encode('<p>' + 'A'.repeat(64 * 1024) + '</p>');
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled > 20) {
          controller.close();
          return;
        }
        controller.enqueue(chunkPayload);
      },
    });
    const cappedStreamRes = await fetchWebPage(
      'https://example.com/huge',
      { maxBytes: 128 * 1024, maxChars: 1500 },
      {
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response(hugeStream, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }),
      },
    );
    expect(cappedStreamRes.ok).toBe(true);
    expect(chunksPulled).toBeLessThanOrEqual(4);
    if (cappedStreamRes.ok) {
      expect(cappedStreamRes.page.truncated).toBe(true);
      expect(cappedStreamRes.page.text.length).toBeLessThanOrEqual(1501);
    }

    // Timeout enforcement
    const timeoutRes = await fetchWebPage(
      'https://example.com/slow',
      { timeoutMs: 30 },
      {
        dnsLookup: publicDns,
        fetchFn: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      },
    );
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.reason).toBe('timeout');
    }

    // Concurrent fetch cap
    const multi = await fetchWebPages(
      [
        'https://example.com/1',
        'https://example.com/2',
        'https://example.com/3',
      ],
      { maxPages: 2 },
      {
        dnsLookup: publicDns,
        fetchFn: async (input) =>
          new Response(`Plain text for ${String(input)}`, {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          }),
      },
    );
    expect(multi).toHaveLength(2);
    expect(multi[0]?.text).toContain('https://example.com/1');
    expect(multi[1]?.text).toContain('https://example.com/2');
  });

  it('preserves main body across self-closing noisy tags while stripping paired and truncated unclosed noisy blocks', () => {
    // Case 1: self-closing <svg /> before <main> without any later </svg>
    const htmlWithSelfClosingSvg = `
      <html>
        <head><title>Self Closing Demo</title></head>
        <body>
          <header><svg class="icon" aria-hidden="true" /><iframe src="about:blank" /></header>
          <main><p>重要正文内容必须完整保留。</p></main>
        </body>
      </html>
    `;
    const res1 = extractReadableTextFromHtml(htmlWithSelfClosingSvg, 1500);
    expect(res1.title).toBe('Self Closing Demo');
    expect(res1.text).toContain('重要正文内容必须完整保留。');

    // Case 2: self-closing <svg /> before <main> AND a later paired <svg>...</svg> in <footer>
    const htmlWithSelfClosingAndLaterPairedSvg = `
      <html>
        <body>
          <header><svg class="logo" /></header>
          <main><h1>新闻标题</h1><p>正文核心数据 2026 年增长 18%。</p></main>
          <footer><svg><text>footer-badge</text></svg></footer>
        </body>
      </html>
    `;
    const res2 = extractReadableTextFromHtml(htmlWithSelfClosingAndLaterPairedSvg, 1500);
    expect(res2.text).toContain('新闻标题');
    expect(res2.text).toContain('正文核心数据 2026 年增长 18%。');
    expect(res2.text).not.toContain('footer-badge');

    // Case 3: paired tag whose attribute ends with '/' before quote must still strip full block
    const htmlWithSlashInAttr = `
      <main>
        <svg data-href="https://example.com/"><text>hidden-svg</text></svg>
        <p>可见段落</p>
      </main>
    `;
    const res3 = extractReadableTextFromHtml(htmlWithSlashInAttr, 1500);
    expect(res3.text).toContain('可见段落');
    expect(res3.text).not.toContain('hidden-svg');

    // Case 4: unclosed trailing <script> cut mid-stream by 512 KiB byte cap is still stripped
    const htmlWithTruncatedScript = `
      <main><p>前半段正文可读。</p></main>
      <script>const leaked = "should_not_appear_after_truncation
    `;
    const res4 = extractReadableTextFromHtml(htmlWithTruncatedScript, 1500);
    expect(res4.text).toContain('前半段正文可读。');
    expect(res4.text).not.toContain('should_not_appear_after_truncation');
  });
});

describe('SearxngSearchProvider', () => {
  it('builds SearXNG GET URL cleanly, deduplicates by normalized URL, and extracts domains/snippets', async () => {
    const requestedUrls: string[] = [];
    const provider = new SearxngSearchProvider(
      { baseUrl: 'http://127.0.0.1:18766/' },
      {
        fetchFn: async (input) => {
          requestedUrls.push(String(input));
          return makeJsonResponse({
            results: [
              {
                title: '<b>黄金价格</b>今日行情',
                url: 'https://www.example.com/gold/?utm_source=test&id=1#section',
                content: '今日现货黄金约 <b>620</b> 元/克&nbsp;。',
                publishedDate: '2026-12-14',
                engines: ['bing', 'google'],
                score: 2.1,
              },
              {
                title: '黄金价格重复条目',
                url: 'https://www.example.com/gold?id=1',
                content: '较短摘要',
                score: 1.0,
              },
              {
                title: '非 HTTP 链接应被忽略',
                url: 'javascript:void(0)',
                content: 'bad',
              },
              {
                title: '财经网快讯',
                url: 'https://finance.news.org/article/42',
                content: '国际金价震荡上行，机构预期偏强。',
                score: 1.5,
              },
            ],
          });
        },
      },
    );

    const results = await provider.search({
      query: '今日金价',
      timeRange: 'day',
      maxResults: 6,
    });

    expect(requestedUrls).toHaveLength(1);
    const parsedUrl = new URL(requestedUrls[0]!);
    expect(parsedUrl.origin).toBe('http://127.0.0.1:18766');
    expect(parsedUrl.pathname).toBe('/search');
    expect(parsedUrl.searchParams.get('q')).toBe('今日金价');
    expect(parsedUrl.searchParams.get('format')).toBe('json');
    expect(parsedUrl.searchParams.get('language')).toBe('zh-CN');
    expect(parsedUrl.searchParams.get('time_range')).toBe('day');

    expect(results).toHaveLength(2);
    expect(results[0]?.title).toBe('黄金价格今日行情');
    expect(results[0]?.domain).toBe('example.com');
    expect(results[0]?.snippet).toBe('今日现货黄金约 620 元/克 。');
    expect(results[0]?.publishedDate).toBe('2026-12-14');
    expect(results[1]?.domain).toBe('finance.news.org');

    expect(normalizeUrlForDedupe('HTTPS://WWW.Example.com:443/a/?utm_medium=x&b=2&a=1#frag')).toBe(
      'https://www.example.com/a?a=1&b=2',
    );
    expect(extractDomainFromUrl('https://www.zh.wikipedia.org/wiki/Test')).toBe('zh.wikipedia.org');
    expect(parseSearxngResults({ results: [] }, 6)).toEqual([]);

    const errorProvider = new SearxngSearchProvider(
      { baseUrl: 'http://127.0.0.1:18766' },
      { fetchFn: async () => new Response('boom', { status: 502 }) },
    );
    await expect(errorProvider.search({ query: 'test' })).rejects.toThrow(/SearXNG HTTP 502/);
  });
});

describe('decideSearchWithLlm', () => {
  it('calls LlmClient with required lightweight parameters, strips code fences, and caps queries/fetchUrls', async () => {
    const capturedRequests: LlmChatRequest[] = [];
    const llm = makeStubLlm(async (req) => {
      capturedRequests.push(req);
      return {
        content: [
          '```json',
          JSON.stringify({
            needSearch: true,
            queries: ['  RTX 5090 国行价格 ', 'RTX 5090 评测', '多余第三条查询'],
            fetchUrls: [
              'https://example.com/article',
              'https://hallucinated.evil.test/steal',
            ],
            timeRange: 'month',
          }),
          '```',
        ].join('\n'),
        model: 'paid/gemini-3.5-flash-lite',
        attempts: 1,
      };
    });

    const fastFilter = evaluateSearchFastFilter(
      '帮我看看这篇 https://example.com/article 里面说的显卡现在多少钱',
    );
    const decision = await decideSearchWithLlm({
      llmClient: llm,
      routerModel: 'paid/gemini-3.5-flash-lite',
      rawUserText: '帮我看看这篇 https://example.com/article 里面说的显卡现在多少钱',
      recentContext: [
        { role: 'user', text: '之前在聊 RTX 5090' },
        { role: 'assistant', text: '对，那张卡挺贵的' },
      ],
      timezone: 'Asia/Shanghai',
      nowMs: Date.UTC(2026, 11, 14, 12, 0, 0),
      fastFilter,
      timeoutMs: 6000,
    });

    expect(capturedRequests).toHaveLength(1);
    const req = capturedRequests[0]!;
    expect(req.model).toBe('paid/gemini-3.5-flash-lite');
    expect(req.stream).toBe(false);
    expect(req.maxTokens).toBe(180);
    expect(req.temperature).toBe(0.1);
    expect(req.timeoutMs).toBe(6000);
    expect(req.maxRetries).toBe(1);
    expect(String(req.messages[1]?.content)).toContain('2026-12-14');
    expect(String(req.messages[1]?.content)).toContain('RTX 5090');

    expect(decision.needSearch).toBe(true);
    expect(decision.queries).toEqual(['RTX 5090 国行价格', 'RTX 5090 评测']);
    // Hallucinated URL not present in user's message must be dropped
    expect(decision.fetchUrls).toEqual(['https://example.com/article']);
    expect(decision.timeRange).toBe('month');
    expect(decision.fallbackUsed).toBe(false);
  });

  it('degrades gracefully without throwing on router error, timeout, or malformed JSON', async () => {
    const failingLlm = makeStubLlm(async () => {
      throw new Error('upstream timeout');
    });
    const malformedLlm = makeStubLlm(async () => ({
      content: '不好意思，我无法输出 JSON',
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));

    // Explicit trigger falls back to heuristic query
    const explicitFilter = evaluateSearchFastFilter('帮我查一下今天北京天气');
    const explicitFallback = await decideSearchWithLlm({
      llmClient: failingLlm,
      routerModel: 'paid/gemini-3.5-flash-lite',
      rawUserText: '帮我查一下今天北京天气',
      timezone: 'Asia/Shanghai',
      fastFilter: explicitFilter,
    });
    expect(explicitFallback.needSearch).toBe(true);
    expect(explicitFallback.fallbackUsed).toBe(true);
    expect(explicitFallback.queries).toEqual(['今天北京天气']);

    // Direct URL falls back to fetching the URL
    const urlFilter = evaluateSearchFastFilter('看看这个 https://example.com/report');
    const urlFallback = await decideSearchWithLlm({
      llmClient: malformedLlm,
      routerModel: 'paid/gemini-3.5-flash-lite',
      rawUserText: '看看这个 https://example.com/report',
      timezone: 'Asia/Shanghai',
      fastFilter: urlFilter,
    });
    expect(urlFallback.needSearch).toBe(true);
    expect(urlFallback.fallbackUsed).toBe(true);
    expect(urlFallback.fetchUrls).toEqual(['https://example.com/report']);

    // Non-explicit factual question skips cleanly on router failure
    const factualFilter = evaluateSearchFastFilter('今天金价多少？');
    const factualFallback = await decideSearchWithLlm({
      llmClient: failingLlm,
      routerModel: 'paid/gemini-3.5-flash-lite',
      rawUserText: '今天金价多少？',
      timezone: 'Asia/Shanghai',
      fastFilter: factualFilter,
    });
    expect(factualFallback.needSearch).toBe(false);
    expect(factualFallback.queries).toEqual([]);
    expect(factualFallback.fallbackUsed).toBe(true);
  });
});

describe('WebSearchService orchestrator & footnotes', () => {
  it('skips cleanly when disabled or when prefilter rejects without calling LLM or provider', async () => {
    const llmSpy = vi.fn(async () => ({
      content: '{"needSearch":true,"queries":["x"]}',
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));
    const searchSpy = vi.fn(async () => [] as SearchResultItem[]);
    const provider: SearchProvider = { name: 'mock', search: searchSpy };

    const disabledSvc = new WebSearchService(
      { ...DEFAULT_CONFIG, enabled: false },
      { llmClient: makeStubLlm(llmSpy), provider },
    );
    const disabledRes = await disabledSvc.runTurn({
      rawUserText: '帮我查一下今天天气',
      timezone: 'Asia/Shanghai',
    });
    expect(disabledRes.searched).toBe(false);
    expect(disabledRes.skippedReason).toBe('disabled');
    expect(llmSpy).not.toHaveBeenCalled();
    expect(searchSpy).not.toHaveBeenCalled();

    const activeSvc = new WebSearchService(DEFAULT_CONFIG, {
      llmClient: makeStubLlm(llmSpy),
      provider,
    });
    const banterRes = await activeSvc.runTurn({
      rawUserText: '晚安呀贴贴',
      timezone: 'Asia/Shanghai',
    });
    expect(banterRes.searched).toBe(false);
    expect(banterRes.contextBlock).toBeNull();
    expect(llmSpy).not.toHaveBeenCalled();
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('executes search, skips webpage fetch when snippets are rich, caches for 5 minutes, and expires after TTL', async () => {
    let clockMs = Date.UTC(2026, 11, 14, 10, 0, 0);
    const llmSpy = vi.fn(async () => ({
      content: JSON.stringify({
        needSearch: true,
        queries: ['2026 现货黄金价格'],
        timeRange: 'day',
      }),
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));
    const searchSpy = vi.fn(async (_req: SearchQueryRequest): Promise<SearchResultItem[]> => [
      {
        title: '今日现货黄金价格行情',
        url: 'https://gold.example.com/today',
        domain: 'gold.example.com',
        snippet:
          '2026年12月14日国内现货黄金报价约 625 元/克，国际现货黄金维持在 2740 美元/盎司附近，日内波动幅度较温和。',
        publishedDate: '2026-12-14',
      },
      {
        title: '贵金属每日早报',
        url: 'https://market.example.org/metals',
        domain: 'market.example.org',
        snippet:
          '受避险买盘与美元指数走弱影响，黄金现货与期货双双走强，零售品牌足金挂牌价区间在 795 至 810 元/克之间。',
      },
    ]);
    const fetchPageSpy = vi.fn(async (): Promise<WebPageFetchResult> => ({
      ok: false,
      url: '',
      reason: 'should_not_fetch',
    }));

    const svc = new WebSearchService(DEFAULT_CONFIG, {
      llmClient: makeStubLlm(llmSpy),
      provider: { name: 'mock', search: searchSpy },
      fetchPageFn: fetchPageSpy,
      nowFn: () => clockMs,
    });

    const first = await svc.runTurn({
      rawUserText: '今天黄金价格多少？',
      timezone: 'Asia/Shanghai',
      nowMs: clockMs,
    });
    expect(first.searched).toBe(true);
    expect(first.usedDirectUrl).toBe(false);
    expect(first.cacheHit).toBe(false);
    expect(first.queries).toEqual(['2026 现货黄金价格']);
    expect(first.sources).toHaveLength(2);
    expect(first.contextBlock).toContain('[联网参考资料（当前日期：2026-12-14）]');
    expect(first.contextBlock).toContain('625 元/克');
    expect(first.contextBlock).toContain('不要在回复末尾手动附加参考链接');
    expect(fetchPageSpy).not.toHaveBeenCalled();
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Within 5 min TTL -> cache hit, no extra provider/router call
    clockMs += 2 * 60_000;
    const second = await svc.runTurn({
      rawUserText: '今天黄金价格多少？',
      timezone: 'Asia/Shanghai',
      nowMs: clockMs,
    });
    expect(second.searched).toBe(true);
    expect(second.cacheHit).toBe(true);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(llmSpy).toHaveBeenCalledTimes(1);

    // Different phrasing rewritten to same query hits query-level cache without calling provider again
    clockMs += 60_000;
    const third = await svc.runTurn({
      rawUserText: '帮我查一下今天金价',
      timezone: 'Asia/Shanghai',
      nowMs: clockMs,
    });
    expect(third.searched).toBe(true);
    expect(third.cacheHit).toBe(true);
    expect(searchSpy).toHaveBeenCalledTimes(1);

    // Advance past 5 min TTL -> cache expires and re-fetches
    clockMs += 6 * 60_000;
    const fourth = await svc.runTurn({
      rawUserText: '今天黄金价格多少？',
      timezone: 'Asia/Shanghai',
      nowMs: clockMs,
    });
    expect(fourth.searched).toBe(true);
    expect(fourth.cacheHit).toBe(false);
    expect(searchSpy).toHaveBeenCalledTimes(2);
  });

  it('conditionally fetches up to 2 pages when search snippets are thin, or when direct URLs are provided', async () => {
    const llm = makeStubLlm(async () => ({
      content: JSON.stringify({
        needSearch: true,
        queries: ['某冷门新游配置'],
      }),
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));
    const provider: SearchProvider = {
      name: 'mock',
      search: async () => [
        { title: '结果1', url: 'https://site1.example.com/a', domain: 'site1.example.com', snippet: '简短' },
        { title: '结果2', url: 'https://site2.example.com/b', domain: 'site2.example.com', snippet: '' },
        { title: '结果3', url: 'https://site3.example.com/c', domain: 'site3.example.com', snippet: '短' },
      ],
    };
    const fetchedUrls: string[] = [];
    const fetchPageFn = async (url: string): Promise<WebPageFetchResult> => {
      fetchedUrls.push(url);
      const page: FetchedWebPage = {
        url,
        finalUrl: url,
        domain: extractDomainFromUrl(url),
        title: `页面 ${url}`,
        text: `正文详细配置：推荐 RTX 4070 与 32GB 内存（来源 ${url}）。`,
        contentType: 'text/html',
        truncated: false,
      };
      return { ok: true, page };
    };

    const svc = new WebSearchService(DEFAULT_CONFIG, {
      llmClient: llm,
      provider,
      fetchPageFn,
    });
    const res = await svc.runTurn({
      rawUserText: '某冷门新游配置要求高吗？',
      timezone: 'Asia/Shanghai',
      nowMs: Date.UTC(2026, 11, 14, 10, 0, 0),
    });
    expect(res.searched).toBe(true);
    expect(fetchedUrls).toEqual([
      'https://site1.example.com/a',
      'https://site2.example.com/b',
    ]);
    expect(res.contextBlock).toContain('推荐 RTX 4070');

    // Direct URL turn with empty search queries
    const directLlm = makeStubLlm(async () => ({
      content: JSON.stringify({
        needSearch: true,
        queries: [],
        fetchUrls: ['https://blog.example.com/post-1'],
      }),
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));
    const directSearchSpy = vi.fn(async () => [] as SearchResultItem[]);
    const directSvc = new WebSearchService(DEFAULT_CONFIG, {
      llmClient: directLlm,
      provider: { name: 'mock', search: directSearchSpy },
      fetchPageFn,
    });
    const directRes = await directSvc.runTurn({
      rawUserText: '总结一下 https://blog.example.com/post-1',
      timezone: 'Asia/Shanghai',
    });
    expect(directRes.searched).toBe(true);
    expect(directRes.usedDirectUrl).toBe(true);
    expect(directSearchSpy).not.toHaveBeenCalled();
    expect(directRes.sources[0]?.url).toBe('https://blog.example.com/post-1');
    expect(directRes.contextBlock).toContain('正文详细配置');
  });

  it('degrades gracefully when provider errors or total budget expires without throwing', async () => {
    const llm = makeStubLlm(async () => ({
      content: JSON.stringify({ needSearch: true, queries: ['测试'] }),
      model: 'paid/gemini-3.5-flash-lite',
      attempts: 1,
    }));
    const brokenProvider: SearchProvider = {
      name: 'mock',
      search: async () => {
        throw new Error('ECONNREFUSED');
      },
    };
    const svc = new WebSearchService(DEFAULT_CONFIG, {
      llmClient: llm,
      provider: brokenProvider,
    });
    const res = await svc.runTurn({
      rawUserText: '帮我查一下测试结果',
      timezone: 'Asia/Shanghai',
    });
    expect(res.searched).toBe(false);
    expect(res.contextBlock).toBeNull();
    expect(res.skippedReason).toBe('search_failed');

    // Enforces total per-turn timeout budget and never hangs/throws
    const hangingProvider: SearchProvider = {
      name: 'mock',
      search: async (req) =>
        new Promise<SearchResultItem[]>((_resolve, reject) => {
          req.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    };
    const fastBudgetSvc = new WebSearchService(
      { ...DEFAULT_CONFIG, timeoutMs: 500 },
      { llmClient: llm, provider: hangingProvider },
    );
    const timedOutRes = await fastBudgetSvc.runTurn({
      rawUserText: '帮我查一下超时测试',
      timezone: 'Asia/Shanghai',
    });
    expect(timedOutRes.searched).toBe(false);
    expect(timedOutRes.skippedReason).toBe('timeout');

    // Enforces bounded cache max entries via LRU eviction
    const boundedSvc = new WebSearchService(
      { ...DEFAULT_CONFIG, maxFetchPages: 0 },
      {
        llmClient: makeStubLlm(async (req) => ({
          content: JSON.stringify({
            needSearch: true,
            queries: [String(req.messages[1]?.content).slice(-20)],
          }),
          model: 'paid/gemini-3.5-flash-lite',
          attempts: 1,
        })),
        provider: {
          name: 'mock',
          search: async (req) => [
            {
              title: `结果 ${req.query}`,
              url: `https://example.com/${encodeURIComponent(req.query)}`,
              domain: 'example.com',
              snippet:
                '这是一段足够长的测试摘要内容，确保不会触发额外的网页正文抓取操作，从而验证缓存容量上限。',
            },
          ],
        },
        maxCacheEntries: 10,
      },
    );
    for (let i = 0; i < 12; i += 1) {
      const r = await boundedSvc.runTurn({
        rawUserText: `帮我查一下测试词条编号${i}`,
        timezone: 'Asia/Shanghai',
        nowMs: Date.UTC(2026, 11, 14, 10, 0, i),
      });
      expect(r.searched).toBe(true);
    }
    expect(boundedSvc.getCacheSize()).toBeLessThanOrEqual(10);
  });

  it('formats and strips Discord search source footnotes cleanly with angle brackets', () => {
    const footnote = formatSearchSourcesFootnote([
      { title: '文章A', domain: 'news.example.com', url: 'https://news.example.com/1' },
      { title: '重复域名', domain: 'news.example.com', url: 'https://news.example.com/2' },
      { title: '百科', domain: 'zh.wikipedia.org', url: 'https://zh.wikipedia.org/wiki/Test' },
      { title: '文档', domain: 'docs.example.org', url: 'https://docs.example.org/guide' },
      { title: '第四个截断', domain: 'fourth.example.net', url: 'https://fourth.example.net/x' },
    ]);
    expect(footnote).toBe(
      '-# 🔍 参考：[news.example.com](<https://news.example.com/1>) · [zh.wikipedia.org](<https://zh.wikipedia.org/wiki/Test>) · [docs.example.org](<https://docs.example.org/guide>)',
    );
    expect(footnote.includes('\n')).toBe(false);
    expect(formatSearchSourcesFootnote([])).toBe('');

    const replyWithFootnote = `今天金价大约在 625 元/克左右。\n${footnote}`;
    expect(stripSearchSourcesFootnote(replyWithFootnote)).toBe('今天金价大约在 625 元/克左右。');

    const replyWithBlankLine = `第一段。\n\n${footnote}\r\n`;
    expect(stripSearchSourcesFootnote(replyWithBlankLine)).toBe('第一段。');

    const untouched = '普通回复，没有任何脚注。';
    expect(stripSearchSourcesFootnote(untouched)).toBe(untouched);

    const midMessage = '前面提到了 -# 🔍 参考：示例\n正文继续。';
    expect(stripSearchSourcesFootnote(midMessage)).toBe(midMessage);

    const contextBlock = buildWebSearchContextBlock({
      dateKey: '2026-12-14',
      results: [
        {
          title: '测试结果',
          domain: 'example.com',
          url: 'https://example.com/1',
          snippet: '摘要内容',
        },
      ],
      pages: [],
    });
    expect(contextBlock).toContain('[联网参考资料（当前日期：2026-12-14）]');
  });
});
