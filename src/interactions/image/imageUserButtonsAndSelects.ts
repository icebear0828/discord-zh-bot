import {
  MessageFlags,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import {
  cycleImageModelOverride,
  formatImageModelShortLabel,
  IMAGE_MODEL_V45_FULL,
  MAX_IMAGE_STEPS,
  type ImageAspectRatio,
} from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
import type { ImageGenerationRecord } from '../../db/repositories/imageRepo.js';
import {
  downloadInitImageAttachment,
  validateInitAttachmentMeta,
} from '../../services/image/imageInitLoader.js';
import {
  isValidNaiStylePresetId,
  resolveNaiStylePreset,
} from '../../services/image/naiStyleCatalog.js';
import {
  DEFAULT_IMG2IMG_NOISE,
  ENHANCE_IMG2IMG_STRENGTH,
  isValidImageAspectRatio,
} from '../../services/imageService.js';
import { createErrorEmbed } from '../../ui/embeds.js';
import { buildImageLobbyMessage, buildUserImageMenuView } from '../../ui/imageMenuBuilder.js';
import type { MenuActor, MenuFeedback } from '../../ui/menuShared.js';
import {
  ADMIN_DENIED_FEEDBACK,
  checkModuleDisabled,
  parsePositiveInt,
  resolveActor,
  safeEditOrFollowUp,
  sendPublicBroadcast,
} from '../menuHelpers.js';
import {
  executeAndReplyImageBatch,
  parseOptionalBatchCount,
  pickMessageInitAttachment,
  resolveEffectiveUserDefaults,
} from './imageBatchReplyRunner.js';
import {
  buildCreateImageModal,
  buildEditImageModal,
  buildImg2ImgModal,
  buildUserPrefsModal,
} from './imageModals.js';

export async function runSavedPayloadReroll(params: {
  interaction: ButtonInteraction | StringSelectMenuInteraction;
  ctx: AppContext;
  guildId: string;
  actor: MenuActor;
  record: ImageGenerationRecord;
  count: number;
  aspectRatio?: ImageAspectRatio;
}): Promise<void> {
  const { interaction, ctx, guildId, actor, record, count, aspectRatio } = params;
  const imageSvc = ctx.services.image;
  if (!imageSvc || !imageSvc.isConfigured()) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 生图未配置', '生图服务尚未配置完成，请联系管理员。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Synchronous precheck MUST execute before deferReply so cooldown/ban/queue errors stay Ephemeral.
  const precheck = imageSvc.precheckRequest({
    guildId,
    channelId: interaction.channelId,
    userId: interaction.user.id,
    isAdmin: Boolean(actor.isAdmin),
  });
  if (!precheck.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('⚠️ 暂无法重绘', precheck.errorMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const isPrivate = record.ephemeral;
  await interaction.deferReply(isPrivate ? { flags: MessageFlags.Ephemeral } : {});

  // Clear fixed seed on reroll so fresh variations are produced
  await executeAndReplyImageBatch({
    interaction,
    imageService: imageSvc,
    input: {
      guildId,
      channelId: interaction.channelId,
      userId: interaction.user.id,
      ...(record.model && record.model !== 'unknown' ? { model: record.model } : {}),
      prompt: record.rawPrompt,
      count,
      negativePrompt: record.negativePrompt || undefined,
      ...(record.charCaptions.length > 0 ? { charCaptions: record.charCaptions } : {}),
      ...(record.useCoords ? { useCoords: true } : {}),
      aspectRatio: aspectRatio ?? record.aspectRatio,
      steps: Math.min(MAX_IMAGE_STEPS, record.steps),
      scale: record.scale,
      seed: null,
      spoiler: record.spoiler,
      ephemeral: isPrivate,
      isAdmin: Boolean(actor.isAdmin),
    },
    authorName: interaction.user.displayName,
    authorAvatarUrl: interaction.user.displayAvatarURL(),
    failTitle: '⚠️ 重绘失败',
  });
}

export async function runDerivedImageGeneration(params: {
  interaction: ButtonInteraction | ModalSubmitInteraction;
  ctx: AppContext;
  guildId: string;
  channelId: string;
  actor: MenuActor;
  sourceRecord: ImageGenerationRecord | null;
  prompt: string;
  count: number;
  negativePrompt?: string;
  rawCharacterPrompt?: string;
  useRecordCharCaptions?: boolean;
  steps: number;
  scale: number;
  seed?: number | null;
  strength: number;
  noise: number;
  missingInitMessage: string;
  precheckFailTitle: string;
  failTitle: string;
}): Promise<void> {
  const {
    interaction,
    ctx,
    guildId,
    channelId,
    actor,
    sourceRecord,
    prompt,
    count,
    negativePrompt,
    rawCharacterPrompt,
    useRecordCharCaptions,
    steps,
    scale,
    seed,
    strength,
    noise,
    missingInitMessage,
    precheckFailTitle,
    failTitle,
  } = params;

  const imageSvc = ctx.services.image;
  if (!imageSvc || !imageSvc.isConfigured()) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 生图未配置', '生图服务尚未配置完成，请联系管理员。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const att = pickMessageInitAttachment(interaction.message);
  if (!att) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 未找到可用底图', missingInitMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const metaCheck = validateInitAttachmentMeta(att);
  if (!metaCheck.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 底图格式无效', metaCheck.errorMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Synchronous precheck MUST execute before deferReply so cooldown/ban/queue errors stay Ephemeral.
  const precheck = imageSvc.precheckRequest({
    guildId,
    channelId,
    userId: interaction.user.id,
    isAdmin: Boolean(actor.isAdmin),
  });
  if (!precheck.ok) {
    await interaction.reply({
      embeds: [createErrorEmbed(precheckFailTitle, precheck.errorMessage)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const isPrivate = Boolean(sourceRecord?.ephemeral);
  await interaction.deferReply(isPrivate ? { flags: MessageFlags.Ephemeral } : {});

  const dl = await downloadInitImageAttachment(att);
  if (!dl.ok) {
    await interaction.editReply({
      embeds: [createErrorEmbed('❌ 底图读取失败', dl.errorMessage)],
      components: [],
    });
    return;
  }

  const useCoords = useRecordCharCaptions
    ? Boolean(sourceRecord?.useCoords)
    : Boolean(rawCharacterPrompt && sourceRecord?.useCoords);

  await executeAndReplyImageBatch({
    interaction,
    imageService: imageSvc,
    input: {
      guildId,
      channelId,
      userId: interaction.user.id,
      ...(sourceRecord?.model && sourceRecord.model !== 'unknown'
        ? { model: sourceRecord.model }
        : {}),
      prompt,
      count,
      ...(rawCharacterPrompt ? { rawCharacterPrompt } : {}),
      ...(useRecordCharCaptions && sourceRecord && sourceRecord.charCaptions.length > 0
        ? { charCaptions: sourceRecord.charCaptions }
        : {}),
      ...(useCoords ? { useCoords: true } : {}),
      negativePrompt,
      aspectRatio: sourceRecord?.aspectRatio ?? dl.inferredAspectRatio ?? undefined,
      steps,
      scale,
      ...(seed !== undefined ? { seed } : {}),
      initImageDataUrl: dl.dataUrl,
      strength,
      noise,
      spoiler: Boolean(sourceRecord?.spoiler),
      ephemeral: isPrivate,
      isAdmin: Boolean(actor.isAdmin),
    },
    authorName: interaction.user.displayName,
    authorAvatarUrl: interaction.user.displayAvatarURL(),
    failTitle,
  });
}

export async function handleImageButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const parts = interaction.customId.split(':');
  const action = parts[1];
  const actor = await resolveActor(interaction, ctx, guildId);

  if (action === 'open_workbench') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'imageGen', 'AI 绘图');
    if (disabledMsg) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.reply({
      ...buildUserImageMenuView(ctx, guildId, actor, undefined, undefined),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'pref_ratio') {
    const rawRatio = parts.slice(2).join(':');
    if (!isValidImageAspectRatio(rawRatio)) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 比例无效', '不支持的画幅比例。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { aspectRatio: rawRatio });
    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, rawRatio, {
        type: 'success',
        text: `已将个人默认比例切换为 **${rawRatio}**。`,
      }),
    );
    return;
  }

  if (action === 'pref_model_cycle') {
    const imgCfg = ctx.repos.guildConfig.getOrCreate(guildId).imageGen;
    const serverDefault =
      imgCfg.modelOverride?.trim() || ctx.services.image?.getDefaultModel() || '';
    const curModel = ctx.services.image?.getUserPrefs(guildId, actor.id).model ?? null;
    const nextModel = cycleImageModelOverride(curModel, serverDefault);
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { model: nextModel });

    const text =
      nextModel === null
        ? `已恢复 **跟随服务器默认模型**（当前：\`${serverDefault || '未配置'}\`）。`
        : nextModel === IMAGE_MODEL_V45_FULL
          ? `已切换你的个人生图模型为 **♾️ NAI V4.5 Full**（\`${nextModel}\` · Opus 28步标准尺寸真无限不扣点数/不耗体力池）。`
          : `已切换你的个人生图模型为 **🚀 ${formatImageModelShortLabel(nextModel)}**（\`${nextModel}\`）。`;

    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, undefined, {
        type: 'success',
        text,
      }),
    );
    return;
  }

  if (action === 'pref_toggle') {
    const field = parts[2];
    const prefs = ctx.services.image?.getUserPrefs(guildId, actor.id);
    if (field === 'ephemeral') {
      const next = !(prefs?.ephemeral ?? false);
      ctx.services.image?.updateUserPrefs(guildId, actor.id, { ephemeral: next });
      await interaction.update(
        buildUserImageMenuView(ctx, guildId, actor, undefined, {
          type: 'success',
          text: next
            ? '已切换为 **🙈 私密出图**（仅自己可见）。'
            : '已切换为 **📢 频道公开出图**。',
        }),
      );
      return;
    }
    if (field === 'spoiler') {
      const next = !(prefs?.spoiler ?? false);
      ctx.services.image?.updateUserPrefs(guildId, actor.id, { spoiler: next });
      await interaction.update(
        buildUserImageMenuView(ctx, guildId, actor, undefined, {
          type: 'success',
          text: next ? '已开启 **🔞 剧透模糊遮罩**。' : '已关闭 **👁️ 剧透模糊遮罩**。',
        }),
      );
      return;
    }
  }

  if (action === 'open_prefs_modal') {
    const eff = resolveEffectiveUserDefaults(ctx, guildId, actor.id);
    await interaction.showModal(
      buildUserPrefsModal({
        steps: eff.steps,
        scale: eff.scale,
        batchCount: eff.batchCount,
        negativePrompt: eff.negativePrompt,
      }),
    );
    return;
  }

  if (action === 'pref_reset') {
    ctx.services.image?.resetUserPrefs(guildId, actor.id);
    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, undefined, {
        type: 'success',
        text: '♻️ 已重置你的个人绘图偏好，恢复服务器默认参数。',
      }),
    );
    return;
  }

  if (action === 'send_lobby') {
    if (!actor.isAdmin) {
      await interaction.reply({
        embeds: [createErrorEmbed('🔒 权限不足', ADMIN_DENIED_FEEDBACK.text)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferUpdate();
    const sent = await sendPublicBroadcast(
      interaction,
      buildImageLobbyMessage(interaction.guild?.name, ctx.services.image?.getGalleryUrl()),
    );
    const feedback: MenuFeedback = sent.sent
      ? { type: 'success', text: '📌 已在当前频道发送永久「打开我的绘图菜单」入口卡片！' }
      : { type: 'error', text: '无法在当前频道发送入口卡片，请检查机器人发言与嵌入链接权限。' };
    await safeEditOrFollowUp(
      interaction,
      buildUserImageMenuView(ctx, guildId, actor, undefined, feedback),
    );
    return;
  }

  if (action === 'open_create') {
    const eff = resolveEffectiveUserDefaults(ctx, guildId, actor.id);
    await interaction.showModal(
      buildCreateImageModal({
        ratio: eff.ratio,
        steps: eff.steps,
        scale: eff.scale,
        batchCount: eff.batchCount,
        negativePrompt: eff.negativePrompt,
        ephemeral: eff.ephemeral,
      }),
    );
    return;
  }

  const recordId = parsePositiveInt(parts[2] ?? '');
  if (!recordId) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 记录无效', '找不到该绘图记录 ID。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const record =
    ctx.services.image?.getRecordById(recordId) ?? ctx.repos.image?.getById(recordId) ?? null;
  if (!record || record.guildId !== guildId) {
    await interaction.reply({
      embeds: [createErrorEmbed('❌ 记录不存在', '未找到对应的生图参数记录，请使用 `/画图` 重新生成。')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'del') {
    const canDelete = record.userId === interaction.user.id || Boolean(actor.isAdmin);
    if (!canDelete) {
      await interaction.reply({
        embeds: [createErrorEmbed('🔒 无权撤回', '只有发起生图本人或管理员可以撤回该结果卡片。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferUpdate();
    await interaction.message.delete().catch(() => undefined);
    return;
  }

  const disabledMsg = checkModuleDisabled(ctx, guildId, 'imageGen', 'AI 绘图');
  if (disabledMsg) {
    await interaction.reply({
      embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const requestedCount = parseOptionalBatchCount(parts[3]);

  if (action === 'edit') {
    await interaction.showModal(buildEditImageModal(record, requestedCount));
    return;
  }

  if (action === 'i2i') {
    const att = pickMessageInitAttachment(interaction.message);
    const metaCheck = att ? validateInitAttachmentMeta(att) : null;
    if (!att || !metaCheck?.ok) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '❌ 未找到可用底图',
            metaCheck && !metaCheck.ok
              ? metaCheck.errorMessage
              : '当前卡片消息未附带可读取的底图（可使用 `/改图` 直接上传图片重绘）。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.showModal(buildImg2ImgModal(record, requestedCount));
    return;
  }

  if (action === 'enhance') {
    const enhancePrompt = record.rawPrompt.toLowerCase().includes('upscaled, blurry')
      ? record.rawPrompt
      : `${record.rawPrompt.trim()}, -2::upscaled, blurry::`;
    await runDerivedImageGeneration({
      interaction,
      ctx,
      guildId,
      channelId: interaction.channelId,
      actor,
      sourceRecord: record,
      prompt: enhancePrompt,
      count: 1,
      negativePrompt: record.negativePrompt || undefined,
      useRecordCharCaptions: true,
      steps: MAX_IMAGE_STEPS,
      scale: record.scale,
      seed: null,
      strength: ENHANCE_IMG2IMG_STRENGTH,
      noise: DEFAULT_IMG2IMG_NOISE,
      missingInitMessage:
        '当前卡片消息未附带可读取的底图（可使用 `/改图` 上传原图并设定 strength=0.35 精修）。',
      precheckFailTitle: '⚠️ 暂无法精修',
      failTitle: '⚠️ 细节精修失败',
    });
    return;
  }

  if (action === 'reroll') {
    await runSavedPayloadReroll({
      interaction,
      ctx,
      guildId,
      actor,
      record,
      count: requestedCount,
    });
  }
}

export async function handleImageStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const actor = await resolveActor(interaction, ctx, guildId);

  if (interaction.customId === 'img:pref_style') {
    const rawStyle = interaction.values[0]?.trim() ?? '';
    if (!isValidNaiStylePresetId(rawStyle)) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 画风无效', '不支持的画风预设选项。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const presetInfo = resolveNaiStylePreset(rawStyle);
    const savedStyle = rawStyle === 'none' ? null : rawStyle;
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { stylePreset: savedStyle });
    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, undefined, {
        type: 'success',
        text: savedStyle
          ? `🖌️ 已切换你的个人主力画风为 **${presetInfo?.selectLabel ?? rawStyle}**（出图时自动挂载精调画师串与防过曝 Rescale）。`
          : '📄 已恢复 **原串直通（不自动附加画师串）**。',
      }),
    );
    return;
  }

  if (interaction.customId === 'img:history_pick') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'imageGen', 'AI 绘图');
    if (disabledMsg) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const recId = parsePositiveInt(interaction.values[0] ?? '');
    const rec = recId
      ? (ctx.services.image?.getRecordById(recId) ?? ctx.repos.image?.getById(recId) ?? null)
      : null;
    if (!rec || rec.guildId !== guildId) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 记录不存在', '未找到对应的历史出图记录。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const userBatch = ctx.services.image?.getUserPrefs(guildId, actor.id).batchCount ?? 1;
    await interaction.showModal(buildEditImageModal(rec, userBatch, true));
    return;
  }

  const parts = interaction.customId.split(':');
  if (parts[1] === 'ratio_reroll') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'imageGen', 'AI 绘图');
    if (disabledMsg) {
      await interaction.reply({
        embeds: [createErrorEmbed('🚫 模块未开启', disabledMsg)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const recId = parsePositiveInt(parts[2] ?? '');
    const requestedCount = parseOptionalBatchCount(parts[3]);
    const record = recId
      ? (ctx.services.image?.getRecordById(recId) ?? ctx.repos.image?.getById(recId) ?? null)
      : null;
    if (!record || record.guildId !== guildId) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 记录不存在', '未找到对应的生图参数记录，请使用 `/画图` 重新生成。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const chosenRatio = interaction.values[0]?.trim() ?? '';
    if (!isValidImageAspectRatio(chosenRatio)) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 比例无效', '请选择有效的画幅比例。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await runSavedPayloadReroll({
      interaction,
      ctx,
      guildId,
      actor,
      record,
      count: requestedCount,
      aspectRatio: chosenRatio,
    });
  }
}
