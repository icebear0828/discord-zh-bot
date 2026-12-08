import {
  IMAGE_MODEL_V5_FULL,
  MAX_IMAGE_BATCH_COUNT,
  MAX_IMAGE_STEPS,
  type GuildConfig,
  type ImageAspectRatio,
  type ImageGenConfig,
} from '../../config/defaults.js';
import type { GuildConfigRepo } from '../../db/repositories/guildConfigRepo.js';
import type { ImageRepo } from '../../db/repositories/imageRepo.js';
import { ImageApiError, ImageClient, type NaiCharCaption } from '../imageClient.js';
import type { ImagePromptProcessor } from '../imagePromptProcessor.js';
import { applyNaiStylePresetToPrompt } from './naiStyleCatalog.js';
import type { ImageCooldownAndQueue } from './imageCooldownAndQueue.js';
import {
  DEFAULT_IMG2IMG_NOISE,
  DEFAULT_IMG2IMG_STRENGTH,
  FATAL_ERROR_CODES,
  isValidImageAspectRatio,
  MAX_CHAR_PROMPT_LENGTH,
  MAX_NEGATIVE_PROMPT_LENGTH,
  MAX_PROMPT_LENGTH,
  MAX_SEED_VALUE,
  type GenerateImageBatchInput,
  type GenerateImageBatchResult,
  type GenerateImageResult,
  type GenerateOcSelfieInput,
  type ImageBatchItem,
  type ImageServiceErrorCode,
} from './imageTypes.js';

interface ImageBatchEngineDeps {
  guildConfigRepo: GuildConfigRepo;
  imageRepo: ImageRepo;
  imageClient: ImageClient;
  getPromptProcessor: () => ImagePromptProcessor;
  scheduler: ImageCooldownAndQueue;
  sleepFn: (ms: number) => Promise<void>;
  randomDelayMsFn: () => number;
}

type DrawPrecheckDeps = Pick<
  ImageBatchEngineDeps,
  'imageClient' | 'guildConfigRepo' | 'scheduler'
>;

type DrawPrecheckResult =
  | {
      ok: true;
      cfg: GuildConfig;
      imageCfg: ImageGenConfig;
      nowMs: number;
      cooldownKey: string;
      prevTimestamp: number | undefined;
      maxConcurrency: number;
    }
  | {
      ok: false;
      errorCode: ImageServiceErrorCode;
      errorMessage: string;
      retryAfterSec?: number;
    };

interface ImageActorRef {
  guildId: string;
  channelId: string;
  userId: string;
  authorName?: string;
  authorAvatarUrl?: string;
}

interface SingleImageExecutionSpec {
  actor: ImageActorRef;
  effectiveModel: string;
  rawPrompt: string;
  finalPrompt: string;
  finalNegativePrompt: string;
  charCaptions: NaiCharCaption[];
  useCoords: boolean;
  sendUseCoordsFalse?: boolean;
  aspectRatio: ImageAspectRatio;
  steps: number;
  scale: number;
  cfgRescale: number;
  sampler?: string;
  qualityToggle?: boolean;
  ucPreset?: number;
  seed: number | null;
  includeSeedField?: boolean;
  initImageDataUrl?: string;
  strength?: number | null;
  noise?: number | null;
  spoiler: boolean;
  ephemeral: boolean;
  gallerySource: 'discord-draw' | 'discord-img2img' | 'discord-selfie';
  fallbackErrorMessage: string;
}

const NOT_CONFIGURED_ERR = {
  ok: false as const,
  errorCode: 'not_configured' as const,
  errorMessage: '生图服务尚未配置完成，请联系管理员检查环境变量。',
};

function clampFixed(value: number | null | undefined, min: number, max: number, fallback: number, decimals: number): number {
  const raw = value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
  return Number(Math.max(min, Math.min(max, raw)).toFixed(decimals));
}

function toImageApiError(err: unknown, fallbackUserMessage: string): ImageApiError {
  return err instanceof ImageApiError
    ? err
    : new ImageApiError({
        code: 'unknown',
        attempts: 1,
        message: err instanceof Error ? err.message : String(err),
        userMessage: fallbackUserMessage,
      });
}

function toFailureResult(apiErr: ImageApiError) {
  return {
    ok: false as const,
    errorCode: apiErr.code as ImageServiceErrorCode,
    errorMessage: apiErr.userMessage,
    errorDetail: apiErr.message,
  };
}

