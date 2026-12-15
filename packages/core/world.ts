import { worldMetadata, type WorldMetadata } from "./metadata.ts"
import type * as D from "@alchemy.run/domain"
import type { Effect, Layer } from "effect"
import { Schema as S } from "effect"
import type { AnyOracle } from "./oracle.ts"
import type { Random } from "./random.ts"
import { ScenarioData, frozen, fromRun, json, type SeedEvent } from "./scenario.ts"
import { validateRole, type RoleApi, type compose } from "./model.ts"

export type Operation = { readonly _tag: string }
export type Work<A = void> = Effect.Effect<A, unknown, unknown>
export interface PhaseContext<C> {
  readonly tick: number
  readonly config: C
  readonly random: Random
  readonly oracleEnabled: (name: string) => boolean
  /** Run a private command, uniquely named by this phase and a target key. */
  write(target: string, command: Operation): Work
  after(ticks: number, target: string, command: Operation): Work
}
export interface Phase<C> {
  name: string
  run(ctx: PhaseContext<C>): Work
}
export function Phase<C>(name: string, run: Phase<C>["run"]): Phase<C> {
  return { name, run }
}

export interface Observation {
  readonly visible: unknown
  readonly grader: unknown
}
export interface Grader<T> {
  readonly name: string
  readonly kind: "score" | "check" | "judge"
  readonly oracle?: AnyOracle
  readonly higherIsBetter: boolean
  /** Restrict credit for a score to a single role in a multi-seat world. */
  readonly role?:string
  readonly evaluate: (state: T) => number | boolean | undefined
}
export function Score<T>(name: string, read: (state: T) => number, higherIsBetter = true): Grader<T> {
  return { name, kind: "score", higherIsBetter, evaluate: read }
}
export function Check<T>(name: string, read: (state: T) => boolean): Grader<T> {
  return { name, kind: "check", higherIsBetter: true, evaluate: read }
}

/** A Judge reads only the validated verdict that landed through its Oracle.
 * An absent verdict is unscored, including on the opening snapshot. */
export function Judge<T>(oracle: AnyOracle, read: (state:T) => number | undefined):Grader<T> {
  return { name:oracle.name, kind:"judge", oracle, higherIsBetter:true, evaluate:read }
}

export type Parts = { model: D.Model.Any, History: ReturnType<typeof compose>["History"] }
export type TurnMode="solo"|"simultaneous"
export interface Definition<C, T extends Observation> extends Parts {
  readonly metadata?: WorldMetadata
  /** Simultaneous worlds expose visible state keyed by role and keep submissions
   * sealed in domain state until the runner has collected every seat. */
  readonly turnMode?:TurnMode
  readonly version: string
  readonly config: S.Codec<C, unknown>
  /** Cross-check the decoded configuration against the other validated scenario fields. */
  readonly validateScenario?: (data:ScenarioData,config:C)=>void
  readonly roles: Readonly<Record<string, RoleApi>>
  /** Private read models can never be added to a role, even if they also use Gate. */
  readonly oracles?: readonly AnyOracle[]
  readonly graderViews?: readonly D.View.Any[]
  readonly handlers: Layer.Layer<never, unknown, unknown>
  readonly unitMs: number
  readonly startMs?: number
  /** Opt in only when every deferred write lives in the Terrarium clock. */
  readonly checkpointable?: boolean
  readonly scenarioVersions?: readonly string[]
  readonly phases: readonly Phase<C>[]
  readonly observe: Work<T>
  readonly graders: readonly Grader<T>[]
  readonly stop?: (state: T, tick: number, config: C) => string | undefined
}

// Erase the private state and config only after their consumers have been checked together.
export interface World extends Parts {
  readonly metadata?: WorldMetadata
  readonly turnMode:TurnMode
  readonly name: string
  readonly version: string
  readonly oracles: readonly AnyOracle[]
  readonly checkpointable: boolean
  readonly scenarioVersions?: readonly string[]
  readonly roles: Definition<unknown, Observation>["roles"]
  readonly handlers: Definition<unknown, Observation>["handlers"]
  readonly unitMs: number
  readonly startMs: number
  readonly observe: Work<Observation>
  readonly graders: readonly Grader<Observation>[]
  prepare(config: unknown): {
    readonly phases: readonly Phase<unknown>[]
    readonly config: unknown
    validateScenario?(data:ScenarioData):void
    stop(state: Observation, tick: number): string | undefined
  }
}

