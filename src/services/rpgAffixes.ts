import {
  AFFIX_META,
  awakenLegacyItemAffixes,
  getAffixSlotCount,
  isAffixKind,
  isLegendaryEffect,
  LEGENDARY_EFFECT_META,
  parseAffixesJson,
  parseLegendaryEffect,
  rollLegendaryEffect,
  rollRandomAffixes,
  RPG_AFFIX_KINDS,
  RPG_LEGENDARY_EFFECTS,
  type AffixMeta,
  type LegendaryEffectMeta,
  type RpgAffix,
  type RpgAffixKind,
  type RpgLegendaryEffect,
} from '../config/rpgAffixCatalog.js';
import type { RpgClassKey, RpgItemRarity } from '../types/domainTypes.js';

export {
  AFFIX_META,
  awakenLegacyItemAffixes,
  getAffixSlotCount,
  LEGENDARY_EFFECT_META,
  parseAffixesJson,
  parseLegendaryEffect,
  rollLegendaryEffect,
  rollRandomAffixes,
  RPG_AFFIX_KINDS,
  RPG_LEGENDARY_EFFECTS,
  type AffixMeta,
  type LegendaryEffectMeta,
  type RpgAffix,
  type RpgAffixKind,
  type RpgLegendaryEffect,
};

export function formatBpPercent(valueBp: number): string {
  const pct = Math.max(0, valueBp) / 100;
  if (Number.isInteger(pct)) {
    return `${pct}%`;
  }
  return `${Number(pct.toFixed(1))}%`;
}

export function formatAffixTag(affix: RpgAffix): string {
  const meta = AFFIX_META[affix.kind];
  return `${meta.emoji}${meta.name}(${meta.shortLabel}+${formatBpPercent(affix.valueBp)})`;
}

export function formatAffixList(
  affixes: readonly RpgAffix[] | null | undefined,
  emptyLabel = '无',
): string {
  if (!affixes || affixes.length === 0) {
    return emptyLabel;
  }
  return affixes.map((affix) => formatAffixTag(affix)).join(' · ');
}

export function formatLegendaryEffect(
  effect: RpgLegendaryEffect | null | undefined,
  includeDescription = true,
): string {
  if (!effect || !isLegendaryEffect(effect)) {
    return '';
  }
  const meta = LEGENDARY_EFFECT_META[effect];
  if (!includeDescription) {
    return `${meta.emoji}【神铸·${meta.name}】`;
  }
  return `${meta.emoji}【神铸·${meta.name}】${meta.description}`;
}

const SALVAGE_DUST_BASE: Record<RpgItemRarity, number> = {
  common: 2,
  uncommon: 5,
  rare: 12,
  epic: 30,
  legendary: 75,
};

export function getSalvageArcaneDust(item: {
  rarity: RpgItemRarity;
  enhanceLevel: number;
}): number {
  const base = SALVAGE_DUST_BASE[item.rarity] ?? 2;
  const lvl = Math.max(0, Math.floor(item.enhanceLevel));
  return Math.round(base * (1 + lvl * 0.25));
}

const REFORGE_BASE_COST: Record<
  Exclude<RpgItemRarity, 'common'>,
  { coins: number; dust: number }
> = {
  uncommon: { coins: 2000, dust: 8 },
  rare: { coins: 5000, dust: 18 },
  epic: { coins: 12000, dust: 40 },
  legendary: { coins: 28000, dust: 90 },
};

export function getReforgeCost(
  item: { rarity: RpgItemRarity; enhanceLevel?: number },
  lockAffix = false,
): { coins: number; dust: number } | null {
  if (item.rarity === 'common') {
    return null;
  }
  const base = REFORGE_BASE_COST[item.rarity];
  if (!lockAffix) {
    return { coins: base.coins, dust: base.dust };
  }
  return {
    coins: Math.round(base.coins * 2.5),
    dust: Math.round(base.dust * 2.5),
  };
}

export interface AffixBearingItem {
  affixes?: readonly RpgAffix[] | null;
  affixesJson?: string | null;
  legendaryEffect?: RpgLegendaryEffect | string | null;
}

