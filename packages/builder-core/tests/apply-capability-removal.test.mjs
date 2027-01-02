import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { bookingBrowserSpecificationPath, contactBrowserSpecificationPath, localizedNavigationPaths, priorPresentationPaths, withPriorBookingBrowserSpecification, withPriorContactBrowserSpecification, withPriorFixturePresentation, withPriorLocalizedNavigation } from "../../../tests/helpers/installed-fixture-ancestor.mjs";
import { assertInstalledConsent, assertPriorContactApproval, readConsentView, withRetainedConsentView } from "./helpers/analytics-consent-view.mjs";
import { createGenerationRenderingContext } from "../dist/catalog/verified-package-versions.js";
import { createFileSystemCapabilityRemovalWriter } from "../dist/lifecycle/capability-removal-writer.js";
const currentRenderingContext = createGenerationRenderingContext();
const currentCohorts = [
  { label: "Current environment", generation: "environments", profiles: currentRenderingContext.profiles, versions: { portfolio: "0.12.0", site: "0.13.0", app: "0.3.0" } },
];


const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const core = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const stateSurfaces = await import(
  pathToFileURL(
    resolve(packageRoot, "dist/generation/builder-state-surfaces.js"),
  )
);
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const root = "/generated/project";
const completedAt = "2026-08-22T15:00:00.000Z";
const settings = Object.freeze({ mode: "popup" });
const analyticsSettings = Object.freeze({
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
});
const persistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...core.ordinaryGenerationVerificationChecks,
  "post-change-inference",
];
const git = Object.freeze({
  ok: true,
  identity: Object.freeze({
    root,
    revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/transactional-change",
    gitDirectory: "/generated/common/.git/worktrees/transactional-change",
    commonDirectory: "/generated/common/.git",
  }),
});

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function loadTextEntries(directory) {
  const entries = new Map();

  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolutePath = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile()) {
        entries.set(
          relative(directory, absolutePath).split(sep).join("/"),
          await readFile(absolutePath, "utf8"),
        );
      }
    }
  }

  await visit(directory);
  return entries;
}

async function installedEntries(profile, options = {}) {
  const cohort = currentCohorts.find(({ generation }) => generation === options.generation) ?? currentCohorts[0];
  const selectedVerificationChecks = profile === "app"
    ? core.appCapabilityAdditionPersistedVerificationChecks
    : persistedVerificationChecks;
  const includeBooking = options.booking ?? true;
  const includeMultilingual = options.multilingual ?? false;
  const includeAnalytics = options.analytics ?? false;
  const rendered = await core.renderSkeleton({
    profile,
    projectName: `${profile}-removal-test`,
    displayName: `${profile} removal test`,
    packageVersions: core.verifiedCapabilityPackageVersions,
    ...(includeBooking ? { bookingCalendly: settings } : {}),
    ...(includeMultilingual ? { multilingual: true } : {}),
    ...(includeAnalytics ? { analytics: analyticsSettings } : {}),
  }, cohort === undefined ? currentRenderingContext : { ...createGenerationRenderingContext(), profiles: cohort.profiles });
  assert.equal(rendered.ok, true, JSON.stringify(rendered.issues));

  const byteFiles = new Map(
    rendered.value.files.map(({ path, content }) => [path, content]),
  );
  if (options.vitestDeclaration !== undefined) {
    const manifest = JSON.parse(decoder.decode(byteFiles.get("apps/web/package.json")));
    manifest.devDependencies.vitest = options.vitestDeclaration;
    byteFiles.set("apps/web/package.json", encoder.encode(`${JSON.stringify(manifest)}\n`));
  }
  byteFiles.set(
    "pnpm-lock.yaml",
    new Uint8Array(
      await readFile(
        resolve(packageRoot, `lockfiles/web-recipe-${profile}-${cohort.versions[profile]}-next-16.4.5/pnpm-lock.standards-0.3.0.yaml`),
      ),
    ),
  );
  byteFiles.set(
    ".egeria/project.yaml",
    encoder.encode(core.serializeProjectYaml(rendered.value.project)),
  );
  const defaultMigrations = [
    ...(includeBooking ? ["add-booking-calendly-0-2-0"] : []),
    ...(includeMultilingual ? ["add-multilingual-0-1-1"] : []),
    ...(includeAnalytics ? ["add-analytics-0-2-0"] : []),
  ];
  const appliedMigrations = options.appliedMigrations ?? defaultMigrations;
  const additionMigrations = appliedMigrations.map((identifier, index) => ({
    schemaVersion: "1.0.0",
    identifier,
    kind: "migration",
    outcome: "succeeded",
    completedAt: `2026-08-21T15:00:0${index}.000Z`,
    fromBuilderVersion: "0.0.0",
    toBuilderVersion: "0.0.0",
    capabilities: rendered.value.resolved.capabilities
      .map(({ identifier: capabilityIdentifier }) => capabilityIdentifier)
      .sort(compareText),
    persistentDataAuthorizations: [],
    remainingKnownDrift: [],
    verificationChecks: selectedVerificationChecks,
  }));
  byteFiles.set(
    ".egeria/migrations.jsonl",
    encoder.encode(
      additionMigrations.map(core.serializeMigrationRecord).join(""),
    ),
  );

  const surfaces = core.materializeInstalledSurfaces({
    files: byteFiles,
    surfaces: [
      ...rendered.value.surfaces,
      ...stateSurfaces.createBuilderStateSurfaces(),
    ],
  });
  assert.equal(surfaces.ok, true, JSON.stringify(surfaces.issues));
  const state = {
    schemaVersion: "2.0.0",
    builderVersion: "0.0.0",
    projectSchemaVersion: "2.0.0",
    origin: { profile, recipeVersion: rendered.value.project.recipeVersion },
    installedCapabilities: core.createInstalledManifest(rendered.value.resolved),
    appliedMigrations,
    managedSurfaces: surfaces.value,
    ejections: [],
    compatibility: {
      node: "22.23.2",
      pnpm: "11.28.1",
      platformAdapter: "cloudflare-workers",
    },
    lastSuccessfulVerification: {
      kind: "capability-addition",
      checks: selectedVerificationChecks,
    },
  };
  const entries = new Map(
    [...byteFiles].map(([path, content]) => {
      try {
        return [path, decoder.decode(content)];
      } catch {
        return [path, { kind: "error", code: "FILE_ENCODING_INVALID" }];
      }
    }),
  );
  entries.set(".egeria/state.json", core.serializeStateJson(state));
  return entries;
}

function sourceMatchesExpected(current, expected) {
  if (expected instanceof Uint8Array) {
    return typeof current === "string" && current === decoder.decode(expected);
  }
  if (expected.kind === "missing") {
    return current === undefined;
  }
  return (
    typeof current === "string" &&
    current === decoder.decode(expected.content)
  );
}

function createRepository(entries, options = {}) {
  const files = new Map(entries);
  const writes = [];

  return {
    files,
    writes,
    reader: {
      async readText(path) {
        const content = files.get(path);
        return content === undefined
          ? { kind: "missing" }
          : typeof content === "string"
            ? { kind: "file", content }
            : structuredClone(content);
      },
    },
    writer: {
      async write(changes) {
        const batch = writes.length + 1;
        const configuredFailure = options.failBatch === batch;
        if (configuredFailure) {
          return {
            ok: false,
            sourceChanged: options.failedBatchSourceChanged ?? false,
          };
        }

        for (const change of changes) {
          const current = files.get(change.path);
          if (!sourceMatchesExpected(current, change.expected)) {
            return { ok: false, sourceChanged: false };
          }
        }

        for (const change of changes) {
          if (change.kind === "delete-file") {
            files.delete(change.path);
          } else {
            files.set(change.path, decoder.decode(change.content));
          }
        }
        writes.push(changes.map(({ kind, path }) => ({ kind, path })));
        await options.afterWrite?.({ batch, changes, files });
        return { ok: true };
      },
    },
  };
}

function inventoryInspectorForFiles(files) {
  return () =>
    Promise.resolve({
      ok: true,
      value: {
        entries: [...files.keys()].sort(compareText).map((path) => ({
          path,
          kind: "file",
          source: "tracked",
        })),
        truncated: false,
      },
    });
}

const inspectEmptyRepositoryInventory = () =>
  Promise.resolve({
    ok: true,
    value: { entries: [], truncated: false },
  });

async function runAddition(repository) {
  const planned = await core.planCapabilityAddition({
    reader: repository.reader,
    git,
    capability: "analytics",
    settings: analyticsSettings,
  });
  assert.equal(planned.ok, true, JSON.stringify(planned.issues));
  const verifierCalls = [];
  const result = await core.applyCapabilityAddition({
    root,
    capability: "analytics",
    settings: analyticsSettings,
    approvedPlanFingerprint: planned.value.planFingerprint,
    reader: repository.reader,
    writer: repository.writer,
    verifier: successfulVerifier(verifierCalls),
    inspectWorktree: () => Promise.resolve(git),
    inspectCreateTargets: () => Promise.resolve({ ok: true }),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
    now: () => "2026-08-23T15:00:00.000Z",
  });
  return { plan: planned.value, result, verifierCalls };
}

async function approvedPlan(reader, capability = "booking-calendly") {
  const result = await core.planCapabilityRemoval({
    reader,
    git,
    capability,
    inspectRepositoryInventory: inspectEmptyRepositoryInventory,
  });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function successfulVerifier(calls, checks = core.ordinaryGenerationVerificationChecks) {
  return {
    prepareLockfile() {
      throw new Error("removal must not prepare a lockfile");
    },
    verifyInIsolatedCopy(receivedRoot) {
      calls.push(receivedRoot);
      return Promise.resolve({
        ok: true,
        value: { checks },
      });
    },
  };
}

async function runApply(repository, overrides = {}) {
  const capability = overrides.capability ?? "booking-calendly";
  const plan = await approvedPlan(repository.reader, capability);
  const worktreeInspections = [];
  const expectedInspections = [];
  const verifierCalls = [];
  const result = await core.applyCapabilityRemoval({
    root: overrides.root ?? root,
    capability,
    approvedPlanFingerprint:
      overrides.approvedPlanFingerprint ?? plan.planFingerprint,
    reader: repository.reader,
    writer: repository.writer,
    verifier: overrides.verifier ?? successfulVerifier(verifierCalls),
    inspectWorktree:
      overrides.inspectWorktree ??
      ((input) => {
        worktreeInspections.push(input);
        return Promise.resolve(git);
      }),
    inspectExpectedChanges:
      overrides.inspectExpectedChanges ??
      ((input) => {
        expectedInspections.push(input);
        return Promise.resolve({ ok: true });
      }),
    inspectRepositoryInventory:
      overrides.inspectRepositoryInventory ?? inspectEmptyRepositoryInventory,
    now: overrides.now ?? (() => completedAt),
  });
  return {
    expectedInspections,
    plan,
    result,
    verifierCalls,
    worktreeInspections,
  };
}

const appOperations = [
  { kind: "addition", capability: "booking-calendly", option: "booking", settings },
  { kind: "removal", capability: "booking-calendly", option: "booking" },
  { kind: "addition", capability: "multilingual", option: "multilingual" },
  { kind: "removal", capability: "multilingual", option: "multilingual" },
  { kind: "addition", capability: "analytics", option: "analytics", settings: analyticsSettings },
  { kind: "removal", capability: "analytics", option: "analytics" },
];
const appVerifierChecks = [
  "lockfile", "frozen-install", "lint", "typecheck", "unit-tests",
  "component-tests", "next-build", "opennext-build", "worker-integration",
];

function planAppOperation(repository, operation) {
  const input = { reader: repository.reader, git, capability: operation.capability };
  return operation.kind === "addition"
    ? core.planCapabilityAddition({ ...input, settings: operation.settings })
    : core.planCapabilityRemoval({
        ...input,
        inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
      });
}

function applyAppOperation(repository, operation, plan, overrides = {}) {
  const input = {
    root,
    capability: operation.capability,
    approvedPlanFingerprint: plan.planFingerprint,
    reader: repository.reader,
    writer: repository.writer,
    verifier: successfulVerifier([], appVerifierChecks),
    inspectWorktree: () => Promise.resolve(git),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
    now: () => completedAt,
    ...overrides,
  };
  return operation.kind === "addition"
    ? core.applyCapabilityAddition({
        ...input,
        settings: operation.settings,
        inspectCreateTargets: () => Promise.resolve({ ok: true }),
      })
    : core.applyCapabilityRemoval({
        ...input,
        inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
      });
}

test("installed optional lifecycle ignores changed generation defaults", async () => {
  for (const profile of ["portfolio", "site", "app"]) {
    for (const vitestDeclaration of ["5.0.3"]) {
      for (const operation of appOperations.filter(({ capability }) => capability === "booking-calendly")) {
        const entries = await installedEntries(profile, {
          booking: operation.kind === "removal", vitestDeclaration,
        });
        const repository = createRepository(entries);
        const recipes = core.profileRecipes.splice(0);
        try {
          const planned = await planAppOperation(repository, operation);
          assert.equal(planned.ok, true, JSON.stringify(planned));
          const applied = await applyAppOperation(repository, operation, planned.value, {
            verifier: successfulVerifier([], profile === "app" ? appVerifierChecks : core.ordinaryGenerationVerificationChecks),
          });
          assert.equal(applied.ok, true, JSON.stringify(applied));
          assert.equal(repository.files.get("apps/web/package.json"), entries.get("apps/web/package.json"));
          assert.equal(repository.files.get("pnpm-lock.yaml"), entries.get("pnpm-lock.yaml"));
          const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
          assert.equal(state.ok, true);
          assert.deepEqual(state.value.origin, { profile, recipeVersion: { portfolio: "0.12.0", site: "0.13.0", app: "0.3.0" }[profile] });
          assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
        } finally {
          core.profileRecipes.push(...recipes);
        }
      }
    }
  }
});

test("app optional lifecycle refuses retired Vitest declarations without writes", async () => {
  for (const vitestDeclaration of ["4.1.10", "4.1.11", "5.0.0"]) {
    for (const operation of appOperations.filter(({ capability }) => capability === "booking-calendly")) {
      const repository = createRepository(await installedEntries("app", {
        booking: operation.kind === "removal", vitestDeclaration,
      }));
      const before = snapshot(repository.files);
      const planned = await planAppOperation(repository, operation);
      assert.equal(planned.ok, false);
      const applied = await applyAppOperation(repository, operation, {
        planFingerprint: `sha256:${"a".repeat(64)}`,
      });
      assert.equal(applied.ok, false);
      assert.equal(snapshot(repository.files), before);
      assert.deepEqual(repository.writes, []);
    }
  }
});

test("app optional lifecycle preserves the foundation and composes every optional selection", async (context) => {
  for (const operation of appOperations) {
    await context.test(`${operation.kind} ${operation.capability}`, async () => {
      const otherOptions = ["booking", "multilingual", "analytics"]
        .filter((option) => option !== operation.option);
      for (const selection of [0, 1, 2, 3]) {
        const options = {
          [operation.option]: operation.kind === "removal",
          [otherOptions[0]]: Boolean(selection & 1),
          [otherOptions[1]]: Boolean(selection & 2),
        };
        const entries = await installedEntries("app", options);
        const guidePath = "apps/web/docs/application-boundaries.md";
        const customizedGuide = `${entries.get(guidePath)}\nApplication-specific architectural notes.\n`;
        entries.set(guidePath, customizedGuide);
        const contentPath = "apps/web/content/en-CA/about.yaml";
        const customizedContent = entries.get(contentPath).replace(
          "Clear communication, careful craft, and practical outcomes guide the work.",
          "Application-owned working principles remain authoritative.",
        );
        assert.notEqual(customizedContent, entries.get(contentPath));
        entries.set(contentPath, customizedContent);
        const repository = createRepository(entries);
        const beforePlanning = snapshot(repository.files);
        const planned = await planAppOperation(repository, operation);
        assert.equal(planned.ok, true, JSON.stringify(planned));
        assert.equal(planned.value.profile, "app");
        const repeated = await planAppOperation(repository, operation);
        assert.equal(repeated.ok, true, JSON.stringify(repeated));
        assert.equal(repeated.value.planFingerprint, planned.value.planFingerprint);
        assert.equal(snapshot(repository.files), beforePlanning);
        assert.deepEqual(repository.writes, []);

        const result = await applyAppOperation(repository, operation, planned.value);
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(result.value.status, "verified-final-diff-approval-required");
        assert.deepEqual(result.value.capability, {
          identifier: operation.capability,
          version: operation.capability === "multilingual" ? "0.1.1" : "0.2.0",
        });
        assert.equal(result.value.migration,
          `${operation.kind === "addition" ? "add" : "remove"}-${operation.capability}-${operation.capability === "multilingual" ? "0-1-1" : "0-2-0"}`);
        assert.deepEqual(result.value.verificationChecks, [
          "contracts", "plan-approval", "pre-state-inference", ...appVerifierChecks,
          "post-change-inference", "migration-record", "post-state-inference",
        ]);
        assert.deepEqual(repository.writes.slice(1).map((batch) => batch.map(({ path }) => path)), [
          [".egeria/migrations.jsonl"],
          [".egeria/state.json"],
        ]);
        assert.equal(repository.files.get(guidePath), customizedGuide);
        assert.equal(repository.files.get(contentPath), customizedContent);
        assert.equal(repository.files.get("pnpm-lock.yaml"), entries.get("pnpm-lock.yaml"));
        assert.equal(repository.files.get("apps/web/package.json"), entries.get("apps/web/package.json"));

        const oldState = core.parseStateJson(entries.get(".egeria/state.json"));
        const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
        assert.equal(state.ok, true, JSON.stringify(state));
        assert.deepEqual(state.value.origin, { profile: "app", recipeVersion: "0.3.0" });
        for (const identifier of ["app-foundation", "site-routing"]) {
          assert.deepEqual(
            state.value.installedCapabilities.find((item) => item.identifier === identifier),
            oldState.value.installedCapabilities.find((item) => item.identifier === identifier),
          );
        }
        const foundationSurfaces = oldState.value.managedSurfaces
          .filter(({ owner }) => owner.kind === "capability" && owner.identifier === "app-foundation");
        assert.ok(foundationSurfaces.some(({ path }) => path === "apps/web/app/api/health/route.ts"));
        assert.deepEqual(
          state.value.managedSurfaces.filter(({ owner }) =>
            owner.kind === "capability" && owner.identifier === "app-foundation"),
          foundationSurfaces,
        );
        for (const surface of foundationSurfaces) {
          assert.equal(repository.files.get(surface.path), entries.get(surface.path));
        }
        assert.deepEqual(state.value.lastSuccessfulVerification, {
          kind: `capability-${operation.kind}`,
          checks: [
            "contracts", "plan-approval", "pre-state-inference", ...appVerifierChecks,
            "post-change-inference",
          ],
        });
        const desiredOptions = { ...options, [operation.option]: operation.kind === "addition" };
        const fresh = await installedEntries("app", desiredOptions);
        for (const [path, content] of fresh) {
          if (path.startsWith(".egeria/") || path === guidePath || path === contentPath) continue;
          assert.deepEqual(repository.files.get(path), content, path);
        }
        assert.deepEqual([...repository.files.keys()].sort(), [...fresh.keys()].sort());
        const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
        const freshProject = core.parseProjectYaml(fresh.get(".egeria/project.yaml"));
        assert.deepEqual(project, freshProject);
        assert.equal(repository.files.has("apps/web/app/[locale]/[[...segments]]/page.tsx"),
          desiredOptions.multilingual);
        assert.equal(repository.files.has("apps/web/content/fr-CA/localized-content.yaml"),
          desiredOptions.multilingual);
        assert.ok(repository.files.has("apps/web/content/en-CA/about.yaml"));
        const catalog = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, currentRenderingContext.catalogSnapshot);
        assert.equal(catalog.ok, true);
        const inference = await core.inferRepository({ reader: repository.reader, catalog: catalog.value });
        assert.deepEqual(
          inference.capabilities.filter(({ category }) => category === "confirmed")
            .map(({ identifier }) => identifier).sort(),
          state.value.installedCapabilities.map(({ identifier }) => identifier).sort(),
        );
        assert.deepEqual(inference.capabilities.filter(({ category }) =>
          !["confirmed", "absent"].includes(category)), []);
      }
    });
  }
});

