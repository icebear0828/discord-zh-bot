import { ButtonStyle, EmbedBuilder } from 'discord.js';
import type { EconomyConfig } from '../config/defaults.js';
import { PET_BOSS_BONUS_CAP } from '../config/economyConstants.js';
import type { WorldEvent, WorldEventParticipant } from '../db/repositories/worldEventRepo.js';
import {
  RPG_BOSS_HEAVY_BONUS_CAP,
  RPG_BOSS_NORMAL_BONUS_CAP,
  type BossAttackMode,
  type BossRewardEntry,
} from '../services/worldEventService.js';
import type { AppContext } from '../core/context.js';
import { COLORS, renderProgressBar } from './embeds.js';
import {
  buttonRow,
  makeButton,
  resolveColor,
  truncateText,
  withFeedback,
  type BuiltButtonMessage,
  type BuiltMenuMessage,
  type MenuActor,
  type MenuComponentRow,
  type MenuFeedback,
} from './menuShared.js';

export function formatBossAttackLog(
  userId: string,
  mode: BossAttackMode,
  res: {
    missed: boolean;
    crit: boolean;
    damage: number;
    petName: string | null;
    petBonus: number;
    rpgBonus?: number;
    rpgHeroLabel?: string | null;
    killed: boolean;
    rewards?: readonly BossRewardEntry[];
    event?: Pick<WorldEvent, 'rewardPool'>;
  },
  economyCfg?: Pick<EconomyConfig, 'currencyName'>,
): string {
  if (res.missed) {
    return `<@${userId}> 蓄力重击挥空了！（0 伤害）`;
  }
  const bonusParts: string[] = [];
  if (res.petName) {
    bonusParts.push(`🐾${res.petName}助战+${res.petBonus}`);
  }
  const rpgBonus = res.rpgBonus ?? 0;
  if (rpgBonus > 0) {
    bonusParts.push(`${res.rpgHeroLabel ?? '⚔️勇者'}增伤+${rpgBonus}`);
  }
  const bonusTag = bonusParts.length > 0 ? `（${bonusParts.join('｜')}）` : '';
  const mvpBonus = res.event ? Math.floor(res.event.rewardPool * 0.25) : 0;
  const currencyName = economyCfg?.currencyName ?? '';
  const killerDust = res.rewards?.find((r) => r.userId === userId)?.dustAwarded ?? 0;
  const dustTag = killerDust > 0 ? `，✨ 魔尘 +${killerDust}` : '';
  const killTag = res.killed
    ? mvpBonus > 0 && currencyName
      ? ` 🏆 拿下尾刀绝杀（额外 25% 尾刀奖 +${mvpBonus} ${currencyName}${dustTag}）！`
      : ` 🏆 拿下尾刀绝杀（额外 25% 尾刀奖${dustTag}）！`
    : '';
  return `<@${userId}> ${mode === 'heavy' ? '蓄力重击' : '普通攻击'}${res.crit ? '💥暴击' : ''}造成了 **${res.damage}** 伤害！${bonusTag}${killTag}`;
}

export function parseBossRewardsJson(raw: string): BossRewardEntry[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: BossRewardEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (
        typeof obj.userId === 'string' &&
        typeof obj.damage === 'number' &&
        typeof obj.baseReward === 'number' &&
        typeof obj.mvpBonus === 'number' &&
        typeof obj.totalReward === 'number'
      ) {
        const dustAwarded =
          typeof obj.dustAwarded === 'number' && Number.isFinite(obj.dustAwarded)
            ? Math.max(0, Math.floor(obj.dustAwarded))
            : 0;
        list.push({
          userId: obj.userId,
          damage: obj.damage,
          baseReward: obj.baseReward,
          mvpBonus: obj.mvpBonus,
          totalReward: obj.totalReward,
          dustAwarded,
        });
      }
    }
    return list;
  } catch {
    return [];
  }
}

function parseBossConsolationsJson(raw: string): Array<{ userId: string; amount: number }> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: Array<{ userId: string; amount: number }> = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.userId === 'string' && typeof obj.amount === 'number') {
        list.push({ userId: obj.userId, amount: obj.amount });
      }
    }
    return list;
  } catch {
    return [];
  }
}

