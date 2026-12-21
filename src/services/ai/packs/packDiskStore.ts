import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeCardStats,
  computePackContentHash,
  computePresetStats,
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

export type PackKind = 'preset' | 'card';

interface PackTypeMap {
  preset: PresetPack;
  card: CharacterCardPack;
}

interface CachedFile<T> {
  mtimeMs: number;
  pack: T;
}

interface CachedHistoryMeta {
  mtimeMs: number;
  entry: PackHistoryEntry;
}

interface PackSlotConfig<K extends PackKind> {
  label: string;
  dir: string;
  historyDir: string;
  cache: Map<string, CachedFile<PackTypeMap[K]>>;
  historyCache: Map<string, CachedHistoryMeta>;
  normalize: (raw: unknown) => { ok: true; pack: PackTypeMap[K] } | { ok: false; error: string };
  createDefault: () => PackTypeMap[K];
  withId: (pack: PackTypeMap[K], id: string) => PackTypeMap[K];
  getStats: (pack: PackTypeMap[K]) => { blockCount: number; totalChars: number };
}

const PACK_KINDS: readonly PackKind[] = ['preset', 'card'];

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function copyFileAtomic(srcPath: string, destPath: string): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  fs.copyFileSync(srcPath, tmpPath);
  fs.renameSync(tmpPath, destPath);
}

function sanitizeVersionForFile(version: string): string {
  return version.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32) || '1.0.0';
}

