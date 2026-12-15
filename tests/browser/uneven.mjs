const p=await browser.getPage("main")
await p.setViewport({width:1440,height:1050,deviceScaleFactor:1})
await p.goto("http://127.0.0.1:4618/")
await p.waitForSelector(".reliability")
const rows=await p.evaluate(()=>[...document.querySelectorAll(".reliability tr:last-child td")].map(el=>el.innerText.trim().replace(/\s+/g," ")))
const exact=["4 / 6","0.67","0.21","1","0 – 1","62.5% 2/2 tasks","25% 2/2 tasks","0% 1/2 tasks","Unavailable 0/2 tasks"]
if(JSON.stringify(rows)!==JSON.stringify(exact)) throw Error(JSON.stringify(rows))
const cells=await p.evaluate(()=>[...document.querySelectorAll(".rate-pair")].map(el=>el.innerText))
if(!cells[0].includes("Pass^2 50%") || !cells[0].includes("Pass^4 0%") ||
  !cells[1].includes("Pass^4 —")) throw Error(JSON.stringify(cells))
console.log(JSON.stringify({rows,cells},null,2))
