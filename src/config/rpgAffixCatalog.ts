import {
  RPG_AFFIX_KINDS,
  RPG_LEGENDARY_EFFECTS,
  type RpgAffix,
  type RpgAffixKind,
  type RpgItemRarity,
  type RpgLegendaryEffect,
} from '../types/domainTypes.js';

export {
  RPG_AFFIX_KINDS,
  RPG_LEGENDARY_EFFECTS,
  type RpgAffix,
  type RpgAffixKind,
  type RpgLegendaryEffect,
};

const AFFIX_KIND_SET: ReadonlySet<string> = new Set<string>(RPG_AFFIX_KINDS);
const LEGENDARY_EFFECT_SET: ReadonlySet<string> = new Set<string>(RPG_LEGENDARY_EFFECTS);

export interface AffixMeta {
  kind: RpgAffixKind;
  name: string;
  shortLabel: string;
  emoji: string;
  description: string;
  normalRangeBp: readonly [number, number];
  legendaryRangeBp: readonly [number, number];
  capBp: number;
}

export const AFFIX_META: Record<RpgAffixKind, AffixMeta> = {
  lifesteal: {
    kind: 'lifesteal',
    name: '嗜血',
    shortLabel: '吸血',
    emoji: '🩸',
    description: '攻击造成伤害时按比例回复自身生命',
    normalRangeBp: [300, 800],
    legendaryRangeBp: [900, 1400],
    capBp: 3500,
  },
  combo: {
    kind: 'combo',
    name: '疾风',
    shortLabel: '连击',
    emoji: '🌪️',
    description: '普攻概率追加一记65%威力的疾风连击',
    normalRangeBp: [500, 1200],
    legendaryRangeBp: [1300, 2000],
    capBp: 5000,
  },
  thorns: {
    kind: 'thorns',
    name: '荆棘',
    shortLabel: '反伤',
    emoji: '🌵',
    description: '受击时向攻击者反弹税前伤害比例',
    normalRangeBp: [500, 1300],
    legendaryRangeBp: [1400, 2200],
    capBp: 5500,
  },
  crit_dmg: {
    kind: 'crit_dmg',
    name: '狂暴',
    shortLabel: '暴伤',
    emoji: '💥',
    description: '暴击时额外提升暴击伤害倍率',
    normalRangeBp: [1000, 2500],
    legendaryRangeBp: [2800, 4500],
    capBp: 12000,
  },
  armor_pen: {
    kind: 'armor_pen',
    name: '破甲',
    shortLabel: '穿甲',
    emoji: '🗡️',
    description: '攻击时无视目标对应比例的防御力',
    normalRangeBp: [600, 1500],
    legendaryRangeBp: [1600, 2600],
    capBp: 6500,
  },
  dodge: {
    kind: 'dodge',
    name: '幻影',
    shortLabel: '闪避',
    emoji: '💨',
    description: '额外提高闪避敌方攻击的概率',
    normalRangeBp: [300, 800],
    legendaryRangeBp: [900, 1400],
    capBp: 3500,
  },
  dmg_reduce: {
    kind: 'dmg_reduce',
    name: '坚韧',
    shortLabel: '减伤',
    emoji: '🛡️',
    description: '按比例减免受到的最终伤害',
    normalRangeBp: [300, 850],
    legendaryRangeBp: [950, 1500],
    capBp: 4000,
  },
  greed: {
    kind: 'greed',
    name: '贪婪',
    shortLabel: '贪婪',
    emoji: '🪙',
    description: '提升挂机与秘境讨伐的货币及奥术魔尘收益',
    normalRangeBp: [500, 1400],
    legendaryRangeBp: [1500, 2500],
    capBp: 6000,
  },
};

export interface LegendaryEffectMeta {
  key: RpgLegendaryEffect;
  name: string;
  emoji: string;
  description: string;
}

export const LEGENDARY_EFFECT_META: Record<RpgLegendaryEffect, LegendaryEffectMeta> = {
  phoenix_rebirth: {
    key: 'phoenix_rebirth',
    name: '不灭凤羽',
    emoji: '🔥',
    description: '受到致命伤害时锁1点血免死并立刻回复25%生命（每场限1次）',
  },
  twin_meteor: {
    key: 'twin_meteor',
    name: '双生星陨',
    emoji: '☄️',
    description: '释放怒气大招时，35%概率无消耗追加一次55%威力的余波',
  },
  ancestral_war_cry: {
    key: 'ancestral_war_cry',
    name: '先祖战吼',
    emoji: '📯',
    description: '开场直接获得100满怒气，首回合起手释放招牌大招',
  },
  godslayer_execute: {
    key: 'godslayer_execute',
    name: '弑神处决',
    emoji: '⚔️',
    description: '对生命低于35%的敌人或首领造成的最终伤害+30%',
  },
  titan_aegis: {
    key: 'titan_aegis',
    name: '泰坦圣壁',
    emoji: '🛡️',
    description: '入场即获得28%最大生命护盾，且每3回合刷新一层轻型护盾',
  },
  abyss_soul_drain: {
    key: 'abyss_soul_drain',
    name: '深渊噬魂',
    emoji: '👁️',
    description: '每次暴击永久汲取目标4%攻击力（最多叠5层）',
  },
};

function clampAffixUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(0.999999, Math.max(0, value));
}

export function isAffixKind(value: unknown): value is RpgAffixKind {
  return typeof value === 'string' && AFFIX_KIND_SET.has(value);
}

export function isLegendaryEffect(value: unknown): value is RpgLegendaryEffect {
  return typeof value === 'string' && LEGENDARY_EFFECT_SET.has(value);
}

function createDeterministicRng(seed: number): () => number {
  let state = (Math.trunc(seed) + 0x9e3779b9) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

const AFFIX_SLOT_COUNTS: Record<RpgItemRarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 3,
};

export function getAffixSlotCount(rarity: RpgItemRarity): number {
  return AFFIX_SLOT_COUNTS[rarity] ?? 0;
}

function rollAffixValueBp(kind: RpgAffixKind, rarity: RpgItemRarity, rng: () => number): number {
  const meta = AFFIX_META[kind];
  const [minBp, maxBp] = rarity === 'legendary' ? meta.legendaryRangeBp : meta.normalRangeBp;
  const step = 25;
  const totalSteps = Math.max(0, Math.floor((maxBp - minBp) / step));
  const pickedStep = Math.floor(clampAffixUnit(rng()) * (totalSteps + 1));
  return Math.min(maxBp, minBp + pickedStep * step);
}

export function rollRandomAffixes(
  rarity: RpgItemRarity,
  rng: () => number = Math.random,
  lockedAffix?: RpgAffix | null,
): RpgAffix[] {
  const slotCount = getAffixSlotCount(rarity);
  if (slotCount <= 0) {
    return [];
  }

  const result: RpgAffix[] = [];
  const pool: RpgAffixKind[] = [...RPG_AFFIX_KINDS];

  if (lockedAffix && isAffixKind(lockedAffix.kind) && Number.isFinite(lockedAffix.valueBp)) {
    const safeBp = Math.max(1, Math.round(lockedAffix.valueBp));
    result.push({ kind: lockedAffix.kind, valueBp: safeBp });
    const idx = pool.indexOf(lockedAffix.kind);
    if (idx >= 0) {
      pool.splice(idx, 1);
    }
  }

  while (result.length < slotCount && pool.length > 0) {
    const pickIdx = Math.min(pool.length - 1, Math.floor(clampAffixUnit(rng()) * pool.length));
    const kind = pool.splice(pickIdx, 1)[0]!;
    const valueBp = rollAffixValueBp(kind, rarity, rng);
    result.push({ kind, valueBp });
  }

  return result;
}

export function rollLegendaryEffect(rng: () => number = Math.random): RpgLegendaryEffect {
  const idx = Math.min(
    RPG_LEGENDARY_EFFECTS.length - 1,
    Math.floor(clampAffixUnit(rng()) * RPG_LEGENDARY_EFFECTS.length),
  );
  return RPG_LEGENDARY_EFFECTS[idx]!;
}

export function awakenLegacyItemAffixes(item: { id: number; rarity: RpgItemRarity }): {
  affixes: RpgAffix[];
  legendaryEffect: RpgLegendaryEffect | null;
} {
  const rng = createDeterministicRng(item.id);
  const affixes = rollRandomAffixes(item.rarity, rng);
  const legendaryEffect = item.rarity === 'legendary' ? rollLegendaryEffect(rng) : null;
  return { affixes, legendaryEffect };
}

export function parseAffixesJson(raw: string | null | undefined): RpgAffix[] {
  if (!raw || typeof raw !== 'string') {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }

  const seen = new Set<RpgAffixKind>();
  const valid: RpgAffix[] = [];

  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const candidate = entry as Record<string, unknown>;
    const kind = candidate.kind;
    const valueBp = candidate.valueBp;
    if (!isAffixKind(kind) || seen.has(kind)) {
      continue;
    }
    if (typeof valueBp !== 'number' || !Number.isFinite(valueBp) || valueBp <= 0) {
      continue;
    }
    seen.add(kind);
    valid.push({
      kind,
      valueBp: Math.min(AFFIX_META[kind].capBp, Math.max(1, Math.round(valueBp))),
    });
  }

  return valid;
}

export function parseLegendaryEffect(raw: string | null | undefined): RpgLegendaryEffect | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return isLegendaryEffect(trimmed) ? trimmed : null;
}
