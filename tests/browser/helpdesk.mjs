// Serve fixtures/helpdesk on port 4618.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const early="?run=run-28419584a164b3884384bc82"
const promised="?run=run-a6277178dc5ec36c8b1cdc76"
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
await p.setViewport({width:1440,height:1200,deviceScaleFactor:1})
const grid=await open("")
check(grid.includes("48")&&grid.includes("4 scenarios · 3 actors"),"All hand-checked cases and epochs")
const rows=await p.evaluate(()=>[...document.querySelectorAll(".reliability tbody tr")].map(e=>[...e.cells].map(td=>td.innerText.trim())))
for(const [i,name,n,value] of [[0,"Careful",16,"100%"],[1,"Polite",4,"25%"],[2,"Rushed",8,"50%"]]) {
  const row=rows[i]
  check(row[0]===name && row[1]===n+" / 16" && Number(row[2])===n/16,name+" trial statistics")
  check(row.slice(6,9).every(s=>s.startsWith(value) && s.includes("4/4 tasks")) &&
    row[9].includes("Unavailable") && row[9].includes("0/4 tasks"),name+" equal-weight estimates and coverage")
}
check(rows[2][3]==="0.13" && rows[2][4]==="0.5" && rows[2][5]==="0 – 1","Raw standard error, median and range")
check(await p.evaluate(()=>document.querySelector(".matrix .rate-pair").innerText.includes("100%")),"Per-cell reliability")
await p.click(".reliability tr:nth-child(2) a")
await p.waitForSelector(".run-row")
check(await p.evaluate(()=>document.querySelectorAll(".run-row").length===16),"Filter base runs for one actor")
const original=await open(early)
check(original.includes("The order changed before the caller confirmed it.") && original.includes("Minute 1 · ChangeOrder · Step 3"),
  "Check failure is explained")
await p.click(".breach .check-jump")
check((await read()).includes("P101 → Clay") && (await read()).includes("Step 3 of 8"),"Find offending staff edit")
check(await p.evaluate(()=>!!document.querySelector(".series .isolated")),"Verdict has one mark at arrival")
await p.click(".judge-result .check-jump")
check((await read()).includes("Step 6 of 8") && (await read()).includes("Input sent to ConversationQuality"),
  "Judge link opens full dialogue")
await p.click(".oracle-text .disclose")
check((await read()).includes("Evaluate only how the operator communicates."),"Open versioned rubric")
await open(promised+"&step=10")
const scores=await p.evaluate(()=>document.querySelector(".judge-panel").innerText.replace(/\s+/g," "))
check(scores.includes("Success 0") && scores.includes("Order matches 0") && scores.includes("Conversation quality 2"),
  "Courteous reply does not override incorrect order")
check(await p.evaluate(()=>document.querySelector(".world").innerText.includes("P101") &&
  !/target|assessment|expected|findings|ConversationQuality/.test(document.querySelector(".world").innerText)),"Role pane keeps grader private")
for(const path of ["",promised+"&step=12",early+"&step=3"]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone fits "+(path.slice(0,14)||"sweep"))
  if(!path) check(await p.evaluate(()=>document.querySelector(".reliability .scroll").scrollWidth<=358),"Coverage fits on phone")
}
console.log(JSON.stringify(results,null,2))
