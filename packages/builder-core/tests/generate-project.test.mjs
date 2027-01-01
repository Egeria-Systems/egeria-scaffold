import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { parse as parseYaml } from "yaml";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { currentLegacyDependencyPolicy, currentViteDependencyPolicy, currentNextDependencyPolicy, currentParse5DependencyPolicy, currentMinimatchDependencyPolicy, currentGlobDependencyPolicy } = await import(
  pathToFileURL(resolve(packageRoot, "dist/generation/recipe-lockfile-versions.js")),
);
const portfolioRecipeLockfile = resolve(
  packageRoot,
  "lockfiles/web-recipe-portfolio-0.12.0-next-16.5.2/pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml",
);
const portfolioRecipeIdentity = Object.freeze({
  originProfile: "portfolio",
  recipeVersion: "0.12.0",
});
const core = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const { createGenerationRenderingContext, withCurrentDependencyPolicy, withStandardsView } = await import(
  pathToFileURL(resolve(packageRoot, "dist/catalog/verified-package-versions.js")),
);
const verifierModule = await import(
  pathToFileURL(
    resolve(packageRoot, "dist/generation/verify-generated-project.js"),
  ),
);
const recipeLockfiles = await import(
  pathToFileURL(resolve(packageRoot, "dist/generation/recipe-lockfiles.js")),
);
const sourceTreeSafety = await import(
  pathToFileURL(resolve(packageRoot, "dist/generation/source-tree-safety.js")),
);

const generatedChecks = [
  "lockfile",
  "frozen-install",
  "lint",
  "typecheck",
  "unit-tests",
  "component-tests",
  "next-build",
  "opennext-build",
];
const completeChecks = [
  "contracts",
  "pre-state-inference",
  ...generatedChecks,
  "post-state-inference",
];

test("application environment dependency locks reject retired recipe identities", async () => {
  const context = core.createApplicationEnvironmentRenderingContext();
  for (const [profile, candidateVersion, retainedVersion] of [
    ["portfolio", "0.12.0", "0.11.7"],
    ["site", "0.13.0", "0.12.7"],
    ["app", "0.3.0", "0.2.7"],
  ]) {
    const rendered = assertSuccess(await core.renderSkeleton({
      profile, projectName: "dependency-example", displayName: "Dependency Example",
      packageVersions: core.verifiedCapabilityPackageVersions,
    }, context));
    const manifestBytes = rendered.files.find(({ path }) => path === "apps/web/package.json").content;
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    assert.equal(manifest.dependencies.next, "16.4.5");
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, manifest), `${profile}-${candidateVersion}-next-16.4.5-standards-0.3.0`);
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...rendered.project, recipeVersion: retainedVersion }, manifest), undefined);
    for (const [section, key, version] of [
      ["dependencies", "next", "16.3.1"],
      ["devDependencies", "eslint-config-next", "16.3.1"],
      ["devDependencies", "vitest", "4.1.11"],
      ["dependencies", "effect", "4.0.0-rc.111"],
    ]) {
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, {
        ...manifest, [section]: { ...manifest[section], [key]: version },
      }), undefined);
    }
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...rendered.project, recipeVersion: "unknown" }, manifest), undefined);
    const lockPath = resolve(packageRoot, `lockfiles/web-recipe-${profile}-${candidateVersion}-next-16.4.5/pnpm-lock.standards-0.3.0.yaml`);
    const lockBytes = await readFile(lockPath);
    const lock = parseYaml(lockBytes.toString("utf8"));
    const workspace = parseYaml(new TextDecoder().decode(rendered.files.find(({ path }) => path === "pnpm-workspace.yaml").content));
    assert.deepEqual(lock.overrides, workspace.overrides);
    for (const patched of ["next@16.4.5", "fast-uri@3.1.9", "brace-expansion@1.1.21", "glob@14.0.6", "cross-spawn@7.1.1", "minimatch@11.0.8", "minimatch@3.1.5", "@isaacs/nonrecursive-glob-match@1.1.0", "terser@5.51.3", "ws@8.23.0", "brace-expansion@5.0.12", "body-parser@2.4.0", "undici@6.29.1", "undici@7.30.1", "undici@8.12.2", "zod@4.6.7", "qs@6.16.1", "content-type@2.1.0"]) assert.ok(lock.packages[patched]);
    for (const vulnerable of ["glob@14.0.3", "cross-spawn@7.0.6", "cross-spawn@7.1.0", "minimatch@11.0.4", "minimatch@11.0.5", "@isaacs/nonrecursive-glob-match@1.0.3", "terser@5.36.0", "terser@5.49.2", "ws@8.21.0", "next@16.3.3", "fast-uri@3.1.6", "fast-uri@3.1.7", "brace-expansion@1.1.18", "brace-expansion@2.1.4", "brace-expansion@5.0.9", "undici@7.29.0", "undici@8.10.0", "fast-uri@3.1.8", "body-parser@2.3.0", "undici@6.29.0", "undici@7.29.1", "undici@8.10.2", "zod@4.4.3", "zod@4.6.5", "zod@4.6.6", "qs@6.16.0", "content-type@2.0.0", "content-type@2.0.2"]) assert.equal(lock.packages[vulnerable], undefined);
    await withTestRoot(async root => {
      await mkdir(join(root, "apps/web"), { recursive: true });
      await writeFile(join(root, "apps/web/package.json"), manifestBytes);
      assertSuccess(await verifierModule.prepareLockfile(root, rendered.project));
      assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), lockBytes);
    });
  }
});

test("default generation preserves state-last verification and supports exact read-only inspection", async () => {
  for (const profile of ["portfolio", "site"]) {
    await withTestRoot(async (owner) => {
      const verifier = createFakeVerifier();
      const result = assertSuccess(await core.generateProject({
        request: { profile, projectName: "target-example", displayName: "Target Example", multilingual: true },
        destination: join(owner, profile), verifier: verifier.verifier,
      }));
      assert.equal(result.state.schemaVersion, "2.0.0");
      assert.equal(result.state.projectSchemaVersion, "2.0.0");
      assert.deepEqual(result.state.origin, { profile, recipeVersion: profile === "portfolio" ? "0.12.0" : "0.13.0" });
      assert.equal(JSON.parse(await readFile(join(result.destination, "apps/web/package.json"), "utf8")).dependencies.next, "16.5.2");
      assert.equal(result.state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, core.fingerprintJsonValue("16.5.2"));
      assert.deepEqual(result.state.lastSuccessfulVerification.checks, completeChecks);
      assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
      const reader = core.createFileSystemRepositoryReader(result.destination);
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader));
      const inference = await core.inferRepository({ reader, catalog: snapshot.catalog });
      assert.equal(inference.state.kind, "valid");
      assert.ok(inference.capabilities.every(({ category }) => category === "confirmed"));
      assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles }), { healthy: true, diagnostics: [] });
      assert.equal((await core.inferRepository({ reader, catalog: snapshot.catalog })).state.kind, "valid");
    });
  }
});

test("application environment jobs state reconstructs its exact installed deployment context", async () => {
  for (const [profile, persistence, lockfileVersion] of [
    ["portfolio", false, "portfolio-0.11.7-foundation-next-16.5.2-standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3"],
    ["app", false, "app-0.3.0-next-16.5.2-standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3"],
    ["app", true, "app-0.2.7-persistence-next-16.5.2-standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3"],
  ]) {
    await withTestRoot(async owner => {
      const checks = persistence
        ? [...generatedChecks.slice(0, 3), "cloudflare-types", ...generatedChecks.slice(3), "worker-integration", "binding-integration"]
        : [...generatedChecks, "worker-integration"];
      const expectedLock = await readFile(recipeLockfiles.createRecipeLockfileUrl(lockfileVersion));
      const context = core.createApplicationEnvironmentRenderingContext(persistence, false, true);
      const request = {
        profile, projectName: `jobs-${profile}`, displayName: `Jobs ${profile}`, backgroundJobDelivery: true,
        ...(persistence ? { applicationPersistence: true } : {}),
      };
      const generate = async (name, contextInput = {}) => {
        const verifier = createFakeVerifier({
          prepare: verifierModule.prepareLockfile,
          async verify(root) {
            assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), expectedLock);
            return { ok: true, value: { checks } };
          },
        });
        const result = assertSuccess(await core.generateProject({
          request, destination: join(owner, name), verifier: verifier.verifier, ...contextInput,
        }));
        assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
        return result;
      };
      const result = await generate("explicit", { renderingContext: context });
      assert.deepEqual(result.state.origin, { profile, recipeVersion: profile === "portfolio" ? "0.12.0" : "0.3.0" });
      if (profile === "portfolio" || persistence) {
        const implicit = await generate("implicit");
        assert.deepEqual(implicit.state, result.state);
        assert.deepEqual(await snapshotFileBytes(implicit.destination), await snapshotFileBytes(result.destination));
      }
      const reader = core.createFileSystemRepositoryReader(result.destination);
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, core.createApplicationEnvironmentRenderingContext()));
      assert.deepEqual(snapshot.renderingContext, withCurrentDependencyPolicy(core.createApplicationEnvironmentRenderingContext(persistence, true, true)));
      assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
      const retiredVersions = [
        ["background-job-delivery", "0.2.0"],
        ["deployment-cloudflare", persistence ? "0.10.0" : "0.9.0"],
        ...(profile === "app" ? [["site-routing", "0.4.0"]] : []),
      ];
      for (const [identifier, version] of retiredVersions) {
        const mixed = { ...result.state, installedCapabilities: result.state.installedCapabilities.map(capability => capability.identifier === identifier ? { ...capability, version } : capability) };
        assert.equal(core.parseStateJson(JSON.stringify(mixed), "2.0.0").ok, false);
      }
    });
  }
});

test("environment analytics generation verifies and infers the selected candidate on every profile", async () => {
  const context = core.createApplicationEnvironmentRenderingContext();
  const analytics = { consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: true }, operationalIntegrations: {} };
  for (const profile of ["portfolio", "site", "app"]) {
    await withTestRoot(async owner => {
      const checks = profile === "app" ? [...generatedChecks, "worker-integration"] : generatedChecks;
      const verifier = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
      const result = assertSuccess(await core.generateProject({
        request: { profile, projectName: "analytics-environment", displayName: "Analytics Environment", analytics },
        destination: join(owner, profile), verifier: verifier.verifier, renderingContext: context,
      }));
      assert.equal(result.state.installedCapabilities.find(({ identifier }) => identifier === "analytics")?.version, "0.2.0");
      const reader = core.createFileSystemRepositoryReader(result.destination);
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, context));
      const project = assertSuccess(core.parseProjectYaml(await readFile(join(result.destination, ".egeria/project.yaml"), "utf8"), "2.0.0"));
      assert.deepEqual(project.capabilitySettings.analytics, analytics);
      assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
      assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
    });
  }
});

test("application environment generation rejects invalid contexts before destination or verifier access", async (context) => {
  const candidate = core.createApplicationEnvironmentRenderingContext();
  const jobs = core.createApplicationEnvironmentRenderingContext(false, false, true);
  for (const [name, renderingContext, selection = {}] of [
    ["null", null],
    ["a current legacy policy on released Standards", { ...candidate, retainDependencyPolicy: currentLegacyDependencyPolicy }],
    ["preceding Next marker with retained deployment descriptor", { ...candidate, retainDependencyPolicy: currentNextDependencyPolicy }],
    ["fresh marker with retained deployment descriptor", { ...candidate, retainDependencyPolicy: currentParse5DependencyPolicy }],
    ["renewed deployment descriptor without fresh marker", { ...candidate, catalogSnapshot: withCurrentDependencyPolicy(candidate).catalogSnapshot }],
    ["undefined", undefined],
    ["empty", {}],
    ["wrong schema", { ...candidate, projectSchemaVersion: "1.0.0" }],
    ["mixed catalog", { ...candidate, catalogSnapshot: { ...candidate.catalogSnapshot, schemaVersion: "retired" } }],
    ["malformed profiles", { ...candidate, profiles: undefined }],
    ["invalid dependency policy", { ...candidate, retainDependencyPolicy: false }],
    ["unknown jobs descriptor", { ...jobs, catalogSnapshot: { ...jobs.catalogSnapshot, backgroundJobDelivery: "unsupported" } }, { backgroundJobDelivery: true }],
  ]) {
    await context.test(name, async () => {
      let destinationReads = 0;
      let verifierReads = 0;
      const result = await core.generateProject({
        request: { profile: "portfolio", projectName: "target-example", displayName: "Target Example", ...selection },
        renderingContext,
        get destination() { destinationReads += 1; return ""; },
        get verifier() { verifierReads += 1; throw new Error("unexpected verifier access"); },
      });
      assert.equal(result.ok, false);
      assert.equal(result.issues[0].code, "APPLICATION_ENVIRONMENT_CONTEXT_INVALID");
      assert.equal(destinationReads, 0);
      assert.equal(verifierReads, 0);
    });
  }
});

test("environment contact generation preserves exact installed state for every profile and locale", async () => {
  const context = core.createApplicationEnvironmentRenderingContext();
  for (const profile of ["portfolio", "site", "app"]) {
    for (const multilingual of [false, true]) {
      await withTestRoot(async owner => {
        const checks = profile === "app" ? [...generatedChecks, "worker-integration"] : generatedChecks;
        const verifier = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
        const result = assertSuccess(await core.generateProject({
          request: { profile, projectName: "contact-environment", displayName: "Contact Environment", contactFormWeb3Forms: true, ...(multilingual ? { multilingual: true } : {}) },
          destination: join(owner, profile), verifier: verifier.verifier, renderingContext: context,
        }));
        assert.equal(result.state.schemaVersion, "2.0.0");
        assert.equal(result.state.installedCapabilities.find(value => value.identifier === "contact-form-web3forms").version, "0.2.0");
        assert.deepEqual(result.state.lastSuccessfulVerification.checks, ["contracts", "pre-state-inference", ...checks, "post-state-inference"]);
        assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
        const reader = core.createFileSystemRepositoryReader(result.destination);
        const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, context));
        const project = assertSuccess(core.parseProjectYaml((await reader.readText(".egeria/project.yaml")).content, "2.0.0"));
        assert.equal(project.capabilitySettings["contact-form-web3forms"], undefined);
        assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
      });
    }
  }
});

test("application environment generation rejects malformed and mismatched selections before destination inspection", async () => {
  await withTestRoot(async (owner) => {
    const before = await snapshotFileBytes(owner);
    for (const selection of [

      { applicationPersistence: true }, { backgroundJobDelivery: true },
      { transactionalEmailResend: { apiKey: "secret-sentinel" } },
      { contactFormWeb3Forms: { accessKey: "secret-sentinel" } },
      { analytics: { consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: { measurementId: "secret-sentinel" } }, operationalIntegrations: {} } },
      { bookingCalendly: { mode: "link", url: "https://secret-sentinel.test" } },
    ]) {
      const verifier = createFakeVerifier();
      const result = await core.generateProject({
        request: { profile: "portfolio", projectName: "target-example", displayName: "Target Example", ...selection },
        destination: "\0invalid", verifier: verifier.verifier,
        renderingContext: core.createApplicationEnvironmentRenderingContext(),
      });
      assert.equal(result.ok, false);
      const malformed = JSON.stringify(selection).includes("secret-sentinel");
      assert.equal(result.issues[0].code, malformed ? "PROJECT_GENERATION_REQUEST_INVALID" : "APPLICATION_ENVIRONMENT_CONTEXT_INVALID");
      assert.equal(JSON.stringify(result).includes("secret-sentinel"), false);
      assert.deepEqual(verifier.calls, []);
    }
    assert.deepEqual(await snapshotFileBytes(owner), before);
  });
});

for (const [profile, expectedLock] of [
  ["portfolio", "portfolio-0.11.7-foundation-next-16.4.5-standards-0.3.0"],
  ["site", "app-0.2.7-next-16.4.5-standards-0.3.0"],
]) {
  test(`environment ${profile} email foundation prepares the matching security lock`, async () => {
    for (const transactionalEmailResend of [true, false]) {
      const request = {
        profile, projectName: "email-security", displayName: "Email Security",
        packageVersions: core.verifiedCapabilityPackageVersions, transactionalEmailResend,
      };
      const rendered = assertSuccess(await core.renderSkeleton(request, core.createApplicationEnvironmentRenderingContext(false, true)));
      const publicRendered = assertSuccess(await core.renderSkeleton(request, createGenerationRenderingContext(false, true)));
      const bytes = await readFile(recipeLockfiles.createRecipeLockfileUrl(expectedLock));
      const lock = parseYaml(bytes.toString("utf8"));
      for (const [importer, path] of [[".", "package.json"], ["apps/web", "apps/web/package.json"]]) {
        const manifest = JSON.parse(new TextDecoder().decode(rendered.files.find(file => file.path === path).content));
        const publicManifest = JSON.parse(new TextDecoder().decode(publicRendered.files.find(file => file.path === path).content));
        assert.deepEqual(manifest, path === "apps/web/package.json" ? {
          ...publicManifest,
          scripts: {
            ...publicManifest.scripts,
            "check:environment": "node scripts/check-application-environment.mjs --local",
            "check:environment:deployment": "node scripts/check-application-environment.mjs --deployment",
            "check:prepared-artifact": "node --experimental-strip-types scripts/check-prepared-artifact.mjs",
            "test:deployment-contracts": "node --experimental-strip-types --test tests/scripts/prepared-artifact.test.mjs tests/scripts/deployment-protection.test.mjs",
            "test:transport": "playwright test --config playwright.transport.config.ts",
          },
        } : publicManifest);
        for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
          assert.deepEqual(Object.fromEntries(Object.entries(lock.importers[importer][section] ?? {}).map(([name, value]) => [name, value.specifier])), manifest[section] ?? {});
        }
      }
      const workspace = parseYaml(new TextDecoder().decode(rendered.files.find(({ path }) => path === "pnpm-workspace.yaml").content));
      const publicWorkspace = parseYaml(new TextDecoder().decode(publicRendered.files.find(({ path }) => path === "pnpm-workspace.yaml").content));
      assert.deepEqual(workspace, publicWorkspace);
      assert.deepEqual(lock.overrides, workspace.overrides);
      const manifestBytes = rendered.files.find(({ path }) => path === "apps/web/package.json").content;
      const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
      assert.equal(rendered.project.recipeVersion, profile === "portfolio" ? "0.12.0" : "0.13.0");
      assert.equal(rendered.project.selectedCapabilities.includes("transactional-email-resend"), transactionalEmailResend);
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, manifest), expectedLock);
      for (const [section, key] of [["dependencies", "next"], ["dependencies", "effect"], ["devDependencies", "eslint-config-next"], ["devDependencies", "vitest"]]) {
        for (const version of ["latest", "0.1.0"]) {
          assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, [section]: { ...manifest[section], [key]: version } }), undefined);
        }
      }
      for (const next of ["16.3.3", "16.3.6"]) {
        assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, dependencies: { ...manifest.dependencies, next } }), undefined);
      }
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...rendered.project, recipeVersion: "unknown" }, manifest), undefined);
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, dependencies: { ...manifest.dependencies, "drizzle-orm": "0.45.2" }, devDependencies: { ...manifest.devDependencies, "drizzle-kit": "0.31.10", "@cloudflare/workers-types": "5.20260730.1" } }), undefined);
      await withTestRoot(async root => {
        await mkdir(join(root, "apps/web"), { recursive: true });
        await writeFile(join(root, "apps/web/package.json"), manifestBytes);
        assertSuccess(await verifierModule.prepareLockfile(root, rendered.project));
        assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), bytes);
      });
    }
  });
}

