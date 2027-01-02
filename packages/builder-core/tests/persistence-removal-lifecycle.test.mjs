import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import * as core from "../dist/index.js";
import { createBuilderStateSurfaces } from "../dist/generation/builder-state-surfaces.js";
import { planCapabilityRemoval } from "../dist/lifecycle/plan-capability-removal.js";
import { applyCapabilityRemoval } from "../dist/lifecycle/apply-capability-removal.js";
import { stringifyCanonicalJson } from "../dist/serialization/canonical-json.js";
import { persistenceGenerationVerificationChecks } from "../dist/contracts/generation-verification.js";
import { createGenerationRenderingContext, packageVersionsFor } from "../dist/catalog/verified-package-versions.js";
import { createRecipeLockfileUrl, resolveRecipeLockfileVersion } from "../dist/generation/recipe-lockfiles.js";
import { createApplicationEnvironmentProfileRecipes } from "../dist/profiles/profile-recipes.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const root = "/generated/persistence-removal";
const git = { ok: true, identity: {
  root, revision: "abcdef0123456789abcdef0123456789abcdef01",
  attachedRef: "refs/heads/remove-persistence",
  gitDirectory: "/generated/.git/worktrees/remove-persistence", commonDirectory: "/generated/.git",
} };
const digest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const fingerprint = (value) => digest(stringifyCanonicalJson(value));

const cohorts = [
  { profiles: createApplicationEnvironmentProfileRecipes(), recipe: "0.3.0", appLock: "web-recipe-app-0.3.0-next-16.4.5" },
];

async function repository(options = {}) {
  const renderingContext = options.context ?? createGenerationRenderingContext(true, options.transactionalEmailResend === true);
  const rendered = await core.renderSkeleton({
    profile: "app", projectName: "persistence-removal", displayName: "Persistence removal",
    applicationPersistence: true, ...(options.contact ? { contactFormWeb3Forms: true } : {}), ...(options.booking ? { bookingCalendly: { mode: options.booking } } : {}), ...(options.analytics ? { analytics: options.analytics } : {}), ...(options.multilingual ? { multilingual: true } : {}),
    ...(options.transactionalEmailResend ? { transactionalEmailResend: true } : {}),
    packageVersions: packageVersionsFor(renderingContext.catalogSnapshot),
  }, renderingContext);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  const files = new Map(rendered.value.files.map(({ path, content }) => [path, content]));
  files.set("pnpm-lock.yaml", new Uint8Array(await readFile(createRecipeLockfileUrl(resolveRecipeLockfileVersion(rendered.value.project, JSON.parse(decoder.decode(files.get("apps/web/package.json"))))))));
  files.set(".egeria/project.yaml", encoder.encode(core.serializeProjectYaml(rendered.value.project)));
  files.set(".egeria/migrations.jsonl", encoder.encode(""));
  const surfaces = core.materializeInstalledSurfaces({ files, surfaces: [...rendered.value.surfaces, ...createBuilderStateSurfaces()] });
  assert.equal(surfaces.ok, true, JSON.stringify(surfaces));
  const state = {
    schemaVersion: "2.0.0", builderVersion: "0.0.0", projectSchemaVersion: "2.0.0",
    origin: { profile: "app", recipeVersion: rendered.value.project.recipeVersion },
    installedCapabilities: core.createInstalledManifest(rendered.value.resolved),
    appliedMigrations: [], managedSurfaces: surfaces.value, ejections: [],
    compatibility: { node: "22.23.2", pnpm: "11.28.1", platformAdapter: "cloudflare-workers" },
    lastSuccessfulVerification: { kind: "generation", checks: ["contracts", "pre-state-inference", ...persistenceGenerationVerificationChecks, "post-state-inference"] },
  };
  files.set(".egeria/state.json", encoder.encode(`${stringifyCanonicalJson(state)}\n`));
  return { ...inMemoryRepository(files, options.afterWrite), rendered: rendered.value, renderingContext };
}

function inMemoryRepository(files, afterWrite) {
  const writes = [];
  const reader = {
    async readBytes(path) { return files.has(path) ? { kind: "file", content: files.get(path) } : { kind: "missing" }; },
    async readText(path) {
      const result = await this.readBytes(path);
      if (result.kind !== "file") return result;
      try { return { kind: "file", content: new TextDecoder("utf-8", { fatal: true }).decode(result.content) }; }
      catch { return { kind: "error", code: "FILE_ENCODING_INVALID" }; }
    },
  };
  const writer = { async write(changes) {
    for (const change of changes) {
      if (change.expected?.kind === "missing") assert.equal(files.has(change.path), false);
      else assert.deepEqual(files.get(change.path), change.expected?.kind === "file" ? change.expected.content : change.expected);
    }
    for (const change of changes) {
      if (change.kind === "delete-file") files.delete(change.path);
      else files.set(change.path, change.content);
    }
    writes.push(changes.map(({ path }) => path));
    await afterWrite?.({ files, writes });
    return { ok: true };
  } };
  const inventory = async () => ({ ok: true, value: {
    entries: [...files.keys()].filter((path) => !path.startsWith(".wrangler/")).sort().map((path) => ({ path, kind: "file", source: "tracked" })), truncated: false,
  } });
  return { files, writes, reader, writer, inventory };
}

function removalEvidence(repository) {
  const databases = [{ environment: "local", databaseId: "local-application-database" }];
  const schemaPath = "apps/web/src/infrastructure/persistence/schema.ts";
  const subject = {
    descriptorVersion: repository.rendered.resolved.capabilities.find(({ identifier }) => identifier === "application-persistence").version,
    descriptorFingerprint: fingerprint(repository.rendered.resolved.capabilities.find(({ identifier }) => identifier === "application-persistence")),
    schemaFingerprint: fingerprint([{ path: schemaPath, fingerprint: digest(repository.files.get(schemaPath)) }]),
    migrationsFingerprint: fingerprint([...repository.files.keys()].filter((path) => path.startsWith("apps/web/migrations/")).sort().map((path) => ({ path, fingerprint: digest(repository.files.get(path)) }))),
    databases,
  };
  const exportBytes = encoder.encode("synthetic private export\n");
  const recoveryBytes = encoder.encode("synthetic private recovery\n");
  repository.files.set(".wrangler/removal-evidence/export.sql", exportBytes);
  repository.files.set(".wrangler/removal-evidence/recovery.json", recoveryBytes);
  return {
    databases,
    policy: { exportNotBefore: "2026-09-14T00:00:00Z", retainUntil: "2026-10-14T00:00:00Z", recoveryRequirements: [{ environment: "local", scope: "local" }], writeConsistency: "writes-paused" },
    evidence: { schemaVersion: "1.0.0", subject, databases: [{ ...databases[0],
      export: { artifactReference: "local-export", digest: digest(exportBytes), completedAt: "2026-09-14T01:00:00Z", outcome: "passed" },
      recovery: { artifactReference: "local-recovery", digest: digest(recoveryBytes), exportDigest: digest(exportBytes), scope: "local", restoration: "passed", readback: "passed" },
      writeConsistency: { mode: "writes-paused", outcome: "passed" }, retention: { retainedUntil: "2026-10-14T00:00:00Z", outcome: "passed" },
    }] },
    localArtifacts: [{ reference: "local-export", path: ".wrangler/removal-evidence/export.sql" }, { reference: "local-recovery", path: ".wrangler/removal-evidence/recovery.json" }],
  };
}

