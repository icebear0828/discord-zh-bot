# zh-discord-bot

Native Chinese multipurpose Discord community bot (TypeScript + `discord.js` v14 + `better-sqlite3` WAL).

## Security Redline (Public Repository)

This repository pushes to a **public** GitHub remote. NEVER commit or hardcode `.env`, `DISCORD_TOKEN`, API/Gateway keys or URLs, private `data/ai-packs/oc-presets.json`, server IPs, SSH ports, or SSH host aliases in tracked files or commit messages.

## Development & Verification

```bash
pnpm run typecheck
pnpm run lint
pnpm test
pnpm run build
```

## Production Release Gate (Mandatory)

Local edits do **NOT** affect the live Discord bot until shipped and verified on the production host.

1. Configure your local SSH host alias once (stored only in `.git/config`, never committed):
   ```bash
   git config deploy.sshHost <your-ssh-alias>
   git config core.hooksPath .githooks
   ```
2. Commit your changes on `main`, then run the single atomic release command:
   ```bash
   pnpm run ship
   ```
   `pnpm run ship` runs `typecheck + lint + test + build`, pushes `main` to GitHub, syncs gitignored `data/ai-packs/{oc-presets.json,input-sanitizer.json}`, installs frozen dependencies and builds `dist/build-info.json` on the server, restarts `zh-discord-bot.service` (and enabled companion services), and verifies `REMOTE_SHA === LOCAL_SHA` + `STATUS=active` + `REMOTE_OC_HASH`.
3. Pushing directly via `git push origin main` also triggers `.githooks/pre-push` -> `scripts/auto-deploy-after-push.sh` (logs in `.git/auto-deploy.log`).
4. In Discord, `/菜单 → ⚙️ 管理后台总览` and `📊 运行监控与日志` display the live `Commit` SHA and `OC包` hash for instant verification.
