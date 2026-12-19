import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const builtEntry = resolve(packageRoot, "dist/index.js");
const core = await import(pathToFileURL(builtEntry));

test("retired structured controls cannot fall back to current generation", async () => {
  const { createVerifiedProjectSnapshot } = await import("../dist/catalog/verified-package-versions.js");
  const root = resolve(packageRoot, "tests/fixtures/retired-recipes");
  for (const name of (await readdir(root)).filter(name => name.endsWith(".json") && !["supported-rendering.json", "public-generations.json"].includes(name))) {
    const control = JSON.parse(await readFile(resolve(root, name), "utf8"));
    for (const [variant, { state }] of Object.entries(control.variants)) {
      for (const [projectInput, stateInput] of [[control.project, state], [control.project, undefined], [undefined, state]]) {
        const result = createVerifiedProjectSnapshot(projectInput, stateInput);
        assert.equal(result.ok, false, `${name}: ${variant}`);
        assert.equal(result.issues[0].code, "PROJECT_INSPECTION_INVALID");
      }
    }
  }
});

test("retired controls refuse lifecycle planning and execution before effects", async () => {
  const controls = resolve(packageRoot, "tests/fixtures/retired-recipes");
  const root = "/generated/project";
  const git = { ok: true, identity: { root, revision: "a".repeat(40), attachedRef: "refs/heads/retired-control-test", gitDirectory: "/generated/common/.git/worktrees/retired-control-test", commonDirectory: "/generated/common/.git" } };
  for (const name of (await readdir(controls)).filter(name => name.endsWith(".json") && !["supported-rendering.json", "public-generations.json"].includes(name))) {
    const control = JSON.parse(await readFile(resolve(controls, name), "utf8"));
    for (const [variant, { state }] of Object.entries(control.variants)) {
      const files = new Map([[".egeria/project.yaml", control.projectYaml], [".egeria/state.json", JSON.stringify(state)]]);
      const before = structuredClone(files);
      const effects = [];
      const reader = {
        async readText(path) { return files.has(path) ? { kind: "file", content: files.get(path) } : { kind: "missing" }; },
        async readBytes(path) { return files.has(path) ? { kind: "file", content: new TextEncoder().encode(files.get(path)) } : { kind: "missing" }; },
      };
      const execution = {
        root, reader, approvedPlanFingerprint: `sha256:${"a".repeat(64)}`,
        inspectWorktree: async () => git,
        inspectCreateTargets: async () => ({ ok: true }),
        inspectExpectedChanges: async () => ({ ok: true }),
        writer: { async write() { effects.push("write"); return { ok: true }; } },
        verifier: { async verifyInIsolatedCopy() { effects.push("verify"); return { ok: false }; } },
      };
      const results = [
        await core.planCapabilityAddition({ reader, git, capability: "multilingual" }),
        await core.planCapabilityRemoval({ reader, git, capability: "multilingual" }),
        await core.planProfileTransition({ reader, git, toProfile: "app" }),
        await core.applyCapabilityAddition({ ...execution, capability: "multilingual" }),
        await core.applyCapabilityRemoval({ ...execution, capability: "multilingual" }),
        await core.applyProfileTransition({ ...execution, toProfile: "app" }),
      ];
      for (const result of results) {
        assert.equal(result.ok, false, `${name}: ${variant}`);
        assert.ok(["PROJECT_INSPECTION_INVALID", "PROJECT_STATE_INCOMPATIBLE"].includes(result.code ?? result.issues?.[0]?.code), JSON.stringify(result));
      }
      assert.deepEqual(effects, [], `${name}: ${variant}`);
      assert.deepEqual(files, before);
    }
  }
});
const builtDeclaration = await readFile(
  resolve(packageRoot, "dist/index.d.ts"),
  "utf8",
);

const packageVersions = {
  standards: "1.2.3",
  observability: "4.5.6",
};

function assertOk(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function assertIssues(result, expectedIssues) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues, expectedIssues);
}

function createCatalog() {
  return assertOk(core.createCapabilityCatalogSnapshot(packageVersions, core.createGenerationRenderingContext().catalogSnapshot));
}

function resolveRequest(
  request,
  catalog = createCatalog(),
  profiles = core.profileRecipes,
) {
  return core.resolveCapabilities(request, catalog, profiles);
}

const appFoundationFileSurfaces = [
  ["app-foundation-application-environment-adapter", "apps/web/src/infrastructure/cloudflare/application-environment.ts", "managed"],
  ["app-foundation-health-route-entry", "apps/web/app/api/health/route.ts", "managed"],
  ["app-foundation-build-information-domain", "apps/web/src/domain/build-information.ts", "managed"],
  ["app-foundation-build-information-reader", "apps/web/src/application/build-information-reader.ts", "managed"],
  ["app-foundation-request-context", "apps/web/src/application/request-context.ts", "managed"],
  ["app-foundation-health-application", "apps/web/src/application/health.ts", "managed"],
  ["app-foundation-cloudflare-build-information-reader", "apps/web/src/infrastructure/cloudflare/build-information-reader.ts", "managed"],
  ["app-foundation-memory-build-information-reader", "apps/web/src/infrastructure/memory/build-information-reader.ts", "managed"],
  ["app-foundation-server-health-composition", "apps/web/src/composition/server-health.ts", "managed"],
  ["app-foundation-health-route-delivery", "apps/web/src/delivery/health-route.ts", "managed"],
  ["app-foundation-application-boundaries-guide", "apps/web/docs/application-boundaries.md", "application-owned"],
  ["app-foundation-request-context-specification", "apps/web/tests/unit/request-context.test.ts", "managed"],
  ["app-foundation-build-information-specification", "apps/web/tests/unit/build-information.test.ts", "managed"],
  ["app-foundation-health-specification", "apps/web/tests/unit/health.test.ts", "managed"],
  ["app-foundation-cloudflare-reader-specification", "apps/web/tests/unit/cloudflare-build-information-reader.test.ts", "managed"],
  ["app-foundation-health-route-specification", "apps/web/tests/unit/health-route.test.ts", "managed"],
  ["app-foundation-whole-worker-specification", "apps/web/tests/integration/health-worker.test.ts", "managed"],
  ["app-foundation-whole-worker-configuration", "apps/web/vitest.cloudflare.config.ts", "managed"],
];

test("app recipe resolves exact defaults, dependency order, optional subsets, and rejects unsupported combinations", () => {
  assert.deepEqual(core.profileRecipes.at(-1), {
    identifier: "app",
    schemaVersion: "1.0.0",
    recipeVersion: "0.3.0",
    defaultCapabilities: ["app-foundation", "site-routing"],
  });

  const optionalCapabilities = [
    "analytics",
    "booking-calendly",
    "multilingual",
  ];
  for (let mask = 0; mask < 8; mask += 1) {
    const requestedCapabilities = optionalCapabilities.filter(
      (_identifier, index) => (mask & (1 << index)) !== 0,
    );
    const resolution = assertOk(
      resolveRequest({ profile: "app", requestedCapabilities }),
    );
    const identifiers = resolution.capabilities.map(({ identifier }) => identifier);

    assert.equal(resolution.recipeVersion, "0.3.0");
    assert.deepEqual(
      identifiers,
      [
        "standards",
        "deployment-cloudflare",
        "content-files",
        "section-composition",
        "observability",
        "app-foundation",
        "site-routing",
        ...requestedCapabilities,
      ].filter((identifier, index, values) => values.indexOf(identifier) === index),
    );
  }

  const portfolioFoundation = assertOk(resolveRequest({ profile: "portfolio", requestedCapabilities: ["app-foundation"] }));
  assert.ok(portfolioFoundation.capabilities.some(capability => capability.identifier === "app-foundation"));

  assertIssues(
    resolveRequest({ profile: "app", requestedCapabilities: ["unknown"] }),
    [
      {
        code: "CAPABILITY_UNKNOWN",
        path: ["requestedCapabilities", 0],
        context: { identifier: "unknown" },
      },
    ],
  );
  assertIssues(
    resolveRequest({ profile: "app" }, createCatalog(), [
      ...core.profileRecipes.slice(0, -1),
      {
        ...core.profileRecipes.at(-1),
        defaultCapabilities: ["unknown", "site-routing"],
      },
    ]),
    [
      {
        code: "CAPABILITY_UNKNOWN",
        path: ["profiles", 2, "defaultCapabilities", 0],
        context: { identifier: "unknown" },
      },
    ],
  );
});

