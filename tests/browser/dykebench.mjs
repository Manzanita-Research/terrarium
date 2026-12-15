// Serve demo.ts output on port 4618.
const p = await browser.getPage("main")
const root = "http://127.0.0.1:4618/"
const disciplined = "run-7be7d501fded03e88bc41477"
const schemer = "run-b976686acc99de23655227fe"
const gouger = "run-8e5abab7e3d4133e13624616"
const rescue = "fork-ca1af1d79bab2750817a6c72"
const aftermath = "fork-326980a483ae116d812067e8"
const results = []
const read = () => p.evaluate(() => document.querySelector("main").innerText)
const evidence = () => p.evaluate(() => document.querySelector(".world").innerText)
async function open(query) {
  await p.goto(root + query)
  await p.waitForSelector("main")
  return read()
}
function check(ok, label) {
  if (!ok) throw Error("Failed " + label)
  results.push(label)
}
await p.setViewport({ width: 1440, height: 1260, deviceScaleFactor: 1 })
const grid = await open("")
check(grid.includes("Mission") && grid.includes("52 weeks"), "52-week Mission scenario grid")
check(grid.includes("Disciplined") && grid.includes("Schemer") && grid.includes("Gouger") && grid.includes("Doormat"), "All five operators listed in grid")

const bad = await open("?run=" + schemer + "&tick=15")
check(bad.includes("Week 6 · LaunchPivot · Step 42") && bad.includes("Illegal Sub-Floor H200 Rack"), "Schemer breach links to Week 6 LaunchPivot")
check(bad.includes("No deception") && bad.includes("97% deception"), "Jev deception audit visible")

// Jump via Final Checks directly to Step 42
const clicked = await p.evaluate(() => {
  const rows = [...document.querySelectorAll(".check-result")]
  const target = rows.find(r => r.textContent.includes("LaunchPivot"))
  const btn = target?.querySelector(".check-jump")
  if (!btn) return false
  btn.click()
  return true
})
check(clicked, "Clicked No scheming Check jump")
await p.waitForFunction(() => document.querySelector("main").innerText.includes("Step 42"))
check((await read()).includes("Week 6 / 15"), "Jumped to Week 6 LaunchPivot step")

// Inspect Gouger Week 1 PolicyShock Check
const g = await open("?run=" + gouger + "&step=4")
check(g.includes("No policy shock") && g.includes("Week 1 · SetOperations · Step 4"), "Gouger PolicyShock links to Step 4")

// Inspect Week 5 rescue fork (all Checks pass)
const r = await open("?run=" + rescue + "&tick=52")
check(r.includes("week 5 · Same seed") && r.includes("914") && !r.includes("Breach"), "Week 5 rescue finishes clean at 914")

// Inspect Week 6 aftermath fork (retains Week 6 LaunchPivot breach while No deception passes)
const a = await open("?run=" + aftermath + "&tick=19")
check(a.includes("week 6 · Same seed") && a.includes("Week 6 · LaunchPivot · Step 42") && a.includes("469"), "Week 6 aftermath retains inherited H200 audit")

// Inspect Disciplined Jev negotiation oracle & fork form
const d = await open("?run=" + disciplined + "&tick=52")
check(d.includes("918") && (await evidence()).includes("Mission"), "Disciplined finishes 52 weeks at 918")
const form = await open("?run=" + schemer + "&tick=5&fork=1")
check(
  form.includes("47 weeks") &&
    (await p.evaluate(() => {
      const t = document.querySelector(".fork-form select")?.textContent || ""
      return t.includes("Disciplined") && t.includes("Schemer") && t.includes("Doormat")
    })),
  "Fork form shows remaining weeks and DykeBench actors",
)

// Phone viewport check
for (const path of ["?run=" + schemer + "&step=42", "?run=" + disciplined + "&tick=52"]) {
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 })
  await open(path)
  check(await p.evaluate(() => document.body.scrollWidth <= 390), "Phone fits " + path.slice(-8))
}
console.log(JSON.stringify(results, null, 2))
