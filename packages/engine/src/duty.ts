import { panelTiers, type Element, type Project, type Tier } from '@neuromep/shared';
import { getRulePack, type BreakerType } from '@neuromep/rulepacks';
import { checkNetworkFeeders, type CheckState, type FeederCheck, type Sizes } from './checks.js';
import { faultLevels, type BusbarZ, type FaultResult } from './shortCircuit.js';

/**
 * Fault duty (10.8, V-10): breaker breaking / making capacity (C3) at the board where it is
 * installed, and switchboard short-time withstand (C7), against the higher of the normal and standby
 * maximum fault levels (#TASK-23).
 */

/**
 * Minimum ratio Icm / Icu of IEC 60947-2 Table 2 (until the breaker catalogue, OI-03, gives the
 * actual making capacity).
 */
export function makingFactor(icuKa: number): number {
  return icuKa <= 6 ? 1.5 : icuKa <= 10 ? 1.7 : icuKa <= 20 ? 2.0 : icuKa <= 50 ? 2.1 : 2.2;
}

export interface BreakerDuty {
  type: BreakerType;
  icuKa: number;
  icmKa: number;
}

/** The lowest fault rating of the type (or the next type) with Icu >= Ik"max and Icm >= ip. */
export function breakerDuty(
  devices: ReturnType<typeof getRulePack>['devices'],
  type: BreakerType,
  ikMaxKa: number,
  ipKa: number,
  /** A type chosen by the engineer (A-34) is checked as it is, never moved up. */
  sameTypeOnly = false,
): BreakerDuty | null {
  const from = devices.breakerTypes.findIndex((t) => t.type === type);
  const types = devices.breakerTypes.slice(Math.max(0, from));
  for (const t of sameTypeOnly ? types.slice(0, 1) : types) {
    for (const icu of [...t.faultRatingsKa].sort((a, b) => a - b)) {
      const icm = icu * makingFactor(icu);
      if (icu >= ikMaxKa && icm >= ipKa) return { type: t.type, icuKa: icu, icmKa: icm };
    }
  }
  return null;
}

/** DEWA minimum short-time withstand of a switchboard, 40 kA for 1 s (10.8). */
export const DEWA_MIN_ICW_KA = 40;

export interface Withstand {
  state: CheckState | 'not-calculated';
  detail: string;
}

/** C7 for a switchboard: Icw (1 s) >= max(Ik"max, 40 kA) and Ipk >= ip. */
export function boardWithstand(board: Element, ikMaxKa: number, ipKa: number): Withstand {
  const icw = 'icwKa' in board ? board.icwKa : null;
  const ipk = 'ipkKa' in board ? board.ipkKa : null;
  if (icw === null || ipk === null) {
    return { state: 'not-calculated', detail: `Enter Icw and Ipk of ${board.tag} to check C7.` };
  }
  const need = Math.max(ikMaxKa, DEWA_MIN_ICW_KA);
  const pass = icw >= need && ipk >= ipKa;
  return {
    state: pass ? 'pass' : 'fail',
    detail: `${board.tag}: Icw ${icw} kA vs ${need.toFixed(2)} kA, Ipk ${ipk} kA vs ip ${ipKa.toFixed(2)} kA`,
  };
}

export interface DutyCheck extends FeederCheck {
  /** Highest maximum fault at the breaker (its source board) over both scenarios. */
  /** Also the R / X totals (mOhm) from the source to the breaker, of the scenario giving Ik"max. */
  faultAtBreaker: { ikMaxKa: number; ipKa: number; rMax: number; xMax: number } | null;
  /** Minimum fault at the far end (protection checks C4 / C5), lowest over both scenarios. */
  ikMinFarKa: number | null;
  duty: BreakerDuty | null;
  c3: CheckState | 'not-calculated';
  c7: Withstand | null;
  /** A busbar feeder's own short-time withstand (C7) at the fault level where it starts. */
  busbarWithstand: Withstand | null;
  /** Breaker type the default logic gives (moved up for the fault level when known), A-34. */
  defaultType: BreakerType | null;
  /** Tier of the panel the breaker sits in (A-38); null for a source / load point. */
  tier?: Tier | null;
  /** Ik"max above the tier fault duty (A-38): C3 shown as a warning (W2005), never blocked. */
  c3Warning?: boolean;
  /**
   * The incoming device of the panel this feeder supplies (A-38): rating = this breaker's In,
   * type from the panel's Incomer device, fault duty from the panel's tier (an isolator: the
   * tier value as its 1 s short-time withstand).
   */
  incomer?: IncomerDevice | null;
}

