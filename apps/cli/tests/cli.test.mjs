import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import nodeTest from "node:test";
import { generatedFixtureContracts } from "../../../scripts/verify-generated-skeletons.mjs";
import { bookingBrowserSpecificationPath, contactBrowserSpecificationPath, readArchivedGeneratedFixture, withPriorContactBrowserSpecification } from "../../../tests/helpers/installed-fixture-ancestor.mjs";
import { createGenerationRenderingContext, withCurrentDependencyPolicy } from "../../../packages/builder-core/dist/catalog/verified-package-versions.js";
import { fingerprintJsonValue } from "../../../packages/builder-core/dist/ownership/fingerprint.js";
import { createRecipeLockfileUrl, resolveRecipeLockfileVersion } from "../../../packages/builder-core/dist/generation/recipe-lockfiles.js";
const selectedCliTestScope = process.env.EGERIA_CLI_TEST_SCOPE;
let registeredCaseCount = 0;

function testForScope(scope, name, ...testArguments) {
  if (selectedCliTestScope !== undefined && selectedCliTestScope !== scope) return;
  registeredCaseCount += 1;
  return nodeTest(name, ...testArguments);
}

function testForAnalyticsScope(qualityScope, name, ...testArguments) {
  return testForScope(selectedCliTestScope === "analytics" ? "analytics" : qualityScope, name, ...testArguments);
}

const test = testForScope.bind(undefined, "contracts");

const lifecycleCohorts = [
  {
    label: "current", generation: "current", profiles: createGenerationRenderingContext().profiles,
    portfolio: "0.12.0", site: "0.13.0", app: "0.3.0",
    appLock: "app-0.3.0-next-16.5.2",
    portfolioFoundationLock: "portfolio-0.11.7-foundation-next-16.5.2",
    siteFoundationLock: "app-0.2.7-next-16.5.2",
  },
];


const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const cliArguments = await import(
  pathToFileURL(resolve(packageRoot, "dist/arguments.js"))
);
const cli = await import(pathToFileURL(resolve(packageRoot, "dist/run-cli.js")));
const core = await import(
  pathToFileURL(resolve(repositoryRoot, "packages/builder-core/dist/index.js"))
);

test("CLI test scopes partition the original certification test names", async () => {
  const registrar = `
    import { registerHooks } from "node:module";
    const target = process.argv[1];
    const registry = "data:text/javascript,export default name => globalThis.registeredNames.push(name)";
    globalThis.registeredNames = [];
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === "node:test" && context.parentURL === target) {
          return { url: registry, shortCircuit: true };
        }
        return next(specifier, context);
      },
    });
    try {
      await import(target);
      console.log(JSON.stringify(globalThis.registeredNames));
    } finally {
      hooks.deregister();
    }
  `;
  const registrationEnvironment = { ...process.env };
  delete registrationEnvironment.EGERIA_CLI_TEST_SCOPE;

  const namesFor = (scope) => new Promise((resolveNames, reject) => {
    const env = scope === undefined ? registrationEnvironment
      : { ...registrationEnvironment, EGERIA_CLI_TEST_SCOPE: scope };
    execFile(
      process.execPath,
      ["--input-type=module", "--eval", registrar, import.meta.url],
      { cwd: repositoryRoot, env, encoding: "utf8", timeout: 20000 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolveNames(JSON.parse(stdout));
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });

  const scopes = ["contracts", "analytics", "contact", "booking-and-multilingual", "app-transitions", "foundation-optionals"];
  const [allNames, ...scopeNames] = await Promise.all([namesFor(), ...scopes.map(namesFor)]);
  assert.ok(allNames.includes(
    "the compiled CLI preserves analytics and multilingual across both install orders and analytics re-addition",
  ));
  assert.ok(allNames.includes(
    "the compiled CLI preserves multilingual through both capability install orders and re-addition",
  ));
  assert.ok(scopeNames.every((names) => names.length > 0));
  assert.ok(scopeNames[scopes.indexOf("booking-and-multilingual")].includes(
    "compiled booking lifecycle preserves prior specifications through removal and neighboring changes",
  ));
  assert.deepEqual(scopeNames.flat().toSorted(), allNames.toSorted());
  assert.equal(new Set(allNames).size, allNames.length);
  const [publicAnalytics, appAnalytics] = await Promise.all([
    namesFor("analytics-public-profiles"), namesFor("analytics-app-and-install-order"),
  ]);
  assert.deepEqual(publicAnalytics.toSorted(), [
    "compiled environment analytics and neighbor lifecycle on portfolio preserves exact neighbors and re-adds",
    "compiled environment analytics and neighbor lifecycle on site preserves exact neighbors and re-adds",
  ]);
  assert.deepEqual(appAnalytics.toSorted(), [
    "compiled environment analytics and neighbor lifecycle on app preserves exact neighbors and re-adds",
    "the compiled CLI preserves analytics and multilingual across both install orders and analytics re-addition",
  ]);
  assert.deepEqual([...publicAnalytics, ...appAnalytics].toSorted(), scopeNames[scopes.indexOf("analytics")].toSorted());
  await assert.rejects(namesFor("unknown"), /CLI test scope selected no tests/u);
});

test("default application environment CLI accepts selection-only configuration", () => {
  const result = cliArguments.parseCliArguments([
    "create", "--profile", "site", "--name", "selected-site",
    "--display-name", "Selected Site", "--directory", "/tmp/selected-site",
    "--contact-form-web3forms", "--booking-calendly", "--calendly-mode", "popup",
    "--cloudflare-web-analytics", "--multilingual",
  ]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.bookingCalendly, { mode: "popup" });
  assert.deepEqual(result.value.analytics.providers, { cloudflareWebAnalytics: true });
  assert.equal(result.value.contactFormWeb3Forms, true);
});

test("default application environment CLI rejects literal destinations before adapter access", async () => {
  let verifierCalls = 0;
  const runner = cli.createCliRunner({ createVerifier() { verifierCalls += 1; throw new Error("unexpected adapter access"); } });
  const errors = [];
  const status = await runner([
    "create", "--profile", "site", "--name", "selected-site",
    "--display-name", "Selected Site", "--directory", "/tmp/selected-site",
    "--cloudflare-web-analytics-token", "0123456789abcdef0123456789abcdef",
  ], { write() { assert.fail("unexpected success output"); }, writeError(value) { errors.push(JSON.parse(value)); } });
  assert.equal(status, 2);
  assert.equal(verifierCalls, 0);
  assert.deepEqual(errors, [{ ok: false, code: "CLI_ARGUMENT_INVALID" }]);
});

test("default application environment CLI exposes diagnostics and current lifecycle commands coherently", () => {
  for (const arguments_ of [
    ["diff", "--directory", "/tmp/current-project"],
    ["plan-add", "--directory", "/tmp/current-project", "--capability", "multilingual"],
    ["plan-remove", "--directory", "/tmp/current-project", "--capability", "multilingual"],
    ["plan-profile-transition", "--directory", "/tmp/current-project", "--to-profile", "app"],
  ]) {
    const parsed = cliArguments.parseCliArguments(arguments_);
    assert.equal(parsed.ok, true, JSON.stringify({ arguments_, parsed }));
    assert.equal(parsed.value.kind, arguments_[0]);
  }
});
const {
  appTransitionVisualProject,
  appTransitionVisualBookingSettings,
  appTransitionVisualAnalyticsSettings,
} = await import(pathToFileURL(resolve(
  repositoryRoot,
  "packages/builder-core/dist/lifecycle/app-profile-transition.js",
)));
const { createBuilderStateSurfaces } = await import(
  pathToFileURL(
    resolve(
      repositoryRoot,
      "packages/builder-core/dist/generation/builder-state-surfaces.js",
    ),
  )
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
const planSettings = { mode: "popup" };
const analyticsSettings = {
  consent: { policy: "explicit-opt-in" },
  providers: {
    cloudflareWebAnalytics: true,
    googleAnalytics4: true,
    microsoftClarity: { audience: "not-directed-to-minors" },
  },
  operationalIntegrations: {
    googleSearchConsole: true,
    lookerStudio: { connector: "google-analytics-4" },
  },
};

function analyticsSelectionArguments() {
  return [
    "--cloudflare-web-analytics", "--google-analytics-4", "--microsoft-clarity",
    "--microsoft-clarity-audience", "not-directed-to-minors",
    "--google-search-console", "--looker-studio",
  ];
}

function cleanGitInspection(overrides = {}) {
  return {
    ok: true,
    identity: {
      root: "/private/generated-worktree",
      revision: "abcdef0123456789abcdef0123456789abcdef01",
      attachedRef: "refs/heads/transactional-change",
      gitDirectory:
        "/private/generated-common/.git/worktrees/transactional-change",
      commonDirectory: "/private/generated-common/.git",
      ...overrides,
    },
  };
}

function expectedPlanActions(usesPublicBuild = false) {
  return [
    { kind: "replace-project-configuration", path: ".egeria/project.yaml", ownership: "managed", owner: "builder-kernel" },
    { kind: "replace-file", path: ".github/workflows/deploy.yml", ownership: "managed", owner: "deployment-cloudflare" },
    { kind: "replace-file", path: ".github/workflows/quality.yml", ownership: "managed", owner: "standards" },
    { kind: "replace-file", path: "apps/web/.env.example", ownership: "application-owned", owner: "builder-kernel" },
    { kind: "replace-file", path: "apps/web/app/page.tsx", ownership: "application-owned", owner: "builder-kernel" },
    { kind: "create-file", path: "apps/web/content/en-CA/booking-calendly.yaml", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/content/fr-CA/booking-calendly.yaml", ownership: "application-owned", owner: "booking-calendly" },
    ...(usesPublicBuild ? [
      { kind: "replace-file", path: "apps/web/src/configuration/public-build.ts", ownership: "managed", owner: "deployment-cloudflare" },
    ] : [
      { kind: "replace-file", path: "apps/web/next.config.ts", ownership: "managed", owner: "deployment-cloudflare" },
      { kind: "replace-file", path: "apps/web/scripts/check-application-environment.mjs", ownership: "managed", owner: "deployment-cloudflare" },
    ]),
    { kind: "create-file", path: "apps/web/src/integrations/booking-calendly/booking-content.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/src/integrations/booking-calendly/booking-settings.ts", ownership: "managed", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/src/integrations/booking-calendly/calendly-booking.tsx", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/tests/component/booking-availability.test.tsx", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/tests/e2e/calendly-booking.spec.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "apps/web/tests/unit/booking-configuration.test.ts", ownership: "application-owned", owner: "booking-calendly" },
    { kind: "create-file", path: "docs/booking-calendly.md", ownership: "application-owned", owner: "booking-calendly" },
  ];
}

function expectedAdditionPlan(profile, revision, planFingerprint, mode = "popup", usesPublicBuild = false) {
  const currentCapabilities = [
    "content-files",
    "deployment-cloudflare",
    "observability",
    "section-composition",
    ...(profile === "site" ? ["site-routing"] : []),
    "standards",
  ].sort();

  return {
    operation: "add-capability",
    status: "approval-required",
    planFingerprint,
    baseRevision: revision,
    profile,
    capability: {
      identifier: "booking-calendly",
      version: "0.2.0",
    },
    settings: { mode },
    currentCapabilities,
    desiredCapabilities: ["booking-calendly", ...currentCapabilities].sort(),
    actions: expectedPlanActions(usesPublicBuild),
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

const manualRemovalReviewRequirements = Object.freeze([
  Object.freeze({
    code: "review-surviving-references-to-removed-surfaces",
    scope: "repository",
  }),
]);

const generatedRemovalReviewRequirements = Object.freeze([
  ...manualRemovalReviewRequirements,
  Object.freeze({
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
      Object.freeze({ code: "CAPABILITY_REMOVAL_HEURISTIC_REFERENCE_POSSIBLE", path: "docs/environments.md" }),
      Object.freeze({
        code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
        path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
      }),
      Object.freeze({
        code: "CAPABILITY_REMOVAL_REFERENCE_COVERAGE_INCOMPLETE",
        path: "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
      }),
    ]),
  }),
]);

function expectedRemovalPlan(
  profile,
  revision,
  planFingerprint,
  reviewRequirements = generatedRemovalReviewRequirements,
  usesPublicBuild = false,
) {
  const desiredCapabilities = [
    "content-files",
    "deployment-cloudflare",
    "observability",
    "section-composition",
    ...(profile === "site" ? ["site-routing"] : []),
    "standards",
  ].sort();

  return {
    operation: "remove-capability",
    status: "approval-required",
    planFingerprint,
    baseRevision: revision,
    profile,
    capability: {
      identifier: "booking-calendly",
      version: "0.2.0",
    },
    currentCapabilities: ["booking-calendly", ...desiredCapabilities].sort(),
    desiredCapabilities,
    actions: expectedPlanActions(usesPublicBuild).map(action => action.kind === "create-file" ? { ...action, kind: "delete-file" } : action),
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

function assertSuccess(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function createFakeVerifier() {
  return {
    // Copy an already reviewed lockfile; no install or generated runtime runs here.
    prepareLockfile: core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }).prepareLockfile,
    async verifyInIsolatedCopy(root) {
      const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
      const selected = project.selectedCapabilities;
      return { ok: true, value: { checks: selected.includes("application-persistence")
        ? core.persistenceGenerationVerificationChecks
        : selected.includes("app-foundation") ? core.appGenerationVerificationChecks : generatedChecks } };
    },
  };
}

function captureOutput() {
  const standard = [];
  const error = [];

  return {
    output: {
      write(value) {
        standard.push(value);
      },
      writeError(value) {
        error.push(value);
      },
    },
    standard,
    error,
  };
}

function planAddArguments(directory, selectedSettings = planSettings) {
  return [
    "plan-add",
    "--directory",
    directory,
    "--capability",
    "booking-calendly",
    "--calendly-mode",
    selectedSettings.mode,
  ];
}

function planRemoveArguments(directory) {
  return [
    "plan-remove",
    "--directory",
    directory,
    "--capability",
    "booking-calendly",
  ];
}

function planMultilingualAddArguments(directory) {
  return [
    "plan-add",
    "--directory",
    directory,
    "--capability",
    "multilingual",
  ];
}

function planMultilingualRemoveArguments(directory) {
  return [
    "plan-remove",
    "--directory",
    directory,
    "--capability",
    "multilingual",
  ];
}

function planAnalyticsAddArguments(directory) {
  return [
    "plan-add",
    "--directory",
    directory,
    "--capability",
    "analytics",
    ...analyticsSelectionArguments(),
  ];
}

function planAnalyticsRemoveArguments(directory) {
  return [
    "plan-remove",
    "--directory",
    directory,
    "--capability",
    "analytics",
  ];
}

function planProfileTransitionArguments(directory, toProfile = "site") {
  return [
    "plan-profile-transition",
    "--directory",
    directory,
    "--to-profile",
    toProfile,
  ];
}

function applyAddArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
  selectedSettings = planSettings,
) {
  return [
    "apply-add",
    "--directory",
    directory,
    "--capability",
    "booking-calendly",
    "--calendly-mode",
    selectedSettings.mode,
    "--approved-plan",
    approvedPlan,
  ];
}

function applyRemoveArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
) {
  return [
    "apply-remove",
    "--directory",
    directory,
    "--capability",
    "booking-calendly",
    "--approved-plan",
    approvedPlan,
  ];
}

function applyMultilingualAddArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
) {
  return [
    "apply-add",
    "--directory",
    directory,
    "--capability",
    "multilingual",
    "--approved-plan",
    approvedPlan,
  ];
}

function applyAnalyticsAddArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
) {
  return [
    "apply-add",
    "--directory",
    directory,
    "--capability",
    "analytics",
    ...analyticsSelectionArguments(),
    "--approved-plan",
    approvedPlan,
  ];
}

function applyAnalyticsRemoveArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
) {
  return [
    "apply-remove",
    "--directory",
    directory,
    "--capability",
    "analytics",
    "--approved-plan",
    approvedPlan,
  ];
}

function applyMultilingualRemoveArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
) {
  return [
    "apply-remove",
    "--directory",
    directory,
    "--capability",
    "multilingual",
    "--approved-plan",
    approvedPlan,
  ];
}

function applyProfileTransitionArguments(
  directory,
  approvedPlan = `sha256:${"a".repeat(64)}`,
  toProfile = "site",
) {
  return [
    "apply-profile-transition",
    "--directory",
    directory,
    "--to-profile",
    toProfile,
    "--approved-plan",
    approvedPlan,
  ];
}

async function listTree(root, { omitGitMetadata = false } = {}) {
  const snapshot = [];

  async function visit(directory, relativeDirectory) {
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries.sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if (omitGitMetadata && relativePath === ".git") continue;
      const absolutePath = join(directory, entry.name);

      if (entry.isDirectory()) {
        snapshot.push({ kind: "directory", path: relativePath });
        await visit(absolutePath, relativePath);
      } else {
        const stats = await lstat(absolutePath);
        assert.equal(stats.isFile(), true, relativePath);
        snapshot.push({
          kind: "file",
          path: relativePath,
          content: (await readFile(absolutePath)).toString("base64"),
        });
      }
    }
  }

  await visit(root, "");
  return snapshot;
}

async function listCalendlyReferencePaths(root, relativeDirectory = "") {
  const matches = [];
  const directory = join(root, relativeDirectory);
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const relativePath = join(relativeDirectory, entry.name);
    if (relativePath === ".git" || entry.name === "node_modules") continue;
    if (entry.isDirectory()) {
      matches.push(...(await listCalendlyReferencePaths(root, relativePath)));
      continue;
    }
    if (!entry.isFile()) continue;

    const source = await readFile(join(root, relativePath));
    if (source.includes(0)) continue;
    if (/booking-calendly|calendly/iu.test(source.toString("utf8"))) {
      matches.push(relativePath.split(sep).join("/"));
    }
  }

  return matches.toSorted();
}

async function executeNode(arguments_, environment = {}) {
  return new Promise((resolveResult) => {
    execFile(
      process.execPath,
      arguments_,
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          ...environment,
        },
      },
      (error, stdout, stderr) => {
        resolveResult({
          exitCode: error === null ? 0 : error.code,
          stdout,
          stderr,
        });
      },
    );
  });
}

async function withFailingPnpm(run) {
  const owner = await mkdtemp(join(tmpdir(), "egeria-failing-pnpm-"));
  const executable = join(owner, "pnpm");
  try {
    await writeFile(executable, "#!/bin/sh\nexit 1\n");
    await chmod(executable, 0o700);
    await run(`${owner}${delimiter}${process.env.PATH}`);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
}

async function withSuccessfulPnpm(run) {
  const owner = await mkdtemp(join(tmpdir(), "egeria-successful-pnpm-"));
  const executable = join(owner, "pnpm");
  try {
    await writeFile(
      executable,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  printf "11.28.1\\n"\nfi\nexit 0\n',
    );
    await chmod(executable, 0o700);
    await run(`${owner}${delimiter}${process.env.PATH}`);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
}

async function withGeneratedFixture(run, profile = "portfolio") {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-test-"));
  const destination = join(owner, `acme-${profile}`);

  try {
    assertSuccess(
      await core.generateProject({
        request: {
          profile,
          projectName: `acme-${profile}`,
          displayName: "Acme Portfolio",
        },
        destination,
        verifier: { ...createFakeVerifier(), prepareLockfile: core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }).prepareLockfile },
      }),
    );
    await run(destination);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
}

async function withGeneratedCalendlyFixture(profile, run) {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-remove-test-"));
  const destination = join(owner, `acme-${profile}`);

  try {
    assertSuccess(
      await core.generateProject({
        request: {
          profile,
          projectName: `acme-${profile}`,
          displayName: `Acme ${profile}`,
          bookingCalendly: planSettings,
        },
        destination,
        verifier: createFakeVerifier(),
      }),
    );
    await run(destination);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
}

function appCreateArguments(directory, allOptionals = false) {
  return [
    "create",
    "--profile", "app",
    "--name", "sample-app",
    "--display-name", "Sample App",
    "--directory", directory,
    ...(allOptionals ? [
      "--booking-calendly",
      "--calendly-mode", planSettings.mode,
      "--multilingual",
      ...analyticsSelectionArguments(),
    ] : []),
  ];
}

function persistenceRemovalArguments(directory, inputPath, approval) {
  return [
    approval === undefined ? "plan-remove" : "apply-remove",
    "--directory", directory,
    "--capability", "application-persistence",
    "--persistence-removal", inputPath,
    ...(approval === undefined ? [] : [
      "--persistence-human-review", approval.humanReviewPath,
      "--approved-plan", approval.planFingerprint,
    ]),
  ];
}

test("application persistence arguments select only explicit create and capability operations", () => {
  const directory = "/private/tmp/persistence-app";
  const create = assertSuccess(cliArguments.parseCliArguments([
    ...appCreateArguments(directory), "--application-persistence",
  ]));
  assert.equal(create.applicationPersistence, true);
  assert.equal(create.multilingual, undefined);
  assert.equal(assertSuccess(cliArguments.parseCliArguments(
    appCreateArguments(directory),
  )).applicationPersistence, undefined);
  for (const kind of ["plan-add", "apply-add"]) {
    const fingerprint = `sha256:${"a".repeat(64)}`;
    assert.deepEqual(assertSuccess(cliArguments.parseCliArguments([
      kind, "--directory", directory, "--capability", "application-persistence",
      ...(kind === "apply-add" ? ["--approved-plan", fingerprint] : []),
    ])), {
      kind, directory, capability: "application-persistence",
      ...(kind === "apply-add" ? { approvedPlanFingerprint: fingerprint } : {}),
    });
  }
  const inputPath = "/private/tmp/removal.json";
  const humanReviewPath = "/private/tmp/review.json";
  const planFingerprint = `sha256:${"b".repeat(64)}`;
  assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(
    persistenceRemovalArguments(directory, inputPath),
  )), {
    kind: "plan-remove", directory, capability: "application-persistence",
    persistenceRemovalPath: inputPath,
  });
  assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(
    persistenceRemovalArguments(directory, inputPath, { humanReviewPath, planFingerprint }),
  )), {
    kind: "apply-remove", directory, capability: "application-persistence",
    persistenceRemovalPath: inputPath, persistenceRemovalHumanReviewPath: humanReviewPath,
    approvedPlanFingerprint: planFingerprint,
  });
});

test("transactional email selects generation and reviewed lifecycle without accepting credential arguments", () => {
  const directory = "/private/tmp/email-example";
  const created = assertSuccess(cliArguments.parseCliArguments([...appCreateArguments(directory), "--transactional-email-resend"]));
  assert.equal(created.transactionalEmailResend, true);
  assert.equal(created.applicationPersistence, undefined);
  const fingerprint = `sha256:${"a".repeat(64)}`;
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    const arguments_ = [kind, "--directory", directory, "--capability", "transactional-email-resend", ...(kind.startsWith("apply") ? ["--approved-plan", fingerprint] : [])];
    const parsed = assertSuccess(cliArguments.parseCliArguments(arguments_));
    assert.equal(parsed.capability, "transactional-email-resend");
    assert.equal(parsed.kind, kind);
    for (const privateOption of ["--resend-api-key", "--email-from", "--persistence-removal"]) {
      assert.equal(cliArguments.parseCliArguments([...arguments_, privateOption, "private-value"]).ok, false);
    }
  }
  assert.equal(cliArguments.parseCliArguments([...appCreateArguments(directory), "--transactional-email-resend=false"]).ok, false);
});

test("application persistence rejects malformed selection and cross-capability review flags before builder calls", async () => {
  const forbidden = () => assert.fail("invalid arguments invoked builder dependency");
  const runner = cli.createCliRunner({
    createVerifier: forbidden, createReader: forbidden, inspectGitWorktree: forbidden,
    applyCapabilityAddition: forbidden, applyCapabilityRemoval: forbidden,
  });
  const directory = "/private/tmp/persistence-app";
  const create = appCreateArguments(directory);
  const plan = persistenceRemovalArguments(directory, "/private/removal.json");
  const apply = persistenceRemovalArguments(directory, "/private/removal.json", {
    humanReviewPath: "/private/review.json", planFingerprint: `sha256:${"b".repeat(64)}`,
  });
  const cases = [
    [...create, "--application-persistence", "--application-persistence"],
    [...create, "--application-persistence=false"],
    [...create, "--application-persistence", "true"],
    [...create, "--persistence-removal", "/private/removal.json"],
    plan.slice(0, -2), [...plan, "--persistence-human-review", "/private/review.json"],
    [...plan, "--persistence-removal", "/private/other.json"],
    [...plan, "--approved-plan", `sha256:${"b".repeat(64)}`],
    [...plan, "--local-artifact-digests", "/private/digests.json"],
    [...plan, "--persistence-removal-report", "/private/report.json"],
    apply.filter((value, index) => index !== 7 && index !== 8),
    apply.slice(0, -2),
    ...["", "bad\0path"].map((path) => persistenceRemovalArguments(directory, path)),
    ...["analytics", "booking-calendly", "multilingual"].flatMap((capability) => [
      plan.map((value) => value === "application-persistence" ? capability : value),
      apply.map((value) => value === "application-persistence" ? capability : value),
    ]),
    ...["plan-add", "apply-add"].flatMap((kind) => {
      const base = [kind, "--directory", directory, "--capability", "application-persistence",
        ...(kind === "apply-add" ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])];
      return [
        [...base, "--google-analytics-id", "G-ABCDEF1234"],
        [...base, "--calendly-url", "https://calendly.com/private-sentinel/intro", "--calendly-mode", "popup"],
        [...base, "--persistence-removal", "/private/removal.json"],
      ];
    }),
  ];
  for (const arguments_ of cases) {
    const captured = captureOutput();
    assert.equal(await runner(arguments_, captured.output), 2, JSON.stringify(arguments_));
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })]);
  }
});

function localPersistenceRemovalInput() {
  return {
    databases: [
      { environment: "local", databaseId: "local-application" },
      { environment: "staging", databaseId: "staging-application" },
      { environment: "production", databaseId: "production-application" },
    ],
    policy: {
      exportNotBefore: "2026-09-14T00:00:00Z",
      retainUntil: "2026-10-14T00:00:00Z",
      recoveryRequirements: [
        { environment: "local", scope: "local" },
        { environment: "staging", scope: "deployed" },
        { environment: "production", scope: "deployed" },
      ],
      writeConsistency: "writes-paused",
    },
  };
}

test("application persistence creation reaches installed state through the generation boundary", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-persistence-create-"));
  try {
    const destination = join(owner, "application");
    let verificationCalls = 0;
    const runner = cli.createCliRunner({
      createVerifier: () => ({
        ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
        async verifyInIsolatedCopy(root) {
          verificationCalls += 1;
          const manifest = JSON.parse(await readFile(join(root, "apps/web/package.json"), "utf8"));
          assert.equal(manifest.dependencies["drizzle-orm"], "0.45.2");
          assert.equal(manifest.devDependencies["drizzle-kit"], "0.31.10");
          await assert.rejects(readFile(join(root, ".egeria/state.json")), { code: "ENOENT" });
          return { ok: true, value: { checks: core.persistenceGenerationVerificationChecks } };
        },
      }),
    });
    const captured = captureOutput();
    assert.equal(await runner([
      ...appCreateArguments(destination), "--application-persistence",
    ], captured.output), 0, captured.error.join("\n"));
    assert.equal(verificationCalls, 1);
    assert.deepEqual(captured.error, []);
    assert.equal(captured.standard.length, 1);
    const project = assertSuccess(core.parseProjectYaml(await readFile(join(destination, ".egeria/project.yaml"), "utf8")));
    const state = assertSuccess(core.parseStateJson(await readFile(join(destination, ".egeria/state.json"), "utf8")));
    assert.equal(project.selectedCapabilities.includes("application-persistence"), true);
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence")?.version, "0.2.0");
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version, "0.12.0");
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare")?.version, "0.14.1");
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("environment persistence creation reaches installed state through the generation boundary", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-persistence-create-"));
  try {
    const destination = join(owner, "application");
    let verificationCalls = 0;
    const runner = cli.createCliRunner({
      createVerifier: () => ({
        ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
        async verifyInIsolatedCopy(root) {
          verificationCalls += 1;
          const manifest = JSON.parse(await readFile(join(root, "apps/web/package.json"), "utf8"));
          assert.equal(manifest.dependencies["drizzle-orm"], "0.45.2");
          assert.equal(manifest.devDependencies["drizzle-kit"], "0.31.10");
          await assert.rejects(readFile(join(root, ".egeria/state.json")), { code: "ENOENT" });
          return { ok: true, value: { checks: core.persistenceGenerationVerificationChecks } };
        },
      }),
    });
    const captured = captureOutput();
    assert.equal(await runner([
      ...appCreateArguments(destination), "--application-persistence",
    ], captured.output), 0, captured.error.join("\n"));
    assert.equal(verificationCalls, 1);
    assert.deepEqual(captured.error, []);
    assert.equal(captured.standard.length, 1);
    const project = assertSuccess(core.parseProjectYaml(await readFile(join(destination, ".egeria/project.yaml"), "utf8")));
    const state = assertSuccess(core.parseStateJson(await readFile(join(destination, ".egeria/state.json"), "utf8")));
    assert.equal(project.selectedCapabilities.includes("application-persistence"), true);
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence")?.version, "0.2.0");
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version, "0.12.0");
    assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare")?.version, "0.14.1");
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("application persistence removal validates bounded JSON before builder calls without leaking paths or content", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-private-removal-input-"));
  try {
    const validPath = join(owner, "valid.json");
    const invalidPath = join(owner, "private-input.json");
    const symlinkPath = join(owner, "private-symlink.json");
    const input = localPersistenceRemovalInput();
    await writeFile(validPath, JSON.stringify(input));
    await symlink(validPath, symlinkPath);
    const forbidden = () => assert.fail("invalid input invoked builder dependency");
    const runner = cli.createCliRunner({
      createVerifier: forbidden, createReader: forbidden,
      inspectGitWorktree: forbidden, applyCapabilityRemoval: forbidden,
    });
    for (const content of [
      "private malformed JSON", "null", "[]", "{}",
      JSON.stringify({ ...input, localArtifactDigests: [{ reference: "private-export", digest: `sha256:${"a".repeat(64)}` }] }),
      JSON.stringify({ ...input, machineReport: { privateExport: "private data" } }),
      JSON.stringify({ ...input, databases: [{ environment: "local", databaseId: "same" }, { environment: "staging", databaseId: "same" }] }),
      JSON.stringify({ ...input, localArtifacts: [{ reference: "private-export", path: "bad\0path" }] }),
      JSON.stringify({ ...input, localArtifacts: [{ reference: "private-export", path: join(owner, "private.sql") }] }),
      `${JSON.stringify(input)}${" ".repeat(256 * 1024)}`,
    ]) {
      await writeFile(invalidPath, content);
      const captured = captureOutput();
      assert.equal(await runner(persistenceRemovalArguments(owner, invalidPath), captured.output), 2);
      assert.deepEqual(captured.standard, []);
      assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })]);
    }
    for (const path of [owner, symlinkPath, join(owner, "private-missing.json")]) {
      const captured = captureOutput();
      assert.equal(await runner(persistenceRemovalArguments(owner, path), captured.output), 2);
      assert.deepEqual(captured.standard, []);
      assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })]);
    }
    for (const content of [
      "private human review error", JSON.stringify({ reportFingerprint: `sha256:${"a".repeat(64)}`, dispositions: [] }),
      JSON.stringify({ reportFingerprint: `sha256:${"a".repeat(64)}`, dispositions: [{ identifier: "source-removal", disposition: "accepted" }], force: true }),
    ]) {
      await writeFile(invalidPath, content);
      const captured = captureOutput();
      assert.equal(await runner(persistenceRemovalArguments(owner, validPath, {
        humanReviewPath: invalidPath, planFingerprint: `sha256:${"b".repeat(64)}`,
      }), captured.output), 2);
      assert.deepEqual(captured.standard, []);
      assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })]);
    }
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("application persistence removal forwards validated files and exact approval while sanitizing executor failure", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-private-removal-review-"));
  try {
    const inputPath = join(owner, "private-removal.json");
    const humanReviewPath = join(owner, "private-human-review.json");
    const input = { ...localPersistenceRemovalInput(), localArtifacts: [{ reference: "export-local", path: "private/export.sql" }] };
    const humanReview = { reportFingerprint: `sha256:${"a".repeat(64)}`, dispositions: [{ identifier: "source-removal", disposition: "accepted" }] };
    await writeFile(inputPath, JSON.stringify(input));
    await writeFile(humanReviewPath, JSON.stringify(humanReview));
    const planFingerprint = `sha256:${"b".repeat(64)}`;
    let calls = 0;
    const runner = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      async applyCapabilityRemoval(request) {
        calls += 1;
        assert.deepEqual(Object.keys(request).sort(), [
          "approvedPlanFingerprint", "capability", "persistenceRemoval", "persistenceRemovalHumanReview", "root", "verifier",
        ]);
        assert.equal(request.root, owner);
        assert.equal(request.capability, "application-persistence");
        assert.equal(request.approvedPlanFingerprint, planFingerprint);
        assert.deepEqual(request.persistenceRemoval, input);
        assert.deepEqual(request.persistenceRemovalHumanReview, humanReview);
        return { ok: false, code: "PERSISTENCE_REMOVAL_EVIDENCE_NOT_READY", phase: "precondition", recovery: "not-required", privateDetails: input };
      },
    });
    const captured = captureOutput();
    assert.equal(await runner(persistenceRemovalArguments(owner, relative(process.cwd(), inputPath), {
      humanReviewPath: relative(process.cwd(), humanReviewPath), planFingerprint,
    }), captured.output), 1);
    assert.equal(calls, 1);
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [JSON.stringify({
      ok: false, command: "apply-remove", code: "PERSISTENCE_REMOVAL_EVIDENCE_NOT_READY", phase: "precondition", recovery: "not-required",
    })]);
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("compiled application persistence addition planning and approval refusals preserve repository bytes", { timeout: 120_000 }, async () => {
  await withGitFixture("app", async ({ linked }) => {
    const before = await gitRepositorySnapshot(linked);
    const arguments_ = ["--directory", linked, "--capability", "application-persistence"];
    const planResult = await executeBuilt(["plan-add", ...arguments_]);
    assert.equal(planResult.exitCode, 0, planResult.stderr);
    const plan = JSON.parse(planResult.stdout).result;
    assert.deepEqual(plan.capability, { identifier: "application-persistence", version: "0.2.0" });
    const refused = await executeBuilt(["apply-add", ...arguments_, "--approved-plan", `sha256:${"a".repeat(64)}`]);
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.equal(JSON.parse(refused.stderr).code, "CAPABILITY_PLAN_APPROVAL_INVALID");
    assert.deepEqual(await gitRepositorySnapshot(linked), before);
  }, { generation: "vitest-five" });

  await withGitFixture("site", async ({ linked }) => {
    const before = await gitRepositorySnapshot(linked);
    const refused = await executeBuilt(["plan-add", "--directory", linked, "--capability", "application-persistence"]);
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.equal(JSON.parse(refused.stderr).code, "CAPABILITY_ADDITION_UNSUPPORTED");
    assert.deepEqual(await gitRepositorySnapshot(linked), before);
  });
});

