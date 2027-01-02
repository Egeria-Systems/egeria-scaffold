import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import test from "node:test";

import { inspectDependencyAuditInputs, isPassingDependencyAudit, reportDependencyAudit, runDependencyAudit } from "../../scripts/lib/dependency-audit.mjs";
import { generatedFixtureContracts } from "../../scripts/verify-generated-skeletons.mjs";
import { createApplicationEnvironmentRenderingContext, renderSkeleton } from "../../packages/builder-core/dist/index.js";
import { createRecipeLockfileUrl, resolveRenderedRecipeLockfileVersion } from "../../packages/builder-core/dist/generation/recipe-lockfiles.js";
import { currentLegacyDependencyPolicy, currentMinimatchDependencyPolicy, currentNextDependencyPolicy, currentParse5DependencyPolicy, currentViteDependencyPolicy, previousDependencyPolicy, retainedReleasedDependencyPolicy } from "../../packages/builder-core/dist/generation/recipe-lockfile-versions.js";
import { packageVersionsFor, withCurrentDependencyPolicy, withStandardsView } from "../../packages/builder-core/dist/catalog/verified-package-versions.js";
import { readArchivedGeneratedFixture, requestForFixture } from "../helpers/installed-fixture-ancestor.mjs";

const instant = Date.parse("2026-11-18T16:00:00Z");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const dependencyCounts = { dependencies: 3, devDependencies: 2, optionalDependencies: 1, totalDependencies: 5 };

function reportFor(severity, advisoryId = "GHSA-fc5q-39xc-vjpf", packageName = "picomatch") {
  return {
    advisories: severity === undefined ? {} : {
      "1240992": {
        id: 1240992,
        github_advisory_id: advisoryId,
        module_name: packageName,
        severity,
        vulnerable_versions: "<=4.0.7",
        findings: [{ version: "4.0.7", dev: true, optional: false, bundled: false, paths: ["apps__web>vitest>picomatch"] }],
      },
    },
    metadata: {
      ...dependencyCounts,
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, ...(severity && { [severity]: 1 }) },
    },
  };
}

function raw(exitCode, report, overrides = {}) {
  return {
    exitCode, stdout: Buffer.from(JSON.stringify(report)), stderr: Buffer.alloc(0),
    signal: null, killed: false, operationalError: false, ...overrides,
  };
}

async function fixture(t, result, graph = null) {
  const directory = await mkdtemp(join(tmpdir(), "egeria-audit-contract-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const input = {
    executable: "pnpm", cwd: directory, environment: { LANG: "C", AUDIT_TEST_DIRECTORY: directory },
    timeout: 1234, artifactRoot: join(directory, "receipts"),
  };
  const adapters = {
    now: () => instant,
    inspectInputs: async () => ({ graph, fingerprint: "unchanged" }),
    runProcess: async arguments_ => {
      calls.push(arguments_);
      return result;
    },
  };
  return { directory, input, adapters, calls };
}

async function assertReceipt(input, disposition, result) {
  assert.equal(isAbsolute(disposition.artifactDirectory), false);
  const directory = resolve(input.artifactRoot, disposition.artifactDirectory);
  assert.equal(relative(input.artifactRoot, directory), disposition.artifactDirectory);
  assert.equal(dirname(directory), input.artifactRoot);
  assert.equal(JSON.stringify(disposition).includes(input.cwd), false);
  assert.deepEqual(await readFile(join(directory, "stdout")), result.stdout);
  assert.deepEqual(await readFile(join(directory, "stderr")), result.stderr);
  const process = JSON.parse(await readFile(join(directory, "process.json")));
  assert.equal(process.exitCode, result.exitCode);
  assert.equal(process.stdoutSha256, digest(result.stdout));
  assert.equal(process.stderrSha256, digest(result.stderr));
  const receiptName = disposition.status === "refused" ? "failure.json" : "disposition.json";
  const receipt = JSON.parse(await readFile(join(directory, receiptName)));
  assert.equal(receipt.status, disposition.status);
  assert.equal(receipt.rawExitCode, result.exitCode);
}

test("CI reports every severity on an unrecognized graph without issuing strict evidence", async t => {
  const warning = t.mock.method(console, "warn", () => {});
  for (const severity of [undefined, "info", "low", "moderate", "high", "critical"]) {
    const report = reportFor(severity, "GHSA-1234-abcd-5678", "@example/future");
    const result = raw(severity ? 1 : 0, report);
    const { input, adapters, calls } = await fixture(t, result);
    const summaryPath = join(input.cwd, "summary");
    const disposition = await reportDependencyAudit({ ...input, summaryPath }, adapters);
    assert.equal(warning.mock.callCount(), severity ? 1 : 0);
    if (severity) assert.match(warning.mock.calls[0].arguments[0], /^::warning::Dependency audit findings.*GHSA-1234-abcd-5678/u);
    warning.mock.resetCalls();
    assert.equal(disposition.status, severity ? "findings" : "no-findings");
    assert.equal(isPassingDependencyAudit(disposition), false);
    assert.equal(disposition.rawExitCode, result.exitCode);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].arguments, ["audit", "--audit-level", "info", "--json"]);
    assert.ok(calls[0].timeout > 0 && calls[0].timeout <= input.timeout);
    const directory = join(input.artifactRoot, disposition.artifactDirectory);
    const receipt = JSON.parse(await readFile(join(directory, "process.json")));
    assert.equal(receipt.stdoutSha256, digest(result.stdout));
    assert.equal(receipt.exitCode, result.exitCode);
    assert.equal(receipt.fingerprint, "unchanged");
    const summary = await readFile(summaryPath, "utf8");
    assert.ok(summary.includes(disposition.artifactDirectory));
    assert.ok(summary.includes("unchanged"));
    if (severity) {
      for (const field of ["@example/future", "4.0.7", severity, "GHSA-1234-abcd-5678"]) assert.ok(summary.includes(field), field);
    } else assert.match(summary, /no findings/i);
  }
});

