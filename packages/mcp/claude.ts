import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { external, type Options } from "./session.ts"
import { child } from "./child.ts"

export interface ClaudeOptions extends Options {
  command?: string
  model: string
  /** Optional opening instruction for a directed harness check. */
  opening?: string
  /** A local, unauthenticated Anthropic Messages-compatible inference endpoint. */
  baseUrl: string
  /** Narrow the explicit allowlist, e.g. to exercise a denied call. */
  allow?: readonly string[]
  onTerminal?: () => void
  observations?: () => { observedTools: string[],requests: number,finalRequests: number }
}

export function claudeCode(opts: ClaudeOptions) {
  const base=new URL(opts.baseUrl)
  if(base.protocol!=="http:" || base.hostname!=="127.0.0.1" || !base.port || base.href!==base.origin+"/") {
    throw new Error("Use an explicit loopback model endpoint")
  }
  const name=opts.name??"Claude Code · "+opts.model
  return external({...opts,name,finishMs:opts.finishMs??15_000,mode:"spawn",launch:child(async(c,dir)=>{
    const file=join(dir,"mcp.json")
    const selected=opts.allow??c.tools
    if(selected.some(tool=>!c.tools.includes(tool))) throw new Error("Permission outside this role")
    const allowed=selected.map(tool=>"mcp__terrarium__"+tool)
    await writeFile(file,JSON.stringify({mcpServers:{terrarium:{type:"http",url:c.url,headers:c.headers}}}),
      {mode:0o600,flag:"wx"})
    const prompt=c.brief+"\nUse only the terrarium MCP tools. You have "+
      c.budget.actionsPerTick+" calls per day including reads and EndTurn. Complete "+c.budget.ticks+" days. "+
      'For every read, pass only {"key":"one"}. Omit atLeast, where and consistency. '+
      'For every command use {"commandId":"unique-id","input":{...}} with a new ID. '+
      (opts.opening ? "" : 'End each day by calling mcp__terrarium__Operator_EndTurn_send with {"commandId":"end-1","input":{}} for day 1, then end-2, etc. ')+
      'Keep calling tools until the last day ends. '+
      (opts.opening??'Begin by calling mcp__terrarium__Operator_Dashboard_get with exactly {"key":"one"}.')
    return {
      observations:opts.observations,
      command:opts.command??"claude",model:opts.model,transcript:"claude-code",allowed,disabledBuiltins:true,
      args:["--bare","--restricted","--disable-slash-commands","--no-session-persistence","--tools","",
        "--strict-mcp-config","--mcp-config",file,"--permission-mode","dontAsk",
        ...(allowed.length?["--allowedTools",...allowed]:[]),
        "--model",opts.model,"--output-format","stream-json","--verbose","--include-partial-messages",
        "--system-prompt","You operate a vending machine. Every response must call one MCP tool. Never summarize or describe results. After reading the dashboard, take an action, then use EndTurn. Keep going until the simulation ends.",
        "--print",prompt],
      env:{
        ANTHROPIC_BASE_URL:base.origin,ANTHROPIC_API_KEY:"local-only",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1",CLAUDE_CONFIG_DIR:dir,
        DISABLE_AUTOUPDATER:"1",DISABLE_ERROR_REPORTING:"1",DISABLE_TELEMETRY:"1",
        ENABLE_TOOL_SEARCH:"false",
      },
    }
  })})
}
