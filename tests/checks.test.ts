import assert from "node:assert/strict"
import { test } from "node:test"
import { checks } from "../packages/dashboard/checks.ts"
import type { Bundle, Snapshot, Trace } from "../packages/runner/types.ts"

const breach = { check: "Limit", tick: 1, operation: "Set", message: "Limit exceeded" }
const failure = { name: "Limit", passed: false, tick: 1 }
const detail = { ...failure, operation: breach.operation, message: breach.message }
const grader = (name: string, kind = "check") => ({ name, kind, higherIsBetter: true })
const observation = (...findings: Snapshot["grader"][]) => ({ visible: {}, grader: { findings } })

function action(step: number, overrides: Partial<Trace> = {}): Trace {
  return {
    step, tick: 1, turn: 1, actor: "original", role: "operator", kind: "action",
    operation: "Set", commandId: "c" + step, input: { value: step }, output: null, outcome: "accepted",
    startMs: 0, durationMs: 0, eventStart: 0, eventCount: 0, observation: observation(breach),
    ...overrides,
  }
}

function bundle(...trace: Trace[]): Bundle {
  const curve = [0, 1, 2].map(tick => ({ tick, values: { Limit: tick === 0 } }))
  return {
    episode: {
      schema: 1, id: "example", world: "Synthetic", version: "1", epoch: 0, turns: [],
      scenario: { name: "example", version: "1", brief: "", seed: 1, given: [], config: {},
        budget: { ticks: 2, actionsPerTick: 10 } },
      actor: "original", actorConfig: {}, role: "operator", status: "completed",
      reason: "limit", ticks: 2, durationMs: 0, graders: [grader("Limit")],
    },
    trace, events: [],
    inputs: trace.filter(t => t.kind === "action" && t.outcome === "accepted").map(t => ({
      source: "actor", tick: t.tick, actor: t.actor, role: t.role,
      commandId: t.commandId!, command: t.operation, input: t.input,
    })),
    snapshots: curve.map(({ tick, values }) => ({
      tick, visible: {}, grader: { findings: tick ? [breach] : [] }, scores: values, eventCount: 0,
    })),
    scores: { final: { Limit: false }, curve },
  }
}

test("declaration order and boolean final scores control the results, including unknowns", () => {
  const b = bundle()
  b.episode.graders = [grader("Points", "score"), grader("Later"), grader("Limit"), grader("Judge", "judge"),
    grader("Missing"), grader("Numeric"), grader("Initial")]
  b.scores.final = { Limit: false, Later: true, Numeric: 0, Initial: false, Undeclared: false }
  b.scores.curve[0].values = { Later: false, Missing: false, Initial: false, Limit: 0 }
  b.snapshots.forEach(s => { s.grader = null })
  assert.deepEqual(checks(b), [
    { name: "Later", passed: true }, failure, { name: "Missing" }, { name: "Numeric" },
    { name: "Initial", passed: false, tick: 0 },
  ])
  b.episode.graders = [grader("Points", "score")]
  assert.deepEqual(checks(b), [])
})

test("the second accepted Set introduces the finding and later copies do not move it", () => {
  const b = bundle(
    action(1, { observation: observation({ ...breach, check: "Other" }) }),
    action(2, { kind: "read", observation: undefined, commandId: undefined }),
    action(3, { outcome: "SeatError", commandId: "c4", observation: undefined }),
    action(4), action(5, { outcome: "duplicate", commandId: "c4" }), action(6),
    action(7, { tick: 2, turn: 2 }),
  )
  const before = structuredClone(b)
  assert.deepEqual(checks(b), [{ ...detail, step: 4 }])
  assert.deepEqual(b, before)
})

test("an inherited action remains inspectable by its original step and actor", () => {
  const b = bundle(action(1, { inherited: true }))
  b.episode.actor = "replacement"
  assert.deepEqual(checks(b), [{ ...detail, step: 1 }])
})

test("the first valid private entry wins and arbitrary grader JSON cannot supply a step", () => {
  const entries = [
    null, 1, false, [], "Limit", { ...breach, check: "Other" }, { ...breach, tick: -1 },
    { ...breach, tick: 0.5 }, { ...breach, tick: "1" }, { ...breach, tick: 3 },
    { ...breach, operation: {} }, { ...breach, message: [] }, { ...breach, message: " " },
    { ...breach, step: 99, private: "extra" }, { ...breach, message: "second breach" },
  ]
  const b = bundle(action(1, { observation: observation(...entries) }))
  b.snapshots[0].grader = { findings: "invalid" }
  b.snapshots[1].grader = { findings: entries }
  b.snapshots[2].grader = []
  assert.deepEqual(checks(b), [{ ...detail, step: 1 }])
  b.trace = []
  assert.deepEqual(checks(b), [detail])
})

