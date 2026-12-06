/**
 * Self-contained CommonJS source string executed inside a Node `worker_threads` Worker
 * (`new Worker(ST_SCRIPT_WORKER_SOURCE, { eval: true })`).
 *
 * Double isolation:
 * 1) Separate V8 Worker isolate with bounded heap (`resourceLimits`) and hard termination timeout.
 * 2) Clean `node:vm` browser-like sandbox without `process`, `require`, `fs`, or host sockets.
 */
export const ST_SCRIPT_WORKER_SOURCE = `'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

if (!parentPort) {
  throw new Error('stScriptWorker must run inside worker_threads');
}

const scriptId = String(workerData.scriptId || 'st-script');
const scriptCode = String(workerData.scriptCode || '');

const storageMap = new Map();
const localStorageMock = {
  get length() {
    return storageMap.size;
  },
  key(i) {
    return Array.from(storageMap.keys())[i] ?? null;
  },
  getItem(k) {
    const key = String(k);
    return storageMap.has(key) ? storageMap.get(key) : null;
  },
  setItem(k, v) {
    storageMap.set(String(k), String(v));
  },
  removeItem(k) {
    storageMap.delete(String(k));
  },
  clear() {
    storageMap.clear();
  },
};

function makeDummyEl() {
  return {
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    removeChild() {},
    insertBefore() {},
    remove() {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 48, height: 48 }),
    innerHTML: '',
    textContent: '',
  };
}

const docMock = {
  readyState: 'complete',
  head: makeDummyEl(),
  body: makeDummyEl(),
  documentElement: {
    clientWidth: 1280,
    clientHeight: 800,
    style: { setProperty() {}, removeProperty() {} },
  },
  createElement: () => makeDummyEl(),
  createTextNode: (t) => ({ textContent: String(t ?? '') }),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};

let currentLiveChat = [];
let activeBeginRequestId = null;
const pendingResponses = new Map();
const stripSyntheticTypeSet = new Set();

function headersToPlainObject(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function') {
    h.forEach((v, k) => {
      out[String(k)] = String(v);
    });
    return out;
  }
  if (Array.isArray(h)) {
    for (const pair of h) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0])] = String(pair[1]);
      }
    }
    return out;
  }
  if (typeof h === 'object') {
    for (const [k, v] of Object.entries(h)) {
      if (v !== undefined) out[String(k)] = String(v);
    }
  }
  return out;
}

function maybeStripSyntheticType(bodyStr, shouldStrip) {
  if (!shouldStrip || typeof bodyStr !== 'string') return bodyStr;
  try {
    const parsed = JSON.parse(bodyStr);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type === 'normal') {
      delete parsed.type;
      return JSON.stringify(parsed);
    }
  } catch (_) {}
  return bodyStr;
}

async function rawHostFetch(input, init) {
  const reqId = activeBeginRequestId;
  activeBeginRequestId = null;
  if (!reqId) {
    throw new Error('Unexpected background fetch outside an active request in ST script sandbox');
  }
  const url = typeof input === 'string' ? input : (input && input.url ? String(input.url) : '');
  let bodyStr = '';
  if (init && typeof init.body === 'string') {
    bodyStr = init.body;
  } else if (init && init.body instanceof Uint8Array) {
    bodyStr = new TextDecoder().decode(init.body);
  }
  const shouldStrip = stripSyntheticTypeSet.has(reqId);
  stripSyntheticTypeSet.delete(reqId);
  const cleanOutBody = maybeStripSyntheticType(bodyStr, shouldStrip);
  const outHeaders = headersToPlainObject(init && init.headers);

  return new Promise((resolve, reject) => {
    pendingResponses.set(reqId, { resolve, reject });
    parentPort.postMessage({
      type: 'outgoingCaptured',
      requestId: reqId,
      outUrl: url,
      outBody: cleanOutBody,
      outHeaders,
    });
  });
}

const sandbox = {
  console: {
    log() {},
    info() {},
    warn() {},
    error() {},
  },
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval() {},
  URL,
  URLSearchParams,
  Headers,
  Request,
  Response,
  AbortController,
  TextEncoder,
  TextDecoder,
  ReadableStream,
  TransformStream,
  Uint8Array,
  ArrayBuffer,
  DataView,
  Blob,
  atob,
  btoa,
  crypto,
  performance,
  structuredClone,
  fetch: rawHostFetch,
  localStorage: localStorageMock,
  sessionStorage: localStorageMock,
  document: docMock,
  location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000', host: 'localhost:8000' },
  navigator: { userAgent: 'BotStScriptSandbox/1.0' },
  innerWidth: 1280,
  innerHeight: 800,
  SillyTavern: {
    getContext: () => ({
      chat: currentLiveChat,
    }),
  },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
  CustomEvent: class CustomEvent {
    constructor(type, opts) {
      this.type = type;
      this.detail = opts ? opts.detail : undefined;
    }
  },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
sandbox.top = sandbox;
sandbox.parent = sandbox;

vm.createContext(sandbox);
vm.runInContext(scriptCode, sandbox, {
  filename: scriptId + '.js',
  timeout: 8000,
});

function detectApis() {
  const apis = [];
  if (sandbox.__twintailPlugin__) apis.push('__twintailPlugin__');
  if (typeof sandbox.__botApplyScriptSettings__ === 'function') apis.push('__botApplyScriptSettings__');
  if (sandbox.fetch !== rawHostFetch) apis.push('window.fetch');
  return apis;
}

function applySettingsOverride(override) {
  if (!override || typeof override !== 'object') return;
  sandbox.__botScriptSettings__ = { ...override };
  try {
    localStorageMock.setItem('__bot_script_settings__', JSON.stringify(override));
  } catch (_) {}

  if (typeof sandbox.__botApplyScriptSettings__ === 'function') {
    try {
      sandbox.__botApplyScriptSettings__(override);
    } catch (_) {}
  }

  const tt = sandbox.__twintailPlugin__;
  if (tt && typeof tt === 'object') {
    try {
      const rt = tt._internals && typeof tt._internals.getRuntimeState === 'function'
        ? tt._internals.getRuntimeState()
        : null;
      if (rt && rt.settings && typeof rt.settings === 'object') {
        for (const [k, v] of Object.entries(override)) {
          rt.settings[k] = v;
        }
      }
    } catch (_) {}

    for (const [k, v] of Object.entries(override)) {
      const setterName = 'set' + k.charAt(0).toUpperCase() + k.slice(1);
      if (typeof tt[setterName] === 'function') {
        try {
          tt[setterName](v);
        } catch (_) {}
      }
    }
  }
}

setTimeout(() => {
  parentPort.postMessage({ type: 'ready', detectedApis: detectApis() });
}, 30);

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'beginRequest') {
    const reqId = String(msg.requestId);
    const url = String(msg.url || '');
    const headers = msg.headers && typeof msg.headers === 'object' ? msg.headers : {};
    let bodyStr = String(msg.body || '');

    currentLiveChat = Array.isArray(msg.liveChat) ? msg.liveChat : [];
    applySettingsOverride(msg.settingsOverride);

    // Inject SillyTavern primary turn marker ("type": "normal") when absent so ST scripts
    // like Twintail treat this request as the main story turn; stripped before returning outBody.
    try {
      const parsed = JSON.parse(bodyStr);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type === undefined) {
        parsed.type = 'normal';
        bodyStr = JSON.stringify(parsed);
        stripSyntheticTypeSet.add(reqId);
      }
    } catch (_) {}

    activeBeginRequestId = reqId;
    const hookedFetch = sandbox.fetch;
    Promise.resolve()
      .then(() =>
        hookedFetch(url, {
          method: 'POST',
          headers,
          body: bodyStr,
        }),
      )
      .then(async (finalRes) => {
        if (activeBeginRequestId === reqId) {
          activeBeginRequestId = null;
        }
        const status = finalRes && typeof finalRes.status === 'number' ? finalRes.status : 200;
        const contentType =
          finalRes && finalRes.headers && typeof finalRes.headers.get === 'function'
            ? finalRes.headers.get('content-type') || 'text/event-stream'
            : 'text/event-stream';
        const text = finalRes && typeof finalRes.text === 'function' ? await finalRes.text() : '';
        parentPort.postMessage({
          type: 'responseComplete',
          requestId: reqId,
          status,
          contentType,
          bodyText: text,
        });
      })
      .catch((err) => {
        if (activeBeginRequestId === reqId) {
          activeBeginRequestId = null;
        }
        pendingResponses.delete(reqId);
        stripSyntheticTypeSet.delete(reqId);
        parentPort.postMessage({
          type: 'requestError',
          requestId: reqId,
          message: err && err.message ? String(err.message) : String(err),
        });
      });
    return;
  }

  if (msg.type === 'feedResponse') {
    const reqId = String(msg.requestId);
    const pending = pendingResponses.get(reqId);
    if (!pending) return;
    pendingResponses.delete(reqId);
    const res = new Response(String(msg.bodyText ?? ''), {
      status: Number(msg.status) || 200,
      headers: { 'Content-Type': String(msg.contentType || 'text/event-stream') },
    });
    pending.resolve(res);
    return;
  }

  if (msg.type === 'abortRequest') {
    const reqId = String(msg.requestId);
    const pending = pendingResponses.get(reqId);
    if (pending) {
      pendingResponses.delete(reqId);
      pending.reject(new Error('Aborted by host'));
    }
    stripSyntheticTypeSet.delete(reqId);
  }
});
`;
