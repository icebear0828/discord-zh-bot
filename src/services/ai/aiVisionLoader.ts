import {
  buildDiscordWebpProxyUrl,
  detectImageMimeFromBuffer,
  inferImageMimeFromMeta,
} from '../../utils/imageSniffer.js';
import type { LlmImageUrlPart } from '../llmClient.js';
import {
  AI_VISION_COMPRESS_THRESHOLD_BYTES,
  MAX_AI_IMAGE_BYTES,
  MAX_AI_IMAGES_PER_MESSAGE,
  MAX_AI_VISION_MAX_SIDE,
  type DiscordAttachmentLike,
} from './aiTypes.js';

export interface LoadedImagePartEntry {
  part: LlmImageUrlPart;
  attachment: DiscordAttachmentLike;
}

const BOT_SELFIE_FILENAME_RE = /^(?:SPOILER_)?oc-selfie-\d+\.[a-z0-9]+$/i;
const SPOILER_SELFIE_FILENAME_RE = /^SPOILER_oc-selfie-\d+\.[a-z0-9]+$/i;
const BOT_DRAW_FILENAME_RE = /^(?:SPOILER_)?nai-(?:draw|img2img)-\d+\.[a-z0-9]+$/i;

const REPLIED_SELFIE_VISUAL_CUE_RE = new RegExp(
  [
    '(?:这[张幅套个]?|那[张幅套个]?|上面[那这]?[张幅]?|刚才[那这]?[张幅]?|你发[的]?[那这]?[张幅]?|原|大|小|配|美|涩|色|黄|床|截|生|出|套|发|看)图',
    '图(?:里|中|上|片|崩|糊|呢|画)',
    '这[张幅](?!嘴|票|卡|单|桌子?|床(?!照))',
    '那[张幅](?!嘴|票|卡|单|桌子?|床(?!照))',
    '照片|自拍|合照|立绘|表情包|四格',
    '画(?:风|面|质|崩|成|得|错|出来|的)|多画|少画',
    '姿势|动作|构图|角度|视角|镜头|特写|全身|半身|景别|光影|打光|背景|前景|滤镜|清晰|模糊|糊了|崩了|畸形|穿帮|多指|少指|六指|手指(?:画|多|少|崩|歪|怪|畸形|粘连|数)|手画|重拍|补拍|拍到|拍出|拍得|拍成|没拍|打码|马赛克|遮罩',
    '穿搭|衣服|服装|裙子|旗袍|女仆装?|兔女郎|水手服|制服|比基尼|泳装|和服|睡衣|内衣|胖次|内裤|丝袜|黑丝|白丝|肉丝|网袜|吊袜带|高跟|靴子|袜子|光脚|赤脚|兔耳|猫耳|发饰|发箍|项圈|颈环|束腰|蕾丝|蝴蝶结',
    '发型|发色|头发|瞳色|眼睛里|眼神|表情|吐舌|脸红|比心|比耶|剪刀手|翘臀|大腿|脚丫|脚趾|身材|腰力|拱桥|蹲着|跪着|趴着|躺着|翘腿|M字|开腿',
    '锐评|评价一下|点评|放大看|细看|怎么长这样|看起来像|看着像',
  ].join('|'),
  'iu',
);

function extractAttachmentBasename(att: DiscordAttachmentLike): string {
  const fromName = att.name?.trim();
  if (fromName) {
    return fromName.split('/').pop() ?? fromName;
  }
  for (const raw of [att.url, att.proxyUrl]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
    const base = withoutQuery.split('/').pop()?.trim();
    if (base) return base;
  }
  return '';
}

export function isSpoilerBotSelfieAttachment(att: DiscordAttachmentLike): boolean {
  if (att.source !== 'replied_message') return false;
  const baseName = extractAttachmentBasename(att);
  return Boolean(baseName && SPOILER_SELFIE_FILENAME_RE.test(baseName));
}

export function isBotSelfieAttachment(att: DiscordAttachmentLike, botId: string): boolean {
  if (att.source !== 'replied_message') return false;
  if (!botId || att.authorId !== botId) return false;
  const baseName = extractAttachmentBasename(att);
  return Boolean(baseName && BOT_SELFIE_FILENAME_RE.test(baseName));
}

export function isBotDrawAttachment(att: DiscordAttachmentLike, botId: string): boolean {
  if (att.source !== 'replied_message') return false;
  if (!botId || att.authorId !== botId) return false;
  const baseName = extractAttachmentBasename(att);
  return Boolean(baseName && BOT_DRAW_FILENAME_RE.test(baseName));
}

export function shouldLoadRepliedBotSelfieImage(userContent: string): boolean {
  const trimmed = userContent.trim();
  if (!trimmed) return true;
  return REPLIED_SELFIE_VISUAL_CUE_RE.test(trimmed);
}

