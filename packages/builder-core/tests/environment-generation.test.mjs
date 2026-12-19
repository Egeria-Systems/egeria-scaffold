import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import * as core from "../dist/index.js";
import { createGenerationRenderingContext, createVerifiedProjectSnapshot, withCurrentDependencyPolicy } from "../dist/catalog/verified-package-versions.js";
import { ordinaryGenerationVerificationChecks } from "../dist/contracts/generation-verification.js";

const request = {
  projectName: "environment-example",
  displayName: "Environment Example",
  packageVersions: core.verifiedCapabilityPackageVersions,
};

function success(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

test("fresh recipes select the released Standards package and complete foundation typecheck", async () => {
  for (const [profile, options, foundation, version] of [
    ["portfolio", {}, false, "0.11.0"],
    ["site", {}, false, "0.11.0"],
    ["site", { transactionalEmailResend: true }, true, "0.11.0"],
    ["app", {}, true, "0.11.0"],
    ["app", { applicationPersistence: true }, true, "0.12.0"],
  ]) {
    const rendered = success(await core.renderSkeleton({ ...request, ...options, profile,
      packageVersions: core.verifiedCapabilityPackageVersions }));
    const files = new Map(rendered.files.map(({ path, content }) => [path, Buffer.from(content).toString("utf8")]));
    const manifest = JSON.parse(files.get("apps/web/package.json"));
    assert.equal(manifest.devDependencies["@egeria-systems/standards"], "0.3.0");
    assert.equal(rendered.resolved.capabilities.find(({ identifier }) => identifier === "standards").version, version);
    assert.match(files.get("apps/web/eslint.config.mjs"), /\.\.\.generatedAppProviderBoundaryConfigs/u);
    const runner = "scripts/check-application-boundaries.mjs";
    assert.equal(files.has(`apps/web/${runner}`), foundation);
    assert.equal(manifest.scripts.typecheck, "next typegen && tsc --noEmit" + (foundation ? ` && node ${runner}` : ""));
  }
});

test("fresh generation and installed inspection select exact deployment versions independently", async () => {
  for (const [identifier, fixture, persistence, jobs, retained, fresh, intermediate] of [
    ["portfolio", "portfolio-0.12.0-next-16.5.2", false, false, "0.9.0", "0.13.1"],
    ["app-persistence", "app-persistence-0.3.0-next-16.5.2", true, false, "0.10.0", "0.14.1"],
    ["app-jobs", "app-jobs-recovery-composition-0.3.0-next-16.5.2", false, true, "0.11.0", "0.17.1", "0.15.0"],
    ["app-persistence-jobs-email", "app-persistence-jobs-email-recovery-composition-0.3.0-next-16.5.2", true, true, "0.12.0", "0.18.1", "0.16.0"],
  ]) {
    const root = new URL(`../../../fixtures/generated/${fixture}/`, import.meta.url);
    const project = await readFile(new URL(".egeria/project.yaml", root), "utf8");
    const archivedStateRoot = new URL("../../../tests/generated-fixtures/fixtures/installed-ancestor-controls/", import.meta.url);
    const readArchivedCatalog = async name => {
      const [state, webManifest] = await Promise.all([
        readFile(new URL(name + "-state.json", archivedStateRoot), "utf8"),
        readFile(new URL(identifier + "-package.json", archivedStateRoot), "utf8"),
      ]);
      const snapshot = success(await core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({
        ".egeria/project.yaml": project, ".egeria/state.json": state, "apps/web/package.json": webManifest,
      })));
      return snapshot.catalog;
    };
    const archived = await readArchivedCatalog(identifier);
    assert.equal(archived.find(entry => entry.identifier === "deployment-cloudflare").version, retained);
    const installed = success(await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(fileURLToPath(root))));
    assert.equal(installed.catalog.find(entry => entry.identifier === "deployment-cloudflare").version, fresh);
    if (intermediate !== undefined) {
      const neighbor = await readArchivedCatalog(identifier + "-public-build");
      assert.equal(neighbor.find(entry => entry.identifier === "deployment-cloudflare").version, intermediate);
      assert.equal(neighbor.find(entry => entry.identifier === "background-job-delivery").version, "0.3.0");
      assert.equal(archived.find(entry => entry.identifier === "background-job-delivery").version, "0.3.0");
      assert.equal(installed.catalog.find(entry => entry.identifier === "background-job-delivery").version, "0.4.0");
    }
    const retainedContext = createGenerationRenderingContext(persistence, false, jobs);
    const context = withCurrentDependencyPolicy(retainedContext);
    const catalog = success(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, context.catalogSnapshot));
    assert.equal(catalog.find(({ identifier }) => identifier === "deployment-cloudflare").version, fresh);
    const priorCatalog = success(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, retainedContext.catalogSnapshot));
    assert.equal(priorCatalog.find(({ identifier }) => identifier === "deployment-cloudflare").version, fresh.replace(/\.1$/u, ".0"));
    if (jobs) assert.equal(catalog.find(entry => entry.identifier === "background-job-delivery").version, "0.4.0");
    for (const version of ["0.8.0", persistence ? "0.17.0" : "0.18.0", persistence ? "0.13.0" : "0.14.0"]) {
      assert.equal(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, {
        ...context.catalogSnapshot, deploymentCloudflare: version,
      }).ok, false);
    }
  }
});

