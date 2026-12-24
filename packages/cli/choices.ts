import type { ProjectWorld } from "./project.ts"

export interface Choice {
  id: string
  tick: number
  actor: string
  reseed?: number
  supplier?: string
  judge?: string
  checkpoint?: false
}

/** A browser without a resolved registration has no local fork options. */
export function choices(world: string, entry?: ProjectWorld): string[] {
  return entry?.world.name === world ? Object.keys(entry.actors) : []
}
