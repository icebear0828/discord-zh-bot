import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type Client,
  type Guild,
} from 'discord.js';
import type { AppContext } from '../../core/context.js';
import type { GiveawayRecord } from '../../db/repositories/giveawayRepo.js';
import { COLORS } from '../../ui/embeds.js';
import { editChannelMessage, fetchSendableChannel } from '../menuHelpers.js';

export function buildGiveawayMessage(
  gw: GiveawayRecord,
  entryCount: number,
): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const endUnix = Math.floor(gw.endsAt / 1000);
  const requirements: string[] = [];
  if (gw.minLevel > 0) requirements.push(`最低等级 **Lv.${gw.minLevel}**`);
  if (gw.requiredRoleId) requirements.push(`需持有身份组 <@&${gw.requiredRoleId}>`);
  const reqLine = requirements.length > 0 ? requirements.join(' ｜ ') : '无门槛，全员可参与';

  if (gw.ended) {
    const winnerMentions =
      gw.winners.length > 0
        ? gw.winners.map((id) => `<@${id}>`).join('、')
        : '无人参与，本次流拍';

    const embed = new EmbedBuilder()
      .setColor(COLORS.WARNING)
      .setTitle(`🎉 抽奖已开奖：${gw.prize}`)
      .setDescription(
        [
          `🏆 中奖者：${winnerMentions}`,
          `🎁 中奖名额：**${gw.winnerCount}** 人 ｜ 有效参与：**${entryCount}** 人`,
          `👤 发起人：<@${gw.hostId}>`,
        ].join('\n'),
      )
      .setFooter({ text: `抽奖编号 #${gw.id}` })
      .setTimestamp(gw.endsAt);

    return { embeds: [embed], components: [] };
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle(`🎁 抽奖进行中：${gw.prize}`)
    .setDescription(
      [
        `点击下方 **🎉 参与抽奖** 按钮即可报名（再点一次可取消）。`,
        `\n⏰ 开奖时间：<t:${endUnix}:R>（<t:${endUnix}:f>）`,
        `🏆 中奖名额：**${gw.winnerCount}** 人 ｜ 当前参与：**${entryCount}** 人`,
        `📌 参与门槛：${reqLine}`,
        `👤 发起人：<@${gw.hostId}>`,
      ].join('\n'),
    )
    .setFooter({ text: `抽奖编号 #${gw.id}` })
    .setTimestamp(gw.endsAt);

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`giveaway:join:${gw.id}`)
      .setLabel(`参与抽奖 (${entryCount})`)
      .setEmoji('🎉')
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row] };
}

export async function refreshGiveawayPanelMessage(params: {
  ctx: AppContext;
  giveawayId: number;
  entryCount: number;
  client: Client;
  guild?: Guild | null;
  directMessage?: { edit: (payload: ReturnType<typeof buildGiveawayMessage>) => Promise<unknown> } | null;
}): Promise<void> {
  const { ctx, giveawayId, entryCount, client, guild, directMessage } = params;
  const gw = ctx.services.giveaway.getById(giveawayId);
  if (!gw) return;
  const payload = buildGiveawayMessage(gw, entryCount);
  if (directMessage) {
    await directMessage.edit(payload).catch(() => undefined);
    return;
  }
  await editChannelMessage(client, gw.channelId, gw.messageId, payload, guild);
}

export async function finalizeAndAnnounceGiveaway(params: {
  ctx: AppContext;
  giveawayId: number;
  mode: 'finalize' | 'reroll';
  client: Client;
  guild?: Guild | null;
}): Promise<GiveawayRecord | null> {
  const { ctx, giveawayId, mode, client, guild } = params;
  const updated =
    mode === 'finalize'
      ? ctx.services.giveaway.finalizeGiveaway(giveawayId)
      : ctx.services.giveaway.rerollGiveaway(giveawayId);
  if (!updated) return null;

  const entryCount = ctx.services.giveaway.countEntries(updated.id);
  const resolvedGuild = guild ?? client.guilds?.cache?.get(updated.guildId) ?? null;
  let ch = await fetchSendableChannel(
    resolvedGuild ?? client,
    updated.channelId,
    resolvedGuild ? client : null,
  );
  if (!ch && resolvedGuild) {
    const cached = resolvedGuild.channels?.cache?.get(updated.channelId);
    if (cached && cached.type === ChannelType.GuildText) {
      ch = cached;
    }
  }
  if (ch) {
    const msg = await ch.messages.fetch(updated.messageId).catch(() => null);
    if (msg) {
      await msg.edit(buildGiveawayMessage(updated, entryCount)).catch(() => undefined);
    }
    const announceText =
      updated.winners.length > 0
        ? `🎉 恭喜 ${updated.winners.map((w) => `<@${w}>`).join('、')} 在抽奖 **#${updated.id}「${updated.prize}」** 中获奖！`
        : `抽奖 **#${updated.id}「${updated.prize}」** 已结束，因无人参与流拍。`;
    await ch.send(announceText).catch(() => undefined);
  }

  return updated;
}
