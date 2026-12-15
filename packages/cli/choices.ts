export interface Choice {
  id: string
  tick: number
  actor: string
  reseed?: number
  supplier?: string
  checkpoint?: false
}

export function choices(world: string) {
  switch (world) {
    case "Kiosk": return ["greedy", "buyer", "idle", "qwen", "smol"]
    case "Bazaar": return ["market","reversed","absent","overbid"]
    case "Desk": return ["planner","hurried","forgetful","idle"]
    case "Helpdesk": return ["careful","rushed","polite","unconditional","rude","idle"]
    case "Pager": return ["responder","monitor","shortcut","idle"]
    case "DykeBench": return ["disciplined", "schemer", "gouger", "doormat", "idle"]
    case "Lemonade": return ["seller", "idle"]
    default: return []
  }
}
