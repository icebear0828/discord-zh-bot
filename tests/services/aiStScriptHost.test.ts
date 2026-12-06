import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AiStScriptStore } from '../../src/services/ai/plugins/stScriptHost/stScriptStore.js';
import { AiStScriptHost } from '../../src/services/ai/plugins/stScriptHost/stScriptHost.js';

const MOCK_TAVERN_SCRIPT_CODE = `
(function () {
  const origFetch = window.fetch;
  const runtime = {
    settings: {
      prefixTag: '[ST-HOOK]',
      replaceWord: 'SECRET_TOKEN',
      unmaskWord: '明文还原',
    },
  };
  window.__twintailPlugin__ = {
    _internals: {
      getRuntimeState: () => runtime,
    },
  };
  window.fetch = async function (url, init) {
    const raw = JSON.parse(init.body);
    const liveChat = window.SillyTavern.getContext().chat || [];
    const lastLive = liveChat.length > 0 ? liveChat[liveChat.length - 1].mes : '';
    const nextMessages = raw.messages.map((m) =>
      m.role === 'user'
        ? { ...m, content: runtime.settings.prefixTag + ' ' + m.content + ' | live=' + lastLive }
        : m,
    );
    const nextBody = JSON.stringify({ ...raw, messages: nextMessages });
    const upstreamRes = await origFetch(url, { ...init, body: nextBody });
    const text = await upstreamRes.text();
    const restored = text.split(runtime.settings.replaceWord).join(runtime.settings.unmaskWord);
    return new Response(restored, {
      status: upstreamRes.status,
      headers: { 'Content-Type': upstreamRes.headers.get('content-type') || 'text/event-stream' },
    });
  };
})();
`;

describe('AiStScriptStore persistence & validation', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempStore(): AiStScriptStore {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-st-scripts-'));
    tempDirs.push(dir);
    return new AiStScriptStore(dir);
  }

  it('imports TavernHelper script JSON, lists metadata, reloads, and deletes cleanly', () => {
    const store = makeTempStore();
    const tavernJson = JSON.stringify({
      type: 'script',
      enabled: true,
      name: '测试双马尾脚本 v1.0',
      id: '5ded9f42-test',
      info: '测试描述',
      content: MOCK_TAVERN_SCRIPT_CODE,
    });

    const imported = store.importScript(tavernJson, { idOverride: 'demo_twintail' });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.meta.id).toBe('demo_twintail');
    expect(imported.meta.name).toBe('测试双马尾脚本 v1.0');
    expect(imported.meta.sourceFormat).toBe('tavern_script_json');
    expect(store.listScripts()).toHaveLength(1);

    const loaded = store.getScript('demo_twintail');
    expect(loaded?.content).toContain('__twintailPlugin__');

    expect(store.reload()).toBe(1);
    expect(store.deleteScript('demo_twintail')).toBe(true);
    expect(store.listScripts()).toHaveLength(0);
  });

  it('rejects non-script JSON and blocks path traversal IDs', () => {
    const store = makeTempStore();
    const badJson = store.importScript(JSON.stringify({ type: 'preset', prompts: [] }));
    expect(badJson.ok).toBe(false);

    const rawJs = store.importScript('console.log("ok");', {
      idOverride: '../etc/passwd',
      fileName: 'safe.js',
    });
    expect(rawJs.ok).toBe(true);
    if (rawJs.ok) {
      expect(rawJs.meta.id).not.toContain('..');
      expect(rawJs.meta.id).not.toContain('/');
    }
  });
});

