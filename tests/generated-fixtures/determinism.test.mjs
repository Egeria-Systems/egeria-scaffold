import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import {
  contractForGeneratedProject,
  generatedFixtureContracts,
  generatedFixtureShardIdentifiers,
  inspectGeneratedFixture,
  verifyGeneratedProject,
  withCurrentGeneratedFixture,
} from "../../scripts/verify-generated-skeletons.mjs";
import { cleanupOwnedDirectory, readPathIdentity } from "../../scripts/lib/isolated-process.mjs";
import { readArchivedGeneratedFixture, requestForFixture } from "../helpers/installed-fixture-ancestor.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const cliEntry = resolve(repositoryRoot, "apps/cli/dist/index.js");
const core = await import(
  pathToFileURL(resolve(repositoryRoot, "packages/builder-core/dist/index.js"))
);
const { parseDocument } = createRequire(resolve(repositoryRoot, "packages/builder-core/package.json"))("yaml");
const maximumOutputBytes = 1024 * 1024;
const commandTimeoutMilliseconds = 45 * 60 * 1000;
const codePointCompare = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

const childEnvironment = Object.fromEntries(
  ["PATH", "LANG", "SystemRoot", "ComSpec", "PATHEXT"]
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]),
);

async function pathExists(path) {
  try {
    await readdir(path);
    return true;
  } catch {
    return false;
  }
}

async function snapshotTree(root, includeModes = false) {
  const snapshot = [];

  async function visit(directory, relativeDirectory) {
    const entries = (await readdir(directory, { withFileTypes: true })).sort(
      (left, right) => codePointCompare(left.name, right.name),
    );

    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      const absolutePath = join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else {
        assert.equal(entry.isFile(), true, `non-regular fixture path: ${relativePath}`);
        const { mode } = await lstat(absolutePath);
        snapshot.push({
          path: relativePath,
          content: await readFile(absolutePath, "base64"),
          executable: (mode & 0o111) !== 0,
          ...(includeModes ? { mode: mode & 0o7777 } : {}),
        });
      }
    }
  }

  await visit(root, "");
  return snapshot.sort((left, right) => codePointCompare(left.path, right.path));
}

async function runCli(arguments_, creation) {
  const observe = process.env.EGERIA_KERNEL_WAIT_TIMINGS === "1" && arguments_[0] === "create" &&
    ["fixture-create", "provider-create"].includes(creation);
  const started = observe ? performance.now() : undefined;
  let succeeded = false;
  let execution;
  try {
    execution = await execFileAsync(
      process.execPath,
      [cliEntry, ...arguments_],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: childEnvironment,
        maxBuffer: maximumOutputBytes,
        shell: false,
        timeout: commandTimeoutMilliseconds,
        windowsHide: true,
      },
    );
    succeeded = true;
  } finally {
    if (observe) {
      console.log("EGERIA_KERNEL_WAIT " + creation + " ordinary " +
        (succeeded ? "success" : "refused-or-failed") + " " + Math.round(performance.now() - started));
    }
  }
  const { stdout, stderr } = execution;
  assert.equal(stderr, "");
  const lines = stdout.trimEnd().split("\n");
  assert.equal(lines.length, 1, stdout);
  return JSON.parse(lines[0]);
}

async function assertReadOnlyAgreement(directory, before) {
  const inference = await runCli(["infer", "--directory", directory]);
  assert.equal(inference.ok, true);
  assert.equal(inference.command, "infer");
  assert.equal(inference.result.state.kind, "valid");
  assert.ok(
    inference.result.capabilities.every(
      ({ category }) => category === "confirmed",
    ),
  );
  assert.ok(
    inference.result.surfaces.every(({ status }) =>
      ["confirmed", "application-owned"].includes(status),
    ),
  );

  const doctor = await runCli(["doctor", "--directory", directory]);
  assert.deepEqual(doctor, {
    ok: true,
    command: "doctor",
    result: { healthy: true, diagnostics: [] },
  });

  const difference = await runCli(["diff", "--directory", directory]);
  assert.deepEqual(difference, {
    ok: true,
    command: "diff",
    result: { equal: true, differences: [] },
  });
  assert.deepEqual(await snapshotTree(directory), before);
}

