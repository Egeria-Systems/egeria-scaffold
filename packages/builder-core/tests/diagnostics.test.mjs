import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { withCurrentDependencyPolicy } from "../dist/catalog/verified-package-versions.js";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const builtEntry = resolve(packageRoot, "dist/index.js");
const typeScriptCompiler = resolve(packageRoot, "node_modules/typescript/bin/tsc");
const core = await import(pathToFileURL(builtEntry));
const projectInspection = await import(
  pathToFileURL(resolve(packageRoot, "dist/diagnostics/project-inspection.js")),
);
const encoder = new TextEncoder();

const verificationChecks = [
  "contracts",
  "pre-state-inference",
  "lockfile",
  "frozen-install",
  "lint",
  "typecheck",
  "unit-tests",
  "component-tests",
  "next-build",
  "opennext-build",
  "post-state-inference",
];

function createDescriptor(
  identifier = "multilingual",
  probes = [{ kind: "file", path: "managed.txt" }],
) {
  return {
    identifier,
    version: ["analytics", "booking-calendly"].includes(identifier) ? "0.2.0" : identifier === "multilingual" ? "0.1.1" : "0.1.0",
    deliveryMode: "source-generated",
    stateClassifications: ["repository-stateful"],
    removalPolicy: "reviewed",
    dependencies: [],
    optionalIntegrations: [],
    conflicts: [],
    supportedProfiles: ["portfolio"],
    requiredPackages: [],
    environmentVariables: [],
    secrets: [],
    platformResources: [],
    externalDomains: [],
    contentSecurityPolicyContributions: [],
    browserStorage: [],
    dataClassifications: [],
    retentionAssumptions: [],
    privilegedOperations: [],
    threatReviewLevel: "standard",
    adapterSemanticRequirements: [],
    managedSurfaces: [],
    inferenceProbes: probes,
    migrationPlanners: [],
    verificationPlan: ["contracts"],
    documentationEvidenceRequirements: [],
    removalAndRecoveryRequirements: [],
  };
}

const baselineCatalog = [
  ["standards", "0.9.0"], ["content-files", "0.4.0"], ["section-composition", "0.3.0"],
  ["deployment-cloudflare", "0.9.0"], ["observability", "0.4.0"],
].map(([identifier, version]) => ({ ...createDescriptor(identifier, [{ kind: "file", path: "baseline.txt" }]), version }));

function installCapability(descriptor, overrides = {}) {
  return {
    identifier: descriptor.identifier,
    version: descriptor.version,
    deliveryMode: descriptor.deliveryMode,
    stateClassifications: descriptor.stateClassifications,
    removalPolicy: descriptor.removalPolicy,
    ...overrides,
  };
}

function profile(defaultCapabilities = ["multilingual"]) {
  return {
    identifier: "portfolio",
    schemaVersion: "1.0.0",
    recipeVersion: "0.12.0",
    defaultCapabilities,
  };
}

function project(selectedCapabilities = ["multilingual"], overrides = {}) {
  return {
    schemaVersion: "2.0.0",
    builderCompatibility: "0.0.0",
    project: {
      name: "diagnostic-fixture",
      displayName: "Diagnostic Fixture",
      defaultLocale: "en-CA",
    },
    originProfile: "portfolio",
    recipeVersion: "0.12.0",
    platformAdapter: "cloudflare-workers",
    selectedCapabilities: [...baselineCatalog.map(value => value.identifier), ...selectedCapabilities],
    capabilitySettings: {
      ...(selectedCapabilities.includes("analytics") ? { analytics: { consent: { policy: "explicit-opt-in" }, providers: { googleAnalytics4: true }, operationalIntegrations: {} } } : {}),
      ...(selectedCapabilities.includes("booking-calendly") ? { "booking-calendly": { mode: "link" } } : {}),
    },
    ejectedAreas: [],
    ...overrides,
  };
}

function state(installedCapabilities, managedSurfaces = [], overrides = {}) {
  return {
    schemaVersion: "2.0.0",
    builderVersion: "0.0.0",
    projectSchemaVersion: "2.0.0",
    origin: { profile: "portfolio", recipeVersion: "0.12.0" },
    installedCapabilities: [...baselineCatalog.filter(descriptor => !installedCapabilities.some(value => value.identifier === descriptor.identifier)).map(descriptor => installCapability(descriptor)), ...installedCapabilities],
    appliedMigrations: [],
    managedSurfaces,
    ejections: [],
    compatibility: {
      node: "22.23.2",
      pnpm: "11.28.1",
      platformAdapter: "cloudflare-workers",
    },
    lastSuccessfulVerification: {
      kind: "generation",
      checks: verificationChecks,
    },
    ...overrides,
  };
}

function controlFiles(projectValue, stateValue, migrationSource = "") {
  return {
    ".egeria/project.yaml": core.serializeProjectYaml(projectValue),
    ".egeria/state.json": JSON.stringify(stateValue),
    ".egeria/migrations.jsonl": migrationSource,
  };
}

function createSurface({
  identifier = "managed-surface",
  capability = "multilingual",
  path = "managed.txt",
  ownership = "managed",
  fingerprint = core.fingerprintFileContent(encoder.encode("expected")),
} = {}) {
  return {
    identifier,
    owner: { kind: "capability", identifier: capability },
    path,
    ownership,
    fingerprintTarget: { kind: "file" },
    mergeStrategy: "replace-file",
    fingerprint,
  };
}

