import { describe, expect, it } from 'vitest';
import { FIXED_NOW } from '../testing.js';
import { createEmptyProject } from './factory.js';
import { migrateProjectData } from './migrate.js';

describe('floor names in words (30 Nov 2026)', () => {
  it('renames the old default "Floor 21" and keeps typed names', () => {
    const p = createEmptyProject({ id: 'p1', userId: 'u', now: FIXED_NOW }) as unknown as {
      building: { floors: { code: string; name: string }[] };
    };
    p.building.floors = [
      { ...(p.building.floors[0] ?? {}), code: '21', name: 'Floor 21' },
      { ...(p.building.floors[0] ?? {}), code: '22', name: 'Roof plant' },
    ];
    const out = migrateProjectData(p) as typeof p;
    expect(out.building.floors.map((f) => f.name)).toEqual(['Twenty-First Floor', 'Roof plant']);
  });
});
