import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    if (resource === "deployments") {
      const active = state.nextDeployments?.shift() ?? state.worker;
      return success([{ id: active.deploymentId, created_on: "2026-12-07T21:53:42Z",
        versions: [{ version_id: active.versionId, percentage: 100 }] }]);
    }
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

function scopedPredecessor(workflow, id, { head = priorRevision, opened = "success", readiness = "success", closing = "success" } = {}) {
  const isClarity = workflow === "clarity-certification.yml";
  const source = isClarity ? "clarity" : "web3forms";
  const scopeSha256 = "c".repeat(64);
  const run = { ...priorRun, id, head_sha: head, workflow_id: isClarity ? 51 : 52,
    path: ".github/workflows/" + workflow, display_title: (isClarity ? "Clarity staging " : "Web3Forms staging ") + scopeSha256,
    created_at: "2026-12-24T00:00:00Z", updated_at: "2026-12-24T00:02:00Z",
    conclusion: opened !== "success" || readiness !== "success" || closing !== "success" ? "failure" : "success",
  };
  const browser = readiness === "success" ? "success" : "skipped";
  const roles = [
    ...(isClarity ? [["Upload controlled Clarity preparation proof", "success"]] :
      [["Prepare staging artifact", "success"], ["Test generated staging site in Workerd", "success"]]),
    ["Deploy closed Worker", "success"], ["Upload parked Worker identity", "success"],
    ["Open protected Worker route", opened], ["Verify protected readiness", readiness],
    [isClarity ? "Test protected Clarity journey" : "Test protected staging site", browser],
    ["Record protected browser outcomes", browser], ["Close protected Worker route", closing],
    ["Verify closed anonymous access", "success"], ["Upload staging closure evidence", "success"],
    ["Upload protected staging receipt", browser],
    ...(isClarity ? [["Report protected traffic checkpoint", readiness === "success" ? "success" : "skipped"]] : []),
  ];
  const descriptor = { runId: id, headSha: head, jobId: id + 1000,
    parkedArtifact: { id: id + 2000, sha256: "1".repeat(64) }, closureArtifact: { id: id + 3000, sha256: "2".repeat(64) } };
  const parked = identity(head, previousWorker);
  const closure = { ...parked, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus: 403,
    ...(opened === "failure" ? { openingDisposition: { runId: id, revision: head, scopeSha256, outcome: "refused-before-opening" } } : {}) };
  const jobs = { total_count: 1, jobs: [{ id: descriptor.jobId, run_id: id, name: "verify-and-deploy", head_sha: head, run_attempt: 1,
    status: "completed", conclusion: run.conclusion, steps: roles.map(([name, conclusion], index) => ({
      name, conclusion, status: "completed", number: index + 1,
    })) }] };
  const approvals = [{ state: "approved", user: { id: 61 }, environments: [{ id: 71, name }] }];
  const definition = { state: "active", path: run.path, id: run.workflow_id };
  const archives = [
    [source + "-staging-parked-worker-identity", "worker-identity.json", false, descriptor.parkedArtifact.id, descriptor.parkedArtifact.sha256],
    [source + "-staging-closure", "closure-receipt.json", false, descriptor.closureArtifact.id, descriptor.closureArtifact.sha256],
  ];
  const evidence = {
    readRun(id) { assert.equal(id, String(run.id)); return run; },
    readWorkflow(selected) { assert.equal(selected, workflow); return definition; },
    readAttemptJobs(id, attempt) { assert.equal(id, run.id); assert.equal(attempt, 1); return jobs; },
    readApprovals(id) { assert.equal(id, run.id); return approvals; },
    requireAncestor(selected) { return selected === head; },
    readArtifact(observed, ...requested) {
      assert.equal(observed, run);
      if (requested[0] === archives[0][0]) { assert.deepEqual(requested, archives[0]); return parked; }
      assert.deepEqual(requested, archives[1]);
      return closure;
    },
  };
  const dispatch = { descriptor, predecessorWorkflow: workflow, predecessorEvidence: JSON.stringify(descriptor), revision,
    before: Date.parse("2026-12-24T00:03:00Z"), currentRunId: id + 1, scopeSha256: "d".repeat(64), reviewerId: 61, environmentId: 71 };
  return { dispatch, evidence, run, jobs, approvals, parked, closure };
}

