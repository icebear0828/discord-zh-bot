import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');
const distDir = path.join(rootDir, 'dist');
const outPath = path.join(distDir, 'build-info.json');

function gitOutput(args) {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

const commitFull = gitOutput(['rev-parse', 'HEAD']);
const commitShort = gitOutput(['rev-parse', '--short', 'HEAD']);
const builtAt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
  .format(new Date())
  .slice(0, 16);

fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(
  outPath,
  `${JSON.stringify({ commitShort, commitFull, builtAt }, null, 2)}\n`,
  'utf-8',
);
console.log(`[build-info] ${commitShort} (${builtAt}) -> dist/build-info.json`);