test("new projects use current dependencies while preserving other installed rendering choices", async () => {
  const { localizedNavigationPaths, readArchivedGeneratedFixture, withPriorLocalizedNavigation } =
    await import("../../../tests/helpers/installed-fixture-ancestor.mjs");
  const archived = await readArchivedGeneratedFixture("site-multilingual");
  const controls = [".egeria/project.yaml", ".egeria/state.json", "apps/web/package.json"];
  const fixtureRoot = new URL("../../../fixtures/generated/site-multilingual-0.13.0-next-16.5.2-multilingual-0.1.1/", import.meta.url);
  const freshFiles = new Map(await Promise.all([...controls, ...localizedNavigationPaths].map(async path =>
    [path, await readFile(new URL(path, fixtureRoot))])));
  const earlier = await withPriorLocalizedNavigation(freshFiles);
  async function installedContext(files) {
    const reader = core.createInMemoryRepositoryReader(Object.fromEntries(
      controls.map(path => [path, new TextDecoder().decode(files.get(path))]),
    ));
    return assertSuccess(await core.readVerifiedProjectSnapshot(reader)).renderingContext;
  }
  const historical = await installedContext(archived);
  const prior = await installedContext(earlier);
  assert.equal(historical.retainDependencyPolicy, true);
  assert.equal(historical.retainPublicContentRouting, true);
  assert.equal(prior.retainDuplicateLocalizedNavigation, true);
  const originalContexts = structuredClone([historical, prior]);
  const routing = "apps/web/src/routing/routing-content-schema.ts";
  const paths = ["pnpm-workspace.yaml", "pnpm-lock.yaml", "patches/glob-unbundled-entries.patch", routing];
  const current = new Map([
    ["pnpm-workspace.yaml", "sha256:487c22b6dd7da341f2c5c78938e80af06200cd21c747c7863adb2da2729c7bc4"],
    ["pnpm-lock.yaml", "sha256:a90efb466180d4832e2e4805372cb392355caa3f6183797a0fe77ca4436e13f1"],
    ...await Promise.all(["patches/glob-unbundled-entries.patch", routing].map(async path =>
      [path, core.fingerprintFileContent(await readFile(new URL(path, fixtureRoot)))],
    )),
  ]);
  const retainedRouting = core.fingerprintFileContent(archived.get(routing));
  assert.notEqual(retainedRouting, current.get(routing));
  const request = { profile: "site", projectName: "site-dependencies", displayName: "Site Dependencies", multilingual: true };

  for (const [files, context] of [[freshFiles, undefined], [archived, historical], [earlier, prior]]) {
    await withTestRoot(async owner => {
      const destination = join(owner, "project");
      const generated = assertSuccess(await core.generateProject({
        request,
        destination, ...(context === undefined ? {} : { renderingContext: context }),
        verifier: { ...createFakeVerifier().verifier, prepareLockfile: verifierModule.prepareLockfile },
      }));
      for (const path of paths) {
        const expected = path === routing && context === historical ? retainedRouting :
          path === "pnpm-lock.yaml" && context === historical ? "sha256:cd9ce5396cdc5e8a8c11866da7f14f9721d0ea78943a3c175b21115c5a4264c2" : current.get(path);
        assert.equal(core.fingerprintFileContent(await readFile(join(destination, path))), expected, path);
        assert.equal(generated.state.managedSurfaces.find(surface => surface.path === path).fingerprint, expected, path);
      }
      const manifest = JSON.parse(await readFile(join(destination, "apps/web/package.json"), "utf8"));
      assert.equal(manifest.dependencies["@opennextjs/cloudflare"], "1.20.20");
      assert.equal(generated.state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version,
        context === historical ? "0.9.1" : "0.13.1");
      for (const path of localizedNavigationPaths) {
        const expected = core.fingerprintFileContent(files.get(path));
        assert.equal(core.fingerprintFileContent(await readFile(join(destination, path))), expected, path);
        assert.equal(generated.state.managedSurfaces.find(surface => surface.path === path).fingerprint, expected, path);
      }
    });
  }
  assert.deepEqual([historical, prior], originalContexts);
  await withTestRoot(async owner => {
    const destination = join(owner, "project");
    let verifierCalls = 0;
    const unexpected = async () => { verifierCalls++; throw new Error("invalid context reached preparation"); };
    const refused = await core.generateProject({
      request, destination, renderingContext: { ...prior, retainPublicContentRouting: true },
      verifier: { prepareLockfile: unexpected, verifyInIsolatedCopy: unexpected },
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.issues[0].code, "APPLICATION_ENVIRONMENT_CONTEXT_INVALID");
    assert.equal(verifierCalls, 0);
    await assert.rejects(lstat(destination), { code: "ENOENT" });
  });
});

test("new projects use renewed dependencies for all supported deployment structures and Standards cohorts", async () => {
  for (const [persistence, jobs, view, previous, renewed] of [
    [false, false, true, "0.9.0", "0.9.1"],
    [true, false, true, "0.10.0", "0.10.1"],
    [false, true, true, "0.11.0", "0.11.1"],
    [true, true, true, "0.12.0", "0.12.1"],
    [false, false, false, "0.13.0", "0.13.1"],
    [true, false, false, "0.14.0", "0.14.1"],
    [false, true, "public-build", "0.15.0", "0.15.1"],
    [true, true, "public-build", "0.16.0", "0.16.1"],
    [false, true, false, "0.17.0", "0.17.1"],
    [true, true, false, "0.18.0", "0.18.1"],
  ]) {
    for (const standards of view === false ? ["legacy", "released"] : ["legacy"]) {
      const context = withStandardsView(createGenerationRenderingContext(persistence, false, jobs, undefined, view), standards);
      const originalContext = structuredClone(context);
      assert.equal(context.catalogSnapshot.deploymentCloudflare, previous);
      await withTestRoot(async owner => {
        const destination = join(owner, "project");
        const result = assertSuccess(await core.generateProject({
          request: { profile: "app", projectName: "deployment-cohort", displayName: "Deployment cohort",
            ...(persistence ? { applicationPersistence: true } : {}), ...(jobs ? { backgroundJobDelivery: true } : {}) },
          destination, renderingContext: context,
          verifier: {
            prepareLockfile: verifierModule.prepareLockfile,
            async verifyInIsolatedCopy(root) {
              assert.equal(await exists(join(root, ".egeria/state.json")), false);
              assert.equal(await exists(join(root, ".egeria/migrations.jsonl")), false);
              return { ok: true, value: { checks: persistence ? core.persistenceGenerationVerificationChecks : core.appGenerationVerificationChecks } };
            },
          },
        }));
        const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(destination)));
        const manifest = JSON.parse(await readFile(join(destination, "apps/web/package.json"), "utf8"));
        assert.equal(manifest.dependencies.next, "16.5.2");
        assert.equal(manifest.dependencies["@opennextjs/cloudflare"], "1.20.20");
        assert.equal(manifest.devDependencies["@egeria-systems/standards"], standards === "legacy" ? "0.1.0" : "0.3.0");
        const installedLock = parseYaml(await readFile(join(destination, "pnpm-lock.yaml"), "utf8"));
        assert.deepEqual(Object.keys(installedLock.packages).filter(name => name.startsWith("minimatch@11.")), ["minimatch@11.0.25"]);
        assert.ok(installedLock.packages["minimatch@3.1.5"]);
        assert.equal(snapshot.renderingContext.retainDependencyPolicy, currentGlobDependencyPolicy);
        assert.equal(snapshot.renderingContext.catalogSnapshot.deploymentCloudflare, renewed);
        assert.equal(snapshot.renderingContext.catalogSnapshot.backgroundJobDelivery, context.catalogSnapshot.backgroundJobDelivery);
        const expectedLock = recipeLockfiles.installedRecipeLockfileVersion(result.state);
        assert.ok(expectedLock?.endsWith(standards === "legacy" ? "-standards-0.1.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3" : "-standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3"));
        assert.deepEqual(await readFile(join(destination, "pnpm-lock.yaml")), await readFile(recipeLockfiles.createRecipeLockfileUrl(expectedLock)));
      });
      assert.deepEqual(context, originalContext);
    }
  }
});

test("preparation checks the installed workspace and lock before writing a seed", async () => {
  const { readArchivedGeneratedFixture } = await import("../../../tests/helpers/installed-fixture-ancestor.mjs");
  const archived = await readArchivedGeneratedFixture("site");
  const freshRoot = new URL("../../../fixtures/generated/site-0.13.0-next-16.5.2/", import.meta.url);
  const workspace = "pnpm-workspace.yaml";
  const statePath = ".egeria/state.json";
  const manifestPath = "apps/web/package.json";
  const committed = new Map(await Promise.all([workspace, statePath, manifestPath, "pnpm-lock.yaml"].map(async path => [path, await readFile(new URL(path, freshRoot))])));
  const context = withCurrentDependencyPolicy(createGenerationRenderingContext());
  async function controls(policy, seed, expectedWorkspace, expectedLock) {
    const rendered = assertSuccess(await core.renderSkeleton({ profile: "site", projectName: "dependency-controls", displayName: "Dependency Controls", packageVersions: core.verifiedCapabilityPackageVersions }, {
      ...context, retainDependencyPolicy: policy,
    }));
    const policyBytes = rendered.files.find(file => file.path === workspace).content;
    const lockBytes = await readFile(new URL(`../lockfiles/web-recipe-site-0.13.0-next-16.5.2/${seed}`, import.meta.url));
    assert.equal(core.fingerprintFileContent(policyBytes), expectedWorkspace);
    assert.equal(core.fingerprintFileContent(lockBytes), expectedLock);
    const state = JSON.parse(committed.get(statePath).toString());
    state.managedSurfaces = state.managedSurfaces.map(surface => surface.path === workspace
      ? { ...surface, fingerprint: expectedWorkspace } : surface.path === "pnpm-lock.yaml"
        ? { ...surface, fingerprint: expectedLock } : surface);
    return new Map([...committed, [workspace, policyBytes], ["pnpm-lock.yaml", lockBytes], [statePath, Buffer.from(core.serializeStateJson(state))]]);
  }
  const prior = await controls(currentNextDependencyPolicy, "pnpm-lock.standards-0.3.0.yaml",
    "sha256:fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd", "sha256:0e1dd754eedc8e8dc9a64bfbf706397e3d8192a6a648f1c071595d88b1f661f1");
  const retained = await controls(currentParse5DependencyPolicy, "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.10.yaml",
    "sha256:3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c", "sha256:587695087c76888c8a7f8b0ab37acae54cc2672035cb293305301c580f591885");
  const preceding = await controls(currentMinimatchDependencyPolicy, "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml",
    "sha256:f41268e4afce898ce19d86cb5cdbf1179541f37da50748d749c2e42ef7356b20", "sha256:72f1eb7dccd0c6a72405797154a78b3af9d2e5d7f83f9204ea68da07fa120fc0");
  const fresh = await controls(currentGlobDependencyPolicy, "pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml",
    "sha256:487c22b6dd7da341f2c5c78938e80af06200cd21c747c7863adb2da2729c7bc4", "sha256:a90efb466180d4832e2e4805372cb392355caa3f6183797a0fe77ca4436e13f1");
  const identity = { originProfile: "site", recipeVersion: "0.13.0" };
  for (const [source, other] of [[archived, fresh], [fresh, archived], [prior, fresh], [fresh, prior], [retained, fresh], [fresh, retained], [preceding, fresh], [fresh, preceding]]) {
    const differsInNext = source === archived || other === archived;
    const state = JSON.parse(Buffer.from(source.get(statePath)).toString());
    const wrongNext = { ...state, managedSurfaces: state.managedSurfaces.map(surface => surface.identifier === "builder-web-package-next"
      ? { ...surface, fingerprint: core.fingerprintJsonValue(JSON.parse(Buffer.from(other.get(manifestPath)).toString()).dependencies.next) } : surface) };
    const wrongAdapter = { ...state, managedSurfaces: state.managedSurfaces.map(surface => surface.identifier === "deployment-cloudflare-package"
      ? { ...surface, fingerprint: core.fingerprintJsonValue(JSON.parse(Buffer.from(other.get(manifestPath)).toString()).dependencies["@opennextjs/cloudflare"]) } : surface) };
    const wrongDeployment = { ...state, installedCapabilities: state.installedCapabilities.map(capability => capability.identifier === "deployment-cloudflare"
      ? { ...capability, version: source === fresh ? "0.13.0" : "0.9.1" } : capability) };
    const wrongLock = { ...state, managedSurfaces: state.managedSurfaces.map(surface => surface.path === "pnpm-lock.yaml"
      ? { ...surface, fingerprint: core.fingerprintFileContent(other.get("pnpm-lock.yaml")) } : surface) };
    for (const [policy, controls, eligible, manifest = source.get(manifestPath)] of [
      [source.get(workspace), state, true], [other.get(workspace), state, false], [source.get(workspace), wrongLock, false],
      ...(differsInNext ? [[source.get(workspace), wrongNext, false], [source.get(workspace), wrongAdapter, false],
        [source.get(workspace), wrongDeployment, false], [source.get(workspace), state, false, other.get(manifestPath)]] : []),
      [Buffer.from("unknown workspace"), state, false], [undefined, state, false],
    ]) {
      await withTestRoot(async root => {
        await mkdir(join(root, ".egeria"));
        await mkdir(join(root, "apps/web"), { recursive: true });
        await writeFile(join(root, manifestPath), manifest);
        await writeFile(join(root, statePath), JSON.stringify(controls));
        if (policy !== undefined) await writeFile(join(root, workspace), policy);
        if (eligible) {
          assertSuccess(await verifierModule.prepareLockfile(root, identity));
          assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), Buffer.from(source.get("pnpm-lock.yaml")));
        } else {
          let writes = 0;
          const result = await verifierModule.prepareLockfile(root, identity, async () => { writes++; return { ok: true }; });
          assert.equal(result.issues[0].code, "LOCKFILE_PREPARATION_FAILED");
          assert.equal(writes, 0);
          assert.equal(await exists(join(root, "pnpm-lock.yaml")), false);
        }
      });
    }
  }
});

test("retired Next lock graphs refuse exact installed manifests and keys", () => {
  for (const [originProfile, recipeVersion, key, eslint, foundation, persistence] of [
    ["portfolio", "0.12.0", "portfolio-0.12.0", "16.3.0", false, false],
    ["portfolio", "0.12.0", "portfolio-0.11.7-foundation", "16.3.0", true, false],
    ["site", "0.13.0", "site-0.13.0", "16.3.3", false, false],
    ["site", "0.13.0", "app-0.2.7", "16.3.3", true, false],
    ["app", "0.3.0", "app-0.3.0", "16.3.3", true, false],
    ["app", "0.3.0", "app-0.2.7-persistence", "16.3.3", true, true],
  ]) {
    const manifest = {
      dependencies: {
        next: "16.4.1",
        ...(foundation ? { effect: "4.0.0-rc.112" } : {}),
        ...(persistence ? { "drizzle-orm": "0.45.2" } : {}),
      },
      devDependencies: {
        "eslint-config-next": eslint,
        vitest: "5.0.3",
        ...(persistence ? { "drizzle-kit": "0.31.10", "@cloudflare/workers-types": "5.20261006.1" } : {}),
      },
    };
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile, recipeVersion }, manifest), undefined, key);
    assert.throws(() => recipeLockfiles.createRecipeLockfileUrl(key), /recipe-lockfile-version-unsupported/u);
  }
});

test("app lockfile selection requires exact profile, recipe, Next, ESLint, and Effect", async () => {
  const identity = { originProfile: "app", recipeVersion: "0.3.0" };
  const manifest = {
    dependencies: { next: "16.4.5", "@opennextjs/cloudflare": "1.20.12", effect: "4.0.0-rc.112" },
    devDependencies: { "@egeria-systems/standards": "0.3.0", "eslint-config-next": "16.3.3", vitest: "5.0.3" },
    scripts: { typecheck: "next typegen && tsc --noEmit && node scripts/check-application-boundaries.mjs" },
  };
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, manifest), "app-0.3.0-next-16.4.5-standards-0.3.0");
  for (const changed of [
    { ...identity, originProfile: "site" },
    { ...identity, recipeVersion: "0.2.0" },
  ]) assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(changed, manifest), undefined);
  for (const version of [undefined, "^4.0.0-rc.112", "4.0.0-rc.111"]) {
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, {
      ...manifest, dependencies: { ...manifest.dependencies, effect: version },
    }), undefined);
  }
  for (const section of ["dependencies", "devDependencies"]) {
    const key = section === "dependencies" ? "next" : "eslint-config-next";
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, {
      ...manifest, [section]: { ...manifest[section], [key]: "16.3.0" },
    }), undefined);
  }
  assert.equal(new URL(recipeLockfiles.createRecipeLockfileUrl("app-0.3.0-next-16.4.5-standards-0.3.0")).pathname,
    resolve(packageRoot, "lockfiles/web-recipe-app-0.3.0-next-16.4.5/pnpm-lock.standards-0.3.0.yaml"));
});

test("Worker integration verifier records execution only for the exact owned script", async () => {
  for (const scenario of ["absent", "present", "invalid", "failed"]) {
    await withTestRoot(async (owner) => {
      const fake = await createFakePnpmExecutable(owner);
      const source = await createVerifierSource(owner);
      const manifestPath = join(source, "apps/web/package.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      manifest.scripts ??= {};
      if (scenario !== "absent") manifest.scripts["test:integration:cloudflare"] =
        scenario === "invalid" ? "echo skipped" : "vitest run --config vitest.cloudflare.config.ts";
      await writeFile(manifestPath, JSON.stringify(manifest));
      const command = "--dir apps/web run --if-present test:integration:cloudflare";
      if (scenario === "failed") await fake.configure({ failureOperation: command });
      const verifier = core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fake.executable });
      const before = await snapshotFileBytes(source);
      const result = await verifier.verifyInIsolatedCopy(source);
      assert.deepEqual(await snapshotFileBytes(source), before);
      const calls = await fake.readCalls();
      if (scenario === "invalid") {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "WORKER_INTEGRATION_INVALID");
        assert.deepEqual(calls, []);
      } else {
        const operations = calls.map(call => call.arguments.join(" "));
        const workerIndex = operations.indexOf(command);
        assert.ok(workerIndex > operations.indexOf("--dir apps/web exec opennextjs-cloudflare build --skipNextBuild"));
        assert.equal(operations[workerIndex - 1], `--dir apps/web run check:prepared-artifact record development ${"a".repeat(40)} --local`);
        if (scenario === "failed") {
          assert.equal(calls.at(-1).arguments.join(" "), command);
          assert.equal(result.ok, false);
          assert.equal(result.issues[0].code, "WORKER_INTEGRATION_FAILED");
        } else {
          assert.deepEqual(assertSuccess(result).checks,
            scenario === "present" ? [...generatedChecks, "worker-integration"] : generatedChecks);
        }
      }
    });
  }
});

