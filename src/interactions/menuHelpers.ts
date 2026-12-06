import {
  ActionRowBuilder,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Channel,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type EmbedBuilder,
  type Guild,
  type GuildMember,
  type MessageCreateOptions,
  type MessageEditOptions,
  type ModalSubmitInteraction,
  type RoleSelectMenuInteraction,
  type SendableChannels,
  type StringSelectMenuInteraction,
  type UserSelectMenuInteraction,
} from 'discord.js';
import {
  MODULE_LABEL_MAP,
  type GuildConfig,
  type ModuleKey,
} from '../config/defaults.js';
import type { GuildConfigRepo } from '../db/repositories/guildConfigRepo.js';
import { isMemberBotAdmin } from '../services/permissionService.js';
import type { AppContext } from '../core/context.js';
import { truncateText, type BuiltMenuMessage, type MenuActor, type MenuFeedback } from '../ui/menuShared.js';
import { buildRobTargetHints } from '../ui/soloFormatters.js';

export type MenuSupportedInteraction =
  | ButtonInteraction
  | ChannelSelectMenuInteraction
  | RoleSelectMenuInteraction
  | StringSelectMenuInteraction
  | UserSelectMenuInteraction
  | ModalSubmitInteraction;

export type ActorSupportedInteraction = ChatInputCommandInteraction | MenuSupportedInteraction;

export const ADMIN_DENIED_FEEDBACK: MenuFeedback = {
  type: 'error',
  text: '🔒 权限不足：仅服务器管理员或已授权的 Bot 管理员可进入管理后台。',
};

export const SUPER_ADMIN_DENIED_FEEDBACK: MenuFeedback = {
  type: 'error',
  text: '🔒 权限不足：该高危操作仅限拥有服务器「管理员」或「管理服务器」权限的超级管理员执行。',
};

function hasSuperAdminPerms(
  perms: { has(permission: bigint): boolean } | null | undefined,
): boolean {
  if (!perms) return false;
  return (
    perms.has(PermissionFlagsBits.Administrator) ||
    perms.has(PermissionFlagsBits.ManageGuild)
  );
}

export function isGuildSuperAdmin(
  interaction: ActorSupportedInteraction,
  _ctx?: AppContext,
  _guildId?: string,
): boolean {
  if (interaction.inCachedGuild()) {
    return hasSuperAdminPerms(interaction.member.permissions);
  }
  return hasSuperAdminPerms(interaction.memberPermissions);
}

export function getActor(
  interaction: ActorSupportedInteraction,
  ctx: AppContext,
  guildId: string,
): MenuActor {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  const isSuperAdmin = isGuildSuperAdmin(interaction, ctx, guildId);
  const isAdmin = interaction.inCachedGuild()
    ? isMemberBotAdmin(interaction.member, cfg)
    : isSuperAdmin || cfg.adminUserIds.includes(interaction.user.id);
  const roleIds = interaction.inCachedGuild()
    ? interaction.member.roles?.cache
      ? [...interaction.member.roles.cache.keys()]
      : []
    : undefined;
  const hints = buildRobTargetHints(
    interaction.user,
    interaction.inCachedGuild() ? interaction.member : null,
  );
  return {
    id: interaction.user.id,
    displayName: interaction.user.displayName,
    avatarUrl: interaction.user.displayAvatarURL(),
    isAdmin,
    isSuperAdmin,
    roleIds,
    hints,
  };
}

export async function resolveActor(
  interaction: ActorSupportedInteraction,
  ctx: AppContext,
  guildId: string,
): Promise<MenuActor> {
  if (interaction.inCachedGuild()) {
    return getActor(interaction, ctx, guildId);
  }

  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  let fetchedMember: GuildMember | null = null;
  if (interaction.guild?.members?.fetch) {
    fetchedMember = await interaction.guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
  }

  if (fetchedMember) {
    const isSuperAdmin = hasSuperAdminPerms(fetchedMember.permissions);
    const isAdmin = isMemberBotAdmin(fetchedMember, cfg);
    const roleIds = fetchedMember.roles?.cache
      ? [...fetchedMember.roles.cache.keys()]
      : undefined;
    return {
      id: interaction.user.id,
      displayName: interaction.user.displayName,
      avatarUrl: interaction.user.displayAvatarURL(),
      isAdmin,
      isSuperAdmin,
      roleIds,
      hints: buildRobTargetHints(interaction.user, fetchedMember),
    };
  }

  const isSuperAdmin = hasSuperAdminPerms(interaction.memberPermissions);
  const isAdmin = isSuperAdmin || cfg.adminUserIds.includes(interaction.user.id);
  return {
    id: interaction.user.id,
    displayName: interaction.user.displayName,
    avatarUrl: interaction.user.displayAvatarURL(),
    isAdmin,
    isSuperAdmin,
    roleIds: undefined,
    hints: buildRobTargetHints(interaction.user, null),
  };
}

