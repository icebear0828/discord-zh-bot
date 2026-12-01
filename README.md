# 原生中文轻量 Discord 多功能社群 Bot

零 Docker、零外置数据库（单进程 TypeScript ESM + `discord.js` v14 + SQLite WAL 单文件 `data/bot.db`），内置 **33 个斜杠指令**、**15 大可开关模块**与 **51 张 SQLite 数据表**，完整支持 Discord 客户端原生中文本地化、AI 预设/角色卡群聊与 OC 自拍、NovelAI V5/V4.5 独立绘图工作台、西幻 RPG 2.0、信用借贷及多实例伴生守护。

> 📘 完整系统分层、交互树、`customId` 路由与数据库说明请查看：**[架构与运维文档 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)**

---

## 核心功能亮点

- **🤖 AI 群聊陪聊与 OC 自设拍照（`ai` 模块）**：
  - **预设与角色卡解耦热加载**：`data/ai-packs/{presets,cards}/` 支持导入 SillyTavern 预设与 V2/V3 角色卡（含蓝绿灯世界书、局部正则、`@D0` 深度注入、`<think>` CoT 剥离、多模态识图与频道级独立沙盒覆盖）。
  - **三级长期记忆与输入软化**：支持 `guild` / `channel` / `user` 三级记忆、出场人物关系档案、外置可热更输入软化词包（`input-sanitizer.json`）及按日切分的本地 JSONL 对话归档（`AI_CHAT_ARCHIVE_DIR`）。
  - **OC 自设拍照与每日 OOTD**：聊图解耦架构，支持 `portrait` / `upper` / `lower` / `full` 智能四档取景、三模式衣柜轮换（`ootd` / `ootd_nsfw` / `ootd_all` + 单套锁定）、301 组分级姿势库、指定频道剧情自动跟图，以及同频道多 Bot 实例上下文防串台隔离与角色卡 OC 亲和绑定。
- **🎨 独立 AI 绘图与垫图工作台（`imageGen` 模块）**：
  - 与群聊及星币经济完全解耦，提供 `/画图`（`/draw`）与 `/改图`（`/img2img`）可视化工作台，支持 NovelAI V5 / V4.5 一键切换、8 项精选画风预设、多角色坐标/网格提示词、`1~5` 张串行防风控批量出图、比例重绘与一键细节精修。
- **🗡️ 西幻冒险 RPG 2.0（`/冒险` · `rpg` 模块）**：
  - 十阶境界突破（支持公开渡劫护法/喝倒彩互动）、真回合制战斗引擎、装备词条重铸、无尽深渊爬塔、天梯切磋与组队团本 Boss 讨伐。
- **💳 信用评分与借贷体系（`creditLoan` 模块）**：
  - `/信用`、`/贷款`、`/卖屁股` 联动银行与高利贷追缴机制，动态信用分决定授信额度与利率。
- **🎛️ 一站式可视化 `/菜单`（`/menu`）控制面板**：
  - **个人面板（默认）**：Ephemeral 仅自己可见、就地刷新不刷屏，直达独立游玩、西幻冒险、多人博弈、吃瓜事件、关系宠物、银行保险柜、信用借贷、商店、背包、名片、`🎭 自助领身份组`、排行榜及管理员 `⚙️ 管理后台`（覆盖全部 **15 大功能模块**独立开关、AI 预设/角色卡/自拍管理、生图后台与运行监控日志）。
  - **永久大厅入口（`/菜单 模式:lobby`）**：管理员可在频道发送永久大厅卡片，群友点击按钮即可唤醒个人面板。
- **💣 多人整蛊、决斗竞技与吃瓜世界事件（`socialGames` / `worldEvents` 模块）**：
  - **黑市道具 & 悬赏通缉 & 决斗场（`/决斗`）**：捕兽夹、万能撬锁、防盗保险、衰神符、改昵称卡；骰子/猜拳 Bo5 押注决斗与败者头衔惩罚。
  - **俄罗斯轮盘、数字炸弹、吃瓜开盘、天降宝箱 & 世界 Boss**：活跃发言自动刷出世界宝箱与世界 Boss，协同讨伐按伤害占比瓜分奖池 + 尾刀 MVP 暴击大奖。
- **💞 结婚 / 结拜 CP & 🐾 盲盒宠物斗兽场（`petsAndCp` 模块）**：
  - 1v1 求婚与多人结拜每日打卡涨亲密度；20 种 N/R/SR/SSR 宠物养成与公开回合制斗兽场押注对战。
- **🏦 银行保险柜、等级热度与社群运维套件**：
  - 口袋现金与免疫打劫的银行存款 + 每日利息；三次经验曲线 + 活跃连击热度倍率 + 语音挂机经验 + 独立成长数值；欢迎/离开模板、私密工单、定时抽奖、邀请追踪与自助身份组面板。
- **🔀 单仓多实例伴生守护（`ENV_FILE`）**：
  - 支持通过环境变量 `ENV_FILE=/path/to/.env.companion` 在同一代码目录运行多个独立 Bot 实例（各自独立 `DISCORD_TOKEN`、`DB_PATH`、`LLM_MODEL`、`AI_CHAT_ARCHIVE_DIR`、角色卡与专属 OC 立绘），`pnpm run ship` 自动同步重启主服务与所有已启用的 `zh-discord-bot-*.service` 伴生服务。

---

## 全部 33 个斜杠指令一览

