import { parseArgs } from "node:util"
import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { Scenario } from "../core/index.ts"
import { cellReliability } from "../runner/reliability.ts"
import { nativeReplay } from "../actors/index.ts"
import { forkFile } from "./fork.ts"
import { replay, verifyReplay, run, metrics, sweep, summary } from "../runner/index.ts"
import { LocalModels } from "../local/runtime.ts"
import { readBundle } from "../store/index.ts"
import { actorFor, integer, localPrices, plansFor, oraclesFor, worldFor } from "./catalog.ts"

const usage = `Terrarium · local agent evaluation

  terrarium run [--world kiosk|lemonade|pager|helpdesk|desk|bazaar|dykebench] [--actor greedy|buyer|seller|idle|qwen|smol] [--seed 7]
  terrarium run --world kiosk --supplier record|live|stub|scripted [--actor buyer]
  terrarium run --world dykebench [--actor disciplined|schemer|gouger|doormat|idle] [--judge stub|record|live]
  terrarium run --world pager [--actor responder|monitor|shortcut|idle] [--scenario examples/pager/incident-a.json]
  terrarium run --world bazaar [--actor market|reversed|absent|overbid]
  terrarium run --world desk [--actor planner|hurried|forgetful|idle]
  terrarium run --world helpdesk [--actor careful|rushed|polite|unconditional|rude] [--voices stub|record]
  terrarium sweep --world helpdesk [--scenarios DIR] --epochs 4
  terrarium sweep [--actors qwen,smol,greedy] [--seeds 1,2,3,4,5] [--epochs 1] [--concurrency 1]
  terrarium fork ID --at N --actor NAME [--reseed N] [--supplier stub|record|live] [--journal]
  terrarium serve [--connection PATH | --spawn COMMAND | --claude qwen] [--ticks N]
  terrarium dash [--root runs] [--port 4618]
  terrarium replay ID [--native]
  terrarium report ID [--prices prices.json]
  terrarium export ID [--role NAME] [--out DIR]

Use --root runs for episode directories. --scenario reads a scenario JSON file.
Budget overrides are --ticks N --actions N --tokens N --wall MS.
Local models require npm run models or an existing --models DIR. Interrupted sweeps resume by cell ID. Use --retry-failed to retry failed cells.`
const str = { type: "string" } as const
const flag = { type: "boolean" } as const
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2))
export async function main(args: string[], signal: AbortSignal) {
  if (args[0]==="serve") return (await import("./serve.ts")).serve(args.slice(1),signal)
  const { values: opts, positionals: [command, id, ...extra] } = parseArgs({ args, allowPositionals: true, options: {
    help: flag, world: str, actor: str, actors: str, scenario: str, scenarios:str, voices:str, judge:str, seed: str, seeds: str, epochs: str,
    root: str, role: str, out: str, models: str, native: flag, ticks: str, actions: str, tokens: str, wall: str, concurrency: str,
    at: str, reseed: str, journal: flag, prices: str, supplier: str, quiet: flag, "retry-failed": flag,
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
  const pool = new LocalModels(opts.models)
  try {
    if (command === "fork") {
      if (!id || !opts.actor || opts.at === undefined) throw new Error("Fork requires a parent ID, --actor and --at")
      if (Object.keys(opts).some(key => !["actor","at","reseed","supplier","journal","root","models"].includes(key))) {
        throw new Error("Fork preserves the parent scenario. Use --reseed to change future draws.")
      }
      return print(await forkFile(root, pool, {
        id, tick: integer(opts.at), actor: opts.actor, supplier: opts.supplier, checkpoint: opts.journal ? false : undefined,
        reseed: opts.reseed === undefined ? undefined : integer(opts.reseed),
      }, signal))
    }
    if (command === "replay" || command === "report") {
      if (!id) throw new Error("Supply a run ID")
      const bundle = await readBundle(root, id)
      if (command === "report") {
        const prices = opts.prices ? JSON.parse(await readFile(opts.prices, "utf8")) : localPrices
        return print({ id, scores: bundle.scores.final, ...metrics(bundle, prices) })
      }
      const world = worldFor(bundle.episode.world)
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
    const world = worldFor(opts.world ?? "kiosk")
    const scenarios=await plansFor(world,batch,opts)
    const negotiation=!!scenarios[0].data.oracles?.SupplierVoice
    const oracles=oraclesFor(scenarios[0].data,opts.supplier,pool,opts.judge)
    const defaultActor = world.name === "Bazaar" ? (batch ? "market,reversed,absent,overbid" : "market") :
      world.name === "DykeBench" ? (batch ? "disciplined,schemer,gouger,doormat,idle" : "disciplined") :
      world.name === "Desk" ? (batch ? "planner,hurried,forgetful,idle" : "planner") :
      world.name === "Helpdesk" ? (batch ? "careful,rushed,polite" : "careful") :
      world.name === "Pager" ? (batch ? "responder,monitor,shortcut,idle" : "responder") :
      world.name === "Lemonade" ? "seller" : negotiation ? "buyer" : batch ? "qwen,smol,greedy" : "greedy"
    const actors = (opts.actors ?? opts.actor ?? defaultActor).split(",").map(a => actorFor(a, pool))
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
