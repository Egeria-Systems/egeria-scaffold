import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { runCertificationCli } from "./lib/certification-cli.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const fixtureDirectory = join(repository, "tests/capability-certification/fixtures/application-persistence-staging");
const workerName = "stateful-d1-validation-staging";
const databaseName = "stateful-validation-application-staging";
const syntheticDatabaseId = "00000000-0000-4000-8000-000000000001";
const migrationFile = "0001_staging_validation.sql";
const migrationSha256 = "3740b72d15f0b4e2d6f54c3d8b5cdbfdb98e77b06ebd84526d036c28d5b6555b";
const witnessMarker = "synthetic-stage-validation";
const witnessEvent = "D1_SCHEDULED_WITNESS_PASSED";
const minute = 60_000;
const propagationTime = 15 * minute;
const observationTime = 2 * minute;
const receiptDeadline = 82 * minute;
const bookmarkRetention = 7 * 24 * 60 * minute;
const retainedMigration = Object.freeze({
  runId: "48407624954",
  revision: "5f191a3b71bea86beb1173a0b73a3f5358d95ea7",
  dispatchedAt: "2026-12-09T21:18:35Z",
  scheduledTimeUtc: "2026-12-09T22:00:00.000Z",
  authoritySha256: "b5fa82fecf1d71d79e15c107ece93f9f381599acef95de0354cfaf7faef96233",
  originalDeploymentSha256: "1f2ca8a48cfd1e3b434f1532342f5f36773c8a417e6e89ada0f314384b74c7ec",
  parkedDeploymentSha256: "ec6cfcd9f32b057a58b882edd906d223f0bb2b8da679a3eb69cfe05a6016381f",
  inertVersionSha256: "f15c14210c3e24a47029c5b936231a196f2c8b9540e82881a9d1faad265fd710",
  schemaSha256: "e490ca01805db059a89dc31a76561f26e9cd0fa5b59ab3bca2306446259eceec",
});
const refusedQualification = Object.freeze({
  runId: "48427501816",
  revision: "302cb73c64f55e71e01526ced2a4a283b6d0fd42",
});
const revisionPattern = /^[a-f0-9]{40}$/u;
const accountPattern = /^[a-f0-9]{32}$/u;
const hashPattern = /^[a-f0-9]{64}$/u;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const originPattern = /^https:\/\/stateful-d1-validation-staging\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/u;
const schemaSql = "SELECT type, name, sql FROM sqlite_schema WHERE substr(name, 1, 7) <> 'sqlite_' "
  + "AND name NOT IN ('_cf_KV', '_cf_METADATA') ORDER BY name";
const ledgerSql = "SELECT id, name FROM d1_migrations ORDER BY id";
const witnessSql = "SELECT id, marker FROM staging_validation_witness ORDER BY id";
const applicationWorkerEntry = 'export * from "./application-worker.js";\n'
  + 'export { default } from "../src/certification/scheduled-worker.ts";\n';
const exec = promisify(execFile);
const sha256 = value => createHash("sha256").update(value).digest("hex");
const fingerprint = value => sha256(JSON.stringify(value));
const sameWorker = (left, right) => left?.deploymentId === right?.deploymentId && left?.versionId === right?.versionId;

function requireD1(condition, reason) {
  if (!condition) {
    const code = "D1_STAGING_" + reason;
    throw Object.assign(new Error(code), { code });
  }
}

function timeInUtc(value) {
  const epoch = Date.parse(value);
  requireD1(Number.isFinite(epoch) && new Date(epoch).toISOString() === value, "AUTHORITY_INVALID");
  return epoch;
}

function cronAt(epoch) {
  const time = new Date(epoch);
  return [time.getUTCMinutes(), time.getUTCHours(), time.getUTCDate(), time.getUTCMonth() + 1, "*"].join(" ");
}

function authorityFingerprint({ revision, accountId, origin, databaseId, scheduledTimeUtc, recoveryTimestampUtc,
  recoveryBookmarkSha256, recoveryReferenceBookmarkSha256, retainedMigrationRunId }, baselineDeploymentSha256,
baselineVersionSha256) {
  const fields = [retainedMigrationRunId === undefined ? 2 : 3, revision, accountId, workerName, origin,
    baselineDeploymentSha256, baselineVersionSha256, databaseName, databaseId, migrationSha256, scheduledTimeUtc,
    recoveryTimestampUtc, recoveryBookmarkSha256, recoveryReferenceBookmarkSha256];
  if (retainedMigrationRunId !== undefined) fields.push(retainedMigrationRunId);
  return fingerprint(fields);
}

function bindD1AuthorityProof(input, { baselineDeploymentSha256, baselineVersionSha256 }) {
  const {
    revision, accountId, origin, databaseId,
    scheduledTimeUtc, recoveryTimestampUtc, recoveryBookmarkSha256, recoveryReferenceBookmarkSha256, authoritySha256,
    retainedMigrationRunId,
  } = input;
  requireD1(revisionPattern.test(revision) && accountPattern.test(accountId) &&
    originPattern.test(origin) && typeof databaseId === "string" && uuidPattern.test(databaseId) &&
    typeof baselineDeploymentSha256 === "string" && hashPattern.test(baselineDeploymentSha256) &&
    typeof baselineVersionSha256 === "string" && hashPattern.test(baselineVersionSha256) &&
    hashPattern.test(recoveryBookmarkSha256) && hashPattern.test(recoveryReferenceBookmarkSha256) &&
    hashPattern.test(authoritySha256), "AUTHORITY_INVALID");
  const epoch = timeInUtc(scheduledTimeUtc);
  const recoveryEpoch = timeInUtc(recoveryTimestampUtc);
  requireD1(epoch % minute === 0 && recoveryEpoch < epoch, "AUTHORITY_INVALID");
  requireD1(authorityFingerprint(input, baselineDeploymentSha256, baselineVersionSha256) === authoritySha256, "AUTHORITY_INVALID");
  if (retainedMigrationRunId !== undefined) {
    requireD1(retainedMigrationRunId === retainedMigration.runId && revision !== retainedMigration.revision &&
      epoch > Date.parse(retainedMigration.scheduledTimeUtc) &&
      baselineDeploymentSha256 === retainedMigration.parkedDeploymentSha256 &&
      baselineVersionSha256 === retainedMigration.inertVersionSha256 && authorityFingerprint({
        ...input, revision: retainedMigration.revision, scheduledTimeUtc: retainedMigration.scheduledTimeUtc,
        retainedMigrationRunId: undefined,
      }, retainedMigration.originalDeploymentSha256, retainedMigration.inertVersionSha256) === retainedMigration.authoritySha256,
      "RETAINED_MIGRATION_AUTHORITY_INVALID");
  }
  return Object.freeze({
    revision, accountId, origin, databaseId, authoritySha256,
    epoch, cron: cronAt(epoch), scheduledTimeUtc, recoveryTimestampUtc, recoveryEpoch, recoveryBookmarkSha256,
    recoveryReferenceBookmarkSha256, retainedMigrationRunId,
  });
}

export function bindD1Authority(input) {
  const { baselineDeploymentId, baselineVersionId, databaseId } = input;
  requireD1(typeof baselineDeploymentId === "string" && uuidPattern.test(baselineDeploymentId) &&
    typeof baselineVersionId === "string" && uuidPattern.test(baselineVersionId) &&
    new Set([baselineDeploymentId, baselineVersionId, databaseId]).size === 3, "AUTHORITY_INVALID");
  const proof = bindD1AuthorityProof(input, {
    baselineDeploymentSha256: sha256(baselineDeploymentId), baselineVersionSha256: sha256(baselineVersionId),
  });
  const baseline = Object.freeze({ deploymentId: baselineDeploymentId, versionId: baselineVersionId });
  return Object.freeze({ ...proof, baseline });
}

