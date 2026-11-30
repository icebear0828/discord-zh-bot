import dotenv from 'dotenv';

export const DEFAULT_LLM_FALLBACK_MODEL = '';
export const DEFAULT_LLM_MAX_RETRIES = 8;
export const DEFAULT_LLM_RATE_LIMIT_MAX_RETRIES = 2;

export const DEFAULT_IMAGE_MODEL = 'nai/nai-diffusion-5-full';
export const DEFAULT_IMAGE_TIMEOUT_MS = 90_000;
export const DEFAULT_IMAGE_MAX_RETRIES = 2;

export interface LlmEnvConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  fallbackModel?: string;
  maxRetries?: number;
  rateLimitMaxRetries?: number;
}

export interface ImageEnvConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxRetries: number;
  galleryUrl?: string;
}

export interface AppEnv {
  discordToken: string;
  discordClientId: string;
  discordGuildId?: string;
  dbPath: string;
  timezone: string;
  llm?: LlmEnvConfig;
  image?: ImageEnvConfig;
}

function parseIntInBounds(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function parseLlmFallbackModel(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return DEFAULT_LLM_FALLBACK_MODEL;
  }
  if (/^(none|off|false|-)$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  const discordToken = source.DISCORD_TOKEN?.trim();
  if (!discordToken) {
    throw new Error('缺少必需的环境变量: DISCORD_TOKEN');
  }

  const discordClientId = source.DISCORD_CLIENT_ID?.trim();
  if (!discordClientId) {
    throw new Error('缺少必需的环境变量: DISCORD_CLIENT_ID');
  }

  const discordGuildId = source.DISCORD_GUILD_ID?.trim();
  const dbPath = source.DB_PATH?.trim() || './data/bot.db';
  const timezone = source.TIMEZONE?.trim() || 'Asia/Shanghai';

  const llmBaseUrlRaw = source.LLM_BASE_URL?.trim();
  const llmApiKey = source.LLM_API_KEY?.trim() ?? '';
  const llmModel = source.LLM_MODEL?.trim() ?? '';
  const llm: LlmEnvConfig | undefined = llmBaseUrlRaw
    ? {
        baseUrl: llmBaseUrlRaw.replace(/\/+$/, ''),
        apiKey: llmApiKey,
        model: llmModel,
        timeoutMs: parseIntInBounds(source.LLM_TIMEOUT_MS, 60_000, 5_000, 300_000),
        fallbackModel: parseLlmFallbackModel(source.LLM_FALLBACK_MODEL),
        maxRetries: parseIntInBounds(source.LLM_MAX_RETRIES, DEFAULT_LLM_MAX_RETRIES, 0, 15),
        rateLimitMaxRetries: parseIntInBounds(
          source.LLM_RATE_LIMIT_MAX_RETRIES,
          DEFAULT_LLM_RATE_LIMIT_MAX_RETRIES,
          0,
          8,
        ),
      }
    : undefined;

  const imageBaseUrlRaw = source.IMAGE_BASE_URL?.trim();
  const imageApiKey = source.IMAGE_API_KEY?.trim() ?? '';
  const imageModel = source.IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL;
  const rawGalleryUrl = source.IMAGE_GALLERY_URL?.trim();
  const galleryUrl =
    rawGalleryUrl && /^https?:\/\/\S+$/i.test(rawGalleryUrl)
      ? rawGalleryUrl.replace(/\/+$/, '')
      : undefined;
  const image: ImageEnvConfig | undefined = imageBaseUrlRaw
    ? {
        baseUrl: imageBaseUrlRaw.replace(/\/+$/, ''),
        apiKey: imageApiKey,
        model: imageModel,
        timeoutMs: parseIntInBounds(
          source.IMAGE_TIMEOUT_MS,
          DEFAULT_IMAGE_TIMEOUT_MS,
          10_000,
          300_000,
        ),
        maxRetries: parseIntInBounds(
          source.IMAGE_MAX_RETRIES,
          DEFAULT_IMAGE_MAX_RETRIES,
          0,
          8,
        ),
        ...(galleryUrl ? { galleryUrl } : {}),
      }
    : undefined;

  return {
    discordToken,
    discordClientId,
    ...(discordGuildId ? { discordGuildId } : {}),
    dbPath,
    timezone,
    ...(llm ? { llm } : {}),
    ...(image ? { image } : {}),
  };
}

export function loadEnv(): AppEnv {
  const envFile = process.env.ENV_FILE?.trim();
  if (envFile) {
    dotenv.config({ path: envFile, override: true });
  } else {
    dotenv.config();
  }
  return parseEnv(process.env);
}