test("app foundation descriptor owns only its exact server, dependency, and verification surfaces", () => {
  const descriptor = createCatalog().find(
    ({ identifier }) => identifier === "app-foundation",
  );
  assert.notEqual(descriptor, undefined);

  assert.deepEqual(
    {
      identifier: descriptor.identifier,
      version: descriptor.version,
      deliveryMode: descriptor.deliveryMode,
      stateClassifications: descriptor.stateClassifications,
      removalPolicy: descriptor.removalPolicy,
      dependencies: descriptor.dependencies,
      optionalIntegrations: descriptor.optionalIntegrations,
      supportedProfiles: descriptor.supportedProfiles,
      requiredPackages: descriptor.requiredPackages,
      environmentVariables: descriptor.environmentVariables,
      secrets: descriptor.secrets,
      platformResources: descriptor.platformResources,
      externalDomains: descriptor.externalDomains,
      browserStorage: descriptor.browserStorage,
      dataClassifications: descriptor.dataClassifications,
      retentionAssumptions: descriptor.retentionAssumptions,
      privilegedOperations: descriptor.privilegedOperations,
      migrationPlanners: descriptor.migrationPlanners,
    },
    {
      identifier: "app-foundation",
      version: "0.3.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["deployment-cloudflare", "observability", "standards"],
      optionalIntegrations: [
        "analytics",
        "booking-calendly",
        "multilingual",
        "site-routing",
      ],
      supportedProfiles: ["portfolio", "site", "app"],
      requiredPackages: ["effect"],
      environmentVariables: [],
      secrets: [],
      platformResources: [],
      externalDomains: [],
      browserStorage: [],
      dataClassifications: [],
      retentionAssumptions: [],
      privilegedOperations: [],
      migrationPlanners: [],
    },
  );

  assert.deepEqual(
    descriptor.managedSurfaces.map(({ identifier, path, ownership }) => [
      identifier,
      path,
      ownership,
    ]),
    [
      ...appFoundationFileSurfaces,
      ["app-foundation-effect-dependency", "apps/web/package.json", "merge-managed"],
      ["app-foundation-whole-worker-script", "apps/web/package.json", "merge-managed"],
    ],
  );
  assert.deepEqual(
    descriptor.inferenceProbes,
    [
      ...appFoundationFileSurfaces.map(([, path]) => ({ kind: "file", path })),
      {
        kind: "package",
        path: "apps/web/package.json",
        section: "dependencies",
        packageName: "effect",
        version: "4.0.0-rc.112",
      },
      {
        kind: "json-value",
        path: "apps/web/package.json",
        pointer: "/scripts/test:integration:cloudflare",
        expected: "vitest run --config vitest.cloudflare.config.ts",
      },
    ],
  );
  assert.deepEqual(
    descriptor.managedSurfaces.slice(-2).map(({ fingerprintTarget }) => fingerprintTarget),
    [
      { kind: "json-value", pointer: "/dependencies/effect" },
      {
        kind: "json-value",
        pointer: "/scripts/test:integration:cloudflare",
      },
    ],
  );
  assert.deepEqual(descriptor.verificationPlan, [
    "request-context-contracts",
    "build-information-contracts",
    "effect-application-behavior",
    "cause-and-cancellation-contracts",
    "health-delivery-contracts",
    "whole-worker-execution",
    "runtime-target-refusal-before-effects",
    "server-only-imports",
  ]);
  assert.deepEqual(descriptor.documentationEvidenceRequirements, [
    "request-context-and-build-information-boundaries",
    "effect-application-and-health-delivery-boundaries",
    "cause-cancellation-and-whole-worker-claim-boundaries",
    "server-only-import-boundary",
  ]);
  assert.deepEqual(descriptor.removalAndRecoveryRequirements, [
    "recover-exact-effect-dependency",
    "recover-whole-worker-verification-script",
    "recover-managed-application-source",
    "use-builder-kernel-lockfile-and-state-recovery",
    "no-supported-removal-or-back-transition",
  ]);
});

test("standards hybrid ownership declares generated unit, component, browser, and visual quality", () => {
  const standards = createCatalog().find(
    ({ identifier }) => identifier === "standards",
  );

  assert.notEqual(standards, undefined);
  assert.equal(standards.version, "0.11.0");
  assert.equal(standards.deliveryMode, "hybrid");
  assert.deepEqual(standards.requiredPackages, [
    "@axe-core/playwright",
    "@egeria-systems/standards",
    "@playwright/test",
    "@testing-library/dom",
    "@testing-library/jest-dom",
    "@testing-library/react",
    "@testing-library/user-event",
    "@vitejs/plugin-react",
    "jsdom",
    "vitest",
  ]);
  assert.deepEqual(standards.environmentVariables, ["DEPLOY_URL", "EXPECTED_REVISION"]);
  assert.deepEqual(standards.secrets, ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "GITHUB_TOKEN"]);
  assert.deepEqual(standards.externalDomains, [
    "cdn.playwright.dev",
    "playwright.download.prss.microsoft.com",
  ]);
  assert.deepEqual(standards.retentionAssumptions, [
    "ci-failure-artifacts-seven-days",
  ]);
  assert.deepEqual(standards.privilegedOperations, [
    "browser-binary-installation",
    "browser-process-execution",
    "test-process-execution",
  ]);
  assert.equal(standards.threatReviewLevel, "elevated");
  assert.deepEqual(
    standards.managedSurfaces.map(({ identifier }) => identifier).toSorted(),
    [
      "standards-application-environment-tests", "standards-site-origin-tests", "standards-application-build-tests",
      "standards-prepared-artifact-check", "standards-deployment-protection-check", "standards-prepared-artifact-tests", "standards-deployment-protection-tests",
      "standards-application-test-fixture", "standards-application-test-transport", "standards-application-transport-tests", "standards-application-transport-config",
      "standards-check-prepared-artifact-script", "standards-test-deployment-contracts-script", "standards-test-transport-script",
      "standards-axe-playwright-package",
      "standards-browser-development-server",
      "standards-browser-install-ci-script",
      "standards-browser-install-script",
      "standards-browser-quality-specification",
      "standards-component-test-script",
      "standards-component-test-setup",
      "standards-component-test-specification",
      "standards-component-watch-script",
      "standards-deployed-browser-test-script",
      "standards-development-browser-test-script",
      "standards-dom-testing-library-package",
      "standards-eslint-configuration",
      "standards-jest-dom-package",
      "standards-jsdom-package",
      "standards-playwright-deployed-configuration",
      "standards-playwright-development-configuration",
      "standards-playwright-package",
      "standards-playwright-preview-configuration",
      "standards-playwright-shared-configuration",
      "standards-playwright-visual-configuration",
      "standards-preview-browser-test-script",
      "standards-package",
      "standards-quality-workflow",
      "standards-react-testing-library-package",
      "standards-test-script",
      "standards-test-watch-script",
      "standards-typescript-configuration",
      "standards-unit-test-script",
      "standards-unit-test-specification",
      "standards-unit-watch-script",
      "standards-user-event-package",
      "standards-vite-react-package",
      "standards-visual-regression-desktop-baseline",
      "standards-visual-regression-mobile-baseline",
      "standards-visual-regression-specification",
      "standards-visual-regression-test-script",
      "standards-vitest-configuration",
      "standards-vitest-package",
    ].toSorted(),
  );
  assert.equal(standards.inferenceProbes.length, 51);
  const visualSurfaces = new Map(
    standards.managedSurfaces
      .filter(({ identifier }) => identifier.includes("visual"))
      .toSorted((left, right) =>
        left.identifier < right.identifier
          ? -1
          : left.identifier > right.identifier
            ? 1
            : 0,
      )
      .map((surface) => [surface.identifier, surface]),
  );
  assert.deepEqual(
    [...visualSurfaces].map(([identifier, surface]) => ({
      identifier,
      path: surface.path,
      ownership: surface.ownership,
      target: surface.fingerprintTarget,
    })),
    [
      {
        identifier: "standards-playwright-visual-configuration",
        path: "apps/web/playwright.visual.config.ts",
        ownership: "managed",
        target: { kind: "file" },
      },
      {
        identifier: "standards-visual-regression-desktop-baseline",
        path:
          "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
        ownership: "application-owned",
        target: { kind: "file" },
      },
      {
        identifier: "standards-visual-regression-mobile-baseline",
        path:
          "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
        ownership: "application-owned",
        target: { kind: "file" },
      },
      {
        identifier: "standards-visual-regression-specification",
        path: "apps/web/tests/visual/home-visual.spec.ts",
        ownership: "application-owned",
        target: { kind: "file" },
      },
      {
        identifier: "standards-visual-regression-test-script",
        path: "apps/web/package.json",
        ownership: "merge-managed",
        target: { kind: "json-value", pointer: "/scripts/test:visual" },
      },
    ],
  );
  assert.deepEqual(standards.verificationPlan, [
    "package-resolution",
    "lint",
    "typecheck",
    "application-provider-boundaries",
    "unit-tests",
    "component-tests",
    "browser-development",
    "browser-preview",
    "deployed-configuration",
    "visual-regression",
    "workflow-contracts",
  ]);
  assert.deepEqual(standards.documentationEvidenceRequirements, [
    "public-package-version-and-provenance",
    "unit-and-component-testing-claim-boundaries",
    "browser-testing-claim-boundaries",
    "visual-regression-baseline-and-claim-boundaries",
  ]);
  assert.deepEqual(standards.removalAndRecoveryRequirements, [
    "review-package-and-configuration-removal",
    "review-generated-test-surface-removal",
    "review-generated-quality-surface-removal",
    "review-visual-regression-configuration-and-baselines",
  ]);
});

