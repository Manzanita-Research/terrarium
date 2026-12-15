import { descriptions } from "./identities.ts"
import * as D from "@alchemy.run/domain"
import type { ModelClass } from "@alchemy.run/domain/Model"
import * as Memory from "@alchemy.run/domain/InMemory"
import { streamOf } from "@alchemy.run/domain/Aggregate"
import { Cause, Effect, Exit, Layer, Option, References } from "effect"
import { Activity } from "effect/workflow"
import { Advance, Clock, Marker, Schedule, Settle, Settled, Start, Stop, Tick } from "../core/clock.ts"
import { Random, canonical, frozen, json, type World } from "../core/index.ts"
import type { Observation, Operation, PhaseContext, Plan } from "../core/index.ts"
import { invoke, unpack } from "./gateway.ts"
import { actorLog } from "./adapter.ts"
import { oracles, oracleConfig } from "./oracles.ts"
import { roleState, seating, WallLimit } from "./seats.ts"
import { journal } from "./journal.ts"
import { RunFailure, type FailureStage } from "./types.ts"
import type { Actor, Bundle, Input, RunOptions, Scores } from "./types.ts"
import { recorded } from "./recording.ts"
import { checkpoint, digest, importPrefix, join, oracleOptions, prepare, seedAt, type ForkOptions, type Restore } from "./prefix.ts"
export type { ForkOptions } from "./prefix.ts"

const worlds = new WeakMap<Bundle, World>()

interface Segment {
  layer:ReturnType<typeof Memory.make>["layer"]
  control:{drain:Effect.Effect<void>}
  previous?:Bundle
  setTime:(ms:number)=>void
}
/** Drive one settled tick on an existing single-writer Domain host. The host
 * owns the atomic commit of the controller bundle AND the underlying objects.
 * A segment never restarts from the inputs journal. */
export function runSegment(plan:Plan,actor:Actor,id:string,segment:Segment) {
  return Effect.suspend(()=>{
    if(plan.world.turnMode!=="solo" || !plan.world.checkpointable || actor.create || actor.connect ||
      actor.recordedTurns || actor.roster || Object.keys(plan.data.oracles??{}).length) {
      return Effect.fail(new RunFailure("setup",0,undefined,"Segments require a stateless solo script and simulation-clock work"))
    }
    return execute(plan,actor,{id,checkpointEvery:1},undefined,segment)
  })
}

