import * as AI from "@alchemy.run/ai"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { Cause, Context, Effect, Exit, Layer, Option, Scope } from "effect"
import type { RoleApi } from "../core/index.ts"
import { adapter } from "../runner/adapter.ts"
import { scripted, type Actor, type ActorSession, type Seat } from "../runner/types.ts"

class Character extends AI.Process<Character>()("TerrariumCharacter", {}) {}

// Neither the in-memory host nor the script should inherit world services from connect.
const isolated = Effect.updateContext<never, never>(Context.empty)

const replies = (session: AI.Session) => Effect.gen(function* () {
  const prior: string[] = []
  let after: number | undefined
  do {
    const page = yield* session.history({ after })
    for (const { item } of page.items) if (item.type === "assistant") prior.push(item.text)
    after = page.next
  } while (after !== undefined)
  return prior
})

export function processActor<A extends RoleApi>(options: {
  name: string
  version: string
  api: A
  play: (input: { seat: Seat<A>, text: string, prior: readonly string[] }) => Effect.Effect<string, unknown>
}): Actor {
  const { name, version, api, play } = options
  // The in-memory host answers inline. Only the prompt effect carries the current seat.
  const Turn = Context.Service<{ seat: Seat<A>, prior: readonly string[] }>("Terrarium/ProcessTurn")
  const answer = Effect.fnUntraced(function* ({ text }: AI.Turn) {
    const { seat, prior } = Option.getOrThrow(yield* Effect.serviceOption(Turn))
    return yield* Effect.suspend(() => play({ seat, text, prior })).pipe(isolated)
  }, Effect.orDie) // AI.scripted requires never. Preserve the failure cause for RunFailure.

  return {
    name, config: { type: "process", name, version },
    play: () => Effect.fail(new Error("Process actor requires a connected session")),
    connect: host => Effect.gen(function* () {
      if (host.api !== api) return yield* Effect.fail(new Error("Process actor was given the wrong role"))
      const scope = yield* Scope.fork(yield* Effect.scope)
      const character = AI.scripted(Character, Effect.succeed(answer))
      const layer = Layer.merge(AI.layerInMemory(character), RuntimeContext.phantom)
      const services = yield* Layer.buildWithScope(layer, scope).pipe(isolated)
      const session = Context.get(services, Character).get("episode")
      yield* Scope.addFinalizer(scope, session.interrupt.pipe(Effect.provide(services), Effect.orDie))

      const prompt = Effect.fnUntraced(function* (seat: Seat<A>, text: string) {
        const prior = yield* replies(session)
        return yield* session.prompt(text).pipe(Effect.provideService(Turn, { seat, prior }))
      })
      const operator = scripted(name, api, seat => Effect.gen(function* () {
        const text = `${seat.brief}\nDay ${seat.tick}`
        const log = adapter(seat)
        const row = log.begin("harness", "AI.Process.prompt", text)
        yield* prompt(seat, text).pipe(
          Effect.provide(services),
          Effect.onExit(exit => Effect.sync(() => {
            if (Exit.isSuccess(exit)) log.finish(row, "accepted", exit.value.text)
            else log.finish(row, Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failed", null)
          })),
        )
      }))
      const actor: ActorSession = {
        authorize: () => true,
        play: operator.play,
        finish: () => Scope.close(scope, Exit.succeed(undefined)),
      }
      return actor
    }),
  }
}
