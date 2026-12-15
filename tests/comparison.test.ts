import assert from "node:assert/strict"
import { test } from "node:test"
import { compare, lineage } from "../packages/dashboard/comparison.ts"
import type { Run } from "../packages/dashboard/data.ts"
import type { Bundle, Snapshot, Trace } from "../packages/runner/types.ts"
import { readBundle } from "../packages/store/index.ts"

const kiosk = await readBundle("fixtures/runs", "run-91f6868cf8300ba6af2269aa")

function action(tick: number, operation: string, input: Trace["input"] = {}): Trace {
  return { ...kiosk.trace[2], step: tick, turn: tick, tick, operation, input }
}

function close(tick: number, cash = 10, score = 1): Snapshot {
  return { tick, visible: { wallet: [{ cash }] }, grader: { stock: 5 }, eventCount: tick, scores: { worth: score } }
}

function bundle(id: string, trace: Trace[] = [], snapshots: Snapshot[] = []): Bundle {
  const ticks = snapshots.reduce((last, s) => Math.max(last, s.tick), 0)
  return {
    episode: { ...kiosk.episode, id, ticks, turns: [] },
    inputs: [], events: [], trace, snapshots,
    scores: { final: {}, curve: snapshots.map(s => ({ tick: s.tick, values: s.scores })) },
  }
}

function fork(child: Bundle, id: string, tick: number): Bundle {
  const parent = { id, tick, seed: 42, policy: "reseed" as const, actor: "original",
    worldVersion: "1", scenarioVersion: "1", priorSeed: 1, remaining: { ticks: 10 }, prefix: "", restored: "journal" as const }
  const episode = { ...child.episode, parent }
  return { ...child, episode }
}

test("Kiosk decisions survive new step IDs, actor, model, reads, timings and envelope metadata", () => {
  const before = structuredClone(kiosk)
  const other = structuredClone(kiosk)
  other.episode.id = "second"
  other.episode.actor = "replacement"
  other.episode.actorConfig = { model: "other" }
  other.trace = other.trace.filter(t => t.kind !== "read").map((t, i) => ({
    ...t, step: i + 1, commandId: "other/" + i, actor: "replacement", startMs: i, durationMs: 12,
    operation: t.kind === "model" ? "other" : t.operation, callId: "new", output: null,
  }))
  other.events[0].envelope.at++
  other.snapshots[0].eventCount++
  assert.deepEqual(compare(kiosk, other), { final: 6 })
  assert.deepEqual(kiosk, before)
})

test("the rejected Kiosk order differs from the same command accepted, even without an input record", () => {
  const order = kiosk.trace[18]
  assert.equal(order.outcome, "InsufficientFunds")
  const accepted = { ...order, outcome: "accepted" }
  const other = { ...kiosk, trace: kiosk.trace.with(18, accepted) }
  assert.deepEqual(compare(kiosk, other), {
    final: 6, firstAction: { tick: 4, index: 0, left: order, right: accepted, paths: ["outcome"] },
  })
})

test("action index ignores reads and implicit boundaries but counts explicit EndTurn and omission", () => {
  const buy = action(1, "Buy"), end = action(1, "EndTurn")
  const read = { ...buy, kind: "read" as const, outcome: "SeatError" }
  const explicit = bundle("a", [read, buy, read, end])
  const implicit = bundle("b", [buy, { ...end, kind: "system" }])
  assert.deepEqual(compare(explicit, implicit).firstAction,
    { tick: 1, index: 1, left: end, right: undefined, paths: ["action"] })
  const sell = action(1, "Sell")
  assert.deepEqual(compare(explicit, bundle("c", [buy, sell])).firstAction,
    { tick: 1, index: 1, left: end, right: sell, paths: ["operation"] })
})

test("nested inputs ignore key order and signed zero, preserving array positions", () => {
  const a = action(2, "Order", { items: [{ name: "a", units: 1 }, 2], cost: -0 })
  const b = action(2, "Order", { cost: 0, items: [{ units: 1, name: "a" }, 2] })
  assert.deepEqual(compare(bundle("a", [a]), bundle("b", [b])), { final: 2 })
  const c = action(2, "Order", { cost: 0, items: [{ units: 3, name: "a" }, 2] })
  assert.deepEqual(compare(bundle("a", [a]), bundle("c", [c])).firstAction?.paths, ["input.items[0].units"])
})

test("either order of parent and child skips through the cut and finds independent first differences", () => {
  const buy = action(3, "Buy"), wait = action(3, "EndTurn")
  const a = bundle("a", [action(2, "A"), buy], [close(2), close(3), close(4), close(5)])
  const b = fork(bundle("b", [action(2, "B"), wait], [
    close(2, 0, 0), close(3), { ...close(4, 7), grader: { stock: 6 } }, close(5, 7, 2),
  ]), "a", 2)
  const expected = {
    cut: 2, final: 5,
    firstState: { tick: 4, paths: ["grader.stock", "visible.wallet[0].cash"] },
    firstScore: { tick: 5, paths: ["scores.worth"] },
  }
  const first = { tick: 3, index: 0, paths: ["operation"] }
  assert.deepEqual(compare(a, b), { ...expected, firstAction: { ...first, left: buy, right: wait } })
  assert.deepEqual(compare(b, a), { ...expected, firstAction: { ...first, left: wait, right: buy } })
})

