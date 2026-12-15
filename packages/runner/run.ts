import * as D from "@alchemy.run/domain"
import type { ModelClass } from "@alchemy.run/domain/Model"
import * as Memory from "@alchemy.run/domain/InMemory"
import { streamOf } from "@alchemy.run/domain/Aggregate"
import { Cause, Context, Effect, Exit, Layer, Option, References } from "effect"
import { Activity } from "effect/workflow"
import { Advance, Clock, Marker, Schedule, Settle, Settled, Start, Stop, Tick } from "../core/clock.ts"
import { Random, canonical, frozen, json, type World } from "../core/index.ts"
import type { Observation, Operation, PhaseContext, Plan } from "../core/index.ts"
import { gateway, invoke, unpack } from "./gateway.ts"
import { actorLog, buildToolkit } from "./adapter.ts"
import { oracles, oracleConfig } from "./oracles.ts"
import { journal } from "./journal.ts"
import { RunFailure, type FailureStage } from "./types.ts"
import type { Actor, Bundle, Input, RunOptions, Scores, Seat } from "./types.ts"
import { recorded } from "./recording.ts"
import { checkpoint, digest, importPrefix, join, oracleOptions, prepare, seedAt, type ForkOptions, type Restore } from "./prefix.ts"
export type { ForkOptions } from "./prefix.ts"

const worlds = new WeakMap<Bundle, World>()

class WallLimit extends Error {}

