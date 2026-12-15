import * as DomainEffectUI from "@alchemy.run/domain/EffectUI"
import { Teller } from "../bank.ts"

const bank = DomainEffectUI.make(Teller)
export const command = bank.Post.make({ input: { id: "a", cents: 1 }, commandId: "ui-probe" })
export const watch = bank.Balance.watch
export const layer = bank.layer
