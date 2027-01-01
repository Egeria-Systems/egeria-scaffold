# Next.js and Cloudflare Compatibility

## Status and evidence date

**Evidence date:** 2026-08-13

This P0.2 combination is accepted after verified-final-diff approval. The original implementation candidate passed local Node.js, Next.js, OpenNext, workerd harness, preview, Ubuntu workflow, non-production Worker, Chromium, and automated accessibility checks under Node `22.23.0`.

The initial Node `22.23.2` revalidation is local-only. On 2026-08-06, the current candidate passed the frozen install, dependency audit, Next.js and OpenNext builds, workerd integration harness, development and preview browser checks, and the selected automated accessibility checks. No workflow was dispatched and no Worker was deployed for that patch update.

On 2026-08-13, Repository quality [run `31742910235`](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/31742910235) passed the complete `compatibility-proof` job for exact commit `05fc743e5e24801d6e16e2ed89a8962397272238`, proof Wrangler `4.120.1`, and its frozen lockfile. The job passed frozen installation, lint, typecheck, unit behavior, Next.js build, OpenNext build, generated Cloudflare types, Cloudflare harness integration, Chromium installation, development-browser behavior, and OpenNext-preview browser behavior. It did not deploy a Worker. Historical deployed evidence remains on Node `22.23.0` at commit `160b8ef261e69ec783ad93b7bfe69d932ba84541`, whose proof used Wrangler `4.118.0`. Neither the local, hosted, nor deployed results prove a production profile, production readiness, or WCAG conformance.

The executable proof is the private workspace at [`proofs/nextjs-cloudflare`](../../proofs/nextjs-cloudflare/). Its package manifest and the root manifest own the current exact executable versions; the current workflows own their action pins and deployment contract. Preparation evidence and the approved implementation plan remain separately reviewable as private local workflow artifacts ignored by Git.

## Current local dependency renewal