function minimalFixture(overrides = {}) {
  const descriptor = overrides.descriptor ?? createDescriptor();
  const projectValue = overrides.projectValue ?? project();
  const stateValue = overrides.stateValue ?? state([installCapability(descriptor)]);
  const files = {
    ...controlFiles(projectValue, stateValue),
    "baseline.txt": "present",
    "managed.txt": "present",
    "required-standards.txt": "present",
    ...overrides.files,
  };

  return {
    catalog: [...baselineCatalog, ...(overrides.catalog ?? [descriptor])],
    profiles: overrides.profiles ?? [profile()],
    files,
  };
}

function requestFromFixture(fixture, reader = core.createInMemoryRepositoryReader(fixture.files)) {
  return { reader, catalog: fixture.catalog, profiles: fixture.profiles };
}

async function snapshotDirectory(root) {
  const entries = [];

  async function visit(path, relativePath) {
    const stats = await lstat(path);

    if (stats.isSymbolicLink()) {
      entries.push({
        path: relativePath,
        kind: "symlink",
        target: await readlink(path),
      });
      return;
    }

    if (stats.isDirectory()) {
      entries.push({ path: relativePath, kind: "directory" });

      for (const name of (await readdir(path)).sort()) {
        await visit(
          join(path, name),
          relativePath === "." ? name : `${relativePath}/${name}`,
        );
      }
      return;
    }

    if (stats.isFile()) {
      entries.push({
        path: relativePath,
        kind: "file",
        content: (await readFile(path)).toString("base64"),
      });
      return;
    }

    entries.push({ path: relativePath, kind: "other" });
  }

  await visit(root, ".");
  return entries;
}

function diagnosticByCode(result, code) {
  return result.diagnostics.filter((diagnostic) => diagnostic.code === code);
}

test("builder-core exports the approved read-only doctor and diff API", () => {
  assert.equal(typeof core.doctorRepository, "function");
  assert.equal(typeof core.diffProject, "function");
});

test("doctor and diff share neutral capability and managed-surface discrepancy facts", () => {
  const standards = createDescriptor("multilingual");
  const installedOnly = createDescriptor("analytics");
  const unknownInstalled = {
    ...installCapability(standards),
    identifier: "unknown-installed",
  };
  const capabilitySurface = createSurface({
    identifier: "capability-missing",
    path: "missing.txt",
  });
  const builderSurface = {
    ...createSurface({
      identifier: "builder-ambiguous",
      path: "ambiguous.txt",
    }),
    owner: { kind: "builder-kernel" },
  };
  const installedState = state(
    [
      installCapability(standards),
      installCapability(installedOnly),
      unknownInstalled,
    ],
    [capabilitySurface, builderSurface],
  );
  installedState.installedCapabilities = [installCapability(standards), installCapability(installedOnly), unknownInstalled];

  assert.deepEqual(
    projectInspection.deriveProjectDiscrepancies({
      project: { kind: "valid", value: project() },
      migrations: { kind: "valid", value: [] },
      resolution: {
        ok: true,
        value: {
          capabilities: [standards, createDescriptor("desired-only")],
        },
      },
      inference: {
        state: { kind: "valid", value: installedState },
        capabilities: [
          {
            identifier: "multilingual",
            category: "contradictory",
            probes: [],
          },
          {
            identifier: "inferred-only",
            category: "probable",
            probes: [],
          },
          {
            identifier: "analytics",
            category: "confirmed",
            probes: [],
          },
          {
            identifier: "unknown-installed",
            category: "ambiguous",
            probes: [],
            code: "CAPABILITY_DESCRIPTOR_MISSING",
          },
        ],
        surfaces: [
          {
            identifier: "capability-missing",
            path: "missing.txt",
            status: "missing",
          },
          {
            identifier: "builder-ambiguous",
            path: "ambiguous.txt",
            status: "ambiguous",
            code: "READ_FAILED",
          },
          {
            identifier: "confirmed",
            path: "confirmed.txt",
            status: "confirmed",
          },
        ],
      },
    }),
    {
      capabilities: [
        {
          identifier: "analytics",
          desired: false,
          installed: true,
          descriptorMissing: false,
          inferenceCategory: "confirmed",
        },
        {
          identifier: "desired-only",
          desired: true,
          installed: false,
          descriptorMissing: false,
        },
        {
          identifier: "inferred-only",
          desired: false,
          installed: false,
          descriptorMissing: false,
          inferenceCategory: "probable",
        },

        {
          identifier: "multilingual",
          desired: true,
          installed: true,
          descriptorMissing: false,
          inferenceCategory: "contradictory",
        },
        {
          identifier: "unknown-installed",
          desired: false,
          installed: true,
          descriptorMissing: true,
          inferenceCategory: "ambiguous",
          inferenceCode: "CAPABILITY_DESCRIPTOR_MISSING",
        },
      ],
      surfaces: [
        {
          identifier: "builder-ambiguous",
          path: "ambiguous.txt",
          status: "ambiguous",
          reason: "READ_FAILED",
        },
        {
          identifier: "capability-missing",
          path: "missing.txt",
          status: "missing",
          capability: "multilingual",
        },
      ],
    },
  );
});

