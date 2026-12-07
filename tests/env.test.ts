import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv, parseEnv } from '../src/config/env.js';

describe('loadEnv multi-instance ENV_FILE support', () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads configuration from ENV_FILE and overrides inherited process env values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-bot-env-test-'));
    tempDirs.push(tmpDir);
    const envFilePath = path.join(tmpDir, '.env.compare');
    fs.writeFileSync(
      envFilePath,
      [
        'DISCORD_TOKEN=compare-token-value',
        'DISCORD_CLIENT_ID=123456789012345678',
        'DISCORD_GUILD_ID=987654321098765432',
        'DB_PATH=./data/bot-compare.db',
        'LLM_BASE_URL=https://example.invalid/v1/',
        'LLM_API_KEY=test-api-key',
        'LLM_MODEL=test-compare-model',
        'LLM_FALLBACK_MODEL=none',
      ].join('\n'),
      'utf8',
    );

    process.env.ENV_FILE = envFilePath;
    process.env.DISCORD_TOKEN = 'primary-token-should-be-overridden';
    process.env.LLM_MODEL = 'primary-model-should-be-overridden';

    const env = loadEnv();
    expect(env.discordToken).toBe('compare-token-value');
    expect(env.discordClientId).toBe('123456789012345678');
    expect(env.discordGuildId).toBe('987654321098765432');
    expect(env.dbPath).toBe('./data/bot-compare.db');
    expect(env.llm?.baseUrl).toBe('https://example.invalid/v1');
    expect(env.llm?.apiKey).toBe('test-api-key');
    expect(env.llm?.model).toBe('test-compare-model');
    expect(env.llm?.fallbackModel).toBe('');
    expect(env.aiChatArchive).toEqual({
      enabled: true,
      dir: './data/ai-chat-archive',
    });
  });

  it('parses AI_CHAT_ARCHIVE_ENABLED and AI_CHAT_ARCHIVE_DIR with safe defaults', () => {
    const base = {
      DISCORD_TOKEN: 'tok',
      DISCORD_CLIENT_ID: '123456789012345678',
    };

    expect(parseEnv(base).aiChatArchive).toEqual({
      enabled: true,
      dir: './data/ai-chat-archive',
    });

    for (const falsy of ['false', 'FALSE', '0', 'off', 'no', '  off  ']) {
      expect(
        parseEnv({
          ...base,
          AI_CHAT_ARCHIVE_ENABLED: falsy,
          AI_CHAT_ARCHIVE_DIR: '  /tmp/custom-archive  ',
        }).aiChatArchive,
      ).toEqual({
        enabled: false,
        dir: '/tmp/custom-archive',
      });
    }

    for (const truthy of ['true', 'TRUE', '1', 'on', 'yes']) {
      expect(
        parseEnv({
          ...base,
          AI_CHAT_ARCHIVE_ENABLED: truthy,
        }).aiChatArchive.enabled,
      ).toBe(true);
    }
  });

  it('parses valid environment variables and rejects missing required fields', () => {
    expect(() => parseEnv({})).toThrow(/DISCORD_TOKEN/);
    expect(() => parseEnv({ DISCORD_TOKEN: 'tok' })).toThrow(/DISCORD_CLIENT_ID/);

    const env = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      DISCORD_GUILD_ID: 'guild-789',
      DB_PATH: './custom.db',
      TIMEZONE: 'Asia/Shanghai',
    });
    expect(env).toEqual({
      discordToken: 'tok-123',
      discordClientId: 'app-456',
      discordGuildId: 'guild-789',
      dbPath: './custom.db',
      timezone: 'Asia/Shanghai',
      aiChatArchive: {
        enabled: true,
        dir: './data/ai-chat-archive',
      },
    });

    const withLlm = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      LLM_BASE_URL: 'https://example.com/v1///',
      LLM_API_KEY: 'sk-test',
      LLM_MODEL: 'gemini-test',
      LLM_TIMEOUT_MS: '45000',
    });
    expect(withLlm.llm).toEqual({
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-test',
      model: 'gemini-test',
      timeoutMs: 45_000,
      fallbackModel: '',
      maxRetries: 8,
      rateLimitMaxRetries: 2,
    });

    const withCustomLlm = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      LLM_BASE_URL: 'https://example.com/v1',
      LLM_API_KEY: 'sk-test',
      LLM_MODEL: 'gemini-test',
      LLM_FALLBACK_MODEL: 'none',
      LLM_MAX_RETRIES: '10',
      LLM_RATE_LIMIT_MAX_RETRIES: '3',
    });
    expect(withCustomLlm.llm).toEqual({
      baseUrl: 'https://example.com/v1',
      apiKey: 'sk-test',
      model: 'gemini-test',
      timeoutMs: 60_000,
      fallbackModel: '',
      maxRetries: 10,
      rateLimitMaxRetries: 3,
    });

    expect(env.image).toBeUndefined();
    const withImage = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      IMAGE_BASE_URL: 'https://img.example.com/v1///',
      IMAGE_API_KEY: 'sk-img',
    });
    expect(withImage.image).toEqual({
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-img',
      model: 'nai/nai-diffusion-5-full',
      timeoutMs: 90_000,
      maxRetries: 2,
    });

    const withCustomImage = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      IMAGE_BASE_URL: 'https://img.example.com/v1',
      IMAGE_API_KEY: 'sk-img',
      IMAGE_MODEL: 'custom/model',
      IMAGE_TIMEOUT_MS: '999999',
      IMAGE_MAX_RETRIES: '99',
    });
    expect(withCustomImage.image).toEqual({
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-img',
      model: 'custom/model',
      timeoutMs: 300_000,
      maxRetries: 8,
    });

    expect(env.music).toBeUndefined();
    const withMusic = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      BILI_COOKIE: 'SESSDATA=abc123',
      FFMPEG_PATH: '/usr/bin/ffmpeg',
    });
    expect(withMusic.music).toEqual({
      biliCookie: 'SESSDATA=abc123',
      ffmpegPath: '/usr/bin/ffmpeg',
    });

    expect(env.voiceChat).toBeUndefined();
    const withVoiceChatDisabled = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      VOICE_CHAT_ENABLED: 'false',
      FISH_API_KEY: 'fish-test-key',
      VOICE_CHAT_CONFIG_PATH: './data/voice-chat.json',
    });
    expect(withVoiceChatDisabled.voiceChat).toEqual({
      enabled: false,
      fishApiKey: 'fish-test-key',
      configPath: './data/voice-chat.json',
    });

    const withVoiceChatEnabled = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      DB_PATH: '/tmp/custom-bot/bot.db',
      VOICE_CHAT_ENABLED: 'true',
      FISH_API_KEY: 'fish-test-key',
    });
    expect(withVoiceChatEnabled.voiceChat).toEqual({
      enabled: true,
      fishApiKey: 'fish-test-key',
      configPath: path.join(path.dirname(path.resolve('/tmp/custom-bot/bot.db')), 'voice-chat.json'),
    });

    const withVoiceChatMemoryDb = parseEnv({
      DISCORD_TOKEN: 'tok-123',
      DISCORD_CLIENT_ID: 'app-456',
      DB_PATH: ':memory:',
      VOICE_CHAT_ENABLED: '1',
    });
    expect(withVoiceChatMemoryDb.voiceChat).toEqual({
      enabled: true,
      fishApiKey: '',
      configPath: './data/voice-chat.json',
    });
  });
});
