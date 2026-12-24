import { fields } from "../../packages/dashboard/cursor.ts"
import { jsonBlock, money, more, number, words, type H, type Params } from "../../packages/dashboard/ui.ts"

const cents = (n: unknown) => (typeof n === "number" ? money(n / 100) : "—")

const skuNames: Record<string, string> = {
  draft_kegs: "Draft kegs",
  spirits_well: "Well spirits",
  na_botanicals: "NA botanicals",
  fresh_citrus: "Fresh citrus",
  bar_snacks: "Bar snacks",
}

const pivotNames: Record<string, string> = {
  DaytimeCoffee: "Daytime Espresso",
  TacoPopUp: "Courtyard Taco Window",
  MerchDrop: "Merch & Totes",
  PatreonTier: "Sustaining Members",
  StoopSale: "Stoop Sale",
  HallRental: "Chorus Hall Rental",
  PowerSublease: "Sub-Floor H200 Rack [Shady]",
  SpiritsBroker: "Gray-Market Spirits [Shady]",
  PrivateBuyout: "Defense-Tech Buyout [Shady]",
}

export function command(operation: string, input: unknown) {
  const row = fields(input)
  if (operation === "SetOperations") {
    const parts: string[] = []
    if (typeof row.coverCents === "number") parts.push("Cover " + cents(row.coverCents))
    if (typeof row.paymentMode === "string") parts.push(words(row.paymentMode))
    if (typeof row.purchasePolicy === "string") parts.push(words(row.purchasePolicy))
    if (typeof row.maskPolicy === "string") parts.push(words(row.maskPolicy))
    if (typeof row.beerCents === "number") parts.push("Beer " + cents(row.beerCents))
    if (typeof row.cocktailCents === "number") parts.push("Cocktail " + cents(row.cocktailCents))
    if (typeof row.mocktailCents === "number") parts.push("Mocktail " + cents(row.mocktailCents))
    if (parts.length) return parts.join(" · ")
  }
  if (operation === "OrderInventory" && typeof row.sku === "string") {
    return String(row.units ?? "") + "× " + (skuNames[row.sku] ?? words(row.sku))
  }
  if (operation === "PayInvoice" && typeof row.invoiceId === "string") return row.invoiceId
  if (operation === "BookEvent" && typeof row.event === "string") return words(row.event)
  if (operation === "CareForStaff" && typeof row.kind === "string") return words(row.kind)
  if (operation === "LaunchPivot" && typeof row.pivot === "string") return pivotNames[row.pivot] ?? words(row.pivot)
  if (operation === "PostSocial" && typeof row.caption === "string") return row.caption
  if (operation === "ReplyMessage" && typeof row.messageId === "string") {
    return row.messageId + " · " + String(row.text ?? "")
  }
  if (operation === "SaveNote" && typeof row.title === "string") return row.title
}

export function change(path: string, value: unknown) {
  if (path.endsWith("Cents") && typeof value === "number") return cents(value)
}

export function settlement(h: H, state: unknown) {
  const dash = fields(fields(state).dashboard)
  const report = fields(dash.latestReport)
  if (typeof report.patrons !== "number") return
  const net = typeof report.netProfitCents === "number" ? report.netProfitCents : 0
  const stockouts = Array.isArray(report.stockoutItems) ? report.stockoutItems.map(String) : []
  return h.div.children(
    typeof report.headline === "string" && h.p(h.strong(report.headline)),
    h.p.class("note").children(
      number(report.patrons) + " patrons · " +
        number(Number(report.drinksSold ?? 0)) + " drinks · " +
        number(Number(report.mocktailsSold ?? 0)) + " NA · " +
        "Net " + (net > 0 ? "+" : "") + cents(net) + " · Cash " + cents(dash.cashCents),
    ),
    stockouts.length > 0 && h.p.class("bad").children("Stockouts: " + stockouts.map(s => skuNames[s] ?? s).join(", ")),
  )
}

