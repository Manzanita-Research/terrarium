# R2 · What overlaps, and is Inspect log export practical?

**Yes. Docs-only.**

[run.mjs](run.mjs) checks pinned upstream documentation and Inspect’s Python log types for the features reviewed. See the captured commit URLs. No framework or exporter was installed or run.

[Inspect](https://inspect.aisi.org.uk/tasks) combines dataset samples, solvers or agents, tools and scorers. Its [logs](https://inspect.aisi.org.uk/eval-logs.html) hold conversations, events, usage and scores. This overlaps evaluation and analysis. A world’s tick semantics, causal journal and fork rules would still belong to the task.

[Prime Intellect verifiers](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/overview.md) pairs tasks with a model, harness and runtime. [Stateful MCP tools and rewards](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/tasksets.md) overlap seats and graders. [Rescoring a trace](https://github.com/PrimeIntellect-ai/verifiers/blob/c06df96111ad08637754426daca0da1b183cab6e/docs/debugging.md) uses saved data after the runtime is gone. It cannot recover runtime-only checks by itself. A replayable world would still need its own state transition rules and inputs.

[Paracosm](https://github.com/framerslab/paracosm/blob/ef7949886169bb9303fcbf07adeab4f509a1d34c/README.md) is a TypeScript framework that compiles typed scenarios and produces validated run artifacts for seeded multi-agent simulations. It can fork from a saved turn and rerun the kernel’s between-turn progression without calling a model. Its replay check starts from recorded snapshots. Terrarium proposes rebuilding from the ordered commands behind role-specific action surfaces.

[Clockgrove](https://github.com/clockgrove/clockgrove/blob/869b490652671054394b4b31f6aca31c3190eab8/README.md) is a TypeScript engine that uses typed commands, refusals, events and deterministic rules for persistent agent worlds. Its local simulator verifies recorded steps and its hosted world uses a PostgreSQL event journal. The documented focus is continuity of a world. Terrarium’s proposed comparison unit is a fresh, scored episode across harnesses.

**Inspect export looks practical.** Map one scenario and model configuration to an [EvalLog](https://github.com/UKGovernmentBEIS/inspect_ai/blob/5b0fd593b6977e9a2ef33915256254cabd96cf79/src/inspect_ai/log/_log.py) and each episode to an EvalSample with ID, epoch, brief, messages, tool events, output, scores and available usage. Put seed, cut and a bundle reference in metadata. Preserve missing harness fields as unknown. Keep the replay journal separately. Validate JSON against `inspect log schema` and use `write_eval_log` or `inspect log convert` for the default `.eval` archive. Validate a round trip before promising compatibility. The export decision stays open.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node spikes/r2-prior-art/run.mjs
```

[Captured output](output.txt)
