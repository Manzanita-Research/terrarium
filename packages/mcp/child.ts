import { spawn as start } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { importStream } from "./import.ts"
import { external, type Launch, type Options } from "./session.ts"
import type { Connection } from "./http.ts"

export interface Spawn extends Options {
  command: string
  args?: readonly string[]
  /** Only these additional variables and a minimal runtime environment cross the process boundary. */
  env?: Record<string,string>
  /** Override child HOME when an authenticated CLI (e.g. live Claude/Codex) needs user credentials. */
  home?: string
  transcript?: "claude-code" | "codex"
}
interface Prepared extends Spawn {
  args: readonly string[]
  allowed?: string[]
  disabledBuiltins?: boolean
  observations?: () => { observedTools: string[],requests: number,finalRequests: number }
}

export function child(configure:(c:Connection,dir:string)=>Promise<Prepared>):Launch {
  return async (c,signal,progress)=>{
    const dir=await mkdtemp(join(tmpdir(),"terrarium-seat-"))
    const cleanup=()=>rm(dir,{recursive:true,force:true})
    try {
      const file=join(dir,"connection.json")
      await writeFile(file,JSON.stringify(c),{mode:0o600,flag:"wx"})
      const cmd=await configure(c,dir)
      signal.throwIfAborted()
      const group=process.platform!=="win32"
      const proc=start(cmd.command,[...cmd.args],{
        detached:group,
        cwd:dir,stdio:["ignore","pipe","ignore"],shell:false,
        env:{PATH:process.env.PATH,HOME:cmd.home??dir,TMPDIR:dir,LANG:"en_US.UTF-8",...cmd.env,TERRARIUM_CONNECTION:file},
      })
      // A launcher may exit before the child holding its stdout. This process
      // group is created exclusively for the session and never contains the host.
      function terminate(how:NodeJS.Signals) {
        try {
          if(group && proc.pid) process.kill(-proc.pid,how)
          else if(proc.exitCode==null && proc.signalCode==null) proc.kill(how)
        } catch (e) {
          const code=(e as NodeJS.ErrnoException).code
          if(code==="ESRCH") return
          // Some hosts deny process-group signalling even after a successful
          // SIGTERM. Retain the owned, single-process fallback on those hosts.
          if(code!=="EPERM") throw e
          if(proc.exitCode==null && proc.signalCode==null) proc.kill(how)
        }
      }
      const lines:string[]=[],arrivals:ReturnType<typeof progress>[]=[]
      let pending="",bytes=0,overflow=false
      function record(line:string) {
        if (!line.trim()) return
        lines.push(line)
        arrivals.push(progress())
      }
      proc.stdout.setEncoding("utf8")
      proc.stdout.on("data",(chunk:string)=>{
        if (!cmd.transcript || overflow) return
        bytes+=Buffer.byteLength(chunk)
        if (bytes>32*1024*1024) { overflow=true; terminate("SIGTERM"); return }
        pending+=chunk
        let i
        while((i=pending.indexOf("\n"))>=0) {
          record(pending.slice(0,i))
          pending=pending.slice(i+1)
        }
      })
      const done=new Promise<number>(resolve=>{
        let drain:ReturnType<typeof setTimeout>|undefined
        proc.once("exit",code=>{
          // Stop a wrapper's subprocesses while still draining buffered output.
          if(group) terminate("SIGTERM")
          drain=setTimeout(()=>{
            if(group) terminate("SIGKILL")
            proc.stdout.destroy()
            resolve(code??-1)
          },500)
        })
        proc.once("close",code=>{
          clearTimeout(drain)
          record(pending)
          resolve(code??-1)
        })
      })
      await once(proc,"spawn")
      return {
        done,
        async close(report,host) {
          try {
            if(proc.exitCode==null && proc.signalCode==null) terminate("SIGTERM")
            const timer=setTimeout(()=>terminate("SIGKILL"),1200)
            try { report.exitCode=await done } finally { clearTimeout(timer) }
            report.allowed=cmd.allowed
            report.disabledBuiltins=cmd.disabledBuiltins
            if(cmd.observations) Object.assign(report,cmd.observations())
            if(cmd.transcript==="claude-code") {
              const privateSettings = Object.entries(cmd.env??{}).filter(([key])=>
                /KEY|AUTH|TOKEN|SECRET|PASS|URL|COOKIE|HEADER/i.test(key)).map(([,value])=>value)
              importStream(lines,arrivals,[c.url,dir,...Object.values(c.headers),...privateSettings],report,host)
              if(overflow) report.status="transcript-limit"
            } else if(cmd.transcript==="codex") {
              let input=0,cached=0,cacheWrite=0,output=0,reasoning=0,turns=0
              for(const line of lines) {
                try {
                  const ev=JSON.parse(line) as {type?:string,usage?:Record<string,number>}
                  if(ev.type==="turn.completed" && ev.usage) {
                    turns++
                    input+=Number(ev.usage.input_tokens??0)
                    cached+=Number(ev.usage.cached_input_tokens??0)
                    cacheWrite+=Number(ev.usage.cache_write_input_tokens??0)
                    output+=Number(ev.usage.output_tokens??0)
                    reasoning+=Number(ev.usage.reasoning_output_tokens??0)
                  }
                } catch {}
              }
              report.status=overflow?"transcript-limit":turns>0?"completed":"partial"
              if(turns>0) {
                report.calls=turns
                report.usage=[{model:cmd.model??"codex",bucket:"actor",source:"reported",input,cached,cacheWrite,output,reasoning}]
              }
            }
          } finally { await cleanup() }
        },
      }
    } catch (err) {
      await cleanup()
      throw err
    }
  }
}

export function spawn(options:Spawn) {
  return external({...options,mode:"spawn",launch:child(async()=>({...options,args:options.args??[]}))})
}
