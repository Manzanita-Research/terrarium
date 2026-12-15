import type { Bundle, Fact, Snapshot, Trace } from "../runner/types.ts"
import type { Run } from "./data.ts"
import { changes } from "./inspect.ts"

export interface Comparison {
  cut?: number
  final: number
  firstAction?: Difference
  firstState?: Difference
  firstScore?: Difference
}

export interface Difference {
  tick: number
  /** Zero-based within this tick's actor actions, including rejected attempts. */
  index?: number
  left?: Trace
  right?: Trace
  paths: string[]
}

function chain(e: Bundle["episode"], rows: readonly Run[]) {
  const limits = new Map([[e.id, Infinity]])
  const byId = new Map(rows.map(r => [r.id,r]))
  let limit = Infinity
  const remember = (id: string, tick: number) => {
    limit = Math.min(limit,tick)
    limits.set(id,limit)
    return byId.get(id)
  }
  let row = byId.get(e.id)
  if (e.parent) for (const link of [e.parent, ...e.parent.ancestors ?? []]) {
    if (limits.has(link.id)) break
    row = remember(link.id,link.tick)
  }
  while (row?.parent && row.cut !== undefined && !limits.has(row.parent)) row = remember(row.parent,row.cut)
  return limits
}

function sharedCut(a: Bundle["episode"], b: Bundle["episode"], rows: readonly Run[]) {
  if (a.id === b.id) return
  const right=chain(b,rows)
  for (const [id,tick] of chain(a,rows)) {
    const other=right.get(id)
    if (other !== undefined) return Math.min(tick,other)
  }
}

interface Tick {
  actions: Trace[]
  snapshot?: Snapshot
  scores?: Snapshot["scores"]
}

function timeline(bundle: Bundle) {
  const ticks = new Map<number, Tick>()
  function at(tick: number) {
    if (!ticks.has(tick)) ticks.set(tick, { actions: [] })
    return ticks.get(tick)!
  }
  // An interrupted turn may extend past the last measurement, even with no actions.
  let final = bundle.episode.ticks
  function include(row: Pick<Fact, "tick">) {
    final = Math.max(final, row.tick)
  }
  bundle.episode.turns.forEach(include)
  bundle.inputs.forEach(include)
  bundle.events.forEach(include)
  for (const row of bundle.trace) {
    include(row)
    if (row.kind === "action") at(row.tick).actions.push(row)
  }
  for (const point of bundle.scores.curve) {
    include(point)
    at(point.tick).scores = point.values
  }
  for (const snapshot of bundle.snapshots) {
    include(snapshot)
    const tick = at(snapshot.tick)
    tick.snapshot = snapshot
    tick.scores = snapshot.scores ?? tick.scores
  }
  return { ticks, final }
}

function paths(a: unknown, b: unknown) {
  // JSON represents both signed zeros as 0. changes already ignores key order.
  return changes(a, b).filter(c => c.before !== c.after).map(c => c.path)
}

const command = ({ operation, input, outcome }: Trace) => ({ operation, input, outcome })
const state = ({ visible, grader, byRole }: Snapshot) => ({ visible, grader, ...byRole && {byRole} })

function actionDifference(tick: number, a: Trace[] = [], b: Trace[] = []): Difference | undefined {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index], right = b[index]
    const diff = left && right ? paths(command(left), command(right)) : ["action"]
    if (diff.length) return { tick, index, left, right, paths: diff }
  }
}

/** Compare recorded decisions and settlements independently, after any shared prefix. */
export function compare(a: Bundle, b: Bundle, rows: readonly Run[] = []): Comparison {
  const cut = sharedCut(a.episode, b.episode, rows)
  const left = timeline(a), right = timeline(b)
  const result: Comparison = { final: Math.max(left.final, right.final) }
  if (cut !== undefined) result.cut = cut
  const ticks = new Set([...left.ticks.keys(), ...right.ticks.keys()])
  for (const tick of [...ticks].sort((a, b) => a - b)) {
    if (tick <= (cut ?? -1)) continue
    const l = left.ticks.get(tick), r = right.ticks.get(tick)
    if (!result.firstAction) {
      const diff = actionDifference(tick, l?.actions, r?.actions)
      if (diff) result.firstAction = diff
    }
    // An omitted command is observable. A missing close leaves the state unknown.
    if (!result.firstState && l?.snapshot && r?.snapshot) {
      const diff = paths(state(l.snapshot), state(r.snapshot))
      if (diff.length) result.firstState = { tick, paths: diff }
    }
    if (!result.firstScore && l?.scores && r?.scores) {
      const diff = paths({ scores: l.scores }, { scores: r.scores })
      if (diff.length) result.firstScore = { tick, paths: diff }
    }
    if (result.firstAction && result.firstState && result.firstScore) break
  }
  return result
}

export interface Node {
  run: Run
  depth: number
  missingParent?: string
  cycle?: boolean
}

function branchOrder(a: Run, b: Run) {
  return (a.cut ?? Infinity) - (b.cut ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function lineage(rows: readonly Run[], id: string): Node[] {
  const runs = new Map(rows.map(run => [run.id, run]))
  const selected = runs.get(id)
  if (!selected) return []
  const children = Map.groupBy(rows, run => run.parent)
  const ancestors = new Set<Run>()
  const cycle = new Set<Run>()
  let root = selected
  while (root.parent !== undefined) {
    if (ancestors.has(root)) {
      // Break the loop at the same node regardless of which descendant was selected.
      const chain = [...ancestors]
      for (const run of chain.slice(chain.indexOf(root))) {
        cycle.add(run)
        if (branchOrder(run, root) < 0) root = run
      }
      break
    }
    ancestors.add(root)
    const parent = runs.get(root.parent)
    if (!parent) break
    root = parent
  }

  const result: Node[] = []
  const pending: Node[] = []
  function pushChildren(parent: string, depth: number) {
    for (const run of (children.get(parent) ?? []).toSorted(branchOrder).reverse()) {
      pending.push({ run, depth })
    }
  }
  // Siblings may still name the same parent after its bundle has been removed.
  if (root.parent !== undefined && !runs.has(root.parent)) pushChildren(root.parent, 0)
  else pending.push({ run: root, depth: 0 })
  const seen = new Set<string>()
  while (pending.length) {
    const node = pending.pop()!
    const { run, depth } = node
    if (seen.has(run.id)) continue
    seen.add(run.id)
    if (cycle.has(run)) node.cycle = true
    if (run.parent !== undefined && !runs.has(run.parent)) node.missingParent = run.parent
    result.push(node)
    pushChildren(run.id, depth + 1)
  }
  return result
}