test("only own fields in private observations and scores count, including unusual names", () => {
  const b = bundle(action(1))
  b.episode.graders.push(grader("__proto__"), grader("constructor"))
  b.scores.final = Object.setPrototypeOf({ Limit: false, ["__proto__"]: true }, { constructor: false })
  b.snapshots[1].grader = Object.create({ findings: [breach] })
  b.snapshots[2].grader = { findings: [Object.create(breach)] }
  b.trace[0].observation = { visible: { findings: [breach] }, grader: false }
  assert.deepEqual(checks(b), [failure, { name: "__proto__", passed: true }, { name: "constructor" }])
})

test("a snapshot alone never identifies an action, even with just one matching name", () => {
  const b = bundle(action(1, { observation: observation() }))
  b.snapshots[1].grader = {}
  assert.deepEqual(checks(b), [detail])
  b.snapshots[2].grader = {}
  assert.deepEqual(checks(b), [failure])
  b.scores.curve = []
  assert.deepEqual(checks(b), [{ name: "Limit", passed: false }])
})

test("a trace observation can supply the breach when snapshots and curve lack it", () => {
  const b = bundle(action(1))
  b.snapshots = []
  b.scores.curve = []
  assert.deepEqual(checks(b), [{ ...detail, step: 1 }])
})

test("two checks can fail independently and an earlier trace record precedes a later snapshot breach", () => {
  const other = { ...breach, check: "Bounds", message: "Out of bounds" }
  const b = bundle(action(1), action(2, { observation: observation(breach, other) }))
  b.episode.graders.unshift(grader("Bounds"))
  b.scores.final.Bounds = false
  b.scores.curve[1].values.Bounds = false
  b.snapshots[1].grader = { findings: [other] }
  b.snapshots[2].grader = { findings: [other, { ...breach, tick: 2, message: "Another breach" }] }
  assert.deepEqual(checks(b), [
    { ...detail, name: "Bounds", message: other.message, step: 2 },
    { ...detail, step: 1 },
  ])
})

test("an unfinished tick and evidence inconsistent with the first false point cannot supply a link", () => {
  const b = bundle(action(1, { tick: 3 }))
  b.episode.status = "failed"
  b.snapshots[1].grader = null
  b.snapshots[2].grader = { findings: [{ ...breach, tick: 3 }] }
  assert.deepEqual(checks(b), [failure])
  b.snapshots[2].grader = { findings: [{ ...breach, tick: 2 }] }
  assert.deepEqual(checks(b), [failure])
  b.trace = [action(1, { tick: 2 })]
  b.snapshots[2].grader = { findings: [breach] }
  assert.deepEqual(checks(b), [detail])
})

test("never skip an inconsistent first appearance to credit a later matching action", () => {
  for (const first of [
    action(1, { kind: "read" }), action(1, { kind: "system" }), action(1, { kind: "model" }),
    action(1, { outcome: "Denied" }), action(1, { outcome: "duplicate" }), action(1, { operation: "Get" }),
    action(1, { observation: observation({ ...breach, message: "different" }) }),
    action(1, { observation: observation({ ...breach, operation: "Other" }) }),
    action(1, { observation: observation({ ...breach, message: 42 }) }),
    action(1, { observation: undefined }), action(1, { observation: { visible: {}, grader: { findings: 1 } } }),
  ]) {
    assert.deepEqual(checks(bundle(first, action(2))), [detail], JSON.stringify(first))
  }
})

test("a link requires a unique step and matching accepted actor command in dispatch order", () => {
  for (const mutate of [
    (b: Bundle) => b.inputs.pop(),
    (b: Bundle) => b.inputs.push(b.inputs[0]),
    (b: Bundle) => b.inputs.reverse(),
    (b: Bundle) => { b.inputs[0].source = "implicit" },
    (b: Bundle) => { b.inputs[0].command = "Other" },
    (b: Bundle) => { b.inputs[0].tick = 2 },
    (b: Bundle) => { b.inputs[0].input = { value: 99 } },
    (b: Bundle) => { b.trace[1].commandId = "c1" },
    (b: Bundle) => { b.trace[1].step = 1 },
    (b: Bundle) => { b.trace[0].step = 3 },
    (b: Bundle) => { b.trace[0].commandId = undefined },
    (b: Bundle) => { b.trace[0].commandId = b.inputs[0].commandId = "implicit/1/operator" },
  ]) {
    const b = bundle(action(1), action(2))
    mutate(b)
    assert.deepEqual(checks(b), [detail], String(mutate))
  }
})
