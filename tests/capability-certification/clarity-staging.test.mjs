import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  createClarityStagingWorker,
  parseClarityPredecessorEvidence,
  verifyClarityProtectedDispatch,
  readClarityDispatchInputs,
  verifyClarityPreparationArchive,
  readClarityBrowserReceipt,
  readClarityStagingPredecessor,
  readClarityTrafficCheckpoint,
} from "../../scripts/clarity-staging.mjs";
import { readGitHubEvidence } from "../../scripts/observability-staging-worker.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const predecessor = {
  id: 49839793013,
  path: ".github/workflows/clarity-certification.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  run_attempt: 1,
  status: "completed",
  workflow_id: 445402330, conclusion: "failure",
  created_at: "2026-12-16T15:00:00Z", updated_at: "2026-12-16T16:00:00Z",
  head_sha: "53c0dc55843ace8e8176ccb30cf63b50fc196c96",
  repository: { full_name: repository },
  head_repository: { full_name: repository },
};
const origin = "https://integration-test-deploy.sample-stage.workers.dev";
const revision = "5".repeat(40);
const protectedSteps = [
  [18, "Deploy closed Worker", "success"],
  [19, "Upload parked Worker identity", "success"],
  [20, "Open protected Worker route", "success"],
  [21, "Verify protected readiness", "success"],
  [22, "Test protected Clarity journey", "failure"],
  [23, "Record protected browser outcomes", "skipped"],
  [24, "Close protected Worker route", "success"],
  [25, "Verify closed anonymous access", "success"],
  [26, "Upload staging closure evidence", "success"],
  [27, "Upload protected staging receipt", "skipped"],
  [28, "Report protected traffic checkpoint", "success"],
].map(([number, name, conclusion]) => ({ number, name, conclusion, status: "completed" }));

function parkedRefusalSteps() {
  const skipped = ["Verify protected readiness", "Test protected Clarity journey", "Report protected traffic checkpoint"];
  return [{ number: 17, name: "Upload controlled Clarity preparation proof", status: "completed", conclusion: "success" },
    ...protectedSteps.map(step => ({ ...step, conclusion: step.name === "Open protected Worker route" ? "failure"
      : skipped.includes(step.name) ? "skipped" : step.conclusion }))];
}

const parked = {
  headSha: predecessor.head_sha,
  environment: "integration-test-deploy",
  hostname: "integration-test-deploy.sample-stage.workers.dev",
  identityKnown: true,
  worker: {
    name: "integration-test-deploy",
    deploymentId: "571d89d0-3850-4ae2-9589-576fb25642e0",
    versionId: "a0d0b1f7-a6bb-403d-9d53-ca1d84ac39b3",
  },
};
const closure = {
  ...parked, workersDevEnabled: false, previewUrlsEnabled: false,
  workerSecretCount: 0, anonymousStatus: 403,
};

const descriptor = { runId: predecessor.id, headSha: predecessor.head_sha, jobId: 153591583381,
  parkedArtifact: { id: 17024149201, sha256: "378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e" },
  closureArtifact: { id: 17024671102, sha256: "8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18" } };
const predecessorEvidence = JSON.stringify(descriptor);
const context = { origin, revision, predecessorEvidence, before: Date.parse("2026-12-24T01:00:00Z"),
  reviewerId: 43, environmentId: 42 };
const review = { state: "approved", user: { id: 43 }, environments: [{ name: "integration-test-deploy", id: 42 }] };

const interruptedRun = {
  runId: 52570240082, jobId: 162680673549, headSha: "893349275d1f761279965bac06eb754ca390d124",
  scopeSha256: "1c144d6031135f27712182261b5a872c3de051bb1878d7fb27ccdc5a47397c08",
  preparationArtifact: { id: 18169294051, sha256: "82604ed1b4f31522d0e60754e4deb408c537ce1ac219247aa6369e1010dc7332" },
  deploymentSha256: "e919b894a1a51723f6f7cf4d435d6e7b9d5039ceeb99160e65c235fe86b9f2a5",
  versionSha256: "f8dc5d10a61edd294a79475483a650e837c70d03268ec2278eb7ec269df189e5",
};
const interruptedPredecessor = {
  runId: 51398970756, headSha: "86a015b6872785f32c9612fbef9581a55ae16ef8", jobId: 158836462356,
  parkedArtifact: { id: 17693827356, sha256: "e39a58db7c4107e2fe052ab013993386d25d4159cb75fbb5a136f94a523b5730" },
  closureArtifact: { id: 17692599588, sha256: "350ddeaef5399b8da868e1779d5791375334ad183f6e67da9d8083e017786ff8" },
};

test("the protected inputs bind reconciliation to the exact failed run, archive, parked pair and original predecessor", () => {
  const env = {
    GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "52580000000", GITHUB_SHA: revision, EXPECTED_REVISION: revision,
    SCOPE_SHA256: "d".repeat(64), ALLOW_SAME_REVISION: "false",
    PREDECESSOR_EVIDENCE: JSON.stringify(interruptedPredecessor), RECONCILIATION_EVIDENCE: JSON.stringify(interruptedRun),
  };
  assert.deepEqual(readClarityDispatchInputs(env).reconciliation, interruptedRun);
  const invalid = { code: "CLARITY_STAGING_RECONCILIATION_INVALID" };
  for (const change of [
    { PREDECESSOR_EVIDENCE: predecessorEvidence },
    { RECONCILIATION_EVIDENCE: JSON.stringify({ ...interruptedRun, runId: interruptedRun.runId - 1 }) },
    { RECONCILIATION_EVIDENCE: JSON.stringify({ ...interruptedRun, versionSha256: "e".repeat(64) }) },
    { RECONCILIATION_EVIDENCE: JSON.stringify({ ...interruptedRun, preparationArtifact: { ...interruptedRun.preparationArtifact, id: 1 } }) },
    { ALLOW_SAME_REVISION: "true" },
    { GITHUB_SHA: interruptedRun.headSha, EXPECTED_REVISION: interruptedRun.headSha },
  ]) assert.throws(() => readClarityDispatchInputs({ ...env, ...change }), invalid);
  assert.equal(readClarityDispatchInputs({ ...env, RECONCILIATION_EVIDENCE: "" }).reconciliation, undefined);
});

function evidenceFixture({ run = predecessor, closed = closure, ancestor = true, changeJobs = result => result } = {}) {
  const downloads = [];
  return {
    downloads,
    async readRun(id) {
      assert.equal(id, "49839793013");
      return run;
    },
    async readWorkflow() { return { id: predecessor.workflow_id, path: predecessor.path, state: "active" }; },
    async readApprovals() { return [review]; },
    async requireAncestor(head) {
      assert.equal(head, predecessor.head_sha);
      return ancestor;
    },
    async readAttemptJobs(runId, attempt) {
      assert.equal(runId, predecessor.id);
      assert.equal(attempt, 1);
      return changeJobs({ total_count: 1, jobs: [{ id: 153591583381, name: "verify-and-deploy",
        run_id: predecessor.id, run_attempt: 1, head_sha: predecessor.head_sha,
        status: "completed", conclusion: "failure", steps: protectedSteps,
      }] });
    },
    async readArtifact(selected, name, member, revisionNamed, id, digest) {
      downloads.push([name, member, revisionNamed, id, digest]);
      assert.deepEqual(selected, run);
      return name === "clarity-staging-parked-worker-identity" ? parked : closed;
    },
  };
}

test("admits the verified closed Clarity deployment using both mandatory archive digests", async () => {
  const evidence = evidenceFixture();
  assert.deepEqual(await readClarityStagingPredecessor(context, evidence), parked);
  assert.deepEqual(evidence.downloads, [
    ["clarity-staging-parked-worker-identity", "worker-identity.json", false, 17024149201,
      "378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e"],
    ["clarity-staging-closure", "closure-receipt.json", false, 17024671102,
      "8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18"],
  ]);
});

