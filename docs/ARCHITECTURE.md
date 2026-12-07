# 原生中文 Discord 多功能社群 Bot — 技术架构与运维文档

> 本文档面向项目维护者与二次开发者，基于当前代码库真实实现编写，涵盖分层架构、模块化子目录布局、全部 **20 个斜杠指令**、**14 个模块开关 (`ModuleKey`)**、**17 个 Repository**、**18 个领域 Service**、**42 张活跃 SQLite 数据表**、交互前缀路由、后台调度器、E2E 校验脚本（`scripts/e2e/`）以及 systemd + `pnpm run ship` 生产发布流程。

---

## 1. 技术栈与工程规范

| 维度 | 选型与配置 | 说明 |
| --- | --- | --- |
| 运行时 | Node.js（ES2022 / `NodeNext` ESM） | 源码与脚本相对 `import` 统一使用 `.js` 扩展名 |
| 语言与编译 | TypeScript `^5.8.3` | `strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`；`dist/` 仅编译 `src/` |
| 代码规范 | ESLint `^9.26.0` + `typescript-eslint` | `eslint src tests scripts`；`@typescript-eslint/no-explicit-any: "error"`，**严格零 `any`** |
| Discord SDK | `discord.js` `^14.19.3` + `@discordjs/voice` `^0.19.2` | Slash Commands、Embed、Button/Select/Modal，及语音 DAVE E2EE（`@snazzah/davey` + `@noble/ciphers` + 系统 `ffmpeg` OggOpus） |
| 数据库 | `better-sqlite3` `^11.10.0` | 单进程嵌入式 SQLite（生产文件库启用 `WAL` 与 `foreign_keys = ON`，`user_version = 2`） |
| 测试与脚本 | `vitest` `^3.1.3` + `tsx` | 单测使用 `:memory:` / 临时目录隔离；E2E 校验脚本统一位于 `scripts/e2e/` |
| 环境配置 | `dotenv` `^16.5.0` | `src/config/env.ts` 支持 `ENV_FILE` 多实例覆盖与集中参数校验 |

---

## 2. 分层架构与模块化目录布局

项目采用单向分层设计，业务逻辑全部封装在 `services/` 与 `db/repositories/` 中，可在无 Discord Gateway 环境下由单元测试完整覆盖：

```mermaid
flowchart LR
  GW["Discord Gateway / Events<br/>src/events/* & timers/*"] --> CMD["Commands 斜杠指令<br/>src/commands/**"]
  GW --> RTR["Interaction Router 路由<br/>src/interactions/router.ts"]
  RTR --> HND["Interaction Handlers<br/>src/interactions/**"]
  CMD --> UI["UI 构建层<br/>src/ui/**"]
  HND --> UI
  CMD --> SVC["Domain Services<br/>src/services/**"]
  HND --> SVC
  SVC --> REPO["SQLite Repositories<br/>src/db/repositories/**"]
  REPO --> DB[("SQLite WAL<br/>data/bot.db")]
```

### 核心目录职责

- **`src/core/`**：`context.ts` 定义全局共享容器 `AppContext`（承载 `db`、`timezone`、17 个 `repos`、18 个 `services`）与 `CommandDefinition`。
- **`src/config/`**：
  - `env.ts`：`parseEnv()` / `loadEnv()` 解析 Discord、数据库、时区、LLM 网关、独立生图网关、语音点歌（`BILI_COOKIE` / `FFMPEG_PATH`）与对话归档参数，支持 `ENV_FILE` 伴生多实例隔离。
  - `defaults.ts`：定义全部 **14 个 `ModuleKey`**（`ModuleToggles`）与各业务域默认配置。
  - `economyConstants.ts`：经济上限、抢劫倍率、赌注上限、冷却与保留时长常量。
  - `buildInfo.ts`：读取构建期由 `scripts/write-build-info.mjs` 生成的 `dist/build-info.json` 展示线上版本标识。
