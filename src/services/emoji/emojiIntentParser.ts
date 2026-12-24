import { isValidEmojiName } from './emojiConvertService.js';

export interface ChatEmojiIntent {
  /** Explicitly requested name; null when absent or not allowed by Discord. */
  readonly name: string | null;
  /** True when a name was given but Discord would reject it (e.g. Chinese). */
  readonly invalidName: boolean;
}

const POLITE = '(?:请|麻烦|快|能不能|可以|能|帮我|给我|帮忙|帮|你|\\s)*';
const OBJECT =
  '(?:(?:把|将)?(?:我)?(?:上面|刚才|刚刚|刚发)?(?:的)?(?:这个|这张|这些|这段|这|那个|那张|那段|那)?(?:的)?(?:图片|照片|图|视频|动图|贴纸|gif)?)';
// "做/转/变" need 成/为, so generation requests such as "做个表情包" still reach the AI.
const VERB =
  '(?:(?:转换|转化|转|做|制作|变|弄|搞|改)(?:成|为|成为)(?:一?个)?|转(?:换)?(?:一?个|一?下)?|(?:添加|加|存|收录|收)(?:成|为|到|进|入)?)';
const TARGET = '(?:(?:服务器|本服|群)(?:里)?(?:的)?)?(?:动态|自定义)?(?:gif|动图|表情包|表情|emoji)(?:里面|里|中)?';
const TAIL = '(?:好不好|好吗|行不行|行吗|可以吗|谢谢|一下|[吧呀呢嘛吗啊哦~～！!。.?？\\s])*';
const NAME = '(?:[,，、\\s]*(?:名字|名称)?(?:就)?(?:叫做|叫|命名为|取名|名为)\\s*[:：]?\\s*([^\\s,，。!！?？]+?):?)?';

const INTENT_RE = new RegExp(
  `^${POLITE}${OBJECT}\\s*${POLITE}${VERB}\\s*${TARGET}${NAME}${TAIL}$`,
  'iu',
);

export function parseChatEmojiIntent(rawText: string): ChatEmojiIntent | null {
  const text = rawText.trim().replace(/^[,，:：\s]+/, '');
  if (!text || text.length > 100) return null;
  const match = INTENT_RE.exec(text);
  if (!match) return null;
  const requested = match[1];
  if (!requested) return { name: null, invalidName: false };
  return isValidEmojiName(requested)
    ? { name: requested, invalidName: false }
    : { name: null, invalidName: true };
}
