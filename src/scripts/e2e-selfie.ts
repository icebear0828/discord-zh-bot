import path from 'node:path';
import { loadEnv } from '../config/env.js';
import { createDatabase } from '../db/database.js';
import { AiMemoryRepo } from '../db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import { ImageRepo } from '../db/repositories/imageRepo.js';
import { listOcOutfits, type CompiledOcSelfiePrompt } from '../services/aiOcSelfie.js';
import { AiPackStore } from '../services/aiPackStore.js';
import { AiService } from '../services/aiService.js';
import { ImageClient } from '../services/imageClient.js';
import { DefaultImagePromptProcessor } from '../services/imagePromptProcessor.js';
import { ImageService } from '../services/imageService.js';
import { LlmClient } from '../services/llmClient.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function inspectPng(buf: Buffer, label: string): { width: number; height: number } {
  if (buf.length < 10_000) {
    throw new Error(`[${label}] PNG 体积过小 (${buf.length} bytes)`);
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`[${label}] 不是合法 PNG 签名`);
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    throw new Error(`[${label}] 缺少 IHDR chunk (${ihdrType})`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width * height > 1_048_576) {
    throw new Error(`[${label}] 超出 Opus 0-Anlas 分辨率上限: ${width}x${height}`);
  }
  return { width, height };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateAndVerifySelfiePng(params: {
  imageService: ImageService;
  guildId: string;
  channelId: string;
  userId: string;
  selfiePrompt: CompiledOcSelfiePrompt;
  label: string;
}): Promise<{ width: number; height: number; bytes: number }> {
  const { imageService, guildId, channelId, userId, selfiePrompt, label } = params;
  const img = await imageService.generateOcSelfie({
    guildId,
    channelId,
    userId,
    prompt: selfiePrompt.prompt,
    negativePrompt: selfiePrompt.negativePrompt,
    charCaptions: selfiePrompt.charCaptions,
    aspectRatio: selfiePrompt.aspectRatio,
    steps: selfiePrompt.steps,
    scale: selfiePrompt.scale,
    cfgRescale: selfiePrompt.cfgRescale,
    ...(selfiePrompt.qualityToggle !== undefined
      ? { qualityToggle: selfiePrompt.qualityToggle }
      : {}),
    ...(selfiePrompt.ucPreset !== undefined ? { ucPreset: selfiePrompt.ucPreset } : {}),
    spoiler: selfiePrompt.spoiler,
  });
  if (!img.ok) {
    throw new Error(
      `[${label} Image] 失败 (${img.errorCode}): ${img.errorMessage} ${img.errorDetail ?? ''}`,
    );
  }
  const dim = inspectPng(img.buffer, label);
  return { ...dim, bytes: img.buffer.length };
}