test("app multilingual removal retains modified locale content and authoring guidance as explicit ejections", async () => {
  const operation = appOperations.find(({ kind, capability }) =>
    kind === "removal" && capability === "multilingual");
  const repository = createRepository(await installedEntries("app", {
    booking: false, multilingual: true,
  }));
  const path = "apps/web/content/fr-CA/localized-content.yaml";
  const customized = `${repository.files.get(path)}# application translation review\n`;
  repository.files.set(path, customized);
  const guide = "docs/multilingual.md";
  const editedGuide = `${repository.files.get(guide)}\n## Application copy review\n`;
  repository.files.set(guide, editedGuide);
  const preservedPaths = [path, guide].sort();
  const planned = await planAppOperation(repository, operation);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.value.actions.find((action) => action.path === path)?.kind,
    "preserve-file-and-eject");
  assert.equal(planned.value.actions.find((action) => action.path === guide)?.kind, "preserve-file-and-eject");
  const result = await applyAppOperation(repository, operation, planned.value);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.preservedPaths, preservedPaths);
  assert.equal(repository.files.get(path), customized);
  assert.equal(repository.files.get(guide), editedGuide);
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
  const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
  assert.equal(state.ok, true);
  assert.equal(project.ok, true);
  assert.deepEqual(state.value.ejections, preservedPaths);
  assert.deepEqual(project.value.ejectedAreas, preservedPaths);
  for (const preserved of preservedPaths) {
    assert.equal(state.value.managedSurfaces.find((surface) => surface.path === preserved)?.ownership, "ejected");
  }
});

test("multilingual removal refuses a surviving custom analytics locale reference", async () => {
  for (const profile of ["portfolio", "site"]) {
    const repository = createRepository(await installedEntries(profile, {
      booking: false, multilingual: true, analytics: true,
    }));
    repository.files.set("apps/web/src/custom-analytics-locale.ts",
      'import { resolveLocale } from "./i18n/locale";\n');
    const before = snapshot(repository.files);
    const planned = await core.planCapabilityRemoval({
      reader: repository.reader, git, capability: "multilingual",
      inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
    });
    assert.equal(planned.ok, false);
    assert.deepEqual(planned.issues.map(({ code, path }) => ({ code, path })), [{
      code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
      path: ["apps/web/src/custom-analytics-locale.ts"],
    }]);
    assert.equal(snapshot(repository.files), before);
    assert.deepEqual(repository.writes, []);
  }
});

test("app optional lifecycle refuses forged approval, invalid identity, drift and ejection before mutation", async (context) => {
  for (const operation of appOperations) {
    await context.test(`${operation.kind} ${operation.capability}`, async () => {
      const entries = await installedEntries("app", {
        booking: false, multilingual: false, analytics: false,
        [operation.option]: operation.kind === "removal",
      });
      const planned = await planAppOperation(createRepository(entries), operation);
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const cases = [
        {
          name: "forged approval", code: "CAPABILITY_PLAN_APPROVAL_INVALID",
          overrides: { approvedPlanFingerprint: `sha256:${"0".repeat(64)}` },
        },
        {
          name: "invalid root", code: "GIT_WORKTREE_IDENTITY_INVALID",
          overrides: { root: "relative/app" },
        },
        {
          name: "dirty worktree", code: "GIT_WORKTREE_DIRTY",
          overrides: { inspectWorktree: async () => ({ ok: false, code: "GIT_WORKTREE_DIRTY" }) },
        },
        {
          name: "foundation drift", code: "PROJECT_DRIFT_DETECTED",
          change(files) { files.set("apps/web/app/api/health/route.ts", "// managed drift\n"); },
        },
        {
          name: "unreconciled ejection",
          code: operation.kind === "addition" ? "PROJECT_EJECTION_UNSUPPORTED" : "PROJECT_EJECTION_INVALID",
          change(files) {
            const project = core.parseProjectYaml(files.get(".egeria/project.yaml"));
            const state = core.parseStateJson(files.get(".egeria/state.json"));
            const ejections = ["apps/web/docs/application-boundaries.md"];
            files.set(".egeria/project.yaml", core.serializeProjectYaml({
              ...project.value, ejectedAreas: ejections,
            }));
            files.set(".egeria/state.json", core.serializeStateJson({
              ...state.value, ejections,
              managedSurfaces: state.value.managedSurfaces.map((surface) =>
                surface.path === ".egeria/project.yaml"
                  ? { ...surface, fingerprint: core.fingerprintFileContent(
                      encoder.encode(files.get(".egeria/project.yaml")),
                    ) }
                  : operation.kind === "addition" && ejections.includes(surface.path)
                  ? { ...surface, ownership: "ejected" }
                  : surface),
            }));
          },
        },
      ];
      for (const example of cases) {
        const repository = createRepository(entries);
        example.change?.(repository.files);
        const before = snapshot(repository.files);
        const verifierCalls = [];
        const result = await applyAppOperation(repository, operation, planned.value, {
          verifier: successfulVerifier(verifierCalls, appVerifierChecks),
          ...example.overrides,
        });
        assert.deepEqual(result, {
          ok: false, code: example.code, phase: "precondition", recovery: "not-required",
        }, example.name);
        assert.equal(snapshot(repository.files), before, example.name);
        assert.deepEqual(repository.writes, [], example.name);
        assert.deepEqual(verifierCalls, [], example.name);
      }
      const changed = createRepository(await installedEntries("app", {
        booking: operation.option !== "booking",
        multilingual: operation.option === "booking",
        analytics: false,
        [operation.option]: operation.kind === "removal",
      }));
      const changedBefore = snapshot(changed.files);
      const changedPlan = await planAppOperation(changed, operation);
      assert.equal(changedPlan.ok, true, JSON.stringify(changedPlan));
      assert.notEqual(changedPlan.value.planFingerprint, planned.value.planFingerprint);
      assert.deepEqual(await applyAppOperation(changed, operation, planned.value), {
        ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID",
        phase: "precondition", recovery: "not-required",
      });
      assert.equal(snapshot(changed.files), changedBefore);
      assert.deepEqual(changed.writes, []);
    });
  }
});

test("app removal recomputes surviving references after approval for each optional capability", async () => {
  const imports = {
    "booking-calendly": "@/src/integrations/booking-calendly/calendly-booking",
    multilingual: "@/src/i18n/locale",
    analytics: "@/src/integrations/analytics/analytics-runtime",
  };
  for (const operation of appOperations.filter(({ kind }) => kind === "removal")) {
    const repository = createRepository(await installedEntries("app", {
      booking: false, multilingual: false, analytics: false, [operation.option]: true,
    }));
    const planned = await planAppOperation(repository, operation);
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const consumer = "apps/web/src/presentation/application-consumer.ts";
    repository.files.set(consumer, `export * from "${imports[operation.capability]}";\n`);
    const before = snapshot(repository.files);
    const result = await applyAppOperation(repository, operation, planned.value);
    assert.deepEqual(result, {
      ok: false, code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", conflicts: [consumer],
      phase: "precondition", recovery: "not-required",
    });
    assert.equal(snapshot(repository.files), before);
    assert.deepEqual(repository.writes, []);
  }
});

test("app optional lifecycle requires exact Worker receipts and retains failed persistence prefixes", async (context) => {
  for (const operation of appOperations) {
    await context.test(`${operation.kind} ${operation.capability}`, async () => {
      const entries = await installedEntries("app", {
        booking: false, multilingual: false, analytics: false,
        [operation.option]: operation.kind === "removal",
      });
      const planned = await planAppOperation(createRepository(entries), operation);
      assert.equal(planned.ok, true, JSON.stringify(planned));
      for (const checks of [
        appVerifierChecks.slice(0, -1),
        [...appVerifierChecks].reverse(),
        [...appVerifierChecks, "unexpected-check"],
      ]) {
        const repository = createRepository(entries);
        const result = await applyAppOperation(repository, operation, planned.value, {
          verifier: successfulVerifier([], checks),
        });
        assert.deepEqual(result, {
          ok: false, code: "CAPABILITY_VERIFICATION_FAILED",
          phase: "verify", recovery: "inspect-worktree",
        });
        assert.equal(repository.writes.length, 1);
        for (const path of [".egeria/state.json", ".egeria/migrations.jsonl"]) {
          assert.equal(repository.files.get(path), entries.get(path));
        }
        assert.notEqual(repository.files.get(".egeria/project.yaml"), entries.get(".egeria/project.yaml"));
      }
      for (const example of [
        { failBatch: 1, code: "CAPABILITY_TRANSFORM_FAILED", phase: "transform", recovery: "not-required" },
        { failBatch: 2, code: "CAPABILITY_MIGRATION_WRITE_FAILED", phase: "persist-migration", recovery: "inspect-worktree" },
        { failBatch: 3, code: "CAPABILITY_STATE_WRITE_FAILED", phase: "persist-state", recovery: "inspect-worktree" },
      ]) {
        const repository = createRepository(entries, { failBatch: example.failBatch });
        const result = await applyAppOperation(repository, operation, planned.value);
        assert.deepEqual(result, {
          ok: false, code: example.code, phase: example.phase, recovery: example.recovery,
        });
        assert.equal(repository.writes.length, example.failBatch - 1);
        assert.equal(repository.files.get(".egeria/state.json"), entries.get(".egeria/state.json"));
        assert.equal(
          repository.files.get(".egeria/migrations.jsonl") === entries.get(".egeria/migrations.jsonl"),
          example.failBatch < 3,
        );
        if (example.failBatch === 1) assert.equal(snapshot(repository.files), snapshot(entries));
      }
      const partial = createRepository(entries);
      const partialResult = await applyAppOperation(partial, operation, planned.value, {
        writer: {
          async write(changes) {
            const written = await partial.writer.write(changes.slice(0, 1));
            assert.equal(written.ok, true);
            return { ok: false, sourceChanged: true };
          },
        },
      });
      assert.deepEqual(partialResult, {
        ok: false, code: "CAPABILITY_TRANSFORM_FAILED",
        phase: "transform", recovery: "inspect-worktree",
      });
      assert.notEqual(snapshot(partial.files), snapshot(entries));
      assert.equal(partial.files.get(".egeria/state.json"), entries.get(".egeria/state.json"));
      assert.equal(partial.files.get(".egeria/migrations.jsonl"), entries.get(".egeria/migrations.jsonl"));
      const race = createRepository(entries);
      const finalResult = await applyAppOperation(race, operation, planned.value, {
        inspectExpectedChanges: async () => {
          race.files.set(".egeria/project.yaml", "concurrent final edit\n");
          return { ok: true };
        },
      });
      assert.deepEqual(finalResult, {
        ok: false, code: "CAPABILITY_POST_STATE_FAILED",
        phase: "post-state", recovery: "inspect-worktree",
      });
      assert.equal(race.writes.length, 3);
      assert.equal(race.files.get(".egeria/project.yaml"), "concurrent final edit\n");
      const retainedState = core.parseStateJson(race.files.get(".egeria/state.json"));
      assert.equal(retainedState.ok, true);
      assert.equal(retainedState.value.lastSuccessfulVerification.checks.includes("worker-integration"), true);
    });
  }
});

test("capability removal recomputes every removal reference guard before its first write", async () => {
  const cases = [
    {
      capability: "booking-calendly",
      installation: {},
      importSource:
        'export { CalendlyBooking } from "@/src/integrations/booking-calendly/calendly-booking";\n',
    },
    {
      capability: "multilingual",
      installation: { booking: false, multilingual: true },
      importSource:
        'import type { Locale } from "@/src/i18n/locale"; export type SelectedLocale = Locale;\n',
    },
    {
      capability: "analytics",
      installation: { analytics: true, booking: false },
      importSource:
        'import { createAnalyticsRuntime } from "@/src/integrations/analytics/analytics-runtime"; void createAnalyticsRuntime;\n',
    },
  ];

  for (const { capability, installation, importSource } of cases) {
    const entries = await installedEntries("portfolio", installation);
    const repository = createRepository(entries);
    const inspectRepositoryInventory = inventoryInspectorForFiles(
      repository.files,
    );
    const planned = await core.planCapabilityRemoval({
      reader: repository.reader,
      git,
      capability,
      inspectRepositoryInventory,
    });
    assert.equal(planned.ok, true, JSON.stringify(planned.issues));

    const consumerPaths = [
      `apps/web/src/z-surviving-${capability}-consumer.ts`,
      `apps/web/src/a-surviving-${capability}-consumer.ts`,
    ];
    for (const path of consumerPaths) {
      repository.files.set(path, importSource);
    }
    const before = snapshot(repository.files);
    const verifierCalls = [];
    const finalDiffCalls = [];
    const result = await core.applyCapabilityRemoval({
      root,
      capability,
      approvedPlanFingerprint: planned.value.planFingerprint,
      reader: repository.reader,
      writer: repository.writer,
      verifier: successfulVerifier(verifierCalls),
      inspectWorktree: () => Promise.resolve(git),
      inspectExpectedChanges: (input) => {
        finalDiffCalls.push(input);
        return Promise.resolve({ ok: true });
      },
      inspectRepositoryInventory,
      now: () => completedAt,
    });

    assert.deepEqual(result, {
      ok: false,
      code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
      conflicts: [...consumerPaths].sort(compareText),
      phase: "precondition",
      recovery: "not-required",
    });
    assert.equal(snapshot(repository.files), before);
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(verifierCalls, []);
    assert.deepEqual(finalDiffCalls, []);
    assert.doesNotMatch(
      JSON.stringify(result),
      /CalendlyBooking|createAnalyticsRuntime|SelectedLocale|refs\/heads/u,
    );
  }
});

