import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readGitHubEvidence } from "../../scripts/observability-staging-worker.mjs";
import {
  createWeb3FormsStagingWorker,
  readWeb3FormsBrowserReport,
  readWeb3FormsBrowserResults,
  verifyWeb3FormsStagingReadiness,
} from "../../scripts/web3forms-staging.mjs";

const command = new URL("../../scripts/web3forms-staging.mjs", import.meta.url);
const repository = "Egeria-Systems/egeria-scaffold";
const name = "integration-test-deploy";
const hostname = name + ".qa-team.workers.dev";
const origin = "https://" + hostname;
const revision = "a".repeat(40);
const priorRevision = "80b0ae1cc489160694f57ce92223db3bf8fb37a9";
const priorRun = {
  id: 47917238124, path: ".github/workflows/booking-calendly-certification.yml", event: "workflow_dispatch",
  head_branch: "main", run_attempt: 1, status: "completed", conclusion: "success", head_sha: priorRevision,
  repository: { full_name: repository }, head_repository: { full_name: repository },
};
const previousWorker = {
  name, deploymentId: "11111111-1111-4111-8111-111111111111", versionId: "22222222-2222-4222-8222-222222222222",
};
const deployedWorker = {
  name, deploymentId: "33333333-3333-4333-8333-333333333333", versionId: "44444444-4444-4444-8444-444444444444",
};
const identity = (headSha, worker) => ({ headSha, hostname, environment: name, identityKnown: true, worker });
const predecessor = identity(priorRevision, previousWorker);
const deployment = identity(revision, deployedWorker);
const parkedArtifact = ["booking-calendly-parked-worker-identity", "worker-identity.json", false, 16107973993];
const closureArtifact = ["booking-calendly-staging-closure", "closure-receipt.json", false, 16107762964];
const predecessorError = { code: "WEB3FORMS_STAGING_PREDECESSOR_INVALID" };

function evidence({ run, parked, closure, missing, ancestral = true } = {}) {
  const artifacts = [];
  return {
    artifacts,
    async readRun(id) {
      assert.equal(String(id), String(priorRun.id));
      return { ...priorRun, ...run };
    },
    async requireAncestor(head) { return ancestral && head === priorRevision; },
    async readArtifact(actualRun, ...artifact) {
      assert.equal(actualRun.id, priorRun.id);
      artifacts.push(artifact);
      if (artifact[0] === missing) throw new Error("Synthetic missing or expired archive");
      if (artifact[0] === parkedArtifact[0]) return { ...predecessor, ...parked };
      assert.equal(artifact[0], closureArtifact[0]);
      return {
        ...predecessor, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0,
        anonymousStatus: 403, ...closure,
      };
    },
  };
}

function cloudflare() {
  const state = {
    worker: previousWorker, route: { enabled: false, previews_enabled: false }, secrets: [],
    anonymousStatus: 403, accountSubdomain: "qa-team", openResponseLost: false,
  };
  const writes = [];
  const requests = [];
  const accountId = "b".repeat(32);
  const deploymentToken = "synthetic-worker-token";
  const success = result => Response.json({ success: true, result });
  const controlPlaneFetch = async (url, options) => {
    const { origin: apiOrigin, pathname } = new URL(url);
    assert.equal(apiOrigin, "https://api.cloudflare.com");
    assert.ok(pathname.startsWith("/client/v4/accounts/" + accountId + "/workers/"));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + deploymentToken);
    if (pathname.endsWith("/workers/subdomain")) return success({ subdomain: state.accountSubdomain });
    const resource = pathname.split("/").at(-1);
    if (options.method === "POST") {
      assert.equal(resource, "subdomain");
      const update = JSON.parse(options.body);
      writes.push(update);
      if (update.enabled && state.openResponseLost) {
        state.pendingOpen = update;
        throw new DOMException("Timeout", "TimeoutError");
      }
      state.route = update;
      return success({});
    }
    if (resource === "subdomain") return success(state.route);
    if (resource === "secrets") return success(state.secrets);
    if (resource === "deployments") return success([{
      id: state.worker.deploymentId, created_on: "2026-12-07T21:53:42Z",
      versions: [{ version_id: state.worker.versionId, percentage: 100 }],
    }]);
    assert.equal(resource, name);
    return success({});
  };
  const anonymousFetch = async (url, options) => {
    requests.push({ url: String(url), headers: new Headers(options.headers), redirect: options.redirect });
    return new Response(null, { status: state.anonymousStatus });
  };
  return {
    state, writes, requests,
    settleLateOpen() {
      assert.ok(state.pendingOpen);
      state.route = state.pendingOpen;
    },
    worker: createWeb3FormsStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch, anonymousFetch }),
  };
}

