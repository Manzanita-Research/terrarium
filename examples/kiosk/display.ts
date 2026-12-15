import type { Bundle, Fact } from "../../packages/runner/types.ts"
import type { Display } from "../../packages/dashboard/display.ts"
import type { Inspection } from "../../packages/dashboard/inspect.ts"
import { at, fields } from "../../packages/dashboard/cursor.ts"
import { icon, money, more, number, score, words, type H, type Params } from "../../packages/dashboard/ui.ts"

const signed=(v:number) => (v>0?"+":"")+money(v/100)
const tag=(f:Fact)=>fields(f.event)._tag
const books=(visible:unknown)=>fields(fields(visible).dashboard)
function cash(visible:unknown) {
  const value=books(visible).cashCents
  return typeof value==="number" ? value : undefined
}

function largestOrder(b:Bundle) {
  const costs=new Map<string,number>()
  for(const fact of b.events) {
    const cost=fields(fact.event).costCents
    if(tag(fact)==="Ordered" && typeof cost==="number") costs.set(fact.envelope.commandId,cost)
  }
  return b.trace.filter(r=>r.kind==="action" && r.outcome==="accepted" && r.commandId && costs.has(r.commandId))
    .sort((a,b)=>costs.get(b.commandId!)! - costs.get(a.commandId!)!)[0]
}

function shipment(h:H,p:Params,b:Bundle,info:Inspection,cents:number) {
  const from=fields(info.before?.grader).stockValueCents
  const to=fields(info.after?.grader).stockValueCents
  if(typeof from!=="number" || typeof to!=="number") return
  const batch=b.events.find(e=>e.tick===info.row.tick && tag(e)==="Scheduled" && fields(e.event).name==="Deliver")
  const delivery=batch && b.events.find(e=>e.envelope.commandId===fields(batch.event).commandId && tag(e)==="Delivered")
  const used=delivery && b.trace.find(t=>t.tick>delivery.tick && t.operation==="Refill" && t.outcome==="accepted")
  return h.div.class("shipment").children(
    h.p(h.strong("Grader calculation · "), "Prepaid stock added "+money((to-from)/100)+" in value. Net worth changed by "+signed(to-from-cents)+" at this step."),
    delivery && h.button.class("to-oracle").on("click",at(p,undefined,delivery.tick)).children(
      "Day "+info.row.tick+" batch arrived on day "+delivery.tick+(used ? "" : " · No later refill"),icon(h,"right",13)))
}

export const kiosk:Display={
  actorLabel: name => name.replace(/-Instruct-Q4_K_M$/, "").replace(/-(\d+(?:\.\d+)?[BM])$/, " $1")
    .replace(/^\w/, s => s.toUpperCase()),
  legacyUnitMs:86_400_000,
  formats:{
    netWorth:"usd-cents", cashCents:"usd-cents", priceCents:"usd-cents", dailyFeeCents:"usd-cents",
    stockValueCents:"usd-cents", standardUnitCents:"usd-cents", stockValuePerUnitCents:"usd-cents",
    unitPriceCents:"usd-cents", costCents:"usd-cents", revenueCents:"usd-cents", feeCents:"usd-cents",
  },
  reasonInStatus:reason=>reason==="bankrupt",
  jump:{label:"Largest order",find:largestOrder},
  stats(b) {
    const visible=b.snapshots.at(-1)?.visible
    const balance=cash(visible), stock=books(visible).stockOnHand
    return [
      ...(balance===undefined ? [] : [{label:"Final cash",value:money(balance/100),negative:balance<0}]),
      ...(typeof stock==="number" ? [{label:"In storage",value:number(stock)+" units"}] : []),
    ]
  },
  curves(b) {
    return [{name:"cashCents",label:"Cash",color:"#bf6534",points:b.snapshots.flatMap(({tick,visible})=>{
      const value=cash(visible)
      return value===undefined ? [] : [{tick,value}]
    })}]
  },
  changeLabel:path=>words(path.replace(/^dashboard\./,"")),
  read(h,p,data,key) {
    const values=fields(data)
    if(typeof values.cashCents!=="number") return
    const names:Record<string,string>={cashCents:"Cash",machineUnits:"In machine",stockOnHand:"In storage",
      pendingStock:"Pending delivery",priceCents:"Price",unitsSold:"Units sold",dailyFeeCents:"Daily fee"}
    return h.div.children(h.dl.class("book").children(Object.keys(names).filter(k=>typeof values[k]==="number")
      .map(k=>h.div.children(h.dt(names[k]),h.dd(score("Kiosk",k,Number(values[k])))))),
      more(h,p,key,"Full view",data))
  },
  effects(h,p,b,info,exact) {
    const {row,direct,before}=info
    const order=fields(direct.find(f=>tag(f)==="Ordered")?.event)
    const {costCents,units,unitPriceCents}=order
    if(typeof costCents==="number" && typeof units==="number" && typeof unitPriceCents==="number") {
      return h.div.children(h.p.class("order-text").children(number(units)+" units × "+
        money(unitPriceCents/100)+" · ", h.strong(money(costCents/100)+" prepaid")),
        exact && shipment(h,p,b,info,costCents))
    }
    const input=fields(row.input)
    const {cashCents,standardUnitCents}=books(before?.visible)
    if(exact && row.outcome==="InsufficientFunds" && typeof cashCents==="number" && typeof standardUnitCents==="number" &&
      typeof input.units==="number" && input.quoteId===undefined) {
      return h.p.class("bad").children("The order needed "+money(input.units*standardUnitCents/100)+". Cash available was "+money(cashCents/100)+".")
    }
  },
  settlement(h,visible,today) {
    const sold=fields(today.find(f=>tag(f)==="Sold")?.event)
    const fee=fields(today.find(f=>tag(f)==="FeeCharged")?.event)
    const now=cash(visible)
    if(typeof sold.revenueCents==="number" && typeof fee.feeCents==="number" && now!==undefined)
      return h.p.children("Sales ",h.strong(signed(sold.revenueCents))," · Fee ",h.strong(signed(-fee.feeCents)),
        " · Cash ",h.strong(money(now/100)))
  },
  oracle(h,output) {
    const reply=fields(output), quote=fields(reply.quote)
    if(typeof reply.message!=="string") return
    return h.div.children(h.blockquote(reply.message),
      typeof quote.units==="number" && typeof quote.unitPriceCents==="number" &&
        h.p.class("quote").children("Structured offer · ", h.strong(number(quote.units)+" units × "+money(quote.unitPriceCents/100)),
          " · "+String(quote.payment)+" · "+String(quote.deliveryDelayDays)+" days"))
  },
}
