import type { Bundle, Scores } from "../runner/types.ts"
import { distribution } from "../runner/metrics.ts"
import type { Entry } from "../store/index.ts"

export type Spend = { calls: number, tokens: number | null, usd: number | null, estimated: boolean }
export interface Run {
  id: string
  status: Bundle["episode"]["status"] | Exclude<Entry["status"], "ready">
  error?: string
  world?: string
  version?: string
  scenario?: string
  scenarioKey?: string
  scenarioVersion?: string
  actor?: string
  actorKey?: string
  role?: string
  type?: string
  parent?: string
  cut?: number
  seed?: number
  epoch?: number
  reason?: string
  ticks?: number
  budget?: number
  durationMs?: number
  rejections?: number
  grades?: Bundle["episode"]["graders"]
  scores?: Scores
  agent?: Spend
  worldSpend?: Spend
}
export const ready = (r: Run) => !["corrupt", "unsupported", "incomplete"].includes(r.status)
export const unique = <T>(list: readonly (T | undefined)[]) => [...new Set(list.filter(x => x !== undefined))]
export const catalog = (rows: readonly Run[]) => ({
  worlds: unique(rows.map(r => r.world)).sort(),
  scenarios: unique(rows.map(r => r.scenarioKey)).sort(),
  actors: unique(rows.map(r => r.actorKey)).sort(),
  statuses: unique(rows.map(r => r.status)).sort(),
  reasons: unique(rows.map(r => r.reason)).sort(),
  parents: unique(rows.map(r => r.parent)).sort(),
  seeds: unique(rows.map(r => r.seed)).sort((a,b) => a-b),
  grades: [...new Map(rows.flatMap(r => r.grades ?? []).map(g => [g.name, g])).values()],
})

export const runOrder = (a: Run, b: Run) =>
  Number(!!a.parent) - Number(!!b.parent) || (a.seed ?? 0) - (b.seed ?? 0) || (a.epoch ?? 0) - (b.epoch ?? 0) ||
  a.id.localeCompare(b.id)
const key = (r: Run) => JSON.stringify([r.seed, r.epoch])

export function summarize(rows: readonly Run[], grade: string, expected: readonly Run[]) {
  const trials = rows.filter(r => r.status === "completed" && typeof r.scores?.[grade] !== "undefined")
  const values = trials.map(r => Number(r.scores![grade]))
  const spent = (pick: (r: Run) => Spend | undefined) => {
    const costs = rows.map(pick)
    return costs.length && costs.every(s => s?.usd != null)
      ? costs.reduce((sum, s) => sum + s!.usd!, 0) : null
  }
  const known = new Set(rows.map(key))
  const absent = new Set(expected.filter(r => !known.has(key(r))).map(key))
  return {
    values, ...distribution(values), seeds: unique(rows.map(r => r.seed)).sort((a,b) => a-b),
    epochs: unique(rows.map(r => r.epoch)).sort((a,b) => a-b),
    failed: rows.filter(r => r.status === "failed").length,
    limited: rows.filter(r => r.status === "limited").length,
    incomplete: rows.filter(r => r.status === "incomplete" || r.status === "abandoned").length,
    missing: absent.size,
    bankrupt: rows.filter(r => r.reason === "bankrupt").length,
    durationMs: rows.some(r => r.durationMs == null) ? undefined : rows.reduce((n,r) => n + r.durationMs!, 0),
    actor: spent(r => r.agent), world: spent(r => r.worldSpend),
    tokens: rows.every(r => r.agent?.tokens != null) ? rows.reduce((n,r) => n + r.agent!.tokens!, 0) : null,
  }
}

export function selectRuns(rows: readonly Run[], params: URLSearchParams, grade: string) {
  const filters = ["actorKey", "scenarioKey", "seed", "status", "reason", "parent"] as const
  const search = params.get("q")?.toLowerCase().trim()
  const sort = params.get("sort")
  const order = params.get("dir") === "desc" ? -1 : 1
  function value(r: Run) {
    switch (sort) {
      case "grade": return r.scores?.[grade] == null ? undefined : Number(r.scores[grade])
      case "tokens": return r.agent?.tokens
      case "cost": return r.agent?.usd
      case "worldSpend": return r.worldSpend?.usd
      case "seed": case "epoch": case "reason": case "status": case "actor": case "world": case "scenario":
      case "ticks": case "durationMs": case "parent": return r[sort]
      default: return undefined
    }
  }
  return rows.filter(r => filters.every(k => !params.get(k) || String(r[k]) === params.get(k)) &&
    (!search || [r.id, r.scenario, r.actor, r.status, r.reason, r.parent, r.world].join(" ").toLowerCase().includes(search)) &&
    (!params.get("minScore") || (r.scores?.[grade] != null && Number(r.scores[grade]) >= Number(params.get("minScore")))) &&
    (!params.get("minTicks") || (r.ticks != null && r.ticks >= Number(params.get("minTicks")))) &&
    (!params.get("minTokens") || (r.agent?.tokens != null && r.agent.tokens >= Number(params.get("minTokens"))))
  ).sort((a, b) => {
    const av = value(a), bv = value(b)
    if (av == null || bv == null) return Number(av == null) - Number(bv == null) || runOrder(a,b)
    const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv))
    return cmp * order || runOrder(a, b)
  })
}