export function deriveD1StagingConfig(template, web, { databaseId, epoch }) {
  const stage = template.env?.staging;
  const binding = stage?.d1_databases?.[0];
  requireD1(isAbsolute(web) && uuidPattern.test(databaseId) && Number.isSafeInteger(epoch) &&
    epoch % minute === 0 && template.main === ".open-next/worker.js" &&
    /^\d{4}-\d{2}-\d{2}$/u.test(template.compatibility_date) &&
    Array.isArray(template.compatibility_flags) && stage?.assets?.directory === ".open-next/assets" &&
    stage.assets.binding === "ASSETS" && stage.version_metadata?.binding === "CF_VERSION_METADATA" &&
    stage.d1_databases?.length === 1 && binding?.binding === "APP_DB" &&
    binding.database_id === "application-database-staging-unconfigured" &&
    binding.migrations_dir === "./migrations" && binding.migrations_table === "d1_migrations" &&
    stage.vars?.APPLICATION_ENVIRONMENT === "staging" &&
    stage.vars?.APPLICATION_DATABASE_ENVIRONMENT === "staging", "CONFIGURATION_INVALID");
  return {
    name: workerName,
    main: join(web, ".open-next/worker.js"),
    compatibility_date: template.compatibility_date,
    compatibility_flags: template.compatibility_flags,
    observability: { enabled: true, head_sampling_rate: 1, logs: { invocation_logs: true } },
    env: { staging: {
      name: workerName,
      assets: { directory: join(web, ".open-next/assets"), binding: "ASSETS", run_worker_first: true },
      version_metadata: { binding: "CF_VERSION_METADATA" },
      vars: {
        APPLICATION_ENVIRONMENT: "staging", APPLICATION_DATABASE_ENVIRONMENT: "staging",
        D1_SCHEDULED_EPOCH: String(epoch),
      },
      define: { "process.env.NEXT_PUBLIC_APPLICATION_ENVIRONMENT": '"staging"' },
      d1_databases: [{
        binding: "APP_DB", database_name: databaseName, database_id: databaseId,
        migrations_dir: join(web, "migrations"), migrations_table: "d1_migrations",
      }],
      workers_dev: false,
      preview_urls: false,
    } },
  };
}

export function requireD1ScheduleWindow({ epoch }, { now, startedAt, arming }) {
  requireD1(Number.isSafeInteger(now) && Number.isSafeInteger(startedAt) &&
    epoch - now >= 20 * minute && epoch + observationTime + propagationTime <= startedAt + receiptDeadline &&
    (!arming || epoch - now <= 30 * minute), "SLOT_UNREACHABLE");
  return Math.max(now, epoch - 29 * minute);
}

function requireSchemaFingerprint(observed, expectedSha256) {
  requireD1(Array.isArray(observed) && fingerprint(observed) === expectedSha256, "SCHEMA_DRIFT");
}

function exactMigrationWitness({ ledger, witnesses } = {}) {
  return Array.isArray(ledger) && ledger.length === 1 && ledger[0]?.id === 1 && ledger[0]?.name === migrationFile &&
    Array.isArray(witnesses) && witnesses.length === 1 && witnesses[0]?.id === 1 && witnesses[0]?.marker === witnessMarker;
}

function verifiedMigratedSchema(schema) {
  return Array.isArray(schema) && schema.length === 2 &&
    schema[0]?.type === "table" && schema[0]?.name === "d1_migrations" &&
    typeof schema[0]?.sql === "string" &&
    /^CREATE TABLE "d1_migrations"\(\s*id\s+INTEGER PRIMARY KEY AUTOINCREMENT,\s*name\s+TEXT UNIQUE,\s*applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\s*\)$/u
      .test(schema[0].sql) &&
    schema[1]?.type === "table" && schema[1]?.name === "staging_validation_witness" &&
    schema[1]?.sql === "CREATE TABLE staging_validation_witness (id INTEGER PRIMARY KEY, marker TEXT NOT NULL)";
}

export async function verifyD1MigratedDatabase(authority, database, expectedSchemaSha256) {
  const identity = await database.identity();
  requireD1(identity?.uuid === authority.databaseId && identity.name === databaseName, "DATABASE_INVALID");
  const schema = await database.schema();
  requireD1(verifiedMigratedSchema(schema) && fingerprint(schema) === expectedSchemaSha256 &&
    exactMigrationWitness(await database.readWitness()), "MIGRATION_EVIDENCE_INVALID");
}

async function runD1ForwardWrite(operation, intent, owner, checkWindow, write, verifyProviderState) {
  await owner.record(operation + "-intent", intent);
  try {
    await owner.verifyMain();
    if (verifyProviderState) await verifyProviderState();
    checkWindow();
  } catch (error) {
    await owner.record(operation + "-refused", {
      authoritySha256: intent.authoritySha256, providerWriteAttempted: false,
    });
    throw error;
  }
  return write();
}

export async function runD1Migration(authority, startedAt, provider) {
  const checkWindow = () => requireD1ScheduleWindow(authority, { now: provider.now(), startedAt, arming: false });
  checkWindow();
  const identity = await provider.identity();
  requireD1(identity?.uuid === authority.databaseId && identity.name === databaseName &&
    typeof identity.version === "string" && identity.version !== "alpha", "DATABASE_INVALID");
  const beforeSchemaSha256 = fingerprint([]);
  requireSchemaFingerprint(await provider.schema(), beforeSchemaSha256);
  const currentTime = provider.now();
  requireD1(authority.recoveryEpoch < currentTime &&
    authority.epoch + observationTime + propagationTime < authority.recoveryEpoch + bookmarkRetention,
    "BOOKMARK_INVALID");
  const referenceBookmark = await provider.bookmark(authority.recoveryTimestampUtc);
  requireD1(typeof referenceBookmark === "string" && /^[ -~]{1,512}$/u.test(referenceBookmark) &&
    sha256(referenceBookmark) === authority.recoveryReferenceBookmarkSha256, "BOOKMARK_INVALID");

  await provider.verifyCandidate();
  await runD1ForwardWrite("migration", {
    authoritySha256: authority.authoritySha256, beforeSchemaSha256, recoveryTimestampUtc: authority.recoveryTimestampUtc,
    recoveryBookmarkSha256: authority.recoveryBookmarkSha256,
    recoveryReferenceBookmarkSha256: authority.recoveryReferenceBookmarkSha256, migrationSha256,
  }, provider, checkWindow, async () => {
    try {
      await provider.apply();
    } catch {
      requireD1(false, "MIGRATION_UNCONFIRMED");
    }
  }, async () => requireSchemaFingerprint(await provider.schema(), beforeSchemaSha256));
  const afterSchema = await provider.schema();
  requireD1(verifiedMigratedSchema(afterSchema) && exactMigrationWitness(await provider.readWitness()), "MIGRATION_EVIDENCE_INVALID");
  let driftRefused = false;
  try {
    requireSchemaFingerprint(afterSchema, beforeSchemaSha256);
  } catch (error) {
    if (error.code !== "D1_STAGING_SCHEMA_DRIFT") throw error;
    driftRefused = true;
  }
  requireD1(driftRefused, "MIGRATION_EVIDENCE_INVALID");
  return { migration: migrationFile, migrationSha256, beforeSchemaSha256, afterSchemaSha256: fingerprint(afterSchema), driftRefused };
}

