import type { Trace, Usage } from "../runner/types.ts"

export interface Transcript {
  version?: string
  model?: string
  status?: string
  totalUsd?: number
  numTurns?: number
  durationMs?: number
  models: Usage[]
  messages: Message[]
  denials: { tool: string, id?: string }[]
  malformed: number
}
export interface Message {
  id: string
  model?: string
  timestamp?: number
  text: string
  reasoning?: string
  calls: Call[]
  usage?: Usage
  durationMs?: number
}
export interface Call {
  id: string
  tool: string
  input: unknown
  result?: unknown
  failed?: boolean
}

type Row = Record<string, unknown>
const object = (v: unknown): v is Row => v !== null && typeof v === "object" && !Array.isArray(v)
const row = (v: unknown): Row => object(v) ? v : {}
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.filter(object) : []
const string = (v: unknown) => typeof v === "string" ? v : undefined
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined

function parse(line: string): unknown {
  try { return JSON.parse(line) } catch { return undefined }
}

function usage(u: Row, model = "unknown"): Usage | undefined {
  const base = number(u.input_tokens ?? u.inputTokens)
  const created = number(u.cache_creation_input_tokens ?? u.cacheCreationInputTokens)
  const cached = number(u.cache_read_input_tokens ?? u.cacheReadInputTokens)
  const output = number(u.output_tokens ?? u.outputTokens)
  const reasoning = number(u.reasoning_tokens ?? u.reasoningTokens)
  const reportedUsd = number(u.costUSD ?? u.cost_usd)
  const input = base == null ? undefined : base + (created ?? 0) + (cached ?? 0)
  if ([input, cached, created, output, reasoning, reportedUsd].every(x => x == null)) return
  return { model, bucket: "actor", source: "reported", input, cached, cacheWrite: created, output, reasoning, reportedUsd }
}

const privateKey = /^(?:.*headers?|.*authorization|.*cookie|.*apiKey|.*token|.*secret|.*password|xseat.*|xterrarium.*|signature|private)$/i

