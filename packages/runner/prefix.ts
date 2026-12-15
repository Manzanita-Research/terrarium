import { createHash } from "node:crypto"
import { Scenario, canonical, json, type World } from "../core/index.ts"
import type { Actor, Bundle, Checkpoint, Parent, RunOptions, SeedChange } from "./types.ts"
import { forkOrigin } from "./lineage.ts"
import { checkEqual, domain } from "./recording.ts"

export interface ForkOptions extends RunOptions {
  world?: World
  at: { tick: number }
  actor: Actor
  reseed?: number
  /** Use the most recent validated checkpoint by default. false forces journal replay. */
  checkpoint?: Checkpoint | false
}

export interface Restore {
  source: Bundle
  link: Parent
  seeds: SeedChange[]
  checkpoint?: Checkpoint
}

export const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex")
export const seedAt = (seed: number, changes: readonly SeedChange[], tick: number) =>
  changes.findLast(c => c.after < tick)?.seed ?? seed

function slice(source: Bundle, tick: number) {
  return {
    inputs: source.inputs.filter(row => row.tick <= tick && row.commandId !== "system/stop"),
    events: source.events.slice(0, source.snapshots[tick].eventCount),
    snapshots: source.snapshots.slice(0, tick + 1),
    curve: source.scores.curve.slice(0, tick + 1),
    trace: source.trace.filter(row => row.tick <= tick),
    turns: source.episode.turns.slice(0, tick),
  }
}

function fingerprint(bundle: Bundle, tick: number) {
  const { scenario, role, world, version, seeds } = bundle.episode
  const { trace, ...rest } = slice(bundle, tick)
  return digest({ scenario, role, world, version, seeds: (seeds ?? []).filter(c => c.after < tick),
    ...rest, trace: trace.map(({ inherited, pendingAtEnd, ...t }) => t) })
}

export function checkpoint(bundle: Bundle, tick: number, pending: unknown): Checkpoint {
  const eventCount = bundle.snapshots[tick].eventCount
  return { version: 1, tick, eventCount, digest: digest([fingerprint(bundle, tick), pending]), pending: json(pending) }
}

function usable(source: Bundle, cp: Checkpoint, cut: number) {
  if (cp.version !== 1 || !Number.isSafeInteger(cp.tick) || cp.tick < 1 || cp.tick > cut ||
      !Array.isArray(cp.pending) || cp.eventCount !== source.snapshots[cp.tick].eventCount) return false
  const known = source.episode.checkpoints?.some(item => item?.tick === cp.tick && item.digest === cp.digest)
  return known && cp.digest === checkpoint(source, cp.tick, cp.pending).digest
}

