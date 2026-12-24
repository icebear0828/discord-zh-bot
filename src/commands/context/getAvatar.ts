import {
  ActionRowBuilder,
  ApplicationCommandType,
  ButtonBuilder,
  ButtonStyle,
  ContextMenuCommandBuilder,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  type ImageURLOptions,
  type UserContextMenuCommandInteraction,
} from 'discord.js';
import type { AppContext, UserContextCommandDefinition } from '../../core/context.js';
import { COLORS } from '../../ui/embeds.js';
import { applyZh } from '../../ui/localization.js';
import { truncateText } from '../../ui/menuShared.js';
import { requireModuleEnabled } from '../guards.js';

const AVATAR_SIZE = 4096;

function buildAvatarView(
  title: string,
  hash: string | null,
  urlFor: (options: ImageURLOptions) => string,
): { embed: EmbedBuilder; row: ActionRowBuilder<ButtonBuilder> } {
  const animated = hash?.startsWith('a_') ?? false;
  // Default avatars have no hash and only exist as PNG.
  const formats = hash === null ? (['png'] as const) : (['png', 'jpg', 'webp'] as const);
  const links = [
    ...(animated ? [{ label: 'GIF', url: urlFor({ extension: 'gif', size: AVATAR_SIZE }) }] : []),
    ...formats.map((extension) => ({
      label: extension.toUpperCase(),
      url: urlFor({ extension, size: AVATAR_SIZE, forceStatic: true }),
    })),
  ];
  return {
    embed: new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(truncateText(title, 256))
      .setImage(links[0]!.url),
    row: new ActionRowBuilder<ButtonBuilder>().addComponents(
      links.map((link) =>
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(link.label).setURL(link.url),
      ),
    ),
  };
}

export const getAvatarCommand: UserContextCommandDefinition = {
  kind: 'user',
  name: 'Get Avatar',
  data: applyZh(
    new ContextMenuCommandBuilder()
      .setName('Get Avatar')
      .setType(ApplicationCommandType.User)
      .setContexts(InteractionContextType.Guild),
    '获取头像',
  ),

  async execute(interaction: UserContextMenuCommandInteraction, ctx: AppContext): Promise<void> {
    if (!(await requireModuleEnabled(interaction, ctx, 'fun'))) return;

    const user = interaction.targetUser;
    const views = [
      buildAvatarView(`${user.displayName} 的头像`, user.avatar, (o) => user.displayAvatarURL(o)),
    ];
    const member = interaction.inCachedGuild() ? interaction.targetMember : null;
    if (member?.avatar) {
      views.push(
        buildAvatarView(`${member.displayName} 的本服头像`, member.avatar, (o) =>
          member.displayAvatarURL(o),
        ),
      );
    }

    await interaction.reply({
      embeds: views.map((v) => v.embed),
      components: views.map((v) => v.row),
      flags: MessageFlags.Ephemeral,
    });
  },
};
