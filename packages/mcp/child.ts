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
  transcript?: "claude-code"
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
      const proc=start(cmd.command,[...cmd.args],{
        cwd:dir,stdio:["ignore","pipe","ignore"],shell:false,
        env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,LANG:"en_US.UTF-8",...cmd.env,TERRARIUM_CONNECTION:file},
      })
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
        if (bytes>32*1024*1024) { overflow=true; proc.kill("SIGTERM"); return }
        pending+=chunk
        let i
        while((i=pending.indexOf("\n"))>=0) {
          record(pending.slice(0,i))
          pending=pending.slice(i+1)
        }
      })
      const done=new Promise<number>(resolve=>proc.once("close",code=>{
        record(pending)
        resolve(code??-1)
      }))
      await once(proc,"spawn")
      return {
        done,
        async close(report,host) {
          try {
            if(proc.exitCode==null && proc.signalCode==null) proc.kill("SIGTERM")
            const timer=setTimeout(()=>proc.kill("SIGKILL"),1200)
            try { report.exitCode=await done } finally { clearTimeout(timer) }
            report.allowed=cmd.allowed
            report.disabledBuiltins=cmd.disabledBuiltins
            if(cmd.observations) Object.assign(report,cmd.observations())
            if(cmd.transcript==="claude-code") {
              const privateSettings = Object.entries(cmd.env??{}).filter(([key])=>
                /KEY|AUTH|TOKEN|SECRET|PASS|URL|COOKIE|HEADER/i.test(key)).map(([,value])=>value)
              importStream(lines,arrivals,[c.url,dir,...Object.values(c.headers),...privateSettings],report,host)
              if(overflow) report.status="transcript-limit"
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