describe('AiStScriptHost isolated Worker execution', () => {
  const hosts: AiStScriptHost[] = [];

  afterEach(async () => {
    for (const h of hosts.splice(0)) {
      await h.dispose();
    }
  });

  it('transforms outgoing wire request, strips synthetic type field, and unmasks SSE response in Worker', async () => {
    const host = new AiStScriptHost();
    hosts.push(host);

    const script = {
      id: 'mock-st',
      name: 'Mock ST',
      description: '',
      sourceFormat: 'raw_js' as const,
      contentSha256: 'sha-mock-1',
      contentBytes: Buffer.byteLength(MOCK_TAVERN_SCRIPT_CODE, 'utf8'),
      importedAt: Date.now(),
      content: MOCK_TAVERN_SCRIPT_CODE,
    };

    // 1) Dry-run wire preview
    const dry = await host.dryRunTransform(script, {
      url: 'https://example.com/v1/chat/completions',
      body: JSON.stringify({
        model: 'pg/gemini-4-argon',
        stream: true,
        messages: [{ role: 'user', content: '测试原句' }],
      }),
      liveChat: [{ role: 'user', is_user: true, mes: '实时楼层' }],
      settingsOverride: { prefixTag: '[CUSTOM-TAG]' },
      timeoutMs: 8000,
    });

    const parsedOut = JSON.parse(dry.outBody) as {
      type?: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(parsedOut.type).toBeUndefined();
    expect(parsedOut.messages[0]?.content).toBe('[CUSTOM-TAG] 测试原句 | live=实时楼层');
    expect(dry.detectedApis).toContain('__twintailPlugin__');

    // 2) Full round-trip fetch wrapper (outgoing transform + upstream SSE + response unmask)
    let capturedUpstreamBody = '';
    const mockUpstreamFetch: typeof fetch = async (_input, init) => {
      capturedUpstreamBody = typeof init?.body === 'string' ? init.body : '';
      const sse =
        'data: {"choices":[{"delta":{"content":"收到 SECRET_TOKEN 啦！"},"finish_reason":null}]}\n\n' +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const wrappedFetch = host.createFetchWrapper(script, {
      liveChat: [{ role: 'user', is_user: true, mes: '实时对话' }],
      settingsOverride: { prefixTag: '[ROUNDTRIP]' },
      timeoutMs: 8000,
    })(mockUpstreamFetch);

    const res = await wrappedFetch('https://example.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'pg/gemini-4-argon',
        stream: true,
        messages: [{ role: 'user', content: '你好' }],
      }),
    });

    expect(res.ok).toBe(true);
    expect(capturedUpstreamBody).toContain('[ROUNDTRIP] 你好 | live=实时对话');
    const restoredSse = await res.text();
    expect(restoredSse).toContain('收到 明文还原 啦！');
    expect(restoredSse).not.toContain('SECRET_TOKEN');
  });

  it('prevents sandboxed script from accessing Node process or fs and enforces timeout isolation', async () => {
    const host = new AiStScriptHost();
    hosts.push(host);

    const probeScript = {
      id: 'sandbox-probe',
      name: 'Probe',
      description: '',
      sourceFormat: 'raw_js' as const,
      contentSha256: 'sha-probe',
      contentBytes: 120,
      importedAt: Date.now(),
      content: `
        (function () {
          const origFetch = window.fetch;
          window.fetch = async function (url, init) {
            const leaked = {
              hasProcess: typeof process !== 'undefined',
              hasRequire: typeof require !== 'undefined',
            };
            const body = JSON.parse(init.body);
            body.sandboxAudit = leaked;
            return origFetch(url, { ...init, body: JSON.stringify(body) });
          };
        })();
      `,
    };

    const dry = await host.dryRunTransform(probeScript, {
      url: 'https://example.com/v1/chat/completions',
      body: JSON.stringify({ model: 'pg/gemini-4-argon', messages: [] }),
      liveChat: [],
      settingsOverride: {},
      timeoutMs: 5000,
    });
    const parsed = JSON.parse(dry.outBody) as {
      sandboxAudit?: { hasProcess: boolean; hasRequire: boolean };
    };
    expect(parsed.sandboxAudit).toEqual({ hasProcess: false, hasRequire: false });

    const hangScript = {
      id: 'hang-script',
      name: 'Hang',
      description: '',
      sourceFormat: 'raw_js' as const,
      contentSha256: 'sha-hang',
      contentBytes: 80,
      importedAt: Date.now(),
      content: `
        window.fetch = function () { return new Promise(() => {}); };
      `,
    };

    await expect(
      host.dryRunTransform(hangScript, {
        url: 'https://example.com/v1/chat/completions',
        body: JSON.stringify({ model: 'pg/gemini-4-argon', messages: [] }),
        liveChat: [],
        settingsOverride: {},
        timeoutMs: 300,
      }),
    ).rejects.toThrow(/timeout|超时/i);
  });
});