export function isInteractionAdmin(
  interaction: ActorSupportedInteraction,
  ctx: AppContext,
  guildId: string,
): boolean {
  return Boolean(getActor(interaction, ctx, guildId).isAdmin);
}

export function extractDiscordErrorCode(err: unknown): number | null {
  if (err instanceof DiscordAPIError) {
    const numeric = Number(err.code);
    return Number.isFinite(numeric) ? numeric : null;
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const raw = (err as { code?: unknown }).code;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw);
  }
  return null;
}

export function isTokenOrMessageExpiredError(err: unknown): boolean {
  const code = extractDiscordErrorCode(err);
  if (code === 10008 || code === 50027) {
    return true;
  }
  if (err instanceof Error) {
    return (
      err.message.includes('10008') ||
      err.message.includes('50027') ||
      err.message.includes('Unknown Message') ||
      err.message.includes('Invalid Webhook Token')
    );
  }
  return false;
}

export function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) return null;
  return num;
}

export function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 0) return null;
  return num;
}

export function parseIntInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  return num;
}

export function parseNumberInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

export function prefilledField(
  customId: string,
  label: string,
  value: string | number,
  maxLength = 12,
): ActionRowBuilder<TextInputBuilder> {
  return new ActionRowBuilder<TextInputBuilder>().addComponents(
    new TextInputBuilder()
      .setCustomId(customId)
      .setLabel(truncateText(label, 45))
      .setStyle(TextInputStyle.Short)
      .setMinLength(1)
      .setMaxLength(maxLength)
      .setValue(String(value))
      .setRequired(true),
  );
}

export function checkModuleDisabled(
  ctx: AppContext,
  guildId: string,
  key: ModuleKey,
  customLabel?: string,
): string | null {
  const cfg = ctx.repos.guildConfig.getOrCreate(guildId);
  if (!cfg.modules[key]) {
    const displayName = customLabel ?? MODULE_LABEL_MAP[key];
    return `当前服务器已关闭「${displayName}」模块，请联系管理员通过 \`/菜单\` → 管理后台开启。`;
  }
  return null;
}

export function readOptionalModalField(
  interaction: ModalSubmitInteraction,
  customId: string,
): string {
  try {
    return interaction.fields.getTextInputValue(customId).trim();
  } catch {
    return '';
  }
}

