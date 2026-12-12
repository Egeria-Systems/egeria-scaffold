import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createObservabilityStagingWorker,
  readAnalyticsPredecessor,
  readGitHubEvidence,
  readObservabilityBaselinePredecessor,
  readObservabilityCleanupAttempt,
  readObservabilityCleanupPredecessor,
  readObservabilityCleanupVersion,
  readObservabilityDeployVersion,
  readObservabilityExerciseIdentity,
  selectObservabilityStagingArtifact,
} from "../../scripts/observability-staging-worker.mjs";

const revision = "b".repeat(40);
const predecessorRevision = "a".repeat(40);
const workerName = "integration-test-deploy";
const hostname = `${workerName}.qa-team.workers.dev`;
const origin = `https://${hostname}`;
const workflowPath = ".github/workflows/analytics-certification.yml";
const observabilityWorkflow = ".github/workflows/observability-error-diagnostics-certification.yml";
const predecessorWorker = {
  name: workerName,
  deploymentId: "11111111-1111-4111-8111-111111111111",
  versionId: "22222222-2222-4222-8222-222222222222",
};
const pilotWorker = {
  name: workerName,
  deploymentId: "33333333-3333-4333-8333-333333333333",
  versionId: "44444444-4444-4444-8444-444444444444",
};
const retainedWorker = {
  name: workerName,
  deploymentId: "55555555-5555-4555-8555-555555555555",
  versionId: "66666666-6666-4666-8666-666666666666",
};
const identity = (headSha, worker) => ({
  headSha, environment: workerName, hostname, identityKnown: true, worker,
});
const cleanupTag = "observability-cleanup-202-1";
const betterStackSecrets = ["BETTER_STACK_INGESTING_HOST", "BETTER_STACK_SOURCE_TOKEN"];
const predecessorError = { code: "OBSERVABILITY_STAGING_PREDECESSOR_INVALID" };
const workerError = { code: "OBSERVABILITY_STAGING_WORKER_INVALID" };
const cleanupTagError = { code: "OBSERVABILITY_STAGING_CLEANUP_TAG_MISMATCH" };

function makeEvidence({ cleanup = {}, exercise = {}, artifact, workerIdentity } = {}) {
  const runs = {
    101: { id: 101, head_sha: predecessorRevision, path: workflowPath, conclusion: "success", updated_at: "2026-12-03T15:56:27Z", ...exercise },
    102: { id: 102, head_sha: predecessorRevision, path: workflowPath, conclusion: "success", created_at: "2026-12-03T17:49:00Z", ...cleanup },
    201: { id: 201, head_sha: revision, path: observabilityWorkflow, conclusion: "failure" },
  };
  const readRun = async (id) => ({ event: "workflow_dispatch", head_branch: "main", status: "completed", run_attempt: 1, ...runs[id] });
  const requireAncestor = async (head) => [revision, predecessorRevision].includes(head);
  const readArtifact = async (run, name, member, revisionNamed = false) => {
    assert.equal(run.id, name.endsWith("cleanup-receipt") ? 102 : name.startsWith("analytics-") ? 101 : 201);
    assert.equal(revisionNamed, run.id === 101);
    if (artifact) return artifact;
    if (member === "analytics-certification-receipt.json") {
      return {
        schemaVersion: "3.0.0", ok: true, mode: "cleanup",
        subject: { identifier: "analytics", version: "0.2.0", behaviorContractDigest: "sha256:5a8ac0ab5ae5b7adbd020c96f209c05d7ebe084215393a5a1f4293fe0480184b" },
        repository: "Egeria-Systems/egeria-scaffold", headRef: "refs/heads/main", headSha: predecessorRevision,
        exerciseRevision: predecessorRevision, environment: workerName, worker: workerName,
        resourceDisposition: "cloudflare-retained-or-absent-workers-dev-disabled",
        measurements: { siteInitialState: "present", workerInitialState: "present" },
        checks: ["exercise-identity-reconciled", "dedicated-worker-retained-disabled-or-absent", "web-analytics-site-retained-manual-or-absent"],
      };
    }
    return workerIdentity ?? (run.id === 101 ? identity(predecessorRevision, predecessorWorker) : identity(revision, pilotWorker));
  };
  return { readRun, readArtifact, requireAncestor };
}

