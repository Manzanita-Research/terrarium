import type { DurableObjectStorage } from "@cloudflare/workers-types"
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost"
import { Effect, Exit } from "effect"

/**
 * Domain objects share one physical SQLite-backed DO per episode. An RPC
 * stages its writes, then publishes them in one synchronous transaction.
 * The caller discards this overlay on any failure. No external calls occur
 * during a turn. The owning object's mailbox admits one turn at a time.
 */
export function stage(storage:Pick<DurableObjectStorage,"kv"|"transactionSync">) {
  const removed=Symbol("deleted")
  const namespaces=new Map<string,Map<string,unknown>>()
  function open(name:string):ObjectStorage {
    const prefix=JSON.stringify(name)+":"
    if(!namespaces.has(prefix)) namespaces.set(prefix,new Map())
    const rows=namespaces.get(prefix)!
    const get=<T>(key:string):T|undefined=>{
      if(!rows.has(key)) return storage.kv.get<T>(prefix+key)
      const item=rows.get(key)
      return item===removed?undefined:structuredClone(item) as T
    }
    const put=<T>(key:string|Record<string,T>,value?:T)=>Effect.sync(()=>{
      if(typeof key==="string") rows.set(key,structuredClone(value))
      else for(const [k,v] of Object.entries(key)) rows.set(k,structuredClone(v))
    })
    function remove(key:string):Effect.Effect<boolean>
    function remove(keys:readonly string[]):Effect.Effect<number>
    function remove(keys:string|readonly string[]) {
      return Effect.sync(()=>{
        let count=0
        for(const k of typeof keys==="string"?[keys]:keys) {
          if(get(k)!==undefined) count++
          rows.set(k,removed)
        }
        return typeof keys==="string"?count>0:count
      })
    }
    function list<T>(opts:ListOptions={}) {
      return Effect.sync(()=>{
        const keys=new Set(rows.keys())
        for(const [k] of storage.kv.list({prefix:prefix+(opts.prefix??"")})) keys.add(k.slice(prefix.length))
        const found=new Map<string,T>()
        // Domain uses ASCII sequence keys padded to a fixed width.
        const sorted=Array.from(keys).sort()
        for(const k of opts.reverse?sorted.reverse():sorted) {
          if(opts.limit!==undefined && found.size>=opts.limit) break
          if(opts.prefix!==undefined && !k.startsWith(opts.prefix) || opts.start!==undefined && k<opts.start ||
              opts.startAfter!==undefined && k<=opts.startAfter || opts.end!==undefined && k>=opts.end) continue
          const item=get<T>(k)
          if(item!==undefined) found.set(k,item)
        }
        return found
      })
    }
    return {get:<T>(key:string)=>Effect.sync(()=>get<T>(key)),put,delete:remove,list,
      transaction:effect=>Effect.suspend(()=>{
        const before=new Map(rows)
        return effect.pipe(Effect.onExit(exit=>Effect.sync(()=>{
          if(Exit.isSuccess(exit)) return
          rows.clear()
          for(const [k,v] of before) rows.set(k,v)
        })))
      })}
  }
  function commit() {
    storage.transactionSync(()=>{
      for(const [prefix,entries] of namespaces) for(const [key,value] of entries) {
        if(value===removed) storage.kv.delete(prefix+key)
        else storage.kv.put(prefix+key,value)
      }
    })
    namespaces.clear()
  }
  return {open,commit}
}
export type Stage=ReturnType<typeof stage>
