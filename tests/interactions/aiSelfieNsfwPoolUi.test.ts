import type {
  APIActionRowComponent,
  APIMessageActionRowComponent,
  APIStringSelectComponent,
  ButtonInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { CreditLoanRepo } from '../../src/db/repositories/creditLoanRepo.js';
import { FunRepo } from '../../src/db/repositories/funRepo.js';
import { GiveawayRepo } from '../../src/db/repositories/giveawayRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { InviteRepo } from '../../src/db/repositories/inviteRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { RedPacketRepo } from '../../src/db/repositories/redPacketRepo.js';
import { RolePanelRepo } from '../../src/db/repositories/rolePanelRepo.js';
import { RpgRepo } from '../../src/db/repositories/rpgRepo.js';
import { ShopRepo } from '../../src/db/repositories/shopRepo.js';
import { SocialPetRepo } from '../../src/db/repositories/socialPetRepo.js';
import { TicketRepo } from '../../src/db/repositories/ticketRepo.js';
import { WorldEventRepo } from '../../src/db/repositories/worldEventRepo.js';
import { tryHandleAiMenuButton } from '../../src/interactions/aiMenu/aiButtons.js';
import { tryHandleAiMenuStringSelect } from '../../src/interactions/aiMenu/aiStringSelects.js';
import type { AiOcProfile, AiSelfieConfig, OcOutfitPreset } from '../../src/services/aiOcSelfie.js';
import { AiService } from '../../src/services/aiService.js';
import { BlackjackManager } from '../../src/services/blackjackService.js';
import { ChaosService } from '../../src/services/chaosService.js';
import { CreditLoanService } from '../../src/services/creditLoanService.js';
import { EconomyService } from '../../src/services/economyService.js';
import { FunService } from '../../src/services/funService.js';
import { GiveawayService } from '../../src/services/giveawayService.js';
import { InviteService } from '../../src/services/inviteService.js';
import { LevelingService } from '../../src/services/levelingService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { MultiplayerService } from '../../src/services/multiplayerService.js';
import { RolePanelService } from '../../src/services/rolePanelService.js';
import { RpgService } from '../../src/services/rpgService.js';
import { ShopService } from '../../src/services/shopService.js';
import { SocialPetService } from '../../src/services/socialPetService.js';
import { TicketService } from '../../src/services/ticketService.js';
import { WorldEventService } from '../../src/services/worldEventService.js';
import { buildAdminAiView } from '../../src/ui/aiAdminMenuBuilder.js';
import type { AppContext } from '../../src/ui/embeds.js';
import type { BuiltMenuMessage, MenuActor } from '../../src/ui/menuShared.js';

type OutfitWithOptionalPool = OcOutfitPreset & { ootdPool?: 'sfw' | 'nsfw' };

const ADMIN_ACTOR: MenuActor = {
  userId: 'admin-1',
  displayName: 'AdminTester',
  isAdmin: true,
};

function makeOutfit(
  id: string,
  name: string,
  opts: { ootdEligible: boolean; ootdPool?: 'sfw' | 'nsfw' },
): OutfitWithOptionalPool {
  return {
    id,
    name,
    summaryZh: `${name}简介`,
    ootdEligible: opts.ootdEligible,
    ...(opts.ootdPool ? { ootdPool: opts.ootdPool } : {}),
    costumePortrait: `${id} portrait,`,
    costumeUpper: `${id} upper,`,
    costumeFull: `${id} full,`,
    silhouetteGuard: '',
  };
}

function makeFourteenOutfitProfile(id = 'oc_test', name = '测试自设'): AiOcProfile {
  const sfwOutfits: OutfitWithOptionalPool[] = [
    makeOutfit('sfw_1', '清纯水手服', { ootdEligible: true, ootdPool: 'sfw' }),
    makeOutfit('sfw_2', '春日针织开衫', { ootdEligible: true, ootdPool: 'sfw' }),
    makeOutfit('sfw_3', '夏日白裙', { ootdEligible: true, ootdPool: 'sfw' }),
    makeOutfit('sfw_4', '学院格纹裙', { ootdEligible: true, ootdPool: 'sfw' }),
    makeOutfit('sfw_5', '咖啡店女仆', { ootdEligible: true, ootdPool: 'sfw' }),
    // Omitted ootdPool with ootdEligible: true -> falls back to 'sfw'
    makeOutfit('sfw_6', '居家针织衫', { ootdEligible: true }),
  ];

  const nsfwOutfits: OutfitWithOptionalPool[] = [
    makeOutfit('nsfw_1', '暗夜兔女郎', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_2', '透视黑蕾丝', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_3', '高叉旗袍', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_4', '魅魔系带装', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_5', '纯欲白衬衫', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_6', '禁欲修女服', { ootdEligible: false, ootdPool: 'nsfw' }),
    makeOutfit('nsfw_7', '湿身死库水', { ootdEligible: false, ootdPool: 'nsfw' }),
    // Omitted ootdPool with ootdEligible: false -> falls back to 'nsfw'
    makeOutfit('nsfw_8', '红绳情趣内衣', { ootdEligible: false }),
  ];

  const outfits: readonly OcOutfitPreset[] = [...sfwOutfits, ...nsfwOutfits];

  return {
    id,
    name,
    description: `${name}描述`,
    visualSummaryZh: `${name}外观`,
    appearance: 'girl, long silver hair, blue eyes,',
    costumePortrait: outfits[0]!.costumePortrait,
    costumeUpper: outfits[0]!.costumeUpper,
    costumeFull: outfits[0]!.costumeFull,
    silhouetteGuard: '',
    defaultThemeHint: 'soft ambient lighting',
    outfits,
  };
}

function resolvePoolForTest(outfit: OutfitWithOptionalPool): 'sfw' | 'nsfw' {
  return outfit.ootdPool ?? (outfit.ootdEligible === false ? 'nsfw' : 'sfw');
}

function createCtxWithProfiles(profiles: readonly AiOcProfile[]): AppContext {
  const db = createDatabase(':memory:');
  const guildConfig = new GuildConfigRepo(db);
  const profile = new ProfileRepo(db);
  const shop = new ShopRepo(db);
  const fun = new FunRepo(db);
  const ticket = new TicketRepo(db);
  const giveaway = new GiveawayRepo(db);
  const invite = new InviteRepo(db);
  const rolePanel = new RolePanelRepo(db);
  const redPacket = new RedPacketRepo(db);
  const chaos = new ChaosRepo(db);
  const worldEvent = new WorldEventRepo(db);
  const socialPet = new SocialPetRepo(db);
  const aiMemory = new AiMemoryRepo(db);
  const creditLoanRepo = new CreditLoanRepo(db);
  const rpgRepo = new RpgRepo(db);
  const client = new LlmClient(undefined);
  const creditLoan = new CreditLoanService(
    db,
    guildConfig,
    profile,
    creditLoanRepo,
    'Asia/Shanghai',
    chaos,
  );
  const rpg = new RpgService(db, rpgRepo, profile, {
    timezone: 'Asia/Shanghai',
    guildConfigRepo: guildConfig,
    socialPetRepo: socialPet,
  });
  const ai = new AiService(guildConfig, aiMemory, client);

  vi.spyOn(ai, 'listOcProfiles').mockReturnValue(profiles);
  vi.spyOn(ai, 'resolveActiveOcProfile').mockImplementation((selfieCfg?: AiSelfieConfig) => {
    const presetId = selfieCfg?.ocPreset;
    return profiles.find((p) => p.id === presetId) ?? profiles[0]!;
  });
  vi.spyOn(ai, 'resolveActiveOcOutfit').mockImplementation((selfieCfg?: AiSelfieConfig) => {
    const oc = profiles.find((p) => p.id === selfieCfg?.ocPreset) ?? profiles[0]!;
    const outfits = (oc.outfits ?? []) as readonly OutfitWithOptionalPool[];
    const mode = selfieCfg?.outfitMode?.trim() || 'ootd';
    if (mode !== 'ootd' && mode !== 'ootd_nsfw' && mode !== 'ootd_all') {
      const locked = outfits.find((o) => o.id === mode);
      if (locked) return locked;
    }
    const pool =
      mode === 'ootd_nsfw'
        ? outfits.filter((o) => resolvePoolForTest(o) === 'nsfw')
        : mode === 'ootd_all'
          ? outfits
          : outfits.filter((o) => resolvePoolForTest(o) === 'sfw');
    const safePool = pool.length > 0 ? pool : outfits;
    const offset = Math.max(0, Math.trunc(selfieCfg?.ootdOffset ?? 0));
    return safePool[offset % safePool.length]!;
  });

  return {
    db,
    timezone: 'Asia/Shanghai',
    repos: {
      guildConfig,
      profile,
      shop,
      fun,
      ticket,
      giveaway,
      invite,
      rolePanel,
      redPacket,
      chaos,
      worldEvent,
      socialPet,
      aiMemory,
      creditLoan: creditLoanRepo,
      rpg: rpgRepo,
    },
    services: {
      leveling: new LevelingService(guildConfig, profile, invite, creditLoan, rpg),
      economy: new EconomyService(db, guildConfig, profile, 'Asia/Shanghai', chaos, creditLoan),
      blackjack: new BlackjackManager(db, profile, creditLoan),
      shop: new ShopService(db, profile, shop, {
        guildConfigRepo: guildConfig,
        chaosRepo: chaos,
        socialPetRepo: socialPet,
        creditLoanService: creditLoan,
        timezone: 'Asia/Shanghai',
      }),
      fun: new FunService(db, profile, shop, fun, 'Asia/Shanghai'),
      ticket: new TicketService(guildConfig, ticket, db),
      giveaway: new GiveawayService(giveaway),
      invite: new InviteService(invite),
      rolePanel: new RolePanelService(rolePanel),
      multiplayer: new MultiplayerService(db, profile, redPacket, chaos, creditLoan),
      chaos: new ChaosService(db, guildConfig, profile, chaos, creditLoan),
      worldEvent: new WorldEventService(db, guildConfig, profile, worldEvent, socialPet, creditLoan),
      socialPet: new SocialPetService(
        db,
        guildConfig,
        profile,
        shop,
        socialPet,
        'Asia/Shanghai',
        creditLoan,
      ),
      ai,
      creditLoan,
      rpg,
    },
  };
}

function findOutfitSelect(msg: BuiltMenuMessage): APIStringSelectComponent {
  for (const row of msg.components) {
    const json = row.toJSON() as APIActionRowComponent<APIMessageActionRowComponent>;
    for (const comp of json.components) {
      if ('custom_id' in comp && comp.custom_id === 'menu:admin_ai_selfie_outfit') {
        return comp as APIStringSelectComponent;
      }
    }
  }
  throw new Error('menu:admin_ai_selfie_outfit not found in components');
}

describe('AI Selfie NSFW Pool Admin UI & Interactions', () => {
  it('renders 3 rotation mode options + 14 outfits = 17 options (<= 25) with exact labels, prefixes, and default selection for all modes', () => {
    const oc = makeFourteenOutfitProfile();
    const ctx = createCtxWithProfiles([oc]);
    const guildId = 'g-ui-1';

    const setMode = (outfitMode: string) => {
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: { ...cfg.ai.selfie, ocPreset: oc.id, outfitMode },
      });
    };

    // 1. ootd_nsfw
    setMode('ootd_nsfw');
    const nsfwMsg = buildAdminAiView(ctx, guildId, ADMIN_ACTOR, undefined, 'selfie');
    const nsfwDesc = nsfwMsg.embeds[0]!.toJSON().description ?? '';
    expect(nsfwDesc).toContain('🔞 NSFW 专场每日轮换');
    expect(nsfwDesc).toContain('共 **14** 套穿搭（👗日常清纯 6 套 / 🔞NSFW 专场 8 套）');

    const nsfwSelect = findOutfitSelect(nsfwMsg);
    expect(nsfwSelect.options).toHaveLength(17);
    expect(nsfwSelect.options.length).toBeLessThanOrEqual(25);
    expect(nsfwSelect.options[0]!.value).toBe('mode:ootd_nsfw');
    expect(nsfwSelect.options[0]!.label).toBe('🔞 NSFW 专场每日轮换（仅轮换 8 套情趣衣柜）');
    expect(nsfwSelect.options[0]!.default).toBe(true);
    expect(nsfwSelect.options[1]!.value).toBe('mode:ootd');
    expect(nsfwSelect.options[1]!.label).toBe('👗 日常清纯每日轮换（仅轮换 6 套日常衣柜）');
    expect(nsfwSelect.options[1]!.default).toBe(false);
    expect(nsfwSelect.options[2]!.value).toBe('mode:ootd_all');
    expect(nsfwSelect.options[2]!.label).toBe('🎲 全衣柜混排每日轮换（全部 14 套混排）');
    expect(nsfwSelect.options[2]!.default).toBe(false);

    // Verify SFW / NSFW prefixes on outfit options (including omitted ootdPool fallback)
    const sfwOpt1 = nsfwSelect.options.find((o) => o.value === 'outfit:sfw_1');
    const sfwOpt6 = nsfwSelect.options.find((o) => o.value === 'outfit:sfw_6');
    const nsfwOpt1 = nsfwSelect.options.find((o) => o.value === 'outfit:nsfw_1');
    const nsfwOpt8 = nsfwSelect.options.find((o) => o.value === 'outfit:nsfw_8');
    expect(sfwOpt1?.label).toBe('👗 清纯水手服');
    expect(sfwOpt6?.label).toBe('👗 居家针织衫');
    expect(nsfwOpt1?.label).toBe('🔞 暗夜兔女郎');
    expect(nsfwOpt8?.label).toBe('🔞 红绳情趣内衣');
    expect(nsfwSelect.options.filter((o) => o.default)).toHaveLength(1);

    // 2. ootd
    setMode('ootd');
    const sfwMsg = buildAdminAiView(ctx, guildId, ADMIN_ACTOR, undefined, 'selfie');
    const sfwDesc = sfwMsg.embeds[0]!.toJSON().description ?? '';
    expect(sfwDesc).toContain('📅 日常清纯每日轮换');
    const sfwSelect = findOutfitSelect(sfwMsg);
    expect(sfwSelect.options[0]!.default).toBe(false);
    expect(sfwSelect.options[1]!.default).toBe(true);
    expect(sfwSelect.options[2]!.default).toBe(false);
    expect(sfwSelect.options.filter((o) => o.default)).toHaveLength(1);

    // 3. ootd_all
    setMode('ootd_all');
    const allMsg = buildAdminAiView(ctx, guildId, ADMIN_ACTOR, undefined, 'selfie');
    const allDesc = allMsg.embeds[0]!.toJSON().description ?? '';
    expect(allDesc).toContain('🎲 全衣柜混排轮换');
    const allSelect = findOutfitSelect(allMsg);
    expect(allSelect.options[0]!.default).toBe(false);
    expect(allSelect.options[1]!.default).toBe(false);
    expect(allSelect.options[2]!.default).toBe(true);
    expect(allSelect.options.filter((o) => o.default)).toHaveLength(1);

    // 4. Locked outfit ID
    setMode('nsfw_3');
    const lockedMsg = buildAdminAiView(ctx, guildId, ADMIN_ACTOR, undefined, 'selfie');
    const lockedDesc = lockedMsg.embeds[0]!.toJSON().description ?? '';
    expect(lockedDesc).toContain('📌 后台手动锁定');
    const lockedSelect = findOutfitSelect(lockedMsg);
    expect(lockedSelect.options[0]!.default).toBe(false);
    expect(lockedSelect.options[1]!.default).toBe(false);
    expect(lockedSelect.options[2]!.default).toBe(false);
    const lockedOpt = lockedSelect.options.find((o) => o.value === 'outfit:nsfw_3');
    expect(lockedOpt?.default).toBe(true);
    expect(lockedSelect.options.filter((o) => o.default)).toHaveLength(1);

    ctx.db.close();
  });

  it('caps outfit select menu options at 25 when wardrobe exceeds 22 outfits', () => {
    const manyOutfits: OutfitWithOptionalPool[] = Array.from({ length: 26 }, (_, idx) =>
      makeOutfit(`item_${idx + 1}`, `穿搭_${idx + 1}`, {
        ootdEligible: idx % 2 === 0,
        ootdPool: idx % 2 === 0 ? 'sfw' : 'nsfw',
      }),
    );
    const bigOc: AiOcProfile = {
      ...makeFourteenOutfitProfile('oc_big', '大衣柜自设'),
      outfits: manyOutfits,
    };
    const ctx = createCtxWithProfiles([bigOc]);
    const msg = buildAdminAiView(ctx, 'g-cap', ADMIN_ACTOR, undefined, 'selfie');
    const select = findOutfitSelect(msg);
    expect(select.options).toHaveLength(25);
    ctx.db.close();
  });

  it('updates outfitMode cleanly on mode:ootd_nsfw, mode:ootd_all, mode:ootd and preserves rotation mode when switching OC preset', async () => {
    const oc1 = makeFourteenOutfitProfile('oc_one', '自设一号');
    const oc2 = makeFourteenOutfitProfile('oc_two', '自设二号');
    const ctx = createCtxWithProfiles([oc1, oc2]);
    const guildId = 'g-select-1';

    const runSelect = async (customId: string, value: string) => {
      const update = vi.fn(async () => undefined);
      const interaction = {
        customId,
        values: [value],
        update,
      } as unknown as StringSelectMenuInteraction;
      const handled = await tryHandleAiMenuStringSelect(
        interaction,
        ctx,
        guildId,
        ADMIN_ACTOR,
        customId.split(':'),
      );
      expect(handled).toBe(true);
      expect(update).toHaveBeenCalledTimes(1);
      return (update.mock.calls[0] as unknown as [BuiltMenuMessage])[0];
    };

    // Switch to mode:ootd_nsfw
    const nsfwReply = await runSelect('menu:admin_ai_selfie_outfit', 'mode:ootd_nsfw');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd_nsfw');
    expect(nsfwReply.embeds[0]!.toJSON().description ?? '').toContain('暗夜兔女郎');

    // Set non-zero offset then switch OC preset -> should preserve ootd_nsfw and reset ootdOffset to 0
    const cfg1 = ctx.repos.guildConfig.getOrCreate(guildId);
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg1.ai,
      selfie: { ...cfg1.ai.selfie, ootdOffset: 5 },
    });
    await runSelect('menu:admin_ai_selfie_preset', 'preset:oc_two');
    const afterPreset1 = ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie;
    expect(afterPreset1.ocPreset).toBe('oc_two');
    expect(afterPreset1.outfitMode).toBe('ootd_nsfw');
    expect(afterPreset1.ootdOffset).toBe(0);

    // Switch to mode:ootd_all
    const allReply = await runSelect('menu:admin_ai_selfie_outfit', 'mode:ootd_all');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd_all');
    expect(allReply.embeds[0]!.toJSON().description ?? '').toContain('清纯水手服');

    // Switch OC preset while in ootd_all -> preserve ootd_all and reset ootdOffset to 0
    const cfg2 = ctx.repos.guildConfig.getOrCreate(guildId);
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg2.ai,
      selfie: { ...cfg2.ai.selfie, ootdOffset: 3 },
    });
    await runSelect('menu:admin_ai_selfie_preset', 'preset:oc_one');
    const afterPreset2 = ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie;
    expect(afterPreset2.ocPreset).toBe('oc_one');
    expect(afterPreset2.outfitMode).toBe('ootd_all');
    expect(afterPreset2.ootdOffset).toBe(0);

    // Lock single outfit then switch OC preset -> resets back to ootd with ootdOffset 0
    await runSelect('menu:admin_ai_selfie_outfit', 'outfit:nsfw_2');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('nsfw_2');
    await runSelect('menu:admin_ai_selfie_preset', 'preset:oc_two');
    const afterPreset3 = ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie;
    expect(afterPreset3.outfitMode).toBe('ootd');
    expect(afterPreset3.ootdOffset).toBe(0);

    // Switch back to mode:ootd explicitly
    const sfwReply = await runSelect('menu:admin_ai_selfie_outfit', 'mode:ootd');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd');
    expect(sfwReply.embeds[0]!.toJSON().description ?? '').toContain('清纯水手服');

    ctx.db.close();
  });

  it('reroll button increments ootdOffset while preserving ootd_nsfw / ootd_all and resolves pool when unlocking single outfit', async () => {
    const oc = makeFourteenOutfitProfile();
    const ctx = createCtxWithProfiles([oc]);
    const guildId = 'g-btn-1';

    const clickReroll = async () => {
      const update = vi.fn(async () => undefined);
      const interaction = {
        customId: 'menu:admin:ai_reroll_selfie_ootd',
        update,
      } as unknown as ButtonInteraction;
      const handled = await tryHandleAiMenuButton(
        interaction,
        ctx,
        guildId,
        ADMIN_ACTOR,
        ['menu', 'admin', 'ai_reroll_selfie_ootd'],
      );
      expect(handled).toBe(true);
      expect(update).toHaveBeenCalledTimes(1);
    };

    const setSelfie = (outfitMode: string, ootdOffset: number) => {
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: { ...cfg.ai.selfie, ocPreset: oc.id, outfitMode, ootdOffset },
      });
    };

    // 1. In ootd_nsfw -> preserves ootd_nsfw and increments offset
    setSelfie('ootd_nsfw', 2);
    await clickReroll();
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd_nsfw');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.ootdOffset).toBe(3);

    // 2. In ootd_all -> preserves ootd_all and increments offset
    setSelfie('ootd_all', 4);
    await clickReroll();
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd_all');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.ootdOffset).toBe(5);

    // 3. Locked to an NSFW pool outfit -> switches to ootd_nsfw and increments offset
    setSelfie('nsfw_8', 0);
    await clickReroll();
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd_nsfw');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.ootdOffset).toBe(1);

    // 4. Locked to an SFW pool outfit -> switches to ootd and increments offset
    setSelfie('sfw_2', 1);
    await clickReroll();
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.outfitMode).toBe('ootd');
    expect(ctx.repos.guildConfig.getOrCreate(guildId).ai.selfie.ootdOffset).toBe(2);

    ctx.db.close();
  });
});
