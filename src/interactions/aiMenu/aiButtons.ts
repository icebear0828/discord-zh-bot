import type { ButtonInteraction } from 'discord.js';
import {
  cycleImageModelOverride,
  DEFAULT_AI_CONFIG,
  DEFAULT_AI_PEER_CHAT_CONFIG,
  DEFAULT_AI_SELFIE_CONFIG,
  DEFAULT_AI_WEB_SEARCH_CONFIG,
  DEFAULT_CUSTOM_OC_CONFIG,
  formatAiArmorModeShortLabel,
  formatImageModelShortLabel,
  IMAGE_MODEL_V45_FULL,
  resolveEffectivePeerChatConfig,
  sanitizeAiWebSearchConfig,
} from '../../config/defaults.js';
import type { AppContext } from '../../core/context.js';
import { listOcOutfits } from '../../services/ai/selfie/selfieOutfitsAndOotd.js';
import { cloneDefaultAiRegexRules } from '../../services/aiRegex.js';
import { buildMenuMessage } from '../../ui/menuBuilder.js';
import type { MenuActor } from '../../ui/menuShared.js';
import { ADMIN_DENIED_FEEDBACK } from '../menuHelpers.js';
import { tryHandleAiPacksButton } from './aiPacksMenuActions.js';
import { tryHandleAiPluginButton } from './aiPluginMenuActions.js';
import {
  buildAiParamsModal,
  buildAiPeerParamsModal,
  buildAiPersonaModal,
  buildAiPricingModal,
  buildAiRegexAddModal,
  buildAiSelfieAppearanceModal,
  buildAiSelfieCostumeModal,
} from './aiModals.js';

