import { describe, expect, it } from 'vitest';
import {
  IncrementalDialogueExtractor,
  extractGalgameSpokenSentences,
} from '../../src/services/voice/galgameDialogue.js';
import type { DialogueExtractorRuntimeConfig } from '../../src/services/voice/voiceConfigStore.js';

const DEFAULT_CFG: DialogueExtractorRuntimeConfig = {
  quotePairs: [
    ['「', '」'],
    ['『', '』'],
    ['“', '”'],
    ['"', '"'],
  ],
  narrationPatterns: ['\\*[^*]+\\*', '（[^）]*）', '\\([^)]*\\)'],
  minSentenceChars: 6,
  firstChunkMaxChars: 36,
};

describe('extractGalgameSpokenSentences', () => {
  it('extracts quoted dialogue across 「」/『』/“”/"" while stripping *...* and （...） narration', () => {
    const reply = [
      '*白虎姬微微偏过头，耳尖悄悄泛红。*',
      '「哼，你这家伙终于舍得进语音找我啦？」',
      '（心里其实有点开心）',
      '*她伸手戳了戳麦克风*『今天晚上想听什么歌呀？』',
      '“随便点一首都可以哦。”',
      '(轻声嘟囔) "不过太难听的我可不放！"',
    ].join('\n');

    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences).toEqual([
      '哼，你这家伙终于舍得进语音找我啦？',
      '今天晚上想听什么歌呀？',
      '随便点一首都可以哦。',
      '不过太难听的我可不放！',
    ]);
  });

  it('NEVER speaks quotes nested inside *...* or （...） inner monologue narration', () => {
    const reply =
      '*她心里暗骂一句「真是大笨蛋」，表面却装作毫不在意*（默默吐槽着“这家伙迟到了十分钟”）「好啦好啦，快点开始打雀魂吧！」';

    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences).toEqual(['好啦好啦，快点开始打雀魂吧！']);
    expect(sentences.join('')).not.toContain('真是大笨蛋');
    expect(sentences.join('')).not.toContain('迟到了十分钟');
  });

  it('strips nested stage directions inside quotes', () => {
    const reply = '「哼，*撇了撇嘴*，你这家伙（小声）真是拿你没办法呀！」';
    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences).toEqual(['哼，你这家伙真是拿你没办法呀！']);
  });

  it('falls back to stripped non-narration body text when reply contains zero quotes', () => {
    const reply = '*白虎姬伸了个懒腰*（打了个哈欠）今天天气真不错呀！晚上要不要一起打两把雀魂？';
    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences).toEqual(['今天天气真不错呀！', '晚上要不要一起打两把雀魂？']);
  });

  it('strips Discord tags (<@123>, <#456>, <@&789>, custom emoji), URLs, code blocks, [MEMORY:], [SELFIE:], and camera footnotes', () => {
    const reply = [
      '「喂 <@123> 快看 <#456> <@&789> <:smile:999888777666555444> 这个链接 https://example.com/test?a=1 真的超好玩！[MEMORY:用户喜欢火锅][SELFIE:portrait]」',
      '```ts\nconsole.log("do not speak");\n```',
      '*（📷 相机咔嚓拍下了一张自拍）*',
    ].join('\n');

    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences).toEqual(['喂 快看 这个链接 真的超好玩！']);
  });

  it('splits a long first sentence at a clause boundary within firstChunkMaxChars for low TTFB', () => {
    const reply =
      '「你这家伙怎么半夜三更才想起进语音频道找我聊天呀，害我一个人在这里等了这么久都不来！」';
    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 500);
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences[0]!.length).toBeLessThanOrEqual(DEFAULT_CFG.firstChunkMaxChars);
    expect(sentences[0]).toBe('你这家伙怎么半夜三更才想起进语音频道找我聊天呀，');
    expect(sentences[1]).toBe('害我一个人在这里等了这么久都不来！');
  });

  it('enforces maxCharsPerTurn hard cap cleanly', () => {
    const reply =
      '「第一句台词刚好十个字呢。第二句台词也刚好十个字。第三句台词同样也是十个字。」';
    const sentences = extractGalgameSpokenSentences(reply, DEFAULT_CFG, 24);
    const totalChars = sentences.reduce((sum, s) => sum + s.length, 0);
    expect(totalChars).toBeLessThanOrEqual(24);
    expect(sentences.length).toBeGreaterThan(0);
  });

  it('merges very short exclamations under minSentenceChars with the next sentence, but emits if standalone', () => {
    const combined = '*冷哼*「哼！」*抬头*「你终于肯来找我说话啦？」';
    expect(extractGalgameSpokenSentences(combined, DEFAULT_CFG, 500)).toEqual([
      '哼！你终于肯来找我说话啦？',
    ]);

    const standalone = '*冷哼*「哼！」';
    expect(extractGalgameSpokenSentences(standalone, DEFAULT_CFG, 500)).toEqual(['哼！']);
  });
});

