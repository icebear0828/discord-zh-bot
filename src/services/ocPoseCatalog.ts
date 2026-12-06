import fs from 'node:fs';
import path from 'node:path';

export type OcCameraAngle = 'front' | 'three_quarter' | 'high' | 'low' | 'side';

export type OcPoseTier = 'sfw' | 'spicy' | 'nsfw' | 'duo_hug' | 'duo_nsfw';

export type OcPoseCluster =
  | 'cute_heart'
  | 'cute_peace'
  | 'cute_face'
  | 'cute_playful'
  | 'cute_shy'
  | 'stand_casual'
  | 'stand_lookback'
  | 'sit_relaxed'
  | 'sit_girl'
  | 'squat_kneel'
  | 'lie_casual'
  | 'spicy_upper'
  | 'spicy_curve'
  | 'nsfw_tease'
  | 'nsfw_open'
  | 'nsfw_present'
  | 'nsfw_spread'
  | 'nsfw_masturbate'
  | 'duo_cuddle'
  | 'duo_intimate';

export interface OcPosePreset {
  readonly id: string;
  readonly name: string;
  readonly cluster: OcPoseCluster;
  readonly tier: OcPoseTier;
  readonly framing: 'portrait' | 'upper' | 'full';
  readonly defaultAngle: OcCameraAngle;
  readonly keywordsZh: readonly string[];
  readonly actionTags: string;
  readonly partnerActionTags?: string;
  readonly sentence: string;
  readonly guard?: string;
}

export type OcPoseDefinition = OcPosePreset;

export const OC_CAMERA_ANGLE_TAGS: Record<OcCameraAngle, string> = {
  front: 'straight on',
  three_quarter: 'three-quarter view',
  high: 'from above, high angle',
  low: 'from below, low angle',
  side: 'from side, profile',
};

const VALID_POSE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_POSE_TIERS: ReadonlySet<string> = new Set<OcPoseTier>([
  'sfw', 'spicy', 'nsfw', 'duo_hug', 'duo_nsfw',
]);
const VALID_POSE_FRAMINGS: ReadonlySet<string> = new Set(['portrait', 'upper', 'full']);
const VALID_POSE_ANGLES: ReadonlySet<string> = new Set<OcCameraAngle>([
  'front', 'three_quarter', 'high', 'low', 'side',
]);
const VALID_POSE_CLUSTERS: ReadonlySet<string> = new Set<OcPoseCluster>([
  'cute_heart', 'cute_peace', 'cute_face', 'cute_playful', 'cute_shy',
  'stand_casual', 'stand_lookback', 'sit_relaxed', 'sit_girl', 'squat_kneel', 'lie_casual',
  'spicy_upper', 'spicy_curve',
  'nsfw_tease', 'nsfw_open', 'nsfw_present', 'nsfw_spread', 'nsfw_masturbate',
  'duo_cuddle', 'duo_intimate',
]);

function makePose(
  id: string,
  name: string,
  cluster: OcPoseCluster,
  tier: OcPoseTier,
  framing: 'portrait' | 'upper' | 'full',
  defaultAngle: OcCameraAngle,
  keywordsZh: readonly string[],
  actionTags: string,
  sentence: string,
  partnerActionTags?: string,
  guard?: string,
): OcPoseDefinition {
  return {
    id, name, cluster, tier, framing, defaultAngle, keywordsZh, actionTags, sentence,
    ...(partnerActionTags ? { partnerActionTags } : {}),
    ...(guard ? { guard } : {}),
  };
}

/**
 * Minimal 12-pose clean non-explicit fallback catalog covering all 5 OcPoseTiers and all 3
 * catalog framings when the gitignored external pack `data/ai-packs/oc-poses.json` is absent.
 */
