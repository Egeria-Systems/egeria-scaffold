# Deployment Cloudflare deployed application certification receipt

**Certification capability:** `deployment-cloudflare`
**Certification descriptor version:** `0.18.0`
**Certification behavior-contract digest:** `sha256:2a1928592d7db02e10d8a75750f92f822fea4838d3b87837fe43d99f20a30ab9`
**Certification evidence revision:** `0e545d54bb7f5a279e07c9649204f57d0c3a9cfd`
**Passed certification outcomes:** `deployed-application`
**Reviewed certification outcomes:** `deployed-application`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Deployed application

The approved protected exercise generated and verified the exact combined application, deployed the reviewed candidate to a dedicated synthetic Worker, and read back its release identity before enabling protected ingress. The authenticated readiness and named Chromium journey passed. The browser checked HTTP 200, visible main content and the permitted request boundary. A second protected check confirmed the same release and anonymous denial. The workflow required exactly one passed browser test and zero retries, skips, unexpected results or flaky results. [Protected exercise job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48928847105/job/150485864321)

The deployment and ingress receipts agree on the Worker, version, deployment, source and recorded authority. The original run later failed park and closure verification. Its successful deployed-app steps remain the evidence for this outcome. The later restoration and verified closure have separate receipts. Browser output was evaluated by the protected workflow and was not uploaded separately. The witness covers the authenticated home, its permitted assets, health release identity and anonymous denial. [Deployment receipt](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48928847105/artifacts/16596909587) · [Ingress receipt](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/48928847105/artifacts/16598000282)
