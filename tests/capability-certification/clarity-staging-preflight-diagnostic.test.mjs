import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const env = {
  GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision, EXPECTED_REVISION: revision, DEPLOY_URL: origin,
  STAGING_ACCOUNT_ID: "b".repeat(32), STAGING_DEPLOYMENT_TOKEN: "credential-sentinel",
};
const priorRun = {
  id: 49571522234, head_sha: "e9b5f4c812c4042a54c15f43d1c509df98dd6d71", head_branch: "main",
  event: "workflow_dispatch", run_attempt: 1, path: ".github/workflows/clarity-certification.yml",
  status: "completed", workflow_id: 445402330, conclusion: "failure", repository: { full_name: repository },
  head_repository: { full_name: repository },
};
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
      assert.equal(id, String(priorRun.id));
      return priorRun;
    },
    async requireAncestor(head) {
      assert.equal(head, priorRun.head_sha);
      return ancestor;
    },
    async readAttemptJobs(runId, attempt) {
      assert.equal(runId, priorRun.id);
      assert.equal(attempt, 1);
      return { total_count: 1, jobs: [{ id: 152668670695, name: "verify-and-deploy",
        run_id: priorRun.id, run_attempt: 1, head_sha: priorRun.head_sha,
        status: "completed", conclusion: "failure", steps: protectedSteps,
      }] };
    },
    async readArtifact(run, name, member, revisionNamed, id, digest) {
      assert.equal(run, priorRun);
      assert.equal(revisionNamed, false);
      if (id === 16902210290) {
        assert.equal(digest, "72b15d7c64d6dc7d7730d3227bad1b4c731dffbddc6688c913fdd8e1eaf0a5ae");
        assert.equal(name, "clarity-staging-parked-worker-identity");
        assert.equal(member, "worker-identity.json");
        return parked;
      }
      assert.equal(id, 16901106514);
      assert.equal(digest, "c7cfa8bb1a8ae7a6ecc82ebdd964f208bbeb088693a4fd3726a84c440ca0aee6");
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
  assert.deepEqual(Object.keys(inputs), ["expected_revision", "inspect_provider_tag"]);
  assert.equal(inputs.inspect_provider_tag.type, "boolean");
  assert.equal(inputs.inspect_provider_tag.default, false);
  assert.notEqual(inputs.inspect_provider_tag.required, true);
  assert.equal(inputs.expected_revision.required, true);
  assert.equal(inputs.expected_revision.type, "string");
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
  assert.deepEqual(job.env, { EXPECTED_REVISION: "${{ inputs.expected_revision }}" });
  assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
  assert.equal(job.steps[0].with["fetch-depth"], 0);
  assert.equal(job.steps[0].with["persist-credentials"], false);

  const tag = job.steps.at(-1);
  const read = job.steps.at(-2);
  const check = job.steps.at(-3);
  assert.equal(tag.if, "${{ success() && inputs.inspect_provider_tag }}");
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
  assert.equal(read.if, undefined);
  assert.equal(check.if, undefined, "The current-main check must run before the credentialed step.");
  assert.equal(check["continue-on-error"], undefined);
  const earlySteps = JSON.stringify(job.steps.filter(step => step !== read));
  assert.doesNotMatch(earlySteps, /\bsecrets(?:\s|\\[nrt])*(?:\.|\[)/iu,
    "Only the diagnostic step may reference secrets.");
  assert.deepEqual(read.env, {
    DEPLOY_URL: "${{ vars.DEPLOY_URL }}",
    GITHUB_TOKEN: "${{ github.token }}",
    STAGING_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}",
    STAGING_DEPLOYMENT_TOKEN: "${{ secrets.CLOUDFLARE_DEPLOY_API_TOKEN }}",
  });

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
