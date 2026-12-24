// Side-effect entry point for the demo browser. Keep execution modules out of this graph.
import { registerDisplay } from "../packages/dashboard/display.ts"
import { fields } from "../packages/dashboard/cursor.ts"
import { words } from "../packages/dashboard/ui.ts"
import * as bazaar from "./bazaar/display.ts"
import * as desk from "./desk/display.ts"
import * as dykebench from "./dykebench/display.ts"
import * as helpdesk from "./helpdesk/display.ts"
import { kiosk } from "./kiosk/display.ts"
import * as pager from "./pager/display.ts"

registerDisplay("Kiosk",kiosk)
registerDisplay("Lemonade",{legacyUnitMs:86_400_000,formats:{cash:"usd-cents",price:"usd-cents"}})
registerDisplay("Pager",pager)
registerDisplay("Desk",desk)
registerDisplay("DykeBench",dykebench)
registerDisplay("Helpdesk",{
  ...helpdesk,
  oracle(h,output) {
    const reply=fields(output)
    const text=reply.text ?? reply.reason
    if(typeof text==="string") return h.blockquote(text)
  },
  judge(settings,output) {
    const version=fields(settings).rubricVersion, reason=fields(output).reason
    return {version:typeof version==="string"?version:undefined,reason:typeof reason==="string"?reason:undefined}
  },
})
registerDisplay("Bazaar",{
  ...bazaar,
  changeLabel:words,
  formats:{
    saffronLeadCents:"usd-cents",cobaltLeadCents:"usd-cents",vendorLeadCents:"usd-cents",
    cashCents:"usd-cents",offerCents:"usd-cents",priceCents:"usd-cents",paidCents:"usd-cents",
    askCents:"usd-cents",topBidCents:"usd-cents",
  },
})
