// Exercise the distributable from a separate package with no repository imports.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL("../",import.meta.url))
const root = mkdtempSync(join(tmpdir(),"terrarium-consumer-"))
const exec = (cwd, command, ...args) => execFileSync(command,args,{cwd,encoding:"utf8",stdio:["ignore","pipe","inherit"]})
try {
  const archive = exec(here,"npm","pack","--ignore-scripts","--silent","--pack-destination",root).trim()
  writeFileSync(join(root,"package.json"),JSON.stringify({private:true,type:"module"}))
  copyFileSync(join(here,"tests/consumer/bookshop.ts"),join(root,"terrarium.ts"))
  exec(root,"npm","install","--omit=dev","--ignore-scripts","--no-audit","--no-fund",join(root,archive))
  const cli = (...args) => JSON.parse(exec(root,"node_modules/.bin/terrarium",...args,"--project","./terrarium.ts"))
  assert.deepEqual(cli("list").worlds[0].scenarios.map(s=>s.id),["opening#1","opening#2"])
  const run = cli("run","--scenario","opening#1","--actor","buyer","--seed","1")
  assert.equal(run.scores.shelfCoverage,1)
  const sweep = cli("sweep","--seeds","1,2","--quiet")
  assert.equal(sweep.cells.length,8)
  assert.equal(sweep.cells.filter(c=>c.skipped).length,1)
  assert.equal(cli("replay",run.id).replay,"journal matched")
  const child = cli("fork",run.id,"--at","2","--actor","idle")
  assert.equal(cli("report",child.id).scores.shelfCoverage,8/14)
  assert.equal(cli("replay",child.id).replay,"journal matched")
  const record = JSON.parse(readFileSync(join(root,"runs",run.id,"episode.json"),"utf8"))
  assert.equal(record.actorMetadata.parameters.batch,3)
  assert.equal(record.scenario.metadata.label,"Oakland")
  assert.equal(record.worldMetadata.formats.shelfCoverage,"percent")
  console.log("Packed consumer passed. Eight cells, one resumed, parent and fork replayed.")
} finally {
  rmSync(root,{recursive:true,force:true})
}
