// Only fetch public reference pages. A text match flags drift, it cannot test a provider.
export async function checkDocs(pages) {
  for (const [url, ...terms] of pages) {
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) })
    const body = (await response.text()).toLowerCase()
    const missing = terms.filter(term => !body.includes(term.toLowerCase()))
    console.log(response.status, url, missing.length ? "missing " + missing.join(", ") : "found " + terms.join(", "))
    if (!response.ok || missing.length) process.exitCode = 1
  }
}
