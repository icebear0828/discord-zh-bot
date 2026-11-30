import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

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
  });
});
