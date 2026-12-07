import { describe, expect, it } from 'vitest';
import { commands } from '../../src/commands/registry.js';

const DISCORD_NAME_REGEX = /^[-_\u02BC\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;

interface JsonOptionLike {
  name: string;
  description: string;
  name_localizations?: Record<string, string>;
  description_localizations?: Record<string, string>;
  options?: JsonOptionLike[];
}

function validateNode(node: JsonOptionLike, path: string): void {
  expect(node.name, `${path}.name`).toMatch(DISCORD_NAME_REGEX);
  expect(node.description.length, `${path}.description length`).toBeGreaterThanOrEqual(1);
  expect(node.description.length, `${path}.description length`).toBeLessThanOrEqual(100);

  const zhCn = node.name_localizations?.['zh-CN'];
  expect(zhCn, `${path} missing zh-CN localization`).toBeTruthy();
  if (zhCn) {
    expect(zhCn, `${path}.zh-CN`).toMatch(DISCORD_NAME_REGEX);
  }

  for (const child of node.options ?? []) {
    validateNode(child, `${path}.${child.name}`);
  }
}

describe('command registry localization & Discord constraints', () => {
  it('registers 21 unique commands with valid names, zh-CN localizations, and descriptions', () => {
    expect(commands).toHaveLength(21);

    const names = new Set<string>();
    const zhNames = new Set<string>();

    for (const cmd of commands) {
      const json = cmd.data.toJSON() as JsonOptionLike;
      expect(names.has(json.name), `Duplicate command name: ${json.name}`).toBe(false);
      names.add(json.name);

      const zhCn = json.name_localizations?.['zh-CN'];
      if (zhCn) {
        expect(zhNames.has(zhCn), `Duplicate zh-CN command name: ${zhCn}`).toBe(false);
        zhNames.add(zhCn);
      }

      validateNode(json, json.name);
    }

    expect(names.has('menu')).toBe(true);
    expect(zhNames.has('菜单')).toBe(true);
    expect(names.has('duel')).toBe(true);
    expect(zhNames.has('决斗')).toBe(true);
    expect(names.has('ai')).toBe(true);
    expect(zhNames.has('ai')).toBe(true);
    expect(names.has('draw')).toBe(true);
    expect(zhNames.has('画图')).toBe(true);
    expect(names.has('img2img')).toBe(true);
    expect(zhNames.has('改图')).toBe(true);
    expect(names.has('信用')).toBe(true);
    expect(zhNames.has('信用')).toBe(true);
    expect(names.has('卖屁股')).toBe(true);
    expect(zhNames.has('卖屁股')).toBe(true);
    expect(names.has('slots')).toBe(true);
    expect(zhNames.has('老虎机')).toBe(true);
    expect(names.has('rob')).toBe(true);
    expect(zhNames.has('打劫')).toBe(true);
    expect(names.has('inventory')).toBe(true);
    expect(zhNames.has('背包')).toBe(true);
    expect(names.has('music')).toBe(true);
    expect(zhNames.has('点歌')).toBe(true);
    expect(names.has('voice')).toBe(true);
    expect(zhNames.has('语音')).toBe(true);

    // Retired menu-mirror & removed-module commands must not be registered
    for (const retired of [
      'ticket',
      'ticket-config',
      'rolepanel',
      'balance',
      '贷款',
      'dice',
      'blackjack',
      'fortune',
      'interact',
      'title',
      'pay',
      'daily',
      'work',
      '冒险',
    ]) {
      expect(names.has(retired), `Retired command ${retired} should not exist`).toBe(false);
    }

    const menuCmd = commands.find((c) => c.name === 'menu');
    const menuJson = menuCmd?.data.toJSON() as JsonOptionLike | undefined;
    expect(menuJson?.name_localizations?.['zh-TW']).toBe('選單');
  });
});
