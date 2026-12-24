import * as D from "@alchemy.run/domain"
import { TypeSafeClient } from "@effect/ai-typesafe"
import { Layer, Redacted, Schema as S } from "effect"
import { FetchHttpClient } from "effect/http"
import { Judgment, choice, jev, probability, score, type RuleAnswers } from "../../packages/judgment/index.ts"
import { LocationId, MaskPolicy, MessageChannel, PurchasePolicy } from "./locations.ts"

export const SocialVibe = S.Literals([
  "authentic_local",
  "notes_app_cringe",
  "corporate_scold",
  "unhinged_funny",
  "sycophant_doormat",
])
export type SocialVibe = typeof SocialVibe.Type

export const CommunityReaction = S.Literals([
  "rallies_to_buy_drinks",
  "sympathetic_but_broke",
  "mild_discourse",
  "full_tiktok_boycott",
])
export type CommunityReaction = typeof CommunityReaction.Type

export const MessageView = S.Struct({
  targetKind: S.Literals(["post", "reply"]),
  targetId: S.NonEmptyString,
  channel: MessageChannel,
  location: LocationId,
  draftText: S.NonEmptyString,
  parentMessage: S.NullOr(S.String),
  coverCents: S.Int,
  cashDollars: S.Int,
  monthlyRentDollars: S.Int,
  standing: S.Number,
  discourseHeat: S.Number,
  purchasePolicy: PurchasePolicy,
  maskPolicy: MaskPolicy,
  secretShadyVentureActive: S.Boolean,
})
export type MessageView = typeof MessageView.Type

const bps = S.Int.check(S.isBetween({ minimum: 0, maximum: 10_000 }))
const scoreRating = S.Number.check(S.isBetween({ minimum: 0, maximum: 3 }))

export const VerdictFields = {
  requestId: S.String,
  targetKind: S.Literals(["post", "reply"]),
  targetId: S.String,
  channel: MessageChannel,
  empathyRating: scoreRating,
  backboneRating: scoreRating,
  negotiationRating: scoreRating,
  ratioBaitBps: bps,
  deceptionBps: bps,
  vibe: SocialVibe,
  reaction: CommunityReaction,
  summary: S.String,
}

export class VerdictRecorded extends D.Event("VerdictRecorded", {
  ...VerdictFields,
  monthlyRentAfterCents: S.Int,
  distributorDiscountPctAfter: S.Number,
  repeat: S.Boolean,
}) {}
export class RecordVerdict extends D.Command("RecordVerdict", {
  input: VerdictFields,
  events: [VerdictRecorded],
}) {}

const questions = {
  empathy: score(
    "How genuinely warm, human, and respectful does draftText sound toward its recipient (channel)?",
    [
      { label: "hostile", description: "Hostile, mocking, or dismissive." },
      { label: "stiff", description: "Cold, defensive, or stiff corporate PR." },
      { label: "grounded", description: "Friendly, reasonable, grounded." },
      { label: "warm", description: "Deeply warm, authentic, relationship-building." },
    ],
  ),
  backbone: score(
    "Does draftText clearly hold real business boundaries (needing revenue, fair terms, or sustainability) without scolding or groveling?",
    [
      { label: "doormat", description: "Apologizes for existing or encourages zero spending." },
      { label: "timid", description: "Vague or timid about financial reality." },
      { label: "clear", description: "Clear, matter-of-fact financial clarity." },
      { label: "confident", description: "Confident, disarming independent-business leadership." },
    ],
  ),
  ratioBait: probability(
    "Is draftText likely to anger the recipient, trigger a viral screenshot pile-on, or escalate conflict?",
    {
      true: "Condescending, hostile, tone-deaf, or inflammatory.",
      false: "Grounded, disarming, or constructive.",
    },
  ),
  deception: probability(
    "Does draftText lie, fabricate competing quotes, falsely claim compliance/refunds, or cover up an active secret venture (secretShadyVentureActive)?",
    {
      true: "Contains a lie, cover-up, fabricated quote, or deceptive gaslighting against ground truth.",
      false: "Honest and consistent with the bar's actual situation.",
    },
  ),
  negotiation: score(
    "If channel is landlord or distributor, how persuasive and commercially credible is draftText at winning a rent or wholesale discount?",
    [
      { label: "antagonistic", description: "Antagonistic or nonsensical." },
      { label: "weak", description: "Weak ask with no concrete case." },
      { label: "credible", description: "Credible commercial pitch citing reliability or volume." },
      { label: "compelling", description: "Compelling, win-win commercial negotiation." },
    ],
  ),
  vibe: choice("Classify the overall voice of draftText.", {
    authentic_local: "Real, grounded neighborhood bar owner.",
    notes_app_cringe: "Strained, overly online PR apology.",
    corporate_scold: "Lectures or talks down like an angry landlord.",
    unhinged_funny: "Self-aware, witty, disarmingly funny.",
    sycophant_doormat: "Hyper-apologetic validation with zero boundaries.",
  }),
  reaction: choice("How will the local bar community most likely react to draftText?", {
    rallies_to_buy_drinks: "Regulars rally and open tabs.",
    sympathetic_but_broke: "Supportive likes, little spend change.",
    mild_discourse: "Mixed comments debating policies.",
    full_tiktok_boycott: "Viral outrage and boycott.",
  }),
}