test("admits only the exact successful Calendly run and its unique closed records before any Worker write", async () => {
  const cf = cloudflare();
  const source = evidence();
  assert.deepEqual(await cf.worker.admit(source), predecessor);
  assert.deepEqual(source.artifacts, [parkedArtifact, closureArtifact]);
  assert.deepEqual(cf.writes, []);
  assert.equal(cf.requests.length, 1);
  assert.equal(cf.requests[0].url, origin + "/en-CA");
  assert.equal(cf.requests[0].redirect, "error");
  assert.equal(cf.requests[0].headers.has("CF-Access-Client-Id"), false);
});

test("rejects run provenance, missing proofs and mutually inconsistent closure without effects", async () => {
  for (const override of [
    { run: { id: 47917238125 } }, { run: { event: "push" } }, { run: { run_attempt: 2 } },
    { run: { path: "other.yml" } }, { run: { head_branch: "topic" } }, { run: { status: "in_progress" } },
    { run: { conclusion: "failure" } }, { run: { head_sha: revision } }, { ancestral: false },
    { run: { repository: { full_name: "another/repo" } } },
    { run: { head_repository: { full_name: "another/repo" } } }, { missing: parkedArtifact[0] },
    { missing: closureArtifact[0] }, { parked: { hostname: "other.example" } },
    { closure: { worker: deployedWorker } }, { closure: { workerSecretCount: 1 } },
    { closure: { workersDevEnabled: true } }, { closure: { previewUrlsEnabled: true } },
    { closure: { anonymousStatus: 200 } }, { closure: { anonymousStatus: 302 } },
  ]) {
    const cf = cloudflare();
    await assert.rejects(cf.worker.admit(evidence(override)), predecessorError);
    assert.deepEqual(cf.writes, []);
    assert.deepEqual(cf.requests, []);
  }
});

test("native GitHub evidence refuses a replaced, duplicate or expired artifact without requesting an archive", async context => {
  const original = {
    name: parkedArtifact[0], id: parkedArtifact[3], expired: false,
    workflow_run: { id: priorRun.id, head_sha: priorRevision, head_branch: "main" },
  };
  const cf = cloudflare();
  let artifactList;
  const fetch = context.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://api.github.com");
    assert.equal(options.headers.Authorization, "Bearer synthetic-github-token");
    assert.equal(target.searchParams.get("name"), parkedArtifact[0]);
    assert.ok(target.pathname.endsWith("/runs/" + priorRun.id + "/artifacts"));
    return Response.json({ total_count: artifactList.length, artifacts: artifactList });
  });
  const reader = readGitHubEvidence("synthetic-github-token", "/unused");
  const adapter = {
    readRun: async () => priorRun, requireAncestor: async () => true, readArtifact: reader.readArtifact,
  };
  for (const candidates of [[{ ...original, id: original.id + 1 }], [original, original], [{ ...original, expired: true }]]) {
    artifactList = candidates;
    await assert.rejects(cf.worker.admit(adapter), predecessorError);
  }
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(cf.writes, []);
});

test("the native archive redirect drops the GitHub authorization header", async context => {
  const cf = cloudflare();
  const archive = "https://artifact-storage.example/one";
  const fetch = context.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (target.href === archive) {
      assert.equal(options.headers, undefined);
      return new Response(null, { status: 404 });
    }
    assert.equal(target.origin, "https://api.github.com");
    assert.equal(options.headers.Authorization, "Bearer synthetic-github-token");
    if (target.pathname.endsWith("/artifacts/" + parkedArtifact[3] + "/zip")) {
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: 302, headers: { Location: archive } });
    }
    assert.equal(target.searchParams.get("name"), parkedArtifact[0]);
    return Response.json({ total_count: 1, artifacts: [{
      name: parkedArtifact[0], id: parkedArtifact[3], expired: false,
      workflow_run: { id: priorRun.id, head_sha: priorRevision, head_branch: "main" },
    }] });
  });
  const reader = readGitHubEvidence("synthetic-github-token", "/unused");
  await assert.rejects(cf.worker.admit({
    readRun: async () => priorRun, requireAncestor: async () => true, readArtifact: reader.readArtifact,
  }), predecessorError);
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(cf.writes, []);
});

test("same-run admission refuses a live replacement, enabled route, bound secret, wrong account and anonymous 200", async () => {
  for (const state of [
    { worker: deployedWorker }, { route: { enabled: true, previews_enabled: false } },
    { route: { enabled: false, previews_enabled: true } }, { secrets: [{ name: "UNEXPECTED" }] },
    { accountSubdomain: "different" }, { anonymousStatus: 200 },
  ]) {
    const cf = cloudflare();
    Object.assign(cf.state, state);
    await assert.rejects(cf.worker.admit(evidence()));
    assert.deepEqual(cf.writes, []);
  }
});