export function buildWorldStatusView(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback: MenuFeedback | undefined,
): BuiltMenuMessage {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const activeEvents = ctx.services.worldEvent.listActiveWorldEvents(guildId);
  const active = activeEvents[0] ?? null;
  const recent = ctx.services.worldEvent.listRecentWorldEvents(guildId, 3);
  const activePet = ctx.services.socialPet.getActivePet(guildId, actor.id);

  const lines: string[] = [];
  const components: MenuComponentRow[] = [];

  if (active) {
    const expUnix = Math.floor(active.expiresAt / 1000);
    const participants = ctx.repos.worldEvent.listParticipants(active.id);
    if (active.eventType === 'chest') {
      lines.push(
        `🎁 **正在进行：${active.name}**（#${active.id}）`,
        `${active.flavor}`,
        `剩余份数：**${active.remainingShares} / ${active.totalShares}** ｜ 剩余总额：**${active.remainingAmount}** ${cfg.economy.currencyName}`,
        `⏳ 消失时间：<t:${expUnix}:R>`,
      );
      components.push(
        buttonRow(
          makeButton(`menu:world:claim_chest:${active.id}`, '🎁 立即抢宝箱', ButtonStyle.Success),
          ...(actor.isAdmin
            ? [makeButton(`menu:world:post_card:${active.id}`, '📢 重发到当前频道', ButtonStyle.Primary)]
            : []),
        ),
      );
    } else {
      const ratio = active.currentHp / Math.max(1, active.maxHp);
      const topHitters = participants
        .slice(0, 5)
        .map((p, idx) => `${idx + 1}. <@${p.userId}> — **${p.damageOrReward}** 伤害`);
      const petBonus = activePet
        ? Math.min(PET_BOSS_BONUS_CAP, Math.floor(activePet.atk * 0.5))
        : 0;
      lines.push(
        `👹 **世界 Boss：${active.name}**（#${active.id}）`,
        `${active.flavor}`,
        `❤️ HP：**${active.currentHp} / ${active.maxHp}** \`${renderProgressBar(ratio, 12)}\``,
        `💰 奖池：**${active.rewardPool}** ${cfg.economy.currencyName}（尾刀额外 **+${Math.floor(active.rewardPool * 0.25)}** ${cfg.economy.currencyName}）`,
        `⏳ 撤退时间：<t:${expUnix}:R>`,
        ...(activePet
          ? [`🐾 出战宠物 **${activePet.nickname}** 将助战 **+${petBonus}** 伤害（上限 +${PET_BOSS_BONUS_CAP}）！`]
          : []),
        ...(topHitters.length > 0 ? ['', '**当前伤害榜 Top5：**', ...topHitters] : []),
      );
      components.push(
        buttonRow(
          makeButton(`menu:world:boss_hit:${active.id}:normal`, '⚔️ 普通攻击 (12s)', ButtonStyle.Primary),
          makeButton(`menu:world:boss_hit:${active.id}:heavy`, '💥 蓄力重击 (25s)', ButtonStyle.Danger),
          ...(actor.isAdmin
            ? [makeButton(`menu:world:post_card:${active.id}`, '📢 重发到当前频道', ButtonStyle.Secondary)]
            : []),
        ),
      );
    }

    if (activeEvents.length > 1) {
      lines.push(
        '',
        `**其他活跃世界事件（共 ${activeEvents.length} 个进行中）：**`,
        ...activeEvents.slice(1).map((ev) => {
          const icon = ev.eventType === 'chest' ? '🎁' : '👹';
          const detailText =
            ev.eventType === 'chest'
              ? `剩余 ${ev.remainingShares}/${ev.totalShares} 份`
              : `HP ${ev.currentHp}/${ev.maxHp}`;
          return `• ${icon} #${ev.id} **${ev.name}**（${detailText}，频道 <#${ev.channelId}>）`;
        }),
      );
    }
  } else {
    lines.push(
      '🌌 **当前暂无活跃宝箱或 Boss。**',
      `自动触发条件：每 **${cfg.games.eventMsgThreshold}** 条活跃发言且距上次 >= **${cfg.games.eventCooldownSec}** 秒。`,
    );
    if (actor.isAdmin) {
      components.push(
        buttonRow(
          makeButton('menu:world:spawn_chest', '🎁 管理员放宝箱', ButtonStyle.Success),
          makeButton('menu:world:spawn_boss', '👹 管理员召 Boss', ButtonStyle.Danger),
        ),
      );
    }
  }

  if (recent.length > 0) {
    lines.push(
      '',
      '**近期世界事件：**',
      ...recent.map((e) => {
        const icon = e.eventType === 'chest' ? '🎁' : '👹';
        const status =
          e.status === 'active' ? '进行中' : e.status === 'completed' ? '已完结' : '已过期';
        return `• ${icon} #${e.id} **${e.name}**（${status}${e.killerId ? `，尾刀 <@${e.killerId}>` : ''}）`;
      }),
    );
  }

  components.push(
    buttonRow(
      makeButton('menu:nav:world_status', '🔄 刷新状态', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  );

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.ERROR, feedback))
    .setAuthor({ name: `${actor.displayName} · 宝箱与世界 Boss`, iconURL: actor.avatarUrl })
    .setTitle('👹 天降宝箱与世界 Boss')
    .setDescription(withFeedback(lines.join('\n'), feedback))
    .setTimestamp();

  return { embeds: [embed], components };
}

