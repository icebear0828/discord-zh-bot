import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '../../../../utils/common.js';

export const MAX_ST_SCRIPT_BYTES = 4 * 1024 * 1024; // 4 MiB (Twintail v5.3.0 is ~2.27 MiB)

export type StScriptSourceFormat = 'tavern_script_json' | 'raw_js';

export interface StoredStScriptMeta {
  id: string;
  name: string;
  description: string;
  sourceFormat: StScriptSourceFormat;
  contentSha256: string;
  contentBytes: number;
  importedAt: number;
}

export interface StoredStScript extends StoredStScriptMeta {
  content: string;
}

interface CachedScriptEntry {
  mtimeMs: number;
  script: StoredStScript;
}

function sanitizeScriptId(raw: string): string {
  const lowered = raw
    .toLowerCase()
    .replace(/\.script\.json$|\.json$|\.js$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
  if (lowered && /^[a-z0-9]/.test(lowered)) {
    return lowered;
  }
  const hash = crypto.createHash('sha256').update(raw || String(Date.now())).digest('hex').slice(0, 10);
  return `script-${hash}`;
}

function stripScriptContent(script: StoredStScript): StoredStScriptMeta {
  return {
    id: script.id,
    name: script.name,
    description: script.description,
    sourceFormat: script.sourceFormat,
    contentSha256: script.contentSha256,
    contentBytes: script.contentBytes,
    importedAt: script.importedAt,
  };
}

export class AiStScriptStore {
  private readonly cache = new Map<string, CachedScriptEntry>();

  constructor(private readonly scriptsDir: string) {}

  getScriptsDir(): string {
    return this.scriptsDir;
  }

  private ensureDir(): void {
    fs.mkdirSync(this.scriptsDir, { recursive: true });
  }

  private resolveSafeFilePath(id: string): string | null {
    const safeId = sanitizeScriptId(id);
    if (safeId !== id) return null;
    const target = path.resolve(this.scriptsDir, `${safeId}.script.json`);
    const root = path.resolve(this.scriptsDir);
    if (!target.startsWith(`${root}${path.sep}`)) {
      return null;
    }
    return target;
  }

  private readScriptFile(filePath: string): StoredStScript | null {
    try {
      const stat = fs.statSync(filePath);
      const cached = this.cache.get(filePath);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        return cached.script;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      if (typeof parsed.id !== 'string' || typeof parsed.content !== 'string' || !parsed.content.trim()) {
        return null;
      }
      const script: StoredStScript = {
        id: sanitizeScriptId(parsed.id),
        name:
          typeof parsed.name === 'string' && parsed.name.trim()
            ? parsed.name.trim().slice(0, 100)
            : parsed.id,
        description:
          typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 400) : '',
        sourceFormat:
          parsed.sourceFormat === 'tavern_script_json' ? 'tavern_script_json' : 'raw_js',
        contentSha256:
          typeof parsed.contentSha256 === 'string' && parsed.contentSha256.trim()
            ? parsed.contentSha256.trim()
            : crypto.createHash('sha256').update(parsed.content).digest('hex'),
        contentBytes:
          typeof parsed.contentBytes === 'number' && Number.isFinite(parsed.contentBytes)
            ? Math.max(0, Math.floor(parsed.contentBytes))
            : Buffer.byteLength(parsed.content, 'utf8'),
        importedAt:
          typeof parsed.importedAt === 'number' && Number.isFinite(parsed.importedAt)
            ? Math.floor(parsed.importedAt)
            : Math.floor(stat.mtimeMs),
        content: parsed.content,
      };
      this.cache.set(filePath, { mtimeMs: stat.mtimeMs, script });
      return script;
    } catch {
      return null;
    }
  }

  listScripts(): StoredStScriptMeta[] {
    if (!fs.existsSync(this.scriptsDir)) return [];
    const entries = fs.readdirSync(this.scriptsDir, { withFileTypes: true });
    const metas: StoredStScriptMeta[] = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.script.json')) continue;
      const filePath = path.join(this.scriptsDir, ent.name);
      const script = this.readScriptFile(filePath);
      if (script) {
        metas.push(stripScriptContent(script));
      }
    }
    return metas.sort((a, b) => a.id.localeCompare(b.id));
  }

  getScript(id: string): StoredStScript | null {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const filePath = this.resolveSafeFilePath(trimmed);
    if (!filePath || !fs.existsSync(filePath)) return null;
    return this.readScriptFile(filePath);
  }

  importScript(
    rawText: string,
    opts: { idOverride?: string; fileName?: string } = {},
  ): { ok: true; meta: StoredStScriptMeta } | { ok: false; error: string } {
    const bytes = Buffer.byteLength(rawText, 'utf8');
    if (bytes === 0) {
      return { ok: false, error: '上传的脚本内容为空。' };
    }
    if (bytes > MAX_ST_SCRIPT_BYTES) {
      return {
        ok: false,
        error: `脚本体积超过上限（${(bytes / 1024 / 1024).toFixed(2)} MiB > ${MAX_ST_SCRIPT_BYTES / 1024 / 1024} MiB）。`,
      };
    }

    const trimmed = rawText.trim();
    let content = rawText;
    let sourceFormat: StScriptSourceFormat = 'raw_js';
    let derivedName = opts.fileName?.replace(/\.(?:json|js)$/i, '').trim() || '自定义酒馆脚本';
    let derivedDesc = '';
    let derivedIdSource = opts.idOverride?.trim() || opts.fileName?.trim() || derivedName;

    if (trimmed.startsWith('{')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return { ok: false, error: 'JSON 解析失败，请确认上传的是有效的酒馆脚本 JSON 或纯 JS 文件。' };
      }
      if (!isRecord(parsed)) {
        return { ok: false, error: 'JSON 根节点必须是对象。' };
      }
      if (
        parsed.type !== 'script' ||
        typeof parsed.content !== 'string' ||
        !parsed.content.trim()
      ) {
        return {
          ok: false,
          error:
            '该 JSON 不是 SillyTavern 酒馆脚本格式（需包含 `type: "script"` 与非空字符串 `content`）。若要导入预设或角色卡，请使用 `/ai preset import` 或 `/ai card import`。',
        };
      }
      content = parsed.content;
      sourceFormat = 'tavern_script_json';
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        derivedName = parsed.name.trim().slice(0, 100);
      }
      if (typeof parsed.info === 'string' && parsed.info.trim()) {
        derivedDesc = parsed.info.trim().slice(0, 400);
      }
      if (!opts.idOverride?.trim()) {
        if (typeof parsed.name === 'string' && /[a-zA-Z0-9]/.test(parsed.name)) {
          derivedIdSource = parsed.name;
        } else if (typeof parsed.id === 'string' && parsed.id.trim()) {
          derivedIdSource = parsed.id;
        }
      }
    }

    const id = sanitizeScriptId(derivedIdSource);
    const contentBytes = Buffer.byteLength(content, 'utf8');
    const contentSha256 = crypto.createHash('sha256').update(content).digest('hex');

    const stored: StoredStScript = {
      id,
      name: derivedName.slice(0, 100),
      description: derivedDesc,
      sourceFormat,
      contentSha256,
      contentBytes,
      importedAt: Date.now(),
      content,
    };

    this.ensureDir();
    const targetPath = this.resolveSafeFilePath(id);
    if (!targetPath) {
      return { ok: false, error: '推导出的脚本 ID 非法，请显式传入英文字母/数字 ID。' };
    }

    const tmpPath = `${targetPath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, targetPath);
    this.cache.delete(targetPath);

    return { ok: true, meta: stripScriptContent(stored) };
  }

  deleteScript(id: string): boolean {
    const filePath = this.resolveSafeFilePath(id.trim());
    if (!filePath || !fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    this.cache.delete(filePath);
    return true;
  }

  reload(): number {
    this.cache.clear();
    return this.listScripts().length;
  }
}
