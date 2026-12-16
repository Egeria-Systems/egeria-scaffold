import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  createClarityStagingWorker,
  readClarityBrowserReceipt,
  readClarityStagingPredecessor,
  readClarityTrafficCheckpoint,
} from "../../scripts/clarity-staging.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const predecessor = {
  id: 49839793013,
  path: ".github/workflows/clarity-certification.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  run_attempt: 1,
  status: "completed",
  workflow_id: 445402330, conclusion: "failure",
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

function evidenceFixture({ run = predecessor, closed = closure, ancestor = true, changeJobs = result => result } = {}) {
  const downloads = [];
  return {
    downloads,
    async readRun(id) {
      assert.equal(id, "49839793013");
      return run;
    },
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
    async readArtifact(run, name, member, revisionNamed, id, digest) {
      downloads.push([name, member, revisionNamed, id, digest]);
      assert.deepEqual(run, predecessor);
      return name === "clarity-staging-parked-worker-identity" ? parked : closed;
    },
  };
}

test("admits the verified closed Clarity deployment using both mandatory archive digests", async () => {
  const evidence = evidenceFixture();
  assert.deepEqual(await readClarityStagingPredecessor({ origin, revision }, evidence), parked);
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
    await assert.rejects(readClarityStagingPredecessor({ origin, revision }, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
  }
  for (const [candidate, ancestor] of [[predecessor.head_sha, true], [revision, false]]) {
    const evidence = evidenceFixture({ ancestor });
    await assert.rejects(readClarityStagingPredecessor({ origin, revision: candidate }, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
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
    await assert.rejects(readClarityStagingPredecessor({ origin, revision }, evidence), { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(evidence.downloads, []);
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
    await assert.rejects(readClarityStagingPredecessor({ origin, revision }, evidenceFixture({ closed: { ...closure, ...delta } })),
      { code: "CLARITY_STAGING_PREDECESSOR_INVALID" });
  }
});

test("deployment recording uses the same parked predecessor binding before checking its replacement", async () => {
  const current = { name: "integration-test-deploy", deploymentId: "33333333-3333-4333-8333-333333333333",
    versionId: "44444444-4444-4444-8444-444444444444" };
  const seen = [];
  const worker = createClarityStagingWorker({
    origin, revision, accountId: "1".repeat(32), deploymentToken: "synthetic",
    controlPlaneFetch: async (url, { method = "GET" }) => {
      assert.equal(method, "GET");
      const path = new URL(url).pathname;
      seen.push(path);
      const result = path.endsWith("/deployments") ? { deployments: [{
        id: current.deploymentId, created_on: "2026-12-11T16:30:00Z",
        versions: [{ version_id: current.versionId, percentage: 100 }],
      }] } : path.endsWith("/workers/subdomain") ? { subdomain: "sample-stage" }
        : path.endsWith("/subdomain") ? { enabled: false, previews_enabled: false } : [];
      return Response.json({ success: true, result });
    },
  });
  const deployOutput = "Current Version ID: " + current.versionId;
  const obsolete = { ...parked, headSha: "e54ab959bfa9397e1ae18ad1839b1abcdd6800cd" };
  await assert.rejects(worker.record(obsolete, deployOutput), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
  await assert.rejects(worker.verifyClosed(obsolete), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
  assert.deepEqual(seen, []);
  assert.deepEqual(await worker.record(parked, deployOutput), { ...parked, headSha: revision, worker: current });
  assert.equal(seen.length, 7);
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
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision,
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
  const initialStatus = {
    ...beforeTag, preProviderStep: "document-status",
    initialDocument: { status: 403, matchesSiteOrigin: true, declineControl: "not-checked" },
  };
  const admitted = [
    checkpoint, tagUpgrade, { ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 101 } },
    failedTagResponse, reportedTagFailure, beforeTag,
    ...preProviderSteps.map(preProviderStep => ({ ...beforeTag, preProviderStep })),
    initialControls, initialStatus,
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
    ...admitted.map(value => ({ status: 0, stdout: "Clarity traffic checkpoint " + JSON.stringify(value) + "\n", stderr: "" })),
    ...rejected.map(() => ({ status: 1, stdout: "", stderr: "CLARITY_STAGING_CHECKPOINT_INVALID\n" })),
  ]);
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
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision,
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
