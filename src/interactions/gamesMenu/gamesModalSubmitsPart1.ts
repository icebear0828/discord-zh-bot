import type { ModalSubmitInteraction } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { isMemberBotAdmin } from '../../services/permissionService.js';
import { createSuccessEmbed } from '../../ui/embeds.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor, MenuFeedback, MenuView } from '../../ui/menuShared.js';
import { dispatchByAction, type ActionRouteTable } from '../menu/subRouter.js';
import {
  checkModuleDisabled,
  editChannelMessage,
  parseIntInRange,
  parsePositiveInt,
  respondFromModal,
  sendPublicBroadcast,
} from '../menuHelpers.js';
import {
  checkChaosAndEconomyModules,
  createAndAnnounceOpenDuel,
  executeGuessNumberBomb,
} from '../sharedActions/gamesAndDuelActions.js';
import { launchNumberBomb, launchRouletteRoom } from './gamesLaunchHelpers.js';

interface GamesModalInput {
  interaction: ModalSubmitInteraction;
  ctx: AppContext;
  guildId: string;
  actor: MenuActor;
  parts: readonly string[];
}

async function replyModalMenu(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  view: MenuView,
  feedback: MenuFeedback,
): Promise<true> {
  await respondFromModal(interaction, buildMenuMessage(ctx, guildId, actor, view, feedback));
  return true;
}