export async function deployD1Candidate(authority, startedAt, worker) {
  const checkWindow = () => requireD1ScheduleWindow(authority, { now: worker.now(), startedAt, arming: false });
  checkWindow();
  await worker.verifyInitialBaseline();
  await worker.verifyCandidate();
  return runD1ForwardWrite("deploy", {
    authoritySha256: authority.authoritySha256, scheduledTimeUtc: authority.scheduledTimeUtc,
  }, worker, checkWindow, () => worker.deploy());
}

function wasD1WriteRefused(record, authority) {
  return record?.authoritySha256 === authority.authoritySha256 && record.providerWriteAttempted === false;
}

function requireWorkerIdentity(candidate) {
  requireD1(uuidPattern.test(candidate?.deploymentId) && uuidPattern.test(candidate?.versionId), "WORKER_IDENTITY_INVALID");
}

function hasSingleton(schedules, cron) {
  return Array.isArray(schedules) && schedules.length === 1 && schedules[0] === cron;
}

export async function armD1Schedule(authority, candidate, startedAt, worker) {
  requireWorkerIdentity(candidate);
  const checkWindow = () => requireD1ScheduleWindow(authority, { now: worker.now(), startedAt, arming: true });
  checkWindow();
  const current = await worker.inspect();
  requireD1(sameWorker(current, candidate) && Array.isArray(current.schedules) && current.schedules.length === 0,
    "WORKER_IDENTITY_INVALID");
  await runD1ForwardWrite("arm", { authoritySha256: authority.authoritySha256, cron: authority.cron },
    worker, checkWindow, () => worker.setSchedules([authority.cron]), async () => {
      const latest = await worker.readScheduleState();
      requireD1(sameWorker(latest, candidate) && Array.isArray(latest.schedules) && latest.schedules.length === 0,
        "WORKER_IDENTITY_INVALID");
    });
  const armed = await worker.inspect();
  requireD1(sameWorker(armed, candidate) && hasSingleton(armed.schedules, authority.cron), "ARM_UNCONFIRMED");
}

export async function closeD1Worker(authority, candidate, armConfirmed, worker) {
  const expectedDeploymentId = candidate?.deploymentId;
  requireD1(uuidPattern.test(candidate?.versionId) && candidate.versionId !== authority.baseline.versionId &&
    (expectedDeploymentId === undefined || uuidPattern.test(expectedDeploymentId)), "CLEANUP_IDENTITY_INVALID");

  const current = await worker.inspect("cleanup");
  const ownsSchedule = expectedDeploymentId !== undefined && typeof armConfirmed === "boolean";
  requireD1(current?.versionId === candidate.versionId && uuidPattern.test(current.deploymentId) &&
    current.deploymentId !== authority.baseline.deploymentId &&
    (expectedDeploymentId === undefined || current.deploymentId === expectedDeploymentId) &&
    Array.isArray(current.schedules) &&
    (current.schedules.length === 0 || (ownsSchedule && hasSingleton(current.schedules, authority.cron))),
  "CLEANUP_IDENTITY_INVALID");

  await worker.verifyBaseline(authority.baseline.versionId);
  const latest = await worker.readScheduleState();
  requireD1(sameWorker(latest, current) && Array.isArray(latest.schedules) &&
    latest.schedules.length === current.schedules.length &&
    latest.schedules.every((cron, index) => cron === current.schedules[index]), "CLEANUP_IDENTITY_INVALID");
  if (latest.schedules.length !== 0) await worker.setSchedules([]);
  const unarmed = await worker.inspect("cleanup");
  requireD1(sameWorker(unarmed, current) && unarmed.schedules?.length === 0, "CLEANUP_IDENTITY_INVALID");
  const parked = await worker.activateBaseline();
  requireWorkerIdentity(parked);
  requireD1(parked.versionId === authority.baseline.versionId && parked.deploymentId !== current.deploymentId, "CLEANUP_IDENTITY_INVALID");
  await worker.propagate(propagationTime);
  const closed = await worker.inspect("baseline");
  requireD1(sameWorker(parked, closed) && closed.schedules?.length === 0, "CLEANUP_IDENTITY_INVALID");
  await worker.verifyNoIngress();
  requireD1(armConfirmed !== false, "ARM_UNCONFIRMED");
  return parked;
}

export function validateD1Observation(authority, candidate, observation) {
  requireWorkerIdentity(candidate);
  const events = observation?.events;
  requireD1(Array.isArray(events) && events.length > 0 && events.length <= 100 && events.every(event =>
    event?.versionId === candidate.versionId && event.event === witnessEvent && Number.isSafeInteger(event.scheduledTime) &&
    event.scheduledTime >= authority.epoch && event.scheduledTime < authority.epoch + minute) &&
    exactMigrationWitness(observation.database), "OBSERVATION_INVALID");
  const counts = { matchingEvents: events.length };
  const requestIds = events.map(event => event.requestId);
  if (!requestIds.every(id => typeof id === "string" && /^\S+$/u.test(id))) return counts;
  const distinctInvocations = new Set(requestIds).size;
  return { ...counts, distinctInvocations, duplicateInvocations: distinctInvocations - 1 };
}