async function expectedSuccessfulArtifacts(
  entries,
  plan,
  capability = "booking-calendly",
) {
  const currentProject = core.parseProjectYaml(entries.get(".egeria/project.yaml"));
  const currentState = core.parseStateJson(entries.get(".egeria/state.json"));
  assert.equal(currentProject.ok, true);
  assert.equal(currentState.ok, true);
  const preservedPaths = plan.actions
    .flatMap((action) =>
      action.kind === "preserve-file-and-eject" ? [action.path] : [],
    )
    .sort(compareText);
  const nextProject = {
    ...currentProject.value,
    selectedCapabilities: currentProject.value.selectedCapabilities.filter(
      (identifier) => identifier !== capability,
    ),
    capabilitySettings: {},
    ejectedAreas: [...new Set([
      ...currentProject.value.ejectedAreas,
      ...preservedPaths,
    ])].sort(compareText),
  };
  const desired = await core.renderSkeleton({
    profile: currentProject.value.originProfile,
    projectName: currentProject.value.project.name,
    displayName: currentProject.value.project.displayName,
    packageVersions: core.verifiedCapabilityPackageVersions,
  }, currentRenderingContext);
  assert.equal(desired.ok, true);
  const expectedFiles = new Map(entries);
  const desiredText = new Map(
    desired.value.files.flatMap(({ path, content }) => {
      try {
        return [[path, decoder.decode(content)]];
      } catch {
        return [];
      }
    }),
  );
  for (const action of plan.actions) {
    if (action.kind === "delete-file") {
      expectedFiles.delete(action.path);
    } else if (action.kind === "replace-file") {
      expectedFiles.set(action.path, desiredText.get(action.path));
    }
  }
  const projectSource = core.serializeProjectYaml(nextProject);
  expectedFiles.set(".egeria/project.yaml", projectSource);
  const removalMigration = {
    schemaVersion: "1.0.0",
    identifier: `remove-${capability}-${capability === "multilingual" ? "0-1-1" : "0-2-0"}`,
    kind: "migration",
    outcome: "succeeded",
    completedAt,
    fromBuilderVersion: currentState.value.builderVersion,
    toBuilderVersion: currentState.value.builderVersion,
    capabilities: plan.desiredCapabilities,
    persistentDataAuthorizations: [],
    remainingKnownDrift: [],
    verificationChecks: persistedVerificationChecks,
  };
  const migrationSource = `${entries.get(".egeria/migrations.jsonl")}${core.serializeMigrationRecord(removalMigration)}`;
  expectedFiles.set(".egeria/migrations.jsonl", migrationSource);

  const desiredDescriptors = [
    ...desired.value.surfaces,
    ...stateSurfaces.createBuilderStateSurfaces(),
  ].sort((left, right) => compareText(left.identifier, right.identifier));
  const changedPaths = new Set([
    ...plan.actions.flatMap((action) =>
      action.kind === "preserve-file-and-eject" ? [] : [action.path],
    ),
    ".egeria/migrations.jsonl",
  ]);
  const byteFiles = new Map(
    [...expectedFiles].flatMap(([path, content]) =>
      typeof content === "string" ? [[path, encoder.encode(content)]] : [],
    ),
  );
  const changedDescriptors = desiredDescriptors.filter(({ path }) =>
    changedPaths.has(path),
  );
  const materialized = core.materializeInstalledSurfaces({
    files: byteFiles,
    surfaces: changedDescriptors,
  });
  assert.equal(materialized.ok, true, JSON.stringify(materialized.issues));
  const materializedByIdentifier = new Map(
    materialized.value.map((surface) => [surface.identifier, surface]),
  );
  const currentByIdentifier = new Map(
    currentState.value.managedSurfaces.map((surface) => [surface.identifier, surface]),
  );
  const nextSurfaces = desiredDescriptors.map((descriptor) =>
    materializedByIdentifier.get(descriptor.identifier) ??
      currentByIdentifier.get(descriptor.identifier),
  );
  for (const preservedPath of preservedPaths) {
    const preserved = currentState.value.managedSurfaces.find(
      ({ path }) => path === preservedPath,
    );
    assert.ok(preserved);
    nextSurfaces.push({ ...preserved, ownership: "ejected" });
  }
  nextSurfaces.sort((left, right) => compareText(left.identifier, right.identifier));
  const nextState = {
    ...currentState.value,
    installedCapabilities: core.createInstalledManifest(desired.value.resolved),
    appliedMigrations: [
      ...currentState.value.appliedMigrations,
      `remove-${capability}-${capability === "multilingual" ? "0-1-1" : "0-2-0"}`,
    ],
    managedSurfaces: nextSurfaces,
    ejections: nextProject.ejectedAreas,
    lastSuccessfulVerification: {
      kind: "capability-removal",
      checks: persistedVerificationChecks,
    },
  };
  const stateSource = core.serializeStateJson(nextState);
  expectedFiles.set(".egeria/state.json", stateSource);
  return { expectedFiles, migrationSource, projectSource, stateSource };
}

test("capability removal executes the approved plan once and persists migration before state", async () => {
  assert.equal(typeof core.applyCapabilityRemoval, "function");
  for (const profile of ["portfolio", "site"]) {
    const entries = await installedEntries(profile);
    const repository = createRepository(entries);
    const plan = await approvedPlan(repository.reader);
    const expected = await expectedSuccessfulArtifacts(entries, plan);
    const {
      expectedInspections,
      result,
      verifierCalls,
      worktreeInspections,
    } = await runApply(repository);

    const catalog = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, currentRenderingContext.catalogSnapshot);
    assert.equal(catalog.ok, true);
    const finalInference = await core.inferRepository({
      reader: repository.reader,
      catalog: catalog.value,
    });
    assert.equal(
      result.ok,
      true,
      JSON.stringify({
        result,
        capabilities: finalInference.capabilities,
        stateExact:
          repository.files.get(".egeria/state.json") === expected.stateSource,
        exceptionalSurfaces: finalInference.surfaces.filter(
          ({ status }) =>
            !["confirmed", "application-owned", "ejected"].includes(status),
        ),
      }),
    );
    assert.deepEqual(result.value, {
      status: "verified-final-diff-approval-required",
      baseRevision: git.identity.revision,
      capability: { identifier: "booking-calendly", version: "0.2.0" },
      migration: "remove-booking-calendly-0-2-0",
      changedPaths: [
        ...plan.actions.flatMap((action) =>
          action.kind === "preserve-file-and-eject" ? [] : [action.path],
        ),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort(compareText),
      preservedPaths: [],
      verificationChecks: core.capabilityRemovalVerificationChecks,
    });
    assert.deepEqual(worktreeInspections, [{ root }, { root }]);
    assert.deepEqual(verifierCalls, [root]);
    assert.equal(repository.writes.length, 3);
    assert.deepEqual(
      repository.writes[0].map(({ path }) => path),
      plan.actions.map(({ path }) => path),
    );
    assert.deepEqual(repository.writes[1], [
      { kind: "replace-file", path: ".egeria/migrations.jsonl" },
    ]);
    assert.deepEqual(repository.writes[2], [
      { kind: "replace-file", path: ".egeria/state.json" },
    ]);
    assert.equal(repository.files.get(".egeria/project.yaml"), expected.projectSource);
    assert.equal(repository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
    assert.equal(repository.files.get(".egeria/state.json"), expected.stateSource);
    assert.deepEqual(expectedInspections, [
      {
        root,
        identity: git.identity,
        expectedPaths: result.value.changedPaths,
      },
    ]);
    assert.doesNotMatch(JSON.stringify(result), /private|calendly\.com|refs\/heads/u);
  }
});

test("multilingual and Calendly removal preserve the other capability in both install orders", async () => {
  const installOrders = [
    ["add-booking-calendly-0-2-0", "add-multilingual-0-1-1"],
    ["add-multilingual-0-1-1", "add-booking-calendly-0-2-0"],
  ];

  for (const appliedMigrations of installOrders) {
    for (const capability of ["booking-calendly", "multilingual"]) {
      const repository = createRepository(
        await installedEntries("site", {
          booking: true,
          multilingual: true,
          appliedMigrations,
        }),
      );
      const { result } = await runApply(repository, { capability });
      const catalog = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, currentRenderingContext.catalogSnapshot);
      const failedInference = result.ok || !catalog.ok
        ? undefined
        : await core.inferRepository({
            reader: repository.reader,
            catalog: catalog.value,
          });
      assert.equal(
        result.ok,
        true,
        JSON.stringify({
          result,
          capability,
          appliedMigrations,
          capabilities: failedInference?.capabilities.map(
            ({ identifier, category }) => ({ identifier, category }),
          ),
          exceptionalSurfaces: failedInference?.surfaces.filter(
            ({ status }) =>
              !["confirmed", "application-owned", "missing", "drifted"].includes(
                status,
              ),
          ),
        }),
      );
      assert.equal(
        result.value.migration,
        capability === "booking-calendly"
          ? "remove-booking-calendly-0-2-0"
          : "remove-multilingual-0-1-1",
      );
      assert.equal(repository.writes.length, 3);
      assert.deepEqual(repository.writes[1], [
        { kind: "replace-file", path: ".egeria/migrations.jsonl" },
      ]);
      assert.deepEqual(repository.writes[2], [
        { kind: "replace-file", path: ".egeria/state.json" },
      ]);
      const project = core.parseProjectYaml(
        repository.files.get(".egeria/project.yaml"),
      );
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
      assert.equal(project.ok, true);
      assert.equal(state.ok, true);
      assert.equal(project.value.selectedCapabilities.includes(capability), false);
      const survivor = capability === "booking-calendly"
        ? "multilingual"
        : "booking-calendly";
      assert.equal(project.value.selectedCapabilities.includes(survivor), true);
      assert.equal(
        state.value.installedCapabilities.some(
          ({ identifier }) => identifier === survivor,
        ),
        true,
      );
      if (capability === "booking-calendly") {
        assert.doesNotMatch(
          repository.files.get(
            "apps/web/src/integrations/booking/localized-booking.tsx",
          ),
          /booking-calendly/u,
        );
      } else {
        assert.equal(
          repository.files.has("apps/web/content/fr-CA/localized-content.yaml"),
          false,
        );
        assert.equal(
          repository.files.has(
            "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
          ),
          true,
        );
      }
    }
  }
});

test("analytics removal restores the multilingual layout and persists fresh discovery", async () => {
  const repository = createRepository(
    await installedEntries("site", {
      booking: false,
      multilingual: true,
      analytics: true,
      appliedMigrations: [
        "add-multilingual-0-1-1",
        "add-analytics-0-2-0",
      ],
    }),
  );
  const { plan, result, verifierCalls } = await runApply(repository, {
    capability: "analytics",
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.capability, {
    identifier: "analytics",
    version: "0.2.0",
  });
  assert.equal(result.value.migration, "remove-analytics-0-2-0");
  assert.deepEqual(verifierCalls, [root]);
  assert.deepEqual(
    result.value.changedPaths,
    [
      ...plan.actions.flatMap((action) =>
        action.kind === "preserve-file-and-eject" ? [] : [action.path],
      ),
      ".egeria/migrations.jsonl",
      ".egeria/state.json",
    ].sort(compareText),
  );

  const project = core.parseProjectYaml(
    repository.files.get(".egeria/project.yaml"),
  );
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.equal(project.value.selectedCapabilities.includes("analytics"), false);
  assert.equal(project.value.selectedCapabilities.includes("multilingual"), true);
  assert.equal(project.value.capabilitySettings.analytics, undefined);
  assert.equal(
    state.value.installedCapabilities.some(
      ({ identifier }) => identifier === "analytics",
    ),
    false,
  );
  assert.equal(
    state.value.installedCapabilities.some(
      ({ identifier }) => identifier === "multilingual",
    ),
    true,
  );
  assert.equal(state.value.appliedMigrations.at(-1), "remove-analytics-0-2-0");
  assert.equal(
    repository.files.has(
      "apps/web/src/integrations/analytics/analytics-runtime.ts",
    ),
    false,
  );
  assert.doesNotMatch(
    repository.files.get("apps/web/app/layout.tsx"),
    /AnalyticsConsent/u,
  );
});

test("analytics removal can be re-added with exact repaired surfaces and ordered history", async () => {
  const repairedPaths = [
    "apps/web/src/integrations/analytics/analytics-consent-state.ts",
    "apps/web/tests/unit/analytics-consent-state.test.ts",
    "apps/web/tests/unit/analytics-runtime.test.ts",
  ];
  const initialEntries = await installedEntries("site", {
    booking: false,
    multilingual: true,
    analytics: true,
    appliedMigrations: [
      "add-multilingual-0-1-1",
      "add-analytics-0-2-0",
    ],
  });
  const initialState = core.parseStateJson(initialEntries.get(".egeria/state.json"));
  assert.equal(initialState.ok, true, JSON.stringify(initialState.issues));
  const repository = createRepository(initialEntries);

  const removal = await runApply(repository, { capability: "analytics" });
  assert.equal(removal.result.ok, true, JSON.stringify(removal.result));
  const removedState = core.parseStateJson(
    repository.files.get(".egeria/state.json"),
  );
  assert.equal(removedState.ok, true, JSON.stringify(removedState.issues));
  assert.deepEqual(removedState.value.appliedMigrations, [
    "add-multilingual-0-1-1",
    "add-analytics-0-2-0",
    "remove-analytics-0-2-0",
  ]);
  assert.equal(
    removedState.value.installedCapabilities.some(
      ({ identifier }) => identifier === "analytics",
    ),
    false,
  );

  const readdition = await runAddition(repository);
  assert.equal(readdition.result.ok, true, JSON.stringify(readdition.result));
  assert.deepEqual(readdition.verifierCalls, [root]);
  assert.deepEqual(
    readdition.result.value.changedPaths,
    [
      ...readdition.plan.actions.map(({ path }) => path),
      ".egeria/migrations.jsonl",
      ".egeria/state.json",
    ].sort(compareText),
  );
  assert.deepEqual(
    repairedPaths.filter((path) => repository.files.has(path)),
    repairedPaths,
  );

  const readdedProject = core.parseProjectYaml(
    repository.files.get(".egeria/project.yaml"),
  );
  const readdedState = core.parseStateJson(
    repository.files.get(".egeria/state.json"),
  );
  const readdedMigrations = core.parseMigrationLog(
    repository.files.get(".egeria/migrations.jsonl"),
  );
  assert.equal(readdedProject.ok, true, JSON.stringify(readdedProject.issues));
  assert.equal(readdedState.ok, true, JSON.stringify(readdedState.issues));
  assert.equal(
    readdedMigrations.ok,
    true,
    JSON.stringify(readdedMigrations.issues),
  );
  const expectedMigrationHistory = [
    "add-multilingual-0-1-1",
    "add-analytics-0-2-0",
    "remove-analytics-0-2-0",
    "add-analytics-0-2-0",
  ];
  assert.deepEqual(readdedState.value.appliedMigrations, expectedMigrationHistory);
  assert.deepEqual(
    readdedMigrations.value.map(({ identifier }) => identifier),
    expectedMigrationHistory,
  );
  assert.deepEqual(readdedProject.value.capabilitySettings.analytics, analyticsSettings);
  assert.equal(readdedProject.value.selectedCapabilities.includes("analytics"), true);
  assert.deepEqual(
    readdedState.value.installedCapabilities,
    initialState.value.installedCapabilities,
  );
  assert.deepEqual(
    readdedState.value.managedSurfaces.filter(
      ({ owner }) => owner.identifier === "analytics",
    ),
    initialState.value.managedSurfaces.filter(
      ({ owner }) => owner.identifier === "analytics",
    ),
  );

  const catalog = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, currentRenderingContext.catalogSnapshot);
  assert.equal(catalog.ok, true, JSON.stringify(catalog.issues));
  const inference = await core.inferRepository({
    reader: repository.reader,
    catalog: catalog.value,
  });
  assert.equal(inference.state.kind, "valid");
  assert.equal(
    inference.capabilities.find(({ identifier }) => identifier === "analytics")
      ?.category,
    "confirmed",
  );
});

