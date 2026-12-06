import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_OC_POSES,
  FALLBACK_OC_POSES,
  type OcPosePreset,
} from '../../src/services/ocPoseCatalog.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import { resetPoseRotationState } from '../../src/services/ai/selfie/selfiePoseSelector.js';
import { inferRoleplayAutoSceneTraits } from '../../src/services/ai/selfie/selfieRoleplayAuto.js';
import { inferOcSelfieSpecFromTurn } from '../../src/services/ai/selfie/selfieTurnInference.js';
import type { AiOcProfile } from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

const HAS_EXTERNAL_POSES_FILE = fs.existsSync(path.resolve('./data/ai-packs/oc-poses.json'));

const TEST_BAIHUJI: AiOcProfile = {
  id: 'crimson_camellia',
  name: '🌺 红椿金樱和风少女',
  description: 'test',
  visualSummaryZh: '银白微粉长发红瞳少女',
  baseAppearance:
    'girl, very long silver-white hair with a faint pale pink tint, full wispy bangs, bright crimson-red eyes, tiny mole under left eye, fair porcelain skin,',
  defaultHairAccessory: 'crimson camellia flower hair ornament on her left temple,',
  bodyAnchors: 'smooth dewy skin, light sweat, slender waist, curvy, wide hips,',
  costumeNsfw:
    'five-petal gold blossom clasp at throat, completely nude torso and hips, topless, bare breasts, pink nipples, bottomless, bare hips, pussy, pink pussy, hairless, no bra, no panties, white thighhighs with small crimson ribbon bows,',
  appearance:
    'girl, very long silver-white hair with a faint pale pink tint, full wispy bangs, crimson camellia flower hair ornament on her left temple, bright crimson-red eyes, tiny mole under left eye, fair porcelain skin,',
  costumePortrait: 'black halter top,',
  costumeUpper: 'black halter top, mini skirt, white thighhighs,',
  costumeFull: 'black halter top, mini skirt, white thighhighs, sandals,',
  silhouetteGuard: '',
  defaultThemeHint: 'bright sunlit morning bedroom',
};

const INLINE_EXPANDED_TEST_POSES: readonly OcPosePreset[] = [
  {
    id: 'duo_p023',
    name: '面对面跨坐环颈',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'low',
    keywordsZh: ['面对面骑乘', '骑乘位'],
    actionTags:
      'straddling partner, cowgirl position, leaning forward close over viewer, hanging bare breasts, 1.35::vaginal, penis, penetration, pussy juice::, source#sex, uncensored',
    partnerActionTags: 'pov, lying on back, erect penis, faceless male, target#sex',
    sentence: 'Straddling on top in a close POV cowgirl pose, the flushed girl leans forward,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p018',
    name: '反向骑乘',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'three_quarter',
    keywordsZh: ['反向骑乘', '反骑'],
    actionTags:
      'reverse cowgirl position, looking back over shoulder, 1.35::vaginal, penis, penetration::, source#sex, uncensored',
    partnerActionTags: 'pov, lying on back, faceless male, target#sex',
    sentence: 'Riding in reverse cowgirl while glancing back over her shoulder,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p062',
    name: '坐怀拥抱交缠',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'front',
    keywordsZh: ['坐怀交缠'],
    actionTags:
      'sitting on lap, cowgirl position, clinging close, 1.35::vaginal, penis, penetration::, source#sex, uncensored',
    partnerActionTags: 'sitting, holding waist, faceless male, target#sex',
    sentence: 'Seated closely on his lap with arms around his neck,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p003',
    name: '传教士抬腿',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'three_quarter',
    keywordsZh: ['传教士抬腿'],
    actionTags:
      'lying on back, missionary, 1.35::vaginal, penis, penetration, pussy juice::, target#sex, uncensored',
    partnerActionTags: 'leaning over girl, faceless male, source#sex',
    sentence: 'Lying back on rumpled sheets gazing up intently,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p074',
    name: '抱腿深压',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'high',
    keywordsZh: ['抱腿深压', '种付压'],
    actionTags:
      'mating press, legs folded back, 1.35::vaginal, penis, penetration::, target#sex, uncensored',
    partnerActionTags: 'pressing down over girl, faceless male, source#sex',
    sentence: 'Pressed deeply into the sheets with legs held high,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p075',
    name: '压腕传教士',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'high',
    keywordsZh: ['压腕'],
    actionTags:
      'wrists pinned above head, missionary, 1.35::vaginal, penis, penetration::, target#sex, uncensored',
    partnerActionTags: 'pinning wrists, faceless male, source#sex',
    sentence: 'With both wrists pinned gently above her head on the pillow,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p064',
    name: '跪姿深喉口交',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'upper',
    defaultAngle: 'high',
    keywordsZh: ['口交深喉', '深喉口交', '口交'],
    actionTags:
      'kneeling, fellatio, sucking penis, looking up at viewer, saliva, source#fellatio, uncensored',
    partnerActionTags: 'pov, standing, erect penis, faceless male, target#fellatio',
    sentence: 'Kneeling close in POV while gazing up with watery eyes during fellatio,',
    guard: '-1.8::male face::',
  },
  {
    id: 'duo_p069',
    name: '丝袜足交',
    cluster: 'duo_intimate',
    tier: 'duo_nsfw',
    framing: 'full',
    defaultAngle: 'front',
    keywordsZh: ['丝袜足交', '足交'],
    actionTags: 'sitting reclined, footjob, stockinged feet, feet focus, source#footjob, uncensored',
    partnerActionTags: 'pov, erect penis between feet, faceless male, target#footjob',
    sentence: 'Reclining playfully with both stockinged feet pressed forward in POV,',
    guard: '-1.8::male face::',
  },
];