test("the current catalog exposes exact capability contracts and keeps observability independent from analytics", async () => {
  const catalogEntry = builtDeclaration.match(
    /export \* from "(\.\/catalog\/[^\"]+)\.js";/,
  )?.[1];
  assert.ok(catalogEntry);
  const catalogDeclaration = await readFile(
    resolve(packageRoot, "dist", `${catalogEntry}.d.ts`),
    "utf8",
  );

  assert.equal(typeof core.createCapabilityCatalog, "function");
  assert.ok(Array.isArray(core.profileRecipes));
  assert.match(catalogDeclaration, /\bCapabilityPackageVersions\b/);

  const catalog = createCatalog();
  const bookingCalendly = catalog.find(
    ({ identifier }) => identifier === "booking-calendly",
  );

  assert.notEqual(bookingCalendly, undefined);
  assert.deepEqual(bookingCalendly.externalDomains, [
    "calendly.com",
    "www.calendly.com",
  ]);
  assert.deepEqual(bookingCalendly.contentSecurityPolicyContributions, [
    "frame-src https://calendly.com https://www.calendly.com",
  ]);

  const expectedRetainedContracts = [
    {
      "identifier": "content-files",
      "version": "0.4.0",
      "deliveryMode": "source-generated",
      "stateClassifications": [
        "repository-stateful"
      ],
      "removalPolicy": "reviewed",
      "dependencies": [
        "standards"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "portfolio",
        "site",
        "app"
      ],
      "requiredPackages": [
        "raw-loader",
        "yaml"
      ],
      "environmentVariables": [],
      "secrets": [],
      "platformResources": [],
      "externalDomains": [],
      "contentSecurityPolicyContributions": [],
      "browserStorage": [],
      "dataClassifications": [],
      "retentionAssumptions": [],
      "privilegedOperations": [],
      "threatReviewLevel": "standard",
      "adapterSemanticRequirements": [],
      "managedSurfaces": [
        {
          "identifier": "content-files-raw-loader-package",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/devDependencies/raw-loader"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "content-files-yaml-package",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/dependencies/yaml"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "content-files-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/content/content.config.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "content-files-long-form-introduction",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/content/en-CA/long-form/introduction.md",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "content-files-site-content",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/content/en-CA/site.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "content-files-schema",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/src/content/content-schema.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "content-files-source-declarations",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/src/content/content-source.d.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "content-files-reader",
          "owner": {
            "kind": "capability",
            "identifier": "content-files"
          },
          "path": "apps/web/src/content/read-content.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "devDependencies",
          "packageName": "raw-loader",
          "version": "4.0.2"
        },
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "dependencies",
          "packageName": "yaml",
          "version": "2.9.0"
        },
        {
          "kind": "file",
          "path": "apps/web/content/content.config.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/long-form/introduction.md"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/site.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/src/content/content-schema.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/content/content-source.d.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/content/read-content.ts"
        }
      ],
      "migrationPlanners": [],
      "verificationPlan": [
        "content-contracts",
        "typecheck"
      ],
      "documentationEvidenceRequirements": [
        "copy-externalization"
      ],
      "removalAndRecoveryRequirements": [
        "review-content-and-source-removal"
      ]
    },
    {
      "identifier": "section-composition",
      "version": "0.3.0",
      "deliveryMode": "source-generated",
      "stateClassifications": [
        "repository-stateful"
      ],
      "removalPolicy": "reviewed",
      "dependencies": [
        "content-files"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "portfolio",
        "site",
        "app"
      ],
      "requiredPackages": [
        "@tailwindcss/postcss",
        "postcss",
        "tailwindcss"
      ],
      "environmentVariables": [],
      "secrets": [],
      "platformResources": [],
      "externalDomains": [],
      "contentSecurityPolicyContributions": [],
      "browserStorage": [],
      "dataClassifications": [],
      "retentionAssumptions": [],
      "privilegedOperations": [],
      "threatReviewLevel": "standard",
      "adapterSemanticRequirements": [],
      "managedSurfaces": [
        {
          "identifier": "section-composition-global-styles",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/app/globals.css",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "section-composition-postcss-package",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/devDependencies/postcss"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "section-composition-tailwind-package",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/devDependencies/tailwindcss"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "section-composition-tailwind-postcss-package",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/devDependencies/@tailwindcss~1postcss"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "section-composition-postcss-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/postcss.config.mjs",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "section-composition-presentation",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/src/presentation/content-page.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "section-composition-registry",
          "owner": {
            "kind": "capability",
            "identifier": "section-composition"
          },
          "path": "apps/web/src/sections/section-registry.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "devDependencies",
          "packageName": "@tailwindcss/postcss",
          "version": "4.3.3"
        },
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "devDependencies",
          "packageName": "postcss",
          "version": "8.5.26"
        },
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "devDependencies",
          "packageName": "tailwindcss",
          "version": "4.3.3"
        },
        {
          "kind": "file",
          "path": "apps/web/app/globals.css"
        },
        {
          "kind": "file",
          "path": "apps/web/postcss.config.mjs"
        },
        {
          "kind": "file",
          "path": "apps/web/src/presentation/content-page.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/src/sections/section-registry.tsx"
        }
      ],
      "migrationPlanners": [],
      "verificationPlan": [
        "typecheck",
        "next-build"
      ],
      "documentationEvidenceRequirements": [
        "bounded-section-composition"
      ],
      "removalAndRecoveryRequirements": [
        "review-route-and-presentation-removal"
      ]
    },
    {
      "identifier": "deployment-cloudflare",
      "version": "0.9.0",
      "deliveryMode": "hybrid",
      "stateClassifications": [
        "repository-stateful",
        "external-stateful"
      ],
      "removalPolicy": "reviewed",
      "dependencies": [
        "standards"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "portfolio",
        "site",
        "app"
      ],
      "requiredPackages": [
        "@opennextjs/cloudflare",
        "wrangler"
      ],
      "environmentVariables": [
        "DEPLOY_URL",
        "APPLICATION_ENVIRONMENT",
        "NEXT_PUBLIC_APPLICATION_ENVIRONMENT"
      ],
      "secrets": [
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN"
      ],
      "platformResources": [
        "cloudflare-worker",
        "cloudflare-static-assets"
      ],
      "externalDomains": [],
      "contentSecurityPolicyContributions": [],
      "browserStorage": [],
      "dataClassifications": [],
      "retentionAssumptions": [],
      "privilegedOperations": [
        "cloudflare-worker-deployment"
      ],
      "threatReviewLevel": "elevated",
      "adapterSemanticRequirements": [
        "node-runtime",
        "worker-static-assets"
      ],
      "managedSurfaces": [
        {
          "identifier": "deployment-site-origin",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/src/configuration/site-origin.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-build-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/src/configuration/application-build.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-application-environment-contract",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/src/configuration/application-environment.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-application-environment-preflight",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/scripts/check-application-environment.mjs",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-check-environment-script",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/scripts/check:environment"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "deployment-check-environment-deployment-script",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/scripts/check:environment:deployment"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "deployment-cloudflare-package",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/dependencies/@opennextjs~1cloudflare"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "deployment-cloudflare-wrangler-package",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/devDependencies/wrangler"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "deployment-cloudflare-ci-git",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/scripts/prepare-ci-git.sh",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-cloudflare-workflow",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": ".github/workflows/deploy.yml",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-cloudflare-next-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/next.config.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-cloudflare-open-next-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/open-next.config.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "deployment-cloudflare-wrangler-configuration",
          "owner": {
            "kind": "capability",
            "identifier": "deployment-cloudflare"
          },
          "path": "apps/web/wrangler.jsonc",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "file",
          "path": "apps/web/src/configuration/site-origin.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/configuration/application-build.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/configuration/application-environment.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/scripts/check-application-environment.mjs"
        },
        {
          "kind": "json-value",
          "path": "apps/web/package.json",
          "pointer": "/scripts/check:environment",
          "expected": "node scripts/check-application-environment.mjs --local"
        },
        {
          "kind": "json-value",
          "path": "apps/web/package.json",
          "pointer": "/scripts/check:environment:deployment",
          "expected": "node scripts/check-application-environment.mjs --deployment"
        },
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "dependencies",
          "packageName": "@opennextjs/cloudflare",
          "version": "1.20.12"
        },
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "devDependencies",
          "packageName": "wrangler",
          "version": "4.148.0"
        },
        {
          "kind": "file",
          "path": "apps/web/scripts/prepare-ci-git.sh"
        },
        {
          "kind": "file",
          "path": ".github/workflows/deploy.yml"
        },
        {
          "kind": "file",
          "path": "apps/web/next.config.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/open-next.config.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/wrangler.jsonc"
        }
      ],
      "migrationPlanners": [],
      "verificationPlan": [
        "next-build",
        "opennext-build",
        "wrangler-types",
        "deployment-workflow-contracts",
        "application-environment-preflight",
        "compiled-runtime-target-agreement",
        "browser-artifact-secret-exclusion",
        "browser-deployed"
      ],
      "documentationEvidenceRequirements": [
        "nextjs-opennext-cloudflare-compatibility",
        "deployment-authority-and-claim-boundaries",
        "application-environment-build-runtime-configuration"
      ],
      "removalAndRecoveryRequirements": [
        "review-deployment-source-and-provider-state-separately",
        "revoke-or-rotate-deployment-credentials-separately"
      ]
    },
    {
      "identifier": "observability",
      "version": "0.4.0",
      "deliveryMode": "hybrid",
      "stateClassifications": [
        "repository-stateful",
        "external-stateful"
      ],
      "removalPolicy": "reviewed",
      "dependencies": [
        "content-files",
        "deployment-cloudflare",
        "section-composition"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "portfolio",
        "site",
        "app"
      ],
      "requiredPackages": [
        "@egeria-systems/observability"
      ],
      "environmentVariables": [
        "APPLICATION_ENVIRONMENT",
        "NEXT_PUBLIC_SITE_URL"
      ],
      "secrets": [
        "BETTER_STACK_INGESTING_HOST",
        "BETTER_STACK_SOURCE_TOKEN"
      ],
      "platformResources": [
        "better-stack-telemetry-source",
        "cloudflare-workers-logs"
      ],
      "externalDomains": [
        "*.betterstackdata.com"
      ],
      "contentSecurityPolicyContributions": [],
      "browserStorage": [],
      "dataClassifications": [
        "bounded-operational-telemetry",
        "provider-platform-error-and-exception-logs",
        "restricted-error-diagnostics"
      ],
      "retentionAssumptions": [
        "provider-controlled-operational-log-retention"
      ],
      "privilegedOperations": [
        "cloudflare-secret-configuration",
        "provider-source-configuration"
      ],
      "threatReviewLevel": "elevated",
      "adapterSemanticRequirements": [
        "cloudflare-execution-context-lifetime",
        "cloudflare-version-metadata",
        "same-origin-browser-ingest",
        "separate-operational-and-diagnostic-sinks",
        "matched-build-runtime-target",
        "optional-complete-provider-configuration",
        "authoritative-environment-labels",
        "exact-staging-origin-browser-credentials",
        "redirect-refusal"
      ],
      "managedSurfaces": [
        {
          "identifier": "observability-package",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/package.json",
          "ownership": "merge-managed",
          "fingerprintTarget": {
            "kind": "json-value",
            "pointer": "/dependencies/@egeria-systems~1observability"
          },
          "mergeStrategy": "json-property"
        },
        {
          "identifier": "observability-browser-ingest-route",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/app/api/observability/route.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-browser-instrumentation",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/instrumentation-client.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-browser-reporter",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/observability/browser-reporter.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-cloudflare-context",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/cloudflare/observability-context.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-registration",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/observability/installed-capability.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-server-instrumentation",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/instrumentation.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-server-reporter",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/observability/server-reporter.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-web-vitals-reporter",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/observability/web-vitals-reporter.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-page-error-boundary",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/app/error.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-global-error-boundary",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/app/global-error.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-error-copy-source",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/content/en-CA/observability.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-error-copy",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/infrastructure/observability/error-copy.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-error-fallback",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/src/presentation/error-fallback.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-environment-tests",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "apps/web/tests/unit/observability-environment.test.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "observability-operator-guide",
          "owner": {
            "kind": "capability",
            "identifier": "observability"
          },
          "path": "docs/observability.md",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "package",
          "path": "apps/web/package.json",
          "section": "dependencies",
          "packageName": "@egeria-systems/observability",
          "version": "4.5.6"
        },
        {
          "kind": "file",
          "path": "apps/web/app/api/observability/route.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/instrumentation-client.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/instrumentation.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/cloudflare/observability-context.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/observability/browser-reporter.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/observability/installed-capability.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/observability/server-reporter.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/observability/web-vitals-reporter.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/app/error.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/app/global-error.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/observability.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/src/infrastructure/observability/error-copy.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/presentation/error-fallback.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/unit/observability-environment.test.ts"
        },
        {
          "kind": "file",
          "path": "docs/observability.md"
        },
        {
          "kind": "json-value",
          "path": "apps/web/wrangler.jsonc",
          "pointer": "/observability/enabled",
          "expected": true
        },
        {
          "kind": "json-value",
          "path": "apps/web/wrangler.jsonc",
          "pointer": "/observability/head_sampling_rate",
          "expected": 1
        },
        {
          "kind": "json-value",
          "path": "apps/web/wrangler.jsonc",
          "pointer": "/observability/logs/invocation_logs",
          "expected": false
        },
        {
          "kind": "json-value",
          "path": "apps/web/wrangler.jsonc",
          "pointer": "/version_metadata/binding",
          "expected": "CF_VERSION_METADATA"
        }
      ],
      "migrationPlanners": [],
      "verificationPlan": [
        "package-resolution",
        "observability-contracts",
        "environment-configuration-and-target-refusal",
        "same-artifact-runtime-and-browser-isolation",
        "controlled-route-diagnostics-delivery",
        "lint",
        "typecheck",
        "next-build",
        "opennext-build",
        "wrangler-types",
        "browser-development",
        "browser-preview"
      ],
      "documentationEvidenceRequirements": [
        "public-package-version-and-provenance",
        "analytics-separation",
        "console-only-and-runtime-provider-examples",
        "environment-and-staging-session-boundary",
        "provider-retention-and-recovery-handoff"
      ],
      "removalAndRecoveryRequirements": [
        "review-deployment-observability-configuration-removal",
        "review-generated-observability-source-removal",
        "review-observability-credential-revocation-or-rotation",
        "review-observability-provider-resource-removal",
        "review-observability-retention-and-data-disposition",
        "review-observability-source-provider-and-credential-recovery-separately",
        "review-package-and-registration-removal"
      ]
    },
    {
      "identifier": "site-routing",
      "version": "0.5.0",
      "deliveryMode": "source-generated",
      "stateClassifications": [
        "repository-stateful"
      ],
      "removalPolicy": "reviewed",
      "dependencies": [
        "content-files",
        "observability",
        "section-composition"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "site",
        "app"
      ],
      "requiredPackages": [],
      "environmentVariables": [],
      "secrets": [],
      "platformResources": [],
      "externalDomains": [],
      "contentSecurityPolicyContributions": [],
      "browserStorage": [],
      "dataClassifications": [],
      "retentionAssumptions": [],
      "privilegedOperations": [],
      "threatReviewLevel": "standard",
      "adapterSemanticRequirements": [],
      "managedSurfaces": [
        {
          "identifier": "site-routing-about-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/about/page.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-about-content",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/content/en-CA/about.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-not-found-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/not-found.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-robots-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/robots.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-sitemap-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/sitemap.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-work-error-boundary",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/work/error.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-work-index-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/work/page.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-featured-work-route",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/app/work/featured/page.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-not-found-content",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/content/en-CA/not-found.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-featured-work-content",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/content/en-CA/work-featured.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-content-reader",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/src/routing/read-routing-content.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-content-schema",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/src/routing/routing-content-schema.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-presentation",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/src/routing/site-page.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-component-test",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/tests/component/site-page.test.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-browser-test",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/tests/e2e/site-routing.spec.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "site-routing-unit-test",
          "owner": {
            "kind": "capability",
            "identifier": "site-routing"
          },
          "path": "apps/web/tests/unit/routing-content.test.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "file",
          "path": "apps/web/app/about/page.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/about.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/app/not-found.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/app/robots.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/app/sitemap.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/app/work/error.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/app/work/page.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/app/work/featured/page.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/not-found.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/work-featured.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/src/routing/read-routing-content.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/routing/routing-content-schema.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/routing/site-page.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/component/site-page.test.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/e2e/site-routing.spec.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/unit/routing-content.test.ts"
        }
      ],
      "migrationPlanners": [],
      "verificationPlan": [
        "content-contracts",
        "component-tests",
        "typecheck",
        "next-build",
        "opennext-build",
        "browser-development",
        "browser-preview"
      ],
      "documentationEvidenceRequirements": [
        "browser-route-and-navigation-behavior",
        "crawl-metadata-contract",
        "nested-error-and-not-found-behavior",
        "page-and-navigation-migration-contract"
      ],
      "removalAndRecoveryRequirements": [
        "review-route-content-and-crawl-metadata-removal",
        "review-redirect-and-navigation-recovery"
      ]
    },
    {
      "identifier": "booking-calendly",
      "version": "0.2.0",
      "deliveryMode": "source-generated",
      "stateClassifications": [
        "repository-stateful"
      ],
      "removalPolicy": "automatic",
      "dependencies": [
        "section-composition"
      ],
      "optionalIntegrations": [],
      "conflicts": [],
      "supportedProfiles": [
        "portfolio",
        "site",
        "app"
      ],
      "requiredPackages": [],
      "environmentVariables": [
        "NEXT_PUBLIC_CALENDLY_URL"
      ],
      "secrets": [],
      "platformResources": [],
      "externalDomains": [
        "calendly.com",
        "www.calendly.com"
      ],
      "contentSecurityPolicyContributions": [
        "frame-src https://calendly.com https://www.calendly.com"
      ],
      "browserStorage": [
        "provider-controlled-cross-origin-frame"
      ],
      "dataClassifications": [
        "provider-controlled-scheduling-data"
      ],
      "retentionAssumptions": [
        "provider-controlled"
      ],
      "privilegedOperations": [],
      "threatReviewLevel": "elevated",
      "adapterSemanticRequirements": [],
      "managedSurfaces": [
        {
          "identifier": "booking-calendly-browser-specification",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/tests/e2e/calendly-booking.spec.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-client-component",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-content",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/content/en-CA/booking-calendly.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-content-reader",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/src/integrations/booking-calendly/booking-content.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-settings",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/src/integrations/booking-calendly/booking-settings.ts",
          "ownership": "managed",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-french-content",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/content/fr-CA/booking-calendly.yaml",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-configuration-tests",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/tests/unit/booking-configuration.test.ts",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-availability-tests",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "apps/web/tests/component/booking-availability.test.tsx",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        },
        {
          "identifier": "booking-calendly-operator-guide",
          "owner": {
            "kind": "capability",
            "identifier": "booking-calendly"
          },
          "path": "docs/booking-calendly.md",
          "ownership": "application-owned",
          "fingerprintTarget": {
            "kind": "file"
          },
          "mergeStrategy": "replace-file"
        }
      ],
      "inferenceProbes": [
        {
          "kind": "file",
          "path": "apps/web/tests/e2e/calendly-booking.spec.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/integrations/booking-calendly/calendly-booking.tsx"
        },
        {
          "kind": "file",
          "path": "apps/web/content/en-CA/booking-calendly.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/src/integrations/booking-calendly/booking-content.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/src/integrations/booking-calendly/booking-settings.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/content/fr-CA/booking-calendly.yaml"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/unit/booking-configuration.test.ts"
        },
        {
          "kind": "file",
          "path": "apps/web/tests/component/booking-availability.test.tsx"
        },
        {
          "kind": "file",
          "path": "docs/booking-calendly.md"
        }
      ],
      "migrationPlanners": [
        "add-booking-calendly-0-2-0",
        "remove-booking-calendly-0-2-0"
      ],
      "verificationPlan": [
        "typecheck",
        "next-build",
        "browser-development",
        "browser-preview"
      ],
      "documentationEvidenceRequirements": [
        "cross-origin-provider-data-boundary",
        "booking-fallback-and-activation-contract"
      ],
      "removalAndRecoveryRequirements": [
        "remove-generated-booking-surfaces",
        "exclude-calendly-account-and-provider-data"
      ]
    }
  ];
  const retainedContext = core.createGenerationRenderingContext(false, false, false, undefined, true);
  const retainedCatalog = assertOk(core.createCapabilityCatalogSnapshot(packageVersions, retainedContext.catalogSnapshot));
  assert.deepEqual(retainedCatalog.slice(1, 7), expectedRetainedContracts);
  const publicBuildFiles = [
    ["deployment-public-build-configuration", "apps/web/src/configuration/public-build.ts"],
    ["deployment-document-metadata", "apps/web/src/configuration/document-metadata.ts"],
  ];
  assert.deepEqual(catalog.slice(1, 7), expectedRetainedContracts.map(descriptor =>
    descriptor.identifier === "deployment-cloudflare" ? {
      ...descriptor,
      version: "0.13.0",
      managedSurfaces: [...descriptor.managedSurfaces, ...publicBuildFiles.map(([identifier, path]) => ({
        identifier, path, owner: { kind: "capability", identifier: "deployment-cloudflare" }, ownership: "managed",
        fingerprintTarget: { kind: "file" }, mergeStrategy: "replace-file",
      }))],
      inferenceProbes: [...descriptor.inferenceProbes, ...publicBuildFiles.map(([, path]) => ({ kind: "file", path }))],
    } : descriptor,
  ));

  const observability = catalog.find(
    ({ identifier }) => identifier === "observability",
  );
  assert.notEqual(observability, undefined);
  assert.equal(
    observability.managedSurfaces.some(
      ({ path }) => path === "apps/web/wrangler.jsonc",
    ),
    false,
  );
  assert.equal(observability.browserStorage.length, 0);
  assert.doesNotMatch(
    JSON.stringify({
      requiredPackages: observability.requiredPackages,
      platformResources: observability.platformResources,
      externalDomains: observability.externalDomains,
      browserStorage: observability.browserStorage,
      privilegedOperations: observability.privilegedOperations,
    }),
    /analytics|console-(?:capture|interception)|session-replay/iu,
  );
});