const MODAL_PART1_ROUTES: ActionRouteTable<GamesModalInput> = {
  exact: {
    prop_nick: async ({ interaction, ctx, guildId, actor, parts }) => {
      const targetId = parts[3];
      if (!targetId) return false;
      const disabledMsg = checkModuleDisabled(ctx, guildId, 'socialGames', '整蛊与博弈');
      if (disabledMsg) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: disabledMsg });
      }
      const newNick = interaction.fields.getTextInputValue('nickname').trim();
      if (!newNick || newNick.length > 32) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: '新昵称长度必须在 1 ~ 32 个字符之间。' });
      }
      if (interaction.guild?.ownerId === targetId) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: '⚠️ Discord 限制机器人无法修改服务器群主的昵称（未扣除道具）。' });
      }
      if (!ctx.services.chaos.reserveProp(guildId, actor.id, 'nickname')) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: '你没有可用的「🎭 改昵称卡」。' });
      }

      const member = await interaction.guild?.members.fetch(targetId).catch(() => null);
      if (!member) {
        ctx.services.chaos.refundProp(guildId, actor.id, 'nickname');
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: '无法获取目标群友信息（已退回道具）。' });
      }

      const guildCfg = ctx.repos.guildConfig.getOrCreate(guildId);
      const isTargetAdmin = isMemberBotAdmin(member, guildCfg, targetId);
      if (isTargetAdmin) {
        ctx.services.chaos.refundProp(guildId, actor.id, 'nickname');
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'props' }, { type: 'error', text: '🛡️ 不能对服务器管理员或 Bot 管理员使用「改昵称卡」（已退回道具）。' });
      }

      const oldName = member.displayName;
      try {
        await member.setNickname(newNick, `被 ${actor.displayName} 使用了黑市改昵称卡`);
      } catch {
        ctx.services.chaos.refundProp(guildId, actor.id, 'nickname');
        return replyModalMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'props' },
          { type: 'error', text: '⚠️ 修改失败（对方身份组高于 Bot 或权限不足），已退回你的改昵称卡！' },
        );
      }

      await sendPublicBroadcast(interaction, {
        content: `🎭 整蛊成功！<@${actor.id}> 使用「改昵称卡」强行把 **${oldName}** (<@${targetId}>) 的昵称改成了 **「${newNick}」**！`,
      });
      return replyModalMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'props' },
        { type: 'success', text: `🎭 已将 <@${targetId}> 强制改名为 **「${newNick}」**！` },
      );
    },

    bounty: async ({ interaction, ctx, guildId, actor, parts }) => {
      const targetId = parts[3];
      if (!targetId) return false;
      const disabledMsg = checkChaosAndEconomyModules(ctx, guildId);
      if (disabledMsg) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bounty' }, { type: 'error', text: disabledMsg });
      }
      const amount = parsePositiveInt(interaction.fields.getTextInputValue('amount'));
      if (!amount) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bounty' }, { type: 'error', text: '悬赏金额必须是大于 0 的正整数。' });
      }
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
      const res = ctx.services.chaos.placeBounty(guildId, actor.id, targetId, amount);
      if (!res.ok) {
        const text =
          res.reason === 'below_min'
            ? `最低悬赏金额为 **${res.minAmount}** ${cfg.currencyName}。`
            : res.reason === 'insufficient_funds'
              ? `你的口袋现金不足 **${amount}** ${cfg.currencyName}。`
              : '不能悬赏自己！';
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bounty' }, { type: 'error', text });
      }

      await sendPublicBroadcast(interaction, {
        allowedMentions: { users: [targetId] },
        content: `🎯 全服通缉令！<@${actor.id}> 出资 **${amount}** ${cfg.currencyName} 悬赏 <@${targetId}>（累计赏金池 **${res.totalTargetBounty}** ${cfg.currencyName}）！偷赢或决斗击败即可领走！`,
        embeds: [
          createSuccessEmbed(
            '🎯 全服通缉令发布！',
            `<@${targetId}> 当前累计赏金池：${cfg.currencyEmoji} **${res.totalTargetBounty}** ${cfg.currencyName}\n成功**偷钱得手**或**骰子决斗获胜**的群友将立即独吞全部赏金！`,
          ),
        ],
      });
      return replyModalMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'bounty' },
        { type: 'success', text: `🎯 已成功对 <@${targetId}> 悬赏 **${amount}** ${cfg.currencyName}（当前赏金池 **${res.totalTargetBounty}**）！` },
      );
    },

    roulette: async ({ interaction, ctx, guildId, actor }) => {
      const fee = parsePositiveInt(interaction.fields.getTextInputValue('entryFee')) ?? 0;
      const maxP = parseIntInRange(interaction.fields.getTextInputValue('maxPlayers'), 2, 6) ?? 0;
      let rawBullets = '1';
      try {
        rawBullets = interaction.fields.getTextInputValue('bullets').trim() || '1';
      } catch {
        rawBullets = '1';
      }
      const bullets = parseIntInRange(rawBullets, 1, 3);
      if (fee < 50 || maxP < 2 || maxP > 6 || bullets === null) {
        return replyModalMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'roulette' },
          { type: 'error', text: '入场费需 >= 50，座位数为 2 ~ 6，实弹数为 1 ~ 3 发。' },
        );
      }
      const fb = await launchRouletteRoom(interaction, ctx, guildId, actor, fee, maxP, bullets);
      return replyModalMenu(interaction, ctx, guildId, actor, { page: 'roulette' }, fb);
    },

    roulette_1v1: async ({ interaction, ctx, guildId, actor, parts }) => {
      const opponentId = parts[3];
      if (!opponentId) return false;
      const disabledMsg = checkChaosAndEconomyModules(ctx, guildId);
      if (disabledMsg) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'duel' }, { type: 'error', text: disabledMsg });
      }
      if (!interaction.channel?.isSendable()) {
        return replyModalMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'duel' },
          { type: 'error', text: '当前频道不支持发送公开决斗卡片，请在普通文字频道中重试。' },
        );
      }
      const bet = parsePositiveInt(interaction.fields.getTextInputValue('bet')) ?? 0;
      const bullets = parseIntInRange(interaction.fields.getTextInputValue('bullets'), 1, 3);
      if (bet < 50 || bullets === null) {
        return replyModalMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'duel' },
          { type: 'error', text: '1v1 轮盘赌注需 >= 50，实弹数必须在 1 ~ 3 发之间。' },
        );
      }
      const res = createAndAnnounceOpenDuel(ctx, {
        kind: 'roulette',
        guildId,
        channelId: interaction.channel.id,
        challengerId: actor.id,
        opponentId,
        bet,
        bullets,
      });
      if (!res.ok) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'duel' }, { type: 'error', text: res.errorText });
      }
      const broadcast = await sendPublicBroadcast(interaction, res.publicPayload);
      if (!broadcast.sent || !broadcast.messageId) {
        res.rollback();
        return replyModalMenu(
          interaction,
          ctx,
          guildId,
          actor,
          { page: 'duel' },
          { type: 'error', text: '无法在当前频道发送 1v1 轮盘挑战卡片，赌注已自动退回。' },
        );
      }
      res.bindMessage(broadcast.messageId);
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
      return replyModalMenu(
        interaction,
        ctx,
        guildId,
        actor,
        { page: 'duel' },
        {
          type: 'success',
          text: `🔫 已向 <@${opponentId}> 发起 1v1 俄罗斯轮盘挑战（赌注 **${bet}** ${cfg.currencyName} · **${bullets}/6** 发实弹），房间 **#${res.duelId}**！`,
        },
      );
    },

    bomb: async ({ interaction, ctx, guildId, actor }) => {
      const penalty = parsePositiveInt(interaction.fields.getTextInputValue('penalty')) ?? 0;
      const fb = await launchNumberBomb(interaction, ctx, guildId, actor, penalty);
      return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bomb' }, fb);
    },

    bomb_guess: async ({ interaction, ctx, guildId, actor, parts }) => {
      const disabledMsg = checkChaosAndEconomyModules(ctx, guildId);
      if (disabledMsg) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bomb' }, { type: 'error', text: disabledMsg });
      }
      const gameId = Number(parts[3]);
      if (!Number.isInteger(gameId) || gameId <= 0) return false;
      const guess = parseIntInRange(interaction.fields.getTextInputValue('guess'), 1, 100);
      if (guess === null) {
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bomb' }, { type: 'error', text: '请输入 1 ~ 100 范围内的整数。' });
      }
      const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
      const res = executeGuessNumberBomb(ctx, guildId, gameId, actor.id, guess);
      if (!res.ok) {
        if (res.staleCard) {
          await editChannelMessage(
            interaction.client,
            res.staleCard.channelId,
            res.staleCard.messageId,
            res.staleCard.payload,
            interaction.guild,
          );
        }
        return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bomb' }, { type: 'error', text: res.errorText });
      }

      await editChannelMessage(
        interaction.client,
        res.channelId,
        res.messageId,
        res.cardPayload,
        interaction.guild,
      );
      const fb: MenuFeedback = res.exploded
        ? { type: 'error', text: `💥 踩雷了！猜中 **${res.guess}** 被扣除 **${res.penaltyPaid}** ${cfg.currencyName}！` }
        : { type: 'success', text: `😅 没炸！安全区间缩小为 **[${res.minBound} ~ ${res.maxBound}]**！` };
      return replyModalMenu(interaction, ctx, guildId, actor, { page: 'bomb' }, fb);
    },
  },
};

export async function tryHandleGamesModalPart1(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  return dispatchByAction(parts[2], { interaction, ctx, guildId, actor, parts }, MODAL_PART1_ROUTES);
}
