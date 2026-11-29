import Database from 'better-sqlite3';
import {
  PermissionFlagsBits,
  type APIActionRowComponent,
  type APIMessageActionRowComponent,
  type APIStringSelectComponent,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { drawCommand } from '../../src/commands/ai/draw.js';
import { img2imgCommand } from '../../src/commands/ai/img2img.js';
import {
  IMAGE_MODEL_V45_FULL,
  IMAGE_MODEL_V5_FULL,
} from '../../src/config/defaults.js';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { ImageRepo } from '../../src/db/repositories/imageRepo.js';
import {
  handleImageButton,
  handleImageModal,
  handleImageStringSelect,
} from '../../src/interactions/imageHandler.js';
import { routeInteraction } from '../../src/interactions/router.js';
import { AiService } from '../../src/services/aiService.js';
import {
  ImageClient,
  type ImageGenerateRequest,
} from '../../src/services/imageClient.js';
import { DefaultImagePromptProcessor } from '../../src/services/imagePromptProcessor.js';
import { ImageService } from '../../src/services/imageService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { buildAdminAiView } from '../../src/ui/aiAdminMenuBuilder.js';
import type { AppContext } from '../../src/ui/embeds.js';
import {
  buildAdminImageView,
  buildUserImageMenuView,
} from '../../src/ui/imageMenuBuilder.js';
import type { MenuActor } from '../../src/ui/menuShared.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeMember(userId: string, admin = false) {
  return {
    id: userId,
    displayName: `User-${userId}`,
    permissions: {
      has: (bit: bigint) =>
        Boolean(
          admin &&
            (bit === PermissionFlagsBits.Administrator ||
              bit === PermissionFlagsBits.ManageGuild),
        ),
    },
    roles: {
      cache: new Map<string, { id: string }>(),
    },
  };
}

function createModelSwitchTestCtx() {
  const db = createDatabase(':memory:');
  const guildConfig = new GuildConfigRepo(db);
  const imageRepo = new ImageRepo(db);
  const aiMemoryRepo = new AiMemoryRepo(db);

  const generateSpy = vi.fn(async (req: ImageGenerateRequest) => ({
    buffer: TINY_PNG_BYTES,
    model: req.model ?? IMAGE_MODEL_V5_FULL,
    attempts: 1,
  }));

  const mockImageClient = {
    isConfigured: () => true,
    getDefaultModel: () => IMAGE_MODEL_V5_FULL,
    getGalleryUrl: () => 'https://gallery.example.com',
    generate: generateSpy,
  } as unknown as ImageClient;

  const imageService = new ImageService(
    guildConfig,
    imageRepo,
    mockImageClient,
    new DefaultImagePromptProcessor(),
    { sleepFn: async () => undefined },
  );

  const llmClient = new LlmClient(undefined);
  const aiService = new AiService(guildConfig, aiMemoryRepo, llmClient);

  const ctx = {
    db,
    timezone: 'Asia/Shanghai',
    repos: {
      guildConfig,
      image: imageRepo,
      aiMemory: aiMemoryRepo,
    },
    services: {
      image: imageService,
      ai: aiService,
    },
  } as unknown as AppContext;

  const cfg = guildConfig.getOrCreate('g1');
  guildConfig.updateImageGen('g1', {
    ...cfg.imageGen,
    cooldownSec: 0,
  });

  return { db, guildConfig, imageRepo, generateSpy, imageService, aiService, ctx };
}

