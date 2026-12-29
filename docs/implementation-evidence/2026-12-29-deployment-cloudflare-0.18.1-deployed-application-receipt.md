# Deployment Cloudflare deployed application certification receipt

**Certification capability:** `deployment-cloudflare`
**Certification descriptor version:** `0.18.1`
**Certification behavior-contract digest:** `sha256:b480278a72ea222c55aca83402b54c6443a6cd7366185a4bfc87b52ee7eca22b`
**Certification evidence revision:** `60cf33083ae4848801860c6fa7a5d82b5b81af9b`
**Passed certification outcomes:** `deployed-application`
**Reviewed certification outcomes:** `deployed-application`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Deployed application

On the first protected attempt, the workflow deployed the prepared combined App with persistence, background jobs and transactional email to the dedicated synthetic Worker. It verified the release identity and authenticated health before the Chromium journey. The one read-only Chromium case passed. The post-browser checks confirmed the same release and anonymous denial. [Protected exercise job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/52411329808/job/162123834851) · [Deployment confirmation](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/52411329808/artifacts/18099397346) · [Ingress confirmation](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/52411329808/artifacts/18099717631)

The original job later failed while verifying the parked state. The deployment, health and Chromium steps supply the deployed application evidence. A separate protected reconciliation later verified cleanup and disposition. [Cleanup and recovery](2026-12-29-deployment-cloudflare-0.18.1-cleanup-recovery-receipt.md)
