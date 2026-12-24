# 原生中文轻量 Discord 多功能社群 Bot

零 Docker、零外置数据库（单进程 TypeScript ESM + `discord.js` v14 + SQLite WAL 单文件 `data/bot.db`），内置 **21 个斜杠指令**与 **2 个右键菜单指令**、**14 大可开关模块**与 **42 张 SQLite 数据表**，完整支持 Discord 客户端原生中文本地化、AI 预设/角色卡群聊与 OC 自拍、NovelAI V5/V4.5 独立绘图工作台、B站直连 384K 语音点歌、西幻 RPG 2.0、信用借贷及多实例伴生守护。

> 📘 完整系统分层、交互树、`customId` 路由与数据库说明请查看：**[架构与运维文档 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)**

---

## 核心功能亮点

- **🤖 AI 群聊陪聊与 OC 自设拍照（`ai` 模块）**：
  - **预设与角色卡解耦热加载**：`data/ai-packs/{presets,cards}/` 支持导入 SillyTavern 预设与 V2/V3 角色卡（含蓝绿灯世界书、局部正则、`@D0` 深度注入、`<think>` CoT 剥离、多模态识图与频道级独立沙盒覆盖）。
  - **三级长期记忆与输入软化**：支持 `guild` / `channel` / `user` 三级记忆、出场人物关系档案、外置可热更输入软化词包（`input-sanitizer.json`）及按日切分的本地 JSONL 对话归档（`AI_CHAT_ARCHIVE_DIR`）。
  - **OC 自设拍照与每日 OOTD**：聊图解耦架构，支持 `portrait` / `upper` / `lower` / `full` 智能四档取景、三模式衣柜轮换（`ootd` / `ootd_nsfw` / `ootd_all` + 单套锁定）、323 组分级姿势库、指定频道剧情自动跟图，以及同频道多 Bot 实例上下文防串台隔离与角色卡 OC 亲和绑定。
- **🎨 独立 AI 绘图与垫图工作台（`imageGen` 模块）**：
  - 与群聊及星币经济完全解耦，提供 `/画图`（`/draw`）与 `/改图`（`/img2img`）可视化工作台，支持 NovelAI V5 / V4.5 一键切换、8 项精选画风预设、多角色坐标/网格提示词、`1~5` 张串行防风控批量出图、比例重绘与一键细节精修。
- **🎵 B站直连语音点歌台（`music` 模块）**：
  - 零外置 Lavalink，单进程直连 B站官方 Web API（WBI 签名 + 游客预热 / 可选 `BILI_COOKIE` 登录态 + Hi-Res/192K 音频拉流 + 地区受限自动跳过 + 录音室原版单曲优先与「无损」补搜兜底），基于 `@discordjs/voice` + `@snazzah/davey`（DAVE E2EE）+ `ffmpeg` 随语音频道比特率自适应最高 **384K Opus** 推流。
  - 支持 `/点歌`（`/music`）8 大子命令（`播放` / `搜索` / `当前` / `队列` / `切歌` / `暂停` / `循环` / `停止`）、交互式封面按钮卡片，以及聊天频道直接 `@机器人 放首XXX` / `切歌` / `暂停播放` / `别放歌了` 自然语言点歌，内置无人与空闲自动退房。
- **🗡️ 西幻冒险 RPG 2.0（`/菜单` → ⚔️ 西幻冒险 · `rpg` 模块）**：
  - 十阶境界突破（支持公开渡劫护法/喝倒彩互动）、真回合制战斗引擎、装备词条重铸、无尽深渊爬塔、天梯切磋与组队团本 Boss 讨伐。
- **💳 信用评分与借贷体系（`creditLoan` 模块）**：
  - `/信用`、`/卖屁股` 与 `/菜单` 借贷中心联动银行与高利贷追缴机制，动态信用分决定授信额度与利率。
- **🎛️ 一站式可视化 `/菜单`（`/menu`）控制面板**：
  - **个人面板（默认）**：Ephemeral 仅自己可见、就地刷新不刷屏，直达独立游玩、西幻冒险、多人博弈、世界事件、关系宠物、银行保险柜、信用借贷、商店、背包、名片、AI 绘图工作台、排行榜及管理员 `⚙️ 管理后台`（覆盖全部 **14 大功能模块**独立开关、AI 预设/角色卡/自拍管理、生图后台与运行监控日志）。
  - **永久大厅入口（`/菜单 模式:lobby`）**：管理员可在频道发送永久大厅卡片，群友点击按钮即可唤醒个人面板。
