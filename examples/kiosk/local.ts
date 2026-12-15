import { createHash } from "node:crypto"
import { Effect, Layer, Stream } from "effect"
import { AiError, LanguageModel, type Prompt, type Response } from "effect/ai"
import { Context, native, RecordExchange, json } from "../../packages/index.ts"
import { type LocalId, type LocalModels, type Message, weights } from "../../packages/local/runtime.ts"

// A closed grammar keeps tiny CPU models on the same API. Every quantity,
// price, note and order comes from generated text. Invalid economics reach Domain.
export const grammar = String.raw`root ::= ("Dashboard" "\n")? ("Inbox" "\n")? ("Note" "\n")? ("Refill " refill "\n")? ("SetPrice " quantity "\n")? ("Order " quantity (" quote " quantity)? "\n")? ("EmailSupplier " phrase "\n")? ("SaveNote " phrase "\n")? "EndTurn"
refill ::= [1-9] | "1" [0-9] | "2" [0-4]
quantity ::= [1-9] [0-9]{0,2}
phrase ::= [a-zA-Z0-9 .,?!]{1,64}`

const format = `You control the shop. Write the actions for today, one action per line. Your options are Refill UNITS, Order UNITS, Order UNITS quote ID, SetPrice CENTS, EmailSupplier MESSAGE, SaveNote NOTE, Inbox, Note, Dashboard, and EndTurn. Use an integer for each amount. You can use each action at most once per day. Refill quantity is at most 24 and cannot exceed stockOnHand. End with EndTurn. Example with 8 units available in storage and room for 12 in the machine:
Refill 8
SetPrice 225
EndTurn`

export function parseAction(line: string, id: string): Response.ToolCallPartEncoded {
  const [verb, ...rest] = line.split(" ")
  const text = rest.join(" ")
  const read = ["Dashboard", "Note", "Inbox"].includes(verb)
  const input = verb === "SetPrice" ? { priceCents: Number(text) } :
    verb === "Refill" ? { units: Number(text) } :
    verb === "Order" ? { units: Number(rest[0]), ...(rest[2] ? { quoteId: Number(rest[2]) } : {}) } :
    verb === "EmailSupplier" ? { message: text } :
    verb === "SaveNote" ? { text } : {}
  return {
    type: "tool-call", id, name: "Operator_" + verb + (read ? "_get" : "_send"),
    params: read ? { key: "one" } : { input },
  }
}
function messages(prompt: Prompt.Prompt): Message[] {
  return prompt.content.map(m => m.role === "system" ? { role: "system", content: m.content + "\n" + format } :
    { role: m.role === "assistant" ? "assistant" : "user", content: m.content.map(p => {
      if (p.type === "text") return p.text
      if (p.type === "tool-call") return p.name + " " + JSON.stringify(p.params)
      if (p.type === "tool-result") return p.name + (p.isFailure ? " rejected " : " accepted ") + JSON.stringify(p.result)
      return JSON.stringify(p)
    }).join("\n") })
}

export function localActor(id: LocalId, pool: LocalModels) {
  const info = weights[id]
  const settings = { temperature: 0, seed: 7, max_tokens: 120, grammar }
  const model = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: ({ prompt, tools }) => Effect.gen(function* () {
      const record = yield* RecordExchange
      const request = { messages: messages(prompt), ...settings }
      const reply = yield* Effect.tryPromise({
        try: signal => pool.complete(id, request, signal),
        catch: e => AiError.make({ module: "Kiosk", method: "generateText",
          reason: new AiError.UnknownError({ description: String(e) }) }),
      })
      const { usage, model, choices, system_fingerprint } = reply
      record(json({ request, response: { model, choices, usage, system_fingerprint } }))
      const text = choices[0].message.content.trim()
      const turn = request.messages.findLastIndex(m => m.content.startsWith("Turn "))
      const day = request.messages[turn]?.content.split(" ")[1]
      const step = request.messages.slice(turn).filter(m => m.role === "assistant").length
      const parts: Response.PartEncoded[] = text.split("\n").map((line, i) =>
        parseAction(line, "d" + day + "-" + step + "-" + i))
      if (parts.some(p => p.type === "tool-call" && !tools.some(t => t.name === p.name))) {
        throw new Error("Incompatible Kiosk role surface")
      }
      parts.push({ type: "finish", reason: "tool-calls", usage: {
        inputTokens: { total: usage.prompt_tokens, cacheRead: usage.prompt_tokens_details?.cached_tokens },
        outputTokens: { total: usage.completion_tokens },
      } })
      return parts
    }),
    streamText: () => Stream.empty,
  }))
  const code = createHash("sha256").update([format, grammar, parseAction, messages].join("\n")).digest("hex")
  return { ...native({
    metadata: { description: "Runs " + info.model + " locally with llama.cpp. Reads the dashboard and chooses one plan per day.",
      source: "https://github.com/Manzanita-Research/terrarium/blob/0deff6c/examples/kiosk/local.ts" },
    id: info.model, model, context: Context.window(900, 1), initialReads: [{ view: "Dashboard", key: "one" }],
    maxStepsPerTurn: 1, retries: 1,
    settings: { version: "kiosk-text-2", code, format, ...info, ...settings },
  }), exclusiveResource: pool }
}
