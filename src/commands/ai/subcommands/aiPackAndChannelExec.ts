import {
  AttachmentBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { GuildConfig } from '../../../config/defaults.js';
import type { AppContext } from '../../../core/context.js';
import {
  computeCardStats,
  computePackContentHash,
  computePresetStats,
  slugifyPackId,
  type PackVersionMeta,
} from '../../../services/ai/packs/packTypesAndBuiltins.js';
import { exportPresetToSillyTavernJson } from '../../../services/stPresetConverter.js';
import {
  createErrorEmbed,
  createInfoEmbed,
  createSuccessEmbed,
} from '../../../ui/embeds.js';
import { truncateText } from '../../../ui/menuShared.js';

type AiPackKind = 'preset' | 'card';

interface PackKindCopy {
  shortName: string;
  fullName: string;
  listTitlePrefix: string;
  unit: string;
  fileExt: string;
  stLabel: string;
  nativeLabel: string;
}

const PACK_KIND_COPY: Readonly<Record<AiPackKind, PackKindCopy>> = {
  preset: {
    shortName: '预设',
    fullName: '破限预设',
    listTitlePrefix: '🔓 AI 破限预设库',
    unit: '套',
    fileExt: 'preset.json',
    stLabel: '酒馆 SillyTavern 预设（自动转换）',
    nativeLabel: '自研标准 Preset JSON',
  },
  card: {
    shortName: '角色卡',
    fullName: '角色人设卡',
    listTitlePrefix: '🎭 AI 角色人设卡库',
    unit: '张',
    fileExt: 'card.json',
    stLabel: '酒馆 SillyTavern 角色卡（自动转换）',
    nativeLabel: '自研标准 Card JSON',
  },
};

function formatBindingTags(isGuild: boolean, isChan: boolean): string {
  const tags = [isGuild ? '🌐全服默认' : '', isChan ? '🧪本频道覆盖' : '']
    .filter(Boolean)
    .join(' ');
  return tags ? ` — **${tags}**` : '';
}

function formatVersionMetaLines(meta: PackVersionMeta): string[] {
  const out: string[] = [];
  if (meta.parentId) out.push(`• **血缘基线 (parentId)**：\`${meta.parentId}\``);
  if (meta.targetModels && meta.targetModels.length > 0) {
    out.push(`• **适配模型**：${meta.targetModels.map((m) => `\`${m}\``).join('、')}`);
  }
  if (meta.tags && meta.tags.length > 0) {
    out.push(`• **标签**：${meta.tags.map((t) => `\`${t}\``).join(' ')}`);
  }
  if (meta.updatedAt) out.push(`• **更新时间**：\`${meta.updatedAt}\``);
  if (meta.changelog) out.push(`• **变更说明**：${meta.changelog}`);
  return out;
}

