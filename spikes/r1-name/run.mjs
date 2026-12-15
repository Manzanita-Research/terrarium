import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"

const registry = "https://registry.npmjs.org"
const originalPackages = ["core", "actors", "runner", "testing", "dashboard"].map(x => "@terrarium/" + x)
for (const name of ["terrarium", "@terrarium", ...originalPackages, "@manzanita/terrarium"]) {
  const result = spawnSync("npm", ["view", name, "name", "version", "--json", "--prefer-online"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH, npm_config_cache: tmpdir() + "/terrarium-npm-view",
      npm_config_userconfig: "/dev/null", npm_config_registry: registry, npm_config_fetch_retries: "1"
    }
  })
  if (result.error) throw result.error
  const reply = JSON.parse(result.stdout)
  console.log("npm view", name, "=>", reply.error?.code ?? reply.version)
  if (result.status && !["EINVALIDTAGNAME", "E404"].includes(reply.error?.code)) process.exitCode = 1
}
const search = await fetch(registry + "/-/v1/search?text=scope%3Aterrarium&size=250")
if (!search.ok) throw new Error("search " + search.status)
console.log("public search scope:terrarium =>", (await search.json()).total)
for (const path of ["~terrarium", "org/terrarium"]) {
  const response = await fetch("https://www.npmjs.com/" + path)
  console.log(response.url, response.status, (await response.text()).match(/<title>(.*?)<\/title>/i)?.[1])
}