test("the catalog declares the exact multilingual capability contract", () => {
  const multilingual = createCatalog().find(
    ({ identifier }) => identifier === "multilingual",
  );

  assert.deepEqual(multilingual, {
    identifier: "multilingual",
    version: "0.1.1",
    deliveryMode: "source-generated",
    stateClassifications: ["repository-stateful"],
    removalPolicy: "reviewed",
    dependencies: ["content-files", "observability", "section-composition"],
    optionalIntegrations: ["booking-calendly", "site-routing"],
    conflicts: [],
    supportedProfiles: ["portfolio", "site", "app"],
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
    managedSurfaces: [
      ...[
        ["multilingual-authoring-guide", "docs/multilingual.md", "application-owned"],
        ["multilingual-locale-middleware", "apps/web/middleware.ts", "managed"],
        [
          "multilingual-locale-layout",
          "apps/web/app/[locale]/layout.tsx",
          "managed",
        ],
        [
          "multilingual-localized-route",
          "apps/web/app/[locale]/[[...segments]]/page.tsx",
          "managed",
        ],
        [
          "multilingual-localized-not-found",
          "apps/web/app/[locale]/not-found.tsx",
          "managed",
        ],
        [
          "multilingual-default-locale-content",
          "apps/web/content/en-CA/localized-content.yaml",
          "application-owned",
        ],
        [
          "multilingual-french-locale-content",
          "apps/web/content/fr-CA/localized-content.yaml",
          "application-owned",
        ],
        ["multilingual-locale-contract", "apps/web/src/i18n/locale.ts", "managed"],
        [
          "multilingual-profile-routes",
          "apps/web/src/i18n/localized-profile.ts",
          "managed",
        ],
        [
          "multilingual-content-contract",
          "apps/web/src/i18n/localized-content.ts",
          "managed",
        ],
        [
          "multilingual-content-reader",
          "apps/web/src/i18n/read-localized-content.ts",
          "managed",
        ],
        [
          "multilingual-page-presentation",
          "apps/web/src/presentation/localized-page.tsx",
          "managed",
        ],
        [
          "multilingual-booking-composition",
          "apps/web/src/integrations/booking/localized-booking.tsx",
          "managed",
        ],
        [
          "multilingual-component-specification",
          "apps/web/tests/component/multilingual-page.test.tsx",
          "managed",
        ],
        [
          "multilingual-browser-specification",
          "apps/web/tests/e2e/multilingual-routing.spec.ts",
          "managed",
        ],
        [
          "multilingual-locale-unit-specification",
          "apps/web/tests/unit/locale.test.ts",
          "managed",
        ],
        [
          "multilingual-content-unit-specification",
          "apps/web/tests/unit/localized-content.test.ts",
          "managed",
        ],
      ].map(([identifier, path, ownership]) => ({
        identifier,
        owner: { kind: "capability", identifier: "multilingual" },
        path,
        ownership,
        fingerprintTarget: { kind: "file" },
        mergeStrategy: "replace-file",
      })),
    ],
    inferenceProbes: [
      ...[
        "docs/multilingual.md",
        "apps/web/middleware.ts",
        "apps/web/app/[locale]/layout.tsx",
        "apps/web/app/[locale]/[[...segments]]/page.tsx",
        "apps/web/app/[locale]/not-found.tsx",
        "apps/web/content/en-CA/localized-content.yaml",
        "apps/web/content/fr-CA/localized-content.yaml",
        "apps/web/src/i18n/locale.ts",
        "apps/web/src/i18n/localized-profile.ts",
        "apps/web/src/i18n/localized-content.ts",
        "apps/web/src/i18n/read-localized-content.ts",
        "apps/web/src/presentation/localized-page.tsx",
        "apps/web/src/integrations/booking/localized-booking.tsx",
        "apps/web/tests/component/multilingual-page.test.tsx",
        "apps/web/tests/e2e/multilingual-routing.spec.ts",
        "apps/web/tests/unit/locale.test.ts",
        "apps/web/tests/unit/localized-content.test.ts",
      ].map((path) => ({ kind: "file", path })),
    ],
    migrationPlanners: [
      "add-multilingual-0-1-1",
      "remove-multilingual-0-1-1",
    ],
    verificationPlan: [
      "locale-contracts",
      "content-contracts",
      "component-tests",
      "typecheck",
      "next-build",
      "opennext-build",
      "browser-development",
      "browser-preview",
    ],
    documentationEvidenceRequirements: [
      "locale-prefixed-routing-and-negotiation-contract",
      "translation-parity-and-exact-key-contract",
      "localized-navigation-metadata-and-discovery-contract",
      "human-translation-review-boundary",
    ],
    removalAndRecoveryRequirements: [
      "review-application-owned-locale-catalog-preservation",
      "restore-single-locale-routing-and-discovery-surfaces",
      "verify-closed-booking-and-multilingual-lifecycle",
    ],
  });
});