for (const [profile, recipeVersion] of [["portfolio", "0.12.0"], ["site", "0.13.0"], ["app", "0.3.0"]]) {
  test(`default ${profile} generation materializes the complete environment contract`, async () => {
    const rendered = success(await core.renderSkeleton({ ...request, profile }));
    assert.equal(rendered.project.schemaVersion, "2.0.0");
    assert.equal(rendered.project.recipeVersion, recipeVersion);
    assert.ok(rendered.files.some(({ path }) => path === "docs/environments.md"));
    assert.equal(rendered.resolved.capabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
    assert.equal(rendered.resolved.capabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, "0.13.1");
  });
}

test("default generation persists public selections without provider destinations", async () => {
  const settings = {
    consent: { policy: "explicit-opt-in" },
    providers: { cloudflareWebAnalytics: true, googleAnalytics4: true },
    operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
  };
  const rendered = success(await core.renderSkeleton({
    ...request, profile: "site", multilingual: true, contactFormWeb3Forms: true,
    bookingCalendly: { mode: "popup" }, analytics: settings,
  }));
  assert.deepEqual(rendered.project.capabilitySettings, {
    analytics: settings, "booking-calendly": { mode: "popup" },
  });
  assert.ok(rendered.project.selectedCapabilities.includes("contact-form-web3forms"));
  assert.equal(success(core.parseProjectYaml(core.serializeProjectYaml(rendered.project))).schemaVersion, "2.0.0");
});

test("default installed inspection rejects missing controls instead of selecting generation defaults", async () => {
  const result = await core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({}));
  assert.equal(result.ok, false);
  assert.equal(result.issues[0].code, "PROJECT_INSPECTION_INVALID");
});

test("default codecs and installed inspection accept only the exact current tuple", async () => {
  const rendered = success(await core.renderSkeleton(
    { ...request, profile: "portfolio" }, core.createApplicationEnvironmentRenderingContext(),
  ));
  // Synthetic unit input; this record is never written or claimed as executed verification.
  const state = {
    schemaVersion: "2.0.0", projectSchemaVersion: "2.0.0", builderVersion: "0.0.0",
    origin: { profile: "portfolio", recipeVersion: "0.12.0" },
    installedCapabilities: core.createInstalledManifest(rendered.resolved),
    appliedMigrations: [], ejections: [],
    managedSurfaces: success(core.materializeInstalledSurfaces({
      files: new Map(rendered.files.map(({ path, content }) => [path, content])),
      surfaces: rendered.surfaces,
    })),
    compatibility: { node: "22.23.2", pnpm: "11.28.1", platformAdapter: "cloudflare-workers" },
    lastSuccessfulVerification: { kind: "generation", checks: ["contracts", "pre-state-inference", ...ordinaryGenerationVerificationChecks, "post-state-inference"] },
  };
  const projectSource = core.serializeProjectYaml(rendered.project);
  assert.equal(success(core.parseStateJson(JSON.stringify(state))).schemaVersion, "2.0.0");
  const manifestSource = Buffer.from(rendered.files.find(({ path }) => path === "apps/web/package.json").content).toString("utf8");
  const read = (project, installed) => core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({
    ".egeria/project.yaml": project, ".egeria/state.json": JSON.stringify(installed), "apps/web/package.json": manifestSource,
  }));
  const valid = success(await read(projectSource, state));
  assert.equal(valid.renderingContext.projectSchemaVersion, "2.0.0");
  const mixed = structuredClone(state);
  mixed.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version = "0.10.0";
  for (const invalid of [mixed, { ...state, schemaVersion: "1.0.0" }, { ...state, schemaVersion: "99.0.0" }]) {
    assert.equal((await read(projectSource, invalid)).ok, false);
  }
  assert.equal(core.parseProjectYaml(projectSource.replace('schemaVersion: 2.0.0', 'schemaVersion: 1.0.0')).ok, false);
  assert.equal(core.parseStateJson(JSON.stringify({ ...state,
    lastSuccessfulVerification: { kind: "capability-upgrade", checks: ["contracts", "plan-approval", "pre-state-inference", ...ordinaryGenerationVerificationChecks, "post-change-inference"] },
  })).ok, false);

});


