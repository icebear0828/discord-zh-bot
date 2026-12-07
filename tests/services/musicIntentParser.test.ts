import { describe, expect, it } from 'vitest';
import { parseChatMusicIntent } from '../../src/services/music/musicIntentParser.js';

describe('parseChatMusicIntent', () => {
  it('parses natural Chinese play intents and strips polite trailing particles', () => {
    expect(parseChatMusicIntent('放首晴天')).toEqual({ action: 'play', query: '晴天' });
    expect(parseChatMusicIntent('帮我放一首周杰伦 稻香吧')).toEqual({
      action: 'play',
      query: '周杰伦 稻香',
    });
    expect(parseChatMusicIntent('来首《起风了》')).toEqual({
      action: 'play',
      query: '起风了',
    });
    expect(parseChatMusicIntent('点歌 恋爱循环')).toEqual({
      action: 'play',
      query: '恋爱循环',
    });
    expect(parseChatMusicIntent('播放：夜曲')).toEqual({
      action: 'play',
      query: '夜曲',
    });
    expect(parseChatMusicIntent('给我放个歌 青花瓷听听')).toEqual({
      action: 'play',
      query: '青花瓷',
    });
    expect(parseChatMusicIntent('来一曲 Lemon')).toEqual({
      action: 'play',
      query: 'Lemon',
    });
    expect(parseChatMusicIntent('放 https://www.bilibili.com/video/BV1GJ411x7h7')).toEqual({
      action: 'play',
      query: 'https://www.bilibili.com/video/BV1GJ411x7h7',
    });
    expect(parseChatMusicIntent('听一下 BV1GJ411x7h7')).toEqual({
      action: 'play',
      query: 'BV1GJ411x7h7',
    });
    expect(parseChatMusicIntent('点首Taylor swift 的fearless')).toEqual({
      action: 'play',
      query: 'Taylor swift fearless',
    });
    expect(parseChatMusicIntent('点首夜的第七章')).toEqual({
      action: 'play',
      query: '夜的第七章',
    });
  });

  it('parses explicit playback control intents', () => {
    expect(parseChatMusicIntent('切歌')).toEqual({ action: 'skip' });
    expect(parseChatMusicIntent('下一首吧')).toEqual({ action: 'skip' });
    expect(parseChatMusicIntent('暂停播放')).toEqual({ action: 'pause' });
    expect(parseChatMusicIntent('继续放歌')).toEqual({ action: 'resume' });
    expect(parseChatMusicIntent('别放歌了')).toEqual({ action: 'stop' });
    expect(parseChatMusicIntent('退出语音')).toEqual({ action: 'stop' });
    expect(parseChatMusicIntent('看看歌单')).toEqual({ action: 'queue' });
    expect(parseChatMusicIntent('现在放的什么歌')).toEqual({ action: 'queue' });
  });

  it('does NOT hijack normal RP/chat messages', () => {
    expect(parseChatMusicIntent('来点涩图')).toBeNull();
    expect(parseChatMusicIntent('放开我')).toBeNull();
    expect(parseChatMusicIntent('放学了吗')).toBeNull();
    expect(parseChatMusicIntent('点个赞')).toBeNull();
    expect(parseChatMusicIntent('你在干嘛呀')).toBeNull();
    expect(parseChatMusicIntent('唱得真好听')).toBeNull();
    expect(parseChatMusicIntent('放一张自拍')).toBeNull();
    expect(parseChatMusicIntent('暂停一下聊天')).toBeNull();
  });
});
