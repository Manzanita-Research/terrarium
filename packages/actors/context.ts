import { Prompt } from "effect/ai"
import type { Seat } from "../runner/types.ts"
import { adapter } from "../runner/adapter.ts"

export type ContextPolicy = { type: "full" } | { type: "window" | "summarized", tokens: number }
export const Context = {
  full: { type: "full" } as const,
  window: (tokens: number): ContextPolicy => ({ type: "window", tokens }),
  summarized: (tokens: number): ContextPolicy => ({ type: "summarized", tokens }),
}
export const estimate = (input: unknown) => Math.ceil(JSON.stringify(input).length / 4)

/** Evict complete exchanges only. A result is never orphaned from its tool call.
 * The system instructions and the turn being played always survive a soft window. */
export function conversation(policy: ContextPolicy, system: string) {
  if (policy.type !== "full" && (!Number.isSafeInteger(policy.tokens) || policy.tokens <= 0)) {
    throw new RangeError("Context tokens must be a positive integer")
  }
  let turns: Prompt.Message[][] = []
  let summary = ""
  function start(seat: Seat) {
    const setup = [Prompt.makeMessage("system", { content: [system, seat.brief,
      "Use only the available tools. Omit commandId to let the runner assign it. Finish each turn with EndTurn."].filter(Boolean).join("\n") })]
    const current = [...Prompt.make(`Turn ${seat.tick} · ${seat.role} · ${seat.remaining} actions available.`).content]
    let recorded: string | undefined
    if (policy.type !== "full") {
      let size = estimate([setup, current, summary])
      let keep = turns.length
      while (keep > 0 && size + estimate(turns[keep - 1]) <= policy.tokens) {
        size += estimate(turns[--keep])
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
    turns.push(current)
    return {
      summary: recorded,
      prompt: () => Prompt.fromMessages([...history, ...current]),
      append: (reply: Prompt.Prompt) => { current.push(...reply.content) },
    }
  }
  return { start }
}
