import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import type { Bundle } from "../../packages/runner/types.ts"
import type { Configuration } from "./case.ts"

export async function compile() {
  const result=await build({
    entryPoints:[fileURLToPath(new URL("worker.ts",import.meta.url))],
    bundle:true,format:"esm",platform:"browser",target:"es2024",write:false,
    conditions:["workerd","worker"],external:["cloudflare:*","node:*"],
  })
  return result.outputFiles[0].text
}
export type ResponseBody={boot:string,bundle:Bundle,duplicate:boolean}
export function local(script:string,path:string) {
  const mf=new Miniflare({
    host:"127.0.0.1",port:0,cf:false,enableDevRegistry:false,logRequests:false,telemetry:{enabled:false},
    resourcePersistencePath:path,
    workers:[{
      config:{
        name:"terrarium",compatibilityDate:"2026-12-01",compatibilityFlags:["nodejs_compat"],
        manifest:{mainModule:"worker.mjs",modulesRoot:process.cwd(),modules:{"worker.mjs":{type:"esm",contents:script}}},
        env:{EPISODES:{type:"durable-object",worker:"terrarium",exportName:"TerrariumEpisode"}},
        exports:{TerrariumEpisode:{type:"durable-object",storage:"sqlite"}},
      },
      dev:{rootPath:process.cwd(),outboundService:{type:"fetcher",handler:()=>{throw Error("Network disabled in the Kiosk worker")}}},
    }],
  })
  async function send<T>(id:string,cmd?:Configuration & {tick:number}):Promise<T> {
    const r=await mf.dispatchFetch("http://localhost/"+encodeURIComponent(id),cmd?
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(cmd)}:{})
    if(!r.ok) throw Error("Local episode "+id+" returned "+r.status+" · "+(await r.text()).slice(0,350))
    return await r.json() as T
  }
  return {
    inspect:(id:string)=>send<{boot:string,bundle:Bundle|null}>(id),
    advance:(id:string,config:Configuration,tick:number)=>send<ResponseBody>(id,{...config,tick}),
    close:()=>mf.dispose(),
  }
}
