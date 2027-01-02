import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import filesystem, {
  access,
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import {
  captureVisualFailureArtifactsForTesting,
  GeneratedFixtureVerificationError,
  formatGeneratedFixtureFailure,
  generatedFixtureContracts,
  inspectGeneratedFixture,
  parseVerificationArguments,
  verifyApplicationEnvironmentProjectForTesting,
  verifyGeneratedProjectForTesting,
  withCurrentGeneratedFixture,
  verifyGeneratedSkeletonsForTesting as verifySkeletons,
} from "../../scripts/verify-generated-skeletons.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const execFileAsync = promisify(execFile);
const fixtureRoot = identifier => generatedFixtureContracts.find(contract => contract.identifier === identifier).relativeRoot;
const retainedFixtureIdentifier = identifier => ({
  "site-public-integrations": "site-multilingual-analytics",
  "app-jobs": "app",
  "app-persistence-jobs-email": "app-persistence-email",
})[identifier] ?? identifier;

function verifyGeneratedSkeletonsForTesting(adapters, options) {
  return verifySkeletons({ ...adapters, runAudit: adapters?.runAudit ?? (async input => {
    await adapters.runCommand(input);
    return { status: "passed", rawExitCode: 0, thresholdExitCode: 0 };
  }) }, options);
}

test("every generated fixture selection uses the public create argument contract", async () => {
  const { parseCliArguments } = await import("../../apps/cli/dist/arguments.js");
  for (const contract of generatedFixtureContracts) {
    const parsed = parseCliArguments([
      "create",
      ...contract.createArguments,
      "--directory",
      join(tmpdir(), "fixture-create-contract", contract.identifier),
    ]);
    assert.equal(parsed.ok, true, JSON.stringify({ identifier: contract.identifier, parsed }));
    assert.equal(parsed.value.kind, "create");
    assert.equal(parsed.value.profile, contract.profile);
    assert.equal(parsed.value.projectName, contract.projectName);
  }
});

async function copyFixedFixtureRepository(root) {
  for (const { relativeRoot } of generatedFixtureContracts) {
    await cp(resolve(repositoryRoot, relativeRoot), join(root, relativeRoot), {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: false,
    });
  }
}

function assertElapsed(entries) {
  assert.ok(Array.isArray(entries) && entries.length > 0, "elapsed observations are required");
  for (const { durationMs } of entries) assert.ok(Number.isSafeInteger(durationMs) && durationMs >= 0);
}

function assertFixedTimingTrace(result, calls) {
  assertElapsed(result.timings);
  const expected = [
    { fixture: "batch", operation: "source-inspection", disposition: "passed" },
    { fixture: "batch", operation: "owner-creation", disposition: "passed" },
  ];
  for (const fixture of result.fixtures) {
    const fixtureCalls = calls.filter(({ cwd }) => basename(cwd) === fixture + "-project");
    const worker = result.workerIntegration.executed.includes(fixture);
    const binding = result.bindingIntegration.executed.includes(fixture);
    const observe = (operation, disposition = "passed") => expected.push({ fixture, operation, disposition });
    for (const operation of ["fixture-copy", "support-creation", "browser-proof-prepare"]) observe(operation);
    let typeChecked = false;
    for (const { arguments: arguments_ } of fixtureCalls) {
      const command = arguments_.join(" ");
      const operation = arguments_[0] === "install" ? "frozen-install"
        : arguments_.includes("check:prepared-artifact") ? "prepared-artifact-" + arguments_[4]
        : arguments_.includes("--dry-run") ? "job-bundle"
        : command === "run typecheck" ? (binding && !typeChecked ? "clean-typecheck" : "typecheck")
        : ({
          "--version": "pnpm-version",
          "peers check": "peer-dependencies",
          "audit --audit-level info --json": "dependency-audit",
          "audit signatures": "registry-signatures",
          "run lint": "lint",
          "--dir apps/web run cf-typegen": "cloudflare-types",
          "run test:unit": "unit-tests",
          "run test:component": "component-tests",
          "--dir apps/web run test:deployment-contracts": "deployment-contracts",
          "--dir apps/web run check:environment": "application-environment",
          "--dir apps/web exec node scripts/check-job-delivery.mjs local": "job-configuration",
          "run build": "next-build",
          "--dir apps/web exec opennextjs-cloudflare build --skipNextBuild": "opennext-build",
          "--dir apps/web run --if-present test:integration:cloudflare": "worker-integration",
          "--dir apps/web run test:integration:bindings": "binding-integration",
          "--dir apps/web run browser:install": "browser-install",
          "--dir apps/web run test:transport": "transport-contracts",
          "--dir apps/web run test:e2e:dev": "browser-development",
          "--dir apps/web run test:e2e:preview": "browser-preview",
          "--dir apps/web run test:visual": "visual-regression",
        })[command];
      assert.ok(operation, "each actual command has an independently identified operation");
      if (command === "run typecheck") typeChecked = true;
      observe(operation, operation === "worker-integration" && !worker ? "inapplicable" : "passed");
      if (operation === "worker-integration") {
        if (worker) observe("app-build-inspection");
        if (!binding) observe("binding-integration", "inapplicable");
      }
    }
  }
  expected.push(
    { fixture: "batch", operation: "source-recheck", disposition: "passed" },
    { fixture: "batch", operation: "cleanup", disposition: "passed" },
  );
  assert.deepEqual(result.timings.map(({ durationMs, ...entry }) => entry), expected);
  assert.ok(result.timings.filter(entry => entry.operation === "binding-integration" && entry.disposition === "inapplicable")
    .every(entry => entry.durationMs === 0));
}

test("fixed verification reads complete fixture roots without reconstruction inputs", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixed-fixture-roots-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const inputs = join(parent, "inputs");
  await copyFixedFixtureRepository(inputs);
  const identifier = generatedFixtureContracts.at(-1).identifier;
  const calls = [];
  const result = await verifySkeletons({
    createOwner: () => createKnownOwner(parent),
    runCommand: async input => { calls.push(input); return successfulCommand(input); },
    runAudit: async input => {
      calls.push(input);
      return { status: "passed", rawExitCode: 0, thresholdExitCode: 0 };
    },
  }, { includeVisual: false, fromFixture: identifier }, inputs);
  assert.deepEqual(result.fixtures, [identifier]);
  assertFixedTimingTrace(result, calls);
  assert.deepEqual(result.workerIntegration, { executed: [identifier], skipped: [] });
  assert.deepEqual(result.bindingIntegration, { executed: [identifier], skipped: [] });
  assert.deepEqual((await readdir(parent)).sort(), ["inputs"]);
});

test("current public content fixtures retain the booked French catalog and locale boundary", async () => {
  const identifier = "site-public-integrations";
  const boundaryPath = "apps/web/app/global-error.tsx";
  await withCurrentGeneratedFixture(identifier, async root => {
    assert.deepEqual(await readFile(join(root, boundaryPath)),
      await readFile(join(repositoryRoot, fixtureRoot(identifier), boundaryPath)));
    const french = await readFile(join(root, "apps/web/content/fr-CA/booking-calendly.yaml"), "utf8");
    assert.match(french, /^heading: Réserver une conversation$/mu);
  });
});

test("current persistence fixtures contain the target contract and omit it from jobs-only", async () => {
  const path = "apps/web/src/configuration/application-database.ts";
  for (const identifier of ["app-persistence", "app-persistence-email", "app-persistence-jobs-email"]) {
    await withCurrentGeneratedFixture(identifier, async root => {
      const mapping = await readFile(join(root, path));
      assert.deepEqual(mapping, await readFile(resolve(repositoryRoot, fixtureRoot(identifier), path)));
      const state = JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8"));
      const surface = state.managedSurfaces.find(entry => entry.path === path);
      assert.equal(surface.fingerprint, "sha256:" + createHash("sha256").update(mapping).digest("hex"));
    });
  }
  await withCurrentGeneratedFixture("app-jobs", async root => {
    await assert.rejects(access(join(root, path)), { code: "ENOENT" });
    const state = JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8"));
    assert.equal(state.managedSurfaces.some(entry => entry.path === path), false);
  });
});

test("fixed verification rejects invalid complete sources before starting any commands", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixed-source-refusal-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const sentinel = join(parent, "separate-file");
  await writeFile(sentinel, "separate bytes\n");
  const cases = [
    ["changed-bytes", "FIXTURE_CONTENT_INVALID", (root, path) => writeFile(path, "changed\n")],
    ["executable-file", "FIXTURE_CONTENT_INVALID", (root, path) => chmod(path, 0o755)],
    ["missing-file", "FIXTURE_INVENTORY_INVALID", (root, path) => rm(path)],
    ["extra-file", "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT", root => writeFile(join(root, "extra.txt"), "extra\n")],
    ["extra-directory", "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT", root => mkdir(join(root, "empty"))],
    ["linked-file", "FIXTURE_PATH_INVALID", async (root, path) => {
      await rm(path);
      await symlink(sentinel, path);
    }],
    ["redirected-root", "FIXTURE_PATH_INVALID", async root => {
      const moved = root + "-moved";
      await rename(root, moved);
      await symlink(moved, root, "dir");
    }],
  ];
  for (const [name, code, corrupt] of cases) {
    await context.test(name, async () => {
      const inputs = join(parent, name);
      await copyFixedFixtureRepository(inputs);
      const root = join(inputs, fixtureRoot("portfolio"));
      await corrupt(root, join(root, "README.md"));
      const noEffect = () => assert.fail("invalid source must refuse before owner creation, commands or audit");
      await expectFixtureError(() => verifySkeletons({
        createOwner: noEffect,
        runCommand: noEffect,
        runAudit: noEffect,
      }, { includeVisual: false, fromFixture: generatedFixtureContracts.at(-1).identifier }, inputs), code);
      assert.equal(await readFile(sentinel, "utf8"), "separate bytes\n");
    });
  }
});

