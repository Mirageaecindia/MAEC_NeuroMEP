import type { Project } from '../project/schema.js';
import type { ElementKind } from './elements.js';

/** Panels that count as a tier (a load point, ATS or source does not). */
export const TIER_PANELS = new Set<ElementKind>([
  'lv-panel',
  'mdb',
  'emdb',
  'acb-panel',
  'smdb',
  'esmdb',
  'mcc',
  'emcc',
  'db',
]);
const SOURCES = new Set<ElementKind>(['transformer', 'generator', 'ups', 'eb-utility']);

export type Tier = 1 | 2 | 3;

/**
 * Tier of every panel by its position after the source (fault duty, manager's rule, A-38,
 * 30 Nov 2026): 1 = the first panel after a transformer / generator / UPS (usually the LV panel or
 * MDB), 2 = a panel fed from a tier-1 panel, 3 = anything beyond - whatever its type (an SMDB fed
 * from another SMDB is tier 3). Feeders and riser tap-offs are followed; an ATS or load point is
 * passed through without counting. A panel reached on several paths takes its lowest tier.
 */
export function panelTiers(
  model: Pick<Project['model'], 'elements' | 'cables' | 'risers'>,
): Map<string, Tier> {
  const kind = new Map(model.elements.map((e) => [e.id, e.kind]));
  const next = new Map<string, string[]>();
  const link = (a: string, b: string) => next.set(a, [...(next.get(a) ?? []), b]);
  for (const c of model.cables) link(c.from.elementId, c.to.elementId);
  for (const r of model.risers) if (r.fedFromId) for (const id of r.feeds) link(r.fedFromId, id);
  const depth = new Map<string, number>();
  const queue: [string, number][] = model.elements
    .filter((e) => SOURCES.has(e.kind))
    .map((e) => [e.id, 0]);
  while (queue.length) {
    const [id, d] = queue.shift()!;
    for (const to of next.get(id) ?? []) {
      const k = kind.get(to);
      if (!k || SOURCES.has(k)) continue;
      const nd = TIER_PANELS.has(k) ? d + 1 : d;
      const seen = depth.get(to);
      if (seen !== undefined && seen <= nd) continue;
      depth.set(to, nd);
      queue.push([to, nd]);
    }
  }
  const out = new Map<string, Tier>();
  for (const [id, d] of depth) {
    if (TIER_PANELS.has(kind.get(id)!) && d > 0) out.set(id, Math.min(d, 3) as Tier);
  }
  return out;
}
