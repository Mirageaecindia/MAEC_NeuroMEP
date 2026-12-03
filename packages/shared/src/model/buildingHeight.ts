import type { Floor, Project } from '../project/schema.js';
import type { Riser } from './riser.js';

/**
 * Floor heights and the building height (A-40, user request 3 Dec 2026). Import File gives a
 * floor-to-floor height per floor type (basement, ground, podium, typical, mechanical); the
 * Building tab may change any one floor. The building height - lowest basement to the top floor -
 * is the default length of every busbar riser; a length typed in Busbar Riser Design wins.
 */

export type FloorHeightType = 'basement' | 'ground' | 'podium' | 'typical' | 'mechanical';

type Building = Pick<Project['building'], 'floors' | 'mechanicalFloorIds'> & {
  floorHeights?: Project['building']['floorHeights'];
};

/** The floor's height type: a mechanical floor reference counts as mechanical. */
export const floorHeightType = (b: Building, floor: Floor): FloorHeightType =>
  b.mechanicalFloorIds.includes(floor.id) ? 'mechanical' : floor.type;

const positive = (v: number | null | undefined) => (v && v > 0 ? v : null);

/** The height of its type (Import File), before any value typed for the floor itself. */
export const typeHeightM = (b: Building, floor: Floor): number | null =>
  positive(b.floorHeights?.[floorHeightType(b, floor)]);

/** The floor's height: its own typed value, else its type's height; null when neither is given. */
export const floorHeightM = (b: Building, floor: Floor): number | null =>
  positive(floor.heightM) ?? typeHeightM(b, floor);

/**
 * Lowest basement to the top floor: the sum of every floor's height. Null with no floors or
 * while a floor has no height (never counted as 0, V-14); `missing` names those floors.
 */
export function buildingHeight(b: Building): { heightM: number | null; missing: Floor[] } {
  const missing = b.floors.filter((f) => floorHeightM(b, f) === null);
  const total = b.floors.reduce((t, f) => t + (floorHeightM(b, f) ?? 0), 0);
  return {
    heightM: b.floors.length > 0 && missing.length === 0 ? Math.round(total * 1000) / 1000 : null,
    missing,
  };
}

/** The length used for a riser: the typed length, else the building height. */
export const riserLengthM = (b: Building, r: Riser): number | null =>
  r.lengthM ?? buildingHeight(b).heightM;

/** The project with each riser's length worked out, for the engine and the reports. */
export function withRiserLengths<P extends Pick<Project, 'model' | 'building'>>(p: P): P {
  if (!p.model.risers.some((r) => r.lengthM === null)) return p;
  return {
    ...p,
    model: {
      ...p.model,
      risers: p.model.risers.map((r) => ({ ...r, lengthM: riserLengthM(p.building, r) })),
    },
  };
}
