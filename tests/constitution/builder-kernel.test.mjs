import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readPathIdentity } from "../../scripts/lib/isolated-process.mjs";
import {
  formatGeneratedFixtureFailure,
  generatedFixtureContracts,
  withCurrentGeneratedFixture,
  verifyGeneratedProjectForTesting,
} from "../../scripts/verify-generated-skeletons.mjs";

const root = new URL("../../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const command = "verify:builder-kernel";
const runner = "scripts/verify-builder-kernel.mjs";
const expectedGroups = [
  "test:constitution", "test:package-boundaries", "build:builder",
  "test:synthetic-client-journey", "test:generated-fixtures", "test:packages",
  "lint:builder", "typecheck:builder", "test:cli", "test:builder-core",
  "verify:generated-skeletons", "test:capability-certification",
  "check:capability-certification", "test:generated-jobs", "changeset:status",
];
const packetFile = "tests/client-journey/synthetic-client-packet.test.mjs";
const compositionFile = "tests/client-journey/environment-composition.test.mjs";
const packageCommand = (name, script) => "--filter @egeria-systems/" + name + " run " + script;
const coreBuild = packageCommand("builder-core", "build");
const observabilityBuild = packageCommand("observability", "build");
const cliBuild = packageCommand("cli", "build");
const expectedCommands = expectedGroups.flatMap(group => group === "build:builder"
  ? [coreBuild, observabilityBuild, cliBuild] : ["run " + group]);

const controlledChild = String.raw`
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { basename, join } from "node:path";
const command = process.argv.slice(2).join(" ");
if (process.version !== process.env.KERNEL_NODE_VERSION) throw new Error("Unexpected nested Node version");
if (command === "run test:constitution" &&
    execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim() !== process.env.KERNEL_PNPM_VERSION) {
  throw new Error("Unexpected nested pnpm version");
}
process.chdir(process.env.KERNEL_FIXTURE_ROOT);
appendFileSync("trace", command + "\n");
const fixture = JSON.parse(process.env.KERNEL_FIXTURE);
if (fixture.reportWaits) {
  const expected = command === "run test:cli" || command === "run test:generated-fixtures" ? "1" : undefined;
  if (process.env.EGERIA_KERNEL_WAIT_TIMINGS !== expected) throw new Error("Unexpected wait timing enablement");
  if (command === "run test:cli") {
    console.log("# EGERIA_KERNEL_WAIT create ordinary refused-or-failed 15");
    console.log("apps/cli test:     # EGERIA_KERNEL_WAIT addition controlled success 20");
    console.error("# EGERIA_KERNEL_WAIT removal ordinary success 99");
    console.log("# EGERIA_KERNEL_WAIT provider-create ordinary success 99");
  } else if (command === "run test:generated-fixtures") {
    console.log("# EGERIA_KERNEL_WAIT fixture-create ordinary success 12");
    console.log("# EGERIA_KERNEL_WAIT provider-create ordinary success 21");
    console.log("# EGERIA_KERNEL_WAIT create ordinary success 99");
  } else {
    console.log("# EGERIA_KERNEL_WAIT create ordinary success 99");
  }
}
if (fixture.failCapture && command === "run test:constitution") {
  const report = readdirSync(process.env.TMPDIR).find(name => name.startsWith("builder-kernel-"));
  mkdirSync(join(process.env.TMPDIR, report, "test:package-boundaries.log"));
  mkdirSync(join(process.env.TMPDIR, report, "build:builder-1.log"));
}
if (fixture.interrupt && command === "run test:package-boundaries") {
  const descendant = spawn(process.execPath, ["listener.mjs"], { detached: true, stdio: "inherit" });
  writeFileSync("owned-pid", String(descendant.pid));
  setInterval(() => {}, 1000);
}
if (fixture.killChild === command) {
  const outerIdentity = JSON.parse(readFileSync("outer-process.json", "utf8"));
  const ps = (fields, pid) => execFileSync("/bin/ps", ["-o", fields, "-p", String(pid)], {
    encoding: "utf8", timeout: 1000,
  }).trim();
  const chain = [];
  let pid = process.pid;
  for (let depth = 0; depth < 12 && pid > 1; depth++) {
    const identity = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/u.exec(ps("pid=,ppid=,pgid=,comm=", pid));
    if (!identity || Number(identity[1]) !== pid) throw new Error("Fixture ancestry changed");
    const [, , parent, group, executable] = identity;
    chain.push({ pid, ppid: Number(parent), pgid: Number(group), executable: basename(executable) });
    if (pid === outerIdentity.pid) break;
    pid = Number(parent);
  }

  const suffix = fixture.arguments?.length ? " " + fixture.arguments.join(" ") : "";
  const outer = chain.at(-1);
  if (outer?.pid !== outerIdentity.pid || outer.ppid !== outerIdentity.ppid || outer.pgid !== outer.pid ||
      !ps("args=", outer.pid).endsWith(" run verify:builder-kernel" + suffix)) {
    throw new Error("Public fixture ancestry could not be proven");
  }

  // Only inspect arguments within the now-proven fixture ancestry. The stage
  // target is the reporter's direct child even when pnpm inserts a wrapper.
  const forwardedSuffix = suffix.replace(/^ -- /u, " ");
  const reporterIndex = chain.findIndex(member => {
    if (member.executable !== "node") return false;
    const arguments_ = ps("args=", member.pid);
    return arguments_.endsWith(" scripts/verify-builder-kernel.mjs" + suffix) ||
      arguments_.endsWith(" scripts/verify-builder-kernel.mjs" + forwardedSuffix);
  });
  const reporter = chain[reporterIndex];
  const stage = chain[reporterIndex - 1];
  if (!stage || reporter.pid === outer.pid || stage.ppid !== reporter.pid || stage.pgid !== stage.pid ||
      !ps("args=", stage.pid).endsWith(" " + command) ||
      Number(ps("ppid=", stage.pid)) !== reporter.pid) {
    throw new Error("Direct fixture stage ancestry could not be proven");
  }
  writeFileSync("signal-target.json", JSON.stringify({ outer, reporter, stage, controlled: chain[0] }), { flag: "wx" });
  process.kill(stage.pid, "SIGKILL");
}
if (fixture.repairDiagnostics && command === "run typecheck:builder") {
  console.error("\u001b[31mpackages/builder-core typecheck: src/fixture.ts(4,12): error TS18048: Bearer fixtureSecretValueNeverRetain\u001b[0m");
  console.error("packages/builder-core typecheck: src/fixture.ts(5,12): error TS2322: synthetic");
  console.error("packages/builder-core typecheck: src/fixtureSecretValueNeverRetain.ts(1,1): error TS18048: synthetic");
  console.error("packages/builder-core typecheck: src/alias.ts(1,1): error TS18048: synthetic");
  console.error("[ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] fixtureSecretValueNeverRetain");
  process.exit(2);
}
if (command === "run verify:generated-skeletons" && fixture.skeletonFailures) {
  for (const receipt of fixture.fixedReceipts ?? []) console.log(JSON.stringify(receipt));
  console.log(JSON.stringify(fixture.skeletonFailures[0]));
  console.error(fixture.skeletonFailures[0].code);
  console.error('{"ok":false,"code":"PEER_DEPENDENCY_CHECK_FAILED",');
  console.error('{"ok":false,"code":"CLOUDFLARE_TYPE_GENERATION_FAILED","code":"PEER_DEPENDENCY_CHECK_FAILED"}');
  console.error('{"ok":false,"code":"CLOUDFLARE_TYPE_GENERATION_FAILED","ok":true}');
  for (const failure of fixture.skeletonFailures) console.error(JSON.stringify(failure));
  process.exitCode = 1;
} else if (fixture.failures?.includes(command)) {
  console.log("\u001b[31mnot ok 1 - \u001b[0m");
  console.error("BROWSER_PREVIEW_FAILED");
  console.error("authorization=Bearer fixtureSecretValueNeverRetain");
  console.error("x".repeat(20000) + "/private/fixtureSecretValueNeverRetain");
  console.log("# fail 1");
  process.exitCode = 7;
} else {
  if (command === "run changeset:status" && fixture.skeletonFailures) {
    console.error(JSON.stringify(fixture.skeletonFailures[0]));
  }
  if (command === "run verify:generated-skeletons" || command === "run verify:generated-visuals") {
    if (fixture.fixedReceipts) {
      for (const receipt of fixture.fixedReceipts) console.log(JSON.stringify(receipt));
    } else console.log(JSON.stringify({
      ok: true, fixtures: ["portfolio", "fixtureSecretValueNeverRetain"],
      workerIntegration: { executed: [], skipped: ["portfolio"] },
      bindingIntegration: { executed: [], skipped: ["portfolio"] },
      auditDispositions: [{ fixture: "portfolio", status: "passed", artifactDirectory: "audit-abc123" }],
      appBuildEvidence: [], extra: "fixtureSecretValueNeverRetain",
      visualComparisons: [
        { fixture: "portfolio", passedCases: 2, privateValue: "fixtureSecretValueNeverRetain" },
        { fixture: "site", passedCases: 1 },
        { fixture: "fixtureSecretValueNeverRetain", passedCases: 2 },
      ],
    }));
  }
  if (command === "run verify:generated-visuals" && fixture.visualFailure) {
    console.error(JSON.stringify(fixture.visualFailure));
    console.error(JSON.stringify({ ...fixture.visualFailure, code: "VISUAL_UNKNOWN_FAILURE" }));
    process.exit(7);
  }
  console.log("# pass 1");
  appendFileSync("completed", command + "\n");
}
`;
const listener = String.raw`
import { createServer } from "node:net";
import { writeFileSync } from "node:fs";
process.on("SIGINT", () => {});
process.on("SIGTERM", () => {});
const server = createServer();
server.listen(0, "127.0.0.1", () => writeFileSync("ready", String(server.address().port)));
`;

const drainListener = String.raw`
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const fixture = JSON.parse(process.env.KERNEL_FIXTURE);
const token = fixture.drainToken;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => appendFileSync("drain-signals", signal + "\n"));
}
const watchdog = setTimeout(() => {
  server.close();
  server.closeAllConnections();
}, fixture.unexpectedSignal ? 45000 : 15000);
const server = createServer((request, response) => {
  if (request.headers.authorization !== "Bearer " + token ||
      (request.url !== "/alive" && request.url !== "/close")) {
    response.writeHead(404, { connection: "close" }).end();
    return;
  }
  if (request.url === "/close") {
    clearTimeout(watchdog);
    server.close();
  }
  response.writeHead(200, { connection: "close" }).end(token);
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync("drain-port.tmp", String(server.address().port));
  renameSync("drain-port.tmp", "drain-port");
});
`;

// Replace only the controlled build. Exec keeps the reporter's direct stage PID.
const stagePnpm = String.raw`#!/bin/sh
if [ "$#" -eq 4 ] && [ "$1" = --filter ] && [ "$2" = @egeria-systems/builder-core ] &&
    [ "$3" = run ] && [ "$4" = build ]; then
  exec "$KERNEL_FIXTURE_NODE" "$KERNEL_FIXTURE_ROOT/drain-stage.mjs"
fi
exec "$KERNEL_FIXTURE_PNPM" "$@"
`;

const drainStage = String.raw`
import { execFileSync, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const fixture = JSON.parse(process.env.KERNEL_FIXTURE);
const directory = process.env.KERNEL_FIXTURE_ROOT;
const detached = fixture.unexpectedSignal === true;
const listener = spawn(process.execPath, [join(directory, "drain-listener.mjs")], {
  cwd: directory, detached, stdio: detached ? "ignore" : "inherit",
});
const groupOf = pid => Number(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }));
if (groupOf(process.pid) !== process.pid || groupOf(listener.pid) !== (detached ? listener.pid : process.pid)) {
  throw new Error("Fixture listener group mismatch");
}
let port;
for (let attempt = 0; attempt < 100 && !port; attempt++) {
  try { port = Number(await readFile(join(directory, "drain-port"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!port) await delay(20);
}
const response = await fetch("http://127.0.0.1:" + port + "/alive", {
  headers: { authorization: "Bearer " + fixture.drainToken },
  signal: AbortSignal.timeout(1000),
});
if (!response.ok || await response.text() !== fixture.drainToken) {
  throw new Error("Detached fixture listener readiness failed");
}
await writeFile(join(directory, "drain-leader"), String(process.pid), { flag: "wx" });
if (detached) process.kill(process.pid, "SIGKILL");
process.exit(0);
`;

// Only copied reporter code sees this guard. Simulate an empty old group without delivering any signals.
const interceptReporterSignals = String.raw`
process.kill = (target, signal) => {
  writeFileSync(process.env.KERNEL_FIXTURE_ROOT + "/reporter-signals", JSON.stringify({ target, signal }) + "\n", { flag: "a" });
  throw Object.assign(new Error("Fixture suppressed reporter signal"), { code: "ESRCH" });
};
`;

async function controlDrainListener(port, token, action) {
  const response = await fetch("http://127.0.0.1:" + port + "/" + action, {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(1000),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), token);
}

async function fixtureInvocation(context, options = {}, sharedReports) {
  const directory = await mkdtemp(join(tmpdir(), "kernel-entry-"));
  const reports = sharedReports ?? join(directory, "reports");
  if (!sharedReports) await mkdir(reports);
  await mkdir(join(directory, "tests/client-journey"), { recursive: true });
  await mkdir(join(directory, "packages/builder-core/dist"), { recursive: true });
  await mkdir(join(directory, "fixtures/generated", options.receiptFixtureIds ? "former-fixture-9.9.9" : "portfolio-0.12.0"), { recursive: true });
  await writeFile(join(directory, "packages/builder-core/dist/index.js"), "stale build");
  await writeFile(join(directory, packetFile), [
    'import { appendFileSync } from "node:fs";',
    'appendFileSync("trace", ' + JSON.stringify("node --test " + packetFile + "\n") + ");",
  ].join("\n"));
  const scripts = Object.fromEntries(expectedGroups.map(group => [
    group, "node controlled.mjs run " + group,
  ]));
  if (options.repairDiagnostics) {
    await mkdir(join(directory, "tests/package-boundaries"));
    await writeFile(join(directory, "tests/package-boundaries/assertion.test.mjs"), [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("rejects a drifted lock fixtureSecretValueNeverRetain", () => {',
      '  assert.equal("unexpected", "expected", "authorization=Bearer fixtureSecretValueNeverRetain");',
      '});',
    ].join("\n"));
    scripts["test:package-boundaries"] = "node --test tests/package-boundaries/assertion.test.mjs";
    const source = join(directory, "packages/builder-core/src");
    await mkdir(source);
    await writeFile(join(source, "fixture.ts"), "export {};\n");
    await symlink(join(directory, "tests/package-boundaries/assertion.test.mjs"), join(source, "alias.ts"));
  }
  if (!options.omitVisualScript) scripts["verify:generated-visuals"] = "node controlled.mjs run verify:generated-visuals";
  scripts["check:copy-externalization"] = "node controlled.mjs run check:copy-externalization";
  scripts[command] = manifest.scripts[command];
  await writeFile(join(directory, "package.json"), JSON.stringify({ private: true, scripts }));
  await writeFile(join(directory, "pnpm-workspace.yaml"),
    "packages: ['packages/*']\nverifyDepsBeforeRun: false\n");
  for (const [name, scriptNames] of [
    ["builder-core", ["build", "lint", "typecheck"]],
    ["cli", ["build"]],
    ["observability", ["build", "lint", "typecheck"]],
    ["standards", ["lint", "test"]],
  ]) {
    const packageRoot = join(directory, "packages", name);
    await mkdir(packageRoot, { recursive: true });
    const scripts = Object.fromEntries(scriptNames.map(script => [
      script, "node ../../controlled.mjs " + packageCommand(name, script),
    ]));
    await writeFile(join(packageRoot, "package.json"),
      JSON.stringify({ name: "@egeria-systems/" + name, private: true, scripts }));
  }
  if (manifest.scripts[command].includes(runner)) {
    await mkdir(join(directory, "scripts"));
    const fixedVerifier = "scripts/verify-generated-skeletons.mjs";
    await symlink(fileURLToPath(new URL(fixedVerifier, root)), join(directory, fixedVerifier));
    const destination = join(directory, runner);
    if (options.unexpectedSignal) {
      const source = await readFile(new URL(runner, root), "utf8");
      await writeFile(destination, interceptReporterSignals + source);
    } else {
      await copyFile(new URL(runner, root), destination);
    }
  }

  const pnpm = process.env.npm_execpath ?? "pnpm";
  const executable = pnpm.endsWith(".mjs") || pnpm.endsWith(".cjs") ? process.execPath : pnpm;
  const prefix = executable === process.execPath ? [pnpm] : [];
  const version = spawn(executable, [...prefix, "--version"], { cwd: directory });
  let versionOutput = "";
  version.stdout.setEncoding("utf8").on("data", data => { versionOutput += data; });
  assert.deepEqual(await once(version, "close"), [0, null]);
  assert.equal("pnpm@" + versionOutput.trim(), manifest.packageManager);

  await writeFile(join(directory, "controlled.mjs"), controlledChild);
  await writeFile(join(directory, "listener.mjs"), listener);
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  delete environment.EGERIA_CLI_TEST_SCOPE;
  delete environment.EGERIA_GENERATED_FIXTURE_SHARD;
  Object.assign(environment, options.scopeSelectors);
  if (options.reportWaits) environment.EGERIA_KERNEL_WAIT_TIMINGS = "fixtureSecretValueNeverRetain";
  else delete environment.EGERIA_KERNEL_WAIT_TIMINGS;
  if (options.drainToken) {
    const selectedPnpm = spawnSync("/bin/sh", ["-c", "command -v pnpm"], { encoding: "utf8" });
    assert.equal(selectedPnpm.status, 0);
    const pnpmPath = selectedPnpm.stdout.trim();
    assert.ok(pnpmPath.startsWith("/"));
    const bin = join(directory, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "pnpm"), stagePnpm, { mode: 0o700 });
    await writeFile(join(directory, "drain-stage.mjs"), drainStage);
    await writeFile(join(directory, "drain-listener.mjs"), drainListener);
    environment.PATH = bin + ":" + environment.PATH;
    environment.KERNEL_FIXTURE_NODE = process.execPath;
    environment.KERNEL_FIXTURE_PNPM = pnpmPath;
  }
  const child = spawn(executable, [...prefix, "run", command, ...(options.arguments ?? [])], {
    cwd: directory,
    detached: true,
    env: { ...environment, KERNEL_FIXTURE_ROOT: directory, KERNEL_NODE_VERSION: process.version,
      KERNEL_PNPM_VERSION: manifest.packageManager.slice("pnpm@".length),
      TMPDIR: reports, KERNEL_FIXTURE: JSON.stringify(options) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await writeFile(join(directory, "outer-process.json"), JSON.stringify({ pid: child.pid, ppid: process.pid }));
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
  const closed = once(child, "close");
  context.after(async () => {
    if (options.drainToken) {
      const port = Number(await readOptional(join(directory, "drain-port")));
      if (port) {
        // The listener may already have closed. Its watchdog bounds fallback teardown.
        try { await controlDrainListener(port, options.drainToken, "close"); } catch {}
      }
    }
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, "SIGTERM");
    }
    const ownedPid = Number(await readOptional(join(directory, "owned-pid")));
    if (ownedPid > 0) {
      try { process.kill(-ownedPid, "SIGKILL"); } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    await closed;
    await rm(directory, { recursive: true, force: true });
  });

  return {
    directory, reports, child,
    async finish() {
      const [code, signal] = await closed;
      const trace = (await readOptional(join(directory, "trace"))).trim().split("\n");
      const completed = (await readOptional(join(directory, "completed"))).trim().split("\n");
      return { code, signal, stdout, stderr, trace, completed };
    },
  };
}

async function readOptional(path) {
  try { return await readFile(path, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function readReport(invocation, previousDirectory) {
  const directories = (await readdir(invocation.reports)).filter(name => name.startsWith("builder-kernel-"))
    .map(name => join(invocation.reports, name));
  assert.equal(directories.length, previousDirectory ? 2 : 1, "public command must retain one report per invocation");
  if (previousDirectory) assert.ok(directories.includes(previousDirectory));
  const directory = directories.find(path => path !== previousDirectory);
  const journal = join(directory, "results.jsonl");
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(journal)).mode & 0o777, 0o600);
  const rows = (await readFile(journal, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.group), expectedGroups);
  for (const row of rows) assert.ok(Number.isFinite(row.durationMs) && row.durationMs >= 0);
  return { directory, rows: Object.fromEntries(rows.map(row => [row.group, row])) };
}

function completeFixedReceipt(includeVisual = false) {
  const fixtures = generatedFixtureContracts.map(({ identifier }) => identifier);
  const workerIntegration = { executed: [], skipped: [] };
  const bindingIntegration = { executed: [], skipped: [] };
  const appBuildEvidence = [];
  const timings = [];
  const add = (fixture, operation, disposition = "passed", durationMs = 5) =>
    timings.push({ fixture, operation, disposition, durationMs });
  add("batch", "source-inspection");
  add("batch", "owner-creation");
  for (const contract of generatedFixtureContracts) {
    const fixture = contract.identifier;
    const worker = contract.expectedCapabilities.includes("app-foundation");
    const binding = contract.expectedCapabilities.includes("application-persistence");
    const jobs = contract.expectedCapabilities.includes("background-job-delivery");
    workerIntegration[worker ? "executed" : "skipped"].push(fixture);
    bindingIntegration[binding ? "executed" : "skipped"].push(fixture);
    if (worker) appBuildEvidence.push({ fixture, worker: { sha256: "a".repeat(64), path: "fixtureSecretValueNeverRetain" } });
    for (const operation of [
      "fixture-copy", "support-creation", "browser-proof-prepare", "pnpm-version", "frozen-install",
      "peer-dependencies", "dependency-audit", "registry-signatures", "lint", ...(binding ? ["clean-typecheck"] : []),
      "cloudflare-types", "typecheck", "unit-tests", "component-tests", "deployment-contracts", "application-environment",
      ...(jobs ? ["job-configuration"] : []), "next-build", "opennext-build", ...(jobs ? ["job-bundle"] : []),
      "prepared-artifact-record",
    ]) add(fixture, operation);
    add(fixture, "worker-integration", worker ? "passed" : "inapplicable");
    if (worker) add(fixture, "app-build-inspection");
    add(fixture, "binding-integration", binding ? "passed" : "inapplicable", binding ? 5 : 0);
    for (const operation of [
      "prepared-artifact-verify", "browser-install", "transport-contracts", "browser-development",
      "browser-preview", ...(includeVisual && contract.visualRegression ? ["visual-regression"] : []), "prepared-artifact-verify",
    ]) add(fixture, operation);
  }
  add("batch", "source-recheck");
  add("batch", "cleanup");
  return {
    ok: true, status: "completed", fixtures, workerIntegration, bindingIntegration, appBuildEvidence,
    auditDispositions: fixtures.map((fixture, index) => ({ fixture, status: "passed",
      rawExitCode: 1, thresholdExitCode: 0, artifactDirectory: "audit-" + String(index).padStart(6, "0") })),
    ...(includeVisual ? { visualComparisons: generatedFixtureContracts.filter(contract => contract.visualRegression)
      .map(({ identifier: fixture }) => ({ fixture, passedCases: 2 })) } : {}),
    timings,
  };
}

test("the public kernel command finishes independent groups after failures", { timeout: 60000 }, async context => {
  const invocation = await fixtureInvocation(context, {
    failures: ["run test:constitution", coreBuild, "run test:generated-jobs"],
    fixedReceipts: [completeFixedReceipt(), completeFixedReceipt()],
  });
  const result = await invocation.finish();
  assert.equal(result.trace[0], "run test:constitution",
    "nested pnpm must resolve to the controlled child\n" + result.stdout + result.stderr);
  assert.notEqual(result.code, 0);
  const expected = expectedCommands.flatMap(childCommand => {
    if ([cliBuild, "run test:generated-fixtures", "run test:cli"].includes(childCommand)) return [];
    if (childCommand === "run test:synthetic-client-journey") return ["node --test " + packetFile];
    if (childCommand === "run lint:builder") return [
      packageCommand("builder-core", "lint"), packageCommand("standards", "lint"),
      packageCommand("observability", "lint"), "run check:copy-externalization",
    ];
    if (childCommand === "run typecheck:builder") return [
      packageCommand("builder-core", "typecheck"), packageCommand("observability", "typecheck"),
    ];
    return [childCommand];
  });
  assert.deepEqual(result.trace, expected);
  assert.ok(result.completed.includes("run changeset:status"), "later independent Changesets check must finish");
  const { rows } = await readReport(invocation);
  for (const group of ["test:constitution", "build:builder", "test:generated-jobs"]) {
    const row = rows[group];
    assert.equal(row.status, "failed");
    assert.equal(row.steps[0].exitCode, 7);
    assert.equal(row.diagnostic, "BROWSER_PREVIEW_FAILED");
    const log = await readFile(row.steps[0].log, "utf8");
    assert.match(log, /stderr.*BROWSER_PREVIEW_FAILED/u);
    assert.match(log, /stdout.*# fail 1/u);
    assert.doesNotMatch(log + result.stdout + result.stderr, /fixtureSecretValueNeverRetain|\x1b/u);
  }
  const journey = rows["test:synthetic-client-journey"];
  assert.equal(journey.status, "blocked");
  assert.deepEqual(journey.steps.map(step => [step.name, step.status]), [
    [packetFile, "passed"], [compositionFile, "blocked"],
  ]);
  for (const group of ["test:generated-fixtures", "test:cli", "lint:builder", "typecheck:builder"]) {
    assert.equal(rows[group].status, "blocked");
    assert.match(rows[group].diagnostic, /builder-core/u);
  }
  assert.equal(rows["test:builder-core"].status, "passed");
  assert.equal(rows["verify:generated-skeletons"].status, "passed");
  const fixedLog = await readFile(rows["verify:generated-skeletons"].steps[0].log, "utf8");
  assert.equal(fixedLog.split("\n").filter(line => line.startsWith('stdout {"fixtures":')).length, 2);
  assert.doesNotMatch(fixedLog, /"timings"|fixtureSecretValueNeverRetain/u);
  assert.equal(rows["changeset:status"].status, "passed");
});

test("the public kernel report retains generated skeleton failure codes", { timeout: 60000 }, async context => {
  const ownerParent = await mkdtemp(join(tmpdir(), "kernel-skeleton-diagnostics-"));
  context.after(() => rm(ownerParent, { recursive: true, force: true }));

  const privateValue = "fixtureSecretValueNeverRetain";
  const commandFailures = [
    ["--dir apps/web run cf-typegen", "CLOUDFLARE_TYPE_GENERATION_FAILED"],
    ["peers check", "PEER_DEPENDENCY_CHECK_FAILED"],
    ["--dir apps/web run test:deployment-contracts", "DEPLOYMENT_CONTRACTS_FAILED"],
    ["--dir apps/web run browser:install", "BROWSER_INSTALL_FAILED"],
    ["--dir apps/web run test:transport", "TRANSPORT_CONTRACTS_FAILED"],
    ["run typecheck", "CLEAN_TYPECHECK_FAILED", "app-persistence-jobs-email"],
    ["--dir apps/web exec node scripts/check-job-delivery.mjs local", "JOB_CONFIGURATION_FAILED", "app-persistence-jobs-email"],
    ["audit signatures", "REGISTRY_SIGNATURE_CHECK_FAILED"],
    ["run test:unit", "UNIT_TESTS_FAILED"],
    ["run test:component", "COMPONENT_TESTS_FAILED"],
  ];
  const skeletonFailures = [];
  for (const [failedCommand, code, identifier = "portfolio"] of commandFailures) {
    await withCurrentGeneratedFixture(identifier, fixture => assert.rejects(verifyGeneratedProjectForTesting(fixture, identifier, {
      createOwner: async () => readPathIdentity(await mkdtemp(join(ownerParent, "fixture-"))),
      runCommand: async ({ arguments: arguments_ }) => {
        if (arguments_.join(" ") === failedCommand) throw new Error(privateValue);
        return arguments_[0] === "--version" ? manifest.packageManager.slice("pnpm@".length) : "";
      },
    }), error => {
      const failure = formatGeneratedFixtureFailure(error);
      assert.deepEqual(failure, { ok: false, code });
      skeletonFailures.push({ ...failure, privateValue });
      return true;
    }));
  }
  const unknownCode = "UNRECOGNIZED_FIXTURE_FAILURE";
  skeletonFailures.push({ ok: false, code: unknownCode, privateValue });

  const invocation = await fixtureInvocation(context, { skeletonFailures, fixedReceipts: [completeFixedReceipt()] });
  const result = await invocation.finish();
  const { rows } = await readReport(invocation);
  const group = rows["verify:generated-skeletons"];
  assert.deepEqual([result.code, result.signal], [1, null]);
  assert.equal(group.status, "failed");
  assert.equal(group.diagnostic, "CLOUDFLARE_TYPE_GENERATION_FAILED");
  assert.equal(group.steps[0].exitCode, 1);
  assert.equal(rows["changeset:status"].status, "passed");
  assert.ok(result.completed.includes("run changeset:status"));

  const log = await readFile(group.steps[0].log, "utf8");
  const diagnostics = log.split("\n").filter(line => line.startsWith("stderr "));
  assert.deepEqual(diagnostics, commandFailures.map(([, code]) => "stderr " + code));
  assert.doesNotMatch(log, /^stdout .*CLOUDFLARE_TYPE_GENERATION_FAILED/mu);
  assert.equal(log.split("\n").filter(line => line.startsWith('stdout {"fixtures":')).length, 1);
  assert.doesNotMatch(log, /"timings"/u);
  const laterLog = await readFile(rows["changeset:status"].steps[0].log, "utf8");
  assert.doesNotMatch(laterLog, /CLOUDFLARE_TYPE_GENERATION_FAILED/u);
  const retained = [log, laterLog, JSON.stringify(rows), result.stdout, result.stderr].join("\n");
  assert.equal(retained.includes(privateValue), false);
  assert.equal(retained.includes(unknownCode), false);
});

test("the public kernel report retains safe repair locations for assertions and prefixed compiler failures", {
  timeout: 60000,
}, async context => {
  const invocation = await fixtureInvocation(context, { repairDiagnostics: true });
  const result = await invocation.finish();
  assert.notEqual(result.code, 0);
  const { rows } = await readReport(invocation);
  const assertion = rows["test:package-boundaries"];
  const compiler = rows["typecheck:builder"];
  assert.equal(assertion.status, "failed");
  assert.match(assertion.diagnostic, /Test failure at tests\/package-boundaries\/assertion\.test\.mjs:3:\d+/u);
  assert.equal(compiler.diagnostic, "packages/builder-core/src/fixture.ts:4:12 TS18048");
  const assertionLog = await readFile(assertion.steps[0].log, "utf8");
  const compilerLog = await readFile(compiler.steps[0].log, "utf8");
  assert.match(assertionLog, /ERR_ASSERTION/u);
  assert.match(compilerLog, /^stderr packages\/builder-core\/src\/fixture\.ts:4:12 TS18048$/mu);
  assert.match(compilerLog, /^stderr packages\/builder-core\/src\/fixture\.ts:5:12 TS2322$/mu);
  assert.match(compilerLog, /^stderr TS18048$/mu);
  assert.match(compilerLog, /ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL/u);
  assert.doesNotMatch(assertionLog + compilerLog + result.stdout + result.stderr,
    /fixtureSecretValueNeverRetain|src\/alias\.ts|\x1b/u);
});

async function snapshotReport(directory) {
  const files = [];
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    files.push({ name, mode: (await stat(path)).mode & 0o777, bytes: await readFile(path) });
  }
  return { mode: (await stat(directory)).mode & 0o777, files };
}

test("the public kernel command runs each required group in reader-before-writer order", { timeout: 120000 }, async context => {
  const first = await fixtureInvocation(context);
  const result = await first.finish();
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.trace, expectedCommands);
  assert.deepEqual(result.completed, expectedCommands);
  const { directory, rows } = await readReport(first);
  for (const row of Object.values(rows)) {
    assert.equal(row.status, "passed");
    for (const step of row.steps) {
      assert.equal((await stat(step.log)).mode & 0o777, 0o600);
      assert.match(await readFile(step.log, "utf8"), /# pass 1/u);
    }
  }
  const skeleton = rows["verify:generated-skeletons"].steps[0];
  assert.equal(skeleton.name, "verify:generated-skeletons");
  const skeletonLog = await readFile(skeleton.log, "utf8");
  assert.doesNotMatch(skeletonLog, /visualComparisons/u);
  assert.match(skeletonLog, /"fixtures":\["portfolio"\]/u);
  assert.match(skeletonLog, /"artifactDirectory":"audit-abc123"/u);
  assert.doesNotMatch(skeletonLog, /fixtureSecretValueNeverRetain/u);
  const firstReport = await snapshotReport(directory);
  const receipt = completeFixedReceipt();
  const second = await fixtureInvocation(context, { fixedReceipts: [receipt], reportWaits: true }, first.reports);
  assert.equal((await second.finish()).code, 0);
  const secondReport = await readReport(second, directory);
  assert.notEqual(secondReport.directory, directory);
  const timedLog = await readFile(secondReport.rows["verify:generated-skeletons"].steps[0].log, "utf8");
  const timedEvidence = JSON.parse(timedLog.split("\n").find(line => line.startsWith('stdout {"fixtures":')).slice(7));
  assert.ok(Array.isArray(timedEvidence.timings), "complete fixed timing evidence is required");
  assert.deepEqual(timedEvidence.timings, receipt.timings);
  assert.doesNotMatch(timedLog, /fixtureSecretValueNeverRetain/u);
  const waitLines = {};
  for (const [group, row] of Object.entries(secondReport.rows)) {
    const lines = [];
    for (const step of row.steps) {
      const log = await readFile(step.log, "utf8");
      lines.push(...log.split("\n").filter(line => line.includes("EGERIA_KERNEL_WAIT")));
      assert.doesNotMatch(log, /fixtureSecretValueNeverRetain/u);
    }
    if (lines.length) waitLines[group] = lines;
  }
  assert.deepEqual(waitLines, {
    "test:generated-fixtures": [
      "stdout EGERIA_KERNEL_WAIT fixture-create ordinary success 12",
      "stdout EGERIA_KERNEL_WAIT provider-create ordinary success 21",
    ],
    "test:cli": [
      "stdout EGERIA_KERNEL_WAIT create ordinary refused-or-failed 15",
      "stdout EGERIA_KERNEL_WAIT addition controlled success 20",
    ],
  });
  assert.deepEqual(await snapshotReport(directory), firstReport);
});

test("fixed verifier receipts recognize canonical IDs without historical fixture directories", async () => {
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const canonical = generatedFixtureContracts.map(({ identifier }) => identifier);
  const receipt = JSON.stringify({
    ok: true,
    fixtures: [...canonical, "app-calendly", "former-fixture", "fixtureSecretValueNeverRetain"],
    workerIntegration: { executed: [], skipped: ["portfolio"] },
    bindingIntegration: { executed: [], skipped: ["portfolio"] },
    auditDispositions: [{ fixture: "portfolio", status: "passed", artifactDirectory: "audit-abc123" }],
  });
  const observation = outputObservation(receipt, true, false, false);
  const evidence = JSON.parse(observation.text);
  assert.deepEqual(evidence.fixtures, canonical);
  assert.deepEqual(evidence.workerIntegration, { executed: [], skipped: ["portfolio"] });
  assert.deepEqual(evidence.bindingIntegration, { executed: [], skipped: ["portfolio"] });
  assert.deepEqual(evidence.auditDispositions, [{ fixture: "portfolio", status: "passed", artifactDirectory: "audit-abc123" }]);
  assert.doesNotMatch(observation.text, /app-calendly|former-fixture|fixtureSecretValueNeverRetain/u);
});

test("kernel subprocess wait filtering accepts only bounded exact markers for the corresponding group", async () => {
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const observe = (line, group) => outputObservation(line, false, false, false, group);
  for (const [line, group, expected] of [
    ["# EGERIA_KERNEL_WAIT create ordinary success 5", "test:cli", "EGERIA_KERNEL_WAIT create ordinary success 5"],
    ["apps/cli test:     # EGERIA_KERNEL_WAIT addition controlled refused-or-failed 12", "test:cli", "EGERIA_KERNEL_WAIT addition controlled refused-or-failed 12"],
    ["# EGERIA_KERNEL_WAIT removal controlled success 0", "test:cli", "EGERIA_KERNEL_WAIT removal controlled success 0"],
    ["# EGERIA_KERNEL_WAIT transition ordinary refused-or-failed 80", "test:cli", "EGERIA_KERNEL_WAIT transition ordinary refused-or-failed 80"],
    ["# EGERIA_KERNEL_WAIT fixture-create ordinary success 150", "test:generated-fixtures", "EGERIA_KERNEL_WAIT fixture-create ordinary success 150"],
    ["# EGERIA_KERNEL_WAIT provider-create ordinary refused-or-failed 10", "test:generated-fixtures", "EGERIA_KERNEL_WAIT provider-create ordinary refused-or-failed 10"],
  ]) assert.deepEqual(observe(line, group), { text: expected });

  const marker = "# EGERIA_KERNEL_WAIT create ordinary success ";
  for (const [line, group] of [
    [marker + "5", "test:builder-core"],
    [marker + "5", "test:generated-fixtures"],
    [marker + "5", undefined],
    [marker.slice(2) + "5", "test:cli"],
    ["apps/cli lint: " + marker + "5", "test:cli"],
    ["apps/other test: " + marker + "5", "test:cli"],
    ["packages/builder-core test: " + marker + "5", "test:cli"],
    ["# text " + marker + "5", "test:cli"],
    ["# EGERIA_KERNEL_WAIT plan-add ordinary success 5", "test:cli"],
    ["# EGERIA_KERNEL_WAIT fixtureSecretValueNeverRetain ordinary success 5", "test:cli"],
    ["# EGERIA_KERNEL_WAIT create fixtureSecretValueNeverRetain success 5", "test:cli"],
    ["# EGERIA_KERNEL_WAIT create ordinary fixtureSecretValueNeverRetain 5", "test:cli"],
    ["# EGERIA_KERNEL_WAIT provider-create controlled success 5", "test:generated-fixtures"],
    ["apps/cli test: # EGERIA_KERNEL_WAIT provider-create ordinary success 5", "test:generated-fixtures"],
    ...["-1", "+1", "1.5", "01", "9007199254740992", "99999999999999999999999", "5 /private/fixtureSecretValueNeverRetain",
      "5 field=value", "5 fixtureSecretValueNeverRetain"].map(value => [marker + value, "test:cli"]),
  ]) assert.equal(observe(line, group), undefined, line);
});

test("fixed timing filter accepts the exact ordered observation with known integrations", async () => {
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  for (const includeVisual of [false, true]) {
    const receipt = completeFixedReceipt(includeVisual);
    const observation = outputObservation(JSON.stringify(receipt), true, false, includeVisual);
    const evidence = JSON.parse(observation.text);
    assert.ok(Array.isArray(evidence.timings), "complete fixed timing evidence is required");
    assert.deepEqual(evidence.timings, receipt.timings);
    assert.deepEqual(evidence.workerIntegration, receipt.workerIntegration);
    assert.deepEqual(evidence.bindingIntegration, receipt.bindingIntegration);
    assert.deepEqual(evidence.auditDispositions, receipt.auditDispositions);
    assert.deepEqual(evidence.appBuildEvidence, receipt.appBuildEvidence.map(({ fixture, worker }) => ({ fixture, workerSha256: worker.sha256 })));
    assert.doesNotMatch(observation.text, /fixtureSecretValueNeverRetain/u);
    assert.doesNotMatch(observation.legacyText, /"timings"|fixtureSecretValueNeverRetain/u);
  }
});

test("fixed timing filter refuses malformed or incomplete observations without disclosing their input", async () => {
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const privateValue = "fixtureSecretValueNeverRetain";
  for (const mutate of [
    receipt => { delete receipt.timings; },
    receipt => { receipt.timings = {}; },
    receipt => { receipt.timings[0].fixture = privateValue; },
    receipt => { receipt.timings[0].operation = privateValue; },
    receipt => { receipt.timings[0].disposition = privateValue; },
    receipt => { receipt.timings[0].disposition = "failed"; },
    receipt => { receipt.timings[0].privateValue = privateValue; },
    receipt => { receipt.timings[0].durationMs = -1; },
    receipt => { receipt.timings[0].durationMs = 0.5; },
    receipt => { receipt.timings[0].durationMs = "5"; },
    receipt => { receipt.timings[0].durationMs = Number.MAX_SAFE_INTEGER + 1; },
    receipt => { receipt.timings.push(receipt.timings[0]); },
    receipt => { receipt.timings.splice(receipt.timings.findIndex(entry => entry.operation === "prepared-artifact-verify"), 1); },
    receipt => { [receipt.timings[0], receipt.timings[1]] = [receipt.timings[1], receipt.timings[0]]; },
    receipt => { receipt.fixtures.push(privateValue); },
    receipt => { receipt.fixtures[0] = receipt.fixtures[1]; },
    receipt => { receipt.workerIntegration.executed.push(receipt.workerIntegration.executed[0]); },
    receipt => { receipt.bindingIntegration.skipped.push(receipt.bindingIntegration.executed[0]); },
    receipt => { receipt.bindingIntegration.skipped.pop(); },
    receipt => { receipt.auditDispositions[0].fixture = privateValue; },
    receipt => { receipt.auditDispositions[0].artifactDirectory = receipt.auditDispositions[1].artifactDirectory; },
    receipt => { receipt.auditDispositions[0].thresholdExitCode = 1; },
    receipt => { receipt.appBuildEvidence[0].fixture = receipt.appBuildEvidence[1].fixture; },
    receipt => { receipt.appBuildEvidence[0].worker.sha256 = privateValue; },
    receipt => { receipt.appBuildEvidence.pop(); },
    receipt => { receipt.status = "failed"; },
  ]) {
    const receipt = completeFixedReceipt();
    mutate(receipt);
    const observation = outputObservation(JSON.stringify(receipt), true, false, false);
    assert.equal(JSON.parse(observation.text).timings, undefined);
    assert.doesNotMatch(observation.text, /fixtureSecretValueNeverRetain/u);
  }
  const wrongMode = outputObservation(JSON.stringify(completeFixedReceipt(true)), true, false, false);
  assert.equal(JSON.parse(wrongMode.text).timings, undefined);
  const oversized = { ...completeFixedReceipt(), ignored: "x".repeat(1024 * 1024) };
  assert.equal(outputObservation(JSON.stringify(oversized), true, false, false), undefined);
});

test("the public kernel replaces only fixed-root verification when fixed visuals are requested", { timeout: 60000 }, async context => {
  const invocation = await fixtureInvocation(context, { arguments: ["--", "--include-fixed-visuals"] });
  const result = await invocation.finish();
  assert.equal(result.code, 0, result.stderr);
  const expected = expectedCommands.map(command => command === "run verify:generated-skeletons"
    ? "run verify:generated-visuals" : command);
  assert.deepEqual(result.trace, expected);
  assert.deepEqual(result.completed, expected);
  const { rows } = await readReport(invocation);
  const selected = rows["verify:generated-skeletons"];
  assert.equal(selected.mode, "fixed-visuals");
  assert.equal(selected.steps[0].name, "verify:generated-visuals");
  assert.match(result.stdout, /pnpm run verify:generated-visuals/u);
  const log = await readFile(selected.steps[0].log, "utf8");
  const evidence = JSON.parse(log.split("\n").find(line => line.startsWith('stdout {"fixtures":')).slice(7));
  assert.deepEqual(evidence.visualComparisons, [{ fixture: "portfolio", passedCases: 2 }]);
  assert.doesNotMatch(log, /fixtureSecretValueNeverRetain/u);
});

test("the public kernel rejects invalid fixed-visual arguments before spawning checks", { timeout: 60000 }, async context => {
  for (const options of [
    { arguments: ["--", "--unknown-option"] },
    { arguments: ["--", "--include-fixed-visuals", "--include-fixed-visuals"] },
    { arguments: ["--", "--unknown-option"], scopeSelectors: { EGERIA_CLI_TEST_SCOPE: "contracts" } },
  ]) {
    const invocation = await fixtureInvocation(context, options);
    const result = await invocation.finish();
    assert.deepEqual([result.code, result.signal], [1, null]);
    assert.deepEqual(result.trace, [""]);
    assert.deepEqual((await readdir(invocation.reports)).filter(name => name.startsWith("builder-kernel-")), []);
    assert.match(result.stderr, /--include-fixed-visuals/u);
  }
});

test("the public kernel rejects inherited partial selections before allocating a report", { timeout: 120000 }, async context => {
  const visualArguments = ["--", "--include-fixed-visuals"];
  const privateValue = "fixtureSecretValueNeverRetain";
  for (const [name, scopeSelectors, arguments_] of [
    ["ordinary CLI scope", { EGERIA_CLI_TEST_SCOPE: "contracts" }, []],
    ["ordinary fixture shard", { EGERIA_GENERATED_FIXTURE_SHARD: "1/4" }, []],
    ["visual CLI scope", { EGERIA_CLI_TEST_SCOPE: "contracts" }, visualArguments],
    ["visual fixture shard", { EGERIA_GENERATED_FIXTURE_SHARD: "1/4" }, visualArguments],
    ["empty CLI scope", { EGERIA_CLI_TEST_SCOPE: "" }, []],
    ["empty fixture shard", { EGERIA_GENERATED_FIXTURE_SHARD: "" }, visualArguments],
    ["both selectors", { EGERIA_CLI_TEST_SCOPE: privateValue, EGERIA_GENERATED_FIXTURE_SHARD: "" }, []],
  ]) {
    await context.test(name, async childContext => {
      // Any unexpected dispatch terminates the first controlled stage.
      const invocation = await fixtureInvocation(childContext, {
        arguments: arguments_, scopeSelectors, killChild: "run test:constitution",
      });
      const result = await invocation.finish();
      const reports = (await readdir(invocation.reports)).filter(name => name.startsWith("builder-kernel-"));
      assert.deepEqual({ trace: result.trace, reportCount: reports.length }, { trace: [""], reportCount: 0 });
      assert.deepEqual([result.code, result.signal], [1, null]);
      assert.ok(result.stderr.includes("Unset " + Object.keys(scopeSelectors).join(" and ") +
        " before running the full builder kernel."));
      assert.doesNotMatch(result.stdout + result.stderr, /Builder kernel report:|contracts|1\/4|fixtureSecretValueNeverRetain/u);
    });
  }
});

test("the kernel retains fixed visual and export failure codes without claiming passes", { timeout: 60000, concurrency: 2 }, async context => {
  const { outputObservation } = await import("../../scripts/verify-builder-kernel.mjs");
  const ownerParent = await mkdtemp(join(tmpdir(), "kernel-visual-diagnostics-"));
  context.after(() => rm(ownerParent, { recursive: true, force: true }));
  const privateValue = "fixtureSecretValueNeverRetain";
  const subtests = [];
  for (const [failingScript, failureCode] of [
    ["test:visual", "VISUAL_REGRESSION_FAILED"],
    ["test:e2e:preview", "BROWSER_PREVIEW_FAILED"],
  ]) {
    subtests.push(context.test(failureCode, async failureContext => {
      let visualFailure;
      await withCurrentGeneratedFixture("portfolio", fixture => assert.rejects(verifyGeneratedProjectForTesting(fixture, "portfolio", {
        createOwner: async () => readPathIdentity(await mkdtemp(join(ownerParent, "fixture-"))),
        runCommand: async ({ arguments: arguments_ }) => {
          if (arguments_.at(-1) === failingScript) throw new Error(privateValue);
          return arguments_[0] === "--version" ? manifest.packageManager.slice("pnpm@".length) : "";
        },
        captureVisualArtifacts: async () => { throw new Error(privateValue); },
      }, undefined, { includeVisual: true }), error => {
        visualFailure = { ...formatGeneratedFixtureFailure(error), privateValue };
        return true;
      }));

      const expectedDiagnostic = failureCode + " (VISUAL_ARTIFACT_EXPORT_FAILED)";
      assert.equal(outputObservation(JSON.stringify(visualFailure), false, true, true).text, expectedDiagnostic);
      assert.equal(outputObservation(JSON.stringify({ ...visualFailure, code: "VISUAL_UNKNOWN_FAILURE" }), false, true, true), undefined);
      if (failureCode !== "BROWSER_PREVIEW_FAILED") return;

      const invocation = await fixtureInvocation(failureContext, { arguments: ["--", "--include-fixed-visuals"], visualFailure });
      const result = await invocation.finish();
      const { rows } = await readReport(invocation);
      const { status, steps: [step] } = rows["verify:generated-skeletons"];
      assert.deepEqual([result.code, result.signal], [1, null]);
      assert.equal(status, "failed");
      assert.equal(step.exitCode, 7);
      assert.equal(step.diagnostic, expectedDiagnostic);
      assert.equal(rows["changeset:status"].status, "passed");

      const log = await readFile(step.log, "utf8");
      assert.ok(log.split("\n").includes("stderr " + expectedDiagnostic));
      assert.doesNotMatch([log, JSON.stringify(rows), result.stdout, result.stderr].join("\n"),
        /fixtureSecretValueNeverRetain|VISUAL_UNKNOWN_FAILURE|visualComparisons/u);
    }));
  }
  await Promise.all(subtests);
});

test("a missing fixed-visual child script leaves its kernel group failed", { timeout: 60000 }, async context => {
  const invocation = await fixtureInvocation(context, {
    arguments: ["--", "--include-fixed-visuals"],
    omitVisualScript: true,
  });
  const result = await invocation.finish();
  const { rows } = await readReport(invocation);
  const group = rows["verify:generated-skeletons"];
  assert.equal(result.code, 1);
  assert.equal(group.status, "failed");
  assert.equal(group.steps[0].name, "verify:generated-visuals");
  assert.equal(rows["changeset:status"].status, "passed");
  assert.equal(result.trace.includes("run verify:generated-skeletons"), false);
});

async function recordKernelSchedule(failedCommand) {
  const { runKernelSchedule } = await import("../../scripts/verify-builder-kernel.mjs");
  const trace = [];
  const groups = new Map();
  await runKernelSchedule(async (group, commands = [{ args: ["run", group] }]) => {
    const steps = [];
    for (const planned of commands) {
      const command = typeof planned === "function" ? planned(steps) : planned;
      if (command.status === "blocked") {
        steps.push(command);
      } else {
        const invocation = command.args.join(" ");
        trace.push(invocation);
        steps.push({ exitCode: invocation === failedCommand ? 7 : 0 });
      }
    }
    groups.set(group, steps);
    return steps;
  });
  return { trace, groups };
}

test("an observability build failure still runs the ordinary journey and standards", async () => {
  const { trace, groups } = await recordKernelSchedule(observabilityBuild);
  assert.deepEqual([...groups.keys()], expectedGroups);
  assert.deepEqual(trace, expectedCommands.flatMap(childCommand => {
    if (childCommand === "run test:builder-core") return [];
    return [childCommand === "run test:packages" ? packageCommand("standards", "test") : childCommand];
  }));
  assert.equal(groups.get("test:packages")[1].status, "blocked");
  assert.equal(groups.get("test:builder-core")[0].status, "blocked");
});

test("a CLI build failure blocks fixtures while the self-preparing CLI suite still runs", async () => {
  const { trace, groups } = await recordKernelSchedule(cliBuild);
  assert.deepEqual([...groups.keys()], expectedGroups);
  assert.deepEqual(trace, expectedCommands.filter(childCommand => childCommand !== "run test:generated-fixtures"));
  assert.equal(groups.get("test:generated-fixtures")[0].status, "blocked");
  assert.equal(groups.get("test:cli")[0].exitCode, 0);
});

test("a capture refusal and unexpected child signal are failures with separate statuses", { timeout: 60000 }, async context => {
  const invocation = await fixtureInvocation(context, {
    failCapture: true, killChild: "run test:packages",
  });
  const result = await invocation.finish();
  assert.notEqual(result.code, 0);
  assert.ok(!result.completed.includes("run test:generated-jobs"),
    "later work must wait for confirmed cleanup of the signalled stage");
  const { rows } = await readReport(invocation);
  const capture = rows["test:package-boundaries"];
  assert.equal(capture.status, "failed");
  assert.equal(capture.steps[0].capture, "failed");
  assert.match(capture.diagnostic, /log/u);
  const coreBuild = rows["build:builder"].steps[0];
  assert.equal(coreBuild.status, "failed");
  assert.equal(coreBuild.exitCode, 0);
  assert.equal(rows["test:generated-fixtures"].status, "passed");
  const target = JSON.parse(await readFile(join(invocation.directory, "signal-target.json"), "utf8"));
  assert.equal(target.outer.pid, invocation.child.pid);
  assert.equal(target.stage.ppid, target.reporter.pid);
  assert.equal(target.stage.pgid, target.stage.pid);
  context.diagnostic("Owned signal ancestry " + JSON.stringify(target));
  const signalled = rows["test:packages"];
  assert.equal(signalled.status, "failed");
  assert.equal(signalled.steps[0].signal, "SIGKILL");
  assert.equal(signalled.steps[0].capture, "filtered");
  assert.equal(signalled.steps[0].cleanup, "unconfirmed");
  assert.equal(rows["test:generated-jobs"].status, "unstarted");
});

async function waitForFile(path, invocation, attempts = 400) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const content = await readOptional(path);
    if (content) return content;
    assert.equal(invocation.child.exitCode, null, "public command exited before readiness");
    await delay(20);
  }
  assert.fail("timed out waiting for controlled child readiness");
}

async function startDrainFixture(context, options = {}) {
  const token = randomUUID();
  const invocation = await fixtureInvocation(context, { ...options, drainToken: token });
  // Launcher startup can take longer than the ordinary fixture readiness window.
  const leader = await waitForFile(join(invocation.directory, "drain-leader"), invocation, 750);
  const port = Number(await waitForFile(join(invocation.directory, "drain-port"), invocation));
  for (let attempt = 0; attempt < 100; attempt++) {
    const observed = spawnSync("/bin/ps", ["-o", "stat=", "-p", leader], { encoding: "utf8" });
    if (observed.status === 1) {
      await controlDrainListener(port, token, "alive");
      return { invocation, port, token };
    }
    assert.equal(observed.status, 0);
    await delay(20);
  }
  assert.fail("stage leader did not exit while the listener held its pipes");
}

async function assertDrainListenerUnsignalled(invocation, port, token) {
  await controlDrainListener(port, token, "alive");
  assert.equal(await readOptional(join(invocation.directory, "drain-signals")), "");
  await controlDrainListener(port, token, "close");
}

test("a normal stage exit with inherited pipes times out without signalling the listener", {
  timeout: 65000,
  skip: process.platform === "win32" ? "requires Unix process-group evidence" : false,
}, async context => {
  const { invocation, port, token } = await startDrainFixture(context);
  const result = await invocation.finish();
  assert.deepEqual([result.code, result.signal], [1, null]);
  await assertDrainListenerUnsignalled(invocation, port, token);

  const { rows } = await readReport(invocation);
  assert.equal(rows["build:builder"].status, "failed");
  const [core, observability, cli] = rows["build:builder"].steps;
  assert.equal(core.status, "failed");
  assert.equal(core.exitCode, 0);
  assert.equal(core.signal, null);
  assert.equal(core.cleanup, "unconfirmed");
  assert.equal(core.drainExpired, true);
  assert.match(core.diagnostic, /stdio remained open after exit/u);
  const log = await readFile(core.log, "utf8");
  assert.deepEqual(JSON.parse(log.trim().split("\n").at(-1)),
    { exitCode: 0, signal: null, cleanup: "unconfirmed", drainExpired: true });
  assert.equal(observability.status, "unstarted");
  assert.equal(cli.status, "unstarted");
  for (const group of expectedGroups.slice(3)) assert.equal(rows[group].status, "unstarted", group);
  assert.deepEqual(result.trace, ["run test:constitution", "run test:package-boundaries"]);
});

test("an unexpected stage signal stops scheduling without signalling a detached listener", {
  timeout: 65000,
  skip: process.platform === "win32" ? "requires Unix process-group evidence" : false,
}, async context => {
  const { invocation, port, token } = await startDrainFixture(context, { unexpectedSignal: true });
  const result = await invocation.finish();
  await assertDrainListenerUnsignalled(invocation, port, token);

  const { rows } = await readReport(invocation);
  const [core, observability, cli] = rows["build:builder"].steps;
  assert.deepEqual([result.code, result.signal], [1, null]);
  assert.equal(rows["build:builder"].status, "failed");
  assert.equal(core.status, "failed");
  assert.equal(core.exitCode, null);
  assert.equal(core.signal, "SIGKILL");
  const attempts = await readOptional(join(invocation.directory, "reporter-signals"));
  assert.deepEqual({
    cleanup: core.cleanup,
    observability: observability.status,
    cli: cli.status,
    later: rows["test:generated-jobs"].status,
    attemptedSignal: attempts !== "",
  }, { cleanup: "unconfirmed", observability: "unstarted", cli: "unstarted", later: "unstarted", attemptedSignal: false });
  for (const group of expectedGroups.slice(3)) assert.equal(rows[group].status, "unstarted", group);
  assert.deepEqual(result.trace, ["run test:constitution", "run test:package-boundaries"]);
});

test("inherited pipes closing within the grace allow the serial schedule to continue", {
  timeout: 65000,
  skip: process.platform === "win32" ? "requires Unix process-group evidence" : false,
}, async context => {
  const { invocation, port, token } = await startDrainFixture(context);
  await assertDrainListenerUnsignalled(invocation, port, token);

  const result = await invocation.finish();
  const { rows } = await readReport(invocation);
  assert.deepEqual([result.code, result.signal], [0, null]);
  assert.equal(rows["build:builder"].steps[0].status, "passed");
  assert.equal(rows["build:builder"].steps[0].drainExpired, undefined);
  assert.deepEqual(result.trace, expectedCommands.filter(command => command !== coreBuild));
});

test("a foreground interrupt during normal-exit drain releases pipes without signalling the listener", {
  timeout: 65000,
  skip: process.platform === "win32" ? "requires Unix process-group evidence" : false,
}, async context => {
  const { invocation, port, token } = await startDrainFixture(context);
  process.kill(-invocation.child.pid, "SIGINT");
  const result = await invocation.finish();
  assert.ok(result.signal === "SIGINT" || result.code === 130);
  await assertDrainListenerUnsignalled(invocation, port, token);

  const { rows } = await readReport(invocation);
  assert.equal(rows["build:builder"].status, "interrupted");
  const [core, observability, cli] = rows["build:builder"].steps;
  assert.equal(core.exitCode, 0);
  assert.equal(core.signal, null);
  assert.equal(core.drainExpired, undefined);
  assert.equal(core.cleanup, "unconfirmed");
  assert.equal(observability.status, "unstarted");
  assert.equal(cli.status, "unstarted");
  for (const group of expectedGroups.slice(3)) assert.equal(rows[group].status, "unstarted", group);
});

test("foreground interruption flushes completed results and releases an owned separate listener", {
  timeout: 60000,
}, async context => {
  const invocation = await fixtureInvocation(context, { interrupt: true });
  const port = Number(await waitForFile(join(invocation.directory, "ready"), invocation));
  const ownedPid = Number(await readFile(join(invocation.directory, "owned-pid"), "utf8"));
  const report = (await readdir(invocation.reports)).find(name => name.startsWith("builder-kernel-"));
  assert.match(await readFile(join(invocation.reports, report, "results.jsonl"), "utf8"), /test:constitution/u);
  const sentinel = createServer();
  sentinel.listen(0, "127.0.0.1");
  await once(sentinel, "listening");
  context.after(() => sentinel.close());

  process.kill(-invocation.child.pid, "SIGINT");
  const result = await invocation.finish();
  assert.ok(result.signal || result.code !== 0);
  const { rows } = await readReport(invocation);
  assert.equal(rows["test:constitution"].status, "passed");
  assert.equal(rows["test:package-boundaries"].status, "interrupted");
  assert.equal(rows["build:builder"].status, "unstarted");
  assert.equal(rows["changeset:status"].status, "unstarted");
  assert.deepEqual(result.trace, ["run test:constitution", "run test:package-boundaries"]);
  assert.equal(sentinel.listening, true);
  const rebound = createServer();
  rebound.listen(port, "127.0.0.1");
  await once(rebound, "listening");
  await new Promise(resolve => rebound.close(resolve));
  const state = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(ownedPid)], { encoding: "utf8" });
  assert.ok(state.status === 1 || /^Z/u.test(state.stdout.trim()), "owned listener is no longer running");
  assert.equal(rows["test:package-boundaries"].steps[0].cleanup, "complete");
});

test("missing, duplicate and unknown results cannot satisfy required coverage", async () => {
  const { allRequiredPassed } = await import("../../scripts/verify-builder-kernel.mjs");
  const complete = expectedGroups.map(group => ({ group, status: "passed" }));
  const missing = complete.slice(0, -1);
  assert.equal(allRequiredPassed(complete), true);
  assert.equal(allRequiredPassed(missing), false);
  assert.equal(allRequiredPassed([...missing, complete[0]]), false);
  assert.equal(allRequiredPassed([...missing, { group: "other", status: "passed" }]), false);
  assert.equal(allRequiredPassed([...missing, { ...complete.at(-1), status: "unknown" }]), false);
});