test("compiled application persistence removal reviews evidence and refuses unready approval without writes", { timeout: 120_000 }, async () => {
  await withGitFixture("app", async ({ linked }) => {
    const inputPath = join(dirname(linked), "private-removal.json");
    const humanReviewPath = join(dirname(linked), "private-review.json");
    await writeFile(inputPath, JSON.stringify(localPersistenceRemovalInput()));
    const before = await gitRepositorySnapshot(linked);
    const planResult = await executeBuilt(persistenceRemovalArguments(linked, inputPath));
    assert.equal(planResult.exitCode, 0, planResult.stderr);
    assert.equal(planResult.stderr, "");
    const plan = JSON.parse(planResult.stdout).plan;
    assert.deepEqual(plan.capability, { identifier: "application-persistence", version: "0.2.0" });
    assert.equal(plan.persistenceRemovalReport.recommendation, "obtain-more-evidence");
    assert.doesNotMatch(planResult.stdout, /private-removal|production-application|staging-application/u);
    await writeFile(humanReviewPath, JSON.stringify({
      reportFingerprint: plan.persistenceRemovalReport.reportFingerprint,
      dispositions: plan.persistenceRemovalReport.requiredReviewItems.map(({ identifier }) => ({ identifier, disposition: "accepted" })),
    }));
    const refused = await executeBuilt(persistenceRemovalArguments(linked, inputPath, {
      humanReviewPath, planFingerprint: plan.planFingerprint,
    }));
    assert.equal(refused.exitCode, 1, refused.stdout);
    assert.equal(JSON.parse(refused.stderr).code, "PERSISTENCE_REMOVAL_EVIDENCE_NOT_READY");
    assert.deepEqual(await gitRepositorySnapshot(linked), before);
  }, {
    generation: "vitest-five",
    generationRequest: { applicationPersistence: true },
    verifier: {
      ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
      async verifyInIsolatedCopy() {
        return { ok: true, value: { checks: core.persistenceGenerationVerificationChecks } };
      },
    },
  });
});

test("app profile creation parses existing options independently and delegates generation", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-app-create-cli-"));
  try {
    for (const allOptionals of [false, true]) {
      const destination = join(owner, allOptionals ? "all-optionals" : "default");
      const arguments_ = appCreateArguments(destination, allOptionals);
      assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(arguments_)), {
        kind: "create", profile: "app", projectName: "sample-app",
        displayName: "Sample App", directory: destination,
        ...(allOptionals ? {
          bookingCalendly: planSettings, multilingual: true, analytics: analyticsSettings,
        } : {}),
      });
      let verificationCalls = 0;
      const runner = cli.createCliRunner({
        createVerifier: () => ({
          ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
          async verifyInIsolatedCopy(root) {
            verificationCalls += 1;
            const manifest = JSON.parse(await readFile(join(root, "apps/web/package.json"), "utf8"));
            assert.equal(manifest.dependencies.effect, "4.0.0-rc.112");
            await assert.rejects(readFile(join(root, ".egeria/state.json")), { code: "ENOENT" });
            return { ok: true, value: { checks: core.appGenerationVerificationChecks } };
          },
        }),
      });
      const captured = captureOutput();
      assert.equal(await runner(arguments_, captured.output), 0);
      assert.equal(verificationCalls, 1);
      assert.deepEqual(captured.error, []);
      assert.equal(captured.standard.length, 1);
      const project = assertSuccess(core.parseProjectYaml(await readFile(join(destination, ".egeria/project.yaml"), "utf8")));
      assert.equal(project.originProfile, "app");
      assert.equal(project.recipeVersion, "0.3.0");
      assert.deepEqual(project.capabilitySettings, allOptionals ? {
        "booking-calendly": planSettings, analytics: analyticsSettings,
      } : {});
      assert.equal(project.selectedCapabilities.includes("multilingual"), allOptionals);
      assert.doesNotMatch(captured.standard[0], /calendly\.com|G-ABCDEF1234|clarity123|search-console-verification/u);
    }
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("app profile and app transition parser refusals never invoke builder dependencies", async () => {
  const forbidden = () => assert.fail("parser rejection invoked builder dependency");
  const runner = cli.createCliRunner({
    createVerifier: forbidden, createReader: forbidden,
    inspectGitWorktree: forbidden, inspectGitCreateTargets: forbidden,
    planProfileTransition: forbidden, applyProfileTransition: forbidden,
  });
  const create = appCreateArguments("/private/tmp/sample-app");
  const cases = [
    create.slice(0, -2), [...create, "--profile", "app"],
    create.map((value) => value === "app" ? "unknown" : value),
    [...create, "--capabilities", "analytics"],
    [...create, "--calendly-url", "https://calendly.com/private-sentinel/intro"],
    [...create, "--multilingual=false"],
    appCreateArguments(""), appCreateArguments("bad\0directory"),
  ];
  for (const command of ["plan-profile-transition", "apply-profile-transition"]) {
    const valid = command === "plan-profile-transition"
      ? planProfileTransitionArguments("/private/tmp/sample-app", "app")
      : applyProfileTransitionArguments("/private/tmp/sample-app", undefined, "app");
    assert.equal(assertSuccess(cliArguments.parseCliArguments(valid)).toProfile, "app");
    cases.push(
      valid.slice(0, -2), [...valid, "--directory", "/private/tmp/other"],
      [...valid, "--to-profile", "app"], [...valid, "--unknown", "private-value"],
      [...valid, "positional"], [...valid, "--from-profile", "portfolio"],
      [...valid, "--from-version", "0.10.0"], [...valid, "--to-version", "0.1.0"],
      [...valid, "--multilingual"], [...valid, "--calendly-url", "https://calendly.com/private-sentinel/intro"],
      [...valid, ...analyticsSelectionArguments()], [...valid, "--capabilities", "analytics"],
      valid.map((value) => value === "app" ? "portfolio" : value),
      valid.map((value) => value === "app" ? "unknown" : value),
      valid.map((value) => value === "/private/tmp/sample-app" ? "relative" : value),
      valid.map((value) => value === "/private/tmp/sample-app" ? "" : value),
      valid.map((value) => value === "/private/tmp/sample-app" ? "/bad\0directory" : value),
    );
    if (command === "apply-profile-transition") {
      for (const fingerprint of ["", "private-value", `sha256:${"a".repeat(63)}`, `sha256:${"A".repeat(64)}`]) {
        cases.push(applyProfileTransitionArguments("/private/tmp/sample-app", fingerprint, "app"));
      }
      cases.push([...valid, "--approved-plan", `sha256:${"b".repeat(64)}`]);
    } else {
      cases.push([...valid, "--approved-plan", `sha256:${"a".repeat(64)}`]);
    }
  }
  for (const arguments_ of cases) {
    const captured = captureOutput();
    assert.equal(await runner(arguments_, captured.output), 2, JSON.stringify(arguments_));
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [JSON.stringify({
      ok: false,
      ...(arguments_[0] === "create" ? {} : { command: arguments_[0] }),
      code: "CLI_ARGUMENT_INVALID",
      ...(arguments_[0] === "create" ? {} : { recovery: "not-required" }),
    })]);
  }
});

test("app transition planning preserves semantic refusal codes and sanitized reader failures", async () => {
  for (const code of [
    "PROFILE_TRANSITION_CONTENT_INVALID", "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED",
    "PROFILE_TRANSITION_SOURCE_UNSUPPORTED", "PROFILE_ALREADY_CURRENT",
    "PROFILE_TRANSITION_EDGE_MISSING", "PROJECT_DRIFT_DETECTED", "unexpected-private-code",
  ]) {
    let calls = 0;
    const runner = cli.createCliRunner({
      createVerifier: () => assert.fail("planning must not create a verifier"),
      inspectGitWorktree: async () => cleanGitInspection(),
      createReader: () => core.createFileSystemRepositoryReader("/private/generated-worktree"),
      inspectGitCreateTargets: () => assert.fail("refused plan has no create targets"),
      async planProfileTransition(input) {
        calls += 1;
        assert.equal(input.toProfile, "app");
        assert.deepEqual(Object.keys(input).sort(), ["git", "reader", "toProfile"]);
        return { ok: false, issues: [{ code, path: [], context: { reason: "private detail" } }] };
      },
    });
    const captured = captureOutput();
    assert.equal(await runner(planProfileTransitionArguments("/private/generated-worktree", "app"), captured.output), 1);
    assert.equal(calls, 1);
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [JSON.stringify({
      ok: false, command: "plan-profile-transition",
      code: code === "unexpected-private-code" ? "REPOSITORY_OPEN_FAILED" : code,
      recovery: "not-required",
    })]);
  }
});

test("app transition application parses and forwards only the exact approved fingerprint", async () => {
  const fingerprint = `sha256:${"b".repeat(64)}`;
  const arguments_ = applyProfileTransitionArguments("/private/tmp/app-worktree", fingerprint, "app");
  assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(arguments_)), {
    kind: "apply-profile-transition", directory: "/private/tmp/app-worktree",
    toProfile: "app", approvedPlanFingerprint: fingerprint,
  });
  let calls = 0;
  const runner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    async applyProfileTransition(input) {
      calls += 1;
      assert.deepEqual(Object.keys(input).sort(), ["approvedPlanFingerprint", "root", "toProfile", "verifier"]);
      assert.equal(input.root, "/private/tmp/app-worktree");
      assert.equal(input.toProfile, "app");
      assert.equal(input.approvedPlanFingerprint, fingerprint);
      return {
        ok: false, code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID",
        phase: "precondition", recovery: "not-required", privateDetail: "private executor data",
      };
    },
  });
  const captured = captureOutput();
  assert.equal(await runner(arguments_, captured.output), 1);
  assert.equal(calls, 1);
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [JSON.stringify({
    ok: false, command: "apply-profile-transition", code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID",
    phase: "precondition", recovery: "not-required",
  })]);
});

testForScope("foundation-optionals", "compiled app profile creation contains verification failure and invalid options", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-app-create-process-"));
  try {
    for (const allOptionals of [false, true]) {
      const destination = join(owner, allOptionals ? "all-optionals" : "default");
      const arguments_ = appCreateArguments(destination, allOptionals);
      await withFailingPnpm(async (path) => {
        const failure = await executeBuilt(arguments_, { PATH: path });
        assert.equal(failure.exitCode, 1);
        assert.equal(failure.stdout, "");
        assert.equal(failure.stderr.trimEnd().split("\n").length, 1);
        assert.doesNotMatch(failure.stderr, /CLI_ARGUMENT_INVALID|calendly\.com|G-ABCDEF1234|sample-app|egeria-failing-pnpm/u);
      });
      await assert.rejects(lstat(destination), { code: "ENOENT" });
      const invalid = await executeBuilt([...arguments_, "--overwrite"]);
      assert.equal(invalid.exitCode, 2);
      assert.equal(invalid.stdout, "");
      assert.deepEqual(JSON.parse(invalid.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
    }
  } finally {
    await rm(owner, { recursive: true, force: false });
  }
});

test("the parser accepts only the exact command-specific arguments", () => {
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "create",
        "--profile",
        "portfolio",
        "--name",
        "acme-portfolio",
        "--display-name",
        "Acme Portfolio",
        "--directory",
        "/private/tmp/acme-portfolio",
      ]),
    ),
    {
      kind: "create",
      profile: "portfolio",
      projectName: "acme-portfolio",
      displayName: "Acme Portfolio",
      directory: "/private/tmp/acme-portfolio",
    },
  );

  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "create",
        "--profile",
        "site",
        "--name",
        "acme-site",
        "--display-name",
        "Acme Site",
        "--directory",
        "/private/tmp/acme-site",
        "--multilingual",
      ]),
    ),
    {
      kind: "create",
      profile: "site",
      projectName: "acme-site",
      displayName: "Acme Site",
      directory: "/private/tmp/acme-site",
      multilingual: true,
    },
  );

  for (const mode of ["link", "inline", "popup"]) {
    assert.deepEqual(
      assertSuccess(
        cliArguments.parseCliArguments([
          "create",
          "--profile",
          "portfolio",
          "--name",
          "acme-portfolio",
          "--display-name",
          "Acme Portfolio",
          "--directory",
          "/private/tmp/acme-portfolio",
          "--booking-calendly",
          "--calendly-mode",
          mode,
        ]),
      ),
      {
        kind: "create",
        profile: "portfolio",
        projectName: "acme-portfolio",
        displayName: "Acme Portfolio",
        directory: "/private/tmp/acme-portfolio",
        bookingCalendly: {
          mode,
        },
      },
    );
  }

  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "create",
        "--profile",
        "site",
        "--name",
        "acme-site",
        "--display-name",
        "Acme Site",
        "--directory",
        "/private/tmp/acme-site",
        ...analyticsSelectionArguments(),
      ]),
    ),
    {
      kind: "create",
      profile: "site",
      projectName: "acme-site",
      displayName: "Acme Site",
      directory: "/private/tmp/acme-site",
      analytics: analyticsSettings,
    },
  );

  for (const kind of ["infer", "doctor", "diff"]) {
    assert.deepEqual(
      assertSuccess(
        cliArguments.parseCliArguments([
          kind,
          "--directory",
          "/private/tmp/acme-portfolio",
        ]),
      ),
      { kind, directory: "/private/tmp/acme-portfolio" },
    );
  }
});

test("paired lifecycle parser contracts preserve shared validation and apply approval", () => {
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const fixtures = [
    {
      planKind: "plan-add",
      applyKind: "apply-add",
      arguments: [
        "--directory",
        "/private/tmp/acme-site",
        "--capability",
        "analytics",
        ...analyticsSelectionArguments(),
      ],
      invalidArguments: [
        "--directory",
        "/private/tmp/acme-site",
        "--capability",
        "analytics",
        "--microsoft-clarity-id",
        "private-analytics-identifier",
      ],
      expected: {
        directory: "/private/tmp/acme-site",
        capability: "analytics",
        settings: analyticsSettings,
      },
    },
    {
      planKind: "plan-remove",
      applyKind: "apply-remove",
      arguments: [
        "--directory",
        "/private/tmp/acme-site",
        "--capability",
        "multilingual",
      ],
      invalidArguments: [
        "--directory",
        "/private/tmp/acme-site",
        "--capability",
        "invented-capability",
      ],
      expected: {
        directory: "/private/tmp/acme-site",
        capability: "multilingual",
      },
    },
    {
      planKind: "plan-profile-transition",
      applyKind: "apply-profile-transition",
      arguments: [
        "--directory",
        "/private/tmp/acme-portfolio",
        "--to-profile",
        "site",
      ],
      invalidArguments: [
        "--directory",
        "/private/tmp/acme-portfolio",
        "--to-profile",
        "portfolio",
      ],
      expected: {
        directory: "/private/tmp/acme-portfolio",
        toProfile: "site",
      },
    },
  ];

  for (const fixture of fixtures) {
    assert.deepEqual(
      assertSuccess(
        cliArguments.parseCliArguments([
          fixture.planKind,
          ...fixture.arguments,
        ]),
      ),
      { kind: fixture.planKind, ...fixture.expected },
    );
    assert.deepEqual(
      assertSuccess(
        cliArguments.parseCliArguments([
          fixture.applyKind,
          ...fixture.arguments,
          "--approved-plan",
          fingerprint,
        ]),
      ),
      {
        kind: fixture.applyKind,
        ...fixture.expected,
        approvedPlanFingerprint: fingerprint,
      },
    );

    for (const arguments_ of [
      [fixture.applyKind, ...fixture.arguments],
      [
        fixture.planKind,
        ...fixture.arguments,
        "--approved-plan",
        fingerprint,
      ],
      [fixture.planKind, ...fixture.invalidArguments],
      [
        fixture.applyKind,
        ...fixture.invalidArguments,
        "--approved-plan",
        fingerprint,
      ],
    ]) {
      const result = cliArguments.parseCliArguments(arguments_);
      assert.equal(result.ok, false, JSON.stringify(arguments_));
      assert.deepEqual(result.issues, [
        {
          code: "CLI_ARGUMENT_INVALID",
          path: [],
          context: { reason: "invalid-arguments" },
        },
      ]);
      assert.doesNotMatch(
        JSON.stringify(result),
        /private-analytics-identifier/u,
      );
    }
  }
});

test("the plan-add parser accepts exact options in any order", () => {
  const expected = {
    kind: "plan-add",
    directory: "/private/tmp/acme-portfolio",
    capability: "booking-calendly",
    settings: {
      mode: "popup",
    },
  };
  const ordered = [
    "plan-add",
    "--directory",
    "/private/tmp/acme-portfolio",
    "--capability",
    "booking-calendly",
    "--calendly-mode",
    "popup",
  ];
  const reordered = [
    "plan-add",
    "--calendly-mode",
    "popup",
    "--capability",
    "booking-calendly",
    "--directory",
    "/private/tmp/acme-portfolio",
  ];

  assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(ordered)), expected);
  assert.deepEqual(
    assertSuccess(cliArguments.parseCliArguments(reordered)),
    expected,
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-add",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "multilingual",
      ]),
    ),
    {
      kind: "plan-add",
      directory: "/private/tmp/acme-portfolio",
      capability: "multilingual",
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-add",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "analytics",
        ...analyticsSelectionArguments(),
      ]),
    ),
    {
      kind: "plan-add",
      directory: "/private/tmp/acme-portfolio",
      capability: "analytics",
      settings: analyticsSettings,
    },
  );
});

test("the plan-add parser rejects incomplete, duplicate, unknown, and unsafe values", () => {
  const valid = [
    "plan-add",
    "--directory",
    "/private/tmp/acme-portfolio",
    "--capability",
    "booking-calendly",
    "--calendly-mode",
    "popup",
  ];
  const invalidCases = [
    valid.slice(0, -2),
    [...valid, "--directory", "/private/tmp/other"],
    [...valid, "--unknown", "private-value"],
    valid.map((value) =>
      value === "booking-calendly" ? "invented-capability" : value,
    ),
    valid.map((value) => (value === "popup" ? "modal" : value)),
    [...valid, "--calendly-url", "https://calendar.example/private"],
    valid.map((value) =>
      value === "/private/tmp/acme-portfolio" ? "bad\0directory" : value,
    ),
  ];

  for (const arguments_ of invalidCases) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(result),
      /invented-capability|calendar\.example|private-value|bad\\u0000directory/u,
    );
  }
});

test("analytics arguments reject partial or mismatched selections without disclosure", () => {
  const privateIdentifier = "private-analytics-identifier";
  const invalidCases = [
    [
      "plan-add",
      "--directory",
      "/private/tmp/acme-site",
      "--capability",
      "analytics",
    ],
    [
      "plan-add",
      "--directory",
      "/private/tmp/acme-site",
      "--capability",
      "analytics",
      "--microsoft-clarity-id",
      privateIdentifier,
    ],
    [
      "plan-add",
      "--directory",
      "/private/tmp/acme-site",
      "--capability",
      "analytics",
      "--cloudflare-web-analytics-token",
      "0123456789abcdef0123456789abcdef",
      "--microsoft-clarity-audience",
      privateIdentifier,
    ],
    [
      "plan-add",
      "--directory",
      "/private/tmp/acme-site",
      "--capability",
      "analytics",
      "--looker-studio",
    ],
    [
      "plan-add",
      "--directory",
      "/private/tmp/acme-site",
      "--capability",
      "multilingual",
      "--google-analytics-id",
      "G-ABCDEF1234",
    ],
  ];

  for (const arguments_ of invalidCases) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
    assert.doesNotMatch(JSON.stringify(result), /private-analytics-identifier/u);
  }
});

test("analytics arguments accept each independent provider and operational selection", () => {
  const cases = [
    {
      arguments: [
        "--cloudflare-web-analytics",
      ],
      providers: {
        cloudflareWebAnalytics:
          analyticsSettings.providers.cloudflareWebAnalytics,
      },
      operationalIntegrations: {},
    },
    {
      arguments: [
        "--google-analytics-4",
      ],
      providers: {
        googleAnalytics4: analyticsSettings.providers.googleAnalytics4,
      },
      operationalIntegrations: {},
    },
    {
      arguments: [
        "--microsoft-clarity",
        "--microsoft-clarity-audience",
        analyticsSettings.providers.microsoftClarity.audience,
      ],
      providers: {
        microsoftClarity: analyticsSettings.providers.microsoftClarity,
      },
      operationalIntegrations: {},
    },
    {
      arguments: [
        "--google-search-console",
      ],
      providers: {},
      operationalIntegrations: {
        googleSearchConsole:
          analyticsSettings.operationalIntegrations.googleSearchConsole,
      },
    },
    {
      arguments: [
        "--google-analytics-4",
        "--looker-studio",
      ],
      providers: {
        googleAnalytics4: analyticsSettings.providers.googleAnalytics4,
      },
      operationalIntegrations: {
        lookerStudio: analyticsSettings.operationalIntegrations.lookerStudio,
      },
    },
  ];

  for (const fixture of cases) {
    assert.deepEqual(
      assertSuccess(
        cliArguments.parseCliArguments([
          "plan-add",
          "--directory",
          "/private/tmp/acme-site",
          "--capability",
          "analytics",
          ...fixture.arguments,
        ]),
      ),
      {
        kind: "plan-add",
        directory: "/private/tmp/acme-site",
        capability: "analytics",
        settings: {
          consent: { policy: "explicit-opt-in" },
          providers: fixture.providers,
          operationalIntegrations: fixture.operationalIntegrations,
        },
      },
    );
  }
});

test("the plan-remove parser accepts only its exact options in any order", () => {
  const expected = {
    kind: "plan-remove",
    directory: "/private/tmp/acme-portfolio",
    capability: "booking-calendly",
  };
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments(
        planRemoveArguments("/private/tmp/acme-portfolio"),
      ),
    ),
    expected,
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-remove",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "multilingual",
      ]),
    ),
    {
      kind: "plan-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "multilingual",
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-remove",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "analytics",
      ]),
    ),
    {
      kind: "plan-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "analytics",
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-remove",
        "--capability",
        "booking-calendly",
        "--directory",
        "/private/tmp/acme-portfolio",
      ]),
    ),
    expected,
  );

  const invalidCases = [
    planRemoveArguments("/private/tmp/acme-portfolio").slice(0, -2),
    [
      ...planRemoveArguments("/private/tmp/acme-portfolio"),
      "--directory",
      "/private/tmp/other",
    ],
    [
      ...planRemoveArguments("/private/tmp/acme-portfolio"),
      "--unknown",
      "private-value",
    ],
    [
      "plan-remove",
      "--dir",
      "/private/tmp/acme-portfolio",
      "--capability",
      "booking-calendly",
    ],
    planRemoveArguments("/private/tmp/acme-portfolio").map((value) =>
      value === "booking-calendly" ? "invented-capability" : value,
    ),
    planRemoveArguments("bad\0directory"),
    [...planRemoveArguments("/private/tmp/acme-portfolio"), "--calendly-mode", "popup"],
  ];

  for (const arguments_ of invalidCases) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(result),
      /invented-capability|private-value|bad\\u0000directory/u,
    );
  }
});

test("the plan-profile-transition parser accepts only an absolute worktree and exact site target", () => {
  const expected = {
    kind: "plan-profile-transition",
    directory: "/private/tmp/acme-portfolio",
    toProfile: "site",
  };
  const valid = planProfileTransitionArguments(
    "/private/tmp/acme-portfolio",
  );
  assert.deepEqual(
    assertSuccess(cliArguments.parseCliArguments(valid)),
    expected,
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "plan-profile-transition",
        "--to-profile",
        "site",
        "--directory",
        "/private/tmp/acme-portfolio",
      ]),
    ),
    expected,
  );

  const invalidCases = [
    valid.slice(0, -2),
    [...valid, "--directory", "/private/tmp/other"],
    [...valid, "--unknown", "private-value"],
    [...valid, "--from-profile", "portfolio"],
    [...valid, "--recipe-version", "0.10.0"],
    [...valid, "--approved-plan", `sha256:${"a".repeat(64)}`],
    valid.map((value) => (value === "site" ? "portfolio" : value)),
    planProfileTransitionArguments("relative/project"),
    planProfileTransitionArguments("bad\0directory"),
    [
      "plan-profile-transition",
      "--dir",
      "/private/tmp/acme-portfolio",
      "--to-profile",
      "site",
    ],
  ];

  for (const arguments_ of invalidCases) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(result),
      /private-value|bad\\u0000directory/u,
    );
  }
});

test("the apply-add parser accepts only the exact approved transaction arguments", () => {
  const fingerprint = `sha256:${"a".repeat(64)}`;
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments(
        applyAddArguments("/private/tmp/acme-portfolio", fingerprint),
      ),
    ),
    {
      kind: "apply-add",
      directory: "/private/tmp/acme-portfolio",
      capability: "booking-calendly",
      settings: planSettings,
      approvedPlanFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-add",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "multilingual",
        "--approved-plan",
        fingerprint,
      ]),
    ),
    {
      kind: "apply-add",
      directory: "/private/tmp/acme-portfolio",
      capability: "multilingual",
      approvedPlanFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-add",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "analytics",
        ...analyticsSelectionArguments(),
        "--approved-plan",
        fingerprint,
      ]),
    ),
    {
      kind: "apply-add",
      directory: "/private/tmp/acme-portfolio",
      capability: "analytics",
      settings: analyticsSettings,
      approvedPlanFingerprint: fingerprint,
    },
  );

  for (const arguments_ of [
    applyAddArguments("/private/tmp/acme-portfolio").slice(0, -2),
    [...applyAddArguments("/private/tmp/acme-portfolio"), "--unknown", "x"],
    applyAddArguments("/private/tmp/acme-portfolio", "sha256:short"),
    applyAddArguments("/private/tmp/acme-portfolio", `sha256:${"A".repeat(64)}`),
    [
      ...applyAddArguments("/private/tmp/acme-portfolio"),
      "--approved-plan",
      fingerprint,
    ],
  ]) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false);
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
  }
});

test("the apply-remove parser accepts only the exact approved removal arguments", () => {
  const fingerprint = `sha256:${"a".repeat(64)}`;
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments(
        applyRemoveArguments("/private/tmp/acme-portfolio", fingerprint),
      ),
    ),
    {
      kind: "apply-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "booking-calendly",
      approvedPlanFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-remove",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "multilingual",
        "--approved-plan",
        fingerprint,
      ]),
    ),
    {
      kind: "apply-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "multilingual",
      approvedPlanFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-remove",
        "--directory",
        "/private/tmp/acme-portfolio",
        "--capability",
        "analytics",
        "--approved-plan",
        fingerprint,
      ]),
    ),
    {
      kind: "apply-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "analytics",
      approvedPlanFingerprint: fingerprint,
    },
  );
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-remove",
        "--approved-plan",
        fingerprint,
        "--capability",
        "booking-calendly",
        "--directory",
        "/private/tmp/acme-portfolio",
      ]),
    ),
    {
      kind: "apply-remove",
      directory: "/private/tmp/acme-portfolio",
      capability: "booking-calendly",
      approvedPlanFingerprint: fingerprint,
    },
  );

  for (const arguments_ of [
    applyRemoveArguments("/private/tmp/acme-portfolio").slice(0, -2),
    [...applyRemoveArguments("/private/tmp/acme-portfolio"), "--unknown", "x"],
    applyRemoveArguments("/private/tmp/acme-portfolio", "sha256:short"),
    applyRemoveArguments(
      "/private/tmp/acme-portfolio",
      `sha256:${"A".repeat(64)}`,
    ),
    [
      ...applyRemoveArguments("/private/tmp/acme-portfolio"),
      "--calendly-mode",
      "popup",
    ],
    [
      ...applyRemoveArguments("/private/tmp/acme-portfolio"),
      "--approved-plan",
      fingerprint,
    ],
    applyRemoveArguments(""),
    applyRemoveArguments("bad\0directory"),
    applyRemoveArguments("/private/tmp/acme-portfolio").map((value) =>
      value === "booking-calendly" ? "invented-capability" : value,
    ),
  ]) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false);
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
  }
});

