import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatBuildBadge, resolveBuildInfo } from '../../src/config/buildInfo.js';

describe('buildInfo version fingerprint', () => {
  it('reads build-info.json when present and computes live 8-char sha256 of oc-presets.json', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-build-info-'));
    try {
      const buildInfoPath = path.join(tmp, 'build-info.json');
      const ocPresetsPath = path.join(tmp, 'oc-presets.json');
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

      const info = resolveBuildInfo({ buildInfoPath, ocPresetsPath, repoDir: tmp });
      expect(info.commitShort).toBe('97115a6');
      expect(info.builtAt).toBe('2026-11-29 10:15');
      expect(info.ocPresetsHash).toMatch(/^[0-9a-f]{8}$/);
      expect(formatBuildBadge(info)).toContain('Commit: 97115a6');
      expect(formatBuildBadge(info)).toContain(`OC包: ${info.ocPresetsHash}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('falls back cleanly to git rev-parse when build-info.json is absent', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-build-fallback-'));
    try {
      const info = resolveBuildInfo({
        buildInfoPath: path.join(tmp, 'missing.json'),
        ocPresetsPath: path.join(tmp, 'missing-oc.json'),
        repoDir: process.cwd(),
      });
      expect(info.commitShort).toMatch(/^[0-9a-f]{7,12}$/);
      expect(info.ocPresetsHash).toBeNull();
      expect(formatBuildBadge(info)).toContain(`Commit: ${info.commitShort}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