function parseSnapshotFileName(
  id: string,
  fileName: string,
): { version: string; savedAt: number; fileHashHint: string | null } {
  const prefix = `${id}@`;
  const body = fileName.slice(prefix.length, -5);
  // New format: <version>-<tsMs>-<hash8>[-dupN]
  const newMatch = /^(.+)-(\d{1,16})-([0-9a-f]{6,16})(?:-\d+)?$/i.exec(body);
  if (newMatch) {
    const ts = Number.parseInt(newMatch[2]!, 10);
    return {
      version: newMatch[1]!,
      savedAt: Number.isFinite(ts) ? ts : 0,
      fileHashHint: newMatch[3]!.toLowerCase(),
    };
  }
  // Legacy format: <version>-<tsMs>
  const dashIdx = body.lastIndexOf('-');
  if (dashIdx > 0) {
    const ts = Number.parseInt(body.slice(dashIdx + 1), 10);
    if (Number.isFinite(ts)) {
      return { version: body.slice(0, dashIdx), savedAt: ts, fileHashHint: null };
    }
  }
  return { version: body || '1.0.0', savedAt: 0, fileHashHint: null };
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
        historyCache: new Map<string, CachedHistoryMeta>(),
        normalize: normalizePresetPack,
        createDefault: createBuiltinDefaultPreset,
        withId: (pack, id) => ({ ...pack, id }),
        getStats: (pack) => {
          const s = computePresetStats(pack);
          return { blockCount: s.blockCount, totalChars: s.totalChars };
        },
      },
      card: {
        label: '角色卡',
        dir: path.join(baseDir, 'cards'),
        historyDir: path.join(baseDir, '.history', 'cards'),
        cache: new Map<string, CachedFile<CharacterCardPack>>(),
        historyCache: new Map<string, CachedHistoryMeta>(),
        normalize: normalizeCharacterCardPack,
        createDefault: createBuiltinDefaultCard,
        withId: (pack, id) => ({ ...pack, id }),
        getStats: (pack) => {
          const s = computeCardStats(pack);
          return { blockCount: s.loreCount, totalChars: s.totalChars };
        },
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
    this.slots.preset.historyCache.clear();
    this.slots.card.cache.clear();
    this.slots.card.historyCache.clear();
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

  private readHistoryEntryMeta<K extends PackKind>(
    kind: K,
    id: string,
    fileName: string,
  ): PackHistoryEntry | null {
    const slot = this.slots[kind];
    const snapPath = path.join(slot.historyDir, fileName);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(snapPath);
    } catch {
      slot.historyCache.delete(fileName);
      return null;
    }
    const cached = slot.historyCache.get(fileName);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.entry;
    }

    const parsedName = parseSnapshotFileName(id, fileName);
    const savedAt = parsedName.savedAt > 0 ? parsedName.savedAt : Math.floor(stat.mtimeMs);
    let version = parsedName.version;
    let contentHash = parsedName.fileHashHint ?? '';
    let blockCount = 0;
    let totalChars = 0;
    let changelog: string | undefined;

    try {
      const rawText = fs.readFileSync(snapPath, 'utf8');
      const parsed: unknown = JSON.parse(rawText);
      const norm = slot.normalize(parsed);
      if (norm.ok) {
        const normalized = slot.withId(norm.pack, id);
        version = normalized.version || version;
        contentHash = computePackContentHash(normalized);
        const stats = slot.getStats(normalized);
        blockCount = stats.blockCount;
        totalChars = stats.totalChars;
        changelog = normalized.changelog;
      } else if (!contentHash) {
        contentHash = createHash('sha256').update(rawText, 'utf8').digest('hex').slice(0, 8);
      }
    } catch {
      if (!contentHash) contentHash = '00000000';
    }

    const entry: PackHistoryEntry = {
      fileName,
      id,
      version,
      savedAt,
      contentHash,
      blockCount,
      totalChars,
      ...(changelog ? { changelog } : {}),
    };
    slot.historyCache.set(fileName, { mtimeMs: stat.mtimeMs, entry });
    return entry;
  }

  private archiveExistingFile(
    kind: PackKind,
    id: string,
    existing: PresetPack | CharacterCardPack,
    filePath: string,
    nowMs: number,
  ): boolean {
    if (!fs.existsSync(filePath)) return false;
    const slot = this.slots[kind];
    const histDir = slot.historyDir;
    fs.mkdirSync(histDir, { recursive: true });

    const existingHash = computePackContentHash(existing);
    const currentHistory = this.listHistory(kind, id);
    if (currentHistory.length > 0 && currentHistory[0]!.contentHash === existingHash) {
      return false;
    }

    const safeVer = sanitizeVersionForFile(existing.version);
    const baseName = `${id}@${safeVer}-${nowMs}-${existingHash}`;
    let snapName = `${baseName}.json`;
    let suffix = 2;
    while (fs.existsSync(path.join(histDir, snapName))) {
      snapName = `${baseName}-${suffix}.json`;
      suffix++;
    }
    copyFileAtomic(filePath, path.join(histDir, snapName));

    // Prune oldest snapshots chronologically (by savedAt ascending, NOT lexicographic filename)
    const updatedHistory = this.listHistory(kind, id);
    if (updatedHistory.length > MAX_PACK_HISTORY_PER_ID) {
      const toRemove = updatedHistory.slice(MAX_PACK_HISTORY_PER_ID);
      for (const oldEntry of toRemove) {
        try {
          fs.unlinkSync(path.join(histDir, oldEntry.fileName));
          slot.historyCache.delete(oldEntry.fileName);
        } catch {
          // ignore
        }
      }
    }
    return true;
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
        archivedPrevious = this.archiveExistingFile(kind, id, existing, filePath, nowMs);
      }
    }

    writeJsonAtomic(filePath, norm.pack);
    const stat = fs.statSync(filePath);
    slot.cache.set(id, { mtimeMs: stat.mtimeMs, pack: norm.pack });
    return { ok: true, pack: norm.pack, archivedPrevious };
  }

  resolveHistoryEntry(
    kind: PackKind,
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry } | { ok: false; error: string } {
    const slot = this.slots[kind];
    const history = this.listHistory(kind, id);
    if (history.length === 0) {
      return { ok: false, error: `${slot.label} \`${id}\` 暂无可回滚的历史快照。` };
    }

    const trimmed = selector?.trim() ?? '';
    if (!trimmed) {
      return { ok: true, entry: history[0]! };
    }

    // 1. Exact fileName match
    const byFile = history.find((h) => h.fileName === trimmed);
    if (byFile) return { ok: true, entry: byFile };

    // 2. 1-based newest-first index: "#1" or "1" (<= 5 digits so 6+ digit all-numeric content hashes fall through to hash match)
    const idxMatch = /^#?(\d{1,5})$/.exec(trimmed);
    if (idxMatch) {
      const idx = Number.parseInt(idxMatch[1]!, 10);
      if (idx >= 1 && idx <= history.length) {
        return { ok: true, entry: history[idx - 1]! };
      }
      return {
        ok: false,
        error: `历史快照序号 \`#${idx}\` 超出范围（当前共有 ${history.length} 条快照）。`,
      };
    }

    // 3. Version match ("v1.0.0" or "1.0.0" -> newest snapshot of that version)
    const cleanVer = trimmed.replace(/^v/i, '');
    const byVer = history.find(
      (h) => h.version === trimmed || h.version.replace(/^v/i, '') === cleanVer,
    );
    if (byVer) return { ok: true, entry: byVer };

    // 4. Content hash prefix match ("#abcd1234" or "abcd1234", >= 6 hex chars)
    const cleanHash = trimmed.replace(/^#/, '').toLowerCase();
    if (/^[0-9a-f]{6,16}$/.test(cleanHash)) {
      const byHash = history.find((h) => h.contentHash.startsWith(cleanHash));
      if (byHash) return { ok: true, entry: byHash };
    }

    return { ok: false, error: `找不到历史快照 \`${trimmed}\`。` };
  }

  private getSnapshotByKind<K extends PackKind>(
    kind: K,
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry; pack: PackTypeMap[K] } | { ok: false; error: string } {
    const resolved = this.resolveHistoryEntry(kind, id, selector);
    if (!resolved.ok) return resolved;

    const slot = this.slots[kind];
    const snapPath = path.join(slot.historyDir, resolved.entry.fileName);
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
      const norm = slot.normalize(parsed);
      if (!norm.ok) return norm;
      const pack = slot.withId(norm.pack, id);
      return { ok: true, entry: resolved.entry, pack };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `读取历史快照失败：${msg}` };
    }
  }

  private rollbackByKind<K extends PackKind>(
    kind: K,
    id: string,
    selector: string | undefined,
    nowMs: number,
  ):
    | { ok: true; restored: PackTypeMap[K]; restoredFrom: PackHistoryEntry; archivedPrevious: boolean }
    | { ok: false; error: string } {
    const snap = this.getSnapshotByKind(kind, id, selector);
    if (!snap.ok) return snap;

    const saved = this.saveByKind(kind, snap.pack, nowMs);
    if (!saved.ok) return saved;
    return {
      ok: true,
      restored: saved.pack,
      restoredFrom: snap.entry,
      archivedPrevious: saved.archivedPrevious,
    };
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
      const meta = this.readHistoryEntryMeta(kind, id, fileName);
      if (meta) entries.push(meta);
    }

    entries.sort((a, b) => b.savedAt - a.savedAt || b.fileName.localeCompare(a.fileName));
    return entries;
  }

  getPresetSnapshot(
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry; pack: PresetPack } | { ok: false; error: string } {
    return this.getSnapshotByKind('preset', id, selector);
  }

  getCardSnapshot(
    id: string,
    selector?: string,
  ): { ok: true; entry: PackHistoryEntry; pack: CharacterCardPack } | { ok: false; error: string } {
    return this.getSnapshotByKind('card', id, selector);
  }

  rollbackPreset(
    id: string,
    selector?: string,
    nowMs = Date.now(),
  ):
    | { ok: true; restored: PresetPack; restoredFrom: PackHistoryEntry; archivedPrevious: boolean }
    | { ok: false; error: string } {
    return this.rollbackByKind('preset', id, selector, nowMs);
  }

  rollbackCard(
    id: string,
    selector?: string,
    nowMs = Date.now(),
  ):
    | {
        ok: true;
        restored: CharacterCardPack;
        restoredFrom: PackHistoryEntry;
        archivedPrevious: boolean;
      }
    | { ok: false; error: string } {
    return this.rollbackByKind('card', id, selector, nowMs);
  }
}
