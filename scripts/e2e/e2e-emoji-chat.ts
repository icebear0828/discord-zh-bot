import { Client, Routes, type Message } from 'discord.js';
import { loadEnv } from '../../src/config/env.js';
import type { AppContext } from '../../src/core/context.js';
import { handleChatEmojiMessage } from '../../src/events/chatEmojiHandler.js';
import { EmojiConvertService } from '../../src/services/emoji/emojiConvertService.js';
import { parseChatEmojiIntent } from '../../src/services/emoji/emojiIntentParser.js';

const REQUESTS = ['帮我转成gif 叫 e2e_chat_1', '把这张图做成表情包 叫 e2e_chat_2', '加到服务器表情里 叫 e2e_chat_3'];

/**
 * Runs the chat handler against real Discord messages, then removes everything it created.
 * Set E2E_CHANNEL_ID to a private test channel. The bot plays the requesting user.
 */
async function run(): Promise<void> {
  const channelId = process.env.E2E_CHANNEL_ID?.trim();
  if (!channelId) throw new Error('E2E_CHANNEL_ID is required');
  const env = loadEnv();
  const client = new Client({ intents: [] });
  const messages: Message[] = [];
  try {
    // REST only: no gateway session, so the live bot is not affected.
    client.token = env.discordToken;
    client.rest.setToken(env.discordToken);
    const bot = await client.users.fetch(env.discordClientId);
    const { guild_id: guildId } = (await client.rest.get(Routes.channel(channelId))) as { guild_id: string };
    const guild = await client.guilds.fetch(guildId);
    await guild.members.fetch(bot.id);
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isSendable()) throw new Error('channel is not a guild text channel');
    const avatar = bot.displayAvatarURL({ extension: 'png', size: 512 });

    for (const [i, text] of REQUESTS.entries()) {
      const intent = parseChatEmojiIntent(text);
      if (!intent?.name) throw new Error(`intent not recognized: ${text}`);
      const image = await channel.send({ files: [{ attachment: avatar, name: 'src.png' }], flags: 4096 });
      messages.push(image);
      const request = await image.reply({ content: text, flags: 4096 });
      messages.push(request);

      // A fresh service per round: the per-user cooldown is covered by unit tests.
      const ctx = {
        services: { emojiConvert: new EmojiConvertService({ ffmpegPath: env.music?.ffmpegPath }) },
      } as unknown as AppContext;
      const start = Date.now();
      await handleChatEmojiMessage(request, intent, ctx);
      const elapsed = Date.now() - start;

      const after = await channel.messages.fetch({ after: request.id, limit: 5 });
      const answer = after.find((m) => m.reference?.messageId === request.id);
      if (answer) messages.push(answer);
      const emojis = await request.guild!.emojis.fetch();
      const emoji = emojis.find((e) => e.name === intent.name);
      if (!emoji || !answer?.content.includes(emoji.id)) {
        throw new Error(`"${text}" failed: ${answer?.content ?? 'no reply'}`);
      }
      console.log(`[e2e:emoji-chat #${i + 1}/${REQUESTS.length}] OK "${text}" -> ${answer.content} ${elapsed}ms`);
    }
  } finally {
    const guild = messages[0]?.guild;
    if (guild) {
      const names = REQUESTS.map((text) => parseChatEmojiIntent(text)?.name);
      for (const emoji of (await guild.emojis.fetch()).values()) {
        if (names.includes(emoji.name ?? '')) await emoji.delete();
      }
    }
    for (const msg of messages) await msg.delete().catch(() => undefined);
    await client.destroy();
  }
}

void run().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error('[e2e:emoji-chat] FAILED', err);
    process.exit(1);
  },
);
