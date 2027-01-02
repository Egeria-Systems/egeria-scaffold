# ADR-0015: Vitest 5 generation and retained histories

**Status:** Accepted

**Date:** 2026-09-12

[ADR-0016](0016-optional-application-persistence.md) supersedes only the standards-version requirement for explicit application-persistence selection; this ADR continues to own default generation and retained histories.

[ADR-0020](0020-application-environments.md#generation-and-precise-supersessions) narrowly permits retiring related unused executable recipes, installed snapshots and historical edges when the complete environment generation activates, with its explicit early-retirement exception for the three unused intermediate recipes. This decision remains the historical owner of the exact Vitest generations below. Preserve public generation until activation, historical receipts afterward, installed-manifest authority and zero-write refusal for unsupported or mixed tuples; no old-to-new migration is implied.

## Patched public generation

The approved unused-public-generation retirement in [ADR-0020](0020-application-environments.md#early-retirement-of-unused-public-generations) supersedes continued executable retention of the earlier recipes and upgrade edges described below. Those decisions and exact receipts remain historical provenance.

Current public schema-1 recipes are `portfolio@0.11.7`, `site@0.12.7` and `app@0.2.7`. They pin Vitest `5.0.3`, pin Next `16.4.1`, and use ordinary standards `0.5.1` or persistence standards `0.6.1`. The explicit internal environment candidate keeps its recipe identities and uses ordinary standards `0.9.0` or persistence standards `0.10.0`; the [deployment and jobs candidate](../architecture/capability-model.md#deployment-and-jobs-internal-candidate) owns its exact deployment compositions. The compatibility proof pins Next `16.4.1`, ESLint config `16.4.1` and Vitest `5.0.3`; its root lock renews only the necessary dependency closure. The proof-only ESLint alignment and the [security dependency renewal](#security-dependency-renewal) below own the bounded direct-declaration and toolchain exceptions. Public standards and observability package releases, Node `22.23.2`, Effect, all other direct declarations, unrelated overrides and release-age policy remain unchanged.

Five current public lock families and three distinct internal families own these exact graphs. Earlier public locks and fixture generations have no executable selector. Installed supported tuples remain authoritative independently of defaults; reordered capability declarations do not change their meaning. Retired, incomplete, or mixed tuples refuse rather than reconstructing compatibility.

These changes provide no new visual admission or capability certification. Existing receipts apply only to their exact revision and subject; changed standards metadata remains pending with no inherited evidence.

### Security dependency renewal

The security successor selects exact pnpm `11.28.1` for the current builder, compatibility proof and generated repositories, while retaining Node `22.23.2`. This renewal supersedes only the earlier current-generation pnpm-unchanged limitation and the exact Zod-edge disposition in [Proof ESLint alignment](#proof-eslint-alignment) for renewed current graphs; their original receipts remain historical. The official release separates minimum-release-age validation from the tighter time-based selection cutoff and adds a mature fallback. Retain exact package-manager enforcement, the normal `1440`-minute age, generated time-based resolution, strict policy behavior and all unrelated security settings. This decision grants no global Volta/Corepack change or older-client migration.

Builder-core's direct Zod declaration advances from `4.6.5` to `4.6.6`. The renewed root/proof graph selects `4.6.6` for both that declaration and its compatible hooks/validation peer edges through native manifest preference. Generated graphs select compatible transitive Zod `4.6.7`; add no generated direct declaration or Zod override to force the older transitive target. The builder-owned root and [generated dependency policy](../../packages/builder-core/templates/common/dependency-security/pnpm-workspace.yaml) add only the compatible convergence entries `body-parser@: 2.4.0` and `undici@: 6.29.1` beyond the existing bounded override renewals. The existing regular Miniflare and jsdom overrides retain their separate Undici `7.30.1` and `8.12.2` branches. These convergence entries do not authorize incompatible parent-range rewrites, parent/direct declaration bumps, weaker age or peer policy, audit exceptions or wider dependency renewal.

The five public and three internal lock families, root/proof graph, exact runtime consumers, managed fingerprints and state controls renew through their existing owners. Preserve public schema `1`, unactivated internal identities, installed-manifest authority, independent optional capabilities, jobs/refusal boundaries and the approved unused-generation retirement/recovery gates. Capability descriptor identities/digests, public package versions and historical receipts remain unchanged unless a concrete consequence receives separate approval. One private Darwin/ARM64 frozen installation with scripts disabled does not transfer compatibility, peer, audit, runtime, visual or certification acceptance to the remaining subjects; full applicable verification and independent final review still gate adoption.

### Next security renewal

On 2026-10-22, the public dependency successor advances Next from `16.3.8` to `16.4.1` for [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw), [GHSA-673q-mjm6-r5xr](https://github.com/advisories/GHSA-673q-mjm6-r5xr) and [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r). The vendor's [16.4.1 release](https://github.com/vercel/next.js/releases/tag/v16.4.1) fixes all three. The five public, three internal and root/proof locks renew only Next, its exact environment and platform compiler packages, and required peer/snapshot records. The existing Next override advances its upper bound and target to the fixed version; unrelated selected versions and policy remain exact.

The prior public `portfolio@0.11.5`, `site@0.12.5` and `app@0.2.5` identities retire under the precise [unused-generation exception](0020-application-environments.md#early-retirement-of-unused-public-generations). Independently frozen predecessor controls retain their original project/state bytes and refusal coverage. The internal candidate identities remain unchanged and explicitly selected. Next and its lock/workspace fingerprints are builder-owned, so this dependency renewal does not advance the unchanged standards descriptors or package versions. The [compatibility record](../compatibility/nextjs-cloudflare.md#current-local-dependency-renewal) distinguishes current verification from the immutable historical snapshot.

### Next.js 16.4.5 security successor

Fresh schema-2 generation and the compatibility proof select Next.js `16.4.5` for [GHSA-mfr8-8qww-v76h](https://github.com/advisories/GHSA-mfr8-8qww-v76h). The current generator selects six matching successor lockfiles, and the root lock renews the proof graph. Each graph changes only the Next.js release, its environment and compiler packages, and the affected peer and snapshot records. The proof's separate `eslint-config-next@16.4.1` patch and the existing OpenNext and toolchain selections stay exact.

The successor originally retained installed schema-2 projects on Next.js `16.4.1`. The [installed Next.js retirement](0020-application-environments.md#installed-nextjs-retirement) supersedes that retention. The proof's separate ESLint patch remains active. [Current generation and fixtures](../architecture/capability-model.md#current-environment-generation)

### Temporary picomatch CI exception

During PR #177, the user authorized a temporary CI exception for the [picomatch advisory](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) on five exact generated dependency graphs. It expired on November 21, 2026. The earlier braces allowance expired on October 10, 2026. The [original policy](https://github.com/Egeria-Systems/egeria-scaffold/blob/117ab777030c4d0fd1b92f2ec774b53b51ca12fe/scripts/dependency-audit-exception.json) records the exact scope and limits. The former moderate threshold for CI was superseded by [dependency audit reporting](#dependency-audit-reporting).

### Proof ESLint alignment

The compatibility proof selects `eslint-config-next@16.4.1` to retain its existing Next/config minor-version alignment contract. Its independent ESLint `9.39.5` and typescript-eslint `8.70.0` boundary remains unchanged. Only the root workspace's exact `@next/eslint-plugin-next` patch and fast-glob-removal parent keys advance from `16.3.5` to `16.4.1`; the canonical literal-root patch bytes remain unchanged.

This proof-only correction permits the config/plugin package records and necessary importer, peer and snapshot edges in the root lock, plus the exact Zod edge changes described below. The eight generated lock graphs, generated lint declarations, capability descriptors, package versions and historical receipts remain unchanged. The [current compatibility record](../compatibility/nextjs-cloudflare.md#current-local-dependency-renewal) distinguishes renewed local evidence from historical acceptance.

The accepted native root resolution changes `eslint-plugin-react-hooks@7.1.1` from `zod@4.6.1` to the already present `zod@4.6.5`, rebinds the `zod-validation-error@4.0.2` peer snapshot to `4.6.5`, and removes the unused `4.6.1` package/snapshot records. Builder-core already selects exact `zod@4.6.5`; its importer and that package's integrity remain unchanged. The resolver's internal reason is unknown. This accepts only the observed six semantic differences, not general dependency convergence.

### Adapter and scoped glob renewal

The 2026-10-22 compatibility amendment selects OpenNext Cloudflare `1.20.12`, required AWS adapter `4.1.11` and Wrangler `4.148.0` for the proof and current generated graphs. Deployment descriptors advance to their exact patch successors `0.3.1`, `0.4.1`, `0.5.1`, `0.6.1` and `0.7.1`; their pending records and renewed private plan do not inherit certification evidence. The preceding proof failed workerd checks because its adapter did not inline `server/preview-props.json`; compatibility with the corrected graph requires actual runtime verification.

The exact parent override `@node-minify/core@9.0.2>glob=10.5.0` removes the vulnerable `glob@10.3.3` edge reported by [GHSA-5j98-mcp5-4vw2](https://github.com/advisories/GHSA-5j98-mcp5-4vw2). It introduces only the required `jackspeak@3.4.3` and `package-json-from-dist@1.0.1` selections. Root and generated workspace policies share that scoped override; release-age, peer, audit and build-permission policies remain unchanged.

[ADR-0016](0016-optional-application-persistence.md#workers-types-patch-successor) owns persistence `0.1.1` and its exact Workers-types peer correction. Only the persistence graph also accepts the observed native `tsx@4.23.13 -> esbuild@0.28.2` edge in place of `0.28.1`: both satisfy the existing `~0.28.0` declaration, and the selected package/platform records already exist unchanged in the graph. The resolver's internal reason is unknown. This exact disposition authorizes no wider convergence, override or manual lock reconstruction. All current security and runtime gates remain required.

### Matcher and traversal security repair

The matcher and traversal repair first reviewed on 2026-11-04 replaces the old `@node-minify/core@9.0.2>glob=10.5.0` edge above with exact `14.0.3`, adds `@opennextjs/cloudflare@1.20.12>glob=14.0.3`, and selects `minimatch@>=7.0.0 <11.0.4=11.0.4`. These inspected cross-major edges narrowly supersede the earlier prohibition on incompatible parent-range rewrites for this closure only. [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) requires fixed traversal cancellation; glob `14.0.2` still bundles the minimatch amplification defect, while `14.0.3` includes its correction. [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)'s corrected affected range starts at minimatch `7.0.0`; retain legacy `3.1.5` consumers and require a fresh ordinary audit rather than suppressing the stale broader report.

This is an in-place correction of the present unused, unshipped public schema-1 and explicit internal schema-2 candidates, based on [ADR-0020's unused-tool attestation](0020-application-environments.md#early-retirement-of-unused-public-generations). Retain their current recipe identities, direct package declarations and descriptor identities. Preserve original fixture project/state bytes, fingerprints and recovery evidence before replacing only canonically regenerated workspace, lock and state surfaces. Do not reinterpret or migrate an existing materialized client project; evidence of client consumption or a materially different support requirement requires a new decision before continuing.

Root/proof and all five public and three internal lock families renew only this causal closure. Preserve unrelated selections, Node `22.23.2`, pnpm `11.28.1`, release age, generated time-based resolution, peer checks, script permissions and audit policy. Actual consumer, generated-project and lifecycle evidence must be renewed before acceptance. Fresh non-update visual measurements remain separate from exact-manifest human acceptance and lifecycle admission; neither the old admission record nor canonical PNG bytes changes automatically. The [compatibility record](../compatibility/nextjs-cloudflare.md#matcher-and-traversal-security-repair) records executed evidence and remaining limits.

### Generated glob and cross-spawn security successor

The original security successor selected `glob@14.0.6` for both `@node-minify/core@9.0.2` and `@opennextjs/cloudflare@1.20.12`, and `cross-spawn@7.1.0` for `eslint@9.39.5`. Glob's default ESM and CommonJS entry points embed an older matcher. A version-pinned patch selects the unbundled entries shipped by the same package. Both parents then use `minimatch@11.0.8` with `brace-expansion@5.0.12` and `@isaacs/nonrecursive-glob-match@1.1.0`. TypeScript ESTree uses the same matcher through the existing workspace override. Consumers of `minimatch@3.1.5` retain their selection. The workspace selects `ws@8.23.0` for Miniflare and `terser@5.51.3` for the generated minifiers. The 1,440-minute release age and audit policy apply. [Glob advisory](https://github.com/advisories/GHSA-qxr8-q827-836c) · [Cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) · [Minimatch GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) · [Minimatch GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) · [Minimatch GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75) · [WebSocket advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [Terser advisory](https://github.com/advisories/GHSA-6jpm-p5cq-9q44)

Fresh schema-2 projects now select `cross-spawn@7.1.1` for `eslint@9.39.5`. The root and proof workspace selects that version for its three installed ESLint versions. The workspace policy and six recipe locks from the `7.1.0` generation are archived exactly. That generation retains the Glob patch and the earlier `7.0.6` policy retains its own workspace and locks. [Cross-spawn GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f).

The builder owns `patches/glob-unbundled-entries.patch` and its workspace registration. A future upstream release can replace the patch for fresh projects once both module formats and the minifier and OpenNext consumers use a corrected matcher and pass the frozen install, build, signature and audit checks. Retain the original patch, registration, workspace, recipe locks and installed state for supported patched projects until an explicit migration or retirement.

An installed schema-2 project retains its workspace policy and corresponding recipe lock across reconstruction and eligible lifecycle changes. Its managed workspace fingerprint identifies the dependency policy within the installed recipe family. When a builder seed is present, its lock fingerprint must agree. Moving between eligible families selects the target lock from the same policy. All three generations remain subject to current advisory checks. Exact pairs with recorded audit counts must still match those counts. Fresh visual measurements and provider certification retain their separate approvals.

### Semver security renewal

Fresh schema-2 recipes and the root workspace shared with the compatibility proof select `semver@6.3.2` and `7.8.6` for the two affected major lines. The native resolver renews only those package records, their snapshots and their dependent edges in the root workspace and in five distinct generated graphs per Standards cohort. The two major-bounded overrides retain the normal 1,440-minute release age, the pinned toolchain, generated time-based resolution, the existing peer and script rules, and the moderate audit threshold. Low minimatch remains a separate advisory. [Semver advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)

A fresh project requested with the legacy Standards cohort keeps npm Standards `0.1.0` and its rendering choices. It uses the same current workspace policy as released Standards and selects its own compatible lock. The preceding released Standards generation keeps its byte-identical workspace policy and six archived recipe locks. Installed legacy views and unmarked historical rendering contexts keep their exact policy and lock selections, including the original bare lock identities. The builder selects an installed cohort using its workspace and lock controls, preserves that cohort during eligible lifecycle operations and rejects known mixed controls. The released Standards descriptor and npm package stay at their existing versions. Dependency source delivery leaves visual admission and exact-subject certification to their respective processes.

### Schema-2 Vite security renewal

Fresh schema-2 projects and the root workspace shared with the compatibility proof select Vite `8.2.6` for affected 8.2 releases. Its exact dependency edges select Rolldown `1.2.19` and retain PostCSS `8.5.26`. The native resolver also renews `@oxc-project/types` and the matching optional Rolldown platform bindings, including the WASI binding and its dependencies. Rolldown `1.2.19` restores compatibility on Linux x64/glibc CPUs without BMI2. [Upstream fix](https://github.com/rolldown/rolldown/pull/11617) These releases meet the existing one-day minimum age. The fresh generated view drops the previous `vite@8.2.4` age exclusion and keeps time-based resolution, the pinned toolchain, and the moderate audit gate. [Vite advisory](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)

Fresh generation keeps the selected Standards manifest and chooses its corresponding Vite-patched lock in each recipe family. Installed projects retain their recognized workspace and lock across reconstruction and eligible lifecycle operations. Older lock identities, workspace bytes, and the earlier Vite age exclusion remain available in their retained views. The builder rejects known mismatched controls before transforming a project. New visual measurements and certification remain subject to their existing acceptance gates.


### Schema-2 Next.js and Undici security renewal

Fresh schema-2 generation and the compatibility proof select Next.js `16.5.2` for the [December 15 security release](https://nextjs.org/blog/december-2026-security-release). The root and generated workspaces renew the existing Next override, the Undici `6.29.2` convergence and the Miniflare-specific `7.30.4` edge. The generated policy additionally selects Undici `8.14.1` for jsdom. These versions address the [Undici TLS advisory](https://github.com/nodejs/undici/security/advisories/GHSA-5p8q-mfqp-v63m) and [cache advisory](https://github.com/nodejs/undici/security/advisories/GHSA-v75p-g438-v7rr). The native Next closure also includes the matching image-optimization and compiler platform packages, Sharp and compatible peer snapshots. Fresh generation and the proof select OpenNext Cloudflare `1.20.20` with AWS adapter `4.2.2`. The prior adapter `1.20.12` incorrectly hoisted Next.js `16.5.2` compact Turbopack client-reference manifest subobjects outside their local scope, and a generated Worker reported a reference error before its health response. The renewed adapter preserves the local expression and passed the reproduced matching-health Worker case with the same pinned Wrangler `4.148.0`. The native graph renews the minifier closure, removes the unused fresh `@node-minify/core@9.0.2>glob` selector and binds the scoped glob override to the renewed adapter. Earlier installed workspace policies retain their selectors and exact bytes. Keep the generated ESLint declarations, Vitest, Vite `8.2.6`, Rolldown `1.2.19` and the current Node, pnpm, release-age, peer, build-script and moderate audit policies. The proof aligns `eslint-config-next` and its patched `@next/eslint-plugin-next` to `16.5.2` under the existing [proof ESLint alignment](#proof-eslint-alignment), renewing its exact root workspace override and patch selectors with unchanged canonical patch bytes. The proof retains ESLint `9.39.5`, TypeScript `6.0.3` and typescript-eslint `8.70.0`.

Each of the six recipe families now has one `16.5.2` seed per supported Standards package cohort. The previous `16.4.5` seeds and their exact Vite, semver and earlier workspace views remain installed choices. Fresh directories select the new policy even when preserving other supplied rendering choices. Installed rendering independently selects the actual Next and OpenNext declarations, their managed fingerprints, workspace fingerprint, exact deployment descriptor, recipe and Standards cohort. The paired deployment versions preserve all prior `1.20.12` subjects and select a distinct `1.20.20` subject for the same structural rendering view in fresh generation. The [current environment generation](../architecture/capability-model.md#current-environment-generation) identifies these finite pairs. Known crossed controls refuse. Custom locks retain their existing contract when the installed workspace and control tuple agree. Lifecycle operations retain the selected dependency view, preserve state-last verification and require their existing approvals.

The pinned Wrangler CLI contains a separate bundled Undici `7.29.1` copy. Its bytes remain inherited from the prior graph. The package-level overrides do not rewrite that vendor bundle. Include the bundled subject in the comprehensive preproduction dependency audit and obtain its applicable owner disposition. Vendor advisory applicability is independent of the registry feed's reported findings. All runtime, visual and certification acceptance gates continue to apply to their exact current inputs.

### Schema-2 parse5 and minimatch security renewal

This dependency policy superseded the fresh selection in [Schema-2 Next.js and Undici security renewal](#schema-2-nextjs-and-undici-security-renewal) while retaining its Next.js `16.5.2`, OpenNext Cloudflare `1.20.20`, Vite, Rolldown, Undici and published package versions. Fresh generated graphs select parse5 `8.1.1` through jsdom `30.0.1`, including its required entities `9.0.0` edge, and modern minimatch `11.0.10`. The root and compatibility proof renew the existing modern minimatch override to `11.0.10`. The existing minimatch `3.1.5` remains selected on its legacy parent edges. The [parse5 high advisory](https://github.com/advisories/GHSA-wp8c-jm64-5g84) blocks the existing moderate threshold. The [minimatch low advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w) is addressed in the same bounded closure. Keep Node `22.23.2`, pnpm `11.28.1`, the 1,440-minute release age, registry trust, peers, script policy, generator time-based resolution and strict moderate audit threshold.

Each of the six recipe families adds one exact parse5/minimatch seed for each Standards package cohort. The preceding twelve Next `16.5.2` seeds retain their recognized workspace and lock identity alongside all earlier installed policies. Fresh generation uses the renewed policy while preserving other selected rendering choices. Installed reconstruction and eligible lifecycle operations retain their exact recognized policy, reject known crossed workspace and lock pairs, preserve the existing compatible custom-lock contract and maintain state-last verification and existing approvals. Every existing descriptor and verification/certification subject retains its version and historical evidence.

The pinned native qualification of the ten distinct generated graphs and root/proof passed the exact frozen installs, strict peer checks and native audits with zero reported findings on those inputs. All 10,386 package-signature instances verified with no missing or invalid results. Runtime, visual and hosted verification and protected capability certification follow their existing gates on the exact producing revision.

### Schema-2 minimatch security renewal

Fresh schema-2 generation and the root workspace, including the compatibility proof, select modern minimatch `11.0.25` for [GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr). This policy supersedes the fresh matcher selection in [Schema-2 parse5 and minimatch security renewal](#schema-2-parse5-and-minimatch-security-renewal). Native resolution selects brace-expansion `5.1.6` throughout. The fresh generated locks select `@isaacs/nonrecursive-glob-match@1.1.13`. The root workspace and proof select `1.1.14`. Legacy minimatch `3.1.5` retains its existing parent edges. Verify the exact locked graphs under the existing age, peer, audit and registry signature checks.

The six recipe families each add two exact seeds for the supported Standards cohorts. Installed projects keep the retained workspace and lockfile pair selected by their recorded inputs, including the preceding `11.0.10` cohort. Known mismatched pairs refuse before mutation. Fresh fixtures regenerate their dependency controls with the new identity. Capability descriptors and all historical certification evidence retain their original subjects.

### Schema-2 Glob, ws and js-yaml security renewal

This policy supersedes the fresh selection in [Schema-2 minimatch security renewal](#schema-2-minimatch-security-renewal). The root workspace, compatibility proof and fresh schema-2 recipes use these overrides.

| Consumer | Selection | Advisory |
|---|---|---|
| OpenNext Cloudflare `1.20.20` | `glob@15.0.5` | [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq) |
| Miniflare `5.20261006.0-alpha` | `ws@8.23.4` | [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) and [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525) |
| js-yaml 4.x below `4.3.3` | `js-yaml@4.3.3` | [GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j) |

Register the unchanged [unbundled entry patch](#generated-glob-and-cross-spawn-security-successor) for Glob `15.0.5` so both module formats use the separately resolved minimatch `11.0.25`. The root graph selects path-scurry `4.1.8`. Generated graphs retain time-based resolution and select `4.1.2`. Keep the 1,440-minute release age, peer checks, script permissions and registry signatures. The moderate audit threshold applies to local qualification for this renewal. [Dependency audit reporting](#dependency-audit-reporting) governs CI and protected actions. The [low-severity Glob advisory](https://github.com/advisories/GHSA-w4g8-mp59-hhc3) still affects this pin and remains open for [preproduction remediation](#preproduction-dependency-remediation). Do not rely on `childrenIgnored` to enforce access restrictions.

Each of the six recipe families gains one seed per Standards cohort. Site with foundation and App share identical locks within a cohort. Retain all 84 previous seeds for installed projects. Preserve the installed workspace, lock and patch registration during reconstruction and eligible lifecycle changes. Reject crossed managed pairs before writing. A compatible custom lock remains readable, while a recipe change still requires exact source seed bytes. Installed projects need a separate migration to receive these fixes.

## Dependency audit reporting

From 2026-12-31, every dependency vulnerability audit in Scaffold verification CI reports warnings. This permanent decision supersedes the blocking Dependency Review threshold in [the source plan](../roadmaps/2026-08-04-nextjs-boilerplate-builder-best-reconciled-plan.md#19-cicd-and-deployment). It applies to selected draft and ready pull requests, main pushes, credential-free qualification and future audits, including generated CI. Keep the existing check selection. Use the [shared reporter](../../scripts/lib/dependency-audit.mjs) or equivalent isolated reporting for a different scanner.

Distinguish no findings, findings of any severity and an incomplete audit. Warn on findings, outages, timeouts, malformed or missing results, changed or unverifiable inputs and reporting failures. Continue independent checks. Preserve native outcomes, input fingerprints and sanitized evidence with the producing run. Keep GitHub Dependency Review for runtime and development changes. Its warning setting also affects license findings. Enforce any future blocking license or package policy separately.

Frozen installs, dependency sources, lock integrity, peers, registry signatures, builds, tests and visual comparisons retain their own failure outcomes. Successful CI cannot supply strict audit evidence for deployment, publication, release or production acceptance. Protected actions still need their own evidence for the exact candidate and their existing authorization. [Enforcement and producers](../architecture/enforcement-map.md#repository-quality-selection)

### Preproduction dependency remediation

Complete these repairs at the end of Scaffold implementation, before production. Verify supported fixes on the root and proof workspace and all affected fresh and installed graphs, including the [separate bundled dependency obligation](#schema-2-nextjs-and-undici-security-renewal). Retain release age, frozen lock, peer, signature, native audit and runtime verification. Track later findings through the same dependency maintenance and release review.

| Installed dependency | Advisory evidence | Repair to verify |
| --- | --- | --- |
| `ws@8.23.0` | High [GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234), [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr), [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525), [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) | `8.23.4` or a compatible secured successor |
| `glob@14.0.6` | Moderate [GHSA-c2rc-mfgr-7g6v](https://github.com/advisories/GHSA-c2rc-mfgr-7g6v), [GHSA-hp5p-9wvv-f553](https://github.com/advisories/GHSA-hp5p-9wvv-f553), [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq). Low [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3) | Check `15.0.14` or a compatible secured successor with OpenNext, node-minify and the version-pinned patch |
| `js-yaml@4.3.2` | High [GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j) | `4.3.3` or a compatible secured successor |

## Context

The generated test foundation must support Vitest 5 without silently changing existing materialized repositories. Existing standards upgrades retain original recipe provenance, and historical app generation and incoming transitions have two valid Vitest 4 declarations. A new default must not change the descriptors, rendered bytes, dependency locks, diagnostics, or supported lifecycle operations of those repositories.

This ADR supersedes only [ADR-0013](0013-convergent-app-profile.md)'s exact current recipe and incoming-edge limitation. It retains that ADR's complete production-site experience, independent optional capabilities, no-deletion transition policy, ownership, state-last persistence, recovery, and final-diff approval. [ADR-0001](0001-materialized-profile-recipes.md)'s materialization and installed-manifest authority and [ADR-0014](0014-selective-effect-application-runtime.md)'s Effect boundary remain unchanged.

## Decision

The initial Vitest 5 generation selected standards capability `0.5.0` and Vitest `5.0.0` with these exact recipe versions:

| Profile | New recipe |
|---|---|
| `portfolio` | `0.11.0` |
| `site` | `0.12.0` |
| `app` | `0.2.0` |

The app recipe continues to materialize exact `app-foundation@0.1.0 + site-routing@0.4.0`. Public standards remains `0.1.0`; generated app Effect remains `4.0.0-rc.112`. This change creates no package release, backend capability, new test environment, or builder/CLI test-runner migration.

That generation added only these incoming app transitions, each across all eight existing Calendly, multilingual, and analytics subsets:

```text
portfolio@0.11.0 -> app@0.2.0
site@0.12.0 -> app@0.2.0
```

Every previously supported exact edge remains available with its retained endpoints. In particular, `portfolio@0.10.0 -> app@0.1.0` and `site@0.11.0 -> app@0.1.0` remain historical operations. No automatic standards `0.4.0` to `0.5.0`, Vitest 4 to 5, or mixed-generation profile transition is introduced. Unknown, skipped, and otherwise unsupported edges continue to refuse before mutation.

Builder-core selects a finite retained catalog and recipe view from validated controls and authoritative installed capability metadata. Original recipe provenance alone cannot choose an installed descriptor. Keep one descriptor per capability identifier and one recipe per profile in each selected view. Preserve existing diagnostic outcomes and optional-operation eligibility, including existing refusals for older histories.

Historical descriptors, generated output, installed fingerprints, dependency locks, and recorded visual inputs remain exact. Retain both valid historical app declarations: fresh app `0.1.0` declares Vitest `4.1.11`; incoming historical app transitions preserve their source's `4.1.10` declaration and approved override. Neither declaration is normalized by unrelated optional lifecycle operations. New standards inference requires exactly Vitest `5.0.0`.

Each new recipe selects its own reviewed lock matching the exact Next/ESLint/Vitest graph and app Effect graph. Existing release-age, security override, frozen-install, and build-script policies remain in force. The generated jsdom setup uses jest-dom's public matchers and Vitest's matcher extension contract while preserving the existing cleanup behavior and TypeScript/lint policies.

The new standards descriptor subject remains pending with a renewed task plan and no carried-forward certification evidence. Historical evidence continues to certify only its exact recorded subject.

## Dependency security successors

The September intermediate cohort below is historical. [ADR-0020](0020-application-environments.md#early-retirement-of-unused-intermediate-recipes) supersedes its executable retention, including original and corrected declarations; complete historical bytes and visual records remain preserved. The later current dependency successors remain supported.

The dependency-only successor dated 2026-09-29 selected schema `1.0.0` recipes `portfolio@0.11.1`, `site@0.12.1` and `app@0.2.1` for new public generation. Fresh generation declares Next `16.3.6`, matching its existing resolved security graph; explicit internal environment candidates use the same corrected declaration. Capability descriptors, all other direct dependency declarations, runtime and presentation sources, settings and removal policies remain unchanged. The exact graph substitutions are `next@16.3.6`, `fast-uri@3.1.8`, major-preserving `brace-expansion@1.1.21`, `2.1.7` and `5.0.12`, Miniflare's `undici@7.29.1` and jsdom's `undici@8.10.2`. The root tooling graph selects the same Next and brace-expansion corrections alongside its Miniflare substitution; it has no fast-uri dependency. The separate `braces@3.0.3` advisory remains unresolved: these corrections do not waive the audit gate or authorize security acceptance. The one-day release age and time-based resolution remain in force, with exact reviewed Undici age exclusions.

Builder-core owns five new complete lock families:

| Recipe selection | Lock identity |
|---|---|
| Portfolio | `portfolio-0.11.1` |
| Site | `site-0.12.1` |
| App or site with foundation | `app-0.2.1` |
| App with persistence, independently including email or jobs | `app-0.2.1-persistence` |
| Portfolio with foundation, independently including email or jobs | `portfolio-0.11.1-foundation` |

Each identity has its own `web-recipe-<identity>/pnpm-lock.yaml`. Exact installed recipe and descriptor tuples select the matching complete policy and graph during planning and application. Addition/removal preserves that recipe view, including foundation retention; it cannot silently adopt the latest generation. Historical locks, fixtures, rendered bytes, diagnostics, supported operations and both historical Vitest declarations remain exact. Supported already materialized schema-1 security projects retain their exact original Next declarations (`16.3.0` for portfolio without foundation, `16.3.3` with foundation or for site/app); corrected projects retain `16.3.6`. Selection requires the exact installed recipe/descriptor tuple and managed Next fingerprint, with matching actual manifest and lock bytes. Unknown or inconsistent declarations refuse before mutation. This finite selection adds no automatic migration or recipe replacement. There is no historical-to-security migration or mixed-cohort edge.

The only additional incoming edges are `portfolio@0.11.1 -> app@0.2.1` and `site@0.12.1 -> app@0.2.1`, covering the same eight optional subsets. Their exact new visual inputs and candidate manifest require separate review and approval even when the resulting pixels match existing baselines. All previous edges and receipt identifiers remain available.

That cohort's eleven fixture contracts selected complete versioned successor roots through `scripts/verify-generated-skeletons.mjs`. Their unmerged current manifest/state pairs may be canonically regenerated for this declaration correction only when every other generated byte remains equal. Previous unversioned fixture roots, historical locks and records, and all PNG baselines remain immutable. Corrected transition inputs still require separate exact-input and candidate-manifest review and approval. Frozen installation, peers, audit/signatures, source/runtime/browser verification, visual evidence and independent review remain required. Dependency verification supplies implementation evidence, not a new capability certification. [ADR-0020](0020-application-environments.md#generation-and-precise-supersessions) still owns later schema-2 activation and related retirement; this schema-1 successor activates neither.

### Successor dependency closure dated 2026-10-09

At this dated dependency-closure boundary, public generation selected schema `1.0.0` recipes `portfolio@0.11.2`, `site@0.12.2` and `app@0.2.2`, with direct Next `16.3.8`. Five new complete lock families are `portfolio-0.11.2`, `site-0.12.2`, `app-0.2.2`, `portfolio-0.11.2-foundation` and `app-0.2.2-persistence`. Their finite selection preserves the corresponding foundation, persistence, independent email and jobs behavior described above. All capability descriptors, other direct declarations, settings, runtime and presentation sources, build permissions, release-age policy and prior age exclusions remain unchanged.

Each generated family replaces exactly thirty-nine package identities: Next `16.3.8` and its env/SWC companions, sharp `0.35.5` and its native/wasm/libvips closure, source-map-js `1.2.2`, and proxy-addr `2.0.8`. Root tooling applies the same closure and additionally replaces shell-quote `1.10.0` with `1.11.0` through a root-only override, for forty replacements. The unactivated internal environment recipes retain portfolio `0.12.0`, site `0.13.0` and app `0.3.0` identities while renewing their exact graphs, workspace policy, Next declaration and derived fingerprints. These changes do not activate schema-2 public generation.

All other supported public recipes, locks and fixtures remain exact; the September intermediate cohort is retired only under the [narrow ADR-0020 exception](0020-application-environments.md#early-retirement-of-unused-intermediate-recipes). Installed recipe/descriptor selection cannot adopt this new graph through an unrelated operation. The only new incoming edges are `portfolio@0.11.2 -> app@0.2.2` and `site@0.12.2 -> app@0.2.2`, each with the existing eight optional subsets. Current portfolio inputs remain unadmitted by the exact visual acceptance records and must refuse before mutation until separate input review and visual admission. Existing site-to-app no-visual-change handling remains unchanged; no mixed-cohort transition is introduced.

That dependency closure selected eleven newly materialized roots: `portfolio-0.11.2`, `portfolio-calendly-0.11.2`, `portfolio-email-0.11.2`, `site-0.12.2`, `site-contact-form-0.12.2`, `site-multilingual-0.12.2`, `site-multilingual-analytics-0.12.2`, `app-0.2.2`, `app-all-optional-integrations-0.2.2`, `app-persistence-0.2.2` and `app-persistence-email-0.2.2`. Canonical rendering changes only project/state controls and fingerprints, the direct Next declaration, workspace policy and lock. Every unrelated generated byte and PNG remains identical to its retained counterpart. Copied historical verification records are retained provenance, not new runtime verification.

Raw full-severity graph audits still report the unresolved `braces@3.0.3` advisory. The existing audit exception remains unchanged, freshness-revoked and unbound to the new graphs. Source preparation, compiler results and deterministic or mocked tests establish neither installed-root readmission nor generated application, Worker, browser, visual, hosted, provider or capability-certification acceptance. Those checks and any residual security decision remain separately gated.

## Rejected alternatives

- Changing the existing standards descriptor or retained locks would alter materialized repository meaning and invalidate historical fingerprints or evidence.
- Switching global defaults without explicit historical selection would make existing diagnostics and lifecycle operations depend on the latest generator.
- A generic version resolver or migration framework is unnecessary for the finite approved recipe and edge matrix.
- An automatic historical migration would require its own approved compatibility, transformation, verification, and recovery contract.

## Consequences

New projects receive Vitest 5; retained projects keep their existing supported behavior. The exact recipe matrix introduces a bounded maintenance obligation for retained descriptors, render contexts, locks, and lifecycle regression coverage.

## Enforcement

This ADR owns the generation and edge decision. The [capability model](../architecture/capability-model.md) owns capability and lifecycle behavior, and the [enforcement map](../architecture/enforcement-map.md) owns actual verification gates. The separate [app transition visual-evidence gate](../architecture/capability-model.md#app-transition-visual-evidence) requires review of the fixed new inputs and exact candidate manifest before acceptance; recomputing fingerprints does not supply approval. Independent requirements, architecture, and test-evidence review and exact final-diff approval remain required. Passing Node, jsdom, static, or build checks establishes only the boundaries actually exercised; this decision provides no deployment, provider, accessibility-conformance, or production-readiness claim.

## Literal lint roots successors

The schema-1 tooling successors introduced `portfolio@0.11.3`, `site@0.12.3` and `app@0.2.3`. Their explicit rendering and installed-snapshot selection preserve the `.2` capability descriptors and all unrelated generated bytes. The builder kernel owns `patches/next-eslint-plugin-next.patch` as a managed file. Workspace policy binds that patch to the exact Next ESLint plugin version and removes only that parent's `fast-glob` edge. Root/proof policy and the internal application-environment candidates use the same canonical patch; internal candidates do not activate schema 2.

The five successor lock families introduced at that boundary were `portfolio-0.11.3`, `portfolio-0.11.3-foundation`, `site-0.12.3`, `app-0.2.3` and `app-0.2.3-persistence`. Installed `.2` and older supported cohorts retain their exact recipes, locks, fixtures and operations. The introduced incoming edges were exact `.3` portfolio/site to `.3` app; mixed cohorts remain unsupported. The later [portfolio-only retirement](0020-application-environments.md#early-retirement-of-the-unused-portfolio-literal-root-recipe) removes portfolio `.3`, its two exclusive locks and incoming edge while preserving site/app `.3`. At that historical boundary, the visual candidate verifier refused explicit `--app-recipe-version=0.2.3` before preparation while omitted `.2` and explicit `.4` selections remained supported. Those selections are now retired under [patched public generation](#patched-public-generation); the current verifier defaults to `app@0.2.7` and accepts only that explicit recipe version. Selecting a candidate is not visual acceptance.

Public generation and the active immutable-fixture verifier selected `.3` together at that historical activation. Eleven complete fixture roots were materialized byte-for-byte from actual successor generation outputs with new successful generation receipts; their direct CLI, verifier and default assertions select the same cohort. Retained `.2` and older supported fixtures, locks and historical evidence remain exact. This coupled source activation carries the completed generation evidence; it does not establish remaining full-kernel, audit/signature, browser, visual or final-diff acceptance.

## Vite security successors

The schema-1 dependency successors are `portfolio@0.11.4`, `site@0.12.4` and `app@0.2.4`. Their five canonical lock families select Vite `8.2.4`, with its exact Rolldown `1.2.5` and PostCSS `8.5.26` closure. Root tooling also selects `launch-editor@2.14.2`. Capability descriptors, direct Next/ESLint/Vitest/Effect declarations, application sources, content and PNG bytes remain unchanged.

The existing recipe-aware workspace renderer owns the narrow Vite override and exact `vite@8.2.4` release-age exclusion for these successors and the internal environment candidates. Retain the one-day policy, time-based resolution, prior exclusions and build permissions. Do not modify the shared retained workspace template. The unactivated environment recipes keep `portfolio@0.12.0`, `site@0.13.0` and `app@0.3.0`, renew their three independent locks, and select the successor foundation/persistence families without activating schema 2.

Every earlier supported public cohort retains its exact recipes, descriptors, locks, fixtures and lifecycle behavior, subject only to the explicit [early-retirement exceptions](0020-application-environments.md#generation-and-precise-supersessions). Site/app `.3` remain supported; portfolio `.3` is retired. Historical graphs do not acquire current security acceptance from continued support. The only new incoming edges are `portfolio@0.11.4 -> app@0.2.4` and `site@0.12.4 -> app@0.2.4`, each preserving the same eight optional subsets. Mixed cohorts remain unsupported and no automatic migration is added.

Historically, the `.4` visual input candidate remained separate from the retained `.3` candidate and excluded from admitted records. At that boundary, the visual verifier accepted explicit `--app-recipe-version=0.2.4` and omitted arguments selected `.2`; both selections are now retired under [patched public generation](#patched-public-generation). Portfolio transitions must continue to refuse before mutation until a person reviews all four images and approves the exact new manifest digest, even when pixels match. Site-to-app retains its existing no-visual-change handling.

The public defaults and eleven active immutable-fixture contracts were materialized and published together at `c1a8e6c09832e7155df4b33676645a93c3317dac`. That revision has completed local builder-kernel verification and hosted retained-fixture and transition-candidate reproduction evidence. Its dependency review failed on the subsequently retired portfolio `.3` manifests. Those results do not validate a changed retirement candidate: affected verification, fresh full-PR dependency review, distinct independent reviews and final-diff approval remain required. Exact human visual admission remains separate, and the admitted transition comparison was skipped on the draft PR. Historical verification records remain bound to their original inputs.