test("fixed verification refuses changed or linked validation copies before setup or commands", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixture-copy-race-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const source = await realpath(resolve(repositoryRoot, fixtureRoot("portfolio")));
  const sentinel = join(parent, "separate-file");
  await writeFile(sentinel, "separate bytes\n");
  for (const change of ["regular", "executable", "symlink"]) {
    await context.test(change, async t => {
      const originalCopy = cp;
      let copiedRoot;
      let owner;
      const copy = t.mock.method(filesystem, "cp", async (from, to, options) => {
        await originalCopy(from, to, options);
        if (from !== source) return;
        copiedRoot = to;
        const path = join(to, "apps/web/next.config.ts");
        if (change === "regular") {
          await writeFile(path, "changed while copying\n");
        } else if (change === "executable") {
          await chmod(path, 0o755);
        } else {
          await rm(path);
          await symlink(sentinel, path);
        }
      });
      syncBuiltinESMExports();
      try {
        const noCommand = () => assert.fail("bad copies must refuse before commands");
        await expectFixtureError(() => verifySkeletons({
          async createOwner() {
            owner = await createKnownOwner(parent);
            return owner;
          },
          runCommand: noCommand,
          runAudit: noCommand,
        }), "VERIFICATION_SETUP_FAILED");
        assert.ok(copiedRoot);
        assert.equal(await pathExists(owner.path), false);
        assert.equal(await readFile(sentinel, "utf8"), "separate bytes\n");
      } finally {
        copy.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }
});

test("the fixed fixture callback cannot change its copy even when it throws", async () => {
  const root = resolve(repositoryRoot, fixtureRoot("portfolio"));
  const original = await readFile(join(root, "README.md"));
  await expectFixtureError(() => withCurrentGeneratedFixture("portfolio", async copy => {
    assert.notEqual(copy, await realpath(root));
    await writeFile(join(copy, "README.md"), "changed in callback\n");
    throw new Error("callback failed");
  }), "FIXTURE_SOURCE_CHANGED");
  assert.deepEqual(await readFile(join(root, "README.md")), original);
});

test("the fixed fixture callback cannot make its copy executable", async () => {
  await expectFixtureError(() => withCurrentGeneratedFixture("portfolio", async copy => {
    await chmod(join(copy, "README.md"), 0o755);
  }), "FIXTURE_SOURCE_CHANGED");
});

test("CI separates reported audits from fixed and installed checks and still enforces signatures", async t => {
  const parent = await mkdtemp(join(tmpdir(), "fixture-audit-report-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const calls = [];
  const adapters = {
    createOwner: () => createKnownOwner(parent),
    runAudit: async () => ({ status: "findings", rawExitCode: 1, artifactDirectory: "audit-123456" }),
    runCommand: async input => {
      calls.push(input.arguments.join(" "));
      return successfulCommand(input);
    },
  };
  const options = { includeVisual: false, reportAudit: true };
  const result = await verifySkeletons(adapters, options);
  assert.ok(result.auditDispositions.every(audit => audit.status === "findings" && audit.rawExitCode === 1));
  assert.equal(result.checks.includes("dependency-audit"), false);
  assert.equal(calls.filter(command => command === "audit signatures").length, generatedFixtureContracts.length);
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const projected = JSON.parse(outputObservation(JSON.stringify(result), true, false, false).text);
  assert.deepEqual(projected.auditDispositions, []);

  await withCurrentGeneratedFixture("portfolio", async root => {
    const installed = await verifyGeneratedProjectForTesting(root, "portfolio", {
      ...adapters, runAudit: async () => ({ status: "incomplete", rawExitCode: null }),
    }, undefined, options);
    assert.equal(installed.auditDispositions[0].status, "incomplete");
    assert.equal(installed.checks.includes("dependency-audit"), false);
    assert.equal(calls.some(command => command.includes("--audit-level moderate")), false);
    await expectFixtureError(() => verifyGeneratedProjectForTesting(root, "portfolio", {
      ...adapters, runCommand: async input => {
        if (input.arguments.includes("signatures")) throw new Error("signature failure");
        return successfulCommand(input);
      },
    }, undefined, options), "REGISTRY_SIGNATURE_CHECK_FAILED");
  });
});

test("fixed and single-project verification reject a blocking dependency audit", async t => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-audit-boundary-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  let admittedAudits = 0;
  const adapters = {
    createOwner: () => createKnownOwner(parent),
    runCommand: successfulCommand,
    runAudit: async () => {
      admittedAudits++;
      return { status: "accepted-with-security-exception", rawExitCode: 1, thresholdExitCode: 1, advisory: "GHSA-vfj7-8cjw-p6xm" };
    },
  };
  await expectFixtureError(() => verifyGeneratedSkeletonsForTesting(adapters,
    { includeVisual: false, fromFixture: generatedFixtureContracts.at(-1).identifier }),
  "DEPENDENCY_AUDIT_FAILED");
  assert.equal(admittedAudits, 1);
  const commands = [];
  await withCurrentGeneratedFixture("portfolio", root => expectFixtureError(() => verifyGeneratedProjectForTesting(root, "portfolio", {
    ...adapters,
    runAudit: async () => assert.fail("certification must not use the exception route"),
    runCommand: async input => {
      commands.push(input.arguments);
      if (input.arguments[0] === "audit") throw Object.assign(new Error("raw audit failure"), { code: 1 });
      return successfulCommand(input);
    },
  }), "DEPENDENCY_AUDIT_FAILED"));
  assert.equal(commands.some(args => args.includes("lint")), false);
  assert.equal(commands.some(args => args.includes("signatures")), false);
});

test("skeleton verification accepts below-threshold findings while preserving raw audit failures", async t => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-audit-threshold-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const commands = [];
  const calls = [];
  const result = await verifyGeneratedSkeletonsForTesting({
    createOwner: () => createKnownOwner(parent),
    runCommand: async input => {
      calls.push(input);
      if (basename(input.cwd) === "portfolio-project" && input.arguments[0] === "install") await delay(45);
      return successfulCommand(input);
    },
    runAudit: async input => {
      calls.push(input);
      commands.push(input.arguments);
      return { status: "passed", rawExitCode: 1, thresholdExitCode: 0,
        artifactDirectory: "audit-" + String(commands.length).padStart(6, "0") };
    },
  });
  assert.deepEqual(result.fixtures, generatedFixtureContracts.map(contract => contract.identifier));
  assertFixedTimingTrace(result, calls);
  const install = result.timings.find(entry => entry.fixture === "portfolio" && entry.operation === "frozen-install");
  assert.ok(install.durationMs >= 35, "elapsed time includes the actual awaited adapter call");
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const projected = JSON.parse(outputObservation(JSON.stringify(result), true, false, false).text);
  assert.deepEqual(projected.timings, result.timings);
  assert.ok(projected.auditDispositions.every(receipt => receipt.rawExitCode === 1 && receipt.thresholdExitCode === 0));
  assert.equal(result.auditDispositions.length, generatedFixtureContracts.length);
  assert.equal(result.auditDispositions.every(receipt => receipt.status === "passed" && receipt.rawExitCode === 1 && receipt.thresholdExitCode === 0), true);
  assert.equal(result.status, "completed");
  assert.equal(commands.every(arguments_ => JSON.stringify(arguments_) === JSON.stringify(["audit", "--audit-level", "info", "--json"])), true);
});

for (const disposition of [
  { status: "passed", rawExitCode: 0 },
  { status: "passed", rawExitCode: 0, thresholdExitCode: 1 },
  { status: "passed", rawExitCode: 1, thresholdExitCode: 1 },
  { status: "passed", rawExitCode: 2, thresholdExitCode: 0 },
  { status: "accepted-with-security-exception", rawExitCode: 1 },
  { status: "accepted-with-security-exception", rawExitCode: 1, thresholdExitCode: 0 },
  { status: "accepted-with-security-exception", rawExitCode: 0, thresholdExitCode: 1 },
  { status: "refused", rawExitCode: 1, thresholdExitCode: 1 },
])
test(`skeleton verification rejects incoherent audit disposition ${JSON.stringify(disposition)}`, async t => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-audit-invalid-threshold-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const commands = [];
  await expectFixtureError(() => verifyGeneratedSkeletonsForTesting({
    createOwner: () => createKnownOwner(parent),
    runCommand: async input => { commands.push(input.arguments); return successfulCommand(input); },
    runAudit: async () => disposition,
  }), "DEPENDENCY_AUDIT_FAILED");
  assert.equal(commands.some(arguments_ => arguments_.includes("signatures") || arguments_.includes("lint")), false);
});
const repositoryGitArguments = Object.freeze([
  "-c",
  `safe.directory=${repositoryRoot}`,
]);

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function copyFixture(owner, identifier, label) {
  const fixtureCase = generatedFixtureContracts.find(
    (candidate) => candidate.identifier === identifier,
  );
  assert.notEqual(fixtureCase, undefined);
  const root = join(owner, `${identifier}-${label}`);
  await cp(resolve(repositoryRoot, fixtureCase.relativeRoot), root, {
    recursive: true,
    force: false,
    errorOnExist: true,
    dereference: false,
  });
  return root;
}

async function expectFixtureError(callback, expectedCode) {
  await assert.rejects(callback, (error) => {
    assert.equal(error?.name, "GeneratedFixtureVerificationError");
    assert.equal(error?.code, expectedCode);
    assert.doesNotMatch(String(error), /NPM_TOKEN|PRIVATE_VALUE/u);
    return true;
  });
}

async function createKnownOwner(parent) {
  const path = await mkdtemp(join(parent, "verification-owner-"));
  const stats = await lstat(path, { bigint: true });
  return {
    path,
    device: stats.dev,
    inode: stats.ino,
    birthtimeNanoseconds: stats.birthtimeNs,
  };
}

async function withPortfolioVisualFixture(callback) {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-visual-option-"));
  try {
    const sourceRoot = await copyFixture(ownerParent, "portfolio", "source");
    return await callback({ ownerParent, sourceRoot });
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
}

async function writeSyntheticAppBuild(root, { effectVersion = "4.0.0-rc.112", client = "export const browser = true;" } = {}) {
  const files = {
    "apps/web/node_modules/effect/package.json": JSON.stringify({ name: "effect", version: effectVersion, exports: { "./package.json": "./package.json" } }),
    "apps/web/node_modules/effect/dist/index.js": 'export const marker = "~effect/Effect";',
    "apps/web/.next/static/chunks/app.js": client,
    "apps/web/.next/server/app.js": 'export const server = "~effect/Effect";',
    "apps/web/.open-next/server-functions/default/handler.mjs": "export default { fetch() {} };",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

// Match the pinned non-TTY Playwright list reporter, including the two actual case identities.
const visualReporterOutput = [
  "Running 2 tests using 1 worker",
  "",
  "  ✓  1 [chromium] › tests/visual/home-visual.spec.ts:23:1 › matches the desktop home viewport (3ms)",
  "  ✓  2 [chromium] › tests/visual/home-visual.spec.ts:28:1 › matches the mobile home viewport (1ms)",
  "",
  "  2 passed (284ms)",
  "",
].join("\n");

async function successfulCommand(input) {
  if (input.arguments.at(-1) === "--skipNextBuild") {
    const manifest = JSON.parse(await readFile(join(input.cwd, "apps/web/package.json"), "utf8"));
    if (manifest.dependencies.effect && !await pathExists(join(input.cwd, "apps/web/node_modules/effect/package.json"))) {
      await writeSyntheticAppBuild(input.cwd);
    }
  }
  if (input.arguments[0] === "--version") return "11.28.1\n";
  return "";
}

test("persistence fixture binding verification executes separately and a failed binding lane refuses success", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-binding-order-"));
  try {
    for (const bindingFails of [false, true]) {
      const commands = [];
      let ownedPath;
      const run = () => verifyGeneratedProjectForTesting(
        resolve(repositoryRoot, fixtureRoot("app-persistence")), "app-persistence",
        {
          async createOwner() { const owner = await createKnownOwner(ownerParent); ownedPath = owner.path; return owner; },
          async runCommand(input) {
            commands.push(input.arguments);
            if (bindingFails && input.arguments.at(-1) === "test:integration:bindings") throw new Error("PRIVATE_VALUE");
            return successfulCommand(input);
          },
        },
      );
      if (bindingFails) {
        await expectFixtureError(run, "BINDING_INTEGRATION_FAILED");
        assert.equal(commands.some((arguments_) => arguments_.at(-1) === "browser:install"), false);
      } else {
        const result = await run();
        assert.deepEqual(result.bindingIntegration, { executed: ["app-persistence"], skipped: [] });
        assert.deepEqual(result.workerIntegration, { executed: ["app-persistence"], skipped: [] });
        assert.equal(result.checks.includes("binding-integration"), false);
        const binding = commands.findIndex((arguments_) => arguments_.at(-1) === "test:integration:bindings");
        assert.deepEqual(commands[binding], ["--dir", "apps/web", "run", "test:integration:bindings"]);
        assert.equal(commands[binding - 1].at(-1), "test:integration:cloudflare");
        assert.deepEqual(commands[binding + 1], ["--dir", "apps/web", "run", "check:prepared-artifact", "verify", "development", "a".repeat(40), "--local"]);
        assert.equal(commands[binding + 2].at(-1), "browser:install");
      }
      assert.equal(await pathExists(ownedPath), false);
    }
  } finally { await rm(ownerParent, { recursive: true, force: true }); }
});

test("persistence fixture must typecheck before application binding types are generated", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-clean-typecheck-"));
  const commands = [];
  try {
    await expectFixtureError(() => verifyGeneratedProjectForTesting(
      resolve(repositoryRoot, fixtureRoot("app-persistence")), "app-persistence",
      {
        async createOwner() { return createKnownOwner(ownerParent); },
        async runCommand(input) {
          commands.push(input.arguments);
          if (input.arguments.at(-1) === "typecheck") {
            assert.equal(await pathExists(join(input.cwd, "apps/web/cloudflare-env.d.ts")), false);
            throw new Error("PRIVATE_VALUE");
          }
          return successfulCommand(input);
        },
      },
    ), "CLEAN_TYPECHECK_FAILED");
    assert.equal(commands.some((arguments_) => arguments_.at(-1) === "cf-typegen"), false);
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("fixture Effect source imports cannot enter domain, content, presentation or client modules", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-effect-sources-"));
  try {
    for (const [index, [identifier, path, source]] of [
      ["app", "apps/web/src/domain/build-information.ts", 'import { Effect } from "effect";'],
      ["app", "apps/web/src/content/read-content.ts", 'import { Effect } from "effect";'],
      ["app", "apps/web/src/presentation/content-page.tsx", 'import { Effect } from "effect";'],
      ["app", "apps/web/src/application/health.ts", '"use client"; import { Effect } from "effect";'],
      ["portfolio", "apps/web/src/infrastructure/observability/server-reporter.ts", 'import { Effect } from "effect";'],
    ].entries()) {
      const root = await copyFixture(owner, identifier, `source-${index}`);
      await writeFile(join(root, path), source);
      await expectFixtureError(() => inspectGeneratedFixture(root, identifier), "FIXTURE_EFFECT_BOUNDARY_INVALID");
    }
  } finally { await rm(owner, { recursive: true, force: true }); }
});

test("app build evidence refuses client Effect markers and the wrong installed pin before browsers", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-effect-build-"));
  try {
    for (const variant of [{ client: 'export const leaked = "~effect/Effect";' }, { effectVersion: "4.0.0-rc.113" }]) {
      const commands = [];
      await expectFixtureError(() => verifyGeneratedProjectForTesting(
        resolve(repositoryRoot, fixtureRoot("app")), "app",
        {
          createOwner: () => createKnownOwner(owner),
          async runCommand(input) {
            commands.push(input.arguments.at(-1));
            if (input.arguments.at(-1) === "--skipNextBuild") await writeSyntheticAppBuild(input.cwd, variant);
            return successfulCommand(input);
          },
        },
      ), "EFFECT_BUILD_BOUNDARY_FAILED");
      assert.ok(!commands.includes("browser:install"));
    }
  } finally { await rm(owner, { recursive: true, force: true }); }
});

test("fixture dependency graphs keep the approved app lock and native-build denial", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-app-dependency-policy-"));
  try {
    for (const [index, { identifier, path, change, code }] of [
      { identifier: "portfolio", path: "pnpm-lock.yaml", change: (text) => `${text}\n  effect@4.0.0-rc.112: {}\n`, code: "FIXTURE_EFFECT_BOUNDARY_INVALID" },
      { identifier: "app", path: "pnpm-lock.yaml", change: (text) => text.replaceAll("4.0.0-rc.112", "4.0.0-rc.113"), code: "FIXTURE_LOCKFILE_INVALID" },
      { identifier: "app", path: "pnpm-workspace.yaml", change: (text) => text.replace("msgpackr-extract: false", "msgpackr-extract: true"), code: "FIXTURE_WORKSPACE_POLICY_INVALID" },
      { identifier: "app", path: "apps/web/package.json", change: (text) => text.replace("vitest run --config vitest.cloudflare.config.ts", "echo skipped"), code: "FIXTURE_MANIFEST_INVALID" },
      { identifier: "app-persistence", path: "apps/web/package.json", change: (text) => text.replace("vitest run --config vitest.bindings.config.ts", "echo skipped"), code: "FIXTURE_MANIFEST_INVALID" },
      { identifier: "app-persistence", path: "apps/web/package.json", change: (text) => text.replace("0.45.2", "0.45.3"), code: "FIXTURE_MANIFEST_INVALID" },
      { identifier: "app-persistence", path: "pnpm-lock.yaml", change: (text) => text.replace("drizzle-kit@0.31.10", "drizzle-kit@0.31.11"), code: "FIXTURE_LOCKFILE_INVALID" },
      { identifier: "app-persistence", path: "pnpm-workspace.yaml", change: (text) => text.replace('  "@esbuild-kit/core-utils>esbuild": 0.25.4\n', ""), code: "FIXTURE_WORKSPACE_POLICY_INVALID" },
    ].entries()) {
      const root = await copyFixture(owner, identifier, `policy-${index}`);
      const original = await readFile(join(root, path), "utf8");
      const changed = change(original);
      assert.notEqual(changed, original);
      await writeFile(join(root, path), changed);
      await expectFixtureError(() => inspectGeneratedFixture(root, identifier), code);
    }
  } finally { await rm(owner, { recursive: true, force: true }); }
});

test("app Worker integration executes after OpenNext and records non-app absence separately", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-worker-order-"));
  try {
    for (const identifier of ["portfolio", "app", "app-all-optional-integrations"]) {
      const commands = [];
      const result = await verifyGeneratedProjectForTesting(
        resolve(repositoryRoot, fixtureRoot(identifier)), identifier,
        {
          createOwner: () => createKnownOwner(ownerParent),
          async runCommand(input) {
            commands.push(input.arguments);
            return successfulCommand(input);
          },
        },
      );
      const worker = commands.findIndex((arguments_) => arguments_.at(-1) === "test:integration:cloudflare");
      assert.deepEqual(commands[worker], ["--dir", "apps/web", "run", "--if-present", "test:integration:cloudflare"]);
      assert.equal(commands[worker - 2].at(-1), "--skipNextBuild");
      assert.deepEqual(commands[worker - 1].slice(3, 5), ["check:prepared-artifact", "record"]);
      assert.deepEqual(commands[worker + 1].slice(3, 5), ["check:prepared-artifact", "verify"]);
      assert.deepEqual(result.workerIntegration, {
        executed: identifier === "portfolio" ? [] : [identifier],
        skipped: identifier === "portfolio" ? [identifier] : [],
      });
      assert.ok(!result.checks.includes("worker-integration"), "aggregate checks cannot imply execution for every fixture");
      assert.deepEqual(result.bindingIntegration, { executed: [], skipped: [identifier] });
      assert.equal(commands.some((arguments_) => arguments_.at(-1) === "test:integration:bindings"), false);
    }
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("a freshly rendered Calendly app is verified without adding an immutable fixture", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-calendly-app-verifier-"));
  try {
    const root = await copyFixture(owner, "app", "calendly");
    const { renderSkeleton } = await import("../../packages/builder-core/dist/index.js");
    const rendered = await renderSkeleton({
      profile: "app", projectName: "acme-app", displayName: "Acme App",
      packageVersions: { standards: "0.3.0", observability: "0.3.0" },
      bookingCalendly: { mode: "popup" },
    });
    assert.equal(rendered.ok, true);
    for (const { path, content } of rendered.value.files) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const result = await verifyGeneratedProjectForTesting(root, "app-calendly", {
      createOwner: () => createKnownOwner(owner),
      runCommand: successfulCommand,
    }, "acme-app", { includeVisual: false });
    assert.deepEqual(result.profiles, ["app"]);
    assert.deepEqual(result.workerIntegration, { executed: ["app-calendly"], skipped: [] });
    assert.equal(result.appBuildEvidence[0].effect.version, "4.0.0-rc.112");
    assert.equal(generatedFixtureContracts.some(({ identifier }) => identifier === "app-calendly"), false);
    await writeFile(join(root, "unmanaged.txt"), "must be rejected");
    await expectFixtureError(() => verifyGeneratedProjectForTesting(root, "app-calendly", {
      createOwner: () => createKnownOwner(owner), runCommand: successfulCommand,
    }, "acme-app", { includeVisual: false }), "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT");
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("a failing present Worker script refuses success and still cleans its temporary copy", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-worker-failure-"));
  let ownedPath;
  const commands = [];
  try {
    await expectFixtureError(() => verifyGeneratedProjectForTesting(
      resolve(repositoryRoot, fixtureRoot("app")), "app",
      {
        async createOwner() { const owner = await createKnownOwner(ownerParent); ownedPath = owner.path; return owner; },
        async runCommand(input) {
          commands.push(input.arguments.at(-1));
          if (input.arguments.at(-1) === "test:integration:cloudflare") throw new Error("PRIVATE_VALUE");
          return successfulCommand(input);
        },
      },
    ), "WORKER_INTEGRATION_FAILED");
    assert.ok(!commands.includes("browser:install"));
    assert.equal(await pathExists(ownedPath), false);
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("fixture inspection accepts only the exact portable generated trees", async () => {
  assert.deepEqual(
    generatedFixtureContracts.map(({ identifier, profile, relativeRoot }) => ({
      identifier,
      profile,
      relativeRoot,
    })),
    [
      {
        identifier: "portfolio",
        profile: "portfolio",
        relativeRoot: "fixtures/generated/portfolio-0.12.0-next-16.5.2",
      },
      {
        identifier: "portfolio-calendly",
        profile: "portfolio",
        relativeRoot: "fixtures/generated/portfolio-calendly-0.12.0-next-16.5.2",
      },
      {
        identifier: "site",
        profile: "site",
        relativeRoot: "fixtures/generated/site-0.13.0-next-16.5.2",
      },
      {
        identifier: "site-multilingual",
        profile: "site",
        relativeRoot: "fixtures/generated/site-multilingual-0.13.0-next-16.5.2-multilingual-0.1.1",
      },
      {
        identifier: "site-public-integrations",
        profile: "site",
        relativeRoot: "fixtures/generated/site-public-integrations-0.13.0-next-16.5.2-multilingual-0.1.1-consent-session",
      },
      {
        identifier: "app",
        profile: "app",
        relativeRoot: "fixtures/generated/app-0.3.0-next-16.5.2",
      },
      {
        identifier: "app-all-optional-integrations",
        profile: "app",
        relativeRoot: "fixtures/generated/app-all-optional-integrations-0.3.0-next-16.5.2-multilingual-0.1.1-consent-session",
      },
      {
        identifier: "app-persistence", profile: "app",
        relativeRoot: "fixtures/generated/app-persistence-0.3.0-next-16.5.2",
      },
      {
        identifier: "portfolio-email", profile: "portfolio",
        relativeRoot: "fixtures/generated/portfolio-email-explicit-target-0.12.0-next-16.5.2",
      },
      {
        identifier: "app-persistence-email", profile: "app",
        relativeRoot: "fixtures/generated/app-persistence-email-explicit-target-0.3.0-next-16.5.2",
      },
      { identifier: "site-contact-form", profile: "site", relativeRoot: "fixtures/generated/site-contact-form-0.13.0-next-16.5.2" },
      { identifier: "app-jobs", profile: "app", relativeRoot: "fixtures/generated/app-jobs-recovery-composition-0.3.0-next-16.5.2" },
      { identifier: "app-persistence-jobs-email", profile: "app", relativeRoot: "fixtures/generated/app-persistence-jobs-email-recovery-composition-0.3.0-next-16.5.2" },
    ],
  );

  for (const contract of generatedFixtureContracts) {
    assert.equal(
      contract.expectedRecipeVersion,
      contract.profile === "app" ? "0.3.0" : contract.profile === "site" ? "0.13.0" : "0.12.0",
    );
    assert.equal(contract.expectedStandardsVersion, ["app-persistence", "app-persistence-email", "app-persistence-jobs-email"].includes(contract.identifier) ? "0.12.0" : "0.11.0");
    assert.equal(contract.expectedObservabilityVersion, "0.4.0");
    assert.equal(contract.expectedContentFilesVersion, "0.4.0");
    const deploymentVersions = {
      "app-persistence-jobs-email": "0.18.1",
      "app-jobs": "0.17.1",
      "app-persistence": "0.14.1",
      "app-persistence-email": "0.14.1",
    };
    assert.equal(contract.expectedDeploymentCloudflareVersion, deploymentVersions[contract.identifier] ?? "0.13.1");
    assert.equal(
      contract.expectedSiteRoutingVersion,
      contract.profile === "portfolio" ? null : "0.5.0",
    );
    assert.equal(
      contract.expectedBookingCalendlyVersion,
      ["portfolio-calendly", "site-public-integrations", "app-all-optional-integrations"].includes(contract.identifier) ? "0.2.0" : null,
    );
    assert.equal(
      contract.expectedMultilingualVersion,
      contract.identifier === "site-multilingual" ||
        contract.identifier === "site-public-integrations" ||
        contract.identifier === "app-all-optional-integrations"
        ? "0.1.1"
        : null,
    );
    assert.equal(
      contract.expectedAnalyticsVersion,
      ["site-public-integrations", "app-all-optional-integrations"].includes(contract.identifier) ? "0.2.0" : null,
    );
    const surfaces = {
      portfolio: 137, "portfolio-calendly": 146, site: 153, "site-multilingual": 170,
      "site-public-integrations": 212, app: 174, "app-all-optional-integrations": 217,
      "app-persistence": 195, "portfolio-email": 167, "app-persistence-email": 204,
      "site-contact-form": 169, "app-jobs": 187, "app-persistence-jobs-email": 217,
    };
    assert.equal(contract.expectedSurfaces, surfaces[contract.identifier]);
    assert.equal(contract.visualRegression, ["portfolio", "portfolio-calendly", "site", "app"].includes(contract.identifier));
    const snapshot = await inspectGeneratedFixture(
      resolve(repositoryRoot, contract.relativeRoot),
      contract.identifier,
    );
    assert.equal(snapshot.length, contract.expectedFiles.length);
    assert.deepEqual(
      snapshot.map(({ path }) => path),
      contract.expectedFiles,
    );
  }

  const basePortfolio = generatedFixtureContracts.find(
    ({ identifier }) => identifier === "portfolio",
  );
  const calendlyPortfolio = generatedFixtureContracts.find(
    ({ identifier }) => identifier === "portfolio-calendly",
  );
  const site = generatedFixtureContracts.find(
    ({ identifier }) => identifier === "site",
  );
  const multilingualSite = generatedFixtureContracts.find(
    ({ identifier }) => identifier === "site-multilingual",
  );
  const analyticsSite = generatedFixtureContracts.find(
    ({ identifier }) => identifier === "site-public-integrations",
  );
  assert.equal(basePortfolio.expectedFiles.length, 83);
  assert.equal(site.expectedFiles.length, 99);
  assert.equal(multilingualSite.expectedFiles.length, 116);
  assert.equal(analyticsSite.expectedFiles.length, 158);
  assert.equal(
    calendlyPortfolio.expectedFiles.length,
    basePortfolio.expectedFiles.length - 1 + 10,
    "ten booking sources replace one common home destination and add nine distinct paths",
  );
  assert.deepEqual(calendlyPortfolio.createArguments, [
    "--profile",
    "portfolio",
    "--name",
    "acme-portfolio-calendly",
    "--display-name",
    "Acme Portfolio Calendly",
    "--booking-calendly",
    "--calendly-mode",
    "popup",
  ]);
  assert.deepEqual(calendlyPortfolio.expectedCapabilitySettings, {
    "booking-calendly": {
      mode: "popup",
    },
  });
  assert.deepEqual(calendlyPortfolio.expectedCapabilities, [
    "standards",
    "content-files",
    "section-composition",
    "deployment-cloudflare",
    "observability",
    "booking-calendly",
  ]);
  assert.deepEqual(multilingualSite.createArguments, [
    "--profile",
    "site",
    "--name",
    "acme-site-multilingual",
    "--display-name",
    "Acme Site Multilingual",
    "--multilingual",
  ]);
  assert.deepEqual(multilingualSite.expectedCapabilitySettings, {});
  assert.deepEqual(multilingualSite.expectedCapabilities, [
    "standards",
    "content-files",
    "section-composition",
    "deployment-cloudflare",
    "observability",
    "site-routing",
    "multilingual",
  ]);
  assert.deepEqual(analyticsSite.createArguments, [
    "--profile", "site", "--name", "acme-site-public-integrations", "--display-name", "Acme Site Public Integrations",
    "--booking-calendly", "--calendly-mode", "popup", "--multilingual", "--contact-form-web3forms",
    "--cloudflare-web-analytics", "--google-analytics-4", "--microsoft-clarity",
    "--microsoft-clarity-audience", "not-directed-to-minors", "--google-search-console", "--looker-studio",
  ]);
  assert.equal(
    analyticsSite.expectedCapabilitySettings.analytics.consent.policy,
    "explicit-opt-in",
  );
  assert.deepEqual(analyticsSite.expectedCapabilities, [
    "standards",
    "content-files",
    "section-composition",
    "deployment-cloudflare",
    "observability",
    "site-routing",
    "contact-form-web3forms",
    "analytics",
    "booking-calendly",
    "multilingual",
  ]);
  assert.deepEqual(
    multilingualSite.expectedFiles.filter(
      (path) => !site.expectedFiles.includes(path),
    ),
    [
      "apps/web/app/[locale]/[[...segments]]/page.tsx",
      "apps/web/app/[locale]/layout.tsx",
      "apps/web/app/[locale]/not-found.tsx",
      "apps/web/content/en-CA/localized-content.yaml",
      "apps/web/content/fr-CA/localized-content.yaml",
      "apps/web/middleware.ts",
      "apps/web/src/i18n/locale.ts",
      "apps/web/src/i18n/localized-content.ts",
      "apps/web/src/i18n/localized-profile.ts",
      "apps/web/src/i18n/read-localized-content.ts",
      "apps/web/src/integrations/booking/localized-booking.tsx",
      "apps/web/src/presentation/localized-page.tsx",
      "apps/web/tests/component/multilingual-page.test.tsx",
      "apps/web/tests/e2e/multilingual-routing.spec.ts",
      "apps/web/tests/unit/locale.test.ts",
      "apps/web/tests/unit/localized-content.test.ts",
      "docs/multilingual.md",
    ],
  );
  assert.deepEqual(
    analyticsSite.expectedFiles.filter(path => !multilingualSite.expectedFiles.includes(path)),
    [
      "apps/web/content/en-CA/analytics.yaml",
      "apps/web/content/en-CA/booking-calendly.yaml",
      "apps/web/content/en-CA/contact-form-web3forms.yaml",
      "apps/web/content/fr-CA/analytics.yaml",
      "apps/web/content/fr-CA/booking-calendly.yaml",
      "apps/web/content/fr-CA/contact-form-web3forms.yaml",
      "apps/web/src/integrations/analytics/analytics-configuration.ts",
      "apps/web/src/integrations/analytics/analytics-consent-state.ts",
      "apps/web/src/integrations/analytics/analytics-consent.tsx",
      "apps/web/src/integrations/analytics/analytics-content-source.d.ts",
      "apps/web/src/integrations/analytics/analytics-content.ts",
      "apps/web/src/integrations/analytics/analytics-provider-contract.ts",
      "apps/web/src/integrations/analytics/analytics-runtime.ts",
      "apps/web/src/integrations/analytics/analytics-settings.ts",
      "apps/web/src/integrations/booking-calendly/booking-content.ts",
      "apps/web/src/integrations/booking-calendly/booking-settings.ts",
      "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
      "apps/web/src/integrations/contact-form-web3forms/contact-content-source.d.ts",
      "apps/web/src/integrations/contact-form-web3forms/contact-content.ts",
      "apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx",
      "apps/web/src/integrations/contact-form-web3forms/contact-form.tsx",
      "apps/web/src/integrations/contact-form-web3forms/contact-settings.ts",
      "apps/web/src/integrations/contact-form-web3forms/hcaptcha.tsx",
      "apps/web/src/integrations/contact-form-web3forms/submit-contact.ts",
      "apps/web/src/integrations/contact-form-web3forms/web3forms-contact.tsx",
      "apps/web/tests/component/analytics-consent.test.tsx",
      "apps/web/tests/component/booking-availability.test.tsx",
      "apps/web/tests/component/contact-availability.test.tsx",
      "apps/web/tests/component/web3forms-contact.test.tsx",
      "apps/web/tests/e2e/analytics-consent.spec.ts",
      "apps/web/tests/e2e/calendly-booking.spec.ts",
      "apps/web/tests/e2e/web3forms-contact.spec.ts",
      "apps/web/tests/unit/analytics-configuration.test.ts",
      "apps/web/tests/unit/analytics-consent-state.test.ts",
      "apps/web/tests/unit/analytics-provider-contract.test.ts",
      "apps/web/tests/unit/analytics-runtime.test.ts",
      "apps/web/tests/unit/booking-configuration.test.ts",
      "apps/web/tests/unit/contact-configuration.test.ts",
      "apps/web/tests/unit/web3forms-contact.test.ts",
      "docs/analytics.md",
      "docs/booking-calendly.md",
      "docs/contact-form-web3forms.md"
    ],
  );
  assert.deepEqual(
    calendlyPortfolio.expectedFiles.filter(path => !basePortfolio.expectedFiles.includes(path)),
    [
      "apps/web/content/en-CA/booking-calendly.yaml",
      "apps/web/content/fr-CA/booking-calendly.yaml",
      "apps/web/src/integrations/booking-calendly/booking-content.ts",
      "apps/web/src/integrations/booking-calendly/booking-settings.ts",
      "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
      "apps/web/tests/component/booking-availability.test.tsx",
      "apps/web/tests/e2e/calendly-booking.spec.ts",
      "apps/web/tests/unit/booking-configuration.test.ts",
      "docs/booking-calendly.md"
    ],
  );
});

test("generated fixture text and visual baseline attributes are explicit", async () => {
  const controlDirectory = "tests/generated-fixtures/fixtures/installed-ancestor-controls";
  const controls = (await readdir(resolve(repositoryRoot, controlDirectory))).sort();
  assert.equal(controls.filter(name => name.endsWith("-state.json")).length, 16);
  assert.deepEqual(controls.filter(name => name.endsWith("-package.json")),
    generatedFixtureContracts.map(({ identifier }) => identifier + "-package.json").sort());
  const fixturePaths = [
    ...generatedFixtureContracts.map(({ relativeRoot }) => `${relativeRoot}/package.json`),
    ...controls.map(name => controlDirectory + "/" + name),
  ];
  const { stdout: textAttributes } = await execFileAsync(
    "git",
    [
      ...repositoryGitArguments,
      "check-attr",
      "text",
      "eol",
      "--",
      ...fixturePaths,
    ],
    { cwd: repositoryRoot, encoding: "utf8" },
  );

  assert.deepEqual(textAttributes.trimEnd().split("\n"), fixturePaths.flatMap(path => [
    `${path}: text: set`, `${path}: eol: lf`,
  ]));

  const baselineDirectory =
    "apps/web/tests/visual/home-visual.spec.ts-snapshots";
  const baselineNames = [
    "home-desktop-chromium-linux.png",
    "home-mobile-chromium-linux.png",
  ];
  const baselineRoots = [
    "packages/builder-core/templates/portfolio",
    "packages/builder-core/templates/site",
    ...generatedFixtureContracts.map(({ relativeRoot }) => relativeRoot),
  ];
  const baselinePaths = baselineRoots.flatMap((root) =>
    baselineNames.map((name) => `${root}/${baselineDirectory}/${name}`),
  );
  const { stdout: binaryAttributes } = await execFileAsync(
    "git",
    [
      ...repositoryGitArguments,
      "check-attr",
      "text",
      "binary",
      "--",
      ...baselinePaths,
    ],
    { cwd: repositoryRoot, encoding: "utf8" },
  );

  assert.equal(baselinePaths.length, 30);
  assert.deepEqual(
    binaryAttributes.trimEnd().split("\n"),
    baselinePaths.flatMap((path) => [
      `${path}: text: unset`,
      `${path}: binary: set`,
    ]),
  );
});

test("fixture inspection rejects artifacts, local sources, altered integrity, and links", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-fixture-policy-"));

  try {
    const artifactRoot = await copyFixture(owner, "portfolio", "artifact");
    await writeFile(join(artifactRoot, ".env"), "PRIVATE_VALUE=secret\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    await expectFixtureError(
      () =>
        inspectGeneratedFixture(artifactRoot, "portfolio"),
      "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT",
    );

    const localSourceRoot = await copyFixture(owner, "portfolio", "local-source");
    const webManifestPath = join(localSourceRoot, "apps/web/package.json");
    const webManifest = JSON.parse(await readFile(webManifestPath, "utf8"));
    webManifest.dependencies["@egeria-systems/observability"] =
      "file:../../../../private-package";
    await writeFile(webManifestPath, `${JSON.stringify(webManifest, null, 2)}\n`);
    await expectFixtureError(
      () =>
        inspectGeneratedFixture(localSourceRoot, "portfolio"),
      "GENERATED_FIXTURE_LOCAL_DEPENDENCY",
    );

    const integrityRoot = await copyFixture(owner, "portfolio", "integrity");
    const lockfilePath = join(integrityRoot, "pnpm-lock.yaml");
    const lockfile = await readFile(lockfilePath, "utf8");
    const alteredLockfile = lockfile.replace(
      "sha512-wdurVmN8WunwqqagFKhBYWBTU2HNEy4hYCsSKXRNkxGMqrUorn75hkgRFeHKszb6uI04s92LHKBpdYFDNGdahA==",
      "sha512-invalid",
    );
    assert.notEqual(alteredLockfile, lockfile);
    await writeFile(lockfilePath, alteredLockfile);
    await expectFixtureError(
      () =>
        inspectGeneratedFixture(integrityRoot, "portfolio"),
      "FIXTURE_LOCKFILE_INVALID",
    );

    const linkedRoot = await copyFixture(owner, "portfolio", "linked");
    await rm(join(linkedRoot, "README.md"));
    await symlink("package.json", join(linkedRoot, "README.md"));
    await expectFixtureError(
      () =>
        inspectGeneratedFixture(linkedRoot, "portfolio"),
      "FIXTURE_PATH_INVALID",
    );
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("fixture inspection rejects unapproved dependency and execution policy", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-fixture-policy-"));

  try {
    const workspaceOverrideRoot = await copyFixture(
      owner,
      "portfolio",
      "workspace-override",
    );
    const workspacePath = join(workspaceOverrideRoot, "pnpm-workspace.yaml");
    const workspace = await readFile(workspacePath, "utf8");
    const unapprovedWorkspace = workspace.replace(
      '  "miniflare>undici": 7.30.4',
      '  "miniflare>undici": 7.30.4\n  next: 16.3.1',
    );
    assert.notEqual(unapprovedWorkspace, workspace);
    await writeFile(workspacePath, unapprovedWorkspace);
    await expectFixtureError(
      () => inspectGeneratedFixture(workspaceOverrideRoot, "portfolio"),
      "FIXTURE_WORKSPACE_POLICY_INVALID",
    );


    for (const [name, replacement] of [
      ["missing-glob-override", ""],
      ["stale-glob-override", '  "@opennextjs/cloudflare@1.20.20>glob": "14.0.3"\n'],
      ["stale-minifier-override", '  "@node-minify/core@9.0.2>glob": "14.0.6"\n  "@opennextjs/cloudflare@1.20.20>glob": "15.0.5"\n'],
    ]) {
      const root = await copyFixture(owner, "portfolio", name);
      const policyPath = join(root, "pnpm-workspace.yaml");
      const policy = await readFile(policyPath, "utf8");
      const changed = policy.replace('  "@opennextjs/cloudflare@1.20.20>glob": "15.0.5"\n', replacement);
      assert.notEqual(changed, policy);
      await writeFile(policyPath, changed);
      await expectFixtureError(() => inspectGeneratedFixture(root, "portfolio"), "FIXTURE_WORKSPACE_POLICY_INVALID");
      assert.equal(await readFile(policyPath, "utf8"), changed);
    }

    const lockfileOverrideRoot = await copyFixture(
      owner,
      "portfolio",
      "lockfile-override",
    );
    const lockfilePath = join(lockfileOverrideRoot, "pnpm-lock.yaml");
    const lockfile = await readFile(lockfilePath, "utf8");
    const unapprovedLockfile = lockfile.replace(
      "  miniflare>undici: 7.30.4",
      "  miniflare>undici: 7.29.0",
    );
    assert.notEqual(unapprovedLockfile, lockfile);
    await writeFile(lockfilePath, unapprovedLockfile);
    await expectFixtureError(
      () => inspectGeneratedFixture(lockfileOverrideRoot, "portfolio"),
      "FIXTURE_LOCKFILE_INVALID",
    );

    const lifecycleRoot = await copyFixture(owner, "portfolio", "lifecycle");
    const rootManifestPath = join(lifecycleRoot, "package.json");
    const rootManifest = JSON.parse(await readFile(rootManifestPath, "utf8"));
    rootManifest.scripts.preinstall = "node unapproved-install-hook.mjs";
    await writeFile(
      rootManifestPath,
      `${JSON.stringify(rootManifest, null, 2)}\n`,
    );
    await expectFixtureError(
      () => inspectGeneratedFixture(lifecycleRoot, "portfolio"),
      "FIXTURE_MANIFEST_INVALID",
    );

    const remoteSourceRoot = await copyFixture(
      owner,
      "portfolio",
      "remote-source",
    );
    const webManifestPath = join(remoteSourceRoot, "apps/web/package.json");
    const webManifest = JSON.parse(await readFile(webManifestPath, "utf8"));
    webManifest.dependencies.next = "https://example.invalid/next.tgz";
    await writeFile(webManifestPath, `${JSON.stringify(webManifest, null, 2)}\n`);
    await expectFixtureError(
      () => inspectGeneratedFixture(remoteSourceRoot, "portfolio"),
      "FIXTURE_MANIFEST_INVALID",
    );

    const tarballRoot = await copyFixture(owner, "portfolio", "tarball");
    const tarballLockfilePath = join(tarballRoot, "pnpm-lock.yaml");
    const tarballLockfile = await readFile(tarballLockfilePath, "utf8");
    const tarballOverride = tarballLockfile.replace(
      /    resolution: \{\s*integrity:/u,
      "    resolution: {tarball: https://example.invalid/package.tgz, integrity:",
    );
    assert.notEqual(tarballOverride, tarballLockfile);
    await writeFile(tarballLockfilePath, tarballOverride);
    await expectFixtureError(
      () => inspectGeneratedFixture(tarballRoot, "portfolio"),
      "FIXTURE_LOCKFILE_INVALID",
    );

    for (const [index, locator] of [
      "file:../../private-package", "link:../../private-package", "workspace:*",
      "git+https://example.invalid/unapproved.git", "git://example.invalid/unapproved.git",
      "github:unapproved/package", "https://example.invalid/package.tgz", "http://example.invalid/package.tgz",
    ].entries()) {
      const snapshotLocatorRoot = await copyFixture(owner, "portfolio", `snapshot-locator-${index}`);
      const snapshotLockfilePath = join(snapshotLocatorRoot, "pnpm-lock.yaml");
      const snapshotLockfile = await readFile(snapshotLockfilePath, "utf8");
      const alteredSnapshotLockfile = snapshotLockfile.replace("      tslib: 2.8.1", `      tslib: ${locator}`);
      assert.notEqual(alteredSnapshotLockfile, snapshotLockfile);
      await writeFile(snapshotLockfilePath, alteredSnapshotLockfile);
      await expectFixtureError(
        () => inspectGeneratedFixture(snapshotLocatorRoot, "portfolio"),
        "FIXTURE_LOCKFILE_INVALID",
      );
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("single-root verification runs the exact fixed checks against caller output", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-single-root-"));
  const sourceRoot = await copyFixture(
    ownerParent,
    "portfolio-calendly",
    "source",
  );
  const sourceBefore = await inspectGeneratedFixture(
    sourceRoot,
    "portfolio-calendly",
  );
  const commands = [];
  let ownedPath;

  try {
    const result = await verifyGeneratedProjectForTesting(
      sourceRoot,
      "portfolio-calendly",
      {
        async createOwner() {
          const identity = await createKnownOwner(ownerParent);
          ownedPath = identity.path;
          return identity;
        },
        async runCommand(input) {
          commands.push(input);
          return successfulCommand(input);
        },
      },
    );

    assert.deepEqual(result, {
      ok: true,
      fixtures: ["portfolio-calendly"],
      workerIntegration: { executed: [], skipped: ["portfolio-calendly"] },
      bindingIntegration: { executed: [], skipped: ["portfolio-calendly"] },
      appBuildEvidence: [],
      profiles: ["portfolio"],
      checks: [
        "pnpm-version",
        "frozen-install",
        "peer-dependencies",
        "dependency-audit",
        "registry-signatures",
        "lint",
        "cloudflare-types",
        "typecheck",
        "unit-tests",
        "component-tests",
        "deployment-contracts",
        "transport-contracts",
        "application-environment",
        "next-build",
        "opennext-build",
        "prepared-artifact",
        "browser-install",
        "browser-development",
        "browser-preview",
      ],
    });
    assert.equal(commands.length, 22);
    assert.equal(commands.every(({ cwd }) => cwd.startsWith(`${ownedPath}/`)), true);
    assert.equal(await pathExists(ownedPath), false);
    assert.deepEqual(
      await inspectGeneratedFixture(sourceRoot, "portfolio-calendly"),
      sourceBefore,
    );

    await expectFixtureError(
      () =>
        verifyGeneratedProjectForTesting(sourceRoot, "unknown-capability", {
          async createOwner() {
            throw new Error("owner must not be created");
          },
          async runCommand() {
            throw new Error("command must not run");
          },
        }),
      "FIXTURE_IDENTIFIER_INVALID",
    );
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("multilingual browser verification injects its error-boundary proof only into the isolated copy", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-multilingual-error-proof-"));
  const sourceRoot = await copyFixture(
    ownerParent,
    "site-multilingual",
    "source",
  );
  const sourceBefore = await inspectGeneratedFixture(
    sourceRoot,
    "site-multilingual",
  );
  const routePath = join(
    "apps/web/app/[locale]/error-boundary-proof/page.tsx",
  );
  const specificationPath = join(
    "apps/web/tests/e2e/multilingual-error-boundary.spec.ts",
  );
  let inspectedCopy = false;
  let ownedPath;

  try {
    assert.equal(await pathExists(join(sourceRoot, routePath)), false);
    assert.equal(await pathExists(join(sourceRoot, specificationPath)), false);
    assert.equal(await pathExists(join(sourceRoot, "apps/web/tests/e2e/multilingual-global-error.spec.ts")), false);

    const result = await verifyGeneratedProjectForTesting(
      sourceRoot,
      "site-multilingual",
      {
        async createOwner() {
          const identity = await createKnownOwner(ownerParent);
          ownedPath = identity.path;
          return identity;
        },
        async runCommand(input) {
          if (!inspectedCopy) {
            inspectedCopy = true;
            const routeSource = await readFile(
              join(input.cwd, routePath),
              "utf8",
            );
            assert.match(routeSource, /throw new Error/u);
            assert.match(routeSource, /sessionStorage/u);
            assert.match(routeSource, /data-testid="verifier-recovery"/u);
            assert.match(
              await readFile(join(input.cwd, specificationPath), "utf8"),
              /toHaveAttribute\("lang", "fr-CA"\)[\s\S]+main\[aria-labelledby="error-fallback-heading"\][\s\S]+fallback\.getByRole\("heading", \{ level: 1 \}\)[\s\S]+fallback\.getByRole\("button"\)[\s\S]+sessionStorage[\s\S]+retry\.click\(\)[\s\S]+getByTestId\("verifier-recovery"\)/u,
            );
          }
          return successfulCommand(input);
        },
      },
    );

    assert.equal(result.ok, true);
    assert.equal(inspectedCopy, true);
    assert.equal(await pathExists(ownedPath), false);
    assert.deepEqual(
      await inspectGeneratedFixture(sourceRoot, "site-multilingual"),
      sourceBefore,
    );
    assert.equal(await pathExists(join(sourceRoot, routePath)), false);
    assert.equal(await pathExists(join(sourceRoot, specificationPath)), false);
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("current multilingual preview prepares the real root-layout fault only in its owned copy", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-global-error-proof-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  await withCurrentGeneratedFixture("site-multilingual", async root => {
    const layout = "apps/web/app/layout.tsx";
    const boundary = "apps/web/app/global-error.tsx";
    const spec = "apps/web/tests/e2e/multilingual-global-error.spec.ts";
    const before = await Promise.all([layout, boundary].map(path => readFile(join(root, path))));
    let inspected = false;
    const result = await verifyGeneratedProjectForTesting(root, "site-multilingual", {
      createOwner: () => createKnownOwner(parent),
      async runCommand(input) {
        if (!inspected) {
          inspected = true;
          assert.match(await readFile(join(input.cwd, layout), "utf8"), /egeria-verifier-root-error=fail/u);
          assert.match(await readFile(join(input.cwd, boundary), "utf8"), /data-testid="verifier-global-error"/u);
          assert.match(await readFile(join(input.cwd, spec), "utf8"), /\/fr-CA\/about[\s\S]+\/de-DE\/about[\s\S]+retry\.click\(\)/u);
        }
        return successfulCommand(input);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(inspected, true);
    assert.equal(await pathExists(join(root, spec)), false);
    assert.deepEqual(await Promise.all([layout, boundary].map(path => readFile(join(root, path)))), before);
  });
});

test("visual verification accepts only the exact opt-in argument", () => {
  assert.deepEqual(parseVerificationArguments([]), { includeVisual: false });
  assert.deepEqual(parseVerificationArguments(["--visual"]), {
    includeVisual: true,
  });
  for (const arguments_ of [
    ["--unknown"],
    ["--visual", "--visual"],
    ["--visual=true"],
  ]) {
    assert.throws(() => parseVerificationArguments(arguments_), {
      name: "GeneratedFixtureVerificationError",
      code: "VERIFICATION_ARGUMENT_INVALID",
    });
  }
});

test("fixed verification accepts a known starting fixture with either visual mode", () => {
  const selector = "--from-fixture=app-persistence";
  assert.deepEqual(parseVerificationArguments([selector]), {
    includeVisual: false,
    fromFixture: "app-persistence",
  });
  for (const flags of [[selector, "--visual"], ["--visual", selector]]) {
    assert.deepEqual(parseVerificationArguments(flags), { includeVisual: true, fromFixture: "app-persistence" });
  }
  for (const flags of [
    ["--from-fixture="], ["--from-fixture=../app"], ["--from-fixture=APP"],
    ["--from-fixture=app-calendly"], ["--from-fixture", "app"], [selector, selector],
    [selector, "--from-fixture=site"], ["--visual", selector, "--visual"],
  ]) {
    assert.throws(() => parseVerificationArguments(flags), { code: "VERIFICATION_ARGUMENT_INVALID" });
  }
});


test("fixed verification accepts only bounded disjoint fixture shards", async () => {
  const options = parseVerificationArguments(["--visual", "--shard=2/4"]);
  assert.deepEqual(options, { includeVisual: true, shard: "2/4" });
  const { generatedFixtureShardIdentifiers } = await import("../../scripts/verify-generated-skeletons.mjs");
  const shards = [1, 2, 3, 4].map(index => generatedFixtureShardIdentifiers(`${index}/4`));
  assert.deepEqual(shards, [
    ["portfolio", "site-public-integrations", "portfolio-email", "app-persistence-jobs-email"],
    ["portfolio-calendly", "app", "app-persistence-email"],
    ["site", "app-all-optional-integrations", "site-contact-form"],
    ["site-multilingual", "app-persistence", "app-jobs"],
  ]);
  const identifiers = generatedFixtureContracts.map(({ identifier }) => identifier);
  assert.deepEqual(generatedFixtureShardIdentifiers(), identifiers);
  assert.deepEqual(shards.flat().toSorted(), identifiers.toSorted());
  for (const flags of [
    ["--shard=0/4"], ["--shard=1/0"], ["--shard=5/4"], ["--shard=1/14"],
    ["--shard=01/4"], ["--shard=1/04"], ["--shard=1/4\n"], ["--shard=1/9007199254740993"],
    ["--shard", "1/4"], ["--shard="], ["--shard=1/4", "--shard=2/4"],
    ["--from-fixture=site", "--shard=2/4"], ["--shard=2/4", "--from-fixture=site"],
  ]) {
    assert.throws(() => parseVerificationArguments(flags), { code: "VERIFICATION_ARGUMENT_INVALID" });
  }
  assert.throws(() => generatedFixtureShardIdentifiers("0/4"), { code: "VERIFICATION_OPTION_INVALID" });
});

test("fixed verification runs and reports only its admitted shard", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixture-shard-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const audited = [];
  const visual = [];
  const installed = new Set();
  const calls = [];
  const result = await verifySkeletons({
    createOwner: () => createKnownOwner(parent),
    runAudit: async input => {
      calls.push(input);
      audited.push(basename(input.cwd));
      return { status: "passed", rawExitCode: 0, thresholdExitCode: 0 };
    },
    runCommand: async input => {
      calls.push(input);
      const fixture = basename(input.cwd);
      if (input.arguments.includes("--frozen-lockfile")) installed.add(fixture);
      if (input.arguments.includes("test:visual")) visual.push(fixture);
      return successfulCommand(input);
    },
  }, { includeVisual: true, shard: "2/4" });
  const expected = ["portfolio-calendly", "app", "app-persistence-email"];
  const roots = expected.map(identifier => `${identifier}-project`);
  assert.deepEqual(result.fixtures, expected);
  assertFixedTimingTrace(result, calls);
  assert.deepEqual([...installed], roots);
  assert.deepEqual(audited, roots);
  assert.deepEqual(result.auditDispositions.map(({ fixture }) => fixture), expected);
  assert.deepEqual(visual, ["portfolio-calendly-project", "app-project"]);
});

test("fixed verification checks nonselected roots before and after shard execution", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixture-shard-source-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  for (const when of ["before", "during"]) {
    await context.test(when, async () => {
      const inputs = join(parent, when);
      await copyFixedFixtureRepository(inputs);
      const excludedReadme = join(inputs, fixtureRoot("portfolio"), "README.md");
      const changeExcludedSource = () => writeFile(excludedReadme, "Changed outside the selected shard.\n");
      if (when === "before") await changeExcludedSource();
      let owner;
      let executed = false;
      await expectFixtureError(() => verifySkeletons({
        async createOwner() {
          await changeExcludedSource();
          owner = await createKnownOwner(parent);
          return owner;
        },
        async runCommand(input) {
          executed = true;
          return successfulCommand(input);
        },
        runAudit: async () => ({ status: "passed", rawExitCode: 0, thresholdExitCode: 0 }),
      }, { includeVisual: false, shard: "13/13" }, inputs),
      when === "before" ? "FIXTURE_CONTENT_INVALID" : "FIXTURE_SOURCE_CHANGED");
      assert.equal(executed, when === "during");
      if (owner) assert.equal(await pathExists(owner.path), false);
    });
  }
});

test("fixed verification audits and reports only the selected fixture suffix", async t => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixture-suffix-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  for (const [fromFixture, expectedVisuals] of [["app", ["app-project"]], [generatedFixtureContracts.at(-1).identifier, []]]) {
    const expected = generatedFixtureContracts.slice(generatedFixtureContracts.findIndex(contract => contract.identifier === fromFixture));
    const audits = [];
    const visuals = [];
    const result = await verifySkeletons({
      createOwner: () => createKnownOwner(parent),
      runAudit: async input => {
        audits.push(basename(input.cwd));
        assert.deepEqual(input.arguments, ["audit", "--audit-level", "info", "--json"]);
        return { status: "passed", rawExitCode: 1, thresholdExitCode: 0 };
      },
      runCommand: async input => {
        if (input.arguments.includes("test:visual")) visuals.push(basename(input.cwd));
        return successfulCommand(input);
      },
    }, { includeVisual: true, fromFixture });
    assert.deepEqual(result.fixtures, expected.map(contract => contract.identifier));
    assert.deepEqual(result.auditDispositions.map(receipt => receipt.fixture), result.fixtures);
    assert.deepEqual(audits, result.fixtures.map(identifier => `${identifier}-project`));
    assert.deepEqual(result.profiles, [...new Set(expected.map(contract => contract.profile))]);
    assert.deepEqual(visuals, expectedVisuals);
    assert.equal(result.checks.includes("visual-regression"), expectedVisuals.length > 0);
  }
});

test("fixed verification detects changed skipped-prefix sources on every exit", async context => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-fixture-prefix-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const identifier = generatedFixtureContracts.at(-1).identifier;
  for (const ending of ["success", "command-error", "setup-error"]) {
    await context.test(ending, async () => {
      const inputs = join(parent, ending);
      await copyFixedFixtureRepository(inputs);
      const prefixReadme = join(inputs, fixtureRoot("portfolio"), "README.md");
      const executed = new Set();
      let owner;
      await expectFixtureError(() => verifySkeletons({
        async createOwner() {
          await writeFile(prefixReadme, "Changed after initial inspection.\n");
          if (ending === "setup-error") throw new Error("setup failed");
          owner = await createKnownOwner(parent);
          return owner;
        },
        async runCommand(input) {
          executed.add(basename(input.cwd));
          if (ending === "command-error") throw new Error("command failed");
          return successfulCommand(input);
        },
        runAudit: async () => ({ status: "passed", rawExitCode: 0, thresholdExitCode: 0 }),
      }, { includeVisual: false, fromFixture: identifier }, inputs), "FIXTURE_SOURCE_CHANGED");
      assert.deepEqual([...executed], ending === "setup-error" ? [] : [identifier + "-project"]);
      if (owner) assert.equal(await pathExists(owner.path), false);
    });
  }
});

test("visual verification runs after prepared preview behavior", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    const commands = [];
    const result = await verifyGeneratedProjectForTesting(
      sourceRoot,
      "portfolio",
      {
        async createOwner() {
          return createKnownOwner(ownerParent);
        },
        async runCommand(input) {
          commands.push(input.arguments);
          return successfulCommand(input);
        },
      },
      undefined,
      { includeVisual: true },
    );

    assert.deepEqual(result.checks, [
      "pnpm-version",
      "frozen-install",
      "peer-dependencies",
      "dependency-audit",
      "registry-signatures",
      "lint",
      "cloudflare-types",
      "typecheck",
      "unit-tests",
      "component-tests",
      "deployment-contracts",
      "transport-contracts",
      "application-environment",
      "next-build",
      "opennext-build",
      "prepared-artifact",
      "browser-install",
      "browser-development",
      "browser-preview",
      "visual-regression",
    ]);
    assert.equal(commands.length, 23);
    assert.deepEqual(commands.at(-3), [
      "--dir",
      "apps/web",
      "run",
      "test:e2e:preview",
    ]);
    assert.deepEqual(commands.at(-2), [
      "--dir",
      "apps/web",
      "run",
      "test:visual",
    ]);
  });
});

test("visual opt-in leaves the multilingual fixture outside the established matrix", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-visual-matrix-"));
  const commands = [];

  try {
    const result = await verifyGeneratedSkeletonsForTesting(
      {
        async createOwner() {
          return createKnownOwner(ownerParent);
        },
        async runCommand(input) {
          commands.push(input);
          return input.arguments.at(-1) === "test:visual" ? visualReporterOutput : successfulCommand(input);
        },
      },
      { includeVisual: true },
    );

    assert.deepEqual(result.visualComparisons?.toSorted((left, right) => left.fixture.localeCompare(right.fixture)), [
      { fixture: "app", passedCases: 2 },
      { fixture: "portfolio", passedCases: 2 },
      { fixture: "portfolio-calendly", passedCases: 2 },
      { fixture: "site", passedCases: 2 },
    ]);
    assert.deepEqual(result.fixtures, generatedFixtureContracts.map(contract => contract.identifier));
    assert.equal(result.checks.includes("visual-regression"), true);
    assert.deepEqual(
      commands
        .filter(({ arguments: arguments_ }) =>
          arguments_.includes("test:visual"),
        )
        .map(({ cwd }) => basename(cwd))
        .sort(),
      ["app-project", "portfolio-calendly-project", "portfolio-project", "site-project"],
    );
    assert.equal(
      commands.some(
        ({ arguments: arguments_, cwd }) =>
          arguments_.includes("test:visual") &&
          basename(cwd) === "site-multilingual-project",
      ),
      false,
    );
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("visual receipts omit incomplete or unrecognized Playwright output", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    const cases = {
      missing: "",
      footerOnly: "  2 passed (284ms)\n",
      partial: visualReporterOutput.replace(/^.*mobile home viewport.*\n/mu, ""),
      unknown: visualReporterOutput.replace("mobile home viewport", "unknown case"),
      duplicate: visualReporterOutput.replace("mobile home viewport", "desktop home viewport"),
      skipped: visualReporterOutput.replace("✓  2", "-  2").replace("2 passed", "1 skipped\n  1 passed"),
      flaky: visualReporterOutput.replace("mobile home viewport (1ms)", "mobile home viewport (retry #1) (1ms)")
        .replace("2 passed", "1 flaky\n  1 passed"),
      malformed: visualReporterOutput.replace("2 passed (284ms)", "2 passed (unknown)"),
      failed: visualReporterOutput.replace("✓  2", "✘  2"),
    };
    for (const [name, output] of Object.entries(cases)) {
      const result = await verifyGeneratedProjectForTesting(
        sourceRoot,
        "portfolio",
        {
          createOwner: () => createKnownOwner(ownerParent),
          runCommand: async input => input.arguments.at(-1) === "test:visual" ? output : successfulCommand(input),
        },
        undefined,
        { includeVisual: true },
      );
      assert.equal(result.ok, true, name);
      assert.equal(result.visualComparisons, undefined, name);
    }
  });
});

test("single-project visual opt-in reports only checks that actually run", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-visual-receipt-"));
  const commands = [];

  try {
    const result = await verifyGeneratedProjectForTesting(
      resolve(repositoryRoot, fixtureRoot("site-multilingual")),
      "site-multilingual",
      {
        async createOwner() {
          return createKnownOwner(ownerParent);
        },
        async runCommand(input) {
          commands.push(input.arguments);
          return successfulCommand(input);
        },
      },
      undefined,
      { includeVisual: true },
    );

    assert.equal(result.checks.includes("visual-regression"), false);
    assert.equal(
      commands.some((arguments_) => arguments_.includes("test:visual")),
      false,
    );
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("preview failures export browser artifacts before owned cleanup", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    let capturedPreviewFailure;
    let failedOwnerPath;
    const failedArtifactRoot = join(ownerParent, "exported-artifacts");
    await expectFixtureError(
      () =>
        verifyGeneratedProjectForTesting(sourceRoot, "portfolio", {
          async createOwner() {
            const owner = await createKnownOwner(ownerParent);
            failedOwnerPath = owner.path;
            return owner;
          },
          async runCommand(input) {
            if (input.arguments.at(-1) === "test:e2e:preview") {
              await mkdir(join(input.cwd, "apps/web/playwright-report"), {
                recursive: true,
              });
              await mkdir(join(input.cwd, "apps/web/test-results"), {
                recursive: true,
              });
              await writeFile(
                join(input.cwd, "apps/web/playwright-report/index.html"),
                "bounded preview report",
              );
              await writeFile(
                join(input.cwd, "apps/web/test-results/trace.zip"),
                "bounded preview trace",
              );
              throw new Error("PRIVATE_VALUE");
            }
            return successfulCommand(input);
          },
          async captureVisualArtifacts(input) {
            capturedPreviewFailure = {
              failureCode: input.failureCode,
              identifier: input.identifier,
              ownerExists: await pathExists(failedOwnerPath),
              validationRoot: input.validationRoot,
            };
            await captureVisualFailureArtifactsForTesting({
              ...input,
              artifactRoot: failedArtifactRoot,
            });
          },
        }),
      "BROWSER_PREVIEW_FAILED",
    );
    assert.deepEqual(capturedPreviewFailure, {
      failureCode: "BROWSER_PREVIEW_FAILED",
      identifier: "portfolio",
      ownerExists: true,
      validationRoot: join(failedOwnerPath, "portfolio-project"),
    });
    assert.equal(await pathExists(failedOwnerPath), false);
    const exportedDirectories = await readdir(failedArtifactRoot);
    assert.equal(exportedDirectories.length, 1);
    const exportedRoot = join(failedArtifactRoot, exportedDirectories[0]);
    assert.equal(
      await readFile(join(exportedRoot, "playwright-report/index.html"), "utf8"),
      "bounded preview report",
    );
    assert.equal(
      await readFile(join(exportedRoot, "test-results/trace.zip"), "utf8"),
      "bounded preview trace",
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(exportedRoot, "failure.json"), "utf8")),
      { code: "BROWSER_PREVIEW_FAILED", fixture: "portfolio" },
    );
  });
});

test("preview diagnostics retain process and new server evidence without raw output", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    let ownerPath;
    const artifactRoot = join(ownerParent, "diagnostics");
    const syntheticHome = ["", "Users", "PRIVATE_USER"].join("/");
    await expectFixtureError(() => verifyGeneratedProjectForTesting(sourceRoot, "portfolio", {
      async createOwner() {
        const owner = await createKnownOwner(ownerParent);
        ownerPath = owner.path;
        return owner;
      },
      async runCommand(input) {
        assert.equal(input.environment.DEBUG, input.arguments.at(-1) === "test:e2e:preview" ? "pw:webserver" : undefined);
        const logs = previewLogDirectory(input.environment.HOME);
        if (input.arguments.at(-1) === "test:e2e:dev") {
          await mkdir(logs, { recursive: true });
          await writeFile(join(logs, "wrangler-2026-09-13_12-00-00.log"), "ECONNREFUSED PRIVATE_OLD_LOG\n");
        }
        if (input.arguments.at(-1) === "test:e2e:preview") {
          await writeFile(join(logs, "wrangler-2026-09-13_12-01-00.log"), [
            "Error in ProxyController: Error inside ProxyWorker",
            "  cause: { message: 'Network connection lost.' }",
            "Authorization: Bearer PRIVATE_TOKEN",
            "Cookie: PRIVATE_COOKIE",
            "request body: PRIVATE_REQUEST response body: PRIVATE_RESPONSE",
            `    at file://${syntheticHome}/project/server.js:1:2`,
          ].join("\n"));
          return execFileAsync(process.execPath, ["-e", [
            `process.stdout.write(${JSON.stringify(`PRIVATE_STDOUT ${syntheticHome}/server C:\\PRIVATE_PATH\n`)});`,
            'process.stderr.write("net::ERR_CONNECTION_REFUSED PRIVATE_STDERR\\n");',
            'process.exitCode = 7;',
          ].join("\n")], { cwd: input.cwd, env: input.environment });
        }
        return successfulCommand(input);
      },
      captureVisualArtifacts: (input) => captureVisualFailureArtifactsForTesting({ ...input, artifactRoot }),
    }), "BROWSER_PREVIEW_FAILED");
    assert.equal(await pathExists(ownerPath), false);
    const outputs = await readdir(artifactRoot);
    assert.equal(outputs.length, 1);
    const outputRoot = join(artifactRoot, outputs[0]);
    assert.ok((await readdir(outputRoot)).includes("preview-diagnostics.json"), "safe preview diagnostics survive owner cleanup");
    const raw = await readFile(join(outputRoot, "preview-diagnostics.json"), "utf8");
    const diagnostics = JSON.parse(raw);
    assert.deepEqual(diagnostics.process, { exitCode: 7, signal: null, killed: false, outputLimitExceeded: false });
    assert.equal(diagnostics.stdout.status, "inspected");
    assert.deepEqual(diagnostics.stdout.indicators, []);
    assert.deepEqual(diagnostics.stderr.indicators, ["connection-refused"]);
    assert.deepEqual(diagnostics.wrangler, {
      status: "inspected", logsInspected: 1,
      indicators: ["proxy-worker-error", "network-connection-lost"],
    });
    assert.doesNotMatch(raw, /PRIVATE_|Authorization|Cookie|Bearer|file:\/\/|\/Users\/|C:\\/u);
    assert.equal((await lstat(join(outputRoot, "preview-diagnostics.json"))).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(join(outputRoot, "failure.json"), "utf8")), {
      code: "BROWSER_PREVIEW_FAILED", fixture: "portfolio",
    });
  });
});

async function inspectFailedPreviewDiagnostics({ prepare = async () => {}, failPreview, maximumBytes } = {}) {
  return withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    let ownerPath;
    let primaryError;
    const artifactRoot = join(ownerParent, "diagnostics");
    await assert.rejects(() => verifyGeneratedProjectForTesting(sourceRoot, "portfolio", {
      async createOwner() {
        const owner = await createKnownOwner(ownerParent);
        ownerPath = owner.path;
        return owner;
      },
      async runCommand(input) {
        if (input.arguments.at(-1) === "test:e2e:dev") await prepare(input, ownerParent);
        if (input.arguments.at(-1) === "test:e2e:preview") await failPreview(input, ownerParent);
        return successfulCommand(input);
      },
      captureVisualArtifacts: (input) => captureVisualFailureArtifactsForTesting({ ...input, artifactRoot, maximumBytes }),
    }), (error) => {
      primaryError = error;
      assert.equal(error.code, "BROWSER_PREVIEW_FAILED");
      assert.doesNotMatch(String(error), /PRIVATE_/u);
      return true;
    });
    assert.equal(await pathExists(ownerPath), false);
    const outputs = await readdir(artifactRoot);
    const raw = outputs.length === 0 ? undefined : await readFile(join(artifactRoot, outputs[0], "preview-diagnostics.json"), "utf8");
    if (raw !== undefined) assert.doesNotMatch(raw, /PRIVATE_|Authorization|Cookie|Bearer|\/Users\//u);
    return { diagnostics: raw === undefined ? undefined : JSON.parse(raw), primaryError, outputs };
  });
}

function previewLogDirectory(home) {
  const configuration = process.platform === "darwin" ? "Library/Preferences"
    : process.platform === "win32" ? "AppData/Roaming/xdg.config" : ".config";
  return join(home, configuration, ".wrangler/logs");
}


test("preview diagnostics retain only first recognized observations within each stream", async () => {
  const result = await inspectFailedPreviewDiagnostics({
    async failPreview(input) {
      assert.equal(input.environment.DEBUG, "pw:webserver");
      throw Object.assign(new Error("PRIVATE_CAUSE"), { code: 1, stdout: "PRIVATE_STDOUT",
        stderr: [
          "\u001b[35mpw:webserver\u001b[0m Process started +0ms",
          "pw:webserver WebServer available +1ms",
          "[WebServer] Error inside ProxyWorker PRIVATE_TOKEN",
          "[WebServer] EPIPE PRIVATE_PATH",
          "pw:webserver Terminating the WebServer +2ms",
          "[WebServer] Error inside ProxyWorker PRIVATE_REPEATED",
          "pw:webserver Terminated the WebServer +1ms",
          "Authorization: Bearer PRIVATE_TOKEN Cookie: PRIVATE_COOKIE",
        ].join("\n"),
      });
    },
  });
  assert.deepEqual(result.diagnostics.stderr.indicators, [
    "proxy-worker-error", "broken-pipe", "webserver-started", "webserver-ready",
    "webserver-teardown-started", "webserver-teardown-finished",
  ]);
  assert.deepEqual(result.diagnostics.stderr.firstOccurrences, [
    "webserver-started", "webserver-ready", "proxy-worker-error", "broken-pipe",
    "webserver-teardown-started", "webserver-teardown-finished",
  ]);
  assert.deepEqual(result.diagnostics.stdout.firstOccurrences, []);
  assert.equal(result.primaryError.code, "BROWSER_PREVIEW_FAILED");
});

test("preview diagnostics inspect the native Wrangler log directory", async () => {
  const result = await inspectFailedPreviewDiagnostics({
    async failPreview(input) {
      const logs = previewLogDirectory(input.environment.HOME);
      await mkdir(logs, { recursive: true });
      await writeFile(join(logs, "wrangler-preview.log"), "Network connection lost. PRIVATE_TOKEN");
      throw new Error("PRIVATE_MESSAGE");
    },
  });
  assert.deepEqual(result.diagnostics.wrangler, { status: "inspected", logsInspected: 1, indicators: ["network-connection-lost"] });
});

test("preview diagnostics inspect only appended bytes of an existing server log", async () => {
  const oldContent = "ECONNREFUSED PRIVATE_OLD_LOG\n";
  const result = await inspectFailedPreviewDiagnostics({
    async prepare(input) {
      const logs = previewLogDirectory(input.environment.HOME);
      await mkdir(logs, { recursive: true });
      await writeFile(join(logs, "wrangler-existing.log"), oldContent);
    },
    async failPreview(input) {
      await writeFile(join(previewLogDirectory(input.environment.HOME), "wrangler-existing.log"),
        `${oldContent}Network connection lost. PRIVATE_NEW_LOG\n`);
      throw Object.assign(new Error("PRIVATE_MESSAGE"), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", signal: "SIGTERM", killed: true,
        stdout: "PRIVATE_STDOUT", stderr: Buffer.from("\u001b[31m✘ [ERROR]\u001b[0m PRIVATE_STDERR"),
      });
    },
  });
  assert.deepEqual(result.diagnostics.wrangler, { status: "inspected", logsInspected: 1, indicators: ["network-connection-lost"] });
  assert.deepEqual(result.diagnostics.process, { exitCode: null, signal: "SIGTERM", killed: true, outputLimitExceeded: true });
  assert.deepEqual(result.diagnostics.stderr.indicators, ["wrangler-error"]);
});

test("preview diagnostic extraction failures preserve the original verification failure", async () => {
  const result = await inspectFailedPreviewDiagnostics({
    async failPreview() {
      throw Object.defineProperty(new Error("PRIVATE_MESSAGE"), "stdout", {
        get() { throw new Error("PRIVATE_DIAGNOSTIC_FAILURE"); },
      });
    },
  });
  assert.deepEqual(result.diagnostics, { status: "refused" });
  assert.equal(result.primaryError.artifactExportCode, undefined);
});

test("preview diagnostics refuse unsupported or oversized command output", async () => {
  for (const stdout of [{ toString() { throw new Error("PRIVATE_GETTER"); } }, "PRIVATE_".repeat(150000)]) {
    const result = await inspectFailedPreviewDiagnostics({
      async failPreview() {
        throw Object.assign(new Error("PRIVATE_MESSAGE"), { stdout, stderr: "PRIVATE_STDERR", code: "PRIVATE_CODE", signal: "PRIVATE_SIGNAL" });
      },
    });
    assert.deepEqual(result.diagnostics.stdout, { status: "refused" });
    assert.deepEqual(result.diagnostics.stderr.indicators, []);
    assert.deepEqual(result.diagnostics.wrangler, { status: "absent" });
    assert.deepEqual(result.diagnostics.process, { exitCode: null, signal: null, killed: false, outputLimitExceeded: false });
  }
});

test("preview diagnostics refuse symlinked server directories and files", async () => {
  for (const target of ["directory", "file"]) {
    const result = await inspectFailedPreviewDiagnostics({
      async failPreview(input, ownerParent) {
        const home = input.environment.HOME;
        const outside = join(ownerParent, "unrelated");
        await mkdir(outside);
        await writeFile(join(outside, "wrangler-private.log"), "Network connection lost. PRIVATE_TOKEN");
        if (target === "directory") {
          await mkdir(dirname(previewLogDirectory(home)), { recursive: true });
          await symlink(outside, previewLogDirectory(home));
        } else {
          await mkdir(previewLogDirectory(home), { recursive: true });
          await symlink(join(outside, "wrangler-private.log"), join(previewLogDirectory(home), "wrangler-linked.log"));
        }
        throw new Error("PRIVATE_MESSAGE");
      },
    });
    assert.deepEqual(result.diagnostics.wrangler, { status: "refused" });
    assert.equal(result.primaryError.artifactExportCode, undefined);
  }
});

test("preview diagnostics refuse excessive server log counts and aggregate bytes", async () => {
  for (const variant of ["count", "bytes"]) {
    const result = await inspectFailedPreviewDiagnostics({
      async failPreview(input) {
        const logs = previewLogDirectory(input.environment.HOME);
        await mkdir(logs, { recursive: true });
        const count = variant === "count" ? 33 : 2;
        for (let index = 0; index < count; index += 1) {
          await writeFile(join(logs, `wrangler-${index}.log`), variant === "bytes" ? "x".repeat(600000) : "Network connection lost. PRIVATE_TOKEN");
        }
        throw new Error("PRIVATE_MESSAGE");
      },
    });
    assert.deepEqual(result.diagnostics.wrangler, { status: "refused" });
  }
});

test("preview diagnostic bytes share the artifact cap without replacing the primary failure", async () => {
  const result = await inspectFailedPreviewDiagnostics({
    maximumBytes: 8,
    async failPreview() { throw new Error("PRIVATE_MESSAGE"); },
  });
  assert.equal(result.diagnostics, undefined);
  assert.deepEqual(result.outputs, []);
  assert.equal(result.primaryError.artifactExportCode, "VISUAL_ARTIFACT_EXPORT_FAILED");
});

test("visual failures export artifacts before owned cleanup", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    let capturedVisualFailure;
    let failedOwnerPath;
    const failedArtifactRoot = join(ownerParent, "exported-artifacts");
    await expectFixtureError(
      () =>
        verifyGeneratedProjectForTesting(
          sourceRoot,
          "portfolio",
          {
            async createOwner() {
              const owner = await createKnownOwner(ownerParent);
              failedOwnerPath = owner.path;
              return owner;
            },
            async runCommand(input) {
              if (input.arguments.at(-1) === "test:visual") {
                await mkdir(join(input.cwd, "apps/web/playwright-report"), {
                  recursive: true,
                });
                await mkdir(join(input.cwd, "apps/web/test-results"), {
                  recursive: true,
                });
                await writeFile(
                  join(input.cwd, "apps/web/playwright-report/index.html"),
                  "bounded report",
                );
                await writeFile(
                  join(input.cwd, "apps/web/test-results/actual.png"),
                  "bounded image",
                );
                throw new Error("PRIVATE_VALUE");
              }
              return successfulCommand(input);
            },
            async captureVisualArtifacts(input) {
              capturedVisualFailure = {
                identifier: input.identifier,
                ownerExists: await pathExists(failedOwnerPath),
                validationRoot: input.validationRoot,
              };
              await captureVisualFailureArtifactsForTesting({
                ...input,
                artifactRoot: failedArtifactRoot,
              });
            },
          },
          undefined,
          { includeVisual: true },
        ),
      "VISUAL_REGRESSION_FAILED",
    );
    assert.deepEqual(capturedVisualFailure, {
      identifier: "portfolio",
      ownerExists: true,
      validationRoot: join(failedOwnerPath, "portfolio-project"),
    });
    assert.equal(await pathExists(failedOwnerPath), false);
    const exportedDirectories = await readdir(failedArtifactRoot);
    assert.equal(exportedDirectories.length, 1);
    const exportedRoot = join(failedArtifactRoot, exportedDirectories[0]);
    assert.equal(
      await readFile(join(exportedRoot, "playwright-report/index.html"), "utf8"),
      "bounded report",
    );
    assert.equal(
      await readFile(join(exportedRoot, "test-results/actual.png"), "utf8"),
      "bounded image",
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(exportedRoot, "failure.json"), "utf8")),
      { code: "VISUAL_REGRESSION_FAILED", fixture: "portfolio" },
    );
  });
});

