# Verification plan for capability maintenance

Use alongside the [five implementation cards](plan.md). Supplementary QA is enabled. This document defines future checks. The [prior observations](plan.md#scope-and-evidence) establish the reported failures and their limits. They supply no result for a corrected release.

## Selecting evidence

Use the [verification protocol](../../governance/review-and-contribution.md#selecting-verification-and-its-timing) and [enforcement map](../../architecture/enforcement-map.md). At preparation record the inspected revision, capability versions, installed packages, expected outputs, affected consumers, environment, commands and due points. Bind versions again on the actual predecessor. The current builder pins Node 22.23.2 and pnpm 11.28.1. Browser and package guidance must match the generated project's own resolved versions.

**Before a feature PR**, reproduce the reported defect in a disposable generated project, implement the smallest correction, prove the intended pass and the relevant negative control, then run the selected local gates and independent reviews. Use the actual compiled CLI and generated scripts. Read expected values independently from the author's original YAML or recorded input. Never derive the expected result from the component under test. Keep non-default inputs in the owning integration harness. Keep committed fixture roots immutable during experiments.

**Before verified-final-diff approval**, require all selected evidence on the reviewed comparison, including generated determinism, applicable installed operations and CI. Run affected browser cases through both `pnpm --dir apps/web run test:e2e:dev` and `pnpm --dir apps/web run test:e2e:preview` against the corresponding prepared targets. Record cases actually selected, skips, target and artifact identity. A filtered run with no relevant cases is inconclusive. Expand to the complete applicable gate for shared or uncertain effects, including `pnpm run verify:builder-kernel` when required. Its coverage does not replace an omitted adopter scenario. Keep visual, human, hosted and provider evidence distinct.

## Analytics

**M1 · Managed component test.** Start with the current analytics-enabled site and app. Through the project-owned English and French `analytics.yaml` files set two distinct disabled notices. Use the [catalog ownership declarations](../../../packages/builder-core/src/catalog/capability-catalog.ts) and [existing generated consumer](../../../packages/builder-core/tests/generate-project.integration.mjs). Exercise `pnpm --dir apps/web run test:component`, including the complete analytics file.

- With collection off, require the appropriate notice exactly once in each locale. Choices remain usable and the requested grant reaches the controlled session.
- With collection enabled but one selected local destination absent, require the correct unavailable notice. With complete enabled inputs require no disabled notice, including the edited value. Keep existing provider-effect and withdrawal assertions.
- The old positive assertions must fail on a valid edit. In a disposable negative control, substituting the original or other locale's wording, hiding a required notice or showing the edited notice while active must fail the corrected checks. Compare with the authored inputs even if the test uses the existing loaded catalog.
- Check corrected fresh generation, first addition, full removal and supported re-addition. Exercise each retained consent view during an unrelated capability change and an eligible app transition. Use independent pre-change bytes for preservation. Verify mixed, missing or ejected managed identities are refused where required. Include the prior withdrawal set because it shared the component template with the session set. Keep both analytics and multilingual installation orders and ordinary removal available. Do not add direct locale imports to the generated specification. For a surviving custom locale import, [multilingual removal](../../../packages/builder-core/tests/apply-capability-removal.test.mjs) must refuse before writes with `CAPABILITY_REMOVAL_REFERENCE_CONFLICT`, the surviving path and reason `surviving-reference` in the planner result.

## Routing

**M2 · Project-owned browser specifications.** Read `site.yaml`, `about.yaml`, `work-featured.yaml` and `not-found.yaml` for single-language content. Use each selected `localized-content.yaml` for the matching localized menu. Exercise plain and multilingual site and app. Keep the expected route inventory independent of the menu.

1. Visit home, About and featured work directly, plus each language-prefixed equivalent when localized. Keep the original full-menu control. Remove About from both locale menus, reorder remaining entries and change their labels. Preserve parity. In single-language mode use a changed page title and distinct missing-page title and first enabled hero heading.
2. Check the actual ordered navigation destinations and labels against authored inputs. Exclude the language switch from the primary link comparison and check its own destination. For a listed route require exactly one correct current link. For the omitted route require none, plus a successful page and its expected content. Verify redirects, canonical and alternate URLs, discovery, robots directives, 404 status and the applicable missing-page content.
3. A menu missing a required entry, wrong current link, stale title or wrong heading must fail. Keep duplicate-destination rejection in current catalogs and the existing parity failures. Check that an edited shared specification survives compatible paths or blocks replacement before writes under the existing multilingual rules.

## Booking

**M3 · Project-owned Calendly browser specification.** Use different `unavailable` text in each selected `booking-calendly.yaml`. For each supported mode without a destination, check the correct locale's fallback at narrow width, no interactive embed or provider requests, and the existing keyboard and accessibility assertions. In configured controls retain the exact selected destination, mode-specific activation and no-JavaScript fallback. Use controlled provider responses.

A stale or swapped translation must fail even when the rest of the fallback renders. Preserve the existing check for premature frame or provider activity. Exercise a plain portfolio and localized public site, then verify compatible booking addition and removal with customized neighbors. Confirm other generated profiles use the same template or expand coverage.

## Contact

**M4 · Project-owned Web3Forms browser specification.** Author distinctive headings and unavailable text in the selected `contact-form-web3forms.yaml` files. Exercise the generated single-language contact site and the localized integrated site. Without configuration, require the selected heading, fallback wording, working contact anchor, and zero form controls or provider attempts. With controlled configuration, include the French home, explicit challenge interaction, intended recipient, one controlled submission, status focus and failure recovery. A stale heading, swapped locale, wrong destination or unexpected submission must fail. Preserve the supported form shape. Exercise eligible contact addition, removal and re-addition with customized neighbors. Require preservation of agreed edits or the documented pre-write conflict. Keep live submission and unsupported profile transitions out of scope.

**Combined acceptance owned by M4.** Generate one current public site with multilingual, analytics, booking and contact. Apply all four independent edits together. Record baseline inputs and expected values before starting the app. Run the analytics component suite. In both development and preview run the routing, booking, contact **and [analytics browser specifications](../../../packages/builder-core/templates/analytics/application-environments/consent-session/apps/web/tests/e2e/analytics-consent.spec.ts)**. Select at least one runtime analytics provider. Supply independent build expectations for the target, activation flag, destinations, origin, verification value, contact key, booking URL and mode using the generated test contract. Assert the intended cases ran.

- With collection disabled and integrations unavailable, verify the edited notice in each locale, both fallbacks and no unexpected provider traffic. Visit the omitted About route directly, switch languages and return home.
- With complete controlled configuration and collection enabled, verify absence of the edited notice. Exercise decline, allow, withdrawal and reload, then prove that the intended contact submission and booking destination still work through the controlled browser harness. Identify the exact candidate and failed owner if integration changes an earlier result.

## Installed standards

**M5 · Released package and consuming app.** First verify the accepted [packed-policy comparison](https://github.com/Egeria-Systems/egeria-scaffold/pull/213) or its accepted replacement and the separately published package identity. Compare actual exports, package bytes and integrity with the approved release. Inspect the generated manifest, lock, resolved package, config entry, typecheck script and CI invocation independently. A workspace import or packed override invalidates the installed-consumer proof.

Use a compiled-CLI app with multilingual, persistence and Resend selected. Run the generated lint and typecheck entry points on an unchanged consumer and isolated edits, then in the actual generated CI lane with authority. Check each diagnostic's rule or cause and file to exclude unrelated build failures.

| Input | Required observation |
| --- | --- |
| Domain imports the real build-information adapter via `@/src/infrastructure/cloudflare/build-information-reader` or the corresponding relative path | Both fail for the intended boundary violation. |
| Composition imports the same adapter through either spelling | Both pass. Existing health and email composition and permitted delivery and copy imports still pass. |
| Protected caller uses a direct provider import, a re-export through a barrel, or a literal dynamic provider import | The selected policy identifies each prohibited dependency, including the indirect path. |
| A provider type enters a protected public contract, including an ambient Cloudflare type | The type check fails for that signature. A provider-neutral replacement and the permitted infrastructure implementation pass. |
| Plain app, site and portfolio, plus admitted previous and ejected views | Fresh controls run their supported checks. Retained projects reconstruct with the agreed bytes. No silent pin change, ejection overwrite or unsupported migration occurs. |

If the packed policy cannot meet an expectation, return it to the policy owner before consuming a release. A release alone does not close the [installed architecture obligation](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md#installed-architecture-checks).

## Compatibility and recovery

Keep planning IDs out of code, tests and generated files. For each feature compare affected rendered files, state, fingerprints and test selection with a separately recorded predecessor. Follow [hybrid ownership](../../adr/0003-hybrid-ownership.md) and the [transactional migration rules](../../adr/0007-transactional-repository-migrations.md). Reuse representative coverage only where selection and behavior really coincide. Include retained templates and supported combinations. Regenerate affected canonical evidence through its approved owner and review the exact diff. Never hand-edit immutable fixtures to make comparisons pass.

**Pristine predecessor controls for M2–M4.** Retain an independently generated pre-change project, state and file bytes for each affected view. In clean isolated copies exercise each path directly and again after an unrelated supported capability change. Verify the unrelated operation preserves the original specification and its recorded identity.

| Starting point | Required result |
| --- | --- |
| Old single-language and localized routing specifications | Multilingual addition on the former and removal on the latter succeed. Check the expected replacement and navigation against independently saved references. |
| Old booking or contact specification, capability installed | Removing that capability succeeds and removes its untouched specification. Supported re-addition selects the intended default. Verify each integration separately. |
| Edited or ejected file | Preserve the applicable prior disposition. A changed shared replacement refuses before writes. An edited owned file on removal is preserved and ejected when eligible. Surviving references still block the operation. |

A new `PROJECT_DRIFT_DETECTED` on a previously successful pristine case fails the increment. Deliberately substituting the new default for the old reconstruction in a disposable control must expose the mismatch.

For affected installed paths run both plan and apply through the supported compiled entry. Check compatible preservation against original bytes, stale approvals and real conflicts before writes, and the documented recovery state after interruption. Managed drift, edited application files and ejections have distinct dispositions. Keep current verification and state-last ordering. Do not use a new automatic upgrade to repair an existing project's tests. Give adopters the applicable new defaults or migration guidance within the existing contract.

## Certification task

Instantiate this separate task for each required exact subject through the [existing certification sequence](../../roadmaps/2026-09-16-remaining-program-delivery-plan.md#7-separate-certification-sequence-and-subject-obligations). Reconcile the current [registry](../../../certifications/capabilities.json), descriptor and causal evidence even when a digest is unchanged. M1 starts with analytics, M2 with site-routing and multilingual, M3 with booking-calendly, M4 with contact-form-web3forms and M5 with standards, app-foundation and any other materially affected subject. Determine actual renewal from the accepted change. Reuse valid unaffected evidence and retain pending subjects.

1. After the owning implementation is accepted, name its exact predecessor, approval artifact, subject, dependencies and evidence owner. Follow the [certification protocol](../../governance/review-and-contribution.md#capability-certification-planning) for the human prerequisite runbook, independent review and separate gates. Obtain explicit authority for any external work.
2. Bind the smallest supported compiled project, installed identity, required registry evidence kinds, local positive and refusal controls, and any required protected or provider-confirmed journeys. For each external step establish operator, target, isolation, evidence, stop conditions, cleanup and recovery before action. Never use test doubles as live proof.
3. Preserve the original failure and rerun affected cases after correction or material drift. Withhold acceptance if evidence is missing. Validate admission and applicable private receipts before any registry change. Require exact acceptance before dependent use. Leave unrelated certification and program closure with their existing owners.

## Review status

This QA plan shares the [coordinated reviews](plan.md#progress-and-independent-review) and [retention review](plan.md#evidence-retention-and-cleanup-review). No implementation or certification result is claimed. General test design follows [Playwright's user-visible behavior guidance](https://playwright.dev/docs/best-practices) and [Testing Library's guiding principles](https://testing-library.com/docs/guiding-principles/). The project's own accepted contracts supply the expected outcomes.