export async function tryHandleAiMenuButton(
  interaction: ButtonInteraction,
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  parts: readonly string[],
): Promise<boolean> {
  const section = parts[1];

  if (section === 'nav' && parts[2] === 'admin_ai') {
    if (!actor.isAdmin) {
      await interaction.update(
        buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
      );
      return true;
    }
    const tabRaw = parts[3];
    const tab:
      | 'basic'
      | 'channels'
      | 'regex'
      | 'usage'
      | 'profiles'
      | 'selfie'
      | 'plugins'
      | 'peer'
      | 'search'
      | 'packs' =
      tabRaw === 'channels'
        ? 'channels'
        : tabRaw === 'regex'
          ? 'regex'
          : tabRaw === 'usage'
            ? 'usage'
            : tabRaw === 'profiles'
              ? 'profiles'
              : tabRaw === 'selfie'
                ? 'selfie'
                : tabRaw === 'plugins'
                  ? 'plugins'
                  : tabRaw === 'peer'
                    ? 'peer'
                    : tabRaw === 'search'
                      ? 'search'
                      : tabRaw === 'packs'
                        ? 'packs'
                        : 'basic';
    const parsedPage = parts[4] ? Number.parseInt(parts[4], 10) : 1;
    const safePage = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    await interaction.update(
      buildMenuMessage(ctx, guildId, actor, {
        page: 'admin_ai',
        tab,
        regexPage: tab === 'regex' ? safePage : 1,
        profilePage: tab === 'profiles' ? safePage : 1,
      }),
    );
    return true;
  }

  if (
    section === 'modal' &&
    (parts[2] === 'admin_ai_persona' ||
      parts[2] === 'admin_ai_params' ||
      parts[2] === 'admin_ai_regex_add' ||
      parts[2] === 'admin_ai_pricing' ||
      parts[2] === 'admin_ai_selfie_appearance' ||
      parts[2] === 'admin_ai_selfie_costume' ||
      parts[2] === 'admin_ai_peer_params')
  ) {
    if (!actor.isAdmin) {
      await interaction.update(
        buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
      );
      return true;
    }
    const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
    if (parts[2] === 'admin_ai_persona') {
      const resolved = ctx.services.ai.resolveEffectiveBinding(guildId);
      await interaction.showModal(
        buildAiPersonaModal({
          ...cfg.ai,
          personaName: resolved.card.personaName,
          identityPrompt: resolved.card.identityPrompt,
          soulPrompt: resolved.card.soulPrompt,
          worldbook: resolved.card.worldbook,
        }),
      );
    } else if (parts[2] === 'admin_ai_params') {
      await interaction.showModal(
        buildAiParamsModal(
          cfg.ai,
          ctx.services.ai.getDefaultModel(),
          ctx.services.ai.getFallbackModel(),
        ),
      );
    } else if (parts[2] === 'admin_ai_pricing') {
      await interaction.showModal(buildAiPricingModal(cfg.ai));
    } else if (parts[2] === 'admin_ai_selfie_appearance') {
      await interaction.showModal(buildAiSelfieAppearanceModal(cfg.ai.selfie));
    } else if (parts[2] === 'admin_ai_selfie_costume') {
      await interaction.showModal(buildAiSelfieCostumeModal(cfg.ai.selfie));
    } else if (parts[2] === 'admin_ai_peer_params') {
      const envDefaults =
        ctx.peerChatEnvDefaults ?? ctx.services.peerChatCoordinator?.getEnvDefaults();
      const effectivePeer = resolveEffectivePeerChatConfig(
        cfg.ai,
        envDefaults,
        interaction.client?.user?.id,
      );
      await interaction.showModal(buildAiPeerParamsModal(effectivePeer));
    } else {
      await interaction.showModal(buildAiRegexAddModal());
    }
    return true;
  }

  if (section === 'admin') {
    const action = parts[2];
    if (action && (await tryHandleAiPluginButton(interaction, ctx, guildId, actor, action))) {
      return true;
    }
    if (await tryHandleAiPacksButton(interaction, ctx, guildId, actor, parts)) {
      return true;
    }
    const handled = new Set([
      'ai_toggle_memory',
      'ai_toggle_vision',
      'ai_toggle_selfie',
      'ai_toggle_selfie_nsfw',
      'ai_cycle_selfie_model',
      'ai_reroll_selfie_ootd',
      'ai_toggle_allowed_here',
      'ai_clear_allowed',
      'ai_reset_config',
      'ai_toggle_cliche_prompt',
      'ai_toggle_input_sanitizer',
      'ai_cycle_armor_mode',
      'ai_regex_reset',
      'ai_clear_usage',
      'ai_peer_toggle',
      'ai_peer_toggle_selfie',
      'ai_peer_clear_bots',
      'ai_search_toggle',
      'ai_search_toggle_sources',
      'ai_search_clear_channels',
    ]);
    if (!action || !handled.has(action)) {
      return false;
    }

    if (!actor.isAdmin) {
      await interaction.update(
        buildMenuMessage(ctx, guildId, actor, { page: 'home' }, ADMIN_DENIED_FEEDBACK),
      );
      return true;
    }

    const cfg = ctx.repos.guildConfig.getOrCreate(guildId);

    if (action === 'ai_toggle_memory') {
      const next = !cfg.ai.memoryEnabled;
      ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, memoryEnabled: next });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai' },
          { type: 'success', text: `AI 自动长期记忆提取已切换为：**${next ? '开启' : '关闭'}**。` },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_vision') {
      const next = !cfg.ai.visionEnabled;
      ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, visionEnabled: next });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai' },
          { type: 'success', text: `AI 图片识图能力已切换为：**${next ? '开启' : '关闭'}**。` },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_selfie') {
      const next = !cfg.ai.selfie.enabled;
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: { ...cfg.ai.selfie, enabled: next },
      });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'selfie' },
          {
            type: 'success',
            text: `AI 聊天自设生图已切换为：**${next ? '开启' : '关闭'}**。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_selfie_nsfw') {
      const next = !cfg.ai.selfie.allowNsfw;
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: { ...cfg.ai.selfie, allowNsfw: next },
      });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'selfie' },
          {
            type: 'success',
            text: next
              ? '已开启 **🔞 R18 遮罩模式**：日常默认 SFW，群友明确索要 R18 时启用无码词并自动打模糊遮罩。'
              : '已切换为 **🔒 严格 SFW 模式**：聊天自设生图一律禁止裸露色情标签。',
          },
        ),
      );
      return true;
    }

    if (action === 'ai_cycle_selfie_model') {
      const serverImgDefault =
        cfg.imageGen.modelOverride?.trim() || ctx.services.image?.getDefaultModel() || '';
      const nextOverride = cycleImageModelOverride(
        cfg.ai.selfie.modelOverride,
        serverImgDefault,
      );
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: {
          ...cfg.ai.selfie,
          modelOverride: nextOverride,
        },
      });
      const text =
        nextOverride === null
          ? `已将聊天自拍模型恢复为 **跟随生图后台默认**（当前：\`${serverImgDefault || '未配置'}\`）。`
          : nextOverride === IMAGE_MODEL_V45_FULL
            ? `已将聊天自拍生图模型独立锁定为 **♾️ NAI V4.5 Full**（\`${nextOverride}\` · Opus 真无限不扣点数/不耗体力池）。`
            : `已将聊天自拍生图模型独立锁定为 **🚀 ${formatImageModelShortLabel(nextOverride)}**（\`${nextOverride}\`）。`;
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'selfie' },
          { type: 'success', text },
        ),
      );
      return true;
    }

    if (action === 'ai_reroll_selfie_ootd') {
      const currentMode = cfg.ai.selfie.outfitMode?.trim() || 'ootd';
      let nextMode: 'ootd' | 'ootd_nsfw' | 'ootd_all';
      if (currentMode === 'ootd_nsfw' || currentMode === 'ootd_all' || currentMode === 'ootd') {
        nextMode = currentMode;
      } else {
        const activeOc = ctx.services.ai.resolveActiveOcProfile(cfg.ai.selfie, guildId);
        const lockedOutfit = listOcOutfits(activeOc).find((o) => o.id === currentMode);
        const lockedPool = lockedOutfit
          ? ((lockedOutfit as { ootdPool?: 'sfw' | 'nsfw'; ootdEligible: boolean }).ootdPool ??
            (lockedOutfit.ootdEligible === false ? 'nsfw' : 'sfw'))
          : 'sfw';
        nextMode = lockedPool === 'nsfw' ? 'ootd_nsfw' : 'ootd';
      }
      const nextOffset = ((cfg.ai.selfie.ootdOffset ?? 0) + 1) % 10_000;
      const nextSelfie = {
        ...cfg.ai.selfie,
        outfitMode: nextMode,
        ootdOffset: nextOffset,
      };
      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        selfie: nextSelfie,
      });
      const nextOutfit = ctx.services.ai.resolveActiveOcOutfit(nextSelfie, Date.now(), guildId);
      const modeLabel =
        nextMode === 'ootd_nsfw'
          ? '🔞 NSFW 专场每日轮换'
          : nextMode === 'ootd_all'
            ? '🎲 全衣柜混排轮换'
            : '📅 日常清纯每日轮换';
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'selfie' },
          {
            type: 'success',
            text: `已换上新的今日穿搭（${modeLabel}）：**${nextOutfit.name}**（明天将继续自动按日轮换）。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_allowed_here') {
      const channelId = interaction.channelId;
      if (!channelId) {
        await interaction.update(
          buildMenuMessage(
            ctx,
            guildId,
            actor,
            { page: 'admin_ai' },
            { type: 'error', text: '无法识别当前频道 ID。' },
          ),
        );
        return true;
      }
      const set = new Set(cfg.ai.allowedChannelIds);
      const added = !set.has(channelId);
      if (added) {
        set.add(channelId);
      } else {
        set.delete(channelId);
      }
      ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, allowedChannelIds: [...set] });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai' },
          {
            type: 'success',
            text: added
              ? `已将 <#${channelId}> 加入 AI 白名单频道。`
              : `已将 <#${channelId}> 移出 AI 白名单频道。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_clear_allowed') {
      ctx.repos.guildConfig.updateAi(guildId, { ...cfg.ai, allowedChannelIds: [] });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai' },
          { type: 'success', text: '已清空 AI 频道白名单限制，现在全服频道均可触发（除屏蔽频道）。' },
        ),
      );
      return true;
    }

    if (action === 'ai_reset_config') {
      const defaultDiskCard = ctx.services.ai.getPackStore()?.getCard('community') ?? null;
      ctx.repos.guildConfig.updateAi(guildId, {
        ...DEFAULT_AI_CONFIG,
        ...(defaultDiskCard
          ? {
              preset: 'community',
              activePresetId: 'default-chat',
              activeCardId: defaultDiskCard.id,
              personaName: defaultDiskCard.personaName,
              identityPrompt: defaultDiskCard.identityPrompt,
              soulPrompt: defaultDiskCard.soulPrompt,
              worldbook: defaultDiskCard.worldbook || DEFAULT_AI_CONFIG.worldbook,
            }
          : {}),
        antiClichePromptEnabled: true,
        inputSanitizerEnabled: true,
        regexRules: cloneDefaultAiRegexRules(),
        userProfiles: cfg.ai.userProfiles,
        selfie: {
          ...DEFAULT_AI_SELFIE_CONFIG,
          autoChannelIds: [],
          customOc: { ...DEFAULT_CUSTOM_OC_CONFIG },
        },
        peerChat: {
          ...DEFAULT_AI_PEER_CHAT_CONFIG,
          peerBotIds: [],
          allowedChannelIds: [],
          ignoredChannelIds: [],
        },
        webSearch: {
          ...DEFAULT_AI_WEB_SEARCH_CONFIG,
          allowedChannelIds: [],
          ignoredChannelIds: [],
        },
        freeChatChannelIds: [],
        allowedChannelIds: [],
        ignoredChannelIds: [],
      });
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai' },
          {
            type: 'success',
            text: '已将 AI 人设、正则与频道配置恢复为默认设置（人物档案与历史记忆库已保留）。',
          },
        ),
      );
      return true;
    }

    if (action === 'ai_cycle_armor_mode') {
      const next = ctx.services.ai.cycleArmorMode(guildId);
      const desc =
        next === 'always'
          ? '全频道首轮直接启用 M2 无损双工具搬运与原生 CoT 推演变轨（保留 Tier 1 低龄词底线保护）'
          : next === 'off'
            ? '已停用 M2 破甲，仅使用输入敏感词软化与 @D0 感官留白重试'
            : '普通频道保持 10s 极速直连，遇安全拒答自动升级 M2 无损破甲；`#文爱` 自动跟图频道首轮直开 M2';
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'regex', regexPage: 1 },
          {
            type: 'success',
            text: `⚡ **M2 无损破甲模式**已切换为：**${formatAiArmorModeShortLabel(next)}**（${desc}）。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_input_sanitizer') {
      const next = ctx.services.ai.toggleInputSanitizer(guildId);
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'regex', regexPage: 1 },
          {
            type: 'success',
            text: `AI 输入敏感词软化已切换为：**${next ? '开启' : '关闭'}**（仅作用于喂给聊天模型的输入，不影响 AI 输出与生图原词）。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_toggle_cliche_prompt') {
      const next = ctx.services.ai.toggleAntiClichePrompt(guildId);
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'regex', regexPage: 1 },
          {
            type: 'success',
            text: `AI 全局反八股系统提示词已切换为：**${next ? '开启' : '关闭'}**。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_regex_reset') {
      const rules = ctx.services.ai.resetRegexRules(guildId);
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'regex', regexPage: 1 },
          {
            type: 'success',
            text: `已恢复默认的 **${rules.length}** 条代称与反八股正则规则，并开启反八股提示词。`,
          },
        ),
      );
      return true;
    }

    if (action === 'ai_clear_usage') {
      const deleted = ctx.services.ai.clearUsageLogs(guildId);
      await interaction.update(
        buildMenuMessage(
          ctx,
          guildId,
          actor,
          { page: 'admin_ai', tab: 'usage' },
          {
            type: 'success',
            text: `已清空本服 AI 用量日志，共移除 **${deleted}** 条记录。`,
          },
        ),
      );
      return true;
    }

    if (
      action === 'ai_peer_toggle' ||
      action === 'ai_peer_toggle_selfie' ||
      action === 'ai_peer_clear_bots'
    ) {
      const envDefaults =
        ctx.peerChatEnvDefaults ?? ctx.services.peerChatCoordinator?.getEnvDefaults();
      const currentPeer = resolveEffectivePeerChatConfig(
        cfg.ai,
        envDefaults,
        interaction.client?.user?.id,
      );

      if (action === 'ai_peer_toggle') {
        const nextEnabled = !currentPeer.enabled;
        ctx.repos.guildConfig.updateAi(guildId, {
          ...cfg.ai,
          peerChat: {
            ...currentPeer,
            enabled: nextEnabled,
            configured: true,
          },
        });
        const peerHint =
          nextEnabled && currentPeer.peerBotIds.length === 0
            ? '（提示：请在上方下拉框选择至少 1 个信任同伴 Bot 后生效）'
            : '';
        await interaction.update(
          buildMenuMessage(
            ctx,
            guildId,
            actor,
            { page: 'admin_ai', tab: 'peer' },
            {
              type: 'success',
              text: `双 Bot 同伴互聊已切换为：**${nextEnabled ? '开启' : '关闭'}**${peerHint}。`,
            },
          ),
        );
        return true;
      }

      if (action === 'ai_peer_toggle_selfie') {
        const nextSelfie = !currentPeer.allowPeerSelfie;
        ctx.repos.guildConfig.updateAi(guildId, {
          ...cfg.ai,
          peerChat: {
            ...currentPeer,
            allowPeerSelfie: nextSelfie,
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
              text: `互聊显式索图 SFW 自拍已切换为：**${nextSelfie ? '允许' : '关闭'}**（互聊期间始终禁止 #wa 自动跟图与 R18）。`,
            },
          ),
        );
        return true;
      }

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
          {
            type: 'success',
            text: '已清空信任同伴 Bot 白名单。',
          },
        ),
      );
      return true;
    }

    if (
      action === 'ai_search_toggle' ||
      action === 'ai_search_toggle_sources' ||
      action === 'ai_search_clear_channels'
    ) {
      const currentSearch = sanitizeAiWebSearchConfig(cfg.ai.webSearch);

      if (action === 'ai_search_toggle') {
        const nextEnabled = !currentSearch.enabled;
        ctx.repos.guildConfig.updateAi(guildId, {
          ...cfg.ai,
          webSearch: {
            ...currentSearch,
            enabled: nextEnabled,
          },
        });
        const sidecarReady = Boolean(ctx.searchEnv?.enabled && ctx.searchEnv.baseUrl);
        const sidecarHint =
          nextEnabled && !sidecarReady
            ? '（提示：当前 `.env` 侧车未启用或未配置 `SEARCH_BASE_URL`，需配置并启动侧车后生效）'
            : '';
        await interaction.update(
          buildMenuMessage(
            ctx,
            guildId,
            actor,
            { page: 'admin_ai', tab: 'search' },
            {
              type: 'success',
              text: `本服 AI 联网搜索已切换为：**${nextEnabled ? '开启' : '关闭'}**${sidecarHint}。`,
            },
          ),
        );
        return true;
      }

      if (action === 'ai_search_toggle_sources') {
        const nextShowSources = !currentSearch.showSources;
        ctx.repos.guildConfig.updateAi(guildId, {
          ...cfg.ai,
          webSearch: {
            ...currentSearch,
            showSources: nextShowSources,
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
              text: `联网搜索回复末尾参考来源小字已切换为：**${nextShowSources ? '显示' : '隐藏'}**。`,
            },
          ),
        );
        return true;
      }

      ctx.repos.guildConfig.updateAi(guildId, {
        ...cfg.ai,
        webSearch: {
          ...currentSearch,
          allowedChannelIds: [],
          ignoredChannelIds: [],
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
            text: '已清空联网搜索的白名单与屏蔽频道限制（恢复跟随 AI 频道范围，自动跟图频道仍默认关闭）。',
          },
        ),
      );
      return true;
    }
  }

  return false;
}
