import { createHash } from "node:crypto"
import { Effect, Result } from "effect"
import { canonical, json, type Plan } from "../core/index.ts"
import { listBundles, markRunning, readBundle, saveBundle } from "../store/index.ts"
import { distribution } from "./metrics.ts"
import { run } from "./run.ts"
import type { Actor, Bundle, Scores } from "./types.ts"

export interface Matrix {
  scenarios: readonly Plan[]
  actors: readonly Actor[]
  epochs?: number
  concurrency?: number
  root: string
  onCell?: (cell: Cell) => void
}
export interface Cell {
  id: string
  epoch: number
  actor: string
  seed: number
  scenario: string
  status: Bundle["episode"]["status"] | "corrupt" | "unsupported" | "incomplete"
  reason: string
  ticks: number
  scores: Scores
  skipped: boolean
}

export function cellId(plan: Plan, actor: Actor, epoch = 1) {
  const key = canonical({ schema: 1, world: plan.world.name, version: plan.world.version,
    scenario: plan.data, epoch, actor: actor.name, role: actor.role, config: actor.config ?? null })
  return "run-" + createHash("sha256").update(key).digest("hex").slice(0, 24)
}

function pending({ world, data }: Plan, actor: Actor, epoch: number, id: string): Bundle["episode"] {
  return {
    schema: 1, world: world.name, version: world.version, id, epoch, scenario: data, ticks: 0, turns: [],
    actor: actor.name, actorConfig: json(actor.config ?? { type: "scripted", name: actor.name }),
    role: actor.role ?? Object.keys(world.roles)[0], durationMs: 0, status: "abandoned", reason: "in-progress",
    graders: world.graders.map(({ name, kind, higherIsBetter }) => ({ name, kind, higherIsBetter })),
  }
}

export function matrix({ actors, scenarios, epochs = 1, concurrency = 1 }: Matrix) {
  if (![epochs, concurrency].every(n => Number.isSafeInteger(n) && n >= 1)) throw new RangeError("Invalid sweep dimensions")
  const cells = actors.flatMap(actor => scenarios.flatMap(plan => Array.from({ length: epochs }, (_, i) =>
    ({ plan, actor, epoch: i + 1, id: cellId(plan, actor, i + 1) }))))
  if (!cells.length || new Set(cells.map(c => c.id)).size !== cells.length) throw new Error("Empty or duplicate sweep cells")
  return cells
}

export function sweep(options: Matrix) {
  const { root, concurrency = 1 } = options
  return Effect.gen(function* () {
    const jobs = matrix(options)
    const stored = yield* Effect.tryPromise(() => listBundles(root))
    const prior = new Map(stored.map(r => [r.id, r]))
    return yield* Effect.forEach(jobs, ({ plan, actor, epoch, id }) => Effect.gen(function* () {
      const prev = prior.get(id)
      const result = (status: Cell["status"], reason: string, skipped: boolean, ticks = 0, scores: Scores = {}) => {
        const cell: Cell = { id, actor: actor.name, epoch, seed: plan.data.seed, scenario: plan.data.name,
          status, reason, ticks, scores, skipped }
        options.onCell?.(cell)
        return cell
      }
      if (prev?.status === "corrupt" || prev?.status === "unsupported") {
        return result(prev.status, prev.error ?? "unreadable", true)
      }
      if (prev?.status === "ready" && ["completed", "limited"].includes(prev.episode!.status)) {
        const { episode, scores } = yield* Effect.tryPromise(() => readBundle(root, id))
        return result(episode.status, episode.reason, true, episode.ticks, scores.final)
      }
      const marker = pending(plan, actor, epoch, id)
      yield* Effect.tryPromise(() => markRunning(root, marker))
      const attempted = yield* run(plan, actor, { id, epoch }).pipe(Effect.result)
      const bundle: Bundle = Result.isSuccess(attempted) ? attempted.success : attempted.failure.bundle ?? {
        episode: { ...marker, status: "failed", reason: "setup-error" },
        snapshots: [], inputs: [], events: [], scores: { curve: [], final: {} }, trace: [],
      }
      yield* Effect.tryPromise(() => saveBundle(root, bundle))
      return result(bundle.episode.status, bundle.episode.reason, false, bundle.episode.ticks, bundle.scores.final)
    }), { concurrency })
  })
}

export function summary(cells: readonly Cell[], grader: string) {
  return [...Map.groupBy(cells, c => canonical([c.scenario, c.actor]))].map(([, group]) => {
    const samples = group.filter(c => c.status === "completed" && typeof c.scores[grader] === "number")
    return {
      scenario: group[0].scenario, actor: group[0].actor, grader, planned: group.length,
      incomplete: group.length - samples.length, ...distribution(samples.map(c => Number(c.scores[grader]))),
    }
  })
}
