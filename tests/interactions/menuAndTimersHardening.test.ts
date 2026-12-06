import {
  MessageFlags,
  PermissionFlagsBits,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type Interaction,
  type ModalSubmitInteraction,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { requireModuleEnabled } from '../../src/commands/guards.js';
import { MODULE_LABEL_MAP } from '../../src/config/defaults.js';
import { MONITOR_RETENTION_MS } from '../../src/config/economyConstants.js';
import { runGamesTick } from '../../src/events/timers/gamesSettlementTimer.js';
import {
  runGiveawayTick,
  runMonitorPruneTick,
  runVoiceXpTick,
} from '../../src/events/timers/voiceAndGiveawayTimers.js';
import { runRedPacketTick } from '../../src/events/timers/redPacketAndLoanTimers.js';
import {
  checkModuleDisabled,
  deferModalForWrite,
  fetchSendableChannel,
  getActor,
  isGuildSuperAdmin,
  readOptionalModalField,
  resolveActor,
  respondFromModal,
  safeEditOrFollowUp,
  type MenuSupportedInteraction,
} from '../../src/interactions/menuHelpers.js';
import { formatFriendlyError, routeInteraction } from '../../src/interactions/router.js';
import type { BuiltMenuMessage } from '../../src/ui/menuShared.js';
import {
  createTestCtx as createCtx,
  makeMockUser as makeUser,
  makePerms,
} from '../helpers/testContext.js';

describe('router error mapping, DM guard, and 15m token expiry degradation', () => {
  it('maps Discord error codes 50013/50001/10008/50027/10062/50035 accurately', () => {
    expect(formatFriendlyError({ code: 50013 })).toContain('50013');
    expect(formatFriendlyError({ code: 50001 })).toContain('50001');
    expect(formatFriendlyError({ code: 10008 })).toContain('15 分钟');
    expect(formatFriendlyError({ code: 50027 })).toContain('/菜单');
    expect(formatFriendlyError({ code: 10062 })).toContain('10062');
    expect(formatFriendlyError({ code: 50035 })).toContain('50035');
    expect(formatFriendlyError(new Error('unexpected'))).toContain('内部异常');
  });

  it('replies ephemerally to DM component interactions instead of logging unhandled', async () => {
    const ctx = createCtx();
    const reply = vi.fn(async () => undefined);
    const dmBtn = {
      customId: 'menu:nav:solo',
      guildId: null,
      channelId: 'dm-1',
      user: makeUser('u1'),
      replied: false,
      deferred: false,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isUserSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      reply,
    } as unknown as Interaction;

    await routeInteraction(dmBtn, ctx);
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = (reply.mock.calls[0] as unknown as [{ flags: number; embeds: Array<{ toJSON(): { description?: string } }> }])[0];
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    expect(payload.embeds[0]?.toJSON().description).toContain('仅限服务器内使用');

    const logs = ctx.repos.monitor!.listRecent('g1', { onlyIssues: true, limit: 10 });
    expect(logs.filter((l) => l.status === 'unhandled')).toHaveLength(0);
    ctx.db.close();
  });

  it('degrades respondFromModal and safeEditOrFollowUp gracefully on 10008/50027 errors', async () => {
    const dummyMsg = { embeds: [], components: [] } as unknown as BuiltMenuMessage;

    const modalReply = vi.fn(async () => undefined);
    const modalMock = {
      isFromMessage: () => true,
      replied: false,
      deferred: false,
      update: vi.fn(async () => {
        throw Object.assign(new Error('Invalid Webhook Token'), { code: 50027 });
      }),
      reply: modalReply,
      followUp: vi.fn(async () => undefined),
    } as unknown as ModalSubmitInteraction;

    await respondFromModal(modalMock, dummyMsg);
    expect(modalReply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));

    const followUp = vi.fn(async () => undefined);
    const deferredMock = {
      editReply: vi.fn(async () => {
        throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      }),
      followUp,
    } as unknown as MenuSupportedInteraction;

    await safeEditOrFollowUp(deferredMock, dummyMsg);
    expect(followUp).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));

    const nonExpiryMock = {
      editReply: vi.fn(async () => {
        throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
      }),
      followUp: vi.fn(async () => undefined),
    } as unknown as MenuSupportedInteraction;
    await expect(safeEditOrFollowUp(nonExpiryMock, dummyMsg)).rejects.toThrow('Missing Permissions');
  });

  it('distinguishes Guild Super Admin from adminUserIds and resolves uncached guild members via fetch', async () => {
    const ctx = createCtx();
    ctx.repos.guildConfig.updateAdminUsers('g1', ['helper1']);

    const helperInteraction = {
      user: makeUser('helper1'),
      inCachedGuild: () => true,
      member: {
        id: 'helper1',
        permissions: makePerms([]),
        roles: { cache: new Map() },
      },
    } as unknown as MenuSupportedInteraction;

    expect(isGuildSuperAdmin(helperInteraction, ctx, 'g1')).toBe(false);
    const helperActor = await resolveActor(helperInteraction, ctx, 'g1');
    expect(helperActor.isAdmin).toBe(true);
    expect(helperActor.isSuperAdmin).toBe(false);

    // Uncached guild fetches member to restore roles & ManageGuild superAdmin
    const fetchMember = vi.fn(async () => ({
      id: 'mgr1',
      permissions: makePerms([PermissionFlagsBits.ManageGuild]),
      roles: { cache: new Map([['r-vip', { id: 'r-vip' }]]) },
    }));
    const uncachedInteraction = {
      user: makeUser('mgr1'),
      inCachedGuild: () => false,
      memberPermissions: null,
      guild: { members: { fetch: fetchMember } },
    } as unknown as MenuSupportedInteraction;

    const mgrActor = await resolveActor(uncachedInteraction, ctx, 'g1');
    expect(fetchMember).toHaveBeenCalledWith('mgr1');
    expect(mgrActor.isAdmin).toBe(true);
    expect(mgrActor.isSuperAdmin).toBe(true);
    expect(mgrActor.roleIds).toEqual(['r-vip']);

    // getActor supports ChatInputCommandInteraction directly
    const slashInteraction = {
      user: makeUser('helper1'),
      inCachedGuild: () => true,
      member: {
        id: 'helper1',
        permissions: makePerms([]),
        roles: { cache: new Map([['r-member', { id: 'r-member' }]]) },
      },
    } as unknown as ChatInputCommandInteraction;
    const slashActor = getActor(slashInteraction, ctx, 'g1');
    expect(slashActor.id).toBe('helper1');
    expect(slashActor.isAdmin).toBe(true);
    expect(slashActor.isSuperAdmin).toBe(false);
    expect(slashActor.roleIds).toEqual(['r-member']);

    ctx.db.close();
  });

  it('resolves sendable channels via fetchSendableChannel (cache hit, fetch fallback, non-sendable rejection)', async () => {
    const sendableCached = { id: 'c-hit', isSendable: () => true };
    const nonSendableCached = { id: 'c-voice', isSendable: () => false };
    const sendableFetched = { id: 'c-fetch', isSendable: () => true };
    const nonSendableFetched = { id: 'c-cat', isSendable: () => false };

    const primaryFetch = vi.fn(async (id: string) => {
      if (id === 'c-fetch') return sendableFetched;
      if (id === 'c-cat') return nonSendableFetched;
      if (id === 'c-err') throw new Error('network error');
      return null;
    });
    const fallbackFetch = vi.fn(async (id: string) => {
      if (id === 'c-fallback') return sendableFetched;
      return null;
    });

    const guild = {
      channels: {
        cache: new Map<string, unknown>([
          ['c-hit', sendableCached],
          ['c-voice', nonSendableCached],
        ]),
        fetch: primaryFetch,
      },
    } as unknown as Guild;
    const client = {
      channels: {
        cache: new Map<string, unknown>(),
        fetch: fallbackFetch,
      },
    } as unknown as Client;

    // Cache hit returns immediately without fetching
    expect(await fetchSendableChannel(guild, 'c-hit')).toBe(sendableCached);
    expect(primaryFetch).not.toHaveBeenCalled();

    // Non-sendable cached channel is rejected without fetching
    expect(await fetchSendableChannel(guild, 'c-voice')).toBeNull();
    expect(primaryFetch).not.toHaveBeenCalled();

    // Cache miss falls back to primary fetch
    expect(await fetchSendableChannel(guild, 'c-fetch')).toBe(sendableFetched);
    expect(primaryFetch).toHaveBeenCalledWith('c-fetch');

    // Non-sendable fetched channel is rejected
    expect(await fetchSendableChannel(guild, 'c-cat')).toBeNull();

    // Primary null falls back to secondary source
    expect(await fetchSendableChannel(guild, 'c-fallback', client)).toBe(sendableFetched);
    expect(fallbackFetch).toHaveBeenCalledWith('c-fallback');

    // Fetch throw and null/empty IDs return null cleanly
    expect(await fetchSendableChannel(guild, 'c-err')).toBeNull();
    expect(await fetchSendableChannel(guild, null)).toBeNull();
    expect(await fetchSendableChannel(null, 'c-hit')).toBeNull();
  });

  it('reads optional modal fields safely, defers modals for write, and defaults module labels from MODULE_LABEL_MAP', async () => {
    const modal = {
      fields: {
        getTextInputValue: (id: string) => {
          if (id === 'present') return '  hello world  ';
          throw new Error('Field not found');
        },
      },
    } as unknown as ModalSubmitInteraction;
    expect(readOptionalModalField(modal, 'present')).toBe('hello world');
    expect(readOptionalModalField(modal, 'missing')).toBe('');

    const deferUpdate = vi.fn(async () => undefined);
    const deferReply = vi.fn(async () => undefined);
    const fromMsgModal = {
      isFromMessage: () => true,
      deferUpdate,
      deferReply,
    } as unknown as ModalSubmitInteraction;
    await deferModalForWrite(fromMsgModal);
    expect(deferUpdate).toHaveBeenCalledTimes(1);
    expect(deferReply).not.toHaveBeenCalled();

    const detachedModal = {
      isFromMessage: () => false,
      deferUpdate: vi.fn(async () => undefined),
      deferReply,
    } as unknown as ModalSubmitInteraction;
    await deferModalForWrite(detachedModal);
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });

    const ctx = createCtx();
    const cfg = ctx.repos.guildConfig.getOrCreate('g1');
    ctx.repos.guildConfig.updateModules('g1', { ...cfg.modules, worldEvents: false });

    expect(checkModuleDisabled(ctx, 'g1', 'worldEvents')).toContain(MODULE_LABEL_MAP.worldEvents);
    expect(checkModuleDisabled(ctx, 'g1', 'worldEvents', '自定义名')).toContain('自定义名');

    const slashReply = vi.fn(async () => undefined);
    const slashInteraction = {
      guildId: 'g1',
      reply: slashReply,
    } as unknown as ChatInputCommandInteraction;
    expect(await requireModuleEnabled(slashInteraction, ctx, 'worldEvents')).toBe(false);
    const replyDesc = (
      slashReply.mock.calls[0] as unknown as [
        { flags: number; embeds: Array<{ toJSON(): { description?: string } }> },
      ]
    )[0];
    expect(replyDesc.flags).toBe(MessageFlags.Ephemeral);
    expect(replyDesc.embeds[0]?.toJSON().description).toContain(MODULE_LABEL_MAP.worldEvents);

    ctx.db.close();
  });
});

