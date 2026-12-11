import type { Client, Message } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleMessageCreate,
  resetAiRuntimeGuards,
} from '../../src/events/messageCreate.js';
import { resolveDiscordRoleMentions } from '../../src/services/aiRegex.js';
import { stripBotMention } from '../../src/services/aiService.js';
import { LlmClient } from '../../src/services/llmClient.js';
import { createTestCtx } from '../helpers/testContext.js';

interface CapturedLlmBody {
  messages?: Array<{ role: string; content: string }>;
}

function createCapturingLlmClient(capturedUserMessages: string[]): LlmClient {
  return new LlmClient(
    { baseUrl: 'https://gateway.local/v1', apiKey: 'sk-test', model: 'demo', timeoutMs: 5000 },
    {
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as CapturedLlmBody;
        const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user');
        if (lastUser) {
          capturedUserMessages.push(lastUser.content);
        }
        return new Response(
          JSON.stringify({
            model: 'demo',
            choices: [{ message: { content: '收到，这就来~' } }],
            usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );
}

describe('handleMessageCreate role-mention AI trigger', () => {
  beforeEach(() => {
    resetAiRuntimeGuards();
  });

  it('strips bot user and role mentions via stripBotMention and resolves remaining role mentions', () => {
    expect(stripBotMention('<@&1580661286658773102> 图呢', 'bot-1', ['1580661286658773102'])).toBe(
      '图呢',
    );
    expect(
      stripBotMention('<@&1580308147363516497> <@1574506097375445062> 图呢', '1574506097375445062', [
        '1580661286658773102',
      ]),
    ).toBe('<@&1580308147363516497>  图呢'.trim());
    expect(
      resolveDiscordRoleMentions('<@&1580308147363516497> 图呢', (id) =>
        id === '1580308147363516497' ? '白离卿' : null,
      ),
    ).toBe('@白离卿 图呢');
  });

  it('triggers AI reply when a role owned by the bot is mentioned and strips that role tag', async () => {
    const capturedUserMessages: string[] = [];
    const ctx = createTestCtx({ llmClient: createCapturingLlmClient(capturedUserMessages) });
    const fakeClient = { user: { id: 'bot-2' } } as unknown as Client;
    const replyFn = vi.fn(async () => undefined);

    const msg = {
      id: 'm-role-1',
      channelId: 'wa-chan',
      content: '<@&1580661286658773102> 图呢',
      createdTimestamp: Date.now(),
      author: { id: 'u1', bot: false, username: 'icebear4922' },
      member: { displayName: 'icebear4922' },
      guild: {
        id: 'g1',
        roles: { cache: new Map([['1580661286658773102', { id: '1580661286658773102', name: '后宫' }]]) },
        members: {
          me: {
            id: 'bot-2',
            roles: { cache: new Map([['1580661286658773102', { id: '1580661286658773102', name: '后宫' }]]) },
          },
          cache: new Map(),
        },
      },
      mentions: {
        users: new Map(),
        roles: new Map([['1580661286658773102', { id: '1580661286658773102', name: '后宫' }]]),
      },
      attachments: new Map(),
      embeds: [],
      reference: null,
      channel: {
        isTextBased: () => true,
        isSendable: () => true,
        sendTyping: vi.fn(async () => undefined),
        messages: { fetch: vi.fn(async () => new Map()) },
      },
      reply: replyFn,
    } as unknown as Message;

    await handleMessageCreate(fakeClient, msg, ctx);

    expect(replyFn).toHaveBeenCalledTimes(1);
    expect(capturedUserMessages).toHaveLength(1);
    expect(capturedUserMessages[0]).toContain('图呢');
    expect(capturedUserMessages[0]).not.toContain('1580661286658773102');
    ctx.db.close();
  });

  it('triggers AI reply on bare owned role mention and ignores unowned roles and @everyone guild-id role', async () => {
    const capturedUserMessages: string[] = [];
    const ctx = createTestCtx({ llmClient: createCapturingLlmClient(capturedUserMessages) });
    const fakeClient = { user: { id: 'bot-2' } } as unknown as Client;
    const replyFn = vi.fn(async () => undefined);

    const makeRoleMsg = (id: string, content: string, mentionedRoleId: string, roleName: string) =>
      ({
        id,
        channelId: 'wa-chan',
        content,
        createdTimestamp: Date.now(),
        author: { id: `u-${id}`, bot: false, username: `u-${id}` },
        member: { displayName: `u-${id}` },
        guild: {
          id: 'g1',
          roles: { cache: new Map([[mentionedRoleId, { id: mentionedRoleId, name: roleName }]]) },
          members: {
            me: {
              id: 'bot-2',
              roles: {
                cache: new Map([
                  ['g1', { id: 'g1', name: '@everyone' }],
                  ['role-bot', { id: 'role-bot', name: '后宫' }],
                ]),
              },
            },
            cache: new Map(),
          },
        },
        mentions: {
          users: new Map(),
          roles: new Map([[mentionedRoleId, { id: mentionedRoleId, name: roleName }]]),
        },
        attachments: new Map(),
        embeds: [],
        reference: null,
        channel: {
          isTextBased: () => true,
          isSendable: () => true,
          sendTyping: vi.fn(async () => undefined),
          messages: { fetch: vi.fn(async () => new Map()) },
        },
        reply: replyFn,
      }) as unknown as Message;

    // 1. Bare owned role mention without extra text -> triggers AI with contextual hint
    await handleMessageCreate(fakeClient, makeRoleMsg('m1', '<@&role-bot>', 'role-bot', '后宫'), ctx);
    // 2. Unowned role -> ignored
    await handleMessageCreate(fakeClient, makeRoleMsg('m2', '<@&role-other> 看看', 'role-other', '路人'), ctx);
    // 3. @everyone (roleId === guild.id) -> ignored
    await handleMessageCreate(fakeClient, makeRoleMsg('m3', '<@&g1> 大家好', 'g1', '@everyone'), ctx);

    expect(replyFn).toHaveBeenCalledTimes(1);
    expect(capturedUserMessages).toHaveLength(1);
    expect(capturedUserMessages[0]).toContain('艾特了你');
    expect(capturedUserMessages[0]).not.toContain('role-bot');
    ctx.db.close();
  });

  it('resolves unowned role mentions to @RoleName and falls back to fetchMe when me cache is empty', async () => {
    const capturedUserMessages: string[] = [];
    const ctx = createTestCtx({ llmClient: createCapturingLlmClient(capturedUserMessages) });
    const fakeClient = { user: { id: 'bot-1' } } as unknown as Client;
    const replyFn = vi.fn(async () => undefined);
    const sisterRoleId = '1580308147363516497';
    const haremRoleId = '1580661286658773102';
    const fetchMe = vi.fn(async () => ({
      id: 'bot-1',
      roles: {
        cache: new Map([[haremRoleId, { id: haremRoleId, name: '后宫' }]]),
      },
    }));

    const msg = {
      id: 'm-fetchme',
      channelId: 'wa-chan',
      content: `<@&${sisterRoleId}> <@&${haremRoleId}> 图呢`,
      createdTimestamp: Date.now(),
      author: { id: 'u-fm', bot: false, username: 'icebear4922' },
      member: { displayName: 'icebear4922' },
      guild: {
        id: 'g1',
        roles: {
          cache: new Map([
            [sisterRoleId, { id: sisterRoleId, name: '白离卿' }],
            [haremRoleId, { id: haremRoleId, name: '后宫' }],
          ]),
        },
        members: {
          me: null,
          cache: new Map(),
          fetchMe,
        },
      },
      mentions: {
        users: new Map(),
        roles: new Map([
          [sisterRoleId, { id: sisterRoleId, name: '白离卿' }],
          [haremRoleId, { id: haremRoleId, name: '后宫' }],
        ]),
      },
      attachments: new Map(),
      embeds: [],
      reference: null,
      channel: {
        isTextBased: () => true,
        isSendable: () => true,
        sendTyping: vi.fn(async () => undefined),
        messages: { fetch: vi.fn(async () => new Map()) },
      },
      reply: replyFn,
    } as unknown as Message;

    await handleMessageCreate(fakeClient, msg, ctx);

    expect(fetchMe).toHaveBeenCalledTimes(1);
    expect(replyFn).toHaveBeenCalledTimes(1);
    expect(capturedUserMessages[0]).toContain('@白离卿');
    expect(capturedUserMessages[0]).toContain('图呢');
    expect(capturedUserMessages[0]).not.toContain(haremRoleId);
    expect(capturedUserMessages[0]).not.toContain('<@&');
    ctx.db.close();
  });
});
