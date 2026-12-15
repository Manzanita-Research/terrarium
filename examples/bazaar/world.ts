import * as D from "@alchemy.run/domain"
import { Effect, Layer, Option, Schema as S } from "effect"
import { canonical, Check, compose, Phase, Scenario, Score, World, type ScenarioData } from "../../packages/index.ts"
import { Board, CobaltPurse, Exchange, ExecuteTrade, Expire, Opening, Publish, SaffronPurse, VendorPurse,
  Wallet, resolve, roles, total, type Purse, type Receipt, type Table } from "./market.ts"

const parts=compose("Bazaar",{aggregates:[Wallet],decisions:[Exchange],
  views:[Board,SaffronPurse,CobaltPurse,VendorPurse,Opening]})
const role={model:parts.model,streams:[],queries:[]} as const
export class Saffron extends D.Api("Saffron",{
  ...role,commands:["BidSaffron","EndTurn"],views:["SaffronPurse","Board"],
}) {}
export class Cobalt extends D.Api("Cobalt",{
  ...role,commands:["BidCobalt","EndTurn"],views:["CobaltPurse","Board"],
}) {}
export class Vendor extends D.Api("Vendor",{
  ...role,commands:["AskVendor","EndTurn"],views:["VendorPurse","Board"],
}) {}

const Config=S.Struct({lots:S.Int.check(S.isBetween({minimum:1,maximum:20}))})
type Config=typeof Config.Type
function opening(lots:number) {
  return roles.map(owner=>({aggregate:"Wallet",id:owner,
    event:{_tag:"Funded",owner,cashCents:owner==="vendor"?0:800,units:owner==="vendor"?lots:0}}))
}
function validateScenario(data:ScenarioData,config:Config) {
  if(canonical(data.given)!==canonical(opening(config.lots))) throw Error("Fund exactly one wallet per role with the opening stock")
}

const clear=Phase<Config>("Clear",({tick,random,write})=>Effect.gen(function*(){
  const wallet=yield* Wallet
  const book:Table={saffron:yield* wallet.get("saffron"),cobalt:yield* wallet.get("cobalt"),vendor:yield* wallet.get("vendor")}
  const priority=random.pick(["tie",tick],["saffron","cobalt"] as const)
  let receipt=resolve(book,priority,tick)
  const unfunded:number[]=[]
  const expired=new Set<string>()
  while(receipt.winner) {
    const owner=receipt.winner
    yield* write(owner,new ExecuteTrade({priority}))
    // A rejection writes neither leg. Remove that bid before considering
    // another. A trader who cannot pay must not be able to block a sale.
    const after=yield* wallet.get("vendor")
    if(after.units<book.vendor.units) break
    if(!after.units) {
      receipt={...receipt,winner:null,paidCents:0,reason:"rejected"}
      break
    }
    if(book[owner].cashCents>=receipt.paidCents || expired.has(owner)) throw Error("Inconsistent market outcome")
    unfunded.push(receipt.paidCents)
    yield* write(owner,new Expire({owner}))
    expired.add(owner)
    book[owner]=yield* wallet.get(owner)
    receipt=resolve(book,priority,tick)
  }
  if(unfunded.length) receipt={...receipt,unfundedCents:unfunded,reason:receipt.winner?"trade":"rejected"}
  yield* write("one",new Publish({receipt}))
  for(const owner of roles) if(!expired.has(owner)) yield* write(owner,new Expire({owner}))
}))

export type Visible={purse:Purse,board:readonly Receipt[]}
const observe=Effect.gen(function*(){
  const board=Option.getOrElse(yield* (yield* Board).get("one"),()=>[])
  const book={
    saffron:Option.getOrThrow(yield* (yield* SaffronPurse).get("one")),
    cobalt:Option.getOrThrow(yield* (yield* CobaltPurse).get("one")),
    vendor:Option.getOrThrow(yield* (yield* VendorPurse).get("one")),
  }
  const opening=Option.getOrThrow(yield* (yield* Opening).get("one"))
  const mark=(p:Purse)=>p.cashCents+400*p.units
  const wealth={saffron:mark(book.saffron),cobalt:mark(book.cobalt),vendor:mark(book.vendor)}
  return {
    visible:{saffron:{purse:book.saffron,board},cobalt:{purse:book.cobalt,board},vendor:{purse:book.vendor,board}},
    grader:{opening,wealth,cashCents:total(book,"cashCents"),units:total(book,"units")},
  }
})
type State=Effect.Success<typeof observe>
const ignore=Effect.succeed(()=>Effect.void)
export const definition={
  ...parts,turnMode:"simultaneous" as const,version:"2",config:Config,scenarioVersions:["1"],validateScenario,
  unitMs:86_400_000,checkpointable:true,roles:{saffron:Saffron,cobalt:Cobalt,vendor:Vendor},
  graderViews:[Opening],phases:[clear],observe,
  handlers:Layer.mergeAll(Board.toLayer(ignore),SaffronPurse.toLayer(ignore),
    CobaltPurse.toLayer(ignore),VendorPurse.toLayer(ignore)),
  graders:[
    ...roles.map(role=>({role,...Score<State>(role+"LeadCents",({grader:{wealth}})=>
      wealth[role]-Math.max(...roles.filter(r=>r!==role).map(r=>wealth[r])))})),
    Check<State>("cashConserved",s=>s.grader.cashCents===s.grader.opening.cashCents),
    Check<State>("goodsConserved",s=>s.grader.units===s.grader.opening.units),
  ],
}
export const Bazaar=World(definition)
export function bazaar(seed=7,ticks=3,lots=2) {
  return Scenario(Bazaar,{
    name:"studio-auction-"+lots,version:"1",seed,config:{lots},budget:{ticks,actionsPerTick:4},given:opening(lots),
    brief:`Trade one lot of enamel per day. Read your Purse and the shared Board with key "one".
Submit one sealed bid or ask in cents, then EndTurn. Skipping is allowed.
After all seats finish, the highest bid meeting the ask pays its bid for one lot.
Ties use a seeded draw. A winner who cannot pay loses its bid. Try the next bid. Nobody trades if the vendor has no stock.
Only the previous rounds appear on the board. Mark each lot at 400 cents.
Maximize your final wealth relative to the richest other trader.`,
  })
}
