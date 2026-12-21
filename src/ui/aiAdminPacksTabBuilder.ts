import {
  ActionRowBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { getBuildInfo } from '../config/buildInfo.js';
import type { AppContext } from '../core/context.js';
import {
  computeCardStats,
  computePackContentHash,
  computePresetStats,
} from '../services/ai/packs/packTypesAndBuiltins.js';
import { COLORS } from './embeds.js';
import {
  buttonRow,
  makeButton,
  resolveColor,
  truncateText,
  withFeedback,
  type BuiltMenuMessage,
  type MenuActor,
  type MenuComponentRow,
  type MenuFeedback,
} from './menuShared.js';

export function buildAdminAiPacksTab(
  ctx: AppContext,
  guildId: string,
  actor: MenuActor,
  feedback?: MenuFeedback,
  packTargetSnapshot?: string,
): BuiltMenuMessage {
  const presets = ctx.services.ai.listPresets();
  const cards = ctx.services.ai.listCards();
  const binding = ctx.services.ai.resolveEffectiveBinding(guildId);
  const activePreset = binding.preset;
  const activeCard = binding.card;
  const presetHash = computePackContentHash(activePreset);
  const cardHash = computePackContentHash(activeCard);
  const presetStats = computePresetStats(activePreset);
  const cardStats = computeCardStats(activeCard);
  const presetHistory = ctx.services.ai.listPackHistory('preset', activePreset.id);
  const cardHistoryCount = ctx.services.ai.listPackHistory('card', activeCard.id).length;
  const buildInfo = getBuildInfo();

  const metaParts: string[] = [];
  if (activePreset.parentId) metaParts.push(`血缘 \`${activePreset.parentId}\``);
  if (activePreset.targetModels && activePreset.targetModels.length > 0) {
    metaParts.push(`适配 ${activePreset.targetModels.slice(0, 3).map((m) => `\`${m}\``).join(' / ')}`);
  }
  if (activePreset.tags && activePreset.tags.length > 0) {
    metaParts.push(`标签 ${activePreset.tags.slice(0, 4).map((t) => `\`${t}\``).join(' ')}`);
  }
  if (activePreset.updatedAt) metaParts.push(`更新 \`${activePreset.updatedAt}\``);

  const historyLines =
    presetHistory.length > 0
      ? presetHistory.slice(0, 6).map((h, idx) => {
          const ts = h.savedAt > 0 ? `<t:${Math.floor(h.savedAt / 1000)}:R>` : '未知';
          const note = h.changelog ? ` · ${truncateText(h.changelog, 36)}` : '';
          return `• **#${idx + 1}** \`v${h.version}\` \`#${h.contentHash}\`（${h.blockCount}块/${h.totalChars}字 · ${ts}${note}）`;
        })
      : ['• 暂无历史快照（覆盖保存、导入或 `ship` 更新预设时会自动归档）'];

  let armedEntry: (typeof presetHistory)[number] | null = null;
  let armedRank: number | null = null;
  let diffPreviewLines: string[] = [];
  if (packTargetSnapshot) {
    const trimmedTarget = packTargetSnapshot.trim();
    const byHashIdx = presetHistory.findIndex((h) => h.contentHash === trimmedTarget);
    if (byHashIdx >= 0) {
      armedEntry = presetHistory[byHashIdx]!;
      armedRank = byHashIdx + 1;
    } else {
      const parsed = Number.parseInt(trimmedTarget.replace(/^#/, ''), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= presetHistory.length) {
        armedEntry = presetHistory[parsed - 1]!;
        armedRank = parsed;
      }
    }
    if (armedEntry && armedRank !== null) {
      const diffRes = ctx.services.ai.diffPresets(activePreset.id, armedEntry.contentHash);
      if (diffRes.ok) {
        diffPreviewLines = [
          '',
          `**🔍 预演对比（回滚目标 #${armedRank} \`v${armedEntry.version}\` \`#${armedEntry.contentHash}\` → 当前生效）**`,
          truncateText(diffRes.markdown, 900),
        ];
      }
    }
  }

  const description = [
    `📦 **磁盘仓库**：预设 **${presets.length}** 套 ｜ 角色卡 **${cards.length}** 张${buildInfo.presetsHash ? ` ｜ 预设指纹 \`#${buildInfo.presetsHash}\`` : ''}`,
    `🔓 **当前全服预设**：**${activePreset.name}**（\`${activePreset.id}@v${activePreset.version}\` \`#${presetHash}\`）`,
    `• 正文 **${presetStats.totalChars}** 字 ｜ Prompt 块 **${presetStats.enabledBlockCount}/${presetStats.blockCount}** ｜ 正则 **${presetStats.regexCount}** 条`,
    ...(metaParts.length > 0 ? [`• ${metaParts.join(' ｜ ')}`] : []),
    ...(activePreset.changelog ? [`• **变更说明**：${truncateText(activePreset.changelog, 160)}`] : []),
    `🎭 **当前全服角色卡**：**${activeCard.personaName}**（\`${activeCard.id}@v${activeCard.version}\` \`#${cardHash}\` · ${cardStats.totalChars}字 · 历史 ${cardHistoryCount} 条）`,
    '',
    `**📜 当前预设历史快照（共 ${presetHistory.length} 条）**`,
    ...historyLines,
    ...diffPreviewLines,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(resolveColor(COLORS.PRIMARY, feedback))
    .setAuthor({ name: `${actor.displayName} · AI 预设与版本管理`, iconURL: actor.avatarUrl })
    .setTitle('📦 AI 预设切换 · 历史快照 · 对比与回滚')
    .setDescription(withFeedback(truncateText(description, 4000), feedback))
    .setFooter({
      text: '🔒 频道级 A/B 测试与跨预设对比请用 /ai 预设 对比 或 /ai 调试 频道挂载',
    })
    .setTimestamp();

  const presetOptions = presets.slice(0, 25).map((p) => {
    const pHash = computePackContentHash(p);
    const stats = computePresetStats(p);
    const modelHint =
      p.targetModels && p.targetModels.length > 0 ? ` · ${p.targetModels[0]}` : '';
    return new StringSelectMenuOptionBuilder()
      .setLabel(truncateText(`🔓 ${p.name} (v${p.version} #${pHash})`, 100))
      .setValue(p.id)
      .setDescription(
        truncateText(
          `${p.id} · ${stats.enabledBlockCount}/${stats.blockCount}块 · ${stats.totalChars}字${modelHint}`,
          100,
        ),
      )
      .setDefault(activePreset.id === p.id);
  });

  const components: MenuComponentRow[] = [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('menu:admin_ai_packs_preset')
        .setPlaceholder('🔓 一键切换全服默认破限预设...')
        .addOptions(presetOptions),
    ),
  ];

  if (presetHistory.length > 0) {
    const seenHashes = new Set<string>();
    const snapOptions: StringSelectMenuOptionBuilder[] = [];
    for (let idx = 0; idx < presetHistory.length && snapOptions.length < 25; idx++) {
      const h = presetHistory[idx]!;
      if (seenHashes.has(h.contentHash)) continue;
      seenHashes.add(h.contentHash);
      const rank = idx + 1;
      const note = h.changelog ? ` · ${h.changelog}` : '';
      snapOptions.push(
        new StringSelectMenuOptionBuilder()
          .setLabel(truncateText(`#${rank} v${h.version} (#${h.contentHash}) · ${h.totalChars}字`, 100))
          .setValue(`snap:${h.contentHash}`)
          .setDescription(truncateText(`${h.blockCount} 块${note || ' · 点击预览差异并准备回滚'}`, 100))
          .setDefault(armedEntry?.contentHash === h.contentHash),
      );
    }
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('menu:admin_ai_packs_snapshot')
          .setPlaceholder('📜 选择历史快照预览差异或回滚...')
          .addOptions(snapOptions),
      ),
    );
  }

  if (armedEntry && armedRank !== null) {
    components.push(
      buttonRow(
        makeButton(
          `menu:admin:ai_packs_rollback_confirm:${armedEntry.contentHash}`,
          `✅ 确认回滚 #${armedRank} (#${armedEntry.contentHash})`,
          ButtonStyle.Danger,
        ),
        makeButton('menu:nav:admin_ai:packs', '❌ 取消回滚', ButtonStyle.Secondary),
        makeButton('menu:admin:ai_packs_reload', '🔄 重载磁盘库', ButtonStyle.Secondary),
      ),
    );
  } else {
    const latestHash = presetHistory[0]?.contentHash ?? '1';
    components.push(
      buttonRow(
        makeButton('menu:admin:ai_packs_reload', '🔄 重载磁盘库', ButtonStyle.Primary),
        makeButton(
          `menu:admin:ai_packs_preview:${latestHash}`,
          '🔍 预览/回滚上一版',
          ButtonStyle.Danger,
          presetHistory.length === 0,
        ),
      ),
    );
  }

  components.push(
    buttonRow(
      makeButton('menu:nav:admin_ai:basic', '🎭 人设与参数', ButtonStyle.Primary),
      makeButton('menu:nav:admin_ai:plugins', '🧩 传输插件', ButtonStyle.Secondary),
      makeButton('menu:nav:admin', '⬅️ 管理后台', ButtonStyle.Secondary),
      makeButton('menu:nav:home', '🏠 主菜单', ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components };
}
