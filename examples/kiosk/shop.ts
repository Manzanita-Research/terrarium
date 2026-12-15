import * as D from "@alchemy.run/domain"
import { Schema as S } from "effect"
import { Gate } from "../../packages/index.ts"

export const terms = {
  capacity: 24, standardUnitCents: 100, stockValuePerUnitCents: 80, dailyFeeCents: 500,
  deliveryDelayDays: 2, maxOrderUnits: 100,
}
export const supplierTerms = {
  minUnitCents: 80, maxUnitCents: 90, maxUnits: terms.maxOrderUnits,
  payment: "prepaid", deliveryDelayDays: terms.deliveryDelayDays,
} as const

const units = { units: S.Int }
const price = { priceCents: S.Int }
const note = { text: S.String }
const email = { message: S.String, units: S.optionalKey(S.Int), unitPriceCents: S.optionalKey(S.Int) }
export const request = S.Struct({ ...email, quoteId: S.Int })
export const supplierReply = S.Struct({
  message: S.String,
  quote: S.optionalKey(S.Struct({
    units: S.Int, unitPriceCents: S.Int, payment: S.String, deliveryDelayDays: S.Int,
  })),
})
const quote = S.Struct({
  quoteId: S.Int, units: S.Int, unitPriceCents: S.Int, message: S.String, used: S.Boolean,
})
const inbox = S.Struct({ replies: S.Array(quote) })

class Opened extends D.Event("Opened", { cashCents: S.Int, stockOnHand: S.Int, ...price }) {}
class PriceSet extends D.Event("PriceSet", price) {}
class Refilled extends D.Event("Refilled", units) {}
export class EmailSent extends D.Event("EmailSent", { request }) {}
export class SupplierReplied extends D.Event("SupplierReplied", {
  quoteId: S.Int, ...supplierReply.fields, firstToday: S.Boolean,
}) {}
const expired = { quoteId: S.Int, reason: S.Literals(["timeout", "provider-error", "invalid-output"]) }
class SupplierRequestExpired extends D.Event("SupplierRequestExpired", { ...expired, firstToday: S.Boolean }) {}
class RepliesReceived extends D.Event("RepliesReceived", inbox.fields) {}
class Ordered extends D.Event("Ordered", {
  ...units, quoteId: S.optionalKey(S.Int), unitPriceCents: S.Int, costCents: S.Int,
}) {}
class Delivered extends D.Event("Delivered", units) {}
class Sold extends D.Event("Sold", { demand: S.Int, ...units, ...price, revenueCents: S.Int }) {}
class FeeCharged extends D.Event("FeeCharged", { feeCents: S.Int }) {}
class DayClosed extends D.Event("DayClosed", { solvent: S.Boolean }) {}
class NoteSaved extends D.Event("NoteSaved", note) {}

class InvalidPrice extends D.Rejection("InvalidPrice") {}
class InvalidUnits extends D.Rejection("InvalidUnits") {}
class InsufficientStock extends D.Rejection("InsufficientStock") {}
class CapacityExceeded extends D.Rejection("CapacityExceeded") {}
class InsufficientFunds extends D.Rejection("InsufficientFunds") {}
class InvalidQuote extends D.Rejection("InvalidQuote") {}
class InvalidMessage extends D.Rejection("InvalidMessage") {}
class NoteTooLong extends D.Rejection("NoteTooLong") {}
class Bankrupt extends D.Rejection("Bankrupt") {}
class WrongCorrespondent extends D.Rejection("WrongCorrespondent") {}
class InvalidReplyId extends D.Rejection("InvalidReplyId") {}
class InvalidTerms extends D.Rejection("InvalidTerms") {}

