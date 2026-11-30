import { z } from 'zod';
import { currentCode } from '../errors/catalogue.js';

/**
 * Results of a Cable Size run (FR-18, 10.12-10.13). Stored with run ID, engine and rule-pack
 * version so any result can be replayed (Section 4, Engine trace). The engine (WBS 1.6) fills them.
 */

export const CheckCodeSchema = z.enum([
  'C1',
  'C2',
  'C3',
  'C4',
  'C5',
  'C6',
  'C7',
  'C8',
  'C9',
  'C10',
  'C11',
  'C12',
]);
export type CheckCode = z.infer<typeof CheckCodeSchema>;

export const CHECK_LABELS: Record<CheckCode, string> = {
  C1: 'Current-carrying capacity',
  C2: 'Voltage drop',
  C3: 'Breaking / making capacity',
  C4: 'Thermal withstand',
  C5: 'Earth-fault loop / disconnection',
  C6: 'Regional minimum size',
  C7: 'Switchboard / busbar withstand',
  C8: 'Safety category',
  C9: 'Fire-rated path',
  C10: 'Neutral / harmonics',
  C11: 'Motor / fire-pump starting',
  C12: 'Loading',
};

/** Outcome of one check. 'not-calculated' = not ticked on Page 1 (FR-04). */
export const CheckResultSchema = z.object({
  state: z.enum(['pass', 'fail', 'warning', 'not-calculated', 'not-required', 'blocked']),
  /** e.g. "Not required - ELCB upstream", or the failing values. */
  detail: z.string().optional(),
});

export const ResultStatusSchema = z.enum([
  'final',
  'provisional',
  'awaiting-load',
  'blocked',
  'out-of-date',
]);

/** Why a result is Provisional (10.13, W1901, V-12). */
export const ProvisionalReasonSchema = z.enum([
  'upstream-not-connected',
  'demand-factors-tbc',
  /** A ticked check (C4 / C5) waits for breaker catalogue data (OI-03, W2402). */
  'device-data-required',
  /** No longer produced since 2 Nov 2026 (CableSizer tables approved); kept for stored results. */
  'unverified-ampacity-tables',
]);
export type ProvisionalReason = z.infer<typeof ProvisionalReasonSchema>;

