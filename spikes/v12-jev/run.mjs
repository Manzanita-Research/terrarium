import { checkDocs } from "../check-docs.mjs"

for (const pkg of ["@effect/ai-typesafe", "@typesafe-ai/sdk"]) {
  const response = await fetch("https://registry.npmjs.org/" + pkg.replace("/", "%2f") + "/latest")
  if (!response.ok) throw new Error(pkg + " " + response.status)
  const { version, peerDependencies, engines } = await response.json()
  console.log(pkg, version, { effect: peerDependencies?.effect, node: engines?.node })
}

await checkDocs([
  ["https://effect.website/docs/v4/api/ai-typesafe", "@effect/ai-typesafe", "TypeSafeClient", "TypeSafeDecisionModel"],
  ["https://effect.website/docs/v4/api/ai-typesafe/TypeSafeDecisionModel", "jev-1.14.0"],
  ["https://raw.githubusercontent.com/Effect-TS/effect/main/packages/ai/typesafe/README.md", "TypeSafeDecisionModel.model", "jev-1.14.0", "DecisionModel.decide"],
  ["https://docs.typesafe.ai/sdk/javascript.md", "systemOne", "answers", "noul", "choice", "score"],
  ["https://openrouter.ai/docs/guides/community/jev.md", "typesafe/jev-1.14", "/api/v1/decisions"],
  ["https://openrouter.ai/docs/api/api-reference/decisions/submit-a-decisions-request.md", "questions:", "state:", "answers:", "cost:", "input_tokens:"],
  ["https://typesafe.ai/pricing", "$0.042", "million input tokens", "output tokens are free"],
  ["https://docs.typesafe.ai/cookbooks/consistency_choice_cookbook.md", "fresh `uid`", "4.0%"]
])