The current proof manifest selects Next.js `16.5.2` under [ADR-0015](../adr/0015-vitest-five-generation.md#schema-2-nextjs-and-undici-security-renewal). The root workspace selects modern minimatch `11.0.25` for the proof under the [matcher renewal](../adr/0015-vitest-five-generation.md#schema-2-minimatch-security-renewal). Root and proof development checks share the workspace lock, including the renewed Undici edges and the [Vite and Rolldown security renewal](../adr/0015-vitest-five-generation.md#schema-2-vite-security-renewal). The proof aligns `eslint-config-next@16.5.2` and its exact patched plugin to the installed Next minor. The proof selects OpenNext Cloudflare `1.20.20` and AWS adapter `4.2.2`, retaining Wrangler `4.148.0`, ESLint `9.39.5`, TypeScript `6.0.3` and typescript-eslint `8.70.0`. The previously reproduced Next.js client-reference manifest failure passed the exact matching-health Worker case on the renewed adapter. The preceding [parse5 and minimatch security renewal](../adr/0015-vitest-five-generation.md#schema-2-parse5-and-minimatch-security-renewal) selected `11.0.10` for the root and proof. The preceding minimatch renewal passed a frozen install, strict peer checks, the moderate audit, and verification of 843 registry signatures.

The [Glob, ws and js-yaml renewal](../adr/0015-vitest-five-generation.md#schema-2-glob-ws-and-js-yaml-security-renewal) passed the native root frozen install, strict peer checks, moderate audit and all 841 registry signature checks on 31 December 2026. The full report retained one low-severity Glob finding. Both public Glob entry points matched a fixed path using the external matcher. The released App passed local Next and OpenNext builds and the built Worker health checks. The hosted compatibility proof supplies separate runtime and browser evidence for the exact graph it exercises. The dated proof evidence below retains its original revision and inputs.

The 2026-10-22 successor selects Next `16.4.1`, OpenNext Cloudflare `1.20.12`, AWS adapter `4.1.11`, Wrangler `4.148.0` and Vitest `5.0.3`. The root/proof and eight generated lock graphs share the scoped glob correction; only the persistence graph selects Workers types `5.20261006.1` and its explicitly approved tsx/esbuild edge. [ADR-0015](../adr/0015-vitest-five-generation.md#adapter-and-scoped-glob-renewal) owns this exact dependency boundary.

The initial nine-graph renewal passed native frozen installation, peer checks, full-info audits and registry-signature checks with unchanged resolved lock hashes and zero vulnerabilities. Its signature evidence covers 800 root packages, 937 persistence packages, 904 packages in each foundation/app graph and 892 packages in each remaining portfolio/site graph. Those receipts remain bound to their original graphs.

The subsequent proof-only [ESLint alignment](../adr/0015-vitest-five-generation.md#proof-eslint-alignment) selects `eslint-config-next@16.4.1` and its exact patched plugin, with the narrowly accepted React Hooks Zod edge/peer changes. The root lock SHA-256 is `44e506c480b4f1ec8c3ab621510c1a75c41dbaae75f538032eaf6b3519b8c0b4`. Its fresh native frozen installation, release-age eligibility, peer check, full-info audit with zero vulnerabilities and all 799 registry signatures passed. The installed literal-root helper matches the unchanged canonical patch, with no direct or installed-snapshot fast-glob edge. The eight generated graphs remain unchanged.

The aligned proof passed one complete local aggregate: lint, typecheck, four unit tests, Next and OpenNext builds, unchanged generated Cloudflare types, 21 workerd integration tests, four development-browser tests and four preview-browser tests. These browser checks include their selected automated accessibility assertions; they do not establish WCAG conformance. The remaining kernel/runtime/browser/visual matrix and independent final reviews remain pending; no hosted, deployed, visual-admission or certification result is implied. Earlier failures and accepted historical evidence below remain bound to their original subjects.

## Earlier local dependency renewal

The unused-public-generation retirement candidate changed only the proof's Vitest declaration from `5.0.1` to `5.0.3` and its necessary root lock closure under [ADR-0015](../adr/0015-vitest-five-generation.md#patched-public-generation). The exact root lock SHA-256 is `06247cf74d1084578ab07cfa7e1cb58ab6c5ae5f51399a19f2146b2bef49287d`. Local frozen installation, peer checks, moderate-threshold audit (zero advisories), all 807 registry signatures, four unit tests, Next/OpenNext builds and 21 workerd integration tests passed against that candidate. OpenNext reuses the completed Next build. These local outcomes do not renew the historical browser, hosted or deployed evidence below, and supply no release or certification acceptance.

## Accepted evidence snapshot

| Surface | Exact version or value |
|---|---|
| Evidence date | `2026-08-13` |
| Repository quality run | `31742910235` |
| Implementation commit | `05fc743e5e24801d6e16e2ed89a8962397272238` |
| `pnpm-lock.yaml` SHA-256 | `71444e493ea0d4f2c2011fddcf2dd8b9b339335afafd56dd765e0c50878c126d` |
| Node.js | `22.23.2` |
| pnpm | `11.20.0` |
| Next.js | `16.3.0` |
| React / React DOM | `19.2.8` |
| OpenNext Cloudflare | `1.20.2` |
| Wrangler | `4.120.1` |
| TypeScript | `6.0.3` |
| ESLint | `9.39.5` |
| Next ESLint config | `16.3.0` |
| typescript-eslint | `8.66.0` |
| Vitest | `4.1.10` |
| Playwright | `1.62.1` |
| axe Playwright adapter | `4.12.1` |
| Cloudflare compatibility date | `2026-08-04` |

The table is the immutable package snapshot for the accepted hosted evidence named above. It does not mirror later manifest updates. A newer dependency has current compatibility evidence only from checks that ran against that exact revision until a separately approved evidence refresh replaces this snapshot.

All package versions in this snapshot are exact. Current package versions remain exact in their executable manifests. The workspace uses a one-day package maturity policy, a reviewed lifecycle-script allowlist, and range-compatible security overrides recorded in the applicable preparation evidence. The current root policy constrains `miniflare>undici` to `7.29.0` and compatible `qs` consumers to `6.16.0` without changing the accepted direct-dependency snapshot.

## Informational deployment context

The following values summarize separately accepted workflow and deployment evidence for reader orientation. They are not part of the immutable hosted package snapshot. The current workflows and shared deployment policy own the current deployment contract; the exact historical evidence identity remains recorded under [Deployment boundary](#deployment-boundary).

| Surface | Accepted or historical value |
|---|---|
| Historical deployed GitHub environment | `compatibility` |
| Historical deployed Cloudflare Worker | `egeria-scaffold-nextjs-cloudflare-proof` |
| Accepted shared GitHub environment | `test-deploy` |
| Accepted shared Cloudflare Worker | `test-deploy` |
| Accepted manual deployment checkout action | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` |
| Accepted manual deployment setup action | `pnpm/setup@84cb39b217b10273981911c288cd62326dc7c6d2` |
| Accepted manual deployment revision binding | required `expected_revision`; `refs/heads/main`; lowercase 40-hex input; `GITHUB_SHA` and checked-out `HEAD` equality |
| Accepted manual deployment checkout | `${{ github.sha }}`; full history; persisted credentials disabled |
| Accepted manual deployment pnpm cache | disabled |
| Accepted manual deployment timeout | 45 minutes |
| Deployed Node.js | `22.23.0` |
| Deployed implementation | `160b8ef261e69ec783ad93b7bfe69d932ba84541` |
| Deployed `pnpm-lock.yaml` SHA-256 | `72fab6af3a327404e287094e99438b98f7a43007765a4a9e6255cc357dd637c7` |

## What each check proves

- `pnpm run test:constitution` checks repository structure, pins, workspace privacy and boundaries, documentation links, and named architecture contracts. It does not execute Next.js or workerd.
- `test:unit` uses ordinary Vitest on Node.js to exercise copy validation and pure presentation rendering.
- `build` proves that Next.js can compile and type-check the App Router page and route and emit standalone output traced from the workspace root. It is not runtime evidence.
- `test:e2e:dev` runs the page, route, keyboard focus, 320 CSS-pixel reflow, reduced-motion, and axe smoke checks against `next dev` on Node.js.
- `build:cloudflare` remains the standalone convenience command proving that OpenNext can produce `.open-next/worker.js`. In combined verification, the preceding standalone Next output is transformed with `opennextjs-cloudflare build --skipNextBuild` so Next is not rebuilt. A successful build alone does not prove Worker execution.
- `test:integration:cloudflare` retains the HTTP runtime-report check and adds the separate [synthetic Queue topology comparison](queue-consumer-topology.md) through the same Wrangler harness. The Queue record owns its exact graph, local results, emulator discrepancy and unproved deployed boundary; it does not renew the historical acceptance snapshot above.
- `test:e2e:preview` starts OpenNext preview directly from already prepared `.open-next` output and runs the same browser and automated accessibility checks under workerd.
- `test:e2e:deployed` runs the shared smoke suite against `COMPATIBILITY_URL`. It first polls the typed runtime-report condition to tolerate edge propagation, then applies the same bounded browser and accessibility checks. The final workflow and an independent rerun both passed 4/4.

## Runtime distinctions

`next dev` runs the Next.js development path on Node.js. OpenNext build output is exercised by the Wrangler harness and preview under workerd-compatible execution. The deployed check separately exercises the non-production Cloudflare Worker.

The current automatic root workflow consolidates ordinary proof quality with repository and generated-project quality while preserving a stable `compatibility-proof` job. Reusable pnpm caches are disabled. Validated job-level scoping may skip the proof only when neither proof nor shared inputs changed; invalid revision or diff state runs it. This local/static workflow contract does not claim a hosted run, required-check configuration, or deployed result. The historical workflow and deployment evidence below remains unchanged.

The `/api/compatibility` response is a target-boundary report. It reads the configured `PROOF_ENVIRONMENT` binding through the Cloudflare adapter and returns the declared target runtime. It is not general-purpose runtime introspection and must not be used to imply that `next dev` itself runs under workerd.

## Known limitations

- OpenNext documents Node.js Middleware as unsupported for this adapter. The proof adds no middleware.
- Windows support is not guaranteed by OpenNext and has not been tested here.
- Cloudflare Worker bundle-size limits still apply; this small proof does not establish capacity for a production application.
- Cloudflare's Workers Vitest pool remains open beta and has known coverage, timer, module, and storage limitations. P0.2 deliberately uses ordinary Vitest plus Wrangler's production-Worker harness instead.
- The deployment log warned that Workers preview URLs defaulted on because `preview_urls` is not explicit in `wrangler.jsonc`; P0.2 did not require or verify a separate preview-URL policy.
- Browser smoke coverage is Chromium-only. It does not establish cross-browser compatibility.
- The deployed web proof contains one page and one API route. Separate local-only [Queue test fixtures](queue-consumer-topology.md) add no deployed consumer, production profile, builder application, data store, email, identity, payments, analytics, observability, or CRUD behavior.

## Accessibility evidence and claim boundary

The shared Playwright suite checks a selected axe ruleset, keyboard focus, 320 CSS-pixel reflow, and reduced-motion behavior against development, preview, and the deployed URL. These automated results are bounded evidence only. They do not establish WCAG conformance, human usability, assistive-technology compatibility, or a default human evaluation gate.

## Deployment boundary

Deployment is manual GitHub Actions work. GitHub Actions is the sole deployment authority. The current workflow uses the non-production `test-deploy` environment, public `DEPLOY_URL` variable, and exact `test-deploy` Worker under the eligibility, protection, serialization, lease, cleanup, and recovery rules in the [shared test deployment policy](../governance/shared-test-deployment.md).

The current manual workflow requires an explicitly approved exact lowercase 40-hex `main` revision, checks out `${{ github.sha }}` with full history and persisted credentials disabled, validates the ref, dispatch input, `GITHUB_SHA`, and checked-out `HEAD` before installation, disables the reusable pnpm cache, and bounds the job to 45 minutes. Local static validation of these controls does not prove GitHub-hosted execution, deployment, provider behavior, certification, publication, cleanup execution, or production safety.

The historical deployment evidence is unchanged: the manual workflow at [`.github/workflows/compatibility-proof.yml`](../../.github/workflows/compatibility-proof.yml) ran from `main` through the earlier `compatibility` environment. [Run `30966212691`](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/30966212691) completed successfully for exact commit `160b8ef261e69ec783ad93b7bfe69d932ba84541`, whose proof used Wrangler `4.118.0`; it deployed Worker version `fddba63e-c0e9-497e-98c4-4942461fb753` at the historical proof Worker and passed the deployed smoke suite 4/4. An independent deployed rerun also passed 4/4. These historical identities are evidence facts, not the current deployment target.

For a current run, the workflow references only `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, restricts them to the deploy-only step, publishes the previously verified OpenNext artifact to the explicit `test-deploy` target without rebuilding it under credentials, and maps `DEPLOY_URL` only to the post-deployment test interface. The shared environment may also hold the two source-specific Better Stack names allowed by the shared policy, but the compatibility workflow must not reference them. Values must never be committed or copied into logs or evidence. A run is blocked until the live environment's `main` restriction, available protection rules, bypass decision, URL-to-Worker match, credential scope and expiry, quota, and owners pass a fresh read-only preflight.

Source recovery uses a revert commit. Cloudflare rollback, clean-baseline deployment, credential disposition, legacy-environment deletion, and any Worker deletion are separate external actions and require explicit authorization. The current cleanup target is a clean compatibility baseline on the retained shared Worker, not deletion of that reusable Worker. P0.2 has no persistent data to recover.

## Revalidation triggers

Revalidate the current executable subject and current official documentation when any of these changes:

- Node.js, pnpm, Next.js, React, OpenNext, Wrangler, TypeScript, ESLint, Vitest, Playwright, or axe version;
- the Cloudflare compatibility date or a documented OpenNext/Workers limitation;
- a pinned GitHub Actions commit SHA or deployment environment contract;
- the lockfile, lifecycle-script allowlist, or transitive security override;
- a new material security advisory affecting any selected or transitive dependency.

These triggers require exact-revision executable evidence; they do not rewrite or extend the accepted snapshot automatically. Replacing the snapshot requires a separately approved record that binds one evidence date, exact commit, hosted run, and lockfile identity to the replacement matrix.

Retain this private proof as the compatibility regression canary for those changes. Retire it only when an equivalent maintained surface replaces its Node development, built-Worker, workerd preview, deployed Worker, browser, and bounded accessibility evidence. Update this record plus the architecture owners in the same approved change whenever the accepted snapshot or its ownership changes.

## Matcher and traversal security repair

The [scoped dependency repair](../adr/0015-vitest-five-generation.md#matcher-and-traversal-security-repair) pins glob `14.0.3` on its two inspected parents and modern minimatch `11.0.4`, while preserving legacy minimatch `3.1.5`. The November 4 repair supplied native lock resolution for root/proof and eight recipe families, peer checks, and checks of actual matcher, lint, minification and traversal cancellation behavior. Its compatibility proof passed four unit tests, 21 Worker integration tests, and four browser cases each against development and workerd preview. The earlier-stage candidate uses the same proof subtree, root dependency declarations, package-manager policy and reviewed lock output.

On November 6 the earlier-stage renderer reproduced the eleven public fixtures’ rendered files and selected locks. Its three internal base profiles retained their own package scripts and resolved the reviewed dependency graphs. Fresh ordinary audits passed on the installed root and all eight generated lock contexts with the existing audit policy. The original failed audits remain historical evidence. The [transition visual boundary](../architecture/capability-model.md#app-transition-visual-evidence) owns separate measurement and finite lifecycle admission.

On the original November 4 deployment candidate, the repaired generated matrix passed all eleven fixture cases, including its four eligible visual comparisons. All eight app-transition comparisons also passed on that candidate.