test("visual artifact export failure preserves the primary regression code", async () => {
  await withPortfolioVisualFixture(async ({ ownerParent, sourceRoot }) => {
    let failedOwnerPath;
    await assert.rejects(
      () =>
        verifyGeneratedProjectForTesting(
          sourceRoot,
          "portfolio",
          {
            async createOwner() {
              const owner = await createKnownOwner(ownerParent);
              failedOwnerPath = owner.path;
              return owner;
            },
            async runCommand(input) {
              if (input.arguments.at(-1) === "test:visual") {
                throw Object.assign(new Error("PRIVATE_VALUE"), { code: 1, stdout: visualReporterOutput });
              }
              return successfulCommand(input);
            },
            async captureVisualArtifacts() {
              throw new Error("PRIVATE_EXPORT_VALUE");
            },
          },
          undefined,
          { includeVisual: true },
        ),
      (error) => {
        assert.equal(error?.name, "GeneratedFixtureVerificationError");
        assert.equal(error?.code, "VISUAL_REGRESSION_FAILED");
        assert.equal(
          error?.artifactExportCode,
          "VISUAL_ARTIFACT_EXPORT_FAILED",
        );
        assert.doesNotMatch(String(error), /PRIVATE_/u);
        return true;
      },
    );
    assert.equal(await pathExists(failedOwnerPath), false);
  });
});

