import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  readClarityBrowserReceipt,
  readClarityStagingPredecessor,
  readClarityTrafficCheckpoint,
} from "../../scripts/clarity-staging.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const predecessor = {
  id: 47969037937,
  path: ".github/workflows/web3forms-certification.yml",
  event: "workflow_dispatch",
  head_branch: "main",
  run_attempt: 1,
  status: "completed",
  conclusion: "success",
  head_sha: "e54ab959bfa9397e1ae18ad1839b1abcdd6800cd",
  repository: { full_name: repository },
  head_repository: { full_name: repository },
};
const origin = "https://integration-test-deploy.sample-stage.workers.dev";
const revision = "5".repeat(40);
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

function evidenceFixture({ run = predecessor, closed = closure, ancestor = true } = {}) {
  const downloads = [];
  return {
    downloads,
    async readRun(id) {
      assert.equal(id, "47969037937");
      return run;
    },
    async requireAncestor(head) {
      assert.equal(head, predecessor.head_sha);
      return ancestor;
    },
    async readArtifact(run, name, member, revisionNamed, id) {
      downloads.push([name, member, revisionNamed, id]);
      assert.deepEqual(run, predecessor);
      return name === "web3forms-staging-parked-worker-identity" ? parked : closed;
    },
  };
}

test("admits the closed Web3Forms deployment using both mandatory artifact IDs", async () => {
  const evidence = evidenceFixture();
  assert.deepEqual(await readClarityStagingPredecessor({ origin, revision }, evidence), parked);
  assert.deepEqual(evidence.downloads, [
    ["web3forms-staging-parked-worker-identity", "worker-identity.json", false, 16129555254],
    ["web3forms-staging-closure", "closure-receipt.json", false, 16129525479],
  ]);
});

test("rejects another run, revision, workflow or attempt before obtaining an archive", async () => {
  const conflictingRuns = [
    { id: 47959321937 },
    { head_sha: revision },
    { path: ".github/workflows/booking-calendly-certification.yml" },
    { run_attempt: 2 },
    { conclusion: "failure" },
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

const safeReceipt = {
  mode: "live",
  freshDenial: { attempts: 0, cookieCount: 0, preference: "absent" },
  persistedDenial: { attempts: 0, cookieCount: 0, preference: "denied" },
  grant: {
    preference: "granted", adStorageDenied: true,
    tagStatus: 200, collectionStatus: 204,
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
    grant: { ...safeReceipt.grant, cookies: [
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
    lanes: { tag: 200, collection: "unconfirmed" },
    refusals: { applicationMethod: 1, applicationDiagnostic: 7, unsupportedRoute: 1, consentOrWindow: 0, budget: 0, providerTransport: 1 },
  };
  assert.deepEqual(readClarityTrafficCheckpoint(checkpoint), checkpoint);
  assert.deepEqual(readClarityTrafficCheckpoint({ ...checkpoint, lanes: { tag: 200, collection: 307 } }).lanes,
    { tag: 200, collection: 307 });
  for (const changes of [
    { mode: "controlled" },
    { lanes: { ...checkpoint.lanes, body: "private" } },
    { lanes: { tag: "not-attempted", collection: 200 } },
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
    mode: "live", lanes: { tag: 200, collection: "unconfirmed" },
    refusals: { applicationMethod: 0, applicationDiagnostic: 0, unsupportedRoute: 0, consentOrWindow: 0, budget: 0, providerTransport: 1 },
  };
  const runCommand = () => spawnSync(process.execPath, ["scripts/clarity-staging.mjs", "browser-checkpoint"], {
    encoding: "utf8",
    env: { RUNNER_TEMP: root, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision,
      EXPECTED_REVISION: revision, DEPLOY_URL: origin },
  });
  const tagUpgrade = { ...checkpoint, lanes: { tag: 101, collection: "not-attempted" } };
  const admitted = [checkpoint, tagUpgrade, { ...checkpoint, lanes: { tag: 200, collection: 101 } }];
  const rejected = [
    { ...checkpoint, lanes: { tag: 200, collection: 103 } },
    { ...tagUpgrade, responseBody: "private" },
    { ...tagUpgrade, lanes: { tag: 101, collection: 101 } },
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
