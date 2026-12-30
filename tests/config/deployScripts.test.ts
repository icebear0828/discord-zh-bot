import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

describe('deployment automation & git hook guardrails', () => {
  it('wires build-info, ship, and prepare scripts in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.build).toContain('scripts/write-build-info.mjs');
    expect(pkg.scripts?.ship).toBe('bash scripts/ship.sh');
    expect(pkg.scripts?.prepare).toContain('core.hooksPath .githooks');
  });

  it('keeps ship scripts and pre-push hook executable, syntax-valid, and free of hardcoded secrets/IPs/SSH aliases', () => {
    const scripts = [
      'scripts/ship.sh',
      'scripts/auto-deploy-after-push.sh',
      '.githooks/pre-push',
    ];

    for (const rel of scripts) {
      const abs = path.join(ROOT, rel);
      const stat = fs.statSync(abs);
      expect(stat.mode & 0o111, `${rel} must be executable`).toBeGreaterThan(0);

      execFileSync('bash', ['-n', abs], { stdio: 'pipe' });

      const content = fs.readFileSync(abs, 'utf-8');
      expect(content).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
      expect(content).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
      expect(content).not.toMatch(/:-dmit\b/);
    }
  });

  it('guards data/ai-packs/oc-poses.json against git tracking, dynamically syncs presets with remote history archival, and verifies hashes in ship.sh', () => {
    const shipContent = fs.readFileSync(path.join(ROOT, 'scripts/ship.sh'), 'utf-8');
    const prePushContent = fs.readFileSync(path.join(ROOT, '.githooks/pre-push'), 'utf-8');

    expect(shipContent).toContain('TRACKED_FORBIDDEN');
    expect(shipContent).toContain('data/ai-packs/oc-poses.json');
    expect(shipContent).toContain(
      'for pack_file in oc-presets.json oc-poses.json input-sanitizer.json cards/baimaoji-sister.json; do',
    );
    expect(shipContent).toContain("find data/ai-packs/presets -maxdepth 1 -type f -name '*.json'");
    expect(shipContent).toContain('.history/presets');
    expect(shipContent).not.toContain("TMP='\\${DEST}.tmp'");
    expect(shipContent).toContain('[[ \\"\\$TS_MS\\" =~ ^[0-9]+$ ]]');
    expect(shipContent).toContain('LOCAL_PRESET_FILES=()');
    expect(shipContent).toContain('for preset_base in "${LOCAL_PRESET_FILES[@]}"; do');
    expect(shipContent).toContain('ssh -n "$DEPLOY_SSH_HOST"');
    expect(shipContent).toContain('LOCAL_POSES_HASH');
    expect(shipContent).toContain('REMOTE_POSES_HASH');
    expect(shipContent).toContain('LOCAL_PRESETS_HASH');
    expect(shipContent).toContain('REMOTE_PRESETS_HASH');
    expect(shipContent).toContain('LOCAL_SANITIZER_HASH');
    expect(shipContent).toContain('REMOTE_SANITIZER_HASH');

    expect(prePushContent).toContain('TRACKED_FORBIDDEN');
    expect(prePushContent).toContain('data/ai-packs/oc-poses.json');
    expect(prePushContent).toContain('data/ai-packs/oc-presets.json');
  });

  it('guards data/voice-chat.json against git tracking, syncs/verifies its hash, and checks zh-stt.service in ship.sh', () => {
    const shipContent = fs.readFileSync(path.join(ROOT, 'scripts/ship.sh'), 'utf-8');
    const prePushContent = fs.readFileSync(path.join(ROOT, '.githooks/pre-push'), 'utf-8');

    expect(shipContent).toContain('data/voice-chat.json');
    expect(shipContent).toContain('LOCAL_VOICE_HASH');
    expect(shipContent).toContain('REMOTE_VOICE_HASH');
    expect(shipContent).toContain('zh-stt.service');
    expect(prePushContent).toContain('data/voice-chat.json');
  });

  it('supports non-root sudo SSH hosts and SSH ControlMaster multiplexing in ship.sh', () => {
    const shipContent = fs.readFileSync(path.join(ROOT, 'scripts/ship.sh'), 'utf-8');

    expect(shipContent).toContain('ControlMaster=auto');
    expect(shipContent).toContain('ControlPath=');
    expect(shipContent).toContain('trap cleanup_ship_mux EXIT');
    expect(shipContent).toContain('run_as_app()');
    expect(shipContent).toContain('run_priv()');
    expect(shipContent).toContain('sudo "$@"');
    expect(shipContent).toContain('run_priv systemctl restart');
    expect(shipContent).toContain('run_priv journalctl');
  });

  it('keeps setup-stt-service.sh executable, syntax-valid, and streaming int8-only extraction via staging dir', () => {
    const abs = path.join(ROOT, 'scripts/setup-stt-service.sh');
    const stat = fs.statSync(abs);
    expect(stat.mode & 0o111).toBeGreaterThan(0);

    execFileSync('bash', ['-n', abs], { stdio: 'pipe' });

    const content = fs.readFileSync(abs, 'utf-8');
    expect(content).toContain("--exclude='*/model.onnx'");
    expect(content).toContain('.staging-$$');
    expect(content).toContain('mv "${STAGED_MODEL_DIR}" "${MODEL_DIR}"');
  });
});