test("visual artifact export caps total bytes and restricts its root", async () => {
  const owner = await mkdtemp(join(tmpdir(), "egeria-visual-artifact-cap-"));
  const validationRoot = join(owner, "validation");
  const artifactRoot = join(owner, "artifacts");

  try {
    await mkdir(join(validationRoot, "apps/web/playwright-report"), {
      recursive: true,
    });
    await mkdir(join(validationRoot, "apps/web/test-results"), {
      recursive: true,
    });
    await writeFile(
      join(validationRoot, "apps/web/playwright-report/index.html"),
      "1234",
    );
    await writeFile(
      join(validationRoot, "apps/web/test-results/actual.png"),
      "5678",
    );
    await mkdir(artifactRoot, { mode: 0o700 });
    await chmod(artifactRoot, 0o777);

    await expectFixtureError(
      () =>
        captureVisualFailureArtifactsForTesting({
          identifier: "portfolio",
          validationRoot,
          artifactRoot,
          maximumBytes: 7,
        }),
      "VISUAL_ARTIFACT_EXPORT_FAILED",
    );

    const artifactRootStats = await lstat(artifactRoot);
    assert.equal(artifactRootStats.mode & 0o777, 0o700);
    assert.deepEqual(await readdir(artifactRoot), []);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("single-root verification accepts an explicit generated project identity", async () => {
  const ownerParent = await mkdtemp(
    join(tmpdir(), "egeria-single-root-identity-"),
  );
  const canonicalRoot = resolve(repositoryRoot, fixtureRoot("portfolio"));
  const canonicalBefore = await inspectGeneratedFixture(
    canonicalRoot,
    "portfolio",
  );
  const renamedRoot = await copyFixture(
    ownerParent,
    "portfolio",
    "renamed-source",
  );
  let ownedPath;

  try {
    for (const [relativePath, name] of [
      ["package.json", "acme-generated-project"],
      ["apps/web/package.json", "acme-generated-project-web"],
    ]) {
      const manifestPath = join(renamedRoot, relativePath);
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      await writeFile(
        manifestPath,
        `${JSON.stringify({ ...manifest, name }, null, 2)}\n`,
        "utf8",
      );
    }

    const result = await verifyGeneratedProjectForTesting(
      renamedRoot,
      "portfolio",
      {
        async createOwner() {
          const identity = await createKnownOwner(ownerParent);
          ownedPath = identity.path;
          return identity;
        },
        async runCommand(input) {
          return successfulCommand(input);
        },
      },
      "acme-generated-project",
    );

    assert.deepEqual(result.fixtures, ["portfolio"]);
    assert.deepEqual(result.profiles, ["portfolio"]);
    assert.equal(await pathExists(ownedPath), false);
    assert.deepEqual(
      await inspectGeneratedFixture(canonicalRoot, "portfolio"),
      canonicalBefore,
    );
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("live verification uses fixed copies, a minimal environment, and exact commands", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-fixture-harness-"));
  let ownedPath;
  const commands = [];
  const sourceBefore = await Promise.all(
    generatedFixtureContracts.map(({ identifier, relativeRoot }) =>
      inspectGeneratedFixture(resolve(repositoryRoot, relativeRoot), identifier),
    ),
  );

  const injectedEnvironment = {
    CLOUDFLARE_API_TOKEN: "PRIVATE_VALUE",
    NODE_OPTIONS: "--require=/private/unapproved-module.cjs",
    NPM_CONFIG_USERCONFIG: "/private/unapproved-npmrc",
    pnpm_config_verify_deps_before_run: "install",
    NPM_TOKEN: "PRIVATE_VALUE",
    PLAYWRIGHT_BROWSERS_PATH: "/private/unapproved-browsers",
    PLAYWRIGHT_DEPLOYED_URL: "https://private.invalid",
    XDG_CACHE_HOME: "/private/unapproved-cache",
  };
  const previousEnvironment = Object.fromEntries(
    Object.keys(injectedEnvironment).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, injectedEnvironment);
  try {
    const result = await verifyGeneratedSkeletonsForTesting({
      async createOwner() {
        const identity = await createKnownOwner(ownerParent);
        ownedPath = identity.path;
        return identity;
      },
      async runCommand(input) {
        commands.push(input);
        assert.equal(input.executable, "pnpm");
        assert.equal(input.environment.NPM_TOKEN, undefined);
        assert.equal(input.environment.NODE_AUTH_TOKEN, undefined);
        assert.equal(input.environment.PLAYWRIGHT_DEPLOYED_URL, undefined);
        assert.equal(input.environment.CLOUDFLARE_API_TOKEN, undefined);
        assert.equal(input.environment.NODE_OPTIONS, undefined);
        assert.equal(input.environment.CI, "true");
        assert.equal(input.environment.pnpm_config_verify_deps_before_run, "error");
        assert.equal(input.environment.NEXT_TELEMETRY_DISABLED, "1");
        assert.equal(
          input.environment.NPM_CONFIG_REGISTRY,
          "https://registry.npmjs.org/",
        );
        assert.equal(input.cwd.startsWith(`${ownedPath}/`), true);
        assert.equal(
          input.environment.PLAYWRIGHT_BROWSERS_PATH.startsWith(
            `${ownedPath}/`,
          ),
          true,
        );
        assert.equal(
          input.environment.XDG_CACHE_HOME.startsWith(`${ownedPath}/`),
          true,
        );
        const inheritedKeys = [
          "PATH",
          "SystemRoot",
          "ComSpec",
          "PATHEXT",
          "LANG",
        ].filter((key) =>
          Object.keys(process.env).some(
            (candidate) => candidate.toLowerCase() === key.toLowerCase(),
          ),
        );
        const contract = generatedFixtureContracts.find(({ identifier }) => basename(input.cwd) === `${identifier}-project`);
        const applicationKeys = ["APPLICATION_ENVIRONMENT", "NEXT_PUBLIC_SITE_URL", "BUILD_SOURCE_REVISION", "WRANGLER_SEND_METRICS"];
        if (contract.expectedContactFormVersion) applicationKeys.push("NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY", "CONTACT_TEST_EXPECTED_ACCESS_KEY");
        if (contract.expectedBookingCalendlyVersion) applicationKeys.push("NEXT_PUBLIC_CALENDLY_URL", "BOOKING_TEST_EXPECTED_URL", "BOOKING_TEST_MODE", "BOOKING_TEST_MULTILINGUAL");
        if (contract.expectedAnalyticsVersion) applicationKeys.push("NEXT_PUBLIC_ANALYTICS_ENABLED", "NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION", "ANALYTICS_TEST_BUILD_FLAG", "ANALYTICS_TEST_TARGET", "ANALYTICS_TEST_EXPECTED_SITE_ORIGIN", "ANALYTICS_TEST_EXPECTED_CLOUDFLARE_TOKEN", "ANALYTICS_TEST_EXPECTED_GA4_ID", "ANALYTICS_TEST_EXPECTED_CLARITY_ID", "ANALYTICS_TEST_EXPECTED_VERIFICATION");
        assert.equal(input.environment.APPLICATION_ENVIRONMENT, "development");
        assert.equal(input.environment.BUILD_SOURCE_REVISION, "a".repeat(40));
        assert.equal(input.environment.NEXT_PUBLIC_SITE_URL, "http://localhost:3000");
        assert.deepEqual(Object.keys(input.environment).sort(), [
          ...applicationKeys,
          ...inheritedKeys,
          ...(process.platform === "darwin" ? ["__CF_USER_TEXT_ENCODING"] : []),
          ...(input.arguments.at(-1) === "test:e2e:preview" ? ["DEBUG"] : []),
          "CI",
          "HOME",
          "NEXT_TELEMETRY_DISABLED",
          "NPM_CONFIG_REGISTRY",
          "NPM_CONFIG_USERCONFIG",
          "pnpm_config_verify_deps_before_run",
          "PLAYWRIGHT_BROWSERS_PATH",
          "TEMP",
          "TMP",
          "TMPDIR",
          "USERPROFILE",
          "XDG_CACHE_HOME",
        ].sort());
        return successfulCommand(input);
      },
    });

    const { appBuildEvidence, auditDispositions, status, timings, ...verification } = result;
    assertFixedTimingTrace({ ...result, timings }, commands);
    assert.equal(status, "completed");
    assert.deepEqual(auditDispositions.map(({ fixture }) => fixture), result.fixtures);
    assert.equal(auditDispositions.every(audit => audit.status === "passed" && audit.rawExitCode === 0), true);
    assert.deepEqual(appBuildEvidence.map(({ fixture }) => fixture), ["app", "app-all-optional-integrations", "app-persistence", "portfolio-email", "app-persistence-email", "app-jobs", "app-persistence-jobs-email"]);
    for (const build of appBuildEvidence) {
      assert.equal(build.effect.version, "4.0.0-rc.112");
      assert.equal(build.client.files.length, 1);
      assert.deepEqual(build.client.inspectedEffectMarkers, ["~effect/Effect"]);
      assert.equal(build.worker.path, "apps/web/.open-next/server-functions/default/handler.mjs");
      assert.match(build.worker.sha256, /^[a-f0-9]{64}$/u);
    }
    assert.deepEqual(verification, {
      ok: true,
      fixtures: [
        "portfolio",
        "portfolio-calendly",
        "site",
        "site-multilingual",
        "site-public-integrations",
        "app",
        "app-all-optional-integrations",
        "app-persistence",
        "portfolio-email",
        "app-persistence-email",
        "site-contact-form",
        "app-jobs",
        "app-persistence-jobs-email",
      ],
      profiles: ["portfolio", "site", "app"],
      workerIntegration: {
        executed: ["app", "app-all-optional-integrations", "app-persistence", "portfolio-email", "app-persistence-email", "app-jobs", "app-persistence-jobs-email"],
        skipped: ["portfolio", "portfolio-calendly", "site", "site-multilingual", "site-public-integrations", "site-contact-form"],
      },
      bindingIntegration: {
        executed: ["app-persistence", "app-persistence-email", "app-persistence-jobs-email"],
        skipped: ["portfolio", "portfolio-calendly", "site", "site-multilingual", "site-public-integrations", "app", "app-all-optional-integrations", "portfolio-email", "site-contact-form", "app-jobs"],
      },
      checks: [
        "pnpm-version",
        "frozen-install",
        "peer-dependencies",
        "dependency-audit",
        "registry-signatures",
        "lint",
        "cloudflare-types",
        "typecheck",
        "unit-tests",
        "component-tests",
        "deployment-contracts",
        "transport-contracts",
        "application-environment",
        "next-build",
        "opennext-build",
        "prepared-artifact",
        "browser-install",
        "browser-development",
        "browser-preview",
      ],
    });
  } finally {
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  const fixtureCommands = generatedFixtureContracts.map(({ identifier }) =>
    commands.filter(({ cwd }) => cwd === join(ownedPath, `${identifier}-project`)),
  );
  assert.deepEqual(fixtureCommands.map((entries) => entries.length), [22, 22, 22, 22, 22, 22, 22, 24, 22, 24, 22, 24, 26]);
  const firstCommands = fixtureCommands.map(
    ([command]) => command,
  );
  assert.equal(
    new Set(firstCommands.map(({ cwd }) => cwd)).size,
    generatedFixtureContracts.length,
  );
  for (const key of [
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TMP",
    "TEMP",
    "NPM_CONFIG_USERCONFIG",
    "PLAYWRIGHT_BROWSERS_PATH",
    "XDG_CACHE_HOME",
  ]) {
    assert.equal(
      new Set(firstCommands.map(({ environment }) => environment[key])).size,
      generatedFixtureContracts.length,
      `${key} must be isolated per fixture identifier`,
    );
  }
  assert.equal(
    new Set(fixtureCommands.map((entries) => entries[1].arguments.at(-1))).size,
    generatedFixtureContracts.length,
    "pnpm stores must be isolated per fixture identifier",
  );

  const argumentLists = commands.map(({ arguments: arguments_ }) => arguments_);
  const perFixture = argumentLists.slice(0, 22).map((arguments_) =>
    arguments_.map((argument) =>
      ownedPath !== undefined && argument.startsWith(ownedPath)
        ? "<owned-path>"
        : argument,
    ),
  );
  for (const [fixtureIndex, arguments_] of fixtureCommands.entries()) {
    const hasJobs = generatedFixtureContracts[fixtureIndex].expectedBackgroundJobVersion === "0.4.0";
    const jobCommands = arguments_.map(({ arguments: current }) => current)
      .filter(current => current.includes("scripts/check-job-delivery.mjs") || current.includes("--dry-run"));
    assert.deepEqual(jobCommands, hasJobs ? [
      ["--dir", "apps/web", "exec", "node", "scripts/check-job-delivery.mjs", "local"],
      ["--dir", "apps/web", "exec", "wrangler", "deploy", "--dry-run", "--outdir", ".open-next/jobs-bundle", "--metafile", ".open-next/jobs-inputs.json", "--x-provision=false", "--x-auto-create=false"],
    ] : []);
    const expected = generatedFixtureContracts[fixtureIndex].expectedApplicationPersistenceVersion === "0.2.0"
      ? [...perFixture.slice(0, 6), ["run", "typecheck"], ...perFixture.slice(6)]
      : perFixture;
    assert.deepEqual(
      arguments_.filter(({ arguments: current }) => current.at(-1) !== "test:integration:bindings" && !current.includes("scripts/check-job-delivery.mjs") && !current.includes("--dry-run")).map(({ arguments: current }) =>
        current.map((argument) =>
          ownedPath !== undefined && argument.startsWith(ownedPath)
            ? "<owned-path>"
            : argument,
        ),
      ),
      expected,
    );
  }
  assert.deepEqual(perFixture, [
    ["--version"],
    ["install", "--frozen-lockfile", "--store-dir", "<owned-path>"],
    ["peers", "check"],
    ["audit", "--audit-level", "info", "--json"],
    ["audit", "signatures"],
    ["run", "lint"],
    ["--dir", "apps/web", "run", "cf-typegen"],
    ["run", "typecheck"],
    ["run", "test:unit"],
    ["run", "test:component"],
    ["--dir", "apps/web", "run", "test:deployment-contracts"],
    ["--dir", "apps/web", "run", "check:environment"],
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
    ["--dir", "apps/web", "run", "browser:install"],
    ["--dir", "apps/web", "run", "test:transport"],
    ["--dir", "apps/web", "run", "test:e2e:dev"],
    ["--dir", "apps/web", "run", "test:e2e:preview"],
    ["--dir", "apps/web", "run", "check:prepared-artifact", "verify", "development", "a".repeat(40), "--local"],
  ]);
  assert.equal(await pathExists(ownedPath), false);

  const sourceAfter = await Promise.all(
    generatedFixtureContracts.map(({ identifier, relativeRoot }) =>
      inspectGeneratedFixture(resolve(repositoryRoot, relativeRoot), identifier),
    ),
  );
  assert.deepEqual(sourceAfter, sourceBefore);
  await rm(ownerParent, { recursive: true, force: true });
});

test("live verification reports a stable failure and still removes its owner", async () => {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-fixture-failure-"));
  let ownedPath;

  try {
    await expectFixtureError(
      () =>
        verifyGeneratedSkeletonsForTesting({
          async createOwner() {
            const identity = await createKnownOwner(ownerParent);
            ownedPath = identity.path;
            return identity;
          },
          async runCommand(input) {
            if (input.arguments.join(" ") === "audit --audit-level info --json") {
              throw new Error("PRIVATE_VALUE");
            }
            return successfulCommand(input);
          },
        }),
      "DEPENDENCY_AUDIT_FAILED",
    );
    assert.equal(await pathExists(ownedPath), false);
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
});

test("OpenNext failure envelope preserves existing codes and artifact-export fields", async () => {
  const previewFailure = Object.assign(new GeneratedFixtureVerificationError("BROWSER_PREVIEW_FAILED"), {
    artifactExportCode: "VISUAL_ARTIFACT_EXPORT_FAILED",
    previewDiagnostics: { private: "PRIVATE_PREVIEW" },
    commandDiagnostics: { private: "PRIVATE_UNRELATED" },
  });
  for (const [error, expected] of [
    [previewFailure, { ok: false, code: "BROWSER_PREVIEW_FAILED", artifactExportCode: "VISUAL_ARTIFACT_EXPORT_FAILED" }],
    [new GeneratedFixtureVerificationError("OPENNEXT_BUILD_FAILED"), { ok: false, code: "OPENNEXT_BUILD_FAILED" }],
    [Object.assign(new Error("PRIVATE_MESSAGE"), { code: "OPENNEXT_BUILD_FAILED", commandDiagnostics: { private: "PRIVATE_UNKNOWN" } }), { ok: false, code: "VERIFICATION_FAILED" }],
    [Object.assign(new Error("PRIVATE_MESSAGE"), { artifactExportCode: "VISUAL_ARTIFACT_EXPORT_FAILED" }), { ok: false, code: "VERIFICATION_FAILED", artifactExportCode: "VISUAL_ARTIFACT_EXPORT_FAILED" }],
    [null, { ok: false, code: "VERIFICATION_FAILED" }],
  ]) {
    const serialized = JSON.stringify(formatGeneratedFixtureFailure(error));
    assert.deepEqual(JSON.parse(serialized), expected);
    assert.doesNotMatch(serialized, /PRIVATE_|previewDiagnostics|commandDiagnostics|message|stack|cause/u);
  }
});

async function inspectFailedOpenNextCommand(failCommand) {
  const ownerParent = await mkdtemp(join(tmpdir(), "egeria-fixture-opennext-"));
  let ownedPath;
  let failure;

  try {
    await assert.rejects(
      () =>
        verifyGeneratedProjectForTesting(resolve(repositoryRoot, fixtureRoot("portfolio")), "portfolio", {
          async createOwner() {
            const identity = await createKnownOwner(ownerParent);
            ownedPath = identity.path;
            return identity;
          },
          async runCommand(input) {
            if (
              input.arguments.join(" ") ===
              "--dir apps/web exec opennextjs-cloudflare build --skipNextBuild"
            ) {
              assert.equal(input.timeout, 900000);
              return failCommand(input);
            }
            return successfulCommand(input);
          },
        }),
      error => {
        assert.equal(error.name, "GeneratedFixtureVerificationError");
        assert.equal(error.code, "OPENNEXT_BUILD_FAILED");
        failure = error;
        return true;
      },
    );
    assert.equal(await pathExists(ownedPath), false);
    assert.notEqual(failure.commandDiagnostics, undefined, "failed OpenNext commands must retain safe diagnostics");
    return failure;
  } finally {
    await rm(ownerParent, { recursive: true, force: true });
  }
}

test("live verification maps the prepared OpenNext transform failure without persisting child output", async () => {
  const stdout = "\u001b[32mSkipping\u001b[0m Next.js build\nGenerating bundle PRIVATE_STDOUT\n";
  const stderr = "Building Next.js app\nOpenNext build complete.\nAuthorization: Bearer PRIVATE_TOKEN\nCookie: PRIVATE_COOKIE\n/private/PRIVATE_SOURCE/server.js\n";
  const started = performance.now();
  const failure = await inspectFailedOpenNextCommand(input => execFileAsync(process.execPath, ["-e", [
    `process.stdout.write(${JSON.stringify(stdout)});`,
    `process.stderr.write(${JSON.stringify(stderr)});`,
    "process.exitCode = 7;",
  ].join("\n")], { cwd: input.cwd, env: input.environment, encoding: "utf8", timeout: 5000, maxBuffer: 1048576, shell: false, windowsHide: true }));
  const diagnostics = failure.commandDiagnostics;
  assert.deepEqual(diagnostics.process, { exitCode: 7, signal: null, killed: false, outputLimitExceeded: false });
  assert.deepEqual(diagnostics.stdout, { status: "inspected", bytes: Buffer.byteLength(stdout), indicators: ["skipped-next-build", "generating-bundle"] });
  assert.deepEqual(diagnostics.stderr, { status: "inspected", bytes: Buffer.byteLength(stderr), indicators: ["building-next-app", "opennext-complete"] });
  assert.equal(diagnostics.timing.timeoutMilliseconds, 900000);
  assert.ok(Number.isFinite(diagnostics.timing.elapsedMilliseconds));
  assert.ok(diagnostics.timing.elapsedMilliseconds >= 0);
  assert.ok(diagnostics.timing.elapsedMilliseconds <= performance.now() - started);
  assert.equal(Object.hasOwn(failure, "cause"), false);
  const envelope = formatGeneratedFixtureFailure(failure);
  assert.deepEqual(envelope, { ok: false, code: "OPENNEXT_BUILD_FAILED", commandDiagnostics: diagnostics });
  const serialized = JSON.stringify(envelope);
  assert.doesNotMatch(serialized, /PRIVATE_|Authorization|Cookie|Bearer|\/Users\/|stdout\.write|stack|cause|argv|environment|cwd/u);
});

test("OpenNext diagnostics keep output limits and killed signals distinct from proven timeouts", async () => {
  const failure = await inspectFailedOpenNextCommand(() => {
    throw Object.assign(new Error("PRIVATE_VALUE"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", signal: "SIGTERM", killed: true,
      stdout: Buffer.from("Generating bundle PRIVATE_BUFFER"), stderr: "",
    });
  });
  assert.deepEqual(failure.commandDiagnostics.process, { exitCode: null, signal: "SIGTERM", killed: true, outputLimitExceeded: true });
  assert.deepEqual(failure.commandDiagnostics.stdout, { status: "inspected", bytes: 32, indicators: ["generating-bundle"] });
  assert.deepEqual(failure.commandDiagnostics.stderr, { status: "inspected", bytes: 0, indicators: [] });
  assert.doesNotMatch(JSON.stringify(failure.commandDiagnostics), /PRIVATE_|timedOut|timed-out/u);
});

test("OpenNext diagnostics normalize unknown process fields without coercion", async t => {
  for (const [label, cause, expected] of [
    ["missing", new Error("PRIVATE_VALUE"), { exitCode: null, signal: null, killed: null, outputLimitExceeded: false }],
    ["unknown", { code: "ENOENT", signal: "PRIVATE_SIGNAL", killed: "true" }, { exitCode: null, signal: null, killed: null, outputLimitExceeded: false }],
    ["negative", { code: -1, signal: null, killed: false }, { exitCode: null, signal: null, killed: false, outputLimitExceeded: false }],
    ["too large", { code: 256, signal: "SIGTERM", killed: true }, { exitCode: null, signal: "SIGTERM", killed: true, outputLimitExceeded: false }],
    ["fractional", { code: 1.5 }, { exitCode: null, signal: null, killed: null, outputLimitExceeded: false }],
    ["upper boundary", { code: 255 }, { exitCode: 255, signal: null, killed: null, outputLimitExceeded: false }],
    ["primitive", null, { exitCode: null, signal: null, killed: null, outputLimitExceeded: false }],
  ]) {
    await t.test(label, async () => {
      const failure = await inspectFailedOpenNextCommand(() => { throw cause; });
      assert.deepEqual(failure.commandDiagnostics.process, expected);
      assert.deepEqual(failure.commandDiagnostics.stdout, { status: "absent" });
      assert.deepEqual(failure.commandDiagnostics.stderr, { status: "absent" });
    });
  }
});

test("OpenNext diagnostics enforce stream byte bounds and refuse unsupported types", async t => {
  const bounded = "界".repeat(349525) + "x";
  for (const [label, value, expected] of [
    ["byte boundary", bounded, { status: "inspected", bytes: 1048576, indicators: [] }],
    ["oversized text", bounded + "x", { status: "refused" }],
    ["oversized buffer", Buffer.alloc(1048577), { status: "refused" }],
    ["typed array", new Uint8Array([1]), { status: "refused" }],
    ["object", { toString() { assert.fail("unsupported output must not be coerced"); } }, { status: "refused" }],
    ["absent", null, { status: "absent" }],
  ]) {
    await t.test(label, async () => {
      const failure = await inspectFailedOpenNextCommand(() => { throw { stdout: value, stderr: value }; });
      assert.deepEqual(failure.commandDiagnostics.stdout, expected);
      assert.deepEqual(failure.commandDiagnostics.stderr, expected);
    });
  }
});

test("OpenNext diagnostic getters cannot replace the stable failure or expose their values", async t => {
  for (const field of ["code", "signal", "killed", "stdout", "stderr"]) {
    await t.test(field, async () => {
      let reads = 0;
      const cause = Object.defineProperty(new Error("PRIVATE_VALUE"), field, { get() { reads++; throw new Error("PRIVATE_GETTER"); } });
      const failure = await inspectFailedOpenNextCommand(() => { throw cause; });
      assert.equal(reads, 0);
      assert.deepEqual(failure.commandDiagnostics, { status: "refused" });
      const serialized = JSON.stringify(formatGeneratedFixtureFailure(failure));
      assert.deepEqual(JSON.parse(serialized), { ok: false, code: "OPENNEXT_BUILD_FAILED", commandDiagnostics: { status: "refused" } });
      assert.doesNotMatch(serialized, /PRIVATE_|Authorization|Cookie|Bearer/u);
    });
  }
});

test("OpenNext diagnostics refuse hostile property inspection while preserving cleanup", async () => {
  const failure = await inspectFailedOpenNextCommand(() => {
    throw new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("PRIVATE_TRAP"); } });
  });
  assert.deepEqual(failure.commandDiagnostics, { status: "refused" });
  assert.deepEqual(formatGeneratedFixtureFailure(failure), { ok: false, code: "OPENNEXT_BUILD_FAILED", commandDiagnostics: { status: "refused" } });
});

test("OpenNext success preserves the verification result and owner cleanup", async t => {
  const parent = await mkdtemp(join(tmpdir(), "egeria-opennext-success-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  let ownerPath;
  let builds = 0;
  const result = await verifyGeneratedProjectForTesting(resolve(repositoryRoot, fixtureRoot("portfolio")), "portfolio", {
    async createOwner() {
      const owner = await createKnownOwner(parent);
      ownerPath = owner.path;
      return owner;
    },
    async runCommand(input) {
      if (input.arguments.includes("opennextjs-cloudflare")) {
        builds++;
        assert.equal(input.timeout, 900000);
        return execFileAsync(process.execPath, ["-e", "process.stdout.write('OpenNext build complete.');"], { cwd: input.cwd, env: input.environment });
      }
      return successfulCommand(input);
    },
  });
  assert.equal(builds, 1);
  assert.equal(result.ok, true);
  assert.ok(result.checks.includes("opennext-build"));
  assert.equal(Object.hasOwn(result, "commandDiagnostics"), false);
  assert.equal(await pathExists(ownerPath), false);
});


test("active fixture inspection refuses the preserved predecessor Next declaration", async t => {
  const owner = await mkdtemp(join(tmpdir(), "retained-fixture-next-"));
  try {
    for (const contract of generatedFixtureContracts) {
      await t.test(contract.identifier, async () => {
        const predecessorVersion = contract.profile === "portfolio" ? "0.11.5" : contract.profile === "site" ? "0.12.5" : "0.2.5";
        const control = JSON.parse(await readFile(
          resolve(repositoryRoot, "packages/builder-core/tests/fixtures/retired-recipes", `${retainedFixtureIdentifier(contract.identifier)}-${predecessorVersion}.json`), "utf8",
        ));
        assert.equal(control.sourceCommit, "73e3cfdc4166a0d008a6c84b47b4a3a2084af71f");
        assert.equal(control.variants.published.next, "16.3.8");
        const root = await copyFixture(owner, contract.identifier, "retained-next");
        const manifestPath = join(root, "apps/web/package.json");
        const currentManifest = await readFile(manifestPath, "utf8");
        const predecessorManifest = currentManifest.replace(
          /("next":\s*")[^"]+(")/u,
          (_match, prefix, suffix) => `${prefix}${control.variants.published.next}${suffix}`,
        );
        assert.deepEqual(JSON.parse(predecessorManifest), {
          ...JSON.parse(currentManifest),
          dependencies: { ...JSON.parse(currentManifest).dependencies, next: "16.3.8" },
        });
        await writeFile(manifestPath, predecessorManifest);
        const before = await Promise.all(contract.expectedFiles.map(async file => [file, await readFile(join(root, file))]));
        await expectFixtureError(() => inspectGeneratedFixture(root, contract.identifier), "FIXTURE_MANIFEST_INVALID");
        assert.deepEqual(
          await Promise.all(contract.expectedFiles.map(async file => [file, await readFile(join(root, file))])),
          before,
        );
      });
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("active fixture inspection refuses an absent owned path", async () => {
  const owner = await mkdtemp(join(tmpdir(), "missing-fixture-root-"));
  try {
    const root = join(owner, "absent");
    await expectFixtureError(() => inspectGeneratedFixture(root, "portfolio"), "FIXTURE_PATH_INVALID");
    assert.equal(await pathExists(root), false);
    assert.deepEqual(await readdir(owner), []);
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("active fixture inspection independently refuses retained workspace policies", async () => {
  const controls = JSON.parse(await readFile(
    resolve(repositoryRoot, "packages/builder-core/tests/fixtures/retired-recipes/public-generations.json"), "utf8",
  ));
  const owner = await mkdtemp(join(tmpdir(), "retained-fixture-policy-"));
  try {
    for (const { identifier } of generatedFixtureContracts) {
      const root = await copyFixture(owner, identifier, "retained-policy");
      const policyPath = join(root, "pnpm-workspace.yaml");
      const historical = controls.retiredWorkspacePolicies.find(({ sourceFiles }) =>
        sourceFiles.includes(`fixtures/generated/${retainedFixtureIdentifier(identifier)}/pnpm-workspace.yaml`));
      assert.notEqual(historical, undefined);
      const historicalPolicy = historical.workspaceYaml;
      assert.equal(createHash("sha256").update(historicalPolicy).digest("hex"), historical.sha256);
      assert.notEqual(await readFile(policyPath, "utf8"), historicalPolicy);
      await writeFile(policyPath, historicalPolicy);
      await expectFixtureError(
        () => inspectGeneratedFixture(root, identifier),
        "FIXTURE_WORKSPACE_POLICY_INVALID",
      );
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});


test("candidate verification builds each target before recording and never rebuilds prepared output", async t => {
  const core = await import("../../packages/builder-core/dist/index.js");
  const harness = await import("../../scripts/verify-generated-skeletons.mjs");
  assert.equal(typeof harness.verifyApplicationEnvironmentProjectForTesting, "function");
  const parent = await mkdtemp(join(tmpdir(), "environment-verifier-contract-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const generated = await core.generateProject({ request: { profile: "portfolio", projectName: "artifact-contract", displayName: "Artifact Contract" },
    destination: join(parent, "source"), renderingContext: core.createApplicationEnvironmentRenderingContext(),
    verifier: { ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }), verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } }) } });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  const calls = [];
  const result = await harness.verifyApplicationEnvironmentProjectForTesting(generated.value.destination, {
    createOwner: () => createKnownOwner(parent),
    derivePnpmToolEnvironment: async executable => { assert.equal(executable, "pnpm"); return { VOLTA_HOME: "/synthetic/volta", VOLTA_FEATURE_PNPM: "1" }; },
    runCommand: async input => {
      calls.push(input);
      if (input.environment.APPLICATION_ENVIRONMENT === "staging" && input.arguments.includes("--skipNextBuild")) await delay(45);
      if (input.arguments.includes("record")) {
        await mkdir(join(input.cwd, "apps/web/.open-next"), { recursive: true });
        await writeFile(join(input.cwd, "apps/web/.open-next/prepared-artifact.json"), JSON.stringify({ syntheticHarnessFixture: true, target: input.environment.APPLICATION_ENVIRONMENT }));
      }
      return input.arguments[0] === "--version" ? "11.28.1" : "";
    },
  });
  assert.deepEqual(result.targets.map(value => value.target), ["development", "staging", "production"]);
  assertElapsed(result.timings);
  assert.deepEqual(result.timings.map(({ durationMs, ...entry }) => entry), [
    { target: "batch", operation: "owner-creation", disposition: "passed" },
    ...["development", "staging", "production"].flatMap(target => [
      { target, operation: "fixture-copy", disposition: "passed" },
      { target, operation: "support-creation", disposition: "passed" },
    ]),
    { target: "batch", operation: "source-recheck", disposition: "passed" },
    { target: "batch", operation: "cleanup", disposition: "passed" },
  ]);
  for (const target of ["development", "staging", "production"]) {
    const commands = calls.filter(value => value.environment.APPLICATION_ENVIRONMENT === target);
    const observed = result.targets.find(entry => entry.target === target).commands;
    assertElapsed(observed);
    assert.deepEqual(observed.map(({ durationMs, ...entry }) => entry),
      commands.map(({ arguments: arguments_ }) => ({ arguments: arguments_, status: "passed" })));
    if (target === "staging") assert.ok(observed.find(entry => entry.arguments.includes("--skipNextBuild")).durationMs >= 35);
    const record = commands.findIndex(value => value.arguments.includes("record"));
    assert.ok(record > commands.findIndex(value => value.arguments.includes("--skipNextBuild")));
    assert.ok(commands.slice(record + 1).some(value => value.arguments.includes("test:e2e:preview")));
    assert.equal(commands.slice(record + 1).some(value => value.arguments.includes("build") || value.arguments.includes("test:e2e:dev")), false);
    assert.equal(commands.every(value => value.environment.CF_ACCESS_CLIENT_SECRET === undefined && value.environment.CLOUDFLARE_API_TOKEN === undefined), true);
    assert.equal(commands.every(value => value.environment.VOLTA_HOME === "/synthetic/volta" && value.environment.VOLTA_FEATURE_PNPM === "1"), true);
    assert.equal(commands.some(value => value.arguments.includes("--remote") || value.arguments[0] === "audit"), false);
    const preview = commands.find(value => value.arguments.includes("test:e2e:preview"));
    assert.deepEqual(preview.arguments, ["--dir", "apps/web", "run", "test:e2e:preview", "--reporter=list,html,json"]);
    assert.equal(preview.environment.PLAYWRIGHT_HTML_OPEN, "never");
    assert.equal(preview.environment.PLAYWRIGHT_HTML_OUTPUT_DIR, join(preview.cwd, "apps/web/playwright-report"));
    assert.equal(preview.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, join(dirname(preview.cwd), `${target}-support/preview-results.json`));
    assert.equal(commands.filter(value => value !== preview).every(value =>
      value.environment.PLAYWRIGHT_JSON_OUTPUT_FILE === undefined && value.environment.PLAYWRIGHT_HTML_OPEN === undefined &&
      value.environment.PLAYWRIGHT_HTML_OUTPUT_DIR === undefined && !value.arguments.some(argument => argument.startsWith("--reporter="))), true);
    assert.equal(await pathExists(preview.cwd), false);
  }
  let retainedPath;
  await assert.rejects(harness.verifyApplicationEnvironmentProjectForTesting(generated.value.destination, {
    createOwner: async () => { const owner = await createKnownOwner(parent); retainedPath = owner.path; return owner; },
    runCommand: async input => {
      if (input.arguments.includes("record")) {
        await mkdir(join(input.cwd, "apps/web/.open-next"), { recursive: true });
        await writeFile(join(input.cwd, "apps/web/.open-next/prepared-artifact.json"), "synthetic-failing-receipt");
      }
      if (input.arguments.includes("test:e2e:preview")) throw new Error("synthetic-preview-failure");
      return input.arguments[0] === "--version" ? "11.28.1" : "";
    },
  }), error => error.code === "BROWSER_PREVIEW_FAILED" && error.retainedEvidencePath === retainedPath);
  assert.equal(await readFile(join(retainedPath, "development-project/apps/web/.open-next/prepared-artifact.json"), "utf8"), "synthetic-failing-receipt");
  assert.equal(JSON.parse(await readFile(join(retainedPath, "verification-failure.json"))).failureCode, "BROWSER_PREVIEW_FAILED");
});

async function createEnvironmentFailureFixture(context, email = false) {
  const core = await import("../../packages/builder-core/dist/index.js");
  const parent = await mkdtemp(join(tmpdir(), "environment-failure-contract-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const generated = await core.generateProject({
    request: { profile: "app", projectName: "failure-contract", displayName: "Failure Contract",
      backgroundJobDelivery: true, applicationPersistence: true, ...(email ? { transactionalEmailResend: true } : {}) },
    destination: join(parent, "source"), renderingContext: core.createApplicationEnvironmentRenderingContext(true, false, true),
    verifier: { ...core.createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" }),
      verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.persistenceGenerationVerificationChecks } }) },
  });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  return { parent, source: generated.value.destination };
}

async function recordSyntheticEnvironmentReceipt(input) {
  if (input.arguments.includes("record")) {
    await mkdir(join(input.cwd, "apps/web/.open-next"), { recursive: true });
    await writeFile(join(input.cwd, "apps/web/.open-next/prepared-artifact.json"), `synthetic-${input.environment.APPLICATION_ENVIRONMENT}-receipt`);
  }
  return input.arguments[0] === "--version" ? "11.28.1" : "";
}

test("application environment pnpm version refusals retain a failed command before later targets", async context => {
  for (const [name, runVersion, code] of [
    ["wrong version", async () => "11.28.0\n", "PNPM_VERSION_INVALID"],
    ["invalid output type", async () => null, "VERIFICATION_FAILED"],
    ["command failure", async () => { throw new Error("PRIVATE_VERSION_CAUSE"); }, "PNPM_VERSION_INVALID"],
  ]) await context.test(name, async childContext => {
    const { parent, source } = await createEnvironmentFailureFixture(childContext);
    const stateBefore = await readFile(join(source, ".egeria/state.json"));
    const lockBefore = await readFile(join(source, "pnpm-lock.yaml"));
    const calls = [];
    let owner;
    let failure;
    let exports = 0;
    await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
      createOwner: async () => { owner = await createKnownOwner(parent); return owner; },
      derivePnpmToolEnvironment: async () => ({}),
      runCommand: async input => {
        calls.push({ arguments: input.arguments, target: input.environment.APPLICATION_ENVIRONMENT, cwd: input.cwd });
        return runVersion();
      },
      captureVisualArtifacts: async () => { exports++; },
    }), error => { failure = error; return true; });
    assert.deepEqual(formatGeneratedFixtureFailure(failure), { ok: false, code });
    if (code === "PNPM_VERSION_INVALID") {
      assert.equal(failure.code, code);
      assert.equal(failure.message, "Generated fixture verification failed: " + code);
    } else {
      assert.ok(failure instanceof TypeError, "preserve the existing invalid-output failure");
    }
    assert.deepEqual(failure.verificationFailure, {
      code, profile: "app", target: "development", services: { jobs: true, persistence: true, email: false },
    });
    assert.equal(failure.retainedEvidencePath, owner.path);
    assert.deepEqual(calls, [{ arguments: ["--version"], target: "development", cwd: join(owner.path, "development-project") }]);
    assert.equal(exports, 0);
    assert.deepEqual((await readdir(owner.path)).sort(), [
      "development-project", "development-support", "verification-failure.json",
    ]);
    const receiptPath = join(owner.path, "verification-failure.json");
    const content = await readFile(receiptPath, "utf8");
    const retained = JSON.parse(content);
    assert.equal(retained.failureCode, code);
    assert.deepEqual(retained.verificationFailure, failure.verificationFailure);
    assert.deepEqual(retained.completedTargets, []);
    assertElapsed(retained.attemptedCommands);
    assert.deepEqual(retained.attemptedCommands.map(({ durationMs, ...entry }) => entry), [
      { operation: "pnpm-version", disposition: "failed" },
    ]);
    assertElapsed(retained.timings);
    assert.deepEqual(retained.timings.map(({ durationMs, ...entry }) => entry), [
      { target: "batch", operation: "owner-creation", disposition: "passed" },
      { target: "development", operation: "fixture-copy", disposition: "passed" },
      { target: "development", operation: "support-creation", disposition: "passed" },
      { target: "batch", operation: "source-recheck", disposition: "passed" },
    ]);
    assert.equal(retained.owner.path, owner.path);
    assert.equal((await lstat(receiptPath)).mode & 0o777, 0o600);
    assert.doesNotMatch(content, /11\.28\.0|PRIVATE_VERSION_CAUSE/u);
    assert.deepEqual(await readFile(join(source, ".egeria/state.json")), stateBefore);
    assert.deepEqual(await readFile(join(source, "pnpm-lock.yaml")), lockBefore);
  });
});

test("application environment preview failures retain sanitized diagnostics and the failing target", async context => {
  for (const email of [false, true]) {
    const { parent, source } = await createEnvironmentFailureFixture(context, email);
    const sourceBefore = await readFile(join(source, ".egeria/state.json"));
    const artifactRoot = join(parent, "reports");
    const syntheticHome = ["", "Users", "PRIVATE_USER", "source"].join("/");
    let owner;
    let failure;
    await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
      createOwner: async () => { owner = await createKnownOwner(parent); return owner; },
      derivePnpmToolEnvironment: async () => ({}),
      runCommand: async input => {
        if (input.environment.APPLICATION_ENVIRONMENT === "staging" && input.arguments.includes("test:e2e:preview")) {
          const logs = previewLogDirectory(input.environment.HOME);
          await mkdir(logs, { recursive: true });
          await writeFile(join(logs, "wrangler-2026-09-13_12-01-00.log"), "Error in ProxyController: Error inside ProxyWorker\nNetwork connection lost. Authorization: Bearer PRIVATE_TOKEN");
          await mkdir(join(input.cwd, "apps/web/playwright-report"), { recursive: true });
          await writeFile(join(input.cwd, "apps/web/playwright-report/index.html"), "PRIVATE_REPORT_CONTENT");
          await delay(45);
          throw Object.assign(new Error("PRIVATE_CAUSE"), {
            code: 7, signal: "SIGTERM", killed: true,
            stdout: `PRIVATE_STDOUT ${syntheticHome}`, stderr: "ECONNREFUSED Cookie: PRIVATE_COOKIE",
          });
        }
        return recordSyntheticEnvironmentReceipt(input);
      },
      captureVisualArtifacts: input => captureVisualFailureArtifactsForTesting({ ...input, artifactRoot }),
    }), error => { failure = error; return error.code === "BROWSER_PREVIEW_FAILED"; });
    assert.equal(failure.verificationFailure?.target, "staging");
    assert.deepEqual(failure.verificationFailure.services, { jobs: true, persistence: true, email });
    assert.equal(failure.verificationFailure.profile, "app");
    assert.equal(failure.verificationFailure.code, "BROWSER_PREVIEW_FAILED");
    const diagnostics = failure.verificationFailure.previewDiagnostics;
    assert.deepEqual(diagnostics.process, { exitCode: 7, signal: "SIGTERM", killed: true, outputLimitExceeded: false });
    assert.deepEqual(diagnostics.stderr.indicators, ["connection-refused"]);
    assert.deepEqual(diagnostics.wrangler, { status: "inspected", logsInspected: 1,
      indicators: ["proxy-worker-error", "network-connection-lost"] });
    assert.equal(failure.retainedEvidencePath, owner.path);
    const retained = JSON.parse(await readFile(join(owner.path, "verification-failure.json"), "utf8"));
    assert.deepEqual(retained.verificationFailure, failure.verificationFailure);
    assert.deepEqual(retained.completedTargets.map(({ target }) => target), ["development"]);
    assertElapsed(retained.completedTargets[0].commands);
    assertElapsed(retained.attemptedCommands);
    assert.deepEqual(retained.attemptedCommands.map(({ durationMs, ...entry }) => entry), [
      ...["pnpm-version", "frozen-install", "browser-install", "application-environment", "next-build", "opennext-build",
        "job-bundle", "prepared-artifact-record", "worker-integration", "binding-integration", "prepared-artifact-verify"]
        .map(operation => ({ operation, disposition: "passed" })),
      { operation: "browser-preview", disposition: "failed" },
    ]);
    assert.ok(retained.attemptedCommands.at(-1).durationMs >= 35);
    assertElapsed(retained.timings);
    assert.deepEqual(retained.timings.map(({ durationMs, ...entry }) => entry), [
      { target: "batch", operation: "owner-creation", disposition: "passed" },
      ...["development", "staging"].flatMap(target => [
        { target, operation: "fixture-copy", disposition: "passed" },
        { target, operation: "support-creation", disposition: "passed" },
      ]),
      { target: "batch", operation: "source-recheck", disposition: "passed" },
    ]);
    assert.doesNotMatch(JSON.stringify(retained.attemptedCommands) + JSON.stringify(retained.timings), /PRIVATE_|Authorization|\/Users\/|arguments|cwd|path/u);
    assert.equal(retained.owner.path, owner.path);
    assert.equal((await lstat(join(owner.path, "verification-failure.json"))).mode & 0o777, 0o600);
    assert.equal(await readFile(join(owner.path, "staging-project/apps/web/.open-next/prepared-artifact.json"), "utf8"), "synthetic-staging-receipt");
    assert.deepEqual(await readFile(join(source, ".egeria/state.json")), sourceBefore);
    const reports = await readdir(artifactRoot);
    assert.equal(reports.length, 1);
    const report = join(artifactRoot, reports[0]);
    const failureReport = await readFile(join(report, "failure.json"), "utf8");
    assert.deepEqual(JSON.parse(failureReport), { code: "BROWSER_PREVIEW_FAILED",
      fixture: email ? "application-environment-app-jobs-persistence-email-staging" : "application-environment-app-jobs-persistence-no-email-staging" });
    const previewReport = await readFile(join(report, "preview-diagnostics.json"), "utf8");
    assert.deepEqual(JSON.parse(previewReport), diagnostics);
    const publicContent = JSON.stringify(failure.verificationFailure) + failureReport + previewReport;
    assert.doesNotMatch(publicContent, /PRIVATE_|Authorization|Cookie|Bearer|\/Users\/|retainedEvidencePath|owner|environmentKeys|arguments|attemptedCommands|timings|durationMs|stack|cause/u);
    assert.equal(publicContent.includes(parent), false);
    assert.equal(await readFile(join(report, "playwright-report/index.html"), "utf8"), "PRIVATE_REPORT_CONTENT");
  }
});

test("application environment retention failures preserve the primary verification error", async context => {
  for (const refusal of ["write", "export", "identity", "source"]) {
    const { parent, source } = await createEnvironmentFailureFixture(context);
    let owner;
    let failure;
    let exports = 0;
    await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
      createOwner: async () => {
        owner = await createKnownOwner(parent);
        if (refusal === "write") await writeFile(join(owner.path, "verification-failure.json"), "preserved-existing-evidence");
        return owner;
      },
      derivePnpmToolEnvironment: async () => ({}),
      runCommand: async input => {
        if (input.arguments.includes("test:e2e:preview")) {
          await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(await syntheticPreviewTestReport(input.cwd)));
          if (refusal === "identity") owner.inode += 1n;
          if (refusal === "source") await writeFile(join(source, "unexpected-source-change"), "synthetic change");
          throw new Error("PRIVATE_PREVIEW_CAUSE");
        }
        return recordSyntheticEnvironmentReceipt(input);
      },
      captureVisualArtifacts: async input => {
        exports++;
        assert.equal(input.previewDiagnostics.playwright.status, "inspected");
        if (refusal === "export") throw new Error("PRIVATE_EXPORT_CAUSE");
      },
    }), error => { failure = error; return true; });
    const primaryCode = refusal === "source" ? "FIXTURE_SOURCE_CHANGED" : "BROWSER_PREVIEW_FAILED";
    assert.equal(failure.code, primaryCode, refusal);
    assert.equal(failure.message, `Generated fixture verification failed: ${primaryCode}`, refusal);
    assert.equal(failure.verificationFailure?.code, primaryCode, refusal);
    assert.equal(failure.verificationFailure.target, "development", refusal);
    assert.doesNotMatch(JSON.stringify(failure.verificationFailure), /PRIVATE_|\/Users\/|owner|stack|cause/u);
    assert.equal(exports, ["identity", "source"].includes(refusal) ? 0 : 1, refusal);
    if (refusal === "export") {
      assert.equal(failure.verificationFailure.artifactExportCode, "VISUAL_ARTIFACT_EXPORT_FAILED");
      assert.equal(failure.retainedEvidencePath, owner.path);
    }
    if (["write", "identity"].includes(refusal)) {
      assert.equal(failure.verificationFailure.evidenceRetentionCode, "VERIFICATION_EVIDENCE_RETENTION_FAILED");
      assert.equal(failure.retainedEvidencePath, undefined);
    }
    if (refusal === "write") assert.equal(await readFile(join(owner.path, "verification-failure.json"), "utf8"), "preserved-existing-evidence");
    if (refusal === "source") assert.equal(failure.verificationFailure.previewDiagnostics, undefined);
  }
});