export async function deferModalForWrite(interaction: ModalSubmitInteraction): Promise<void> {
  if (interaction.isFromMessage()) {
    await interaction.deferUpdate();
  } else {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
}

export async function updatePublicCardFromModal(
  interaction: ModalSubmitInteraction,
  target: { channelId: string; messageId: string | null },
  cardPayload: MessageEditOptions,
  personalEmbed: EmbedBuilder,
): Promise<void> {
  if (interaction.isFromMessage()) {
    await interaction.update(cardPayload);
    await interaction.followUp({
      embeds: [personalEmbed],
      flags: MessageFlags.Ephemeral,
    });
  } else {
    await editChannelMessage(
      interaction.client,
      target.channelId,
      target.messageId,
      cardPayload,
      interaction.guild,
    );
    await interaction.reply({
      embeds: [personalEmbed],
      flags: MessageFlags.Ephemeral,
    });
  }
}

export async function respondFromModal(
  interaction: ModalSubmitInteraction,
  msg: BuiltMenuMessage,
): Promise<void> {
  if (interaction.isFromMessage()) {
    try {
      await interaction.update(msg);
      return;
    } catch {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ ...msg, flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.followUp({ ...msg, flags: MessageFlags.Ephemeral });
      return;
    }
  }
  await interaction.reply({ ...msg, flags: MessageFlags.Ephemeral });
}

export async function safeEditOrFollowUp(
  interaction: MenuSupportedInteraction,
  msg: BuiltMenuMessage,
): Promise<void> {
  try {
    await interaction.editReply(msg);
  } catch (err) {
    if (isTokenOrMessageExpiredError(err)) {
      await interaction.followUp({ ...msg, flags: MessageFlags.Ephemeral });
      return;
    }
    throw err;
  }
}

export async function sendPublicBroadcast(
  interaction: ActorSupportedInteraction,
  payload: MessageCreateOptions,
): Promise<{ sent: boolean; messageId: string | null }> {
  const safePayload: MessageCreateOptions = {
    allowedMentions: { parse: [] },
    ...payload,
  };
  try {
    const direct = interaction.channel;
    if (direct && typeof direct.isSendable === 'function' && direct.isSendable()) {
      const m = await direct.send(safePayload);
      return { sent: true, messageId: m?.id ?? null };
    }
    const fetched = await fetchSendableChannel(interaction.client, interaction.channelId);
    if (fetched) {
      const m = await fetched.send(safePayload);
      return { sent: true, messageId: m?.id ?? null };
    }
    return { sent: false, messageId: null };
  } catch (err) {
    console.error('[menu] 发送频道公开播报失败:', err);
    return { sent: false, messageId: null };
  }
}

/**
 * Resolves the dedicated game-chat channel ID for world events and RPG public broadcasts.
 * Prefers configured eventChannelId; otherwise scans guild text channels named "游戏聊天"
 * and persists it once found. Returns null if no dedicated channel exists.
 */
export function resolveGameChatChannelId(
  guild: Guild | null | undefined,
  cfg: GuildConfig,
  configRepo?: GuildConfigRepo,
): string | null {
  if (cfg.games.eventChannelId) {
    return cfg.games.eventChannelId;
  }
  const cache = guild?.channels?.cache;
  if (!cache || typeof cache.values !== 'function') {
    return null;
  }
  for (const ch of cache.values()) {
    const isText = typeof ch.isTextBased === 'function' ? ch.isTextBased() : false;
    const isThread = typeof ch.isThread === 'function' ? ch.isThread() : false;
    if (
      isText &&
      !isThread &&
      typeof ch.name === 'string' &&
      ch.name.trim() === '游戏聊天'
    ) {
      if (configRepo) {
        configRepo.updateGames(cfg.guildId, {
          ...cfg.games,
          eventChannelId: ch.id,
        });
      }
      return ch.id;
    }
  }
  return null;
}

async function resolveChannelFromSources(
  sources: ReadonlyArray<Client | Guild>,
  channelId: string,
): Promise<Channel | null> {
  for (const src of sources) {
    const cached = src.channels?.cache?.get(channelId);
    if (cached) {
      return cached;
    }
  }
  for (const src of sources) {
    if (typeof src.channels?.fetch !== 'function') continue;
    const fetched = await src.channels.fetch(channelId).catch(() => null);
    if (fetched) {
      return fetched;
    }
  }
  return null;
}

export async function fetchSendableChannel(
  clientOrGuild: Client | Guild | null | undefined,
  channelId: string | null | undefined,
  fallback?: Client | Guild | null,
): Promise<SendableChannels | null> {
  if (!channelId) return null;
  const sources: Array<Client | Guild> = [];
  if (clientOrGuild) sources.push(clientOrGuild);
  if (fallback && fallback !== clientOrGuild) sources.push(fallback);
  if (sources.length === 0) return null;

  const ch = await resolveChannelFromSources(sources, channelId);
  if (ch && typeof ch.isSendable === 'function' && ch.isSendable()) {
    return ch;
  }
  return null;
}

export async function sendToChannel(
  client: Client,
  channelId: string,
  payload: MessageCreateOptions,
  guild?: Guild | null,
): Promise<string | null> {
  try {
    const ch = await fetchSendableChannel(client, channelId, guild);
    if (ch) {
      const m = await ch.send(payload);
      return m.id;
    }
    return null;
  } catch {
    return null;
  }
}

export async function editChannelMessage(
  client: Client,
  channelId: string,
  messageId: string | null,
  payload: MessageEditOptions,
  guild?: Guild | null,
): Promise<void> {
  if (!messageId) return;
  try {
    const sources: Array<Client | Guild> = guild ? [guild, client] : [client];
    const ch = await resolveChannelFromSources(sources, channelId);
    if (!ch || typeof ch.isTextBased !== 'function' || !ch.isTextBased()) return;
    const msg = await ch.messages.fetch(messageId).catch(() => null);
    if (msg) {
      await msg.edit(payload).catch(() => undefined);
    }
  } catch {
    // Message may have been deleted or channel inaccessible
  }
}