function execute({ world, data }: Plan, actor: Actor, options: RunOptions, restore?: Restore, segment?:Segment) {
  let restoring = !!restore
  const prefix = restore && recorded(restore.source)
  const every = options.checkpointEvery ?? 25
  if (!Number.isSafeInteger(every) || every < 0) throw new Error("Invalid checkpoint interval")
  const seeds = restore?.seeds ?? []
  const previous=segment?.previous
  const start = performance.now()-(previous?.episode.durationMs??0)
  let stage: FailureStage = "setup"
  const definition = world.prepare(data.config)
  const role = restore?.source.episode.role ?? actor.role ?? Object.keys(world.roles)[0]
  const api = world.roles[role]
  if (!api || !Object.hasOwn(world.roles, role)) throw new Error("Unknown role " + role)
  let tick = 0
  const host = segment ?? Memory.make({ manual: true, now: () => world.startMs + tick * world.unitMs })
  const log = journal(world, host.control, () => tick)
  const timeout = options.settleTimeoutMs ?? 5000
  const profile = oracleConfig(data, options.oracles)
  const bundle: Bundle = {
    episode: {
      ...descriptions(world, actor),
      ...world.turnMode==="simultaneous" && {turnMode:"simultaneous" as const},
      schema: 1, id: options.id ?? crypto.randomUUID(), world: world.name, version: world.version,
      unitMs: world.unitMs, scenario: data, scenarioDigest: digest(data),
      ...restore && { parent: restore.link, seeds },
      actor: actor.name, role, epoch: options.epoch ?? 1, turns: [],
      ...profile && { oracleConfig: profile },
      actorConfig: json(actor.config ?? { type: "scripted", name: actor.name }), status: "completed", reason: "tick-limit", ticks: 0, durationMs: 0,
      graders: world.graders.map(({ name, kind, higherIsBetter, role }) => ({ name, kind, higherIsBetter, ...role && {role} })),
    },
    inputs: [], events: log.events, trace: [], snapshots: [], scores: { final: {}, curve: [] },
  }
  if(previous) {
    const old=previous.episode
    if(old.id!==options.id || old.world!==world.name || old.version!==world.version ||
        old.scenarioDigest!==bundle.episode.scenarioDigest || old.actor!==actor.name || old.role!==role ||
        canonical(old.actorConfig)!==canonical(bundle.episode.actorConfig) ||
        old.reason!=="awaiting-next-tick" || old.status!=="suspended" || old.ticks>=data.budget.ticks) {
      throw Error("Segment identity or revision differs")
    }
    tick=old.ticks
    const saved=structuredClone(previous)
    bundle.inputs=saved.inputs
    bundle.episode.turns=saved.episode.turns
    bundle.episode.checkpoints=saved.episode.checkpoints
    bundle.events.push(...saved.events)
    bundle.trace=saved.trace
    bundle.snapshots=saved.snapshots.slice(0,-1)
    bundle.scores.curve=saved.scores.curve.slice(0,-1)
  }
  segment?.setTime(world.startMs + tick * world.unitMs)
  const system = D.Api("Runner", {
    model: world.model, commands: world.model.commands.filter(c => !c.middleware.length).map(c => c.tag),
    views: world.model.views.filter(v => !v.definition.middleware?.length).map(v => v.viewName),
    queries: [], streams: [],
  })
  let client: unknown
  let observation: Effect.Effect<Observation>
  const exchange = oracles(world, bundle, () => tick, start, actor.recordedWorld ? {
    mode: "replay", records: actor.recordedWorld.filter(r => r.tick <= (actor.recordedEnd?.ticks ?? Infinity)),
  } : restore ? oracleOptions(restore, options) : options.oracles ?? {})
  const tokens = data.budget.tokens
  const turns = actorLog(bundle, start, options.responseCache,
    tokens && restore ? tokens - (restore.link.remaining.tokens ?? tokens) : 0)
  const seats = seating(world,bundle,actor,start,turns,log.drain,()=>observation)
  const issued = new Map<string, string>()
  const systemCommand = (op: string) => {
    const cmd = system.commands.find(c => c.tag === op)
    if (!cmd) throw new Error("Unknown or protected system command " + op)
    return cmd
  }
  const issue = (source: Input["source"], commandId: string, command: Operation) => {
    const { name, input } = unpack(command)
    return dispatch({ tick, source, commandId, command: name, input })
  }
  const dispatch = (record: Input) => Effect.gen(function* () {
    const { command: op, input, commandId } = record
    const cmd = systemCommand(op)
    const signature = canonical([op, input])
    if (issued.has(commandId)) {
      if (issued.get(commandId) !== signature) throw new Error("Conflicting system operation " + commandId)
      return
    }
    const at = performance.now()
    const result = yield* Effect.exit(invoke(client, op, input, commandId))
    if (Exit.isFailure(result)) {
      const cause = Cause.squash(result.cause)
      if (!cause || typeof cause !== "object" || !("_tag" in cause) ||
          !cmd.rejects.some(type => cause instanceof type)) return yield* result
      bundle.trace.push({ kind: "system", actor: "runner", role: "system", operation: op,
        tick, turn: tick, step: bundle.trace.length + 1, input, commandId, output: json(cause),
        outcome: String(cause._tag), startMs: at - start, durationMs: performance.now() - at,
        eventStart: log.events.length, eventCount: log.events.length })
    } else {
      bundle.inputs.push(record)
      if(segment) yield* log.drain
    }
    issued.set(commandId, signature)
  })
  const phaseContext = (phase: string): PhaseContext<unknown> => {
    const label = (target: string, op: Operation) =>
      [tick, phase, encodeURIComponent(target), op._tag].join("/")
    return {
      tick, config: definition.config, random: new Random(seedAt(data.seed, seeds, tick)),
      oracleEnabled: name => Object.hasOwn(data.oracles ?? {}, name),
      write: (target, op) => issue("phase", "phase/" + label(target, op), op),
      after(n, target, op) {
        if (!Number.isSafeInteger(n) || n < 1) throw new Error("Delivery delay must be a positive tick count")
        systemCommand(op._tag)
        const key = label(target, op)
        return issue("phase", "phase/schedule/" + key,
          new Schedule({ ...unpack(op), due: tick + n, commandId: "due/" + key }))
      },
    }
  }

  const driver = Tick.toLayer(Effect.gen(function* () {
    const clock = yield* Clock
    const environment = yield* Effect.context<unknown>()
    return Effect.fn(function* ({ key }) {
      const state = yield* clock.get("clock")
      if (state.tick + 1 !== tick || String(tick) !== key) throw new Error("Clock and driver disagree")
      const due = state.pending.filter(d => d.due <= tick).toSorted((a, b) =>
        a.due - b.due || (a.commandId < b.commandId ? -1 : a.commandId > b.commandId ? 1 : 0))
      for (const item of due) {
        yield* Activity.make({
          name: item.commandId,
          execute: dispatch({ tick, source: item.commandId.startsWith("oracle/") ? "oracle" : "scheduled", command: item.name,
            commandId: item.commandId, input: item.input }).pipe(Effect.orDie),
        })
      }
      for (const phase of definition.phases) {
        yield* Activity.make({
          name: "phase/" + phase.name,
          execute: Effect.suspend(() => phase.run(phaseContext(phase.name))).pipe(
            Effect.provide(environment), Effect.orDie),
        })
      }
      yield* Activity.make({ name: "clock", execute:
        issue("control", "system/advance/" + key, new Advance()).pipe(Effect.orDie) })
    })
  }))

  const model = world.model as ModelClass<string, unknown, never>
  const layers = model.layer(Layer.mergeAll(world.handlers, log.layer, driver)).pipe(
    Layer.provideMerge(Layer.mergeAll(host.layer, seats.layer, exchange.layer)),
  )
  const body = Effect.gen(function* () {
    client = yield* system.clientInProcess
    yield* seats.setup
    const saga = yield* Tick
    const done = yield* Settled
    const environment = yield* Effect.context<unknown>()
    observation = world.observe.pipe(Effect.provide(environment), Effect.orDie)
    const clock = yield* Clock
    if (previous) {
      const state=yield* clock.get("clock")
      const cp=previous.episode.checkpoints?.at(-1)
      if(!cp || cp.tick!==tick || cp.digest!==checkpoint(previous,tick,state.pending).digest ||
          canonical(cp.pending)!==canonical(state.pending) || state.tick!==tick) {
        throw Error("Saved Domain clock and controller checkpoint differ")
      }
      yield* log.drain
      seats.restore()
    } else if (restore?.checkpoint) {
      const cp = restore.checkpoint
      tick = cp.tick
      const facts = importPrefix(bundle, restore.source, tick)
      yield* log.restore(facts)
      const state = yield* clock.get("clock")
      if (state.tick !== tick || canonical(state.pending) !== canonical(cp.pending)) throw new Error("Clock differs")
      seats.restore()
      exchange.restore(tick)
    }
    const recovered = previous ?? (restore?.checkpoint ? restore.source : undefined)
    if (recovered) {
      for (const row of bundle.inputs) if (row.source !== "actor" && row.source !== "implicit") {
        issued.set(row.commandId, canonical([row.command, row.input]))
      }
      for (const row of recovered.trace) if (row.tick <= tick && row.kind === "system" && row.commandId) {
        issued.set(row.commandId, canonical([row.operation, row.input]))
      }
    } else {
      yield* log.seed(data.given)
      yield* issue("control", "system/start", new Start({
        scenario: data.name, seed: data.seed, ticks: data.budget.ticks, actionsPerTick: data.budget.actionsPerTick,
      }))
      yield* log.drain
    }

    const measure = Effect.gen(function* () {
      const state = yield* observation
      const scores: Scores = {}
      for (const grader of world.graders) {
        const value = grader.evaluate(state)
        if (value===undefined && grader.kind==="judge") continue
        if (value===undefined || typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid score " + grader.name)
        scores[grader.name] = value
      }
      bundle.snapshots.push({ tick, scores, eventCount: log.events.length,
        ...world.turnMode==="simultaneous" && {byRole:Object.fromEntries(Object.keys(world.roles).map(key=>
          [key,json(roleState(world,state,key).visible)]))},
        visible: json(roleState(world,state,role).visible), grader: json(state.grader) })
      bundle.scores.curve.push({ tick, values: scores })
      bundle.scores.final = scores
      bundle.episode.ticks = tick
      return definition.stop(state, tick)
    })
    const advance = Effect.gen(function* () {
      const key = String(tick)
      const run = yield* saga.start(key, {})
      // A durable tick finishes in this RPC. The manual memory driver,
      // in contrast, requires a drain to start the workflow.
      if(segment) yield* run.result
      yield* log.drain
      const status = yield* run.status
      if (status._tag !== "Completed") throw new Error(`Tick ${tick} did not settle (${status._tag})`)
      if(!segment) yield* run.result
    }).pipe(Effect.timeout(timeout))
    const arrivals = Effect.gen(function* () {
      const answers = yield* exchange.resolve
      for (const { command, id } of answers) {
        systemCommand(command._tag)
        yield* issue("phase", "phase/" + id, new Schedule({
          ...unpack(command), due: tick + 1, commandId: id,
        }))
      }
      if (answers.length) yield* log.drain
    })
    const seal = Effect.gen(function* () {
      const key = String(tick)
      // A later policy can enqueue another writer behind the saga's last
      // activity. Seal from the controller only after all reactions drained.
      yield* issue("control", "system/settle/" + key, new Settle({ id: key }))
      yield* log.drain
      const ref = Marker.ref(key)
      const observed = yield* done.get(ref, { atLeast: { stream: streamOf(ref), version: 1 }, timeout })
      if (!Option.getOrElse(observed, () => false)) throw new Error("Missing tick marker " + key)
    }).pipe(Effect.timeout(timeout))

    stage = "oracle"
    yield* arrivals
    exchange.settled()
    stage = "score"
    let reason = yield* measure
    if(previous && canonical(bundle.snapshots.at(-1))!==canonical(previous.snapshots.at(-1))) {
      throw Error("Restored Domain views differ from the last settlement")
    }
    const play = (operator: Actor) => Effect.gen(function* () {
      tick++
      segment?.setTime(world.startMs + tick * world.unitMs)
      stage = "actor"
      const name = operator.recordedTurns ? operator.recording?.episode.turns[tick - 1]?.actor ?? operator.name : operator.name
      const mark = performance.now()
      const turn: Bundle["episode"]["turns"][number] = {
        tick, actor: name, role, startMs: mark - start, durationMs: 0, settleMs: 0,
        actions: 0, boundary: "partial",
      }
      bundle.episode.turns.push(turn)
      yield* seats.play(operator,turn)
      if (turns.abandoned()) {
        bundle.episode.status = "abandoned"
        reason = turns.abandoned()
        return
      }
      stage = "settle"
      const settleStart = performance.now()
      yield* advance.pipe(Effect.annotateSpans({ "terrarium.tick": tick }))
      stage = "oracle"
      yield* arrivals
      stage = "settle"
      yield* seal
      exchange.settled()
      stage = "score"
      reason = yield* measure
      turn.settleMs = performance.now() - settleStart
      if (restoring) return
      if (world.checkpointable && every && tick % every === 0 && !actor.recordedEnd) {
        const state = yield* clock.get("clock")
        ;(bundle.episode.checkpoints ??= []).push(checkpoint(bundle, tick, state.pending))
      }
      if (turns.remaining() <= 0 && !reason) {
        bundle.episode.status = "limited"
        reason = "token-limit"
      }
      if (actor.recordedEnd?.ticks === tick && actor.recordedEnd.status === "limited") {
        bundle.episode.status = "limited"
        reason = actor.recordedEnd.reason
      }
    })

    if (restore && prefix) {
      while (!reason && tick < restore.link.tick) yield* play(prefix)
      if (reason || tick !== restore.link.tick) throw new Error("Parent reached a terminal state before handoff")
      join(bundle, restore)
      restoring = false
    }
    const replayLimit = actor.recordedEnd?.reason === "wall-time" ? actor.recordedEnd.ticks : undefined
    const tail = Effect.gen(function* () {
      stage = "actor"
      const last=segment?tick+1:replayLimit??data.budget.ticks
      if(!reason && tick<last) yield* seats.connect()
      while (!reason && tick < last) yield* play(actor)
      yield* seats.finish(reason ?? "tick-limit")
    })
    const budget = restore?.link.remaining.wallMs
    yield* (budget && !actor.recordedEnd ? tail.pipe(Effect.timeoutOrElse({
      duration: budget, orElse: () => Effect.fail(new WallLimit()),
    })) : tail)
    if(segment && tick<data.budget.ticks && !reason) {
      bundle.episode.status="suspended"
      bundle.episode.reason="awaiting-next-tick"
      bundle.episode.durationMs=performance.now()-start
      return bundle
    }
    if (replayLimit !== undefined) {
      // Only settled work is verifiable after an interrupted turn. Never synthesize
      // an EpisodeStopped event that the original host did not commit.
      bundle.episode.status = "limited"
      bundle.episode.reason = "wall-time"
      if (bundle.episode.harness) bundle.episode.harness.endReason = "wall-time"
      bundle.episode.durationMs = performance.now() - start
      return bundle
    }
    stage = "finalize"
    exchange.check()
    for (const row of bundle.trace) {
      if (row.kind === "oracle" && row.landsAt !== undefined && row.landsAt > tick) row.pendingAtEnd = true
    }
    bundle.episode.reason = reason ?? "tick-limit"
    yield* issue("control", "system/stop", new Stop({ reason: bundle.episode.reason }))
    yield* log.drain
    bundle.episode.durationMs = performance.now() - start
    return bundle
  })

  // All world-specific services live inside this scoped runtime.
  const scoped = body.pipe(Effect.scoped, Effect.provide(layers, { local: true }),
    Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.annotateSpans({ "terrarium.episode": bundle.episode.id, "terrarium.actor": actor.name }))
  const timed = data.budget.wallMs && !actor.recordedEnd && !restore ? scoped.pipe(Effect.timeoutOrElse({
    duration: Math.max(0,data.budget.wallMs-(previous?.episode.durationMs??0)),
    orElse: () => Effect.fail(new WallLimit()),
  })) : scoped
  return timed.pipe(Effect.map(frozen), Effect.catchCause(cause => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
    seats.close()
    if (restoring) stage = "restore"
    if (!restoring && Cause.squash(cause) instanceof WallLimit) {
      bundle.episode.status = "limited"
      bundle.episode.reason = "wall-time"
      if (bundle.episode.harness) bundle.episode.harness.endReason = "wall-time"
      bundle.episode.durationMs = performance.now() - start
      for (const t of bundle.trace) if (t.outcome === "pending") t.outcome = "interrupted"
      return Effect.succeed(frozen(bundle))
    }
    bundle.episode.status = "failed"
    bundle.episode.reason = stage + "-error"
    const causeValue = Cause.squash(cause)
    const tag = causeValue && typeof causeValue === "object" && "_tag" in causeValue ? String(causeValue._tag) :
      causeValue instanceof Error ? causeValue.name : "Failure"
    bundle.episode.failure = { stage, tick, tag, step: bundle.trace.at(-1)?.step }
    bundle.episode.durationMs = performance.now() - start
    return Effect.fail(new RunFailure(stage, tick, frozen(bundle), Cause.squash(cause)))
  }), Effect.tap(result => Effect.sync(() => { worlds.set(result, world) })))
}

