import type { ButtonInteraction } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  createDefaultGuildConfig,
  DEFAULT_AI_CONFIG,
  DEFAULT_CREDIT_LOAN_CONFIG,
  DEFAULT_GAMES_CONFIG,
  DEFAULT_LEVELING_CONFIG,
  DEFAULT_RPG_CONFIG,
} from '../../src/config/defaults.js';
import type { AppContext } from '../../src/core/context.js';
import type { RpgTrial } from '../../src/db/repositories/rpgRepo.js';
import { buildAiParamsModal } from '../../src/interactions/aiMenu/aiModals.js';
import {
  buildCreditLoanConfigModal,
  buildEditCardModal,
  buildHustleConfigModal,
  buildLevelMsgModal,
  buildLevelRewardAddModal,
  buildRpgConfigModal,
} from '../../src/interactions/configMenu/configModalBuilders.js';
import {
  buildShopCreateModal,
  buildShopRoleModal,
} from '../../src/interactions/configMenu/configShopModalBuilders.js';
import { isValidPropKey } from '../../src/interactions/gamesMenu/gamesLaunchHelpers.js';
import {
  buildAdminBountyModal,
  buildAdminEventsModal,
  buildAdminPetsCpModal,
  buildAdminPropsModal,
  buildNumberBombModal,
  buildPetOpenBattleModal,
  buildPetRenameModal,
  buildRouletteModal,
  buildTextModal,
} from '../../src/interactions/gamesMenu/gamesModalBuilders.js';
import { tryHandleGamesMenuButton } from '../../src/interactions/gamesMenu/gamesMenuDispatch.js';
import { handleRpgButton } from '../../src/interactions/rpgHandler.js';
import type { MenuActor } from '../../src/ui/menuShared.js';
import { buildRpgDuelBetModal } from '../../src/ui/rpg/rpgPvpViews.js';
import { createTestCtx } from '../helpers/testContext.js';

interface MockPayload {
  embeds?: Array<{ toJSON(): { title?: string; description?: string } }>;
}

const ADMIN_ACTOR: MenuActor = {
  id: 'u-admin',
  displayName: 'AdminUser',
  avatarUrl: 'https://example.com/a.png',
  isAdmin: true,
  isSuperAdmin: true,
};

const NORMAL_ACTOR: MenuActor = {
  id: 'u-user',
  displayName: 'NormalUser',
  avatarUrl: 'https://example.com/u.png',
  isAdmin: false,
  isSuperAdmin: false,
};

function getEmbedDesc(payload: MockPayload | undefined): string {
  return payload?.embeds?.[0]?.toJSON().description ?? '';
}