function makeCloudflare({
  worker = predecessorWorker, route = {}, secrets = [],
  failOpen = false, keepRouteOpen = false,
  split = false, splitAfterCleanup = false, omitCleanupTag = false,
  latestWorker = worker, reportedVersionId = retainedWorker.versionId,
  remainingBinding = false, differentDeploymentReadback = false, uploadSucceeded = true, initialVersionCount = 1,
} = {}) {
  const writes = [];
  const routeState = { enabled: false, previews_enabled: false, ...route };
  const json = (result) => Response.json({ success: true, result });
  let activeWorker = worker;
  let latestVersion = { id: latestWorker.versionId, number: initialVersionCount };
  const olderVersions = Array.from({ length: initialVersionCount - 1 }, (_, index) => ({
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    number: initialVersionCount - index - 1,
  }));
  let activeSecrets = secrets;
  const cleanup = {
    async createCleanVersion(removals, tag) {
      writes.push(["upload", removals, tag]);
      olderVersions.unshift(latestVersion);
      latestVersion = { id: retainedWorker.versionId, number: latestVersion.number + 1 };
      return { versionId: reportedVersionId, uploadSucceeded };
    },
    async recordCleanVersion(versionId) {
      writes.push(["recovery", versionId]);
    },
  };
  const controlPlaneFetch = async (rawUrl, options) => {
    const url = new URL(rawUrl);
    assert.equal(url.origin, "https://api.cloudflare.com");
    assert.equal(options.redirect, "error");
    const tail = url.pathname.split("/").at(-1);
    if (options.method === "POST") {
      const body = JSON.parse(options.body);
      if (tail === "deployments") {
        writes.push(["activate", body]);
        activeSecrets = [];
        activeWorker = differentDeploymentReadback
          ? { ...retainedWorker, deploymentId: predecessorWorker.deploymentId }
          : retainedWorker;
        return json({ id: retainedWorker.deploymentId, ...body });
      }
      assert.equal(tail, "subdomain");
      writes.push(["route", body]);
      if (body.enabled || !keepRouteOpen) Object.assign(routeState, body);
      return failOpen && body.enabled ? new Response(null, { status: 503 }) : json({});
    }
    if (url.pathname.endsWith("/workers/subdomain")) return json({ subdomain: "qa-team" });
    if (tail === "subdomain") return json(routeState);
    if (tail === "secrets") return json(activeSecrets.map((name) => ({ name, type: "secret_text" })));
    if (tail === "deployments") {
      const splitDeployment = split || (splitAfterCleanup && activeWorker.versionId === retainedWorker.versionId);
      const versions = [{ version_id: activeWorker.versionId, percentage: splitDeployment ? 50 : 100 }];
      if (splitDeployment) versions.push({ version_id: pilotWorker.versionId, percentage: 50 });
      return json([{ id: activeWorker.deploymentId, created_on: "2026-12-03T16:00:00Z", versions }]);
    }
    if (tail === "versions") {
      assert.equal(url.searchParams.get("page"), "1");
      const perPage = Number(url.searchParams.get("per_page"));
      assert.ok(Number.isSafeInteger(perPage) && perPage > 0);
      return json({ items: [latestVersion, ...olderVersions].slice(0, perPage) });
    }
    if (url.pathname.includes("/versions/")) {
      if (url.pathname.includes("/workers/scripts/")) {
        return json({ id: activeWorker.versionId, metadata: { source: "api" } });
      }
      assert.ok(url.pathname.endsWith(`/workers/workers/${workerName}/versions/${latestVersion.id}`));
      return json({
        id: latestVersion.id,
        annotations: omitCleanupTag ? {} : { "workers/tag": cleanupTag },
        bindings: [
          { name: "APPLICATION_ENVIRONMENT", type: "plain_text" },
          ...(remainingBinding ? [{ name: betterStackSecrets[0], type: "secret_text" }] : []),
        ],
      });
    }
    assert.equal(tail, workerName);
    return new Response(null, { status: 200 });
  };
  const create = (requestedOrigin = origin) => createObservabilityStagingWorker({
    origin: requestedOrigin, revision, accountId: "c".repeat(32), deploymentToken: "synthetic-api-token", cleanupTag, controlPlaneFetch,
  });
  return { create, cleanup, writes, routeState };
}

