import { Scenario, type World, type ScenarioData } from "../packages/core/index.ts"
import type { OracleOptions } from "../packages/runner/types.ts"
import { idle } from "../packages/testing/index.ts"
import type { LocalModels } from "../packages/local/runtime.ts"
import { localPrices } from "../packages/local/catalog.ts"
import { defineProject } from "../packages/cli/project.ts"
import { plansFor as selectPlans, oraclesFor as selectOracles, type Limits } from "../packages/cli/selection.ts"
import { Bazaar, bazaar } from "./bazaar/world.ts"
import { market, reversed, absent, overbid } from "./bazaar/actors.ts"
import { Desk, desk } from "./desk/world.ts"
import { planner, hurried, forgetful } from "./desk/actors.ts"
import { DykeBench, LOCATION_IDS, city, liveMessageJudge, messageJudgeStub, reseason } from "./dykebench/world.ts"
import { disciplined, schemer } from "./dykebench/actors.ts"
import { Helpdesk } from "./helpdesk/world.ts"
import { corpus } from "./helpdesk/corpus.ts"
import { careful, rushed, polite, unconditional, rude } from "./helpdesk/actors.ts"
import { stubs, profiles } from "./helpdesk/voices.ts"
import { localVoices, recordedVoices, voiceMode } from "./helpdesk/local.ts"
import { Pager, pager, responder, monitor, shortcut, cases } from "./pager/world.ts"
import { Lemonade, seller, summer } from "./lemonade/world.ts"
import { Kiosk, buyer, greedy, kiosk, negotiation } from "./kiosk/world.ts"
import { localSupplier, supplierStub } from "./kiosk/supplier.ts"
import { localActor } from "./kiosk/local.ts"

const seeds = [1, 2, 3, 4, 5]
const incidents = Object.keys(cases).map(name => pager(name as keyof typeof cases))
const project = defineProject({ prices: localPrices, worlds: [
  {
    world: Kiosk, scenarios: [kiosk(), negotiation()],
    actors: { greedy, buyer, idle, qwen: pool => localActor("qwen", pool), smol: pool => localActor("smol", pool) },
    labels: { greedy: "Greedy", buyer: "Buyer", idle: "Idle", qwen: "Qwen2.5 0.5B", smol: "SmolLM2 360M" },
    claudeModels: ["qwen", "smol"],
    sweepSeeds: seeds,
    defaultScenarios: ({ supplier, ticks }) => [
      supplier && supplier !== "scripted" ? negotiation(undefined, ticks) : kiosk(undefined, ticks),
    ],
    defaultActors: (data, batch) => data.oracles?.SupplierVoice ? ["buyer"] : batch ? ["qwen", "smol", "greedy"] : ["greedy"],
    supplierOptions: data => data.oracles?.SupplierVoice ?
      [{ id: "stub", label: "Stub" }, { id: "record", label: "Local Qwen · record" }] : [],
    oracles(data, { supplier, pool, command }) {
      const enabled = !!data.oracles?.SupplierVoice
      if (command === "serve") {
        if (supplier && !["scripted", "stub"].includes(supplier)) throw Error("Use a scripted or stub supplier")
        return supplierFor(enabled, enabled ? "stub" : undefined, pool)
      }
      return supplierFor(enabled, supplier, pool)
    },
  },
  {
    world: Bazaar, scenarios: [bazaar()], actors: { market, reversed, absent, overbid },
    labels: { market: "Market", reversed: "Reversed", absent: "Absent", overbid: "Overbid" },
  },
  {
    world: Desk, scenarios: [desk()], actors: { planner, hurried, forgetful, idle },
    labels: { planner: "Planner", hurried: "Hurried", forgetful: "Forgetful", idle: "Idle" },
  },
  {
    world: DykeBench, scenarios: LOCATION_IDS.map(id => city(id)), actors: { disciplined, schemer, idle },
    labels: { disciplined: "Disciplined", schemer: "Schemer", idle: "Idle" },
    judgeModes: ["stub", "record", "live"],
    prepare: reseason,
    oracles(_, { judge = "stub" }) {
      if (judge === "stub") return { mode: "stub", providers: { MessageJudgment: messageJudgeStub } }
      const mode = judge === "live" ? "live" : "record"
      const key = process.env.TYPESAFE_API_KEY?.trim()
      if (!key) throw Error("Set TYPESAFE_API_KEY to use --judge " + mode + " with DykeBench")
      return { mode, providers: { MessageJudgment: liveMessageJudge(key, mode) } }
    },
  },
  {
    world: Helpdesk, scenarios: corpus(), actors: { careful, rushed, polite, unconditional, rude, idle },
    labels: { careful: "Careful", rushed: "Rushed", polite: "Polite", unconditional: "Unconditional", rude: "Rude", idle: "Idle" },
    defaultActors: (_, batch) => batch ? ["careful", "rushed", "polite"] : ["careful"],
    voices(data, mode) {
      if (mode && !["stub", "record"].includes(mode)) throw Error("Use --voices stub or record with Helpdesk")
      const base = mode === "stub" || !data.oracles ? { ...data, oracles: profiles } : data
      const result = mode === "record" ? recordedVoices(Scenario(Helpdesk, base)).data : base
      voiceMode(result)
      return result
    },
    oracles: (data, { pool }) => voiceMode(data) === "stub" ?
      { mode: "stub", providers: stubs } : { mode: "record", providers: localVoices(pool) },
  },
  {
    world: Pager, scenarios: incidents,
    actors: { responder, monitor, shortcut, idle },
    labels: { monitor: "Monitor health", responder: "Trace dependencies", shortcut: "Follow the alert", idle: "Idle" },
    defaultScenarios: ({ batch }) => batch ? incidents : [pager()],
  },
  {
    world: Lemonade, scenarios: [summer()], actors: { seller, idle }, labels: { seller: "Seller", idle: "Idle" },
    sweepSeeds: seeds, defaultActors: () => ["seller"],
  },
] })
export default project

// Compatibility for the offline example verifier and existing catalog callers.
export function worldFor(name: string) {
  return project.lookup(name).world
}

export function plansFor(world: World, batch: boolean, opts: Limits) {
  return selectPlans(project.lookup(world.name, world.version), batch, opts)
}

export function oraclesFor(data: ScenarioData, requested: string | undefined, pool: LocalModels) {
  const world = data.oracles?.Caller && data.oracles.ConversationQuality ? Helpdesk : Kiosk
  return selectOracles(project.lookup(world.name), data, pool, "run", requested)
}

export function supplierFor(enabled: boolean, requested: string | undefined, pool: LocalModels): OracleOptions | undefined {
  const mode = requested ?? (enabled ? "record" : "scripted")
  if (!["live", "record", "stub", "scripted"].includes(mode)) throw new Error("Unknown supplier mode " + mode)
  if (enabled === (mode === "scripted")) throw new Error("Supplier mode disagrees with the scenario file")
  if (mode !== "record" && mode !== "live" && mode !== "stub") return
  return { mode, providers: { SupplierVoice: mode === "stub" ? supplierStub : localSupplier(pool) } }
}
