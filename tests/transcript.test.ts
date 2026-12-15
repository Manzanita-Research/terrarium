import assert from "node:assert/strict"
import { test } from "node:test"
import { linkCalls, transcript } from "../packages/mcp/transcript.ts"
import type { Trace } from "../packages/runner/types.ts"

const dashboard = "mcp__terrarium__Operator_Dashboard_get"
const refill = "mcp__terrarium__Operator_Refill_send"
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input })
const assistant = (id: string, ...content: unknown[]) => ({ type: "assistant", message: { id, content } })
const stream = (event: unknown) => ({ type: "stream_event", event })
const delta = (index: number, delta: unknown) => stream({ type: "content_block_delta", index, delta })
const start = stream({ type: "message_start", message: {
  id: "m", model: "demo", usage: { input_tokens: 3, cache_creation_input_tokens: 4, cache_read_input_tokens: 5 },
} })
const actor = { source: "reported", bucket: "actor" }

test("NDJSON preserves supplied timing, text, reasoning and disjoint model totals", () => {
  const summary = {
    type: "result", subtype: "success", total_cost_usd: 0.12, num_turns: 1, duration_ms: 900,
    usage: { input_tokens: 23, output_tokens: 8 },
    modelUsage: {
      demo: { inputTokens: 3, cacheCreationInputTokens: 4, cacheReadInputTokens: 5, outputTokens: 6, costUSD: 0.1 },
      helper: { inputTokens: 20, outputTokens: 2, costUSD: 0.02 },
    },
  }
  const records = [
    { type: "system", subtype: "init", claude_code_version: "fixture", model: "demo" },
    start, delta(0, { type: "text_delta", text: "Done" }),
    stream({ type: "message_delta", usage: { output_tokens: 2 } }),
    stream({ type: "message_delta", usage: { output_tokens: 6 } }),
    stream({ type: "message_stop" }),
    { ...assistant("m", { type: "thinking", thinking: "Fixture note" }, { type: "text", text: "Done." }),
      timestamp: "2026-01-01T00:00:00Z", duration_ms: 50 },
    summary, summary,
  ]
  const raw = records.map(r => JSON.stringify(r)).join("\r\n")
  const result = transcript(raw)
  assert.deepEqual(result, transcript(records))
  assert.deepEqual(result, {
    version: "fixture", model: "demo", status: "success", numTurns: 1, durationMs: 900, totalUsd: 0.12,
    messages: [{
      id: "m", model: "demo", timestamp: Date.UTC(2026, 0, 1), durationMs: 50,
      text: "Done.", reasoning: "Fixture note", calls: [],
      usage: { ...actor, model: "demo", input: 12, cacheWrite: 4, cached: 5, output: 6 },
    }],
    models: [
      { ...actor, model: "demo", input: 12, cacheWrite: 4, cached: 5, output: 6, reportedUsd: 0.1 },
      { ...actor, model: "helper", input: 20, output: 2, reportedUsd: 0.02 },
    ],
    denials: [], malformed: 0,
  })
})

test("missing counts stay absent, reported zero survives, malformed lines do not discard earlier records", () => {
  const partial = transcript([
    "", "bad", "null", "{}", '{"type":"unknown"}',
    '{"type":"assistant","message":{"usage":{"output_tokens":0}}}',
    '{"type":"result","total_cost_usd":0,"usage":{"cache_read_input_tokens":2}}', '{"type":',
  ].join("\n"))
  assert.equal(partial.malformed, 4)
  assert.equal(partial.totalUsd, 0)
  assert.deepEqual(partial.models, [{ ...actor, model: "unknown", cached: 2 }])
  assert.deepEqual(partial.messages[0].usage, { ...actor, model: "unknown", output: 0 })
  assert.equal(partial.messages[0].reasoning, undefined)
  assert.equal(partial.messages[0].timestamp, undefined)
  assert.deepEqual(transcript([]), { messages: [], models: [], denials: [], malformed: 0 })
})

