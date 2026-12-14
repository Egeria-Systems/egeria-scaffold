import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { clarityStagingPredecessor } from "../../scripts/clarity-staging.mjs";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const repository = "Egeria-Systems/egeria-scaffold";
const workflow = "clarity-certification.yml";
const environment = "integration-test-deploy";
const revision = "a".repeat(40);
const runId = 3120;
const reviewerId = 121;
const environmentId = 401;
const now = Date.parse("2032-02-10T12:00:00Z");
const iso = offset => new Date(now + offset * 60_000).toISOString();
const hash = value => createHash("sha256").update(value).digest("hex");
const scopeBytes = "Approved non-production effects and resource disposition.\n";
const scopeSha256 = hash(scopeBytes);
const review = { scopeSha256, reviewerId, environmentId, reviewBy: iso(30), effectsEnd: iso(100) };
const approval = {
  user: { id: reviewerId }, environments: [{ id: environmentId, name: environment }],
  state: "approved", comment: "Approve live scope " + scopeSha256,
};

async function guard(input, reviews, at = now, runtime = {}) {
  const stub = "Date.now = () => " + at + ";\n" +
    "globalThis.fetch = async (url, options) => {\n" +
    " if (String(url) !== " + JSON.stringify("https://api.github.com/repos/" + repository + "/actions/runs/" + runId + "/approvals") +
    ' || options.redirect !== "error" || new Headers(options.headers).get("authorization") !== "Bearer guard-test-token") throw new Error("bad fetch");\n' +
    " return Response.json(" + JSON.stringify(reviews) + ");\n};";
  try {
    return await execute(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(stub),
      join(root, "scripts/verify-clarity-live-approval.mjs")], {
      env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main",
        GITHUB_SHA: revision, EXPECTED_REVISION: revision, GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: String(runId),
        GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_TOKEN: "guard-test-token", CERTIFICATION_REVIEW: input, ...runtime },
    });
  } catch (error) {
    return error;
  }
}

test("Clarity admits an exact native scope decision and preserves the manual input", async () => {
  for (const input of ["", JSON.stringify(review), JSON.stringify({ ...review, effectsEnd: iso(90) })]) {
    const result = await guard(input, [approval]);
    assert.equal(result.code ?? 0, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /guard-test-token/u);
  }
});

test("Clarity refuses a generic, mismatched or late native decision before provider access", async t => {
  const input = JSON.stringify(review);
  for (const [name, payload, reviews, at, runtime] of [
    ["generic approval", input, [{ ...approval, comment: "approved" }]],
    ["pending native decision", input, [{ ...approval, state: "pending", comment: "" }]],
    ["wrong reviewer", input, [{ ...approval, user: { id: reviewerId + 1 } }]],
    ["wrong environment", input, [{ ...approval, environments: [{ id: environmentId + 1, name: environment }] }]],
    ["conflicting reviews", input, [approval, { ...approval, state: "rejected" }]],
    ["late runner", input, [approval], now + 30 * 60_000],
    ["missing reserve", JSON.stringify({ ...review, effectsEnd: iso(89) }), [approval]],
    ["partial input", JSON.stringify({ scopeSha256 }), [approval]],
    ["rerun", input, [approval], now, { GITHUB_RUN_ATTEMPT: "2" }],
  ]) {
    await t.test(name, async () => {
      const result = await guard(payload, reviews, at, runtime);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /CLARITY_LIVE_APPROVAL_UNVERIFIED/u);
      assert.doesNotMatch(result.stderr, /guard-test-token/u);
    });
  }
});

const actorId = 120;
const workflowId = 300;
const leaseId = hash("exclusive Clarity custody");
const identitySha256 = hash("approved staging identity");
const { id: priorId, revision: priorRevision, conclusion: priorConclusion, parkedArtifact, closureArtifact } =
  clarityStagingPredecessor;
const parkedName = "clarity-staging-parked-worker-identity";
const closureName = "clarity-staging-closure";
const protectedName = "clarity-staging-receipt";
const workflowPath = ".github/workflows/" + workflow;
const runPath = "actions/runs/" + runId;
const approvalHistoryPath = runPath + "/approvals";
const apiRef = "git/ref/heads/main";
const activeStatuses = ["queued", "requested", "waiting", "in_progress", "pending"];

function inventory(type, items) {
  return { total_count: items.length, [type]: items };
}

function branchRef(sha = revision) {
  return { ref: "refs/heads/main", object: { type: "commit", sha } };
}

function run(id, head, overrides = {}) {
  return { id, path: workflowPath, workflow_id: workflowId, head_sha: head, run_attempt: 1, head_branch: "main",
    event: "workflow_dispatch", actor: { id: actorId }, repository: { full_name: repository },
    head_repository: { full_name: repository }, created_at: iso(-1), status: "completed", conclusion: "failure", ...overrides };
}

function artifact(id, name, producingRun, head, digest = "sha256:" + hash(name)) {
  return { id, name, digest, expired: false, expires_at: iso(300),
    workflow_run: { id: producingRun, head_sha: head, head_branch: "main" } };
}

