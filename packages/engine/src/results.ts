import { loadSummaries, type CheckCode, type ElementResult, type Project } from '@neuromep/shared';
import { breakerTypeFor, getRulePack, loadPowerFactors } from '@neuromep/rulepacks';
import type { CableSizeOutcome, SizedFeeder } from './cableSize.js';
import type { RiserCheck } from './checks.js';
import { cableZ } from './shortCircuit.js';
import { tierRules } from './duty.js';

/**
 * A Cable Size run as the results the project stores (FR-18, WBS 1.7.1): one per feeder, and one
 * per component it feeds (the same figures - the size, breaker and checks of its incoming feeder).
 * Sources have no incoming feeder and get no result.
 */

type Check = NonNullable<ElementResult['checks'][CheckCode]>;

const NOT_SELECTED: Check = {
  state: 'not-calculated',
  detail: 'Not calculated - not selected on Page 1',
};

const fromState = (state: string, detail?: string): Check => {
  if (state === 'not-run') return { state: 'not-calculated', detail: detail ?? 'No size.' };
  if (state === 'device-data-required') {
    return {
      state: 'not-calculated',
      detail: `Device data required (W2402). ${detail ?? ''}`.trim(),
    };
  }
  return { state: state as Check['state'], ...(detail ? { detail } : {}) };
};

/** Last trace line of a step, as the detail of its check. */
const lastOf = (f: SizedFeeder, step: string) =>
  f.trace.filter((t) => t.step === step).at(-1)?.detail;

function feederResult(
  project: Project,
  f: SizedFeeder,
  summaries: ReturnType<typeof loadSummaries>,
): ElementResult {
  const ticked = project.calculation.checks;
  const cable = project.model.cables.find((c) => c.id === f.cableId)!;
  const s = summaries.get(f.toId);
  const c7 = f.busbarWithstand ?? f.c7;
  return {
    elementId: f.cableId,
    status: f.status,
    provisionalReasons: [...new Set(f.provisionalReasons)],
    errors: [...new Set(f.errors)],
    sizedBy: f.sizedBy,
    checks: {
      C1: fromState(f.c1, lastOf(f, 'C1')),
      C2: fromState(f.c2, lastOf(f, 'C2')),
      // A-38: a fault level above the tier fault duty is a warning, never a block.
      C3: !ticked.shortCircuit
        ? NOT_SELECTED
        : f.c3Warning
          ? {
              state: 'warning',
              detail: lastOf(f, 'C3') ?? 'Fault level above the tier value (W2005).',
            }
          : fromState(f.c3, lastOf(f, 'C3')),
      // C4 is a warning until the breaker let-through data exists (user decision 26 Nov 2026).
      C4:
        f.c4.state === 'fail'
          ? { state: 'warning', detail: f.c4.detail }
          : fromState(f.c4.state, f.c4.detail),
      C5: fromState(f.c5.state, f.c5.detail),
      C6: fromState(f.c6.state, f.c6.detail),
      C7: !ticked.shortCircuit
        ? NOT_SELECTED
        : c7
          ? fromState(c7.state, c7.detail)
          : { state: 'not-required', detail: 'No switchboard withstand to check.' },
      C8: fromState(f.c8.state, f.c8.detail),
      // C9 is a warning (10.14), never a failure.
      C9:
        f.c9.state === 'fail'
          ? { state: 'warning', detail: f.c9.detail }
          : fromState(f.c9.state, f.c9.detail),
    },
    size:
      f.size && cable.feederType !== 'busbar'
        ? {
            runs: f.size.runs,
            cores: cable.construction.cores,
            sizeMm2: f.size.sizeMm2,
            eccMm2: f.eccMm2,
            lengthM: f.lengthM,
          }
        : null,
    device: f.device
      ? {
          type: f.duty?.type ?? f.device.type,
          ratingA: f.device.ratingA,
          poles: f.device.poles,
          faultRatingKa: f.duty?.icuKa ?? null,
          ...(f.tier ? { tier: f.tier } : {}),
          ...(f.incomer
            ? {
                incomer: {
                  type: f.incomer.type,
                  ratingA: f.incomer.ratingA,
                  faultRatingKa: f.incomer.faultRatingKa,
                  withstand: f.incomer.withstand,
                  tier: f.incomer.tier,
                },
              }
            : {}),
          ...(f.device.chosen && f.defaultType && f.defaultType !== f.device.type
            ? { defaultType: f.defaultType }
            : {}),
        }
      : null,
    load: s
      ? { connectedKw: s.connected, maxDemandKw: s.maxDemandKw, standbyKw: s.standbyKw }
      : null,
    values: {
      ibA: f.ibA,
      inA: f.device?.ratingA ?? null,
      izA: f.busbar ? f.busbar.ratingA : (f.rating?.izA ?? null),
      vdOwnPct: f.drop?.vcPct ?? null,
      vdTotalPct: f.vdTotalPct,
      ikMaxKa: f.faultAtBreaker?.ikMaxKa ?? null,
      ikMinKa: f.ikMinFarKa,
      ipKa: f.faultAtBreaker?.ipKa ?? null,
      zsMohm: f.zsHotMohm,
    },
    calc: {
      ibCase: f.ibCase,
      pf: f.pf,
      itA: f.rating?.itA ?? null,
      k1: f.rating?.k1 ?? null,
      k2: f.rating?.k2 ?? null,
      kr: f.rating?.kr ?? null,
      k3: f.rating?.k3 ?? null,
      vuMvAm: f.drop?.vuMvAm ?? null,
      vdrMvAm: f.drop?.vdrMvAm ?? null,
      vdxMvAm: f.drop?.vdxMvAm ?? null,
      ...cableRx(project, f),
      ...(f.starDelta ? { starDelta: true } : {}),
      rktMohm: f.faultAtBreaker?.rMax ?? null,
      xktMohm: f.faultAtBreaker?.xMax ?? null,
      vdOwnV: f.drop?.vcV ?? null,
      vdUpstreamPct: f.vdUpstreamPct,
      vdLimitPct: f.vdLimitPct,
      busbarA: f.busbar?.ratingA ?? null,
      lengthM: f.lengthM,
      loadFactorK: null,
    },
    trace: [...f.trace, ...f.warnings.map((w) => ({ step: 'Warning', detail: w }))],
  };
}

