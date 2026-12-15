import assert from "node:assert/strict"
import test from "node:test"
import { TypeSafeClient } from "@effect/ai-typesafe"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Assess, Triage, stub, ticket } from "../examples/judgment/helpdesk.ts"
import { OraclePort, type Submission } from "../packages/core/oracle.ts"
import { basisPoints, jev } from "../packages/judgment/index.ts"

const request = { ...Triage.profile, name: Triage.name, id: "demo/T7", input: Triage.checkInput(ticket) }

function fake(body: unknown) {
  const sent: unknown[] = []
  const http = HttpClient.make((req, url) => Effect.sync(() => {
    assert.equal(url.href, "https://offline.invalid/systemone")
    assert.equal(req.method, "POST")
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.body._tag, "Uint8Array")
    sent.push(JSON.parse(new TextDecoder().decode(req.body.body)))
    return HttpClientResponse.fromWeb(req, Response.json(body))
  }))
  const client = TypeSafeClient.layer({ apiUrl: "https://offline.invalid" }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
  )
  return { sent, provider: jev(Triage, client) }
}

const answers = {
  followUp: { type: "noul", noul: 0.72567 },
  queue: { type: "choice", choice: "returns", probabilities: { returns: 0.8, other: 0.2 }, confidence: 0.4 },
  impact: {
    type: "score", score: 1.5, confidence: 0.6,
    probabilities: { 0: 0.11, 1: 0.27, 2: 0.61 },
    legend: { 0: "Normal use is unaffected.", 1: "Some features are unavailable.", 2: "The product cannot be used." },
  },
}
const response = { id: "fake-42", model: "jev-1.14.0", answers, usage: { input_tokens: 65, output_tokens: 0 } }

test("direct Jev batches one view, preserving the original response before Effect rescales score probabilities", async () => {
  const { sent, provider } = fake(response)
  assert.equal(provider.mode, "record")
  const reply = await Effect.runPromise(provider.invoke(request))
  const { followUp, queue, impact } = Triage.definition.decisions
  assert.deepEqual(sent, [{
    model: "jev-1.14.0", state: ticket,
    questions: {
      followUp: { type: "noul", instructions: followUp.instructions, criteria: followUp.criteria },
      queue: { type: "choice", instructions: queue.instructions, criteria: queue.criteria },
      impact: { type: "score", instructions: impact.instructions, criteria: Object.values(answers.impact.legend) },
    },
  }])
  assert.deepEqual(reply.raw, response)
  assert.deepEqual(reply.usage, { input: 65, output: 0, source: "reported" })
  const output = Triage.checkOutput(reply.output)
  assert.deepEqual(output, {
    followUp: { probability: 0.72567 },
    queue: { label: "returns", probabilities: answers.queue.probabilities, confidence: 0.4 },
    impact: {
      label: "high", rating: 1.5, confidence: 0.6,
      probabilities: { low: 0.11 / 0.99, medium: 0.27 / 0.99, high: 0.61 / 0.99 },
    },
  })
  const command = Triage.landing(request, JSON.parse(JSON.stringify(output)))
  assert.deepEqual(command, new Assess({
    ticket: "T7", followUpBps: 7257, queue: "returns", returnsBps: 8000, impact: "high", highImpactBps: 6162,
  }))
  assert.equal(sent.length, 1)
})

test("missing usage stays absent and a mismatched profile never reaches the client", async () => {
  const { sent, provider } = fake({ model: response.model, answers })
  await assert.rejects(Effect.runPromise(provider.invoke({ ...request, model: "jev-latest" })), /demo\/T7/)
  assert.equal(sent.length, 0)
  assert.equal((await Effect.runPromise(provider.invoke(request))).usage, undefined)
})

test("invalid provider probability fails the decision", async () => {
  const { provider } = fake({ ...response, answers: { ...answers, followUp: { type: "noul", noul: 1.1 } } })
  await assert.rejects(Effect.runPromise(provider.invoke(request)), /followUp/)
})

test("the core Oracle port receives only the view and causal request fields", async () => {
  const source = { stream: "Ticket/T7", seq: 1, commandId: "open" }
  const submissions: Submission[] = []
  const port = OraclePort.toLayer(Effect.succeed({
    submit: input => Effect.sync(() => {
      submissions.push(input)
      return { accepted: true }
    }),
  }))
  await Effect.runPromise(Effect.gen(function* () {
    yield* Triage.request(yield* OraclePort, source, ticket, "triage")
  }).pipe(Effect.provide(port), Effect.provide(RuntimeContext.phantom)))
  assert.deepEqual(submissions, [{ ...source, name: "Triage", operation: "triage", input: ticket }])
})

