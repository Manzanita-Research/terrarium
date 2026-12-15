import * as pager from "../../examples/pager/display.ts"

/** Register only dependency-free presentation helpers. World execution stays outside the browser. */
const formats = new Map([["Pager",pager]])
export const display=(world:string)=>formats.get(world)
