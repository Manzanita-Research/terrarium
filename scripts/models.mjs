// Explicit, optional local inference setup. No cloud account or API tokens.
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { access, mkdir, rename } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pipeline } from "node:stream/promises"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

export const artifacts = {
  qwen: {
    file: "qwen.gguf", sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf",
  },
  smol: {
    file: "smol.gguf", sha256: "2fa3f013dcdd7b99f9b237717fa0b12d75bbb89984cc1274be1471a465bac9c2",
    url: "https://huggingface.co/bartowski/SmolLM2-360M-Instruct-GGUF/resolve/7be6f65f1db715fe5dc5a4634c0d459b4eed42ec/SmolLM2-360M-Instruct-Q4_K_M.gguf",
  },
}
const mac = {
  file: "runtime.tar.gz", sha256: "70f1232461e26b002b1fe414e355fb4e5da89aac935632df3f035c683294881b",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b13331/llama-b13331-bin-macos-arm64.tar.gz",
}
async function verify(path, hash) {
  const dig = createHash("sha256")
  for await (const chunk of createReadStream(path)) dig.update(chunk)
  if (dig.digest("hex") !== hash) throw new Error("Digest mismatch for " + path)
}

async function download(dir, task) {
  const path = join(dir, task.file)
  if (await access(path).then(() => true, () => false)) return verify(path, task.sha256)
  console.log("Downloading " + task.file)
  const r = await fetch(task.url)
  if (!r.ok || !r.body) throw new Error(task.file + " failed, HTTP " + r.status)
  const staged = path + "." + process.pid + ".partial"
  await pipeline(r.body, createWriteStream(staged, { flags: "wx" }))
  await verify(staged, task.sha256)
  await rename(staged, path)
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? ".models")
  await mkdir(dir, { recursive: true })
  for (const task of Object.values(artifacts)) await download(dir, task)
  if (process.platform === "darwin" && process.arch === "arm64") {
    await download(dir, mac)
    const runtime = join(dir, "llama-b13331/llama-server")
    if (!await access(runtime).then(() => true, () => false)) {
      execFileSync("tar", ["-xzf", join(dir, mac.file), "-C", dir])
    }
    console.log("CPU runtime ready at " + runtime)
  } else console.log("Supply a local llama-server build with TERRARIUM_LLAMA_SERVER.")
  console.log("Verified both weights in " + dir)
}