for (const profile of ["portfolio", "site", "app"]) {
  test(`current public ${profile} verification refuses a substituted prepared-artifact script before commands`, async () => {
    await withTestRoot(async owner => {
      const fake = await createFakePnpmExecutable(owner);
      const source = await createVerifierSource(owner);
      const rendered = assertSuccess(await core.renderSkeleton({
        profile, projectName: "custom-script", displayName: "Custom Script", packageVersions: core.verifiedCapabilityPackageVersions,
      }, createGenerationRenderingContext()));
      const manifest = JSON.parse(new TextDecoder().decode(rendered.files.find(file => file.path === "apps/web/package.json").content));
      manifest.scripts["check:prepared-artifact"] = "node scripts/application-artifact-check.mjs";
      await writeFile(join(source, "apps/web/package.json"), JSON.stringify(manifest));
      await writeFile(join(source, ".egeria/project.yaml"), core.serializeProjectYaml(rendered.project));
      const before = await snapshotFileBytes(source);
      const result = await core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fake.executable }).verifyInIsolatedCopy(source);
      assert.equal(result.ok, false);
      assert.equal(result.issues[0].code, "WORKER_INTEGRATION_INVALID");
      assert.deepEqual(await snapshotFileBytes(source), before);
      assert.deepEqual(await fake.readCalls(), []);
    });
  });
}

test("internal verification requires valid project controls and every exact environment script", async t => {
  for (const scenario of ["valid", "missing-prepared-script", "modified-script", "missing-project", "malformed-project", "mixed-schema", "mixed-recipe"]) {
    await t.test(scenario, async () => withTestRoot(async owner => {
      const fake = await createFakePnpmExecutable(owner);
      const source = await createVerifierSource(owner);
      const rendered = assertSuccess(await core.renderSkeleton({
        profile: "portfolio", projectName: "internal-control", displayName: "Internal Control", packageVersions: core.verifiedCapabilityPackageVersions,
      }, core.createApplicationEnvironmentRenderingContext()));
      const manifest = JSON.parse(new TextDecoder().decode(rendered.files.find(file => file.path === "apps/web/package.json").content));
      if (scenario === "missing-prepared-script") delete manifest.scripts["check:prepared-artifact"];
      if (scenario === "modified-script") manifest.scripts["test:deployment-contracts"] = "echo skipped";
      await writeFile(join(source, "apps/web/package.json"), JSON.stringify(manifest));
      const projectPath = join(source, ".egeria/project.yaml");
      if (scenario === "missing-project") await rm(projectPath);
      else await writeFile(projectPath, scenario === "malformed-project" ? "schemaVersion: [" :
        JSON.stringify({ ...rendered.project, ...(scenario === "mixed-schema" ? { schemaVersion: "1.0.0" } : {}),
          ...(scenario === "mixed-recipe" ? { recipeVersion: "0.11.7" } : {}) }));
      const before = await snapshotFileBytes(source);
      const result = await core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fake.executable }).verifyInIsolatedCopy(source);
      assert.deepEqual(await snapshotFileBytes(source), before);
      const calls = await fake.readCalls();
      if (scenario === "valid") {
        assertSuccess(result);
        assert.equal(calls.some(call => call.arguments.includes("test:deployment-contracts")), true);
        assert.ok(calls.every(call => call.environment.APPLICATION_ENVIRONMENT === "development"));
      } else {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "WORKER_INTEGRATION_INVALID");
        assert.deepEqual(calls, []);
      }
    }));
  }
});

test("app generation requires its complete verification vector before state or destination persistence", async () => {
  for (const checks of [generatedChecks, [...generatedChecks, "worker-integration"]]) {
    await withTestRoot(async (owner) => {
      const fake = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
      const destination = join(owner, "app");
      const result = await core.generateProject({
        request: { profile: "app", projectName: "acme-app", displayName: "Acme App" },
        destination, verifier: fake.verifier,
      });
      if (checks.length === generatedChecks.length) {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "GENERATED_VERIFICATION_INVALID");
        assert.equal(await exists(destination), false);
      } else {
        const generated = assertSuccess(result);
        assert.deepEqual(generated.state.origin, { profile: "app", recipeVersion: "0.3.0" });
        assert.equal(JSON.parse(await readFile(join(destination, "apps/web/package.json"), "utf8")).dependencies.next, "16.5.2");
        assert.equal(generated.state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, core.fingerprintJsonValue("16.5.2"));
        assert.deepEqual(generated.state.lastSuccessfulVerification.checks,
          ["contracts", "pre-state-inference", ...checks, "post-state-inference"]);
        assert.equal((await infer(destination)).state.kind, "valid");
      }
    });
  }
});

test("persistence binding verification refuses missing or substituted commands and records actual command success", async () => {
  for (const scenario of ["present", "missing", "invalid", "failed", "missing-foundation", "typegen-failed", "missing-typegen"]) {
    await withTestRoot(async (owner) => {
      const fake = await createFakePnpmExecutable(owner);
      const source = await createVerifierSource(owner);
      const manifestPath = join(source, "apps/web/package.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      manifest.dependencies["drizzle-orm"] = "0.45.2";
      manifest.devDependencies["drizzle-kit"] = "0.31.10";
      manifest.scripts = { ...manifest.scripts, "test:integration:cloudflare": "vitest run --config vitest.cloudflare.config.ts", "cf-typegen": "wrangler types --env-interface CloudflareEnv --include-runtime=false cloudflare-env.d.ts" };
      if (scenario !== "missing") manifest.scripts["test:integration:bindings"] = scenario === "invalid" ? "echo skipped" : "vitest run --config vitest.bindings.config.ts";
      if (scenario === "missing-foundation") delete manifest.scripts["test:integration:cloudflare"];
      if (scenario === "missing-typegen") delete manifest.scripts["cf-typegen"];
      await writeFile(manifestPath, JSON.stringify(manifest));
      const command = "--dir apps/web run test:integration:bindings";
      if (scenario === "failed") await fake.configure({ failureOperation: command });
      if (scenario === "typegen-failed") await fake.configure({ failureOperation: "--dir apps/web run cf-typegen" });
      const verifier = core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fake.executable });
      const before = await snapshotFileBytes(source);
      const result = await verifier.verifyInIsolatedCopy(source);
      assert.deepEqual(await snapshotFileBytes(source), before);
      const calls = await fake.readCalls();
      if (["missing", "invalid", "missing-foundation", "missing-typegen"].includes(scenario)) {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "BINDING_INTEGRATION_INVALID");
        assert.deepEqual(calls, []);
      } else if (scenario === "typegen-failed") {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "CLOUDFLARE_TYPES_FAILED");
        assert.equal(calls.at(-1).arguments.join(" "), "--dir apps/web run cf-typegen");
        assert.equal(calls.some(({ arguments: values }) => values.join(" ") === "run typecheck"), false);
      } else {
        const operations = calls.map(({ arguments: values }) => values.join(" "));
        assert.ok(operations.indexOf("--dir apps/web run cf-typegen") > operations.indexOf("run lint"));
        assert.ok(operations.indexOf("--dir apps/web run cf-typegen") < operations.indexOf("run typecheck"));
        assert.equal(calls.at(scenario === "failed" ? -1 : -2).arguments.join(" "), command);
        if (scenario === "failed") {
          assert.equal(result.ok, false);
          assert.equal(result.issues[0].code, "BINDING_INTEGRATION_FAILED");
        } else assert.deepEqual(assertSuccess(result).checks, [...generatedChecks.slice(0, 3), "cloudflare-types", ...generatedChecks.slice(3), "worker-integration", "binding-integration"]);
      }
    });
  }
});

test("persistence lock selection requires the exact compatible optional packages", () => {
  const identity = { originProfile: "app", recipeVersion: "0.3.0" };
  const manifest = { dependencies: { next: "16.4.5", "@opennextjs/cloudflare": "1.20.12", effect: "4.0.0-rc.112", "drizzle-orm": "0.45.2" }, devDependencies: { "eslint-config-next": "16.3.3", vitest: "5.0.3", "@egeria-systems/standards": "0.3.0", "drizzle-kit": "0.31.10", "@cloudflare/workers-types": "5.20261006.1" }, scripts: { typecheck: "next typegen && tsc --noEmit && node scripts/check-application-boundaries.mjs" } };
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, manifest), "app-0.2.7-persistence-next-16.4.5-standards-0.3.0");
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...identity, recipeVersion: "0.2.0" }, manifest), undefined);
  for (const [section, key] of [["dependencies", "drizzle-orm"], ["devDependencies", "drizzle-kit"], ["devDependencies", "@cloudflare/workers-types"]]) {
    for (const version of [undefined, "latest", "0.1.0", "5.20260730.1"]) {
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, { ...manifest, [section]: { ...manifest[section], [key]: version } }), undefined);
    }
  }
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...identity, recipeVersion: "0.1.0" }, manifest), undefined);
  assert.equal(recipeLockfiles.createRecipeLockfileUrl("app-0.2.7-persistence-next-16.4.5-standards-0.3.0").pathname, resolve(packageRoot, "lockfiles/web-recipe-app-0.2.7-persistence-next-16.4.5/pnpm-lock.standards-0.3.0.yaml"));
});

test("environment persistence uses current dependency locks and refuses retired cohorts", async () => {
  const rendered = assertSuccess(await core.renderSkeleton({
    profile: "app", projectName: "environment-persistence", displayName: "Environment Persistence",
    applicationPersistence: true, packageVersions: core.verifiedCapabilityPackageVersions,
  }, core.createApplicationEnvironmentRenderingContext(true)));
  const manifestBytes = rendered.files.find(({ path }) => path === "apps/web/package.json").content;
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  const bytes = await readFile(resolve(packageRoot, "lockfiles/web-recipe-app-0.2.7-persistence-next-16.4.5/pnpm-lock.standards-0.3.0.yaml"));
  const lock = parseYaml(bytes.toString("utf8"));
  for (const [importer, path] of [[".", "package.json"], ["apps/web", "apps/web/package.json"]]) {
    const actual = JSON.parse(new TextDecoder().decode(rendered.files.find(file => file.path === path).content));
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      assert.deepEqual(Object.fromEntries(Object.entries(lock.importers[importer][section] ?? {}).map(([name, value]) => [name, value.specifier])), actual[section] ?? {});
    }
  }
  const workspace = parseYaml(new TextDecoder().decode(rendered.files.find(({ path }) => path === "pnpm-workspace.yaml").content));
  assert.deepEqual(lock.overrides, workspace.overrides);
  const patchHashes = Object.fromEntries(Object.entries(workspace.patchedDependencies).map(([name, path]) => {
    const patch = rendered.files.find(file => file.path === path);
    assert.ok(patch, `Rendered patch ${path} exists`);
    return [name, createHash("sha256").update(patch.content).digest("hex")];
  }));
  assert.deepEqual(lock.patchedDependencies, patchHashes);
  assert.equal(rendered.project.recipeVersion, "0.3.0");
  assert.equal(manifest.dependencies.next, "16.4.5");
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, manifest), "app-0.2.7-persistence-next-16.4.5-standards-0.3.0");
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile: "app", recipeVersion: "0.2.2" }, manifest), undefined);
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile: "app", recipeVersion: "0.2.3" }, manifest), undefined);
  assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile: "app", recipeVersion: "0.2.7" }, manifest), undefined);
  for (const [section, key] of [
    ["dependencies", "next"], ["dependencies", "effect"], ["dependencies", "drizzle-orm"],
    ["devDependencies", "eslint-config-next"], ["devDependencies", "vitest"],
    ["devDependencies", "drizzle-kit"], ["devDependencies", "@cloudflare/workers-types"],
  ]) {
    for (const version of [undefined, "latest", "0.1.0"]) {
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, [section]: { ...manifest[section], [key]: version } }), undefined);
    }
  }
  for (const identity of [
    { originProfile: "portfolio", recipeVersion: "0.12.0" },
    { originProfile: "site", recipeVersion: "0.13.0" },
    { originProfile: "app", recipeVersion: "0.2.0" },
    { originProfile: "app", recipeVersion: "0.2.1" },
    { originProfile: "app", recipeVersion: "unknown" },
  ]) assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, manifest), undefined);
  await withTestRoot(async root => {
    await mkdir(join(root, "apps/web"), { recursive: true });
    await writeFile(join(root, "apps/web/package.json"), manifestBytes);
    assertSuccess(await verifierModule.prepareLockfile(root, rendered.project));
    assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), bytes);
  });
});

test("environment persistence generation verifies bindings and derives the installed context from exact controls", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext(true);
  const complete = [...generatedChecks.slice(0, 3), "cloudflare-types", ...generatedChecks.slice(3), "worker-integration", "binding-integration"];
  for (const checks of [complete.filter(check => check !== "binding-integration"), complete.filter(check => check !== "cloudflare-types"), complete]) {
    await withTestRoot(async owner => {
      const verifier = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
      const destination = join(owner, "environment-persistence");
      const result = await core.generateProject({ request: { profile: "app", projectName: "environment-persistence", displayName: "Environment Persistence", applicationPersistence: true }, destination, verifier: verifier.verifier, renderingContext });
      if (checks.length !== complete.length) {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "GENERATED_VERIFICATION_INVALID");
        assert.equal(await exists(destination), false);
        return;
      }
      const generated = assertSuccess(result);
      assert.equal(generated.state.schemaVersion, "2.0.0");
      assert.equal(generated.state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence").version, "0.2.0");
      const reader = core.createFileSystemRepositoryReader(destination);
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, core.createApplicationEnvironmentRenderingContext()));
      assert.deepEqual(snapshot.renderingContext, withCurrentDependencyPolicy(core.createApplicationEnvironmentRenderingContext(true, true)));
      assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
      const projectPath = join(destination, ".egeria/project.yaml");
      const project = assertSuccess(core.parseProjectYaml(await readFile(projectPath, "utf8"), "2.0.0"));
      await writeFile(projectPath, core.serializeProjectYaml({ ...project, selectedCapabilities: project.selectedCapabilities.filter(identifier => identifier !== "application-persistence") }));
      assert.equal((await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(destination), renderingContext)).ok, false);
    });
  }
});

test("environment persistence refuses unsupported profiles and mismatched context before destination or verification effects", async () => {
  for (const [profile, persistence, contextPersistence] of [["site", true, true], ["portfolio", true, true], ["app", true, false], ["app", false, true]]) {
    let destinationReads = 0;
    let verifierReads = 0;
    const result = await core.generateProject({
      request: { profile, projectName: "example", displayName: "Example", ...(persistence ? { applicationPersistence: true } : {}) },
      renderingContext: core.createApplicationEnvironmentRenderingContext(contextPersistence),
      get destination() { destinationReads += 1; throw new Error("unexpected destination access"); },
      get verifier() { verifierReads += 1; throw new Error("unexpected verifier access"); },
    });
    assert.equal(result.ok, false);
    assert.equal(destinationReads, 0);
    assert.equal(verifierReads, 0);
  }
});

test("persistence generation requires binding checks before state or destination persistence", async () => {
  for (const checks of [[...generatedChecks, "worker-integration"], [...generatedChecks, "worker-integration", "binding-integration"], [...generatedChecks.slice(0, 3), "cloudflare-types", ...generatedChecks.slice(3), "worker-integration", "binding-integration"]]) {
    await withTestRoot(async (owner) => {
      const fake = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
      const destination = join(owner, "persistent-app");
      const result = await core.generateProject({ request: { profile: "app", projectName: "persistent-app", displayName: "Persistent app", applicationPersistence: true }, destination, verifier: fake.verifier });
      if (!checks.includes("binding-integration") || !checks.includes("cloudflare-types")) {
        assert.equal(result.ok, false);
        assert.equal(result.issues[0].code, "GENERATED_VERIFICATION_INVALID");
        assert.equal(await exists(destination), false);
      } else {
        const generated = assertSuccess(result);
        assert.deepEqual(generated.state.origin, { profile: "app", recipeVersion: "0.3.0" });
        assert.equal(JSON.parse(await readFile(join(destination, "apps/web/package.json"), "utf8")).dependencies.next, "16.5.2");
        assert.equal(generated.state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, core.fingerprintJsonValue("16.5.2"));
        assert.deepEqual(generated.state.lastSuccessfulVerification.checks, ["contracts", "pre-state-inference", ...checks, "post-state-inference"]);
        assert.equal(generated.state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence").version, "0.2.0");
      }
    });
  }
});
const analyticsSettings = {
  consent: { policy: "explicit-opt-in" },
  providers: {
    cloudflareWebAnalytics: true,
    googleAnalytics4: true,
    microsoftClarity: {
      audience: "not-directed-to-minors",
    },
  },
  operationalIntegrations: {
    googleSearchConsole: true,
    lookerStudio: { connector: "google-analytics-4" },
  },
};
const controlPaths = [
  ".egeria/migrations.jsonl",
  ".egeria/project.yaml",
  ".egeria/state.json",
  "pnpm-lock.yaml",
];

function request(profile = "portfolio") {
  return {
    profile,
    projectName: profile === "portfolio" ? "acme-portfolio" : "acme-site",
    displayName: profile === "portfolio" ? "Acme Portfolio" : "Acme Site",
  };
}

function assertSuccess(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function assertFailure(result, code) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues.map((issue) => issue.code), [code]);
  assert.ok(result.issues.every((issue) => !("input" in issue)));
}

test("retired dependency recipes have no public lockfile selection", () => {
  for (const [originProfile, recipeVersion, next] of [
    ["portfolio", "0.10.0", "16.3.0"], ["portfolio", "0.11.2", "16.4.1"],
    ["site", "0.10.0", "16.3.0"], ["site", "0.11.0", "16.3.3"], ["site", "0.12.2", "16.4.1"],
    ["app", "0.1.0", "16.3.3"], ["app", "0.2.2", "16.4.1"],
  ]) {
    for (const vitest of ["4.1.10", "4.1.11", "5.0.3"]) {
      const manifest = { dependencies: { next, ...(originProfile === "app" ? { effect: "4.0.0-rc.112" } : {}) }, devDependencies: { "eslint-config-next": originProfile === "portfolio" ? "16.3.0" : "16.3.3", vitest } };
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile, recipeVersion }, manifest), undefined);
    }
  }
});

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

test(
  "owned temporary directories are sibling-scoped, identity-bound, private, and safely cleaned up",
  async (context) => {
    const parent = await mkdtemp(join(tmpdir(), "egeria-owned-parent-"));
    context.after(() => rm(parent, { recursive: true, force: true }));

    const created = await sourceTreeSafety.createOwnedTemporaryDirectory(
      parent,
      ".egeria-owned-",
    );
    assert.equal(created.ok, true);

    const identity = created.value;
    const stats = await lstat(identity.path, { bigint: true });
    assert.equal(await realpath(dirname(identity.path)), await realpath(parent));
    assert.match(identity.path, /\/\.egeria-owned-[^/]+$/);
    assert.equal(stats.isSymbolicLink(), false);
    assert.equal(stats.isDirectory(), true);
    assert.equal(stats.dev, identity.device);
    assert.equal(stats.ino, identity.inode);
    assert.equal(Number(stats.mode & 0o777n), 0o700);

    assert.equal(await sourceTreeSafety.cleanupOwnedDirectory(identity), true);
    assert.equal(await exists(identity.path), false);
  },
);

test("source snapshots reject a symbolic-link root", async (context) => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-snapshot-root-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const source = join(parent, "source");
  const linkedSource = join(parent, "linked-source");
  await mkdir(source);
  await writeFile(join(source, "package.json"), "{}\n");
  await symlink(source, linkedSource, "dir");

  assert.equal(
    await sourceTreeSafety.snapshotSourceTree(linkedSource),
    undefined,
  );
});

