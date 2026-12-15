import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadEnv } from '../../src/config/env.js';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { createBuiltinDefaultPreset } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { SearxngSearchProvider } from '../../src/services/ai/search/searxngProvider.js';
import {
  WebSearchService,
  formatSearchSourcesFootnote,
} from '../../src/services/ai/search/webSearchService.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';

const GUILD_ID = 'e2e-search-guild';
const CHANNEL_ID = 'e2e-search-chan';
const VOICE_CHANNEL_ID = 'e2e-search-voice-chan';
const USER_ID = '100000000000000011';
const BOT_ID = '100000000000000099';

async function runSearchE2E(): Promise<void> {
  const env = loadEnv();
  if (!env.llm || !env.llm.baseUrl || !env.llm.apiKey || !env.llm.model) {
    throw new Error('缺少 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL 环境变量，无法执行真实联网搜索 E2E 检查');
  }
  if (!env.search?.enabled || !env.search.baseUrl) {
    throw new Error(
      '缺少已启用的 SEARCH_BASE_URL 环境变量（SEARCH_ENABLED 未开启或未配置 SearXNG 地址），无法执行真实联网搜索 E2E 检查',
    );
  }

  const db = createDatabase(':memory:');
  const tmpPacksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-e2e-search-'));

  try {
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);
    const llmClient = new LlmClient(env.llm);

    const diskPacksDir = path.join(path.dirname(path.resolve(env.dbPath)), 'ai-packs');
    const diskPackStore = new AiPackStore(diskPacksDir);
    diskPackStore.ensureInitialized();

    const packStore = new AiPackStore(tmpPacksDir);
    packStore.ensureInitialized();
    const diskCommunity = diskPackStore.getCard('community');
    if (diskCommunity) {
      packStore.saveCard(diskCommunity);
    }
    const basePreset = diskPackStore.getPreset('default-chat') ?? createBuiltinDefaultPreset();
    packStore.savePreset(basePreset);

    const searchProvider = new SearxngSearchProvider({
      baseUrl: env.search.baseUrl,
      defaultMaxResults: env.search.maxResults,
      defaultTimeoutMs: env.search.timeoutMs,
    });
    const webSearchService = new WebSearchService(env.search, {
      llmClient,
      provider: searchProvider,
    });

    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      llmClient,
      fetch,
      packStore,
      undefined,
      env.timezone,
      undefined,
      undefined,
      undefined,
      undefined,
      env.peerChat,
      webSearchService,
    );

    if (packStore.getCard('community')) {
      aiService.setGuildActiveCard(GUILD_ID, 'community');
    }

    console.log(
      `[E2E-SEARCH] SearXNG=${env.search.baseUrl} | router=${env.search.routerModel} | main=${env.llm.model}`,
    );

    // Call #1: Realtime / factual Chinese query
    const t1 = Date.now();
    const res1 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        userName: '测试群友',
        messageId: 'e2e_search_m1',
        messageTimestamp: t1,
        userContent: '今天东京天气怎么样，大概多少度？简短告诉我',
      },
      BOT_ID,
    );
    if (!res1.ok) {
      throw new Error(`[E2E-SEARCH #1/5] 失败 (${res1.errorCode}): ${res1.errorMessage}`);
    }
    if (!res1.searchTrace?.searched) {
      throw new Error(
        `[E2E-SEARCH #1/5] 预期触发联网搜索，但实际未触发: ${JSON.stringify(res1.searchTrace)}`,
      );
    }
    if (res1.searchTrace.queries.length === 0) {
      throw new Error('[E2E-SEARCH #1/5] 预期生成至少 1 条搜索词，但 queries 为空');
    }
    if (!res1.searchSources || res1.searchSources.length === 0) {
      throw new Error('[E2E-SEARCH #1/5] 预期返回 searchSources，但为空');
    }
    const footnote1 = formatSearchSourcesFootnote(res1.searchSources);
    if (!footnote1.startsWith('-# 🔍 参考：') || !footnote1.includes('<http')) {
      throw new Error(`[E2E-SEARCH #1/5] 来源脚注格式异常: ${footnote1}`);
    }
    console.log(
      `[E2E-SEARCH #1/5 实时事实查询] OK (${Date.now() - t1}ms, searchMs=${res1.searchTrace.latencyMs}ms, queries=${JSON.stringify(res1.searchTrace.queries)}, sources=${res1.searchSources.length}) | 回复: ${res1.replyText.replace(/\s+/g, ' ').slice(0, 120)} | 脚注: ${footnote1}`,
    );

    // Call #2: Direct public URL fetch & summary
    const t2 = Date.now();
    const res2 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        userName: '测试群友',
        messageId: 'e2e_search_m2',
        messageTimestamp: t2,
        userContent: '帮我看看这个网页写了什么，一句话总结：https://example.com',
      },
      BOT_ID,
    );
    if (!res2.ok) {
      throw new Error(`[E2E-SEARCH #2/5] 失败 (${res2.errorCode}): ${res2.errorMessage}`);
    }
    if (!res2.searchTrace?.searched || !res2.searchTrace.usedDirectUrl) {
      throw new Error(
        `[E2E-SEARCH #2/5] 预期触发直链抓取，实际 trace=${JSON.stringify(res2.searchTrace)}`,
      );
    }
    if (
      !res2.searchSources ||
      !res2.searchSources.some((source) => source.domain.includes('example.com'))
    ) {
      throw new Error(
        `[E2E-SEARCH #2/5] 预期来源包含 example.com，实际 sources=${JSON.stringify(res2.searchSources)}`,
      );
    }
    const footnote2 = formatSearchSourcesFootnote(res2.searchSources);
    console.log(
      `[E2E-SEARCH #2/5 直链网页抓取] OK (${Date.now() - t2}ms, searchMs=${res2.searchTrace.latencyMs}ms, sources=${res2.searchSources.length}) | 回复: ${res2.replyText.replace(/\s+/g, ' ').slice(0, 120)} | 脚注: ${footnote2}`,
    );

    // Call #3: Pure casual banter -> fast-filter skips cleanly
    const t3 = Date.now();
    const res3 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: USER_ID,
        userName: '测试群友',
        messageId: 'e2e_search_m3',
        messageTimestamp: t3,
        userContent: '笨蛋你在干嘛呢',
      },
      BOT_ID,
    );
    if (!res3.ok) {
      throw new Error(`[E2E-SEARCH #3/5] 失败 (${res3.errorCode}): ${res3.errorMessage}`);
    }
    if (!res3.searchTrace || res3.searchTrace.searched) {
      throw new Error(
        `[E2E-SEARCH #3/5] 闲聊预期跳过搜索，实际 trace=${JSON.stringify(res3.searchTrace)}`,
      );
    }
    if (
      res3.searchTrace.skippedReason !== 'no_signal' &&
      res3.searchTrace.skippedReason !== 'banter_or_greeting'
    ) {
      throw new Error(
        `[E2E-SEARCH #3/5] 预期快筛跳过，实际 skippedReason=${res3.searchTrace.skippedReason}`,
      );
    }
    if (res3.searchSources !== undefined) {
      throw new Error('[E2E-SEARCH #3/5] 未搜索时不应返回 searchSources');
    }
    console.log(
      `[E2E-SEARCH #3/5 纯闲聊零开销跳过] OK (${Date.now() - t3}ms, skipped=${res3.searchTrace.skippedReason}) | 回复: ${res3.replyText.replace(/\s+/g, ' ').slice(0, 100)}`,
    );

    // Call #4: Voice mode casual factual question -> fast-filter skips (explicit-only in voice)
    const t4 = Date.now();
    const res4 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: VOICE_CHANNEL_ID,
        userId: USER_ID,
        userName: '测试群友',
        messageId: 'e2e_search_m4',
        messageTimestamp: t4,
        userContent: '今天东京天气怎么样？',
        voiceMode: {
          enabled: true,
        },
      },
      BOT_ID,
    );
    if (!res4.ok) {
      throw new Error(`[E2E-SEARCH #4/5] 失败 (${res4.errorCode}): ${res4.errorMessage}`);
    }
    if (!res4.searchTrace || res4.searchTrace.searched) {
      throw new Error(
        `[E2E-SEARCH #4/5] 语音普通提问预期跳过搜索，实际 trace=${JSON.stringify(res4.searchTrace)}`,
      );
    }
    if (res4.searchTrace.skippedReason !== 'voice_no_explicit_trigger') {
      throw new Error(
        `[E2E-SEARCH #4/5] 语音普通提问预期 skippedReason=voice_no_explicit_trigger，实际=${res4.searchTrace.skippedReason}`,
      );
    }
    if (res4.searchSources !== undefined) {
      throw new Error('[E2E-SEARCH #4/5] 语音模式不应返回 searchSources');
    }
    console.log(
      `[E2E-SEARCH #4/5 语音普通问句零开销跳过] OK (${Date.now() - t4}ms, skipped=${res4.searchTrace.skippedReason}) | 回复: ${res4.replyText.replace(/\s+/g, ' ').slice(0, 100)}`,
    );

    // Call #5: Voice mode explicit search query -> triggers search, returns NO footnotes
    const t5 = Date.now();
    const res5 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: VOICE_CHANNEL_ID,
        userId: USER_ID,
        userName: '测试群友',
        messageId: 'e2e_search_m5',
        messageTimestamp: t5,
        userContent: '帮我查一下今天东京天气',
        voiceMode: {
          enabled: true,
        },
      },
      BOT_ID,
    );
    if (!res5.ok) {
      throw new Error(`[E2E-SEARCH #5/5] 失败 (${res5.errorCode}): ${res5.errorMessage}`);
    }
    if (!res5.searchTrace?.searched) {
      throw new Error(
        `[E2E-SEARCH #5/5] 语音显式搜索预期触发联网搜索，实际 trace=${JSON.stringify(res5.searchTrace)}`,
      );
    }
    if (res5.searchSources !== undefined) {
      throw new Error('[E2E-SEARCH #5/5] 语音模式即使搜索命中也不应返回 searchSources 脚注');
    }
    console.log(
      `[E2E-SEARCH #5/5 语音显式搜索(零脚注)] OK (${Date.now() - t5}ms, searchMs=${res5.searchTrace.latencyMs}ms, cacheHit=${res5.searchTrace.cacheHit}, queries=${JSON.stringify(res5.searchTrace.queries)}) | 回复: ${res5.replyText.replace(/\s+/g, ' ').slice(0, 120)}`,
    );

    console.log('[E2E-SEARCH] 真实 SearXNG + 路由模型 + 主模型全套检查（5 轮）全部成功！');
  } finally {
    db.close();
    fs.rmSync(tmpPacksDir, { recursive: true, force: true });
  }
}

void runSearchE2E().catch((err) => {
  console.error('[E2E-SEARCH] 真实联网搜索 E2E 检查失败:', err);
  process.exit(1);
});
