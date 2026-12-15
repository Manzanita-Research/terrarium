import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { Scenario, type World, type Plan, type ScenarioData } from "../core/index.ts"
import type { Actor, OracleOptions } from "../runner/types.ts"
import { idle } from "../testing/index.ts"
import type { LocalModels } from "../local/runtime.ts"
import { Bazaar, bazaar } from "../../examples/bazaar/world.ts"
import { market, reversed, absent, overbid } from "../../examples/bazaar/actors.ts"
import { Desk, desk } from "../../examples/desk/world.ts"
import { planner, hurried, forgetful } from "../../examples/desk/actors.ts"
import { Helpdesk } from "../../examples/helpdesk/world.ts"
import { corpus } from "../../examples/helpdesk/corpus.ts"
import { careful, rushed, polite, unconditional, rude } from "../../examples/helpdesk/actors.ts"
import { stubs, profiles } from "../../examples/helpdesk/voices.ts"
import { localVoices, recordedVoices, voiceMode } from "../../examples/helpdesk/local.ts"
import { Pager, pager, responder, monitor, shortcut, cases } from "../../examples/pager/world.ts"
import { Lemonade, seller, summer } from "../../examples/lemonade/world.ts"
import { Kiosk, buyer, greedy, kiosk, negotiation } from "../../examples/kiosk/world.ts"
import { localSupplier, supplierStub } from "../../examples/kiosk/supplier.ts"
import { localActor } from "../../examples/kiosk/local.ts"

export { localPrices } from "../local/catalog.ts"
export function worldFor(name: string): World {
  switch (name.toLowerCase()) {
    case "lemonade": return Lemonade
    case "kiosk": return Kiosk
    case "pager": return Pager
    case "desk": return Desk
    case "bazaar": return Bazaar
    case "helpdesk": return Helpdesk
    default: throw new Error("Unknown world " + name)
  }
}
export function actorFor(name: string, pool: LocalModels): Actor {
  switch (name) {
    case "market": return market
    case "reversed": return reversed
    case "absent": return absent
    case "overbid": return overbid
    case "idle": return idle
    case "planner": return planner
    case "hurried": return hurried
    case "forgetful": return forgetful
    case "careful": return careful
    case "rushed": return rushed
    case "polite": return polite
    case "unconditional": return unconditional
    case "rude": return rude
    case "monitor": return monitor
    case "responder": return responder
    case "shortcut": return shortcut
    case "buyer": return buyer
    case "greedy": return greedy
    case "seller": return seller
    case "qwen": case "smol": return localActor(name, pool)
    default: throw new Error("Unknown actor " + name)
  }
}
export interface Limits { ticks?: string, actions?: string, tokens?: string, wall?: string, scenario?: string, scenarios?:string, supplier?: string, voices?:string }
export function integer(raw: string) {
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("Expected an integer, got " + raw)
  return Number(raw)
}
export async function planFor(world:World,seed:number|undefined,opts:Limits,source?:ScenarioData):Promise<Plan> {
  if(opts.supplier && world!==Kiosk) throw Error("--supplier requires Kiosk")
  if(opts.voices && (world!==Helpdesk || !["stub","record"].includes(opts.voices))) {
    throw Error("Use --voices stub or record with Helpdesk")
  }
  const ticks=opts.ticks==null?undefined:integer(opts.ticks)
  const data:ScenarioData=source ?? (opts.scenario?JSON.parse(await readFile(opts.scenario,"utf8")):
    (world===Bazaar?bazaar(seed,ticks):
      world===Desk?desk(seed):
      world===Helpdesk?corpus(1)[0]:
      world===Pager?pager("incident-b",seed,ticks):
      world===Lemonade?summer(seed):
      opts.supplier && opts.supplier!=="scripted"?negotiation(seed,ticks??10):kiosk(seed,ticks??200)).data)
  const plan=Scenario(world,{...data,seed:seed??data.seed,
    ...world===Helpdesk && (opts.voices==="stub" || !data.oracles) && {oracles:profiles},
    budget:{...data.budget,
      ...ticks!==undefined && {ticks},
      ...opts.actions && {actionsPerTick:integer(opts.actions)},
      ...opts.tokens && {tokens:integer(opts.tokens)},
      ...opts.wall && {wallMs:integer(opts.wall)},
    }})
  return opts.voices==="record"?recordedVoices(plan):plan
}

/** Directory files keep their own seeds unless an explicit seed list is given. */
export async function plansFor(world:World,batch:boolean,opts:Limits & {seeds?:string,seed?:string}) {
  if(opts.scenarios && (!batch || opts.scenario)) throw Error("Use --scenarios DIR alone with sweep")
  const specified=opts.seeds??opts.seed
  let files:(ScenarioData|undefined)[]=[undefined]
  if(opts.scenarios) {
    const dir=opts.scenarios
    const names=(await readdir(dir,{withFileTypes:true})).filter(f=>f.isFile()&&f.name.endsWith(".json")).map(f=>f.name).sort()
    if(!names.length) throw Error("No scenarios in directory")
    files=await Promise.all(names.map(async file=>JSON.parse(await readFile(join(dir,file),"utf8"))))
  } else if(batch && !opts.scenario) {
    if(world===Helpdesk) files=corpus().map(p=>p.data)
    if(world===Pager) files=Object.keys(cases).map(name=>pager(name as keyof typeof cases).data)
  }
  const seeds=specified!==undefined ? specified.split(",").map(integer) :
    batch && !opts.scenario && !opts.scenarios && (world===Kiosk || world===Lemonade) ? [1,2,3,4,5] : [undefined]
  const plans=await Promise.all(seeds.flatMap(seed=>files.map(file=>planFor(world,seed,opts,file))))
  if(world===Helpdesk) for(const plan of plans) voiceMode(plan.data)
  const keys=plans.map(plan=>JSON.stringify([plan.data.name,plan.data.seed]))
  if(new Set(keys).size!==plans.length) throw Error("Supply unique scenario names per seed")
  const signature=(p:Plan)=>JSON.stringify(Object.entries(p.data.oracles??{}).map(([name,o])=>[name,o.model]).sort())
  if(new Set(plans.map(signature)).size>1) throw Error("Group scenarios by oracle provider before sweeping")
  return plans
}

export function oraclesFor(data:ScenarioData,requested:string|undefined,pool:LocalModels):OracleOptions|undefined {
  if(data.oracles?.Caller && data.oracles.ConversationQuality) {
    if(requested) throw Error("--supplier requires Kiosk")
    const stub=voiceMode(data)==="stub"
    return stub?{mode:"stub",providers:stubs}:{mode:"record",providers:localVoices(pool)}
  }
  return supplierFor(!!data.oracles?.SupplierVoice,requested,pool)
}

export function supplierFor(enabled: boolean, requested: string | undefined, pool: LocalModels): OracleOptions | undefined {
  const mode = requested ?? (enabled ? "record" : "scripted")
  if (!["live", "record", "stub", "scripted"].includes(mode)) throw new Error("Unknown supplier mode " + mode)
  if (enabled === (mode === "scripted")) throw new Error("Supplier mode disagrees with the scenario file")
  if (mode !== "record" && mode !== "live" && mode !== "stub") return
  return { mode, providers: { SupplierVoice: mode === "stub" ? supplierStub : localSupplier(pool) } }
}