export function buildWorldChestCard(
  event: WorldEvent,
  participants: readonly WorldEventParticipant[],
  economyCfg: EconomyConfig,
): BuiltButtonMessage {
  const claimLines = participants.map(
    (p) => `• <@${p.userId}> 抢到了 ${economyCfg.currencyEmoji} **${p.damageOrReward}** ${economyCfg.currencyName}`,
  );

  if (event.status === 'active') {
    const expUnix = Math.floor(event.expiresAt / 1000);
    const embed = new EmbedBuilder()
      .setColor(COLORS.GOLD)
      .setTitle(`🎁 天降宝箱：${event.name}`)
      .setDescription(
        truncateText(
          [
            event.flavor,
            '',
            `总奖池：${economyCfg.currencyEmoji} **${event.rewardPool}** ${economyCfg.currencyName} ｜ 剩余：**${event.remainingShares}/${event.totalShares}** 份`,
            `⏳ 消失倒计时：<t:${expUnix}:R>`,
            ...(claimLines.length > 0 ? ['', '**已开启记录：**', ...claimLines] : []),
          ].join('\n'),
          4096,
        ),
      )
      .setFooter({ text: `世界事件 #${event.id}` })
      .setTimestamp();

    return {
      embeds: [embed],
      components: [
        buttonRow(
          makeButton(
            `ev:chest:claim:${event.id}`,
            `🎁 抢宝箱！(剩余 ${event.remainingShares}/${event.totalShares})`,
            ButtonStyle.Success,
          ),
        ),
      ],
    };
  }

  const embed = new EmbedBuilder()
    .setColor(event.status === 'completed' ? COLORS.SUCCESS : COLORS.WARNING)
    .setTitle(
      event.status === 'completed'
        ? `🎁 宝箱「${event.name}」已被抢空！`
        : `⌛ 宝箱「${event.name}」已消失`,
    )
    .setDescription(
      truncateText(
        [
          `本轮宝箱总额 **${event.rewardPool}** ${economyCfg.currencyName}（共 ${event.totalShares} 份）。`,
          ...(claimLines.length > 0 ? ['', '**幸运开启记录：**', ...claimLines] : ['无人前来开启。']),
        ].join('\n'),
        4096,
      ),
    )
    .setFooter({ text: `世界事件 #${event.id}` })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}

