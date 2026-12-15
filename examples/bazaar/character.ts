import { Effect } from "effect"
import { simultaneous } from "../../packages/index.ts"
import { processActor } from "../../packages/process/index.ts"
import { saffronTurn, cobalt, vendor } from "./actors.ts"
import { Saffron } from "./world.ts"

// A scripted AI.Process is optional. It runs under its own session, and can
// remember previous replies without receiving another seat's transcript.
const character=processActor({
  name:"Saffron",version:"auction-1",api:Saffron,
  play:({seat,prior})=>Effect.gen(function*(){
    const price=yield* saffronTurn(seat)
    const previous=prior.at(-1)?.split(".")[0]
    return (price===undefined?"No offer":"My target was "+price+" cents")+". "+(previous?"Last round — "+previous+".":"Opening round.")
  }),
})
export const cast=simultaneous("cast","saffron",{saffron:character,cobalt,vendor})
