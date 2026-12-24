import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  type MessageContextMenuCommandInteraction,
} from 'discord.js';
import type { AppContext, MessageContextCommandDefinition } from '../../core/context.js';
import { prefilledField } from '../../interactions/menuHelpers.js';
import {
  canCreateEmoji,
  EMOJI_PERMISSION_DENIED,
  extractEmojiSources,
} from '../../interactions/sharedActions/emojiActions.js';
import { suggestEmojiName } from '../../services/emoji/emojiConvertService.js';
import { createErrorEmbed } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { requireModuleEnabled } from '../guards.js';

export const addEmojiCommand: MessageContextCommandDefinition = {
  kind: 'message',
  name: 'Add as Emoji',
  data: applyZh(
    new ContextMenuCommandBuilder()
      .setName('Add as Emoji')
      .setType(ApplicationCommandType.Message)
      .setContexts(InteractionContextType.Guild),
    '加为服务器表情',
  ),

  async execute(interaction: MessageContextMenuCommandInteraction, ctx: AppContext): Promise<void> {
    if (!(await requireModuleEnabled(interaction, ctx, 'fun'))) return;

    if (!canCreateEmoji(interaction.memberPermissions)) {
      await interaction.reply({
        embeds: [createErrorEmbed('🔒 权限不足', EMOJI_PERMISSION_DENIED)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const target = interaction.targetMessage;
    const sources = extractEmojiSources(target);
    if (sources.length === 0) {
      await interaction.reply({
        embeds: [createErrorEmbed('❌ 没有可用的图片', '请对带有图片、GIF、视频或贴纸的消息使用。')],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const modal = new ModalBuilder()
      .setCustomId(`emoji:add:${target.id}`)
      .setTitle('加为服务器表情')
      .addComponents(
        prefilledField(
          'name',
          '表情名字（2~32 位英文、数字或下划线）',
          suggestEmojiName(sources[0]!.name, target.id),
          32,
        ),
      );
    if (sources.length > 1) {
      modal.addComponents(prefilledField('index', `用第几张图（1~${sources.length}）`, 1, 2));
    }
    await interaction.showModal(modal);
  },
};
