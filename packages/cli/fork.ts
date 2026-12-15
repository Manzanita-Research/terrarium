import { randomUUID } from "node:crypto"
import { Effect, Result } from "effect"
import { compare } from "../dashboard/comparison.ts"
import type { LocalModels } from "../local/runtime.ts"
import { fork, metrics } from "../runner/index.ts"
import { readBundle, saveBundle } from "../store/index.ts"
import { localPrices } from "../local/catalog.ts"
import { actorFor, oraclesFor } from "./selection.ts"
import { loadProject, type Project } from "./project.ts"
import type { Choice } from "./choices.ts"

export async function forkFile(root: string, pool: LocalModels, choice: Choice, signal: AbortSignal, project?: Project) {
  const parent = await readBundle(root, choice.id)
  const { episode } = parent
  const entry = (project ?? await loadProject()).lookup(episode.world, episode.version)
  const { world } = entry
  const actor = actorFor(entry, choice.actor, pool)
  const oracles = oraclesFor(entry, episode.scenario, pool, "fork", choice.supplier)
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
  const { firstAction, firstScore, firstState } = compare(parent, child)
  const e = child.episode
  return {
    id: e.id, parent: e.parent, actor: e.actor, status: e.status, reason: e.reason, ticks: e.ticks,
    prefixCalls: e.parent?.prefixCalls, firstNewTick: child.trace.find(row => !row.inherited)?.tick,
    actorCalls: info.actor.calls, worldCalls: info.world.calls,
    firstAction: firstAction && { tick: firstAction.tick, before: firstAction.left?.operation, after: firstAction.right?.operation },
    firstState, firstScore, before: parent.scores.final, after: child.scores.final,
  }
}
