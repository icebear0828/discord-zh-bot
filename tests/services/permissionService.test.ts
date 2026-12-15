import { MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction, type GuildMember } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  checkMemberIsBotAdmin,
  checkMemberIsSuperAdmin,
  requireBotAdmin,
} from '../../src/commands/guards.js';
import { createDefaultGuildConfig } from '../../src/config/defaults.js';
import {
  isBotAdmin,
  isMemberBotAdmin,
  isModuleEnabled,
} from '../../src/services/permissionService.js';
import { createTestCtx } from '../helpers/testContext.js';

describe('permissionService', () => {
  it('grants admin only to guild Administrators, configured admin roles, and configured admin users', () => {
    expect(
      isBotAdmin({
        isGuildAdmin: true,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
      }),
    ).toBe(false);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        memberRoleIds: ['role-mod'],
        configuredAdminRoleIds: ['role-mod'],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        memberRoleIds: ['role-member'],
        configuredAdminRoleIds: ['role-mod'],
      }),
    ).toBe(false);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
        userId: 'user-admin',
        configuredAdminUserIds: ['user-admin', 'user-2'],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
        userId: 'regular-user',
        configuredAdminUserIds: ['user-admin'],
      }),
    ).toBe(false);
  });

  it('evaluates GuildMember-like objects via isMemberBotAdmin safely and rejects ManageGuild-only members', () => {
    const cfg = {
      adminRoleIds: ['role-mod'],
      adminUserIds: ['user-admin'],
    };

    const makeMember = (opts: { id?: string; perms?: bigint[]; roles?: string[] }) => ({
      id: opts.id ?? 'u1',
      permissions: {
        has: (bit: bigint) => (opts.perms ?? []).includes(bit),
      },
      roles: {
        cache: new Map((opts.roles ?? []).map((r) => [r, { id: r }])),
      },
    });

    expect(isMemberBotAdmin(makeMember({ perms: [PermissionFlagsBits.Administrator] }), cfg)).toBe(true);
    // Regression: ManageGuild alone must NEVER grant Bot Admin access
    expect(isMemberBotAdmin(makeMember({ perms: [PermissionFlagsBits.ManageGuild] }), cfg)).toBe(false);
    // Explicit DB allowlists still grant Bot Admin even when ManageGuild is also present
    expect(
      isMemberBotAdmin(
        makeMember({ perms: [PermissionFlagsBits.ManageGuild], roles: ['role-mod'] }),
        cfg,
      ),
    ).toBe(true);
    expect(
      isMemberBotAdmin(
        makeMember({ id: 'user-admin', perms: [PermissionFlagsBits.ManageGuild] }),
        cfg,
      ),
    ).toBe(true);
    expect(isMemberBotAdmin(makeMember({ roles: ['role-mod'] }), cfg)).toBe(true);
    expect(isMemberBotAdmin(makeMember({ id: 'user-admin' }), cfg)).toBe(true);
    expect(isMemberBotAdmin(makeMember({ id: 'u-normal', roles: ['role-other'] }), cfg)).toBe(false);

    // Works when member is null/undefined with explicit userId override
    expect(isMemberBotAdmin(null, cfg, 'user-admin')).toBe(true);
    expect(isMemberBotAdmin(undefined, cfg, 'u-normal')).toBe(false);
    expect(isMemberBotAdmin(null, cfg)).toBe(false);
  });

  it('enforces Administrator-only super-admin and rejects ManageGuild-only in guards', async () => {
    const ctx = createTestCtx();
    ctx.repos.guildConfig.updateAdminUsers('g1', ['user-admin']);
    ctx.repos.guildConfig.updateAdminRoles('g1', ['role-mod']);
    const cfg = ctx.repos.guildConfig.getOrCreate('g1');

    const makeGuildMember = (opts: { id: string; perms?: bigint[]; roles?: string[] }) =>
      ({
        id: opts.id,
        permissions: {
          has: (bit: bigint) => (opts.perms ?? []).includes(bit),
        },
        roles: {
          cache: new Map((opts.roles ?? []).map((r) => [r, { id: r }])),
        },
      }) as unknown as GuildMember;

    const manageGuildOnly = makeGuildMember({
      id: 'u-official',
      perms: [PermissionFlagsBits.ManageGuild],
      roles: ['role-official'],
    });
    const guildAdmin = makeGuildMember({
      id: 'u-admin',
      perms: [PermissionFlagsBits.Administrator],
    });
    const allowlistedUser = makeGuildMember({
      id: 'user-admin',
      perms: [PermissionFlagsBits.ManageGuild],
    });
    const allowlistedRole = makeGuildMember({
      id: 'u-role-admin',
      perms: [PermissionFlagsBits.ManageGuild],
      roles: ['role-mod'],
    });

    expect(checkMemberIsSuperAdmin(manageGuildOnly)).toBe(false);
    expect(checkMemberIsBotAdmin(manageGuildOnly, cfg)).toBe(false);

    expect(checkMemberIsSuperAdmin(guildAdmin)).toBe(true);
    expect(checkMemberIsBotAdmin(guildAdmin, cfg)).toBe(true);

    expect(checkMemberIsSuperAdmin(allowlistedUser)).toBe(false);
    expect(checkMemberIsBotAdmin(allowlistedUser, cfg)).toBe(true);

    expect(checkMemberIsSuperAdmin(allowlistedRole)).toBe(false);
    expect(checkMemberIsBotAdmin(allowlistedRole, cfg)).toBe(true);

    const reply = vi.fn(async () => undefined);
    const deniedInteraction = {
      guildId: 'g1',
      inCachedGuild: () => true,
      member: manageGuildOnly,
      reply,
    } as unknown as ChatInputCommandInteraction;

    const res = await requireBotAdmin(deniedInteraction, ctx);
    expect(res).toBeNull();
    expect(reply).toHaveBeenCalledTimes(1);
    const payload = reply.mock.calls[0]![0] as {
      flags?: number;
      embeds?: ReadonlyArray<{ toJSON(): { title?: string; description?: string } }>;
    };
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    const desc = payload.embeds?.[0]?.toJSON().description ?? '';
    expect(desc).toContain('管理员');
    expect(desc).not.toContain('管理服务器');

    ctx.db.close();
  });

  it('checks whether a module is enabled', () => {
    const cfg = createDefaultGuildConfig('g1');
    expect(isModuleEnabled(cfg, 'leveling')).toBe(true);
    cfg.modules.economy = false;
    expect(isModuleEnabled(cfg, 'economy')).toBe(false);
  });
});