test("the apply-profile-transition parser accepts exact target and approval syntax", () => {
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const expected = {
    kind: "apply-profile-transition",
    directory: "/private/tmp/acme-portfolio",
    toProfile: "site",
    approvedPlanFingerprint: fingerprint,
  };
  const valid = applyProfileTransitionArguments(
    "/private/tmp/acme-portfolio",
    fingerprint,
  );

  assert.deepEqual(assertSuccess(cliArguments.parseCliArguments(valid)), expected);
  assert.deepEqual(
    assertSuccess(
      cliArguments.parseCliArguments([
        "apply-profile-transition",
        "--approved-plan",
        fingerprint,
        "--to-profile",
        "site",
        "--directory",
        "/private/tmp/acme-portfolio",
      ]),
    ),
    expected,
  );

  for (const arguments_ of [
    valid.slice(0, -2),
    valid.slice(0, -4),
    [...valid, "--approved-plan", fingerprint],
    [...valid, "--directory", "/private/tmp/other"],
    [...valid, "--unknown", "private-value"],
    [...valid, "private-positional"],
    applyProfileTransitionArguments(
      "/private/tmp/acme-portfolio",
      "sha256:short",
    ),
    applyProfileTransitionArguments(
      "/private/tmp/acme-portfolio",
      `sha256:${"A".repeat(64)}`,
    ),
    valid.map((value) => (value === "site" ? "portfolio" : value)),
    applyProfileTransitionArguments(""),
    applyProfileTransitionArguments("relative/project"),
    applyProfileTransitionArguments("bad\0directory"),
  ]) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(result.issues, [
      {
        code: "CLI_ARGUMENT_INVALID",
        path: [],
        context: { reason: "invalid-arguments" },
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(result),
      /private-value|private-positional|bad\\u0000directory/u,
    );
  }
});

test("the parser rejects missing, repeated, unknown, abbreviated, and crossed arguments", () => {
  const invalidCases = [
    [],
    ["unknown", "--directory", "/private/tmp/example"],
    ["infer"],
    ["infer", "--directory", "/tmp/a", "--directory", "/tmp/b"],
    ["infer", "--directory", "/tmp/a", "--profile", "site"],
    ["infer", "--directory", "/tmp/a", "extra"],
    ["infer", "--dir", "/tmp/a"],
    [
      "create",
      "--profile",
      "application",
      "--name",
      "acme",
      "--display-name",
      "Acme",
      "--directory",
      "/tmp/acme",
    ],
    [
      "create",
      "--profile",
      "site",
      "--name",
      "Not-Kebab",
      "--display-name",
      "Acme",
      "--directory",
      "/tmp/acme",
    ],
    [
      "create",
      "--profile",
      "site",
      "--name",
      "acme",
      "--display-name",
      "   ",
      "--directory",
      "/tmp/acme",
    ],
    [
      "create",
      "--profile",
      "portfolio",
      "--name",
      "acme",
      "--display-name",
      "Acme",
      "--directory",
      "/tmp/acme",
      "--calendly-url",
      "https://calendly.com/acme/intro",
    ],
    [
      "create",
      "--profile",
      "portfolio",
      "--name",
      "acme",
      "--display-name",
      "Acme",
      "--directory",
      "/tmp/acme",
      "--calendly-mode",
      "popup",
    ],
    [
      "create",
      "--profile",
      "portfolio",
      "--name",
      "acme",
      "--display-name",
      "Acme",
      "--directory",
      "/tmp/acme",
      "--calendly-url",
      "https://calendar.example/private",
      "--calendly-mode",
      "popup",
    ],
  ];

  for (const arguments_ of invalidCases) {
    const result = cliArguments.parseCliArguments(arguments_);
    assert.equal(result.ok, false, JSON.stringify(arguments_));
    assert.deepEqual(
      result.issues,
      [
        {
          code: "CLI_ARGUMENT_INVALID",
          path: [],
          context: { reason: "invalid-arguments" },
        },
      ],
      JSON.stringify(arguments_),
    );
    assert.doesNotMatch(
      JSON.stringify(result),
      /Not-Kebab|application|\/tmp\/b|calendar\.example|private/u,
    );
  }
});

test("the runner forwards Calendly mode selection without runtime configuration", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-calendly-"));
  const destination = join(owner, "acme-portfolio");
  const fakeVerifier = createFakeVerifier();
  const runCli = cli.createCliRunner({
    createVerifier: () => fakeVerifier,
  });
  const captured = captureOutput();

  try {
    assert.equal(
      await runCli(
        [
          "create",
          "--profile",
          "portfolio",
          "--name",
          "acme-portfolio",
          "--display-name",
          "Acme Portfolio",
          "--directory",
          destination,
          "--booking-calendly",
          "--calendly-mode",
          "popup",
        ],
        captured.output,
      ),
      0,
    );
    assert.deepEqual(captured.error, []);
    assert.deepEqual(captured.standard, [
      JSON.stringify({
        ok: true,
        command: "create",
        destination: await realpath(destination),
        profile: "portfolio",
        capabilities: [
          "standards",
          "content-files",
          "section-composition",
          "deployment-cloudflare",
          "observability",
          "booking-calendly",
        ],
      }),
    ]);
    assert.doesNotMatch(captured.standard[0], /private-intro|calendly\.com/u);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("the runner creates multilingual portfolio and site projects with optional Calendly composition", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-multilingual-"));
  const cases = [
    { profile: "portfolio", bookingCalendly: undefined },
    { profile: "site", bookingCalendly: planSettings },
  ];

  try {
    for (const fixture of cases) {
      const destination = join(
        owner,
        `${fixture.profile}-${fixture.bookingCalendly === undefined ? "base" : "booking"}`,
      );
      const runCli = cli.createCliRunner({
        createVerifier: createFakeVerifier,
      });
      const captured = captureOutput();
      const arguments_ = [
        "create",
        "--profile",
        fixture.profile,
        "--name",
        `acme-${fixture.profile}`,
        "--display-name",
        `Acme ${fixture.profile}`,
        "--directory",
        destination,
        "--multilingual",
        ...(fixture.bookingCalendly === undefined
          ? []
          : [
              "--booking-calendly",
              "--calendly-mode",
              fixture.bookingCalendly.mode,
            ]),
      ];

      assert.equal(await runCli(arguments_, captured.output), 0);
      assert.deepEqual(captured.error, []);
      const emitted = JSON.parse(captured.standard[0]);
      assert.equal(emitted.ok, true);
      assert.equal(emitted.command, "create");
      assert.equal(emitted.destination, await realpath(destination));
      assert.equal(emitted.profile, fixture.profile);
      assert.equal(emitted.capabilities.includes("multilingual"), true);
      assert.equal(
        emitted.capabilities.includes("booking-calendly"),
        fixture.bookingCalendly !== undefined,
      );
      assert.equal(
        await readFile(
          join(destination, "apps/web/content/fr-CA/localized-content.yaml"),
          "utf8",
        ).then((source) => source.length > 0),
        true,
      );
      const project = core.parseProjectYaml(
        await readFile(join(destination, ".egeria/project.yaml"), "utf8"),
      );
      assert.equal(project.ok, true);
      assert.equal(project.value.selectedCapabilities.includes("multilingual"), true);
      assert.deepEqual(
        project.value.capabilitySettings["booking-calendly"],
        fixture.bookingCalendly,
      );
      assert.doesNotMatch(
        captured.standard[0],
        /private-planning-destination|calendly\.com/u,
      );
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("the runner creates analytics without disclosing provider identifiers", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-analytics-"));
  const destination = join(owner, "acme-site");
  const runCli = cli.createCliRunner({ createVerifier: createFakeVerifier });
  const captured = captureOutput();

  try {
    assert.equal(
      await runCli(
        [
          "create",
          "--profile",
          "site",
          "--name",
          "acme-site",
          "--display-name",
          "Acme Site",
          "--directory",
          destination,
          "--multilingual",
          ...analyticsSelectionArguments(),
        ],
        captured.output,
      ),
      0,
    );
    assert.deepEqual(captured.error, []);
    const emitted = JSON.parse(captured.standard[0]);
    assert.equal(emitted.capabilities.includes("analytics"), true);
    assert.equal(emitted.capabilities.includes("multilingual"), true);
    const project = core.parseProjectYaml(
      await readFile(join(destination, ".egeria/project.yaml"), "utf8"),
    );
    assert.equal(project.ok, true);
    assert.deepEqual(project.value.capabilitySettings.analytics, analyticsSettings);
    assert.doesNotMatch(
      captured.standard[0],
      /0123456789abcdef|G-ABCDEF1234|clarity123|search-console-verification/u,
    );
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("the runner emits exact create success and sanitized failure JSON", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-create-"));
  const destination = join(owner, "acme-portfolio");
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
  });

  try {
    const success = captureOutput();
    assert.equal(
      await runCli(
        [
          "create",
          "--profile",
          "portfolio",
          "--name",
          "acme-portfolio",
          "--display-name",
          "Acme Portfolio",
          "--directory",
          destination,
        ],
        success.output,
      ),
      0,
    );
    assert.deepEqual(success.error, []);
    assert.deepEqual(success.standard, [
      JSON.stringify({
        ok: true,
        command: "create",
        destination: await realpath(destination),
        profile: "portfolio",
        capabilities: [
          "standards",
          "content-files",
          "section-composition",
          "deployment-cloudflare",
          "observability",
        ],
      }),
    ]);

    const failure = captureOutput();
    assert.equal(
      await runCli(
        [
          "create",
          "--profile",
          "portfolio",
          "--name",
          "acme-portfolio",
          "--display-name",
          "Acme Portfolio",
          "--directory",
          destination,
        ],
        failure.output,
      ),
      1,
    );
    assert.deepEqual(failure.standard, []);
    assert.deepEqual(failure.error, [
      JSON.stringify({
        ok: false,
        command: "create",
        issues: [
          {
            code: "DESTINATION_EXISTS",
            path: [],
            context: { reason: "already-exists" },
          },
        ],
      }),
    ]);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("invalid CLI input emits one content-free JSON error and exit two", async () => {
  const captured = captureOutput();
  const exitCode = await cli.runCli(
    ["infer", "--unknown", "private-value"],
    captured.output,
  );

  assert.equal(exitCode, 2);
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" }),
  ]);
  assert.doesNotMatch(captured.error[0], /private-value|Unknown option|parseArgs/);
});

test("repository open failures emit one content-free JSON error", async () => {
  const captured = captureOutput();
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader() {
      throw new Error("private directory detail");
    },
  });

  assert.equal(
    await runCli(
      ["infer", "--directory", "/private/tmp/private-project"],
      captured.output,
    ),
    1,
  );
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({ ok: false, code: "REPOSITORY_OPEN_FAILED" }),
  ]);
  assert.doesNotMatch(captured.error[0], /private-project|private directory detail/);
});

test("real invalid repository roots emit the sanitized open failure", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-cli-roots-"));
  const missingRoot = join(owner, "missing");
  const fileRoot = join(owner, "file");
  const directoryRoot = join(owner, "directory");
  const symlinkRoot = join(owner, "symlink");

  try {
    await writeFile(fileRoot, "not a repository\n");
    await mkdir(directoryRoot);
    await symlink(directoryRoot, symlinkRoot, "dir");

    for (const root of [missingRoot, fileRoot, symlinkRoot]) {
      const captured = captureOutput();
      assert.equal(
        await cli.runCli(["infer", "--directory", root], captured.output),
        1,
      );
      assert.deepEqual(captured.standard, []);
      assert.deepEqual(captured.error, [
        JSON.stringify({ ok: false, code: "REPOSITORY_OPEN_FAILED" }),
      ]);
      assert.equal(captured.error[0].includes(root), false);
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("infer, doctor, and diff preserve every fixture path and byte", async () => {
  await withGeneratedFixture(async (directory) => {
    const catalog = assertSuccess(core.createCapabilityCatalogSnapshot(
      core.verifiedCapabilityPackageVersions,
      withCurrentDependencyPolicy(createGenerationRenderingContext()).catalogSnapshot,
    ));
    const operations = [
      {
        kind: "infer",
        expected: await core.inferRepository({
          reader: core.createFileSystemRepositoryReader(directory),
          catalog,
        }),
        exitCode: 0,
      },
      {
        kind: "doctor",
        expected: await core.doctorRepository({
          reader: core.createFileSystemRepositoryReader(directory),
          catalog,
          profiles: createGenerationRenderingContext().profiles,
        }),
        exitCode: 0,
      },
      {
        kind: "diff",
        expected: await core.diffProject({
          reader: core.createFileSystemRepositoryReader(directory),
          catalog,
          profiles: createGenerationRenderingContext().profiles,
        }),
        exitCode: 0,
      },
    ];
    const original = await listTree(directory);

    for (const operation of operations) {
      const captured = captureOutput();
      assert.equal(
        await cli.runCli(
          [operation.kind, "--directory", directory],
          captured.output,
        ),
        operation.exitCode,
      );
      assert.deepEqual(captured.error, []);
      assert.deepEqual(captured.standard, [
        JSON.stringify({
          ok: true,
          command: operation.kind,
          result: operation.expected,
        }),
      ]);
      assert.deepEqual(await listTree(directory), original);
    }
  });
});

test("installed CLI diagnostics ignore changed generation defaults", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-retained-cli-"));
  try {
    for (const profile of ["portfolio", "site", "app"]) {
      const directory = join(owner, profile);
      assertSuccess(await core.generateProject({ request: { profile, projectName: `acme-${profile}`, displayName: `Acme ${profile}` }, destination: directory, verifier: createFakeVerifier() }));
      const recipes = core.profileRecipes.splice(0);
      try {
        for (const kind of ["infer", "doctor", "diff"]) {
          const captured = captureOutput();
          assert.equal(await cli.runCli([kind, "--directory", directory], captured.output), 0);
          assert.deepEqual(captured.error, []);
          const { result } = JSON.parse(captured.standard[0]);
          if (kind === "infer") {
            assert.equal(result.capabilities.find(({ identifier }) => identifier === "standards").category, "confirmed");
          } else {
            assert.deepEqual(result, kind === "doctor" ? { healthy: true, diagnostics: [] } : { equal: true, differences: [] });
          }
        }
      } finally {
        core.profileRecipes.push(...recipes);
      }
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("CLI diagnostics refuse retired installed controls without changing repository bytes", async () => {
  for (const profile of ["portfolio", "site", "app"]) {
    await withGeneratedFixture(async (directory) => {
      const statePath = join(directory, ".egeria/state.json");
      const state = JSON.parse(await readFile(statePath, "utf8"));
      state.installedCapabilities.find(({ identifier }) => identifier === "standards").version = "0.5.0";
      await writeFile(statePath, JSON.stringify(state));
      const before = await listTree(directory);
      for (const kind of ["infer", "doctor", "diff"]) {
        const captured = captureOutput();
        assert.equal(await cli.runCli([kind, "--directory", directory], captured.output), 1);
        assert.deepEqual(captured.standard, []);
        assert.equal(JSON.parse(captured.error[0]).code, "PROJECT_INSPECTION_INVALID");
        assert.deepEqual(await listTree(directory), before);
      }
    }, profile);
  }
});

for (const [label, installed, declared] of [
  ["retired state and declaration", "16.4.1", "16.4.1"],
  ["retired state with current declaration", "16.4.1", "16.5.2"],
  ["current state with retired declaration", "16.5.2", "16.4.1"],
]) {
  test(`CLI diagnostics refuse ${label} before effects`, async () => {
    const owner = await mkdtemp(join(tmpdir(), "egeria-retired-next-cli-"));
    const directory = join(owner, "project");
    try {
      const fixture = generatedFixtureContracts.find(({ identifier }) => identifier === "site");
      assert.ok(fixture);
      await cp(resolve(repositoryRoot, fixture.relativeRoot), directory, { recursive: true });
      const statePath = join(directory, ".egeria/state.json");
      const manifestPath = join(directory, "apps/web/package.json");
      const state = JSON.parse(await readFile(statePath, "utf8"));
      const nextSurface = state.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      assert.equal(nextSurface.fingerprint, fingerprintJsonValue("16.5.2"));
      assert.equal(manifest.dependencies.next, "16.5.2");
      if (installed !== "16.5.2") {
        nextSurface.fingerprint = fingerprintJsonValue(installed);
        await writeFile(statePath, core.serializeStateJson(state));
      }
      if (declared !== "16.5.2") {
        manifest.dependencies.next = declared;
        await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`);
      }
      const before = await listTree(directory);
      const effects = [];
      const run = cli.createCliRunner({
        createVerifier() {
          effects.push("create-verifier");
          throw new Error("private verifier sentinel");
        },
      });
      for (const kind of ["infer", "doctor", "diff"]) {
        const captured = captureOutput();
        assert.equal(await run([kind, "--directory", directory], captured.output), 1, kind);
        assert.deepEqual(captured.standard, [], kind);
        assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "PROJECT_INSPECTION_INVALID" })], kind);
      }
      assert.deepEqual(effects, []);
      assert.deepEqual(await listTree(directory), before);
    } finally {
      await rm(owner, { recursive: true, force: true });
    }
  });
}

test("doctor and diff return exit one for diagnosed repository drift", async () => {
  await withGeneratedFixture(async (directory) => {
    await writeFile(join(directory, "pnpm-lock.yaml"), "drift\n");

    for (const kind of ["doctor", "diff"]) {
      const captured = captureOutput();
      assert.equal(
        await cli.runCli([kind, "--directory", directory], captured.output),
        1,
      );
      assert.deepEqual(captured.error, []);
      assert.equal(JSON.parse(captured.standard[0]).command, kind);
    }
  });
});

test("plan-add emits the complete approval-required envelope after two matching inspections", async () => {
  await withGeneratedFixture(async (directory) => {
  const inspection = cleanGitInspection();
  const inspections = [inspection, structuredClone(inspection)];
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader: () =>
      core.createFileSystemRepositoryReader(
        directory,
      ),
    inspectGitWorktree: () => Promise.resolve(inspections.shift()),
    inspectGitCreateTargets: () => Promise.resolve({ ok: true }),
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(planAddArguments("/private/ignored-input"), captured.output),
    0,
  );
  assert.deepEqual(inspections, []);
  assert.deepEqual(captured.error, []);
  const emitted = JSON.parse(captured.standard[0]);
  assert.match(emitted.result.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(emitted, {
    ok: true,
    command: "plan-add",
    result: expectedAdditionPlan(
      "portfolio",
      inspection.identity.revision,
      emitted.result.planFingerprint,
      "popup",
      true,
    ),
  });
  assert.doesNotMatch(
    captured.standard[0],
    /private-planning-destination|calendly\.com|refs\/heads|generated-common/u,
  );
  });
});

test("plan-remove emits the complete approval-required plan after two matching inspections", async () => {
  await withGeneratedCalendlyFixture("portfolio", async (directory) => {
    const inspection = cleanGitInspection();
    const inspections = [inspection, structuredClone(inspection)];
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      inspectGitWorktree: () => Promise.resolve(inspections.shift()),
      inspectGitRepositoryInventory: () =>
        Promise.resolve({
          ok: true,
          value: { entries: [], truncated: false },
        }),
    });
    const captured = captureOutput();

    assert.equal(
      await runCli(
        planRemoveArguments("/private/ignored-input"),
        captured.output,
      ),
      0,
    );
    assert.deepEqual(inspections, []);
    assert.deepEqual(captured.error, []);
    const emitted = JSON.parse(captured.standard[0]);
    assert.match(emitted.plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
    assert.deepEqual(emitted, {
      ok: true,
      command: "plan-remove",
      plan: expectedRemovalPlan(
        "portfolio",
        inspection.identity.revision,
        emitted.plan.planFingerprint,
        manualRemovalReviewRequirements,
        true,
      ),
    });
    assert.doesNotMatch(
      captured.standard[0],
      /private-planning-destination|calendly\.com|refs\/heads|generated-common/u,
    );
  });
});

test("plan-profile-transition emits the exact plan after stable Git and target checks", async () => {
  await withGeneratedFixture(async (directory) => {
    const inspection = cleanGitInspection();
    const inspections = [inspection, structuredClone(inspection)];
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      planProfileTransition: input => core.planProfileTransition({ ...input, inspectCreateTargets: async () => ({ ok: true }), inspectWorktree: async () => input.git }),
      inspectGitWorktree: () => Promise.resolve(inspections.shift()),
      inspectGitCreateTargets: ({ paths }) => {
        assert.ok(paths.includes("apps/web/app/api/health/route.ts"));
        assert.ok(paths.includes("apps/web/tests/integration/health-worker.test.ts"));
        return Promise.resolve({ ok: true });
      },
    });
    const direct = await core.planProfileTransition({
      reader: core.createFileSystemRepositoryReader(directory),
      git: inspection,
      toProfile: "app",
      inspectCreateTargets: async () => ({ ok: true }),
      inspectWorktree: async () => inspection,
    });
    assert.equal(direct.ok, true, JSON.stringify(direct));
    const before = await listTree(directory);
    const captured = captureOutput();

    assert.equal(
      await runCli(
        planProfileTransitionArguments("/private/ignored-input", "app"),
        captured.output,
      ),
      0,
      captured.error.join("\n"),
    );
    assert.deepEqual(inspections, []);
    assert.deepEqual(captured.error, []);
    assert.deepEqual(JSON.parse(captured.standard[0]), {
      ok: true,
      command: "plan-profile-transition",
      plan: direct.value,
    });
    assert.deepEqual(await listTree(directory), before);
    assert.doesNotMatch(
      captured.standard[0],
      /ignored-input|refs\/heads|generated-common|generated-worktree|acme-portfolio/u,
    );
  }, "site");
});

test("plan-profile-transition contains Git, target, planner, and reader refusals", async () => {
  await withGeneratedFixture(async (directory) => {
    const cases = [
      {
        name: "dirty Git",
        inspections: [{ ok: false, code: "GIT_WORKTREE_DIRTY" }],
        code: "GIT_WORKTREE_DIRTY",
      },
      {
        name: "identity changed",
        inspections: [
          cleanGitInspection(),
          cleanGitInspection({
            attachedRef: "refs/heads/changed-transition",
          }),
        ],
        code: "GIT_WORKTREE_CHANGED",
      },
    ];

    for (const fixture of cases) {
      const inspections = structuredClone(fixture.inspections);
      const runCli = cli.createCliRunner({
        createVerifier: createFakeVerifier,
        createReader: () => core.createFileSystemRepositoryReader(directory),
      planProfileTransition: input => core.planProfileTransition({ ...input, inspectCreateTargets: async () => ({ ok: true }), inspectWorktree: async () => input.git }),
        inspectGitCreateTargets: () => Promise.resolve({ ok: true }),
        inspectGitWorktree: () => Promise.resolve(inspections.shift()),
      });
      const captured = captureOutput();
      assert.equal(
        await runCli(
          planProfileTransitionArguments(directory, "app"),
          captured.output,
        ),
        1,
        fixture.name,
      );
      assert.deepEqual(captured.standard, [], fixture.name);
      assert.deepEqual(captured.error, [
        JSON.stringify({
          ok: false,
          command: "plan-profile-transition",
          code: fixture.code,
          recovery: "not-required",
        }),
      ]);
    }

    const targetRunner = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      planProfileTransition: input => core.planProfileTransition({ ...input, inspectCreateTargets: async () => ({ ok: true }), inspectWorktree: async () => input.git }),
      inspectGitCreateTargets: () =>
        Promise.resolve({
          ok: false,
          code: "PROFILE_TRANSITION_ACTION_CONFLICT",
        }),
      inspectGitWorktree: () => Promise.resolve(cleanGitInspection()),
    });
    const target = captureOutput();
    assert.equal(
      await targetRunner(
        planProfileTransitionArguments(directory, "app"),
        target.output,
      ),
      1,
    );
    assert.deepEqual(target.error, [
      JSON.stringify({
        ok: false,
        command: "plan-profile-transition",
        code: "PROFILE_TRANSITION_ACTION_CONFLICT",
        recovery: "not-required",
      }),
    ]);

    const plannerRunner = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      planProfileTransition: () => {
        throw new Error("private planner failure");
      },
      inspectGitWorktree: () => Promise.resolve(cleanGitInspection()),
    });
    const planner = captureOutput();
    assert.equal(
      await plannerRunner(
        planProfileTransitionArguments(directory, "app"),
        planner.output,
      ),
      1,
    );
    assert.deepEqual(planner.error, [
      JSON.stringify({
        ok: false,
        command: "plan-profile-transition",
        code: "REPOSITORY_OPEN_FAILED",
        recovery: "not-required",
      }),
    ]);
    assert.doesNotMatch(planner.error[0], /private planner failure/u);
  }, "site");
});

test("plan-remove reports exact absence and contains final identity changes", async () => {
  await withGeneratedFixture(async (directory) => {
    const inspection = cleanGitInspection();
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      inspectGitWorktree: () => Promise.resolve(structuredClone(inspection)),
    });
    const captured = captureOutput();

    assert.equal(
      await runCli(
        planRemoveArguments("/private/ignored-input"),
        captured.output,
      ),
      1,
    );
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [
      JSON.stringify({
        ok: false,
        command: "plan-remove",
        code: "CAPABILITY_NOT_INSTALLED",
        capability: "booking-calendly",
      }),
    ]);
  });

  await withGeneratedFixture(async (directory) => {
    const inspections = [
      cleanGitInspection(),
      cleanGitInspection({
        revision: "1111111111111111111111111111111111111111",
      }),
    ];
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      inspectGitWorktree: () => Promise.resolve(inspections.shift()),
    });
    const captured = captureOutput();

    assert.equal(
      await runCli(
        planRemoveArguments("/private/ignored-input"),
        captured.output,
      ),
      1,
    );
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [
      JSON.stringify({
        ok: false,
        command: "plan-remove",
        code: "GIT_WORKTREE_CHANGED",
      }),
    ]);
  });

  await withGeneratedCalendlyFixture("portfolio", async (directory) => {
    const inspections = [
      cleanGitInspection(),
      cleanGitInspection({
        revision: "1111111111111111111111111111111111111111",
      }),
    ];
    let inventoryInspections = 0;
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () => core.createFileSystemRepositoryReader(directory),
      inspectGitWorktree: () => Promise.resolve(inspections.shift()),
      inspectGitRepositoryInventory: () => {
        inventoryInspections += 1;
        return Promise.resolve({
          ok: true,
          value: { entries: [], truncated: false },
        });
      },
    });
    const captured = captureOutput();

    assert.equal(
      await runCli(
        planRemoveArguments("/private/ignored-input"),
        captured.output,
      ),
      1,
    );
    assert.equal(inventoryInspections, 1);
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [
      JSON.stringify({
        ok: false,
        command: "plan-remove",
        code: "GIT_WORKTREE_CHANGED",
      }),
    ]);
  });
});

test("plan-remove maps Git and repository failures without disclosing internals", async () => {
  const gitRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    inspectGitWorktree: () =>
      Promise.resolve({ ok: false, code: "GIT_WORKTREE_DIRTY" }),
  });
  const gitFailure = captureOutput();
  assert.equal(
    await gitRunner(
      planRemoveArguments("/private/ignored-input"),
      gitFailure.output,
    ),
    1,
  );
  assert.deepEqual(gitFailure.standard, []);
  assert.deepEqual(gitFailure.error, [
    JSON.stringify({
      ok: false,
      command: "plan-remove",
      code: "GIT_WORKTREE_DIRTY",
    }),
  ]);

  const readerRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader: () => ({
      readText() {
        throw new Error("private repository reader failure");
      },
    }),
    inspectGitWorktree: () => Promise.resolve(cleanGitInspection()),
  });
  const readerFailure = captureOutput();
  assert.equal(
    await readerRunner(
      planRemoveArguments("/private/ignored-input"),
      readerFailure.output,
    ),
    1,
  );
  assert.deepEqual(readerFailure.standard, []);
  assert.deepEqual(readerFailure.error, [
    JSON.stringify({
      ok: false,
      command: "plan-remove",
      code: "REPOSITORY_OPEN_FAILED",
    }),
  ]);
  assert.doesNotMatch(readerFailure.error[0], /private repository reader/u);
});

test("apply-add forwards exact approval inputs and emits only the bounded result", async () => {
  const calls = [];
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const value = {
    status: "verified-final-diff-approval-required",
    baseRevision: "abcdef0123456789abcdef0123456789abcdef01",
    capability: { identifier: "booking-calendly", version: "0.2.0" },
    migration: "add-booking-calendly-0-2-0",
    changedPaths: [".egeria/project.yaml", ".egeria/state.json"],
    verificationChecks: core.capabilityAdditionVerificationChecks,
  };
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityAddition(input) {
      calls.push(input);
      return Promise.resolve({ ok: true, value });
    },
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(
      applyAddArguments("/private/transaction", fingerprint),
      captured.output,
    ),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].root, resolve("/private/transaction"));
  assert.equal(calls[0].capability, "booking-calendly");
  assert.deepEqual(calls[0].settings, planSettings);
  assert.equal(calls[0].approvedPlanFingerprint, fingerprint);
  assert.equal(typeof calls[0].verifier.verifyInIsolatedCopy, "function");
  assert.deepEqual(captured.error, []);
  assert.deepEqual(captured.standard, [
    JSON.stringify({ ok: true, command: "apply-add", result: value }),
  ]);
  assert.doesNotMatch(
    captured.standard[0],
    /private-planning-destination|calendly\.com|refs\/heads/u,
  );
});

test("apply-add contains refusal and recovery details without leaking internals", async () => {
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityAddition: () =>
      Promise.resolve({
        ok: false,
        code: "CAPABILITY_VERIFICATION_FAILED",
        phase: "verify",
        recovery: "inspect-worktree",
        privateDetail: "must not escape",
      }),
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(applyAddArguments("/private/transaction"), captured.output),
    1,
  );
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({
      ok: false,
      command: "apply-add",
      code: "CAPABILITY_VERIFICATION_FAILED",
      phase: "verify",
      recovery: "inspect-worktree",
    }),
  ]);
  assert.doesNotMatch(captured.error[0], /must not escape|calendly\.com/u);
});

test("apply-add conservatively contains a rejected executor promise", async () => {
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityAddition: () =>
      Promise.reject(new Error("private executor failure")),
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(applyAddArguments("/private/transaction"), captured.output),
    1,
  );
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({
      ok: false,
      command: "apply-add",
      code: "CAPABILITY_EXECUTION_FAILED",
      phase: "precondition",
      recovery: "inspect-worktree",
    }),
  ]);
  assert.doesNotMatch(
    captured.error[0],
    /private executor failure|calendly\.com/u,
  );
});

test("apply-remove forwards exact approval inputs and emits only the bounded result", async () => {
  const calls = [];
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const value = {
    status: "verified-final-diff-approval-required",
    baseRevision: "abcdef0123456789abcdef0123456789abcdef01",
    capability: { identifier: "booking-calendly", version: "0.2.0" },
    migration: "remove-booking-calendly-0-2-0",
    changedPaths: [".egeria/project.yaml", ".egeria/state.json"],
    preservedPaths: [],
    verificationChecks: core.capabilityRemovalVerificationChecks,
  };
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityRemoval(input) {
      calls.push(input);
      return Promise.resolve({ ok: true, value });
    },
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(
      applyRemoveArguments("/private/transaction", fingerprint),
      captured.output,
    ),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].root, resolve("/private/transaction"));
  assert.equal(calls[0].capability, "booking-calendly");
  assert.equal(calls[0].approvedPlanFingerprint, fingerprint);
  assert.equal(typeof calls[0].verifier.verifyInIsolatedCopy, "function");
  assert.deepEqual(captured.error, []);
  assert.deepEqual(captured.standard, [
    JSON.stringify({ ok: true, command: "apply-remove", result: value }),
  ]);
});

test("apply-remove contains ordinary failure details and emits exact absence", async () => {
  const ordinaryRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityRemoval: () =>
      Promise.resolve({
        ok: false,
        code: "CAPABILITY_VERIFICATION_FAILED",
        phase: "verify",
        recovery: "inspect-worktree",
        privateDetail: "must not escape",
      }),
  });
  const ordinary = captureOutput();
  assert.equal(
    await ordinaryRunner(
      applyRemoveArguments("/private/transaction"),
      ordinary.output,
    ),
    1,
  );
  assert.deepEqual(ordinary.standard, []);
  assert.deepEqual(ordinary.error, [
    JSON.stringify({
      ok: false,
      command: "apply-remove",
      code: "CAPABILITY_VERIFICATION_FAILED",
      phase: "verify",
      recovery: "inspect-worktree",
    }),
  ]);
  assert.doesNotMatch(ordinary.error[0], /must not escape|calendly\.com/u);

  const absentRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityRemoval: () =>
      Promise.resolve({
        ok: false,
        code: "CAPABILITY_NOT_INSTALLED",
        phase: "precondition",
        recovery: "not-required",
      }),
  });
  const absent = captureOutput();
  assert.equal(
    await absentRunner(
      applyRemoveArguments("/private/transaction"),
      absent.output,
    ),
    1,
  );
  assert.deepEqual(absent.standard, []);
  assert.deepEqual(absent.error, [
    JSON.stringify({
      ok: false,
      command: "apply-remove",
      code: "CAPABILITY_NOT_INSTALLED",
      capability: "booking-calendly",
    }),
  ]);
});

test("apply-remove conservatively contains a rejected executor promise", async () => {
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyCapabilityRemoval: () =>
      Promise.reject(new Error("private executor failure")),
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(
      applyRemoveArguments("/private/transaction"),
      captured.output,
    ),
    1,
  );
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({
      ok: false,
      command: "apply-remove",
      code: "CAPABILITY_EXECUTION_FAILED",
      phase: "precondition",
      recovery: "inspect-worktree",
    }),
  ]);
  assert.doesNotMatch(captured.error[0], /private executor failure|calendly\.com/u);
});

test("apply-remove reports exact transformation mutation and recovery evidence", async () => {
  for (const fixture of [
    {
      recovery: "not-required",
      mutate() {},
      expected: "before\n",
    },
    {
      recovery: "inspect-worktree",
      mutate(repository) {
        repository.source = "retained prefix\n";
      },
      expected: "retained prefix\n",
    },
  ]) {
    const repository = { source: "before\n" };
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      applyCapabilityRemoval: () => {
        fixture.mutate(repository);
        return Promise.resolve({
          ok: false,
          code: "CAPABILITY_TRANSFORM_FAILED",
          phase: "transform",
          recovery: fixture.recovery,
        });
      },
    });
    const captured = captureOutput();
    assert.equal(
      await runCli(
        applyRemoveArguments("/private/transaction"),
        captured.output,
      ),
      1,
    );
    assert.equal(repository.source, fixture.expected);
    assert.deepEqual(captured.standard, []);
    assert.deepEqual(captured.error, [
      JSON.stringify({
        ok: false,
        command: "apply-remove",
        code: "CAPABILITY_TRANSFORM_FAILED",
        phase: "transform",
        recovery: fixture.recovery,
      }),
    ]);
  }
});

test("apply-profile-transition forwards exact approval and emits bounded success or refusal envelopes", async () => {
  const calls = [];
  const fingerprint = `sha256:${"b".repeat(64)}`;
  const value = {
    status: "verified-final-diff-approval-required",
    baseRevision: "abcdef0123456789abcdef0123456789abcdef01",
    transition: {
      fromProfile: "portfolio",
      fromRecipeVersion: "0.10.0",
      toProfile: "site",
      toRecipeVersion: "0.10.0",
    },
    migration: "transition-portfolio-0-10-0-to-site-0-10-0",
    changedPaths: [
      ".egeria/migrations.jsonl",
      ".egeria/project.yaml",
      ".egeria/state.json",
    ],
    verificationChecks: core.profileTransitionVerificationChecks,
  };
  const runCli = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    applyProfileTransition(input) {
      calls.push(input);
      return Promise.resolve({ ok: true, value });
    },
  });
  const captured = captureOutput();

  assert.equal(
    await runCli(
      applyProfileTransitionArguments(
        "/private/profile-transition-worktree",
        fingerprint,
      ),
      captured.output,
    ),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].root, resolve("/private/profile-transition-worktree"));
  assert.equal(calls[0].toProfile, "site");
  assert.equal(calls[0].approvedPlanFingerprint, fingerprint);
  assert.equal(typeof calls[0].verifier.verifyInIsolatedCopy, "function");
  assert.deepEqual(captured.error, []);
  assert.deepEqual(captured.standard, [
    JSON.stringify({
      ok: true,
      command: "apply-profile-transition",
      result: value,
    }),
  ]);
  assert.doesNotMatch(
    captured.standard[0],
    /profile-transition-worktree|refs\/heads|\.git\/worktrees|private executor/u,
  );

  for (const fixture of [
    {
      invoke: () =>
        Promise.resolve({
          ok: false,
          code: "PROFILE_TRANSITION_VERIFICATION_FAILED",
          phase: "verify",
          recovery: "inspect-worktree",
          privateDetail: "private executor detail",
        }),
      expectedCode: "PROFILE_TRANSITION_VERIFICATION_FAILED",
      expectedPhase: "verify",
    },
    {
      invoke: () => Promise.reject(new Error("private executor rejection")),
      expectedCode: "PROFILE_TRANSITION_EXECUTION_FAILED",
      expectedPhase: "precondition",
    },
  ]) {
    const refusalRunner = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      applyProfileTransition: fixture.invoke,
    });
    const refusal = captureOutput();
    assert.equal(
      await refusalRunner(
        applyProfileTransitionArguments("/private/profile-transition-worktree"),
        refusal.output,
      ),
      1,
    );
    assert.deepEqual(refusal.standard, []);
    assert.deepEqual(refusal.error, [
      JSON.stringify({
        ok: false,
        command: "apply-profile-transition",
        code: fixture.expectedCode,
        phase: fixture.expectedPhase,
        recovery: "inspect-worktree",
      }),
    ]);
    assert.doesNotMatch(
      refusal.error[0],
      /profile-transition-worktree|private executor|refs\/heads|\.git\/worktrees/u,
    );
  }
});

test("plan-add contains final inspection changes and never leaks a completed plan", async () => {
  await withGeneratedFixture(async (directory) => {
  const initial = cleanGitInspection();
  const finalCases = [
    {
      name: "revision changed",
      final: cleanGitInspection({
        revision: "1111111111111111111111111111111111111111",
      }),
      code: "GIT_WORKTREE_CHANGED",
    },
    {
      name: "attached ref changed",
      final: cleanGitInspection({ attachedRef: "refs/heads/other-change" }),
      code: "GIT_WORKTREE_CHANGED",
    },
    {
      name: "Git directory changed",
      final: cleanGitInspection({
        gitDirectory: "/private/generated-common/.git/worktrees/replaced",
      }),
      code: "GIT_WORKTREE_CHANGED",
    },
    {
      name: "common directory changed",
      final: cleanGitInspection({
        commonDirectory: "/private/replaced-common/.git",
      }),
      code: "GIT_WORKTREE_CHANGED",
    },
    {
      name: "clean worktree became dirty",
      final: { ok: false, code: "GIT_WORKTREE_DIRTY" },
      code: "GIT_WORKTREE_DIRTY",
    },
    {
      name: "operation began",
      final: { ok: false, code: "GIT_OPERATION_IN_PROGRESS" },
      code: "GIT_OPERATION_IN_PROGRESS",
    },
    {
      name: "conflict appeared",
      final: { ok: false, code: "GIT_WORKTREE_CONFLICTED" },
      code: "GIT_WORKTREE_CONFLICTED",
    },
    {
      name: "inspection timed out",
      final: { ok: false, code: "GIT_WORKTREE_IDENTITY_INVALID" },
      code: "GIT_WORKTREE_IDENTITY_INVALID",
    },
  ];

  for (const fixture of finalCases) {
    const inspections = [structuredClone(initial), fixture.final];
    const runCli = cli.createCliRunner({
      createVerifier: createFakeVerifier,
      createReader: () =>
        core.createFileSystemRepositoryReader(
          directory,
        ),
      inspectGitWorktree: () => Promise.resolve(inspections.shift()),
      inspectGitCreateTargets: () => Promise.resolve({ ok: true }),
    });
    const captured = captureOutput();

    assert.equal(
      await runCli(planAddArguments("/private/ignored-input"), captured.output),
      1,
      fixture.name,
    );
    assert.deepEqual(captured.standard, [], fixture.name);
    assert.deepEqual(
      captured.error,
      [
        JSON.stringify({
          ok: false,
          command: "plan-add",
          code: fixture.code,
        }),
      ],
      fixture.name,
    );
    assert.doesNotMatch(
      captured.error[0],
      /approval-required|private-planning-destination|refs\/heads|generated-common/u,
      fixture.name,
    );
  }

  const inspections = [structuredClone(initial), "throw"];
  const throwingRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader: () =>
      core.createFileSystemRepositoryReader(
        directory,
      ),
    inspectGitCreateTargets: () => Promise.resolve({ ok: true }),
    inspectGitWorktree() {
      const next = inspections.shift();
      if (next === "throw") {
        throw new Error("private Git failure");
      }
      return Promise.resolve(next);
    },
  });
  const captured = captureOutput();
  assert.equal(
    await throwingRunner(
      planAddArguments("/private/ignored-input"),
      captured.output,
    ),
    1,
  );
  assert.deepEqual(captured.standard, []);
  assert.deepEqual(captured.error, [
    JSON.stringify({
      ok: false,
      command: "plan-add",
      code: "GIT_WORKTREE_IDENTITY_INVALID",
    }),
  ]);
  assert.doesNotMatch(captured.error[0], /private Git failure|approval-required/u);

  const readerFailureRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader: () => ({
      readText() {
        throw new Error("private repository reader failure");
      },
    }),
    inspectGitCreateTargets: () => Promise.resolve({ ok: true }),
    inspectGitWorktree: () => Promise.resolve(structuredClone(initial)),
  });
  const readerFailure = captureOutput();
  assert.equal(
    await readerFailureRunner(
      planAddArguments("/private/ignored-input"),
      readerFailure.output,
    ),
    1,
  );
  assert.deepEqual(readerFailure.standard, []);
  assert.deepEqual(readerFailure.error, [
    JSON.stringify({
      ok: false,
      command: "plan-add",
      code: "REPOSITORY_OPEN_FAILED",
    }),
  ]);
  assert.doesNotMatch(
    readerFailure.error[0],
    /private repository reader failure|approval-required/u,
  );

  const ignoredTargetRunner = cli.createCliRunner({
    createVerifier: createFakeVerifier,
    createReader: () =>
      core.createFileSystemRepositoryReader(
        directory,
      ),
    inspectGitCreateTargets: () =>
      Promise.resolve({ ok: false, code: "CAPABILITY_ACTION_CONFLICT" }),
    inspectGitWorktree: () => Promise.resolve(structuredClone(initial)),
  });
  const ignoredTarget = captureOutput();
  assert.equal(
    await ignoredTargetRunner(
      planAddArguments("/private/ignored-input"),
      ignoredTarget.output,
    ),
    1,
  );
  assert.deepEqual(ignoredTarget.standard, []);
  assert.deepEqual(ignoredTarget.error, [
    JSON.stringify({
      ok: false,
      command: "plan-add",
      code: "CAPABILITY_ACTION_CONFLICT",
    }),
  ]);
  });
});

async function executeGit(root, arguments_, readOnly = false) {
  const globalOptions = readOnly
    ? [
        "--no-optional-locks",
        "--no-replace-objects",
        "--no-lazy-fetch",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
      ]
    : [];

  return new Promise((resolveResult, rejectResult) => {
    execFile(
      "git",
      [...globalOptions, ...arguments_],
      {
        cwd: root,
        encoding: "buffer",
        env: { PATH: process.env.PATH },
        maxBuffer: 1024 * 1024,
        timeout: 10_000,
      },
      (error, stdout) => {
        if (error === null) {
          resolveResult(new Uint8Array(stdout));
        } else {
          rejectResult(error);
        }
      },
    );
  });
}

async function withGitFixture(name, run, options = {}) {
  const cohort = lifecycleCohorts.find(({ generation }) => generation === options.generation) ?? lifecycleCohorts[0];
  const createdOwner = await mkdtemp(join(tmpdir(), "egeria-plan-add-cli-"));
  const owner = await realpath(createdOwner);
  const ownerStats = await lstat(owner, { bigint: true });
  const primary = join(owner, "primary");
  const linked = join(owner, "linked");

  try {
    if (options.renderingContext !== undefined) {
      assert.deepEqual(options.renderingContext, core.createApplicationEnvironmentRenderingContext());
      const created = await executeEnvironmentBuilt([
        "create", "--profile", name, "--name", `acme-${name}`,
        "--display-name", `Acme ${name}`, "--directory", primary,
        ...(options.multilingual === true ? ["--multilingual"] : []),
        ...(options.bookingCalendly === undefined ? [] : ["--booking-calendly", "--calendly-mode", options.bookingCalendly.mode]),
        ...(options.contactFormWeb3Forms === true ? ["--contact-form-web3forms"] : []),
        ...(options.analytics === undefined ? [] : environmentAnalyticsOptions),
      ]);
      assert.equal(created.exitCode, 0, created.stderr);
      assert.equal(JSON.parse(created.stdout).profile, name);
    } else if (
      options.generationRequest === undefined &&
      options.analytics === undefined &&
      options.bookingCalendly === undefined &&
      options.multilingual !== true
    ) {
      const contract = generatedFixtureContracts.find(({ identifier }) => identifier === name);
      if (cohort && contract) assert.equal(typeof cohort[contract.profile], "string", "test cohort must support the requested fixture");
      const fixtureRoot = contract?.relativeRoot;
      assert.notEqual(fixtureRoot, undefined);
      if (options.archivedFixture === true) {
        for (const [path, content] of await readArchivedGeneratedFixture(name)) {
          const destination = join(primary, path);
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, content, { flag: "wx" });
        }
      } else {
        await cp(resolve(repositoryRoot, fixtureRoot), primary, { recursive: true });
      }
    } else {
      assertSuccess(
        await core.generateProject({
          request: {
            profile: name,
            projectName: `acme-${name}`,
            displayName: `Acme ${name}`,
            ...(options.bookingCalendly === undefined
              ? {}
              : { bookingCalendly: options.bookingCalendly }),
            ...(options.analytics === undefined
              ? {}
              : { analytics: options.analytics }),
            ...(options.multilingual === true ? { multilingual: true } : {}),
            ...options.generationRequest,
          },
          destination: primary,
          verifier: options.verifier ?? createFakeVerifier(),
        }),
      );
    }
    if (options.preparePrimary !== undefined) {
      await options.preparePrimary(primary);
    }
    await executeGit(owner, ["init", "--initial-branch=main", primary]);
    await executeGit(primary, ["config", "user.name", "CLI Plan Test"]);
    await executeGit(primary, [
      "config",
      "user.email",
      "cli-plan@example.test",
    ]);
    await executeGit(primary, ["add", "-A"]);
    await executeGit(primary, ["commit", "-m", "fixture"]);
    await executeGit(primary, [
      "worktree",
      "add",
      "-b",
      options.branch ?? "plan-add-test",
      linked,
    ]);
    await run({ linked, primary });
  } finally {
    const currentStats = await lstat(owner, { bigint: true });
    assert.equal(currentStats.isDirectory(), true);
    assert.equal(currentStats.isSymbolicLink(), false);
    assert.equal(currentStats.dev, ownerStats.dev);
    assert.equal(currentStats.ino, ownerStats.ino);
    await rm(owner, { recursive: true, force: false });
  }
}

test("compiled retired recipe lifecycle and diagnostic commands refuse without writes", async () => {
  for (const name of ["portfolio-0.11.1", "site-0.12.1", "app-0.2.1", "portfolio-0.11.3", "portfolio-calendly-0.11.3", "portfolio-email-0.11.3"]) {
    const control = JSON.parse(await readFile(resolve(repositoryRoot, `packages/builder-core/tests/fixtures/retired-recipes/${name}.json`), "utf8"));
    const profile = control.project.originProfile;
    for (const variant of Object.values(control.variants)) {
      await withGitFixture(profile, async ({ linked }) => {
        const before = await gitRepositorySnapshot(linked);
        for (const command of ["plan-add", "plan-remove", "apply-add", "apply-remove", "plan-profile-transition", "apply-profile-transition"]) {
          const subject = command.endsWith("profile-transition") ? ["--to-profile", "app"] : ["--capability", "multilingual"];
          const result = await executeBuilt([command, "--directory", linked, ...subject, ...(command.startsWith("apply") ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])]);
          assert.equal(result.exitCode, 1, result.stdout);
          assert.equal(JSON.parse(result.stderr).code, command.endsWith("profile-transition") ? "PROJECT_STATE_INCOMPATIBLE" : "PROJECT_INSPECTION_INVALID", result.stderr);
          assert.deepEqual(await gitRepositorySnapshot(linked), before);
        }
        for (const command of ["infer", "doctor", "diff"]) {
          const result = await executeBuilt([command, "--directory", linked]);
          assert.equal(result.exitCode, 1);
          assert.deepEqual(JSON.parse(result.stderr), { ok: false, code: "PROJECT_INSPECTION_INVALID" });
          assert.equal(result.stdout, "");
          assert.deepEqual(await gitRepositorySnapshot(linked), before);
        }
      }, {
        generation: "current",
        async preparePrimary(directory) {
          await writeFile(join(directory, ".egeria/project.yaml"), control.projectYaml);
          await writeFile(join(directory, ".egeria/state.json"), JSON.stringify(variant.state));
        },
      });
    }
  }
});


async function operationSnapshot(root) {
  const states = [];

  for (const marker of [
    "MERGE_HEAD",
    "rebase-merge",
    "rebase-apply",
    "REVERT_HEAD",
    "CHERRY_PICK_HEAD",
    "sequencer",
  ]) {
    const pathOutput = await executeGit(
      root,
      ["rev-parse", "--git-path", marker],
      true,
    );
    const path = Buffer.from(pathOutput).toString("utf8").trim();

    try {
      const stats = await lstat(path);
      states.push({
        marker,
        kind: stats.isSymbolicLink()
          ? "symlink"
          : stats.isDirectory()
            ? "directory"
            : "file",
        ...(stats.isFile()
          ? { content: (await readFile(path)).toString("base64") }
          : {}),
      });
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
        throw error;
      }
    }
  }

  return states;
}

async function gitRepositorySnapshot(root) {
  const [head, refs, status, indexVisibility, tree, operations] = await Promise.all([
    executeGit(root, ["rev-parse", "HEAD"], true),
    executeGit(root, ["show-ref"], true),
    executeGit(
      root,
      ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
      true,
    ),
    executeGit(root, ["ls-files", "-v", "-z"], true),
    listTree(root, { omitGitMetadata: true }),
    operationSnapshot(root),
  ]);

  return {
    head,
    refs,
    status,
    indexVisibility,
    tree,
    operations,
  };
}

function withoutSharedRefs(snapshot) {
  return {
    head: snapshot.head,
    status: snapshot.status,
    indexVisibility: snapshot.indexVisibility,
    tree: snapshot.tree,
    operations: snapshot.operations,
  };
}

async function assertExactInstalledAgreement(root, options = {}) {
  const projectSource = await readFile(join(root, ".egeria/project.yaml"), "utf8");
  const stateSource = await readFile(join(root, ".egeria/state.json"), "utf8");
  const project = core.parseProjectYaml(projectSource);
  const state = core.parseStateJson(stateSource);
  const snapshot = await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(root));
  const catalog = snapshot.ok ? { ok: true, value: snapshot.value.catalog } : snapshot;
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.equal(catalog.ok, true);
  const inference = await core.inferRepository({
    reader: core.createFileSystemRepositoryReader(root),
    catalog: catalog.value,
  });
  const desired = [...project.value.selectedCapabilities].sort();
  const installed = state.value.installedCapabilities
    .map(({ identifier }) => identifier)
    .sort();
  const confirmed = inference.capabilities
    .filter(({ category }) => category === "confirmed")
    .map(({ identifier }) => identifier)
    .sort();
  assert.deepEqual(installed, desired);
  assert.deepEqual(confirmed, desired);
  assert.equal(inference.state.kind, "valid");
  assert.equal(core.serializeStateJson(inference.state.value), stateSource);
  for (const evidence of inference.capabilities.filter(
    ({ identifier }) => !desired.includes(identifier),
  )) {
    if (evidence.probes.every(({ status }) => status === "missing")) {
      continue;
    }
    assert.equal(evidence.identifier, "booking-calendly");
    assert.equal(options.allowPreservedCalendly, true);
    assert.equal(
      evidence.probes.every(
        ({ path, status }) =>
          status === "missing" ||
          (status === "present" && state.value.ejections.includes(path)),
      ),
      true,
    );
  }
}

async function commitAll(root, message) {
  await executeGit(root, ["add", "-A"]);
  await executeGit(root, ["commit", "-m", message]);
}

async function replaceFakeLockfileWithFixture(root, profile) {
  const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
  assert.equal(project.originProfile, profile);
  const manifest = JSON.parse(await readFile(join(root, "apps/web/package.json"), "utf8"));
  const workspace = await readFile(join(root, "pnpm-workspace.yaml"));
  const version = resolveRecipeLockfileVersion(project, manifest, workspace);
  assert.notEqual(version, undefined);
  const lockfile = new Uint8Array(await readFile(createRecipeLockfileUrl(version)));
  await writeFile(join(root, "pnpm-lock.yaml"), lockfile);
  const statePath = join(root, ".egeria/state.json");
  const state = core.parseStateJson(await readFile(statePath, "utf8"));
  assert.equal(state.ok, true);
  await writeFile(
    statePath,
    core.serializeStateJson({
      ...state.value,
      managedSurfaces: state.value.managedSurfaces.map((surface) =>
        surface.identifier === "builder-dependency-lockfile"
          ? {
              ...surface,
              fingerprint: core.fingerprintFileContent(lockfile),
            }
          : surface,
      ),
    }),
  );
}

const compiledWaitOperations = new Map([
  ["create", "create"],
  ["apply-add", "addition"],
  ["apply-remove", "removal"],
  ["apply-profile-transition", "transition"],
]);

async function observeCompiledWait(arguments_, environment, execute) {
  const operation = compiledWaitOperations.get(arguments_[0]);
  if (process.env.EGERIA_KERNEL_WAIT_TIMINGS !== "1" || operation === undefined) return execute();
  const launcher = Object.keys(environment).some(key => key.toUpperCase() === "PATH") ? "controlled" : "ordinary";
  const started = performance.now();
  let succeeded = false;
  try {
    const result = await execute();
    succeeded = result.exitCode === 0;
    return result;
  } finally {
    console.log("EGERIA_KERNEL_WAIT " + operation + " " + launcher + " " +
      (succeeded ? "success" : "refused-or-failed") + " " + Math.round(performance.now() - started));
  }
}

function executeBuilt(arguments_, environment = {}) {
  return observeCompiledWait(arguments_, environment, () =>
    executeNode([resolve(packageRoot, "dist/index.js"), ...arguments_], environment));
}

const routingSpecificationPath = "apps/web/tests/e2e/site-routing.spec.ts";

async function expectedRoutingSpecification(project, retained) {
  const multilingual = project.selectedCapabilities.includes("multilingual");
  const source = multilingual ? "multilingual/application-environments/" : "site/application-environments/";
  const directory = retained ? "retained-routing-specification/" : "";
  const mode = multilingual ? "site/" : "";
  const template = await readFile(resolve(repositoryRoot, "packages/builder-core/templates", `${source}${directory}${mode}${routingSpecificationPath}.template`), "utf8");
  return Buffer.from(template.replace("{{displayNameJson}}", () => JSON.stringify(project.project.displayName)));
}

async function writeRoutingSpecificationFingerprint(root, fingerprint) {
  const statePath = join(root, ".egeria/state.json");
  const state = assertSuccess(core.parseStateJson(await readFile(statePath, "utf8")));
  await writeFile(statePath, core.serializeStateJson({
    ...state, managedSurfaces: state.managedSurfaces.map(surface => surface.path === routingSpecificationPath
      ? { ...surface, fingerprint } : surface),
  }));
}

async function installRoutingSpecificationView(root, retained) {
  const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
  const bytes = await expectedRoutingSpecification(project, retained);
  await writeFile(join(root, routingSpecificationPath), bytes);
  await writeRoutingSpecificationFingerprint(root, core.fingerprintFileContent(bytes));
}

async function readRoutingSpecification(root) {
  const state = assertSuccess(core.parseStateJson(await readFile(join(root, ".egeria/state.json"), "utf8")));
  const surface = state.managedSurfaces.find(surface => surface.path === routingSpecificationPath);
  assert.ok(surface);
  return { bytes: await readFile(join(root, routingSpecificationPath)), surface };
}

async function assertRoutingSpecificationView(root, retained) {
  const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
  const actual = await readRoutingSpecification(root);
  const expected = await expectedRoutingSpecification(project, retained);
  assert.deepEqual(actual.bytes, expected);
  assert.deepEqual(actual.surface, {
    identifier: "site-routing-browser-test", path: routingSpecificationPath,
    owner: { kind: "capability", identifier: "site-routing" }, ownership: "application-owned",
    fingerprintTarget: { kind: "file" }, mergeStrategy: "replace-file", fingerprint: core.fingerprintFileContent(expected),
  });
  return actual;
}

async function applyCompiledCapabilityAddition(root, identifier, environment = {}) {
  const project = assertSuccess(core.parseProjectYaml(await readFile(
    join(root, ".egeria/project.yaml"), "utf8",
  )));
  const argumentBuilders =
    identifier === "multilingual"
      ? {
          plan: planMultilingualAddArguments,
          apply: applyMultilingualAddArguments,
        }
      : identifier === "analytics"
        ? {
            plan: planAnalyticsAddArguments,
            apply: applyAnalyticsAddArguments,
          }
        : { plan: planAddArguments, apply: applyAddArguments };
  const cleanBefore = await gitRepositorySnapshot(root);
  const planExecution = await executeBuilt(argumentBuilders.plan(root));
  assert.equal(planExecution.exitCode, 0, planExecution.stderr);
  assert.equal(planExecution.stderr, "");
  const plan = JSON.parse(planExecution.stdout).result;
  assert.deepEqual(plan.capability, { identifier, version: identifier === "multilingual" ? "0.1.1" : "0.2.0" });
  assert.match(plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(await gitRepositorySnapshot(root), cleanBefore);

  const execution = await executeBuilt(
    argumentBuilders.apply(root, plan.planFingerprint),
    environment,
  );
  assert.equal(execution.exitCode, 0, `${identifier}: ${execution.stderr}`);
  assert.equal(execution.stderr, "");
  assert.deepEqual(JSON.parse(execution.stdout), {
    ok: true,
    command: "apply-add",
    result: {
      status: "verified-final-diff-approval-required",
      baseRevision: Buffer.from(cleanBefore.head).toString("utf8").trim(),
      capability: { identifier, version: identifier === "multilingual" ? "0.1.1" : "0.2.0" },
      migration: `add-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`,
      changedPaths: [
        ...plan.actions.map(({ path }) => path),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort(),
      verificationChecks: project.originProfile === "app"
        ? core.appCapabilityAdditionVerificationChecks
        : core.capabilityAdditionVerificationChecks,
    },
  });
  return { execution, plan };
}

async function applyCompiledMultilingualRemoval(root, environment = {}) {
  const before = await gitRepositorySnapshot(root);
  const removalPlanExecution =
    await executeBuilt(planMultilingualRemoveArguments(root));
  assert.equal(
    removalPlanExecution.exitCode,
    0,
    removalPlanExecution.stderr,
  );
  assert.equal(removalPlanExecution.stderr, "");
  const removalPlan = JSON.parse(removalPlanExecution.stdout).plan;
  assert.deepEqual(removalPlan.capability, {
    identifier: "multilingual",
    version: "0.1.1",
  });
  assert.match(removalPlan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(await gitRepositorySnapshot(root), before);

  const removal = await executeBuilt(
    applyMultilingualRemoveArguments(root, removalPlan.planFingerprint),
    environment,
  );
  assert.equal(removal.exitCode, 0, removal.stderr);
  assert.equal(removal.stderr, "");
  const removalEnvelope = JSON.parse(removal.stdout);
  assert.deepEqual(removalEnvelope, {
    ok: true,
    command: "apply-remove",
    result: {
      status: "verified-final-diff-approval-required",
      baseRevision: Buffer.from(before.head).toString("utf8").trim(),
      capability: { identifier: "multilingual", version: "0.1.1" },
      migration: "remove-multilingual-0-1-1",
      changedPaths: [
        ...removalPlan.actions.flatMap((action) =>
          action.kind === "preserve-file-and-eject"
            ? []
            : [action.path],
        ),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort(),
      preservedPaths: [],
      verificationChecks: core.capabilityRemovalVerificationChecks,
    },
  });
  return removal;
}

async function assertCapabilityLifecycleState(
  root,
  expectedMigrations,
  expectedOptionalCapabilities,
  options = {},
) {
  const projectSource = await readFile(
    join(root, ".egeria/project.yaml"),
    "utf8",
  );
  const stateSource = await readFile(join(root, ".egeria/state.json"), "utf8");
  const migrationSource = await readFile(
    join(root, ".egeria/migrations.jsonl"),
    "utf8",
  );
  const project = core.parseProjectYaml(projectSource);
  const state = core.parseStateJson(stateSource);
  const migrations = core.parseMigrationLog(migrationSource);
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.equal(migrations.ok, true);
  assert.deepEqual(state.value.appliedMigrations, expectedMigrations);
  assert.deepEqual(
    migrations.value.map(({ identifier }) => identifier),
    expectedMigrations,
  );
  assert.deepEqual(
    ["analytics", "booking-calendly", "multilingual"].filter((identifier) =>
      project.value.selectedCapabilities.includes(identifier),
    ),
    expectedOptionalCapabilities.toSorted(),
  );
  assert.equal(projectSource, core.serializeProjectYaml(project.value));
  assert.equal(stateSource, core.serializeStateJson(state.value));
  assert.equal(
    migrationSource,
    migrations.value.map(core.serializeMigrationRecord).join(""),
  );
  await assertExactInstalledAgreement(root, options);
}

test("the compiled plan-add command emits exact portfolio and site plans without writes", async () => {
  for (const profile of ["portfolio", "site"]) {
    await withGitFixture(profile, async ({ linked }) => {
      const before = await gitRepositorySnapshot(linked);
      const execution = await executeBuilt(planAddArguments(linked));
      const after = await gitRepositorySnapshot(linked);
      const revision = Buffer.from(before.head).toString("utf8").trim();

      assert.equal(execution.exitCode, 0);
      assert.equal(execution.stderr, "");
      const emitted = JSON.parse(execution.stdout.trimEnd());
      assert.match(emitted.result.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
      assert.deepEqual(emitted, {
        ok: true,
        command: "plan-add",
        result: expectedAdditionPlan(
          profile,
          revision,
          emitted.result.planFingerprint,
          "popup",
          true,
        ),
      });
      assert.deepEqual(after, before);
      assert.doesNotMatch(
        execution.stdout,
        /private-planning-destination|calendly\.com|refs\/heads|\.git\/worktrees/u,
      );
    });
  }
});

async function withAppTransitionFixture(profile, allOptionals, run, generation = "current") {
  const generationRequest = {
    profile,
    ...appTransitionVisualProject,
    ...(allOptionals ? {
      bookingCalendly: appTransitionVisualBookingSettings,
      multilingual: true,
      analytics: appTransitionVisualAnalyticsSettings,
    } : {}),
  };
  await withGitFixture(profile, run, {
    branch: `app-transition-${profile}-${allOptionals ? "all-optionals" : "default"}-test`,
    generation,
    generationRequest,
    // Source setup uses real recipe lockfile preparation but injected verification.
    // The compiled apply command below uses the complete production verifier.
    verifier: {
      ...createFakeVerifier(),
      prepareLockfile: core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }).prepareLockfile,
    },
    async preparePrimary(root) {
      const path = join(root, "README.md");
      await writeFile(path, `${await readFile(path, "utf8")}\nFictional client preservation note.\n`);
    },
  });
}

for (const profile of ["site"]) {
  for (const allOptionals of [false, true]) {
    testForScope("app-transitions", `compiled app transition from ${profile} with ${allOptionals ? "all optionals" : "no optionals"} preserves content through production verification`, async () => {
      await withAppTransitionFixture(profile, allOptionals, async ({ linked, primary }) => {
        const authoredPresentation = new Map();
        const priorMigrations = [];
        async function assertAuthoredPresentation() {
          for (const [path, bytes] of authoredPresentation) {
            assert.deepEqual(await readFile(join(linked, path)), bytes, path);
          }
        }

        if (!allOptionals) {
          const edits = [
            ["apps/web/app/globals.css", source => source + "\n:root { --design-color-action: #ffdf85; }\n"],
            ["apps/web/src/sections/section-registry.tsx", source =>
              source.replace("underline-offset-4 hover:text-link-hover", "underline-offset-2 hover:text-link-hover")],
            ["apps/web/AGENTS.md", source => source + "\nUse the project palette for the public action.\n"],
          ];
          for (const [path, edit] of edits) {
            const source = await readFile(join(linked, path), "utf8");
            const authored = edit(source);
            assert.notEqual(authored, source, path);
            const bytes = Buffer.from(authored);
            await writeFile(join(linked, path), bytes);
            authoredPresentation.set(path, bytes);
          }
          await commitAll(linked, "author project presentation");

          await applyCompiledCapabilityAddition(linked, "multilingual");
          priorMigrations.push("add-multilingual-0-1-1");
          await assertAuthoredPresentation();
          await assertCapabilityLifecycleState(linked, priorMigrations, ["multilingual"]);
          await commitAll(linked, "add multilingual capability");

          await applyCompiledMultilingualRemoval(linked);
          priorMigrations.push("remove-multilingual-0-1-1");
          await assertAuthoredPresentation();
          await assertCapabilityLifecycleState(linked, priorMigrations, []);
          await commitAll(linked, "remove multilingual capability");

          // Keep the earlier installed routing specification in the ordinary monolingual transition.
          await installRoutingSpecificationView(linked, true);
          await commitAll(linked, "retain installed routing specification");
        }
        const sourceRouting = await assertRoutingSpecificationView(linked, !allOptionals);
        const before = await gitRepositorySnapshot(linked);
        const primaryBefore = await gitRepositorySnapshot(primary);
        const gitBefore = await listTree(join(primary, ".git"));
        const initialGit = await core.inspectGitWorktree({ root: linked });
        assert.equal(initialGit.ok, true);
        const sourceProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        const sourceMigration = await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8");
        const sourceReadme = await readFile(join(linked, "README.md"));
        const planning = planProfileTransitionArguments(linked, "app");
        const first = await executeBuilt(planning);
        assert.equal(first.exitCode, 0, first.stderr);
        assert.equal(first.stderr, "");
        assert.equal(first.stdout.trimEnd().split("\n").length, 1);
        await withFailingPnpm(async (path) => {
          assert.deepEqual(await executeBuilt(planning, { PATH: path }), first);
        });
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        assert.deepEqual(await listTree(join(primary, ".git")), gitBefore);
        const plan = JSON.parse(first.stdout).plan;
        assert.deepEqual([plan.source.profile, plan.source.recipeVersion], [profile, lifecycleCohorts[0][profile]]);
        assert.deepEqual([plan.target.profile, plan.target.recipeVersion], ["app", "0.3.0"]);
        assert.deepEqual(plan.requiredApprovals, ["transform", "verified-final-diff"]);
        const preserved = new Map(await Promise.all(plan.dispositions
          .filter(({ kind }) => kind === "preserve-file")
          .map(async ({ path }) => [path, await readFile(join(linked, path))])));
        const execution = await executeBuilt(applyProfileTransitionArguments(linked, plan.planFingerprint, "app"));
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(execution.stderr, "");
        assert.equal(execution.stdout.endsWith("\n"), true);
        assert.equal(execution.stdout.trimEnd().split("\n").length, 1);
        const migration = "transition-site-0-13-0-to-app-0-3-0";
        const changedPaths = [...new Set([
          ...plan.actions.map(({ path }) => path),
          ".egeria/project.yaml", ".egeria/migrations.jsonl", ".egeria/state.json",
        ])].sort();
        assert.deepEqual(JSON.parse(execution.stdout), {
          ok: true, command: "apply-profile-transition", result: {
            status: "verified-final-diff-approval-required",
            baseRevision: initialGit.identity.revision,
            transition: {
              fromProfile: profile,
              fromRecipeVersion: lifecycleCohorts[0][profile],
              toProfile: "app", toRecipeVersion: "0.3.0",
            },
            migration, changedPaths,
            verificationChecks: core.appProfileTransitionVerificationChecks,
          },
        });
        for (const [path, bytes] of preserved) {
          assert.deepEqual(await readFile(join(linked, path)), bytes, path);
        }
        await assertAuthoredPresentation();
        assert.deepEqual(await readFile(join(linked, "README.md")), sourceReadme);
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        assert.deepEqual(project.capabilitySettings, sourceProject.capabilitySettings);
        assert.equal(project.selectedCapabilities.includes("multilingual"), allOptionals);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.deepEqual(state.origin, { profile: "app", recipeVersion: "0.3.0" });
        assert.deepEqual(await assertRoutingSpecificationView(linked, !allOptionals), sourceRouting);
        const expectedMigrations = [...priorMigrations, migration];
        assert.deepEqual(state.appliedMigrations, expectedMigrations);
        assert.deepEqual(state.lastSuccessfulVerification, {
          kind: "profile-transition", checks: core.appProfileTransitionPersistedVerificationChecks,
        });
        if (!allOptionals) {
          const manifest = JSON.parse(await readFile(join(linked, "apps/web/package.json"), "utf8"));
          const lockPath = resolve(repositoryRoot, `packages/builder-core/lockfiles/web-recipe-${lifecycleCohorts[0].appLock}/pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml`);
          assert.equal(manifest.devDependencies.vitest, "5.0.3");
          assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), await readFile(lockPath));
        }
        const migrationSource = await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8");
        assert.equal(migrationSource.startsWith(sourceMigration), true);
        const migrations = assertSuccess(core.parseMigrationLog(migrationSource));
        assert.deepEqual(migrations.map(({ identifier }) => identifier), expectedMigrations);
        assert.deepEqual(migrations.at(-1).verificationChecks, core.appProfileTransitionPersistedVerificationChecks);
        assert.equal((await core.inspectGitExpectedChanges({ root: linked, identity: initialGit.identity, expectedPaths: changedPaths })).ok, true);
        await assertExactInstalledAgreement(linked);
        assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
        assert.doesNotMatch(first.stdout + execution.stdout, /calendly\.com|aaaaaaaaaaaaaaaa|Fictional client|refs\/heads|\.git\/worktrees|app-transition-visual/u);
      });
    });
  }
}

async function assertCompiledAppTransitionRefusal({ linked, primary }, command, code) {
  const before = await gitRepositorySnapshot(linked);
  const primaryBefore = await gitRepositorySnapshot(primary);
  const applying = command === "apply-profile-transition";
  const arguments_ = applying
    ? applyProfileTransitionArguments(linked, "sha256:" + "a".repeat(64), "app")
    : planProfileTransitionArguments(linked, "app");
  const result = await executeBuilt(arguments_);

  assert.deepEqual(await gitRepositorySnapshot(linked), before);
  assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trimEnd().split("\n").length, 1);
  assert.deepEqual(JSON.parse(result.stderr), {
    ok: false, command, code,
    ...(applying ? { phase: "precondition" } : {}),
    recovery: "not-required",
  });
}

test("compiled app profile transition refuses the current app without writes", async (context) => {
  await withGitFixture("app", async (fixture) => {
    for (const command of ["plan-profile-transition", "apply-profile-transition"]) {
      await context.test(command, () =>
        assertCompiledAppTransitionRefusal(fixture, command, "PROFILE_ALREADY_CURRENT"));
    }
  });
});

test("compiled app profile transition preserves source admission refusals", async () => {
  function editState(edit) {
    return async (root) => {
      const path = join(root, ".egeria/state.json");
      const state = JSON.parse(await readFile(path, "utf8"));
      edit(state);
      await writeFile(path, JSON.stringify(state));
    };
  }
  const ejectReadme = editState(state => state.ejections.push("README.md"));
  const cases = [
    { fixture: "app-persistence-jobs-email", code: "PROFILE_TRANSITION_UNSUPPORTED" },
    {
      fixture: "app", code: "PROFILE_TRANSITION_UNSUPPORTED",
      options: { generationRequest: { contactFormWeb3Forms: true } },
    },
    {
      fixture: "app", code: "PROJECT_STATE_INCOMPATIBLE",
      options: { preparePrimary: editState(state => {
        state.installedCapabilities.find(({ identifier }) => identifier === "app-foundation").version = "0.2.0";
      }) },
    },
    { fixture: "app", code: "PROJECT_EJECTION_UNSUPPORTED", options: { preparePrimary: ejectReadme } },
    { fixture: "site-contact-form", code: "PROFILE_TRANSITION_UNSUPPORTED" },
    {
      fixture: "site-contact-form", code: "PROFILE_TRANSITION_UNSUPPORTED",
      options: { preparePrimary: ejectReadme },
    },
    { fixture: "portfolio-email", code: "PROFILE_TRANSITION_UNSUPPORTED" },
  ];
  for (const { fixture, options, code } of cases) {
    await withGitFixture(fixture, async (worktrees) => {
      for (const command of ["plan-profile-transition", "apply-profile-transition"]) {
        await assertCompiledAppTransitionRefusal(worktrees, command, code);
      }
    }, options);
  }
});

testForScope("app-transitions", "compiled app transition refusals retain fingerprint gates and pre-write or retained-write recovery", async () => {
  await withAppTransitionFixture("site", false, async ({ linked, primary }) => {
    const planning = planProfileTransitionArguments(linked, "app");
    const first = await executeBuilt(planning);
    assert.equal(first.exitCode, 0, first.stderr);
    const staleFingerprint = JSON.parse(first.stdout).plan.planFingerprint;
    const before = await gitRepositorySnapshot(linked);
    const wrong = await executeBuilt(applyProfileTransitionArguments(linked, `sha256:${"0".repeat(64)}`, "app"));
    assert.equal(wrong.exitCode, 1);
    assert.equal(wrong.stdout, "");
    const approvalRefusal = {
      ok: false, command: "apply-profile-transition",
      code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required",
    };
    assert.deepEqual(JSON.parse(wrong.stderr), approvalRefusal);
    assert.deepEqual(await gitRepositorySnapshot(linked), before);
    await writeFile(join(linked, "README.md"), "Fictional changed client note.\n");
    await executeGit(linked, ["add", "README.md"]);
    await executeGit(linked, ["commit", "-m", "Update synthetic client note"]);
    const changed = await gitRepositorySnapshot(linked);
    const stale = await executeBuilt(applyProfileTransitionArguments(linked, staleFingerprint, "app"));
    assert.equal(stale.exitCode, 1);
    assert.equal(stale.stdout, "");
    assert.deepEqual(JSON.parse(stale.stderr), approvalRefusal);
    assert.deepEqual(await gitRepositorySnapshot(linked), changed);
    const current = await executeBuilt(planning);
    assert.equal(current.exitCode, 0, current.stderr);
    const controls = ["project.yaml", "migrations.jsonl", "state.json"];
    const controlsBefore = await Promise.all(controls.map((name) => readFile(join(linked, ".egeria", name))));
    const primaryBefore = await gitRepositorySnapshot(primary);
    await withFailingPnpm(async (path) => {
      const failure = await executeBuilt(applyProfileTransitionArguments(linked, JSON.parse(current.stdout).plan.planFingerprint, "app"), { PATH: path });
      assert.equal(failure.exitCode, 1);
      assert.equal(failure.stdout, "");
      assert.equal(failure.stderr.trimEnd().split("\n").length, 1);
      assert.deepEqual(JSON.parse(failure.stderr), {
        ok: false, command: "apply-profile-transition", code: "PROFILE_TRANSITION_VERIFICATION_FAILED",
        phase: "verify", recovery: "inspect-worktree",
      });
    });
    assert.deepEqual(await Promise.all(controls.map((name) => readFile(join(linked, ".egeria", name)))), controlsBefore);
    assert.equal((await readFile(join(linked, "apps/web/src/application/health.ts"), "utf8")).length > 0, true);
    assert.notDeepEqual(await gitRepositorySnapshot(linked), changed);
    assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
  });
});

test("the compiled profile-transition command emits its command-specific malformed-argument refusal", async () => {
  const execution = await executeNode([
    resolve(packageRoot, "dist/index.js"),
    "plan-profile-transition",
    "--directory",
    "/private/tmp/acme-portfolio",
    "--to-profile",
    "portfolio",
  ]);

  assert.equal(execution.exitCode, 2);
  assert.equal(execution.stdout, "");
  assert.deepEqual(JSON.parse(execution.stderr), {
    ok: false,
    command: "plan-profile-transition",
    code: "CLI_ARGUMENT_INVALID",
    recovery: "not-required",
  });
});

test("the compiled plan-remove command emits exact portfolio and site plans without writes", async () => {
  for (const profile of ["portfolio", "site"]) {
    await withGitFixture(
      profile,
      async ({ linked }) => {
        const before = await gitRepositorySnapshot(linked);
        const execution = await executeBuilt(planRemoveArguments(linked));
        const after = await gitRepositorySnapshot(linked);
        const revision = Buffer.from(before.head).toString("utf8").trim();

        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(execution.stderr, "");
        const emitted = JSON.parse(execution.stdout.trimEnd());
        assert.match(emitted.plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
        assert.deepEqual(emitted, {
          ok: true,
          command: "plan-remove",
          plan: expectedRemovalPlan(
            profile,
            revision,
            emitted.plan.planFingerprint,
            generatedRemovalReviewRequirements,
            true,
          ),
        });
        assert.deepEqual(after, before);
        assert.doesNotMatch(
          execution.stdout,
          /private-planning-destination|calendly\.com|refs\/heads|\.git\/worktrees/u,
        );
      },
      {
        bookingCalendly: planSettings,
        branch: `plan-remove-${profile}-test`,
      },
    );
  }
});

test("the compiled plan-remove command reports exact absence without writes", async () => {
  await withGitFixture("portfolio", async ({ linked }) => {
    const before = await gitRepositorySnapshot(linked);
    const execution = await executeBuilt(planRemoveArguments(linked));
    const after = await gitRepositorySnapshot(linked);

    assert.equal(execution.exitCode, 1);
    assert.equal(execution.stdout, "");
    assert.deepEqual(JSON.parse(execution.stderr), {
      ok: false,
      command: "plan-remove",
      code: "CAPABILITY_NOT_INSTALLED",
      capability: "booking-calendly",
    });
    assert.deepEqual(after, before);
  });
});

testForScope("booking-and-multilingual", "the compiled CLI preserves multilingual through both capability install orders and re-addition", async () => {
  const cases = ["portfolio", "site"].flatMap((profile) => [
    {
      profile,
      installationOrder: ["booking-calendly", "multilingual"],
    },
    {
      profile,
      installationOrder: ["multilingual", "booking-calendly"],
    },
  ]);
  const finalApplicationTrees = new Map();

  await withSuccessfulPnpm(async (path) => {
    const environment = { PATH: path };
    for (const fixture of cases) {
      await withGitFixture(
        fixture.profile,
        async ({ linked, primary }) => {
        const primaryBefore = await gitRepositorySnapshot(primary);
        const expectedMigrations = [];
        const installedOptionalCapabilities = [];
        const lifecycleOutput = [];

        for (const identifier of fixture.installationOrder) {
          const addition = await applyCompiledCapabilityAddition(
            linked,
            identifier,
            environment,
          );
          lifecycleOutput.push(addition.execution.stdout);
          expectedMigrations.push(`add-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`);
          installedOptionalCapabilities.push(identifier);
          await assertCapabilityLifecycleState(
            linked,
            expectedMigrations,
            installedOptionalCapabilities,
          );
          await commitAll(linked, `add ${identifier} capability`);
          await assertCapabilityLifecycleState(
            linked,
            expectedMigrations,
            installedOptionalCapabilities,
          );
        }

        const composedApplicationTree = (await listTree(linked)).filter(
          ({ path }) =>
            path !== ".git" &&
            path !== ".egeria/migrations.jsonl" &&
            path !== ".egeria/state.json",
        );
        const removal = await applyCompiledMultilingualRemoval(linked, environment);
        lifecycleOutput.push(removal.stdout);
        expectedMigrations.push("remove-multilingual-0-1-1");
        await assertCapabilityLifecycleState(
          linked,
          expectedMigrations,
          ["booking-calendly"],
        );
        await commitAll(linked, "remove multilingual capability");
        await assertCapabilityLifecycleState(
          linked,
          expectedMigrations,
          ["booking-calendly"],
        );

        const usesRealFinalVerification =
          (fixture.profile === "portfolio" &&
            fixture.installationOrder[0] === "booking-calendly") ||
          (fixture.profile === "site" &&
            fixture.installationOrder[0] === "multilingual");
        const readdition = await applyCompiledCapabilityAddition(
          linked,
          "multilingual",
          usesRealFinalVerification ? {} : environment,
        );
        lifecycleOutput.push(readdition.execution.stdout);
        expectedMigrations.push("add-multilingual-0-1-1");
        await assertCapabilityLifecycleState(
          linked,
          expectedMigrations,
          ["booking-calendly", "multilingual"],
        );
        const finalApplicationTree = (await listTree(linked)).filter(
          ({ path }) =>
            path !== ".git" &&
            path !== ".egeria/migrations.jsonl" &&
            path !== ".egeria/state.json",
        );
        assert.deepEqual(finalApplicationTree, composedApplicationTree);
        finalApplicationTrees.set(
          `${fixture.profile}:${fixture.installationOrder.join(",")}`,
          finalApplicationTree,
        );
        await commitAll(linked, "re-add multilingual capability");
        await assertCapabilityLifecycleState(
          linked,
          expectedMigrations,
          ["booking-calendly", "multilingual"],
        );
        assert.deepEqual(
          withoutSharedRefs(await gitRepositorySnapshot(primary)),
          withoutSharedRefs(primaryBefore),
        );
        assert.doesNotMatch(
          lifecycleOutput.join(""),
          /private-planning-destination|calendly\.com|refs\/heads|\.git\/worktrees/u,
        );
        },
        {
          branch: `${fixture.profile}-${fixture.installationOrder.join("-")}-lifecycle-test`,
        },
      );
    }
  });

  for (const profile of ["portfolio", "site"]) {
    assert.deepEqual(
      finalApplicationTrees.get(`${profile}:booking-calendly,multilingual`),
      finalApplicationTrees.get(`${profile}:multilingual,booking-calendly`),
      `${profile} final application trees must converge across install orders`,
    );
  }
});

testForScope("booking-and-multilingual", "compiled multilingual operations preserve installed routing specification views", async () => {
  const cases = [
    { fixture: "site", multilingual: false }, { fixture: "app", multilingual: false },
    { fixture: "site-multilingual", multilingual: true }, { fixture: "app-all-optional-integrations", multilingual: true },
  ];
  const changedQualityPath = "apps/web/tests/e2e/site-quality.spec.ts";
  const consentPath = "apps/web/tests/component/analytics-consent.test.tsx";
  const controlledEnvironment = path => ({ PATH: path, TMPDIR: tmpdir(), TMP: tmpdir(), TEMP: tmpdir() });

  await withSuccessfulPnpm(async path => {
    const environment = controlledEnvironment(path);
    const applyMultilingualRemoval = async root => {
      const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
      const before = await gitRepositorySnapshot(root);
      const planning = await executeBuilt(planMultilingualRemoveArguments(root));
      assert.equal(planning.exitCode, 0, planning.stderr);
      assert.equal(planning.stderr, "");
      const plan = JSON.parse(planning.stdout).plan;
      assert.deepEqual(plan.capability, { identifier: "multilingual", version: "0.1.1" });
      assert.match(plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
      assert.deepEqual(await gitRepositorySnapshot(root), before);
      const execution = await executeBuilt(applyMultilingualRemoveArguments(root, plan.planFingerprint), environment);
      assert.equal(execution.exitCode, 0, execution.stderr);
      assert.equal(execution.stderr, "");
      assert.deepEqual(JSON.parse(execution.stdout), {
        ok: true, command: "apply-remove", result: {
          status: "verified-final-diff-approval-required", baseRevision: Buffer.from(before.head).toString("utf8").trim(),
          capability: { identifier: "multilingual", version: "0.1.1" }, migration: "remove-multilingual-0-1-1",
          changedPaths: [...plan.actions.map(({ path }) => path), ".egeria/state.json", ".egeria/migrations.jsonl"].sort(),
          preservedPaths: [], verificationChecks: project.originProfile === "app"
            ? core.appCapabilityRemovalVerificationChecks : core.capabilityRemovalVerificationChecks,
        },
      });
      return plan;
    };
    const exerciseMode = async ({ linked, primary }, retained, initialMultilingual) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      const original = await assertRoutingSpecificationView(linked, retained);
      const originalProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
      const originalState = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
      const migrations = [...originalState.appliedMigrations];
      const optionals = ["analytics", "booking-calendly", "multilingual"].filter(identifier => originalProject.selectedCapabilities.includes(identifier));
      const consent = optionals.includes("analytics") ? await readFile(join(linked, consentPath)) : undefined;
      const consentSurface = originalState.managedSurfaces.find(surface => surface.path === consentPath);
      const quality = await readFile(join(linked, changedQualityPath));
      const qualitySurface = originalState.managedSurfaces.find(surface => surface.path === changedQualityPath);
      if (retained && originalProject.originProfile === "site" && !optionals.includes("booking-calendly")) {
        await applyCompiledCapabilityAddition(linked, "booking-calendly", environment);
        migrations.push("add-booking-calendly-0-2-0");
        optionals.push("booking-calendly");
        assert.deepEqual(await readRoutingSpecification(linked), original);
        await commitAll(linked, "add booking without replacing routing specification");
      }
      for (const add of [!initialMultilingual, initialMultilingual]) {
        if (add) {
          const { plan } = await applyCompiledCapabilityAddition(linked, "multilingual", environment);
          assert.ok(plan.actions.some(action => action.path === routingSpecificationPath && action.kind === "replace-file"));
          migrations.push("add-multilingual-0-1-1");
          optionals.push("multilingual");
        } else {
          const plan = await applyMultilingualRemoval(linked);
          assert.ok(plan.actions.some(action => action.path === routingSpecificationPath && action.kind === "replace-file"));
          migrations.push("remove-multilingual-0-1-1");
          optionals.splice(optionals.indexOf("multilingual"), 1);
        }
        await assertCapabilityLifecycleState(linked, migrations, optionals);
        await assertRoutingSpecificationView(linked, retained);
        assert.deepEqual(await readFile(join(linked, changedQualityPath)), quality);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.deepEqual(state.managedSurfaces.find(surface => surface.path === changedQualityPath), qualitySurface);
        if (consent !== undefined) {
          assert.deepEqual(await readFile(join(linked, consentPath)), consent);
          assert.deepEqual(state.managedSurfaces.find(surface => surface.path === consentPath), consentSurface);
        }
        await commitAll(linked, add ? "add multilingual with installed routing view" : "remove multilingual with installed routing view");
      }
      assert.deepEqual(await readRoutingSpecification(linked), original);
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
    };

    for (const { fixture, multilingual } of cases) {
      for (const retained of [true, false]) {
        await withGitFixture(fixture, roots => exerciseMode(roots, retained, multilingual), {
          async preparePrimary(root) {
            await installRoutingSpecificationView(root, retained);
            if (fixture === "site" && retained) {
              const file = join(root, changedQualityPath);
              await writeFile(file, `${await readFile(file, "utf8")}\n// Adopter-owned quality check.\n`);
            }
          },
        });
      }
    }
    // The archived helper independently checks the complete prior fixture digest.
    for (const { fixture, multilingual } of [cases[1], cases[2]]) {
      await withGitFixture(fixture, roots => exerciseMode(roots, true, multilingual), { archivedFixture: true });
    }

    for (const { fixture, multilingual } of [cases[0], cases[2]]) {
      await withGitFixture(fixture, async ({ linked, primary }) => {
        const primaryBefore = await gitRepositorySnapshot(primary);
        const original = await readRoutingSpecification(linked);
        await applyCompiledCapabilityAddition(linked, "booking-calendly", environment);
        assert.deepEqual(await readRoutingSpecification(linked), original);
        await commitAll(linked, "preserve edited routing specification during unrelated addition");
        const before = await gitRepositorySnapshot(linked);
        const refusal = await executeBuilt(multilingual ? planMultilingualRemoveArguments(linked) : planMultilingualAddArguments(linked));
        assert.equal(refusal.exitCode, 1, refusal.stdout);
        assert.equal(JSON.parse(refusal.stderr).code, "PROJECT_DRIFT_DETECTED");
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
      }, {
        async preparePrimary(root) {
          await installRoutingSpecificationView(root, true);
          const file = join(root, routingSpecificationPath);
          await writeFile(file, `${await readFile(file, "utf8")}\n// Adopter-owned routing assertion.\n`);
        },
      });
    }
  });
});

testForScope("booking-and-multilingual", "compiled multilingual addition rejects misrecorded routing specification fingerprints without writes", async (context) => {
  for (const fixture of ["site", "app"]) {
    for (const recordedView of ["unknown", "opposite-mode"]) {
      await context.test(fixture + " rejects the " + recordedView + " recorded fingerprint", async () => {
        await withGitFixture(fixture, async ({ linked, primary }) => {
          const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
          const original = await readRoutingSpecification(linked);
          assert.deepEqual(original.bytes, await expectedRoutingSpecification(project, false));
          assert.notEqual(original.surface.fingerprint, core.fingerprintFileContent(original.bytes));
          const before = await gitRepositorySnapshot(linked);
          const primaryBefore = await gitRepositorySnapshot(primary);
          const refusal = await executeBuilt(planMultilingualAddArguments(linked));
          assert.deepEqual(await gitRepositorySnapshot(linked), before);
          assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
          assert.equal(refusal.exitCode, 1);
          assert.equal(refusal.stdout, "");
          assert.equal(JSON.parse(refusal.stderr).code, "PROJECT_DRIFT_DETECTED");
        }, {
          async preparePrimary(root) {
            await installRoutingSpecificationView(root, false);
            const project = assertSuccess(core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8")));
            const wrongMode = { ...project, selectedCapabilities: [...project.selectedCapabilities, "multilingual"] };
            const fingerprint = recordedView === "unknown"
              ? "sha256:" + "0".repeat(64)
              : core.fingerprintFileContent(await expectedRoutingSpecification(wrongMode, false));
            await writeRoutingSpecificationFingerprint(root, fingerprint);
          },
        });
      });
    }
  }
});

testForScope("booking-and-multilingual", "compiled unrelated additions preserve edited routing with an unknown recorded fingerprint", async () => {
  const unknownFingerprint = "sha256:" + "0".repeat(64);
  await withSuccessfulPnpm(async path => {
    const environment = { PATH: path, TMPDIR: tmpdir(), TMP: tmpdir(), TEMP: tmpdir() };
    for (const fixture of ["site", "app"]) {
      await withGitFixture(fixture, async ({ linked, primary }) => {
        const original = await readRoutingSpecification(linked);
        assert.equal(original.surface.fingerprint, unknownFingerprint);
        const primaryBefore = await gitRepositorySnapshot(primary);
        const { plan } = await applyCompiledCapabilityAddition(linked, "booking-calendly", environment);
        assert.equal(plan.actions.some(action => action.path === routingSpecificationPath), false);
        await assertCapabilityLifecycleState(linked, ["add-booking-calendly-0-2-0"], ["booking-calendly"]);
        assert.deepEqual(await readRoutingSpecification(linked), original);
        assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
      }, {
        async preparePrimary(root) {
          await installRoutingSpecificationView(root, false);
          const file = join(root, routingSpecificationPath);
          await writeFile(file, (await readFile(file, "utf8")) + "\n// Adopter-owned routing assertion.\n");
          await writeRoutingSpecificationFingerprint(root, unknownFingerprint);
        },
      });
    }
  });
});

testForAnalyticsScope("analytics-app-and-install-order", "the compiled CLI preserves analytics and multilingual across both install orders and analytics re-addition", async () => {
  const profiles = ["portfolio", "site", "app"];
  const cases = profiles.flatMap((profile) => [
    { profile, installationOrder: ["analytics", "multilingual"] },
    { profile, installationOrder: ["multilingual", "analytics"] },
  ]);
  const finalApplicationTrees = new Map();
  const specification = "apps/web/tests/component/analytics-consent.test.tsx";
  const expectedSpecification = await readFile(resolve(
    repositoryRoot, "packages/builder-core/templates/analytics/application-environments/authored-notices", specification,
  ));

  async function assertFreshSpecification(linked) {
    const actual = await readFile(join(linked, specification));
    assert.deepEqual(actual, expectedSpecification);
    const state = JSON.parse(await readFile(join(linked, ".egeria/state.json"), "utf8"));
    assert.equal(
      state.managedSurfaces.find(({ path }) => path === specification)?.fingerprint,
      core.fingerprintFileContent(expectedSpecification),
    );
  }

  await withSuccessfulPnpm(async (path) => {
    const environment = { PATH: path };
    for (const fixture of cases) {
      await withGitFixture(
        fixture.profile,
        async ({ linked, primary }) => {
          const primaryBefore = await gitRepositorySnapshot(primary);
          const expectedMigrations = [];
          const installedOptionalCapabilities = [];
          const lifecycleOutput = [];

          for (const identifier of fixture.installationOrder) {
            const addition = await applyCompiledCapabilityAddition(
              linked,
              identifier,
              environment,
            );
            lifecycleOutput.push(addition.execution.stdout);
            expectedMigrations.push(`add-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`);
            installedOptionalCapabilities.push(identifier);
            await assertCapabilityLifecycleState(
              linked,
              expectedMigrations,
              installedOptionalCapabilities,
            );
            await commitAll(linked, `add ${identifier} capability`);
          }

          await assertFreshSpecification(linked);
          const cleanComposed = await gitRepositorySnapshot(linked);
          const composedApplicationTree = (await listTree(linked)).filter(
            ({ path }) =>
              path !== ".git" &&
              path !== ".egeria/migrations.jsonl" &&
              path !== ".egeria/state.json",
          );
          const removalPlanExecution =
            await executeBuilt(planAnalyticsRemoveArguments(linked));
          assert.equal(
            removalPlanExecution.exitCode,
            0,
            removalPlanExecution.stderr,
          );
          assert.equal(removalPlanExecution.stderr, "");
          const removalPlan = JSON.parse(removalPlanExecution.stdout).plan;
          assert.deepEqual(removalPlan.capability, {
            identifier: "analytics",
            version: "0.2.0",
          });
          assert.deepEqual(
            removalPlan.settings,
            undefined,
          );
          assert.deepEqual(await gitRepositorySnapshot(linked), cleanComposed);

          const stale = await executeBuilt(applyAnalyticsRemoveArguments(linked), environment);
          assert.equal(stale.exitCode, 1, stale.stdout);
          assert.deepEqual(JSON.parse(stale.stderr), {
            ok: false, command: "apply-remove", code: "CAPABILITY_PLAN_APPROVAL_INVALID",
            phase: "precondition", recovery: "not-required",
          });
          assert.deepEqual(await gitRepositorySnapshot(linked), cleanComposed);

          const removal = await executeBuilt(
            applyAnalyticsRemoveArguments(linked, removalPlan.planFingerprint),
            environment,
          );
          assert.equal(removal.exitCode, 0, removal.stderr);
          assert.equal(removal.stderr, "");
          lifecycleOutput.push(removal.stdout);
          expectedMigrations.push("remove-analytics-0-2-0");
          await assertCapabilityLifecycleState(
            linked,
            expectedMigrations,
            ["multilingual"],
          );
          await assert.rejects(lstat(join(linked, specification)), { code: "ENOENT" });
          await commitAll(linked, "remove analytics capability");

          const readdition = await applyCompiledCapabilityAddition(
            linked,
            "analytics",
            environment,
          );
          lifecycleOutput.push(readdition.execution.stdout);
          expectedMigrations.push("add-analytics-0-2-0");
          await assertCapabilityLifecycleState(
            linked,
            expectedMigrations,
            ["analytics", "multilingual"],
          );
          await assertFreshSpecification(linked);
          const finalApplicationTree = (await listTree(linked)).filter(
            ({ path }) =>
              path !== ".git" &&
              path !== ".egeria/migrations.jsonl" &&
              path !== ".egeria/state.json",
          );
          assert.deepEqual(finalApplicationTree, composedApplicationTree);
          finalApplicationTrees.set(
            `${fixture.profile}:${fixture.installationOrder.join(",")}`,
            finalApplicationTree,
          );
          assert.deepEqual(
            withoutSharedRefs(await gitRepositorySnapshot(primary)),
            withoutSharedRefs(primaryBefore),
          );
          assert.doesNotMatch(
            lifecycleOutput.join(""),
            /0123456789abcdef|G-ABCDEF1234|clarity123|search-console-verification|refs\/heads|\.git\/worktrees/u,
          );
        },
        {
          branch: `${fixture.profile}-${fixture.installationOrder.join("-")}-analytics-lifecycle-test`,
        },
      );
    }
  });

  for (const profile of profiles) {
    assert.deepEqual(
      finalApplicationTrees.get(`${profile}:analytics,multilingual`),
      finalApplicationTrees.get(`${profile}:multilingual,analytics`),
      `${profile} final application trees must converge across install orders`,
    );
  }
});

test("the compiled CLI refuses duplicate analytics addition without repository mutation", async () => {
  for (const profile of ["portfolio", "site"]) {
    await withGitFixture(
      profile,
      async ({ linked, primary }) => {
        const linkedBefore = await gitRepositorySnapshot(linked);
        const primaryBefore = await gitRepositorySnapshot(primary);

        const execution = await executeBuilt(planAnalyticsAddArguments(linked));

        assert.equal(execution.exitCode, 1, execution.stderr);
        assert.equal(execution.stdout, "");
        assert.deepEqual(execution.stderr.trimEnd().split("\n"), [
          JSON.stringify({
            ok: false,
            command: "plan-add",
            code: "CAPABILITY_ALREADY_INSTALLED",
          }),
        ]);
        assert.deepEqual(await gitRepositorySnapshot(linked), linkedBefore);
        assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
        assert.doesNotMatch(
          execution.stderr,
          /0123456789abcdef|G-ABCDEF1234|clarity123|search-console-verification-token|refs\/heads|\.git\/worktrees/u,
        );
      },
      {
        analytics: analyticsSettings,
        branch: `${profile}-duplicate-analytics-refusal-test`,
      },
    );
  }
});

test("the compiled CLI reports path-only Calendly removal reference conflicts", async () => {
  await withGitFixture(
    "portfolio",
    async ({ linked, primary }) => {
      const conflictPath = "apps/web/src/surviving-booking-consumer.ts";
      await writeFile(
        join(linked, conflictPath),
        'export { CalendlyBooking } from "@/src/integrations/booking-calendly/calendly-booking";\n',
        "utf8",
      );
      await commitAll(linked, "add surviving booking consumer");
      const linkedBefore = await gitRepositorySnapshot(linked);
      const primaryBefore = await gitRepositorySnapshot(primary);

      const execution = await executeBuilt(planRemoveArguments(linked));

      assert.equal(execution.exitCode, 1);
      assert.equal(execution.stdout, "");
      assert.deepEqual(JSON.parse(execution.stderr), {
        ok: false,
        command: "plan-remove",
        code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
        conflicts: [conflictPath],
      });
      assert.deepEqual(await gitRepositorySnapshot(linked), linkedBefore);
      assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
      assert.doesNotMatch(
        execution.stderr,
        /CalendlyBooking|calendly-booking|refs\/heads|\.git\/worktrees/u,
      );
    },
    {
      bookingCalendly: planSettings,
      branch: "calendly-reference-conflict-test",
    },
  );
  await withGitFixture("portfolio", async ({ linked, primary }) => {
    const path = bookingBrowserSpecificationPath;
    const source = await readFile(join(linked, path), "utf8");
    assert.match(source, /content\/en-CA\/booking-calendly\.yaml/u);
    await writeFile(join(linked, path), source + "\n// Local booking coverage.\n");
    await commitAll(linked, "edit the application-owned booking specification");
    const linkedBefore = await gitRepositorySnapshot(linked);
    const primaryBefore = await gitRepositorySnapshot(primary);

    const execution = await executeBuilt(planRemoveArguments(linked));
    assert.equal(execution.exitCode, 1);
    assert.equal(execution.stdout, "");
    assert.deepEqual(JSON.parse(execution.stderr), {
      ok: false, command: "plan-remove", code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT", conflicts: [path],
    });
    assert.doesNotMatch(execution.stderr, /Local booking coverage|booking-calendly\.yaml|refs\/heads|\.git\/worktrees/u);
    assert.deepEqual(await gitRepositorySnapshot(linked), linkedBefore);
    assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
  }, { bookingCalendly: planSettings, branch: "booking-specification-reference-conflict-test" });
});

test("the compiled CLI reports path-only multilingual and analytics removal reference conflicts", async () => {
  const cases = [
    {
      capability: "multilingual",
      fixtureOptions: { multilingual: true },
      argumentsFor: planMultilingualRemoveArguments,
      conflictPath: "apps/web/src/surviving-multilingual-consumer.ts",
      source:
        'import type { Locale } from "@/src/i18n/locale"; export type PrivateLocale = Locale;\n',
    },
    {
      capability: "analytics",
      fixtureOptions: { analytics: analyticsSettings },
      argumentsFor: planAnalyticsRemoveArguments,
      conflictPath: "apps/web/src/surviving-analytics-consumer.ts",
      source:
        'import { createAnalyticsRuntime } from "@/src/integrations/analytics/analytics-runtime"; void createAnalyticsRuntime;\n',
    },
  ];

  for (const {
    capability,
    fixtureOptions,
    argumentsFor,
    conflictPath,
    source,
  } of cases) {
    await withGitFixture(
      "portfolio",
      async ({ linked, primary }) => {
        await writeFile(join(linked, conflictPath), source, "utf8");
        await commitAll(linked, `add surviving ${capability} consumer`);
        const linkedBefore = await gitRepositorySnapshot(linked);
        const primaryBefore = await gitRepositorySnapshot(primary);

        const execution = await executeBuilt(argumentsFor(linked));

        assert.equal(execution.exitCode, 1);
        assert.equal(execution.stdout, "");
        assert.equal(
          execution.stderr,
          `${JSON.stringify({
            ok: false,
            command: "plan-remove",
            code: "CAPABILITY_REMOVAL_REFERENCE_CONFLICT",
            conflicts: [conflictPath],
          })}\n`,
        );
        assert.deepEqual(await gitRepositorySnapshot(linked), linkedBefore);
        assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
        assert.doesNotMatch(
          execution.stderr,
          /PrivateLocale|createAnalyticsRuntime|refs\/heads|\.git\/worktrees/u,
        );
      },
      {
        ...fixtureOptions,
        branch: `${capability}-reference-conflict-test`,
      },
    );
  }
});

testForScope("booking-and-multilingual", "the compiled CLI reports Calendly reference warnings and completes exact add-remove-re-add transactions", async () => {
  for (const profile of ["portfolio", "site"]) {
    await withGitFixture(profile, async ({ linked, primary }) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      const linkedBefore = await gitRepositorySnapshot(linked);
      const initialProjectSource = await readFile(
        join(linked, ".egeria/project.yaml"),
        "utf8",
      );
      const planExecution = await executeBuilt(planAddArguments(linked));
      assert.equal(planExecution.exitCode, 0, planExecution.stderr);
      const planEnvelope = JSON.parse(planExecution.stdout);
      const wrongApproval = await executeBuilt(
        applyAddArguments(linked, `sha256:${"0".repeat(64)}`),
      );
      assert.equal(wrongApproval.exitCode, 1);
      assert.deepEqual(JSON.parse(wrongApproval.stderr), {
        ok: false,
        command: "apply-add",
        code: "CAPABILITY_PLAN_APPROVAL_INVALID",
        phase: "precondition",
        recovery: "not-required",
      });
      assert.deepEqual(await gitRepositorySnapshot(linked), linkedBefore);

      const execution = await executeBuilt(
        applyAddArguments(linked, planEnvelope.result.planFingerprint),
      );
      assert.equal(execution.exitCode, 0, execution.stderr);
      assert.equal(execution.stderr, "");
      const envelope = JSON.parse(execution.stdout);
      const expectedPaths = [
        ...expectedPlanActions(false).map(({ path }) => path),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort();
      assert.deepEqual(envelope, {
        ok: true,
        command: "apply-add",
        result: {
          status: "verified-final-diff-approval-required",
          baseRevision: Buffer.from(linkedBefore.head).toString("utf8").trim(),
          capability: { identifier: "booking-calendly", version: "0.2.0" },
          migration: "add-booking-calendly-0-2-0",
          changedPaths: expectedPaths,
          verificationChecks: core.capabilityAdditionVerificationChecks,
        },
      });
      assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);

      const state = core.parseStateJson(
        await readFile(join(linked, ".egeria/state.json"), "utf8"),
      );
      const migrations = core.parseMigrationLog(
        await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8"),
      );
      assert.equal(state.ok, true, JSON.stringify(state.issues));
      assert.equal(migrations.ok, true, JSON.stringify(migrations.issues));
      assert.deepEqual(state.value.appliedMigrations, [
        "add-booking-calendly-0-2-0",
      ]);
      assert.equal(migrations.value.length, 1);
      assert.equal(
        migrations.value[0].identifier,
        "add-booking-calendly-0-2-0",
      );
      const addedProjectSource = await readFile(
        join(linked, ".egeria/project.yaml"),
        "utf8",
      );
      const addedStateSource = await readFile(
        join(linked, ".egeria/state.json"),
        "utf8",
      );
      const addedMigrationSource = await readFile(
        join(linked, ".egeria/migrations.jsonl"),
        "utf8",
      );
      const addedProject = core.parseProjectYaml(addedProjectSource);
      assert.equal(addedProject.ok, true);
      assert.equal(
        addedProjectSource,
        core.serializeProjectYaml(addedProject.value),
      );
      assert.equal(addedStateSource, core.serializeStateJson(state.value));
      assert.equal(
        addedMigrationSource,
        migrations.value.map(core.serializeMigrationRecord).join(""),
      );
      assert.doesNotMatch(
        execution.stdout,
        /private-planning-destination|calendly\.com|refs\/heads|\.git\/worktrees/u,
      );

      await commitAll(linked, "add Calendly capability");
      const cleanAdded = await gitRepositorySnapshot(linked);
      const survivingGuidance = await Promise.all(
        ["README.md", "apps/web/AGENTS.md"].map((path) =>
          readFile(join(linked, path), "utf8"),
        ),
      );
      const removalPlanExecution = await executeBuilt(planRemoveArguments(linked));
      assert.equal(removalPlanExecution.exitCode, 0, removalPlanExecution.stderr);
      const removalPlan = JSON.parse(removalPlanExecution.stdout).plan;
      assert.deepEqual(removalPlan.reviewRequirements, generatedRemovalReviewRequirements);
      assert.deepEqual(await gitRepositorySnapshot(linked), cleanAdded);
      assert.deepEqual(
        await listCalendlyReferencePaths(linked),
        [
          ...removalPlan.actions.map(({ path }) => path),
          ".egeria/migrations.jsonl",
          ".egeria/state.json",
          "README.md",
          "apps/web/AGENTS.md",
          "docs/environments.md",
        ].toSorted(),
      );

      const wrongRemoval = await executeBuilt(
        applyRemoveArguments(linked, `sha256:${"0".repeat(64)}`),
      );
      assert.equal(wrongRemoval.exitCode, 1);
      assert.deepEqual(JSON.parse(wrongRemoval.stderr), {
        ok: false,
        command: "apply-remove",
        code: "CAPABILITY_PLAN_APPROVAL_INVALID",
        phase: "precondition",
        recovery: "not-required",
      });
      assert.deepEqual(await gitRepositorySnapshot(linked), cleanAdded);
      assert.equal(
        await readFile(join(linked, ".egeria/project.yaml"), "utf8"),
        addedProjectSource,
      );
      assert.equal(
        await readFile(join(linked, ".egeria/state.json"), "utf8"),
        addedStateSource,
      );
      assert.equal(
        await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8"),
        addedMigrationSource,
      );

      const removal = await executeBuilt(applyRemoveArguments(linked, removalPlan.planFingerprint));
      assert.equal(removal.exitCode, 0, removal.stderr);
      assert.equal(removal.stderr, "");
      const removalEnvelope = JSON.parse(removal.stdout);
      const removalPaths = [
        ...removalPlan.actions.flatMap((action) =>
          action.kind === "preserve-file-and-eject" ? [] : [action.path],
        ),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort();
      assert.deepEqual(removalEnvelope, {
        ok: true,
        command: "apply-remove",
        result: {
          status: "verified-final-diff-approval-required",
          baseRevision: Buffer.from(cleanAdded.head).toString("utf8").trim(),
          capability: { identifier: "booking-calendly", version: "0.2.0" },
          migration: "remove-booking-calendly-0-2-0",
          changedPaths: removalPaths,
          preservedPaths: [],
          verificationChecks: core.capabilityRemovalVerificationChecks,
        },
      });
      const removedProjectSource = await readFile(
        join(linked, ".egeria/project.yaml"),
        "utf8",
      );
      const removedStateSource = await readFile(
        join(linked, ".egeria/state.json"),
        "utf8",
      );
      const removedMigrationSource = await readFile(
        join(linked, ".egeria/migrations.jsonl"),
        "utf8",
      );
      const removedProject = core.parseProjectYaml(removedProjectSource);
      const removedState = core.parseStateJson(removedStateSource);
      const removedMigrations = core.parseMigrationLog(removedMigrationSource);
      assert.equal(removedProject.ok, true);
      assert.equal(removedState.ok, true);
      assert.equal(removedMigrations.ok, true);
      assert.equal(removedProjectSource, initialProjectSource);
      assert.equal(
        removedProjectSource,
        core.serializeProjectYaml(removedProject.value),
      );
      assert.equal(
        removedStateSource,
        core.serializeStateJson(removedState.value),
      );
      assert.equal(
        removedMigrationSource,
        removedMigrations.value.map(core.serializeMigrationRecord).join(""),
      );
      assert.deepEqual(removedState.value.appliedMigrations, [
        "add-booking-calendly-0-2-0",
        "remove-booking-calendly-0-2-0",
      ]);
      assert.deepEqual(
        removedMigrations.value.map(({ identifier }) => identifier),
        removedState.value.appliedMigrations,
      );
      assert.deepEqual(
        await Promise.all(
          ["README.md", "apps/web/AGENTS.md"].map((path) =>
            readFile(join(linked, path), "utf8"),
          ),
        ),
        survivingGuidance,
      );
      assert.equal(
        removedState.value.installedCapabilities.some(
          ({ identifier }) => identifier === "booking-calendly",
        ),
        false,
      );
      await assertExactInstalledAgreement(linked);
      assert.doesNotMatch(
        removal.stdout,
        /private-planning-destination|calendly\.com|refs\/heads|\.git\/worktrees/u,
      );

      await commitAll(linked, "remove Calendly capability");
      const cleanRemoved = await gitRepositorySnapshot(linked);
      const repeatedRemoval = await executeBuilt(
        applyRemoveArguments(linked, removalPlan.planFingerprint),
      );
      assert.equal(repeatedRemoval.exitCode, 1);
      assert.equal(repeatedRemoval.stdout, "");
      assert.deepEqual(JSON.parse(repeatedRemoval.stderr), {
        ok: false,
        command: "apply-remove",
        code: "CAPABILITY_NOT_INSTALLED",
        capability: "booking-calendly",
      });
      assert.deepEqual(await gitRepositorySnapshot(linked), cleanRemoved);
      assert.equal(
        await readFile(join(linked, ".egeria/project.yaml"), "utf8"),
        removedProjectSource,
      );
      assert.equal(
        await readFile(join(linked, ".egeria/state.json"), "utf8"),
        removedStateSource,
      );
      assert.equal(
        await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8"),
        removedMigrationSource,
      );

      const readdPlanExecution = await executeBuilt(planAddArguments(linked));
      assert.equal(readdPlanExecution.exitCode, 0, readdPlanExecution.stderr);
      const readdPlan = JSON.parse(readdPlanExecution.stdout).result;
      assert.deepEqual(await gitRepositorySnapshot(linked), cleanRemoved);
      const readdition = await executeBuilt(applyAddArguments(linked, readdPlan.planFingerprint));
      assert.equal(readdition.exitCode, 0, readdition.stderr);
      assert.equal(readdition.stderr, "");
      const readdedProjectSource = await readFile(
        join(linked, ".egeria/project.yaml"),
        "utf8",
      );
      const readdedStateSource = await readFile(
        join(linked, ".egeria/state.json"),
        "utf8",
      );
      const readdedMigrationSource = await readFile(
        join(linked, ".egeria/migrations.jsonl"),
        "utf8",
      );
      const readdedProject = core.parseProjectYaml(readdedProjectSource);
      const readdedState = core.parseStateJson(readdedStateSource);
      const readdedMigrations = core.parseMigrationLog(readdedMigrationSource);
      assert.equal(readdedProject.ok, true);
      assert.equal(readdedState.ok, true);
      assert.equal(readdedMigrations.ok, true);
      assert.equal(readdedProjectSource, addedProjectSource);
      assert.equal(
        readdedProjectSource,
        core.serializeProjectYaml(readdedProject.value),
      );
      assert.equal(
        readdedStateSource,
        core.serializeStateJson(readdedState.value),
      );
      assert.equal(
        readdedMigrationSource,
        readdedMigrations.value.map(core.serializeMigrationRecord).join(""),
      );
      assert.deepEqual(readdedState.value.appliedMigrations, [
        "add-booking-calendly-0-2-0",
        "remove-booking-calendly-0-2-0",
        "add-booking-calendly-0-2-0",
      ]);
      assert.deepEqual(
        readdedMigrations.value.map(({ identifier }) => identifier),
        readdedState.value.appliedMigrations,
      );
      assert.equal(
        readdedState.value.installedCapabilities.some(
          ({ identifier }) => identifier === "booking-calendly",
        ),
        true,
      );
      await assertExactInstalledAgreement(linked);
      const primaryAfterLifecycle = await gitRepositorySnapshot(primary);
      assert.deepEqual(
        {
          head: primaryAfterLifecycle.head,
          status: primaryAfterLifecycle.status,
          indexVisibility: primaryAfterLifecycle.indexVisibility,
          tree: primaryAfterLifecycle.tree,
          operations: primaryAfterLifecycle.operations,
        },
        {
          head: primaryBefore.head,
          status: primaryBefore.status,
          indexVisibility: primaryBefore.indexVisibility,
          tree: primaryBefore.tree,
          operations: primaryBefore.operations,
        },
      );
    }, { archivedFixture: true });
  }
});

testForScope("booking-and-multilingual", "compiled booking lifecycle preserves prior specifications through removal and neighboring changes", { timeout: 3_600_000 }, async () => {
  const path = bookingBrowserSpecificationPath;
  const statePath = ".egeria/state.json";
  const fresh = await readFile(resolve(repositoryRoot,
    "packages/builder-core/templates/booking-calendly/application-environments/authored-fallback", path));
  for (const identifier of ["portfolio-calendly", "site-public-integrations"]) {
    const site = identifier === "site-public-integrations";
    const archive = await readArchivedGeneratedFixture(identifier);
    const priorBytes = Buffer.from(archive.get(path));
    const priorDeclaration = JSON.parse(Buffer.from(archive.get(statePath)).toString("utf8"))
      .managedSurfaces.find(surface => surface.path === path);
    assert.ok(priorDeclaration);
    assert.equal(priorDeclaration.fingerprint, core.fingerprintFileContent(priorBytes));
    assert.notDeepEqual(priorBytes, fresh);
    let currentPolicyStateSource;
    const fixtureOptions = site ? {
      async preparePrimary(directory) {
        const state = assertSuccess(core.parseStateJson(await readFile(join(directory, statePath), "utf8")));
        const current = state.managedSurfaces.find(surface => surface.path === path);
        assert.ok(current);
        assert.deepEqual({ ...current, fingerprint: priorDeclaration.fingerprint }, priorDeclaration);
        await writeFile(join(directory, path), priorBytes);
        currentPolicyStateSource = core.serializeStateJson({
          ...state, managedSurfaces: state.managedSurfaces.map(surface => surface.path === path ? priorDeclaration : surface),
        });
        await writeFile(join(directory, statePath), currentPolicyStateSource);
      },
    } : { archivedFixture: true };
    await withGitFixture(identifier, async ({ linked, primary }) => {
      const primaryBefore = withoutSharedRefs(await gitRepositorySnapshot(primary));
      const initialState = assertSuccess(core.parseStateJson(await readFile(join(linked, statePath), "utf8")));
      assert.deepEqual(initialState.managedSurfaces.find(surface => surface.path === path), priorDeclaration);
      assert.deepEqual(await readFile(join(linked, path)), priorBytes);
      const priorFiles = new Map([...archive].map(([name, content]) => [name, Buffer.from(content)]));
      if (site) {
        const contract = generatedFixtureContracts.find(value => value.identifier === identifier);
        assert.ok(contract);
        assert.equal(typeof currentPolicyStateSource, "string");
        priorFiles.clear();
        for (const entry of await listTree(resolve(repositoryRoot, contract.relativeRoot))) {
          if (entry.kind === "file") priorFiles.set(entry.path, Buffer.from(entry.content, "base64"));
        }
        priorFiles.set(path, priorBytes);
        priorFiles.set(statePath, Buffer.from(currentPolicyStateSource));
      }
      const actualFiles = (await listTree(linked, { omitGitMetadata: true })).filter(entry => entry.kind === "file");
      assert.deepEqual(actualFiles.map(entry => entry.path).sort(), [...priorFiles.keys()].sort());
      for (const entry of actualFiles) {
        assert.deepEqual(Buffer.from(entry.content, "base64"), priorFiles.get(entry.path), entry.path);
        assert.equal((await lstat(join(linked, entry.path))).mode & 0o111, 0, entry.path);
      }
      await assertExactInstalledAgreement(linked);
      const lock = await readFile(join(linked, "pnpm-lock.yaml"));
      const workspace = await readFile(join(linked, "pnpm-workspace.yaml"));
      const localePath = "apps/web/content/fr-CA/localized-content.yaml";
      let authoredLocale;
      if (site) {
        const original = await readFile(join(linked, localePath), "utf8");
        authoredLocale = original.replace("description: Un site Web public de plusieurs pages.", "description: Le site public de notre atelier.");
        assert.notEqual(authoredLocale, original);
        await writeFile(join(linked, localePath), authoredLocale);
        await commitAll(linked, "retain an authored localized page description");
      }
      const operations = [
        ...(site ? [{ capability: "analytics", operation: "remove", plan: planAnalyticsRemoveArguments, apply: applyAnalyticsRemoveArguments }] : []),
        { capability: "booking-calendly", operation: "remove", plan: planRemoveArguments, apply: applyRemoveArguments },
        { capability: "booking-calendly", operation: "add", plan: planAddArguments, apply: applyAddArguments },
      ];
      const migrations = [...initialState.appliedMigrations];
      for (const { capability, operation, plan: planArguments, apply: applyArguments } of operations) {
        const before = await gitRepositorySnapshot(linked);
        const planning = await executeBuilt(planArguments(linked));
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.equal(planning.stderr, "");
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        assert.deepEqual(plan.capability, { identifier: capability, version: "0.2.0" });
        assert.match(plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
        if (capability === "analytics") assert.ok(plan.actions.every(action => action.path !== path));
        if (capability === "booking-calendly" && operation === "remove") {
          assert.equal(plan.actions.find(action => action.path === path)?.kind, "delete-file");
        }
        const execution = await executeBuilt(applyArguments(linked, plan.planFingerprint));
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(execution.stderr, "");
        const result = JSON.parse(execution.stdout).result;
        assert.equal(result.status, "verified-final-diff-approval-required");
        assert.equal(result.baseRevision, Buffer.from(before.head).toString("utf8").trim());
        assert.deepEqual(result.capability, plan.capability);
        assert.equal(result.migration, `${operation}-${capability}-0-2-0`);
        assert.deepEqual(result.changedPaths, [
          ...plan.actions.flatMap(action => action.kind === "preserve-file-and-eject" ? [] : [action.path]),
          ".egeria/migrations.jsonl", ".egeria/state.json",
        ].sort());
        if (operation === "remove") assert.deepEqual(result.preservedPaths, []);
        assert.deepEqual(result.verificationChecks, operation === "add"
          ? core.capabilityAdditionVerificationChecks : core.capabilityRemovalVerificationChecks);
        migrations.push(result.migration);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, statePath), "utf8")));
        const declaration = state.managedSurfaces.find(surface => surface.path === path);
        const installed = assertSuccess(await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(linked)));
        if (capability === "analytics") {
          assert.deepEqual(await readFile(join(linked, path)), priorBytes);
          assert.deepEqual(declaration, priorDeclaration);
          assert.equal(installed.renderingContext.retainBookingBrowserSpecification, true);
        } else if (operation === "remove") {
          await assert.rejects(lstat(join(linked, path)), { code: "ENOENT" });
          assert.equal(declaration, undefined);
          assert.equal(Object.hasOwn(installed.renderingContext, "retainBookingBrowserSpecification"), false);
        } else {
          assert.deepEqual(await readFile(join(linked, path)), fresh);
          assert.deepEqual(declaration, { ...priorDeclaration, fingerprint: core.fingerprintFileContent(fresh) });
          assert.equal(Object.hasOwn(installed.renderingContext, "retainBookingBrowserSpecification"), false);
        }
        const booking = capability === "analytics" || operation === "add";
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        assert.deepEqual(project.capabilitySettings["booking-calendly"], booking ? planSettings : undefined);
        await assertCapabilityLifecycleState(linked, migrations, [
          ...(booking ? ["booking-calendly"] : []), ...(site ? ["multilingual"] : []),
        ]);
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), lock);
        assert.deepEqual(await readFile(join(linked, "pnpm-workspace.yaml")), workspace);
        if (site) {
          assert.equal(await readFile(join(linked, localePath), "utf8"), authoredLocale);
          assert.ok(state.installedCapabilities.some(value => value.identifier === "contact-form-web3forms"));
        }
        await commitAll(linked, `${operation} ${capability} from retained booking source`);
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), primaryBefore);
    }, { ...fixtureOptions, branch: `prior-booking-${identifier}` });
  }
});

