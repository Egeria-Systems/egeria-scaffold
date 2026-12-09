import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const owner = new URL("../../scripts/application-persistence-staging.mjs", import.meta.url);
const fixture = new URL("./fixtures/application-persistence-staging/0001_staging_validation.sql", import.meta.url);
const hash = input => createHash("sha256").update(input).digest("hex");
const migrationName = "0001_staging_validation.sql";
const migrationSha256 = "3740b72d15f0b4e2d6f54c3d8b5cdbfdb98e77b06ebd84526d036c28d5b6555b";
const versionId = "00000000-0000-4000-8000-000000000001";
const deploymentId = "00000000-0000-4000-8000-000000000002";
const databaseId = "00000000-0000-4000-8000-000000000003";
const candidate = { deploymentId: "00000000-0000-4000-8000-000000000004",
  versionId: "00000000-0000-4000-8000-000000000005" };
const activeBaseline = { deploymentId, versionId };
const fixtureBookmark = "synthetic opaque recovery bookmark";
const fixtureReferenceBookmark = "synthetic opaque timestamped bookmark";
const times = {
  scheduledTimeUtc: "2026-12-08T03:35:00.000Z",
  recoveryTimestampUtc: "2026-12-08T03:04:00.000Z",
};
const epoch = Date.parse(times.scheduledTimeUtc);
const now = () => epoch - 25 * 60_000;
const startedAt = now() - 6 * 60_000;
const input = {
  revision: "a".repeat(40),
  accountId: "b".repeat(32),
  origin: "https://stateful-d1-validation-staging.isolated-test.workers.dev",
  baselineDeploymentId: deploymentId,
  baselineVersionId: versionId,
  databaseId,
  ...times,
  recoveryBookmarkSha256: hash(fixtureBookmark),
  recoveryReferenceBookmarkSha256: hash(fixtureReferenceBookmark),
};
const approvedIdentity = [
  2, input.revision, input.accountId, "stateful-d1-validation-staging", input.origin,
  hash(deploymentId), hash(versionId), "stateful-validation-application-staging", databaseId,
  migrationSha256, times.scheduledTimeUtc, times.recoveryTimestampUtc, hash(fixtureBookmark), hash(fixtureReferenceBookmark),
];
const approvedInput = { ...input, authoritySha256: hash(JSON.stringify(approvedIdentity)) };

test("binds retained Worker fingerprints with reviewed targets, SQL, timestamps and recovery evidence", async () => {
  const { bindD1Authority } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  assert.equal(authority.epoch, epoch);
  assert.equal(authority.cron, "35 3 8 12 *");
  assert.equal(authority.recoveryTimestampUtc, "2026-12-08T03:04:00.000Z");
  assert.equal(authority.recoveryBookmarkSha256, hash(fixtureBookmark));
  assert.equal(authority.recoveryReferenceBookmarkSha256, hash(fixtureReferenceBookmark));
  for (const mutation of [
    { revision: "c".repeat(40) },
    { origin: "https://integration-test-deploy.isolated-test.workers.dev" },
    { origin: input.origin + "/somewhere" },
    { databaseId: candidate.versionId },
    { baselineDeploymentId: candidate.deploymentId },
    { baselineVersionId: candidate.versionId },
    { scheduledTimeUtc: "2026-12-08T03:35:13.000Z" },
    { recoveryTimestampUtc: "2026-12-08T03:04:00+00:00" },
    { recoveryBookmarkSha256: "d".repeat(64) },
    { recoveryReferenceBookmarkSha256: undefined },
    { recoveryReferenceBookmarkSha256: "invalid" },
    { recoveryReferenceBookmarkSha256: "d".repeat(64) },
    { recoveryBookmarkSha256: hash(fixtureReferenceBookmark), recoveryReferenceBookmarkSha256: hash(fixtureBookmark) },
  ]) {
    assert.throws(() => bindD1Authority({ ...approvedInput, ...mutation }), /D1_STAGING_AUTHORITY/u);
  }
  assert.equal(hash(await readFile(fixture)), migrationSha256);
});

test("refuses a legacy approval that bound only one recovery bookmark fingerprint", async () => {
  const { bindD1Authority } = await import(owner);
  const legacyDigest = hash(JSON.stringify([1, ...approvedIdentity.slice(1, 5), deploymentId, versionId,
    ...approvedIdentity.slice(7, -1)]));
  assert.throws(() => bindD1Authority({ ...input, recoveryReferenceBookmarkSha256: undefined,
    authoritySha256: legacyDigest }), /D1_STAGING_AUTHORITY_INVALID/u);
});

test("derives only the exact closed staging binding at the native prepared paths", async () => {
  const { bindD1Authority, deriveD1StagingConfig } = await import(owner);
  const template = JSON.parse(await readFile(new URL("../../fixtures/generated/app-persistence-0.3.0-next-16.4.5/apps/web/wrangler.jsonc", import.meta.url)));
  const authority = bindD1Authority(approvedInput);
  const config = deriveD1StagingConfig(template, "/tmp/qualified/apps/web", authority);
  assert.deepEqual(Object.keys(config.env), ["staging"]);
  assert.equal(config.main, "/tmp/qualified/apps/web/.open-next/worker.js");
  assert.equal(config.env.staging.assets.run_worker_first, true);
  assert.deepEqual(config.env.staging.d1_databases, [{
    binding: "APP_DB", database_name: "stateful-validation-application-staging",
    database_id: databaseId, migrations_dir: "/tmp/qualified/apps/web/migrations", migrations_table: "d1_migrations",
  }]);
  assert.deepEqual(config.env.staging.vars, {
    APPLICATION_ENVIRONMENT: "staging", APPLICATION_DATABASE_ENVIRONMENT: "staging", D1_SCHEDULED_EPOCH: String(epoch),
  });
  assert.equal(config.env.staging.workers_dev, false);
  assert.equal(config.env.staging.preview_urls, false);
  assert.equal(config.env.staging.triggers, undefined);
  assert.equal(config.env.staging.routes, undefined);
  assert.equal(config.d1_databases, undefined);
  assert.throws(() => deriveD1StagingConfig({ ...template, env: { staging: {} } }, "/tmp/qualified/apps/web", authority),
    /D1_STAGING_CONFIGURATION/u);
});

