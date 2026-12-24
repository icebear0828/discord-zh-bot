import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import type { AppContext } from '../core/context.js';
import { isValidEmojiName } from '../services/emoji/emojiConvertService.js';
import { createErrorEmbed, createSuccessEmbed } from '../ui/embeds.js';
import {
  checkModuleDisabled,
  parseIntInRange,
  readOptionalModalField,
} from './menuHelpers.js';
import {
  canCreateEmoji,
  createServerEmoji,
  EMOJI_PERMISSION_DENIED,
  extractEmojiSources,
} from './sharedActions/emojiActions.js';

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

    const res = await createServerEmoji({
      emojiSvc,
      guild: interaction.guild,
      source,
      name,
      user: interaction.user,
      onRateLimited: () => {
        void interaction
          .editReply({ content: '⏳ Discord 正在限制添加表情的频率，已排队，稍后会自动完成，请勿重复提交。' })
          .catch(() => undefined);
      },
    });
    if (!res.ok) return await editError(res.text);
    await interaction.editReply({
      content: res.emoji.toString(),
      embeds: [
        createSuccessEmbed('✅ 已加入服务器表情', `在表情面板里就能找到，或直接输入 \`:${name}:\`。`),
      ],
    });
  } finally {
    slot.release();
  }
}
