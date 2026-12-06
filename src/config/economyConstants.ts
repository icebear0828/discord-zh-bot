export const MAX_COIN_AMOUNT = 1_000_000_000;

// Pocket rob constants
export const ROB_TARGET_MIN_COINS = 100;
export const ROB_ATTACKER_MIN_ASSETS = 100;
export const ROB_STEAL_MIN_RATE = 0.01;
export const ROB_STEAL_MAX_RATE = 0.5;
export const ROB_FINE_RATE = 0.15;
export const ROB_TRAP_FINE_RATE = 0.3;
export const ROB_LOCKPICK_BONUS = 0.25;
export const ROB_LOCKPICK_CAP = 0.85;

// Hidden counter-fine for protected targets & slots VIP players (zero hardcoded Discord IDs)
export const ROB_EASTER_EGG_FINE_RATE = 0.1;
export const DEFAULT_SLOTS_VIP_KEYWORDS = [
  'icebear',
  '冰吊王',
  '冰冰冰',
  '草莓布丁酱',
  '黑屌王',
  '黑吊王',
] as const;
export const SLOTS_VIP_ICE_JACKPOT_CHANCE = 0.5;

// Bank vault rob constants
export const BANK_ROB_TARGET_MIN = 100;
export const BANK_ROB_ATTACKER_MIN_ASSETS = 100;
export const BANK_ROB_STEAL_MIN_RATE = 0.01;
export const BANK_ROB_STEAL_MAX_RATE = 0.5;
export const BANK_ROB_FINE_RATE = 0.3;
export const BANK_ROB_TRAP_FINE_RATE = 0.5;
export const BANK_ROB_LOCKPICK_BONUS = 0.1;
export const BANK_ROB_LOCKPICK_CAP = 0.5;

// Gambling & duels
export const MAX_SOLO_GAMBLE_BET = 1_000_000;
export const BLACKJACK_TTL_MS = 15 * 60_000;
export const DUEL_TTL_MS = 180_000;
export const DUEL_BOUNTY_MIN_BET_RATIO = 0.2;
export const DUEL_BOUNTY_MIN_BET = 100;

// Pets & Boss
export const PET_MAX_LEVEL = 50;
export const PET_WORK_COOLDOWN_MS = 2 * 3600_000;
export const PET_WORK_LEVEL_BONUS_CAP = 300;
export const PET_BOSS_BONUS_CAP = 80;
export const PET_PVP_DAILY_XP_CAP = 120;
export const PET_PVP_COOLDOWN_MS = 60_000;
export const BOSS_LIGHT_ATTACK_COOLDOWN_MS = 12_000;
export const BOSS_HEAVY_ATTACK_COOLDOWN_MS = 25_000;

// Shop, predictions & monitoring
export const SHOP_MYSTERY_BOX_MIN_PRICE = 100;
export const PREDICTION_MAX_BET = 1_000_000;
export const PREDICTION_LOCKED_EXPIRE_MS = 72 * 3600_000;
export const MONITOR_RETENTION_MS = 14 * 86_400_000;
