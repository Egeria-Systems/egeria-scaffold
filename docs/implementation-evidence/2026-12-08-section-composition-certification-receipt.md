# Section composition application environment certification receipt

**Certification capability:** `section-composition`
**Certification descriptor version:** `0.3.0`
**Certification behavior-contract digest:** `sha256:9f9830fd6fc0674d3851e42ca6b7f3a14b2182b60a994bc470399043b98b771e`
**Certification evidence revision:** `3f31583a4bcf60441976e0dc44c2edbf4885de0b`
**Passed certification outcomes:** `fresh-scaffold`
**Reviewed certification outcomes:** `fresh-scaffold`
**Certification receipt status:** `complete`
**Certification reviewer decision:** `accepted`
**Certification unresolved prompts:** `none`

## Evidence and acceptance

The repository owner accepted this local outcome on December 8, 2026, after separate requirements, architecture and test-evidence reviews. The source was an accepted descendant of the `content-files@0.4.0` certification. The local checks used Node `22.23.2` and pnpm `11.28.1`. [Evidence source revision](https://github.com/Egeria-Systems/egeria-scaffold/commit/3f31583a4bcf60441976e0dc44c2edbf4885de0b) · [Content files certification](https://github.com/Egeria-Systems/egeria-scaffold/pull/231)

## Fresh scaffold

The ordinary compiled CLI created each current portfolio, site and app twice. The verification matched all 83, 99 and 117 files respectively to their committed bytes and modes, and checked each project's inferred state. Those hosted inputs match the evidence revision. [Portfolio fixture](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47989279073/job/147232632075) · [Site fixture](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47989279073/job/147232632101) · [App fixture](https://github.com/Egeria-Systems/egeria-scaffold/actions/runs/47989279073/job/147232632304)

The dedicated portfolio overlay passed three unit and two component cases. Its original registry assertion expected two profiles. The corrected assertion checks all four section kinds against the portfolio, site and app support already present in the generated registry. [App profile support](https://github.com/Egeria-Systems/egeria-scaffold/pull/183)

Four local portfolio Chromium cases covered registered sections, computed semantic styles, focus and target size, responsive layout and reduced motion. Two local app Chromium cases covered reflow at 320 CSS pixels and the selected axe rules. All six passed without skips. These observations cover the named generated Chromium cases and automated accessibility rules.

The certification protocol governs renewal when relevant inputs change. [Certification protocol](../governance/review-and-contribution.md#capability-certification-planning)
