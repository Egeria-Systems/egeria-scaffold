import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { assertInstalledConsent, consentComponentSpecification, readConsentView, withRetainedConsentView } from "./helpers/analytics-consent-view.mjs";
import { createGenerationRenderingContext } from "../dist/catalog/verified-package-versions.js";
import { createApplicationEnvironmentProfileRecipes } from "../dist/profiles/profile-recipes.js";
import { createRecipeLockfileUrl, resolveRecipeLockfileVersion } from "../dist/generation/recipe-lockfiles.js";
const currentCohorts = [
  { profiles: createApplicationEnvironmentProfileRecipes(), supportedProfiles: ["portfolio", "site"] },
];


const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const core = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const stateSurfaces = await import(
  pathToFileURL(
    resolve(packageRoot, "dist/generation/builder-state-surfaces.js"),
  )
);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const settings = Object.freeze({ mode: "popup" });
const analyticsSettings = Object.freeze({
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
});
const git = Object.freeze({
  ok: true,
  identity: Object.freeze({
    root: "/generated/project",
    revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/transactional-change",
    gitDirectory: "/generated/common/.git/worktrees/transactional-change",
    commonDirectory: "/generated/common/.git",
  }),
});
const generationChecks = [
  "contracts",
  "pre-state-inference",
  ...core.ordinaryGenerationVerificationChecks,
  "post-state-inference",
];

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function loadTextEntries(root) {
  const entries = new Map();

  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolutePath = join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile()) {
        entries.set(
          relative(root, absolutePath).split(sep).join("/"),
          await readFile(absolutePath, "utf8"),
        );
      }
    }
  }

  await visit(root);
  return entries;
}

async function baseFixtureEntries(profile) {
  return environmentContactEntries(profile);
}

async function installedEntries(profile, options = {}) {
  const bookingSettings = Object.hasOwn(options, "bookingSettings")
    ? options.bookingSettings
    : settings;
  const rendered = await core.renderSkeleton({
    profile,
    projectName: `${profile}-removal-test`,
    displayName: `${profile} removal test`,
    packageVersions: core.verifiedCapabilityPackageVersions,
    ...(bookingSettings === undefined ? {} : { bookingCalendly: bookingSettings }),
    ...(options.multilingual === true ? { multilingual: true } : {}),
    ...(options.analytics === undefined ? {} : { analytics: options.analytics }),
  }, { ...createGenerationRenderingContext(), profiles: options.profiles ?? createApplicationEnvironmentProfileRecipes() });
  assert.equal(rendered.ok, true, JSON.stringify(rendered.issues));

  const byteFiles = new Map(
    rendered.value.files.map(({ path, content }) => [path, content]),
  );
  byteFiles.set(
    "pnpm-lock.yaml",
    new Uint8Array(
      await readFile(
        createRecipeLockfileUrl(resolveRecipeLockfileVersion(rendered.value.project, JSON.parse(decoder.decode(byteFiles.get("apps/web/package.json"))))),
      ),
    ),
  );
  const projectSource = core.serializeProjectYaml(rendered.value.project);
  byteFiles.set(".egeria/project.yaml", encoder.encode(projectSource));
  byteFiles.set(".egeria/migrations.jsonl", encoder.encode(""));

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
    appliedMigrations: [],
    managedSurfaces: surfaces.value,
    ejections: [],
    compatibility: {
      node: "22.23.2",
      pnpm: "11.28.1",
      platformAdapter: "cloudflare-workers",
    },
    lastSuccessfulVerification: {
      kind: "generation",
      checks: generationChecks,
    },
  };
  const stateSource = core.serializeStateJson(state);
  const entries = new Map(
    [...byteFiles].map(([path, content]) => {
      try {
        return [path, decoder.decode(content)];
      } catch {
        return [path, { kind: "error", code: "FILE_ENCODING_INVALID" }];
      }
    }),
  );
  entries.set(".egeria/state.json", stateSource);
  return entries;
}

function createSnapshotReader(entries, overrides = new Map()) {
  const files = new Map(entries);
  const fixedOverrides = new Map(overrides);
  const snapshot = () =>
    JSON.stringify({
      files: [...files].sort(([left], [right]) => compareText(left, right)),
      overrides: [...fixedOverrides].sort(([left], [right]) =>
        compareText(left, right),
      ),
    });

  return {
    reader: {
      async readText(path) {
        if (fixedOverrides.has(path)) {
          const value = fixedOverrides.get(path);

          if (value === "throw") {
            throw new Error("private reader failure detail");
          }

          return structuredClone(value);
        }

        const content = files.get(path);
        return content === undefined
          ? { kind: "missing" }
          : typeof content === "string"
            ? { kind: "file", content }
            : structuredClone(content);
      },
    },
    snapshot,
  };
}

function inventoryFromEntries(entries, options = {}) {
  const kindByPath = options.kindByPath ?? new Map();
  const paths = [...new Set([
    ...entries.keys(),
    ...(options.additionalPaths ?? []),
  ])].sort(compareText);

  return {
    ok: true,
    value: {
      entries: paths.map((path) => ({
        path,
        kind: kindByPath.get(path) ?? "file",
        source: "tracked",
      })),
      truncated: options.truncated ?? false,
    },
  };
}

async function planFromEntries(entries, options = {}) {
  const snapshotReader = createSnapshotReader(entries, options.overrides);
  const before = snapshotReader.snapshot();

  try {
    return await core.planCapabilityRemoval({
      reader: snapshotReader.reader,
      git: options.git ?? git,
      capability: options.capability ?? "booking-calendly",
      inspectRepositoryInventory:
        options.inspectRepositoryInventory ??
        (() => Promise.resolve(inventoryFromEntries(entries, options.inventory))),
    });
  } finally {
    assert.equal(snapshotReader.snapshot(), before);
  }
}

function assertFailure(result, code) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.issues.map(({ code: issueCode }) => issueCode), [code]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private reader failure detail|calendly\.com|refs\/heads|\/generated\//u,
  );
}

function expectedActions(overrides = new Map()) {
  return [
    { kind: "replace-project-configuration", path: ".egeria/project.yaml", ownership: "managed", owner: "builder-kernel" },
    { kind: "replace-file", path: ".github/workflows/deploy.yml", ownership: "managed", owner: "deployment-cloudflare" },
    { kind: "replace-file", path: ".github/workflows/quality.yml", ownership: "managed", owner: "standards" },
    { kind: "replace-file", path: "apps/web/.env.example", ownership: "application-owned", owner: "builder-kernel" },
    { kind: "replace-file", path: "apps/web/app/page.tsx", ownership: "application-owned", owner: "builder-kernel" },
    { kind: "delete-file", path: "apps/web/content/en-CA/booking-calendly.yaml", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/content/fr-CA/booking-calendly.yaml", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "replace-file", path: "apps/web/src/configuration/public-build.ts", ownership: "managed", owner: "deployment-cloudflare" },
    { kind: "delete-file", path: "apps/web/src/integrations/booking-calendly/booking-content.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/src/integrations/booking-calendly/booking-settings.ts", ownership: "managed", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/src/integrations/booking-calendly/calendly-booking.tsx", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/tests/component/booking-availability.test.tsx", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/tests/e2e/calendly-booking.spec.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "apps/web/tests/unit/booking-configuration.test.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "delete-file", path: "docs/booking-calendly.md", ownership: "application-owned", owner: "booking-calendly" },
  ].map((action) => overrides.get(action.path) ?? action);
}

const expectedCalendlyReferenceWarningRequirement = Object.freeze({
  code: "review-capability-removal-reference-warnings",
  warnings: Object.freeze([
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "README.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "apps/web/AGENTS.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "docs/environments.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
      path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
      path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
    }),
  ]),
});