test("allows credential-free time before arming and reserves the full cleanup window for the fixed UTC slot", async () => {
  const { bindD1Authority, requireD1ScheduleWindow } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  assert.equal(requireD1ScheduleWindow(authority, { now: epoch - 31 * 60_000, startedAt, arming: false }), epoch - 29 * 60_000);
  assert.equal(requireD1ScheduleWindow(authority, { now: now(), startedAt, arming: true }), now());
  for (const [at, start] of [
    [epoch - 31 * 60_000, startedAt],
    [epoch - 19 * 60_000, startedAt],
    [now(), now() - 70 * 60_000],
  ]) {
    assert.throws(() => requireD1ScheduleWindow(authority, { now: at, startedAt: start, arming: true }), /D1_STAGING_SLOT/u);
  }
});

const empty = [];
const populated = [
  { type: "table", name: "d1_migrations", sql: 'CREATE TABLE "d1_migrations"(\n\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,\n\t\tname       TEXT UNIQUE,\n\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\n\t)' },
  { type: "table", name: "staging_validation_witness", sql: "CREATE TABLE staging_validation_witness (id INTEGER PRIMARY KEY, marker TEXT NOT NULL)" },
];
const migratedData = { ledger: [{ id: 1, name: migrationName }], witnesses: [{ id: 1, marker: "synthetic-stage-validation" }] };

