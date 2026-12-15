import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { createReadStream } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { weights } from "./catalog.ts"
export { weights } from "./catalog.ts"
export type LocalId = keyof typeof weights
export interface Completion {
  choices: { message: { content: string }, finish_reason: string }[]
  usage: { prompt_tokens: number, completion_tokens: number, prompt_tokens_details?: { cached_tokens: number } }
  model: string
  system_fingerprint: string
}
export interface Message { role: "system" | "user" | "assistant", content: string }
export interface Request {
  messages: Message[]
  grammar?: string
  temperature: number
  max_tokens: number
  seed: number
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const address = listener.address()
  listener.close()
  await once(listener, "close")
  if (!address || typeof address === "string") throw new Error("Could not allocate local port")
  return address.port
}

/** One CPU worker, even during a concurrent sweep. Inference never uses a remote fallback. */
export class LocalModels {
  private child?: ChildProcess
  private active?: LocalId
  private direct = false
  private port?: number
  private queue = Promise.resolve()
  private verified = new Set<string>()
  private closed = false
  constructor(readonly dir = ".models") {}

  private async stop() {
    const proc = this.child
    this.child = undefined
    this.active = undefined
    if (!proc?.pid || proc.exitCode !== null || proc.signalCode) return
    const done = once(proc, "exit")
    const timeout = setTimeout(() => proc.kill("SIGKILL"), 3000)
    proc.kill("SIGTERM")
    try { await done } finally { clearTimeout(timeout) }
  }

  async close() {
    this.closed = true
    await this.queue
    await this.stop()
  }

  private async ensure(id: LocalId, signal: AbortSignal, direct = false) {
    if (this.child && this.active === id && this.direct === direct && this.child.exitCode === null && !this.child.signalCode) return
    await this.stop()
    const model = join(this.dir, id + ".gguf")
    if (!this.verified.has(model)) {
      const hash = createHash("sha256")
      for await (const b of createReadStream(model)) hash.update(b)
      if (hash.digest("hex") !== weights[id].sha256) throw new Error("Unexpected weights for " + id)
      this.verified.add(model)
    }
    this.port = await freePort()
    const exe = process.env.TERRARIUM_LLAMA_SERVER ?? join(this.dir, "llama-b13331/llama-server")
    const proc = this.child = spawn(exe, [
      "--host", "127.0.0.1", "--port", String(this.port), "--alias", weights[id].model, "-m", model,
      "--device", "none", "--no-kv-offload", "--no-op-offload", "--fit", "off", "-ngl", "0", "-t", "2",
      "-tb", "2", "-c", direct ? "16384" : "4096",
      ...direct ? ["--jinja","--seed","7","--temp","0","-n","240"] : [], "--parallel", "1", "--no-webui", "--no-warmup",
    ], { stdio: "ignore", env: { PATH: process.env.PATH } })
    await once(proc, "spawn")
    for (let n = 0; n < 500; n++) {
      signal.throwIfAborted()
      if (proc.exitCode !== null || proc.signalCode) throw new Error("llama-server stopped during startup")
      const ok = await fetch(this.url("/health"), { signal, redirect: "error" }).then(async r => {
        await r.body?.cancel()
        return r.ok
      }, () => false)
      if (ok) { this.active = id; this.direct = direct; return }
      await delay(60, undefined, { signal })
    }
    throw new Error("llama-server startup timed out")
  }
  private url(path: string) { return "http://127.0.0.1:" + this.port + path }

  /** Reserve a dedicated pool for a local Messages client until close(). */
  async messages(id: LocalId, signal: AbortSignal) {
    if (this.closed) throw new Error("Local inference worker closed")
    await this.ensure(id,signal,true)
    return this.url("")
  }

  complete(id: LocalId, request: Request, signal: AbortSignal): Promise<Completion> {
    const pending = this.queue.then(async () => {
      if (this.closed) throw new Error("Local inference worker closed")
      signal.throwIfAborted()
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
      await this.ensure(id, bounded)
      const model = weights[id].model
      const r = await fetch(this.url("/v1/chat/completions"), {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: bounded, redirect: "error",
        body: JSON.stringify({ model, ...request }),
      })
      if (!r.ok) throw new Error("llama-server returned HTTP " + r.status)
      const response = await r.json() as Completion
      if (response.model !== model || response.choices.length !== 1 || !response.usage ||
          typeof response.choices[0].message.content !== "string") throw new Error("Unexpected local model reply")
      return response
    })
    this.queue = pending.then(() => {}, () => {})
    return pending
  }
}
