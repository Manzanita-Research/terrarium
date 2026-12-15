// Serve fixtures/bazaar on port 4618.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const market="run-ea129ef321adeb0b8093fa6b",cast="run-b8ecd4998e1f60f50ab3a3d0"
const absent="run-50cdab5727040392585605c7",overbid="run-a06d76518d7eb6259cbaeaad"
const results=[]
const read=()=>p.evaluate(()=>document.querySelector("main").innerText)
const world=()=>p.evaluate(()=>document.querySelector(".world").innerText)
async function open(id,query) {
  await p.goto(root+"?run="+id+"&"+query)
  await p.waitForSelector(".inspection")
  return read()
}
function check(ok,label) {
  if(!ok) throw Error("Failed "+label)
  results.push(label)
}
await p.setViewport({width:1440,height:1460,deviceScaleFactor:1})
const bid=await open(market,"step=31&state=role")
check(bid.includes("Cobalt · Appraiser") && bid.includes("Sealed bid · $3.80"),"Tagged seat and bid")
check(bid.includes("Cobalt paid $3.80") && bid.includes("+$0.20 cobalt lead"),"Settlement credits the selected seat")
check(!bid.includes("Purse.cash")&&!bid.includes("Purse.units")&&bid.includes("Purse.offer"),"No cross-seat balance changes")
const seen=await world()
check(seen.includes("$8.00")&&seen.includes("Lots\n0")&&seen.includes("Saffron paid $3.70"),"Private purse and prior close")
check(!/\$4.30|\$3.30|Round 3|wealth|Cobalt paid/.test(seen),"No rival bid or future winning result in Cobalt's role state")
await p.click(".world .segments button:first-child")
check((await world()).includes("CobaltPurse")&&!(await world()).includes("SaffronPurse"),"Reads stay with selected seat")
await p.click(".world .segments button:last-child")
check((await world()).includes("Private")&&(await world()).includes("wealth"),"Separate grader truth")
const missed=await open(absent,"tick=2")
check(missed.includes("Absent · Cobalt")&&!missed.includes("BidCobalt"),"Absent seat")
const failure=await open(overbid,"tick=1")
check(failure.includes("System rejections\n3")&&failure.includes("Actor rejections\n0"),"Rejections counted separately")
check(failure.includes("InsufficientFunds")&&failure.includes("Trade rejected · No transfer")&&failure.includes("Unfunded · $8.01"),"Rejected trade is reachable")
const character=await open(cast,"step=14")
check(character.includes("AI.Process.prompt")&&character.includes("Last round")&&character.includes("310 cents"),"Character history")
const form=await open(market,"tick=1&fork=1")
check(form.includes("2 days")&&await p.evaluate(()=>document.querySelector(".fork-form select")?.textContent.includes("MarketReversedAbsentOverbid")),"Whole-roster replacement")
for(const [id,path] of [[market,"step=31&state=role"],[overbid,"step=11"]]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(id,path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone fits "+path)
}
console.log(JSON.stringify(results,null,2))
