# Capability maintenance before further roadmap development

**Decision proposed on 3 December 2026** · Five implementation increments in two parts. [Verification plan](qa-plan.md) · [Current handoff](handoff.md)

Projects should be able to change supported content and still trust their generated checks. A domain import must also receive the same decision however it spells the path to a provider adapter. Finish these corrections before picking up further roadmap features.

## Scope and evidence

This plan refines the [remaining delivery plan](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md), particularly its [installed architecture checks](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md#installed-architecture-checks). It follows the [program roadmap](../../roadmaps/program-roadmap.md), the [approved source plan](../../roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md) and the [current capability model](../../architecture/capability-model.md#current-environment-generation). It proposes delivery priority and grants no exception to their prerequisites.

The review covered the 14 registered capabilities and the inventories of 13 generated fixtures. The clean planning branch `docs/capability-maintenance-plan` started from `Egeria-Systems/egeria-scaffold` main at `ee02056c81246d0e9ba85acbdbf646aaf0d36e41`. Its tree matches the reviewed methodology head. The earlier design assessment used the same runtime sources. Each finding below includes a reproducible check. The observations are prior local evidence, never acceptance of future changes.

| Material finding | Evidence and consequence | Owner |
| --- | --- | --- |
| Managed analytics assertions depend on starter text | In a disposable generated site, editing one English notice broke two of four availability cases while the component showed the new text. Changing only the assertions made all 33 component cases pass. Patching a managed test creates drift. | M1 |
| A menu is treated as a complete route list | Removing About passed validation and locale parity. The page still rendered in all three cases with no active link. The browser checks demand one and also fix single-language titles and missing-page copy. | M2 |
| Booking and contact templates freeze project wording | A custom booking fallback rendered and a custom contact heading parsed. The generated specifications expect the original strings. As with M2, the predicted browser failures need reproduction. These checks run in project CI on ordinary edits. | M3 and M4 |
| Equivalent adapter paths receive opposite lint decisions | In a generated app with standards package `0.1.0`, an alias from the domain passed while the equivalent relative import failed. In composition the relative import failed despite the permitted boundary. | M5 |

**Excluded after review.** The [section contract](../../architecture/capability-model.md#current-environment-generation) covers four built-in kinds and their default variants. Local-only variants cannot be assumed portable. Keep the fixed builder validator and the existing refusal boundary. A project-defined schema completed local generation, migration, readback and duplicate rejection. Reuse that example during existing persistence verification if its evidence needs renewal. No new database feature or standalone test increment is justified by that result. An additional observability guide example is editorial. No generic extension framework, new provider, new locale, behavioral change to consent or change to supported lifecycle edges is proposed.

## Delivery order

| Part | Ordered increments | Exit |
| --- | --- | --- |
| Project customization | M1 Analytics notices → M2 Routes and menus → M3 Booking fallback → M4 Contact wording | The combined generated site still verifies with all four edits. |
| Installed architecture checks | M5 Adopt the released standards policy | The real generated consumer enforces the policy. Credit this result to the existing architecture roadmap item once accepted. |

The order gives one writer the shared template and fixture inventory. Each content change can ship independently. The two integration specifications have different owners, configuration states and lifecycle coverage. Keep them separately reviewable. The two routing variants implement one menu rule and should change together.

**Entry rules.** Finish and integrate the previous scheduled item before starting the next. This scheduling condition does not appoint a direct predecessor. For every card, including M1, bind the predecessor named by its governing owner and the actual acceptance artifact at preparation. Check approval, ancestry, integrated bytes, intervening changes and admission. If the required predecessor is ambiguous, stop. Changing it requires human approval and the same bounded amendment in both the approved source plan and program roadmap under the [direct-predecessor rule](../../governance/review-and-contribution.md#direct-predecessor-gate). The old maintenance-stack exceptions have expired. Pending prerequisites require their owning acceptance or a separately approved exact exception. Resolve those prerequisites even during the feature pause. All 14 registry records were pending at inspection.

## Increment cards

Paths below identify owners for preparation. Freeze exact files, affected installed generations, checks, and recovery for implementation-plan approval. All cards use the [shared implementation and review procedure](handoff.md#implementation-procedure) and [compatibility checks](qa-plan.md#compatibility-and-recovery). Keep tracking IDs in planning and evidence. Name shipped artifacts and tests for their behavior.

**Compatibility for M2–M4.** Each card owns recognition of its prior pristine browser specifications. The [addition planner](../../../packages/builder-core/src/lifecycle/plan-capability-addition.ts) compares replacement bytes. The [removal planner](../../../packages/builder-core/src/lifecycle/plan-capability-removal.ts) also compares the installed fingerprint with the rendered file. Select known prior defaults from recorded installation evidence before calculating changes. Use the existing rendering context and finite supported versions. A previously valid operation on an untouched project must still succeed. Keep real conflicts and ejections distinct.

### M1 — Verify project-authored analytics notices

**Entry and outcome.** Confirm content-files and section-composition prerequisites. A project changes either locale's disabled notice and keeps the managed component suite green. Preserve collection policy, consent decisions and the provider runtime.

**Design.** Follow the [active specification](../../../packages/builder-core/templates/analytics/application-environments/consent-session/apps/web/tests/component/analytics-consent.test.tsx) from `renderConsent` to the selected catalog. Assert the actual `collectionDisabledNotice` for both visibility and absence. Use a distinct project edit as an independent control. The [template selector](../../../packages/builder-core/src/generation/template-catalog.ts) shares these bytes across consent generations. Preserve the historical pre-session, session and withdrawal sets in [installed reconstruction](../../../packages/builder-core/src/catalog/verified-package-versions.ts). Bind the corrected fresh set unambiguously. Never replace a shared historical source in place if it changes reconstructed bytes.

**Review and exit.** [M1 checks](qa-plan.md#analytics) must catch a stale translation and an unwanted notice. Review the full fingerprint sets, first addition, preservation and removal. Existing projects keep their admitted view until an approved change. Withdraw a failed new view by restoring its complete predecessor selection and fixtures together.

### M2 — Verify routes independently of menu membership

**Entry and outcome.** After M1, check content-files, section-composition and observability for routing and multilingual. Every supported page remains testable when the project omits or reorders links.

**Design.** Change the [single-language](../../../packages/builder-core/templates/site/application-environments/apps/web/tests/e2e/site-routing.spec.ts.template) and [localized](../../../packages/builder-core/templates/multilingual/application-environments/site/apps/web/tests/e2e/site-routing.spec.ts.template) browser specifications together. Keep independent route lists. Read the relevant authored YAML in the test process to determine menu membership and expected copy. Assert one correct current link for members and zero for other routes. Keep canonical URLs, redirects, discovery and missing-page checks intact. Do not alter the production parser or renderer to satisfy the tests.

**Review and exit.** [M2 checks](qa-plan.md#routing) cover site and app in both language modes. Review whether an empty or incorrect menu could falsely pass. Respect project-owned specification edits and existing multilingual replacement conflicts. Revert both generated defaults together if the checks regress.

### M3 — Verify the authored Calendly fallback

**Entry and outcome.** After M2, confirm section-composition. A changed fallback must pass in every selected language while an unavailable booking remains local.

**Design.** In the [booking specification](../../../packages/builder-core/templates/booking-calendly/application-environments/apps/web/tests/e2e/calendly-booking.spec.ts), read `unavailable` from the matching booking catalog. Retain the configured destination and interaction checks for each supported mode. Keep the selector, reader and embedding behavior unchanged.

**Review and exit.** [M3 checks](qa-plan.md#booking) distinguish a valid translation from a stale fallback or unexpected provider activity. Preserve edited specifications and locale files across admitted operations. On failure withdraw the booking template change and its corresponding generated evidence alone.

### M4 — Verify authored Web3Forms wording

**Entry and outcome.** After M3, confirm content-files and section-composition. Both the unavailable form and the configured French journey use the project's wording.

**Design.** In the [contact specification](../../../packages/builder-core/templates/contact-form-web3forms/application-environments/apps/web/tests/e2e/web3forms-contact.spec.ts), read the correct locale's `heading` and `unavailable` fields. Preserve the fixed form shape, recipient checks, explicit interaction, fallback and provider controls. Exercise fresh generation and supported contact changes. A contact-bearing site-to-app transition stays outside the admitted paths.

**Review and exit.** [M4 and combined checks](qa-plan.md#contact) must detect cross-locale mix-ups and interactions between optional integrations. The contact owner supplies the combined site result. Revert the contact default and its generated evidence if needed, preserving earlier accepted changes.

### M5 — Enforce the released policy in generated projects

**Entry.** Once M4 is complete, verify the accepted installed-choice and lazy-health work and reconcile localized navigation with its owner, including retained views. Confirm the existing app and persistence reconciliation gate or a specific approved exception. Then reconcile the [existing packed policy work](https://github.com/Egeria-Systems/egeria-scaffold/pull/213) with current main. At inspection the open candidate was `aaf0b18a96ee028cafadc7ea6b258ca2415b14c6`. Its owner must complete packed-policy review, acceptance and integration. If replaced, bind the accepted equivalent there. Do not start a competing implementation. Require the [app and database prerequisites](../../roadmaps/2026-12-01-parallel-foundation-orchestration.md), accepted applicable shared subjects, and a separately authorized immutable package release with verified exports, version and integrity. An open PR, workspace manifest or packed tarball cannot satisfy release.

**Design.** Complete the existing installed architecture card. Standards owns the import and public-type checks. Builder-core owns the verified pin, generated manifests, lint and typecheck entry points, lockfiles and exact rendering choices. Adopt them atomically in approved fresh views. Keep the old single export available to existing consumers. Verify the published package reaches generated CI without a workspace alias. Keep domain and application ports provider-neutral and explicit composition legal.

**Review and exit.** [M5 checks](qa-plan.md#installed-standards) use a compiled-CLI app with multilingual, persistence and Resend plus plain controls. Restore the last supported pin, integrity, config, scripts, lock and corresponding fixtures together if adoption fails. An already released package remains published. Its withdrawal or successor needs separate authority.

## Certification and return to the roadmap

Apply the [certification task](qa-plan.md#certification-task) separately for each exact subject requiring renewal, with its own acceptance and prerequisite chain. The accepted implementation is its direct predecessor. Reuse the existing certification owner and [delivery-plan obligations](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md#7-separate-certification-sequence-and-subject-obligations). Do not combine subjects into a single pass or defer a prerequisite past its consumer.

## Progress and independent review

All five increments are proposed. Implementation, release, certification and integration decisions are outstanding. The reviewed package consists of this plan, the QA plan and the handoff. Three independent reviewers checked the original draft and the affected parts of one correction batch. The final substantive candidate had SHA-256 prefixes `d654943f` (plan), `09408743` (QA) and `0d53d6b5` (handoff) before these status notes. All four material planning findings are resolved. Ready for M1 preparation subject to the entry rules. Implementation reviews remain separate.

| Scope | Independent review | Disposition |
| --- | --- | --- |
| Requirements and materiality | Requirements reviewer (`plan_fidelity`) | Recheck confirmed independent predecessor evidence and restored M5 entry requirements. |
| Architecture and reviewability | Architecture reviewer (`plan_structure`) | Recheck confirmed prior-template recognition and successful pristine operations. |
| Verification and evidence | Verification reviewer (`plan_verification`) | Recheck confirmed the exact refusal diagnostic and combined browser coverage. |

## Final scope reconciliation

| Obligation | Evidence required before closure | Current state |
| --- | --- | --- |
| M1–M4 | Accepted integrated comparisons, individual controls, preserved installed projects and the M4 combined journey | Planned |
| M5 | Packed acceptance, release identity, installed package checks and generated CI | Planned |
| Exact subjects | Accepted evidence for each required dependency and renewal, with other outstanding duties returned to their existing owners | Pending |

Reconcile every row against the actual accepted revisions. Return the first unfinished dependency and its owner if blocked. Resume at the next eligible [roadmap item](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md#default-serial-delivery-order) only after this scope closes. Do not repeat installed adoption already credited there.

### Evidence retention and cleanup review

Planned after verification and reviews. Follow the [handoff retention procedure](handoff.md#evidence-and-return). Preserve evidence still needed for certification, recovery or later review. Record any required cleanup that remains open separately from optional storage decisions.
