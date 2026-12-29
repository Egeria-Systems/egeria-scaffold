# Deployment Cloudflare fresh scaffold certification receipt

**Certification capability:** `deployment-cloudflare`
**Certification descriptor version:** `0.18.1`
**Certification behavior-contract digest:** `sha256:b480278a72ea222c55aca83402b54c6443a6cd7366185a4bfc87b52ee7eca22b`
**Certification evidence revision:** `60cf33083ae4848801860c6fa7a5d82b5b81af9b`
**Passed certification outcomes:** `fresh-scaffold`
**Reviewed certification outcomes:** `fresh-scaffold`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Fresh scaffold

The first protected attempt used the compiled CLI to generate a fresh App with Deployment Cloudflare `0.18.1`, application persistence `0.2.0`, background jobs `0.4.0` and transactional email `0.2.0`. It matched the generated project to the pristine combined fixture tree `3e6f4a982b8767a7d0ce1dbd80f157df85387312` before adding the read-only staging witness. Frozen installation, build and native staging artifact verification passed. [Protected exercise job](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/52411329808/job/162123834851)

The immutable deployment intent binds the generated witness commit `743c7b851b7523674cb868fe9519986b51f5cbf9`, lock SHA-256 `5c80213ea0c5c0bbee903ff4c947bc9c7726a8620c596130e9a32622929a10e4` and prepared receipt SHA-256 `bfdee551df5ab893ec43e6544836dc059085e164952f85b178b90fec316d1ed5`. The original run later failed during parking. The fresh build and preparation checks completed before the deployment. [Deployment intent](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/52411329808/artifacts/18099093439)
