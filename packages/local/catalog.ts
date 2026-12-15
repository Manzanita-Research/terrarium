export const weights = {
  qwen: { model: "Qwen2.5-0.5B-Instruct-Q4_K_M", sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db" },
  smol: { model: "SmolLM2-360M-Instruct-Q4_K_M", sha256: "2fa3f013dcdd7b99f9b237717fa0b12d75bbb89984cc1274be1471a465bac9c2" },
}

export const localPrices = {
  version: "local-api-1",
  usdPerMillion: Object.fromEntries(Object.values(weights).map(({ model }) => [model, { input: 0, output: 0 }])),
}
