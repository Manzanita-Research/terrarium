import type { Prices } from "../runner/metrics.ts"
import type { Plan, ScenarioData, World } from "../core/index.ts"
import type { Actor, OracleOptions } from "../runner/types.ts"
import type { LocalId, LocalModels } from "../local/runtime.ts"

import { choices } from "./choices.ts"

export interface Option { id: string, label: string }

export interface ProjectWorld {
  world: World
  scenarios: readonly Plan[]
  actors: Readonly<Record<string, Actor | ((pool: LocalModels) => Actor)>>
  labels?: Readonly<Record<string, string>>
  providers?: OracleOptions["providers"]
  oracles?: OracleOptions | ((scenario: ScenarioData, context: {
    pool: LocalModels, supplier?: string, judge?: string, command: "run" | "sweep" | "fork" | "serve"
  }) => OracleOptions | undefined)

  /** Optional application defaults and local integrations. */
  defaultActors?: (scenario: ScenarioData, batch: boolean) => readonly string[]
  defaultScenarios?: (options: { batch: boolean, supplier?: string, ticks?: number }) => readonly Plan[]
  sweepSeeds?: readonly number[]
  voices?: (data: ScenarioData, mode?: string) => ScenarioData
  supplierOptions?: (scenario: ScenarioData) => Option[]
  claudeModels?: readonly LocalId[]
  /** Modes accepted by --judge. Omit to reject the option. */
  judgeModes?: readonly string[]
  /** Keep initial facts consistent after seed and budget overrides. */
  prepare?: (data: ScenarioData) => ScenarioData
}

export interface Project {
  readonly prices?: Prices
  readonly worlds: readonly ProjectWorld[]
  lookup(name?: string, version?: string): ProjectWorld
  choices(worldName: string, version: string): Option[]
  supplierOptions(worldName: string, scenario: ScenarioData): Option[]
}

export function defineProject({ worlds, prices }: { worlds: readonly ProjectWorld[], prices?: Prices }): Project {
  if (!worlds.length) throw Error("Register at least one world")
  const registry = new Map<string, ProjectWorld>()
  for (const entry of worlds) {
    const { world, scenarios, actors } = entry
    const key = world.name.toLowerCase()
    if (registry.has(key)) throw Error("Duplicate world " + world.name)
    if (entry.providers && entry.oracles) throw Error("Choose providers or oracles for " + world.name)
    if (scenarios.some(plan => plan.world !== world)) throw Error("Expected scenarios for " + world.name)
    for (const id of Object.keys(actors)) {
      if (!id.trim() || id.includes(",")) throw Error("Invalid actor ID for " + world.name)
    }
    registry.set(key, entry)
  }
  return {
    worlds, prices,
    lookup(name = worlds[0].world.name, version) {
      const entry = registry.get(name.toLowerCase())
      if (!entry) throw Error("Unknown world " + name + ". Check --project or use terrarium list.")
      if (version !== undefined && (entry.world.name !== name || entry.world.version !== version)) {
        throw Error("Expected the original world " + name + "@" + version)
      }
      return entry
    },
    choices(name, version) {
      const entry = registry.get(name.toLowerCase())
      if (!entry || entry.world.version !== version) return []
      return choices(name, entry).map(id => {
        const actor = entry.actors[id]
        const label = entry.labels && Object.hasOwn(entry.labels, id) ? entry.labels[id] :
          typeof actor === "function" ? id : actor.metadata?.label ?? actor.name
        return { id, label }
      })
    },
    supplierOptions(name, scenario) {
      const entry = registry.get(name.toLowerCase())
      return entry?.world.name === name ? entry.supplierOptions?.(scenario) ?? [] : []
    },
  }
}

/** Only an explicit, trusted CLI path can select executable project code. */
export async function loadProject(path?: string): Promise<Project> {
  if (path === undefined) return (await import("../../examples/catalog.ts")).default
  if (!path) throw Error("Supply a file for --project")
  const { pathToFileURL } = await import("node:url")
  const module = await import(pathToFileURL(path).href)
  const project = module.default
  if (!Array.isArray(project?.worlds) || typeof project.lookup !== "function" || typeof project.choices !== "function") {
    throw Error("Expected export default defineProject({ worlds: [...] }) in " + path)
  }
  return project
}