test("multilingual removal preserves a modified locale catalog as an explicit ejection", async () => {
  const entries = await installedEntries("portfolio", {
    booking: false,
    multilingual: true,
  });
  const preservedPath = "apps/web/content/fr-CA/localized-content.yaml";
  const customized = `${entries.get(preservedPath)}# reviewed application translation\n`;
  entries.set(preservedPath, customized);
  const repository = createRepository(entries);
  const { plan, result } = await runApply(repository, {
    capability: "multilingual",
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.preservedPaths, [preservedPath]);
  assert.equal(
    plan.actions.some(
      ({ kind, path }) =>
        kind === "preserve-file-and-eject" && path === preservedPath,
    ),
    true,
  );
  assert.equal(repository.files.get(preservedPath), customized);
  const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.deepEqual(project.value.ejectedAreas, [preservedPath]);
  assert.equal(
    state.value.managedSurfaces.find(({ path }) => path === preservedPath)
      ?.ownership,
    "ejected",
  );
});

test("multilingual removal refuses absent, stale-plan, and drifted repositories without persistence", async () => {
  const removedRepository = createRepository(
    await installedEntries("portfolio", {
      booking: false,
      multilingual: true,
    }),
  );
  const removed = await runApply(removedRepository, {
    capability: "multilingual",
  });
  assert.equal(removed.result.ok, true, JSON.stringify(removed.result));
  const removedBefore = snapshot(removedRepository.files);
  const removedWrites = removedRepository.writes.length;
  const repeatedVerifierCalls = [];
  const repeated = await core.applyCapabilityRemoval({
    root,
    capability: "multilingual",
    approvedPlanFingerprint: removed.plan.planFingerprint,
    reader: removedRepository.reader,
    writer: removedRepository.writer,
    verifier: successfulVerifier(repeatedVerifierCalls),
    inspectWorktree: () => Promise.resolve(git),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
  });
  assert.deepEqual(repeated, {
    ok: false,
    code: "CAPABILITY_NOT_INSTALLED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.equal(removedRepository.writes.length, removedWrites);
  assert.deepEqual(repeatedVerifierCalls, []);
  assert.equal(snapshot(removedRepository.files), removedBefore);

  const staleRepository = createRepository(
    await installedEntries("portfolio", {
      booking: false,
      multilingual: true,
    }),
  );
  const staleBefore = snapshot(staleRepository.files);
  const stale = await runApply(staleRepository, {
    capability: "multilingual",
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
  });
  assert.deepEqual(stale.result, {
    ok: false,
    code: "CAPABILITY_PLAN_APPROVAL_INVALID",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(staleRepository.writes, []);
  assert.equal(snapshot(staleRepository.files), staleBefore);

  const driftedEntries = await installedEntries("portfolio", {
    booking: false,
    multilingual: true,
  });
  driftedEntries.set("apps/web/src/i18n/locale.ts", "private managed drift\n");
  const driftedRepository = createRepository(driftedEntries);
  const driftedBefore = snapshot(driftedRepository.files);
  const drifted = await core.applyCapabilityRemoval({
    root,
    capability: "multilingual",
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
    reader: driftedRepository.reader,
    writer: driftedRepository.writer,
    verifier: successfulVerifier([]),
    inspectWorktree: () => Promise.resolve(git),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
  });
  assert.deepEqual(drifted, {
    ok: false,
    code: "PROJECT_DRIFT_DETECTED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(driftedRepository.writes, []);
  assert.equal(snapshot(driftedRepository.files), driftedBefore);
});

test("multilingual removal retains inspectable transform and verification failure prefixes", async () => {
  const entries = await installedEntries("portfolio", {
    booking: false,
    multilingual: true,
  });
  const partialRepository = createRepository(entries);
  const partialBefore = snapshot(partialRepository.files);
  partialRepository.writer.write = async (changes) => {
    const first = changes[0];
    assert.ok(first);
    if (first.kind === "delete-file") {
      partialRepository.files.delete(first.path);
    } else {
      partialRepository.files.set(first.path, decoder.decode(first.content));
    }
    return { ok: false, sourceChanged: true };
  };
  const partial = await runApply(partialRepository, {
    capability: "multilingual",
  });
  assert.deepEqual(partial.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  });
  assert.notEqual(snapshot(partialRepository.files), partialBefore);
  assert.equal(
    partialRepository.files.get(".egeria/state.json"),
    entries.get(".egeria/state.json"),
  );
  assert.equal(
    partialRepository.files.get(".egeria/migrations.jsonl"),
    entries.get(".egeria/migrations.jsonl"),
  );

  const verificationRepository = createRepository(entries);
  const verification = await runApply(verificationRepository, {
    capability: "multilingual",
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({ ok: false, issues: [] });
      },
    },
  });
  assert.deepEqual(verification.result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  });
  assert.equal(verificationRepository.writes.length, 1);
  assert.equal(
    verificationRepository.files.get(".egeria/state.json"),
    entries.get(".egeria/state.json"),
  );
  assert.equal(
    verificationRepository.files.get(".egeria/migrations.jsonl"),
    entries.get(".egeria/migrations.jsonl"),
  );
});

test("multilingual removal refuses changed final bytes after persistence", async () => {
  const repository = createRepository(
    await installedEntries("portfolio", {
      booking: false,
      multilingual: true,
    }),
  );
  const result = await runApply(repository, {
    capability: "multilingual",
    inspectExpectedChanges: () => {
      repository.files.set(
        "apps/web/src/i18n/locale.ts",
        "concurrent final file\n",
      );
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(result.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
  assert.equal(repository.writes.length, 3);
});

function snapshot(entries) {
  return JSON.stringify(
    [...entries].sort(([left], [right]) => compareText(left, right)),
  );
}

function preserveModifiedAndEjectedSurfaces(entries) {
  const modifiedPath = "apps/web/content/en-CA/booking-calendly.yaml";
  const ejectedPath =
    "apps/web/src/integrations/booking-calendly/booking-content.ts";
  const modifiedContent = `${entries.get(modifiedPath)}\n# application change\n`;
  entries.set(modifiedPath, modifiedContent);

  const project = core.parseProjectYaml(entries.get(".egeria/project.yaml"));
  const state = core.parseStateJson(entries.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  const nextProject = {
    ...project.value,
    ejectedAreas: [ejectedPath],
  };
  const projectSource = core.serializeProjectYaml(nextProject);
  entries.set(".egeria/project.yaml", projectSource);
  const nextState = {
    ...state.value,
    managedSurfaces: state.value.managedSurfaces.map((surface) =>
      surface.path === ejectedPath
        ? { ...surface, ownership: "ejected" }
        : surface.identifier === "builder-project-configuration"
          ? {
              ...surface,
              fingerprint: core.fingerprintFileContent(
                encoder.encode(projectSource),
              ),
            }
          : surface,
    ),
    ejections: [ejectedPath],
  };
  entries.set(".egeria/state.json", core.serializeStateJson(nextState));
  return { ejectedPath, modifiedContent, modifiedPath };
}

test("capability removal preserves modified and already-ejected application surfaces", async () => {
  const entries = await installedEntries("portfolio");
  const { ejectedPath, modifiedContent, modifiedPath } =
    preserveModifiedAndEjectedSurfaces(entries);
  const ejectedContent = entries.get(ejectedPath);
  const repository = createRepository(entries);
  const plan = await approvedPlan(repository.reader);
  const expected = await expectedSuccessfulArtifacts(entries, plan);
  const { result } = await runApply(repository);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.preservedPaths, [ejectedPath, modifiedPath].sort());
  assert.equal(repository.files.get(modifiedPath), modifiedContent);
  assert.equal(repository.files.get(ejectedPath), ejectedContent);
  assert.equal(repository.files.get(".egeria/project.yaml"), expected.projectSource);
  assert.equal(repository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
  assert.equal(repository.files.get(".egeria/state.json"), expected.stateSource);
  assert.equal(
    repository.files.has(
      "apps/web/src/integrations/booking-calendly/booking-settings.ts",
    ),
    false,
  );
  assert.equal(
    repository.files.has(
      "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
    ),
    false,
  );
  const state = core.parseStateJson(expected.stateSource);
  const project = core.parseProjectYaml(expected.projectSource);
  assert.equal(state.ok, true);
  assert.equal(project.ok, true);
  assert.deepEqual(state.value.ejections, result.value.preservedPaths);
  assert.deepEqual(project.value.ejectedAreas, result.value.preservedPaths);
  assert.deepEqual(
    state.value.managedSurfaces
      .filter(({ path }) => result.value.preservedPaths.includes(path))
      .map(({ ownership }) => ownership),
    ["ejected", "ejected"],
  );
});

test("repeat capability removal refuses without mutating the persisted removed repository", async () => {
  const entries = await installedEntries("site");
  const repository = createRepository(entries);
  const initialPlan = await approvedPlan(repository.reader);
  const expected = await expectedSuccessfulArtifacts(entries, initialPlan);
  const first = await runApply(repository);
  assert.equal(first.result.ok, true, JSON.stringify(first.result));
  const beforeRepeat = snapshot(repository.files);
  const writesBeforeRepeat = repository.writes.length;
  const verifierCalls = [];
  const finalDiffCalls = [];

  const repeated = await core.applyCapabilityRemoval({
    root,
    capability: "booking-calendly",
    approvedPlanFingerprint: initialPlan.planFingerprint,
    reader: repository.reader,
    writer: repository.writer,
    verifier: successfulVerifier(verifierCalls),
    inspectWorktree: () => Promise.resolve(git),
    inspectExpectedChanges: (input) => {
      finalDiffCalls.push(input);
      return Promise.resolve({ ok: true });
    },
    now: () => completedAt,
  });

  assert.deepEqual(repeated, {
    ok: false,
    code: "CAPABILITY_NOT_INSTALLED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.equal(repository.writes.length, writesBeforeRepeat);
  assert.deepEqual(verifierCalls, []);
  assert.deepEqual(finalDiffCalls, []);
  assert.equal(snapshot(repository.files), beforeRepeat);
  assert.equal(repository.files.get(".egeria/project.yaml"), expected.projectSource);
  assert.equal(repository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
  assert.equal(repository.files.get(".egeria/state.json"), expected.stateSource);
});

test("capability removal refuses invalid roots, Git states, changed identity, and approval before writes", async () => {
  const entries = await installedEntries("portfolio");
  const baseRepository = createRepository(entries);
  const plan = await approvedPlan(baseRepository.reader);
  const cases = [
    {
      expectedCode: "GIT_WORKTREE_IDENTITY_INVALID",
      overrides: { root: "relative/project" },
    },
    ...[
      "GIT_WORKTREE_NOT_ISOLATED",
      "GIT_BRANCH_REQUIRED",
      "GIT_WORKTREE_DIRTY",
      "GIT_OPERATION_IN_PROGRESS",
      "GIT_WORKTREE_CONFLICTED",
    ].map((code) => ({
      expectedCode: code,
      overrides: {
        inspectWorktree: () => Promise.resolve({ ok: false, code }),
      },
    })),
    {
      expectedCode: "CAPABILITY_PLAN_APPROVAL_INVALID",
      overrides: { approvedPlanFingerprint: `sha256:${"0".repeat(64)}` },
    },
    {
      expectedCode: "GIT_WORKTREE_CHANGED",
      overrides: {
        inspectWorktree: (() => {
          let calls = 0;
          return () => {
            calls += 1;
            return Promise.resolve(
              calls === 1
                ? git
                : {
                    ok: true,
                    identity: { ...git.identity, revision: "1".repeat(40) },
                  },
            );
          };
        })(),
      },
    },
  ];

  for (const { expectedCode, overrides } of cases) {
    const repository = createRepository(entries);
    const before = snapshot(repository.files);
    const verifierCalls = [];
    const finalDiffCalls = [];
    const result = await core.applyCapabilityRemoval({
      root: overrides.root ?? root,
      capability: "booking-calendly",
      approvedPlanFingerprint:
        overrides.approvedPlanFingerprint ?? plan.planFingerprint,
      reader: repository.reader,
      writer: repository.writer,
      verifier: successfulVerifier(verifierCalls),
      inspectWorktree: overrides.inspectWorktree ?? (() => Promise.resolve(git)),
      inspectExpectedChanges: (input) => {
        finalDiffCalls.push(input);
        return Promise.resolve({ ok: true });
      },
      inspectRepositoryInventory: inspectEmptyRepositoryInventory,
      now: () => completedAt,
    });
    assert.deepEqual(result, {
      ok: false,
      code: expectedCode,
      phase: "precondition",
      recovery: "not-required",
    });
    assert.equal(snapshot(repository.files), before);
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(verifierCalls, []);
    assert.deepEqual(finalDiffCalls, []);
  }
});

test("capability removal refuses invalid controls, ejection disagreement, drift, and unsupported capability", async () => {
  const original = await installedEntries("portfolio");
  const cases = [];

  const invalidControls = new Map(original);
  invalidControls.set(".egeria/state.json", "{}\n");
  cases.push({ entries: invalidControls, code: "PROJECT_INSPECTION_INVALID" });

  const invalidEjections = new Map(original);
  const invalidProject = core.parseProjectYaml(
    invalidEjections.get(".egeria/project.yaml"),
  );
  assert.equal(invalidProject.ok, true);
  invalidEjections.set(
    ".egeria/project.yaml",
    core.serializeProjectYaml({
      ...invalidProject.value,
      ejectedAreas: ["apps/web/content/en-CA/booking-calendly.yaml"],
    }),
  );
  cases.push({ entries: invalidEjections, code: "PROJECT_EJECTION_INVALID" });

  const drifted = new Map(original);
  drifted.set(
    "apps/web/src/integrations/booking-calendly/booking-settings.ts",
    "drifted\n",
  );
  cases.push({ entries: drifted, code: "PROJECT_DRIFT_DETECTED" });

  for (const testCase of cases) {
    const repository = createRepository(testCase.entries);
    const before = snapshot(repository.files);
    const result = await core.applyCapabilityRemoval({
      root,
      capability: "booking-calendly",
      approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
      reader: repository.reader,
      writer: repository.writer,
      verifier: successfulVerifier([]),
      inspectWorktree: () => Promise.resolve(git),
      inspectExpectedChanges: () => Promise.resolve({ ok: true }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, testCase.code);
    assert.equal(result.phase, "precondition");
    assert.equal(result.recovery, "not-required");
    assert.equal(snapshot(repository.files), before);
    assert.deepEqual(repository.writes, []);
  }

  const unsupportedRepository = createRepository(original);
  const unsupported = await core.applyCapabilityRemoval({
    root,
    capability: "invented-capability",
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
    reader: unsupportedRepository.reader,
    writer: unsupportedRepository.writer,
    verifier: successfulVerifier([]),
    inspectWorktree: () => Promise.resolve(git),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
  });
  assert.deepEqual(unsupported, {
    ok: false,
    code: "CAPABILITY_REMOVAL_UNSUPPORTED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(unsupportedRepository.writes, []);
});

test("capability removal reports no-mutation and retained-prefix transformation failures", async () => {
  const entries = await installedEntries("portfolio");

  const unchangedRepository = createRepository(entries, { failBatch: 1 });
  const unchangedBefore = snapshot(unchangedRepository.files);
  const unchanged = await runApply(unchangedRepository);
  assert.deepEqual(unchanged.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "not-required",
  });
  assert.equal(snapshot(unchangedRepository.files), unchangedBefore);
  assert.deepEqual(unchanged.verifierCalls, []);
  assert.deepEqual(unchanged.expectedInspections, []);

  const partialRepository = createRepository(entries);
  const partialPlan = await approvedPlan(partialRepository.reader);
  const firstAction = partialPlan.actions[0];
  const originalWriter = partialRepository.writer.write;
  partialRepository.writer.write = async (changes) => {
    const first = changes[0];
    assert.ok(first);
    if (first.kind === "delete-file") {
      partialRepository.files.delete(first.path);
    } else {
      partialRepository.files.set(first.path, decoder.decode(first.content));
    }
    return { ok: false, sourceChanged: true };
  };
  const partial = await runApply(partialRepository);
  assert.deepEqual(partial.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  });
  assert.notEqual(
    partialRepository.files.get(firstAction.path),
    entries.get(firstAction.path),
  );
  for (const action of partialPlan.actions.slice(1)) {
    assert.equal(partialRepository.files.get(action.path), entries.get(action.path));
  }
  assert.deepEqual(partial.verifierCalls, []);
  assert.deepEqual(partial.expectedInspections, []);
  partialRepository.writer.write = originalWriter;

  const thrownRepository = createRepository(entries);
  const thrownPlan = await approvedPlan(thrownRepository.reader);
  thrownRepository.writer.write = async (changes) => {
    const first = changes[0];
    assert.ok(first);
    if (first.kind === "delete-file") {
      thrownRepository.files.delete(first.path);
    } else {
      thrownRepository.files.set(first.path, decoder.decode(first.content));
    }
    throw new Error("private transformation failure");
  };
  const thrown = await runApply(thrownRepository);
  assert.deepEqual(thrown.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  });
  assert.notEqual(
    thrownRepository.files.get(thrownPlan.actions[0].path),
    entries.get(thrownPlan.actions[0].path),
  );
});

test("capability removal retains transformed source and old receipts on verification and re-inference failures", async () => {
  const entries = await installedEntries("portfolio");
  const oldState = entries.get(".egeria/state.json");
  const oldMigrations = entries.get(".egeria/migrations.jsonl");

  const verificationRepository = createRepository(entries);
  const verificationPlan = await approvedPlan(verificationRepository.reader);
  const verificationExpected = await expectedSuccessfulArtifacts(
    entries,
    verificationPlan,
  );
  const verification = await runApply(verificationRepository, {
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({ ok: false, issues: [] });
      },
    },
  });
  assert.deepEqual(verification.result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  });
  assert.equal(
    verificationRepository.files.get(".egeria/project.yaml"),
    verificationExpected.projectSource,
  );
  assert.equal(verificationRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(
    verificationRepository.files.get(".egeria/migrations.jsonl"),
    oldMigrations,
  );
  assert.equal(verificationRepository.writes.length, 1);

  const inferenceRepository = createRepository(entries);
  const inferencePlan = await approvedPlan(inferenceRepository.reader);
  const driftPath = inferencePlan.actions.find(
    ({ kind }) => kind === "replace-file",
  ).path;
  const inference = await runApply(inferenceRepository, {
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        inferenceRepository.files.set(driftPath, "concurrent edit\n");
        return Promise.resolve({
          ok: true,
          value: { checks: core.ordinaryGenerationVerificationChecks },
        });
      },
    },
  });
  assert.deepEqual(inference.result, {
    ok: false,
    code: "CAPABILITY_REINFERENCE_FAILED",
    phase: "re-infer",
    recovery: "inspect-worktree",
  });
  assert.equal(inferenceRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(inferenceRepository.files.get(".egeria/migrations.jsonl"), oldMigrations);
  assert.equal(inferenceRepository.files.get(driftPath), "concurrent edit\n");
  assert.equal(inferenceRepository.writes.length, 1);
});

test("capability removal rejects incomplete, reordered, and extra verification receipts", async () => {
  const entries = await installedEntries("portfolio");
  const oldState = entries.get(".egeria/state.json");
  const oldMigrations = entries.get(".egeria/migrations.jsonl");
  const checks = core.ordinaryGenerationVerificationChecks;
  const invalidChecks = [
    checks.slice(0, -1),
    [checks[1], checks[0], ...checks.slice(2)],
    [...checks, checks[0]],
  ];

  for (const receivedChecks of invalidChecks) {
    const repository = createRepository(entries);
    const result = await runApply(repository, {
      verifier: {
        prepareLockfile() {
          throw new Error("not used");
        },
        verifyInIsolatedCopy() {
          return Promise.resolve({
            ok: true,
            value: { checks: receivedChecks },
          });
        },
      },
    });

    assert.deepEqual(result.result, {
      ok: false,
      code: "CAPABILITY_VERIFICATION_FAILED",
      phase: "verify",
      recovery: "inspect-worktree",
    });
    assert.equal(repository.writes.length, 1);
    assert.equal(repository.files.get(".egeria/state.json"), oldState);
    assert.equal(
      repository.files.get(".egeria/migrations.jsonl"),
      oldMigrations,
    );
    assert.deepEqual(result.expectedInspections, []);
  }
});

test("capability removal preserves exact persistence prefixes across migration and state failures", async () => {
  const entries = await installedEntries("site");
  const planRepository = createRepository(entries);
  const plan = await approvedPlan(planRepository.reader);
  const expected = await expectedSuccessfulArtifacts(entries, plan);
  const oldState = entries.get(".egeria/state.json");
  const oldMigrations = entries.get(".egeria/migrations.jsonl");

  const invalidClockRepository = createRepository(entries);
  const invalidClock = await runApply(invalidClockRepository, {
    now: () => "not-a-time",
  });
  assert.deepEqual(invalidClock.result, {
    ok: false,
    code: "CAPABILITY_MIGRATION_RECORD_INVALID",
    phase: "re-infer",
    recovery: "inspect-worktree",
  });
  assert.equal(invalidClockRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(invalidClockRepository.files.get(".egeria/migrations.jsonl"), oldMigrations);
  assert.equal(invalidClockRepository.files.get(".egeria/project.yaml"), expected.projectSource);

  const migrationRepository = createRepository(entries, { failBatch: 2 });
  const migrationFailure = await runApply(migrationRepository);
  assert.deepEqual(migrationFailure.result, {
    ok: false,
    code: "CAPABILITY_MIGRATION_WRITE_FAILED",
    phase: "persist-migration",
    recovery: "inspect-worktree",
  });
  assert.equal(migrationRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(migrationRepository.files.get(".egeria/migrations.jsonl"), oldMigrations);
  assert.equal(migrationRepository.files.get(".egeria/project.yaml"), expected.projectSource);

  const uncertainRepository = createRepository(entries);
  const uncertainWrite = uncertainRepository.writer.write;
  let uncertainBatch = 0;
  uncertainRepository.writer.write = async (changes) => {
    uncertainBatch += 1;
    if (uncertainBatch === 2) {
      uncertainRepository.files.set(
        ".egeria/migrations.jsonl",
        "uncertain prefix\n",
      );
      return { ok: false, sourceChanged: true };
    }
    return uncertainWrite(changes);
  };
  const uncertainFailure = await runApply(uncertainRepository);
  assert.deepEqual(uncertainFailure.result, {
    ok: false,
    code: "CAPABILITY_MIGRATION_WRITE_FAILED",
    phase: "persist-migration",
    recovery: "inspect-worktree",
  });
  assert.equal(uncertainRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(
    uncertainRepository.files.get(".egeria/migrations.jsonl"),
    "uncertain prefix\n",
  );

  const corruptMigrationRepository = createRepository(entries, {
    afterWrite({ batch, files }) {
      if (batch === 2) {
        files.set(".egeria/migrations.jsonl", "corrupt migration prefix\n");
      }
    },
  });
  const corruptMigration = await runApply(corruptMigrationRepository);
  assert.deepEqual(corruptMigration.result, {
    ok: false,
    code: "CAPABILITY_MIGRATION_WRITE_FAILED",
    phase: "persist-migration",
    recovery: "inspect-worktree",
  });
  assert.equal(corruptMigrationRepository.writes.length, 2);
  assert.deepEqual(corruptMigrationRepository.writes[1], [
    { kind: "replace-file", path: ".egeria/migrations.jsonl" },
  ]);
  assert.equal(corruptMigrationRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(
    corruptMigrationRepository.files.get(".egeria/migrations.jsonl"),
    "corrupt migration prefix\n",
  );
  assert.equal(
    corruptMigrationRepository.files.get(".egeria/project.yaml"),
    expected.projectSource,
  );

  const stateRepository = createRepository(entries, { failBatch: 3 });
  const stateFailure = await runApply(stateRepository);
  assert.deepEqual(stateFailure.result, {
    ok: false,
    code: "CAPABILITY_STATE_WRITE_FAILED",
    phase: "persist-state",
    recovery: "inspect-worktree",
  });
  assert.equal(stateRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(stateRepository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
  assert.equal(stateRepository.files.get(".egeria/project.yaml"), expected.projectSource);
});

test("capability removal retains persisted receipts on post-state, final-diff, and final-byte failures", async () => {
  const entries = await installedEntries("portfolio");
  const planRepository = createRepository(entries);
  const plan = await approvedPlan(planRepository.reader);
  const expected = await expectedSuccessfulArtifacts(entries, plan);

  const postStateRepository = createRepository(entries, {
    afterWrite({ batch, files }) {
      if (batch === 3) {
        files.set(
          ".egeria/migrations.jsonl",
          files
            .get(".egeria/migrations.jsonl")
            .replace(completedAt, "2026-08-22T15:00:00.001Z"),
        );
      }
    },
  });
  const postState = await runApply(postStateRepository);
  assert.deepEqual(postState.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
  assert.equal(postStateRepository.files.get(".egeria/state.json"), expected.stateSource);
  assert.notEqual(postStateRepository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);

  const diffRepository = createRepository(entries);
  const diffFailure = await runApply(diffRepository, {
    inspectExpectedChanges: () =>
      Promise.resolve({ ok: false, code: "GIT_WORKTREE_CHANGED" }),
  });
  assert.deepEqual(diffFailure.result, {
    ok: false,
    code: "GIT_WORKTREE_CHANGED",
    phase: "final-diff",
    recovery: "inspect-worktree",
  });
  assert.equal(diffRepository.files.get(".egeria/project.yaml"), expected.projectSource);
  assert.equal(diffRepository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
  assert.equal(diffRepository.files.get(".egeria/state.json"), expected.stateSource);

  const raceRepository = createRepository(entries);
  const deletedPath = plan.actions.find(({ kind }) => kind === "delete-file").path;
  const raceFailure = await runApply(raceRepository, {
    inspectExpectedChanges: () => {
      raceRepository.files.set(deletedPath, "concurrent final file\n");
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(raceFailure.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
  assert.equal(raceRepository.files.get(".egeria/project.yaml"), expected.projectSource);
  assert.equal(raceRepository.files.get(".egeria/migrations.jsonl"), expected.migrationSource);
  assert.equal(raceRepository.files.get(".egeria/state.json"), expected.stateSource);
  assert.equal(raceRepository.files.get(deletedPath), "concurrent final file\n");
});

test("analytics removal retains failure prefixes and final authority", async () => {
  const entries = await installedEntries("portfolio", {
    booking: false,
    analytics: true,
  });
  const oldState = entries.get(".egeria/state.json");
  const oldMigrations = entries.get(".egeria/migrations.jsonl");

  const unsafeRepository = createRepository(entries);
  const unsafeBefore = snapshot(unsafeRepository.files);
  const unsafe = await runApply(unsafeRepository, {
    capability: "analytics",
    root: "relative/project",
  });
  assert.deepEqual(unsafe.result, {
    ok: false,
    code: "GIT_WORKTREE_IDENTITY_INVALID",
    phase: "precondition",
    recovery: "not-required",
  }, "unsafe root refusal");
  assert.equal(snapshot(unsafeRepository.files), unsafeBefore);
  assert.deepEqual(unsafeRepository.writes, []);

  const partialRepository = createRepository(entries);
  const partialPlan = await approvedPlan(partialRepository.reader, "analytics");
  partialRepository.writer.write = async (changes) => {
    const first = changes[0];
    assert.ok(first);
    if (first.kind === "delete-file") {
      partialRepository.files.delete(first.path);
    } else {
      partialRepository.files.set(first.path, decoder.decode(first.content));
    }
    return { ok: false, sourceChanged: true };
  };
  const partial = await runApply(partialRepository, {
    capability: "analytics",
  });
  assert.deepEqual(partial.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  }, "partial transform failure");
  assert.notEqual(
    partialRepository.files.get(partialPlan.actions[0].path),
    entries.get(partialPlan.actions[0].path),
  );

  const verificationRepository = createRepository(entries);
  const verification = await runApply(verificationRepository, {
    capability: "analytics",
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({ ok: false, issues: [] });
      },
    },
  });
  assert.deepEqual(verification.result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  }, "verification failure");
  assert.equal(verificationRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(
    verificationRepository.files.get(".egeria/migrations.jsonl"),
    oldMigrations,
  );
  assert.equal(verificationRepository.writes.length, 1);

  const planRepository = createRepository(entries);
  const plan = await approvedPlan(planRepository.reader, "analytics");
  const expected = await expectedSuccessfulArtifacts(entries, plan, "analytics");
  const stateRepository = createRepository(entries, { failBatch: 3 });
  const stateFailure = await runApply(stateRepository, {
    capability: "analytics",
  });
  assert.deepEqual(stateFailure.result, {
    ok: false,
    code: "CAPABILITY_STATE_WRITE_FAILED",
    phase: "persist-state",
    recovery: "inspect-worktree",
  }, "state persistence failure");
  assert.equal(stateRepository.files.get(".egeria/state.json"), oldState);
  assert.equal(
    stateRepository.files.get(".egeria/migrations.jsonl"),
    expected.migrationSource,
  );

  const postStateRepository = createRepository(entries, {
    afterWrite({ batch, files }) {
      if (batch === 3) {
        files.set(
          ".egeria/migrations.jsonl",
          files
            .get(".egeria/migrations.jsonl")
            .replace(completedAt, "2026-08-22T15:00:00.001Z"),
        );
      }
    },
  });
  const postState = await runApply(postStateRepository, {
    capability: "analytics",
  });
  assert.deepEqual(postState.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  }, "post-state failure");
  assert.equal(
    postStateRepository.files.get(".egeria/state.json"),
    expected.stateSource,
  );

  const finalDiffRepository = createRepository(entries);
  const finalDiff = await runApply(finalDiffRepository, {
    capability: "analytics",
    inspectExpectedChanges: () =>
      Promise.resolve({ ok: false, code: "GIT_WORKTREE_CHANGED" }),
  });
  assert.deepEqual(finalDiff.result, {
    ok: false,
    code: "GIT_WORKTREE_CHANGED",
    phase: "final-diff",
    recovery: "inspect-worktree",
  }, "final diff refusal");
  assert.equal(
    finalDiffRepository.files.get(".egeria/state.json"),
    expected.stateSource,
  );

  const finalBytesRepository = createRepository(entries);
  const deletedPath = plan.actions.find(({ kind }) => kind === "delete-file").path;
  const finalBytes = await runApply(finalBytesRepository, {
    capability: "analytics",
    inspectExpectedChanges: () => {
      finalBytesRepository.files.set(deletedPath, "concurrent final file\n");
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(finalBytes.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  }, "final byte refusal");
  assert.equal(finalBytesRepository.files.get(".egeria/state.json"), expected.stateSource);
  assert.equal(
    finalBytesRepository.files.get(deletedPath),
    "concurrent final file\n",
  );
});


for (const cohort of currentCohorts) test(`${cohort.label} optional lifecycle preserves its generation across every supported selection`, async () => {
  for (const profile of ["portfolio", "site", "app"]) {
    for (const operation of appOperations) {
      const otherOptions = ["booking", "multilingual", "analytics"].filter(option => option !== operation.option);
      for (let selection = 0; selection < 4; selection++) {
        const options = { generation: cohort.generation, [operation.option]: operation.kind === "removal", [otherOptions[0]]: Boolean(selection & 1), [otherOptions[1]]: Boolean(selection & 2) };
        const entries = await installedEntries(profile, options);
        const repository = createRepository(entries);
        const before = snapshot(repository.files);
        const planned = await planAppOperation(repository, operation);
        assert.equal(planned.ok, true, `${profile}/${selection}: ${JSON.stringify(planned)}`);
        const applied = await applyAppOperation(repository, operation, planned.value, {
          verifier: successfulVerifier([], profile === "app" ? appVerifierChecks : core.ordinaryGenerationVerificationChecks),
        });
        assert.equal(applied.ok, true, JSON.stringify(applied));
        assert.equal(applied.value.status, "verified-final-diff-approval-required");
        assert.equal(repository.files.get("apps/web/package.json"), entries.get("apps/web/package.json"));
        assert.equal(repository.files.get("pnpm-lock.yaml"), entries.get("pnpm-lock.yaml"));
        const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
        assert.equal(state.ok, true);
        assert.deepEqual(state.value.origin, { profile, recipeVersion: cohort.versions[profile] });
        assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.11.0");
        assert.equal(state.value.lastSuccessfulVerification.checks.includes("worker-integration"), profile === "app");
        const expected = await installedEntries(profile, { ...options, [operation.option]: operation.kind === "addition" });
        for (const [path, content] of expected) if (!path.startsWith(".egeria/")) assert.deepEqual(repository.files.get(path), content, path);
        assert.deepEqual([...repository.files.keys()].sort(), [...expected.keys()].sort());
      }
    }
  }
});

async function environmentContactEntries(profile = "portfolio", options = {}) {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const owner = await mkdtemp(join(tmpdir(), "egeria-contact-lifecycle-"));
  try {
    const destination = join(owner, "project");
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    const generated = await core.generateProject({
      request: { profile, projectName: "contact-lifecycle", displayName: "Contact Lifecycle", ...(options.analytics ? { analytics: options.analytics } : {}), ...(options.booking ? { bookingCalendly: { mode: options.booking } } : {}), ...(options.contact ? { contactFormWeb3Forms: true } : {}), ...(options.multilingual ? { multilingual: true } : {}) },
      destination, renderingContext: {
        ...core.createApplicationEnvironmentRenderingContext(false, false, false, options.retainConsent, options.retainDeployment),
        ...(options.retainPublicContentRouting ? { retainPublicContentRouting: true } : {}),
      },
      verifier: {
        async prepareLockfile(root) {
          const version = profile === "portfolio" ? "portfolio-0.12.0" : profile === "site" ? "site-0.13.0" : "app-0.3.0";
          await writeFile(join(root, "pnpm-lock.yaml"), await readFile(resolve(packageRoot, `lockfiles/web-recipe-${version}-next-16.5.2/${options.retainDeployment ? "pnpm-lock.standards-0.1.0-parse5-8.1.1-minimatch-11.0.25.yaml" : "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml"}`)));
          return { ok: true, value: undefined };
        },
        async verifyInIsolatedCopy() { return { ok: true, value: { checks } }; },
      },
    });
    assert.equal(generated.ok, true, JSON.stringify(generated.issues));
    return await loadTextEntries(destination);
  } finally { await rm(owner, { recursive: true, force: true }); }
}

test("combined public selections recompose exactly within each installed deployment family", async () => {
  const capabilities = [
    ["contact-form-web3forms", "contact", true],
    ["booking-calendly", "booking", "popup"],
    ["analytics", "analytics", environmentAnalyticsSelection],
    ["multilingual", "multilingual", true],
  ];
  for (const retainDeployment of [false, true]) {
    const selection = { retainDeployment, ...Object.fromEntries(capabilities.map(([, option, value]) => [option, value])) };
    const combined = await environmentContactEntries("site", selection);
    for (const [capability, option] of capabilities) {
      const repository = createRepository(combined);
      const withoutCapability = await environmentContactEntries("site", { ...selection, [option]: undefined });
      for (const [plan, apply, expected] of [
        [core.planCapabilityRemoval, core.applyCapabilityRemoval, withoutCapability],
        [core.planCapabilityAddition, core.applyCapabilityAddition, combined],
      ]) {
        const addingProvider = apply === core.applyCapabilityAddition && (option === "booking" || option === "analytics");
        const common = { reader: repository.reader, git, capability,
          inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
          ...(addingProvider ? { settings: option === "booking" ? { mode: "popup" } : environmentAnalyticsSelection } : {}),
        };
        const planned = await plan(common);
        assert.equal(planned.ok, true, `${capability}: ${JSON.stringify(planned)}`);
        const result = await apply({ ...common, root, writer: repository.writer,
          approvedPlanFingerprint: planned.value.planFingerprint, verifier: successfulVerifier([]),
          inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }),
          inspectExpectedChanges: async () => ({ ok: true }),
        });
        assert.equal(result.ok, true, `${capability}: ${JSON.stringify(result)}`);
        assert.deepEqual([...repository.files.keys()].sort(), [...expected.keys()].sort(), capability);
        for (const [path, content] of expected) {
          if (path !== ".egeria/state.json" && path !== ".egeria/migrations.jsonl") {
            assert.equal(repository.files.get(path), content, `${capability}: ${path}`);
          }
        }
        const state = JSON.parse(repository.files.get(".egeria/state.json"));
        const expectedState = JSON.parse(expected.get(".egeria/state.json"));
        assert.deepEqual(state.installedCapabilities, expectedState.installedCapabilities);
        const migrationPath = ".egeria/migrations.jsonl";
        const migrationSource = repository.files.get(migrationPath);
        assert.deepEqual(state.managedSurfaces, expectedState.managedSurfaces.map(surface =>
          surface.path === migrationPath ? { ...surface, fingerprint: core.fingerprintFileContent(encoder.encode(migrationSource)) } : surface,
        ));
        const migrations = core.parseMigrationLog(migrationSource);
        assert.equal(migrations.ok, true);
        assert.deepEqual(migrations.value.map(({ identifier }) => identifier), state.appliedMigrations);
        assert.equal(migrations.value.length, apply === core.applyCapabilityRemoval ? 1 : 2);
      }
    }
  }
});

test("partial public build custody refuses capability changes before writes", async () => {
  const entries = await environmentContactEntries("site", { booking: "popup" });
  const state = JSON.parse(entries.get(".egeria/state.json"));
  state.managedSurfaces = state.managedSurfaces.filter(({ identifier }) => identifier !== "deployment-document-metadata");
  entries.set(".egeria/state.json", core.serializeStateJson(state));
  const repository = createRepository(entries);
  for (const [plan, apply, capability] of [
    [core.planCapabilityAddition, core.applyCapabilityAddition, "contact-form-web3forms"],
    [core.planCapabilityRemoval, core.applyCapabilityRemoval, "booking-calendly"],
  ]) {
    const common = { reader: repository.reader, git, capability,
      inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
    const planned = await plan(common);
    assert.equal(planned.issues?.[0]?.code, "PROJECT_INSPECTION_INVALID");
    const applied = await apply({ ...common, root, writer: repository.writer,
      approvedPlanFingerprint: `sha256:${"a".repeat(64)}`,
      inspectWorktree: async () => git,
      verifier: { async verifyInIsolatedCopy() { assert.fail("partial custody must not verify"); } },
    });
    assert.deepEqual(applied, { ok: false, code: "PROJECT_INSPECTION_INVALID", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(repository.files, entries);
  }
});

test("environment contact lifecycle preserves all profile and multilingual neighbors across re-add", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  for (const profile of ["portfolio", "site", "app"]) {
    for (const multilingual of [false, true]) {
      const repository = createRepository(await environmentContactEntries(profile, { multilingual }));
      const initialLayout = repository.files.get("apps/web/app/layout.tsx");
      const initialLock = repository.files.get("pnpm-lock.yaml");
      const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
      for (const operation of ["add", "remove", "add"]) {
        const common = { reader: repository.reader, git, capability: "contact-form-web3forms", renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
        const planned = await (operation === "remove" ? core.planCapabilityRemoval(common) : core.planCapabilityAddition(common));
        assert.equal(planned.ok, true, JSON.stringify(planned.issues));
        const calls = [];
        const input = { ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
          verifier: successfulVerifier(calls, checks), inspectWorktree: async () => git,
          inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
        };
        const result = await (operation === "remove" ? core.applyCapabilityRemoval(input) : core.applyCapabilityAddition(input));
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(calls.length, 1);
        assert.equal(repository.files.get("pnpm-lock.yaml"), initialLock);
        const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
        assert.equal(state.ok, true, JSON.stringify(state));
        assert.equal(state.value.installedCapabilities.some(value => value.identifier === "multilingual"), multilingual);
        assert.equal(state.value.installedCapabilities.some(value => value.identifier === "app-foundation"), profile === "app");
        assert.equal(state.value.installedCapabilities.find(value => value.identifier === "contact-form-web3forms")?.version, operation === "remove" ? undefined : "0.2.0");
        if (operation === "remove") assert.equal(repository.files.get("apps/web/app/layout.tsx"), initialLayout);
        const snapshot = await core.readVerifiedProjectSnapshot(repository.reader, renderingContext);
        assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
        assert.deepEqual(await core.doctorRepository({ reader: repository.reader, catalog: snapshot.value.catalog, profiles: snapshot.value.profiles, projectSchemaVersion: "2.0.0" }), { healthy: true, diagnostics: [] });
      }
      const state = JSON.parse(repository.files.get(".egeria/state.json"));
      assert.deepEqual(state.appliedMigrations, ["add-contact-form-web3forms-0-2-0", "remove-contact-form-web3forms-0-2-0", "add-contact-form-web3forms-0-2-0"]);
    }
  }
});


test("environment contact removal preserves edited source and refuses re-add over ejections", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const repository = createRepository(await environmentContactEntries("site", { contact: true, multilingual: true }));
  const path = "docs/contact-form-web3forms.md";
  const customSource = repository.files.get(path) + "\nApplication-owned operator note.\n";
  repository.files.set(path, customSource);
  const common = { reader: repository.reader, git, capability: "contact-form-web3forms", renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
  const planned = await core.planCapabilityRemoval(common);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.ok(planned.value.actions.some(action => action.path === path && action.kind === "preserve-file-and-eject"));
  const result = await core.applyCapabilityRemoval({ ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
    verifier: successfulVerifier([]), inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(repository.files.get(path), customSource);
  const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"), "2.0.0");
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
  assert.equal(project.ok, true); assert.equal(state.ok, true);
  assert.deepEqual(project.value.ejectedAreas, [path]);
  assert.deepEqual(state.value.ejections, [path]);
  const readdition = await core.planCapabilityAddition(common);
  assert.equal(readdition.ok, false);
  assert.equal(readdition.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
});

test("environment contact removal rechecks controls before transform and keeps state on verifier failure", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("portfolio", { contact: true });
  for (const lateChange of [true, false]) {
    const repository = createRepository(entries);
    const common = { reader: repository.reader, git, capability: "contact-form-web3forms", renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
    const plan = await core.planCapabilityRemoval(common);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const originalState = repository.files.get(".egeria/state.json");
    let inspections = 0;
    let verifications = 0;
    const result = await core.applyCapabilityRemoval({ ...common, root, writer: repository.writer, approvedPlanFingerprint: plan.value.planFingerprint,
      inspectWorktree: async () => { if (++inspections === 2 && lateChange) repository.files.set(".egeria/state.json", originalState + "\n"); return git; },
      inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() { verifications++; return { ok: false, issues: [] }; } },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, lateChange ? "CAPABILITY_PLAN_APPROVAL_INVALID" : "CAPABILITY_VERIFICATION_FAILED");
    assert.equal(repository.writes.length, lateChange ? 0 : 1);
    assert.equal(verifications, lateChange ? 0 : 1);
    assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
    assert.equal(repository.files.get(".egeria/state.json"), originalState + (lateChange ? "\n" : ""));
  }
});


test("environment booking lifecycle preserves both provider installation orders and profile neighbors", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  for (const [profile, mode] of [["portfolio", "link"], ["site", "popup"], ["app", "inline"]]) {
    const multilingual = profile === "site";
    const repository = createRepository(await environmentContactEntries(profile, { multilingual }));
    const initialLock = repository.files.get("pnpm-lock.yaml");
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    let booking = false;
    let contact = false;
    for (const [operation, capability] of [["add", "booking-calendly"], ["add", "contact-form-web3forms"], ["remove", "booking-calendly"], ["add", "booking-calendly"], ["remove", "contact-form-web3forms"], ["add", "contact-form-web3forms"]]) {
      const common = { reader: repository.reader, git, capability, renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
        ...(operation === "add" && capability === "booking-calendly" ? { settings: { mode } } : {}) };
      const planned = await (operation === "remove" ? core.planCapabilityRemoval(common) : core.planCapabilityAddition(common));
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const calls = [];
      const input = { ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
        verifier: successfulVerifier(calls, checks), inspectWorktree: async () => git,
        inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }) };
      const result = await (operation === "remove" ? core.applyCapabilityRemoval(input) : core.applyCapabilityAddition(input));
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(calls.length, 1);
      if (capability === "booking-calendly") booking = operation === "add"; else contact = operation === "add";
      assert.equal(repository.files.get("pnpm-lock.yaml"), initialLock);
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"), "2.0.0");
      assert.equal(project.ok, true);
      assert.deepEqual(project.value.capabilitySettings, booking ? { "booking-calendly": { mode } } : {});
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
      assert.equal(state.ok, true);
      for (const [identifier, wanted] of [["booking-calendly", booking], ["contact-form-web3forms", contact]]) assert.equal(state.value.installedCapabilities.find(value => value.identifier === identifier)?.version, wanted ? "0.2.0" : undefined);
      assert.equal(state.value.installedCapabilities.some(value => value.identifier === "multilingual"), multilingual);
      assert.equal(state.value.installedCapabilities.some(value => value.identifier === "app-foundation"), profile === "app");
      const expected = await environmentContactEntries(profile, { multilingual, contact, ...(booking ? { booking: mode } : {}) });
      for (const [path, content] of expected) if (!path.startsWith(".egeria/")) assert.deepEqual(repository.files.get(path), content, path);
      assert.deepEqual([...repository.files.keys()].sort(), [...expected.keys()].sort());
    }
  }
});

test("environment booking removal preserves edited guide and refuses re-add over its ejection", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const repository = createRepository(await environmentContactEntries("site", { booking: "popup", contact: true, multilingual: true }));
  const path = "docs/booking-calendly.md";
  const custom = repository.files.get(path) + "\nApplication-owned booking guidance.\n";
  repository.files.set(path, custom);
  const common = { reader: repository.reader, git, capability: "booking-calendly", renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
  const planned = await core.planCapabilityRemoval(common);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.ok(planned.value.actions.some(action => action.path === path && action.kind === "preserve-file-and-eject"));
  const removed = await core.applyCapabilityRemoval({ ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
    verifier: successfulVerifier([]), inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }) });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(repository.files.get(path), custom);
  assert.deepEqual(JSON.parse(repository.files.get(".egeria/state.json")).ejections, [path]);
  const readd = await core.planCapabilityAddition({ ...common, settings: { mode: "popup" } });
  assert.equal(readd.ok, false);
  assert.equal(readd.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
});

const environmentAnalyticsSelection = {
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
};

function bookingBrowserDeclaration(files) {
  return JSON.parse(files.get(".egeria/state.json")).managedSurfaces
    .find(surface => surface.path === bookingBrowserSpecificationPath);
}

async function applyBookingViewOperation(repository, operation, checks) {
  const plan = await planAppOperation(repository, operation);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const beforeState = repository.files.get(".egeria/state.json");
  const beforeMigrations = repository.files.get(".egeria/migrations.jsonl");
  const calls = [];
  const verifier = successfulVerifier(calls, checks);
  const result = await applyAppOperation(repository, operation, plan.value, {
    verifier: {
      ...verifier,
      async verifyInIsolatedCopy(root) {
        assert.equal(repository.files.get(".egeria/state.json"), beforeState);
        assert.equal(repository.files.get(".egeria/migrations.jsonl"), beforeMigrations);
        return verifier.verifyInIsolatedCopy(root);
      },
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(calls, [root]);
  assert.deepEqual(repository.writes.slice(-2).map(batch => batch.map(({ path }) => path)),
    [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  return plan.value;
}

test("pristine prior Calendly browser specifications remove and re-add with exact source and state", async () => {
  for (const [profile, mode] of [["portfolio", "link"], ["site", "popup"], ["app", "inline"]]) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const retainDeployment of [false, true]) {
      const fresh = await environmentContactEntries(profile, { booking: mode, multilingual: profile === "site", retainDeployment });
      const prior = await withPriorBookingBrowserSpecification(fresh);
      const path = bookingBrowserSpecificationPath;
      assert.notEqual(prior.get(path), fresh.get(path));
      const repository = createRepository(prior);
      const removed = await applyBookingViewOperation(repository, { kind: "removal", capability: "booking-calendly" }, checks);
      assert.equal(removed.actions.find(action => action.path === path)?.kind, "delete-file");
      assert.equal(repository.files.has(path), false);
      assert.equal(bookingBrowserDeclaration(repository.files), undefined);
      const absent = await core.readVerifiedProjectSnapshot(repository.reader);
      assert.equal(absent.ok, true, JSON.stringify(absent));
      assert.equal(Object.hasOwn(absent.value.renderingContext, "retainBookingBrowserSpecification"), false);
      await applyBookingViewOperation(repository, { kind: "addition", capability: "booking-calendly", settings: { mode } }, checks);
      assert.equal(repository.files.get(path), fresh.get(path));
      assert.deepEqual(bookingBrowserDeclaration(repository.files), bookingBrowserDeclaration(fresh));
      assert.deepEqual(JSON.parse(repository.files.get(".egeria/state.json")).appliedMigrations,
        ["remove-booking-calendly-0-2-0", "add-booking-calendly-0-2-0"]);
      assert.equal(repository.files.get("pnpm-lock.yaml"), prior.get("pnpm-lock.yaml"));
      const restored = await core.readVerifiedProjectSnapshot(repository.reader);
      assert.equal(restored.ok, true, JSON.stringify(restored));
      assert.equal(Object.hasOwn(restored.value.renderingContext, "retainBookingBrowserSpecification"), false);
    }
  }
});

test("neighboring capability changes preserve the installed Calendly browser specification", async () => {
  for (const [profile, mode] of [["portfolio", "link"], ["site", "popup"], ["app", "inline"]]) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const retainDeployment of [false, true]) {
      const fresh = await environmentContactEntries(profile, {
        booking: mode, analytics: environmentAnalyticsSelection, multilingual: profile === "site", retainDeployment,
      });
      const prior = await withPriorBookingBrowserSpecification(fresh);
      const path = bookingBrowserSpecificationPath;
      const repository = createRepository(prior);
      for (const operation of [
        { kind: "removal", capability: "analytics" },
        { kind: "addition", capability: "contact-form-web3forms" },
      ]) {
        const plan = await applyBookingViewOperation(repository, operation, checks);
        assert.equal(core.fingerprintFileContent(encoder.encode(repository.files.get(path))),
          bookingBrowserDeclaration(prior).fingerprint, "unchanged installed booking specification bytes");
        assert.equal(repository.files.get(path), prior.get(path));
        assert.deepEqual(bookingBrowserDeclaration(repository.files), bookingBrowserDeclaration(prior));
        assert.ok(plan.actions.every(action => action.path !== path));
        const installed = await core.readVerifiedProjectSnapshot(repository.reader);
        assert.equal(installed.ok, true, JSON.stringify(installed));
        assert.equal(installed.value.renderingContext.retainBookingBrowserSpecification, true);
      }
      const removed = await applyBookingViewOperation(repository, { kind: "removal", capability: "booking-calendly" }, checks);
      assert.equal(removed.actions.find(action => action.path === path)?.kind, "delete-file");
      assert.equal(repository.files.has(path), false);
      assert.equal(bookingBrowserDeclaration(repository.files), undefined);
      await applyBookingViewOperation(repository, { kind: "addition", capability: "booking-calendly", settings: { mode } }, checks);
      assert.equal(repository.files.get(path), fresh.get(path));
      assert.deepEqual(bookingBrowserDeclaration(repository.files), bookingBrowserDeclaration(fresh));
    }
  }
});

test("booking removal preserves prior edited specifications and refuses surviving authored catalog references", async () => {
  const fresh = await environmentContactEntries("site", { booking: "popup", multilingual: true });
  const prior = await withPriorBookingBrowserSpecification(fresh);
  const path = bookingBrowserSpecificationPath;
  const removal = { kind: "removal", capability: "booking-calendly" };
  const addition = { kind: "addition", capability: "booking-calendly", settings: { mode: "popup" } };
  const custom = 'import { expect, test } from "./application-test";\n' +
    'test("retained site coverage", async ({ page }) => { await expect(page).toHaveTitle(/Studio/); });\n';

  for (const alreadyEjected of [false, true]) {
    const repository = createRepository(prior);
    repository.files.set(path, custom);
    if (alreadyEjected) {
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
      assert.equal(project.ok, true);
      assert.equal(state.ok, true);
      const projectSource = core.serializeProjectYaml({ ...project.value, ejectedAreas: [path] });
      repository.files.set(".egeria/project.yaml", projectSource);
      repository.files.set(".egeria/state.json", core.serializeStateJson({
        ...state.value, ejections: [path],
        managedSurfaces: state.value.managedSurfaces.map(surface => surface.path === path
          ? { ...surface, ownership: "ejected" }
          : surface.path === ".egeria/project.yaml"
            ? { ...surface, fingerprint: core.fingerprintFileContent(encoder.encode(projectSource)) }
            : surface),
      }));
    }
    const installed = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(installed.ok, true, JSON.stringify(installed));
    assert.equal(installed.value.renderingContext.retainBookingBrowserSpecification, true);
    const removed = await applyBookingViewOperation(repository, removal, core.ordinaryGenerationVerificationChecks);
    assert.equal(removed.actions.find(action => action.path === path)?.kind, "preserve-file-and-eject");
    assert.equal(repository.files.get(path), custom);
    assert.equal(bookingBrowserDeclaration(repository.files).ownership, "ejected");
    assert.equal(bookingBrowserDeclaration(repository.files).fingerprint, bookingBrowserDeclaration(prior).fingerprint);
    const refused = await planAppOperation(repository, addition);
    assert.equal(refused.ok, false);
    assert.equal(refused.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
  }

  const repository = createRepository(fresh);
  const pristine = await planAppOperation(repository, removal);
  assert.equal(pristine.ok, true, JSON.stringify(pristine));
  repository.files.set(path, fresh.get(path) + "\n// Application-specific booking coverage.\n");
  const before = new Map(repository.files);
  const refused = await planAppOperation(repository, removal);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.deepEqual(refused.issues.map(issue => [issue.code, issue.path]), [
    ["CAPABILITY_REMOVAL_REFERENCE_CONFLICT", [path]],
  ]);
  const calls = [];
  const applied = await applyAppOperation(repository, removal, pristine.value, {
    verifier: successfulVerifier(calls),
  });
  assert.deepEqual(applied, { ok: false, code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", conflicts: [path],
    phase: "precondition", recovery: "not-required" });
  assert.deepEqual(repository.files, before);
  assert.deepEqual(repository.writes, []);
  assert.deepEqual(calls, []);

  const state = core.parseStateJson(prior.get(".egeria/state.json"));
  assert.equal(state.ok, true);
  for (const { controls, code } of [
    { controls: { managedSurfaces: state.value.managedSurfaces.filter(surface => surface.path !== path) },
      code: "PROJECT_DRIFT_DETECTED" },
    { controls: { managedSurfaces: state.value.managedSurfaces.map(surface => surface.path === path
      ? { ...surface, fingerprint: core.fingerprintFileContent(encoder.encode("Unknown prior specification")) } : surface) },
      code: "PROJECT_DRIFT_DETECTED" },
    { controls: { ejections: [path], managedSurfaces: state.value.managedSurfaces.map(surface => surface.path === path
      ? { ...surface, ownership: "ejected" } : surface) }, code: "PROJECT_EJECTION_INVALID" },
  ]) {
    const invalid = createRepository(prior);
    invalid.files.set(".egeria/state.json", core.serializeStateJson({ ...state.value, ...controls }));
    const drift = await planAppOperation(invalid, removal);
    assert.equal(drift.ok, false);
    assert.equal(drift.issues[0].code, code);
    assert.deepEqual(invalid.writes, []);
  }
});

function contactBrowserDeclaration(files) {
  return JSON.parse(files.get(".egeria/state.json")).managedSurfaces.find(surface => surface.path === contactBrowserSpecificationPath);
}

async function applyContactViewOperation(repository, operation, checks, expectedPlan = undefined) {
  const before = new Map(repository.files);
  const plan = expectedPlan ?? await planAppOperation(repository, operation);
  assert.deepEqual(repository.files, before, "planning must leave source and controls unchanged");
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const calls = [];
  const verifier = successfulVerifier(calls, checks);
  const result = await applyAppOperation(repository, operation, plan.value, {
    verifier: {
      ...verifier,
      async verifyInIsolatedCopy(directory) {
        assert.equal(repository.files.get(".egeria/state.json"), before.get(".egeria/state.json"));
        assert.equal(repository.files.get(".egeria/migrations.jsonl"), before.get(".egeria/migrations.jsonl"));
        return verifier.verifyInIsolatedCopy(directory);
      },
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.value.status, "verified-final-diff-approval-required");
  assert.deepEqual(calls, [root]);
  assert.deepEqual(repository.writes.slice(-2).map(batch => batch.map(({ path }) => path)), [
    [".egeria/migrations.jsonl"], [".egeria/state.json"],
  ]);
  return plan.value;
}

const removeContact = { kind: "removal", capability: "contact-form-web3forms" };
const addContact = { kind: "addition", capability: "contact-form-web3forms" };

test("pristine prior contact browser specifications remove and re-add with exact source and state", async () => {
  for (const profile of ["portfolio", "site", "app"]) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const multilingual of [false, true]) {
      for (const retainDeployment of [false, true]) {
        const fresh = await environmentContactEntries(profile, { contact: true, multilingual, retainDeployment });
        const prior = await withPriorContactBrowserSpecification(fresh);
        const path = contactBrowserSpecificationPath;
        assert.notEqual(prior.get(path), fresh.get(path));
        const repository = createRepository(prior);
        const plan = await planAppOperation(repository, removeContact);
        assert.deepEqual(repository.files, prior);
        assert.deepEqual(repository.writes, []);
        assert.equal(plan.ok, true, JSON.stringify(plan));
        const installed = await core.readVerifiedProjectSnapshot(repository.reader);
        assert.equal(installed.ok, true, JSON.stringify(installed));
        assert.equal(installed.value.renderingContext.retainContactBrowserSpecification, true);
        const removed = await applyContactViewOperation(repository, removeContact, checks, plan);
        assert.equal(removed.actions.find(action => action.path === path)?.kind, "delete-file");
        assert.equal(repository.files.has(path), false);
        assert.equal(contactBrowserDeclaration(repository.files), undefined);
        const absent = await core.readVerifiedProjectSnapshot(repository.reader);
        assert.equal(absent.ok, true, JSON.stringify(absent));
        assert.equal(absent.value.renderingContext.retainContactBrowserSpecification, undefined);
        await applyContactViewOperation(repository, addContact, checks);
        assert.equal(repository.files.get(path), fresh.get(path));
        assert.deepEqual(contactBrowserDeclaration(repository.files), contactBrowserDeclaration(fresh));
        assert.equal(repository.files.get("pnpm-lock.yaml"), prior.get("pnpm-lock.yaml"));
        const state = JSON.parse(repository.files.get(".egeria/state.json"));
        assert.deepEqual(state.appliedMigrations, ["remove-contact-form-web3forms-0-2-0", "add-contact-form-web3forms-0-2-0"]);
      }
    }
  }
});

test("neighboring operations preserve installed contact browser specifications until contact removal", async () => {
  const scenarios = [
    { profile: "site", options: { contact: true }, neighbor: { kind: "addition", capability: "multilingual" } },
    { profile: "site", options: { contact: true, booking: "popup", multilingual: true, analytics: environmentAnalyticsSelection }, neighbor: { kind: "removal", capability: "analytics" } },
  ];
  for (const profile of ["portfolio", "site", "app"]) {
    for (const multilingual of [false, true]) {
      scenarios.push({ profile, options: { contact: true, multilingual }, neighbor: { kind: "addition", capability: "booking-calendly", settings: { mode: "popup" } } });
    }
  }
  for (const { profile, options, neighbor } of scenarios) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    const fresh = await environmentContactEntries(profile, options);
    const prior = await withPriorContactBrowserSpecification(fresh);
    const repository = createRepository(prior);
    const path = contactBrowserSpecificationPath;
    const installed = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(installed.ok, true, JSON.stringify(installed));
    assert.equal(installed.value.renderingContext.retainContactBrowserSpecification, true);
    const plan = await planAppOperation(repository, neighbor);
    assert.deepEqual(repository.files, prior);
    assert.deepEqual(repository.writes, []);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    assert.equal(plan.value.actions.some(action => action.path === path), false, "unrelated capability operation must not rewrite the installed contact specification");
    await applyContactViewOperation(repository, neighbor, checks, plan);
    assert.equal(repository.files.get(path), prior.get(path));
    assert.deepEqual(contactBrowserDeclaration(repository.files), contactBrowserDeclaration(prior));
    const afterNeighbor = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(afterNeighbor.ok, true, JSON.stringify(afterNeighbor));
    assert.equal(afterNeighbor.value.renderingContext.retainContactBrowserSpecification, true);
    await applyContactViewOperation(repository, removeContact, checks);
    assert.equal(repository.files.has(path), false);
    await applyContactViewOperation(repository, addContact, checks);
    assert.equal(repository.files.get(path), fresh.get(path));
    assert.deepEqual(contactBrowserDeclaration(repository.files), contactBrowserDeclaration(fresh));
    assert.deepEqual(JSON.parse(repository.files.get(".egeria/state.json")).appliedMigrations.slice(-2), [
      "remove-contact-form-web3forms-0-2-0", "add-contact-form-web3forms-0-2-0",
    ]);
  }
});

test("contact removal preserves edited prior specifications and refuses surviving authored catalog references", async () => {
  const fresh = await environmentContactEntries("site", { contact: true, multilingual: true });
  const prior = await withPriorContactBrowserSpecification(fresh);
  const path = contactBrowserSpecificationPath;
  const custom = 'import { expect, test } from "./application-test";\n' +
    'test("retained site coverage", async ({ page }) => { await expect(page).toHaveTitle(/Studio/); });\n';

  for (const alreadyEjected of [false, true]) {
    const repository = createRepository(prior);
    repository.files.set(path, custom);
    if (alreadyEjected) {
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
      assert.equal(project.ok, true);
      assert.equal(state.ok, true);
      const projectSource = core.serializeProjectYaml({ ...project.value, ejectedAreas: [path] });
      repository.files.set(".egeria/project.yaml", projectSource);
      repository.files.set(".egeria/state.json", core.serializeStateJson({
        ...state.value, ejections: [path],
        managedSurfaces: state.value.managedSurfaces.map(surface => surface.path === path
          ? { ...surface, ownership: "ejected" }
          : surface.path === ".egeria/project.yaml"
            ? { ...surface, fingerprint: core.fingerprintFileContent(encoder.encode(projectSource)) }
            : surface),
      }));
    }
    const installed = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(installed.ok, true, JSON.stringify(installed));
    assert.equal(installed.value.renderingContext.retainContactBrowserSpecification, true);
    const removed = await applyContactViewOperation(repository, removeContact, core.ordinaryGenerationVerificationChecks);
    assert.equal(removed.actions.find(action => action.path === path)?.kind, "preserve-file-and-eject");
    assert.equal(repository.files.get(path), custom);
    assert.equal(contactBrowserDeclaration(repository.files).ownership, "ejected");
    assert.equal(contactBrowserDeclaration(repository.files).fingerprint, contactBrowserDeclaration(prior).fingerprint);
    const refused = await planAppOperation(repository, addContact);
    assert.equal(refused.ok, false);
    assert.equal(refused.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
  }

  const repository = createRepository(fresh);
  const pristine = await planAppOperation(repository, removeContact);
  assert.equal(pristine.ok, true, JSON.stringify(pristine));
  repository.files.set(path, fresh.get(path) + "\n// Application-specific contact coverage.\n");
  const before = new Map(repository.files);
  const refused = await planAppOperation(repository, removeContact);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.deepEqual(refused.issues.map(issue => [issue.code, issue.path]), [
    ["CAPABILITY_REMOVAL_REFERENCE_CONFLICT", [path]],
  ]);
  const calls = [];
  const applied = await applyAppOperation(repository, removeContact, pristine.value, { verifier: successfulVerifier(calls) });
  assert.deepEqual(applied, { ok: false, code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", conflicts: [path],
    phase: "precondition", recovery: "not-required" });
  assert.deepEqual(repository.files, before);
  assert.deepEqual(repository.writes, []);
  assert.deepEqual(calls, []);
});

test("environment analytics lifecycle preserves all provider installation orders and profile neighbors", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  for (const [profile, mode] of [["portfolio", "link"], ["site", "popup"], ["app", "inline"]]) {
    const multilingual = profile === "site";
    const repository = createRepository(await environmentContactEntries(profile, { multilingual }));
    const initialLock = repository.files.get("pnpm-lock.yaml");
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    let booking = false;
    let contact = false;
    let analytics = false;
    for (const [operation, capability] of [["add", "analytics"], ["add", "booking-calendly"], ["add", "contact-form-web3forms"], ["remove", "analytics"], ["add", "analytics"], ["remove", "booking-calendly"], ["add", "booking-calendly"], ["remove", "contact-form-web3forms"], ["add", "contact-form-web3forms"]]) {
      const common = { reader: repository.reader, git, capability, renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
        ...(operation === "add" && capability === "booking-calendly" ? { settings: { mode } } : {}),
        ...(operation === "add" && capability === "analytics" ? { settings: environmentAnalyticsSelection } : {}) };
      const planned = await (operation === "remove" ? core.planCapabilityRemoval(common) : core.planCapabilityAddition(common));
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const calls = [];
      const input = { ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
        verifier: successfulVerifier(calls, checks), inspectWorktree: async () => git,
        inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }) };
      const result = await (operation === "remove" ? core.applyCapabilityRemoval(input) : core.applyCapabilityAddition(input));
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(calls.length, 1);
      if (capability === "booking-calendly") booking = operation === "add"; else if (capability === "analytics") analytics = operation === "add"; else contact = operation === "add";
      assert.equal(repository.files.get("pnpm-lock.yaml"), initialLock);
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"), "2.0.0");
      assert.equal(project.ok, true);
      assert.deepEqual(project.value.capabilitySettings, { ...(booking ? { "booking-calendly": { mode } } : {}), ...(analytics ? { analytics: environmentAnalyticsSelection } : {}) });
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
      assert.equal(state.ok, true);
      for (const [identifier, wanted] of [["booking-calendly", booking], ["contact-form-web3forms", contact], ["analytics", analytics]]) assert.equal(state.value.installedCapabilities.find(value => value.identifier === identifier)?.version, wanted ? "0.2.0" : undefined);
      assert.equal(state.value.installedCapabilities.some(value => value.identifier === "multilingual"), multilingual);
      assert.equal(state.value.installedCapabilities.some(value => value.identifier === "app-foundation"), profile === "app");
      const expected = await environmentContactEntries(profile, { multilingual, contact, ...(analytics ? { analytics: environmentAnalyticsSelection } : {}), ...(booking ? { booking: mode } : {}) });
      for (const [path, content] of expected) if (!path.startsWith(".egeria/")) assert.deepEqual(repository.files.get(path), content, path);
      assert.deepEqual([...repository.files.keys()].sort(), [...expected.keys()].sort());
    }
  }
});

test("the prior session contact removal requires approval for the current renderer", t => assertPriorContactApproval(t, "remove", git));

test("removing a neighbor preserves installed consent and re-add chooses the successor", async testContext => {
  const fixture = resolve(repositoryRoot, "fixtures/generated/site-public-integrations-0.13.0-next-16.5.2-multilingual-0.1.1-consent-session");
  const replayRoot = await mkdtemp(join(tmpdir(), "egeria-authored-notices-removal-"));
  testContext.after(() => rm(replayRoot, { recursive: true, force: true }));
  await cp(fixture, replayRoot, { recursive: true });

  const priorPresentation = await withPriorFixturePresentation(await loadTextEntries(fixture), "site-public-integrations");
  const installedAuthoredNotices = await withRetainedConsentView(priorPresentation, "authoredNotices");
  const preserved = await readConsentView("authoredNotices");
  for (const path of priorPresentationPaths) {
    const content = installedAuthoredNotices.get(path);
    assert.equal(typeof content, "string", path);
    preserved.set(path, Buffer.from(content));
  }
  const statePath = ".egeria/state.json";
  const migrationPath = ".egeria/migrations.jsonl";
  const initialState = Buffer.from(installedAuthoredNotices.get(statePath));
  const initialMigrations = await readFile(join(replayRoot, migrationPath));
  for (const [path, bytes] of [...preserved, [statePath, initialState]]) {
    await writeFile(join(replayRoot, path), bytes);
  }

  const reader = core.createFileSystemRepositoryReader(replayRoot);
  for (const name of ["home-desktop-chromium-linux.png", "home-mobile-chromium-linux.png"]) {
    const path = join("apps/web/tests/visual/home-visual.spec.ts-snapshots", name);
    const original = await readFile(join(fixture, path));
    const image = await reader.readBytes(path);
    assert.equal(image.kind, "file", path);
    assert.deepEqual(Buffer.from(image.content), original, path);
    preserved.set(path, original);
  }
  const common = {
    reader, git, capability: "booking-calendly",
    inspectRepositoryInventory: inventoryInspectorForFiles(installedAuthoredNotices),
  };
  const retainedPlan = await core.planCapabilityRemoval(common);
  assert.equal(retainedPlan.ok, true, JSON.stringify(retainedPlan.issues));
  const { planFingerprint, ...planBody } = retainedPlan.value;
  assert.equal(core.fingerprintFileContent(encoder.encode(JSON.stringify(planBody))),
    "sha256:9333403e4dd530ae78a8a36b3bea3f69edb8bf1d3514bb0c9feb9855db30b4d1");
  const approvedPlanFingerprint = "sha256:0a53c8311e7c60e590708e13c5c9146fb7b0071fef07471afdf4657bde48a0a6";
  const historicalApproval = "sha256:0d88363368dfe58644fc3abf24ad8812a3907a2650d95da83f5e3513d92e51e2";
  assert.equal(planFingerprint, approvedPlanFingerprint);
  assert.notEqual(planFingerprint, historicalApproval);

  const writer = createFileSystemCapabilityRemovalWriter(replayRoot);
  const batches = [];
  let verifications = 0;
  const execution = {
    ...common, root: replayRoot,
    inspectWorktree: async () => git,
    inspectCreateTargets: async () => ({ ok: true }),
    inspectExpectedChanges: async () => ({ ok: true }),
    writer: { async write(changes) {
      batches.push(changes.map(({ path }) => path));
      return writer.write(changes);
    } },
    verifier: { async verifyInIsolatedCopy() {
      verifications++;
      assert.deepEqual(await readFile(join(replayRoot, statePath)), initialState);
      assert.deepEqual(await readFile(join(replayRoot, migrationPath)), initialMigrations);
      return { ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } };
    } },
  };
  assert.deepEqual(await core.applyCapabilityRemoval({ ...execution, approvedPlanFingerprint: historicalApproval }), {
    ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required",
  });
  assert.deepEqual(batches, []);
  assert.equal(verifications, 0);
  const applied = await core.applyCapabilityRemoval({ ...execution, approvedPlanFingerprint });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.value.status, "verified-final-diff-approval-required");
  assert.equal(verifications, 1);
  assert.deepEqual(batches.slice(-2), [[migrationPath], [statePath]]);
  for (const [path, bytes] of preserved) {
    assert.deepEqual(await readFile(join(replayRoot, path)), bytes, path);
  }
  const currentConsent = await readConsentView("cookieJarAssertions");
  for (const profile of ["site", "app"]) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const retainDeployment of [false, true]) {
      const fresh = await environmentContactEntries(profile, {
        analytics: environmentAnalyticsSelection, booking: "popup", retainDeployment,
      });
      for (const view of ["preSession", "session", "withdrawal", "authoredNotices", "cookieJarAssertions"]) {
        const expectedInstalled = await readConsentView(view);
        const entries = view === "cookieJarAssertions" ? fresh : await withRetainedConsentView(fresh, view);
        assertInstalledConsent(entries, expectedInstalled);
        const repository = createRepository(entries);
        for (const [capability, add] of [["booking-calendly", false], ["analytics", false], ["analytics", true]]) {
          const common = {
            reader: repository.reader, git, capability,
            inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
            ...(add ? { settings: environmentAnalyticsSelection } : {}),
          };
          const plan = await (add ? core.planCapabilityAddition : core.planCapabilityRemoval)(common);
          assert.equal(plan.ok, true, JSON.stringify(plan));
          const removingNeighbor = capability === "booking-calendly";
          if (removingNeighbor) assert.ok(plan.value.actions.every(({ path }) => !expectedInstalled.has(path)));
          const beforeState = repository.files.get(".egeria/state.json");
          let verifications = 0;
          const operation = {
            ...common, root, writer: repository.writer, approvedPlanFingerprint: plan.value.planFingerprint,
            inspectWorktree: async () => git,
            inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
            verifier: { async verifyInIsolatedCopy() {
              verifications++;
              assert.equal(repository.files.get(".egeria/state.json"), beforeState);
              return { ok: true, value: { checks } };
            } },
          };
          const result = await (add ? core.applyCapabilityAddition(operation) : core.applyCapabilityRemoval(operation));
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(verifications, 1);
          assert.equal(repository.files.get("pnpm-lock.yaml"), entries.get("pnpm-lock.yaml"));
          assert.equal(repository.files.get("pnpm-workspace.yaml"), entries.get("pnpm-workspace.yaml"));
          const { dependencies } = JSON.parse(repository.files.get("apps/web/package.json"));
          assert.equal(dependencies.next, "16.5.2");
          assert.equal(dependencies["@opennextjs/cloudflare"], "1.20.20");
          const state = JSON.parse(repository.files.get(".egeria/state.json"));
          const sourceState = JSON.parse(entries.get(".egeria/state.json"));
          for (const identifier of ["builder-workspace-configuration", "builder-dependency-lockfile", "builder-web-package-next", "deployment-cloudflare-package"]) {
            assert.deepEqual(state.managedSurfaces.find(surface => surface.identifier === identifier),
              sourceState.managedSurfaces.find(surface => surface.identifier === identifier), identifier);
          }
          assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, retainDeployment ? "0.9.1" : "0.13.1");
          assert.equal(repository.files.has("apps/web/src/configuration/public-build.ts"), !retainDeployment);
          assert.equal(repository.files.has("apps/web/src/configuration/document-metadata.ts"), !retainDeployment);
          assertInstalledConsent(repository.files, removingNeighbor ? expectedInstalled : add ? currentConsent : undefined);
          if (add) assert.deepEqual(state.appliedMigrations, ["remove-booking-calendly-0-2-0", "remove-analytics-0-2-0", "add-analytics-0-2-0"]);
        }
      }
    }
  }
});

test("environment analytics removal preserves edited guide and refuses re-add over its ejection", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const repository = createRepository(await environmentContactEntries("site", { analytics: environmentAnalyticsSelection, booking: "popup", contact: true, multilingual: true }));
  const path = "docs/analytics.md";
  const custom = repository.files.get(path) + "\nApplication-owned analytics guidance.\n";
  repository.files.set(path, custom);
  const common = { reader: repository.reader, git, capability: "analytics", renderingContext, inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
  const planned = await core.planCapabilityRemoval(common);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.ok(planned.value.actions.some(action => action.path === path && action.kind === "preserve-file-and-eject"));
  const removed = await core.applyCapabilityRemoval({ ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
    verifier: successfulVerifier([]), inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }) });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(repository.files.get(path), custom);
  assert.deepEqual(JSON.parse(repository.files.get(".egeria/state.json")).ejections, [path]);
  const readd = await core.planCapabilityAddition({ ...common, settings: environmentAnalyticsSelection });
  assert.equal(readd.ok, false);
  assert.equal(readd.issues[0].code, "PROJECT_EJECTION_UNSUPPORTED");
});


test("current multilingual lifecycle preserves provider neighbors across removal and re-add", async () => {
  for (const profile of ["portfolio", "site", "app"]) {
    const repository = createRepository(await environmentContactEntries(profile, { contact: true, booking: "popup" }));
    const initialLock = repository.files.get("pnpm-lock.yaml");
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const operation of ["add", "remove", "add"]) {
      const common = { reader: repository.reader, git, capability: "multilingual", inspectRepositoryInventory: inventoryInspectorForFiles(repository.files) };
      const planned = await (operation === "remove" ? core.planCapabilityRemoval(common) : core.planCapabilityAddition(common));
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const calls = [];
      const input = { ...common, root, writer: repository.writer, approvedPlanFingerprint: planned.value.planFingerprint,
        verifier: successfulVerifier(calls, checks), inspectWorktree: async () => git,
        inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }) };
      const result = await (operation === "remove" ? core.applyCapabilityRemoval(input) : core.applyCapabilityAddition(input));
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(calls.length, 1);
      assert.equal(repository.files.get("pnpm-lock.yaml"), initialLock);
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"));
      assert.equal(project.ok, true);
      assert.deepEqual(project.value.capabilitySettings, { "booking-calendly": { mode: "popup" } });
      assert.ok(project.value.selectedCapabilities.includes("contact-form-web3forms"));
      assert.equal(project.value.selectedCapabilities.includes("multilingual"), operation !== "remove");
      const snapshot = await core.readVerifiedProjectSnapshot(repository.reader);
      assert.equal(snapshot.ok, true);
      assert.deepEqual(await core.doctorRepository({ reader: repository.reader, catalog: snapshot.value.catalog, profiles: snapshot.value.profiles }), { healthy: true, diagnostics: [] });
    }
  }
});

test("multilingual lifecycle replaces and restores the pristine observability global boundary", async () => {
  const boundary = "apps/web/app/global-error.tsx";
  const original = await environmentContactEntries("portfolio");
  const localized = await environmentContactEntries("portfolio", { multilingual: true });
  assert.notEqual(original.get(boundary), localized.get(boundary));
  const repository = createRepository(original);
  for (const operation of appOperations.filter(({ capability }) => capability === "multilingual")) {
    const result = await planAppOperation(repository, operation);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value.actions.find(({ path }) => path === boundary), {
      kind: "replace-file", path: boundary, owner: "observability", ownership: "application-owned",
    });
    const customized = createRepository(repository.files);
    customized.files.set(boundary, customized.files.get(boundary) + "\n// Local customization.\n");
    const before = snapshot(customized.files);
    assert.equal((await planAppOperation(customized, operation)).issues?.[0]?.code, "PROJECT_DRIFT_DETECTED");
    const verifierCalls = [];
    const refusal = await applyAppOperation(customized, operation, result.value, { verifier: successfulVerifier(verifierCalls) });
    assert.equal(refusal.code, "PROJECT_DRIFT_DETECTED");
    assert.deepEqual(customized.writes, []);
    assert.deepEqual(verifierCalls, []);
    assert.equal(snapshot(customized.files), before);

    const applied = await applyAppOperation(repository, operation, result.value, { verifier: successfulVerifier([]) });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    const expected = operation.kind === "addition" ? localized : original;
    assert.equal(repository.files.get(boundary), expected.get(boundary));
    const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
    assert.equal(state.ok, true);
    assert.equal(state.value.managedSurfaces.find(({ path }) => path === boundary).fingerprint,
      core.fingerprintFileContent(encoder.encode(expected.get(boundary))));
    assert.deepEqual(repository.writes.at(-1).map(({ path }) => path), [".egeria/state.json"]);
  }
});

test("a retained multilingual-only portfolio keeps its source family through neighboring lifecycle", async () => {
  const original = await environmentContactEntries("portfolio", { multilingual: true, retainPublicContentRouting: true });
  const repository = createRepository(original);
  const analytics = appOperations.find(({ kind, capability }) => kind === "addition" && capability === "analytics");
  const plan = await planAppOperation(repository, analytics);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const added = await applyAppOperation(repository, analytics, plan.value, { verifier: successfulVerifier([]) });
  assert.equal(added.ok, true, JSON.stringify(added));
  for (const path of ["apps/web/app/global-error.tsx", "apps/web/src/i18n/localized-content.ts",
    "apps/web/content/fr-CA/localized-content.yaml", "apps/web/src/integrations/booking/localized-booking.tsx"]) {
    assert.equal(repository.files.get(path), original.get(path), path);
  }
  const installed = await core.readVerifiedProjectSnapshot(repository.reader);
  assert.equal(installed.value.renderingContext.retainPublicContentRouting, true);
  const removal = appOperations.find(({ kind, capability }) => kind === "removal" && capability === "multilingual");
  const boundary = "apps/web/app/global-error.tsx";
  const edited = original.get(boundary) + "\n// Local customization.\n";
  repository.files.set(boundary, edited);
  const removable = await planAppOperation(repository, removal);
  assert.equal(removable.ok, true, JSON.stringify(removable));
  assert.ok(removable.value.actions.every(({ path }) => path !== boundary));
  const removed = await applyAppOperation(repository, removal, removable.value, { verifier: successfulVerifier([]) });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(repository.files.get(boundary), edited);
});

test("neighboring removal preserves the installed localized pair and re-addition chooses corrected bytes", async () => {
  const current = await environmentContactEntries("site", { multilingual: true, analytics: environmentAnalyticsSelection });
  const earlier = await withPriorLocalizedNavigation(current);
  const operations = [["removal", "analytics"], ["removal", "multilingual"], ["addition", "multilingual"]]
    .map(([kind, capability]) => appOperations.find(operation =>
      operation.kind === kind && operation.capability === capability));
  for (const source of [current, earlier]) {
    const repository = createRepository(source);
    for (const [index, operation] of operations.entries()) {
      const planned = await planAppOperation(repository, operation);
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const calls = [];
      const result = await applyAppOperation(repository, operation, planned.value, { verifier: successfulVerifier(calls) });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(calls, [root]);
      assert.deepEqual(repository.writes.at(-1).map(({ path }) => path), [".egeria/state.json"]);
      const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
      assert.equal(state.ok, true);
      for (const path of localizedNavigationPaths) {
        const expected = index === 0 ? source.get(path) : index === 1 ? undefined : current.get(path);
        assert.equal(repository.files.get(path), expected, path);
        const declaration = state.value.managedSurfaces.find(surface => surface.path === path);
        if (expected === undefined) assert.equal(declaration, undefined, path);
        else assert.equal(declaration.fingerprint, core.fingerprintFileContent(encoder.encode(expected)), path);
      }
      const snapshot = await core.readVerifiedProjectSnapshot(repository.reader);
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      assert.equal(snapshot.value.renderingContext.retainDuplicateLocalizedNavigation === true, index === 0 && source === earlier);
    }
  }
});

test("current multilingual and analytics compose in both installation orders with conservative reference refusal", async () => {
  for (const order of [["multilingual", "analytics"], ["analytics", "multilingual"]]) {
    const repository = createRepository(await environmentContactEntries("site"));
    for (const capability of order) {
      const common = { reader: repository.reader, git, capability, ...(capability === "analytics" ? { settings: environmentAnalyticsSelection } : {}) };
      const planned = await core.planCapabilityAddition(common);
      assert.equal(planned.ok, true, JSON.stringify(planned));
      const result = await core.applyCapabilityAddition({ ...common, root, writer: repository.writer,
        approvedPlanFingerprint: planned.value.planFingerprint, verifier: successfulVerifier([]),
        inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }) });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const common = {
      reader: repository.reader, git, capability: "multilingual",
      inspectRepositoryInventory: inventoryInspectorForFiles(repository.files),
    };
    const removable = await core.planCapabilityRemoval(common);
    assert.equal(removable.ok, true, JSON.stringify(removable));
    const removedLocale = "apps/web/content/fr-CA/localized-content.yaml";
    const analyticsLocale = "apps/web/content/fr-CA/analytics.yaml";
    const authoredAnalytics = repository.files.get(analyticsLocale);
    assert.ok(authoredAnalytics);
    assert.ok(removable.value.actions.some(action => action.path === removedLocale && action.kind === "delete-file"));

    const consumer = "apps/web/tests/e2e/custom-locale.spec.ts";
    repository.files.set(consumer, 'import frenchContent from "../../content/fr-CA/localized-content.yaml?raw";\nvoid frenchContent;\n');
    const before = [...repository.files];
    const writesBefore = repository.writes.length;
    const refused = await core.planCapabilityRemoval(common);
    assert.deepEqual(refused, {
      ok: false, issues: [{
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", path: [consumer], context: { reason: "surviving-reference" },
      }],
    });
    const applied = await core.applyCapabilityRemoval({
      ...common, root, writer: repository.writer, approvedPlanFingerprint: removable.value.planFingerprint,
      inspectWorktree: async () => git,
      verifier: { async verifyInIsolatedCopy() { assert.fail("Surviving locale reference must precede verification"); } },
    });
    assert.deepEqual(applied, {
      ok: false, code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", conflicts: [consumer],
      phase: "precondition", recovery: "not-required",
    });
    assert.deepEqual([...repository.files], before);
    assert.equal(repository.writes.length, writesBefore);

    repository.files.delete(consumer);
    const ordinary = await core.applyCapabilityRemoval({
      ...common, root, writer: repository.writer, approvedPlanFingerprint: removable.value.planFingerprint,
      inspectWorktree: async () => git, inspectExpectedChanges: async () => ({ ok: true }),
      verifier: successfulVerifier([]),
    });
    assert.equal(ordinary.ok, true, JSON.stringify(ordinary));
    assert.equal(repository.files.has(removedLocale), false);
    assert.equal(repository.files.get(analyticsLocale), authoredAnalytics);
    assertInstalledConsent(repository.files, await readConsentView("cookieJarAssertions"));
  }
});