test("installed inspection refuses retired and mixed Next declarations and fingerprints", async (context) => {
  const root = new URL("../../../fixtures/generated/portfolio-0.12.0-next-16.5.2/", import.meta.url);
  const [project, stateSource, manifestSource] = await Promise.all(
    [".egeria/project.yaml", ".egeria/state.json", "apps/web/package.json"]
      .map(path => readFile(new URL(path, root), "utf8")),
  );
  const current = JSON.parse(stateSource);
  const manifest = JSON.parse(manifestSource);
  manifest.description = "synthetic-private-next-marker";
  const retiredState = structuredClone(current);
  retiredState.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next").fingerprint = core.fingerprintJsonValue("16.4.1");
  const retiredManifest = { ...manifest, dependencies: { ...manifest.dependencies, next: "16.4.1" } };
  const priorAdapter = structuredClone(current);
  priorAdapter.managedSurfaces.find(({ identifier }) => identifier === "deployment-cloudflare-package").fingerprint = core.fingerprintJsonValue("1.20.12");
  const priorAdapterManifest = { ...manifest, dependencies: { ...manifest.dependencies, "@opennextjs/cloudflare": "1.20.12" } };
  const priorDeployment = structuredClone(current);
  priorDeployment.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version = "0.13.0";
  const inspect = (state, webManifest) => core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({
    ".egeria/project.yaml": project, ".egeria/state.json": JSON.stringify(state),
    ...(webManifest === undefined ? {} : { "apps/web/package.json": JSON.stringify(webManifest) }),
  }));

  success(await inspect(current, manifest));
  for (const [name, state, webManifest] of [
    ["retired pair", retiredState, retiredManifest],
    ["retired manifest with current fingerprint", current, retiredManifest],
    ["current manifest with retired fingerprint", retiredState, manifest],
    ["missing manifest", current, undefined],
    ["prior adapter manifest with current fingerprint", current, priorAdapterManifest],
    ["current adapter manifest with prior fingerprint", priorAdapter, manifest],
    ["prior adapter pair with current workspace", priorAdapter, priorAdapterManifest],
    ["prior descriptor with current adapter", priorDeployment, manifest],
    ...["devDependencies", "optionalDependencies", "peerDependencies"].map(section =>
      ["adapter " + section, current, { ...manifest, [section]: { ...manifest[section], "@opennextjs/cloudflare": "1.20.12" } }]),
    ...["devDependencies", "optionalDependencies", "peerDependencies"].map(section =>
      [section, current, { ...manifest, [section]: { ...manifest[section], next: "16.4.1" } }]),
  ]) {
    await context.test(name, async () => {
      const result = await inspect(state, webManifest);
      assert.equal(result.ok, false);
      assert.equal(result.issues[0].code, "PROJECT_INSPECTION_INVALID");
      assert.doesNotMatch(JSON.stringify(result.issues), /synthetic-private-next-marker/u);
    });
  }
  const snapshot = createVerifiedProjectSnapshot(success(core.parseProjectYaml(project)), retiredState);
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.issues[0].code, "PROJECT_INSPECTION_INVALID");
});


test("lock selection refuses retired recipe identities even with their exact declarations", async () => {
  const { resolveRecipeLockfileVersion } = await import("../dist/generation/recipe-lockfiles.js");
  for (const [profile, version, next, eslint] of [
    ["portfolio", "0.11.2", "16.3.8", "16.3.0"],
    ["site", "0.12.2", "16.3.8", "16.3.3"],
    ["app", "0.2.2", "16.3.8", "16.3.3"],
    ["portfolio", "0.11.7", "16.4.1", "16.3.0"],
    ["site", "0.12.7", "16.4.1", "16.3.3"],
    ["app", "0.2.7", "16.4.1", "16.3.3"],
  ]) {
    assert.equal(resolveRecipeLockfileVersion({ originProfile: profile, recipeVersion: version }, {
      dependencies: { next, ...(profile === "app" ? { effect: "4.0.0-rc.112" } : {}) },
      devDependencies: { "eslint-config-next": eslint, vitest: "5.0.3" },
    }), undefined);
  }
});


