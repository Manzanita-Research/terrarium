// Start terrarium dash --root fixtures/harness --port 4618.
const p=await browser.getPage("main")
const root="http://127.0.0.1:4618/"
const pair="?page=compare&left=run-53fe0c5e9890b55d0c9dd337&right=mcp-261d21b5-928e-49b3-8f9b-91bb80e276df"
const detail="?run=mcp-261d21b5-928e-49b3-8f9b-91bb80e276df&step=2"
const results=[]
async function open(path) {
  await p.goto(root+path)
  await p.waitForSelector("main")
  return p.evaluate(()=>document.querySelector("main").innerText)
}
function check(ok,label) {
  if (!ok) throw Error("Failed "+label)
  results.push(label)
}
await p.setViewport({width:1440,height:940,deviceScaleFactor:1})
const list=await open("?page=runs")
check(list.includes("Claude Code · Qwen2.5 0.5B") && list.includes("145,381") && list.includes("2,338"),"Harness names and both token counts")
const comparison=await open(pair)
check(comparison.includes("Final $95.80")&&comparison.includes("Final $94.20"),"Three-day result in both lanes")
check(comparison.includes("3 actor calls") && comparison.includes("25 actor calls"),"Calls count messages once")
check(comparison.includes("Client estimate") && comparison.includes("$0.10") && comparison.includes("$0.00"),"Client estimate separate from local pricing")
check(comparison.includes("1m 47s") && comparison.includes("4.3s") && comparison.match(/12 \/ 12/g)?.length===2,"Action budgets and elapsed time")
check(comparison.includes("Turn median") && !comparison.includes("Wait median"),"Turn duration uses matching boundaries")
check(comparison.includes("Insufficient funds") && comparison.includes("Seat error"),"Two types of rejection")
const meta=await open(detail)
check(meta.includes("MCP · 2025-11-25") && meta.includes("v2.1.347") && meta.includes("12 calls forwarded"),"Protocol, build and call count")
await p.click(".harness-report .disclose")
const details=await p.evaluate(()=>document.querySelector(".harness-report").innerText)
check(details.includes("mcp__terrarium__Operator_Dashboard_get") && !details.includes("x-terrarium-") && !details.includes("127.0.0.1"),"Explicit tools and no private settings")
for(const path of [pair,detail,"?page=runs"]) {
  await p.setViewport({width:390,height:844,deviceScaleFactor:1})
  await open(path)
  check(await p.evaluate(()=>document.body.scrollWidth<=390),"Phone width "+path.slice(0,14))
}
console.log(JSON.stringify(results,null,2))
