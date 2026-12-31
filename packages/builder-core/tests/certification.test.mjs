import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as core from "../dist/index.js";
import { packageVersionsFor, withCurrentDependencyPolicy, withStandardsView } from "../dist/catalog/verified-package-versions.js";
import { requiredEvidence } from "./certification-contracts.mjs";

const evidencePath =
  "docs/implementation-evidence/example-certification-verification.md";
const evidenceRevision = "636df53958c0e3421b7f493d83493724b67b41f3";
const descriptorDigests = Object.freeze({
  "analytics": "sha256:5a8ac0ab5ae5b7adbd020c96f209c05d7ebe084215393a5a1f4293fe0480184b",
  "app-foundation": "sha256:2557256a72b6a62257298dcbafd587430b899285ef999141f45c1b9da91a749f",
  "application-persistence": "sha256:07740afcd637972b0de5cf5c538e697ae09a901eb52409eac30533a04d8374c7",
  "background-job-delivery": "sha256:2f52231ed9b3cc5a8545e0d879481ff2ea08868c87615123c473ce3f15b2901f",
  "booking-calendly": "sha256:fd15608c0b956074a64aec1f48782851dfd0297421abb7e250b30612e644ac08",
  "contact-form-web3forms": "sha256:004b30987fb775d1942ed7facf0460c259518a6df4b004438716c4c815245e07",
  "content-files": "sha256:0e6519573a119a1e09b90421189c55ec81422382c8bd10429f977e1e129029c4",
  "deployment-cloudflare": "sha256:b480278a72ea222c55aca83402b54c6443a6cd7366185a4bfc87b52ee7eca22b",
  "multilingual": "sha256:76f26b43ab7b952f23e472abde9958efe844b2f5730c4a7edb3d0a9acde27615",
  "observability": "sha256:1da86ce88e9257fc0d33dfb0a9f379919c32b58f1337c4b4ae9699ded0770a16",
  "section-composition": "sha256:9f9830fd6fc0674d3851e42ca6b7f3a14b2182b60a994bc470399043b98b771e",
  "site-routing": "sha256:989b092f5d02af02fecde9cd06545119588bd2c6e684c4df52e85dc3ffc62ebb",
  "standards": "sha256:782ac2e98fb0fd8d16a1c0dd314ea6952dcbba00ea89f4ca59fc667b84474a34",
  "transactional-email-resend": "sha256:77f32ddd9faf0886553ae2f40a9f5b19e16dd8b4cf9b8864169fbf7ebfc5a85f"
});
const descriptorVersions = Object.freeze({
  "analytics": "0.2.0",
  "app-foundation": "0.3.0",
  "application-persistence": "0.2.0",
  "background-job-delivery": "0.4.0",
  "booking-calendly": "0.2.0",
  "contact-form-web3forms": "0.2.0",
  "content-files": "0.4.0",
  "deployment-cloudflare": "0.18.1",
  "multilingual": "0.1.1",
  "observability": "0.4.0",
  "section-composition": "0.3.0",
  "site-routing": "0.5.0",
  "standards": "0.12.0",
  "transactional-email-resend": "0.2.0"
});
const expectedIdentifiers = Object.freeze([
  "analytics",
  "app-foundation",
  "application-persistence",
  "background-job-delivery",
  "booking-calendly",
  "contact-form-web3forms",
  "content-files",
  "deployment-cloudflare",
  "multilingual",
  "observability",
  "section-composition",
  "site-routing",
  "standards",
  "transactional-email-resend",
]);
const committedRegistry = JSON.parse(
  readFileSync(
    new URL("../../../certifications/capabilities.json", import.meta.url),
    "utf8",
  ),
);