function createCloudflareClient(accountId, token, request = fetch) {
  requireD1(accountPattern.test(accountId) && typeof token === "string" && /^\S+$/u.test(token), "CREDENTIAL_SCOPE_INVALID");
  const base = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
  return async (path, method = "GET", body) => {
    let result;
    try {
      const response = await request(base + path, {
        method, redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.ok) result = await response.json();
    } catch {
      requireD1(false, "CONTROL_PLANE_UNCONFIRMED");
    }
    requireD1(result?.success === true && result.result !== undefined, "CONTROL_PLANE_UNCONFIRMED");
    return result.result;
  };
}

function latestWorkerIdentity(deployments) {
  const items = Array.isArray(deployments) ? deployments : deployments?.deployments;
  requireD1(Array.isArray(items) && items.length > 0 && items.length <= 100 &&
    items.every(item => Number.isFinite(Date.parse(item?.created_on))), "WORKER_IDENTITY_INVALID");
  const latest = Math.max(...items.map(item => Date.parse(item.created_on)));
  const matches = items.filter(item => Date.parse(item.created_on) === latest);
  requireD1(matches.length === 1 && matches[0].versions?.length === 1 &&
    matches[0].versions[0].percentage === 100, "WORKER_IDENTITY_INVALID");
  const identity = { deploymentId: matches[0].id, versionId: matches[0].versions[0].version_id };
  requireWorkerIdentity(identity);
  return identity;
}

function requireWorkerBindings(bindings, authority, baseline) {
  requireD1(Array.isArray(bindings), "WORKER_BINDINGS_INVALID");
  if (baseline) {
    requireD1(bindings.length === 0, "WORKER_BINDINGS_INVALID");
    return;
  }
  const texts = {
    APPLICATION_ENVIRONMENT: "staging",
    APPLICATION_DATABASE_ENVIRONMENT: "staging",
    D1_SCHEDULED_EPOCH: String(authority.epoch),
  };
  const names = new Set(bindings.map(binding => binding?.name));
  requireD1(names.size === bindings.length && ["APP_DB", ...Object.keys(texts)].every(name => names.has(name)) &&
    bindings.every(binding => {
      if (binding.name === "APP_DB") {
        const databaseId = binding.database_id ?? binding.id;
        return binding.type === "d1" && databaseId === authority.databaseId &&
          (binding.id === undefined || binding.id === databaseId);
      }
      if (binding.name === "ASSETS") return binding.type === "assets";
      if (binding.name === "CF_VERSION_METADATA") return binding.type === "version_metadata";
      return Object.hasOwn(texts, binding.name) && binding.type === "plain_text" && binding.text === texts[binding.name];
    }), "WORKER_BINDINGS_INVALID");
}

function requireSchedules(response) {
  const schedules = response?.schedules;
  requireD1(Array.isArray(schedules) && schedules.every(schedule => typeof schedule?.cron === "string"), "WORKER_SCHEDULE_INVALID");
  return schedules.map(schedule => schedule.cron);
}

export function createD1WorkerControl(authority, token, request = fetch, anonymousRequest = fetch) {
  const api = createCloudflareClient(authority.accountId, token, request);
  const workerPath = "/workers/scripts/" + workerName;
  const deploymentsPath = workerPath + "/deployments";
  const schedulesPath = workerPath + "/schedules";
  const versionPath = "/workers/workers/" + workerName + "/versions/";
  const verifyNoIngress = async () => {
    for (const path of ["/api/health", "/"]) {
      const response = await anonymousRequest(authority.origin + path, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      try { await response.body?.cancel(); } catch { /* Status is the only check. */ }
      requireD1([401, 403, 404].includes(response.status), "WORKER_INGRESS_INVALID");
    }
  };
  const verifyBaseline = async versionId => {
    requireD1(versionId === authority.baseline.versionId, "WORKER_IDENTITY_INVALID");
    const detail = await api(versionPath + versionId);
    requireD1(detail?.id === versionId && !detail.assets, "WORKER_BINDINGS_INVALID");
    let bindings = detail.bindings;
    if (bindings === undefined) {
      const scriptVersion = await api(workerPath + "/versions/" + versionId);
      requireD1(scriptVersion?.id === versionId, "WORKER_BINDINGS_INVALID");
      bindings = scriptVersion.resources?.bindings;
    }
    requireWorkerBindings(bindings, authority, true);
  };
  const readScheduleState = async () => {
    const identity = latestWorkerIdentity(await api(deploymentsPath));
    return { ...identity, schedules: requireSchedules(await api(schedulesPath)) };
  };
  const inspect = async (mode = "candidate") => {
    const account = await api("/workers/subdomain");
    requireD1(authority.origin === "https://" + workerName + "." + account?.subdomain + ".workers.dev", "WORKER_IDENTITY_INVALID");
    const identity = latestWorkerIdentity(await api(deploymentsPath));
    const route = await api(workerPath + "/subdomain");
    requireD1(route?.enabled === false && route.previews_enabled === false, "WORKER_INGRESS_INVALID");
    const secrets = await api(workerPath + "/secrets");
    requireD1(Array.isArray(secrets) && secrets.length === 0, "WORKER_BINDINGS_INVALID");
    const domains = await api("/workers/domains?" + new URLSearchParams({ service: workerName }));
    requireD1(Array.isArray(domains) && domains.length === 0, "WORKER_INGRESS_INVALID");
    if (mode === "baseline") {
      await verifyBaseline(identity.versionId);
    } else if (mode !== "cleanup") {
      const detail = await api(versionPath + identity.versionId);
      requireD1(detail?.id === identity.versionId, "WORKER_IDENTITY_INVALID");
      requireWorkerBindings(detail.bindings, authority, false);
      const assetsRouting = detail.assets?.config?.run_worker_first;
      requireD1(assetsRouting === true || (Array.isArray(assetsRouting) && assetsRouting.length === 1 &&
        assetsRouting[0] === "/*"), "WORKER_INGRESS_INVALID");
    }
    // Recheck active identity and schedules after the script-level and version checks.
    const current = await readScheduleState();
    requireD1(sameWorker(identity, current), "WORKER_IDENTITY_INVALID");
    return current;
  };
  return {
    verifyNoIngress,
    verifyBaseline,
    inspect,
    readScheduleState,
    async setSchedules(crons) {
      // This endpoint replaces the whole list. Exclusive staging custody covers the gap after the final read.
      requireD1(crons.length === 0 || hasSingleton(crons, authority.cron), "WORKER_SCHEDULE_INVALID");
      const result = await api(schedulesPath, "PUT", crons.map(cron => ({ cron })));
      const actual = requireSchedules(result);
      requireD1(actual.length === crons.length && actual.every((cron, index) => cron === crons[index]), "WORKER_SCHEDULE_INVALID");
    },
    async activateBaseline() {
      const result = await api(deploymentsPath, "POST", {
        strategy: "percentage", versions: [{ version_id: authority.baseline.versionId, percentage: 100 }],
      });
      const versions = result?.versions;
      requireD1(uuidPattern.test(result?.id) && (result.strategy === undefined || result.strategy === "percentage") &&
        (versions === undefined || (Array.isArray(versions) && versions.length === 1 &&
          versions[0]?.version_id === authority.baseline.versionId && versions[0]?.percentage === 100)),
        "CLEANUP_IDENTITY_INVALID");
      return { deploymentId: result.id, versionId: authority.baseline.versionId };
    },
  };
}

export function createD1DatabaseControl(authority, token, request = fetch) {
  const api = createCloudflareClient(authority.accountId, token, request);
  const target = "/d1/database/" + authority.databaseId;
  const query = async sql => {
    const results = await api(target + "/query", "POST", { sql });
    requireD1(Array.isArray(results) && results.length === 1 && results[0]?.success === true &&
      Array.isArray(results[0].results), "DATABASE_READ_INVALID");
    return results[0].results;
  };
  return {
    identity: () => api(target),
    schema: () => query(schemaSql),
    async bookmark(timestamp) {
      requireD1(timestamp === authority.recoveryTimestampUtc, "BOOKMARK_INVALID");
      const result = await api(target + "/time_travel/bookmark?" + new URLSearchParams({ timestamp }));
      return result?.bookmark;
    },
    async readWitness() {
      const ledger = await query(ledgerSql);
      const witnesses = await query(witnessSql);
      return { ledger, witnesses };
    },
  };
}


const capabilities = [
  ["standards", "0.10.0"], ["deployment-cloudflare", "0.14.0"], ["content-files", "0.4.0"],
  ["section-composition", "0.3.0"], ["observability", "0.4.0"],
  ["app-foundation", "0.3.0"], ["site-routing", "0.5.0"], ["application-persistence", "0.2.0"],
];

function processEnvironment(paths, additions = {}) {
  const inherited = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG"].filter(key => process.env[key])
    .map(key => [key, process.env[key]]));
  return { ...inherited, CI: "1", WRANGLER_SEND_METRICS: "false", NEXT_TELEMETRY_DISABLED: "1",
    WRANGLER_REGISTRY_PATH: join(paths.owner, "wrangler-registry"),
    WRANGLER_LOG_PATH: join(paths.owner, "wrangler.log"), XDG_CONFIG_HOME: join(paths.owner, "config"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", ...additions };
}

async function command(paths, executable, arguments_, reason, {
  cwd = repository, environment = {}, timeout = 120_000,
} = {}) {
  try {
    const result = await exec(executable, arguments_, {
      cwd, env: processEnvironment(paths, environment), timeout, maxBuffer: 2 * 1024 * 1024, encoding: "utf8",
    });
    return result.stdout.trim();
  } catch {
    requireD1(false, reason);
  }
}

async function readSmallFile(path, maxBytes = 32 * 1024) {
  const status = await lstat(path);
  requireD1(status.isFile() && status.size <= maxBytes, "LOCAL_STATE_INVALID");
  return readFile(path, "utf8");
}

async function readJson(path) {
  return JSON.parse(await readSmallFile(path));
}

async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
}

async function optionalJson(path) {
  try { return await readJson(path); } catch (error) { if (error.code !== "ENOENT") throw error; }
  return undefined;
}

function stagePaths(environment) {
  const revision = environment.EXPECTED_REVISION;
  const runner = environment.RUNNER_TEMP;
  requireD1(revisionPattern.test(revision) && environment.GITHUB_SHA === revision &&
    environment.GITHUB_REF === "refs/heads/main" && environment.GITHUB_RUN_ATTEMPT === "1" &&
    environment.GITHUB_REPOSITORY === "Egeria-Systems/egeria-scaffold" &&
    typeof runner === "string" && isAbsolute(runner) && resolve(runner) === runner, "EXECUTION_INVALID");
  const owner = join(runner, "application-persistence-certification");
  const project = join(owner, "project");
  const web = join(project, "apps/web");
  return {
    owner, project, web, revision,
    config: join(web, ".wrangler/application-database/wrangler.remote.json"),
    runtime: join(web, ".open-next/worker.js"),
    retainedRuntime: join(web, ".open-next/application-worker.js"),
    migration: join(web, "migrations", migrationFile),
    receipts: join(owner, "receipts"),
  };
}

function packageCommand(paths, args, reason, environment) {
  return command(paths, process.execPath, [join(paths.web, "node_modules/wrangler/bin/wrangler.js"), ...args], reason,
    { cwd: paths.web, environment });
}

const wranglerSafetyFlags = ["--x-provision=false", "--x-auto-create=false"];

async function readReviewedMigration(paths) {
  const directory = join(paths.web, "migrations");
  const directoryInfo = await lstat(directory);
  requireD1(directoryInfo.isDirectory() && !directoryInfo.isSymbolicLink(), "MIGRATION_SET_INVALID");
  const names = await readdir(directory);
  requireD1(names.length === 1 && names[0] === migrationFile &&
    sha256(await readSmallFile(paths.migration)) === migrationSha256, "MIGRATION_SET_INVALID");
}

async function prepareCandidate(paths) {
  const cli = async (name, args = [], timeout) => {
    const output = JSON.parse(await command(paths, process.execPath, [
      join(repository, "apps/cli/dist/index.js"), name, "--directory", paths.project, ...args,
    ], "GENERATED_PROJECT_INVALID", { timeout }));
    requireD1(output.ok === true && output.command === name, "GENERATED_PROJECT_INVALID");
    return output;
  };
  const created = await cli("create", ["--profile", "app", "--name", "acme-app-persistence",
    "--display-name", "Acme App Persistence", "--application-persistence"], 15 * minute);
  const expectedNames = capabilities.map(([id]) => id);
  requireD1(created.profile === "app" && fingerprint(created.capabilities) === fingerprint(expectedNames), "GENERATED_PROJECT_INVALID");
  const inferred = (await cli("infer")).result;
  const state = inferred?.state?.value;
  requireD1(inferred?.state?.kind === "valid" && state?.origin?.profile === "app" && state?.origin?.recipeVersion === "0.3.0" &&
    Array.isArray(inferred.capabilities) && inferred.capabilities.length === expectedNames.length &&
    inferred.capabilities.every(entry => entry.category === "confirmed" && expectedNames.includes(entry.identifier)) &&
    fingerprint(state.installedCapabilities.map(entry => [entry.identifier, entry.version])) === fingerprint(capabilities),
  "GENERATED_PROJECT_INVALID");
  const diagnosed = (await cli("doctor")).result;
  const difference = (await cli("diff")).result;
  requireD1(diagnosed?.healthy === true && diagnosed.diagnostics.length === 0 && difference?.equal === true &&
    difference.differences.length === 0, "GENERATED_PROJECT_INVALID");
  await mkdir(join(paths.web, "migrations"), { mode: 0o700 });
  await mkdir(join(paths.web, "src/certification"), { mode: 0o700 });
  await copyFile(join(fixtureDirectory, migrationFile), paths.migration);
  await copyFile(join(fixtureDirectory, "scheduled-worker.ts"), join(paths.web, "src/certification/scheduled-worker.ts"));
  await readReviewedMigration(paths);

  const git = args => command(paths, "git", args, "GENERATED_PROJECT_INVALID", { cwd: paths.project });
  await git(["init", "-b", "main"]);
  await git(["add", "--all"]);
  await git(["-c", "user.name=D1 Certification Workflow", "-c", "user.email=certification@example.invalid",
    "-c", "core.hooksPath=/dev/null", "commit", "-m", "Bind generated D1 staging certification source"]);
  const generatedRevision = await git(["rev-parse", "HEAD"]);
  requireD1(revisionPattern.test(generatedRevision) && await git(["status", "--porcelain=v1", "--untracked-files=all"]) === "",
    "GENERATED_PROJECT_INVALID");
  const candidate = { generatedRevision, revision: paths.revision,
    lockfileSha256: sha256(await readSmallFile(join(paths.project, "pnpm-lock.yaml"), 4 * 1024 * 1024)), migrationSha256 };
  await writeJson(join(paths.receipts, "candidate.json"), candidate);
  return candidate;
}

async function checkPreparedArtifact(paths, mode) {
  const candidate = await readJson(join(paths.receipts, "candidate.json"));
  requireD1(candidate.revision === paths.revision && revisionPattern.test(candidate.generatedRevision), "GENERATED_PROJECT_INVALID");
  await readReviewedMigration(paths);
  await command(paths, process.execPath, [
    "--experimental-strip-types", "scripts/check-prepared-artifact.mjs", mode, "staging", paths.revision,
    "--builder-generated=" + candidate.generatedRevision,
  ], "PREPARED_ARTIFACT_INVALID", { cwd: paths.web, environment: {
    GITHUB_WORKSPACE: await realpath(repository), GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: paths.revision, EXPECTED_REVISION: paths.revision,
  } });
}

async function composeCandidate(paths, authority) {
  const configuration = deriveD1StagingConfig(await readJson(join(paths.web, "wrangler.jsonc")), paths.web, authority);
  await mkdir(join(paths.web, ".wrangler/application-database"), { recursive: true, mode: 0o700 });
  await writeJson(paths.config, configuration);
  // The original bundle stays under the artifact owner's verified directory with its original relative inputs.
  await rename(paths.runtime, paths.retainedRuntime);
  await writeFile(paths.runtime, applicationWorkerEntry, { flag: "wx", mode: 0o600 });
  await checkPreparedArtifact(paths, "record");
  await checkPreparedArtifact(paths, "verify");
  const receiptPath = join(paths.web, ".open-next/prepared-artifact.json");
  return { artifactSha256: sha256(await readSmallFile(receiptPath, 8 * 1024 * 1024)),
    configSha256: fingerprint(configuration) };
}

async function guardRemoteMain(paths) {
  const output = await command(paths, "git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"],
    "MAIN_REVISION_INVALID", { timeout: 30_000 });
  requireD1(output === paths.revision + "\trefs/heads/main", "MAIN_REVISION_INVALID");
}

async function certificationMetadata(path, token) {
  const base = "https://api.github.com/repos/Egeria-Systems/egeria-scaffold/actions/";
  let response;
  try {
    response = await fetch(base + path, {
      redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token },
    });
  } catch {
    requireD1(false, "DISPATCH_TRANSPORT_UNCONFIRMED");
  }
  if (!response.ok) {
    process.stderr.write(JSON.stringify({ dispatchLookupStatus: response.status }) + "\n");
    requireD1(false, "DISPATCH_HTTP_UNCONFIRMED");
  }
  try {
    return await response.json();
  } catch {
    requireD1(false, "DISPATCH_RESPONSE_INVALID");
  }
}

