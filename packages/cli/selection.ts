import { experiment } from "../runner/identities.ts"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { Scenario, canonical, type Plan, type ScenarioData } from "../core/index.ts"
import type { LocalModels } from "../local/runtime.ts"
import type { ProjectWorld } from "./project.ts"

export interface Limits {
  ticks?: string, actions?: string, tokens?: string, wall?: string, scenario?: string, scenarios?: string,
  supplier?: string, judge?: string, voices?: string, seeds?: string, seed?: string
}

export function integer(raw: string) {
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw Error("Expected an integer, got " + raw)
  return Number(raw)
}

export function actorFor(entry: ProjectWorld, id: string, pool: LocalModels) {
  if (!Object.hasOwn(entry.actors, id)) throw Error("Unknown actor for this world " + id)
  const actor = entry.actors[id]
  return typeof actor === "function" ? actor(pool) : actor
}

export function oraclesFor(entry: ProjectWorld, data: ScenarioData, pool: LocalModels,
  command: "run" | "sweep" | "serve" | "fork", supplier?: string, judge?: string) {
  if (supplier !== undefined && !entry.supplierOptions) throw Error("--supplier is unavailable for " + entry.world.name)
  if (judge !== undefined && !entry.judgeModes?.includes(judge)) {
    throw Error(entry.judgeModes ? "Use --judge " + entry.judgeModes.join(", ") + " with " + entry.world.name :
      "--judge is unavailable for " + entry.world.name)
  }
  if (typeof entry.oracles === "function") return entry.oracles(data, { pool, command, supplier, judge })
  return entry.oracles ?? (entry.providers && { providers: entry.providers })
}

/** Give repeated names a copyable selector without changing persisted scenario identities. */
export function variants({ scenarios }: ProjectWorld) {
  const counts = new Map<string, number>()
  for (const { data } of scenarios) counts.set(data.name, (counts.get(data.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  return scenarios.map(({ data }) => {
    const { name } = data
    let id = name
    if (counts.get(name)! > 1) {
      let index = seen.get(name) ?? 0
      do { id = name + "#" + ++index } while (counts.has(id))
      seen.set(name, index)
    }
    return { id, data }
  })
}

async function readScenario(file: string): Promise<ScenarioData> {
  return JSON.parse(await readFile(file, "utf8"))
}

async function sources(entry: ProjectWorld, batch: boolean, opts: Limits, ticks?: number): Promise<ScenarioData[]> {
  if (opts.scenarios !== undefined) {
    if (!batch || opts.scenario !== undefined) throw Error("Use --scenarios DIR alone with sweep")
    const dir = opts.scenarios
    const names = (await readdir(dir, { withFileTypes: true })).filter(f => f.isFile() && f.name.endsWith(".json"))
      .map(f => f.name).sort()
    if (!names.length) throw Error("No scenarios in directory")
    return Promise.all(names.map(file => readScenario(join(dir, file))))
  }
  if (opts.scenario !== undefined) {
    const name = opts.scenario
    const matches = variants(entry).filter(v => v.id === name || v.data.name === name)
    if (matches.length) return matches.map(v => v.data)
    try {
      return [await readScenario(name)]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      throw Error("Unknown scenario or file " + name + ". Use terrarium list.")
    }
  }
  const plans = entry.defaultScenarios?.({ batch, supplier: opts.supplier, ticks }) ??
    (batch ? entry.scenarios : entry.scenarios.slice(0, 1))
  if (!plans.length) throw Error("Supply --scenario FILE for " + entry.world.name)
  return plans.map(plan => plan.data)
}

export async function plansFor(entry: ProjectWorld, batch: boolean, opts: Limits): Promise<Plan[]> {
  if (opts.voices !== undefined && !entry.voices) throw Error("--voices is unavailable for " + entry.world.name)
  const ticks = opts.ticks === undefined ? undefined : integer(opts.ticks)
  const data = await sources(entry, batch, opts, ticks)
  const specified = opts.seeds ?? opts.seed
  const defaults = batch && !opts.scenario && !opts.scenarios ? entry.sweepSeeds : undefined
  const seeds = specified?.split(",").map(integer) ?? defaults ?? [undefined]
  if (!seeds.length) throw Error("Supply at least one seed")
  // An explicit seed axis replaces the registered seed axis once per distinct plan.
  const templates = specified === undefined && !defaults ? data :
    [...new Map(data.map(row => [canonical({ ...experiment(row), seed: 0 }), row])).values()]
  const plans = seeds.flatMap(seed => templates.map(row => {
    const scenario = entry.voices ? entry.voices(row, opts.voices) : row
    const next: ScenarioData = { ...scenario, seed: seed ?? scenario.seed,
      budget: { ...scenario.budget,
        ...ticks !== undefined && { ticks },
        ...opts.actions && { actionsPerTick: integer(opts.actions) },
        ...opts.tokens && { tokens: integer(opts.tokens) },
        ...opts.wall && { wallMs: integer(opts.wall) },
      } }
    return Scenario(entry.world, entry.prepare?.(next) ?? next)
  }))
  if (!batch && plans.length !== 1) throw Error("Select one scenario variant from terrarium list or use sweep for multiple cells")
  if (new Set(plans.map(p => canonical(experiment(p.data)))).size !== plans.length) throw Error("Supply unique scenarios per seed")
  return plans
}