const expectedCalendlyReviewRequirements = Object.freeze([
  Object.freeze({
    code: "review-surviving-references-to-removed-surfaces",
    scope: "repository",
  }),
  expectedCalendlyReferenceWarningRequirement,
]);

const expectedAnalyticsReferenceWarningRequirement = Object.freeze({
  code: "review-capability-removal-reference-warnings",
  warnings: Object.freeze([
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "AGENTS.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "README.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "apps/web/AGENTS.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "apps/web/next.config.ts",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "apps/web/scripts/check-application-environment.mjs",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "apps/web/src/sections/section-registry.tsx",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "docs/environments.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
      path: "docs/observability.md",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
      path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
    }),
    Object.freeze({
      code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
      path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
    }),
  ]),
});

function expectedPlan(
  profile,
  planFingerprint,
  currentCapabilities,
  actionOverrides,
  reviewRequirements = expectedCalendlyReviewRequirements,
) {
  return {
    operation: "remove-capability",
    status: "approval-required",
    planFingerprint,
    baseRevision: git.identity.revision,
    profile,
    capability: { identifier: "booking-calendly", version: "0.2.0" },
    currentCapabilities,
    desiredCapabilities: currentCapabilities.filter(
      (identifier) => identifier !== "booking-calendly",
    ),
    actions: expectedActions(actionOverrides),
    reviewRequirements,
    requiredApprovals: ["transform", "verified-final-diff"],
    persistenceOrder: [
      "transform",
      "verify",
      "re-infer",
      "append-migration-record",
      "persist-state",
      "verify-state-and-inference",
    ],
  };
}

const expectedCurrentCapabilities = Object.freeze({
  portfolio: Object.freeze([
    "booking-calendly",
    "content-files",
    "deployment-cloudflare",
    "observability",
    "section-composition",
    "standards",
  ]),
  site: Object.freeze([
    "booking-calendly",
    "content-files",
    "deployment-cloudflare",
    "observability",
    "section-composition",
    "site-routing",
    "standards",
  ]),
});

test("Calendly removal reference guard refuses every exact surviving code consumer by path", async () => {
  const entries = await installedEntries("portfolio");
  const consumers = new Map([
    [
      "apps/web/src/consumers/alias-import.ts",
      'import { CalendlyBooking } from "@/src/integrations/booking-calendly/calendly-booking";\n',
    ],
    [
      "apps/web/src/consumers/relative-export.ts",
      'export { CalendlyBooking } from "../integrations/booking-calendly/calendly-booking";\n',
    ],
    [
      "apps/web/src/consumers/commonjs.cjs",
      'require("../integrations/booking-calendly/booking-content.ts");\n',
    ],
    [
      "apps/web/src/consumers/resolve.cjs",
      'require.resolve("../integrations/booking-calendly/booking-settings.ts");\n',
    ],
    [
      "apps/web/src/consumers/dynamic.ts",
      'void import("@/src/integrations/booking-calendly/calendly-booking");\n',
    ],
    [
      "apps/web/src/consumers/query-import.ts",
      'void import("@/content/en-CA/booking-calendly.yaml?raw");\n',
    ],
    [
      "apps/web/src/consumers/runtime-extension-import.ts",
      'import { readBookingContent } from "../integrations/booking-calendly/booking-content.js";\n',
    ],
    [
      "apps/web/src/consumers/path-literal.ts",
      'export const source = "apps/web/content/en-CA/booking-calendly.yaml";\n',
    ],
    [
      "apps/web/config/booking.yaml",
      "source: apps/web/content/en-CA/booking-calendly.yaml\n",
    ],
    [
      "scripts/check-booking.sh",
      "test -f apps/web/src/integrations/booking-calendly/booking-settings.ts\n",
    ],
  ]);

  for (const [path, source] of consumers) {
    entries.set(path, source);
  }

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [...consumers.keys()].sort(compareText).map((path) => ({
      code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
      path: [path],
    })),
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /CalendlyBooking|booking-content|booking-settings|private|refs\/heads/u,
  );
});

test("Calendly removal reference guard prefers a deleted TypeScript source over a surviving runtime-extension fallback", async () => {
  const entries = await installedEntries("portfolio");
  const consumerPath =
    "apps/web/src/integrations/booking-calendly/custom-consumer.ts";
  entries.set(
    consumerPath,
    'import { readBookingContent } from "./booking-content.js";\n',
  );
  entries.set(
    "apps/web/src/integrations/booking-calendly/booking-content.js",
    "export const readBookingContent = () => undefined;\n",
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [
      {
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [consumerPath],
      },
    ],
  );
});

test("Calendly removal reference guard honors an explicit surviving JavaScript target for CommonJS", async () => {
  const entries = await installedEntries("portfolio");
  entries.set(
    "apps/web/src/integrations/booking-calendly/custom-consumer.cjs",
    'require("./booking-content.js");\n',
  );
  entries.set(
    "apps/web/src/integrations/booking-calendly/booking-content.js",
    "module.exports = { readBookingContent: () => undefined };\n",
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, true);
});

test("Calendly removal reference guard resolves extensionless JavaScript ESM imports through the bundler", async () => {
  const entries = await installedEntries("portfolio");
  const consumerPath =
    "apps/web/src/integrations/booking-calendly/custom-consumer.jsx";
  entries.set(
    consumerPath,
    'import { readBookingContent } from "./booking-content";\n',
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [
      {
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [consumerPath],
      },
    ],
  );
});

test("Calendly removal reference guard resolves extensionless TypeScript import types through the bundler", async () => {
  const entries = await installedEntries("portfolio");
  const consumerPath =
    "apps/web/src/integrations/booking-calendly/custom-types.ts";
  entries.set(
    consumerPath,
    'export type BookingContent = import("./booking-content").BookingContent;\n',
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [
      {
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [consumerPath],
      },
    ],
  );
});

test("Calendly removal reference guard resolves TypeScript module augmentations and import-equals declarations", async () => {
  const entries = await installedEntries("portfolio");
  const consumers = new Map([
    [
      "apps/web/src/integrations/booking-calendly/custom-augmentation.ts",
      'export {}; declare module "./booking-content" { interface BookingContent {} }\n',
    ],
    [
      "apps/web/src/integrations/booking-calendly/custom-import-equals.ts",
      'import BookingContent = require("./booking-content"); void BookingContent;\n',
    ],
  ]);
  for (const [path, source] of consumers) {
    entries.set(path, source);
  }

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [...consumers.keys()].sort(compareText).map((path) => ({
      code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
      path: [path],
    })),
  );
});