function certificationRuns(query, token) {
  return certificationMetadata("workflows/application-persistence-certification.yml/runs?" + query, token);
}

async function verifyUniqueDispatch(paths, runId, token) {
  requireD1(/^[1-9]\d{0,19}$/u.test(runId), "EXECUTION_INVALID");
  const query = new URLSearchParams({ event: "workflow_dispatch", head_sha: paths.revision, per_page: "2" });
  let payload = await certificationRuns(query, token);
  for (const delay of [1000, 2000, 4000, 8000, 16_000]) {
    if (payload?.total_count !== 0 || !Array.isArray(payload.workflow_runs) || payload.workflow_runs.length !== 0) break;
    await sleep(delay);
    payload = await certificationRuns(query, token);
  }
  requireD1(payload?.total_count === 1 && payload.workflow_runs?.length === 1 &&
    String(payload.workflow_runs[0].id) === runId && payload.workflow_runs[0].run_attempt === 1 &&
    payload.workflow_runs[0].head_sha === paths.revision && payload.workflow_runs[0].head_branch === "main" &&
    payload.workflow_runs[0].event === "workflow_dispatch" &&
    payload.workflow_runs[0].path === ".github/workflows/application-persistence-certification.yml", "DISPATCH_UNCONFIRMED");
}

async function verifyRetainedDispatch(paths, runId, token) {
  const reason = "RETAINED_MIGRATION_PREDECESSOR_INVALID";
  for (const revision of [retainedMigration.revision, refusedQualification.revision]) {
    await command(paths, "git", ["merge-base", "--is-ancestor", revision, paths.revision], reason);
  }
  const payload = await certificationRuns(new URLSearchParams({
    event: "workflow_dispatch", branch: "main", per_page: "4", created: ">=" + retainedMigration.dispatchedAt,
  }), token);
  const runs = payload?.workflow_runs;
  requireD1(payload?.total_count === 3 && Array.isArray(runs) && runs.length === 3, reason);
  const previous = runs.find(run => String(run?.id) === retainedMigration.runId);
  const refused = runs.find(run => String(run?.id) === refusedQualification.runId);
  requireD1(previous?.head_sha === retainedMigration.revision && previous.created_at === retainedMigration.dispatchedAt &&
    previous.run_attempt === 1 && previous.status === "completed" && previous.conclusion === "failure" &&
    refused?.head_sha === refusedQualification.revision && refused.run_attempt === 1 &&
    refused.status === "completed" && refused.conclusion === "failure" &&
    runs.some(run => String(run?.id) === runId && run.head_sha === paths.revision && run.run_attempt === 1), reason);
  const refusedRun = await certificationMetadata(`runs/${refusedQualification.runId}/attempts/1/jobs?per_page=3`, token);
  const jobs = refusedRun?.jobs;
  requireD1(refusedRun?.total_count === 2 && Array.isArray(jobs) && jobs.length === 2 &&
    jobs.some(job => job?.name === "qualify" && job.conclusion === "failure" && Array.isArray(job.steps) &&
      job.steps.some(step => step?.name === "Confirm the first dispatch for this revision" && step.conclusion === "failure")) &&
    jobs.some(job => job?.name === "verify-and-deploy" && job.conclusion === "skipped"), reason);
}

