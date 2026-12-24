import type { CommandDefinition, ContextCommandDefinition } from '../core/context.js';
import { helpCommand } from './general/help.js';
import { menuCommand } from './general/menu.js';
import { configCommand } from './general/config.js';
import { rankCommand } from './leveling/rank.js';
import { leaderboardCommand } from './leveling/leaderboard.js';
import { levelAdminCommand } from './leveling/levelAdmin.js';
import { robCommand } from './economy/rob.js';
import { slotsCommand } from './economy/slots.js';
import { duelCommand } from './economy/duel.js';
import { shopCommand } from './economy/shop.js';
import { inventoryCommand } from './economy/inventory.js';
import { creditCommand } from './economy/credit.js';
import { hustleCommand } from './economy/hustle.js';
import { welcomeConfigCommand } from './welcome/welcomeConfig.js';
import { giveawayCommand } from './giveaways/giveaway.js';
import { invitesCommand } from './invites/invites.js';
import { aiCommand } from './ai/ai.js';
import { drawCommand } from './ai/draw.js';
import { img2imgCommand } from './ai/img2img.js';
import { musicCommand } from './music/music.js';
import { voiceCommand } from './voice/voice.js';
import { convertGifCommand } from './context/convertGif.js';
import { getAvatarCommand } from './context/getAvatar.js';

export const commands: readonly CommandDefinition[] = [
  helpCommand,
  menuCommand,
  configCommand,
  rankCommand,
  leaderboardCommand,
  levelAdminCommand,
  robCommand,
  slotsCommand,
  duelCommand,
  shopCommand,
  inventoryCommand,
  creditCommand,
  hustleCommand,
  welcomeConfigCommand,
  giveawayCommand,
  invitesCommand,
  aiCommand,
  drawCommand,
  img2imgCommand,
  musicCommand,
  voiceCommand,
];

export const commandMap: ReadonlyMap<string, CommandDefinition> = new Map(
  commands.map((cmd) => [cmd.name, cmd]),
);

export const contextCommands: readonly ContextCommandDefinition[] = [
  convertGifCommand,
  getAvatarCommand,
];
