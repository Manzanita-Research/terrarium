import type { Bundle } from "../runner/types.ts"
import { at, cash, dayName, end, markers, tickFocus } from "./cursor.ts"
import { icon, score, words, type H, type Params } from "./ui.ts"

export type Point = { tick:number, value:number }
export type Line = { name:string, color:string, points:Point[], check?:boolean }
const palette = ["#17664d","#8070b5","#367a95","#966447","#926684"]
export function curves(bundle:Bundle): Line[] {
  const lines:Line[] = bundle.episode.graders.map(({name,kind},i)=>({
    name, ...(kind==="check"?{check:true}:{}), color:palette[i%palette.length], points:bundle.scores.curve.flatMap(({tick,values})=>
      values[name] == null ? [] : [{ tick, value:Number(values[name]) }]),
  }))
  if(bundle.episode.world==="Kiosk") lines.splice(1,0,{
    name:"cashCents", color:"#bf6534", points:bundle.snapshots.flatMap(({tick,visible})=>{
      const value=cash(visible)
      return value === undefined ? [] : [{tick,value}]
    }),
  })
  return lines
}
export const percent = (t:number, last:number) => 100*t/Math.max(1,last)+"%"
const valueLabel=(world:string,line:Line,n?:number)=>score(world,line.name,line.check && n!=null ? n===1 : n)
function line(h:H, data:Line, world:string, final:number, selected:number) {
  const {points, name, color} = data
  if (!points.length) return h.div.class("empty-series").children(words(name)+" unavailable")
  const values=points.map(p=>p.value)
  const max = Math.max(...values), min = Math.min(...values)
  const y = (v:number) => min===max ? 50 : 84 - (v-min)*68/(max-min)
  const path = points.map(({tick,value},i)=>
    (i===0 || points[i-1].tick!==tick-1 ? "M":"L") + 1000*tick/Math.max(final,1)+" "+y(value)).join(" ")
  const current=points.find(p=>p.tick===selected)
  const description=words(name)+" from "+valueLabel(world,data,min)+" to "+valueLabel(world,data,max)
  return h.div.class("series").style({"--series":color}).children(
    h.div.class("series-label").attr("title",description).children(
      h.span.children(h.i.class("dot"), words(name)), h.strong(valueLabel(world,data,current?.value))),
    h.div.class("series-line").attr("title",description).children(
      h.svg.attrs({viewBox:"0 0 1000 100",preserveAspectRatio:"none",role:"img","aria-label":description}).children(
        points.length>1 && points.length===points.at(-1)!.tick-points[0].tick+1 &&
        h.path.attrs({ d:path+"V100H"+1000*points[0].tick/Math.max(final,1)+"Z", fill:color, opacity:".065" }),
        min < 0 && max > 0 && h.path.attrs({d:"M0 "+y(0)+"H1000",stroke:color,opacity:".5","stroke-dasharray":"3 4",
          "vector-effect":"non-scaling-stroke"}),
        h.path.attrs({d:path,fill:"none",stroke:color,"stroke-width":"2","stroke-linecap":"round",
          "stroke-linejoin":"round","vector-effect":"non-scaling-stroke"})),
      points.map(({tick,value},i)=>tick!==selected && points[i-1]?.tick!==tick-1 &&
        points[i+1]?.tick!==tick+1 && h.span.class("handle isolated").style({left:percent(tick,final),top:y(value)+"%"})),
      current && h.span.class("handle").style({left:percent(selected,final),top:y(current.value)+"%"})))
}

export function timeline(h:H,p:Params,b:Bundle,tick:number) {
  const world=b.episode.world, final=end(b), day=dayName(world,b.episode.unitMs), data=curves(b)
  const marks=markers(b)
  const choose=(i:number) => at(p,tickFocus(b,i),i)
  const hint=(i:number)=>[day+" "+i,...data.map(l=>words(l.name)+" "+valueLabel(world,l,l.points.find(pt=>pt.tick===i)?.value))].join(" · ")
  const steps = Array.from({length:Math.min(final+1,9)},(_,i)=>Math.round(i*final/Math.max(1,Math.min(final,8))))
  const goto=(i:number)=>h.button.class("square").disabled(i<0||i>final)
    .attr("aria-label",(i<tick?"Previous ":"Next ")+day.toLowerCase()).on("click", choose(i)).children(icon(h,i<tick?"left":"right",15))
  return h.section.class("panel timeline",data.some(l=>l.check)&&"graded").children(
    h.div.class("timeline-head").children(h.h2("Score history"),
      h.div.class("legend").children(h.span("At settlement"),
        [...marks.values()].some(m=>m.rejection) && h.span.class("legend-item").children(h.i.class("flag rejection"),"Rejection"),
        [...marks.values()].some(m=>m.oracle) && h.span.class("legend-item").children(h.i.class("flag oracle"),"Oracle"),
        [...marks.values()].some(m=>m.failure) && h.span.class("legend-item").children(h.i.class("flag failure"),"Failure"),
        [...marks.values()].some(m=>m.limit) && h.span.class("legend-item").children(h.i.class("flag limit"),"Limit")),
      h.div.class("stepper").children(goto(tick-1), h.strong(day+" "+tick+" / "+final), goto(tick+1))),
    h.div.class("tracks").children(
      data.map(l=>line(h,l,world,final,tick)),
      h.div.class("cursor-area").children(
        steps.map(i=>h.i.class("ygrid").style({left:percent(i,final)})),
        h.div.class("crosshair").style({left:percent(tick,final)}),
        h.input.class("scrub").attrs({type:"range",min:"0",max:String(final),step:"1","aria-label":"Selected "+day.toLowerCase()})
          .value(String(tick)).on("input",({value})=>choose(Number(value))),
        // Accessible range input supports continuous scrubbing. Marker buttons jump to the exact call.
        [...marks].flatMap(([i,m])=> (["rejection","oracle","limit","failure"] as const).flatMap((kind,n)=>{
          const item=m[kind]
          if(!item) return []
          const label=day+" "+i+" · "+(typeof item==="string" ? words(item) : kind==="failure" ? "Failure at step "+item.step : kind==="oracle" ? item.operation : item.outcome)
          return [h.button.class("flag-button",kind).attrs({title:label,"aria-label":label})
            .style({left:percent(i,final),top:(n*16-11)+"px"})
            .on("click",typeof item==="string"?choose(i):at(p,item)).children(h.i.class("flag",kind))]
        }))),
      h.div.class("time-axis").children(
        steps.map(i=>h.button.class(i===tick && "current").attrs({title:hint(i),"aria-label":"Go to "+day.toLowerCase()+" "+i})
          .style({left:percent(i,final)}).on("click",choose(i)).children(i===0 ? "Start" : String(i)))) ))
}
