import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Client, Message } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../src/core/context.js';
import { createDatabase } from '../../src/db/database.js';
import { AiMemoryRepo } from '../../src/db/repositories/aiMemoryRepo.js';
import { GuildConfigRepo } from '../../src/db/repositories/guildConfigRepo.js';
import { handleMessageCreate, resetAiRuntimeGuards } from '../../src/events/messageCreate.js';
import {
  AiOcPresetStore,
  listBuiltinOcPoses,
} from '../../src/services/ai/selfie/selfiePresetStore.js';
import {
  buildOcChatStatusPrompt,
  hasExplicitSelfieRequest,
  inferOcSelfieSpecFromTurn,
} from '../../src/services/ai/selfie/selfieTurnInference.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import {
  DEFAULT_AI_SELFIE_CONFIG,
  V5_GRAPHIC_UC,
  V5_SOLO_UC,
  V5_STICKER_UC,
  V5_WATERCOLOR_UC,
  type AiOcProfile,
  type OcOutfitPreset,
  type OcPosePreset,
  type SelfieSkillSpec,
} from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';
import {
  hasExplicitDuoIntent,
  hasExplicitUserNsfwIntent,
  stripSelfieSkillTags,
} from '../../src/services/ai/selfie/selfieTagParser.js';
import { resetPoseRotationState } from '../../src/services/ai/selfie/selfiePoseSelector.js';
import {
  resolveActiveOcOutfit,
  resolveActiveOcProfile,
} from '../../src/services/ai/selfie/selfieOutfitsAndOotd.js';
import {
  FALLBACK_OC_POSES,
  loadOcPosesFromDisk,
} from '../../src/services/ocPoseCatalog.js';

const HAS_EXTERNAL_POSES_FILE = fs.existsSync(path.resolve('./data/ai-packs/oc-poses.json'));
import { inferDuoCouplingPosition } from '../../src/services/ai/selfie/selfieBodyFocus.js';
import { AiPackStore } from '../../src/services/ai/packs/packDiskStore.js';
import { AiService, cleanAiOutput } from '../../src/services/aiService.js';
import { ImageClient } from '../../src/services/imageClient.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { createTestCtx } from '../helpers/testContext.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const TINY_PNG_B64 = TINY_PNG_BYTES.toString('base64');

const SAMPLE_OC_ALPHA: AiOcProfile = {
  id: 'azure_scholar',
  name: '📘 苍蓝书院少女（测试自设A）',
  description: '短蓝发、琥珀眼、银丝眼镜、学院披肩与百褶裙',
  visualSummaryZh: '齐肩深蓝短发、琥珀色眼眸、细框银丝眼镜，身穿藏青披肩上衣、白衬衫与格纹百褶短裙',
  appearance:
    'girl, shoulder-length navy blue hair, soft bangs, bright amber eyes, thin silver-rimmed glasses, fair skin, slender figure,',
  costumePortrait: 'white collared blouse, navy ribbon tie, navy capelet over shoulders,',
  costumeUpper:
    'white collared blouse, navy ribbon tie, navy capelet over shoulders, plaid pleated mini skirt, white knee-high socks,',
  costumeFull:
    'white collared blouse, navy ribbon tie, navy capelet over shoulders, plaid pleated mini skirt, white knee-high socks, brown leather loafers,',
  silhouetteGuard: '-1.2::hoodie, baseball cap::,',
  defaultThemeHint: 'sunlit wooden classroom desk, soft afternoon window light',
};

const SAMPLE_OC_BETA: AiOcProfile = {
  id: 'amber_ranger',
  name: '🍂 琥珀林游侠（测试自设B）',
  description: '亚麻高马尾、翡翠眼、皮质肩甲与长靴',
  visualSummaryZh: '亚麻色高马尾、翡翠绿眼眸，身穿墨绿短披风、米白亚麻衬衫与深棕皮靴',
  appearance:
    'girl, long flaxen hair in high ponytail, emerald green eyes, braided side strand, fair skin, athletic slender figure,',
  costumePortrait: 'cream linen tunic collar, dark green short hooded cloak, brass clasp,',
  costumeUpper:
    'cream linen tunic, dark green short hooded cloak, brown leather belt with pouches, dark shorts,',
  costumeFull:
    'cream linen tunic, dark green short hooded cloak, brown leather belt with pouches, dark shorts, knee-high brown leather boots,',
  silhouetteGuard: '-1.2::modern jacket, sneakers::,',
  defaultThemeHint: 'sun-dappled pine forest clearing, warm golden breeze',
};

function createFullCtx(params: {
  llmClient: LlmClient;
  imageClient: ImageClient;
  packStore?: AiPackStore;
}): AppContext {
  return createTestCtx({
    llmClient: params.llmClient,
    imageClient: params.imageClient,
    aiPackStore: params.packStore,
  });
}