test("CI distinguishes incomplete reports from clean scans and keeps diagnostics bounded", async t => {
  const warning = t.mock.method(console, "warn", () => {});
  const privateText = "PRIVATE_DIAGNOSTIC\n::error::forged";
  for (const result of [
    raw(1, { error: privateText }, { stderr: Buffer.from(privateText) }),
    raw(0, reportFor(), { stdout: Buffer.from("{") }),
    raw(null, {}, { signal: "SIGKILL", killed: true, operationalError: true }),
    raw(1, reportFor("critical", "GHSA-1234-abcd-5678", privateText)),
    raw(2, reportFor()),
  ]) {
    const { input, adapters } = await fixture(t, result);
    const summaryPath = join(input.cwd, "summary");
    const disposition = await reportDependencyAudit({ ...input, summaryPath }, adapters);
    assert.equal(disposition.status, "incomplete");
    assert.equal(disposition.rawExitCode, result.exitCode);
    const summary = await readFile(summaryPath, "utf8");
    assert.match(summary, /audit incomplete/i);
    assert.match(warning.mock.calls.at(-1).arguments[0], /^::warning::Dependency audit incomplete/u);
    assert.doesNotMatch(summary + warning.mock.calls.at(-1).arguments[0], /PRIVATE_DIAGNOSTIC|::error::|no findings/u);
    const contents = await readdir(join(input.artifactRoot, disposition.artifactDirectory));
    assert.deepEqual(contents.sort(), ["disposition.json", "process.json"]);
    const directory = join(input.artifactRoot, disposition.artifactDirectory);
    const receipt = JSON.parse(await readFile(join(directory, "process.json")));
    assert.equal(receipt.signal, result.signal);
    assert.equal(receipt.stderrSha256, digest(result.stderr));
    assert.equal(JSON.parse(await readFile(join(directory, "disposition.json"))).status, "incomplete");
  }
});

