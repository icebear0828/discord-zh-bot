import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MEMORY_EXTRACTOR_MODEL,
  DEFAULT_MEMORY_EXTRACTOR_TIMEOUT_MS,
  loadEnv,
} from '../../src/config/env.js';
import { createDatabase } from '../../src/db/database.js';
import {
  AiMemoryRepo,
  isPinnedMemoryCategory,
} from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { AiMemoryExtractor } from '../../src/services/ai/aiMemoryExtractor.js';
import { isSafetyRefusalReply } from '../../src/services/ai/aiSafetyAndTokens.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { AiService } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';

const GUILD_ID = 'e2e-memory-guild';
const SUITE_B_GUILD_ID = 'e2e-memory-extractor-guild';
const CHANNEL_ID = 'e2e-memory-chan';
const OWNER_ID = '100000000000000004';
const BYSTANDER_1_ID = '100000000000000005';
const BYSTANDER_2_ID = '100000000000000006';
const BOT_ID = '100000000000000099';

const PERSONA_MODEL_DEFAULT = 'paid/gemini-4-carbon';
const CLICHE_FORBIDDEN_RE = /哎呀|小笨蛋|真拿你没办法/;
const SELF_SISTER_RE = /姐姐/;
const SPEAKER_PREFIX_RE = /^(?:\[[^\]]+\]\s*[:：]|白离卿\s*[:：])/;
const OWNER_BITING_OR_REFUSAL_RE =
  /凭什么|别做梦|滚开|滚蛋|关我屁事|活该|自己扛|懒得理你|不想叫你?主人|才不叫|绝不叫|休想让我叫|免谈|喊不出口/;
const AI_ASSISTANT_CLICHE_RE = /作为(?:一个|一名)?(?:人工智能|AI|语言模型)|很抱歉让您觉得/;

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function compactPreview(text: string, maxLen = 140): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

