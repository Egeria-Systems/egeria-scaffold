# App Foundation application environment certification receipt

**Certification capability:** `app-foundation`
**Certification descriptor version:** `0.3.0`
**Certification behavior-contract digest:** `sha256:2557256a72b6a62257298dcbafd587430b899285ef999141f45c1b9da91a749f`
**Certification evidence revision:** `3b75f7be085f072776b97c92fc4f344c5770c017`
**Passed certification outcomes:** `existing-repository-lifecycle, fresh-scaffold`
**Reviewed certification outcomes:** `existing-repository-lifecycle, fresh-scaffold`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Fresh scaffold

Ordinary compiled CLI creation and its isolated verifier passed for `site@0.13.0` and `app@0.3.0`, each with Resend as its only optional capability. Both installed Foundation `0.3.0` and Effect `4.0.0-rc.112`. The compiled catalog reproduced the exact subject. Each project passed frozen installation, lint, type checks, unit and component checks, Next.js and OpenNext builds, prepared-artifact verification and the local whole-Worker health checks. The verification used synthetic local values. Inference confirmed all eight installed capabilities, doctor reported zero diagnostics and diff was empty. All six health-operation files matched current templates and installed fingerprints at mode `0644`. Both dependency locks matched the current default app lock. The verifier removed its temporary build trees.

The prior signed producing revision `0db17914a50cde2e00e53156f37095a91ff879d9` supplies matching compiled determinism and runtime evidence for the default app, the app with analytics, Calendly and multilingual, and portfolio with Resend only. These jobs checked creation and inference, fixture bytes and executable bits, frozen installation, signatures, builds, the whole Worker, server-only Effect build evidence and local browser behavior. The audit tool returned exit 1 and its configured acceptance threshold returned exit 0. The app with persistence and Resend supplies additional evidence for that composed selection. [Compiled default app](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975436892) · [App with public integrations](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975436886) · [Portfolio with Resend](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975436846)

## Existing-repository lifecycle

The compiled Site-to-App transition and compiled Site email lifecycle used ordinary fingerprint-bound plan and apply in disposable linked worktrees. The Site-to-App apply and the Site email add, remove and readd operations each matched all six expected health-operation file bytes and managed fingerprints at mode `0644`. The tests verified exact changed paths, applicable migrations, installed agreement and the ordinary generated-project verification. The resulting source evidence stops at the builder's verified-final-diff approval boundary.

At signed ancestor `0db17914a50cde2e00e53156f37095a91ff879d9`, five compiled transition cases covered supported Site-to-App variants, content preservation, production verification and refusal/recovery paths. Five of the six foundation-optionals cases covered compiled lifecycle behavior, including current portfolio and site email addition, removal and readdition and supported retained installed views. The additional case checked creation refusals. The separate source-level eight-subset matrix supplies policy, state ordering and preservation evidence with an injected verifier. The accepted persistence receipt separately corroborates email preservation during App persistence changes. [Compiled transitions](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975437229) · [Compiled Foundation optionals](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975437066) · [Persistence receipt](2026-12-10-application-persistence-certification-receipt.md)

## Evidence scope

The verified local outcomes concern the exact current Foundation subject. Portfolio transition still requires its separate visual admission. Deployment, provider behavior, production readiness and program closure have separate evidence and acceptance requirements. [Certification protocol](../governance/review-and-contribution.md#capability-certification-planning)
