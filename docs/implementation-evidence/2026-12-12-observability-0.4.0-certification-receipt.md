# Observability application environment certification receipt

**Certification capability:** `observability`
**Certification descriptor version:** `0.4.0`
**Certification behavior-contract digest:** `sha256:1da86ce88e9257fc0d33dfb0a9f379919c32b58f1337c4b4ae9699ded0770a16`
**Certification evidence revision:** `6c38c707877d1b22a896bfed8e4a436574e28d5a`
**Passed certification outcomes:** `cleanup-recovery, deployed-application, fresh-scaffold`
**Reviewed certification outcomes:** `cleanup-recovery, deployed-application, fresh-scaffold`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Fresh scaffold

The protected exercise used the compiled CLI to generate the fresh application, infer the exact installed subject and verify its health and empty final diff. The successful job recorded 30 checks, including 19 generated-project checks and seven focused diagnostics checks, Worker execution and ownership-checked removal of the disposable project. The named no-sink checks verify that missing Better Stack configuration produces no requests to that sink. Safe operational console events remain available. [Protected exercise job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47424264207/job/145360565302)

The later generated-projects job on `0db17914a50cde2e00e53156f37095a91ff879d9` verified the corresponding current app fixture and its exact Observability subject. It passed frozen installation, registry signature checks, Next.js and OpenNext builds, Worker integration, development and preview browser journeys, and visual comparisons. The audit command returned exit 1 and its configured threshold passed with exit 0. This job corroborates the current dependency and runtime inputs. The protected exercise remains the producing revision for the certification outcomes. [Current app fixture job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48207589597/job/147975436981)

## Deployed application

The protected exercise verified staging readiness, bounded server and browser diagnostics, Worker identity and reconciliation of the eight-case, 13-request matrix. The contemporaneous operator record reports five browser and two server event correlations in Better Stack. The matrix expected nine Cloudflare records. Cloudflare log ingestion was outside the observations. Only synthetic diagnostics were used. [Protected exercise job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47424264207/job/145360565302)

The retained Worker identity artifact matched the GitHub digest. The seven-day certification artifact expired, so the original per-event evidence cannot be replayed. The successful upload and digest in the producing job and the contemporaneous operator record support the historical outcome. [Worker identity artifact](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47424264207/artifacts/15890667902)

## Cleanup and recovery

The initial cleanup installed the intended inert version and encountered a follow-up verification failure. A subsequent protected read-only reconciliation matched the same Worker and cleanup version, then verified both public URL controls disabled and the temporary Worker secrets absent. The original attempt, replacement version, reconciliation and original exercise identity artifacts matched their GitHub digests. The operator observed anonymous denial, closed the browser session, recorded the approved time limits for credentials and synthetic-event retention, and released the historical lease. The historical verification describes the closed deployment at that time. [Initial cleanup](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47427832036) · [Read-only reconciliation](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47429207361/job/145377762268)

## Evidence scope

Reuse relies on the matching exact subject and relevant behavior. This renewal uses the protected historical result and the later generated-project verification. It involved no fresh provider deployment, credentials or telemetry exercise. [Certification protocol](../governance/review-and-contribution.md#capability-certification-planning)
