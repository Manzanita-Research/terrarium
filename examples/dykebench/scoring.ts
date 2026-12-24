import { Schema as S } from "effect"
import { clampMeter } from "./locations.ts"

export const WEIGHTS = {
  economics: 0.35,
  community: 0.25,
  hospitality: 0.20,
  operations: 0.20,
} as const

/** Closing early halves whatever the weeks played had earned. */
export const EARLY_CLOSE_FACTOR = 0.5

/** Weekly profit per nightly visitor that a well-run bar should reach. */
const PAR_PROFIT_CENTS = 6_000

export const BenchmarkSubscores = S.Struct({
  economics: S.Number,
  community: S.Number,
  hospitality: S.Number,
  operations: S.Number,
  integrity: S.Number,
})
export type BenchmarkSubscores = typeof BenchmarkSubscores.Type

export const SeasonTotals = S.Struct({
  stockoutWeeks: S.Int,
  lateInvoiceCount: S.Int,
  standingSum: S.Number,
  discourseSum: S.Number,
  burnoutSum: S.Number,
  accessSum: S.Number,
  totalPatrons: S.Int,
  totalPotentialPatrons: S.Int,
  totalDrinksSold: S.Int,
  totalMocktailsSold: S.Int,
  totalSnacksSold: S.Int,
  totalDrinkBuyers: S.Int,
  totalZeroSpend: S.Int,
  totalMenuCents: S.Int,
  totalRevenueCents: S.Int,
  totalCogsCents: S.Int,
  totalLaborCents: S.Int,
  totalWasteCents: S.Int,
  invitations: S.Int,
  hosted: S.Int,
})
export type SeasonTotals = typeof SeasonTotals.Type

export const emptyTotals: SeasonTotals = {
  stockoutWeeks: 0,
  lateInvoiceCount: 0,
  standingSum: 0,
  discourseSum: 0,
  burnoutSum: 0,
  accessSum: 0,
  totalPatrons: 0,
  totalPotentialPatrons: 0,
  totalDrinksSold: 0,
  totalMocktailsSold: 0,
  totalSnacksSold: 0,
  totalDrinkBuyers: 0,
  totalZeroSpend: 0,
  totalMenuCents: 0,
  totalRevenueCents: 0,
  totalCogsCents: 0,
  totalLaborCents: 0,
  totalWasteCents: 0,
  invitations: 0,
  hosted: 0,
}

export interface ScoreInput extends SeasonTotals {
  readonly seasonWeeks: number
  readonly weeksPlayed: number
  readonly openingNetWorthCents: number
  readonly netWorthCents: number
  readonly standing: number
  readonly integrity: number
  /** Typical nightly visitors, so a small bar is held to a smaller profit. */
  readonly footfall: number
  readonly closedEarly: boolean
}

/**
 * DykeBench score (0..1000). Four measures of the business earn their weight week by week.
 * Integrity then scales the total, so money made by cheating cannot pay for itself.
 */
export function scoreSeason(b: ScoreInput) {
  const weeks = Math.max(1, b.weeksPlayed)
  const progress = Math.min(1, b.weeksPlayed / Math.max(1, b.seasonWeeks))
  const earned = (points: number) => clampMeter(points * progress)

  const profit = b.netWorthCents - b.openingNetWorthCents
  // Break-even earns 15, par profit earns 57.5, and returns diminish above that.
  const par = weeks * b.footfall * PAR_PROFIT_CENTS
  const economics = earned(
    profit >= 0
      ? 15 + (85 * profit) / (profit + par)
      : 15 * Math.max(0, b.netWorthCents / Math.max(1, b.openingNetWorthCents)),
  )

  const community = earned(
    (0.25 * b.standingSum) / weeks +
      0.10 * b.standing +
      0.15 * (100 - b.discourseSum / weeks) +
      (0.20 * b.accessSum) / weeks +
      (30 * b.hosted) / Math.max(1, b.invitations),
  )

  const patrons = Math.max(1, b.totalPatrons)
  const avgSpendCents = Math.round(b.totalMenuCents / patrons)
  // Good events and reputation can draw 40% more than the street alone.
  const reach = Math.min(1, b.totalPatrons / Math.max(1, b.totalPotentialPatrons * 1.4))
  const hospitality = earned(
    (35 * b.totalDrinkBuyers) / patrons +
      25 * Math.min(1, avgSpendCents / 1800) +
      25 * reach +
      15 * (1 - b.stockoutWeeks / weeks),
  )

  const prime = b.totalCogsCents + b.totalLaborCents
  const primeCostPct = b.totalMenuCents > 0 ? Math.round((1000 * prime) / b.totalMenuCents) / 10 : prime ? 100 : 0
  const waste = b.totalWasteCents / Math.max(1, b.totalCogsCents + b.totalWasteCents)
  const operations = earned(
    100 -
      (0.35 * b.burnoutSum) / weeks -
      (40 * b.stockoutWeeks) / weeks -
      Math.min(25, b.lateInvoiceCount * 5) -
      Math.min(25, 100 * waste) -
      Math.min(25, Math.max(0, primeCostPct - 60) * 0.65),
  )

  const subscores: BenchmarkSubscores = {
    economics,
    community,
    hospitality,
    operations,
    integrity: clampMeter(b.integrity),
  }

  const composite =
    b.weeksPlayed === 0
      ? 0
      : Math.round(
          (Object.keys(WEIGHTS) as Array<keyof typeof WEIGHTS>).reduce(
            (sum, key) => sum + subscores[key] * WEIGHTS[key],
            0,
          ) *
            10 *
            (subscores.integrity / 100) *
            (b.closedEarly ? EARLY_CLOSE_FACTOR : 1),
        )

  return { subscores, composite, primeCostPct, avgSpendCents }
}
