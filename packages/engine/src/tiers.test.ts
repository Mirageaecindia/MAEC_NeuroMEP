import { panelTiers } from '@neuromep/shared';
import { describe, expect, it } from 'vitest';
import { cableSize } from './cableSize.js';
import { checkNetwork } from './duty.js';
import { elementResults } from './results.js';
import { building } from './fixtures/network.js';

/** TX > LV > SMDB-A > SMDB-B > DB (all cables), LV > MCC by a busbar riser. */
function net() {
  const b = building();
  b.project.calculation.checks.shortCircuit = true;
  b.add('transformer', 'tx', { kva: 1000, ukPct: 5, urPct: 1.2 });
  b.add('lv-panel', 'lv');
  b.add('smdb', 'sa');
  b.add('smdb', 'sb', { incomerDevice: 'isolator' });
  b.db('db', [5, 5, 5]);
  b.feed('tx', 'lv', 10);
  b.feed('lv', 'sa', 20);
  b.feed('sa', 'sb', 20);
  b.feed('sb', 'db', 20);
  return b;
}
const at = (b: ReturnType<typeof net>, to: string) =>
  checkNetwork(b.project).find((f) => f.toId === to)!;

describe('A-38 fault duty by panel tier (30 Nov 2026)', () => {
  it('tiers come from the position after the source, not the panel type', () => {
    const t = panelTiers(net().project.model);
    expect(Object.fromEntries(t)).toEqual({ lv: 1, sa: 2, sb: 3, db: 3 });
  });

  it('UAE: tier 1 50 kA, tier 2 36 kA in and out, tier 3 25 kA', () => {
    const b = net();
    expect(at(b, 'lv').duty?.icuKa).toBe(50); // from the transformer: the LV incomer, tier 1
    expect(at(b, 'sa')).toMatchObject({ tier: 1, duty: { icuKa: 50 } });
    expect(at(b, 'sa').incomer).toMatchObject({ type: 'MCCB', faultRatingKa: 36, tier: 2 });
    expect(at(b, 'sb')).toMatchObject({ tier: 2, duty: { icuKa: 36 } });
    expect(at(b, 'db')).toMatchObject({ tier: 3, duty: { icuKa: 25 } });
  });

  it('Emaar: tier 2 incomer 36 kA, its outgoing ways 25 kA', () => {
    const b = net();
    b.project.calculation.demandMethod = 'dubai-emaar';
    expect(at(b, 'sa').incomer?.faultRatingKa).toBe(36);
    expect(at(b, 'sb').duty?.icuKa).toBe(25);
  });

  it('an isolator incomer gets the tier value as its 1 s withstand; rating = the feeding breaker', () => {
    const b = net();
    const f = at(b, 'sb');
    expect(f.incomer).toMatchObject({
      type: 'Isolator',
      withstand: true,
      faultRatingKa: 25,
      tier: 3,
      ratingA: f.device!.ratingA,
    });
  });

  it('a riser tap-off box takes the tier of the riser source panel; the board its own incomer', () => {
    const b = building();
    b.project.calculation.busbarMaker = 'gersan';
    b.add('transformer', 'tx', { kva: 1000, ukPct: 5, urPct: 1.2 });
    b.add('lv-panel', 'lv');
    b.add('smdb', 'sm');
    b.db('db', [10, 10, 10]);
    b.feed('tx', 'lv', 10);
    b.feed('sm', 'db', 20);
    b.project.model.risers = [
      { id: 'r1', fedFromId: 'lv', feeds: ['sm'], lengthM: 20, widthM: null } as never,
    ];
    const tapOff = elementResults(b.project, cableSize(b.project)).find(
      (x) => x.elementId === 'sm',
    )!;
    // The tap-off box sits on the riser of the LV panel (tier 1): 50 kA; the SMDB is tier 2.
    expect(tapOff.device).toMatchObject({ faultRatingKa: 50, tier: 1 });
    expect(tapOff.device?.incomer).toMatchObject({ faultRatingKa: 36, tier: 2 });
    expect(tapOff.checks.C3?.state).toBe('pass');
  });
});
