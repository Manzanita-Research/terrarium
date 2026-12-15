import * as bazaar from "../../examples/bazaar/display.ts"
import * as desk from "../../examples/desk/display.ts"
import * as helpdesk from "../../examples/helpdesk/display.ts"
import * as pager from "../../examples/pager/display.ts"

/** Register only dependency-free presentation helpers. World execution stays outside the browser. */
type Display={command:typeof desk.command,read:typeof desk.read,change?:typeof bazaar.change,settlement?:typeof bazaar.settlement}
const formats = new Map<string,Display>([["Pager",pager],["Helpdesk",helpdesk],["Desk",desk],["Bazaar",bazaar]])
export const display=(world:string)=>formats.get(world)