async function syntheticPreviewTestReport(validationRoot) {
  // Synthetic native JSON reporter shape; this does not qualify a browser run.
  return {
    config: { rootDir: await realpath(join(validationRoot, "apps/web/tests/e2e")), version: "1.62.1" },
    suites: [{ title: "PRIVATE_SUITE", file: "site-quality.spec.ts", line: 0, column: 0, specs: [{
      title: "PRIVATE_TEST_TITLE", ok: false, tags: [], id: "PRIVATE_TEST_ID",
      file: "site-quality.spec.ts", line: 105, column: 1,
      tests: [{ timeout: 30000, annotations: [], expectedStatus: "passed", projectId: "chromium", projectName: "PRIVATE_PROJECT",
        status: "unexpected", results: [{ workerIndex: 0, parallelIndex: 0, status: "failed", duration: 1,
          error: { message: "PRIVATE_ERROR" }, errors: [{ message: "PRIVATE_ERROR", stack: "PRIVATE_STACK" }],
          stdout: [{ text: "PRIVATE_STDOUT" }], stderr: [{ text: "PRIVATE_STDERR" }], retry: 0, steps: [],
          startTime: "2026-01-01T00:00:00.000Z", annotations: [], attachments: [{ name: "PRIVATE_ATTACHMENT", path: "/PRIVATE_PATH" }],
        }],
      }],
    }] }],
    errors: [], stats: { startTime: "2026-01-01T00:00:00.000Z", duration: 1, expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  };
}

test("application environment preview reports expose only validated source testcase results", async context => {
  const { parent, source } = await createEnvironmentFailureFixture(context);
  const artifactRoot = join(parent, "reports");
  let owner;
  let failure;
  await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
    createOwner: async () => { owner = await createKnownOwner(parent); return owner; },
    derivePnpmToolEnvironment: async () => ({}),
    runCommand: async input => {
      if (input.arguments.includes("test:e2e:preview")) {
        const reportPath = input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE ?? join(owner.path, "development-support/preview-results.json");
        await writeFile(reportPath, JSON.stringify(await syntheticPreviewTestReport(input.cwd)));
        throw Object.assign(new Error("PRIVATE_CAUSE"), { code: 1 });
      }
      return recordSyntheticEnvironmentReceipt(input);
    },
    captureVisualArtifacts: input => captureVisualFailureArtifactsForTesting({ ...input, artifactRoot }),
  }), error => { failure = error; return error.code === "BROWSER_PREVIEW_FAILED"; });
  const expected = { status: "inspected", globalErrorCount: 0, cases: [{
    file: "apps/web/tests/e2e/site-quality.spec.ts", line: 105, column: 1, outcome: "unexpected",
    results: [{ retry: 0, status: "failed", category: "test-failed" }],
  }] };
  assert.deepEqual(failure.verificationFailure.previewDiagnostics.playwright, expected);
  const reportRoot = join(artifactRoot, (await readdir(artifactRoot))[0]);
  assert.deepEqual((await readdir(reportRoot)).sort(), ["failure.json", "preview-diagnostics.json"]);
  const publicDiagnostics = await readFile(join(reportRoot, "preview-diagnostics.json"), "utf8");
  assert.deepEqual(JSON.parse(publicDiagnostics).playwright, expected);
  assert.doesNotMatch(JSON.stringify(failure.verificationFailure) + publicDiagnostics, /PRIVATE_|owner|rootDir|attachments|stack/u);
  assert.equal(publicDiagnostics.includes(parent), false);
  assert.equal((await readFile(join(owner.path, "development-support/preview-results.json"), "utf8")).includes("PRIVATE_ERROR"), true);
});

