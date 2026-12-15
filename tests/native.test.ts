import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Stream } from "effect"
import { AiError, LanguageModel, type Response } from "effect/ai"
import { Kiosk, Operator, kiosk } from "../examples/kiosk/world.ts"
import {
  Context, native, nativeReplay, replay, run, Scenario, verifyReplay, metrics, operations, scripted,
  type ContextPolicy,
} from "../packages/index.ts"
import { readBundle, saveBundle } from "../packages/store/index.ts"
import { adapter } from "../packages/runner/adapter.ts"

const call = (name: string, params: unknown, id = name): Response.ToolCallPartEncoded => ({
  type: "tool-call", id, name, params,
})
const end = call("Operator_EndTurn_send", { input: {} })
const order = call("Operator_Order_send", { input: { units: 5 } }, "order")
const finish: Response.PartEncoded = {
  type: "finish", reason: "tool-calls",
  usage: { inputTokens: { total: 100, cacheRead: 20 }, outputTokens: { total: 10 } },
}
function model(onCall: (count: number, request: string) => Response.PartEncoded[] | undefined) {
  let calls = 0
  const layer = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: ({ prompt, tools }) => Effect.suspend(() => {
      assert.deepEqual(tools.map(t => t.name).toSorted(), operations(Operator).map(o => o.tool).toSorted())
      const reply = onCall(++calls, JSON.stringify(prompt.content))
      return reply ? Effect.succeed([...reply, finish]) : Effect.fail(AiError.make({
        module: "mock", method: "generateText", reason: new AiError.UnknownError({ description: "private diagnostic" }),
      }))
    }),
    streamText: () => Stream.empty,
  }))
  return { layer, count: () => calls }
}

test("the native loop captures rejections, invalid arguments and retries exactly once per call", async t => {
  const root = await mkdtemp(join(tmpdir(), "terrarium-native-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stub = model((n, prompt) => {
    assert.doesNotMatch(prompt, /TickSettled|stockValueCents|system\/start|ChargeFee/)
    if (n === 1) return
    if (n === 2) return [
      { type: "reasoning", text: "Try a purchase" },
      call("Operator_Dashboard_get", { key: "one" }), order, order,
      call("Operator_Order_send", { input: { units: 100 } }, "too-big"),
      call("Operator_SetPrice_send", { input: { priceCents: "bad" } }),
      call("WrongTool", { input: {} }), call("Operator_SaveNote_send", { input: { text: "Remember the prepaid order" } }),
    ]
    assert.match(prompt, /InsufficientFunds/)
    assert.match(prompt, /SeatError/)
    return [end]
  })
  const actor = native({ id: "fixture", model: stub.layer, settings: { apiKey: "should disappear" } })
  const p = kiosk(5, 1)
  const result = await Effect.runPromise(run(p, actor))
  const actions = result.trace.filter(t => ["action", "read"].includes(t.kind))
  assert.equal(stub.count(), 3)
  assert.deepEqual(actions.map(t => t.outcome), [
    "accepted", "accepted", "duplicate", "InsufficientFunds", "SeatError", "SeatError", "accepted", "accepted",
  ])
  assert.ok(actions.every(a => a.parentStep && a.callId))
  assert.equal(result.events.filter(e => e.envelope.commandId === actions[1].commandId).length, 1)
  assert.equal(result.inputs.filter(i => i.command === "Order").length, 1)
  assert.match(JSON.stringify(result.snapshots[1].visible), /Remember the prepaid order/)
  assert.doesNotMatch(JSON.stringify(result), /should disappear|private diagnostic/)
  await saveBundle(root, result)
  const copy = await readBundle(root, result.episode.id)
  await Effect.runPromise(replay(Kiosk, copy))
  const played = await Effect.runPromise(run(p, nativeReplay(copy)))
  verifyReplay(copy, played)
  assert.equal(stub.count(), 3)
  assert.equal(metrics(played).actor.calls, 0)
  const report = metrics(copy, { version: "v1", usdPerMillion: { fixture: { input: 2, cached: 1, output: 4 } } })
  assert.equal(report.actor.usd, 0.00044)
  assert.equal(report.actor.input, 200)
  assert.equal(report.rejections, 3)
  assert.equal(report.world.usd, 0)
  assert.equal(metrics(copy).actor.usd, null)
  const missing = structuredClone(copy)
  missing.trace.splice(missing.trace.findLastIndex(t => t.kind === "model"), 1)
  await assert.rejects(Effect.runPromise(run(p, nativeReplay(missing))), /request 3/)
})

