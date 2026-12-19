# Egeria Scaffold

Egeria Scaffold builds versioned, materialized Next.js recipes for Egeria Systems projects. Generated repositories remain ordinary, understandable client-owned codebases; installed capabilities, not a live profile inheritance chain, become authoritative after generation.

[ADR-0015](docs/adr/0015-vitest-five-generation.md#patched-public-generation) records the earlier patched generation and its eleven immutable successor fixtures.

## Current implementation status

The authored source candidate uses schema `2.0.0` and `portfolio@0.12.0`, `site@0.13.0`, and `app@0.3.0`. Portfolio stays one page; site provides multiple pages; app adds server foundation to the complete site experience. Generated apps pin server-only `effect@4.0.0-rc.112`. Builder-core, CLI, domain, presentation, client and content remain Effect-free.

Generation accepts capability selections. Contact uses `--contact-form-web3forms`; booking uses `--booking-calendly --calendly-mode <link|inline|popup>`; analytics uses `--cloudflare-web-analytics`, `--google-analytics-4`, `--microsoft-clarity` with its explicit audience, `--google-search-console`, and `--looker-studio` with Google Analytics selected. Destinations belong in generated environment configuration, never CLI arguments or `.egeria` settings. Multilingual, app-only persistence, transactional email and background jobs retain their independent boolean selections. The generated `docs/environments.md` and service guides own build/runtime inputs and diagnosis.

Release still requires generated runtime/security verification, hosted consumer reconciliation and exact visual acceptance. The [certification registry](certifications/capabilities.json) records current certification status. Historical receipts apply to their original inputs. See the [canonical current generation boundary](docs/architecture/capability-model.md#current-environment-generation) for exact tuples, fixture identities and acceptance limits.

## App lifecycle and verification

Current add/remove/re-add supports contact, booking, analytics, multilingual and email on eligible profiles, plus app-only persistence. Email removal retains foundation. Jobs-bearing source and desired jobs lifecycle operations refuse. Ownership, surviving references, persistent-data review, clean isolated Git state, exact plan approval and state-last transaction safeguards remain in force.

The only incoming edges are `portfolio@0.12.0 -> app@0.3.0` and `site@0.13.0 -> app@0.3.0`, each over eight analytics/booking/multilingual subsets. Contact, email/retained-foundation, persistence and jobs-bearing sources refuse. Portfolio admission requires the new exact visual evidence and remains closed until approved. Site preserves its customized UI and locale values. Capability upgrades, portfolio-to-site and outgoing app transitions have no executable edge.

`verify:builder-kernel` owns the complete candidate suite. When both the kernel suite and fixed-root visual comparisons are required, run `pnpm run verify:builder-kernel -- --include-fixed-visuals` to run the fixed-root checks once with visual comparisons. `verify:generated-visuals` runs that fixed-root verification independently. `verify:app-transition-visuals` retains its separate transition matrix. These commands can install and execute generated dependencies and require their own runtime admission. Source parsing, deterministic tests and screenshot equality do not establish deployment, provider behavior, visual quality, translation quality, human accessibility or WCAG conformance.

To resume the fixed verifier, run `node scripts/verify-generated-skeletons.mjs --from-fixture=<identifier>` and include `--visual` when the run requires comparisons. The verifier checks all fixture sources for changes, executes from the named fixture through the end, and reports the fixtures it ran.

The pinned Linux verification jobs use [the CI Git helper](packages/builder-core/templates/common/application-environments/apps/web/scripts/prepare-ci-git.sh) to check both Debian package hashes before extraction and select Git for the child command. Requalify both packages and the runner image together when changing either pin.

## Accepted implementation history

The standards-upgrade and portfolio-to-site certification runners now refuse unsupported subjects. Current site-routing renewal covers incoming site-to-app lifecycle; the commands and outcomes below describe their historical scope.

The following acceptance records apply only to their exact prior revisions and descriptor digests. They do not certify the current app-supporting subjects. The [capability model](docs/architecture/capability-model.md#certification-coverage) records the historical subject identities and current pending boundary.

The production-site increment advances only `site` to recipe `0.11.0` and `site-routing@0.4.0`. It adds content-backed home, about, featured-work, not-found, and nested error behavior; active navigation; route metadata; sitemap and robots output; redirects; development and OpenNext/workerd browser contracts; and the exact state-last `site-routing@0.3.0` to `0.4.0` upgrade. The prior descriptor subject was certified from accepted local `fresh-scaffold` and `existing-repository-lifecycle` evidence at revision `6034d7330af912d1a1b9bcff3323ed360ebee2d0`; the historical `site-routing@0.3.0` certificate remains limited to that prior subject. Accepted transactional-lifecycle closure is integrated and reconciled. Exact `multilingual@0.1.0` was certified from accepted local `fresh-scaffold` and `existing-repository-lifecycle` evidence at revision `96b587a254cf6fc859867d6fc66c7e0c900c4cfd`; analytics, real-client generation, providers, deployment, publication, and production action remain outside this increment.

The repository constitution, architecture decisions, governance, and enforcement ownership are established. The lean package and tooling boundaries have received verified-final-diff approval. The private Next.js and Cloudflare compatibility proof passed its local, workerd, clean Ubuntu workflow, non-production deployment, Chromium, and axe checks and received verified-final-diff approval. The builder kernel has received verified-final-diff approval with executable private project/state contracts, strict codecs, hybrid ownership, read-only inference/doctor/diff, state-last new-directory generation, the private CLI, and committed golden fixtures with isolated build verification. The client-ready portfolio stage is completed through an unnumbered closure amendment: the accepted builder baseline has the exact seven-capability `portfolio`/`site` catalog at recipe `0.10.0`, materializes exact `standards@0.4.0` visual regression, implements optional Calendly initial scaffolding, installs exact `observability@0.3.0` error diagnostics, and retains the separate protected Cloudflare deployment workflow under exact `deployment-cloudflare@0.3.0`. The first existing-project lifecycle boundary now includes read-only Git eligibility inspection, deterministic `booking-calendly@0.1.0` addition and removal planning, plus exact fingerprint-gated addition transformation, migration append, and state-last persistence. At that accepted boundary, the tracked certification registry recorded exact `standards@0.4.0` as certified from the accepted local `existing-repository-lifecycle` and renewed `fresh-scaffold` evidence at evidence revision `d7f9dac6e25d5dde32015968d0912b45e73644e7` and behavior-contract digest `sha256:81bb7d1c0ee095b6411c29350fa418c8676ffa90594b848a9cc19806e08c29d4`; exact `observability@0.3.0` and `deployment-cloudflare@0.3.0` were certified. Exact `standards@0.3.0` retains only its historical renewed eight-outcome private receipt at independently reviewed descendant `ea5a8ae8a6b0aa5fd7b8bc3bab3e03a52242aee2`; that evidence cannot certify the successor subject. Deployment certification binds `fresh-scaffold`, `deployed-application`, and `cleanup-recovery` to builder evidence revision `ea5a8ae8a6b0aa5fd7b8bc3bab3e03a52242aee2`, generated revision `47eb9ef09ea412dbfcf14f69dda153fb14a0691b`, and successful exact deployment run `32315740366`. Observability certification binds all three required outcomes to exact evidence revision `bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad`, successful diagnostics run `31925083913`, and successful cleanup/recovery run `31925927776`. The private protected-staging receipt at `ee1e1df10fa2be2f09333efecd86de7f7a131d49` remains historical evidence only for the prior certified `observability@0.2.0` subject and its narrower claim. That historical certification proves only the bounded accepted synthetic journeys and recorded recovery; it does not establish ongoing provider availability, visual or performance quality, production readiness, or WCAG conformance.

The accepted implementation advances that baseline with exact fingerprint-gated Calendly addition/removal, standards upgrade, and portfolio-to-site transactions. Each executor consumes its exact accepted plan, applies one operation-specific batch in an eligible isolated worktree, verifies and re-infers before migration append and state-last persistence, and stops with exact final-diff evidence for separate approval. Pull request 47 accepted read-only standards upgrade planning at `main@138b5d712ab22016c020eb1c2a3e56e0efc89a5a`; pull request 48 accepted the exact executor at `main@af8898b533f4a7ccf08c83bd7818312a5f27c3c0`; pull requests 49 and 50 accepted portfolio-to-site transition planning and execution at `main@641db9537f5dea4911b0b727eb083f8d6d359204`; and pull request 51 accepted their private shared control persistence at `main@532a7cd6e874db13ac8c4b1d2f376abe83862772`.

The builder now generates versioned validated YAML/Markdown content, enforces static visible-copy externalization, materializes a bounded section registry, emits a responsive Tailwind interface with semantic design tokens and externalized skip-navigation copy, and generates named Vitest unit/component projects plus Playwright/axe browser-quality foundations. Unit tests use Node; component tests use jsdom, Testing Library, the actual generated `ContentPage`, and Vite's native TypeScript-path resolution. Browser checks cover development, OpenNext/workerd preview, and an explicitly supplied HTTPS deployed URL. One automatic read-only repository workflow exposes stable `scope`, `builder-and-packages`, `generated-projects`, `compatibility-proof`, and `dependency-review` jobs without secrets, deployment, publication, provider mutation, or write permissions. Conservative job-level scoping skips only irrelevant deep work, pull-request dependency review rejects moderate-or-higher runtime and development dependency changes, and reusable pnpm caches are disabled. The predecessor three-workflow topology passed GitHub Actions for exact candidate `93e4e9f6ea944329de7c47c9e8bf34382774b1f8`; that remains historical evidence, not a hosted result for the consolidated workflow. The builder also generates provider-neutral safe operational events and distinct restricted error reports, stream-bounded same-origin browser ingestion, Next.js server/browser capture, App Router local and global error boundaries, externalized recovery copy, Cloudflare Workers Logs custom logging with invocation logs disabled, version metadata, and an optional Better Stack adapter that activates only when its two secrets are configured. Workers custom records receive only bounded safe context; only the Better Stack diagnostic adapter receives bounded restricted messages and stacks. That provider-specific encoding remains behind a provider-neutral diagnostic-sink contract and composition boundary. Message and stack sanitization reduces exposure but is not a privacy guarantee, and this increment does not source-map deobfuscate stack strings. Optional analytics remains independent from observability and selects Cloudflare Web Analytics, Google Analytics 4, and Microsoft Clarity separately behind explicit opt-in consent; Search Console and Looker Studio remain operational contracts. The retained `portfolio-calendly`, `site-multilingual`, and `site-multilingual-analytics` fixtures remain immutable historical inputs alongside the base portfolio and site fixtures as representative deterministic evidence. The historical default `app` and `app-all-optional-integrations` fixtures retain app foundation and combined Calendly, multilingual, and analytics coverage. The retained-fixture verifier exercises deterministic production regeneration plus isolated public-registry install, audit/signature verification, Wrangler types, lint/typecheck, named unit/component tests, one standalone Next build followed by the OpenNext `--skipNextBuild` transform, and development/direct-workerd-preview Chromium checks for the active versioned fixture contracts under the [retained-fixture verification boundary](docs/architecture/capability-model.md#representative-immutable-app-fixtures), with actual whole-Worker execution and Effect source/build inspection for app. The visual command remains limited to the existing four profile comparisons and does not run for the multilingual fixtures, including the all-optionals app. That local evidence alone does not establish deployed/provider behavior, translation quality, visual quality, privacy completeness, or cleanup/recovery. The current app-supporting `observability@0.3.0` subject is certified from separately accepted fresh-scaffold, deployed-application and cleanup-recovery outcomes at evidence revision `9ea5dce328a9a065f71e168cb2c82ea515f54ae1`; the bounded journey does not prove durable delivery, production readiness, privacy completeness, visual quality, human accessibility, or WCAG conformance. The private protected-staging receipt remains historical evidence only for `observability@0.2.0`; its `waitUntil()` delivery remained best-effort and non-durable, Cloudflare platform/framework logs remained separate provider-controlled records, and retention and quotas remained plan-dependent.

Generated visual regression preserves the automated accessibility suite and adds four exact-pixel OpenNext/workerd comparisons: desktop and 320-pixel responsive states for each of the portfolio and site profiles. `pnpm run verify:generated-visuals` runs the retained-project comparisons; the [capability model](docs/architecture/capability-model.md#executable-visual-regression-boundary) owns the environment, baselines, update policy, diagnostics, and retention rules. Screenshot equality is narrow regression evidence, not a visual-quality, human-accessibility, deployed-behavior, production-readiness, or WCAG-conformance claim. Performance budgets are deferred by the unnumbered closure amendment and no performance claim is made; the repository records neither controlled-laboratory nor field or real-user performance evidence. Accepted-main integration of the closure amendment made the transactional lifecycle eligible; its first implemented boundary now includes read-only capability-addition/removal planning plus exact fingerprint-gated Calendly addition transformation, migration append, and state-last persistence.

The historical standards lifecycle check covered the compiled portfolio/site upgrade and refusal matrix, retained transaction prefixes, and renewed fresh-scaffold visual evidence. To reproduce the accepted check, use revision `d7f9dac6e25d5dde32015968d0912b45e73644e7` with its pinned Linux/Chromium toolchain and run `pnpm run verify:standards-lifecycle-certification -- --revision d7f9dac6e25d5dde32015968d0912b45e73644e7` from that checkout.

The historical `pnpm run verify:profile-transition-lifecycle-certification -- --revision <exact-40-character-revision>` bound a clean exact checkout to the compiled `portfolio@0.10.0` to `site@0.10.0` plan/apply/refusal matrix and the operation-specific retained-prefix, state-last, migration, final-diff, and exact-byte evidence. It is local repository-transition evidence and does not run a provider, deployment, publication, or visual-quality certification.

`pnpm run verify:content-files-certification -- --revision <exact-40-character-revision>` binds a clean exact checkout to compiled portfolio creation, state/inference agreement, the fixed generated-project verifier, strict YAML/Markdown parser behavior, and exact rendered content-derived copy. It is local fresh-scaffold evidence and does not establish another recipe, lifecycle edge, provider, deployment, visual-quality, production-readiness, or accessibility-conformance outcome.

`pnpm run verify:section-composition-certification -- --revision <exact-40-character-revision>` binds a clean exact checkout to compiled portfolio and site creation, state/inference agreement, the fixed generated-project verifier, exact Tailwind/PostCSS ownership, four typed section shapes, and focused unit/component/development-browser composition checks. It is local fresh-scaffold evidence and does not establish visual quality, arbitrary responsive quality, accessibility conformance, another recipe, lifecycle removal, deployment, provider behavior, or production readiness.

The historical `pnpm run verify:site-routing-certification -- --revision <exact-40-character-revision>` bound a clean exact checkout to compiled `site@0.11.0` creation, state/inference agreement, the fixed generated-project verifier, exact route/content ownership and fingerprints, focused component/development-browser route/navigation/metadata/crawl checks, retained OpenNext/workerd visual comparison, and the exact `site-routing@0.3.0` to `0.4.0` plan/apply/refusal/failure-prefix/state-last/final-reread lifecycle. It is local `fresh-scaffold` and `existing-repository-lifecycle` evidence and does not establish another recipe or edge, removal, automated recovery, deployment, provider behavior, publication, production readiness, visual quality, human accessibility, or WCAG conformance.

Historical acceptance covered the exact Calendly addition/removal, standards upgrade, portfolio-to-site transition, production-site routing, multilingual, and analytics planners and executors. Exact prior-digest Calendly and standards lifecycle certification was accepted, the exact portfolio-to-site transition lifecycle certificate passed at evidence revision `8098c68c82aaa35a59345706c851e8111d463111`, exact `content-files@0.4.0` was certified from accepted `fresh-scaffold` evidence at revision `f03b9f624c370728f678924ce34e5287558d2a87`, exact `section-composition@0.3.0` was certified from accepted `fresh-scaffold` evidence at revision `f74459c8833833186bb651c116ed524e51044677`, historical exact `site-routing@0.3.0` was certified from accepted `fresh-scaffold` evidence at revision `77cea944513e521939bf4de088048f67acdfbc3c`, prior-digest `site-routing@0.4.0` was certified from accepted `fresh-scaffold` and `existing-repository-lifecycle` evidence at revision `6034d7330af912d1a1b9bcff3323ed360ebee2d0`, exact `multilingual@0.1.0` was certified from the same two local evidence kinds at revision `96b587a254cf6fc859867d6fc66c7e0c900c4cfd`, and exact `analytics@0.1.0` was certified from all five required outcomes at revision `a97341ea628210b6fa713fb12461084f20c3f8da`. Descriptor admission and repository-wide `all-certified` closure passed at that historical boundary; that later historical admission covered fourteen subjects, with six certified and eight pending. The [certification registry](certifications/capabilities.json) records current renewal status. Real-client generation, every other supported edge, production provider or deployment action, credential handling, persistent-data cleanup, publication, and automated recovery remain separate.

Transactional-lifecycle closure remains approved and closed; the current site-routing certificate changes no earlier lifecycle authority.

Generated `.github/workflows/deploy.yml` requires an exact lowercase `main` revision and the fixed GitHub `production` environment. It runs the full local generated verification sequence before its only credential-bearing step, exposes only the account identifier and API token there, deploys already prepared OpenNext output, and follows with the strict HTTPS deployed Playwright/axe check. Generation does not configure GitHub/Cloudflare, access credentials, dispatch, deploy, or certify. Source, Worker/provider, route/domain, credential, and data recovery remain separate.

Canonical project documents:

- [Approved source plan](docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md)
- [Architecture overview](docs/architecture/overview.md)
- [Capability model](docs/architecture/capability-model.md)
- [Enforcement map](docs/architecture/enforcement-map.md)
- [Package ownership](docs/architecture/package-ownership.md)
- [Program roadmap](docs/roadmaps/program-roadmap.md)
- [Next.js and Cloudflare compatibility record](docs/compatibility/nextjs-cloudflare.md)
- [Executable compatibility proof](proofs/nextjs-cloudflare/)
- [Architecture decision records](docs/adr/README.md)
- [Review and contribution protocol](docs/governance/review-and-contribution.md)

Implementation evidence, review packets, and implementation plans are private local workflow artifacts. Git excludes them from ordinary tracking by default, and the repository contract scans tracked text for personal home-directory paths to reduce accidental machine-specific leakage.

For a narrow edit, run the owning test file after rebuilding its compiled inputs.
These commands check the builder contracts.

```bash
pnpm run build:builder
node --test packages/builder-core/tests/contracts.test.mjs
```

Use this command for a local smoke check across builder contracts, state
ownership, and the two public packages.

```bash
pnpm run test:quick
```

For CLI lifecycle, generation, Worker, or browser behavior, run the applicable
owning suite. Use the complete builder-kernel gate for shared changes or the
full builder candidate. See [how to select test evidence](docs/governance/review-and-contribution.md#selecting-verification-and-its-timing)
for the scope of each check.

Run the constitution contract with:

```bash
pnpm run test:constitution
```

Run the complete local compatibility proof with:

```bash
pnpm run verify:compatibility-proof
```

Run the complete approved builder-kernel gate, including deterministic fixture regeneration and isolated fixture builds, with:

```bash
pnpm run verify:builder-kernel
```

The full kernel requires `EGERIA_CLI_TEST_SCOPE` and
`EGERIA_GENERATED_FIXTURE_SHARD` to be unset, including empty values. It
refuses inherited selectors before creating its report or running checks.

The kernel runs checks serially and continues with independent work after a failure.
It prints a private report directory at startup, then records each group's outcome,
elapsed time, repair diagnostic and log location. Where available, the diagnostic
points to a validated repository-relative test or compiler location. Private child
logs retain recognized failure categories, test counts and verifier receipt
references. They filter out raw messages and assertion values. Every required
group must pass for the command to exit successfully. On interruption, the report
preserves completed rows and identifies the interrupted and unstarted groups.
Complete fixed-root observations include elapsed time per fixture operation.
The compiled CLI and fixture waits distinguish ordinary work, controlled launchers
and the separate provider creation pair. For the private advisory comparison and
its required evidence, see the [verification protocol](docs/governance/review-and-contribution.md#private-advisory-comparison).

Run the narrower package, lint, build, type, and Changeset gates with:

```bash
pnpm run verify:builder-packages
```

Run the complete local public-package release-candidate gate with:

```bash
pnpm run verify:package-release-candidate
```

Node.js `22.23.2` is pinned through `.nvmrc` and `package.json` Volta configuration. pnpm `11.28.1` is pinned through `packageManager` and exact engine policy. The executable manifests own current exact dependency versions; the [compatibility record](docs/compatibility/nextjs-cloudflare.md) owns accepted evidence snapshots, runtime distinctions, known limitations, and claim boundaries.

Package publication requires separate explicit human approval. Exact `0.1.0` and `0.2.0` releases of `@egeria-systems/standards` and exact `0.1.0` through `0.3.0` releases of `@egeria-systems/observability` are publicly available on npm. The immutable bootstrap `0.1.0` releases have registry signatures but no provenance attestations under their approved one-time exception. The `0.2.0` releases and observability `0.3.0` were published through npm OIDC trusted publishing with explicit provenance and have registry signatures and provenance attestations. Generated repositories deliberately retain exact `@egeria-systems/standards@0.1.0` while installing exact `@egeria-systems/observability@0.3.0`; public availability does not certify the current capability subject. Changesets remains the versioning and publication owner. The manual [`.github/workflows/package-release.yml`](.github/workflows/package-release.yml) workflow is the only package-publication path: it is dispatched manually with the exact `main` commit after separate explicit human approval and performs no application deployment. Local configuration and green checks never authorize publication or deployment.

## Current builder topology

- `apps/cli` remains the private thin adapter for ten commands. Unsupported historical operations return stable refusals; no new command or deployment behavior is added.
- `packages/builder-core` owns schema-2 controls, catalog and installed selection, diagnostics, rendering, operation-specific lifecycle and state-last generation. It does not migrate retired repositories or overwrite existing destinations.
- `scripts/verify-generated-skeletons.mjs` owns thirteen current fixture contracts and verifies identity-bounded copies. The [current generation boundary](docs/architecture/capability-model.md#current-environment-generation) records their generation, inspection and remaining verification.
- `packages/standards` and `packages/observability` remain ordinary replaceable public dependencies at their unchanged exact package pins.

[Package ownership](docs/architecture/package-ownership.md) owns APIs and publication boundaries. [ADR-0020](docs/adr/0020-application-environments.md#public-environment-generation-activation) owns the precise executable retirement. [Current generation](docs/architecture/capability-model.md#current-environment-generation) owns selection, lifecycle, recovery and pending acceptance; generated service guides own operator examples. No local result authorizes provider actions, deployment, publication or disposal of source, credentials or persistent data.

## License

Repository-owned source and documentation are licensed under [Apache-2.0](LICENSE). Package publication and repository visibility remain separate approval-gated actions.