- **`src/db/`**：
  - `database.ts`：`createDatabase(dbPath)` 创建父目录、打开连接、启用 `WAL`（非内存库）与 `foreign_keys = ON`，并调用 `initSchema(db)`。
  - `schema.ts` & `migrations.ts`：声明核心表、调用全部领域 Schema 初始化器，并基于 `PRAGMA user_version`（当前 `LATEST_SCHEMA_VERSION = 2`）执行幂等列补齐、约束升级与历史数据兼容迁移。
  - `repositories/`：**17 个 Repository**，复杂域按子目录拆分：`creditLoan/`、`duel/`、`rpg/`。
- **`src/services/`**：
  - **18 个领域服务实例**（外加纯函数/规则/客户端/包管理支撑模块），大型服务按业务域拆分至子目录：`ai/`（含 `ai/packs/`、`ai/selfie/`）、`image/`（含 `image/prompt/`）、`music/`（B站 WBI/DASH 直连客户端、自然语言意图解析、FFmpeg 384K OggOpus 管道与 `MusicService`）、`rpg/`（含 `rpg/combat/`）、`economy/`、`shop/`、`creditLoan/`、`chaos/`、`multiplayer/`、`socialPet/`、`worldEvent/`。
  - 读多写少的跨模块榜单查询独立为 `LeaderboardQueryService`（与 `LevelingService` 解耦）；称号授予/佩戴/卸下统一收口至 `TitleService`。
  - 涉及资金与跨表状态流转的操作统一在 `db.transaction(...)()` 内原子执行。
- **`src/interactions/`**：
  - `router.ts`：统一路由全部交互类型（Command / Button / StringSelect / UserSelect / RoleSelect / ChannelSelect / Modal），记录耗时与错误遥测至 `interaction_logs`，并做友好错误码翻译（`50013` / `50001` / `10008` / `50027` / `10062` / `50035`）。
  - `menuHelpers.ts`：统一 Actor 解析、管理员/超管鉴权、参数解析、Modal 回写与公开广播工具。
  - 模块化处理器子目录：`menu/`（含 `menu/handlers/` 与 `menu/subRouter.ts`）、`sharedActions/`、`configMenu/`、`gamesMenu/`、`aiMenu/`、`image/`、`rpg/`，及各领域 `*Handler.ts`（`router.ts` 与 `menuHandler.ts` 直接分发至具体子模块，无外层空转发 Barrel）。
- **`src/ui/`**：`embeds.ts`、`localization.ts`、`menuShared.ts`、`soloFormatters.ts` 与各业务视图构建器，大型视图拆分于 `ui/menu/`、`ui/adminConfig/` 与 `ui/rpg/`。
- **`src/commands/`**：`registry.ts` 汇总全部 **20 个斜杠指令**（高频/带参/管理直达，其余单人与面板玩法统一收纳于 `/菜单`），`guards.ts` 提供公会/模块/管理员鉴权守卫；子命令密集域拆分为 `commands/ai/subcommands/`、`commands/economy/shop/` 与 `commands/music/`。
- **`src/events/`**：`ready.ts`、`messageCreate.ts`（含 `chatMusicHandler.ts` `@机器人` 聊天点歌前置拦截）、`voiceStateUpdate.ts`（语音频道无人/被踢自动清理）、`guildMemberAdd.ts`、`guildMemberRemove.ts`、`inviteEvents.ts`、`interactionCreate.ts`，后台定时任务与升级通知拆分为 `events/timers/`。
- **`scripts/`**：
  - `scripts/e2e/`：真实外部联调校验脚本（`e2e-check.ts`、`e2e-llm.ts`、`e2e-image.ts`、`e2e-img2img.ts`、`e2e-selfie.ts`、`e2e-music.ts` 及共用 PNG 断言模块 `pngAssert.ts`），不编入 `dist/`。
  - `scripts/write-build-info.mjs`、`scripts/ship.sh`、`scripts/auto-deploy-after-push.sh`：构建信息写入与生产原子发布脚本。

---

## 3. 20 个斜杠指令与 14 大模块开关

### 3.1 全部 20 个斜杠指令（`src/commands/registry.ts`）

