import { DemandCategorySchema, LoadTypeCodeSchema, RegionSchema } from '@neuromep/shared';
import { z } from 'zod';

const NullableFactor = z.number().min(0).max(1).nullable();

/** A calculation default from design doc 12.2. `value: null` = TBC (shown as TBC, never invented). */
export const CalculationDefaultSchema = z.strictObject({
  key: z.string().min(1),
  group: z.string(),
  label: z.string(),
  unit: z.string().optional(),
  type: z.enum(['number', 'text']),
  value: z.union([z.number(), z.string(), z.null()]),
  /** Interim default from design doc Section 18 - recorded, but not applied as the value. */
  interimDefault: z.union([z.number(), z.string(), z.null()]).optional(),
  openItem: z.string().optional(),
  note: z.string().optional(),
});
export type CalculationDefault = z.infer<typeof CalculationDefaultSchema>;

/** Fault duty (kA) by panel tier: 1 = first panel after the source, 2 = next, 3 = beyond. */
const TierDutySchema = z.strictObject({
  tier1: z.number().positive(),
  tier2Incomer: z.number().positive(),
  tier2Outgoing: z.number().positive(),
  tier3: z.number().positive(),
});

/** Device data (Appendix B, 10.5): generic breakers until the catalogue arrives (OI-03). */
export const DevicesSchema = z.strictObject({
  note: z.string(),
  /**
   * Fault duty by panel tier (manager's rule, A-38, 30 Nov 2026): UAE / Emaar. A breaker gets the
   * lowest breaking capacity of its type at or above its tier value; an isolator the tier value
   * as its short-time withstand (1 s).
   */
  faultDutyTiers: z
    .strictObject({ note: z.string(), uae: TierDutySchema, emaar: TierDutySchema })
    .optional(),
  breakerRatingsA: z.array(z.number().positive()),
  cableSizesMm2: z.array(z.number().positive()),
  trayWidthsMm: z.array(z.number().positive()),
  dewaMinimumCable: z.strictObject({
    note: z.string(),
    rows: z.array(
      z.strictObject({
        breakerA: z.number().positive(),
        sizeMm2: z.number().positive(),
        runs: z.number().int().positive(),
      }),
    ),
  }),
  breakerTypes: z.array(
    z.strictObject({
      type: z.enum(['MCB', 'MCCB', 'ACB']),
      maxRatingA: z.number().positive(),
      faultRatingsKa: z.array(z.number().positive()),
      interim: z.boolean(),
      note: z.string(),
    }),
  ),
});
export type Devices = z.infer<typeof DevicesSchema>;
export type BreakerType = Devices['breakerTypes'][number]['type'];

/**
 * Source impedance data for short circuits (manager's answers 3 Nov 2026, Q9): transformer
 * impedance voltage by rating and primary voltage class (manufacturer catalogue), and typical
 * generator sub-transient reactance ranges by rating.
 */
export const SourceDataSchema = z.strictObject({
  transformerUkPct: z.array(
    z.strictObject({
      /** Primary voltage up to this value (kV) uses this row set. */
      maxPrimaryKv: z.number().positive(),
      rows: z.array(
        z.strictObject({ maxKva: z.number().positive(), ukPct: z.number().positive() }),
      ),
    }),
  ),
  generatorXdPct: z.array(
    z.strictObject({
      maxKva: z.number().positive(),
      low: z.number().positive(),
      high: z.number().positive(),
    }),
  ),
});
export type SourceData = z.infer<typeof SourceDataSchema>;

/**
 * Busbar trunking data per manufacturer (manager's answers 3 Nov 2026, "Busbar Data.xlsx"):
 * R at 20 deg C and X in mOhm/m per rating; short-time withstand Icw (1 s) and Ipk where the
 * catalogue gives them (null otherwise).
 */
export const BusbarRowSchema = z.strictObject({
  ratingA: z.number().positive(),
  r20MohmM: z.number().positive(),
  xMohmM: z.number().positive(),
  icwKa: z.number().positive().nullable(),
  ipkKa: z.number().positive().nullable(),
});
export type BusbarRow = z.infer<typeof BusbarRowSchema>;

/** Dubai demand-category factor sets (manager's answers 3 Nov 2026). */
export const DemandMethodSetSchema = z.strictObject({
  byCategory: z.record(DemandCategorySchema, z.number().min(0).max(1)),
  /** Factor at the SMDB level; 1 = none. */
  secondLevel: z.number().min(0).max(1),
});

export const RulePackSchema = z.strictObject({
  id: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  region: RegionSchema,
  name: z.string(),
  sources: z.string(),
  siteDefaults: z.strictObject({
    ambientAirC: z.number(),
    ambientSoilC: z.number(),
    soilResistivity: z.number(),
  }),
  demandFactors: z.strictObject({
    note: z.string().optional(),
    byLoadType: z.record(LoadTypeCodeSchema, NullableFactor),
    byCategory: z.record(DemandCategorySchema, NullableFactor),
  }),
  calculationDefaults: z.array(CalculationDefaultSchema),
  devices: DevicesSchema,
  sourceData: SourceDataSchema,
  busbars: z.strictObject({
    note: z.string(),
    /** Temperature coefficient of resistance and the temperature of the R used (95 deg C). */
    alpha: z.number().positive(),
    operatingC: z.number(),
    makers: z.strictObject({
      gersan: z.array(BusbarRowSchema),
      powerbar: z.array(BusbarRowSchema),
      schneider: z.array(BusbarRowSchema),
    }),
  }),
  demandMethods: z.strictObject({
    'dubai-non-emaar': DemandMethodSetSchema,
    'dubai-emaar': DemandMethodSetSchema,
  }),
});
export type RulePack = z.infer<typeof RulePackSchema>;
