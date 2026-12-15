import * as D from "@alchemy.run/domain"
import type { ModelClass } from "@alchemy.run/domain/Model"
import * as Memory from "@alchemy.run/domain/InMemory"
import { streamOf } from "@alchemy.run/domain/Aggregate"
import { Effect, Layer, Option, References } from "effect"
import { Activity } from "effect/workflow"
import { Advance, Clock, Marker, Schedule, Settle, Settled, Start, Stop, Tick } from "../core/clock.ts"
import { Random, frozen, json } from "../core/index.ts"
import type { Observation, Operation, PhaseContext, Plan } from "../core/index.ts"
import { gateway, invoke, unpack } from "./gateway.ts"
import { journal } from "./journal.ts"
import type { Actor, Bundle, Input, RunOptions, Scores } from "./types.ts"

function execute({ world, data }: Plan, actor: Actor, options: RunOptions) {
  const start = performance.now()
  const definition = world.prepare(data.config)
  const random = new Random(data.seed)
  const role = actor.role ?? Object.keys(world.roles)[0]
  const api = world.roles[role]
  if (!api || !Object.hasOwn(world.roles, role)) throw new Error("Unknown role " + role)
  let tick = 0
  const host = Memory.make({ manual: true, now: () => world.startMs + tick * world.unitMs })
  const log = journal(world, host.control, () => tick)
  const timeout = options.settleTimeoutMs ?? 5000
  const bundle: Bundle = {
    episode: {
      schema: 1, id: options.id ?? crypto.randomUUID(), world: world.name, version: world.version,
      scenario: data, actor: actor.name, role, status: "completed", reason: "tick-limit", ticks: 0, durationMs: 0,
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
  const gate = gateway(bundle, api, start, log.drain, () => observation)
  const issued = new Set<string>()
  const issue = (source: Input["source"], commandId: string, command: Operation) => {
    const { name, input } = unpack(command)
    return dispatch({ tick, source, commandId, command: name, input })
  }
  const dispatch = (record: Input) => Effect.gen(function* () {
    if (issued.has(record.commandId)) throw new Error("Duplicate system operation " + record.commandId)
    yield* invoke(client, record.command, record.input, record.commandId)
    bundle.inputs.push(record)
    issued.add(record.commandId)
  })
  const phaseContext = (phase: string): PhaseContext<unknown> => {
    const label = (target: string, op: Operation) =>
      [tick, phase, encodeURIComponent(target), op._tag].join("/")
    return {
      tick, config: definition.config, random,
      write: (target, op) => issue("phase", "phase/" + label(target, op), op),
      after(n, target, op) {
        if (!Number.isSafeInteger(n) || n < 1) throw new Error("Delivery delay must be a positive tick count")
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
          execute: dispatch({ tick, source: "scheduled", command: item.name,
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
      yield* Activity.make({ name: "settled", execute:
        issue("control", "system/settle/" + key, new Settle({ id: key })).pipe(Effect.orDie) })
    })
  }))

  const model = world.model as ModelClass<string, unknown, never>
  const layers = model.layer(Layer.mergeAll(world.handlers, log.layer, driver)).pipe(
    Layer.provideMerge(Layer.merge(host.layer, gate.layer)),
  )
  const body = Effect.gen(function* () {
    client = yield* system.clientInProcess
    const raw = yield* api.clientInProcess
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
      const ref = Marker.ref(key)
      const observed = yield* done.get(ref, { atLeast: { stream: streamOf(ref), version: 1 }, timeout })
      if (!Option.getOrElse(observed, () => false)) throw new Error("Missing tick marker " + key)
    }).pipe(Effect.timeout(timeout))

    let reason = yield* measure
    while (!reason && tick < data.budget.ticks) {
      tick++
      const seat = gate.open(raw, tick, actor.name)
      yield* actor.play(seat)
      if (!seat.ended && !actor.recordedTurns) yield* seat.endTurn
      gate.close()
      yield* advance
      reason = yield* measure
    }
    bundle.episode.reason = reason ?? "tick-limit"
    yield* issue("control", "system/stop", new Stop({ reason: bundle.episode.reason }))
    yield* log.drain
    bundle.episode.durationMs = performance.now() - start
    return frozen(bundle)
  })

  // All world-specific services live inside this scoped runtime.
  return body.pipe(Effect.scoped, Effect.provide(layers, { local: true }),
    Effect.provideService(References.MinimumLogLevel, "Warn"),
    Effect.withTracerEnabled(false))
}

export function run(plan: Plan, actor: Actor, options: RunOptions = {}): Effect.Effect<Bundle, unknown> {
  return Effect.suspend(() => execute(plan, actor, options))
}
