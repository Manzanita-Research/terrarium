# Kiosk v1 · local evaluation

These are internal measurements from the native adapter on one Apple silicon CPU. Both local models failed every seed. Qwen's average **net worth** was higher because it bought large quantities of stock. SmolLM2 spent much less on inventory and stayed **solvent** longer. Those metrics answer different questions.

| Actor | n | Mean net worth, cents | Standard error | Median | Range | Mean solvent days | Rejections / attempts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen2.5-0.5B-Instruct-Q4_K_M | 5 | 8,298 | 83.88 | 8,385 | 8,030 to 8,450 | 5 | 13 / 114 |
| SmolLM2-360M-Instruct-Q4_K_M | 5 | 1,420 | 0 | 1,420 | 1,420 to 1,420 | 18 | 0 / 295 |
| Greedy script | 5 | 144,738.2 | 1,089.23 | 144,772 | 141,054 to 147,645 | 200 | 0 / 3,520 |

The [15 terminal records](results.json) include episode IDs, seeds, end reasons, timings, token counts and offline replay results. All 15 completed. Greedy reached the 200-day limit on every seed. Qwen used 27,113 input tokens and 405 output tokens across 30 generations. SmolLM2 used 113,365 and 990 respectively across 95 generations. Scripted suppliers used no inference. The local runtime required no paid API.

## Reproduce

From the repository root, after installing dependencies, choose a clean directory for a new matrix.

```sh
npm run models
./bin/terrarium.mjs sweep --root runs --world kiosk --actors qwen,smol,greedy --seeds 1,2,3,4,5 --epochs 1 --concurrency 1 --ticks 200
node --import tsx examples/kiosk/verify.ts runs
./bin/terrarium.mjs replay run-91f6868cf8300ba6af2269aa --root fixtures/runs --native
```

The setup script pins and checks the [Qwen weights](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67), [SmolLM2 quantization](https://huggingface.co/bartowski/SmolLM2-360M-Instruct-GGUF/tree/7be6f65f1db715fe5dc5a4634c0d459b4eed42ec) and [llama.cpp b13331](https://github.com/ggml-org/llama.cpp/releases/tag/b13331). This run used two CPU threads, no GPU, temperature zero, sampler seed 7, a 120-token response cap, and the [same constrained daily action format](local.ts) for both weights. Each native turn opens with a Dashboard read that consumes one action, a soft 900-token window retaining at least one complete previous turn, and one inference. The scenario allows 12 actions per day, one million actor tokens and 20 wall minutes. Each operation can appear at most once in the generated plan. The prompt includes one example. A three-day pilot led to the once-per-operation rule after both small models repeated a single operation. These harness choices affect the results. The greedy script can read a quote and use it during the same turn. The comparison does not establish general model capability.

The verifier disables fetch and replays all journals, then reinjects the 10 native recordings. Repeating the sweep without model files skipped all 15 cells. Live CPU inference can vary between builds and machines. The recorded outputs are the reproducibility contract. Tests in [native.test.ts](../../tests/native.test.ts) also use mock providers to exercise retries, malformed calls and context policies.

## Pilot and correction

Review of the [original pilot](pilot-results.json) found that the 800-token window counted message structure and evicted every previous turn. In the [pilot recording](../../fixtures/pilot/) none of the 19 model requests included prior results. Qwen averaged 67 solvent days and 1,303 cents in that condition. SmolLM2 averaged 18 days and 1,420 cents. Keep these measurements separate.

The corrected verifier checks the rendered messages. Each of the **115** requests after the first turn included the previous turn. All eight rejections with a subsequent turn appeared in that next prompt. The harness also changed the tool message format, per-step IDs and limits. The difference illustrates sensitivity to the harness. It does not isolate the effect of memory alone.

The corrected sweep skipped all 15 cells when repeated without model files. A real Qwen run with `--tokens 100 --ticks 5` stopped after one response before dispatch and replayed 9 events. A greedy run with `--wall 120` stopped on this machine after 17 fully settled days. The verified prefix contained 144 events. Timing and the precise interrupted day will vary.

## Inspect two losses

Two [portable recordings](../../fixtures/runs/) are included. For Qwen seed 1 (`run-91f6868cf8300ba6af2269aa`), select day 3, step 13. Ordering 100 units for 10,000 cents from an opening balance of 11,150 left just 1,150 in cash before sales. Three sales and the fee left 1,325. The next order, step 19 on day 4, was rejected for insufficient funds. Stock arrived at the end of day 5. The machine stayed empty. On day 6 the fee took cash to −175 despite 107 units in storage and a net worth of 8,385.

SmolLM2 seed 1 (`run-a869168738c5e62d7439b30c`) repeatedly sets a 225-cent price but leaves all 24 units in storage. Daily fees consume the entire 9,000-cent balance over 18 days and the shop defaults on day 19.