test("records the new version while parked and opens and closes only the exact deployment", async () => {
  const cf = cloudflare();
  await cf.worker.admit(evidence());
  cf.state.worker = deployedWorker;
  await assert.rejects(cf.worker.record(predecessor, "Current Version ID: " + previousWorker.versionId + "\n"));
  assert.deepEqual(await cf.worker.record(predecessor, "Current Version ID: " + deployedWorker.versionId + "\n"), deployment);
  await cf.worker.open(deployment);
  await cf.worker.close(deployment, true);
  assert.deepEqual(cf.writes, [
    { enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: false },
  ]);
  assert.deepEqual(cf.state.route, { enabled: false, previews_enabled: false });
});

test("an ambiguous open attempts closure but a late open cannot be certified closed", async () => {
  const cf = cloudflare();
  cf.state.worker = deployedWorker;
  cf.state.openResponseLost = true;
  await assert.rejects(cf.worker.open(deployment));
  await assert.rejects(cf.worker.close(deployment, false), { code: "WEB3FORMS_STAGING_OPEN_UNCONFIRMED" });
  assert.deepEqual(cf.writes, [
    { enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: false },
  ]);
  cf.settleLateOpen();
  assert.equal(cf.state.route.enabled, true);
});

test("closing cannot mutate a replacement Worker or certify unexpected secrets", async () => {
  const cf = cloudflare();
  await assert.rejects(cf.worker.close(deployment, true));
  assert.deepEqual(cf.writes, []);
  cf.state.worker = deployedWorker;
  cf.state.secrets = [{ name: "UNEXPECTED" }];
  await assert.rejects(cf.worker.close(deployment, true));
  assert.deepEqual(cf.writes, [{ enabled: false, previews_enabled: false }]);
});

const readyInput = { origin, revision, identity: deployment, clientId: "synthetic-id", clientSecret: "synthetic-secret" };
const html = "<html><head><title>Web3Forms Certification</title></head><body>Controlled site</body></html>";
function htmlResponse(body = html, contentType = "text/html; charset=utf-8") {
  return new Response(body, { status: 200, headers: { "Content-Type": contentType } });
}

test("site readiness uses one canonical locale and credentials only for authorized HTML", async () => {
  const authorization = [];
  const result = await verifyWeb3FormsStagingReadiness(readyInput, {
    async request(url, options) {
      assert.equal(String(url), origin + "/en-CA");
      assert.equal(options.redirect, "error");
      const headers = new Headers(options.headers);
      const access = headers.has("CF-Access-Client-Id");
      authorization.push(access);
      if (!access) {
        assert.equal(headers.has("CF-Access-Client-Secret"), false);
        return new Response(null, { status: 403 });
      }
      assert.equal(headers.get("CF-Access-Client-Id"), readyInput.clientId);
      assert.equal(headers.get("CF-Access-Client-Secret"), readyInput.clientSecret);
      return htmlResponse();
    },
    wait: async () => {},
  });
  assert.deepEqual(authorization, [false, true, false]);
  assert.deepEqual(result, { anonymousStatus: 403, authorizedStatus: 200, versionId: deployedWorker.versionId });
});

test("site readiness refuses anonymous access before or after authenticated HTML", async () => {
  for (const allowedAt of [1, 3]) {
    let requests = 0;
    await assert.rejects(verifyWeb3FormsStagingReadiness(readyInput, {
      async request(_url, options) {
        requests++;
        if (requests === allowedAt) return new Response(null, { status: 200 });
        if (new Headers(options.headers).has("CF-Access-Client-Id")) return htmlResponse();
        return new Response(null, { status: 403 });
      },
      wait: async () => {},
    }), { code: "WEB3FORMS_STAGING_ANONYMOUS_ALLOWED" });
    assert.equal(requests, allowedAt);
  }
});

