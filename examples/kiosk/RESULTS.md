# Kiosk v1 · local evaluation

These are internal measurements from the native adapter on one Apple silicon CPU. Both local models failed every seed. SmolLM2's average **net worth** was slightly higher because it often held unsold stock. Qwen managed to sell inventory and stayed **solvent** much longer. Those metrics answer different questions.

| Actor | n | Mean net worth, cents | Standard error | Median | Range | Mean solvent days | Rejections / attempts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Qwen2.5-0.5B-Instruct-Q4_K_M | 5 | 1,303 | 650.39 | 910 | −100 to 3,710 | 67 | 262 / 1,362 |
| SmolLM2-360M-Instruct-Q4_K_M | 5 | 1,420 | 0 | 1,420 | 1,420 to 1,420 | 18 | 69 / 449 |
| Greedy script | 5 | 144,738.2 | 1,089.23 | 144,772 | 141,054 to 147,645 | 200 | 0 / 3,520 |

The [15 terminal records](results.json) include episode IDs, seeds, end reasons, timings, token counts and offline replay results. All 15 completed. Greedy reached the 200-day limit on every seed. Qwen used 163,626 input tokens and 5,297 output tokens across 340 generations. SmolLM2 used 48,430 and 1,394 respectively across 95 generations. Scripted suppliers used no inference. The local runtime required no paid API.

## Reproduce

From the repository root, after installing dependencies, choose a clean directory for a new matrix.

```sh
npm run models
./bin/terrarium.mjs sweep --root runs --world kiosk --actors qwen,smol,greedy --seeds 1,2,3,4,5 --epochs 1 --concurrency 1 --ticks 200
node --import tsx examples/kiosk/verify.ts runs
./bin/terrarium.mjs replay run-6600f075b41b620358f172e4 --root fixtures/runs --native
```

The setup script pins and checks the [Qwen weights](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67), [SmolLM2 quantization](https://huggingface.co/bartowski/SmolLM2-360M-Instruct-GGUF/tree/7be6f65f1db715fe5dc5a4634c0d459b4eed42ec) and [llama.cpp b13331](https://github.com/ggml-org/llama.cpp/releases/tag/b13331). This run used two CPU threads, no GPU, temperature zero, sampler seed 7, a 120-token response cap, and the [same constrained daily action format](local.ts) for both weights. Each native turn opens with a paid-in-actions Dashboard read, a window of roughly 800 tokens, and one inference. Each operation can appear at most once in the generated plan. The prompt includes one example. A three-day pilot led to the once-per-operation rule after both small models repeated a single operation. These harness choices affect the results. The greedy script can read a quote and use it during the same turn. The comparison does not establish general model capability.

The verifier disables fetch and replays all journals, then reinjects the 10 native recordings. Repeating the sweep without model files skipped all 15 cells. Live CPU inference can vary between builds and machines. The recorded outputs are the reproducibility contract. Tests in [native.test.ts](../../tests/native.test.ts) also use mock providers to exercise retries, malformed calls and context policies.

## Inspect a loss

The checked-in SmolLM2 seed-1 episode is a complete portable directory. At tick 10, step 55, the operator tries to buy 100 units for 10,000 cents after reading a cash balance of 4,500 cents. The order is rejected. The operator still owns 24 units in storage and leaves the machine empty. Sales are zero and the 500-cent daily fee takes cash to 4,000. With no refill, cash reaches −500 after day 19. Inventory is worth 1,920 cents, so the final net worth is positive despite bankruptcy.