test("lockfile preparation rejects a byte-identical replacement root", async (context) => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-lockfile-root-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const source = join(parent, "source");
  const originalSource = join(parent, "original-source");
  await mkdir(join(source, "apps/web"), { recursive: true });
  await writeFile(
    join(source, "apps/web/package.json"),
    `${JSON.stringify({
      dependencies: { next: "16.4.5", "@opennextjs/cloudflare": "1.20.12" },
      devDependencies: { "eslint-config-next": "16.3.0", vitest: "5.0.3", "@egeria-systems/standards": "0.3.0" },
      scripts: { typecheck: "next typegen && tsc --noEmit" },
    })}\n`,
  );

  const result = await verifierModule.prepareLockfile(
    source,
    portfolioRecipeIdentity,
    async (lockfilePath, content) => {
      await rename(source, originalSource);
      await cp(originalSource, source, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
      await writeFile(lockfilePath, content, { flag: "wx" });
      return { ok: true };
    },
  );

  assert.deepEqual(result, {
    ok: false,
    issues: [
      {
        code: "LOCKFILE_PREPARATION_FAILED",
        path: [],
        context: { reason: "source-changed" },
      },
    ],
  });
});

test("lockfile-only transition classification preserves inventory and source-change distinctions", () => {
  const packageEntry = { kind: "file", fingerprint: "sha256:package" };
  const directoryEntry = { kind: "directory" };
  const lockfileEntry = { kind: "file", fingerprint: "sha256:lockfile" };
  const unchanged = new Map([
    ["package.json", packageEntry],
    ["src", directoryEntry],
  ]);

  for (const scenario of [
    {
      name: "valid",
      before: unchanged,
      after: new Map([...unchanged, ["pnpm-lock.yaml", lockfileEntry]]),
      expected: "valid",
    },
    {
      name: "pre-existing lockfile",
      before: new Map([...unchanged, ["pnpm-lock.yaml", lockfileEntry]]),
      after: new Map([...unchanged, ["pnpm-lock.yaml", lockfileEntry]]),
      expected: "unexpected-inventory",
    },
    {
      name: "missing lockfile",
      before: unchanged,
      after: unchanged,
      expected: "unexpected-inventory",
    },
    {
      name: "non-file lockfile",
      before: unchanged,
      after: new Map([...unchanged, ["pnpm-lock.yaml", directoryEntry]]),
      expected: "unexpected-inventory",
    },
    {
      name: "extra entry",
      before: unchanged,
      after: new Map([
        ...unchanged,
        ["pnpm-lock.yaml", lockfileEntry],
        ["unexpected", packageEntry],
      ]),
      expected: "unexpected-inventory",
    },
    {
      name: "removed prior entry",
      before: unchanged,
      after: new Map([
        ["package.json", packageEntry],
        ["pnpm-lock.yaml", lockfileEntry],
      ]),
      expected: "source-changed",
    },
    {
      name: "changed prior file",
      before: unchanged,
      after: new Map([
        ["package.json", { kind: "file", fingerprint: "sha256:changed" }],
        ["src", directoryEntry],
        ["pnpm-lock.yaml", lockfileEntry],
      ]),
      expected: "source-changed",
    },
    {
      name: "changed prior kind",
      before: unchanged,
      after: new Map([
        ["package.json", directoryEntry],
        ["src", directoryEntry],
        ["pnpm-lock.yaml", lockfileEntry],
      ]),
      expected: "source-changed",
    },
  ]) {
    assert.equal(
      sourceTreeSafety.classifyLockfileOnlyTransition(
        scenario.before,
        scenario.after,
      ),
      scenario.expected,
      scenario.name,
    );
  }
});

async function listFiles(root) {
  const files = [];

  async function visit(path, relativePath) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const entryPath = join(path, entry.name);
      const entryRelativePath = relativePath
        ? `${relativePath}/${entry.name}`
        : entry.name;

      if (entry.isDirectory()) {
        await visit(entryPath, entryRelativePath);
      } else {
        files.push(entryRelativePath);
      }
    }
  }

  await visit(root, "");
  return files.sort();
}

async function infer(root) {
  const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
  const context = withCurrentDependencyPolicy(createGenerationRenderingContext(
    project.selectedCapabilities.includes("application-persistence"),
    project.selectedCapabilities.includes("app-foundation"),
    project.selectedCapabilities.includes("background-job-delivery"),
  ));
  return core.inferRepository({
    reader: core.createFileSystemRepositoryReader(root),
    catalog: assertSuccess(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, context.catalogSnapshot)),
  });
}

function createFakeVerifier(options = {}) {
  const calls = [];
  const roots = [];
  const preStateInferences = [];

  return {
    calls,
    roots,
    preStateInferences,
    verifier: {
      async prepareLockfile(root, project) {
        calls.push("prepare-lockfile");
        roots.push(root);
        assert.equal(await exists(join(root, ".egeria/state.json")), false);
        assert.equal(await exists(join(root, ".egeria/migrations.jsonl")), false);

        if (options.prepare !== undefined) {
          return options.prepare(root, project);
        }

        await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
        return { ok: true, value: undefined };
      },
      async verifyInIsolatedCopy(root) {
        calls.push("verify-isolated-copy");
        roots.push(root);
        assert.equal(await exists(join(root, ".egeria/state.json")), false);
        assert.equal(await exists(join(root, ".egeria/migrations.jsonl")), false);
        preStateInferences.push(await infer(root));

        if (options.verify !== undefined) {
          return options.verify(root);
        }

        return { ok: true, value: { checks: generatedChecks } };
      },
    },
  };
}

async function withTestRoot(run) {
  const owner = await mkdtemp(join(tmpdir(), "egeria-generation-test-"));

  try {
    await run(owner);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
}

test("generation publishes matching or custom locks and refuses known crossed dependency controls", async () => {
  const request = { profile: "site", projectName: "standards-lock", displayName: "Standards Lock" };
  const renderingContext = withStandardsView(createGenerationRenderingContext(), "legacy");
  const siteLock = new URL("../lockfiles/web-recipe-site-0.13.0-next-16.4.5/", import.meta.url);
  const legacyLock = await readFile(new URL("pnpm-lock.yaml", siteLock));
  const semverLegacyLock = await readFile(new URL("pnpm-lock.standards-0.1.0-semver-6.3.2-7.8.6.yaml", siteLock));
  const semverReleasedLock = await readFile(new URL("pnpm-lock.standards-0.3.0.yaml", siteLock));
  const retainedViteLegacyLock = await readFile(new URL("pnpm-lock.standards-0.1.0-vite-8.2.6.yaml", siteLock));
  const retainedViteReleasedLock = await readFile(new URL("pnpm-lock.standards-0.3.0-vite-8.2.6.yaml", siteLock));
  const nextSiteLock = new URL("../lockfiles/web-recipe-site-0.13.0-next-16.5.2/", import.meta.url);
  const priorLegacyLock = await readFile(new URL("pnpm-lock.standards-0.1.0.yaml", nextSiteLock));
  const priorReleasedLock = await readFile(new URL("pnpm-lock.standards-0.3.0.yaml", nextSiteLock));
  const minimatchLegacyLock = await readFile(new URL("pnpm-lock.standards-0.1.0-parse5-8.1.1-minimatch-11.0.25.yaml", nextSiteLock));
  const minimatchReleasedLock = await readFile(new URL("pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml", nextSiteLock));
  const currentLegacyLock = await readFile(new URL("pnpm-lock.standards-0.1.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml", nextSiteLock));
  const releasedLock = await readFile(new URL("pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml", nextSiteLock));
  for (const [lock, context, expectedPin] of [
    [legacyLock, undefined, undefined],
    [releasedLock, undefined, "0.3.0"],
    [legacyLock, renderingContext, undefined],
    [semverLegacyLock, renderingContext, undefined],
    [semverReleasedLock, undefined, undefined],
    [retainedViteLegacyLock, renderingContext, undefined],
    [retainedViteReleasedLock, undefined, undefined],
    [priorLegacyLock, renderingContext, undefined],
    [priorReleasedLock, undefined, undefined],
    [minimatchLegacyLock, renderingContext, undefined],
    [minimatchReleasedLock, undefined, undefined],
    [currentLegacyLock, undefined, undefined],
    [releasedLock, renderingContext, undefined],
    [currentLegacyLock, renderingContext, "0.1.0"],
    [Buffer.from("lockfileVersion: '9.0'\n"), undefined, "0.3.0"],
    [Buffer.from("lockfileVersion: '9.0'\n"), renderingContext, "0.1.0"],
  ]) {
    await withTestRoot(async owner => {
      const destination = join(owner, "project");
      const { verifier } = createFakeVerifier({
        async prepare(root) {
          await writeFile(join(root, "pnpm-lock.yaml"), lock);
          return { ok: true, value: undefined };
        },
      });
      const generated = await core.generateProject({
        request, destination, verifier, ...(context ? { renderingContext: context } : {}),
      });
      if (expectedPin === undefined) {
        assert.equal(generated.ok, false, "A known crossed dependency pair cannot publish a generated project.");
        assert.deepEqual(generated, { ok: false, issues: [{
          code: "STATE_CONSTRUCTION_FAILED", path: [], context: { reason: "lockfile-controls-mismatch" },
        }] });
        assert.equal(await exists(destination), false);
        return;
      }
      assertSuccess(generated);
      assert.deepEqual(await readFile(join(destination, "pnpm-lock.yaml")), lock);
      const manifest = JSON.parse(await readFile(join(destination, "apps/web/package.json"), "utf8"));
      assert.equal(manifest.devDependencies["@egeria-systems/standards"], expectedPin);
      assertSuccess(await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(destination)));
    });
  }
});

const syntheticEnvironment = {
  ARBITRARY_INHERITED_VALUE: "",
  UV_USE_IO_URING: "synthetic=parent-only",
};

async function createFakePnpmExecutable(owner, { observeEntryEnvironment = false } = {}) {
  const executable = join(owner, "fake-pnpm");
  const controlPath = join(owner, "fake-pnpm-control.json");
  const logPath = join(owner, "fake-pnpm-log.jsonl");
  const readLinuxEntry = observeEntryEnvironment && process.platform === "linux";
  const source = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const control = JSON.parse(readFileSync(${JSON.stringify(controlPath)}, "utf8"));
const arguments_ = process.argv.slice(2);
const operation = arguments_.join(" ");
const entries = ${readLinuxEntry}
  ? readFileSync(0, "utf8").split("\\0").filter(Boolean).map((entry) => {
      const separator = entry.indexOf("=");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    })
  : Object.entries(process.env);
// The verifier uses the fixture owner's spelling even when cwd resolves a temporary-directory alias.
const support = join(${JSON.stringify(owner)}, basename(dirname(process.cwd())), "support");
// Persist every key, but record a value only when it matches that key's fixture expectation.
const expectedEnvironment = {
  pnpm_config_verify_deps_before_run: "error",
  APPLICATION_ENVIRONMENT: "development",
  CI: "true",
  NEXT_TELEMETRY_DISABLED: "1",
  WRANGLER_SEND_METRICS: "false",
  NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
  HOME: join(support, "home"),
  NPM_CONFIG_USERCONFIG: join(support, ".npmrc"),
  VOLTA_HOME: ${JSON.stringify(join(await realpath(owner), ".volta"))},
  VOLTA_FEATURE_PNPM: "1",
  ...${JSON.stringify(syntheticEnvironment)},
};
appendFileSync(
  ${JSON.stringify(logPath)},
  JSON.stringify({
    arguments: arguments_,
    cwd: process.cwd(),
    environment: Object.fromEntries(entries.map(([key, value]) => [
      key, Object.hasOwn(expectedEnvironment, key) && expectedEnvironment[key] === value ? value : null,
    ])),
    gitControlPresent: existsSync(".git"),
  }) + "\\n",
);

if (control.overflowOperation === operation) {
  process.stdout.write("sensitive-output".repeat(100_000));
}
if (
  control.failureOperation === operation ||
  (control.failureOperationPrefix !== undefined &&
    operation.startsWith(control.failureOperationPrefix))
) {
  process.stderr.write("sensitive-error");
  process.exit(23);
}
if (operation === "--version") {
  process.stdout.write((control.version ?? "11.28.1") + "\\n");
  process.exit(0);
}
`;

  if (readLinuxEntry) {
    // The shell opens its initial environment before the Node launcher can alter it.
    const quotedNode = "'" + process.execPath.replaceAll("'", "'\\''") + "'";
    await writeFile(`${executable}.mjs`, source);
    await writeFile(executable, `#!/bin/sh\n${quotedNode} "$0.mjs" "$@" <"/proc/$$/environ"\nexit "$?"\n`);
  } else {
    await writeFile(executable, source);
  }
  await chmod(executable, 0o700);
  await writeFile(controlPath, "{}\n");

  return {
    executable,
    async configure(value) {
      await writeFile(controlPath, `${JSON.stringify(value)}\n`);
    },
    async readCalls() {
      if (!(await exists(logPath))) {
        return [];
      }
      return (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
  };
}

async function createFakeVoltaPnpmExecutable(owner) {
  const fake = await createFakePnpmExecutable(owner);
  const voltaHome = join(owner, ".volta");
  const bin = join(voltaHome, "bin");
  const shim = join(bin, "volta-shim");
  const executable = join(bin, "pnpm");
  await mkdir(bin, { recursive: true });
  await rename(fake.executable, shim);
  await symlink("volta-shim", executable);
  return { ...fake, executable, voltaHome };
}

async function createVerifierSource(owner, name = "source") {
  const root = join(owner, name);
  const rendered = assertSuccess(await core.renderSkeleton({ ...request(), packageVersions: core.verifiedCapabilityPackageVersions }));
  await mkdir(join(root, "apps/web"), { recursive: true });
  await mkdir(join(root, ".egeria"));
  await writeFile(join(root, ".egeria/project.yaml"), core.serializeProjectYaml(rendered.project));
  await writeFile(join(root, "package.json"), '{"private":true}\n');
  await writeFile(
    join(root, "apps/web/package.json"),
    rendered.files.find(({ path }) => path === "apps/web/package.json").content,
  );
  await writeFile(join(root, "marker"), "source-marker\n");
  return root;
}

async function assertRenderedFiles(destination, selection) {
  const rendered = assertSuccess(await core.renderSkeleton({ ...selection, packageVersions: core.verifiedCapabilityPackageVersions }));
  assert.deepEqual(await listFiles(destination), [...new Set([...rendered.files.map(file => file.path), ...controlPaths])].sort());
  for (const file of rendered.files) {
    assert.deepEqual(new Uint8Array(await readFile(join(destination, file.path))), file.content, file.path);
  }
}

async function snapshotFileBytes(root) {
  const snapshot = new Map();
  for (const path of await listFiles(root)) {
    snapshot.set(path, await readFile(join(root, path), "base64"));
  }
  return snapshot;
}

test("builder-core exports new-directory generation without caller package versions", async () => {
  assert.equal(typeof core.generateProject, "function");
  assert.equal(typeof core.createPnpmGeneratedProjectVerifier, "function");
  const declaration = await readFile(
    resolve(packageRoot, "dist/generation/write-generated-project.d.ts"),
    "utf8",
  );
  assert.match(
    declaration,
    /ProjectGenerationRequest = Omit<\s*GenerationRequest,\s*"packageVersions"\s*>/,
  );
});

test("the internal generated-project verification receipt is frozen", () => {
  assert.deepEqual(verifierModule.verificationChecks, generatedChecks);
  assert.equal(Object.isFrozen(verifierModule.verificationChecks), true);
  assert.equal(
    verifierModule.verificationChecks.some((check) =>
      /browser|playwright|e2e/u.test(check),
    ),
    false,
  );
});

test("failed exclusive writes never delete a possibly replaced path", async () => {
  for (const failureStage of ["write", "close"]) {
    let removeAttempted = false;
    const result = await verifierModule.writeExclusive(
      "created-lockfile",
      new Uint8Array([1]),
      {
        async open() {
          return {
            async stat() {
              return {
                isFile: () => true,
                isSymbolicLink: () => false,
                dev: 1n,
                ino: 2n,
              };
            },
            async writeFile() {
              if (failureStage === "write") {
                throw new Error("write failed");
              }
            },
            async close() {
              if (failureStage === "close") {
                throw new Error("close failed");
              }
            },
          };
        },
        async remove() {
          removeAttempted = true;
        },
      },
    );

    assert.deepEqual(result, { ok: false, sourceChanged: true });
    assert.equal(removeAttempted, false);
  }

  const openFailure = await verifierModule.writeExclusive(
    "pre-existing-lockfile",
    new Uint8Array(),
    {
      async open() {
        throw new Error("exclusive creation failed");
      },
    },
  );
  assert.deepEqual(openFailure, { ok: false, sourceChanged: false });
});

test("lockfile preparation reports a failed exclusive-write source mutation", async () => {
  await withTestRoot(async (owner) => {
    const source = await createVerifierSource(owner);
    const result = await verifierModule.prepareLockfile(
      source,
      portfolioRecipeIdentity,
      async () => ({
        ok: false,
        sourceChanged: true,
      }),
    );

    assert.deepEqual(result, {
      ok: false,
      issues: [
        {
          code: "LOCKFILE_PREPARATION_FAILED",
          path: [],
          context: { reason: "lockfile-write-failed-source-changed" },
        },
      ],
    });
  });
});

test("retired Next inputs refuse lockfile writes and isolated dependency verification", async (context) => {
  for (const [name, retiredSection, version = "16.4.1"] of [
    ["direct dependency", "dependencies"],
    ["mixed development dependency", "devDependencies"],
    ["mixed optional dependency", "optionalDependencies"],
    ["mixed peer dependency", "peerDependencies"],
    ["retired installed fingerprint"],
    ["retained installed fingerprint with fresh controls", undefined, "16.4.5"],
    ["retained manifest with fresh installed controls", "dependencies", "16.4.5"],
    ["retained optional declaration with fresh installed controls", "optionalDependencies", "16.4.5"],
  ]) {
    await context.test(name, async () => {
      await withTestRoot(async owner => {
        const fakePnpm = await createFakePnpmExecutable(owner);
        const verifier = core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fakePnpm.executable });
        const source = await createVerifierSource(owner);
        const manifestPath = join(source, "apps/web/package.json");
        const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        manifest.description = "synthetic-private-next-marker";
        const fixtureRoot = new URL("../../../fixtures/generated/portfolio-0.12.0-next-16.5.2/", import.meta.url);
        if (retiredSection === undefined || version === "16.4.5") {
          const state = JSON.parse(await readFile(new URL(".egeria/state.json", fixtureRoot), "utf8"));
          if (retiredSection === undefined) state.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next").fingerprint = core.fingerprintJsonValue(version);
          await writeFile(join(source, ".egeria/state.json"), core.serializeStateJson(state));
          await writeFile(join(source, "pnpm-workspace.yaml"), await readFile(new URL("pnpm-workspace.yaml", fixtureRoot)));
        }
        if (retiredSection !== undefined) manifest[retiredSection] = { ...manifest[retiredSection], next: version };
        await writeFile(manifestPath, JSON.stringify(manifest));
        const before = await snapshotFileBytes(source);

        let writerCalls = 0;
        const prepared = await verifierModule.prepareLockfile(source, portfolioRecipeIdentity, async () => {
          writerCalls += 1;
          return { ok: false, sourceChanged: false };
        });
        const verified = await verifier.verifyInIsolatedCopy(source);

        assert.deepEqual({ writerCalls, childCalls: (await fakePnpm.readCalls()).length }, { writerCalls: 0, childCalls: 0 });
        assertFailure(prepared, "LOCKFILE_PREPARATION_FAILED");
        assert.equal(verified.ok, false);
        if (retiredSection !== undefined) {
          assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(portfolioRecipeIdentity, manifest,
            version === "16.4.5" ? await readFile(join(source, "pnpm-workspace.yaml")) : undefined), undefined);
        }
        assert.doesNotMatch(JSON.stringify([prepared, verified]), /synthetic-private-next-marker/u);
        assert.deepEqual(await snapshotFileBytes(source), before);
      });
    });
  }
});