function stageAuthority(environment, revision) {
  return {
    revision, accountId: environment.D1_STAGING_ACCOUNT_ID, origin: environment.D1_STAGING_ORIGIN,
    baselineDeploymentId: environment.D1_BASELINE_DEPLOYMENT_ID, baselineVersionId: environment.D1_BASELINE_VERSION_ID,
    databaseId: environment.D1_STAGING_DATABASE_ID, authoritySha256: environment.D1_AUTHORITY_SHA256,
    scheduledTimeUtc: environment.D1_SCHEDULED_TIME_UTC, recoveryTimestampUtc: environment.D1_RECOVERY_TIMESTAMP_UTC,
    recoveryBookmarkSha256: environment.D1_RECOVERY_BOOKMARK_SHA256,
    recoveryReferenceBookmarkSha256: environment.D1_RECOVERY_REFERENCE_BOOKMARK_SHA256,
    retainedMigrationRunId: environment.D1_RETAINED_MIGRATION_RUN_ID || undefined,
  };
}

function requireToken(environment, name, forbidden) {
  const token = environment[name];
  requireD1(typeof token === "string" && /^\S+$/u.test(token) && !environment[forbidden] &&
    !environment.CLOUDFLARE_API_TOKEN && !environment.GITHUB_TOKEN, "CREDENTIAL_SCOPE_INVALID");
  return token;
}

function workerFingerprint(worker) {
  return fingerprint([worker.deploymentId, worker.versionId]);
}

function nativeWorkerVersion(output) {
  const matches = [...output.matchAll(/^Current Version ID:[ \t]*([a-f0-9-]+)[ \t]*\r?$/gmu)];
  requireD1(matches.length === 1 && uuidPattern.test(matches[0][1]), "DEPLOY_UNCONFIRMED");
  return matches[0][1];
}


async function availableLoopbackPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return port;
}

async function invokeLocalSchedule(paths, config, storage, requests, staticPath) {
  const port = await availableLoopbackPort();
  const local = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, [join(paths.web, "node_modules/wrangler/bin/wrangler.js"),
    "dev", "--local", "--env", "staging", "--config", config, "--persist-to", storage,
    "--test-scheduled", "--ip", "127.0.0.1", "--port", String(port), "--show-interactive-dev-session=false"],
  { cwd: paths.web, env: processEnvironment(paths), detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "close");
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", chunk => { output = (output + chunk).slice(-64 * 1024); });
  }
  const get = path => fetch(local + path, { redirect: "error", signal: AbortSignal.timeout(8_000) });
  try {
    const deadline = Date.now() + 35_000;
    while (!output.includes("Ready on " + local)) {
      requireD1(child.exitCode === null && Date.now() < deadline, "LOOPBACK_INVALID");
      await sleep(100);
    }
    for (const path of ["/api/health", staticPath]) {
      const response = await get(path);
      requireD1(response.status === 404 && await response.text() === "", "LOOPBACK_INGRESS_INVALID");
    }
    for (const { epoch, cron, status, marker } of requests) {
      const before = output.split(marker).length;
      const query = new URLSearchParams({ format: "json", time: String(epoch), cron });
      const response = await get("/cdn-cgi/local/scheduled?" + query);
      await response.arrayBuffer();
      requireD1(response.status === status, "LOOPBACK_SCHEDULE_INVALID");
      for (let attempt = 0; attempt < 20 && output.split(marker).length === before; attempt++) await sleep(100);
      requireD1(output.split(marker).length > before, "LOOPBACK_SCHEDULE_INVALID");
    }
    requireD1(output.split(witnessEvent).length - 1 === requests.filter(request => request.marker === witnessEvent).length,
      "LOOPBACK_SCHEDULE_INVALID");
  } finally {
    try {
      if (child.exitCode === null && child.pid) process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    await exited;
  }
}