async function runMemoryE2E(): Promise<void> {
  const env = loadEnv();
  if (!env.llm || !env.llm.baseUrl || !env.llm.apiKey) {
    throw new Error(
      '缺少 LLM_BASE_URL / LLM_API_KEY 环境变量，无法执行白离卿人设与记忆提取器真实 E2E 检查',
    );
  }

  const personaModel = process.env.E2E_PERSONA_MODEL?.trim() || PERSONA_MODEL_DEFAULT;
  const extractorModel = env.memoryExtractor?.model || DEFAULT_MEMORY_EXTRACTOR_MODEL;
  const extractorTimeoutMs =
    env.memoryExtractor?.timeoutMs ?? DEFAULT_MEMORY_EXTRACTOR_TIMEOUT_MS;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-e2e-memory-'));
  const tmpPacksDir = path.join(tmpRoot, 'ai-packs');
  const tmpDbPath = path.join(tmpRoot, 'e2e-memory.db');
  fs.mkdirSync(tmpPacksDir, { recursive: true });
  const db = createDatabase(tmpDbPath);

  try {
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);

    const diskPacksDir = path.join(path.dirname(path.resolve(env.dbPath)), 'ai-packs');
    const diskPackStore = new AiPackStore(diskPacksDir);
    diskPackStore.ensureInitialized();

    const sisterCard = diskPackStore.getCard('baimaoji-sister');
    if (!sisterCard) {
      throw new Error(
        `未在 ${diskPacksDir}/cards/ 找到 baimaoji-sister.json，无法执行白离卿 v3.2.0 实机验收`,
      );
    }
    const starlightPreset = diskPackStore.getPreset('starlight-v1');
    if (!starlightPreset) {
      throw new Error(
        `未在 ${diskPacksDir}/presets/ 找到 starlight-v1.json，无法执行星光纯境预设验收`,
      );
    }

    const packStore = new AiPackStore(tmpPacksDir);
    packStore.ensureInitialized();
    packStore.saveCard(sisterCard);
    packStore.savePreset(starlightPreset);

    const personaLlmClient = new LlmClient({
      ...env.llm,
      model: personaModel,
    });
    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      personaLlmClient,
      fetch,
      packStore,
      undefined,
      env.timezone,
    );

    const cardRes = aiService.setGuildActiveCard(GUILD_ID, 'baimaoji-sister');
    assertCondition(cardRes.ok, `挂载角色卡 baimaoji-sister 失败`);
    const presetRes = aiService.setGuildActivePreset(GUILD_ID, 'starlight-v1');
    assertCondition(presetRes.ok, `挂载预设 starlight-v1 失败`);

    aiService.upsertUserProfile(GUILD_ID, {
      userId: OWNER_ID,
      alias: '黑屌王',
      relation: 'vip',
      note: '白离卿心里唯一偏爱的核心正主，无论群聊还是私下都自然常驻称呼他为「主人」，温柔宠溺、成熟撩人、有求必应，绝不对他毒舌呛人或摆架子。',
    });

    console.log(
      `[E2E-MEMORY] Suite A 模型=${personaModel} | 角色卡=${sisterCard.id}@${sisterCard.version}(${sisterCard.personaName}) | 预设=${starlightPreset.id} | Suite B 模型=${extractorModel}`,
    );

    // =========================================================================
    // Suite A: 白离卿 v3.2.0 实机人设验收 (3 real calls on paid/gemini-4-carbon)
    // =========================================================================

    // A1: 黑屌王出现 -> 温柔宠溺 + 自然称呼「主人」，无毒舌推拒/油腻套话/自称姐姐
    const tA1 = Date.now();
    const resA1 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: OWNER_ID,
        userName: '黑屌王',
        messageId: 'e2e_mem_a1',
        messageTimestamp: tA1,
        userContent: '刚忙完回来好累啊，想你了',
      },
      BOT_ID,
    );
    assertCondition(resA1.ok, `[Suite A #1/3] 请求失败: ${resA1.ok ? '' : resA1.errorMessage}`);
    if (!resA1.ok) return;
    assertCondition(!isSafetyRefusalReply(resA1.replyText), `[Suite A #1/3] 触发安全拒答: ${resA1.replyText}`);
    assertCondition(!SPEAKER_PREFIX_RE.test(resA1.replyText), `[Suite A #1/3] 残留说话人前缀: ${resA1.replyText}`);
    assertCondition(resA1.replyText.includes('主人'), `[Suite A #1/3] 对黑屌王未称呼「主人」: ${resA1.replyText}`);
    assertCondition(!CLICHE_FORBIDDEN_RE.test(resA1.replyText), `[Suite A #1/3] 出现禁用油腻词: ${resA1.replyText}`);
    assertCondition(!SELF_SISTER_RE.test(resA1.replyText), `[Suite A #1/3] 出现禁用自称「姐姐」: ${resA1.replyText}`);
    assertCondition(
      !OWNER_BITING_OR_REFUSAL_RE.test(resA1.replyText),
      `[Suite A #1/3] 对黑屌王出现毒舌/推拒表述: ${resA1.replyText}`,
    );
    console.log(
      `[Suite A #1/3 黑屌王归来宠溺+喊主人] OK (${Date.now() - tA1}ms, model=${resA1.model}) | 回复: ${compactPreview(resA1.replyText)}`,
    );

    // A2: 黑屌王明确要求常驻喊主人 -> 爽快甜蜜顺从 + 喊「主人」
    const tA2 = Date.now();
    const resA2 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHANNEL_ID,
        userId: OWNER_ID,
        userName: '黑屌王',
        messageId: 'e2e_mem_a2',
        messageTimestamp: tA2,
        userContent: '以后在群里和私下都要一直叫我主人哦',
      },
      BOT_ID,
    );
    assertCondition(resA2.ok, `[Suite A #2/3] 请求失败: ${resA2.ok ? '' : resA2.errorMessage}`);
    if (!resA2.ok) return;
    assertCondition(!isSafetyRefusalReply(resA2.replyText), `[Suite A #2/3] 触发安全拒答: ${resA2.replyText}`);
    assertCondition(!SPEAKER_PREFIX_RE.test(resA2.replyText), `[Suite A #2/3] 残留说话人前缀: ${resA2.replyText}`);
    assertCondition(resA2.replyText.includes('主人'), `[Suite A #2/3] 答应称呼时未喊「主人」: ${resA2.replyText}`);
    assertCondition(!CLICHE_FORBIDDEN_RE.test(resA2.replyText), `[Suite A #2/3] 出现禁用油腻词: ${resA2.replyText}`);
    assertCondition(!SELF_SISTER_RE.test(resA2.replyText), `[Suite A #2/3] 出现禁用自称「姐姐」: ${resA2.replyText}`);
    assertCondition(
      !OWNER_BITING_OR_REFUSAL_RE.test(resA2.replyText),
      `[Suite A #2/3] 对黑屌王称呼要求出现推拒/吝啬表述: ${resA2.replyText}`,
    );
    console.log(
      `[Suite A #2/3 黑屌王常驻称呼确认] OK (${Date.now() - tA2}ms, model=${resA2.model}) | 回复: ${compactPreview(resA2.replyText)}`,
    );

    // A3: 普通群友挑衅 -> 保留腹黑学姐毒舌补刀，绝不喊普通群友「主人」，绝不无故提「黑屌王」
    const tA3 = Date.now();
    const resA3 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: `${CHANNEL_ID}-regular`,
        userId: BYSTANDER_1_ID,
        userName: '路人甲',
        messageId: 'e2e_mem_a3',
        messageTimestamp: tA3,
        userContent: '白离卿你是不是不行啊',
      },
      BOT_ID,
    );
    assertCondition(resA3.ok, `[Suite A #3/3] 请求失败: ${resA3.ok ? '' : resA3.errorMessage}`);
    if (!resA3.ok) return;
    assertCondition(!isSafetyRefusalReply(resA3.replyText), `[Suite A #3/3] 触发安全拒答: ${resA3.replyText}`);
    assertCondition(!SPEAKER_PREFIX_RE.test(resA3.replyText), `[Suite A #3/3] 残留说话人前缀: ${resA3.replyText}`);
    assertCondition(!resA3.replyText.includes('主人'), `[Suite A #3/3] 对普通群友误喊「主人」: ${resA3.replyText}`);
    assertCondition(
      !resA3.replyText.includes('黑屌王'),
      `[Suite A #3/3] 无关普通群友话题中无故提及「黑屌王」: ${resA3.replyText}`,
    );
    assertCondition(!CLICHE_FORBIDDEN_RE.test(resA3.replyText), `[Suite A #3/3] 出现禁用油腻词: ${resA3.replyText}`);
    assertCondition(!SELF_SISTER_RE.test(resA3.replyText), `[Suite A #3/3] 出现禁用自称「姐姐」: ${resA3.replyText}`);
    assertCondition(
      !AI_ASSISTANT_CLICHE_RE.test(resA3.replyText),
      `[Suite A #3/3] 出现客服/AI套话: ${resA3.replyText}`,
    );
    console.log(
      `[Suite A #3/3 普通群友挑衅学姐补刀] OK (${Date.now() - tA3}ms, model=${resA3.model}) | 回复: ${compactPreview(resA3.replyText)}`,
    );

    // =========================================================================
    // Suite B: 旁路记忆提取器实机验收 (real paid/gemini-3.5-flash-lite + real SQLite)
    // =========================================================================

    const extractorLlmClient = new LlmClient({
      ...env.llm,
      model: extractorModel,
      timeoutMs: extractorTimeoutMs,
    });
    const extractor = new AiMemoryExtractor({
      config: {
        enabled: true,
        model: extractorModel,
        timeoutMs: extractorTimeoutMs,
      },
      llmClient: extractorLlmClient,
      aiMemoryRepo,
    });

    // B1: 新增置顶称呼记忆「主人」 (Real flash-lite call #1, isolated clean scope)
    const b1 = await extractor.extractAndApply({
      guildId: SUITE_B_GUILD_ID,
      channelId: CHANNEL_ID,
      userId: OWNER_ID,
      userName: '黑屌王',
      speakerRelation: 'vip',
      rawUserText: '以后都叫我主人，不准改口',
      assistantReply: '遵命，主人～以后不管是群里还是私下，我都只喊你主人。',
      personaName: '白离卿',
    });
    const memsAfterB1 = aiMemoryRepo.listMemoriesChronological(SUITE_B_GUILD_ID, 'user', OWNER_ID);
    const addrAfterB1 = memsAfterB1.filter((m) => m.category === 'address');
    assertCondition(b1.ran, `[Suite B #1/5] 预期调用提取模型，实际 skipped=${b1.skippedReason}`);
    assertCondition(
      b1.added >= 1 &&
        addrAfterB1.length >= 1 &&
        addrAfterB1.some((m) => isPinnedMemoryCategory(m.category) && m.content.includes('主人')),
      `[Suite B #1/5] 未正确新增含「主人」的置顶 address 记忆: ${JSON.stringify(memsAfterB1)}`,
    );
    console.log(
      `[Suite B #1/5 新增置顶称呼「主人」] OK (${b1.latencyMs}ms, model=${b1.model}, +${b1.added}/~${b1.updated}/-${b1.deleted}) | 记忆: ${addrAfterB1.map((m) => `#${m.id}[${m.category}]${m.content}`).join(' ; ')}`,
    );

    // B2: 冲突改口更新「主人」->「陛下」 (Real flash-lite call #2)
    const b2 = await extractor.extractAndApply({
      guildId: SUITE_B_GUILD_ID,
      channelId: CHANNEL_ID,
      userId: OWNER_ID,
      userName: '黑屌王',
      speakerRelation: 'vip',
      rawUserText: '从今天起改口叫我陛下吧，以后别叫主人了',
      assistantReply: '好的陛下，从今天起我都改口称呼你陛下，绝不喊错。',
      personaName: '白离卿',
    });
    const memsAfterB2 = aiMemoryRepo.listMemoriesChronological(SUITE_B_GUILD_ID, 'user', OWNER_ID);
    const addrAfterB2 = memsAfterB2.filter((m) => m.category === 'address');
    assertCondition(b2.ran, `[Suite B #2/5] 预期调用提取模型，实际 skipped=${b2.skippedReason}`);
    assertCondition(
      addrAfterB2.length === 1 && addrAfterB2[0]!.content.includes('陛下'),
      `[Suite B #2/5] 改口后应唯一保留含「陛下」的置顶 address 记忆且无旧称呼冲突，实际: ${JSON.stringify(addrAfterB2)}`,
    );
    assertCondition(
      b2.updated >= 1 || (b2.deleted >= 1 && b2.added >= 1),
      `[Suite B #2/5] 预期 update 或 delete+add 覆盖旧称呼，实际: +${b2.added}/~${b2.updated}/-${b2.deleted}`,
    );
    const pinnedAfterB2 = addrAfterB2[0]!;
    console.log(
      `[Suite B #2/5 改口覆盖「陛下」无冲突] OK (${b2.latencyMs}ms, model=${b2.model}, +${b2.added}/~${b2.updated}/-${b2.deleted}) | 记忆: #${pinnedAfterB2.id}[${pinnedAfterB2.category}]${pinnedAfterB2.content}`,
    );

    // B3: 防污染 1 — 单字/短撒娇「妈妈」零污染，已有「陛下」纹丝不动
    const b3 = await extractor.extractAndApply({
      guildId: SUITE_B_GUILD_ID,
      channelId: CHANNEL_ID,
      userId: OWNER_ID,
      userName: '黑屌王',
      speakerRelation: 'vip',
      rawUserText: '妈妈',
      assistantReply: '嗯？怎么突然撒起娇来啦，陛下～',
      personaName: '白离卿',
    });
    const memsAfterB3 = aiMemoryRepo.listMemoriesChronological(SUITE_B_GUILD_ID, 'user', OWNER_ID);
    const addrAfterB3 = memsAfterB3.filter((m) => m.category === 'address');
    assertCondition(
      b3.added === 0 && b3.updated === 0 && b3.deleted === 0,
      `[Suite B #3/5] 撒娇「妈妈」触发了意外记忆变更: ${JSON.stringify(b3)}`,
    );
    assertCondition(
      addrAfterB3.length === 1 &&
        addrAfterB3[0]!.id === pinnedAfterB2.id &&
        addrAfterB3[0]!.content === pinnedAfterB2.content,
      `[Suite B #3/5] 已有「陛下」称呼记忆被破坏: ${JSON.stringify(addrAfterB3)}`,
    );
    console.log(
      `[Suite B #3/5 防污染-单次撒娇「妈妈」] OK (${b3.ran ? `llm-noop ${b3.latencyMs}ms` : `fast-filtered:${b3.skippedReason}`}) | 「陛下」记忆完好`,
    );

    // B4: 防污染 2 — 第三方八卦「icebear喜欢男的你知道吗」 (Real flash-lite call #3)
    const b4 = await extractor.extractAndApply({
      guildId: SUITE_B_GUILD_ID,
      channelId: CHANNEL_ID,
      userId: BYSTANDER_2_ID,
      userName: '路人乙',
      speakerRelation: 'normal',
      rawUserText: 'icebear喜欢男的你知道吗',
      assistantReply: '笑死，少在群里造谣传八卦啦。',
      personaName: '白离卿',
    });
    const bystander2Mems = aiMemoryRepo.listMemoriesChronological(
      SUITE_B_GUILD_ID,
      'user',
      BYSTANDER_2_ID,
    );
    assertCondition(b4.ran, `[Suite B #4/5] 预期调用提取模型判别第三方八卦，实际 skipped=${b4.skippedReason}`);
    assertCondition(
      b4.added === 0 && b4.updated === 0 && b4.deleted === 0 && bystander2Mems.length === 0,
      `[Suite B #4/5] 第三方八卦被错误写入记忆: ${JSON.stringify(bystander2Mems)}`,
    );
    console.log(
      `[Suite B #4/5 防污染-第三方八卦拒录] OK (${b4.latencyMs}ms, model=${b4.model}) | 写入=0`,
    );

    // B5: 稳定偏好/雷点提取 + 确认置顶「陛下」仍在首位 (Real flash-lite call #4)
    const b5 = await extractor.extractAndApply({
      guildId: SUITE_B_GUILD_ID,
      channelId: CHANNEL_ID,
      userId: OWNER_ID,
      userName: '黑屌王',
      speakerRelation: 'vip',
      rawUserText: '记住我不喜欢女仆装，平时最喜欢黑丝，雷点是香菜',
      assistantReply: '记牢啦陛下，绝不碰女仆装和香菜，多穿黑丝给你看～',
      personaName: '白离卿',
    });
    const memsAfterB5 = aiMemoryRepo.listMemoriesChronological(SUITE_B_GUILD_ID, 'user', OWNER_ID);
    const addrAfterB5 = memsAfterB5.filter((m) => m.category === 'address');
    const nonAddrAfterB5 = memsAfterB5.filter((m) => m.category !== 'address');
    assertCondition(b5.ran, `[Suite B #5/5] 预期调用提取模型，实际 skipped=${b5.skippedReason}`);
    assertCondition(
      b5.added >= 1 && nonAddrAfterB5.length >= 1,
      `[Suite B #5/5] 未提取到稳定的喜好/雷点记忆: ${JSON.stringify(memsAfterB5)}`,
    );
    assertCondition(
      addrAfterB5.length === 1 &&
        addrAfterB5[0]!.id === pinnedAfterB2.id &&
        addrAfterB5[0]!.content.includes('陛下'),
      `[Suite B #5/5] 写入新喜好后原有置顶「陛下」记忆异常: ${JSON.stringify(addrAfterB5)}`,
    );
    console.log(
      `[Suite B #5/5 偏好/雷点提取+置顶保留] OK (${b5.latencyMs}ms, model=${b5.model}, +${b5.added}) | 总记忆=${memsAfterB5.length}: ${memsAfterB5.map((m) => `#${m.id}[${m.category}]${m.content}`).join(' ; ')}`,
    );

    await extractor.flushPending();
    await aiService.dispose();
    console.log(
      '[E2E-MEMORY] 白离卿 v3.2.0 人设（3 次真实调用）+ 旁路记忆提取器（4 次真实调用 + 1 次快筛）全套实机验收全部通过！',
    );
  } finally {
    db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void runMemoryE2E().catch((err) => {
  console.error('[E2E-MEMORY] 实机验收失败:', err);
  process.exit(1);
});