test("unfinished streams keep explicit fragments and never guess partial arguments", () => {
  const part = { ...delta(0, { type: "text_delta", text: "abc" }), uuid: "part" }
  const records = [
    start, part, part, delta(0, { type: "text_delta", text: "def" }),
    delta(1, { type: "thinking_delta", thinking: "Supplied" }),
    stream({ type: "content_block_start", index: 2, content_block: use("a", dashboard, {}) }),
    delta(2, { type: "input_json_delta", partial_json: '{"key":' }),
  ]
  const partial = transcript(records)
  assert.deepEqual(partial.messages[0], {
    id: "m", model: "demo", text: "abcdef", reasoning: "Supplied",
    calls: [{ id: "a", tool: dashboard, input: null }],
    usage: { ...actor, model: "demo", input: 12, cacheWrite: 4, cached: 5 },
  })
  const complete = transcript([...records, delta(2, { type: "input_json_delta", partial_json: '"one"}' })])
  assert.deepEqual(complete.messages[0].calls[0].input, { key: "one" })
})

test("split assistant records, duplicate snapshots and tool results join by ID", () => {
  const call = use("a", dashboard, { key: "one" })
  const text = { type: "text", text: "Checking" }
  const result = { type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "b", is_error: true, content: "failed" },
    { type: "tool_result", tool_use_id: "a", is_error: false, content: [{ type: "text", text: "ok" }] },
  ] } }
  const t = transcript([
    start, stream({ type: "content_block_start", index: 0, content_block: call }),
    assistant("m", text), assistant("m", text, call), assistant("m", call),
    assistant("m", use("b", refill, { input: {} })), result, result,
  ])
  assert.equal(t.messages.length, 1)
  assert.equal(t.messages[0].text, "Checking")
  assert.deepEqual(t.messages[0].calls, [
    { id: "a", tool: dashboard, input: call.input, failed: false, result: [{ type: "text", text: "ok" }] },
    { id: "b", tool: refill, input: { input: {} }, failed: true, result: "failed" },
  ])
})

test("private metadata and nested headers are dropped, injected literals scrubbed after assembly", () => {
  const records = [
    { type: "system", subtype: "init", cwd: "private-path", session_id: "private-session" },
    start, delta(0, { type: "text_delta", text: "local-" }), delta(0, { type: "text_delta", text: "setting" }),
    assistant("m",
      { type: "redacted_thinking", data: "private-data" },
      { type: "thinking", thinking: "note local-setting", signature: "private-signature" },
      use("a", refill, { headers: { "X-Seat": "private-header" }, input: {
        authorization: "private-value", note: "local-setting", nested: [{ "X-Terrarium-Seat": "private-seat" }],
      } })),
    { type: "user", message: { content: [
      { type: "text", text: "private-prompt" },
      { type: "tool_result", tool_use_id: "a", content: [
        { text: "Authorization: Bearer private-value" }, { requestHeaders: { whatever: "private-header" } },
      ] },
    ] } },
    { type: "result", permission_denials: [{ tool_name: refill, tool_use_id: "a", tool_input: "private-input" }] },
  ]
  const before = structuredClone(records)
  const t = transcript(records, ["local-setting"])
  assert.doesNotMatch(JSON.stringify(t), /private-|local-setting|headers|authorization|x-terrarium/i)
  assert.equal(t.messages[0].text, "[redacted]")
  assert.equal(t.messages[0].reasoning, "note [redacted]")
  assert.deepEqual(records, before)
})

function attempt(step: number, operation: string, input: Trace["input"], commandId?: string): Trace {
  return {
    kind: operation.endsWith(".get") ? "read" : "action", role: "operator", actor: "fixture",
    step, operation, input, commandId, tick: 1, turn: 1, outcome: "accepted", output: null,
    startMs: 0, durationMs: 1, eventStart: 0, eventCount: 0,
  }
}

