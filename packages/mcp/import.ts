import { json } from "../core/scenario.ts"
import type { HarnessReport, SessionHost, Trace } from "../runner/types.ts"
import { linkCalls, transcript } from "./transcript.ts"

type Progress = ReturnType<SessionHost["progress"]>

/** Join an explicit Claude stream to existing attempts. Never dispatch or
 * reconstruct a tool call from transcript text. Keep unlinked messages visible. */
export function importStream(
  lines: readonly string[], arrivals: readonly Progress[], redact: string[], report: HarnessReport, host: SessionHost,
) {
  const positions = new Map<string,Progress>()
  const records=lines.map((line,i)=>{
    try {
      const data=JSON.parse(line)
      const id=data?.message?.id ?? data?.event?.message?.id
      if(id && !positions.has(id)) positions.set(id,arrivals[i])
      return data
    } catch { return undefined }
  })
  const parsed=transcript(records,redact)
  report.version=parsed.version??report.version
  report.model=parsed.model??report.model
  report.calls=parsed.messages.length
  report.malformed=parsed.malformed
  report.denials=parsed.denials
  report.status=parsed.status??report.status
  report.usage=parsed.models
  report.totalUsd=parsed.totalUsd
  host.report(report, trace=>{
    const links=linkCalls(parsed,trace)
    report.unlinked=parsed.messages.reduce((total,m)=>total+m.calls.length,0)-links.length
    const groups=Map.groupBy(links,l=>l.message)
    const before=new Map<number,Trace[]>()
    const messages=new Map<Trace,Trace>()
    const gate=trace.findLastIndex(r=>r.inherited)+1
    let floor=gate
    parsed.messages.forEach((m,i)=>{
      const paired=groups.get(i)??[]
      const first=paired[0] && trace[paired[0].step-1]
      const arrival=positions.get(m.id)??host.progress()
      const pos=Math.max(floor,Math.min(trace.length,first?first.step-1:arrival.step))
      floor=pos
      const tick=first?.tick??Math.max(trace[pos-1]?.tick??0,Math.min(arrival.tick,trace[pos]?.tick??arrival.tick))
      const eventCount=first?.eventStart??trace[pos]?.eventStart??arrival.eventCount
      const durationMs=m.durationMs??0
      const item:Trace={
        kind:"model",actor:report.name,role:host.role,tick,turn:tick,step:0,operation:m.model??report.model??"unknown",
        input:json({harness:"claude-code",message:m.id}),
        output:json([...(m.text?[{type:"text",text:m.text}]:[]),...(m.reasoning?[{type:"reasoning",text:m.reasoning}]:[]),
          ...m.calls.map(c=>({type:"tool-call",name:c.tool,id:c.id,params:c.input}))]),
        results:json(m.calls.map(c=>({id:c.id,result:c.result,isFailure:c.failed}))),
        outcome:m.calls.some(c=>parsed.denials.some(d=>d.id===c.id))?"denied":"reported",
        startMs:Math.max(0,Math.min(arrival.elapsed,first?.startMs??Infinity)-durationMs),
        durationMs,timing:m.durationMs==null?"unknown":"reported",eventStart:eventCount,eventCount,usage:m.usage,
      }
      const rows=before.get(pos)??[]
      rows.push(item)
      before.set(pos,rows)
      for(const pair of paired) {
        const row=trace[pair.step-1]
        messages.set(row,item)
        row.callId=m.calls[pair.call].id
      }
    })
    const original=trace.splice(0)
    const indexes=new Map<number,number>()
    for(let pos=0;pos<=original.length;pos++) {
      for(const row of before.get(pos)??[]) {
        row.step=trace.length+1
        trace.push(row)
      }
      const row=original[pos]
      if(!row) break
      indexes.set(row.step,trace.length+1)
      row.step=trace.length+1
      row.parentStep=messages.get(row)?.step??(row.parentStep?indexes.get(row.parentStep):undefined)
      trace.push(row)
    }
  })
}
