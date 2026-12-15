import fs from 'node:fs';
import path from 'node:path';
import {
  ComponentType,
  type APIActionRowComponent,
  type APIEmbed,
  type APIMessageActionRowComponent,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type Interaction,
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultGuildConfig,
  DEFAULT_AI_CONFIG,
  DEFAULT_AI_WEB_SEARCH_CONFIG,
  resolveEffectiveWebSearchEnabled,
  sanitizeAiWebSearchConfig,
} from '../../src/config/defaults.js';
import {
  DEFAULT_SEARCH_MAX_FETCH_PAGES,
  DEFAULT_SEARCH_MAX_RESULTS,
  DEFAULT_SEARCH_ROUTER_MODEL,
  DEFAULT_SEARCH_TIMEOUT_MS,
  parseEnv,
  type SearchEnvConfig,
} from '../../src/config/env.js';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { routeInteraction } from '../../src/interactions/router.js';
import { buildMenuMessage } from '../../src/ui/menuBuilder.js';
import type { MenuActor } from '../../src/ui/menuShared.js';
import { createTestCtx, makeMockMember, makeMockUser } from '../helpers/testContext.js';

const GUILD_ID = '900000000000000011';
const CHAN_GENERAL = '910000000000000011';
const CHAN_TECH = '910000000000000012';
const CHAN_WENAI = '910000000000000013';
const CHAN_BLOCKED = '910000000000000014';
const ADMIN_USER_ID = '200000000000000099';
const HUMAN_USER_ID = '200000000000000011';

interface MockPayload {
  embeds?: ReadonlyArray<{ toJSON(): APIEmbed }>;
  components?: ReadonlyArray<{
    toJSON(): APIActionRowComponent<APIMessageActionRowComponent>;
  }>;
}

const ADMIN_ACTOR: MenuActor = {
  id: ADMIN_USER_ID,
  displayName: 'Admin',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
  isAdmin: true,
  isSuperAdmin: true,
};

function getEmbedDesc(payload: MockPayload | undefined): string {
  return payload?.embeds?.[0]?.toJSON().description ?? '';
}

function getEmbedTitle(payload: MockPayload | undefined): string {
  return payload?.embeds?.[0]?.toJSON().title ?? '';
}

function assertDiscordLimits(payload: MockPayload, label: string): void {
  const embeds = payload.embeds ?? [];
  const components = payload.components ?? [];
  expect(embeds.length, `${label}: embeds`).toBeGreaterThanOrEqual(1);
  expect(components.length, `${label}: action rows <= 5`).toBeLessThanOrEqual(5);

  const seenIds = new Set<string>();
  for (const rowBuilder of components) {
    const row = rowBuilder.toJSON();
    expect(row.components.length, `${label}: row children 1..5`).toBeGreaterThanOrEqual(1);
    expect(row.components.length, `${label}: row children <= 5`).toBeLessThanOrEqual(5);
    for (const comp of row.components) {
      if ('custom_id' in comp && comp.custom_id !== undefined) {
        expect(comp.custom_id.length, `${label}: custom_id <= 100`).toBeLessThanOrEqual(100);
        expect(seenIds.has(comp.custom_id), `${label}: unique ${comp.custom_id}`).toBe(false);
        seenIds.add(comp.custom_id);
      }
      if (comp.type === ComponentType.Button && comp.label !== undefined) {
        expect(comp.label.length, `${label}: button label <= 80`).toBeLessThanOrEqual(80);
      }
      if (
        comp.type === ComponentType.ChannelSelect ||
        comp.type === ComponentType.StringSelect ||
        comp.type === ComponentType.UserSelect ||
        comp.type === ComponentType.RoleSelect
      ) {
        expect(row.components.length, `${label}: select alone in row`).toBe(1);
      }
    }
  }
}

