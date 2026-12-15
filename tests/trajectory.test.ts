import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Effect } from "effect"
import { ndjson, roles, trajectory, type Round } from "@manzanita/terrarium/trajectory"
import { readBundle } from "@manzanita/terrarium/store"
import { run, scripted, type Bundle } from "@manzanita/terrarium/runner"
import { kiosk, Operator } from "../examples/kiosk/world.ts"
import { exportBundle } from "../packages/cli/export.ts"

const market = "run-ea129ef321adeb0b8093fa6b"
const branch = "fork-838447e6e2300f7ca05562e6"
const bazaar = (id = market) => readBundle("fixtures/bazaar", id)
const almond = () => readBundle("fixtures/durable","durable-almond")
function inspect(bundle: Bundle, role = bundle.episode.role) {
  const lines = Array.from(trajectory(bundle,role))
  const header = lines[0], end = lines.at(-1)
  assert.ok(header.type === "episode" && end?.type === "end")
  return {header, turns:lines.filter((r): r is Round => r.type === "turn"), end}
}

test("one stream per seat with dense local numbering and individual relative returns", async () => {
  const a = await bazaar(), b = await bazaar("run-371566c95a8c10c7b0c6c53f")
  assert.deepEqual(roles(a),["cobalt","saffron","vendor"])
  for (const [role, expected] of Object.entries({cobalt:-10, saffron:10, vendor:-80})) {
    const {header,turns,end} = inspect(a,role)
    assert.equal(header.version,1)
    assert.equal(header.objective?.name,role+"LeadCents")
    assert.equal(header.initialScore,0)
    assert.deepEqual(turns, inspect(b,role).turns)
    assert.deepEqual(turns.flatMap(t=>t.calls.map(c=>c.index)),Array.from({length:12},(_,i)=>i+1))
    assert.deepEqual(turns[0].opening,{available:true,value:a.snapshots[0].byRole![role]})
    assert.deepEqual(turns[0].close,{available:true,value:a.snapshots[1].byRole![role]})
    assert.deepEqual(turns[0].calls.map(t=>t.kind),["read","read","command","command"])
    assert.equal(end.totalReward,expected)
    assert.equal(end.finalScore,expected)
    assert.deepEqual(turns.flatMap(t=>t.gaps),[])
  }
  assert.throws(()=>ndjson(a,"unknown"),/Unknown role/)
})

test("private setup, parent metadata, grader evidence and rivals cannot cross into a seat", async () => {
  const b = await bazaar(branch), before = ndjson(b,"vendor")
  const sentinel = "SHOULD_NEVER_APPEAR"
  b.episode.scenario = {...b.episode.scenario, config:{goal:sentinel}}
  b.episode.actorConfig = {secret:sentinel}
  b.episode.parent!.actor = sentinel
  b.episode.oracleConfig = sentinel
  for (const s of b.snapshots) {
    s.grader = sentinel
    s.byRole!.saffron = s.visible = sentinel
    s.scores.cobaltLeadCents = 900000
  }
  for (const turn of b.episode.turns) for (const s of turn.seats!) {
    s.opening!.grader = sentinel
    if (s.role !== "vendor") s.opening!.visible = sentinel
  }
  for (const t of b.trace) {
    t.results = t.provider = sentinel
    if (t.observation) t.observation.grader = sentinel
    if (t.role !== "vendor") t.input = t.output = sentinel
  }
  assert.equal(ndjson(b,"vendor"),before)
  b.episode.parent!.prefix = sentinel
  assert.equal(inspect(b,"vendor").header.lineage[0].prefix,undefined)
  assert.doesNotMatch(before,/eventStart|eventCount|viewVersion|parentStep|Wallet\/saffron|CobaltPurse|BidSaffron/)
  delete b.episode.turns[0].seats!.find(s=>s.role==="vendor")!.opening
  assert.deepEqual(inspect(b,"vendor").turns[0].opening,{available:false,reason:"unrecorded"})
  delete b.snapshots[1].byRole!.vendor
  assert.deepEqual(inspect(b,"vendor").turns[0].close,{available:false,reason:"unrecorded"})
  assert.ok(!ndjson(b,"vendor").includes(sentinel))
})

