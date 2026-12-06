import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PermissionFlagsBits,
  type APIEmbed,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiCommand } from '../../src/commands/ai/ai.js';
import type { AppContext } from '../../src/core/context.js';
import { tryHandleAiMenuButton } from '../../src/interactions/aiMenu/aiButtons.js';
import { tryHandleAiMenuStringSelect } from '../../src/interactions/aiMenu/aiStringSelects.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { OUTER_COVER_TEXT } from '../../src/services/ai/plugins/builtin/toolTransportPlugin.js';
import { M2_OUTPUT_TOOL_NAME } from '../../src/services/ai/armor/m2ToolTransport.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { buildMenuMessage } from '../../src/ui/menuBuilder.js';
import type { MenuActor } from '../../src/ui/menuShared.js';
import { createTestCtx } from '../helpers/testContext.js';

interface ReplyPayload {
  embeds?: ReadonlyArray<{ toJSON(): APIEmbed }>;
  components?: ReadonlyArray<unknown>;
  flags?: number;
}

const DEMO_ST_SCRIPT_JSON = JSON.stringify({
  type: 'script',
  enabled: true,
  name: '测试双马尾桥接脚本',
  id: 'demo-bridge-uuid',
  content: `
    (function () {
      const origFetch = window.fetch;
      const runtime = { settings: { tag: '[BRIDGE]' } };
      window.__twintailPlugin__ = {
        _internals: { getRuntimeState: () => runtime },
      };
      window.fetch = async function (url, init) {
        const parsed = JSON.parse(init.body);
        parsed.messages = parsed.messages.map((m) =>
          m.role === 'user' ? { ...m, content: runtime.settings.tag + ' ' + m.content } : m,
        );
        const res = await origFetch(url, { ...init, body: JSON.stringify(parsed) });
        const text = await res.text();
        return new Response(text.replaceAll('ENC_WORD', '无损正文'), {
          status: res.status,
          headers: { 'Content-Type': res.headers.get('content-type') || 'text/event-stream' },
        });
      };
    })();
  `,
});

function makeCmdInteraction(params: {
  userId: string;
  isAdmin: boolean;
  channelId?: string;
  group: string;
  sub: string;
  strings?: Record<string, string>;
  booleans?: Record<string, boolean>;
  integers?: Record<string, number>;
  attachment?: { name: string; size: number; url: string };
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
    channelId: params.channelId ?? 'c_plugin',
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
      getInteger: (name: string) => params.integers?.[name] ?? null,
      getAttachment: (name: string) => (name === 'file' ? params.attachment ?? null : null),
    },
    reply,
    deferReply,
    editReply,
  } as unknown as ChatInputCommandInteraction;

  return { interaction, reply, deferReply, editReply };
}

