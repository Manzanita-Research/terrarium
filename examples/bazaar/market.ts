import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Gate } from "../../packages/core/index.ts"

export const roles=["saffron","cobalt","vendor"] as const
const Role=S.Literals(roles)
const Buyer=S.Literals(["saffron","cobalt"])
export type Role=typeof Role.Type
export type Buyer=typeof Buyer.Type
const Price=S.Int.check(S.isBetween({minimum:1,maximum:10000}))
const funds={owner:Role,cashCents:S.Int,units:S.Int}
const Receipt=S.Struct({
  round:S.Int,askCents:S.NullOr(Price),topBidCents:S.NullOr(Price),
  winner:S.NullOr(Buyer),paidCents:S.Int,unfundedCents:S.optionalKey(S.Array(Price)),
  reason:S.Literals(["trade","no-ask","no-bid","below-ask","rejected"]),
})
export type Receipt=typeof Receipt.Type
const price={priceCents:Price}
class Funded extends D.Event("Funded",funds) {}
class Submitted extends D.Event("Submitted",{owner:Role,...price}) {}
class Bought extends D.Event("Bought",{owner:Buyer,...price}) {}
class Sold extends D.Event("Sold",{owner:S.Literal("vendor"),...price}) {}
class Expired extends D.Event("Expired",{owner:Role}) {}
class Published extends D.Event("Published",{receipt:Receipt}) {}

class AlreadySubmitted extends D.Rejection("AlreadySubmitted") {}
class InsufficientFunds extends D.Rejection("InsufficientFunds") {}
class SoldOut extends D.Rejection("SoldOut") {}
class NoMatch extends D.Rejection("NoMatch") {}
const offer={input:price,events:[Submitted],middleware:[Gate],rejects:[AlreadySubmitted]} as const
class BidSaffron extends D.Command("BidSaffron",offer) {}
class BidCobalt extends D.Command("BidCobalt",offer) {}
class AskVendor extends D.Command("AskVendor",offer) {}
export class ExecuteTrade extends D.Command("ExecuteTrade",{
  input:{priority:Buyer},events:[Bought,Sold],rejects:[InsufficientFunds,SoldOut,NoMatch],
}) {}
export class Expire extends D.Command("Expire",{input:{owner:Role},events:[Expired]}) {}
export class Publish extends D.Command("Publish",{input:{receipt:Receipt},events:[Published]}) {}

const Purse=S.Struct({cashCents:S.Int,units:S.Int,offerCents:S.NullOr(Price)})
export type Purse=typeof Purse.Type
const initial:Purse={cashCents:0,units:0,offerCents:null}
function submit(s:Purse,owner:Role,priceCents:number) {
  return s.offerCents===null?[new Submitted({owner,priceCents})]:new AlreadySubmitted()
}
const balance={
  Funded:(_:Purse,e:Funded)=>({cashCents:e.cashCents,units:e.units,offerCents:null}),
  Submitted:(s:Purse,e:Submitted)=>({...s,offerCents:e.priceCents}),
  Bought:(s:Purse,e:Bought)=>({...s,cashCents:s.cashCents-e.priceCents,units:s.units+1}),
  Sold:(s:Purse,e:Sold)=>({...s,cashCents:s.cashCents+e.priceCents,units:s.units-1}),
  Expired:(s:Purse)=>({...s,offerCents:null}),
}