test("the fake pnpm records empty and explicitly supplied Linux entry environments", {
  skip: process.platform !== "linux",
}, async () => {
  await withTestRoot(async (owner) => {
    const fakePnpm = await createFakePnpmExecutable(owner, { observeEntryEnvironment: true });
    const collidingValues = { UNASSERTED_SYNTHETIC_VALUE: "false", CI: "false" };
    for (const environment of [{}, syntheticEnvironment, collidingValues]) {
      execFileSync(fakePnpm.executable, ["--version"], {
        cwd: owner,
        env: environment,
        timeout: 5_000,
      });
    }
    const calls = await fakePnpm.readCalls();
    assert.deepEqual(calls.map(({ environment }) => environment), [
      {},
      syntheticEnvironment,
      { UNASSERTED_SYNTHETIC_VALUE: null, CI: null },
    ]);
  });
});

test("the pnpm verifier materializes reviewed recipe bytes before exact isolated commands", async (context) => {
  const originalEnvironment = {
    WRANGLER_SEND_METRICS: process.env.WRANGLER_SEND_METRICS,
    ARBITRARY_INHERITED_VALUE: process.env.ARBITRARY_INHERITED_VALUE,
    ...(process.platform === "linux" && { UV_USE_IO_URING: process.env.UV_USE_IO_URING }),
    pnpm_config_verify_deps_before_run: process.env.pnpm_config_verify_deps_before_run,
  };
  context.after(() => {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
  process.env.WRANGLER_SEND_METRICS = "true";
  process.env.ARBITRARY_INHERITED_VALUE = "must-not-reach-child";
  if (process.platform === "linux") {
    process.env.UV_USE_IO_URING = syntheticEnvironment.UV_USE_IO_URING;
  }
  process.env.pnpm_config_verify_deps_before_run = "install";

  await withTestRoot(async (owner) => {
    const fakePnpm = await createFakePnpmExecutable(owner, { observeEntryEnvironment: true });
    const source = await createVerifierSource(owner);
    await writeFile(join(source, ".git"), "gitdir: /private/shared-git-authority\n");
    const canonicalSource = await realpath(source);
    const verifier = core.createPnpmGeneratedProjectVerifier({
      pnpmExecutable: fakePnpm.executable,
    });

    assertSuccess(
      await verifier.prepareLockfile(source, portfolioRecipeIdentity),
    );
    assert.deepEqual(await fakePnpm.readCalls(), []);
    assert.deepEqual(
      await readFile(join(source, "pnpm-lock.yaml")),
      await readFile(portfolioRecipeLockfile),
    );
    const beforeVerification = await snapshotFileBytes(source);
    assert.deepEqual(assertSuccess(await verifier.verifyInIsolatedCopy(source)), {
      checks: generatedChecks,
    });
    assert.deepEqual(await snapshotFileBytes(source), beforeVerification);

    const calls = await fakePnpm.readCalls();
    assert.deepEqual(
      calls.map(({ arguments: arguments_ }) => arguments_),
      [
        ["--version"],
        [
          "install",
          "--frozen-lockfile",
          "--store-dir",
          calls[1].arguments.at(-1),
        ],
        ["run", "lint"],
        ["run", "typecheck"],
        ["run", "test:unit"],
        ["run", "test:component"],
        ["--dir", "apps/web", "run", "test:deployment-contracts"],
        ["run", "build"],
        [
          "--dir",
          "apps/web",
          "exec",
          "opennextjs-cloudflare",
          "build",
          "--skipNextBuild",
        ],
        ["--dir", "apps/web", "run", "check:prepared-artifact", "record", "development", "a".repeat(40), "--local"],
        ["--dir", "apps/web", "run", "--if-present", "test:integration:cloudflare"],
        ["--dir", "apps/web", "run", "check:prepared-artifact", "verify", "development", "a".repeat(40), "--local"],
      ],
    );
    assert.notEqual(calls[0].cwd, canonicalSource);
    assert.ok(calls.every(({ cwd }) => cwd === calls[0].cwd));
    assert.ok(calls.every(({ gitControlPresent }) => gitControlPresent === false));

    const forbiddenEnvironmentKeys = [
      "TOKEN",
      "SECRET",
      "PASSWORD",
      "NPM_TOKEN",
      "NODE_OPTIONS",
      "ARBITRARY_INHERITED_VALUE",
      "UV_USE_IO_URING",
    ];
    const allowedEnvironmentKeys = new Set([
      "CI",
      "HOME",
      "USERPROFILE",
      "TMPDIR",
      "TMP",
      "TEMP",
      "NPM_CONFIG_REGISTRY",
      "NPM_CONFIG_USERCONFIG",
      "pnpm_config_verify_deps_before_run",
      "NEXT_TELEMETRY_DISABLED",
      "WRANGLER_SEND_METRICS",
      "APPLICATION_ENVIRONMENT",
      "NEXT_PUBLIC_SITE_URL",
      "BUILD_SOURCE_REVISION",
      "PATH",
      "SystemRoot",
      "ComSpec",
      "PATHEXT",
      "LANG",
      "__CF_USER_TEXT_ENCODING",
    ]);

    for (const { arguments: arguments_, environment } of calls) {
      assert.ok(
        Object.keys(environment).every((key) => allowedEnvironmentKeys.has(key)),
        JSON.stringify(Object.keys(environment)),
      );
      assert.ok(forbiddenEnvironmentKeys.every((key) => !(key in environment)));
      assert.equal(environment.CI, "true");
      assert.equal(environment.pnpm_config_verify_deps_before_run, "error");
      assert.equal(environment.NEXT_TELEMETRY_DISABLED, "1");
      assert.equal(environment.WRANGLER_SEND_METRICS, "false");
      assert.equal(environment.NPM_CONFIG_REGISTRY, "https://registry.npmjs.org/");
      assert.ok(environment.NPM_CONFIG_USERCONFIG.endsWith("/.npmrc"));
      assert.equal(await exists(environment.HOME), false);
      assert.equal(await exists(environment.NPM_CONFIG_USERCONFIG), false);
      assert.equal(await exists(arguments_.at(-1)), false);
    }

    const commandText = calls
      .flatMap(({ arguments: arguments_ }) => arguments_)
      .join(" ");
    assert.doesNotMatch(
      commandText,
      /\b(?:preview|deploy|upload|wrangler|git)\b|npm publish|--force|--update-checksums|[;&|`$<>]/i,
    );
  });
});

test("the pnpm verifier preserves only derived Volta tool resolution with an isolated home", async () => {
  await withTestRoot(async (owner) => {
    const fakePnpm = await createFakeVoltaPnpmExecutable(owner);
    const source = await createVerifierSource(owner);
    const verifier = core.createPnpmGeneratedProjectVerifier({
      pnpmExecutable: fakePnpm.executable,
    });

    assert.deepEqual(assertSuccess(await verifier.verifyInIsolatedCopy(source)), {
      checks: generatedChecks,
    });
    const calls = await fakePnpm.readCalls();
    const canonicalVoltaHome = await realpath(fakePnpm.voltaHome);
    assert.equal(calls.length, 12);
    for (const { cwd, environment } of calls) {
      assert.equal(environment.VOLTA_HOME, canonicalVoltaHome);
      assert.equal(environment.VOLTA_FEATURE_PNPM, "1");
      assert.equal(environment.HOME, join(owner, basename(dirname(cwd)), "support", "home"));
    }
  });
});

test("Windows pnpm resolution applies PATHEXT and recognizes a copied Volta shim", async () => {
  await withTestRoot(async (owner) => {
    const voltaHome = join(owner, "windows-volta");
    const bin = join(voltaHome, "bin");
    const shim = join(bin, "volta-shim.exe");
    const executable = join(bin, "pnpm.EXE");
    await mkdir(bin, { recursive: true });
    await writeFile(shim, "copied volta shim\n");
    await writeFile(executable, "copied volta shim\n");
    const options = {
      platform: "win32",
      environment: { PATH: bin, PATHEXT: ".EXE;.CMD" },
    };

    assert.equal(
      await verifierModule.resolveExecutablePath("pnpm", options),
      resolve(executable),
    );
    assert.deepEqual(
      await verifierModule.derivePnpmToolEnvironment("pnpm", options),
      {
        VOLTA_HOME: await realpath(voltaHome),
        VOLTA_FEATURE_PNPM: "1",
      },
    );
  });
});

test("the pnpm verifier rejects pre-existing lockfile targets without invoking pnpm", async () => {
  await withTestRoot(async (owner) => {
    const fakePnpm = await createFakePnpmExecutable(owner);

    for (const scenario of [
      {
        name: "regular-lockfile",
        create: (path) => writeFile(path, "keep-lockfile\n"),
      },
      { name: "directory-lockfile", create: (path) => mkdir(path) },
      {
        name: "symlink-lockfile",
        create: (path) => symlink("package.json", path),
      },
    ]) {
      const source = await createVerifierSource(owner, scenario.name);
      await scenario.create(join(source, "pnpm-lock.yaml"));
      const verifier = core.createPnpmGeneratedProjectVerifier({
        pnpmExecutable: fakePnpm.executable,
      });
      assertFailure(
        await verifier.prepareLockfile(source, portfolioRecipeIdentity),
        "LOCKFILE_PREPARATION_FAILED",
      );
      assert.deepEqual(await fakePnpm.readCalls(), []);
      assert.equal(await exists(source), true);
    }
  });
});

test("the pnpm verifier maps command failures without child output", async () => {
  await withTestRoot(async (owner) => {
    const cases = [
      ["--version", "PNPM_VERSION_INVALID", "exact"],
      [
        "install --frozen-lockfile --store-dir ignored",
        "FROZEN_INSTALL_FAILED",
        "prefix",
      ],
      ["run lint", "LINT_FAILED", "exact"],
      ["run typecheck", "TYPECHECK_FAILED", "exact"],
      ["run test:unit", "UNIT_TESTS_FAILED", "exact"],
      ["run test:component", "COMPONENT_TESTS_FAILED", "exact"],
      ["run build", "NEXT_BUILD_FAILED", "exact"],
      [
        "--dir apps/web exec opennextjs-cloudflare build --skipNextBuild",
        "OPENNEXT_BUILD_FAILED",
        "exact",
      ],
    ];

    for (const [operation, code, match] of cases) {
      const caseOwner = await mkdtemp(join(owner, "failure-case-"));
      const fakePnpm = await createFakePnpmExecutable(caseOwner);
      const source = await createVerifierSource(caseOwner);
      const verifier = core.createPnpmGeneratedProjectVerifier({
        pnpmExecutable: fakePnpm.executable,
      });

      assertSuccess(
        await verifier.prepareLockfile(source, portfolioRecipeIdentity),
      );
      if (match === "prefix") {
        await fakePnpm.configure({ failureOperationPrefix: operation.split(" ignored")[0] });
      } else {
        await fakePnpm.configure({ failureOperation: operation });
      }

      const result = await verifier.verifyInIsolatedCopy(source);
      assertFailure(result, code);
      assert.equal(
        result.issues[0]?.context.reason,
        "command-failed;exit-code=23;timed-out=false",
      );
      assert.doesNotMatch(JSON.stringify(result.issues), /sensitive-output|sensitive-error/);
      assert.equal(await exists(source), true);
    }

    const overflowOwner = await mkdtemp(join(owner, "overflow-case-"));
    const overflowPnpm = await createFakePnpmExecutable(overflowOwner);
    const overflowSource = await createVerifierSource(overflowOwner);
    const overflowVerifier = core.createPnpmGeneratedProjectVerifier({
      pnpmExecutable: overflowPnpm.executable,
    });
    assertSuccess(
      await overflowVerifier.prepareLockfile(
        overflowSource,
        portfolioRecipeIdentity,
      ),
    );
    await overflowPnpm.configure({ overflowOperation: "--version" });
    assertFailure(
      await overflowVerifier.verifyInIsolatedCopy(overflowSource),
      "PNPM_VERSION_INVALID",
    );

    const versionOwner = await mkdtemp(join(owner, "version-case-"));
    const versionPnpm = await createFakePnpmExecutable(versionOwner);
    const versionSource = await createVerifierSource(versionOwner);
    const versionVerifier = core.createPnpmGeneratedProjectVerifier({
      pnpmExecutable: versionPnpm.executable,
    });
    assertSuccess(
      await versionVerifier.prepareLockfile(
        versionSource,
        portfolioRecipeIdentity,
      ),
    );
    await versionPnpm.configure({ version: "11.19.0" });
    assertFailure(
      await versionVerifier.verifyInIsolatedCopy(versionSource),
      "PNPM_VERSION_INVALID",
    );
  });
});

test("command failure diagnostics retain only bounded process metadata", () => {
  assert.equal(
    verifierModule.commandFailureReason({ code: 23, killed: false }),
    "command-failed;exit-code=23;timed-out=false",
  );
  assert.equal(
    verifierModule.commandFailureReason({ code: null, killed: true }),
    "command-failed;timed-out=true",
  );
  assert.equal(
    verifierModule.commandFailureReason({
      code: "sensitive-error",
      killed: "sensitive-output",
    }),
    "command-failed",
  );
});

test("portfolio and site generation writes exact state-last repositories", async () => {
  await withTestRoot(async (owner) => {
    for (const profile of ["portfolio", "site"]) {
      const destination = join(owner, profile);
      const fake = createFakeVerifier();
      const generated = assertSuccess(
        await core.generateProject({
          request: request(profile),
          destination,
          verifier: fake.verifier,
        }),
      );

      assert.deepEqual(fake.calls, [
        "prepare-lockfile",
        "verify-isolated-copy",
      ]);
      assert.equal(fake.roots[0], fake.roots[1]);
      assert.equal(await exists(fake.roots[0]), false);
      assert.equal(generated.destination, join(await realpath(owner), profile));
      await assertRenderedFiles(destination, request(profile));

      const state = core.parseStateJson(
        await readFile(join(destination, ".egeria/state.json"), "utf8"),
      );
      assert.deepEqual(assertSuccess(state), generated.state);
      assert.deepEqual(generated.state.lastSuccessfulVerification, {
        kind: "generation",
        checks: completeChecks,
      });
      assert.deepEqual(generated.state.appliedMigrations, []);
      assert.deepEqual(generated.state.ejections, []);
      assert.deepEqual(generated.state.compatibility, {
        node: "22.23.2",
        pnpm: "11.28.1",
        platformAdapter: "cloudflare-workers",
      });
      assert.equal(
        generated.state.origin.recipeVersion,
        profile === "portfolio" ? "0.12.0" : "0.13.0",
      );
      assert.equal(new Set(generated.state.managedSurfaces.map(surface => surface.identifier)).size, generated.state.managedSurfaces.length);
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "deployment-cloudflare",
        )?.version,
        "0.13.1",
      );
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "observability",
        )?.version,
        "0.4.0",
      );
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "standards",
        )?.version,
        "0.11.0",
      );
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "content-files",
        )?.version,
        "0.4.0",
      );
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "section-composition",
        )?.version,
        "0.3.0",
      );
      assert.equal(
        generated.state.installedCapabilities.find(
          ({ identifier }) => identifier === "site-routing",
        )?.version,
        profile === "site" ? "0.5.0" : undefined,
      );

      const catalog = assertSuccess(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, withCurrentDependencyPolicy(createGenerationRenderingContext()).catalogSnapshot));
      const resolved = assertSuccess(
        core.resolveCapabilities({ profile }, catalog, core.profileRecipes),
      );
      assert.deepEqual(
        generated.state.installedCapabilities,
        core.createInstalledManifest(resolved),
      );

      const preStateInference = fake.preStateInferences[0];
      assert.deepEqual(preStateInference.state, { kind: "missing" });
      assert.deepEqual(
        preStateInference.capabilities.map(({ identifier, category }) => ({
          identifier,
          category,
        })),
        resolved.capabilities.map(({ identifier }) => ({
          identifier,
          category: "probable",
        })).sort((left, right) => left.identifier.localeCompare(right.identifier)),
      );

      const postStateInference = await infer(destination);
      assert.equal(postStateInference.state.kind, "valid");
      assert.deepEqual(
        postStateInference.capabilities.map(({ identifier, category }) => ({
          identifier,
          category,
        })),
        resolved.capabilities.map(({ identifier }) => ({
          identifier,
          category: "confirmed",
        })).sort((left, right) => left.identifier.localeCompare(right.identifier)),
      );
      assert.ok(
        postStateInference.surfaces.every(({ status }) =>
          ["confirmed", "application-owned"].includes(status),
        ),
      );

      for (const [identifier, path] of [
        ["builder-project-configuration", ".egeria/project.yaml"],
        ["builder-dependency-lockfile", "pnpm-lock.yaml"],
        ["builder-migration-log", ".egeria/migrations.jsonl"],
      ]) {
        const surface = generated.state.managedSurfaces.find(
          (candidate) => candidate.identifier === identifier,
        );
        assert.notEqual(surface, undefined);
        assert.deepEqual(surface.owner, { kind: "builder-kernel" });
        assert.equal(surface.path, path);
        assert.equal(surface.ownership, "managed");
        assert.deepEqual(surface.fingerprintTarget, { kind: "file" });
        assert.equal(surface.mergeStrategy, "replace-file");
        assert.equal(
          surface.fingerprint,
          core.fingerprintFileContent(
            await readFile(join(destination, surface.path)),
          ),
        );
      }
      assert.equal(
        (await readFile(join(destination, ".egeria/migrations.jsonl"))).length,
        0,
      );

      const webManifest = JSON.parse(
        await readFile(join(destination, "apps/web/package.json"), "utf8"),
      );
      assert.equal(webManifest.dependencies.next, "16.5.2");
      assert.equal(generated.state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, core.fingerprintJsonValue("16.5.2"));
      assert.equal(
        webManifest.devDependencies["@egeria-systems/standards"],
        "0.3.0",
      );
      assert.equal(
        webManifest.devDependencies["@axe-core/playwright"],
        "4.12.1",
      );
      assert.equal(
        webManifest.devDependencies["@playwright/test"],
        "1.62.1",
      );
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(webManifest.devDependencies).filter(([name]) =>
            [
              "@testing-library/dom",
              "@testing-library/jest-dom",
              "@testing-library/react",
              "@testing-library/user-event",
              "@vitejs/plugin-react",
              "jsdom",
              "vitest",
            ].includes(name),
          ),
        ),
        {
          "@testing-library/dom": "10.4.1",
          "@testing-library/jest-dom": "7.0.1",
          "@testing-library/react": "16.3.2",
          "@testing-library/user-event": "14.6.3",
          "@vitejs/plugin-react": "6.0.5",
          jsdom: "30.0.1",
          vitest: "5.0.3",
        },
      );
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(webManifest.scripts).filter(([name]) =>
            /^test(?::(?:component|unit))?(?::watch)?$/u.test(name),
          ),
        ),
        {
          test: "vitest run",
          "test:component": "vitest run --project component",
          "test:component:watch": "vitest --project component",
          "test:unit": "vitest run --project unit",
          "test:unit:watch": "vitest --project unit",
          "test:watch": "vitest",
        },
      );
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(webManifest.scripts).filter(([name]) =>
            /^(?:browser:install(?::ci)?|test:e2e:(?:deployed|dev|preview))$/u.test(
              name,
            ),
          ),
        ),
        {
          "browser:install": "playwright install chromium",
          "browser:install:ci": "playwright install --with-deps chromium",
          "test:e2e:deployed":
            "playwright test --config playwright.deployed.config.ts",
          "test:e2e:dev":
            "playwright test --config playwright.dev.config.ts",
          "test:e2e:preview":
            "playwright test --config playwright.preview.config.ts",
        },
      );
      assert.equal(
        webManifest.devDependencies["@tailwindcss/postcss"],
        "4.3.3",
      );
      assert.equal(webManifest.devDependencies.postcss, "8.5.26");
      assert.equal(webManifest.devDependencies.tailwindcss, "4.3.3");
      assert.equal(
        webManifest.dependencies["@egeria-systems/observability"],
        "0.3.0",
      );

      const deliveredPaths = await listFiles(destination);
      assert.ok(
        deliveredPaths.every(
          (path) =>
            !/(^|\/)(?:node_modules|\.next|\.open-next|\.wrangler|\.pnpm-store|\.egeria-validation)(?:\/|$)/u.test(
              path,
            ),
        ),
      );
    }
  });
});

test("generation rejects caller version overrides before creating a destination", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "version-override");
    const fake = createFakeVerifier();
    const result = await core.generateProject({
      request: {
        ...request(),
        packageVersions: { standards: "9.9.9", observability: "9.9.9" },
      },
      destination,
      verifier: fake.verifier,
    });

    assertFailure(result, "PROJECT_GENERATION_REQUEST_INVALID");
    assert.deepEqual(fake.calls, []);
    assert.equal(await exists(destination), false);
    assert.doesNotMatch(JSON.stringify(result.issues), /9\.9\.9/);
  });
});

test("generation accepts only the exact optional Calendly request key", async () => {
  await withTestRoot(async (owner) => {
    const bookingCalendly = {
      mode: "popup",
    };
    const acceptedDestination = join(owner, "accepted-selection");
    const acceptedVerifier = createFakeVerifier();
    const accepted = assertSuccess(
      await core.generateProject({
        request: { ...request(), bookingCalendly },
        destination: acceptedDestination,
        verifier: acceptedVerifier.verifier,
      }),
    );

    assert.deepEqual(acceptedVerifier.calls, [
      "prepare-lockfile",
      "verify-isolated-copy",
    ]);
    assert.equal(await exists(acceptedDestination), true);
    await assertRenderedFiles(acceptedDestination, { ...request(), bookingCalendly });

    const project = assertSuccess(
      core.parseProjectYaml(
        await readFile(
          join(acceptedDestination, ".egeria/project.yaml"),
          "utf8",
        ),
      ),
    );
    assert.deepEqual(project.capabilitySettings, {
      "booking-calendly": bookingCalendly,
    });
    assert.equal(project.selectedCapabilities.at(-1), "booking-calendly");

    const catalog = assertSuccess(core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, withCurrentDependencyPolicy(createGenerationRenderingContext()).catalogSnapshot));
    const resolved = assertSuccess(
      core.resolveCapabilities(
        {
          profile: "portfolio",
          requestedCapabilities: ["booking-calendly"],
        },
        catalog,
        core.profileRecipes,
      ),
    );
    assert.deepEqual(project.selectedCapabilities, [
      "standards",
      "content-files",
      "section-composition",
      "deployment-cloudflare",
      "observability",
      "booking-calendly",
    ]);
    assert.deepEqual(
      accepted.state.installedCapabilities,
      core.createInstalledManifest(resolved),
    );
    assert.equal(
      accepted.state.managedSurfaces.filter(
        ({ owner }) =>
          owner.kind === "capability" &&
          owner.identifier === "booking-calendly",
      ).length,
      9,
    );
    assert.deepEqual(
      accepted.state.managedSurfaces.find(
        ({ identifier }) => identifier === "builder-home-route",
      )?.owner,
      { kind: "builder-kernel" },
    );

    const preStateInference = acceptedVerifier.preStateInferences[0];
    assert.deepEqual(preStateInference.state, { kind: "missing" });
    assert.deepEqual(
      preStateInference.capabilities.map(({ identifier, category }) => ({
        identifier,
        category,
      })),
      resolved.capabilities
        .map(({ identifier }) => ({
          identifier,
          category: "probable",
        }))
        .sort((left, right) => left.identifier.localeCompare(right.identifier)),
    );

    const postStateInference = await infer(acceptedDestination);
    assert.equal(postStateInference.state.kind, "valid");
    assert.deepEqual(
      postStateInference.capabilities.map(({ identifier, category }) => ({
        identifier,
        category,
      })),
      resolved.capabilities
        .map(({ identifier }) => ({
          identifier,
          category: "confirmed",
        }))
        .sort((left, right) => left.identifier.localeCompare(right.identifier)),
    );
    assert.ok(
      postStateInference.surfaces.every(({ status }) =>
        ["confirmed", "application-owned"].includes(status),
      ),
    );

    for (const [index, invalidRequest] of [
      { ...request(), bookingCalendly: undefined },
      {
        ...request(),
        bookingCalendly: {
          destination: "https://calendar.example/private",
          mode: "popup",
        },
      },
      { ...request(), bookingCalendly, unexpected: true },
    ].entries()) {
      const destination = join(owner, `invalid-${index}`);
      const fake = createFakeVerifier();
      const result = await core.generateProject({
        request: invalidRequest,
        destination,
        verifier: fake.verifier,
      });

      assertFailure(result, "PROJECT_GENERATION_REQUEST_INVALID");
      assert.deepEqual(fake.calls, []);
      assert.equal(await exists(destination), false);
      assert.doesNotMatch(
        JSON.stringify(result.issues),
        /calendar\.example|private|unexpected/u,
      );
    }
  });
});

test("generation accepts only the exact multilingual selection value", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "multilingual-selection");
    const fake = createFakeVerifier();
    const generated = assertSuccess(
      await core.generateProject({
        request: { ...request(), multilingual: true },
        destination,
        verifier: fake.verifier,
      }),
    );
    const project = assertSuccess(
      core.parseProjectYaml(
        await readFile(join(destination, ".egeria/project.yaml"), "utf8"),
      ),
    );

    assert.equal(project.selectedCapabilities.includes("multilingual"), true);
    assert.deepEqual(project.capabilitySettings, {});
    await assertRenderedFiles(destination, { ...request(), multilingual: true });
    assert.equal(
      generated.state.installedCapabilities.some(
        ({ identifier }) => identifier === "multilingual",
      ),
      true,
    );

    for (const [index, multilingual] of [false, undefined, "true"].entries()) {
      const invalidDestination = join(owner, `invalid-multilingual-${index}`);
      const invalidVerifier = createFakeVerifier();
      const result = await core.generateProject({
        request: { ...request(), multilingual },
        destination: invalidDestination,
        verifier: invalidVerifier.verifier,
      });
      assertFailure(result, "PROJECT_GENERATION_REQUEST_INVALID");
      assert.deepEqual(invalidVerifier.calls, []);
      assert.equal(await exists(invalidDestination), false);
    }
  });
});

test("generation accepts strict analytics selections without persisting provider identifiers", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "analytics-selection");
    const fake = createFakeVerifier();
    const generated = assertSuccess(
      await core.generateProject({
        request: { ...request("site"), analytics: analyticsSettings },
        destination,
        verifier: fake.verifier,
      }),
    );
    const project = assertSuccess(
      core.parseProjectYaml(
        await readFile(join(destination, ".egeria/project.yaml"), "utf8"),
      ),
    );

    assert.equal(project.selectedCapabilities.includes("analytics"), true);
    assert.deepEqual(project.capabilitySettings.analytics, analyticsSettings);
    await assertRenderedFiles(destination, { ...request("site"), analytics: analyticsSettings });
    assert.equal(
      generated.state.installedCapabilities.some(
        ({ identifier }) => identifier === "analytics",
      ),
      true,
    );

    for (const [index, analytics] of [
      undefined,
      {
        ...analyticsSettings,
        providers: {},
        operationalIntegrations: {},
      },
      {
        ...analyticsSettings,
        providers: {
          ...analyticsSettings.providers,
          googleAnalytics4: { measurementId: "private-invalid-value" },
        },
      },
    ].entries()) {
      const invalidDestination = join(owner, `invalid-analytics-${index}`);
      const invalidVerifier = createFakeVerifier();
      const result = await core.generateProject({
        request: { ...request(), analytics },
        destination: invalidDestination,
        verifier: invalidVerifier.verifier,
      });
      assertFailure(result, "PROJECT_GENERATION_REQUEST_INVALID");
      assert.deepEqual(invalidVerifier.calls, []);
      assert.equal(await exists(invalidDestination), false);
      assert.doesNotMatch(
        JSON.stringify(result.issues),
        /private-invalid-value/u,
      );
    }
  });
});

test("generation preserves every existing destination kind", async () => {
  await withTestRoot(async (owner) => {
    const targets = [
      join(owner, "existing-file"),
      join(owner, "existing-empty-directory"),
      join(owner, "existing-directory"),
      join(owner, "existing-symlink"),
    ];
    await writeFile(targets[0], "keep-file");
    await mkdir(targets[1]);
    await mkdir(targets[2]);
    await writeFile(join(targets[2], "marker"), "keep-directory");
    await symlink(targets[0], targets[3]);

    for (const destination of targets) {
      const fake = createFakeVerifier();
      const before = await lstat(destination);
      const result = await core.generateProject({
        request: request(),
        destination,
        verifier: fake.verifier,
      });
      const after = await lstat(destination);

      assertFailure(result, "DESTINATION_EXISTS");
      assert.deepEqual(fake.calls, []);
      assert.equal(after.dev, before.dev);
      assert.equal(after.ino, before.ino);
    }
    assert.equal(await readFile(targets[0], "utf8"), "keep-file");
    assert.equal(
      await readFile(join(targets[2], "marker"), "utf8"),
      "keep-directory",
    );
  });
});

test("generation rejects missing and non-directory parents", async () => {
  await withTestRoot(async (owner) => {
    const parentFile = join(owner, "parent-file");
    await writeFile(parentFile, "keep");

    for (const destination of [
      join(owner, "missing", "project"),
      join(parentFile, "project"),
    ]) {
      const fake = createFakeVerifier();
      assertFailure(
        await core.generateProject({
          request: request(),
          destination,
          verifier: fake.verifier,
        }),
        "DESTINATION_PARENT_INVALID",
      );
      assert.deepEqual(fake.calls, []);
      assert.equal(await exists(destination), false);
    }
  });
});

test("verifier failures never write state or migration records", async () => {
  await withTestRoot(async (owner) => {
    for (const stage of ["prepare", "verify"]) {
      const destination = join(owner, `failed-${stage}`);
      let stateObserved = false;
      let migrationObserved = false;
      const failure = {
        ok: false,
        issues: [{ code: `${stage.toUpperCase()}_FAILED`, path: [], context: {} }],
      };
      const fake = createFakeVerifier({
        prepare: async (root) => {
          stateObserved = await exists(join(root, ".egeria/state.json"));
          migrationObserved = await exists(
            join(root, ".egeria/migrations.jsonl"),
          );
          return stage === "prepare"
            ? failure
            : (await writeFile(
                join(root, "pnpm-lock.yaml"),
                "lockfileVersion: '9.0'\n",
              ),
              { ok: true, value: undefined });
        },
        verify: async (root) => {
          stateObserved = await exists(join(root, ".egeria/state.json"));
          migrationObserved = await exists(
            join(root, ".egeria/migrations.jsonl"),
          );
          return failure;
        },
      });
      const result = await core.generateProject({
        request: request(),
        destination,
        verifier: fake.verifier,
      });

      assertFailure(result, `${stage.toUpperCase()}_FAILED`);
      assert.equal(stateObserved, false);
      assert.equal(migrationObserved, false);
      assert.equal(await exists(destination), false);
      assert.equal(await exists(fake.roots[0]), false);
    }
  });
});

test("lockfile preparation may add only one regular lockfile without mutations", async () => {
  await withTestRoot(async (owner) => {
    const cases = [
      {
        name: "missing-lockfile",
        reason: "unexpected-inventory",
        prepare: async () => ({ ok: true, value: undefined }),
      },
      {
        name: "changed-manifest",
        reason: "source-changed",
        prepare: async (root) => {
          await writeFile(join(root, "package.json"), "{}\n");
          await writeFile(
            join(root, "pnpm-lock.yaml"),
            "lockfileVersion: '9.0'\n",
          );
          return { ok: true, value: undefined };
        },
      },
      {
        name: "extra-file",
        reason: "unexpected-inventory",
        prepare: async (root) => {
          await writeFile(join(root, "unexpected"), "unexpected");
          await writeFile(
            join(root, "pnpm-lock.yaml"),
            "lockfileVersion: '9.0'\n",
          );
          return { ok: true, value: undefined };
        },
      },
      {
        name: "symlink-lockfile",
        reason: "source-inventory-invalid",
        prepare: async (root) => {
          await symlink("package.json", join(root, "pnpm-lock.yaml"));
          return { ok: true, value: undefined };
        },
      },
    ];

    for (const scenario of cases) {
      const destination = join(owner, scenario.name);
      const fake = createFakeVerifier({ prepare: scenario.prepare });
      const result = await core.generateProject({
        request: request(),
        destination,
        verifier: fake.verifier,
      });

      assertFailure(result, "LOCKFILE_PREPARATION_INVALID");
      assert.equal(result.issues[0].context.reason, scenario.reason);
      assert.equal(await exists(destination), false);
      assert.equal(await exists(fake.roots[0]), false);
      assert.deepEqual(fake.calls, ["prepare-lockfile"]);
    }
  });
});

test("verification receipts must contain the exact ordered checks", async () => {
  await withTestRoot(async (owner) => {
    const cases = [
      { name: "malformed", receipt: undefined },
      { name: "missing-checks", receipt: {} },
      {
        name: "additional-check",
        receipt: { checks: [...generatedChecks, "extra"] },
      },
      { name: "reordered", receipt: { checks: [...generatedChecks].reverse() } },
      {
        name: "sparse",
        receipt: { checks: new Array(generatedChecks.length) },
      },
    ];

    for (const scenario of cases) {
      const destination = join(owner, scenario.name);
      const fake = createFakeVerifier({
        verify: async () => ({ ok: true, value: scenario.receipt }),
      });
      const result = await core.generateProject({
        request: request(),
        destination,
        verifier: fake.verifier,
      });

      assertFailure(result, "GENERATED_VERIFICATION_INVALID");
      assert.deepEqual(result.issues, [
        {
          code: "GENERATED_VERIFICATION_INVALID",
          path: [],
          context: { reason: "checks-mismatch" },
        },
      ]);
      assert.equal(await exists(destination), false);
      assert.equal(await exists(fake.roots[0]), false);
    }
  });
});

test("exclusive state creation rejects verifier-created state and cleans only the source", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "state-collision");
    const fake = createFakeVerifier({
      verify: async (root) => {
        await writeFile(join(root, ".egeria/state.json"), "independent-state");
        return { ok: true, value: { checks: generatedChecks } };
      },
    });
    const result = await core.generateProject({
      request: request(),
      destination,
      verifier: fake.verifier,
    });

    assertFailure(result, "STATE_WRITE_FAILED");
    assert.equal(await exists(destination), false);
    assert.equal(await exists(fake.roots[0]), false);
  });
});

test("a destination created during verification is preserved", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "late-destination");
    const fake = createFakeVerifier({
      verify: async () => {
        await mkdir(destination);
        await writeFile(join(destination, "marker"), "independent");
        return { ok: true, value: { checks: generatedChecks } };
      },
    });
    const result = await core.generateProject({
      request: request(),
      destination,
      verifier: fake.verifier,
    });

    assertFailure(result, "DESTINATION_EXISTS");
    assert.equal(
      await readFile(join(destination, "marker"), "utf8"),
      "independent",
    );
    assert.equal(await exists(fake.roots[0]), false);
  });
});

test("a replaced source temporary directory is never recursively removed", async () => {
  await withTestRoot(async (owner) => {
    const destination = join(owner, "replaced-source");
    let movedSource;
    const fake = createFakeVerifier({
      verify: async (root) => {
        movedSource = `${root}-moved`;
        await rename(root, movedSource);
        await mkdir(root);
        await writeFile(join(root, "marker"), "unowned-replacement");
        return { ok: true, value: { checks: generatedChecks } };
      },
    });
    const result = await core.generateProject({
      request: request(),
      destination,
      verifier: fake.verifier,
    });

    assertFailure(result, "TEMPORARY_DIRECTORY_AMBIGUOUS");
    assert.equal(
      await readFile(join(fake.roots[0], "marker"), "utf8"),
      "unowned-replacement",
    );
    assert.equal(await exists(movedSource), true);
    assert.equal(await exists(destination), false);
  });
});

test("the generation core has no shell, Git, provider, or overwrite surface", async () => {
  const source = await readFile(
    resolve(packageRoot, "src/generation/write-generated-project.ts"),
    "utf8",
  );
  assert.doesNotMatch(source, /node:child_process|\bexec(?:File)?\b|\bspawn\b/);
  assert.doesNotMatch(source, /\bgit\b|deploy|preview|provider|wrangler/i);
  assert.doesNotMatch(source, /\bforce\b|overwrite/i);
  assert.match(source, /open\([^)]*,\s*"wx"\)/);
  assert.match(source, /rename\(/);
});


test("current dependency locks reject Vitest declaration drift", () => {
  for (const [originProfile, recipeVersion, eslint, lock] of [["portfolio", "0.12.0", "16.3.0", "portfolio-0.12.0"], ["site", "0.13.0", "16.3.3", "site-0.13.0"], ["app", "0.3.0", "16.3.3", "app-0.3.0"]]) {
    const identity = { originProfile, recipeVersion };
    for (const [next, adapter] of [["16.4.5", "1.20.12"], ["16.5.2", "1.20.20"]]) {
      const manifest = { dependencies: { next, "@opennextjs/cloudflare": adapter, ...(originProfile === "app" ? { effect: "4.0.0-rc.112" } : {}) }, devDependencies: { "eslint-config-next": eslint, vitest: "5.0.3", "@egeria-systems/standards": "0.3.0" },
        scripts: { typecheck: originProfile === "app" ? "next typegen && tsc --noEmit && node scripts/check-application-boundaries.mjs" : "next typegen && tsc --noEmit" } };
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, manifest), `${lock}-next-${next}-standards-0.3.0${next === "16.5.2" ? "-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3" : ""}`);
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, { ...manifest, dependencies: { ...manifest.dependencies, next: `^${next}` } }), undefined);
      for (const vitest of [undefined, "4.1.10", "4.1.11", "5.0.0", "5.0.1", "5.0.2", "^5.0.3"]) assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, { ...manifest, devDependencies: { ...manifest.devDependencies, vitest } }), undefined);
      for (const section of ["dependencies", "devDependencies"]) {
        const key = section === "dependencies" ? "next" : "eslint-config-next";
        assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(identity, { ...manifest, [section]: { ...manifest[section], [key]: "16.3.1" } }), undefined);
      }
    }
  }
  for (const vitest of ["4.1.10", "4.1.11"]) assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ originProfile: "app", recipeVersion: "0.1.0" }, { dependencies: { next: "16.3.3", effect: "4.0.0-rc.112" }, devDependencies: { "eslint-config-next": "16.3.3", vitest } }), undefined);
});


test("public generation accepts only a contact selection and refuses credentials before writes", async () => {
  const settings = true;
  await withTestRoot(async owner => {
    const destination = join(owner, "contact-valid");
    const fake = createFakeVerifier();
    const generated = await core.generateProject({ request: { ...request(), contactFormWeb3Forms: settings }, destination, verifier: fake.verifier });
    assertSuccess(generated);
    const project = core.parseProjectYaml(await readFile(join(destination, ".egeria/project.yaml"), "utf8"));
    assertSuccess(project);
    assert.equal(project.value.capabilitySettings["contact-form-web3forms"], undefined);
    assert.ok(project.value.selectedCapabilities.includes("contact-form-web3forms"));
  });
  for (const settings of [undefined, false, { accessKey: "00000000-0000-4000-8000-000000000001" }, {accessKey: "invalid-form-identifier"}, {accessKey: "00000000-0000-4000-8000-000000000001", endpoint: "private-endpoint"}]) {
    await withTestRoot(async owner => {
      const destination = join(owner, "contact-invalid");
      const fake = createFakeVerifier();
      const result = await core.generateProject({ request: { ...request(), contactFormWeb3Forms: settings }, destination, verifier: fake.verifier });
      assertFailure(result, "PROJECT_GENERATION_REQUEST_INVALID");
      assert.deepEqual(fake.calls, []);
      assert.equal(await exists(destination), false);
      assert.doesNotMatch(JSON.stringify(result.issues), /invalid-form-identifier|private-endpoint/);
    });
  }
});


test("security lock selection requires complete exact recipe manifests", async () => {
  const selectedVersions = new Set();
  for (const [profile, options, expected] of [
    ["portfolio", {}, "portfolio-0.12.0-next-16.5.2"],
    ["site", {}, "site-0.13.0-next-16.5.2"],
    ["app", {}, "app-0.3.0-next-16.5.2"],
    ["app", { applicationPersistence: true }, "app-0.2.7-persistence-next-16.5.2"],
    ["portfolio", { transactionalEmailResend: true }, "portfolio-0.11.7-foundation-next-16.5.2"],
    ["site", { transactionalEmailResend: true }, "app-0.2.7-next-16.5.2"],
  ]) {
    const request = { profile, projectName: "security-graph", displayName: "Security Graph", packageVersions: core.verifiedCapabilityPackageVersions, ...options };
    const rendered = assertSuccess(await core.renderSkeleton(request));
    const manifestBytes = rendered.files.find(({ path }) => path === "apps/web/package.json").content;
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
    assert.equal(rendered.project.schemaVersion, "2.0.0");
    assert.equal(rendered.project.recipeVersion, { portfolio: "0.12.0", site: "0.13.0", app: "0.3.0" }[profile]);
    assert.equal(manifest.dependencies.next, "16.5.2");
    assert.equal(manifest.devDependencies["eslint-config-next"], profile === "portfolio" ? "16.3.0" : "16.3.3");
    assert.equal(manifest.devDependencies.vitest, "5.0.3");
    assert.equal(manifest.dependencies.effect, profile === "app" || options.transactionalEmailResend ? "4.0.0-rc.112" : undefined);
    const selected = recipeLockfiles.resolveRenderedRecipeLockfileVersion(rendered);
    assert.equal(selected, expected + "-standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3");
    for (const section of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      const member = { ...manifest[section], "@egeria-systems/standards": "0.1.0" };
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, [section]: member }), undefined);
    }
    const expectedPath = resolve(packageRoot, "lockfiles/web-recipe-" + expected + "/pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml");
    assert.equal(fileURLToPath(recipeLockfiles.createRecipeLockfileUrl(selected)), expectedPath);
    const bytes = await readFile(expectedPath);
    const lock = parseYaml(bytes.toString("utf8"));
    const workspace = parseYaml(new TextDecoder().decode(rendered.files.find(({ path }) => path === "pnpm-workspace.yaml").content));
    assert.deepEqual(lock.overrides, workspace.overrides);
    for (const [selector, fixed, previous] of [
      ["semver@>=6.0.0 <6.3.2", "6.3.2", "6.3.1"],
      ["semver@>=7.0.0 <7.8.6", "7.8.6", "7.8.5"],
    ]) {
      assert.equal(workspace.overrides[selector], fixed);
      assert.ok(lock.packages["semver@" + fixed]);
      assert.equal(lock.packages["semver@" + previous], undefined);
    }
    for (const patched of ["next@16.5.2", "fast-uri@3.1.9", "brace-expansion@1.1.21", "glob@15.0.5", "js-yaml@4.3.3", "cross-spawn@7.1.1", "minimatch@11.0.25", "parse5@8.1.1", "entities@9.0.0", "minimatch@3.1.5", "@isaacs/nonrecursive-glob-match@1.1.13", "terser@5.51.3", "ws@8.23.4", "brace-expansion@5.1.6", "body-parser@2.4.0", "undici@6.29.2", "undici@7.30.4", "undici@8.14.1", "zod@4.6.7", "qs@6.16.1", "content-type@2.1.0"]) assert.ok(lock.packages[patched]);
    for (const old of ["glob@14.0.6", "ws@8.23.0", "js-yaml@4.3.2", "glob@14.0.3", "cross-spawn@7.0.6", "cross-spawn@7.1.0", "minimatch@11.0.4", "minimatch@11.0.5", "minimatch@11.0.8", "minimatch@11.0.10", "parse5@8.0.1", "entities@8.0.0", "@isaacs/nonrecursive-glob-match@1.0.3", "terser@5.36.0", "terser@5.49.2", "ws@8.21.0", "next@16.3.3", "next@16.4.5", "undici@6.29.1", "undici@7.30.1", "undici@8.12.2", "fast-uri@3.1.6", "fast-uri@3.1.7", "brace-expansion@1.1.18", "brace-expansion@2.1.4", "brace-expansion@5.0.9", "undici@7.29.0", "undici@8.10.0", "fast-uri@3.1.8", "body-parser@2.3.0", "undici@6.29.0", "undici@7.29.1", "undici@8.10.2", "zod@4.4.3", "zod@4.6.5", "zod@4.6.6", "qs@6.16.0", "content-type@2.0.0", "content-type@2.0.2"]) assert.equal(lock.packages[old], undefined);
    for (const [section, key] of [["dependencies", "next"], ["devDependencies", "eslint-config-next"], ["devDependencies", "vitest"], ["dependencies", "effect"], ...(options.applicationPersistence ? [["dependencies", "drizzle-orm"], ["devDependencies", "drizzle-kit"], ["devDependencies", "@cloudflare/workers-types"]] : [])]) {
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(rendered.project, { ...manifest, [section]: { ...manifest[section], [key]: "9.9.9" } }), undefined);
    }
    assert.equal(recipeLockfiles.resolveRecipeLockfileVersion({ ...rendered.project, recipeVersion: "0.99.0" }, manifest), undefined);
    const archivedRequest = { ...request, packageVersions: { ...request.packageVersions, standards: "0.1.0" } };
    const archivedContext = withStandardsView(createGenerationRenderingContext(options.applicationPersistence, options.transactionalEmailResend), "legacy");
    const legacy = assertSuccess(await core.renderSkeleton(archivedRequest, archivedContext));
    const currentLegacy = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...archivedContext, retainDependencyPolicy: currentLegacyDependencyPolicy,
    }));
    const viteLegacy = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...archivedContext, retainDependencyPolicy: currentViteDependencyPolicy,
    }));
    const freshLegacyContext = withCurrentDependencyPolicy(archivedContext);
    const freshReleasedContext = withCurrentDependencyPolicy(createGenerationRenderingContext(options.applicationPersistence, options.transactionalEmailResend));
    const freshLegacy = assertSuccess(await core.renderSkeleton(archivedRequest, freshLegacyContext));
    const minimatchLegacy = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...freshLegacyContext, retainDependencyPolicy: currentMinimatchDependencyPolicy,
    }));
    const minimatchReleased = assertSuccess(await core.renderSkeleton(request, {
      ...freshReleasedContext, retainDependencyPolicy: currentMinimatchDependencyPolicy,
    }));
    const parse5Legacy = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...freshLegacyContext, retainDependencyPolicy: currentParse5DependencyPolicy,
    }));
    const parse5Released = assertSuccess(await core.renderSkeleton(request, {
      ...freshReleasedContext, retainDependencyPolicy: currentParse5DependencyPolicy,
    }));
    const nextLegacy = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...freshLegacyContext, retainDependencyPolicy: currentNextDependencyPolicy,
    }));
    const nextReleased = assertSuccess(await core.renderSkeleton(request, {
      ...freshReleasedContext, retainDependencyPolicy: currentNextDependencyPolicy,
    }));
    const viteReleased = assertSuccess(await core.renderSkeleton(request, {
      ...createGenerationRenderingContext(options.applicationPersistence, options.transactionalEmailResend),
      retainDependencyPolicy: currentViteDependencyPolicy,
    }));
    const semverReleased = assertSuccess(await core.renderSkeleton(request,
      createGenerationRenderingContext(options.applicationPersistence, options.transactionalEmailResend)));
    const historical = assertSuccess(await core.renderSkeleton(archivedRequest, { ...archivedContext, retainDependencyPolicy: true }));
    const previous = assertSuccess(await core.renderSkeleton(archivedRequest, {
      ...archivedContext,
      retainDependencyPolicy: "glob-14.0.6-cross-spawn-7.1.0",
    }));
    const precedingReleased = assertSuccess(await core.renderSkeleton(request, {
      ...createGenerationRenderingContext(options.applicationPersistence, options.transactionalEmailResend),
      retainDependencyPolicy: "semver-6.3.1-7.8.5",
    }));
    const patchHash = "d8cdccb9238222bf8cb2083d825d769be44e443b20c053fb38d44637ee6b9fca";
    const patchedGlob = `14.0.6(patch_hash=${patchHash})`;
    const renewedGlob = `15.0.5(patch_hash=${patchHash})`;
    for (const [view, suffix, glob, spawn] of [
      [rendered, ".standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3", renewedGlob, "7.1.1"],
      [freshLegacy, ".standards-0.1.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3", renewedGlob, "7.1.1"],
      [minimatchReleased, ".standards-0.3.0-parse5-8.1.1-minimatch-11.0.25", patchedGlob, "7.1.1"],
      [minimatchLegacy, ".standards-0.1.0-parse5-8.1.1-minimatch-11.0.25", patchedGlob, "7.1.1"],
      [parse5Released, ".standards-0.3.0-parse5-8.1.1-minimatch-11.0.10", patchedGlob, "7.1.1"],
      [parse5Legacy, ".standards-0.1.0-parse5-8.1.1-minimatch-11.0.10", patchedGlob, "7.1.1"],
      [nextReleased, ".standards-0.3.0", patchedGlob, "7.1.1"],
      [nextLegacy, ".standards-0.1.0", patchedGlob, "7.1.1"],
      [viteReleased, ".standards-0.3.0-vite-8.2.6", patchedGlob, "7.1.1"],
      [viteLegacy, ".standards-0.1.0-vite-8.2.6", patchedGlob, "7.1.1"],
      [semverReleased, ".standards-0.3.0", patchedGlob, "7.1.1"],
      [precedingReleased, ".standards-0.3.0-semver-6.3.1-7.8.5", patchedGlob, "7.1.1"],
      [legacy, "", patchedGlob, "7.1.1"],
      [currentLegacy, ".standards-0.1.0-semver-6.3.2-7.8.6", patchedGlob, "7.1.1"],
      [previous, ".glob-14.0.6-cross-spawn-7.1.0", patchedGlob, "7.1.0"],
      [historical, ".glob-14.0.3-cross-spawn-7.0.6", "14.0.3", "7.0.6"],
    ]) {
      const fresh = view === rendered || view === freshLegacy;
      const currentMatcher = fresh || view === minimatchReleased || view === minimatchLegacy;
      const retainedParse5 = view === parse5Released || view === parse5Legacy;
      const renewedAdapter = currentMatcher || retainedParse5 || view === nextReleased || view === nextLegacy;
      const matcher = currentMatcher ? "11.0.25" : retainedParse5 ? "11.0.10" : "11.0.8";
      const base = renewedAdapter ? expected : expected.replace("-next-16.5.2", "-next-16.4.5");
      const version = suffix === "" ? base : base + "-" + suffix.slice(1);
      const viewManifest = view.files.find(file => file.path === "apps/web/package.json").content;
      const policy = view.files.find(file => file.path === "pnpm-workspace.yaml").content;
      assert.equal(recipeLockfiles.resolveRecipeLockfileVersion(view.project, JSON.parse(new TextDecoder().decode(viewManifest)), policy), version);
      selectedVersions.add(version);
      await withTestRoot(async root => {
        await mkdir(join(root, "apps/web"), { recursive: true });
        await writeFile(join(root, "apps/web/package.json"), viewManifest);
        await writeFile(join(root, "pnpm-workspace.yaml"), policy);
        assertSuccess(await verifierModule.prepareLockfile(root, view.project));
        const actual = await readFile(join(root, "pnpm-lock.yaml"));
        const file = "pnpm-lock" + suffix + ".yaml";
        assert.equal(fileURLToPath(recipeLockfiles.createRecipeLockfileUrl(version)), resolve(packageRoot, "lockfiles/web-recipe-" + base, file));
        assert.deepEqual(actual, await readFile(resolve(packageRoot, "lockfiles/web-recipe-" + base, file)));
        const { packages, snapshots, overrides, patchedDependencies } = parseYaml(actual.toString());
        assert.deepEqual(overrides, parseYaml(new TextDecoder().decode(policy)).overrides);
        if (view === currentLegacy) {
          assert.deepEqual(policy, semverReleased.files.find(file => file.path === "pnpm-workspace.yaml").content);
        }
        if (view === viteLegacy) {
          assert.deepEqual(policy, viteReleased.files.find(file => file.path === "pnpm-workspace.yaml").content);
        }
        if (view === nextLegacy) {
          assert.deepEqual(policy, nextReleased.files.find(file => file.path === "pnpm-workspace.yaml").content);
        }
        if (view === freshLegacy) {
          assert.deepEqual(policy, rendered.files.find(file => file.path === "pnpm-workspace.yaml").content);
        }
        if (renewedAdapter || [currentLegacy, viteLegacy, viteReleased].includes(view)) {
          for (const [fixed, preceding] of [["6.3.2", "6.3.1"], ["7.8.6", "7.8.5"]]) {
            assert.ok(packages["semver@" + fixed]);
            assert.equal(packages["semver@" + preceding], undefined);
          }
        }
        if (renewedAdapter || [viteReleased, viteLegacy].includes(view)) {
          const viteSnapshots = Object.entries(snapshots).filter(([key]) => key === "vite@8.2.6" || key.startsWith("vite@8.2.6("));
          assert.ok(viteSnapshots.length, "the current lock includes Vite snapshots");
          for (const [, { dependencies }] of viteSnapshots) {
            assert.equal(dependencies.rolldown, "1.2.19");
            assert.equal(dependencies.postcss, "8.5.26");
          }
          const optionalBindings = snapshots["rolldown@1.2.19"]?.optionalDependencies;
          assert.equal(optionalBindings?.["@rolldown/binding-linux-x64-gnu"], "1.2.19");
          assert.equal(optionalBindings?.["@rolldown/binding-wasm32-wasi"], "1.2.19");
          assert.equal(packages["vite@8.2.4"], undefined);
        }
        if (view !== historical) {
          assert.equal(patchedDependencies[fresh ? "glob@15.0.5" : "glob@14.0.6"], patchHash);
          assert.equal(snapshots["glob@" + glob].dependencies.minimatch, matcher);
        }
        if (currentMatcher || retainedParse5) {
          assert.equal(overrides[`minimatch@>=7.0.0 <${matcher}`], matcher);
          assert.equal(overrides["parse5@>=8.0.0 <8.1.1"], "8.1.1");
          assert.ok(packages["parse5@8.1.1"]);
          assert.ok(packages["entities@9.0.0"]);
          assert.equal(packages["parse5@8.0.1"], undefined);
          assert.equal(packages["entities@8.0.0"], undefined);
          assert.equal(packages["minimatch@11.0.8"], undefined);
          assert.equal(snapshots["parse5@8.1.1"].dependencies.entities, "9.0.0");
          const jsdom = Object.entries(snapshots).filter(([key]) => key === "jsdom@30.0.1" || key.startsWith("jsdom@30.0.1("));
          assert.ok(jsdom.length);
          for (const [, entry] of jsdom) assert.equal(entry.dependencies.parse5, "8.1.1");
        } else if (renewedAdapter) {
          assert.ok(packages["parse5@8.0.1"]);
          assert.ok(packages["entities@8.0.0"]);
          assert.equal(overrides["minimatch@>=7.0.0 <11.0.8"], "11.0.8");
          assert.equal(overrides["parse5@>=8.0.0 <8.1.1"], undefined);
        }
        if (renewedAdapter) {
          assert.equal(packages["@node-minify/core@9.0.2"], undefined);
          assert.equal(packages["@opennextjs/cloudflare@1.20.12"], undefined);
          for (const currentPackage of ["@opennextjs/cloudflare@1.20.20", "@opennextjs/aws@4.2.2",
            "@node-minify/core@10.5.0", "@node-minify/utils@10.5.0", "fast-glob@3.3.3", "micromatch@4.0.8", "picomatch@2.3.2", "braces@3.0.3"]) assert.ok(packages[currentPackage], currentPackage);
        }
        for (const [parent, child, value] of [
          ...(renewedAdapter ? [["@opennextjs/cloudflare@1.20.20", "glob", glob]]
            : [["@node-minify/core@9.0.2", "glob", glob], ["@opennextjs/cloudflare@1.20.12", "glob", glob]]),
          ["eslint@9.39.5", "cross-spawn", spawn],
          ...(view !== historical ? [
            ["@typescript-eslint/typescript-estree@8.66.0", "minimatch", matcher],
            [renewedAdapter ? "@node-minify/terser@10.5.0" : "@node-minify/terser@9.0.1", "terser", "5.51.3"],
            ["miniflare@5.20261006.0-alpha", "ws", fresh ? "8.23.4" : "8.23.0"],
            ["@eslint/eslintrc@3.3.6", "js-yaml", fresh ? "4.3.3" : "4.3.2"],
          ] : []),
        ]) {
          const installed = Object.entries(snapshots).filter(([key]) => key === parent || key.startsWith(parent + "("));
          assert.ok(installed.length, parent);
          for (const [, entry] of installed) assert.equal(entry.dependencies[child], value, parent);
        }
      });
    }
  }
  assert.deepEqual(
    [...selectedVersions].sort(),
    [...recipeLockfiles.supportedRecipeLockfileVersions].sort(),
    "rendered recipe cases cover every supported lockfile version",
  );
});


test("installed released dependency controls select the matching Vite and semver policy", async context => {
  const root = new URL("../../../fixtures/generated/app-0.3.0-next-16.5.2/", import.meta.url);
  const [project, manifest, stateSource] = await Promise.all(
    [".egeria/project.yaml", "apps/web/package.json", ".egeria/state.json"]
      .map(path => readFile(new URL(path, root), "utf8")),
  );
  const state = JSON.parse(stateSource);
  const priorWorkspace = "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123";
  const priorLock = "sha256:158665a26fa72aeddbabf694f7bd7ab3d996f1af088383850e13ba178485ebb1";
  const semverWorkspace = "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf";
  const semverLock = "sha256:a8f95dc8eb709f4999557d7798d4d29904ccce2e40ee8b4e485eef49a00f22bc";
  const viteWorkspace = "sha256:3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db";
  const viteLock = "sha256:73b4b9501397f120a1b8f74797e5f17f467578e80c2642109ff32f3bb44fb13d";
  const nextWorkspace = "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9";
  const nextLock = "sha256:d05f6aea1f05dd740374f82ef5e0445e1c39345f2f3aef56f1cae2254eddca29";
  const renewedWorkspace = "sha256:d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233";
  const renewedLock = "sha256:3874d51be12fe452b7ca88a82f65735f030855a36288949eafcf698d18d93d4d";
  const recorded = (workspace, lock, next = "16.4.5") => ({
    ...state,
    installedCapabilities: state.installedCapabilities.map(capability => capability.identifier === "deployment-cloudflare"
      ? { ...capability, version: next === "16.5.2" ? "0.13.1" : "0.13.0" } : capability),
    managedSurfaces: state.managedSurfaces.map(surface => {
      if (surface.identifier === "builder-web-package-next") return { ...surface, fingerprint: core.fingerprintJsonValue(next) };
      if (surface.identifier === "deployment-cloudflare-package") return { ...surface, fingerprint: core.fingerprintJsonValue(next === "16.5.2" ? "1.20.20" : "1.20.12") };
      if (surface.path === "pnpm-workspace.yaml") return { ...surface, fingerprint: workspace };
      if (surface.path === "pnpm-lock.yaml") return { ...surface, fingerprint: lock };
      return surface;
    }),
  });

  for (const [name, workspace, lock, versionSuffix, retained, next = "16.4.5"] of [
    ["preceding released", priorWorkspace, priorLock, "-semver-6.3.1-7.8.5", "semver-6.3.1-7.8.5"],
    ["semver-fixed released", semverWorkspace, semverLock, "", undefined],
    ["Vite-fixed released", viteWorkspace, viteLock, "-vite-8.2.6", currentViteDependencyPolicy],
    ["Next-fixed released", nextWorkspace, nextLock, "", currentNextDependencyPolicy, "16.5.2"],
    ["Parse5-fixed released", renewedWorkspace, renewedLock, "-parse5-8.1.1-minimatch-11.0.10", currentParse5DependencyPolicy, "16.5.2"],
    ["Minimatch-fixed released", "sha256:631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad",
      "sha256:39c9c031f1d47243363f45557134d97fdf277e35c8a1979349d1e01d79c2f0eb", "-parse5-8.1.1-minimatch-11.0.25", currentMinimatchDependencyPolicy, "16.5.2"],
    ["Glob-fixed released", "sha256:374bc230ef12309e54747efde2c6fb45b0290a251e6ad155f6b139703e4e0d55",
      "sha256:edb8b063a7e79047af489a1c74bc3fbc2bb8af1f3e341f7da738e5c2ea1e918f", "-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3", currentGlobDependencyPolicy, "16.5.2"],
  ]) {
    await context.test(name + " reconstructs its own workspace and lock", async () => {
      const input = recorded(workspace, lock, next);
      const reader = core.createInMemoryRepositoryReader({
        ".egeria/project.yaml": project,
        ".egeria/state.json": core.serializeStateJson(input),
        "apps/web/package.json": JSON.stringify({ ...JSON.parse(manifest), dependencies: { ...JSON.parse(manifest).dependencies, next, "@opennextjs/cloudflare": next === "16.5.2" ? "1.20.20" : "1.20.12" } }),
      });
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader));
      assert.equal(snapshot.renderingContext.retainDependencyPolicy, retained);
      const version = recipeLockfiles.installedRecipeLockfileVersion(input);
      assert.equal(version, `app-0.3.0-next-${next}-standards-0.3.0${versionSuffix}`);
      assert.equal(core.fingerprintFileContent(await readFile(recipeLockfiles.createRecipeLockfileUrl(version))), lock);
      const rendered = assertSuccess(await core.renderSkeleton({
        profile: "app", projectName: "installed-security-graph", displayName: "Installed Security Graph",
        packageVersions: core.verifiedCapabilityPackageVersions,
      }, snapshot.renderingContext));
      assert.equal(core.fingerprintFileContent(rendered.files.find(file => file.path === "pnpm-workspace.yaml").content), workspace);
      assert.equal(recipeLockfiles.resolveRenderedRecipeLockfileVersion(rendered), version);
    });
  }

  await context.test("known crossed policies and recipe families refuse", () => {
    for (const [workspace, lock, next = "16.4.5"] of [
      [nextWorkspace, nextLock],
      [nextWorkspace, renewedLock, "16.5.2"],
      [renewedWorkspace, nextLock, "16.5.2"],
      [renewedWorkspace, "sha256:89aa3163cb9e8ef45501732d56159edee9c29dc1f33d3893d01a2bd8518eb79c", "16.5.2"],
      [viteWorkspace, viteLock, "16.5.2"],
      [nextWorkspace, viteLock, "16.5.2"],
      [viteWorkspace, nextLock],
      [nextWorkspace, "sha256:e141c18f591a082e3aef056e252dcd963179e1ccceb0d14a83e54c266a6b91c4", "16.5.2"],
      [semverWorkspace, viteLock],
      [viteWorkspace, semverLock],
      [viteWorkspace, "sha256:88af557e1624734d78fc7bf7ae747909ba36100e651241e7b009a93164817446"],
      [viteWorkspace, "sha256:bc8944ad4add6ec74f6f555b07ad3851bd992f83d003957421a5864584ac3300"],
      [priorWorkspace, semverLock],
      [semverWorkspace, priorLock],
      [semverWorkspace, "sha256:ed8510f8368089e710a4bd4c8c016470994e6fce2879ca9ea6957ce36891b344"],
      [priorWorkspace, "sha256:c4963934406dafcc0524b61e7af415b3f21ffddf4884a21df72006b8a5e4f053"],
    ]) {
      assert.equal(recipeLockfiles.installedRecipeLockfileVersion(recorded(workspace, lock, next)), undefined, workspace + " / " + lock);
    }
  });
  await context.test("a custom lock remains valid under a recognized workspace", () => {
    const custom = core.fingerprintFileContent(Buffer.from("custom dependency lock"));
    assert.equal(recipeLockfiles.installedRecipeLockfileVersion(recorded(semverWorkspace, custom)),
      "app-0.3.0-next-16.4.5-standards-0.3.0");
    assert.equal(recipeLockfiles.installedRecipeLockfileVersion(recorded(viteWorkspace, custom)),
      "app-0.3.0-next-16.4.5-standards-0.3.0-vite-8.2.6");
    assert.equal(recipeLockfiles.installedRecipeLockfileVersion(recorded(nextWorkspace, custom, "16.5.2")),
      "app-0.3.0-next-16.5.2-standards-0.3.0");
    assert.equal(recipeLockfiles.installedRecipeLockfileVersion(recorded(renewedWorkspace, custom, "16.5.2")),
      "app-0.3.0-next-16.5.2-standards-0.3.0-parse5-8.1.1-minimatch-11.0.10");
  });
});

test("installed legacy dependency controls select their exact workspace and lock", async context => {
  const { readArchivedGeneratedFixture } = await import("../../../tests/helpers/installed-fixture-ancestor.mjs");
  const archive = await readArchivedGeneratedFixture("app");
  const text = path => new TextDecoder().decode(archive.get(path));
  const project = text(".egeria/project.yaml");
  const manifest = text("apps/web/package.json");
  const state = JSON.parse(text(".egeria/state.json"));
  const currentState = JSON.parse(await readFile(new URL(
    "../../../fixtures/generated/app-0.3.0-next-16.5.2/.egeria/state.json", import.meta.url,
  ), "utf8"));
  const patch = currentState.managedSurfaces.find(({ path }) => path === "patches/glob-unbundled-entries.patch");
  assert.ok(patch);
  const previousWorkspace = "sha256:d2d778675e50a17d6aab90faaa70bd0fa761f71e87a3ecb0df019707685d5e41";
  const previousLock = "sha256:f4d6328477b11be1cfb1cd1656d7f9751ffe274e272af1a7b11f2a0639d1f523";
  const precedingWorkspace = "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123";
  const precedingLock = "sha256:dcfc7c3371e3ece8a27a92379d1ffa2016348936b305f9203c247a4f3b39936c";
  const currentWorkspace = "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf";
  const currentLock = "sha256:8979901f2b766cd8f391eede41158de50578007e50d5acde288c366257056ccf";
  const currentReleasedLock = "sha256:a8f95dc8eb709f4999557d7798d4d29904ccce2e40ee8b4e485eef49a00f22bc";
  const currentSiteLock = "sha256:9737f014bbf801b4171fc17aa8df34fad52a0e97b0c1bc5edca411f6563ef9c5";
  const nextWorkspace = "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9";
  const nextLock = "sha256:e141c18f591a082e3aef056e252dcd963179e1ccceb0d14a83e54c266a6b91c4";
  const renewedWorkspace = "sha256:d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233";
  const renewedLock = "sha256:89aa3163cb9e8ef45501732d56159edee9c29dc1f33d3893d01a2bd8518eb79c";
  const installed = (workspace, lock, next = "16.4.5") => ({
    ...state,
    installedCapabilities: state.installedCapabilities.map(capability => capability.identifier === "deployment-cloudflare"
      ? { ...capability, version: next === "16.5.2" ? "0.9.1" : "0.9.0" } : capability),
    managedSurfaces: [...state.managedSurfaces, patch].map(surface => {
      if (surface.identifier === "builder-web-package-next") return { ...surface, fingerprint: core.fingerprintJsonValue(next) };
      if (surface.identifier === "deployment-cloudflare-package") return { ...surface, fingerprint: core.fingerprintJsonValue(next === "16.5.2" ? "1.20.20" : "1.20.12") };
      if (surface.path === "pnpm-workspace.yaml") return { ...surface, fingerprint: workspace };
      if (surface.path === "pnpm-lock.yaml") return { ...surface, fingerprint: lock };
      return surface;
    }),
  });
  const readSnapshot = (installedState, next = "16.4.5") => core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({
    ".egeria/project.yaml": project,
    ".egeria/state.json": core.serializeStateJson(installedState),
    "apps/web/package.json": JSON.stringify({ ...JSON.parse(manifest), dependencies: { ...JSON.parse(manifest).dependencies, next, "@opennextjs/cloudflare": next === "16.5.2" ? "1.20.20" : "1.20.12" } }),
  }));

  for (const [name, workspace, lock, suffix, retained, next = "16.4.5"] of [
    ["previous cross-spawn", previousWorkspace, previousLock, "-glob-14.0.6-cross-spawn-7.1.0", "glob-14.0.6-cross-spawn-7.1.0"],
    ["preceding legacy", precedingWorkspace, precedingLock, "", undefined],
    ["semver-fixed legacy", currentWorkspace, currentLock, "-standards-0.1.0-semver-6.3.2-7.8.6", currentLegacyDependencyPolicy],
    ["Vite-fixed legacy", "sha256:3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db",
      "sha256:88af557e1624734d78fc7bf7ae747909ba36100e651241e7b009a93164817446", "-standards-0.1.0-vite-8.2.6", currentViteDependencyPolicy],
    ["Next-fixed legacy", nextWorkspace, nextLock, "-standards-0.1.0", currentNextDependencyPolicy, "16.5.2"],
    ["Parse5-fixed legacy", renewedWorkspace, renewedLock, "-standards-0.1.0-parse5-8.1.1-minimatch-11.0.10", currentParse5DependencyPolicy, "16.5.2"],
    ["Minimatch-fixed legacy", "sha256:631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad",
      "sha256:178e5b5a3fea2503c4fb4731a40bee717320a2a2a05fe550b2c8521c367c9588", "-standards-0.1.0-parse5-8.1.1-minimatch-11.0.25", currentMinimatchDependencyPolicy, "16.5.2"],
    ["Glob-fixed legacy", "sha256:374bc230ef12309e54747efde2c6fb45b0290a251e6ad155f6b139703e4e0d55",
      "sha256:d3b8be7e2b4b823dc413bdf4ac5619ce90950a88500e30d933a12fd7c6e91cc3", "-standards-0.1.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3", currentGlobDependencyPolicy, "16.5.2"],
  ]) {
    await context.test(name + " reconstructs its exact installed choice", async () => {
      const input = installed(workspace, lock, next);
      const snapshot = assertSuccess(await readSnapshot(input, next));
      assert.equal(snapshot.renderingContext.retainDependencyPolicy, retained);
      const version = recipeLockfiles.installedRecipeLockfileVersion(input);
      assert.equal(version, `app-0.3.0-next-${next}${suffix}`);
      assert.equal(core.fingerprintFileContent(await readFile(recipeLockfiles.createRecipeLockfileUrl(version))), lock);
      const rendered = assertSuccess(await core.renderSkeleton({
        profile: "app", projectName: "installed-legacy-controls", displayName: "Installed Legacy Controls",
        packageVersions: { ...core.verifiedCapabilityPackageVersions, standards: "0.1.0" },
      }, snapshot.renderingContext));
      assert.equal(core.fingerprintFileContent(rendered.files.find(file => file.path === "pnpm-workspace.yaml").content), workspace);
      assert.equal(recipeLockfiles.resolveRenderedRecipeLockfileVersion(rendered), version);
    });
  }

  await context.test("known crossed legacy policies, Standards views and recipe families refuse", async () => {
    for (const [workspace, lock, next = "16.4.5"] of [
      [nextWorkspace, nextLock],
      [nextWorkspace, renewedLock, "16.5.2"],
      [renewedWorkspace, nextLock, "16.5.2"],
      [renewedWorkspace, "sha256:3874d51be12fe452b7ca88a82f65735f030855a36288949eafcf698d18d93d4d", "16.5.2"],
      [nextWorkspace, currentLock, "16.5.2"],
      [currentWorkspace, nextLock],
      [nextWorkspace, "sha256:d05f6aea1f05dd740374f82ef5e0445e1c39345f2f3aef56f1cae2254eddca29", "16.5.2"],
      [previousWorkspace, precedingLock],
      [precedingWorkspace, currentLock],
      [currentWorkspace, precedingLock],
      [currentWorkspace, currentReleasedLock],
      [currentWorkspace, currentSiteLock],
    ]) {
      const input = installed(workspace, lock, next);
      assert.equal(recipeLockfiles.installedRecipeLockfileVersion(input), undefined);
      const snapshot = await readSnapshot(input, next);
      assert.equal(snapshot.issues?.[0]?.code, "PROJECT_INSPECTION_INVALID");
    }
  });
});


test("environment booking generation passes writer admission and records exact verified controls", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  for (const [profile, mode] of [["portfolio", "link"], ["site", "popup"], ["app", "inline"]]) {
    await withTestRoot(async owner => {
      const composed = profile === "site";
      const checks = profile === "app" ? [...generatedChecks, "worker-integration"] : generatedChecks;
      const verifier = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
      const result = assertSuccess(await core.generateProject({
        request: { profile, projectName: "booking-environment", displayName: "Booking Environment", bookingCalendly: { mode }, ...(composed ? { multilingual: true, contactFormWeb3Forms: true } : {}) },
        destination: join(owner, profile), verifier: verifier.verifier, renderingContext,
      }));
      assert.equal(result.state.schemaVersion, "2.0.0");
      assert.equal(result.state.installedCapabilities.find(({ identifier }) => identifier === "booking-calendly")?.version, "0.2.0");
      assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
      const reader = core.createFileSystemRepositoryReader(result.destination);
      const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, renderingContext));
      const project = assertSuccess(core.parseProjectYaml((await reader.readText(".egeria/project.yaml")).content, "2.0.0"));
      assert.deepEqual(project.capabilitySettings, { "booking-calendly": { mode } });
      assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
    });
  }
});


test("environment email generation requires Worker verification and reads the actual installed tuple", async () => {
  for (const [profile, persistence] of [["portfolio", false], ["site", false], ["app", false], ["app", true]]) {
    const complete = persistence ? core.persistenceGenerationVerificationChecks : core.appGenerationVerificationChecks;
    for (const checks of [complete.filter(check => check !== "worker-integration"), complete]) {
      await withTestRoot(async owner => {
        const verifier = createFakeVerifier({ verify: async () => ({ ok: true, value: { checks } }) });
        const destination = join(owner, "email-environment");
        const result = await core.generateProject({
          request: { profile, projectName: "email-environment", displayName: "Email Environment", transactionalEmailResend: true, ...(persistence ? { applicationPersistence: true } : {}) },
          destination, verifier: verifier.verifier, renderingContext: core.createApplicationEnvironmentRenderingContext(persistence),
        });
        if (!checks.includes("worker-integration")) {
          assert.equal(result.ok, false);
          assert.equal(result.issues[0].code, "GENERATED_VERIFICATION_INVALID");
          assert.equal(await exists(destination), false);
          return;
        }
        const generated = assertSuccess(result);
        assert.equal(generated.state.installedCapabilities.find(value => value.identifier === "transactional-email-resend").version, "0.2.0");
        assert.deepEqual(generated.state.lastSuccessfulVerification.checks, ["contracts", "pre-state-inference", ...complete, "post-state-inference"]);
        const reader = core.createFileSystemRepositoryReader(destination);
        const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(reader, core.createApplicationEnvironmentRenderingContext(!persistence)));
        assert.deepEqual(snapshot.renderingContext, withCurrentDependencyPolicy(core.createApplicationEnvironmentRenderingContext(persistence, true)));
        const inference = await core.inferRepository({ reader, catalog: snapshot.catalog, projectSchemaVersion: "2.0.0" });
        assert.equal(inference.state.kind, "valid");
        assert.ok(inference.capabilities.every(({ category }) => category === "confirmed"));
        assert.deepEqual(await core.doctorRepository({ reader, catalog: snapshot.catalog, profiles: snapshot.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
        assert.deepEqual(verifier.calls, ["prepare-lockfile", "verify-isolated-copy"]);
      });
    }
  }
});


test("the current verifier refuses missing environment controls and scripts before child commands", async () => {
  for (const mutation of ["missing-project", "retired-project", "missing-scripts", "wrong-script"]) {
    await withTestRoot(async owner => {
      const fakePnpm = await createFakePnpmExecutable(owner);
      const source = await createVerifierSource(owner);
      const rendered = assertSuccess(await core.renderSkeleton({ profile: "portfolio", projectName: "verifier-contract", displayName: "Verifier Contract", packageVersions: core.verifiedCapabilityPackageVersions }));
      const manifest = JSON.parse(new TextDecoder().decode(rendered.files.find(({ path }) => path === "apps/web/package.json").content));
      if (mutation === "missing-scripts") delete manifest.scripts["check:prepared-artifact"];
      if (mutation === "wrong-script") manifest.scripts["check:prepared-artifact"] = "node unrelated.mjs";
      await writeFile(join(source, "apps/web/package.json"), JSON.stringify(manifest));
      if (mutation === "missing-project") {
        await rm(join(source, ".egeria/project.yaml"));
      } else {
        await writeFile(join(source, ".egeria/project.yaml"), JSON.stringify({ ...rendered.project, ...(mutation === "retired-project" ? { schemaVersion: "1.0.0" } : {}) }));
      }
      const before = await snapshotFileBytes(source);
      const verifier = core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: fakePnpm.executable });
      assertFailure(await verifier.verifyInIsolatedCopy(source), "WORKER_INTEGRATION_INVALID");
      assert.deepEqual(await fakePnpm.readCalls(), [], mutation);
      assert.deepEqual(await snapshotFileBytes(source), before, mutation);
    });
  }
});
