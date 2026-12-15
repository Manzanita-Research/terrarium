import type { Bundle, Provenance, Trace, Usage } from "./types.ts"

export interface Price { input: number, output: number, cached?: number }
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
  return ((u.input - cache) * rate.input + cache * (rate.cached ?? rate.input) + u.output * rate.output) / 1e6
}

export function usage(rows: readonly Trace[], bucket: Usage["bucket"], prices?: Prices) {
  const calls = rows.filter(r => r.usage?.bucket === bucket && !r.inherited && r.outcome !== "playback").map(r => r.usage!)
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
      cached: sum(u => u.cached), reasoning: sum(u => u.reasoning),
      usd: sum(u => dollars(u, prices)), reportedUsd: sum(u => u.reportedUsd),
      tokenSources: [...sources], costSources: [...costSources], priceVersion: prices?.version,
    }
  }
  return { ...total(calls), byModel: Object.fromEntries([...byModel].map(([name, group]) => [name, total(group)])) }
}

export const isAttempt = (r: Trace) => r.kind === "action" || r.kind === "read"
export const isRejection = (r: Trace) => isAttempt(r) && !["accepted", "duplicate", "pending", "interrupted"].includes(r.outcome)
export function metrics(bundle: Bundle, prices?: Prices) {
  const attempts = bundle.trace.filter(isAttempt)
  return {
    durationMs: bundle.episode.durationMs, turns: bundle.episode.turns.length, attempts: attempts.length,
    commands: attempts.filter(t => t.kind === "action").length,
    rejections: attempts.filter(isRejection).length,
    duplicates: attempts.filter(t => t.outcome === "duplicate").length,
    callMs: distribution(attempts.map(t => t.durationMs)),
    thinkMs: distribution(bundle.trace.filter(t => t.kind === "model").map(t => t.durationMs)),
    actor: usage(bundle.trace, "actor", prices), world: usage(bundle.trace, "world", prices),
  }
}