// One stream per trader. Even the RPC's stream/version receipt is private to
// that trader, independent of how many competitors have already submitted.
export class Wallet extends D.Aggregate("Wallet",{
  id:Role,state:Purse,initial,events:[Funded,Submitted,Bought,Sold,Expired,Published],
  commands:[BidSaffron,BidCobalt,AskVendor,Expire,Publish],
  keyOf:c=>c._tag==="BidSaffron"?"saffron":c._tag==="BidCobalt"?"cobalt":c._tag==="Expire"?c.owner:"vendor",
  decide:{
    BidSaffron:(s,c)=>submit(s,"saffron",c.priceCents),
    BidCobalt:(s,c)=>submit(s,"cobalt",c.priceCents),
    AskVendor:(s,c)=>submit(s,"vendor",c.priceCents),
    Expire:(_,c)=>[new Expired({owner:c.owner})],
    Publish:(_,c)=>[new Published({receipt:c.receipt})],
  },
  evolve:{...balance,Published:s=>s},
  invariants:{Solvent:s=>s.cashCents>=0,HasStock:s=>s.units>=0},
}) {}

export type Table=Record<Role,Purse>
export function resolve(book:Table,priority:Buyer,round:number):Receipt {
  const askCents=book.vendor.offerCents
  const a=book.saffron.offerCents??0,b=book.cobalt.offerCents??0
  const topBidCents=Math.max(a,b)||null
  const reason=askCents===null?"no-ask":topBidCents===null?"no-bid":topBidCents<askCents?"below-ask":"trade"
  const winner=reason==="trade"?(a===b?priority:a>b?"saffron":"cobalt"):null
  return {round,askCents,topBidCents,winner,paidCents:winner?topBidCents!:0,reason}
}
export const total=(t:Table,field:"cashCents"|"units")=>roles.reduce((sum,key)=>sum+t[key][field],0)

export class Exchange extends D.Decision(ExecuteTrade,{
  reads:{saffron:Wallet,cobalt:Wallet,vendor:Wallet},
  keyOf:()=>({saffron:"saffron",cobalt:"cobalt",vendor:"vendor"} as const),
  decide:(streams,c)=>{
    const {saffron,cobalt,vendor}=streams
    const {winner,paidCents}=resolve({saffron:saffron.state,cobalt:cobalt.state,vendor:vendor.state},c.priority,0)
    if(!winner) return new NoMatch()
    if(!vendor.state.units) return new SoldOut()
    const buyer=streams[winner]
    if(buyer.state.cashCents<paidCents) return new InsufficientFunds()
    return [
      buyer.record(new Bought({owner:winner,priceCents:paidCents})),
      vendor.record(new Sold({owner:"vendor",priceCents:paidCents})),
    ]
  },
  transitions:{
    ConservesCash:({before,after})=>total(before,"cashCents")===total(after,"cashCents"),
    ConservesGoods:({before,after})=>total(before,"units")===total(after,"units"),
  },
}) {}

const projected={from:[Wallet],key:S.String,keyOf:{Wallet:()=>"one"},middleware:[Gate]} as const
function purse<const N extends string>(name:N,owner:Role) {
  return D.View(name,{
    ...projected,state:Purse,initial,
    evolve:{
      Funded:(s,e)=>e.owner===owner?balance.Funded(s,e):s,
      Submitted:(s,e)=>e.owner===owner?balance.Submitted(s,e):s,
      Bought:(s,e)=>e.owner===owner?balance.Bought(s,e):s,
      Sold:(s,e)=>e.owner===owner?balance.Sold(s,e):s,
      Expired:(s,e)=>e.owner===owner?balance.Expired(s):s,
    },
  })
}
export class SaffronPurse extends purse("SaffronPurse","saffron") {}
export class CobaltPurse extends purse("CobaltPurse","cobalt") {}
export class VendorPurse extends purse("VendorPurse","vendor") {}
export class Board extends D.View("Board",{
  ...projected,state:S.Array(Receipt),initial:[],
  evolve:{Funded:s=>s,Published:(s,e)=>[...s,e.receipt]},
}) {}

export class Opening extends D.View("Opening",{
  from:[Wallet],key:S.String,keyOf:{Wallet:()=>"one"},
  state:S.Struct({cashCents:S.Int,units:S.Int}),initial:{cashCents:0,units:0},
  evolve:{Funded:(s,e)=>({cashCents:s.cashCents+e.cashCents,units:s.units+e.units})},
}) {}
