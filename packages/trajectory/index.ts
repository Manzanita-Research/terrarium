import type { Schema as S } from "effect"
import { forkOrigin } from "../runner/lineage.ts"
import type { Bundle, ForkOrigin, SeatTurn, Snapshot, Trace } from "../runner/types.ts"

export type Field =
  | { available: true, value: S.Json }
  | { available: false, reason: "absent" | "unsettled" | "unrecorded" | "interrupted" }

export interface Header {
  type: "episode"
  format: "terrarium.trajectory"
  version: 1
  id: string
  world: string
  worldVersion: string
  scenario: string
  scenarioVersion: string
  epoch: number
  role: string
  brief: string
  /** Nearest parent first. The specified tick is included in each cut. */
  lineage: ForkOrigin[]
  objective: { name: string, higherIsBetter: boolean } | null
  initialScore: number | null
}

export interface Call {
  index: number
  /** Calls from one recorded model response share a local decision number. */
  decision: number | null
  kind: "read" | "command"
  operation: string
  commandId?: string
  input: Field
  outcome: string
  output: Field
}
export interface Round {
  type: "turn"
  tick: number
  inherited: boolean
  actor: string | null
  boundary: SeatTurn["boundary"] | "unknown"
  opening: Field
  calls: Call[]
  /** A gap means the actor's entire action sequence cannot be recovered. */
  gaps: ("turn" | "attempts" | "journal")[]
  settled: boolean
  close: Field
  score: number | null
  reward: number | null
}
export interface End {
  type: "end"
  status: Exclude<Bundle["episode"]["status"], "suspended">
  reason: string
  turns: number
  settledTicks: number
  calls: number
  /** Unfinished turns never contribute reward. A later seat may not have begun. */
  tail: "unsettled" | "not-reached" | null
  finalScore: number | null
  totalReward: number | null
}
export type RecordLine = Header | Round | End

const field = (value: S.Json | undefined): Field =>
  value === undefined ? { available: false, reason: "unrecorded" } : { available: true, value }
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null

/** Only registered roles. A trace row is never sufficient authority to create a seat. */
export function roles(bundle: Bundle): string[] {
  const e = bundle.episode
  if (e.turnMode !== "simultaneous") return [e.role]
  const result = new Set([e.role])
  for (const s of bundle.snapshots) for (const role of Object.keys(s.byRole ?? {})) result.add(role)
  for (const t of e.turns) for (const seat of t.seats ?? []) result.add(seat.role)
  // A setup failure may predate the first observation. Config is actor
  // supplied and cannot establish which roles a world registered.
  for (const g of e.graders) if (g.role) result.add(g.role)
  return [...result].sort()
}

function group<A extends {tick: number}>(rows: A[]) {
  const ticks = new Map<number, A[]>()
  for (const row of rows) {
    const bucket = ticks.get(row.tick)
    if (bucket) bucket.push(row)
    else ticks.set(row.tick, [row])
  }
  return ticks
}