function assertSuccess(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

const catalog = assertSuccess(core.createVerifiedCapabilityCatalog());
const descriptorsByIdentifier = new Map(
  catalog.map((descriptor) => [descriptor.identifier, descriptor]),
);

const currentTaskPlans = {
  "background-job-delivery": "docs/superpowers/plans/2026-11-20-background-job-checked-attempt-certification-handoff.md",
  multilingual: "docs/superpowers/plans/2026-12-16-multilingual-certification.md",
  "deployment-cloudflare": "docs/superpowers/plans/2026-12-18-deployment-cloudflare-adapter-successor-certification.md",
  standards: "docs/superpowers/plans/2026-12-12-released-standards-certification.md",
  "section-composition": "docs/superpowers/plans/2026-12-29-project-owned-ui-certification.md",
};

function createRecord(identifier) {
  return {
    subject: {
      descriptorVersion: descriptorVersions[identifier],
      behaviorContractDigest: descriptorDigests[identifier],
    },
    requiredEvidence: requiredEvidence[identifier],
    status: "pending",
    taskPlan: currentTaskPlans[identifier] ?? "docs/superpowers/plans/2026-11-04-environment-generation-certification-handoff.md",
    evidence: [],
  };
}

const registry = {
  schemaVersion: "1.0.0",
  records: Object.fromEntries(
    expectedIdentifiers.map((identifier) => [identifier, createRecord(identifier)]),
  ),
};

function cloneRegistry() {
  return structuredClone(registry);
}

function evidenceFor(record, kinds = record.requiredEvidence) {
  return kinds.map((kind) => ({
    kind,
    path: evidencePath,
    outcome: "passed",
    revision: evidenceRevision,
    subject: structuredClone(record.subject),
  }));
}

function createEvidenceDocument({
  passed = "fresh-scaffold",
  reviewed = "fresh-scaffold",
  status = "complete",
  decision = "accepted",
  unresolvedPrompts = "none",
  revision = evidenceRevision,
} = {}) {
  const subject = registry.records["booking-calendly"].subject;

  return [
    "**Certification capability:** `booking-calendly`",
    `**Certification descriptor version:** \`${subject.descriptorVersion}\``,
    `**Certification behavior-contract digest:** \`${subject.behaviorContractDigest}\``,
    `**Certification evidence revision:** \`${revision}\``,
    `**Passed certification outcomes:** \`${passed}\``,
    `**Reviewed certification outcomes:** \`${reviewed}\``,
    `**Certification receipt status:** \`${status}\``,
    `**Certification reviewer decision:** \`${decision}\``,
    `**Certification unresolved prompts:** \`${unresolvedPrompts}\``,
  ].join("\n");
}

test("the registry contract is strict, sorted, and status-aware", () => {
  assert.deepEqual(core.certificationRegistrySchema.parse(registry), registry);

  for (const invalid of [
    { ...registry, unexpected: true },
    { ...registry, schemaVersion: "2.0.0" },
    {
      ...registry,
      records: { ...registry.records, "Unsafe Key": createRecord("standards") },
    },
  ]) {
    assert.equal(core.certificationRegistrySchema.safeParse(invalid).success, false);
  }

  const unsortedRequirements = cloneRegistry();
  unsortedRequirements.records["booking-calendly"].requiredEvidence.reverse();
  assert.equal(
    core.certificationRegistrySchema.safeParse(unsortedRequirements).success,
    false,
  );

  const uncoveredCertification = cloneRegistry();
  uncoveredCertification.records["booking-calendly"].status = "certified";
  assert.equal(
    core.certificationRegistrySchema.safeParse(uncoveredCertification).success,
    false,
  );

  const unplannedPending = cloneRegistry();
  unplannedPending.records["booking-calendly"].taskPlan = null;
  assert.equal(
    core.certificationRegistrySchema.safeParse(unplannedPending).success,
    false,
  );
});

test("certification subjects bind the descriptor and required evidence", () => {
  for (const identifier of expectedIdentifiers) {
    const descriptor = descriptorsByIdentifier.get(identifier);
    assert.notEqual(descriptor, undefined, identifier);
    assert.deepEqual(
      core.createCertificationSubject(descriptor, requiredEvidence[identifier]),
      registry.records[identifier].subject,
      identifier,
    );
  }

  assert.equal(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, {
    standards: "0.4.0", siteRouting: "0.4.0", appFoundation: "0.1.0",
  }).ok, false);

  const defaultCatalog = assertSuccess(core.createCapabilityCatalogSnapshot(
    core.verifiedCapabilityPackageVersions, core.createGenerationRenderingContext().catalogSnapshot,
  ));
  assert.equal(defaultCatalog.some(({ identifier }) => identifier === "application-persistence"), false);
  assert.deepEqual(core.createCertificationSubject(defaultCatalog.find(({ identifier }) => identifier === "standards"), requiredEvidence.standards), {
    descriptorVersion: "0.11.0",
    behaviorContractDigest: "sha256:bc5ba9d4ac5ebc1e0976226a0123248a126f23aab963476536175b0b8efb5202",
  });
  assert.deepEqual(core.createCertificationSubject(defaultCatalog.find(({ identifier }) => identifier === "deployment-cloudflare"), requiredEvidence["deployment-cloudflare"]), {
    descriptorVersion: "0.13.0",
    behaviorContractDigest: "sha256:d04ee42864a5e16471c5ee4276fffc181b407470205e05349de586b37eb3aa41",
  });
  assert.notDeepEqual(
    core.createCertificationSubject(defaultCatalog.find(({ identifier }) => identifier === "standards"), requiredEvidence.standards),
    registry.records.standards.subject,
  );

  const bookingDescriptor = descriptorsByIdentifier.get("booking-calendly");
  assert.notEqual(bookingDescriptor, undefined);
  assert.notEqual(
    core.createCertificationSubject(bookingDescriptor, ["fresh-scaffold"])
      .behaviorContractDigest,
    descriptorDigests["booking-calendly"],
  );
});

