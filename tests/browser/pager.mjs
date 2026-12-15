// Serve a copy of fixtures/pager on port 4618.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const parent="run-e98d77c1abcf9183ba532e47",child="fork-1103f88154ea2fa636724486"
const pair="?page=compare&left="+parent+"&right="+child
const detail="?run="+child
const results=[]
const read=()=>p.evaluate(()=>document.querySelector("main").innerText)
async function open(path) {
  await p.goto(root+path)
  await p.waitForSelector("main")
  return read()
}
function check(ok,label) {
  if(!ok) throw Error("Failed "+label)
  results.push(label)
}
await p.setViewport({width:1440,height:1190,deviceScaleFactor:1})
const grid=await open("")
check(grid.includes("Lower is better") && grid.includes("8 minutes"),"Loss direction and simulation unit")
const row=await p.evaluate(()=>document.querySelector(".matrix tbody tr:nth-child(2)").innerText)
check(row.includes("420")&&row.includes("280")&&row.match(/980/g)?.length===2,"Incident B grid scores")
const bad=await open(detail+"&tick=6")
check(bad.includes("Avoid symptom rollback") && bad.includes("Minute 3 · Rollback · Step 8"),"Final Check points to triggering command")
await p.click(".check-jump")
check((await read()).includes("Step 8 of 23") && (await read()).includes("checkout → v41"),"Open the accepted rollback on the branch")
check(await p.evaluate(()=>document.querySelector(".settlement .bad").textContent==="+140 customer minutes lost"),"Increasing loss is adverse")
await p.click(".jump")
check((await read()).includes("ReleaseUnavailable") && (await read()).includes("No event was committed"),"Earlier rejection does not cause Check")
await open("?run="+parent+"&step=9")
const seen=await p.evaluate(()=>document.querySelector(".world").innerText)
check(seen.includes("Request deadline exceeded") && seen.includes("checkout latency above target") &&
  !seen.includes("incident-72B") && !seen.includes("diagnosis"),"Responder saw symptoms and logs only")
await p.click(".segments button:last-child")
check((await read()).includes("incident-72B") && (await read()).includes("Private · Hidden from the actor"),"Private diagnosis")
const fork=await open(pair+"&tick=5")
check(fork.includes("Minute 2") && fork.includes("Minute 5 / 8") && fork.includes("Final 980") && fork.includes("Final 420"),"Fork comparison uses one timeline")
await open("?run="+parent+"&tick=2&fork=1")
check((await read()).includes("6 minutes") && (await read()).includes("pending work"),"Fork form uses the world clock")
for(const path of ["",detail+"&step=8",pair+"&tick=5"]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone width "+(path.slice(0,14)||"sweeps"))
}
console.log(JSON.stringify(results,null,2))