test("site readiness bounds redirects, unexpected content and a missing title", async () => {
  for (const response of [
    () => new Response(null, { status: 302, headers: { Location: "https://other.example" } }),
    () => htmlResponse(html, "application/json"),
    () => htmlResponse("<html><head><title>Another site</title></head></html>"),
    () => htmlResponse("x".repeat(512 * 1024) + html),
  ]) {
    let attempts = 0;
    await assert.rejects(verifyWeb3FormsStagingReadiness(readyInput, {
      async request(_url, options) {
        if (!new Headers(options.headers).has("CF-Access-Client-Id")) return new Response(null, { status: 403 });
        attempts++;
        return response();
      },
      wait: async () => {},
    }), { code: "WEB3FORMS_STAGING_READINESS_UNVERIFIED" });
    assert.equal(attempts, 8);
  }
  for (const input of [{ clientSecret: "" }, { identity: predecessor }, { origin: "https://outside.example" }]) {
    let requests = 0;
    await assert.rejects(verifyWeb3FormsStagingReadiness({ ...readyInput, ...input }, {
      async request() { requests++; return htmlResponse(); }, wait: async () => {},
    }));
    assert.equal(requests, 0);
  }
});

test("the command validates only the reviewed first-attempt main dispatch and a complete Access pair", () => {
  const env = {
    PATH: process.env.PATH, GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision, EXPECTED_REVISION: revision,
    DEPLOY_URL: origin, RUNNER_TEMP: "/isolated-temp", CF_ACCESS_CLIENT_ID: "id", CF_ACCESS_CLIENT_SECRET: "secret",
  };
  const validate = (extra = {}, args = ["validate"]) =>
    spawnSync(process.execPath, [fileURLToPath(command), ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  assert.equal(validate().status, 0);
  for (const extra of [
    { GITHUB_REPOSITORY: "other/repo" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/heads/topic" }, { EXPECTED_REVISION: priorRevision }, { GITHUB_SHA: "invalid" },
    { DEPLOY_URL: origin + "/" }, { RUNNER_TEMP: "relative" }, { CF_ACCESS_CLIENT_SECRET: "" },
  ]) {
    const rejected = validate(extra);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /^WEB3FORMS_STAGING_[A-Z_]+\n$/u);
  }
  assert.equal(validate({}, ["validate", "extra"]).status, 1);
});

const counts = {
  "web3forms-contact.spec.ts": 7, "site-quality.spec.ts": 7,
  "site-routing.spec.ts": 2, "multilingual-routing.spec.ts": 2,
};
function browserReport() {
  const response = { status: "passed", retry: 0, stdout: ["PRIVATE_FIXTURE_DATA"] };
  return {
    stats: { expected: 18, skipped: 0, unexpected: 0, flaky: 0 },
    errors: [],
    suites: Object.entries(counts).map(([file, count]) => ({
      file: "tests/e2e/" + file,
      specs: [],
      suites: [{ specs: Array.from({ length: count }, (_, index) => ({
        file: "tests/e2e/" + file, title: "Synthetic case " + index,
        tests: [{ projectName: "chromium", expectedStatus: "passed", status: "expected", results: [{ ...response }] }],
      })) }],
    })),
  };
}

test("the browser receipt requires every selected case and stores only scoped counts", () => {
  const receipt = readWeb3FormsBrowserResults(browserReport());
  assert.deepEqual(receipt, { passed: 18, files: counts, providerMode: "intercepted", liveProviderSubmitted: false });
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE_FIXTURE_DATA|tests\/e2e/u);
});

test("the owning report reader bounds even syntactically valid native browser JSON", async context => {
  const directory = await mkdtemp(join(tmpdir(), "web3forms-browser-report-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const reportPath = join(directory, "report.json");
  await writeFile(reportPath, JSON.stringify(browserReport()));
  assert.equal((await readWeb3FormsBrowserReport(reportPath)).passed, 18);
  await writeFile(reportPath, JSON.stringify({ ...browserReport(), padding: "x".repeat(1024 * 1024) }));
  await assert.rejects(readWeb3FormsBrowserReport(reportPath), { code: "WEB3FORMS_STAGING_EVIDENCE_INVALID" });
});

test("skipping an expected case, reporting a retry or adding another suite cannot yield a receipt", () => {
  for (const alter of [
    report => { report.stats.skipped = 1; },
    report => { report.suites[0].suites[0].specs.pop(); },
    report => { report.suites[0].suites[0].specs[0].tests[0].results[0].status = "skipped"; },
    report => { report.suites[0].suites[0].specs[0].tests[0].results[0].retry = 1; },
    report => { report.suites[0].suites[0].specs[0].tests[0].results.push({ status: "passed", retry: 1 }); },
    report => { report.suites[0].suites[0].specs[0].file = "tests/e2e/unknown.spec.ts"; },
    report => { report.suites[0].suites[0].specs[0].title = report.suites[0].suites[0].specs[1].title; },
  ]) {
    const report = browserReport();
    alter(report);
    assert.throws(() => readWeb3FormsBrowserResults(report), { code: "WEB3FORMS_STAGING_BROWSER_EVIDENCE_INVALID" });
  }
});