export function prepare(world: World, source: Bundle, options: ForkOptions) {
  const { at, actor, reseed } = options
  const branch = Scenario.fromRun(source, { at })
  const { tick } = at
  const e = source.episode
  if (branch.world !== world.name || branch.version !== world.version) throw new Error("Fork requires original world version")
  if (e.scenarioDigest && e.scenarioDigest !== digest(branch.data)) throw new Error("Parent scenario changed")
  if (!Object.hasOwn(world.roles, e.role) || (actor.role ?? e.role) !== e.role) throw new Error("Fork requires original role")
  if (!actor.name.trim() || actor.recording || actor.recordedTurns) throw new Error("A replacement actor is required")
  if (options.id === e.id || (options.id !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(options.id))) {
    throw new Error("Use a new child ID")
  }
  if (reseed !== undefined && !Number.isSafeInteger(reseed)) throw new Error("Invalid reseed")
  const plan = Scenario(world, branch.data)
  const { providers, mode, records } = options.oracles ?? {}
  for (const name of Object.keys(branch.data.oracles ?? {})) {
    if (mode === "replay") {
      if (!records) throw new Error("Supply replay records for " + name)
      continue
    }
    const provider = providers && Object.hasOwn(providers, name) ? providers[name] : undefined
    if (typeof provider?.invoke !== "function") throw new Error("Missing provider for " + name)
    if (mode && (mode === "stub") !== (provider.mode === "stub")) throw new Error("Provider mode differs for " + name)
  }
  const changes = e.seeds ?? []
  for (const [i, c] of changes.entries()) if (!Number.isSafeInteger(c.seed) || !Number.isSafeInteger(c.after) ||
      c.after < 0 || c.after > e.ticks || c.after <= (changes[i - 1]?.after ?? -1)) throw new Error("Invalid seed history")
  const seeds = changes.filter(c => c.after < tick)
  const priorSeed = seedAt(plan.data.seed, changes, tick + 1)
  const seed = reseed ?? priorSeed
  if (seedAt(plan.data.seed, seeds, tick + 1) !== seed) seeds.push({ after: tick, seed })
  const prefix = slice(source, tick)
  if (prefix.events.length !== source.snapshots[tick].eventCount || prefix.curve.length !== tick + 1) {
    throw new Error("Missing prefix history")
  }
  const inputs = new Map(prefix.inputs.filter(row => row.source === "actor" || row.source === "implicit")
    .map(row => [row.commandId, row]))
  for (const [i, row] of prefix.trace.entries()) {
    if (row.step !== i + 1 || row.eventCount > prefix.events.length || row.tick < (prefix.trace[i-1]?.tick ?? 0)) {
      throw new Error("Incomplete trace at step " + (i + 1))
    }
    if (row.outcome === "accepted" && (row.kind === "action" || (row.kind === "system" && row.commandId?.startsWith("implicit/")))) {
      const input = inputs.get(row.commandId!)
      if (!input || input.tick !== row.tick || input.command !== row.operation || canonical(input.input) !== canonical(row.input) ||
          (e.turnMode==="simultaneous" && (input.role!==row.role || input.source==="actor" && input.actor!==row.actor))) {
        throw new Error("Parent action disagrees with journal at step " + row.step)
      }
      inputs.delete(input.commandId)
    }
  }
  if (inputs.size) throw new Error("Missing action trace in prefix")
  const link: Parent = { id: e.id, tick, actor: e.actor, priorSeed, seed,
    policy: reseed === undefined ? "keep" : "reseed", worldVersion: e.version, scenarioVersion: e.scenario.version,
    remaining: branch.remaining, prefix: fingerprint(source, tick), restored: "journal" }
  if (e.parent) link.ancestors = [e.parent, ...e.parent.ancestors ?? []].map(forkOrigin)
  const restore: Restore = { source, link, seeds }
  if (options.checkpoint !== false && world.checkpointable) {
    const list = e.checkpoints
    if (list != null && !Array.isArray(list)) link.restored = "fallback"
    const candidate = options.checkpoint ?? (Array.isArray(list) ? list.findLast(c => c?.tick <= tick) : undefined)
    if (candidate && Array.isArray(list) && usable(source, candidate, tick)) {
      link.restored = "checkpoint"
      link.checkpointTick = candidate.tick
      restore.checkpoint = candidate
    } else if (candidate) link.restored = "fallback"
  }
  return { plan, restore }
}

export function oracleOptions(restore: Restore, options: RunOptions) {
  const { source, link: { tick } } = restore
  const rows = source.trace.filter(r => r.tick <= tick && r.kind === "oracle")
  if (options.oracles?.mode === "replay") rows.push(...(options.oracles.records ?? []).filter(r => r.tick > tick))
  return { ...options.oracles, records: rows, replayThrough: tick }
}

/** Only import journals authenticated by a checkpoint whose pending queue also matches. */
export function importPrefix(target: Bundle, source: Bundle, tick: number) {
  const part = slice(source, tick)
  target.inputs.push(...part.inputs)
  target.snapshots.push(...part.snapshots.slice(0, -1))
  target.scores.curve.push(...part.curve.slice(0, -1))
  target.episode.turns.push(...part.turns)
  return part.events
}

export function join(target: Bundle, restore: Restore) {
  const { source, link: { tick, prefix } } = restore
  const original = slice(source, tick)
  checkEqual("events", original.events.map(domain), target.events.map(domain))
  checkEqual("inputs", original.inputs, target.inputs)
  checkEqual("scores", original.curve, target.scores.curve)
  checkEqual("snapshots", original.snapshots, target.snapshots)
  if (fingerprint(source, tick) !== prefix) throw new Error("Fork prefix checksum differs")
  // Keep the parent's actual evidence, including reads, rejected calls and causal step IDs.
  // The replacement actor gets public settled state only, through its original role.
  // Measure before replacing reconstructed attempts with inherited evidence.
  const newCalls = target.trace.filter(t => t.kind === "model" || (t.kind === "oracle" && t.mode !== "replay"))
  if (newCalls.length) throw new Error("Unexpected inference during prefix restoration")
  restore.link.prefixCalls = newCalls.length
  target.trace.length = 0
  for (const { pendingAtEnd, ...row } of original.trace) target.trace.push({ ...row, inherited: true })
  target.episode.turns = original.turns
}
