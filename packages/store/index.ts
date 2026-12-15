import { createHash, randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import { join, resolve } from "node:path"
import type { Bundle, ResponseCache } from "../runner/types.ts"
import { check, metadata, schema, Unsupported, validate } from "./validate.ts"

export interface Entry {
  id: string
  status: "ready" | "incomplete" | "unsupported" | "corrupt"
  episode?: Bundle["episode"]
  error?: string
}

const safe = (id: string) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(id)
const marker = (root: string, id: string) => join(root, `.running-${id}.json`)
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const snapshot = (i: number) => `snapshots/${i}.json`
const journals = ["inputs", "events", "trace"] as const

async function stat(path: string) {
  try {
    return await fs.lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

async function directory(path: string) {
  const info = await stat(resolve(path))
  if (!info) return false
  check(info.isDirectory(), "Expected a directory, refusing links: " + path)
  return true
}

async function file(path: string) {
  check((await stat(path))?.isFile(), "Missing or unsafe file: " + path)
  const handle = await fs.open(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

const decode = (data: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(data)

function parse(text: string | Buffer, name: string) {
  try {
    return JSON.parse(typeof text === "string" ? text : decode(text))
  } catch {
    throw new Error("Malformed JSON in " + name)
  }
}

async function load(dir: string, id: string) {
  const manifest = parse(await file(join(dir, "manifest.json")), "manifest.json")
  schema(manifest?.schema)
  const { generation, sha256 } = manifest
  check(manifest.id === id && typeof generation === "string" && /^[a-f0-9-]{36}$/.test(generation) &&
    sha256 && typeof sha256 === "object" && !Array.isArray(sha256), "Invalid manifest")
  // Derive every path locally, including snapshot numbers. Never open manifest keys.
  async function read(name: string) {
    const data = await file(join(dir, name))
    const value = name.endsWith(".json") ? parse(data, name) : decode(data)
    if (name === "episode.json") schema(value?.schema)
    check(digest(data) === sha256[name], "Digest mismatch: " + name)
    return value
  }
  const episode = await read("episode.json")
  metadata(episode, id)
  async function rows(name: string) {
    const text: string = await read(name)
    check(!text || text.endsWith("\n"), "Truncated " + name)
    return text.split("\n").slice(0, -1).map((line, i) => parse(line, name + ":" + (i + 1)))
  }
  check(await directory(join(dir, "snapshots")), "Missing snapshots directory")
  const n = (await fs.readdir(join(dir, "snapshots"))).length
  check(Object.keys(sha256).length === n + journals.length + 2, "Invalid manifest or snapshot count")
  const snapshots = []
  for (let i = 0; i < n; i++) snapshots.push(await read(snapshot(i)))
  const bundle: Bundle = {
    episode, snapshots, scores: await read("scores.json"),
    inputs: await rows("inputs.ndjson"), events: await rows("events.ndjson"), trace: await rows("trace.ndjson"),
  }
  validate(bundle)
  return { bundle, generation }
}

async function inspect(root: string, id: string) {
  const dir = join(root, id)
  if (await directory(dir)) return load(dir, id)
  const path = marker(root, id)
  if (await stat(path)) {
    const episode: Bundle["episode"] = parse(await file(path), path)
    metadata(episode, id)
    return { episode }
  }
  throw new Error("Bundle not found: " + id)
}

export async function readBundle(root: string, id: string): Promise<Bundle> {
  check(safe(id), "Unsafe bundle id")
  check(await directory(root), "Bundle not found: " + id)
  const found = await inspect(root, id)
  check("bundle" in found, "Incomplete bundle " + id)
  return found.bundle
}

export function listBundles(root: string): Promise<readonly Entry[]> {
  return scanBundles(root, entry => entry)
}

/** Decode each committed bundle once. Keep only the caller's summary between reads. */
export async function scanBundles<A>(root: string, select: (entry: Entry, bundle?: Bundle) => A): Promise<A[]> {
  if (!await directory(root)) return []
  const ids = new Set<string>()
  for (const item of await fs.readdir(root, { withFileTypes: true })) {
    const id = /^\.running-(.+)\.json$/.exec(item.name)?.[1]
    if (id && safe(id)) ids.add(id)
    else if (!item.isFile() && safe(item.name)) ids.add(item.name)
  }
  const entries: A[] = []
  for (const id of [...ids].sort()) {
    let found: Awaited<ReturnType<typeof inspect>>
    try {
      // Publication or retry can move a directory or marker during a dashboard scan.
      found = await inspect(root, id).catch(() => inspect(root, id))
    } catch (error) {
      entries.push(select({ id, status: error instanceof Unsupported ? "unsupported" : "corrupt",
        error: error instanceof Error ? error.message : String(error) }))
      continue
    }
    if ("bundle" in found) entries.push(select({ id, status: "ready", episode: found.bundle.episode }, found.bundle))
    else entries.push(select({ id, status: "incomplete", episode: found.episode }))
  }
  return entries
}

function json(value: unknown) {
  return JSON.stringify(value, (_, v) => {
    check(typeof v !== "number" || Number.isFinite(v), "Non-finite number in bundle")
    return v
  }) + "\n"
}

export async function markRunning(root: string, episode: Bundle["episode"]): Promise<void> {
  const { id } = episode
  check(safe(id), "Unsafe bundle id")
  metadata(episode, id)
  if (!await directory(root)) await fs.mkdir(root, { recursive: true })
  const dir = join(root, id)
  const old = await directory(dir) ? await load(dir, id) : undefined
  if (old) {
    const { status } = old.bundle.episode
    check(status === "failed" || status === "abandoned", "Bundle already committed: " + id)
  }
  const path = marker(root, id)
  const info = await stat(path)
  if (info) metadata(parse(await file(path), path), id)
  const temp = join(root, ".tmp-" + randomUUID())
  await fs.writeFile(temp, json(episode), { flag: "wx" })
  await fs.rename(temp, path)
  // Keep this generation's nonempty destination. A stale writer cannot move
  // a newer commit over it even if both writers read the same failed run.
  if (old) await fs.rename(dir, join(root, ".history-" + old.generation))
}

export async function saveBundle(root: string, bundle: Bundle): Promise<void> {
  const { episode, snapshots, scores } = bundle
  const { id } = episode
  await markRunning(root, episode)
  const stage = await fs.mkdtemp(join(root, ".stage-"))
  try {
    const sha256: Record<string, string> = {}
    async function write(name: string, text: string) {
      await fs.writeFile(join(stage, name), text, { flag: "wx" })
      sha256[name] = digest(text)
    }
    await write("episode.json", json(episode))
    for (const key of journals) await write(key + ".ndjson", bundle[key].map(json).join(""))
    await fs.mkdir(join(stage, "snapshots"))
    for (const [i, row] of snapshots.entries()) await write(snapshot(i), json(row))
    await write("scores.json", json(scores))
    await fs.writeFile(join(stage, "manifest.json"), json({ schema: 1, id, generation: randomUUID(), sha256 }), { flag: "wx" })
    await load(stage, id)
    await fs.rename(stage, join(root, id))
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true })
    throw error
  }
  // A committed directory always wins. Cleanup failure can't undo publication.
  await fs.unlink(marker(root, id)).catch(() => {})
}

/** Hold decoded responses before dispatch, while a cell has no committed
 * directory. Recovery validates the exact request again in the native loop. */
export function responseCache(root: string, id: string): ResponseCache & { clear(): Promise<void> } {
  check(safe(id), "Unsafe cell id")
  const dir = join(root, ".responses-" + id)
  const filename = (tick: number, step: number) => {
    check(count(tick) && count(step), "Invalid response position")
    return join(dir, tick + "-" + step + ".json")
  }
  function count(n: number) { return Number.isSafeInteger(n) && n >= 0 }
  return {
    async read(tick, step) {
      const path = filename(tick, step)
      if (!await directory(dir) || !await stat(path)) return
      const { cell, sha256, value } = parse(await file(path), "recovery response")
      check(cell === id && value?.tick === tick && Array.isArray(value.output) &&
        digest(json(value)) === sha256, "Damaged model recovery record")
      return value
    },
    async write(tick, step, value) {
      const path = filename(tick, step)
      if (!await directory(dir)) await fs.mkdir(dir, { mode: 0o700 })
      const temp = join(dir, ".write-" + randomUUID())
      await fs.writeFile(temp, json({ cell: id, sha256: digest(json(value)), value }), { flag: "wx", mode: 0o600 })
      await fs.rename(temp, path)
    },
    async clear() {
      if (!await directory(dir)) return
      for (const item of await fs.readdir(dir)) {
        if (/^(?:[0-9]+-[0-9]+\.json|\.write-[0-9a-f-]+)$/.test(item)) await fs.unlink(join(dir, item))
      }
      await fs.rmdir(dir)
    },
  }
}
