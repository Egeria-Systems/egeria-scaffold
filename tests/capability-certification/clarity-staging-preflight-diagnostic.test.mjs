import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";

const diagnostic = new URL("../../scripts/clarity-staging-preflight-diagnostic.mjs", import.meta.url);
const workflowPath = new URL("../../.github/workflows/clarity-staging-preflight-diagnostic.yml", import.meta.url);
const tagDiagnostic = new URL("../../scripts/clarity-tag-destination-diagnostic.mjs", import.meta.url);
const repository = "Egeria-Systems/egeria-scaffold";
const origin = "https://integration-test-deploy.synthetic-stage.workers.dev";
const revision = "a".repeat(40);
const scopeSha256 = "d".repeat(64);
const currentId = 12345;
const preflightPath = ".github/workflows/clarity-staging-preflight-diagnostic.yml";
const env = {
  GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: String(currentId), GITHUB_SHA: revision,
  EXPECTED_REVISION: revision, DEPLOY_URL: origin, SCOPE_SHA256: scopeSha256, ALLOW_SAME_REVISION: "false",
  STAGING_ACCOUNT_ID: "b".repeat(32), STAGING_DEPLOYMENT_TOKEN: "credential-sentinel",
};
const priorRun = {
  id: 49839793013, head_sha: "53c0dc55843ace8e8176ccb30cf63b50fc196c96", head_branch: "main",
  event: "workflow_dispatch", run_attempt: 1, path: ".github/workflows/clarity-certification.yml",
  status: "completed", workflow_id: 445402330, conclusion: "failure", repository: { full_name: repository },
  created_at: "2026-12-15T18:00:00Z", updated_at: "2026-12-15T19:00:00Z",
  head_repository: { full_name: repository },
};
env.PREDECESSOR_EVIDENCE = JSON.stringify({ runId: priorRun.id, headSha: priorRun.head_sha, jobId: 153591583381,
  parkedArtifact: { id: 17024149201, sha256: "378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e" },
  closureArtifact: { id: 17024671102, sha256: "8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18" } });
const currentRun = { ...priorRun, id: currentId, head_sha: revision, path: preflightPath, workflow_id: 445402331,
  status: "in_progress", conclusion: null, display_title: "Clarity staging " + scopeSha256, created_at: "2026-12-23T20:00:00Z" };
const approvals = [{ state: "approved", user: { id: 43 }, environments: [{ id: 42, name: "integration-test-deploy" }] }];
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
  headSha: priorRun.head_sha, environment: "integration-test-deploy", hostname: new URL(origin).hostname,
  identityKnown: true, worker: {
    name: "integration-test-deploy", deploymentId: "571d89d0-3850-4ae2-9589-576fb25642e0",
    versionId: "a0d0b1f7-a6bb-403d-9d53-ca1d84ac39b3",
  },
};
const closure = {
  ...parked, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus: 403,
};
const rollout = {
  id: parked.worker.deploymentId, created_on: "2026-12-08T02:43:43Z",
  versions: [{ version_id: parked.worker.versionId, percentage: 100 }],
};
const account = "https://api.cloudflare.com/client/v4/accounts/" + env.STAGING_ACCOUNT_ID + "/workers";
const script = account + "/scripts/integration-test-deploy";
const targets = [account + "/subdomain", script, script + "/deployments", script + "/subdomain", script + "/secrets"];

function evidenceFixture({ closed = closure, ancestor = true } = {}) {
  return {
    async readRun(id) {
      if (id === String(currentId)) return currentRun;
      assert.equal(id, String(priorRun.id));
      return priorRun;
    },
    async readWorkflow(name) {
      return name === "clarity-certification.yml" ? { id: priorRun.workflow_id, path: priorRun.path, state: "active" } :
        { id: currentRun.workflow_id, path: currentRun.path, state: "active" };
    },
    async readMain() { return { ref: "refs/heads/main", object: { type: "commit", sha: revision } }; },
    async readApprovals() { return approvals; },
    async readWorkflowRuns(name) { return name === "clarity-certification.yml" ?
      { total_count: 0, workflow_runs: [] } : { total_count: 1, workflow_runs: [currentRun] }; },
    async requireAncestor(head) {
      assert.equal(head, priorRun.head_sha);
      return ancestor;
    },
    async readAttemptJobs(runId, attempt) {
      assert.equal(runId, priorRun.id);
      assert.equal(attempt, 1);
      return { total_count: 1, jobs: [{ id: 153591583381, name: "verify-and-deploy",
        run_id: priorRun.id, run_attempt: 1, head_sha: priorRun.head_sha,
        status: "completed", conclusion: "failure", steps: protectedSteps,
      }] };
    },
    async readArtifact(run, name, member, revisionNamed, id, digest) {
      assert.equal(run, priorRun);
      assert.equal(revisionNamed, false);
      if (id === 17024149201) {
        assert.equal(digest, "378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e");
        assert.equal(name, "clarity-staging-parked-worker-identity");
        assert.equal(member, "worker-identity.json");
        return parked;
      }
      assert.equal(id, 17024671102);
      assert.equal(digest, "8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18");
      assert.equal(name, "clarity-staging-closure");
      assert.equal(member, "closure-receipt.json");
      return closed;
    },
  };
}

function response(body = "", statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([body]), { statusCode, headers });
}

function jsonResponse(payload) {
  return response(JSON.stringify(payload));
}

function ok(result) {
  return jsonResponse({ success: true, result });
}