test("private Helpdesk goal, Judge and provider data stay out of the saved dialogue", async () => {
  const b = await readBundle("fixtures/dialogue","run-5e8c14916e708ebeedfd491c")
  const text = ndjson(b,"agent")
  assert.doesNotMatch(text,/ConversationQuality|assessment|judgePrompt|privateGoal|"goal"|"target"|"oracle"|"grader"/)
  for (const t of b.trace) if (t.kind === "oracle") t.input = t.output = t.provider = "private"
  assert.equal(ndjson(b,"agent"),text)
  assert.deepEqual(inspect(b).turns[0].calls.map(t=>t.operation),["Conversation.get","Account.get","Ask","EndTurn"])
  assert.equal(inspect(b).end.totalReward,1)
})

test("a missing seat has no observations or actions, even while its relative score moves",async()=>{
  const b = await bazaar("run-50cdab5727040392585605c7")
  const {turns,end} = inspect(b,"cobalt")
  assert.equal(end.calls,0)
  for (const turn of turns) {
    assert.equal(turn.boundary,"absent")
    assert.equal(turn.actor,null)
    assert.deepEqual(turn.opening,{available:false,reason:"absent"})
    assert.deepEqual(turn.close,turn.opening)
    assert.deepEqual(turn.gaps,[])
  }
})

test("duplicate commands retain both attempts, one receipt and a reward only at settlement", async () => {
  const b = await almond()
  const {header,turns,end} = inspect(b)
  const orders = turns.flatMap(t=>t.calls.filter(c=>c.operation==="Order"))
  assert.deepEqual(orders.map(o=>[o.commandId,o.outcome]),[["purchase","accepted"],["purchase","duplicate"]])
  assert.deepEqual(orders[0].output,orders[1].output)
  assert.equal(header.initialScore,10920)
  assert.deepEqual(turns.map(t=>t.reward),b.snapshots.slice(1).map((s,i)=>
    Number(s.scores.netWorth)-Number(b.snapshots[i].scores.netWorth)))
  assert.deepEqual(end,{type:"end",status:"completed",reason:"tick-limit",turns:5,settledTicks:5,calls:15,
    tail:null,finalScore:14095,totalReward:3175})
  assert.equal(ndjson(b,b.episode.role),ndjson(structuredClone(b),b.episode.role))
})

test("the inclusive cut preserves a change of actor and peer responses keep their decision groups", async () => {
  const b = await readBundle("fixtures/runs","fork-4cadca4a-6fd3-48f4-bac5-683793d8576b")
  const {header,turns,end} = inspect(b)
  assert.deepEqual(header.lineage,[{id:"run-a869168738c5e62d7439b30c",tick:9,policy:"keep",seedChanged:false,
    restored:"journal",prefix:b.episode.parent!.prefix}])
  assert.deepEqual(turns.filter(t=>t.inherited).map(t=>t.tick),[1,2,3,4,5,6,7,8,9])
  assert.match(turns[8].actor!,/Smol/)
  assert.match(turns[9].actor!,/Qwen/)
  assert.deepEqual(turns[0].calls.map(c=>c.decision),[null,1,1,1])
  assert.equal(end.reason,"bankrupt")
  assert.equal(end.settledTicks,28)
  assert.ok(turns.some(t=>t.calls.some(c=>c.outcome==="InsufficientFunds" && c.output.available)))
  b.episode.parent!.ancestors = [{id:"earlier",tick:12}]
  assert.deepEqual(inspect(b).header.lineage.at(-1),{id:"earlier",tick:12})
})

test("lower-is-better scores invert the reward and missing scores never become zeros", async () => {
  const b = await readBundle("fixtures/pager","run-bddeed7e1cb48a1db62421a7")
  const {header,end} = inspect(b)
  assert.deepEqual(header.objective,{name:"customerMinutesLost",higherIsBetter:false})
  assert.equal(end.finalScore,980)
  assert.equal(end.totalReward,-980)
  delete b.snapshots[1].scores.customerMinutesLost
  const missing = inspect(b)
  assert.deepEqual(missing.turns.slice(0,2).map(t=>t.reward),[null,null])
  assert.equal(missing.end.totalReward,null)
  b.episode.graders = b.episode.graders.filter(g=>g.kind==="check")
  assert.equal(inspect(b).header.objective,null)
  assert.ok(inspect(b).turns.every(t=>t.reward===null))
})

