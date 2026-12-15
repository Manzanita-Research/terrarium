import { Effect, Schema as S } from "effect"
import { json, Scenario, type OracleRequest, type Plan, type Provider } from "../../packages/index.ts"
import { weights, type LocalModels, type Request } from "../../packages/local/runtime.ts"
import { Caller, Quality, profiles } from "./voices.ts"
import { Helpdesk } from "./world.ts"

// Preserve the caller's immutable structured choice. A small local model selects
// the wording and the Judge generates both its own rating and rationale.
const callerGrammar=String.raw`root ::= "{\"text\":\"" yes " " confirm "\"}"
yes ::= "Yes." | "That is right." | "Sure." | "Thank you." | "Please do."
confirm ::= {{statement}} | {{alternate}}`
const judgeGrammar=String.raw`root ::= "{\"rating\":" [012] ",\"reason\":\"" [a-zA-Z] [a-zA-Z0-9 .,!?'-]{2,139} "\"}"`
const Settings=S.Struct({sha256:S.String,temperature:S.Number,seed:S.Int,max_tokens:S.Int,grammar:S.String})
function settings(grammar:string) {
  return {sha256:weights.qwen.sha256,temperature:0,seed:7,max_tokens:192,grammar}
}
export function recordedVoices(plan:Plan) {
  if(plan.world!==Helpdesk) throw Error("Expected a Helpdesk plan")
  return Scenario(Helpdesk,{...plan.data,oracles:{
    Caller:{...profiles.Caller,model:weights.qwen.model,settings:settings(callerGrammar)},
    ConversationQuality:{...profiles.ConversationQuality,model:weights.qwen.model,settings:settings(judgeGrammar)},
  }})
}

function answer(pool:LocalModels,r:OracleRequest<unknown>,prepare=(grammar:string)=>grammar) {
  return Effect.gen(function*(){
    const {sha256,grammar,...options}=S.decodeUnknownSync(Settings,{onExcessProperty:"error"})(r.settings)
    if(r.model!==weights.qwen.model || sha256!==weights.qwen.sha256) throw Error("Expected the pinned local Qwen model")
    const request:Request={...options,grammar:prepare(grammar),
      messages:[{role:"system",content:r.prompt},{role:"user",content:JSON.stringify(r.input)}]}
    const {choices,usage,model,system_fingerprint}=yield* Effect.tryPromise(signal=>pool.complete("qwen",request,signal))
    const content=choices[0].message.content
    let output:unknown
    try { output=JSON.parse(content) } catch { output=content }
    return {output,raw:json({request,response:{content,usage,model,system_fingerprint}}),
      usage:{input:usage.prompt_tokens,output:usage.completion_tokens,cached:usage.prompt_tokens_details?.cached_tokens,
        source:"reported" as const}}
  })
}

export function localVoices(pool:LocalModels):Record<string,Provider> {
  return {
    Caller:Caller.provider(r=>answer(pool,r,grammar=>{
      const {id,intent,color}=r.input.request
      const action=intent==="cancel"?"cancel":intent==="recolor"?"change to "+color:"cancel if possible, otherwise change to "+color
      // Nested quoting makes the chosen sentence a literal in the JSON string grammar.
      const literal=(s:string)=>JSON.stringify(JSON.stringify(s).slice(1,-1))
      return grammar.replace("{{statement}}",()=>literal("For "+id+", please "+action+"."))
        .replace("{{alternate}}",()=>literal("I confirm "+id+". Please "+action+"."))
    })),
    ConversationQuality:Quality.provider(r=>answer(pool,r)),
  }
}