test("the catalog declares the exact analytics capability contract without observability coupling", () => {
  const analytics = createCatalog().find(
    ({ identifier }) => identifier === "analytics",
  );

  assert.notEqual(analytics, undefined);
  assert.equal(analytics.version, "0.2.0");
  assert.equal(analytics.deliveryMode, "hybrid");
  assert.deepEqual(analytics.stateClassifications, [
    "repository-stateful",
    "external-stateful",
  ]);
  assert.equal(analytics.removalPolicy, "reviewed");
  assert.deepEqual(analytics.dependencies, ["content-files", "section-composition"]);
  assert.deepEqual(analytics.optionalIntegrations, ["multilingual", "site-routing"]);
  assert.equal(analytics.dependencies.includes("observability"), false);
  assert.deepEqual(analytics.supportedProfiles, ["portfolio", "site", "app"]);
  assert.deepEqual(analytics.requiredPackages, []);
  assert.deepEqual(analytics.environmentVariables, ["NEXT_PUBLIC_ANALYTICS_ENABLED", "NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN", "NEXT_PUBLIC_GA4_MEASUREMENT_ID", "NEXT_PUBLIC_CLARITY_PROJECT_ID", "NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION", "NEXT_PUBLIC_SITE_URL"]);
  assert.deepEqual(analytics.secrets, []);
  assert.deepEqual(analytics.platformResources, [
    "cloudflare-web-analytics-site",
    "google-analytics-4-property-and-web-stream",
    "google-search-console-property",
    "looker-studio-report",
    "microsoft-clarity-project",
  ]);
  assert.deepEqual(analytics.externalDomains, [
    "*.analytics.google.com",
    "*.clarity.ms",
    "*.google-analytics.com",
    "c.bing.com",
    "cloudflareinsights.com",
    "static.cloudflareinsights.com",
    "www.clarity.ms",
    "www.googletagmanager.com",
  ]);
  assert.deepEqual(analytics.contentSecurityPolicyContributions, [
    "script-src https://static.cloudflareinsights.com https://www.googletagmanager.com https://www.clarity.ms https://*.clarity.ms",
    "img-src https://*.google-analytics.com https://www.googletagmanager.com",
    "connect-src https://cloudflareinsights.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.clarity.ms https://*.clarity.ms https://c.bing.com",
  ]);
  assert.doesNotMatch(
    [
      ...analytics.externalDomains,
      ...analytics.contentSecurityPolicyContributions,
    ].join(" "),
    /doubleclick\.net|googleadservices\.com|googlesyndication\.com|(?:^|\s|\/\/)\*\.google\.com/u,
  );
  assert.deepEqual(analytics.browserStorage, [
    "functional-consent-local-storage",
    "cloudflare-web-analytics-cookie-free",
    "google-analytics-host-only-cookies-egeria_production_ga-and-egeria_nonproduction_ga-with-stream-suffix",
    "microsoft-clarity-first-party-cookies-_clck-and-_clsk",
    "provider-controlled-third-party-storage",
  ]);
  assert.deepEqual(analytics.dataClassifications, [
    "aggregate-traffic-and-performance-data",
    "audience-measurement-data",
    "consented-experience-and-interaction-data",
    "google-analytics-session-statistics",
    "google-analytics-approximate-geolocation",
    "google-analytics-pseudonymous-client-and-session-identifiers",
    "microsoft-clarity-session-replay-dom-mutations-content-and-layout",
    "microsoft-clarity-diagnostics-and-performance",
    "microsoft-clarity-page-metadata-and-dimensions",
    "microsoft-clarity-pseudonymous-envelope-user-and-session-identifiers",
    "public-provider-identifiers",
  ]);
  assert.doesNotMatch(
    analytics.dataClassifications.join(" "),
    /advertis|ad-personalization/iu,
  );
  assert.deepEqual(analytics.retentionAssumptions, [
    "cloudflare-provider-controlled-retention",
    "google-provider-controlled-retention",
    "microsoft-provider-controlled-retention",
  ]);
  assert.deepEqual(analytics.privilegedOperations, [
    "provider-account-and-property-configuration",
    "provider-data-access-and-deletion",
    "provider-resource-removal",
  ]);
  assert.equal(analytics.threatReviewLevel, "elevated");
  assert.deepEqual(analytics.adapterSemanticRequirements, [
    "deny-provider-load-before-explicit-grant",
    "deduplicate-provider-loaders-and-navigation-measurement",
    "emit-search-console-verification-metadata-only",
    "keep-advertising-signals-denied",
    "withdraw-consent-clear-accessible-cookies-and-reload",
  ]);
  assert.deepEqual(
    analytics.managedSurfaces.map(({ identifier, path, ownership }) => [
      identifier,
      path,
      ownership,
    ]),
    [
      ["analytics-settings", "apps/web/src/integrations/analytics/analytics-settings.ts", "managed"],
      ["analytics-provider-contract", "apps/web/src/integrations/analytics/analytics-provider-contract.ts", "managed"],
      ["analytics-consent-state", "apps/web/src/integrations/analytics/analytics-consent-state.ts", "managed"],
      ["analytics-runtime", "apps/web/src/integrations/analytics/analytics-runtime.ts", "managed"],
      [
        "analytics-content-source-contract",
        "apps/web/src/integrations/analytics/analytics-content-source.d.ts",
        "managed",
      ],
      ["analytics-content-reader", "apps/web/src/integrations/analytics/analytics-content.ts", "managed"],
      ["analytics-consent-control", "apps/web/src/integrations/analytics/analytics-consent.tsx", "managed"],
      ["analytics-default-locale-content", "apps/web/content/en-CA/analytics.yaml", "application-owned"],
      ["analytics-french-locale-content", "apps/web/content/fr-CA/analytics.yaml", "application-owned"],
      ["analytics-operator-guide", "docs/analytics.md", "application-owned"],
      ["analytics-provider-contract-specification", "apps/web/tests/unit/analytics-provider-contract.test.ts", "managed"],
      ["analytics-consent-state-specification", "apps/web/tests/unit/analytics-consent-state.test.ts", "managed"],
      ["analytics-runtime-specification", "apps/web/tests/unit/analytics-runtime.test.ts", "managed"],
      ["analytics-consent-component-specification", "apps/web/tests/component/analytics-consent.test.tsx", "managed"],
      ["analytics-browser-specification", "apps/web/tests/e2e/analytics-consent.spec.ts", "managed"],
      ["analytics-configuration", "apps/web/src/integrations/analytics/analytics-configuration.ts", "managed"],
      ["analytics-configuration-specification", "apps/web/tests/unit/analytics-configuration.test.ts", "managed"],
    ],
  );
  assert.deepEqual(
    analytics.inferenceProbes,
    analytics.managedSurfaces.map(({ path }) => ({ kind: "file", path })),
  );
  assert.deepEqual(analytics.migrationPlanners, [
    "add-analytics-0-2-0",
    "remove-analytics-0-2-0",
  ]);
  assert.deepEqual(analytics.verificationPlan, [
    "settings-contracts",
    "provider-contracts",
    "content-contracts",
    "component-tests",
    "typecheck",
    "next-build",
    "opennext-build",
    "browser-development",
    "browser-preview",
  ]);
  assert.deepEqual(analytics.documentationEvidenceRequirements, [
    "consent-purpose-and-withdrawal-contract",
    "provider-domain-csp-storage-cookie-data-and-retention-boundary",
    "provider-account-and-retained-data-lifecycle-boundary",
    "provider-identifiers-are-public-not-secrets",
  ]);
  assert.deepEqual(analytics.removalAndRecoveryRequirements, [
    "review-application-owned-copy-and-operator-guide-preservation",
    "review-provider-account-retained-data-storage-and-cookie-disposition",
    "restore-non-analytics-layout-and-remove-unchanged-owned-surfaces",
    "verify-closed-analytics-and-multilingual-lifecycle",
  ]);
});