test("a scoped Web3Forms run uses a verified Clarity or later compatible Web3Forms pair", async () => {
  for (const [workflow, id, scenario] of [
    ["clarity-certification.yml", 49000, { readiness: "failure" }],
    ["web3forms-certification.yml", 50000, {}],
    ["web3forms-certification.yml", 51000, { opened: "failure", readiness: "skipped" }],
  ]) {
    const { dispatch, evidence, parked } = scopedPredecessor(workflow, id, scenario);
    const cf = cloudflare();
    assert.deepEqual(await cf.worker.admit(evidence, dispatch), parked);
    assert.deepEqual(cf.writes, []);
    assert.equal(cf.requests.length, 1);
  }
});

test("the scoped pair refuses wrong sources, mixed identities, missing archives and unverified closure", async () => {
  for (const invalidate of [
    value => { value.dispatch.predecessorWorkflow = "clarity-certification.yml"; },
    value => { value.run.display_title = "Web3Forms certification"; },
    value => { value.run.display_title = "Web3Forms staging " + value.dispatch.scopeSha256; },
    value => { value.approvals[0].user.id++; },
    value => { value.jobs.jobs[0].steps.find(step => step.name === "Close protected Worker route").conclusion = "skipped"; },
    value => { value.closure.worker = deployedWorker; },
    value => { value.closure.openingDisposition.runId++; },
    value => { value.evidence.readArtifact = () => { throw new Error("Expired archive"); }; },
  ]) {
    const source = scopedPredecessor("web3forms-certification.yml", 51099, { opened: "failure", readiness: "skipped" });
    invalidate(source);
    const cf = cloudflare();
    await assert.rejects(cf.worker.admit(source.evidence, source.dispatch), predecessorError);
    assert.deepEqual(cf.writes, []);
    assert.deepEqual(cf.requests, []);
  }
  const source = scopedPredecessor("web3forms-certification.yml", 51201);
  const cf = cloudflare();
  cf.state.worker = deployedWorker;
  await assert.rejects(cf.worker.admit(source.evidence, source.dispatch));
  assert.deepEqual(cf.writes, []);
  assert.deepEqual(cf.requests, []);
});

test("the structured deployment only retries an exact stale pair and confirms the new readback", async () => {
  for (const stale of [
    [previousWorker, deployedWorker],
    [previousWorker, previousWorker, previousWorker],
    [{ ...deployedWorker, deploymentId: previousWorker.deploymentId }, deployedWorker],
    [deployedWorker, { ...deployedWorker, deploymentId: "55555555-5555-4555-8555-555555555555" }],
  ]) {
    const cf = cloudflare();
    cf.state.worker = deployedWorker;
    cf.state.nextDeployments = [...stale];
    const output = deployOutput(deployedWorker.versionId);
    if (stale[0] === previousWorker && stale[1] === deployedWorker) {
      assert.deepEqual(await cf.worker.record(predecessor, output), deployment);
    } else {
      await assert.rejects(cf.worker.record(predecessor, output));
    }
    assert.deepEqual(cf.writes, []);
  }
  const cf = cloudflare();
  for (const corrupt of [
    "", "Current Version ID: " + deployedWorker.versionId,
    deployOutput(deployedWorker.versionId, { wrangler_environment: "production" }),
    deployOutput(deployedWorker.versionId).repeat(2),
  ]) {
    await assert.rejects(cf.worker.record(predecessor, corrupt), { code: "WEB3FORMS_STAGING_DEPLOYMENT_VERSION_OUTPUT_INVALID" });
  }
});