test("rejects another run, revision, workflow or attempt before obtaining an archive", async () => {
  const conflictingRuns = [
    { id: 49624541026, head_sha: "696cf8bb72ee6d8fc02a161c8d6cef4b681f2811" },
    { head_sha: revision },
    { path: ".github/workflows/booking-calendly-certification.yml" },
    { run_attempt: 2 },
    { conclusion: "success" },
    { workflow_id: 17 },
    { head_branch: "a-test-branch" },
    { head_repository: { full_name: "example/another-repository" } },
  ];
  for (const changes of conflictingRuns) {
    const evidence = evidenceFixture({ run: { ...predecessor, ...changes } });
    await assert.rejects(readClarityStagingPredecessor(context, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
  for (const [candidate, ancestor] of [[predecessor.head_sha, true], [revision, false]]) {
    const evidence = evidenceFixture({ ancestor });
    await assert.rejects(readClarityStagingPredecessor({ ...context, revision: candidate }, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
});

test("rejects incomplete or ambiguous protected job evidence before either archive", async () => {
  const rejects = [
    result => ({ ...result, total_count: 2 }),
    result => ({ ...result, total_count: 2, jobs: [...result.jobs, result.jobs[0]] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], id: 151263202929 }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], run_attempt: 2 }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.slice(0, -1) }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: [...protectedSteps, protectedSteps[4]] }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.map(step =>
      step.name === "Verify closed anonymous access" ? { ...step, conclusion: "failure" } : step) }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.map(step =>
      step.name === "Test protected Clarity journey" ? { ...step, conclusion: "skipped" } : step) }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.map(step =>
      step.name === "Verify protected readiness" ? { ...step, conclusion: "failure" } : step) }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.map(step =>
      step.name === "Report protected traffic checkpoint" ? { ...step, conclusion: "skipped" } : step) }] }),
  ];
  for (const changeJobs of rejects) {
    const evidence = evidenceFixture({ changeJobs });
    await assert.rejects(readClarityStagingPredecessor(context, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
});

test("a failed readiness check before the browser still allows a verified closed predecessor", async () => {
  const jobEvidence = steps => evidenceFixture({ changeJobs: result => ({
    ...result, jobs: [{ ...result.jobs[0], steps }],
  }) });
  const skipped = ["Test protected Clarity journey", "Report protected traffic checkpoint"];
  const steps = protectedSteps.map(step => ({ ...step, conclusion: step.name === "Verify protected readiness" ? "failure"
    : skipped.includes(step.name) ? "skipped" : step.conclusion }));
  assert.deepEqual(await readClarityStagingPredecessor(context, jobEvidence(steps)), parked);
  for (const [name, conclusion] of [
    ["Open protected Worker route", "cancelled"], ["Test protected Clarity journey", "failure"],
    ["Close protected Worker route", "skipped"], ["Verify closed anonymous access", "failure"],
  ]) {
    const changed = steps.map(step => step.name === name ? { ...step, conclusion } : step);
    await assert.rejects(readClarityStagingPredecessor(context, jobEvidence(changed)), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  }
});

test("an open, replaced, secret-bearing or anonymously accessible Worker cannot advance", async () => {
  const changes = [
    { worker: { ...parked.worker, deploymentId: "12d7f9d2-9c35-459d-9870-168f98d14cb5" } },
    { worker: { ...parked.worker, versionId: "5b628572-c0be-43bc-a227-621865ccdf86" } },
    { workersDevEnabled: true },
    { previewUrlsEnabled: true },
    { workerSecretCount: 1 },
    { anonymousStatus: 200 },
  ];
  for (const delta of changes) {
    await assert.rejects(readClarityStagingPredecessor(context, evidenceFixture({ closed: { ...closure, ...delta } })),
      { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  }
});

test("reconciliation verifies historical evidence before reading and admitting only the closed replacement", async () => {
  const hash = value => createHash("sha256").update(value).digest("hex");
  const replacement = { name: parked.worker.name, deploymentId: "33333333-3333-4333-8333-333333333333",
    versionId: "44444444-4444-4444-8444-444444444444" };
  const reconciliation = { ...interruptedRun, deploymentSha256: hash(replacement.deploymentId),
    versionSha256: hash(replacement.versionId) };
  const failed = { ...predecessor, id: reconciliation.runId, head_sha: reconciliation.headSha,
    display_title: "Clarity staging " + reconciliation.scopeSha256, created_at: "2026-12-29T17:02:45Z",
    updated_at: "2026-12-29T18:09:28Z" };
  const steps = [
    ...["Verify closed staging predecessor", "Prepare controlled Clarity candidate", "Upload controlled Clarity preparation proof"]
      .map((name, index) => ({ name, status: "completed", number: 15 + index, conclusion: "success" })),
    ...protectedSteps.map((step, index) => ({ ...step, conclusion: index ? "skipped" : "failure" })),
  ];
  const baseline = evidenceFixture();
  let verifiedArchive = false;
  let rejectArchive = false;
  let active = replacement;
  let percent = 100;
  let route = { enabled: false, previews_enabled: false };
  let secrets = [];
  const evidence = { ...baseline,
    readRun: id => id === String(failed.id) ? failed : baseline.readRun(id),
    requireAncestor: head => head === failed.head_sha || baseline.requireAncestor(head),
    readAttemptJobs: (id, attempt) => id === failed.id ? { total_count: 1, jobs: [{
      id: reconciliation.jobId, name: "verify-and-deploy", run_id: failed.id, run_attempt: attempt,
      head_sha: failed.head_sha, status: "completed", conclusion: "failure", steps,
    }] } : baseline.readAttemptJobs(id, attempt),
    async verifyPreparationArchive(run, reference) {
      assert.equal(run, failed);
      assert.deepEqual(reference, reconciliation.preparationArtifact);
      if (rejectArchive) throw new Error("archive did not match");
      verifiedArchive = true;
    },
  };
  const worker = createClarityStagingWorker({ origin, revision, reconciliation, accountId: "1".repeat(32),
    deploymentToken: "synthetic", anonymousFetch: async () => new Response(null, { status: 403 }),
    async controlPlaneFetch(url, { method = "GET" }) {
      assert.equal(verifiedArchive, true);
      assert.equal(method, "GET");
      const path = new URL(url).pathname;
      const result = path.endsWith("/deployments") ? { deployments: [{ id: active.deploymentId,
        created_on: failed.updated_at, versions: [{ version_id: active.versionId, percentage: percent }] }] }
        : path.endsWith("/workers/subdomain") ? { subdomain: "sample-stage" }
        : path.endsWith("/subdomain") ? route : path.endsWith("/secrets") ? secrets : {};
      return Response.json({ success: true, result });
    },
  });
  const next = { ...context, before: Date.parse("2026-12-29T21:10:00Z") };
  rejectArchive = true;
  await assert.rejects(worker.admit(next, evidence), /archive did not match/u);
  assert.equal(verifiedArchive, false);
  rejectArchive = false;
  const recovered = await worker.admit(next, evidence);
  assert.deepEqual(recovered, { ...parked, headSha: failed.head_sha, worker: replacement });
  const changed = { ...recovered, worker: { ...replacement, deploymentId: parked.worker.deploymentId } };
  await assert.rejects(worker.verifyClosed(changed), { code: "CLARITY_STAGING_RECONCILIATION_INVALID" });
  active = changed.worker;
  await assert.rejects(worker.admit(next, evidence), { code: "CLARITY_STAGING_RECONCILIATION_INVALID" });
  active = replacement;
  percent = 50;
  await assert.rejects(worker.admit(next, evidence), { code: "CLARITY_STAGING_RECONCILIATION_INVALID" });
  percent = 100;
  route = { enabled: true, previews_enabled: false };
  await assert.rejects(worker.admit(next, evidence), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
  route = { enabled: false, previews_enabled: false };
  secrets = [{ name: "SYNTHETIC_SECRET", type: "secret_text" }];
  await assert.rejects(worker.admit(next, evidence), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
});

test("the preparation archive download verifies the sealed bytes and drops credentials on the approved redirect", async () => {
  const bytes = Buffer.from("sealed preparation archive fixture");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const reference = { id: 23, sha256: digest };
  const run = { id: 123, head_sha: revision };
  const record = { id: reference.id, name: "clarity-staging-preparation", expired: false,
    expires_at: new Date(Date.now() + 60_000).toISOString(), size_in_bytes: bytes.length, digest: "sha256:" + digest,
    workflow_run: { id: run.id, head_sha: revision, head_branch: "main" } };
  let artifactBytes = bytes;
  const requests = [];
  async function request(input, options) {
    const url = new URL(input);
    requests.push(url.hostname);
    if (url.pathname.endsWith("/zip")) {
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: "https://artifact.example.net/sealed" } });
    }
    if (url.hostname === "artifact.example.net") {
      assert.equal(options.headers, undefined);
      return new Response(artifactBytes, { headers: { "content-length": String(bytes.length) } });
    }
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    return Response.json({ total_count: 1, artifacts: [record] });
  }
  await verifyClarityPreparationArchive("synthetic", run, reference, request);
  assert.deepEqual(requests, ["api.github.com", "api.github.com", "artifact.example.net"]);
  artifactBytes = Buffer.alloc(bytes.length);
  await assert.rejects(verifyClarityPreparationArchive("synthetic", run, reference, request),
    { code: "CLARITY_STAGING_RECONCILIATION_INVALID" });
});

function deployEvent(versionId, overrides = {}) {
  return JSON.stringify({ type: "deploy", version: 1, worker_name: "integration-test-deploy", version_id: versionId,
    wrangler_environment: "staging", ...overrides }) + "\n";
}

test("deployment recording uses the machine-reported version and retries only the unchanged parked pair", async () => {
  const current = { name: "integration-test-deploy", deploymentId: "33333333-3333-4333-8333-333333333333",
    versionId: "44444444-4444-4444-8444-444444444444" };
  const seen = [];
  const deployments = [];
  let route = { enabled: false, previews_enabled: false };
  const worker = createClarityStagingWorker({
    origin, revision, predecessorHead: predecessor.head_sha, accountId: "1".repeat(32), deploymentToken: "synthetic",
    controlPlaneFetch: async (url, { method = "GET" }) => {
      assert.equal(method, "GET");
      const path = new URL(url).pathname;
      seen.push(path);
      const active = path.endsWith("/deployments") ? deployments.shift() ?? current : current;
      const result = path.endsWith("/deployments") ? { deployments: [{
        id: active.deploymentId, created_on: "2026-12-11T16:30:00Z",
        versions: [{ version_id: active.versionId, percentage: 100 }],
      }] } : path.endsWith("/workers/subdomain") ? { subdomain: "sample-stage" }
        : path.endsWith("/subdomain") ? route : [];
      return Response.json({ success: true, result });
    },
  });
  const deployOutput = deployEvent(current.versionId);
  const obsolete = { ...parked, headSha: "e54ab959bfa9397e1ae18ad1839b1abcdd6800cd" };
  await assert.rejects(worker.record(obsolete, deployOutput), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
  await assert.rejects(worker.verifyClosed(obsolete), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
  assert.deepEqual(seen, []);
  assert.deepEqual(await worker.record(parked, deployOutput), { ...parked, headSha: revision, worker: current });
  const deploymentReads = () => seen.filter(path => path.endsWith("/deployments")).length;
  const settledReads = deploymentReads();
  assert.ok(settledReads > 0);

  seen.length = 0;
  deployments.push(parked.worker, parked.worker, current);
  assert.deepEqual((await worker.record(parked, deployOutput)).worker, current);
  assert.equal(deploymentReads(), settledReads + 2);

  seen.length = 0;
  deployments.push({ ...parked.worker, deploymentId: "55555555-5555-4555-8555-555555555555" });
  await assert.rejects(worker.record(parked, deployOutput), { code: "CLARITY_STAGING_DEPLOYMENT_BINDING_INVALID" });
  assert.equal(deploymentReads(), 1);

  seen.length = 0;
  const competingRollout = { ...current, deploymentId: "66666666-6666-4666-8666-666666666666" };
  deployments.push(current, competingRollout, competingRollout);
  await assert.rejects(worker.record(parked, deployOutput), { code: "CLARITY_STAGING_PARKED_READBACK_INVALID" });
  assert.equal(deploymentReads(), 3);

  route = { enabled: false, previews_enabled: true };
  await assert.rejects(worker.record(parked, deployOutput), { code: "CLARITY_STAGING_PARKED_READBACK_INVALID" });
  seen.length = 0;
  for (const output of ["", deployOutput + deployOutput, deployEvent(current.versionId, { wrangler_environment: "production" })]) {
    await assert.rejects(worker.record(parked, output), { code: "CLARITY_STAGING_DEPLOYMENT_VERSION_OUTPUT_INVALID" });
  }
  assert.deepEqual(seen, []);
});

function currentQualification(run) {
  const job = (name, number, status, steps) => ({
    name, id: 6200 + number, run_id: run.id, head_sha: run.head_sha, run_attempt: 1, status,
    conclusion: status === "completed" ? "success" : null, steps: steps.map(name => ({
      name, status: "completed", conclusion: "success",
    })),
  });
  const required = ["Verify approved revision", "Install builder dependencies", "Build builder", "Test compiled CLI scope"];
  const proof = ["Record compiled Clarity qualification proof", "Upload compiled Clarity qualification proof"];
  const jobs = ["contracts", "analytics-public-profiles", "analytics-app-and-install-order"].map((group, index) =>
    job("Compiled CLI (" + group + ")", index, "completed", [
      ...required, ...(group === "contracts" ? ["Check generated certification fixture"] : []), ...proof,
    ]));
  jobs.push(job("verify-and-deploy", jobs.length, "in_progress", []));
  return { total_count: jobs.length, jobs };
}

async function replacementCommands(t) {
  const runner = await mkdtemp(join(tmpdir(), "clarity-parked-replacement-"));
  t.after(() => rm(runner, { recursive: true, force: true }));
  const directory = join(runner, "clarity-staging");
  await mkdir(directory, { mode: 0o700 });
  const preload = join(runner, "synthetic-transports.mjs");
  const routeFile = join(runner, "route.json");
  const trace = join(runner, "requests.jsonl");
  const scopeSha256 = "d".repeat(64);
  const current = { ...predecessor, id: 7632, head_sha: revision, conclusion: null, status: "in_progress",
    display_title: "Clarity staging " + scopeSha256 };
  const replacement = { ...parked, headSha: revision, worker: {
    ...parked.worker, deploymentId: "33333333-3333-4333-8333-333333333333",
    versionId: "44444444-4444-4444-8444-444444444444",
  } };
  const account = "1".repeat(32);
  const workers = "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers";
  const endpoint = workers + "/scripts/integration-test-deploy";
  const route = endpoint + "/subdomain";
  const health = origin + "/api/health";
  const github = "https://api.github.com/repos/" + repository;
  const workflow = github + "/actions/workflows/clarity-certification.yml";
  const query = "/runs?event=workflow_dispatch&head_sha=" + revision + "&per_page=100";
  const main = github + "/git/ref/heads/main";
  const api = result => ({ success: true, result });
  const responses = {
    [github + "/actions/runs/" + current.id]: current,
    [workflow]: { id: current.workflow_id, path: current.path, state: "active" },
    [main]: { ref: "refs/heads/main", object: { type: "commit", sha: predecessor.head_sha } },
    [github + "/actions/runs/" + current.id + "/approvals"]: [review],
    [github + "/actions/runs/" + current.id + "/attempts/1/jobs?per_page=100"]: currentQualification(current),
    [github + "/actions/workflows/web3forms-certification.yml" + query]: { total_count: 0, workflow_runs: [] },
    [workflow + query]: { total_count: 1, workflow_runs: [current] },
    [github + "/actions/workflows/clarity-staging-preflight-diagnostic.yml" + query]: { total_count: 0, workflow_runs: [] },
    [workers + "/subdomain"]: api({ subdomain: "sample-stage" }),
    [endpoint]: api({}),
    [endpoint + "/deployments"]: api({ deployments: [{ id: replacement.worker.deploymentId,
      created_on: "2026-12-16T15:10:00Z", versions: [{ version_id: replacement.worker.versionId, percentage: 100 }] }] }),
    [endpoint + "/secrets"]: api([]),
  };
  const write = (file, value) => writeFile(join(directory, file), JSON.stringify(value), { mode: 0o600 });
  const read = async file => JSON.parse(await readFile(join(directory, file), "utf8"));
  const setRoute = value => writeFile(routeFile, JSON.stringify(value), { mode: 0o600 });
  await write("worker-identity.json", replacement);
  await setRoute({ enabled: false, previews_enabled: false });
  await writeFile(preload, [
    'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
    "const { responses, trace, route, routeFile, health, anonymousStatus, loseOpenResponse } = JSON.parse(process.env.SYNTHETIC_TRANSPORTS);",
    'globalThis.fetch = async (target, { method = "GET", body } = {}) => {',
    "  const url = String(target);",
    '  const change = method === "POST" ? JSON.parse(body) : undefined;',
    '  appendFileSync(trace, JSON.stringify({ method, url, change }) + "\\n");',
    '  if (url === route && method === "POST") {',
    "    writeFileSync(routeFile, JSON.stringify(change));",
    '    if (change.enabled && loseOpenResponse) throw new Error("synthetic lost response");',
    "    return Response.json({ success: true, result: {} });",
    "  }",
    '  if (method !== "GET") throw new Error("unexpected synthetic request");',
    "  if (url === route) return Response.json({ success: true, result: JSON.parse(readFileSync(routeFile, \"utf8\")) });",
    "  if (url === health) return new Response(null, { status: anonymousStatus });",
    '  if (!Object.hasOwn(responses, url)) throw new Error("unexpected synthetic target");',
    "  return Response.json(responses[url]);",
    "};",
  ].join("\n"), { mode: 0o600 });

  async function run(command, { outcome = "", mainHead = predecessor.head_sha, anonymousStatus = 403,
    loseOpenResponse = false, overrides = {}, env = {} } = {}) {
    const answers = { ...responses, [main]: { ...responses[main], object: { type: "commit", sha: mainHead } }, ...overrides };
    const argv = ["--import", preload, "scripts/clarity-staging.mjs", command];
    await writeFile(trace, "", { mode: 0o600 });
    const { error, signal, status, stdout, stderr } = spawnSync(process.execPath, argv, {
      encoding: "utf8", timeout: 5_000,
      env: { RUNNER_TEMP: runner, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: String(current.id),
        GITHUB_SHA: revision, EXPECTED_REVISION: revision, SCOPE_SHA256: scopeSha256,
        PREDECESSOR_EVIDENCE: predecessorEvidence, ALLOW_SAME_REVISION: "false", DEPLOY_URL: origin,
        GITHUB_TOKEN: "synthetic-github-token", CLOUDFLARE_ACCOUNT_ID: account,
        CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-cloudflare-token", CLARITY_ROUTE_OPEN_OUTCOME: outcome,
        SYNTHETIC_TRANSPORTS: JSON.stringify({ responses: answers, trace, route, routeFile, health, anonymousStatus,
          loseOpenResponse }), ...env },
    });
    assert.ifError(error);
    assert.equal(signal, null);
    const requests = (await readFile(trace, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    return { command, status, stdout, stderr, requests };
  }
  return { run, read, write, setRoute, current, replacement, scopeSha256, account, workers, endpoint, route, health, main, api,
    directory, github, responses };
}

async function replacementArchive(directory, run, id, name, member) {
  const zip = join(directory, name + ".zip");
  const packed = spawnSync("zip", ["-q", zip, member], { cwd: directory, encoding: "utf8" });
  assert.ifError(packed.error);
  assert.equal(packed.status, 0, packed.stderr);
  const bytes = await readFile(zip);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, reference: { id, sha256 }, artifact: { id, name, digest: "sha256:" + sha256,
    size_in_bytes: bytes.length, expired: false, expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    workflow_run: { id: run.id, head_sha: run.head_sha, head_branch: "main" } } };
}

async function verifyReplacementArchives(t, fixture) {
  const run = { ...fixture.current, status: "completed", conclusion: "failure" };
  const jobId = 81203;
  const parked = await replacementArchive(fixture.directory, run, 81201, "clarity-staging-parked-worker-identity",
    "worker-identity.json");
  const closure = await replacementArchive(fixture.directory, run, 81202, "clarity-staging-closure", "closure-receipt.json");
  const nextRevision = "8".repeat(40);
  const actions = fixture.github + "/actions/";
  const runUrl = actions + "runs/" + run.id;
  const archives = [parked, closure];
  const responses = {
    ...fixture.responses, [fixture.route]: fixture.api({ enabled: false, previews_enabled: false }),
    [runUrl]: run, [runUrl + "/approvals"]: [review],
    [runUrl + "/attempts/1/jobs?per_page=100"]: { total_count: 1, jobs: [{
      id: jobId, name: "verify-and-deploy", run_id: run.id, run_attempt: 1, head_sha: revision, status: "completed",
      conclusion: "failure", steps: parkedRefusalSteps(),
    }] },
  };
  const downloads = new Map();
  for (const archive of archives) {
    responses[runUrl + "/artifacts?name=" + archive.artifact.name + "&per_page=100"] =
      { total_count: 1, artifacts: [archive.artifact] };
    downloads.set(actions + "artifacts/" + archive.artifact.id + "/zip", archive.bytes);
  }
  const reads = [];
  t.mock.method(globalThis, "fetch", async (target, { method = "GET" } = {}) => {
    const url = String(target);
    reads.push([method, url]);
    assert.equal(method, "GET");
    if (downloads.has(url)) {
      const bytes = downloads.get(url);
      return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
    }
    if (url === fixture.health) return new Response(null, { status: 403 });
    assert.ok(Object.hasOwn(responses, url), url);
    return Response.json(responses[url]);
  });
  const evidence = { ...readGitHubEvidence("synthetic-github-token", fixture.directory),
    requireAncestor(head) { assert.equal(head, revision); return true; } };
  const worker = createClarityStagingWorker({ origin, revision: nextRevision, predecessorHead: revision,
    accountId: fixture.account, deploymentToken: "synthetic-cloudflare-token" });
  const args = { ...context, revision: nextRevision, predecessorEvidence: JSON.stringify({
    runId: run.id, headSha: revision, jobId, parkedArtifact: parked.reference, closureArtifact: closure.reference,
  }) };
  assert.deepEqual(await worker.admit(args, evidence), fixture.replacement);
  assert.deepEqual(reads.filter(([, url]) => url.endsWith("/zip")).map(([, url]) => url), [...downloads.keys()]);
  const lastDownload = reads.findLastIndex(([, url]) => downloads.has(url));
  assert.deepEqual(reads.slice(lastDownload + 1).map(([, url]) => url), [
    fixture.workers + "/subdomain", fixture.endpoint, fixture.endpoint + "/deployments", fixture.route,
    fixture.endpoint + "/secrets", fixture.health,
  ]);

  const changed = Buffer.from(closure.bytes);
  changed[0] ^= 1;
  downloads.set(actions + "artifacts/" + closure.artifact.id + "/zip", changed);
  reads.length = 0;
  await assert.rejects(worker.admit(args, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  assert.ok(reads.some(([, url]) => url === actions + "artifacts/" + closure.artifact.id + "/zip"));
  assert.ok(reads.every(([, url]) => url.startsWith(fixture.github)));
}

test("final Clarity admission refusal closes the parked replacement without route mutation", async t => {
  const fixture = await replacementCommands(t);
  const opened = await fixture.run("open");
  const closed = await fixture.run("close", { outcome: "failure" });
  const checked = await fixture.run("closed-access");
  const results = [opened, closed, checked];
  t.diagnostic(JSON.stringify(results));
  assert.deepEqual(results.map(({ status, stdout, stderr }) => ({ status, stdout, stderr })), [
    { status: 1, stdout: "", stderr: "CLARITY_STAGING_DISPATCH_INVALID\n" },
    { status: 0, stdout: "", stderr: "" },
    { status: 0, stdout: "", stderr: "" },
  ]);
  assert.ok(opened.requests.every(({ method, url }) => method === "GET" && url.startsWith("https://api.github.com/")));
  assert.equal(opened.requests.filter(({ url }) => url === fixture.main).length, 1);
  const gets = urls => urls.map(url => ({ method: "GET", url }));
  assert.deepEqual(closed.requests, gets([
    fixture.workers + "/subdomain", fixture.endpoint, fixture.endpoint + "/deployments", fixture.route, fixture.endpoint + "/secrets",
  ]));
  assert.deepEqual(checked.requests, gets([fixture.health]));
  const openingDisposition = { runId: fixture.current.id, scopeSha256: fixture.scopeSha256, revision,
    outcome: "refused-before-opening" };
  assert.deepEqual(await fixture.read("opening.json"), { ...openingDisposition, deployment: fixture.replacement });
  assert.deepEqual(await fixture.read("closed-worker.json"), { ...fixture.replacement, openingDisposition });
  const closureReceipt = await fixture.read("closure-receipt.json");
  assert.deepEqual(closureReceipt, { ...fixture.replacement, openingDisposition,
    workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus: 403 });
  await verifyReplacementArchives(t, fixture);
});

test("parked Clarity closure refuses missing, contradictory or unsafe evidence", async t => {
  const fixture = await replacementCommands(t);
  const assertRefused = (result, reason) => {
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "CLARITY_STAGING_" + reason + "\n");
    assert.ok(result.requests.every(({ method }) => method === "GET"));
  };
  const missing = await fixture.run("close", { outcome: "failure" });
  assertRefused(missing, "OPERATION_FAILED");
  assert.deepEqual(missing.requests, []);
  await fixture.write("worker-identity.json", { ...fixture.replacement, headSha: predecessor.head_sha });
  const invalid = await fixture.run("open");
  assertRefused(invalid, "WORKER_INVALID");
  assert.deepEqual(invalid.requests, []);
  await assert.rejects(fixture.read("opening.json"), { code: "ENOENT" });
  await fixture.write("worker-identity.json", fixture.replacement);
  assertRefused(await fixture.run("open", { env: { GITHUB_TOKEN: "" } }), "PREDECESSOR_INVALID");
  await assert.rejects(fixture.read("opening.json"), { code: "ENOENT" });
  assertRefused(await fixture.run("open"), "DISPATCH_INVALID");
  const opening = await fixture.read("opening.json");
  const replay = await fixture.run("open", { mainHead: revision });
  assertRefused(replay, "OPERATION_FAILED");
  assert.ok(replay.requests.every(({ url }) => url.startsWith(fixture.github)));
  assert.deepEqual(await fixture.read("opening.json"), opening);
  for (const value of [
    { ...opening, runId: opening.runId + 1 },
    { ...opening, scopeSha256: "e".repeat(64) },
    { ...opening, revision: predecessor.head_sha },
    { ...opening, deployment: parked },
    { ...opening, outcome: "uncertain" },
  ]) {
    await fixture.write("opening.json", value);
    const refused = await fixture.run("close", { outcome: "failure" });
    assertRefused(refused, "EVIDENCE_INVALID");
    assert.deepEqual(refused.requests, []);
  }
  await fixture.write("opening.json", opening);
  for (const outcome of ["success", "cancelled"]) {
    const refused = await fixture.run("close", { outcome });
    assertRefused(refused, "EVIDENCE_INVALID");
    assert.deepEqual(refused.requests, []);
  }
  for (const route of [{ enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: true }]) {
    await fixture.setRoute(route);
    assertRefused(await fixture.run("close", { outcome: "failure" }), "WORKER_INVALID");
  }
  await fixture.setRoute({ enabled: false, previews_enabled: false });
  for (const overrides of [
    { [fixture.endpoint + "/secrets"]: fixture.api([{ name: "SYNTHETIC_SECRET", type: "secret_text" }]) },
    { [fixture.endpoint + "/deployments"]: fixture.api({ deployments: [{
      id: parked.worker.deploymentId, created_on: "2026-12-16T15:10:00Z",
      versions: [{ version_id: parked.worker.versionId, percentage: 100 }],
    }] }) },
  ]) {
    assertRefused(await fixture.run("close", { outcome: "failure", overrides }), "WORKER_INVALID");
  }
  await assert.rejects(fixture.read("closed-worker.json"), { code: "ENOENT" });
  assert.equal((await fixture.run("close", { outcome: "failure" })).status, 0);
  const closed = await fixture.read("closed-worker.json");
  await fixture.write("closed-worker.json", { ...closed, openingDisposition: { ...closed.openingDisposition, scopeSha256: "e".repeat(64) } });
  const wrongScope = await fixture.run("closed-access");
  assertRefused(wrongScope, "EVIDENCE_INVALID");
  assert.deepEqual(wrongScope.requests, []);
  await fixture.write("closed-worker.json", closed);
  assertRefused(await fixture.run("closed-access", { anonymousStatus: 200 }), "ANONYMOUS_ALLOWED");
  await assert.rejects(fixture.read("closure-receipt.json"), { code: "ENOENT" });
});

test("attempted Clarity openings retain containment and require confirmed execution for closure credit", async t => {
  for (const outcome of ["success", "failure", "cancelled"]) {
    await t.test(outcome, async t => {
      const fixture = await replacementCommands(t);
      const confirmed = outcome === "success";
      const opened = await fixture.run("open", { mainHead: revision, loseOpenResponse: !confirmed });
      assert.equal(opened.status, confirmed ? 0 : 1, opened.stderr);
      assert.equal((await fixture.read("opening.json")).outcome, "attempted");
      const routeChange = enabled => ({ method: "POST", url: fixture.route, change: { enabled, previews_enabled: false } });
      assert.deepEqual(opened.requests.filter(({ method }) => method !== "GET"), [routeChange(true)]);
      const closed = await fixture.run("close", { outcome });
      assert.deepEqual(closed.requests.filter(({ method }) => method !== "GET"), [routeChange(false)]);
      if (confirmed) {
        assert.equal(closed.status, 0, closed.stderr);
        assert.equal((await fixture.run("closed-access")).status, 0);
        assert.deepEqual(await fixture.read("closure-receipt.json"), { ...fixture.replacement,
          workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus: 403 });
      } else {
        assert.equal(closed.status, 1);
        assert.equal(closed.stderr, "CLARITY_STAGING_OPEN_UNCONFIRMED\n");
        assert.deepEqual(closed.requests.at(-1), { method: "GET", url: fixture.health });
        await assert.rejects(fixture.read("closed-worker.json"), { code: "ENOENT" });
        await assert.rejects(fixture.read("closure-receipt.json"), { code: "ENOENT" });
      }
    });
  }
});

test("Clarity predecessor refuses a disagreement between archived disposition and ordered job outcomes", async () => {
  const scopeSha256 = "e".repeat(64);
  const run = { ...predecessor, display_title: "Clarity staging " + scopeSha256 };
  const openingDisposition = { runId: run.id, scopeSha256, revision: run.head_sha, outcome: "refused-before-opening" };
  const input = (record, steps, prior = run) => evidenceFixture({
    run: prior, closed: { ...closure, openingDisposition: record },
    changeJobs(result) {
      result.jobs[0].steps = steps;
      return result;
    },
  });
  const exact = parkedRefusalSteps();
  for (const [record, steps] of [
    [undefined, exact],
    [{ ...openingDisposition, runId: run.id + 1 }, exact],
    [{ ...openingDisposition, scopeSha256: "f".repeat(64) }, exact],
    [{ ...openingDisposition, revision }, exact],
    [{ ...openingDisposition, outcome: "attempted" }, exact],
    [{ ...openingDisposition, extra: true }, exact],
    [openingDisposition, [exact[0], ...protectedSteps]],
  ]) {
    const evidence = input(record, steps);
    await assert.rejects(readClarityStagingPredecessor(context, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.equal(evidence.downloads.length, 2);
  }
  const opening = exact.find(step => step.name === "Open protected Worker route");
  for (const [steps, prior] of [
    [exact.slice(1), run],
    [[...exact, { ...opening }], run],
    [exact.map(step => step === opening ? { ...step, number: 25 } : step), run],
    [exact.map(step => step === opening ? { ...step, conclusion: "cancelled" } : step), run],
    [exact.map(step => step.name === "Verify protected readiness" ? { ...step, conclusion: "success" } : step), run],
    [exact.map(step => step.name === "Report protected traffic checkpoint" ? { ...step, conclusion: "success" } : step), run],
    [exact, { ...run, display_title: "old title" }],
  ]) {
    const evidence = input(openingDisposition, steps, prior);
    await assert.rejects(readClarityStagingPredecessor(context, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
});

const safeReceipt = {
  mode: "live",
  freshDenial: { attempts: 0, cookieCount: 0, preference: "absent" },
  persistedDenial: { attempts: 0, cookieCount: 0, preference: "denied" },
  grant: {
    preference: "granted", adStorageDenied: true,
    tagStatus: 200, sdkStatus: 200, collectionStatus: 204,
    cookies: [{ name: "_clck", scope: "account-site", path: "/" }],
  },
  withdrawal: { attempts: 0, cookieCount: 0, preference: "denied", blockedBeforeReload: 0 },
};

test("accepts only a redacted bounded consent and transport receipt for its exact mode", () => {
  assert.deepEqual(readClarityBrowserReceipt(safeReceipt, "live"), safeReceipt);
  assert.throws(() => readClarityBrowserReceipt(safeReceipt, "controlled"), { code: "CLARITY_STAGING_BROWSER_INVALID" });
  const failures = [
    { freshDenial: { ...safeReceipt.freshDenial, attempts: 1 } },
    { persistedDenial: { ...safeReceipt.persistedDenial, cookieCount: 1 } },
    { grant: { ...safeReceipt.grant, adStorageDenied: false } },
    { grant: { ...safeReceipt.grant, tagStatus: 101 } },
    { grant: { ...safeReceipt.grant, sdkStatus: undefined } },
    { grant: { ...safeReceipt.grant, sdkStatus: 302 } },
    { grant: { ...safeReceipt.grant, collectionStatus: 101 } },
    { grant: { ...safeReceipt.grant, collectionStatus: 302 } },
    { grant: { ...safeReceipt.grant, cookies: [] } },
    { grant: { ...safeReceipt.grant, cookies: [{ ...safeReceipt.grant.cookies[0], value: "private" }] } },
    { withdrawal: { ...safeReceipt.withdrawal, preference: "granted" } },
    { withdrawal: { ...safeReceipt.withdrawal, attempts: 1 } },
    { providerResponseBody: "private" },
  ];
  for (const change of failures) {
    assert.throws(() => readClarityBrowserReceipt({ ...safeReceipt, ...change }, "live"), { code: "CLARITY_STAGING_BROWSER_INVALID" });
  }
});

test("controlled preview proves cleanup of both host and account-site cookie scopes", () => {
  const controlled = {
    ...safeReceipt, mode: "controlled",
    grant: { preference: "granted", adStorageDenied: true, tagStatus: 200, collectionStatus: 204, cookies: [
      { name: "_clck", scope: "exact-host", path: "/" },
      { name: "_clsk", scope: "account-site", path: "/" },
    ] },
  };
  assert.deepEqual(readClarityBrowserReceipt(controlled, "controlled"), controlled);
  assert.throws(() => readClarityBrowserReceipt({ ...controlled, grant: safeReceipt.grant }, "controlled"),
    { code: "CLARITY_STAGING_BROWSER_INVALID" });
});

test("failed live runs retain only bounded provider lane dispositions and refusal counts", () => {
  const checkpoint = {
    mode: "live",
    lanes: { tag: 200, sdk: 200, collection: "unconfirmed" },
    refusals: { applicationMethod: 1, applicationDiagnostic: 7, unsupportedRoute: 1, consentOrWindow: 0, budget: 0, providerTransport: 1 },
  };
  assert.deepEqual(readClarityTrafficCheckpoint(checkpoint), checkpoint);
  assert.deepEqual(readClarityTrafficCheckpoint({ ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 307 } }).lanes,
    { tag: 200, sdk: 200, collection: 307 });
  for (const changes of [
    { mode: "controlled" },
    { lanes: { ...checkpoint.lanes, body: "private" } },
    { lanes: { tag: "not-attempted", sdk: 200, collection: "not-attempted" } },
    { lanes: { tag: 200, sdk: 404, collection: 200 } },
    { lanes: { tag: 200, collection: "not-attempted" } },
    { lanes: { ...checkpoint.lanes, collection: 700 } },
    { refusals: { ...checkpoint.refusals, unsupportedRoute: 17 } },
    { headers: { cookie: "private" } },
    { providerUrl: "https://private.example.invalid/" },
  ]) {
    assert.throws(() => readClarityTrafficCheckpoint({ ...checkpoint, ...changes }), { code: "CLARITY_STAGING_CHECKPOINT_INVALID" });
  }
});

test("reports the exact bounded script response stage without admitting a private or impossible failure", () => {
  const failedTag = {
    mode: "live",
    lanes: { tag: 200, sdk: "not-attempted", collection: "not-attempted" },
    refusals: { applicationMethod: 0, applicationDiagnostic: 6, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 1 },
  };
  for (const stage of ["headers", "body", "destinations", "consent", "delivery"]) {
    const value = { ...failedTag, scriptFailure: { lane: "tag", stage } };
    assert.deepEqual(readClarityTrafficCheckpoint(value), value);
  }
  const failedSdk = { ...failedTag, lanes: { ...failedTag.lanes, sdk: 200 }, scriptFailure: { lane: "sdk", stage: "delivery" } };
  assert.deepEqual(readClarityTrafficCheckpoint(failedSdk), failedSdk);
  for (const value of [
    { ...failedTag, scriptFailure: { lane: "tag", stage: "body", body: "private" } },
    { ...failedTag, scriptFailure: { lane: "tag", stage: "https://private.example.invalid/" } },
    { ...failedTag, scriptFailure: { lane: "collection", stage: "delivery" } },
    { ...failedTag, scriptFailure: { lane: "sdk", stage: "delivery" } },
    { ...failedTag, scriptFailure: { lane: "tag", stage: "body" }, lanes: { ...failedTag.lanes, tag: "unconfirmed" } },
    { ...failedSdk, scriptFailure: { lane: "sdk", stage: "destinations" } },
    { ...failedSdk, scriptFailure: { lane: "tag", stage: "body" } },
    { ...failedSdk, lanes: { ...failedSdk.lanes, collection: 204 } },
    { ...failedSdk, refusals: { ...failedSdk.refusals, providerTransport: 0 } },
  ]) {
    assert.throws(() => readClarityTrafficCheckpoint(value), { code: "CLARITY_STAGING_CHECKPOINT_INVALID" });
  }
});

test("the checkpoint command emits closed-schema failure evidence without exposing raw input", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "clarity-traffic-checkpoint-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "clarity-staging");
  await mkdir(directory, { mode: 0o700 });
  const file = join(directory, "browser-result.json.checkpoint");
  const checkpoint = {
    mode: "live", lanes: { tag: 200, sdk: 200, collection: "unconfirmed" },
    refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 1 },
  };
  const runCommand = () => spawnSync(process.execPath, ["scripts/clarity-staging.mjs", "browser-checkpoint"], {
    encoding: "utf8",
    env: { RUNNER_TEMP: root, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "991", GITHUB_SHA: revision,
      SCOPE_SHA256: "d".repeat(64), PREDECESSOR_EVIDENCE: predecessorEvidence, ALLOW_SAME_REVISION: "false",
      EXPECTED_REVISION: revision, DEPLOY_URL: origin },
  });
  const tagUpgrade = { ...checkpoint, lanes: { tag: 101, sdk: "not-attempted", collection: "not-attempted" } };
  const failedTagResponse = {
    ...checkpoint, lanes: { tag: 200, sdk: "not-attempted", collection: "not-attempted" },
    scriptFailure: { lane: "tag", stage: "destinations" },
  };
  const tagDestinations = {
    matchesApprovedDestinations: false, approvedSdkPresent: true, approvedCollectorPresent: false,
    destinationCount: 3, sdkVersions: ["0.8.78"], collectorHosts: ["k.clarity.ms"],
  };
  const reportedTagFailure = {
    ...failedTagResponse, scriptFailure: { ...failedTagResponse.scriptFailure, tagDestinations },
  };
  const beforeTag = {
    ...checkpoint, lanes: { ...failedTagResponse.lanes, tag: "not-attempted" },
    refusals: { ...checkpoint.refusals, providerTransport: 0 },
  };
  const preProviderSteps = [
    "browser-setup", "navigation", "origin", "document-status", "consent-controls",
    "fresh-denial", "persisted-denial", "persisted-denial-click", "persisted-denial-reload",
    "persisted-denial-observation", "persisted-denial-controls", "persisted-denial-assertions",
    "grant-interaction", "awaiting-tag",
  ];
  const persistedDenialReload = { status: 403, matchesSiteOrigin: true, preference: "absent" };
  const reloaded = { ...beforeTag, preProviderStep: "persisted-denial-controls", persistedDenialReload };
  const initialControls = {
    ...beforeTag, preProviderStep: "consent-controls",
    initialDocument: { status: 200, matchesSiteOrigin: true, declineControl: "absent" },
  };
  const browser = {
    matchesLocalePath: true, hasMainLandmark: true, successfulScriptResponses: 16,
    rejectedScriptResponses: 2, failedScriptRequests: 1, uncaughtPageError: true,
  };
  const initialBrowserFailure = {
    ...initialControls, initialDocument: { ...initialControls.initialDocument, browser },
  };
  const initialStatus = {
    ...beforeTag, preProviderStep: "document-status",
    initialDocument: { status: 403, matchesSiteOrigin: true, declineControl: "not-checked" },
  };
  const admitted = [
    checkpoint, tagUpgrade, { ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 101 } },
    failedTagResponse, reportedTagFailure, beforeTag,
    ...preProviderSteps.map(preProviderStep => ({ ...beforeTag, preProviderStep })),
    initialControls, initialStatus, initialBrowserFailure,
    { ...initialControls, initialDocument: { ...initialControls.initialDocument, declineControl: "hidden" } },
    { ...initialStatus, initialDocument: { ...initialStatus.initialDocument, status: null } },
    { ...initialStatus, preProviderStep: "origin",
      initialDocument: { ...initialStatus.initialDocument, matchesSiteOrigin: false } },
    reloaded,
    { ...reloaded, preProviderStep: "persisted-denial-observation",
      persistedDenialReload: { status: null, matchesSiteOrigin: true, preference: null } },
    { ...reloaded, preProviderStep: "persisted-denial-assertions",
      persistedDenialReload: { status: 200, matchesSiteOrigin: true, preference: "invalid" } },
    { ...reloaded, persistedDenialReload: { status: 404, matchesSiteOrigin: false, preference: null } },
  ];
  const rejected = [
    { ...beforeTag, preProviderStep: "https://private.example.invalid/" },
    { ...beforeTag, preProviderStep: { name: "navigation", error: "private" } },
    { ...beforeTag, preProviderStep: null },
    { ...beforeTag, preProviderStep: "awaiting-tag", lanes: { ...beforeTag.lanes, tag: "unconfirmed" } },
    { ...reportedTagFailure, preProviderStep: "awaiting-tag" },
    { ...initialControls, preProviderStep: "fresh-denial" },
    { ...initialControls, lanes: { ...initialControls.lanes, tag: "unconfirmed" } },
    { ...initialControls, persistedDenialReload },
    { ...initialControls, initialDocument: null },
    { ...initialControls, initialDocument: { ...initialControls.initialDocument, url: "https://private.example.invalid/" } },
    { ...initialControls, initialDocument: { ...initialControls.initialDocument, matchesSiteOrigin: false } },
    { ...initialControls, initialDocument: { ...initialControls.initialDocument, status: 403 } },
    { ...initialControls, initialDocument: { ...initialControls.initialDocument, declineControl: "private" } },
    { ...initialBrowserFailure, initialDocument: { ...initialBrowserFailure.initialDocument, declineControl: "hidden" } },
    { ...initialStatus, initialDocument: { ...initialStatus.initialDocument, browser } },
    { ...initialBrowserFailure, lanes: { ...initialBrowserFailure.lanes, tag: "unconfirmed" } },
    ...[
      { headers: { cookie: "private" } }, { sourceUrl: "https://private.example.invalid/" },
      { successfulScriptResponses: 17 }, { rejectedScriptResponses: -1 }, { failedScriptRequests: 1.5 },
      { matchesLocalePath: "true" }, { uncaughtPageError: null },
    ].map(changes => ({
      ...initialBrowserFailure,
      initialDocument: { ...initialBrowserFailure.initialDocument, browser: { ...browser, ...changes } },
    })),
    { ...initialStatus, initialDocument: { ...initialStatus.initialDocument, status: 600 } },
    { ...initialStatus, initialDocument: { ...initialStatus.initialDocument, matchesSiteOrigin: false } },
    { ...initialStatus, initialDocument: { ...initialStatus.initialDocument, declineControl: "hidden" } },
    { ...reloaded, preProviderStep: "persisted-denial-click" },
    { ...reloaded, preProviderStep: "grant-interaction" },
    { ...reloaded, lanes: { ...reloaded.lanes, tag: "unconfirmed" } },
    { ...reloaded, persistedDenialReload: null },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, url: "https://private.example.invalid/" } },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, preference: "private" } },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, matchesSiteOrigin: false } },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, matchesSiteOrigin: "true" } },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, status: "403" } },
    { ...reloaded, persistedDenialReload: { ...persistedDenialReload, status: 600 } },
    { ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 103 } },
    { ...tagUpgrade, responseBody: "private" },
    { ...failedTagResponse, scriptFailure: { ...failedTagResponse.scriptFailure, url: "https://private.example.invalid/" } },
    { ...tagUpgrade, lanes: { tag: 101, sdk: 101, collection: "not-attempted" } },
    { ...reportedTagFailure, scriptFailure: { ...reportedTagFailure.scriptFailure, stage: "body" } },
    { ...reportedTagFailure, refusals: { ...reportedTagFailure.refusals, providerTransport: 0 } },
    ...[
      { body: "private" },
      { sdkVersions: ["https://scripts.clarity.ms/0.8.78/clarity.js"] },
      { collectorHosts: ["https://k.clarity.ms/collect"] },
      { collectorHosts: ["private.clarity.ms"] },
      { collectorHosts: ["k.clarity.ms", "k.clarity.ms"] },
      { sdkVersions: Array.from({ length: 9 }, (_, i) => `0.8.${78 + i}`) },
      { destinationCount: -1 },
      { destinationCount: 1_048_577 },
      { matchesApprovedDestinations: true },
      { approvedCollectorPresent: "false" },
      { approvedCollectorPresent: true, destinationCount: 2, collectorHosts: ["f.clarity.ms"] },
    ].map(changes => ({
      ...reportedTagFailure,
      scriptFailure: { ...reportedTagFailure.scriptFailure, tagDestinations: { ...tagDestinations, ...changes } },
    })),
  ];
  const output = [];
  for (const value of [...admitted, ...rejected]) {
    await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    const { status, stdout, stderr } = runCommand();
    output.push({ status, stdout, stderr });
  }
  assert.deepEqual(output, [
    ...admitted.map(value => {
      const unconfirmed = Object.values(value.lanes).includes("unconfirmed");
      return { status: unconfirmed ? 1 : 0, stdout: "Clarity traffic checkpoint " + JSON.stringify(value) + "\n",
        stderr: unconfirmed ? "CLARITY_STAGING_CHECKPOINT_UNCONFIRMED\n" : "" };
    }),
    ...rejected.map(() => ({ status: 1, stdout: "", stderr: "CLARITY_STAGING_CHECKPOINT_INVALID\n" })),
  ]);
  await writeFile(file, JSON.stringify(beforeTag));
  await writeFile(file + ".pending", "synthetic private partial data");
  const { status, stdout, stderr } = runCommand();
  assert.equal(status, 1);
  assert.equal(stdout, "Clarity incomplete traffic checkpoint " + JSON.stringify(beforeTag) + "\n");
  assert.equal(stderr, "CLARITY_STAGING_CHECKPOINT_UNCONFIRMED\n");
  await writeFile(file, "unreadable snapshot");
  const invalid = runCommand();
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "CLARITY_STAGING_CHECKPOINT_UNCONFIRMED\n");
});

