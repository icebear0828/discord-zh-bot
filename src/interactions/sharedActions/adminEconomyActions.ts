import type { EmbedBuilder, Guild } from 'discord.js';
import type { AppContext } from '../../core/context.js';
import { createSuccessEmbed } from '../../ui/embeds.js';

export interface AdminPublicEmbedPayload {
  content: string;
  embeds: EmbedBuilder[];
}

export interface AdminGrantCoinsResult {
  isGrant: boolean;
  newCoins: number;
  publicPayload?: AdminPublicEmbedPayload;
  deductEmbed?: EmbedBuilder;
  menuFeedbackText: string;
}

export function executeAdminGrantCoins(params: {
  ctx: AppContext;
  guildId: string;
  adminId: string;
  targetId: string;
  amount: number;
}): AdminGrantCoinsResult {
  const { ctx, guildId, adminId, targetId, amount } = params;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const updated = ctx.repos.profile.addCoins(guildId, targetId, amount);

  if (amount > 0) {
    return {
      isGrant: true,
      newCoins: updated.coins,
      publicPayload: {
        content: `🎁 <@${targetId}> 收到管理员发放的${cfg.currencyName}福利！`,
        embeds: [
          createSuccessEmbed(
            `🎁 管理员发放${cfg.currencyName}`,
            `管理员 <@${adminId}> 向 <@${targetId}> 发放了 ${cfg.currencyEmoji} **+${amount}** ${cfg.currencyName}！\n当前口袋现金：**${updated.coins}** ${cfg.currencyName}`,
          ),
        ],
      },
      menuFeedbackText: `已向 <@${targetId}> 发放 **+${amount}** ${cfg.currencyName}（当前现金 **${updated.coins}**）。`,
    };
  }

  const absAmount = Math.abs(amount);
  return {
    isGrant: false,
    newCoins: updated.coins,
    deductEmbed: createSuccessEmbed(
      `💸 管理员扣除${cfg.currencyName}`,
      `已从 <@${targetId}> 的口袋扣除 ${cfg.currencyEmoji} **${absAmount}** ${cfg.currencyName}，当前剩余：**${updated.coins}** ${cfg.currencyName}。`,
    ),
    menuFeedbackText: `已从 <@${targetId}> 扣除 **${absAmount}** ${cfg.currencyName}（剩余现金 **${updated.coins}**）。`,
  };
}

export async function executeAdminGrantAllCoins(params: {
  ctx: AppContext;
  guildId: string;
  adminId: string;
  guild: Guild;
  amount: number;
}): Promise<{ humanCount: number; publicEmbed: EmbedBuilder; menuFeedbackText: string }> {
  const { ctx, guildId, adminId, guild, amount } = params;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;
  const members = await guild.members.fetch();
  const humanIds = [...members.values()].filter((m) => !m.user.bot).map((m) => m.id);

  ctx.db.transaction(() => {
    for (const uid of humanIds) {
      ctx.repos.profile.addCoins(guildId, uid, amount);
    }
  })();

  const publicEmbed = createSuccessEmbed(
    '🎉 全服福利发放！',
    `管理员 <@${adminId}> 向全服 **${humanIds.length}** 位真实群友每人发放了 ${cfg.currencyEmoji} **+${amount}** ${cfg.currencyName}！`,
  );
  return {
    humanCount: humanIds.length,
    publicEmbed,
    menuFeedbackText: `🎉 已向全服 **${humanIds.length}** 位群友每人发放 **+${amount}** ${cfg.currencyName}！`,
  };
}

export type AdminRandomRedPacketResult =
  | {
      ok: true;
      publicPayload: AdminPublicEmbedPayload;
      menuFeedbackText: string;
    }
  | {
      ok: false;
      errorText: string;
    };

export async function executeAdminRandomRedPacket(params: {
  ctx: AppContext;
  guildId: string;
  adminId: string;
  guild: Guild | null;
  totalAmount: number;
  count: number;
  greeting: string;
  fallbackToDbProfiles?: boolean;
}): Promise<AdminRandomRedPacketResult> {
  const { ctx, guildId, adminId, guild, totalAmount, count, greeting, fallbackToDbProfiles } =
    params;
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId).economy;

  let candidateIds: string[] = [];
  if (guild?.members?.fetch) {
    const fetched = await guild.members.fetch().catch(() => null);
    if (fetched) {
      candidateIds = [...fetched.values()].filter((m) => !m.user?.bot).map((m) => m.id);
    }
  }
  if (candidateIds.length === 0 && fallbackToDbProfiles) {
    const rows = ctx.db
      .prepare('SELECT user_id FROM member_profiles WHERE guild_id = ? LIMIT 200')
      .all(guildId) as Array<{ user_id: string }>;
    candidateIds = rows.map((r) => r.user_id);
  }

  const res = ctx.services.multiplayer.distributeRandomRedPacket({
    guildId,
    candidateUserIds: candidateIds,
    totalAmount,
    count,
  });
  if (!res.ok) {
    return {
      ok: false,
      errorText:
        res.reason === 'no_candidates'
          ? '当前没有可派发红包的真实群友。'
          : '当前没有可派发红包的真实群友或参数无效。',
    };
  }

  const shareLines = res.shares.slice(0, 30).map((s, idx) => {
    const crown = res.bestLuckUserId === s.userId ? '👑 ' : `${idx + 1}. `;
    return `${crown}<@${s.userId}> 随机分得 ${cfg.currencyEmoji} **+${s.amount}** ${cfg.currencyName}（余额 **${s.newBalance}**）`;
  });
  if (res.shares.length > 30) {
    shareLines.push(`*…等共 ${res.shares.length} 位幸运群友*`);
  }

  const publicPayload: AdminPublicEmbedPayload = {
    content: `🧧 管理员 <@${adminId}> 随机派发了 **${res.totalAmount}** ${cfg.currencyName} 拼手气大红包（共 **${res.winnerCount}** 份）！`,
    embeds: [
      createSuccessEmbed(
        `🧧 ${greeting}`,
        [
          `派发管理员：<@${adminId}>`,
          `红包总额：${cfg.currencyEmoji} **${res.totalAmount}** ${cfg.currencyName} ｜ 随机抽取：**${res.winnerCount}** 位群友`,
          `👑 **手气最佳**：<@${res.bestLuckUserId}>（独揽 **+${res.bestLuckAmount}** ${cfg.currencyName}）`,
          '',
          '**🎲 随机派发明细：**',
          ...shareLines,
        ].join('\n'),
      ),
    ],
  };

  return {
    ok: true,
    publicPayload,
    menuFeedbackText: `🎲 已随机抽取 **${res.winnerCount}** 位群友派发共计 **${res.totalAmount}** ${cfg.currencyName}！手气最佳：<@${res.bestLuckUserId}>（+${res.bestLuckAmount}）。`,
  };
}