describe('Fallback OC pose catalog & specialized roleplay routing (clean worktree safe)', () => {
  it('provides 12 clean non-explicit fallback poses covering all 5 OcPoseTiers and all 3 catalog framings', () => {
    expect(FALLBACK_OC_POSES).toHaveLength(12);
    const ids = FALLBACK_OC_POSES.map((p) => p.id);
    expect(new Set(ids).size).toBe(12);
    expect(ids).toContain('upper_p008');
    expect(ids).toContain('duo_p003');
    expect(ids).toContain('duo_p053');
    expect(FALLBACK_OC_POSES.some((p) => p.cluster === 'sit_relaxed')).toBe(true);

    const tiers = new Set(FALLBACK_OC_POSES.map((p) => p.tier));
    expect([...tiers].sort()).toEqual(['duo_hug', 'duo_nsfw', 'nsfw', 'sfw', 'spicy']);

    const framings = new Set(FALLBACK_OC_POSES.map((p) => p.framing));
    expect([...framings].sort()).toEqual(['full', 'portrait', 'upper']);

    for (const pose of FALLBACK_OC_POSES) {
      const combined = `${pose.actionTags} ${pose.partnerActionTags ?? ''} ${pose.sentence}`;
      expect(combined).not.toMatch(/\b(?:pussy|penis|vaginal|penetration|fellatio|cum|masturbat)/i);
    }
  });

  it('routes specialized R18 roleplay acts (oral/paizuri/handjob/footjob/facial/bondage/prone/spooning/wall/shower/bath/desk/sofa/window/sitting-grab) in #文爱', () => {
    const cases: Array<{
      userContent: string;
      assistantReply: string;
      expectedPoseFragment: string;
      expectedSceneFragment?: string;
    }> = [
      {
        userContent: '跪下来帮我口交深喉含住',
        assistantReply: '唔姆……嘴里塞得好满，口水拉出丝了……',
        expectedPoseFragment: 'duo_p064',
      },
      {
        userContent: '用你那对大奶帮我乳交夹住',
        assistantReply: '嗯啊……用胸口夹紧你的肉棒上下揉搓……',
        expectedPoseFragment: 'duo_p066',
      },
      {
        userContent: '用双手帮我撸杆手交顺便舔一下',
        assistantReply: '两只手都握不住了，舌尖帮你舔湿……',
        expectedPoseFragment: 'duo_p068',
      },
      {
        userContent: '用丝袜小脚帮我足交踩弄',
        assistantReply: '哼哼，被我用袜子脚丫夹住这么快就受不了啦？',
        expectedPoseFragment: 'duo_p069',
      },
      {
        userContent: '张嘴伸舌头我要颜射射你一脸',
        assistantReply: '啊……脸上和胸口全被你射满了滚烫的白浊……',
        expectedPoseFragment: 'duo_p070',
      },
      {
        userContent: '用红丝带把你手腕绑在床头上操',
        assistantReply: '唔……双手被丝带绑在床头动弹不得了……',
        expectedPoseFragment: 'duo_p071',
      },
      {
        userContent: '把你整个人压扁趴在床上俯卧压床操进去',
        assistantReply: '嗯啊……被你从背上整个人压在枕头里顶到最深处……',
        expectedPoseFragment: 'duo_p072',
      },
      {
        userContent: '侧卧躺好把你腿抬起来从后面侧入',
        assistantReply: '侧躺着腿被你抬起来，羞死人了……',
        expectedPoseFragment: 'duo_p073',
      },
      {
        userContent: '把双腿抱起来折腰抱腿深压种付压',
        assistantReply: '呀啊……双腿被压在胸前顶得好深……',
        expectedPoseFragment: 'duo_p074',
      },
      {
        userContent: '把你双手手腕按在头顶压腕狠狠操',
        assistantReply: '手腕被你按在枕头上挣脱不开了……',
        expectedPoseFragment: 'duo_p075',
      },
      {
        userContent: '把你整个人抱起来火车便当悬空干',
        assistantReply: '脚离地了！腿勾紧你的腰别松手呀……',
        expectedPoseFragment: 'duo_p076',
      },
      {
        userContent: '把你壁咚按在墙上抬起一条腿站着干',
        assistantReply: '背抵着墙单腿被你托起来顶进去了……',
        expectedPoseFragment: 'duo_p077',
      },
      {
        userContent: '在淋浴间把你按在玻璃上从后面操',
        assistantReply: '胸贴在湿漉漉的淋浴玻璃上，水汽好热……',
        expectedPoseFragment: 'duo_p078',
        expectedSceneFragment: 'glass shower',
      },
      {
        userContent: '在浴缸扶着浴缸沿弯腰从后面进来',
        assistantReply: '手撑着冰凉的浴缸沿被你从后面顶着……',
        expectedPoseFragment: 'duo_p079',
        expectedSceneFragment: 'bathtub',
      },
      {
        userContent: '把你推倒在教室课桌上操你',
        assistantReply: '在教室书桌上做这种事被看到怎么办……',
        expectedPoseFragment: 'duo_p080',
        expectedSceneFragment: 'classroom',
      },
      {
        userContent: '趴在客厅沙发扶手上从后面后入你',
        assistantReply: '扶着沙发靠背腿都软了……',
        expectedPoseFragment: 'duo_p081',
        expectedSceneFragment: 'sofa',
      },
      {
        userContent: '抵在窗边扶着窗框站立后入你',
        assistantReply: '窗外阳光照进来羞死人了……',
        expectedPoseFragment: 'duo_p082',
        expectedSceneFragment: 'window',
      },
      {
        userContent: '从背后抱着你一边揉胸一边坐着操',
        assistantReply: '被你从后面搂着揉捏胸部，腿分开全被看光了……',
        expectedPoseFragment: 'duo_p083',
      },
    ];

    for (const c of cases) {
      const traits = inferRoleplayAutoSceneTraits({
        userContent: c.userContent,
        assistantReply: c.assistantReply,
        allowNsfw: true,
      });
      expect(traits.nsfw, c.userContent).toBe(true);
      expect(traits.duo, c.userContent).toBe(true);
      expect(traits.pose, c.userContent).toContain(c.expectedPoseFragment);
      if (c.expectedSceneFragment) {
        expect(traits.sceneOverride?.toLowerCase(), c.userContent).toContain(
          c.expectedSceneFragment,
        );
      }
    }
  });

  it('rotates deterministically through multi-pose pools and guards service close-ups using inline pose fixtures', () => {
    resetPoseRotationState();

    const cowgirlIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const spec = inferOcSelfieSpecFromTurn({
        oc: TEST_BAIHUJI,
        poses: INLINE_EXPANDED_TEST_POSES,
        userContent: '坐上来自己动吧',
        assistantReply: '嗯啊……坐上来自己晃腰把整根吞进去了……',
        allowNsfw: true,
        autoChannelMode: true,
      });
      expect(spec?.duo).toBe(true);
      const compiled = compileOcSelfiePrompt({
        oc: TEST_BAIHUJI,
        poses: INLINE_EXPANDED_TEST_POSES,
        spec: spec!,
        userContent: '坐上来自己动吧',
        allowNsfw: true,
        allowTrustedSpecIntent: true,
        rotationScopeKey: 'wenai-rot-inline',
      });
      cowgirlIds.push(compiled.poseId ?? '');
    }
    expect(cowgirlIds[0]).toBe('duo_p023');
    expect(new Set(cowgirlIds).size).toBe(3);

    const missionaryIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const spec = inferOcSelfieSpecFromTurn({
        oc: TEST_BAIHUJI,
        poses: INLINE_EXPANDED_TEST_POSES,
        userContent: '把你压在床上用传教士操你',
        assistantReply: '哈啊……被你压在身下顶得好深……',
        allowNsfw: true,
        autoChannelMode: true,
      });
      const compiled = compileOcSelfiePrompt({
        oc: TEST_BAIHUJI,
        poses: INLINE_EXPANDED_TEST_POSES,
        spec: spec!,
        userContent: '把你压在床上用传教士操你',
        allowNsfw: true,
        allowTrustedSpecIntent: true,
        rotationScopeKey: 'wenai-rot-missionary-inline',
      });
      missionaryIds.push(compiled.poseId ?? '');
    }
    expect(missionaryIds[0]).toBe('duo_p003');
    expect(new Set(missionaryIds).size).toBe(3);

    const oralSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_BAIHUJI,
      poses: INLINE_EXPANDED_TEST_POSES,
      userContent: '拍张给我口交深喉的涩图看看',
      assistantReply: '唔姆……给你拍一张……',
      allowNsfw: true,
      autoChannelMode: false,
    });
    const oralCompiled = compileOcSelfiePrompt({
      oc: TEST_BAIHUJI,
      poses: INLINE_EXPANDED_TEST_POSES,
      spec: oralSpec!,
      userContent: '拍张给我口交深喉的涩图看看',
      allowNsfw: true,
    });
    expect(oralCompiled.poseId).toBe('duo_p064');
    expect(oralCompiled.charCaptions).toHaveLength(2);
    expect(oralCompiled.prompt).toContain('fellatio');
    expect(oralCompiled.prompt).not.toContain('parted lips, panting');
    expect(oralCompiled.prompt).not.toMatch(/Character 1:[^\n]*bottomless, pussy/);

    const footSpec = inferOcSelfieSpecFromTurn({
      oc: TEST_BAIHUJI,
      poses: INLINE_EXPANDED_TEST_POSES,
      userContent: '来张丝袜足交的色图',
      assistantReply: '用脚帮你夹住啦~',
      allowNsfw: true,
      autoChannelMode: false,
    });
    const footCompiled = compileOcSelfiePrompt({
      oc: TEST_BAIHUJI,
      poses: INLINE_EXPANDED_TEST_POSES,
      spec: footSpec!,
      userContent: '来张丝袜足交的色图',
      allowNsfw: true,
    });
    expect(footCompiled.poseId).toBe('duo_p069');
    expect(footCompiled.prompt).toContain('footjob');
    expect(footCompiled.prompt).not.toMatch(/Character 1:[^\n]*bottomless, pussy/);
  });
});

