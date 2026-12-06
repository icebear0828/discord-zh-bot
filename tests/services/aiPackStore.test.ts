import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AI_PERSONA_PRESETS, DEFAULT_AI_CONFIG } from '../../src/config/defaults.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import {
  clearChannelOverrideOp,
  exportCardOp,
  exportPresetOp,
  importCardJsonOp,
  importPresetJsonOp,
  listCardsOp,
  listPackHistoryOp,
  listPresetsOp,
  reloadPacksOp,
  resolveEffectiveBindingOp,
  rollbackCardOp,
  rollbackPresetOp,
  setChannelOverrideOp,
  setGuildActiveCardOp,
  setGuildActivePresetOp,
} from '../../src/services/ai/aiPackBindingOps.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import {
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
  DEFAULT_PACK_PRESET_ID,
  type CharacterCardPack,
  type PresetPack,
} from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { LlmClient } from '../../src/services/llmClient.js';

describe('AiPackStore (disk-backed Git-friendly preset & card store)', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ai-packs-'));
  });

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('initializes directory layout with formatted default preset/card and .history gitignore', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    expect(fs.existsSync(path.join(tmpDir, 'presets'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'cards'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.history', 'presets'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.history', 'cards'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.gitignore'))).toBe(true);

    const presets = store.listPresets();
    const cards = store.listCards();
    expect(presets.length).toBeGreaterThanOrEqual(1);
    expect(cards.length).toBeGreaterThanOrEqual(1);

    const rawFile = fs.readFileSync(
      path.join(tmpDir, 'presets', `${presets[0]!.id}.json`),
      'utf8',
    );
    // Must be 2-space pretty-printed with trailing newline for clean git diff
    expect(rawFile.endsWith('\n')).toBe(true);
    expect(rawFile).toContain('  "schemaVersion": 1,');
  });

  it('rejects path-traversal or malformed pack IDs', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const badPreset: PresetPack = {
      ...createBuiltinDefaultPreset(),
      id: '../evil',
    };
    const res = store.savePreset(badPreset);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('ID');
    }
  });

  it('auto-reloads preset & card from disk when mtime changes (simulating git pull)', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const initial = createBuiltinDefaultPreset();
    const saveRes = store.savePreset({
      ...initial,
      id: 'jb-test',
      name: '初始破限 v1',
      version: '1.0.0',
    });
    expect(saveRes.ok).toBe(true);
    expect(store.getPreset('jb-test')?.name).toBe('初始破限 v1');

    // Simulate external `git pull` editing the JSON file directly on disk with newer mtime
    const filePath = path.join(tmpDir, 'presets', 'jb-test.json');
    const diskObj = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PresetPack;
    diskObj.name = 'Git Pull 更新版 v2';
    diskObj.version = '2.0.0';
    fs.writeFileSync(filePath, `${JSON.stringify(diskObj, null, 2)}\n`, 'utf8');
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(filePath, futureTime, futureTime);

    const reloaded = store.getPreset('jb-test');
    expect(reloaded?.name).toBe('Git Pull 更新版 v2');
    expect(reloaded?.version).toBe('2.0.0');
  });

  it('archives previous versions into .history on overwrite and supports one-click rollback', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const baseCard: CharacterCardPack = {
      ...createBuiltinDefaultCard(),
      id: 'heroine',
      name: '测试女主',
      version: '1.0.0',
      personaName: '星奈',
      identityPrompt: '第一版人设描述',
      soulPrompt: '第一版说话风格',
    };

    expect(store.saveCard(baseCard, 1000).ok).toBe(true);
    expect(store.listHistory('card', 'heroine')).toHaveLength(0);

    // Update to v1.1.0 -> v1.0.0 should be archived
    expect(
      store.saveCard(
        {
          ...baseCard,
          version: '1.1.0',
          identityPrompt: '第二版翻车人设描述',
        },
        2000,
      ).ok,
    ).toBe(true);

    const historyAfterUpdate = store.listHistory('card', 'heroine');
    expect(historyAfterUpdate).toHaveLength(1);
    expect(historyAfterUpdate[0]?.version).toBe('1.0.0');
    expect(store.getCard('heroine')?.identityPrompt).toBe('第二版翻车人设描述');

    // Rollback restores v1.0.0 and archives v1.1.0
    const rbRes = store.rollbackCard('heroine', undefined, 3000);
    expect(rbRes.ok).toBe(true);
    if (rbRes.ok) {
      expect(rbRes.restored.version).toBe('1.0.0');
      expect(rbRes.restored.identityPrompt).toBe('第一版人设描述');
    }
    expect(store.getCard('heroine')?.identityPrompt).toBe('第一版人设描述');
  });

  it('sources createBuiltinDefaultCard prompts directly from AI_PERSONA_PRESETS.community and DEFAULT_AI_CONFIG.worldbook', () => {
    const builtinCard = createBuiltinDefaultCard();
    expect(builtinCard.personaName).toBe(AI_PERSONA_PRESETS.community.personaName);
    expect(builtinCard.identityPrompt).toBe(AI_PERSONA_PRESETS.community.identityPrompt);
    expect(builtinCard.soulPrompt).toBe(AI_PERSONA_PRESETS.community.soulPrompt);
    expect(builtinCard.worldbook).toBe(DEFAULT_AI_CONFIG.worldbook);
  });

  it('maintains symmetric preset & card CRUD, history rollback, import/export, and guild/channel binding parity', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();
    const db = createDatabase(':memory:');
    const guildConfigRepo = new GuildConfigRepo(db);
    const llmClient = new LlmClient({
      baseUrl: 'https://gateway.local/v1',
      apiKey: 'sk-test',
      model: 'demo-model',
      timeoutMs: 10_000,
    });
    const deps = { guildConfigRepo, llmClient, packStore: store };

    try {
      // 1. Symmetric rollback error when no history exists
      expect(store.rollbackPreset('nonexistent')).toEqual({
        ok: false,
        error: '预设 `nonexistent` 暂无可回滚的历史快照。',
      });
      expect(store.rollbackCard('nonexistent')).toEqual({
        ok: false,
        error: '角色卡 `nonexistent` 暂无可回滚的历史快照。',
      });

      // 2. Import preset & card JSON via aiPackBindingOps (v1 -> v2 with archive + rollback)
      const presetV1: PresetPack = {
        ...createBuiltinDefaultPreset(),
        id: 'parity-preset',
        name: '对称预设 v1',
        version: '1.0.0',
      };
      const presetV2: PresetPack = {
        ...presetV1,
        name: '对称预设 v2',
        version: '2.0.0',
      };
      const impP1 = importPresetJsonOp(deps, JSON.stringify(presetV1));
      expect(impP1).toMatchObject({ ok: true, sourceFormat: 'native_preset', archivedPrevious: false });
      const impP2 = importPresetJsonOp(deps, JSON.stringify(presetV2));
      expect(impP2).toMatchObject({ ok: true, sourceFormat: 'native_preset', archivedPrevious: true });
      expect(listPackHistoryOp(deps, 'preset', 'parity-preset')).toHaveLength(1);
      expect(listPresetsOp(deps).some((p) => p.id === 'parity-preset')).toBe(true);

      const cardV1: CharacterCardPack = {
        ...createBuiltinDefaultCard(),
        id: 'parity-card',
        name: '对称角色卡 v1',
        version: '1.0.0',
        personaName: '测试角色',
      };
      const cardV2: CharacterCardPack = {
        ...cardV1,
        name: '对称角色卡 v2',
        version: '2.0.0',
        personaName: '测试角色二版',
      };
      const impC1 = importCardJsonOp(deps, JSON.stringify(cardV1));
      expect(impC1).toMatchObject({ ok: true, sourceFormat: 'native_card', archivedPrevious: false });
      const impC2 = importCardJsonOp(deps, JSON.stringify(cardV2));
      expect(impC2).toMatchObject({ ok: true, sourceFormat: 'native_card', archivedPrevious: true });
      expect(listPackHistoryOp(deps, 'card', 'parity-card')).toHaveLength(1);
      expect(listCardsOp(deps).some((c) => c.id === 'parity-card')).toBe(true);

      // Malformed JSON rejected symmetrically
      expect(importPresetJsonOp(deps, '{bad json')).toMatchObject({ ok: false });
      expect(importCardJsonOp(deps, '{bad json')).toMatchObject({ ok: false });

      // Rollback restores v1 for both preset & card
      const rbPreset = rollbackPresetOp(deps, 'parity-preset');
      expect(rbPreset.ok).toBe(true);
      if (rbPreset.ok) expect(rbPreset.restored.version).toBe('1.0.0');

      const rbCard = rollbackCardOp(deps, 'parity-card');
      expect(rbCard.ok).toBe(true);
      if (rbCard.ok) expect(rbCard.restored.version).toBe('1.0.0');

      // 3. Active guild binding + export + channel override parity
      expect(setGuildActivePresetOp(deps, 'g1', 'missing-preset')).toEqual({
        ok: false,
        error: '找不到编号为 `missing-preset` 的破限预设。',
      });
      expect(setGuildActiveCardOp(deps, 'g1', 'missing-card')).toEqual({
        ok: false,
        error: '找不到编号为 `missing-card` 的角色卡。',
      });

      const actPreset = setGuildActivePresetOp(deps, 'g1', 'parity-preset');
      expect(actPreset.ok).toBe(true);
      const actCard = setGuildActiveCardOp(deps, 'g1', 'parity-card');
      expect(actCard.ok).toBe(true);

      expect(exportPresetOp(deps, 'g1')?.id).toBe('parity-preset');
      expect(exportPresetOp(deps, 'g1', DEFAULT_PACK_PRESET_ID)?.id).toBe(DEFAULT_PACK_PRESET_ID);
      expect(exportCardOp(deps, 'g1')?.id).toBe('parity-card');
      expect(exportCardOp(deps, 'g1', 'parity-card')?.personaName).toBe('测试角色');

      // Channel override validates missing preset/card IDs cleanly
      expect(setChannelOverrideOp(deps, 'g1', 'c_ov', { presetId: 'nope' })).toEqual({
        ok: false,
        error: '找不到破限预设 `nope`。',
      });
      expect(setChannelOverrideOp(deps, 'g1', 'c_ov', { cardId: 'nope' })).toEqual({
        ok: false,
        error: '找不到角色卡 `nope`。',
      });
      expect(
        setChannelOverrideOp(deps, 'g1', 'c_ov', {
          presetId: DEFAULT_PACK_PRESET_ID,
          cardId: 'community',
          modelOverride: 'override-model',
        }).ok,
      ).toBe(true);
      const ovBinding = resolveEffectiveBindingOp(deps, 'g1', 'c_ov');
      expect(ovBinding.preset.id).toBe(DEFAULT_PACK_PRESET_ID);
      expect(ovBinding.card.id).toBe('community');
      expect(ovBinding.effectiveModel).toBe('override-model');
      expect(ovBinding.isChannelOverridden).toBe(true);

      expect(clearChannelOverrideOp(deps, 'g1', 'c_ov')).toBe(true);
      expect(clearChannelOverrideOp(deps, 'g1', 'c_ov')).toBe(false);

      // 4. Reload & no-packStore fallback behavior parity
      const reloaded = reloadPacksOp(deps);
      expect(reloaded.presets).toBeGreaterThanOrEqual(2);
      expect(reloaded.cards).toBeGreaterThanOrEqual(2);

      const noStoreDeps = { guildConfigRepo, llmClient };
      expect(listPresetsOp(noStoreDeps)).toHaveLength(1);
      expect(listCardsOp(noStoreDeps)).toHaveLength(1);
      expect(exportPresetOp(noStoreDeps, 'g1', DEFAULT_PACK_PRESET_ID)?.id).toBe(
        DEFAULT_PACK_PRESET_ID,
      );
      expect(exportCardOp(noStoreDeps, 'g1', 'community')).toBeNull();
      expect(importPresetJsonOp(noStoreDeps, '{}')).toEqual({
        ok: false,
        error: '当前环境未挂载磁盘预设仓库（AiPackStore）。',
      });
      expect(importCardJsonOp(noStoreDeps, '{}')).toEqual({
        ok: false,
        error: '当前环境未挂载磁盘角色卡仓库（AiPackStore）。',
      });
      expect(rollbackPresetOp(noStoreDeps, 'x')).toEqual({
        ok: false,
        error: '当前环境未挂载磁盘预设仓库（AiPackStore）。',
      });
      expect(rollbackCardOp(noStoreDeps, 'x')).toEqual({
        ok: false,
        error: '当前环境未挂载磁盘角色卡仓库（AiPackStore）。',
      });
      expect(setGuildActivePresetOp(noStoreDeps, 'g1', DEFAULT_PACK_PRESET_ID).ok).toBe(true);
    } finally {
      db.close();
    }
  });
});