test("stub uses the same checked output and Domain command", async () => {
  assert.equal(stub.mode, "stub")
  const { output } = await Effect.runPromise(stub.invoke(request))
  assert.deepEqual(Triage.landing(request, Triage.checkOutput(output)), new Assess({
    ticket: "T7", followUpBps: 9877, queue: "returns", returnsBps: 9400, impact: "high", highImpactBps: 8500,
  }))
})

test("reject extra view data and invalid recorded answers before landing", () => {
  assert.throws(() => Triage.checkInput({ ...ticket, hidden: true }))
  const queue = { label: "other", probabilities: { returns: 0, other: 1 } }
  const impact = { rating: 0, label: "low", probabilities: { low: 1, medium: 0, high: 0 } }
  const output = { followUp: { probability: 0 }, queue, impact }
  for (const patch of [
    { followUp: { probability: -0.1 } },
    { queue: { ...queue, label: "unknown" } },
    { queue: { ...queue, confidence: 2 } },
    { queue: { ...queue, probabilities: { returns: 1 } } },
    { queue: { ...queue, probabilities: { returns: 1, other: 1 } } },
    { queue: { ...queue, probabilities: { returns: 0, other: 1, extra: 0 } } },
    { impact: { ...impact, rating: 3 } },
    { impact: { ...impact, label: "high" } },
    { extra: true },
  ]) {
    assert.throws(() => Triage.checkOutput({ ...output, ...patch }), JSON.stringify(patch))
  }
})

test("the client mock passes through the full policy and offline replay lands one bounded assessment", async () => {
  const { sent, provider } = fake(response)
  const { plan, sender, TriageWorld } = await import("../examples/judgment/world.ts")
  const { metrics, replay, run } = await import("../packages/index.ts")
  const b = await Effect.runPromise(run(plan, sender, { oracles: { providers: { Triage: provider } } }))
  assert.deepEqual(b.trace.find(t => t.kind === "oracle")?.provider, response)
  assert.deepEqual(b.scores.curve.map(t => t.values.followUpBps), [0, 0, 7257])
  assert.equal(metrics(b).world.input, 65)
  const copy = await Effect.runPromise(replay(TriageWorld, JSON.parse(JSON.stringify(b))))
  assert.equal(copy.inputs.filter(i => i.command === "Assess").length, 1)
  assert.equal(metrics(copy).world.calls, 0)
  assert.equal(sent.length, 1)
})

test("a rejected Jev response keeps its bill and public JSON without landing a command", async () => {
  const { run, metrics } = await import("../packages/index.ts")
  const { plan, sender } = await import("../examples/judgment/world.ts")
  const bad = { ...response, answers: { ...answers, followUp: { type: "noul", noul: 1.1 } } }
  for (const mode of ["record", "live"] as const) {
    const { provider, sent } = fake(bad)
    const failure = await Effect.runPromise(Effect.flip(run(plan, sender, {
      oracles: { mode, providers: { Triage: provider } },
    })))
    assert.equal(sent.length, 2)
    const b = failure.bundle!
    const rows = b.trace.filter(t => t.kind === "oracle")
    assert.deepEqual(rows.map(t => t.outcome), ["provider-error", "provider-error"])
    for (const row of rows) assert.deepEqual(row.provider, mode === "record" ? bad : undefined)
    assert.equal(metrics(b).world.input, 130)
    assert.equal(metrics(b).world.calls, 2)
    assert.ok(!b.inputs.some(i => i.source === "oracle"))
  }
})

test("probability mass always totals 10,000 basis points with deterministic ties", () => {
  for (const labels of [["a", "b", "c"], ["b", "c", "a"]]) {
    assert.deepEqual(basisPoints(Object.fromEntries(labels.map(k => [k, 1/3]))), { a: 3334, b: 3333, c: 3333 })
  }
  for (let i = 1; i <= 99; i++) {
    const parts = basisPoints({ yes: i / 111, no: 1 / 111, unknown: (110 - i) / 111 })
    assert.equal(Object.values(parts).reduce((x, y) => x + y), 10_000)
  }
  assert.throws(() => basisPoints({}), /probability/)
})
