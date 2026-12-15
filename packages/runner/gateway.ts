import type { Rpc } from "effect/rpc"
import { Cause, Effect, Exit, Layer, Option, Schema as S, Semaphore } from "effect"
import { EndTurn, Gate, SeatError, canonical, json } from "../core/index.ts"
import type { Observation, Operation, RoleApi } from "../core/index.ts"
import type { ActorSession, Attempt, Bundle, Seat } from "./types.ts"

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
  drain: Effect.Effect<void>, observe: () => Effect.Effect<Observation>, role=bundle.episode.role,
) {
  const { episode, trace, inputs, events } = bundle
  const { scenario } = episode
  const scoped=episode.turnMode==="simultaneous"
  const namespace="seat/"+encodeURIComponent(role)+"/"
  const scopeCommandId=(id:string)=>id.trim()?namespace+id:id
  const serial = Semaphore.makeUnsafe(1)
  const accepted = new Map<string, string>()
  const generated = new Set<string>()
  // Generated clients decode before middleware and otherwise drop unknown fields.
  // Check the same public contract up front so invalid scripts have a trace, too.
  const validators = new Map<string, (value: unknown) => boolean>()
  for (const [op, rpc] of api.group.requests) {
    if (!api.commands.some(c => c.tag === op) && !op.endsWith(".get")) continue
    const schema = (rpc as Rpc.AnyWithProps).payloadSchema as S.Codec<unknown>
    const validate = S.decodeUnknownOption(S.toType(schema), { onExcessProperty: "error" })
    validators.set(op, value => Option.isSome(validate(value)))
  }
  const command = (name: string) => api.commands.find(c => c.tag === name)
  const views = new Set(api.serves.flatMap(e => e.kind === "View" ? [e.viewName + ".get"] : []))
  let tick = 0, remaining = 0, ended = true, playback = false
  let actor = episode.actor
  let authorize: ActorSession["authorize"] | undefined

  function begin(op: string, input: unknown, commandId?: string) {
    const at = performance.now()
    const entry: Attempt = {
      kind: op.endsWith(".get") ? "read" : "action", tick, turn: tick, step: trace.length + 1, role, actor,
      operation: op, input: json(input ?? null), commandId, outcome: "pending", output: null,
      startMs: at - start, durationMs: 0, eventStart: events.length, eventCount: events.length,
    }
    trace.push(entry)
    const refuse = (reason: string) => {
      entry.outcome = "SeatError"
      entry.output = { _tag: entry.outcome, reason }
      entry.durationMs = performance.now() - at
      return Effect.fail(new SeatError({ reason }))
    }
    const reason = ended ? "Turn has ended" : remaining <= 0 ? "Action budget exhausted" : undefined
    if (!reason) remaining--
    return { entry, refuse, reason, at }
  }

  // Both generated toolkits and direct clients terminate here. Input rejected by a
  // decoder before this point uses reject() instead. Never log a single call twice.
  const layer = Layer.succeed(Gate, (next, { payload, rpc, headers }) => serial.withPermits(1)(Effect.gen(function* () {
    if (authorize && !authorize(headers, tick)) return yield* Effect.fail(new SeatError({ reason: "Inactive seat or turn" }))
    const op = rpc._tag
    const data = payload as { commandId?: string, input?: unknown, key?: string, consistency?: string, atLeast?: unknown }
    const cmd = command(op)
    const commandId = data.commandId
    const { entry, refuse, reason, at } = begin(op, cmd ? data.input ?? {} : data.key, commandId)
    if (reason) return yield* refuse(reason)
    if (!cmd && !views.has(op)) return yield* refuse("Operation outside role")
    // The manual host drains on each accepted call. An RPC waiting for a future view
    // position would block that drain, and allows a model to wait for future ticks.
    if (data.atLeast || data.consistency === "strong") return yield* refuse("Reads already include settled writes. Omit consistency and atLeast.")
    const signature = canonical([op, entry.input])
    if (cmd) {
      if (typeof commandId !== "string" || !commandId.trim() || /^(?:seed|system|phase|due|oracle)\//.test(commandId) ||
          (!playback && /^(?:action|implicit)\//.test(commandId) && !generated.has(commandId))) {
        return yield* refuse("A unique, non-reserved commandId is required")
      }
      if (scoped && !generated.has(commandId) && !commandId.startsWith(namespace) &&
          !(playback && (commandId.startsWith("action/"+tick+"/"+role+"/") || commandId==="implicit/"+tick+"/"+role))) {
        return yield* refuse("Command ID belongs to another seat")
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
    // Never disclose the global Episode/run version to a seated client.
    // Its EndTurn acknowledgement is a logical cursor for this seat. The
    // shared Domain commit remains in the private event journal.
    const result = yield* Effect.exit(next.pipe(Effect.map(value=>scoped && op==="EndTurn"?
      {...value,stream:"turn/"+role,version:tick,commits:[],sig:undefined}:value)))
    if (Exit.isFailure(result)) {
      const failure = Cause.squash(result.cause)
      entry.outcome = typeof failure === "object" && failure && "_tag" in failure ? String(failure._tag) : "Error"
      entry.output = json(failure ?? null)
    } else {
      entry.outcome = "accepted"
      entry.output = json(result.value ?? null)
      if (cmd && commandId) {
        if (!accepted.has(commandId)) {
          const implicit = commandId.startsWith("implicit/")
          inputs.push({ tick, source: implicit ? "implicit" : "actor", actor: implicit ? undefined : actor,
            role, commandId, command: op, input: entry.input })
          if (implicit) { entry.kind = "system"; entry.actor = "runner" }
          accepted.set(commandId, signature)
          yield* drain
          if (op === "EndTurn") ended = true
        } else entry.outcome = "duplicate"
      }
    }
    entry.durationMs = performance.now() - at
    entry.eventCount = events.length
    if (cmd) {
      const state = yield* observe()
      entry.observation = { visible: json(state.visible), grader: json(state.grader) }
    } else entry.viewVersion = events.length
    return yield* result
  })))

  function open(raw: unknown, turn: number, name: string, toolkit: Seat["toolkit"], recorded = false, history?: Seat["history"]): Seat {
    tick = turn
    actor = name
    playback = recorded
    generated.clear()
    let serialId = 0
    remaining = scenario.budget.actionsPerTick
    ended = false
    const reject = (op: string, input: unknown, message: string, commandId?: string) =>
      serial.withPermits(1)(Effect.suspend(() => {
        const { refuse, reason } = begin(op, input, commandId)
        return refuse(reason ?? message)
      }))
    const check = (effect: Effect.Effect<unknown, unknown>) =>
      Effect.suspend(() => tick !== turn ? Effect.fail(new SeatError({ reason: "Turn has expired" })) : effect)
    const call = (op: string, input: unknown, commandId?: string) => {
      // Allocate once per constructed effect. Retrying it reuses the same identity.
      const id = (commandId && scoped && !playback && typeof commandId==="string"?scopeCommandId(commandId):commandId) ?? `action/${turn}/${role}/${++serialId}`
      if (commandId === undefined) generated.add(id)
      if (!command(op)) return check(reject(op, input, "Unknown command " + op, id))
      if (!playback && commandId && /^(?:action|implicit)\//.test(commandId)) {
        return check(reject(op, input, "Reserved command ID", id))
      }
      return check(Effect.suspend(() => validators.get(op)?.({ input, commandId: id })
        ? invoke(raw, op, input, id) : reject(op, input, "Invalid arguments for " + op, id)))
    }
    const send = (c: Operation, commandId?: string) => {
      const { name, input } = unpack(c)
      return call(name, input, commandId)
    }
    const read = (view: string, key: string) => {
      const op = view + ".get"
      if (!views.has(op)) return check(reject(op, key, "Unknown view " + view))
      return check(Effect.suspend(() => validators.get(op)?.({ key })
        ? (Reflect.get(raw as object, view) as Read).get(key) : reject(op, key, "Invalid view key")))
    }
    const client = Object.create(null)
    for (const c of api.commands) {
      client[c.tag] = (input: object = {}, options?: { commandId?: string }) => call(c.tag, input, options?.commandId)
    }
    for (const op of views) {
      const view = op.slice(0, -4)
      client[view] = Object.freeze({ get: (key: string) => read(view, key) })
    }
    let end: Effect.Effect<void, unknown> | undefined
    return Object.freeze({
      api, toolkit, history, ...scoped && {scopeCommandId}, client: Object.freeze(client), tick, role, brief: scenario.brief, budget: scenario.budget,
      get ended() { return tick !== turn || ended || remaining <= 0 },
      get remaining() { return tick === turn ? remaining : 0 },
      get endTurn() { return end ??= Effect.asVoid(send(new EndTurn())) },
      send, read, reject,
    })
  }
  function finish(raw: unknown) {
    const id = "implicit/" + tick + "/" + role
    generated.add(id)
    return invoke(raw, "EndTurn", {}, id)
  }
  function restore(rows: Bundle["inputs"]) {
    for (const row of rows) if (row.source === "actor" || row.source === "implicit") {
      if(!scoped || row.role===role) accepted.set(row.commandId, canonical([row.command, row.input]))
    }
  }
  return { layer, open, finish, restore, bind: (check: ActorSession["authorize"]) => { authorize = check }, close: () => { ended = true } }
}