function job(id, name, status, conclusion, steps = []) {
  return { id, name, status, conclusion, steps, run_id: runId, run_attempt: 1, head_sha: revision };
}

const qualification = [
  job(1, "Compiled CLI (contracts)", "completed", "success"),
  job(2, "Compiled CLI (analytics)", "completed", "success"),
];

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "live-continuation-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  const trace = join(directory, "trace.jsonl");
  const grantPath = join(directory, "grant.json");
  const scopeSource = join(directory, "scope.md");
  const stagingPath = join(directory, "staging.json");
  const requestPath = join(directory, "request.json");
  await mkdir(bin);
  const privateFile = (path, value) => writeFile(path, JSON.stringify(value) + "\n", { mode: 0o600 });
  await writeFile(trace, "", { mode: 0o600 });
  await writeFile(scopeSource, scopeBytes, { mode: 0o600 });
  await writeFile(join(bin, "gh"), "#!/usr/bin/env node\n" + [
    'const fs = require("node:fs");',
    'const args = process.argv.slice(2);',
    'const endpoint = args.at(-1);',
    'const method = args[4];',
    'const state = JSON.parse(fs.readFileSync(process.env.FAKE_GITHUB));',
    'const prefix = ' + JSON.stringify("repos/" + repository + "/") + ';',
    'const path = endpoint === "user" ? endpoint : endpoint.startsWith(prefix) ? endpoint.slice(prefix.length) : "";',
    'if (!path || args.slice(0, 4).join(" ") !== "api --hostname github.com --method") process.exit(97);',
    'const entry = { method, path };',
    'if (method === "GET" && path === "git/ref/heads/main") {',
    ' const staging = JSON.parse(fs.readFileSync(process.env.FAKE_STAGING));',
    ' entry.armed = Boolean(staging.lanes["integration-test-deploy"].lease.dispatch);',
    ' try {',
    '   entry.claimIdentity = fs.statSync(process.env.FAKE_STAGING + ".live-certification.lock", { bigint: true }).ino.toString();',
    ' } catch (error) { if (error.code !== "ENOENT") throw error; }',
    '}',
    'if (method === "POST") {',
    ' if (args.slice(5, -1).join(" ") !== "-H X-GitHub-Api-Version: 2026-03-10 --input -" || path !== ' +
      JSON.stringify("actions/workflows/" + workflow + "/dispatches") + ') process.exit(97);',
    ' entry.body = fs.readFileSync(0, "utf8");',
    ' const staging = JSON.parse(fs.readFileSync(process.env.FAKE_STAGING));',
    ' const request = JSON.parse(fs.readFileSync(process.env.FAKE_REQUEST));',
    ' entry.hold = staging.lanes["integration-test-deploy"].lease.dispatch;',
    ' entry.mirrored = JSON.stringify(entry.hold) === JSON.stringify(request.dispatch);',
    '}',
    'fs.appendFileSync(process.env.FAKE_TRACE, JSON.stringify(entry) + "\\n");',
    'if (method === "POST") { if (state.loseResponse) process.exit(58); process.stdout.write(JSON.stringify({ workflow_run_id: ' + runId + ' })); }',
    'else if (method === "GET" && args.length === 6 && Object.hasOwn(state, path)) {',
    ' const pendingUnderClaim = path === ' + JSON.stringify(runPath + "/pending_deployments") + ' &&',
    '   state.pendingUnderClaim && fs.existsSync(process.env.FAKE_STAGING + ".live-certification.lock");',
    ' const answer = pendingUnderClaim ? state.pendingUnderClaim : state[path];',
    ' const calls = fs.readFileSync(process.env.FAKE_TRACE, "utf8").split("\\n").filter(Boolean).map(JSON.parse);',
    ' const count = calls.filter(call => call.method === "GET" && call.path === path).length;',
    ' if (path === "git/ref/heads/main" && state.changeScopeOnRefRead === count) {',
    '   fs.writeFileSync(process.env.FAKE_SCOPE, "Changed effects.");',
    ' }',
    ' if (path === "git/ref/heads/main" && state.withdrawGrantOnRefRead === count) {',
    '   const staging = JSON.parse(fs.readFileSync(process.env.FAKE_STAGING));',
    '   staging.lanes["integration-test-deploy"].dispatchGrants = [];',
    '   fs.writeFileSync(process.env.FAKE_STAGING, JSON.stringify(staging));',
    ' }',
    ' if (path === "git/ref/heads/main" && state.approvalAfterPendingLookup &&',
    '   calls.some(call => call.path === ' + JSON.stringify(runPath + "/pending_deployments") + ')) {',
    '   state[' + JSON.stringify(approvalHistoryPath) + '] = state.approvalAfterPendingLookup;',
    '   fs.writeFileSync(process.env.FAKE_GITHUB, JSON.stringify(state));',
    ' }',
    ' process.stdout.write(JSON.stringify(answer.sequence ? answer.sequence[Math.min(count - 1, answer.sequence.length - 1)] : answer));',
    '} else { process.stderr.write("private fixture diagnostic"); process.exit(98); }',
  ].join("\n"), { mode: 0o700 });

  const workflowBytes = await readFile(join(root, workflowPath));
  const inputs = { certification_review: JSON.stringify(review), expected_revision: revision };
  const grant = { schemaVersion: 1, maximumDispatches: 1, workflow, case: "exercise", revision,
    workflowSha256: hash(workflowBytes), dispatcherId: actorId, identitySha256, scopeSource,
    stagingPath, startsAt: iso(-5), inputsSha256: hash(JSON.stringify(inputs)), returnRoute: "Private controller", ...review };
  const proof = { identitySha256, observedAt: iso(-2), validUntil: iso(300), source: "owner record", sha256: hash("proof") };
  const request = { schemaVersion: 1, workflow, case: "exercise", inputs,
    scope: { source: scopeSource, sha256: scopeSha256, startsAt: iso(-5), endsAt: review.effectsEnd } };
  const secrets = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]
    .map(name => ({ name, updated_at: iso(-3) }));
  const vars = [{ name: "DEPLOY_URL", value: "https://integration-test-deploy.demo.workers.dev" },
    { name: "MICROSOFT_CLARITY_PROJECT_ID", value: "project1234" }];
  const predecessorArtifacts = [parkedArtifact, closureArtifact].map(({ id, name, digest }) =>
    artifact(id, name, priorId, priorRevision, "sha256:" + digest));
  const lane = {
    identitySha256, dispatcherId: actorId, setup: proof,
    lease: { ...proof, id: leaseId, state: "held", scopeSha256 },
    protection: { reviewerId, reviewerIds: [reviewerId], preventSelfReview: false, canAdminsBypass: false,
      source: "owner protection review", selfReviewDisposition: "initiator is ineligible to approve" },
    secrets: Object.fromEntries(secrets.map(slot => [slot.name, { ...proof, updatedAt: slot.updated_at }])),
    variables: Object.fromEntries(vars.map(slot => [slot.name, hash(slot.value)])),
    evidence: { "clarity-settings": proof, "clarity-closure": { ...proof, runs: [
      { id: priorId, workflow, revision: priorRevision, conclusion: priorConclusion,
        artifacts: predecessorArtifacts.map(({ id, name, digest }) => ({ id, name, digest })) },
    ] } },
  };
  const env = { id: environmentId, name: environment };
  const hosted = {
    [apiRef]: branchRef(),
    ["contents/" + workflowPath + "?ref=" + revision]: { type: "file", path: workflowPath,
      size: workflowBytes.length, encoding: "base64", content: workflowBytes.toString("base64") },
    ["actions/workflows/" + workflow]: { id: workflowId, path: workflowPath, state: "active" },
    user: { id: actorId },
    ["environments/" + environment]: { ...env, can_admins_bypass: false,
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      protection_rules: [{ type: "required_reviewers", prevent_self_review: false,
        reviewers: [{ type: "User", reviewer: { id: reviewerId } }] }, { type: "branch_policy" }] },
    ["environments/" + environment + "/deployment-branch-policies?per_page=100"]:
      inventory("branch_policies", [{ type: "branch", name: "main" }]),
    ["environments/" + environment + "/secrets?per_page=100"]: inventory("secrets", secrets),
    ["environments/" + environment + "/variables?per_page=100"]: inventory("variables", vars),
    ["actions/runs/" + priorId]: run(priorId, priorRevision, { conclusion: priorConclusion }),
    ["actions/runs/" + priorId + "/artifacts?per_page=100"]: inventory("artifacts", predecessorArtifacts),
    ["compare/" + priorRevision + "..." + revision + "?per_page=1"]: {
      status: "ahead", ahead_by: 1, behind_by: 0, merge_base_commit: { sha: priorRevision },
    },
  };

  function exposeRun(status, jobs, reviewHistory = [], artifacts = [], overrides = {}) {
    const activeRun = run(runId, revision, { status, conclusion: null, ...overrides });
    hosted[runPath] = activeRun;
    hosted[approvalHistoryPath] = reviewHistory;
    hosted[runPath + "/pending_deployments"] = status === "waiting" ?
      [{ environment: env, reviewers: [{ type: "User", reviewer: { id: reviewerId } }] }] : [];
    hosted[runPath + "/jobs?filter=latest&per_page=100"] = inventory("jobs", jobs);
    hosted[runPath + "/attempts/1/jobs?per_page=100"] = inventory("jobs", jobs);
    hosted[runPath + "/artifacts?per_page=100"] = inventory("artifacts", artifacts);
    for (const state of activeStatuses) {
      hosted["actions/runs?event=workflow_dispatch&status=" + state + "&per_page=100"] =
        inventory("workflow_runs", status === state ? [activeRun] : []);
    }
  }

  async function saveGrant() {
    await privateFile(grantPath, grant);
    lane.dispatchGrants = [{ ...proof, source: grantPath, sha256: hash(await readFile(grantPath)),
      revision, workflow, case: "exercise", workflowSha256: grant.workflowSha256,
      scopeSha256, dispatcherId: actorId, startsAt: iso(-5), inputDigests: { certification_review: hash(inputs.certification_review) } }];
    await privateFile(stagingPath, { schemaVersion: 1, lanes: { [environment]: lane } });
  }
  await saveGrant();
  await privateFile(requestPath, request);
  exposeRun("queued", []);
  for (const status of activeStatuses) {
    hosted["actions/runs?event=workflow_dispatch&status=" + status + "&per_page=100"] = inventory("workflow_runs", []);
  }

  let invocation = 0;
  async function invoke({ send = false, at = now, index = stagingPath, continuation = true, preload = "" } = {}) {
    const schedule = join(directory, "github-" + ++invocation + ".json");
    await privateFile(schedule, hosted);
    const program = continuation ? "continue-live-test.mjs" : "prepare-live-test.mjs";
    const setup = "Date.now = () => " + at + ";\n" + preload;
    const args = ["--import", "data:text/javascript," + encodeURIComponent(setup),
      join(root, "scripts", program), "--request", requestPath, "--staging", index];
    if (send) args.push("--dispatch");
    let result;
    try {
      result = await execute(process.execPath, args, { cwd: directory, env: { ...process.env,
        PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
        FAKE_GITHUB: schedule, FAKE_TRACE: trace, FAKE_STAGING: index, FAKE_REQUEST: requestPath, FAKE_SCOPE: scopeSource } });
    } catch (error) {
      result = error;
    }
    assert.equal(result.stderr, "", result.stderr);
    assert.doesNotMatch(result.stdout, /private fixture diagnostic|integration-test-deploy\.demo|Private controller|scope\.md/u);
    return JSON.parse(result.stdout);
  }
  const calls = async () => (await readFile(trace, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const reviewNotices = async () => (await readdir(join(directory, ".staging.json.live-certification")))
    .filter(name => name.endsWith(".review.json"));
  return { directory, requestPath, stagingPath, hosted, lane, exposeRun, invoke, calls, grant, scopeSource, saveGrant,
    privateFile, reviewNotices };
}

test("one dispatch is armed before sending and one native review resumes across independent ticks", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke()).status, "ready_to_queue");
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
  // A second controller shares the same custody. Only one of them may send.
  const before = await readdir(current.directory);
  const results = await Promise.all([current.invoke({ send: true }), current.invoke({ send: true })]);
  assert.equal(results.filter(result => result.status === "dispatched").length, 1, JSON.stringify(results));
  const newSnapshots = (await readdir(current.directory)).filter(name => name.startsWith("github-") && !before.includes(name));
  assert.equal(newSnapshots.length, 2);
  const sends = (await current.calls()).filter(call => call.method === "POST");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].mirrored, true);
  assert.match(sends[0].hold.approvalKey, /^[a-f0-9]{64}$/u);
  assert.equal(sends[0].hold.runId, undefined);
  assert.deepEqual(JSON.parse(sends[0].body), { ref: "main", inputs: { certification_review: JSON.stringify(review), expected_revision: revision } });

  // Restore an interrupted final mirror from the durable response without sending again.
  const request = JSON.parse(await readFile(current.requestPath, "utf8"));
  delete request.dispatch.runId;
  await current.privateFile(current.requestPath, request);
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  const pending = await current.invoke({ send: true });
  assert.equal(pending.status, "awaiting_environment_review", JSON.stringify(pending));
  assert.equal(pending.notification, "new");
  assert.equal(pending.comment, approval.comment);
  const following = await current.invoke();
  assert.equal(following.reviewKey, pending.reviewKey);
  assert.equal(following.notification, "existing");
  const expired = await current.invoke({ at: now + 30 * 60_000 });
  assert.equal(expired.status, "review_cutoff_passed");
  assert.equal(expired.reviewUrl, undefined);
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)],
    [{ ...approval, state: "rejected" }]);
  assert.equal((await current.invoke()).status, "review_rejected");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)], [approval]);
  assert.equal((await current.invoke()).status, "observing");
  current.exposeRun("in_progress", [...qualification, job(3, "verify-and-deploy", "in_progress", null)], [approval]);
  assert.equal((await current.invoke()).review, "approved");
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("the final main read follows the durable intent under the dispatch claim", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  const outgoing = await current.calls();
  const postIndex = outgoing.findIndex(call => call.method === "POST");
  const lastMain = outgoing.slice(0, postIndex).filter(call => call.path === apiRef).at(-1);
  const preparation = outgoing.slice(0, postIndex).find(call => call.path === apiRef && !call.armed && call.claimIdentity);
  assert.ok(preparation, "preparation must read main under the staging claim");
  assert.ok(lastMain.armed, "final main read must follow the saved intent");
  assert.equal(lastMain.claimIdentity, preparation.claimIdentity, "the claim must remain held from preparation through the final main read");
});