describe.runIf(HAS_EXTERNAL_POSES_FILE)(
  'Expanded Style 08 V5 R18 pose catalog (323+ poses from data/ai-packs/oc-poses.json)',
  () => {
    it('registers all 22 new Style 08 V5 verified poses (duo_p064..p083 & full_nsfw_p094..p095) with unique IDs', () => {
      expect(BUILTIN_OC_POSES.length).toBeGreaterThanOrEqual(323);

      const ids = BUILTIN_OC_POSES.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);

      const expectedNewIds = [
        'duo_p064',
        'duo_p065',
        'duo_p066',
        'duo_p067',
        'duo_p068',
        'duo_p069',
        'duo_p070',
        'duo_p071',
        'duo_p072',
        'duo_p073',
        'duo_p074',
        'duo_p075',
        'duo_p076',
        'duo_p077',
        'duo_p078',
        'duo_p079',
        'duo_p080',
        'duo_p081',
        'duo_p082',
        'duo_p083',
        'full_nsfw_p094',
        'full_nsfw_p095',
      ];
      for (const id of expectedNewIds) {
        expect(ids).toContain(id);
      }

      const duoNsfwCount = BUILTIN_OC_POSES.filter((p) => p.tier === 'duo_nsfw').length;
      expect(duoNsfwCount).toBeGreaterThanOrEqual(60);
    });

    it('rotates deterministically through multi-pose pools on disk catalog without repeating', () => {
      resetPoseRotationState();

      const cowgirlIds: string[] = [];
      for (let i = 0; i < 3; i++) {
        const spec = inferOcSelfieSpecFromTurn({
          oc: TEST_BAIHUJI,
          userContent: '坐上来自己动吧',
          assistantReply: '嗯啊……坐上来自己晃腰把整根吞进去了……',
          allowNsfw: true,
          autoChannelMode: true,
        });
        expect(spec?.duo).toBe(true);
        const compiled = compileOcSelfiePrompt({
          oc: TEST_BAIHUJI,
          spec: spec!,
          userContent: '坐上来自己动吧',
          allowNsfw: true,
          allowTrustedSpecIntent: true,
          rotationScopeKey: 'wenai-rot-test',
        });
        cowgirlIds.push(compiled.poseId ?? '');
      }
      expect(cowgirlIds[0]).toBe('duo_p023');
      expect(new Set(cowgirlIds).size).toBe(3);

      const missionaryIds: string[] = [];
      for (let i = 0; i < 3; i++) {
        const spec = inferOcSelfieSpecFromTurn({
          oc: TEST_BAIHUJI,
          userContent: '把你压在床上用传教士操你',
          assistantReply: '哈啊……被你压在身下顶得好深……',
          allowNsfw: true,
          autoChannelMode: true,
        });
        const compiled = compileOcSelfiePrompt({
          oc: TEST_BAIHUJI,
          spec: spec!,
          userContent: '把你压在床上用传教士操你',
          allowNsfw: true,
          allowTrustedSpecIntent: true,
          rotationScopeKey: 'wenai-rot-missionary',
        });
        missionaryIds.push(compiled.poseId ?? '');
      }
      expect(missionaryIds[0]).toBe('duo_p003');
      expect(new Set(missionaryIds).size).toBe(3);
    });

    it('guards oral/footjob close-ups on disk catalog against conflicting parted-lips or pussy tags', () => {
      resetPoseRotationState();

      const oralSpec = inferOcSelfieSpecFromTurn({
        oc: TEST_BAIHUJI,
        userContent: '拍张给我口交深喉的涩图看看',
        assistantReply: '唔姆……给你拍一张……',
        allowNsfw: true,
        autoChannelMode: false,
      });
      expect(oralSpec?.nsfw).toBe(true);
      expect(oralSpec?.duo).toBe(true);
      const oralCompiled = compileOcSelfiePrompt({
        oc: TEST_BAIHUJI,
        spec: oralSpec!,
        userContent: '拍张给我口交深喉的涩图看看',
        allowNsfw: true,
      });
      expect(oralCompiled.poseId).toBe('duo_p064');
      expect(oralCompiled.charCaptions).toHaveLength(2);
      expect(oralCompiled.prompt).toContain('fellatio');
      expect(oralCompiled.prompt).not.toContain('parted lips, panting');
      expect(oralCompiled.prompt).not.toMatch(/Character 1:[^\n]*bottomless, pussy/);

      const footSpec = inferOcSelfieSpecFromTurn({
        oc: TEST_BAIHUJI,
        userContent: '来张丝袜足交的色图',
        assistantReply: '用脚帮你夹住啦~',
        allowNsfw: true,
        autoChannelMode: false,
      });
      expect(footSpec?.nsfw).toBe(true);
      expect(footSpec?.duo).toBe(true);
      const footCompiled = compileOcSelfiePrompt({
        oc: TEST_BAIHUJI,
        spec: footSpec!,
        userContent: '来张丝袜足交的色图',
        allowNsfw: true,
      });
      expect(footCompiled.poseId).toBe('duo_p069');
      expect(footCompiled.prompt).toContain('footjob');
      expect(footCompiled.prompt).not.toMatch(/Character 1:[^\n]*bottomless, pussy/);
    });
  },
);