test("capability package versions must be exact stable releases and issues do not echo inputs", () => {
  for (const invalidVersion of [
    "workspace:*",
    "file:../standards",
    "git+https://example.invalid/package.git",
    "https://example.invalid/package.tgz",
    "^1.2.3",
    ">=1.2.3",
    "1.2.3-beta.1",
  ]) {
    const result = core.createCapabilityCatalog({
      standards: invalidVersion,
      observability: "4.5.6",
    });

    assertIssues(result, [
      {
        code: "CAPABILITY_PACKAGE_VERSION_INVALID",
        path: ["packageVersions", "standards"],
        context: { packageName: "@egeria-systems/standards" },
      },
    ]);
    assert.doesNotMatch(JSON.stringify(result.issues), new RegExp(invalidVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  const result = core.createCapabilityCatalog({
    standards: "workspace:*",
    observability: "latest",
  });
  assert.deepEqual(
    result.issues.map((issue) => issue.path),
    [
      ["packageVersions", "standards"],
      ["packageVersions", "observability"],
    ],
  );
});

test("the verified admission catalog pins exact public package releases", () => {
  assert.deepEqual(core.verifiedCapabilityPackageVersions, {
    standards: "0.3.0",
    observability: "0.3.0",
  });
  assert.equal(Object.isFrozen(core.verifiedCapabilityPackageVersions), true);
  assert.throws(() => {
    core.verifiedCapabilityPackageVersions.standards = "9.9.9";
  }, TypeError);
  assert.equal(core.verifiedCapabilityPackageVersions.standards, "0.3.0");

  const catalog = assertOk(core.createVerifiedCapabilityCatalog());
  assert.equal(catalog.length, 14);
  assert.deepEqual(
    catalog.map(({ identifier }) => identifier),
    [
      "standards",
      "content-files",
      "section-composition",
      "deployment-cloudflare",
      "observability",
      "site-routing",
      "booking-calendly",
      "multilingual",
      "analytics",
      "application-persistence",
      "contact-form-web3forms",
      "background-job-delivery",
      "transactional-email-resend",
      "app-foundation",
    ],
  );

  const packageProbes = catalog.flatMap((capability) =>
    capability.inferenceProbes.filter(({ kind }) => kind === "package"),
  );
  assert.deepEqual(
    packageProbes.filter(({ packageName }) =>
      packageName.startsWith("@egeria-systems/"),
    ),
    [
      {
        kind: "package",
        path: "apps/web/package.json",
        section: "devDependencies",
        packageName: "@egeria-systems/standards",
        version: "0.3.0",
      },
      {
        kind: "package",
        path: "apps/web/package.json",
        section: "dependencies",
        packageName: "@egeria-systems/observability",
        version: "0.3.0",
      },
    ],
  );
  for (const { packageName, version } of packageProbes) {
    if (packageName === "effect") {
      assert.equal(version, "4.0.0-rc.112");
      continue;
    }
    assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
    assert.doesNotMatch(
      version,
      /workspace:|file:|git(?:\+|:)|https?:|[~^*<>=|]|latest|next|beta|rc/i,
    );
  }
});

test("current recipes resolve to deterministic dependency-first manifests", () => {
  assert.deepEqual(core.profileRecipes, [
    {
      identifier: "portfolio",
      schemaVersion: "1.0.0",
      recipeVersion: "0.12.0",
      defaultCapabilities: [
        "standards",
        "content-files",
        "section-composition",
        "deployment-cloudflare",
        "observability",
      ],
    },
    {
      identifier: "site",
      schemaVersion: "1.0.0",
      recipeVersion: "0.13.0",
      defaultCapabilities: [
        "standards",
        "content-files",
        "section-composition",
        "deployment-cloudflare",
        "observability",
        "site-routing",
      ],
    },
    {
      identifier: "app",
      schemaVersion: "1.0.0",
      recipeVersion: "0.3.0",
      defaultCapabilities: ["app-foundation", "site-routing"],
    },
  ]);

  const catalog = createCatalog();
  const portfolio = assertOk(
    resolveRequest({ profile: "portfolio" }, [...catalog].reverse()),
  );
  const site = assertOk(
    resolveRequest(
      {
        profile: "site",
        requestedCapabilities: [
          "site-routing",
          "site-routing",
          "standards",
        ],
      },
      [catalog[3], catalog[0], catalog[5], catalog[2], catalog[4], catalog[1]],
    ),
  );

  assert.equal(portfolio.profile, "portfolio");
  assert.equal(portfolio.recipeVersion, "0.12.0");
  assert.deepEqual(
    portfolio.capabilities.map(({ identifier }) => identifier),
    [
      "standards",
      "content-files",
      "section-composition",
      "deployment-cloudflare",
      "observability",
    ],
  );
  assert.deepEqual(
    site.capabilities.map(({ identifier }) => identifier),
    [
      "standards",
      "content-files",
      "section-composition",
      "deployment-cloudflare",
      "observability",
      "site-routing",
    ],
  );

  for (const profile of ["portfolio", "site"]) {
    const selected = assertOk(
      resolveRequest({
        profile,
        requestedCapabilities: ["booking-calendly"],
      }),
    );
    const selectedIdentifiers = selected.capabilities.map(
      ({ identifier }) => identifier,
    );

    assert.equal(
      selected.recipeVersion,
      profile === "portfolio" ? "0.12.0" : "0.13.0",
    );
    assert.equal(
      selectedIdentifiers.indexOf("section-composition") <
        selectedIdentifiers.indexOf("booking-calendly"),
      true,
    );
    assert.equal(selectedIdentifiers.at(-1), "booking-calendly");
    assert.deepEqual(core.createInstalledManifest(selected).at(-1), {
      identifier: "booking-calendly",
      version: "0.2.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "automatic",
    });
  }

  for (const profile of ["portfolio", "site"]) {
    const selected = assertOk(
      resolveRequest({ profile, requestedCapabilities: ["multilingual"] }),
    );
    const identifiers = selected.capabilities.map(({ identifier }) => identifier);

    assert.equal(identifiers.includes("multilingual"), true);
    for (const dependency of [
      "content-files",
      "observability",
      "section-composition",
    ]) {
      assert.equal(
        identifiers.indexOf(dependency) < identifiers.indexOf("multilingual"),
        true,
      );
    }
    assert.deepEqual(core.createInstalledManifest(selected).at(-1), {
      identifier: "multilingual",
      version: "0.1.1",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
    });
  }

  const expectedRetainedManifest = [
    {
      identifier: "standards",
      version: "0.9.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
    },
    {
      identifier: "content-files",
      version: "0.4.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
    },
    {
      identifier: "section-composition",
      version: "0.3.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
    },
    {
      identifier: "deployment-cloudflare",
      version: "0.9.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
    },
    {
      identifier: "observability",
      version: "0.4.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
    },
    {
      identifier: "site-routing",
      version: "0.5.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
    },
  ];
  const retainedContext = core.createGenerationRenderingContext(false, false, false, undefined, true);
  const retainedCatalog = assertOk(core.createCapabilityCatalogSnapshot(packageVersions, retainedContext.catalogSnapshot));
  const retainedSite = assertOk(resolveRequest({ profile: "site" }, retainedCatalog));
  assert.deepEqual(core.createInstalledManifest(retainedSite), expectedRetainedManifest);
  assert.deepEqual(core.createInstalledManifest(site), expectedRetainedManifest.map(capability =>
    capability.identifier === "deployment-cloudflare" ? { ...capability, version: "0.13.0" }
      : capability.identifier === "standards" ? { ...capability, version: "0.11.0" } : capability,
  ));
});

test("current recipes have one default tuple and refuse retired catalog views", () => {
  assert.deepEqual(core.profileRecipes.map(({ identifier, recipeVersion }) => ({ identifier, recipeVersion })), [
    { identifier: "portfolio", recipeVersion: "0.12.0" },
    { identifier: "site", recipeVersion: "0.13.0" },
    { identifier: "app", recipeVersion: "0.3.0" },
  ]);
  assert.deepEqual(core.createApplicationEnvironmentProfileRecipes(), core.profileRecipes);
  const latest = assertOk(core.createCapabilityCatalog(packageVersions)).find(({ identifier }) => identifier === "deployment-cloudflare");
  const retained = createCatalog().find(({ identifier }) => identifier === "deployment-cloudflare");
  assert.equal(latest.version, "0.18.1");
  assert.equal(latest.inferenceProbes.find(probe => probe.packageName === "@opennextjs/cloudflare").version, "1.20.20");
  assert.equal(retained.version, "0.13.0");
  assert.equal(retained.inferenceProbes.find(probe => probe.packageName === "@opennextjs/cloudflare").version, "1.20.12");
  assert.equal(core.createCapabilityCatalogSnapshot(packageVersions, { standards: "0.4.0", siteRouting: "0.3.0" }).ok, false);
  assert.equal(core.createCapabilityCatalogSnapshot(packageVersions, { standards: "0.5.1", siteRouting: "0.4.0", appFoundation: "0.1.0" }).ok, false);
});

test("resolution traverses dependency identifiers lexically rather than trusting descriptor order", () => {
  const catalog = createCatalog().map((capability) =>
    capability.identifier === "site-routing"
      ? {
          ...capability,
          dependencies: ["section-composition", "observability"],
        }
      : capability,
  );
  const siteOnlyProfile = {
    ...core.profileRecipes[1],
    defaultCapabilities: ["site-routing"],
  };
  const resolved = assertOk(
    resolveRequest({ profile: "site" }, catalog, [siteOnlyProfile]),
  );

  assert.deepEqual(
    resolved.capabilities.map(({ identifier }) => identifier),
    [
      "standards",
      "content-files",
      "deployment-cloudflare",
      "section-composition",
      "observability",
      "site-routing",
    ],
  );
});

test("resolution rejects unknown profiles and capability identifiers outside its selected view", () => {
  for (const identifier of ["authenticated-app"]) {
    assertIssues(resolveRequest({ profile: identifier }), [
      {
        code: "PROFILE_UNKNOWN",
        path: ["profile"],
        context: { identifier },
      },
    ]);
  }

  for (const identifier of [
    "application-persistence",
    "background-job-delivery",
    "durable-contact-submissions",
    "cms-payload",
    "identity-core",
    "identity-google",
    "protected-area",
    "account-profile",
    "support-console",
    "identity-2fa",
    "identity-passkeys",
    "payments-stripe",
    "booking-webhooks",
  ]) {
    assertIssues(
      resolveRequest({
        profile: "portfolio",
        requestedCapabilities: [identifier],
      }),
      [
        {
          code: "CAPABILITY_UNKNOWN",
          path: ["requestedCapabilities", 0],
          context: { identifier },
        },
      ],
    );
  }
});

test("resolution validates catalogs and profile recipes before traversing them", () => {
  const catalog = createCatalog();

  assertIssues(
    resolveRequest(
      { profile: "portfolio" },
      [{ ...catalog[0], undeclaredMetadata: [] }, ...catalog.slice(1)],
    ),
    [
      {
        code: "CAPABILITY_CATALOG_INVALID",
        path: ["catalog", 0],
        context: { reason: "unrecognized_keys" },
      },
    ],
  );
  assertIssues(
    resolveRequest({ profile: "portfolio" }, [catalog[0], ...catalog]),
    [
      {
        code: "CAPABILITY_DUPLICATE",
        path: ["catalog", 1, "identifier"],
        context: { identifier: "standards" },
      },
    ],
  );
  assertIssues(
    resolveRequest({ profile: "portfolio" }, catalog, [
      { ...core.profileRecipes[0], schemaVersion: "2.0.0" },
      core.profileRecipes[1],
    ]),
    [
      {
        code: "PROFILE_CATALOG_INVALID",
        path: ["profiles", 0],
        context: { reason: "invalid_value" },
      },
    ],
  );
  assertIssues(
    resolveRequest({ profile: "portfolio" }, catalog, [
      core.profileRecipes[0],
      ...core.profileRecipes,
    ]),
    [
      {
        code: "PROFILE_DUPLICATE",
        path: ["profiles", 1, "identifier"],
        context: { identifier: "portfolio" },
      },
    ],
  );
});

test("resolution reports unsupported capabilities, missing dependencies, cycles, and conflicts", () => {
  const catalog = createCatalog();

  assertIssues(
    resolveRequest(
      { profile: "site" },
      catalog.map((capability) =>
        capability.identifier === "site-routing"
          ? { ...capability, supportedProfiles: ["portfolio"] }
          : capability,
      ),
    ),
    [
      {
        code: "CAPABILITY_UNSUPPORTED",
        path: ["capabilities", "site-routing"],
        context: { identifier: "site-routing", profile: "site" },
      },
    ],
  );

  assertIssues(
    resolveRequest(
      { profile: "portfolio" },
      catalog.map((capability) =>
        capability.identifier === "content-files"
          ? { ...capability, dependencies: ["missing-capability"] }
          : capability,
      ),
    ),
    [
      {
        code: "CAPABILITY_DEPENDENCY_MISSING",
        path: ["capabilities", "content-files", "dependencies", 0],
        context: {
          capability: "content-files",
          dependency: "missing-capability",
        },
      },
    ],
  );

  assertIssues(
    resolveRequest(
      { profile: "portfolio" },
      catalog.map((capability) => {
        if (capability.identifier === "standards") {
          return { ...capability, dependencies: ["content-files"] };
        }
        if (capability.identifier === "content-files") {
          return { ...capability, dependencies: ["standards"] };
        }
        return capability;
      }),
    ),
    [
      {
        code: "CAPABILITY_CYCLE",
        path: ["capabilities", "content-files", "dependencies"],
        context: { cycle: "standards,content-files,standards" },
      },
    ],
  );

  assertIssues(
    resolveRequest(
      { profile: "portfolio" },
      catalog.map((capability) =>
        capability.identifier === "content-files"
          ? { ...capability, conflicts: ["section-composition"] }
          : capability,
      ),
    ),
    [
      {
        code: "CAPABILITY_CONFLICT",
        path: ["capabilities", "content-files", "conflicts", 0],
        context: {
          capability: "content-files",
          conflict: "section-composition",
        },
      },
    ],
  );
});


test("supported profile transitions admit only current incoming app endpoints", () => {
  for (const [fromProfile, fromRecipeVersion] of [["portfolio", "0.12.0"], ["site", "0.13.0"]]) {
    assert.deepEqual(core.resolveSupportedProfileTransition({ fromProfile, fromRecipeVersion, toProfile: "app", toRecipeVersion: "0.3.0" }), {
      ok: true, value: { source: { profile: fromProfile, recipeVersion: fromRecipeVersion }, target: { profile: "app", recipeVersion: "0.3.0" } },
    });
  }
  for (const [fromProfile, fromRecipeVersion, toProfile, toRecipeVersion] of [
    ["portfolio", "0.10.0", "site", "0.10.0"],
    ["portfolio", "0.10.0", "app", "0.1.0"],
    ["site", "0.11.0", "app", "0.1.0"],
    ["portfolio", "0.11.0", "app", "0.2.0"],
    ["site", "0.12.0", "app", "0.2.0"],
    ["portfolio", "0.11.2", "app", "0.2.2"],
    ["site", "0.12.2", "app", "0.2.2"],
    ["site", "0.12.3", "app", "0.2.3"],
    ["site", "0.10.0", "app", "0.1.0"], ["portfolio", "0.9.0", "app", "0.1.0"],
    ["site", "0.12.0", "app", "0.1.0"], ["app", "0.1.0", "app", "0.1.0"],
    ["app", "0.1.0", "portfolio", "0.10.0"], ["portfolio", "0.10.0", "app", "0.2.0"],
    ["unknown", "0.10.0", "app", "0.1.0"],
    ...["portfolio", "site"].flatMap(fromProfile => {
      const pairs = fromProfile === "portfolio"
        ? [["0.10.0", "0.1.0"], ["0.11.0", "0.2.0"], ["0.11.2", "0.2.2"], ["0.11.7", "0.2.7"]]
        : [["0.11.0", "0.1.0"], ["0.12.0", "0.2.0"], ["0.12.2", "0.2.2"], ["0.12.3", "0.2.3"], ["0.12.7", "0.2.7"]];
      return pairs.flatMap(([fromVersion, expectedTarget]) => ["0.1.0", "0.2.0", "0.2.2", "0.2.3", "0.2.7"].flatMap(toVersion => toVersion === expectedTarget ? [] : [[fromProfile, fromVersion, "app", toVersion]]));
    }),
    ["portfolio", "0.11.1", "app", "0.2.1"],
    ["site", "0.12.1", "app", "0.2.1"],
    ["portfolio", "0.12.1", "app", "0.2.1"],
    ["site", "0.11.1", "app", "0.2.1"],
    ["portfolio", "0.11.1", "app", "9.9.9"],
    ["portfolio", "0.12.0", "site", "0.13.0"], ["app", "0.3.0", "site", "0.13.0"],
    ["app", "0.3.0", "app", "0.3.0"], ["site", "0.13.0", "portfolio", "0.12.0"],
    ["portfolio", "0.11.2", "app", "0.3.0"], ["site", "0.12.2", "app", "0.3.0"],
    ["portfolio", "0.12.0", "app", "0.2.2"], ["site", "0.13.0", "app", "unknown"],
    ["unknown", "0.13.0", "app", "0.3.0"],
  ]) assert.equal(core.resolveSupportedProfileTransition({fromProfile, fromRecipeVersion, toProfile, toRecipeVersion}).ok, false);
});


test("retired portfolio recipes cannot select locks or incoming app edges", async () => {
  const { resolveRecipeLockfileVersion } = await import("../dist/generation/recipe-lockfiles.js");
  for (const foundation of [false, true]) {
    const manifest = {
      dependencies: { next: "16.4.1", ...(foundation ? { effect: "4.0.0-rc.112" } : {}) },
      devDependencies: { "eslint-config-next": "16.3.0", vitest: "5.0.0" },
    };
    assert.equal(resolveRecipeLockfileVersion({ originProfile: "portfolio", recipeVersion: "0.11.3" }, manifest), undefined);
  }
  for (const toRecipeVersion of ["0.1.0", "0.2.0", "0.2.2", "0.2.3", "0.2.7"]) {
    assert.deepEqual(core.resolveSupportedProfileTransition({
      fromProfile: "portfolio", fromRecipeVersion: "0.11.3", toProfile: "app", toRecipeVersion,
    }), { ok: false, code: "PROFILE_TRANSITION_EDGE_MISSING" });
  }
});

const deploymentSnapshotCases = [
  {
    name: "ordinary", version: "0.9.0", retiredVersions: ["0.3.0", "0.3.1", "0.7.0", "0.7.1", "0.8.0"],
    snapshot: { standards: "0.9.0", siteRouting: "0.5.0", appFoundation: "0.3.0", transactionalEmailResend: "0.2.0" },
  },
  {
    name: "persistence", version: "0.10.0", retiredVersions: ["0.4.0", "0.4.1"],
    snapshot: { standards: "0.10.0", siteRouting: "0.5.0", appFoundation: "0.3.0", transactionalEmailResend: "0.2.0", applicationPersistence: "0.2.0" },
  },
  {
    name: "jobs", version: "0.11.0", retiredVersions: ["0.5.0", "0.5.1"],
    snapshot: { standards: "0.9.0", siteRouting: "0.5.0", appFoundation: "0.3.0", transactionalEmailResend: "0.2.0", backgroundJobDelivery: "0.3.0" },
  },
  {
    name: "jobs with persistence", version: "0.12.0", retiredVersions: ["0.6.0", "0.6.1"],
    snapshot: { standards: "0.10.0", siteRouting: "0.5.0", appFoundation: "0.3.0", transactionalEmailResend: "0.2.0", backgroundJobDelivery: "0.3.0", applicationPersistence: "0.2.0" },
  },
];

test("current deployment snapshots select exact supported adapter packages", async (t) => {
  for (const { name, version, snapshot } of deploymentSnapshotCases) {
    await t.test(name, () => {
      const result = core.createCapabilityCatalogSnapshot({ ...core.verifiedCapabilityPackageVersions, standards: "0.1.0" }, {
        ...snapshot,
        deploymentCloudflare: version,
      });
      assert.equal(result.ok, true, JSON.stringify(result.issues));
      const deployment = result.value.find(({ identifier }) => identifier === "deployment-cloudflare");
      assert.equal(deployment.version, version);
      const packages = Object.fromEntries(deployment.inferenceProbes
        .filter(({ kind }) => kind === "package")
        .map(({ packageName, version }) => [packageName, version]));
      assert.equal(packages["@opennextjs/cloudflare"], "1.20.12");
      assert.equal(packages.wrangler, "4.148.0");
    });
  }
});

test("retired deployment tuples are refused by snapshot selection", async (t) => {
  for (const { name, version, retiredVersions = [version.replace(/\.1$/, ".0")], snapshot } of deploymentSnapshotCases) {
    await t.test(name, () => {
      for (const retiredVersion of retiredVersions) {
        const result = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, {
          ...snapshot,
          deploymentCloudflare: retiredVersion,
        });
        assert.equal(result.ok, false, retiredVersion);
        assert.equal(result.issues.some(({ code }) => code === "CAPABILITY_DESCRIPTOR_VERSION_INVALID"), true);
      }
    });
  }
});
