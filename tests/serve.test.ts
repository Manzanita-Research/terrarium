import assert from "node:assert/strict"
import { test } from "node:test"
import { execFile,spawn } from "node:child_process"
import { once } from "node:events"
import { promisify } from "node:util"
import { mkdtemp,stat,readFile,rm } from "node:fs/promises"
import {join,resolve} from "node:path"
import {tmpdir} from "node:os"
import {readBundle} from "../packages/store/index.ts"

const exec=promisify(execFile)
const cli=resolve("bin/terrarium.mjs")
const harness=resolve("tests/fixtures/mcp-client.mjs")
test("serve runs the world separately, handles attach and spawn, and cleans private files", async t=>{
  const root=await mkdtemp(join(tmpdir(),"cli-seat-"))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const args=[cli,"serve","--ticks","1","--wall","10000","--root",root]
  const result=await exec(process.execPath,[...args,"--spawn",process.execPath,"--",harness])
  const spawned=JSON.parse(result.stdout)
  assert.equal(spawned.status,"completed")
  assert.equal(spawned.harness.forwarded,3)
  const file=join(root,"connection.json")
  const service=spawn(process.execPath,[...args,"--connection",file],{stdio:["ignore","pipe","pipe"]})
  t.after(()=>{if(service.exitCode===null)service.kill("SIGTERM")})
  let logs=""
  const code=once(service,"exit")
  service.stdout.on("data",chunk=>{logs+=chunk})
  const [line]=await Promise.race([once(service.stderr,"data"),code.then(()=>{throw new Error("World stopped before connection")})])
  logs+=line
  const details=JSON.parse(String(line))
  const settings=JSON.parse(await readFile(file,"utf8"))
  assert.equal((await stat(file)).mode&0o777,0o600)
  assert.equal(details.url,settings.url)
  const client=await exec(process.execPath,[harness],{env:{TERRARIUM_CONNECTION:file}})
  assert.equal(client.stderr,"")
  assert.equal((await code)[0],0)
  await assert.rejects(stat(file))
  await assert.rejects(fetch(settings.url,{headers:settings.headers,signal:AbortSignal.timeout(1000)}))
  const bundle=await readBundle(root,details.id)
  assert.equal(bundle.episode.harness?.mode,"attach")
  assert.equal(bundle.episode.harness?.forwarded,3)
  assert.deepEqual(bundle.scores.final,spawned.scores)
  const privateValue=settings.headers["x-terrarium-seat"]
  assert.ok(!logs.includes(privateValue) && !JSON.stringify(bundle).includes(privateValue))

  const departing=spawn(process.execPath,[...args,"--connection",file,"--idle","250"],{stdio:["ignore","pipe","pipe"]})
  t.after(()=>{if(departing.exitCode===null)departing.kill("SIGTERM")})
  const left=once(departing,"exit")
  const [ready]=await once(departing.stderr,"data")
  await exec(process.execPath,[harness,"depart"],{env:{TERRARIUM_CONNECTION:file}})
  assert.equal((await left)[0],1)
  const abandoned=await readBundle(root,JSON.parse(String(ready)).id)
  assert.equal(abandoned.episode.reason,"client-exit")
  assert.equal(abandoned.episode.status,"abandoned")
  assert.equal(abandoned.episode.harness?.endReason,"client-exit")
  await assert.rejects(stat(file))
})