async function failPreviewWithReport(context, writeReport, options = {}) {
  const { parent, source } = await createEnvironmentFailureFixture(context);
  let owner;
  let failure;
  let previewInput;
  await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
    createOwner: async () => { owner = await (options.createOwner ?? createKnownOwner)(parent); return owner; },
    derivePnpmToolEnvironment: async () => ({}),
    openPreviewReport: options.openReport,
    captureVisualArtifacts: options.captureVisualArtifacts,
    runCommand: async input => {
      if (input.arguments.includes("test:e2e:preview")) {
        previewInput = input;
        await writeReport({ report: await syntheticPreviewTestReport(input.cwd), input, owner, source });
        throw Object.assign(new Error("PRIVATE_PREVIEW_CAUSE"), { code: 1 });
      }
      await options.beforeCommand?.(input, owner);
      return recordSyntheticEnvironmentReceipt(input);
    },
  }), error => { failure = error; return true; });
  assert.equal(failure.code, "BROWSER_PREVIEW_FAILED");
  assert.doesNotMatch(JSON.stringify(failure.verificationFailure), /PRIVATE_|rootDir|message|stack|attachments/u);
  assert.equal(JSON.stringify(failure.verificationFailure).includes(parent), false);
  return { failure, owner, previewInput, diagnostics: failure.verificationFailure.previewDiagnostics.playwright };
}


