// bb browser-automation script. Start the dashboard over fixtures/runs or the measured runs directory first.
const p = await browser.getPage("main")
const origin = "http://127.0.0.1:4618/"
const checks = []
function check(ok, label) {
  if (!ok) throw new Error("Failed " + label)
  checks.push(label)
}
async function page(path) {
  await p.goto(origin + path)
  await p.waitForSelector("main")
}
async function click(label) {
  const snapshot = await p.snapshot()
  const lines = snapshot.split("\n").filter(l => l.includes(label) && /(?:link|button) "/.test(l))
  if (lines.length !== 1) throw new Error("Expected one control for " + label + ", found " + lines.length)
  await p.click("ref/" + lines[0].match(/ref=(e\d+)/)[1])
}
const text = () => p.evaluate(() => document.querySelector("main").innerText)
await p.setViewport({width:1440,height:940,deviceScaleFactor:1})
await page("")
const measured=await p.evaluate(async()=>{
  const rows=await (await fetch("./api/runs")).json()
  const source=rows.filter(r=>!r.parent && r.actor?.startsWith("Qwen2.5") && r.scenario==="kiosk" && r.status==="completed")
  const cell=[...document.querySelectorAll(".cell")].find(c=>c.ariaLabel.startsWith("Qwen2.5") && c.ariaLabel.includes("· kiosk ·"))
  const total=source.reduce((n,r)=>n+r.scores.netWorth,0)
  return {mean:total/(100*source.length),count:source.length,text:cell?.innerText}
})
check(measured.text.includes("$"+measured.mean.toFixed(2)) && measured.text.includes("n="+measured.count),
  "Grid equals "+measured.count+" records · $"+measured.mean.toFixed(2))
if(measured.count===5) check(measured.mean===82.98,"Five measured seeds")
await p.select('select[aria-label="Score"]', "daysSolvent")
check((await text()).includes("Mean days solvent"), "Switch score")
await click('button "Filters"')
await p.select('select[aria-label="Seed"]', "1")
await p.select('select[aria-label="End reason"]', "bankrupt")
await p.type('input[type="search"]', "91f6868c")
check(await p.evaluate(() => document.querySelectorAll(".run-row").length === 1), "Combine seed, reason and text filters")
await click('link "Open run 91f6868c"')
await p.waitForSelector(".inspection")
await p.click(".breadcrumbs a")
await p.waitForSelector(".run-row")
check(await p.evaluate(() => document.querySelectorAll(".run-row").length === 1 &&
  document.querySelector('input[type="search"]').value === "91f6868c"), "Keep selection after navigation")
await page("")
await click('link "Qwen2.5 0.5B · kiosk · Net worth')
await p.waitForSelector(".mobile-sort")
check((await text()).includes("Run explorer"), "Sweep cell filters runs")
await click('link "Open run 91f6868c"')
await p.waitForSelector(".inspection")
check((await text()).includes("Bankrupt"), "Bankruptcy visible from the terminal step")
await click('button "Largest order Day 3"')
const step = await text()
check(step.includes("Step 13 of 30") && step.includes("$111.50") && step.includes("$11.50") &&
  step.includes("$13.25") && step.includes("-$20.65") && step.includes("Ordered"), "Cash, order and daily close")
check(!step.includes("stockValueCents"), "Actor pane excludes grader state")
await click('button "Next step"')
const stale = await text()
check(stale.includes("Step 14 of 30") && stale.includes("1 event old") && stale.includes("Day 3 / 6"), "Same-day command and stale read")
const url = await p.evaluate(() => location.href)
await p.goto(url)
await p.waitForSelector(".inspection")
check((await text()).includes("Step 14 of 30"), "Deep link reopens")
await click('button "First rejection Day 4"')
check((await text()).includes("InsufficientFunds") && (await text()).includes("No event was committed"), "Typed rejection without an event")
await click('button "Grader"')
check((await text()).includes("stockValueCents") && (await text()).includes("Hidden from the actor"), "Privileged state separated")
await click('button "Role state"')
check((await text()).includes("SINCE THE PREVIOUS TURN"), "Prior turn comparison")
await click('button "Go to day 5"')
check((await text()).includes("Day 5 / 6") && (await text()).includes("Step 25 of 30"), "Chart synchronizes trace")
await page("?run=run-2517e4464f48782e9d7e4ff0&step=3")
await click('button "SupplierVoice · Step 5')
await click('button "Prompt and request"')
await click('button "SupplierReplied Shop/one #7 Day 2"')
const offer = await text()
check(offer.includes("You are the wholesale supplier") && offer.includes("82 cents each") &&
  offer.includes("SupplierReplied") && offer.includes("Arrival · Day 2"), "Email to provider to arrival")
check(await p.evaluate(() => performance.getEntriesByType("resource").every(r=>new URL(r.name).origin===location.origin)),
  "Only same-origin resources")
await p.setViewport({width:390,height:844,deviceScaleFactor:1})
check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Phone width")
console.log(JSON.stringify(checks,null,2))