function makeButtonInteraction(opts: { customId: string; isAdmin: boolean }) {
  const userId = opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID;
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);
  const mock = {
    customId: opts.customId,
    guildId: GUILD_ID,
    channelId: CHAN_GENERAL,
    guild: { id: GUILD_ID, name: '测试服务器', channels: { cache: new Map() } },
    client: { user: { id: '100000000000000001' } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin }),
    replied: false,
    deferred: false,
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
    reply,
  };
  return {
    interaction: mock as unknown as ButtonInteraction & Interaction,
    update,
    reply,
  };
}

function makeChannelSelectInteraction(opts: {
  customId: string;
  values: string[];
  isAdmin: boolean;
}) {
  const userId = opts.isAdmin ? ADMIN_USER_ID : HUMAN_USER_ID;
  const update = vi.fn(async (_payload: MockPayload) => undefined);
  const reply = vi.fn(async (_payload: MockPayload) => undefined);
  const mock = {
    customId: opts.customId,
    values: opts.values,
    guildId: GUILD_ID,
    channelId: CHAN_GENERAL,
    guild: { id: GUILD_ID, name: '测试服务器' },
    client: { user: { id: '100000000000000001' } },
    user: makeMockUser({ id: userId }),
    member: makeMockMember(userId, { isAdmin: opts.isAdmin }),
    replied: false,
    deferred: false,
    inCachedGuild: () => true,
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isRoleSelectMenu: () => false,
    isChannelSelectMenu: () => true,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update,
    reply,
  };
  return {
    interaction: mock as unknown as ChannelSelectMenuInteraction & Interaction,
    update,
    reply,
  };
}

