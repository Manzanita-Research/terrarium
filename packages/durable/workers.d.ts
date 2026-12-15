// Load the module types without adding the Workers globals alongside Node's.
declare module "cloudflare:workers" {
  import { CloudflareWorkersModule } from "@cloudflare/workers-types"
  export const DurableObject:typeof CloudflareWorkersModule.DurableObject
}