function assertPortablePublicLockfile(lockfile) {
  assert.doesNotMatch(
    lockfile,
    /^\s+(?:specifier|version):\s+(?:file|link|workspace):/mu,
  );
  assert.doesNotMatch(
    lockfile,
    /^\s+['"]?(?:file|link|workspace):/mu,
  );
  assert.doesNotMatch(lockfile, /(?:^|[{,]\s*)tarball:/mu);
  assert.match(lockfile, /@egeria-systems\/standards@0\.3\.0/u);
  assert.match(lockfile, /@egeria-systems\/observability@0\.3\.0/u);
  assert.match(lockfile, /@axe-core\/playwright@4\.12\.1/u);
  assert.match(lockfile, /@playwright\/test@1\.62\.1/u);
  assert.match(lockfile, /@testing-library\/dom@10\.4\.1/u);
  assert.match(lockfile, /@testing-library\/jest-dom@7\.0\.1/u);
  assert.match(lockfile, /@testing-library\/react@16\.3\.2/u);
  assert.match(lockfile, /@testing-library\/user-event@14\.6\.3/u);
  assert.match(lockfile, /@vitejs\/plugin-react@6\.0\.5/u);
  assert.match(lockfile, /jsdom@30\.0\.1/u);
  assert.match(lockfile, /vitest@5\.0\.3/u);
  assert.match(lockfile, /raw-loader@4\.0\.2/u);
  assert.match(lockfile, /@tailwindcss\/postcss@4\.3\.3/u);
  assert.match(lockfile, /postcss@8\.5\.26/u);
  assert.match(lockfile, /tailwindcss@4\.3\.3/u);
}

test("current security fixtures declare corrected Next with matching installed fingerprints", async () => {
  for (const fixture of generatedFixtureContracts) {
    const root = resolve(repositoryRoot, fixture.relativeRoot);
    const manifest = JSON.parse(await readFile(join(root, "apps/web/package.json"), "utf8"));
    const state = core.installedStateSchema.parse(JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8")));
    assert.equal(manifest.dependencies.next, "16.5.2", fixture.identifier);
    assert.equal(state.managedSurfaces.find(surface => surface.identifier === "builder-web-package-next").fingerprint, core.fingerprintJsonValue(manifest.dependencies.next), fixture.identifier);
    await inspectGeneratedFixture(root, fixture.identifier);
  }
});

test("retained fixtures still render every original application byte using installed controls", async context => {
  const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-archived-fixtures-")));
  context.after(() => rm(owner, { recursive: true, force: true }));
  for (const { identifier } of generatedFixtureContracts) {
    const root = join(owner, identifier);
    const files = await readArchivedGeneratedFixture(identifier);
    for (const [path, content] of files) {
      const destination = join(root, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, content, { flag: "wx" });
    }
    const expected = [...files].map(([path, content]) => ({
      path,
      content: Buffer.from(content).toString("base64"),
      executable: false,
    }));
    assert.deepEqual(await snapshotTree(root), expected, identifier);
    await assertReadOnlyAgreement(root, expected);
  }
});

test("representative current app fixtures retain exact descriptor ownership, production-site output and workflow ordering", async () => {
  for (const { identifier } of generatedFixtureContracts.filter(({ profile }) => profile === "app")) {
    await withCurrentGeneratedFixture(identifier, async (root, fixture) => {
      const rendered = await core.renderSkeleton(requestForFixture(fixture));
      assert.equal(rendered.ok, true);
      for (const { path, content } of rendered.value.files) {
        assert.deepEqual(await readFile(join(root, path)), Buffer.from(content), path);
      }
      assert.deepEqual(
        [...rendered.value.files.map(({ path }) => path), ".egeria/project.yaml", ".egeria/state.json", ".egeria/migrations.jsonl", "pnpm-lock.yaml"].sort(codePointCompare),
        fixture.expectedFiles,
      );
      const state = core.installedStateSchema.parse(JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8")));
      assert.deepEqual(state.origin, { profile: "app", recipeVersion: "0.3.0" });
      assert.equal(state.managedSurfaces.length, rendered.value.surfaces.length + 3);
      for (const surface of rendered.value.surfaces) {
        const installed = state.managedSurfaces.find(({ identifier }) => identifier === surface.identifier);
        assert.ok(installed, surface.identifier);
        for (const key of ["owner", "path", "ownership", "fingerprintTarget", "mergeStrategy"]) {
          assert.deepEqual(installed[key], surface[key], `${surface.identifier}: ${key}`);
        }
      }
      const foundation = rendered.value.resolved.capabilities.find(({ identifier }) => identifier === "app-foundation");
      assert.equal(foundation.managedSurfaces.length, 18 + 2, "eighteen files and two package members");
      assert.deepEqual(foundation.managedSurfaces.filter(({ fingerprintTarget }) => fingerprintTarget.kind === "json-value")
        .map(({ fingerprintTarget }) => fingerprintTarget.pointer).sort(), ["/dependencies/effect", "/scripts/test:integration:cloudflare"]);
      const recipe = fixture.expectedApplicationPersistenceVersion ? "app-0.2.7-persistence" : "app-0.3.0";
      const seed = `packages/builder-core/lockfiles/web-recipe-${recipe}-next-16.5.2/pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml`;
      assert.deepEqual(await readFile(join(root, "pnpm-lock.yaml")), await readFile(resolve(repositoryRoot, seed)));
      const wrangler = JSON.parse(await readFile(join(root, "apps/web/wrangler.jsonc"), "utf8"));
      assert.ok(wrangler.compatibility_flags.includes("enable_request_signal"));
      assert.equal(state.managedSurfaces.find(({ path }) => path === "apps/web/wrangler.jsonc").owner.identifier, "deployment-cloudflare");
      for (const path of [".github/workflows/quality.yml", ".github/workflows/deploy.yml"]) {
        const document = parseDocument(await readFile(join(root, path), "utf8"));
        assert.deepEqual(document.errors, []);
        const jobs = document.toJS().jobs;
        const local = path.endsWith("quality.yml") ? jobs.verify : jobs["verify-source"];
        assert.equal(local.env.APPLICATION_ENVIRONMENT, "development");
        assert.equal(local.env.NEXT_PUBLIC_SITE_URL, "http://localhost:3000");
        const commands = local.steps.flatMap(({ run }) => run?.split("\n").map(line => line.trim()).filter(Boolean) ?? []);
        const integration = commands.indexOf("pnpm --dir apps/web run --if-present test:integration:cloudflare");
        const build = commands.indexOf("pnpm --dir apps/web exec opennextjs-cloudflare build --skipNextBuild");
        assert.ok(build >= 0 && integration > build);
        assert.equal(commands.filter(command => command === commands[integration]).length, 1);
        for (const target of path.endsWith("deploy.yml") ? ["staging", "production"] : []) {
          const steps = jobs[target].steps;
          const record = steps.findIndex(({ run }) => run?.includes("check:prepared-artifact record"));
          const deploy = steps.findIndex(({ run }) => run?.includes("opennextjs-cloudflare deploy ") && run.includes(`--env ${target}`));
          assert.ok(record >= 0 && deploy > record);
          assert.ok(steps[deploy].run.includes("check:prepared-artifact verify"));
          assert.equal(jobs[target].env.APPLICATION_ENVIRONMENT, target);
        }

      }
      await assertReadOnlyAgreement(root, await snapshotTree(root));
    });
  }
});

test("compiled project generation matches every committed fixture identifier", async (context) => {
  const selectedIdentifiers = generatedFixtureShardIdentifiers(process.env.EGERIA_GENERATED_FIXTURE_SHARD);
  for (const identifier of ["app", "app-all-optional-integrations", "app-persistence"]) {
    assert.equal(
      await pathExists(resolve(repositoryRoot, generatedFixtureContracts.find(contract => contract.identifier === identifier).relativeRoot)),
      true,
      `representative app fixture is absent: ${identifier}`,
    );
  }
  for (const fixtureCase of generatedFixtureContracts) {
    assert.equal(
      await pathExists(resolve(repositoryRoot, fixtureCase.relativeRoot)),
      true,
      `committed fixture is absent: ${fixtureCase.relativeRoot}`,
    );
  }

  const owner = await mkdtemp(join(tmpdir(), "egeria-fixture-determinism-"));

  try {
    for (const identifier of selectedIdentifiers) {
      const fixtureCase = contractForGeneratedProject(identifier);
      let fixtureFailure;
      await context.test(fixtureCase.identifier, async () => {
        try {
          const generatedRoots = [
            join(owner, `${fixtureCase.identifier}-first`),
            join(owner, `${fixtureCase.identifier}-second`),
          ];
          const generatedSnapshots = [];

          for (const destination of generatedRoots) {
            const created = await runCli([
              "create",
              ...fixtureCase.createArguments,
              "--directory",
              destination,
            ], "fixture-create");
            assert.deepEqual(created, {
              ok: true,
              command: "create",
              destination: await realpath(destination),
              profile: fixtureCase.profile,
              capabilities: fixtureCase.expectedCapabilities,
            });

            const snapshot = await snapshotTree(destination);
            assert.deepEqual(
              snapshot.map(({ path }) => path),
              fixtureCase.expectedFiles,
            );
            assert.equal(snapshot.length, fixtureCase.expectedFiles.length);

            const state = JSON.parse(
              await readFile(join(destination, ".egeria/state.json"), "utf8"),
            );
            assert.equal(state.schemaVersion, "2.0.0");
            assert.equal(state.projectSchemaVersion, "2.0.0");
            assert.deepEqual(
              state.installedCapabilities.map(({ identifier }) => identifier),
              fixtureCase.expectedCapabilities,
            );
            assert.equal(
              state.origin.recipeVersion,
              fixtureCase.expectedRecipeVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "observability",
              )?.version,
              fixtureCase.expectedObservabilityVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "standards",
              )?.version,
              fixtureCase.expectedStandardsVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "content-files",
              )?.version,
              fixtureCase.expectedContentFilesVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "section-composition",
              )?.version,
              fixtureCase.expectedSectionCompositionVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "deployment-cloudflare",
              )?.version,
              fixtureCase.expectedDeploymentCloudflareVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "site-routing",
              )?.version ?? null,
              fixtureCase.expectedSiteRoutingVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "booking-calendly",
              )?.version ?? null,
              fixtureCase.expectedBookingCalendlyVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "analytics",
              )?.version ?? null,
              fixtureCase.expectedAnalyticsVersion,
            );
            assert.equal(
              state.installedCapabilities.find(
                ({ identifier }) => identifier === "multilingual",
              )?.version ?? null,
              fixtureCase.expectedMultilingualVersion,
            );
            assert.equal(
              state.managedSurfaces.length,
              fixtureCase.expectedSurfaces,
            );
            assert.equal(
              state.installedCapabilities.find(({ identifier }) => identifier === "app-foundation")?.version ?? null,
              fixtureCase.expectedAppFoundationVersion ?? null,
            );
            assert.equal(
              state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence")?.version ?? null,
              fixtureCase.expectedApplicationPersistenceVersion ?? null,
            );
            assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "transactional-email-resend")?.version ?? null, fixtureCase.expectedTransactionalEmailVersion ?? null);
            assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "contact-form-web3forms")?.version ?? null, fixtureCase.expectedContactFormVersion ?? null);
            assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "background-job-delivery")?.version ?? null, fixtureCase.expectedBackgroundJobVersion ?? null);
            const projectConfiguration = await readFile(
              join(destination, ".egeria/project.yaml"),
              "utf8",
            );
            const parsedProject = core.parseProjectYaml(projectConfiguration);
            assert.equal(parsedProject.ok, true, JSON.stringify(parsedProject.issues));
            assert.deepEqual(
              parsedProject.value.capabilitySettings,
              fixtureCase.expectedCapabilitySettings,
            );
            assert.deepEqual(state.lastSuccessfulVerification.checks, [
              "contracts",
              "pre-state-inference",
              "lockfile",
              "frozen-install",
              "lint",
              ...(fixtureCase.expectedApplicationPersistenceVersion ? ["cloudflare-types"] : []),
              "typecheck",
              "unit-tests",
              "component-tests",
              "next-build",
              "opennext-build",
              ...(fixtureCase.expectedAppFoundationVersion ? ["worker-integration"] : []),
              ...(fixtureCase.expectedApplicationPersistenceVersion ? ["binding-integration"] : []),
              "post-state-inference",
            ]);

            const lockfile = await readFile(
              join(destination, "pnpm-lock.yaml"),
              "utf8",
            );
            assertPortablePublicLockfile(lockfile);
            await assertReadOnlyAgreement(destination, snapshot);
            generatedSnapshots.push(snapshot);
          }

          assert.deepEqual(generatedSnapshots[1], generatedSnapshots[0]);
          const committedSnapshot = await snapshotTree(resolve(repositoryRoot, fixtureCase.relativeRoot));
          assert.deepEqual(committedSnapshot, generatedSnapshots[0]);
          context.diagnostic(
            `${fixtureCase.identifier}: ${committedSnapshot.length} byte-stable files`,
          );
        } catch (error) {
          fixtureFailure = { error };
          throw error;
        }
      });
      if (fixtureFailure) {
        throw fixtureFailure.error;
      }
    }
  } finally {
    await rm(owner, { recursive: true, force: true });
  }
});

