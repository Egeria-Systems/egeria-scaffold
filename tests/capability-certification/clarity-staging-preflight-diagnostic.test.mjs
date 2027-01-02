import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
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

function evidenceFixture({ closed = closure, ancestor = true, steps = protectedSteps } = {}) {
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
        status: "completed", conclusion: "failure", steps,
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

test("diagnostic admits a closed Clarity predecessor with failed readiness and no browser traffic", async () => {
  const steps = protectedSteps.map(step => ({ ...step, conclusion: step.name === "Verify protected readiness" ? "failure"
    : ["Test protected Clarity journey", "Report protected traffic checkpoint"].includes(step.name) ? "skipped" : step.conclusion }));
  const { calls, report } = await execute({ evidence: evidenceFixture({ steps }) });
  assertOneReadPerBoundary(calls);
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
  assert.deepEqual(Object.keys(inputs), ["expected_revision", "scope_sha256", "predecessor_evidence", "allow_same_revision", "inspect_provider_tag", "inspect_application_documents", "inspect_worker_trace"]);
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

  const [, , check, read, tag, open, probe, close, trace, reconcile] = job.steps;
  assert.equal(job.steps.length, 10);
  assert.deepEqual(inputs.inspect_worker_trace, {
    description: "Correlate the protected document GETs with a temporary retained Worker tail",
    type: "boolean", default: false,
  });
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
  const otherSteps = JSON.stringify(job.steps.filter(step => ![read, open, probe, close, trace, reconcile].includes(step)));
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
  const selected = "${{ success() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && !inputs.inspect_worker_trace }}";
  assert.equal(open.id, "open-documents");
  assert.equal(open.if, selected);
  assert.equal(open.run, "node scripts/clarity-staging-preflight-diagnostic.mjs open-documents");
  assert.deepEqual(open.env, { ...target, ...flags, ...predecessor, ...controlPlane, ...access });
  assert.equal(probe.if, selected);
  assert.equal(probe.run, "node scripts/clarity-staging-preflight-diagnostic.mjs inspect-documents");
  const outcome = { CLARITY_DOCUMENT_OPEN_OUTCOME: "${{ steps.open-documents.outcome }}" };
  assert.deepEqual(probe.env, { ...target, ...flags, ...outcome, ...controlPlane, ...access });
  assert.equal(close.if, "${{ always() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && !inputs.inspect_worker_trace && (steps.open-documents.outcome == 'success' || steps.open-documents.outcome == 'failure' || steps.open-documents.outcome == 'cancelled') }}");
  assert.equal(close.run, "node scripts/clarity-staging-preflight-diagnostic.mjs close-documents");
  assert.deepEqual(close.env, { ...target, ...flags, ...outcome, ...controlPlane });
  assert.deepEqual([read, open, probe, close].map(step => step["timeout-minutes"]),
    [5, 5, 3, 4]);
  const traceFlag = { INSPECT_WORKER_TRACE: "${{ inputs.inspect_worker_trace }}" };
  assert.equal(trace.id, "trace-documents");
  assert.equal(trace.if, "${{ success() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && inputs.inspect_worker_trace }}");
  assert.equal(trace.run, "node scripts/clarity-staging-preflight-diagnostic.mjs trace-documents");
  assert.deepEqual(trace.env, { ...target, ...flags, ...traceFlag, ...predecessor, ...controlPlane, ...access });
  assert.equal(reconcile.if, "${{ always() && inputs.inspect_application_documents && !inputs.inspect_provider_tag && inputs.inspect_worker_trace && (steps.trace-documents.outcome == 'success' || steps.trace-documents.outcome == 'failure' || steps.trace-documents.outcome == 'cancelled') }}");
  assert.equal(reconcile.run, "node scripts/clarity-staging-preflight-diagnostic.mjs close-trace");
  assert.deepEqual(reconcile.env, { ...target, ...flags, ...traceFlag, ...controlPlane });
  assert.deepEqual([trace["timeout-minutes"], reconcile["timeout-minutes"]], [10, 4]);
  for (const step of [open, probe, close, trace, reconcile]) assert.equal(step["continue-on-error"], undefined);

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

async function documentRun(t, { loseOpenResponse = false, failClose = false, failRequest = false, staleHealthOnce = false,
  metadata = {}, evidence = evidenceFixture(), trace, healthFailure, routeInitiallyOpen = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "clarity-documents-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const documentEnv = { ...env, RUNNER_TEMP: directory, GITHUB_RUN_ID: String(currentId),
    INSPECT_APPLICATION_DOCUMENTS: "true", INSPECT_PROVIDER_TAG: "false",
    CF_ACCESS_CLIENT_ID: "synthetic-access-id", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret",
    CLARITY_DOCUMENT_OPEN_OUTCOME: "success" };
  let enabled = routeInitiallyOpen;
  let activeRollout = rollout;
  let versionHealthMatched = false;
  let authorizedHealthReads = 0;
  const writes = [];
  const controlReads = [];
  const controlAttempts = [];
  const metadataReads = [];
  const healthReads = [];
  const documents = [];
  const discarded = [];
  const traceCheckpoints = [];
  const responses = trace ? [
    { statusCode: 307, headers: { location: "/en-CA" } },
    { statusCode: 307, headers: { location: "/en-CA" } },
    { statusCode: 200, headers: { "content-type": "text/html" } },
    { statusCode: 200, headers: { "content-type": "text/html" } },
    { statusCode: 200, headers: { "content-type": "text/html" } },
    { statusCode: 404, headers: { "content-type": "text/html" } },
  ] : [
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
      controlAttempts.push({ method: options.method ?? "GET", url: target });
      if (trace && (target === script + "/tails" || target === script + "/tails/" + traceId)) {
        return trace.api(target, options);
      }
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
          trace?.onOpen();
          assert.deepEqual(intent.identity, parked);
          assert.equal(intent.runId, currentId);
          assert.equal(intent.scopeSha256, scopeSha256);
          assert.equal(intent.sourceRevision, revision);
        }
        writes.push(body.enabled);
        if (!body.enabled) trace?.actions.push("route-close");
        if (!body.enabled && failClose) throw new Error("unconfirmed synthetic route closure");
        enabled = body.enabled;
        if (enabled && loseOpenResponse) throw new Error("private transport response");
        return Response.json({ success: true, result: {} });
      }
      assert.equal(options.method ?? "GET", "GET");
      controlReads.push(target);
      trace?.onControlRead(target, enabled);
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
      assert.equal(options.mode, undefined, "Fetch applies its default cors mode");
      if (!authorized) {
        assert.equal(headers.has(traceHeader), false, "anonymous health is never marked");
        assert.equal(headers.has("cf-access-client-secret"), false);
        return new Response(null, { status: 403 });
      }
      assert.equal(headers.get("cf-access-client-id"), documentEnv.CF_ACCESS_CLIENT_ID);
      assert.equal(headers.get("cf-access-client-secret"), documentEnv.CF_ACCESS_CLIENT_SECRET);
      assert.equal(enabled, true);
      authorizedHealthReads++;
      if (healthFailure === "access") return new Response(null, { status: 401 });
      versionHealthMatched = healthFailure !== "wrong-release" && (!staleHealthOnce || authorizedHealthReads > 1);
      trace?.health(target, headers, authorizedHealthReads);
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
      trace?.document(target, new Headers(options.headers), index, responses[index].statusCode);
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
      { ...dependencies, ...(trace?.dependencies ?? {}), ...extra,
        writeTraceCheckpoint: checkpoint => traceCheckpoints.push(checkpoint), writeReport: line => lines.push(line) });
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /synthetic-access|private-data|private network|private transport|credential-sentinel|unrelated.invalid/u);
    const report = JSON.parse(lines[0]);
    assert.equal(report.passed, passed);
    return report;
  }
  return {
    documentEnv, dependencies, writes, controlReads, controlAttempts, metadataReads, healthReads, documents, discarded, traceCheckpoints, run,
    intentFile: join(directory, "clarity-document-diagnostic", "retained.json"),
    replaceWorker() { activeRollout = { ...rollout, versions: [{ version_id: otherUuid, percentage: 100 }] }; },
    isEnabled: () => enabled,
  };
}

