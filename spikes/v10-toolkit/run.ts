import assert from "node:assert/strict"
import * as DomainAi from "@alchemy.run/domain/Ai"
import { Effect, Layer, ManagedRuntime, Predicate, Stream } from "effect"
import { LanguageModel } from "effect/ai"
import { Role, auditedBank, type Attempt } from "../v1-middleware/role.ts"

const oldPath = "effect/unstable/ai"
await assert.rejects(import(oldPath), { code: "ERR_MODULE_NOT_FOUND" })
console.log("effect/ai loaded, effect/unstable/ai ERR_MODULE_NOT_FOUND")
const expose: DomainAi.Exposable<typeof Role>[] = []
for (const entry of Role.serves) {
  if (entry.kind === "Command") expose.push(entry.tag)
  if (entry.kind === "View") expose.push(`${entry.viewName}.get`)
}
assert.deepEqual(Object.keys(DomainAi.toToolkit(Role).toolkit.tools), [])
const { toolkit, layer } = DomainAi.toToolkit(Role, { expose })
const log: Attempt[] = []
const calls = [
  { name: "Role_Post_send", params: { commandId: "p", input: { id: "a", cents: 17 }, consistency: "strong" } },
  { name: "Role_Balance_get", params: { key: "a" } },
  { name: "Role_Post_send", params: { commandId: "q", input: { id: "a", cents: -18 } } },
]
let index = 0
const mock = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: ({ tools }) => Effect.sync(() => {
    const names = tools.map(t => t.name)
    assert.deepEqual(names.toSorted(), ["Role_Balance_get", "Role_Post_send"])
    assert.ok(index < calls.length)
    return [{ type: "tool-call" as const, id: String(index + 1), ...calls[index++] }]
  }),
  streamText: () => Stream.empty,
}))

const program = Effect.gen(function* () {
  console.log({ expose, tools: Object.keys(toolkit.tools) })
  const results = []
  for (const prompt of ["deposit", "read", "overdraw"]) {
    const response = yield* LanguageModel.generateText({ prompt, toolkit })
    assert.equal(response.toolResults.length, 1)
    const [{ name, isFailure, result }] = response.toolResults
    results.push({ name, isFailure, result })
  }
  console.log(JSON.stringify(results, null, 2))
  assert.partialDeepStrictEqual(results[0].result, { reply: { balance: 17 } })
  assert.deepEqual(results[1].result, { value: { cents: 17 } })
  assert.equal(results[2].isFailure, true)
  assert.ok(Predicate.isTagged(results[2].result, "InsufficientFunds"))
  assert.deepEqual(log.map(x => x.outcome), ["accepted", "accepted", "InsufficientFunds"])
})
// DomainAi returns a dynamic Toolkit<Record<string, Tool.Any>>. Build its real handlers once.
const runtime = ManagedRuntime.make(Layer.merge(mock, layer.pipe(Layer.provide(auditedBank(log)))))
try {
  await runtime.runPromise(program)
} finally {
  await runtime.dispose()
}