for (const context of [Context.full, Context.window(120), Context.summarized(120)] as ContextPolicy[]) {
  test("context and concurrent actor histories remain isolated in " + context.type, async () => {
    const prompts: string[] = []
    const stub = model((_, prompt) => {
      prompts.push(prompt)
      return [call("Operator_SaveNote_send", { input: { text: "remember" } }), end]
    })
    const actor = native({ id: "context", model: stub.layer, context })
    const [a, b] = await Promise.all([1, 2].map(seed => Effect.runPromise(run(kiosk(seed, 2), actor))))
    assert.equal(prompts.filter(p => p.includes("Turn 1") && !p.includes("Turn 2")).length, 2)
    const second = prompts.find(p => p.includes("Turn 2"))!
    assert.equal(second.includes("Turn 1"), context.type === "full")
    assert.equal(second.includes("Notes from earlier turns"), context.type === "summarized")
    assert.equal(b.trace.some(t => t.kind === "summary"), context.type === "summarized")
    verifyReplay(a, await Effect.runPromise(run(kiosk(1, 2), nativeReplay(a))))
  })
}

test("usage limits stop the run before dispatch, and recording can be disabled", async () => {
  const p = kiosk(1, 4)
  const plan = Scenario(Kiosk, { ...p.data, budget: { ...p.data.budget, tokens: 50 } })
  const stub = model(() => [order, end])
  const b = await Effect.runPromise(run(plan, native({ id: "tiny", model: stub.layer, record: false })))
  assert.equal(b.episode.status, "limited")
  assert.equal(b.episode.reason, "token-limit")
  assert.equal(stub.count(), 1)
  assert.equal(b.inputs.some(i => i.command === "Order"), false)
  assert.equal(b.trace[0].output, null)
  assert.throws(() => nativeReplay(b))
  await Effect.runPromise(replay(Kiosk, b))
})

test("scripted preflight failures are charged and never dispatch. A client exit is abandoned", async () => {
  const p = kiosk(1, 4)
  const runA = await Effect.runPromise(run(p, scripted("abandon", Operator, seat => Effect.gen(function* () {
    yield* Effect.flip(seat.read("Grader", "one"))
    yield* Effect.flip(seat.send({ _tag: "Advance" }))
    const hooks = adapter(seat)
    hooks.abandon("client-exit")
  }))))
  assert.equal(runA.episode.status, "abandoned")
  assert.equal(runA.episode.ticks, 0)
  assert.equal(runA.episode.turns[0].actions, 2)
  assert.deepEqual(runA.trace.map(t => t.outcome), ["SeatError", "SeatError"])
})

test("the original stateless pilot remains replayable after upgrading context", async () => {
  const b = await readBundle("fixtures/pilot", "run-6600f075b41b620358f172e4")
  assert.equal(b.episode.ticks, 19)
  assert.equal(b.episode.reason, "bankrupt")
  const rejected = b.trace[54]
  assert.equal(rejected.operation, "Order")
  assert.equal(rejected.outcome, "InsufficientFunds")
  assert.equal(b.events.some(e => e.envelope.commandId === rejected.commandId), false)
  assert.equal(b.scores.final.netWorth, 1420)
  await Effect.runPromise(replay(Kiosk, b))
  const played = await Effect.runPromise(run(Scenario(Kiosk, b.episode.scenario), nativeReplay(b)))
  verifyReplay(b, played)
  assert.equal(metrics(played).actor.calls, 0)
})

test("invalid scripted payloads are traced before RPC decoding and charged exactly once", async () => {
  const a = await Effect.runPromise(run(kiosk(1, 1), scripted("Malformed", Operator, seat => Effect.gen(function* () {
    for (const input of [{ units: "3" }, { units: 3.4 }, { units: 1, unexpected: true }]) {
      yield* Effect.flip(seat.send({ _tag: "Order", ...input }))
    }
    yield* Effect.flip(seat.read("Dashboard", 7 as unknown as string))
    assert.equal(seat.remaining, 8)
  }))))
  assert.deepEqual(a.trace.filter(r => r.kind !== "system").map(t => t.outcome), Array(4).fill("SeatError"))
  assert.equal(a.inputs.some(i => i.command === "Order"), false)
})

