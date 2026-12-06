import { describe, expect, it } from 'vitest';
import { BUILTIN_OC_POSES } from '../../src/services/ocPoseCatalog.js';
import { compileOcSelfiePrompt } from '../../src/services/ai/selfie/selfiePromptCompiler.js';
import { resetPoseRotationState } from '../../src/services/ai/selfie/selfiePoseSelector.js';
import { inferRoleplayAutoSceneTraits } from '../../src/services/ai/selfie/selfieRoleplayAuto.js';
import { inferOcSelfieSpecFromTurn } from '../../src/services/ai/selfie/selfieTurnInference.js';
import type { AiOcProfile } from '../../src/services/ai/selfie/selfieTypesAndDefaults.js';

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

describe('Expanded Style 08 V5 R18 pose catalog (323+ poses) & multi-pose rotation', () => {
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

  it('rotates deterministically through multi-pose pools without repeating on consecutive turns', () => {
    resetPoseRotationState();

    // Consecutive cowgirl turns: first picks flagship duo_p023, then rotates to duo_p018 / duo_p062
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

    // Consecutive missionary turns rotate across duo_p003 / duo_p074 / duo_p075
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

  it('guards oral/paizuri/handjob/footjob/facial close-ups from injecting conflicting parted-lips or bottomless pussy tags, and triggers in normal channels', () => {
    resetPoseRotationState();

    // Oral deepthroat in normal channel -> mouth-busy expression (no parted lips/panting) and no bottomless/pussy zoom-out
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

    // Footjob in normal channel -> triggers duo_p069 without injecting pussy zoom-out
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
});