describe('Image model switching (NAI V5 Full <-> NAI V4.5 Full)', () => {
  it('migrates legacy image_user_prefs table to add model column and persists/resets user model preference', () => {
    const rawDb = new Database(':memory:');
    rawDb.exec(`
      CREATE TABLE image_user_prefs (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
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
      INSERT INTO image_user_prefs (guild_id, user_id, aspect_ratio, updated_at)
      VALUES ('g1', 'legacy-u1', '16:9', 1000);
    `);

    const repo = new ImageRepo(rawDb);
    expect(repo.getUserPrefs('g1', 'legacy-u1')).toMatchObject({
      aspectRatio: '16:9',
      model: null,
    });

    const updated = repo.upsertUserPrefs('g1', 'legacy-u1', {
      model: `  ${IMAGE_MODEL_V45_FULL}  `,
    });
    expect(updated.model).toBe(IMAGE_MODEL_V45_FULL);
    expect(repo.getUserPrefs('g1', 'legacy-u1').model).toBe(IMAGE_MODEL_V45_FULL);

    repo.upsertUserPrefs('g1', 'legacy-u1', { model: '' });
    expect(repo.getUserPrefs('g1', 'legacy-u1').model).toBeNull();

    repo.upsertUserPrefs('g1', 'legacy-u1', { model: IMAGE_MODEL_V45_FULL });
    repo.resetUserPrefs('g1', 'legacy-u1');
    expect(repo.getUserPrefs('g1', 'legacy-u1').model).toBeNull();

    rawDb.close();
  });

  it('resolves model priority cleanly: input.model > userPrefs.model > guild.imageGen.modelOverride > env default', async () => {
    const { db, guildConfig, imageService, generateSpy } = createModelSwitchTestCtx();

    // 1. Default env model (V5)
    const r1 = await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, solo',
    });
    expect(r1.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V5_FULL }),
    );

    // 2. Guild admin override (V4.5)
    const gCfg = guildConfig.getOrCreate('g1');
    guildConfig.updateImageGen('g1', { ...gCfg.imageGen, modelOverride: IMAGE_MODEL_V45_FULL });
    const r2 = await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, solo',
    });
    expect(r2.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );

    // 3. User preference overrides guild default (V5 pinned by user)
    imageService.updateUserPrefs('g1', 'u1', { model: IMAGE_MODEL_V5_FULL });
    const r3 = await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, solo',
    });
    expect(r3.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V5_FULL }),
    );

    // 4. Explicit per-call input.model overrides userPrefs without mutating userPrefs
    const r4 = await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, solo',
      model: IMAGE_MODEL_V45_FULL,
    });
    expect(r4.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );
    expect(imageService.getUserPrefs('g1', 'u1').model).toBe(IMAGE_MODEL_V5_FULL);

    db.close();
  });

  it('cycles model in user workbench within <=5 ActionRows, uses it for create/history_pick, and preserves card model on reroll', async () => {
    const { db, ctx, imageService, generateSpy } = createModelSwitchTestCtx();
    const adminActor: MenuActor = {
      id: 'u1',
      displayName: 'Alice',
      avatarUrl: 'https://example.com/a.png',
      isAdmin: true,
    };

    // Seed 1 history record so history dropdown row is active -> verify <= 5 rows & <= 5 buttons/row
    await imageService.generateImage({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      prompt: '1girl, history seed',
      model: IMAGE_MODEL_V5_FULL,
    });

    const wbInitial = buildUserImageMenuView(ctx, 'g1', adminActor, undefined, undefined);
    expect(wbInitial.components.length).toBeLessThanOrEqual(5);
    for (const row of wbInitial.components) {
      const json = row.toJSON() as APIActionRowComponent<APIMessageActionRowComponent>;
      expect(json.components.length).toBeLessThanOrEqual(5);
    }

    // Click 1: null (server default V5) -> NAI V4.5 Full (0点数)
    await handleImageButton(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:pref_model_cycle',
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        update: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction,
      ctx,
    );
    expect(imageService.getUserPrefs('g1', 'u1').model).toBe(IMAGE_MODEL_V45_FULL);

    // Submitting modal_create uses user's V4.5 preference
    await handleImageModal(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:modal_create',
        isFromMessage: () => false,
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        fields: {
          getTextInputValue: (id: string) => {
            if (id === 'prompt') return '1girl, v45 test';
            if (id === 'params') return '28 | 5.0';
            return '';
          },
        },
        deferReply: vi.fn(async () => undefined),
        editReply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ModalSubmitInteraction,
      ctx,
    );
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );
    const v45RecId = imageService.listUserRecent('g1', 'u1', 1)[0]!.id;

    // Click 2: NAI V4.5 Full -> NAI V5 Full (explicit pin)
    await handleImageButton(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:pref_model_cycle',
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        update: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction,
      ctx,
    );
    expect(imageService.getUserPrefs('g1', 'u1').model).toBe(IMAGE_MODEL_V5_FULL);

    // Reroll on the V4.5 card still preserves that card's V4.5 model!
    await handleImageButton(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: `img:reroll:${v45RecId}`,
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        deferReply: vi.fn(async () => undefined),
        editReply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction,
      ctx,
    );
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );

    // Picking a record from workbench history (img:history_pick) opens modal_edit with :pref so submitting uses current workbench model (V5)
    let capturedHistModalCustomId = '';
    await handleImageStringSelect(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:history_pick',
        values: [String(v45RecId)],
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        showModal: vi.fn(async (modal: { toJSON: () => { custom_id: string } }) => {
          capturedHistModalCustomId = modal.toJSON().custom_id;
        }),
      } as unknown as StringSelectMenuInteraction,
      ctx,
    );
    expect(capturedHistModalCustomId).toContain('pref');

    await handleImageModal(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: capturedHistModalCustomId,
        isFromMessage: () => false,
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        fields: {
          getTextInputValue: (id: string) => {
            if (id === 'prompt') return '1girl, redrawn on workbench model';
            if (id === 'aspectRatio') return '2:3';
            if (id === 'params') return '28 | 5.0';
            return '';
          },
        },
        deferReply: vi.fn(async () => undefined),
        editReply: vi.fn(async () => undefined),
        followUp: vi.fn(async () => undefined),
      } as unknown as ModalSubmitInteraction,
      ctx,
    );
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V5_FULL }),
    );

    // Click 3: NAI V5 Full -> null (back to following server default)
    await handleImageButton(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'img:pref_model_cycle',
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        update: vi.fn(async () => undefined),
      } as unknown as ButtonInteraction,
      ctx,
    );
    expect(imageService.getUserPrefs('g1', 'u1').model).toBeNull();

    db.close();
  });

  it('exposes model choice on /draw and /img2img slash commands and forwards chosen model', async () => {
    const { db, ctx, generateSpy } = createModelSwitchTestCtx();

    const drawJson = drawCommand.data.toJSON();
    const drawModelOpt = drawJson.options?.find((o) => o.name === 'model');
    expect(drawModelOpt).toBeDefined();
    expect(img2imgCommand.data.toJSON().options?.find((o) => o.name === 'model')).toBeDefined();

    await drawCommand.execute(
      {
        guildId: 'g1',
        channelId: 'c1',
        inCachedGuild: () => true,
        member: makeMember('u1'),
        user: { id: 'u1', displayName: 'Alice', displayAvatarURL: () => 'https://example.com/a.png' },
        options: {
          getString: (name: string) => {
            if (name === 'prompt') return '1girl, summer dress';
            if (name === 'model') return IMAGE_MODEL_V45_FULL;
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

    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );

    db.close();
  });

  it('switches server default model via admin_image dropdown and selfie model via admin_ai selfie button', async () => {
    const { db, guildConfig, imageService, generateSpy, ctx } = createModelSwitchTestCtx();
    const adminActor: MenuActor = {
      id: 'admin1',
      displayName: 'Admin',
      avatarUrl: 'https://example.com/a.png',
      isAdmin: true,
      isSuperAdmin: true,
    };

    const adminImgView = buildAdminImageView(ctx, 'g1', adminActor, undefined, 'basic');
    expect(adminImgView.components.length).toBeLessThanOrEqual(5);
    const firstSelect = adminImgView.components[0]?.toJSON()
      .components[0] as APIStringSelectComponent;
    expect(firstSelect.custom_id).toBe('menu:admin_img_model_select');

    // Route admin_img_model_select -> switch server default to V4.5
    const imgSelectUpdate = vi.fn(async () => undefined);
    await routeInteraction(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'menu:admin_img_model_select',
        values: [IMAGE_MODEL_V45_FULL],
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        member: makeMember('admin1', true),
        user: { id: 'admin1', username: 'admin1', displayName: 'Admin', displayAvatarURL: () => 'https://example.com/a.png' },
        update: imgSelectUpdate,
      } as unknown as StringSelectMenuInteraction,
      ctx,
    );
    expect(guildConfig.getOrCreate('g1').imageGen.modelOverride).toBe(IMAGE_MODEL_V45_FULL);
    expect(imgSelectUpdate).toHaveBeenCalledTimes(1);

    // Selfie defaults to server imageGen model (now V4.5) when selfie.modelOverride is null
    const s1 = await imageService.generateOcSelfie({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u2',
      prompt: '1girl, solo, smile',
      negativePrompt: 'lowres',
      charCaptions: [{ char_caption: 'girl, white hair,' }],
      aspectRatio: '2:3',
      isAdmin: true,
    });
    expect(s1.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V45_FULL }),
    );

    // Selfie admin tab has <= 5 rows & <= 5 buttons/row, and cycling selfie model pins V5 independently
    const selfieAdminView = buildAdminAiView(ctx, 'g1', adminActor, undefined, 'selfie');
    expect(selfieAdminView.components.length).toBeLessThanOrEqual(5);
    for (const row of selfieAdminView.components) {
      const json = row.toJSON() as APIActionRowComponent<APIMessageActionRowComponent>;
      expect(json.components.length).toBeLessThanOrEqual(5);
    }

    const selfieBtnUpdate = vi.fn(async () => undefined);
    await routeInteraction(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'menu:admin:ai_cycle_selfie_model',
        isChatInputCommand: () => false,
        isButton: () => true,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        member: makeMember('admin1', true),
        user: { id: 'admin1', username: 'admin1', displayName: 'Admin', displayAvatarURL: () => 'https://example.com/a.png' },
        update: selfieBtnUpdate,
      } as unknown as ButtonInteraction,
      ctx,
    );
    // Since server default is currently V4.5, cycling from null jumps to V5 first!
    expect(guildConfig.getOrCreate('g1').ai.selfie.modelOverride).toBe(IMAGE_MODEL_V5_FULL);

    const s2 = await imageService.generateOcSelfie({
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u2',
      prompt: '1girl, solo, smile',
      negativePrompt: 'lowres',
      charCaptions: [{ char_caption: 'girl, white hair,' }],
      aspectRatio: '2:3',
      isAdmin: true,
    });
    expect(s2.ok).toBe(true);
    expect(generateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: IMAGE_MODEL_V5_FULL }),
    );

    // Reset admin_img_model_select back to 'default' -> clears modelOverride to null
    await routeInteraction(
      {
        guildId: 'g1',
        channelId: 'c1',
        customId: 'menu:admin_img_model_select',
        values: ['default'],
        isChatInputCommand: () => false,
        isButton: () => false,
        isStringSelectMenu: () => true,
        isUserSelectMenu: () => false,
        isRoleSelectMenu: () => false,
        isChannelSelectMenu: () => false,
        isModalSubmit: () => false,
        isRepliable: () => true,
        replied: false,
        deferred: false,
        inCachedGuild: () => true,
        member: makeMember('admin1', true),
        user: { id: 'admin1', username: 'admin1', displayName: 'Admin', displayAvatarURL: () => 'https://example.com/a.png' },
        update: vi.fn(async () => undefined),
      } as unknown as StringSelectMenuInteraction,
      ctx,
    );
    expect(guildConfig.getOrCreate('g1').imageGen.modelOverride).toBeNull();

    db.close();
  });
});