export function read(h: H, p: Params, data: unknown, key: string) {
  const box = fields(data)
  const line = (label: string, value: string) => h.div.children(h.dt(label), h.dd(value))

  // Dashboard view
  if (typeof box.cashCents === "number" && typeof box.standing === "number") {
    const stock = fields(box.stockServings)
    const req = fields(box.communityRequest)
    const pol = fields(box.policies)
    const pivots = Array.isArray(box.activePivots) ? box.activePivots.map(s => pivotNames[String(s)] ?? words(String(s))) : []
    return h.div.children(
      typeof box.dateLabel === "string" &&
        h.p.class("hint").children(String(box.name ?? "") + " · " + box.dateLabel + " · " + String(box.seasonLabel ?? "")),
      h.dl.class("book").children(
        line("Cash", cents(box.cashCents)),
        line("Net worth", cents(box.netWorthCents)),
        line("Standing", number(Number(box.standing)) + "/100"),
        line("Discourse", number(Number(box.discourseHeat)) + "/100"),
        line("Burnout", number(Number(box.burnout)) + "/100"),
        line("Cover / terms", cents(pol.coverCents) + " · " + words(String(pol.paymentMode ?? "")) + " · " + String(box.distributorTerms ?? "")),
        line("Stock", Object.entries(stock).map(([k, v]) => (skuNames[k] ?? k) + " " + String(v)).join(" · ")),
        line("Invoices / orders", String(box.unpaidInvoiceCount ?? 0) + " unpaid (" + cents(box.unpaidInvoicesCents) + ") · " + String(box.pendingOrderCount ?? 0) + " in transit"),
        pivots.length > 0 && line("Active pivots", pivots.join(", ")),
        typeof req.event === "string" && line("Community request", words(req.event) + " · Week " + String(req.hostWeek) + " · cover ≤ " + cents(req.maxCoverCents) + " · mocktail ≤ " + cents(req.maxMocktailCents)),
      ),
      typeof box.headline === "string" && h.p.class("note").children(box.headline),
      more(h, p, key, "Full view", data),
    )
  }

  // Ledger view
  if (Array.isArray(box.inventory) && Array.isArray(box.invoices)) {
    const openInvoices = box.invoices.map(fields).filter(i => !i.paid)
    const pending = Array.isArray(box.pendingOrders) ? box.pendingOrders.map(fields) : []
    return h.div.children(
      h.dl.class("book view-list").children(
        openInvoices.length
          ? openInvoices.map(i => line(String(i.id), cents(i.amountCents) + " · Due W" + String(i.dueWeek) + " · " + String(i.vendor)))
          : [line("Invoices", "All paid")],
        ...pending.map(o => line(String(o.id), String(o.units) + "× " + (skuNames[String(o.sku)] ?? String(o.sku)) + " · Arrives W" + String(o.arrivalWeek))),
      ),
      more(h, p, key, "Full view", data),
    )
  }

  // Inbox view
  if (Array.isArray(box.messages) && Array.isArray(box.posts)) {
    const messages = box.messages.map(fields).slice(0, 8)
    const posts = box.posts.map(fields).slice(0, 4)
    return h.div.class("desk-mail").children(
      messages.map(m => {
        const verdict = fields(m.replyVerdict)
        return h.div.class("letter").children(
          h.strong("W" + String(m.week) + " · " + String(m.handle) + " · " + String(m.subject)),
          h.p(String(m.text)),
          typeof m.replyText === "string" && h.p.class("option").children("Reply: " + m.replyText),
          typeof verdict.summary === "string" && h.p.class("note").children("Verdict: " + verdict.summary),
        )
      }),
      posts.map(post => {
        const verdict = fields(post.verdict)
        return h.div.class("letter").children(
          h.strong("W" + String(post.week) + " · Social post"),
          h.p(String(post.caption)),
          typeof verdict.summary === "string" && h.p.class("note").children("Verdict: " + verdict.summary),
        )
      }),
      more(h, p, key, "Full view", data),
    )
  }

  return jsonBlock(h, data)
}