export const FALLBACK_OC_POSES: readonly OcPoseDefinition[] = [
  makePose('upper_p001', '胸前双手比心', 'cute_heart', 'sfw', 'upper', 'front', ['胸前比心', '双手比心', '比心'], 'heart hands, hands in front of chest, bright smile, blush, looking at viewer', 'The girl forms a neat heart shape with both hands in front of her chest while smiling warmly at the viewer,'),
  makePose('upper_p002', '头顶双臂比心', 'cute_heart', 'sfw', 'upper', 'front', ['头顶比心', '大比心', '双臂比心', '比心'], 'arms overhead, overhead heart gesture, cheerful open-mouth smile, looking at viewer', 'The girl raises both arms high above her head to form a big heart shape with a bright playful smile,'),
  makePose('upper_p003', '脸侧手指比心', 'cute_heart', 'sfw', 'portrait', 'three_quarter', ['手指比心', '脸侧比心', '单手比心', '比心'], 'finger heart near cheek, slight head tilt, wink, sweet smile, looking at viewer', 'The girl tilts her head slightly and holds a delicate finger heart beside her blushing cheek,'),
  makePose('upper_p008', '招财猫猫爪手势', 'cute_playful', 'sfw', 'upper', 'front', ['招财猫', '猫爪', '喵喵手势'], 'paw pose, curled hands raised beside cheeks, beckoning cat gesture, playful smile, looking at viewer', 'The girl curls both hands like cute beckoning cat paws beside her cheeks with a lively smile,', undefined, '-1.5::cat ears on girl, animal ears on girl, tail on girl::'),
  makePose('upper_p013', '双掌托腮花苞', 'cute_face', 'sfw', 'portrait', 'front', ['双掌托腮', '花苞手势', '双手托腮'], 'both hands cupping cheeks, flower cup pose, elbows close, soft warm smile, looking at viewer', 'The girl cups both cheeks gently in her palms like a blooming flower while smiling warmly at the camera,'),
  makePose('upper_p021', '俏皮敬礼', 'cute_peace', 'sfw', 'upper', 'front', ['敬礼', 'salute'], 'two-finger salute at brow, crisp posture, spirited confident smile, wink, looking at viewer', 'The girl gives a crisp playful salute at the edge of her brow with a bright confident smile,'),
  makePose('full_std_p001', '后仰坐单膝立起', 'sit_relaxed', 'sfw', 'full', 'three_quarter', ['后仰坐单膝'], 'sitting, leaning back on hands, one knee raised, other leg extended, relaxed smile, looking at viewer', 'The girl sits leaning comfortably back on her hands with one knee drawn up and the other leg stretched out,'),
  makePose('full_std_p015', '自然重心站姿扶腰', 'stand_casual', 'sfw', 'full', 'front', ['对立式站姿', '日常站姿'], 'standing, contrapposto, weight on one leg, one hand on hip, relaxed natural smile, looking at viewer', 'The girl stands in a natural contrapposto stance with one hand resting lightly on her hip,'),
  makePose('full_sexy_p001', 'S形顶胯站姿', 'spicy_curve', 'spicy', 'full', 'front', ['S形站姿', '胯部侧顶'], 'standing, pronounced s-curve posture, hip shifted sharply to side, one hand on waist, alluring smile, looking at viewer', 'The girl stands in a pronounced S-curve silhouette with her hip shifted gracefully to one side,'),
  makePose('full_sexy_fallback', '床边慵懒侧倚', 'nsfw_open', 'nsfw', 'full', 'three_quarter', ['床边慵懒倚靠'], 'reclining gracefully on rumpled bedsheets, leaning back on elbows, knees bent relaxed, blushing deeply, shy alluring gaze, looking at viewer', 'Reclining gracefully on soft rumpled bedsheets propped on her elbows, the blushing girl gazes softly toward the viewer,'),
  makePose('duo_p053', '站立背后温柔环抱', 'duo_cuddle', 'duo_hug', 'upper', 'front', ['背后环抱', '从后面抱你', '背后抱'], 'standing wrapped in partner arms from behind, resting hands lightly over his forearms, warm happy blush, looking at viewer, target#hug from behind', 'Wrapped warmly from behind in two protective arms, the girl rests her hands over his forearms with a gentle blushing smile,', 'standing behind the girl, wrapping both arms gently across her shoulders and waist, face shadowed behind her hair, source#hug from behind'),
  makePose('duo_p003', '亲密依偎卧姿', 'duo_intimate', 'duo_nsfw', 'upper', 'three_quarter', ['亲密依偎'], 'reclining close on rumpled bedsheets, fingers intertwined, deep blush, affectionate gaze, looking up at viewer, target#hug', 'Lying closely together on soft rumpled sheets with fingers intertwined, the blushing girl gazes up warmly,', 'leaning closely beside the girl holding her hand, head cropped out of frame, faceless male, source#hug', '-1.8::male face::'),
];

interface DiskPoseCacheEntry {
  mtimeMs: number;
  size: number;
  poses: readonly OcPoseDefinition[];
}