test("application environment preview failure sites retain one validated location per selected attempt", async context => {
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const attempt = failed.results[0];
    const location = (file, line, column) => ({ file: `${report.config.rootDir}/${file}`, line, column });
    const secondary = { message: "PRIVATE_SECONDARY", location: location("application-test.ts", 27, 7) };
    const first = { ...attempt, errorLocation: location("site-quality.spec.ts", 46, 3),
      errors: [secondary], error: { message: "PRIVATE_PRIMARY", cause: secondary }, steps: [secondary] };
    const retry = { ...attempt, retry: 1, errorLocation: location("application-transport.ts", 8, 1) };
    spec.tests = [
      { ...failed, results: [first, retry] },
      { ...failed, status: "flaky", results: [first,
        { ...attempt, retry: 1, status: "passed", errorLocation: location("application-test.ts", 27, 7) }] },
      { ...failed, status: "expected", results: [{ ...first, status: "passed" }] },
      { ...failed, status: "skipped", results: [{ ...first, status: "skipped" }] },
    ];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  const first = { retry: 0, status: "failed", category: "test-failed",
    errorLocation: { file: "apps/web/tests/e2e/site-quality.spec.ts", line: 46, column: 3 } };
  assert.deepEqual(diagnostics, { status: "inspected", globalErrorCount: 0, cases: [
    { file: "apps/web/tests/e2e/site-quality.spec.ts", line: 105, column: 1, outcome: "unexpected", results: [first,
      { retry: 1, status: "failed", category: "test-failed",
        errorLocation: { file: "apps/web/tests/e2e/application-transport.ts", line: 8, column: 1 } }] },
    { file: "apps/web/tests/e2e/site-quality.spec.ts", line: 105, column: 1, outcome: "flaky", results: [first,
      { retry: 1, status: "passed", category: "none",
        errorLocation: { file: "apps/web/tests/e2e/application-test.ts", line: 27, column: 7 } }] },
  ] });
});

