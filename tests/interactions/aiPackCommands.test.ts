import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ComponentType,
  MessageFlags,
  PermissionFlagsBits,
  type APIEmbed,
  type AttachmentBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiCommand } from '../../src/commands/ai/ai.js';
import type { AppContext } from '../../src/core/context.js';
import { routeInteraction } from '../../src/interactions/router.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { createBuiltinDefaultPreset } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { buildMenuMessage } from '../../src/ui/menuBuilder.js';
import { createTestCtx, makeMockMember, makeMockUser } from '../helpers/testContext.js';

interface ReplyPayload {
  embeds?: ReadonlyArray<{ toJSON(): APIEmbed }>;
  files?: ReadonlyArray<AttachmentBuilder>;
  flags?: number;
}

function createPackTestCtx(
  packStore: AiPackStore,
  fetchAttachmentFn?: typeof fetch,
): AppContext {
  const llmClient = new LlmClient(
    {
      baseUrl: 'https://gateway.local/v1',
      apiKey: 'sk-test',
      model: 'demo-model',
      timeoutMs: 5000,
    },
    {
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            model: 'demo-model',
            choices: [
              {
                message: {
                  content: '<think>\n内部推理链内容\n</think>\n清洗后的最终台词',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    },
  );

  return createTestCtx({
    llmClient,
    aiFetchFn: fetchAttachmentFn,
    aiPackStore: packStore,
  });
}

function makeCmdInteraction(params: {
  userId: string;
  isAdmin: boolean;
  channelId?: string;
  group: string;
  sub: string;
  strings?: Record<string, string>;
  booleans?: Record<string, boolean>;
  attachment?: { name: string; size: number; url: string; contentType?: string };
}): {
  interaction: ChatInputCommandInteraction;
  reply: ReturnType<typeof vi.fn>;
  deferReply: ReturnType<typeof vi.fn>;
  editReply: ReturnType<typeof vi.fn>;
} {
  const reply = vi.fn(async () => undefined);
  const deferReply = vi.fn(async () => undefined);
  const editReply = vi.fn(async () => undefined);

  const interaction = {
    guildId: 'g1',
    channelId: params.channelId ?? 'c_test',
    inCachedGuild: () => true,
    user: { id: params.userId, username: params.userId },
    member: {
      id: params.userId,
      displayName: `User-${params.userId}`,
      permissions: {
        has: (bit: bigint) =>
          params.isAdmin &&
          (bit === PermissionFlagsBits.Administrator || bit === PermissionFlagsBits.ManageGuild),
      },
      roles: { cache: new Map() },
    },
    options: {
      getSubcommandGroup: () => params.group,
      getSubcommand: () => params.sub,
      getString: (name: string) => params.strings?.[name] ?? null,
      getBoolean: (name: string) => params.booleans?.[name] ?? null,
      getAttachment: () => params.attachment ?? null,
    },
    reply,
    deferReply,
    editReply,
  } as unknown as ChatInputCommandInteraction;

  return { interaction, reply, deferReply, editReply };
}

describe('/ai preset, card & debug slash commands', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-ai-cmd-'));
  });

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks non-admins from preset/card/debug subcommands', async () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();
    const ctx = createPackTestCtx(store);

    for (const group of ['preset', 'card', 'debug']) {
      const cmd = makeCmdInteraction({
        userId: 'normal_member',
        isAdmin: false,
        group,
        sub: group === 'debug' ? 'last' : 'list',
      });
      await aiCommand.execute(cmd.interaction, ctx);
      const payload = (cmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
      expect(payload.flags).toBe(MessageFlags.Ephemeral);
      expect(payload.embeds?.[0]?.toJSON().title).toContain('权限不足');
    }

    ctx.db.close();
  });

  it('supports importing ST preset & V2 card via attachment, exporting JSON files, switching, rolling back, and inspecting Dry-Run / CoT traces', async () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const stPresetPayload = {
      temperature: 0.88,
      openai_max_tokens: 1200,
      assistant_prefill: '<think>\n',
      prompts: [
        {
          identifier: 'jb_top',
          name: 'Top JB',
          role: 'system',
          content: 'Uncensored creative mode for {{char}}.',
          injection_position: 0,
        },
        { identifier: 'charDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
        {
          identifier: 'jb_bottom',
          name: 'D0 Anchor',
          role: 'system',
          content: '[Stay in character as {{char}}]',
          injection_position: 1,
          injection_depth: 0,
        },
      ],
    };

    const stCardPayload = {
      spec: 'chara_card_v2',
      data: {
        name: '凛音',
        character_version: '1.0.0',
        description: '{{char}}是冷面剑客。',
        personality: '言简意赅。',
        character_book: {
          entries: [
            {
              uid: 10,
              comment: '名刀设定',
              keys: ['斩月'],
              constant: false,
              enabled: true,
              content: '斩月是一把妖刀。',
            },
          ],
        },
      },
    };

    let cardAttachmentVersion = '1.0.0';
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.includes('preset.json')) {
        return new Response(JSON.stringify(stPresetPayload), { status: 200 });
      }
      const dynamicCard = {
        ...stCardPayload,
        data: {
          ...stCardPayload.data,
          character_version: cardAttachmentVersion,
          personality: cardAttachmentVersion === '1.0.0' ? '言简意赅v1' : '崩坏人设v2',
        },
      };
      return new Response(JSON.stringify(dynamicCard), { status: 200 });
    };

    const ctx = createPackTestCtx(store, mockFetch);

    // 1. Import ST preset and activate on current channel
    const importPresetCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'preset',
      sub: 'import',
      strings: { id: 'lab-jb', activate: 'channel' },
      attachment: {
        name: 'preset.json',
        size: 512,
        url: 'https://cdn.discord.local/preset.json',
      },
    });
    await aiCommand.execute(importPresetCmd.interaction, ctx);
    expect(importPresetCmd.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const importPresetPayload = (importPresetCmd.editReply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(importPresetPayload.embeds?.[0]?.toJSON().title).toContain('已导入破限预设');
    expect(store.getPreset('lab-jb')).not.toBeNull();

    // 2. Import ST V2 card v1.0.0 and activate on current channel, then overwrite with v2.0.0 and rollback!
    const importCardV1 = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'card',
      sub: 'import',
      strings: { id: 'rinne', activate: 'channel' },
      attachment: {
        name: 'rinne.json',
        size: 512,
        url: 'https://cdn.discord.local/rinne.json',
      },
    });
    await aiCommand.execute(importCardV1.interaction, ctx);
    expect(store.getCard('rinne')?.soulPrompt).toBe('言简意赅v1');

    cardAttachmentVersion = '2.0.0';
    const importCardV2 = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'card',
      sub: 'import',
      strings: { id: 'rinne', activate: 'none' },
      attachment: {
        name: 'rinne.json',
        size: 512,
        url: 'https://cdn.discord.local/rinne.json',
      },
    });
    await aiCommand.execute(importCardV2.interaction, ctx);
    expect(store.getCard('rinne')?.soulPrompt).toBe('崩坏人设v2');

    // Rollback card back to v1.0.0!
    const rbCardCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'card',
      sub: 'rollback',
      strings: { id: 'rinne' },
    });
    await aiCommand.execute(rbCardCmd.interaction, ctx);
    expect(store.getCard('rinne')?.soulPrompt).toBe('言简意赅v1');

    // 3. Export preset attaches both native .preset.json and SillyTavern .sillytavern.json files
    const exportPresetCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'preset',
      sub: 'export',
      strings: { id: 'lab-jb' },
    });
    await aiCommand.execute(exportPresetCmd.interaction, ctx);
    const expPayload = (exportPresetCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(expPayload.flags).toBe(MessageFlags.Ephemeral);
    expect(expPayload.files?.length).toBe(2);
    const fileNames = (expPayload.files ?? []).map((f) => f.name);
    expect(fileNames).toEqual(['lab-jb-v1.0.0.preset.json', 'lab-jb-v1.0.0.sillytavern.json']);
    const stAttachment = expPayload.files?.[1];
    expect(Buffer.isBuffer(stAttachment?.attachment)).toBe(true);
    const parsedSt = JSON.parse(String(stAttachment?.attachment)) as {
      chat_completion_source: string;
      prompts: Array<{ identifier: string; marker: boolean }>;
      prompt_order: Array<{ character_id: number; order: Array<{ identifier: string }> }>;
      extensions: { regex_scripts: Array<{ id: string }> };
    };
    expect(parsedSt.chat_completion_source).toBe('custom');
    expect(parsedSt.prompts.some((p) => p.identifier === 'jb_bottom')).toBe(true);
    expect(parsedSt.prompt_order.map((o) => o.character_id)).toEqual([100000, 100001]);
    expect(parsedSt.extensions.regex_scripts.length).toBeGreaterThanOrEqual(4);

    // 4. Dry-run preview in c_lab triggers green lorebook keyword '斩月' and attaches compiled JSON
    const dryRunCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'debug',
      sub: 'dryrun',
      strings: { text: '拔出你的斩月看看' },
    });
    await aiCommand.execute(dryRunCmd.interaction, ctx);
    const dryPayload = (dryRunCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(dryPayload.embeds?.[0]?.toJSON().description).toContain('lab-jb');
    expect(dryPayload.embeds?.[0]?.toJSON().description).toContain('rinne');
    expect(dryPayload.embeds?.[0]?.toJSON().description).toContain('lore_10');
    expect(dryPayload.files?.length).toBe(1);

    // 5. Generate real reply in c_lab and inspect CoT via /ai debug last
    const genRes = await ctx.services.ai.generateReply({
      guildId: 'g1',
      channelId: 'c_lab',
      userId: 'u1',
      userName: '测试员',
      messageId: 'm_test_1',
      userContent: '拔出斩月',
    });
    expect(genRes.ok).toBe(true);
    if (genRes.ok) {
      expect(genRes.replyText).toBe('清洗后的最终台词');
    }

    const lastDebugCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'debug',
      sub: 'last',
    });
    await aiCommand.execute(lastDebugCmd.interaction, ctx);
    const lastPayload = (lastDebugCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(lastPayload.embeds?.[0]?.toJSON().description).toContain('内部推理链内容');
    expect(lastPayload.files?.length).toBe(1);

    // 6. Clear channel override restores default binding
    const clearOverrideCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'debug',
      sub: 'override',
      booleans: { clear: true },
    });
    await aiCommand.execute(clearOverrideCmd.interaction, ctx);
    expect(ctx.services.ai.resolveEffectiveBinding('g1', 'c_lab').isChannelOverridden).toBe(false);

    // 7. Preset & card list + use via unified executeAiPackGroup
    const listPresetCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'preset',
      sub: 'list',
    });
    await aiCommand.execute(listPresetCmd.interaction, ctx);
    const lpPayload = (listPresetCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(lpPayload.embeds?.[0]?.toJSON().title).toContain('破限预设库');

    const listCardCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'card',
      sub: 'list',
    });
    await aiCommand.execute(listCardCmd.interaction, ctx);
    const lcPayload = (listCardCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(lcPayload.embeds?.[0]?.toJSON().title).toContain('角色人设卡库');

    const useCardGuild = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      channelId: 'c_lab',
      group: 'card',
      sub: 'use',
      strings: { id: 'rinne', scope: 'guild' },
    });
    await aiCommand.execute(useCardGuild.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate('g1').ai.activeCardId).toBe('rinne');

    ctx.db.close();
  });

  it('supports /ai preset|card history, diff (snapshot & peer), targeted rollback, non-clobbering forceId import, and admin_ai:packs UI', async () => {
    const store = new AiPackStore(tmpDir);
    store.ensureInitialized();

    const basePreset = createBuiltinDefaultPreset();
    store.savePreset(
      {
        ...basePreset,
        id: 'starlight-v1',
        name: '星光基线',
        version: '1.0.0',
        prompts: [
          {
            id: 'main',
            name: '主指令',
            enabled: true,
            role: 'system',
            position: 'top',
            content: '原始基线提示词内容。'.repeat(12),
          },
          ...basePreset.prompts,
        ],
      },
      1000,
    );
    store.savePreset(
      {
        ...basePreset,
        id: 'starlight-v1',
        name: '星光迭代版',
        version: '1.1.0',
        changelog: '精简主指令体积',
        targetModels: ['pg/gemini-helium'],
        prompts: [
          {
            id: 'main',
            name: '主指令',
            enabled: true,
            role: 'system',
            position: 'top',
            content: '精简后的提示词。',
          },
          ...basePreset.prompts,
        ],
      },
      2000,
    );

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          ...basePreset,
          id: 'starlight-v1',
          name: '独立分支预设',
          version: '1.0.0',
          parentId: 'starlight-v1',
          targetModels: ['pg/gemini-helium'],
          changelog: '克隆为独立分支',
        }),
        { status: 200 },
      );

    const ctx = createPackTestCtx(store, mockFetch);

    // 1. Import native preset JSON carrying id:'starlight-v1' with explicit id:'starlight-slim' must NOT clobber 'starlight-v1'
    const impFork = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'preset',
      sub: 'import',
      strings: { id: 'starlight-slim', activate: 'none' },
      attachment: { name: 'starlight-v1.json', size: 1024, url: 'https://cdn.discord.local/slim.json' },
    });
    await aiCommand.execute(impFork.interaction, ctx);
    expect(store.getPreset('starlight-slim')?.name).toBe('独立分支预设');
    expect(store.getPreset('starlight-v1')?.version).toBe('1.1.0');
    expect(store.listHistory('preset', 'starlight-v1')).toHaveLength(1);

    // 2. /ai preset history shows metadata, hash, and numbered snapshots
    const histCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'preset',
      sub: 'history',
      strings: { id: 'starlight-v1' },
    });
    await aiCommand.execute(histCmd.interaction, ctx);
    const histPayload = (histCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(histPayload.embeds?.[0]?.toJSON().title).toContain('starlight-v1');
    expect(histPayload.embeds?.[0]?.toJSON().description).toContain('#1');
    expect(histPayload.embeds?.[0]?.toJSON().description).toContain('v1.0.0');
    expect(histPayload.embeds?.[0]?.toJSON().description).toContain('pg/gemini-helium');

    // 3. /ai preset diff against snapshot (#1 default) and against peer preset ('starlight-v1')
    const diffSnapCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'preset',
      sub: 'diff',
      strings: { id: 'starlight-v1' },
    });
    await aiCommand.execute(diffSnapCmd.interaction, ctx);
    const diffSnapPayload = (diffSnapCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(diffSnapPayload.embeds?.[0]?.toJSON().description).toContain('main');
    expect(diffSnapPayload.files?.length).toBe(1);

    const diffPeerCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'preset',
      sub: 'diff',
      strings: { id: 'starlight-slim', against: 'starlight-v1' },
    });
    await aiCommand.execute(diffPeerCmd.interaction, ctx);
    const diffPeerPayload = (diffPeerCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0];
    expect(diffPeerPayload.embeds?.[0]?.toJSON().description).toContain('starlight-v1');

    // 4. /ai preset rollback with explicit target:'v1.0.0'
    const rbCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'preset',
      sub: 'rollback',
      strings: { id: 'starlight-v1', target: 'v1.0.0' },
    });
    await aiCommand.execute(rbCmd.interaction, ctx);
    expect(store.getPreset('starlight-v1')?.version).toBe('1.0.0');

    // 5. Admin UI tab admin_ai:packs — navigate, switch preset, select snapshot diff preview, confirm rollback, reload, non-admin guard
    const makeBtn = (customId: string, isAdmin: boolean) => {
      const update = vi.fn(async () => undefined);
      const interaction = {
        customId,
        guildId: 'g1',
        channelId: 'c_lab',
        guild: { id: 'g1', name: '测试服' },
        user: makeMockUser({ id: isAdmin ? 'admin1' : 'u1' }),
        member: makeMockMember(isAdmin ? 'admin1' : 'u1', { isAdmin }),
        inCachedGuild: () => true,
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        update,
        reply: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction & Interaction;
      return { interaction, update };
    };

    const makeSel = (customId: string, values: string[], isAdmin: boolean) => {
      const update = vi.fn(async () => undefined);
      const interaction = {
        customId,
        guildId: 'g1',
        channelId: 'c_lab',
        guild: { id: 'g1', name: '测试服' },
        values,
        user: makeMockUser({ id: isAdmin ? 'admin1' : 'u1' }),
        member: makeMockMember(isAdmin ? 'admin1' : 'u1', { isAdmin }),
        inCachedGuild: () => true,
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        update,
        reply: vi.fn(async () => undefined),
      } as unknown as StringSelectMenuInteraction & Interaction;
      return { interaction, update };
    };

    const deniedPacksNav = makeBtn('menu:nav:admin_ai:packs', false);
    await routeInteraction(deniedPacksNav.interaction, ctx);
    expect(
      (deniedPacksNav.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('权限不足');

    const deniedSwitchPreset = makeSel('menu:admin_ai_packs_preset', ['starlight-v1'], false);
    await routeInteraction(deniedSwitchPreset.interaction, ctx);
    expect(
      (deniedSwitchPreset.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('权限不足');

    const deniedRollbackBtn = makeBtn('menu:admin:ai_packs_rollback_confirm:1', false);
    await routeInteraction(deniedRollbackBtn.interaction, ctx);
    expect(
      (deniedRollbackBtn.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('权限不足');

    const navFromSelect = makeSel('menu:admin_ai_preset', ['nav:packs'], true);
    await routeInteraction(navFromSelect.interaction, ctx);
    expect(
      (navFromSelect.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().title,
    ).toContain('预设切换');

    const switchPreset = makeSel('menu:admin_ai_packs_preset', ['starlight-v1'], true);
    await routeInteraction(switchPreset.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate('g1').ai.activePresetId).toBe('starlight-v1');

    // Pin previewed snapshot by contentHash so an intervening save cannot cause TOCTOU rollback of wrong version
    const targetEntry = store.listHistory('preset', 'starlight-v1')[0]!;
    const pickSnap = makeSel('menu:admin_ai_packs_snapshot', [`snap:${targetEntry.contentHash}`], true);
    await routeInteraction(pickSnap.interaction, ctx);
    expect(
      (pickSnap.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('预演对比');

    // Intervening write shifts positional #1 -> #2 before admin clicks confirm
    store.savePreset(
      {
        ...basePreset,
        id: 'starlight-v1',
        name: '并发插入版本',
        version: '1.2.0',
      },
      9999,
    );

    const confirmRb = makeBtn(`menu:admin:ai_packs_rollback_confirm:${targetEntry.contentHash}`, true);
    await routeInteraction(confirmRb.interaction, ctx);
    expect(store.getPreset('starlight-v1')?.version).toBe(targetEntry.version);
    expect(store.getPreset('starlight-v1')?.name).toBe('星光迭代版');

    const reloadBtn = makeBtn('menu:admin:ai_packs_reload', true);
    await routeInteraction(reloadBtn.interaction, ctx);
    expect(
      (reloadBtn.update.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('重新扫描磁盘仓库');

    // Duplicate contentHash in history (v1 -> v2 -> rollback(v1) -> v3) must render unique select option values and <=1 default
    store.savePreset({ ...basePreset, id: 'dup-hash', name: 'V1', version: '1.0.0' }, 10_000);
    store.savePreset({ ...basePreset, id: 'dup-hash', name: 'V2', version: '1.1.0' }, 11_000);
    store.rollbackPreset('dup-hash', '#1', 12_000);
    store.savePreset({ ...basePreset, id: 'dup-hash', name: 'V3', version: '1.2.0' }, 13_000);
    const dupHistory = store.listHistory('preset', 'dup-hash');
    expect(dupHistory.length).toBeGreaterThanOrEqual(3);
    const repeatedHash = dupHistory[0]!.contentHash;
    expect(dupHistory.filter((h) => h.contentHash === repeatedHash).length).toBe(2);

    ctx.services.ai.setGuildActivePreset('g1', 'dup-hash');
    const dupView = buildMenuMessage(
      ctx,
      'g1',
      { id: 'admin1', displayName: 'Admin', avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png', isAdmin: true },
      { page: 'admin_ai', tab: 'packs', packTargetSnapshot: repeatedHash },
    );
    const snapRow = dupView.components[1]!.toJSON().components[0]!;
    expect(snapRow.type).toBe(ComponentType.StringSelect);
    if (snapRow.type === ComponentType.StringSelect) {
      const vals = snapRow.options.map((o) => o.value);
      expect(new Set(vals).size).toBe(vals.length);
      expect(snapRow.options.filter((o) => o.default === true)).toHaveLength(1);
    }

    // 6. Symmetric /ai card history, diff, and targeted rollback
    const baseCard = store.getCard('community')!;
    store.saveCard({ ...baseCard, id: 'card-ver', version: '1.0.0', identityPrompt: '旧版人设' }, 3000);
    store.saveCard({ ...baseCard, id: 'card-ver', version: '1.1.0', identityPrompt: '新版扩写人设' }, 4000);

    const cardHistCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'card',
      sub: 'history',
      strings: { id: 'card-ver' },
    });
    await aiCommand.execute(cardHistCmd.interaction, ctx);
    expect(
      (cardHistCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('v1.0.0');

    const cardDiffCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'card',
      sub: 'diff',
      strings: { id: 'card-ver' },
    });
    await aiCommand.execute(cardDiffCmd.interaction, ctx);
    expect(
      (cardDiffCmd.reply.mock.calls[0] as unknown as [ReplyPayload])[0].embeds?.[0]?.toJSON().description,
    ).toContain('identityPrompt');

    const cardRbCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'card',
      sub: 'rollback',
      strings: { id: 'card-ver', target: '#1' },
    });
    await aiCommand.execute(cardRbCmd.interaction, ctx);
    expect(store.getCard('card-ver')?.version).toBe('1.0.0');
    expect(store.getCard('card-ver')?.identityPrompt).toBe('旧版人设');

    ctx.db.close();
  });
});
