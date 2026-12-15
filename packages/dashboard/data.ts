import type { Bundle, Scores } from "../runner/types.ts"
import { distribution } from "../runner/metrics.ts"
import type { Entry } from "../store/index.ts"

export type Spend = { calls: number | null, tokens: number | null, usd: number | null, estimated: boolean }
export interface Run {
  id: string
  status: Bundle["episode"]["status"] | Exclude<Entry["status"], "ready">
  error?: string
  world?: string
  unitMs?: number
  version?: string
  scenario?: string
  scenarioKey?: string
  scenarioVersion?: string
  actor?: string
  actorKey?: string
  role?: string
  type?: string
  worldMetadata?: Bundle["episode"]["worldMetadata"]
  scenarioMetadata?: Bundle["episode"]["scenario"]["metadata"]
  actorMetadata?: Bundle["episode"]["actorMetadata"]
  runtime?: {model?:string, provider?:string, effort?:string, temperature?:number, tokens?:number, context?:number, version?:string}
  actionsPerTick?: number
  choices?: {id:string,label:string}[]
  providers?: {id:string,label:string}[]
  parent?: string
  cut?: number
  seedPolicy?: "keep" | "reseed"
  seed?: number
  epoch?: number
  reason?: string
  ticks?: number
  budget?: number
  durationMs?: number
  rejections?: number
  actions?: number
  attempts?: number
  medianLatency?: number | null
  medianTurn?: number | null
  reportedUsd?: number | null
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
  function total(pick:(r:Run)=>number | null | undefined) {
    const known = rows.map(pick).filter(v=>v!=null)
    return { sum:known.length ? known.reduce((a,v)=>a+v,0) : null, missing:rows.length-known.length }
  }
  const costs = { actor:total(r=>r.agent?.usd), world:total(r=>r.worldSpend?.usd), time:total(r=>r.durationMs) }
  const known = new Set(rows.map(key))
  const absent = new Set(expected.filter(r => !known.has(key(r))).map(key))
  return {
    values, ...distribution(values), seeds: unique(rows.map(r => r.seed)).sort((a,b) => a-b),
    epochs: unique(rows.map(r => r.epoch)).sort((a,b) => a-b),
    failed: rows.filter(r => r.status === "failed").length,
    limited: rows.filter(r => r.status === "limited").length,
    incomplete: rows.filter(r => r.status === "incomplete" || r.status === "abandoned").length,
    missing: absent.size,
    outcomes: Object.groupBy(trials, r=>r.reason??"completed"),
    costs,
    durationMs: costs.time.missing ? undefined : costs.time.sum,
    actor: costs.actor.missing ? null : costs.actor.sum, world: costs.world.missing ? null : costs.world.sum,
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
    (!search || [r.id, r.scenario, r.actor, r.scenarioMetadata?.label, r.actorMetadata?.label, r.runtime?.model,
      r.runtime?.effort, ...Object.values(r.scenarioMetadata?.parameters??{}), ...Object.values(r.actorMetadata?.parameters??{}), r.status, r.reason, r.parent, r.world].join(" ").toLowerCase().includes(search)) &&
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