async function execute({ overrides = {}, evidence = evidenceFixture(), responses = {} } = {}) {
  const { runClarityStagingPreflightDiagnostic } = await import(diagnostic);
  const calls = [];
  const output = [];
  let sourceBodyDiscarded = false;
  const expectedResponses = {
    [targets[0]]: () => ok({ subdomain: "synthetic-stage" }),
    [targets[1]]: () => ({
      statusCode: 200,
      destroy() { sourceBodyDiscarded = true; },
      setEncoding() { assert.fail("read the Worker source"); },
    }),
    [targets[2]]: () => ok({ deployments: [rollout] }),
    [targets[3]]: () => ok({ enabled: false, previews_enabled: false }),
    [targets[4]]: () => ok([]),
    ...responses,
  };
  const passed = await runClarityStagingPreflightDiagnostic({ ...env, ...overrides }, {
    evidence,
    async controlPlaneRequest(url, request) {
      const headers = new Headers(request.headers);
      calls.push({ url, method: request.method, agent: request.agent, body: request.body,
        authorization: headers.get("authorization"), encoding: headers.get("accept-encoding"), signal: request.signal });
      assert.ok(Object.hasOwn(expectedResponses, url), "requested a target outside the fixed Cloudflare reads");
      return expectedResponses[url]();
    },
    writeReport(chunk) { output.push(chunk); },
  });
  assert.equal(output.length, 1);
  const report = JSON.parse(output[0]);
  assert.equal(report.passed, passed);
  return { calls, output: output[0], report, sourceBodyDiscarded };
}

function assertOneReadPerBoundary(calls) {
  assert.deepEqual(calls.map(({ url }) => url), targets);
  for (const { method, agent, body, authorization, encoding, signal } of calls) {
    assert.equal(method, "GET");
    assert.equal(agent, false);
    assert.equal(body, undefined);
    assert.equal(authorization, "Bearer " + env.STAGING_DEPLOYMENT_TOKEN);
    assert.equal(encoding, "identity");
    assert.ok(signal instanceof AbortSignal);
  }
}

const closedReport = {
  revisionAdmitted: true, inputsValid: true, predecessorBound: true, passed: true,
  accountSubdomain: { responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: true,
    payloadValid: true, originMatches: true },
  workerScript: { responseReceived: true, httpStatus: 200, httpOk: true },
  deployments: { responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: true,
    payloadValid: true, deploymentMatches: true, versionMatches: true },
  urlControls: { responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: true,
    payloadValid: true, workersDevClosed: true, previewsClosed: true },
  secretInventory: { responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: true,
    payloadValid: true, empty: true },
};

test("observes the five exact boundaries and the exact closed rollout", async () => {
  const { calls, report, sourceBodyDiscarded } = await execute();
  assertOneReadPerBoundary(calls);
  assert.equal(sourceBodyDiscarded, true);
  assert.deepEqual(report, closedReport);
});

test("preserves the first HTTP 421 with exactly five requests on the wire", async (t) => {
  const { runClarityStagingPreflightDiagnostic } = await import(diagnostic);
  const paths = targets.map((target) => new URL(target).pathname);
  const results = new Map([
    [paths[0], { subdomain: "synthetic-stage" }],
    [paths[2], { deployments: [rollout] }],
    [paths[3], { enabled: false, previews_enabled: false }],
    [paths[4], []],
  ]);
  const requests = [];
  let scriptRequests = 0;
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, path: request.url });
    if (request.url === paths[1]) {
      response.writeHead(++scriptRequests === 1 ? 421 : 204).end();
      return;
    }
    if (!results.has(request.url)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ success: true, result: results.get(request.url) }));
  });
  t.after(() => {
    server.closeAllConnections();
    if (server.listening) return new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  function localTarget(url) {
    const target = String(url);
    assert.ok(targets.includes(target), "the transport attempted to leave the fixed boundary");
    return new URL(new URL(target).pathname, "http://127.0.0.1:" + server.address().port);
  }

  // Retain native retry behavior while sending both transports to the same offline peer.
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) => nativeFetch(localTarget(url), options));
  t.mock.method(https, "request", (url, options, callback) => {
    assert.equal(options.agent, false);
    return http.request(localTarget(url), options, callback);
  });

  const output = [];
  const passed = await runClarityStagingPreflightDiagnostic(env, {
    evidence: evidenceFixture(), writeReport: (line) => output.push(line),
  });
  assert.equal(output.length, 1);
  assert.deepEqual({ requests, report: JSON.parse(output[0]), passed }, {
    requests: paths.map((path) => ({ method: "GET", path })),
    report: { ...closedReport, passed: false,
      workerScript: { responseReceived: true, httpStatus: 421, httpOk: false } },
    passed: false,
  });
});

const otherUuid = "2efac7a4-b57f-45ad-8fb1-ba719ae447e7";
const invalidDeploymentPayload = { responseReceived: true, httpStatus: 200, httpOk: true,
  bodyRead: true, payloadValid: false };
for (const [guard, boundary, target, respond, expected] of [
  ["the approved account origin", "accountSubdomain", targets[0], () => ok({ subdomain: "another-account" }),
    { ...closedReport.accountSubdomain, originMatches: false }],
  ["a successful Worker script status", "workerScript", targets[1], () => response("", 404),
    { responseReceived: true, httpStatus: 404, httpOk: false }],
  ["a valid deployment envelope", "deployments", targets[2], () => jsonResponse({ success: false, result: [rollout] }),
    invalidDeploymentPayload],
  ["the exact parked deployment", "deployments", targets[2], () => ok([{ ...rollout, id: otherUuid }]),
    { ...closedReport.deployments, deploymentMatches: false }],
  ["the exact parked version", "deployments", targets[2], () => ok([{
    ...rollout, versions: [{ version_id: otherUuid, percentage: 100 }],
  }]), { ...closedReport.deployments, versionMatches: false }],
  ["closed workers.dev access", "urlControls", targets[3], () => ok({ enabled: true, previews_enabled: false }),
    { ...closedReport.urlControls, workersDevClosed: false }],
  ["closed preview URLs", "urlControls", targets[3], () => ok({ enabled: false, previews_enabled: true }),
    { ...closedReport.urlControls, previewsClosed: false }],
  ["an empty secret inventory", "secretInventory", targets[4], () => ok([{ name: "sentinel", type: "secret_text" }]),
    { ...closedReport.secretInventory, empty: false }],
]) {
  test("requires " + guard + " even when all other guards pass", async () => {
    const { calls, report } = await execute({ responses: { [target]: respond } });
    assertOneReadPerBoundary(calls);
    assert.deepEqual(report, { ...closedReport, passed: false, [boundary]: expected });
  });
}

