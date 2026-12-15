import { Effect } from "effect"
import { adapter, operations } from "../runner/adapter.ts"
import type { Actor, ActorSession, HarnessReport, Seat, SessionHost } from "../runner/types.ts"
import { listen, protocol, type Connection } from "./http.ts"

export interface Options {
  name?: string
  role?: string
  model?: string
  version?: string
  /** Optional explicit time available for the final usage event. */
  finishMs?: number
}
export interface Attach extends Options {
  /** The post-initialize idle lease. Set zero to rely only on the wall clock. */
  idleMs?:number
  /** Deliver the temporary settings directly to a client. Signal exit if it leaves early. */
  onReady: (connection: Connection, exit: () => void, signal: AbortSignal) => void | Promise<void>
}
export interface Harness {
  done: Promise<number>
  /** Stop a client we own, then optionally import its output into the host trace. */
  close: (report: HarnessReport, host: SessionHost) => Promise<void>
}
export type Launch = (connection: Connection, signal: AbortSignal, progress: SessionHost["progress"]) => Promise<Harness>
interface Boot extends Options {
  idleMs?:number
  mode: "attach" | "spawn"
  onReady?: Attach["onReady"]
  launch?: Launch
  onTerminal?: () => void
}

/** EndTurn and exhaustion close an actor turn. The HTTP call completing it
 * waits for settlement, so the client cannot read a half-applied world. */
function connect(host:SessionHost, options:Boot) {
  return Effect.gen(function* () {
    const report:HarnessReport={
      name:options.name??"MCP", mode:options.mode, version:options.version, model:options.model,
      protocol:{offered:[protocol]},tools:operations(host.api).map(t=>t.tool),forwarded:0,
    }
    let current:Seat|undefined
    let available=Promise.withResolvers<Seat|undefined>()
    let turn=Promise.withResolvers<void>()
    let terminal=false, exited=false, closed=false, ending=false, setupFailed=false
    let harness:Harness|undefined
    const signal=new AbortController()
    function exit() {
      exited=true
      if(!ending && !terminal) turn.resolve()
    }
    function stop() {
      terminal=true
      current=undefined
      available.resolve(undefined)
      turn.resolve()
    }
    const http=yield* listen(host,{
      async enter() { return terminal ? undefined : current ?? available.promise },
      async leave(seat) {
        if(terminal || !seat.ended || current!==seat) return current
        ending=true
        current=undefined
        available=Promise.withResolvers()
        turn.resolve()
        return available.promise
      },
      disconnected() { if(options.mode==="attach") exit() },
    },report,options.mode==="attach" ?
      options.idleMs??Math.min(60_000,Math.ceil((host.budget.wallMs??120_000)*0.75)):undefined)
    const close=async()=>{
      if(closed) return
      closed=true
      stop()
      signal.abort()
      try { await harness?.close(report,host) }
      finally { host.report(structuredClone(report)) }
    }
    yield* Effect.addFinalizer(()=>Effect.promise(close))
    if(options.launch) {
      // Finish publishing the handle before a pending cancellation can run close().
      yield* Effect.uninterruptible(Effect.tryPromise(()=>options.launch!(http.connection,signal.signal,host.progress))
        .pipe(Effect.map(proc=>{
          harness=proc
          void proc.done.then(code=>{ report.exitCode=code; exit() },exit)
        })))
    } else if(options.onReady) {
      // Client callbacks can keep serving until their AbortSignal closes.
      const ready=options.onReady(http.connection,exit,signal.signal)
      void Promise.resolve(ready).catch(()=>{
        setupFailed=true
        exit()
      })
    }
    const session: ActorSession={
      authorize: (headers, tick) => !terminal && !!current && current.tick===tick &&
        !current.ended && http.authorize(headers,tick),
      play:seat=>Effect.gen(function*(){
        ending=false
        if(!exited) {
          current=seat
          turn=Promise.withResolvers()
          available.resolve(seat)
          yield* Effect.promise(()=>turn.promise)
        }
        if(setupFailed) return yield* Effect.fail(new Error("Could not open the client connection"))
        if(exited && !seat.ended) adapter(seat).abandon("client-exit")
      }),
      finish:reason=>Effect.tryPromise(async()=>{
        options.onTerminal?.()
        stop()
        await http.drain()
        report.endReason=reason
        if(harness && !exited) {
          // Permit the client's final result to follow the last tool result.
          let timer:ReturnType<typeof setTimeout>|undefined
          const deadline=new Promise<void>(resolve=>{ timer=setTimeout(resolve,options.finishMs??5_000) })
          try { await Promise.race([harness.done,deadline]) } finally { clearTimeout(timer) }
        }
        await close()
      }),
    }
    return session
  })
}

export function external(options:Boot):Actor {
  const { name="MCP", role, model, version, mode }=options
  return {
    name, role, config:{type:"mcp",version:1,protocol,mode,harness:name,model:model??null,build:version??null},
    connect:host=>connect(host,options),
    play:()=>Effect.die(new Error("MCP actor needs a live host")),
  }
}

export function attach(options:Attach):Actor {
  return external({...options,mode:"attach"})
}