export function buildWorldBossCard(
  event: WorldEvent,
  participants: readonly WorldEventParticipant[],
  economyCfg: EconomyConfig,
  extraLog?: string,
  rewards?: readonly BossRewardEntry[],
): BuiltButtonMessage {
  const ratio = event.currentHp / Math.max(1, event.maxHp);
  const topHitters = participants
    .slice(0, 8)
    .map((p, idx) => `**${idx + 1}.** <@${p.userId}> — **${p.damageOrReward}** 伤害（${p.hits}次）`);

  if (event.status === 'active') {
    const expUnix = Math.floor(event.expiresAt / 1000);
    const embed = new EmbedBuilder()
      .setColor(COLORS.ERROR)
      .setTitle(`👹 世界 Boss 来袭：${event.name}`)
      .setDescription(
        truncateText(
          [
            event.flavor,
            '',
            `❤️ 血量：**${event.currentHp} / ${event.maxHp}** \`${renderProgressBar(ratio, 14)}\``,
            `💰 讨伐奖池：${economyCfg.currencyEmoji} **${event.rewardPool}** ${economyCfg.currencyName}（尾刀 MVP 额外 **+${Math.floor(event.rewardPool * 0.25)}** ${economyCfg.currencyName}）`,
            `⏳ 逃跑倒计时：<t:${expUnix}:R>`,
            ...(extraLog ? ['', `⚡ ${extraLog}`] : []),
            ...(topHitters.length > 0 ? ['', '**讨伐伤害榜：**', ...topHitters] : []),
          ].join('\n'),
          4096,
        ),
      )
      .setFooter({
        text: `世界事件 #${event.id} · 宠物助战上限 +${PET_BOSS_BONUS_CAP} ｜ RPG 勇者增伤上限 +${RPG_BOSS_NORMAL_BONUS_CAP}/+${RPG_BOSS_HEAVY_BONUS_CAP}`,
      })
      .setTimestamp();

    return {
      embeds: [embed],
      components: [
        buttonRow(
          makeButton(`ev:boss:hit:${event.id}:normal`, '⚔️ 普通攻击 (12s)', ButtonStyle.Primary),
          makeButton(`ev:boss:hit:${event.id}:heavy`, '💥 蓄力重击 (25s)', ButtonStyle.Danger),
        ),
      ],
    };
  }

  if (event.status === 'completed') {
    const resolvedRewards =
      rewards && rewards.length > 0 ? rewards : parseBossRewardsJson(event.rewardsJson);
    const rewardLines =
      resolvedRewards.length > 0
        ? resolvedRewards
            .slice(0, 10)
            .map(
              (r) =>
                `• <@${r.userId}>（伤害 ${r.damage}）分得 **+${r.totalReward}** ${economyCfg.currencyName}${r.mvpBonus > 0 ? ` 👑 含尾刀+${r.mvpBonus}` : ''}${(r.dustAwarded ?? 0) > 0 ? ` ｜ ✨ 魔尘 +${r.dustAwarded}` : ''}`,
            )
        : topHitters;

    const embed = new EmbedBuilder()
      .setColor(COLORS.SUCCESS)
      .setTitle(`🏆 世界 Boss「${event.name}」已被全群讨伐！`)
      .setDescription(
        truncateText(
          [
            `💥 **尾刀绝杀英雄：<@${event.killerId}>**`,
            ...(extraLog ? [`⚡ ${extraLog}`] : []),
            `💰 奖池分配结果（总池 ${event.rewardPool} + 尾刀暴击 ${Math.floor(event.rewardPool * 0.25)} ${economyCfg.currencyName}）：`,
            '',
            ...rewardLines,
          ].join('\n'),
          4096,
        ),
      )
      .setFooter({ text: `世界事件 #${event.id} · 讨伐成功` })
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  const consolations = parseBossConsolationsJson(event.rewardsJson);
  const consolationLines =
    consolations.length > 0
      ? consolations
          .slice(0, 10)
          .map((c) => `• <@${c.userId}> 获得参与安慰奖 **+${c.amount}** ${economyCfg.currencyName}`)
      : topHitters;

  const embed = new EmbedBuilder()
    .setColor(COLORS.WARNING)
    .setTitle(`🏃 世界 Boss「${event.name}」趁乱逃跑了`)
    .setDescription(
      truncateText(
        [
          `时间耗尽，Boss 仍剩余 **${event.currentHp}/${event.maxHp}** HP。所有参与讨伐的勇士已获得参与安慰奖！`,
          ...(consolationLines.length > 0
            ? ['', consolations.length > 0 ? '**本次参与安慰奖：**' : '**本次输出榜：**', ...consolationLines]
            : []),
        ].join('\n'),
        4096,
      ),
    )
    .setFooter({ text: `世界事件 #${event.id}` })
    .setTimestamp();

  return { embeds: [embed], components: [] };
}