test("the shipped daily CPU profile sends the prior rejection to the model", async () => {
  const { localActor } = await import("../examples/kiosk/local.ts")
  const { LocalModels, weights } = await import("../packages/local/runtime.ts")
  const requests: string[] = []
  class Inspect extends LocalModels {
    override async complete(id: "qwen" | "smol", body: import("../packages/local/runtime.ts").Request) {
      requests.push(JSON.stringify(body.messages))
      return { choices: [{ message: { content: "Order 100\nEndTurn" }, finish_reason: "stop" }],
        model: weights[id].model, usage: { prompt_tokens: 550, completion_tokens: 5 }, system_fingerprint: "mock" }
    }
  }
  const b = await Effect.runPromise(run(kiosk(1, 3), localActor("smol", new Inspect())))
  assert.equal(requests.length, 3)
  assert.doesNotMatch(requests[0], /InsufficientFunds/)
  assert.match(requests[1], /rejected.*InsufficientFunds/)
  assert.match(requests[2], /rejected.*InsufficientFunds/)
  assert.equal(metrics(b).rejections, 3)
})

test("both forms of replay stop at the last settled day after a wall timeout", async () => {
  let n = 0
  const layer = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () => ++n === 1 ? Effect.succeed([order, end, finish]) : Effect.never,
    streamText: () => Stream.empty,
  }))
  const p = kiosk(5, 3)
  const plan = Scenario(Kiosk, { ...p.data, budget: { ...p.data.budget, wallMs: 300 } })
  const b = await Effect.runPromise(run(plan, native({ id: "blocked", model: layer })))
  assert.equal(b.episode.reason, "wall-time")
  assert.equal(b.episode.ticks, 1)
  assert.equal(n, 2)
  assert.equal(b.trace.at(-1)?.outcome, "interrupted")
  const fresh = await Effect.runPromise(replay(Kiosk, b))
  const nativeCopy = await Effect.runPromise(run(plan, nativeReplay(b)))
  for (const result of [fresh, nativeCopy]) {
    verifyReplay(b, result)
    assert.equal(result.episode.ticks, 1)
    assert.equal(result.episode.status, "limited")
    assert.equal(result.events.length, b.snapshots[1].eventCount)
  }
  assert.equal(n, 2)
})

test("a canceled native cell reuses committed responses, then reconciles a single order", async t => {
  const { sweep } = await import("../packages/index.ts")
  const { readdir } = await import("node:fs/promises")
  const root = await mkdtemp(join(tmpdir(), "terrarium-responses-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const controller = new AbortController()
  const requests: number[] = []
  const layer = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: ({ prompt }) => Effect.suspend(() => {
      const day = Number(Array.from(JSON.stringify(prompt.content).matchAll(/Turn (\d+) ·/g)).at(-1)![1])
      requests.push(day)
      if (requests.length === 2) { controller.abort(); return Effect.never }
      return Effect.succeed(day === 1 ? [order, end, finish] : [end, finish])
    }), streamText: () => Stream.empty,
  }))
  const job = { root, scenarios: [kiosk(3, 3)], actors: [native({ id: "interrupted", model: layer })] }
  await assert.rejects(Effect.runPromise(sweep(job), { signal: controller.signal }))
  assert.ok((await readdir(root)).some(f => f.startsWith(".responses-")))
  const [cell] = await Effect.runPromise(sweep(job))
  assert.equal(cell.status, "completed")
  assert.deepEqual(requests, [1, 2, 2, 3])
  const result = await readBundle(root, cell.id)
  assert.equal(result.trace.filter(t => t.reused).length, 1)
  assert.equal(result.inputs.filter(i => i.command === "Order").length, 1)
  assert.equal((await readdir(root)).some(f => f.startsWith(".responses-")), false)
  await Effect.runPromise(replay(Kiosk, result))
})

test("both live Kiosk examples replay with visible prior-turn evidence", async () => {
  for (const id of ["run-91f6868cf8300ba6af2269aa", "run-a869168738c5e62d7439b30c"]) {
    const b = await readBundle("fixtures/runs", id)
    assert.equal(b.episode.reason, "bankrupt")
    const responses = b.trace.filter(t => t.kind === "model")
    assert.equal(responses.length, b.episode.ticks)
    assert.match(JSON.stringify(responses[1].provider), /Turn 1 ·/)
    if (id.startsWith("run-91")) assert.match(JSON.stringify(responses[4].provider), /InsufficientFunds/)
    await Effect.runPromise(replay(Kiosk, b))
    verifyReplay(b, await Effect.runPromise(run(Scenario(Kiosk, b.episode.scenario), nativeReplay(b))))
  }
})