// Only tool payloads have user-controlled keys. Keep the transcript schema intact.
function scrub(value: unknown, redact: readonly string[], payload = false): unknown {
  if (typeof value === "string") {
    const clean = value.replace(/["']?\b(?:authorization|cookie|x-api-key|x-seat(?:-token)?|x-terrarium-[\w-]+)["']?\s*[:=][^\r\n]*/gi, "[redacted]")
    return redact.reduce((s, literal) => literal ? s.replaceAll(literal, "[redacted]") : s, clean)
  }
  if (Array.isArray(value)) return value.map(item => scrub(item, redact, payload))
  if (!object(value)) return value
  return Object.fromEntries(Object.entries(value)
    .filter(([k, v]) => v !== undefined && !(payload && privateKey.test(k.replace(/[-_]/g, ""))))
    .map(([k, v]) => [payload ? scrub(k, redact) : k, scrub(v, redact, payload || k === "input" || k === "result")]))
}

interface Draft {
  message: Message
  counts: Row
  stream: Map<number, Row>
  tools: Row[]
}

function fragment(stream: Map<number, Row>, event: Row) {
  const index = number(event.index) ?? 0
  if (event.type === "content_block_start") {
    stream.set(index, { ...row(event.content_block) })
    return
  }
  const delta = row(event.delta)
  const block = stream.get(index) ?? {}
  stream.set(index, block)
  if (delta.type === "text_delta") {
    block.type = "text"
    block.text = (string(block.text) ?? "") + (string(delta.text) ?? "")
  } else if (delta.type === "thinking_delta" || delta.type === "reasoning_delta") {
    block.type = "thinking"
    block.thinking = (string(block.thinking) ?? "") + (string(delta.thinking ?? delta.reasoning ?? delta.text) ?? "")
  } else if (delta.type === "input_json_delta") {
    block.json = (string(block.json) ?? "") + (string(delta.partial_json) ?? "")
  }
}

const text = (b: Row) => b.type === "text" ? string(b.text) : undefined
const reasoning = (b: Row) => b.type === "thinking" ? string(b.thinking) :
  b.type === "reasoning" ? string(b.text ?? b.reasoning) : undefined

// Assistant records can contain a growing snapshot or just the next block.
function merge(previous: string, next: string) {
  if (next.startsWith(previous)) return next
  return previous.startsWith(next) || previous.endsWith(next) ? previous : previous + next
}

function finish(draft: Draft, results: Map<string, Row>, calls: Map<string, Call>, model?: string) {
  const { message, counts, tools } = draft
  const stream = [...draft.stream.values()]
  message.model ??= model
  message.usage = usage(counts, message.model)
  message.text ||= stream.map(text).join("")
  message.reasoning ||= stream.map(reasoning).join("") || undefined

  for (const b of [...stream, ...tools]) {
    const id = string(b.id), tool = string(b.name)
    if (b.type !== "tool_use" || !id || !tool) continue
    const input = typeof b.json === "string" ? parse(b.json) : b.input
    const existing = calls.get(id)
    if (existing) {
      if (input !== undefined && existing.tool === tool) existing.input = input
      continue
    }
    const result = results.get(id)
    const call = {
      id, tool, input: input ?? null,
      result: result?.content, failed: typeof result?.is_error === "boolean" ? result.is_error : undefined,
    }
    calls.set(id, call)
    message.calls.push(call)
  }
  return message
}

export function transcript(source: string | readonly unknown[], redact: readonly string[] = []): Transcript {
  const out: Transcript = { messages: [], models: [], denials: [], malformed: 0 }
  const drafts = new Map<string, Draft>()
  const results = new Map<string, Row>()
  const seen = new Set<string>()
  let active: Draft | undefined
  let summary: Row = {}
  const records = typeof source === "string" ? source.split("\n").filter(s => s.trim()).map(parse) : source
  for (const record of records) {
    const r = row(record)
    if (typeof r.type !== "string") { out.malformed++; continue }
    if (typeof r.uuid === "string" && r.uuid) {
      if (seen.has(r.uuid)) continue
      seen.add(r.uuid)
    }
    if (r.type === "system" && r.subtype === "init") {
      out.version = string(r.claude_code_version ?? r.version)
      out.model = string(r.model)
    } else if (r.type === "result") {
      summary = { ...summary, ...r }
    } else if (r.type === "user") {
      for (const b of rows(row(r.message).content)) {
        if (b.type === "tool_result" && typeof b.tool_use_id === "string") results.set(b.tool_use_id, b)
      }
    } else if (r.type === "assistant" || r.type === "stream_event") {
      const event = row(r.event)
      if (r.type === "stream_event" && event.type !== "message_start") {
        if (event.type === "message_stop") active = undefined
        else if (active && event.type === "message_delta") active.counts = { ...active.counts, ...row(event.usage) }
        else if (active && (event.type === "content_block_start" || event.type === "content_block_delta")) {
          fragment(active.stream, event)
        }
        continue
      }

      const m = row(r.message ?? event.message)
      const id = string(m.id) || (r.type === "assistant" && active?.message.id) || string(r.uuid) || `partial-${drafts.size + 1}`
      const draft: Draft = drafts.get(id) ?? {
        message: { id, text: "", calls: [] }, counts: {}, stream: new Map(), tools: [],
      }
      drafts.set(id, draft)
      const msg = draft.message
      msg.model ??= string(m.model)
      const time = r.timestamp ?? m.timestamp
      msg.timestamp ??= number(time) ?? number(Date.parse(string(time) ?? ""))
      msg.durationMs ??= number(r.duration_ms ?? m.duration_ms ?? r.durationMs ?? m.durationMs)
      draft.counts = { ...draft.counts, ...row(m.usage) }
      const content = rows(m.content)
      msg.text = merge(msg.text, string(m.content) ?? content.map(text).join(""))
      const note = string(m.reasoning ?? r.reasoning) || content.map(reasoning).join("")
      if (note) msg.reasoning = merge(msg.reasoning ?? "", note)
      draft.tools.push(...content.filter(b => b.type === "tool_use"))
      if (r.type === "stream_event") active = draft
    }
  }
  out.model ??= string(summary.model)
  const calls = new Map<string, Call>()
  out.messages = [...drafts.values()].map(draft => finish(draft, results, calls, out.model))
  out.model ??= out.messages.find(m => m.model)?.model
  out.status = string(summary.subtype ?? summary.status) ?? (summary.is_error === true ? "error" : undefined)
  out.totalUsd = number(summary.total_cost_usd)
  out.numTurns = number(summary.num_turns)
  out.durationMs = number(summary.duration_ms)
  for (const [model, u] of Object.entries(row(summary.modelUsage))) {
    const reported = usage(row(u), model)
    if (reported) out.models.push(reported)
  }
  if (!out.models.length) {
    const total = usage(row(summary.usage), out.model)
    if (total) out.models.push(total)
  }
  for (const denial of rows(summary.permission_denials)) {
    const id = string(denial.tool_use_id ?? denial.id)
    const tool = string(denial.tool_name ?? denial.tool) || (id && calls.get(id)?.tool)
    if (tool) out.denials.push({ tool, id })
  }
  // Redact after reassembly, including literals split across fragments.
  return scrub(out, redact.toSorted((a, b) => b.length - a.length)) as Transcript
}

function canonical(value: unknown) {
  return JSON.stringify(value, (_, v: unknown) => object(v) ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
}

export function linkCalls(records: Transcript, attempts: readonly Trace[]): Array<{ message: number, call: number, step: number }> {
  const links: Array<{ message: number, call: number, step: number }> = []
  let next = 0
  records.messages.forEach((m, message) => m.calls.forEach(({ tool, id, input, failed }, call) => {
    if (records.denials.some(d => d.id ? d.id === id : d.tool === tool)) return
    const match = /^mcp__terrarium__[^_]+_(.+)_(get|send)$/.exec(tool)
    if (!match || !object(input)) return
    const read = match[2] === "get"
    const operation = match[1] + (read ? ".get" : "")
    const args = canonical(read ? input.key : input.input)
    if (args === undefined) return
    for (let i = next; i < attempts.length; i++) {
      const a = attempts[i]
      if (a.inherited || a.kind !== (read ? "read" : "action") || a.operation !== operation) continue
      // A failed HTTP call with the same arguments as a later success did
      // not cause that success. Use explicit result evidence when available.
      if (failed !== undefined && failed === ["accepted", "duplicate"].includes(a.outcome)) continue
      if (!read && input.commandId !== undefined && a.commandId !== input.commandId &&
        a.commandId!=="seat/"+encodeURIComponent(a.role)+"/"+input.commandId) continue
      if (canonical(a.input) !== args) continue
      links.push({ message, call, step: a.step })
      next = i + 1
      break
    }
  }))
  return links
}