test("current certification binds every generation subject to its renewal contract", () => {
  assert.deepEqual(Object.keys(committedRegistry.records), expectedIdentifiers);
  assert.equal(committedRegistry.records["deployment-cloudflare"].status, "certified");
  assert.equal(committedRegistry.records.multilingual.status, "certified");
  assert.equal(committedRegistry.records["section-composition"].status, "pending");
  assert.deepEqual(committedRegistry.records["section-composition"].evidence, []);
  assert.deepEqual(Object.keys(requiredEvidence), expectedIdentifiers);
  for (const [identifier, record] of Object.entries(committedRegistry.records)) {
    const expected = createRecord(identifier);
    assert.deepEqual(record.subject, expected.subject, identifier);
    assert.deepEqual(record.requiredEvidence, expected.requiredEvidence, identifier);
    assert.equal(record.taskPlan, expected.taskPlan, identifier);
  }
  assert.deepEqual(
    core.validateCertificationAdmission({ catalog, registry: committedRegistry }),
    { ok: true, value: undefined },
  );
});

test("descriptor admission accepts pending subjects and rejects missing, stale, and extra coverage", () => {
  assert.deepEqual(core.validateCertificationAdmission({ catalog, registry }), {
    ok: true,
    value: undefined,
  });

  const missing = cloneRegistry();
  delete missing.records["booking-calendly"];
  assert.deepEqual(
    core.validateCertificationAdmission({ catalog, registry: missing }).issues,
    [
      {
        code: "CERTIFICATION_RECORD_MISSING",
        path: ["records", "booking-calendly"],
        context: { reason: "missing" },
      },
    ],
  );

  const staleVersion = cloneRegistry();
  staleVersion.records["booking-calendly"].subject.descriptorVersion = "0.0.1";
  assert.equal(
    core.validateCertificationAdmission({ catalog, registry: staleVersion })
      .issues[0].code,
    "CERTIFICATION_SUBJECT_VERSION_MISMATCH",
  );

  const staleDigest = cloneRegistry();
  staleDigest.records["booking-calendly"].subject.behaviorContractDigest =
    `sha256:${"0".repeat(64)}`;
  assert.equal(
    core.validateCertificationAdmission({ catalog, registry: staleDigest })
      .issues[0].code,
    "CERTIFICATION_SUBJECT_DIGEST_MISMATCH",
  );

  const extra = cloneRegistry();
  extra.records["unknown-capability"] = createRecord("standards");
  assert.deepEqual(
    core.validateCertificationAdmission({ catalog, registry: extra }).issues,
    [
      {
        code: "CERTIFICATION_RECORD_UNKNOWN",
        path: ["records", "unknown-capability"],
        context: { reason: "unknown" },
      },
    ],
  );
});

