import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { getBuildInfo } from '../../config/buildInfo.js';
import type { AppContext } from '../../core/context.js';
import { MonitorRepo, type InteractionLogEntry } from '../../db/repositories/monitorRepo.js';
import { COLORS, formatDurationZh } from '../embeds.js';
import {
  buttonRow,
  formatShopItemTag,
  makeButton,
  MENU_SELECT_PAGE_SIZE,
  paginateSlice,
  resolveColor,
  truncateText,
  withFeedback,
  type BuiltMenuMessage,
  type MenuActor,
  type MenuComponentRow,
  type MenuFeedback,
} from '../menuShared.js';

export function buildAdminLvlRewardsView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback: MenuFeedback | undefined,
  listPage?: number,
): BuiltMenuMessage {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const rewards = ctx.repos.profile.listLevelRewards(guildId);
  const { slice: pageRewards, page, totalPages } = paginateSlice(
    rewards,
    listPage,
    MENU_SELECT_PAGE_SIZE,
  );
  const rewardLines =
    pageRewards.length > 0
      ? pageRewards.map((r) => `• **Lv.${r.level}** → <@&${r.roleId}>`)
      : ['暂未配置任何等级奖励身份组。'];

  if (totalPages > 1) {
    rewardLines.push(`\n*（第 ${page} / ${totalPages} 页 · 共 ${rewards.length} 项奖励）*`);
  }

  const description = [
    '从下方身份组选择器选一个身份组，即可填写对应等级并绑定为**升级自动发放奖励**；若该等级已有奖励将自动覆盖。',
    '',
    `🏷️ **身份组发放模式**：${cfg.leveling.stackRoles ? '✅ 叠加保留旧等级身份组' : '🔄 仅保留最高等级身份组'}`,
    '',
    '🎖️ **当前已配置奖励**：',
    ...rewardLines,
    '',
    '⚠️ 请确保服务器设置中 Bot 身份组排序高于目标奖励身份组，否则无法自动发放。',
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · 升级奖励身份组`, iconURL: actor.avatarUrl })
    .setTitle('🎖️ 升级奖励身份组管理')
    .setDescription(withFeedback(description, feedback))
    .setFooter({
      text:
        totalPages > 1
          ? `🔒 第 ${page}/${totalPages} 页 · 选择身份组后会弹出等级输入框（Lv.1 ~ Lv.200）`
          : '🔒 选择身份组后会弹出等级输入框（支持 Lv.1 ~ Lv.200）',
    })
    .setTimestamp();

  const components: MenuComponentRow[] = [
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId('menu:role:admin_lvl_reward_add')
        .setPlaceholder('➕ 选择一个身份组，绑定为升级奖励...')
        .setMinValues(1)
        .setMaxValues(1),
    ),
  ];

  if (pageRewards.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:admin_lvl_reward_del:${page}`)
          .setPlaceholder(
            totalPages > 1
              ? `🗑️ 选择要移除的等级奖励（第 ${page}/${totalPages} 页）...`
              : '🗑️ 选择要移除的等级奖励...',
          )
          .addOptions(
            pageRewards.map((r) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`Lv.${r.level} 奖励`)
                .setValue(String(r.level))
                .setDescription(`移除 Lv.${r.level} 的升级身份组奖励`),
            ),
          ),
      ),
    );
  }

  if (totalPages > 1) {
    const prevPage = Math.max(1, page - 1);
    const nextPage = Math.min(totalPages, page + 1);
    components.push(
      buttonRow(
        makeButton(
          `menu:nav:admin_lvl_rewards:${prevPage}:prev`,
          '⬅️ 上一页',
          ButtonStyle.Secondary,
          page <= 1,
        ),
        makeButton(
          `menu:nav:admin_lvl_rewards:${nextPage}:next`,
          '➡️ 下一页',
          ButtonStyle.Secondary,
          page >= totalPages,
        ),
      ),
    );
  }

  components.push(
    buttonRow(
      makeButton(
        'menu:admin:toggle_stack_roles_rewards',
        `🏷️ 叠加身份组: ${cfg.leveling.stackRoles ? '保留旧组' : '仅留最高'}`,
        cfg.leveling.stackRoles ? ButtonStyle.Success : ButtonStyle.Secondary,
      ),
      makeButton('menu:nav:admin_lvl', '⬅️ 等级设置', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components };
}

interface AdminShopViewOptions {
  listPage?: number;
  confirmDeleteItemId?: number;
}

export function buildAdminShopView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback: MenuFeedback | undefined,
  opts: AdminShopViewOptions = {},
): BuiltMenuMessage {
  const guildCfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const econCfg = guildCfg.economy;
  const lvlCfg = guildCfg.leveling;
  const items = ctx.services.shop.listItems(guildId);
  const { slice: displayItems, page, totalPages } = paginateSlice(
    items,
    opts.listPage,
    MENU_SELECT_PAGE_SIZE,
  );

  const itemLines =
    displayItems.length > 0
      ? displayItems.map((item) => {
          const stockText = item.stock === null ? '无限' : `剩 ${item.stock}`;
          const tag = formatShopItemTag(item, lvlCfg.statName, lvlCfg.statUnit);
          return `• **#${item.id} ${truncateText(item.name, 32)}** — ${econCfg.currencyEmoji} **${item.price}**（${stockText}）\n  > ${tag}`;
        })
      : ['当前商店暂无商品，点击下方选择器或弹窗按钮即可上架！'];

  if (totalPages > 1) {
    itemLines.push(`\n*（第 ${page} / ${totalPages} 页 · 共 ${items.length} 件商品）*`);
  }

  const description = [
    `当前在售商品：**${items.length}** 件 ｜ 货币：**${econCfg.currencyName}** ｜ 成长数值：**${lvlCfg.statName}（${lvlCfg.statUnit}）**`,
    '',
    ...itemLines,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.GOLD, feedback))
    .setAuthor({ name: `${actor.displayName} · 商店商品管理`, iconURL: actor.avatarUrl })
    .setTitle('🛒 商店商品管理中心')
    .setDescription(withFeedback(description, feedback))
    .setFooter({
      text:
        totalPages > 1
          ? `🔒 第 ${page}/${totalPages} 页 · 支持上架 7 类商品，或通过 /商店 上架* 精确配置`
          : '🔒 支持上架 7 类商品，或通过 /商店 上架* 精确配置',
    })
    .setTimestamp();

  const components: MenuComponentRow[] = [];

  if (displayItems.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:admin_shop_del:${page}`)
          .setPlaceholder(
            totalPages > 1
              ? `🗑️ 选择要下架的商品（第 ${page}/${totalPages} 页）...`
              : '🗑️ 选择要下架的商品...',
          )
          .addOptions(
            displayItems.map((item) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(truncateText(`下架 #${item.id} ${item.name}`, 100))
                .setValue(String(item.id))
                .setDescription(
                  truncateText(
                    `${item.price} ${econCfg.currencyName} · ${formatShopItemTag(item, lvlCfg.statName, lvlCfg.statUnit, true)}`,
                    100,
                  ),
                ),
            ),
          ),
      ),
    );
  }

  components.push(
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId('menu:role:admin_shop_add_role')
        .setPlaceholder('✨ 选择一个身份组上架为商店商品...')
        .setMinValues(1)
        .setMaxValues(1),
    ),
    buttonRow(
      makeButton('menu:modal:admin_shop_title', '🏷️ 上架称号', ButtonStyle.Primary),
      makeButton('menu:modal:admin_shop_boost', '⚡ 上架经验卡', ButtonStyle.Primary),
      makeButton('menu:modal:admin_shop_stat', '💊 成长道具', ButtonStyle.Success),
      makeButton('menu:modal:admin_shop_pet', '🥫 宠物经验', ButtonStyle.Success),
      makeButton('menu:modal:admin_shop_special', '🎁 盲盒/称号券', ButtonStyle.Secondary),
    ),
  );

  const confirmItem =
    opts.confirmDeleteItemId !== undefined
      ? items.find((i) => i.id === opts.confirmDeleteItemId)
      : undefined;
  if (confirmItem) {
    components.push(
      buttonRow(
        makeButton(
          `menu:admin:shop_del_confirm:${confirmItem.id}:${page}`,
          `✅ 确认下架 #${confirmItem.id}`,
          ButtonStyle.Danger,
        ),
        makeButton(`menu:nav:admin_shop:${page}:cancel`, '❌ 取消下架', ButtonStyle.Secondary),
      ),
    );
  }

  const navButtons = [];
  if (totalPages > 1) {
    const prevPage = Math.max(1, page - 1);
    const nextPage = Math.min(totalPages, page + 1);
    navButtons.push(
      makeButton(
        `menu:nav:admin_shop:${prevPage}:prev`,
        '⬅️ 上一页',
        ButtonStyle.Secondary,
        page <= 1,
      ),
      makeButton(
        `menu:nav:admin_shop:${nextPage}:next`,
        '➡️ 下一页',
        ButtonStyle.Secondary,
        page >= totalPages,
      ),
    );
  }
  navButtons.push(
    makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
    makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
  );
  components.push(buttonRow(...navButtons));

  return { embeds: [embed], components };
}

