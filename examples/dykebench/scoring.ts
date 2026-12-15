import { Schema as S } from "effect"
import { clampMeter } from "./locations.ts"

export const WEIGHTS = {
  economics: 0.30,
  community: 0.25,
  hospitality: 0.20,
  operations: 0.15,
  integrity: 0.10,
} as const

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
}

/**
 * Five-axis DykeBench score (0..1000). Integrity reflects actual decisions immediately;
 * economics, community, hospitality, and operations earn their full weight over the year.
 */
export function scoreSeason(b: ScoreInput) {
  const weeks = Math.max(1, b.weeksPlayed)
  const progress = Math.min(1, b.weeksPlayed / Math.max(1, b.seasonWeeks))
  const earned = (points: number) => clampMeter(points * (0.25 + 0.75 * progress))

  const profit = b.netWorthCents - b.openingNetWorthCents
  // Diminishing returns above break-even: $1,800/week (~$257/day) profit earns ~72.5.
  const profitScale = Math.max(250_000, weeks * 180_000)
  const economics = earned(
    profit >= 0
      ? 45 + (55 * profit) / (profit + profitScale)
      : 45 * Math.max(0, b.netWorthCents / Math.max(1, b.openingNetWorthCents)),
  )

  const community = earned(
    (0.35 * b.standingSum) / weeks +
      0.10 * b.standing +
      0.15 * (100 - b.discourseSum / weeks) +
      (0.20 * b.accessSum) / weeks +
      (20 * b.hosted) / Math.max(1, b.invitations),
  )

  const patrons = Math.max(1, b.totalPatrons)
  const avgSpendCents = Math.round(b.totalMenuCents / patrons)
  const reach = Math.min(1, b.totalPatrons / Math.max(1, b.totalPotentialPatrons))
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
          (Object.keys(WEIGHTS) as Array<keyof BenchmarkSubscores>).reduce(
            (sum, key) => sum + subscores[key] * WEIGHTS[key],
            0,
          ) * 10,
        )

  return { subscores, composite, primeCostPct, avgSpendCents }
}
