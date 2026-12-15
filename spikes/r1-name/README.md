# R1 · Are terrarium and the proposed npm scope free?

**No for the package. Could not determine for the scope.**

[run.mjs](run.mjs) runs public `npm view` queries for the unscoped name, bare scope, five original packages and the new candidate. It checks public search and profile pages for the original scope. No login, registration or publishing.

`terrarium` resolves to [2.1.1](https://registry.npmjs.org/terrarium/2.1.1). Bare `@terrarium` returns `EINVALIDTAGNAME`. The `core`, `actors`, `runner`, `testing` and `dashboard` packages each returned `E404`. Scope search found zero public results. Both profile pages returned HTTP 403.

**Follow-up.** The name stays Terrarium. The working package name `@manzanita/terrarium` returned `E404` on the public registry. [npm view](https://docs.npmjs.com/cli/v11/commands/npm-view/) looks up packages. [Scopes](https://docs.npmjs.com/about-scopes/) belong to user or organization names even with no public packages. Permission to publish under `@manzanita` remains unverified.

From the project root after `npm ci --ignore-scripts`, rerun with

```sh
node spikes/r1-name/run.mjs
```

[Captured output](output.txt)