testForScope("booking-and-multilingual", "compiled removal preserves modified and already-ejected application surfaces", async () => {
  await withGitFixture(
    "portfolio",
    async ({ linked, primary }) => {
      await replaceFakeLockfileWithFixture(linked, "portfolio");
      const primaryBefore = await gitRepositorySnapshot(primary);
      const modifiedPath = "apps/web/content/en-CA/booking-calendly.yaml";
      const ejectedPath =
        "apps/web/src/integrations/booking-calendly/booking-content.ts";
      const modifiedSource = `${await readFile(join(linked, modifiedPath), "utf8")}\n# application change\n`;
      const ejectedSource = 'export const applicationBookingNote = "Preserved application content";\n';
      await writeFile(join(linked, modifiedPath), modifiedSource);
      await writeFile(join(linked, ejectedPath), ejectedSource);

      const projectPath = join(linked, ".egeria/project.yaml");
      const statePath = join(linked, ".egeria/state.json");
      const project = core.parseProjectYaml(await readFile(projectPath, "utf8"));
      const state = core.parseStateJson(await readFile(statePath, "utf8"));
      assert.equal(project.ok, true);
      assert.equal(state.ok, true);
      const ejectedProjectSource = core.serializeProjectYaml({
        ...project.value,
        ejectedAreas: [ejectedPath],
      });
      await writeFile(projectPath, ejectedProjectSource);
      const ejectedState = {
        ...state.value,
        managedSurfaces: state.value.managedSurfaces.map((surface) =>
          surface.path === ejectedPath
            ? { ...surface, ownership: "ejected" }
            : surface.identifier === "builder-project-configuration"
              ? {
                  ...surface,
                  fingerprint: core.fingerprintFileContent(
                    new TextEncoder().encode(ejectedProjectSource),
                  ),
                }
              : surface,
        ),
        ejections: [ejectedPath],
      };
      await writeFile(statePath, core.serializeStateJson(ejectedState));
      await commitAll(linked, "modify and eject Calendly surfaces");
      const cleanBefore = await gitRepositorySnapshot(linked);
      const controlsBeforePlan = {
        project: await readFile(projectPath, "utf8"),
        state: await readFile(statePath, "utf8"),
        migrations: await readFile(
          join(linked, ".egeria/migrations.jsonl"),
          "utf8",
        ),
      };

      const planExecution = await executeBuilt(planRemoveArguments(linked));
      assert.equal(planExecution.exitCode, 0, planExecution.stderr);
      const plan = JSON.parse(planExecution.stdout).plan;
      assert.deepEqual(await gitRepositorySnapshot(linked), cleanBefore);
      assert.deepEqual(
        {
          project: await readFile(projectPath, "utf8"),
          state: await readFile(statePath, "utf8"),
          migrations: await readFile(
            join(linked, ".egeria/migrations.jsonl"),
            "utf8",
          ),
        },
        controlsBeforePlan,
      );
      assert.deepEqual(
        plan.actions
          .filter(({ kind }) => kind === "preserve-file-and-eject")
          .map(({ path }) => path),
        [ejectedPath, modifiedPath].sort(),
      );

      const removal = await executeBuilt(applyRemoveArguments(linked, plan.planFingerprint));
      assert.equal(removal.exitCode, 0, removal.stderr);
      assert.equal(removal.stderr, "");
      const envelope = JSON.parse(removal.stdout);
      assert.deepEqual(envelope.result.preservedPaths, [
        ejectedPath,
        modifiedPath,
      ].sort());
      assert.equal(envelope.result.changedPaths.includes(ejectedPath), false);
      assert.equal(envelope.result.changedPaths.includes(modifiedPath), false);
      assert.equal(await readFile(join(linked, modifiedPath), "utf8"), modifiedSource);
      assert.equal(await readFile(join(linked, ejectedPath), "utf8"), ejectedSource);

      const finalProjectSource = await readFile(projectPath, "utf8");
      const finalStateSource = await readFile(statePath, "utf8");
      const finalMigrationSource = await readFile(
        join(linked, ".egeria/migrations.jsonl"),
        "utf8",
      );
      const finalProject = core.parseProjectYaml(finalProjectSource);
      const finalState = core.parseStateJson(finalStateSource);
      const finalMigrations = core.parseMigrationLog(finalMigrationSource);
      assert.equal(finalProject.ok, true);
      assert.equal(finalState.ok, true);
      assert.equal(finalMigrations.ok, true);
      assert.equal(
        finalProjectSource,
        core.serializeProjectYaml(finalProject.value),
      );
      assert.equal(finalStateSource, core.serializeStateJson(finalState.value));
      assert.equal(
        finalMigrationSource,
        finalMigrations.value.map(core.serializeMigrationRecord).join(""),
      );
      assert.deepEqual(finalProject.value.ejectedAreas, envelope.result.preservedPaths);
      assert.deepEqual(finalState.value.ejections, envelope.result.preservedPaths);
      const changedSurfacePaths = new Set([
        ...expectedPlanActions(true).map(({ path }) => path),
        ".egeria/migrations.jsonl",
      ]);
      for (const priorSurface of ejectedState.managedSurfaces) {
        if (
          priorSurface.owner.kind === "capability" &&
          priorSurface.owner.identifier === "booking-calendly"
        ) {
          continue;
        }
        if (changedSurfacePaths.has(priorSurface.path)) {
          continue;
        }
        assert.deepEqual(
          finalState.value.managedSurfaces.find(
            ({ identifier }) => identifier === priorSurface.identifier,
          ),
          priorSurface,
        );
      }
      await assertExactInstalledAgreement(linked, {
        allowPreservedCalendly: true,
      });
      assert.deepEqual(
        withoutSharedRefs(await gitRepositorySnapshot(primary)),
        withoutSharedRefs(primaryBefore),
      );
    },
    {
      bookingCalendly: planSettings,
      branch: "apply-remove-preservation-test",
    },
  );
});