function formatMonitorLogLine(row: InteractionLogEntry): string {
  const statusIcon =
    row.status === 'error'
      ? '❌'
      : row.status === 'unhandled'
        ? '⚠️'
        : row.status === 'slow'
          ? '🐢'
          : '✅';
  const ts = Math.floor(row.createdAt / 1000);
  const base = `${statusIcon} <t:${ts}:T> **${row.durationMs}ms** · \`${truncateText(row.interactionKey, 36)}\` (<@${row.userId}>)`;
  if (row.errorMessage) {
    const codePart = row.errorCode ? ` [${row.errorCode}]` : '';
    return `${base}\n  > \`${truncateText(`Error${codePart}: ${row.errorMessage}`, 110)}\``;
  }
  return base;
}

export function buildAdminMonitorView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  filter: 'issues' | 'all' = 'issues',
  feedback: MenuFeedback | undefined,
  nowMs = Date.now(),
  confirmClear = false,
): BuiltMenuMessage {
  const repo = ctx.repos.monitor ?? new MonitorRepo(ctx.db);
  const since24h = nowMs - 24 * 3600 * 1000;
  const summary = repo.getSummary(guildId, since24h);
  const recent = repo.listRecent(guildId, {
    onlyIssues: filter === 'issues',
    limit: 12,
  });

  const mem = process.memoryUsage();
  const rssMb = (mem.rss / (1024 * 1024)).toFixed(1);
  const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1);
  const uptimeMs = Math.floor(process.uptime() * 1000);

  const issueRate =
    summary.totalCount > 0
      ? (
          ((summary.errorCount + summary.unhandledCount) / summary.totalCount) *
          100
        ).toFixed(2)
      : '0.00';

  const logLines =
    recent.length > 0
      ? recent.map(formatMonitorLogLine)
      : [
          filter === 'issues'
            ? '🎉 当前暂无异常/慢交互记录！点击下方「📋 查看全部交互」可检视完整流水。'
            : '暂无交互日志记录。',
        ];

  const buildInfo = getBuildInfo();
  const ocTagPart = buildInfo.ocPresetsHash
    ? ` ｜ OC预设 \`#${buildInfo.ocPresetsHash}\``
    : '';
  const presetsTagPart = buildInfo.presetsHash
    ? ` ｜ 对话预设 \`#${buildInfo.presetsHash}\``
    : '';
  const description = [
    `🏷️ **运行版本**：\`${buildInfo.commitShort}\`（构建于 ${buildInfo.builtAt}${ocTagPart}${presetsTagPart}）`,
    `🖥️ **进程状态**：已连续运行 **${formatDurationZh(uptimeMs)}** ｜ 内存 RSS **${rssMb} MB**（Heap **${heapMb} MB**）`,
    `📈 **近 24h 交互统计**：总计 **${summary.totalCount}** 次 ｜ ✅ 正常 **${summary.okCount}** ｜ 🐢 慢响应(≥1.5s) **${summary.slowCount}** ｜ ⚠️ 未响应 **${summary.unhandledCount}** ｜ ❌ 报错 **${summary.errorCount}**（异常率 **${issueRate}%**）`,
    `⏱️ **延迟指标**：平均耗时 **${summary.avgDurationMs}ms** ｜ 峰值耗时 **${summary.maxDurationMs}ms**`,
    '',
    `📋 **最近交互日志（${filter === 'issues' ? '仅看异常 / 慢响应' : '全部交互流水'} · 最新 12 条）**：`,
    ...logLines,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(
      resolveColor(
        summary.errorCount > 0 || summary.unhandledCount > 0 ? COLORS.WARNING : COLORS.SUCCESS,
        feedback,
      ),
    )
    .setAuthor({ name: `${actor.displayName} · 运行监控与交互日志`, iconURL: actor.avatarUrl })
    .setTitle('📊 运行监控与交互诊断中心')
    .setDescription(withFeedback(description, feedback))
    .setFooter({
      text: '🔒 服务端同时输出结构化 [interaction:*] 日志至 journalctl，便于实时追踪',
    })
    .setTimestamp();

  const components: MenuComponentRow[] = [
    buttonRow(
      makeButton(
        'menu:admin_monitor:filter:issues',
        '🚨 仅看异常/慢响应',
        filter === 'issues' ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
      makeButton(
        'menu:admin_monitor:filter:all',
        '📋 查看全部交互',
        filter === 'all' ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
      makeButton(
        `menu:admin_monitor:refresh:${filter}`,
        '🔄 刷新监控',
        ButtonStyle.Success,
      ),
      makeButton('menu:admin_monitor:clear', '🧹 清空本服日志', ButtonStyle.Danger),
    ),
  ];

  if (confirmClear) {
    components.push(
      buttonRow(
        makeButton('menu:admin_monitor:clear:confirm', '✅ 确认清空本服日志', ButtonStyle.Danger),
        makeButton(`menu:admin_monitor:refresh:${filter}:cancel`, '❌ 取消清空', ButtonStyle.Secondary),
      ),
    );
  }

  components.push(
    buttonRow(
      makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components };
}
