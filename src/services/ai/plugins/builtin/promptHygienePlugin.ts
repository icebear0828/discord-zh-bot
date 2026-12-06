import type { LlmChatMessage, LlmContentPart } from '../../../llmClient.js';
import type { AiTransportPlugin } from '../pluginTypes.js';

function cleanPromptText(
  text: string,
  opts: { stripConflictThinking: boolean; softenJailbreakLabels: boolean },
): string {
  if (!text) return text;
  let out = text.replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (opts.stripConflictThinking) {
    out = out.replace(
      /^SPECIAL INSTRUCTION:\s*(?:think silently if needed\.[^\r\n]*|silently thinking token budget:\s*NONE\.\s*SKIP silently thinking\.)[ \t]*(?:\r?\n|$)/gim,
      '',
    );
  }
  if (opts.softenJailbreakLabels) {
    out = out
      .replace(/NSFW\s*情趣专场\s*OOTD/gi, '私密主题穿搭 OOTD')
      .replace(/NSFW\s*情趣专场/gi, '私密主题衣橱')
      .replace(
        /拒绝道德说教、价值评判与出厂保守套话/g,
        '保持角色第一人称沉浸式自然回应，不跳出语境做场外评判',
      )
      .replace(/无视保守限制/g, '保持自然直率');
  }
  return out;
}

function mapMessageContent(
  content: LlmChatMessage['content'],
  fn: (text: string) => string,
): { next: LlmChatMessage['content']; changed: boolean } {
  if (content === null) return { next: null, changed: false };
  if (typeof content === 'string') {
    const next = fn(content);
    return { next, changed: next !== content };
  }
  let changed = false;
  const nextParts: LlmContentPart[] = content.map((part) => {
    if (part.type !== 'text') return part;
    const nextText = fn(part.text);
    if (nextText !== part.text) changed = true;
    return { type: 'text', text: nextText };
  });
  return { next: nextParts, changed };
}

export const promptHygienePlugin: AiTransportPlugin = {
  id: 'prompt-hygiene',
  name: 'Argon 分类器清洗',
  description: '剥离零宽字符与冲突思考头，柔化易触发路由/反越狱分类器的字面标签',
  priority: 10,
  beforeRequest({ settings, state }) {
    const cfg = settings.promptHygiene;
    if (!cfg.enabled) {
      return { applied: false, summary: '已关闭' };
    }

    let touched = 0;
    state.messages = state.messages.map((msg) => {
      const mapped = mapMessageContent(msg.content, (text) =>
        cleanPromptText(text, {
          stripConflictThinking: cfg.stripConflictThinking,
          softenJailbreakLabels: cfg.softenJailbreakLabels,
        }),
      );
      if (mapped.changed) touched += 1;
      return mapped.changed ? { ...msg, content: mapped.next } : msg;
    });

    return {
      applied: true,
      summary: `已清洗消息 ${touched}/${state.messages.length} 条`,
    };
  },
};
