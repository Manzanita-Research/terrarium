import { publicMetadata, worldMetadata } from "../core/metadata.ts"
import { isDeepStrictEqual } from "node:util"
import type { Bundle } from "../runner/types.ts"

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

export class Unsupported extends Error {}

export function schema(value: unknown) {
  check(Number.isSafeInteger(value), "Missing or malformed schema")
  if (value !== 1) throw new Unsupported("Unsupported schema " + value)
}

const object = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v)
const strings = (...values: unknown[]) => values.every(v => typeof v === "string")
const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const scores = (v: Bundle["scores"]["final"]) =>
  object(v) && Object.values(v).every(x => typeof x === "boolean" || Number.isFinite(x))

export function metadata(e: Bundle["episode"], id: string) {
  schema(e?.schema)
  check(e.status!=="suspended","Finish a durable episode before publishing it")
  const s = e.scenario
  if (e.worldMetadata !== undefined) worldMetadata(e.worldMetadata)
  if (e.actorMetadata !== undefined) publicMetadata(e.actorMetadata)
  if (s?.metadata !== undefined) publicMetadata(s.metadata)
  check(e.id === id && strings(e.world, e.version, e.actor, e.role, e.reason) &&
    ["completed", "limited", "abandoned", "failed"].includes(e.status) &&
    count(e.ticks) && Number.isFinite(e.durationMs) && e.durationMs >= 0 &&
    Array.isArray(e.graders) && e.graders.every(g => strings(g.name, g.kind) && typeof g.higherIsBetter === "boolean"),
    "Invalid episode metadata or id")
  check(object(s) && strings(s.name, s.version, s.brief) && Number.isSafeInteger(s.seed) &&
    "config" in s && Array.isArray(s.given) && count(s.budget?.ticks) && count(s.budget.actionsPerTick),
    "Invalid scenario")
}

// Inspect records in place. In particular, don't project trace variants onto Attempt.
export function validate(bundle: Bundle) {
  const { episode, inputs, events, trace, snapshots, scores: result } = bundle
  const complete = episode.status === "completed"
  // An interrupted turn can leave records beyond the last settled snapshot.
  const last = episode.ticks + (complete ? 0 : 1)
  for (const [name, rows] of Object.entries({ inputs, events, trace })) {
    check(Array.isArray(rows), "Invalid " + name)
    let previous = 0
    for (const { tick } of rows) {
      check(count(tick) && tick >= previous && tick <= last, "Invalid tick order in " + name)
      previous = tick
    }
  }

  const ids = new Map<string, number>()
  for (const [index, row] of inputs.entries()) {
    check(strings(row.command, row.commandId) && "input" in row && !ids.has(row.commandId) &&
      ["actor", "implicit", "phase", "control", "scheduled", "oracle"].includes(row.source),
      "Invalid or duplicate input")
    ids.set(row.commandId, index)
  }
  const streams = new Map<string, number>()
  for (const { envelope: e, event } of events) {
    check(event !== undefined && strings(e.id, e.stream, e.commandId, e.correlationId) &&
      Number.isFinite(e.at) && e.seq === (streams.get(e.stream) ?? 0) + 1, "Invalid event or stream order")
    streams.set(e.stream, e.seq)
  }
  let lastAction = -1
  for (const [i, t] of trace.entries()) {
    check(t.step === i + 1 && strings(t.operation, t.role, t.actor, t.outcome), "Invalid trace step " + (i + 1))
    if ("kind" in t && (t.kind === "read" || t.kind === "action" || t.kind === "system")) {
      check(count(t.turn) && "input" in t && "output" in t && Number.isFinite(t.startMs) &&
        Number.isFinite(t.durationMs) && count(t.eventStart) && count(t.eventCount) &&
        t.eventStart <= t.eventCount && t.eventCount <= events.length, "Invalid attempt at step " + t.step)
      if (t.kind === "read" && t.outcome === "accepted") {
        check(t.viewVersion === t.eventCount, "Invalid view version at step " + t.step)
      }
      if (t.kind === "action" && t.outcome === "accepted") {
        const index = t.commandId && ids.get(t.commandId)
        check(typeof index === "number" && index > lastAction && inputs[index].tick === t.tick &&
          inputs[index].command === t.operation, "Missing or unordered input at step " + t.step)
        lastAction = index
      }
    }
  }

  const curve = result?.curve
  const beforeFirst = !complete && episode.ticks === 0 && snapshots.length === 0
  check(Array.isArray(curve) && curve.length === snapshots.length &&
    (beforeFirst || snapshots.length === episode.ticks + 1), "Missing snapshots or score points")
  let previous = 0
  for (const [i, s] of snapshots.entries()) {
    check(s.tick === i && "visible" in s && "grader" in s && count(s.eventCount) &&
      s.eventCount >= previous && s.eventCount <= events.length, "Invalid snapshot " + i)
    check(curve[i].tick === i && scores(s.scores) && isDeepStrictEqual(curve[i].values, s.scores),
      "Invalid scores at tick " + i)
    previous = s.eventCount
  }
  check(scores(result.final) && isDeepStrictEqual(result.final, snapshots.at(-1)?.scores ?? {}), "Invalid final scores")
}