describe('Web Search env config parsing (.env & .env.example)', () => {
  const baseEnv = {
    DISCORD_TOKEN: 'tok-test',
    DISCORD_CLIENT_ID: '123456789012345678',
  };

  it('omits env.search when neither SEARCH_ENABLED nor SEARCH_BASE_URL is set', () => {
    expect(parseEnv(baseEnv).search).toBeUndefined();
    expect(
      parseEnv({
        ...baseEnv,
        SEARCH_ROUTER_MODEL: 'custom/router',
        SEARCH_TIMEOUT_MS: '8000',
        SEARCH_MAX_RESULTS: '8',
        SEARCH_MAX_FETCH_PAGES: '3',
      }).search,
    ).toBeUndefined();
  });

  it('defaults enabled=true when SEARCH_BASE_URL is set and SEARCH_ENABLED is omitted, trimming trailing slashes', () => {
    const parsed = parseEnv({
      ...baseEnv,
      SEARCH_BASE_URL: '  http://127.0.0.1:18766///  ',
    });

    expect(parsed.search).toEqual({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: DEFAULT_SEARCH_ROUTER_MODEL,
      timeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
      maxResults: DEFAULT_SEARCH_MAX_RESULTS,
      maxFetchPages: DEFAULT_SEARCH_MAX_FETCH_PAGES,
    });
  });

  it('respects SEARCH_ENABLED=false even when SEARCH_BASE_URL is set, and handles enabled without URL', () => {
    for (const falsy of ['false', 'FALSE', '0', 'off', 'no']) {
      const disabled = parseEnv({
        ...baseEnv,
        SEARCH_ENABLED: falsy,
        SEARCH_BASE_URL: 'http://127.0.0.1:18766/',
      });
      expect(disabled.search).toEqual({
        enabled: false,
        baseUrl: 'http://127.0.0.1:18766',
        routerModel: 'paid/gemini-3.5-flash-lite',
        timeoutMs: 6000,
        maxResults: 6,
        maxFetchPages: 2,
      });
    }

    const enabledNoUrl = parseEnv({
      ...baseEnv,
      SEARCH_ENABLED: 'true',
    });
    expect(enabledNoUrl.search).toEqual({
      enabled: true,
      baseUrl: '',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6000,
      maxResults: 6,
      maxFetchPages: 2,
    });

    const disabledNoUrl = parseEnv({
      ...baseEnv,
      SEARCH_ENABLED: 'false',
    });
    expect(disabledNoUrl.search).toEqual({
      enabled: false,
      baseUrl: '',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6000,
      maxResults: 6,
      maxFetchPages: 2,
    });
  });

  it('bounds SEARCH_TIMEOUT_MS (2000..30000), SEARCH_MAX_RESULTS (1..12), SEARCH_MAX_FETCH_PAGES (0..4) and falls back on invalid values', () => {
    const high = parseEnv({
      ...baseEnv,
      SEARCH_BASE_URL: 'http://127.0.0.1:18766',
      SEARCH_ROUTER_MODEL: 'paid/custom-lite',
      SEARCH_TIMEOUT_MS: '999999',
      SEARCH_MAX_RESULTS: '99',
      SEARCH_MAX_FETCH_PAGES: '99',
    });
    expect(high.search).toEqual({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/custom-lite',
      timeoutMs: 30_000,
      maxResults: 12,
      maxFetchPages: 4,
    });

    const low = parseEnv({
      ...baseEnv,
      SEARCH_BASE_URL: 'http://127.0.0.1:18766',
      SEARCH_TIMEOUT_MS: '500',
      SEARCH_MAX_RESULTS: '0',
      SEARCH_MAX_FETCH_PAGES: '0',
    });
    expect(low.search).toEqual({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 2_000,
      maxResults: 1,
      maxFetchPages: 0,
    });

    const invalid = parseEnv({
      ...baseEnv,
      SEARCH_BASE_URL: 'http://127.0.0.1:18766',
      SEARCH_TIMEOUT_MS: 'abc',
      SEARCH_MAX_RESULTS: '-5',
      SEARCH_MAX_FETCH_PAGES: '1.5',
    });
    expect(invalid.search).toEqual({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6_000,
      maxResults: 6,
      maxFetchPages: 2,
    });
  });

  it('documents clean localhost web search defaults in .env.example', () => {
    const examplePath = path.resolve(process.cwd(), '.env.example');
    const content = fs.readFileSync(examplePath, 'utf8');
    expect(content).toContain('SEARCH_ENABLED=false');
    expect(content).toContain('SEARCH_BASE_URL=http://127.0.0.1:18766');
    expect(content).toContain('SEARCH_ROUTER_MODEL=paid/gemini-3.5-flash-lite');
    expect(content).toContain('SEARCH_TIMEOUT_MS=6000');
  });
});