test("siblings share the earlier of their two cuts, including zero. Unrelated runs start at zero", () => {
  const a = bundle("a", [], [close(0), close(1)])
  const b = bundle("b", [], [close(0, 9, 0), close(1)])
  const left = fork(a, "root", 0)
  assert.deepEqual(compare(left, fork(b, "root", 0)), { cut: 0, final: 1 })
  const expected = {
    final: 1, firstState: { tick: 0, paths: ["visible.wallet[0].cash"] },
    firstScore: { tick: 0, paths: ["scores.worth"] },
  }
  assert.deepEqual(compare(a, b), expected)
  assert.deepEqual(compare(left, fork(b, "root", 1)), { cut: 0, final: 1 })
  assert.deepEqual(compare(left, fork(b, "other", 0)), expected)
})

test("a child outlives its parent and can have an unsettled final action", () => {
  const a = bundle("a", [], [close(1), close(2)])
  const row = action(3, "Refill")
  const b = fork(bundle("b", [row, action(5, "Buy")], [close(1), close(2), close(3)]), "a", 1)
  assert.deepEqual(compare(a, b), {
    cut: 1, final: 5, firstAction: { tick: 3, index: 0, left: undefined, right: row, paths: ["action"] },
  })
  assert.equal(compare(b, a).final, 5)
})

test("a later command with the same step and turn cannot fill a gap in the current tick", () => {
  const buy = action(2, "Buy")
  const later = { ...buy, tick: 4 }
  assert.deepEqual(compare(bundle("a", [buy]), bundle("b", [later])), {
    final: 4, firstAction: { tick: 2, index: 0, left: buy, right: undefined, paths: ["action"] },
  })
})

test("sparse closes compare only at matching ticks. A curve can supply a score without state", () => {
  const a = bundle("a", [], [close(1), close(3), close(7, 0)])
  const b = bundle("b", [], [close(7, 9), close(2, 2), { ...close(3), grader: { stock: 0 } }])
  b.scores.curve.push({ tick: 1, values: { worth: 1, solvent: false } })
  assert.deepEqual(compare(a, b), {
    final: 7, firstState: { tick: 3, paths: ["grader.stock"] },
    firstScore: { tick: 1, paths: ["scores.solvent"] },
  })
  b.snapshots = []
  b.scores.curve = []
  b.scores.final = { worth: 99 }
  assert.deepEqual(compare(a, b), { final: 7 })
})

test("an interrupted turn with only facts still extends the timeline", () => {
  const partial = bundle("partial")
  partial.events.push({ ...kiosk.events[0], tick: 1 })
  assert.deepEqual(compare(partial, bundle("empty")), { final: 1 })
})

function run(id: string, parent?: string, cut?: number): Run {
  return { id, parent, cut, status: "completed" }
}

test("selecting a leaf visits only its family in depth-first cut and ID order", () => {
  const root = run("root"), a = run("a", "root", 3), b = run("b", "root", 3)
  const early = run("z", "root", 0), leaf = run("leaf", "a", 4)
  const rows = Object.freeze([leaf, b, run("unrelated"), root, a, early, run("other", "unrelated", 1)])
  const expected = [
    { run: root, depth: 0 }, { run: early, depth: 1 }, { run: a, depth: 1 },
    { run: leaf, depth: 2 }, { run: b, depth: 1 },
  ]
  assert.deepEqual(lineage(rows, "leaf"), expected)
  assert.deepEqual(lineage([...rows].reverse(), "root"), expected)
  assert.deepEqual(lineage(rows, "unknown"), [])
})

test("missing ancestor marks its available children while keeping their descendants", () => {
  const a = run("a", "gone", 2), b = run("b", "gone", 3), leaf = run("leaf", "a", 5)
  const rows = [leaf, b, run("other", "elsewhere"), a]
  assert.deepEqual(lineage(rows, "leaf"), [
    { run: a, depth: 0, missingParent: "gone" }, { run: leaf, depth: 1 },
    { run: b, depth: 0, missingParent: "gone" },
  ])
  assert.deepEqual(lineage(rows, "gone"), [])
})

test("cycles have a stable starting point, mark only the loop and visit each node once", () => {
  const a = run("a", "b", 1), b = run("b", "a", 2), leaf = run("leaf", "b", 3)
  const self = run("self", "self")
  const rows = [leaf, self, b, a]
  for (const id of ["leaf", "b", "a"]) {
    assert.deepEqual(lineage(rows, id), [
      { run: a, depth: 0, cycle: true }, { run: b, depth: 1, cycle: true }, { run: leaf, depth: 2 },
    ])
  }
  assert.deepEqual(lineage(rows, "self"), [{ run: self, depth: 0, cycle: true }])
})
