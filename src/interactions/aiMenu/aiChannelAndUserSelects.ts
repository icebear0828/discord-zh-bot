import type {
  ChannelSelectMenuInteraction,
  UserSelectMenuInteraction,
} from 'discord.js';
import {
  AI_PEER_CHAT_MAX_BOT_IDS,
  resolveEffectivePeerChatConfig,
  sanitizeAiWebSearchConfig,
} from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { ADMIN_DENIED_FEEDBACK } from '../menuHelpers.js';
import { buildAiUserProfileModal } from './aiModals.js';

const PEER_BOT_SNOWFLAKE_RE = /^\d{15,22}$/;

export async function tryHandleAiMenuChannelSelect(
  interaction: ChannelSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  if (parts[1] !== 'chan') {
    return false;
  }
  const target = parts[2];
  if (
    target !== 'admin_ai_free' &&
    target !== 'admin_ai_allowed' &&
    target !== 'admin_ai_ignore' &&
    target !== 'admin_ai_selfie_auto' &&
    target !== 'admin_ai_peer_allowed' &&
    target !== 'admin_ai_peer_ignore' &&
    target !== 'admin_ai_search_allowed' &&
    target !== 'admin_ai_search_ignore'
  ) {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  const channelIds = [...new Set(interaction.values)].slice(0, 10);
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

  if (target === 'admin_ai_free') {
    ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, freeChatChannelIds: channelIds });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai' },
        {
          type: 'success',
          text:
            channelIds.length > 0
              ? `已更新免 @ 直聊频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空免 @ 直聊频道（恢复为仅 @Bot 或回复触发）。',
        },
      ),
    );
    return true;
  }

  if (target === 'admin_ai_allowed') {
    ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, allowedChannelIds: channelIds });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai' },
        {
          type: 'success',
          text:
            channelIds.length > 0
              ? `已更新 AI 白名单限定频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空 AI 频道白名单限制（全频道可用，除屏蔽频道）。',
        },
      ),
    );
    return true;
  }

  if (target === 'admin_ai_selfie_auto') {
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg.ai,
      selfie: { ...cfg.ai.selfie, autoChannelIds: channelIds },
    });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'selfie' },
        {
          type: 'success',
          text:
            channelIds.length > 0
              ? `已更新每轮自动跟图频道：${channelIds.map((id) => `<#${id}>`).join('、')}（频道内免拍照冷却，按剧情自动配图）`
              : '已清空每轮自动跟图频道（恢复为仅索要照片时出图）。',
        },
      ),
    );
    return true;
  }

  if (target === 'admin_ai_peer_allowed' || target === 'admin_ai_peer_ignore') {
    const envDefaults = ctx.peerChatEnvDefaults ?? ctx.services.peerChatCoordinator?.getEnvDefaults();
    const currentPeer = resolveEffectivePeerChatConfig(
      cfg.ai,
      envDefaults,
      interaction.client?.user?.id,
    );
    const isAllowed = target === 'admin_ai_peer_allowed';
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg.ai,
      peerChat: {
        ...currentPeer,
        ...(isAllowed ? { allowedChannelIds: channelIds } : { ignoredChannelIds: channelIds }),
        configured: true,
      },
    });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'peer' },
        {
          type: 'success',
          text: isAllowed
            ? channelIds.length > 0
              ? `已更新双 Bot 互聊独立白名单频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空双 Bot 互聊独立白名单频道（恢复跟随 AI 现有频道规则）。'
            : channelIds.length > 0
              ? `已更新双 Bot 互聊独立屏蔽频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空双 Bot 互聊独立屏蔽频道列表。',
        },
      ),
    );
    return true;
  }

  if (target === 'admin_ai_search_allowed' || target === 'admin_ai_search_ignore') {
    const currentSearch = sanitizeAiWebSearchConfig(cfg.ai.webSearch);
    const isAllowed = target === 'admin_ai_search_allowed';
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg.ai,
      webSearch: {
        ...currentSearch,
        ...(isAllowed ? { allowedChannelIds: channelIds } : { ignoredChannelIds: channelIds }),
      },
    });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'search' },
        {
          type: 'success',
          text: isAllowed
            ? channelIds.length > 0
              ? `已更新联网搜索白名单频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空联网搜索白名单频道（恢复跟随 AI 允许频道范围）。'
            : channelIds.length > 0
              ? `已更新联网搜索屏蔽频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
              : '已清空联网搜索屏蔽频道列表。',
        },
      ),
    );
    return true;
  }

  ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, ignoredChannelIds: channelIds });
  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'channels' },
      {
        type: 'success',
        text:
          channelIds.length > 0
            ? `已更新 AI 屏蔽频道：${channelIds.map((id) => `<#${id}>`).join('、')}`
            : '已清空 AI 屏蔽频道列表。',
      },
    ),
  );
  return true;
}