describe('Guild AiWebSearchConfig sanitization, precedence, and SQLite persistence', () => {
  it('provides cloned defaults on DEFAULT_AI_CONFIG and createDefaultGuildConfig', () => {
    expect(DEFAULT_AI_WEB_SEARCH_CONFIG).toEqual({
      enabled: true,
      showSources: true,
      allowedChannelIds: [],
      ignoredChannelIds: [],
    });
    expect(DEFAULT_AI_CONFIG.webSearch).toEqual(DEFAULT_AI_WEB_SEARCH_CONFIG);

    const g1 = createDefaultGuildConfig('g1');
    const g2 = createDefaultGuildConfig('g2');
    g1.ai.webSearch.allowedChannelIds.push(CHAN_GENERAL);
    g1.ai.webSearch.ignoredChannelIds.push(CHAN_BLOCKED);

    expect(g2.ai.webSearch.allowedChannelIds).toEqual([]);
    expect(g2.ai.webSearch.ignoredChannelIds).toEqual([]);
    expect(DEFAULT_AI_CONFIG.webSearch.allowedChannelIds).toEqual([]);
    expect(DEFAULT_AI_WEB_SEARCH_CONFIG.ignoredChannelIds).toEqual([]);
  });

  it('sanitizes arbitrary stored webSearch payloads idempotently', () => {
    expect(sanitizeAiWebSearchConfig(null)).toEqual(DEFAULT_AI_WEB_SEARCH_CONFIG);
    expect(sanitizeAiWebSearchConfig('invalid')).toEqual(DEFAULT_AI_WEB_SEARCH_CONFIG);

    const cleaned = sanitizeAiWebSearchConfig({
      enabled: false,
      showSources: false,
      allowedChannelIds: [` ${CHAN_GENERAL} `, '', CHAN_GENERAL, 42, null, CHAN_TECH],
      ignoredChannelIds: [CHAN_BLOCKED, '   ', CHAN_BLOCKED],
    });
    expect(cleaned).toEqual({
      enabled: false,
      showSources: false,
      allowedChannelIds: [CHAN_GENERAL, CHAN_TECH],
      ignoredChannelIds: [CHAN_BLOCKED],
    });
    expect(sanitizeAiWebSearchConfig(cleaned)).toEqual(cleaned);

    const partial = sanitizeAiWebSearchConfig({ showSources: 'nope', enabled: false });
    expect(partial).toEqual({
      enabled: false,
      showSources: true,
      allowedChannelIds: [],
      ignoredChannelIds: [],
    });
  });

  it('enforces resolveEffectiveWebSearchEnabled precedence: channelOverride > guild enabled > selfie.autoChannelIds default-off > ignored > allowed', () => {
    const baseCfg = createDefaultGuildConfig(GUILD_ID).ai;
    baseCfg.selfie.autoChannelIds = [CHAN_WENAI];

    // Guild default enabled
    expect(resolveEffectiveWebSearchEnabled(baseCfg)).toBe(true);
    expect(resolveEffectiveWebSearchEnabled(baseCfg, CHAN_GENERAL)).toBe(true);

    // NSFW auto-selfie channel defaults to false even when guild webSearch.enabled is true
    expect(resolveEffectiveWebSearchEnabled(baseCfg, CHAN_WENAI)).toBe(false);

    // Even if auto-selfie channel is listed in allowedChannelIds, autoChannelIds still defaults false unless channelOverrides enables it
    const allowedWithWenai = {
      ...baseCfg,
      webSearch: {
        ...baseCfg.webSearch,
        allowedChannelIds: [CHAN_WENAI, CHAN_TECH],
      },
    };
    expect(resolveEffectiveWebSearchEnabled(allowedWithWenai, CHAN_WENAI)).toBe(false);
    expect(resolveEffectiveWebSearchEnabled(allowedWithWenai, CHAN_TECH)).toBe(true);
    expect(resolveEffectiveWebSearchEnabled(allowedWithWenai, CHAN_GENERAL)).toBe(false);

    // Explicit channelOverrides[CHAN_WENAI].webSearchEnabled = true overrides autoChannelIds default-off
    const wenaiForcedOn = {
      ...baseCfg,
      channelOverrides: {
        [CHAN_WENAI]: { webSearchEnabled: true },
      },
    };
    expect(resolveEffectiveWebSearchEnabled(wenaiForcedOn, CHAN_WENAI)).toBe(true);

    // Explicit channelOverrides[CHAN_WENAI].webSearchEnabled = null falls back to default-off
    const wenaiNullOverride = {
      ...baseCfg,
      channelOverrides: {
        [CHAN_WENAI]: { webSearchEnabled: null },
      },
    };
    expect(resolveEffectiveWebSearchEnabled(wenaiNullOverride, CHAN_WENAI)).toBe(false);

    // Explicit channelOverrides false disables normal channel
    const generalForcedOff = {
      ...baseCfg,
      channelOverrides: {
        [CHAN_GENERAL]: { webSearchEnabled: false },
      },
    };
    expect(resolveEffectiveWebSearchEnabled(generalForcedOff, CHAN_GENERAL)).toBe(false);

    // Guild webSearch.enabled = false blocks normal channels, but explicit channelOverride true still wins
    const guildOffWithOverride = {
      ...baseCfg,
      webSearch: { ...baseCfg.webSearch, enabled: false },
      channelOverrides: {
        [CHAN_TECH]: { webSearchEnabled: true },
      },
    };
    expect(resolveEffectiveWebSearchEnabled(guildOffWithOverride)).toBe(false);
    expect(resolveEffectiveWebSearchEnabled(guildOffWithOverride, CHAN_GENERAL)).toBe(false);
    expect(resolveEffectiveWebSearchEnabled(guildOffWithOverride, CHAN_TECH)).toBe(true);

    // ignoredChannelIds blocks channel even when also in allowedChannelIds, unless explicit channelOverride=true
    const ignoredAndAllowed = {
      ...baseCfg,
      webSearch: {
        ...baseCfg.webSearch,
        allowedChannelIds: [CHAN_BLOCKED, CHAN_GENERAL],
        ignoredChannelIds: [CHAN_BLOCKED],
      },
    };
    expect(resolveEffectiveWebSearchEnabled(ignoredAndAllowed, CHAN_BLOCKED)).toBe(false);
    expect(resolveEffectiveWebSearchEnabled(ignoredAndAllowed, CHAN_GENERAL)).toBe(true);
    expect(
      resolveEffectiveWebSearchEnabled(
        {
          ...ignoredAndAllowed,
          channelOverrides: { [CHAN_BLOCKED]: { webSearchEnabled: true } },
        },
        CHAN_BLOCKED,
      ),
    ).toBe(true);
  });

  it('hydrates legacy guild_configs rows missing webSearch without losing data and persists channelOverrides.webSearchEnabled', () => {
    const db = createDatabase(':memory:');
    try {
      const repo = new GuildConfigRepo(db);
      const initial = repo.getOrCreate(GUILD_ID);

      // Simulate legacy DB JSON before webSearch existed, with custom fields + existing channelOverrides
      const legacyAiJson: Record<string, unknown> = {
        ...initial.ai,
        personaName: '白虎姬',
        channelOverrides: {
          [CHAN_TECH]: { presetId: 'starlight-v1', armorMode: 'always' },
        },
      };
      delete legacyAiJson['webSearch'];

      db.prepare('UPDATE guild_configs SET ai_config_json = ? WHERE guild_id = ?').run(
        JSON.stringify(legacyAiJson),
        GUILD_ID,
      );

      const hydrated = repo.getOrCreate(GUILD_ID);
      expect(hydrated.ai.personaName).toBe('白虎姬');
      expect(hydrated.ai.channelOverrides?.[CHAN_TECH]).toEqual({
        presetId: 'starlight-v1',
        armorMode: 'always',
      });
      expect(hydrated.ai.webSearch).toEqual(DEFAULT_AI_WEB_SEARCH_CONFIG);

      // Persist webSearch updates + channelOverrides.webSearchEnabled (standalone & alongside other override fields)
      repo.updateAi(GUILD_ID, {
        ...hydrated.ai,
        webSearch: {
          enabled: false,
          showSources: false,
          allowedChannelIds: [` ${CHAN_TECH} `, CHAN_TECH],
          ignoredChannelIds: [CHAN_BLOCKED],
        },
        channelOverrides: {
          [CHAN_TECH]: {
            presetId: 'starlight-v1',
            armorMode: 'always',
            webSearchEnabled: true,
          },
          [CHAN_WENAI]: {
            webSearchEnabled: true,
          },
          [CHAN_GENERAL]: {
            webSearchEnabled: false,
          },
          [CHAN_BLOCKED]: {
            webSearchEnabled: null,
          },
        },
      });

      const reloaded = repo.getOrCreate(GUILD_ID);
      expect(reloaded.ai.personaName).toBe('白虎姬');
      expect(reloaded.ai.webSearch).toEqual({
        enabled: false,
        showSources: false,
        allowedChannelIds: [CHAN_TECH],
        ignoredChannelIds: [CHAN_BLOCKED],
      });
      expect(reloaded.ai.channelOverrides).toEqual({
        [CHAN_TECH]: {
          presetId: 'starlight-v1',
          armorMode: 'always',
          webSearchEnabled: true,
        },
        [CHAN_WENAI]: {
          webSearchEnabled: true,
        },
        [CHAN_GENERAL]: {
          webSearchEnabled: false,
        },
        [CHAN_BLOCKED]: {
          webSearchEnabled: null,
        },
      });

      // Corrupt non-boolean webSearchEnabled is ignored safely on read
      db.prepare('UPDATE guild_configs SET ai_config_json = ? WHERE guild_id = ?').run(
        JSON.stringify({
          ...reloaded.ai,
          channelOverrides: {
            [CHAN_WENAI]: { webSearchEnabled: 'yes' },
          },
        }),
        GUILD_ID,
      );
      const afterCorrupt = repo.getOrCreate(GUILD_ID);
      expect(afterCorrupt.ai.channelOverrides?.[CHAN_WENAI]).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe('admin_ai:search UI and interaction routing', () => {
  const openContexts: AppContext[] = [];

  afterEach(async () => {
    while (openContexts.length > 0) {
      const ctx = openContexts.pop()!;
      await ctx.services.ai.dispose();
      ctx.db.close();
    }
  });

  function makeCtx(searchEnv?: SearchEnvConfig): AppContext {
    const ctx = createTestCtx();
    if (searchEnv) {
      ctx.searchEnv = searchEnv;
    }
    openContexts.push(ctx);
    return ctx;
  }

  it('renders admin_ai:search cleanly across sidecar env states under Discord 5-row limits', () => {
    // 1. No searchEnv configured
    const ctxUnconfigured = makeCtx();
    const viewUnconfigured = buildMenuMessage(ctxUnconfigured, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'search',
    });
    assertDiscordLimits(viewUnconfigured, 'admin_ai:search:unconfigured');
    expect(viewUnconfigured.components).toHaveLength(4);
    const unconfDesc = getEmbedDesc(viewUnconfigured);
    expect(unconfDesc).toContain('未配置');
    expect(unconfDesc).toContain('SEARCH_BASE_URL');

    // Empty channel selects MUST omit default_values
    const row1 = viewUnconfigured.components[0]!.toJSON().components[0]!;
    const row2 = viewUnconfigured.components[1]!.toJSON().components[0]!;
    expect(row1.type).toBe(ComponentType.ChannelSelect);
    expect(row2.type).toBe(ComponentType.ChannelSelect);
    if (row1.type === ComponentType.ChannelSelect && row2.type === ComponentType.ChannelSelect) {
      expect(row1.default_values).toBeUndefined();
      expect(row2.default_values).toBeUndefined();
    }

    // 2. Sidecar configured but SEARCH_ENABLED=false
    const ctxPaused = makeCtx({
      enabled: false,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6000,
      maxResults: 6,
      maxFetchPages: 2,
    });
    const viewPaused = buildMenuMessage(ctxPaused, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'search',
    });
    assertDiscordLimits(viewPaused, 'admin_ai:search:paused');
    const pausedDesc = getEmbedDesc(viewPaused);
    expect(pausedDesc).toContain('SEARCH_ENABLED=false');
    expect(pausedDesc).toContain('http://127.0.0.1:18766');
    expect(pausedDesc).toContain('paid/gemini-3.5-flash-lite');

    // 3. Sidecar ready + populated channels + NSFW autoChannelIds + channelOverride
    const ctxReady = makeCtx({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6000,
      maxResults: 6,
      maxFetchPages: 2,
    });
    const baseCfg = ctxReady.repos.guildConfig.getOrCreate(GUILD_ID);
    ctxReady.repos.guildConfig.updateAi(GUILD_ID, {
      ...baseCfg.ai,
      selfie: { ...baseCfg.ai.selfie, autoChannelIds: [CHAN_WENAI] },
      channelOverrides: { [CHAN_TECH]: { webSearchEnabled: true } },
      webSearch: {
        enabled: true,
        showSources: false,
        allowedChannelIds: [CHAN_GENERAL],
        ignoredChannelIds: [CHAN_BLOCKED],
      },
    });
    const viewReady = buildMenuMessage(ctxReady, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'search',
    });
    assertDiscordLimits(viewReady, 'admin_ai:search:ready');
    const readyDesc = getEmbedDesc(viewReady);
    expect(readyDesc).toContain('已就绪');
    expect(readyDesc).toContain(`<#${CHAN_GENERAL}>`);
    expect(readyDesc).toContain(`<#${CHAN_BLOCKED}>`);
    expect(readyDesc).toContain(`<#${CHAN_WENAI}>`);
    expect(readyDesc).toContain(`<#${CHAN_TECH}>`);
    expect(readyDesc).toContain('隐藏');

    const readyRow1 = viewReady.components[0]!.toJSON().components[0]!;
    const readyRow2 = viewReady.components[1]!.toJSON().components[0]!;
    if (
      readyRow1.type === ComponentType.ChannelSelect &&
      readyRow2.type === ComponentType.ChannelSelect
    ) {
      expect(readyRow1.default_values?.map((v) => v.id)).toEqual([CHAN_GENERAL]);
      expect(readyRow2.default_values?.map((v) => v.id)).toEqual([CHAN_BLOCKED]);
    }

    // 4. basic & channels tabs include summary / nav button and obey <= 5 rows & <= 5 buttons/row
    const basicView = buildMenuMessage(ctxReady, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'basic',
    });
    assertDiscordLimits(basicView, 'admin_ai:basic');
    expect(getEmbedDesc(basicView)).toContain('联网搜索');

    const channelsView = buildMenuMessage(ctxReady, GUILD_ID, ADMIN_ACTOR, {
      page: 'admin_ai',
      tab: 'channels',
    });
    assertDiscordLimits(channelsView, 'admin_ai:channels');
    const row5Ids = channelsView.components[4]!.toJSON().components.map((c) =>
      'custom_id' in c ? c.custom_id : '',
    );
    expect(row5Ids).toContain('menu:nav:admin_ai:search');
  });

  it('routes navigation, toggles, channel selects, clear, reset, and enforces admin-only access', async () => {
    const ctx = makeCtx({
      enabled: true,
      baseUrl: 'http://127.0.0.1:18766',
      routerModel: 'paid/gemini-3.5-flash-lite',
      timeoutMs: 6000,
      maxResults: 6,
      maxFetchPages: 2,
    });

    // 1. Non-admin blocked from navigation, buttons, and channel selects
    for (const customId of [
      'menu:nav:admin_ai:search',
      'menu:admin:ai_search_toggle',
      'menu:admin:ai_search_toggle_sources',
      'menu:admin:ai_search_clear_channels',
    ]) {
      const denied = makeButtonInteraction({ customId, isAdmin: false });
      await routeInteraction(denied.interaction, ctx);
      expect(denied.update).toHaveBeenCalledTimes(1);
      expect(getEmbedDesc(denied.update.mock.calls[0]?.[0])).toContain('权限不足');
    }

    for (const customId of ['menu:chan:admin_ai_search_allowed', 'menu:chan:admin_ai_search_ignore']) {
      const deniedSelect = makeChannelSelectInteraction({
        customId,
        values: [CHAN_GENERAL],
        isAdmin: false,
      });
      await routeInteraction(deniedSelect.interaction, ctx);
      expect(deniedSelect.update).toHaveBeenCalledTimes(1);
      expect(getEmbedDesc(deniedSelect.update.mock.calls[0]?.[0])).toContain('权限不足');
    }
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch).toEqual(
      DEFAULT_AI_WEB_SEARCH_CONFIG,
    );

    // 2. Admin opens search tab
    const navBtn = makeButtonInteraction({ customId: 'menu:nav:admin_ai:search', isAdmin: true });
    await routeInteraction(navBtn.interaction, ctx);
    expect(navBtn.update).toHaveBeenCalledTimes(1);
    expect(getEmbedTitle(navBtn.update.mock.calls[0]?.[0])).toContain('联网搜索');

    // 3. Admin toggles guild web search OFF then ON
    const toggleOff = makeButtonInteraction({
      customId: 'menu:admin:ai_search_toggle',
      isAdmin: true,
    });
    await routeInteraction(toggleOff.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.enabled).toBe(false);
    expect(getEmbedDesc(toggleOff.update.mock.calls[0]?.[0])).toContain('关闭');

    const toggleOn = makeButtonInteraction({
      customId: 'menu:admin:ai_search_toggle',
      isAdmin: true,
    });
    await routeInteraction(toggleOn.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.enabled).toBe(true);

    // 4. Admin toggles source footnote OFF then ON
    const toggleSourcesOff = makeButtonInteraction({
      customId: 'menu:admin:ai_search_toggle_sources',
      isAdmin: true,
    });
    await routeInteraction(toggleSourcesOff.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.showSources).toBe(false);

    const toggleSourcesOn = makeButtonInteraction({
      customId: 'menu:admin:ai_search_toggle_sources',
      isAdmin: true,
    });
    await routeInteraction(toggleSourcesOn.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.showSources).toBe(true);

    // 5. Admin sets allowed & ignored channels via ChannelSelectMenus
    const setAllowed = makeChannelSelectInteraction({
      customId: 'menu:chan:admin_ai_search_allowed',
      values: [CHAN_GENERAL, CHAN_TECH, CHAN_GENERAL],
      isAdmin: true,
    });
    await routeInteraction(setAllowed.interaction, ctx);
    expect(setAllowed.reply).not.toHaveBeenCalled();
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.allowedChannelIds).toEqual([
      CHAN_GENERAL,
      CHAN_TECH,
    ]);

    const setIgnored = makeChannelSelectInteraction({
      customId: 'menu:chan:admin_ai_search_ignore',
      values: [CHAN_BLOCKED],
      isAdmin: true,
    });
    await routeInteraction(setIgnored.interaction, ctx);
    expect(setIgnored.reply).not.toHaveBeenCalled();
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.ignoredChannelIds).toEqual([
      CHAN_BLOCKED,
    ]);

    // 6. Clear channel restrictions button clears both lists
    const clearBtn = makeButtonInteraction({
      customId: 'menu:admin:ai_search_clear_channels',
      isAdmin: true,
    });
    await routeInteraction(clearBtn.interaction, ctx);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.allowedChannelIds).toEqual([]);
    expect(ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch.ignoredChannelIds).toEqual([]);

    // 7. ai_reset_config restores webSearch defaults with fresh cloned arrays
    ctx.repos.guildConfig.updateAi(GUILD_ID, {
      ...ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai,
      webSearch: {
        enabled: false,
        showSources: false,
        allowedChannelIds: [CHAN_GENERAL],
        ignoredChannelIds: [CHAN_BLOCKED],
      },
    });
    const resetBtn = makeButtonInteraction({
      customId: 'menu:admin:ai_reset_config',
      isAdmin: true,
    });
    await routeInteraction(resetBtn.interaction, ctx);
    const afterReset = ctx.repos.guildConfig.getOrCreate(GUILD_ID).ai.webSearch;
    expect(afterReset).toEqual(DEFAULT_AI_WEB_SEARCH_CONFIG);
    expect(afterReset.allowedChannelIds).not.toBe(DEFAULT_AI_WEB_SEARCH_CONFIG.allowedChannelIds);
    expect(afterReset.ignoredChannelIds).not.toBe(DEFAULT_AI_WEB_SEARCH_CONFIG.ignoredChannelIds);
  });
});
