import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import type { Trace } from "@manzanita/terrarium/runner"
import { scanBundles } from "@manzanita/terrarium/store"
import { ndjson, roles } from "@manzanita/terrarium/trajectory"

const reader = fileURLToPath(new URL("read.py", import.meta.url))
const known = new Map([
  ["durable-almond","operator"],
  ["run-ea129ef321adeb0b8093fa6b","cobalt"],
])
const samples: Record<string, string | number | null>[] = []
const tails: Record<string, string | number | null>[] = []
const checked = []
const extra = process.argv[2] ?? "examples/trajectory/recordings"
const digest = createHash("sha256")
let episodes = 0, files = 0, turns = 0, reads = 0, commands = 0, gaps = 0
for (const root of [...(await readdir("fixtures")).sort().map(d => "fixtures/" + d), extra]) {
  const recordings = await scanBundles(root, (entry, bundle) => {
    assert.ok(bundle, entry.id + " " + entry.status)
    return bundle
  })
  for (const bundle of recordings) {
    episodes++
    const e = bundle.episode
    for (const role of roles(bundle)) {
      const input = ndjson(bundle,role)
      const validate = (...args: string[]) => JSON.parse(
        execFileSync("python3", [reader,...args], {input,encoding:"utf8"}))
      const parent = e.parent && recordings.find(b=>b.episode.id===e.parent!.id)
      const stats = (() => {
        if (!e.parent) return validate()
        assert.ok(parent, "Missing parent of " + e.id)
        const temp = mkdtempSync(join(tmpdir(),"terrarium-parent-"))
        try {
          const path = join(temp,"parent.ndjson")
          writeFileSync(path,ndjson(parent,role),{mode:0o600})
          return validate("--parent",path)
        } finally {
          rmSync(temp,{recursive:true,force:true})
        }
      })()
      assert.equal(stats.id,e.id)
      assert.equal(stats.role,role)
      const turnsForSeat = e.turns.filter(t=>!t.seats || t.seats.some(s=>s.role===role))
      assert.equal(stats.turns,turnsForSeat.length)
      const tail = e.turns.length === e.ticks ? null : turnsForSeat.length > e.ticks ? "unsettled" : "not-reached"
      assert.equal(stats.tail,tail)
      if (tail) tails.push(stats)
      if (e.parent) checked.push({id:e.id,role,through:e.parent.tick})
      assert.equal(stats.settled,e.ticks)
      assert.equal(stats.status,e.status)
      assert.equal(stats.reason,e.reason)
      assert.equal(stats.inherited,e.parent?.tick ?? 0)
      const observed: Trace[] = bundle.trace.filter(t => t.role === role)
      assert.equal(stats.reads,observed.filter(t => t.kind === "read").length)
      assert.equal(stats.commands,observed.filter(t => t.kind === "action").length)
      assert.equal(stats.duplicates,observed.filter(t => t.outcome === "duplicate").length)
      const key = e.graders.find(g => g.kind === "score" && (!e.turnMode || g.role === role))!
      const score: number = Number(bundle.scores.final[key.name])
      assert.equal(stats.score,score)
      const delta: number = score - Number(bundle.snapshots[0].scores[key.name])
      assert.equal(stats.reward,delta === 0 ? 0 : key.higherIsBetter ? delta : -delta)
      if (known.get(e.id) === role) {
        assert.equal(input,readFileSync(new URL("samples/"+role+".ndjson",import.meta.url),"utf8"))
        samples.push(stats)
      }
      files++
      turns += stats.turns
      reads += stats.reads
      commands += stats.commands
      gaps += stats.gaps
      digest.update(input)
    }
  }
}
assert.equal(tails.length,5)
assert.equal(checked.length,9)
assert.equal(samples.length,known.size)
assert.equal(gaps,0)
console.log(JSON.stringify({episodes,files,turns,reads,commands,gaps,sha256:digest.digest("hex"),samples,tails,checked},null,2))