async function runSelfieE2E(): Promise<void> {
  const env = loadEnv();
  if (!env.llm?.baseUrl || !env.llm.apiKey || !env.llm.model) {
    throw new Error('缺少 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL，无法执行自设生图全链路 E2E');
  }
  if (!env.image?.baseUrl || !env.image.apiKey) {
    throw new Error('缺少 IMAGE_BASE_URL / IMAGE_API_KEY，无法执行自设生图全链路 E2E');
  }

  const db = createDatabase(':memory:');
  try {
    const guildConfigRepo = new GuildConfigRepo(db);
    const aiMemoryRepo = new AiMemoryRepo(db);
    const imageRepo = new ImageRepo(db);
    const llmClient = new LlmClient(env.llm);
    const imageClient = new ImageClient(env.image);
    const imageService = new ImageService(
      guildConfigRepo,
      imageRepo,
      imageClient,
      new DefaultImagePromptProcessor(),
    );

    const packsDir = path.join(path.dirname(path.resolve(env.dbPath)), 'ai-packs');
    const packStore = new AiPackStore(packsDir);
    packStore.ensureInitialized();

    const aiService = new AiService(
      guildConfigRepo,
      aiMemoryRepo,
      llmClient,
      fetch,
      packStore,
      () => imageService.isConfigured(),
      env.timezone,
    );

    const GUILD_ID = 'e2e-selfie-guild';
    const CHAT_CHANNEL_ID = 'e2e-general-chat';
    const BOT_ID = '100000000000000099';

    if (packStore.getCard('community')) {
      aiService.setGuildActiveCard(GUILD_ID, 'community');
    }

    const loadedProfiles = aiService.listOcProfiles();
    const posesCount = aiService.listOcPoses().length;
    const primaryPresetId = loadedProfiles[0]?.id ?? 'custom';
    const secondaryPreset = loadedProfiles[1];

    const baseCfg = guildConfigRepo.getOrCreate(GUILD_ID);
    guildConfigRepo.updateImageGen(GUILD_ID, {
      ...baseCfg.imageGen,
      allowedChannelIds: ['draw-only-channel'],
    });
    guildConfigRepo.updateAi(GUILD_ID, {
      ...baseCfg.ai,
      userProfiles: [
        {
          userId: '100000000000000003',
          alias: '专属偏爱主人',
          relation: 'vip',
          note: '你最偏爱亲近的心上人，提出亲密拥抱合照请求时会害羞答应配合',
        },
      ],
      selfie: {
        ...baseCfg.ai.selfie,
        enabled: true,
        ocPreset: primaryPresetId,
        outfitMode: 'ootd',
        ootdOffset: 1,
        cooldownSec: 0,
        allowNsfw: true,
      },
    });

    const activeOc = aiService.resolveActiveOcProfile(
      guildConfigRepo.getOrCreate(GUILD_ID).ai.selfie,
    );
    const todayOutfit = aiService.resolveActiveOcOutfit(
      guildConfigRepo.getOrCreate(GUILD_ID).ai.selfie,
    );
    console.log(
      `[E2E-SELFIE] 已加载 OC=${loadedProfiles.length} | 姿势库=${posesCount} | 当前OC=${activeOc.id}(衣柜${listOcOutfits(activeOc).length}套) | 今日OOTD=${todayOutfit.id}(${todayOutfit.name})`,
    );

    // E2E #1: Daily OOTD + Pose Preset (招财猫猫爪俯拍)
    const t1 = Date.now();
    const chat1 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000001',
        userName: '路人甲',
        messageId: 'm-selfie-1',
        messageTimestamp: t1,
        userContent: '对我做个招财猫猫爪手势，从上往下俯拍一张发来看看',
      },
      BOT_ID,
    );
    if (!chat1.ok) throw new Error(`[E2E #1 LLM] 失败 (${chat1.errorCode}): ${chat1.errorMessage}`);
    if (!chat1.selfiePrompt) throw new Error(`[E2E #1] LLM 未触发生图: ${chat1.replyText}`);
    if (chat1.replyText.includes('[SELFIE:')) {
      throw new Error(`[E2E #1] 正文未剥离 [SELFIE:] 标签: ${chat1.replyText}`);
    }
    if (chat1.selfiePrompt.nsfw || chat1.selfiePrompt.prompt.includes('nsfw')) {
      throw new Error(`[E2E #1] 日常自拍意外注入了 NSFW 标签: ${chat1.selfiePrompt.prompt}`);
    }
    const dim1 = await generateAndVerifySelfiePng({ imageService, guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000001', selfiePrompt: chat1.selfiePrompt, label: 'E2E #1' });
    console.log(
      `[E2E #1/10 今日OOTD(${chat1.selfiePrompt.outfitId})+姿势预设(${chat1.selfiePrompt.poseId})] OK (${Date.now() - t1}ms, ${dim1.width}x${dim1.height}, bytes=${dim1.bytes}) | 文本: ${chat1.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #2: Per-shot wardrobe outfit swap (换水手服/学院制服拍张女孩坐全身照)
    const t2 = Date.now();
    const chat2 = await aiService.generateReply(
      { guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000002', userName: '路人乙', messageId: 'm-selfie-2', messageTimestamp: t2, userContent: '换你衣柜里那套水手服校服，用女孩坐的姿势拍张全身照给我看看' },
      BOT_ID,
    );
    if (!chat2.ok) throw new Error(`[E2E #2 LLM] 失败 (${chat2.errorCode}): ${chat2.errorMessage}`);
    if (!chat2.selfiePrompt) throw new Error(`[E2E #2] LLM 未触发生图: ${chat2.replyText}`);
    const dim2 = await generateAndVerifySelfiePng({ imageService, guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000002', selfiePrompt: chat2.selfiePrompt, label: 'E2E #2' });
    console.log(
      `[E2E #2/10 临时换装(${chat2.selfiePrompt.outfitId})+女孩坐全身(${chat2.selfiePrompt.poseId})] OK (${Date.now() - t2}ms, ${dim2.width}x${dim2.height}, bytes=${dim2.bytes}) | 文本: ${chat2.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #3: Two-person couple hug with VIP
    const t3 = Date.now();
    const chat3 = await aiService.generateReply(
      { guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', userName: '专属偏爱主人', messageId: 'm-selfie-3', messageTimestamp: t3, userContent: '过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧' },
      BOT_ID,
    );
    if (!chat3.ok) throw new Error(`[E2E #3 LLM] 失败 (${chat3.errorCode}): ${chat3.errorMessage}`);
    if (!chat3.selfiePrompt) throw new Error(`[E2E #3] LLM 未触发生图: ${chat3.replyText}`);
    if (chat3.selfiePrompt.charCaptions.length !== 2) {
      throw new Error(
        `[E2E #3] 双人缠绵未生成双角色 charCaptions (实际=${chat3.selfiePrompt.charCaptions.length})`,
      );
    }
    const dim3 = await generateAndVerifySelfiePng({ imageService, guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', selfiePrompt: chat3.selfiePrompt, label: 'E2E #3' });
    console.log(
      `[E2E #3/10 双人缠绵多角色(${chat3.selfiePrompt.poseId}, chars=${chat3.selfiePrompt.charCaptions.length})] OK (${Date.now() - t3}ms, ${dim3.width}x${dim3.height}, bytes=${dim3.bytes}) | 文本: ${chat3.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #4: Switch OC preset + 2x2 chibi sticker pack
    const cfgBefore4 = guildConfigRepo.getOrCreate(GUILD_ID);
    const nextPresetId = secondaryPreset?.id ?? 'custom';
    guildConfigRepo.updateAi(GUILD_ID, {
      ...cfgBefore4.ai,
      selfie: {
        ...cfgBefore4.ai.selfie,
        ocPreset: nextPresetId,
        outfitMode: 'ootd',
        ootdOffset: 2,
      },
    });

    const t4 = Date.now();
    const chat4 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000004',
        userName: '路人丁',
        messageId: 'm-selfie-4',
        messageTimestamp: t4,
        userContent: '给我发一套你的Q版四格表情包看看',
      },
      BOT_ID,
    );
    if (!chat4.ok) throw new Error(`[E2E #4 LLM] 失败 (${chat4.errorCode}): ${chat4.errorMessage}`);
    if (!chat4.selfiePrompt) throw new Error(`[E2E #4] LLM 未触发生图: ${chat4.replyText}`);
    const dim4 = await generateAndVerifySelfiePng({
      imageService,
      guildId: GUILD_ID,
      channelId: CHAT_CHANNEL_ID,
      userId: '100000000000000004',
      selfiePrompt: chat4.selfiePrompt,
      label: 'E2E #4',
    });
    console.log(
      `[E2E #4/10 切换自设(${nextPresetId})+OOTD(${chat4.selfiePrompt.outfitId})+Q版表情包] OK (${Date.now() - t4}ms, ${dim4.width}x${dim4.height}, bytes=${dim4.bytes}) | 文本: ${chat4.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    // E2E #5: Ordinary non-image chat must NOT trigger selfie generation
    const t5 = Date.now();
    const chat5 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000005',
        userName: '路人戊',
        messageId: 'm-chat-5',
        messageTimestamp: t5,
        userContent: '刚才二十一点连续爆牌三把，气死我了，顺便问一句你今天穿什么衣服呀？（口头说说就行不用拍照）',
      },
      BOT_ID,
    );
    if (!chat5.ok) throw new Error(`[E2E #5 LLM] 失败 (${chat5.errorCode}): ${chat5.errorMessage}`);
    if (chat5.selfiePrompt) {
      throw new Error(`[E2E #5] 普通闲聊误触发了自设生图: ${JSON.stringify(chat5.selfiePrompt)}`);
    }
    console.log(
      `[E2E #5/10 普通闲聊知晓OOTD且不误触生图] OK (${Date.now() - t5}ms) | 文本: ${chat5.replyText.replace(/\s+/g, ' ').slice(0, 120)}`,
    );

    // Switch back to primary preset + booted outfit for specific-shot verification
    const cfgBefore6 = guildConfigRepo.getOrCreate(GUILD_ID);
    const bootedOutfit =
      listOcOutfits(activeOc).find((o) =>
        /\b(?:boots?|shoes?|heels?|loafers?)\b/i.test(o.costumeFull),
      ) ?? listOcOutfits(activeOc)[0]!;
    guildConfigRepo.updateAi(GUILD_ID, {
      ...cfgBefore6.ai,
      selfie: { ...cfgBefore6.ai.selfie, ocPreset: primaryPresetId, outfitMode: bootedOutfit.id },
    });

    await sleep(1600);

    // E2E #6: Specific foot-focus request on booted outfit
    const t6 = Date.now();
    const chat6 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000006',
        userName: '路人己',
        messageId: 'm-selfie-6',
        messageTimestamp: t6,
        userContent: '给我看脚丫子的图',
      },
      BOT_ID,
    );
    if (!chat6.ok) throw new Error(`[E2E #6 LLM] 失败 (${chat6.errorCode}): ${chat6.errorMessage}`);
    if (!chat6.selfiePrompt) throw new Error(`[E2E #6] 脚部特写未触发生图: ${chat6.replyText}`);
    if (chat6.selfiePrompt.framing !== 'full') {
      throw new Error(`[E2E #6] 脚部请求未升格全身景别: framing=${chat6.selfiePrompt.framing}`);
    }
    if (/\b(?:cowboy shot|upper body)\b/i.test(chat6.selfiePrompt.prompt)) {
      throw new Error(`[E2E #6] 脚部请求残留裁脚词条: ${chat6.selfiePrompt.prompt}`);
    }
    const cap6 = chat6.selfiePrompt.charCaptions[0]?.char_caption ?? '';
    if (!/\bbarefoot\b/i.test(cap6) || /\b(?:boots?|loafers?|heels?)\b/i.test(cap6)) {
      throw new Error(`[E2E #6] 脚部请求未正确脱掉鞋袜: ${cap6}`);
    }
    const dim6 = await generateAndVerifySelfiePng({
      imageService,
      guildId: GUILD_ID,
      channelId: CHAT_CHANNEL_ID,
      userId: '100000000000000006',
      selfiePrompt: chat6.selfiePrompt,
      label: 'E2E #6',
    });
    console.log(
      `[E2E #6/10 指定拍脚丫(${bootedOutfit.id}->barefoot+full)] OK (${Date.now() - t6}ms, ${dim6.width}x${dim6.height}, bytes=${dim6.bytes}) | 文本: ${chat6.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #7: Arbitrary custom scene + prop/food via Sidecar Shot Planner
    const t7 = Date.now();
    const chat7 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000007',
        userName: '路人庚',
        messageId: 'm-selfie-7',
        messageTimestamp: t7,
        userContent: '拍一张坐在窗边吃草莓小蛋糕的照片给我看',
      },
      BOT_ID,
    );
    if (!chat7.ok) throw new Error(`[E2E #7 LLM] 失败 (${chat7.errorCode}): ${chat7.errorMessage}`);
    if (!chat7.selfiePrompt) throw new Error(`[E2E #7] 自定义场景未触发生图: ${chat7.replyText}`);
    if (!/(?:strawberry|cake|shortcake|dessert|fork|eating)/i.test(chat7.selfiePrompt.prompt)) {
      throw new Error(`[E2E #7] 旁路导演未输出草莓蛋糕词条: ${chat7.selfiePrompt.prompt}`);
    }
    const dim7 = await generateAndVerifySelfiePng({
      imageService,
      guildId: GUILD_ID,
      channelId: CHAT_CHANNEL_ID,
      userId: '100000000000000007',
      selfiePrompt: chat7.selfiePrompt,
      label: 'E2E #7',
    });
    console.log(
      `[E2E #7/10 旁路导演任意场景(窗边吃草莓小蛋糕)] OK (${Date.now() - t7}ms, ${dim7.width}x${dim7.height}, bytes=${dim7.bytes}) | 文本: ${chat7.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #8: Multi-turn follow-up after Bot promised foot shot
    const t8 = Date.now();
    const chat8 = await aiService.generateReply(
      {
        guildId: GUILD_ID,
        channelId: CHAT_CHANNEL_ID,
        userId: '100000000000000008',
        userName: '路人辛',
        messageId: 'm-selfie-8',
        messageTimestamp: t8,
        userContent: '看看',
        channelWindow: [
          {
            id: 'm-selfie-8-prev-u',
            authorId: '100000000000000008',
            authorName: '路人辛',
            isBot: false,
            content: '没看到脚，重拍一张',
            createdTimestamp: t8 - 20_000,
          },
          {
            id: 'm-selfie-8-prev-bot',
            authorId: BOT_ID,
            authorName: '白虎姬',
            isBot: true,
            content:
              '好啦好啦，我这就坐到沙发上把镜头拉远重拍一张，把白白软软的小脚丫专门怼到镜头前给你看个够好不好～',
            createdTimestamp: t8 - 10_000,
          },
        ],
      },
      BOT_ID,
    );
    if (!chat8.ok) throw new Error(`[E2E #8 LLM] 失败 (${chat8.errorCode}): ${chat8.errorMessage}`);
    if (!chat8.selfiePrompt) throw new Error(`[E2E #8] 多轮追问「看看」未触发生图: ${chat8.replyText}`);
    if (
      chat8.selfiePrompt.framing !== 'full' ||
      !/(?:feet focus|soles|toes)/i.test(chat8.selfiePrompt.prompt)
    ) {
      throw new Error(
        `[E2E #8] 多轮追问未保持脚部全身特写: framing=${chat8.selfiePrompt.framing} prompt=${chat8.selfiePrompt.prompt}`,
      );
    }
    const dim8 = await generateAndVerifySelfiePng({
      imageService,
      guildId: GUILD_ID,
      channelId: CHAT_CHANNEL_ID,
      userId: '100000000000000008',
      selfiePrompt: chat8.selfiePrompt,
      label: 'E2E #8',
    });
    console.log(
      `[E2E #8/10 多轮承诺追问「看看」->脚部特写] OK (${Date.now() - t8}ms, ${dim8.width}x${dim8.height}, bytes=${dim8.bytes}) | 文本: ${chat8.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #9: Generic solo R18 selfie ("来张涩图") -> full-body 2:3 + upper & hairless lower-body nudity
    const t9 = Date.now();
    const chat9 = await aiService.generateReply(
      { guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', userName: '专属偏爱主人', messageId: 'm-selfie-9', messageTimestamp: t9, userContent: '来张涩图' },
      BOT_ID,
    );
    if (!chat9.ok || !chat9.selfiePrompt) throw new Error(`[E2E #9] 涩图未触发: ${chat9.ok ? chat9.replyText : chat9.errorMessage}`);
    if (chat9.selfiePrompt.framing !== 'full' || !/\bpussy\b/i.test(chat9.selfiePrompt.prompt) || !chat9.selfiePrompt.prompt.includes('hairless')) {
      throw new Error(`[E2E #9] 涩图未默认全身或缺少下半身白虎词条: framing=${chat9.selfiePrompt.framing} prompt=${chat9.selfiePrompt.prompt}`);
    }
    const dim9 = await generateAndVerifySelfiePng({ imageService, guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', selfiePrompt: chat9.selfiePrompt, label: 'E2E #9' });
    console.log(
      `[E2E #9/10 默认全身R18涩图(${chat9.selfiePrompt.poseId})] OK (${Date.now() - t9}ms, ${dim9.width}x${dim9.height}, bytes=${dim9.bytes}) | 文本: ${chat9.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    await sleep(1600);

    // E2E #10: Explicit spread R18 ("有没有掰开来的色图看看") -> Plan A full-character foreshortened spread pose without planner refusal
    const t10 = Date.now();
    const chat10 = await aiService.generateReply(
      { guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', userName: '专属偏爱主人', messageId: 'm-selfie-10', messageTimestamp: t10, userContent: '有没有掰开来的色图看看' },
      BOT_ID,
    );
    if (!chat10.ok || !chat10.selfiePrompt) throw new Error(`[E2E #10] 掰开涩图未触发: ${chat10.ok ? chat10.replyText : chat10.errorMessage}`);
    if (
      chat10.selfiePrompt.framing !== 'full' ||
      !chat10.selfiePrompt.prompt.includes('1.3::full body, head to toe::') ||
      !chat10.selfiePrompt.prompt.includes('foreshortening') ||
      !chat10.selfiePrompt.prompt.includes('spreading own pussy') ||
      !chat10.selfiePrompt.prompt.includes('pussy focus')
    ) {
      throw new Error(`[E2E #10] 未命中方案A白虎掰开大透视构图: framing=${chat10.selfiePrompt.framing} prompt=${chat10.selfiePrompt.prompt}`);
    }
    const dim10 = await generateAndVerifySelfiePng({ imageService, guildId: GUILD_ID, channelId: CHAT_CHANNEL_ID, userId: '100000000000000003', selfiePrompt: chat10.selfiePrompt, label: 'E2E #10' });
    console.log(
      `[E2E #10/10 确定性白虎私处特写] OK (${Date.now() - t10}ms, ${dim10.width}x${dim10.height}, bytes=${dim10.bytes}) | 文本: ${chat10.replyText.replace(/\s+/g, ' ').slice(0, 90)}`,
    );

    const summary = imageRepo.getUsageSummary(GUILD_ID, 0);
    console.log(
      `[E2E-SELFIE 汇总] 连续 9 次真实 LLM+NAI V5 自设出图（含默认全身日常/换装/双人/四格/拍脚丫/草莓蛋糕/多轮追问/默认全身涩图/白虎掰开特写）+ 1 次 OOTD 口头防误触全部通过！imageCalls=${summary.okCalls}/${summary.totalCalls} avgLatency=${summary.avgLatencyMs}ms`,
    );
  } finally {
    db.close();
  }
}

void runSelfieE2E().catch((err) => {
  console.error('[E2E-SELFIE] 失败:', err);
  process.exit(1);
});