for (const [field, row] of [
  ["timestamp", { ...rollout, created_on: [rollout.created_on] }],
  ["deployment UUID", { ...rollout, id: [rollout.id] }],
  ["version UUID", { ...rollout, versions: [{ ...rollout.versions[0], version_id: [rollout.versions[0].version_id] }] }],
]) {
  test("rejects an array-wrapped " + field + " as a malformed deployment payload", async () => {
    const { report } = await execute({ responses: { [targets[2]]: () => ok([row]) } });
    assert.deepEqual(report, { ...closedReport, passed: false, deployments: invalidDeploymentPayload });
  });
}

test("refuses wrong revisions, ref, event, repository or attempt before provider reads", async () => {
  for (const overrides of [
    { EXPECTED_REVISION: "c".repeat(40) }, { GITHUB_SHA: "HEAD", EXPECTED_REVISION: "HEAD" },
    { GITHUB_REF: "refs/heads/topic" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REPOSITORY: "example/egeria-scaffold" },
  ]) {
    const { calls, report } = await execute({ overrides });
    assert.deepEqual(calls, []);
    assert.deepEqual(report, { revisionAdmitted: false, passed: false });
  }
});

test("refuses a target override or an unbound predecessor before provider reads", async () => {
  for (const overrides of [
    { STAGING_ACCOUNT_ID: env.STAGING_ACCOUNT_ID + "/scripts/unrelated" },
    { DEPLOY_URL: "https://another-worker.synthetic-stage.workers.dev" }, { STAGING_DEPLOYMENT_TOKEN: "" },
  ]) {
    const { calls, report } = await execute({ overrides });
    assert.deepEqual(calls, []);
    assert.deepEqual(report, { revisionAdmitted: true, inputsValid: false, passed: false });
  }
  for (const evidence of [
    evidenceFixture({ ancestor: false }),
    evidenceFixture({ closed: { ...closure, workerSecretCount: 1 } }),
    evidenceFixture({ closed: { ...closure, worker: { ...parked.worker, versionId: rollout.id } } }),
    { async readRun() { throw new Error("receipt-read-sentinel"); } },
  ]) {
    const { calls, report } = await execute({ evidence });
    assert.deepEqual(calls, []);
    assert.deepEqual(report, { revisionAdmitted: true, inputsValid: true, predecessorBound: false, passed: false });
  }
});

test("separates transport, HTTP, malformed payload and evaluated false guards without leaking provider data", async () => {
  const bodySentinel = "raw-provider-body-sentinel";
  const secretSentinel = "private-worker-secret-sentinel";
  const headerSentinel = "private-provider-header-sentinel";
  const transportSentinel = "transport-error-sentinel";
  const { calls, report, output } = await execute({ responses: {
    [targets[0]]: () => { throw new Error(transportSentinel); },
    [targets[1]]: () => response(bodySentinel, 403, { "x-private": headerSentinel }),
    [targets[2]]: () => response(bodySentinel),
    [targets[3]]: () => ok({ enabled: false, previews_enabled: true }),
    [targets[4]]: () => ok([{ name: secretSentinel, type: "secret_text" }]),
  } });
  assertOneReadPerBoundary(calls);
  assert.deepEqual(report.accountSubdomain, { responseReceived: false });
  assert.deepEqual(report.workerScript, { responseReceived: true, httpStatus: 403, httpOk: false });
  assert.deepEqual(report.deployments, {
    responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: true, payloadValid: false,
  });
  assert.equal(report.urlControls.workersDevClosed, true);
  assert.equal(report.urlControls.previewsClosed, false);
  assert.equal(report.secretInventory.payloadValid, true);
  assert.equal(report.secretInventory.empty, false);
  assert.equal(report.passed, false);
  for (const secret of [bodySentinel, secretSentinel, headerSentinel, transportSentinel, env.STAGING_DEPLOYMENT_TOKEN]) {
    assert.equal(output.includes(secret), false);
  }
});

test("distinguishes drift from malformed controls and never follows a redirect", async () => {
  const otherId = "2efac7a4-b57f-45ad-8fb1-ba719ae447e7";
  const { calls, report, output } = await execute({ responses: {
    [targets[0]]: () => ok({ subdomain: "different-account-sentinel" }),
    [targets[1]]: () => response("", 302, { location: "https://elsewhere.invalid/" }),
    [targets[2]]: () => ok([rollout, { ...rollout, id: otherId, created_on: "2026-12-08T03:38:00Z" }]),
    [targets[3]]: () => ok({ enabled: false }),
    [targets[4]]: () => Object.assign(new Readable({
      read() { this.destroy(new Error("body-read-error-sentinel")); },
    }), { statusCode: 200 }),
  } });
  assertOneReadPerBoundary(calls);
  assert.equal(report.accountSubdomain.originMatches, false);
  assert.deepEqual(report.workerScript, { responseReceived: true, httpStatus: 302, httpOk: false });
  assert.equal(report.deployments.payloadValid, true);
  assert.equal(report.deployments.deploymentMatches, false);
  assert.equal(report.deployments.versionMatches, true);
  assert.equal(report.urlControls.payloadValid, false);
  assert.equal(Object.hasOwn(report.urlControls, "workersDevClosed"), false);
  assert.deepEqual(report.secretInventory, { responseReceived: true, httpStatus: 200, httpOk: true, bodyRead: false });
  for (const sentinel of [otherId, rollout.id, rollout.versions[0].version_id, "different-account-sentinel",
    "elsewhere.invalid", "body-read-error-sentinel"]) assert.equal(output.includes(sentinel), false);
});

test("rejects ambiguous deployment payloads and compares a changed version separately", async () => {
  for (const result of [
    [rollout, rollout], [], [{ ...rollout, created_on: "not-a-date" }], [{ ...rollout, versions: [] }],
    [{ ...rollout, versions: [{ ...rollout.versions[0], percentage: 99 }] }], { items: [rollout] },
  ]) {
    const { report } = await execute({ responses: { [targets[2]]: () => ok(result) } });
    assert.equal(report.deployments.payloadValid, false);
    assert.equal(Object.hasOwn(report.deployments, "deploymentMatches"), false);
    assert.equal(report.passed, false);
  }
  const changedVersion = { ...rollout, versions: [{ version_id: "2efac7a4-b57f-45ad-8fb1-ba719ae447e7", percentage: 100 }] };
  const { report } = await execute({ responses: { [targets[2]]: () => ok({ deployments: [changedVersion] }) } });
  assert.equal(report.deployments.deploymentMatches, true);
  assert.equal(report.deployments.versionMatches, false);
  assert.equal(report.passed, false);
});