const traceId = "1".repeat(32);
const traceEndpoint = "wss://tail.developers.workers.dev/" + traceId;
const traceHeader = "x-egeria-diagnostic-request";
const traceFlags = { INSPECT_WORKER_TRACE: "true" };

function traceFixture(options = {}) {
  let socket;
  let ownsTail = false;
  const actions = [];
  const marks = [];
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  function emit(target, headers, profile, status, overrides = {}) {
    const marker = headers.get(traceHeader);
    assert.ok(marker && !marks.includes(marker), "each selected request has a unique marker");
    marks.push(marker);
    const frame = {
      scriptName: parked.worker.name,
      event: { request: { url: target.href, method: "GET", headers: {
        [traceHeader]: marker, "cf-access-client-id": "synthetic-access-id",
        "cf-access-client-secret": "synthetic-access-secret", cookie: "cookie-private",
        ...(profile === "health" ? { "sec-fetch-mode": "cors" } : {}),
        ...(profile === "navigation" ? { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } : {}),
      } }, ...(status === undefined ? {} : { response: { status } }) },
      logs: [{ message: "trace-private-payload" }],
      ...overrides,
    };
    if (options.frame) options.frame(frame, target, profile);
    if (typeof options.omit !== "function" || !options.omit(target, profile, marks.length)) {
      const text = JSON.stringify(frame);
      const data = options.binary ? new TextEncoder().encode(text).buffer : text;
      const sendFrame = options.sendFrame ?? (payload => socket.dispatchEvent(new MessageEvent("message", { data: payload })));
      sendFrame(data);
      if (options.duplicate?.(target, profile)) sendFrame(data);
    }
  }
  return {
    actions, marks,
    async api(target, request) {
      assert.equal(new Headers(request.headers).get("authorization"), "Bearer " + env.STAGING_DEPLOYMENT_TOKEN);
      assert.equal(request.redirect, "error");
      assert.ok(request.signal instanceof AbortSignal);
      actions.push(request.method);
      const tails = script + "/tails";
      if (request.method === "GET") {
        assert.equal(target, tails);
        if (options.list) return options.list(actions, ownsTail);
        return Response.json({ success: true, result: ownsTail ? [{ id: traceId, expires_at: expiresAt }] : [] });
      }
      if (request.method === "POST") {
        assert.equal(target, tails);
        assert.deepEqual(JSON.parse(request.body), {
          filters: [{ method: "GET" }, { header: { key: traceHeader } }, { scriptVersion: parked.worker.versionId }],
        });
        ownsTail = true;
        if (options.failStart) throw new Error("unconfirmed synthetic start");
        return Response.json({ success: true, result: { id: traceId, url: options.endpoint ?? traceEndpoint, expires_at: expiresAt } });
      }
      assert.equal(request.method, "DELETE");
      assert.equal(target, tails + "/" + traceId);
      if (options.failDelete) throw new Error("unconfirmed synthetic deletion");
      ownsTail = false;
      return Response.json({ success: true });
    },
    onControlRead(target, enabled) {
      if (options.disconnectBeforeOpen && !enabled && target === targets[2] && actions.includes("configure") &&
          socket.readyState === 1) socket.close();
    },
    onOpen() {
      if (!options.sendFrame && !options.disconnectBeforeOpen) {
        assert.equal(socket.readyState, 1, "the socket must be ready before the Worker is opened");
      }
      assert.ok(actions.includes("configure"));
      actions.push("route-open");
      if (options.disconnectWhileOpening) socket.close();
    },
    health(target, headers, attempt) {
      emit(target, headers, "health", undefined, options.health?.(attempt));
    },
    document(target, headers, index, status) {
      emit(target, headers, index % 2 ? "navigation" : "ordinary", status);
      if (options.overload === index) socket.dispatchEvent(new MessageEvent("message", {
        data: JSON.stringify({ event: { type: "overload", message: "trace-private-payload" } }),
      }));
      if (options.disconnect === index) socket.close();
    },
    dependencies: {
      connectTail(url, protocol) {
        assert.equal(String(url), traceEndpoint);
        assert.equal(protocol, "trace-v1");
        actions.push("connect");
        socket = new EventTarget();
        socket.readyState = 0;
        socket.protocol = "trace-v1";
        socket.send = frame => {
          assert.deepEqual(JSON.parse(frame), { debug: false });
          actions.push("configure");
        };
        socket.close = () => {
          actions.push("socket-close");
          socket.readyState = 3;
          socket.dispatchEvent(new Event("close"));
        };
        queueMicrotask(() => {
          socket.readyState = options.failHandshake ? 3 : 1;
          socket.dispatchEvent(new Event(options.failHandshake ? "error" : "open"));
        });
        return socket;
      },
      waitForTrace: async () => {},
    },
  };
}

