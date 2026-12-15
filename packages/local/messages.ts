import { createServer } from "node:http"
import { once } from "node:events"
import { type LocalId, LocalModels, weights } from "./runtime.ts"

export const constraints={temperature:0,max_tokens:112,
  tool_choice:{type:"any",disable_parallel_tool_use:true},
  extra_params:{seed:7,parallel_tool_calls:false,tool_choice:"required"}}

/** A bounded local inference route. Claude still constructs its own context
 * and executes tool calls. llama.cpp samples the name and arguments. */
export async function messages(pool:LocalModels,id:LocalId,signal:AbortSignal) {
  const local=await pool.messages(id,signal)
  const model=weights[id].model
  let terminal=false
  const requests:{ tools:string[],model:string,turns:number,terminal:boolean }[]=[]
  const server=createServer(async(req,res)=>{
    const controller=new AbortController()
    res.once("close",()=>controller.abort())
    try {
      const path=new URL(req.url??"/","http://localhost").pathname
      if(req.method!=="POST" || !["/v1/messages","/v1/messages/count_tokens"].includes(path)) {
        res.writeHead(404).end()
        return
      }
      let data=""
      req.setEncoding("utf8")
      for await(const chunk of req) {
        data+=chunk
        if(data.length>4*1024*1024) throw new Error("Input too long")
      }
      const body=JSON.parse(data)
      if(body.model!==model) throw new Error("Unexpected model")
      if(path==="/v1/messages") {
        const tools=(body.tools??[]).map((t:{name:string})=>t.name)
        requests.push({model,tools,turns:body.messages.length,terminal})
        if(!tools.length || tools.some((name:string)=>!name.startsWith("mcp__terrarium__"))) {
          throw new Error("Unexpected tool surface")
        }
        if(terminal) {
          // The runner is done. Permit short text responses so the client
          // can return its final usage. There is no active world seat.
          delete body.tools
          delete body.tool_choice
          Object.assign(body,{max_tokens:32,temperature:0,extra_params:{seed:7}})
        } else Object.assign(body,constraints)
      }
      const actual=await fetch(local+path,{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify(body),redirect:"error",signal:AbortSignal.any([controller.signal,signal])})
      res.writeHead(actual.status,{"content-type":actual.headers.get("content-type")??"application/json","cache-control":"no-store"})
      if(actual.body) for await(const part of actual.body) {
        if(!res.write(part)) await once(res,"drain",{signal:controller.signal})
      }
      res.end()
    } catch {
      if(!res.headersSent) res.writeHead(400,{"content-type":"application/json"})
      res.end(JSON.stringify({type:"error",error:{type:"invalid_request_error",message:"Invalid local model request"}}))
    }
  })
  server.listen(0,"127.0.0.1")
  await once(server,"listening")
  const addr=server.address()
  if(!addr || typeof addr==="string") throw new Error("No local inference port")
  return {
    url:"http://127.0.0.1:"+addr.port,requests,finish(){terminal=true},
    async close() {
      const done=new Promise<void>(resolve=>server.close(()=>resolve()))
      server.closeAllConnections()
      await done
    },
  }
}