testForScope("booking-and-multilingual", "compiled multilingual routing failure retains the transformed counterpart and old receipts", async () => {
  const options = { preparePrimary: root => installRoutingSpecificationView(root, true) };
  await withGitFixture("site", async ({ linked, primary }) => {
    const before = await gitRepositorySnapshot(linked);
    const primaryBefore = await gitRepositorySnapshot(primary);
    const inspection = await core.inspectGitWorktree({ root: linked });
    assert.equal(inspection.ok, true);
    const controls = await Promise.all(["state.json", "migrations.jsonl"].map(name => readFile(join(linked, ".egeria", name))));
    const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
    const planning = await executeBuilt(planMultilingualAddArguments(linked));
    assert.equal(planning.exitCode, 0, planning.stderr);
    const plan = JSON.parse(planning.stdout).result;
    assert.deepEqual(await gitRepositorySnapshot(linked), before);
    await withFailingPnpm(async path => {
      const environment = { PATH: path, TMPDIR: tmpdir(), TMP: tmpdir(), TEMP: tmpdir() };
      const stale = await executeBuilt(applyMultilingualAddArguments(linked, `sha256:${"f".repeat(64)}`), environment);
      assert.equal(stale.exitCode, 1, stale.stdout);
      assert.equal(JSON.parse(stale.stderr).code, "CAPABILITY_PLAN_APPROVAL_INVALID");
      assert.deepEqual(await gitRepositorySnapshot(linked), before);
      const failure = await executeBuilt(applyMultilingualAddArguments(linked, plan.planFingerprint), environment);
      assert.equal(failure.exitCode, 1, failure.stdout);
      assert.deepEqual(JSON.parse(failure.stderr), {
        ok: false, command: "apply-add", code: "CAPABILITY_VERIFICATION_FAILED", phase: "verify", recovery: "inspect-worktree",
      });
    });
    const targetProject = { ...project, selectedCapabilities: [...project.selectedCapabilities, "multilingual"] };
    assert.deepEqual(await readFile(join(linked, routingSpecificationPath)), await expectedRoutingSpecification(targetProject, true));
    assert.deepEqual(await Promise.all(["state.json", "migrations.jsonl"].map(name => readFile(join(linked, ".egeria", name)))), controls);
    assert.deepEqual(await core.inspectGitExpectedChanges({ root: linked, identity: inspection.identity, expectedPaths: plan.actions.map(action => action.path) }), { ok: true });
    assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
  }, options);

  await withSuccessfulPnpm(async path => {
    await withGitFixture("site", async ({ linked, primary }) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      await applyCompiledCapabilityAddition(linked, "multilingual", { PATH: path, TMPDIR: tmpdir(), TMP: tmpdir(), TEMP: tmpdir() });
      await assertCapabilityLifecycleState(linked, ["add-multilingual-0-1-1"], ["multilingual"]);
      await assertRoutingSpecificationView(linked, true);
      assert.deepEqual(await gitRepositorySnapshot(primary), primaryBefore);
    }, options);
  });
});