test("retired portfolio-to-site routes refuse before repository or verifier access", async () => {
  const forbidden = () => { throw new Error("retired route accessed an adapter"); };
  const reader = { readText: forbidden, readBytes: forbidden };
  const git = { ok: true, identity: {} };
  const transition = await core.planProfileTransition({ reader, git, toProfile: "site" });
  assert.equal(transition.ok, false);
  assert.equal(transition.issues[0].code, "PROFILE_TRANSITION_UNSUPPORTED");
  assert.deepEqual(await core.applyProfileTransition({ root: "/unused", toProfile: "site", approvedPlanFingerprint: "unused", reader, inspectWorktree: forbidden, verifier: { verifyInIsolatedCopy: forbidden } }), {
    ok: false, code: "PROFILE_TRANSITION_UNSUPPORTED", phase: "precondition", recovery: "not-required",
  });
});


test("catalog admission is limited to the four complete current descriptor tuples", () => {
  for (const persistence of [false, true]) {
    for (const jobs of [false, true]) {
      const context = createGenerationRenderingContext(persistence, false, jobs);
      const catalog = success(core.createCapabilityCatalogSnapshot(request.packageVersions, context.catalogSnapshot));
      assert.equal(catalog.some(({ identifier }) => identifier === "background-job-delivery"), jobs);
      const standards = catalog.find(({ identifier }) => identifier === "standards");
      assert.deepEqual(standards.environmentVariables, ["DEPLOY_URL", "EXPECTED_REVISION"]);
      assert.deepEqual(standards.secrets, ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "GITHUB_TOKEN"]);
      for (const mixed of [
        { ...context.catalogSnapshot, standards: "0.4.0" },
        { ...context.catalogSnapshot, appFoundation: "0.1.0" },
        { ...context.catalogSnapshot, unknown: "0.1.0" },
      ]) assert.equal(core.createCapabilityCatalogSnapshot(request.packageVersions, mixed).ok, false);
    }
  }
  for (const retired of [
    { standards: "0.3.0" },
    { standards: "0.4.0", siteRouting: "0.4.0", appFoundation: "0.1.0" },
    { standards: "0.5.0", siteRouting: "0.4.0", appFoundation: "0.1.0" },
    { standards: "0.6.0", siteRouting: "0.4.0", appFoundation: "0.1.0", deploymentCloudflare: "0.4.0", applicationPersistence: "0.1.0" },
  ]) assert.equal(core.createCapabilityCatalogSnapshot(request.packageVersions, retired).ok, false);
});


test("generated quality binds local build inputs and selected browser expectations", async () => {
  const { parse } = await import("yaml");
  for (const profile of ["portfolio", "site", "app"]) {
    const rendered = success(await core.renderSkeleton({ ...request, profile,
      multilingual: true, contactFormWeb3Forms: true, bookingCalendly: { mode: "popup" },
      analytics: { consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: true }, operationalIntegrations: {} },
      ...(profile === "app" ? { applicationPersistence: true, backgroundJobDelivery: true } : {}),
    }));
    const source = rendered.files.find(({ path }) => path === ".github/workflows/quality.yml");
    const workflow = parse(new TextDecoder().decode(source.content));
    assert.equal(workflow.jobs.verify.env.APPLICATION_ENVIRONMENT, "development");
    assert.equal(workflow.jobs.verify.env.NEXT_PUBLIC_SITE_URL, "http://localhost:3000");
    assert.equal(workflow.jobs.verify.env.BUILD_SOURCE_REVISION, "${{ github.sha }}");
    assert.equal(workflow.jobs.verify.env.NEXT_PUBLIC_ANALYTICS_ENABLED, "false");
    assert.equal(workflow.jobs.verify.env.ANALYTICS_TEST_BUILD_FLAG, "false");
    assert.equal(workflow.jobs.verify.env.ANALYTICS_TEST_TARGET, "development");
    assert.equal(workflow.jobs.verify.env.ANALYTICS_TEST_EXPECTED_SITE_ORIGIN, "http://localhost:3000");
    assert.equal(workflow.jobs.verify.env.ANALYTICS_TEST_EXPECTED_GA4_ID, "");
    assert.equal(workflow.jobs.verify.env.CONTACT_TEST_EXPECTED_ACCESS_KEY, "");
    assert.equal(workflow.jobs.verify.env.BOOKING_TEST_EXPECTED_URL, "");
    assert.equal(workflow.jobs.verify.env.BOOKING_TEST_MODE, "popup");
    assert.equal(workflow.jobs.verify.env.BOOKING_TEST_MULTILINGUAL, "true");
    assert.deepEqual(workflow.permissions, { contents: "read" });
    assert.ok(workflow.jobs.verify.steps.some(({ run }) => run === "pnpm --dir apps/web run test:e2e:preview"));
  }
});
