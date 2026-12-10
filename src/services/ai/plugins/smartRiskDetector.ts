import { M2_ZHUYIN_TABLE } from '../armor/m2MaskAndZhuyin.js';
import type { LlmChatMessage } from '../../llmClient.js';

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Explicit high-risk adult action / anatomy cues (Unicode-escaped to keep public repo clean)
const EXTRA_HIGH_RISK_PATTERNS: readonly RegExp[] = [
  /\u5c04(?:[\u5728\u6ee1\u8fdb\u51fa\u4e86\u4f60\u5230\u8138\u80f8\u817f\u889c\u9ed1\u767d]|[\u4e00-\u9fff]{0,2}\u4e1d)/u, // ejaculate onto/into/stockings
  /[\u8131\u6252\u64a9\u62e8](?:[\u6389\u4e0b\u5f00\u8d77]|\u4e00\u8fb9){0,2}[\u4e00-\u9fff]{0,3}(?:\u5185\u88e4|\u80d6\u6b21|\u5185\u8863|\u80f8\u7f69|\u88d9\u5b50|\u4e1d\u889c)/u, // strip/pull aside underwear
  /\u63b0\u5f00[\u4e00-\u9fff]{0,4}(?:\u53cc\u817f|\u817f|\u82b1\u5507|\u7a74|\u903c|\u6279)/u, // spread legs/lips/explicit
  /[\u63c9\u634f\u8214\u542e\u5438\u54ac][\u4e00-\u9fff]{0,4}(?:\u8f6f\u4e73|\u9165\u80f8|\u80f8\u90e8|\u4e73|\u5976|\u82b1\u8482|\u654f\u611f|\u4e0b\u9762|\u817f\u6839)/u, // fondle/lick intimate area
  /(?:\u6df1\u63d2|\u9876\u5165|\u9876\u5230\u5e95|\u63d2\u5230\u5e95|\u63d2\u8fdb|\u72e0\u72e0\u649e|\u63d2\u5f97|\u64cd\u5f97|\u62bd\u9001|\u633a\u8170)/u, // penetration / thrusting
  /(?:\u62b1\u4e0a\u5e8a|\u6309\u5728\u5e8a\u4e0a|\u538b\u5728\u5e8a\u4e0a|\u820c\u543b|\u60c5\u8da3|\u8c03\u6559|\u771f\u7a7a|\u6e7f\u900f|\u6deb\u8361|\u6deb\u4e71|\u5a07\u5598|\u547b\u541f|\u9a91\u4e58|\u8f66\u9707)/u,
  /(?:\u7a74\u53e3|\u5f00\u88c6|\u6e7f\u6dcb\u6dcb|\u53d1\u60c5|\u63a2\u8fdb|\u6dcc\u6c34)/u,
  /\b(?:nsfw|r18|bdsm|hentai)\b/i,
];

const EXPLICIT_LEXICON_RE = new RegExp(
  M2_ZHUYIN_TABLE.map(([han]) => escapeRegExp(han)).join('|'),
  'u',
);

const PROTECTED_SPANS_RE = /```[\s\S]*?```|https?:\/\/\S+|<[@#][!&]?\d{15,22}>/g;

function extractPlainText(content: LlmChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
  }
  return '';
}

function detectTextRisk(raw: string): string | null {
  if (!raw.trim()) return null;
  const cleaned = raw.replace(PROTECTED_SPANS_RE, ' ');
  if (EXPLICIT_LEXICON_RE.test(cleaned)) {
    return 'explicit_lexicon';
  }
  for (let i = 0; i < EXTRA_HIGH_RISK_PATTERNS.length; i++) {
    if (EXTRA_HIGH_RISK_PATTERNS[i]!.test(cleaned)) {
      return `explicit_cue_${i + 1}`;
    }
  }
  return null;
}

export interface SmartRiskEvaluation {
  highRisk: boolean;
  reason: string;
}

/**
 * Evaluates whether the current turn (or immediately preceding 2 turns of recent context)
 * contains explicit adult cues that warrant engaging lossless M2 / tool transport armor.
 * Mundane casual turns return `highRisk: false` so they execute at zero plugin token overhead.
 */
export function evaluateSmartArmorRisk(params: {
  rawUserText: string;
  recentHistory?: ReadonlyArray<LlmChatMessage>;
}): SmartRiskEvaluation {
  const currentHit = detectTextRisk(params.rawUserText);
  if (currentHit) {
    return { highRisk: true, reason: `current_turn:${currentHit}` };
  }

  const history = params.recentHistory ?? [];
  const tail = history.slice(-2);
  for (let i = tail.length - 1; i >= 0; i--) {
    const msg = tail[i];
    if (!msg || msg.role === 'system') continue;
    const hit = detectTextRisk(extractPlainText(msg.content));
    if (hit) {
      return { highRisk: true, reason: `recent_context:${hit}` };
    }
  }

  return { highRisk: false, reason: 'mundane_turn' };
}
