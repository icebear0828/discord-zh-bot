import type {
  ChatInputCommandInteraction,
  MessageContextMenuCommandInteraction,
  UserContextMenuCommandInteraction,
} from 'discord.js';
import type Database from 'better-sqlite3';
import type { AiPeerChatEnvConfig, SearchEnvConfig } from '../config/env.js';
import type { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import type { ProfileRepo } from '../db/repositories/profileRepo.js';
import type { ShopRepo } from '../db/repositories/shopRepo.js';
import type { FunRepo } from '../db/repositories/funRepo.js';
import type { GiveawayRepo } from '../db/repositories/giveawayRepo.js';
import type { InviteRepo } from '../db/repositories/inviteRepo.js';
import type { RedPacketRepo } from '../db/repositories/redPacketRepo.js';
import type { ChaosRepo } from '../db/repositories/chaosRepo.js';
import type { WorldEventRepo } from '../db/repositories/worldEventRepo.js';
import type { SocialPetRepo } from '../db/repositories/socialPetRepo.js';
import type { AiMemoryRepo } from '../db/repositories/aiMemoryRepo.js';
import type { BlackjackRepo } from '../db/repositories/blackjackRepo.js';
import type { CreditLoanRepo } from '../db/repositories/creditLoanRepo.js';
import type { DuelRepo } from '../db/repositories/duelRepo.js';
import type { ImageRepo } from '../db/repositories/imageRepo.js';
import type { MonitorRepo } from '../db/repositories/monitorRepo.js';
import type { RpgRepo } from '../db/repositories/rpgRepo.js';
import type { LevelingService } from '../services/levelingService.js';
import type { LeaderboardQueryService } from '../services/leaderboardQueryService.js';
import type { EconomyService } from '../services/economyService.js';
import type { BlackjackManager } from '../services/blackjackService.js';
import type { ShopService } from '../services/shopService.js';
import type { TitleService } from '../services/titleService.js';
import type { FunService } from '../services/funService.js';
import type { GiveawayService } from '../services/giveawayService.js';
import type { InviteService } from '../services/inviteService.js';
import type { MultiplayerService } from '../services/multiplayerService.js';
import type { ChaosService } from '../services/chaosService.js';
import type { WorldEventService } from '../services/worldEventService.js';
import type { SocialPetService } from '../services/socialPetService.js';
import type { AiService } from '../services/aiService.js';
import type { AiPeerChatCoordinator } from '../services/ai/aiPeerChatCoordinator.js';
import type { ImageService } from '../services/imageService.js';
import type { CreditLoanService } from '../services/creditLoanService.js';
import type { RpgService } from '../services/rpgService.js';
import type { MusicService } from '../services/music/musicService.js';
import type { EmojiConvertService } from '../services/emoji/emojiConvertService.js';
import type { VoiceChatService } from '../services/voice/voiceChatService.js';

/**
 * Shared application dependency container passed across commands, events, and interaction handlers.
 */
export interface AppContext {
  db: Database.Database;
  timezone: string;
  peerChatEnvDefaults?: AiPeerChatEnvConfig;
  searchEnv?: SearchEnvConfig;
  repos: {
    guildConfig: GuildConfigRepo;
    profile: ProfileRepo;
    shop: ShopRepo;
    fun: FunRepo;
    giveaway: GiveawayRepo;
    invite: InviteRepo;
    redPacket: RedPacketRepo;
    chaos: ChaosRepo;
    worldEvent: WorldEventRepo;
    socialPet: SocialPetRepo;
    aiMemory: AiMemoryRepo;
    creditLoan: CreditLoanRepo;
    rpg: RpgRepo;
    blackjack: BlackjackRepo;
    duel: DuelRepo;
    monitor: MonitorRepo;
    image: ImageRepo;
  };
  services: {
    leveling: LevelingService;
    leaderboard: LeaderboardQueryService;
    economy: EconomyService;
    blackjack: BlackjackManager;
    shop: ShopService;
    title: TitleService;
    fun: FunService;
    giveaway: GiveawayService;
    invite: InviteService;
    multiplayer: MultiplayerService;
    chaos: ChaosService;
    worldEvent: WorldEventService;
    socialPet: SocialPetService;
    ai: AiService;
    peerChatCoordinator?: AiPeerChatCoordinator;
    image?: ImageService;
    creditLoan: CreditLoanService;
    rpg: RpgService;
    music?: MusicService;
    voiceChat?: VoiceChatService;
    emojiConvert?: EmojiConvertService;
  };
}

/**
 * Slash command registration and execution contract.
 */
export interface CommandDefinition {
  name: string;
  data: {
    toJSON(): unknown;
  };
  execute(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void>;
}

/**
 * Right-click (Apps menu) command contracts for messages and users.
 */
export interface MessageContextCommandDefinition {
  kind: 'message';
  name: string;
  data: {
    toJSON(): unknown;
  };
  execute(interaction: MessageContextMenuCommandInteraction, ctx: AppContext): Promise<void>;
}

export interface UserContextCommandDefinition {
  kind: 'user';
  name: string;
  data: {
    toJSON(): unknown;
  };
  execute(interaction: UserContextMenuCommandInteraction, ctx: AppContext): Promise<void>;
}

export type ContextCommandDefinition =
  | MessageContextCommandDefinition
  | UserContextCommandDefinition;
