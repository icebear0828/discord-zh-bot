import fs from 'node:fs';
import path from 'node:path';
import { loadOcPosesFromDisk, type OcPosePreset } from '../../ocPoseCatalog.js';
import { isRecord, type AiOcProfile } from './selfieTypesAndDefaults.js';
import {
  sanitizeExternalOcProfile,
  sanitizeExternalPosePreset,
} from './selfieExternalSanitizer.js';

export function listBuiltinOcPoses(): readonly OcPosePreset[] {
  return loadOcPosesFromDisk();
}

interface FileStatMeta {
  mtimeMs: number;
  size: number;
}

function readFileStatMeta(targetPath: string): FileStatMeta | null {
  try {
    const stat = fs.statSync(targetPath);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

function sameStatMeta(a: FileStatMeta | null, b: FileStatMeta | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

/**
 * Loads private OC preset profiles and pose catalogs from gitignored JSON packs
 * (`oc-presets.json` + sibling `oc-poses.json`) with mtime-based hot reload.
 */
export class AiOcPresetStore {
  private readonly siblingPosesPath: string;
  private cache: {
    presetsStat: FileStatMeta | null;
    posesStat: FileStatMeta | null;
    profiles: AiOcProfile[];
    mergedPoses: OcPosePreset[];
  } | null = null;

  constructor(private readonly filePath: string) {
    this.siblingPosesPath = path.join(path.dirname(filePath), 'oc-poses.json');
  }

  getFilePath(): string {
    return this.filePath;
  }

  private reloadIfNeeded(): { profiles: AiOcProfile[]; mergedPoses: OcPosePreset[] } {
    const presetsStat = readFileStatMeta(this.filePath);
    const posesStat = readFileStatMeta(this.siblingPosesPath);

    if (
      this.cache &&
      sameStatMeta(this.cache.presetsStat, presetsStat) &&
      sameStatMeta(this.cache.posesStat, posesStat)
    ) {
      return this.cache;
    }

    const profiles: AiOcProfile[] = [];
    const customPoses: OcPosePreset[] = [];

    if (presetsStat !== null) {
      try {
        const rawText = fs.readFileSync(this.filePath, 'utf8');
        const parsed: unknown = JSON.parse(rawText);
        const listRaw: unknown[] = Array.isArray(parsed)
          ? parsed
          : isRecord(parsed) && Array.isArray(parsed['profiles'])
            ? (parsed['profiles'] as unknown[])
            : [];
        const posesRaw: unknown[] =
          isRecord(parsed) && Array.isArray(parsed['poses']) ? (parsed['poses'] as unknown[]) : [];

        const seenIds = new Set<string>();
        for (const item of listRaw) {
          const sanitized = sanitizeExternalOcProfile(item);
          if (!sanitized || seenIds.has(sanitized.id)) continue;
          seenIds.add(sanitized.id);
          profiles.push(sanitized);
        }

        const seenPoseIds = new Set<string>();
        for (const item of posesRaw) {
          const pose = sanitizeExternalPosePreset(item);
          if (!pose || seenPoseIds.has(pose.id)) continue;
          seenPoseIds.add(pose.id);
          customPoses.push(pose);
        }
      } catch {
        // Malformed oc-presets.json degrades gracefully to empty profiles & base poses
      }
    }

    const basePoses = loadOcPosesFromDisk(this.siblingPosesPath);
    let mergedPoses: OcPosePreset[];
    if (customPoses.length === 0) {
      mergedPoses = [...basePoses];
    } else {
      const customMap = new Map(customPoses.map((p) => [p.id, p]));
      const baseIds = new Set(basePoses.map((p) => p.id));
      mergedPoses = basePoses.map((p) => customMap.get(p.id) ?? p);
      for (const cp of customPoses) {
        if (!baseIds.has(cp.id)) {
          mergedPoses.push(cp);
        }
      }
    }

    this.cache = { presetsStat, posesStat, profiles, mergedPoses };
    return this.cache;
  }

  listProfiles(): AiOcProfile[] {
    return [...this.reloadIfNeeded().profiles];
  }

  listPoses(): OcPosePreset[] {
    return [...this.reloadIfNeeded().mergedPoses];
  }

  getProfile(id: string): AiOcProfile | undefined {
    const trimmed = id.trim();
    if (!trimmed) return undefined;
    return this.listProfiles().find((p) => p.id === trimmed);
  }
}
