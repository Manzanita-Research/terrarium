import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { verifyHarness } from "../examples/kiosk/verify-harness.ts"

test("headless Claude Code and native Qwen recordings share one setup and replay offline",async t=>{
  const network=t.mock.method(globalThis,"fetch",async()=>{throw new Error("No network")})
  const evidence=await verifyHarness()
  assert.deepEqual(evidence,JSON.parse(await readFile("examples/kiosk/harness-results.json","utf8")))
  assert.equal(evidence.finalRequests,2)
  assert.equal(evidence.build,"2.1.347")
  assert.deepEqual(evidence.rows.map(r=>[r.calls,r.actions,r.attempts,r.rejections,r.input,r.output]),[
    [3,12,15,6,2277,61],[25,12,12,0,143753,1628],
  ])
  assert.equal(network.mock.callCount(),0)
})

test("directed live command and EndTurn have two linked writes. Scripted permission trials stay separate",async t=>{
  const {Effect}=await import("effect")
  const {readBundle}=await import("../packages/store/index.ts")
  const {Kiosk}=await import("../examples/kiosk/world.ts")
  const {replay,metrics}=await import("../packages/index.ts")
  const network=t.mock.method(globalThis,"fetch",async()=>{throw new Error("Offline")})
  const [a,b]=await Promise.all(["b2147ea7-9654-4727-ab18-ef7d11db39da","5bda721d-caa4-4865-8400-559b2d366908"]
    .map(id=>readBundle("fixtures/opening",id)))
  assert.deepEqual(a.episode.scenario,b.episode.scenario)
  const writes=b.trace.filter(t=>t.kind==="action")
  assert.deepEqual(writes.map(t=>[t.operation,t.input,t.outcome]),[["Refill",{units:10},"accepted"],["EndTurn",{},"accepted"]])
  for(const row of writes) {
    assert.ok(row.parentStep && b.trace[row.parentStep-1].kind==="model")
    assert.ok(b.events.find(e=>e.envelope.commandId===row.commandId))
  }
  assert.equal(b.episode.harness?.endReason,b.episode.reason)
  assert.equal(b.episode.harness?.status,"success")
  assert.equal(b.episode.harness?.unlinked,0)
  assert.equal(b.episode.harness?.requests,metrics(b).actor.calls)
  assert.equal(b.episode.harness?.observedTools?.length,9)
  for(const r of [a,b]) await Effect.runPromise(replay(Kiosk,r))
  assert.equal(network.mock.callCount(),0)
  const results=(await readFile("fixtures/harness/permissions.ndjson","utf8")).trim().split("\n").map(s=>JSON.parse(s))
  assert.deepEqual(results.map(r=>[r.fixture,r.allowed,r.machineUnits,r.unlinked,r.exit]),[[true,9,5,0,0],[true,8,0,1,0]])
})