test("staging reuse binds two successful analytics runs and their recorded retained Worker", async () => {
  const input = { exerciseRunId: "101", cleanupRunId: "102", hostname };
  assert.deepEqual(await readAnalyticsPredecessor(input, makeEvidence()), identity(predecessorRevision, predecessorWorker));
  for (const evidence of [
    makeEvidence({ cleanup: { id: 777 } }),
    makeEvidence({ cleanup: { path: observabilityWorkflow } }),
    makeEvidence({ cleanup: { conclusion: "cancelled" } }),
    makeEvidence({ cleanup: { created_at: "2026-12-03T15:54:00Z" } }),
    makeEvidence({ cleanup: { head_sha: "d".repeat(40) } }),
    makeEvidence({ cleanup: { head_branch: "test" } }),
    makeEvidence({ exercise: { event: "push" } }),
    makeEvidence({ exercise: { run_attempt: 2 } }),
    makeEvidence({ artifact: { expired: true } }),
    makeEvidence({ workerIdentity: { ...identity(predecessorRevision, predecessorWorker), hostname: "other.example.com" } }),
  ]) {
    await assert.rejects(readAnalyticsPredecessor(input, evidence), predecessorError);
  }
  await assert.rejects(readAnalyticsPredecessor(input, { ...makeEvidence(), readArtifact: async () => { throw new Error("private provider output"); } }), predecessorError);
});

function makeRecoveryEvidence({ attempt = {}, receipt = {}, run = {} } = {}) {
  const previous = identity(predecessorRevision, pilotWorker);
  return {
    requireAncestor: async (head) => [predecessorRevision, revision].includes(head),
    async readRun(id) {
      const exercise = id === "201";
      return {
        id: Number(id),
        path: observabilityWorkflow,
        head_sha: exercise ? predecessorRevision : revision,
        head_branch: "main",
        status: "completed",
        event: "workflow_dispatch",
        run_attempt: 1,
        updated_at: "2026-12-04T01:54:22Z",
        created_at: exercise ? "2026-12-04T01:37:32Z" : "2026-12-04T01:56:20Z",
        conclusion: id === "203" ? "success" : "failure",
        ...(exercise ? {} : run),
      };
    },
    async readArtifact(source, name, member) {
      if (source.id === 201) {
        assert.equal(name, "observability-staging-worker-identity");
        assert.equal(member, "worker-identity.json");
        return previous;
      }
      if (source.id === 202) {
        assert.equal(name, "observability-staging-recovery-evidence");
        assert.equal(member, "cleanup-attempt.json");
        return { runId: "202", headSha: revision, exerciseRunId: "201", previous, cleanupTag, ...attempt };
      }
      assert.equal(source.id, 203);
      assert.equal(name, "observability-staging-cleanup-identity");
      assert.equal(member, "cleanup-identity.json");
      return {
        runId: "203", exerciseRunId: "201", previous, retained: identity(revision, retainedWorker), cleanupTag,
        workersDevEnabled: false, previewsEnabled: false, temporarySecretsPresent: false,
        operatorDispositionPending: true, ...receipt,
      };
    },
  };
}

test("baseline admission pins the operator-confirmed parked version and its current deployment", async () => {
  const original = identity(predecessorRevision, pilotWorker);
  const parked = makeCloudflare({ worker: retainedWorker });
  const { pinBaseline, verifyParked } = parked.create();
  assert.deepEqual(await pinBaseline(original, retainedWorker.versionId), retainedWorker);
  await verifyParked(retainedWorker);
  await assert.rejects(verifyParked({ ...retainedWorker, deploymentId: predecessorWorker.deploymentId }), workerError);
  await assert.rejects(pinBaseline(original, predecessorWorker.versionId), workerError);
  for (const problem of [{ route: { previews_enabled: true } }, { route: { enabled: true } }, { split: true }, { secrets: betterStackSecrets }]) {
    const provider = makeCloudflare({ worker: retainedWorker, ...problem });
    await assert.rejects(provider.create().pinBaseline(original, retainedWorker.versionId), workerError);
    assert.deepEqual(provider.writes, []);
  }
  await assert.rejects(makeCloudflare({ worker: pilotWorker }).create().pinBaseline(original, pilotWorker.versionId), workerError);
  assert.deepEqual(parked.writes, []);
});

