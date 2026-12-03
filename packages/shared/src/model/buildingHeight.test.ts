import { describe, expect, it } from 'vitest';
import { completeProject } from '../testing.js';
import { buildingHeight, floorHeightM, riserLengthM, withRiserLengths } from './buildingHeight.js';
import { inputsKey } from './sizing.js';

/** completeProject(): B1, GF, P1, 1, 2 (bottom to top). */
function setUp() {
  const p = completeProject();
  p.building.floors.forEach((f) => (f.heightM = null));
  p.building.floorHeights = { basement: 4, ground: 5, podium: 4.5, typical: 3.5, mechanical: 6 };
  return p;
}

describe('#TASK-18 A-40 floor heights, building height, riser length (3 Dec 2026)', () => {
  it('adds every floor at its type height; a mechanical floor takes its own', () => {
    const p = setUp();
    expect(buildingHeight(p.building).heightM).toBeCloseTo(4 + 5 + 4.5 + 3.5 + 3.5, 9);
    p.building.mechanicalFloorIds = [p.building.floors.at(-1)!.id];
    expect(floorHeightM(p.building, p.building.floors.at(-1)!)).toBe(6);
    expect(buildingHeight(p.building).heightM).toBeCloseTo(23, 9);
  });

  it('a height typed for one floor wins over its type', () => {
    const p = setUp();
    p.building.floors[0]!.heightM = 3;
    expect(buildingHeight(p.building).heightM).toBeCloseTo(19.5, 9);
  });

  it('no building height while a floor has none (never counted as 0)', () => {
    const p = setUp();
    p.building.floorHeights.typical = null;
    const h = buildingHeight(p.building);
    expect(h.heightM).toBeNull();
    expect(h.missing.map((f) => f.code)).toEqual(['1', '2']);
  });

  it('a riser is as long as the building unless a length is typed; results go out of date', () => {
    const p = setUp();
    p.model.risers = [
      { id: 'r1', lengthM: null, widthM: null, fedFromId: null, feeds: [] },
      { id: 'r2', lengthM: 12, widthM: null, fedFromId: null, feeds: [] },
    ];
    expect(riserLengthM(p.building, p.model.risers[0]!)).toBeCloseTo(20.5, 9);
    expect(riserLengthM(p.building, p.model.risers[1]!)).toBe(12);
    expect(withRiserLengths(p).model.risers.map((r) => r.lengthM)).toEqual([20.5, 12]);
    const before = inputsKey(p);
    p.building.floorHeights.typical = 4;
    expect(inputsKey(p)).not.toBe(before);
  });
});
