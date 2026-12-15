import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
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
const samples: Record<string, string | number>[] = []
const digest = createHash("sha256")
let episodes = 0, files = 0, turns = 0, reads = 0, commands = 0, gaps = 0
for (const set of (await readdir("fixtures")).sort()) {
  await scanBundles("fixtures/" + set, (entry, bundle) => {
    assert.ok(bundle, entry.id + " " + entry.status)
    episodes++
    const e = bundle.episode
    for (const role of roles(bundle)) {
      const input = ndjson(bundle,role)
      const stats = JSON.parse(execFileSync("python3", [reader], {input,encoding:"utf8"}))
      assert.equal(stats.id,e.id)
      assert.equal(stats.role,role)
      assert.equal(stats.turns,e.turns.length)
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
  })
}
assert.equal(samples.length,known.size)
assert.equal(gaps,0)
console.log(JSON.stringify({episodes,files,turns,reads,commands,gaps,sha256:digest.digest("hex"),samples},null,2))
