import * as DomainAi from "@alchemy.run/domain/Ai"
import { Context, Effect, Layer, type Schema as S } from "effect"
import { json, type RoleApi } from "../core/index.ts"
import type { Bundle, ResponseCache, Seat, Trace, Usage } from "./types.ts"

/** Restrict the two generated transports to exactly the same role operations. */
export function operations(api: RoleApi) {
  return api.serves.map(entry => {
    if (entry.kind !== "Command" && entry.kind !== "View") throw new Error("Unsupported role operation")
    const send = entry.kind === "Command"
    const name = send ? entry.tag : entry.viewName
    return {
      operation: send ? name : name + ".get", send,
      tool: DomainAi.toolName({ api: api.apiName, name, operation: send ? "send" : "get" }),
    }
  })
}
export const exposure = (api: RoleApi) => operations(api).map(o => o.operation) as DomainAi.Exposable<RoleApi>[]

/** Resolve the handlers in the episode scope. Actors get only this closed set of calls. */
export const buildToolkit = (api: RoleApi) => Effect.gen(function* () {
  const env = yield* Effect.context<unknown>()
  return yield* Effect.cached(Effect.gen(function* () {
    const { toolkit, layer } = DomainAi.toToolkit(api, { expose: exposure(api) })
    const handlers = yield* Layer.build(layer)
    return yield* toolkit.pipe(Effect.provide(handlers))
  }).pipe(Effect.provide(env)))
})

/** Providers can record their exact non-sensitive request and generated text in addition
 * to the standard Effect AI prompt and response. Never pass HTTP headers or credentials. */
export const RecordExchange = Context.Reference<(payload: S.Json) => void>("Terrarium/RecordExchange", {
  defaultValue: () => () => {},
})

export function actorLog(bundle: Bundle, start: number, cache?: ResponseCache, tokens = 0) {
  let abandoned: string | undefined
  const { trace, events } = bundle
  const remaining = () => Math.max(0, (bundle.episode.scenario.budget.tokens ?? Infinity) - tokens)
  function attach(seat: Seat,name=bundle.episode.actor,index=0,count=1,allowance?:number) {
    const { tick, role } = seat
    const initial=tokens
    const hooks = {
      remaining:allowance===undefined?remaining:()=>Math.max(0,allowance-(tokens-initial)),
      cache: cache && count>1 ? {
        read:(tick:number,step:number)=>cache.read(tick,step*count+index),
        write:(tick:number,step:number,value:Parameters<ResponseCache["write"]>[2])=>cache.write(tick,step*count+index,value),
      } : cache,
      abandon: (reason: string) => { abandoned = reason },
      begin(kind: Trace["kind"], operation: string, input: unknown): Trace {
        const row: Trace = {
          actor: name, role, tick, turn: tick, kind, operation,
          step: trace.length + 1, input: json(input), output: null, outcome: "pending",
          startMs: performance.now() - start, durationMs: 0,
          eventCount: events.length, eventStart: events.length,
        }
        trace.push(row)
        return row
      },
      finish(row: Trace, outcome: string, output: unknown, usage?: Usage) {
        row.durationMs = Math.max(0, performance.now() - start - row.startMs)
        row.outcome = outcome
        row.output = json(output)
        row.eventCount = events.length
        if (usage) {
          row.usage = usage
          if (usage.bucket === "actor") tokens += (usage.input ?? 0) + (usage.output ?? 0)
        }
      },
      position: () => trace.length,
      link(from: number, parentStep: number, callId: string) {
        for (const row of trace.slice(from)) {
          if (row.kind === "action" || row.kind === "read") {
            row.parentStep = parentStep
            row.callId = callId
          }
        }
      },
    }
    attached.set(seat, hooks)
    return hooks
  }
  return { attach, remaining, abandoned: () => abandoned }
}
type Hooks = ReturnType<ReturnType<typeof actorLog>["attach"]>
const attached = new WeakMap<Seat, Hooks>()
export function adapter(seat: Seat): Hooks {
  const api = attached.get(seat)
  if (!api) throw new Error("Actor adapter outside its turn")
  return api
}
