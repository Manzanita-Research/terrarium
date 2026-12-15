// Use a disposable copy of fixtures/runs on port 4618. The last step creates a child in that directory.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const parent="run-a869168738c5e62d7439b30c",child="fork-4cadca4a-6fd3-48f4-bac5-683793d8576b"
const pair="?page=compare&left="+parent+"&right="+child
const family="?page=lineage&root="+parent
const results=[]
const text=()=>p.evaluate(()=>document.querySelector("main").innerText)
function check(ok,msg){
  if(!ok) throw new Error("Failed "+msg)
  results.push(msg)
}
async function open(path) {
  await p.goto(root+path)
  await p.waitForSelector("main")
}
await p.setViewport({width:1440,height:940,deviceScaleFactor:1})
await open(family)
check((await text()).includes("Original") && (await text()).includes("Day 28"),"Tree shows parent and longer branch")
await p.click(".family-open .control")
await p.waitForSelector(".paired-plot")
const content=await text()
check(content.includes("Day 10 / 28") && content.includes("$69.35") && content.includes("$59.20"),"First unequal action aligned")
check(await p.evaluate(()=>[...document.querySelectorAll(".turn-call.diverged")].map(a=>a.innerText).join(" ")).then(s=>
  s.includes("SetPrice")&&s.includes("Refill")),"Both first actions highlighted")
check(content.includes("Private grader") && content.includes("$55.75") && content.includes("$40.00"),"Score and grader diff at close")
await p.click(".left .turn-pair .disclose")
check((await text()).includes("Dashboard.get"),"Open raw observation")
await p.click(".diff-link")
check((await text()).includes("Day 9 / 28") && (await text()).includes("Both snapshots and grades match."),"Jump to shared cut")
await p.click('[data-move="next"]')
check((await text()).includes("Day 10 / 28"),"Single shared cursor")
await p.select('select[aria-label="Comparison score"]',"daysSolvent")
check((await text()).includes("Day 10 · Days solvent"),"Both lanes change grade")
await open(pair+"&tick=28")
check((await text()).includes("Run ended on day 19") && (await text()).includes("Day 28 / 28"),"No invented state after bankruptcy")
await open("?run="+child+"&tick=3")
check((await text()).includes("Inherited"),"Evidence marks inherited history")
for(const path of [family,pair,"?run="+parent+"&tick=9&fork=1"]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone width "+path.slice(0,14))
}
await p.setViewport({width:1440,height:940,deviceScaleFactor:1})
await open("?run="+parent+"&tick=9")
await p.click(".branch-bar button")
check((await text()).includes("990,022 tokens") && (await text()).includes("191 days"),"Inclusive cut and budgets")
await p.select('.fork-fields select[name="actor"]',"idle")
await p.type('.fork-fields input[name="reseed"]',"62")
await p.click('.fork-form button[type="submit"]')
await p.waitForSelector(".compare-page")
check(await p.evaluate(()=>document.querySelector(".right.lane").innerText.includes("Seed 62") &&
  document.querySelector(".right.lane").innerText.includes("Do nothing")),"New run in local files, redirected to comparison")
await p.click(".diff-nav a")
await p.waitForSelector(".family-row")
check((await text()).includes("Seed 1 → 62"),"Seed change is visible")
await p.select('select[name="right"]',child)
await p.click(".pair-select button")
await p.waitForSelector(".compare-page")
check(await p.evaluate(()=>location.search)===pair && (await text()).includes("Day 10 / 28"),"Pick a pair from the tree")
console.log(JSON.stringify(results,null,2))
