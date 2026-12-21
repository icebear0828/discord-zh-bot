import type {
  CharacterCardPack,
  PresetPack,
  PresetPromptBlock,
} from './packTypesAndBuiltins.js';
import {
  computeCardStats,
  computePackContentHash,
  computePresetStats,
} from './packTypesAndBuiltins.js';

export interface PresetBlockDiffItem {
  id: string;
  name: string;
  status: 'added' | 'removed' | 'modified';
  beforeChars: number;
  afterChars: number;
  charDelta: number;
  changes: string[];
}

export interface PresetDiffResult {
  kind: 'preset';
  baseId: string;
  baseVersion: string;
  baseHash: string;
  targetId: string;
  targetVersion: string;
  targetHash: string;
  identical: boolean;
  beforeTotalChars: number;
  afterTotalChars: number;
  totalCharDelta: number;
  charDeltaPercent: number | null;
  beforeBlockCount: number;
  afterBlockCount: number;
  beforeRegexCount: number;
  afterRegexCount: number;
  metaChanges: string[];
  samplingChanges: string[];
  gatewayPolicyChanges: string[];
  cotStripChanges: string[];
  prefillChanges: string[];
  blockDiffs: PresetBlockDiffItem[];
  regexChanges: string[];
}

export interface CardFieldDiffItem {
  field: string;
  label: string;
  beforeChars: number;
  afterChars: number;
  charDelta: number;
}

export interface CardLoreDiffItem {
  id: string;
  comment: string;
  status: 'added' | 'removed' | 'modified';
  beforeChars: number;
  afterChars: number;
  charDelta: number;
  changes: string[];
}

export interface CardDiffResult {
  kind: 'card';
  baseId: string;
  baseVersion: string;
  baseHash: string;
  targetId: string;
  targetVersion: string;
  targetHash: string;
  identical: boolean;
  beforeTotalChars: number;
  afterTotalChars: number;
  totalCharDelta: number;
  charDeltaPercent: number | null;
  beforeLoreCount: number;
  afterLoreCount: number;
  beforeRegexCount: number;
  afterRegexCount: number;
  metaChanges: string[];
  fieldChanges: CardFieldDiffItem[];
  loreDiffs: CardLoreDiffItem[];
  regexChanges: string[];
}

function formatSignedDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `${delta}`;
}

function computePercent(before: number, delta: number): number | null {
  if (before <= 0) return null;
  return Math.round((delta / before) * 1000) / 10;
}

