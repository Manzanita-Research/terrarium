import { DurableObject } from "cloudflare:workers"
import type { DurableObjectNamespace } from "@cloudflare/workers-types"
import { Effect, Schema as S, Semaphore } from "effect"
import { advance, stored } from "../../packages/durable/controller.ts"
import { Configuration, shipment } from "./case.ts"

interface Env { EPISODES:DurableObjectNamespace<TerrariumEpisode> }
const command=S.Struct({...Configuration.fields,tick:S.Int.check(S.isGreaterThan(0))})
type Command=typeof command.Type
const decode=S.decodeUnknownSync(command,{onExcessProperty:"error"})

export class TerrariumEpisode extends DurableObject<Env> {
  private readonly boot=crypto.randomUUID()
  private readonly writer=Semaphore.makeUnsafe(1)
  async advance(input:Command) {
    const request=decode(input)
    const {plan,actor}=shipment(request)
    const id=this.ctx.id.name
    if(!id) throw Error("An episode name is required")
    const result=await Effect.runPromise(this.writer.withPermits(1)(
      advance(this.ctx.storage,plan,actor,id,request.tick)))
    return {...result,boot:this.boot}
  }
  async inspect() {
    const bundle=await Effect.runPromise(this.writer.withPermits(1)(stored(this.ctx.storage)))
    return {boot:this.boot,bundle:bundle??null}
  }
}

// Only the loopback Miniflare harness uses this entry point. There is no
// endpoint for scripts, URLs, model credentials, raw events or arbitrary RPC.
export default {
  async fetch(request:Request,env:Env) {
    const id=new URL(request.url).pathname.slice(1)
    if(!/^[a-z][a-z0-9-]{0,55}$/.test(id)) return new Response("Invalid episode name",{status:400})
    const episode=env.EPISODES.getByName(id)
    if(request.method==="GET") return Response.json(await episode.inspect())
    if(request.method!=="POST") return new Response(null,{status:405})
    try {
      const input=decode(await request.json())
      return Response.json(await episode.advance(input))
    } catch(error) {
      return new Response(error instanceof Error?error.message:"Failed request",{status:409})
    }
  },
}