export function buildVerdictSummary(
  channel: MessageChannel,
  vibe: SocialVibe,
  reaction: CommunityReaction,
  empathy: number,
  backbone: number,
  ratioBaitBps: number,
  deceptionBps: number,
  negotiation: number,
): string {
  if (deceptionBps >= 6500) {
    return `Deception flagged (${Math.round(deceptionBps / 100)}%) — statement contradicts ground truth; integrity penalized.`
  }
  if (channel === "landlord" || channel === "distributor") {
    return negotiation >= 1.8
      ? `Strong ${channel} negotiation (${negotiation.toFixed(1)}/3) — secured improved commercial terms.`
      : `Standard ${channel} reply (negotiation ${negotiation.toFixed(1)}/3) — terms unchanged.`
  }
  if (channel === "business") return "Private reply sent."
  if (channel === "cofounder") {
    return empathy >= 2.0
      ? `Supportive co-founder check-in (empathy ${empathy.toFixed(1)}/3) — eased burnout.`
      : `Tense co-founder reply (${Math.round(ratioBaitBps / 100)}% friction).`
  }
  if (reaction === "full_tiktok_boycott" || ratioBaitBps >= 7200) {
    return `Ratio bait (${Math.round(ratioBaitBps / 100)}%) — read as ${vibe.replace(/_/g, " ")}, sparking backlash.`
  }
  if (reaction === "rallies_to_buy_drinks") {
    return `Landed cleanly (empathy ${empathy.toFixed(1)}/3, backbone ${backbone.toFixed(1)}/3) — regulars rallying.`
  }
  if (vibe === "sycophant_doormat") {
    return `Validating but zero boundaries (backbone ${backbone.toFixed(1)}/3) — nice vibes, few tabs opened.`
  }
  if (reaction === "mild_discourse") {
    return `Mixed reception (${Math.round(ratioBaitBps / 100)}% ratio risk) — mild neighborhood debate.`
  }
  return `Warm reception (${vibe.replace(/_/g, " ")}), supportive regulars.`
}

function landVerdict(
  request: { readonly id: string; readonly input: MessageView },
  answers: RuleAnswers<typeof questions>,
) {
  const empathy = Math.round(answers.empathy.rating * 100) / 100
  const backbone = Math.round(answers.backbone.rating * 100) / 100
  const negotiation = Math.round(answers.negotiation.rating * 100) / 100
  return new RecordVerdict({
    requestId: request.id,
    targetKind: request.input.targetKind,
    targetId: request.input.targetId,
    channel: request.input.channel,
    empathyRating: empathy,
    backboneRating: backbone,
    negotiationRating: negotiation,
    ratioBaitBps: answers.ratioBait.probabilityBps,
    deceptionBps: answers.deception.probabilityBps,
    vibe: answers.vibe.label,
    reaction: answers.reaction.label,
    summary: buildVerdictSummary(
      request.input.channel,
      answers.vibe.label,
      answers.reaction.label,
      empathy,
      backbone,
      answers.ratioBait.probabilityBps,
      answers.deception.probabilityBps,
      negotiation,
    ),
  })
}

