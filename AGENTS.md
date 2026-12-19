# Repository Constitution

## Scope and authority

These instructions apply to the entire repository. Before changing files, read this document, the [approved source plan](docs/roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md), the [architecture overview](docs/architecture/overview.md), the [capability model](docs/architecture/capability-model.md), the [program roadmap](docs/roadmaps/program-roadmap.md), every applicable accepted ADR, current implementation evidence, and any more-specific nested `AGENTS.md`.

Do not rely on conversation memory. Verify decisions against repository sources and current code. Accepted ADRs own architecture decisions; a newer accepted ADR may supersede an older one only through an explicit link. The approved source plan controls gaps not yet materialized in an ADR. If canonical sources conflict and ownership is unclear, stop and ask rather than silently choosing one.

## Git and approval boundaries

- Preserve staged, unstaged, untracked, and committed user work. Never clean, reset, discard, or overwrite it without explicit authorization.
- Before Git work, verify the branch, status, and exact comparison scope. Fetch only when remote freshness materially affects the approved work.
- Development of this builder repository may proceed directly on clean `main` for one approved sequential implementation stream when repository protections permit it and isolation has no material safety or coordination benefit. Use a dedicated branch and isolated worktree when implementation becomes parallel or isolation is otherwise materially useful. Repository-changing builder commands that target generated client repositories always require clean state, a dedicated branch, and one isolated-worktree execution.
- Plan approval is not final-diff approval. Stop at every roadmap gate and obtain the specified approval.
- Follow this repository’s [commit and push authorization rule](docs/governance/review-and-contribution.md#commit-and-push-authorization). Obtain explicit authority for pull-request creation, merge, deployment, publication, permission changes, production actions, external messages, and replies to review comments.
- Use small focused commits named for their actual change. Do not use branch names, commit prefixes, file names, or user-facing Git labels prefixed with `codex`.

## Stage discipline
The [current environment generation](docs/architecture/capability-model.md#current-environment-generation) governs the authored schema-2 source candidate, current lifecycle and precise executable retirement under [ADR-0020](docs/adr/0020-application-environments.md#public-environment-generation-activation). Source activation does not satisfy runtime, fixture, visual, hosted or certification acceptance. The protocol scopes delegated approvals separately for [lean application environments](docs/governance/review-and-contribution.md#lean-application-environments-delivery-exception) and the [existing capability maintenance stack](docs/governance/review-and-contribution.md#existing-capability-maintenance-stack-exception).


Implement only the approved increment. Future capabilities may be documented without creating their runtime code, packages, schemas, workflows, state, bindings, or provider resources. Do not create a production profile in P0.1, compatibility-proof functionality before P0.2, or builder packages before P0.3.

Prefer the smallest resilient change. Every changed line must trace to the approved increment or a directly required correction. Reuse existing patterns and avoid speculative abstractions, generic frameworks, and unrelated refactors. Trace the current architecture during [preparation](docs/governance/review-and-contribution.md#gate-1-preparation-evidence), [review the design](docs/governance/review-and-contribution.md#design-of-code-changes) before coding and [verify supported project extensions](docs/governance/review-and-contribution.md#test-driven-implementation).

## Functional programming discipline

Use a functional core and imperative shell. Keep domain transformations pure and function inputs immutable where practical, and confine side effects to scripts, adapters, composition roots, and other explicit boundaries. Prefer named function composition when it makes a multi-step transformation clearer. Use `map`, `filter`, `flatMap`, and `reduce` only when they express their actual collection semantics; never use `map` for side effects. Point-free style is optional, and explicit lambdas are preferred when they preserve parameter meaning, arity, or error context. `for...of`, local mutation, `Map`, `Set`, and stacks remain appropriate for early exit, ordered or asynchronous effects, graph traversal, cycle detection, and other stateful algorithms when they are clearer and safer than immutable copying or reducer-based encodings. Do not add a functional-programming runtime or lint preset solely to enforce syntax; adopt dependencies and rules only for an evidenced correctness or maintainability benefit.

## Semantic naming

Roadmap and implementation-sequencing labels describe order and provenance, not software responsibility. This includes compact phase labels such as `P2` or `PX` and named labels such as `Task 3` or `Task X`. They may appear only when sequencing or provenance is the actual subject: roadmap headings, task or approval-gate references, historical status, dated plans, implementation evidence, compatibility records, review packets, and explicitly phase-scoped invariants.

Do not use these labels in authored executable, configuration, workflow, test, fixture, template, generated content, or user-facing documentation, including comments and ordinary test or suite descriptions. Do not use them in filenames, directories, package-script or configuration keys, exported or internal identifiers, stable errors, schema identifiers or titles, CLI commands or flags, or generated paths. Name each surface for the responsibility or domain behavior it provides. Historical-document tests may construct a required label from neutral fragments while keeping their own descriptions, identifiers, and fixture names semantic.

[`scripts/check-semantic-naming.mjs`](scripts/check-semantic-naming.mjs) is the permanent repository contract for the canonical label grammar, allowed documentary paths, tracked and non-ignored untracked path enumeration, and authored-content scan. It scans user-facing Markdown by default while retaining the approved internal and provenance exemptions during program implementation. The [enforcement map](docs/architecture/enforcement-map.md) owns its gate mapping, and the [program roadmap](docs/roadmaps/program-roadmap.md) owns the end-of-program hardening boundary. Link those owners instead of copying the matcher, prefix data, or exemption list.

Do not add a temporary sequencing-labelled alias unless an approved compatibility migration names its real external consumer and exact removal gate. Rename a live surface and every direct consumer atomically under an approved plan.

## Architecture invariants

- Profiles are versioned materialized recipes. Installed capabilities become authoritative immediately after generation. [ADR-0015](docs/adr/0015-vitest-five-generation.md) owns Vitest 5 generation, dependency security successors and exact current dependency tuples and preserved historical Vitest evidence; select installed snapshots independently of new-generation defaults.
- `portfolio` is a one-page public presence; `site` is a multi-page public website; `app@0.3.0` materializes exact `app-foundation@0.3.0` plus `site-routing@0.5.0` by default so it retains the complete production-site experience.
- `app-foundation` adds backend-ready composition, request context, typed server errors, narrow provider-neutral ports, Cloudflare boundaries, and backend test infrastructure. It adds no database, queue, email provider, identity, payments, file storage, real-time infrastructure, or invented CRUD.
- Builder-core supports `app@0.3.0` project/state parsing, rendering, and state-last new-directory generation. The generated app pins `effect@4.0.0-rc.112` directly and confines Effect to application, infrastructure, composition, and delivery server modules. Builder-core, CLI, domain, presentation, client, and content code remain Effect-free. The [capability model](docs/architecture/capability-model.md#accepted-app-architecture-boundary) owns app verification, exact optional-capability addition/removal, and the CLI, transition, immutable-fixture, and remaining certification boundaries. Lifecycle execution retains its own Git, approval, ownership, reference, verification, and final-diff preconditions.
- [ADR-0016](docs/adr/0016-optional-application-persistence.md) owns optional application persistence and its finite shared descriptor versions; the [capability model](docs/architecture/capability-model.md#application-persistence-boundary) owns its lifecycle and certification limits.
- [ADR-0017](docs/adr/0017-transactional-email-resend.md) owns optional transactional email and broader current-profile foundation selection; the [email boundary](docs/architecture/capability-model.md#transactional-email-boundary) owns exact lifecycle and certification limits.
- Application persistence, Resend transactional email, background-job delivery, durable contact submissions, TOTP, passkeys, and Stripe payments remain independently selectable capabilities subject to declared dependencies.
- Presentation components are pure and receive typed data and callbacks. Domain and application code depend on narrow ports owned by the consuming boundary.
- Cloudflare types and bindings stay in Cloudflare adapters, generated configuration, integration tests, and composition roots. Semantic platform differences remain explicit.
- Never introduce a generic `PlatformService` or `ApplicationDatabase` port.
- Public packages remain ordinary replaceable dependencies. Extract a package only after the accepted evidence gate is met.
- Generated repositories remain lightweight pnpm workspaces with `apps/web`. Generate `apps/jobs` only for a concrete deployment, permission, failure, scaling, bundle, or ownership boundary.

## State and migrations

Capabilities declare delivery mode, state classifications, one removal policy, security metadata, managed surfaces, inference probes, migrations, verification, and removal/recovery requirements.

Repository-changing builder operations must infer current state, produce an approval-ready plan, transform once in isolation, verify, and re-infer. Only after those checks succeed may they update `.egeria` state and migration records and rerun state/inference verification. The resulting exact diff then requires verified-final-diff approval. Source, dependency, deployment, persistent-data, and provider rollback are separate domains.

## Copy, privacy, and accessibility

All user-visible or translatable copy originates from validated content or localization files. Domain and application code return stable identifiers rather than user-facing prose. Keep secrets, credentials, tokens, private data, recovery material, and unnecessary personal information out of source, logs, telemetry, evidence, and review packets.

Automated accessibility gates are mandatory. No WCAG conformance claim may be based only on automation. A human checklist is generated, but human evaluation gates release only when required by contract, procurement, an explicit risk decision, or a conformance claim.

Operational observability and selectable analytics are separate. Cloudflare Web Analytics is installed only through `analytics`, never through `observability`.

## Testing and review

- Use test-driven development: add a focused failing test, verify the expected RED state, implement the minimum change, and verify GREEN.
- Use Node's test runner (`node --test`) for root governance, builder-core, CLI, standards, observability, capability-certification, and generated-fixture contracts. Run the owning package script, such as `pnpm run test:builder-core`, `pnpm run test:cli`, `pnpm run test:packages`, or `pnpm run test:capability-certification`, before the broader aggregate.
- Generated client unit and component behavior belongs to the generated Vitest projects: `pnpm --dir apps/web run test:unit` uses Node and `pnpm --dir apps/web run test:component` uses jsdom. Use Playwright only for real-browser development, OpenNext/workerd preview, or separately authorized deployed journeys.
- The compatibility proof uses Vitest for its unit boundary, `createTestHarness()` for Workers-runtime integration, and Playwright for development and preview browser behavior. It is evidence, not product architecture.
- Direct adoption or use of `fast-check` is planned only with the later state/migration invariants that justify property testing. Audited transitive dependencies of a separately approved package do not authorize direct imports or property testing. Workers Vitest is planned only when a capability owns concrete Workers bindings; do not introduce either runtime early.
- Run the smallest deterministic check during each cycle and the selected suite once after a coherent change batch, including any mandatory broader gates. Do not repeat a successful expensive check against an unchanged tree.
- Select checks and their due points under the [verification protocol](docs/governance/review-and-contribution.md#selecting-verification-and-its-timing). Use `pnpm run verify:builder-kernel` for the complete current builder-kernel candidate. Its committed portfolio/site/app fixtures are immutable inputs; the fixed-root verifier installs and builds only identity-bounded temporary copies.
- Use `pnpm run verify:generated-visuals` for the opt-in retained-project OpenNext/workerd screenshot comparisons. The [capability model](docs/architecture/capability-model.md#executable-visual-regression-boundary) owns the visual matrix, baseline-update, diagnostics, and retention policy.
- Screenshot equality does not establish visual quality, human accessibility, deployed behavior, production readiness, or WCAG conformance.
- Do not claim that Node, Vitest/jsdom, static, or build checks prove real-browser, workerd, deployment, visual, translation, accessibility-conformance, production-safety, or security properties they do not exercise.
- Dispatch all [required independent reviewers](docs/governance/review-and-contribution.md#independent-review), including the additional implementation methodology reviewer for code and templates that emit code.
- Validate every finding against the current tree. Repair only evidence-backed material defects, rerun affected verification, and record all dispositions.
- Produce a review packet listing the comparison, changed files, commands and results, reviewer dispositions, risks, deferred work, and rollback/recovery. Follow the [verified-final-diff approval gate](docs/governance/review-and-contribution.md#gate-3-verified-final-diff-approval) for its approval timing.

## Canonical owners and cohesion

Assign one canonical owner to every decision, schema, workflow, invariant, and lifecycle rule. Update the canonical owner and every direct consumer in the same focused change. Never copy normative rules across surfaces when a precise link is sufficient.

Keep profile names, capability identifiers, state terminology, ADR numbers, invariant IDs, approval gates, and phase names consistent across architecture, ADRs, roadmaps, tests, evidence, and review packets. When documentation and implementation disagree, identify the canonical owner before changing either. Do not treat documentation as authoritative merely because it exists.

The [review and contribution protocol](docs/governance/review-and-contribution.md) owns the implementation lifecycle. The [enforcement map](docs/architecture/enforcement-map.md) owns the mapping from invariants to actual or planned automated gates. [Package ownership](docs/architecture/package-ownership.md) owns package visibility, APIs, responsibility, consumers, and publication boundaries. Root and nested instructions should link to those owners instead of duplicating their full procedures.

Before requesting approval for a live test, follow the [shared staging readiness procedure](docs/governance/shared-test-deployment.md#prepare-a-live-run) and check the recorded [run approval](docs/governance/review-and-contribution.md#live-run-approval-and-recovery) or [pull request decision](docs/governance/review-and-contribution.md#git-and-github-delivery-for-live-tests-and-certifications). Reuse the decision across handoffs while its scope still applies.

The current P0.2 infrastructure proof lives under [`proofs/nextjs-cloudflare`](proofs/nextjs-cloudflare/AGENTS.md); read its nested instructions and the [compatibility record](docs/compatibility/nextjs-cloudflare.md) before changing that surface.

The current P0.3 builder boundaries have more-specific instructions for [`apps/cli`](apps/cli/AGENTS.md), [`packages/builder-core`](packages/builder-core/AGENTS.md), [`packages/standards`](packages/standards/AGENTS.md), and [`packages/observability`](packages/observability/AGENTS.md). Read the applicable boundary before changing it.

Optional hosted contact follows [ADR-0018](docs/adr/0018-hosted-contact-form.md) and the [contact boundary](docs/architecture/capability-model.md#hosted-contact-form-boundary). Preserve independent Resend behavior and installed foundation/persistence verification. No live provider certification or external data disposition is implied by local implementation.

The [background job delivery boundary](docs/architecture/capability-model.md#background-job-delivery-boundary) owns current jobs generation and the historical jobs `0.2.0` operator contract. Preserve exact installed views, native delivery, pure recovery and the current jobs lifecycle refusal. Provider operations require separate authority.