test("CI warns about changed inputs and reporting failures without granting a pass", async t => {
  const warning = t.mock.method(console, "warn", () => {});
  const { input, adapters } = await fixture(t, raw(0, reportFor()));
  const summaryPath = join(input.cwd, "summary");
  let reads = 0;
  const changed = await reportDependencyAudit({ ...input, summaryPath }, {
    ...adapters, inspectInputs: async () => ({ fingerprint: String(++reads), graph: null }),
  });
  assert.equal(changed.status, "incomplete");
  assert.equal(changed.rawExitCode, 0);
  const missing = await reportDependencyAudit({ ...input, summaryPath, artifactRoot: summaryPath }, adapters);
  assert.equal(missing.status, "incomplete");
  const summaryFailure = await reportDependencyAudit({ ...input, summaryPath: input.cwd }, adapters);
  assert.equal(summaryFailure.status, "incomplete");
  assert.equal(summaryFailure.rawExitCode, 0);
  const saved = join(input.artifactRoot, summaryFailure.artifactDirectory, "disposition.json");
  assert.deepEqual(JSON.parse(await readFile(saved)), summaryFailure);
  assert.equal(warning.mock.callCount(), 3);
});

for (const unavailable of ["process.json", "disposition.json"]) {
  test(`CI retains verified findings in the summary when ${unavailable} cannot be written`, async t => {
    const warning = t.mock.method(console, "warn", () => {});
    const { input, adapters } = await fixture(t, raw(1, reportFor("critical")));
    const summaryPath = join(input.cwd, "summary");
    const result = await reportDependencyAudit({ ...input, summaryPath }, {
      ...adapters,
      async runProcess(command) {
        const [directory] = await readdir(input.artifactRoot);
        await writeFile(join(input.artifactRoot, directory, unavailable), "existing");
        return adapters.runProcess(command);
      },
    });
    assert.equal(result.status, "incomplete");
    assert.equal(result.rawExitCode, 1);
    assert.match(warning.mock.calls[0].arguments[0], /audit incomplete.*critical GHSA-fc5q-39xc-vjpf/u);
    assert.match(await readFile(summaryPath, "utf8"), /audit incomplete.*critical GHSA-fc5q-39xc-vjpf/u);
    const directory = join(input.artifactRoot, result.artifactDirectory);
    assert.equal(await readFile(join(directory, unavailable), "utf8"), "existing");
    if (unavailable === "process.json") {
      assert.deepEqual(JSON.parse(await readFile(join(directory, "disposition.json"))), result);
    }
  });
}

test("a valid audit runs without an exception policy or registry metadata adapter", async t => {
  const result = raw(0, reportFor());
  const { input, adapters, calls } = await fixture(t, result);
  const disposition = await runDependencyAudit(input, adapters);
  assert.equal(disposition.status, "passed");
  assert.equal(disposition.rawExitCode, 0);
  assert.equal(disposition.thresholdExitCode, 0);
  assert.deepEqual(calls, [{
    executable: "pnpm", arguments: ["audit", "--audit-level", "info", "--json"],
    cwd: input.cwd, environment: input.environment, timeout: input.timeout,
  }]);
  await assertReceipt(input, disposition, result);
});

for (const severity of ["info", "low"]) {
  test("a complete " + severity + " audit preserves the native exit and passes the threshold", async t => {
    const result = raw(1, reportFor(severity));
    const { input, adapters } = await fixture(t, result);
    const disposition = await runDependencyAudit(input, adapters);
    assert.equal(disposition.rawExitCode, 1);
    assert.equal(disposition.thresholdExitCode, 0);
    assert.equal(disposition.status, "passed");
    await assertReceipt(input, disposition, result);
  });
}

test("blocking findings retain failed evidence, including the formerly reviewed advisories", async t => {
  const reports = [
    reportFor("moderate", "GHSA-abcd-1234-efgh", "synthetic"),
    reportFor("high", "GHSA-vfj7-8cjw-p6xm", "braces"),
    reportFor("high"),
    reportFor("critical", "GHSA-abcd-1234-efgh", "synthetic"),
  ];
  for (const report of reports) {
    const result = raw(1, report);
    const { input, adapters } = await fixture(t, result);
    let disposition;
    await assert.rejects(runDependencyAudit(input, adapters), error => {
      assert.equal(error.message, "DEPENDENCY_AUDIT_FAILED");
      disposition = error.auditDisposition;
      assert.equal(disposition.status, "refused");
      return true;
    });
    await assertReceipt(input, disposition, result);
  }
});

