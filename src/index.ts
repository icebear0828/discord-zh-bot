import path from 'node:path';
import { Client, GatewayIntentBits } from 'discord.js';
import { loadEnv } from './config/env.js';
import { formatBuildBadge } from './config/buildInfo.js';
import { createDatabase } from './db/database.js';
import { GuildConfigRepo } from './db/repositories/guildConfigRepo.js';
import { ProfileRepo } from './db/repositories/profileRepo.js';
import { ShopRepo } from './db/repositories/shopRepo.js';
import { FunRepo } from './db/repositories/funRepo.js';
import { TicketRepo } from './db/repositories/ticketRepo.js';
import { GiveawayRepo } from './db/repositories/giveawayRepo.js';
import { InviteRepo } from './db/repositories/inviteRepo.js';
import { RolePanelRepo } from './db/repositories/rolePanelRepo.js';
import { RedPacketRepo } from './db/repositories/redPacketRepo.js';
import { ChaosRepo } from './db/repositories/chaosRepo.js';
import { WorldEventRepo } from './db/repositories/worldEventRepo.js';
import { SocialPetRepo } from './db/repositories/socialPetRepo.js';
import { AiMemoryRepo } from './db/repositories/aiMemoryRepo.js';
import { BlackjackRepo } from './db/repositories/blackjackRepo.js';
import { CreditLoanRepo } from './db/repositories/creditLoanRepo.js';
import { DuelRepo } from './db/repositories/duelRepo.js';
import { ImageRepo } from './db/repositories/imageRepo.js';
import { MonitorRepo } from './db/repositories/monitorRepo.js';
import { RpgRepo } from './db/repositories/rpgRepo.js';
import { LevelingService } from './services/levelingService.js';
import { EconomyService } from './services/economyService.js';
import { BlackjackManager } from './services/blackjackService.js';
import { ShopService } from './services/shopService.js';
import { FunService } from './services/funService.js';
import { TicketService } from './services/ticketService.js';
import { GiveawayService } from './services/giveawayService.js';
import { InviteService } from './services/inviteService.js';
import { RolePanelService } from './services/rolePanelService.js';
import { MultiplayerService } from './services/multiplayerService.js';
import { ChaosService } from './services/chaosService.js';
import { WorldEventService } from './services/worldEventService.js';
import { SocialPetService } from './services/socialPetService.js';
import { LlmClient } from './services/llmClient.js';
import { AiPackStore } from './services/aiPackStore.js';
import { AiChatArchiveWriter, AiService } from './services/aiService.js';
import { ImageClient } from './services/imageClient.js';
import { DefaultImagePromptProcessor } from './services/imagePromptProcessor.js';
import { ImageService } from './services/imageService.js';
import { CreditLoanService } from './services/creditLoanService.js';
import { DuelArenaService } from './services/duelArenaService.js';
import { RpgService } from './services/rpgService.js';
import type { AppContext } from './core/context.js';
import { registerReadyEvent } from './events/ready.js';
import { registerMessageCreateEvent } from './events/messageCreate.js';
import { registerGuildMemberAddEvent } from './events/guildMemberAdd.js';
import { registerGuildMemberRemoveEvent } from './events/guildMemberRemove.js';
import { registerGuildMemberUpdateEvent } from './events/guildMemberUpdate.js';
import { registerInviteEvents } from './events/inviteEvents.js';
import { registerInteractionCreateEvent } from './events/interactionCreate.js';