test("dispatch qualification authenticates the first run and retries only an empty GitHub inventory", async () => {
  const { mkdtemp, rm, readFile, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = await mkdtemp(join(tmpdir(), "d1-dispatch-confirmation-"));
  try {
    const entry = join(scratch, "dispatch-provider.mjs");
    const trace = join(scratch, "trace.jsonl");
    await writeFile(entry, `
      import assert from "node:assert/strict";
      import { appendFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import timers from "node:timers/promises";
      const log = ${JSON.stringify(trace)};
      const scenario = process.env.D1_DISPATCH_TEST_CASE;
      let seen = 0;
      timers.setTimeout = async delay => assert(Number.isInteger(delay) && delay >= 1 && delay <= 16_000);
      syncBuiltinESMExports();
      globalThis.fetch = async (resource, options) => {
        const url = new URL(resource);
        assert.equal(url.origin, "https://api.github.com");
        assert(url.pathname.endsWith("/application-persistence-certification.yml/runs"));
        assert.equal(url.searchParams.get("head_sha"), process.env.EXPECTED_REVISION);
        assert.equal(options.headers.Authorization, "Bearer synthetic-dispatch-token");
        assert.equal(options.redirect, "error");
        appendFileSync(log, JSON.stringify(scenario) + "\\n");
        if (scenario === "forbidden") return Response.json({}, { status: 403 });
        if (scenario === "delayed" && seen++ === 0) return Response.json({ total_count: 0, workflow_runs: [] });
        const run = { id: Number(process.env.GITHUB_RUN_ID), run_attempt: 1, head_branch: "main",
          head_sha: process.env.EXPECTED_REVISION, event: "workflow_dispatch",
          path: ".github/workflows/application-persistence-certification.yml" };
        return scenario === "duplicate" ? Response.json({ total_count: 2, workflow_runs: [run, { ...run, id: run.id + 1 }] }) :
          Response.json({ total_count: 1, workflow_runs: [run] });
      };
    `);
    const invoke = (scenario, token) => execFileSync(process.execPath,
      ["--import", entry, fileURLToPath(owner), "verify-dispatch"], {
        env: { PATH: process.env.PATH, RUNNER_TEMP: scratch, GITHUB_SHA: input.revision, EXPECTED_REVISION: input.revision,
          GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_RUN_ATTEMPT: "1",
          GITHUB_RUN_ID: "12345", D1_DISPATCH_TEST_CASE: scenario, GITHUB_TOKEN: token },
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      });
    const token = "synthetic-dispatch-token";
    assert.equal(JSON.parse(invoke("delayed", token)).ok, true);
    assert.throws(() => invoke("duplicate", token), error => error.status === 1 && error.stderr.includes("D1_STAGING_DISPATCH_UNCONFIRMED"));
    assert.throws(() => invoke("forbidden", token), error => error.status === 1 && error.stderr.includes("D1_STAGING_DISPATCH_HTTP_UNCONFIRMED"));
    assert.throws(() => invoke("no-token", ""), error => error.status === 1 && error.stderr.includes("D1_STAGING_DISPATCH_CREDENTIAL_INVALID"));
    assert.deepEqual((await readFile(trace, "utf8")).trim().split("\n").map(line => JSON.parse(line)),
      ["delayed", "delayed", "duplicate", "forbidden"]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

function migrationAdapters(options = {}) {
  let applied = false;
  const effects = [];
  return { effects, adapters: {
    now,
    async identity() { return { uuid: databaseId, name: "stateful-validation-application-staging", version: "production" }; },
    async schema() { return applied ? populated : empty; },
    async bookmark(timestamp) { effects.push(["bookmark", timestamp]); return fixtureReferenceBookmark; },
    async verifyCandidate() { effects.push(["candidate"]); },
    async verifyMain() { effects.push(["main"]); },
    async record(name, receipt) { effects.push([name, receipt]); },
    async apply() { effects.push(["apply"]); applied = true; },
    async readWitness() { return migratedData; },
    ...options,
  } };
}

test("uses one guarded native apply, requires exact post-write evidence and records drift refusal", async () => {
  const { bindD1Authority, runD1Migration } = await import(owner);
  const { adapters, effects } = migrationAdapters();
  const result = await runD1Migration(bindD1Authority(approvedInput), startedAt, adapters);
  assert.deepEqual(effects.map(effect => effect[0]), ["bookmark", "candidate", "migration-intent", "main", "apply"]);
  assert.deepEqual(effects[0], ["bookmark", times.recoveryTimestampUtc]);
  assert.equal(effects[2][1].recoveryTimestampUtc, times.recoveryTimestampUtc);
  assert.equal(effects[2][1].recoveryBookmarkSha256, hash(fixtureBookmark));
  assert.equal(effects[2][1].recoveryReferenceBookmarkSha256, hash(fixtureReferenceBookmark));
  assert.equal(result.migration, migrationName);
  assert.equal(result.driftRefused, true);
  assert.equal(result.beforeSchemaSha256, hash("[]"));
  assert.equal(result.afterSchemaSha256, hash(JSON.stringify(populated)));
  const evidence = JSON.stringify({ result, effects });
  assert(!evidence.includes(fixtureBookmark));
  assert(!evidence.includes(fixtureReferenceBookmark));
});

test("allows a timestamped bookmark to equal the retained current bookmark", async () => {
  const { bindD1Authority, runD1Migration } = await import(owner);
  const bookmarkSha256 = hash(fixtureBookmark);
  const { adapters, effects } = migrationAdapters({ bookmark: async () => fixtureBookmark });
  const authority = bindD1Authority({ ...input, recoveryReferenceBookmarkSha256: bookmarkSha256,
    authoritySha256: hash(JSON.stringify([...approvedIdentity.slice(0, -1), bookmarkSha256])) });
  await runD1Migration(authority, startedAt, adapters);
  assert.equal(effects.filter(([operation]) => operation === "apply").length, 1);
});

test("refuses wrong target, nonempty schema, bad bookmark, stale main, and keeps a failed apply unconfirmed", async () => {
  const { bindD1Authority, runD1Migration } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  for (const [overrides, pattern] of [
    [{ identity: async () => ({ uuid: candidate.versionId, name: "stateful-validation-application-staging" }) }, /D1_STAGING_DATABASE/u],
    [{ schema: async () => populated }, /D1_STAGING_SCHEMA_DRIFT/u],
    [{ bookmark: async () => undefined }, /D1_STAGING_BOOKMARK/u],
    [{ bookmark: async () => fixtureBookmark }, /D1_STAGING_BOOKMARK/u],
    [{ bookmark: async () => "different" }, /D1_STAGING_BOOKMARK/u],
    [{ verifyMain: async () => { throw Error("stale comparison"); } }, /stale comparison/u],
    [{ now: () => epoch - 18 * 60_000 }, /D1_STAGING_SLOT/u],
  ]) {
    const { adapters, effects } = migrationAdapters(overrides);
    await assert.rejects(runD1Migration(authority, startedAt, adapters), pattern);
    assert(!effects.some(([name]) => name === "apply"));
  }
  const recoveryTimestampUtc = new Date(epoch - 7 * 24 * 60 * 60_000).toISOString();
  const expiringFields = [...approvedIdentity.slice(0, 11), recoveryTimestampUtc,
    hash(fixtureBookmark), hash(fixtureReferenceBookmark)];
  const expiring = bindD1Authority({ ...approvedInput, recoveryTimestampUtc, authoritySha256: hash(JSON.stringify(expiringFields)) });
  const expiredByCleanup = migrationAdapters();
  await assert.rejects(runD1Migration(expiring, startedAt, expiredByCleanup.adapters), /D1_STAGING_BOOKMARK_INVALID/u);
  assert.deepEqual(expiredByCleanup.effects, []);

  let applications = 0;
  const failed = migrationAdapters({ apply: async () => { applications++; throw Error("lost response"); },
    readWitness: async () => assert.fail("cannot certify an unconfirmed mutation") });
  await assert.rejects(runD1Migration(authority, startedAt, failed.adapters), /D1_STAGING_MIGRATION_UNCONFIRMED/u);
  assert.equal(applications, 1);
  assert.deepEqual(failed.effects.slice(-2).map(effect => effect[0]), ["migration-intent", "main"]);
});

test("refuses unexpected post-migration objects or duplicate synthetic witness rows", async () => {
  const { bindD1Authority, runD1Migration } = await import(owner);
  for (const overrides of [
    { schema: async () => [] },
    { readWitness: async () => ({ ...migratedData, witnesses: [...migratedData.witnesses, ...migratedData.witnesses] }) },
    { readWitness: async () => ({ ...migratedData, ledger: [{ id: 1, name: "other.sql" }] }) },
  ]) {
    const { adapters } = migrationAdapters(overrides);
    await assert.rejects(runD1Migration(bindD1Authority(approvedInput), startedAt, adapters), /D1_STAGING_MIGRATION_EVIDENCE/u);
  }
});

test("verifies the retained migration read-only against its exact identity, schema, ledger and witness", async () => {
  const { bindD1Authority, verifyD1MigratedDatabase } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const schemaSha256 = hash(JSON.stringify(populated));
  const valid = migrationAdapters({ schema: async () => populated });
  await verifyD1MigratedDatabase(authority, valid.adapters, schemaSha256);
  assert.deepEqual(valid.effects, []);

  for (const [overrides, reason] of [
    [{ identity: async () => ({ uuid: candidate.versionId, name: "stateful-validation-application-staging" }) }, /D1_STAGING_DATABASE_INVALID/u],
    [{ schema: async () => empty }, /D1_STAGING_MIGRATION_EVIDENCE_INVALID/u],
    [{ readWitness: async () => ({ ...migratedData, witnesses: [] }) }, /D1_STAGING_MIGRATION_EVIDENCE_INVALID/u],
  ]) {
    const refused = migrationAdapters({ schema: async () => populated, ...overrides });
    await assert.rejects(verifyD1MigratedDatabase(authority, refused.adapters, schemaSha256), reason);
    assert.deepEqual(refused.effects, []);
  }
  await assert.rejects(verifyD1MigratedDatabase(authority, valid.adapters, "f".repeat(64)),
    /D1_STAGING_MIGRATION_EVIDENCE_INVALID/u);
});

test("refuses a schema change after verifying the pre-migration snapshot", async () => {
  const { bindD1Authority, runD1Migration } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  let observedSchema = empty;
  const { adapters, effects } = migrationAdapters({
    schema: async () => observedSchema,
    async verifyMain() { observedSchema = populated; },
  });

  await assert.rejects(runD1Migration(authority, startedAt, adapters), /D1_STAGING_SCHEMA_DRIFT/u);
  assert(!effects.some(([operation]) => operation === "apply"));
  assert.deepEqual(effects.at(-1), ["migration-refused", {
    authoritySha256: authority.authoritySha256, providerWriteAttempted: false,
  }]);
});

function workerAdapters({ schedules = [], live = candidate } = {}) {
  const actions = [];
  const workers = { get active() { return live; } };
  const adapters = {
    now, verifyMain: async () => { actions.push("main"); },
    async inspect() { return { ...workers.active, schedules }; },
    async readScheduleState() { return { ...workers.active, schedules }; },
    async verifyBaseline() { actions.push("inert-baseline"); },
    async setSchedules(next) { actions.push(next); schedules = next; },
    async activateBaseline() {
      actions.push("park");
      live = { ...activeBaseline, deploymentId: "00000000-0000-4000-8000-000000000006" };
      return live;
    },
    async propagate() { actions.push("propagate"); },
    async verifyNoIngress() { actions.push("check-ingress"); },
    async record(name) { actions.push(name); },
  };
  return { actions, adapters };
}

test("arms one reviewed slot and closes only its exact schedule and version without a second activation", async () => {
  const { armD1Schedule, bindD1Authority, closeD1Worker } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const { actions, adapters } = workerAdapters();
  await armD1Schedule(authority, candidate, startedAt, adapters);
  assert.deepEqual(actions, ["arm-intent", "main", [authority.cron]]);
  await closeD1Worker(authority, candidate, true, adapters);
  assert.deepEqual(actions.slice(3), ["inert-baseline", [], "park", "propagate", "check-ingress"]);
});

test("holds unsafe automation for a changed version, extra schedule, or unconfirmed arm", async () => {
  const { bindD1Authority, closeD1Worker } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  for (const scenario of [{ live: activeBaseline }, { schedules: [authority.cron, "0 0 1 1 *"] }]) {
    const { actions, adapters } = workerAdapters(scenario);
    await assert.rejects(closeD1Worker(authority, candidate, true, adapters), /D1_STAGING_CLEANUP_IDENTITY/u);
    assert.deepEqual(actions, []);
  }
  const unownedSchedule = workerAdapters({ schedules: [authority.cron] });
  await assert.rejects(closeD1Worker(authority, candidate, undefined, unownedSchedule.adapters),
    /D1_STAGING_CLEANUP_IDENTITY_INVALID/u);
  assert.deepEqual(unownedSchedule.actions, []);

  const { actions, adapters } = workerAdapters({ schedules: [authority.cron] });
  await assert.rejects(closeD1Worker(authority, candidate, false, adapters), /D1_STAGING_ARM_UNCONFIRMED/u);
  assert.deepEqual(actions, ["inert-baseline", [], "park", "propagate", "check-ingress"]);
});

test("independent observation requires the approved native minute, exact deployed version and the synthetic read", async () => {
  const { bindD1Authority, validateD1Observation } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const witness = { versionId: candidate.versionId, event: "D1_SCHEDULED_WITNESS_PASSED", scheduledTime: epoch + 20_351 };
  const latest = { ...witness, scheduledTime: epoch + 59_999 };
  const observation = { events: [witness, latest], database: migratedData };
  assert.deepEqual(validateD1Observation(authority, candidate, observation), { matchingEvents: 2 });
  const first = { ...witness, requestId: "observed-request-one" };
  const second = { ...witness, requestId: "observed-request-two" };
  for (const unidentified of [witness, { ...witness, requestId: "" }, { ...witness, requestId: " " }]) {
    assert.deepEqual(validateD1Observation(authority, candidate, { ...observation, events: [first, unidentified] }),
      { matchingEvents: 2 });
  }
  assert.deepEqual(validateD1Observation(authority, candidate, { ...observation, events: [first, first] }),
    { matchingEvents: 2, distinctInvocations: 1, duplicateInvocations: 0 });
  assert.deepEqual(validateD1Observation(authority, candidate, { ...observation, events: [first, first, second] }),
    { matchingEvents: 3, distinctInvocations: 2, duplicateInvocations: 1 });
  for (const invalid of [
    { ...observation, events: [] },
    { ...observation, events: [{ ...witness, versionId }] },
    { ...observation, events: [{ ...witness, scheduledTime: epoch - 1 }] },
    { ...observation, events: [{ ...witness, scheduledTime: epoch + 60_000 }] },
    { ...observation, events: [{ ...witness, scheduledTime: epoch + 1.5 }] },
    { ...observation, events: [{ ...witness, scheduledTime: String(epoch) }] },
    { ...observation, database: { ...migratedData, witnesses: [] } },
  ]) assert.throws(() => validateD1Observation(authority, candidate, invalid), /D1_STAGING_OBSERVATION/u);
});

test("verifies independent observation from the approved fingerprints and hosted version receipt", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { bindD1Authority } = await import(owner);
  const scratch = await mkdtemp(join(tmpdir(), "d1-independent-observation-"));
  try {
    const path = join(scratch, "observation.json");
    const { baselineDeploymentId, baselineVersionId, ...approved } = approvedInput;
    const authority = { ...approved, baselineDeploymentSha256: hash(baselineDeploymentId),
      baselineVersionSha256: hash(baselineVersionId) };
    assert.throws(() => bindD1Authority(authority), /D1_STAGING_AUTHORITY_INVALID/u);
    const deployedReceipt = { revision: input.revision, authoritySha256: approvedInput.authoritySha256,
      scheduledTimeUtc: times.scheduledTimeUtc, versionFingerprint: hash(candidate.versionId),
      workerFingerprint: hash(JSON.stringify([candidate.deploymentId, candidate.versionId])) };
    const event = { versionId: candidate.versionId, event: "D1_SCHEDULED_WITNESS_PASSED", scheduledTime: epoch + 20_351,
      requestId: "observed-invocation" };
    const packet = { authority, deployment: candidate, deployedReceipt, observation: { events: [event], database: migratedData } };
    const verify = () => execFileSync(process.execPath, [fileURLToPath(owner), "verify-independent-observation", path], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });

    await writeFile(path, JSON.stringify(packet));
    assert.deepEqual(JSON.parse(verify()), { ok: true, matchingEvents: 1, distinctInvocations: 1, duplicateInvocations: 0 });

    await writeFile(path, JSON.stringify({ ...packet, authority: { ...authority, baselineDeploymentSha256: "d".repeat(64) } }));
    assert.throws(verify, error => error.status === 1 && error.stderr.includes("D1_STAGING_AUTHORITY_INVALID"));
    await writeFile(path, JSON.stringify({ ...packet, deployment: { ...candidate, deploymentId } }));
    assert.throws(verify, error => error.status === 1 && error.stderr.includes("D1_STAGING_OBSERVATION_INVALID"));
    await writeFile(path, JSON.stringify({ ...packet, deployedReceipt: { ...deployedReceipt, versionFingerprint: hash(versionId) } }));
    assert.throws(verify, error => error.status === 1 && error.stderr.includes("D1_STAGING_OBSERVATION_INVALID"));
    await writeFile(path, JSON.stringify({ ...packet, observation: { ...packet.observation, events: [{ ...event, versionId }] } }));
    assert.throws(verify, error => error.status === 1 && error.stderr.includes("D1_STAGING_OBSERVATION_INVALID"));
  } finally {
    await rm(scratch, { recursive: true });
  }
});

test("keeps the ordinary generated two-target migration and deployment outside this certification module", () => {
  const script = fileURLToPath(new URL("../../fixtures/generated/app-persistence-0.3.0-next-16.4.5/apps/web/scripts/check-application-database.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, ["--experimental-strip-types", script, "remote-migrate"], {
    env: { PATH: process.env.PATH, APPLICATION_ENVIRONMENT: "staging", APPLICATION_DATABASE_ENVIRONMENT: "staging",
      STAGING_APPLICATION_DATABASE_ID: databaseId },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }), error => error.status === 1 && error.stderr.includes("APPLICATION_DATABASE_IDS_REQUIRED"));
});


test("Worker control reads documented immutable version metadata and rejects wrong binding, extra ingress or split traffic", async () => {
  const { bindD1Authority, createD1WorkerControl } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const worker = "/stateful-d1-validation-staging";
  const prefix = "/workers/scripts" + worker;
  const account = "/client/v4/accounts/" + input.accountId;
  const correctBinding = { name: "APP_DB", type: "d1", database_id: databaseId };
  const replies = {
    ["/workers/subdomain"]: { subdomain: "isolated-test" },
    [prefix + "/deployments"]: { deployments: [{
      id: candidate.deploymentId, created_on: "2026-12-08T03:09:00Z",
      versions: [{ version_id: candidate.versionId, percentage: 100 }],
    }] },
    [prefix + "/subdomain"]: { enabled: false, previews_enabled: false },
    [prefix + "/secrets"]: [],
    ["/workers/domains?service=stateful-d1-validation-staging"]: [],
    ["/workers/workers" + worker + "/versions/" + candidate.versionId]: {
      id: candidate.versionId, assets: { config: { run_worker_first: true } }, bindings: [
        correctBinding,
        { name: "APPLICATION_ENVIRONMENT", type: "plain_text", text: "staging" },
        { name: "APPLICATION_DATABASE_ENVIRONMENT", type: "plain_text", text: "staging" },
        { name: "D1_SCHEDULED_EPOCH", type: "plain_text", text: String(epoch) },
        { name: "ASSETS", type: "assets" },
        { name: "CF_VERSION_METADATA", type: "version_metadata" },
      ],
    },
    [prefix + "/schedules"]: { schedules: [] },
  };
  const paths = [];
  const control = overrides => createD1WorkerControl(authority, "worker-fixture", async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer worker-fixture");
    assert.equal(options.method, "GET");
    assert(url.startsWith("https://api.cloudflare.com" + account));
    const path = url.slice(("https://api.cloudflare.com" + account).length);
    paths.push(path);
    const result = { ...replies, ...overrides }[path];
    assert.notEqual(result, undefined, path);
    return Response.json({ success: true, result });
  });
  const inspect = overrides => control(overrides).inspect();
  assert.deepEqual(await inspect(), { ...candidate, schedules: [] });
  assert.equal(paths.filter(path => path.endsWith("/deployments")).length, 2);
  const previousReads = paths.length;
  assert.deepEqual(await control().readScheduleState(), { ...candidate, schedules: [] });
  assert.deepEqual(paths.slice(previousReads), [prefix + "/deployments", prefix + "/schedules"]);
  const versionPath = "/workers/workers" + worker + "/versions/" + candidate.versionId;
  for (const wrong of [
    { [prefix + "/subdomain"]: { enabled: false, previews_enabled: true } },
    { ["/workers/domains?service=stateful-d1-validation-staging"]: [{ service: worker.slice(1) }] },
    { [versionPath]: { ...replies[versionPath], bindings: replies[versionPath].bindings.slice(1) } },
    { [versionPath]: { ...replies[versionPath], bindings: [
      { ...correctBinding, database_id: versionId }, ...replies[versionPath].bindings.slice(1),
    ] } },
    { [versionPath]: { ...replies[versionPath], assets: { config: { run_worker_first: false } } } },
  ]) await assert.rejects(inspect(wrong), /D1_STAGING_WORKER_(INGRESS|BINDINGS)_INVALID/u);
});

test("verifies omitted inert bindings using the exact script-version inventory", async () => {
  const { bindD1Authority, createD1WorkerControl } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const base = "https://api.cloudflare.com/client/v4/accounts/" + input.accountId + "/workers/";
  const primary = base + "workers/stateful-d1-validation-staging/versions/" + versionId;
  const alternate = base + "scripts/stateful-d1-validation-staging/versions/" + versionId;
  const verifyBaseline = (detail, inventory) => {
    const calls = [];
    const control = createD1WorkerControl(authority, "worker-fixture", async (url, { method }) => {
      assert.equal(method, "GET");
      assert(url === primary || url === alternate);
      calls.push(url);
      return Response.json({ success: true, result: url === primary ? detail : inventory });
    });
    return { calls, result: control.verifyBaseline(versionId) };
  };
  const emptyInventory = { id: versionId, resources: { bindings: [] } };

  const omitted = verifyBaseline({ id: versionId }, emptyInventory);
  await omitted.result;
  assert.deepEqual(omitted.calls, [primary, alternate]);

  const explicit = verifyBaseline({ id: versionId, bindings: [] }, {});
  await explicit.result;
  assert.deepEqual(explicit.calls, [primary]);

  const malformed = verifyBaseline({ id: versionId, bindings: null }, emptyInventory);
  await assert.rejects(malformed.result, /D1_STAGING_WORKER_BINDINGS_INVALID/u);
  assert.deepEqual(malformed.calls, [primary]);

  for (const inventory of [
    { ...emptyInventory, id: candidate.versionId },
    { id: versionId, resources: {} },
    { id: versionId, resources: { bindings: [{ name: "APP_DB", type: "d1", database_id: databaseId }] } },
  ]) {
    const refused = verifyBaseline({ id: versionId }, inventory);
    await assert.rejects(refused.result, /D1_STAGING_WORKER_BINDINGS_INVALID/u);
    assert.deepEqual(refused.calls, [primary, alternate]);
  }
});

test("D1 control uses only the approved immutable database and timestamp, with read-only SQL and no retries", async () => {
  const { bindD1Authority, createD1DatabaseControl } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const calls = [];
  const database = createD1DatabaseControl(authority, "database-fixture", async (url, options) => {
    const path = url.replace("https://api.cloudflare.com/client/v4/accounts/" + input.accountId + "/d1/database/" + databaseId, "");
    assert(!path.startsWith("http"));
    assert.equal(options.headers.Authorization, "Bearer database-fixture");
    assert.equal(options.redirect, "error");
    calls.push(path);
    if (path.startsWith("/time_travel/bookmark?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      assert.deepEqual([...params], [["timestamp", times.recoveryTimestampUtc]]);
      assert.equal(options.method, "GET");
      return Response.json({ success: true, result: { bookmark: fixtureReferenceBookmark } });
    }
    assert.equal(path, "/query");
    assert.equal(options.method, "POST");
    assert.match(JSON.parse(options.body).sql, /^SELECT /u);
    return new Response(null, { status: 500 });
  });
  assert.equal(await database.bookmark(times.recoveryTimestampUtc), fixtureReferenceBookmark);
  await assert.rejects(database.bookmark("2026-12-08T03:04:01.000Z"), /D1_STAGING_BOOKMARK_INVALID/u);
  await assert.rejects(database.schema(), /D1_STAGING_CONTROL_PLANE_UNCONFIRMED/u);
  assert.equal(calls.length, 2);
});


test("rechecks main and the fixed slot after journaling migration, deployment and arm intent", async context => {
  const { armD1Schedule, bindD1Authority, deployD1Candidate, runD1Migration } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const operations = {
    migration: ({ guards, apply }) => runD1Migration(authority, startedAt, migrationAdapters({ ...guards, apply }).adapters),
    deploy: ({ guards, apply }) => deployD1Candidate(authority, startedAt, {
      ...guards, verifyInitialBaseline: async () => {}, verifyCandidate: async () => {}, deploy: apply,
    }),
    arm: ({ guards, apply }) => armD1Schedule(authority, candidate, startedAt, {
      ...guards, setSchedules: apply,
      inspect: async () => ({ ...candidate, schedules: [] }),
      readScheduleState: async () => ({ ...candidate, schedules: [] }),
    }),
  };
  for (const [operation, run] of Object.entries(operations)) {
    for (const refuse of ["main", "slot"]) {
      await context.test(operation + " refuses a stale " + refuse, async () => {
        const events = [];
        let journalFinished = false;
        const guards = {
          now: () => journalFinished && refuse === "slot" ? epoch - 19 * 60_000 : now(),
          async record(key, data) {
            events.push(key);
            if (key.endsWith("-refused")) {
              assert.equal(data.providerWriteAttempted, false);
            } else {
              await Promise.resolve();
              journalFinished = true;
            }
          },
          async verifyMain() {
            events.push("main");
            if (journalFinished && refuse === "main") throw Error("main advanced while recording intent");
          },
        };
        const apply = async () => { events.push("provider write"); return candidate.versionId; };
        await assert.rejects(run({ guards, apply }), refuse === "main" ? /main advanced/u : /D1_STAGING_SLOT_UNREACHABLE/u);
        assert.deepEqual(events, [operation + "-intent", "main", operation + "-refused"]);
      });
    }
  }
});

test("always-run cleanup distinguishes refused deployment intent from an unconfirmed attempt", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = await mkdtemp(join(tmpdir(), "d1-refused-deploy-"));
  try {
    const directory = join(scratch, "application-persistence-certification");
    await mkdir(directory);
    const write = (path, value) => writeFile(join(directory, path + ".json"), JSON.stringify(value));
    await write("authority", approvedInput);
    await write("start", { startedAt });
    await write("deploy-intent", { authoritySha256: approvedInput.authoritySha256 });
    const noNetwork = join(scratch, "no-network.mjs");
    await writeFile(noNetwork, "globalThis.fetch = () => { throw new Error('unexpected provider request'); };\n");
    const close = () => execFileSync(process.execPath, ["--import", noNetwork, fileURLToPath(owner), "close"], {
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: scratch, GITHUB_SHA: input.revision, EXPECTED_REVISION: input.revision,
        GITHUB_REF: "refs/heads/main", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold",
        D1_WORKER_TOKEN: "synthetic-unused-token",
      },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    const unconfirmed = error => error.status === 1 && error.stderr.includes("D1_STAGING_CONTROL_PLANE_UNCONFIRMED");
    assert.throws(close, unconfirmed);
    await write("deploy-refused", { authoritySha256: "d".repeat(64), providerWriteAttempted: false });
    assert.throws(close, unconfirmed);
    await write("deploy-refused", { authoritySha256: approvedInput.authoritySha256, providerWriteAttempted: false });
    assert.deepEqual(JSON.parse(close()), { ok: true, workerWriteAttempted: false });
  } finally {
    await rm(scratch, { recursive: true });
  }
});


test("always-run cleanup parks the journaled version after failed qualification", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = await mkdtemp(join(tmpdir(), "d1-qualification-cleanup-"));
  try {
    const directory = join(scratch, "application-persistence-certification");
    await mkdir(join(directory, "receipts"), { recursive: true });
    const write = (name, value) => writeFile(join(directory, name + ".json"), JSON.stringify(value));
    await write("authority", approvedInput);
    await write("start", { startedAt });
    await write("deploy-intent", { authoritySha256: approvedInput.authoritySha256 });
    await write("deployed-version", { authoritySha256: approvedInput.authoritySha256, versionId: candidate.versionId });
    const trace = join(scratch, "provider-trace.jsonl");
    const preload = join(scratch, "closed-worker-provider.mjs");
    const parked = { ...activeBaseline, deploymentId: "00000000-0000-4000-8000-000000000006" };
    await writeFile(preload, `
      import assert from "node:assert/strict";
      import { appendFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import timers from "node:timers/promises";

      const { candidate, parked, input, trace } = ${JSON.stringify({ candidate, parked, input, trace })};
      const worker = "/stateful-d1-validation-staging";
      const scripts = "/workers/scripts" + worker;
      const versions = "/workers/workers" + worker + "/versions/";
      let active = { ...candidate, versionId: process.env.D1_TEST_ACTIVE_VERSION };
      const schedule = process.env.D1_TEST_SCHEDULE;
      const observe = (method, path) => appendFileSync(trace, JSON.stringify([method, path]) + "\\n");

      timers.setTimeout = async delay => assert.equal(delay, 15 * 60_000);
      syncBuiltinESMExports();
      globalThis.fetch = async (url, options) => {
        if (url.startsWith(input.origin + "/")) {
          const path = url.slice(input.origin.length);
          assert.equal(options.redirect, "manual");
          assert(["/api/health", "/"].includes(path));
          observe("anonymous", path);
          return new Response(null, { status: 403 });
        }
        const api = "https://api.cloudflare.com/client/v4/accounts/" + input.accountId;
        assert(url.startsWith(api + "/"));
        const path = url.slice(api.length);
        observe(options.method, path);
        let result;
        if (path === scripts + "/deployments" && options.method === "POST") {
          const target = { strategy: "percentage", versions: [{ version_id: parked.versionId, percentage: 100 }] };
          assert.deepEqual(JSON.parse(options.body), target);
          if (process.env.D1_TEST_PARK_RESPONSE !== "active-not-parked") active = parked;
          result = { id: parked.deploymentId };
          if (process.env.D1_TEST_PARK_RESPONSE === "conflicting-strategy") result.strategy = "unsupported";
          if (process.env.D1_TEST_PARK_RESPONSE === "conflicting-version") result.versions = [{
            version_id: candidate.versionId, percentage: 100,
          }];
        } else {
          assert.equal(options.method, "GET");
          result = {
            "/workers/subdomain": { subdomain: "isolated-test" },
            [scripts + "/deployments"]: { deployments: [{
              id: active.deploymentId, created_on: "2026-12-08T03:09:00Z",
              versions: [{ version_id: active.versionId, percentage: 100 }],
            }] },
            [scripts + "/subdomain"]: { enabled: false, previews_enabled: false },
            [scripts + "/secrets"]: [],
            "/workers/domains?service=stateful-d1-validation-staging": [],
            [scripts + "/schedules"]: { schedules: schedule ? [{ cron: schedule }] : [] },
            [versions + candidate.versionId]: {
              id: candidate.versionId, bindings: [], assets: { config: { run_worker_first: false } },
            },
            [versions + parked.versionId]: { id: parked.versionId, bindings: [] },
          }[path];
        }
        assert.notEqual(result, undefined, path);
        return Response.json({ success: true, result });
      };
    `);
    const close = (activeVersion = candidate.versionId, schedule = "", parkResponse = "") => execFileSync(process.execPath,
      ["--import", preload, fileURLToPath(owner), "close"], {
        env: {
          PATH: process.env.PATH, RUNNER_TEMP: scratch, GITHUB_SHA: input.revision, EXPECTED_REVISION: input.revision,
          GITHUB_REF: "refs/heads/main", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold",
          D1_WORKER_TOKEN: "synthetic-unused-token", D1_TEST_ACTIVE_VERSION: activeVersion, D1_TEST_SCHEDULE: schedule,
          D1_TEST_PARK_RESPONSE: parkResponse,
        },
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      });
    const calls = async () => (await readFile(trace, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const result = JSON.parse(close());
    assert.equal(result.ok, true);
    assert.equal(result.closedVersionFingerprint, hash(parked.versionId));
    const recovery = await calls();
    const mutations = recovery.filter(([method]) => method === "PUT" || method === "POST");
    assert.deepEqual(mutations, [["POST", "/workers/scripts/stateful-d1-validation-staging/deployments"]]);
    const baselineDetail = "/workers/workers/stateful-d1-validation-staging/versions/" + parked.versionId;
    assert.equal(recovery.filter(([method, path]) => method === "GET" && path === baselineDetail).length, 2);
    assert(!recovery.some(([, path]) => path.endsWith("/versions/" + candidate.versionId)));
    assert.deepEqual(recovery.slice(-2), [["anonymous", "/api/health"], ["anonymous", "/"]]);
    const receipt = JSON.parse(await readFile(join(directory, "receipts", "closure.json"), "utf8"));
    assert.equal(receipt.closedVersionFingerprint, hash(parked.versionId));

    const refused = error => error.status === 1 && error.stderr.includes("D1_STAGING_CLEANUP_IDENTITY_INVALID");
    assert.throws(() => close(versionId), refused);
    assert.throws(() => close(candidate.versionId, "0 0 1 1 *"), refused);
    assert.throws(() => close(candidate.versionId, "35 3 8 12 *"), refused);
    const refusals = (await calls()).slice(recovery.length);
    assert(refusals.every(([method]) => method === "GET"));

    await write("arm-intent", { authoritySha256: approvedInput.authoritySha256, cron: "0 0 1 1 *" });
    assert.throws(close, refused);
    await write("arm-intent", { authoritySha256: approvedInput.authoritySha256, cron: "35 3 8 12 *" });
    await write("deployed", { ...candidate, authoritySha256: approvedInput.authoritySha256, versionId });
    assert.throws(close, refused);
    assert.equal((await calls()).length, recovery.length + refusals.length);

    await rm(join(directory, "arm-intent.json"));
    await rm(join(directory, "deployed.json"));
    await rm(join(directory, "receipts", "closure.json"));
    let before = (await calls()).length;
    for (const variant of ["conflicting-strategy", "conflicting-version", "active-not-parked"]) {
      assert.throws(() => close(candidate.versionId, "", variant), error => error.status === 1);
      const trace = await calls();
      assert.deepEqual(trace.slice(before).filter(([method]) => method === "POST" || method === "PUT"), mutations);
      await assert.rejects(readFile(join(directory, "receipts", "closure.json")), { code: "ENOENT" });
      before = trace.length;
    }
  } finally {
    await rm(scratch, { recursive: true });
  }
});

test("arming refuses late Cron, deployment and time changes before the list write", async context => {
  const { armD1Schedule, bindD1Authority } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const foreignCron = "0 0 1 1 *";
  for (const changedDuring of ["intent", "main", "deployment", "slot"]) {
    await context.test(changedDuring, async () => {
      let active = candidate;
      let schedules = [];
      let currentTime = now();
      const reads = [];
      const writes = [];
      const journal = [];
      const worker = {
        now: () => currentTime,
        async inspect() {
          reads.push("initial");
          return { ...active, schedules: [...schedules] };
        },
        async readScheduleState() {
          reads.push("final");
          if (changedDuring === "slot") {
            await Promise.resolve();
            currentTime = epoch - 19 * 60_000;
          }
          return { ...active, schedules: [...schedules] };
        },
        async record(key, receipt) {
          journal.push({ key, receipt });
          if (key === "arm-intent" && changedDuring === "intent") {
            await Promise.resolve();
            schedules = [foreignCron];
          }
        },
        async verifyMain() {
          await Promise.resolve();
          if (changedDuring === "main") schedules = [foreignCron];
          if (changedDuring === "deployment") active = { ...candidate, deploymentId };
        },
        async setSchedules(next) {
          writes.push(next);
          schedules = next;
        },
      };
      const error = changedDuring === "slot" ? /D1_STAGING_SLOT_UNREACHABLE/u : /D1_STAGING_WORKER_IDENTITY_INVALID/u;
      await assert.rejects(armD1Schedule(authority, candidate, startedAt, worker), error);
      assert.deepEqual(reads, ["initial", "final"]);
      assert.deepEqual(writes, []);
      assert.deepEqual(journal.at(-1), { key: "arm-refused", receipt: {
        authoritySha256: authority.authoritySha256, providerWriteAttempted: false,
      } });
      if (changedDuring === "intent" || changedDuring === "main") assert.deepEqual(schedules, [foreignCron]);
    });
  }
});

test("cleanup preserves an altered Cron list or deployment after inert baseline validation", async context => {
  const { bindD1Authority, closeD1Worker } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const foreignCron = "0 0 1 1 *";
  for (const mutation of ["extra schedule", "deployment", "new matching schedule"]) {
    await context.test(mutation, async () => {
      let active = candidate;
      let schedules = mutation === "new matching schedule" ? [] : [authority.cron];
      const actions = [];
      const worker = {
        async inspect() {
          actions.push("initial");
          return { ...active, schedules: [...schedules] };
        },
        async verifyBaseline(exactVersion) {
          assert.equal(exactVersion, versionId);
          actions.push("baseline");
          await Promise.resolve();
          if (mutation === "extra schedule") schedules = [authority.cron, foreignCron];
          if (mutation === "deployment") active = { ...candidate, deploymentId };
          if (mutation === "new matching schedule") schedules = [authority.cron];
        },
        async readScheduleState() {
          actions.push("final");
          return { ...active, schedules: [...schedules] };
        },
        async setSchedules(next) { actions.push("put"); schedules = next; },
        async activateBaseline() { actions.push("activate"); active = activeBaseline; return activeBaseline; },
        async propagate() { actions.push("propagate"); },
        async verifyNoIngress() { actions.push("probe"); },
      };
      await assert.rejects(closeD1Worker(authority, candidate, true, worker), /D1_STAGING_CLEANUP_IDENTITY_INVALID/u);
      assert.deepEqual(actions, ["initial", "baseline", "final"]);
      assert.deepEqual(schedules, mutation === "extra schedule" ? [authority.cron, foreignCron] : [authority.cron]);
    });
  }
});


test("a lost Cron write response leaves the arm intent unresolved", async () => {
  const { armD1Schedule, bindD1Authority } = await import(owner);
  const authority = bindD1Authority(approvedInput);
  const { actions, adapters } = workerAdapters();
  adapters.setSchedules = async next => {
    actions.push(next);
    throw Error("schedule response unavailable");
  };
  await assert.rejects(armD1Schedule(authority, candidate, startedAt, adapters), /schedule response unavailable/u);
  assert.deepEqual(actions, ["arm-intent", "main", [authority.cron]]);
});
