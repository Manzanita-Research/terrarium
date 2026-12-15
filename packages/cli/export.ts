import { randomUUID } from "node:crypto"
import { constants, link, lstat, mkdir, open, realpath, unlink, writeFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"
import { readBundle } from "../store/index.ts"
import { ndjson, roles } from "../trajectory/index.ts"

// Publish only fully encoded files. Concurrent identical exports are safe,
// and a different recording with the same name never overwrites a result.
async function publish(dir: string, role: string, data: string) {
  const path = join(dir, encodeURIComponent(role) + ".ndjson")
  const temp = join(dir, "." + randomUUID())
  await writeFile(temp, data, {flag: "wx", mode: 0o600})
  try {
    await link(temp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    if (!(await lstat(path)).isFile()) throw Error("Expected a regular file at " + path)
    const prior = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      if (await prior.readFile("utf8") !== data) throw Error("Conflicting trajectory at " + path)
    } finally {
      await prior.close()
    }
  } finally {
    await unlink(temp)
  }
  return path
}

export async function exportBundle(root: string, id: string, role?: string, out?: string) {
  const bundle = await readBundle(root, id)
  const available = roles(bundle)
  if (role !== undefined && !available.includes(role)) throw Error("Choose a role from " + available.join(", "))
  const selected = role === undefined ? available : [role]
  if (!out) {
    if (selected.length !== 1) throw Error("Select --role for one seat or --out DIR for separate files")
    return ndjson(bundle, selected[0])
  }
  const store = await realpath(root)
  const inside = (p: string) => p === store || p.startsWith(store + sep)
  if (inside(resolve(out))) throw Error("Choose an output directory outside the bundle store")
  await mkdir(out, {recursive:true, mode:0o700})
  if (inside(await realpath(out))) throw Error("Output path leads into the bundle store")
  const dir = join(out, id)
  await mkdir(dir, {recursive:true, mode:0o700})
  if (!(await lstat(dir)).isDirectory()) throw Error("Expected a directory at " + dir)
  const files = []
  for (const seat of selected) {
    files.push({role:seat, path:await publish(dir, seat, ndjson(bundle, seat))})
  }
  return JSON.stringify({id, files}, null, 2) + "\n"
}