test("application environment preview failure sites export only closed public metadata", async context => {
  let publicDiagnostics;
  let invalidLocationCount;
  const { failure, diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const attempt = failed.results[0];
    const file = `${report.config.rootDir}/site-quality.spec.ts`;
    const location = { file, line: 46, column: 3 };
    const invalidLocations = [
      ...["/PRIVATE_FOREIGN/site-quality.spec.ts", "site-quality.spec.ts", "apps/web/tests/e2e/site-quality.spec.ts",
        `${report.config.rootDir}/../e2e/site-quality.spec.ts`, `${report.config.rootDir}/./site-quality.spec.ts`,
        `${report.config.rootDir}/%73ite-quality.spec.ts`, `${report.config.rootDir}/site-quality.spec.ts/extra`,
        `${report.config.rootDir}/unbound.spec.ts`, `file://${file}`, "https://PRIVATE_HOST/site-quality.spec.ts",
      ].map(file => ({ ...location, file })),
      ...[0, -1, 1.5, 100000, Number.MAX_VALUE, "46"].map(line => ({ ...location, line })),
      ...[0, -1, 1.5, 100000, Number.MAX_VALUE, "3"].map(column => ({ ...location, column })),
    ];
    invalidLocationCount = invalidLocations.length;
    spec.tests = [
      { ...failed, results: [{ ...attempt, errorLocation: { ...location, snippet: "PRIVATE_SNIPPET", url: "https://PRIVATE_HOST" },
        error: { message: "APPLICATION_TRANSPORT_REQUEST_FAILED", stack: "PRIVATE_STACK", cause: "PRIVATE_CAUSE" } }] },
      ...invalidLocations.map(errorLocation => ({ ...failed, results: [{ ...attempt, errorLocation }] })),
    ];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  }, {
    captureVisualArtifacts: async input => {
      const artifactRoot = join(dirname(dirname(input.validationRoot)), "reports");
      await captureVisualFailureArtifactsForTesting({ ...input, artifactRoot });
      const reportRoot = join(artifactRoot, (await readdir(artifactRoot))[0]);
      publicDiagnostics = await readFile(join(reportRoot, "preview-diagnostics.json"), "utf8");
    },
  });
  const oldResult = { retry: 0, status: "failed", category: "test-failed" };
  assert.deepEqual(diagnostics.cases.map(value => value.results), [
    [{ ...oldResult, errorLocation: { file: "apps/web/tests/e2e/site-quality.spec.ts", line: 46, column: 3 },
      transportCode: "APPLICATION_TRANSPORT_REQUEST_FAILED" }],
    ...Array.from({ length: invalidLocationCount }, () => [oldResult]),
  ]);
  assert.equal(failure.verificationFailure.artifactExportCode, undefined);
  assert.deepEqual(JSON.parse(publicDiagnostics), failure.verificationFailure.previewDiagnostics);
  assert.doesNotMatch(publicDiagnostics + JSON.stringify(failure.verificationFailure), /PRIVATE_|rootDir|snippet|stack|cause|https?:|file:|\/Users\/|\/private\/|\/tmp\//u);
});

test("application environment preview failure sites retain only exact emitted transport identifiers", async context => {
  const codes = [
    "APPLICATION_TRANSPORT_ORIGIN_INVALID", "APPLICATION_TRANSPORT_CREDENTIALS_INVALID",
    "APPLICATION_TRANSPORT_DEBUG_FORBIDDEN", "APPLICATION_TRANSPORT_DIAGNOSTICS_FORBIDDEN",
    "APPLICATION_TRANSPORT_DEVELOPMENT_MODE_INVALID", "APPLICATION_TRANSPORT_DESTINATION_INVALID",
    "APPLICATION_TRANSPORT_REQUEST_FAILED", "APPLICATION_TRANSPORT_REDIRECT_INVALID", "APPLICATION_TRANSPORT_REDIRECT_LIMIT",
    "APPLICATION_TRANSPORT_NAVIGATION_FAILED", "APPLICATION_TRANSPORT_BROWSER_REDIRECT_FORBIDDEN",
    "APPLICATION_TRANSPORT_READINESS_FAILED", "APPLICATION_TRANSPORT_BROWSER_REQUEST_BLOCKED",
  ];
  const unknownMessages = ["APPLICATION_TRANSPORT_UNKNOWN", " APPLICATION_TRANSPORT_REQUEST_FAILED",
    "APPLICATION_TRANSPORT_REQUEST_FAILED\n", "Error: APPLICATION_TRANSPORT_REQUEST_FAILED",
    "PRIVATE_PREFIX_APPLICATION_TRANSPORT_REQUEST_FAILED", "APPLICATION_TRANSPORT_REQUEST_FAILED_PRIVATE_SUFFIX", "PRIVATE_PRIMARY"];
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const attempt = failed.results[0];
    spec.tests = [...codes, ...unknownMessages].map((message, index) => ({ ...failed, results: [{ ...attempt,
      error: { message, cause: { message: "APPLICATION_TRANSPORT_REQUEST_FAILED" } },
      errors: [{ message: "APPLICATION_TRANSPORT_REQUEST_FAILED" }],
      errorLocation: index < codes.length ? { file: "/PRIVATE_UNKNOWN", line: 8, column: 1 }
        : { file: `${report.config.rootDir}/application-transport.ts`, line: 8, column: 1 },
    }] }));
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  const oldResult = { retry: 0, status: "failed", category: "test-failed" };
  assert.deepEqual(diagnostics.cases.map(value => value.results), [
    ...codes.map(transportCode => [{ ...oldResult, transportCode }]),
    ...unknownMessages.map(() => [{ ...oldResult,
      errorLocation: { file: "apps/web/tests/e2e/application-transport.ts", line: 8, column: 1 } }]),
  ]);
});


test("application environment preview disposal diagnostics publish closed categories at bound operations", async context => {
  const examples = [
    ["apiResponse.dispose: Target page, context or browser has been closed", "target-closed"],
    ["Error: apiResponse.dispose: Test ended.\nPRIVATE_STACK", "test-ended"],
    ["apiResponse.dispose: Test timeout of 30000ms exceeded.", "test-timeout"],
    ["Response has been disposed", "response-disposed"],
    ["apiResponse.dispose: PRIVATE_FAILURE", "unclassified"],
    ["PRIVATE_PREFIX Target page, context or browser has been closed", "unclassified"],
    ["apiResponse.dispose: Test ended. PRIVATE_SUFFIX", "unclassified"],
    [undefined, "unavailable"],
    [42, "unavailable"],
  ];
  let publicDiagnostics;
  const { diagnostics, previewInput } = await failPreviewWithReport(context, async ({ report, input }) => {
    const lines = (await readFile(join(input.cwd, "apps/web/tests/e2e/application-transport.ts"), "utf8")).split(/\r?\n/u);
    const line = lines.findIndex(value => value.trim() === "try { await response?.dispose(); }") + 1;
    assert.ok(line > 0);
    const errorLocation = { file: report.config.rootDir + "/application-transport.ts", line,
      column: lines[line - 1].indexOf("dispose") + 1 };
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    spec.tests = examples.map(([message]) => ({ ...failed, results: [{
      ...failed.results[0], errorLocation, error: { message, stack: "PRIVATE_STACK" },
      errors: [{ message: "PRIVATE_SECONDARY" }],
    }] }));
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  }, {
    captureVisualArtifacts: async input => {
      const artifactRoot = join(dirname(dirname(input.validationRoot)), "reports");
      await captureVisualFailureArtifactsForTesting({ ...input, artifactRoot });
      publicDiagnostics = await readFile(join(artifactRoot, (await readdir(artifactRoot))[0], "preview-diagnostics.json"), "utf8");
    },
  });
  assert.equal(previewInput.environment.DEBUG, "pw:webserver");
  assert.deepEqual(diagnostics.cases.map(value => value.results[0].responseDisposalError), examples.map(([, category]) => category));
  assert.deepEqual(JSON.parse(publicDiagnostics).playwright, diagnostics);
  assert.doesNotMatch(publicDiagnostics, /PRIVATE_|message|stack|attachments|https?:|file:|\/Users\/|\/tmp\//u);
});

test("application environment preview disposal diagnostics require a failing bound operation and primary error", async context => {
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const lines = (await readFile(join(input.cwd, "apps/web/tests/e2e/application-transport.ts"), "utf8")).split(/\r?\n/u);
    const line = lines.findIndex(value => value.trim() === "try { await response?.dispose(); }") + 1;
    assert.ok(line > 0);
    const location = { file: report.config.rootDir + "/application-transport.ts", line, column: 1 };
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const attempt = { ...failed.results[0], errorLocation: location, error: { message: "apiResponse.dispose: Test ended." } };
    spec.tests = [
      { ...failed, results: [{ ...attempt, errorLocation: { ...location, line: 8 } }] },
      { ...failed, results: [{ ...attempt, errorLocation: { ...location, file: report.config.rootDir + "/site-quality.spec.ts", line: 46 } }] },
      { ...failed, results: [{ ...attempt, errorLocation: { ...location, file: "/PRIVATE_FOREIGN/application-transport.ts" } }] },
      { ...failed, results: [{ ...attempt, errorLocation: { ...location, column: 0 } }] },
      { ...failed, results: [{ ...attempt, status: "passed" }] },
      { ...failed, results: [{ ...attempt, error: undefined, errors: [attempt.error] }] },
    ];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  assert.deepEqual(diagnostics.cases.map(value => value.results[0].responseDisposalError),
    [undefined, undefined, undefined, undefined, undefined, "unavailable"]);
});

test("application environment preview failure sites preserve old results when metadata is unavailable", async context => {
  const metadata = [{}, { errorLocation: null, error: null }, { errorLocation: [], error: [] },
    { errorLocation: "PRIVATE_LOCATION", error: "APPLICATION_TRANSPORT_REQUEST_FAILED" },
    { errorLocation: 42, error: { message: 42 } }, { errorLocation: {}, error: {} },
    { errorLocation: { file: null, line: 1, column: 1 }, error: { message: ["APPLICATION_TRANSPORT_REQUEST_FAILED"] } },
    { errorLocation: { file: "/PRIVATE_UNKNOWN", line: 1, column: 1 }, error: { message: "APPLICATION_TRANSPORT_UNKNOWN" } }];
  const { diagnostics, failure } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    spec.tests = metadata.map(value => ({ ...failed, results: [{ retry: 0, status: "failed", ...value,
      errors: [{ message: "APPLICATION_TRANSPORT_REQUEST_FAILED", location: { file: `${report.config.rootDir}/application-test.ts`, line: 27, column: 7 } }],
    }] }));
    report.errors = [{ message: "PRIVATE_GLOBAL" }];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  assert.equal(failure.verificationFailure.code, "BROWSER_PREVIEW_FAILED");
  assert.deepEqual(diagnostics, { status: "inspected", globalErrorCount: 1, cases: metadata.map(() => ({
    file: "apps/web/tests/e2e/site-quality.spec.ts", line: 105, column: 1, outcome: "unexpected",
    results: [{ retry: 0, status: "failed", category: "test-failed" }],
  })) });
});

test("application environment preview failure sites accept canonical locations behind a known source alias", async context => {
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const physical = `${report.config.rootDir}/application-test.ts`;
    const alias = join(input.cwd, "apps/web/tests/e2e/application-test.ts");
    assert.notEqual(physical, alias);
    spec.tests = [physical, physical.replaceAll("/", "\\"), alias,
      `${report.config.rootDir}/./application-test.ts`, `${report.config.rootDir}/../e2e/application-test.ts`,
    ].map(file => ({ ...failed, results: [{ ...failed.results[0], errorLocation: { file, line: 27, column: 7 } }] }));
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  }, {
    createOwner: async parent => {
      const physical = join(parent, "physical-owners");
      const alias = join(parent, "owner-alias");
      await mkdir(physical);
      await symlink(physical, alias, "dir");
      return createKnownOwner(alias);
    },
  });
  const oldResult = { retry: 0, status: "failed", category: "test-failed" };
  const located = { ...oldResult, errorLocation: { file: "apps/web/tests/e2e/application-test.ts", line: 27, column: 7 } };
  assert.deepEqual(diagnostics.cases.map(value => value.results), [[located], [located], [oldResult], [oldResult], [oldResult]]);
});

test("application environment preview failure sites refuse bound helper drift without replacing the primary failure", async context => {
  for (const helper of ["application-test.ts", "application-transport.ts"]) {
    for (const changedCopy of [false, true]) {
      const { diagnostics, failure } = await failPreviewWithReport(context, async ({ report, input }) => {
        const attempt = report.suites[0].specs[0].tests[0].results[0];
        attempt.errorLocation = { file: `${report.config.rootDir}/application-transport.ts`, line: 8, column: 1 };
        attempt.error = { message: "APPLICATION_TRANSPORT_REQUEST_FAILED" };
        await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
        if (changedCopy) await writeFile(join(input.cwd, "apps/web/tests/e2e", helper), "PRIVATE_CHANGED_HELPER");
      });
      assert.equal(failure.verificationFailure.code, "BROWSER_PREVIEW_FAILED");
      if (changedCopy) assert.deepEqual(diagnostics, { status: "refused" }, helper);
      else assert.deepEqual(diagnostics.cases[0].results, [{ retry: 0, status: "failed", category: "test-failed",
        errorLocation: { file: "apps/web/tests/e2e/application-transport.ts", line: 8, column: 1 },
        transportCode: "APPLICATION_TRANSPORT_REQUEST_FAILED" }]);
    }
    const { parent, source } = await createEnvironmentFailureFixture(context);
    let exports = 0;
    let failure;
    await assert.rejects(verifyApplicationEnvironmentProjectForTesting(source, {
      createOwner: () => createKnownOwner(parent),
      derivePnpmToolEnvironment: async () => ({}),
      runCommand: async input => {
        if (input.arguments.includes("test:e2e:preview")) {
          await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(await syntheticPreviewTestReport(input.cwd)));
          await writeFile(join(source, "apps/web/tests/e2e", helper), "PRIVATE_CHANGED_HELPER");
          throw new Error("PRIVATE_PREVIEW_CAUSE");
        }
        return recordSyntheticEnvironmentReceipt(input);
      },
      captureVisualArtifacts: async () => { exports++; },
    }), error => { failure = error; return true; });
    assert.equal(failure.code, "FIXTURE_SOURCE_CHANGED", helper);
    assert.equal(failure.verificationFailure.code, "FIXTURE_SOURCE_CHANGED", helper);
    assert.equal(failure.verificationFailure.previewDiagnostics, undefined, helper);
    assert.equal(exports, 0, helper);
  }
});

test("application environment preview reports preserve retries and global errors without inferred causes", async context => {
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    const spec = report.suites[0].specs[0];
    const failed = spec.tests[0];
    const attempt = failed.results[0];
    spec.tests.push(
      { ...failed, results: [{ ...attempt, status: "timedOut" }, { ...attempt, status: "timedOut", retry: 1 }] },
      { ...failed, results: [{ ...attempt, status: "interrupted" }] },
      { ...failed, status: "flaky", results: [attempt, { ...attempt, status: "passed", retry: 1 }] },
      { ...failed, status: "expected", results: [{ ...attempt, status: "passed" }] },
      { ...failed, status: "skipped", results: [{ ...attempt, status: "skipped" }] },
    );
    report.suites = [{ specs: [], suites: report.suites }];
    report.errors = [{ message: "PRIVATE_GLOBAL_ERROR" }, { message: "PRIVATE_PROVIDER_URL" }];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  assert.equal(diagnostics.status, "inspected");
  assert.equal(diagnostics.globalErrorCount, 2);
  assert.deepEqual(diagnostics.cases.map(({ outcome, results }) => ({ outcome, results })), [
    { outcome: "unexpected", results: [{ retry: 0, status: "failed", category: "test-failed" }] },
    { outcome: "unexpected", results: [{ retry: 0, status: "timedOut", category: "test-timeout" }, { retry: 1, status: "timedOut", category: "test-timeout" }] },
    { outcome: "unexpected", results: [{ retry: 0, status: "interrupted", category: "interrupted" }] },
    { outcome: "flaky", results: [{ retry: 0, status: "failed", category: "test-failed" }, { retry: 1, status: "passed", category: "none" }] },
  ]);
  assert.equal(diagnostics.cases.every(value => value.file === "apps/web/tests/e2e/site-quality.spec.ts" && value.line === 105 && value.column === 1), true);
  const globalFailure = await failPreviewWithReport(context, async ({ report, input }) => {
    report.suites = [];
    report.errors = [{ message: "PRIVATE_RUNNER_ERROR" }];
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  });
  assert.deepEqual(globalFailure.diagnostics, { status: "inspected", globalErrorCount: 1, cases: [] });
});

test("application environment preview reports accept a physical root behind a known directory alias", async context => {
  const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
    assert.notEqual(report.config.rootDir, join(input.cwd, "apps/web/tests/e2e"));
    await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
  }, {
    createOwner: async parent => {
      const physical = join(parent, "physical-owners");
      const alias = join(parent, "owner-alias");
      await mkdir(physical);
      await symlink(physical, alias, "dir");
      return createKnownOwner(alias);
    },
  });
  assert.equal(diagnostics.status, "inspected");
  assert.equal(diagnostics.cases.length, 1);
});

test("application environment preview reports refuse foreign roots and untrusted testcase coordinates", async context => {
  const mutations = [
    report => { report.config.rootDir = "/PRIVATE_FOREIGN_ROOT"; },
    report => { report.config.rootDir += "/../e2e"; },
    report => { report.config.version = "0.0.0"; },
    report => { report.suites[0].specs[0].file = "../PRIVATE_FILE"; },
    report => { report.suites[0].specs[0].file = "/PRIVATE_FILE"; },
    report => { report.suites[0].specs[0].file = "web3forms-contact.spec.ts"; },
    report => { report.suites[0].specs[0].line = 1; },
    report => { report.suites[0].specs[0].line = 100000; },
    report => { report.suites[0].specs[0].column = 0; },
    report => { report.suites[0].specs[0].column = 2; },
    report => { report.suites[0].specs[0].tests[0].results[0].status = "PRIVATE_STATUS"; },
    report => { report.suites[0].specs[0].tests[0].results[0].retry = 2; },
    report => { report.suites[0].specs[0].tests[0].results = []; },
    report => { report.suites[0].specs[0].tests = Array.from({ length: 129 }, () => report.suites[0].specs[0].tests[0]); },
    report => { report.errors = Array.from({ length: 129 }, () => ({ message: "PRIVATE_ERROR" })); },
  ];
  for (const mutate of mutations) {
    const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
      mutate(report);
      await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
    });
    assert.deepEqual(diagnostics, { status: "refused" });
  }
});

test("application environment preview reports distinguish absent evidence from unsafe files", async context => {
  for (const mode of ["absent", "malformed", "oversized", "symlink", "changed-copy", "changed-parent"]) {
    const { diagnostics } = await failPreviewWithReport(context, async ({ report, input, owner }) => {
      const path = input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE;
      if (mode === "absent") return;
      if (mode === "malformed") return writeFile(path, "PRIVATE_INVALID_JSON");
      if (mode === "oversized") return writeFile(path, " ".repeat(1024 * 1024 + 1));
      if (mode === "symlink") {
        const target = join(owner.path, "private-report.json");
        await writeFile(target, JSON.stringify(report));
        return symlink(target, path);
      }
      await writeFile(path, JSON.stringify(report));
      if (mode === "changed-copy") await writeFile(join(input.cwd, "apps/web/tests/e2e/site-quality.spec.ts"), "test(\"PRIVATE_CHANGED_TEST\");");
      if (mode === "changed-parent") {
        await rename(dirname(path), dirname(path) + "-original");
        await symlink(dirname(path) + "-original", dirname(path), "dir");
      }
    });
    assert.deepEqual(diagnostics, { status: mode === "absent" ? "absent" : "refused" }, mode);
  }
});

test("application environment preview reports refuse replacement and incomplete reads", async context => {
  for (const mutation of ["replace", "truncate", "remove"]) {
    let closed = false;
    const { diagnostics } = await failPreviewWithReport(context, async ({ report, input }) => {
      await writeFile(input.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
    }, {
      openReport: async (path, flags) => {
        const handle = await open(path, flags);
        return {
          stat: () => handle.stat(),
          read: async (...arguments_) => {
            if (mutation === "truncate") await writeFile(path, "");
            const result = await handle.read(...arguments_);
            if (mutation === "replace") {
              const content = await readFile(path);
              await rename(path, path + ".original");
              await writeFile(path, content);
            }
            if (mutation === "remove") await rm(path);
            return result;
          },
          close: async () => { closed = true; await handle.close(); },
        };
      },
    });
    assert.equal(closed, true, mutation);
    assert.deepEqual(diagnostics, { status: "refused" }, mutation);
  }
});

test("application environment preview reporting preserves an existing private report before execution", async context => {
  const { diagnostics, owner, previewInput } = await failPreviewWithReport(context, async () => {}, {
    beforeCommand: async (input, owner) => {
      if (input.arguments[0] === "--version") await writeFile(join(owner.path, "development-support/preview-results.json"), "preserved-private-evidence");
    },
  });
  assert.deepEqual(diagnostics, { status: "refused" });
  assert.deepEqual(previewInput.arguments, ["--dir", "apps/web", "run", "test:e2e:preview"]);
  assert.equal(previewInput.environment.PLAYWRIGHT_JSON_OUTPUT_FILE, undefined);
  assert.equal(previewInput.environment.PLAYWRIGHT_HTML_OPEN, undefined);
  assert.equal(await readFile(join(owner.path, "development-support/preview-results.json"), "utf8"), "preserved-private-evidence");
});