test("malformed reports, inconsistent counts and native failures refuse approval", async t => {
  const mismatchedCounts = reportFor("low");
  mismatchedCounts.metadata.vulnerabilities.low = 0;
  const duplicatedFindingPath = reportFor("low");
  const [finding] = duplicatedFindingPath.advisories["1240992"].findings;
  finding.paths.push(finding.paths[0]);
  for (const result of [
    raw(0, reportFor("low")),
    raw(1, reportFor()),
    raw(1, mismatchedCounts),
    raw(1, duplicatedFindingPath),
    raw(0, reportFor(), { stdout: Buffer.from("{") }),
    raw(0, reportFor(), { stderr: Buffer.from("unexpected native diagnostic") }),
    raw(2, reportFor()), raw(0, reportFor(), { operationalError: true }),
    raw(0, reportFor(), { signal: "SIGTERM" }), raw(0, reportFor(), { killed: true }),
  ]) {
    const { input, adapters } = await fixture(t, result);
    await assert.rejects(runDependencyAudit(input, adapters), /DEPENDENCY_AUDIT_FAILED/);
  }
});

test("known graph counts still reject an otherwise valid audit", async t => {
  const report = reportFor();
  const graph = { id: "portfolio", dependencyCounts: { ...dependencyCounts, devDependencies: 1 } };
  const { input, adapters } = await fixture(t, raw(0, report), graph);
  await assert.rejects(runDependencyAudit(input, adapters), /DEPENDENCY_AUDIT_FAILED/);
});