export interface AggregatedAffixBonuses {
  lifestealBp: number;
  comboBp: number;
  thornsBp: number;
  critDmgBp: number;
  armorPenBp: number;
  dodgeBp: number;
  dmgReduceBp: number;
  greedBp: number;
  legendaryEffects: RpgLegendaryEffect[];
}

export function createEmptyAffixBonuses(): AggregatedAffixBonuses {
  return {
    lifestealBp: 0,
    comboBp: 0,
    thornsBp: 0,
    critDmgBp: 0,
    armorPenBp: 0,
    dodgeBp: 0,
    dmgReduceBp: 0,
    greedBp: 0,
    legendaryEffects: [],
  };
}

export const EMPTY_AFFIX_BONUSES: Readonly<AggregatedAffixBonuses> = Object.freeze({
  lifestealBp: 0,
  comboBp: 0,
  thornsBp: 0,
  critDmgBp: 0,
  armorPenBp: 0,
  dodgeBp: 0,
  dmgReduceBp: 0,
  greedBp: 0,
  legendaryEffects: [],
});

function resolveItemAffixes(item: AffixBearingItem): readonly RpgAffix[] {
  if (item.affixes && Array.isArray(item.affixes)) {
    return item.affixes;
  }
  if (item.affixesJson) {
    return parseAffixesJson(item.affixesJson);
  }
  return [];
}

export function aggregateEquippedAffixes(
  items: readonly AffixBearingItem[],
): AggregatedAffixBonuses {
  const totals = createEmptyAffixBonuses();
  const seenLegendary = new Set<RpgLegendaryEffect>();

  for (const item of items) {
    const affixes = resolveItemAffixes(item);
    for (const affix of affixes) {
      if (!isAffixKind(affix.kind) || !Number.isFinite(affix.valueBp) || affix.valueBp <= 0) {
        continue;
      }
      const val = Math.round(affix.valueBp);
      switch (affix.kind) {
        case 'lifesteal':
          totals.lifestealBp += val;
          break;
        case 'combo':
          totals.comboBp += val;
          break;
        case 'thorns':
          totals.thornsBp += val;
          break;
        case 'crit_dmg':
          totals.critDmgBp += val;
          break;
        case 'armor_pen':
          totals.armorPenBp += val;
          break;
        case 'dodge':
          totals.dodgeBp += val;
          break;
        case 'dmg_reduce':
          totals.dmgReduceBp += val;
          break;
        case 'greed':
          totals.greedBp += val;
          break;
      }
    }

    const leg = parseLegendaryEffect(item.legendaryEffect ?? null);
    if (leg && !seenLegendary.has(leg)) {
      seenLegendary.add(leg);
      totals.legendaryEffects.push(leg);
    }
  }

  totals.lifestealBp = Math.min(AFFIX_META.lifesteal.capBp, totals.lifestealBp);
  totals.comboBp = Math.min(AFFIX_META.combo.capBp, totals.comboBp);
  totals.thornsBp = Math.min(AFFIX_META.thorns.capBp, totals.thornsBp);
  totals.critDmgBp = Math.min(AFFIX_META.crit_dmg.capBp, totals.critDmgBp);
  totals.armorPenBp = Math.min(AFFIX_META.armor_pen.capBp, totals.armorPenBp);
  totals.dodgeBp = Math.min(AFFIX_META.dodge.capBp, totals.dodgeBp);
  totals.dmgReduceBp = Math.min(AFFIX_META.dmg_reduce.capBp, totals.dmgReduceBp);
  totals.greedBp = Math.min(AFFIX_META.greed.capBp, totals.greedBp);

  return totals;
}

export interface ScorableRpgItem extends AffixBearingItem {
  rarity: RpgItemRarity;
  baseHp: number;
  baseAtk: number;
  baseDef: number;
  baseCritBp: number;
  enhanceLevel: number;
}