| 分组 | 数量 | 指令清单（英文 / 中文） |
| --- | --- | --- |
| **通用与总控** | 3 | `/help`（`/帮助`）、`/menu`（`/菜单` · 繁 `/選單`）、`/config`（`/设置`） |
| **等级与排行** | 3 | `/rank`（`/等级`）、`/leaderboard`（`/排行榜`）、`/level-admin`（`/等级管理`） |
| **高频经济、博弈与背包** | 5 | `/rob`（`/打劫`）、`/slots`（`/老虎机`）、`/duel`（`/决斗`：骰子 + 1v1 轮盘）、`/shop`（`/商店`）、`/inventory`（`/背包`：道具 + 称号佩戴/卸下/授予） |
| **信用与整活** | 2 | `/信用`、`/卖屁股` |
| **社群运维工具** | 3 | `/welcome-config`（`/欢迎设置`）、`/giveaway`（`/抽奖`）、`/invites`（`/邀请`） |
| **AI 陪聊与独立生图** | 3 | `/ai`、`/draw`（`/画图`）、`/img2img`（`/改图`） |
| **语音点歌** | 1 | `/music`（`/点歌` · 繁 `/點歌`：播放/搜索/当前/队列/切歌/暂停/循环/停止） |

> 其余日常与可视化玩法（签到、打工、钱包、转账、银行借贷、猜大小、二十一点、每日运势、群友互动、西幻 RPG 秘境、多人轮盘/炸弹/黑市道具/悬赏/宝箱 Boss/CP 宠物）均收纳在交互式 **`/菜单`** 中。

### 3.2 全部 14 个模块开关（`ModuleKey` in `src/config/defaults.ts`）

| # | `ModuleKey` | 模块说明 |
| --- | --- | --- |
| 1 | `leveling` | 聊天/语音经验、热度连击、等级奖励身份组、独立成长数值与名片 |
| 2 | `economy` | 签到、打工、钱包/银行/利息、打劫、转账、老虎机/猜大小/二十一点、决斗、红包、商店背包 |
| 3 | `fun` | 每日运势（按经济比例缩放并受老赖强扣约束）、群友互动动作 |
| 4 | `welcome` | 入群欢迎卡片、自动身份组与离群提示 |
| 5 | `giveaways` | 门槛定时抽奖、参与/退出、自动开奖与重抽 |
| 6 | `invites` | 邀请码缓存与归因统计 |
| 7 | `socialGames` | 黑市攻防道具、悬赏通缉、统一 1v1 / 多人俄罗斯轮盘（1~3 发实弹）、数字炸弹 |
| 8 | `worldEvents` | 天降宝箱与世界 Boss 协同讨伐 |
| 9 | `petsAndCp` | 结婚/结拜 CP 打卡亲密榜、盲盒宠物养成与斗兽场 PVP |
| 10 | `ai` | AI 群聊陪聊、预设/角色卡热加载、三级记忆、正则与 OC 自设拍照（323 组姿势库） |
| 11 | `imageGen` | NovelAI V5/V4.5 独立文生图与垫图重绘工作台 |
| 12 | `creditLoan` | 信用评分、授信借贷、逾期扣押与高利贷催收 |
| 13 | `rpg` | 西幻冒险 RPG 2.0（十阶渡劫、词条装备、深渊爬塔、天梯与组队团本） |
| 14 | `music` | B站直连语音点歌、384K 自适应 Opus 推流、交互播放面板与 `@机器人` 聊天点歌 |

---

## 4. 交互前缀路由与后台定时器

### 4.1 交互路由前缀（`src/interactions/router.ts`）

| 前缀 | 交互类型 | 职责范围 |
| --- | --- | --- |
| `menu` | Button / StringSelect / UserSelect / RoleSelect / ChannelSelect / Modal | `/菜单` 个人主面板、玩法中心与管理后台配置 |
| `img` | Button / StringSelect / Modal | `/画图` 与 `/改图` 独立生图工作台、重绘、精修与管理设置 |
| `cl` | Button / UserSelect / Modal | 信用评价、借贷还款与卖屁股排行交互 |
| `rpg` | Button / StringSelect / UserSelect / Modal | 西幻 RPG 冒险、铁匠铺重铸、公开渡劫、公开切磋与组队团本 |
| `mp` | Button | 公开骰子决斗应战与拼手气红包领取 |
| `ch` | Button / Modal | 统一 1v1 / 多人俄罗斯轮盘与数字炸弹抢猜 |
| `ev` | Button | 天降宝箱与世界 Boss 攻击 |
| `sp` | Button | CP 求婚/结拜仪式与宠物斗兽场应战 |
| `help` | StringSelect | `/帮助` 分类下拉菜单（唯一允许 DM 交互） |
| `giveaway` | Button | 定时抽奖参与/退出 |
| `music` | Button / StringSelect | 语音点歌播放控制（暂停/切歌/循环/队列/停止）与 B站搜歌候选选择 |

