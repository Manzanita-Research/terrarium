import { distribution } from "./metrics.ts"

export interface Trial {
  task: string
  epoch: number
  status: string
  success?: boolean
}

export interface TaskResult {
  task: string
  trials: number
  successes: number
  excluded: number
  limited: number
  stats: ReturnType<typeof distribution>
}

export interface Estimate {
  k: number
  value: number | null
  eligible: number
  total: number
  stats: ReturnType<typeof distribution>
}

function checkK(k: number) {
  if (!Number.isSafeInteger(k) || k < 1) throw new RangeError("k must be a positive integer")
}

/** Probability that all k attempts succeed when sampled without replacement. */
export function passK(successes: number, trials: number, k: number): number | null {
  checkK(k)
  if (!Number.isSafeInteger(trials) || trials < 0 || !Number.isSafeInteger(successes) ||
      successes < 0 || successes > trials) {
    throw new RangeError("Expected integer counts with 0 <= successes <= trials")
  }
  if (k > trials) return null
  if (k > successes) return 0
  if (successes === trials) return 1
  let probability = 1
  for (let i = 0; i < k; i++) probability *= (successes - i) / (trials - i)
  return probability
}

function summary(outcomes: number[], excluded: number, limited: number) {
  const successes = outcomes.reduce((sum, x) => sum + x, 0)
  return { trials: outcomes.length, successes, excluded, limited, stats: distribution(outcomes) }
}

/** Supply one actor configuration per call and one seed per task key. */
export function reliability(trials: readonly Trial[], ks: readonly number[] = [1, 2, 4, 5], planned: readonly string[] = []) {
  const groups = Map.groupBy(trials, t => t.task)
  const keys = new Set([...groups.keys(), ...planned])
  const all: number[] = []
  let totalLimited = 0
  const tasks: TaskResult[] = [...keys].sort().map(task => {
    const rows = groups.get(task) ?? []
    const epochs = new Set<number>()
    const outcomes: number[] = []
    let limited = 0
    for (const { epoch, status, success } of rows) {
      if (epochs.has(epoch)) throw new Error(`Duplicate trial for task ${task}, epoch ${epoch}`)
      epochs.add(epoch)
      if (status === "limited") {
        limited++
        outcomes.push(0)
      } else if (status === "completed" && typeof success === "boolean") {
        outcomes.push(Number(success))
      }
    }
    totalLimited += limited
    for (const outcome of outcomes) all.push(outcome)
    return { task, ...summary(outcomes, rows.length - outcomes.length, limited) }
  })

  // Each eligible task contributes one probability, regardless of its trial count.
  const results: Estimate[] = ks.map(k => {
    checkK(k)
    const probabilities = tasks.map(t => passK(t.successes, t.trials, k)).filter(p => p !== null)
    const stats = distribution(probabilities)
    return { k, value: stats.mean, eligible: stats.n, total: tasks.length, stats }
  })
  return { tasks, results, ...summary(all, trials.length - all.length, totalLimited) }
}

export function verdict(value:unknown) {
  return value===true || value===1 ? true : value===false || value===0 ? false : undefined
}

/** Use the same configuration keys as dashboard inventory. Allow older cells
 * without keys when the caller has ensured names uniquely identify configs. */
export function cellReliability(cells:readonly import("./sweep.ts").Cell[],ks?:readonly number[]) {
  const task=(c:typeof cells[number])=>JSON.stringify([c.scenario,c.seed,...c.scenarioKey?[c.scenarioKey]:[]])
  const planned=[...new Set(cells.map(task))]
  return [...Map.groupBy(cells,c=>c.actorKey??c.actor).values()].map(rows=>({
    actor:rows[0].actor,actorKey:rows[0].actorKey,...reliability(rows.map(c=>({
      task:task(c),epoch:c.epoch,status:c.status,success:verdict(c.scores.success),
    })),ks,planned),
  }))
}
