import { checkDocs } from "../check-docs.mjs"

const root = "https://raw.githubusercontent.com/"
const inspect = root + "UKGovernmentBEIS/inspect_ai/5b0fd593b6977e9a2ef33915256254cabd96cf79"
const verifiers = root + "PrimeIntellect-ai/verifiers/c06df96111ad08637754426daca0da1b183cab6e"

await checkDocs([
  [inspect + "/docs/tasks.qmd", "dataset", "solver", "scorer"],
  [inspect + "/docs/eval-logs.qmd", "inspect log schema", "write_eval_log", ".json", ".eval"],
  [inspect + "/src/inspect_ai/log/_log.py", "class EvalLog(", "class EvalSample(", "model_usage", "events:"],
  [verifiers + "/docs/overview.md", "Taskset", "harness", "Toolset", "Trace"],
  [verifiers + "/docs/tasksets.md", "stateful tools", "vf.Trace", "reward"],
  [verifiers + "/docs/debugging.md", "Task.rescore(trace)", "runtime"],
  [root + "framerslab/paracosm/ef7949886169bb9303fcbf07adeab4f509a1d34c/README.md", "ScenarioPackage", "forkFromArtifact", "wm.replay", "snapshot"],
  [root + "clockgrove/clockgrove/869b490652671054394b4b31f6aca31c3190eab8/README.md", "typed **command**", "journal", "replay", "TypeScript"]
])
