import { Context, Effect } from "effect"
import { frozen, json, type Observation, type World } from "../core/index.ts"
import { actorLog, buildToolkit } from "./adapter.ts"
import { gateway } from "./gateway.ts"
import type { Actor, ActorSession, Bundle, Seat, SeatTurn, Trace, Turn } from "./types.ts"

export class WallLimit extends Error {}

/** Collection order is explicit for audit and replay. No market outcome is
 * published before settlement. Missing roles submit nothing. */
export function simultaneous(name:string,primary:string,players:Readonly<Record<string,Actor|null>>):Actor {
  if(!Object.hasOwn(players,primary) || !players[primary]) throw Error("Seat the primary role")
  const roster=Object.freeze({...players})
  const seats=Object.entries(roster).map(([role,a])=>{
    if(a && (a.roster || a.recording || a.recordedTurns || a.role && a.role!==role)) throw Error("Invalid participant for "+role)
    return {role,actor:a?.name??null,config:a?.config??null}
  })
  return {name,role:primary,roster,config:json({type:"simultaneous",seats}),
    play:()=>Effect.fail(new Error("A roster requires a simultaneous world"))}
}

export function roleState(world:World,state:Observation,role:string):Observation {
  if(world.turnMode!=="simultaneous") return state
  const visible=state.visible
  if(!visible || typeof visible!=="object" || Array.isArray(visible) || !Object.hasOwn(visible,role) ||
    Reflect.get(visible,role)===undefined) throw Error("Missing public state for "+role)
  return {visible:Reflect.get(visible,role),grader:state.grader}
}

type Gate=ReturnType<typeof gateway>
type Table=Map<string,{raw:unknown,toolkit:Seat["toolkit"],gate:Gate}>
type Player={role:string,actor:Actor|null,session?:ActorSession,history?:Seat["history"]}

/** Transcript importers annotate a dense per-seat list and can insert
 * model messages ahead of tool calls. Rebase links once into global order. */
function reportSeat(trace:Trace[],role:string,annotate:(rows:Trace[])=>void) {
  const parents=new Map<Trace,Trace>()
  for(const row of trace) if(row.parentStep) parents.set(row,trace[row.parentStep-1])
  const own=trace.filter(t=>t.role===role)
  const order=new Map(own.map((row,i)=>[row,i+1]))
  for(const row of own) {
    row.step=order.get(row)!
    if(row.parentStep) row.parentStep=order.get(parents.get(row)!)
  }
  annotate(own)
  const before=new Map<Trace,Trace[]>()
  let inserted:Trace[]=[]
  for(const row of own) {
    if(row.role!==role) throw Error("Harness changed its role")
    if(row.parentStep) parents.set(row,own[row.parentStep-1])
    if(!order.has(row)) inserted.push(row)
    else if(inserted.length) {
      before.set(row,inserted)
      inserted=[]
    }
  }
  const merged=trace.flatMap(row=>[...before.get(row)??[],row]).concat(inserted)
  // A transcript can also have an unlinked note between turns.
  merged.sort((a,b)=>a.tick-b.tick)
  trace.length=0
  for(const row of merged) {
    row.step=trace.length+1
    trace.push(row)
  }
  for(const [row,parent] of parents) row.parentStep=parent.step
}

/** Each in-process RPC client captures a different instance of Gate. The
 * controller and the world layer are shared. Actors never receive either. */
