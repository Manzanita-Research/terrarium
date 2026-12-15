import { createHash } from "node:crypto"
import { Effect, Result, Semaphore } from "effect"
import { canonical, json, type Plan } from "../core/index.ts"
import { listBundles, markRunning, readBundle, responseCache, saveBundle } from "../store/index.ts"
import { distribution } from "./metrics.ts"
import { descriptions, experiment, groupKeys } from "./identities.ts"
import { oracleConfig } from "./oracles.ts"
import { run } from "./run.ts"
import type { Actor, Bundle, OracleOptions, Scores } from "./types.ts"

export interface Matrix {
  scenarios: readonly Plan[]
  actors: readonly Actor[]
  epochs?: number
  concurrency?: number
  root: string
  oracles?: OracleOptions | ((plan: Plan) => OracleOptions | undefined)
  retryFailed?: boolean
  onCell?: (cell: Cell) => void
}
export interface Cell {
  id: string
  epoch: number
  actor: string
  seed: number
  scenario: string
  actorKey?: string
  scenarioKey?: string
  status: Bundle["episode"]["status"] | "corrupt" | "unsupported" | "incomplete"
  reason: string
  ticks: number
  scores: Scores
  skipped: boolean
}

export function cellId(plan: Plan, actor: Actor, epoch = 1, oracles?: OracleOptions) {
  const key = canonical({ schema: 1, world: plan.world.name, version: plan.world.version,
    oracles: oracleConfig(plan.data, oracles), scenario: experiment(plan.data), ...actor.metadata?.parameters && {parameters:actor.metadata.parameters}, epoch, actor: actor.name, role: actor.role, config: actor.config ?? null })
  return "run-" + createHash("sha256").update(key).digest("hex").slice(0, 24)
}

function pending({ world, data }: Plan, actor: Actor, epoch: number, id: string): Bundle["episode"] {
  return {
    ...descriptions(world, actor),
    ...world.turnMode==="simultaneous" && {turnMode:"simultaneous" as const},
    schema: 1, world: world.name, version: world.version, unitMs: world.unitMs, id, epoch, scenario: data, ticks: 0, turns: [],
    actor: actor.name, actorConfig: json(actor.config ?? { type: "scripted", name: actor.name }),
    role: actor.role ?? Object.keys(world.roles)[0], durationMs: 0, status: "abandoned", reason: "in-progress",
    graders: world.graders.map(({ name, kind, higherIsBetter, role }) => ({ name, kind, higherIsBetter, ...role && {role} })),
  }
}

export function matrix({ actors, scenarios, oracles, epochs = 1, concurrency = 1 }: Matrix) {
  if (![epochs, concurrency].every(n => Number.isSafeInteger(n) && n >= 1)) throw new RangeError("Invalid sweep dimensions")
  const plans = scenarios.map(plan => ({plan, providers: typeof oracles === "function" ? oracles(plan) : oracles}))
  const cells = actors.flatMap(actor => plans.flatMap(({plan, providers}) => Array.from({ length: epochs }, (_, i) =>
    ({ plan, actor, providers, epoch: i + 1, id: cellId(plan, actor, i + 1, providers) }))))
  if (!cells.length || new Set(cells.map(c => c.id)).size !== cells.length) throw new Error("Empty or duplicate sweep cells")
  return cells
}

export function sweep(options: Matrix) {
  const { root, concurrency = 1 } = options
  return Effect.gen(function* () {
    const jobs = matrix(options)
    const stored = yield* Effect.tryPromise(() => listBundles(root))
    const prior = new Map(stored.map(r => [r.id, r]))
    const locks = new Map<object, ReturnType<typeof Semaphore.makeUnsafe>>()
    const work = ({ plan, actor, providers, epoch, id }: typeof jobs[number]) => Effect.gen(function* () {
      const prev = prior.get(id)
      const marker = pending(plan, actor, epoch, id)
      const profile = oracleConfig(plan.data, providers)
      if (profile) marker.oracleConfig = profile
      const result = (status: Cell["status"], reason: string, skipped: boolean, ticks = 0, scores: Scores = {}) => {
        const cell: Cell = { id, ...groupKeys(marker), actor: actor.name, epoch, seed: plan.data.seed, scenario: plan.data.name,
          status, reason, ticks, scores, skipped }
        options.onCell?.(cell)
        return cell
      }
      if (prev?.status === "corrupt" || prev?.status === "unsupported") {
        return result(prev.status, prev.error ?? "unreadable", true)
      }
      if (prev?.status === "ready" && (["completed", "limited"].includes(prev.episode!.status) ||
          (!options.retryFailed && prev.episode!.status === "failed"))) {
        const { episode, scores } = yield* Effect.tryPromise(() => readBundle(root, id))
        return result(episode.status, episode.reason, true, episode.ticks, scores.final)
      }
      yield* Effect.tryPromise(() => markRunning(root, marker))
      const cache = responseCache(root, id)
      const attempted = yield* run(plan, actor, { id, epoch, responseCache: cache, oracles: providers }).pipe(Effect.result)
      const bundle: Bundle = Result.isSuccess(attempted) ? attempted.success : attempted.failure.bundle ?? {
        episode: { ...marker, status: "failed", reason: "setup-error" },
        snapshots: [], inputs: [], events: [], scores: { curve: [], final: {} }, trace: [],
      }
      yield* Effect.tryPromise(() => saveBundle(root, bundle))
      if (bundle.episode.status === "completed" || bundle.episode.status === "limited") {
        yield* Effect.tryPromise(() => cache.clear())
      }
      return result(bundle.episode.status, bundle.episode.reason, false, bundle.episode.ticks, bundle.scores.final)
    })
    return yield* Effect.forEach(jobs, job => {
      const resource = job.actor.exclusiveResource
      if (!resource) return work(job)
      const lock = locks.get(resource) ?? Semaphore.makeUnsafe(1)
      locks.set(resource, lock)
      return lock.withPermits(1)(work(job))
    }, { concurrency })
  })
}

export function summary(cells: readonly Cell[], grader: string) {
  return [...Map.groupBy(cells, c => canonical([c.scenarioKey ?? c.scenario, c.actorKey ?? c.actor]))].map(([, group]) => {
    const samples = group.filter(c => c.status === "completed" &&
      (typeof c.scores[grader] === "number" || typeof c.scores[grader] === "boolean"))
    return {
      scenario: group[0].scenario, actor: group[0].actor, grader, planned: group.length,
      limited: group.filter(c => c.status === "limited").length,
      failed: group.filter(c => c.status === "failed").length,
      incomplete: group.filter(c => !["completed", "limited", "failed"].includes(c.status)).length,
      ...distribution(samples.map(c => Number(c.scores[grader]))),
    }
  })
}
