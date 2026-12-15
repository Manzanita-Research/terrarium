import * as desk from "../../examples/desk/display.ts"
import * as helpdesk from "../../examples/helpdesk/display.ts"
import * as pager from "../../examples/pager/display.ts"

/** Register only dependency-free presentation helpers. World execution stays outside the browser. */
const formats = new Map([["Pager",pager],["Helpdesk",helpdesk],["Desk",desk]])
export const display=(world:string)=>formats.get(world)