export function elementResults(project: Project, outcome: CableSizeOutcome): ElementResult[] {
  const pack = getRulePack(project.rulePackId!, project.rulePackVersion!);
  const summaries = loadSummaries(project, loadPowerFactors(project, pack));
  const cables = new Map(project.model.cables.map((c) => [c.id, c]));
  const feeders = outcome.feeders.map((f) => feederResult(project, f, summaries));
  // A component: its incoming feeder; for an ATS the normal input.
  const incoming = new Map<string, ElementResult>();
  for (const r of feeders) {
    const c = cables.get(r.elementId)!;
    if (!incoming.has(c.to.elementId) || c.to.port !== 'standby') incoming.set(c.to.elementId, r);
  }
  const components = project.model.elements.flatMap((e) => {
    const r = incoming.get(e.id);
    return r ? [{ ...r, elementId: e.id }] : [];
  });
  const risers = outcome.risers.flatMap((r) => riserResults(project, r, summaries, incoming));
  return [...feeders, ...components, ...risers];
}

const EMPTY_VALUES: ElementResult['values'] = {
  ibA: null,
  inA: null,
  izA: null,
  vdOwnPct: null,
  vdTotalPct: null,
  ikMaxKa: null,
  ikMinKa: null,
  ipKa: null,
  zsMohm: null,
};

/**
 * A riser (Building tab) and the boards on its tap-offs (Section 14 busbar schedule): the riser
 * with its busbar rating and voltage drop; each board fed only by the riser gets the result of its
 * tap-off box - the breaker rating for its demand and the drop at the tap-off.
 */