export function seating(
  world:World,bundle:Bundle,actor:Actor,start:number,turns:ReturnType<typeof actorLog>,
  drain:Effect.Effect<void>,observe:()=>Effect.Effect<Observation>,
) {
  const {episode:e}=bundle
  const {brief,budget}=e.scenario
  const multi=world.turnMode==="simultaneous"
  const roles=multi?Object.keys(world.roles):[e.role]
  if(!actor.recordedTurns && multi!==!!actor.roster) throw Error(multi?"This world requires a simultaneous roster":"Expected one actor")
  if(actor.roster && Object.keys(actor.roster).some(r=>!roles.includes(r))) throw Error("Unknown role in roster")
  if(actor.recording && multi!==(actor.recording.episode.turnMode==="simultaneous")) throw Error("Recording has a different turn mode")
  const gates=new Map(roles.map(role=>[role,gateway(bundle,world.roles[role],start,drain,
    ()=>observe().pipe(Effect.map(s=>roleState(world,s,role))),role)]))
  const clients:Table=new Map()
  const setup=Effect.gen(function*(){
    for(const [role,gate] of gates) {
      const api=world.roles[role]
      const client=yield* Effect.gen(function*(){
        return {raw:yield* api.clientInProcess,toolkit:yield* buildToolkit(api),gate}
      }).pipe(Effect.provide(gate.layer,{local:true}))
      clients.set(role,client)
    }
  })
  const live:Player[]=[]
  function connect() {
    return Effect.gen(function*(){
      if(actor.recordedTurns) return
      const entries=actor.roster??{[e.role]:actor}
      for(const role of [...new Set([...Object.keys(entries),...roles])]) {
        const a=Object.hasOwn(entries,role)?entries[role]:null
        const member=a?.create?.()??a
        const api=world.roles[role]
        const session=member?.connect && (yield* member.connect({
          api,role,brief,budget,
          progress:()=>({tick:e.turns.at(-1)?.tick??e.ticks,step:multi?bundle.trace.filter(t=>t.role===role).length:bundle.trace.length,
            elapsed:performance.now()-start,eventCount:bundle.events.length}),
          report(info,annotate) {
            if(multi) {
              ;(e.byRoleHarness??={})[role]=info
              if(annotate) reportSeat(bundle.trace,role,annotate)
            } else {
              e.harness=info
              annotate?.(bundle.trace)
            }
          },
        }).pipe(Effect.provide(gates.get(role)!.layer,{local:true})))
        if(session) clients.get(role)!.gate.bind(session.authorize)
        const history=e.parent?frozen(bundle.snapshots.map(s=>({tick:s.tick,visible:multi?s.byRole![role]:s.visible}))):undefined
        live.push({role,actor:member,session,history})
      }
    })
  }
  function lineup(operator:Actor,tick:number):Player[] {
    if(!operator.recordedTurns) return live
    const saved=operator.recording?.episode.turns[tick-1]
    if(!multi) return [{role:e.role,actor:{...operator,name:saved?.actor??operator.name}}]
    if(!saved?.seats || saved.seats.length!==roles.length || new Set(saved.seats.map(s=>s.role)).size!==roles.length ||
        saved.seats.some(s=>!clients.has(s.role))) throw Error("Missing recorded roster for tick "+tick)
    return saved.seats.map(s=>({role:s.role,actor:s.boundary==="absent"?null:{...operator,name:s.actor}}))
  }

  function play(operator:Actor,turn:Turn) {
    return Effect.gen(function*(){
      if(multi) turn.seats=[]
      const tick=turn.tick
      // Freeze the native allowance at round opening. A large reply by
      // one seat cannot suppress a later participant's current turn.
      const share=multi?Math.max(1,Math.floor(turns.remaining()/roles.length)):undefined
      for(const {role,actor:a,session,history} of lineup(operator,tick)) {
        const mark=performance.now()
        const record:SeatTurn={role,actor:a?.name??"",startMs:mark-start,durationMs:0,actions:0,boundary:"absent"}
        turn.seats?.push(record)
        if(multi) {
          const state=roleState(world,yield* observe(),role)
          record.opening={eventCount:bundle.events.length,visible:json(state.visible),grader:json(state.grader)}
        }
        if(!a) continue
        record.boundary="partial"
        const {gate,raw,toolkit}=clients.get(role)!
        const seat=gate.open(raw,tick,a.name,toolkit,operator.recordedTurns,history)
        turns.attach(seat,a.name,roles.indexOf(role),roles.length,share)
        const effect=Effect.gen(function*(){
          yield* Effect.suspend(()=>session?session.play(seat):a.play(seat)).pipe(
            Effect.annotateSpans({"terrarium.tick":tick,"terrarium.actor":a.name,"terrarium.role":role,
              "terrarium.episode":e.id}),
            Effect.withSpan("terrarium.turn"),Effect.updateContext(()=>Context.empty()),
            Effect.timeoutOrElse({duration:budget.wallMs??120_000,orElse:()=>Effect.fail(new WallLimit())}))
          if(turns.abandoned()) {record.boundary="abandoned";return}
          if(!seat.ended && !operator.recordedTurns) {
            yield* gate.finish(raw)
            record.boundary="implicit"
          } else {
            const last=bundle.inputs.at(-1)
            record.boundary=last?.tick===tick && last.role===role && last.command==="EndTurn"?
              last.source==="implicit"?"implicit":"explicit":"action-limit"
          }
        })
        yield* effect.pipe(Effect.ensuring(Effect.sync(()=>{
          record.durationMs=performance.now()-mark
          record.actions=budget.actionsPerTick-seat.remaining
          turn.durationMs=performance.now()-start-turn.startMs
          turn.actions+=record.actions
          gate.close()
        })))
        if(turns.abandoned()) {turn.boundary="abandoned";return}
        if(!multi) turn.boundary=record.boundary as Turn["boundary"]
      }
      if(multi) turn.boundary=turn.seats!.some(r=>r.boundary==="action-limit")?"action-limit":
        turn.seats!.some(r=>r.boundary==="implicit")?"implicit":"explicit"
    })
  }

  return {
    setup,connect,play,layer:gates.get(e.role)!.layer,
    restore:()=>{for(const gate of gates.values()) gate.restore(bundle.inputs)},
    close:()=>{for(const gate of gates.values()) gate.close()},
    finish:(reason:string)=>Effect.forEach(live,m=>m.session?.finish(reason)??Effect.void,{discard:true}),
  }
}
