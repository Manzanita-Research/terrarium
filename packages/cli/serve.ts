import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { parseArgs } from "node:util"
import { Effect, Result } from "effect"
import { integer, localPrices, planFor, oraclesFor, worldFor } from "./catalog.ts"
import { messages, constraints } from "../local/messages.ts"
import { LocalModels, weights } from "../local/runtime.ts"
import { attach, claudeCode, codexExec, spawn, type Connection } from "../mcp/index.ts"
import { run, metrics, type Actor } from "../runner/index.ts"
import { saveBundle } from "../store/index.ts"

const str={type:"string"} as const
const usage=`terrarium serve [--world kiosk] [--seed N] [--ticks N] [--actions N] [--wall MS]
  --connection PATH                attach a client via a temporary settings file
  --idle MS                        attach inactivity limit after initialize (0 disables)
  --spawn COMMAND [-- ARGS...]     run a harness with TERRARIUM_CONNECTION
  --claude qwen|smol|<model>       headless Claude Code (local GGUF for Kiosk, or live Claude model)
  --codex [default|<model>]        headless Codex CLI against the Terrarium MCP seat
  --models DIR --root runs         weights and output directories
  --supplier scripted|stub         no network suppliers
  --judge stub|record|live         DykeBench MessageJudgment provider`

export async function serve(args:string[],signal:AbortSignal) {
  const {values:opts,positionals}=parseArgs({args,allowPositionals:true,options:{
    world:str,seed:str,idle:str,ticks:str,actions:str,wall:str,root:str,models:str,supplier:str,judge:str,scenario:str,connection:str,
    spawn:str,claude:str,codex:str,help:{type:"boolean"},
  }})
  if(opts.help) return console.log(usage)
  if([opts.spawn,opts.claude,opts.codex,opts.connection].filter(x=>x!==undefined).length>1 ||
    (!opts.spawn && positionals.length)) throw new Error(usage)
  if(opts.supplier && !["scripted","stub"].includes(opts.supplier)) throw new Error("Use a scripted or stub supplier")
  const idleMs=opts.idle===undefined?undefined:integer(opts.idle)
  if(idleMs!==undefined && (idleMs<0 || opts.claude || opts.codex || opts.spawn)) throw new Error("Use --idle with attach and a nonnegative duration")
  const world=worldFor(opts.world??"kiosk")
  const plan=await planFor(world,opts.seed==null?undefined:integer(opts.seed),opts)
  const pool=new LocalModels(opts.models)
  const root=opts.root??"runs"
  const id="mcp-"+randomUUID()
  let remove=async()=>{}
  let gateway:Awaited<ReturnType<typeof messages>>|undefined
  try {
    const oracles=oraclesFor(plan.data,
      plan.data.oracles?.SupplierVoice ? "stub" : undefined,pool,opts.judge)
    let actor:Actor
    if(opts.claude) {
      const model=opts.claude
      if(["qwen","smol"].includes(model)) {
        if(world.name!=="Kiosk") throw new Error("Local qwen/smol GGUF models require Kiosk; pass a Claude model name for "+world.name)
        const selected=model as keyof typeof weights
        gateway=await messages(pool,selected,signal)
        const backend=weights[selected]
        const claude=claudeCode({model:backend.model,baseUrl:gateway.url,onTerminal:gateway.finish,
          observations:()=>({requests:gateway!.requests.length,finalRequests:gateway!.requests.filter(r=>r.terminal).length,
            observedTools:[...new Set(gateway!.requests.flatMap(r=>r.tools))].sort()})})
        actor={...claude,config:{type:"mcp",harness:"claude-code",mode:"spawn",version:1,model:backend.model,
          settings:{...backend,...constraints,context:16384,finalTextTokens:32,backend:"llama.cpp b13331"}}}
      } else {
        const claude=claudeCode({model})
        actor={...claude,config:{type:"mcp",harness:"claude-code",mode:"spawn",version:1,model}}
      }
    } else if(opts.codex !== undefined) {
      const model=opts.codex==="default" || !opts.codex ? undefined : opts.codex
      const codex=codexExec({model})
      actor={...codex,config:{type:"mcp",harness:"codex",mode:"spawn",version:1,model:model??"codex-default"}}
    } else if(opts.spawn) {
      actor=spawn({name:"External MCP",command:opts.spawn.includes("/")?resolve(opts.spawn):opts.spawn,args:positionals})
    } else {
      const dir=opts.connection ? undefined : await mkdtemp(join(tmpdir(),"terrarium-client-"))
      const file=opts.connection ? resolve(opts.connection) : join(dir!,"connection.json")
      let content:string|undefined
      remove=async()=>{
        if(dir) return rm(dir,{recursive:true,force:true})
        if(content && await readFile(file,"utf8").catch(()=>undefined)===content) await unlink(file)
      }
      actor=attach({idleMs,onReady:async(c:Connection)=>{
        const body=JSON.stringify(c)
        await writeFile(file,body,{mode:0o600,flag:"wx"})
        content=body
        console.error(JSON.stringify({id,url:c.url,role:c.role,connection:file,protocol:"2025-11-25"}))
      }})
    }
    const result=await Effect.runPromise(run(plan,actor,{id,oracles}).pipe(Effect.result),{signal})
    if(Result.isFailure(result)) {
      if(result.failure.bundle) await saveBundle(root,result.failure.bundle)
      throw result.failure
    }
    const b=result.success
    await saveBundle(root,b)
    const e=b.episode
    console.log(JSON.stringify({id,status:e.status,reason:e.reason,ticks:e.ticks,actor:e.actor,
      harness:e.harness,requests:gateway?.requests,scores:b.scores.final,metrics:metrics(b,localPrices)},null,2))
    if(e.status==="abandoned") process.exitCode=1
  } finally {
    await Promise.all([remove(),gateway?.close(),pool.close()])
  }
}