- **💣 多人整蛊、决斗竞技与世界事件（`socialGames` / `worldEvents` 模块）**：
  - **黑市道具 & 悬赏通缉 & 决斗大厅（`/决斗`）**：捕兽夹、万能撬锁、防盗保险、衰神符、改昵称卡；3 骰押注决斗与 1v1 / 多人统一俄罗斯轮盘（1~3 发实弹，支持通缉赏金兑付）。
  - **数字炸弹、天降宝箱 & 世界 Boss**：活跃发言自动刷出世界宝箱与世界 Boss，协同讨伐按伤害占比瓜分奖池 + 尾刀 MVP 暴击大奖。
- **💞 结婚 / 结拜 CP & 🐾 盲盒宠物斗兽场（`petsAndCp` 模块）**：
  - 1v1 求婚与多人结拜每日打卡涨亲密度；20 种 N/R/SR/SSR 宠物养成与公开回合制斗兽场押注对战。
- **🏦 银行保险柜、等级热度与社群运维套件**：
  - 口袋现金与低风险银行存款 + 每日利息；三次经验曲线 + 活跃连击热度倍率 + 语音挂机经验 + 独立成长数值；欢迎/离开模板、定时抽奖与邀请追踪。
- **🔀 单仓多实例伴生守护（`ENV_FILE`）**：
  - 支持通过环境变量 `ENV_FILE=/path/to/.env.companion` 在同一代码目录运行多个独立 Bot 实例（各自独立 `DISCORD_TOKEN`、`DB_PATH`、`LLM_MODEL`、`AI_CHAT_ARCHIVE_DIR`、角色卡与专属 OC 立绘），`pnpm run ship` 自动同步重启主服务与所有已启用的 `zh-discord-bot-*.service` 伴生服务。

---

## 全部 21 个斜杠指令与 2 个右键菜单一览

| 模块 | 指令（英文 / 中文） |
| --- | --- |
| **通用与总控** | `/menu`（`/菜单` · 繁 `/選單`）、`/help`（`/帮助`）、`/config`（`/设置`） |
| **AI 陪聊与绘图** | `/ai`（对话管理/记忆/正则/人设）、`/draw`（`/画图`）、`/img2img`（`/改图`） |
| **语音点歌** | `/music`（`/点歌` · 繁 `/點歌`：播放/搜索/当前/队列/切歌/暂停/循环/停止） |
| **实时语音聊天** | `/voice`（`/语音`） |
| **等级与排行** | `/rank`（`/等级`）、`/leaderboard`（`/排行榜`）、`/level-admin`（`/等级管理`） |
| **高频经济、博弈与背包** | `/rob`（`/打劫`）、`/slots`（`/老虎机`）、`/duel`（`/决斗`）、`/shop`（`/商店`）、`/inventory`（`/背包`） |
| **信用与整活** | `/信用`、`/卖屁股` |
| **右键菜单（应用）** | 消息 →「加为服务器表情」（图片/GIF/视频/贴纸自动压到 256KB，需「创建表情」权限；也可回复图片说 `@机器人 帮我转成gif`）、用户 →「获取头像」 |
| **社群运维工具** | `/welcome-config`（`/欢迎设置`）、`/giveaway`（`/抽奖`）、`/invites`（`/邀请`） |

> 签到、打工、钱包、转账、银行借贷、猜大小、二十一点、每日运势、群友互动与西幻 RPG 秘境统一通过交互式 **`/菜单`** 直达。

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
   - Bot Permissions 勾选：`Manage Roles`、`Manage Channels`、`Manage Guild`（用于邀请追踪）、`Send Messages`、`Embed Links`、`Attach Files`、`Read Message History`、`View Channels`、`Connect`、`Speak`（语音点歌必需）
   - 复制生成的 URL 将 Bot 邀请进你的服务器。
   - ⚠️ 在服务器设置 → **身份组** 中，务必把 Bot 自己的身份组拖动到需要发放的奖励/商店/自选身份组**上方**。

---

## 第二步：安装、测试与注册斜杠指令

```bash
cp .env.example .env
# 编辑 .env 填入 DISCORD_TOKEN、DISCORD_CLIENT_ID 及可选 LLM_* / IMAGE_* / BILI_COOKIE 参数
# 如启用语音点歌，宿主机需安装 ffmpeg（支持 libopus）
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
pnpm run e2e:music   # B站搜歌 + DASH 音频流 + 384K FFmpeg OggOpus 端到端校验
```

---

## 第三步：生产环境部署与一键发布

### systemd 服务 + `pnpm run ship` 原子发布（推荐）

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

---

## 数据备份

所有配置与玩家数据保存在 `data/bot.db`（开启了 SQLite `WAL` 模式），AI 预设与角色卡保存在 `data/ai-packs/`。热备时推荐使用 `sqlite3 data/bot.db ".backup '/path/to/backup/bot.db'"` 或 `better-sqlite3` `db.backup(...)` 导出原子一致性快照，切勿将 `.env*`、`*.db` 或私有 `oc-presets.json` 提交至公开仓库。
