import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  id: 48718096362,
  path: ".github/workflows/clarity-certification.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  run_attempt: 1,
  status: "completed",
  workflow_id: 445402330, conclusion: "failure",
  head_sha: "ab78b37782e19f942f1f0ce79a59414ac1de61e5",
  repository: { full_name: repository },
  head_repository: { full_name: repository },
};
const origin = "https://integration-test-deploy.sample-stage.workers.dev";
const revision = "5".repeat(40);
const protectedSteps = [
  "Deploy closed Worker", "Upload parked Worker identity", "Open protected Worker route",
  "Verify protected readiness", "Test protected Clarity journey", "Close protected Worker route",
  "Verify closed anonymous access", "Upload staging closure evidence", "Report protected traffic checkpoint",
].map((name, index) => ({
  name, number: 18 + index + Number(index >= 5) + Number(index >= 8), status: "completed",
  conclusion: index === 4 ? "failure" : "success",
}));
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
      assert.equal(id, "48718096362");
      return run;
    },
    async requireAncestor(head) {
      assert.equal(head, predecessor.head_sha);
      return ancestor;
    },
    async readAttemptJobs(runId, attempt) {
      assert.equal(runId, predecessor.id);
      assert.equal(attempt, 1);
      return changeJobs({ total_count: 1, jobs: [{ id: 149772291262, name: "verify-and-deploy",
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
    ["clarity-staging-parked-worker-identity", "worker-identity.json", false, 16542354228,
      "7b3f27d7986ebb98f0cec59e427df1cbcf32b1afd22a6740e988cd4b3c993092"],
    ["clarity-staging-closure", "closure-receipt.json", false, 16544033693,
      "e6b0872cb05d9c8a6d56db10e66f178562d7feeae09850c7f98b9294895c8b74"],
  ]);
});

test("rejects another run, revision, workflow or attempt before obtaining an archive", async () => {
  const conflictingRuns = [
    { id: 47959321937 },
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
    result => ({ ...result, jobs: [{ ...result.jobs[0], id: 149772291263 }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], run_attempt: 2 }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.slice(0, -1) }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: [...protectedSteps, protectedSteps[4]] }] }),
    result => ({ ...result, jobs: [{ ...result.jobs[0], steps: protectedSteps.map(step =>
      step.name === "Verify closed anonymous access" ? { ...step, conclusion: "failure" } : step) }] }),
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
  const admitted = [checkpoint, tagUpgrade, { ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 101 } }];
  const rejected = [
    { ...checkpoint, lanes: { tag: 200, sdk: 200, collection: 103 } },
    { ...tagUpgrade, responseBody: "private" },
    { ...tagUpgrade, lanes: { tag: 101, sdk: 101, collection: "not-attempted" } },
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