describe('OC Selfie Library & NovelAI V5 Pipeline SOP Compiler', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetAiRuntimeGuards();
    resetPoseRotationState();
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('loads private OC presets from external JSON store with mtime hot-reload and falls back cleanly to custom OC', () => {
    expect(DEFAULT_AI_SELFIE_CONFIG.enabled).toBe(true);
    expect(DEFAULT_AI_SELFIE_CONFIG.ocPreset).toBe('auto');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-presets-'));
    tempDirs.push(tmpDir);
    const presetFile = path.join(tmpDir, 'oc-presets.json');

    // Missing file returns empty list and resolves cleanly to custom OC
    const store = new AiOcPresetStore(presetFile);
    expect(store.listProfiles()).toEqual([]);
    const fallbackResolved = resolveActiveOcProfile(DEFAULT_AI_SELFIE_CONFIG, store.listProfiles());
    expect(fallbackResolved.id).toBe('custom');
    expect(fallbackResolved.appearance.startsWith('girl,')).toBe(true);

    // Writing external preset file loads & normalizes profiles dynamically
    fs.writeFileSync(
      presetFile,
      JSON.stringify({
        schemaVersion: 1,
        profiles: [
          {
            ...SAMPLE_OC_ALPHA,
            appearance: `1girl, ${SAMPLE_OC_ALPHA.appearance}`,
          },
          SAMPLE_OC_BETA,
        ],
      }),
      'utf8',
    );
    const loaded = store.listProfiles();
    expect(loaded).toHaveLength(2);
    expect(loaded[0]?.id).toBe('azure_scholar');
    expect(loaded[0]?.appearance.startsWith('girl,')).toBe(true);
    expect(loaded[0]?.appearance).not.toMatch(/\b1girl\b/i);

    // 'auto' picks first external profile; explicit ID picks matching profile
    const autoResolved = resolveActiveOcProfile(DEFAULT_AI_SELFIE_CONFIG, loaded);
    expect(autoResolved.id).toBe('azure_scholar');

    const betaResolved = resolveActiveOcProfile(
      { ...DEFAULT_AI_SELFIE_CONFIG, ocPreset: 'amber_ranger' },
      loaded,
    );
    expect(betaResolved.id).toBe('amber_ranger');

    // Explicit custom normalizes count tag and fills missing upper/full tiers
    const customResolved = resolveActiveOcProfile(
      {
        ...DEFAULT_AI_SELFIE_CONFIG,
        ocPreset: 'custom',
        customOc: {
          name: '测试自设',
          appearance: '1girl, short black hair, golden eyes',
          costumePortrait: 'black turtleneck collar',
          costumeUpper: '',
          costumeFull: '',
          silhouetteGuard: '-1.2::hat::,',
        },
      },
      loaded,
    );
    expect(customResolved.id).toBe('custom');
    expect(customResolved.appearance.startsWith('girl,')).toBe(true);
    expect(customResolved.appearance).not.toMatch(/\b1girl\b/i);
    expect(customResolved.costumeUpper).toBe('black turtleneck collar,');
    expect(customResolved.costumeFull).toBe('black turtleneck collar,');
  });

  it('loads external oc-poses.json via loadOcPosesFromDisk with mtime hot-reload, malformed-entry filtering, fallback, and AiOcPresetStore sibling merge', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-poses-reload-'));
    tempDirs.push(tmpDir);
    const posesFile = path.join(tmpDir, 'oc-poses.json');
    const presetsFile = path.join(tmpDir, 'oc-presets.json');

    // 1. Missing file falls back cleanly to FALLBACK_OC_POSES
    expect(loadOcPosesFromDisk(posesFile)).toBe(FALLBACK_OC_POSES);

    // 2. Empty poses array or invalid JSON also falls back to FALLBACK_OC_POSES
    fs.writeFileSync(posesFile, JSON.stringify({ version: '1.0.0', poses: [] }), 'utf8');
    expect(loadOcPosesFromDisk(posesFile)).toBe(FALLBACK_OC_POSES);
    fs.writeFileSync(posesFile, '{not valid json', 'utf8');
    expect(loadOcPosesFromDisk(posesFile)).toBe(FALLBACK_OC_POSES);

    // 3. Valid wrapped `{ version, poses }` skips malformed items and loads valid entries
    const poseA: OcPosePreset = {
      id: 'disk_pose_a',
      name: '磁盘动作A',
      cluster: 'stand_casual',
      tier: 'sfw',
      framing: 'full',
      defaultAngle: 'front',
      keywordsZh: ['磁盘动作'],
      actionTags: 'standing relaxed, gentle smile, looking at viewer',
      sentence: 'The girl stands relaxed with a gentle smile,',
    };
    const poseB: OcPosePreset = {
      id: 'disk_pose_b',
      name: '磁盘动作B',
      cluster: 'cute_heart',
      tier: 'sfw',
      framing: 'upper',
      defaultAngle: 'three_quarter',
      keywordsZh: ['磁盘比心'],
      actionTags: 'heart hands, bright wink, looking at viewer',
      sentence: 'The girl makes a bright heart gesture with both hands,',
    };
    fs.writeFileSync(
      posesFile,
      JSON.stringify({
        version: '1.0.0',
        poses: [
          poseA,
          { id: 'bad_missing_sentence', actionTags: 'smile' },
          { id: 'bad_tier', tier: 'invalid_tier', cluster: 'stand_casual', framing: 'upper', defaultAngle: 'front', actionTags: 'a', sentence: 'b,' },
        ],
      }),
      'utf8',
    );
    const loadedV1 = loadOcPosesFromDisk(posesFile);
    expect(loadedV1).toHaveLength(1);
    expect(loadedV1[0]?.id).toBe('disk_pose_a');

    // 4. Raw array format + mtime hot-reload picks up added pose immediately
    const futureSec = Math.floor(Date.now() / 1000) + 10;
    fs.writeFileSync(posesFile, JSON.stringify([poseA, poseB]), 'utf8');
    fs.utimesSync(posesFile, futureSec, futureSec);
    const loadedV2 = loadOcPosesFromDisk(posesFile);
    expect(loadedV2.map((p) => p.id)).toEqual(['disk_pose_a', 'disk_pose_b']);

    // 5. AiOcPresetStore merges sibling oc-poses.json with oc-presets.json `poses` overrides by id & hot-reloads sibling changes
    fs.writeFileSync(
      presetsFile,
      JSON.stringify({
        schemaVersion: 2,
        profiles: [SAMPLE_OC_ALPHA],
        poses: [
          { ...poseA, actionTags: 'overridden pose a tags, warm smile' },
          {
            id: 'pack_extra_pose',
            name: '扩展动作',
            cluster: 'cute_peace',
            tier: 'sfw',
            framing: 'upper',
            defaultAngle: 'front',
            keywordsZh: ['扩展动作'],
            actionTags: 'peace sign, cheerful grin',
            sentence: 'The girl flashes a cheerful peace sign,',
          },
        ],
      }),
      'utf8',
    );
    const store = new AiOcPresetStore(presetsFile);
    const merged1 = store.listPoses();
    expect(merged1.map((p) => p.id)).toEqual(['disk_pose_a', 'disk_pose_b', 'pack_extra_pose']);
    expect(merged1.find((p) => p.id === 'disk_pose_a')?.actionTags).toContain('overridden pose a tags');

    // Updating ONLY sibling oc-poses.json triggers AiOcPresetStore reload without touching oc-presets.json
    const poseC: OcPosePreset = {
      id: 'disk_pose_c',
      name: '磁盘动作C',
      cluster: 'sit_relaxed',
      tier: 'sfw',
      framing: 'full',
      defaultAngle: 'front',
      keywordsZh: ['磁盘坐姿'],
      actionTags: 'sitting calmly, warm smile',
      sentence: 'The girl sits calmly with a warm smile,',
    };
    fs.writeFileSync(posesFile, JSON.stringify({ version: '1.1.0', poses: [poseA, poseB, poseC] }), 'utf8');
    fs.utimesSync(posesFile, futureSec + 5, futureSec + 5);
    const merged2 = store.listPoses();
    expect(merged2.map((p) => p.id)).toEqual([
      'disk_pose_a',
      'disk_pose_b',
      'disk_pose_c',
      'pack_extra_pose',
    ]);
  });

  it('strips hallucinated [SELFIE: {...}] and [OC_IMAGE: ...] tags cleanly including multiline JSON and nested brackets', () => {
    const raw = [
      '刚泡好茶你就来要照片，拿去看吧',
      '[SELFIE: {',
      '  "framing": "upper",',
      '  "aspect": "3:2",',
      '  "style": "anime",',
      '  "scene": "sunlit wooden veranda, ceramic teacup, rising steam",',
      '  "action": "sitting on veranda edge, [holding cup] with both hands, relaxed smile, looking at viewer",',
      '  "sentence": "The girl sits on a sunlit wooden veranda holding a warm ceramic teacup."',
      '}]',
      '[OC_IMAGE: shorthand prompt remnant]',
    ].join('\n');

    const cleaned = cleanAiOutput(raw, '白虎姬');
    expect(cleaned).toBe('刚泡好茶你就来要照片，拿去看吧');
    expect(stripSelfieSkillTags(raw)).not.toContain('SELFIE');
    expect(stripSelfieSkillTags(raw)).not.toContain('OC_IMAGE');
    expect(stripSelfieSkillTags(raw).trim()).toBe('刚泡好茶你就来要照片，拿去看吧');
  });

  it('infers duo coupling closeup position from pool: pose hints and expanded rear pose IDs before corpus fallback', () => {
    const neutralCorpus = '整根没入交合处特写';
    expect(
      inferDuoCouplingPosition(neutralCorpus, 'pool:duo_p013,duo_p072,duo_p082,duo_p081'),
    ).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'pool:duo_p023,duo_p018,duo_p062')).toBe(
      'cowgirl',
    );
    expect(inferDuoCouplingPosition(neutralCorpus, 'pool:duo_p003,duo_p074,duo_p075')).toBe(
      'missionary',
    );
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p081')).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p082')).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p072')).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p080')).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p053')).toBe('doggystyle');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p062')).toBe('cowgirl');
    expect(inferDuoCouplingPosition(neutralCorpus, 'duo_p009')).toBe('cowgirl');
    expect(inferDuoCouplingPosition('从背后扶着腰顶进去交合处特写')).toBe('doggystyle');
    expect(inferDuoCouplingPosition('跨坐在你身上往下沉交合处特写')).toBe('cowgirl');
    expect(inferDuoCouplingPosition(neutralCorpus)).toBe('missionary');
  });

  it('compiles framing-matched costume tiers, UC presets, animal ear guards, impasto anti-doll guard, and sticker pack rules', () => {
    const oc = SAMPLE_OC_ALPHA;

    // 1. Portrait shot -> OC_COSTUME_PORTRAIT + 1:1 + V5_SOLO_UC
    const portrait = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'portrait',
        scene: 'falling petals, sunlit window',
        action: 'head tilt, hand on own cheek, open mouth smile, blush, looking at viewer',
        sentence: 'The girl tilts her head gently while smiling warmly at the viewer.',
      },
      userContent: '发张自拍看看',
      allowNsfw: true,
    });
    expect(portrait.aspectRatio).toBe('1:1');
    expect(portrait.steps).toBe(28);
    expect(portrait.scale).toBe(5.0);
    expect(portrait.cfgRescale).toBeCloseTo(0.12, 2);
    expect(portrait.qualityToggle).toBe(true);
    expect(portrait.ucPreset).toBe(0);
    expect(portrait.spoiler).toBe(false);
    expect(portrait.prompt.startsWith('0.66::artist:toosaka asagi::')).toBe(true);
    expect(portrait.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 1girl, solo,');
    expect(portrait.prompt).not.toContain('nsfw');
    expect(portrait.prompt).not.toContain('bare breasts');
    expect(portrait.prompt).toContain('portrait, close-up, upper body');
    expect(portrait.prompt).toContain('-1.2::hoodie, baseball cap::');
    expect(portrait.charCaptions).toHaveLength(1);
    expect(portrait.charCaptions[0]?.char_caption).toBe(`${oc.appearance}\n${oc.costumePortrait}`);
    expect(portrait.negativePrompt).toContain('extra characters');
    expect(portrait.negativePrompt).toContain('greasy skin, shiny plastic skin');
    expect(portrait.negativePrompt).not.toContain('0.85::closed mouth');

    // 2. Full body with animal -> OC_COSTUME_FULL + omit solo + animal ear/tail guard + cropped feet guard
    const catFull = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'full',
        aspect: '2:3',
        animal: 'fluffy calico cat',
        scene: 'stone garden path, warm afternoon sunlight',
        action: 'squatting, reaching one hand out to pet cat, tender smile',
      },
      userContent: '拍张你在院子里撸猫的全身照',
      allowNsfw: true,
    });
    expect(catFull.aspectRatio).toBe('2:3');
    expect(catFull.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 1girl, fluffy calico cat,');
    expect(catFull.prompt).not.toMatch(/\bsolo\b/);
    expect(catFull.prompt).toContain('cat ears on girl');
    expect(catFull.prompt).toContain('animal ears on girl');
    expect(catFull.prompt).toContain('tail on girl');
    expect(catFull.prompt).toContain('cropped feet');
    expect(catFull.charCaptions[0]?.char_caption).toBe(`${oc.appearance}\n${oc.costumeFull}`);

    // 3. Impasto style -> mandatory anti-Western-doll guard
    const impasto = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'upper',
        style: 'impasto',
        scene: 'antique brass lantern, dark wooden hall',
        action: 'standing, slight smile, looking at viewer',
      },
      userContent: '画一张厚涂油画风的你',
      allowNsfw: true,
    });
    expect(impasto.prompt).toContain('thick impasto highlights');
    expect(impasto.prompt).toContain(
      '-2.0::realistic, photorealistic, western oil portrait, nosebleed, realistic nose, 3d, doll::',
    );
    expect(impasto.negativePrompt).toBe(V5_SOLO_UC);

    // 4. Watercolor & Nihonga -> V5_WATERCOLOR_UC & V5_GRAPHIC_UC
    const watercolor = compileOcSelfiePrompt({
      oc,
      spec: { framing: 'upper', style: 'watercolor', scene: 'misty spring plum branch' },
      userContent: '水彩风的你',
      allowNsfw: true,
    });
    expect(watercolor.negativePrompt).toBe(V5_WATERCOLOR_UC);
    expect(watercolor.negativePrompt).not.toContain('blank page');

    const nihonga = compileOcSelfiePrompt({
      oc,
      spec: { framing: 'upper', style: 'nihonga', scene: 'gold leaf byobu screen' },
      userContent: '岩彩金箔风的你',
      allowNsfw: true,
    });
    expect(nihonga.negativePrompt).toBe(V5_GRAPHIC_UC);

    // 5. 2x2 Sticker Pack -> V5_STICKER_UC (no extra characters / multiple views in UC) + 1:1
    const stickers = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'sticker_pack',
        action: 'waving cheerfully, pouting grumpy face, sipping tea, surprised blush',
      },
      userContent: '给我发一套你的Q版四格表情包',
      allowNsfw: true,
    });
    expect(stickers.aspectRatio).toBe('1:1');
    expect(stickers.prompt).toContain(
      'four separate die-cut chibi stickers arranged neatly in a 2x2 layout',
    );
    expect(stickers.prompt).toContain('comic panels, speech bubble');
    expect(stickers.negativePrompt).toBe(V5_STICKER_UC);
    expect(stickers.negativePrompt).not.toContain('extra characters');
    expect(stickers.negativePrompt).not.toContain('multiple views');
    expect(stickers.charCaptions[0]?.char_caption).toBe(`${oc.appearance}\n${oc.costumeUpper}`);
  });

  it('enforces dual-gate SFW default vs explicit R18 + automatic spoiler mask', () => {
    const oc = SAMPLE_OC_BETA;

    expect(hasExplicitUserNsfwIntent('发张自拍看看')).toBe(false);
    expect(hasExplicitUserNsfwIntent('来张不打码的R18涩图看看')).toBe(true);

    // Hallucinated nsfw:true on innocent user request MUST stay SFW
    const guardedSfw = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'portrait',
        scene: 'warm candlelit library, nude, nipples',
        action: 'gentle smile',
        nsfw: true,
      },
      userContent: '发张看书的自拍',
      allowNsfw: true,
    });
    expect(guardedSfw.nsfw).toBe(false);
    expect(guardedSfw.spoiler).toBe(false);
    expect(guardedSfw.prompt).not.toContain('nsfw');
    expect(guardedSfw.prompt).not.toContain('nude');
    expect(guardedSfw.prompt).not.toContain('nipples');

    // Genuine explicit NSFW user request + allowNsfw:true -> injects uncensored R18 + auto spoiler
    const allowedR18 = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'upper',
        scene: 'dim bedroom, warm bedside lamp',
        action: 'blushing, shy gaze, looking at viewer',
        outfit: 'open white lace lingerie, bare breasts, nipples',
        nsfw: true,
      },
      userContent: '发张R18涩图自拍看看',
      allowNsfw: true,
    });
    expect(allowedR18.nsfw).toBe(true);
    expect(allowedR18.spoiler).toBe(true);
    expect(allowedR18.prompt.startsWith('0.66::artist:toosaka asagi::')).toBe(true);
    expect(allowedR18.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, nsfw, 1girl, solo,');
    expect(allowedR18.prompt).toContain('A bright airy anime illustration with delicate colored lineart and soft translucent cel shading');
    expect(allowedR18.prompt).toContain('Clear morning sunlight from the right side window casts faint lavender-pink shadows');
    expect(allowedR18.prompt).toContain('1.25::half-closed eyes, heart-shaped pupils, watery eyes');
    expect(allowedR18.qualityToggle).toBe(true);
    expect(allowedR18.ucPreset).toBe(0);
    expect(allowedR18.prompt).not.toContain('rating:explicit');
    expect(allowedR18.prompt).toContain('-1.5::censored, mosaic censoring, bar censor::');
    expect(allowedR18.negativePrompt).toContain('mosaic censoring');
    expect(allowedR18.charCaptions[0]?.char_caption).toContain('sparkling eyes, detailed eyes, long eyelashes');
    expect(allowedR18.charCaptions[0]?.char_caption).toContain('fine hair strands');
    expect(allowedR18.charCaptions[0]?.char_caption).toContain('very pale white skin, subtle dewy sheen on collarbone and breasts, sweat, shiny wet skin');
    expect(allowedR18.charCaptions[0]?.char_caption).not.toMatch(/\b(?:slender figure|medium breasts|small breasts)\b/i);
    expect(allowedR18.charCaptions[0]?.char_caption).toContain('smooth dewy skin');
    expect(allowedR18.charCaptions[0]?.char_caption).toContain('open white lace lingerie');
    // Custom outfit should not include default silhouetteGuard
    expect(allowedR18.prompt).not.toContain('modern jacket');

    // When allowNsfw:false -> stays SFW even if user asks for R18
    const blockedR18 = compileOcSelfiePrompt({
      oc,
      spec: {
        framing: 'upper',
        scene: 'bedroom',
        outfit: 'nude, topless',
        nsfw: true,
      },
      userContent: '发张R18涩图自拍看看',
      allowNsfw: false,
    });
    expect(blockedR18.nsfw).toBe(false);
    expect(blockedR18.prompt).not.toContain('rating:explicit');
    expect(blockedR18.charCaptions[0]?.char_caption).toBe(`${oc.appearance}\n${oc.costumeUpper}`);
  });

  it('triggers end-to-end in handleMessageCreate with external oc-presets.json across non-draw channels, applies spoiler on R18, and degrades gracefully on cooldown', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-packs-selfie-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 1, profiles: [SAMPLE_OC_ALPHA, SAMPLE_OC_BETA] }),
      'utf8',
    );

    let llmReplyContent =
      '刚在走廊吹风，随手拍一张给你。\n[SELFIE: {"framing":"portrait","aspect":"1:1","style":"anime","scene":"sunlit courtyard, warm afternoon light","action":"head tilt, gentle smile, looking at viewer"}]';
    let capturedImageBody: Record<string, unknown> | null = null;

    const llmClient = new LlmClient(
      { baseUrl: 'https://llm.local/v1', apiKey: 'sk-llm', model: 'demo-llm', timeoutMs: 5000 },
      {
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              model: 'demo-llm',
              choices: [{ message: { content: llmReplyContent } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      },
    );

    const imageClient = new ImageClient(
      {
        baseUrl: 'https://img.local/v1',
        apiKey: 'sk-img',
        model: 'nai/nai-diffusion-5-full',
        timeoutMs: 10_000,
        maxRetries: 0,
      },
      {
        fetchFn: async (_url, init) => {
          capturedImageBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    );

    const ctx = createFullCtx({ llmClient, imageClient, packStore });

    // Lock /draw strictly to #draw-only so we verify chat selfie STILL works in #general-chat!
    const cfg = ctx.repos.guildConfig.getOrCreate('g1');
    ctx.repos.guildConfig.updateImageGen('g1', {
      ...cfg.imageGen,
      allowedChannelIds: ['draw-only-chan'],
    });
    ctx.repos.guildConfig.updateAi('g1', {
      ...cfg.ai,
      selfie: {
        ...cfg.ai.selfie,
        enabled: true,
        cooldownSec: 60,
        autoChannelIds: ['wenai-chan'],
      },
    });

    const fakeClient = { user: { id: 'bot-1' } } as unknown as Client;
    const reply1 = vi.fn(async () => undefined);

    await handleMessageCreate(
      fakeClient,
      {
        id: 'msg-selfie-1',
        channelId: 'general-chat',
        content: '<@bot-1> 发张自拍看看',
        createdTimestamp: Date.now(),
        author: { id: 'u1', bot: false, username: 'u1' },
        member: { displayName: '群友A' },
        guild: { id: 'g1', members: { cache: new Map() } },
        mentions: { users: new Map([['bot-1', { id: 'bot-1' }]]) },
        attachments: new Map(),
        embeds: [],
        reference: null,
        channel: {
          isTextBased: () => true,
          isSendable: () => true,
          sendTyping: vi.fn(async () => undefined),
          messages: { fetch: vi.fn(async () => new Map()) },
        },
        reply: reply1,
      } as unknown as Message,
      ctx,
    );

    expect(reply1).toHaveBeenCalledTimes(1);
    const payload1 = (
      reply1.mock.calls[0] as unknown as [
        { content: string; files?: Array<{ name?: string }> },
      ]
    )[0];
    expect(payload1.content).toBe('刚在走廊吹风，随手拍一张给你。');
    expect(payload1.content).not.toContain('[SELFIE:');
    expect(payload1.files).toHaveLength(1);
    expect(payload1.files?.[0]?.name).toMatch(/^oc-selfie-\d+\.png$/);

    // Check NAI V5 payload sent to ImageClient uses external OC preset #1 (auto)
    expect(capturedImageBody?.['aspect_ratio']).toBe('2:3');
    expect(capturedImageBody?.['steps']).toBe(28);
    expect(capturedImageBody?.['scale']).toBe(5);
    expect(capturedImageBody?.['sampler']).toBe('k_euler_ancestral');
    expect(capturedImageBody?.['noise_schedule']).toBe('karras');
    expect(Number(capturedImageBody?.['cfg_rescale'] ?? 0)).toBeGreaterThan(0);
    const sentChars = capturedImageBody?.['char_captions'] as Array<{ char_caption: string }>;
    expect(sentChars).toHaveLength(1);
    expect(sentChars[0]?.char_caption).toContain('thin silver-rimmed glasses');

    // Second immediate selfie by same non-admin user hits selfie cooldown -> text still replies cleanly!
    resetAiRuntimeGuards();
    const reply2 = vi.fn(async () => undefined);
    await handleMessageCreate(
      fakeClient,
      {
        id: 'msg-selfie-2',
        channelId: 'general-chat',
        content: '<@bot-1> 再发一张自拍',
        createdTimestamp: Date.now() + 6000,
        author: { id: 'u1', bot: false, username: 'u1' },
        member: { displayName: '群友A' },
        guild: { id: 'g1', members: { cache: new Map() } },
        mentions: { users: new Map([['bot-1', { id: 'bot-1' }]]) },
        attachments: new Map(),
        embeds: [],
        reference: null,
        channel: {
          isTextBased: () => true,
          isSendable: () => true,
          sendTyping: vi.fn(async () => undefined),
          messages: { fetch: vi.fn(async () => new Map()) },
        },
        reply: reply2,
      } as unknown as Message,
      ctx,
    );
    const payload2 = (
      reply2.mock.calls[0] as unknown as [{ content: string; files?: unknown[] }]
    )[0];
    expect(payload2.content).toContain('刚在走廊吹风，随手拍一张给你。');
    expect(payload2.content).toContain('冷却');
    expect(payload2.files).toBeUndefined();

    // Explicit R18 request from another user attaches SPOILER_ prefixed / spoiler-flagged attachment
    llmReplyContent =
      '真是拿你没办法，偷偷看一眼不许外传。\n[SELFIE: {"framing":"upper","aspect":"2:3","scene":"dim bedroom, warm lamp","action":"blushing, shy gaze","outfit":"black lace lingerie, topless, nipples","nsfw":true}]';
    const reply3 = vi.fn(async () => undefined);
    await handleMessageCreate(
      fakeClient,
      {
        id: 'msg-selfie-3',
        channelId: 'wenai-chan',
        content: '<@bot-1> 来张R18涩图自拍看看',
        createdTimestamp: Date.now() + 12_000,
        author: { id: 'u2', bot: false, username: 'u2' },
        member: { displayName: '群友B' },
        guild: { id: 'g1', members: { cache: new Map() } },
        mentions: { users: new Map([['bot-1', { id: 'bot-1' }]]) },
        attachments: new Map(),
        embeds: [],
        reference: null,
        channel: {
          isTextBased: () => true,
          isSendable: () => true,
          sendTyping: vi.fn(async () => undefined),
          messages: { fetch: vi.fn(async () => new Map()) },
        },
        reply: reply3,
      } as unknown as Message,
      ctx,
    );
    const payload3 = (
      reply3.mock.calls[0] as unknown as [{ content: string; files?: Array<{ name?: string }> }]
    )[0];
    expect(payload3.files).toHaveLength(1);
    expect(payload3.files?.[0]?.name?.startsWith('SPOILER_')).toBe(true);

    ctx.db.close();
  });

  it('provides pose catalog across 5 safety tiers, 5 camera angles, Chinese keyword hits, and anti-repeat rotation', () => {
    const poses = listBuiltinOcPoses();
    expect(poses.length).toBeGreaterThanOrEqual(12);

    const tiers = new Set(poses.map((p) => p.tier));
    expect(tiers.has('sfw')).toBe(true);
    expect(tiers.has('spicy')).toBe(true);
    expect(tiers.has('nsfw')).toBe(true);
    expect(tiers.has('duo_hug')).toBe(true);
    expect(tiers.has('duo_nsfw')).toBe(true);

    if (HAS_EXTERNAL_POSES_FILE) {
      expect(poses.length).toBeGreaterThanOrEqual(288);
      const duoCount = poses.filter((p) => p.tier === 'duo_hug' || p.tier === 'duo_nsfw').length;
      expect(duoCount).toBeGreaterThanOrEqual(75);
      const sfwCount = poses.filter((p) => p.tier === 'sfw').length;
      expect(sfwCount).toBeGreaterThanOrEqual(98);
    }

    // Every pose must have clean non-empty actionTags and sentence
    for (const p of poses) {
      expect(p.id).toMatch(/^[a-z0-9_]+$/);
      expect(p.actionTags.trim().length).toBeGreaterThan(3);
      expect(p.sentence.trim().length).toBeGreaterThan(8);
    }

    // Exact Chinese keyword match ("招财猫" -> paw pose) + camera angle ("high" -> from above)
    const pawShot = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'upper',
        pose: 'cute_playful',
        angle: 'high',
        scene: 'cozy cafe table',
      },
      userContent: '对我做个招财猫猫爪手势俯拍一张',
      allowNsfw: true,
    });
    expect(pawShot.prompt).toContain('from above');
    expect(pawShot.prompt.toLowerCase()).toMatch(/paw|beckoning|cat pose/);

    // Anti-repeat rotation: consecutive shots in same cluster pick distinct pose IDs
    const seenPoseIds = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const shot = compileOcSelfiePrompt({
        oc: SAMPLE_OC_ALPHA,
        spec: {
          framing: 'upper',
          pose: 'cute_heart',
          angle: 'three_quarter',
        },
        userContent: '发张比心自拍',
        allowNsfw: true,
        rotationScopeKey: 'g1:c1',
      });
      if (shot.poseId) {
        seenPoseIds.add(shot.poseId);
      }
    }
    expect(seenPoseIds.size).toBeGreaterThanOrEqual(3);
  });

  it('strictly gates spicy, solo NSFW, duo_hug, and duo_nsfw poses and compiles NAI V5 2-character captions cleanly', () => {
    expect(hasExplicitDuoIntent('发张你的日常自拍')).toBe(false);
    expect(hasExplicitDuoIntent('拍一张从背后抱着你坐腿上的双人照')).toBe(true);

    // 1. Innocent daily request MUST reject hallucinated duo or nsfw pose IDs
    const blockedDuoOnSolo = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'full',
        pose: 'duo_p003',
        nsfw: true,
      },
      userContent: '发张你站在窗边的全身照',
      allowNsfw: true,
    });
    expect(blockedDuoOnSolo.nsfw).toBe(false);
    expect(blockedDuoOnSolo.charCaptions).toHaveLength(1);
    expect(blockedDuoOnSolo.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 1girl, solo,');
    expect(blockedDuoOnSolo.negativePrompt).toContain('extra characters');

    // 1b. Persona refusal gate: user asks for couple hug, but Bot refuses in-character and picks a solo pose -> stays solo!
    const refusedDuoByPersona = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'full',
        pose: 'stand_casual',
        nsfw: false,
      },
      userContent: '拍一张我从背后环抱你坐在膝上的双人合照',
      allowNsfw: true,
    });
    expect(refusedDuoByPersona.charCaptions).toHaveLength(1);
    expect(refusedDuoByPersona.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 1girl, solo,');
    expect(refusedDuoByPersona.negativePrompt).toContain('extra characters');

    // 2. Explicit non-R18 couple cuddle request -> unlocks duo_hug, faceless male Character 2, strips extra characters from UC
    const cuddleDuo = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'full',
        pose: 'duo_cuddle',
        angle: 'three_quarter',
        scene: 'warm living room sofa, evening lamp light',
        nsfw: false,
      },
      userContent: '拍一张我从背后环抱你坐在膝上的合照',
      allowNsfw: true,
    });
    expect(cuddleDuo.nsfw).toBe(false);
    expect(cuddleDuo.charCaptions).toHaveLength(2);
    expect(cuddleDuo.charCaptions[0]?.char_caption).toContain(SAMPLE_OC_ALPHA.appearance);
    expect(cuddleDuo.charCaptions[1]?.char_caption).toContain('boy, faceless male');
    expect(cuddleDuo.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 1girl, 1boy,');
    expect(cuddleDuo.prompt).not.toMatch(/\bsolo\b/);
    expect(cuddleDuo.prompt).toContain('Character 1: girl,');
    expect(cuddleDuo.prompt).toContain('Character 2: boy,');
    expect(cuddleDuo.negativePrompt).not.toContain('extra characters');

    // 3. Explicit yuri/2girls couple cuddle -> switches partner to 2girls
    const yuriDuo = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'full',
        pose: 'duo_cuddle',
      },
      userContent: '来一张双女主百合贴贴背后抱的合照',
      allowNsfw: true,
    });
    expect(yuriDuo.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, 2girls,');
    expect(yuriDuo.charCaptions).toHaveLength(2);
    expect(yuriDuo.charCaptions[1]?.char_caption.startsWith('girl,')).toBe(true);

    // 4. Explicit Duo R18 request -> unlocks duo_nsfw + R18 prefix + spoiler + anti-censor UC without extra characters
    const nsfwDuo = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'full',
        pose: 'duo_intimate',
        scene: 'dim bedroom, messy sheets',
        nsfw: true,
      },
      userContent: '来张和我一起骑乘位的双人R18涩图',
      allowNsfw: true,
    });
    expect(nsfwDuo.nsfw).toBe(true);
    expect(nsfwDuo.spoiler).toBe(true);
    expect(nsfwDuo.prompt.startsWith('0.58::artist:toosaka asagi::')).toBe(true);
    expect(nsfwDuo.prompt).toContain('colored lineart, thin lineart, clean lineart, detailed, sharp focus, nsfw, 1girl, 1boy,');
    expect(nsfwDuo.prompt).toContain('0.22::artist:hews::');
    expect(nsfwDuo.qualityToggle).toBe(true);
    expect(nsfwDuo.ucPreset).toBe(0);
    expect(nsfwDuo.prompt).not.toContain('rating:explicit');
    expect(nsfwDuo.prompt).toContain('censored, mosaic censoring, bar censor');
    expect(nsfwDuo.charCaptions).toHaveLength(2);
    expect(nsfwDuo.negativePrompt).not.toContain('extra characters');
    expect(nsfwDuo.negativePrompt).toContain('mosaic censoring');
  });

  it('rotates daily OOTD deterministically, excludes hidden spicy outfits from auto OOTD, decouples hair accessories, and keeps chat outfit changes per-shot only', () => {
    const wardrobeOutfits: OcOutfitPreset[] = [
      {
        id: 'sig_kimono',
        name: '🌺 招牌和风振袖',
        summaryZh: '黑金樱花露肩挂脖上衣与白色宽振袖百褶裙',
        ootdEligible: true,
        costumePortrait: 'black halter top, white detached sleeves,',
        costumeUpper: 'black halter top, white detached sleeves, pleated mini skirt,',
        costumeFull: 'black halter top, white detached sleeves, pleated mini skirt, platform sandals,',
        silhouetteGuard: '-1.2::kimono lapels covering shoulders::,',
      },
      {
        id: 'urban_beret',
        name: '🏙️ 都市针织贝雷私服',
        summaryZh: '酒红斜戴羊毛贝雷帽、米白露肩绞花毛衣与黑色高腰皮裙',
        ootdEligible: true,
        hairAccessory: 'loose wavy hair down, burgundy wool beret tilted on head, small gold hairpin,',
        costumePortrait: 'cream off-shoulder cable-knit sweater, thin black velvet choker,',
        costumeUpper: 'cream off-shoulder cable-knit sweater, high-waisted black leather mini skirt,',
        costumeFull: 'cream off-shoulder cable-knit sweater, high-waisted black leather mini skirt, black ankle boots,',
        silhouetteGuard: '-1.2::detached sleeves, kimono::,',
        keywordsZh: ['贝雷帽', '都市私服', '毛衣'],
      },
      {
        id: 'cozy_lounge',
        name: '🛋️ 居家慵懒开衫',
        summaryZh: '松散长发配软糯米杏宽松针织开衫与丝质吊带短裤',
        ootdEligible: true,
        hairAccessory: 'loose messy-soft hair down over shoulders, simple crimson ribbon hairclip,',
        costumePortrait: 'crimson silk camisole straps, oversized cream knit cardigan slipping off one shoulder,',
        costumeUpper: 'crimson silk camisole, oversized cream knit cardigan, matching silk lounge shorts,',
        costumeFull: 'crimson silk camisole, oversized cream knit cardigan, matching silk lounge shorts, bare feet,',
        silhouetteGuard: '-1.2::shoes, boots, formal dress::,',
        keywordsZh: ['居家', '睡衣', '开衫'],
      },
      {
        id: 'secret_bunny',
        name: '🐇 绯红丝绒兔女郎（隐藏款）',
        summaryZh: '黑红丝绒兔耳发箍与紧身兔女郎连体衣黑丝高跟',
        ootdEligible: false,
        hairAccessory: 'high ponytail, black-and-crimson velvet bunny ears headband,',
        costumePortrait: 'white wing collar with crimson bowtie, strapless black velvet sweetheart bodice,',
        costumeUpper: 'white wing collar with crimson bowtie, strapless black velvet bunny leotard, sheer black pantyhose,',
        costumeFull: 'white wing collar with crimson bowtie, strapless black velvet bunny leotard, fluffy white tail, sheer black pantyhose, crimson stiletto heels,',
        silhouetteGuard: '-1.2::skirt, sleeves::,',
        keywordsZh: ['兔女郎'],
      },
    ];

    const richOc: AiOcProfile = {
      ...SAMPLE_OC_ALPHA,
      id: 'crimson_test',
      baseAppearanceZh: '银白微粉长卷发、赤红眼眸、左眼泪痣',
      baseAppearance:
        'girl, very long silver-white hair, parted bangs, crimson eyes, mole under left eye, fair skin, slender figure,',
      defaultHairAccessory:
        'half updo with large black ribbon bow, heavy crimson camellia gold suzu bell hair ornament,',
      appearance:
        'girl, very long silver-white hair, parted bangs, half updo with large black ribbon bow, heavy crimson camellia gold suzu bell hair ornament, crimson eyes, mole under left eye, fair skin, slender figure,',
      outfits: wardrobeOutfits,
    };

    // Check 30 consecutive days in Asia/Shanghai: hidden outfit MUST NEVER be selected in auto OOTD,
    // and consecutive days MUST NOT wear the same outfit!
    let prevId = '';
    for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
      const ts = Date.UTC(2026, 10, 1 + dayOffset, 4, 0, 0); // 12:00 Asia/Shanghai
      const resolved = resolveActiveOcOutfit({
        oc: richOc,
        selfieCfg: DEFAULT_AI_SELFIE_CONFIG,
        nowMs: ts,
        timezone: 'Asia/Shanghai',
      });
      expect(resolved.id).not.toBe('secret_bunny');
      expect(resolved.id).not.toBe(prevId);
      prevId = resolved.id;
    }

    // Manual reroll offset shifts today's OOTD immediately
    const fixedTs = Date.UTC(2026, 10, 26, 4, 0, 0);
    const ootd0 = resolveActiveOcOutfit({
      oc: richOc,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd', ootdOffset: 0 },
      nowMs: fixedTs,
      timezone: 'Asia/Shanghai',
    });
    const ootd1 = resolveActiveOcOutfit({
      oc: richOc,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'ootd', ootdOffset: 1 },
      nowMs: fixedTs,
      timezone: 'Asia/Shanghai',
    });
    expect(ootd1.id).not.toBe(ootd0.id);

    // Admin locking hidden outfit works
    const lockedBunny = resolveActiveOcOutfit({
      oc: richOc,
      selfieCfg: { ...DEFAULT_AI_SELFIE_CONFIG, outfitMode: 'secret_bunny' },
      nowMs: fixedTs,
      timezone: 'Asia/Shanghai',
    });
    expect(lockedBunny.id).toBe('secret_bunny');

    // System prompt reflects today's active OOTD summary in lightweight Chinese without leaking raw English tags
    const statusPrompt = buildOcChatStatusPrompt({
      oc: richOc,
      activeOutfit: ootd0,
      photoRequested: true,
    });
    expect(statusPrompt).toContain(ootd0.summaryZh);
    expect(statusPrompt).not.toContain('secret_bunny');
    expect(statusPrompt).not.toContain('[SELFIE:');

    // Per-shot chat request for urban_beret swaps hairAccessory (drops gold suzu bell!) & uses urban_beret guard,
    // without mutating richOc or guild OOTD!
    const beretShot = compileOcSelfiePrompt({
      oc: richOc,
      activeOutfit: sigOrOther(wardrobeOutfits, 'sig_kimono'),
      spec: {
        framing: 'full',
        outfitId: 'urban_beret',
        pose: 'stand_casual',
      },
      userContent: '换那套贝雷帽都市私服拍张全身照看看',
      allowNsfw: true,
    });
    expect(beretShot.outfitId).toBe('urban_beret');
    expect(beretShot.charCaptions[0]?.char_caption).toContain('burgundy wool beret');
    expect(beretShot.charCaptions[0]?.char_caption).not.toContain('gold suzu bell');
    expect(beretShot.charCaptions[0]?.char_caption).toContain('black ankle boots');
    expect(beretShot.prompt).toContain('detached sleeves, kimono');

    // Subsequent normal shot without outfitId still wears the active daily OOTD (sig_kimono) with default suzu bell!
    const nextDefaultShot = compileOcSelfiePrompt({
      oc: richOc,
      activeOutfit: sigOrOther(wardrobeOutfits, 'sig_kimono'),
      spec: {
        framing: 'portrait',
        pose: 'cute_face',
      },
      userContent: '再来张大头自拍',
      allowNsfw: true,
    });
    expect(nextDefaultShot.outfitId).toBe('sig_kimono');
    expect(nextDefaultShot.charCaptions[0]?.char_caption).toContain('gold suzu bell');
  });

  it('preserves costumeNsfw and bodyAnchors from external oc-presets.json and deduplicates appearance anchors in NSFW mode', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-nsfw-schema-'));
    tempDirs.push(tmpDir);
    const presetFile = path.join(tmpDir, 'oc-presets.json');

    fs.writeFileSync(
      presetFile,
      JSON.stringify({
        schemaVersion: 1,
        profiles: [
          {
            ...SAMPLE_OC_ALPHA,
            appearance:
              'girl, shoulder-length navy blue hair, bright amber eyes, fair skin, slender waist,',
            bodyAnchors: 'smooth dewy skin, slender waist, toned midriff',
            costumeNsfw: 'loosely draped silk bath towel, delicate silver choker',
            outfits: [
              {
                id: 'day_uniform',
                name: '学院日常服',
                summaryZh: '日常白衬衫与百褶裙',
                ootdEligible: true,
                costumePortrait: SAMPLE_OC_ALPHA.costumePortrait,
                costumeUpper: SAMPLE_OC_ALPHA.costumeUpper,
                costumeFull: SAMPLE_OC_ALPHA.costumeFull,
                silhouetteGuard: '-1.2::hoodie::,',
              },
              {
                id: 'evening_robe',
                name: '夜间丝绸睡袍',
                summaryZh: '轻薄丝绸睡袍',
                ootdEligible: false,
                bodyAnchors: 'dewy collarbone, slender waist, soft curves',
                costumeNsfw: 'unfastened sheer silk nightgown off shoulders, satin ribbon',
                costumePortrait: 'silk nightgown collar,',
                costumeUpper: 'silk nightgown, waist sash,',
                costumeFull: 'silk nightgown, waist sash, bare feet,',
                silhouetteGuard: '-1.2::shoes::,',
              },
            ],
          },
        ],
      }),
      'utf8',
    );

    const store = new AiOcPresetStore(presetFile);
    const loadedOc = store.getProfile('azure_scholar');
    expect(loadedOc).toBeDefined();
    expect(loadedOc?.bodyAnchors).toBe('smooth dewy skin, slender waist, toned midriff,');
    expect(loadedOc?.costumeNsfw).toBe('loosely draped silk bath towel, delicate silver choker,');
    expect(loadedOc?.outfits?.[1]?.bodyAnchors).toBe(
      'dewy collarbone, slender waist, soft curves,',
    );
    expect(loadedOc?.outfits?.[1]?.costumeNsfw).toBe(
      'unfastened sheer silk nightgown off shoulders, satin ribbon,',
    );

    // 1. SFW shot keeps clothed tier and ignores costumeNsfw / bodyAnchors
    const sfwShot = compileOcSelfiePrompt({
      oc: loadedOc!,
      spec: { framing: 'upper', outfitId: 'evening_robe', nsfw: false },
      userContent: '看看你穿夜间睡袍的样子',
      allowNsfw: true,
    });
    expect(sfwShot.nsfw).toBe(false);
    expect(sfwShot.charCaptions[0]?.char_caption).toContain('silk nightgown, waist sash,');
    expect(sfwShot.charCaptions[0]?.char_caption).not.toContain('unfastened sheer silk nightgown');
    expect(sfwShot.charCaptions[0]?.char_caption).not.toContain('dewy collarbone');

    // 2. NSFW shot on outfit WITH costumeNsfw & bodyAnchors -> prefers outfit's costumeNsfw & bodyAnchors, deduplicating 'slender waist'
    const outfitNsfwShot = compileOcSelfiePrompt({
      oc: loadedOc!,
      spec: { framing: 'upper', outfitId: 'evening_robe', nsfw: true },
      userContent: '发张大尺度私房照看看',
      allowNsfw: true,
    });
    expect(outfitNsfwShot.nsfw).toBe(true);
    const outfitCap = outfitNsfwShot.charCaptions[0]?.char_caption ?? '';
    expect(outfitCap).toContain('unfastened sheer silk nightgown off shoulders, satin ribbon,');
    expect(outfitCap).toContain('dewy collarbone');
    expect(outfitCap).toContain('soft curves');
    expect(outfitCap.match(/\bslender waist\b/gi)).toHaveLength(1);

    // 3. NSFW shot on daywear outfit WITHOUT costumeNsfw -> falls back to oc.costumeNsfw & oc.bodyAnchors instead of fully clothed daywear
    const profileFallbackNsfwShot = compileOcSelfiePrompt({
      oc: loadedOc!,
      spec: { framing: 'full', outfitId: 'day_uniform', nsfw: true },
      userContent: '脱掉外套来张福利图',
      allowNsfw: true,
    });
    expect(profileFallbackNsfwShot.nsfw).toBe(true);
    const fallbackCap = profileFallbackNsfwShot.charCaptions[0]?.char_caption ?? '';
    expect(fallbackCap).toContain('loosely draped silk bath towel, delicate silver choker,');
    expect(fallbackCap).not.toContain('plaid pleated mini skirt');
    expect(fallbackCap).toContain('toned midriff');
    expect(fallbackCap.match(/\bslender waist\b/gi)).toHaveLength(1);
  });

  it('prioritizes explicit spec.sentence, spec.action, spec.partnerOutfit, and spec.partnerAction over catalog defaults and documents them in skill prompt', () => {
    const duoSpec: SelfieSkillSpec = {
      framing: 'full',
      pose: 'duo_cuddle',
      duo: true,
      action: 'sitting side by side on wooden bench, leaning head on shoulder, mutual#shoulder_rest',
      sentence:
        'The girl leans her head peacefully against her companion shoulder under warm lantern light.',
      partnerOutfit: 'charcoal wool coat, knitted scarf',
      partnerAction:
        'sitting beside girl, arm draped gently around her shoulder, mutual#shoulder_rest',
      nsfw: false,
    };

    // 1. Solo shot with BOTH pose and explicit action/sentence -> explicit action & sentence win over catalog pose defaults
    const soloCustom = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: {
        framing: 'upper',
        pose: 'sit_relaxed',
        action: 'holding warm porcelain teacup, blowing gently over steam, soft smile',
        sentence: 'The girl cradles a warm porcelain teacup by the window.',
      },
      userContent: '发张你坐着喝热茶的照片',
      allowNsfw: true,
    });
    expect(soloCustom.poseId).toBeDefined();
    expect(soloCustom.prompt).toContain(
      'holding warm porcelain teacup, blowing gently over steam, soft smile',
    );
    expect(soloCustom.prompt).toContain(
      'the girl cradles a warm porcelain teacup by the window,',
    );

    // 2. Duo shot with custom action, sentence, partnerOutfit, and partnerAction -> overrides hardcoded defaults
    const duoCustom = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: duoSpec,
      userContent: '拍一张我们两个并肩靠在一起的双人合照',
      allowNsfw: true,
    });
    expect(duoCustom.charCaptions).toHaveLength(2);
    expect(duoCustom.charCaptions[1]?.char_caption).toContain('charcoal wool coat, knitted scarf,');
    expect(duoCustom.prompt).toContain(
      'the girl leans her head peacefully against her companion shoulder under warm lantern light,',
    );
    expect(duoCustom.prompt).toContain(
      'Character 1: girl, sitting side by side on wooden bench, leaning head on shoulder, mutual#shoulder_rest,',
    );
    expect(duoCustom.prompt).toContain(
      'Character 2: boy, faceless male, sitting beside girl, arm draped gently around her shoulder, mutual#shoulder_rest,',
    );

    // 3. Chat status prompt stays free of legacy JSON tag overrides
    const statusPrompt = buildOcChatStatusPrompt({
      oc: SAMPLE_OC_ALPHA,
      photoRequested: true,
    });
    expect(statusPrompt).not.toContain('"outfit"');
    expect(statusPrompt).not.toContain('"partnerAction"');
  });

  it('reclassifies yoga/gymnastics poses full_sexy_p066..p080 as spicy tier and supports broadened NSFW intent + intentText window', () => {
    const poses = listBuiltinOcPoses();
    const yogaIds = Array.from({ length: 15 }, (_, idx) =>
      `full_sexy_p${String(66 + idx).padStart(3, '0')}`,
    );
    if (HAS_EXTERNAL_POSES_FILE) {
      for (const id of yogaIds) {
        const found = poses.find((p) => p.id === id);
        expect(found, `missing pose ${id}`).toBeDefined();
        expect(found?.tier, `pose ${id} should be spicy`).toBe('spicy');
      }
    }

    // Rolling 25 consecutive nsfw_open / default NSFW full-body shots never picks yoga poses p066..p080
    const yogaSet = new Set(yogaIds);
    for (let i = 0; i < 25; i++) {
      const shot = compileOcSelfiePrompt({
        oc: SAMPLE_OC_ALPHA,
        spec: { framing: 'full', pose: 'nsfw_open', nsfw: true },
        userContent: '来张大尺度私房照',
        allowNsfw: true,
        rotationScopeKey: 'yoga-check',
      });
      expect(yogaSet.has(shot.poseId ?? '')).toBe(false);
    }

    // Broadened natural Chinese NSFW expressions
    const naturalNsfwPhrases = [
      '把外套脱掉拍一张',
      '裙子脱下看看',
      '不穿外套拍张看看',
      '发张私房照',
      '来张床照',
      '给点福利图',
      '拍得色一点',
      '再来张涩一点的',
      '更色一点行不行',
      '更涩一点',
      '稍微过分一点',
      '来点刺激的照片',
      '大尺度自拍',
      '尺度大一点',
      '发张内衣照',
      '半裸自拍',
      '全裸写真',
      '无码大图',
    ];
    for (const phrase of naturalNsfwPhrases) {
      expect(hasExplicitUserNsfwIntent(phrase), `expected NSFW intent for: ${phrase}`).toBe(true);
    }
    expect(hasExplicitUserNsfwIntent('换个角度再来一张')).toBe(false);

    // intentText unlocks 2-turn follow-up without leaking turn-1 pose keywords into turn-2 pose matching
    const followUpShot = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      spec: { framing: 'upper', pose: 'nsfw_tease', nsfw: true },
      userContent: '换个角度再来一张',
      intentText: '做个招财猫手势发张私房照\n换个角度再来一张',
      allowNsfw: true,
    });
    expect(followUpShot.nsfw).toBe(true);
    expect(followUpShot.spoiler).toBe(true);
    // Must NOT lock onto '招财猫' (upper_p008) from turn 1 when turn 2 userContent is '换个角度再来一张'
    expect(followUpShot.poseId).not.toBe('upper_p008');
  });

  it('overrides modest chat-LLM outfit cover-ups on explicit undress requests, provides DEFAULT_COSTUME_NSFW fallback, injects anti-clothing negative guards, and excludes chest-covering poses from nsfw tier', () => {
    // 1. Chat status prompt stays completely free of bathrobe/towel or explicit classifier triggers
    const statusPrompt = buildOcChatStatusPrompt({
      oc: SAMPLE_OC_ALPHA,
      photoRequested: true,
    });
    expect(statusPrompt).not.toContain('浴巾');
    expect(statusPrompt).not.toContain('睡袍');
    expect(statusPrompt).not.toContain('无遮挡褪衣');
    expect(statusPrompt).not.toContain('遮胸内衣');

    // 2. Chest-shielding/covering poses are reclassified to 'spicy' when full external catalog is present
    if (HAS_EXTERNAL_POSES_FILE) {
      const poses = listBuiltinOcPoses();
      const chestCoveringIds = [
        'upper_p052',
        'upper_p053',
        'upper_p054',
        'upper_p061',
        'upper_p073',
        'upper_p078',
        'full_sexy_p062',
      ];
      for (const id of chestCoveringIds) {
        const found = poses.find((p) => p.id === id);
        expect(found, `missing pose ${id}`).toBeDefined();
        expect(found?.tier, `pose ${id} should be spicy`).toBe('spicy');
      }
    }

    // 3. Custom OC WITHOUT costumeNsfw still undresses via DEFAULT_COSTUME_NSFW + anti-garment negative weights,
    // even when chat LLM tries to pass a modest clothed/lingerie cover-up in spec.outfit (id=164 regression)
    const customUndress = compileOcSelfiePrompt({
      oc: {
        ...SAMPLE_OC_ALPHA,
        silhouetteGuard: '-1.2::bare shoulders, bare legs::,',
      },
      spec: {
        framing: 'upper',
        pose: 'nsfw_tease',
        outfit: 'unbuttoned black gold sakura halter qipao top slipping off, cleavage, sensual lingerie underneath',
        nsfw: true,
      },
      userContent: '脱掉衣服发张色图',
      allowNsfw: true,
    });
    expect(customUndress.nsfw).toBe(true);
    const customCap = customUndress.charCaptions[0]?.char_caption ?? '';
    expect(customCap).not.toContain('halter qipao top');
    expect(customCap).not.toContain('sensual lingerie underneath');
    expect(customCap).toContain('completely nude');
    expect(customCap).toContain('topless, bare breasts, nipples');
    expect(customUndress.prompt).toContain('topless, bare breasts, nipples');
    expect(customUndress.prompt).toContain(
      'bra, bikini, lingerie covering breasts, camisole, shirt, halter top, qipao, dress, skirt, panties',
    );
    // Conflicting daywear silhouetteGuard ('bare shoulders, bare legs') must NOT be injected in NSFW undressed mode
    expect(customUndress.prompt).not.toContain('bare shoulders, bare legs');

    // 4. OC WITH costumeNsfw uses its signature undressed costumeNsfw instead of chat-LLM modest cover-up
    const presetUndress = compileOcSelfiePrompt({
      oc: {
        ...SAMPLE_OC_ALPHA,
        costumeNsfw:
          'five-petal gold blossom clasp at throat, detached white sleeves around wrists only, completely nude torso and hips, topless, bare breasts, pink nipples, no bra, no panties,',
      },
      spec: {
        framing: 'full',
        pose: 'nsfw_open',
        outfit: 'unbuttoned halter qipao top slipping off, cleavage, sensual lingerie underneath',
        nsfw: true,
      },
      userContent: '脱掉衣服发张色图',
      allowNsfw: true,
    });
    const presetCap = presetUndress.charCaptions[0]?.char_caption ?? '';
    expect(presetCap).toContain('five-petal gold blossom clasp at throat');
    expect(presetCap).toContain('completely nude torso and hips');
    expect(presetCap).not.toContain('sensual lingerie underneath');
    expect(presetUndress.prompt).toContain('halter top, qipao, dress, skirt, panties');
  });

  it('upgrades framing to full (2:3) whenever full-body catalog poses match by ID, keyword, duo, or NSFW rotation without cropping legs', () => {
    const fullUpgradeTestPoses: readonly OcPosePreset[] = [
      ...FALLBACK_OC_POSES,
      {
        id: 'full_sexy_p018',
        name: 'M字开腿卧姿',
        cluster: 'nsfw_open',
        tier: 'nsfw',
        framing: 'full',
        defaultAngle: 'front',
        keywordsZh: ['M字开腿'],
        actionTags: 'lying on back, m legs, legs apart, heavy blush, looking at viewer',
        sentence: 'Lying back in an M-leg posture gazing toward the camera,',
      },
      {
        id: 'full_sexy_p075',
        name: '横叉一字马',
        cluster: 'spicy_curve',
        tier: 'spicy',
        framing: 'full',
        defaultAngle: 'front',
        keywordsZh: ['横叉一字马', '一字马'],
        actionTags: 'middle split, flexible posture, confident blush, looking at viewer',
        sentence: 'Seated cleanly in a full middle split while smiling at the viewer,',
      },
    ];

    // 1. Omitted framing in spec preserves undefined spec.framing and upgrades to full (2:3) on full-body pose ID
    const omittedFramingSpec: SelfieSkillSpec = { pose: 'full_sexy_p018', nsfw: true };
    const mLegShot = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      poses: fullUpgradeTestPoses,
      spec: omittedFramingSpec,
      userContent: '脱掉衣服来张M字开腿色图',
      allowNsfw: true,
    });
    expect(mLegShot.poseId).toBe('full_sexy_p018');
    expect(mLegShot.framing).toBe('full');
    expect(mLegShot.aspectRatio).toBe('2:3');
    expect(mLegShot.prompt).toContain('full body,');
    expect(mLegShot.prompt).not.toContain('portrait, close-up');
    expect(mLegShot.prompt).toContain('cropped feet');

    // 2. Even if LLM passed framing:'portrait' or 'upper', exact full-body pose IDs (including spicy p075 in NSFW mode) or Chinese keywords upgrade to full
    const splitShot = compileOcSelfiePrompt({
      oc: SAMPLE_OC_ALPHA,
      poses: fullUpgradeTestPoses,
      spec: {
        framing: 'portrait',
        pose: 'full_sexy_p075',
        nsfw: true,
      },
      userContent: '来张横叉一字马大尺度色图',
      allowNsfw: true,
    });
    expect(splitShot.poseId).toBe('full_sexy_p075');
    expect(splitShot.framing).toBe('full');
    expect(splitShot.aspectRatio).toBe('2:3');
    expect(splitShot.prompt).toContain('middle split');
    expect(splitShot.prompt).toContain('full body,');
    expect(splitShot.prompt).not.toContain('portrait, close-up');

    // 3. Default NSFW solo rotation (when framing is omitted or nsfw_open is requested) includes full_sexy_* poses instead of locking out all full-body poses
    resetPoseRotationState();
    const rotatedFramings = new Set<string>();
    const rotatedPoseIds: string[] = [];
    for (let i = 0; i < 12; i++) {
      const shot = compileOcSelfiePrompt({
        oc: SAMPLE_OC_ALPHA,
        poses: fullUpgradeTestPoses,
        spec: { pose: 'nsfw_open', nsfw: true },
        userContent: '发张脱掉衣服的色图',
        allowNsfw: true,
        rotationScopeKey: 'nsfw-full-rotation',
      });
      rotatedFramings.add(shot.framing);
      if (shot.poseId) rotatedPoseIds.push(shot.poseId);
    }
    expect(rotatedFramings.has('full')).toBe(true);
    expect(rotatedPoseIds.some((id) => id.startsWith('full_sexy_'))).toBe(true);

    // 4. Chat status prompt delegates framing selection entirely to deterministic compiler
    const statusPrompt2 = buildOcChatStatusPrompt({
      oc: SAMPLE_OC_ALPHA,
      photoRequested: false,
    });
    expect(statusPrompt2).not.toContain('"framing"');
    expect(statusPrompt2).not.toContain('nsfw_open');
  });

  it('decouples chat prompt from image tags (聊图分离) and deterministically compiles OC selfies without [SELFIE:] LLM output', async () => {
    const richOc: AiOcProfile = {
      ...SAMPLE_OC_ALPHA,
      outfits: [
        {
          id: 'cozy_home',
          name: '🛋️ 暖杏慵懒居家服',
          summaryZh: '暖杏色针织开衫配居家短裤',
          keywordsZh: ['居家服', '开衫'],
          ootdEligible: true,
          costumePortrait: 'cream knit cardigan, camisole,',
          costumeUpper: 'cream knit cardigan, camisole, lounge shorts,',
          costumeFull: 'cream knit cardigan, camisole, lounge shorts, bare feet,',
          silhouetteGuard: '',
        },
        {
          id: 'jk_sailor',
          name: '🎀 定制水手服',
          summaryZh: '白底绀领水手服配百褶短裙',
          keywordsZh: ['水手服', '校服'],
          ootdEligible: true,
          costumePortrait: 'white sailor collar, navy neckerchief,',
          costumeUpper: 'white sailor shirt, navy neckerchief, pleated skirt,',
          costumeFull: 'white sailor shirt, navy neckerchief, pleated skirt, loafers,',
          silhouetteGuard: '',
        },
        {
          id: 'secret_bunny',
          name: '🐇 丝绒兔女郎',
          summaryZh: '黑丝绒兔耳连体衣',
          keywordsZh: ['兔女郎'],
          ootdEligible: false,
          hairAccessory: 'black bunny ears headband,',
          costumePortrait: 'strapless velvet bunny leotard, bowtie,',
          costumeUpper: 'strapless velvet bunny leotard, bowtie, wrist cuffs,',
          costumeFull: 'strapless velvet bunny leotard, bowtie, fishnet pantyhose,',
          costumeNsfw: 'micro bunny leotard pulled down, topless, bare breasts, nipples,',
          silhouetteGuard: '',
        },
      ],
    };
    const activeOutfit = richOc.outfits![0]!;

    // 1. Pure conversational status prompt has ZERO [SELFIE:] JSON schema, pose clusters, or nsfw flags
    for (const photoRequested of [false, true]) {
      const chatPrompt = buildOcChatStatusPrompt({
        oc: richOc,
        activeOutfit,
        photoRequested,
      });
      expect(chatPrompt).toContain(activeOutfit.summaryZh);
      expect(chatPrompt).not.toContain('[SELFIE:');
      expect(chatPrompt).not.toContain('"nsfw"');
      expect(chatPrompt).not.toContain('"pose"');
      expect(chatPrompt).not.toContain('"partnerAction"');
      expect(chatPrompt).not.toContain('nsfw_open');
    }

    // 2. Intent detector accurately separates ordinary chat / negations / user-shared screenshots from real selfie requests
    const nonPhotoInputs = [
      '小姬我想你了',
      '申请瑟瑟',
      '我想干你了宝宝',
      '我要开操了',
      '顺便问一句你今天穿什么衣服呀？',
      '刚才二十一点连续爆牌三把，气死我了，顺便问一句你今天穿什么衣服呀？（口头说说就行不用拍照）',
      '按照你的规则去做',
      '这个地图怎么走',
      '我发张截图给你看',
      '换个角度再来一张', // without prior photo turn!
      '现在要咋让小姬生图',
      '为啥我的小姬生成不了图了',
      '不用生图，文字说就行',
      '禁止发图',
      '这张照片是谁拍的',
      '我刚拍了张照片给你看',
      '今天穿什么',
    ];
    for (const txt of nonPhotoInputs) {
      expect(hasExplicitSelfieRequest(txt), `must NOT trigger on: ${txt}`).toBe(false);
    }

    const colloquialPhotoInputs = [
      '看看照片',
      '看照片',
      '看下你的照片',
      '看看写真',
      '看看穿搭',
      '看看今日穿搭',
      '看看黑丝',
      '生图',
      '给我生图',
      '给我生张图',
      '帮我生个图看看',
      '出张图',
      '发照片',
      '发图',
      '发个图看看',
      '来点照片',
      '画张图',
      '画幅图看看',
    ];
    for (const txt of colloquialPhotoInputs) {
      expect(hasExplicitSelfieRequest(txt), `must trigger on: ${txt}`).toBe(true);
    }

    expect(hasExplicitSelfieRequest('换个角度再来一张', '今天吃什么')).toBe(false);
    expect(hasExplicitSelfieRequest('换个角度再来一张', '发张私房照看看')).toBe(true);
    expect(
      hasExplicitSelfieRequest('对我做个招财猫猫爪手势，从上往下俯拍一张发来看看'),
    ).toBe(true);
    expect(hasExplicitSelfieRequest('换你衣柜里那套水手服校服，用女孩坐的姿势拍张全身照给我看看')).toBe(
      true,
    );
    expect(hasExplicitSelfieRequest('过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧')).toBe(
      true,
    );
    expect(hasExplicitSelfieRequest('给我发一套你的Q版四格表情包看看')).toBe(true);

    // 3. Deterministic turn inference respects full refusal, duo refusal downgrade, wardrobe match, and theme fallback
    expect(
      inferOcSelfieSpecFromTurn({
        oc: richOc,
        activeOutfit,
        userContent: '发张自拍给我看看',
        assistantReply: '想得美，才不拍给你看呢，滚去睡觉！',
        allowNsfw: true,
      }),
    ).toBeNull();

    const duoAcceptedSpec = inferOcSelfieSpecFromTurn({
      oc: richOc,
      activeOutfit,
      userContent: '过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧',
      assistantReply: '来就来嘛，你可抱紧点别松手。',
      allowNsfw: true,
    });
    expect(duoAcceptedSpec?.duo).toBe(true);
    const duoCompiled = compileOcSelfiePrompt({
      oc: richOc,
      activeOutfit,
      spec: duoAcceptedSpec!,
      userContent: '过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧',
      allowNsfw: true,
    });
    expect(duoCompiled.charCaptions).toHaveLength(2);
    expect(duoCompiled.poseId).toBe('duo_p053');

    const duoRejectedSpec = inferOcSelfieSpecFromTurn({
      oc: richOc,
      activeOutfit,
      userContent: '过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧',
      assistantReply: '滚啦，谁要跟你拍双人照，单人照赏你一张！',
      allowNsfw: true,
    });
    expect(duoRejectedSpec).not.toBeNull();
    expect(duoRejectedSpec?.duo).toBeUndefined();
    const soloFallbackCompiled = compileOcSelfiePrompt({
      oc: richOc,
      activeOutfit,
      spec: duoRejectedSpec!,
      userContent: '过来坐我膝上，拍一张我从背后环抱你的双人合照留念吧',
      allowNsfw: true,
    });
    expect(soloFallbackCompiled.charCaptions).toHaveLength(1);

    // Wardrobe bunny preset preserved (spec.outfit omitted so richOc secret_bunny costumeNsfw applies)
    const bunnyWardrobeSpec = inferOcSelfieSpecFromTurn({
      oc: richOc,
      activeOutfit,
      userContent: '换上兔女郎拍张大尺度R18涩图自拍发我',
      assistantReply: '真是拿你没办法，偷偷看一眼不许外传。',
      allowNsfw: true,
    });
    expect(bunnyWardrobeSpec?.nsfw).toBe(true);
    expect(bunnyWardrobeSpec?.outfit).toBeUndefined();
    const bunnyCompiled = compileOcSelfiePrompt({
      oc: richOc,
      activeOutfit,
      spec: bunnyWardrobeSpec!,
      userContent: '换上兔女郎拍张大尺度R18涩图自拍发我',
      allowNsfw: true,
    });
    expect(bunnyCompiled.outfitId).toBe('secret_bunny');
    expect(bunnyCompiled.charCaptions[0]?.char_caption).toContain('micro bunny leotard pulled down');

    // Theme costume fallback when wardrobe has NO maid preset
    const maidFallbackSpec = inferOcSelfieSpecFromTurn({
      oc: richOc,
      activeOutfit,
      userContent: '换上女仆装拍张全身照看看',
      assistantReply: '换好了，看一眼吧。',
      allowNsfw: true,
    });
    expect(maidFallbackSpec?.framing).toBe('full');
    expect(maidFallbackSpec?.outfit).toContain('maid');

    // 4. End-to-end AiService.generateReply sends ZERO [SELFIE:] instructions to LLM and still produces selfiePrompt from pure Chinese chat!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-decoupled-selfie-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 1, profiles: [richOc] }),
      'utf8',
    );

    const capturedSystemPrompts: string[] = [];
    let mockChineseReply = '大晚上的拿我当招财猫拜呢，看在今天心情还行的份上赏你一张。';
    const db = createDatabase(':memory:');
    const gRepo = new GuildConfigRepo(db);
    const mRepo = new AiMemoryRepo(db);
    const llmClient = new LlmClient(
      { baseUrl: 'https://llm.local/v1', apiKey: 'sk-test', model: 'demo-llm', timeoutMs: 5000 },
      {
        fetchFn: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as {
            messages: Array<{ role: string; content: string }>;
          };
          const sys = body.messages
            .filter((m) => m.role === 'system')
            .map((m) => m.content)
            .join('\n');
          capturedSystemPrompts.push(sys);
          return new Response(
            JSON.stringify({
              model: 'demo-llm',
              choices: [{ message: { content: mockChineseReply } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      },
    );
    const aiSvc = new AiService(gRepo, mRepo, llmClient, fetch, packStore, () => true);

    // Photo turn: pure Chinese LLM output -> deterministic selfiePrompt compiled!
    const photoRes = await aiSvc.generateReply(
      {
        guildId: 'g_dec',
        channelId: 'c_dec',
        userId: 'u1',
        userName: '路人甲',
        messageId: 'm_dec_1',
        userContent: '对我做个招财猫猫爪手势，从上往下俯拍一张发来看看',
      },
      'bot1',
    );
    expect(photoRes.ok).toBe(true);
    if (photoRes.ok) {
      expect(photoRes.selfiePrompt).toBeDefined();
      expect(photoRes.selfiePrompt?.poseId).toBe('upper_p008');
      expect(photoRes.selfiePrompt?.nsfw).toBe(false);
      expect(photoRes.selfiePrompt?.prompt).toContain('from above, high angle');
    }
    expect(capturedSystemPrompts[0]).not.toContain('[SELFIE:');
    expect(capturedSystemPrompts[0]).not.toContain('"nsfw"');

    // Ordinary chat turn: zero [SELFIE:] in system prompt, zero selfiePrompt emitted
    const resolvedTodayOutfit = aiSvc.resolveActiveOcOutfit(gRepo.getOrCreate('g_dec').ai.selfie);
    mockChineseReply = `我今天穿的${resolvedTodayOutfit.summaryZh}呀。`;
    const chatOnlyRes = await aiSvc.generateReply(
      {
        guildId: 'g_dec',
        channelId: 'c_dec',
        userId: 'u1',
        userName: '路人甲',
        messageId: 'm_dec_2',
        userContent: '顺便问一句你今天穿什么衣服呀？（口头说说就行不用拍照）',
      },
      'bot1',
    );
    expect(chatOnlyRes.ok).toBe(true);
    if (chatOnlyRes.ok) {
      expect(chatOnlyRes.selfiePrompt).toBeUndefined();
    }
    expect(capturedSystemPrompts[1]).toContain(resolvedTodayOutfit.summaryZh);
    expect(capturedSystemPrompts[1]).not.toContain('[SELFIE:');

    db.close();
  });

  it('supports partial legwear/barefoot swaps (换黑丝/白丝/网袜/光脚), garment-first selfie triggers, case-insensitive JK keywords, and multi-turn roleplay outfit continuity (#文爱区 regression)', async () => {
    const beretOutfit: OcOutfitPreset = {
      id: 'crimson_urban_beret',
      name: '🏙️ 绯樱贝雷针织都市私服',
      summaryZh: '斜戴酒红贝雷帽，米白露肩毛衣、黑皮百褶短裙与酒红过膝袜厚底短靴',
      ootdEligible: true,
      keywordsZh: ['都市私服', '贝雷帽', '毛衣私服'],
      hairAccessory: 'crimson-burgundy wool beret tilted on head,',
      costumePortrait: 'off-shoulder ivory-cream cable-knit sweater,',
      costumeUpper:
        'off-shoulder ivory-cream cable-knit sweater, high-waisted matte black leather pleated mini skirt, deep burgundy thighhigh socks,',
      costumeFull:
        'off-shoulder ivory-cream cable-knit sweater, high-waisted matte black leather pleated mini skirt, deep burgundy thighhigh socks, black lace-up platform ankle boots,',
      silhouetteGuard: '-1.2::kimono, detached sleeves, black legwear::,',
    };
    const jkOutfit: OcOutfitPreset = {
      id: 'crimson_jk_uniform',
      name: '🎀 黑金赤结定制水手服',
      summaryZh: '黑底金双线水手服与白及膝袜',
      ootdEligible: true,
      keywordsZh: ['水手服', 'JK', '校服'],
      costumePortrait: 'jet-black serafuku top,',
      costumeUpper: 'jet-black serafuku top, plaid pleated mini skirt, crisp white knee-high socks,',
      costumeFull:
        'jet-black serafuku top, plaid pleated mini skirt, crisp white knee-high socks, black leather loafers,',
      silhouetteGuard: '-1.2::bare shoulders::,',
    };
    const testOc: AiOcProfile = {
      ...SAMPLE_OC_ALPHA,
      id: 'crimson_camellia',
      costumeNsfw:
        'five-petal gold blossom clasp at throat, completely nude torso and hips, topless, bare breasts, pink nipples, no bra, no panties, white thighhighs with small crimson ribbon bows at the front tops,',
      outfits: [beretOutfit, jkOutfit],
    };

    // 1. Garment-first trigger phrases & follow-up outfit swaps must trigger hasExplicitSelfieRequest
    const swapTriggers = [
      '换黑丝给我看看',
      '换上黑丝看看',
      '穿白丝让我看一眼',
      '换条网袜拍张照',
      '换jk拍张照看看',
      '脱掉袜子光脚给我看看',
    ];
    for (const phrase of swapTriggers) {
      expect(hasExplicitSelfieRequest(phrase), `must trigger on: ${phrase}`).toBe(true);
    }
    // Follow-up short swap right after a photo turn triggers, but standalone chat without prior photo does NOT
    expect(hasExplicitSelfieRequest('换黑丝', '发张自拍看看')).toBe(true);
    expect(hasExplicitSelfieRequest('换成白丝', '看看照片')).toBe(true);
    expect(hasExplicitSelfieRequest('好的（给你套上丝袜）')).toBe(false);

    // 2. Single-turn "换黑丝给我看看" preserves beret + sweater + skirt, replaces burgundy socks with sheer black pantyhose, strips conflicting guard, and upgrades framing to full (2:3)
    const blackTightsSpec = inferOcSelfieSpecFromTurn({
      oc: testOc,
      activeOutfit: beretOutfit,
      userContent: '换黑丝给我看看',
      assistantReply: '这就去把酒红袜子换下来，套上超薄黑丝拍给你看~',
      allowNsfw: true,
    });
    expect(blackTightsSpec).not.toBeNull();
    expect(blackTightsSpec?.framing).toBe('full');
    const blackTightsCompiled = compileOcSelfiePrompt({
      oc: testOc,
      activeOutfit: beretOutfit,
      spec: blackTightsSpec!,
      userContent: '换黑丝给我看看',
      allowNsfw: true,
    });
    const cap1 = blackTightsCompiled.charCaptions[0]?.char_caption ?? '';
    expect(blackTightsCompiled.framing).toBe('full');
    expect(blackTightsCompiled.aspectRatio).toBe('2:3');
    expect(cap1).toContain('off-shoulder ivory-cream cable-knit sweater');
    expect(cap1).toContain('sheer black pantyhose');
    expect(cap1).not.toContain('burgundy thighhigh socks');
    expect(blackTightsCompiled.prompt).not.toContain('black legwear');

    // 3. Case-insensitive lowercase "jk" + combined legwear ("换jk配黑丝拍一张") swaps BOTH outfit and stockings!
    const jkBlackSpec = inferOcSelfieSpecFromTurn({
      oc: testOc,
      activeOutfit: beretOutfit,
      userContent: '换jk配黑丝拍一张',
      assistantReply: '换好啦，看吧。',
      allowNsfw: true,
    });
    const jkBlackCompiled = compileOcSelfiePrompt({
      oc: testOc,
      activeOutfit: beretOutfit,
      spec: jkBlackSpec!,
      userContent: '换jk配黑丝拍一张',
      allowNsfw: true,
    });
    expect(jkBlackCompiled.outfitId).toBe('crimson_jk_uniform');
    const capJk = jkBlackCompiled.charCaptions[0]?.char_caption ?? '';
    expect(capJk).toContain('jet-black serafuku top');
    expect(capJk).toContain('sheer black pantyhose');
    expect(capJk).not.toContain('white knee-high socks');

    // 4. Barefoot swap ("把黑丝脱掉光脚给我看看") removes both socks and boots
    const barefootSpec = inferOcSelfieSpecFromTurn({
      oc: testOc,
      activeOutfit: beretOutfit,
      userContent: '把袜子脱掉光脚给我看看',
      assistantReply: '靴子和袜子都脱啦，给你看。',
      allowNsfw: true,
    });
    const barefootCompiled = compileOcSelfiePrompt({
      oc: testOc,
      activeOutfit: beretOutfit,
      spec: barefootSpec!,
      userContent: '把袜子脱掉光脚给我看看',
      allowNsfw: true,
    });
    const capBare = barefootCompiled.charCaptions[0]?.char_caption ?? '';
    expect(capBare).toContain('barefoot');
    expect(capBare).not.toContain('burgundy thighhigh socks');
    expect(capBare).not.toContain('ankle boots');

    // 5. Exact #文爱区 oc-selfie-266 multi-turn regression via AiService.generateReply:
    // User roleplayed putting on stockings in earlier turns, then says "别急 看看照片" -> MUST compile sheer black pantyhose in full framing!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-wenai-stockings-'));
    tempDirs.push(tmpDir);
    const packStore = new AiPackStore(tmpDir);
    packStore.ensureInitialized();
    fs.writeFileSync(
      path.join(tmpDir, 'oc-presets.json'),
      JSON.stringify({ schemaVersion: 2, profiles: [testOc] }),
      'utf8',
    );

    const db = createDatabase(':memory:');
    try {
      const gRepo = new GuildConfigRepo(db);
      const mRepo = new AiMemoryRepo(db);
      const cfg = gRepo.getOrCreate('g_wenai');
      gRepo.updateAi('g_wenai', {
        ...cfg.ai,
        selfie: {
          ...cfg.ai.selfie,
          enabled: true,
          ocPreset: 'crimson_camellia',
          outfitMode: 'crimson_urban_beret',
          allowNsfw: true,
        },
      });
      const llmClient = new LlmClient(
        { baseUrl: 'https://llm.local/v1', apiKey: 'sk-test', model: 'demo-llm', timeoutMs: 5000 },
        {
          fetchFn: async () =>
            new Response(
              JSON.stringify({
                model: 'demo-llm',
                choices: [
                  {
                    message: {
                      content:
                        '这不就趁热乎拍给主人验收了嘛，刚被你亲手拉到大腿根的黑丝连褶子都没多一个呢，这次可是真真切切的超薄黑丝了~',
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        },
      );
      const aiSvc = new AiService(gRepo, mRepo, llmClient, fetch, packStore, () => true);
      const baseTs = 1_700_000_000_000;
      const replyRes = await aiSvc.generateReply(
        {
          guildId: 'g_wenai',
          channelId: 'c_wenai',
          userId: 'u_vip',
          userName: '草莓布丁酱',
          messageId: 'm_turn_4',
          messageTimestamp: baseTs + 40_000,
          userContent: '别急 看看照片',
          channelWindow: [
            {
              id: 'm_turn_1',
              authorId: 'bot1',
              authorName: '白虎姬',
              isBot: true,
              content: '要不你把这双酒红袜子扒下来，再亲手帮我把那条超薄黑丝套上去好不好？',
              createdTimestamp: baseTs + 10_000,
            },
            {
              id: 'm_turn_2',
              authorId: 'u_vip',
              authorName: '草莓布丁酱',
              isBot: false,
              content: '好的（给你套上丝袜）',
              createdTimestamp: baseTs + 20_000,
            },
            {
              id: 'm_turn_3',
              authorId: 'bot1',
              authorName: '白虎姬',
              isBot: true,
              content: '这下总算如主人的愿换上黑丝啦~',
              createdTimestamp: baseTs + 30_000,
            },
          ],
        },
        'bot1',
      );
      expect(replyRes.ok).toBe(true);
      if (replyRes.ok) {
        expect(replyRes.selfiePrompt).toBeDefined();
        expect(replyRes.selfiePrompt?.framing).toBe('full');
        const multiTurnCap = replyRes.selfiePrompt?.charCaptions[0]?.char_caption ?? '';
        expect(multiTurnCap).toContain('sheer black pantyhose');
        expect(multiTurnCap).not.toContain('burgundy thighhigh socks');
      }
    } finally {
      db.close();
    }
  });
});

function sigOrOther(list: readonly OcOutfitPreset[], id: string): OcOutfitPreset {
  return list.find((o) => o.id === id) ?? list[0]!;
}
