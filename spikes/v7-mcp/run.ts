import assert from "node:assert/strict"
import { createServer } from "node:http"
import * as DomainAi from "@alchemy.run/domain/Ai"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Effect, Layer } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { auditedBank, Role, type Attempt } from "../v1-middleware/role.ts"

const log: Attempt[] = []
const mcp = DomainAi.toMcp(Role, { expose: ["Post", "Balance.get"] }).pipe(
  Layer.provide(McpServer.layerHttp({
    path: "/mcp", name: "bank", version: "1.0.0", protocols: [McpProtocol.v2025_11_25],
  })),
  Layer.provide(auditedBank(log)),
)
const local = HttpRouter.serve(mcp, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layer(() => createServer(), { host: "127.0.0.1", port: 0 })),
)

async function exercise(address: string) {
  const client = new Client({ name: "generic", version: "1.0.0" })
  let seat = "write-test"
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", address), {
    fetch(url, init) {
      const headers = new Headers(init?.headers)
      headers.set("x-seat", seat)
      return fetch(url, { ...init, headers })
    },
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    console.log("protocol", transport.protocolVersion)
    console.log(JSON.stringify(tools.map(t => ({ name: t.name, annotations: t.annotations,
      params: Object.keys(t.inputSchema.properties ?? {}) })), null, 2))
    const send = tools.find(t => t.name === "Role_Post_send")
    const get = tools.find(t => t.name === "Role_Balance_get")
    assert.ok(send && get && tools.length === 2)
    const write = await client.callTool({ name: send.name, arguments: {
      commandId: "m1", input: { id: "a", cents: 17 }, consistency: "strong",
    } })
    seat = "read-test"
    const read = await client.callTool({ name: get.name, arguments: { key: "a" } })
    console.log(JSON.stringify({ write, read, middleware: log }, null, 2))
    assert.equal(transport.protocolVersion, "2025-11-25")
    assert.equal(send.annotations?.destructiveHint, true)
    assert.equal(send.annotations?.readOnlyHint, false)
    assert.equal(get.annotations?.destructiveHint, false)
    assert.equal(get.annotations?.readOnlyHint, true)
    assert.ok(!write.isError && !read.isError)
    assert.partialDeepStrictEqual(write.structuredContent, { reply: { balance: 17 } })
    assert.deepEqual(read.structuredContent, { value: { cents: 17 } })
    assert.deepEqual(log.map(a => a.seat), ["write-test", "read-test"])
  } finally {
    await client.close()
  }
}

await HttpServer.addressFormattedWith(address => Effect.promise(() => exercise(address)))
  .pipe(Effect.provide(local), Effect.timeout("20 seconds"), Effect.runPromise)