function cliTracePreload(localOrigin) {
  const stagingWorker = new URL("../../scripts/observability-staging-worker.mjs", import.meta.url);
  const jobs = { total_count: 1, jobs: [{ id: 153591583381, name: "verify-and-deploy", run_id: priorRun.id,
    run_attempt: 1, head_sha: priorRun.head_sha, status: "completed", conclusion: "failure", steps: protectedSteps }] };
  const evidenceModule = "data:text/javascript," + encodeURIComponent(`
    export * from ${JSON.stringify(stagingWorker.href)};
    export const readGitHubEvidence = () => ({
      readRun: id => id === ${JSON.stringify(String(currentId))} ? ${JSON.stringify(currentRun)} : ${JSON.stringify(priorRun)},
      readMain: () => ({ ref: "refs/heads/main", object: { type: "commit", sha: ${JSON.stringify(revision)} } }),
      readWorkflow: name => name === "clarity-certification.yml" ?
        ${JSON.stringify({ id: priorRun.workflow_id, path: priorRun.path, state: "active" })} :
        ${JSON.stringify({ id: currentRun.workflow_id, path: currentRun.path, state: "active" })},
      readApprovals: () => ${JSON.stringify(approvals)},
      readWorkflowRuns: name => name === "clarity-certification.yml" ? { total_count: 0, workflow_runs: [] } :
        { total_count: 1, workflow_runs: [${JSON.stringify(currentRun)}] },
      requireAncestor: head => head === ${JSON.stringify(priorRun.head_sha)},
      readAttemptJobs: () => (${JSON.stringify(jobs)}),
      readArtifact: (_run, name) => name === "clarity-staging-parked-worker-identity" ?
        ${JSON.stringify(parked)} : ${JSON.stringify(closure)},
    });
  `);
  return "data:text/javascript," + encodeURIComponent(`
    import assert from "node:assert/strict";
    import http from "node:http";
    import https from "node:https";
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (context.parentURL === ${JSON.stringify(diagnostic.href)} && specifier === "./observability-staging-worker.mjs") {
        return { url: ${JSON.stringify(evidenceModule)}, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    } });
    const local = url => {
      const target = new URL(url);
      assert.ok([${JSON.stringify(origin)}, "https://api.cloudflare.com"].includes(target.origin));
      return new URL(target.pathname + target.search, ${JSON.stringify(localOrigin)});
    };
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => nativeFetch(local(url), options);
    https.request = (url, options, callback) => http.request(local(url), options, callback);
    const NativeWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = function (url, protocol) {
      assert.equal(String(url), ${JSON.stringify(traceEndpoint)});
      assert.equal(protocol, "trace-v1");
      return new NativeWebSocket(${JSON.stringify(localOrigin.replace(/^http:/u, "ws:") + "/tail")}, protocol);
    };
  `);
}