| 模块 | 指令（英文 / 中文） |
| --- | --- |
| **通用与总控** | `/menu`（`/菜单` · 繁 `/選單`）、`/help`（`/帮助`）、`/config`（`/设置`） |
| **AI 陪聊与绘图** | `/ai`（对话管理/记忆/正则/人设）、`/draw`（`/画图`）、`/img2img`（`/改图`） |
| **等级与排行** | `/rank`（`/等级`）、`/leaderboard`（`/排行榜`）、`/level-admin`（`/等级管理`） |
| **经济与博弈** | `/balance`（`/钱包`）、`/daily`（`/签到`）、`/work`（`/打工`）、`/rob`（`/打劫`）、`/pay`（`/转账`）、`/dice`（`/猜大小`）、`/slots`（`/老虎机`）、`/blackjack`（`/二十一点`）、`/duel`（`/决斗`）、`/shop`（`/商店`）、`/inventory`（`/背包`） |
| **信用与借贷** | `/信用`、`/贷款`、`/卖屁股` |
| **娱乐与西幻 RPG** | `/fortune`（`/运势`）、`/interact`（`/互动`）、`/title`（`/称号`）、`/冒险` |
| **社群运维工具** | `/welcome-config`（`/欢迎设置`）、`/ticket-config`（`/工单设置`）、`/ticket`（`/工单`）、`/giveaway`（`/抽奖`）、`/invites`（`/邀请`）、`/role-panel`（`/身份组面板`） |

---

## 第一步：创建并配置 Discord Bot（Developer Portal）

1. 打开 [Discord Developer Portal](https://discord.com/developers/applications) 新建应用并进入 **Bot（机器人）** 页面：
   - 点击 **Reset Token** 获取 `DISCORD_TOKEN`（妥善保管，切勿提交到仓库）。
   - 在 **Public Bot（公开机器人）** 下，**关闭第 2 个开关 `Requires OAuth2 Code Grant`**（避免邀请进服时报错 `Integration requires code grant`）。
   - 打开全部 3 个 **Privileged Gateway Intents**：
     - `Presence Intent`
     - `Server Members Intent`（欢迎消息、自动身份组、工单/抽奖身份组校验必需）
     - `Message Content Intent`（聊天经验与群聊 AI 上下文必需）
2. 进入 **OAuth2 → URL Generator**：
   - Scopes 勾选 `bot`、`applications.commands`
   - Bot Permissions 勾选：`Manage Roles`、`Manage Channels`、`Manage Guild`（用于邀请追踪）、`Send Messages`、`Embed Links`、`Attach Files`、`Read Message History`、`View Channels`
   - 复制生成的 URL 将 Bot 邀请进你的服务器。
   - ⚠️ 在服务器设置 → **身份组** 中，务必把 Bot 自己的身份组拖动到需要发放的奖励/商店/自选身份组**上方**。

---

## 第二步：安装、测试与注册斜杠指令

```bash
cp .env.example .env
# 编辑 .env 填入 DISCORD_TOKEN、DISCORD_CLIENT_ID 及可选 LLM_* / IMAGE_* 网关参数
# 可选填 DISCORD_GUILD_ID 实现公会级秒级同步；留空则全局注册

pnpm install
pnpm run typecheck
pnpm run lint
pnpm test
pnpm run build
pnpm run deploy-commands
```

连通性与端到端校验命令：

```bash
pnpm run e2e         # Discord REST 连通校验（连续 3 次）
pnpm run e2e:llm     # LLM 网关全链路校验（预设 / 角色卡 / @D0 / 识图）
pnpm run e2e:image   # 独立生图真实 E2E 校验
pnpm run e2e:selfie  # 群聊 OC 自设拍照全链路 E2E 校验
```

---

## 第三步：生产环境部署与一键发布

### 方式 A：systemd 服务 + `pnpm run ship` 原子发布（推荐）

首次在 VPS `/opt/zh-discord-bot` 部署并启用服务：

```bash
pnpm install
pnpm run build
pnpm run deploy-commands
sudo cp deploy/discord-bot.service /etc/systemd/system/zh-discord-bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now zh-discord-bot
```

在本地开发机配置一次 SSH Host 别名（仅存于本地 `.git/config`，不入库），后续每次提交代码后直接运行原子发布流水线：

```bash
git config deploy.sshHost <your-ssh-alias>
git config core.hooksPath .githooks

# 自动串行执行：红线检查 -> typecheck/lint/test/build -> git push -> 同步私有词包 -> 远端构建 -> 重启主服务与伴生服务 -> 校验线上 SHA 与运行状态
pnpm run ship
```

如需在同一台机器挂载第二个伴生 Bot 实例（如对比不同模型或独立角色），只需创建 `/opt/zh-discord-bot/.env.<name>`（指定独立 `DISCORD_TOKEN`、`DB_PATH`、`AI_CHAT_ARCHIVE_DIR`、`LLM_MODEL`）并新增 `zh-discord-bot-<name>.service` 设置 `Environment=ENV_FILE=/opt/zh-discord-bot/.env.<name>`。

### 方式 B：PM2 守护

```bash
npm install -g pm2
pnpm run build
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

---

## 数据备份

所有配置与玩家数据保存在 `data/bot.db`（开启了 SQLite `WAL` 模式），AI 预设与角色卡保存在 `data/ai-packs/`。热备时推荐使用 `sqlite3 data/bot.db ".backup '/path/to/backup/bot.db'"` 或 `better-sqlite3` `db.backup(...)` 导出原子一致性快照，切勿将 `.env*`、`*.db` 或私有 `oc-presets.json` 提交至公开仓库。