function riserResults(
  project: Project,
  r: RiserCheck,
  summaries: ReturnType<typeof loadSummaries>,
  fedByFeeder: ReadonlyMap<string, ElementResult>,
): ElementResult[] {
  const pack = getRulePack(project.rulePackId!, project.rulePackVersion!);
  const status: ElementResult['status'] =
    r.ibA === null ? 'awaiting-load' : r.busbar ? 'final' : 'blocked';
  const trace = r.notes.map((detail) => ({ step: 'Riser', detail }));
  const c2: Check =
    r.c2 === 'not-run'
      ? { state: 'not-calculated', detail: r.notes.join(' ') }
      : { state: r.c2, detail: r.notes.at(-1) };
  const riser: ElementResult = {
    elementId: r.riserId,
    status,
    provisionalReasons: [],
    errors: status === 'blocked' ? ['E2102'] : [],
    sizedBy: null,
    checks: {
      C1: r.busbar
        ? { state: 'pass', detail: `${r.busbar.ratingA} A busbar vs In ${r.inA} A` }
        : { state: 'not-calculated', detail: r.notes.join(' ') },
      C2: c2,
    },
    size: null,
    device: null,
    load: null,
    values: {
      ...EMPTY_VALUES,
      ibA: r.ibA,
      inA: r.inA,
      izA: r.busbar?.ratingA ?? null,
      vdOwnPct: r.vdPct,
      vdTotalPct: r.vdTotalPct,
    },
    calc: {
      ibCase: null,
      pf: null,
      itA: null,
      k1: null,
      k2: null,
      kr: null,
      k3: null,
      vuMvAm: null,
      vdrMvAm: null,
      vdxMvAm: null,
      rkMohm: null,
      xkMohm: null,
      rktMohm: null,
      xktMohm: null,
      vdOwnV: null,
      vdUpstreamPct: r.vdTotalPct !== null && r.vdPct !== null ? r.vdTotalPct - r.vdPct : null,
      vdLimitPct: r.vdLimitPct,
      busbarA: r.busbar?.ratingA ?? null,
      lengthM: r.lengthM,
      loadFactorK: r.k,
    },
    trace,
  };
  // A-38: a tap-off box breaker sits on the riser of its source panel - that panel's tier
  // (outgoing); the board it feeds has its own incomer at its own tier.
  const rules = tierRules(project);
  const riserRow = project.model.risers.find((x) => x.id === r.riserId);
  const sourceTier = riserRow?.fedFromId ? (rules.tiers.get(riserRow.fedFromId) ?? null) : null;
  const tapOffs = r.tapOffs
    .filter((t) => !fedByFeeder.has(t.boardId))
    .map((t): ElementResult => {
      const s = summaries.get(t.boardId);
      const board = project.model.elements.find((e) => e.id === t.boardId);
      const single = board && 'poles' in board && board.poles === 'SPN';
      const type = t.inA === null ? null : breakerTypeFor(pack.devices, t.inA);
      const boardTier = rules.tiers.get(t.boardId) ?? null;
      const want = sourceTier
        ? rules.tierKa(sourceTier, 'outgoing')
        : boardTier
          ? rules.tierKa(boardTier, 'incomer')
          : (rules.tierTable?.tier3 ?? null);
      const ka = type && want !== null ? rules.ofType(type.type, want) : null;
      const incWant = boardTier ? rules.tierKa(boardTier, 'incomer') : want;
      const incType =
        board && 'incomerDevice' in board
          ? board.incomerDevice === 'isolator'
            ? ('Isolator' as const)
            : board.incomerDevice === 'ACB'
              ? ('ACB' as const)
              : ('MCCB' as const)
          : null;
      const incomer =
        t.inA !== null && incType && incWant !== null
          ? {
              type: incType,
              ratingA: t.inA,
              faultRatingKa: incType === 'Isolator' ? incWant : rules.ofType(incType, incWant),
              withstand: incType === 'Isolator',
              tier: boardTier,
            }
          : undefined;
      return {
        elementId: t.boardId,
        status: t.ibA === null ? 'awaiting-load' : status,
        provisionalReasons: [],
        errors: status === 'blocked' && t.ibA !== null ? ['E2102'] : [],
        sizedBy: null,
        checks: {
          C2: c2,
          C3:
            ka !== null
              ? {
                  state: 'pass',
                  detail: `Tap-off box breaker: ${type!.type} ${ka} kA by tier (${sourceTier ? `riser from a tier ${sourceTier} panel` : 'riser from the source'}); the fault level on the riser is not compared yet.`,
                }
              : { state: 'not-calculated', detail: 'No breaker rating yet.' },
        },
        size: null,
        device:
          t.inA !== null && type
            ? {
                type: type.type,
                ratingA: t.inA,
                poles: single ? '1P' : '3P',
                faultRatingKa: ka,
                ...(sourceTier ? { tier: sourceTier } : {}),
                ...(incomer ? { incomer } : {}),
              }
            : null,
        load: s
          ? { connectedKw: s.connected, maxDemandKw: s.maxDemandKw, standbyKw: s.standbyKw }
          : null,
        values: { ...EMPTY_VALUES, ibA: t.ibA, inA: t.inA, vdTotalPct: r.vdTotalPct },
        trace: [
          ...trace,
          {
            step: 'Tap-off',
            detail: `Tap-off box on Riser ${r.index}: Ib ${t.ibA?.toFixed(1) ?? '-'} A, breaker ${t.inA ?? '-'} A.`,
          },
        ],
      };
    });
  return [riser, ...tapOffs];
}

export interface RiserCost {
  riserId: string;
  index: number;
  ratingA: number | null;
  costAed: number | null;
  detail: string;
  /** Why there is no price yet, one sentence per missing input (empty once priced). */
  reasons: string[];
}

/** The cost rate in AED per ampere (rule pack `riserCostAedPerA`, 2.2; the Lead may override). */
function costRate(project: Project): number | undefined {
  const pack = getRulePack(project.rulePackId!, project.rulePackVersion!);
  const override = project.calculation.defaultOverrides.riserCostAedPerA;
  const value =
    typeof override === 'number'
      ? override
      : pack.calculationDefaults.find((d) => d.key === 'riserCostAedPerA')?.value;
  return typeof value === 'number' ? value : undefined;
}

