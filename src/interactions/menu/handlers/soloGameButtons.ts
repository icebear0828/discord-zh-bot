import type { MessageCreateOptions } from 'discord.js';
import type { AppContext } from '../../../core/context.js';
import type { BlackjackActionResult } from '../../../services/blackjackService.js';
import type { DiceChoice } from '../../../services/economyService.js';
import { buildMenuMessage } from '../../../ui/menuBuilder.js';
import type { MenuActor, MenuView } from '../../../ui/menuShared.js';
import {
  buildBlackjackPublicReportEmbed,
  formatBlackjackActionError,
  formatBlackjackOutcomeFeedback,
  formatDailyMenuFeedback,
  formatDiceMenuOutcome,
  formatFortuneMenuOutcome,
  formatSlotsMenuOutcome,
  formatSoloBetError,
  formatWorkMenuFeedback,
} from '../../../ui/soloFormatters.js';
import {
  checkModuleDisabled,
  parsePositiveInt,
  sendPublicBroadcast,
} from '../../menuHelpers.js';
import { dispatchByAction, type ActionRouteTable } from '../subRouter.js';
import {
  parseDiceChoice,
  updateButtonPage,
  type ActionWithHighlight,
  type MenuButtonContext,
} from './menuSharedModalsAndParsers.js';

export { formatBlackjackOutcomeFeedback as buildBlackjackOutcomeFeedback };

export function runSlotsAction(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  bet: number,
): ActionWithHighlight {
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    return {
      msg: buildMenuMessage(ctx, guildId, actor, { page: 'slots' }, { type: 'error', text: disabledMsg }),
    };
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.economy.playSlots(
    guildId,
    actor.id,
    bet,
    Math.random,
    Date.now(),
    actor.hints,
  );
  if (!res.ok) {
    return {
      msg: buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'slots' },
        { type: 'error', text: formatSoloBetError(res.reason, bet, cfg.currencyName) },
      ),
    };
  }

  const { feedback, highlight } = formatSlotsMenuOutcome(actor.id, res, cfg);
  return {
    msg: buildMenuMessage(ctx, guildId, actor, { page: 'slots' }, feedback),
    highlight,
  };
}

export function runDiceAction(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  choice: DiceChoice,
  bet: number,
): ActionWithHighlight {
  const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
  if (disabledMsg) {
    return {
      msg: buildMenuMessage(ctx, guildId, actor, { page: 'dice', choice }, { type: 'error', text: disabledMsg }),
    };
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const res = ctx.services.economy.playDice(guildId, actor.id, bet, choice);
  if (!res.ok) {
    return {
      msg: buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'dice', choice },
        { type: 'error', text: formatSoloBetError(res.reason, bet, cfg.currencyName) },
      ),
    };
  }

  const { feedback, highlight } = formatDiceMenuOutcome(actor.id, res, cfg);
  return {
    msg: buildMenuMessage(ctx, guildId, actor, { page: 'dice', choice }, feedback),
    highlight,
  };
}

export function buildBlackjackResponse(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  res: BlackjackActionResult,
): ActionWithHighlight {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  if (!res.ok) {
    return {
      msg: buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'bj' },
        { type: 'error', text: formatBlackjackActionError(res.reason, null, cfg.currencyName) },
      ),
    };
  }

  const feedback = formatBlackjackOutcomeFeedback(res.game, res.balance, cfg.currencyName);
  const view: MenuView =
    res.game.status === 'playing'
      ? { page: 'bj' }
      : { page: 'bj', finishedGame: res.game, balanceAfterFinish: res.balance };

  const highlight: MessageCreateOptions | undefined =
    res.game.status !== 'playing'
      ? {
          embeds: [
            buildBlackjackPublicReportEmbed({
              playerId: actor.id,
              playerDisplayName: actor.displayName,
              playerAvatarUrl: actor.avatarUrl,
              game: res.game,
              cfg,
            }),
          ],
        }
      : undefined;

  return {
    msg: buildMenuMessage(ctx, guildId, actor, view, feedback),
    highlight,
  };
}

