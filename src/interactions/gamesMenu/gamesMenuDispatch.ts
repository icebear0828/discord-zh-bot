import type { ButtonInteraction, ModalSubmitInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { chainMenuHandlers } from '../menu/subRouter.js';
import { tryHandleChaosAndBountyButton } from './chaosAndBountyButtons.js';
import { tryHandleCpAndPetButton } from './cpAndPetButtons.js';
import { tryHandleGamesModalPart1 } from './gamesModalSubmitsPart1.js';
import { tryHandleGamesModalPart2 } from './gamesModalSubmitsPart2.js';
import { tryHandleWorldAndPredictionButton } from './worldAndPredictionButtons.js';

export async function tryHandleGamesMenuButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return chainMenuHandlers(
    [
      tryHandleChaosAndBountyButton,
      tryHandleWorldAndPredictionButton,
      tryHandleCpAndPetButton,
    ],
    interaction,
    ctx,
    guildId,
    actor,
    parts,
  );
}

export async function tryHandleGamesMenuModal(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return chainMenuHandlers(
    [tryHandleGamesModalPart1, tryHandleGamesModalPart2],
    interaction,
    ctx,
    guildId,
    actor,
    parts,
  );
}
