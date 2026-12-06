import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.js';
import { ProfileRepo } from '../../src/db/repositories/profileRepo.js';
import { ShopRepo } from '../../src/db/repositories/shopRepo.js';
import {
  grantTitleRecord,
  hasOwnedTitle,
  normalizeTitleText,
  resolveInventoryTitleText,
  TitleService,
} from '../../src/services/titleService.js';

describe('TitleService (unified title management)', () => {
  it('validates length, grants idempotently, equips, lists, and clears titles', () => {
    const db = createDatabase(':memory:');
    const profileRepo = new ProfileRepo(db);
    const shopRepo = new ShopRepo(db);
    const svc = new TitleService(profileRepo, shopRepo);

    expect(normalizeTitleText('   ')).toBeNull();
    expect(normalizeTitleText('超长称号'.repeat(10))).toBeNull();
    expect(normalizeTitleText(' 内测元老 ')).toBe('内测元老');

    expect(svc.grantTitle('g1', 'u1', '   ')).toEqual({ ok: false, reason: 'invalid_title' });
    expect(svc.grantTitle('g1', 'u1', 'a'.repeat(21))).toEqual({
      ok: false,
      reason: 'invalid_title',
    });

    const first = svc.grantTitle('g1', 'u1', ' 内测元老 ');
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.created).toBe(true);
      expect(first.title).toBe('内测元老');
      expect(resolveInventoryTitleText(first.item)).toBe('内测元老');
    }

    // Duplicate grant is idempotent
    const second = svc.grantTitle('g1', 'u1', '内测元老', { autoEquip: true });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.created).toBe(false);
    }
    expect(svc.listTitles('g1', 'u1')).toEqual(['内测元老']);
    expect(svc.hasTitle('g1', 'u1', '内测元老')).toBe(true);
    expect(hasOwnedTitle(shopRepo, 'g1', 'u1', '内测元老')).toBe(true);
    expect(profileRepo.getOrCreate('g1', 'u1').equippedTitle).toBe('内测元老');

    // Equip unknown title fails
    expect(svc.equipTitle('g1', 'u1', '不存在的称号')).toEqual({ ok: false });

    // Low-level grantTitleRecord used by Shop/CP matches TitleService format
    const cpGranted = grantTitleRecord(shopRepo, 'g1', 'u1', '灵魂伴侣', 5000);
    expect(cpGranted.created).toBe(true);
    expect(svc.equipTitle('g1', 'u1', '灵魂伴侣')).toEqual({ ok: true, title: '灵魂伴侣' });
    expect(profileRepo.getOrCreate('g1', 'u1').equippedTitle).toBe('灵魂伴侣');

    svc.clearTitle('g1', 'u1');
    expect(profileRepo.getOrCreate('g1', 'u1').equippedTitle).toBeNull();

    db.close();
  });
});