async function executeAiPackGroup(
  kind: AiPackKind,
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  cfg: GuildConfig,
  sub: string,
): Promise<void> {
  const copy = PACK_KIND_COPY[kind];
  const binding = ctx.services.ai.resolveEffectiveBinding(guildId, interaction.channelId);

  if (sub === 'list') {
    if (kind === 'preset') {
      const presets = ctx.services.ai.listPresets();
      const activeHash = computePackContentHash(binding.preset);
      const lines = presets.map((p) => {
        const isGuild = (cfg.ai.activePresetId || 'default-chat') === p.id;
        const isChan = binding.channelOverride?.presetId === p.id;
        const histCount = ctx.services.ai.listPackHistory('preset', p.id).length;
        const hash8 = computePackContentHash(p);
        const stats = computePresetStats(p);
        const extras: string[] = [];
        if (p.parentId) extras.push(`←${p.parentId}`);
        if (p.targetModels && p.targetModels.length > 0) {
          extras.push(p.targetModels.slice(0, 2).join('/'));
        }
        const extraStr = extras.length > 0 ? ` · ${extras.join(' · ')}` : '';
        return `• \`${p.id}\` **${p.name}** \`v${p.version}\` \`#${hash8}\`（${stats.enabledBlockCount}/${stats.blockCount}块 · ${stats.totalChars}字 · 快照 ${histCount}${extraStr}）${formatBindingTags(isGuild, isChan)}`;
      });
      await interaction.reply({
        embeds: [
          createInfoEmbed(
            `${copy.listTitlePrefix}（共 ${presets.length} ${copy.unit}）`,
            truncateText(
              [
                `当前频道生效预设：\`${binding.preset.id}\`（**${binding.preset.name}** \`v${binding.preset.version}\` \`#${activeHash}\`）`,
                '',
                ...lines,
              ].join('\n'),
              4096,
            ),
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cards = ctx.services.ai.listCards();
    const activeHash = computePackContentHash(binding.card);
    const lines = cards.map((c) => {
      const isGuild = cfg.ai.activeCardId === c.id;
      const isChan = binding.channelOverride?.cardId === c.id;
      const histCount = ctx.services.ai.listPackHistory('card', c.id).length;
      const hash8 = computePackContentHash(c);
      const stats = computeCardStats(c);
      return `• \`${c.id}\` **${c.personaName}**（${c.name} \`v${c.version}\` \`#${hash8}\` · ${stats.totalChars}字 · 词条 ${stats.loreCount} · 快照 ${histCount}）${formatBindingTags(isGuild, isChan)}`;
    });
    await interaction.reply({
      embeds: [
        createInfoEmbed(
          `${copy.listTitlePrefix}（共 ${cards.length} ${copy.unit}）`,
          truncateText(
            [
              `当前频道生效角色：**${binding.card.personaName}**（卡 \`${binding.card.id}\` \`v${binding.card.version}\` \`#${activeHash}\`）`,
              '',
              ...lines,
            ].join('\n'),
            4096,
          ),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'history') {
    const requestedId = interaction.options.getString('id')?.trim();
    const pack =
      kind === 'preset'
        ? ctx.services.ai.exportPreset(guildId, requestedId, interaction.channelId)
        : ctx.services.ai.exportCard(guildId, requestedId, interaction.channelId);
    if (!pack) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            `❓ 未找到${copy.shortName}`,
            `找不到编号为 \`${requestedId}\` 的${kind === 'preset' ? copy.fullName : copy.shortName}。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const history = ctx.services.ai.listPackHistory(kind, pack.id);
    const curHash = computePackContentHash(pack);
    const isCard = 'personaName' in pack;
    const statsLine = isCard
      ? (() => {
          const s = computeCardStats(pack);
          return `• **体量统计**：正文 **${s.totalChars}** 字 ｜ 世界书 **${s.enabledLoreCount}/${s.loreCount}** 条 ｜ 正则 **${s.regexCount}** 条`;
        })()
      : (() => {
          const s = computePresetStats(pack);
          return `• **体量统计**：正文 **${s.totalChars}** 字 ｜ Prompt 块 **${s.enabledBlockCount}/${s.blockCount}** 块 ｜ 正则 **${s.regexCount}** 条`;
        })();

    const snapLines =
      history.length > 0
        ? history.slice(0, 12).map((h, idx) => {
            const ts = h.savedAt > 0 ? `<t:${Math.floor(h.savedAt / 1000)}:R>` : '未知时间';
            const unitLabel = kind === 'preset' ? `${h.blockCount}块` : `${h.blockCount}词条`;
            const note = h.changelog ? ` — ${truncateText(h.changelog, 48)}` : '';
            return `• **#${idx + 1}** \`v${h.version}\` \`#${h.contentHash}\` · ${unitLabel}/${h.totalChars}字 · ${ts}${note}`;
          })
        : ['• 暂无历史快照（首次覆盖保存或部署变更时会自动归档）。'];

    const lines = [
      `• **当前版本**：\`${pack.id}@v${pack.version}\` \`#${curHash}\`（**${isCard ? pack.personaName : pack.name}**）`,
      statsLine,
      ...formatVersionMetaLines(pack),
      '',
      `**📜 历史快照（共 ${history.length} 条，按时间倒序）**`,
      ...snapLines,
      ...(history.length > 12 ? [`• *……其余 ${history.length - 12} 条未展开*`] : []),
      '',
      `💡 可用 \`/ai ${kind === 'preset' ? '预设' : '角色卡'} 对比\` 查看差异，或 \`/ai ${kind === 'preset' ? '预设' : '角色卡'} 回滚 目标:#序号\` 精准恢复。`,
    ];

    await interaction.reply({
      embeds: [
        createInfoEmbed(
          `📜 ${copy.shortName}版本历史：${pack.id}`,
          truncateText(lines.join('\n'), 4096),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'diff') {
    const id = interaction.options.getString('id', true).trim();
    const against = interaction.options.getString('against')?.trim() || undefined;
    const res =
      kind === 'preset'
        ? ctx.services.ai.diffPresets(id, against)
        : ctx.services.ai.diffCards(id, against);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed(`❌ 对比${copy.shortName}失败`, res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const reportFile = new AttachmentBuilder(Buffer.from(res.reportJson, 'utf8'), {
      name: `diff-${kind}-${res.diff.baseId}-vs-${res.diff.targetId}.json`,
    });
    await interaction.reply({
      embeds: [
        createInfoEmbed(
          `🔍 ${copy.shortName}版本对比：${res.diff.targetId}`,
          truncateText(res.markdown, 4096),
        ),
      ],
      files: [reportFile],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'use') {
    const id = interaction.options.getString('id', true).trim();
    const scope = interaction.options.getString('scope') === 'channel' ? 'channel' : 'guild';
    if (scope === 'channel') {
      const patch = kind === 'preset' ? { presetId: id } : { cardId: id };
      const res = ctx.services.ai.setChannelOverride(guildId, interaction.channelId, patch);
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed(`❌ 切换${copy.shortName}失败`, res.error)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [
          createSuccessEmbed(
            `🧪 已挂载当前频道测试${copy.shortName}`,
            `频道 <#${interaction.channelId}> 已独立挂载${kind === 'preset' ? copy.fullName : copy.shortName} \`${id}\`（不影响其他频道）。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (kind === 'preset') {
      const res = ctx.services.ai.setGuildActivePreset(guildId, id);
      if (!res.ok) {
        await interaction.reply({
          embeds: [createErrorEmbed('❌ 切换预设失败', res.error)],
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.reply({
        embeds: [
          createSuccessEmbed(
            '🌐 已更新全服默认破限预设',
            `全服默认破限预设已切换为 \`${res.preset.id}\`（**${res.preset.name}** \`v${res.preset.version}\` \`#${computePackContentHash(res.preset)}\`）。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const res = ctx.services.ai.setGuildActiveCard(guildId, id);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 切换角色卡失败', res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          '🌐 已更新全服默认角色卡',
          `全服默认角色卡已切换为 \`${res.card.id}\`（角色名：**${res.card.personaName}** \`v${res.card.version}\` \`#${computePackContentHash(res.card)}\`）。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'import') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const att = interaction.options.getAttachment('file', true);
    const customId = interaction.options.getString('id')?.trim();
    const activate = interaction.options.getString('activate') ?? 'none';

    const dl = await ctx.services.ai.downloadTextAttachment(att.url);
    if (!dl.ok) {
      await interaction.editReply({
        embeds: [createErrorEmbed(`❌ 下载${copy.shortName}附件失败`, dl.error)],
      });
      return;
    }

    const baseName = (att.name ?? kind).replace(/\.json$/i, '');
    const fallbackId = slugifyPackId(baseName, kind);
    const importOpts = customId
      ? { forceId: customId, fallbackName: baseName }
      : { fallbackId, fallbackName: baseName };

    let finalId: string;
    let headerLine: string;
    let statsLine: string;
    let srcLabel: string;
    let archivedPrevious: boolean;

    if (kind === 'preset') {
      const imported = ctx.services.ai.importPresetJson(dl.text, importOpts);
      if (!imported.ok) {
        await interaction.editReply({
          embeds: [createErrorEmbed('❌ 导入破限预设失败', imported.error)],
        });
        return;
      }
      const finalPack = imported.pack;
      const stats = computePresetStats(finalPack);
      finalId = finalPack.id;
      headerLine = `• **编号**：\`${finalPack.id}\` ｜ **名称**：**${finalPack.name}** \`v${finalPack.version}\` \`#${computePackContentHash(finalPack)}\``;
      statsLine = `• **编排块数**：**${stats.enabledBlockCount}/${stats.blockCount}** 块（${stats.totalChars} 字） ｜ **Prefill**：${finalPack.assistantPrefill.enabled ? '✅ 开启' : '关闭'}`;
      srcLabel = imported.sourceFormat === 'sillytavern_preset' ? copy.stLabel : copy.nativeLabel;
      archivedPrevious = imported.archivedPrevious;
    } else {
      const imported = ctx.services.ai.importCardJson(dl.text, importOpts);
      if (!imported.ok) {
        await interaction.editReply({
          embeds: [createErrorEmbed('❌ 导入角色卡失败', imported.error)],
        });
        return;
      }
      const finalCard = imported.pack;
      const stats = computeCardStats(finalCard);
      finalId = finalCard.id;
      headerLine = `• **编号**：\`${finalCard.id}\` ｜ **角色名**：**${finalCard.personaName}** \`v${finalCard.version}\` \`#${computePackContentHash(finalCard)}\``;
      statsLine = `• **世界书词条**：**${stats.loreCount}** 条（${stats.totalChars} 字） ｜ **局部正则**：**${stats.regexCount}** 条`;
      srcLabel = imported.sourceFormat === 'sillytavern_card' ? copy.stLabel : copy.nativeLabel;
      archivedPrevious = imported.archivedPrevious;
    }

    let bindNote = '仅入库保存（未改动当前挂载）';
    if (activate === 'channel') {
      ctx.services.ai.setChannelOverride(
        guildId,
        interaction.channelId,
        kind === 'preset' ? { presetId: finalId } : { cardId: finalId },
      );
      bindNote = `已挂载至当前频道 <#${interaction.channelId}> 独立测试`;
    } else if (activate === 'guild') {
      if (kind === 'preset') {
        ctx.services.ai.setGuildActivePreset(guildId, finalId);
        bindNote = '已设为全服默认破限预设';
      } else {
        ctx.services.ai.setGuildActiveCard(guildId, finalId);
        bindNote = '已设为全服默认角色卡';
      }
    }

    await interaction.editReply({
      embeds: [
        createSuccessEmbed(
          `✅ 已导入${copy.fullName}`,
          [
            headerLine,
            `• **来源格式**：${srcLabel}`,
            statsLine,
            `• **历史快照**：${archivedPrevious ? '已自动备份覆盖前旧版本（可精准回滚）' : '全新入库或内容无变更'}`,
            `• **挂载状态**：${bindNote}`,
          ].join('\n'),
        ),
      ],
    });
    return;
  }

  if (sub === 'export') {
    const id = interaction.options.getString('id')?.trim();
    const pack =
      kind === 'preset'
        ? ctx.services.ai.exportPreset(guildId, id, interaction.channelId)
        : ctx.services.ai.exportCard(guildId, id, interaction.channelId);
    if (!pack) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            `❓ 未找到${copy.shortName}`,
            `找不到编号为 \`${id}\` 的${kind === 'preset' ? copy.fullName : copy.shortName}。`,
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const displayName = 'personaName' in pack ? pack.personaName : pack.name;
    const jsonBuf = Buffer.from(`${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    const file = new AttachmentBuilder(jsonBuf, {
      name: `${pack.id}-v${pack.version}.${copy.fileExt}`,
    });
    const files: AttachmentBuilder[] = [file];
    let description = `编号 \`${pack.id}\`（\`v${pack.version}\` \`#${computePackContentHash(pack)}\`），请下载下方 JSON 附件保存或提交 Git。`;
    if (kind === 'preset' && !('personaName' in pack)) {
      const stJson = exportPresetToSillyTavernJson(pack);
      const stBuf = Buffer.from(`${JSON.stringify(stJson, null, 2)}\n`, 'utf8');
      files.push(
        new AttachmentBuilder(stBuf, {
          name: `${pack.id}-v${pack.version}.sillytavern.json`,
        }),
      );
      description = `编号 \`${pack.id}\`（\`v${pack.version}\` \`#${computePackContentHash(pack)}\`），已同时附带 Bot 原生格式（\`.preset.json\`）与酒馆 SillyTavern 通用导入格式（\`.sillytavern.json\`）。`;
    }
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          `📤 已导出${kind === 'preset' ? copy.fullName : copy.shortName}：${displayName}`,
          description,
        ),
      ],
      files,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'rollback') {
    const id = interaction.options.getString('id', true).trim();
    const target = interaction.options.getString('target')?.trim() || undefined;
    const res =
      kind === 'preset'
        ? ctx.services.ai.rollbackPreset(id, target)
        : ctx.services.ai.rollbackCard(id, target);
    if (!res.ok) {
      await interaction.reply({
        embeds: [createErrorEmbed(`❌ 回滚${copy.shortName}失败`, res.error)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const restoredName =
      'personaName' in res.restored ? res.restored.personaName : res.restored.name;
    await interaction.reply({
      embeds: [
        createSuccessEmbed(
          `⏪ 已回滚${kind === 'preset' ? copy.fullName : copy.shortName}`,
          `${copy.shortName} \`${res.restored.id}\` 已恢复至快照版本：**${restoredName}** \`v${res.restored.version}\` \`#${res.restoredFrom.contentHash}\`${res.archivedPrevious ? '（回滚前版本已自动归档）' : ''}。`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }
}

export async function executeAiPresetGroup(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  cfg: GuildConfig,
  sub: string,
): Promise<void> {
  return executeAiPackGroup('preset', interaction, ctx, guildId, cfg, sub);
}

export async function executeAiCardGroup(
  interaction: ChatInputCommandInteraction,
  ctx: AppContext,
  guildId: string,
  cfg: GuildConfig,
  sub: string,
): Promise<void> {
  return executeAiPackGroup('card', interaction, ctx, guildId, cfg, sub);
}
