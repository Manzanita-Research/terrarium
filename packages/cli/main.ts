import { parseArgs } from "node:util"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { Scenario, type Plan } from "../core/index.ts"
import { cellReliability } from "../runner/reliability.ts"
import { nativeReplay } from "../actors/index.ts"
import { forkFile } from "./fork.ts"
import { replay, verifyReplay, run, metrics, sweep, summary } from "../runner/index.ts"
import { LocalModels } from "../local/runtime.ts"
import { readBundle } from "../store/index.ts"
import { loadProject } from "./project.ts"
import { actorFor, integer, plansFor, oraclesFor, variants } from "./selection.ts"

const usage = `Terrarium · local agent evaluation

  terrarium list [--world NAME]
  terrarium run [--world NAME] [--actor ID] [--scenario NAME|FILE] [--seed N]
  terrarium sweep [--world NAME] [--actors ID,ID] [--scenario NAME|FILE | --scenarios DIR]
                  [--seeds 1,2,3] [--epochs 1] [--concurrency 1]
  terrarium fork ID --at N --actor NAME [--reseed N] [--supplier stub|record|live] [--judge MODE] [--journal]
  terrarium serve [--connection PATH | --spawn COMMAND | --claude MODEL | --codex [MODEL]] [--ticks N]
  terrarium dash [--project FILE | --demo] [--root runs] [--port 4618]
  terrarium replay ID [--native]
  terrarium report ID [--prices prices.json]
  terrarium export ID [--role NAME] [--out DIR]

Use --project ./terrarium.ts with list, run, sweep, fork, serve, replay, report and dash to replace the demos.
Use --root runs for episode directories. Application options include --supplier MODE, --judge MODE and --voices MODE.
Budget overrides are --ticks N --actions N --tokens N --wall MS.
Local models require npm run models or an existing --models DIR. Interrupted sweeps resume by cell ID. Use --retry-failed to retry failed cells.`
const str = { type: "string" } as const
const flag = { type: "boolean" } as const
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))
export async function main(args: string[], signal: AbortSignal) {
  const commandIndex = args[0] === "--project" ? 2 : args[0]?.startsWith("--project=") ? 1 : 0
  if (args[commandIndex] === "serve") {
    return (await import("./serve.ts")).serve([...args.slice(0, commandIndex), ...args.slice(commandIndex + 1)], signal)
  }
  const { values: opts, positionals: [command, id, ...extra] } = parseArgs({ args, allowPositionals: true, options: {
    help: flag, project: str, world: str, actor: str, actors: str, scenario: str, scenarios:str, voices:str, seed: str, seeds: str, epochs: str,
    root: str, role: str, out: str, models: str, native: flag, ticks: str, actions: str, tokens: str, wall: str, concurrency: str,
    at: str, reseed: str, journal: flag, prices: str, supplier: str, judge: str, quiet: flag, "retry-failed": flag,
  } })
  if (opts.help || !command) return console.log(usage)
  if (extra.length) throw new Error(usage)
  const root = opts.root ?? "runs"
  if (command === "export") {
    if (!id || Object.keys(opts).some(k => !["root", "role", "out"].includes(k))) throw new Error(usage)
    const { exportBundle } = await import("./export.ts")
    process.stdout.write(await exportBundle(root, id, opts.role, opts.out))
    return
  }
  if (opts.role !== undefined || opts.out !== undefined) throw new Error("--role and --out apply to export only")
  if (command === "list") {
    if (id) throw Error(usage)
    const project = await loadProject(opts.project)
    const worlds = opts.world === undefined ? project.worlds : [project.lookup(opts.world)]
    return print({ worlds: worlds.map(entry => {
      const { name, version } = entry.world
      return { name, version, metadata: entry.world.metadata, actors: project.choices(name, version),
        scenarios: variants(entry).map(({ id, data: { name, version, seed, metadata } }) => ({ id, name, version, seed, metadata })) }
    }) })
  }
  const pool = new LocalModels(opts.models)
  try {
    if (command === "fork") {
      if (!id || !opts.actor || opts.at === undefined) throw new Error("Fork requires a parent ID, --actor and --at")
      if (Object.keys(opts).some(key => !["project","actor","at","reseed","supplier","judge","journal","root","models"].includes(key))) {
        throw new Error("Fork preserves the parent scenario. Use --reseed to change future draws.")
      }
      return print(await forkFile(root, pool, {
        id, tick: integer(opts.at), actor: opts.actor, supplier: opts.supplier, judge: opts.judge, checkpoint: opts.journal ? false : undefined,
        reseed: opts.reseed === undefined ? undefined : integer(opts.reseed),
      }, signal, await loadProject(opts.project)))
    }
    if (command === "replay" || command === "report") {
      if (!id) throw new Error("Supply a run ID")
      const bundle = await readBundle(root, id)
      if (command === "report") {
        const prices = opts.prices ? JSON.parse(await readFile(opts.prices, "utf8")) : (await loadProject(opts.project)).prices
        return print({ id, scores: bundle.scores.final, ...metrics(bundle, prices) })
      }
      const { world } = (await loadProject(opts.project)).lookup(bundle.episode.world, bundle.episode.version)
      const path = opts.native
        ? run(Scenario(world, bundle.episode.scenario), nativeReplay(bundle))
        : replay(world, bundle)
      const copy = await Effect.runPromise(path, { signal })
      verifyReplay(bundle, copy)
      return print({ id, replay: opts.native ? "model recording matched" : "journal matched",
        scope: bundle.episode.reason === "wall-time" ? "settled prefix" : "episode",
        ticks: copy.episode.ticks, events: copy.events.length, scores: copy.scores.final })
    }
    const batch = command === "sweep"
    if (!batch && command !== "run" || id) throw new Error(usage)
    const entry = (await loadProject(opts.project)).lookup(opts.world)
    const { world } = entry
    const scenarios = await plansFor(entry, batch, opts)
    const data = scenarios[0].data
    const oracles = (plan: Plan) => oraclesFor(entry, plan.data, pool, command, opts.supplier, opts.judge)
    const ids = (opts.actors ?? opts.actor)?.split(",") ?? entry.defaultActors?.(data, batch) ??
      Object.keys(entry.actors).slice(0, batch ? undefined : 1)
    const actors = ids.map(id => actorFor(entry, id, pool))
    const epochs = integer(opts.epochs ?? "1")
    const concurrency = integer(opts.concurrency ?? "1")
    if (!batch && actors.length * scenarios.length * epochs !== 1) throw new Error("Use sweep for multiple cells")
    const cells = await Effect.runPromise(sweep({
      root, actors, scenarios, epochs, concurrency, oracles, retryFailed: opts["retry-failed"], onCell: cell => {
        if (!opts.quiet) console.error(cell.id, cell.actor, "seed", cell.seed, cell.reason, cell.skipped ? "(kept)" : "")
      },
    }), { signal })
    if (cells.some(c => c.status !== "completed" && c.status !== "limited")) process.exitCode = 1
    print(batch ? { cells, ...world.graders.some(g=>g.name==="success") && {reliability:cellReliability(cells)}, summary: world.graders.flatMap(g => summary(cells, g.name)) } : cells[0])
  } finally {
    await pool.close()
  }
}
