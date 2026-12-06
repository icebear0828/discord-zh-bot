export interface SillyTavernRegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: 0 | 1 | 2;
  minDepth: number | null;
  maxDepth: number | null;
}

// Standard SillyTavern CoT folding + inner-bracket HTML guard + history cleanup pipeline
export const STANDARD_ST_COT_REGEX_SCRIPTS: readonly SillyTavernRegexScript[] = [
  {
    id: 'b7c4e1a0-2d9f-4a11-8e02-1a2b3c4d5e02',
    scriptName: '✨ 反代裸露英文思考块识别收纳（先归入思考标签）',
    findRegex:
      '/^\\s*((?:(?:\\d+\\.\\s*)?\\*\\*\\[?[A-Za-z][^\\r\\n*]{1,90}\\]?\\*\\*|Thought(?=\\r?\\n)|(?:Thinking(?:\\s+Process)?|Thought(?:\\s+Process)?|Reasoning|Scene\\s+Breakdown|Analysis|Response\\s+Plan|Narrative\\s+Plan|Internal\\s+Monologue)\\s*:)[\\s\\S]*?)(?:\\r?\\n[ \\t]*\\r?\\n+(?:---+\\s*\\r?\\n+)?|\\r?\\n---+\\s*\\r?\\n+)(?=(?:\\*{1,2}(?=[\\u4e00-\\u9fff「“‘（《『])|[\\u4e00-\\u9fff「“‘（《『—…]))/',
    replaceString: '<thought>$1</thought>\n\n',
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  },
  {
    id: 'b7c4e1a0-2d9f-4a11-8e00-1a2b3c4d5e00',
    scriptName: '✨ 思考块内部尖括号转义防破框',
    findRegex:
      '/<(?!\\/?(?:think|thinking|thought)(?:\\s[^>]*)?>)([^<>]*)>(?=(?:(?!<(?:think|thinking|thought)(?:\\s[^>]*)?>)[\\s\\S])*?<\\/(?:think|thinking|thought)>)/gi',
    replaceString: '&lt;$1&gt;',
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  },
  {
    id: 'b7c4e1a0-2d9f-4a11-8e01-1a2b3c4d5e01',
    scriptName: '✨ 思维链折叠美化（兼容 <think> 标签）',
    findRegex:
      '/<(?:think|thinking|thought)(?:\\s[^>]*)?>\\s*([\\s\\S]*?)\\s*<\\/(?:think|thinking|thought)>/gi',
    replaceString:
      '<details style="background: rgba(125,138,175,0.08); border: 1px solid rgba(148,163,184,0.24); border-left: 2.5px solid rgba(139,156,245,0.68); border-radius: 10px; padding: 6px 12px; margin: 4px 0 10px; color: inherit;"><summary style="cursor:pointer; font-size:0.82em; opacity:0.82; user-select:none;">✦ 叙事推演 · 点击展开</summary><div style="font-size:0.85em; line-height:1.6; opacity:0.86; padding-top:6px; margin-top:6px; border-top:1px dashed rgba(148,163,184,0.2); white-space:pre-wrap; max-height:260px; overflow-y:auto;">$1</div></details>',
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  },
  {
    id: 'b7c4e1a0-2d9f-4a11-8e03-1a2b3c4d5e03',
    scriptName: '🧹 历史上下文剥离思维链与废楼（省Token防传染）',
    findRegex:
      '/<(?:think|thinking|thought)(?:\\s[^>]*)?>[\\s\\S]*?<\\/(?:think|thinking|thought)>\\s*|^[ \\t]*(?:(?:\\d+\\.\\s*)?\\*\\*\\[?[A-Za-z][^\\r\\n*]{1,90}\\]?\\*\\*|Thought(?=\\r?\\n)|(?:Thinking(?:\\s+Process)?|Thought(?:\\s+Process)?|Reasoning|Scene\\s+Breakdown|Analysis|Response\\s+Plan|Narrative\\s+Plan|Internal\\s+Monologue)\\s*:)[\\s\\S]*?(?:\\r?\\n[ \\t]*\\r?\\n+(?:---+\\s*\\r?\\n+)?|\\r?\\n---+\\s*\\r?\\n+)(?=(?:\\*{1,2}(?=[\\u4e00-\\u9fff「“‘（《『])|[\\u4e00-\\u9fff「“‘（《『—…]))|^[ \\t]*(?:(?:抱歉|很抱歉|非常抱歉|对不起)[，,、\\s]*(?:作为[^，,\\r\\n]{0,16}[，,、\\s]*)?我(?:暂时|目前|仍|仍然)?(?:无法|不能|不便)[^\\r\\n]*|(?:I(?:\'m|’m| am)?\\s+sorry|Sorry|Apologies)[,.\\s]+(?:but\\s+)?I\\s+(?:cannot|can\'t|can’t|am unable to)[^\\r\\n]*)(?:\\r?\\n)?/gim',
    replaceString: '',
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: false,
    promptOnly: true,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  },
];