function main(): void {
  console.log(`[boot] ${formatBuildBadge()}`);
  const env = loadEnv();
  const db = createDatabase(env.dbPath);

  const guildConfigRepo = new GuildConfigRepo(db);
  const profileRepo = new ProfileRepo(db);
  const shopRepo = new ShopRepo(db);
  const funRepo = new FunRepo(db);
  const ticketRepo = new TicketRepo(db);
  const giveawayRepo = new GiveawayRepo(db);
  const inviteRepo = new InviteRepo(db);
  const rolePanelRepo = new RolePanelRepo(db);
  const redPacketRepo = new RedPacketRepo(db);
  const chaosRepo = new ChaosRepo(db);
  const worldEventRepo = new WorldEventRepo(db);
  const socialPetRepo = new SocialPetRepo(db);
  const aiMemoryRepo = new AiMemoryRepo(db);
  const blackjackRepo = new BlackjackRepo(db);
  const duelRepo = new DuelRepo(db);
  const monitorRepo = new MonitorRepo(db);
  const creditLoanRepo = new CreditLoanRepo(db);
  const rpgRepo = new RpgRepo(db);
  const imageRepo = new ImageRepo(db);
  const llmClient = new LlmClient(env.llm);
  const imageClient = new ImageClient(env.image);
  const imagePromptProcessor = new DefaultImagePromptProcessor();
  const aiPacksDir =
    env.dbPath === ':memory:'
      ? undefined
      : path.join(path.dirname(path.resolve(env.dbPath)), 'ai-packs');
  const aiPackStore = aiPacksDir ? new AiPackStore(aiPacksDir) : undefined;
  aiPackStore?.ensureInitialized();
  const imageService = new ImageService(
    guildConfigRepo,
    imageRepo,
    imageClient,
    imagePromptProcessor,
  );
  const chatArchiveWriter = new AiChatArchiveWriter({
    enabled: env.aiChatArchive.enabled,
    archiveDir: env.aiChatArchive.dir,
    timezone: env.timezone,
  });
  void chatArchiveWriter.init();
  const aiService = new AiService(
    guildConfigRepo,
    aiMemoryRepo,
    llmClient,
    fetch,
    aiPackStore,
    () => imageService.isConfigured(),
    env.timezone,
    chatArchiveWriter,
  );

  const creditLoanService = new CreditLoanService(
    db,
    guildConfigRepo,
    profileRepo,
    creditLoanRepo,
    env.timezone,
    chaosRepo,
  );
  const rpgService = new RpgService(db, rpgRepo, profileRepo, {
    timezone: env.timezone,
    guildConfigRepo,
    socialPetRepo,
    creditLoanService,
    isGamblingBlocked: (guildId, userId, nowMs) =>
      creditLoanService.isDeadbeatBlocked(guildId, userId, nowMs).blocked,
    recordGamblingResult: (guildId, userId, stake, netProfit, nowMs) => {
      creditLoanService.recordGamblingResult(guildId, userId, stake, netProfit, nowMs);
    },
    onCoinsEarned: (guildId, userId, grossCoins, source, nowMs) => {
      const res = creditLoanService.garnishIncomingCoins(
        guildId,
        userId,
        grossCoins,
        source,
        nowMs,
      );
      return { garnished: res.garnished, net: res.netAmount };
    },
    onCreditChange: (guildId, userId, delta, reason, nowMs) => {
      creditLoanService.adjustCredit(guildId, userId, delta, reason, nowMs);
    },
    getCreditScore: (guildId, userId) =>
      creditLoanService.getCreditProfile(guildId, userId).account.score,
  });

  const ctx: AppContext = {
    db,
    timezone: env.timezone,
    repos: {
      guildConfig: guildConfigRepo,
      profile: profileRepo,
      shop: shopRepo,
      fun: funRepo,
      ticket: ticketRepo,
      giveaway: giveawayRepo,
      invite: inviteRepo,
      rolePanel: rolePanelRepo,
      redPacket: redPacketRepo,
      chaos: chaosRepo,
      worldEvent: worldEventRepo,
      socialPet: socialPetRepo,
      aiMemory: aiMemoryRepo,
      creditLoan: creditLoanRepo,
      rpg: rpgRepo,
      blackjack: blackjackRepo,
      duel: duelRepo,
      monitor: monitorRepo,
      image: imageRepo,
    },
    services: {
      leveling: new LevelingService(
        guildConfigRepo,
        profileRepo,
        inviteRepo,
        creditLoanService,
        rpgService,
      ),
      economy: new EconomyService(
        db,
        guildConfigRepo,
        profileRepo,
        env.timezone,
        chaosRepo,
        creditLoanService,
      ),
      blackjack: new BlackjackManager(db, profileRepo, blackjackRepo, creditLoanService),
      shop: new ShopService(db, profileRepo, shopRepo, {
        guildConfigRepo,
        chaosRepo,
        socialPetRepo,
        creditLoanService,
        rpgRepo,
        timezone: env.timezone,
      }),
      fun: new FunService(db, profileRepo, shopRepo, funRepo, env.timezone),
      ticket: new TicketService(guildConfigRepo, ticketRepo),
      giveaway: new GiveawayService(giveawayRepo),
      invite: new InviteService(inviteRepo),
      rolePanel: new RolePanelService(rolePanelRepo),
      multiplayer: new MultiplayerService(
        db,
        profileRepo,
        redPacketRepo,
        chaosRepo,
        duelRepo,
        creditLoanService,
      ),
      chaos: new ChaosService(db, guildConfigRepo, profileRepo, chaosRepo, creditLoanService),
      worldEvent: new WorldEventService(
        db,
        guildConfigRepo,
        profileRepo,
        worldEventRepo,
        socialPetRepo,
        creditLoanService,
        rpgService.createWorldBossBridge(),
      ),
      socialPet: new SocialPetService(
        db,
        guildConfigRepo,
        profileRepo,
        shopRepo,
        socialPetRepo,
        env.timezone,
        creditLoanService,
      ),
      ai: aiService,
      image: imageService,
      creditLoan: creditLoanService,
      rpg: rpgService,
      duelArena: new DuelArenaService(db, profileRepo, duelRepo, chaosRepo, creditLoanService),
    },
  };

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildInvites,
    ],
  });

  const schedulers = registerReadyEvent(client, ctx);
  registerMessageCreateEvent(client, ctx);
  registerGuildMemberAddEvent(client, ctx);
  registerGuildMemberRemoveEvent(client, ctx);
  registerGuildMemberUpdateEvent(client, ctx);
  registerInviteEvents(client, ctx);
  registerInteractionCreateEvent(client, ctx);

  client.on('error', (err) => {
    console.error('[discord:client_error]', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[process:unhandledRejection]', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[process:uncaughtException]', err);
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[bot] 收到 ${signal}，正在安全关闭...`);
    schedulers.stop();
    void client.destroy();
    void chatArchiveWriter.flush().finally(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  void client.login(env.discordToken);
}

main();
