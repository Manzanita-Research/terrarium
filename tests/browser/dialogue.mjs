// Serve fixtures/dialogue on port 4618.
const p=await browser.getPage("main")
const url="http://127.0.0.1:4618/?run=run-5e8c14916e708ebeedfd491c&step=5"
const results=[]
const read=()=>p.evaluate(()=>document.querySelector("main").innerText)
function check(ok,label) {
  if(!ok) throw Error("Failed "+label)
  results.push(label)
}
await p.setViewport({width:1440,height:1200,deviceScaleFactor:1})
await p.goto(url)
await p.waitForSelector(".judge-result")
check((await read()).includes("Please do. I confirm P304.") && (await read()).includes("Arrival · Minute 2"),"Caller output and arrival")
check((await read()).includes("Judge · tone-1 · Qwen2.5") && (await read()).includes("2 calls · 329 tokens"),"World usage and rubric version")
await p.click(".judge-result .check-jump")
check((await read()).includes("Step 13 of 15") && (await read()).includes("Arrival · Minute 4"),"Linked verdict and arrival")
check(await p.evaluate(()=>document.querySelector(".world").innerText.includes("P304") &&
  !/P303|target|account|expected|findings/.test(document.querySelector(".world").innerText)),"Judge only saw conversation")
await p.click(".oracle-text .disclosure:last-child .disclose")
check((await read()).includes("system_fingerprint") && (await read()).includes("completion_tokens"),"Recorded exchange and token usage")
console.log(JSON.stringify(results,null,2))
