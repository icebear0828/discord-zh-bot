import {
  ApplicationCommandType,
  AttachmentBuilder,
  ContextMenuCommandBuilder,
  InteractionContextType,
  MessageFlags,
  type Message,
  type MessageContextMenuCommandInteraction,
  type MessageSnapshot,
} from 'discord.js';
import type { AppContext, MessageContextCommandDefinition } from '../../core/context.js';
import {
  collectGifSources,
  GIF_MAX_DURATION_SEC,
  type GifFailureReason,
  type GifSourceMessage,
} from '../../services/gif/gifConvertService.js';
import { createErrorEmbed, createInfoEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { requireModuleEnabled } from '../guards.js';

const FAILURE_TEXT: Readonly<Record<GifFailureReason, string>> = {
  download_failed: '原图下载失败，可能已被删除或链接过期，请稍后再试。',
  input_too_large: '原文件超过 25 MB，请换个小一点的文件。',
  unsupported: '不支持该文件格式，目前支持 PNG / JPG / WebP / MP4 / MOV / WebM。',
  convert_failed: '转换失败，文件可能已损坏，或是暂不支持的动态 WebP。',
  output_too_large: '压缩后的 GIF 仍超过上传上限，请换个更短的视频。',
};

function toGifSourceMessage(messages: ReadonlyArray<Message | MessageSnapshot>): GifSourceMessage {
  return {
    attachments: messages.flatMap((m) =>
      [...m.attachments.values()].map((a) => ({
        url: a.url,
        name: a.name,
        contentType: a.contentType,
        size: a.size,
        spoiler: a.spoiler,
      })),
    ),
    embeds: messages.flatMap((m) =>
      m.embeds.map((e) => ({
        type: e.data.type ?? null,
        imageUrl: e.image?.proxyURL ?? e.image?.url ?? null,
        videoUrl: e.video?.proxyURL ?? null,
        thumbnailUrl: e.thumbnail?.proxyURL ?? null,
      })),
    ),
    stickers: messages.flatMap((m) =>
      [...m.stickers.values()].map((s) => ({ url: s.url, format: s.format })),
    ),
  };
}

export const convertGifCommand: MessageContextCommandDefinition = {
  kind: 'message',
  name: 'Convert to GIF',
  data: applyZh(
    new ContextMenuCommandBuilder()
      .setName('Convert to GIF')
      .setType(ApplicationCommandType.Message)
      .setContexts(InteractionContextType.Guild),
    '转为 GIF 表情',
  ),

  async execute(interaction: MessageContextMenuCommandInteraction, ctx: AppContext): Promise<void> {
    if (!(await requireModuleEnabled(interaction, ctx, 'fun'))) return;

    const gifSvc = ctx.services.gif;
    if (!gifSvc) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 功能不可用', 'GIF 转换服务未启用。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const target = interaction.targetMessage;
    const { sources, hasGif } = collectGifSources(
      toGifSourceMessage([target, ...target.messageSnapshots.values()]),
    );
    if (sources.length === 0) {
      await interaction.reply({
        embeds: [
          hasGif
            ? createInfoEmbed('⭐ 已经是 GIF 了', '直接点图片角上的星标就能收藏为表情包。')
            : createErrorEmbed('❌ 没有可转换的内容', '请对带有图片、视频或贴纸的消息使用。'),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const slot = gifSvc.acquire(interaction.user.id);
    if (!slot.ok) {
      await interaction.reply({
        embeds: [
          createErrorEmbed(
            '⏳ 请稍等',
            slot.reason === 'busy' ? '正在转换的人有点多，请几秒后再试。' : '操作太快了，请几秒后再试。',
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      // Public on purpose: ephemeral attachments expire, which would break the saved favorite.
      await interaction.deferReply();

      const files: AttachmentBuilder[] = [];
      let failure: GifFailureReason | null = null;
      for (const source of sources) {
        const res = await gifSvc.convert(source);
        if (res.ok) {
          files.push(
            new AttachmentBuilder(res.gif, { name: `meme-${target.id}-${files.length + 1}.gif` }).setSpoiler(
              source.spoiler,
            ),
          );
        } else {
          failure ??= res.reason;
        }
      }

      if (files.length > 0) {
        // One message per GIF keeps each request under the upload limit.
        for (const [index, file] of files.entries()) {
          if (index === 0) await interaction.editReply({ files: [file] });
          else await interaction.followUp({ files: [file] });
        }
      } else {
        await interaction.deleteReply();
      }
      if (failure) {
        const prefix = files.length > 0 ? '部分内容没有转换成功：' : '';
        await interaction.followUp({
          embeds: [
            createErrorEmbed(
              '❌ 转换失败',
              `${prefix}${FAILURE_TEXT[failure]}\n视频只截取前 ${GIF_MAX_DURATION_SEC} 秒。`,
            ),
          ],
          flags: MessageFlags.Ephemeral,
        });
      }
    } finally {
      slot.release();
    }
  },
};