test("the package root exposes the exact diagnostics types", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "egeria-diagnostics-types-"));

  try {
    const packageScope = join(temporaryRoot, "node_modules", "@egeria-systems");
    const consumer = join(temporaryRoot, "consumer.ts");
    await mkdir(packageScope, { recursive: true });
    await symlink(packageRoot, join(packageScope, "builder-core"), "dir");
    await writeFile(
      consumer,
      `import type {
  Diagnostic,
  DiagnosticSeverity,
  ProjectDifference,
} from "@egeria-systems/builder-core";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends
  (<Value>() => Value extends Right ? 1 : 2)
    ? true
    : false;
type Expect<Value extends true> = Value;
type ExpectedDiagnosticCode =
  | "PROJECT_INVALID"
  | "STATE_INVALID"
  | "MIGRATION_LOG_INVALID"
  | "BUILDER_VERSION_INCOMPATIBLE"
  | "PROJECT_CAPABILITY_UNKNOWN"
  | "STATE_CAPABILITY_UNKNOWN"
  | "DESIRED_INSTALLED_MISMATCH"
  | "INSTALLED_INFERENCE_CONTRADICTION"
  | "INFERENCE_AMBIGUOUS"
  | "MANAGED_SURFACE_DRIFT";
type ExpectedSeverity = "error" | "warning" | "info";
type ExpectedDifferenceKind =
  | "control-file-invalid"
  | "desired-only"
  | "installed-only"
  | "inferred-only"
  | "inference-mismatch"
  | "managed-surface-drift";
type ExactDiagnosticCodes = Expect<
  Equal<Diagnostic["code"], ExpectedDiagnosticCode>
>;
type ExactSeverities = Expect<Equal<DiagnosticSeverity, ExpectedSeverity>>;
type ExactDifferenceKinds = Expect<
  Equal<ProjectDifference["kind"], ExpectedDifferenceKind>
>;

const severities: readonly DiagnosticSeverity[] = ["error", "warning", "info"];
const codes: readonly Diagnostic["code"][] = [
  "PROJECT_INVALID",
  "STATE_INVALID",
  "MIGRATION_LOG_INVALID",
  "BUILDER_VERSION_INCOMPATIBLE",
  "PROJECT_CAPABILITY_UNKNOWN",
  "STATE_CAPABILITY_UNKNOWN",
  "DESIRED_INSTALLED_MISMATCH",
  "INSTALLED_INFERENCE_CONTRADICTION",
  "INFERENCE_AMBIGUOUS",
  "MANAGED_SURFACE_DRIFT",
];
const differences: readonly ProjectDifference["kind"][] = [
  "control-file-invalid",
  "desired-only",
  "installed-only",
  "inferred-only",
  "inference-mismatch",
  "managed-surface-drift",
];
const diagnostic: Diagnostic = { code: codes[0]!, severity: severities[0]!, context: {} };
const difference: ProjectDifference = { kind: differences[0]! };
const exactTypes: readonly [
  ExactDiagnosticCodes,
  ExactSeverities,
  ExactDifferenceKinds,
] = [true, true, true];
// @ts-expect-error invented diagnostic codes are not public API
const inventedDiagnostic: Diagnostic = { code: "INVENTED", severity: "error", context: {} };
// @ts-expect-error invented difference kinds are not public API
const inventedDifference: ProjectDifference = { kind: "invented" };
void [diagnostic, difference, exactTypes, inventedDiagnostic, inventedDifference];
`,
      "utf8",
    );

    try {
      await execFileAsync(
        process.execPath,
        [
          typeScriptCompiler,
          "--noEmit",
          "--strict",
          "--exactOptionalPropertyTypes",
          "--module",
          "NodeNext",
          "--moduleResolution",
          "NodeNext",
          "--target",
          "ES2022",
          consumer,
        ],
        { cwd: temporaryRoot, encoding: "utf8" },
      );
    } catch (error) {
      assert.fail(error?.stdout || error?.stderr || error?.message);
    }
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("doctor and diff report a healthy minimal repository", async () => {
  const fixture = minimalFixture();
  const doctor = await core.doctorRepository(requestFromFixture(fixture));
  const difference = await core.diffProject(requestFromFixture(fixture));

  assert.deepEqual(doctor, { healthy: true, diagnostics: [] });
  assert.deepEqual(difference, { equal: true, differences: [] });
});

test("doctor and diff agree across the rendered portfolio composition", async () => {
  const catalogResult = core.createCapabilityCatalogSnapshot(
    core.verifiedCapabilityPackageVersions,
    withCurrentDependencyPolicy(core.createGenerationRenderingContext()).catalogSnapshot,
  );
  assert.equal(catalogResult.ok, true);
  const renderedResult = await core.renderSkeleton({
    profile: "portfolio",
    projectName: "diagnostic-fixture",
    displayName: "Diagnostic Fixture",
    packageVersions: core.verifiedCapabilityPackageVersions,
  });
  assert.equal(renderedResult.ok, true);
  const rendered = renderedResult.value;
  const renderedFiles = new Map(
    rendered.files.map(({ path: filePath, content }) => [filePath, content]),
  );
  const surfaceResult = core.materializeInstalledSurfaces({
    files: renderedFiles,
    surfaces: rendered.surfaces,
  });
  assert.equal(surfaceResult.ok, true);
  const decoder = new TextDecoder();
  const installedState = state(
    core.createInstalledManifest(rendered.resolved),
    surfaceResult.value,
    {
      origin: {
        profile: rendered.project.originProfile,
        recipeVersion: rendered.project.recipeVersion,
      },
      lastSuccessfulVerification: {
        kind: "generation",
        checks: [
          "contracts",
          "pre-state-inference",
          ...core.ordinaryGenerationVerificationChecks,
          "post-state-inference",
        ],
      },
    },
  );
  const fixture = {
    catalog: catalogResult.value,
    profiles: core.profileRecipes,
    files: {
      ...controlFiles(rendered.project, installedState),
      ...Object.fromEntries(
        rendered.files.map(({ path: filePath, content }) => [
          filePath,
          decoder.decode(content),
        ]),
      ),
    },
  };

  assert.deepEqual(
    await core.doctorRepository(requestFromFixture(fixture)),
    { healthy: true, diagnostics: [] },
  );
  assert.deepEqual(await core.diffProject(requestFromFixture(fixture)), {
    equal: true,
    differences: [],
  });
});

test("doctor maps missing, symlinked, unreadable, and parser-invalid control files without throwing", async () => {
  const base = minimalFixture();
  const cases = [
    {
      path: ".egeria/project.yaml",
      result: { kind: "missing" },
      code: "PROJECT_INVALID",
    },
    {
      path: ".egeria/project.yaml",
      result: { kind: "symlink" },
      code: "PROJECT_INVALID",
    },
    {
      path: ".egeria/state.json",
      result: { kind: "error", code: "READ_FAILED" },
      code: "STATE_INVALID",
    },
    {
      path: ".egeria/migrations.jsonl",
      result: { kind: "symlink" },
      code: "MIGRATION_LOG_INVALID",
    },
    {
      path: ".egeria/project.yaml",
      result: { kind: "file", content: "private-token: [" },
      code: "PROJECT_INVALID",
    },
    {
      path: ".egeria/state.json",
      result: { kind: "file", content: "{ private-token" },
      code: "STATE_INVALID",
    },
    {
      path: ".egeria/migrations.jsonl",
      result: { kind: "file", content: "{ private-token\n" },
      code: "MIGRATION_LOG_INVALID",
    },
  ];

  for (const scenario of cases) {
    const delegate = core.createInMemoryRepositoryReader(base.files);
    const reader = {
      readText: (path) =>
        path === scenario.path
          ? Promise.resolve(scenario.result)
          : delegate.readText(path),
    };
    const result = await core.doctorRepository(requestFromFixture(base, reader));

    assert.deepEqual(
      result.diagnostics.map(({ code, severity, path }) => ({
        code,
        severity,
        path,
      })),
      [{ code: scenario.code, severity: "error", path: scenario.path }],
    );
    assert.equal(result.healthy, false);
    assert.doesNotMatch(JSON.stringify(result), /private-token/);
  }
});

test("doctor maps builder-version issues without returning rejected values", async () => {
  const descriptor = createDescriptor();
  const invalidProject = {
    ...project(),
    builderCompatibility: "private-token-project-version",
    project: { ...project().project, displayName: "" },
  };
  const invalidState = {
    ...state([installCapability(descriptor)]),
    builderVersion: "private-token-state-version",
    projectSchemaVersion: "private-token-schema-version",
  };
  const projectFixture = minimalFixture({
    descriptor,
    files: {
      ".egeria/project.yaml": JSON.stringify(invalidProject),
    },
  });
  const stateFixture = minimalFixture({
    descriptor,
    files: {
      ".egeria/state.json": JSON.stringify(invalidState),
    },
  });

  const projectResult = await core.doctorRepository(
    requestFromFixture(projectFixture),
  );
  assert.deepEqual(projectResult.diagnostics, [
    {
      code: "BUILDER_VERSION_INCOMPATIBLE",
      severity: "error",
      path: ".egeria/project.yaml",
      context: { reason: "project-builder-compatibility" },
    },
    {
      code: "PROJECT_INVALID",
      severity: "error",
      path: ".egeria/project.yaml",
      context: { reason: "invalid" },
    },
  ]);

  const stateResult = await core.doctorRepository(requestFromFixture(stateFixture));
  assert.deepEqual(stateResult.diagnostics, [
    {
      code: "BUILDER_VERSION_INCOMPATIBLE",
      severity: "error",
      path: ".egeria/state.json",
      context: { reason: "state-builder-version" },
    },
    {
      code: "STATE_INVALID",
      severity: "error",
      path: ".egeria/state.json",
      context: { reason: "invalid" },
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify([projectResult, stateResult]),
    /private-token/,
  );
});

test("doctor distinguishes unknown project selection from an invalid installed capability tuple", async () => {
  const descriptor = createDescriptor();
  const unknownInstalled = {
    ...installCapability(descriptor),
    identifier: "unknown-installed",
  };
  const projectFixture = minimalFixture({
    descriptor,
    projectValue: project(["multilingual", "unknown-selected"]),
  });
  const stateFixture = minimalFixture({
    descriptor,
    stateValue: state([installCapability(descriptor), unknownInstalled]),
  });

  const projectResult = await core.doctorRepository(
    requestFromFixture(projectFixture),
  );
  assert.deepEqual(projectResult.diagnostics, [
    {
      code: "PROJECT_CAPABILITY_UNKNOWN",
      severity: "error",
      capability: "unknown-selected",
      path: ".egeria/project.yaml",
      context: {},
    },
  ]);

  const stateResult = await core.doctorRepository(requestFromFixture(stateFixture));
  assert.deepEqual(stateResult.diagnostics.filter(({ code }) => code === "STATE_INVALID"), [
    { code: "STATE_INVALID", severity: "error", path: ".egeria/state.json", context: { reason: "invalid" } },
  ]);
  assert.equal(stateResult.diagnostics.some(({ code }) => code === "STATE_CAPABILITY_UNKNOWN"), false);
});

test("doctor treats other resolution failures as an invalid project contract", async () => {
  const fixture = minimalFixture({ profiles: [] });
  const result = await core.doctorRepository(requestFromFixture(fixture));

  assert.deepEqual(result.diagnostics, [
    {
      code: "PROJECT_INVALID",
      severity: "error",
      path: ".egeria/project.yaml",
      context: { reason: "desired-resolution" },
    },
  ]);
});

test("doctor does not attribute an unknown profile default to project selection", async () => {
  const selected = createDescriptor("multilingual");
  const fixture = minimalFixture({
    descriptor: selected,
    projectValue: project(["multilingual"]),
    profiles: [profile(["profile-default-missing"])],
  });
  const result = await core.doctorRepository(requestFromFixture(fixture));

  assert.deepEqual(result.diagnostics, [
    {
      code: "PROJECT_INVALID",
      severity: "error",
      path: ".egeria/project.yaml",
      context: { reason: "desired-resolution" },
    },
  ]);
});

test("doctor and diff reject a malformed runtime catalog without throwing", async () => {
  const fixture = minimalFixture({ catalog: [{}] });

  assert.deepEqual(await core.doctorRepository(requestFromFixture(fixture)), {
    healthy: false,
    diagnostics: [
      {
        code: "PROJECT_INVALID",
        severity: "error",
        path: ".egeria/project.yaml",
        context: { reason: "desired-resolution" },
      },
    ],
  });
  assert.deepEqual(await core.diffProject(requestFromFixture(fixture)), {
    equal: false,
    differences: [
      { kind: "control-file-invalid", path: ".egeria/project.yaml" },
    ],
  });
});

test("doctor reports desired-only and installed-only capabilities in lexical order independent of input order", async () => {
  const standards = createDescriptor("multilingual", [
    { kind: "file", path: "standards.txt" },
  ]);
  const alpha = createDescriptor("analytics", [{ kind: "file", path: "alpha.txt" }]);
  const zulu = createDescriptor("booking-calendly", [{ kind: "file", path: "zulu.txt" }]);
  const fixture = minimalFixture({
    descriptor: standards,
    catalog: [zulu, standards, alpha],
    stateValue: state([
      installCapability(zulu),
      installCapability(standards),
      installCapability(alpha),
    ]),
    files: {
      "managed.txt": undefined,
      "standards.txt": "present",
      "alpha.txt": "present",
      "zulu.txt": "present",
    },
  });
  delete fixture.files["managed.txt"];

  const result = await core.doctorRepository(requestFromFixture(fixture));
  assert.deepEqual(result.diagnostics, [
    {
      code: "DESIRED_INSTALLED_MISMATCH",
      severity: "error",
      capability: "analytics",
      context: { relation: "installed-only" },
    },
    {
      code: "DESIRED_INSTALLED_MISMATCH",
      severity: "error",
      capability: "booking-calendly",
      context: { relation: "installed-only" },
    },
  ]);

  const reorderedFixture = {
    ...fixture,
    catalog: [...fixture.catalog].reverse(),
    files: {
      ...Object.fromEntries(Object.entries(fixture.files).reverse()),
      ".egeria/state.json": core.serializeStateJson(
        state([
          installCapability(alpha),
          installCapability(standards),
          installCapability(zulu),
        ]),
      ),
    },
  };
  assert.deepEqual(
    await core.doctorRepository(requestFromFixture(reorderedFixture)),
    result,
  );

  const desiredOnlyFixture = minimalFixture({
    descriptor: standards,
    stateValue: state([]),
    files: { "managed.txt": undefined },
  });
  delete desiredOnlyFixture.files["managed.txt"];
  const desiredOnlyResult = await core.doctorRepository(
    requestFromFixture(desiredOnlyFixture),
  );
  assert.deepEqual(diagnosticByCode(desiredOnlyResult, "DESIRED_INSTALLED_MISMATCH"), [
    {
      code: "DESIRED_INSTALLED_MISMATCH",
      severity: "error",
      capability: "multilingual",
      context: { relation: "desired-only" },
    },
  ]);
});

test("doctor preserves probable, partial, contradictory, and ambiguous inference policy", async () => {
  const probable = createDescriptor("multilingual", [
    { kind: "file", path: "probable.txt" },
  ]);
  const probableFixture = minimalFixture({
    descriptor: probable,
    stateValue: state([]),
    files: { "managed.txt": undefined, "probable.txt": "present" },
  });
  delete probableFixture.files["managed.txt"];
  const probableResult = await core.doctorRepository(
    requestFromFixture(probableFixture),
  );
  assert.deepEqual(
    diagnosticByCode(probableResult, "INSTALLED_INFERENCE_CONTRADICTION"),
    [
      {
        code: "INSTALLED_INFERENCE_CONTRADICTION",
        severity: "warning",
        capability: "multilingual",
        context: { category: "probable" },
      },
    ],
  );

  const partial = createDescriptor("multilingual", [
    { kind: "file", path: "present.txt" },
    { kind: "file", path: "missing.txt" },
  ]);
  const partialFixture = minimalFixture({
    descriptor: partial,
    stateValue: state([]),
    files: { "managed.txt": undefined, "present.txt": "present" },
  });
  delete partialFixture.files["managed.txt"];
  const partialResult = await core.doctorRepository(
    requestFromFixture(partialFixture),
  );
  assert.deepEqual(
    diagnosticByCode(partialResult, "INSTALLED_INFERENCE_CONTRADICTION"),
    [
      {
        code: "INSTALLED_INFERENCE_CONTRADICTION",
        severity: "warning",
        capability: "multilingual",
        context: { category: "partial" },
      },
    ],
  );

  const contradictoryFixture = minimalFixture({
    descriptor: probable,
    files: { "managed.txt": undefined },
  });
  delete contradictoryFixture.files["managed.txt"];
  const contradictoryResult = await core.doctorRepository(
    requestFromFixture(contradictoryFixture),
  );
  assert.deepEqual(
    diagnosticByCode(contradictoryResult, "INSTALLED_INFERENCE_CONTRADICTION"),
    [
      {
        code: "INSTALLED_INFERENCE_CONTRADICTION",
        severity: "error",
        capability: "multilingual",
        context: { category: "contradictory" },
      },
    ],
  );

  const ambiguous = createDescriptor("multilingual", [
    { kind: "json-value", path: "private.json", pointer: "/enabled", expected: true },
  ]);
  const ambiguousFixture = minimalFixture({
    descriptor: ambiguous,
    files: { "managed.txt": undefined, "private.json": "{ private-token" },
  });
  delete ambiguousFixture.files["managed.txt"];
  const ambiguousResult = await core.doctorRepository(
    requestFromFixture(ambiguousFixture),
  );
  assert.deepEqual(diagnosticByCode(ambiguousResult, "INFERENCE_AMBIGUOUS"), [
    {
      code: "INFERENCE_AMBIGUOUS",
      severity: "warning",
      capability: "multilingual",
      context: { category: "ambiguous" },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(ambiguousResult), /private-token/);
});

test("doctor sorts errors before lexically earlier warnings", async () => {
  const contradictory = createDescriptor("booking-calendly", [
    { kind: "file", path: "missing.txt" },
  ]);
  const ambiguous = createDescriptor("analytics", [
    {
      kind: "json-value",
      path: "ambiguous.json",
      pointer: "/enabled",
      expected: true,
    },
  ]);
  const fixture = minimalFixture({
    descriptor: contradictory,
    catalog: [ambiguous, contradictory],
    projectValue: project(["booking-calendly", "analytics"]),
    profiles: [profile(["booking-calendly", "analytics"])],
    stateValue: state([
      installCapability(ambiguous),
      installCapability(contradictory),
    ]),
    files: {
      "managed.txt": undefined,
      "ambiguous.json": "{ private-token",
    },
  });
  delete fixture.files["managed.txt"];

  assert.deepEqual(
    (await core.doctorRepository(requestFromFixture(fixture))).diagnostics,
    [
      {
        code: "INSTALLED_INFERENCE_CONTRADICTION",
        severity: "error",
        capability: "booking-calendly",
        context: { category: "contradictory" },
      },
      {
        code: "INFERENCE_AMBIGUOUS",
        severity: "warning",
        capability: "analytics",
        context: { category: "ambiguous" },
      },
    ],
  );
});

test("diagnostics do not return rejected package values or source excerpts", async () => {
  const descriptor = createDescriptor("multilingual", [
    {
      kind: "package",
      path: "apps/web/package.json",
      section: "dependencies",
      packageName: "example",
      version: "1.0.0",
    },
  ]);
  const fixture = minimalFixture({
    descriptor,
    files: {
      "managed.txt": undefined,
      "apps/web/package.json": JSON.stringify({
        dependencies: { example: "private-token-version" },
        private: "private source excerpt",
      }),
    },
  });
  delete fixture.files["managed.txt"];

  const result = await core.doctorRepository(requestFromFixture(fixture));
  assert.deepEqual(
    diagnosticByCode(result, "INSTALLED_INFERENCE_CONTRADICTION"),
    [
      {
        code: "INSTALLED_INFERENCE_CONTRADICTION",
        severity: "error",
        capability: "multilingual",
        context: { category: "contradictory" },
      },
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-token-version|private source excerpt/,
  );
});

test("doctor reports managed drift, isolates ambiguous surfaces, and ignores application-owned or ejected surfaces", async () => {
  const descriptor = createDescriptor("multilingual", [
    { kind: "file", path: "probe.txt" },
  ]);
  const drifted = createSurface({ path: "drifted.txt" });
  const missing = createSurface({ identifier: "missing-surface", path: "missing.txt" });
  const applicationOwned = createSurface({
    identifier: "application-surface",
    path: "private/application.txt",
    ownership: "application-owned",
  });
  const ejected = createSurface({
    identifier: "ejected-surface",
    path: "private/ejected.txt",
    ownership: "ejected",
  });
  const fixture = minimalFixture({
    descriptor,
    stateValue: state(
      [installCapability(descriptor)],
      [drifted, missing, applicationOwned, ejected],
    ),
    files: {
      "managed.txt": undefined,
      "probe.txt": "present",
      "drifted.txt": "private changed source",
    },
  });
  delete fixture.files["managed.txt"];
  const result = await core.doctorRepository(requestFromFixture(fixture));

  assert.deepEqual(diagnosticByCode(result, "MANAGED_SURFACE_DRIFT"), [
    {
      code: "MANAGED_SURFACE_DRIFT",
      severity: "warning",
      capability: "multilingual",
      path: "drifted.txt",
      context: { status: "drifted" },
    },
    {
      code: "MANAGED_SURFACE_DRIFT",
      severity: "warning",
      capability: "multilingual",
      path: "missing.txt",
      context: { status: "missing" },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private changed source/);

  const delegate = core.createInMemoryRepositoryReader(fixture.files);
  const ambiguousReader = {
    readText: (path) =>
      path === "missing.txt"
        ? Promise.resolve({ kind: "symlink" })
        : delegate.readText(path),
  };
  const ambiguousResult = await core.doctorRepository(
    requestFromFixture(fixture, ambiguousReader),
  );
  assert.deepEqual(
    ambiguousResult.diagnostics.filter(({ path }) => path === "missing.txt"),
    [
      {
        code: "INFERENCE_AMBIGUOUS",
        severity: "warning",
        capability: "multilingual",
        path: "missing.txt",
        context: { reason: "PATH_SYMLINK" },
      },
    ],
  );
});

test("doctor and diff ignore an isolated ejected surface", async () => {
  const descriptor = createDescriptor();
  const fixture = minimalFixture({
    descriptor,
    stateValue: state(
      [installCapability(descriptor)],
      [
        createSurface({
          identifier: "ejected-surface",
          path: "private/ejected.txt",
          ownership: "ejected",
        }),
      ],
    ),
  });

  assert.deepEqual(await core.doctorRepository(requestFromFixture(fixture)), {
    healthy: true,
    diagnostics: [],
  });
  assert.deepEqual(await core.diffProject(requestFromFixture(fixture)), {
    equal: true,
    differences: [],
  });
});

test("diff short-circuits invalid control files and resolution failures", async () => {
  const fixture = minimalFixture();
  const delegate = core.createInMemoryRepositoryReader(fixture.files);
  const reader = {
    readText: (path) => {
      if (path === ".egeria/project.yaml" || path === ".egeria/migrations.jsonl") {
        return Promise.resolve({ kind: "missing" });
      }
      return delegate.readText(path);
    },
  };

  assert.deepEqual(await core.diffProject(requestFromFixture(fixture, reader)), {
    equal: false,
    differences: [
      { kind: "control-file-invalid", path: ".egeria/migrations.jsonl" },
      { kind: "control-file-invalid", path: ".egeria/project.yaml" },
    ],
  });

  const resolutionFailure = minimalFixture({ profiles: [] });
  assert.deepEqual(await core.diffProject(requestFromFixture(resolutionFailure)), {
    equal: false,
    differences: [
      { kind: "control-file-invalid", path: ".egeria/project.yaml" },
    ],
  });

  const malformedState = minimalFixture({
    files: { ".egeria/state.json": "{ private-state-token" },
  });
  const malformedStateResult = await core.diffProject(
    requestFromFixture(malformedState),
  );
  assert.deepEqual(malformedStateResult, {
    equal: false,
    differences: [
      { kind: "control-file-invalid", path: ".egeria/state.json" },
    ],
  });
  assert.doesNotMatch(JSON.stringify(malformedStateResult), /private-state-token/);

  const combinedControlFailure = minimalFixture({
    projectValue: project(["multilingual", "unknown-selected"]),
    files: { ".egeria/state.json": "{ private-state-token" },
  });
  assert.deepEqual(
    await core.diffProject(requestFromFixture(combinedControlFailure)),
    {
      equal: false,
      differences: [
        { kind: "control-file-invalid", path: ".egeria/project.yaml" },
        { kind: "control-file-invalid", path: ".egeria/state.json" },
      ],
    },
  );

  const invalidMigrationWithLatentMismatch = minimalFixture({
    stateValue: state([]),
    files: {
      ".egeria/migrations.jsonl": "{ private-migration-token\n",
    },
  });
  const migrationResult = await core.diffProject(
    requestFromFixture(invalidMigrationWithLatentMismatch),
  );
  assert.deepEqual(migrationResult, {
    equal: false,
    differences: [
      { kind: "control-file-invalid", path: ".egeria/migrations.jsonl" },
    ],
  });
  assert.doesNotMatch(JSON.stringify(migrationResult), /private-migration-token/);
});

test("diff maps desired, installed, inferred, and mismatch evidence without duplicates", async () => {
  const standards = createDescriptor("multilingual", [
    { kind: "file", path: "standards.txt" },
  ]);
  const probable = createDescriptor("probable", [
    { kind: "file", path: "probable.txt" },
  ]);
  const contradictory = createDescriptor("booking-calendly", [
    { kind: "file", path: "contradictory.txt" },
  ]);
  const installedOnly = createDescriptor("analytics", [
    { kind: "file", path: "installed-only.txt" },
  ]);
  const fixture = minimalFixture({
    descriptor: standards,
    catalog: [probable, installedOnly, standards, contradictory],
    stateValue: state([
      installCapability(installedOnly),
      installCapability(contradictory),
    ]),
    files: {
      "managed.txt": undefined,
      "probable.txt": "present",
      "installed-only.txt": "present",
    },
  });
  delete fixture.files["managed.txt"];

  assert.deepEqual(await core.diffProject(requestFromFixture(fixture)), {
    equal: false,
    differences: [
      { kind: "desired-only", capability: "multilingual" },
      { kind: "inference-mismatch", capability: "booking-calendly" },
      { kind: "inferred-only", capability: "probable" },
      { kind: "installed-only", capability: "analytics" },
      { kind: "installed-only", capability: "booking-calendly" },
    ],
  });
});

test("diff independently maps partial and ambiguous capability evidence", async () => {
  const standards = createDescriptor("multilingual", [
    { kind: "file", path: "standards.txt" },
  ]);
  const partial = createDescriptor("partial", [
    { kind: "file", path: "partial-present.txt" },
    { kind: "file", path: "partial-missing.txt" },
  ]);
  const partialFixture = minimalFixture({
    descriptor: standards,
    catalog: [partial, standards],
    files: {
      "managed.txt": undefined,
      "standards.txt": "present",
      "partial-present.txt": "present",
    },
  });
  delete partialFixture.files["managed.txt"];
  assert.deepEqual(await core.diffProject(requestFromFixture(partialFixture)), {
    equal: false,
    differences: [{ kind: "inferred-only", capability: "partial" }],
  });

  const ambiguous = createDescriptor("analytics", [
    {
      kind: "json-value",
      path: "ambiguous.json",
      pointer: "/enabled",
      expected: true,
    },
  ]);
  const ambiguousFixture = minimalFixture({
    descriptor: standards,
    catalog: [standards, ambiguous],
    files: {
      "managed.txt": undefined,
      "standards.txt": "present",
      "ambiguous.json": "{ private-token",
    },
  });
  delete ambiguousFixture.files["managed.txt"];
  const ambiguousResult = await core.diffProject(
    requestFromFixture(ambiguousFixture),
  );
  assert.deepEqual(ambiguousResult, {
    equal: false,
    differences: [{ kind: "inference-mismatch", capability: "analytics" }],
  });
  assert.doesNotMatch(JSON.stringify(ambiguousResult), /private-token/);
});

test("diff maps missing, drifted, and ambiguous managed surfaces with capability owners", async () => {
  const descriptor = createDescriptor("multilingual", [
    { kind: "file", path: "probe.txt" },
  ]);
  const surfaces = [
    createSurface({ identifier: "missing", path: "missing.txt" }),
    createSurface({ identifier: "drifted", path: "drifted.txt" }),
    createSurface({ identifier: "analytics", path: "ambiguous.txt" }),
    createSurface({
      identifier: "application",
      path: "application.txt",
      ownership: "application-owned",
    }),
  ];
  const fixture = minimalFixture({
    descriptor,
    stateValue: state([installCapability(descriptor)], surfaces),
    files: {
      "managed.txt": undefined,
      "probe.txt": "present",
      "drifted.txt": "changed",
    },
  });
  delete fixture.files["managed.txt"];
  const delegate = core.createInMemoryRepositoryReader(fixture.files);
  const reader = {
    readText: (path) =>
      path === "ambiguous.txt"
        ? Promise.resolve({ kind: "error", code: "READ_FAILED" })
        : delegate.readText(path),
  };

  assert.deepEqual(await core.diffProject(requestFromFixture(fixture, reader)), {
    equal: false,
    differences: [
      {
        kind: "managed-surface-drift",
        capability: "multilingual",
        path: "ambiguous.txt",
      },
      {
        kind: "managed-surface-drift",
        capability: "multilingual",
        path: "drifted.txt",
      },
      {
        kind: "managed-surface-drift",
        capability: "multilingual",
        path: "missing.txt",
      },
    ],
  });
});

test("doctor and diff use a read-once cache for every repository path per operation", async () => {
  const descriptor = createDescriptor("multilingual", [
    { kind: "file", path: ".egeria/project.yaml" },
  ]);
  const fixture = minimalFixture({ descriptor });

  for (const [operation, expected] of [
    [core.doctorRepository, { healthy: true, diagnostics: [] }],
    [core.diffProject, { equal: true, differences: [] }],
  ]) {
    const delegate = core.createInMemoryRepositoryReader(fixture.files);
    const reads = new Map();
    const reader = {
      readText(path) {
        reads.set(path, (reads.get(path) ?? 0) + 1);
        return delegate.readText(path);
      },
    };

    assert.deepEqual(await operation(requestFromFixture(fixture, reader)), expected);
    assert.equal(reads.get(".egeria/state.json"), 1);
    assert.equal(reads.get(".egeria/project.yaml"), 1);
    assert.equal(reads.get(".egeria/migrations.jsonl"), 1);
    assert.equal([...reads.values()].every((count) => count === 1), true);
  }
});

test("doctor and diff leave a filesystem repository byte-for-byte unchanged", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-diagnostics-read-only-"));

  try {
    const root = join(owner, "repository");
    const fixture = minimalFixture();

    for (const [path, content] of Object.entries(fixture.files)) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }

    const before = await snapshotDirectory(root);
    await core.doctorRepository(
      requestFromFixture(fixture, core.createFileSystemRepositoryReader(root)),
    );
    assert.deepEqual(await snapshotDirectory(root), before);

    await core.diffProject(
      requestFromFixture(fixture, core.createFileSystemRepositoryReader(root)),
    );
    assert.deepEqual(await snapshotDirectory(root), before);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});