async function handleSoloActButton(input: MenuButtonContext): Promise<boolean> {
  const { interaction, ctx, guildId, actor, parts } = input;
  const action = parts[2];
  const sourcePage: 'home' | 'solo' = parts[3] === 'solo' ? 'solo' : 'home';
  const view: MenuView = { page: sourcePage };

  if (action === 'daily') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
    if (disabledMsg) {
      await updateButtonPage(input, view, { type: 'error', text: disabledMsg });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    const res = ctx.services.economy.claimDaily(guildId, actor.id);
    await updateButtonPage(input, view, formatDailyMenuFeedback(res, cfg));
    return true;
  }

  if (action === 'work') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'economy', '经济系统');
    if (disabledMsg) {
      await updateButtonPage(input, view, { type: 'error', text: disabledMsg });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    const res = ctx.services.economy.work(guildId, actor.id);
    await updateButtonPage(input, view, formatWorkMenuFeedback(res, cfg));
    return true;
  }

  if (action === 'fortune') {
    const disabledMsg = checkModuleDisabled(ctx, guildId, 'fun', '娱乐互动');
    if (disabledMsg) {
      await updateButtonPage(input, view, { type: 'error', text: disabledMsg });
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
    const res = ctx.services.fun.drawDailyFortune(guildId, actor.id);
    const { feedback, highlight } = formatFortuneMenuOutcome(actor.id, res, cfg);
    await updateButtonPage(input, view, feedback);
    if (highlight) {
      await sendPublicBroadcast(interaction, highlight);
    }
    return true;
  }

  return false;
}

const SOLO_BUTTON_ROUTES: ActionRouteTable<MenuButtonContext> = {
  exact: {
    act: handleSoloActButton,
    slots: async (input) => {
      const bet = parsePositiveInt(input.parts[2] ?? '') ?? 0;
      const out = runSlotsAction(input.ctx, input.guildId, input.actor, bet);
      await input.interaction.update(out.msg);
      if (out.highlight) {
        await sendPublicBroadcast(input.interaction, out.highlight);
      }
    },
    dice_pick: async (input) => {
      const disabledMsg = checkModuleDisabled(input.ctx, input.guildId, 'economy', '经济系统');
      if (disabledMsg) {
        await updateButtonPage(input, { page: 'home' }, { type: 'error', text: disabledMsg });
        return;
      }
      const choice = parseDiceChoice(input.parts[2]);
      await updateButtonPage(input, { page: 'dice', choice });
    },
    dice_bet: async (input) => {
      const choice = parseDiceChoice(input.parts[2]);
      const bet = parsePositiveInt(input.parts[3] ?? '') ?? 0;
      const out = runDiceAction(input.ctx, input.guildId, input.actor, choice, bet);
      await input.interaction.update(out.msg);
      if (out.highlight) {
        await sendPublicBroadcast(input.interaction, out.highlight);
      }
    },
    bj_start: async (input) => {
      const disabledMsg = checkModuleDisabled(input.ctx, input.guildId, 'economy', '经济系统');
      if (disabledMsg) {
        await updateButtonPage(input, { page: 'bj' }, { type: 'error', text: disabledMsg });
        return;
      }
      const bet = parsePositiveInt(input.parts[2] ?? '') ?? 0;
      const res = input.ctx.services.blackjack.startGame(input.guildId, input.actor.id, bet);
      const out = buildBlackjackResponse(input.ctx, input.guildId, input.actor, res);
      await input.interaction.update(out.msg);
      if (out.highlight) {
        await sendPublicBroadcast(input.interaction, out.highlight);
      }
    },
    bj: async (input) => {
      const disabledMsg = checkModuleDisabled(input.ctx, input.guildId, 'economy', '经济系统');
      if (disabledMsg) {
        await updateButtonPage(input, { page: 'bj' }, { type: 'error', text: disabledMsg });
        return;
      }
      const action = input.parts[2];
      const res =
        action === 'hit'
          ? input.ctx.services.blackjack.hit(input.guildId, input.actor.id)
          : action === 'double'
            ? input.ctx.services.blackjack.doubleDown(input.guildId, input.actor.id)
            : input.ctx.services.blackjack.stand(input.guildId, input.actor.id);
      const out = buildBlackjackResponse(input.ctx, input.guildId, input.actor, res);
      await input.interaction.update(out.msg);
      if (out.highlight) {
        await sendPublicBroadcast(input.interaction, out.highlight);
      }
    },
  },
};

export async function tryHandleSoloGameButton(input: MenuButtonContext): Promise<boolean> {
  return dispatchByAction(input.parts[1], input, SOLO_BUTTON_ROUTES);
}
