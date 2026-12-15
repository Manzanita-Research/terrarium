import assert from "node:assert/strict"
import { test } from "node:test"
import { distribution } from "../packages/runner/metrics.ts"
import { passK, reliability, type Trial } from "../packages/runner/reliability.ts"

function completed(task: string, ...verdicts: boolean[]): Trial[] {
  return verdicts.map((success, i) => ({ task, epoch: i + 1, status: "completed", success }))
}

test("pass^k requires all k successes and distinguishes impossible from unobserved", () => {
  const { results } = reliability(completed("a", true, true, false, true))
  assert.deepEqual(results.map(r => [r.k, r.value]), [[1, 0.75], [2, 0.5], [4, 0], [5, null]])
  assert.equal(passK(0, 0, 1), null)
  assert.equal(passK(0, 1, 1), 0)
  assert.equal(passK(4, 4, 4), 1)
})

test("large samples avoid factorial overflow even for tiny probabilities", () => {
  // With just one failure, half the samples of size 500 avoid it.
  assert.ok(Math.abs(passK(999, 1000, 500)! - 0.5) < 1e-14)
  // Only one subset of size 500 contains every success.
  let subsets = 1n
  for (let i = 1n; i <= 500n; i++) subsets = subsets * (500n + i) / i
  assert.ok(Math.abs(passK(500, 1000, 500)! * Number(subsets) - 1) < 1e-14)
})

test("counts are nonnegative safe integers and k must be positive even with no tasks", () => {
  for (const invalid of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => passK(invalid, 2, 1), RangeError)
    assert.throws(() => passK(0, invalid, 1), RangeError)
    assert.throws(() => passK(1, 2, invalid), RangeError)
  }
  assert.throws(() => passK(2, 1, 3), RangeError)
  assert.throws(() => passK(1, 2, 0), RangeError)
  assert.throws(() => reliability([], [0]), RangeError)
})

test("unequal trial counts weight raw outcomes but each eligible task has equal weight per k", () => {
  const trials = [...completed("b", false), ...completed("a", true, true, true, false)]
  const result = reliability(trials, [2, 1, 5, 1], ["c", "a", "c"])
  assert.deepEqual(result.tasks, [
    { task: "a", trials: 4, successes: 3, excluded: 0, limited: 0, stats: distribution([1, 1, 1, 0]) },
    { task: "b", trials: 1, successes: 0, excluded: 0, limited: 0, stats: distribution([0]) },
    { task: "c", trials: 0, successes: 0, excluded: 0, limited: 0, stats: distribution([]) },
  ])
  assert.deepEqual(result.stats, distribution([1, 1, 1, 0, 0]))
  const one = { k: 1, value: 0.375, eligible: 2, total: 3, stats: distribution([0.75, 0]) }
  assert.deepEqual(result.results, [
    { k: 2, value: 0.5, eligible: 1, total: 3, stats: distribution([0.5]) },
    one,
    { k: 5, value: null, eligible: 0, total: 3, stats: distribution([]) },
    one,
  ])
})

test("limits count as losses while missing verdicts and infrastructure failures stay excluded", () => {
  const excluded = ["failed", "abandoned", "interrupted", "incomplete", "provider-error", "unknown"]
  const result = reliability([
    ...completed("a", true, false),
    { task: "a", epoch: 3, status: "limited", success: true },
    { task: "a", epoch: 4, status: "limited" },
    { task: "a", epoch: 5, status: "completed" },
    ...excluded.map((status, i) => ({ task: "b", epoch: i + 1, status, success: true })),
  ], [1])
  const stats = distribution([1, 0, 0, 0])
  assert.deepEqual(result, {
    tasks: [
      { task: "a", trials: 4, successes: 1, excluded: 1, limited: 2, stats },
      { task: "b", trials: 0, successes: 0, excluded: 6, limited: 0, stats: distribution([]) },
    ],
    results: [{ k: 1, value: 0.25, eligible: 1, total: 2, stats: distribution([0.25]) }],
    trials: 4, successes: 1, excluded: 7, limited: 2, stats,
  })
})

test("duplicate task and epoch pairs are rejected before filtering", () => {
  const [row] = completed("a", true)
  assert.throws(() => reliability([row, { ...row }]), /Duplicate.*a.*1/)
  assert.throws(() => reliability([{ ...row, status: "interrupted" }, row], []), /Duplicate/)
})

test("empty inputs have no eligible tasks or invented outcomes", () => {
  assert.deepEqual(reliability([], [1]), {
    tasks: [], trials: 0, successes: 0, excluded: 0, limited: 0, stats: distribution([]),
    results: [{ k: 1, value: null, eligible: 0, total: 0, stats: distribution([]) }],
  })
  assert.deepEqual(reliability([], [], ["a"]).results, [])
})
