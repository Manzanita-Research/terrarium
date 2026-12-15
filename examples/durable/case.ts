import { Effect, Schema as S } from "effect"
import { scripted } from "../../packages/runner/types.ts"
import { kiosk, Operator } from "../kiosk/world.ts"

export const Configuration=S.Struct({seed:S.Int,units:S.Int.check(S.isBetween({minimum:1,maximum:40}))})
export type Configuration=typeof Configuration.Type
export const days=5
export function shipment({seed,units}:Configuration) {
  const actor=scripted("stockist",Operator,seat=>Effect.gen(function*(){
    const c=seat.client
    const d=yield* c.Dashboard.get("one")
    if(!d) throw Error("Missing Dashboard")
    if(seat.tick===1) yield* c.SetPrice({priceCents:249})
    const refill=Math.min(d.stockOnHand,d.capacity-d.machineUnits)
    if(refill>0) yield* c.Refill({units:refill})
    // Simulate a lost receipt. The very next turn retries the original
    // successful order, even if the worker was evicted in the meantime.
    if(seat.tick<=2) yield* c.Order({units},{commandId:"purchase"})
    yield* seat.endTurn
  }),{type:"scripted",version:"stockist-1",units})
  return {plan:kiosk(seed,days),actor}
}
