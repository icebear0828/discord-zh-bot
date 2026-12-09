import Database from 'better-sqlite3';
import {
  PermissionFlagsBits,
  type APIActionRowComponent,
  type APIMessageActionRowComponent,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { drawCommand } from '../../src/commands/ai/draw.js';
import { img2imgCommand } from '../../src/commands/ai/img2img.js';
import { IMAGE_MODEL_V5_FULL } from '../../src/config/defaults.js';
import { runMigrations } from '../../src/db/migrations.js';
import { ImageRepo } from '../../src/db/repositories/imageRepo.js';
import {
  handleImageStringSelect,
} from '../../src/interactions/image/imageUserButtonsAndSelects.js';
import type { ImageClient, ImageGenerateRequest } from '../../src/services/imageClient.js';
import {
  applyNaiStylePresetToPrompt,
  detectNaiSceneTraits,
  isValidNaiStylePresetId,
  NAI_STYLE_PRESET_CHOICES,
  resolveNaiStylePreset,
  resolveSelfieAutoStyleSpec,
} from '../../src/services/image/naiStyleCatalog.js';
import { buildUserImageMenuView } from '../../src/ui/imageMenuBuilder.js';
import { createTestHarness } from '../helpers/testContext.js';

describe('NAI V5 verified artist style catalog (SFW vs R18 split)', () => {
  it('exposes none + all 12 verified style presets (including V5 flagships style_12..15 & Style 08 R18) with Discord-safe option lengths', () => {
    expect(NAI_STYLE_PRESET_CHOICES).toHaveLength(13);
    const ids = NAI_STYLE_PRESET_CHOICES.map((c) => c.id);
    expect(ids).toEqual([
      'none',
      'style_13',
      'style_14',
      'style_15',
      'style_12',
      'style_04a',
      'style_04b',
      'style_01',
      'style_03a',
      'style_03b',
      'style_08',
      'style_02b',
      'style_02a',
    ]);

    for (const item of NAI_STYLE_PRESET_CHOICES) {
      expect(isValidNaiStylePresetId(item.id)).toBe(true);
      expect(item.slashName.length).toBeLessThanOrEqual(100);
      expect(item.selectLabel.length).toBeLessThanOrEqual(100);
      expect(item.description.length).toBeLessThanOrEqual(100);
      const resolved = resolveNaiStylePreset(item.id);
      expect(resolved?.id).toBe(item.id);
    }
    expect(isValidNaiStylePresetId('invalid_style')).toBe(false);
  });

  it('routes OC selfie SFW & R18 to Style 08 V5 (SFW & Boudoir 4-artist vs Hardcore 5-artist +Hews)', () => {
    const sfwWarm = resolveSelfieAutoStyleSpec({
      nsfw: false,
      isDuo: false,
      hasHardcoreExplicit: false,
      brightDaylightScene: false,
    });
    expect(sfwWarm.presetId).toBe('style_08');
    expect(sfwWarm.artistFirst).toBe(true);
    expect(sfwWarm.artistString).toBe(
      '0.66::artist:toosaka asagi::, 0.26::artist:tiv::, 0.44::artist:mignon::, 0.24::artist:kairunoburogu::, year 2024',
    );
    expect(sfwWarm.artistString).not.toContain('artist:hews');
    expect(sfwWarm.artistString).not.toContain('artist:ashima');
    expect(sfwWarm.cfgRescale).toBeCloseTo(0.12, 2);
    expect(sfwWarm.qualityToggle).toBe(true);
    expect(sfwWarm.ucPreset).toBe(0);
    expect(sfwWarm.ucPrefix).not.toContain('0.85::closed mouth');
    expect(sfwWarm.ucPrefix).toContain('0.80::impasto, thick painting, oil painting (medium)');
    expect(sfwWarm.ucPrefix).toContain('0.65::tan, tanlines, orange skin');

    const sfwBright = resolveSelfieAutoStyleSpec({
      nsfw: false,
      isDuo: false,
      hasHardcoreExplicit: false,
      brightDaylightScene: true,
    });
    expect(sfwBright.presetId).toBe('style_08');
    expect(sfwBright.cfgRescale).toBeCloseTo(0.12, 2);
    expect(sfwBright.ucPrefix).not.toContain('0.85::closed mouth');

    const r18Boudoir = resolveSelfieAutoStyleSpec({
      nsfw: true,
      isDuo: false,
      hasHardcoreExplicit: false,
      brightDaylightScene: false,
    });
    expect(r18Boudoir.presetId).toBe('style_08');
    expect(r18Boudoir.artistString).toBe(
      '0.66::artist:toosaka asagi::, 0.26::artist:tiv::, 0.44::artist:mignon::, 0.24::artist:kairunoburogu::, year 2024',
    );
    expect(r18Boudoir.artistString).not.toContain('artist:hews');
    expect(r18Boudoir.artistString).not.toContain('artist:ashima');
    expect(r18Boudoir.cfgRescale).toBeCloseTo(0.12, 2);
    expect(r18Boudoir.qualityToggle).toBe(true);
    expect(r18Boudoir.ucPreset).toBe(0);
    expect(r18Boudoir.ucPrefix).toContain('0.85::closed mouth, angry, serious, sad');
    expect(r18Boudoir.ucPrefix).toContain('0.65::tan, tanlines, orange skin');
    expect(r18Boudoir.ucPrefix).toContain('0.70::flat color, simple shading, white skin, colorless skin::');
    expect(r18Boudoir.ucPrefix).toContain('0.80::impasto, thick painting, oil painting (medium)');
    expect(r18Boudoir.ucPrefix).toContain(
      '0.70::overexposed, blown highlights, washed out, milky fog, dark room, gloomy, harsh spotlight::',
    );
    expect(r18Boudoir.tailGuard).toContain('backlighting, dark room, night');

    const r18Hardcore = resolveSelfieAutoStyleSpec({
      nsfw: true,
      isDuo: true,
      hasHardcoreExplicit: true,
      brightDaylightScene: false,
    });
    expect(r18Hardcore.presetId).toBe('style_08');
    expect(r18Hardcore.artistString).toBe(
      '0.58::artist:toosaka asagi::, 0.22::artist:tiv::, 0.40::artist:mignon::, 0.28::artist:kairunoburogu::, 0.22::artist:hews::, year 2024',
    );
    expect(r18Hardcore.artistString).not.toContain('artist:ashima');
    expect(r18Hardcore.cfgRescale).toBeCloseTo(0.12, 2);
    expect(r18Hardcore.qualityToggle).toBe(true);
    expect(r18Hardcore.ucPreset).toBe(0);
  });

  it('injects artist string, tail guard, UC tokens, and switches hardcore variant without duplicating existing artist tags', () => {
    const appliedSfw = applyNaiStylePresetToPrompt({
      styleId: 'style_04a',
      finalPrompt: 'rating:safe, 1girl, solo, cafe interior, warm light,',
      finalNegativePrompt: '2::extra characters, extra fingers::, lowres',
    });
    expect(appliedSfw.prompt).toContain('0.62::artist:ashima (roro046)::');
    expect(appliedSfw.prompt).toContain('-1.3::white background');
    expect(appliedSfw.negativePrompt).toContain('watercolor (medium)');
    expect(appliedSfw.cfgRescale).toBeGreaterThan(0);

    // Respects existing user artist tags without double-injecting
    const userHasArtist = applyNaiStylePresetToPrompt({
      styleId: 'style_01',
      finalPrompt: '1girl, solo, 1.0::artist:custom_user_artist, ::,',
      finalNegativePrompt: 'lowres',
    });
    expect(userHasArtist.prompt).not.toContain('yoneyama mai');
    expect(userHasArtist.prompt).toContain('artist:custom_user_artist');

    // Strips trailing `nsfw` from SFW preset UC when user prompt intentionally includes nsfw/explicit tags
    const mixedExplicit = applyNaiStylePresetToPrompt({
      styleId: 'style_04b',
      finalPrompt: 'nsfw, 1girl, solo, bare breasts, nipples,',
      finalNegativePrompt: 'lowres, censored',
    });
    expect(mixedExplicit.negativePrompt).not.toMatch(/\bnsfw\b/i);

    // Uses hardcore artist string on style_02a when penetration/pussy tags are present
    const r18Hard = applyNaiStylePresetToPrompt({
      styleId: 'style_02a',
      finalPrompt: 'nsfw, 1girl, 1boy, cowgirl position, vaginal, penis,',
      finalNegativePrompt: 'lowres',
    });
    expect(r18Hard.prompt).toContain('artist:hews');
    expect(r18Hard.cfgRescale).toBeCloseTo(0.2, 2);

    // Style 08 V5 places artist string + colored lineart head tags at line 1-2, sets qualityToggle/ucPreset, & strips conflicting 2:: overrides
    const style08Boudoir = applyNaiStylePresetToPrompt({
      styleId: 'style_08',
      finalPrompt: 'nsfw, 1girl, solo, unbuttoned shirt, bare breasts, nipples, sunlit bedroom,',
      finalNegativePrompt:
        '2::extra characters, flat color, simple shading, 3d, realistic, photorealistic, anime screencap::, lowres, overexposed, washed out, harsh spotlight',
    });
    expect(style08Boudoir.prompt.startsWith('0.66::artist:toosaka asagi::')).toBe(true);
    expect(style08Boudoir.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus,');
    expect(style08Boudoir.prompt).not.toContain('artist:hews');
    expect(style08Boudoir.prompt).toContain('-1.5::backlighting, dark room, night::');
    expect(style08Boudoir.cfgRescale).toBeCloseTo(0.12, 2);
    expect(style08Boudoir.qualityToggle).toBe(true);
    expect(style08Boudoir.ucPreset).toBe(0);
    expect(style08Boudoir.negativePrompt).toContain(
      '0.70::flat color, simple shading, white skin, colorless skin::',
    );
    expect(style08Boudoir.negativePrompt).toContain(
      '0.70::overexposed, blown highlights, washed out, milky fog, dark room, gloomy, harsh spotlight::',
    );
    const heavyBlockMatch = style08Boudoir.negativePrompt.match(/2::([^:]+)::/);
    expect(heavyBlockMatch?.[1]).toContain('extra characters');
    expect(heavyBlockMatch?.[1]).toContain('anime screencap');
    expect(heavyBlockMatch?.[1]).not.toMatch(/\bflat color\b/i);
    expect(heavyBlockMatch?.[1]).not.toMatch(/\bsimple shading\b/i);
    expect(heavyBlockMatch?.[1]).not.toMatch(/\b3d\b/i);
    expect(heavyBlockMatch?.[1]).not.toMatch(/\brealistic\b/i);

    const style08Hardcore = applyNaiStylePresetToPrompt({
      styleId: 'style_08',
      finalPrompt: 'nsfw, 1girl, 1boy, fellatio, handjob, cum, sunlit bedroom,',
      finalNegativePrompt: '2::extra characters, flat color::, lowres',
      charCount: 2,
    });
    expect(style08Hardcore.prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
    expect(style08Hardcore.prompt).toContain('0.22::artist:hews::');
    expect(style08Hardcore.cfgRescale).toBeCloseTo(0.12, 2);
    expect(style08Hardcore.qualityToggle).toBe(true);
    expect(style08Hardcore.ucPreset).toBe(0);
    expect(style08Hardcore.negativePrompt).not.toContain('extra characters');

    // Explicit night prompt with style_08 omits conflicting `dark room, night` from tailGuard
    const style08Night = applyNaiStylePresetToPrompt({
      styleId: 'style_08',
      finalPrompt: 'nsfw, 1girl, solo, bare breasts, moonlight, night sky, balcony,',
      finalNegativePrompt: 'lowres',
    });
    expect(style08Night.prompt).not.toContain('dark room, night');

    // Verified V5 flagships style_12..15 match presets/ SSOT (artist order, qualityToggle=false, scale/sampler, UC guards)
    const style12 = applyNaiStylePresetToPrompt({
      styleId: 'style_12',
      finalPrompt: '1girl, solo, quiet rainy street at night,',
      finalNegativePrompt: 'flat color, simple shading, anime screencap, lowres',
    });
    expect(style12.prompt).toContain('artist:min (120716)');
    expect(style12.prompt).toContain('artist:urotsuki (ku9625)');
    expect(style12.prompt).toContain('-1.4::white background, chubby cheeks::');
    expect(style12.qualityToggle).toBe(false);
    expect(style12.scale).toBeCloseTo(4.5, 2);
    expect(style12.negativePrompt).toContain('1.2::plastic, shiny skin, glossy skin');
    expect(style12.negativePrompt).not.toMatch(/\bflat color\b/i);
    expect(style12.negativePrompt).not.toMatch(/\bsimple shading\b/i);

    const style13Bright = applyNaiStylePresetToPrompt({
      styleId: 'style_13',
      finalPrompt: '1girl, solo, sunlit seaside train platform, clear blue sky,',
      finalNegativePrompt: 'lowres, bad anatomy',
    });
    expect(style13Bright.prompt).toContain('1.55::artist:nobusawa osamu::');
    expect(style13Bright.prompt).toContain('1.35::artist:tedain::');
    expect(style13Bright.prompt).toContain('ambient occlusion, no text');
    expect(style13Bright.prompt).toContain('best quality, amazing quality, very aesthetic, absurdres');
    expect(style13Bright.qualityToggle).toBe(false);
    expect(style13Bright.cfgRescale).toBeCloseTo(0.2, 2);

    const style14 = applyNaiStylePresetToPrompt({
      styleId: 'style_14',
      finalPrompt: '1girl, solo, upper body, close-up, rainy night street holding clear umbrella,',
      finalNegativePrompt: 'lowres, bad anatomy',
    });
    expect(style14.prompt).toContain('1.07::artist:nobusawa osamu::');
    expect(style14.prompt).toContain('0.41::artist:as109, ::');
    expect(style14.prompt).toContain('0.47::artist:void 0, ::');
    expect(style14.qualityToggle).toBe(false);
    expect(style14.negativePrompt).toContain('glossy skin');

    const style15 = applyNaiStylePresetToPrompt({
      styleId: 'style_15',
      finalPrompt: '1girl, solo, sunset school rooftop, backlit,',
      finalNegativePrompt: 'painterly, impasto, airbrushed, lowres',
    });
    expect(style15.prompt).toContain('0.75::artist:dino (dinoartforame)::');
    expect(style15.prompt).toContain('0.65::artist:ikeuchi tanuma::');
    expect(style15.prompt).toContain('anime key visual, cel shading');
    expect(style15.qualityToggle).toBe(false);
    expect(style15.sampler).toBe('k_euler');
    expect(style15.scale).toBeCloseTo(5.5, 2);
    expect(style15.cfgRescale).toBeCloseTo(0.1, 2);
    expect(style15.negativePrompt).not.toMatch(/\bpainterly\b/i);
    expect(style15.negativePrompt).not.toMatch(/\bimpasto\b/i);
  });

  it('detects NAI scene lighting, environment, night vs bright daylight, and hardcore traits via detectNaiSceneTraits', () => {
    const daylight = detectNaiSceneTraits('1girl, solo, sunlit cafe terrace, warm daylight');
    expect(daylight.hasExplicitLight).toBe(true);
    expect(daylight.hasExplicitScene).toBe(true);
    expect(daylight.isBrightDaylight).toBe(true);
    expect(daylight.isExplicitNight).toBe(false);
    expect(daylight.hasExplicitNsfw).toBe(false);
    expect(daylight.isHardcoreExplicit).toBe(false);

    const nightSky = detectNaiSceneTraits('1girl, moonlight, starry sky, twilight balcony');
    expect(nightSky.hasExplicitLight).toBe(true);
    expect(nightSky.hasExplicitScene).toBe(true);
    expect(nightSky.isExplicitNight).toBe(true);
    expect(nightSky.isBrightDaylight).toBe(false);

    const hardcore = detectNaiSceneTraits('nsfw, 1girl, 1boy, cowgirl, penetration, bedroom');
    expect(hardcore.hasExplicitScene).toBe(true);
    expect(hardcore.hasExplicitNsfw).toBe(true);
    expect(hardcore.isHardcoreExplicit).toBe(true);

    const neutral = detectNaiSceneTraits('1girl, solo, standing, smile');
    expect(neutral.hasExplicitLight).toBe(false);
    expect(neutral.hasExplicitScene).toBe(false);
    expect(neutral.hasExplicitNsfw).toBe(false);
  });

  it('persists user style_preset in SQLite, wires img:pref_style workbench select within <=5 rows, and supports /draw style option override', async () => {
    const rawDb = new Database(':memory:');
    rawDb.exec(`
      CREATE TABLE image_user_prefs (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        model TEXT,
        aspect_ratio TEXT,
        steps INTEGER,
        scale REAL,
        batch_count INTEGER,
        negative_prompt TEXT NOT NULL DEFAULT '',
        spoiler INTEGER NOT NULL DEFAULT 0,
        ephemeral INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
    `);
    runMigrations(rawDb);
    const migratedRepo = new ImageRepo(rawDb);
    expect(migratedRepo.getUserPrefs('g1', 'u1').stylePreset).toBeNull();
    migratedRepo.upsertUserPrefs('g1', 'u1', { stylePreset: 'style_04a' });
    expect(migratedRepo.getUserPrefs('g1', 'u1').stylePreset).toBe('style_04a');
    migratedRepo.upsertUserPrefs('g1', 'u1', { stylePreset: 'none' });
    expect(migratedRepo.getUserPrefs('g1', 'u1').stylePreset).toBeNull();
    rawDb.close();

    // Full workbench + /draw integration
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const generateSpy = vi.fn(async (req: ImageGenerateRequest) => ({
      buffer: tinyPng,
      model: req.model ?? IMAGE_MODEL_V5_FULL,
      attempts: 1,
    }));
    const imageClient = {
      isConfigured: () => true,
      getDefaultModel: () => IMAGE_MODEL_V5_FULL,
      getGalleryUrl: () => 'https://gallery.local',
      generate: generateSpy,
    } as unknown as ImageClient;
    const { ctx, close } = createTestHarness({
      imageClient,
      imageSleepFn: async () => undefined,
    });
    const guildConfig = ctx.repos.guildConfig;
    const imageService = ctx.services.image!;
    const cfg = guildConfig.getOrCreate('g1');
    guildConfig.updateImageGen('g1', { ...cfg.imageGen, cooldownSec: 0 });

    expect(drawCommand.data.toJSON().options?.some((o) => o.name === 'style')).toBe(true);
    expect(img2imgCommand.data.toJSON().options?.some((o) => o.name === 'style')).toBe(true);

    const adminActor = {
      id: 'u1',
      displayName: 'Alice',
      avatarUrl: 'https://example.com/a.png',
      isAdmin: true,
    };

    // Workbench without history: <=5 rows
    const wbNoHist = buildUserImageMenuView(ctx, 'g1', adminActor, undefined, undefined);
    expect(wbNoHist.components.length).toBeLessThanOrEqual(5);

    // Select style_01 via img:pref_style
    const updateMock = vi.fn(async () => undefined);
    await handleImageStringSelect(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:pref_style',
        values: ['style_01'],
        inCachedGuild: () => true,
        member: {
          id: 'u1',
          displayName: 'Alice',
          permissions: { has: () => true },
          roles: { cache: new Map() },
        },
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        update: updateMock,
      } as unknown as StringSelectMenuInteraction,
      ctx,
    );
    expect(imageService.getUserPrefs('g1', 'u1').stylePreset).toBe('style_01');
    expect(updateMock).toHaveBeenCalledTimes(1);

    // Generate without explicit style -> automatically applies user's style_01 + cfgRescale=0.18
    await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: 'rating:safe, 1girl, solo, cafe interior, warm light',
    });
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('artist:yoneyama mai'),
        cfgRescale: 0.18,
      }),
    );

    // Workbench WITH history: STILL <=5 rows & <=5 components per row!
    const wbWithHist = buildUserImageMenuView(ctx, 'g1', adminActor, undefined, undefined);
    expect(wbWithHist.components.length).toBeLessThanOrEqual(5);
    for (const row of wbWithHist.components) {
      const json = row.toJSON() as APIActionRowComponent<APIMessageActionRowComponent>;
      expect(json.components.length).toBeLessThanOrEqual(5);
    }

    // Explicit /draw style='none' overrides saved style_01 for that single call!
    await drawCommand.execute(
      {
        guildId: 'g1',
        channelId: 'c1',
        inCachedGuild: () => true,
        member: {
          id: 'u1',
          displayName: 'Alice',
          permissions: { has: (b: bigint) => b === PermissionFlagsBits.SendMessages },
          roles: { cache: new Map() },
        },
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        options: {
          getString: (name: string) => {
            if (name === 'prompt') return 'rating:safe, 1girl, solo, plain test';
            if (name === 'style') return 'none';
            return null;
          },
          getInteger: () => null,
          getNumber: () => null,
          getBoolean: () => false,
        },
        deferReply: vi.fn(async () => undefined),
        editReply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ChatInputCommandInteraction,
      ctx,
    );
    const lastCall = generateSpy.mock.calls.at(-1)?.[0];
    expect(lastCall?.prompt).not.toContain('yoneyama mai');

    // Explicit style_15 forwards deterministic k_euler sampler, scale=5.5, cfgRescale=0.1, qualityToggle=false
    await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, solo, sunset school rooftop',
      stylePreset: 'style_15',
    });
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('artist:ikeuchi tanuma'),
        sampler: 'k_euler',
        scale: 5.5,
        cfgRescale: 0.1,
        qualityToggle: false,
      }),
    );

    close();
  });
});