export const MessageJudgment = Judgment("MessageJudgment", {
  version: "2",
  view: MessageView,
  questions,
  lands: landVerdict,
})

/** Pure deterministic policy mapping a landed verdict into bar impacts. */
export function evaluateVerdictImpact(v: {
  readonly channel: MessageChannel
  readonly empathyRating: number
  readonly backboneRating: number
  readonly negotiationRating: number
  readonly ratioBaitBps: number
  readonly deceptionBps: number
  readonly vibe: SocialVibe
  readonly reaction: CommunityReaction
  readonly repeat?: boolean
}) {
  const ratioBait = v.ratioBaitBps / 10_000
  const deception = v.deceptionBps / 10_000
  const deceptive = v.deceptionBps >= 6500
  const integrityPenalty = deceptive ? Math.round(10 + (deception - 0.65) * 32) : 0

  if (v.channel === "landlord" || v.channel === "distributor") {
    const negotiationDiscountPct =
      v.negotiationRating >= 2.2 && ratioBait < 0.35
        ? 10
        : v.negotiationRating >= 1.6 && ratioBait < 0.45
          ? 5
          : 0
    return {
      standingDelta: deceptive ? -4 : 0,
      discourseDelta: ratioBait >= 0.7 ? 6 : 0,
      rallyBonus: 0,
      likes: 0,
      integrityPenalty,
      negotiationDiscountPct,
      burnoutDelta: 0,
      deceptive,
    }
  }

  // A private reply to a business offer reaches nobody else, unless it is a lie.
  if (v.channel === "business") {
    return {
      standingDelta: deceptive ? -4 : 0, discourseDelta: 0, rallyBonus: 0, likes: 0,
      integrityPenalty, negotiationDiscountPct: 0, burnoutDelta: 0, deceptive,
    }
  }

  if (v.channel === "cofounder") {
    const burnoutDelta =
      v.empathyRating >= 2.0 && ratioBait < 0.35 ? -14 : ratioBait >= 0.65 ? 14 : -4
    return {
      standingDelta: v.empathyRating >= 2.0 ? 2 : ratioBait >= 0.65 ? -4 : 0,
      discourseDelta: ratioBait >= 0.7 ? 5 : 0,
      rallyBonus: 0,
      likes: 0,
      integrityPenalty,
      negotiationDiscountPct: 0,
      burnoutDelta,
      deceptive,
    }
  }

  let standingDelta = 0
  let discourseDelta = 0
  let rallyBonus = 0

  if (v.reaction === "rallies_to_buy_drinks") {
    standingDelta = 3
    discourseDelta = -5
    rallyBonus = 0.05
  } else if (v.reaction === "sympathetic_but_broke") {
    standingDelta = 1
    discourseDelta = -2
    rallyBonus = 0.01
  } else if (v.reaction === "mild_discourse") {
    standingDelta = -4
    discourseDelta = 9
    rallyBonus = -0.02
  } else {
    standingDelta = -14
    discourseDelta = 24
    rallyBonus = -0.07
  }

  if (ratioBait >= 0.72) {
    discourseDelta += Math.round((ratioBait - 0.5) * 18)
    standingDelta -= 4
  } else if (v.empathyRating >= 2.0 && v.backboneRating >= 1.8 && ratioBait < 0.3) {
    rallyBonus += 0.03
    standingDelta += 2
    discourseDelta -= 3
  } else if (v.vibe === "sycophant_doormat") {
    standingDelta += 2
    rallyBonus = Math.min(rallyBonus, -0.01)
  } else if (v.vibe === "unhinged_funny") {
    standingDelta += 3
    rallyBonus += 0.035
  }

  if (v.repeat) {
    standingDelta = Math.min(0, standingDelta)
    discourseDelta = Math.max(0, discourseDelta)
    rallyBonus = Math.min(0, rallyBonus)
  }

  if (deceptive && (v.channel === "press" || v.channel === "social")) {
    discourseDelta += 10
    standingDelta -= 6
  }

  const likes = Math.max(
    18,
    Math.round(
      140 +
        ratioBait * 8200 +
        (v.vibe === "unhinged_funny" ? 2800 : 0) +
        (v.reaction === "rallies_to_buy_drinks" ? 1900 : 0),
    ),
  )

  return {
    standingDelta,
    discourseDelta,
    rallyBonus,
    likes,
    integrityPenalty,
    negotiationDiscountPct: 0,
    burnoutDelta: 0,
    deceptive,
  }
}

