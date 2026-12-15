import { Prompt } from "effect/ai"
import type { Seat } from "../runner/types.ts"
import { adapter } from "../runner/adapter.ts"

export type ContextPolicy = { type: "full" } | { type: "window" | "summarized", tokens: number, retain?: number }
export const Context = {
  full: { type: "full" } as const,
  window: (tokens: number, retain = 0): ContextPolicy => ({ type: "window", tokens, retain }),
  summarized: (tokens: number): ContextPolicy => ({ type: "summarized", tokens, retain: 0 }),
}
export const estimate = (input: unknown) => Math.ceil(JSON.stringify(input).length / 4)

function messageSize(messages: readonly Prompt.Message[]) {
  let n = 0
  for (const msg of messages) {
    n += 4
    if (msg.role === "system") n += Math.ceil(msg.content.length / 4)
    else for (const part of msg.content) {
      if (part.type === "text" || part.type === "reasoning") n += Math.ceil(part.text.length / 4)
      else if (part.type === "tool-call") n += estimate([part.name, part.params])
      else if (part.type === "tool-result") n += estimate([part.name, part.result])
      else n += estimate(part)
    }
  }
  return n
}

/** Evict complete exchanges only. A result is never orphaned from its tool call.
 * The system instructions and the turn being played always survive a soft window. */
export function conversation(policy: ContextPolicy, system: string) {
  if (policy.type !== "full" && (!Number.isSafeInteger(policy.tokens) || policy.tokens <= 0)) {
    throw new RangeError("Context tokens must be a positive integer")
  }
  if (policy.type !== "full" && policy.retain !== undefined &&
      (!Number.isSafeInteger(policy.retain) || policy.retain < 0)) throw new RangeError("Invalid retained turn count")
  const turns: Prompt.Message[][] = []
  let summary = ""
  function start(seat: Seat, reads: Prompt.Message[] = []) {
    const setup = [Prompt.makeMessage("system", { content: [system, seat.brief,
      "Use only the available tools. Omit commandId to let the runner assign it. Finish each turn with EndTurn."].filter(Boolean).join("\n") })]
    const available = policy.type === "window" && policy.retain === undefined ? seat.remaining + reads.length : seat.remaining
    const current = [...Prompt.make(`Turn ${seat.tick} · ${seat.role} · ${available} actions available.`).content]
    let recorded: string | undefined
    if (policy.type !== "full") {
      // Schema-1 pilot recordings lack retain. Preserve their historical window
      // for exact playback while new runs count message content and initial reads.
      const old = policy.retain === undefined
      const weight = old ? estimate : messageSize
      let size = old ? estimate([setup, current, summary]) :
        messageSize([...setup, ...current, ...reads]) + Math.ceil(summary.length / 4)
      let keep = turns.length
      while (keep > 0) {
        const cost = weight(turns[keep - 1])
        if (turns.length - keep >= (policy.retain ?? 0) && size + cost > policy.tokens) break
        size += cost
        keep--
      }
      const evicted = turns.splice(0, keep)
      if (policy.type === "summarized" && evicted.length) {
        const log = adapter(seat)
        const row = log.begin("summary", "extractive-v1", { previous: summary, messages: evicted.flat() })
        const lines = [summary]
        for (const msg of evicted.flat()) {
          if (msg.role === "system") continue
          for (const part of msg.content) {
            if (part.type === "text") lines.push(part.text)
            if (part.type === "tool-result") lines.push(part.name + (part.isFailure ? " failed " : " ") + JSON.stringify(part.result))
          }
        }
        // A deterministic extract of public observations, bounded to a quarter of the window.
        summary = lines.filter(Boolean).join("\n").slice(-policy.tokens)
        recorded = summary
        log.finish(row, "accepted", summary)
      }
    }
    const history = [...setup, ...summary ? Prompt.make("Notes from earlier turns\n" + summary).content : [], ...turns.flat()]
    current.push(...reads)
    turns.push(current)
    return {
      summary: recorded,
      prompt: () => Prompt.fromMessages([...history, ...current]),
      append: (reply: Prompt.Prompt) => { current.push(...reply.content) },
    }
  }
  return { start }
}