test("Calendly removal reference guard does not treat an ambient module declaration as a consumer", async () => {
  const entries = await installedEntries("portfolio");
  entries.set(
    "apps/web/src/custom-ambient.d.ts",
    'declare module "apps/web/src/integrations/booking-calendly/booking-content" { export interface BookingContent {} }\n',
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, true);
});

test("Calendly removal reference guard refuses an exact triple-slash path reference", async () => {
  const entries = await installedEntries("portfolio");
  const consumerPath =
    "apps/web/src/integrations/booking-calendly/custom-types.d.ts";
  entries.set(
    consumerPath,
    '/// <reference path="./booking-content.ts" />\n',
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [
      {
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [consumerPath],
      },
    ],
  );
});

test("Calendly removal reference guard refuses a deleted path embedded in a JSON script", async () => {
  const entries = await installedEntries("portfolio");
  const consumerPath = "scripts/custom-tasks.json";
  entries.set(
    consumerPath,
    JSON.stringify({
      scripts: {
        check:
          "node apps/web/src/integrations/booking-calendly/booking-content.ts",
      },
    }),
  );

  const result = await planFromEntries(entries);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, path }) => ({ code, path })),
    [
      {
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [consumerPath],
      },
    ],
  );
});

test("Calendly removal reference guard fingerprints heuristic, dynamic, and coverage review paths", async () => {
  const entries = await installedEntries("portfolio");
  entries.set(
    "apps/web/src/comment-only.ts",
    "// booking-calendly remains a manual review candidate, not an exact import\n",
  );
  entries.set(
    "apps/web/src/dynamic-loader.ts",
    "export const load = (modulePath: string) => import(modulePath);\n",
  );
  entries.set("apps/web/src/binary.ts", "valid-prefix\0binary-suffix");
  entries.set("apps/web/src/invalid.ts", {
    kind: "error",
    code: "FILE_ENCODING_INVALID",
  });
  entries.set("apps/web/src/oversized.ts", {
    kind: "error",
    code: "FILE_TOO_LARGE",
  });

  const result = await planFromEntries(entries, {
    inventory: {
      additionalPaths: ["linked-config.ts", "vendor/repository"],
      kindByPath: new Map([
        ["linked-config.ts", "symlink"],
        ["vendor/repository", "gitlink"],
      ]),
      truncated: true,
    },
  });

  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.value.reviewRequirements, [
    {
      code: "review-surviving-references-to-removed-surfaces",
      scope: "repository",
    },
    {
      code: "review-capability-removal-reference-warnings",
      warnings: [
        {
          code: "CAPABILITY_REMOVAL_DYNAMIC_REFERENCE_POSSIBLE",
          path: "apps/web/src/dynamic-loader.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
          path: "README.md",
        },
        {
          code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
          path: "apps/web/AGENTS.md",
        },
        {
          code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
          path: "apps/web/src/comment-only.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE",
          path: "docs/environments.md",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "apps/web/src/binary.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "apps/web/src/invalid.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "apps/web/src/oversized.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "linked-config.ts",
        },
        {
          code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
          path: "vendor/repository",
        },
      ],
    },
  ]);
});

test("Calendly removal reference guard refuses invalid Git inventory without private output", async () => {
  const entries = await installedEntries("portfolio");
  const result = await planFromEntries(entries, {
    inspectRepositoryInventory: () =>
      Promise.resolve({
        ok: false,
        code: "GIT_REPOSITORY_INVENTORY_INVALID",
        detail: "private inventory failure",
      }),
  });

  assertFailure(result, "CAPABILITY_REMOVAL_INVENTORY_INVALID");
});

test("Calendly removal reference guard marks aggregate scan truncation for manual review", async () => {
  const entries = await installedEntries("portfolio");
  const chunk = "x".repeat(1024 * 1024);
  for (let index = 0; index < 33; index += 1) {
    entries.set(
      `apps/web/src/aggregate/file-${String(index).padStart(2, "0")}.txt`,
      chunk,
    );
  }

  const result = await planFromEntries(entries);

  assert.equal(result.ok, true, JSON.stringify(result.issues));
  const warnings = result.value.reviewRequirements.find(
    ({ code }) => code === "review-capability-removal-reference-warnings",
  )?.warnings;
  assert.equal(
    warnings.some(
      (warning) =>
        warning.code === "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE" &&
        warning.path === undefined,
    ),
    true,
  );
});

test("multilingual and analytics removal reference guards enforce exact conflicts and fingerprinted review evidence", async () => {
  const cases = [
    {
      capability: "multilingual",
      installation: { multilingual: true },
      importSource:
        'import type { Locale } from "@/src/i18n/locale"; export type SelectedLocale = Locale;\n',
    },
    {
      capability: "analytics",
      installation: { analytics: analyticsSettings },
      importSource:
        'import { createAnalyticsRuntime } from "@/src/integrations/analytics/analytics-runtime"; void createAnalyticsRuntime;\n',
    },
  ];

  for (const { capability, installation, importSource } of cases) {
    const entries = await installedEntries("site", {
      bookingSettings: undefined,
      ...installation,
    });
    const baseline = await planFromEntries(entries, { capability });
    assert.equal(baseline.ok, true, JSON.stringify(baseline.issues));

    const conflictPaths = [
      `apps/web/src/consumers/z-${capability}-consumer.ts`,
      `apps/web/src/consumers/a-${capability}-consumer.ts`,
    ];
    const conflictingEntries = new Map(entries);
    for (const path of conflictPaths) {
      conflictingEntries.set(path, importSource);
    }

    const conflict = await planFromEntries(conflictingEntries, { capability });
    assert.equal(conflict.ok, false);
    assert.deepEqual(
      conflict.issues.map(({ code, path }) => ({ code, path })),
      [...conflictPaths].sort(compareText).map((path) => ({
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        path: [path],
      })),
    );
    assert.doesNotMatch(
      JSON.stringify(conflict),
      /createAnalyticsRuntime|SelectedLocale|refs\/heads|\/generated\//u,
    );

    const invalidInventory = await planFromEntries(entries, {
      capability,
      inspectRepositoryInventory: () =>
        Promise.resolve({
          ok: false,
          code: "GIT_REPOSITORY_INVENTORY_INVALID",
          detail: "PRIVATE_INVENTORY_FAILURE_DETAIL",
        }),
    });
    assertFailure(
      invalidInventory,
      "CAPABILITY_REMOVAL_INVENTORY_INVALID",
    );
    assert.doesNotMatch(
      JSON.stringify(invalidInventory),
      /PRIVATE_INVENTORY_FAILURE_DETAIL/u,
    );

    const warningPaths = [
      `apps/web/src/review/z-${capability}-reference.ts`,
      `apps/web/src/review/a-${capability}-reference.ts`,
    ];
    const warningEntries = new Map(entries);
    for (const path of warningPaths) {
      warningEntries.set(
        path,
        `// ${capability} PRIVATE_HEURISTIC_REFERENCE_DETAIL\n`,
      );
    }

    const warned = await planFromEntries(warningEntries, { capability });
    assert.equal(warned.ok, true, JSON.stringify(warned.issues));
    const warningRequirement = warned.value.reviewRequirements.find(
      ({ code }) => code === "review-capability-removal-reference-warnings",
    );
    assert.notEqual(warningRequirement, undefined);
    for (const path of warningPaths) {
      assert.equal(
        warningRequirement.warnings.some(
          (warning) =>
            warning.code ===
              "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE" &&
            warning.path === path,
        ),
        true,
      );
    }
    const warningKeys = warningRequirement.warnings.map(
      ({ code, path }) => `${code}\0${path ?? ""}`,
    );
    assert.deepEqual(warningKeys, [...warningKeys].sort(compareText));
    assert.doesNotMatch(
      JSON.stringify(warned),
      /PRIVATE_HEURISTIC_REFERENCE_DETAIL|refs\/heads|\/generated\//u,
    );

    const repeated = await planFromEntries(warningEntries, { capability });
    assert.equal(repeated.ok, true, JSON.stringify(repeated.issues));
    assert.deepEqual(repeated.value, warned.value);
    assert.notEqual(
      warned.value.planFingerprint,
      baseline.value.planFingerprint,
    );
  }
});