async function plan(repository, persistenceRemoval, capability = "application-persistence") {
  return planCapabilityRemoval({ reader: repository.reader, git, capability, persistenceRemoval, inspectRepositoryInventory: repository.inventory, ...(repository.renderingContext === undefined ? {} : { renderingContext: repository.renderingContext }) });
}

function humanReview(plan) {
  return { reportFingerprint: plan.persistenceRemovalReport.reportFingerprint, dispositions: plan.persistenceRemovalReport.requiredReviewItems.map(({ identifier }) => ({ identifier, disposition: "accepted" })) };
}

test("removing persistence preserves independently installed email and its foundation", async () => {
  for (const cohort of cohorts) {
  const repo = await repository({ transactionalEmailResend: true, profiles: cohort.profiles });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.ok(planned.value.desiredCapabilities.includes("transactional-email-resend"));
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, true, JSON.stringify(result));
  const state = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json")));
  assert.equal(state.ok, true, JSON.stringify(state));
  assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "app-foundation").version, "0.3.0");
  assert.ok(state.value.installedCapabilities.some(({ identifier }) => identifier === "transactional-email-resend"));
  assert.equal(state.value.installedCapabilities.some(({ identifier }) => identifier === "application-persistence"), false);
  assert.ok(repo.files.has("apps/web/src/infrastructure/resend/transactional-email-sender.ts"));
  const sourceProject = core.parseProjectYaml(decoder.decode(repo.files.get(".egeria/project.yaml"))).value;
  assert.equal(sourceProject.recipeVersion, cohort.recipe);
  const readdPlan = await core.planCapabilityAddition({ reader: repo.reader, git, capability: "application-persistence" });
  assert.equal(readdPlan.ok, true, JSON.stringify(readdPlan));
  const readded = await core.applyCapabilityAddition({ root, capability: "application-persistence", approvedPlanFingerprint: readdPlan.value.planFingerprint, reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }), verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) } });
  assert.equal(readded.ok, true, JSON.stringify(readded));
  const readdedState = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json"))).value;
  assert.deepEqual(readdedState.origin, { profile: "app", recipeVersion: cohort.recipe });
  assert.deepEqual(readdedState.appliedMigrations, ["remove-application-persistence-0-2-0", "add-application-persistence-0-2-0"]);
  assert.deepEqual(repo.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  }

});

async function apply(repository, planned, evidence, overrides = {}) {
  return applyCapabilityRemoval({
    root, capability: "application-persistence", approvedPlanFingerprint: planned.planFingerprint,
    persistenceRemoval: evidence, persistenceRemovalHumanReview: humanReview(planned),
    reader: repository.reader, writer: repository.writer, inspectRepositoryInventory: repository.inventory,
    ...(repository.renderingContext === undefined ? {} : { renderingContext: repository.renderingContext }),
    inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.appGenerationVerificationChecks } }) },
    now: () => "2026-09-14T02:00:00Z", ...overrides,
  });
}

test("environment persistence removal requires reviewed evidence and permits exact re-addition after restoring the candidate app", async () => {
  const repo = await repository({ applicationEnvironments: true, multilingual: true });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.value.persistenceRemovalSubject.descriptorVersion, "0.2.0");
  assert.equal(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
  const refused = await apply(repo, planned.value, evidence, { persistenceRemovalHumanReview: undefined });
  assert.equal(refused.ok, false);
  assert.equal(repo.writes.length, 0);
  const removed = await apply(repo, planned.value, evidence);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  const state = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json")), "2.0.0");
  assert.equal(state.ok, true, JSON.stringify(state));
  assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
  assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, "0.13.0");
  assert.ok(state.value.installedCapabilities.some(({ identifier }) => identifier === "multilingual"));
  assert.equal(repo.files.has("apps/web/src/configuration/application-database.ts"), false);
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const addedPlan = await core.planCapabilityAddition({ reader: repo.reader, git, capability: "application-persistence", renderingContext });
  assert.equal(addedPlan.ok, true, JSON.stringify(addedPlan));
  const added = await core.applyCapabilityAddition({ root, capability: "application-persistence", renderingContext, approvedPlanFingerprint: addedPlan.value.planFingerprint,
    reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) },
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  const restored = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json")), "2.0.0");
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.deepEqual(restored.value.appliedMigrations, ["remove-application-persistence-0-2-0", "add-application-persistence-0-2-0"]);
  assert.equal(restored.value.installedCapabilities.find(({ identifier }) => identifier === "application-persistence").version, "0.2.0");
});

