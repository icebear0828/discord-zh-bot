import { describe, expect, it } from 'vitest';
import {
  applyHotwordCorrections,
  classifyVoiceControlAndWake,
} from '../../src/services/voice/hotwordAndWake.js';
import { parseChatMusicIntent } from '../../src/services/music/musicIntentParser.js';
import type {
  ConversationRuntimeConfig,
  HotwordRuntimeConfig,
} from '../../src/services/voice/voiceConfigStore.js';

const HOTWORD_CFG: HotwordRuntimeConfig = {
  exactReplacements: {
    虎机: '虎姬',
    白虎机: '白虎姬',
    小住手: '小助手',
  },
  regexReplacements: [
    {
      pattern: '[白百柏拜][虎狐户护呼糊][姬机鸡基记]',
      flags: 'g',
      replacement: '白虎姬',
    },
    {
      pattern: '[却缺鹊雀][魂混浑]',
      flags: 'g',
      replacement: '雀魂',
    },
    {
      pattern: '[invalid-regex(',
      flags: 'g',
      replacement: 'SHOULD_NOT_THROW',
    },
  ],
};

const CONVO_CFG: ConversationRuntimeConfig = {
  wakeWords: ['白虎姬', '小姬', '虎姬'],
  stopPhrases: ['闭嘴', '别说了', '停一下', '停下', '打住', '先别说'],
  leavePhrases: ['退出语音', '退语音', '离开语音', '下麦'],
  allowNonAdminVoiceLeave: false,
  hotWindowSec: 25,
  multiUserHotWindowScope: 'active_speaker',
  rollingContextMaxTurns: 15,
  rollingContextMaxAgeSec: 300,
  emptyChannelAutoLeaveSec: 60,
  idleAutoLeaveSec: 600,
  echoUserTranscriptToTextChat: true,
  voiceReplyStyleHint: '',
};

describe('applyHotwordCorrections', () => {
  it('applies exact replacements longest-first and regex homophone replacements safely', () => {
    expect(applyHotwordCorrections('白虎机今天打却魂吗', HOTWORD_CFG)).toBe('白虎姬今天打雀魂吗');
    expect(applyHotwordCorrections('百户姬，来一把雀混！', HOTWORD_CFG)).toBe('白虎姬，来一把雀魂！');
    expect(applyHotwordCorrections('小住手帮我查一下', HOTWORD_CFG)).toBe('小助手帮我查一下');
  });

  it('prefers longer exact replacement keys over shorter overlapping keys', () => {
    const cfg: HotwordRuntimeConfig = {
      exactReplacements: {
        星: '星星',
        星币: '星辰币',
      },
      regexReplacements: [],
    };
    expect(applyHotwordCorrections('给我一百星币', cfg)).toBe('给我一百星辰币');
  });

  it('skips malformed regex rules without throwing', () => {
    expect(() => applyHotwordCorrections('测试正常文本', HOTWORD_CFG)).not.toThrow();
    expect(applyHotwordCorrections('测试正常文本', HOTWORD_CFG)).toBe('测试正常文本');
  });
});

describe('classifyVoiceControlAndWake', () => {
  it('classifies leave phrases accurately without false-matching mid-sentence mentions', () => {
    expect(classifyVoiceControlAndWake('退出语音', CONVO_CFG)).toEqual({ kind: 'leave' });
    expect(classifyVoiceControlAndWake('喂，退出语音吧。', CONVO_CFG)).toEqual({ kind: 'leave' });
    expect(classifyVoiceControlAndWake('白虎姬，下麦吧！', CONVO_CFG)).toEqual({ kind: 'leave' });

    const midSentence = classifyVoiceControlAndWake('我昨天刚退出语音网就断了', CONVO_CFG);
    expect(midSentence).toEqual({ kind: 'none', text: '我昨天刚退出语音网就断了' });
  });

  it('classifies stop phrases accurately without false-matching mid-sentence substrings', () => {
    expect(classifyVoiceControlAndWake('闭嘴！', CONVO_CFG)).toEqual({ kind: 'stop' });
    expect(classifyVoiceControlAndWake('别说了', CONVO_CFG)).toEqual({ kind: 'stop' });
    expect(classifyVoiceControlAndWake('哎，停一下吧。', CONVO_CFG)).toEqual({ kind: 'stop' });
    expect(classifyVoiceControlAndWake('白虎姬，先别说啦', CONVO_CFG)).toEqual({ kind: 'stop' });

    expect(classifyVoiceControlAndWake('我朋友今天别说了有多惨', CONVO_CFG)).toEqual({
      kind: 'none',
      text: '我朋友今天别说了有多惨',
    });
    expect(classifyVoiceControlAndWake('刚才那局差点打住对面', CONVO_CFG)).toEqual({
      kind: 'none',
      text: '刚才那局差点打住对面',
    });
  });

  it('matches wake words (longest first) and strips leading interjections + wake word + punctuation for downstream music intent', () => {
    const match1 = classifyVoiceControlAndWake('白虎姬，放首晴天。', CONVO_CFG);
    expect(match1).toEqual({
      kind: 'wake',
      wakeWord: '白虎姬',
      strippedContent: '放首晴天',
    });
    if (match1.kind === 'wake') {
      expect(parseChatMusicIntent(match1.strippedContent)).toEqual({
        action: 'play',
        query: '晴天',
      });
    }

    const match2 = classifyVoiceControlAndWake('喂，白虎姬，放首晴天。', CONVO_CFG);
    expect(match2).toEqual({
      kind: 'wake',
      wakeWord: '白虎姬',
      strippedContent: '放首晴天',
    });

    const match3 = classifyVoiceControlAndWake('白虎姬，今天晚上吃什么？', CONVO_CFG);
    expect(match3).toEqual({
      kind: 'wake',
      wakeWord: '白虎姬',
      strippedContent: '今天晚上吃什么？',
    });

    const match4 = classifyVoiceControlAndWake('白虎姬！', CONVO_CFG);
    expect(match4).toEqual({
      kind: 'wake',
      wakeWord: '白虎姬',
      strippedContent: '',
    });
  });

  it('supports suffix and mid-sentence wake words cleanly', () => {
    expect(classifyVoiceControlAndWake('切歌吧，小姬。', CONVO_CFG)).toEqual({
      kind: 'wake',
      wakeWord: '小姬',
      strippedContent: '切歌吧',
    });

    expect(classifyVoiceControlAndWake('我觉得白虎姬今天很可爱。', CONVO_CFG)).toEqual({
      kind: 'wake',
      wakeWord: '白虎姬',
      strippedContent: '我觉得白虎姬今天很可爱。',
    });
  });

  it('returns none for normal non-waking chatter', () => {
    expect(classifyVoiceControlAndWake('今天晚上去打雀魂吗', CONVO_CFG)).toEqual({
      kind: 'none',
      text: '今天晚上去打雀魂吗',
    });
  });
});
