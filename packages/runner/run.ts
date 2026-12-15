import * as D from "@alchemy.run/domain"
import type { ModelClass } from "@alchemy.run/domain/Model"
import * as Memory from "@alchemy.run/domain/InMemory"
import { streamOf } from "@alchemy.run/domain/Aggregate"
import { Cause, Context, Effect, Exit, Layer, Option, References } from "effect"
import { Activity } from "effect/workflow"
import { Advance, Clock, Marker, Schedule, Settle, Settled, Start, Stop, Tick } from "../core/clock.ts"
import { Random, canonical, frozen, json } from "../core/index.ts"
import type { Observation, Operation, PhaseContext, Plan } from "../core/index.ts"
import { gateway, invoke, unpack } from "./gateway.ts"
import { actorLog, buildToolkit } from "./adapter.ts"
import { oracles, oracleConfig } from "./oracles.ts"
import { journal } from "./journal.ts"
import { RunFailure, type FailureStage } from "./types.ts"
import type { Actor, Bundle, Input, RunOptions, Scores } from "./types.ts"

class WallLimit extends Error {}

function execute({ world, data }: Plan, actor: Actor, options: RunOptions) {
  const start = performance.now()
  let stage: FailureStage = "setup"
  const definition = world.prepare(data.config)
  const random = new Random(data.seed)
  const role = actor.role ?? Object.keys(world.roles)[0]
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
      scenario: data, actor: actor.name, role, epoch: options.epoch ?? 1, turns: [],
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
  } : options.oracles ?? {})
  const turns = actorLog(bundle, start, options.responseCache)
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
      tick, config: definition.config, random,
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
    yield* log.seed(data.given)
    yield* issue("control", "system/start", new Start({
      scenario: data.name, seed: data.seed, ticks: data.budget.ticks, actionsPerTick: data.budget.actionsPerTick,
    }))
    yield* log.drain

    const measure = Effect.gen(function* () {
      const state = yield* observation
      const scores: Scores = {}
      for (const grader of world.graders) {
        const value = grader.evaluate(state)
        if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Invalid score " + grader.name)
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
    const replayLimit = actor.recordedEnd?.reason === "wall-time" ? actor.recordedEnd.ticks : undefined
    while (!reason && tick < (replayLimit ?? data.budget.ticks)) {
      tick++
      stage = "actor"
      const seat = gate.open(raw, tick, actor.name, toolkit, actor.recordedTurns)
      turns.attach(seat)
      const mark = performance.now()
      const turn: Bundle["episode"]["turns"][number] = {
        tick, actor: actor.name, role, startMs: mark - start, durationMs: 0, settleMs: 0,
        actions: 0, boundary: "partial",
      }
      bundle.episode.turns.push(turn)
      yield* Effect.suspend(() => actor.play(seat)).pipe(
        Effect.annotateSpans({ "terrarium.tick": tick, "terrarium.actor": actor.name,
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
        break
      }
      if (!seat.ended && !actor.recordedTurns) {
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
      if (turns.remaining() <= 0 && !reason) {
        bundle.episode.status = "limited"
        reason = "token-limit"
      }
      if (actor.recordedEnd?.ticks === tick && actor.recordedEnd.status === "limited") {
        bundle.episode.status = "limited"
        reason = actor.recordedEnd.reason
      }
    }
    if (replayLimit !== undefined) {
      // Only settled work is verifiable after an interrupted turn. Never synthesize
      // an EpisodeStopped event that the original host did not commit.
      bundle.episode.status = "limited"
      bundle.episode.reason = "wall-time"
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
  const timed = data.budget.wallMs && !actor.recordedEnd ? scoped.pipe(Effect.timeoutOrElse({
    duration: data.budget.wallMs,
    orElse: () => Effect.fail(new WallLimit()),
  })) : scoped
  return timed.pipe(Effect.map(frozen), Effect.catchCause(cause => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
    gate.close()
    if (Cause.squash(cause) instanceof WallLimit) {
      bundle.episode.status = "limited"
      bundle.episode.reason = "wall-time"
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
  }))
}

export function run(plan: Plan, actor: Actor, options: RunOptions = {}): Effect.Effect<Bundle, RunFailure> {
  return Effect.suspend(() => {
    try {
      return execute(plan, actor.create?.() ?? actor, options)
    } catch (error) {
      return Effect.fail(new RunFailure("setup", 0, undefined, error))
    }
  })
}
