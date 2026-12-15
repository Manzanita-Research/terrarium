import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { readFile } from "node:fs/promises"
import { once } from "node:events"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"
import { readBundle } from "../store/index.ts"
import { loadProject } from "../cli/project.ts"
import { inventory } from "./summary.ts"

const index = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Terrarium</title><link rel="icon" href="./leaf.svg" type="image/svg+xml">
<link rel="stylesheet" href="./dashboard.css"><script type="module" src="./dashboard.js"></script>
</head><body><div id="app"><p class="loader" role="status">Reading local runs…</p></div></body></html>`

async function assets(demo:boolean) {
  const js = await build({
    stdin: { resolveDir: import.meta.dirname, loader: "ts",
      contents: (demo ? 'import "../../examples/display.ts";' : '') + 'import "./app.ts";' }, bundle: true, format: "esm", write: false,
    target: "es2023", platform: "browser", minify: true, logLevel: "silent",
  })
  const files = new Map<string, [string, Buffer]>()
  const add = (name: string, type: string, body: Uint8Array | string) => files.set("/" + name, [type, Buffer.from(body)])
  add("", "text/html", index)
  add("dashboard.js", "text/javascript", js.outputFiles[0].contents)
  add("dashboard.css", "text/css", await readFile(new URL("style.css", import.meta.url)))
  add("leaf.svg", "image/svg+xml", await readFile(new URL("leaf.svg", import.meta.url)))
  for (const face of ["dm-sans", "jetbrains-mono", "newsreader"]) {
    const font = import.meta.resolve(`@fontsource-variable/${face}/files/${face}-latin-wght-normal.woff2`)
    add(face + ".woff2", "font/woff2", await readFile(new URL(font)))
  }
  return files
}

function send(res: ServerResponse, status: number, type: string, data: Buffer | string) {
  const compression = data.length > 8192 && !type.startsWith("font/") && res.req.headers["accept-encoding"]?.includes("gzip")
  if (compression) res.setHeader("Content-Encoding", "gzip")
  res.writeHead(status, { "Content-Type": type + (type.startsWith("text/") ? "; charset=utf-8" : ""),
    "Vary": "Accept-Encoding", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'",
    "Cache-Control": "no-store" })
  res.end(compression ? gzipSync(data, { level: 2 }) : data)
}

async function request(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("Expected a JSON request")
  let body = ""
  req.setEncoding("utf8")
  for await (const chunk of req) {
    body += chunk
    if (body.length > 2048) throw new Error("Request too large")
  }
  const data = JSON.parse(body)
  if (!data || typeof data !== "object" || Object.keys(data).some(k=>!["id","actor","tick","supplier","reseed"].includes(k)) ||
      typeof data.id !== "string" || typeof data.actor !== "string" || !Number.isSafeInteger(data.tick) ||
      ("supplier" in data && typeof data.supplier !== "string") || ("reseed" in data && !Number.isSafeInteger(data.reseed))) {
    throw new Error("Invalid fork options")
  }
  return data as import("../cli/choices.ts").Choice
}

export async function dashboard(root: string, port = 0, models?: string, options: { project?: string, demo?: boolean } = {}) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new RangeError("Invalid port")
  const { project: projectPath, demo = false } = options
  if (projectPath !== undefined && demo) throw Error("Choose --project or --demo")
  const project = demo ? await loadProject() : projectPath === undefined ? undefined : await loadProject(projectPath)
  const files = await assets(demo)
  let scan: ReturnType<typeof inventory> | undefined
  let active: AbortController | undefined
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost")
      if (req.method === "POST" && url.pathname === "/api/fork") {
        const origin = req.headers.origin
        const host = req.headers.host
        const localPort = req.socket.localPort
        if (!host || !["127.0.0.1:"+localPort, "localhost:"+localPort].includes(host) || origin !== "http://"+host) {
          return send(res, 403, "text/plain", "Open the dashboard to create a fork")
        }
        if (!project) return send(res, 403, "text/plain", "Read-only dashboard")
        if (active) return send(res, 409, "text/plain", "A fork is already running")
        const abort = active = new AbortController()
        res.once("close", () => { if (!res.writableEnded) abort.abort() })
        try {
          const choice = await request(req)
          // Only a matching server-side registration can create an actor.
          const { forkFile } = await import("../cli/fork.ts")
          const { LocalModels } = await import("../local/runtime.ts")
          const pool = new LocalModels(models)
          try {
            const result = await forkFile(root, pool, choice, abort.signal, project)
            return send(res, 201, "application/json", JSON.stringify(result))
          } finally { await pool.close() }
        } catch (e) {
          if (!res.destroyed) send(res, 400, "text/plain", e instanceof Error ? e.message.slice(0,400) : "Unable to fork")
          return
        } finally { active = undefined }
      }
      if (req.method !== "GET") return send(res, 405, "text/plain", "Method unavailable")
      const file = files.get(url.pathname)
      if (file) return send(res, 200, file[0], file[1])
      if (url.pathname === "/api/runs") {
        scan ??= inventory(root, project).finally(() => { scan = undefined })
        return send(res, 200, "application/json", JSON.stringify(await scan))
      }
      const match = /^\/api\/runs\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,199})$/.exec(url.pathname)
      if (match) {
        const bundle = await readBundle(root, match[1]).catch(() => null)
        if (bundle) return send(res, 200, "application/json", JSON.stringify(bundle))
      }
      return send(res, 404, "application/json", '{"error":"Record unavailable"}')
    } catch {
      return send(res, 500, "application/json", '{"error":"Could not read the runs directory"}')
    }
  })
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing dashboard address")
  return { url: "http://127.0.0.1:" + address.port, close: () => new Promise<void>((resolve, reject) => {
    active?.abort()
    server.close(error => error ? reject(error) : resolve())
    server.closeIdleConnections()
  }) }
}

export async function main(args: string[], signal: AbortSignal) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    project: { type:"string" }, demo: { type:"boolean" }, root: { type: "string" }, models: { type: "string" }, port: { type: "string" }, help: { type: "boolean" },
  } })
  if (values.help || positionals.length !== 1) return console.log("terrarium dash [--root runs] [--port 4618] [--models DIR] [--project FILE | --demo]")
  const app = await dashboard(values.root ?? "runs", Number(values.port ?? "4618"), values.models, values)
  console.log("Terrarium · " + app.url)
  if (!signal.aborted) await once(signal, "abort")
  await app.close()
}