export function filterVisionAttachments(
  attachments: ReadonlyArray<DiscordAttachmentLike> | undefined,
  userContent: string,
  botId: string,
): DiscordAttachmentLike[] {
  if (!attachments || attachments.length === 0) return [];
  const allowRepliedSelfie = shouldLoadRepliedBotSelfieImage(userContent);
  return attachments.filter((att) => {
    if (isSpoilerBotSelfieAttachment(att)) {
      return false;
    }
    if (isBotSelfieAttachment(att, botId) && !allowRepliedSelfie) {
      return false;
    }
    return true;
  });
}

export function inferAttachmentImageMime(att: DiscordAttachmentLike): string | null {
  return inferImageMimeFromMeta(att);
}

export function hasImageAttachmentCandidate(
  attachments: ReadonlyArray<DiscordAttachmentLike> | undefined,
): boolean {
  if (!attachments || attachments.length === 0) return false;
  return attachments.some(
    (att) => (att.size === null || att.size > 0) && inferAttachmentImageMime(att) !== null,
  );
}

function buildVisionFetchCandidates(att: DiscordAttachmentLike, declaredMime: string): string[] {
  if (typeof att.size === 'number' && att.size <= 0) {
    return [];
  }

  const width = typeof att.width === 'number' && att.width > 0 ? Math.floor(att.width) : null;
  const height = typeof att.height === 'number' && att.height > 0 ? Math.floor(att.height) : null;
  const dims = width !== null && height !== null ? { width, height } : null;
  const exceedsSide = dims !== null && Math.max(dims.width, dims.height) > MAX_AI_VISION_MAX_SIDE;
  const exceedsBytesCap = typeof att.size === 'number' && att.size > MAX_AI_IMAGE_BYTES;
  const shouldCompress =
    typeof att.size === 'number' && att.size > AI_VISION_COMPRESS_THRESHOLD_BYTES;

  const urls: string[] = [];
  const pushUnique = (candidate: string | null | undefined): void => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) return;
    if (!urls.includes(trimmed)) {
      urls.push(trimmed);
    }
  };

  if (declaredMime !== 'image/gif' && (exceedsSide || exceedsBytesCap || shouldCompress)) {
    for (const raw of [att.proxyUrl, att.url]) {
      if (!raw) continue;
      const webpUrl = buildDiscordWebpProxyUrl(raw, dims, MAX_AI_VISION_MAX_SIDE);
      if (webpUrl) {
        pushUnique(webpUrl);
        break;
      }
    }
  }

  if (!exceedsBytesCap) {
    pushUnique(att.url);
    pushUnique(att.proxyUrl);
  }

  return urls;
}

export async function loadImagePartsWithMeta(
  attachments: ReadonlyArray<DiscordAttachmentLike>,
  fetchFn: typeof fetch = fetch,
): Promise<LoadedImagePartEntry[]> {
  const candidates: Array<{ att: DiscordAttachmentLike; declaredMime: string }> = [];
  for (const att of attachments) {
    if (typeof att.size === 'number' && att.size <= 0) continue;
    const declaredMime = inferAttachmentImageMime(att);
    if (!declaredMime) continue;
    candidates.push({ att, declaredMime });
    if (candidates.length >= MAX_AI_IMAGES_PER_MESSAGE) break;
  }

  if (candidates.length === 0) return [];

  const entries: LoadedImagePartEntry[] = [];
  for (const { att, declaredMime } of candidates) {
    const candidateUrls = buildVisionFetchCandidates(att, declaredMime);
    let loaded = false;

    for (const targetUrl of candidateUrls) {
      try {
        const res = await fetchFn(targetUrl, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > MAX_AI_IMAGE_BYTES) continue;

        const sniffedMime = detectImageMimeFromBuffer(buf);
        const rawRespMime = res.headers?.get?.('content-type')?.split(';')[0]?.trim().toLowerCase();
        const respMime =
          rawRespMime === 'image/jpg'
            ? 'image/jpeg'
            : rawRespMime && rawRespMime.startsWith('image/')
              ? rawRespMime
              : null;
        const resolvedMime = sniffedMime ?? respMime ?? declaredMime;

        entries.push({
          attachment: att,
          part: {
            type: 'image_url',
            image_url: {
              url: `data:${resolvedMime};base64,${buf.toString('base64')}`,
            },
          },
        });
        loaded = true;
        break;
      } catch {
        // Try next candidate URL or fall through to skip
      }
    }

    if (!loaded) {
      console.info(
        `[ai:vision_skip] name=${att.name ?? 'unnamed'} size=${att.size ?? 'unknown'} urls=${candidateUrls.length}`,
      );
    }
  }

  return entries;
}

export async function loadImageParts(
  attachments: ReadonlyArray<DiscordAttachmentLike>,
  fetchFn: typeof fetch = fetch,
): Promise<LlmImageUrlPart[]> {
  const entries = await loadImagePartsWithMeta(attachments, fetchFn);
  return entries.map((entry) => entry.part);
}