async function exerciseOpeningClosure(t, { scoped, attempted = false }) {
  const root = await mkdtemp(join(tmpdir(), "web3forms-opening-refusal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "web3forms-staging");
  await mkdir(directory);
  const trace = join(root, "trace.jsonl");
  const preload = join(root, "fetch.mjs");
  const source = scopedPredecessor("clarity-certification.yml", 60001);
  const scopeSha256 = "d".repeat(64);
  const current = { ...source.run, id: 60002, path: ".github/workflows/web3forms-certification.yml", workflow_id: 52,
    head_sha: revision, status: "in_progress", display_title: scoped ? "Web3Forms staging " + scopeSha256 : "Web3Forms certification" };
  const query = "/runs?event=workflow_dispatch&head_sha=" + revision + "&per_page=100";
  const github = "https://api.github.com/repos/" + repository;
  const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + "b".repeat(32) + "/workers";
  const worker = endpoint + "/scripts/" + name;
  const job = (name, id, status, steps) => ({
    id, name, status, head_sha: revision, run_id: current.id, run_attempt: 1,
    conclusion: status === "completed" ? "success" : null,
    steps: steps.map(name => ({ name, status: "completed", conclusion: "success" })),
  });
  const jobs = ["contracts", "contact-composition-and-preservation", "contact-environment-profiles"].map((group, index) =>
    job("Compiled CLI (" + group + ")", 1001 + index, "completed", [
      "Verify approved revision", "Install builder dependencies", "Build builder", "Test compiled CLI scope",
      ...(group === "contracts" ? ["Check generated certification fixture"] : []),
    ]));
  const responses = {
    [github + "/actions/runs/" + current.id]: current,
    [github + "/actions/workflows/web3forms-certification.yml"]: { id: 52, path: current.path, state: "active" },
    [github + "/actions/runs/" + current.id + "/approvals"]: source.approvals,
    [github + "/actions/workflows/web3forms-certification.yml" + query]: { total_count: 1, workflow_runs: [current] },
    [github + "/actions/workflows/clarity-certification.yml" + query]: { total_count: 0, workflow_runs: [] },
    [github + "/actions/workflows/clarity-staging-preflight-diagnostic.yml" + query]: { total_count: 0, workflow_runs: [] },
    [github + "/git/ref/heads/main"]: { ref: "refs/heads/main", object: { type: "commit", sha: "e".repeat(40) } },
    [github + "/actions/runs/" + current.id + "/attempts/1/jobs?per_page=100"]: {
      total_count: 4, jobs: [...jobs, job("verify-and-deploy", 1004, "in_progress", [])],
    },
    [endpoint + "/subdomain"]: { success: true, result: { subdomain: "qa-team" } },
    [worker]: { success: true, result: {} },
    [worker + "/deployments"]: { success: true, result: [{ id: deployment.worker.deploymentId,
      created_on: "2026-12-24T00:04:00Z", versions: [{ version_id: deployment.worker.versionId, percentage: 100 }] }] },
    [worker + "/subdomain"]: { success: true, result: { enabled: false, previews_enabled: false } },
    [worker + "/secrets"]: { success: true, result: [] },
  };
  await writeFile(preload, [
    'import { appendFileSync } from "node:fs";',
    'const { trace, responses, origin, route, attempted } = JSON.parse(process.env.WEB3FORMS_TEST_TRANSPORT);',
    'globalThis.fetch = async (target, { method = "GET", body } = {}) => {',
    '  const url = String(target);',
    '  appendFileSync(trace, JSON.stringify({ method, url }) + "\\n");',
    '  if (attempted && method === "POST" && url === route && JSON.parse(body).enabled === false && JSON.parse(body).previews_enabled === false) {',
    '    return Response.json({ success: true, result: {} });',
    '  }',
    '  if (method !== "GET") throw new Error("unexpected route mutation");',
    '  if (url === origin + "/en-CA") return new Response(null, { status: 403 });',
    '  if (!Object.hasOwn(responses, url)) throw new Error("unexpected target");',
    '  return Response.json(responses[url]);',
    '};',
  ].join("\n"), { mode: 0o600 });
  const run = (verb, extra = {}) => spawnSync(process.execPath, ["--import", preload, fileURLToPath(command), verb], {
    encoding: "utf8", timeout: 10_000,
    env: { RUNNER_TEMP: root, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_RUN_ID: String(current.id), GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: revision, EXPECTED_REVISION: revision,
      ...(scoped ? { SCOPE_SHA256: scopeSha256, PREDECESSOR_EVIDENCE: source.dispatch.predecessorEvidence } : {}),
      GITHUB_TOKEN: "synthetic-read", CLOUDFLARE_ACCOUNT_ID: "b".repeat(32),
      CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-deploy", DEPLOY_URL: origin,
      WEB3FORMS_TEST_TRANSPORT: JSON.stringify({ trace, responses, origin, route: worker + "/subdomain", attempted }), ...extra },
  });
  const path = file => join(directory, file + ".json");
  await writeFile(path("worker-identity"), JSON.stringify(deployment));
  const openingBinding = { runId: current.id, ...(scoped ? { scopeSha256 } : {}), revision };
  const readRequests = async () => (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  if (attempted) {
    await writeFile(path("opening"), JSON.stringify({ ...openingBinding, outcome: "attempted", deployment }));
    const result = run("close", { WEB3FORMS_ROUTE_OPEN_OUTCOME: "failure" });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "WEB3FORMS_STAGING_OPEN_UNCONFIRMED\n");
    const requests = await readRequests();
    assert.deepEqual(requests.filter(({ method }) => method === "POST"), [{ method: "POST", url: worker + "/subdomain" }]);
    assert.ok(requests.some(({ method, url }) => method === "GET" && url === worker + "/deployments"));
    assert.ok(requests.some(({ method, url }) => method === "GET" && url === worker + "/secrets"));
    assert.deepEqual(requests.filter(({ url }) => url.startsWith(origin)), [{ method: "GET", url: origin + "/en-CA" }]);
    for (const file of ["closed-worker", "closure-receipt"]) await assert.rejects(readFile(path(file)), { code: "ENOENT" });
    return;
  }
  const opened = run("open");
  assert.equal(opened.status, 1, opened.stderr);
  assert.equal(opened.stderr, "WEB3FORMS_STAGING_DISPATCH_INVALID\n");
  const record = JSON.parse(await readFile(path("opening"), "utf8"));
  const openingDisposition = { ...openingBinding, outcome: "refused-before-opening" };
  assert.deepEqual(record, { ...openingDisposition, deployment });
  await writeFile(path("opening"), JSON.stringify({ ...record, runId: current.id + 1 }));
  assert.equal(run("close", { WEB3FORMS_ROUTE_OPEN_OUTCOME: "failure" }).status, 1);
  await assert.rejects(readFile(path("closed-worker")), { code: "ENOENT" });
  await writeFile(path("opening"), JSON.stringify(record));
  const result = run("close", { WEB3FORMS_ROUTE_OPEN_OUTCOME: "failure" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run("closed-access").status, 0);
  const closure = JSON.parse(await readFile(path("closure-receipt"), "utf8"));
  assert.deepEqual(closure, { ...deployment, openingDisposition, workersDevEnabled: false, previewUrlsEnabled: false,
    workerSecretCount: 0, anonymousStatus: 403 });
  const requests = await readRequests();
  assert.ok(requests.every(request => request.method === "GET"));
  assert.deepEqual(requests.at(-1), { method: "GET", url: origin + "/en-CA" });
}

test("a scoped or legacy refusal before opening yields independent closure with no writes", async t => {
  await t.test("scoped input", child => exerciseOpeningClosure(child, { scoped: true }));
  await t.test("legacy input", child => exerciseOpeningClosure(child, { scoped: false }));
});

test("an ambiguous scoped opening attempts independent denial but cannot earn closure", t =>
  exerciseOpeningClosure(t, { scoped: true, attempted: true }));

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

function deployOutput(version, extra = {}) {
  return JSON.stringify({ type: "deploy", version: 1, worker_name: name, wrangler_environment: "staging", version_id: version, ...extra }) + "\n";
}

test("records the new version while parked and opens and closes only the exact deployment", async () => {
  const cf = cloudflare();
  await cf.worker.admit(evidence());
  cf.state.worker = deployedWorker;
  await assert.rejects(cf.worker.record(predecessor, deployOutput(previousWorker.versionId)));
  assert.deepEqual(await cf.worker.record(predecessor, deployOutput(deployedWorker.versionId)), deployment);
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