function unique(kind: string, names: string[]) {
  if (new Set(names).size !== names.length || names.some(n => !n || n.includes("/"))) {
    throw new Error("Expected unique nonempty " + kind + " names without /")
  }
}

export function World<C, T extends Observation>(spec: Definition<C, T>): World {
  unique("phase", spec.phases.map(p => p.name))
  unique("oracle", (spec.oracles ?? []).map(o => o.name))
  unique("grader", spec.graders.map(g => g.name))
  for(const grader of spec.graders) if(grader.kind==="judge" && (!grader.oracle || !spec.oracles?.includes(grader.oracle))) {
    throw new Error("Judge needs its registered Oracle "+grader.name)
  }
  if (!Number.isSafeInteger(spec.unitMs) || spec.unitMs <= 0) throw new Error("Invalid clock unit")
  if (!Object.keys(spec.roles).length) throw new Error("World needs a role")
  unique("role", Object.keys(spec.roles))
  for(const g of spec.graders) if(g.role!==undefined && !Object.hasOwn(spec.roles,g.role)) {
    throw new Error("Unknown grader role "+g.role)
  }
  for (const api of Object.values(spec.roles)) {
    validateRole(spec.model, api)
    for (const view of spec.graderViews ?? []) {
      if (!spec.model.views.includes(view)) throw new Error("Unknown grader view " + view.viewName)
      if (api.serves.includes(view)) throw new Error("Private grader view " + view.viewName)
    }
  }
  return {
    ...spec.metadata && { metadata: frozen(worldMetadata(spec.metadata)) },
    name: spec.model.modelName, turnMode:spec.turnMode??"solo", version: spec.version, model: spec.model, History: spec.History,
    checkpointable: spec.checkpointable ?? false, scenarioVersions: spec.scenarioVersions,
    roles: spec.roles, oracles: spec.oracles ?? [], handlers: spec.handlers, observe: spec.observe,
    unitMs: spec.unitMs, startMs: spec.startMs ?? 0,
    graders: spec.graders as readonly Grader<Observation>[],
    prepare(raw) {
      const config = frozen(S.decodeUnknownSync(spec.config)(raw))
      return {
        config, phases: spec.phases,
        validateScenario:data=>spec.validateScenario?.(data,config),
        stop: (state, tick) => spec.stop?.(state as T, tick, config),
      }
    },
  }
}

export interface Plan { readonly world: World, readonly data: ScenarioData }
export const Scenario = Object.assign(plan, { fromRun })
function plan(world: World, fields: ScenarioData): Plan {
  const data = frozen(S.decodeUnknownSync(ScenarioData)(json(fields)))
  if (world.scenarioVersions && !world.scenarioVersions.includes(data.version)) {
    throw new Error("Unsupported scenario version " + data.version)
  }
  const prepared=world.prepare(data.config)
  for (const [name, profile] of Object.entries(data.oracles ?? {})) {
    if (!world.oracles.some(o => o.name === name && o.version === profile.version)) {
      throw new Error("Unknown oracle or version " + name + "@" + profile.version)
    }
  }
  data.given.forEach((item, i) => startingFact(world, item, i))
  prepared.validateScenario?.(data)
  return { world, data }
}

export function startingFact(world: World, item: SeedEvent, i: number) {
  const agg = world.model.aggregates.find(a => a.aggregateName === item.aggregate)
  const raw = item.event
  const tag = raw && typeof raw === "object" && "_tag" in raw && raw._tag
  const type = agg?.definition.events.find(e => e.tag === tag)
  if (!agg || !type || ["Clock", "Episode", "TickMarker"].includes(item.aggregate)) {
    throw new Error(`Invalid starting fact ${i} for ${item.aggregate}`)
  }
  S.decodeUnknownSync(agg.definition.id as S.Codec<string>)(item.id)
  const event = S.decodeUnknownSync(type as unknown as S.Codec<Operation>)(raw)
  return { agg, event }
}
