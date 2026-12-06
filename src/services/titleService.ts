import type { ProfileRepo } from '../db/repositories/profileRepo.js';
import type { InventoryItem, ShopRepo } from '../db/repositories/shopRepo.js';

export const MAX_TITLE_LENGTH = 20;

export function normalizeTitleText(raw: string): string | null {
  const clean = raw.trim();
  if (clean.length < 1 || clean.length > MAX_TITLE_LENGTH) {
    return null;
  }
  return clean;
}

export function resolveInventoryTitleText(inv: InventoryItem): string {
  try {
    const parsed = JSON.parse(inv.payloadJson) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).titleText === 'string'
    ) {
      const candidate = ((parsed as Record<string, unknown>).titleText as string).trim();
      if (candidate.length > 0) return candidate;
    }
  } catch {
    // Fallback to itemName
  }
  return inv.itemName;
}

export function hasOwnedTitle(
  shopRepo: ShopRepo,
  guildId: string,
  userId: string,
  titleText: string,
): boolean {
  const clean = titleText.trim();
  if (!clean) return false;
  return Boolean(shopRepo.findInventoryByTypeAndName(guildId, userId, 'title', clean));
}

export function grantTitleRecord(
  shopRepo: ShopRepo,
  guildId: string,
  userId: string,
  titleText: string,
  nowMs = Date.now(),
): { created: boolean; item: InventoryItem; title: string } {
  const clean = titleText.trim();
  const existing = shopRepo.findInventoryByTypeAndName(guildId, userId, 'title', clean);
  if (existing) {
    return { created: false, item: existing, title: resolveInventoryTitleText(existing) };
  }
  const item = shopRepo.addInventoryItem({
    guildId,
    userId,
    itemType: 'title',
    itemName: clean,
    payloadJson: JSON.stringify({ titleText: clean }),
    quantity: 1,
    acquiredAt: nowMs,
  });
  return { created: true, item, title: clean };
}

export type GrantTitleResult =
  | { ok: true; created: boolean; title: string; item: InventoryItem }
  | { ok: false; reason: 'invalid_title' };

export class TitleService {
  constructor(
    private readonly profileRepo: ProfileRepo,
    private readonly shopRepo: ShopRepo,
  ) {}

  listTitles(guildId: string, userId: string): string[] {
    return this.shopRepo
      .listInventory(guildId, userId)
      .filter((i) => i.itemType === 'title')
      .map((i) => resolveInventoryTitleText(i));
  }

  hasTitle(guildId: string, userId: string, titleText: string): boolean {
    return hasOwnedTitle(this.shopRepo, guildId, userId, titleText);
  }

  grantTitle(
    guildId: string,
    userId: string,
    rawTitle: string,
    options?: { autoEquip?: boolean; nowMs?: number },
  ): GrantTitleResult {
    const clean = normalizeTitleText(rawTitle);
    if (!clean) {
      return { ok: false, reason: 'invalid_title' };
    }
    const granted = grantTitleRecord(
      this.shopRepo,
      guildId,
      userId,
      clean,
      options?.nowMs ?? Date.now(),
    );
    if (options?.autoEquip) {
      const profile = this.profileRepo.getOrCreate(guildId, userId);
      this.profileRepo.save({ ...profile, equippedTitle: granted.title });
    }
    return { ok: true, created: granted.created, title: granted.title, item: granted.item };
  }

  equipTitle(
    guildId: string,
    userId: string,
    titleText: string,
  ): { ok: true; title: string } | { ok: false } {
    const clean = titleText.trim();
    if (!clean) return { ok: false };
    const owned = this.shopRepo.findInventoryByTypeAndName(guildId, userId, 'title', clean);
    if (!owned) {
      return { ok: false };
    }
    const resolved = resolveInventoryTitleText(owned);
    const profile = this.profileRepo.getOrCreate(guildId, userId);
    this.profileRepo.save({ ...profile, equippedTitle: resolved });
    return { ok: true, title: resolved };
  }

  clearTitle(guildId: string, userId: string): void {
    const profile = this.profileRepo.getOrCreate(guildId, userId);
    this.profileRepo.save({ ...profile, equippedTitle: null });
  }
}
