import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AI_PERSONA_PRESETS, DEFAULT_AI_CONFIG } from '../../src/config/defaults.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import {
  clearChannelOverrideOp,
  diffCardsOp,
  diffPresetsOp,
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
  saveCustomPersonaOp,
  setChannelOverrideOp,
  setGuildActiveCardOp,
  setGuildActivePresetOp,
} from '../../src/services/ai/aiPackBindingOps.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import {
  bumpPatchVersion,
  compareSemver,
  computePackContentHash,
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
  DEFAULT_PACK_PRESET_ID,
  MAX_PACK_HISTORY_PER_ID,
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

  it('normalizes optional version/lineage metadata and keeps semver & content hash deterministic', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const preset: PresetPack = {
      ...createBuiltinDefaultPreset(),
      id: 'starlight-slim',
      name: '星光精简版',
      version: '1.0.0',
      parentId: 'starlight-v1',
      targetModels: ['pg/gemini-helium', 'paid/gemini-4-carbon', 'pg/gemini-helium'],
      changelog: '精简 75% 冗余提示词块',
      tags: ['slim', 'helium', 'slim'],
      updatedAt: '2026-12-21',
    };
    const res = store.savePreset(preset, 1000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.pack.parentId).toBe('starlight-v1');
    expect(res.pack.targetModels).toEqual(['pg/gemini-helium', 'paid/gemini-4-carbon']);
    expect(res.pack.changelog).toBe('精简 75% 冗余提示词块');
    expect(res.pack.tags).toEqual(['slim', 'helium']);
    expect(res.pack.updatedAt).toBe('2026-12-21');

    // Invalid or self-referencing parentId is silently stripped
    const selfParent = store.savePreset({ ...preset, id: 'self-ref', parentId: 'self-ref' }, 1100);
    expect(selfParent.ok).toBe(true);
    if (selfParent.ok) expect(selfParent.pack.parentId).toBeUndefined();

    const badParent = store.savePreset({ ...preset, id: 'bad-ref', parentId: '../evil' }, 1200);
    expect(badParent.ok).toBe(true);
    if (badParent.ok) expect(badParent.pack.parentId).toBeUndefined();

    expect(computePackContentHash(res.pack)).toMatch(/^[0-9a-f]{8}$/);
    expect(bumpPatchVersion('1.0.0')).toBe('1.0.1');
    expect(bumpPatchVersion('v2.3.9')).toBe('2.3.10');
    expect(bumpPatchVersion('1.2')).toBe('1.2.1');
    expect(compareSemver('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareSemver('2.0.0', '1.99.9')).toBeGreaterThan(0);
  });

  it('prunes history chronologically (not lexicographically), avoids same-ms collisions, and supports targeted rollback selectors', () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const base = createBuiltinDefaultPreset();
    // Write > MAX_PACK_HISTORY_PER_ID versions with versions whose lexicographic order contradicts chronological order
    // (e.g. 2.0.0 early, 1.10.0 mid, 1.0.0 late after a downgrade)
    const versions = [
      '2.0.0', '2.1.0', '1.9.0', '1.8.0', '1.7.0',
      '1.6.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0',
      '1.1.0', '1.10.0', '1.11.0', '1.12.0', '1.13.0',
      '1.14.0', '1.15.0', '1.16.0', '1.17.0', '1.18.0',
      '1.0.0', '1.0.1', '1.0.2', '0.9.0',
    ];
    for (let i = 0; i < versions.length; i++) {
      const ver = versions[i]!;
      const saved = store.savePreset(
        {
          ...base,
          id: 'chrono-test',
          name: `版本 ${ver}`,
          version: ver,
          changelog: `第 ${i + 1} 次变更`,
          prompts: [
            ...base.prompts,
            {
              id: 'extra_note',
              name: '附加块',
              enabled: true,
              role: 'system',
              position: 'top',
              content: `正文内容-${i}-${ver}`,
            },
          ],
        },
        10_000 + i * 1000,
      );
      expect(saved.ok).toBe(true);
    }

    const hist = store.listHistory('preset', 'chrono-test');
    expect(hist).toHaveLength(MAX_PACK_HISTORY_PER_ID);
    // Newest archived is versions[length - 2] = '1.0.2'; oldest 3 ('2.0.0', '2.1.0', '1.9.0') must have been pruned
    expect(hist[0]?.version).toBe('1.0.2');
    expect(hist[0]?.changelog).toBe(`第 ${versions.length - 1} 次变更`);
    expect(hist[0]?.contentHash).toMatch(/^[0-9a-f]{8}$/);
    expect(hist[0]?.totalChars).toBeGreaterThan(0);
    expect(hist.some((h) => h.version === '2.0.0')).toBe(false);
    expect(hist.some((h) => h.version === '1.0.0')).toBe(true);
    expect(hist.some((h) => h.version === '1.10.0')).toBe(true);

    // Same-ms saves with different contents produce distinct files (no overwrite)
    expect(
      store.savePreset({ ...base, id: 'ms-test', name: 'A', version: '1.0.0' }, 50_000).ok,
    ).toBe(true);
    expect(
      store.savePreset({ ...base, id: 'ms-test', name: 'B', version: '1.0.0' }, 50_000).ok,
    ).toBe(true);
    expect(
      store.savePreset({ ...base, id: 'ms-test', name: 'C', version: '1.0.0' }, 50_000).ok,
    ).toBe(true);
    const msHist = store.listHistory('preset', 'ms-test');
    expect(msHist).toHaveLength(2);
    expect(new Set(msHist.map((h) => h.fileName)).size).toBe(2);

    // Legacy filename format (<id>@<ver>-<ts>.json) is parsed cleanly alongside new format
    const legacySnap = { ...base, id: 'ms-test', name: 'Legacy', version: '0.5.0' };
    fs.writeFileSync(
      path.join(tmpDir, '.history', 'presets', 'ms-test@0.5.0-1000.json'),
      `${JSON.stringify(legacySnap, null, 2)}\n`,
      'utf8',
    );
    const withLegacy = store.listHistory('preset', 'ms-test');
    expect(withLegacy.some((h) => h.version === '0.5.0' && h.savedAt === 1000)).toBe(true);

    // Targeted rollback by #index, version string, and content hash prefix
    const byVer = store.rollbackPreset('ms-test', 'v0.5.0', 60_000);
    expect(byVer.ok).toBe(true);
    if (byVer.ok) {
      expect(byVer.restored.name).toBe('Legacy');
      expect(byVer.restoredFrom.version).toBe('0.5.0');
    }

    const histAfterVer = store.listHistory('preset', 'ms-test');
    const cEntry = histAfterVer.find((h) => h.fileName.includes('1.0.0') && h.savedAt === 60_000);
    expect(cEntry).toBeDefined();
    const byHash = store.rollbackPreset('ms-test', cEntry!.contentHash, 70_000);
    expect(byHash.ok).toBe(true);
    if (byHash.ok) {
      expect(byHash.restored.name).toBe('C');
    }

    const byIdx = store.rollbackPreset('ms-test', '#1', 80_000);
    expect(byIdx.ok).toBe(true);
    if (byIdx.ok) {
      expect(byIdx.restored.name).toBe('Legacy');
    }

    // All-digit 6..8 char content hash selector must NOT be intercepted as an out-of-range index
    let allDigitPack: PresetPack | null = null;
    let allDigitHash = '';
    for (let n = 0; n < 5000; n++) {
      const cand: PresetPack = {
        ...base,
        id: 'digit-hash',
        name: `全数字哈希测试-${n}`,
        version: '1.0.0',
      };
      const h = computePackContentHash(cand);
      if (/^\d{8}$/.test(h)) {
        allDigitPack = cand;
        allDigitHash = h;
        break;
      }
    }
    expect(allDigitPack).not.toBeNull();
    expect(store.savePreset(allDigitPack!, 90_000).ok).toBe(true);
    expect(
      store.savePreset({ ...allDigitPack!, name: '覆盖后版本', version: '1.1.0' }, 91_000).ok,
    ).toBe(true);
    expect(store.resolveHistoryEntry('preset', 'digit-hash', allDigitHash)).toMatchObject({
      ok: true,
      entry: { contentHash: allDigitHash },
    });
    expect(store.resolveHistoryEntry('preset', 'digit-hash', `#${allDigitHash.slice(0, 6)}`)).toMatchObject({
      ok: true,
      entry: { contentHash: allDigitHash },
    });
    const rbDigitHash = store.rollbackPreset('digit-hash', allDigitHash, 92_000);
    expect(rbDigitHash.ok).toBe(true);
    if (rbDigitHash.ok) {
      expect(rbDigitHash.restored.name).toBe(allDigitPack!.name);
    }
  });

  it('diffs presets & cards (snapshot vs peer), respects forceId on import without clobbering source, and auto-bumps custom persona patch version', () => {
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
      const basePreset: PresetPack = {
        ...createBuiltinDefaultPreset(),
        id: 'starlight-base',
        name: '基线预设',
        version: '1.0.0',
        prompts: [
          {
            id: 'main',
            name: '主系统指令',
            enabled: true,
            role: 'system',
            position: 'top',
            content: '这是一段非常长的基础提示词内容。'.repeat(10),
          },
          ...createBuiltinDefaultPreset().prompts,
        ],
      };
      expect(store.savePreset(basePreset, 1000).ok).toBe(true);

      // Import JSON carrying id:'starlight-base' with forceId:'starlight-fork' must NOT clobber 'starlight-base'
      const forkPayload: PresetPack = {
        ...basePreset,
        name: '精简分支',
        version: '1.0.0',
        parentId: 'starlight-base',
        targetModels: ['pg/gemini-helium'],
        prompts: [
          {
            id: 'main',
            name: '主系统指令',
            enabled: true,
            role: 'system',
            position: 'top',
            content: '极简指令。',
          },
          ...createBuiltinDefaultPreset().prompts,
        ],
      };
      const impFork = importPresetJsonOp(deps, JSON.stringify(forkPayload), {
        forceId: 'starlight-fork',
      });
      expect(impFork.ok).toBe(true);
      if (impFork.ok) {
        expect(impFork.pack.id).toBe('starlight-fork');
      }
      // Original 'starlight-base' remains untouched with 0 history snapshots
      expect(store.getPreset('starlight-base')?.name).toBe('基线预设');
      expect(store.listHistory('preset', 'starlight-base')).toHaveLength(0);

      // Diff fork against peer preset 'starlight-base'
      const peerDiff = diffPresetsOp(deps, 'starlight-fork', 'starlight-base');
      expect(peerDiff.ok).toBe(true);
      if (peerDiff.ok) {
        expect(peerDiff.diff.identical).toBe(false);
        expect(peerDiff.diff.totalCharDelta).toBeLessThan(0);
        expect(peerDiff.diff.blockDiffs.some((b) => b.id === 'main' && b.status === 'modified')).toBe(true);
        expect(peerDiff.markdown).toContain('starlight-base');
        expect(peerDiff.markdown).toContain('starlight-fork');
      }

      // saveCustomPersonaOp auto-bumps patch version on content edit while preserving lorebook/regex
      const first = saveCustomPersonaOp(deps, '123456789', {
        personaName: '白虎姬',
        identityPrompt: '身份 v1',
        soulPrompt: '风格 v1',
        worldbook: '世界书 v1',
      });
      expect(first.activeCardId).toBe('custom-guild-456789');
      expect(store.getCard('custom-guild-456789')?.version).toBe('1.0.0');

      const second = saveCustomPersonaOp(deps, '123456789', {
        personaName: '白虎姬',
        identityPrompt: '身份 v2 扩写内容',
        soulPrompt: '风格 v1',
        worldbook: '世界书 v1',
      });
      expect(second.activeCardId).toBe('custom-guild-456789');
      expect(store.getCard('custom-guild-456789')?.version).toBe('1.0.1');

      const cardDiff = diffCardsOp(deps, 'custom-guild-456789');
      expect(cardDiff.ok).toBe(true);
      if (cardDiff.ok) {
        expect(cardDiff.diff.identical).toBe(false);
        expect(cardDiff.diff.fieldChanges.some((f) => f.field === 'identityPrompt')).toBe(true);
      }
    } finally {
      db.close();
    }
  });
});