async function traceCliFixture(t, { acknowledgeClose, sendFrames }) {
  const connections = new Set();
  const transportErrors = [];
  let peer;
  const { promise: configured, resolve: confirmConfigured } = Promise.withResolvers();
  const trace = traceFixture({ omit: () => !sendFrames, sendFrame(data) {
    const payload = Buffer.from(data);
    assert.ok(payload.length >= 126 && payload.length < 65_536);
    peer.write(Buffer.concat([Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]), payload]));
  } });
  const run = await documentRun(t, { trace });
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = await Array.fromAsync(incoming);
      const options = { method: incoming.method, headers: incoming.headers, agent: false, redirect: "error",
        signal: AbortSignal.timeout(2000), ...(chunks.length ? { body: Buffer.concat(chunks).toString("utf8") } : {}) };
      const { controlPlaneFetch, applicationFetch, metadataRequest, documentRequest } = run.dependencies;
      if (incoming.url.startsWith("/client/v4/")) {
        const target = "https://api.cloudflare.com" + incoming.url;
        if (target.includes("/versions/")) {
          options.headers = { Authorization: incoming.headers.authorization, "Accept-Encoding": incoming.headers["accept-encoding"] };
          const result = await metadataRequest(target, options);
          outgoing.writeHead(result.statusCode, result.headers).end(Buffer.concat(await Array.fromAsync(result, chunk => Buffer.from(chunk))));
          return;
        }
        if (target === targets[3] && options.method === "POST" && JSON.parse(options.body).enabled) await configured;
        const result = await controlPlaneFetch(target, options);
        outgoing.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
      } else if (incoming.url === "/api/health") {
        const result = await applicationFetch(origin + incoming.url, options);
        outgoing.writeHead(result.status, Object.fromEntries(result.headers)).end(await result.text());
      } else {
        const result = await documentRequest(origin + incoming.url, options);
        outgoing.writeHead(result.statusCode, result.headers).end();
      }
    } catch (error) {
      transportErrors.push(error);
      outgoing.writeHead(500).end();
    }
  });
  server.on("connection", socket => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  server.on("upgrade", (request, socket) => {
    peer = socket;
    assert.equal(request.url, "/tail");
    assert.equal(request.headers["sec-websocket-protocol"], "trace-v1");
    trace.actions.push("connect");
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Protocol: trace-v1\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    let pending = Buffer.alloc(0);
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 6) {
        const length = pending[1] & 127;
        assert.ok((pending[1] & 128) && length < 126);
        if (pending.length < 6 + length) break;
        const opcode = pending[0] & 15;
        const mask = pending.subarray(2, 6);
        const payload = pending.subarray(6, 6 + length).map((byte, index) => byte ^ mask[index % 4]);
        pending = pending.subarray(6 + length);
        if (opcode === 1) {
          assert.deepEqual(JSON.parse(payload), { debug: false });
          trace.actions.push("configure");
          confirmConfigured();
        } else {
          assert.equal(opcode, 8);
          trace.actions.push("socket-close");
          if (acknowledgeClose) socket.end(Buffer.from([0x88, 0]));
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const socket of connections) socket.destroy();
    return new Promise(resolve => server.close(resolve));
  });

  async function invoke(command, { closeStdout = false } = {}) {
    const preload = cliTracePreload("http://127.0.0.1:" + server.address().port);
    const child = spawn(process.execPath, ["--import", preload, diagnostic.pathname, command],
      { env: { ...run.documentEnv, ...traceFlags }, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    child.stdout.setEncoding("utf8").on("data", chunk => stdout.push(chunk));
    child.stderr.setEncoding("utf8").on("data", chunk => stderr.push(chunk));
    if (closeStdout) child.stdout.destroy();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 8_000);
    try {
      const [status, signal] = await once(child, "close");
      const output = stdout.join("");
      const reports = output.split("\n").filter(line => line.startsWith("{"));
      const errorSummary = stderr.join("").split("\n").find(line => /^(?:[A-Z][a-z]*)?Error/u.test(line));
      assert.deepEqual(transportErrors, []);
      assert.equal(reports.length, closeStdout ? 0 : 1, errorSummary);
      assert.doesNotMatch(output, /synthetic-access|credential-sentinel|trace-private-payload|cookie-private|tail\.developers\.workers\.dev/u);
      if (!closeStdout) assert.ok(output.endsWith("\n"), "the command must finish writing the JSON line");
      return { status, signal, timedOut, stderr: stderr.join(""), report: reports.length === 1 ? JSON.parse(reports[0]) : null };
    } finally {
      clearTimeout(timer);
    }
  }
  return { run, trace, invoke };
}

test("the trace CLI writes its failed report and exits when the WebSocket peer withholds close", async t => {
  const { run, trace, invoke } = await traceCliFixture(t, { acknowledgeClose: false, sendFrames: false });
  const result = await invoke("trace-documents");
  assert.equal(result.report.passed, false);
  assert.equal(result.report.versionHealthVerified, true);
  assert.deepEqual(result.report.observations, []);
  assert.equal(result.report.closure.socketClosed, false);
  assert.equal(result.report.closure.worker.parkedVerified, true);
  assert.equal(result.report.closure.tail.deleteConfirmed, true);
  assert.equal(result.report.closure.tail.disposition, "absent");
  assert.deepEqual(run.writes, [true, false]);
  assert.deepEqual(trace.actions.slice(-5), ["route-close", "socket-close", "GET", "DELETE", "GET"]);
  const recovery = await invoke("close-trace");
  assert.equal(recovery.status, 0);
  assert.equal(recovery.report.passed, true);
  assert.equal(recovery.report.closure.tail.disposition, "absent");
  assert.deepEqual(run.writes, [true, false]);
  assert.equal(trace.actions.filter(action => action === "DELETE").length, 1);
  assert.deepEqual({ status: result.status, signal: result.signal, timedOut: result.timedOut, stderr: result.stderr },
    { status: 1, signal: null, timedOut: false, stderr: "" }, "the failed report must be followed by a normal nonzero exit");
});

test("the trace CLI exits successfully with matching evidence and an acknowledged WebSocket close", async t => {
  const { run, trace, invoke } = await traceCliFixture(t, { acknowledgeClose: true, sendFrames: true });
  const result = await invoke("trace-documents");
  assert.deepEqual({ status: result.status, signal: result.signal, timedOut: result.timedOut, stderr: result.stderr },
    { status: 0, signal: null, timedOut: false, stderr: "" });
  assert.equal(result.report.passed, true);
  assert.equal(result.report.trace.control.disposition, "matched");
  assert.deepEqual(result.report.observations.map(({ path, profile }) => [path, profile]),
    ["/", "/en-CA", "/fr-CA"].flatMap(path => [[path, "ordinary"], [path, "navigation"]]));
  assert.equal(result.report.closure.socketClosed, true);
  assert.equal(result.report.closure.worker.parkedVerified, true);
  assert.equal(result.report.closure.tail.disposition, "absent");
  assert.deepEqual(run.writes, [true, false]);
  assert.deepEqual(trace.actions.slice(-5), ["route-close", "socket-close", "GET", "DELETE", "GET"]);
});

test("a trace CLI stdout failure leaves the owned cleanup and independent reconciliation reachable", async t => {
  const { run, trace, invoke } = await traceCliFixture(t, { acknowledgeClose: false, sendFrames: false });
  const result = await invoke("trace-documents", { closeStdout: true });
  assert.deepEqual(run.writes, [true, false]);
  assert.deepEqual(trace.actions.slice(-5), ["route-close", "socket-close", "GET", "DELETE", "GET"]);
  const recovery = await invoke("close-trace");
  assert.equal(recovery.status, 0);
  assert.equal(recovery.report.closure.tail.disposition, "absent");
  assert.equal(trace.actions.filter(action => action === "DELETE").length, 1);
  assert.deepEqual(result, { status: 1, signal: null, timedOut: false, stderr: "", report: null });
});

test("the trace reports bounded frame counts without attributing an uncorrelated health request", async t => {
  for (const [name, options, stream, framesObserved, disposition] of [
    ["no frames", { omit: () => true }, "ready", 0, "unobserved"],
    ["frame without a marker", { frame: frame => delete frame.event.request.headers[traceHeader] }, "ready", 1, "unobserved"],
    ["duplicate control", { duplicate: () => true }, "ready", 2, "ambiguous"],
    ["oversized frame", { frame: frame => { frame.logs[0].message = "x".repeat(64 * 1024); } }, "invalid", 1, "inconclusive"],
  ]) {
    await t.test(name, async t => {
      const run = await documentRun(t, { trace: traceFixture(options) });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.passed, false);
      assert.equal(report.versionHealthVerified, true);
      assert.deepEqual(report.observations, []);
      assert.equal(report.closure.worker.parkedVerified, true);
      assert.equal(report.closure.tail.disposition, "absent");
      assert.deepEqual(report.trace, { stream, framesObserved, control: { disposition } });
    });
  }
});

