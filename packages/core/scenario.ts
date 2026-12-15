import { Metadata } from "./metadata.ts"
import { Schema as S } from "effect"

const positive = S.Int.check(S.isGreaterThan(0))
const nonempty = S.String.check(S.isMinLength(1))
export const Budget = S.Struct({
  ticks: positive, actionsPerTick: positive, tokens: S.optional(positive), wallMs: S.optional(positive),
})
export const SeedEvent = S.Struct({
  aggregate: nonempty, id: nonempty, event: S.Json, at: S.optional(S.Int),
})
export const Profile = S.Struct({
  model: S.NonEmptyString, version: S.NonEmptyString, prompt: S.String, settings: S.Json,
})
export type Profile = typeof Profile.Type
export const ScenarioData = S.Struct({
  metadata: S.optionalKey(Metadata),
  name: nonempty, version: nonempty, seed: S.Int, brief: S.String, config: S.Json,
  given: S.Array(SeedEvent), budget: Budget,
  oracles: S.optionalKey(S.Record(nonempty, Profile)),
})
export type ScenarioData = typeof ScenarioData.Type
export type Budget = typeof Budget.Type
export type SeedEvent = typeof SeedEvent.Type

export function json(value: unknown): S.Json {
  return JSON.parse(JSON.stringify(value, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("Non-finite number in episode data")
    return v
  }))
}

/** Stable equality across file encodings, independent of object property order. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : v)
}

export function frozen<A>(value: A): A {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) frozen(child)
    Object.freeze(value)
  }
  return value
}

/** Remove common transport credentials from provider telemetry. */
export function publicPayload(value: unknown): S.Json {
  return JSON.parse(JSON.stringify(value, (key, item) =>
    /^(?:authorization|headers|api[-_]?key|token|password|cookie|secret|access[-_]?token)$/i.test(key)
      ? undefined : item))
}

// A structural boundary keeps the portable scenario API independent of hosts and file IO.
interface Source {
  readonly episode: {
    schema: number, id: string, world: string, version: string, scenario: ScenarioData, ticks: number, status: string
    turns: readonly { tick: number, durationMs: number, settleMs: number, boundary: string }[]
  }
  readonly snapshots: readonly { tick: number, eventCount: number }[]
  readonly trace: readonly { tick: number, usage?: { bucket: string, input?: number, output?: number } }[]
}

export function fromRun(source: Source, { at: { tick } }: { at: { tick: number } }) {
  const { episode: e, snapshots } = source
  if (e.schema !== 1) throw new Error("Unsupported parent schema")
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(e.id) || typeof e.id !== "string") throw new Error("Invalid parent ID")
  const data = S.decodeUnknownSync(ScenarioData, { onExcessProperty: "error" })(json(e.scenario))
  const { ticks, tokens, wallMs } = data.budget
  if (!Number.isSafeInteger(tick) || tick < 0 || tick >= ticks || tick > e.ticks ||
      !Number.isSafeInteger(e.ticks) || e.ticks > ticks || (tick === e.ticks && e.status === "completed")) {
    throw new Error("Choose a settled cut before the terminal tick")
  }
  let spentMs = 0, spentTokens = 0
  for (let i = 0; i <= tick; i++) {
    const point = snapshots[i]
    if (point?.tick !== i || !Number.isSafeInteger(point.eventCount) || point.eventCount < 1) {
      throw new Error("Missing settled snapshot for tick " + i)
    }
    if (!i) continue
    const turn = e.turns[i - 1]
    if (turn?.tick !== i || !["implicit","explicit","action-limit"].includes(turn.boundary) ||
        ![turn.durationMs, turn.settleMs].every(ms => Number.isFinite(ms) && ms >= 0)) {
      throw new Error("Missing settled turn " + i)
    }
    spentMs += turn.durationMs + turn.settleMs
  }
  for (const row of source.trace) {
    const usage = row.usage
    if (row.tick > tick || usage?.bucket !== "actor") continue
    for (const n of [usage.input, usage.output]) {
      if (n == null) continue
      if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid prefix usage")
      spentTokens += n
    }
  }
  const remaining = { ticks: ticks - tick, ...tokens !== undefined && { tokens: tokens - spentTokens },
    ...wallMs !== undefined && { wallMs: wallMs - Math.ceil(spentMs) } }
  if ((remaining.tokens ?? 1) < 1 || (remaining.wallMs ?? 1) < 1) throw new Error("No remaining budget at cut")
  return frozen({ parent: e.id, world: e.world, version: e.version, data, at: { tick }, remaining })
}