testForScope("booking-and-multilingual", "compiled removal verification failure retains a representative transformation and old receipts", async () => {
  await withGitFixture(
    "portfolio",
    async ({ linked, primary }) => {
      await replaceFakeLockfileWithFixture(linked, "portfolio");
      const primaryBefore = await gitRepositorySnapshot(primary);
      const preservedPath =
        "apps/web/src/integrations/booking-calendly/booking-content.ts";
      const invalidSource = "export const broken = ;\n";
      await writeFile(join(linked, preservedPath), invalidSource);
      await commitAll(linked, "make Calendly application source invalid");
      const initialInspection = await core.inspectGitWorktree({ root: linked });
      assert.equal(initialInspection.ok, true);
      const controlsBefore = await Promise.all(
        ["state.json", "migrations.jsonl"].map((name) =>
          readFile(join(linked, ".egeria", name)),
        ),
      );
      const planExecution = await executeBuilt(planRemoveArguments(linked));
      assert.equal(planExecution.exitCode, 0, planExecution.stderr);
      const plan = JSON.parse(planExecution.stdout).plan;
      assert.equal(
        plan.actions.find(({ path }) => path === preservedPath).kind,
        "preserve-file-and-eject",
      );

      const removal = await executeBuilt(applyRemoveArguments(linked, plan.planFingerprint));
      assert.equal(removal.exitCode, 1);
      assert.equal(removal.stdout, "");
      assert.equal(removal.stderr.trimEnd().split("\n").length, 1);
      assert.deepEqual(JSON.parse(removal.stderr), {
        ok: false,
        command: "apply-remove",
        code: "CAPABILITY_VERIFICATION_FAILED",
        phase: "verify",
        recovery: "inspect-worktree",
      });
      assert.equal(
        await readFile(join(linked, preservedPath), "utf8"),
        invalidSource,
      );
      assert.deepEqual(
        await Promise.all(
          ["state.json", "migrations.jsonl"].map((name) =>
            readFile(join(linked, ".egeria", name)),
          ),
        ),
        controlsBefore,
      );
      const transformedProject = core.parseProjectYaml(
        await readFile(join(linked, ".egeria/project.yaml"), "utf8"),
      );
      assert.equal(transformedProject.ok, true);
      assert.equal(
        transformedProject.value.selectedCapabilities.includes(
          "booking-calendly",
        ),
        false,
      );
      assert.deepEqual(transformedProject.value.ejectedAreas, [preservedPath]);
      assert.deepEqual(
        await core.inspectGitExpectedChanges({
          root: linked,
          identity: initialInspection.identity,
          expectedPaths: plan.actions.flatMap((action) =>
            action.kind === "preserve-file-and-eject" ? [] : [action.path],
          ),
        }),
        { ok: true },
      );
      assert.deepEqual(
        withoutSharedRefs(await gitRepositorySnapshot(primary)),
        withoutSharedRefs(primaryBefore),
      );
      assert.doesNotMatch(
        removal.stderr,
        /export const broken|calendly\.com|refs\/heads|\.git\/worktrees/u,
      );
    },
    {
      bookingCalendly: planSettings,
      branch: "apply-remove-verification-failure-test",
    },
  );
});

test("the built entry emits one JSON line with exact process exits", async () => {
  await withGeneratedFixture(async (directory) => {
    const entry = resolve(packageRoot, "dist/index.js");
    const healthy = await executeNode([
      entry,
      "doctor",
      "--directory",
      directory,
    ]);

    assert.equal(healthy.exitCode, 0);
    assert.equal(healthy.stderr, "");
    assert.deepEqual(healthy.stdout.trimEnd().split("\n"), [
      JSON.stringify({
        ok: true,
        command: "doctor",
        result: { healthy: true, diagnostics: [] },
      }),
    ]);

    const invalid = await executeNode([entry, "doctor", "--unknown", "value"]);
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(
      invalid.stderr,
      `${JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })}\n`,
    );
  });
});

for (const [archivedFixture, packageVersion] of [[true, "0.1.0"], [false, "0.3.0"]]) {
  test(`compiled diagnostics report owned manifest drift for installed Standards ${packageVersion}`, async () => {
    await withGitFixture("app", async ({ linked }) => {
      const path = "apps/web/package.json";
      const source = JSON.parse(await readFile(join(linked, path), "utf8"));
      assert.equal(source.devDependencies["@egeria-systems/standards"], packageVersion);
      const ordinaryTypecheck = "next typegen && tsc --noEmit";
      const boundaryTypecheck = `${ordinaryTypecheck} && node scripts/check-application-boundaries.mjs`;
      assert.equal(source.scripts.typecheck, archivedFixture ? ordinaryTypecheck : boundaryTypecheck);
      const changes = [
        ["standards-package", { ...source, devDependencies: { ...source.devDependencies,
          "@egeria-systems/standards": archivedFixture ? "0.3.0" : "0.1.0" } }],
        ["builder-web-typecheck-script", { ...source, scripts: { ...source.scripts,
          typecheck: archivedFixture ? boundaryTypecheck : ordinaryTypecheck } }],
      ];
      for (const [identifier, manifest] of changes) {
        await writeFile(join(linked, path), JSON.stringify(manifest, null, 2) + "\n");
        const before = await gitRepositorySnapshot(linked);
        for (const command of ["infer", "doctor", "diff"]) {
          const output = await executeBuilt([command, "--directory", linked]);
          assert.equal(output.exitCode, command === "infer" ? 0 : 1, output.stderr);
          assert.equal(output.stderr, "", command);
          const { ok, result } = JSON.parse(output.stdout);
          assert.equal(ok, true, command);
          if (command === "infer") {
            assert.equal(result.state.kind, "valid");
            assert.equal(result.surfaces.find(surface => surface.identifier === identifier)?.status, "drifted");
          } else if (command === "doctor") {
            assert.equal(result.healthy, false);
            assert.ok(result.diagnostics.some(diagnostic => diagnostic.code === "MANAGED_SURFACE_DRIFT" &&
              diagnostic.path === path && diagnostic.context.status === "drifted"));
          } else {
            assert.equal(result.equal, false);
            assert.ok(result.differences.some(difference => difference.kind === "managed-surface-drift" &&
              difference.path === path));
          }
          assert.deepEqual(await gitRepositorySnapshot(linked), before);
        }
      }
    }, { archivedFixture });
  });
}

test("compiled doctor diagnoses a missing released launcher and requires its installed record", async () => {
  await withGeneratedFixture(async directory => {
    const launcher = "apps/web/scripts/check-application-boundaries.mjs";
    const statePath = join(directory, ".egeria/state.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    await rm(join(directory, launcher));
    const before = await listTree(directory);
    const missing = await executeBuilt(["doctor", "--directory", directory]);
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stderr, "");
    const diagnosis = JSON.parse(missing.stdout).result;
    assert.ok(diagnosis.diagnostics.some(diagnostic => diagnostic.code === "MANAGED_SURFACE_DRIFT" &&
      diagnostic.path === launcher && diagnostic.context.status === "missing"));
    assert.deepEqual(await listTree(directory), before);

    const recorded = state.managedSurfaces.find(({ path }) => path === launcher);
    for (const replacement of [undefined, { ...recorded, fingerprint: `sha256:${"0".repeat(64)}` }]) {
      const managedSurfaces = state.managedSurfaces.filter(({ path }) => path !== launcher);
      if (replacement !== undefined) managedSurfaces.push(replacement);
      await writeFile(statePath, JSON.stringify({ ...state, managedSurfaces }) + "\n");
      const invalid = await listTree(directory);
      const refused = await executeBuilt(["doctor", "--directory", directory]);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stdout, "");
      assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "PROJECT_INSPECTION_INVALID" });
      assert.deepEqual(await listTree(directory), invalid);
    }
  }, "app");
});

test("compiled doctor refuses competing Standards declarations alongside the owned dev dependency", async () => {
  await withGeneratedFixture(async directory => {
    const path = join(directory, "apps/web/package.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    for (const section of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      const declarations = { ...manifest[section], "@egeria-systems/standards": "0.1.0" };
      await writeFile(path, JSON.stringify({ ...manifest, [section]: declarations }) + "\n");
      const before = await listTree(directory);
      const refused = await executeBuilt(["doctor", "--directory", directory]);
      assert.equal(refused.exitCode, 1, refused.stdout);
      assert.equal(refused.stdout, "");
      assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "PROJECT_INSPECTION_INVALID" });
      assert.deepEqual(await listTree(directory), before);
    }
  }, "site");
});