interface ClassScoringProfile {
  hpWeight: number;
  atkWeight: number;
  defWeight: number;
  critPctWeight: number;
  affixPctWeights: Record<RpgAffixKind, number>;
  favoredLegendaries: readonly RpgLegendaryEffect[];
}

const CLASS_SCORING_PROFILES: Record<RpgClassKey, ClassScoringProfile> = {
  warrior: {
    hpWeight: 0.72,
    atkWeight: 4.2,
    defWeight: 3.6,
    critPctWeight: 4.5,
    affixPctWeights: {
      lifesteal: 7.5,
      combo: 5.8,
      thorns: 5.5,
      crit_dmg: 4.6,
      armor_pen: 6.8,
      dodge: 4.0,
      dmg_reduce: 7.2,
      greed: 3.2,
    },
    favoredLegendaries: ['ancestral_war_cry', 'godslayer_execute', 'phoenix_rebirth'],
  },
  mage: {
    hpWeight: 0.46,
    atkWeight: 4.9,
    defWeight: 2.2,
    critPctWeight: 6.4,
    affixPctWeights: {
      lifesteal: 6.0,
      combo: 5.0,
      thorns: 3.2,
      crit_dmg: 5.8,
      armor_pen: 6.8,
      dodge: 5.0,
      dmg_reduce: 4.8,
      greed: 3.2,
    },
    favoredLegendaries: ['twin_meteor', 'ancestral_war_cry', 'abyss_soul_drain'],
  },
  ranger: {
    hpWeight: 0.5,
    atkWeight: 4.5,
    defWeight: 2.4,
    critPctWeight: 6.2,
    affixPctWeights: {
      lifesteal: 6.8,
      combo: 8.2,
      thorns: 3.2,
      crit_dmg: 5.4,
      armor_pen: 5.8,
      dodge: 9.0,
      dmg_reduce: 4.4,
      greed: 3.2,
    },
    favoredLegendaries: ['godslayer_execute', 'abyss_soul_drain', 'twin_meteor'],
  },
  paladin: {
    hpWeight: 0.78,
    atkWeight: 3.7,
    defWeight: 4.0,
    critPctWeight: 4.4,
    affixPctWeights: {
      lifesteal: 6.5,
      combo: 4.6,
      thorns: 8.2,
      crit_dmg: 4.0,
      armor_pen: 5.0,
      dodge: 4.2,
      dmg_reduce: 8.0,
      greed: 3.2,
    },
    favoredLegendaries: ['titan_aegis', 'phoenix_rebirth', 'ancestral_war_cry'],
  },
};

const RARITY_SCORE_BONUS: Record<RpgItemRarity, number> = {
  common: 0,
  uncommon: 8,
  rare: 18,
  epic: 32,
  legendary: 55,
};

export function computeClassAwareItemScore(item: ScorableRpgItem, classKey: RpgClassKey): number {
  const profile = CLASS_SCORING_PROFILES[classKey];
  const mult = 1 + Math.max(0, item.enhanceLevel) * 0.15;
  const effHp = Math.round(item.baseHp * mult);
  const effAtk = Math.round(item.baseAtk * mult);
  const effDef = Math.round(item.baseDef * mult);
  const effCritBp = Math.round(item.baseCritBp * mult);

  let score =
    effHp * profile.hpWeight +
    effAtk * profile.atkWeight +
    effDef * profile.defWeight +
    (effCritBp / 100) * profile.critPctWeight +
    RARITY_SCORE_BONUS[item.rarity];

  const affixes = resolveItemAffixes(item);
  for (const affix of affixes) {
    if (!isAffixKind(affix.kind) || !Number.isFinite(affix.valueBp) || affix.valueBp <= 0) {
      continue;
    }
    const pct = affix.valueBp / 100;
    score += pct * profile.affixPctWeights[affix.kind];
  }

  const leg = parseLegendaryEffect(item.legendaryEffect ?? null);
  if (leg) {
    score += 95;
    if (profile.favoredLegendaries.includes(leg)) {
      score += 25;
    }
  }

  return Math.round(score * 100) / 100;
}
