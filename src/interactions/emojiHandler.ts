import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import {
  canCreateEmoji,
  EMOJI_PERMISSION_DENIED,
  extractEmojiSources,
} from '../commands/context/addEmoji.js';
import type { AppContext } from '../core/context.js';
import {
  EMOJI_MAX_DURATION_SEC,
  isValidEmojiName,
  type EmojiFailureReason,
} from '../services/emoji/emojiConvertService.js';
import { createErrorEmbed, createSuccessEmbed } from '../ui/embeds.js';
import {
  checkModuleDisabled,
  extractDiscordErrorCode,
  parseIntInRange,
  readOptionalModalField,
} from './menuHelpers.js';

/** discord.js silently queues rate-limited requests, so tell the user instead of hanging. */
const CREATE_NOTICE_TIMEOUT_MS = 30_000;

const FAILURE_TEXT: Readonly<Record<EmojiFailureReason, string>> = {
  download_failed: '原图下载失败，可能已被删除或链接过期，请稍后再试。',
  input_too_large: '原文件超过 25 MB，请换个小一点的文件。',
  unsupported: '不支持该文件格式，目前支持 PNG / JPG / WebP / GIF / MP4 / MOV / WebM。',
  convert_failed: '转换失败，文件可能已损坏，或是暂不支持的动态 WebP。',
  output_too_large: `压缩后仍超过 Discord 的 256 KB 表情上限，请换个更短的动图（最多取前 ${EMOJI_MAX_DURATION_SEC} 秒）。`,
};

function describeCreateError(err: unknown): string | null {
  switch (Number(extractDiscordErrorCode(err))) {
    case 30008:
    case 30018:
      return '服务器表情名额已满，请先删除一些旧表情。';
    case 50013:
      return '机器人缺少「创建表情」权限，请在服务器身份组设置中开启。';
    default:
      return null;
  }
}

export async function handleEmojiModal(
  interaction: ModalSubmitInteraction,
  ctx: AppContext,
): Promise<void> {
  const [, action, messageId] = interaction.customId.split(':');
  const emojiSvc = ctx.services.emojiConvert;
  if (action !== 'add' || !messageId || !emojiSvc || !interaction.inCachedGuild()) return;

  const replyError = async (title: string, text: string): Promise<void> => {
    await interaction.reply({
      embeds: [createErrorEmbed(title, text)],
      flags: MessageFlags.Ephemeral,
    });
  };

  const disabled = checkModuleDisabled(ctx, interaction.guildId, 'fun');
  if (disabled) return replyError('🚫 模块未开启', disabled);
  if (!canCreateEmoji(interaction.memberPermissions)) {
    return replyError('🔒 权限不足', EMOJI_PERMISSION_DENIED);
  }
  const name = readOptionalModalField(interaction, 'name').replace(/^:|:$/g, '');
  if (!isValidEmojiName(name)) {
    return replyError(
      '❌ 名字不可用',
      'Discord 规定表情名字只能是 2~32 位英文、数字或下划线，不支持中文。',
    );
  }
  const slot = emojiSvc.acquire(interaction.user.id);
  if (!slot.ok) {
    return replyError(
      '⏳ 请稍等',
      slot.reason === 'busy' ? '正在处理的人有点多，请几秒后再试。' : '操作太快了，请几秒后再试。',
    );
  }

  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const editError = async (text: string): Promise<void> => {
      await interaction.editReply({ embeds: [createErrorEmbed('❌ 添加失败', text)] });
    };

    // Re-read the message so attachment URLs are fresh and no state has to live in memory.
    const message = await interaction.channel?.messages.fetch(messageId).catch(() => null);
    if (!message) {
      return await editError('读取不到原消息，可能已被删除，或是仅你可见的私密消息。');
    }
    const sources = extractEmojiSources(message);
    const indexText = readOptionalModalField(interaction, 'index') || '1';
    const index = parseIntInRange(indexText, 1, sources.length);
    const source = index === null ? undefined : sources[index - 1];
    if (!source) return await editError(`图片序号无效，请填 1~${sources.length}。`);

    const converted = await emojiSvc.convert(source);
    if (!converted.ok) return await editError(FAILURE_TEXT[converted.reason]);

    const creation = interaction.guild.emojis.create({
      attachment: converted.image,
      name,
      reason: `Added by ${interaction.user.username} (${interaction.user.id})`,
    });
    const notice = setTimeout(() => {
      void interaction
        .editReply({ content: '⏳ Discord 正在限制添加表情的频率，已排队，稍后会自动完成，请勿重复提交。' })
        .catch(() => undefined);
    }, CREATE_NOTICE_TIMEOUT_MS);
    try {
      const emoji = await creation;
      await interaction.editReply({
        content: emoji.toString(),
        embeds: [
          createSuccessEmbed('✅ 已加入服务器表情', `在表情面板里就能找到，或直接输入 \`:${name}:\`。`),
        ],
      });
    } catch (err) {
      const text = describeCreateError(err);
      if (!text) throw err;
      await editError(text);
    } finally {
      clearTimeout(notice);
    }
  } finally {
    slot.release();
  }
}