test("generated app enforces the installed released provider boundaries", async (context) => {
  const selected = generatedFixtureShardIdentifiers(process.env.EGERIA_GENERATED_FIXTURE_SHARD);
  if (!selected.includes(generatedFixtureContracts[2].identifier)) {
    context.skip("The released provider boundary runs on the shard containing the third fixture.");
    return;
  }

  const identifier = "app-provider-boundaries";
  const contract = contractForGeneratedProject(identifier);
  const lockfileFixture = contractForGeneratedProject("app-persistence-email");
  const expectedLockfile = await readFile(resolve(repositoryRoot, lockfileFixture.relativeRoot, "pnpm-lock.yaml"));
  const expectedLockFingerprint = createHash("sha256").update(expectedLockfile).digest("hex");
  const capabilities = [
    ["standards", "0.12.0"],
    ["deployment-cloudflare", "0.14.1"],
    ["content-files", "0.4.0"],
    ["section-composition", "0.3.0"],
    ["observability", "0.4.0"],
    ["app-foundation", "0.3.0"],
    ["site-routing", "0.5.0"],
    ["multilingual", "0.1.1"],
    ["application-persistence", "0.2.0"],
    ["transactional-email-resend", "0.2.0"],
  ];
  const selectedCapabilities = capabilities.map(([name]) => name);
  assert.equal(generatedFixtureContracts.some(fixture => fixture.identifier === identifier), false);
  assert.deepEqual(contract.expectedCapabilities, selectedCapabilities);
  assert.equal(contract.expectedFiles.length, 157);
  assert.equal(contract.expectedSurfaces, 221);
  const rendered = await core.renderSkeleton(requestForFixture(contract));
  assert.equal(rendered.ok, true, JSON.stringify(rendered.issues));
  assert.deepEqual(rendered.value.resolved.capabilities.map(({ identifier, version }) => [identifier, version]), capabilities);
  assert.equal(rendered.value.surfaces.length, 218);

  const cli = await lstat(cliEntry);
  assert.equal(cli.isFile(), true, "The compiled CLI is invoked by Node.");
  const owner = await readPathIdentity(await realpath(await mkdtemp(join(tmpdir(), "egeria-released-provider-boundaries-"))));
  const roots = [join(owner.path, "first"), join(owner.path, "second")];
  const snapshots = [];
  try {
    for (const root of roots) {
      await assert.rejects(lstat(root), { code: "ENOENT" });
      assert.deepEqual(await runCli(["create", ...contract.createArguments, "--directory", root], "provider-create"), {
        ok: true,
        command: "create",
        destination: await realpath(root),
        profile: "app",
        capabilities: selectedCapabilities,
      });
      const snapshot = await snapshotTree(root, true);
      assert.deepEqual(snapshot.map(({ path }) => path), contract.expectedFiles);
      for (const { path, content } of rendered.value.files) {
        assert.deepEqual(await readFile(join(root, path)), Buffer.from(content), path);
      }
      const project = core.parseProjectYaml(await readFile(join(root, ".egeria/project.yaml"), "utf8"));
      assert.equal(project.ok, true, JSON.stringify(project.issues));
      assert.deepEqual(project.value.selectedCapabilities, selectedCapabilities);
      assert.deepEqual(project.value.capabilitySettings, {});
      const state = core.installedStateSchema.parse(JSON.parse(await readFile(join(root, ".egeria/state.json"), "utf8")));
      assert.deepEqual(state.installedCapabilities.map(({ identifier, version }) => [identifier, version]), capabilities);
      assert.deepEqual(state.origin, { profile: "app", recipeVersion: "0.3.0" });
      assert.equal(state.managedSurfaces.length, 221);
      assert.equal((await readFile(join(root, ".egeria/migrations.jsonl"))).length, 0);
      const lock = await readFile(join(root, "pnpm-lock.yaml"), "utf8");
      assertPortablePublicLockfile(lock);
      assert.equal(createHash("sha256").update(lock).digest("hex"), expectedLockFingerprint);
      snapshots.push(snapshot);
    }
    assert.deepEqual(snapshots[1], snapshots[0]);

    const reportAudit = process.env.EGERIA_REPORT_DEPENDENCY_AUDIT === "true";
    const verification = await verifyGeneratedProject(roots[0], identifier, undefined,
      reportAudit ? { includeVisual: false, reportAudit: true } : undefined);
    if (reportAudit) {
      assert.equal(verification.checks.includes("dependency-audit"), false);
      assert.deepEqual(verification.auditDispositions.map(audit => audit.fixture), [identifier]);
      assert.ok(["no-findings", "findings", "incomplete"].includes(verification.auditDispositions[0].status));
    } else assert.ok(verification.checks.includes("dependency-audit"));
    assert.equal(verification.ok, true);
    assert.deepEqual(verification.fixtures, [identifier]);
    assert.deepEqual(verification.workerIntegration, { executed: [identifier], skipped: [] });
    assert.deepEqual(verification.bindingIntegration, { executed: [identifier], skipped: [] });
    assert.deepEqual(verification.appBuildEvidence.map(evidence => [evidence.fixture, evidence.effect.version]), [[identifier, "4.0.0-rc.112"]]);
    for (const check of ["frozen-install", "peer-dependencies", "registry-signatures", "lint",
      "cloudflare-types", "typecheck", "unit-tests", "component-tests", "next-build", "opennext-build"]) {
      assert.ok(verification.checks.includes(check), check);
    }
    context.diagnostic(JSON.stringify({ pristine: verification, matchingFiles: snapshots[0].length }));

    const disposable = join(owner.path, "released-consumer");
    await cp(roots[1], disposable, { recursive: true, errorOnExist: true, force: false });
    assert.deepEqual(await snapshotTree(disposable, true), snapshots[1]);
    const probePath = join(disposable, "apps/web/src/domain/unadmitted-probe.ts");
    await writeFile(probePath, "export {};\n", { flag: "wx" });
    await assert.rejects(verifyGeneratedProject(disposable, identifier), { code: "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT" });
    await rm(probePath);
    assert.deepEqual(await snapshotTree(disposable, true), snapshots[1]);

    const { verifyReleasedProviderBoundaries, verifyPackedProviderBoundaries } = await import("./support/provider-boundary-probes.mjs");
    const probeInput = {
      repositoryRoot,
      owner: owner.path,
      contract,
      diagnostic: value => context.diagnostic(JSON.stringify(value)),
    };
    await verifyReleasedProviderBoundaries({ ...probeInput, root: disposable });
    const packed = join(owner.path, "packed-consumer");
    await cp(roots[1], packed, { recursive: true, errorOnExist: true, force: false });
    assert.deepEqual(await snapshotTree(packed, true), snapshots[1]);
    await verifyPackedProviderBoundaries({ ...probeInput, root: packed });
  } finally {
    try {
      for (const [index, expected] of snapshots.entries()) {
        assert.deepEqual(await snapshotTree(roots[index], true), expected);
      }
    } finally {
      assert.equal(await cleanupOwnedDirectory(owner), true);
    }
  }
});
