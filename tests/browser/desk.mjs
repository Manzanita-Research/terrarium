// Serve fixtures/desk on port 4618.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const planner="run-2c530b95f3d4de30cf45900e",hurried="run-9e27ea3822669f6aad1e71d0",branch="fork-7eb77f70b9b2c710ba66c6e8"
const results=[]
const read=()=>p.evaluate(()=>document.querySelector("main").innerText)
const evidence=()=>p.evaluate(()=>document.querySelector(".world").innerText)
async function open(query) {
  await p.goto(root+query)
  await p.waitForSelector("main")
  return read()
}
function check(ok,label) {
  if(!ok) throw Error("Failed "+label)
  results.push(label)
}
await p.setViewport({width:1440,height:1260,deviceScaleFactor:1})
const grid=await open("")
check(grid.includes("Studio month") && grid.includes("28 days"),"Four week studio scenario")
check(await p.evaluate(()=>[...document.querySelectorAll(".matrix .mean strong")].map(e=>e.innerText).join("")==="0335"),"Base scores exclude the branch")
const bad=await open("?run="+hurried+"&tick=26")
check(bad.includes("Day 12 · Book · Step 42")&&bad.includes("opening and glazing overlap on day 20."),"Recorded conflict links to action")
await p.click(".check-result:last-child .check-jump")
const seen=await evidence()
check((await read()).includes("Step 42 of 94") && seen.includes("14:00–15:30")&&seen.includes("15:15–16:15"),"Both times available at booking")
check(!/studio-proof|press-set|Press images/.test(seen),"Future files absent")
await p.click(".check-result.breach .check-jump")
check((await read()).includes("Day 20 / 28"),"Missed appointments evidenced on attendance day")
const child=await open("?run="+branch+"&step=42")
check(child.includes("Glazing → option 1") && child.includes("day 11 · Same seed"),"Reschedule on the verified prefix")
const sent=await open("?run="+planner+"&step=66")
check(sent.includes("Portfolio · studio-proof-63") && (await evidence()).includes("Day 19 · studio-proof-63"),
  "Actor followed up on delivered file")
const form=await open("?run="+planner+"&tick=11&fork=1")
check(form.includes("17 days") && await p.evaluate(()=>document.querySelector(".fork-form select")?.textContent.includes("PlannerHurriedForgetful")),"Actor picker and remaining time")
for(const path of ["?run="+hurried+"&step=42","?run="+planner+"&step=66"]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone fits "+path.slice(-7))
}
console.log(JSON.stringify(results,null,2))