test("repository artifacts bind evidence to its plan, subject, revision, and reviewed outcome", () => {
  const recorded = cloneRegistry();
  const booking = recorded.records["booking-calendly"];
  booking.evidence = evidenceFor(booking, ["fresh-scaffold"]);
  const artifacts = {
    [registry.records.standards.taskPlan]: "# released Standards certification renewal",
    [registry.records["app-foundation"].taskPlan]: "# current generation certification renewal",
    [registry.records["background-job-delivery"].taskPlan]: "# current jobs recovery and composition certification renewal",
    [registry.records.multilingual.taskPlan]: "# current multilingual section-link certification renewal",
    [registry.records["deployment-cloudflare"].taskPlan]: "# current deployment public build certification renewal",
    [registry.records["section-composition"].taskPlan]: "# project-owned section presentation certification renewal",
    [evidencePath]: createEvidenceDocument(),
  };

  assert.deepEqual(
    core.validateCertificationArtifacts({
      registry: recorded,
      artifacts,
      validRevisions: [evidenceRevision],
    }),
    { ok: true, value: undefined },
  );

  const missingPlan = cloneRegistry();
  missingPlan.records["booking-calendly"].taskPlan =
    "docs/superpowers/plans/missing-certification.md";
  assert.deepEqual(
    core.validateCertificationArtifacts({
      registry: missingPlan,
      artifacts,
      validRevisions: [evidenceRevision],
    }).issues,
    [
      {
        code: "CERTIFICATION_TASK_PLAN_MISSING",
        path: ["records", "booking-calendly", "taskPlan"],
        context: { reason: "missing" },
      },
    ],
  );

  const unknownRevision = cloneRegistry();
  unknownRevision.records["booking-calendly"].evidence = evidenceFor(
    unknownRevision.records["booking-calendly"],
    ["fresh-scaffold"],
  ).map((evidence) => ({ ...evidence, revision: "0".repeat(40) }));
  assert.equal(
    core.validateCertificationArtifacts({
      registry: unknownRevision,
      artifacts: {
        ...artifacts,
        [evidencePath]: createEvidenceDocument({ revision: "0".repeat(40) }),
      },
      validRevisions: [evidenceRevision],
    }).issues[0].code,
    "CERTIFICATION_EVIDENCE_REVISION_UNKNOWN",
  );

  const incomplete = cloneRegistry();
  incomplete.records["booking-calendly"].evidence = evidenceFor(
    incomplete.records["booking-calendly"],
    ["fresh-scaffold"],
  );
  assert.deepEqual(
    core.validateCertificationArtifacts({
      registry: incomplete,
      artifacts: {
        ...artifacts,
        [evidencePath]: createEvidenceDocument({
          status: "incomplete",
          decision: "rejected",
          unresolvedPrompts: "present",
        }),
      },
      validRevisions: [evidenceRevision],
    }).issues.map(({ code }) => code),
    [
      "CERTIFICATION_EVIDENCE_RECEIPT_INCOMPLETE",
      "CERTIFICATION_EVIDENCE_REVIEW_REJECTED",
      "CERTIFICATION_EVIDENCE_PROMPTS_UNRESOLVED",
    ],
  );

  const mismatchedReview = cloneRegistry();
  mismatchedReview.records["booking-calendly"].evidence = evidenceFor(
    mismatchedReview.records["booking-calendly"],
    ["fresh-scaffold"],
  );
  assert.equal(
    core.validateCertificationArtifacts({
      registry: mismatchedReview,
      artifacts: {
        ...artifacts,
        [evidencePath]: createEvidenceDocument({
          reviewed: "deployed-application",
        }),
      },
      validRevisions: [evidenceRevision],
    }).issues[0].code,
    "CERTIFICATION_EVIDENCE_REVIEW_OUTCOME_MISMATCH",
  );

  const mismatchedPassedOutcome = cloneRegistry();
  mismatchedPassedOutcome.records["booking-calendly"].evidence = evidenceFor(
    mismatchedPassedOutcome.records["booking-calendly"],
    ["fresh-scaffold"],
  );
  assert.deepEqual(
    core.validateCertificationArtifacts({
      registry: mismatchedPassedOutcome,
      artifacts: {
        ...artifacts,
        [evidencePath]: createEvidenceDocument({
          passed: "deployed-application",
        }),
      },
      validRevisions: [evidenceRevision],
    }).issues,
    [
      {
        code: "CERTIFICATION_EVIDENCE_OUTCOME_MISMATCH",
        path: [
          "records",
          "booking-calendly",
          "evidence",
          0,
          "kind",
        ],
        context: { reason: "not-passed-by-artifact" },
      },
    ],
  );
});