async function qualifyLoopback(paths, epoch) {
  const stagingConfig = await readJson(paths.config);
  requireD1(stagingConfig.env?.staging?.d1_databases?.[0]?.database_id === syntheticDatabaseId, "LOOPBACK_TARGET_INVALID");
  await checkPreparedArtifact(paths, "verify");
  const storage = join(paths.owner, "loopback-d1");
  const args = ["--local", "--env", "staging", "--config", paths.config, "--persist-to", storage];
  const wrangler = (...values) => packageCommand(paths, ["d1", ...values, ...args, ...wranglerSafetyFlags], "LOOPBACK_D1_INVALID");
  await wrangler("migrations", "apply", "APP_DB");
  const readContents = async () => {
    const result = JSON.parse(await wrangler("execute", "APP_DB", "--json", "--command",
      [schemaSql, ledgerSql, witnessSql].join("; ")));
    requireD1(result.length === 3 && result.every(entry => entry.success === true), "LOOPBACK_D1_INVALID");
    return result.map(entry => entry.results);
  };
  const initial = await readContents();
  requireD1(verifiedMigratedSchema(initial[0]) && exactMigrationWitness({ ledger: initial[1], witnesses: initial[2] }),
    "LOOPBACK_D1_INVALID");
  const assetsDir = join(paths.web, ".open-next/assets");
  const assets = await readdir(join(assetsDir, "_next/static"), { recursive: true, withFileTypes: true });
  const staticAsset = assets.find(entry => entry.isFile() && entry.name.endsWith(".css"));
  requireD1(staticAsset, "LOOPBACK_INGRESS_INVALID");
  const staticPath = join(staticAsset.parentPath, staticAsset.name).slice(assetsDir.length);
  await invokeLocalSchedule(paths, paths.config, storage, [
    { epoch: epoch + 20_351, cron: cronAt(epoch), status: 200, marker: witnessEvent },
    { epoch: epoch + minute - 1, cron: cronAt(epoch), status: 200, marker: witnessEvent },
    { epoch: epoch - 1, cron: cronAt(epoch - 1), status: 500, marker: "D1_SCHEDULED_SLOT_REFUSED" },
    { epoch: epoch + minute, cron: cronAt(epoch + minute), status: 500, marker: "D1_SCHEDULED_SLOT_REFUSED" },
    { epoch, cron: cronAt(epoch + minute), status: 500, marker: "D1_SCHEDULED_SLOT_REFUSED" },
  ], staticPath);
  stagingConfig.env.staging.vars.APPLICATION_DATABASE_ENVIRONMENT = "local";
  const wrongLabel = join(paths.owner, "wrong-label.json");
  await writeJson(wrongLabel, stagingConfig);
  await invokeLocalSchedule(paths, wrongLabel, storage, [
    { epoch, cron: cronAt(epoch), status: 500, marker: "D1_SCHEDULED_TARGET_REFUSED" },
  ], staticPath);
  requireD1(fingerprint(await readContents()) === fingerprint(initial), "LOOPBACK_D1_INVALID");
  await checkPreparedArtifact(paths, "verify");
  return { matchingScheduledWitness: true, wrongSlotRefused: true, wrongTargetRefused: true, terminalHttp: 404,
    databaseContentsUnchanged: true };
}