export interface IncomerDevice {
  type: 'MCCB' | 'ACB' | 'Isolator';
  ratingA: number;
  /** Breaking capacity (MCCB / ACB) or short-time withstand for 1 s (isolator), kA. */
  faultRatingKa: number;
  withstand: boolean;
  tier: Tier | null;
  /** Ik"max at the panel (both scenarios), when known. */
  ikMaxKa: number | null;
}

/** C1 / C2 (checks.ts), then the fault levels at the sizes found and C3 / C7 on every feeder. */
export function checkNetwork(project: Project, sized?: ReadonlyMap<string, Sizes>): DutyCheck[] {
  const pack = getRulePack(project.rulePackId!, project.rulePackVersion!);
  const { feeders, risers } = checkNetworkFeeders(project, sized);
  const busbars = new Map<string, BusbarZ>();
  for (const f of feeders) {
    if (f.busbar)
      busbars.set(f.cableId, {
        r20: f.busbar.r20MohmM,
        rHot: f.busbar.rHotMohmM,
        x: f.busbar.xMohmM,
      });
  }
  for (const r of risers) {
    if (r.busbar)
      busbars.set(r.riserId, {
        r20: r.busbar.r20MohmM,
        rHot: r.busbar.rHotMohmM,
        x: r.busbar.xMohmM,
      });
  }
  const sizes = new Map<string, Sizes>();
  const lengths = new Map<string, number>();
  for (const f of feeders) {
    if (f.size) sizes.set(f.cableId, f.size);
    lengths.set(f.cableId, f.lengthM);
  }
  const levels = (['normal', 'standby'] as const).map((s) =>
    faultLevels(project, s, sizes, lengths, busbars),
  );
  const ok = (r: FaultResult | undefined) => (r?.ok ? r : null);
  const elements = new Map(project.model.elements.map((e) => [e.id, e]));
  const { tierTable, tiers, tierKa, ofType } = tierRules(project);
  const cables = new Map(project.model.cables.map((c) => [c.id, c]));

  return feeders.map((f): DutyCheck => {
    const fromId = cables.get(f.cableId)!.from.elementId;
    const at = levels.map((l) => ok(l.get(fromId))).filter((x) => x !== null);
    const far = levels.map((l) => ok(l.get(f.toId))).filter((x) => x !== null);
    const blockedAt = levels.map((l) => l.get(fromId)).find((r) => r && !r.ok);
    const result: DutyCheck = {
      ...f,
      errors: [...f.errors],
      trace: [...f.trace],
      faultAtBreaker: at.length
        ? {
            ikMaxKa: Math.max(...at.map((x) => x.ikMaxKa)),
            ipKa: Math.max(...at.map((x) => x.ipKa)),
            rMax: at.reduce((a, x) => (x.ikMaxKa > a.ikMaxKa ? x : a)).rMax,
            xMax: at.reduce((a, x) => (x.ikMaxKa > a.ikMaxKa ? x : a)).xMax,
          }
        : null,
      ikMinFarKa: far.some((x) => x.ikMinKa === null)
        ? null
        : far.length
          ? Math.min(...far.map((x) => x.ikMinKa!))
          : null,
      duty: null,
      c3: 'not-calculated',
      c7: null,
      busbarWithstand: null,
      defaultType: f.device?.defaultType ?? null,
    };
    for (const n of new Set(at.flatMap((x) => x.notes)))
      result.trace.push({ step: 'C3', detail: n });
    if (blockedAt && !blockedAt.ok) {
      result.trace.push({ step: 'C3', detail: blockedAt.detail });
      if (!result.errors.includes(blockedAt.code)) result.errors.push(blockedAt.code);
    }
    const fault = result.faultAtBreaker;
    // A-38: the breaker sits in the panel the feeder leaves - its tier sets the fault duty. A
    // feeder from a source (transformer / generator / ATS) is the incomer of the panel it feeds.
    const fromTier = tiers.get(fromId) ?? null;
    const toTier = tiers.get(f.toId) ?? null;
    const wantKa = fromTier
      ? tierKa(fromTier, 'outgoing')
      : toTier
        ? tierKa(toTier, 'incomer')
        : (tierTable?.tier3 ?? null);
    if (f.device && wantKa !== null) {
      const icu = ofType(f.device.type, wantKa);
      result.duty = { type: f.device.type, icuKa: icu, icmKa: icu * makingFactor(icu) };
      result.tier = fromTier;
      result.defaultType = f.device.defaultType;
      const where = fromTier ? `tier ${fromTier} panel` : 'source';
      if (fault) {
        const okDuty = icu >= fault.ikMaxKa && result.duty.icmKa >= fault.ipKa;
        result.c3 = 'pass';
        if (!okDuty) {
          result.c3Warning = true;
          if (!result.errors.includes('W2005')) result.errors.push('W2005');
        }
        result.trace.push({
          step: 'C3',
          detail: `Fault duty by tier (${where}): ${f.device.type} ${icu} kA (Icm ${result.duty.icmKa.toFixed(1)} kA) vs Ik"max ${fault.ikMaxKa.toFixed(2)} kA, ip ${fault.ipKa.toFixed(2)} kA at the breaker${okDuty ? '' : ' - the fault level is above the tier value: check with the engineer (W2005)'}.`,
        });
      } else {
        result.trace.push({
          step: 'C3',
          detail: `Fault duty by tier (${where}): ${f.device.type} ${icu} kA (fault level not calculated).`,
        });
      }
    } else if (fault && f.device) {
      const chosen = f.device.chosen;
      result.duty = breakerDuty(pack.devices, f.device.type, fault.ikMaxKa, fault.ipKa, chosen);
      result.c3 = result.duty ? 'pass' : 'fail';
      // The default logic's final type (moved up for the fault level) - to flag a different choice.
      const byDefault = breakerDuty(pack.devices, f.device.defaultType, fault.ikMaxKa, fault.ipKa);
      result.defaultType = byDefault?.type ?? f.device.defaultType;
      if (!result.duty && !chosen) {
        result.errors.push('E2002');
        result.status = 'blocked';
      }
      if (!result.duty && chosen) {
        result.trace.push({
          step: 'C3',
          detail: `No ${f.device.type} breaking capacity reaches Ik"max ${fault.ikMaxKa.toFixed(2)} kA: the chosen type fails C3 (choose another type).`,
        });
      }
      result.trace.push({
        step: 'C3',
        detail: `Ik"max ${fault.ikMaxKa.toFixed(2)} kA, ip ${fault.ipKa.toFixed(2)} kA at the breaker: ${
          result.duty
            ? `${result.duty.type} Icu ${result.duty.icuKa} kA, Icm >= ${result.duty.icmKa.toFixed(1)} kA (IEC 60947-2 minimum until OI-03)`
            : 'above the highest rating (85 kA)'
        }`,
      });
    }
    // A-34: a type chosen by the engineer that differs from the default is flagged (W2004).
    if (f.device?.chosen && result.defaultType && f.device.type !== result.defaultType) {
      result.errors.push('W2004');
      result.trace.push({
        step: 'Device',
        detail: `Breaker type ${f.device.type} chosen by the engineer; the default is ${result.defaultType} (W2004).`,
      });
    }
    // A-38: the incoming device of the panel this feeder supplies.
    const fed = elements.get(f.toId);
    if (f.device && tierTable && fed && 'incomerDevice' in fed) {
      const want =
        (toTier ? tierKa(toTier, 'incomer') : null) ??
        (fromTier ? tierKa(fromTier, 'outgoing') : null) ??
        tierTable.tier3;
      const type =
        fed.incomerDevice === 'isolator'
          ? 'Isolator'
          : fed.incomerDevice === 'ACB'
            ? 'ACB'
            : 'MCCB';
      const ka = type === 'Isolator' ? want : ofType(type, want);
      const farMaxKa = far.length ? Math.max(...far.map((x) => x.ikMaxKa)) : null;
      result.incomer = {
        type,
        ratingA: f.device.ratingA,
        faultRatingKa: ka,
        withstand: type === 'Isolator',
        tier: toTier,
        ikMaxKa: farMaxKa,
      };
      const over = farMaxKa !== null && farMaxKa > ka;
      if (over && !result.errors.includes('W2005')) result.errors.push('W2005');
      result.trace.push({
        step: 'Incomer',
        detail: `${fed.tag} incomer: ${type} ${f.device.ratingA} A, ${ka} kA ${type === 'Isolator' ? 'short-time withstand (1 s)' : 'breaking capacity'}${toTier ? ` (tier ${toTier})` : ''}${farMaxKa !== null ? ` vs Ik"max ${farMaxKa.toFixed(2)} kA at the panel` : ''}${over ? ' - above the tier value (W2005)' : ''}.`,
      });
    }
    // C7 of a busbar feeder itself: its Icw / Ipk against the fault where it starts.
    if (f.busbar && fault) {
      const { icwKa, ipkKa, ratingA } = f.busbar;
      if (icwKa === null || ipkKa === null) {
        result.busbarWithstand = {
          state: 'not-calculated',
          detail: `Icw / Ipk of the ${ratingA} A ${f.busbar.maker} busbar are not in the data.`,
        };
      } else {
        const ok = icwKa >= fault.ikMaxKa && ipkKa >= fault.ipKa;
        result.busbarWithstand = {
          state: ok ? 'pass' : 'fail',
          detail: `${ratingA} A busbar: Icw ${icwKa} kA vs ${fault.ikMaxKa.toFixed(2)} kA, Ipk ${ipkKa} kA vs ip ${fault.ipKa.toFixed(2)} kA`,
        };
      }
      result.trace.push({ step: 'C7', detail: result.busbarWithstand.detail });
    }
    // C7 on the board this feeder supplies.
    const to = elements.get(f.toId)!;
    const farMax = far.length ? Math.max(...far.map((x) => x.ikMaxKa)) : null;
    if (farMax !== null && 'icwKa' in to) {
      result.c7 = boardWithstand(to, farMax, Math.max(...far.map((x) => x.ipKa)));
      result.trace.push({ step: 'C7', detail: result.c7.detail });
    }
    return result;
  });
}

