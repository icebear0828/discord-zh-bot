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
});