const approvedTagDestinations =
  '"https://scripts.clarity.ms/0.8.78/clarity.js"; "https://f.clarity.ms/collect";';

async function inspectTag(body, {
  status = 200, complete = true, headers = {}, types = ["text/javascript"], overrides = {}, rejectRequest = false,
} = {}) {
  const { runClarityTagDestinationDiagnostic } = await import(tagDiagnostic);
  const calls = [];
  const reports = [];
  const tagResponse = Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode: status, complete, headers, headersDistinct: { "content-type": types },
  });
  const passed = await runClarityTagDestinationDiagnostic({
    ...env, MICROSOFT_CLARITY_PROJECT_ID: "synthetic0000", INSPECT_PROVIDER_TAG: "true",
    CLOSED_CLARITY_PREFLIGHT_OUTCOME: "success", ...overrides,
  }, {
    requestTag: async (url, options) => {
      calls.push({ url: String(url), options });
      if (rejectRequest) throw new Error("private transport error");
      return tagResponse;
    },
    writeReport: value => reports.push(value),
  });
  assert.equal(reports.length, 1);
  return { passed, calls, report: JSON.parse(reports[0]), output: reports[0] };
}

test("tag-only inspection requires the approved dispatch, opt-in and successful preflight before any request", async () => {
  for (const overrides of [
    { GITHUB_REPOSITORY: undefined, INSPECT_PROVIDER_TAG: undefined, CLOSED_CLARITY_PREFLIGHT_OUTCOME: undefined },
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_RUN_ATTEMPT: "2" },
    { INSPECT_PROVIDER_TAG: undefined },
    { INSPECT_PROVIDER_TAG: "false" },
    { CLOSED_CLARITY_PREFLIGHT_OUTCOME: undefined },
    { CLOSED_CLARITY_PREFLIGHT_OUTCOME: "failure" },
  ]) {
    const { passed, calls, report } = await inspectTag(approvedTagDestinations, { overrides });
    assert.equal(passed, false);
    assert.deepEqual(calls, []);
    assert.deepEqual(report, { outcome: "not-admitted" });
  }
});