async function executeStagingCommand(name, environment) {
  const paths = stagePaths(environment);
  const privateFile = key => join(paths.owner, key + ".json");
  const record = (key, value) => writeJson(privateFile(key), value);
  const read = key => readJson(privateFile(key));
  const optional = key => optionalJson(privateFile(key));
  const receipt = (key, value) => writeJson(join(paths.receipts, key + ".json"), {
    revision: paths.revision, ...value,
  });
  const verifyMain = () => guardRemoteMain(paths);
  const verifyCandidate = () => checkPreparedArtifact(paths, "verify");
  const localEpoch = Date.UTC(2026, 0, 1, 0, 0);
  if (name === "initialize") {
    await mkdir(paths.owner, { mode: 0o700 });
    await mkdir(paths.receipts, { mode: 0o700 });
    await record("start", { startedAt: Date.now() });
    return {};
  }
  if (name === "verify-dispatch") {
    const { GITHUB_RUN_ID: runId, GITHUB_TOKEN: token } = environment;
    requireD1(typeof token === "string" && /^[A-Za-z0-9_.-]{1,4096}$/u.test(token) &&
      !environment.D1_DATABASE_TOKEN && !environment.D1_WORKER_TOKEN && !environment.CLOUDFLARE_API_TOKEN,
    "DISPATCH_CREDENTIAL_INVALID");
    await verifyUniqueDispatch(paths, runId, token);
    const input = await optional("authority");
    if (input !== undefined) {
      const authority = bindD1Authority(input);
      if (authority.retainedMigrationRunId !== undefined) await verifyRetainedDispatch(paths, runId, token);
      await record("dispatch", { revision: paths.revision, runId, authoritySha256: authority.authoritySha256 });
    }
    return {};
  }
  if (name === "prepare") return prepareCandidate(paths);
  if (name === "compose-local") return composeCandidate(paths, { databaseId: syntheticDatabaseId, epoch: localEpoch });
  if (name === "verify-loopback") return qualifyLoopback(paths, localEpoch);

  const { startedAt } = await read("start");
  if (name === "compose") {
    const input = stageAuthority(environment, paths.revision);
    const authority = bindD1Authority(input);
    requireD1(authority.databaseId !== syntheticDatabaseId, "AUTHORITY_INVALID");
    requireD1(!environment.D1_WORKER_TOKEN && !environment.D1_DATABASE_TOKEN, "CREDENTIAL_SCOPE_INVALID");
    requireD1ScheduleWindow(authority, { now: Date.now(), startedAt, arming: false });
    await record("authority", input);
    const prepared = await composeCandidate(paths, authority);
    await receipt("prepared", prepared);
    return prepared;
  }

  const authority = bindD1Authority(await read("authority"));
  const window = (arming = false) => requireD1ScheduleWindow(authority, { now: Date.now(), startedAt, arming });
  const context = { authoritySha256: authority.authoritySha256, scheduledTimeUtc: authority.scheduledTimeUtc };
  if (name === "wait-to-arm") {
    const target = window();
    await sleep(Math.max(0, target - Date.now()));
    window(true);
    return context;
  }
  if (name === "observe-window") {
    requireD1(await optional("arm-confirmed"), "ARM_UNCONFIRMED");
    requireD1(Date.now() < authority.epoch && authority.epoch + observationTime + propagationTime <= startedAt + receiptDeadline,
      "SLOT_UNREACHABLE");
    await sleep(Math.max(0, authority.epoch + observationTime - Date.now()));
    const observedWindow = { ...context, observationWindowElapsed: true, independentObservationRequired: true };
    await receipt("observation-window", observedWindow);
    return observedWindow;
  }

  if (name === "migrate" || name === "verify-migrated") {
    const token = requireToken(environment, "D1_DATABASE_TOKEN", "D1_WORKER_TOKEN");
    const database = createD1DatabaseControl(authority, token);
    if (name === "verify-migrated") {
      const migration = await readJson(join(paths.receipts, "migration.json"));
      await verifyD1MigratedDatabase(authority, database, migration.afterSchemaSha256);
      const result = { ...context, migratedDatabaseVerifiedAfterClosure: true, independentObservationRequired: true };
      await receipt("database-after-closure", result);
      return result;
    }
    requireD1((await read("baseline")).authoritySha256 === authority.authoritySha256, "WORKER_IDENTITY_INVALID");
    if (authority.retainedMigrationRunId !== undefined) {
      window();
      requireD1(authority.epoch + observationTime + propagationTime < authority.recoveryEpoch + bookmarkRetention,
        "BOOKMARK_INVALID");
      await verifyMain();
      await verifyCandidate();
      await verifyD1MigratedDatabase(authority, database, retainedMigration.schemaSha256);
      const verified = { ...context, migration: migrationFile, migrationSha256, afterSchemaSha256: retainedMigration.schemaSha256,
        retainedMigrationRunId: authority.retainedMigrationRunId, appliedInThisRun: false };
      await receipt("migration", verified);
      return verified;
    }
    const result = await runD1Migration(authority, startedAt, {
      ...database, now: Date.now, verifyCandidate, verifyMain,
      record: async (key, value) => {
        await record(key, value);
        await receipt(key === "migration-intent" ? "pre-migration-checkpoint" : "pre-migration-refused", value);
      },
      apply: () => packageCommand(paths, ["d1", "migrations", "apply", "APP_DB", "--remote",
        "--env", "staging", "--config", paths.config, ...wranglerSafetyFlags], "MIGRATION_UNCONFIRMED", {
        CLOUDFLARE_ACCOUNT_ID: authority.accountId, CLOUDFLARE_API_TOKEN: token,
      }),
    });
    await receipt("migration", { ...context, ...result });
    return result;
  }

  const token = requireToken(environment, "D1_WORKER_TOKEN", "D1_DATABASE_TOKEN");
  const worker = createD1WorkerControl(authority, token);
  const verifyInitialBaseline = async () => {
    const baseline = await worker.inspect("baseline");
    requireD1(sameWorker(baseline, authority.baseline) && baseline.schedules.length === 0, "WORKER_IDENTITY_INVALID");
    await worker.verifyNoIngress();
    return { ...context, workerFingerprint: workerFingerprint(baseline) };
  };
  if (name === "verify-baseline") {
    window();
    const dispatch = await optional("dispatch");
    requireD1(dispatch?.revision === paths.revision && dispatch.runId === environment.GITHUB_RUN_ID &&
      dispatch.authoritySha256 === authority.authoritySha256, "DISPATCH_UNCONFIRMED");
    const confirmed = await verifyInitialBaseline();
    await record("baseline", confirmed);
    await receipt("baseline", confirmed);
    return confirmed;
  }
  if (name === "deploy") {
    requireD1((await readJson(join(paths.receipts, "migration.json"))).authoritySha256 === authority.authoritySha256, "MIGRATION_EVIDENCE_INVALID");
    const output = await deployD1Candidate(authority, startedAt, {
      now: Date.now, record, verifyInitialBaseline, verifyCandidate, verifyMain,
      deploy: () => packageCommand(paths, [
        "deploy", "--env", "staging", "--config", paths.config, ...wranglerSafetyFlags,
      ], "DEPLOY_UNCONFIRMED", { CLOUDFLARE_ACCOUNT_ID: authority.accountId, CLOUDFLARE_API_TOKEN: token,
        NO_COLOR: "1", FORCE_COLOR: "0" }),
    });
    // Save the native immutable version before any subsequent verification can fail.
    const versionId = nativeWorkerVersion(output);
    requireD1(versionId !== authority.baseline.versionId, "DEPLOY_UNCONFIRMED");
    await record("deployed-version", { ...context, versionId });
    const deployed = await worker.inspect();
    requireD1(deployed.versionId === versionId && deployed.deploymentId !== authority.baseline.deploymentId &&
      deployed.schedules.length === 0, "DEPLOY_UNCONFIRMED");
    await record("deployed", { ...context, versionId, deploymentId: deployed.deploymentId });
    await worker.verifyNoIngress();
    const result = { ...context, workerFingerprint: workerFingerprint(deployed), versionFingerprint: sha256(versionId) };
    await receipt("deployed", result);
    return result;
  }
  if (name === "arm") {
    const deployed = await read("deployed");
    requireD1(deployed.authoritySha256 === authority.authoritySha256, "WORKER_IDENTITY_INVALID");
    await armD1Schedule(authority, deployed, startedAt, { ...worker, record, verifyMain, now: Date.now });
    await record("arm-confirmed", context);
    await receipt("armed", { ...context, workerFingerprint: workerFingerprint(deployed), scopedScheduleVerified: true });
    return context;
  }

  requireD1(name === "close", "EXECUTION_INVALID");
  if (!await optional("deploy-intent") || wasD1WriteRefused(await optional("deploy-refused"), authority)) {
    return { workerWriteAttempted: false };
  }
  const version = await optional("deployed-version");
  if (!version) {
    // A lost deployment response cannot establish ownership of a new active version.
    await verifyInitialBaseline();
    requireD1(false, "DEPLOY_UNCONFIRMED");
  }
  requireD1(version.authoritySha256 === authority.authoritySha256, "CLEANUP_IDENTITY_INVALID");
  const deployed = await optional("deployed");
  requireD1(deployed === undefined || (deployed?.authoritySha256 === authority.authoritySha256 &&
    deployed.versionId === version.versionId && uuidPattern.test(deployed.deploymentId)), "CLEANUP_IDENTITY_INVALID");
  const armIntent = await optional("arm-intent");
  requireD1(armIntent === undefined || (armIntent?.authoritySha256 === authority.authoritySha256 &&
    armIntent.cron === authority.cron), "CLEANUP_IDENTITY_INVALID");
  const armAttempted = armIntent && !wasD1WriteRefused(await optional("arm-refused"), authority);
  const armConfirmed = armAttempted
    ? (await optional("arm-confirmed"))?.authoritySha256 === authority.authoritySha256 : undefined;
  const closed = await closeD1Worker(authority, deployed ?? { versionId: version.versionId }, armConfirmed,
    { ...worker, propagate: sleep });
  const result = { ...context, workerFingerprint: workerFingerprint(closed), closedVersionFingerprint: sha256(closed.versionId),
    runtimeSecrets: 0, schedules: 0, workersDev: false, previewUrls: false, databaseBinding: false,
    propagationMinutes: 15, independentClosureReadbackRequired: true };
  await receipt("closure", result);
  return result;
}

async function verifyIndependentObservation(path) {
  const { authority: input, deployment, deployedReceipt, observation } = await readJson(path);
  const authority = bindD1AuthorityProof(input, input);
  requireWorkerIdentity(deployment);
  requireD1(deployedReceipt?.revision === authority.revision &&
    deployedReceipt.authoritySha256 === authority.authoritySha256 &&
    deployedReceipt.scheduledTimeUtc === authority.scheduledTimeUtc &&
    deployedReceipt.workerFingerprint === workerFingerprint(deployment) &&
    deployedReceipt.versionFingerprint === sha256(deployment.versionId), "OBSERVATION_INVALID");
  return validateD1Observation(authority, deployment, observation);
}

const commands = new Set(["initialize", "verify-dispatch", "prepare", "compose-local", "verify-loopback", "compose",
  "verify-baseline", "migrate", "deploy", "wait-to-arm", "arm", "observe-window", "close", "verify-migrated"]);
await runCertificationCli({
  moduleUrl: import.meta.url,
  parseArguments: ([name, file, ...extra]) => {
    if (file === undefined && commands.has(name)) return { name };
    if (name === "verify-independent-observation" && typeof file === "string" && isAbsolute(file) && extra.length === 0) {
      return { name, file };
    }
  },
  certify: async ({ name, file }) => {
    const result = file === undefined ? await executeStagingCommand(name, process.env) : await verifyIndependentObservation(file);
    return { ok: true, ...result };
  },
  isCertificationError: error => /^D1_STAGING_[A-Z_]+$/u.test(error?.code ?? ""),
});