describe('modal builders & truncateText(45) guard', () => {
  it('truncates long modal title and text input label to <= 45 chars in gamesModalBuilders and duel bet modal', () => {
    const longTitle =
      '这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的标题超过45字';
    const longLabel =
      '这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的标签超过45字';
    const modal = buildTextModal({
      customId: 'menu:modal_sub:test',
      title: longTitle,
      fieldId: 'val',
      label: longLabel,
      placeholder: 'hint',
    });
    const json = modal.toJSON();
    expect(json.title.length).toBeLessThanOrEqual(45);
    const firstRow = json.components[0];
    const input = firstRow && 'components' in firstRow ? firstRow.components[0] : undefined;
    expect(
      input && 'label' in input && typeof input.label === 'string' ? input.label.length : 999,
    ).toBeLessThanOrEqual(45);

    const longCurrency = '超级无敌究极宇宙闪耀星辰皇家帝国传奇金币单位名称测试超长字符串';
    const duelModal = buildRpgDuelBetModal('equalized', 'u-target-9', longCurrency).toJSON();
    expect(duelModal.title.length).toBeLessThanOrEqual(45);
    const duelRow = duelModal.components[0];
    const duelInput = duelRow && 'components' in duelRow ? duelRow.components[0] : undefined;
    expect(
      duelInput && 'label' in duelInput && typeof duelInput.label === 'string'
        ? duelInput.label.length
        : 999,
    ).toBeLessThanOrEqual(45);
  });

  it('builds all config and shop modals with valid customIds and titles <= 45 chars', () => {
    const ctx = createTestCtx();
    const guildId = 'g-modal';
    ctx.repos.guildConfig.updateLeveling(guildId, {
      ...DEFAULT_LEVELING_CONFIG,
      statName: '超长自定义数值属性名称测试长度截断',
    });

    const shopTypes = [
      'admin_shop_title',
      'admin_shop_boost',
      'admin_shop_stat',
      'admin_shop_pet',
      'admin_shop_special',
    ];
    for (const modalType of shopTypes) {
      const json = buildShopCreateModal(modalType, ctx, guildId).toJSON();
      expect(json.custom_id).toBe(`menu:modal_sub:${modalType}`);
      expect(json.title.length).toBeLessThanOrEqual(45);
      expect(json.components.length).toBeGreaterThanOrEqual(4);
    }

    expect(buildShopRoleModal('r-1', '身份组：VIP').toJSON().custom_id).toBe(
      'menu:modal_sub:admin_shop_role:r-1',
    );
    expect(
      buildEditCardModal({ cardNickname: 'A', cardTag: null, cardBio: null, cardColor: '#FF0000' })
        .toJSON()
        .custom_id,
    ).toBe('menu:modal_sub:edit_card');
    expect(buildLevelMsgModal('Title', '{user}').toJSON().custom_id).toBe(
      'menu:modal_sub:admin_lvl_msg',
    );
    expect(buildCreditLoanConfigModal(DEFAULT_CREDIT_LOAN_CONFIG).toJSON().custom_id).toBe(
      'menu:modal_sub:admin_cl_loan',
    );
    expect(buildHustleConfigModal(DEFAULT_CREDIT_LOAN_CONFIG).toJSON().custom_id).toBe(
      'menu:modal_sub:admin_cl_hustle',
    );
    expect(buildRpgConfigModal(DEFAULT_RPG_CONFIG).toJSON().custom_id).toBe(
      'menu:modal_sub:admin_rpg_cfg',
    );
    expect(buildLevelRewardAddModal('r-2').toJSON().custom_id).toBe(
      'menu:modal_sub:admin_lvl_reward_add:r-2',
    );
    ctx.db.close();
  });

  it('builds all games modals with expected customIds and field counts', () => {
    expect(buildRouletteModal('金币').toJSON().custom_id).toBe('menu:modal_sub:roulette');
    expect(buildNumberBombModal('金币').toJSON().custom_id).toBe('menu:modal_sub:bomb');
    expect(buildPetRenameModal('旺财').toJSON().custom_id).toBe('menu:modal_sub:pet_rename');
    expect(buildPetOpenBattleModal('金币').toJSON().custom_id).toBe(
      'menu:modal_sub:pet_open_battle',
    );
    expect(buildAdminPropsModal(DEFAULT_GAMES_CONFIG).toJSON().components).toHaveLength(5);
    expect(buildAdminEventsModal(DEFAULT_GAMES_CONFIG).toJSON().components).toHaveLength(5);
    expect(buildAdminPetsCpModal(DEFAULT_GAMES_CONFIG).toJSON().components).toHaveLength(5);
    expect(buildAdminBountyModal(DEFAULT_GAMES_CONFIG).toJSON().components).toHaveLength(2);
    expect(isValidPropKey('trap')).toBe(true);
    expect(isValidPropKey('unknown_prop')).toBe(false);
  });

  it('uses paid/gemini-4-carbon as the example placeholder in buildAiParamsModal when defaultModel is empty', () => {
    const fallbackModal = buildAiParamsModal(DEFAULT_AI_CONFIG, '').toJSON();
    expect(fallbackModal.custom_id).toBe('menu:modal_sub:admin_ai_params');
    expect(fallbackModal.title.length).toBeLessThanOrEqual(45);
    const firstRow = fallbackModal.components[0];
    const modelInput = firstRow && 'components' in firstRow ? firstRow.components[0] : undefined;
    expect(modelInput && 'placeholder' in modelInput ? modelInput.placeholder : '').toContain(
      'paid/gemini-4-carbon',
    );

    const configuredModal = buildAiParamsModal(DEFAULT_AI_CONFIG, 'paid/gemini-4-carbon').toJSON();
    const configuredRow = configuredModal.components[0];
    const configuredInput =
      configuredRow && 'components' in configuredRow ? configuredRow.components[0] : undefined;
    expect(
      configuredInput && 'placeholder' in configuredInput ? configuredInput.placeholder : '',
    ).toContain('默认: paid/gemini-4-carbon');
  });
});