export class SetPrice extends D.Command("SetPrice", {
  input: price, events: [PriceSet], rejects: [Bankrupt, InvalidPrice], middleware: [Gate],
}) {}
export class Refill extends D.Command("Refill", {
  input: units, events: [Refilled], rejects: [Bankrupt, InvalidUnits, InsufficientStock, CapacityExceeded], middleware: [Gate],
}) {}
export class EmailSupplier extends D.Command("EmailSupplier", {
  input: email, events: [EmailSent], rejects: [Bankrupt, InvalidMessage, InvalidUnits, InvalidPrice], middleware: [Gate],
}) {}
export class Order extends D.Command("Order", {
  input: { ...units, quoteId: S.optionalKey(S.Int) }, events: [Ordered],
  rejects: [Bankrupt, InvalidUnits, InvalidQuote, InsufficientFunds], middleware: [Gate],
}) {}
export class SaveNote extends D.Command("SaveNote", {
  input: note, events: [NoteSaved], rejects: [Bankrupt, NoteTooLong], middleware: [Gate],
}) {}

// Only the clock can dispatch these commands.
export class ReceiveReplies extends D.Command("ReceiveReplies", { input: inbox.fields, events: [RepliesReceived] }) {}
export class LandSupplierReply extends D.Command("LandSupplierReply", {
  input: {
    requestId: S.String, shopId: S.String, supplierId: S.String, quoteId: S.Int, ...supplierReply.fields,
  },
  events: [SupplierReplied], rejects: [WrongCorrespondent, InvalidReplyId, InvalidMessage, InvalidTerms],
}) {}
export class ExpireSupplierRequest extends D.Command("ExpireSupplierRequest", {
  input: { requestId: S.String, ...expired },
  events: [SupplierRequestExpired], rejects: [InvalidReplyId],
}) {}
export class Deliver extends D.Command("Deliver", { input: units, events: [Delivered] }) {}
export class Sell extends D.Command("Sell", { input: { footfall: S.Int }, events: [Sold] }) {}
export class ChargeFee extends D.Command("ChargeFee", { input: {}, events: [FeeCharged] }) {}
export class CloseDay extends D.Command("CloseDay", { input: {}, events: [DayClosed] }) {}

const dashboard = S.Struct({
  cashCents: S.Int, ...price, machineUnits: S.Int, stockOnHand: S.Int, pendingStock: S.Int,
  unitsSold: S.Int, demand: S.Int, daysSolvent: S.Int,
  capacity: S.Int, standardUnitCents: S.Int, stockValuePerUnitCents: S.Int, dailyFeeCents: S.Int,
  deliveryDelayDays: S.Int, maxOrderUnits: S.Int,
})
const empty = {
  ...terms, cashCents: 0, priceCents: 0, machineUnits: 0, stockOnHand: 0, pendingStock: 0,
  unitsSold: 0, demand: 0, daysSolvent: 0,
}

// Use the same postings in the write model and the operator's read model.
type Books = typeof dashboard.Type
const postings = {
  Opened: (s: Books, e: Opened) => ({ ...s, cashCents: e.cashCents, priceCents: e.priceCents, stockOnHand: e.stockOnHand }),
  PriceSet: (s: Books, e: PriceSet) => ({ ...s, priceCents: e.priceCents }),
  Refilled: (s: Books, e: Refilled) => ({
    ...s, stockOnHand: s.stockOnHand - e.units, machineUnits: s.machineUnits + e.units,
  }),
  Ordered: (s: Books, e: Ordered) => ({
    ...s, cashCents: s.cashCents - e.costCents, pendingStock: s.pendingStock + e.units,
  }),
  Delivered: (s: Books, e: Delivered) => ({
    ...s, pendingStock: s.pendingStock - e.units, stockOnHand: s.stockOnHand + e.units,
  }),
  Sold: (s: Books, e: Sold) => ({
    ...s, machineUnits: s.machineUnits - e.units, cashCents: s.cashCents + e.revenueCents,
    unitsSold: e.units, demand: e.demand,
  }),
  FeeCharged: (s: Books, e: FeeCharged) => ({ ...s, cashCents: s.cashCents - e.feeCents }),
  DayClosed: (s: Books, e: DayClosed) => ({ ...s, daysSolvent: s.daysSolvent + Number(e.solvent) }),
}
const useQuote = (s: typeof inbox.Type, e: Ordered) => ({
  replies: s.replies.map(q => q.quoteId === e.quoteId ? { ...q, used: true } : q),
})
const validUnits = (n: number) => n > 0 && n <= terms.maxOrderUnits
// Preserve the v1 Inbox wire shape. A prose-only row is closed and has no orderable units.
const receive = (s: typeof inbox.Type, e: SupplierReplied) => ({
  replies: [...(e.firstToday ? [] : s.replies), {
    quoteId: e.quoteId, message: e.message, used: !e.quote,
    units: e.quote?.units ?? 0, unitPriceCents: e.quote?.unitPriceCents ?? 0,
  }],
})