export function run(plan: Plan, actor: Actor, options: RunOptions = {}): Effect.Effect<Bundle, RunFailure> {
  return Effect.suspend(() => {
    try {
      const source = actor.recording
      if (source?.episode.parent) {
        return execute(plan, actor, options, {
          source: structuredClone(source), link: structuredClone(source.episode.parent),
          seeds: structuredClone(source.episode.seeds ?? []),
        })
      }
      return execute(plan, actor, options)
    } catch (error) {
      return Effect.fail(new RunFailure("setup", 0, undefined, error))
    }
  })
}

/** In-process bundles remember their world weakly. File-backed callers supply the
 * world explicitly, so reading untrusted data never loads executable code. */
export function fork(parent: Bundle, options: ForkOptions): Effect.Effect<Bundle, RunFailure>
export function fork(world: World, parent: Bundle, options: ForkOptions): Effect.Effect<Bundle, RunFailure>
export function fork(first: World | Bundle, second: Bundle | ForkOptions, third?: ForkOptions) {
  const parent = "episode" in first ? first : second as Bundle
  const options = third ?? second as ForkOptions
  return Effect.suspend(() => {
    try {
      const world = "episode" in first ? options.world ?? worlds.get(parent) : first
      if (!world) throw new Error("Supply the original world when forking a saved run")
      const { plan, restore } = prepare(world, structuredClone(parent), options)
      const args = { ...options, epoch: options.epoch ?? parent.episode.epoch }
      const attempt = execute(plan, options.actor, args, restore)
      if (!restore.checkpoint) return attempt
      return attempt.pipe(Effect.catch(failure => {
        // A failed import discards its entire host. Never retry a live operator.
        if (failure.stage !== "restore") return Effect.fail(failure)
        const { checkpointTick, ...link } = restore.link
        return execute(plan, options.actor, args, {
          ...restore, checkpoint: undefined, link: { ...link, restored: "fallback" },
        })
      }))
    } catch (cause) {
      return Effect.fail(new RunFailure("restore", options?.at?.tick ?? 0, undefined, cause))
    }
  })
}