describe('10062 reply-first & #游戏聊天 channel isolation guards', () => {
  it('never edits original card on chest already_claimed or boss cooldown (10062 protection)', async () => {
    const ctx = createTestCtx();
    const guildId = 'g-10062';

    const chest = ctx.services.worldEvent.spawnChest(guildId, 'ch-game');
    ctx.services.worldEvent.bindWorldEventMessage(chest.id, 'msg-chest', 'ch-game');
    ctx.services.worldEvent.claimChest(chest.id, NORMAL_ACTOR.id);

    const editSpy = vi.fn(async () => undefined);
    const channelMock = {
      id: 'ch-game',
      isTextBased: () => true,
      isSendable: () => true,
      messages: {
        fetch: vi.fn(async () => ({ edit: editSpy })),
      },
    };
    const btnInteraction = {
      channelId: 'ch-game',
      guild: {
        channels: {
          cache: new Map([['ch-game', channelMock]]),
        },
      },
      client: {
        channels: {
          cache: new Map([['ch-game', channelMock]]),
        },
      },
      update: vi.fn(async () => undefined),
    } as unknown as ButtonInteraction;

    await tryHandleGamesMenuButton(btnInteraction, ctx, guildId, NORMAL_ACTOR, [
      'menu',
      'world',
      'claim_chest',
      String(chest.id),
    ]);
    expect(editSpy).not.toHaveBeenCalled();

    // Expire chest so we can spawn boss and test cooldown without editing card
    ctx.repos.worldEvent.saveWorldEvent({ ...chest, status: 'expired' });
    const boss = ctx.services.worldEvent.spawnBoss(guildId, 'ch-game');
    ctx.services.worldEvent.bindWorldEventMessage(boss.id, 'msg-boss', 'ch-game');
    ctx.services.worldEvent.attackBoss(boss.id, NORMAL_ACTOR.id, 'normal');

    await tryHandleGamesMenuButton(btnInteraction, ctx, guildId, NORMAL_ACTOR, [
      'menu',
      'world',
      'boss_hit',
      String(boss.id),
      'normal',
    ]);
    expect(editSpy).not.toHaveBeenCalled();
    ctx.db.close();
  });

  it('isolates manual world event spawn to #游戏聊天 and refuses fallback when missing', async () => {
    const ctx = createTestCtx();
    const guildId = 'g-iso';
    const updated: MockPayload[] = [];

    const noGameChatBtn = {
      channelId: 'ch-other',
      guild: { channels: { cache: new Map() } },
      client: { channels: { cache: new Map(), fetch: vi.fn(async () => null) } },
      update: vi.fn(async (payload: MockPayload) => {
        updated.push(payload);
      }),
    } as unknown as ButtonInteraction;

    expect(
      await tryHandleGamesMenuButton(noGameChatBtn, ctx, guildId, ADMIN_ACTOR, [
        'menu',
        'world',
        'spawn_chest',
      ]),
    ).toBe(true);
    expect(getEmbedDesc(updated[0])).toContain('#游戏聊天');
    expect(ctx.services.worldEvent.listActiveWorldEvents(guildId)).toHaveLength(0);
    ctx.db.close();
  });

  it('replies ephemeral before any card edit on rpg:trial_help !res.ok (10062 guard)', async () => {
    const callOrder: string[] = [];
    const reply = vi.fn(async () => {
      callOrder.push('reply');
    });
    const edit = vi.fn(async () => {
      callOrder.push('edit');
    });
    const fakeInteraction = {
      guildId: 'g1',
      customId: 'rpg:trial_help:7',
      user: { id: 'u1' },
      reply,
      message: { edit },
    } as unknown as ButtonInteraction;

    const fakeCtxOwn = {
      repos: {
        guildConfig: {
          getOrCreate: () => createDefaultGuildConfig('g1'),
        },
      },
      services: {
        rpg: {
          interactPublicTrial: () => ({ ok: false as const, reason: 'own_trial' as const }),
          getTrialById: vi.fn(),
        },
      },
    } as unknown as AppContext;

    await handleRpgButton(fakeInteraction, fakeCtxOwn);
    expect(callOrder).toEqual(['reply']);
    expect(edit).not.toHaveBeenCalled();

    // already_resolved: replies FIRST, then edits expired trial card
    callOrder.length = 0;
    const resolvedTrial: RpgTrial = {
      id: 7,
      guildId: 'g1',
      channelId: 'ch-game',
      messageId: 'm1',
      userId: 'u2',
      fromLevel: 9,
      targetTier: 2,
      baseChanceBp: 6500,
      pillsUsed: 0,
      usedGuard: false,
      supporters: [],
      saboteurs: [],
      status: 'succeeded',
      resultSummary: 'done',
      createdAt: 1_700_000_000_000,
      expiresAt: 1_700_000_060_000,
      resolvedAt: 1_700_000_050_000,
    };
    const fakeCtxResolved = {
      repos: {
        guildConfig: {
          getOrCreate: () => createDefaultGuildConfig('g1'),
        },
      },
      services: {
        rpg: {
          interactPublicTrial: () => ({ ok: false as const, reason: 'already_resolved' as const }),
          getTrialById: () => resolvedTrial,
        },
      },
    } as unknown as AppContext;

    await handleRpgButton(fakeInteraction, fakeCtxResolved);
    expect(callOrder).toEqual(['reply', 'edit']);
  });
});