for (const [profile, lockFamily] of [["site", "app-0.3.0"], ["app", "app-0.2.7-persistence"]]) {
  for (const [version, descriptor, seed, archivedFixture] of [
    ["0.1.0", profile === "site" ? "0.9.0" : "0.10.0", "pnpm-lock.glob-14.0.3-cross-spawn-7.0.6.yaml", true],
    ["0.3.0", profile === "site" ? "0.11.0" : "0.12.0", "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml", false],
  ]) {
    testForScope("app-transitions", `compiled ${profile} lifecycle preserves Standards family ${version} with production verification`, { timeout: 20 * 60_000 }, async () => {
      const manifestPath = "apps/web/package.json";
      const policies = profile === "site" && version === "0.3.0" ? [false, true] : [false];
      for (const previousNextPolicy of policies) await withGitFixture(profile, async ({ linked }) => {
        const before = await gitRepositorySnapshot(linked);
        if (previousNextPolicy) {
          const snapshot = assertSuccess(await core.readVerifiedProjectSnapshot(core.createFileSystemRepositoryReader(linked)));
          assert.equal(snapshot.renderingContext.retainDependencyPolicy, "next-16.5.2");
        }
        const adding = profile === "app";
        const operation = adding ? "add" : "profile-transition";
        const flags = ["--directory", linked, ...(adding ? ["--capability", "application-persistence"] : ["--to-profile", "app"])];
        const planned = await executeBuilt([`plan-${operation}`, ...flags]);
        assert.equal(planned.exitCode, 0, planned.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const approval = JSON.parse(planned.stdout);
        const { planFingerprint } = adding ? approval.result : approval.plan;
        const stale = await executeBuilt([`apply-${operation}`, ...flags, "--approved-plan", `sha256:${"0".repeat(64)}`]);
        assert.equal(stale.exitCode, 1, stale.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const applied = await executeBuilt([`apply-${operation}`, ...flags, "--approved-plan", planFingerprint]);
        assert.equal(applied.exitCode, 0, applied.stderr);
        assert.equal(JSON.parse(applied.stdout).result.status, "verified-final-diff-approval-required");
        const manifest = JSON.parse(await readFile(join(linked, manifestPath), "utf8"));
        assert.equal(manifest.devDependencies["@egeria-systems/standards"], version);
        assert.equal(manifest.description, "Application-owned local lifecycle witness");
        assert.equal(manifest.scripts.custom, "node custom-script.mjs");
        const expectedCheck = "next typegen && tsc --noEmit" + (archivedFixture ? "" : " && node scripts/check-application-boundaries.mjs");
        assert.equal(manifest.scripts.typecheck, expectedCheck);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.equal(state.installedCapabilities.find(value => value.identifier === "standards")?.version, descriptor);
        const expectedSeed = previousNextPolicy ? "pnpm-lock.standards-0.3.0.yaml" : seed;
        const seedPath = resolve(repositoryRoot, `packages/builder-core/lockfiles/web-recipe-${lockFamily}-next-${archivedFixture ? "16.4.5" : "16.5.2"}`, expectedSeed);
        const lock = await readFile(join(linked, "pnpm-lock.yaml"));
        assert.deepEqual(lock, await readFile(seedPath));
        if (previousNextPolicy) {
          assert.equal(core.fingerprintFileContent(lock), "sha256:d05f6aea1f05dd740374f82ef5e0445e1c39345f2f3aef56f1cae2254eddca29");
          assert.equal(core.fingerprintFileContent(await readFile(join(linked, "pnpm-workspace.yaml"))), "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9");
          assert.equal(state.lastSuccessfulVerification.kind, "profile-transition");
          assert.deepEqual(state.lastSuccessfulVerification.checks, core.appProfileTransitionPersistedVerificationChecks);
          const persisted = await gitRepositorySnapshot(linked);
          for (const command of ["infer", "doctor", "diff"]) {
            const output = await executeBuilt([command, "--directory", linked]);
            assert.equal(output.exitCode, 0, output.stderr);
            const { ok, result } = JSON.parse(output.stdout);
            assert.equal(ok, true, command);
            if (command === "infer") {
              assert.equal(result.state.kind, "valid");
              assert.deepEqual(result.capabilities.filter(({ category }) => category === "confirmed").map(({ identifier }) => identifier).sort(),
                state.installedCapabilities.map(({ identifier }) => identifier).sort());
            } else if (command === "doctor") {
              assert.deepEqual(result, { healthy: true, diagnostics: [] });
            } else {
              assert.equal(result.equal, true);
            }
            assert.deepEqual(await gitRepositorySnapshot(linked), persisted);
          }
        } else if (!archivedFixture) {
          const expectedWorkspace = adding ? "sha256:04c55496b4093b66c7afdf8d2e9da3024c80e3f564d1df342f6f1fbc155ab4b1"
            : "sha256:631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad";
          assert.equal(core.fingerprintFileContent(await readFile(join(linked, "pnpm-workspace.yaml"))), expectedWorkspace);
          assert.equal(state.managedSurfaces.find(surface => surface.path === "pnpm-workspace.yaml").fingerprint, expectedWorkspace);
        }
        await assertExactInstalledAgreement(linked);
      }, {
        archivedFixture,
        async preparePrimary(root) {
          if (previousNextPolicy) {
            const ancestor = "f12ced62894e1884ef78a0b2433a78db8ab5abd7";
            const fixtureRoot = "fixtures/generated/site-0.13.0-next-16.5.2";
            const listing = new TextDecoder().decode(await executeGit(repositoryRoot, ["ls-tree", "-r", "-z", ancestor, "--", fixtureRoot], true));
            const records = listing.split("\0").filter(Boolean).map(entry => {
              const [metadata, path] = entry.split("\t");
              assert.match(metadata, /^100644 blob [a-f0-9]{40}$/u);
              assert.ok(path.startsWith(fixtureRoot + "/"));
              return path.slice(fixtureRoot.length + 1);
            }).sort();
            assert.equal(records.length, 99);
            assert.deepEqual((await listTree(root)).filter(({ kind }) => kind === "file").map(({ path }) => path).sort(), records);
            const inventory = [];
            for (const path of records) {
              const absolute = join(root, path);
              const source = Buffer.from(await executeGit(repositoryRoot, ["show", `${ancestor}:${fixtureRoot}/${path}`], true));
              const stats = await lstat(absolute);
              assert.equal(stats.isFile() && (stats.mode & 0o111) === 0, true, path);
              if (!(await readFile(absolute)).equals(source)) await writeFile(absolute, source);
              assert.deepEqual(await readFile(absolute), source, path);
              inventory.push({ path, fingerprint: core.fingerprintFileContent(source).slice("sha256:".length) });
            }
            assert.equal(core.fingerprintFileContent(Buffer.from(JSON.stringify(inventory))), "sha256:7948628ad4d9a3adffcf316edc4bd9352f31ffb2202b2a6ab265e4c5b91a4304");
            for (const [path, fingerprint] of [
              ["pnpm-workspace.yaml", "sha256:fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd"],
              ["pnpm-lock.yaml", "sha256:0e1dd754eedc8e8dc9a64bfbf706397e3d8192a6a648f1c071595d88b1f661f1"],
              [".egeria/state.json", "sha256:152d92d948506207f41bd8f68c15e312376a4aae89efb54333ca95f9603cf7f6"],
            ]) assert.equal(core.fingerprintFileContent(await readFile(join(root, path))), fingerprint, path);
          }
          const path = join(root, manifestPath);
          const manifest = JSON.parse(await readFile(path, "utf8"));
          manifest.description = "Application-owned local lifecycle witness";
          manifest.scripts.custom = "node custom-script.mjs";
          await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
        },
      });
    });
  }
}

for (const cohort of lifecycleCohorts) {
  testForScope("app-transitions", `compiled ${cohort.label} portfolio app transition refuses without admitted visuals`, async () => {
    await withAppTransitionFixture("portfolio", false, async ({ linked }) => {
      const before = await gitRepositorySnapshot(linked);
      const planning = await executeBuilt(planProfileTransitionArguments(linked, "app"));
      assert.equal(planning.exitCode, 1);
      assert.equal(planning.stdout, "");
      assert.deepEqual(JSON.parse(planning.stderr), {
        ok: false, command: "plan-profile-transition",
        code: "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED", recovery: "not-required",
      });
      assert.deepEqual(await gitRepositorySnapshot(linked), before);
    }, cohort.generation);
  });
}

for (const generation of [
  { name: "current", generation: "current", recipe: "0.3.0", vitest: "5.0.3", catalogSnapshot: createGenerationRenderingContext().catalogSnapshot },
]) {
  testForScope("foundation-optionals", `compiled ${generation.name} app optional lifecycle completes production verification`, { timeout: 1_800_000 }, async (context) => {
    await withGitFixture("app", async ({ linked, primary }) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      const foundationPaths = assertSuccess(core.createVerifiedCapabilityCatalog())
        .find(({ identifier }) => identifier === "app-foundation").managedSurfaces
        .filter(({ fingerprintTarget }) => fingerprintTarget.kind === "file")
        .map(({ path }) => path);
      const foundationBefore = await Promise.all(foundationPaths.map((path) => readFile(join(linked, path))));
      const originalLock = await readFile(join(linked, "pnpm-lock.yaml"));
      const expectedMigrations = [];
      const selected = [];
      const output = [];

      async function assertAppState(checks) {
        await assertCapabilityLifecycleState(linked, expectedMigrations, selected, generation);
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), originalLock);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.deepEqual(state.origin, { profile: "app", recipeVersion: generation.recipe });
        assert.deepEqual(state.lastSuccessfulVerification.checks, checks);
        assert.equal(JSON.parse(await readFile(join(linked, "apps/web/package.json"), "utf8")).devDependencies.vitest, generation.vitest);
        assert.deepEqual(await Promise.all(foundationPaths.map((path) => readFile(join(linked, path)))), foundationBefore);
      }

      for (const identifier of ["booking-calendly", "multilingual", "analytics"]) {
        const started = performance.now();
        const addition = await applyCompiledCapabilityAddition(linked, identifier);
        output.push(addition.execution.stdout);
        selected.push(identifier);
        expectedMigrations.push(`add-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`);
        await assertAppState(core.appCapabilityAdditionPersistedVerificationChecks);
        await commitAll(linked, `add ${identifier} capability`);
        context.diagnostic(`${identifier} addition with Worker integration: ${Math.round(performance.now() - started)} ms`);
      }

      const composedBefore = await gitRepositorySnapshot(linked);
      const multilingualRemoval = await executeBuilt(planMultilingualRemoveArguments(linked));
      assert.equal(multilingualRemoval.exitCode, 0, multilingualRemoval.stderr);
      assert.deepEqual(await gitRepositorySnapshot(linked), composedBefore);
      output.push(multilingualRemoval.stdout);

      for (const [identifier, planArguments, applyArguments] of [
        ["analytics", planAnalyticsRemoveArguments, applyAnalyticsRemoveArguments],
        ["multilingual", planMultilingualRemoveArguments, applyMultilingualRemoveArguments],
        ["booking-calendly", planRemoveArguments, applyRemoveArguments],
      ]) {
        const started = performance.now();
        const before = await gitRepositorySnapshot(linked);
        const planning = await executeBuilt(planArguments(linked));
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.equal(planning.stderr, "");
        const plan = JSON.parse(planning.stdout).plan;
        assert.match(plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const removal = await executeBuilt(applyArguments(linked, plan.planFingerprint));
        assert.equal(removal.exitCode, 0, removal.stderr);
        assert.equal(removal.stderr, "");
        assert.deepEqual(JSON.parse(removal.stdout), {
          ok: true,
          command: "apply-remove",
          result: {
            status: "verified-final-diff-approval-required",
            baseRevision: Buffer.from(before.head).toString("utf8").trim(),
            capability: { identifier, version: identifier === "multilingual" ? "0.1.1" : "0.2.0" },
            migration: `remove-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`,
            changedPaths: [...plan.actions.filter(({ kind }) => kind !== "preserve-file-and-eject").map(({ path }) => path), ".egeria/migrations.jsonl", ".egeria/state.json"].sort(),
            preservedPaths: [],
            verificationChecks: core.appCapabilityRemovalVerificationChecks,
          },
        });
        output.push(removal.stdout);
        selected.splice(selected.indexOf(identifier), 1);
        expectedMigrations.push(`remove-${identifier}-${identifier === "multilingual" ? "0-1-1" : "0-2-0"}`);
        await assertAppState(core.appCapabilityRemovalPersistedVerificationChecks);
        await commitAll(linked, `remove ${identifier} capability`);
        context.diagnostic(`${identifier} removal with Worker integration: ${Math.round(performance.now() - started)} ms`);
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
      assert.doesNotMatch(output.join(""), /private-planning-destination|calendly\.com|0123456789abcdef|G-ABCDEF1234|clarity123|search-console-verification|refs\/heads|\.git\/worktrees/u);
    }, {
      generation: generation.generation,
      preparePrimary: generation.preparePrimary,
      branch: `${generation.name}-app-optional-lifecycle-test`,
    });
  });
}


const healthFoundationPaths = [
  "apps/web/app/api/health/route.ts",
  "apps/web/src/application/health.ts",
  "apps/web/src/composition/server-health.ts",
  "apps/web/src/delivery/health-route.ts",
  "apps/web/tests/integration/health-worker.test.ts",
  "apps/web/tests/unit/health-route.test.ts",
];

async function readFoundationHealth(root) {
  return new Map(await Promise.all(healthFoundationPaths.map(async path => [path, await readFile(join(root, path))])));
}

async function assertFoundationHealth(root, expected, state) {
  for (const [path, bytes] of expected) {
    assert.deepEqual(await readFile(join(root, path)), bytes, path);
    assert.equal(state.managedSurfaces.find(surface => surface.path === path)?.fingerprint,
      core.fingerprintFileContent(bytes), path);
  }
}

async function assertCompiledFoundationChanges(root, identity, plan, result) {
  const expectedPaths = [...new Set([
    ...plan.actions.filter(({ kind }) => kind !== "preserve-file-and-eject").map(({ path }) => path),
    ".egeria/migrations.jsonl", ".egeria/state.json",
  ])].sort();
  assert.deepEqual(result.changedPaths, expectedPaths);
  assert.equal(result.baseRevision, identity.revision);
  assert.deepEqual(await core.inspectGitExpectedChanges({ root, identity, expectedPaths }), { ok: true });
}

for (const cohort of lifecycleCohorts) for (const profile of ["portfolio", "site"].filter(profile => Object.hasOwn(cohort, profile))) {
  testForScope("foundation-optionals", `compiled ${cohort.label} email lifecycle on ${profile} verifies and retains its foundation`, { timeout: 1_200_000 }, async () => {
    await withGitFixture(profile, async ({ linked, primary }) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      const initialProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
      assert.equal(initialProject.selectedCapabilities.includes("app-foundation"), false);
      for (const path of healthFoundationPaths) await assert.rejects(readFile(join(linked, path)), { code: "ENOENT" });
      const appFixture = generatedFixtureContracts.find(({ identifier }) => identifier === "app");
      const freshHealth = await readFoundationHealth(join(repositoryRoot, appFixture.relativeRoot));
      const renderingContext = withCurrentDependencyPolicy(createGenerationRenderingContext(false, true));
      const capability = "transactional-email-resend";
      const migrations = [];
      for (const operation of ["add", "remove", "add"]) {
        const before = await gitRepositorySnapshot(linked);
        const inspected = await core.inspectGitWorktree({ root: linked });
        assert.equal(inspected.ok, true);
        const retainedRuntimeExample = operation === "remove"
          ? await readFile(join(linked, "apps/web/.dev.vars.example")) : undefined;
        const arguments_ = ["--directory", linked, "--capability", capability];
        const planning = await executeBuilt([`plan-${operation}`, ...arguments_]);
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.equal(planning.stderr, "");
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        if (operation === "remove") {
          assert.ok(plan.reviewRequirements.some(({ code }) => code === "review-email-provider-credential-and-retention-disposition"));
        }
        const execution = await executeBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", plan.planFingerprint]);
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(execution.stderr, "");
        const result = JSON.parse(execution.stdout).result;
        assert.equal(result.status, "verified-final-diff-approval-required");
        assert.deepEqual(result.verificationChecks, operation === "add"
          ? core.appCapabilityAdditionVerificationChecks : core.appCapabilityRemovalVerificationChecks);
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.deepEqual(state.origin, { profile, recipeVersion: initialProject.recipeVersion });
        assert.equal(project.originProfile, profile);
        assert.equal(project.selectedCapabilities.includes("site-routing"), profile === "site");
        assert.equal(project.selectedCapabilities.includes("application-persistence"), false);
        assert.equal(project.selectedCapabilities.includes(capability), operation === "add");
        assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "app-foundation").version, "0.3.0");
        assert.deepEqual(state.lastSuccessfulVerification.checks, operation === "add"
          ? core.appCapabilityAdditionPersistedVerificationChecks : core.appCapabilityRemovalPersistedVerificationChecks);
        migrations.push(`${operation}-${capability}-0-2-0`);
        assert.deepEqual(state.appliedMigrations, migrations);
        assert.deepEqual(assertSuccess(core.parseMigrationLog(await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8"))).map(({ identifier }) => identifier), migrations);
        await assertCompiledFoundationChanges(linked, inspected.identity, plan, result);
        await assertFoundationHealth(linked, freshHealth, state);
        await assertExactInstalledAgreement(linked);
        const rendered = assertSuccess(await core.renderSkeleton({
          profile, projectName: initialProject.project.name, displayName: initialProject.project.displayName,
          packageVersions: core.verifiedCapabilityPackageVersions,
          ...(operation === "add" ? { transactionalEmailResend: true } : {}),
        }, renderingContext));
        for (const file of rendered.files) {
          const actual = await readFile(join(linked, file.path));
          if (file.path === "apps/web/.dev.vars.example" && retainedRuntimeExample !== undefined) {
            assert.deepEqual(actual, retainedRuntimeExample, file.path);
          } else if (file.path === "apps/web/package.json") {
            assert.deepEqual(JSON.parse(actual.toString("utf8")), JSON.parse(Buffer.from(file.content).toString("utf8")), file.path);
          } else {
            assert.deepEqual(actual, Buffer.from(file.content), file.path);
          }
        }
        const foundationLock = profile === "portfolio" ? cohort.portfolioFoundationLock : cohort.siteFoundationLock;
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), await readFile(resolve(
          repositoryRoot, `packages/builder-core/lockfiles/web-recipe-${foundationLock}/pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml`,
        )));
        await commitAll(linked, `${operation} transactional email`);
        const diagnosis = await executeBuilt(["doctor", "--directory", linked]);
        assert.equal(diagnosis.exitCode, 0, diagnosis.stderr);
        assert.deepEqual(JSON.parse(diagnosis.stdout).result, { healthy: true, diagnostics: [] });
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
    }, { generation: cohort.generation, branch: `${profile}-email-lifecycle-test` });
  });
}


for (const [fixture, capability, operations] of [
  ["portfolio-email", "transactional-email-resend", ["remove", "add"]],
  ["app-all-optional-integrations", "contact-form-web3forms", ["add", "remove"]],
]) {
  testForScope("foundation-optionals", `compiled ${fixture} ${capability} lifecycle keeps installed health files`, { timeout: 1_200_000 }, async () => {
    await withGitFixture(fixture, async ({ linked, primary }) => {
      const primaryBefore = await gitRepositorySnapshot(primary);
      const health = await readFoundationHealth(primary);
      const dependencyLock = await readFile(join(primary, "pnpm-lock.yaml"));
      const migrations = [];
      for (const operation of operations) {
        const before = await gitRepositorySnapshot(linked);
        const inspected = await core.inspectGitWorktree({ root: linked });
        assert.equal(inspected.ok, true);
        const args = ["--directory", linked, "--capability", capability];
        const planned = await executeBuilt([`plan-${operation}`, ...args]);
        assert.equal(planned.exitCode, 0, planned.stderr);
        assert.equal(planned.stderr, "");
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const envelope = JSON.parse(planned.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        const applied = await executeBuilt([`apply-${operation}`, ...args, "--approved-plan", plan.planFingerprint]);
        assert.equal(applied.exitCode, 0, applied.stderr);
        assert.equal(applied.stderr, "");
        const result = JSON.parse(applied.stdout).result;
        assert.equal(result.status, "verified-final-diff-approval-required");
        assert.deepEqual(result.verificationChecks, operation === "add"
          ? core.appCapabilityAdditionVerificationChecks : core.appCapabilityRemovalVerificationChecks);
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        assert.deepEqual(state.lastSuccessfulVerification.checks, operation === "add"
          ? core.appCapabilityAdditionPersistedVerificationChecks : core.appCapabilityRemovalPersistedVerificationChecks);
        assert.equal(project.selectedCapabilities.includes("app-foundation"), true);
        assert.equal(project.selectedCapabilities.includes(capability), operation === "add");
        migrations.push(`${operation}-${capability}-0-2-0`);
        assert.deepEqual(state.appliedMigrations, migrations);
        assert.deepEqual(assertSuccess(core.parseMigrationLog(await readFile(join(linked, ".egeria/migrations.jsonl"), "utf8")))
          .map(({ identifier }) => identifier), migrations);
        await assertCompiledFoundationChanges(linked, inspected.identity, plan, result);
        await assertFoundationHealth(linked, health, state);
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), dependencyLock);
        await assertExactInstalledAgreement(linked);
        await commitAll(linked, `${operation} ${capability}`);
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
    }, { archivedFixture: true, branch: "installed-health-lifecycle-test" });
  });
}

test("Web3Forms options strictly select contact and keep settings out of errors", () => {
  const directory = "/private/tmp/contact-example";
  const fingerprint = `sha256:${"a".repeat(64)}`;
  const create = [...appCreateArguments(directory), "--contact-form-web3forms"];
  assert.equal(assertSuccess(cliArguments.parseCliArguments(create)).contactFormWeb3Forms, true);
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    const args = [kind, "--directory", directory, "--capability", "contact-form-web3forms", ...(kind.startsWith("apply") ? ["--approved-plan", fingerprint] : [])];
    const parsed = assertSuccess(cliArguments.parseCliArguments(args));
    assert.equal(parsed.capability, "contact-form-web3forms");
    assert.equal(parsed.settings, undefined);
    for (const option of ["--web3forms-access-key", "--endpoint", "--captcha-secret", "--resend-api-key", "--persistence-removal"]) {
      const result = cliArguments.parseCliArguments([...args, option, "private-value"]);
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), /private-value/u);
    }
  }
  for (const value of ["", "private-value", "00000000-0000-4000-8000-000000000001"]) {
    const result = cliArguments.parseCliArguments([...appCreateArguments(directory), "--web3forms-access-key", value]);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /private-value/u);
  }
  assert.equal(cliArguments.parseCliArguments([...create, "--contact-form-web3forms"]).ok, false);
});

for (const cohort of lifecycleCohorts) for (const profile of ["portfolio", "app"].filter(profile => Object.hasOwn(cohort, profile))) {
  testForScope("contact", `compiled ${cohort.label} Web3Forms lifecycle on ${profile} preserves composition and re-adds safely`, { timeout: 1_200_000 }, async () => {
    await withGitFixture(profile === "app" ? "app-persistence-email" : profile, async ({ linked, primary }) => {
      const initialProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
      const initialState = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
      assert.equal(initialProject.originProfile, profile);
      assert.equal(initialProject.recipeVersion, cohort[profile]);
      assert.deepEqual(initialState.origin, { profile, recipeVersion: cohort[profile] });
      const primaryBefore = await gitRepositorySnapshot(primary);
      const key = "00000000-0000-4000-8000-000000000001";
      const capability = "contact-form-web3forms";
      const originalLayout = await readFile(join(linked, "apps/web/app/layout.tsx"));
      const lockfile = await readFile(join(linked, "pnpm-lock.yaml"));
      for (const operation of ["add", "remove", "add"]) {
        const args = ["--directory", linked, "--capability", capability, ];
        const before = await gitRepositorySnapshot(linked);
        const planning = await executeBuilt([`plan-${operation}`, ...args]);
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        assert.doesNotMatch(planning.stdout, new RegExp(key));
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        const wrong = await executeBuilt([`apply-${operation}`, ...args, "--approved-plan", `sha256:${"0".repeat(64)}`]);
        assert.equal(wrong.exitCode, 1);assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const execution = await executeBuilt([`apply-${operation}`, ...args, "--approved-plan", plan.planFingerprint]);
        assert.equal(execution.exitCode, 0, execution.stderr);assert.equal(execution.stderr, "");
        assert.doesNotMatch(execution.stdout, new RegExp(key));
        const result = JSON.parse(execution.stdout).result;
        assert.equal(result.status, "verified-final-diff-approval-required");
        const expectedChecks = profile === "app"
          ? operation === "add" ? core.persistenceCapabilityAdditionVerificationChecks : core.persistenceCapabilityRemovalVerificationChecks
          : operation === "add" ? core.capabilityAdditionVerificationChecks : core.capabilityRemovalVerificationChecks;
        assert.deepEqual(result.verificationChecks, expectedChecks);
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
        assert.equal(project.originProfile, profile);
        assert.equal(project.recipeVersion, cohort[profile]);
        assert.deepEqual(state.origin, { profile, recipeVersion: cohort[profile] });
        assert.equal(project.capabilitySettings[capability], undefined);
        assert.equal(project.selectedCapabilities.includes(capability), operation === "add");
        assert.equal(project.selectedCapabilities.includes("transactional-email-resend"), profile === "app");
        assert.equal(project.selectedCapabilities.includes("application-persistence"), profile === "app");
        assert.equal(state.installedCapabilities.some(entry => entry.identifier === "app-foundation"), profile === "app");
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), lockfile);
        if (operation === "remove") assert.deepEqual(await readFile(join(linked, "apps/web/app/layout.tsx")), originalLayout);
        await commitAll(linked, `${operation} hosted contact`);
        const diagnosis = await executeBuilt(["doctor", "--directory", linked]);
        assert.equal(diagnosis.exitCode, 0, diagnosis.stderr);
        assert.deepEqual(JSON.parse(diagnosis.stdout).result, {healthy:true,diagnostics:[]});
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), withoutSharedRefs(primaryBefore));
    }, { generation: cohort.generation });
  });
}


test("jobs create selection remains independent and removal requires evidence", () => {
  const directory = resolve("/private/generated-jobs-example");
  const arguments_ = [...appCreateArguments(directory), "--background-job-delivery"];
  const selected = assertSuccess(cliArguments.parseCliArguments(arguments_));
  assert.equal(selected.backgroundJobDelivery, true);
  assert.equal(selected.applicationPersistence, undefined);
  assert.equal(selected.transactionalEmailResend, undefined);
  assert.equal(cliArguments.parseCliArguments([...arguments_, "--background-job-delivery"]).ok, false);
  assert.equal(cliArguments.parseCliArguments([...appCreateArguments(directory), "--background-job-delivery=false"]).ok, false);
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    assert.equal(cliArguments.parseCliArguments([kind, "--directory", directory, "--capability", "background-job-delivery",
      ...(kind.startsWith("apply") ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])]).ok, false);
  }
});

const environmentCreateArguments = ["create", "--profile", "app", "--name", "environment-app", "--display-name", "Environment App", "--directory", "/private/environment-app"];

async function runEnvironmentCliProcess(arguments_, forbidDependencies = false) {
  return executeNode(["--input-type=module", "-e", `
    import { createCliRunner } from ${JSON.stringify(pathToFileURL(resolve(packageRoot, "dist/run-cli.js")).href)};
    const forbidden = () => { throw new Error("dependency-called-sentinel"); };
    const dependencies = { ${forbidDependencies ? "createVerifier: forbidden, createReader: forbidden," : ""} inspectGitWorktree: forbidden, inspectGitRepositoryInventory: forbidden, inspectGitCreateTargets: forbidden };
    const run = createCliRunner(dependencies);
    process.exitCode = await run(${JSON.stringify(arguments_)}, { write: value => process.stdout.write(value), writeError: value => process.stderr.write(value) });
  `]);
}

test("application environment compiled CLI refuses inputs before dependencies and preserves existing content", async () => {
  const owner = await mkdtemp(join(tmpdir(), "environment-cli-refusal-"));
  try {
    await writeFile(join(owner, "existing.txt"), "preexisting-content");
    const before = await listTree(owner);
    const base = ["create", "--profile", "portfolio", "--name", "environment-app", "--display-name", "Environment App", "--directory", owner];
    for (const suffix of [
      ["--calendly-url", "https://calendly.com/private-sentinel/intro", "--calendly-mode", "popup"],
      ["--web3forms-access-key", "11111111-2222-3333-4444-555555555555"],
      ["--google-analytics-id", "G-SECRET123456"],
      ["--google-analytics-4=false"], ["--google-analytics-4", "--google-analytics-4"],
      ["--microsoft-clarity"], ["--booking-calendly"], ["--looker-studio"], ["--unknown", "private-sentinel"],
    ]) {
      const result = await runEnvironmentCliProcess([...base, ...suffix], true);
      assert.equal(result.exitCode, 2, JSON.stringify(result));
      assert.deepEqual(JSON.parse(result.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
    }
    for (const command of ["plan-add", "apply-add", "plan-remove", "apply-remove", "plan-upgrade", "apply-upgrade", "plan-profile-transition", "apply-profile-transition"]) {
      const result = await runEnvironmentCliProcess([command, "--directory", owner], true);
      assert.equal(result.exitCode, 2, JSON.stringify(result));
      assert.equal(JSON.parse(result.stderr).code, "CLI_ARGUMENT_INVALID");
    }
    for (const suffix of [["--application-persistence"], ["--background-job-delivery"]]) {
      const result = await executeBuilt([...base, ...suffix]);
      assert.equal(result.exitCode, 1, JSON.stringify(result));
      assert.equal(JSON.parse(result.stderr).issues[0].code, suffix[0] === "--application-persistence" ? "CAPABILITY_UNSUPPORTED" : "DESTINATION_EXISTS");
      assert.doesNotMatch(result.stderr, /sentinel/u);
    }
    assert.deepEqual(await listTree(owner), before);
    assert.equal(await readFile(join(owner, "existing.txt"), "utf8"), "preexisting-content");
  } finally { await rm(owner, { recursive: true, force: true }); }
});

test("application environment compiled doctor accepts exact generated controls and refuses legacy mixed and foreign controls", async () => {
  const owner = await mkdtemp(join(tmpdir(), "environment-cli-doctor-"));
  try {
    const request = { profile: "portfolio", projectName: "environment-app", displayName: "Environment App" };
    const candidate = assertSuccess(await core.generateProject({ request, destination: join(owner, "candidate"), verifier: createFakeVerifier(), renderingContext: core.createApplicationEnvironmentRenderingContext() }));
    const projectPath = join(candidate.destination, ".egeria/project.yaml");
    const statePath = join(candidate.destination, ".egeria/state.json");
    const project = await readFile(projectPath, "utf8");
    const state = await readFile(statePath, "utf8");
    const legacyProject = project.replace("schemaVersion: 2.0.0", "schemaVersion: 1.0.0");
    const legacyState = JSON.stringify({ ...JSON.parse(state), schemaVersion: "1.0.0" });
    const alteredMetadata = JSON.parse(state);
    alteredMetadata.installedCapabilities[0].removalPolicy = "export-and-remove";
    assert.equal(core.parseStateJson(JSON.stringify(alteredMetadata)).ok, true);
    for (const [projectSource, stateSource, healthy] of [
      [project, state, true], [legacyProject, legacyState, false],
      [project, legacyState, false], [legacyProject, state, false],
      ["invalid-private-sentinel", state, false], [project, "invalid-private-sentinel", false],
      [project, state.replace('"recipeVersion": "0.12.0"', '"recipeVersion": "0.11.0"'), false],
      [project, JSON.stringify(alteredMetadata), false],
    ]) {
      await writeFile(projectPath, projectSource); await writeFile(statePath, stateSource);
      const before = await listTree(candidate.destination);
      const result = await runEnvironmentCliProcess(["doctor", "--directory", candidate.destination]);
      assert.equal(result.exitCode, healthy ? 0 : 1, JSON.stringify(result));
      if (healthy) assert.deepEqual(JSON.parse(result.stdout).result, { healthy: true, diagnostics: [] });
      assert.doesNotMatch(result.stdout + result.stderr, /private-sentinel/u);
      assert.deepEqual(await listTree(candidate.destination), before);
    }
    await writeFile(projectPath, legacyProject); await writeFile(statePath, legacyState);
    const publicResult = await runEnvironmentCliProcess(["doctor", "--directory", candidate.destination]);
    assert.equal(publicResult.exitCode, 1, JSON.stringify(publicResult));
    assert.equal(JSON.parse(publicResult.stderr).code, "PROJECT_INSPECTION_INVALID");
  } finally { await rm(owner, { recursive: true, force: true }); }
});

test("application environment CLI parses boolean provider selections without literal destinations", () => {
  const result = cliArguments.parseCliArguments([...environmentCreateArguments,
    "--contact-form-web3forms", "--booking-calendly", "--calendly-mode", "inline",
    "--cloudflare-web-analytics", "--google-analytics-4", "--microsoft-clarity",
    "--microsoft-clarity-audience", "not-directed-to-minors", "--google-search-console", "--looker-studio",
  ]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value, {
    kind: "create", profile: "app", projectName: "environment-app", displayName: "Environment App", directory: "/private/environment-app",
    contactFormWeb3Forms: true, bookingCalendly: { mode: "inline" },
    analytics: {
      consent: { policy: "explicit-opt-in" },
      providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
      operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
    },
  });
  assert.equal(cliArguments.parseCliArguments([...environmentCreateArguments, "--contact-form-web3forms"]).ok, true);
});

test("application environment CLI refuses obsolete and malformed inputs and preserves current diagnostics", () => {
  const suffixes = [
    ["--calendly-url", "https://calendly.com/private-sentinel/intro", "--calendly-mode", "popup"],
    ["--web3forms-access-key", "11111111-2222-3333-4444-555555555555"],
    ["--google-analytics-id", "G-SECRET123456"],
    ["--cloudflare-web-analytics-token", "0123456789abcdef0123456789abcdef"],
    ["--microsoft-clarity-id", "clarity123", "--microsoft-clarity-audience", "not-directed-to-minors"],
    ["--search-console-verification", "private-sentinel-value"],
    ["--booking-calendly"], ["--calendly-mode", "popup"],
    ["--booking-calendly", "--calendly-mode", "unknown"],
    ["--microsoft-clarity"], ["--microsoft-clarity-audience", "not-directed-to-minors"],
    ["--looker-studio"], ["--google-analytics-4=false"],
    ["--google-analytics-4", "--google-analytics-4"], ["--unknown", "private-sentinel"],
    ["private-sentinel"],
  ];
  for (const suffix of suffixes) {
    const result = cliArguments.parseCliArguments([...environmentCreateArguments, ...suffix]);
    assert.equal(result.ok, false, JSON.stringify(suffix));
    assert.equal(result.issues[0].code, "CLI_ARGUMENT_INVALID");
    assert.doesNotMatch(JSON.stringify(result), /private-sentinel|SECRET123456/u);
  }
  assert.equal(cliArguments.parseCliArguments(["diff", "--directory", "/private/environment-app"]).ok, true);
});

for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
  test(`environment email CLI admits settings-free ${kind}`, () => {
    const directory = "/private/generated-worktree";
    const approvedPlanFingerprint = `sha256:${"a".repeat(64)}`;
    const arguments_ = [kind, "--directory", directory, "--capability", "transactional-email-resend",
      ...(kind.startsWith("apply") ? ["--approved-plan", approvedPlanFingerprint] : [])];
    const parsed = cliArguments.parseCliArguments(arguments_, "2.0.0");
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.equal(parsed.value.kind, kind);
    assert.equal(parsed.value.directory, directory);
    assert.equal(parsed.value.capability, "transactional-email-resend");
    assert.equal(parsed.value.settings, undefined);
    if (kind.startsWith("apply")) assert.equal(parsed.value.approvedPlanFingerprint, approvedPlanFingerprint);
  });
}

test("environment contact CLI admits selection-only lifecycle and forwards exact context", async () => {
  const directory = "/private/generated-worktree";
  const approvedPlanFingerprint = `sha256:${"a".repeat(64)}`;
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    const arguments_ = [kind, "--directory", directory, "--capability", "contact-form-web3forms", ...(kind.startsWith("apply") ? ["--approved-plan", approvedPlanFingerprint] : [])];
    const parsed = cliArguments.parseCliArguments(arguments_);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.equal(parsed.value.settings, undefined);
    for (const suffix of [["--web3forms-access-key", "private-sentinel"], ["--contact-form-web3forms"], ["--capability", "contact-form-web3forms"], ["--persistence-removal", "/private/sentinel"]]) {
      const refused = await runEnvironmentCliProcess([...arguments_, ...suffix], true);
      assert.equal(refused.exitCode, 2, JSON.stringify(refused));
      assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
    }
    for (const capability of ["background-job-delivery"]) {
      const refused = await runEnvironmentCliProcess(arguments_.map(value => value === "contact-form-web3forms" ? capability : value), true);
      assert.equal(refused.exitCode, 2, JSON.stringify(refused));
    }
    if (kind.startsWith("apply")) {
      const observed = [];
      const output = captureOutput();
      const run = cli.createCliRunner({ createVerifier: createFakeVerifier,
        [kind === "apply-add" ? "applyCapabilityAddition" : "applyCapabilityRemoval"]: async input => {
          observed.push(input);
          return { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" };
        },
      });
      assert.equal(await run(arguments_, output.output), 1);
      assert.equal(observed.length, 1);
      assert.equal(Object.hasOwn(observed[0], "renderingContext"), false);
      assert.equal(observed[0].settings, undefined);
    }
  }
});


test("environment booking CLI admits mode-only lifecycle and forwards exact selection", async () => {
  const directory = "/private/generated-worktree";
  const approvedPlanFingerprint = `sha256:${"a".repeat(64)}`;
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    for (const mode of ["link", "inline", "popup"]) {
      const adding = kind.endsWith("add");
      const arguments_ = [kind, "--directory", directory, "--capability", "booking-calendly",
        ...(adding ? ["--calendly-mode", mode] : []),
        ...(kind.startsWith("apply") ? ["--approved-plan", approvedPlanFingerprint] : [])];
      const parsed = cliArguments.parseCliArguments(arguments_);
      assert.equal(parsed.ok, true, JSON.stringify(parsed));
      assert.deepEqual(parsed.value.settings, adding ? { mode } : undefined);
      for (const suffix of [["--calendly-url", "https://calendly.com/private-sentinel/intro"], ["--calendly-mode", "invalid"], ["--capability", "booking-calendly"], ["--persistence-removal", "/private/sentinel"]]) {
        const refused = await runEnvironmentCliProcess([...arguments_, ...suffix], true);
        assert.equal(refused.exitCode, 2, JSON.stringify(refused));
        assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
      }
      if (adding) {
        assert.equal(cliArguments.parseCliArguments(arguments_.filter(value => value !== "--calendly-mode" && value !== mode)).ok, false);
      }
      if (kind.startsWith("apply")) {
        const observed = [];
        const output = captureOutput();
        const run = cli.createCliRunner({ createVerifier: createFakeVerifier,
          [adding ? "applyCapabilityAddition" : "applyCapabilityRemoval"]: async input => {
            observed.push(input);
            return { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" };
          },
        });
        assert.equal(await run(arguments_, output.output), 1);
        assert.equal(observed.length, 1);
        assert.equal(Object.hasOwn(observed[0], "renderingContext"), false);
        assert.deepEqual(observed[0].settings, adding ? { mode } : undefined);
      }
    }
  }
});


async function executeEnvironmentBuilt(arguments_) {
  const environment = { CI: "true", NEXT_TELEMETRY_DISABLED: "1", WRANGLER_SEND_METRICS: "false" };
  return observeCompiledWait(arguments_, environment, () => executeNode(["--input-type=module", "-e", `
    import { createCliRunner } from ${JSON.stringify(pathToFileURL(resolve(packageRoot, "dist/run-cli.js")).href)};
    import { createPnpmGeneratedProjectVerifier } from ${JSON.stringify(pathToFileURL(resolve(repositoryRoot, "packages/builder-core/dist/index.js")).href)};
    const run = createCliRunner({ createVerifier: () => createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }) });
    process.exitCode = await run(${JSON.stringify(arguments_)}, { write: value => process.stdout.write(value), writeError: value => process.stderr.write(value) });
  `], environment));
}

for (const [profile, multilingual] of [["portfolio", false], ["site", true], ["app", false]]) {
  testForScope("contact", `compiled environment contact lifecycle on ${profile} preserves exact neighbors and re-adds`, { timeout: 1_800_000 }, async () => {
    const renderingContext = core.createApplicationEnvironmentRenderingContext();
    await withGitFixture(profile, async ({ linked, primary }) => {
      const primaryBefore = withoutSharedRefs(await gitRepositorySnapshot(primary));
      const layout = await readFile(join(linked, "apps/web/app/layout.tsx"));
      const lockfile = await readFile(join(linked, "pnpm-lock.yaml"));
      for (const operation of ["add", "remove", "add"]) {
        const arguments_ = ["--directory", linked, "--capability", "contact-form-web3forms"];
        const before = await gitRepositorySnapshot(linked);
        const planning = await executeEnvironmentBuilt([`plan-${operation}`, ...arguments_]);
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        assert.deepEqual(plan.capability, { identifier: "contact-form-web3forms", version: "0.2.0" });
        const refused = await executeEnvironmentBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", `sha256:${"0".repeat(64)}`]);
        assert.equal(refused.exitCode, 1, refused.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const execution = await executeEnvironmentBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", plan.planFingerprint]);
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(JSON.parse(execution.stdout).result.status, "verified-final-diff-approval-required");
        const projectSource = await readFile(join(linked, ".egeria/project.yaml"), "utf8");
        const stateSource = await readFile(join(linked, ".egeria/state.json"), "utf8");
        const project = assertSuccess(core.parseProjectYaml(projectSource));
        const state = assertSuccess(core.parseStateJson(stateSource));
        assert.doesNotMatch(projectSource + stateSource, /https:\/\/calendly|NEXT_PUBLIC_|accessKey/u);
        assert.equal(project.capabilitySettings["contact-form-web3forms"], undefined);
        assert.equal(project.selectedCapabilities.includes("multilingual"), multilingual);
        assert.equal(project.selectedCapabilities.includes("app-foundation"), profile === "app");
        assert.equal(state.installedCapabilities.find(value => value.identifier === "contact-form-web3forms")?.version, operation === "remove" ? undefined : "0.2.0");
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), lockfile);
        if (operation === "remove") assert.deepEqual(await readFile(join(linked, "apps/web/app/layout.tsx")), layout);
        await commitAll(linked, `${operation} environment contact`);
        const diagnosis = await executeEnvironmentBuilt(["doctor", "--directory", linked]);
        assert.equal(diagnosis.exitCode, 0, diagnosis.stderr);
        assert.deepEqual(JSON.parse(diagnosis.stdout).result, { healthy: true, diagnostics: [] });
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), primaryBefore);
    }, { multilingual, renderingContext });
  });
}

