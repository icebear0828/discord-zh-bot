import fs from 'node:fs';
import path from 'node:path';
import {
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
  isValidPackId,
  MAX_PACK_HISTORY_PER_ID,
  type CharacterCardPack,
  type PackHistoryEntry,
  type PresetPack,
} from './packTypesAndBuiltins.js';
import {
  normalizeCharacterCardPack,
  normalizePresetPack,
} from './packNormalizers.js';

type PackKind = 'preset' | 'card';

interface PackTypeMap {
  preset: PresetPack;
  card: CharacterCardPack;
}

interface CachedFile<T> {
  mtimeMs: number;
  pack: T;
}

interface PackSlotConfig<K extends PackKind> {
  label: string;
  dir: string;
  historyDir: string;
  cache: Map<string, CachedFile<PackTypeMap[K]>>;
  normalize: (raw: unknown) => { ok: true; pack: PackTypeMap[K] } | { ok: false; error: string };
  createDefault: () => PackTypeMap[K];
  withId: (pack: PackTypeMap[K], id: string) => PackTypeMap[K];
}

const PACK_KINDS: readonly PackKind[] = ['preset', 'card'];

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function sanitizeVersionForFile(version: string): string {
  return version.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32) || '1.0.0';
}

export class AiPackStore {
  private readonly slots: { [K in PackKind]: PackSlotConfig<K> };
  private initialized = false;

  constructor(private readonly baseDir: string) {
    this.slots = {
      preset: {
        label: '预设',
        dir: path.join(baseDir, 'presets'),
        historyDir: path.join(baseDir, '.history', 'presets'),
        cache: new Map<string, CachedFile<PresetPack>>(),
        normalize: normalizePresetPack,
        createDefault: createBuiltinDefaultPreset,
        withId: (pack, id) => ({ ...pack, id }),
      },
      card: {
        label: '角色卡',
        dir: path.join(baseDir, 'cards'),
        historyDir: path.join(baseDir, '.history', 'cards'),
        cache: new Map<string, CachedFile<CharacterCardPack>>(),
        normalize: normalizeCharacterCardPack,
        createDefault: createBuiltinDefaultCard,
        withId: (pack, id) => ({ ...pack, id }),
      },
    };
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  ensureInitialized(): void {
    if (this.initialized) return;
    for (const kind of PACK_KINDS) {
      const slot = this.slots[kind];
      fs.mkdirSync(slot.dir, { recursive: true });
      fs.mkdirSync(slot.historyDir, { recursive: true });
    }

    const gitignorePath = path.join(this.baseDir, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(gitignorePath, '.history/\n*.tmp-*\n.DS_Store\n', 'utf8');
    }

    for (const kind of PACK_KINDS) {
      const slot = this.slots[kind];
      const files = fs.readdirSync(slot.dir).filter((f) => f.endsWith('.json'));
      if (files.length === 0) {
        const defPack = slot.createDefault();
        writeJsonAtomic(path.join(slot.dir, `${defPack.id}.json`), defPack);
      }
    }

    this.initialized = true;
  }

  reloadAll(): { presets: number; cards: number } {
    this.ensureInitialized();
    this.slots.preset.cache.clear();
    this.slots.card.cache.clear();
    return {
      presets: this.listByKind('preset').length,
      cards: this.listByKind('card').length,
    };
  }

  private getByKind<K extends PackKind>(kind: K, id: string): PackTypeMap[K] | null {
    this.ensureInitialized();
    if (!isValidPackId(id)) return null;
    const slot = this.slots[kind];
    const filePath = path.join(slot.dir, `${id}.json`);
    if (!fs.existsSync(filePath)) {
      slot.cache.delete(id);
      return null;
    }

    try {
      const stat = fs.statSync(filePath);
      const cached = slot.cache.get(id);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        return cached.pack;
      }
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const norm = slot.normalize(parsed);
      if (!norm.ok) return null;
      const pack = slot.withId(norm.pack, id);
      slot.cache.set(id, { mtimeMs: stat.mtimeMs, pack });
      return pack;
    } catch {
      return null;
    }
  }