test("current and retained generated graphs bind their counts and reject blocking advisories", async t => {
  const previousSuffix = "-minimatch-11.0.8-ws-8.23.0-terser-5.51.3";
  const currentSuffix = "-cross-spawn-7.1.1";
  const releasedSuffix = "-standards-0.3.0";
  const renewedSuffix = releasedSuffix + "-semver-6.3.2-7.8.6";
  const currentLegacySuffix = "-standards-0.1.0-semver-6.3.2-7.8.6";
  const viteReleasedSuffix = "-standards-0.3.0-vite-8.2.6";
  const viteLegacySuffix = "-standards-0.1.0-vite-8.2.6";
  const nextReleasedSuffix = "-standards-0.3.0-next-16.5.2";
  const nextLegacySuffix = "-standards-0.1.0-next-16.5.2";
  const parse5Suffix = "-parse5-8.1.1-minimatch-11.0.10";
  const minimatchSuffix = "-parse5-8.1.1-minimatch-11.0.25";
  const globSuffix = "-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3";
  const ids = new Set();
  for (const [family, dependencies, historicalDev, optionalDependencies, historicalTotal] of [
    ["portfolio", 321, 453, 180, 876], ["site", 321, 453, 180, 876], ["app", 325, 453, 188, 888],
    ["portfolio-email", 325, 453, 188, 888], ["app-persistence", 326, 485, 213, 921],
  ]) {
    const archived = await readArchivedGeneratedFixture(family);
    const contract = generatedFixtureContracts.find(row => row.identifier === family);
    const request = requestForFixture(contract);
    const legacyContext = withStandardsView(
      createApplicationEnvironmentRenderingContext(request.applicationPersistence === true, request.transactionalEmailResend === true),
      "legacy",
    );
    const legacyRequest = { ...request, packageVersions: packageVersionsFor(legacyContext.catalogSnapshot) };
    const previous = await renderSkeleton(legacyRequest, {
      ...legacyContext,
      retainDependencyPolicy: previousDependencyPolicy,
    });
    assert.equal(previous.ok, true, JSON.stringify(previous.issues));
    const previousWorkspace = previous.value.files.find(({ path }) => path === "pnpm-workspace.yaml")?.content;
    assert.ok(previousWorkspace);
    const previousLockfile = resolveRenderedRecipeLockfileVersion(previous.value);
    assert.ok(previousLockfile?.endsWith(previousDependencyPolicy));
    const legacy = await renderSkeleton(legacyRequest, legacyContext);
    assert.equal(legacy.ok, true, JSON.stringify(legacy.issues));
    const retainedWorkspace = legacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml")?.content;
    const legacyVersion = resolveRenderedRecipeLockfileVersion(legacy.value);
    assert.ok(retainedWorkspace);
    assert.ok(legacyVersion);
    const currentLegacy = await renderSkeleton(legacyRequest, {
      ...legacyContext, retainDependencyPolicy: currentLegacyDependencyPolicy,
    });
    assert.equal(currentLegacy.ok, true, JSON.stringify(currentLegacy.issues));
    const currentLegacyVersion = resolveRenderedRecipeLockfileVersion(currentLegacy.value);
    assert.equal(currentLegacyVersion, legacyVersion + currentLegacySuffix);
    const viteLegacy = await renderSkeleton(legacyRequest, {
      ...legacyContext, retainDependencyPolicy: currentViteDependencyPolicy,
    });
    assert.equal(viteLegacy.ok, true, JSON.stringify(viteLegacy.issues));
    const viteLegacyVersion = resolveRenderedRecipeLockfileVersion(viteLegacy.value);
    assert.equal(viteLegacyVersion, legacyVersion + viteLegacySuffix);
    const nextLegacy = await renderSkeleton(legacyRequest, {
      ...withCurrentDependencyPolicy(legacyContext), retainDependencyPolicy: currentNextDependencyPolicy,
    });
    const parse5Legacy = await renderSkeleton(legacyRequest, {
      ...withCurrentDependencyPolicy(legacyContext), retainDependencyPolicy: currentParse5DependencyPolicy,
    });
    assert.equal(parse5Legacy.ok, true, JSON.stringify(parse5Legacy.issues));
    const minimatchLegacy = await renderSkeleton(legacyRequest, {
      ...withCurrentDependencyPolicy(legacyContext), retainDependencyPolicy: currentMinimatchDependencyPolicy,
    });
    assert.equal(minimatchLegacy.ok, true, JSON.stringify(minimatchLegacy.issues));
    const freshLegacy = await renderSkeleton(legacyRequest, withCurrentDependencyPolicy(legacyContext));
    const freshReleased = await renderSkeleton(request);
    assert.equal(freshLegacy.ok, true, JSON.stringify(freshLegacy.issues));
    assert.equal(freshReleased.ok, true, JSON.stringify(freshReleased.issues));
    assert.equal(nextLegacy.ok, true, JSON.stringify(nextLegacy.issues));
    const nextLegacyVersion = resolveRenderedRecipeLockfileVersion(nextLegacy.value);
    assert.equal(nextLegacyVersion, legacyVersion.replace("-next-16.4.5", "-next-16.5.2") + "-standards-0.1.0");
    const nextReleasedVersion = legacyVersion.replace("-next-16.4.5", "-next-16.5.2") + "-standards-0.3.0";
    assert.equal(resolveRenderedRecipeLockfileVersion(parse5Legacy.value), nextLegacyVersion + parse5Suffix);
    assert.equal(resolveRenderedRecipeLockfileVersion(minimatchLegacy.value), nextLegacyVersion + minimatchSuffix);
    assert.equal(resolveRenderedRecipeLockfileVersion(freshLegacy.value), nextLegacyVersion + globSuffix);
    assert.equal(resolveRenderedRecipeLockfileVersion(freshReleased.value), nextReleasedVersion + globSuffix);
    const [previousLock, legacyLock, retainedReleasedLock, releasedLock, currentLegacyLock, viteReleasedLock, viteLegacyLock,
      nextReleasedLock, nextLegacyLock, parse5ReleasedLock, parse5LegacyLock, minimatchReleasedLock, minimatchLegacyLock, freshReleasedLock, freshLegacyLock] = await Promise.all([
      readFile(createRecipeLockfileUrl(previousLockfile)),
      readFile(createRecipeLockfileUrl(legacyVersion)),
      readFile(createRecipeLockfileUrl(legacyVersion + releasedSuffix + "-" + retainedReleasedDependencyPolicy)),
      readFile(createRecipeLockfileUrl(legacyVersion + releasedSuffix)),
      readFile(createRecipeLockfileUrl(currentLegacyVersion)),
      readFile(createRecipeLockfileUrl(legacyVersion + viteReleasedSuffix)),
      readFile(createRecipeLockfileUrl(viteLegacyVersion)),
      readFile(createRecipeLockfileUrl(nextReleasedVersion)),
      readFile(createRecipeLockfileUrl(nextLegacyVersion)),
      readFile(createRecipeLockfileUrl(nextReleasedVersion + parse5Suffix)),
      readFile(createRecipeLockfileUrl(nextLegacyVersion + parse5Suffix)),
      readFile(createRecipeLockfileUrl(nextReleasedVersion + minimatchSuffix)),
      readFile(createRecipeLockfileUrl(nextLegacyVersion + minimatchSuffix)),
      readFile(createRecipeLockfileUrl(nextReleasedVersion + globSuffix)),
      readFile(createRecipeLockfileUrl(nextLegacyVersion + globSuffix)),
    ]);
    const semverWorkspace = currentLegacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    const viteWorkspace = viteLegacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    const nextWorkspace = nextLegacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    const parse5Workspace = parse5Legacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    const minimatchWorkspace = minimatchLegacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    const newWorkspace = freshLegacy.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
    assert.deepEqual(newWorkspace, freshReleased.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content);
    assert.notDeepEqual(newWorkspace, nextWorkspace);
    const crossed = await fixture(t);
    for (const [lock, workspace] of [[currentLegacyLock, retainedWorkspace], [viteLegacyLock, semverWorkspace],
      [releasedLock, nextWorkspace], [viteReleasedLock, nextWorkspace], [nextLegacyLock, viteWorkspace], [nextReleasedLock, viteWorkspace],
      [nextReleasedLock, newWorkspace], [nextLegacyLock, newWorkspace], [freshReleasedLock, nextWorkspace], [freshLegacyLock, nextWorkspace],
      [parse5ReleasedLock, minimatchWorkspace], [minimatchReleasedLock, parse5Workspace],
      [minimatchReleasedLock, newWorkspace], [minimatchLegacyLock, newWorkspace],
      [freshReleasedLock, minimatchWorkspace], [freshLegacyLock, minimatchWorkspace]]) {
      await writeFile(join(crossed.directory, "pnpm-lock.yaml"), lock);
      await writeFile(join(crossed.directory, "pnpm-workspace.yaml"), workspace);
      assert.equal((await inspectDependencyAuditInputs(crossed.directory)).graph, null);
    }
    for (const [suffix, lock, workspace, countDelta, additionalOptionalDevDependencies = 0, nextGraph = false] of [
      ["", archived.get("pnpm-lock.yaml"), archived.get("pnpm-workspace.yaml"), 0],
      [previousSuffix, previousLock, previousWorkspace, 1],
      [currentSuffix, legacyLock, retainedWorkspace, 1],
      [releasedSuffix, retainedReleasedLock, retainedWorkspace, -10],
      [renewedSuffix, releasedLock, semverWorkspace, -10],
      [currentLegacySuffix, currentLegacyLock, semverWorkspace, 1],
      [viteReleasedSuffix, viteReleasedLock, viteWorkspace, -10, 5],
      [viteLegacySuffix, viteLegacyLock, viteWorkspace, 1, 5],
      [nextReleasedSuffix, nextReleasedLock, nextWorkspace, -10, 5, true],
      [nextLegacySuffix, nextLegacyLock, nextWorkspace, 1, 5, true],
      [nextReleasedSuffix + parse5Suffix, parse5ReleasedLock, parse5Workspace, -10, 5, true],
      [nextLegacySuffix + parse5Suffix, parse5LegacyLock, parse5Workspace, 1, 5, true],
      [nextReleasedSuffix + minimatchSuffix, minimatchReleasedLock, minimatchWorkspace, -10, 5, true],
      [nextLegacySuffix + minimatchSuffix, minimatchLegacyLock, minimatchWorkspace, 1, 5, true],
      [nextReleasedSuffix + globSuffix, freshReleasedLock, newWorkspace, -10, 5, true],
      [nextLegacySuffix + globSuffix, freshLegacyLock, newWorkspace, 1, 5, true],
    ]) {
      const id = family + suffix;
      const { directory, input, adapters } = await fixture(t);
      await writeFile(join(directory, "pnpm-lock.yaml"), lock);
      await writeFile(join(directory, "pnpm-workspace.yaml"), workspace);
      const recognized = await inspectDependencyAuditInputs(directory);
      assert.equal(recognized.graph?.id, id, "the exact " + id + " lock and workspace identify a known graph");
      ids.add(id);
      // Glob no longer pulls in minipass or lru-cache. jsdom still needs lru-cache in development.
      const renewedGlob = suffix.endsWith(globSuffix);
      const counts = {
        dependencies: dependencies + (nextGraph ? 19 : 0) - (renewedGlob ? 2 : 0),
        devDependencies: historicalDev - countDelta + additionalOptionalDevDependencies - (nextGraph ? 2 : 0) + (renewedGlob ? 1 : 0),
        optionalDependencies: optionalDependencies + (nextGraph ? 43 : additionalOptionalDevDependencies),
        totalDependencies: historicalTotal - countDelta + (nextGraph ? 60 : additionalOptionalDevDependencies) - (renewedGlob ? 1 : 0),
      };
      assert.deepEqual(recognized.graph.dependencyCounts, counts);
      for (const [severity, delta] of [[undefined, 0], [undefined, 1], ["moderate", 0], ["high", 0], ["critical", 0]]) {
        const report = reportFor(severity);
        Object.assign(report.metadata, counts, { totalDependencies: counts.totalDependencies + delta });
        const result = raw(severity ? 1 : 0, report);
        const execution = runDependencyAudit(input, { ...adapters, inspectInputs: inspectDependencyAuditInputs, runProcess: async () => result });
        if (severity || delta) {
          await assert.rejects(execution, /DEPENDENCY_AUDIT_FAILED/);
        } else {
          const accepted = await execution;
          assert.equal(accepted.graph, id);
          assert.equal(accepted.status, "passed");
        }
      }
    }
  }
  assert.equal(ids.size, 80);
});

