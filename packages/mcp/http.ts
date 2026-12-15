import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import * as DomainAi from "@alchemy.run/domain/Ai"
import { Effect, Layer } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { HttpRouter } from "effect/http"
import { exposure, operations } from "../runner/adapter.ts"
import type { HarnessReport, Seat, SessionHost } from "../runner/types.ts"

export const protocol = "2025-11-25"
export const seatHeader = "x-terrarium-seat"
export const turnHeader = "x-terrarium-turn"
export interface Connection {
  readonly url: string
  readonly headers: Readonly<Record<string,string>>
  readonly tools: readonly string[]
  readonly brief: string
  readonly budget: SessionHost["budget"]
  readonly role: string
}
interface Barrier {
  enter: () => Promise<Seat | undefined>
  leave: (seat: Seat) => Promise<Seat | undefined>
  disconnected: () => void
}
interface RequestBody {
  id?: string | number
  method?: string
  params?: { name?: string, arguments?: Record<string,unknown>, protocolVersion?: string, clientInfo?: { version?: string } }
}

async function read(req:IncomingMessage) {
  const chunks:Buffer[]=[]
  let bytes=0
  for await (const part of req) {
    bytes+=part.length
    if (bytes>1024*1024) throw new Error("Request too large")
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString("utf8")
}

function invalidInput(bytes:string) {
  try {
    const {result}=JSON.parse(bytes)
    return result?.isError===true && result._meta?.["website.effect/toolError"]?.kind==="invalidInput"
  } catch { return false }
}

function fail(res: ServerResponse, code: number, message: string) {
  if (!res.headersSent) {
    res.writeHead(code,{"content-type":"application/json"})
    res.end(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32000,message}}))
  } else res.destroy()
}

/** Only the transport knows the temporary header. The generated tool handlers
 * forward it to Gate, where the runner independently checks the active turn. */