/** Project a verified recording without importing the world, its providers or the runner. */
export function* trajectory(bundle: Bundle, role: string): Generator<RecordLine> {
  const {episode: e, snapshots, trace, inputs} = bundle
  if (e.schema !== 1 || e.status === "suspended") throw Error("Expected a finished schema 1 bundle")
  if (!roles(bundle).includes(role)) throw Error("Unknown role " + role)
  const multi = e.turnMode === "simultaneous"
  const grader = e.graders.find(g => g.kind === "score" && (g.role === role || (!multi && g.role === undefined)))
  const scores = new Map(snapshots.map(s => [s.tick, s]))
  const score = (tick: number) => grader ? finite(scores.get(tick)?.scores[grader.name]) : null
  const visible = (s?: Snapshot) => multi
    ? s?.byRole && Object.hasOwn(s.byRole, role) ? s.byRole[role] : undefined
    : s?.visible
  const lineage = e.parent ? [e.parent, ...e.parent.ancestors ?? []].map(forkOrigin) : []
  yield {
    type: "episode", format: "terrarium.trajectory", version: 1, id: e.id,
    world: e.world, worldVersion: e.version, scenario: e.scenario.name, scenarioVersion: e.scenario.version,
    epoch: e.epoch, role, brief: e.scenario.brief, lineage,
    objective: grader ? {name: grader.name, higherIsBetter: grader.higherIsBetter} : null, initialScore: score(0),
  }
  const turns = group(e.turns)
  const attempts = group(trace.filter(t => t.role === role && (t.kind === "read" || t.kind === "action")))
  const journal = group(inputs.filter(i => i.source === "actor" && i.role === role))
  const decisions = new Map<number, number>()
  let count = 0
  function project(t: Trace): Call {
    const parent = t.parentStep && trace[t.parentStep - 1]
    let decision = null
    if (parent && parent.kind === "model" && parent.role === role && parent.tick === t.tick) {
      if (!decisions.has(parent.step)) decisions.set(parent.step, decisions.size + 1)
      decision = decisions.get(parent.step)!
    }
    return {
      index: ++count, decision, kind: t.kind === "read" ? "read" : "command", operation: t.operation,
      ...t.kind === "action" && t.commandId !== undefined && {commandId: t.commandId},
      input: field(t.input), outcome: t.outcome,
      output: t.outcome === "interrupted" || t.outcome === "pending"
        ? {available: false, reason: "interrupted"} : field(t.output),
    }
  }
  const last = e.ticks + 1
  const reached = turns.get(last)?.some(t => multi ? t.seats?.some(s => s.role === role) : t.role === role)
  const partial = reached || attempts.has(last) || journal.has(last)
  const tail = partial ? "unsettled" : multi && turns.has(last) ? "not-reached" : null
  const length = partial ? last : e.ticks
  let total: number | null = score(0) === null ? null : 0
  for (let tick = 1; tick <= length; tick++) {
    const rows = turns.get(tick)
    const seats = rows?.flatMap(t => multi ? (t.seats ?? []).filter(s => s.role === role) : t.role === role ? [t] : [])
    if (seats && seats.length > 1) throw Error("Ambiguous seat turn at tick " + tick)
    const seat = seats?.[0]
    const boundary = seat?.boundary ?? "unknown"
    const absent = boundary === "absent"
    const settled = tick <= e.ticks
    const prior = score(tick - 1), current = settled ? score(tick) : null
    const reward = prior === null || current === null ? null :
      finite(grader?.higherIsBetter ? current - prior : prior - current)
    if (settled) total = total === null || reward === null ? null : finite(total + reward)
    const calls = (attempts.get(tick) ?? []).map(project)
    const accepted = calls.filter(c => c.kind === "command" && c.outcome === "accepted")
    const writes = journal.get(tick) ?? []
    const gaps: Round["gaps"] = []
    if (!seat) gaps.push("turn")
    // Attempts made after EndTurn or exhaustion are logged without being charged.
    const charged = calls.filter(c => {
      const error = c.output.available && c.output.value
      return !(c.outcome === "SeatError" && error && typeof error === "object" && "reason" in error &&
        (error.reason === "Turn has ended" || error.reason === "Action budget exhausted"))
    }).length + Number(boundary === "implicit")
    if (seat && charged !== seat.actions) gaps.push("attempts")
    if (writes.length !== accepted.length || writes.some((w,i) =>
      accepted[i].commandId !== w.commandId || accepted[i].operation !== w.command)) gaps.push("journal")
    const opening = multi
      ? seat && "opening" in seat ? seat.opening?.visible : undefined
      : seat ? visible(scores.get(tick - 1)) : undefined
    yield {
      type: "turn", tick, inherited: tick <= (e.parent?.tick ?? 0), actor: seat?.actor || null, boundary,
      opening: absent ? {available:false, reason:"absent"} : field(opening), calls, gaps, settled,
      close: !settled ? {available:false, reason:"unsettled"} :
        absent ? {available:false, reason:"absent"} : field(visible(scores.get(tick))),
      score: current, reward,
    }
  }
  yield {type: "end", status: e.status, reason: e.reason, turns: length, settledTicks: e.ticks,
    calls: count, tail, finalScore: score(e.ticks), totalReward: total}
}

export function ndjson(bundle: Bundle, role: string): string {
  return Array.from(trajectory(bundle, role), line => JSON.stringify(line) + "\n").join("")
}
