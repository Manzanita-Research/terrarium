import { Cause, Effect, Exit, Layer, Schema as S, Semaphore } from "effect"
import { EndTurn, Gate, SeatError, canonical, json } from "../core/index.ts"
import type { Observation, Operation, RoleApi } from "../core/index.ts"
import type { Attempt, Bundle, Seat } from "./types.ts"

type Invoke = (input: unknown, options: { commandId: string }) => Effect.Effect<unknown, unknown>
type Read = { get(key: string): Effect.Effect<unknown, unknown> }

export function invoke(client: unknown, name: string, input: unknown, commandId: string) {
  if (!client || typeof client !== "object" || !Object.hasOwn(client, name)) {
    return Effect.fail(new SeatError({ reason: "Unknown command " + name }))
  }
  const run = Reflect.get(client, name) as Invoke
  return typeof run === "function" ? run(input, { commandId }) :
    Effect.fail(new SeatError({ reason: "Invalid command " + name }))
}

export function unpack({ _tag, ...data }: Operation) {
  return { name: _tag, input: json(data) }
}

export function gateway(
  bundle: Bundle, api: RoleApi, start: number,
  drain: Effect.Effect<void>, observe: () => Effect.Effect<Observation>,
) {
  const { episode, trace, inputs, events } = bundle
  const { role, scenario } = episode
  const serial = Semaphore.makeUnsafe(1)
  const accepted = new Map<string, string>()
  let tick = 0, remaining = 0, ended = true, client: unknown
  let actor = episode.actor
  let serialId = 0
  const id = () => `action/${tick}/${role}/${++serialId}`
  const command = (name: string) => api.commands.find(c => c.tag === name)
  const read = (op: string) => api.serves.some(e => e.kind === "View" && op === e.viewName + ".get")

  const layer = Layer.succeed(Gate, (next, { payload, rpc }) => serial.withPermits(1)(Effect.gen(function* () {
    const op = rpc._tag
    const data = payload as { commandId?: string, input?: unknown, key?: string }
    const cmd = command(op)
    const commandId = data.commandId
    const input = json(cmd ? data.input ?? {} : data.key ?? null)
    const at = performance.now()
    const entry: Attempt = {
      kind: cmd ? "action" : "read", tick, step: trace.length + 1, role, actor,
      operation: op, input, commandId, outcome: "pending", output: null,
      startMs: at - start, durationMs: 0, eventCount: events.length,
    }
    trace.push(entry)
    const refuse = (reason: string) => {
      entry.outcome = "SeatError"
      entry.output = { _tag: entry.outcome, reason }
      entry.durationMs = performance.now() - at
      return Effect.fail(new SeatError({ reason }))
    }
    if (ended) return yield* refuse("Turn has ended")
    if (remaining <= 0) return yield* refuse("Action budget exhausted")
    remaining--
    if (!cmd && !read(op)) return yield* refuse("Operation outside role")
    const signature = canonical([op, input])
    if (cmd) {
      if (!commandId?.trim() || /^(?:seed|system|phase|due|oracle)\//.test(commandId)) {
        return yield* refuse("A unique, non-reserved commandId is required")
      }
      if (accepted.has(commandId) && accepted.get(commandId) !== signature) {
        return yield* refuse("Command ID reused for a different input")
      }
      try {
        if (!S.is(cmd as unknown as S.Codec<unknown>)(new cmd(data.input))) return yield* refuse("Invalid input")
      } catch {
        return yield* refuse("Invalid input")
      }
    }
    const result = yield* Effect.exit(next)
    if (Exit.isFailure(result)) {
      const failure = Cause.squash(result.cause)
      entry.outcome = typeof failure === "object" && failure && "_tag" in failure ? String(failure._tag) : "Error"
      entry.output = json(failure)
    } else {
      entry.outcome = "accepted"
      entry.output = json(result.value ?? null)
      if (cmd && commandId) {
        if (!accepted.has(commandId)) {
          inputs.push({ tick, source: "actor", actor, role, commandId, command: op, input })
          accepted.set(commandId, signature)
          yield* drain
        } else entry.outcome = "duplicate"
        if (op === "EndTurn") ended = true
      }
    }
    entry.durationMs = performance.now() - at
    entry.eventCount = events.length
    if (cmd) {
      const state = yield* observe()
      entry.observation = { visible: json(state.visible), grader: json(state.grader) }
    }
    return yield* result
  })))

  function open(raw: unknown, turn: number, name: string): Seat {
    tick = turn
    actor = name
    serialId = 0
    remaining = scenario.budget.actionsPerTick
    ended = false
    client = raw
    const send = (c: Operation, commandId?: string) => Effect.suspend(() => {
      const { name, input } = unpack(c)
      return invoke(raw, name, input, commandId ?? id())
    })
    // Scripted calls receive stable IDs too, even when using the generated typed client.
    const typed = { ...raw as object }
    for (const c of api.commands) {
      Object.defineProperty(typed, c.tag, { value: (input: object = {}, options?: { commandId?: string }) =>
        Effect.suspend(() => invoke(raw, c.tag, input, options?.commandId ?? id())) })
    }
    return Object.freeze({
      api, client: typed, tick, role, brief: scenario.brief,
      get ended() { return ended || remaining <= 0 },
      get remaining() { return remaining },
      endTurn: Effect.asVoid(send(new EndTurn())), send,
      read(view: string, key: string) {
        if (!read(view + ".get")) return Effect.fail(new SeatError({ reason: "Unknown view " + view }))
        return (Reflect.get(client as object, view) as Read).get(key)
      },
    })
  }
  return { layer, open, close: () => { ended = true } }
}
