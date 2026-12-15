import { Effect } from "effect"
import { Triage, stub, ticket } from "./helpdesk.ts"

const request = { ...Triage.profile, name: Triage.name, id: "demo/T7", input: Triage.checkInput(ticket) }
const reply = await Effect.runPromise(stub.invoke(request))
const output = Triage.checkOutput(reply.output)
const command = Triage.landing(request, output)
console.log(JSON.stringify({ mode: stub.mode, output, command }, null, 2))
