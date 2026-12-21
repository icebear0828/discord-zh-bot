import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computePresetsDirHash8,
  formatBuildBadge,
  resolveBuildInfo,
} from '../../src/config/buildInfo.js';

describe('buildInfo version fingerprint', () => {
  it('reads build-info.json and computes live 8-char sha256 of oc-presets.json and presets directory manifest', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-build-info-'));
    try {
      const buildInfoPath = path.join(tmp, 'build-info.json');
      const ocPresetsPath = path.join(tmp, 'oc-presets.json');
      const presetsDir = path.join(tmp, 'presets');
      fs.mkdirSync(presetsDir, { recursive: true });
      fs.writeFileSync(
        buildInfoPath,
        JSON.stringify({
          commitShort: '97115a6',
          commitFull: '97115a61234567890abcdef1234567890abcdef1',
          builtAt: '2026-11-29 10:15',
        }),
        'utf-8',
      );
      fs.writeFileSync(ocPresetsPath, '{"presets":[{"id":"baihuji"}]}', 'utf-8');
      fs.writeFileSync(path.join(presetsDir, 'b-preset.json'), '{"id":"b"}\n', 'utf-8');
      fs.writeFileSync(path.join(presetsDir, 'a-preset.json'), '{"id":"a"}\n', 'utf-8');

      const hashA = createHash('sha256').update('{"id":"a"}\n').digest('hex');
      const hashB = createHash('sha256').update('{"id":"b"}\n').digest('hex');
      const expectedPresetsHash = createHash('sha256')
        .update(`a-preset.json:${hashA}\nb-preset.json:${hashB}\n`, 'utf-8')
        .digest('hex')
        .slice(0, 8);

      const info = resolveBuildInfo({ buildInfoPath, ocPresetsPath, presetsDir, repoDir: tmp });
      expect(info.commitShort).toBe('97115a6');
      expect(info.builtAt).toBe('2026-11-29 10:15');
      expect(info.ocPresetsHash).toMatch(/^[0-9a-f]{8}$/);
      expect(info.presetsHash).toBe(expectedPresetsHash);
      expect(formatBuildBadge(info)).toContain('Commit: 97115a6');
      expect(formatBuildBadge(info)).toContain(`OC包: ${info.ocPresetsHash}`);
      expect(formatBuildBadge(info)).toContain(`预设包: ${expectedPresetsHash}`);

      // Updating a preset file invalidates cache and changes presetsHash
      const aPath = path.join(presetsDir, 'a-preset.json');
      fs.writeFileSync(aPath, '{"id":"a","v":2}\n', 'utf-8');
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(aPath, future, future);
      const updatedHash = computePresetsDirHash8(presetsDir);
      expect(updatedHash).toMatch(/^[0-9a-f]{8}$/);
      expect(updatedHash).not.toBe(expectedPresetsHash);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('falls back cleanly to git rev-parse when build-info.json and packs are absent', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-build-fallback-'));
    try {
      const info = resolveBuildInfo({
        buildInfoPath: path.join(tmp, 'missing.json'),
        ocPresetsPath: path.join(tmp, 'missing-oc.json'),
        repoDir: process.cwd(),
      });
      expect(info.commitShort).toMatch(/^[0-9a-f]{7,12}$/);
      expect(info.ocPresetsHash).toBeNull();
      expect(info.presetsHash).toBeNull();
      expect(formatBuildBadge(info)).toContain(`Commit: ${info.commitShort}`);
      expect(formatBuildBadge(info)).not.toContain('预设包');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