test("a traced document 404 is paired to a Worker entry and reconciles both closures", async t => {
  const trace = traceFixture({ binary: true });
  const run = await documentRun(t, { trace, staleHealthOnce: true });
  const report = await run.run("trace-documents", traceFlags);
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.deepEqual(run.writes, [true, false]);
  assert.equal(run.documents.length, 6);
  assert.equal(trace.marks.length, 8);
  assert.deepEqual(report.observations.at(-1).worker,
    { disposition: "matched", versionBinding: "session-only", status: 404 });
  assert.equal(report.trace.control.disposition, "matched");
  assert.equal(report.trace.control.status, undefined);
  assert.equal(report.trace.framesObserved, 8);
  assert.equal(report.closure.worker.parkedVerified, true);
  assert.equal(report.closure.tail.disposition, "absent");
  assert.ok(trace.actions.indexOf("socket-close") < trace.actions.indexOf("DELETE"));
  assert.ok(trace.actions.indexOf("DELETE") < trace.actions.lastIndexOf("GET"));
  assert.ok(trace.actions.indexOf("route-close") < trace.actions.indexOf("socket-close"));
  assert.deepEqual(run.traceCheckpoints.map(checkpoint => checkpoint.disposition),
    ["tail-start-recorded", "tail-acknowledged", "tail-ready"]);
  const output = JSON.stringify({ report, checkpoints: run.traceCheckpoints });
  for (const secret of [...trace.marks, traceId, traceEndpoint, "trace-private-payload", "cookie-private"]) {
    assert.equal(output.includes(secret), false);
  }
});

test("a trace handshake failure leaves the retained Worker closed and deletes only the owned tail", async t => {
  const trace = traceFixture({ failHandshake: true });
  const run = await documentRun(t, { trace });
  const report = await run.run("trace-documents", traceFlags);
  assert.equal(report.passed, false);
  assert.deepEqual(run.writes, []);
  assert.deepEqual(run.documents, []);
  assert.deepEqual(trace.actions, ["GET", "POST", "connect", "GET", "DELETE", "GET"]);
  assert.equal(report.closure.tail.disposition, "absent");
});

test("a trace lost during opening prechecks never sends an enabling write", async t => {
  const trace = traceFixture({ disconnectBeforeOpen: true });
  const run = await documentRun(t, { trace });
  const report = await run.run("trace-documents", traceFlags);
  assert.equal(report.passed, false);
  assert.ok(trace.actions.includes("socket-close"), "the trace stopped during the opening reads");
  assert.deepEqual(run.writes, []);
  assert.deepEqual(run.documents, []);
  assert.ok(!run.healthReads.includes(true));
  assert.equal(report.closure.worker.openingRecorded, false);
  assert.equal(report.closure.worker.parkedVerified, true);
  assert.equal(report.closure.tail.disposition, "absent");
});

test("a trace lost while the enabling request completes recloses without starting health or document traffic", async t => {
  const trace = traceFixture({ disconnectWhileOpening: true });
  const run = await documentRun(t, { trace });
  const report = await run.run("trace-documents", traceFlags);
  assert.equal(report.passed, false);
  assert.deepEqual(run.writes, [true, false]);
  assert.deepEqual(run.documents, []);
  assert.ok(!run.healthReads.includes(true));
  assert.equal(report.closure.worker.openingRecorded, true);
  assert.equal(report.closure.worker.openConfirmed, true);
  assert.equal(report.closure.worker.parkedVerified, true);
  assert.equal(report.closure.tail.disposition, "absent");
});

test("traced readiness preserves distinct bounded Access and release failures", async t => {
  const failures = [
    ["access", { outcome: "http-status", httpStatus: 401 }],
    ["wrong-release", { outcome: "version-mismatch", httpStatus: 200 }],
  ];
  const results = await Promise.all(failures.map(async ([healthFailure, attempt]) => {
    const run = await documentRun(t, { trace: traceFixture(), healthFailure });
    const report = await run.run("trace-documents", traceFlags);
    assert.equal(report.passed, false);
    assert.equal(report.version.identity, "matched");
    assert.deepEqual(run.writes, [true, false]);
    assert.deepEqual(run.documents, []);
    assert.equal(run.healthReads.filter(Boolean).length, 8);
    assert.equal(report.closure.worker.parkedVerified, true);
    assert.equal(report.closure.tail.disposition, "absent");
    return { report, attempt };
  }));
  for (const { report, attempt } of results) {
    assert.equal(report.versionHealthVerified, false);
    assert.equal(report.readinessStatus, "protected-health-unverified");
    assert.deepEqual(report.readiness, { anonymousStatus: 403, attempts: Array(8).fill(attempt) });
  }
});