test("analytics removal restores the composed layout and requires provider disposition review", async () => {
  for (const multilingual of [false, true]) {
    const entries = await installedEntries("site", {
      bookingSettings: undefined,
      analytics: analyticsSettings,
      ...(multilingual ? { multilingual: true } : {}),
    });
    const result = await planFromEntries(entries, { capability: "analytics" });
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.deepEqual(result.value.capability, {
      identifier: "analytics",
      version: "0.2.0",
    });
    assert.equal(result.value.desiredCapabilities.includes("analytics"), false);
    assert.equal(
      result.value.desiredCapabilities.includes("multilingual"),
      multilingual,
    );
    assert.deepEqual(
      result.value.actions
        .filter(({ kind }) => kind === "delete-file")
        .map(({ path }) => path),
      [
        "apps/web/content/en-CA/analytics.yaml",
        "apps/web/content/fr-CA/analytics.yaml",
        "apps/web/src/integrations/analytics/analytics-configuration.ts",
    "apps/web/src/integrations/analytics/analytics-consent-state.ts",
        "apps/web/src/integrations/analytics/analytics-consent.tsx",
        "apps/web/src/integrations/analytics/analytics-content-source.d.ts",
        "apps/web/src/integrations/analytics/analytics-content.ts",
        "apps/web/src/integrations/analytics/analytics-provider-contract.ts",
        "apps/web/src/integrations/analytics/analytics-runtime.ts",
        "apps/web/src/integrations/analytics/analytics-settings.ts",
        "apps/web/tests/component/analytics-consent.test.tsx",
        "apps/web/tests/e2e/analytics-consent.spec.ts",
        "apps/web/tests/unit/analytics-configuration.test.ts",
    "apps/web/tests/unit/analytics-consent-state.test.ts",
        "apps/web/tests/unit/analytics-provider-contract.test.ts",
        "apps/web/tests/unit/analytics-runtime.test.ts",
        "docs/analytics.md",
      ],
    );
    assert.deepEqual(
      result.value.actions
        .filter(({ kind }) => kind === "replace-file")
        .map(({ path }) => path),
      [".github/workflows/deploy.yml", ".github/workflows/quality.yml", "apps/web/.env.example", "apps/web/app/layout.tsx", "apps/web/src/configuration/public-build.ts"],
    );
    assert.deepEqual(result.value.reviewRequirements, [
      {
        code: "review-surviving-references-to-removed-surfaces",
        scope: "repository",
      },
      expectedAnalyticsReferenceWarningRequirement,
      {
        code: "review-analytics-provider-and-client-storage-disposition",
        scope: "provider-accounts-retained-data-browser-storage-and-cookies",
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(result.value),
      /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|G-TEST123456|clarity123|search-console-verification-token/u,
    );
  }
});

function updateEjections(entries, paths) {
  const next = new Map(entries);
  const project = core.parseProjectYaml(next.get(".egeria/project.yaml"));
  const state = core.parseStateJson(next.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  const projectSource = core.serializeProjectYaml({
    ...project.value,
    ejectedAreas: paths,
  });
  const pathSet = new Set(paths);
  const managedSurfaces = state.value.managedSurfaces.map((surface) => {
    if (surface.identifier === "builder-project-configuration") {
      return {
        ...surface,
        fingerprint: core.fingerprintFileContent(encoder.encode(projectSource)),
      };
    }

    return pathSet.has(surface.path)
      ? { ...surface, ownership: "ejected" }
      : surface;
  });
  next.set(".egeria/project.yaml", projectSource);
  next.set(
    ".egeria/state.json",
    core.serializeStateJson({
      ...state.value,
      managedSurfaces,
      ejections: paths,
    }),
  );
  return next;
}

async function postRemovalEntriesWithEjection(path, surfaceOverrides = {}) {
  const base = await baseFixtureEntries("portfolio");
  const installed = await installedEntries("portfolio");
  const project = core.parseProjectYaml(base.get(".egeria/project.yaml"));
  const state = core.parseStateJson(base.get(".egeria/state.json"));
  const installedState = core.parseStateJson(
    installed.get(".egeria/state.json"),
  );
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.equal(installedState.ok, true);
  const preservedSurface = installedState.value.managedSurfaces.find(
    (surface) => surface.path === path,
  );
  assert.notEqual(preservedSurface, undefined);
  const projectSource = core.serializeProjectYaml({
    ...project.value,
    ejectedAreas: [path],
  });
  const managedSurfaces = [
    ...state.value.managedSurfaces.map((surface) =>
      surface.identifier === "builder-project-configuration"
        ? {
            ...surface,
            fingerprint: core.fingerprintFileContent(
              encoder.encode(projectSource),
            ),
          }
        : surface,
    ),
    { ...preservedSurface, ownership: "ejected", ...surfaceOverrides },
  ].sort((left, right) => compareText(left.identifier, right.identifier));
  base.set(path, "private preserved application source\n");
  base.set(".egeria/project.yaml", projectSource);
  base.set(
    ".egeria/state.json",
    core.serializeStateJson({
      ...state.value,
      managedSurfaces,
      ejections: [path],
    }),
  );
  return base;
}

test("capability removal plan is exact and read-only for portfolio and site", async () => {
  for (const { profiles, supportedProfiles } of currentCohorts) for (const profile of supportedProfiles) {
    const result = await planFromEntries(await installedEntries(profile, { profiles }));
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.match(result.value.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
    assert.deepEqual(
      result.value,
      expectedPlan(
        profile,
        result.value.planFingerprint,
        expectedCurrentCapabilities[profile],
      ),
    );
    assert.doesNotMatch(
      JSON.stringify(result.value),
      /calendly\.com|refs\/heads|\/generated\//u,
    );
  }
});

test("capability removal plan preserves modified and already-ejected application files", async () => {
  const modifiedPath =
    "apps/web/src/integrations/booking-calendly/calendly-booking.tsx";
  const modified = await installedEntries("portfolio");
  modified.set(modifiedPath, "private application customization\n");
  const modifiedResult = await planFromEntries(modified);
  assert.equal(modifiedResult.ok, true, JSON.stringify(modifiedResult.issues));
  const preservedAction = {
    kind: "preserve-file-and-eject",
    path: modifiedPath,
    ownership: "ejected",
    owner: "booking-calendly",
  };
  assert.deepEqual(
    modifiedResult.value,
    expectedPlan(
      "portfolio",
      modifiedResult.value.planFingerprint,
      expectedCurrentCapabilities.portfolio,
      new Map([[modifiedPath, preservedAction]]),
      [
        ...expectedCalendlyReviewRequirements,
        {
          code: "reconcile-preserved-capability-surfaces",
          paths: [modifiedPath],
        },
      ],
    ),
  );
  assert.doesNotMatch(JSON.stringify(modifiedResult), /private application/u);

  const alreadyEjected = updateEjections(
    await installedEntries("portfolio"),
    [modifiedPath],
  );
  alreadyEjected.set(modifiedPath, "private preserved application source\n");
  const ejectedResult = await planFromEntries(alreadyEjected);
  assert.equal(ejectedResult.ok, true, JSON.stringify(ejectedResult.issues));
  assert.deepEqual(
    ejectedResult.value.actions,
    expectedActions(new Map([[modifiedPath, preservedAction]])),
  );
  assert.deepEqual(ejectedResult.value.reviewRequirements, [
    ...expectedCalendlyReviewRequirements,
    {
      code: "reconcile-preserved-capability-surfaces",
      paths: [modifiedPath],
    },
  ]);

  const unrelatedPath = "README.md";
  const unrelatedEjection = updateEjections(
    await installedEntries("portfolio"),
    [unrelatedPath],
  );
  const unrelatedResult = await planFromEntries(unrelatedEjection);
  assert.equal(unrelatedResult.ok, true, JSON.stringify(unrelatedResult.issues));
  assert.deepEqual(unrelatedResult.value.actions, expectedActions());
});

test("capability removal plan reconciles every preserved path in deterministic order", async () => {
  const alreadyEjectedPath =
    "apps/web/src/integrations/booking-calendly/booking-content.ts";
  const modifiedPath =
    "apps/web/src/integrations/booking-calendly/calendly-booking.tsx";
  const entries = updateEjections(
    await installedEntries("portfolio"),
    [alreadyEjectedPath],
  );
  entries.set(alreadyEjectedPath, "private preserved application source\n");
  entries.set(modifiedPath, "private application customization\n");

  const result = await planFromEntries(entries);
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  const preservedAction = (path) => ({
    kind: "preserve-file-and-eject",
    path,
    ownership: "ejected",
    owner: "booking-calendly",
  });
  assert.deepEqual(
    result.value,
    expectedPlan(
      "portfolio",
      result.value.planFingerprint,
      expectedCurrentCapabilities.portfolio,
      new Map([
        [alreadyEjectedPath, preservedAction(alreadyEjectedPath)],
        [modifiedPath, preservedAction(modifiedPath)],
      ]),
      [
        ...expectedCalendlyReviewRequirements,
        {
          code: "reconcile-preserved-capability-surfaces",
          paths: [alreadyEjectedPath, modifiedPath],
        },
      ],
    ),
  );
});

test("capability removal plan distinguishes not-installed state from removal drift", async () => {
  for (const profile of ["portfolio", "site"]) {
    assertFailure(
      await planFromEntries(await baseFixtureEntries(profile)),
      "CAPABILITY_NOT_INSTALLED",
    );
  }

  const residual = await baseFixtureEntries("portfolio");
  residual.set(
    "apps/web/src/integrations/booking-calendly/booking-settings.ts",
    "private residual source\n",
  );
  assertFailure(
    await planFromEntries(residual),
    "PROJECT_DRIFT_DETECTED",
  );

  const preservedPath =
    "apps/web/src/integrations/booking-calendly/calendly-booking.tsx";
  assertFailure(
    await planFromEntries(
      await postRemovalEntriesWithEjection(preservedPath),
    ),
    "CAPABILITY_NOT_INSTALLED",
  );

  assertFailure(
    await planFromEntries(
      await postRemovalEntriesWithEjection(preservedPath, {
        owner: { kind: "capability", identifier: "standards" },
      }),
    ),
    "PROJECT_DRIFT_DETECTED",
  );
});

test("multilingual removal plan refuses absent state and managed drift without writes", async () => {
  for (const profile of ["portfolio", "site"]) {
    assertFailure(
      await planFromEntries(await baseFixtureEntries(profile), {
        capability: "multilingual",
      }),
      "CAPABILITY_NOT_INSTALLED",
    );
  }

  const drifted = await installedEntries("portfolio", {
    bookingSettings: undefined,
    multilingual: true,
  });
  assertFailure(
    await planFromEntries(drifted, {
      capability: "multilingual",
      overrides: new Map([
        [
          "apps/web/src/i18n/locale.ts",
          { kind: "file", content: "private managed drift\n" },
        ],
      ]),
    }),
    "PROJECT_DRIFT_DETECTED",
  );
});

test("capability removal plan refuses unsupported recipe, provenance, migration, and version state", async () => {
  const base = await installedEntries("portfolio");
  const project = core.parseProjectYaml(base.get(".egeria/project.yaml"));
  const state = core.parseStateJson(base.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);

  const historicalRecipe = new Map(base);
  historicalRecipe.set(
    ".egeria/project.yaml",
    JSON.stringify({
      ...project.value,
      recipeVersion: "0.9.0",
    }),
  );
  historicalRecipe.set(
    ".egeria/state.json",
    JSON.stringify({
      ...state.value,
      origin: { ...state.value.origin, recipeVersion: "0.9.0" },
    }),
  );

  const mismatchedOrigin = new Map(base);
  mismatchedOrigin.set(
    ".egeria/state.json",
    JSON.stringify({
      ...state.value,
      origin: { ...state.value.origin, profile: "site" },
    }),
  );

  const mismatchedMigrations = new Map(base);
  mismatchedMigrations.set(
    ".egeria/state.json",
    JSON.stringify({
      ...state.value,
      appliedMigrations: ["add-booking-calendly-0-2-0"],
    }),
  );

  const unsupportedInstalledVersion = new Map(base);
  unsupportedInstalledVersion.set(
    ".egeria/state.json",
    JSON.stringify({
      ...state.value,
      installedCapabilities: state.value.installedCapabilities.map(
        (capability) =>
          capability.identifier === "booking-calendly"
            ? { ...capability, version: "0.1.0" }
            : capability,
      ),
    }),
  );

  for (const { entries, code } of [
    { entries: historicalRecipe, code: "PROJECT_INSPECTION_INVALID" },
    { entries: mismatchedOrigin, code: "PROJECT_INSPECTION_INVALID" },
    { entries: mismatchedMigrations, code: "PROJECT_INSPECTION_INVALID" },
    { entries: unsupportedInstalledVersion, code: "PROJECT_INSPECTION_INVALID" },
  ]) {
    assertFailure(await planFromEntries(entries), code);
  }
});

test("capability removal plan refuses invalid controls, inventory, ejections, and owned drift", async () => {
  const base = await installedEntries("portfolio");
  const state = core.parseStateJson(base.get(".egeria/state.json"));
  assert.equal(state.ok, true);
  const incomplete = new Map(base);
  incomplete.set(
    ".egeria/state.json",
    core.serializeStateJson({
      ...state.value,
      managedSurfaces: state.value.managedSurfaces.filter(
        ({ identifier }) =>
          identifier !== "booking-calendly-browser-specification",
      ),
    }),
  );

  const inconsistentEjection = updateEjections(base, [
    "apps/web/content/en-CA/booking-calendly.yaml",
  ]);
  const inconsistentState = core.parseStateJson(
    inconsistentEjection.get(".egeria/state.json"),
  );
  assert.equal(inconsistentState.ok, true);
  inconsistentEjection.set(
    ".egeria/state.json",
    core.serializeStateJson({
      ...inconsistentState.value,
      ejections: [],
    }),
  );
  const unknownEjection = updateEjections(base, ["private/unknown-area"]);

  const cases = [
    {
      entries: base,
      overrides: new Map([[".egeria/project.yaml", { kind: "missing" }]]),
      code: "PROJECT_INSPECTION_INVALID",
    },
    { entries: incomplete, code: "PROJECT_DRIFT_DETECTED" },
    { entries: inconsistentEjection, code: "PROJECT_EJECTION_INVALID" },
    { entries: unknownEjection, code: "PROJECT_EJECTION_INVALID" },
    {
      entries: base,
      overrides: new Map([
        [
          "apps/web/src/integrations/booking-calendly/booking-settings.ts",
          { kind: "file", content: "private managed drift\n" },
        ],
      ]),
      code: "PROJECT_DRIFT_DETECTED",
    },
    {
      entries: base,
      overrides: new Map([
        [
          "apps/web/app/page.tsx",
          { kind: "file", content: "private shared composition\n" },
        ],
      ]),
      code: "PROJECT_DRIFT_DETECTED",
    },
    {
      entries: base,
      overrides: new Map([
        [
          "apps/web/content/en-CA/booking-calendly.yaml",
          { kind: "missing" },
        ],
      ]),
      code: "PROJECT_DRIFT_DETECTED",
    },
    {
      entries: base,
      overrides: new Map([["README.md", { kind: "missing" }]]),
      code: "PROJECT_DRIFT_DETECTED",
    },
    {
      entries: base,
      overrides: new Map([["README.md", { kind: "symlink" }]]),
      code: "PROJECT_DRIFT_DETECTED",
    },
    {
      entries: base,
      overrides: new Map([
        ["README.md", { kind: "error", code: "READ_FAILED" }],
      ]),
      code: "PROJECT_DRIFT_DETECTED",
    },
  ];

  for (const { entries, overrides, code } of cases) {
    assertFailure(await planFromEntries(entries, { overrides }), code);
  }
});

test("capability removal plan refuses unsupported requests before repository access", async () => {
  const reader = {
    async readText() {
      throw new Error("repository access must not occur");
    },
  };
  assertFailure(
    await core.planCapabilityRemoval({
      reader,
      git,
      capability: "invented-capability",
    }),
    "CAPABILITY_REMOVAL_UNSUPPORTED",
  );
});

test("capability removal plan tolerates bounded application-owned reader errors", async () => {
  const base = await installedEntries("portfolio");

  for (const code of ["FILE_ENCODING_INVALID", "FILE_TOO_LARGE"]) {
    const result = await planFromEntries(base, {
      overrides: new Map([["README.md", { kind: "error", code }]]),
    });
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.deepEqual(result.value.actions, expectedActions());
  }
});

test("capability removal plan binds private controls and Git identity without disclosure", async () => {
  const base = await installedEntries("portfolio");
  const first = await planFromEntries(base);
  assert.equal(first.ok, true, JSON.stringify(first.issues));
  const repeated = await planFromEntries(base);
  assert.equal(repeated.ok, true, JSON.stringify(repeated.issues));
  assert.equal(repeated.value.planFingerprint, first.value.planFingerprint);

  const changedSettings = await installedEntries("portfolio", {
    bookingSettings: {
      ...settings,
      mode: "link",
    },
  });
  const second = await planFromEntries(changedSettings);
  assert.equal(second.ok, true, JSON.stringify(second.issues));

  const changedGit = await planFromEntries(base, {
    git: {
      ...git,
      identity: {
        ...git.identity,
        gitDirectory: "/generated/common/.git/worktrees/other",
      },
    },
  });
  assert.equal(changedGit.ok, true, JSON.stringify(changedGit.issues));

  assert.notEqual(
    first.value.planFingerprint,
    second.value.planFingerprint,
  );
  assert.notEqual(
    first.value.planFingerprint,
    changedGit.value.planFingerprint,
  );
  assert.deepEqual(
    { ...first.value, planFingerprint: "redacted" },
    { ...second.value, planFingerprint: "redacted" },
  );
  assert.doesNotMatch(
    JSON.stringify([first, repeated, second, changedGit]),
    /calendly\.com|refs\/heads|\/generated\//u,
  );
});

test("analytics removal planning refuses drift and binds private authority", async () => {
  for (const profile of ["portfolio", "site"]) {
    assertFailure(
      await planFromEntries(await baseFixtureEntries(profile), {
        capability: "analytics",
      }),
      "CAPABILITY_NOT_INSTALLED",
    );
  }

  const residual = await baseFixtureEntries("portfolio");
  residual.set(
    "apps/web/src/integrations/analytics/analytics-settings.ts",
    "private residual source\n",
  );
  assertFailure(
    await planFromEntries(residual, { capability: "analytics" }),
    "PROJECT_DRIFT_DETECTED",
  );

  const base = await installedEntries("portfolio", {
    bookingSettings: undefined,
    analytics: analyticsSettings,
  });
  const state = core.parseStateJson(base.get(".egeria/state.json"));
  assert.equal(state.ok, true);
  for (const [missing, expected] of [
    ["analytics-browser-specification", "PROJECT_INSPECTION_INVALID"],
    ["analytics-settings", "PROJECT_DRIFT_DETECTED"],
  ]) {
    const managedSurfaces = state.value.managedSurfaces.filter(({ identifier }) => identifier !== missing);
    assert.equal(managedSurfaces.length, state.value.managedSurfaces.length - 1);
    const incomplete = new Map(base);
    incomplete.set(".egeria/state.json", core.serializeStateJson({ ...state.value, managedSurfaces }));
    assertFailure(await planFromEntries(incomplete, { capability: "analytics" }), expected);
  }

  const inconsistentEjection = updateEjections(base, [
    "apps/web/content/en-CA/analytics.yaml",
  ]);
  const inconsistentState = core.parseStateJson(
    inconsistentEjection.get(".egeria/state.json"),
  );
  assert.equal(inconsistentState.ok, true);
  inconsistentEjection.set(
    ".egeria/state.json",
    core.serializeStateJson({ ...inconsistentState.value, ejections: [] }),
  );
  assertFailure(
    await planFromEntries(inconsistentEjection, { capability: "analytics" }),
    "PROJECT_EJECTION_INVALID",
  );

  for (const overrides of [
    new Map([
      [
        "apps/web/src/integrations/analytics/analytics-settings.ts",
        { kind: "file", content: "private managed drift\n" },
      ],
    ]),
    new Map([
      [
        "apps/web/app/layout.tsx",
        { kind: "file", content: "private shared composition\n" },
      ],
    ]),
    new Map([
      ["apps/web/content/en-CA/analytics.yaml", { kind: "missing" }],
    ]),
  ]) {
    assertFailure(
      await planFromEntries(base, { capability: "analytics", overrides }),
      "PROJECT_DRIFT_DETECTED",
    );
  }

  const changedSettings = structuredClone(analyticsSettings);
  delete changedSettings.providers.microsoftClarity;
  const changedEntries = await installedEntries("portfolio", {
    bookingSettings: undefined,
    analytics: changedSettings,
  });
  const first = await planFromEntries(base, { capability: "analytics" });
  const repeated = await planFromEntries(base, { capability: "analytics" });
  const changed = await planFromEntries(changedEntries, {
    capability: "analytics",
  });
  const changedGit = await planFromEntries(base, {
    capability: "analytics",
    git: {
      ...git,
      identity: {
        ...git.identity,
        gitDirectory: "/generated/common/.git/worktrees/other",
      },
    },
  });
  assert.equal(first.ok, true, JSON.stringify(first.issues));
  assert.equal(repeated.ok, true, JSON.stringify(repeated.issues));
  assert.equal(changed.ok, true, JSON.stringify(changed.issues));
  assert.equal(changedGit.ok, true, JSON.stringify(changedGit.issues));
  assert.equal(repeated.value.planFingerprint, first.value.planFingerprint);
  assert.notEqual(changed.value.planFingerprint, first.value.planFingerprint);
  assert.notEqual(changedGit.value.planFingerprint, first.value.planFingerprint);
  assert.deepEqual(
    { ...changed.value, planFingerprint: first.value.planFingerprint },
    first.value,
  );
  assert.doesNotMatch(
    JSON.stringify([first, repeated, changed, changedGit]),
    /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|G-TEST123456|G-PRIVATE654321|clarity123|search-console-verification-token|refs\/heads|\/generated\//u,
  );
});

test("capability removal approval changes when reference coverage requires additional review", async () => {
  const entries = await installedEntries("portfolio");
  const complete = await planFromEntries(entries);
  const repeated = await planFromEntries(entries);
  const incomplete = await planFromEntries(entries, { inventory: { truncated: true } });
  assert.equal(complete.ok, true, JSON.stringify(complete.issues));
  assert.equal(repeated.ok, true, JSON.stringify(repeated.issues));
  assert.equal(incomplete.ok, true, JSON.stringify(incomplete.issues));
  assert.deepEqual(repeated.value, complete.value);
  assert.notDeepEqual(incomplete.value.reviewRequirements, complete.value.reviewRequirements);
  assert.notEqual(incomplete.value.planFingerprint, complete.value.planFingerprint);
});


test("current cohort refuses managed drift and surviving references without mutation", async () => {
  for (const profile of ["portfolio", "site"]) for (const mode of ["managed-drift", "surviving-reference"]) {
    const entries = await installedEntries(profile, { profiles: createApplicationEnvironmentProfileRecipes() });
    if (mode === "managed-drift") entries.set("apps/web/package.json", "changed managed manifest\n");
    else entries.set("apps/web/src/custom-booking.ts", 'import { CalendlyBooking } from "./integrations/booking-calendly/calendly-booking";\n');
    const before = [...entries];
    const result = await planFromEntries(entries);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual([...entries], before);
  }
});

async function environmentContactEntries(profile = "portfolio", options = {}) {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const owner = await mkdtemp(join(tmpdir(), "egeria-contact-lifecycle-"));
  try {
    const destination = join(owner, "project");
    const checks = options.persistence ? core.persistenceGenerationVerificationChecks : profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    const generated = await core.generateProject({
      request: { profile, projectName: "contact-lifecycle", displayName: "Contact Lifecycle", ...(options.persistence ? { applicationPersistence: true } : {}), ...(options.analytics ? { analytics: options.analytics } : {}), ...(options.booking ? { bookingCalendly: { mode: options.booking } } : {}), ...(options.contact ? { contactFormWeb3Forms: true } : {}), ...(options.multilingual ? { multilingual: true } : {}) },
      destination, renderingContext: core.createApplicationEnvironmentRenderingContext(options.persistence === true, false, false, options.retainConsent, options.retainDeployment),
      verifier: {
        async prepareLockfile(root) {
          const version = profile === "portfolio" ? "portfolio-0.12.0" : profile === "site" ? "site-0.13.0" : "app-0.3.0";
          await writeFile(join(root, "pnpm-lock.yaml"), await readFile(resolve(packageRoot, `lockfiles/${options.persistence ? "web-recipe-app-0.2.7-persistence-next-16.5.2" : `web-recipe-${version}-next-16.5.2`}/${options.retainDeployment ? "pnpm-lock.standards-0.1.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml" : "pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml"}`)));
          return { ok: true, value: undefined };
        },
        async verifyInIsolatedCopy() { return { ok: true, value: { checks } }; },
      },
    });
    assert.equal(generated.ok, true, JSON.stringify(generated.issues));
    return await loadTextEntries(destination);
  } finally { await rm(owner, { recursive: true, force: true }); }
}

test("environment contact removal preserves shared ownership and refuses surviving references", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("site", { contact: true, multilingual: true });
  const plan = files => core.planCapabilityRemoval({ reader: createSnapshotReader(files).reader, git, capability: "contact-form-web3forms", renderingContext, inspectRepositoryInventory: async () => inventoryFromEntries(files) });
  const accepted = await plan(entries);
  assert.equal(accepted.ok, true, JSON.stringify(accepted.issues));
  assert.deepEqual(accepted.value.capability, { identifier: "contact-form-web3forms", version: "0.2.0" });
  assert.ok(accepted.value.desiredCapabilities.includes("multilingual"));
  for (const path of ["apps/web/.env.example", "apps/web/next.config.ts", "apps/web/scripts/check-application-environment.mjs", "apps/web/src/configuration/public-build.ts", "apps/web/src/configuration/document-metadata.ts", "apps/web/app/layout.tsx"]) {
    const changed = new Map(entries); changed.set(path, changed.get(path) + "\n# user-owned sentinel\n");
    assert.equal((await plan(changed)).ok, false, path);
  }
  const referenced = new Map(entries);
  referenced.set("apps/web/src/contact-consumer.ts", 'import { readContactSettings } from "./integrations/contact-form-web3forms/contact-settings";\n');
  assertFailure(await plan(referenced), "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
});

test("current multilingual removal preserves selected neighbors and refuses surviving locale references", async () => {
  const entries = await environmentContactEntries("site", { contact: true, booking: "popup", multilingual: true });
  const plan = files => core.planCapabilityRemoval({
    reader: createSnapshotReader(files).reader, git, capability: "multilingual",
    inspectRepositoryInventory: async () => inventoryFromEntries(files),
  });
  const accepted = await plan(entries);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.ok(!accepted.value.desiredCapabilities.includes("multilingual"));
  assert.deepEqual(accepted.value.capability, { identifier: "multilingual", version: "0.1.1" });
  assert.ok(accepted.value.actions.some(({ kind, path }) => kind === "delete-file" && path === "docs/multilingual.md"));
  for (const identifier of ["booking-calendly", "contact-form-web3forms", "site-routing"]) assert.ok(accepted.value.desiredCapabilities.includes(identifier));
  const referenced = new Map(entries);
  referenced.set("apps/web/src/locale-consumer.ts", 'import { defaultLocale } from "./i18n/locale";\n');
  assertFailure(await plan(referenced), "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
});

test("environment contact removal refuses forged contexts and unsupported operations before reading", async () => {
  let reads = 0;
  const reader = { async readText() { reads += 1; return { kind: "missing" }; } };
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  for (const override of [{ renderingContext: {} }, { capability: "background-job-delivery" }]) {
    assertFailure(await core.planCapabilityRemoval({ reader, git, capability: "contact-form-web3forms", renderingContext, ...override }), "CAPABILITY_REMOVAL_UNSUPPORTED");
  }
  assert.equal(reads, 0);
});


test("environment booking removal preserves contact and refuses shared drift or surviving references", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("site", { booking: "popup", contact: true, multilingual: true });
  const plan = files => core.planCapabilityRemoval({ reader: createSnapshotReader(files).reader, git, capability: "booking-calendly", renderingContext, inspectRepositoryInventory: async () => inventoryFromEntries(files) });
  const accepted = await plan(entries);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.value.capability, { identifier: "booking-calendly", version: "0.2.0" });
  assert.ok(accepted.value.desiredCapabilities.includes("contact-form-web3forms"));
  assert.ok(accepted.value.desiredCapabilities.includes("multilingual"));
  for (const path of ["apps/web/.env.example", "apps/web/next.config.ts", "apps/web/scripts/check-application-environment.mjs", "apps/web/app/[locale]/[[...segments]]/page.tsx", "apps/web/src/integrations/booking/localized-booking.tsx"]) {
    const changed = new Map(entries); changed.set(path, changed.get(path) + "\n// owned modification\n");
    assert.equal((await plan(changed)).ok, false, path);
  }
  const referenced = new Map(entries);
  referenced.set("apps/web/src/booking-consumer.ts", 'import { bookingCalendlySettings } from "./integrations/booking-calendly/booking-settings";\n');
  assertFailure(await plan(referenced), "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
});

const environmentAnalyticsSelection = {
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
};

test("environment analytics removal preserves neighbors and refuses surviving references or managed drift", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("site", { analytics: environmentAnalyticsSelection, booking: "popup", contact: true, multilingual: true });
  const plan = files => core.planCapabilityRemoval({ reader: createSnapshotReader(files).reader, git, capability: "analytics", renderingContext, inspectRepositoryInventory: async () => inventoryFromEntries(files) });
  const accepted = await plan(entries);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.value.capability, { identifier: "analytics", version: "0.2.0" });
  for (const neighbor of ["booking-calendly", "contact-form-web3forms", "multilingual"]) assert.ok(accepted.value.desiredCapabilities.includes(neighbor));
  for (const path of ["apps/web/.env.example", "apps/web/next.config.ts", "apps/web/scripts/check-application-environment.mjs", "apps/web/src/integrations/analytics/analytics-runtime.ts"]) {
    const changed = new Map(entries); changed.set(path, changed.get(path) + "\n// owned modification\n");
    assert.equal((await plan(changed)).ok, false, path);
  }
  const referenced = new Map(entries);
  referenced.set("apps/web/src/analytics-consumer.ts", 'import { analyticsSettings } from "./integrations/analytics/analytics-settings";\n');
  assertFailure(await plan(referenced), "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
});


const consentRuntimePath = "apps/web/src/integrations/analytics/analytics-runtime.ts";

test("intact retained and current consent are removable while actual managed drift still refuses", async () => {
  const consentBrowserSpecification = "apps/web/tests/e2e/analytics-consent.spec.ts";
  for (const retainDeployment of [false, true]) {
    const generated = await environmentContactEntries("site", { analytics: environmentAnalyticsSelection, multilingual: true, retainDeployment });
    for (const view of ["preSession", "session", "withdrawal", "authoredNotices", "cookieJarAssertions"]) {
      const entries = view === "cookieJarAssertions" ? generated : await withRetainedConsentView(generated, view);
      assertInstalledConsent(entries, await readConsentView(view));
      const fingerprint = JSON.parse(entries.get(".egeria/state.json")).managedSurfaces.find(({ path }) => path === consentRuntimePath).fingerprint;
      const archive = await readFile(resolve(packageRoot, "templates/analytics/application-environments", consentRuntimePath));
      assert.equal(fingerprint === core.fingerprintFileContent(archive), view === "preSession");
      const plan = await planFromEntries(entries, { capability: "analytics" });
      assert.equal(plan.ok, true, JSON.stringify(plan));
      assert.ok(plan.value.actions.some(action => action.path === consentRuntimePath && action.kind === "delete-file"));
      assert.equal(plan.value.actions.some(action => action.path === "apps/web/src/configuration/public-build.ts" && action.kind === "replace-file"), !retainDeployment);
      assert.ok(plan.value.actions.some(action => action.path === consentComponentSpecification && action.kind === "delete-file"));
      assert.ok(plan.value.actions.some(action => action.path === consentBrowserSpecification && action.kind === "delete-file"));
      for (const path of [consentRuntimePath, consentComponentSpecification, consentBrowserSpecification]) {
        const modified = new Map(entries);
        modified.set(path, entries.get(path) + "\n// Drift.\n");
        assertFailure(await planFromEntries(modified, { capability: "analytics" }), "PROJECT_DRIFT_DETECTED");
      }
    }
  }
});

test("environment persistence neighbor removal binds actual source context and preserves the optional tuple", async () => {
  const entries = await environmentContactEntries("app", { persistence: true, analytics: environmentAnalyticsSelection, booking: "link", contact: true, multilingual: true });
  for (const capability of ["analytics", "booking-calendly", "contact-form-web3forms"]) {
    const result = await core.planCapabilityRemoval({ reader: createSnapshotReader(entries).reader, git, capability, renderingContext: core.createApplicationEnvironmentRenderingContext(), inspectRepositoryInventory: async () => inventoryFromEntries(entries) });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.value.desiredCapabilities.includes("application-persistence"));
    for (const path of ["apps/web/wrangler.jsonc", "apps/web/src/configuration/application-database.ts", "apps/web/tests/bindings/application-persistence.test.ts"]) assert.equal(result.value.actions.some(action => action.path === path), false, path);
  }
});
