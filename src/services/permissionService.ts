import { PermissionFlagsBits } from 'discord.js';
import type { GuildConfig, ModuleKey } from '../config/defaults.js';

export interface AdminCheckInput {
  isGuildAdmin: boolean;
  hasManageGuild: boolean;
  memberRoleIds: readonly string[];
  configuredAdminRoleIds: readonly string[];
  userId?: string;
  configuredAdminUserIds?: readonly string[];
}

export interface MemberPermissionLike {
  id?: string;
  permissions?: {
    has?: (permission: bigint) => boolean;
  } | null;
  roles?: {
    cache?: {
      keys?: () => Iterable<string>;
    };
  } | null;
}

export function isBotAdmin(input: AdminCheckInput): boolean {
  if (input.isGuildAdmin || input.hasManageGuild) {
    return true;
  }
  if (input.userId && input.configuredAdminUserIds?.includes(input.userId)) {
    return true;
  }
  if (input.configuredAdminRoleIds.length === 0) {
    return false;
  }
  const roleSet = new Set(input.memberRoleIds);
  return input.configuredAdminRoleIds.some((id) => roleSet.has(id));
}

export function isMemberBotAdmin(
  member: MemberPermissionLike | null | undefined,
  cfg: Pick<GuildConfig, 'adminRoleIds' | 'adminUserIds'>,
  userId?: string,
): boolean {
  const perms = member?.permissions;
  const roleCache = member?.roles?.cache;
  return isBotAdmin({
    isGuildAdmin: Boolean(perms?.has?.(PermissionFlagsBits.Administrator)),
    hasManageGuild: Boolean(perms?.has?.(PermissionFlagsBits.ManageGuild)),
    memberRoleIds: typeof roleCache?.keys === 'function' ? [...roleCache.keys()] : [],
    configuredAdminRoleIds: cfg.adminRoleIds,
    userId: userId ?? member?.id,
    configuredAdminUserIds: cfg.adminUserIds,
  });
}

export function isModuleEnabled(config: GuildConfig, moduleKey: ModuleKey): boolean {
  return config.modules[moduleKey];
}