test("tag-only inspection makes one same-origin-header GET and identifies the exact approved pair", async () => {
  const { passed, calls, report, output } = await inspectTag(approvedTagDestinations + ' throw new Error("private-body");');
  assert.equal(passed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://www.clarity.ms/tag/synthetic0000");
  const { method, agent, headers, signal } = calls[0].options;
  assert.equal(method, "GET");
  assert.equal(agent, false);
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(headers, { Origin: origin, "Accept-Encoding": "identity" });
  assert.deepEqual(report, {
    outcome: "observed", httpStatus: 200, matchesApprovedDestinations: true, approvedSdkPresent: true,
    approvedCollectorPresent: true, destinationCount: 2, sdkVersions: ["0.8.78"], collectorHosts: ["f.clarity.ms"],
  });
  for (const privateValue of ["private-body", "synthetic0000", origin, env.STAGING_DEPLOYMENT_TOKEN]) {
    assert.equal(output.includes(privateValue), false);
  }
});

test("tag-only inspection reports changed endpoints without emitting arbitrary URL text", async () => {
  const source = [
    '"https://scripts.clarity.ms/0.8.79/clarity.js";',
    '"https://www.clarity.ms/collect";',
    '"https://x.clarity.ms/collect?private-query-sentinel";',
    '"https://unreviewed-tenant.clarity.ms/collect";',
    '"https://elsewhere.invalid/collect";',
  ].join("\n");
  const { report, passed, output } = await inspectTag(source);
  assert.equal(passed, true, "The observation succeeds even when the pinned pair differs.");
  assert.deepEqual(report, {
    outcome: "observed", httpStatus: 200, matchesApprovedDestinations: false, approvedSdkPresent: false,
    approvedCollectorPresent: false, destinationCount: 4, sdkVersions: ["0.8.79"], collectorHosts: ["www.clarity.ms"],
  });
  assert.doesNotMatch(output, /private-query-sentinel|unreviewed-tenant|elsewhere/);
  const previousCollector = await inspectTag(approvedTagDestinations.replace("f.clarity.ms", "k.clarity.ms"));
  assert.deepEqual(previousCollector.report, {
    outcome: "observed", httpStatus: 200, matchesApprovedDestinations: false, approvedSdkPresent: true,
    approvedCollectorPresent: false, destinationCount: 2, sdkVersions: ["0.8.78"], collectorHosts: ["k.clarity.ms"],
  });
  const missing = await inspectTag('"https://scripts.clarity.ms/" + version + "/clarity.js"');
  assert.equal(missing.report.destinationCount, 0);
  assert.equal(missing.report.matchesApprovedDestinations, false);
});

test("tag-only inspection caps, sorts and deduplicates reportable destinations", async () => {
  const source = Array.from({ length: 12 }, (_, n) => '"https://scripts.clarity.ms/1.2.' + n + '/clarity.js"')
    .concat(['"https://scripts.clarity.ms/1.2.0/clarity.js"', '"https://f.clarity.ms/collect"']).reverse().join(" ");
  const { report } = await inspectTag(source);
  assert.equal(report.destinationCount, 13);
  assert.deepEqual(report.sdkVersions, ["1.2.0", "1.2.1", "1.2.10", "1.2.11", "1.2.2", "1.2.3", "1.2.4", "1.2.5"]);
  assert.deepEqual(report.collectorHosts, ["f.clarity.ms"]);
});

test("tag-only inspection rejects redirects, invalid script envelopes and oversized bodies after one request", async () => {
  for (const [options, body, outcome, httpStatus] of [
    [{ status: 302, headers: { location: "https://elsewhere.invalid/token" } }, "", "http", 302],
    [{ status: 101 }, "", "http", 101],
    [{ types: ["text/html"] }, approvedTagDestinations, "headers", 200],
    [{ types: ["text/javascript", "text/javascript"] }, approvedTagDestinations, "headers", 200],
    [{ headers: { "content-encoding": "gzip" } }, approvedTagDestinations, "headers", 200],
    [{ complete: false }, approvedTagDestinations, "body", 200],
    [{}, "", "body", 200],
    [{}, "x".repeat(1024 * 1024 + 1), "body", 200],
  ]) {
    const { passed, calls, report } = await inspectTag(body, options);
    assert.equal(passed, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(report, { outcome, httpStatus });
  }
  const failedRequest = await inspectTag("", { rejectRequest: true });
  assert.equal(failedRequest.passed, false);
  assert.equal(failedRequest.calls.length, 1);
  assert.equal(failedRequest.output, '{"outcome":"transport"}\n');
  for (const overrides of [{ MICROSOFT_CLARITY_PROJECT_ID: "bad?path" }, { DEPLOY_URL: "https://not-a-staging-origin.invalid" }]) {
    const { passed, calls, report } = await inspectTag("", { overrides });
    assert.equal(passed, false);
    assert.deepEqual(calls, []);
    assert.deepEqual(report, { outcome: "input" });
  }
});

test("the command emits a sanitized refusal and exits nonzero", () => {
  const result = spawnSync(process.execPath, [diagnostic.pathname], {
    encoding: "utf8", env: { ...env, GITHUB_RUN_ATTEMPT: "2" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { revisionAdmitted: false, passed: false });
});

test("the protected workflow admits only an approved current main revision before injecting the credential", async (t) => {
  const requireFromBuilderCore = createRequire(new URL("../../packages/builder-core/package.json", import.meta.url));
  const { parse } = requireFromBuilderCore("yaml");
  const workflow = parse(await readFile(workflowPath, "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const { inputs } = workflow.on.workflow_dispatch;
  assert.deepEqual(Object.keys(inputs), ["expected_revision", "scope_sha256", "predecessor_evidence", "allow_same_revision", "inspect_provider_tag", "inspect_application_documents"]);
  assert.equal(inputs.inspect_provider_tag.type, "boolean");
  assert.equal(inputs.inspect_provider_tag.default, false);
  assert.notEqual(inputs.inspect_provider_tag.required, true);
  assert.equal(inputs.inspect_application_documents.type, "boolean");
  assert.equal(inputs.inspect_application_documents.default, false);
  assert.notEqual(inputs.inspect_application_documents.required, true);
  assert.equal(inputs.expected_revision.required, true);
  assert.equal(inputs.expected_revision.type, "string");
  for (const name of ["scope_sha256", "predecessor_evidence"]) {
    assert.equal(inputs[name].type, "string");
    assert.equal(inputs[name].required, true);
  }
  assert.equal(inputs.allow_same_revision.type, "boolean");
  assert.equal(inputs.allow_same_revision.default, false);
  assert.equal(workflow["run-name"], "Clarity staging ${{ inputs.scope_sha256 }}");
  assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(workflow.concurrency, { group: "integration-test-deploy", "cancel-in-progress": false, queue: "max" });
  assert.deepEqual(Object.keys(workflow.jobs), ["inspect-preflight"]);
  const job = workflow.jobs["inspect-preflight"];
  assert.deepEqual(job.environment, { name: "integration-test-deploy" });
  assert.equal(job.if, [
    "github.repository == 'Egeria-Systems/egeria-scaffold'", "github.event_name == 'workflow_dispatch'",
    "github.ref == 'refs/heads/main'", "github.run_attempt == '1'",
  ].join(" && "));
  assert.equal(workflow.env, undefined);
  assert.deepEqual(job.env, { EXPECTED_REVISION: "${{ inputs.expected_revision }}",
    SCOPE_SHA256: "${{ inputs.scope_sha256 }}", PREDECESSOR_EVIDENCE: "${{ inputs.predecessor_evidence }}",
    ALLOW_SAME_REVISION: "${{ inputs.allow_same_revision }}" });
  assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
  assert.equal(job.steps[0].with["fetch-depth"], 0);
  assert.equal(job.steps[0].with["persist-credentials"], false);

  const [, , check, read, tag, open, probe, close] = job.steps;
  assert.equal(job.steps.length, 8);
  assert.equal(job["timeout-minutes"], "${{ inputs.inspect_application_documents && 22 || 5 }}");
  assert.equal(tag.if, "${{ success() && inputs.inspect_provider_tag && !inputs.inspect_application_documents }}");
  assert.equal(tag.run, "node scripts/clarity-tag-destination-diagnostic.mjs");
  assert.equal(tag["continue-on-error"], undefined);
  assert.equal(read.id, "closed-preflight");
  assert.deepEqual(tag.env, {
    INSPECT_PROVIDER_TAG: "${{ github.event.inputs.inspect_provider_tag }}",
    CLOSED_CLARITY_PREFLIGHT_OUTCOME: "${{ steps.closed-preflight.outcome }}",
    DEPLOY_URL: "${{ vars.DEPLOY_URL }}",
    MICROSOFT_CLARITY_PROJECT_ID: "${{ vars.MICROSOFT_CLARITY_PROJECT_ID }}",
  });
  assert.equal(read["continue-on-error"], undefined);
  assert.equal(read.run, "node scripts/clarity-staging-preflight-diagnostic.mjs");
  assert.equal(read.if, "${{ !inputs.inspect_application_documents }}");
  assert.equal(check.if, undefined, "The current-main check must run before the credentialed step.");
  assert.equal(check["continue-on-error"], undefined);
  const otherSteps = JSON.stringify(job.steps.filter(step => ![read, open, probe, close].includes(step)));
  assert.doesNotMatch(otherSteps, /\bsecrets(?:\s|\\[nrt])*(?:\.|\[)/iu,
    "Only the selected diagnostic phases may reference secrets.");
  const flags = {
    INSPECT_APPLICATION_DOCUMENTS: "${{ inputs.inspect_application_documents }}",
    INSPECT_PROVIDER_TAG: "${{ inputs.inspect_provider_tag }}",
  };
  const controlPlane = {
    STAGING_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    STAGING_DEPLOYMENT_TOKEN: "${{ secrets.CLOUDFLARE_DEPLOY_API_TOKEN }}",
  };
  const access = {
    CF_ACCESS_CLIENT_ID: "${{ secrets.CF_ACCESS_CLIENT_ID }}",
    CF_ACCESS_CLIENT_SECRET: "${{ secrets.CF_ACCESS_CLIENT_SECRET }}",
  };
  const target = { DEPLOY_URL: "${{ vars.DEPLOY_URL }}" };
  const predecessor = { GITHUB_TOKEN: "${{ github.token }}" };
  assert.deepEqual(read.env, { ...target, ...predecessor, ...controlPlane, ...flags });
  const selected = "${{ success() && inputs.inspect_application_documents && !inputs.inspect_provider_tag }}";
  assert.equal(open.id, "open-documents");
  assert.equal(open.if, selected);
  assert.equal(open.run, "node scripts/clarity-staging-preflight-diagnostic.mjs open-documents");
  assert.deepEqual(open.env, { ...target, ...flags, ...predecessor, ...controlPlane, ...access });
  assert.equal(probe.if, selected);
  assert.equal(probe.run, "node scripts/clarity-staging-preflight-diagnostic.mjs inspect-documents");
  const outcome = { CLARITY_DOCUMENT_OPEN_OUTCOME: "${{ steps.open-documents.outcome }}" };
  assert.deepEqual(probe.env, { ...target, ...flags, ...outcome, ...controlPlane, ...access });
  assert.equal(close.if, "${{ always() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && (steps.open-documents.outcome == 'success' || steps.open-documents.outcome == 'failure' || steps.open-documents.outcome == 'cancelled') }}");
  assert.equal(close.run, "node scripts/clarity-staging-preflight-diagnostic.mjs close-documents");
  assert.deepEqual(close.env, { ...target, ...flags, ...outcome, ...controlPlane });
  assert.deepEqual([read, open, probe, close].map(step => step["timeout-minutes"]),
    [5, 5, 3, 4]);
  for (const step of [open, probe, close]) assert.equal(step["continue-on-error"], undefined);

  const directory = await mkdtemp(join(tmpdir(), "clarity-diagnostic-git-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "git"), [
    "#!/bin/sh",
    'case "$*" in',
    '  "rev-parse HEAD") printf "%s\\n" "$STUB_CHECKOUT" ;;',
    '  "ls-remote --exit-code origin refs/heads/main") printf "%s\\trefs/heads/main\\n" "$STUB_MAIN" ;;',
    "  *) exit 3 ;;",
    "esac",
    "",
  ].join("\n"), { mode: 0o700 });
  for (const [checkout, main, status] of [[revision, revision, 0], ["c".repeat(40), revision, 1],
    [revision, "c".repeat(40), 1]]) {
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", check.run], {
      env: { ...process.env, ...env, STUB_CHECKOUT: checkout, STUB_MAIN: main,
        PATH: directory + delimiter + process.env.PATH },
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
  }
});

test("document inspection refuses an absent run-bound private identity without any request", async t => {
  const directory = await mkdtemp(join(tmpdir(), "clarity-document-proof-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { runClarityDocumentDiagnostic } = await import(diagnostic);
  const reports = [];
  let requestCount = 0;
  const mustNotRequest = () => {
    requestCount++;
    assert.fail("network request without private identity");
  };
  const result = await runClarityDocumentDiagnostic("inspect-documents", {
    ...env, RUNNER_TEMP: directory, GITHUB_RUN_ID: "991", SCOPE_SHA256: "d".repeat(64),
    INSPECT_APPLICATION_DOCUMENTS: "true", INSPECT_PROVIDER_TAG: "false",
    CF_ACCESS_CLIENT_ID: "synthetic-access-id", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret",
    CLARITY_DOCUMENT_OPEN_OUTCOME: "success",
  }, { controlPlaneFetch: mustNotRequest, applicationFetch: mustNotRequest,
    documentRequest: mustNotRequest, metadataRequest: mustNotRequest,
    writeReport: report => reports.push(JSON.parse(report)) });
  assert.equal(result, false);
  assert.deepEqual(reports, [{ passed: false }]);
  assert.equal(requestCount, 0, "no transport should be invoked without private identity");
});

async function documentRun(t, { loseOpenResponse = false, failRequest = false, staleHealthOnce = false, metadata = {}, evidence = evidenceFixture() } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "clarity-documents-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const documentEnv = { ...env, RUNNER_TEMP: directory, GITHUB_RUN_ID: String(currentId),
    INSPECT_APPLICATION_DOCUMENTS: "true", INSPECT_PROVIDER_TAG: "false",
    CF_ACCESS_CLIENT_ID: "synthetic-access-id", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret",
    CLARITY_DOCUMENT_OPEN_OUTCOME: "success" };
  let enabled = false;
  let activeRollout = rollout;
  let versionHealthMatched = false;
  let authorizedHealthReads = 0;
  const writes = [];
  const controlReads = [];
  const metadataReads = [];
  const healthReads = [];
  const documents = [];
  const discarded = [];
  const responses = [
    { statusCode: 302, headers: { location: "/en-CA" } },
    { statusCode: 302, headers: { location: "/fr-CA" } },
    { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    { statusCode: 404, headers: { "content-type": "text/plain" } },
    { statusCode: 200, headers: { "content-type": "TEXT/HTML" } },
    { statusCode: 307, headers: { location: "/other?key=hidden", "content-type": "text/html" } },
  ];

  const dependencies = {
    evidence,
    async controlPlaneFetch(url, options) {
      const target = String(url);
      assert.ok(targets.filter((_, index) => index !== 1).includes(target), "unexpected control-plane target");
      assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + env.STAGING_DEPLOYMENT_TOKEN);
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      if (options.method === "POST") {
        assert.equal(target, targets[3]);
        const body = JSON.parse(options.body);
        assert.deepEqual(body, { enabled: body.enabled, previews_enabled: false });
        assert.equal(typeof body.enabled, "boolean");
        if (body.enabled) {
          const intent = JSON.parse(await readFile(join(directory, "clarity-document-diagnostic", "retained.json"), "utf8"));
          assert.deepEqual(intent.identity, parked);
          assert.equal(intent.runId, currentId);
          assert.equal(intent.scopeSha256, scopeSha256);
          assert.equal(intent.sourceRevision, revision);
        }
        writes.push(body.enabled);
        enabled = body.enabled;
        if (enabled && loseOpenResponse) throw new Error("private transport response");
        return Response.json({ success: true, result: {} });
      }
      assert.equal(options.method ?? "GET", "GET");
      controlReads.push(target);
      const result = target === targets[0] ? { subdomain: "synthetic-stage" }
        : target === targets[2] ? { deployments: [activeRollout] }
        : target === targets[3] ? { enabled, previews_enabled: false } : [];
      return Response.json({ success: true, result });
    },
    async metadataRequest(url, options) {
      assert.equal(url, account + "/workers/integration-test-deploy/versions/" + parked.worker.versionId);
      assert.equal(options.method, "GET");
      assert.equal(options.agent, false);
      assert.ok(options.signal instanceof AbortSignal);
      assert.deepEqual(options.headers, { Authorization: "Bearer " + env.STAGING_DEPLOYMENT_TOKEN, "Accept-Encoding": "identity" });
      metadataReads.push(url);
      return ok({ id: parked.worker.versionId, compatibility_date: "2026-12-01",
        compatibility_flags: ["nodejs_compat", "private-flag"],
        assets: { jwt: "private-data", config: { run_worker_first: ["/private-data/*"], html_handling: "none",
          not_found_handling: "404-page", base_path: "/" } },
        env: { TOKEN: "private-data" }, ...metadata });
    },
    async applicationFetch(url, options) {
      const target = new URL(url);
      assert.equal(target.href, origin + "/api/health");
      assert.equal(options.redirect, "error");
      const headers = new Headers(options.headers);
      const authorized = headers.has("cf-access-client-id");
      healthReads.push(authorized);
      if (!authorized) {
        assert.equal(headers.has("cf-access-client-secret"), false);
        return new Response(null, { status: 403 });
      }
      assert.equal(headers.get("cf-access-client-id"), documentEnv.CF_ACCESS_CLIENT_ID);
      assert.equal(headers.get("cf-access-client-secret"), documentEnv.CF_ACCESS_CLIENT_SECRET);
      assert.equal(enabled, true);
      authorizedHealthReads++;
      versionHealthMatched = !staleHealthOnce || authorizedHealthReads > 1;
      return Response.json({ status: "ok", build: { releaseId: versionHealthMatched ? parked.worker.versionId : otherUuid } });
    },
    async documentRequest(url, options) {
      const target = new URL(url);
      assert.equal(target.origin, origin);
      assert.ok(["/", "/en-CA", "/fr-CA"].includes(target.pathname));
      assert.equal(target.search + target.hash, "");
      assert.equal(enabled, true);
      assert.equal(versionHealthMatched, true, "documents must wait for the retained version");
      assert.equal(options.method, "GET");
      assert.equal(options.agent, false);
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      const index = documents.length;
      documents.push({ path: target.pathname, headers: Object.fromEntries(new Headers(options.headers)) });
      if (failRequest && index === 1) throw new Error("private network failure");
      const item = failRequest && index === 2
        ? { statusCode: 200, headers: {}, headersDistinct: { "content-type": ["text/html", "text/plain"] } }
        : responses[index];
      return { ...item, destroy() { discarded.push(index); }, setEncoding() { assert.fail("document body read"); } };
    },
  };
  async function run(command, overrides = {}, extra = {}) {
    const { runClarityDocumentDiagnostic } = await import(diagnostic);
    const lines = [];
    const passed = await runClarityDocumentDiagnostic(command, { ...documentEnv, ...overrides },
      { ...dependencies, ...extra, writeReport: line => lines.push(line) });
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /synthetic-access|private-data|private network|private transport|credential-sentinel|unrelated.invalid/u);
    const report = JSON.parse(lines[0]);
    assert.equal(report.passed, passed);
    return report;
  }
  return {
    documentEnv, writes, controlReads, metadataReads, healthReads, documents, discarded, run,
    intentFile: join(directory, "clarity-document-diagnostic", "retained.json"),
    replaceWorker() { activeRollout = { ...rollout, versions: [{ version_id: otherUuid, percentage: 100 }] }; },
    isEnabled: () => enabled,
  };
}

test("the retained document diagnostic opens once, sends exactly the paired requests and closes the same Worker", async t => {
  const run = await documentRun(t, { staleHealthOnce: true });
  assert.equal((await run.run("open-documents")).passed, true);
  assert.deepEqual(run.writes, [true]);
  const record = JSON.parse(await readFile(run.intentFile, "utf8"));
  assert.deepEqual(record.identity, parked);
  assert.equal(record.runId, currentId);
  assert.equal(record.scopeSha256, scopeSha256);
  assert.equal(record.sourceRevision, revision);
  assert.equal((await lstat(run.intentFile)).mode & 0o777, 0o600);
  assert.equal((await run.run("open-documents")).passed, false);
  assert.deepEqual(run.writes, [true]);

  const report = await run.run("inspect-documents");
  assert.equal(report.passed, true);
  assert.equal(report.versionHealthVerified, true);
  assert.equal(report.observationComplete, true);
  assert.equal(report.authorizedStatus, 200);
  assert.equal(report.anonymousStatus, 403);
  assert.deepEqual(report.observations.map(({ path, profile }) => [path, profile]), [
    ["/", "ordinary"], ["/", "navigation"], ["/en-CA", "ordinary"], ["/en-CA", "navigation"],
    ["/fr-CA", "ordinary"], ["/fr-CA", "navigation"],
  ]);
  assert.deepEqual(run.documents.map(item => item.path), ["/", "/", "/en-CA", "/en-CA", "/fr-CA", "/fr-CA"]);
  const ordinaryHeaders = {
    accept: "text/html", "accept-encoding": "identity",
    "cf-access-client-id": run.documentEnv.CF_ACCESS_CLIENT_ID,
    "cf-access-client-secret": run.documentEnv.CF_ACCESS_CLIENT_SECRET,
  };
  for (let index = 0; index < run.documents.length; index++) {
    assert.deepEqual(run.documents[index].headers, index % 2 === 0 ? ordinaryHeaders
      : { ...ordinaryHeaders, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
  }
  assert.deepEqual(report.observations.map(({ httpStatus, redirect, contentType }) => [httpStatus, redirect, contentType]), [
    [302, "same-origin-en-CA", "missing"], [302, "same-origin-fr-CA", "missing"],
    [200, "none", "html"], [404, "none", "other"], [200, "none", "html"], [307, "same-origin-other", "html"],
  ]);
  assert.deepEqual(run.discarded, [0, 1, 2, 3, 4, 5]);
  assert.equal(run.metadataReads.length, 1);
  assert.deepEqual(report.version.assets, { basePath: "root", htmlHandling: "none", notFoundHandling: "404-page",
    workerFirst: "path-rules", pathApplicability: "unobserved" });
  assert.deepEqual(report.version.compatibility, { date: "2026-12-01", flags: ["nodejs_compat"], otherFlagsObserved: true });
  assert.equal(report.version.identity, "matched");
  assert.deepEqual(run.healthReads, [false, false, true, true, false]);

  const closed = await run.run("close-documents");
  assert.equal(closed.passed, true);
  assert.equal(closed.parkedVerified, true);
  assert.equal(closed.anonymousStatus, 403);
  assert.deepEqual(run.writes, [true, false]);
  assert.equal(run.isEnabled(), false);
  assert.deepEqual(run.healthReads, [false, false, true, true, false, false]);
});

test("missing and ambiguous document responses preserve the six-request budget and allow independent closure", async t => {
  const run = await documentRun(t, { failRequest: true });
  assert.equal((await run.run("open-documents")).passed, true);
  const report = await run.run("inspect-documents");
  assert.equal(report.passed, false);
  assert.equal(report.observationComplete, false);
  assert.equal(report.observations.length, 6);
  assert.equal(report.observations[1].responseReceived, false);
  assert.equal(report.observations[2].responseReceived, true);
  assert.equal(report.observations[2].metadataAmbiguous, true);
  assert.equal(run.documents.length, 6);
  assert.deepEqual(run.discarded, [0, 2, 3, 4, 5]);
  assert.equal((await run.run("close-documents")).passed, true);
  assert.deepEqual(run.writes, [true, false]);
  assert.equal(run.isEnabled(), false);
});

test("an uncertain opening is followed by exact closure and anonymous verification without claiming confirmation", async t => {
  const run = await documentRun(t, { loseOpenResponse: true });
  const opening = await run.run("open-documents");
  assert.equal(opening.openingRecorded, true);
  assert.equal(opening.passed, false);
  assert.equal(run.isEnabled(), true);
  assert.equal((await run.run("inspect-documents", { CLARITY_DOCUMENT_OPEN_OUTCOME: "failure" })).passed, false);
  const closed = await run.run("close-documents", { CLARITY_DOCUMENT_OPEN_OUTCOME: "cancelled" }, {
    evidence: new Proxy({}, { get() { assert.fail("closure consulted GitHub"); } }),
  });
  assert.equal(closed.passed, false);
  assert.equal(closed.openConfirmed, false);
  assert.equal(closed.parkedVerified, true);
  assert.equal(closed.anonymousStatus, 403);
  assert.deepEqual(run.documents, []);
  assert.deepEqual(run.writes, [true, false]);
  assert.equal(run.isEnabled(), false);
});

test("document phases refuse unselected, unbound and uncertain identities before sending an effect", async t => {
  const run = await documentRun(t);
  const unbound = await run.run("close-documents");
  assert.equal(unbound.passed, false);
  assert.equal(unbound.parkedVerified, undefined);
  for (const overrides of [
    { GITHUB_REF: "refs/heads/other" },
    { EXPECTED_REVISION: "c".repeat(40) },
    { INSPECT_APPLICATION_DOCUMENTS: "false" },
    { INSPECT_PROVIDER_TAG: "true" },
    { CF_ACCESS_CLIENT_SECRET: "" },
  ]) assert.equal((await run.run("open-documents", overrides)).passed, false);
  assert.deepEqual(run.writes, []);
  assert.deepEqual(run.controlReads, []);
  assert.deepEqual(run.healthReads, []);

  assert.equal((await run.run("open-documents")).passed, true);
  assert.equal((await run.run("inspect-documents", { GITHUB_RUN_ID: "12346" })).passed, false);
  assert.equal((await run.run("close-documents", { GITHUB_RUN_ID: "12346" })).passed, false);
  assert.deepEqual(run.documents, []);
  assert.deepEqual(run.writes, [true]);
  run.replaceWorker();
  const closed = await run.run("close-documents");
  assert.equal(closed.passed, false);
  assert.notEqual(closed.parkedVerified, true);
  assert.deepEqual(run.writes, [true]);
});


test("version ambiguity blocks document traffic but unavailable settings remain explicitly unobserved", async t => {
  const wrongVersion = await documentRun(t, { metadata: { id: "55555555-5555-4555-8555-555555555555" } });
  assert.equal((await wrongVersion.run("open-documents")).passed, true);
  const refused = await wrongVersion.run("inspect-documents");
  assert.equal(refused.passed, false);
  assert.equal(refused.version.identity, "mismatch");
  assert.equal(wrongVersion.metadataReads.length, 1);
  assert.deepEqual(wrongVersion.documents, []);
  assert.equal((await wrongVersion.run("close-documents")).passed, true);

  const absent = await documentRun(t, { metadata: { assets: null, compatibility_date: null, compatibility_flags: null } });
  assert.equal((await absent.run("open-documents")).passed, true);
  const observed = await absent.run("inspect-documents");
  assert.equal(observed.passed, true);
  assert.ok(Object.values(observed.version.assets).every(value => value === "unobserved"));
  assert.ok(Object.values(observed.version.compatibility).every(value => value === "unobserved"));
  assert.equal(absent.documents.length, 6);
  assert.equal((await absent.run("close-documents")).passed, true);

  const unobserved = await documentRun(t, { metadata: { id: undefined } });
  assert.equal((await unobserved.run("open-documents")).passed, true);
  const unavailable = await unobserved.run("inspect-documents");
  assert.equal(unavailable.version.identity, "unobserved");
  assert.equal(unavailable.version.assets, undefined);
  assert.equal(unavailable.observationComplete, true);
  assert.equal(unobserved.metadataReads.length, 1);
  assert.equal((await unobserved.run("close-documents")).passed, true);
});
