import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { COLORS } from '../embeds.js';
import {
  buttonRow,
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

interface AdminRolesViewOptions {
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