function sameStringList(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function diffSharedMeta(
  base: PresetPack | CharacterCardPack,
  target: PresetPack | CharacterCardPack,
): string[] {
  const out: string[] = [];
  if (base.name !== target.name) out.push(`名称: "${base.name}" → "${target.name}"`);
  if (base.version !== target.version) out.push(`版本: v${base.version} → v${target.version}`);
  if ((base.author ?? '') !== (target.author ?? '')) {
    out.push(`作者: ${base.author ?? '(无)'} → ${target.author ?? '(无)'}`);
  }
  if ((base.description ?? '') !== (target.description ?? '')) {
    out.push('简介已变更');
  }
  if ((base.parentId ?? '') !== (target.parentId ?? '')) {
    out.push(`血缘 parentId: ${base.parentId ?? '(无)'} → ${target.parentId ?? '(无)'}`);
  }
  if (!sameStringList(base.targetModels, target.targetModels)) {
    out.push(
      `适配模型: [${(base.targetModels ?? []).join(', ') || '未指定'}] → [${(target.targetModels ?? []).join(', ') || '未指定'}]`,
    );
  }
  if (!sameStringList(base.tags, target.tags)) {
    out.push(
      `标签: [${(base.tags ?? []).join(', ') || '无'}] → [${(target.tags ?? []).join(', ') || '无'}]`,
    );
  }
  if ((base.changelog ?? '') !== (target.changelog ?? '')) {
    out.push(`变更说明: ${target.changelog ? `"${target.changelog}"` : '(已清空)'}`);
  }
  return out;
}

function diffRegexRules(
  baseRules: PresetPack['regexRules'],
  targetRules: PresetPack['regexRules'],
): string[] {
  const out: string[] = [];
  const baseById = new Map(baseRules.map((r) => [r.id, r]));
  const targetById = new Map(targetRules.map((r) => [r.id, r]));

  for (const r of targetRules) {
    const prev = baseById.get(r.id);
    if (!prev) {
      out.push(`+ 新增 \`${r.id}\` (${r.scope}) ${r.label}`);
      continue;
    }
    const changes: string[] = [];
    if (prev.enabled !== r.enabled) changes.push(r.enabled ? '启用' : '停用');
    if (prev.scope !== r.scope) changes.push(`scope ${prev.scope}→${r.scope}`);
    if (prev.pattern !== r.pattern || prev.flags !== r.flags) changes.push('正则变更');
    if (prev.replacement !== r.replacement) changes.push('替换文本变更');
    if (prev.label !== r.label) changes.push('名称变更');
    if (changes.length > 0) {
      out.push(`~ 修改 \`${r.id}\`: ${changes.join('、')}`);
    }
  }
  for (const prev of baseRules) {
    if (!targetById.has(prev.id)) {
      out.push(`- 移除 \`${prev.id}\` (${prev.scope}) ${prev.label}`);
    }
  }
  return out;
}

function blockPositionLabel(b: PresetPromptBlock): string {
  if (b.slot) return `slot:${b.slot}`;
  if (b.position === 'depth') return `@D${b.depth ?? 0}/${b.role ?? 'system'}`;
  return `top/${b.role ?? 'system'}`;
}

export function diffPresets(base: PresetPack, target: PresetPack): PresetDiffResult {
  const baseHash = computePackContentHash(base);
  const targetHash = computePackContentHash(target);
  const baseStats = computePresetStats(base);
  const targetStats = computePresetStats(target);
  const totalCharDelta = targetStats.totalChars - baseStats.totalChars;

  const metaChanges = diffSharedMeta(base, target);

  const samplingChanges: string[] = [];
  const samplingKeys: ReadonlyArray<keyof PresetPack['sampling']> = [
    'temperature',
    'maxTokens',
    'topP',
    'frequencyPenalty',
    'presencePenalty',
  ];
  for (const k of samplingKeys) {
    if (base.sampling[k] !== target.sampling[k]) {
      samplingChanges.push(`${k}: ${base.sampling[k] ?? '默认'} → ${target.sampling[k] ?? '默认'}`);
    }
  }

  const gatewayPolicyChanges: string[] = [];
  const baseMerge = base.gatewayPolicy?.mergeTopSystem ?? true;
  const targetMerge = target.gatewayPolicy?.mergeTopSystem ?? true;
  if (baseMerge !== targetMerge) {
    gatewayPolicyChanges.push(`mergeTopSystem: ${baseMerge} → ${targetMerge}`);
  }
  const baseDepthStrat = base.gatewayPolicy?.depthSystemStrategy ?? 'keep_system';
  const targetDepthStrat = target.gatewayPolicy?.depthSystemStrategy ?? 'keep_system';
  if (baseDepthStrat !== targetDepthStrat) {
    gatewayPolicyChanges.push(`depthSystemStrategy: ${baseDepthStrat} → ${targetDepthStrat}`);
  }

  const cotStripChanges: string[] = [];
  if (base.cotStrip.enabled !== target.cotStrip.enabled) {
    cotStripChanges.push(`enabled: ${base.cotStrip.enabled} → ${target.cotStrip.enabled}`);
  }
  if (!sameStringList(base.cotStrip.tags, target.cotStrip.tags)) {
    cotStripChanges.push(
      `tags: [${base.cotStrip.tags.join(', ')}] → [${target.cotStrip.tags.join(', ')}]`,
    );
  }

  const prefillChanges: string[] = [];
  if (base.assistantPrefill.enabled !== target.assistantPrefill.enabled) {
    prefillChanges.push(
      `enabled: ${base.assistantPrefill.enabled} → ${target.assistantPrefill.enabled}`,
    );
  }
  if (base.assistantPrefill.content !== target.assistantPrefill.content) {
    prefillChanges.push(
      `content: ${base.assistantPrefill.content.length}字 → ${target.assistantPrefill.content.length}字`,
    );
  }
  if (Boolean(base.assistantPrefill.keepInReply) !== Boolean(target.assistantPrefill.keepInReply)) {
    prefillChanges.push(
      `keepInReply: ${Boolean(base.assistantPrefill.keepInReply)} → ${Boolean(target.assistantPrefill.keepInReply)}`,
    );
  }

  const blockDiffs: PresetBlockDiffItem[] = [];
  const baseBlocks = new Map(base.prompts.map((b, idx) => [b.id, { block: b, idx }]));
  const targetBlocks = new Map(target.prompts.map((b, idx) => [b.id, { block: b, idx }]));

  for (let i = 0; i < target.prompts.length; i++) {
    const cur = target.prompts[i]!;
    const afterChars = cur.content?.length ?? 0;
    const prevWrap = baseBlocks.get(cur.id);
    if (!prevWrap) {
      blockDiffs.push({
        id: cur.id,
        name: cur.name,
        status: 'added',
        beforeChars: 0,
        afterChars,
        charDelta: afterChars,
        changes: [`新增 (${blockPositionLabel(cur)}, ${cur.enabled ? '启用' : '停用'})`],
      });
      continue;
    }
    const prev = prevWrap.block;
    const beforeChars = prev.content?.length ?? 0;
    const changes: string[] = [];
    if (prev.enabled !== cur.enabled) {
      changes.push(cur.enabled ? '启用' : '停用');
    }
    if (blockPositionLabel(prev) !== blockPositionLabel(cur)) {
      changes.push(`位置 ${blockPositionLabel(prev)}→${blockPositionLabel(cur)}`);
    }
    if ((prev.content ?? '') !== (cur.content ?? '')) {
      changes.push(`正文 ${beforeChars}→${afterChars}字 (${formatSignedDelta(afterChars - beforeChars)})`);
    }
    if (prev.name !== cur.name) {
      changes.push('标题变更');
    }
    if (prevWrap.idx !== i && changes.length === 0) {
      changes.push(`顺序 #${prevWrap.idx + 1}→#${i + 1}`);
    }
    if (changes.length > 0) {
      blockDiffs.push({
        id: cur.id,
        name: cur.name,
        status: 'modified',
        beforeChars,
        afterChars,
        charDelta: afterChars - beforeChars,
        changes,
      });
    }
  }

  for (const prev of base.prompts) {
    if (!targetBlocks.has(prev.id)) {
      const beforeChars = prev.content?.length ?? 0;
      blockDiffs.push({
        id: prev.id,
        name: prev.name,
        status: 'removed',
        beforeChars,
        afterChars: 0,
        charDelta: -beforeChars,
        changes: [`移除 (${blockPositionLabel(prev)})`],
      });
    }
  }

  const regexChanges = diffRegexRules(base.regexRules, target.regexRules);
  const identical =
    baseHash === targetHash &&
    metaChanges.length === 0 &&
    samplingChanges.length === 0 &&
    gatewayPolicyChanges.length === 0 &&
    cotStripChanges.length === 0 &&
    prefillChanges.length === 0 &&
    blockDiffs.length === 0 &&
    regexChanges.length === 0;

  return {
    kind: 'preset',
    baseId: base.id,
    baseVersion: base.version,
    baseHash,
    targetId: target.id,
    targetVersion: target.version,
    targetHash,
    identical,
    beforeTotalChars: baseStats.totalChars,
    afterTotalChars: targetStats.totalChars,
    totalCharDelta,
    charDeltaPercent: computePercent(baseStats.totalChars, totalCharDelta),
    beforeBlockCount: baseStats.blockCount,
    afterBlockCount: targetStats.blockCount,
    beforeRegexCount: baseStats.regexCount,
    afterRegexCount: targetStats.regexCount,
    metaChanges,
    samplingChanges,
    gatewayPolicyChanges,
    cotStripChanges,
    prefillChanges,
    blockDiffs,
    regexChanges,
  };
}

export function diffCards(base: CharacterCardPack, target: CharacterCardPack): CardDiffResult {
  const baseHash = computePackContentHash(base);
  const targetHash = computePackContentHash(target);
  const baseStats = computeCardStats(base);
  const targetStats = computeCardStats(target);
  const totalCharDelta = targetStats.totalChars - baseStats.totalChars;

  const metaChanges = diffSharedMeta(base, target);
  if (base.personaName !== target.personaName) {
    metaChanges.push(`角色名: "${base.personaName}" → "${target.personaName}"`);
  }

  const fieldDefs: ReadonlyArray<{
    field: 'identityPrompt' | 'soulPrompt' | 'exampleDialogue' | 'postHistoryInstructions' | 'worldbook';
    label: string;
  }> = [
    { field: 'identityPrompt', label: '身份设定 (identityPrompt)' },
    { field: 'soulPrompt', label: '说话风格 (soulPrompt)' },
    { field: 'exampleDialogue', label: '对话示例 (exampleDialogue)' },
    { field: 'postHistoryInstructions', label: '后置指令 (postHistoryInstructions)' },
    { field: 'worldbook', label: '基础世界书 (worldbook)' },
  ];

  const fieldChanges: CardFieldDiffItem[] = [];
  for (const def of fieldDefs) {
    const beforeVal = base[def.field] ?? '';
    const afterVal = target[def.field] ?? '';
    if (beforeVal !== afterVal) {
      fieldChanges.push({
        field: def.field,
        label: def.label,
        beforeChars: beforeVal.length,
        afterChars: afterVal.length,
        charDelta: afterVal.length - beforeVal.length,
      });
    }
  }

  const loreDiffs: CardLoreDiffItem[] = [];
  const baseLore = new Map(base.lorebookEntries.map((e) => [e.id, e]));
  const targetLore = new Map(target.lorebookEntries.map((e) => [e.id, e]));

  for (const cur of target.lorebookEntries) {
    const prev = baseLore.get(cur.id);
    if (!prev) {
      loreDiffs.push({
        id: cur.id,
        comment: cur.comment,
        status: 'added',
        beforeChars: 0,
        afterChars: cur.content.length,
        charDelta: cur.content.length,
        changes: [`新增 (${cur.constant ? '常驻蓝灯' : `关键词 ${cur.keys.length} 个`})`],
      });
      continue;
    }
    const changes: string[] = [];
    if (prev.enabled !== cur.enabled) changes.push(cur.enabled ? '启用' : '停用');
    if (prev.constant !== cur.constant) changes.push(cur.constant ? '改为常驻' : '改为关键词触发');
    if (!sameStringList(prev.keys, cur.keys)) changes.push('触发词变更');
    if (prev.position !== cur.position || prev.depth !== cur.depth) {
      changes.push(`位置 ${prev.position}→${cur.position}`);
    }
    if (prev.content !== cur.content) {
      changes.push(
        `正文 ${prev.content.length}→${cur.content.length}字 (${formatSignedDelta(cur.content.length - prev.content.length)})`,
      );
    }
    if (changes.length > 0) {
      loreDiffs.push({
        id: cur.id,
        comment: cur.comment,
        status: 'modified',
        beforeChars: prev.content.length,
        afterChars: cur.content.length,
        charDelta: cur.content.length - prev.content.length,
        changes,
      });
    }
  }
  for (const prev of base.lorebookEntries) {
    if (!targetLore.has(prev.id)) {
      loreDiffs.push({
        id: prev.id,
        comment: prev.comment,
        status: 'removed',
        beforeChars: prev.content.length,
        afterChars: 0,
        charDelta: -prev.content.length,
        changes: ['移除词条'],
      });
    }
  }

  const regexChanges = diffRegexRules(base.regexRules, target.regexRules);
  const identical =
    baseHash === targetHash &&
    metaChanges.length === 0 &&
    fieldChanges.length === 0 &&
    loreDiffs.length === 0 &&
    regexChanges.length === 0;

  return {
    kind: 'card',
    baseId: base.id,
    baseVersion: base.version,
    baseHash,
    targetId: target.id,
    targetVersion: target.version,
    targetHash,
    identical,
    beforeTotalChars: baseStats.totalChars,
    afterTotalChars: targetStats.totalChars,
    totalCharDelta,
    charDeltaPercent: computePercent(baseStats.totalChars, totalCharDelta),
    beforeLoreCount: baseStats.loreCount,
    afterLoreCount: targetStats.loreCount,
    beforeRegexCount: baseStats.regexCount,
    afterRegexCount: targetStats.regexCount,
    metaChanges,
    fieldChanges,
    loreDiffs,
    regexChanges,
  };
}

export function formatPresetDiffMarkdown(
  diff: PresetDiffResult,
  labels?: { baseLabel?: string; targetLabel?: string },
): string {
  const baseLabel = labels?.baseLabel ?? `${diff.baseId}@v${diff.baseVersion} (#${diff.baseHash})`;
  const targetLabel =
    labels?.targetLabel ?? `${diff.targetId}@v${diff.targetVersion} (#${diff.targetHash})`;

  const pct =
    diff.charDeltaPercent !== null
      ? `（${diff.charDeltaPercent >= 0 ? '+' : ''}${diff.charDeltaPercent}%）`
      : '';
  const lines: string[] = [
    `**基线**：\`${baseLabel}\` → **目标**：\`${targetLabel}\``,
    `**总正文体积**：${diff.beforeTotalChars} → ${diff.afterTotalChars} 字（**${formatSignedDelta(diff.totalCharDelta)}**${pct}） ｜ **Prompt 块**：${diff.beforeBlockCount} → ${diff.afterBlockCount} ｜ **正则**：${diff.beforeRegexCount} → ${diff.afterRegexCount}`,
  ];

  if (diff.identical) {
    lines.push('', '✅ 两个版本内容完全一致，无任何差异。');
    return lines.join('\n');
  }

  if (diff.metaChanges.length > 0) {
    lines.push('', '**🏷️ 元信息变更**', ...diff.metaChanges.map((c) => `• ${c}`));
  }
  const configLines = [
    ...diff.samplingChanges.map((c) => `采样 ${c}`),
    ...diff.gatewayPolicyChanges.map((c) => `网关 ${c}`),
    ...diff.cotStripChanges.map((c) => `CoT ${c}`),
    ...diff.prefillChanges.map((c) => `Prefill ${c}`),
  ];
  if (configLines.length > 0) {
    lines.push('', '**🎛️ 参数与策略变更**', ...configLines.map((c) => `• ${c}`));
  }
  if (diff.blockDiffs.length > 0) {
    lines.push('', `**🧱 Prompt 块差异（共 ${diff.blockDiffs.length} 项）**`);
    for (const b of diff.blockDiffs.slice(0, 15)) {
      const icon = b.status === 'added' ? '➕' : b.status === 'removed' ? '➖' : '✏️';
      lines.push(`• ${icon} \`${b.id}\`（${b.name}）：${b.changes.join('；')}`);
    }
    if (diff.blockDiffs.length > 15) {
      lines.push(`• *……其余 ${diff.blockDiffs.length - 15} 项见完整对比附件*`);
    }
  }
  if (diff.regexChanges.length > 0) {
    lines.push('', `**🔧 正则规则差异（共 ${diff.regexChanges.length} 项）**`);
    for (const r of diff.regexChanges.slice(0, 10)) {
      lines.push(`• ${r}`);
    }
    if (diff.regexChanges.length > 10) {
      lines.push(`• *……其余 ${diff.regexChanges.length - 10} 项见完整对比附件*`);
    }
  }

  return lines.join('\n');
}

export function formatCardDiffMarkdown(
  diff: CardDiffResult,
  labels?: { baseLabel?: string; targetLabel?: string },
): string {
  const baseLabel = labels?.baseLabel ?? `${diff.baseId}@v${diff.baseVersion} (#${diff.baseHash})`;
  const targetLabel =
    labels?.targetLabel ?? `${diff.targetId}@v${diff.targetVersion} (#${diff.targetHash})`;

  const pct =
    diff.charDeltaPercent !== null
      ? `（${diff.charDeltaPercent >= 0 ? '+' : ''}${diff.charDeltaPercent}%）`
      : '';
  const lines: string[] = [
    `**基线**：\`${baseLabel}\` → **目标**：\`${targetLabel}\``,
    `**总文本体积**：${diff.beforeTotalChars} → ${diff.afterTotalChars} 字（**${formatSignedDelta(diff.totalCharDelta)}**${pct}） ｜ **世界书词条**：${diff.beforeLoreCount} → ${diff.afterLoreCount} ｜ **正则**：${diff.beforeRegexCount} → ${diff.afterRegexCount}`,
  ];

  if (diff.identical) {
    lines.push('', '✅ 两个版本内容完全一致，无任何差异。');
    return lines.join('\n');
  }

  if (diff.metaChanges.length > 0) {
    lines.push('', '**🏷️ 元信息变更**', ...diff.metaChanges.map((c) => `• ${c}`));
  }
  if (diff.fieldChanges.length > 0) {
    lines.push(
      '',
      '**📝 设定字段变更**',
      ...diff.fieldChanges.map(
        (f) =>
          `• ✏️ ${f.label}：${f.beforeChars} → ${f.afterChars} 字（${formatSignedDelta(f.charDelta)}）`,
      ),
    );
  }
  if (diff.loreDiffs.length > 0) {
    lines.push('', `**📚 世界书词条差异（共 ${diff.loreDiffs.length} 项）**`);
    for (const l of diff.loreDiffs.slice(0, 12)) {
      const icon = l.status === 'added' ? '➕' : l.status === 'removed' ? '➖' : '✏️';
      lines.push(`• ${icon} \`${l.id}\`（${l.comment}）：${l.changes.join('；')}`);
    }
    if (diff.loreDiffs.length > 12) {
      lines.push(`• *……其余 ${diff.loreDiffs.length - 12} 项见完整对比附件*`);
    }
  }
  if (diff.regexChanges.length > 0) {
    lines.push('', `**🔧 局部正则差异（共 ${diff.regexChanges.length} 项）**`);
    for (const r of diff.regexChanges.slice(0, 10)) {
      lines.push(`• ${r}`);
    }
    if (diff.regexChanges.length > 10) {
      lines.push(`• *……其余 ${diff.regexChanges.length - 10} 项见完整对比附件*`);
    }
  }

  return lines.join('\n');
}

export function formatDiffReportJson(
  diff: PresetDiffResult | CardDiffResult,
  base: PresetPack | CharacterCardPack,
  target: PresetPack | CharacterCardPack,
): string {
  return `${JSON.stringify({ diff, base, target }, null, 2)}\n`;
}
