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

import { reliabilityRows } from "../packages/dashboard/reliability.ts"
import { inventory } from "../packages/dashboard/summary.ts"

test("dashboard estimates split actor configs and seeds, skip children and quarantine duplicate epochs",()=>{
  const row={id:"a",actor:"name",actorKey:"v1",scenario:"case",scenarioKey:"case-v1",seed:7,epoch:1,
    grades:[{kind:"score",name:"success",higherIsBetter:true}],status:"completed" as const,scores:{success:1}}
  const reports=reliabilityRows([
    row,{...row,id:"fork",parent:row.id},{...row,id:"b",epoch:2},
    {...row,id:"c",epoch:3},{...row,id:"cc",epoch:3,scores:{success:0}},
    {...row,id:"d",epoch:4,status:"limited"},{...row,id:"e",epoch:5,status:"failed"},
    {...row,id:"f",seed:8,scores:{success:0}},{...row,id:"g",actorKey:"v2",scenarioKey:"case-v2"},
    {...row,id:"h",actorKey:"v3",parent:"other"},
  ])
  assert.equal(reports.length,2)
  const [a,b]=reports
  assert.deepEqual([a.trials,a.successes,a.limited,a.excluded,a.ambiguous],[4,2,1,3,2])
  assert.deepEqual(a.results.map(k=>[k.value,k.eligible,k.total]),[[1/3,2,3],[1/3,1,3],[null,0,3],[null,0,3]])
  assert.deepEqual(b.results.map(k=>[k.value,k.eligible,k.total]),[[1,1,3],[null,0,3],[null,0,3],[null,0,3]])
})

test("dashboard and CLI reports agree with the actual saved sweep",async()=>{
  const summary=reliabilityRows(await inventory("fixtures/helpdesk"))
  assert.deepEqual(summary.map(r=>[r.example.actor,r.trials,r.successes,r.results.map(k=>k.value)]),[
    ["careful",16,16,[1,1,1,null]],["polite",16,4,[.25,.25,.25,null]],["rushed",16,8,[.5,.5,.5,null]],
  ])
})

test("uneven fixtures show 3/4 and 1/2 with different raw mean and equal-weight pass^k",async()=>{
  const [r]=reliabilityRows(await inventory("fixtures/uneven"))
  assert.equal(r.stats.mean,4/6)
  assert.deepEqual(r.results.map(t=>[t.value,t.eligible]),[[.625,2],[.25,2],[0,1],[null,0]])
})

test("sweep cells distinguish same names across settings and match the dashboard denominator",async()=>{
  const {cellReliability}=await import("../packages/runner/reliability.ts")
  const base={id:"a",actor:"Agent",actorKey:"a",epoch:1,seed:1,scenario:"Same",scenarioKey:"s1",
    status:"completed" as const,reason:"done",ticks:1,scores:{success:1},skipped:false}
  const [a,b]=cellReliability([base,{...base,actorKey:"b"},{...base,scenarioKey:"s2",scores:{success:0}}])
  assert.deepEqual([a.actorKey,a.trials,a.results[0].value,a.results[0].total],["a",2,.5,2])
  assert.deepEqual([b.actorKey,b.trials,b.results[0].value,b.results[0].total],["b",1,1,2])
})
