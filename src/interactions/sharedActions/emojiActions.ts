import {
  PermissionFlagsBits,
  type Guild,
  type GuildEmoji,
  type Message,
  type PermissionsBitField,
  type User,
} from 'discord.js';
import {
  collectEmojiSources,
  EMOJI_MAX_DURATION_SEC,
  type EmojiConvertService,
  type EmojiFailureReason,
  type EmojiSource,
} from '../../services/emoji/emojiConvertService.js';
import { extractDiscordErrorCode } from '../menuHelpers.js';

export const EMOJI_PERMISSION_DENIED = '需要 Discord 的「创建表情」或「管理表情」权限才能添加服务器表情。';

export function canCreateEmoji(permissions: Readonly<PermissionsBitField> | null): boolean {
  return (
    permissions?.any([
      PermissionFlagsBits.CreateGuildExpressions,
      PermissionFlagsBits.ManageGuildExpressions,
    ]) ?? false
  );
}

export function extractEmojiSources(message: Message): EmojiSource[] {
  const messages = [message, ...message.messageSnapshots.values()];
  return collectEmojiSources({
    attachments: messages.flatMap((m) =>
      [...m.attachments.values()].map((a) => ({
        url: a.url,
        name: a.name,
        contentType: a.contentType,
      })),
    ),
    embeds: messages.flatMap((m) =>
      m.embeds.map((e) => ({
        type: e.data.type ?? null,
        imageUrl: e.image?.proxyURL ?? e.image?.url ?? null,
        videoUrl: e.video?.proxyURL ?? null,
        thumbnailUrl: e.thumbnail?.proxyURL ?? null,
      })),
    ),
    stickers: messages.flatMap((m) =>
      [...m.stickers.values()].map((s) => ({ url: s.url, name: s.name, format: s.format })),
    ),
  });
}

/** discord.js silently queues rate-limited requests, so tell the user instead of hanging. */
const CREATE_NOTICE_TIMEOUT_MS = 30_000;

const FAILURE_TEXT: Readonly<Record<EmojiFailureReason, string>> = {
  download_failed: '原图下载失败，可能已被删除或链接过期，请稍后再试。',
  input_too_large: '原文件超过 25 MB，请换个小一点的文件。',
  unsupported: '不支持该文件格式，目前支持 PNG / JPG / WebP / GIF / MP4 / MOV / WebM。',
  convert_failed: '转换失败，文件可能已损坏，或是暂不支持的动态 WebP。',
  output_too_large: `压缩后仍超过 Discord 的 256 KB 表情上限，请换个更短的动图（最多取前 ${EMOJI_MAX_DURATION_SEC} 秒）。`,
};

function describeCreateError(err: unknown): string | null {
  switch (Number(extractDiscordErrorCode(err))) {
    case 30008:
    case 30018:
      return '服务器表情名额已满，请先删除一些旧表情。';
    case 50013:
      return '机器人缺少「创建表情」权限，请在服务器身份组设置中开启。';
    default:
      return null;
  }
}

/** Converts one source and uploads it; shared by the right-click modal and chat requests. */
export async function createServerEmoji(params: {
  emojiSvc: EmojiConvertService;
  guild: Guild;
  source: EmojiSource;
  name: string;
  user: User;
  onRateLimited: () => void;
}): Promise<{ ok: true; emoji: GuildEmoji } | { ok: false; text: string }> {
  const converted = await params.emojiSvc.convert(params.source);
  if (!converted.ok) return { ok: false, text: FAILURE_TEXT[converted.reason] };

  const notice = setTimeout(params.onRateLimited, CREATE_NOTICE_TIMEOUT_MS);
  try {
    const emoji = await params.guild.emojis.create({
      attachment: converted.image,
      name: params.name,
      reason: `Added by ${params.user.username} (${params.user.id})`,
    });
    return { ok: true, emoji };
  } catch (err) {
    const text = describeCreateError(err);
    if (!text) throw err;
    return { ok: false, text };
  } finally {
    clearTimeout(notice);
  }
}