export interface FeederCost {
  cableId: string;
  tag: string;
  /** The breaker rating In Cable Size chose (A); null while there is none. */
  ratingA: number | null;
  costAed: number | null;
  detail: string;
  /** Why there is no price yet (empty once priced). */
  reasons: string[];
}

/**
 * Feeder cost (user decision 8 Nov 2026, "cost = ampere x 2.2 AED"): every feeder - cable or
 * busbar feeder, on a plan or between floors - costs its breaker rating In (A) x the same rate as
 * the risers, one price per feeder whatever its length.
 */
export function feederCosts(
  project: Project,
  feeders: readonly { cableId: string; device: { ratingA: number } | null; status: string }[],
): { feeders: FeederCost[]; totalAed: number | null } {
  const rate = costRate(project);
  // Every feeder of the project; one Cable Size did not size (no load yet) has no rating.
  const sized = new Map(feeders.map((f) => [f.cableId, f]));
  const rows = project.model.cables.map((c): FeederCost => {
    const f = sized.get(c.id) ?? { cableId: c.id, device: null, status: 'awaiting-load' };
    const tag = c.tag;
    const ratingA = f.device?.ratingA ?? null;
    const costAed =
      ratingA !== null && rate !== undefined ? Math.round(ratingA * rate * 100) / 100 : null;
    const why =
      f.status === 'awaiting-load'
        ? `${tag}: no load below it yet, so no breaker rating.`
        : `${tag}: no breaker rating - see its Cable Size result.`;
    return {
      cableId: f.cableId,
      tag,
      ratingA,
      costAed,
      detail: costAed !== null ? `${tag}: ${ratingA} A x ${rate} AED = ${costAed} AED` : why,
      reasons: costAed !== null ? [] : [why],
    };
  });
  const known = rows.filter((r) => r.costAed !== null);
  return {
    feeders: rows,
    totalAed: known.length === rows.length ? known.reduce((t, r) => t + r.costAed!, 0) : null,
  };
}

/**
 * Building tab Cost (manager, 3 Nov 2026): each riser costs its busbar rating (A) x the rule-pack
 * rate (2.2 AED per ampere), one price per riser whatever its length.
 */
export function riserCosts(
  project: Project,
  risers: RiserCheck[],
): { risers: RiserCost[]; totalAed: number | null } {
  const rate = costRate(project);
  // A riser in use: any of length, source or tap-offs entered (empty Riser Design rows are not).
  const used = (r: RiserCheck) => {
    const stored = project.model.risers[r.index - 1];
    return !!(r.lengthM || stored?.fedFromId || stored?.feeds.length);
  };
  const rows = risers.filter(used).map((r): RiserCost => {
    const ratingA = r.busbar?.ratingA ?? null;
    const costAed =
      ratingA !== null && typeof rate === 'number' ? Math.round(ratingA * rate * 100) / 100 : null; // AED to 2 decimals
    return {
      riserId: r.riserId,
      index: r.index,
      ratingA,
      costAed,
      detail:
        costAed !== null
          ? `Riser ${r.index}: ${ratingA} A x ${rate} AED = ${costAed.toFixed(0)} AED`
          : `Riser ${r.index}: ${r.notes.join(' ')}`,
      // The riser check leaves a note at every point it stops, so these are never empty.
      reasons: costAed !== null ? [] : r.notes,
    };
  });
  const known = rows.filter((r) => r.costAed !== null);
  return {
    risers: rows,
    // No busbar riser in use: nothing to cost, 0 AED (busbar risers are optional, 8 Nov 2026).
    totalAed: known.length === rows.length ? known.reduce((t, r) => t + r.costAed!, 0) : null,
  };
}

/**
 * Rk / Xk of a feeder's cable (mOhm, CableSizer cal sheet): R = rho L / (A N) cold (20 deg C, as
 * for Ik" max), X = 0.1 or 0.09 x L / N - the figures the short-circuit totals add up. Null for a
 * busbar feeder or a cable with no size.
 */
function cableRx(
  project: Project,
  f: SizedFeeder,
): { rkMohm: number | null; xkMohm: number | null } {
  const cable = project.model.cables.find((c) => c.id === f.cableId);
  if (!cable || cable.feederType === 'busbar' || !f.size || f.busbar) {
    return { rkMohm: null, xkMohm: null };
  }
  const z = cableZ(cable, { sizeMm2: f.size.sizeMm2, runs: f.size.runs }, f.lengthM, false);
  return { rkMohm: z.r, xkMohm: z.x };
}