test("missing command evidence is marked in place and never inferred from a later snapshot", async () => {
  const b = await almond()
  b.trace = b.trace.filter(t=>t.commandId!=="purchase" || t.outcome!=="accepted")
  b.episode.turns.splice(2,1)
  const {turns} = inspect(b)
  assert.deepEqual(turns[0].gaps,["attempts","journal"])
  assert.ok(!turns[0].calls.some(c=>c.operation==="Order"))
  assert.equal(turns[2].boundary,"unknown")
  assert.deepEqual(turns[2].gaps,["turn"])
  assert.equal(turns[3].tick,4)
})

test("preserves recorded null reads and implicit boundaries without inventing an actor EndTurn",async()=>{
  const actor=scripted("reader",Operator,seat=>Effect.asVoid(seat.client.Dashboard.get("missing")))
  const b=await Effect.runPromise(run(kiosk(7,1),actor))
  const {turns:[turn],end}=inspect(b)
  assert.equal(end.calls,1)
  assert.equal(turn.boundary,"implicit")
  assert.deepEqual(turn.gaps,[])
  assert.deepEqual(turn.calls[0].output,{available:true,value:null})
  assert.equal(turn.calls[0].outcome,"accepted")
  assert.deepEqual(turn.calls[0].input,{available:true,value:"missing"})
})

test("an interrupted turn carries its attempt, not a fictitious closing observation or reward",async()=>{
  const b = await almond()
  Object.assign(b.episode,{status:"limited",reason:"wall-time",ticks:4})
  b.snapshots.pop()
  b.trace.at(-1)!.outcome="interrupted"
  b.episode.turns.at(-1)!.boundary="partial"
  const {turns,end} = inspect(b)
  const last=turns.at(-1)!
  assert.equal(last.settled,false)
  assert.deepEqual(last.close,{available:false,reason:"unsettled"})
  assert.deepEqual(last.calls.at(-1)!.output,{available:false,reason:"interrupted"})
  assert.equal(last.reward,null)
  assert.equal(end.finalScore,b.snapshots[4].scores.netWorth)
  assert.equal(end.totalReward,Number(b.snapshots[4].scores.netWorth)-10920)
  assert.equal(end.tail,"unsettled")
  assert.equal(end.reason,"wall-time")
  assert.equal(end.turns,5)
  assert.equal(end.settledTicks,4)
  b.episode.status="suspended"
  assert.throws(()=>inspect(b),/finished schema 1/)
})

test("the CLI exports one NDJSON stream to stdout and preserves errors on stderr",async()=>{
  const invoke=(...args:string[])=>execFileSync(process.execPath,["bin/terrarium.mjs","export",market,
    "--root","fixtures/bazaar",...args],{encoding:"utf8",stdio:"pipe"})
  assert.equal(invoke("--role","cobalt"),ndjson(await bazaar(),"cobalt"))
  assert.throws(()=>invoke(),/Select --role/)
  assert.throws(()=>invoke("--role","stranger"),/Choose a role/)
})

test("file export isolates roles, permits identical concurrent writers and protects existing files",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"terrarium-trajectory-"))
  t.after(()=>rm(dir,{force:true,recursive:true}))
  const write=()=>exportBundle("fixtures/bazaar",market,undefined,dir)
  const [a,b]=await Promise.all([write(),write()])
  assert.equal(a,b)
  const base=join(dir,market)
  assert.deepEqual((await readdir(base)).sort(),["cobalt.ndjson","saffron.ndjson","vendor.ndjson"])
  const target=join(base,"cobalt.ndjson")
  assert.equal((await stat(target)).mode & 0o077,0)
  assert.equal(await readFile(target,"utf8"),ndjson(await bazaar(),"cobalt"))
  await writeFile(target,"user data")
  await assert.rejects(write(),/Conflicting trajectory/)
  assert.equal(await readFile(target,"utf8"),"user data")
  await rm(target)
  await symlink(join(base,"vendor.ndjson"),target)
  await assert.rejects(write(),/regular file/)
  await assert.rejects(exportBundle("fixtures/bazaar",market,undefined,"fixtures/bazaar"),/outside/)
})

