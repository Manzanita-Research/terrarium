/** Run against a caller-owned bb local browser session. No inference or account access. */
import { execFile } from "node:child_process"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { promisify } from "node:util"
import { mixedCases } from "./mixed.ts"
import { dashboard } from "../../packages/dashboard/server.ts"

const execute = promisify(execFile)
const [session,host] = process.argv.slice(2)
if (!session || !host) throw Error("Supply a bb browser session ID and its host ID")
const suites = ["dashboard","mixed","fork","harness","pager","helpdesk","dialogue","uneven","desk","bazaar","dykebench"]
const results: Record<string,unknown> = {}
const root = await mkdtemp(join(tmpdir(),"terrarium-ui-"))
try {
  for (const suite of suites) {
    const mixed = suite === "mixed"
    const dir = join(root,suite)
    if (mixed) {
      await mixedCases(dir)
    } else if (suite === "dykebench") {
      await execute("node",["--import","tsx",resolve("examples/dykebench/demo.ts"),dir])
    } else {
      const name = suite === "dashboard" || suite === "fork" ? "runs" : suite
      await cp(join("fixtures",name),dir,{recursive:true})
    }
    const app = await dashboard(dir,mixed ? 4619 : 4618)
    try {
      const {stdout} = await execute("bb",["browser-automation","run",session,"--script-file",
        resolve("tests/browser",suite+".mjs"),"--script-host",host,"--timeout","60s","--json"])
      const log = JSON.parse(stdout)
      if (log.exitCode !== 0) throw Error(log.text)
      results[suite] = JSON.parse(log.text)
      console.error(suite,"passed")
    } catch (error) {
      const detail = error instanceof Error && "stdout" in error ? error.stdout : String(error)
      throw new Error(suite+" failed. "+detail,{cause:error})
    } finally {
      await app.close()
    }
  }
} finally {
  await rm(root,{recursive:true,force:true})
}
console.log(JSON.stringify(results,null,2))