test("baseline readback requires a new closed deployment without Worker secrets", async () => {
  const provider = makeCloudflare({ worker: retainedWorker });
  assert.deepEqual(await provider.create().recordBaseline(predecessorWorker, retainedWorker.versionId), identity(revision, retainedWorker));
  await assert.rejects(provider.create().recordBaseline(retainedWorker, retainedWorker.versionId), workerError);
  await assert.rejects(provider.create().recordBaseline(predecessorWorker, pilotWorker.versionId), workerError);
  await assert.rejects(makeCloudflare({ worker: retainedWorker, secrets: betterStackSecrets }).create().recordBaseline(predecessorWorker, retainedWorker.versionId), workerError);
  assert.deepEqual(provider.writes, []);
});

test("a new exercise requires the unique closed baseline identity on an eligible run", async () => {
  const request = { baselineRunId: "204", hostname };
  const run = {
    id: 204, path: observabilityWorkflow, event: "workflow_dispatch", run_attempt: 1,
    head_branch: "main", status: "completed", conclusion: "success", head_sha: revision,
  };
  const receipt = {
    runId: "204", exerciseRunId: "201", cleanupRunId: "202",
    previous: predecessorWorker, retained: identity(revision, retainedWorker),
    workersDevEnabled: false, previewsEnabled: false, temporarySecretsPresent: false,
  };
  const evidence = (runOverrides = {}, receiptOverrides = {}) => ({
    readRun: async () => ({ ...run, ...runOverrides }),
    requireAncestor: async head => head === revision,
    async readArtifact(source, name, member) {
      assert.equal(source.id, 204);
      assert.equal(name, "observability-staging-baseline-identity");
      assert.equal(member, "baseline-identity.json");
      return { ...receipt, ...receiptOverrides };
    },
  });
  assert.deepEqual(await readObservabilityBaselinePredecessor(request, evidence()), receipt.retained);
  for (const overrides of [{ conclusion: "failure" }, { run_attempt: 2 }, { head_sha: predecessorRevision }]) {
    await assert.rejects(readObservabilityBaselinePredecessor(request, evidence(overrides)), predecessorError);
  }
  for (const overrides of [
    { runId: "205" }, { exerciseRunId: "202" }, { cleanupRunId: "204" },
    { workersDevEnabled: true }, { previewsEnabled: true }, { temporarySecretsPresent: true },
    { previous: retainedWorker }, { retained: identity(predecessorRevision, retainedWorker) },
  ]) await assert.rejects(readObservabilityBaselinePredecessor(request, evidence({}, overrides)), predecessorError);
});

test("cleanup reconciliation requires the exact failed attempt and its original exercise", async () => {
  const input = { cleanupRunId: "202", exerciseRunId: "201", hostname };
  const previous = identity(predecessorRevision, pilotWorker);
  assert.deepEqual(await readObservabilityCleanupAttempt(input, makeRecoveryEvidence()), { previous, cleanupTag });
  for (const configuration of [
    { run: { head_branch: "experiment" } },
    { run: { conclusion: "success" } },
    { run: { run_attempt: 2 } },
    { run: { created_at: "2026-12-04T01:52:00Z" } },
    { attempt: { runId: "999" } },
    { attempt: { exerciseRunId: "999" } },
    { attempt: { cleanupTag: "observability-cleanup-999-1" } },
    { attempt: { previous: identity(predecessorRevision, predecessorWorker) } },
  ]) {
    await assert.rejects(readObservabilityCleanupAttempt(input, makeRecoveryEvidence(configuration)), predecessorError);
  }
});

test("a new exercise binds a successful cleanup receipt to the preceding exercise and closed replacement", async () => {
  const input = { cleanupRunId: "203", hostname };
  assert.deepEqual(await readObservabilityCleanupPredecessor(input, makeRecoveryEvidence()), identity(revision, retainedWorker));
  for (const configuration of [
    { run: { conclusion: "failure" } },
    { receipt: { runId: "999" } },
    { receipt: { workersDevEnabled: true } },
    { receipt: { previewsEnabled: true } },
    { receipt: { temporarySecretsPresent: true } },
    { receipt: { retained: identity(revision, pilotWorker) } },
    { receipt: { previous: identity(predecessorRevision, predecessorWorker) } },
  ]) {
    await assert.rejects(readObservabilityCleanupPredecessor(input, makeRecoveryEvidence(configuration)), predecessorError);
  }
});