  private listByKind<K extends PackKind>(kind: K): PackTypeMap[K][] {
    this.ensureInitialized();
    const slot = this.slots[kind];
    const files = fs
      .readdirSync(slot.dir)
      .filter((f) => f.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b));
    const list: PackTypeMap[K][] = [];
    for (const file of files) {
      const id = file.slice(0, -5);
      const pack = this.getByKind(kind, id);
      if (pack) list.push(pack);
    }
    return list;
  }

  private archiveExistingFile(
    kind: PackKind,
    id: string,
    existingVersion: string,
    filePath: string,
    nowMs: number,
  ): void {
    if (!fs.existsSync(filePath)) return;
    const histDir = this.slots[kind].historyDir;
    fs.mkdirSync(histDir, { recursive: true });
    const safeVer = sanitizeVersionForFile(existingVersion);
    const snapName = `${id}@${safeVer}-${nowMs}.json`;
    fs.copyFileSync(filePath, path.join(histDir, snapName));

    // Prune older snapshots beyond MAX_PACK_HISTORY_PER_ID
    const prefix = `${id}@`;
    const allSnaps = fs
      .readdirSync(histDir)
      .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b));
    if (allSnaps.length > MAX_PACK_HISTORY_PER_ID) {
      const toRemove = allSnaps.slice(0, allSnaps.length - MAX_PACK_HISTORY_PER_ID);
      for (const oldFile of toRemove) {
        try {
          fs.unlinkSync(path.join(histDir, oldFile));
        } catch {
          // ignore
        }
      }
    }
  }

  private saveByKind<K extends PackKind>(
    kind: K,
    input: PackTypeMap[K],
    nowMs: number,
  ): { ok: true; pack: PackTypeMap[K]; archivedPrevious: boolean } | { ok: false; error: string } {
    this.ensureInitialized();
    const slot = this.slots[kind];
    const norm = slot.normalize(input);
    if (!norm.ok) return norm;

    const id = norm.pack.id;
    const filePath = path.join(slot.dir, `${id}.json`);
    const existing = this.getByKind(kind, id);
    let archivedPrevious = false;

    if (existing) {
      const prevJson = JSON.stringify(existing);
      const nextJson = JSON.stringify(norm.pack);
      if (prevJson !== nextJson) {
        this.archiveExistingFile(kind, id, existing.version, filePath, nowMs);
        archivedPrevious = true;
      }
    }

    writeJsonAtomic(filePath, norm.pack);
    const stat = fs.statSync(filePath);
    slot.cache.set(id, { mtimeMs: stat.mtimeMs, pack: norm.pack });
    return { ok: true, pack: norm.pack, archivedPrevious };
  }

  private rollbackByKind<K extends PackKind>(
    kind: K,
    id: string,
    targetFileName: string | undefined,
    nowMs: number,
  ): { ok: true; restored: PackTypeMap[K] } | { ok: false; error: string } {
    const slot = this.slots[kind];
    const history = this.listHistory(kind, id);
    if (history.length === 0) {
      return { ok: false, error: `${slot.label} \`${id}\` 暂无可回滚的历史快照。` };
    }
    const chosen = targetFileName
      ? history.find((h) => h.fileName === targetFileName)
      : history[0];
    if (!chosen) {
      return { ok: false, error: `找不到历史快照 \`${targetFileName}\`。` };
    }

    const snapPath = path.join(slot.historyDir, chosen.fileName);
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
      const norm = slot.normalize(parsed);
      if (!norm.ok) return norm;
      const restored = slot.withId(norm.pack, id);
      const saved = this.saveByKind(kind, restored, nowMs);
      if (!saved.ok) return saved;
      return { ok: true, restored: saved.pack };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `读取历史快照失败：${msg}` };
    }
  }

  getPreset(id: string): PresetPack | null {
    return this.getByKind('preset', id);
  }

  getCard(id: string): CharacterCardPack | null {
    return this.getByKind('card', id);
  }

  listPresets(): PresetPack[] {
    return this.listByKind('preset');
  }

  listCards(): CharacterCardPack[] {
    return this.listByKind('card');
  }

  savePreset(
    input: PresetPack,
    nowMs = Date.now(),
  ): { ok: true; pack: PresetPack; archivedPrevious: boolean } | { ok: false; error: string } {
    return this.saveByKind('preset', input, nowMs);
  }

  saveCard(
    input: CharacterCardPack,
    nowMs = Date.now(),
  ): { ok: true; pack: CharacterCardPack; archivedPrevious: boolean } | { ok: false; error: string } {
    return this.saveByKind('card', input, nowMs);
  }

  listHistory(kind: PackKind, id: string): PackHistoryEntry[] {
    this.ensureInitialized();
    if (!isValidPackId(id)) return [];
    const histDir = this.slots[kind].historyDir;
    if (!fs.existsSync(histDir)) return [];

    const prefix = `${id}@`;
    const entries: PackHistoryEntry[] = [];
    for (const fileName of fs.readdirSync(histDir)) {
      if (!fileName.startsWith(prefix) || !fileName.endsWith('.json')) continue;
      const body = fileName.slice(prefix.length, -5);
      const dashIdx = body.lastIndexOf('-');
      const version = dashIdx > 0 ? body.slice(0, dashIdx) : body;
      const tsRaw = dashIdx > 0 ? Number.parseInt(body.slice(dashIdx + 1), 10) : 0;
      const savedAt = Number.isFinite(tsRaw) ? tsRaw : 0;
      entries.push({ fileName, id, version, savedAt });
    }

    entries.sort((a, b) => b.savedAt - a.savedAt || b.fileName.localeCompare(a.fileName));
    return entries;
  }

  rollbackPreset(
    id: string,
    targetFileName?: string,
    nowMs = Date.now(),
  ): { ok: true; restored: PresetPack } | { ok: false; error: string } {
    return this.rollbackByKind('preset', id, targetFileName, nowMs);
  }

  rollbackCard(
    id: string,
    targetFileName?: string,
    nowMs = Date.now(),
  ): { ok: true; restored: CharacterCardPack } | { ok: false; error: string } {
    return this.rollbackByKind('card', id, targetFileName, nowMs);
  }
}