describe('IncrementalDialogueExtractor', () => {
  it('never leaks unstarred narration before the first opening quote and matches full-text output', () => {
    const fullReply =
      '白虎姬偏过头轻哼一声，指尖轻敲着桌面：\n「你这家伙终于舍得进语音找我啦？今天想聊点什么呀？」';

    const emitted: string[] = [];
    const extractor = new IncrementalDialogueExtractor(DEFAULT_CFG, 500, (s) => emitted.push(s));

    // Stream character by character through the unstarred narration first
    const quoteIdx = fullReply.indexOf('「');
    for (let i = 1; i <= quoteIdx; i++) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    expect(emitted).toEqual([]);

    // Stream through first sentence terminator inside quote -> should flush immediately!
    const firstQIdx = fullReply.indexOf('？');
    for (let i = quoteIdx + 1; i <= firstQIdx + 1; i++) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    expect(emitted).toEqual(['你这家伙终于舍得进语音找我啦？']);

    // Stream rest and finish
    for (let i = firstQIdx + 2; i <= fullReply.length; i++) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    extractor.finish(fullReply);

    expect(emitted).toEqual(extractGalgameSpokenSentences(fullReply, DEFAULT_CFG, 500));
    expect(extractor.getEmittedCharCount()).toBe(emitted.join('').length);
  });

  it('never leaks quotes inside streaming *...* inner thoughts', () => {
    const fullReply =
      '*她心里暗骂一句「真是大笨蛋！」然后清了清嗓子*「欢迎回来呀，今天过得怎么样？」';
    const emitted: string[] = [];
    const extractor = new IncrementalDialogueExtractor(DEFAULT_CFG, 500, (s) => emitted.push(s));

    for (let i = 1; i <= fullReply.length; i += 2) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    extractor.finish(fullReply);

    expect(emitted).toEqual(['欢迎回来呀，今天过得怎么样？']);
  });

  it('holds fallback plain text until finish() for genuine zero-quote replies', () => {
    const fullReply = '*眨眨眼*今天晚上去吃火锅怎么样？我请客哦！';
    const emitted: string[] = [];
    const extractor = new IncrementalDialogueExtractor(DEFAULT_CFG, 500, (s) => emitted.push(s));

    for (let i = 1; i <= fullReply.length; i += 3) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    // Zero quotes seen -> nothing emitted before finish()
    expect(emitted).toEqual([]);

    extractor.finish(fullReply);
    expect(emitted).toEqual(extractGalgameSpokenSentences(fullReply, DEFAULT_CFG, 500));
    expect(emitted).toEqual(['今天晚上去吃火锅怎么样？', '我请客哦！']);
  });

  it('respects maxCharsPerTurn across incremental pushes and finish()', () => {
    const fullReply =
      '「第一句已经超过六个字啦。第二句也已经超过六个字啦。第三句不应该被完整念出来哦。」';
    const emitted: string[] = [];
    const extractor = new IncrementalDialogueExtractor(DEFAULT_CFG, 25, (s) => emitted.push(s));

    for (let i = 1; i <= fullReply.length; i += 4) {
      extractor.pushCleanedSoFar(fullReply.slice(0, i));
    }
    extractor.finish(fullReply);

    expect(extractor.getEmittedCharCount()).toBeLessThanOrEqual(25);
    expect(emitted.join('').length).toBe(extractor.getEmittedCharCount());
    expect(emitted).toEqual(extractGalgameSpokenSentences(fullReply, DEFAULT_CFG, 25));
  });
});