function runQueuedJob<T>(
  scheduler: ImageCooldownAndQueue,
  maxConcurrency: number,
  task: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    scheduler.enqueue(maxConcurrency, async () => {
      try {
        resolve(await task());
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function executeSingleImageGeneration(
  deps: Pick<ImageBatchEngineDeps, 'imageClient' | 'imageRepo'>,
  spec: SingleImageExecutionSpec,
): Promise<{ ok: true; item: ImageBatchItem } | { ok: false; apiErr: ImageApiError }> {
  const startedAt = Date.now();
  const { actor } = spec;
  const baseRecord = {
    guildId: actor.guildId,
    channelId: actor.channelId,
    userId: actor.userId,
    rawPrompt: spec.rawPrompt,
    finalPrompt: spec.finalPrompt,
    negativePrompt: spec.finalNegativePrompt,
    charCaptions: spec.charCaptions,
    useCoords: spec.useCoords,
    aspectRatio: spec.aspectRatio,
    steps: spec.steps,
    scale: spec.scale,
    seed: spec.seed,
    ...(spec.strength !== undefined ? { strength: spec.strength } : {}),
    ...(spec.noise !== undefined ? { noise: spec.noise } : {}),
    spoiler: spec.spoiler,
    ephemeral: spec.ephemeral,
  };

  try {
    const genRes = await deps.imageClient.generate({
      model: spec.effectiveModel || undefined,
      prompt: spec.finalPrompt,
      negativePrompt: spec.finalNegativePrompt || undefined,
      aspectRatio: spec.aspectRatio,
      steps: spec.steps,
      scale: spec.scale,
      cfgRescale: spec.cfgRescale,
      ...(spec.sampler ? { sampler: spec.sampler } : {}),
      ...(spec.qualityToggle !== undefined ? { qualityToggle: spec.qualityToggle } : {}),
      ...(spec.ucPreset !== undefined ? { ucPreset: spec.ucPreset } : {}),
      ...(spec.includeSeedField ? { seed: spec.seed ?? undefined } : {}),
      charCaptions: spec.charCaptions.length > 0 ? spec.charCaptions : undefined,
      useCoords: spec.sendUseCoordsFalse ? false : spec.useCoords ? true : undefined,
      ...(spec.initImageDataUrl
        ? {
            initImageDataUrl: spec.initImageDataUrl,
            strength: spec.strength ?? DEFAULT_IMG2IMG_STRENGTH,
            noise: spec.noise ?? DEFAULT_IMG2IMG_NOISE,
          }
        : {}),
      galleryMeta: {
        source: spec.gallerySource,
        authorId: actor.userId,
        ...(actor.authorName ? { authorName: actor.authorName } : {}),
        ...(actor.authorAvatarUrl ? { authorAvatar: actor.authorAvatarUrl } : {}),
        rawPrompt: spec.rawPrompt,
        skip: spec.ephemeral,
      },
    });

    const record = deps.imageRepo.create({
      ...baseRecord,
      model: genRes.model,
      status: 'ok',
      errorCode: null,
      latencyMs: Math.max(0, Date.now() - startedAt),
    });
    return { ok: true, item: { buffer: genRes.buffer, record, attempts: genRes.attempts } };
  } catch (err) {
    const apiErr = toImageApiError(err, spec.fallbackErrorMessage);
    try {
      deps.imageRepo.create({
        ...baseRecord,
        model: spec.effectiveModel || 'unknown',
        status: 'error',
        errorCode: apiErr.code,
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
    } catch {
      // Best-effort logging
    }
    return { ok: false, apiErr };
  }
}

export function precheckDrawRequest(
  deps: DrawPrecheckDeps,
  params: {
    guildId: string;
    channelId: string;
    userId: string;
    isAdmin?: boolean;
    prompt?: string;
    nowMs?: number;
  },
): DrawPrecheckResult {
  if (!deps.imageClient.isConfigured()) {
    return NOT_CONFIGURED_ERR;
  }
  if (params.prompt !== undefined && !params.prompt.trim().slice(0, MAX_PROMPT_LENGTH)) {
    return {
      ok: false,
      errorCode: 'invalid_prompt',
      errorMessage: '提示词不能为空，请描述你想要生成的画面内容。',
    };
  }

  const cfg = deps.guildConfigRepo.getOrCreate(params.guildId);
  const imageCfg = cfg.imageGen;
  const channelCheck = deps.scheduler.checkChannelAllowed(cfg, params.channelId);
  if (!channelCheck.ok) return channelCheck;

  const nowMs = params.nowMs ?? Date.now();
  const cooldownKey = `${params.guildId}:${params.userId}`;
  const cooldownCheck = deps.scheduler.checkDrawCooldown(
    cooldownKey,
    imageCfg.cooldownSec,
    Boolean(params.isAdmin),
    nowMs,
  );
  if (!cooldownCheck.ok) {
    return {
      ok: false,
      errorCode: cooldownCheck.errorCode,
      errorMessage: cooldownCheck.errorMessage,
      ...(cooldownCheck.retryAfterSec !== undefined
        ? { retryAfterSec: cooldownCheck.retryAfterSec }
        : {}),
    };
  }

  const maxConcurrency = Math.max(1, Math.min(5, imageCfg.maxConcurrency));
  const queueCheck = deps.scheduler.checkQueueCapacity(maxConcurrency, imageCfg.maxPendingQueue);
  if (!queueCheck.ok) return queueCheck;

  return {
    ok: true,
    cfg,
    imageCfg,
    nowMs,
    cooldownKey,
    prevTimestamp: cooldownCheck.prevTimestamp,
    maxConcurrency,
  };
}

export async function runGenerateBatch(
  deps: ImageBatchEngineDeps,
  input: GenerateImageBatchInput,
): Promise<GenerateImageBatchResult> {
  const precheck = precheckDrawRequest(deps, {
    guildId: input.guildId,
    channelId: input.channelId,
    userId: input.userId,
    isAdmin: input.isAdmin,
    prompt: input.prompt,
  });
  if (!precheck.ok) return precheck;

  const rawPrompt = input.prompt.trim().slice(0, MAX_PROMPT_LENGTH);
  const { imageCfg, nowMs, cooldownKey, prevTimestamp, maxConcurrency } = precheck;
  deps.scheduler.recordDrawRun(cooldownKey, nowMs, Math.max(60_000, Math.max(0, imageCfg.cooldownSec * 1000)));

  const userPrefs = deps.imageRepo.getUserPrefs(input.guildId, input.userId);
  const requestedCount = Math.max(
    1,
    Math.min(MAX_IMAGE_BATCH_COUNT, Math.round(input.count ?? userPrefs.batchCount ?? 1)),
  );
  const aspectRatio =
    input.aspectRatio && isValidImageAspectRatio(input.aspectRatio)
      ? input.aspectRatio
      : (userPrefs.aspectRatio ?? imageCfg.defaultAspectRatio);
  const steps = Math.max(
    1,
    Math.min(MAX_IMAGE_STEPS, Math.round(input.steps ?? userPrefs.steps ?? imageCfg.defaultSteps)),
  );
  let effectiveScale = clampFixed(input.scale ?? userPrefs.scale, 1.0, 10.0, imageCfg.defaultScale, 1);
  const effectiveStylePreset = input.stylePreset !== undefined ? input.stylePreset : userPrefs.stylePreset;
  let effectiveCfgRescale = clampFixed(input.cfgRescale, 0, 1.0, imageCfg.defaultCfgRescale, 2);
  const userNeg = (input.negativePrompt !== undefined ? input.negativePrompt : userPrefs.negativePrompt)
    .trim()
    .slice(0, MAX_NEGATIVE_PROMPT_LENGTH);
  const baseSeed =
    input.seed !== undefined && input.seed !== null && Number.isInteger(input.seed) && input.seed >= 0
      ? Math.min(MAX_SEED_VALUE, input.seed)
      : null;
  const spoiler = Boolean(
    imageCfg.forceSpoiler || (input.spoiler !== undefined ? input.spoiler : userPrefs.spoiler),
  );
  const ephemeral = Boolean(input.ephemeral !== undefined ? input.ephemeral : userPrefs.ephemeral);
  const effectiveModel =
    input.model?.trim() ||
    userPrefs.model?.trim() ||
    imageCfg.modelOverride?.trim() ||
    deps.imageClient.getDefaultModel();
  const initImageDataUrl = input.initImageDataUrl?.trim() || undefined;
  const img2imgStrength = initImageDataUrl
    ? clampFixed(input.strength, 0.01, 0.99, DEFAULT_IMG2IMG_STRENGTH, 2)
    : null;
  const img2imgNoise = initImageDataUrl
    ? clampFixed(input.noise, 0, 0.99, DEFAULT_IMG2IMG_NOISE, 2)
    : null;

  return runQueuedJob(deps.scheduler, maxConcurrency, async (): Promise<GenerateImageBatchResult> => {
    let effectiveRawPrompt = rawPrompt;
    let finalPrompt = rawPrompt;
    let finalNegativePrompt = userNeg;
    let finalCharCaptions: NaiCharCaption[] = input.charCaptions ? [...input.charCaptions] : [];
    let finalUseCoords = Boolean(input.useCoords);
    let effectiveSampler: string | undefined;
    let effectiveQualityToggle: boolean | undefined;
    let effectiveUcPreset: number | undefined;
    const rawCharPrompt = input.rawCharacterPrompt?.trim().slice(0, MAX_CHAR_PROMPT_LENGTH);

    try {
      const processed = await deps.getPromptProcessor().process({
        rawPrompt,
        userNegativePrompt: userNeg,
        defaultPositivePrompt: imageCfg.defaultPositivePrompt,
        defaultNegativePrompt: imageCfg.defaultNegativePrompt,
        ...(input.charCaptions && input.charCaptions.length > 0 ? { charCaptions: input.charCaptions } : {}),
        ...(rawCharPrompt ? { rawCharacterPrompt: rawCharPrompt } : {}),
        ...(input.useCoords !== undefined ? { useCoords: input.useCoords } : {}),
      });
      if (processed.effectiveRawPrompt?.trim()) effectiveRawPrompt = processed.effectiveRawPrompt.trim();
      finalPrompt = processed.finalPrompt || effectiveRawPrompt;
      finalNegativePrompt = processed.finalNegativePrompt;
      if (processed.charCaptions !== undefined) finalCharCaptions = processed.charCaptions;
      if (processed.useCoords !== undefined) finalUseCoords = processed.useCoords;

      if (effectiveStylePreset && effectiveStylePreset !== 'none') {
        const styled = applyNaiStylePresetToPrompt({
          styleId: effectiveStylePreset,
          finalPrompt,
          finalNegativePrompt,
          charCount: finalCharCaptions.length,
        });
        finalPrompt = styled.prompt;
        finalNegativePrompt = styled.negativePrompt;
        if (input.cfgRescale === undefined && effectiveCfgRescale === 0 && styled.cfgRescale !== undefined) {
          effectiveCfgRescale = styled.cfgRescale;
        }
        if (input.scale === undefined && userPrefs.scale == null && styled.scale !== undefined) {
          effectiveScale = clampFixed(styled.scale, 1.0, 10.0, effectiveScale, 1);
        }
        if (styled.sampler) effectiveSampler = styled.sampler;
        if (styled.qualityToggle !== undefined) effectiveQualityToggle = styled.qualityToggle;
        if (styled.ucPreset !== undefined) effectiveUcPreset = styled.ucPreset;
      }
    } catch (err) {
      deps.scheduler.rollbackDrawCooldown(cooldownKey, nowMs, prevTimestamp);
      return toFailureResult(toImageApiError(err, '生图提示词处理异常，请稍后重试。'));
    }

    const items: ImageBatchItem[] = [];
    let failedCount = 0;
    let lastApiErr: ImageApiError | null = null;

    for (let i = 0; i < requestedCount; i++) {
      if (i > 0) {
        await deps.sleepFn(Math.max(0, Math.round(deps.randomDelayMsFn())));
      }
      const itemRes = await executeSingleImageGeneration(deps, {
        actor: input,
        effectiveModel,
        rawPrompt: effectiveRawPrompt,
        finalPrompt,
        finalNegativePrompt,
        charCaptions: finalCharCaptions,
        useCoords: finalUseCoords,
        aspectRatio,
        steps,
        scale: effectiveScale,
        cfgRescale: effectiveCfgRescale,
        sampler: effectiveSampler,
        qualityToggle: effectiveQualityToggle,
        ucPreset: effectiveUcPreset,
        seed: baseSeed !== null ? (baseSeed + i) % MAX_SEED_VALUE : null,
        includeSeedField: true,
        initImageDataUrl,
        strength: img2imgStrength,
        noise: img2imgNoise,
        spoiler,
        ephemeral,
        gallerySource: initImageDataUrl ? 'discord-img2img' : 'discord-draw',
        fallbackErrorMessage: '生图服务发生异常，请稍后重试。',
      });

      if (itemRes.ok) {
        items.push(itemRes.item);
        if (input.onProgress && i + 1 < requestedCount) {
          try {
            await input.onProgress(i + 1, requestedCount);
          } catch {
            // Do not abort batch generation if transient progress edit fails
          }
        }
        continue;
      }

      lastApiErr = itemRes.apiErr;
      failedCount += 1;
      if (FATAL_ERROR_CODES.has(itemRes.apiErr.code)) {
        failedCount = requestedCount - items.length;
        break;
      }
    }

    if (items.length > 0) {
      return {
        ok: true,
        items,
        requestedCount,
        failedCount,
        ...(lastApiErr ? { lastErrorMessage: lastApiErr.userMessage } : {}),
      };
    }

    deps.scheduler.rollbackDrawCooldown(cooldownKey, nowMs, prevTimestamp);
    return toFailureResult(
      lastApiErr ??
        new ImageApiError({
          code: 'unknown',
          attempts: 1,
          message: 'Unknown batch image generation failure',
          userMessage: '生图服务异常，请稍后重试。',
        }),
    );
  });
}

export async function runGenerateOcSelfie(
  deps: ImageBatchEngineDeps,
  input: GenerateOcSelfieInput,
): Promise<GenerateImageResult> {
  if (!deps.imageClient.isConfigured()) return NOT_CONFIGURED_ERR;

  const finalPrompt = input.prompt.trim().slice(0, MAX_PROMPT_LENGTH);
  if (!finalPrompt) {
    return { ok: false, errorCode: 'invalid_prompt', errorMessage: '自设提示词为空，无法生成图片。' };
  }

  const cfg = deps.guildConfigRepo.getOrCreate(input.guildId);
  const imageCfg = cfg.imageGen;
  if (!cfg.modules.ai || !cfg.ai.selfie.enabled) {
    return { ok: false, errorCode: 'module_disabled', errorMessage: '当前已关闭聊天自设生图。' };
  }

  const nowMs = Date.now();
  const isAutoSelfieChannel = Boolean(cfg.ai.selfie.autoChannelIds?.includes(input.channelId));
  const cooldownKey = `${input.guildId}:${input.userId}`;
  const cooldownCheck = deps.scheduler.checkSelfieCooldown(
    cooldownKey,
    cfg.ai.selfie.cooldownSec,
    Boolean(input.isAdmin || isAutoSelfieChannel),
    nowMs,
  );
  if (!cooldownCheck.ok) return cooldownCheck;

  const maxConcurrency = Math.max(1, Math.min(5, imageCfg.maxConcurrency));
  const queueCheck = deps.scheduler.checkQueueCapacity(maxConcurrency, imageCfg.maxPendingQueue);
  if (!queueCheck.ok) return queueCheck;

  if (!isAutoSelfieChannel) {
    deps.scheduler.recordSelfieRun(
      cooldownKey,
      nowMs,
      Math.max(60_000, Math.max(0, cfg.ai.selfie.cooldownSec * 1000)),
    );
  }

  const effectiveModel = isAutoSelfieChannel
    ? input.model?.trim() || IMAGE_MODEL_V5_FULL
    : input.model?.trim() ||
      cfg.ai.selfie.modelOverride?.trim() ||
      imageCfg.modelOverride?.trim() ||
      deps.imageClient.getDefaultModel();

  return runQueuedJob(deps.scheduler, maxConcurrency, async (): Promise<GenerateImageResult> => {
    const res = await executeSingleImageGeneration(deps, {
      actor: input,
      effectiveModel,
      rawPrompt: finalPrompt,
      finalPrompt,
      finalNegativePrompt: input.negativePrompt.trim().slice(0, MAX_NEGATIVE_PROMPT_LENGTH),
      charCaptions: [...input.charCaptions],
      useCoords: false,
      sendUseCoordsFalse: true,
      aspectRatio: isValidImageAspectRatio(input.aspectRatio) ? input.aspectRatio : '1:1',
      steps: Math.max(1, Math.min(MAX_IMAGE_STEPS, Math.round(input.steps ?? 28))),
      scale: clampFixed(input.scale, 1.0, 10.0, 5.0, 1),
      cfgRescale: clampFixed(input.cfgRescale, 0, 1.0, 0, 2),
      qualityToggle: input.qualityToggle,
      ucPreset: input.ucPreset,
      seed: null,
      spoiler: Boolean(imageCfg.forceSpoiler || input.spoiler),
      ephemeral: false,
      gallerySource: 'discord-selfie',
      fallbackErrorMessage: '自设生图服务暂时异常，请稍后重试。',
    });

    if (res.ok) {
      return { ok: true, ...res.item };
    }
    if (!isAutoSelfieChannel) {
      deps.scheduler.rollbackSelfieCooldown(cooldownKey, nowMs, cooldownCheck.prevTimestamp);
    }
    return toFailureResult(res.apiErr);
  });
}