### 4.2 后台定时器（`src/events/ready.ts` & `src/events/timers/`）

| 定时器 | 周期 | 职责与隔离策略 |
| --- | --- | --- |
| `voiceTimer` | 60s | 语音频道活跃成员经验结算与升级身份组同步 |
| `giveawayTimer` | 10s | 到期抽奖自动开奖并更新原卡片与公告（防重入锁） |
| `redPacketTimer` | 15s | 过期红包未领余额原子退回（防重入锁） |
| `gamesTimer` | 5s | 统一轮盘/炸弹/宝箱与 Boss/CP 求婚/宠物对战/二十一点/骰子决斗/RPG 公开试炼、切磋与团本的逐项错误隔离结算（防重入锁） |
| `overdueTimer` | 60s | 逾期贷款计息、违约判定与催收通知（防重入锁） |
| `monitorPruneTimer` | 1h | 清理超过保留期（14 天）的 `interaction_logs` 监控日志 |

---

## 5. 数据层：17 个 Repository、18 个 Service 与 42 张活跃 SQLite 表

### 5.1 17 个 Repository 与 42 张活跃表

| # | Repository | `ctx.repos` Key | 活跃数据表（共 42 张） |
| --- | --- | --- | --- |
| 1 | `GuildConfigRepo` | `guildConfig` | `guild_configs` |
| 2 | `ProfileRepo` | `profile` | `member_profiles`, `level_role_rewards` |
| 3 | `ShopRepo` | `shop` | `shop_items`, `user_inventory` |
| 4 | `FunRepo` | `fun` | `fun_fortunes`, `fun_interactions` |
| 5 | `GiveawayRepo` | `giveaway` | `giveaways`, `giveaway_entries` |
| 6 | `InviteRepo` | `invite` | `invite_records` |
| 7 | `RedPacketRepo` | `redPacket` | `red_packets`, `red_packet_claims` |
| 8 | `BlackjackRepo` | `blackjack` | `blackjack_games` |
| 9 | `DuelRepo` | `duel` | `duel_challenges` |
| 10 | `ChaosRepo` | `chaos` | `user_props`, `user_effects`, `bounties`, `roulette_games`, `number_bomb_games` |
| 11 | `WorldEventRepo` | `worldEvent` | `world_events`, `world_event_participants` |
| 12 | `SocialPetRepo` | `socialPet` | `relationships`, `relationship_proposals`, `user_pets`, `pet_battles` |
| 13 | `AiMemoryRepo` | `aiMemory` | `ai_memories`, `ai_channel_resets`, `ai_usage_logs` |
| 14 | `ImageRepo` | `image` | `image_generations`, `image_user_prefs` |
| 15 | `MonitorRepo` | `monitor` | `interaction_logs` |
| 16 | `CreditLoanRepo` | `creditLoan` | `credit_accounts`, `credit_logs`, `credit_reviews`, `loans`, `hustle_stats`, `gambling_stats` |
| 17 | `RpgRepo` | `rpg` | `rpg_characters`, `rpg_items`, `rpg_trials`, `rpg_duels`, `rpg_raids` |

> **向后兼容说明**：历史废弃表（`rpg_runs`、`tickets`、`role_panels`、`role_panel_options`、`predictions`、`prediction_bets`、`rps_duels`、`duel_roulettes`、`nickname_locks`）已停止在新库创建（不执行 `DROP TABLE`），已有生产库中的存量表与旧 `modules_json` 键值均保持无损兼容。所有表结构升级均通过 `CREATE TABLE IF NOT EXISTS` 与 `PRAGMA user_version` + `PRAGMA table_info` 幂等补列执行。

### 5.2 18 个领域 Service（`AppContext.services`）

