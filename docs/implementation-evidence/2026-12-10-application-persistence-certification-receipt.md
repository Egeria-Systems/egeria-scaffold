# Application persistence certification receipt

**Certification capability:** `application-persistence`
**Certification descriptor version:** `0.2.0`
**Certification behavior-contract digest:** `sha256:07740afcd637972b0de5cf5c538e697ae09a901eb52409eac30533a04d8374c7`
**Certification evidence revision:** `70163c626baf340c5a359f74ffe240da530c9541`
**Passed certification outcomes:** `cleanup-recovery, deployed-application, existing-repository-lifecycle, fresh-scaffold, provider-confirmed`
**Reviewed certification outcomes:** `cleanup-recovery, deployed-application, existing-repository-lifecycle, fresh-scaffold, provider-confirmed`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Evidence subject and source

The tests covered the explicit persistence selection on `app@0.3.0` on December 9, 2026. The hosted run used the accepted evidence revision. The local checkout shared its exact source tree `440118ddad4b9e986fbfd20c41f9012393f3a948`. Local verification used Node `22.23.2` and pnpm `11.28.1`. The hosted artifact binds the generated source, lockfile and reviewed SQL to the same run and revision. [Accepted source and CI](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48434095524) · [Sanitized hosted receipts](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48436670803/artifacts/16353372228)

## Fresh scaffold

The protected workflow exercised actual compiled CLI generation with persistence, verified the installed tuple through inference, checked healthy diagnostics and an equal diff, installed the frozen lock and checked dependency integrity. Qualification built the generated staging app through Next and OpenNext and ran the D1 binding tests and the closed Worker rehearsal. [Generated app qualification](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48436670803)

Local generation and prepared-target verification exercised persistence with Jobs and with Jobs plus Email. Each composition recorded 21 passing development commands, 13 passing staging commands and 13 passing production commands using synthetic local configuration. Each target exercised the built Worker, D1 bindings, browser preview and prepared-artifact checks. The separate persistence-plus-email fixture completed its pre-preview checks. Its initial browser preview exited during startup. The isolated retry passed 10 Chromium tests and verified the prepared artifact before and after.

## Existing repository lifecycle

Actual compiled CLI addition and removal succeeded on separate disposable app worktrees. Each applied an exact plan fingerprint, reported 22 changed paths that matched the working-tree inventory and wrote its expected migration record. Independent compiled inference, doctor and diff confirmed the resulting installed state. The addition ran Workerd and D1 binding checks. The removal retained `transactional-email-resend@0.2.0` and the exact application-owned migration SQL.

For removal, a local Workerd D1 export was imported into separate local storage and read back. The export and the recovered database each had the expected migration and synthetic witness row. The original local rows were still present after source removal. Five focused tests also covered incorrect approval, unsupported site selection, incomplete removal evidence, reviewed re-addition and local migration rehearsal with inherited remote target inputs.

## Deployed application

The original protected attempt applied the reviewed synthetic migration once. The successful follow-up used the exact retained migration, checked the same isolated database and deployed the generated headless staging app as a closed Worker. It verified the approved singleton schedule, completed the observation window and reactivated the original inert Worker. The continuation recorded zero migration applications. [Original migration attempt](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48407624954) · [Protected continuation](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48436670803)

## Provider confirmation

Authenticated Cloudflare Live Logs recorded `D1_SCHEDULED_WITNESS_PASSED` within the approved minute, at 7:44:58 p.m. Toronto. The independent verifier matched the one observed record to the audited deployment, exact Worker version and hosted receipt. An independent D1 read verified one reviewed migration ledger entry and one synthetic witness row. The provider record lacked a request ID, so the verifier counted matching records. [Protected staging evidence](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48436670803)

## Cleanup and recovery

The workflow removed the schedule and reactivated the original inert Worker at 100 percent. Signed-in readback after 15 minutes confirmed the audited parked rollout, disabled Worker and preview URLs, an empty domain and route inventory and zero Cron triggers. The hosted check confirmed the inert binding and secret inventory, and independent anonymous requests for `/` and `/api/health` returned Cloudflare HTTP 404. The hosted job independently verified the migrated database after parking. [Closure receipts](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48436670803/artifacts/16353372228)

A separately approved Cloudflare Time Travel restore returned the isolated test database to the exact pre-migration bookmark. The native audit confirmed one successful restore event at 10:43:32 p.m. Toronto. An independent SQL read returned zero application schema entries, migration ledger tables and witness tables. The provider returned an undo bookmark, retained privately. [Repository D1 staging policy](../governance/shared-test-deployment.md#dedicated-d1-staging)

On December 10, a separate protected GET-only readback matched the original parked deployment and inert version. The Cloudflare reverse-reference inventory confirmed zero inbound service callers and an empty custom-domain inventory. This is the first retained independent inbound-service confirmation, following the December 9 lease release. At 12:50 p.m. Toronto, a signed-in check matched the same rollout at 100 percent traffic and verified an empty zone route inventory and both URL controls disabled. The supplemental run used the same D1 verification source at revision `95c1c72e9f1bfcd37a0f88c4073505c5d318d927`. [Protected closure readback](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48604880529) · [Readback receipt](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48604880529/artifacts/16435041849)

## Scope and renewal

The provider evidence covers the dedicated synthetic D1 staging exercise. The prepared production targets used local Workerd and synthetic configuration. The composition evidence covers D1 behavior with the selected companion capabilities. Renew affected evidence after material changes to the descriptor, generated inputs, provider contract, lifecycle or recovery behavior. [Certification protocol](../governance/review-and-contribution.md#capability-certification-planning)