describe('menu guards, super-admin tiering, confirm flows, role panel sync & channel selects', () => {
  it('enforces navigation/bag/shop module guards and preserves currency on reset_econ:confirm', async () => {
    const ctx = createCtx();
    const cfg = ctx.repos.guildConfig.getOrCreate('g1');
    ctx.repos.guildConfig.updateEconomy('g1', {
      ...cfg.economy,
      currencyName: '金豆',
      currencyEmoji: '🫘',
      robSuccessRate: 0.8,
    });
    ctx.repos.guildConfig.updateModules('g1', {
      ...cfg.modules,
      economy: false,
      fun: false,
    });

    const makeBtn = (customId: string, userId: string, superAdmin = false) => {
      const update = vi.fn(async () => undefined);
      const editReply = vi.fn(async () => undefined);
      const deferUpdate = vi.fn(async () => undefined);
      const interaction = {
        customId,
        guildId: 'g1',
        guild: { id: 'g1', name: 'Test', channels: { cache: new Map() } },
        channelId: 'c1',
        channel: { id: 'c1', isSendable: () => true, send: vi.fn(async () => ({ id: 'm1' })) },
        client: { channels: { cache: new Map(), fetch: vi.fn(async () => null) } },
        user: makeUser(userId),
        member: {
          id: userId,
          permissions: makePerms(superAdmin ? [PermissionFlagsBits.Administrator] : []),
          roles: { cache: new Map() },
        },
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        update,
        editReply,
        deferUpdate,
        reply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction & Interaction;
      return { interaction, update, editReply, deferUpdate };
    };

    // Nav guards block disabled economy/fun pages before entering
    for (const navId of ['menu:nav:shop', 'menu:nav:bag', 'menu:nav:slots', 'menu:nav:social', 'menu:bag:clear_title']) {
      const b = makeBtn(navId, 'u1');
      await routeInteraction(b.interaction, ctx);
      const desc = (b.update.mock.calls[0] as unknown as [{ embeds: Array<{ toJSON(): { description?: string } }> }])[0]
        .embeds[0]?.toJSON().description;
      expect(desc).toContain('已关闭');
    }

    // Modal shop_custom_title blocked when economy disabled
    const modalUpdate = vi.fn(async () => undefined);
    const customTitleModal = {
      customId: 'menu:modal_sub:shop_custom_title:1',
      guildId: 'g1',
      channelId: 'c1',
      user: makeUser('u1'),
      member: { id: 'u1', permissions: makePerms([]), roles: { cache: new Map() } },
      fields: { getTextInputValue: () => '称号' },
      replied: false,
      deferred: false,
      inCachedGuild: () => true,
      isFromMessage: () => true,
      isChatInputCommand: () => false,
      isButton: () => false,
      isStringSelectMenu: () => false,
      isUserSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isModalSubmit: () => true,
      isRepliable: () => true,
      update: modalUpdate,
      reply: vi.fn(async () => undefined),
    } as unknown as ModalSubmitInteraction & Interaction;
    await routeInteraction(customTitleModal, ctx);
    const modalDesc = (modalUpdate.mock.calls[0] as unknown as [{ embeds: Array<{ toJSON(): { description?: string } }> }])[0]
      .embeds[0]?.toJSON().description;
    expect(modalDesc).toContain('经济系统');

    // reset_econ two-step confirm preserves currencyName & currencyEmoji (P2-9)
    const step1 = makeBtn('menu:admin:reset_econ', 'super1', true);
    await routeInteraction(step1.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate('g1').economy.robSuccessRate).toBe(0.8);

    const step2 = makeBtn('menu:admin:reset_econ:confirm', 'super1', true);
    await routeInteraction(step2.interaction, ctx);
    const afterReset = ctx.repos.guildConfig.getOrCreate('g1').economy;
    expect(afterReset.robSuccessRate).toBe(0.45);
    expect(afterReset.currencyName).toBe('金豆');
    expect(afterReset.currencyEmoji).toBe('🫘');

    ctx.db.close();
  });

  it('validates role panel emojis & strict enums, auto-syncs channel card on mutations, and handles admin channel selects', async () => {
    const ctx = createCtx();
    ctx.repos.guildConfig.updateAdminUsers('g1', ['admin1']);

    const editedPayloads: Array<{ components?: unknown[]; embeds?: unknown[] }> = [];
    const mockChannelMsg = {
      id: 'rp-msg-1',
      edit: vi.fn(async (p: { components?: unknown[]; embeds?: unknown[] }) => {
        editedPayloads.push(p);
      }),
    };
    const mockTextChannel = {
      id: 'c1',
      isSendable: () => true,
      isTextBased: () => true,
      send: vi.fn(async () => ({ id: 'rp-msg-1' })),
      messages: { fetch: vi.fn(async () => mockChannelMsg) },
    };
    const channelsCache = new Map([['c1', mockTextChannel]]);

    const makeModal = (customId: string, fields: Record<string, string>) => {
      const update = vi.fn(async () => undefined);
      const editReply = vi.fn(async () => undefined);
      const deferUpdate = vi.fn(async () => undefined);
      const interaction = {
        customId,
        guildId: 'g1',
        guild: { id: 'g1', name: 'Test', channels: { cache: channelsCache } },
        channelId: 'c1',
        channel: mockTextChannel,
        client: { channels: { cache: channelsCache, fetch: vi.fn(async () => mockTextChannel) } },
        user: makeUser('admin1'),
        member: { id: 'admin1', permissions: makePerms([]), roles: { cache: new Map() } },
        fields: { getTextInputValue: (k: string) => fields[k] ?? '' },
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        isFromMessage: () => true,
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => true,
        isRepliable: () => true,
        update,
        editReply,
        deferUpdate,
        deferReply: vi.fn(async () => undefined),
        reply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ModalSubmitInteraction & Interaction;
      return { interaction, update, editReply, deferUpdate };
    };

    // Strict enum rejection for admin_rp_create & admin_shop_special
    const badPanel = makeModal('menu:modal_sub:admin_rp_create', {
      title: '测试面板',
      description: '说明',
      selectionMode: '随便填',
      displayMode: '按钮',
    });
    await routeInteraction(badPanel.interaction, ctx);
    expect(ctx.services.rolePanel.listPanels('g1')).toHaveLength(0);

    const badSpecial = makeModal('menu:modal_sub:admin_shop_special', {
      kind: '未知类型',
      name: '神秘物',
      price: '500',
    });
    await routeInteraction(badSpecial.interaction, ctx);
    expect(ctx.services.shop.listItems('g1')).toHaveLength(0);

    const cheapBox = makeModal('menu:modal_sub:admin_shop_special', {
      kind: '盲盒',
      name: '0元盲盒',
      price: '0',
    });
    await routeInteraction(cheapBox.interaction, ctx);
    expect(ctx.services.shop.listItems('g1')).toHaveLength(0);

    // Create valid panel, reject invalid emoji, accept valid emoji & publish
    const panel = ctx.services.rolePanel.createPanel({
      guildId: 'g1',
      title: '兴趣标签',
      description: '选标签',
      displayMode: 'button',
      selectionMode: 'multi',
    });

    const badEmoji = makeModal(`menu:modal_sub:admin_rp_add:${panel.id}:r1`, {
      label: '游戏',
      emoji: 'not-an-emoji',
      description: '',
    });
    await routeInteraction(badEmoji.interaction, ctx);
    expect(ctx.services.rolePanel.getPanelWithOptions('g1', panel.id)?.options).toHaveLength(0);

    const okEmoji = makeModal(`menu:modal_sub:admin_rp_add:${panel.id}:r1`, {
      label: '游戏',
      emoji: '🎮',
      description: '',
    });
    await routeInteraction(okEmoji.interaction, ctx);
    expect(ctx.services.rolePanel.getPanelWithOptions('g1', panel.id)?.options).toHaveLength(1);

    // Bind published channel message, then add another option -> auto-syncs channel card
    ctx.services.rolePanel.setPanelMessage(panel.id, 'c1', 'rp-msg-1');
    const customEmojiAdd = makeModal(`menu:modal_sub:admin_rp_add:${panel.id}:r2`, {
      label: '音乐',
      emoji: '<:music:123456789012345678>',
      description: '',
    });
    await routeInteraction(customEmojiAdd.interaction, ctx);
    expect(customEmojiAdd.deferUpdate).toHaveBeenCalledTimes(1);
    expect(mockChannelMsg.edit).toHaveBeenCalledTimes(1);

    // Toggle display mode -> auto-syncs channel card
    const toggleDisplay = {
      customId: `menu:admin:rp_toggle_display:${panel.id}`,
      guildId: 'g1',
      guild: { id: 'g1', name: 'Test', channels: { cache: channelsCache } },
      channelId: 'c1',
      channel: mockTextChannel,
      client: { channels: { cache: channelsCache, fetch: vi.fn(async () => mockTextChannel) } },
      user: makeUser('admin1'),
      member: { id: 'admin1', permissions: makePerms([]), roles: { cache: new Map() } },
      replied: false,
      deferred: false,
      inCachedGuild: () => true,
      isChatInputCommand: () => false,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isUserSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isModalSubmit: () => false,
      isRepliable: () => true,
      update: vi.fn(async () => undefined),
      deferUpdate: vi.fn(async () => undefined),
      editReply: vi.fn(async () => undefined),
      reply: vi.fn(async () => undefined),
      followUp: vi.fn(async () => undefined),
    } as unknown as ButtonInteraction & Interaction;
    await routeInteraction(toggleDisplay, ctx);
    expect(mockChannelMsg.edit).toHaveBeenCalledTimes(2);

    // Confirm delete -> clears buttons on published channel card
    const deleteConfirm = {
      ...(toggleDisplay as unknown as Record<string, unknown>),
      customId: `menu:admin:rp_delete:${panel.id}:confirm`,
    } as unknown as ButtonInteraction & Interaction;
    await routeInteraction(deleteConfirm, ctx);
    expect(mockChannelMsg.edit).toHaveBeenCalledTimes(3);
    expect(editedPayloads[2]?.components).toEqual([]);

    // ChannelSelectMenu for admin_lvl_announce, admin_games_event, and admin_ai_allowed
    const runChanSelect = async (customId: string, values: string[]) => {
      const update = vi.fn(async () => undefined);
      const interaction = {
        customId,
        values,
        guildId: 'g1',
        channelId: 'c1',
        user: makeUser('admin1'),
        member: { id: 'admin1', permissions: makePerms([]), roles: { cache: new Map() } },
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => true,
        isModalSubmit: () => false,
        isRepliable: () => true,
        update,
        reply: vi.fn(async () => undefined),
      } as unknown as ChannelSelectMenuInteraction & Interaction;
      await routeInteraction(interaction, ctx);
      expect(update).toHaveBeenCalledTimes(1);
    };

    await runChanSelect('menu:chan:admin_lvl_announce', ['ch-lvl-1']);
    expect(ctx.repos.guildConfig.getOrCreate('g1').leveling.announceChannelId).toBe('ch-lvl-1');
    await runChanSelect('menu:chan:admin_lvl_announce', []);
    expect(ctx.repos.guildConfig.getOrCreate('g1').leveling.announceChannelId).toBeNull();

    await runChanSelect('menu:chan:admin_games_event', ['ch-ev-1']);
    expect(ctx.repos.guildConfig.getOrCreate('g1').games.eventChannelId).toBe('ch-ev-1');

    await runChanSelect('menu:chan:admin_ai_allowed', ['ch-ai-1', 'ch-ai-2']);
    expect(ctx.repos.guildConfig.getOrCreate('g1').ai.allowedChannelIds).toEqual([
      'ch-ai-1',
      'ch-ai-2',
    ]);

    ctx.db.close();
  });
});

describe('background timers hardening (ready.ts)', () => {
  it('blocks solo voice XP (<2 humans) and serverMute+serverDeaf, awards 2+ active humans, and isolates errors', () => {
    const ctx = createCtx();
    const awardSpy = vi.spyOn(ctx.services.leveling, 'awardVoiceXp');

    const makeChannelMembers = (members: Array<{ id: string; bot: boolean }>) => ({
      filter: (fn: (m: { user: { bot: boolean } }) => boolean) => {
        const filtered = members.filter((m) => fn({ user: { bot: m.bot } }));
        return { size: filtered.length };
      },
    });

    const voiceStates = new Map([
      // Solo human -> must NOT get XP
      [
        'solo-u',
        {
          channelId: 'vc-solo',
          selfMute: false,
          selfDeaf: false,
          serverMute: false,
          serverDeaf: false,
          member: { id: 'solo-u', user: { bot: false } },
          channel: { members: makeChannelMembers([{ id: 'solo-u', bot: false }]) },
        },
      ],
      // Server muted & deafened in 2-person channel -> must NOT get XP
      [
        'muted-u',
        {
          channelId: 'vc-pair',
          selfMute: false,
          selfDeaf: false,
          serverMute: true,
          serverDeaf: true,
          member: { id: 'muted-u', user: { bot: false } },
          channel: {
            members: makeChannelMembers([
              { id: 'muted-u', bot: false },
              { id: 'active-u', bot: false },
            ]),
          },
        },
      ],
      // Active human in 2-person channel -> MUST get XP
      [
        'active-u',
        {
          channelId: 'vc-pair',
          selfMute: false,
          selfDeaf: false,
          serverMute: false,
          serverDeaf: false,
          member: { id: 'active-u', user: { bot: false } },
          channel: {
            members: makeChannelMembers([
              { id: 'muted-u', bot: false },
              { id: 'active-u', bot: false },
            ]),
          },
        },
      ],
    ]);

    const fakeClient = {
      guilds: {
        cache: new Map([
          [
            'g1',
            {
              id: 'g1',
              afkChannelId: 'vc-afk',
              voiceStates: { cache: voiceStates },
            },
          ],
        ]),
      },
    } as unknown as Client;

    runVoiceXpTick(fakeClient, ctx);
    expect(awardSpy).toHaveBeenCalledTimes(1);
    expect(awardSpy).toHaveBeenCalledWith('g1', 'active-u');
    ctx.db.close();
  });

  it('fetches uncached/thread giveaway channels, isolates item errors in giveaway/redpacket/games ticks, and prunes old monitor logs', async () => {
    const ctx = createCtx();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // Two due giveaways: #1 throws during finalize, #2 succeeds in uncached thread channel
    const g1 = ctx.services.giveaway.createGiveaway({
      guildId: 'g1',
      channelId: 'thread-99',
      messageId: 'gw-msg-1',
      hostId: 'host1',
      prize: '异常奖品',
      winnerCount: 1,
      minLevel: 0,
      requiredRoleId: null,
      endsAt: Date.now() - 10_000,
    });
    const g2 = ctx.services.giveaway.createGiveaway({
      guildId: 'g1',
      channelId: 'thread-99',
      messageId: 'gw-msg-2',
      hostId: 'host1',
      prize: '帖子大奖',
      winnerCount: 1,
      minLevel: 0,
      requiredRoleId: null,
      endsAt: Date.now() - 5_000,
    });
    ctx.repos.giveaway.addEntry(g2.id, 'winner-1');

    const origFinalize = ctx.services.giveaway.finalizeGiveaway.bind(ctx.services.giveaway);
    vi.spyOn(ctx.services.giveaway, 'finalizeGiveaway').mockImplementation((id: number) => {
      if (id === g1.id) throw new Error('simulated db error');
      return origFinalize(id);
    });

    const threadEdit = vi.fn(async () => undefined);
    const threadSend = vi.fn(async () => undefined);
    const threadChannel = {
      id: 'thread-99',
      isTextBased: () => true,
      isSendable: () => true,
      messages: { fetch: vi.fn(async () => ({ edit: threadEdit })) },
      send: threadSend,
    };

    const fakeClient = {
      guilds: {
        cache: new Map([
          [
            'g1',
            {
              id: 'g1',
              channels: {
                cache: new Map(),
                fetch: vi.fn(async () => threadChannel),
              },
            },
          ],
        ]),
      },
      channels: {
        cache: new Map(),
        fetch: vi.fn(async () => null),
      },
    } as unknown as Client;

    await expect(runGiveawayTick(fakeClient, ctx)).resolves.toBeUndefined();
    expect(threadEdit).toHaveBeenCalledTimes(1);
    expect(threadSend).toHaveBeenCalledTimes(1);
    expect((threadSend.mock.calls[0] as unknown as [string])[0]).toContain('<@winner-1>');

    // RedPacket tick & Games tick do not throw even when services throw
    vi.spyOn(ctx.services.multiplayer, 'expireDueRedPackets').mockImplementation(() => {
      throw new Error('rp boom');
    });
    await expect(runRedPacketTick(fakeClient, ctx)).resolves.toBeUndefined();

    // Auto-settlement of due RPG public trial edits the card and sends celebration notice
    const trialNow = Date.now();
    ctx.services.rpg.chooseOrSwitchClass('g1', 'trial-u', 'warrior');
    ctx.repos.rpg.saveCharacter({
      ...ctx.services.rpg.getOrCreateCharacter('g1', 'trial-u'),
      level: 9,
      xp: 3500,
    });
    const startedTrial = ctx.services.rpg.startPublicBreakthroughTrial('g1', 'thread-99', 'trial-u', trialNow - 120_000);
    if (startedTrial.ok) {
      ctx.services.rpg.bindTrialMessage(startedTrial.trial.id, 'trial-msg-1', 'thread-99');
    }
    const origSettleDue = ctx.services.rpg.settleDuePublicTrials.bind(ctx.services.rpg);
    vi.spyOn(ctx.services.rpg, 'settleDuePublicTrials').mockImplementationOnce(() =>
      origSettleDue(trialNow, () => 0.0),
    );

    vi.spyOn(ctx.services.chaos, 'processTimedOutRoulettes').mockImplementation(() => {
      throw new Error('roulette boom');
    });
    const bombSpy = vi.spyOn(ctx.services.chaos, 'expireDueNumberBombs').mockReturnValue([]);
    await expect(runGamesTick(fakeClient, ctx)).resolves.toBeUndefined();
    expect(bombSpy).toHaveBeenCalledTimes(1);
    expect(threadEdit).toHaveBeenCalledTimes(2);
    expect(threadSend).toHaveBeenCalledTimes(2);

    // Monitor prune deletes logs older than MONITOR_RETENTION_MS and keeps fresh ones
    const now = Date.now();
    ctx.repos.monitor.record({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      userName: 'old',
      interactionType: 'button',
      interactionKey: 'old:btn',
      status: 'ok',
      durationMs: 10,
      createdAt: now - MONITOR_RETENTION_MS - 60_000,
    });
    ctx.repos.monitor.record({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      userName: 'new',
      interactionType: 'button',
      interactionKey: 'new:btn',
      status: 'ok',
      durationMs: 10,
      createdAt: now - 60_000,
    });
    const pruned = runMonitorPruneTick(ctx, now);
    expect(pruned).toBe(1);
    const remaining = ctx.repos.monitor.listRecent('g1', { limit: 10 });
    expect(remaining.map((r) => r.interactionKey)).toEqual(['new:btn']);

    errSpy.mockRestore();
    ctx.db.close();
  });

  it('invokes ctx.repos.duel.cleanupOldFinished during runGamesTick to prune >7d finished duels while keeping fresh/pending ones', async () => {
    const ctx = createCtx();
    const nowMs = Date.UTC(2026, 6, 15, 12, 0, 0);
    const sevenDaysMs = 7 * 86_400_000;

    ctx.repos.duel.create({
      id: 'duel-old-finished',
      guildId: 'g1',
      channelId: 'c1',
      challengerId: 'u1',
      opponentId: 'u2',
      bet: 100,
      status: 'settled',
      createdAt: nowMs - sevenDaysMs - 1000,
      expiresAt: nowMs - sevenDaysMs - 500,
    });
    ctx.repos.duel.create({
      id: 'duel-recent-finished',
      guildId: 'g1',
      channelId: 'c1',
      challengerId: 'u1',
      opponentId: 'u2',
      bet: 100,
      status: 'settled',
      createdAt: nowMs - 86_400_000,
      expiresAt: nowMs - 80_000_000,
    });
    ctx.repos.duel.create({
      id: 'duel-active-pending',
      guildId: 'g1',
      channelId: 'c1',
      challengerId: 'u1',
      opponentId: 'u2',
      bet: 100,
      status: 'pending',
      createdAt: nowMs - sevenDaysMs - 1000,
      expiresAt: nowMs + 60_000,
    });

    const cleanupSpy = vi.spyOn(ctx.repos.duel, 'cleanupOldFinished');
    const emptyClient = {
      guilds: { cache: new Map() },
      channels: { cache: new Map(), fetch: vi.fn(async () => null) },
    } as unknown as Client;

    await runGamesTick(emptyClient, ctx, nowMs);

    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(cleanupSpy).toHaveBeenCalledWith(nowMs - sevenDaysMs);
    expect(ctx.repos.duel.getById('duel-old-finished')).toBeNull();
    expect(ctx.repos.duel.getById('duel-recent-finished')).not.toBeNull();
    expect(ctx.repos.duel.getById('duel-active-pending')).not.toBeNull();

    // Isolated try/catch ensures cleanup failure does not break subsequent steps
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    cleanupSpy.mockImplementationOnce(() => {
      throw new Error('cleanup boom');
    });
    const rpsSpy = vi.spyOn(ctx.services.duelArena, 'processTimedOutRpsDuels');
    await expect(runGamesTick(emptyClient, ctx, nowMs)).resolves.toBeUndefined();
    expect(rpsSpy).toHaveBeenCalledTimes(1);

    errSpy.mockRestore();
    ctx.db.close();
  });
});