test("the ready command emits bounded health failure evidence without exposing inputs", async context => {
  const root = await mkdtemp(join(tmpdir(), "clarity-readiness-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "clarity-staging");
  const preload = join(root, "synthetic-health.mjs");
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, "worker-identity.json"), JSON.stringify({ ...parked, headSha: revision }));
  await writeFile(preload, [
    'let attempt = 0;',
    'globalThis.fetch = (url, options) => {',
    '  if (!options.headers["CF-Access-Client-Id"]) return new Response(null, {status: 403});',
    '  if (++attempt === 2) return new Response("private-health-body", {status: 200});',
    '  return new Response("private-auth-body", {status: 403});',
    '};',
  ].join("\n"));

  const result = spawnSync(process.execPath, ["--import", preload, "scripts/clarity-staging.mjs", "ready"], {
    encoding: "utf8", timeout: 12_000,
    env: { RUNNER_TEMP: root, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "991", GITHUB_SHA: revision,
      SCOPE_SHA256: "d".repeat(64), PREDECESSOR_EVIDENCE: predecessorEvidence, ALLOW_SAME_REVISION: "false",
      EXPECTED_REVISION: revision, DEPLOY_URL: origin, CF_ACCESS_CLIENT_ID: "private-client-id",
      CF_ACCESS_CLIENT_SECRET: "private-client-secret" },
  });

  const expectedAttempts = Array.from({ length: 8 }, (_, index) => index === 1
    ? { outcome: "invalid-json", httpStatus: 200 }
    : { outcome: "http-status", httpStatus: 403 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr,
    "Clarity readiness checkpoint " + JSON.stringify({ anonymousStatus: 403, attempts: expectedAttempts }) +
    "\nCLARITY_STAGING_READINESS_UNVERIFIED\n");
  await assert.rejects(readFile(join(directory, "readiness.json")), { code: "ENOENT" });
});

test("admits a second closed Clarity predecessor by ordered roles and pins both archive digests", async () => {
  const next = { ...predecessor, id: 51398970756, head_sha: "86a015b6872785f32c9612fbef9581a55ae16ef8",
    conclusion: "success", created_at: "2026-12-23T16:00:00Z", updated_at: "2026-12-23T18:30:44Z" };
  const descriptor = { runId: next.id, headSha: next.head_sha, jobId: 158836462356,
    parkedArtifact: { id: 17693827356, sha256: "e39a58db7c4107e2fe052ab013993386d25d4159cb75fbb5a136f94a523b5730" },
    closureArtifact: { id: 17692599588, sha256: "350ddeaef5399b8da868e1779d5791375334ad183f6e67da9d8083e017786ff8" } };
  const selected = { ...parked, headSha: next.head_sha };
  const steps = [
    { number: 40, name: "Upload controlled Clarity preparation proof", conclusion: "success", status: "completed" },
    ...protectedSteps.map((step, index) => ({ ...step, number: 41 + index * 2, conclusion: "success" })),
  ];
  const args = { origin, revision, predecessorEvidence: JSON.stringify(descriptor),
    before: Date.parse("2026-12-24T01:00:00Z"), reviewerId: 43, environmentId: 42 };
  const downloads = [];
  const evidence = {
    async readRun(runId) {
      assert.equal(String(runId), String(next.id));
      return next;
    },
    async readWorkflow(name) {
      assert.equal(name, "clarity-certification.yml");
      return { id: next.workflow_id, path: next.path, state: "active" };
    },
    async requireAncestor(head) { return head === next.head_sha; },
    async readApprovals() { return [{ state: "approved", user: { id: 43 },
      environments: [{ name: "integration-test-deploy", id: 42 }] }]; },
    async readAttemptJobs() { return { total_count: 1, jobs: [{ id: descriptor.jobId, name: "verify-and-deploy",
      run_id: next.id, run_attempt: 1, head_sha: next.head_sha, status: "completed", conclusion: "success", steps }] }; },
    async readArtifact(_run, _name, _member, _revisionNamed, id, digest) {
      downloads.push({ id, sha256: digest });
      return id === descriptor.parkedArtifact.id ? selected : { ...closure, ...selected };
    },
  };
  assert.deepEqual(await readClarityStagingPredecessor(args, evidence), selected);
  assert.deepEqual(downloads, [descriptor.parkedArtifact, descriptor.closureArtifact]);
});

test("canonical Clarity predecessors refuse unsafe identifiers, duplicate keys and noncanonical text", () => {
  assert.deepEqual(parseClarityPredecessorEvidence(predecessorEvidence), descriptor);
  const changes = [
    { runId: 0 }, { runId: "49839793013" }, { jobId: Number.MAX_SAFE_INTEGER + 1 },
    { headSha: predecessor.head_sha.toUpperCase() }, { unreviewed: true },
    { parkedArtifact: { ...descriptor.parkedArtifact, sha256: "D".repeat(64) } },
    { parkedArtifact: { ...descriptor.parkedArtifact, id: descriptor.closureArtifact.id } },
  ];
  for (const input of [...changes.map(change => JSON.stringify({ ...descriptor, ...change })),
    " " + predecessorEvidence, JSON.stringify(descriptor, null, 2),
    predecessorEvidence.replace('"jobId":', '"jobId":153591583381,"jobId":'), "x".repeat(513)]) {
    assert.throws(() => parseClarityPredecessorEvidence(input), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  }
});

test("same-revision predecessors require distinct earlier authority, history and native review", async () => {
  const sameHead = { ...context, revision: descriptor.headSha, currentRunId: 7632 };
  const allowed = { ...sameHead, allowSameRevision: true };
  assert.deepEqual(await readClarityStagingPredecessor(allowed, evidenceFixture()), parked);
  for (const attempt of [sameHead, { ...allowed, currentRunId: descriptor.runId },
    { ...allowed, before: Date.parse(predecessor.updated_at) }, { ...allowed, before: NaN },
    { ...allowed, reconciledAt: Date.parse(predecessor.created_at) }, { ...allowed, reviewerId: 44 },
    { ...allowed, environmentId: 44 }]) {
    const evidence = evidenceFixture();
    await assert.rejects(readClarityStagingPredecessor(attempt, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
  const reordered = evidenceFixture({ changeJobs: result => {
    result.jobs[0].steps = result.jobs[0].steps.map(step => step.name === "Verify protected readiness" ? { ...step, number: 29 } : step);
    return result;
  } });
  await assert.rejects(readClarityStagingPredecessor(allowed, reordered), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  assert.deepEqual(reordered.downloads, []);
});

test("the protected runner requires its first current main dispatch and excludes replay across the compatible workflows", async () => {
  const workflow = "clarity-certification.yml";
  const scopeSha256 = "d".repeat(64);
  const currentRunId = 7632;
  const title = "Clarity staging " + scopeSha256;
  const current = { ...predecessor, id: currentRunId, head_sha: revision, conclusion: null,
    created_at: "2026-12-24T00:00:00Z", status: "in_progress", display_title: title };
  const dispatch = { revision, scopeSha256, currentRunId, descriptor };
  const deadline = Date.parse("2026-12-24T00:01:00Z");
  const baseline = {
    async readRun(id) { assert.equal(id, String(currentRunId)); return current; },
    async readWorkflow() { return { id: current.workflow_id, path: current.path, state: "active" }; },
    async readMain() { return { ref: "refs/heads/main", object: { type: "commit", sha: revision } }; },
    async readApprovals() { return [review]; },
    async readAttemptJobs() { return currentQualification(current); },
    async readWorkflowRuns(name) { return name === workflow ?
      { total_count: 1, workflow_runs: [current] } : { total_count: 0, workflow_runs: [] }; },
  };
  assert.equal((await verifyClarityProtectedDispatch(dispatch, workflow, baseline, deadline)).before, Date.parse(current.created_at));
  for (const changes of [
    { async readRun() { return { ...current, run_attempt: 2 }; } },
    { async readRun() { return { ...current, status: "completed" }; } },
    { async readRun() { return { ...current, display_title: "some other effect" }; } },
    { async readMain() { return { ref: "refs/heads/main", object: { type: "commit", sha: predecessor.head_sha } }; } },
    { async readApprovals() { return []; } },
    { async readWorkflowRuns() { return { total_count: 1, workflow_runs: [] }; } },
    { async readWorkflowRuns(name) { return name === workflow ? baseline.readWorkflowRuns(name) :
      { total_count: 1, workflow_runs: [{ id: 7633, display_title: title }] }; } },
  ]) await assert.rejects(verifyClarityProtectedDispatch(dispatch, workflow, { ...baseline, ...changes }, deadline));
  await assert.rejects(verifyClarityProtectedDispatch({ ...dispatch, currentRunId: descriptor.runId }, workflow, baseline, deadline));

  const recovery = { ...dispatch, reconciliation: interruptedRun };
  const otherScope = { ...current, id: currentRunId - 1, display_title: "Clarity staging " + "e".repeat(64) };
  const recoveryHistory = rows => async name => name === workflow
    ? { total_count: rows.length, workflow_runs: rows } : baseline.readWorkflowRuns(name);
  await verifyClarityProtectedDispatch(recovery, workflow, {
    ...baseline, readWorkflowRuns: recoveryHistory([current, otherScope]),
  }, deadline);
  await assert.rejects(verifyClarityProtectedDispatch(recovery, workflow, {
    ...baseline, readWorkflowRuns: recoveryHistory([current, { ...otherScope, display_title: title }]),
  }, deadline), { code: "CLARITY_STAGING_DISPATCH_INVALID" });
});

test("same-revision protected dispatch requires the exact prior certification history", async () => {
  const certification = "clarity-certification.yml";
  const diagnostic = "clarity-staging-preflight-diagnostic.yml";
  const scopeSha256 = "d".repeat(64);
  const title = "Clarity staging " + scopeSha256;
  const prior = { ...predecessor, display_title: "Clarity staging " + "e".repeat(64) };
  const currentRunId = 7632;
  const current = { ...prior, id: currentRunId, path: ".github/workflows/" + diagnostic, workflow_id: 445402331,
    created_at: "2026-12-24T00:00:00Z", status: "in_progress", conclusion: null, display_title: title };
  const dispatch = { ...context, revision: prior.head_sha, currentRunId, scopeSha256, descriptor, allowSameRevision: true };
  const now = Date.parse("2026-12-24T00:01:00Z");
  const fixture = (listed, observed = prior) => {
    const evidence = evidenceFixture({ run: observed });
    const reads = [];
    return {
      ...evidence, reads,
      async readRun(id) {
        reads.push(id);
        return id === String(currentRunId) ? current : evidence.readRun(id);
      },
      async readWorkflow(name) {
        return name === certification ? evidence.readWorkflow() :
          { id: current.workflow_id, path: current.path, state: "active" };
      },
      async readMain() { return { ref: "refs/heads/main", object: { type: "commit", sha: prior.head_sha } }; },
      async readWorkflowRuns(name) {
        const rows = name === certification ? listed : [current];
        return { total_count: rows.length, workflow_runs: rows };
      },
    };
  };

  for (const [label, listed, observed] of [
    ["missing prior row", []],
    ["disagreeing title", [{ ...prior, display_title: "Clarity staging " + "f".repeat(64) }]],
    ["disagreeing conclusion", [{ ...prior, conclusion: "success" }]],
    ["disagreeing status", [{ ...prior, status: "in_progress" }]],
    ["disagreeing attempt", [{ ...prior, run_attempt: 2 }]],
    ["duplicate prior row", [prior, prior]],
    ["current scope reused in the independent read", [prior], { ...prior, display_title: title }],
    ["legacy title on the same head", [{ ...prior, display_title: "Clarity certification" }],
      { ...prior, display_title: "Clarity certification" }],
  ]) {
    const evidence = fixture(listed, observed);
    await assert.rejects(verifyClarityProtectedDispatch(dispatch, diagnostic, evidence, now),
      { code: "CLARITY_STAGING_DISPATCH_INVALID" }, label);
    assert.deepEqual(evidence.downloads, []);
  }
  await assert.rejects(verifyClarityProtectedDispatch({ ...dispatch, allowSameRevision: false },
    diagnostic, fixture([prior]), now), { code: "CLARITY_STAGING_DISPATCH_INVALID" });

  const valid = fixture([prior]);
  const verified = await verifyClarityProtectedDispatch(dispatch, diagnostic, valid, now);
  const job = await valid.readAttemptJobs(prior.id, 1);
  await assert.rejects(readClarityStagingPredecessor(verified, valid), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  assert.deepEqual(valid.downloads, []);
  const recorded = {
    ...valid,
    async readAttemptJobs() {
      return { ...job, jobs: [{ ...job.jobs[0], steps: [
        { name: "Upload controlled Clarity preparation proof", number: 17, status: "completed", conclusion: "success" },
        ...job.jobs[0].steps,
      ] }] };
    },
  };
  assert.deepEqual(await readClarityStagingPredecessor(verified, recorded), parked);
  assert.deepEqual(valid.reads, [String(currentRunId), String(prior.id)]);
});

test("protected Clarity validates a same-revision Web3Forms return against the exact producer history and archives", async () => {
  const clarity = "clarity-certification.yml";
  const web3forms = "web3forms-certification.yml";
  const diagnostic = "clarity-staging-preflight-diagnostic.yml";
  const priorScope = "e".repeat(64);
  const scope = "d".repeat(64);
  const prior = { ...predecessor, id: 93210, workflow_id: predecessor.workflow_id + 2,
    path: ".github/workflows/" + web3forms, head_sha: revision, display_title: "Web3Forms staging " + priorScope };
  const current = { ...prior, id: 93211, workflow_id: predecessor.workflow_id, path: ".github/workflows/" + clarity,
    created_at: "2026-12-24T00:00:00Z", display_title: "Clarity staging " + scope, status: "in_progress", conclusion: null };
  const archived = { runId: prior.id, headSha: revision, jobId: 91005,
    parkedArtifact: { id: 91006, sha256: "1".repeat(64) }, closureArtifact: { id: 91007, sha256: "2".repeat(64) } };
  const dispatch = readClarityDispatchInputs({
    GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: String(current.id), GITHUB_SHA: revision, EXPECTED_REVISION: revision,
    SCOPE_SHA256: scope, ALLOW_SAME_REVISION: "true", PREDECESSOR_WORKFLOW: web3forms,
    PREDECESSOR_EVIDENCE: JSON.stringify(archived),
  });
  const expected = { ...parked, headSha: revision };
  const opening = { runId: prior.id, revision, scopeSha256: priorScope, outcome: "refused-before-opening" };
  const outcomes = [
    { number: 16, name: "Prepare staging artifact", status: "completed", conclusion: "success" },
    { number: 17, name: "Test generated staging site in Workerd", status: "completed", conclusion: "success" },
    ...parkedRefusalSteps().slice(1).filter(step => step.name !== "Report protected traffic checkpoint").map(step =>
      step.name === "Test protected Clarity journey" ? { ...step, name: "Test protected staging site" } : step),
  ];
  let listed = [prior];
  let archivedOpening = opening;
  const downloads = [];
  const evidence = {
    readRun(id) {
      assert.ok([String(current.id), String(prior.id)].includes(id));
      return id === String(current.id) ? current : prior;
    },
    readWorkflow(name) {
      assert.ok([clarity, web3forms].includes(name));
      const run = name === clarity ? current : prior;
      return { id: run.workflow_id, path: run.path, state: "active" };
    },
    readWorkflowRuns(name, head) {
      assert.equal(head, revision);
      assert.ok([clarity, web3forms, diagnostic].includes(name));
      const rows = name === web3forms ? listed : name === clarity ? [current] : [];
      return { total_count: rows.length, workflow_runs: rows };
    },
    readMain: () => ({ ref: "refs/heads/main", object: { type: "commit", sha: revision } }),
    readApprovals: () => [review],
    readAttemptJobs(id, attempt) {
      assert.equal(attempt, 1);
      if (id === current.id) return currentQualification(current);
      assert.equal(id, prior.id);
      return { total_count: 1, jobs: [{ id: archived.jobId, run_id: prior.id, name: "verify-and-deploy",
        status: "completed", conclusion: prior.conclusion, run_attempt: 1, head_sha: revision, steps: outcomes }] };
    },
    readArtifact(run, name, member, byRevision, id, digest) {
      assert.equal(run, prior);
      downloads.push([name, member, byRevision, id, digest]);
      if (name === "web3forms-staging-parked-worker-identity") return expected;
      return { ...closure, ...expected, openingDisposition: archivedOpening };
    },
  };
  const now = Date.parse("2026-12-24T00:01:00Z");
  const endpoint = "/client/v4/accounts/" + "1".repeat(32) + "/workers";
  const script = endpoint + "/scripts/integration-test-deploy";
  const responses = {
    [endpoint + "/subdomain"]: { subdomain: "sample-stage" },
    [script]: {},
    [script + "/deployments"]: { deployments: [{ id: expected.worker.deploymentId,
      created_on: prior.updated_at, versions: [{ version_id: expected.worker.versionId, percentage: 100 }] }] },
    [script + "/subdomain"]: { enabled: false, previews_enabled: false },
    [script + "/secrets"]: [],
  };
  const reads = [];
  const worker = createClarityStagingWorker({
    origin, revision, accountId: "1".repeat(32), deploymentToken: "synthetic",
    controlPlaneFetch: async (url, { method = "GET" }) => {
      const target = new URL(url);
      assert.equal(method, "GET");
      assert.equal(target.origin, "https://api.cloudflare.com");
      assert.ok(Object.hasOwn(responses, target.pathname));
      reads.push(target.pathname);
      return Response.json({ success: true, result: responses[target.pathname] });
    },
    anonymousFetch: async url => {
      assert.equal(String(url), origin + "/api/health");
      reads.push("anonymous");
      return new Response(null, { status: 403 });
    },
  });
  const admitted = await verifyClarityProtectedDispatch(dispatch, clarity, evidence, now);
  assert.deepEqual(await worker.admit(admitted, evidence), expected);
  assert.deepEqual(reads, [...Object.keys(responses), "anonymous"]);
  assert.deepEqual(downloads, [
    ["web3forms-staging-parked-worker-identity", "worker-identity.json", false, archived.parkedArtifact.id, archived.parkedArtifact.sha256],
    ["web3forms-staging-closure", "closure-receipt.json", false, archived.closureArtifact.id, archived.closureArtifact.sha256],
  ]);
  listed = [{ ...prior, display_title: "Web3Forms staging " + "f".repeat(64) }];
  await assert.rejects(verifyClarityProtectedDispatch(dispatch, clarity, evidence, now), { code: "CLARITY_STAGING_DISPATCH_INVALID" });
  assert.equal(downloads.length, 2);
  await assert.rejects(verifyClarityProtectedDispatch(dispatch, diagnostic, evidence, now), { code: "CLARITY_STAGING_DISPATCH_INVALID" });
  archivedOpening = { ...opening, outcome: "attempted" };
  reads.length = 0;
  await assert.rejects(worker.admit(admitted, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  assert.deepEqual(reads, []);
});

test("credential-free qualification renders the bilingual app and its exact Clarity overlays", async t => {
  const { renderQualificationFixture } = await import("../../scripts/qualify-certification-fixture.mjs");
  const root = await mkdtemp(join(tmpdir(), "clarity-qualification-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  await renderQualificationFixture("clarity", project);
  const { parseProjectYaml } = await import("../../packages/builder-core/dist/index.js");
  const configuration = parseProjectYaml(await readFile(join(project, ".egeria/project.yaml"), "utf8"));
  assert.equal(configuration.ok, true);
  assert.equal(configuration.value.originProfile, "app");
  assert.ok(configuration.value.selectedCapabilities.includes("multilingual"));
  assert.deepEqual(configuration.value.capabilitySettings.analytics, {
    consent: { policy: "explicit-opt-in" },
    providers: { microsoftClarity: { audience: "not-directed-to-minors" } },
    operationalIntegrations: {},
  });
  for (const file of ["clarity-provider.spec.ts", "clarity-tag-destinations.ts"]) {
    assert.deepEqual(await readFile(join(project, "apps/web/tests/e2e", file)),
      await readFile(join("tests/capability-certification/fixtures/analytics-provider", file)));
  }
  await assert.rejects(readFile(join(project, ".egeria/state.json")), { code: "ENOENT" });
});

test("preparation proof records observed sources, toolchain, outcomes and the prepared manifest without retaining inputs", async t => {
  const root = await mkdtemp(join(tmpdir(), "clarity-preparation-proof-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = join(root, "runner");
  const builder = join(root, "builder");
  const generated = join(root, "generated");
  const bin = join(root, "bin");
  for (const directory of [runner, builder, generated, bin]) await mkdir(directory);
  await mkdir(join(runner, "clarity-staging"));
  const { createHash } = await import("node:crypto");
  const hash = value => createHash("sha256").update(value).digest("hex");
  const path = bin + ":" + process.env.PATH;
  const gitEnv = { PATH: path, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0" };
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  await writeFile(join(bin, "pnpm"), '#!/bin/sh\n[ "$*" = "--version" ] || exit 1\nprintf "%s\\n" 11.28.1\n', { mode: 0o700 });
  const source = async cwd => {
    const lock = "lock: " + (cwd === builder ? "builder" : "generated") + "\n";
    const workspace = "packages: [apps/*]\n";
    await writeFile(join(cwd, "pnpm-lock.yaml"), lock);
    await writeFile(join(cwd, "pnpm-workspace.yaml"), workspace);
    git(cwd, "init", "-q");
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture input");
    return { revision: git(cwd, "rev-parse", "HEAD"), tree: git(cwd, "rev-parse", "HEAD^{tree}"),
      lockfileSha256: hash(lock), workspaceSha256: hash(workspace) };
  };
  // Include the reviewed project configuration in the generated source commit.
  await mkdir(join(generated, ".egeria"));
  const projectFile = "analytics: reviewed\n";
  await writeFile(join(generated, ".egeria/project.yaml"), projectFile);
  const first = await source(builder);
  const second = await source(generated);
  const manifestDirectory = join(generated, "apps/web/.open-next");
  await mkdir(manifestDirectory, { recursive: true });
  const manifestFile = join(manifestDirectory, "prepared-artifact.json");
  const manifest = JSON.stringify({ schemaVersion: 2, target: "staging", revision: first.revision,
    buildId: "egeria-staging-" + first.revision, contentsMustNotAppear: "private-build-object",
    source: { kind: "builder-generated", builder: { revision: first.revision, identity: "a".repeat(64) },
      generated: { revision: second.revision, identity: "b".repeat(64) } } }) + "\n";
  await writeFile(manifestFile, manifest);
  const proofEnv = { ...gitEnv, RUNNER_TEMP: runner, GITHUB_WORKSPACE: builder, GITHUB_REPOSITORY: repository,
    GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "991",
    GITHUB_SHA: first.revision, EXPECTED_REVISION: first.revision, SCOPE_SHA256: "d".repeat(64),
    PREDECESSOR_EVIDENCE: predecessorEvidence, ALLOW_SAME_REVISION: "false", RUNNER_OS: "Linux",
    RUNNER_ARCH: "X64", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_NAME: "Hosted Fixture", ImageVersion: "20261214.1.0",
    APPLICATION_ENVIRONMENT: "staging", NEXT_PUBLIC_SITE_URL: origin,
    NEXT_PUBLIC_ANALYTICS_ENABLED: "true", NEXT_PUBLIC_CLARITY_PROJECT_ID: "private123",
    CERTIFICATION_ROOT: generated, GENERATED_REVISION: second.revision,
    CLARITY_GENERATED_INSTALL: "success", CLARITY_GENERATED_PEERS: "success",
    CLARITY_GENERATED_AUDIT: "success", CLARITY_GENERATED_SIGNATURES: "success",
    CLARITY_COMPILED_GROUP: "analytics-public-profiles", CLARITY_BUILDER_INSTALL: "success",
    CLARITY_BUILDER_BUILD: "success", CLARITY_COMPILED_TEST: "success" };
  const execute = (command, overrides = {}) => spawnSync(process.execPath, ["scripts/clarity-staging.mjs", command],
    { env: { ...proofEnv, ...overrides }, encoding: "utf8", timeout: 10_000 });
  const prepared = join(runner, "clarity-staging/prepared-candidate.json");
  for (const overrides of [{ CLARITY_GENERATED_SIGNATURES: "failure" }, { GENERATED_REVISION: first.revision }]) {
    assert.equal(execute("prepared-proof", overrides).status, 1);
    await assert.rejects(readFile(prepared), { code: "ENOENT" });
  }
  const preparedResult = execute("prepared-proof");
  assert.equal(preparedResult.status, 0, preparedResult.stderr);
  const raw = await readFile(prepared, "utf8");
  assert.doesNotMatch(raw, /private123|private-build-object|sample-stage|Hosted Fixture/u);
  const receipt = JSON.parse(raw);
  assert.deepEqual(receipt.builder, first);
  assert.deepEqual(receipt.generated, { ...second, projectSha256: hash(projectFile) });
  assert.equal(receipt.preparedManifestSha256, hash(manifest));
  assert.equal(receipt.configurationSha256, hash(JSON.stringify({ target: "staging", origin, enabled: "true", project: "private123" })));
  assert.deepEqual(receipt.toolchain, { node: "22.23.2", pnpm: "11.28.1" });
  assert.deepEqual(receipt.checks,
    { frozenInstall: "passed", strictPeers: "passed", moderateAudit: "passed", registrySignatures: "passed" });
  assert.equal(execute("compiled-proof", { CLARITY_COMPILED_TEST: "failure" }).status, 1);
  const compiled = execute("compiled-proof");
  assert.equal(compiled.status, 0, compiled.stderr);
  const qualification = JSON.parse(await readFile(join(runner, "clarity-compiled-analytics-public-profiles.json"), "utf8"));
  assert.deepEqual(qualification.builder, first);
  assert.equal(qualification.group, "analytics-public-profiles");
  const checks = { frozenInstall: "passed", builderBuild: "passed", compiledTests: "passed" };
  assert.deepEqual(qualification.checks, checks);
  assert.equal(execute("compiled-proof", { CLARITY_COMPILED_GROUP: "analytics" }).status, 1);
  assert.equal(execute("compiled-proof", { CLARITY_COMPILED_GROUP: "contracts", CLARITY_FIXTURE_CHECK: "skipped" }).status, 1);
  const contractsPath = join(runner, "clarity-compiled-contracts.json");
  await assert.rejects(readFile(contractsPath), { code: "ENOENT" });
  assert.equal(execute("compiled-proof", { CLARITY_COMPILED_GROUP: "contracts", CLARITY_FIXTURE_CHECK: "success" }).status, 0);
  assert.deepEqual(JSON.parse(await readFile(contractsPath, "utf8")).checks, { ...checks, generatedTypecheck: "passed" });

  const standing = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { writeClarityPreparationProof } from "./scripts/clarity-staging.mjs";
    await writeClarityPreparationProof("compiled-proof", process.env, {
      revision: process.env.GITHUB_SHA, currentRunId: 991, scopeSha256: process.env.SCOPE_SHA256,
    });
  `], { env: { ...proofEnv, CLARITY_COMPILED_GROUP: "analytics" }, encoding: "utf8", timeout: 10_000 });
  assert.equal(standing.status, 0, standing.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(runner, "clarity-compiled-analytics.json"), "utf8")).checks, checks);
});