const diskPoseCache = new Map<string, DiskPoseCacheEntry>();

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateDiskPoseEntry(raw: unknown): OcPoseDefinition | null {
  if (!isObjectRecord(raw)) return null;
  const id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
  if (!id || !VALID_POSE_ID_RE.test(id)) return null;

  const actionTags = typeof raw['actionTags'] === 'string' ? raw['actionTags'].trim().slice(0, 600) : '';
  const sentence = typeof raw['sentence'] === 'string' ? raw['sentence'].trim().slice(0, 600) : '';
  if (!actionTags || !sentence) return null;

  const clusterRaw = typeof raw['cluster'] === 'string' ? raw['cluster'].trim() : '';
  const tierRaw = typeof raw['tier'] === 'string' ? raw['tier'].trim() : '';
  const framingRaw = typeof raw['framing'] === 'string' ? raw['framing'].trim() : '';
  const angleRaw = typeof raw['defaultAngle'] === 'string' ? raw['defaultAngle'].trim() : '';
  if (
    !VALID_POSE_CLUSTERS.has(clusterRaw) ||
    !VALID_POSE_TIERS.has(tierRaw) ||
    !VALID_POSE_FRAMINGS.has(framingRaw) ||
    !VALID_POSE_ANGLES.has(angleRaw)
  ) {
    return null;
  }

  const name = typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'].trim().slice(0, 80) : id;
  const keywordsZh = Array.isArray(raw['keywordsZh'])
    ? raw['keywordsZh']
        .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
        .map((k) => k.trim().slice(0, 40))
        .slice(0, 16)
    : [name];
  const partnerActionTags =
    typeof raw['partnerActionTags'] === 'string' && raw['partnerActionTags'].trim()
      ? raw['partnerActionTags'].trim().slice(0, 600)
      : undefined;
  const guard =
    typeof raw['guard'] === 'string' && raw['guard'].trim()
      ? raw['guard'].trim().slice(0, 300)
      : undefined;

  return makePose(
    id, name, clusterRaw as OcPoseCluster, tierRaw as OcPoseTier,
    framingRaw as 'portrait' | 'upper' | 'full', angleRaw as OcCameraAngle,
    keywordsZh.length > 0 ? keywordsZh : [name], actionTags, sentence, partnerActionTags, guard,
  );
}

/**
 * Load external OC pose definitions from disk (with `mtimeMs` + `size` stat caching).
 * Accepts `{ version?: string; poses: OcPoseDefinition[] }` or raw `OcPoseDefinition[]`.
 * Skips malformed entries and falls back to `FALLBACK_OC_POSES` on ENOENT, parse error, or empty list.
 */
export function loadOcPosesFromDisk(
  filePath = path.resolve('./data/ai-packs/oc-poses.json'),
): readonly OcPoseDefinition[] {
  const resolvedPath = path.resolve(filePath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    diskPoseCache.delete(resolvedPath);
    return FALLBACK_OC_POSES;
  }

  const cached = diskPoseCache.get(resolvedPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.poses;
  }

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    const rawList: unknown[] = Array.isArray(parsed)
      ? parsed
      : isObjectRecord(parsed) && Array.isArray(parsed['poses'])
        ? (parsed['poses'] as unknown[])
        : [];

    const seenIds = new Set<string>();
    const validPoses: OcPoseDefinition[] = [];
    for (const item of rawList) {
      const validated = validateDiskPoseEntry(item);
      if (!validated || seenIds.has(validated.id)) continue;
      seenIds.add(validated.id);
      validPoses.push(validated);
    }

    const result = validPoses.length > 0 ? validPoses : FALLBACK_OC_POSES;
    diskPoseCache.set(resolvedPath, { mtimeMs: stat.mtimeMs, size: stat.size, poses: result });
    return result;
  } catch {
    diskPoseCache.delete(resolvedPath);
    return FALLBACK_OC_POSES;
  }
}

export const BUILTIN_OC_POSES: readonly OcPoseDefinition[] = new Proxy(
  [] as readonly OcPoseDefinition[],
  {
    get(_target, prop) {
      const current = loadOcPosesFromDisk();
      const value: unknown = Reflect.get(current, prop, current);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(current)
        : value;
    },
    has(_target, prop) {
      return Reflect.has(loadOcPosesFromDisk(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(loadOcPosesFromDisk());
    },
    getOwnPropertyDescriptor(_target, prop) {
      const current = loadOcPosesFromDisk();
      const desc = Reflect.getOwnPropertyDescriptor(current, prop);
      return desc && prop !== 'length' ? { ...desc, configurable: true } : desc;
    },
  },
);
