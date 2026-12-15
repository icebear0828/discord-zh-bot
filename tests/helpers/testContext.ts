import { PermissionFlagsBits } from 'discord.js';
import { vi } from 'vitest';
import { IMAGE_MODEL_V5_FULL } from '../../src/config/defaults.js';
import type { AiPeerChatEnvConfig, SearchEnvConfig } from '../../src/config/env.js';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { BlackjackRepo } from '../../src/db/repositories/blackjackRepo.js';
import { ChaosRepo } from '../../src/db/repositories/chaosRepo.js';
import { CreditLoanRepo } from '../../src/db/repositories/creditLoanRepo.js';
import { DuelRepo } from '../../src/db/repositories/duelRepo.js';
import { FunRepo } from '../../src/db/repositories/funRepo.js';
import { GiveawayRepo } from '../../src/db/repositories/giveawayRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { ImageRepo } from '../../src/db/repositories/imageRepo.js';
import { InviteRepo } from '../../src/db/repositories/inviteRepo.js';
import { MonitorRepo } from '../../src/db/repositories/monitorRepo.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { RedPacketRepo } from '../../src/db/repositories/redPacketRepo.js';
import { RpgRepo } from '../../src/db/repositories/rpgRepo.js';
import { ShopRepo } from '../../src/db/repositories/shopRepo.js';
import { SocialPetRepo } from '../../src/db/repositories/socialPetRepo.js';
import { WorldEventRepo } from '../../src/db/repositories/worldEventRepo.js';
import type { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import type { WebSearchService } from '../../src/services/ai/search/webSearchService.js';
import { AiService } from '../../src/services/aiService.js';
import { BlackjackManager } from '../../src/services/blackjackService.js';
import { ChaosService } from '../../src/services/chaosService.js';
import { CreditLoanService } from '../../src/services/creditLoanService.js';
import { EconomyService } from '../../src/services/economyService.js';
import { FunService } from '../../src/services/funService.js';
import { GiveawayService } from '../../src/services/giveawayService.js';
import { ImageClient } from '../../src/services/imageClient.js';
import { DefaultImagePromptProcessor } from '../../src/services/imagePromptProcessor.js';
import { ImageService } from '../../src/services/imageService.js';
import { InviteService } from '../../src/services/inviteService.js';
import { LeaderboardQueryService } from '../../src/services/leaderboardQueryService.js';
import { LevelingService } from '../../src/services/levelingService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { MultiplayerService } from '../../src/services/multiplayerService.js';
import { RpgService } from '../../src/services/rpgService.js';
import { ShopService } from '../../src/services/shopService.js';
import { SocialPetService } from '../../src/services/socialPetService.js';
import { TitleService } from '../../src/services/titleService.js';
import {
  WorldEventService,
  type RpgWorldBossBridge,
} from '../../src/services/worldEventService.js';

export interface TestContextOptions {
  readonly timezone?: string;
  readonly withImageService?: boolean;
  readonly llmFetchFn?: typeof fetch;
  readonly imageFetchFn?: typeof fetch;
  readonly llmClient?: LlmClient;
  readonly imageClient?: ImageClient;
  readonly imageSleepFn?: (ms: number) => Promise<void>;
  readonly aiFetchFn?: typeof fetch;
  readonly aiPackStore?: AiPackStore;
  readonly peerChatEnvDefaults?: AiPeerChatEnvConfig;
  readonly webSearchService?: WebSearchService;
  readonly searchEnv?: SearchEnvConfig;
  readonly worldBossBridge?: RpgWorldBossBridge;
}

export interface TestHarness {
  readonly ctx: AppContext;
  readonly close: () => void;
}

export function createTestHarness(options?: TestContextOptions): TestHarness {
  const timezone = options?.timezone ?? 'Asia/Shanghai';
  const db = createDatabase(':memory:');

  const guildConfig = new GuildConfigRepo(db);
  const profile = new ProfileRepo(db);
  const shop = new ShopRepo(db);
  const fun = new FunRepo(db);
  const giveaway = new GiveawayRepo(db);
  const invite = new InviteRepo(db);
  const redPacket = new RedPacketRepo(db);
  const chaos = new ChaosRepo(db);
  const worldEvent = new WorldEventRepo(db);
  const socialPet = new SocialPetRepo(db);
  const aiMemory = new AiMemoryRepo(db);
  const creditLoanRepo = new CreditLoanRepo(db);
  const rpgRepo = new RpgRepo(db);
  const blackjackRepo = new BlackjackRepo(db);
  const duelRepo = new DuelRepo(db);
  const monitor = new MonitorRepo(db);
  const imageRepo = new ImageRepo(db);

  const llmClient =
    options?.llmClient ??
    (options?.llmFetchFn
      ? new LlmClient(
          {
            baseUrl: 'https://llm.local/v1',
            apiKey: 'sk-test-llm',
            model: 'demo-llm',
            timeoutMs: 5000,
            maxRetries: 0,
            rateLimitMaxRetries: 0,
          },
          { fetchFn: options.llmFetchFn },
        )
      : new LlmClient(undefined));

  const shouldCreateImageService = Boolean(
    options?.withImageService || options?.imageFetchFn || options?.imageClient,
  );
  const imageClient =
    options?.imageClient ??
    (options?.imageFetchFn
      ? new ImageClient(
          {
            baseUrl: 'https://img.local/v1',
            apiKey: 'sk-test-img',
            model: IMAGE_MODEL_V5_FULL,
            timeoutMs: 10_000,
            maxRetries: 0,
          },
          { fetchFn: options.imageFetchFn },
        )
      : new ImageClient(undefined));

  const imageService = shouldCreateImageService
    ? new ImageService(
        guildConfig,
        imageRepo,
        imageClient,
        new DefaultImagePromptProcessor(),
        options?.imageSleepFn ? { sleepFn: options.imageSleepFn } : undefined,
      )
    : undefined;

  const creditLoan = new CreditLoanService(
    db,
    guildConfig,
    profile,
    creditLoanRepo,
    timezone,
    chaos,
  );
  const rpg = new RpgService(db, rpgRepo, profile, {
    timezone,
    guildConfigRepo: guildConfig,
    socialPetRepo: socialPet,
    creditLoanService: creditLoan,
    isGamblingBlocked: (gId, uId, now) => creditLoan.isDeadbeatBlocked(gId, uId, now).blocked,
    recordGamblingResult: (gId, uId, stake, netProfit, now) => {
      creditLoan.recordGamblingResult(gId, uId, stake, netProfit, now);
    },
    onCoinsEarned: (gId, uId, gross, src, now) => {
      const r = creditLoan.garnishIncomingCoins(gId, uId, gross, src, now);
      return { garnished: r.garnished, net: r.netAmount };
    },
    onCreditChange: (gId, uId, delta, reason, now) => {
      creditLoan.adjustCredit(gId, uId, delta, reason, now);
    },
    getCreditScore: (gId, uId) => creditLoan.getCreditProfile(gId, uId).account.score,
  });

  const ai = new AiService(
    guildConfig,
    aiMemory,
    llmClient,
    options?.aiFetchFn ?? fetch,
    options?.aiPackStore,
    imageService ? () => imageService.isConfigured() : undefined,
    timezone,
    undefined,
    undefined,
    undefined,
    undefined,
    options?.peerChatEnvDefaults,
    options?.webSearchService,
  );

  const ctx: AppContext = {
    db,
    timezone,
    ...(options?.peerChatEnvDefaults ? { peerChatEnvDefaults: options.peerChatEnvDefaults } : {}),
    ...(options?.searchEnv ? { searchEnv: options.searchEnv } : {}),
    repos: {
      guildConfig,
      profile,
      shop,
      fun,
      giveaway,
      invite,
      redPacket,
      chaos,
      worldEvent,
      socialPet,
      aiMemory,
      creditLoan: creditLoanRepo,
      rpg: rpgRepo,
      blackjack: blackjackRepo,
      duel: duelRepo,
      monitor,
      image: imageRepo,
    },
    services: {
      leveling: new LevelingService(guildConfig, profile),
      leaderboard: new LeaderboardQueryService(profile, invite, creditLoan, rpg),
      economy: new EconomyService(db, guildConfig, profile, timezone, chaos, creditLoan),
      blackjack: new BlackjackManager(db, profile, blackjackRepo, creditLoan),
      shop: new ShopService(db, profile, shop, {
        guildConfigRepo: guildConfig,
        chaosRepo: chaos,
        socialPetRepo: socialPet,
        creditLoanService: creditLoan,
        rpgRepo,
        timezone,
      }),
      title: new TitleService(profile, shop),
      fun: new FunService(db, profile, fun, timezone, guildConfig, creditLoan),
      giveaway: new GiveawayService(giveaway),
      invite: new InviteService(invite),
      multiplayer: new MultiplayerService(db, profile, redPacket, chaos, duelRepo, creditLoan),
      chaos: new ChaosService(db, guildConfig, profile, chaos, creditLoan),
      worldEvent: new WorldEventService(
        db,
        guildConfig,
        profile,
        worldEvent,
        socialPet,
        creditLoan,
        options?.worldBossBridge ?? rpg.createWorldBossBridge(),
      ),
      socialPet: new SocialPetService(
        db,
        guildConfig,
        profile,
        shop,
        socialPet,
        timezone,
        creditLoan,
      ),
      ai,
      ...(imageService ? { image: imageService } : {}),
      creditLoan,
      rpg,
    },
  };

  return {
    ctx,
    close: () => {
      db.close();
    },
  };
}

export function createTestCtx(options?: TestContextOptions): AppContext {
  return createTestHarness(options).ctx;
}

export function makePerms(flags: readonly bigint[] = []): { has: (perm: bigint) => boolean } {
  const set = new Set(flags);
  return { has: (perm: bigint) => set.has(perm) };
}

export interface MockUserInput {
  readonly id: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly bot?: boolean;
  readonly avatarUrl?: string;
}

export function makeMockUser(input: string | MockUserInput) {
  const opts = typeof input === 'string' ? { id: input } : input;
  return {
    id: opts.id,
    username: opts.username ?? `user-${opts.id}`,
    displayName: opts.displayName ?? `User-${opts.id}`,
    bot: opts.bot ?? false,
    displayAvatarURL: () =>
      opts.avatarUrl ?? 'https://cdn.discordapp.com/embed/avatars/0.png',
  };
}

export interface MockMemberOptions {
  readonly displayName?: string;
  readonly isAdmin?: boolean;
  readonly manageGuild?: boolean;
  readonly roleIds?: readonly string[];
  readonly failRoleOps?: boolean;
}

export function makeMockMember(userId: string, opts: MockMemberOptions = {}) {
  const isAdmin = opts.isAdmin ?? false;
  const manageGuild = opts.manageGuild ?? isAdmin;
  const cache = new Map<string, { id: string }>(
    (opts.roleIds ?? []).map((id) => [id, { id }]),
  );
  const rolesAdd = opts.failRoleOps
    ? vi.fn(async () => {
        throw new Error('50013 Missing Permissions');
      })
    : vi.fn(async () => undefined);
  const rolesRemove = opts.failRoleOps
    ? vi.fn(async () => {
        throw new Error('50013 Missing Permissions');
      })
    : vi.fn(async () => undefined);
  const permFlags: bigint[] = [];
  if (isAdmin) permFlags.push(PermissionFlagsBits.Administrator);
  if (manageGuild) permFlags.push(PermissionFlagsBits.ManageGuild);

  return {
    id: userId,
    displayName: opts.displayName ?? `User-${userId}`,
    permissions: makePerms(permFlags),
    roles: {
      cache,
      add: rolesAdd,
      remove: rolesRemove,
    },
  };
}