test("cleanup reconciliation verifies the named replacement and tag without changing Cloudflare", async () => {
  const previous = identity(predecessorRevision, pilotWorker);
  const requested = { expectedVersionId: retainedWorker.versionId, cleanupTag };
  const provider = makeCloudflare({ worker: retainedWorker });
  assert.deepEqual(await provider.create().reconcileCleanup(previous, requested), identity(revision, retainedWorker));
  await assert.rejects(provider.create().reconcileCleanup(previous, {
    ...requested, expectedVersionId: predecessorWorker.versionId,
  }), workerError);
  assert.deepEqual(provider.writes, []);
  for (const configuration of [
    { route: { enabled: true } },
    { route: { previews_enabled: true } },
    { secrets: betterStackSecrets.slice(0, 1) },
    { split: true },
  ]) {
    const invalid = makeCloudflare({ worker: retainedWorker, ...configuration });
    await assert.rejects(invalid.create().reconcileCleanup(previous, requested), workerError);
    assert.deepEqual(invalid.writes, []);
  }
  const untagged = makeCloudflare({ worker: retainedWorker, omitCleanupTag: true });
  await assert.rejects(untagged.create().reconcileCleanup(previous, requested), cleanupTagError);
  assert.deepEqual(untagged.writes, []);
});

test("the same-revision analytics artifact must be unique and owned by the approved exercise", () => {
  const run = { id: 101, head_sha: predecessorRevision };
  const name = `analytics-certification-worker-identity-${predecessorRevision}`;
  const artifact = {
    id: 123, name, expired: false,
    workflow_run: { id: run.id, head_sha: run.head_sha, head_branch: "main" },
  };
  assert.equal(selectObservabilityStagingArtifact({ total_count: 1, artifacts: [artifact] }, run, name), artifact);
  for (const list of [
    { total_count: 2, artifacts: [artifact, artifact] },
    { total_count: 2, artifacts: [artifact] },
    { total_count: 1, artifacts: [{ ...artifact, expired: true }] },
    { total_count: 1, artifacts: [{ ...artifact, workflow_run: { ...artifact.workflow_run, id: 301 } }] },
  ]) {
    assert.throws(() => selectObservabilityStagingArtifact(list, run, name), predecessorError);
  }
});

test("an exact evidence artifact ID still requires the unique original run artifact", () => {
  const run = { id: 201, head_sha: revision };
  const name = "booking-calendly-staging-closure";
  const approved = { id: 123, name, expired: false, workflow_run: { id: run.id, head_sha: revision, head_branch: "main" } };
  const replacement = { ...approved, id: 456 };
  assert.equal(selectObservabilityStagingArtifact({ total_count: 1, artifacts: [approved] }, run, name, approved.id), approved);
  for (const list of [
    { total_count: 1, artifacts: [replacement] },
    { total_count: 2, artifacts: [approved, replacement] },
    { total_count: 1, artifacts: [{ ...approved, expired: true }] },
  ]) {
    assert.throws(() => selectObservabilityStagingArtifact(list, run, name, approved.id), predecessorError);
  }
});

test("the GitHub evidence adapter refuses a replaced exact-ID artifact before requesting its archive", async (context) => {
  const run = { id: 201, head_sha: revision };
  const name = "booking-calendly-staging-closure";
  const replacement = { id: 456, name, expired: false, workflow_run: { id: run.id, head_sha: revision, head_branch: "main" } };
  const listUrl = `https://api.github.com/repos/Egeria-Systems/egeria-scaffold/actions/runs/${run.id}/artifacts?name=${name}&per_page=100`;
  const requested = [];
  context.mock.method(globalThis, "fetch", async (url) => {
    requested.push(url);
    if (url !== listUrl) return new Response(null, { status: 404 });
    return Response.json({ total_count: 1, artifacts: [replacement] });
  });

  const evidence = readGitHubEvidence("synthetic-read-token", tmpdir());
  await assert.rejects(evidence.readArtifact(run, name, "closure-receipt.json", false, 123), predecessorError);
  assert.deepEqual(requested, [listUrl]);
});

