import { PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { createDefaultGuildConfig } from '../../src/config/defaults.js';
import {
  isBotAdmin,
  isMemberBotAdmin,
  isModuleEnabled,
} from '../../src/services/permissionService.js';

describe('permissionService', () => {
  it('grants admin to server admins, manage-guild holders, and configured admin roles', () => {
    expect(
      isBotAdmin({
        isGuildAdmin: true,
        hasManageGuild: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        hasManageGuild: true,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        hasManageGuild: false,
        memberRoleIds: ['role-mod'],
        configuredAdminRoleIds: ['role-mod'],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        hasManageGuild: false,
        memberRoleIds: ['role-member'],
        configuredAdminRoleIds: ['role-mod'],
      }),
    ).toBe(false);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        hasManageGuild: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
        userId: 'user-admin',
        configuredAdminUserIds: ['user-admin', 'user-2'],
      }),
    ).toBe(true);

    expect(
      isBotAdmin({
        isGuildAdmin: false,
        hasManageGuild: false,
        memberRoleIds: [],
        configuredAdminRoleIds: [],
        userId: 'regular-user',
        configuredAdminUserIds: ['user-admin'],
      }),
    ).toBe(false);
  });

  it('evaluates GuildMember-like objects via isMemberBotAdmin safely', () => {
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
    expect(isMemberBotAdmin(makeMember({ perms: [PermissionFlagsBits.ManageGuild] }), cfg)).toBe(true);
    expect(isMemberBotAdmin(makeMember({ roles: ['role-mod'] }), cfg)).toBe(true);
    expect(isMemberBotAdmin(makeMember({ id: 'user-admin' }), cfg)).toBe(true);
    expect(isMemberBotAdmin(makeMember({ id: 'u-normal', roles: ['role-other'] }), cfg)).toBe(false);

    // Works when member is null/undefined with explicit userId override
    expect(isMemberBotAdmin(null, cfg, 'user-admin')).toBe(true);
    expect(isMemberBotAdmin(undefined, cfg, 'u-normal')).toBe(false);
    expect(isMemberBotAdmin(null, cfg)).toBe(false);
  });

  it('checks whether a module is enabled', () => {
    const cfg = createDefaultGuildConfig('g1');
    expect(isModuleEnabled(cfg, 'leveling')).toBe(true);
    cfg.modules.economy = false;
    expect(isModuleEnabled(cfg, 'economy')).toBe(false);
  });
});