test("closure rejects every pending subject and accepts complete certification", () => {
  assert.deepEqual(
    core.validateCertificationClosure({ registry }).issues,
    expectedIdentifiers.map((identifier) => ({
      code: "CAPABILITY_CERTIFICATION_PENDING",
      path: ["records", identifier, "status"],
      context: { reason: "pending" },
    })),
  );

  const allCertified = cloneRegistry();
  for (const record of Object.values(allCertified.records)) {
    record.status = "certified";
    record.evidence = evidenceFor(record);
  }
  assert.deepEqual(
    core.certificationRegistrySchema.parse(allCertified),
    allCertified,
  );
  assert.deepEqual(core.validateCertificationClosure({ registry: allCertified }), {
    ok: true,
    value: undefined,
  });
});

test("hosted contact cannot borrow email evidence or omit provider and cleanup outcomes", () => {
  const contact = createRecord("contact-form-web3forms");
  const email = createRecord("transactional-email-resend");
  for (const omitted of ["provider-confirmed", "cleanup-recovery"]) {
    const invalid = {...contact, status:"certified", evidence:evidenceFor(contact).filter(entry=>entry.kind!==omitted)};
    assert.equal(core.certificationRegistrySchema.safeParse({schemaVersion:"1.0.0",records:{"contact-form-web3forms":invalid}}).success,false);
  }
  const borrowed = {...contact, status:"certified", evidence:evidenceFor(email)};
  assert.equal(core.certificationRegistrySchema.safeParse({schemaVersion:"1.0.0",records:{"contact-form-web3forms":borrowed}}).success,false);
  const changed = structuredClone(contact);changed.subject.behaviorContractDigest=`sha256:${"0".repeat(64)}`;
  const candidates = cloneRegistry();candidates.records["contact-form-web3forms"]=changed;
  assert.equal(core.validateCertificationAdmission({catalog,registry:candidates}).ok,false);
  assert.equal(core.validateCertificationClosure({catalog,registry:committedRegistry}).ok,false);
});

