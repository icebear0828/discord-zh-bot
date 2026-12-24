import path from 'node:path';
import { Client, GatewayIntentBits } from 'discord.js';
import {
  DEFAULT_MEMORY_EXTRACTOR_MODEL,
  DEFAULT_MEMORY_EXTRACTOR_TIMEOUT_MS,
  DEFAULT_VOICE_CHAT_CONFIG_PATH,
  loadEnv,
} from './config/env.js';
import { formatBuildBadge } from './config/buildInfo.js';
import { createDatabase } from './db/database.js';
import { GuildConfigRepo } from './db/repositories/guildConfigRepo.js';
import { ProfileRepo } from './db/repositories/profileRepo.js';
import { ShopRepo } from './db/repositories/shopRepo.js';
import { FunRepo } from './db/repositories/funRepo.js';
import { GiveawayRepo } from './db/repositories/giveawayRepo.js';
import { InviteRepo } from './db/repositories/inviteRepo.js';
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
import { LeaderboardQueryService } from './services/leaderboardQueryService.js';
import { EconomyService } from './services/economyService.js';
import { BlackjackManager } from './services/blackjackService.js';
import { ShopService } from './services/shopService.js';
import { TitleService } from './services/titleService.js';
import { FunService } from './services/funService.js';
import { GiveawayService } from './services/giveawayService.js';
import { InviteService } from './services/inviteService.js';
import { MultiplayerService } from './services/multiplayerService.js';
import { ChaosService } from './services/chaosService.js';
import { WorldEventService } from './services/worldEventService.js';
import { SocialPetService } from './services/socialPetService.js';
import { LlmClient } from './services/llmClient.js';
import { AiPackStore } from './services/ai/packs/packDiskStore.js';
import { AiMemoryExtractor } from './services/ai/aiMemoryExtractor.js';
import { AiPeerChatCoordinator } from './services/ai/aiPeerChatCoordinator.js';
import { SearxngSearchProvider } from './services/ai/search/searxngProvider.js';
import { WebSearchService } from './services/ai/search/webSearchService.js';
import { AiChatArchiveWriter, AiService } from './services/aiService.js';
import { ImageClient } from './services/imageClient.js';
import { DefaultImagePromptProcessor } from './services/imagePromptProcessor.js';
import { ImageService } from './services/imageService.js';
import { CreditLoanService } from './services/creditLoanService.js';
import { RpgService } from './services/rpgService.js';
import { EmojiConvertService } from './services/emoji/emojiConvertService.js';
import { MusicService } from './services/music/musicService.js';
import { FishTtsClient } from './services/voice/fishTtsClient.js';
import { GuildVoiceManager } from './services/voice/guildVoiceManager.js';
import { SherpaSttClient } from './services/voice/sherpaSttClient.js';
import { VoiceChatService } from './services/voice/voiceChatService.js';
import { VoiceChatConfigStore } from './services/voice/voiceConfigStore.js';
import type { AppContext } from './core/context.js';
import { sendToChannel } from './interactions/menuHelpers.js';
import { registerReadyEvent } from './events/ready.js';
import { registerMessageCreateEvent } from './events/messageCreate.js';
import { registerGuildMemberAddEvent } from './events/guildMemberAdd.js';
import { registerGuildMemberRemoveEvent } from './events/guildMemberRemove.js';
import { registerInviteEvents } from './events/inviteEvents.js';
import { registerInteractionCreateEvent } from './events/interactionCreate.js';
import { registerVoiceStateUpdateEvent } from './events/voiceStateUpdate.js';

