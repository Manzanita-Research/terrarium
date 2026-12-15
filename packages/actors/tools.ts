import { Effect, Option, Stream, type Schema as S } from "effect"
import { Response } from "effect/ai"
import { json } from "../core/index.ts"
import { adapter, operations } from "../runner/adapter.ts"
import type { Seat } from "../runner/index.ts"

export interface Call { id: string, name: string, params: unknown }

export function resolve(seat: Seat, parentStep: number, call: Call) {
  const log = adapter(seat)
  const start = log.position()
  return Effect.gen(function* () {
    const { name, id } = call
    const spec = operations(seat.api).find(o => o.tool === name)
    const toolkit = yield* seat.toolkit
    let params: S.Json = json(call.params ?? null)
    let commandId: string | undefined
    if (spec?.send && params && typeof params === "object" && !Array.isArray(params)) {
      const given = "commandId" in params ? params.commandId : undefined
      commandId = typeof given === "string" ? given :
        "native/" + seat.role + "/" + seat.tick + "/" + encodeURIComponent(id)
      if (seat.scopeCommandId && (given==null || typeof given==="string")) {
        commandId=seat.scopeCommandId(commandId)
        params = { ...params, commandId }
      } else params = { ...params, commandId: given ?? commandId }
    }
    const malformed = (reason: string) => Effect.gen(function* () {
      const error = yield* Effect.flip(seat.reject(spec?.operation ?? name, params, reason, commandId))
      return Response.makePart("tool-result", {
        name, id, result: error, encodedResult: json(error), isFailure: true, preliminary: false, providerExecuted: false,
      })
    })
    if (!spec) return yield* malformed("Unknown role tool " + name)
    const stream = yield* toolkit.handle(name, params, id, { onExcessProperty: "error" })
    const result = Option.getOrThrow(yield* Stream.runLast(stream))
    if (result.failureOrigin === "parameters") {
      return yield* malformed("Invalid arguments for " + name)
    }
    return Response.makePart("tool-result", {
      name, id, result: result.result, encodedResult: result.encodedResult,
      isFailure: result.isFailure, preliminary: false, providerExecuted: false,
    })
  }).pipe(Effect.ensuring(Effect.sync(() => log.link(start, parentStep, call.id))))
}
