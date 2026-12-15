import assert from "node:assert/strict"
import {readFile} from "node:fs/promises"
import {Client} from "@modelcontextprotocol/sdk/client/index.js"
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js"
const c=JSON.parse(await readFile(process.env.TERRARIUM_CONNECTION,"utf8"))
const mode=process.argv[2]
if(mode==="exit") process.exit(12)
if(mode==="wait") await new Promise(resolve=>setTimeout(resolve,30000))
if(mode==="denied") {
  console.log(JSON.stringify({type:"result",subtype:"success",permission_denials:[
    {tool_name:"mcp__terrarium__Operator_Order_send",tool_use_id:"denied"},
  ]}))
  process.exit(0)
}
const client=new Client({name:"Terrarium smoke",version:"1"})
const transport=new StreamableHTTPClientTransport(new URL(c.url),{requestInit:{headers:c.headers}})
const title=c.role[0].toUpperCase()+c.role.slice(1)
const call=(name,args)=>client.callTool({name:(mode==="trader"?title:"Operator")+"_"+name,arguments:args})
try {
  await client.connect(transport)
  const {tools}=await client.listTools()
  assert.deepEqual(tools.map(t=>t.name).sort(),[...c.tools].sort())
  assert.equal(transport.protocolVersion,"2025-11-25")
  if(mode==="depart") process.exit(0)
  if(mode==="trader") {
    const bid="Bid"+title+"_send"
    const args={input:{priceCents:c.role==="saffron"?404:420},commandId:"same"}
    const end={input:{},commandId:"closed"}
    const tag="mcp__terrarium__"+title+"_"
    console.log(JSON.stringify({type:"assistant",message:{id:"one",model:"fiction",content:[
      {type:"tool_use",id:"trade",name:tag+bid,input:args},
      {type:"tool_use",id:"turn",name:tag+"EndTurn_send",input:end},
    ],usage:{input_tokens:2,output_tokens:1}}}))
    assert.ok(!(await call(bid,args)).isError)
    assert.ok(!(await call("EndTurn_send",end)).isError)
    console.log(JSON.stringify({type:"result",subtype:"success",modelUsage:{fiction:{inputTokens:8,outputTokens:4,costUSD:.002}}}))
    await client.close()
    process.exit(0)
  }
  const tag="mcp__terrarium__Operator_"
  const args={commandId:"refill",input:{units:6}}
  if(mode==="stream") {
    console.log(JSON.stringify({type:"system",subtype:"init",claude_code_version:"fixture",model:"fake"}))
    console.log(JSON.stringify({type:"assistant",message:{id:"message-1",model:"fake",content:[
      {type:"text",text:"Stock the machine."},{type:"tool_use",id:"R",name:tag+"Refill_send",input:args},
      {type:"tool_use",id:"D",name:tag+"Dashboard_get",input:{key:"one"}},
      {type:"tool_use",id:"E",name:tag+"EndTurn_send",input:{commandId:"end",input:{}}},
    ],usage:{input_tokens:8,output_tokens:5}}}))
  }
  assert.ok(!(await call("Refill_send",args)).isError)
  const r=await call("Dashboard_get",{key:"one"})
  assert.equal(r.structuredContent.value.machineUnits,6)
  const ended=await call("EndTurn_send",{commandId:"end",input:{}})
  assert.ok(!ended.isError)
  if(mode==="stream") console.log(JSON.stringify({type:"result",subtype:"success",total_cost_usd:.001,
    modelUsage:{fake:{inputTokens:8,outputTokens:5,costUSD:.001}}}))
} finally {await client.close()}