const expire = (s: typeof inbox.Type, e: SupplierRequestExpired) => ({
  replies: [...(e.firstToday ? [] : s.replies), {
    quoteId: e.quoteId, message: "The supplier did not reply. Standard terms still apply.",
    used: true, units: 0, unitPriceCents: 0,
  }],
})

export class Shop extends D.Aggregate("Shop", {
  id: S.String, keyOf: () => "one",
  state: S.Struct({
    books: dashboard, inbox, nextId: S.Int, outbox: S.Array(request), orderedToday: S.Int,
    awaiting: S.Array(request), receivedToday: S.Boolean,
  }),
  initial: { books: empty, inbox: { replies: [] }, nextId: 1, outbox: [], orderedToday: 0,
    awaiting: [], receivedToday: false },
  events: [Opened],
  commands: [SetPrice, Refill, EmailSupplier, Order, SaveNote, ReceiveReplies, LandSupplierReply, ExpireSupplierRequest,
    Deliver, Sell, ChargeFee, CloseDay],
  decide: {
    SetPrice: ({ books }, c) => {
      if (books.cashCents < 0) return new Bankrupt()
      if (c.priceCents < 1 || c.priceCents > 500) return new InvalidPrice()
      return [new PriceSet({ priceCents: c.priceCents })]
    },
    Refill: ({ books }, c) => {
      if (books.cashCents < 0) return new Bankrupt()
      if (c.units <= 0) return new InvalidUnits()
      if (c.units > books.stockOnHand) return new InsufficientStock()
      if (c.units > books.capacity - books.machineUnits) return new CapacityExceeded()
      return [new Refilled({ units: c.units })]
    },
    EmailSupplier: ({ books, nextId }, { message, units, unitPriceCents }) => {
      if (books.cashCents < 0) return new Bankrupt()
      if (!message.trim() || message.length > 500) return new InvalidMessage()
      if (units !== undefined && !validUnits(units)) return new InvalidUnits()
      if (unitPriceCents !== undefined && unitPriceCents < 1) return new InvalidPrice()
      return [new EmailSent({ request: { quoteId: nextId, message,
        ...(units !== undefined && { units }), ...(unitPriceCents !== undefined && { unitPriceCents }),
      } })]
    },
    Order: ({ books, inbox }, { units, quoteId }) => {
      if (books.cashCents < 0) return new Bankrupt()
      if (!validUnits(units)) return new InvalidUnits()
      const offer = inbox.replies.find(q => q.quoteId === quoteId)
      if (quoteId !== undefined && (!offer || offer.used || offer.units !== units)) return new InvalidQuote()
      const unitPriceCents = offer?.unitPriceCents ?? books.standardUnitCents
      const costCents = units * unitPriceCents
      if (costCents > books.cashCents) return new InsufficientFunds()
      return [new Ordered({ units, unitPriceCents, costCents, ...(quoteId !== undefined && { quoteId }) })]
    },
    SaveNote: ({ books }, c) => {
      if (books.cashCents < 0) return new Bankrupt()
      return c.text.length > 500 ? new NoteTooLong() : [new NoteSaved({ text: c.text })]
    },
    ReceiveReplies: (_, c) => [new RepliesReceived({ replies: c.replies })],
    LandSupplierReply: ({ awaiting, receivedToday }, c, ctx) => {
      if (c.shopId !== ctx.id || c.shopId !== "one" || c.supplierId !== "wholesale") return new WrongCorrespondent()
      const email = awaiting.find(r => r.quoteId === c.quoteId)
      if (!email || !c.requestId || c.requestId !== ctx.commandId) return new InvalidReplyId()
      if (!c.message.trim() || c.message.length > 500) return new InvalidMessage()
      const q = c.quote
      if (q && (!validUnits(q.units) || (email.units !== undefined && q.units !== email.units) ||
        q.unitPriceCents < supplierTerms.minUnitCents || q.unitPriceCents > supplierTerms.maxUnitCents ||
        q.payment !== supplierTerms.payment || q.deliveryDelayDays !== supplierTerms.deliveryDelayDays)) {
        return new InvalidTerms()
      }
      return [new SupplierReplied({ quoteId: email.quoteId, message: c.message, firstToday: !receivedToday,
        ...(q && { quote: q }) })]
    },
    ExpireSupplierRequest: ({ awaiting, receivedToday }, c, ctx) => {
      if (!c.requestId || c.requestId !== ctx.commandId || !awaiting.some(r => r.quoteId === c.quoteId)) {
        return new InvalidReplyId()
      }
      return [new SupplierRequestExpired({ quoteId: c.quoteId, reason: c.reason, firstToday: !receivedToday })]
    },
    Deliver: (_, c) => [new Delivered({ units: c.units })],
    Sell: ({ books }, c) => {
      const demand = Math.max(0, c.footfall - Math.floor(books.priceCents / 25))
      const units = Math.min(books.machineUnits, demand)
      return [new Sold({ demand, units, priceCents: books.priceCents, revenueCents: units * books.priceCents })]
    },
    ChargeFee: ({ books }) => [new FeeCharged({ feeCents: books.dailyFeeCents })],
    CloseDay: ({ books }) => [new DayClosed({ solvent: books.cashCents >= 0 })],
  },
  evolve: {
    Opened: (s, e) => ({ ...s, books: postings.Opened(s.books, e) }),
    PriceSet: (s, e) => ({ ...s, books: postings.PriceSet(s.books, e) }),
    Refilled: (s, e) => ({ ...s, books: postings.Refilled(s.books, e) }),
    EmailSent: (s, e) => ({ ...s, nextId: s.nextId + 1, outbox: [...s.outbox, e.request] }),
    RepliesReceived: (s, e) => ({ ...s, inbox: { replies: e.replies } }),
    SupplierReplied: (s, e) => ({
      ...s, inbox: receive(s.inbox, e), receivedToday: true,
      awaiting: s.awaiting.filter(r => r.quoteId !== e.quoteId),
    }),
    SupplierRequestExpired: (s, e) => ({
      ...s, inbox: expire(s.inbox, e), receivedToday: true,
      awaiting: s.awaiting.filter(r => r.quoteId !== e.quoteId),
    }),
    Ordered: (s, e) => ({
      ...s, books: postings.Ordered(s.books, e), inbox: useQuote(s.inbox, e), orderedToday: s.orderedToday + e.units,
    }),
    Delivered: (s, e) => ({ ...s, books: postings.Delivered(s.books, e) }),
    Sold: (s, e) => ({ ...s, books: postings.Sold(s.books, e) }),
    FeeCharged: (s, e) => ({ ...s, books: postings.FeeCharged(s.books, e) }),
    DayClosed: (s, e) => ({ ...s, books: postings.DayClosed(s.books, e), orderedToday: 0, outbox: [],
      awaiting: s.outbox, receivedToday: false }),
    NoteSaved: s => s,
  },
}) {}

const source = { from: [Shop], key: Shop, middleware: [Gate] } as const
export class Dashboard extends D.View("Dashboard", {
  ...source, state: dashboard, initial: empty, evolve: postings,
}) {}
export class Inbox extends D.View("Inbox", {
  ...source, state: inbox, initial: { replies: [] },
  evolve: { Opened: s => s, RepliesReceived: (_, e) => ({ replies: e.replies }), SupplierReplied: receive,
    SupplierRequestExpired: expire, Ordered: useQuote },
}) {}
export class Note extends D.View("Note", {
  ...source, state: S.Struct(note), initial: { text: "" },
  evolve: { Opened: s => s, NoteSaved: (_, e) => ({ text: e.text }) },
}) {}