test("links ordered gateway attempts once each and leaves denied or unmatched calls alone", () => {
  const read = (id: string) => use(id, dashboard, { key: "one" })
  const t = transcript([
    assistant("first", read("denied"), read("a"), use("unrelated", "mcp__other__Operator_Dashboard_get", { key: "one" })),
    assistant("second", use("wrong-id", refill, { commandId: "other", input: { units: 10 } }),
      use("wrong-input", refill, { commandId: "abc", input: { units: 11 } }),
      use("b", refill, { commandId: "abc", input: { units: 10 } }), read("c"), read("extra"),
      use("d", refill, { input: { units: 5, options: { b: 2, a: 1 } } })),
    { type: "result", permission_denials: [{ tool_name: dashboard, tool_use_id: "denied" }] },
  ])
  const attempts = [
    { ...attempt(1, "Dashboard.get", "one"), inherited: true }, attempt(3, "Dashboard.get", "two"),
    attempt(4, "Dashboard.get", "one"), attempt(5, "Other", { units: 10 }, "abc"),
    attempt(7, "Refill", { units: 10 }, "abc"), attempt(9, "Dashboard.get", "one"),
    attempt(11, "Refill", { options: { a: 1, b: 2 }, units: 5 }, "generated"),
  ]
  const before = structuredClone({ t, attempts })
  assert.deepEqual(t.denials, [{ tool: dashboard, id: "denied" }])
  assert.deepEqual(linkCalls(t, attempts), [
    { message: 0, call: 1, step: 4 }, { message: 1, call: 2, step: 7 },
    { message: 1, call: 3, step: 9 }, { message: 1, call: 5, step: 11 },
  ])
  assert.deepEqual({ t, attempts }, before)
})

test("sparse stream indices and overlapping redactions preserve the typed envelope", () => {
  const t = transcript([
    start, delta(1000000000, { type: "text_delta", text: "identifier" }),
    assistant("m", use("a", dashboard, { key: "identifier", identifier: true })),
  ], ["id", "identifier"])
  assert.equal(t.messages[0].id, "m")
  assert.equal(t.messages[0].text, "[redacted]")
  assert.deepEqual(t.messages[0].calls[0], {
    id: "a", tool: dashboard, input: { key: "[redacted]", "[redacted]": true },
  })
})

test("growing snapshots and a repeated call ID remain single evidence, even with no denial ID", () => {
  const call = use("a", dashboard, { key: "one" })
  const t = transcript([
    assistant("m", { type: "text", text: "Check" }, call),
    assistant("m", { type: "text", text: "Checking" }),
    assistant("next", call, use("b", refill, { input: { units: 1 } })),
    { type: "result", model: "demo", usage: { input_tokens: 4, cache_read_input_tokens: 1, output_tokens: 0 },
      permission_denials: [{ tool_name: dashboard }, { tool_use_id: "b" }] },
  ])
  assert.equal(t.messages[0].text, "Checking")
  assert.deepEqual(t.messages.flatMap(m => m.calls.map(c => c.id)), ["a", "b"])
  assert.deepEqual(t.models, [{ ...actor, model: "demo", input: 5, cached: 1, output: 0 }])
  assert.deepEqual(t.denials, [{ tool: dashboard }, { tool: refill, id: "b" }])
  assert.deepEqual(linkCalls(t, [attempt(2, "Dashboard.get", "one"), attempt(3, "Refill", { units: 1 })]), [])
})

test("a failed transport attempt cannot take the link of a later identical read",()=>{
  const records=transcript([
    assistant("first",use("lost",dashboard,{key:"one"})),
    {type:"user",message:{content:[{type:"tool_result",tool_use_id:"lost",is_error:true,content:"Session ended"}]}},
    assistant("second",use("made",dashboard,{key:"one"})),
    {type:"user",message:{content:[{type:"tool_result",tool_use_id:"made",is_error:false,content:"OK"}]}},
  ])
  assert.deepEqual(linkCalls(records,[attempt(2,"Dashboard.get","one")]),[{message:1,call:0,step:2}])
})

test("a cache write can be repriced separately from the base input and cache reads",async()=>{
  const {usage}=await import("../packages/runner/metrics.ts")
  const u=transcript([start]).messages[0].usage!
  const row={...attempt(1,"model",{}),usage:{...u,output:1}}
  const spend=usage([row],"actor",{version:"fixture",usdPerMillion:{demo:{input:1,cacheWrite:3,cached:.1,output:8}}})
  assert.equal(spend.input,12)
  assert.equal(spend.cacheWrite,4)
  assert.equal(spend.usd,(3+12+.5+8)/1e6)
})