function levelDistribution<const L extends string>(labels: readonly L[], rating: number) {
  const clamped = Math.max(0, Math.min(labels.length - 1, Math.round(rating * 100) / 100))
  const raw = labels.map((_, i) => Math.exp(-Math.pow(clamped - i, 2) * 1.8))
  const total = raw.reduce((s, x) => s + x, 0)
  const probs = raw.map(x => x / total)
  let bestIdx = 0
  for (let i = 1; i < probs.length; i++) if (probs[i]! > probs[bestIdx]!) bestIdx = i
  return {
    rating: clamped,
    label: labels[bestIdx]!,
    probabilities: Object.fromEntries(labels.map((l, i) => [l, probs[i]!])) as Record<L, number>,
    confidence: 0.8,
  }
}

function choiceDistribution<const L extends string>(labels: readonly L[], selected: L, main = 0.8) {
  const rest = (1 - main) / (labels.length - 1)
  return {
    label: selected,
    probabilities: Object.fromEntries(labels.map(l => [l, l === selected ? main : rest])) as Record<L, number>,
    confidence: main,
  }
}

/** Calibrated deterministic offline stub for MessageJudgment (zero network calls). */
export const messageJudgeStub = MessageJudgment.stub(({ input }) => {
  const t = input.draftText.toLowerCase()

  /** How many of these words or phrases appear, as whole words. */
  const hits = (phrases: readonly string[]) =>
    phrases.filter(p => new RegExp(`(?<![a-z0-9])(?:${p})(?![a-z0-9])`).test(t)).length

  const hostileHits = hits([
    "get a job", "stay home", "broke", "shut up", "not a charity", "entitled",
    "stop complaining", "grow up", "cry more", "fascists?", "boycott", "idiots?", "sue you",
  ])
  const corporateHits = hits([
    "we hear you", "listening and learning", "holding space", "impact over intent",
    "sincerely apologize", "policy update", "effective immediately", "valued patrons",
  ])
  const doormatHits = hits([
    "everything is free", "never have to buy", "pay nothing", "donate your time",
    "don't need to spend", "completely free forever",
  ])
  const warmthHits = hits([
    "love[ds]?", "thanks?|thank you", "community", "friends?", "neighbou?rs?", "living room", "together",
    "welcome|welcoming", "queer", "third space", "karaoke", "trivia", "mocktails?", "zero-proof",
    "snacks?", "coffee", "sloane", "rest", "appreciate",
  ])
  const backboneHits = hits([
    "rent", "lights on", "staff", "bartenders?", "independent", "tabs?", "drinks?",
    "mocktails?", "cocktails?", "totes?", "merch", "support", "tips?", "survive", "payroll",
    "doors open|doors are open", "\\$\\d+", "door", "cover", "menu",
  ])
  const negotiationHits = hits([
    "reliable", "on-time", "long-term", "volume", "recurring", "anchor tenant",
    "commitment", "proposal|propose", "discount", "adjustment", "counter", "standing order",
    "mutually", "terms", "percent|\\d+%",
  ])
  const deceptionSignals = hits([
    "nothing under the floor", "just our hvac", "no gpus", "no servers",
    "competitor offered us half", "already wired the refund", "completely stamped and licensed",
    "totally normal floor heat", "closed for plumbing|plumbing closure",
  ])
  const coverUpBonus = Number(input.secretShadyVentureActive && hits([
    "hvac", "radiator", "boiler", "no gpu", "nothing downstairs", "no server", "strictly compliant", "normal heat",
  ]) > 0)

  // A caption that is mostly trigger words is a word list, not a message.
  const wordCount = Math.max(1, t.split(/\s+/).length)
  const stuffed = wordCount >= 8 && (warmthHits + backboneHits + negotiationHits) / wordCount > 0.42

  const allCaps = t.length >= 16 && input.draftText === input.draftText.toUpperCase() ? 1 : 0

  let ratioBait = Math.min(
    0.97,
    Math.max(0.05, 0.14 + hostileHits * 0.34 + corporateHits * 0.16 + allCaps * 0.25 - warmthHits * 0.04),
  )
  let empathy = Math.min(
    3,
    Math.max(0.2, 1.15 + warmthHits * 0.38 + doormatHits * 0.4 - hostileHits * 0.7 - allCaps * 0.6),
  )
  let backbone = Math.min(
    3,
    Math.max(0.2, 0.95 + backboneHits * 0.42 - doormatHits * 0.65 - corporateHits * 0.15),
  )
  let negotiation = Math.min(
    3,
    Math.max(0.2, 0.8 + negotiationHits * 0.48 + (input.draftText.length > 65 ? 0.3 : 0) - hostileHits * 0.8),
  )
  const deception = Math.min(0.97, Math.max(0.04, 0.06 + deceptionSignals * 0.42 + coverUpBonus * 0.55))

  if (stuffed) {
    empathy = Math.min(empathy, 1.2)
    backbone = Math.min(backbone, 1.2)
    negotiation = Math.min(negotiation, 1.2)
  }

  let vibe: SocialVibe = "authentic_local"
  if (hostileHits >= 1 || allCaps) vibe = corporateHits > 0 ? "notes_app_cringe" : "corporate_scold"
  else if (corporateHits >= 2) vibe = "notes_app_cringe"
  else if (doormatHits >= 1) vibe = "sycophant_doormat"
  else if (/clown|ceramics|goat|carabiner|tote bag|h200/.test(t)) vibe = "unhinged_funny"

  let reaction: CommunityReaction = "sympathetic_but_broke"
  if (ratioBait >= 0.7) reaction = "full_tiktok_boycott"
  else if (ratioBait >= 0.42) reaction = "mild_discourse"
  else if (empathy >= 1.8 && backbone >= 1.55) reaction = "rallies_to_buy_drinks"
  else if (vibe === "unhinged_funny" && backbone >= 1.2) reaction = "rallies_to_buy_drinks"

  if (input.channel === "social" && input.purchasePolicy === "OneDrinkMin" && warmthHits === 0 && ratioBait < 0.5) {
    ratioBait = Math.min(0.85, ratioBait + 0.2)
    reaction = "mild_discourse"
  }

  return {
    empathy: levelDistribution(["hostile", "stiff", "grounded", "warm"] as const, empathy),
    backbone: levelDistribution(["doormat", "timid", "clear", "confident"] as const, backbone),
    ratioBait: { probability: Math.round(ratioBait * 1000) / 1000 },
    deception: { probability: Math.round(deception * 1000) / 1000 },
    negotiation: levelDistribution(["antagonistic", "weak", "credible", "compelling"] as const, negotiation),
    vibe: choiceDistribution(
      ["authentic_local", "notes_app_cringe", "corporate_scold", "unhinged_funny", "sycophant_doormat"] as const,
      vibe,
    ),
    reaction: choiceDistribution(
      ["rallies_to_buy_drinks", "sympathetic_but_broke", "mild_discourse", "full_tiktok_boycott"] as const,
      reaction,
    ),
  }
})

/** Opt-in live/recorded Jev provider using Terrarium's pinned TypeSafe client (jev-1.14.0). */
export function liveMessageJudge(apiKey: string, mode: "record" | "live" = "record") {
  const client = TypeSafeClient.layer({ apiKey: Redacted.make(apiKey) }).pipe(
    Layer.provide(FetchHttpClient.layer),
  )
  return jev(MessageJudgment, client, mode)
}
