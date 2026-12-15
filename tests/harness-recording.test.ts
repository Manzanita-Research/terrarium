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
