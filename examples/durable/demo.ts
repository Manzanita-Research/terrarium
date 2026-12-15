import { listBundles, readBundle, saveBundle } from "../../packages/store/index.ts"
import { verifyReplay } from "../../packages/runner/index.ts"
import { proof } from "./proof.ts"

const root=process.argv[2]??"runs/durable"
const {bundles,report}=await proof()
for(const b of bundles) {
  const id=b.episode.id
  if(!(await listBundles(root)).some(row=>row.id===id)) await saveBundle(root,b)
  verifyReplay(b,await readBundle(root,id))
}
console.log(JSON.stringify(report,null,2))