test("deployment subjects bind exact retained and fresh descriptor families", () => {
  for (const [persistence, jobs, retained, descriptorVersion, behaviorContractDigest, successorVersion, successorDigest] of [
    [false, false, true, "0.9.0", "sha256:8868b0a7241f9891d2e03ec676fbfc31c80d1bbddfc0b9c0ee16b642104afd5f", "0.9.1", "sha256:91462e6dfd24b8343ba62c1b01e4a4037730b8bd3052bc946166dfa6fb0ee3cb"],
    [false, false, false, "0.13.0", "sha256:d04ee42864a5e16471c5ee4276fffc181b407470205e05349de586b37eb3aa41", "0.13.1", "sha256:85bb8aabea95a2e1bb4517c87e48daa50a25be735f0f3ddfe68d949b2934a260"],
    [true, false, true, "0.10.0", "sha256:0ed9172c7461266a86a34c32ebed9242ab926b4575f19f435580f1a75ddcd9fe", "0.10.1", "sha256:a08b1f1cfeb6299b9f86440bbfdc856e73af8b46a6081df2c00d50360544c0fe"],
    [true, false, false, "0.14.0", "sha256:2d2dc3788da925581c0b1e33e8b4f948ea855621814fa88099dcb2883be50e71", "0.14.1", "sha256:a7c657963136b72deee0e790e64728e9dbdc685e6f8bff4dc8e8cd4bb5068284"],
    [false, true, true, "0.11.0", "sha256:135f6f93738601fa0fa8e6a1be4f82e3f531d89eb317e65ffd903db2afdc04b1", "0.11.1", "sha256:66e01697886ba8a9d6c702ec883a228790baf41821b3f1c1963e4573912c6313"],
    [true, true, true, "0.12.0", "sha256:a415ac2d81272c6fe57dde554465c9120282df75e209de8796725f2f52844fe6", "0.12.1", "sha256:7c3ae6a47a700c7a8a7482be8bca10942a1427477048acf2a200c2ecd585b225"],
    [false, true, "public-build", "0.15.0", "sha256:3bbc8f133913211fb984206bbd329ba3e0edebaf86b087faf217f9e569c04004", "0.15.1", "sha256:54f8325c86ff55651ee4ca13323b102d802e43b83e0a7ea170e13fed4e25f4d3"],
    [true, true, "public-build", "0.16.0", "sha256:30432169a7786d0efa4e64d8e3871e19a25b81fdeb8b940ff47a5ce42ea97478", "0.16.1", "sha256:9d872215c98d5aadde855e4532d713fe0dd31c243a683b3d2849baa8f78cf3fe"],
    [false, true, false, "0.17.0", "sha256:f40fda98d448395ba53f2fcbd4111998bdcbf7f70c7004f43ff2358d06b50296", "0.17.1", "sha256:e1770367311435c2ee86c26a301dca145f183015190693682de1ed5b4807f5e6"],
    [true, true, false, "0.18.0", "sha256:2a1928592d7db02e10d8a75750f92f822fea4838d3b87837fe43d99f20a30ab9", "0.18.1", "sha256:b480278a72ea222c55aca83402b54c6443a6cd7366185a4bfc87b52ee7eca22b"],
  ]) {
    const context = core.createGenerationRenderingContext(persistence, false, jobs, undefined, retained);
    const descriptors = assertSuccess(core.createCapabilityCatalogSnapshot(packageVersionsFor(context.catalogSnapshot), context.catalogSnapshot));
    const deployment = descriptors.find(({ identifier }) => identifier === "deployment-cloudflare");
    assert.deepEqual(core.createCertificationSubject(deployment, requiredEvidence["deployment-cloudflare"]), { descriptorVersion, behaviorContractDigest });
    for (const priorContext of retained === false ? [context, withStandardsView(context, "legacy")] : [context]) {
      const prior = assertSuccess(core.createCapabilityCatalogSnapshot(packageVersionsFor(priorContext.catalogSnapshot), priorContext.catalogSnapshot));
      const fresh = withCurrentDependencyPolicy(priorContext);
      const renewed = assertSuccess(core.createCapabilityCatalogSnapshot(packageVersionsFor(fresh.catalogSnapshot), fresh.catalogSnapshot));
      const priorDeployment = prior.find(({ identifier }) => identifier === "deployment-cloudflare");
      const renewedDeployment = renewed.find(({ identifier }) => identifier === "deployment-cloudflare");
      assert.deepEqual(core.createCertificationSubject(priorDeployment, requiredEvidence["deployment-cloudflare"]), { descriptorVersion, behaviorContractDigest });
      assert.deepEqual(core.createCertificationSubject(renewedDeployment, requiredEvidence["deployment-cloudflare"]), {
        descriptorVersion: successorVersion, behaviorContractDigest: successorDigest,
      });
      for (const descriptor of prior) {
        if (descriptor.identifier !== "deployment-cloudflare") assert.deepEqual(renewed.find(({ identifier }) => identifier === descriptor.identifier), descriptor);
      }
    }
    if (jobs && retained !== false) {
      const installed = descriptors.find(({ identifier }) => identifier === "background-job-delivery");
      assert.deepEqual(core.createCertificationSubject(installed, requiredEvidence["background-job-delivery"]), {
        descriptorVersion: "0.3.0",
        behaviorContractDigest: "sha256:7f42f615f573bc8594bbec10ea6b1cfca1d4317a616c6bbb7e2d4b68b9c8aa79",
      });
    }
  }
});