export async function tryHandleAiPeerUserSelect(
  interaction: UserSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  if (parts[1] !== 'user' || parts[2] !== 'admin_ai_peer_bots') {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const envDefaults = ctx.peerChatEnvDefaults ?? ctx.services.peerChatCoordinator?.getEnvDefaults();
  const selfBotId = interaction.client?.user?.id;
  const currentPeer = resolveEffectivePeerChatConfig(cfg.ai, envDefaults, selfBotId);
  const uniqueIds = [...new Set(interaction.values)];

  if (uniqueIds.length === 0) {
    ctx.repos.guildConfig.updateAi(guildId, {
      ...cfg.ai,
      peerChat: {
        ...currentPeer,
        peerBotIds: [],
        configured: true,
      },
    });
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'peer' },
        { type: 'success', text: '已清空信任同伴 Bot 白名单。' },
      ),
    );
    return true;
  }

  const validBotIds: string[] = [];
  let skippedSelf = false;
  let skippedNonBotCount = 0;
  let skippedInvalidCount = 0;

  for (const id of uniqueIds) {
    if (selfBotId && id === selfBotId) {
      skippedSelf = true;
      continue;
    }
    const pickedUser = interaction.users?.get?.(id);
    if (pickedUser?.bot !== true) {
      skippedNonBotCount += 1;
      continue;
    }
    if (!PEER_BOT_SNOWFLAKE_RE.test(id)) {
      skippedInvalidCount += 1;
      continue;
    }
    if (validBotIds.length < AI_PEER_CHAT_MAX_BOT_IDS) {
      validBotIds.push(id);
    }
  }

  const skippedNotes: string[] = [];
  if (skippedSelf) skippedNotes.push('已自动过滤本机器人自身');
  if (skippedNonBotCount > 0) skippedNotes.push(`已自动过滤 ${skippedNonBotCount} 个非 Bot 账号`);
  if (skippedInvalidCount > 0) skippedNotes.push(`已忽略 ${skippedInvalidCount} 个无效 ID`);

  if (validBotIds.length === 0) {
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'peer' },
        {
          type: 'error',
          text: `未能更新信任同伴白名单：${skippedNotes.join('，')}。请仅选择其他同伴 Bot 账号（如需清空请取消全选或点击「🧹 清空白名单」）。`,
        },
      ),
    );
    return true;
  }

  ctx.repos.guildConfig.updateAi(guildId, {
    ...cfg.ai,
    peerChat: {
      ...currentPeer,
      peerBotIds: validBotIds,
      configured: true,
    },
  });

  const noteSuffix = skippedNotes.length > 0 ? `（${skippedNotes.join('，')}）` : '';
  await interaction.update(
    buildMenuMessage(
      ctx,
      guildId,
      actor,
      { page: 'admin_ai', tab: 'peer' },
      {
        type: 'success',
        text: `已更新信任同伴白名单：${validBotIds.map((id) => `<@${id}>`).join('、')}${noteSuffix}。`,
      },
    ),
  );
  return true;
}

export async function tryHandleAiMenuUserSelect(
  interaction: UserSelectMenuInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
  targetId: string,
  targetIsBot: boolean,
): Promise<boolean> {
  if (parts[1] !== 'user' || parts[2] !== 'admin_ai_profile_pick') {
    return false;
  }

  if (!actor.isAdmin) {
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
    );
    return true;
  }

  if (targetIsBot) {
    await interaction.update(
      buildMenuMessage(
        ctx,
        guildId,
        actor,
        { page: 'admin_ai', tab: 'profiles', profilePage: 1 },
        { type: 'error', text: '只能为真实群友配置人物档案，不能选择机器人账号。' },
      ),
    );
    return true;
  }

  const targetUser = interaction.users.get(targetId) ?? interaction.users.first();
  const member = interaction.members?.get?.(targetId);
  const memberDisplayName =
    member && 'displayName' in member && typeof member.displayName === 'string'
      ? member.displayName
      : undefined;
  const fallbackName =
    memberDisplayName?.trim() || targetUser?.displayName?.trim() || targetUser?.username || '群友';
  const existing = ctx.services.ai.listUserProfiles(guildId).find((p) => p.userId === targetId);

  await interaction.showModal(buildAiUserProfileModal(targetId, fallbackName, existing));
  return true;
}
