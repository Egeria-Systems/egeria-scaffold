# Review and Contribution Protocol

This document is the canonical owner of the implementation lifecycle. Root and nested instructions link here instead of maintaining competing copies.
The user delegated approval and predecessor decisions separately for [lean application environments](#lean-application-environments-delivery-exception) and the [existing capability maintenance stack](#existing-capability-maintenance-stack-exception). Each exception applies only to its named stream.


## Increment request routing

Treat requests such as “implement the next logical increment,” “start the next increment,” and clear equivalents as instructions to enter this complete lifecycle, not as implementation-only shortcuts. Resolve the next eligible increment from the approved source plan, current program roadmap, accepted evidence, and repository state; then complete Gate 1 preparation, Gate 2 exact-file plan approval, test-driven implementation, the plan-authorized `@ponytail-review`, independent review, final verification and the review packet, and the Gate 3 stop.

A generic start request is not approval of an unseen Gate 2 plan or any later authority gate. Stop for every required approval at the point specified by that gate, even when the request also names implementation, commit, push, pull-request, merge, deployment, or another later action.

## Gate 1: preparation evidence

Before implementation:

1. Freeze the approved increment, comparison, expected behavior, tests, and completion criteria. When adding or materially changing behavior that adopting projects can reuse, identify a concrete choice the project needs to make and the guarantee the foundation must uphold. If the requirement fixes all behavior, explain that constraint instead of inventing an extension.
2. Verify the current branch, status, local and relevant remote refs, recent commits, manifests, tests, architecture sources, `.egeria` schemas, accepted ADRs, applicable instructions, and prior review packets. For code and templates that emit code, name the affected callers and the functions or modules that own the rule on the admitted baseline. Trace a representative path through those boundaries to any external effects. Record the design constraints, existing patterns worth reusing and any assumption that could change the approach.
3. Revalidate current official documentation and security advisories for every tool or provider the increment will execute or configure.
4. Record dated pre-acceptance evidence under the Git-ignored private local `docs/implementation-evidence/` directory, distinguishing verified facts, assumptions, limitations, and deferred proof. A separately approved, content-safe final receipt may become a tracked registry input only through an exact path exception that leaves every other private artifact ignored.
5. Present direct contradictions and genuinely blocking uncertainties in one consolidated batch. Resolve ordinary details from official sources and accepted practice without expanding scope.

### Dependency renewal preparation

For a dependency renewal, identify known applicable advisories and affected root/proof, fresh generated and retained installed dependency families in the existing preparation evidence. Include release constraints, coupled package pins and adapter compatibility. Propose compatible coupled corrections when packages must move together. Keep urgent fixes eligible independently of unrelated updates.

Use the existing verification selection to move already-due graph and inventory checks, fresh and installed catalog assertions, release intent and applicable security checks to their first stable authorized inputs. Use applicable prior receipts and the existing [dependency audit reader](../../scripts/lib/dependency-audit.mjs) for its admitted generated graphs. When either Next.js or its OpenNext adapter changes, schedule a representative built Worker check at the first stable authorized inputs for the exact candidate pair, with a successful health response as the expected result. A compatible peer range or a refused setup leaves Worker startup unproved.

Before reserving a long verification run, confirm the early evidence and the successful Worker health response when applicable, or record what remains unproved and the decision on proceeding with the approved comparison. Reconcile known imminent overlapping integration with its owner by comparing changed files, generated identities and affected verification producers. Use the accepted base when eligible, or record which obligations may need renewal. Blocking security or compatibility findings keep affected acceptance open. Preserve failed attempts and continue safe independent obligations under existing authority. Perform all remaining due checks, including per-fixture security and runtime checks, under the [verification selection rule](#selecting-verification-and-its-timing).

### Direct-predecessor gate

Every implementation or certification plan must name its direct predecessor, or `none` for the first item, and that predecessor's acceptance artifact. Before implementation, require the artifact to record explicit approval, verify its accepted revision is an ancestor of `HEAD`, and run every applicable machine admission or closure check.

A missing, pending, unapproved, non-ancestor, or ambiguous predecessor is a hard stop even when the user requests a later item. Never infer the next item by incrementing a task number; resolve it from the approved source plan and current program roadmap.

A bounded independent-work exception may change one plan's direct predecessor only when explicit human approval and a plan amendment record the accepted earlier predecessor and artifact, exact base and isolated worktree, non-overlapping scope, state that must remain unchanged, and later reconciliation boundary. The approved source plan and current program roadmap must record the same exception before implementation proceeds. An exception does not approve the independent stream, waive either stream's final-diff gate, or authorize merge, deployment, provider action, or external mutation.

Gate 1 evidence is not permission to edit implementation files or take external action.

### Initial authenticated-composition exception

For only the first complete authenticated-app delivery named in the [program roadmap](../roadmaps/program-roadmap.md#initial-authenticated-composition-staging), dependent implementation within that named composition may precede the other composition members' certification. This is a bounded composition exception, not a claim that those capabilities are independent.

Before using it, Gate 2 must freeze the accepted compatibility-spike predecessor and artifact, exact accepted base and isolated worktree, certified existing prerequisite subjects, the named capability implementation tasks, essential shared-contract changes, protected existing state and the later certification/reconciliation boundary. The canonical source plan and roadmap must record this same named exception before implementation. Internal work packages retain focused RED/GREEN checks and inspectable ownership; only the complete fresh recipe is exposed.

The exception ends at implementation acceptance. Certification tasks then follow the declared dependency graph: any changed shared prerequisite subject is accepted before a dependent identity subject. A complete generated recipe may contain other pending composition members while a task certifies its own subject; co-installation is not a declared dependency or evidence of another member's certification. Every subject retains its own task, causal assertions, comparison, review and accepted outcomes. The final composed-baseline checkpoint requires all its required subjects to be certified.

No incomplete profile, temporary selectable identity combination, inferred certificate, weakened admission/closure check or early migration/downstream implementation is authorized. Existing-repository migration, work consuming this authenticated baseline and phase closure remain gated on the complete accepted certification set; migration changes receive separate lifecycle renewal. All other Gate 1/2/3, review, security, privacy, data-safety, Git and external-action rules remain unchanged. Later deliveries do not inherit this exception.

## Gate 2: implementation-plan approval

Write an exact-file, test-driven plan under the Git-ignored private local `docs/superpowers/plans/` directory. It must define interfaces, RED/GREEN checks, focused commit boundaries, the frozen comparison, bounded `@ponytail-review` scope and rerun condition, reviewers, final verification, review-packet contents, deferred work, and recovery.

When preparation identifies a likely test-only correction, the exact-file plan may request a bounded recovery in advance. Name the triggering observation, permitted existing files, allowed change, independently expected result, preserved assertions, required evidence and renewed checks and reviews, attempt or time bound, and expiry. Perform the correction only with a matching explicit grant and preserve the original failure. An unlisted path, new file, changed public behavior, relaxed assertion, expired or exhausted grant, or additional external effect requires a separate decision. Preserve the applicable simplification and verified-final-diff approval gates.

For an agreed delivery-time pilot, freeze the eligible change class, baseline matching factors and evaluation window in the existing plan before consulting outcomes. Use existing timestamps from selection through verified-final-diff approval, retaining waits, retries, unsuccessful and still-open work. Record integration, applicable certification and downstream quality outcomes separately. One example can establish feasibility, and a delivery improvement claim requires comparable evidence across cases.

### Selecting verification and its timing

In the plan’s verification field, distinguish **before opening the PR** from **before Gate 3**. For each material failure, identify the affected entry point or consumer, an independently expected observable result, the smallest reliable check, where it runs and when it is due. Include affected fresh and installed variants, refusals, recovery, generated inputs and effects across boundaries. Freeze the selection before final results. Explain which consumers an omitted expensive group exercises and why the selected evidence covers the obligation. A mandatory broader gate takes precedence. Keep the full applicable suite when consumer reach or equivalent coverage is uncertain.

Before adding a test case, suite, harness, or trigger, name a plausible regression that escapes existing evidence, its first externally observable wrong result, and the cheapest boundary that reproduces it faithfully. Explain why an existing case cannot be extended or replaced. For expensive checks, estimate setup cost multiplied by variants and trigger frequency, include measured cost when available, and explain the required isolation and when any duplicate or temporary proof can retire. Exercise a real public example when doubles would hide an integration failure.

| Change under review | Evidence to select |
| --- | --- |
| Prose or governance | Check affected links, anchors, commands and policy consistency. Walk eligible, prohibited and ambiguous decisions when scheduling or selection changes. |
| Narrow builder or CLI logic with bounded consumers | Rebuild affected compiled inputs and exercise the focused regression, owning tests and affected compiled consumer. Select the smoke suite only when its contract, state or package checks add needed evidence. |
| Installed capability maintenance | Exercise the compiled public path and both plan and apply on affected installed tuples. Check independent expected bytes, allowed and refused operations, stale approval, effect counts and interrupted recovery. Expand coverage for an unexplained generated diff or unresolved shared renderer impact. |
| Bounded generated runtime or templates | Exercise the actual generated consumer on affected fresh and retained views, including the applicable CLI, browser, Worker or combined journey. Include determinism and fixture checks when rendering, installed selection or emitted files can change. |
| Broad shared logic, lockfile or toolchain effects, a verifier change of unknown reach, or a complete builder-candidate claim | Run the complete `pnpm run verify:builder-kernel`. Name an abbreviated suite by the checks it actually ran. |

Apply required visual, security, certification, release, protected and human checks to their subjects. Adopt a narrower default for a class of changes only after a comparison with full evidence shows it catches the material failures and the policy owner approves it. Existing approved plans retain their required coverage until their owner explicitly amends them.

Check active verification ownership and applicable receipts before starting expensive work. A narrow CLI correction can reuse unaffected fixture results once their inputs and executed cases have been verified. A shared lockfile, renderer or verifier change with uncertain consumers requires the broader applicable suite on the settled comparison. Use that required execution for initial measurements and include preparation, validation and cleanup costs. When both the kernel and fixed-root visuals are due, use `pnpm run verify:builder-kernel -- --include-fixed-visuals` on an eligible host.

Use complete ordered fixed observations, the private environment-target command and filesystem timings, and the bounded CLI and fixture wait records in the applicable group logs for measurements. Keep ordinary subprocess waits, controlled PATH launchers and the released-provider pair distinct. The enclosing group elapsed time already includes its subprocess waits. Record incomplete measurements and retained failure evidence explicitly, and establish any performance improvement through a matched comparison.

Before a full kernel, verify the approved toolchain, dependency security, source and generated identities, available work and backing storage, terminal capture and resource ownership. Get the exclusive allocation of ports 3100 and 3101 before fixed-port work and retain it through verified teardown. The command requires both `EGERIA_CLI_TEST_SCOPE` and `EGERIA_GENERATED_FIXTURE_SHARD` to be absent, including empty settings. Remove any inherited selectors before the full invocation. Standalone selection remains available for focused checks.

After a repair or restack, rebind the exact tested inputs, base interaction, applicable environment and affected cases under [Gate 3](#gate-3-verified-final-diff-approval). An interrupted fixed verification may resume with the existing `--from-fixture` selection only under an applicable approved recovery plan. Its suffix evidence requires separate verified proof of the completed prefix before the combined obligation can be accepted. Record the original exit and any approved split or recovered evidence with their own attempt identities. A full aggregate result requires all obligations from that invocation.

#### Private advisory comparison

The review controller freezes the binding scope and due checks before consulting prior attempts. Use the private `compareKernelVerification` export to record a prediction from independently verified evidence. Its initial comparison covers the ordinary complete `verify:generated-skeletons` group on identical complete inputs. All required groups appear in the report. The kernel schedule, journal and exit retain their ordinary rules. An actual omission or shortened run requires a separately reviewed policy decision.

From the repository root, prepare a private JSON input beside the existing review packet and evaluate it before dispatch.

```sh
node --input-type=module - "docs/review-packets/example-packet/kernel-advisory-input.json" <<'JS'
import { readFileSync } from "node:fs";
import { compareKernelVerification } from "./scripts/verify-builder-kernel.mjs";

const inputs = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(JSON.stringify(compareKernelVerification(inputs), null, 2));
JS
```

Supply ordinary JSON data with the following fields. Use verified lowercase SHA-256 digests for artifact and input identities, and exact 40-character Git identities for `base`, `head` and `testedTree`. Record unavailable inputs explicitly as `null`. A digest of a known empty input is valid when the controller has verified its emptiness. Keep actual private paths, credentials and environment values in their appropriate private custody.

- `execution` is `{ "kind": "full" }` for a mandatory aggregate. For an explicitly reviewed narrower selection, supply `{ "kind": "scoped", "groups": [...] }` with each required group appearing once as `{ "group": "...", "execution": "run" }` or `"execution": "outside scope"`. Incomplete or ambiguous scope requires full execution.
- `currentManifest` binds the actual base, head and tested tree and the stable comparison inputs. Supply these digest fields.
  - `trackedFilesSha256`, `untrackedFilesSha256` and `fixedRootsSha256` cover the exact relevant bytes, modes and inventories, including generated roots.
  - `producerSha256`, `testSourcesSha256`, `dependencyGraphsSha256`, `lockfilesSha256`, `patchesSha256`, `generatedControlsSha256` and `upstreamOutputsSha256` cover the producer and test inputs, their graphs and controls and any prerequisite outputs.
  - `toolchainSha256`, `platformSha256`, `configurationSha256` and `verificationPolicySha256` cover the relevant toolchain, platform, safe effective configuration and governing verification policy.
  - `expectedFixedSha256` is the SHA-256 of `JSON.stringify(expectedFixed)` for the independently frozen normalized JSON inventory. Preserve its field and array order when recording digests.
  - The ordinary pilot requires `command: "verify:builder-kernel"`, `fixedCommand: "verify:generated-skeletons"`, `mode: "ordinary"` and `selection: "complete"`. A partial selection or fixed-visual substitution cannot qualify for this pilot.
- `expectedFixed` is a separately frozen `{ fixtures, operations, cases, security }` inventory. Derive it from the current fixture contracts and actual required cases independently of any prior result. Use the canonical fixture order, and retain the exact ordered `operations` records `{ fixture, operation, disposition }`, including batch setup and source rechecks, repeated prepared-artifact operations and intentional inapplicable integrations. Each expected case is `{ fixture, operation, projectSha256, caseSha256, producerSha256, disposition, skipReasonSha256 }`, binding the suite, target or browser project, stable case identity and producer. Use `"passed"` and a null skip reason for required passes. For a reviewed permitted skip, use `"skipped"` and the digest of its exact allowed reason. Cover every applicable case and variant in each test-producing operation. The bounded pilot accepts up to 10,000 case records. For each fixture include `{ fixture, graphSha256, auditPolicySha256, signaturePolicySha256 }` in `security`, in canonical order.

When a prior attempt exists, the controller independently verifies and retains the actual journal, terminal capture, artifact identities, producer provenance and cleanup outside the writable subject. Build the remaining input fields from that verified source.

- `priorAttempt` is `{ attemptId, manifest, journal, terminal, fixedReceipts }`. Give the attempt a separate immutable digest identity. Its stable manifest follows the current shape. The normalized journal is `{ rawSha256, state: "complete", rows }` with all 15 group rows in their actual order. Each row is `{ group, status, mode, capture, cleanup, receiptSha256 }`. Record its actual status and use `capture: "complete"` and `cleanup: "confirmed"` only when independently verified. The fixed row has mode `"ordinary"` and references the actual fixed log digest. Other rows have null mode and receipt reference. The normalized terminal is `{ rawSha256, exitCode, signal, capture, cleanup, startedAt, completedAt }` with actual exit and signal, the independently verified capture and cleanup dispositions, and epoch millisecond attempt times. Preserve failed terminal results. A fully evidenced fixed group from a closed attempt can receive an advisory match even when a different group failed.
- Supply one record in `fixedReceipts` as `{ artifactSha256, producerSha256, evidence, cases, audits, signatures }`. Its artifact must bind the fixed journal row and its producer must bind the manifest. `evidence` is the complete sanitized fixed result from the group log, with `fixtures`, `workerIntegration`, `bindingIntegration`, `auditDispositions`, `appBuildEvidence` and `timings`. Retain the actual ordered projection. Supply separately attributable case outcomes using the expected case fields plus `receiptSha256` for their actual producer receipt. Record the observed `"passed"`, `"skipped"`, `"failed"`, `"flaky"` or `"cancelled"` disposition and preserve retries and ambiguous outcomes in the underlying receipt. Only matching, complete expected outcomes qualify.
- Per fixture, the separate audit and signature records share `{ fixture, graphSha256, policySha256, observedAt, receiptSha256, status }`. Audit also carries `rawExitCode`, `thresholdExitCode` and the verified `artifactDirectory` identity. Signature also carries `exitCode`. Each receipt binds its own successful operation and graph/policy. Observe each result within the admitted attempt times. Use distinct attributable audit and signature receipts for every fixture. The audit threshold must pass, including an applicable successful below-threshold result with raw exit 1. Verify each actual artifact and disposition.
- `admittedPrior` is an independently recorded `{ attemptId, manifestSha256, journalSha256, terminalSha256, fixedReceiptsSha256 }`. The four digests are the SHA-256 of the exact `JSON.stringify(...)` of their respective normalized prior objects or array. The controller creates this admission only after verifying the actual underlying raw artifacts, exact producer and provenance, capture and closure. A child receipt or a child-supplied digest provides observations only.
- `freshness` has separate `audits` and `signatures` arrays, each in canonical fixture order. Every entry is `{ fixture, graphSha256, policySha256, receiptSha256, ownerPolicySha256, validThrough }`, with an independent owner-approved freshness rule bound to the exact receipt, graph and policy. `validThrough` is the expiry in epoch milliseconds under that verified rule. Record each original policy reference, and derive freshness from the applicable owner policy and actual receipt.
- `evaluatedAt` is the actual evaluation time in epoch milliseconds. Preserve the pre-run input and prediction. Re-evaluate at acceptance with then-current independently verified freshness and time.

Record both the binding `execution` decision and the independent `prediction` for each group. A match indicates complete admissible evidence for the pilot. A miss indicates a known change, unavailable prior attempt, failure or expiry. Unproven indicates unsupported, missing, conflicting or unverified evidence. `inputIdentity` reports equality of the complete supplied manifests separately from proof, and the report includes bounded reasons and an admitted prior reference where applicable. Count actual executed obligations and approved evidence in the review packet. An explicit outside-scope decision contributes no passing result.

For a cold start, use the actual available `currentManifest` and `expectedFixed` and set `priorAttempt`, `admittedPrior` and `freshness` to null. Record any missing inputs separately. Current fixed receipts include command-level timing, fixture, integration and audit observations. Complete individual case outcome identities and separately attributable registry-signature receipts with owner-approved freshness remain unavailable from this summary. A successful full run can therefore produce an unproven future prediction with unchanged input hashes. The controller must obtain that missing direct producer evidence and a reviewed proof/adoption decision before any reuse of results shortens execution.

When a successor displaces a fixture tree, checked-in fixture reconstruction layer, recipe seed or template, list the displaced paths or link their exact manifest in the private plan and record each disposition. For retention, name the installed support commitment or direct, dynamic or documentary reader and the event that triggers review. For retirement, name the replacement, check affected readers and installed support, and verify recovery at the exact Git revision, path, file mode and bytes before proposing removal. An unknown consumer or unverified recovery source leaves the input pending. Follow the applicable retirement ADR.

Stop for explicit approval. Plan approval authorizes only the bounded local implementation and commits described by the approved plan. It does not authorize a different increment, push, pull request, merge, deployment, publication, provider mutation, production action, permission change, or external message.

### Design of code changes

Use the existing plan to explain the proposed design before requesting approval. A routine change can cite the established pattern and its check in one sentence. Carry forward preparation evidence that still applies.

- **Build on the preparation evidence.** Explain how the change fits the existing owners and callers. Identify any boundary that must move and why. Where state is involved, identify the authoritative representation and its writers.
- **Describe the mechanism.** Show how the proposed code moves data, makes decisions or changes state across supported paths. For a changed interface, identify the contract on both sides and the direction of the dependency. State where side effects run and who handles failure and recovery. Where relevant, show which valid states the types express and where runtime checks, write ordering or concurrency controls enforce the rule.
- **Apply SOLID to functions and modules.** Reuse existing mechanisms that enforce the rule. Keep responsibilities together when they change for the same reason. Justify a new abstraction or dependency with a current consumer need or concrete maintenance problem. Compare the chosen mechanism with the simplest credible alternative when the tradeoff could change the decision. Expose only what the consumer needs and preserve caller-visible inputs, results, failures and effects when replacing an implementation. Follow the [existing dependency direction for application and provider code](../architecture/overview.md#application-flow).
- **Design for the adopting project.** For each supported variation identified at Gate 1, show how the project makes its choice through a supported entry point. Name the files it adds or edits and where the foundation enforces its guarantees. Check the [ownership of each affected surface](../adr/0003-hybrid-ownership.md#decision). Prefer composing existing functions, typed data or callbacks. If the variation requires patching managed internals, resolve that design gap before promising support. Include a minimal example in the owning guide when the supported usage changes.

For example, an invitation use case could supply a recipient and localized message through the [transactional email port](../architecture/capability-model.md#transactional-email-boundary). The project adds the caller and copy. The sender declaration, server composition and provider adapter are managed. With a controlled transport, check the chosen message and verify that an uncertain outcome reaches the caller after one attempt.

For each consequential claim, derive an observable expectation from the accepted requirement or applicable predecessor evidence and name a plausible fault the check should catch. For preservation, use an independent reference for the exact input admitted at Gate 1. For example, trace an installed section choice from the verified rendering context through add and remove planning and application. All four paths can agree after dropping the choice. Compare the rendered section files with the verified pre-change bytes for that installed variant. If detection is both uncertain and material, omit the choice in a disposable copy and confirm the check fails for that reason.

During plan review, the author and any assigned reviewers walk a realistic change or failure from an affected caller through the proposed design. Check for broken guarantees, edits outside the intended boundary and avoidable complexity. Before requesting approval, record the design decision and how the planned check would expose a mistake. A routine change can use the same brief rationale above.

Resolve uncertainty that could invalidate the design before dependent coding. Pause affected work when preparation reveals a material architectural choice or evidence calls for a material design or scope change. Bring unresolved material decisions to the user. Update this increment's plan and checks, and route effects on other increments to their owners for reconciliation under existing authority. Obtain independent review in the affected scopes, then return to Gate 2 for this increment before dependent coding starts or resumes.

## Capability-certification planning

Gate 1 for a capability-certification task must produce a step-by-step human-prerequisite runbook before Gate 2 planning or execution. The runbook derives current instructions from dated official provider and platform sources rather than copying a scenario from the program roadmap.

The runbook must state either that no human setup is required and why, or identify:

1. the required account owner, account type, subscription tier, sandbox or test environment, and any eligibility or waiting period;
2. every resource the user must create and the exact least-privilege permissions or roles it needs;
3. credential names, scopes, lifetime, rotation expectations, and approved storage location without recording values in source, plans, evidence, logs, prompts, or messages;
4. callback, webhook, redirect, domain, origin, or allowlist configuration;
5. synthetic identities and data, readiness preflight, bounded polling, rate limits, quotas, possible spend, and retention;
6. step-by-step cleanup, resource deletion, credential revocation or rotation, rollback, and recovery, including the [resource disposition](#live-test-resource-disposition-and-cleanup) and verification evidence; and
7. the owner of every action, the automation boundary, and each explicit approval checkpoint.

Gate 2 then binds the current prerequisites to the smallest supported generated-project baseline, exact compiled-CLI operation, local controlled-dependency tests, any conditionally required protected-staging or provider journey, success and failure evidence, cleanup, evidence retention, and rerun triggers. If no human setup is required, document why. The approved implementation plan covers local work. Each external action remains separately authorized through its named grant, including provider setup, credential use, deployment, spending, messages, and changes to external or persistent state.

Use the existing verification selection and review packet to plan qualification for each new certification or recertification. In preparation, identify the causal checks, their inputs and dependencies, the available runner and resource capacity, and observed costs when available. In the plan, schedule cheap checks that detect otherwise late failures before protected or expensive work. Run independent groups in parallel when the elapsed time saved justifies the extra setup. Demonstrate complete coverage without counting the same case twice. Keep dependent operations ordered and preserve every protection, approval, exclusive resource and required case. Explain any checks that must run only under protection.

Reuse an existing result only when the verification rules admit its producer, coverage, exact inputs, target, environment, freshness and authority. Record actual coverage, failures and retries in the existing packet. When comparable timings are available, record total elapsed time, qualification, queue and review waits, protected work and total runner time separately. Conditional recovery continues under its existing grant. A continuation that creates a new effect still needs its forward checks. A failed qualification or changed revision does not prevent authorized containment of an already attempted effect. Protected manual workflows use the [existing staging qualification and readiness rules](shared-test-deployment.md#certification-qualification).

The [approved source plan](../roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md) owns which capability deliveries require a separate certification task. This protocol owns how each task prepares, plans, obtains approval, and separates local proof from external outcomes.

Manual stateless non-production journeys may use the repository's [shared test deployment](shared-test-deployment.md) only after its eligibility, protection, exclusive-lease, credential, cleanup, and recovery gates pass. The same policy names the separate protected staging boundaries for other journeys. Apply [live-run approval and recovery](#live-run-approval-and-recovery) to every live step of a certification.

### Certification registry and evidence

The tracked registry is [`certifications/capabilities.json`](../../certifications/capabilities.json); builder-core owns its strict schema and pure gate semantics. After building the private package, use these exact repository commands:

```sh
pnpm run check:capability-certification
pnpm run check:private-capability-certification
node scripts/check-capability-certification.mjs --closure all-certified
pnpm run verify:booking-calendly-certification
```

To reproduce the historical standards lifecycle check, use its [recorded command and revision](../../README.md#accepted-implementation-history). [ADR-0020](../adr/0020-application-environments.md#early-retirement-of-unused-public-generations) records its retirement.

Admission must pass for a builder candidate. The clean-checkout command validates the tracked registry, descriptor subjects, required evidence kinds, status transitions, and full `all-certified` closure. Private local plans and pre-acceptance receipts remain required workflow inputs but are not repository or CI inputs. A registry-cited final receipt may be tracked only after explicit acceptance and content-safe review; before updating the tracked registry, certification work must still run `check:private-capability-certification` in the workspace that holds the complete private artifact set for every record changed by the candidate. The local gate compares exact records with the accepted `origin/main` merge base and validates only additions or changes; if that baseline is unavailable or unreadable, it fails conservatively by validating every record. This keeps already-accepted historical records under tracked admission/closure without requiring later worktrees to recreate private artifacts or direct ancestry lost through an approved squash merge. For each changed record, the gate validates plan/receipt presence and content through builder-core and verifies evidence-producing revisions against the candidate's checked Git ancestry. Passed evidence metadata must match its capability, descriptor subject, evidence-producing revision, and explicit outcome. Each receipt must declare completed status, no unresolved prompt fields, an affirmative overall reviewer decision, and affirmative review of the recorded outcome. Run `all-certified` closure for the named phase or release and treat its rejecting exit as a stop, not a warning. The local Calendly receipts declare only `fresh-scaffold` and `existing-repository-lifecycle`; relabeling or incompletely reviewing them cannot prove protected staging, provider confirmation, cancellation, cleanup, or recovery outcomes.

## Live-run approval and recovery

Apply this protocol to every repository-governed non-production live test against a deployed target or a live provider's test resource. It covers compatibility and smoke tests, protected capability and synthetic journeys, and their diagnostics, continuations and recovery operations. The [live workflow index](shared-test-deployment.md#live-workflow-index) routes the repository's current workflows to their owning procedures. Source-plan approval, production operations, publication and certification outcome acceptance follow their own gates.

Use the [Git and GitHub delivery approval](#git-and-github-delivery-for-live-tests-and-certifications) for the related repository work.

The [unattended Clarity staging boundary](shared-test-deployment.md#unattended-clarity-staging-certification) defines the single synthetic exercise that can use a verified owner-issued standing grant for bounded non-destructive staging effects. Require the dedicated target, trusted admission, verified closure and separate acceptance described there. Every other live workflow or manual exception follows its ordinary approval path. Production, destructive actions and environment, permission or credential changes retain their explicit human decisions.

For the ordinary approval path, use the [readiness check](shared-test-deployment.md#prepare-a-live-run) before asking for launch approval. It reuses current staging, ownership, credential-expiry and disposition records, checks the latest eligible revision, and reports remaining setup blockers together. Where preparatory dispatch is already authorized, follow the exact first attempt to its pending GitHub environment review before asking for the one run decision. Checks that need protected credentials run in their authorized job or owner path.

One explicit human decision may authorize a non-production live test and its individually listed external actions. Before approval, record the exact revision, workflow, environment, provider account and resources, synthetic data, credential scopes, spend limit, time window, permitted attempts, and required evidence. List the actual effects, including any dispatch, corrective writes, containment, restart or continuation, cleanup, and deletion. Give each action an owner, a verifiable target and preconditions, and an observable result. When a temporary resource does not yet exist, bind its approved account, type, and creation parameters and capture its exact identity from the provider at creation. Approval expires with the recorded window or admission limits.

For a conditional recovery step whose identity becomes available during the run, bind the allowed action in advance to the original approved run, its exact revision and the identity fields in a verified receipt or provider readback. Confirm that binding and the applicable job preconditions before dispatch or mutation. A different revision or an action outside the recorded grant needs explicit approval for the changed scope. Reuse verified evidence and separate action grants whose conditions and authority still match. Follow the owning procedure where an approval must follow new evidence.

When dispatch is already explicitly authorized, the GitHub environment reviewer can serve as the live-run approver if they have authority for every listed action and explicitly approve the recorded scope. Record that decision and its scope against the run alongside the environment review. Follow [ADR-0011](../adr/0011-github-actions-deployment-authority.md) and the applicable environment rules. One decision for the listed actions satisfies their run authorization. Proceed within that scope through preflight, bounded observation and retries, recovery, and cleanup without requesting confirmation for each step. For workflows using native environment approval, each protected job, including a separately dispatched cleanup or continuation, must pass its own GitHub environment review and workflow admission checks.

If an outcome is uncertain, reconcile the exact resource and effect with provider readback before retrying or applying a correction. Apply preapproved containment when the exact target and that action's own safety conditions are verified. A retry requires confirmed eligibility under the approved conditions, such as a verified correction or a bounded read-only retry for a transient failure. For a destructive restore, record a distinct conditional grant for the exact isolated test resource, verified recovery point, intended overwrite, quiescence and attempt limit. The same human decision may explicitly approve that grant up front. Stop forward writes when the identity, prior effect, recovery preconditions, or authority cannot be established. Report once at verified closure or when a blocker prevents further safe progress, including unresolved provider state, expired authority, or a decision outside the grant. Record the corrective actions and their outcomes, verified containment, and what is needed to resume.

Prefer renewable short-lived or federated credentials where supported. For a dedicated provider token needed across multiple days, use 72 hours by default when that covers the approved run, recovery, and closure within the provider's limits. Set a fixed provider expiry, use the narrowest non-production scope and the approved secret store, and reserve time for closure. Provider retention and the recorded run authority govern when actions may run. Revoke the dedicated credential at the provider when the approved live work and its required readback are complete, or at the end of the approved window. Remove its run-only secret entries and record verified revocation or expiration and any unresolved disposition. Use shared credentials only under their recorded ownership and rotation decisions.

### Live-test resource disposition and cleanup

Keep the resource inventory in the existing private runbook and record its final disposition in the run's review packet. For each provider resource, temporary credential or access grant, and local resource, record the owner, exact identity or approved creation parameters, whether it pre-existed or was created by the run, the approved disposition and its source, and how to verify the result. Record provider creation and deletion evidence with identities kept in the approved private record. An owned browser context or scratch directory can share one entry when all its contents have the same disposition.

- **Reusable:** Carry forward explicit keep or reuse decisions from the approved runbook or prior accepted handoff. Retain the resource with a named owner, permitted next use, safe final state, and expiry or review date.
- **Disposable:** Delete a resource after the required checks pass and necessary evidence is preserved, when the run created it and its approved cleanup lists the deletion. Before deleting, match its exact identity and ownership, check active dependencies and data retention, and verify removal afterward.
- **Unresolved:** Hold any resource with unverified identity, ownership, dependency, or disposition. Record the containment state, owner, and release condition.

On a failed or inconclusive test, preserve the reusable setup, candidate artifacts and recovery evidence. Contain active effects using the approved controls for ingress, triggers, and consumers. Keep the exclusive staging lease while reconciling and correcting within the approved window. Resume only against the verified retained state. If the window ends before success, record verified containment and unresolved effects. Retain the resources and lease while closure or disposition is pending.

Report provider-data and access disposition alongside resource cleanup. End the run's browser sessions and close the exact tabs or contexts it opened. Stop its local servers, watchers and listeners, and remove its private temporary scaffolds, payloads, and artifacts after exporting the necessary sanitized evidence. Release staging after verifying its containment, provider and access disposition, and closure of local sessions or processes that can still affect it. Record deferred local retention and worktree disposal separately, with an owner and release condition.

A run-owned worktree without a proposed repository change is eligible for removal at verified closure. If it contains an accepted change, wait until the exact change is verified as merged into the intended branch. In either case, preserve required private evidence outside the worktree and verify explicit authority for its exact removal. Check staged, unstaged, untracked and ignored content and confirm that all active tasks and sessions have released it. Use ordinary `git worktree remove` for the clean eligible worktree. An unresolved dependency, unmerged change or unaccounted file keeps the worktree in place.

## Builder-repository development boundary

Development of this repository may proceed directly on `main` only when the approved work is one clean, sequential implementation stream, no user-owned work is at risk, repository protections permit it, and isolation has no material safety or coordination benefit.

A dedicated branch and isolated worktree are required when implementation becomes parallel or when isolation is materially useful for risk containment, experimentation, conflicting changes, or preservation of another active tree. Before either mode, verify the branch, status, comparison, and approval scope.

### Commit and push authorization

For work on this builder repository, the user or another agent acting under the user's delegated authority may preapprove in-scope commits and pushes to the task branch. The user's request for automatic delivery, to create a pull request, or to address pull-request review comments preapproves the commits and pushes needed to fulfill that request. Proceed on that authority within its scope and follow the applicable review and verification requirements.

### Git and GitHub delivery for live tests and certifications

Apply this policy in every repository-governed live-test and certification thread, including worker, review, and follow-up threads. One source-delivery decision covers the routine Git and GitHub steps for the approved changes. An explicit request to open or update a pull request authorizes the routine steps needed for that delivery. A live-run approval may include source delivery when it explicitly covers both scopes.

Record the repository, approved change scope, task branch, target branch, and requested pull request action in the existing handoff. When work continues in another thread, the authorized owner reuses the recorded decision. Carry out the necessary ref and diff checks, stage and commit the reviewed changes, push to the approved task branch, and open or update the authorized pull request. Verify the published head and follow its checks and review status under the same decision.

Use the [publication procedure](#publishing-a-builder-pull-request-for-review) to verify the delivery and account for automatic effects. Follow the [verified-final-diff gate](#gate-3-verified-final-diff-approval) and [live-run approval requirements](#live-run-approval-and-recovery) for their separate decisions. Use existing command and tool permissions. Raise a new approval only for a material scope change, a separately gated action, or an actual permission request that prevents progress.

## Accepted-baseline reconciliation

When an approved push or local integration advances accepted `main` history from another branch or worktree, reconcile the primary local `main` before starting the next increment.

1. Refresh the relevant remote refs, record the source commit, local `main`, and `origin/main`, and prove their ancestry.
2. If the primary checkout is clean and the history is linear, fast-forward local `main` to the accepted commit without creating a merge commit.
3. If user-owned work prevents that fast-forward, preserve it without loss and record a blocking handoff with the exact paths and recovery reference. Do not begin the next increment until the user approves reconciliation.
4. Verify the reconciled checkout, record its clean status and exact HEAD, and disclose any intentional local/remote divergence.
5. A push from another worktree is not complete merely because `origin/main` advanced. The integration receipt must name the commit that owns the next implementation baseline.

## Generated-client transformation boundary

Repository-changing builder commands always require:

- no staged or tracked modifications;
- no relevant untracked files;
- no merge, rebase, revert, or cherry-pick in progress;
- no unresolved conflict;
- a dedicated branch and isolated worktree created from the approved base.

The builder never stashes, commits, discards, restores, or force-bypasses user work automatically.

For builder transformations, state is part of the exact diff under review. After the source transformation passes proportional verification and post-change inference, update `.egeria` state and migration records, rerun state/inference verification, and only then prepare the verified final diff and request Gate 3 approval. Nothing may mutate the approved diff before it is committed.

## Test-driven implementation

For each independently reviewable task:

1. Write a focused test or executable contract for the intended behavior.
2. Run it and confirm the expected RED state is caused by the missing behavior.
3. Implement the minimum change that satisfies the contract.
4. Run the focused check and confirm GREEN.
5. Refactor only when it reduces evidenced maintenance cost without broadening behavior.
6. Commit only the coherent task files with a clear, short message.

For a supported project extension, exercise the example through the generated project's normal entry point. Choose an input that would expose an ignored customization. Check the observable result and a relevant failure against the approved contract. Reuse a representative consumer and existing checks where they cover the claim. For interchangeable implementations, run shared behavior checks including failures and effects. Check [dependency boundaries](../architecture/overview.md#platform-boundary) through the rules the project actually installs when those boundaries change.

For affected lifecycle operations on customized installations, compare with the original project inputs. Require supported changes to succeed and preserve the agreed project behavior and edits. For a specified conflict, verify refusal before any write. If the approved sequence places the first consumer later, record the outstanding check, responsible owner and due increment. Keep the extension claim open until that consumer passes. Existing prerequisite gates still apply.

Configuration and documentation changes use dependency-free contract tests where practical. Static checks remain static evidence; they do not substitute for runtime, deployment, accessibility, security, translation, or human evaluation.

For generated visual changes, run `pnpm run verify:generated-visuals` only in the pinned Linux/Chromium boundary after the generated OpenNext output is prepared. CI comparison is flag-free. Baseline updates require a causal source change, human review of expected, actual, and diff images, and a second comparison without update mode; they are never an automatic repair for a failing check. Screenshot equality does not establish visual quality, human accessibility, deployed behavior, production readiness, or WCAG conformance.

## Ponytail simplification gate

After focused GREEN and before independent review, freeze the complete candidate and its exact comparison, including every tracked, staged, unstaged, and relevant untracked candidate byte. The Gate 2 plan must name exactly `@ponytail-review` and its bounded diff scope. Approval of that plan explicitly authorizes one read-only invocation for each frozen comparison required by the approved workflow: the initial candidate and, only after an authorized candidate change, a renewed comparison. It does not enable a persistent Ponytail implementation mode, a whole-repository audit, or any repair.

Treat Ponytail output as evidence, not authority. The controller validates every finding against current behavior, accepted scope, architecture, security, privacy, accessibility, compatibility, test, migration, and recovery contracts. If a material simplification survives validation, stop and obtain a separate explicit request before applying the repair.

If the candidate changes after the pass, rerun affected checks and `@ponytail-review` against the new exact frozen comparison before independent review. If `@ponytail-review` is unavailable or fails, stop unless the user explicitly approves a Gate 2 plan amendment that waives or replaces the pass; record the limitation and reduced evidence.

The gate closes only when no unresolved validated material simplification remains. Record the plugin version, exact comparison, output, validated dispositions, any separately authorized repairs, and renewed checks in the review packet.

## Independent review

After the Ponytail gate closes and the coherent candidate is refrozen, dispatch separate read-only reviewers with non-overlapping assignments. Ponytail supplies complexity evidence and does not replace any independent review. Every increment requires these three reviewers.

- **Requirements reviewer:** compare the final diff with the approved source, increment acceptance, exact-file plan, file boundary, and non-goals. For a supported extension, confirm the guide and example cover the agreed project choice.
- **Architecture and anti-overengineering reviewer:** compare the structure of the final diff with the [approved design](#design-of-code-changes) and assess how it fits the system. Check architecture invariants, canonical ownership, internal consistency, avoidable coupling, premature implementation, generic abstractions and churn whose benefit does not outweigh risk.
- **Test-evidence reviewer:** check RED/GREEN credibility, final-tree coverage, command relevance, assertion strength, and whether claims exceed evidence. Apply the [verification selection rule](#selecting-verification-and-its-timing) to proposed checks. Challenge assertions that mirror prose, repeat constants, reproduce a mock's logic, or repeat setup without detecting a distinct fault. For an extension, check whether the evidence would detect an ignored customization or lost project edits.

For increments that change code or templates that emit code, dispatch a **fourth independent, read-only implementation methodology reviewer** on the same comparison. Trace the approved design through the actual code from the affected callers, including the scenario examined during plan review. Check that each materially different path uses the intended rule owner, respects the dependency direction and preserves the promised effects. For an extension, trace what the adopter must edit and whether the project can exercise the choice through the supported entry point without patching managed internals. A second entry point that silently drops the project's choice can invalidate a passing example. Report the paths inspected and cite the code location and consequence of any material divergence from the approved approach.

Provide reviewers a self-contained packet and exact comparison; do not rely on inherited conversation history. Prohibit edits, recursive delegation, GitHub comments, and external action. In the Gate 2 plan, assign each [applicable review area](../roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md#20-ai-agent-governance) to a qualified reviewer. Require a conclusion for each area even when a standing reviewer covers it. Add a specialist only when the changed scope raises a material question the required reviewers cannot responsibly resolve.

Reviewer output is evidence, not authority. The controller waits for all reports, verifies each finding against the current shared tree, reconciles duplicates or conflicts, and classifies findings as material-kept, invalid, duplicate, deferred-by-scope, or low-value churn. Repair only current, evidence-backed material findings. After a repair, refreeze the comparison, rerun affected checks and obtain independent re-review of the affected scopes. Record each reviewer’s scope, conclusion and finding dispositions in the packet. Repeat the affected checks and reviews after each repair until all material findings are resolved.

When external review is authorized, declare the changed authored paths and mechanically generated paths before requesting review. Record the scope requested and the coverage the service confirms, including omissions. For mechanically generated paths, propose review of the owning templates plus deterministic byte or fingerprint evidence in advance. This evidence substitutes for external review of the declared paths only with explicit human policy approval. The review exception for pull request #174 is closed. Bring any unresolved coverage gap to the human once for a decision before requesting another review.

## Final verification and packet

### Publishing a builder pull request for review

Draft the private packet and inventory while local review is underway. After the focused and other required prepublication checks, all required local reviews and resolution of material findings, freeze the authorized commit. Compare its actual staged and committed paths, modes and bytes with the reviewed candidate, including authored and generated paths. Validate the private packet and inventory for that commit, recording outstanding results, their owners and where they will return.

Before pushing or opening the ready PR, verify the destination and intended base and the applicable [Git authority](#commit-and-push-authorization). Account for the actual automatic effects of both actions, including hosted review, private data transfer, protected workflows or deployment. If an effect lacks authority, hold the triggering action. Respect any required acceptance before commit or publication, including the [generated-client boundary](#generated-client-transformation-boundary). If an acceptance prerequisite can run only on a PR that the target forbids opening yet, return the conflict to the decision maker.

Start selected local work at its first permitted stable input. Open the eligible ready PR with remaining evidence marked pending. Overlap independent local checks, applicable non-deploying CI and authorized substantive hosted review within available capacity, with one owner for each unattended run. Preserve any sequencing required by the approved plan.

### Completing the review packet

After all relevant inputs settle:

1. Complete the selected deterministic suite on the settled comparison, reusing applicable results under [Gate 3](#gate-3-verified-final-diff-approval).
2. Inspect the final status, comparison diff, changed-file list, and commit range.
3. Confirm no unrelated or premature surface was created.
4. Record exact commands, versions, results, known limitations, and unproven properties.
5. Create a review packet under the Git-ignored private local `docs/review-packets/` directory with scope, comparison, changed files, reviewer dispositions, verification, risks, deferred work, and rollback/recovery. For each extension claim, link the example to the consumer result and applicable preservation or refusal evidence. Identify any outstanding proof and its owner.
6. Check the assembled packet before Gate 3. Rerun the check after adding evidence to that packet.

Run verification in an owned temporary workspace outside the packet tree. Keep dependencies, package stores, downloaded browsers, and build output in that workspace. Export the individual receipts, reports, logs, screenshots, and other files needed to support the review. Clean up the workspace when the run closes. Record the owner and cleanup condition for any paused run that needs its workspace.

When the run created an install, store or build workspace, record its actual disposition in `packet.md`. Confirm removal of owned disposable scratch after required evidence export, or record the retained workspace's owner, reason and release condition, including any pending deletion approval. Link an existing receipt when available.

Use one directory per new packet. Put the review record in `packet.md` and list it and each retained attachment in `packet-files.txt`, using one exact packet-relative file path per line with forward slashes. Use regular files and real directories. When an exact archive is needed, preserve it in its approved private location and record its revision, digest, retention reason, and reference in the packet.

Run the check from the checkout root and replace the example path with your packet's directory.

```sh
node scripts/check-review-packet.mjs "docs/review-packets/example-packet"
```

Private workflow artifacts must not be force-added. A separately approved content-safe final receipt cited by the tracked registry may be tracked only through an explicit exact path exception; preparation, raw inspection, and review artifacts remain ignored. Keep secrets, personal information, exact home-directory paths, machine-specific tool paths, private URLs, and raw provider output out of tracked documentation. Preserve any private artifacts through a separately managed local backup when their loss would matter; Git no longer supplies recovery for them.

## Gate 3: verified-final-diff approval

For each required result, record its producer and actual head, base or test merge and tree, together with the relevant Git state, runtime/platform, configuration, generated inputs, dependencies and cases exercised. Require all applicable local checks, the CI cases and shards that actually had to execute, substantive provider coverage where required and disposition of material findings. A cancelled or timed-out run, a missing case or a neutral provider status supplies no missing evidence. Identify which applicable producer exercised a case skipped on another platform. Keep private receipts in the packet.

After a hook, repair, base change or restack, compare the final bytes and the base interaction. For each earlier success being carried forward, show how its producer, inputs and executed cases still satisfy the obligation on that final comparison. Renew affected checks and reviews, revalidate the completed packet and report outstanding requirements as pending or failed. Publication alone cannot close this gate.

Present the final packet and obtain explicit user approval of the verified increment diff before accepting the increment or integrating it into `main`, including by direct push. In this builder repository, [authorized commits and task-branch pushes](#commit-and-push-authorization) may precede that approval, including when opening or updating a pull request for review. [Generated-client transformations](#generated-client-transformation-boundary) require verified-final-diff approval before commit.

Pull-request creation and posting replies to review comments each require an explicit request. Obtain separate authority for merge, publication, deployment, persistent-data migration, provider cleanup, permission changes, and production actions. Production deployment and persistent-data/provider changes always require their specified human gate and recovery plan. A [live-run approval](#live-run-approval-and-recovery) may record multiple named non-production actions in one explicit decision. Certification outcome acceptance is separate.

After acceptance, route verified changes to shared contracts, compatibility assumptions or required evidence to the owners of affected increments. Each owner updates the existing handoff before dependent work starts or resumes and rechecks affected results already produced. Name the outstanding check and its owner when a required journey spans increments. Reuse applicable evidence.

## Lean application environments delivery exception

The user's direct authorization on 2026-09-24 delegates routine Gate 2 exact-plan and Gate 3 verified-diff approval to the orchestrator for the ten-card [environment stream](../roadmaps/program-roadmap.md#lean-application-environments) only. Record each decision as **“orchestrator approval under delegated user authority”**, never human review. The implementation task cannot approve its own plan or diff. Preserve preparation, independent reviews, verification, exact packets and distinct gates; a material new design decision still requires the user.

Bind each approval to frozen sources, actual worktree/branch, exact predecessor/head, plan or diff identity, relevant checks and reviewer dispositions. A reviewed, published but unmerged predecessor may supply the next card's base within this stack; the roadmap binds the initial direct admission and its pending subjects. First PR targets main; every later PR targets its immediate predecessor, and the controller verifies native stack membership. Serialize implementation writers and publication. Only the controller coordinates restacks, with preserved recovery references, expected remote identities and paused affected writers.

Pending external review or a throttle need not block an otherwise eligible publication checkpoint; a known material failure affecting the dependent card does. “Published,” “eligible as this stack's predecessor” and “finally review-ready” remain distinct. This exception does not transfer to the Queue proof, authenticated-app composition or any other stream.

The same direct authorization permits scoped commits, pushes, PRs, non-deploying CI and relevant CodeRabbit exchange under separately granted controller windows. It does not permit merge, deployment, package publication, provider provisioning, application sends/submissions, remote data mutation, permission/secret/protection changes, resource deletion or spending. Host permission controls remain applicable. Final source activation, exact-subject certification, phase closure and external release remain separate boundaries; no missing historical approval or certificate is manufactured.

## Existing capability maintenance stack exception

The user's 2026-11-30 grant covers only the three PRs in the [ordered maintenance stack](../roadmaps/program-roadmap.md#existing-capability-maintenance-stack), starting at `34ca87c66065cb47d26bb5d35d26130f93deec00`. The sole orchestrator assigns one owner and isolated worktree per increment through late review and keeps one implementation writer active. Use GPT-6.2 Astra at maximum reasoning for the orchestrator, owners and independent reviewers.

At Gate 2 the orchestrator approves the exact-file plan after three fresh [independent reviews](#independent-review), a bounded Ponytail pass and resolution of validated material findings. After focused GREEN, run the prescribed Ponytail pass on the frozen code, three fresh independent code reviews and a final bounded Ponytail pass. The user's grant separately authorizes the final pass in addition to the [plan-authorized pass](#ponytail-simplification-gate). On an unchanged comparison, limit the final pass to review dispositions and remaining complexity. Use fresh contexts for each pass. Before the owner applies a validated material Ponytail repair, the orchestrator records the finding, exact candidate, authorized change and required rechecks. Refreeze changed candidates and renew affected checks and reviews.

Validate the private packet and its authored/generated inventory before opening each ready PR or soliciting hosted review. At Gate 3 the orchestrator accepts the exact published head only after applicable green CI, substantive hosted CodeRabbit coverage, resolution of material findings and revalidation of the packet with those outcomes. Only omitted mechanical fixture copies may use review of their authored sources plus independent final path, mode and byte correspondence. Record each gate decision privately as **“orchestrator approval under delegated user authority”** with the increment owner, base/head, plan digest or verified diff, evidence, dispositions and direct user grant.

The grant covers frozen installs of pinned dependencies, local and non-deploying CI checks, focused commits, task-branch pushes, the three ready PRs, native stack linking and relevant CodeRabbit requests, replies and thread resolutions. Target `main` first, then each immediate predecessor's branch. Verify the predecessor’s accepted head and ancestry before starting its child. When the child PR opens, link the PRs and verify their native stack membership and base/head chain. Check actual certification prerequisites separately. The orchestrator coordinates necessary restacks of branches created and exclusively owned by this run. Pause affected writers, verify remote heads, preserve recovery refs and use an exact expected-head lease for any rewrite. The user retains material design, scope and compatibility decisions, final review of all three open PRs and merge. Existing certification, release, deployment, provider, production and permission gates continue to apply.