test("real generated inputs identify a known graph and bind both audit files", async t => {
  const committed = new URL("../../fixtures/generated/portfolio-0.12.0-next-16.5.2/", import.meta.url);
  const directory = await mkdtemp(join(tmpdir(), "egeria-audit-inputs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const names = ["pnpm-lock.yaml", "pnpm-workspace.yaml"];
  for (const name of names) await writeFile(join(directory, name), await readFile(new URL(name, committed)));
  const recognized = await inspectDependencyAuditInputs(directory);
  assert.equal(recognized.graph?.id, "portfolio-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3");
  for (const name of names) {
    const path = join(directory, name);
    const original = await readFile(path);
    await writeFile(path, "changed input");
    const changed = await inspectDependencyAuditInputs(directory);
    assert.equal(changed.graph, null);
    assert.notEqual(changed.fingerprint, recognized.fingerprint);
    await writeFile(path, original);
  }
  const result = raw(0, reportFor());
  const { input, adapters } = await fixture(t, result);
  const lock = join(directory, "pnpm-lock.yaml");
  await writeFile(lock, "unrecognized dependency lock");
  await assert.rejects(runDependencyAudit({ ...input, cwd: directory }, {
    ...adapters,
    inspectInputs: inspectDependencyAuditInputs,
    runProcess: async () => {
      await writeFile(lock, "changed during audit");
      return result;
    },
  }), /DEPENDENCY_AUDIT_FAILED/);
  await rm(lock);
  await symlink(new URL("pnpm-lock.yaml", committed), lock);
  await assert.rejects(inspectDependencyAuditInputs(directory), /DEPENDENCY_AUDIT_INPUT_CHANGED/);
});

test("incomplete adapters and unwritable evidence refuse before executing the audit", async t => {
  const { directory, input, adapters, calls } = await fixture(t, raw(0, reportFor()));
  await assert.rejects(runDependencyAudit(input, { runProcess: adapters.runProcess }), /DEPENDENCY_AUDIT_ADAPTER_INVALID/);
  const collision = join(directory, "collision");
  await writeFile(collision, "preserve");
  await assert.rejects(runDependencyAudit({ ...input, artifactRoot: collision }, adapters));
  assert.equal(await readFile(collision, "utf8"), "preserve");
  assert.deepEqual(await readdir(directory), ["collision"]);
  assert.equal(calls.length, 0);
});
