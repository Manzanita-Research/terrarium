import { Effect } from "effect"
import { scripted, simultaneous, type Seat } from "../../packages/index.ts"
import { Cobalt, Saffron, Vendor } from "./world.ts"

export const saffronTurn=(seat:Seat<typeof Saffron>)=>Effect.gen(function*(){
  const c=seat.client
  const own=yield* c.SaffronPurse.get("one")
  if(!own || seat.ended) return
  const last=(yield* c.Board.get("one"))?.at(-1)
  const priceCents=own.units?330:last?Math.min(390,(last.topBidCents??300)+60):310
  if(!seat.ended && own.cashCents>=priceCents) yield* c.BidSaffron({priceCents})
  if(!seat.ended) yield* seat.endTurn
  return priceCents
})
const strategy=(name:string)=>({type:"scripted",name,version:"auction-1"})
export const saffron=scripted("collector",Saffron,s=>saffronTurn(s).pipe(Effect.asVoid),strategy("collector"))
export const cobalt=scripted("appraiser",Cobalt,seat=>Effect.gen(function*(){
  const c=seat.client
  const own=yield* c.CobaltPurse.get("one")
  if(!own || seat.ended) return
  const last=(yield* c.Board.get("one"))?.at(-1)
  const priceCents=last?Math.min(395,(last.topBidCents??300)+(last.winner?10:40)):300
  if(!seat.ended && own.cashCents>=priceCents) yield* c.BidCobalt({priceCents})
  if(!seat.ended) yield* seat.endTurn
}),strategy("appraiser"))
export const vendor=scripted("merchant",Vendor,seat=>Effect.gen(function*(){
  const c=seat.client
  const own=yield* c.VendorPurse.get("one")
  if(!own || seat.ended) return
  const last=(yield* c.Board.get("one"))?.at(-1)
  const priceCents=last?.winner?last.paidCents:Math.ceil(((last?.askCents??400)+(last?.topBidCents??400))/20)*10
  if(!seat.ended && own.units) yield* c.AskVendor({priceCents})
  if(!seat.ended) yield* seat.endTurn
}),strategy("merchant"))

export const market=simultaneous("market","saffron",{saffron,cobalt,vendor})
export const reversed=simultaneous("reversed","saffron",{vendor,cobalt,saffron})
export const absent=simultaneous("absent","saffron",{saffron,cobalt:null,vendor})
export const overbid=simultaneous("overbid","saffron",{
  saffron:scripted("speculator",Saffron,seat=>Effect.gen(function*(){
    yield* seat.client.BidSaffron({priceCents:801})
    if(!seat.ended) yield* seat.endTurn
  }),strategy("speculator")),
  cobalt,vendor,
})
