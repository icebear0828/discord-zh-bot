import type { Client, Message } from 'discord.js';
import type { AppContext } from '../core/context.js';
import {
  canCreateEmoji,
  createServerEmoji,
  EMOJI_PERMISSION_DENIED,
  extractEmojiSources,
} from '../interactions/sharedActions/emojiActions.js';
import { stripBotMention } from '../services/aiService.js';
import { suggestEmojiName, type EmojiSource } from '../services/emoji/emojiConvertService.js';
import { parseChatEmojiIntent, type ChatEmojiIntent } from '../services/emoji/emojiIntentParser.js';

const MAX_EMOJIS_PER_MESSAGE = 5;
const RECENT_LOOKBACK_MESSAGES = 15;
const RECENT_LOOKBACK_MS = 5 * 60_000;

/** Synchronous so regular chat messages pay no extra microtask. */
export function getChatEmojiIntent(
  client: Client,
  message: Message,
  ctx: AppContext,
): ChatEmojiIntent | null {
  const botId = client.user?.id;
  if (!botId || !message.guild || message.author.bot || !ctx.services.emojiConvert) return null;
  if (!message.mentions?.users?.has(botId)) return null;
  // Replying to one bot's image while tagging another pings both; only the typed tag counts,
  // otherwise both bots would add the same emoji.
  const typedBotIds = [...message.content.matchAll(/<@!?(\d+)>/g)]
    .map((m) => m[1]!)
    .filter((id) => id === botId || message.mentions.users.get(id)?.bot);
  if (typedBotIds.length > 0 && typedBotIds[0] !== botId) return null;
  const intent = parseChatEmojiIntent(stripBotMention(message.content, botId));
  if (!intent) return null;
  return ctx.repos.guildConfig.getOrCreate(message.guild.id).modules.fun ? intent : null;
}

/** Media in the message itself, then the replied-to message, then the author's own recent post. */
async function findSources(message: Message): Promise<EmojiSource[]> {
  const own = extractEmojiSources(message);
  if (own.length > 0) return own;
  if (message.reference?.messageId) {
    const replied = await message.fetchReference().catch(() => null);
    return replied ? extractEmojiSources(replied) : [];
  }
  const recent = await message.channel.messages
    .fetch({ limit: RECENT_LOOKBACK_MESSAGES, before: message.id })
    .catch(() => null);
  if (!recent) return [];
  const candidates = [...recent.values()]
    .filter(
      (m) =>
        m.author.id === message.author.id &&
        message.createdTimestamp - m.createdTimestamp <= RECENT_LOOKBACK_MS,
    )
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp);
  for (const candidate of candidates) {
    const sources = extractEmojiSources(candidate);
    if (sources.length > 0) return sources;
  }
  return [];
}

export async function handleChatEmojiMessage(
  message: Message,
  intent: ChatEmojiIntent,
  ctx: AppContext,
): Promise<void> {
  const emojiSvc = ctx.services.emojiConvert;
  const guild = message.guild;
  if (!emojiSvc || !guild) return;

  // The leading symbols mark bot notices, which keeps them out of the AI chat history.
  const reply = async (content: string): Promise<void> => {
    await message.reply({
      content,
      allowedMentions: { parse: [], repliedUser: true },
      failIfNotExists: false,
    });
  };

  if (!canCreateEmoji(message.member?.permissions ?? null)) {
    return reply(`⚠️ ${EMOJI_PERMISSION_DENIED}`);
  }
  const slot = emojiSvc.acquire(message.author.id);
  if (!slot.ok) {
    return reply(
      slot.reason === 'busy' ? '⚠️ 正在处理的人有点多，请几秒后再试。' : '⚠️ 操作太快了，请几秒后再试。',
    );
  }

  try {
    const sources = await findSources(message);
    if (sources.length === 0) {
      return await reply('⚠️ 没找到图片。请把图片和这句话一起发，或者回复那张图片再说一次。');
    }
    if (message.channel.isSendable()) {
      await message.channel.sendTyping().catch(() => undefined);
    }

    const added: string[] = [];
    let failure: string | null = null;
    for (const [i, source] of sources.slice(0, MAX_EMOJIS_PER_MESSAGE).entries()) {
      const base = intent.name ?? suggestEmojiName(source.name, message.id);
      const name = i === 0 ? base : `${base.slice(0, 30)}_${i + 1}`;
      const res = await createServerEmoji({
        emojiSvc,
        guild,
        source,
        name,
        user: message.author,
        onRateLimited: () => {
          void reply('⚠️ Discord 正在限制添加表情的频率，已排队，稍后会自动完成，请勿重复提交。').catch(
            () => undefined,
          );
        },
      });
      if (res.ok) added.push(`${res.emoji.toString()} \`:${name}:\``);
      else failure ??= res.text;
    }

    const lines = [
      ...(added.length > 0 ? [`🆕 已加入服务器表情：${added.join(' ')}`] : []),
      ...(added.length > 0 && intent.invalidName
        ? ['Discord 的表情名字只支持 2~32 位英文、数字或下划线，已自动取名。']
        : []),
      ...(sources.length > MAX_EMOJIS_PER_MESSAGE
        ? [`一次最多处理 ${MAX_EMOJIS_PER_MESSAGE} 张，其余的没有添加。`]
        : []),
      ...(failure ? [`⚠️ ${added.length > 0 ? '部分' : ''}添加失败：${failure}`] : []),
    ];
    await reply(lines.join('\n'));
  } finally {
    slot.release();
  }
}
