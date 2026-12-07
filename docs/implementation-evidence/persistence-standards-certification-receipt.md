# Persistence standards certification receipt

**Certification capability:** `standards`
**Certification descriptor version:** `0.10.0`
**Certification behavior-contract digest:** `sha256:109efca6d92a045a6e3fb8b70d7f25d34b80a4b3911d23d722ff3196566df188`
**Certification evidence revision:** `cfab1621164fcdb2ec85984dc2a5975b628e1844`
**Passed certification outcomes:** `existing-repository-lifecycle, fresh-scaffold`
**Reviewed certification outcomes:** `existing-repository-lifecycle, fresh-scaffold`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Evidence and acceptance

The accepted application-environment implementation is PR #174 at `32419ee2d0beb08a16a52f774190a7792ea18f4c`, tree `fb1ea2eb296b1e23d3b72738a2cfea23e6f62a3c`. The local verification ran on the stated descendant on December 7, 2026, with Node `22.23.2` and pnpm `11.28.1`. Requirements, architecture and test-evidence reviewers independently checked both outcomes. The repository owner accepted them at that evidence revision. [Implementation predecessor](https://github.com/Egeria-Systems/egeria-scaffold/pull/174)

## Fresh scaffold

The compiled CLI created and inferred the ordinary app and the persistence app. The ordinary app selected `standards@0.9.0` and matched 117 committed fixture paths in bytes and modes. The matching hosted fixture test exercised the ordinary app Worker and recorded its expected D1 skip. The persistence app selected `standards@0.10.0` and matched 130 committed fixture paths in bytes and modes. [Ordinary app verification](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47787189798/job/146520648780)

The public generated-project verifier passed on the persistence app. It exercised frozen dependencies, lint, types, unit and component suites, Next and OpenNext builds, the Worker and D1 binding, 10 development browser tests, 10 preview browser tests and 12 transport tests. The installed registry signatures passed. The all-severity audit recorded one low finding, with zero moderate, high or critical findings and a passing project audit threshold. The first attempt failed during cleanup when private instrumentation changed the preview process group. The unchanged fixture passed verification and cleanup with corrected instrumentation.

## Existing repository lifecycle

The compiled CLI planned and applied `application-persistence@0.2.0` to a clean synthetic app worktree with its exact approval. It reported 22 changed paths. Both the lockfile and workspace matched the separately committed persistence fixture. A separate persistence worktree successfully planned and applied `multilingual@0.1.1`, reporting 27 changed paths. It preserved the installed standards subject, package scripts and dependencies, lockfile, workspace and application-owned About content. Both applications executed Worker and D1 checks and agreed with separate final inference. Both disposable worktrees reached their verified-final-diff checkpoint.

The wrong fingerprint and the unsupported site plan and apply refused before package commands, preserving file bytes, modes and Git state. Source inspection established the order of verification, re-inference, migration and installed state publication. Final migration, installed state and inference were checked on disk.

## Scope and renewal

This evidence covers the two listed local outcomes for the exact descriptor subject. Deployed behavior, provider operations, npm publication and production readiness have separate evidence and approval. Changes to the subject, recipe inputs, verification contract or relevant dependencies require rechecking affected evidence. Raw receipts and reviewer dispositions remain in private evidence storage. [Certification protocol](../governance/review-and-contribution.md#capability-certification-planning)
