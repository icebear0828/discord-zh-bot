import type { ModalSubmitInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { chainMenuHandlers } from '../menu/subRouter.js';
import { handleRolePanelModalSubmit } from './configRolePanelHandlers.js';
import { tryHandleConfigShopModal } from './configShopModalSubmits.js';
import { tryHandleConfigSystemModal } from './configSystemModalSubmits.js';

export async function tryHandleConfigMenuModal(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return chainMenuHandlers(
    [tryHandleConfigSystemModal, handleRolePanelModalSubmit, tryHandleConfigShopModal],
    interaction,
    ctx,
    guildId,
    actor,
    parts,
  );
}