test("the GitHub evidence adapter addresses one complete exact run attempt", async (context) => {
  const expected = "https://api.github.com/repos/Egeria-Systems/egeria-scaffold/actions/runs/201/attempts/1/jobs?per_page=100";
  let result = { total_count: 1, jobs: [{ id: 301 }] };
  let calls = 0;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    calls++;
    assert.equal(url, expected);
    assert.equal(options.headers.Authorization, "Bearer synthetic-read-token");
    return Response.json(result);
  });
  const evidence = readGitHubEvidence("synthetic-read-token", tmpdir());
  assert.deepEqual(await evidence.readAttemptJobs(201, 1), result);
  result = { ...result, total_count: 2 };
  await assert.rejects(evidence.readAttemptJobs(201, 1), predecessorError);
  await assert.rejects(evidence.readAttemptJobs("201/another-route", 1), predecessorError);
  assert.equal(calls, 2);
});

test("the exact archive admits matching metadata and bytes and refuses digest or expiry drift", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "observability-github-evidence-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const member = "closure-receipt.json";
  const zip = join(directory, "receipt.zip");
  const receipt = { closed: true };
  await writeFile(join(directory, member), JSON.stringify(receipt));
  await promisify(execFile)("zip", ["-q", zip, member], { cwd: directory });
  const archive = await readFile(zip);
  const digest = createHash("sha256").update(archive).digest("hex");
  const run = { id: 201, head_sha: revision };
  const name = "clarity-staging-closure";
  const artifact = {
    id: 123, name, expired: false, expires_at: "2099-01-01T00:00:00Z",
    digest: "sha256:" + digest, size_in_bytes: archive.length,
    workflow_run: { id: run.id, head_sha: revision, head_branch: "main" },
  };
  let metadata = artifact;
  let bytes = archive;
  let downloads = 0;
  context.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/zip")) {
      downloads++;
      return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
    }
    return Response.json({ total_count: 1, artifacts: [metadata] });
  });
  const evidence = readGitHubEvidence("synthetic-read-token", directory);
  const download = () => evidence.readArtifact(run, name, member, false, 123, digest);
  assert.deepEqual(await download(), receipt);
  for (const change of [{ digest: "sha256:" + "0".repeat(64) }, { expires_at: "invalid" },
    { expires_at: "1970-01-01T00:00:00Z" }]) {
    metadata = { ...artifact, ...change };
    await assert.rejects(download(), predecessorError);
  }
  assert.equal(downloads, 1);
  metadata = artifact;
  bytes = Buffer.from(archive);
  bytes[0] ^= 1;
  await assert.rejects(download(), predecessorError);
  assert.equal(downloads, 2);
});

test("cleanup can reconcile the recorded Worker of a completed failed exercise", async () => {
  assert.deepEqual(await readObservabilityExerciseIdentity({ exerciseRunId: "201", hostname }, makeEvidence()), identity(revision, pilotWorker));
  await assert.rejects(readObservabilityExerciseIdentity({ exerciseRunId: "102", hostname }, makeEvidence()), predecessorError);
});

test("preflight refuses alternate account, ingress, deployment, and existing credential state without writes", async () => {
  const previous = identity(predecessorRevision, predecessorWorker);
  const valid = makeCloudflare();
  await valid.create().preflight(previous);
  await assert.rejects(valid.create(`https://${workerName}.another-team.workers.dev`).preflight(previous), workerError);
  for (const provider of [makeCloudflare({ route: { previews_enabled: true } }), makeCloudflare({ route: { enabled: true } }),
    makeCloudflare({ worker: pilotWorker }), makeCloudflare({ split: true }), makeCloudflare({ secrets: ["UNRELATED"] })]) {
    await assert.rejects(provider.create().preflight(previous), workerError);
    assert.deepEqual(provider.writes, []);
  }
  assert.deepEqual(valid.writes, []);
});

