import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { getBuildInfo } from '../config/buildInfo.js';
import { MonitorRepo, type InteractionLogEntry } from '../db/repositories/monitorRepo.js';
import type { AppContext } from '../core/context.js';
import { COLORS, formatDurationZh } from './embeds.js';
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
} from './menuShared.js';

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

export interface AdminRolesViewOptions {
  panelId?: number;
  panelPage?: number;
  optPage?: number;
  confirmDeletePanelId?: number;
}

export function buildAdminRolesView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  opts: AdminRolesViewOptions,
  feedback: MenuFeedback | undefined,
): BuiltMenuMessage {
  const panels = ctx.services.rolePanel.listPanels(guildId);
  const selectedIndex =
    opts.panelId !== undefined ? panels.findIndex((p) => p.id === opts.panelId) : -1;
  const activePanel = (selectedIndex >= 0 ? panels[selectedIndex] : panels[0]) ?? null;

  if (!activePanel) {
    const embed = new EmbedBuilder()
      .setColor(resolveColor(COLORS.PRIMARY, feedback))
      .setAuthor({ name: `${actor.displayName} · 自助身份组管理`, iconURL: actor.avatarUrl })
      .setTitle('🎭 自助身份组面板管理')
      .setDescription(
        withFeedback(
          [
            '当前服务器还没有创建任何自助身份组面板。',
            '',
            '点击下方「➕ 新建身份组面板」即可在菜单内创建面板、添加身份组选项，并一键发布到频道或直接在 `/菜单` 中供群友自选！',
          ].join('\n'),
          feedback,
        ),
      )
      .setTimestamp();

    return {
      embeds: [embed],
      components: [
        buttonRow(
          makeButton('menu:modal:admin_rp_create', '➕ 新建身份组面板', ButtonStyle.Success),
          makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
          makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
        ),
      ],
    };
  }

  const inferredPanelPage =
    opts.panelPage ??
    (selectedIndex >= 0 ? Math.floor(selectedIndex / MENU_SELECT_PAGE_SIZE) + 1 : 1);
  const {
    slice: panelSlice,
    page: panelPage,
    totalPages: panelTotalPages,
  } = paginateSlice(panels, inferredPanelPage, MENU_SELECT_PAGE_SIZE);

  const options = ctx.repos.rolePanel.listOptions(activePanel.id);
  const {
    slice: optSlice,
    page: optPage,
    totalPages: optTotalPages,
    startIndex: optStartIndex,
  } = paginateSlice(options, opts.optPage, MENU_SELECT_PAGE_SIZE);

  const optionLines =
    optSlice.length > 0
      ? optSlice.map(
          (o, idx) =>
            `${optStartIndex + idx + 1}. ${o.emoji ? `${o.emoji} ` : ''}<@&${o.roleId}> — **${o.label}**${o.description ? `（${o.description}）` : ''}`,
        )
      : ['暂未添加任何身份组选项，请使用下方身份组选择器添加（最多 25 个）。'];

  if (optTotalPages > 1) {
    optionLines.push(`\n*（选项第 ${optPage} / ${optTotalPages} 页 · 共 ${options.length} 个选项）*`);
  }

  const description = [
    `当前管理面板：**#${activePanel.id} ${activePanel.title}**（共 ${panels.length} 个面板${panelTotalPages > 1 ? ` · 第 ${panelPage}/${panelTotalPages} 页` : ''}）`,
    `说明：${activePanel.description}`,
    `样式：**${activePanel.displayMode === 'button' ? '按钮点击' : '下拉菜单'}** ｜ 模式：**${activePanel.selectionMode === 'single' ? '单选互斥' : '自由多选'}** ｜ 已发布：${activePanel.channelId ? `<#${activePanel.channelId}>` : '未发布到频道'}`,
    '',
    '📋 **面板选项列表**：',
    ...optionLines,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · 自助身份组管理`, iconURL: actor.avatarUrl })
    .setTitle('🎭 自助身份组面板管理')
    .setDescription(withFeedback(description, feedback))
    .setFooter({ text: '🔒 增删改选项或切换样式后，已发布的频道卡片将自动同步刷新' })
    .setTimestamp();

  const components: MenuComponentRow[] = [];

  if (panels.length > 1) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:admin_rp_select:${panelPage}`)
          .setPlaceholder(
            panelTotalPages > 1
              ? `📑 切换身份组面板（第 ${panelPage}/${panelTotalPages} 页）...`
              : '📑 切换要管理的身份组面板...',
          )
          .addOptions(
            panelSlice.map((p) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(truncateText(`#${p.id} ${p.title}`, 100))
                .setValue(String(p.id))
                .setDescription(
                  `${p.displayMode === 'button' ? '按钮' : '菜单'} / ${p.selectionMode === 'single' ? '单选' : '多选'}`,
                )
                .setDefault(p.id === activePanel.id),
            ),
          ),
      ),
    );
  }

  components.push(
    new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
      new RoleSelectMenuBuilder()
        .setCustomId(`menu:role:admin_rp_add:${activePanel.id}`)
        .setPlaceholder('➕ 选择一个身份组添加到当前面板...')
        .setMinValues(1)
        .setMaxValues(1),
    ),
  );

  if (optSlice.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:admin_rp_del_opt:${activePanel.id}:${optPage}`)
          .setPlaceholder(
            optTotalPages > 1
              ? `🗑️ 移除身份组选项（选项第 ${optPage}/${optTotalPages} 页）...`
              : '🗑️ 从当前面板移除一个身份组选项...',
          )
          .addOptions(
            optSlice.map((o) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(truncateText(`${o.emoji ? `${o.emoji} ` : ''}${o.label}`, 100))
                .setValue(o.roleId)
                .setDescription('点击从当前面板移除该身份组选项'),
            ),
          ),
      ),
    );
  }

  const isConfirmingDelete = opts.confirmDeletePanelId === activePanel.id;
  if (isConfirmingDelete) {
    components.push(
      buttonRow(
        makeButton(
          `menu:admin:rp_delete:${activePanel.id}:confirm`,
          `✅ 确认删除面板 #${activePanel.id}`,
          ButtonStyle.Danger,
        ),
        makeButton(
          `menu:nav:admin_roles:${activePanel.id}:${panelPage}:${optPage}:cancel`,
          '❌ 取消删除',
          ButtonStyle.Secondary,
        ),
      ),
    );
  } else {
    components.push(
      buttonRow(
        makeButton('menu:modal:admin_rp_create', '➕ 新建面板', ButtonStyle.Success),
        makeButton(
          `menu:admin:rp_send:${activePanel.id}`,
          '📤 发到本频道',
          ButtonStyle.Primary,
          options.length === 0,
        ),
        makeButton(
          `menu:admin:rp_toggle_display:${activePanel.id}`,
          `样式: ${activePanel.displayMode === 'button' ? '按钮' : '菜单'}`,
          ButtonStyle.Secondary,
        ),
        makeButton(
          `menu:admin:rp_toggle_mode:${activePanel.id}`,
          `模式: ${activePanel.selectionMode === 'single' ? '单选' : '多选'}`,
          ButtonStyle.Secondary,
        ),
        makeButton(`menu:admin:rp_delete:${activePanel.id}`, '🗑️ 删除面板', ButtonStyle.Danger),
      ),
    );
  }

  const footerButtons = [];
  if (panelTotalPages > 1) {
    const prevPanelPage = Math.max(1, panelPage - 1);
    const nextPanelPage = Math.min(panelTotalPages, panelPage + 1);
    footerButtons.push(
      makeButton(
        `menu:nav:admin_roles:${activePanel.id}:${prevPanelPage}:${optPage}:pprev`,
        '⬅️ 面板上页',
        ButtonStyle.Secondary,
        panelPage <= 1,
      ),
      makeButton(
        `menu:nav:admin_roles:${activePanel.id}:${nextPanelPage}:${optPage}:pnext`,
        '➡️ 面板下页',
        ButtonStyle.Secondary,
        panelPage >= panelTotalPages,
      ),
    );
  }
  if (optTotalPages > 1) {
    const nextOptPage = optPage >= optTotalPages ? 1 : optPage + 1;
    footerButtons.push(
      makeButton(
        `menu:nav:admin_roles:${activePanel.id}:${panelPage}:${nextOptPage}:opage`,
        `📑 选项第${nextOptPage}/${optTotalPages}页`,
        ButtonStyle.Secondary,
      ),
    );
  }
  footerButtons.push(
    makeButton('menu:nav:admin', '⬅️ 后台', ButtonStyle.Secondary),
    makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
  );
  components.push(buttonRow(...footerButtons));

  return { embeds: [embed], components };
}

