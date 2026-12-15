import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { Lemonade, summer, seller } from "../examples/lemonade/world.ts"
import { Scenario } from "../packages/core/index.ts"
import { defineProject, loadProject } from "../packages/cli/project.ts"
import { actorFor, oraclesFor, plansFor } from "../packages/cli/selection.ts"
import { LocalModels } from "../packages/local/runtime.ts"
import { readBundle } from "../packages/store/index.ts"
import { idle } from "../packages/testing/index.ts"

test("projects scope actors and providers to the registered world and version", async t => {
  const pool = new LocalModels()
  t.after(() => pool.close())
  const world = { ...Lemonade, name: "Bookshop" }
  const plan = Scenario(world, summer().data)
  const providers = {}
  const project = defineProject({ worlds: [
    { world, scenarios: [plan], actors: { buyer: idle }, providers },
    { world: Lemonade, scenarios: [summer()], actors: { buyer: seller } },
  ] })
  assert.deepEqual(project.choices("Bookshop", world.version), [{ id: "buyer", label: idle.name }])
  assert.deepEqual(project.choices("Bookshop", "unknown"), [])
  assert.deepEqual(project.choices("Kiosk", "1"), [])
  assert.deepEqual(project.supplierOptions("Kiosk", plan.data), [])
  assert.equal(actorFor(project.lookup("bookshop"), "buyer", pool), idle)
  assert.equal(actorFor(project.lookup("lemonade"), "buyer", pool), seller)
  assert.equal(oraclesFor(project.lookup(), plan.data, pool, "run")?.providers, providers)
  assert.throws(() => actorFor(project.lookup(), "toString", pool), /Unknown actor/)
  assert.throws(() => project.lookup("Bookshop", "old"), /original world/)
  assert.throws(() => defineProject({ worlds: [project.lookup(), project.lookup()] }), /Duplicate world/)
  assert.throws(() => defineProject({ worlds: [{ world, scenarios: [summer()], actors: {} }] }), /Bookshop/)
})

test("demo defaults, menus and local provider policies stay in the example project", async t => {
  const pool = new LocalModels()
  t.after(() => pool.close())
  const project = await loadProject()
  assert.equal(project.worlds.length, 6)
  const entry = project.lookup()
  assert.equal(entry.world.name, "Kiosk")
  const [plan] = await plansFor(entry, false, { supplier: "stub", ticks: "2" })
  assert.equal(plan.data.name, "negotiation")
  assert.deepEqual(entry.defaultActors?.(plan.data, false), ["buyer"])
  assert.deepEqual(project.supplierOptions("Kiosk", plan.data).map(x => x.id), ["stub", "record"])
  assert.equal(oraclesFor(entry, plan.data, pool, "serve")?.mode, "stub")
  assert.throws(() => oraclesFor(entry, plan.data, pool, "serve", "live"), /scripted or stub/)
  assert.deepEqual((await plansFor(project.lookup("lemonade"), true, {})).map(p => p.data.seed), [1,2,3,4,5])
  assert.equal((await plansFor(project.lookup("pager"), false, {}))[0].data.name, "incident-b")
  assert.equal((await plansFor(project.lookup("pager"), true, {})).length, 3)
  assert.equal((await plansFor(project.lookup("pager"), false, { scenario: "incident-a" }))[0].data.name, "incident-a")
})

test("an explicit TypeScript project replaces demos across CLI commands and preserves variants", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "terrarium project-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const file = (path: string) => JSON.stringify(resolve(path))
  await writeFile(join(cwd, "terrarium.ts"), `
    import { defineProject } from ${file("packages/cli/project.ts")}
    import { Scenario } from ${file("packages/core/index.ts")}
    import { Lemonade, summer, seller } from ${file("examples/lemonade/world.ts")}
    import { idle } from ${file("packages/testing/index.ts")}
    const world = { ...Lemonade, name: "Kiosk", version: "custom" }
    const plan = (footfall: number, seed: number) => Scenario(world, {
      ...summer(seed).data, config: { footfall }, budget: { ticks: 2, actionsPerTick: 4 }
    })
    export default defineProject({ worlds: [{
      world, scenarios: [plan(10, 1), plan(20, 1), plan(20, 2)], actors: { buyer: seller, idle }
    }] })
  `)
  const exec = promisify(execFile)
  async function cli(command: string, ...args: string[]) {
    const result = await exec(process.execPath, [resolve("bin/terrarium.mjs"), command, "--project", "./terrarium.ts", ...args], { cwd })
    return JSON.parse(result.stdout)
  }
  const { worlds } = await cli("list")
  assert.equal(worlds.length, 1)
  assert.equal(worlds[0].version, "custom")
  assert.deepEqual(worlds[0].scenarios.map((v: { id: string }) => v.id), ["summer#1", "summer#2", "summer#3"])
  const run = await cli("run", "--scenario", "summer#2", "--actor", "buyer")
  assert.equal(run.actor, seller.name)
  const root = join(cwd, "runs")
  assert.deepEqual((await readBundle(root, run.id)).episode.scenario.config, { footfall: 20 })
  assert.equal((await cli("replay", run.id)).replay, "journal matched")
  const fork = await cli("fork", run.id, "--at", "1", "--actor", "idle")
  assert.equal(fork.actor, idle.name)
  assert.equal(fork.parent.id, run.id)
  const { cells } = await cli("sweep", "--scenario", "summer", "--seeds", "5,6", "--actors", "idle")
  assert.deepEqual(cells.map((cell: { seed: number }) => cell.seed), [5,5,6,6])
  assert.equal(new Set(cells.map((cell: { id: string }) => cell.id)).size, 4)
  await writeFile(join(cwd, "case.json"), JSON.stringify(summer(99).data))
  assert.equal((await cli("run", "--scenario", "./case.json", "--ticks", "1")).seed, 99)
  await assert.rejects(cli("run", "--actor", "greedy"), /Unknown actor/)
  await assert.rejects(cli("serve", "--scenario", "missing"), /Unknown scenario/)
})