testForScope("contact", "compiled contact lifecycle preserves prior browser specifications through neighboring changes", { timeout: 1_800_000 }, async context => {
  const statePath = ".egeria/state.json";
  const migrationPath = ".egeria/migrations.jsonl";
  const specification = contactBrowserSpecificationPath;
  const freshBytes = await readFile(join(repositoryRoot,
    "packages/builder-core/templates/contact-form-web3forms/application-environments/authored-wording", specification));
  const declaration = async root => JSON.parse(await readFile(join(root, statePath), "utf8")).managedSurfaces
    .find(surface => surface.path === specification);

  async function retainPriorSpecification(primary) {
    const files = new Map(await Promise.all([statePath, specification].map(async path => [path, await readFile(join(primary, path))])));
    const prior = await withPriorContactBrowserSpecification(files);
    for (const [path, bytes] of prior) await writeFile(join(primary, path), bytes);
  }

  async function sourceFiles(root, snapshot) {
    const files = await Promise.all(snapshot.tree.filter(entry => entry.kind === "file").map(async ({ path, content }) => {
      const stats = await lstat(join(root, path));
      assert.equal(stats.isFile(), true, path);
      return { path, content, mode: stats.mode & 0o777 };
    }));
    return new Map(files.map(file => [file.path, file]));
  }

  function sourceManifest(files) {
    return [...files.values()].map(({ path, content, mode }) => ({
      path, mode, fingerprint: core.fingerprintFileContent(Buffer.from(content, "base64")),
    })).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  }

  for (const fixture of ["site-contact-form", "site-public-integrations"]) {
    await withGitFixture(fixture, async ({ linked, primary }) => {
      const primaryBefore = withoutSharedRefs(await gitRepositorySnapshot(primary));
      const primaryFiles = await sourceFiles(primary, primaryBefore);
      assert.deepEqual(await sourceFiles(linked, await gitRepositorySnapshot(linked)), primaryFiles);
      const oldBytes = await readFile(join(linked, specification));
      const oldDeclaration = await declaration(linked);
      const lock = await readFile(join(linked, "pnpm-lock.yaml"));
      const workspace = await readFile(join(linked, "pnpm-workspace.yaml"));
      const initialProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
      const initialState = assertSuccess(core.parseStateJson(await readFile(join(linked, statePath), "utf8")));
      const selected = new Set(initialProject.selectedCapabilities);
      const expectedSettings = { ...initialProject.capabilitySettings };
      let migrationPrefix = await readFile(join(linked, migrationPath));
      assert.equal(migrationPrefix.length, 0);
      const selectedLocales = fixture === "site-contact-form" ? ["en-CA"] : ["en-CA", "fr-CA"];
      const catalogFiles = new Map(await Promise.all(selectedLocales.map(async locale => {
        const path = `apps/web/content/${locale}/contact-form-web3forms.yaml`;
        return [path, await readFile(join(linked, path))];
      })));
      assert.notDeepEqual(oldBytes, freshBytes);
      assert.equal(oldDeclaration.fingerprint, core.fingerprintFileContent(oldBytes));
      const operations = [
        ...(fixture === "site-public-integrations" ? [["remove", "analytics"]] : []),
        ["remove", "contact-form-web3forms"], ["add", "contact-form-web3forms"],
      ];
      const migrations = [];
      for (const [operation, capability] of operations) {
        const arguments_ = ["--directory", linked, "--capability", capability];
        const before = await gitRepositorySnapshot(linked);
        assert.equal(before.status.length, 0);
        const beforeFiles = await sourceFiles(linked, before);
        const planning = await executeEnvironmentBuilt([`plan-${operation}`, ...arguments_]);
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.equal(planning.stderr, "");
        const afterPlanning = await gitRepositorySnapshot(linked);
        assert.deepEqual(afterPlanning, before);
        assert.deepEqual(await sourceFiles(linked, afterPlanning), beforeFiles);
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        assert.deepEqual(plan.capability, { identifier: capability, version: "0.2.0" });
        assert.equal(plan.profile, initialProject.originProfile);
        assert.equal(plan.status, "approval-required");
        assert.equal(plan.baseRevision, Buffer.from(before.head).toString("utf8").trim());
        assert.match(plan.planFingerprint, /^sha256:[a-f0-9]{64}$/u);
        assert.deepEqual(plan.currentCapabilities, [...selected].sort());
        if (operation === "add") selected.add(capability);
        else selected.delete(capability);
        assert.deepEqual(plan.desiredCapabilities, [...selected].sort());
        assert.deepEqual(plan.requiredApprovals, ["transform", "verified-final-diff"]);
        assert.deepEqual(plan.persistenceOrder, [
          "transform", "verify", "re-infer", "append-migration-record", "persist-state", "verify-state-and-inference",
        ]);
        if (capability === "analytics") assert.ok(plan.actions.every(action => action.path !== specification));
        const execution = await executeEnvironmentBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", plan.planFingerprint]);
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(execution.stderr, "");
        const result = JSON.parse(execution.stdout).result;
        assert.equal(result.status, "verified-final-diff-approval-required");
        assert.equal(result.baseRevision, plan.baseRevision);
        assert.deepEqual(result.capability, plan.capability);
        assert.deepEqual(result.verificationChecks, operation === "add"
          ? core.capabilityAdditionVerificationChecks : core.capabilityRemovalVerificationChecks);
        const afterApply = await gitRepositorySnapshot(linked);
        const afterFiles = await sourceFiles(linked, afterApply);
        const changedPaths = [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].filter(path => {
          const previous = beforeFiles.get(path);
          const current = afterFiles.get(path);
          if (previous && current) assert.equal(current.mode, previous.mode, path);
          return previous?.content !== current?.content;
        }).sort();
        assert.deepEqual(changedPaths, [...result.changedPaths].sort());
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), lock);
        assert.deepEqual(await readFile(join(linked, "pnpm-workspace.yaml")), workspace);
        migrations.push(`${operation}-${capability}-0-2-0`);
        assert.equal(result.migration, migrations.at(-1));
        const migrationSource = await readFile(join(linked, migrationPath));
        assert.deepEqual(migrationSource.subarray(0, migrationPrefix.length), migrationPrefix);
        const migrationRecords = assertSuccess(core.parseMigrationLog(migrationSource.toString("utf8")));
        assert.deepEqual(migrationRecords.map(record => record.identifier), migrations);
        migrationPrefix = migrationSource;
        const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
        const state = assertSuccess(core.parseStateJson(await readFile(join(linked, statePath), "utf8")));
        assert.equal(project.originProfile, initialProject.originProfile);
        assert.equal(project.recipeVersion, initialProject.recipeVersion);
        assert.deepEqual(state.origin, initialState.origin);
        assert.deepEqual([...project.selectedCapabilities].sort(), [...selected].sort());
        if (capability === "analytics" && operation === "remove") delete expectedSettings.analytics;
        assert.deepEqual(project.capabilitySettings, expectedSettings);
        assert.deepEqual(new Map(state.installedCapabilities.map(entry => [entry.identifier, entry])),
          new Map(initialState.installedCapabilities.filter(entry => selected.has(entry.identifier)).map(entry => [entry.identifier, entry])));
        assert.deepEqual(state.appliedMigrations, migrations);
        const persistedChecks = operation === "add"
          ? core.capabilityAdditionPersistedVerificationChecks : core.capabilityRemovalPersistedVerificationChecks;
        assert.deepEqual(migrationRecords.at(-1).verificationChecks, persistedChecks);
        assert.deepEqual(state.lastSuccessfulVerification.checks, persistedChecks);
        if (capability === "analytics") {
          assert.deepEqual(await readFile(join(linked, specification)), oldBytes);
          assert.deepEqual(await declaration(linked), oldDeclaration);
          assert.equal(afterFiles.get(specification).mode, primaryFiles.get(specification).mode);
        } else if (operation === "remove") {
          await assert.rejects(readFile(join(linked, specification)), { code: "ENOENT" });
          assert.equal(await declaration(linked), undefined);
        } else {
          assert.deepEqual(await readFile(join(linked, specification)), freshBytes);
          assert.deepEqual(await declaration(linked), { ...oldDeclaration, fingerprint: core.fingerprintFileContent(freshBytes) });
          assert.equal(afterFiles.get(specification).mode, primaryFiles.get(specification).mode);
        }
        if (capability !== "contact-form-web3forms" || operation === "add") {
          for (const [path, bytes] of catalogFiles) assert.deepEqual(await readFile(join(linked, path)), bytes, path);
        }
        await commitAll(linked, `${operation} ${capability}`);
        const beforeDiagnostics = await gitRepositorySnapshot(linked);
        assert.equal(beforeDiagnostics.status.length, 0);
        assert.deepEqual(await sourceFiles(linked, beforeDiagnostics), afterFiles);
        const diagnostics = new Map();
        for (const command of ["infer", "doctor", "diff"]) {
          const execution = await executeEnvironmentBuilt([command, "--directory", linked]);
          assert.equal(execution.exitCode, 0, execution.stderr);
          assert.equal(execution.stderr, "");
          const response = JSON.parse(execution.stdout);
          assert.equal(response.ok, true);
          assert.equal(response.command, command);
          diagnostics.set(command, { exitCode: execution.exitCode, result: response.result });
        }
        const inference = diagnostics.get("infer").result;
        assert.deepEqual(inference.state, { kind: "valid", value: state });
        assert.deepEqual(inference.capabilities.filter(entry => entry.category === "confirmed").map(entry => entry.identifier).sort(),
          [...selected].sort());
        assert.deepEqual(diagnostics.get("doctor").result, { healthy: true, diagnostics: [] });
        assert.deepEqual(diagnostics.get("diff").result, { equal: true, differences: [] });
        const afterDiagnostics = await gitRepositorySnapshot(linked);
        assert.deepEqual(afterDiagnostics, beforeDiagnostics);
        assert.deepEqual(await sourceFiles(linked, afterDiagnostics), afterFiles);
        if (process.env.EGERIA_KERNEL_WAIT_TIMINGS === "1") {
          context.diagnostic(JSON.stringify({
            fixture, operation, capability, planningExit: planning.exitCode, plan,
            applicationExit: execution.exitCode, result, migrations,
            diagnosticExits: Object.fromEntries([...diagnostics].map(([command, { exitCode }]) => [command, exitCode])),
            confirmed: [...selected].sort(),
            before: sourceManifest(beforeFiles), after: sourceManifest(afterFiles),
          }));
        }
      }
      if (fixture === "site-public-integrations") {
        const arguments_ = ["--directory", linked, "--capability", "contact-form-web3forms"];
        const pristine = await executeEnvironmentBuilt(["plan-remove", ...arguments_]);
        assert.equal(pristine.exitCode, 0, pristine.stderr);
        const plan = JSON.parse(pristine.stdout).plan;
        await writeFile(join(linked, specification), Buffer.concat([freshBytes, Buffer.from("\n// Local contact coverage.\n")]));
        await commitAll(linked, "retain edited contact specification");
        const before = await gitRepositorySnapshot(linked);
        const beforeFiles = await sourceFiles(linked, before);
        for (const command of ["plan-remove", "apply-remove"]) {
          const refused = await executeEnvironmentBuilt([command, ...arguments_,
            ...(command === "apply-remove" ? ["--approved-plan", plan.planFingerprint] : [])]);
          assert.equal(refused.exitCode, 1, refused.stderr);
          const failure = JSON.parse(refused.stderr);
          assert.equal(failure.code, "CAPABILITY_REMOVAL_REFERENCE_CONFLICT");
          assert.deepEqual(failure.conflicts, [specification]);
          const after = await gitRepositorySnapshot(linked);
          assert.deepEqual(after, before);
          assert.deepEqual(await sourceFiles(linked, after), beforeFiles);
          if (process.env.EGERIA_KERNEL_WAIT_TIMINGS === "1") {
            context.diagnostic(JSON.stringify({ fixture, command, exit: refused.exitCode, failure, approval: plan.planFingerprint }));
          }
        }
      }
      const primaryAfter = withoutSharedRefs(await gitRepositorySnapshot(primary));
      assert.deepEqual(primaryAfter, primaryBefore);
      assert.deepEqual(await sourceFiles(primary, primaryAfter), primaryFiles);
    }, { preparePrimary: retainPriorSpecification });
  }
});

test("jobs lifecycle CLI refuses unavailable operations and review flags before adapters", async () => {
  const base = ["--directory", "/generated/jobs", "--capability", "background-job-delivery"];
  const run = cli.createCliRunner({ createVerifier() { assert.fail("unexpected verifier"); }, createReader() { assert.fail("unexpected reader"); }, inspectGitWorktree() { assert.fail("unexpected Git access"); } });
  for (const command of ["plan-add", "apply-add", "plan-remove", "apply-remove", "plan-upgrade", "apply-upgrade"]) {
    for (const extra of [[], ["--job-removal", "/private/jobs.json", "--job-human-review", "/private/review.json"]]) {
      const captured = captureOutput();
      assert.equal(await run([command, ...base, ...extra, ...(command.startsWith("apply") ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])], captured.output), 2);
      assert.deepEqual(captured.standard, []);
      assert.deepEqual(captured.error, [JSON.stringify({ ok: false, code: "CLI_ARGUMENT_INVALID" })]);
    }
  }
});

test("compiled jobs lifecycle refuses both desired and installed jobs without effects", async () => {
  for (const installedJobs of [false, true]) {
    await withGitFixture("app", async ({ linked }) => {
      const before = await gitRepositorySnapshot(linked);
      const result = await executeBuilt(["plan-add", "--directory", linked, "--capability", installedJobs ? "transactional-email-resend" : "background-job-delivery"]);
      assert.equal(result.exitCode, installedJobs ? 1 : 2, result.stdout);
      assert.equal(JSON.parse(result.stderr).code, installedJobs ? "CAPABILITY_ADDITION_UNSUPPORTED" : "CLI_ARGUMENT_INVALID");
      assert.deepEqual(await gitRepositorySnapshot(linked), before);
      const applied = await executeBuilt(["apply-add", "--directory", linked, "--capability", installedJobs ? "transactional-email-resend" : "background-job-delivery", "--approved-plan", `sha256:${"a".repeat(64)}`]);
      assert.equal(applied.exitCode, installedJobs ? 1 : 2, applied.stdout);
      assert.equal(JSON.parse(applied.stderr).code, installedJobs ? "CAPABILITY_ADDITION_UNSUPPORTED" : "CLI_ARGUMENT_INVALID");
      assert.deepEqual(await gitRepositorySnapshot(linked), before);
    }, { generationRequest: { ...(installedJobs ? { backgroundJobDelivery: true } : {}) } });
  }
});

for (const cohort of [
  ...lifecycleCohorts,
]) test(`compiled ${cohort.label} generated sources retain exact recipes through infer doctor and diff`, async () => {
  for (const profile of ["portfolio", "site", "app"].filter(profile => Object.hasOwn(cohort, profile))) {
    await withGitFixture(profile, async ({ linked }) => {
      const before = await gitRepositorySnapshot(linked);
      const project = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8")));
      const state = assertSuccess(core.parseStateJson(await readFile(join(linked, ".egeria/state.json"), "utf8")));
      assert.equal(project.recipeVersion, cohort[profile]);
      assert.deepEqual(state.origin, { profile, recipeVersion: cohort[profile] });
      for (const command of ["infer", "doctor", "diff"]) {
        const result = await executeBuilt([command, "--directory", linked]);
        assert.equal(result.exitCode, 0, result.stderr);
        if (command === "doctor") assert.deepEqual(JSON.parse(result.stdout).result, { healthy: true, diagnostics: [] });
      }
      assert.deepEqual(await gitRepositorySnapshot(linked), before);
    }, { generation: cohort.generation, generationRequest: {}, verifier: {
      prepareLockfile: core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }).prepareLockfile,
      verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks } }),
    } });
  }
});

test("retired upgrade commands refuse before repository or verifier access", async () => {
  for (const command of ["plan-upgrade", "apply-upgrade"]) {
    const args = [command, "--directory", "/private/retired-command", "--capability", "standards", "--to-version", "0.4.0",
      ...(command === "apply-upgrade" ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])];
    assert.equal(cliArguments.parseCliArguments(args).ok, false);
    let effects = 0;
    const trap = () => { effects += 1; throw new Error("unexpected side effect"); };
    const run = cli.createCliRunner({ createVerifier: trap, createReader: trap, inspectGitWorktree: trap });
    const output = { write() {}, writeError() {} };
    assert.equal(await run(args, output), 2);
    assert.equal(effects, 0);
  }
});

const environmentAnalyticsOptions = ["--cloudflare-web-analytics", "--google-analytics-4", "--microsoft-clarity", "--microsoft-clarity-audience", "not-directed-to-minors", "--google-search-console", "--looker-studio"];
const environmentAnalyticsSelection = {
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
};

for (const [profile, mode, multilingual] of [["portfolio", "link", false], ["site", "popup", true], ["app", "inline", false]]) {
  const qualityScope = profile === "app" ? "analytics-app-and-install-order" : "analytics-public-profiles";
  testForAnalyticsScope(qualityScope, `compiled environment analytics and neighbor lifecycle on ${profile} preserves exact neighbors and re-adds`, { timeout: 3_600_000 }, async () => {
    const renderingContext = core.createApplicationEnvironmentRenderingContext();
    await withGitFixture(profile, async ({ linked, primary }) => {
      const primaryBefore = withoutSharedRefs(await gitRepositorySnapshot(primary));
      const lockfile = await readFile(join(linked, "pnpm-lock.yaml"));
      const initialProject = assertSuccess(core.parseProjectYaml(await readFile(join(linked, ".egeria/project.yaml"), "utf8"), "2.0.0"));
      assert.deepEqual(initialProject.capabilitySettings["booking-calendly"], profile === "portfolio" ? undefined : { mode });
      assert.deepEqual(initialProject.capabilitySettings.analytics, environmentAnalyticsSelection);
      let booking = profile !== "portfolio";
      let analytics = true;
      let retainedAnalyticsCopy;
      assert.equal(initialProject.selectedCapabilities.includes("contact-form-web3forms"), profile === "site");
      const operations = [
        ...["remove", "add"].map(operation => ["analytics", operation]),
        ...(profile === "site" ? ["remove", "add"] : ["add", "remove", "add"]).map(operation => ["contact-form-web3forms", operation]),
        ...(profile === "portfolio" ? ["add", "remove", "add"] : ["remove", "add"]).map(operation => ["booking-calendly", operation]),
      ];
      for (const [capability, operation] of operations) {
        const arguments_ = ["--directory", linked, "--capability", capability,
          ...(capability === "booking-calendly" && operation === "add" ? ["--calendly-mode", mode] : []),
          ...(capability === "analytics" && operation === "add" ? environmentAnalyticsOptions : [])];
        const before = await gitRepositorySnapshot(linked);
        const planning = await executeEnvironmentBuilt([`plan-${operation}`, ...arguments_]);
        assert.equal(planning.exitCode, 0, planning.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const envelope = JSON.parse(planning.stdout);
        const plan = operation === "add" ? envelope.result : envelope.plan;
        assert.deepEqual(plan.capability, { identifier: capability, version: "0.2.0" });
        const refused = await executeEnvironmentBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", `sha256:${"0".repeat(64)}`]);
        assert.equal(refused.exitCode, 1, refused.stderr);
        assert.deepEqual(await gitRepositorySnapshot(linked), before);
        const execution = await executeEnvironmentBuilt([`apply-${operation}`, ...arguments_, "--approved-plan", plan.planFingerprint]);
        assert.equal(execution.exitCode, 0, execution.stderr);
        assert.equal(JSON.parse(execution.stdout).result.status, "verified-final-diff-approval-required");
        const projectSource = await readFile(join(linked, ".egeria/project.yaml"), "utf8");
        const stateSource = await readFile(join(linked, ".egeria/state.json"), "utf8");
        const project = assertSuccess(core.parseProjectYaml(projectSource, "2.0.0"));
        const state = assertSuccess(core.parseStateJson(stateSource, "2.0.0"));
        assert.doesNotMatch(projectSource + stateSource, /https:\/\/calendly|NEXT_PUBLIC_|accessKey/u);
        if (capability === "booking-calendly") booking = operation === "add";
        if (capability === "analytics") analytics = operation === "add";
        assert.deepEqual(project.capabilitySettings["booking-calendly"], booking ? { mode } : undefined);
        assert.deepEqual(project.capabilitySettings.analytics, analytics ? environmentAnalyticsSelection : undefined);
        if (retainedAnalyticsCopy !== undefined) assert.equal(await readFile(join(linked, "apps/web/content/en-CA/analytics.yaml"), "utf8"), retainedAnalyticsCopy);
        if (capability === "analytics" && operation === "add") {
          const path = join(linked, "apps/web/content/en-CA/analytics.yaml");
          retainedAnalyticsCopy = (await readFile(path, "utf8")).replace("heading: Analytics choices", "heading: Analytics preferences");
          await writeFile(path, retainedAnalyticsCopy);
        }
        assert.equal(project.capabilitySettings["contact-form-web3forms"], undefined);
        assert.equal(project.selectedCapabilities.includes("multilingual"), multilingual);
        assert.equal(project.selectedCapabilities.includes("app-foundation"), profile === "app");
        assert.equal(state.installedCapabilities.find(value => value.identifier === capability)?.version, operation === "remove" ? undefined : "0.2.0");
        assert.deepEqual(await readFile(join(linked, "pnpm-lock.yaml")), lockfile);
        if (capability === "booking-calendly") assert.equal(project.selectedCapabilities.includes("contact-form-web3forms"), true);
        await commitAll(linked, `${operation} environment ${capability}`);
        const diagnosis = await executeEnvironmentBuilt(["doctor", "--directory", linked]);
        assert.equal(diagnosis.exitCode, 0, diagnosis.stderr);
        assert.deepEqual(JSON.parse(diagnosis.stdout).result, { healthy: true, diagnostics: [] });
      }
      assert.deepEqual(withoutSharedRefs(await gitRepositorySnapshot(primary)), primaryBefore);
    }, { generation: "current", multilingual, ...(profile === "portfolio" ? {} : { bookingCalendly: { mode } }), analytics: environmentAnalyticsSelection, contactFormWeb3Forms: profile === "site", renderingContext });
  });
}

test("environment analytics CLI admits exact selection-only lifecycle and rejects destination switches before adapters", async () => {
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    const adding = kind.endsWith("add");
    const arguments_ = [kind, "--directory", "/private/generated-worktree", "--capability", "analytics",
      ...(adding ? environmentAnalyticsOptions : []),
      ...(kind.startsWith("apply") ? ["--approved-plan", `sha256:${"a".repeat(64)}`] : [])];
    const parsed = cliArguments.parseCliArguments(arguments_);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.deepEqual(parsed.value.settings, adding ? environmentAnalyticsSelection : undefined);
    for (const suffix of [["--google-analytics-id", "G-PRIVATE123"], ["--calendly-mode", "popup"], ["--google-analytics-4"], ["--persistence-removal", "/private/sentinel"]]) {
      const refused = await runEnvironmentCliProcess([...arguments_, ...suffix], true);
      assert.equal(refused.exitCode, 2, JSON.stringify(refused));
      assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
    }
    if (kind.startsWith("apply")) {
      const observed = [];
      const output = captureOutput();
      const run = cli.createCliRunner({ createVerifier: createFakeVerifier,
        [adding ? "applyCapabilityAddition" : "applyCapabilityRemoval"]: async input => {
          observed.push(input);
          return { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" };
        },
      });
      assert.equal(await run(arguments_, output.output), 1);
      assert.equal(observed.length, 1);
      assert.deepEqual(observed[0].settings, adding ? environmentAnalyticsSelection : undefined);
      assert.equal(Object.hasOwn(observed[0], "renderingContext"), false);
    }
  }
});


test("environment persistence CLI admits exact lifecycle and forwards removal review without accepting cross-capability flags", async () => {
  const owner = await mkdtemp(join(tmpdir(), "environment-persistence-cli-"));
  try {
    const inputPath = join(owner, "removal.json");
    const humanReviewPath = join(owner, "review.json");
    const input = localPersistenceRemovalInput();
    const review = { reportFingerprint: `sha256:${"a".repeat(64)}`, dispositions: [{ identifier: "source-removal", disposition: "accepted" }] };
    const planFingerprint = `sha256:${"b".repeat(64)}`;
    await writeFile(inputPath, JSON.stringify(input));
    await writeFile(humanReviewPath, JSON.stringify(review));
    for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
      const adding = kind.endsWith("add");
      const arguments_ = adding ? [kind, "--directory", owner, "--capability", "application-persistence",
        ...(kind.startsWith("apply") ? ["--approved-plan", planFingerprint] : [])]
        : persistenceRemovalArguments(owner, inputPath, kind.startsWith("apply") ? { humanReviewPath, planFingerprint } : undefined);
      const parsed = cliArguments.parseCliArguments(arguments_);
      assert.equal(parsed.ok, true, JSON.stringify(parsed));
      assert.equal(parsed.value.capability, "application-persistence");
      for (const suffix of [["--calendly-mode", "popup"], ["--application-persistence"], ["--job-removal", inputPath]]) {
        const refused = await runEnvironmentCliProcess([...arguments_, ...suffix], true);
        assert.equal(refused.exitCode, 2, JSON.stringify(refused));
        assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
      }
      if (!adding) for (const capability of ["analytics", "booking-calendly", "contact-form-web3forms"]) {
        assert.equal(cliArguments.parseCliArguments(arguments_.map(value => value === "application-persistence" ? capability : value)).ok, false);
      }
      if (kind.startsWith("apply")) {
        const calls = [];
        const run = cli.createCliRunner({ createVerifier: createFakeVerifier,
          [adding ? "applyCapabilityAddition" : "applyCapabilityRemoval"]: async request => {
            calls.push(request);
            return { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" };
          },
        });
        assert.equal(await run(arguments_, captureOutput().output), 1);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].capability, "application-persistence");
        assert.equal(Object.hasOwn(calls[0], "renderingContext"), false);
        if (!adding) {
          assert.deepEqual(calls[0].persistenceRemoval, input);
          assert.deepEqual(calls[0].persistenceRemovalHumanReview, review);
        }
      }
    }
  } finally { await rm(owner, { recursive: true, force: false }); }
});


test("environment email CLI preserves exact selection without literal runtime configuration", async () => {
  const directory = "/private/generated-worktree";
  const approvedPlanFingerprint = `sha256:${"a".repeat(64)}`;
  const create = cliArguments.parseCliArguments([...environmentCreateArguments, "--transactional-email-resend"]);
  assert.equal(create.ok, true, JSON.stringify(create));
  assert.equal(create.value.transactionalEmailResend, true);
  assert.equal(create.value.applicationPersistence, undefined);
  for (const kind of ["plan-add", "apply-add", "plan-remove", "apply-remove"]) {
    const arguments_ = [kind, "--directory", directory, "--capability", "transactional-email-resend", ...(kind.startsWith("apply") ? ["--approved-plan", approvedPlanFingerprint] : [])];
    const parsed = cliArguments.parseCliArguments(arguments_);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.equal(parsed.value.capability, "transactional-email-resend");
    assert.equal(parsed.value.settings, undefined);
    for (const suffix of [["--resend-api-key", "private-sentinel"], ["--allowed-recipients", "private-sentinel"], ["--transactional-email-resend"], ["--capability", "transactional-email-resend"], ["--persistence-removal", "/private/sentinel"]]) {
      const refused = await runEnvironmentCliProcess([...arguments_, ...suffix], true);
      assert.equal(refused.exitCode, 2, JSON.stringify(refused));
      assert.deepEqual(JSON.parse(refused.stderr), { ok: false, code: "CLI_ARGUMENT_INVALID" });
    }
    if (kind.startsWith("apply")) {
      const observed = [];
      const output = captureOutput();
      const run = cli.createCliRunner({ createVerifier: createFakeVerifier,
        [kind === "apply-add" ? "applyCapabilityAddition" : "applyCapabilityRemoval"]: async input => {
          observed.push(input);
          return { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" };
        },
      });
      assert.equal(await run(arguments_, output.output), 1);
      assert.equal(observed.length, 1);
      assert.equal(observed[0].capability, "transactional-email-resend");
      assert.equal(Object.hasOwn(observed[0], "renderingContext"), false);
      assert.equal(observed[0].settings, undefined);
    }
  }
});


test("application environment CLI generates exact jobs compositions with simulated state-last verification", async () => {
  const owner = await mkdtemp(join(tmpdir(), "environment-jobs-cli-"));
  try {
    for (const [profile, persistence, email] of [["portfolio", false, false], ["site", false, true], ["app", true, false], ["app", true, true]]) {
      const destination = join(owner, `${profile}-${persistence}-${email}`);
      let verifications = 0;
      const verifier = {
        prepareLockfile: core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }).prepareLockfile,
        async verifyInIsolatedCopy(root) {
          verifications++;
          await assert.rejects(readFile(join(root, ".egeria/state.json")), { code: "ENOENT" });
          return { ok: true, value: { checks: persistence ? core.persistenceGenerationVerificationChecks : core.appGenerationVerificationChecks } };
        },
      };
      const output = captureOutput();
      const run = cli.createCliRunner({ createVerifier: () => verifier });
      const result = await run(["create", "--profile", profile, "--name", "jobs-environment", "--display-name", "Jobs Environment", "--directory", destination,
        "--background-job-delivery", ...(persistence ? ["--application-persistence"] : []), ...(email ? ["--transactional-email-resend"] : [])], output.output);
      assert.equal(result, 0, JSON.stringify(output));
      assert.equal(verifications, 1);
      const state = assertSuccess(core.parseStateJson(await readFile(join(destination, ".egeria/state.json"), "utf8")));
      const versions = Object.fromEntries(state.installedCapabilities.map(({ identifier, version }) => [identifier, version]));
      assert.equal(versions.standards, persistence ? "0.12.0" : "0.11.0");
      assert.equal(versions["deployment-cloudflare"], persistence ? "0.18.1" : "0.17.1");
      assert.equal(versions["background-job-delivery"], "0.4.0");
      assert.equal(versions["app-foundation"], "0.3.0");
      assert.equal(versions["application-persistence"], persistence ? "0.2.0" : undefined);
      assert.equal(versions["transactional-email-resend"], email ? "0.2.0" : undefined);
    }
  } finally { await rm(owner, { recursive: true, force: true }); }
});

if (registeredCaseCount === 0) throw new Error("CLI test scope selected no tests.");