test("persistence removal requires evidence review and restores the default app in a state-last transaction", async () => {
  for (const cohort of cohorts) {
  const repo = await repository({ profiles: cohort.profiles });
  const manifest = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
  manifest.scripts.custom = "node scripts/custom.mjs";
  repo.files.set("apps/web/package.json", encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.deepEqual(planned.value.persistenceRemovalSubject, {
    descriptorVersion: "0.2.0",
    descriptorFingerprint: evidence.evidence.subject.descriptorFingerprint,
    schemaFingerprint: evidence.evidence.subject.schemaFingerprint,
    migrationsFingerprint: evidence.evidence.subject.migrationsFingerprint,
  });
  assert.equal(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
  assert.equal(JSON.stringify(planned).includes("synthetic private"), false);
  assert.equal(JSON.stringify(planned).includes("local-application-database"), false);
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(repo.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  const finalState = JSON.parse(decoder.decode(repo.files.get(".egeria/state.json")));
  assert.equal(finalState.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
  assert.equal(finalState.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, "0.13.0");
  assert.equal(finalState.installedCapabilities.some(({ identifier }) => identifier === "application-persistence"), false);
  const finalManifest = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
  assert.equal(finalManifest.scripts.custom, "node scripts/custom.mjs");
  assert.equal(finalManifest.dependencies["drizzle-orm"], undefined);
  assert.equal(finalManifest.devDependencies["drizzle-kit"], undefined);
  assert.equal(finalManifest.devDependencies["@cloudflare/workers-types"], undefined);
  assert.equal(repo.files.has("apps/web/vitest.bindings.config.ts"), false);
  assert.deepEqual(repo.files.get("pnpm-lock.yaml"), new Uint8Array(await readFile(new URL(`../lockfiles/${cohort.appLock}/pnpm-lock.standards-0.3.0.yaml`, import.meta.url))));
  const sourceProject = core.parseProjectYaml(decoder.decode(repo.files.get(".egeria/project.yaml"))).value;
  assert.equal(sourceProject.recipeVersion, cohort.recipe);
  const readdPlan = await core.planCapabilityAddition({ reader: repo.reader, git, capability: "application-persistence" });
  assert.equal(readdPlan.ok, true, JSON.stringify(readdPlan));
  const readded = await core.applyCapabilityAddition({ root, capability: "application-persistence", approvedPlanFingerprint: readdPlan.value.planFingerprint, reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }), verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) } });
  assert.equal(readded.ok, true, JSON.stringify(readded));
  const readdedState = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json"))).value;
  assert.deepEqual(readdedState.origin, { profile: "app", recipeVersion: cohort.recipe });
  assert.deepEqual(readdedState.appliedMigrations, ["remove-application-persistence-0-2-0", "add-application-persistence-0-2-0"]);
  assert.deepEqual(repo.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  }

});

test("persistence lifecycle preserves current declarations and custom metadata", async () => {
  for (const retainDeployment of [false, true]) for (const transactionalEmailResend of [false, true]) {
    const context = createGenerationRenderingContext(true, transactionalEmailResend, false, undefined, retainDeployment);
    const repo = await repository({ transactionalEmailResend, context });
    const manifest = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
    manifest.description = "Custom persistence project";
    repo.files.set("apps/web/package.json", encoder.encode(JSON.stringify(manifest)));
    const expectedNext = "16.4.5";
    const evidence = removalEvidence(repo);
    const planned = await plan(repo, evidence);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const removed = await apply(repo, planned.value, evidence);
    assert.equal(removed.ok, true, JSON.stringify(removed));
    const assertInstalled = async (persistent) => {
      const state = core.parseStateJson(decoder.decode(repo.files.get(".egeria/state.json"))).value;
      const project = core.parseProjectYaml(decoder.decode(repo.files.get(".egeria/project.yaml"))).value;
      const actual = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
      assert.equal(actual.dependencies.next, expectedNext);
      assert.equal(actual.description, manifest.description);
      assert.equal(state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, fingerprint(expectedNext));
      assert.deepEqual(state.origin, { profile: "app", recipeVersion: "0.3.0" });
      assert.equal(project.recipeVersion, "0.3.0");
      assert.equal(state.installedCapabilities.some(({ identifier }) => identifier === "application-persistence"), persistent);
      assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version,
        persistent ? (retainDeployment ? "0.10.0" : "0.14.0") : (retainDeployment ? "0.9.0" : "0.13.0"));
      assert.equal(repo.files.has("apps/web/src/configuration/public-build.ts"), !retainDeployment);
      assert.equal(state.installedCapabilities.some(({ identifier }) => identifier === "transactional-email-resend"), transactionalEmailResend);
      assert.deepEqual(repo.files.get("pnpm-lock.yaml"), new Uint8Array(await readFile(new URL(`../lockfiles/${persistent ? "web-recipe-app-0.2.7-persistence-next-16.4.5" : "web-recipe-app-0.3.0-next-16.4.5"}/${retainDeployment ? "pnpm-lock.yaml" : "pnpm-lock.standards-0.3.0.yaml"}`, import.meta.url))));
      assert.deepEqual(repo.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
    };
    await assertInstalled(false);
    const readdPlan = await core.planCapabilityAddition({ reader: repo.reader, git, capability: "application-persistence" });
    assert.equal(readdPlan.ok, true, JSON.stringify(readdPlan));
    const readded = await core.applyCapabilityAddition({ root, capability: "application-persistence", approvedPlanFingerprint: readdPlan.value.planFingerprint, reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }), verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) } });
    assert.equal(readded.ok, true, JSON.stringify(readded));
    await assertInstalled(true);
  }
});

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}machine-ready persistence removal never writes without complete human dispositions`, async () => {
  const repo = await repository({ applicationEnvironments });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  for (const review of [undefined, { ...humanReview(planned.value), dispositions: [] }, { ...humanReview(planned.value), dispositions: humanReview(planned.value).dispositions.map((item) => ({ ...item, disposition: "rejected" })) }]) {
    const result = await apply(repo, planned.value, evidence, { persistenceRemovalHumanReview: review });
    assert.equal(result.ok, false);
    assert.equal(result.phase, "precondition");
    assert.deepEqual(repo.writes, []);
  }
});
}

test("persistence removal preserves customized content mentioning removed packages for human review", async () => {
  for (const packageName of ["drizzle-orm", "drizzle-kit"]) {
    const repo = await repository();
    const path = "apps/web/content/en-CA/work-featured.yaml";
    const content = encoder.encode(decoder.decode(repo.files.get(path)).replace("title: Featured work", `title: Replacing ${packageName}`));
    repo.files.set(path, content);
    const evidence = removalEvidence(repo);
    const planned = await plan(repo, evidence);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    assert.equal(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
    const review = planned.value.reviewRequirements.find(({ code }) => code === "review-capability-removal-reference-warnings");
    assert.ok(review.warnings.some((warning) => warning.path === path && warning.code === "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE"));
    assert.deepEqual(repo.writes, []);
    const result = await apply(repo, planned.value, evidence);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(repo.files.get(path), content);
  }
});

test("persistence removal preserves author-added content package mentions for human review", async () => {
  for (const [path, source] of [
    ["apps/web/content/en-CA/work-added.yaml", "title: Replacing drizzle-orm\n"],
    ["apps/web/content/fr-CA/work-added.yml", "title: Replacing drizzle-kit\n"],
    ["apps/web/content/en-CA/guides/persistence.json", '{"title":"Replacing @cloudflare/workers-types"}\n'],
  ]) {
    const repo = await repository();
    const content = encoder.encode(source);
    assert.equal(repo.rendered.surfaces.some((surface) => surface.path === path), false);
    repo.files.set(path, content);
    const evidence = removalEvidence(repo);
    const planned = await plan(repo, evidence);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const review = planned.value.reviewRequirements.find(({ code }) => code === "review-capability-removal-reference-warnings");
    assert.ok(review.warnings.some((warning) => warning.path === path && warning.code === "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE"));
    assert.equal(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
    const result = await apply(repo, planned.value, evidence);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(repo.files.get(path), content);
  }
});

test("changed author-added content invalidates persistence removal approval before writes", async () => {
  const repo = await repository();
  const path = "apps/web/content/en-CA/work-added.yaml";
  repo.files.set(path, encoder.encode("title: Replacing drizzle-orm\n"));
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  repo.files.set(path, encoder.encode("title: Replacing drizzle-kit\n"));
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, false);
  assert.equal(result.phase, "precondition");
  assert.deepEqual(repo.writes, []);
});

test("author-added content directories retain package, source and deleted-path removal conflicts", async () => {
  for (const [path, content] of [
    ["apps/web/content/package.json", '{"scripts":{"migrate":"drizzle-kit migrate"}}\n'],
    ["apps/web/content/en-CA/package.json", '{"dependencies":{"drizzle-orm":"0.45.2"}}\n'],
    ["apps/web/content/en-CA/consumer.ts", 'export { sql } from "drizzle-orm";\n'],
    ["apps/web/content/en-CA/work-added.yaml", "source: apps/web/src/infrastructure/persistence/schema.ts\n"],
  ]) {
    const repo = await repository();
    repo.files.set(path, encoder.encode(content));
    const planned = await plan(repo, removalEvidence(repo));
    assert.equal(planned.ok, false);
    assert.equal(planned.issues[0].code, "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
    assert.deepEqual(repo.writes, []);
    assert.equal(decoder.decode(repo.files.get(path)), content);
  }
});

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}changed export bytes after approval refuse before the first write`, async () => {
  const repo = await repository({ applicationEnvironments });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  repo.files.set(".wrangler/removal-evidence/export.sql", encoder.encode("changed private export"));
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, false);
  assert.equal(result.phase, "precondition");
  assert.deepEqual(repo.writes, []);
});
}

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}persistence evidence subjects and required recovery cannot be self-certified by the supplied envelope`, async () => {
  for (const mutate of [
    (input) => { delete input.evidence; },
    (input) => { input.evidence.subject.descriptorVersion = "0.1.0"; },
    (input) => { input.evidence.subject.schemaFingerprint = `sha256:${"0".repeat(64)}`; },
    (input) => { input.evidence.databases[0].databaseId = "other-database"; },
    (input) => { input.evidence.databases[0].recovery.restoration = "failed"; },
    (input) => { input.policy.recoveryRequirements[0].scope = "deployed"; },
  ]) {
    const repo = await repository({ applicationEnvironments });
    const evidence = removalEvidence(repo);
    mutate(evidence);
    const planned = await plan(repo, evidence);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    assert.notEqual(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
    const result = await apply(repo, planned.value, evidence);
    assert.equal(result.ok, false);
    assert.equal(result.code, "PERSISTENCE_REMOVAL_EVIDENCE_NOT_READY");
    assert.deepEqual(repo.writes, []);
  }
});
}

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}persistence removal preserves changed application schema and user migration SQL`, async () => {
  const repo = await repository({ applicationEnvironments });
  const schemaPath = "apps/web/src/infrastructure/persistence/schema.ts";
  const schema = encoder.encode("export const applicationSchema = {};\n");
  const sql = encoder.encode("CREATE TABLE customer_owned(id INTEGER PRIMARY KEY);\n");
  repo.files.set(schemaPath, schema);
  repo.files.set("apps/web/migrations/0000_customer.sql", sql);
  repo.files.set("apps/web/migrations/meta/_journal.json", encoder.encode('{"entries":[]}\n'));
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.value.actions.find(({ path }) => path === schemaPath).kind, "preserve-file-and-eject");
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(repo.files.get(schemaPath), schema);
  assert.deepEqual(repo.files.get("apps/web/migrations/0000_customer.sql"), sql);
  assert.equal(repo.files.has("apps/web/migrations/meta/_journal.json"), true);
  assert.deepEqual(JSON.parse(decoder.decode(repo.files.get(".egeria/state.json"))).ejections, [schemaPath]);
  const repeated = await plan(repo, evidence);
  assert.equal(repeated.ok, false);
  assert.equal(repeated.issues[0].code, "CAPABILITY_NOT_INSTALLED");
});
}

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}surviving Drizzle consumers refuse persistence removal without erasing custom source`, async () => {
  for (const [path, content] of [
    ["apps/web/src/custom.ts", 'import { sql } from "drizzle-orm"; export { sql };\n'],
    ["apps/web/src/custom.ts", 'export { sqliteTable } from "drizzle-orm/sqlite-core";\n'],
    ["apps/web/custom.config.ts", 'import { defineConfig } from "drizzle-kit"; export default defineConfig({});\n'],
    ["apps/web/src/custom.ts", 'import type { D1Database } from "@cloudflare/workers-types"; export type Database = D1Database;\n'],
  ]) {
    const repo = await repository({ applicationEnvironments });
    repo.files.set(path, encoder.encode(content));
    const planned = await plan(repo, removalEvidence(repo));
    assert.equal(planned.ok, false);
    assert.equal(planned.issues[0].code, "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
    assert.deepEqual(repo.writes, []);
    assert.equal(decoder.decode(repo.files.get(path)), content);
  }
});
}

test("persistence removal refuses static Drizzle commands reached through custom JavaScript tools", async () => {
  for (const source of [
    'import { execFileSync } from "node:child_process"; execFileSync("drizzle-kit", ["generate"]);',
    'import { spawn } from "node:child_process"; spawn("drizzle-kit", ["generate"]);',
    'import process from "node:child_process"; process.execSync("pnpm exec drizzle-kit generate");',
    'import { execFile } from "node:child_process"; execFile("pnpm", ["exec", "drizzle-kit", "generate"], () => {});',
    'import { spawnSync } from "node:child_process"; spawnSync("node", ["node_modules/drizzle-kit/bin.cjs", "generate"]);',
  ]) {
    const repo = await repository();
    const path = "scripts/generate-models.mjs";
    repo.files.set(path, encoder.encode(source));
    const manifest = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
    manifest.scripts.custom = "node ../../scripts/generate-models.mjs";
    repo.files.set("apps/web/package.json", encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));
    const planned = await plan(repo, removalEvidence(repo));
    assert.equal(planned.ok, false, source);
    assert.equal(planned.issues[0].code, "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
    assert.deepEqual(repo.writes, []);
    assert.equal(decoder.decode(repo.files.get(path)), source);
  }
});

test("a custom dependency graph refuses persistence removal before replacement", async () => {
  const repo = await repository();
  const manifest = JSON.parse(decoder.decode(repo.files.get("apps/web/package.json")));
  manifest.dependencies["custom-database-consumer"] = "1.0.0";
  repo.files.set("apps/web/package.json", encoder.encode(`${JSON.stringify(manifest)}\n`));
  const planned = await plan(repo, removalEvidence(repo));
  assert.equal(planned.ok, false);
  assert.equal(planned.issues[0].code, "PROJECT_DRIFT_DETECTED");
  assert.deepEqual(repo.writes, []);
});

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}evidence changed during final preflight refuses before source writes`, async () => {
  const repo = await repository({ applicationEnvironments });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  let inspections = 0;
  const result = await apply(repo, planned.value, evidence, { inspectWorktree: async () => {
    inspections += 1;
    if (inspections === 2) repo.files.set(".wrangler/removal-evidence/export.sql", encoder.encode("later bytes"));
    return git;
  } });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CAPABILITY_PLAN_APPROVAL_INVALID");
  assert.deepEqual(repo.writes, []);
});
}

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}failed verification retains transformed source and the original state and migration log`, async () => {
  const repo = await repository({ applicationEnvironments });
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  const state = repo.files.get(".egeria/state.json");
  const migrations = repo.files.get(".egeria/migrations.jsonl");
  const result = await apply(repo, planned.value, evidence, { verifier: { verifyInIsolatedCopy: async () => ({ ok: false }) } });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "verify");
  assert.equal(result.recovery, "inspect-worktree");
  assert.equal(repo.writes.length, 1);
  assert.deepEqual(repo.files.get(".egeria/state.json"), state);
  assert.deepEqual(repo.files.get(".egeria/migrations.jsonl"), migrations);
  assert.equal(repo.files.has("apps/web/drizzle.config.ts"), false);
});
}

test("other optional removal retains persistence and requires the binding verification lane", async () => {
  for (const bindingChecked of [false, true]) {
    const repo = await repository({ multilingual: true });
    const planned = await plan(repo, undefined, "multilingual");
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const result = await applyCapabilityRemoval({
      root, capability: "multilingual", approvedPlanFingerprint: planned.value.planFingerprint,
      reader: repo.reader, writer: repo.writer, inspectRepositoryInventory: repo.inventory,
      inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: bindingChecked ? persistenceGenerationVerificationChecks : core.appGenerationVerificationChecks } }) },
      now: () => "2026-09-14T02:00:00Z",
    });
    assert.equal(result.ok, bindingChecked, JSON.stringify(result));
    if (!bindingChecked) assert.equal(result.code, "CAPABILITY_VERIFICATION_FAILED");
    const state = JSON.parse(decoder.decode(repo.files.get(".egeria/state.json")));
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.12.0");
    assert.equal(state.installedCapabilities.some(({ identifier }) => identifier === "application-persistence"), true);
    assert.equal(repo.files.has("apps/web/vitest.bindings.config.ts"), true);
  }
});

test("unavailable selected local artifacts remain explicit human review obligations", async () => {
  const repo = await repository();
  const evidence = removalEvidence(repo);
  repo.files.delete(".wrangler/removal-evidence/recovery.json");
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.value.persistenceRemovalReport.recommendation, "ready-for-human-review");
  assert.equal(planned.value.persistenceRemovalReport.reasons.includes("LOCAL_ARTIFACT_UNAVAILABLE"), true);
  const review = humanReview(planned.value);
  const missingArtifactReview = planned.value.persistenceRemovalReport.requiredReviewItems.find(({ reason }) => reason === "LOCAL_ARTIFACT_UNAVAILABLE");
  const incomplete = { ...review, dispositions: review.dispositions.filter(({ identifier }) => identifier !== missingArtifactReview.identifier) };
  const refused = await apply(repo, planned.value, evidence, { persistenceRemovalHumanReview: incomplete });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "PERSISTENCE_REMOVAL_HUMAN_REVIEW_INCOMPLETE");
  assert.deepEqual(repo.writes, []);
  const accepted = await apply(repo, planned.value, evidence);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
});

for (const applicationEnvironments of [true]) {
test(`${applicationEnvironments ? "environment " : ""}changed user migration bytes invalidate an approved evidence subject before writes`, async () => {
  const repo = await repository({ applicationEnvironments });
  const path = "apps/web/migrations/0000_application.sql";
  repo.files.set(path, encoder.encode("CREATE TABLE user_owned(id TEXT);\n"));
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  repo.files.set(path, encoder.encode("CREATE TABLE user_owned(id INTEGER);\n"));
  const result = await apply(repo, planned.value, evidence);
  assert.equal(result.ok, false);
  assert.equal(result.code, "CAPABILITY_PLAN_APPROVAL_INVALID");
  assert.deepEqual(repo.writes, []);
});
}


test("eligible archived app operations retain their health source and invalidate stale approvals on a coherent source change", async (context) => {
  const { priorPresentationPaths, readArchivedGeneratedFixture } = await import("../../../tests/helpers/installed-fixture-ancestor.mjs");
  const archive = await readArchivedGeneratedFixture("app-all-optional-integrations");
  const fixture = new URL("../../../fixtures/generated/app-all-optional-integrations-0.3.0-next-16.5.2-multilingual-0.1.1-consent-session/", import.meta.url);
  const healthPaths = [
    "apps/web/app/api/health/route.ts",
    "apps/web/src/application/health.ts",
    "apps/web/src/composition/server-health.ts",
    "apps/web/src/delivery/health-route.ts",
    "apps/web/tests/integration/health-worker.test.ts",
    "apps/web/tests/unit/health-route.test.ts",
  ];
  const statePath = ".egeria/state.json";
  const projectPath = ".egeria/project.yaml";
  const deliveryPath = "apps/web/src/delivery/health-route.ts";
  const contactPath = "apps/web/tests/e2e/web3forms-contact.spec.ts";
  const authoredContact = new Uint8Array(await readFile(new URL(
    `../templates/contact-form-web3forms/application-environments/authored-wording/${contactPath}`, import.meta.url,
  )));
  const freshBytes = new Map(await Promise.all(healthPaths.map(async path =>
    [path, new Uint8Array(await readFile(new URL(path, fixture)))],
  )));
  const freshState = JSON.parse(await readFile(new URL(statePath, fixture), "utf8"));
  const approvalGit = { ok: true, identity: {
    root: "/generated/project", revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/portfolio-to-site-transition",
    gitDirectory: "/generated/common/.git/worktrees/portfolio-to-site-transition",
    commonDirectory: "/generated/common/.git",
  } };
  const cases = [
    ["contact addition", "contact-form-web3forms", core.planCapabilityAddition, core.applyCapabilityAddition,
      "sha256:be739c8c00a236d5acad0fceac4607995e5fa447ef6a79857b025b42ce88b4da",
      "sha256:1832e79c320c9a9369df801813b90985d668d829db6afa0f323888cf583d2ce1"],
    ["booking removal", "booking-calendly", core.planCapabilityRemoval, core.applyCapabilityRemoval,
      "sha256:960031778a1651ba383ece13ed41679ba899b9322de806fd1930e3cbf39fb18a",
      "sha256:1f54677280d3584d009a793bb4f9317422af915342b7144902e0f24054894438"],
  ];
  const currentBookingApprovals = {
    explicitFoundation: "sha256:9a38cbb85dabac05f6a119874d50b0345dadbbf54f5315a6b9edbc42a76e293b",
    implicitFoundation: "sha256:62cef9ac1497137ef02ee715f04cd42ef4518347ad6e2d84bc8ca31108167bfd",
  };
  const stateOf = repo => JSON.parse(decoder.decode(repo.files.get(statePath)));
  const saveState = (repo, state) => repo.files.set(statePath, encoder.encode(JSON.stringify(state, null, 2) + "\n"));
  const repoOf = () => inMemoryRepository(new Map(archive));
  function omitDesiredFoundation(repo) {
    const project = core.parseProjectYaml(decoder.decode(repo.files.get(projectPath)));
    assert.equal(project.ok, true);
    assert.ok(project.value.selectedCapabilities.includes("app-foundation"));
    const projectBytes = encoder.encode(core.serializeProjectYaml({
      ...project.value,
      selectedCapabilities: project.value.selectedCapabilities.filter(capability => capability !== "app-foundation"),
    }));
    repo.files.set(projectPath, projectBytes);
    const state = stateOf(repo);
    assert.ok(state.installedCapabilities.some(({ identifier }) => identifier === "app-foundation"));
    state.managedSurfaces.find(({ path }) => path === projectPath).fingerprint = core.fingerprintFileContent(projectBytes);
    saveState(repo, state);
    return repo;
  }
  const common = (repo, capability) => ({
    reader: repo.reader, git: approvalGit, capability, inspectRepositoryInventory: repo.inventory,
  });
  async function execute(repo, capability, apply, approvedPlanFingerprint, expectedFailure, expectedBytes) {
    const before = new Map(repo.files);
    let verificationCalls = 0;
    let lockPreparationCalls = 0;
    let writerCalls = 0;
    const result = await apply({
      ...common(repo, capability), root: approvalGit.identity.root, approvedPlanFingerprint,
      writer: { async write(changes) { writerCalls++; return repo.writer.write(changes); } },
      inspectWorktree: async () => approvalGit, inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }),
      verifier: {
        async prepareLockfile() { lockPreparationCalls++; throw new Error("Unexpected lock preparation"); },
        async verifyInIsolatedCopy() {
          verificationCalls++;
          assert.deepEqual(repo.files.get(statePath), before.get(statePath));
          assert.deepEqual(repo.files.get(".egeria/migrations.jsonl"), before.get(".egeria/migrations.jsonl"));
          return { ok: true, value: { checks: core.appGenerationVerificationChecks } };
        },
      },
    });
    assert.equal(lockPreparationCalls, 0);
    if (expectedFailure !== undefined) {
      assert.deepEqual(result, { ok: false, code: expectedFailure, phase: "precondition", recovery: "not-required" });
      assert.deepEqual(repo.files, before);
      assert.deepEqual(repo.writes, []);
      assert.equal(writerCalls, 0);
      assert.equal(verificationCalls, 0);
      return;
    }
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.value.status, "verified-final-diff-approval-required");
    assert.equal(verificationCalls, 1);
    assert.deepEqual(repo.writes.slice(-2), [[".egeria/migrations.jsonl"], [statePath]]);
    assert.deepEqual(repo.files.get("pnpm-lock.yaml"), archive.get("pnpm-lock.yaml"));
    const state = stateOf(repo);
    if (capability === "contact-form-web3forms") {
      assert.deepEqual(repo.files.get(contactPath), authoredContact);
      assert.equal(state.managedSurfaces.find(surface => surface.path === contactPath)?.fingerprint,
        core.fingerprintFileContent(authoredContact));
    }
    for (const path of priorPresentationPaths) {
      const content = before.get(path);
      assert.ok(content, path);
      assert.deepEqual(repo.files.get(path), content, path);
      assert.equal(state.managedSurfaces.find(surface => surface.path === path)?.fingerprint,
        core.fingerprintFileContent(content), path);
    }
    for (const path of healthPaths) {
      assert.deepEqual(repo.files.get(path), expectedBytes.get(path), path);
      assert.equal(state.managedSurfaces.find(surface => surface.path === path)?.fingerprint,
        core.fingerprintFileContent(expectedBytes.get(path)), path);
    }
  }

  for (const [label, capability, plan, apply, originalApproval] of cases) {
    await context.test(label, async () => {
      const retained = repoOf();
      const original = await plan(common(retained, capability));
      assert.equal(original.ok, true, JSON.stringify(original));
      const approved = original.value.planFingerprint;
      assert.notEqual(approved, originalApproval);
      if (capability === "booking-calendly") {
        assert.equal(approved, currentBookingApprovals.explicitFoundation);
      }
      await execute(retained, capability, apply, originalApproval, "CAPABILITY_PLAN_APPROVAL_INVALID");
      await execute(retained, capability, apply, approved, undefined, archive);

      const edited = repoOf();
      edited.files.set(statePath, encoder.encode(decoder.decode(edited.files.get(statePath)) + "\n"));
      const editedPlan = await plan(common(edited, capability));
      assert.equal(editedPlan.ok, true, JSON.stringify(editedPlan));
      assert.notEqual(editedPlan.value.planFingerprint, approved);
      await execute(edited, capability, apply, approved, "CAPABILITY_PLAN_APPROVAL_INVALID");
      if (capability === "contact-form-web3forms") {
        await execute(edited, capability, apply, editedPlan.value.planFingerprint, undefined, archive);
      }

      const mixed = repoOf();
      const mixedState = stateOf(mixed);
      mixedState.managedSurfaces.find(surface => surface.path === deliveryPath).fingerprint =
        freshState.managedSurfaces.find(surface => surface.path === deliveryPath).fingerprint;
      saveState(mixed, mixedState);
      const refused = await plan(common(mixed, capability));
      assert.equal(refused.ok, false);
      assert.equal(refused.issues[0].code, "PROJECT_INSPECTION_INVALID");
      await execute(mixed, capability, apply, originalApproval, "PROJECT_INSPECTION_INVALID");

      const current = repoOf();
      const currentState = stateOf(current);
      for (const path of healthPaths) {
        current.files.set(path, freshBytes.get(path));
        const slot = currentState.managedSurfaces.findIndex(surface => surface.path === path);
        currentState.managedSurfaces[slot] = freshState.managedSurfaces.find(surface => surface.path === path);
      }
      saveState(current, currentState);
      const replanned = await plan(common(current, capability));
      assert.equal(replanned.ok, true, JSON.stringify(replanned));
      assert.notEqual(replanned.value.planFingerprint, approved);
      await execute(current, capability, apply, approved, "CAPABILITY_PLAN_APPROVAL_INVALID");
      await execute(current, capability, apply, replanned.value.planFingerprint, undefined, freshBytes);
    });
  }

  await context.test("recognizes the retained health view when the app recipe supplies foundation", async () => {
    const snapshot = await core.readVerifiedProjectSnapshot(omitDesiredFoundation(repoOf()).reader);
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot.issues));
    assert.equal(snapshot.value.renderingContext.retainAppFoundation, undefined);
    assert.equal(snapshot.value.renderingContext.retainHealthDelivery, true);
  });

  await context.test("recognizes the current health view when the app recipe supplies foundation", async () => {
    const files = new Map(await Promise.all([projectPath, statePath, "apps/web/package.json"].map(async path =>
      [path, new Uint8Array(await readFile(new URL(path, fixture)))],
    )));
    const snapshot = await core.readVerifiedProjectSnapshot(omitDesiredFoundation(inMemoryRepository(files)).reader);
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot.issues));
    assert.equal(snapshot.value.renderingContext.retainAppFoundation, undefined);
    assert.equal(snapshot.value.renderingContext.retainHealthDelivery, undefined);
  });

  for (const [label, capability, plan, apply, , omittedApproval] of cases) {
    await context.test(`${label} requires current approval when the app recipe supplies foundation`, async () => {
      const omitted = omitDesiredFoundation(repoOf());
      const planned = await plan(common(omitted, capability));
      assert.equal(planned.ok, true, JSON.stringify(planned));
      assert.notEqual(planned.value.planFingerprint, omittedApproval);
      if (capability === "booking-calendly") {
        assert.equal(planned.value.planFingerprint, currentBookingApprovals.implicitFoundation);
      }
      await execute(omitted, capability, apply, omittedApproval, "CAPABILITY_PLAN_APPROVAL_INVALID");
      await execute(omitted, capability, apply, planned.value.planFingerprint, undefined, archive);
    });

    await context.test(`${label} refuses mixed implicit foundation before lifecycle ports`, async () => {
      const mixed = omitDesiredFoundation(repoOf());
      mixed.files.set(deliveryPath, freshBytes.get(deliveryPath));
      const state = stateOf(mixed);
      state.managedSurfaces.find(({ path }) => path === deliveryPath).fingerprint =
        core.fingerprintFileContent(mixed.files.get(deliveryPath));
      saveState(mixed, state);
      const before = new Map(mixed.files);
      let inventoryCalls = 0;
      const inventory = mixed.inventory;
      mixed.inventory = async () => { inventoryCalls++; return inventory(); };

      const planned = await plan(common(mixed, capability));
      assert.equal(planned.ok, false, JSON.stringify({ code: planned.issues?.[0]?.code, inventoryCalls }));
      assert.equal(planned.issues[0].code, "PROJECT_INSPECTION_INVALID");
      assert.equal(inventoryCalls, 0);
      assert.deepEqual(mixed.files, before);
      await execute(mixed, capability, apply, omittedApproval, "PROJECT_INSPECTION_INVALID");
      assert.equal(inventoryCalls, 0);
    });
  }

  for (const [label, capability, plan, apply, originalApproval] of cases) {
    const controls = label === "booking removal" ? ["ejected", "managed"] : ["ejected"];
    for (const ownership of controls) {
      await context.test(`${label} with ${ownership} ownership and ejection markers`, async () => {
        const subject = repoOf();
        const project = core.parseProjectYaml(decoder.decode(subject.files.get(projectPath)));
        assert.equal(project.ok, true);
        subject.files.set(projectPath, encoder.encode(core.serializeProjectYaml({ ...project.value, ejectedAreas: [deliveryPath] })));
        const state = stateOf(subject);
        state.ejections = [deliveryPath];
        state.managedSurfaces.find(surface => surface.path === deliveryPath).ownership = ownership;
        saveState(subject, state);
        const code = ownership === "ejected" ? "PROJECT_DRIFT_DETECTED" : "PROJECT_EJECTION_INVALID";
        const planned = await plan(common(subject, capability));
        assert.equal(planned.ok, false);
        assert.equal(planned.issues[0].code, code);
        await execute(subject, capability, apply, originalApproval, code);
      });
    }
  }
});

test("environment persistence neighbors preserve database ownership and enforce the binding lane", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const retainedPersistence = createGenerationRenderingContext(true, false, false, undefined, false, undefined, undefined, true);
  const retainedSections = createGenerationRenderingContext(true, false, false, undefined, false, true);
  const analytics = { consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: true }, operationalIntegrations: {} };
  for (const [capability, settings, context] of [
    ["contact-form-web3forms", undefined],
    ["booking-calendly", { mode: "link" }],
    ["analytics", analytics],
    ["contact-form-web3forms", undefined, retainedPersistence],
    ["contact-form-web3forms", undefined, retainedSections],
  ]) {
    const repo = await repository({ applicationEnvironments: true, multilingual: true, context });
    const mapping = "apps/web/src/configuration/application-database.ts";
    const retainedPaths = [
      mapping, "apps/web/wrangler.jsonc", "apps/web/tests/bindings/application-persistence.test.ts",
      "apps/web/tests/bindings/fixtures/worker.ts", "apps/web/tests/unit/application-database-environment.test.ts",
      "docs/application-persistence.md", "apps/web/src/infrastructure/persistence/schema.ts",
    ];
    const retained = new Map(retainedPaths.map(path => [path, repo.files.get(path)]));
    const addedPlan = await core.planCapabilityAddition({ reader: repo.reader, git, capability, settings, renderingContext });
    assert.equal(addedPlan.ok, true, JSON.stringify(addedPlan));
    const added = await core.applyCapabilityAddition({ root, capability, settings, renderingContext, approvedPlanFingerprint: addedPlan.value.planFingerprint,
      reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) },
    });
    assert.equal(added.ok, true, JSON.stringify(added));
    if (context === retainedSections) {
      for (const path of ["apps/web/src/content/content-schema.ts", "apps/web/src/sections/section-registry.tsx"]) {
        const template = new URL("../templates/common/application-environments/retained-sections/" + path, import.meta.url);
        const expected = new Uint8Array(await readFile(template));
        assert.deepEqual(repo.files.get(path), expected, path);
        retained.set(path, expected);
      }
    }
    const planned = await plan(repo, undefined, capability);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const result = await applyCapabilityRemoval({ root, capability, renderingContext, approvedPlanFingerprint: planned.value.planFingerprint,
      reader: repo.reader, writer: repo.writer, inspectRepositoryInventory: repo.inventory, inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: persistenceGenerationVerificationChecks } }) },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    const state = JSON.parse(decoder.decode(repo.files.get(".egeria/state.json")));
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence").version, "0.2.0");
    assert.ok(state.installedCapabilities.some(({ identifier }) => identifier === "multilingual"));
    for (const [path, bytes] of retained) assert.deepEqual(repo.files.get(path), bytes, path);
    const inspected = await core.readVerifiedProjectSnapshot(repo.reader);
    assert.equal(inspected.ok, true, JSON.stringify(inspected));
    assert.equal(inspected.value.renderingContext.retainPersistenceTarget, context?.retainPersistenceTarget);
    assert.equal(inspected.value.renderingContext.retainSections, context?.retainSections);
    if (context === retainedPersistence) {
      const writes = repo.writes.length;
      repo.files.set(mapping, encoder.encode("// changed managed mapping\n"));
      const drift = await core.planCapabilityAddition({ reader: repo.reader, git, capability, settings, renderingContext });
      assert.equal(drift.ok, false);
      assert.equal(drift.issues[0].code, "PROJECT_DRIFT_DETECTED");
      assert.equal(repo.writes.length, writes);
    }
  }
  const repo = await repository({ applicationEnvironments: true, contact: true });
  const planned = await plan(repo, undefined, "contact-form-web3forms");
  assert.equal(planned.ok, true, JSON.stringify(planned));
  const state = repo.files.get(".egeria/state.json");
  const result = await applyCapabilityRemoval({ root, capability: "contact-form-web3forms", renderingContext, approvedPlanFingerprint: planned.value.planFingerprint,
    reader: repo.reader, writer: repo.writer, inspectRepositoryInventory: repo.inventory, inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.appGenerationVerificationChecks } }) },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CAPABILITY_VERIFICATION_FAILED");
  assert.deepEqual(repo.files.get(".egeria/state.json"), state);
});

test("environment persistence removal ejects modified binding examples and refuses re-add overwrite", async () => {
  const repo = await repository({ applicationEnvironments: true });
  const path = "apps/web/tests/unit/application-database-environment.test.ts";
  const content = encoder.encode("// Application-owned extended database checks.\n");
  repo.files.set(path, content);
  const evidence = removalEvidence(repo);
  const planned = await plan(repo, evidence);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.value.actions.find(action => action.path === path).kind, "preserve-file-and-eject");
  const removed = await apply(repo, planned.value, evidence);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.deepEqual(repo.files.get(path), content);
  assert.ok(JSON.parse(decoder.decode(repo.files.get(".egeria/state.json"))).ejections.includes(path));
  const before = repo.writes.length;
  const readd = await core.planCapabilityAddition({ reader: repo.reader, git, capability: "application-persistence", renderingContext: core.createApplicationEnvironmentRenderingContext() });
  assert.equal(readd.ok, false);
  assert.equal(readd.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
  assert.equal(repo.writes.length, before);
});


test("retired installed persistence refuses removal and addition before verification or writes", async () => {
  for (const reverse of [false, true]) {
    const repo = await repository();
    const evidence = removalEvidence(repo);
    const planned = await plan(repo, evidence);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const state = JSON.parse(decoder.decode(repo.files.get(".egeria/state.json")));
    state.installedCapabilities = state.installedCapabilities.map(capability =>
      capability.identifier === "application-persistence" ? { ...capability, version: "0.1.0" } : capability);
    if (reverse) state.installedCapabilities.reverse();
    repo.files.set(".egeria/state.json", encoder.encode(stringifyCanonicalJson(state)));
    let verifications = 0;
    const verifier = { verifyInIsolatedCopy: async () => { verifications++; throw new Error("Retired state reached verification"); } };
    const removed = await apply(repo, planned.value, evidence, { verifier });
    assert.equal(removed.ok, false);
    const added = await core.applyCapabilityAddition({
      root, capability: "multilingual", approvedPlanFingerprint: planned.value.planFingerprint,
      reader: repo.reader, writer: repo.writer, inspectWorktree: async () => git,
      inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }), verifier,
    });
    assert.equal(added.ok, false);
    assert.deepEqual(repo.writes, []);
    assert.equal(verifications, 0);
  }
});