export function buildSelfRolesView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  selectedPanelId: number | undefined,
  feedback: MenuFeedback | undefined,
  requestedPanelPage?: number,
): BuiltMenuMessage {
  const panels = ctx.services.rolePanel.listPanels(guildId);
  const selectedIndex =
    selectedPanelId !== undefined ? panels.findIndex((p) => p.id === selectedPanelId) : -1;
  const activePanel = (selectedIndex >= 0 ? panels[selectedIndex] : panels[0]) ?? null;

  if (!activePanel) {
    const embed = new EmbedBuilder()
      .setColor(resolveColor(COLORS.PRIMARY, feedback))
      .setAuthor({ name: `${actor.displayName} · 自助身份组`, iconURL: actor.avatarUrl })
      .setTitle('🎭 自助身份组领取')
      .setDescription(
        withFeedback(
          '管理员暂未配置自助身份组面板。\n管理员可通过「⚙️ 管理后台 → 🎭 自助身份组」或 `/身份组面板 创建` 快速配置。',
          feedback,
        ),
      )
      .setTimestamp();

    const buttons = [
      makeButton('menu:nav:rank', '🪪 我的名片', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ];
    if (actor.isAdmin) {
      buttons.push(makeButton('menu:nav:admin_roles', '⚙️ 去配置面板', ButtonStyle.Primary));
    }
    return { embeds: [embed], components: [buttonRow(...buttons)] };
  }

  const inferredPanelPage =
    requestedPanelPage ??
    (selectedIndex >= 0 ? Math.floor(selectedIndex / MENU_SELECT_PAGE_SIZE) + 1 : 1);
  const {
    slice: panelSlice,
    page: panelPage,
    totalPages: panelTotalPages,
  } = paginateSlice(panels, inferredPanelPage, MENU_SELECT_PAGE_SIZE);

  const options = ctx.repos.rolePanel.listOptions(activePanel.id);
  const ownedSet = new Set(actor.roleIds ?? []);
  const optionLines =
    options.length > 0
      ? options.map(
          (o) =>
            `${ownedSet.has(o.roleId) ? '✅' : '⬜'} ${o.emoji ? `${o.emoji} ` : ''}<@&${o.roleId}> — **${o.label}**${o.description ? `（${o.description}）` : ''}`,
        )
      : ['该面板暂未添加任何可领取的身份组选项。'];

  const modeText = activePanel.selectionMode === 'single' ? '单选互斥' : '自由多选';
  const description = [
    `**${activePanel.title}**（${modeText}${panelTotalPages > 1 ? ` · 面板第 ${panelPage}/${panelTotalPages} 页` : ''}）`,
    activePanel.description,
    '',
    ...optionLines,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · 自助身份组`, iconURL: actor.avatarUrl })
    .setTitle('🎭 自助身份组领取')
    .setDescription(withFeedback(description, feedback))
    .setFooter({ text: '提示：勾选保存即可立即佩戴/卸下对应身份组' })
    .setTimestamp();

  const components: MenuComponentRow[] = [];

  if (panels.length > 1) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:self_rp_select:${panelPage}`)
          .setPlaceholder(
            panelTotalPages > 1
              ? `📑 切换身份组面板（第 ${panelPage}/${panelTotalPages} 页）...`
              : '📑 切换身份组面板...',
          )
          .addOptions(
            panelSlice.map((p) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(truncateText(p.title, 100))
                .setValue(String(p.id))
                .setDescription(p.selectionMode === 'single' ? '单选互斥面板' : '自由多选面板')
                .setDefault(p.id === activePanel.id),
            ),
          ),
      ),
    );
  }

  if (options.length > 0) {
    const cappedOptions = options.slice(0, 25);
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`menu:self_role_pick:${activePanel.id}`)
          .setPlaceholder(
            activePanel.selectionMode === 'single'
              ? '选择一个身份组（单选，清空可卸下）...'
              : '勾选要保留或领取的身份组（可多选）...',
          )
          .setMinValues(0)
          .setMaxValues(activePanel.selectionMode === 'single' ? 1 : cappedOptions.length)
          .addOptions(
            cappedOptions.map((o) => {
              const opt = new StringSelectMenuOptionBuilder()
                .setLabel(truncateText(`${o.emoji ? `${o.emoji} ` : ''}${o.label}`, 100))
                .setValue(o.roleId)
                .setDefault(ownedSet.has(o.roleId));
              if (o.description) {
                opt.setDescription(truncateText(o.description, 100));
              }
              return opt;
            }),
          ),
      ),
    );
  }

  if (panelTotalPages > 1) {
    const prevPanelPage = Math.max(1, panelPage - 1);
    const nextPanelPage = Math.min(panelTotalPages, panelPage + 1);
    components.push(
      buttonRow(
        makeButton(
          `menu:nav:self_roles:${activePanel.id}:${prevPanelPage}:pprev`,
          '⬅️ 上页面板',
          ButtonStyle.Secondary,
          panelPage <= 1,
        ),
        makeButton(
          `menu:nav:self_roles:${activePanel.id}:${nextPanelPage}:pnext`,
          '➡️ 下页面板',
          ButtonStyle.Secondary,
          panelPage >= panelTotalPages,
        ),
      ),
    );
  }

  const navButtons = [
    makeButton('menu:nav:rank', '🪪 我的名片', ButtonStyle.Secondary),
    makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
  ];
  if (actor.isAdmin) {
    navButtons.push(makeButton('menu:nav:admin_roles', '⚙️ 管理面板', ButtonStyle.Primary));
  }
  components.push(buttonRow(...navButtons));

  return { embeds: [embed], components };
}

export interface AdminShopViewOptions {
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
  const description = [
    `🏷️ **运行版本**：\`${buildInfo.commitShort}\`（构建于 ${buildInfo.builtAt}${ocTagPart}）`,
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