test("rejects a request or index without space for the receipt before recording intent", async t => {
  for (const file of ["requestPath", "stagingPath"]) {
    await t.test(file, async t => {
      const current = await fixture(t);
      const target = current[file];
      const padded = { ...JSON.parse(await readFile(target, "utf8")), fixturePadding: "" };
      const targetSize = 256 * 1024 - 190;
      const padding = targetSize - Buffer.byteLength(JSON.stringify(padded) + "\n");
      padded.fixturePadding = "é".repeat(Math.floor(padding / 2)) + "a".repeat(padding % 2);
      await current.privateFile(target, padded);
      const original = await Promise.all([readFile(current.stagingPath), readFile(current.requestPath)]);
      assert.equal(original[file === "stagingPath" ? 0 : 1].length, targetSize);
      assert.deepEqual((await current.invoke({ send: true })).blockers, ["private_record_too_large"]);
      assert.deepEqual(await Promise.all([readFile(current.stagingPath), readFile(current.requestPath)]), original);
      const digest = current.lane.dispatchGrants[0].sha256;
      await assert.rejects(readFile(join(current.directory, ".staging.json.live-certification", digest + ".intent.json")),
        { code: "ENOENT" });
      assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
    });
  }
});

test("duplicate grant digests refuse dispatch without spending the eligible entry", async t => {
  const current = await fixture(t);
  const duplicate = { ...current.lane.dispatchGrants[0], validUntil: iso(-1) };
  current.lane.dispatchGrants.push(duplicate);
  await current.privateFile(current.stagingPath, { schemaVersion: 1, lanes: { [environment]: current.lane } });
  assert.deepEqual((await current.invoke({ send: true })).blockers, ["pilot_grant_unverified"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
  assert.equal(JSON.parse(await readFile(current.requestPath, "utf8")).dispatch, undefined);
  const digest = current.lane.dispatchGrants[0].sha256;
  await assert.rejects(readFile(join(current.directory, ".staging.json.live-certification", digest + ".intent.json")),
    { code: "ENOENT" });
  current.lane.dispatchGrants.pop();
  await current.privateFile(current.stagingPath, { schemaVersion: 1, lanes: { [environment]: current.lane } });
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
});

test("a receipt without a matching hosted run preserves its ID for observation", async t => {
  for (const [name, change] of [
    ["the run is not visible yet", current => { delete current.hosted[runPath]; }],
    ["the hosted revision differs", current => { current.hosted[runPath].head_sha = "b".repeat(40); }],
  ]) {
    await t.test(name, async t => {
      const current = await fixture(t);
      change(current);
      const acknowledged = await current.invoke({ send: true });
      assert.equal(acknowledged.status, "dispatch_acknowledged", JSON.stringify(acknowledged));
      assert.equal(acknowledged.runId, runId);
      assert.equal(JSON.parse(await readFile(current.requestPath, "utf8")).dispatch.runId, runId);
      assert.deepEqual((await current.invoke({ send: true })).blockers, ["dispatch_binding_unverified"]);
      assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
      current.exposeRun("queued", []);
      assert.equal((await current.invoke()).status, "preparing");
    });
  }
});

test("a receipt path longer than readiness admits blocks before claiming the grant", async t => {
  const current = await fixture(t);
  let stagingDirectory = current.directory;
  while (stagingDirectory.length < 950) {
    stagingDirectory = join(stagingDirectory, "d".repeat(Math.min(180, 950 - stagingDirectory.length)));
  }
  await mkdir(stagingDirectory, { recursive: true, mode: 0o700 });
  const index = join(stagingDirectory, "staging.json");
  current.grant.stagingPath = index;
  await current.saveGrant();
  await current.privateFile(index, JSON.parse(await readFile(current.stagingPath, "utf8")));

  assert.deepEqual((await current.invoke({ index, send: true })).blockers, ["dispatch_receipt_unverified"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
  assert.deepEqual(await readdir(stagingDirectory), ["staging.json"]);
});

test("preparation invoked through a symlink still reports invalid arguments", async t => {
  const directory = await mkdtemp(join(tmpdir(), "prepare-live-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const alias = join(directory, "prepare.mjs");
  await symlink(join(root, "scripts/prepare-live-test.mjs"), alias);

  await assert.rejects(execute(process.execPath, [alias], { cwd: directory }), error => {
    assert.equal(error.code, 1);
    assert.deepEqual(JSON.parse(error.stdout).blockers, ["usage_invalid"]);
    return true;
  });
});

test("no guess or resend follows loss of the dispatch response", async t => {
  const current = await fixture(t);
  current.hosted.loseResponse = true;
  assert.deepEqual((await current.invoke({ send: true })).blockers, ["dispatch_delivery_unverified"]);
  assert.deepEqual((await current.invoke({ send: true })).blockers, ["dispatch_delivery_unverified"]);
  assert.deepEqual((await current.invoke({ continuation: false })).blockers, ["dispatch_intent_unresolved"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("a replacement custody period cannot spend the same grant again", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("completed", [], [], [], { conclusion: "cancelled" });
  const request = JSON.parse(await readFile(current.requestPath, "utf8"));
  delete request.dispatch;
  await current.privateFile(current.requestPath, request);
  current.lane.lease.id = hash("replacement custody period");
  await current.privateFile(current.stagingPath, { schemaVersion: 1, lanes: { [environment]: current.lane } });
  assert.deepEqual((await current.invoke({ send: true })).blockers, ["dispatch_grant_already_claimed"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("a surviving receipt blocks a duplicate dispatch even when the intent is missing", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("completed", [], [], [], { conclusion: "cancelled" });
  const request = JSON.parse(await readFile(current.requestPath, "utf8"));
  delete request.dispatch;
  await current.privateFile(current.requestPath, request);
  const digest = current.lane.dispatchGrants[0].sha256;
  await unlink(join(current.directory, ".staging.json.live-certification", digest + ".intent.json"));
  current.lane.lease.id = hash("later custody");
  await current.privateFile(current.stagingPath, { schemaVersion: 1, lanes: { [environment]: current.lane } });
  assert.deepEqual((await current.invoke({ send: true })).blockers, ["dispatch_grant_already_claimed"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("failed claim creation releases its own claim and can retry the unused dispatch", async t => {
  const current = await fixture(t);
  const claim = current.stagingPath + ".live-certification.lock";
  const preload = [
    'import fs from "node:fs/promises";',
    'import { syncBuiltinESMExports } from "node:module";',
    'const open = fs.open;',
    'fs.open = async (path, ...args) => {',
    '  const handle = await open(path, ...args);',
    '  if (path === ' + JSON.stringify(claim) + ' && args[0] === "wx") {',
    '    handle.writeFile = async () => { throw Object.assign(new Error("claim write failed"), { code: "EIO" }); };',
    '  }',
    '  return handle;',
    '};',
    'syncBuiltinESMExports();',
  ].join("\n");

  const failed = await current.invoke({ send: true, preload });
  assert.deepEqual(failed.blockers, ["private_continuation_unverified"]);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
  await assert.rejects(readFile(claim), { code: "ENOENT" });
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("review handoff requires verified approval history on both reads", async t => {
  const pending = { ...approval, user: { id: actorId }, state: "pending", comment: "" };
  for (const [name, history, status] of [
    ["unavailable initial history", undefined, "blocked"],
    ["unverified refreshed history", { sequence: [[], null] }, "blocked"],
    ["generic decision recorded for the same environment", [{ ...approval, comment: "approved" }], "blocked"],
    ["exact approval recorded during the refresh", { sequence: [[], [approval]] }, "observing"],
    ["exact pending history", [pending], "awaiting_environment_review"],
  ]) {
    await t.test(name, async t => {
      const current = await fixture(t);
      assert.equal((await current.invoke({ send: true })).status, "dispatched");
      current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
      if (history === undefined) delete current.hosted[approvalHistoryPath];
      else current.hosted[approvalHistoryPath] = history;

      const result = await current.invoke();
      assert.equal(result.status, status, JSON.stringify(result));
      if (status === "blocked") assert.deepEqual(result.blockers, ["pending_review_unverified"]);
      if (status === "observing") assert.equal(result.review, "approved");
      if (status === "awaiting_environment_review") {
        assert.equal(result.comment, approval.comment);
        assert.equal((await current.reviewNotices()).length, 1);
      } else {
        assert.equal(result.reviewUrl, undefined);
        assert.equal(result.comment, undefined);
        assert.deepEqual(await current.reviewNotices(), []);
      }
    });
  }
});

test("a decision recorded during readiness suppresses the pending handoff", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  current.hosted.approvalAfterPendingLookup = [approval];

  const result = await current.invoke();
  assert.equal(result.status, "observing", JSON.stringify(result));
  assert.equal(result.review, "approved");
  assert.equal(result.reviewUrl, undefined);
  assert.deepEqual(await current.reviewNotices(), []);
});

test("readiness refuses a changed attempt before attributing a recorded decision", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  const initialRun = current.hosted[runPath];
  const priorReads = (await current.calls()).filter(call => call.method === "GET" && call.path === runPath).length;
  current.hosted[runPath] = {
    sequence: [...Array(priorReads + 1).fill(initialRun), { ...initialRun, run_attempt: 2 }],
  };
  current.hosted.approvalAfterPendingLookup = [approval];

  const result = await current.invoke();
  assert.equal(result.status, "blocked", JSON.stringify(result));
  assert.deepEqual(result.blockers, ["dispatch_binding_unverified"]);
  assert.equal(result.review, undefined);
  assert.deepEqual(await current.reviewNotices(), []);
});

test("a lost pending deployment blocks the handoff under the claim", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  current.hosted.pendingUnderClaim = [];

  const result = await current.invoke();
  assert.equal(result.status, "blocked", JSON.stringify(result));
  assert.deepEqual(result.blockers, ["pending_review_unverified"]);
  assert.equal(result.reviewUrl, undefined);
  assert.deepEqual(await current.reviewNotices(), []);
});

test("a review cutoff during claim release suppresses the handoff and preserves the notice", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  const claim = current.stagingPath + ".live-certification.lock";
  const preload = [
    'import fs from "node:fs/promises";',
    'import { syncBuiltinESMExports } from "node:module";',
    'const unlink = fs.unlink;',
    'fs.unlink = async path => {',
    '  await unlink(path);',
    '  if (path === ' + JSON.stringify(claim) + ') Date.now = () => ' + Date.parse(review.reviewBy) + ';',
    '};',
    'syncBuiltinESMExports();',
  ].join("\n");

  const expired = await current.invoke({ preload });
  assert.equal(expired.status, "review_cutoff_passed", JSON.stringify(expired));
  assert.equal(expired.reviewUrl, undefined);
  assert.equal(expired.comment, undefined);
  assert.equal((await current.reviewNotices()).length, 1);
});

test("interrupted custody cannot publish an actionable approval handoff", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  current.exposeRun("waiting", [...qualification, job(3, "verify-and-deploy", "waiting", null)]);
  await current.privateFile(current.stagingPath + ".live-certification.lock", { owner: 123 });
  const pending = await current.invoke();
  assert.deepEqual(pending.blockers, ["dispatch_claim_held"]);
  assert.equal(pending.reviewUrl, undefined);
});

test("owner-released stale claim permits receipt recovery on the original run", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  const request = JSON.parse(await readFile(current.requestPath, "utf8"));
  delete request.dispatch.runId;
  await current.privateFile(current.requestPath, request);
  const claim = current.stagingPath + ".live-certification.lock";
  await current.privateFile(claim, { owner: 123 });
  current.exposeRun("in_progress", [...qualification, job(3, "verify-and-deploy", "in_progress", null)], [approval]);
  assert.deepEqual((await current.invoke()).blockers, ["dispatch_claim_held"]);
  assert.equal(JSON.parse(await readFile(current.requestPath, "utf8")).dispatch.runId, undefined);

  // Model the owner's verified archival of this fixture's stale claim.
  await rename(claim, claim + ".retained");
  const resumed = await current.invoke();
  assert.equal(resumed.runId, runId);
  assert.equal(resumed.status, "observing");
  assert.equal(JSON.parse(await readFile(current.requestPath, "utf8")).dispatch.runId, runId);
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

test("launch refuses an alternate index, wrong actor, changed scope, legacy grant, or moving revision", async t => {
  for (const [name, change] of [
    ["copied index", async current => {
      const index = join(current.directory, "copied.json");
      await current.privateFile(index, JSON.parse(await readFile(current.stagingPath, "utf8")));
      return { index };
    }],
    ["wrong actor", current => { current.hosted.user.id++; }],
    ["changed scope", current => writeFile(current.scopeSource, "Other effects.\n")],
    ["legacy grant", async current => { delete current.grant.maximumDispatches; await current.saveGrant(); }],
    ["inherited review input", async current => {
      const request = JSON.parse(await readFile(current.requestPath, "utf8"));
      current.lane.inputs = { [workflow]: { exercise: { certification_review: request.inputs.certification_review } } };
      delete request.inputs.certification_review;
      await current.privateFile(current.requestPath, request);
      await current.privateFile(current.stagingPath, { schemaVersion: 1, lanes: { [environment]: current.lane } });
    }],
    ["revoked grant during the final main check", current => { current.hosted.withdrawGrantOnRefRead = 5; }],
    ["changed scope file during the final main check", current => { current.hosted.changeScopeOnRefRead = 5; }],
    ["moving main after the intent", current => {
      current.hosted[apiRef] = { sequence: [branchRef(), branchRef(), branchRef(), branchRef(), branchRef("b".repeat(40))] };
    }],
  ]) {
    await t.test(name, async t => {
      const current = await fixture(t);
      const options = await change(current);
      assert.equal((await current.invoke({ ...options, send: true })).status, "blocked");
      assert.equal((await current.calls()).filter(call => call.method === "POST").length, 0);
    });
  }
});

test("recovery leaves both mirrors untouched when the receipt or original request is unverified", async t => {
  for (const caseName of ["unknown run in receipt", "replacement request"]) {
    await t.test(caseName, async t => {
      const current = await fixture(t);
      assert.equal((await current.invoke({ send: true })).status, "dispatched");
      const stage = JSON.parse(await readFile(current.stagingPath, "utf8"));
      const request = JSON.parse(await readFile(current.requestPath, "utf8"));
      const lease = stage.lanes[environment].lease;
      const receiptPath = lease.dispatch.receipt.source;
      delete lease.runId;
      delete lease.dispatch.runId;
      delete lease.dispatch.receipt;
      delete request.dispatch.runId;
      if (caseName === "unknown run in receipt") {
        const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
        await current.privateFile(receiptPath, { ...receipt, runId: 999 });
      } else {
        request.evidence = { "clarity-settings": null };
      }
      await current.privateFile(current.requestPath, request);
      await current.privateFile(current.stagingPath, stage);
      assert.deepEqual((await current.invoke()).blockers, ["dispatch_binding_unverified"]);
      assert.deepEqual(JSON.parse(await readFile(current.requestPath, "utf8")), request);
      assert.deepEqual(JSON.parse(await readFile(current.stagingPath, "utf8")), stage);
    });
  }
});

test("observation uses historical review evidence after the staging reviewer rotates", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  const stage = JSON.parse(await readFile(current.stagingPath, "utf8"));
  stage.lanes[environment].protection.reviewerId = reviewerId + 1;
  stage.lanes[environment].protection.reviewerIds = [reviewerId + 1];
  stage.lanes[environment].dispatchGrants = [];
  await current.privateFile(current.stagingPath, stage);
  current.exposeRun("in_progress", [...qualification, job(3, "verify-and-deploy", "in_progress", null)], [approval]);
  const progress = await current.invoke();
  assert.equal(progress.status, "observing", JSON.stringify(progress));
  assert.equal(progress.review, "approved");
  assert.equal((await current.calls()).filter(call => call.method === "POST").length, 1);
});

function completedSteps(browserResult = "success") {
  const values = {
    "Verify automated live approval": "success", "Deploy closed Worker": "success", "Upload parked Worker identity": "success",
    "Test protected Clarity journey": browserResult, "Close protected Worker route": "success",
    "Verify closed anonymous access": "success", "Upload staging closure evidence": "success",
    "Record protected browser outcomes": browserResult === "success" ? "success" : "skipped",
    "Upload protected staging receipt": browserResult === "success" ? "success" : "skipped",
    "Report protected traffic checkpoint": "success",
  };
  return Object.entries(values).map(([name, conclusion]) => ({ name, status: "completed", conclusion }));
}

test("terminal observation separates hosted containment, native assent and independent readback", async t => {
  const current = await fixture(t);
  assert.equal((await current.invoke({ send: true })).status, "dispatched");
  const proofs = [artifact(5, parkedName, runId, revision), artifact(6, closureName, runId, revision)];
  current.hosted[apiRef] = branchRef("b".repeat(40));
  const at = now + 120 * 60_000;

  current.exposeRun("completed", [...qualification, job(3, "verify-and-deploy", "completed", "failure", completedSteps("failure"))],
    [approval], proofs, { conclusion: "failure" });
  const contained = await current.invoke({ at });
  assert.equal(contained.phase, "reconciliation_required");
  assert.equal(contained.hostedClosure.closure.id, 6);
  assert.equal(contained.providerEvidence, "unresolved");
  assert.equal(contained.browserConclusion, "failure");
  current.hosted[runPath + "/artifacts?per_page=100"] = inventory("artifacts", [...proofs, { ...proofs[1], id: 8 }]);
  assert.deepEqual((await current.invoke({ at })).blockers, ["hosted_closure_unverified"]);

  current.exposeRun("completed", [...qualification, job(3, "verify-and-deploy", "completed", "success", completedSteps())],
    [approval], [...proofs, artifact(7, protectedName, runId, revision)], { conclusion: "success" });
  const completed = await current.invoke({ at });
  assert.equal(completed.phase, "journey_succeeded");
  assert.equal(completed.providerEvidence, "independent_readback_required");
  assert.equal(completed.protectedReceipt.id, 7);

  for (const conclusion of ["cancelled", "timed_out"]) {
    current.exposeRun("completed", [...qualification, job(3, "verify-and-deploy", "completed", conclusion)],
      [approval], [], { conclusion });
    const aborted = await current.invoke({ at });
    assert.equal(aborted.jobConclusion, conclusion);
    assert.equal(aborted.runConclusion, conclusion);
    assert.equal(aborted.browserConclusion, undefined);
    assert.equal(aborted.providerEvidence, "unresolved");
  }

  current.exposeRun("completed", qualification, [approval], proofs, { conclusion: "success" });
  const missingJob = await current.invoke({ at });
  assert.deepEqual(missingJob.blockers, ["protected_job_unverified"]);
  assert.equal(missingJob.providerEvidence, "unresolved");

  current.exposeRun("completed", [job(1, qualification[0].name, "completed", "failure"), qualification[1]],
    [], [], { conclusion: "failure" });
  assert.equal((await current.invoke({ at })).phase, "qualification_failed");
  assert.equal((await current.invoke({ at })).providerEvidence, "not_attempted");
  delete current.hosted[runPath + "/artifacts?per_page=100"];
  const unknownQualification = await current.invoke({ at });
  assert.deepEqual(unknownQualification.blockers, ["protected_job_unverified"]);
  assert.equal(unknownQualification.providerEvidence, "unresolved");

  current.exposeRun("completed", [...qualification, job(3, "verify-and-deploy", "completed", "skipped")],
    [], [], { conclusion: "failure" });
  assert.equal((await current.invoke({ at })).providerEvidence, "not_attempted");
  current.hosted[runPath + "/artifacts?per_page=100"].total_count++;
  const unknownSkipped = await current.invoke({ at });
  assert.deepEqual(unknownSkipped.blockers, ["protected_job_unverified"]);
  assert.equal(unknownSkipped.providerEvidence, "unresolved");

  current.hosted[runPath].run_attempt = 2;
  assert.deepEqual((await current.invoke({ at })).blockers, ["dispatch_binding_unverified"]);
});