export const ElementResultSchema = z.object({
  elementId: z.string().min(1),
  status: ResultStatusSchema,
  provisionalReasons: z.array(ProvisionalReasonSchema),
  /**
   * Codes raised on this element (Appendix D): E errors, W warnings (A-26). Results stored before
   * 22 Nov 2026 hold the old E form of a warning; it is read as its W code.
   */
  errors: z.array(
    z.preprocess(
      (c) => (typeof c === 'string' ? currentCode(c) : c),
      z.string().regex(/^[EW]\d{4}$/),
    ),
  ),
  /** Check that decided the size ("Sized by"). */
  sizedBy: CheckCodeSchema.nullable(),
  checks: z.partialRecord(CheckCodeSchema, CheckResultSchema),
  /** Cables / feeders. */
  size: z
    .object({
      runs: z.number().int().positive(),
      cores: z.enum(['1C', '2C', '3C', '4C']),
      sizeMm2: z.number().positive(),
      /** Null when the earth conductor table has no entry (aluminium, missing size). */
      eccMm2: z.number().positive().nullable(),
      lengthM: z.number().nonnegative(),
    })
    .nullable(),
  device: z
    .object({
      type: z.enum(['MCB', 'MCCB', 'ACB']),
      ratingA: z.number().positive(),
      poles: z.enum(['1P', '3P', '4P']),
      faultRatingKa: z.number().positive().nullable(),
      /** The type the default logic gives, when the engineer chose another (A-34, W2004). */
      defaultType: z.enum(['MCB', 'MCCB', 'ACB']).optional(),
      /** Tier of the panel the breaker sits in (A-38). */
      tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      /** The incoming device of the panel this feeder supplies (A-38). */
      incomer: z
        .object({
          type: z.enum(['MCCB', 'ACB', 'Isolator']),
          ratingA: z.number().positive(),
          /** Breaking capacity, or the 1 s short-time withstand of an isolator (kA). */
          faultRatingKa: z.number().positive(),
          withstand: z.boolean(),
          tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
        })
        .optional(),
    })
    .nullable(),
  /** Connected and maximum-demand load (kW) per phase. */
  load: z
    .object({
      connectedKw: z.object({ L1: z.number(), L2: z.number(), L3: z.number() }),
      maxDemandKw: z.number(),
      standbyKw: z.number().nullable(),
    })
    .nullable(),
  values: z.object({
    ibA: z.number().nullable(),
    inA: z.number().nullable(),
    izA: z.number().nullable(),
    vdOwnPct: z.number().nullable(),
    vdTotalPct: z.number().nullable(),
    ikMaxKa: z.number().nullable(),
    ikMinKa: z.number().nullable(),
    ipKa: z.number().nullable(),
    zsMohm: z.number().nullable(),
  }),
  /**
   * Intermediate figures of the calculation steps for the calculation sheet (WBS 1.7.3, the
   * CableSizer "cal" steps). Optional: results stored before 5 Nov 2026 do not have them.
   */
  calc: z
    .object({
      /** How Ib was worked out (10.4). */
      ibCase: z.enum(['three-phase', 'single-phase', 'unbalanced', 'motor']).nullable(),
      pf: z.number().nullable(),
      /** Tabulated rating and correction factors (C1). */
      itA: z.number().nullable(),
      k1: z.number().nullable(),
      k2: z.number().nullable(),
      kr: z.number().nullable(),
      k3: z.number().nullable(),
      /** Unit voltage drop and the feeder's own drop in volts (C2). */
      vuMvAm: z.number().nullable(),
      /** VDr / VDx (mV/A/m), null below 25 mm² (unit drop from the table); added 26 Nov 2026. */
      vdrMvAm: z.number().nullable().optional(),
      vdxMvAm: z.number().nullable().optional(),
      /** This cable's Rk / Xk (mOhm, cold) for the short circuit; added 26 Nov 2026. */
      rkMohm: z.number().nullable().optional(),
      xkMohm: z.number().nullable().optional(),
      /** Star-delta starter on the load: 2 cables, each sized on Ib / 3 (A-36, 27 Nov 2026). */
      starDelta: z.boolean().optional(),
      /** R / X totals from the source to the breaker (mOhm, max scenario): Ik"max; 27 Nov 2026. */
      rktMohm: z.number().nullable().optional(),
      xktMohm: z.number().nullable().optional(),
      vdOwnV: z.number().nullable(),
      vdUpstreamPct: z.number().nullable(),
      vdLimitPct: z.number().nullable(),
      /** Busbar feeders and risers: rating of the chosen busbar. */
      busbarA: z.number().nullable(),
      /** Risers: length and load distribution factor k = (n + 1) / 2n. */
      lengthM: z.number().nullable(),
      loadFactorK: z.number().nullable(),
    })
    .optional(),
  /** Calculation trace: inputs, table values with reference, formulas (FR-18). */
  trace: z.array(z.object({ step: z.string(), detail: z.string() })),
});
export type ElementResult = z.infer<typeof ElementResultSchema>;

export const CableSizeRunSchema = z.object({
  runId: z.string().min(1),
  projectId: z.string().min(1),
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('element'), elementId: z.string() }),
    z.object({ kind: z.literal('floor'), floorId: z.string() }),
    z.object({ kind: z.literal('project') }),
  ]),
  startedAt: z.iso.datetime({ offset: true }),
  engineVersion: z.string(),
  rulePackId: z.string(),
  rulePackVersion: z.string(),
  /** Model version the run used; later edits make results "Out of date" (FR-21). */
  modelVersion: z.number().int().nonnegative(),
  results: z.array(ElementResultSchema),
});
export type CableSizeRun = z.infer<typeof CableSizeRunSchema>;