const recorded = (id:string) => readBundle("examples/trajectory/recordings", id)

test("a real wall interrupt keeps the first day's gain and distinguishes a read from an answer",async()=>{
  const b = await recorded("delayed")
  const {turns,end} = inspect(b)
  assert.deepEqual([end.status,end.reason,end.turns,end.settledTicks,end.totalReward,end.tail],
    ["limited","wall-time",2,1,1300,"unsettled"])
  const last = turns[1]
  assert.equal(last.reward,null)
  assert.equal(last.calls.length,1)
  assert.equal(last.calls[0].operation,"Receipt.get")
  assert.equal(last.calls[0].outcome,"interrupted")
  assert.deepEqual(last.calls[0].output,{available:false,reason:"interrupted"})
  assert.deepEqual(last.gaps,[])
  const failed = inspect(await recorded("failed"))
  assert.equal(failed.end.reason,"actor-error")
  assert.equal(failed.end.totalReward,failed.turns[0].reward)
  assert.equal(failed.turns[1].reward,null)
})

test("a departing seat leaves later players unreached and prior submissions unsettled",async()=>{
  const b = await recorded("departed")
  const first = inspect(b,"saffron"), exit = inspect(b,"cobalt"), later = inspect(b,"vendor")
  assert.equal(first.end.tail,"unsettled")
  assert.equal(first.turns.at(-1)?.boundary,"explicit")
  assert.equal(first.turns.at(-1)?.reward,null)
  assert.equal(exit.turns.at(-1)?.boundary,"abandoned")
  assert.equal(exit.end.reason,"client-exit")
  assert.equal(later.end.tail,"not-reached")
  assert.equal(later.turns.length,2)
  assert.deepEqual(later.turns.flatMap(t=>t.gaps),[])
  assert.equal(later.end.totalReward,-60)
  b.episode.actorConfig={seats:[{role:"phantom"}]}
  assert.deepEqual(roles(b),["cobalt","saffron","vendor"])
  assert.throws(()=>inspect(b,"phantom"),/Unknown role/)
})

test("two-level handoffs retain the verified origin of each cut without exposing seeds",async()=>{
  const child=await recorded("child")
  const grandchild=await recorded("grandchild")
  const {header,turns}=inspect(grandchild)
  assert.deepEqual(header.lineage,[{
    id:"child",tick:3,policy:"keep",restored:"journal",seedChanged:false,prefix:grandchild.episode.parent!.prefix,
  },{
    id:"base",tick:1,policy:"reseed",restored:"checkpoint",checkpointTick:1,
    seedChanged:true,prefix:child.episode.parent!.prefix,
  }])
  assert.deepEqual(header.lineage.slice(1),inspect(child).header.lineage)
  assert.deepEqual(turns.map(t=>t.inherited),[true,true,true,false,false])
  assert.doesNotMatch(JSON.stringify(header),/"(?:priorSeed|seed|remaining|actorConfig)"\s*:/)
})

test("extra attempts are flagged while an uncharged request after EndTurn is still legitimate", async()=>{
  const actor=scripted("late",Operator,seat=>Effect.gen(function*(){
    yield* seat.endTurn
    yield* Effect.flip(seat.client.Dashboard.get("one"))
  }))
  const b=await Effect.runPromise(run(kiosk(7,1),actor))
  assert.equal(b.episode.turns[0].actions,1)
  const [turn]=inspect(b).turns
  assert.equal(turn.calls.length,2)
  assert.deepEqual(turn.gaps,[])
  const extra=await almond()
  extra.trace.splice(0,0,structuredClone(extra.trace[0]))
  assert.deepEqual(inspect(extra).turns[0].gaps,["attempts"])
})
