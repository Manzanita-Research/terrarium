import { randomUUID } from "node:crypto"
import { Effect, Result } from "effect"
import { compare } from "../dashboard/comparison.ts"
import { LocalModels } from "../local/runtime.ts"
import { fork, metrics, usage } from "../runner/index.ts"
import { readBundle, saveBundle } from "../store/index.ts"
import { actorFor, localPrices, supplierFor, worldFor } from "./catalog.ts"

import { choices, type Choice } from "./choices.ts"

export async function forkFile(root: string, pool: LocalModels, choice: Choice, signal: AbortSignal) {
  const parent = await readBundle(root, choice.id)
  if (!choices(parent.episode.world).includes(choice.actor)) throw new Error("Unknown actor for this world")
  const world = worldFor(parent.episode.world)
  const actor = actorFor(choice.actor, pool)
  const oracles = supplierFor(!!parent.episode.scenario.oracles?.SupplierVoice, choice.supplier, pool)
  const attempted = await Effect.runPromise(fork(world, parent, {
    id: "fork-" + randomUUID(), at: { tick: choice.tick }, actor, reseed: choice.reseed, oracles, checkpoint: choice.checkpoint,
  }).pipe(Effect.result), { signal })
  if (Result.isFailure(attempted)) {
    const failure = attempted.failure
    if (failure.bundle && failure.stage !== "restore") {
      await saveBundle(root, failure.bundle)
      throw new Error("Saved failed branch " + failure.bundle.episode.id + ". " + failure.message)
    }
    throw failure
  }
  const child = attempted.success
  await saveBundle(root, child)
  const info = metrics(child, localPrices)
  const prefix = child.trace.filter(row => row.tick <= choice.tick)
  const { firstAction, firstScore, firstState } = compare(parent, child)
  const e = child.episode
  return {
    id: e.id, parent: e.parent, actor: e.actor, status: e.status, reason: e.reason, ticks: e.ticks,
    prefixCalls: usage(prefix, "actor").calls + usage(prefix, "world").calls,
    actorCalls: info.actor.calls, worldCalls: info.world.calls,
    firstAction: firstAction && { tick: firstAction.tick, before: firstAction.left?.operation, after: firstAction.right?.operation },
    firstState, firstScore, before: parent.scores.final, after: child.scores.final,
  }
}