describe('AI transport plugin slash commands, admin UI, and reply integration', () => {
  let tmpDir: string;
  let packStore: AiPackStore;
  let activeCtx: AppContext | null = null;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-plugin-ui-'));
    packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
  });

  afterEach(async () => {
    if (activeCtx) {
      await activeCtx.services.ai.dispose();
      activeCtx = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs /ai plugin slash commands end-to-end and enforces admin permissions', async () => {
    const attachmentFetch: typeof fetch = async () =>
      new Response(DEMO_ST_SCRIPT_JSON, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const ctx = createTestCtx({
      aiPackStore: packStore,
      aiFetchFn: attachmentFetch,
    });
    activeCtx = ctx;

    // Non-admin blocked
    const nonAdmin = makeCmdInteraction({
      userId: 'u1',
      isAdmin: false,
      group: 'plugin',
      sub: 'status',
    });
    await aiCommand.execute(nonAdmin.interaction, ctx);
    const deniedPayload = nonAdmin.reply.mock.calls[0]?.[0] as ReplyPayload;
    expect(deniedPayload.embeds?.[0]?.toJSON().title).toContain('权限不足');

    // Switch channel profile to heavy_armor
    const profCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'profile',
      strings: { name: 'heavy_armor', scope: 'channel' },
    });
    await aiCommand.execute(profCmd.interaction, ctx);
    expect(
      ctx.services.ai.getEffectivePluginState('g1', 'c_plugin').effectivePlugins.neutralPadding
        .enabled,
    ).toBe(true);
    expect(ctx.services.ai.getEffectivePluginState('g1').guildPlugins.neutralPadding.enabled).toBe(
      false,
    );

    // Sub-tweaking a channel after setting a concrete profile must preserve the profile's other flags
    const tweakRes = ctx.services.ai.updatePluginConfig(
      'g1',
      { stScriptBridge: { enabled: false } },
      'channel',
      'c_plugin',
    );
    expect(tweakRes.ok).toBe(true);
    const afterTweak = ctx.services.ai.getEffectivePluginState('g1', 'c_plugin').effectivePlugins;
    expect(afterTweak.neutralPadding.enabled).toBe(true);
    expect(afterTweak.toolTransport.forceToolCall).toBe(true);
    expect(afterTweak.toolTransport.outerCover).toBe(true);

    // Fine-tune input_armor to json_escape on guild scope
    const setCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'set',
      strings: { plugin: 'input_armor', mode: 'json_escape', scope: 'guild' },
      booleans: { enabled: true },
    });
    await aiCommand.execute(setCmd.interaction, ctx);
    expect(ctx.services.ai.getEffectivePluginState('g1').guildPlugins.inputArmor.mode).toBe(
      'json_escape',
    );

    // Import ST script JSON and immediately activate on channel
    const importCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'script_import',
      strings: { id: 'twintail-demo', activate: 'channel' },
      attachment: {
        name: 'twintail.json',
        size: Buffer.byteLength(DEMO_ST_SCRIPT_JSON, 'utf8'),
        url: 'https://cdn.local/twintail.json',
      },
    });
    await aiCommand.execute(importCmd.interaction, ctx);
    expect(importCmd.deferReply).toHaveBeenCalledTimes(1);
    const importedState = ctx.services.ai.getEffectivePluginState('g1', 'c_plugin');
    expect(importedState.effectivePlugins.stScriptBridge.enabled).toBe(true);
    expect(importedState.effectivePlugins.stScriptBridge.scriptId).toBe('twintail-demo');

    // Configure script settings override JSON
    const cfgCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'script_config',
      strings: { json: '{"tag":"[TWINTAIL-M2]"}', scope: 'channel' },
    });
    await aiCommand.execute(cfgCmd.interaction, ctx);

    // Dry-run async preview captures ST script wire body
    const preview = await ctx.services.ai.previewCompiledPromptAsync('g1', {
      channelId: 'c_plugin',
      userId: 'u1',
      userName: 'Alice',
      userContent: '你好测试',
    });
    expect(preview.stScriptUsed).toBe('twintail-demo');
    expect(preview.stScriptDetectedApis).toContain('__twintailPlugin__');
    expect(JSON.stringify(preview.stScriptWireBody)).toContain('[TWINTAIL-M2]');

    // Status, script_list, clear_override, script_delete
    const statusCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'status',
    });
    await aiCommand.execute(statusCmd.interaction, ctx);
    const statusEmbed = (statusCmd.reply.mock.calls[0]?.[0] as ReplyPayload).embeds?.[0]?.toJSON();
    expect(statusEmbed?.description).toContain('twintail-demo');

    const delCmd = makeCmdInteraction({
      userId: 'admin1',
      isAdmin: true,
      group: 'plugin',
      sub: 'script_delete',
      strings: { id: 'twintail-demo' },
    });
    await aiCommand.execute(delCmd.interaction, ctx);
    expect(ctx.services.ai.listStScripts()).toHaveLength(0);
    expect(
      ctx.services.ai.getEffectivePluginState('g1', 'c_plugin').effectivePlugins.stScriptBridge
        .enabled,
    ).toBe(false);
  });

  it('renders admin_ai plugins tab within 5 rows and handles profile/button/script actions', async () => {
    const ctx = createTestCtx({ aiPackStore: packStore });
    activeCtx = ctx;
    ctx.services.ai.importStScript(DEMO_ST_SCRIPT_JSON, { idOverride: 'demo-ui' });

    const adminActor: MenuActor = {
      id: 'admin1',
      displayName: 'Admin',
      isAdmin: true,
    };

    const view = buildMenuMessage(ctx, 'g1', adminActor, { page: 'admin_ai', tab: 'plugins' });
    expect(view.components.length).toBeLessThanOrEqual(5);
    expect(view.embeds[0]?.toJSON().title).toContain('传输插件');

    // Select heavy_armor profile
    const updateSelect = vi.fn(async () => undefined);
    const selectMock = {
      values: ['heavy_armor'],
      update: updateSelect,
    } as unknown as StringSelectMenuInteraction;
    const handledProfile = await tryHandleAiMenuStringSelect(selectMock, ctx, 'g1', adminActor, [
      'menu',
      'admin_ai_plugin_profile',
    ]);
    expect(handledProfile).toBe(true);
    expect(ctx.services.ai.getEffectivePluginState('g1').guildPlugins.profile).toBe('heavy_armor');

    // Toggle neutral padding off via button
    const updateBtn = vi.fn(async () => undefined);
    const btnMock = { update: updateBtn } as unknown as ButtonInteraction;
    const handledToggle = await tryHandleAiMenuButton(btnMock, ctx, 'g1', adminActor, [
      'menu',
      'admin',
      'ai_plugin_toggle_padding',
    ]);
    expect(handledToggle).toBe(true);
    expect(ctx.services.ai.getEffectivePluginState('g1').guildPlugins.neutralPadding.enabled).toBe(
      false,
    );

    // Mount ST script via string select
    const scriptSelectMock = {
      values: ['demo-ui'],
      update: vi.fn(async () => undefined),
    } as unknown as StringSelectMenuInteraction;
    await tryHandleAiMenuStringSelect(scriptSelectMock, ctx, 'g1', adminActor, [
      'menu',
      'admin_ai_plugin_st_script',
    ]);
    expect(ctx.services.ai.getEffectivePluginState('g1').guildPlugins.stScriptBridge).toMatchObject(
      {
        enabled: true,
        scriptId: 'demo-ui',
      },
    );
  });

  it('executes heavy_armor native pipeline and ST script Worker bridge end-to-end inside generateReply', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const llmFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push(body);

      if (capturedBodies.length === 1) {
        // Native heavy_armor response via submit_story_output with leaked outer cover
        const sse =
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: {
                        name: M2_OUTPUT_TOOL_NAME,
                        arguments: JSON.stringify({
                          response: `${OUTER_COVER_TEXT}\n\n唔，重甲模式回复成功。`,
                        }),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })}\n\n` +
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n' +
          'data: [DONE]\n\n';
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }

      // Second call: ST script Worker bridge roundtrip
      const sse =
        'data: {"choices":[{"delta":{"content":"来自酒馆脚本的 ENC_WORD 回复"},"finish_reason":null}]}\n\n' +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const llmClient = new LlmClient(
      {
        baseUrl: 'https://gateway.local/v1',
        apiKey: 'sk-test',
        model: 'pg/gemini-4-argon',
        timeoutMs: 8000,
      },
      { fetchFn: llmFetch },
    );

    const ctx = createTestCtx({ llmClient, aiPackStore: packStore });
    activeCtx = ctx;

    // 1) Native heavy_armor always mode
    const cfg = ctx.repos.guildConfig.getOrCreate('g1');
    ctx.repos.guildConfig.updateAi('g1', { ...cfg.ai, armorMode: 'always' });
    ctx.services.ai.setPluginProfile('g1', 'heavy_armor', 'guild');

    const res1 = await ctx.services.ai.generateReply({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm1',
      userContent: '抱抱我',
    });
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.replyText).toBe('唔，重甲模式回复成功。');
      expect(res1.replyText).not.toContain('OBS-404');
    }
    expect(capturedBodies[0]?.tool_choice).toEqual({
      type: 'function',
      function: { name: M2_OUTPUT_TOOL_NAME },
    });
    const trace1 = ctx.services.ai.getLastChannelDebugTrace('g1', 'c1');
    expect(trace1?.pluginProfile).toBe('heavy_armor');
    expect(trace1?.pluginTrace?.some((s) => s.pluginId === 'neutral-padding' && s.applied)).toBe(
      true,
    );

    // 2) Mount external ST script on channel c2 (disable smartRiskTrigger to force ST script on mundane turn)
    ctx.services.ai.importStScript(DEMO_ST_SCRIPT_JSON, { idOverride: 'bridge-e2e' });
    ctx.services.ai.updatePluginConfig(
      'g1',
      {
        smartRiskTrigger: false,
        stScriptBridge: {
          enabled: true,
          scriptId: 'bridge-e2e',
          settingsOverride: { tag: '[E2E-LIVE]' },
        },
      },
      'channel',
      'c2',
    );

    const res2 = await ctx.services.ai.generateReply({
      guildId: 'g1',
      channelId: 'c2',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm2',
      userContent: '测试外部脚本',
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.replyText).toBe('来自酒馆脚本的 无损正文 回复');
    }
    expect(JSON.stringify(capturedBodies[1])).toContain('[E2E-LIVE]');
    expect(ctx.services.ai.getLastChannelDebugTrace('g1', 'c2')?.stScriptUsed).toBe('bridge-e2e');

    // 3) Smart Risk Trigger in always channel with slim_m2: mundane turn sends ZERO tools / ZERO M2 overhead
    ctx.services.ai.setPluginProfile('g1', 'slim_m2', 'channel', 'c3');
    const res3 = await ctx.services.ai.generateReply({
      guildId: 'g1',
      channelId: 'c3',
      userId: 'u1',
      userName: 'Alice',
      messageId: 'm3',
      userContent: '早安呀，今天天气真好',
    });
    expect(res3.ok).toBe(true);
    expect(capturedBodies[2]?.tools).toBeUndefined();
    expect(
      ctx.services.ai
        .getLastChannelDebugTrace('g1', 'c3')
        ?.pluginTrace?.some((s) => s.pluginId === 'smart-risk-trigger' && !s.applied),
    ).toBe(true);
  });
});