test("trace admission refuses unsafe endpoint and incomplete or nonempty tail inventories", async t => {
  for (const [name, options] of [
    ["wrong socket origin", { endpoint: "wss://tail.developers.workers.dev.unrelated.invalid/" + traceId }],
    ["nonempty baseline", { list: () => Response.json({ success: true, result: [{ id: "2".repeat(32) }] }) }],
    ["false-empty inventory object", { list: () => Response.json({ success: true, result: {} }) }],
    ["partial inventory", { list: () => Response.json({ success: true, result: [], result_info: { total_count: 1 } }) }],
    ["cursor inventory", { list: () => Response.json({ success: true, result: [], result_info: { total_count: 0, cursor: "opaque" } }) }],
    ["partial HTTP 206 response", { list: () => Response.json({ success: true, result: [] },
      { status: 206, headers: { "Content-Range": "items 0-0/2" } }) }],
    ["ranged HTTP 200 response", { list: () => Response.json({ success: true, result: [] },
      { headers: { "Content-Range": "items 0-0/2" } }) }],
    ["unexpected HTTP 202 response", { list: () => Response.json({ success: true, result: [] }, { status: 202 }) }],
  ]) {
    await t.test(name, async t => {
      const trace = traceFixture(options);
      const run = await documentRun(t, { trace });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.passed, false);
      assert.deepEqual(run.writes, []);
      assert.deepEqual(run.documents, []);
      assert.ok(!trace.actions.includes("connect"));
      assert.deepEqual(trace.actions, options.endpoint ? ["GET", "POST", "GET", "DELETE", "GET"] : ["GET"]);
      if (!options.endpoint) assert.equal(report.closure.tail.disposition, "not-started");
    });
  }
});

test("trace uses the last authorized health marker and stops on a false or ambiguous control", async t => {
  const isHealth = (target, profile) => target.pathname === "/api/health" && profile === "health";
  for (const [name, options] of [
    ["earlier wrong-version 200 supplies the only frame", { omit: (url, profile, count) => isHealth(url, profile) && count === 2 }],
    ["ambiguous pair", { duplicate: isHealth }],
    ["null Worker status", { frame: (frame, url, profile) => {
      if (isHealth(url, profile)) frame.event.response = { status: null };
    } }],
    ["malformed Worker status", { frame: (frame, url, profile) => {
      if (isHealth(url, profile)) frame.event.response = { status: "200" };
    } }],
    ["conflicting Worker status", { frame: (frame, url, profile) => {
      if (isHealth(url, profile)) frame.event.response = { status: 404 };
    } }],
    ["ordinary profile", { frame: (frame, url, profile) => {
      if (isHealth(url, profile)) delete frame.event.request.headers["sec-fetch-mode"];
    } }],
  ]) {
    await t.test(name, async t => {
      const trace = traceFixture(options);
      const run = await documentRun(t, { trace, staleHealthOnce: name.startsWith("earlier") });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.passed, false);
      assert.equal(report.versionHealthVerified, true);
      assert.notEqual(report.trace.control.disposition, "matched");
      assert.deepEqual(run.documents, []);
      assert.deepEqual(run.writes, [true, false]);
      assert.equal(report.closure.tail.disposition, "absent");
    });
  }
});

test("the trace preserves document responses across missing, misleading and interrupted events", async t => {
  const isFrenchNavigation = (url, profile) => url.pathname === "/fr-CA" && profile === "navigation";
  for (const [name, options, disposition, status] of [
    ["missing", { omit: isFrenchNavigation }, "unobserved"],
    ["duplicated", { duplicate: isFrenchNavigation }, "ambiguous"],
    ["wrong version", { frame: (frame, url, profile) => {
      if (isFrenchNavigation(url, profile)) frame.scriptVersion = { id: otherUuid };
    } }, "ambiguous"],
    ["Worker status absent", { frame: (frame, url, profile) => {
      if (isFrenchNavigation(url, profile)) delete frame.event.response;
    } }, "matched"],
    ["Worker status diverges", { frame: (frame, url, profile) => {
      if (isFrenchNavigation(url, profile)) frame.event.response.status = 200;
    } }, "matched", 200],
    ["sampled", { overload: 5 }, "inconclusive"],
    ["disconnected", { disconnect: 5 }, "inconclusive"],
  ]) {
    await t.test(name, async t => {
      const trace = traceFixture(options);
      const run = await documentRun(t, { trace });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.passed, disposition === "matched");
      assert.deepEqual(run.writes, [true, false]);
      assert.equal(report.observations.length, 6);
      const french = report.observations.at(-1);
      assert.equal(french.httpStatus, 404);
      assert.equal(french.worker.disposition, disposition);
      assert.equal(french.worker.status, status);
      assert.equal(report.closure.tail.disposition, "absent");
    });
  }
});