/**
 * Fault duty by panel tier (A-38): the panels' tiers, the kA of a tier for an incomer or an
 * outgoing breaker (UAE, or Emaar with the Dubai - Emaar demand method), and the lowest breaking
 * capacity of a breaker type at or above a value. tierTable is null without rule-pack tiers.
 */
export function tierRules(project: Project) {
  const pack = getRulePack(project.rulePackId!, project.rulePackVersion!);
  const tierTable = pack.devices.faultDutyTiers
    ? project.calculation.demandMethod === 'dubai-emaar'
      ? pack.devices.faultDutyTiers.emaar
      : pack.devices.faultDutyTiers.uae
    : null;
  const tiers = panelTiers(project.model);
  const tierKa = (tier: Tier, side: 'incomer' | 'outgoing') =>
    !tierTable
      ? null
      : tier === 1
        ? tierTable.tier1
        : tier === 2
          ? side === 'incomer'
            ? tierTable.tier2Incomer
            : tierTable.tier2Outgoing
          : tierTable.tier3;
  /**
   * Fault duty of a breaker type in a tier: an MCCB takes the tier value itself (35 kA at tier 2,
   * user decision 1 Dec 2026 - not rounded up to 36 kA); an ACB the lowest of its listed
   * ratings at or above it.
   */
  const ofType = (type: BreakerType, ka: number) => {
    if (type === 'MCCB') return ka;
    const list = [
      ...(pack.devices.breakerTypes.find((t) => t.type === type)?.faultRatingsKa ?? [ka]),
    ].sort((a, b) => a - b);
    return list.find((k) => k >= ka) ?? list.at(-1)!;
  };
  return { tierTable, tiers, tierKa, ofType };
}
