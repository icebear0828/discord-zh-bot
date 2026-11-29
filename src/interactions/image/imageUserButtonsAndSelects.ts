import {
  MessageFlags,
  type ButtonInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import {
  cycleImageModelOverride,
  formatImageModelShortLabel,
  IMAGE_MODEL_V45_FULL,
  MAX_IMAGE_BATCH_COUNT,
  MAX_IMAGE_STEPS,
  PRESET_IMAGE_MODELS,
} from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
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
import type { MenuFeedback } from '../../ui/menuShared.js';
import {
  ADMIN_DENIED_FEEDBACK,
  checkModuleDisabled,
  parseIntInRange,
  parsePositiveInt,
  resolveActor,
  safeEditOrFollowUp,
  sendPublicBroadcast,
} from '../menuHelpers.js';
import {
  executeAndReplyImageBatch,
  parseOptionalBatchCount,
  parseRatioOrDefault,
  pickMessageInitAttachment,
  resolveEffectiveUserDefaults,
} from './imageBatchReplyRunner.js';
import {
  buildCreateImageModal,
  buildEditImageModal,
  buildImg2ImgModal,
  buildUserPrefsModal,
} from './imageModals.js';

export async function handleImageButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const parts = interaction.customId.split(':');
  const action = parts[1];
  const actor = await resolveActor(interaction, ctx, guildId);

  if (action === 'select_ratio') return;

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

  if (action === 'refresh') {
    await interaction.update(buildUserImageMenuView(ctx, guildId, actor, undefined, undefined));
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

  if (action === 'pref_count') {
    const chosenCount = parseIntInRange(parts[2] ?? '', 1, MAX_IMAGE_BATCH_COUNT);
    if (chosenCount === null) {
      await interaction.reply({
        embeds: [
          createErrorEmbed('❌ 张数无效', `连续张数需在 1 ~ ${MAX_IMAGE_BATCH_COUNT} 之间。`),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { batchCount: chosenCount });
    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, undefined, {
        type: 'success',
        text: `已将个人默认连续出图张数设为 **${chosenCount} 张**（串行 + 1~3s 防风控停顿）。`,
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

  if (action === 'pref_model') {
    const rawTarget = parts.slice(2).join(':').trim();
    const nextModel =
      !rawTarget || rawTarget === 'default'
        ? null
        : (PRESET_IMAGE_MODELS as readonly string[]).includes(rawTarget)
          ? rawTarget
          : undefined;
    if (nextModel === undefined) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 模型无效', '不支持的生图模型选项。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { model: nextModel });
    await interaction.update(
      buildUserImageMenuView(ctx, guildId, actor, undefined, {
        type: 'success',
        text: nextModel
          ? `已将个人生图模型设为 \`${nextModel}\`。`
          : '已恢复跟随服务器默认生图模型。',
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
    const legacyMode = parts[2];
    const legacyRatio = parts[3];
    const ephemeral =
      legacyMode === 'priv' ? true : legacyMode === 'pub' ? false : eff.ephemeral;
    const ratio = parseRatioOrDefault(legacyRatio, eff.ratio);
    await interaction.showModal(
      buildCreateImageModal({
        ratio,
        steps: eff.steps,
        scale: eff.scale,
        batchCount: eff.batchCount,
        negativePrompt: eff.negativePrompt,
        ephemeral,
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
        embeds: [
          createErrorEmbed(
            '❌ 未找到可用底图',
            '当前卡片消息未附带可读取的底图（可使用 `/改图` 上传原图并设定 strength=0.35 精修）。',
          ),
        ],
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

    const precheck = imageSvc.precheckRequest({
      guildId,
      channelId: interaction.channelId,
      userId: interaction.user.id,
      isAdmin: Boolean(actor.isAdmin),
    });
    if (!precheck.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('⚠️ 暂无法精修', precheck.errorMessage)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const isPrivate = record.ephemeral;
    await interaction.deferReply(isPrivate ? { flags: MessageFlags.Ephemeral } : {});

    const dl = await downloadInitImageAttachment(att);
    if (!dl.ok) {
      await interaction.editReply({
        embeds: [createErrorEmbed('❌ 底图读取失败', dl.errorMessage)],
        components: [],
      });
      return;
    }

    const enhancePrompt = record.rawPrompt.toLowerCase().includes('upscaled, blurry')
      ? record.rawPrompt
      : `${record.rawPrompt.trim()}, -2::upscaled, blurry::`;

    await executeAndReplyImageBatch({
      interaction,
      imageService: imageSvc,
      input: {
        guildId,
        channelId: interaction.channelId,
        userId: interaction.user.id,
        ...(record.model && record.model !== 'unknown' ? { model: record.model } : {}),
        prompt: enhancePrompt,
        count: 1,
        negativePrompt: record.negativePrompt || undefined,
        ...(record.charCaptions.length > 0 ? { charCaptions: record.charCaptions } : {}),
        ...(record.useCoords ? { useCoords: true } : {}),
        aspectRatio: record.aspectRatio ?? dl.inferredAspectRatio ?? undefined,
        steps: MAX_IMAGE_STEPS,
        scale: record.scale,
        seed: null,
        initImageDataUrl: dl.dataUrl,
        strength: ENHANCE_IMG2IMG_STRENGTH,
        noise: DEFAULT_IMG2IMG_NOISE,
        spoiler: record.spoiler,
        ephemeral: isPrivate,
        isAdmin: Boolean(actor.isAdmin),
      },
      authorName: interaction.user.displayName,
      authorAvatarUrl: interaction.user.displayAvatarURL(),
      failTitle: '⚠️ 细节精修失败',
    });
    return;
  }

  if (action === 'reroll') {
    const imageSvc = ctx.services.image;
    if (!imageSvc || !imageSvc.isConfigured()) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 生图未配置', '生图服务尚未配置完成，请联系管理员。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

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
        count: requestedCount,
        negativePrompt: record.negativePrompt || undefined,
        ...(record.charCaptions.length > 0 ? { charCaptions: record.charCaptions } : {}),
        ...(record.useCoords ? { useCoords: true } : {}),
        aspectRatio: record.aspectRatio,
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
}

export async function handleImageStringSelect(
  interaction: StringSelectMenuInteraction,
  ctx: AppContext,
): Promise<void> {
  if (!interaction.guildId) return;
  const guildId = interaction.guildId;
  const actor = await resolveActor(interaction, ctx, guildId);

  if (interaction.customId === 'img:select_ratio') {
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).imageGen;
    const selected = parseRatioOrDefault(interaction.values[0], cfg.defaultAspectRatio);
    ctx.services.image?.updateUserPrefs(guildId, actor.id, { aspectRatio: selected });
    await interaction.update(buildUserImageMenuView(ctx, guildId, actor, selected, undefined));
    return;
  }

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

    const imageSvc = ctx.services.image;
    if (!imageSvc || !imageSvc.isConfigured()) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 生图未配置', '生图服务尚未配置完成，请联系管理员。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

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

    await executeAndReplyImageBatch({
      interaction,
      imageService: imageSvc,
      input: {
        guildId,
        channelId: interaction.channelId,
        userId: interaction.user.id,
        ...(record.model && record.model !== 'unknown' ? { model: record.model } : {}),
        prompt: record.rawPrompt,
        count: requestedCount,
        negativePrompt: record.negativePrompt,
        ...(record.charCaptions.length > 0 ? { charCaptions: record.charCaptions } : {}),
        ...(record.useCoords ? { useCoords: true } : {}),
        aspectRatio: chosenRatio,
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
}