function execute({ world, data }: Plan, actor: Actor, options: RunOptions, restore?: Restore) {
  let restoring = !!restore
  const prefix = restore && recorded(restore.source)
  const every = options.checkpointEvery ?? 25
  if (!Number.isSafeInteger(every) || every < 0) throw new Error("Invalid checkpoint interval")
  const seeds = restore?.seeds ?? []
  let history: Seat["history"]
  const start = performance.now()
  let stage: FailureStage = "setup"
  const definition = world.prepare(data.config)
  const role = restore?.source.episode.role ?? actor.role ?? Object.keys(world.roles)[0]
  const api = world.roles[role]
  if (!api || !Object.hasOwn(world.roles, role)) throw new Error("Unknown role " + role)
  let tick = 0
  const host = Memory.make({ manual: true, now: () => world.startMs + tick * world.unitMs })
  const log = journal(world, host.control, () => tick)
  const timeout = options.settleTimeoutMs ?? 5000
  const profile = oracleConfig(data, options.oracles)
  const bundle: Bundle = {
    episode: {
      schema: 1, id: options.id ?? crypto.randomUUID(), world: world.name, version: world.version,
      unitMs: world.unitMs, scenario: data, scenarioDigest: digest(data),
      ...restore && { parent: restore.link, seeds },
      actor: actor.name, role, epoch: options.epoch ?? 1, turns: [],
      ...profile && { oracleConfig: profile },
      actorConfig: json(actor.config ?? { type: "scripted", name: actor.name }), status: "completed", reason: "tick-limit", ticks: 0, durationMs: 0,
      graders: world.graders.map(({ name, kind, higherIsBetter }) => ({ name, kind, higherIsBetter })),
    },
    inputs: [], events: log.events, trace: [], snapshots: [], scores: { final: {}, curve: [] },
  }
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
  const gate = gateway(bundle, api, start, log.drain, () => observation)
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
    } else bundle.inputs.push(record)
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
    Layer.provideMerge(Layer.mergeAll(host.layer, gate.layer, exchange.layer)),
  )
  const body = Effect.gen(function* () {
    client = yield* system.clientInProcess
    const raw = yield* api.clientInProcess
    const toolkit = yield* buildToolkit(api)
    const saga = yield* Tick
    const done = yield* Settled
    const environment = yield* Effect.context<unknown>()
    observation = world.observe.pipe(Effect.provide(environment), Effect.orDie)
    const clock = yield* Clock
    if (restore?.checkpoint) {
      const cp = restore.checkpoint
      tick = cp.tick
      const facts = importPrefix(bundle, restore.source, tick)
      yield* log.restore(facts)
      const state = yield* clock.get("clock")
      if (state.tick !== tick || canonical(state.pending) !== canonical(cp.pending)) throw new Error("Clock differs")
      gate.restore(bundle.inputs)
      exchange.restore(tick)
      for (const row of bundle.inputs) if (row.source !== "actor" && row.source !== "implicit") {
        issued.set(row.commandId, canonical([row.command, row.input]))
      }
      for (const row of restore.source.trace) if (row.tick <= tick && row.kind === "system" && row.commandId) {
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
        visible: json(state.visible), grader: json(state.grader) })
      bundle.scores.curve.push({ tick, values: scores })
      bundle.scores.final = scores
      bundle.episode.ticks = tick
      return definition.stop(state, tick)
    })
    const advance = Effect.gen(function* () {
      const key = String(tick)
      const run = yield* saga.start(key, {})
      yield* log.drain
      const status = yield* run.status
      if (status._tag !== "Completed") throw new Error(`Tick ${tick} did not settle (${status._tag})`)
      yield* run.result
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
    const play = (operator: Actor) => Effect.gen(function* () {
      tick++
      stage = "actor"
      const name = operator.recordedTurns ? operator.recording?.episode.turns[tick - 1]?.actor ?? operator.name : operator.name
      const seat = gate.open(raw, tick, name, toolkit, operator.recordedTurns, history)
      turns.attach(seat)
      const mark = performance.now()
      const turn: Bundle["episode"]["turns"][number] = {
        tick, actor: name, role, startMs: mark - start, durationMs: 0, settleMs: 0,
        actions: 0, boundary: "partial",
      }
      bundle.episode.turns.push(turn)
      yield* Effect.suspend(() => operator.play(seat)).pipe(
        Effect.annotateSpans({ "terrarium.tick": tick, "terrarium.actor": name,
          "terrarium.episode": bundle.episode.id }),
        Effect.withSpan("terrarium.turn"),
        Effect.updateContext(() => Context.empty()),
        Effect.timeoutOrElse({ duration: data.budget.wallMs ?? 120_000,
          orElse: () => Effect.fail(new WallLimit()) }),
        Effect.ensuring(Effect.sync(() => {
          turn.durationMs = performance.now() - mark
          turn.actions = data.budget.actionsPerTick - seat.remaining
        })),
      )
      if (turns.abandoned()) {
        bundle.episode.status = "abandoned"
        reason = turns.abandoned()
        turn.boundary = "abandoned"
        gate.close()
        return
      }
      if (!seat.ended && !operator.recordedTurns) {
        yield* gate.finish(raw)
        turn.boundary = "implicit"
      } else turn.boundary = bundle.inputs.at(-1)?.command === "EndTurn" ? "explicit" : "action-limit"
      gate.close()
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
      history = join(bundle, restore)
      restoring = false
    }
    const replayLimit = actor.recordedEnd?.reason === "wall-time" ? actor.recordedEnd.ticks : undefined
    const tail = Effect.gen(function* () {
      stage = "actor"
      const live = actor.create?.() ?? actor
      const session = live.connect && !reason && tick < (replayLimit ?? data.budget.ticks) ? yield* live.connect({
        api, role, brief: data.brief, budget: data.budget,
        progress: () => ({ tick, step: bundle.trace.length, elapsed: performance.now() - start, eventCount: bundle.events.length }),
        report(info, annotate) {
          bundle.episode.harness = info
          annotate?.(bundle.trace)
        },
      }) : undefined
      if (session) gate.bind(session.authorize)
      const operator = session ? { ...live, play: session.play } : live
      while (!reason && tick < (replayLimit ?? data.budget.ticks)) yield* play(operator)
      if (session) yield* session.finish(reason ?? "tick-limit")
    })
    const budget = restore?.link.remaining.wallMs
    yield* (budget && !actor.recordedEnd ? tail.pipe(Effect.timeoutOrElse({
      duration: budget, orElse: () => Effect.fail(new WallLimit()),
    })) : tail)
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
    duration: data.budget.wallMs,
    orElse: () => Effect.fail(new WallLimit()),
  })) : scoped
  return timed.pipe(Effect.map(frozen), Effect.catchCause(cause => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
    gate.close()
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