test("trace request profiles resolve field names case-insensitively without allowing duplicates", async t => {
  for (const [name, profile, change, disposition] of [
    ["mixed-case navigation", "navigation", headers => {
      delete headers["sec-fetch-mode"];
      delete headers["sec-fetch-dest"];
      Object.assign(headers, { "Sec-Fetch-Mode": "navigate", "SEC-FETCH-DEST": "document" });
    }, "matched"],
    ["ordinary with mixed-case navigation fields", "ordinary", headers => {
      Object.assign(headers, { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" });
    }, "ambiguous"],
    ["navigation with conflicting mode fields", "navigation", headers => {
      headers["Sec-Fetch-Mode"] = "cors";
    }, "ambiguous"],
    ["navigation with duplicate destinations", "navigation", headers => {
      headers["Sec-Fetch-Dest"] = "document";
    }, "ambiguous"],
    ["ordinary with an invalid mixed-case destination value", "ordinary", headers => {
      headers["SEC-FETCH-DEST"] = ["document"];
    }, "ambiguous"],
  ]) {
    await t.test(name, async t => {
      const trace = traceFixture({ frame(frame, url, observed) {
        if (url.pathname === "/fr-CA" && observed === profile) change(frame.event.request.headers);
      } });
      const run = await documentRun(t, { trace });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.observations.find(row => row.path === "/fr-CA" && row.profile === profile).worker.disposition,
        disposition);
      assert.equal(report.passed, disposition === "matched");
      assert.equal(report.closure.tail.disposition, "absent");
    });
  }
});

test("trace recovery holds when the private custody records are missing or orphaned", async t => {
  const binding = { runId: currentId, scopeSha256, sourceRevision: revision, predecessorRunId: priorRun.id,
    accountId: env.STAGING_ACCOUNT_ID, trace: true, identity: parked };
  const noStart = { binding, postAttempted: false };
  for (const [name, journals, routeInitiallyOpen = false] of [
    ["missing directory", {}],
    ["invalid retained identity", { "retained.json": { ...binding, runId: currentId + 1 } }],
    ["orphaned owned tail", {
      "retained.json": binding, "tail-owned.json": { binding, id: traceId, expiresAt: null },
    }],
    ["orphaned delete intent", { "retained.json": binding, "tail-delete.json": { binding, id: traceId } }],
    ["delete intent without an acknowledged tail", {
      "retained.json": binding, "tail-start.json": { binding, baseline: [] }, "tail-delete.json": { binding, id: traceId },
    }],
    ["stale no-start proof from another run", {
      "retained.json": binding, "tail-not-started.json": { ...noStart, binding: { ...binding, runId: currentId + 1 } },
    }],
    ["invalid no-start proof", {
      "retained.json": binding, "tail-not-started.json": { binding, postAttempted: true },
    }],
    ["no-start proof with a start intent", {
      "retained.json": binding, "tail-not-started.json": noStart, "tail-start.json": { binding, baseline: [] },
    }],
    ["no-start proof with an owned tail", {
      "retained.json": binding, "tail-not-started.json": noStart,
      "tail-owned.json": { binding, id: traceId, expiresAt: null },
    }],
    ["no-start proof with a delete intent", {
      "retained.json": binding, "tail-not-started.json": noStart, "tail-delete.json": { binding, id: traceId },
    }],
    ["orphaned route closing intent", { "retained.json": binding, "route-closing.json": binding }],
    ["valid Worker cleanup with lost tail journal", {
      "retained.json": binding, "route-opening.json": binding, "route-opened.json": binding,
    }, true],
    ["valid Worker cleanup with contradictory no-start proof", {
      "retained.json": binding, "tail-not-started.json": noStart,
      "route-opening.json": binding, "route-opened.json": binding,
    }, true],
  ]) {
    await t.test(name, async t => {
      const run = await documentRun(t, { trace: traceFixture(), routeInitiallyOpen });
      if (Object.keys(journals).length) await mkdir(dirname(run.intentFile), { mode: 0o700 });
      for (const [file, data] of Object.entries(journals)) {
        await writeFile(join(dirname(run.intentFile), file), JSON.stringify(data), { mode: 0o600 });
      }
      const report = await run.run("close-trace", traceFlags);
      assert.deepEqual(run.writes, routeInitiallyOpen ? [false] : []);
      if (routeInitiallyOpen) {
        assert.equal(report.closure.worker.parkedVerified, true);
        assert.equal(run.isEnabled(), false);
      }
      assert.equal(report.passed, false);
      assert.equal(report.closure?.tail.disposition, "unconfirmed");
      assert.ok(!run.controlAttempts.some(({ url }) => url.startsWith(script + "/tails")));
      if (!journals["retained.json"] || name === "invalid retained identity") {
        assert.deepEqual(run.controlAttempts, []);
        assert.deepEqual(run.healthReads, []);
        assert.equal(report.closure.worker.parkedVerified, false);
      }
    });
  }
});

test("tail recovery requires affirmative run-bound no-start proof", async t => {
  await t.test("losing the start record cannot clear an unacknowledged POST", async t => {
    let unacknowledgedTailListed = false;
    const trace = traceFixture({ failStart: true, list: (_actions, ownsTail) => {
      unacknowledgedTailListed = ownsTail;
      return Response.json({ success: true, result: ownsTail ? [{ id: traceId }] : [] });
    } });
    const run = await documentRun(t, { trace });
    const initial = await run.run("trace-documents", traceFlags);
    assert.equal(initial.passed, false);
    assert.equal(initial.closure.tail.disposition, "unconfirmed");
    assert.equal(unacknowledgedTailListed, true);
    assert.deepEqual(trace.actions, ["GET", "POST", "GET"]);
    const directory = dirname(run.intentFile);
    await rm(join(directory, "tail-start.json"));
    assert.deepEqual(await readdir(directory), ["retained.json"]);

    const recovery = await run.run("close-trace", traceFlags);
    assert.equal(recovery.passed, false);
    assert.equal(recovery.closure.worker.parkedVerified, true);
    assert.equal(recovery.closure.tail.disposition, "unconfirmed");
    assert.deepEqual(trace.actions, ["GET", "POST", "GET"]);
    assert.deepEqual(run.writes, []);
  });

  await t.test("an inventory refusal can prove no POST only while its journal is intact", async t => {
    const trace = traceFixture({ list: () => Response.json({ success: false }, { status: 403 }) });
    const run = await documentRun(t, { trace });
    const initial = await run.run("trace-documents", traceFlags);
    assert.equal(initial.passed, false);
    assert.equal(initial.closure.tail.disposition, "not-started");
    const proof = join(dirname(run.intentFile), "tail-not-started.json");
    const binding = JSON.parse(await readFile(run.intentFile, "utf8"));
    assert.deepEqual(JSON.parse(await readFile(proof, "utf8")), { binding, postAttempted: false });
    assert.equal((await lstat(proof)).mode & 0o777, 0o600);

    const recovery = await run.run("close-trace", traceFlags);
    assert.equal(recovery.passed, true);
    assert.equal(recovery.closure.tail.disposition, "not-started");
    await rm(proof);
    const missingProof = await run.run("close-trace", traceFlags);
    assert.equal(missingProof.passed, false);
    assert.equal(missingProof.closure.tail.disposition, "unconfirmed");
    assert.deepEqual(trace.actions, ["GET"]);
    assert.deepEqual(run.writes, []);
  });
});

test("trace cleanup stays independently reachable and resolves only recorded effects", async t => {
  await t.test("tail cleanup after an unresolved route close", async t => {
    const trace = traceFixture();
    const run = await documentRun(t, { trace, failClose: true });
    const result = await run.run("trace-documents", traceFlags);
    assert.equal(result.passed, false);
    assert.equal(result.closure.worker.parkedVerified, false);
    assert.equal(result.closure.tail.disposition, "absent");
    assert.deepEqual(run.writes, [true, false]);
    const retry = await run.run("close-trace", traceFlags);
    assert.equal(retry.passed, false);
    assert.equal(retry.closure.tail.disposition, "absent");
    assert.deepEqual(run.writes, [true, false]);
    assert.equal(trace.actions.filter(action => action === "DELETE").length, 1);
  });
  await t.test("Worker closes independently and an uncertain DELETE is never repeated", async t => {
    const trace = traceFixture({ failDelete: true });
    const run = await documentRun(t, { trace });
    const result = await run.run("trace-documents", traceFlags);
    assert.equal(result.passed, false);
    assert.equal(result.closure.worker.parkedVerified, true);
    assert.equal(result.closure.tail.disposition, "unconfirmed");
    assert.deepEqual(run.writes, [true, false]);
    assert.equal((await run.run("close-trace", traceFlags)).closure.tail.disposition, "unconfirmed");
    assert.deepEqual(run.writes, [true, false]);
    assert.equal(trace.actions.filter(action => action === "DELETE").length, 1);
  });
  await t.test("fallback preserves the first foreign tail while deleting only the recorded ID", async t => {
    const foreignId = "2".repeat(32);
    const inventories = [];
    const trace = traceFixture({ list: (actions, ownsTail) => {
      const reads = actions.filter(action => action === "GET").length;
      if (reads === 2) return Response.json({ success: false }, { status: 503 });
      const ids = [...(reads >= 3 ? [foreignId] : []), ...(ownsTail ? [traceId] : [])];
      inventories.push(ids);
      return Response.json({ success: true, result: ids.map(id => ({ id })) });
    } });
    const run = await documentRun(t, { trace });
    const result = await run.run("trace-documents", traceFlags);
    assert.equal(result.passed, false);
    assert.equal(result.closure.worker.parkedVerified, true);
    assert.equal(result.closure.tail.disposition, "unconfirmed");
    assert.ok(!trace.actions.includes("DELETE"));
    assert.equal((await run.run("close-trace", traceFlags)).passed, true);
    assert.deepEqual(trace.actions.slice(-3), ["GET", "DELETE", "GET"]);
    assert.deepEqual(inventories, [[], [foreignId, traceId], [foreignId]]);
    assert.deepEqual(run.controlAttempts.filter(({ method }) => method === "DELETE"),
      [{ method: "DELETE", url: script + "/tails/" + traceId }]);
    assert.equal(trace.actions.filter(action => action === "POST").length, 1);
    assert.equal(trace.actions.filter(action => action === "connect").length, 1);
    assert.deepEqual(run.writes, [true, false]);
  });
  await t.test("a lost start remains unresolved without guessing the new tail identity", async t => {
    const trace = traceFixture({ failStart: true });
    const run = await documentRun(t, { trace });
    assert.equal((await run.run("trace-documents", traceFlags)).closure.tail.disposition, "unconfirmed");
    assert.equal((await run.run("close-trace", traceFlags)).closure.tail.disposition, "unconfirmed");
    assert.deepEqual(run.writes, []);
    assert.equal(trace.actions.filter(action => action === "POST").length, 1);
    assert.ok(!trace.actions.includes("DELETE"));
  });
  await t.test("an incomplete post-delete list cannot prove exact absence", async t => {
    const trace = traceFixture({ list: (actions, ownsTail) => Response.json({
      success: true, result: ownsTail ? [{ id: traceId }] : actions.includes("DELETE") ? {} : [],
    }) });
    const run = await documentRun(t, { trace });
    const report = await run.run("trace-documents", traceFlags);
    assert.equal(report.passed, false);
    assert.equal(report.closure.worker.parkedVerified, true);
    assert.equal(report.closure.tail.disposition, "unconfirmed");
    assert.equal(trace.actions.filter(action => action === "DELETE").length, 1);
  });
  for (const afterDelete of [false, true]) {
    await t.test(afterDelete ? "ranged post-delete readback cannot prove exact absence"
      : "ranged cleanup inventory cannot prove absence before deletion", async t => {
      const trace = traceFixture({ failDelete: true, list: actions => {
        const reads = actions.filter(action => action === "GET").length;
        if (reads === 1) return Response.json({ success: true, result: [] });
        if (reads === 2 && afterDelete) return Response.json({ success: true, result: [{ id: traceId }] });
        return Response.json({ success: true, result: [{ id: "2".repeat(32) }] },
          { status: 206, headers: { "Content-Range": "items 0-0/2" } });
      } });
      const run = await documentRun(t, { trace });
      const report = await run.run("trace-documents", traceFlags);
      assert.equal(report.closure.worker.parkedVerified, true);
      assert.equal(report.closure.tail.disposition, "unconfirmed");
      assert.equal(report.passed, false);
      assert.deepEqual(run.controlAttempts.filter(({ method }) => method === "DELETE"),
        afterDelete ? [{ method: "DELETE", url: script + "/tails/" + traceId }] : []);
    });
  }
  await t.test("a lost Worker open response still parks the exact Worker and removes the tail", async t => {
    const trace = traceFixture();
    const run = await documentRun(t, { trace, loseOpenResponse: true });
    const report = await run.run("trace-documents", traceFlags);
    assert.equal(report.passed, false);
    assert.equal(report.closure.worker.parkedVerified, true);
    assert.equal(report.closure.worker.openConfirmed, false);
    assert.equal(report.closure.tail.disposition, "absent");
    assert.deepEqual(run.writes, [true, false]);
    assert.deepEqual(run.documents, []);
  });
});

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
