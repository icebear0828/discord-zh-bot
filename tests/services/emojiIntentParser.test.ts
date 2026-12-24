import { describe, expect, it } from 'vitest';
import { parseChatEmojiIntent } from '../../src/services/emoji/emojiIntentParser.js';

describe('parseChatEmojiIntent', () => {
  it.each([
    '帮我转成gif',
    '帮我转成 GIF！',
    '转gif',
    '把这个转成gif',
    '这个帮我转成gif吧',
    '把这张图做成表情包',
    '帮我把这个视频转成表情',
    '麻烦把上面的图片添加到服务器表情里',
    '加表情',
    '能不能帮我把这张图变成动态表情？',
    '，帮我转换成gif谢谢',
  ])('matches: %s', (text) => {
    expect(parseChatEmojiIntent(text)).toEqual({ name: null, invalidName: false });
  });

  it('extracts the requested name and flags names Discord rejects', () => {
    expect(parseChatEmojiIntent('转成gif 叫 happy_cat')).toEqual({ name: 'happy_cat', invalidName: false });
    expect(parseChatEmojiIntent('做成表情包，名字叫doge吧')).toEqual({ name: 'doge', invalidName: false });
    expect(parseChatEmojiIntent('做成表情包叫猫猫')).toEqual({ name: null, invalidName: true });
  });

  it.each([
    '',
    '你好',
    '做个表情包',
    '把你自己做成表情包',
    '画一张四格表情包',
    '怎么转成gif',
    'gif是什么',
    '你这个表情好可爱',
    '帮我转成文字',
    '不要转成gif',
    '转成gif的原理是什么',
  ])('leaves to AI chat: %s', (text) => {
    expect(parseChatEmojiIntent(text)).toBeNull();
  });
});