test("deployment record requires the exact freshly uploaded version and both temporary secrets on a closed route", async () => {
  const previous = identity(predecessorRevision, predecessorWorker);
  const valid = makeCloudflare({ worker: pilotWorker, secrets: betterStackSecrets });
  assert.equal(readObservabilityDeployVersion(`Uploaded script\nCurrent Version ID: ${pilotWorker.versionId}\n`), pilotWorker.versionId);
  assert.throws(() => readObservabilityDeployVersion(`Current Version ID: ${pilotWorker.versionId}\nCurrent Version ID: ${retainedWorker.versionId}\n`), workerError);
  assert.deepEqual(await valid.create().record(previous, pilotWorker.versionId), identity(revision, pilotWorker));
  await assert.rejects(valid.create().record(previous, retainedWorker.versionId), workerError);
  await assert.rejects(makeCloudflare({ worker: pilotWorker, secrets: [betterStackSecrets[0]] }).create().record(previous, pilotWorker.versionId), workerError);
  await assert.rejects(makeCloudflare({ worker: pilotWorker, route: { enabled: true }, secrets: betterStackSecrets }).create().record(previous, pilotWorker.versionId), workerError);
  assert.deepEqual(valid.writes, []);
});

test("failed control-plane readback retains only the reported deployment version for recovery", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "observability-version-recovery-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "observability-staging");
  await mkdir(directory);
  const previous = identity(predecessorRevision, predecessorWorker);
  await writeFile(join(directory, "predecessor.json"), JSON.stringify(previous));
  await writeFile(join(directory, "deploy.log"), `Private output\nCurrent Version ID: ${pilotWorker.versionId}\n`);
  const runner = fileURLToPath(new URL("../../scripts/observability-staging-worker.mjs", import.meta.url));
  const disableNetwork = "data:text/javascript," + encodeURIComponent("globalThis.fetch = async () => new Response(null, { status: 503 });");
  await assert.rejects(
    promisify(execFile)(process.execPath, ["--import", disableNetwork, runner, "record"], {
      env: {
        GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold",
        GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ID: "201",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SHA: revision,
        EXPECTED_REVISION: revision,
        RUNNER_TEMP: root,
        DEPLOY_URL: origin,
        CLOUDFLARE_ACCOUNT_ID: "c".repeat(32),
        CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-api-token",
      },
      timeout: 5000,
    }),
    { code: 1, stderr: "OBSERVABILITY_STAGING_WORKER_INVALID\n" },
  );
  assert.deepEqual(JSON.parse(await readFile(join(directory, "deployed-version.json"), "utf8")), {
    runId: "201",
    headSha: revision,
    hostname,
    worker: workerName,
    versionId: pilotWorker.versionId,
    predecessor: previous,
  });
  await assert.rejects(readFile(join(directory, "worker-identity.json")), { code: "ENOENT" });
});

test("ambiguous baseline upload saves the reported version without issuing a baseline identity", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "observability-baseline-recovery-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "observability-staging");
  await mkdir(directory);
  await writeFile(join(directory, "baseline-predecessor.json"), JSON.stringify({
    cleanupRunId: "202", exerciseRunId: "201", previous: predecessorWorker,
  }));
  await writeFile(join(directory, "deploy.log"), `Current Version ID: ${retainedWorker.versionId}\n`);
  const runner = fileURLToPath(new URL("../../scripts/observability-staging-worker.mjs", import.meta.url));
  const forbidNetwork = "data:text/javascript," + encodeURIComponent("globalThis.fetch = async () => process.exit(7);");
  await promisify(execFile)(process.execPath, ["--import", forbidNetwork, runner, "record-baseline-upload"], {
    env: {
      GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "204", GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: revision, EXPECTED_REVISION: revision, RUNNER_TEMP: root, DEPLOY_URL: origin,
      CLOUDFLARE_ACCOUNT_ID: "c".repeat(32), CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-api-token",
    },
    timeout: 5000,
  });
  assert.deepEqual(JSON.parse(await readFile(join(directory, "deployed-version.json"), "utf8")), {
    runId: "204", headSha: revision, hostname, worker: workerName, versionId: retainedWorker.versionId,
    predecessor: predecessorWorker,
  });
  await assert.rejects(readFile(join(directory, "baseline-identity.json")), { code: "ENOENT" });
});