export function listen(host:SessionHost, barrier:Barrier, report:HarnessReport, idleMs?:number) {
  return Effect.gen(function* () {
    const context=yield* Effect.context<unknown>()
    const {api,brief,role,budget}=host
    const token=randomUUID()
    const tools=operations(api)
    const routes=DomainAi.toMcp(api,{expose:exposure(api)}).pipe(
      Layer.provide(McpServer.layerHttp({
        path:"/mcp",name:"terrarium",version:"0.1.0",protocols:[McpProtocol.v2025_11_25],maxSessions:1,
        instructions:brief+" Use a distinct commandId for each command. EndTurn advances the simulation.",
      })),Layer.provide(Layer.succeedContext(context)))
    const web=HttpRouter.toWebHandler(routes,{disableLogger:true})
    yield* Effect.addFinalizer(()=>Effect.promise(web.dispose))
    yield* Effect.tryPromise(web.ready)
    // One HTTP exchange per tool. A held EndTurn response releases the client
    // only once the next role surface is ready, including the settlement barrier.
    let busy=false, checked=0
    // The sessionful transport can return 405 to GET. A lease after successful
    // negotiation lets an attach client depart without sending an HTTP DELETE.
    let lease:ReturnType<typeof setTimeout>|undefined
    const renew=()=>{
      clearTimeout(lease)
      if(idleMs && report.protocol.negotiated && !busy) lease=setTimeout(barrier.disconnected,idleMs)
    }
    let flush: PromiseWithResolvers<void> | undefined
    const serve=async(req:IncomingMessage,res:ServerResponse)=>{
      if (req.url!=="/mcp") return fail(res,404,"No such endpoint")
      if (req.headers[seatHeader]!==token) return fail(res,403,"Unknown seat")
      const method=req.method!
      if (!["GET","POST","DELETE"].includes(method)) return fail(res,405,"Unsupported method")
      const signal=new AbortController()
      res.once("close",()=>signal.abort())
      const headers=new Headers()
      for (const [name,value] of Object.entries(req.headers)) if(typeof value==="string") headers.set(name,value)
      let body=method==="POST"?await read(req):undefined
      const item:RequestBody=body?JSON.parse(body):{}
      if(JSON.stringify(item).includes(token)) return fail(res,400,"Private value in public arguments")
      if(Array.isArray(item) || !item || typeof item!=="object") return fail(res,400,"Expected an individual request")
      if(item.method==="initialize") {
        report.protocol.requested=item.params?.protocolVersion
        if(report.mode==="attach") report.version=item.params?.clientInfo?.version
      }
      const call=item.method==="tools/call"
      if(call && busy) return fail(res,409,"Wait for the previous call to return")
      if(call) { busy=true; clearTimeout(lease); flush=Promise.withResolvers() }
      try {
        const seat=call?await barrier.enter():undefined
        const prior=checked
        if(call) {
          if(!seat || seat.ended) return fail(res,409,"Episode or turn already ended")
          const selected=headers.get(turnHeader)
          if(selected!=null && selected!==String(seat.tick)) return fail(res,409,"Inactive turn")
          headers.set(turnHeader,String(seat.tick))
          // Domain advertises commandId as optional. Match the native client's
          // automatic identities while preserving explicit retry IDs.
          const args=item.params?.arguments
          const command=tools.find(t=>t.tool===item.params?.name)?.send
          if(command && args) {
            const id=args.commandId??(item.id==null?undefined:"mcp/"+role+"/"+seat.tick+"/"+encodeURIComponent(JSON.stringify(item.id)))
            if(typeof id==="string" && (seat.scopeCommandId || args.commandId==null)) {
              args.commandId=seat.scopeCommandId?.(id)??id
              body=JSON.stringify(item)
              headers.delete("content-length")
            }
          }
        }
        const request=new Request("http://127.0.0.1/mcp",{method,headers,body,signal:signal.signal})
        const reply=await web.handler(request)
        const output=Object.fromEntries(reply.headers)
        if(method==="GET") {
          res.writeHead(reply.status,output)
          res.flushHeaders()
          if (reply.body) for await (const bytes of reply.body) {
            if (res.destroyed) break
            res.write(bytes)
          }
          return res.end()
        }
        const bytes=await reply.text()
        if (item.method==="initialize" && reply.ok && bytes.includes(protocol)) report.protocol.negotiated=protocol
        if (reply.ok && method==="POST") renew()
        if (call && seat) {
          // Only a tool-level input error consumes an action before Gate. A
          // transport/session error has no simulated-world side effects.
          const invalid=prior===checked && reply.ok && invalidInput(bytes)
          if (invalid && !seat.ended && report.protocol.negotiated) {
            const name=item.params?.name??"unknown"
            const op=tools.find(t=>t.tool===name)
            const args=item.params?.arguments
            const id=typeof args?.commandId==="string"?args.commandId:undefined
            await Effect.runPromise(Effect.ignore(seat.reject(op?.operation??name,
              op?.send?args?.input??null:args?.key??null,"Tool arguments did not decode",id)))
          }
          if(prior!==checked || invalid) {
            const next=await barrier.leave(seat)
            output[turnHeader]=next?String(next.tick):"terminal"
          }
        }
        res.writeHead(reply.status,output)
        res.end(bytes)
        if(method==="DELETE" && reply.ok) barrier.disconnected()
      } finally {
        if(call) {
          busy=false
          flush?.resolve()
          renew()
        }
      }
    }
    const server=createServer((req,res)=>{serve(req,res).catch(()=>fail(res,400,"Invalid MCP request"))})
    yield* Effect.addFinalizer(()=>Effect.promise(async()=>{
      clearTimeout(lease)
      const stopped=new Promise<void>(resolve=>server.close(()=>resolve()))
      server.closeAllConnections()
      await stopped
    }))
    server.listen(0,"127.0.0.1")
    yield* Effect.tryPromise(()=>once(server,"listening"))
    const addr=server.address()
    if(!addr || typeof addr==="string") throw new Error("Missing loopback address")
    const connection:Connection={url:"http://127.0.0.1:"+addr.port+"/mcp",headers:{[seatHeader]:token},
      tools:tools.map(t=>t.tool),brief,role,budget}
    const authorize=(headers:Readonly<Record<string,string>>,tick:number)=>{
      if(headers[seatHeader]!==token || headers[turnHeader]!==String(tick)) return false
      report.forwarded=++checked
      return true
    }
    return {connection,authorize,drain:()=>flush?.promise??Promise.resolve()}
  })
}
