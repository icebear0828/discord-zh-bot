import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BuildInfo {
  readonly commitShort: string;
  readonly commitFull: string;
  readonly builtAt: string;
  readonly ocPresetsHash: string | null;
}

export interface ResolveBuildInfoOptions {
  readonly buildInfoPath?: string;
  readonly ocPresetsPath?: string;
  readonly repoDir?: string;
}

interface RawBuildInfoJson {
  readonly commitShort?: unknown;
  readonly commitFull?: unknown;
  readonly builtAt?: unknown;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(MODULE_DIR, '..', '..');
const DEFAULT_BUILD_INFO_PATH = path.join(PROJECT_ROOT, 'dist', 'build-info.json');
const DEFAULT_OC_PRESETS_PATH = path.join(PROJECT_ROOT, 'data', 'ai-packs', 'oc-presets.json');

let cachedCoreBuildInfo: {
  readonly commitShort: string;
  readonly commitFull: string;
  readonly builtAt: string;
} | null = null;

let cachedOcHashState: {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly hash: string;
} | null = null;

function formatNowShanghai(): string {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  return parts.slice(0, 16);
}

function readGitInfo(repoDir: string): { commitShort: string; commitFull: string } {
  try {
    const commitFull = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 800,
    }).trim();
    const commitShort = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 800,
    }).trim();
    if (commitShort && commitFull) {
      return { commitShort, commitFull };
    }
  } catch {
    // Fallback below when git binary or .git metadata is unavailable
  }
  return { commitShort: 'unknown', commitFull: 'unknown' };
}

function computeFileHash8(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    if (
      cachedOcHashState &&
      cachedOcHashState.filePath === filePath &&
      cachedOcHashState.mtimeMs === stat.mtimeMs
    ) {
      return cachedOcHashState.hash;
    }
    const raw = fs.readFileSync(filePath);
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 8);
    cachedOcHashState = { filePath, mtimeMs: stat.mtimeMs, hash };
    return hash;
  } catch {
    return null;
  }
}

export function resolveBuildInfo(options?: ResolveBuildInfoOptions): BuildInfo {
  const buildInfoPath = options?.buildInfoPath ?? DEFAULT_BUILD_INFO_PATH;
  const ocPresetsPath = options?.ocPresetsPath ?? DEFAULT_OC_PRESETS_PATH;
  const repoDir = options?.repoDir ?? PROJECT_ROOT;
  const isDefaultPaths = !options;

  if (isDefaultPaths && cachedCoreBuildInfo) {
    return {
      ...cachedCoreBuildInfo,
      ocPresetsHash: computeFileHash8(ocPresetsPath),
    };
  }

  let commitShort = '';
  let commitFull = '';
  let builtAt = '';

  try {
    if (fs.existsSync(buildInfoPath)) {
      const parsed = JSON.parse(fs.readFileSync(buildInfoPath, 'utf-8')) as RawBuildInfoJson;
      if (typeof parsed.commitShort === 'string' && parsed.commitShort.trim()) {
        commitShort = parsed.commitShort.trim();
      }
      if (typeof parsed.commitFull === 'string' && parsed.commitFull.trim()) {
        commitFull = parsed.commitFull.trim();
      }
      if (typeof parsed.builtAt === 'string' && parsed.builtAt.trim()) {
        builtAt = parsed.builtAt.trim();
      }
    }
  } catch {
    // Ignore malformed build-info.json and fall back to git
  }

  if (!commitShort || !commitFull) {
    const git = readGitInfo(repoDir);
    commitShort = commitShort || git.commitShort;
    commitFull = commitFull || git.commitFull;
  }
  if (!builtAt) {
    builtAt = formatNowShanghai();
  }

  const core = { commitShort, commitFull, builtAt };
  if (isDefaultPaths) {
    cachedCoreBuildInfo = core;
  }

  return {
    ...core,
    ocPresetsHash: computeFileHash8(ocPresetsPath),
  };
}

export function getBuildInfo(): BuildInfo {
  return resolveBuildInfo();
}

export function formatBuildBadge(info: BuildInfo = getBuildInfo()): string {
  const ocSuffix = info.ocPresetsHash ? ` ｜ OC包: ${info.ocPresetsHash}` : '';
  return `Commit: ${info.commitShort} ｜ 构建: ${info.builtAt}${ocSuffix}`;
}