test("renewed deployment admission requires a new plan and its private artifact", () => {
  const renewedRegistry = structuredClone(committedRegistry);
  const record = createRecord("deployment-cloudflare");
  renewedRegistry.records["deployment-cloudflare"] = record;
  const acceptedRegistry = structuredClone(renewedRegistry);
  acceptedRegistry.records["deployment-cloudflare"] = {
    ...acceptedRegistry.records["deployment-cloudflare"],
    subject: {
      descriptorVersion: "0.18.0",
      behaviorContractDigest: "sha256:2a1928592d7db02e10d8a75750f92f822fea4838d3b87837fe43d99f20a30ab9",
    },
    taskPlan: "docs/superpowers/plans/2026-11-20-deployment-job-build-identity-certification-handoff.md",
  };
  assert.deepEqual(core.validateCertificationAdmission({ catalog, registry: renewedRegistry, acceptedRegistry }), {
    ok: true,
    value: undefined,
  });
  const stalePlan = structuredClone(renewedRegistry);
  stalePlan.records["deployment-cloudflare"].taskPlan = acceptedRegistry.records["deployment-cloudflare"].taskPlan;
  const refused = core.validateCertificationAdmission({ catalog, registry: stalePlan, acceptedRegistry });
  assert.equal(refused.ok, false);
  assert.equal(refused.issues.some(({ code }) => code === "CERTIFICATION_TASK_PLAN_RENEWAL_REQUIRED"), true);

  const selected = { schemaVersion: "1.0.0", records: { "deployment-cloudflare": record } };
  assert.deepEqual(core.validateCertificationArtifacts({
    registry: selected,
    artifacts: { [record.taskPlan]: "# Pending deployment certification renewal" },
    validRevisions: [],
  }), { ok: true, value: undefined });
  const missing = core.validateCertificationArtifacts({ registry: selected, artifacts: {}, validRevisions: [] });
  assert.equal(missing.ok, false);
  assert.equal(missing.issues[0].code, "CERTIFICATION_TASK_PLAN_MISSING");
});

test("renewed persistence admission requires a new plan and its private artifact", () => {
  const renewedRegistry = structuredClone(committedRegistry);
  const record = createRecord("application-persistence");
  renewedRegistry.records["application-persistence"] = record;
  const acceptedRegistry = structuredClone(renewedRegistry);
  acceptedRegistry.records["application-persistence"] = {
    ...acceptedRegistry.records["application-persistence"],
    subject: {
      descriptorVersion: "0.1.0",
      behaviorContractDigest: "sha256:dcb911f024f4a0cf792396bf919e2387f0193fae6608071c6dea7aa371eb4c95",
    },
    taskPlan: "docs/superpowers/plans/2026-09-14-application-persistence-certification.md",
  };
  assert.deepEqual(core.validateCertificationAdmission({ catalog, registry: renewedRegistry, acceptedRegistry }), {
    ok: true,
    value: undefined,
  });
  const stalePlan = structuredClone(renewedRegistry);
  stalePlan.records["application-persistence"].taskPlan = acceptedRegistry.records["application-persistence"].taskPlan;
  const refused = core.validateCertificationAdmission({ catalog, registry: stalePlan, acceptedRegistry });
  assert.equal(refused.ok, false);
  assert.equal(refused.issues.some(({ code }) => code === "CERTIFICATION_TASK_PLAN_RENEWAL_REQUIRED"), true);

  const selected = { schemaVersion: "1.0.0", records: { "application-persistence": record } };
  assert.deepEqual(core.validateCertificationArtifacts({
    registry: selected,
    artifacts: { [record.taskPlan]: "# Pending persistence certification renewal" },
    validRevisions: [],
  }), { ok: true, value: undefined });
  const missing = core.validateCertificationArtifacts({ registry: selected, artifacts: {}, validRevisions: [] });
  assert.equal(missing.ok, false);
  assert.equal(missing.issues[0].code, "CERTIFICATION_TASK_PLAN_MISSING");
});
