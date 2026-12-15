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
