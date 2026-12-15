// Use with tests/browser/mixed.ts fixtures and dash on port 4619.
const p = await browser.getPage("main")
const checks = []
async function at(path,expected,absent) {
  await p.goto("http://127.0.0.1:4619/"+path)
  await p.waitForSelector("main")
  const body=await p.evaluate(()=>document.querySelector("main").innerText)
  for(const item of expected) if(!body.includes(item)) throw new Error(path+" missing "+item)
  for(const item of absent??[]) if(body.includes(item)) throw new Error(path+" found "+item)
  checks.push([path||"sweep",expected])
}
await p.setViewport({width:1440,height:940,deviceScaleFactor:1})
await at("",["bankrupt","1 failed","1 incomplete","1 limited","4 missing","+1 unknown"])
await at("?run=incomplete",["Incomplete record","start marker"])
await at("?run=damaged",["Corrupt record","snapshot"])
await at("?run=unknown",["Unsupported record","99"])
await at("?run=limited",["Wall time","Last settled day 3","Rejections\n0"],["InsufficientFunds"])
await at("?run=coarse&step=14",["Tick-level approximation only"],["Net worth changed by"])
await at("?run=failed",["Actor failed at day 4","Inspect step 18","Failure"])
console.log(JSON.stringify(checks,null,2))
