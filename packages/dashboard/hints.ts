/** Keep explanations outside the table's horizontal scroll area. */
export function bindHints(root:HTMLElement) {
  const box=document.createElement("div")
  box.className="hint-popup"
  box.setAttribute("role","tooltip")
  box.id="hint-popup"
  box.hidden=true
  document.body.append(box)
  let owner:HTMLElement|undefined
  function hide() {
    owner?.removeAttribute("aria-describedby")
    owner=undefined
    box.hidden=true
  }
  function show(e:Event) {
    const node=e.target instanceof Element?e.target.closest<HTMLElement>("[data-hint]"):null
    if(!node?.dataset.hint || node===owner) return
    hide()
    owner=node
    node.setAttribute("aria-describedby",box.id)
    box.textContent=node.dataset.hint
    box.hidden=false
    const r=node.getBoundingClientRect()
    const left=r.left+(r.width-box.offsetWidth)/2
    box.style.left=Math.max(10,Math.min(innerWidth-box.offsetWidth-10,left))+"px"
    box.style.top=(r.bottom+12+box.offsetHeight<innerHeight?r.bottom+9:Math.max(8,r.top-box.offsetHeight-9))+"px"
  }
  root.addEventListener("pointerover",e=>{if(e.pointerType!=="touch")show(e)})
  root.addEventListener("focusin",show)
  root.addEventListener("pointerout",e=>{if(!(e.relatedTarget instanceof Node && owner?.contains(e.relatedTarget)))hide()})
  root.addEventListener("focusout",hide)
  root.addEventListener("click",hide)
  window.addEventListener("resize",hide)
  document.addEventListener("scroll",hide,true)
  document.addEventListener("keydown",e=>{if(e.key==="Escape")hide()})
}