function main(): void {
  console.log(`[boot] ${formatBuildBadge()}`);
  const env = loadEnv();
  const db = createDatabase(env.dbPath);

  const guildConfigRepo = new GuildConfigRepo(db);
  const profileRepo = new ProfileRepo(db);
  const shopRepo = new ShopRepo(db);
  const funRepo = new FunRepo(db);
  const giveawayRepo = new GiveawayRepo(db);
  const inviteRepo = new InviteRepo(db);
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
  const searchProvider =
    env.search?.enabled && env.search.baseUrl
      ? new SearxngSearchProvider({
          baseUrl: env.search.baseUrl,
          defaultMaxResults: env.search.maxResults,
          defaultTimeoutMs: env.search.timeoutMs,
        })
      : undefined;
  const webSearchService =
    env.search?.enabled && env.search.baseUrl && searchProvider
      ? new WebSearchService(env.search, {
          llmClient,
          provider: searchProvider,
        })
      : undefined;
  const memoryExtractor =
    env.llm && env.memoryExtractor?.enabled !== false
      ? new AiMemoryExtractor({
          config: env.memoryExtractor ?? {
            enabled: true,
            model: DEFAULT_MEMORY_EXTRACTOR_MODEL,
            timeoutMs: DEFAULT_MEMORY_EXTRACTOR_TIMEOUT_MS,
          },
          llmClient,
          aiMemoryRepo,
        })
      : undefined;
  const aiService = new AiService(
    guildConfigRepo,
    aiMemoryRepo,
    llmClient,
    fetch,
    aiPackStore,
    () => imageService.isConfigured(),
    env.timezone,
    chatArchiveWriter,
    undefined,
    undefined,
    undefined,
    env.peerChat,
    webSearchService,
    memoryExtractor,
  );
  const peerChatCoordinator = new AiPeerChatCoordinator({
    ...(env.peerChat ? { envDefaults: env.peerChat } : {}),
  });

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
  });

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

  const guildVoiceManager = new GuildVoiceManager({
    ffmpegPath: env.music?.ffmpegPath,
  });

  const musicService = MusicService.createDefault({
    biliCookie: env.music?.biliCookie,
    ffmpegPath: env.music?.ffmpegPath,
    voiceBridge: guildVoiceManager.createMusicVoiceBridge(),
    onTrackNotice: (_guildId, textChannelId, notice) => {
      if (!textChannelId) return;
      void sendToChannel(client, textChannelId, { content: notice });
    },
  });

  const voiceChatConfigPath =
    env.voiceChat?.configPath ??
    (env.dbPath === ':memory:'
      ? DEFAULT_VOICE_CHAT_CONFIG_PATH
      : path.join(path.dirname(path.resolve(env.dbPath)), 'voice-chat.json'));
  const voiceChatConfigStore = new VoiceChatConfigStore(voiceChatConfigPath);
  const sherpaSttClient = new SherpaSttClient();
  const fishTtsClient = new FishTtsClient(env.voiceChat?.fishApiKey, {
    ffmpegPath: env.music?.ffmpegPath,
  });
  const voiceChatService = new VoiceChatService({
    enabled: env.voiceChat?.enabled === true,
    configStore: voiceChatConfigStore,
    sttClient: sherpaSttClient,
    fishTtsClient,
    guildVoiceManager,
    guildConfigRepo,
    aiService,
    imageService,
    musicService,
    timezone: env.timezone,
  });

  const ctx: AppContext = {
    db,
    timezone: env.timezone,
    ...(env.peerChat ? { peerChatEnvDefaults: env.peerChat } : {}),
    ...(env.search ? { searchEnv: env.search } : {}),
    repos: {
      guildConfig: guildConfigRepo,
      profile: profileRepo,
      shop: shopRepo,
      fun: funRepo,
      giveaway: giveawayRepo,
      invite: inviteRepo,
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
      leveling: new LevelingService(guildConfigRepo, profileRepo),
      leaderboard: new LeaderboardQueryService(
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
      title: new TitleService(profileRepo, shopRepo),
      fun: new FunService(
        db,
        profileRepo,
        funRepo,
        env.timezone,
        guildConfigRepo,
        creditLoanService,
      ),
      giveaway: new GiveawayService(giveawayRepo),
      invite: new InviteService(inviteRepo),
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
      peerChatCoordinator,
      image: imageService,
      creditLoan: creditLoanService,
      rpg: rpgService,
      music: musicService,
      voiceChat: voiceChatService,
      emojiConvert: new EmojiConvertService({ ffmpegPath: env.music?.ffmpegPath }),
    },
  };

  const schedulers = registerReadyEvent(client, ctx);
  registerMessageCreateEvent(client, ctx);
  registerGuildMemberAddEvent(client, ctx);
  registerGuildMemberRemoveEvent(client, ctx);
  registerInviteEvents(client, ctx);
  registerInteractionCreateEvent(client, ctx);
  registerVoiceStateUpdateEvent(client, ctx);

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
    peerChatCoordinator.reset();
    voiceChatService.dispose();
    musicService.dispose();
    guildVoiceManager.dispose();
    void client.destroy();
    void Promise.allSettled([chatArchiveWriter.flush(), aiService.dispose()]).finally(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  void client.login(env.discordToken);
}

main();