test("opening rejects an unknown version and the known version can close after an ambiguous response", async () => {
  const recorded = identity(revision, pilotWorker);
  const provider = makeCloudflare({ worker: pilotWorker, secrets: betterStackSecrets, failOpen: true });
  const guard = provider.create();
  await assert.rejects(guard.open(identity(revision, predecessorWorker)), workerError);
  assert.deepEqual(provider.writes, []);
  await assert.rejects(guard.open(recorded), workerError);
  assert.equal(provider.routeState.enabled, true);
  await guard.close(recorded);
  assert.deepEqual(provider.writes, [["route", { enabled: true, previews_enabled: false }], ["route", { enabled: false, previews_enabled: false }]]);
  assert.equal(provider.routeState.enabled, false);
});

test("cleanup closes before removing only the two Better Stack bindings and verifies its own active version", async () => {
  const recorded = identity(revision, pilotWorker);
  const provider = makeCloudflare({ worker: pilotWorker, route: { enabled: true }, secrets: betterStackSecrets, initialVersionCount: 99 });
  assert.deepEqual(await provider.create().cleanup(recorded, provider.cleanup), identity(revision, retainedWorker));
  assert.deepEqual(provider.writes, [["route", { enabled: false, previews_enabled: false }], ["upload", {
    BETTER_STACK_INGESTING_HOST: null, BETTER_STACK_SOURCE_TOKEN: null,
  }, cleanupTag], ["recovery", retainedWorker.versionId], ["activate", {
    strategy: "percentage", versions: [{ version_id: retainedWorker.versionId, percentage: 100 }],
  }]]);
  for (const problem of [{ omitCleanupTag: true }, { remainingBinding: true }, { uploadSucceeded: false }, { reportedVersionId: predecessorWorker.versionId }]) {
    const incomplete = makeCloudflare({ worker: pilotWorker, secrets: betterStackSecrets, ...problem });
    await assert.rejects(incomplete.create().cleanup(recorded, incomplete.cleanup), problem.omitCleanupTag ? cleanupTagError : workerError);
    assert.equal(incomplete.routeState.enabled, false);
    assert.deepEqual(incomplete.writes.map(([kind]) => kind), ["route", "upload", "recovery"]);
  }
  for (const problem of [{ splitAfterCleanup: true }, { differentDeploymentReadback: true }]) {
    const incomplete = makeCloudflare({ worker: pilotWorker, secrets: betterStackSecrets, ...problem });
    await assert.rejects(incomplete.create().cleanup(recorded, incomplete.cleanup), workerError);
    assert.deepEqual(incomplete.writes.map(([kind]) => kind), ["route", "upload", "recovery", "activate"]);
  }
  const unclosed = makeCloudflare({ worker: pilotWorker, route: { enabled: true }, secrets: betterStackSecrets, keepRouteOpen: true });
  await assert.rejects(unclosed.create().cleanup(recorded, unclosed.cleanup), workerError);
  assert.equal(unclosed.routeState.enabled, true);
  assert.deepEqual(unclosed.writes, [["route", { enabled: false, previews_enabled: false }]]);
  const unrelated = makeCloudflare({ worker: pilotWorker, secrets: [...betterStackSecrets, "UNRELATED"] });
  await assert.rejects(unrelated.create().cleanup(recorded, unrelated.cleanup), workerError);
  assert.deepEqual(unrelated.writes, [["route", { enabled: false, previews_enabled: false }]]);
  const stale = makeCloudflare({ worker: pilotWorker, latestWorker: retainedWorker, secrets: betterStackSecrets });
  await assert.rejects(stale.create().cleanup(recorded, stale.cleanup), workerError);
  assert.deepEqual(stale.writes, [["route", { enabled: false, previews_enabled: false }]]);
});

test("cleanup accepts only the exact version reported by Wrangler's two-removal upload", () => {
  const line = `✨ Success! Created version ${retainedWorker.versionId} with 0 secrets created and 2 secrets deleted.\n`;
  assert.equal(readObservabilityCleanupVersion(line), retainedWorker.versionId);
  assert.throws(() => readObservabilityCleanupVersion(line + line), workerError);
  assert.throws(() => readObservabilityCleanupVersion(line.replace("2 secrets", "1 secret")), workerError);
  assert.throws(() => readObservabilityCleanupVersion(line.replace(retainedWorker.versionId, "unknown")), workerError);
});