`leveling`（`LevelingService`）、`leaderboard`（`LeaderboardQueryService`）、`economy`（`EconomyService`）、`blackjack`（`BlackjackManager`）、`shop`（`ShopService`）、`title`（`TitleService`）、`fun`（`FunService`）、`giveaway`（`GiveawayService`）、`invite`（`InviteService`）、`multiplayer`（`MultiplayerService`）、`chaos`（`ChaosService`）、`worldEvent`（`WorldEventService`）、`socialPet`（`SocialPetService`）、`ai`（`AiService`）、`image`（`ImageService`）、`creditLoan`（`CreditLoanService`）、`rpg`（`RpgService`）、`music`（`MusicService`）。

---

## 6. 开发校验、E2E 脚本与生产部署

### 6.1 本地校验命令

```bash
pnpm run typecheck        # tsc --noEmit（校验 src/）
pnpm run lint             # eslint src tests scripts（零 any / 无未使用变量）
pnpm test                 # vitest run 全量单元测试
pnpm run build            # tsc + 生成 dist/build-info.json（不含 dist/scripts/）
pnpm run deploy-commands  # 向 Discord 注册/更新全部 20 个斜杠指令
```

真实外部服务 E2E 脚本位于 `scripts/e2e/`（复用 `scripts/e2e/pngAssert.ts`）：

| 命令 | 脚本路径 | 用途 |
| --- | --- | --- |
| `pnpm run e2e` | `scripts/e2e/e2e-check.ts` | 连续 3 次调用真实 Discord REST API 校验连通性与指令数 |
| `pnpm run e2e:llm` | `scripts/e2e/e2e-llm.ts` | 真实 LLM 网关全链路检查（预设、角色卡、`@D0`、CoT 剥离、多模态识图） |
| `pnpm run e2e:image` | `scripts/e2e/e2e-image.ts` | 独立文生图、批量串行、多角色坐标/独立 UC 与模型切换真实出图校验 |
| `pnpm run e2e:img2img` | `scripts/e2e/e2e-img2img.ts` | 垫图换装、角色分栏垫图与一键 Enhance 精修真实出图校验 |
| `pnpm run e2e:selfie` | `scripts/e2e/e2e-selfie.ts` | 群聊 OC 自设拍照全链路真实 LLM + NAI V5 校验 |
| `pnpm run e2e:music` | `scripts/e2e/e2e-music.ts` | 真实 B站搜歌、自动跳过地区受限/原版优先、DASH 音频流与 384K FFmpeg OggOpus 解码校验 |

### 6.2 生产部署（systemd + `pnpm run ship`）

生产环境统一使用 systemd 守护（模板见 [`deploy/discord-bot.service`](../deploy/discord-bot.service)，配置 `User=c`、`Group=c`、`NODE_OPTIONS=--max-old-space-size=512`、`MemoryMax=1G`、`SyslogIdentifier=zh-discord-bot`）：

```bash
# 首次部署到目标主机 /opt/zh-discord-bot
pnpm install --frozen-lockfile
pnpm run build
pnpm run deploy-commands
sudo cp deploy/discord-bot.service /etc/systemd/system/zh-discord-bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now zh-discord-bot
```

日常变更在本地开发机提交后通过原子发布流水线推送上线（SSH Host 别名仅保存在本地 `.git/config`，严禁写入公开仓库）：

```bash
git config deploy.sshHost <your-ssh-alias>
git config core.hooksPath .githooks

pnpm run ship
```

`scripts/ship.sh` 自动串行完成：敏感文件红线检查 → `typecheck + lint + test + build` → `git push` → 原子同步本地私有词包 → 远端 `git reset --hard` 与重新构建 → 重启主服务及已启用的伴生服务（`zh-discord-bot-*.service`） → 校验远端 Commit SHA 与运行状态。

> **公开仓库安全红线**：严禁将 `.env*`（`.env.example` 除外）、`*.db`、`data/ai-packs/{oc-presets.json,oc-poses.json,input-sanitizer.json}`、`data/ai-chat-archive/*`、Token、API 密钥、服务器真实 IP、SSH 端口或 SSH 别名提交至仓库。
