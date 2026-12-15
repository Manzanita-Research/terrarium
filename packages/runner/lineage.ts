import type { ForkOrigin, Parent } from "./types.ts"

/** Carry provenance through later forks without inheriting actor settings,
 * raw random seeds, budgets or sibling data. Old ancestors have only id/tick. */
export function forkOrigin(p: Parent | ForkOrigin): ForkOrigin {
  const result: ForkOrigin = {id:p.id, tick:p.tick}
  if (p.policy === "keep" || p.policy === "reseed") result.policy = p.policy
  if (p.restored === "checkpoint" || p.restored === "fallback" || p.restored === "journal") {
    result.restored = p.restored
  }
  if (p.restored === "checkpoint" && Number.isSafeInteger(p.checkpointTick)) result.checkpointTick = p.checkpointTick
  if (typeof p.prefix === "string" && /^[a-f0-9]{64}$/.test(p.prefix)) result.prefix = p.prefix
  if ("priorSeed" in p) result.seedChanged = p.priorSeed !== p.seed
  else if (typeof p.seedChanged === "boolean") result.seedChanged = p.seedChanged
  return result
}
