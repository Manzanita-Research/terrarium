import type { Bundle, Provenance, Trace, Usage } from "./types.ts"

export interface Price { input: number, output: number, cached?: number, cacheWrite?: number }
export interface Prices { version: string, usdPerMillion: Readonly<Record<string, Price>> }

export function distribution(values: readonly number[]) {
  if (!values.every(Number.isFinite)) throw new Error("Expected finite scores")
  const sorted = values.toSorted((a, b) => a - b)
  const n = values.length
  if (n === 0) return { n, mean: null, min: null, median: null, max: null, stderr: null }
  const mean = values.reduce((a, b) => a + b, 0) / n
  const squared = values.reduce((acc, x) => acc + (x - mean) ** 2, 0)
  return {
    n, mean, min: sorted[0], median: (sorted[Math.floor(n / 2)] + sorted[Math.floor((n - 1) / 2)]) / 2,
    max: sorted[n - 1], stderr: n === 1 ? null : Math.sqrt(squared / (n * (n - 1))),
  }
}

function dollars(u: Usage, prices?: Prices): number | null {
  const table = prices?.usdPerMillion
  const rate = table && Object.hasOwn(table, u.model) ? table[u.model] : undefined
  if (!rate || u.input == null || u.output == null) return u.reportedUsd ?? null
  const cache = Math.min(u.input, u.cached ?? 0)
  const writes = Math.min(u.input - cache, u.cacheWrite ?? 0)
  return ((u.input - cache - writes) * rate.input + cache * (rate.cached ?? rate.input) +
    writes * (rate.cacheWrite ?? rate.input) + u.output * rate.output) / 1e6
}

export function usage(rows: readonly Trace[], bucket: Usage["bucket"], prices?: Prices) {
  const calls = rows.filter(r => r.usage?.bucket === bucket && !r.inherited && r.outcome !== "playback").map(r => r.usage!)
  return totals(calls,prices)
}

function totals(calls: Usage[], prices?: Prices) {
  const byModel = new Map<string, Usage[]>()
  for (const c of calls) {
    const group = byModel.get(c.model) ?? []
    group.push(c)
    byModel.set(c.model, group)
  }
  function total(records: Usage[]) {
    const sum = (read: (u: Usage) => number | null | undefined) =>
      records.some(x => read(x) == null) ? null : records.reduce((acc, x) => acc + read(x)!, 0)
    const sources = new Set<Provenance>(records.map(u => u.source))
    const costSources = new Set(records.map(u =>
      prices && Object.hasOwn(prices.usdPerMillion, u.model) && u.input != null && u.output != null
        ? "estimated" : u.reportedUsd != null ? "reported" : "unknown"))
    return {
      calls: records.length, input: sum(u => u.input), output: sum(u => u.output),
      cached: sum(u => u.cached), cacheWrite: sum(u => u.cacheWrite), reasoning: sum(u => u.reasoning),
      usd: sum(u => dollars(u, prices)), reportedUsd: sum(u => u.reportedUsd),
      tokenSources: [...sources], costSources: [...costSources], priceVersion: prices?.version,
    }
  }
  return { ...total(calls), byModel: Object.fromEntries([...byModel].map(([name, group]) => [name, total(group)])) }
}

export const isAttempt = (r: Trace) => r.kind === "action" || r.kind === "read"
export const isRejection = (r: Trace) => isAttempt(r) && !["accepted", "duplicate", "pending", "interrupted"].includes(r.outcome)
function actorSpend(bundle: Bundle, prices?: Prices) {
  const h=bundle.episode.harness
  const reports=bundle.episode.byRoleHarness
  if(reports && Object.keys(reports).length) {
    const measured=bundle.trace.filter(t=>!Object.hasOwn(reports,t.role) && !t.inherited &&
      t.usage?.bucket==="actor" && t.outcome!=="playback").map(t=>t.usage!)
    let count=measured.length,known=true
    for(const [role,report] of Object.entries(reports)) {
      const seat=bundle.trace.filter(t=>t.role===role && !t.inherited && t.usage?.bucket==="actor" &&
        t.outcome!=="playback").map(t=>t.usage!)
      const items=report.usage?.length?report.usage:seat
      measured.push(...items)
      count+=report.calls??seat.length
      if(report.calls===undefined && !seat.length) known=false
    }
    const data=totals(measured,prices)
    return {...data,calls:count,callsKnown:known,...!known&&{input:null,output:null,usd:null,reportedUsd:null}}
  }
  const rows=usage(bundle.trace,"actor",prices)
  if (!h) return { ...rows, callsKnown:true }
  // Claude's result is cumulative. Per-message snapshots can be partial, so
  // never sum both sources or overwrite the reported dollar figure on repricing.
  const data=h.usage?.length ? totals(h.usage,prices) : rows
  const known=!!(h.usage?.length || rows.calls)
  const calls=h.calls??rows.calls
  if(h.usage?.length) for(const [model,total] of Object.entries(data.byModel)) {
    const count=bundle.trace.filter(t=>!t.inherited && t.kind==="model" && (t.usage?.model??t.operation)===model).length
    total.calls=count || (h.usage.length===1?calls:0)
  }
  const reportedUsd=h.totalUsd??data.reportedUsd
  return {
    ...data,calls,callsKnown:h.calls!==undefined || rows.calls>0,
    input:known?data.input:null,output:known?data.output:null,
    cached:known?data.cached:null,cacheWrite:known?data.cacheWrite:null,reasoning:known?data.reasoning:null,
    reportedUsd:known||h.totalUsd!=null?reportedUsd:null,
    usd:known ? data.costSources.includes("estimated") ? data.usd : reportedUsd??data.usd : h.totalUsd??null,
    costSources:known ? data.costSources : h.totalUsd!=null ? ["reported" as const]:["unknown" as const],
    tokenSources:known ? data.tokenSources : ["unknown" as const],
  }
}

export function metrics(bundle: Bundle, prices?: Prices) {
  const attempts = bundle.trace.filter(isAttempt)
  const times = new Map(bundle.episode.turns.map(t=>[t.tick,t.startMs]))
  const gaps = attempts.filter(t=>!t.inherited).map(t=>{
    const ms = Math.max(0,t.startMs-(times.get(t.tick)??t.startMs))
    times.set(t.tick,t.startMs+t.durationMs)
    return ms
  })
  return {
    durationMs: bundle.episode.durationMs, turns: bundle.episode.turns.length, attempts: attempts.length,
    actionsUsed: bundle.episode.turns.reduce((total,t)=>total+t.actions,0),
    commands: attempts.filter(t => t.kind === "action").length,
    rejections: attempts.filter(isRejection).length,
    duplicates: attempts.filter(t => t.outcome === "duplicate").length,
    callMs: distribution(attempts.map(t => t.durationMs)),
    thinkMs: distribution(bundle.trace.filter(t => t.kind === "model" && !t.inherited && t.timing!=="unknown").map(t => t.durationMs)),
    betweenCallsMs: distribution(gaps),
    turnMs: distribution(bundle.episode.turns.filter(t=>t.tick>(bundle.episode.parent?.tick??0) &&
      t.boundary!=="partial").map(t=>t.durationMs)),
    actor: actorSpend(bundle, prices), world: usage(bundle.trace, "world", prices),
  }
}
