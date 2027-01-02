import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import {
  standingDigest, standingEffects, standingEnvironment, standingSecrets, standingWorkflow,
} from "../../scripts/lib/clarity-standing-admission.mjs";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(root, "scripts", "prepare-live-test.mjs");
const repository = "Egeria-Systems/egeria-scaffold";
const diagnostic = "clarity-staging-preflight-diagnostic.yml";
const clarityExercise = "clarity-certification.yml";
const integration = "integration-test-deploy";
const revision = "a".repeat(40);
const priorRevision = "b".repeat(40);
const scope = "c".repeat(64);
const identity = "d".repeat(64);
const privateOrigin = "https://integration-test-deploy.demo.workers.dev";
const actor = 120;
const reviewer = 121;
const workflowId = 300;
const currentRunId = 1320;
const revisionHistoryPath = workflow =>
  "actions/workflows/" + workflow + "/runs?event=workflow_dispatch&head_sha=" + revision + "&per_page=100";
const previousRunId = 49839793013;
const protectedClarityPredecessorRevision = "53c0dc55843ace8e8176ccb30cf63b50fc196c96";
const closureEvidence = "clarity-closure";
const clarityFixed = [previousRunId, clarityExercise, [
  { id: 17024149201, name: "clarity-staging-parked-worker-identity",
    metadata: { digest: "sha256:378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e" } },
  { id: 17024671102, name: "clarity-staging-closure",
    metadata: { digest: "sha256:8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18" } },
], { head_sha: protectedClarityPredecessorRevision, conclusion: "failure", display_title: "Clarity certification" }];
const expiry = new Date(Date.now() + 6 * 60 * 60_000).toISOString();
const observed = new Date(Date.now() - 60_000).toISOString();
const afterExercise = new Date(Date.parse(observed) + 1_000).toISOString();
const startsAt = new Date(Date.now() - 5 * 60_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
const endsAt = new Date(Date.now() + 70 * 60_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
const activeStatuses = ["queued", "requested", "waiting", "in_progress", "pending"];
const hash = input => createHash("sha256").update(input).digest("hex");
const submittedInputsDigest = inputs => hash(JSON.stringify(Object.fromEntries(
  Object.keys(inputs).sort().map(name => [name, inputs[name]]))));

const clarityJobId = 153591583381;
const clarityClosedAt = new Date(Date.parse(startsAt) - 10 * 60_000).toISOString();
const clarityCreatedAt = new Date(Date.parse(clarityClosedAt) - 60_000).toISOString();
const isClarity = workflow => [clarityExercise, diagnostic].includes(workflow);

function clarityInputs(workflow, evidence = clarityFixed, override = {}) {
  const [runId, , archives, { head_sha: headSha }] = evidence;
  const archive = ({ id, metadata }) => ({ id, sha256: metadata.digest.slice("sha256:".length) });
  return { scope_sha256: scope, allow_same_revision: false,
    predecessor_evidence: JSON.stringify({ runId, headSha, jobId: clarityJobId,
      parkedArtifact: archive(archives[0]), closureArtifact: archive(archives[1]) }),
    ...(workflow === diagnostic ? { inspect_application_documents: false, inspect_provider_tag: false, inspect_worker_trace: false } : {}), ...override };
}

function bindClarityJob(content, item) {
  const browserReceipt = item.conclusion === "success" ? "success" : "skipped";
  const steps = [
    ["Deploy closed Worker", "success"], ["Upload parked Worker identity", "success"],
    ["Open protected Worker route", "success"], ["Verify protected readiness", "success"],
    ["Test protected Clarity journey", item.conclusion], ["Record protected browser outcomes", browserReceipt],
    ["Close protected Worker route", "success"], ["Verify closed anonymous access", "success"],
    ["Upload staging closure evidence", "success"], ["Upload protected staging receipt", browserReceipt],
    ["Report protected traffic checkpoint", "success"],
  ].map(([name, conclusion], index) => ({ name, conclusion, number: 22 + index, status: "completed" }));
  content["actions/runs/" + item.id + "/attempts/1/jobs?per_page=100"] = { total_count: 1, jobs: [{
    id: clarityJobId, name: "verify-and-deploy", run_id: item.id, run_attempt: 1, head_sha: item.head_sha,
    status: "completed", conclusion: item.conclusion, steps,
  }] };
  content["actions/runs/" + item.id + "/approvals"] = [{ state: "approved", user: { id: reviewer },
    environments: [{ id: 401, name: integration }] }];
}

function proof(extra = {}) {
  return { identitySha256: identity, source: "private owner record", sha256: hash("private receipt"),
    observedAt: observed, validUntil: expiry, ...extra };
}

function run(id, workflow, overrides = {}) {
  return { id, path: ".github/workflows/" + workflow, workflow_id: workflowId, run_attempt: 1,
    actor: { id: actor, login: "initiator" }, event: "workflow_dispatch", head_branch: "main", head_sha: revision,
    repository: { full_name: repository }, head_repository: { full_name: repository },
    created_at: observed, updated_at: overrides.created_at ?? observed, status: "completed", conclusion: "success", ...overrides };
}

function artifact(id, name, runId, head = priorRevision) {
  return { id, name, expires_at: expiry, expired: false,
    digest: "sha256:" + hash(name), workflow_run: { id: runId, head_branch: "main", head_sha: head } };
}

function bindRun(content, item, artifacts) {
  content["actions/runs/" + item.id] = item;
  content["actions/runs/" + item.id + "/artifacts?per_page=100"] = {
    total_count: artifacts.length, artifacts,
  };
  for (const entry of artifacts.filter(entry => entry.name.startsWith("analytics-certification-") && entry.name.includes("-identity-"))) {
    content["actions/artifacts?name=" + entry.name + "&per_page=100"] = { total_count: 1, artifacts: [entry] };
  }
  if (item.head_sha !== revision) {
    content["compare/" + item.head_sha + "..." + revision + "?per_page=1"] = { status: "ahead", ahead_by: 2,
      behind_by: 0, merge_base_commit: { sha: item.head_sha } };
  }
  return { id: item.id, workflow: item.path.split("/").at(-1), revision: item.head_sha,
    conclusion: item.conclusion, artifacts: artifacts.map(({ id, name, digest }) => ({ id, name, digest })) };
}

async function fixture(t, workflow = diagnostic, runCase = "inspect", environment = integration) {
  const directory = await mkdtemp(join(tmpdir(), "live-readiness-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  const trace = join(directory, "calls.jsonl");
  const snapshot = join(directory, "github.json");
  const stagingFile = join(directory, "staging.json");
  const requestFile = join(directory, "request.json");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), "#!/usr/bin/env node\n" + [
    'const fs = require("node:fs");',
    "const repo = " + JSON.stringify("repos/" + repository + "/") + ";",
    "const args = process.argv.slice(2);",
    "const path = args.at(-1);",
    'fs.appendFileSync(process.env.READINESS_TEST_TRACE, JSON.stringify(args) + "\\n");',
    'if (args.slice(0, -1).join(" ") !== "api --hostname github.com --method GET" || !path.startsWith(repo)) process.exit(99);',
    'const fixture = JSON.parse(fs.readFileSync(process.env.READINESS_TEST_GITHUB, "utf8"));',
    'const selector = path.slice(repo.length);',
    // Another fixture process may still be appending the last trace record.
    'const calls = fs.readFileSync(process.env.READINESS_TEST_TRACE, "utf8").split("\\n").slice(0, -1).map(JSON.parse);',
    'const count = calls.filter(call => call.at(-1) === path).length;',
    'const answer = fixture[selector];',
    'if (answer?._http) { process.stderr.write("gh: raw-private-error (HTTP " + answer._http + ")\\n"); process.exit(1); }',
    'if (answer?._sequence) process.stdout.write(JSON.stringify(answer._sequence[Math.min(count - 1, answer._sequence.length - 1)]));',
    'else if (answer?._after) process.stdout.write(JSON.stringify(calls.some(call => call.at(-1) === repo + answer._after) ? answer.current : answer.prior));',
    'else if (answer === undefined) { process.stderr.write("unexpected read " + selector + "\\n"); process.exit(98); }',
    'else process.stdout.write(JSON.stringify(answer));',
  ].join("\n"), { mode: 0o700 });

  const envPath = "environments/" + environment;
  const metadata = {
    id: 401, name: environment, can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ type: "required_reviewers", prevent_self_review: false,
      reviewers: [{ type: "User", reviewer: { id: reviewer, login: "reviewer" } }] }, { type: "branch_policy" }],
  };
  const secrets = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN"].map(name => ({ name, updated_at: observed }));
  const variables = [{ name: "DEPLOY_URL", value: privateOrigin }];
  const stage = {
    identitySha256: identity,
    setup: proof(),
    protection: { reviewerId: reviewer, reviewerIds: [reviewer], preventSelfReview: false,
      canAdminsBypass: false, source: "owner protection review",
      selfReviewDisposition: "verified the initiator is ineligible to approve" },
    dispatcherId: actor,
    lease: { ...proof(), id: hash("stage custody"), state: "available" },
    secrets: Object.fromEntries(secrets.map(slot => [slot.name, { ...proof(), updatedAt: slot.updated_at }])),
    variables: Object.fromEntries(variables.map(slot => [slot.name, hash(slot.value)])),
    dispatchGrants: [{ ...proof(), workflow, case: runCase, scopeSha256: scope, dispatcherId: actor }],
    evidence: {},
  };
  const request = { schemaVersion: 1, workflow, case: runCase, inputs: isClarity(workflow) ? clarityInputs(workflow) : {},
    scope: { source: "exact effects and resource disposition", sha256: scope, startsAt, endsAt } };
  const staging = { schemaVersion: 1, lanes: { [environment]: stage } };
  const filePath = ".github/workflows/" + workflow;
  const bytes = await readFile(join(root, filePath));
  const workflowSha256 = hash(bytes);
  Object.assign(stage.dispatchGrants[0], { startsAt, workflowSha256,
    ...(isClarity(workflow) ? { revision } : {}),
    inputDigests: Object.fromEntries(Object.entries(request.inputs).map(([name, value]) => [name, hash(String(value))])) });
  const content = {
    "git/ref/heads/main": { ref: "refs/heads/main", object: { type: "commit", sha: revision } },
    ["contents/" + filePath + "?ref=" + revision]: { type: "file", path: filePath,
      size: bytes.length, encoding: "base64", content: bytes.toString("base64") },
    ["actions/workflows/" + workflow]: { id: workflowId, state: "active", path: filePath },
    [envPath]: metadata,
    [envPath + "/deployment-branch-policies?per_page=100"]: { total_count: 1, branch_policies: [{ type: "branch", name: "main" }] },
    [envPath + "/secrets?per_page=100"]: { total_count: secrets.length, secrets },
    [envPath + "/variables?per_page=100"]: { total_count: variables.length, variables },
  };
  for (const status of activeStatuses) {
    content["actions/runs?event=workflow_dispatch&status=" + status + "&per_page=100"] = { total_count: 0, workflow_runs: [] };
  }
  if (isClarity(workflow)) {
    for (const name of [clarityExercise, diagnostic, ...(workflow === clarityExercise ? ["web3forms-certification.yml"] : [])]) {
      content[revisionHistoryPath(name)] = { total_count: 0, workflow_runs: [] };
    }
    content["actions/workflows/" + clarityExercise] =
      { id: workflowId, state: "active", path: ".github/workflows/" + clarityExercise };
    addProof({ content, stage, request }, closureEvidence, [clarityFixed]);
  }
  async function invoke({ now } = {}) {
    const files = [JSON.stringify(request), JSON.stringify(staging)];
    await Promise.all([writeFile(trace, ""), writeFile(snapshot, JSON.stringify(content)),
      writeFile(requestFile, files[0], { mode: 0o600 }), writeFile(stagingFile, files[1], { mode: 0o600 })]);
    let execution;
    try {
      const clock = now === undefined ? [] : ["--import", "data:text/javascript," + encodeURIComponent("Date.now = () => " + now)];
      execution = await execute(process.execPath, [...clock, cli, "--request", requestFile, "--staging", stagingFile], {
        cwd: directory,
        env: { ...process.env, PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
          READINESS_TEST_TRACE: trace, READINESS_TEST_GITHUB: snapshot },
      });
    } catch (error) {
      execution = error;
    }
    assert.deepEqual(await Promise.all([readFile(requestFile, "utf8"), readFile(stagingFile, "utf8")]), files);
    assert.match(execution.stdout, /^\{/u, execution.stderr);
    assert.equal(execution.stderr, "");
    const calls = (await readFile(trace, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
    for (const call of calls) {
      assert.equal(call.slice(0, -1).join(" "), "api --hostname github.com --method GET");
      const prefix = "repos/" + repository + "/";
      assert.ok(call.at(-1).startsWith(prefix));
      assert.ok(Object.hasOwn(content, call.at(-1).slice(prefix.length)), "unexpected repository read " + call.at(-1));
    }
    const result = JSON.parse(execution.stdout);
    const publicKeys = new Set(["status", "workflow", "environment", "revision", "workflowSha256", "case", "job",
      "approvalKey", "reviewKey", "inputsSha256", "expiresAt", "runUrl", "reviewUrl", "blockers", "missingInputs", "missingPrerequisites",
      "missingCredentials", "missingVariables", "inputs", "attemptNumber"]);
    assert.ok(Object.keys(result).every(key => publicKeys.has(key)));
    assert.equal(execution.code ?? 0, result.status === "blocked" ? 1 : 0);
    assert.doesNotMatch(execution.stdout, /integration-test-deploy\.demo\.workers\.dev|raw-private-error|private owner record|initiator/u);
    return { result, calls };
  }
  return { request, staging, stage, content, metadata, secrets, variables, envPath, workflowSha256, invoke };
}

test("a routine diagnostic reuses the protected lane and queues without an approval request", async t => {
  const current = await fixture(t);
  const { result, calls } = await current.invoke();
  assert.equal(result.status, "ready_to_queue", JSON.stringify(result));
  assert.equal(result.job, "inspect-preflight");
  assert.equal(result.revision, revision);
  assert.equal(result.expiresAt, endsAt);
  assert.match(result.approvalKey, /^[a-f0-9]{64}$/u);
  assert.equal(calls.filter(call => call.at(-1).endsWith("/git/ref/heads/main")).length, 2);
  assert.ok(calls.some(call => call.at(-1).endsWith("/actions/runs/" + previousRunId + "/artifacts?per_page=100")));
  const repeated = await current.invoke();
  assert.equal(repeated.result.approvalKey, result.approvalKey);
});

test("an opt-in tag diagnostic binds its separate intent and synthetic project evidence", async t => {
  const current = await fixture(t);
  const { result: ordinary } = await current.invoke();
  assert.equal(ordinary.status, "ready_to_queue");
  assert.equal(ordinary.inputsSha256, submittedInputsDigest({ expected_revision: revision, ...clarityInputs(diagnostic) }));

  current.request.inputs.inspect_provider_tag = true;
  const { result: blocked } = await current.invoke();
  assert.ok(blocked.blockers.includes("preparatory_dispatch_unverified"));
  assert.ok(blocked.missingVariables.includes("MICROSOFT_CLARITY_PROJECT_ID"));
  assert.ok(blocked.missingPrerequisites.includes("clarity-settings"));

  const name = "MICROSOFT_CLARITY_PROJECT_ID";
  const project = "synthetic0000";
  current.variables.push({ name, value: project });
  current.content[current.envPath + "/variables?per_page=100"].total_count++;
  current.stage.variables[name] = hash(project);
  current.stage.evidence["clarity-settings"] = proof();
  current.stage.dispatchGrants[0].inputDigests.inspect_provider_tag = hash("true");

  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
  assert.equal(ready.inputsSha256, submittedInputsDigest({ expected_revision: revision, ...clarityInputs(diagnostic, clarityFixed, { inspect_provider_tag: true }) }));
  assert.notEqual(ready.approvalKey, ordinary.approvalKey);
});

function d1PendingJobs(current) {
  const jobs = [
    { ...currentJob("qualify", 1400, "completed", "success"),
      steps: [{ name: "Verify the native scheduled witness and closed HTTP paths", status: "completed", conclusion: "success" }] },
    currentJob("verify-and-deploy", 1401, "queued"),
  ];
  current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"] = { total_count: jobs.length, jobs };
}

function currentJob(name, id, status, conclusion = null) {
  return { name, id, status, conclusion, run_id: currentRunId, run_attempt: 1, head_sha: revision };
}

async function compiledJobsFor(file) {
  const { createRequire } = await import("node:module");
  const { parse } = createRequire(join(root, "packages/builder-core/package.json"))("yaml");
  const workflow = parse(await readFile(join(root, ".github/workflows", file), "utf8"));
  const matrix = workflow.jobs["verify-compiled-cli"];
  return matrix.strategy.matrix.group.map((group, index) => ({
    ...currentJob("Compiled CLI (" + group + ")", 1440 + index, "completed", "success"),
    steps: matrix.steps.map(({ name, if: only }, i) => ({ name, number: i + 1, status: "completed",
      conclusion: only && group !== "contracts" ? "skipped" : "success" })),
  }));
}

function setPending(current, key, { status = "waiting", job = true, runAttempt = 1, matchingEnvironment = true } = {}) {
  const { request, content, metadata, stage } = current;
  request.dispatch = { runId: currentRunId, approvalKey: key };
  const active = run(currentRunId, request.workflow, { run_attempt: runAttempt, status, conclusion: null,
    ...(isClarity(request.workflow) ? { display_title: "Clarity staging " + request.inputs.scope_sha256 } :
      request.workflow === "web3forms-certification.yml" && request.inputs.scope_sha256
        ? { display_title: "Web3Forms staging " + request.inputs.scope_sha256 } : {}) });
  content["actions/runs/" + currentRunId] = active;
  content["actions/runs?event=workflow_dispatch&status=" + status + "&per_page=100"] = {
    total_count: 1, workflow_runs: [active],
  };
  const historyPath = revisionHistoryPath(request.workflow);
  if (Object.hasOwn(content, historyPath)) content[historyPath] = { total_count: 1, workflow_runs: [active] };
  content["actions/runs/" + currentRunId + "/pending_deployments"] =
    status === "waiting" ? [{ environment: { id: matchingEnvironment ? metadata.id : 500, name: metadata.name },
      reviewers: metadata.protection_rules[0].reviewers }] : [];
  const jobs = job ? [currentJob("inspect-preflight", 1401, "queued")] : [];
  content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"] = { total_count: jobs.length, jobs };
  stage.lease.state = "held";
  stage.lease.runId = currentRunId;
  const submittedInputs = {
    ...request.inputs, expected_revision: revision,
  };
  if ([analytics, observability, deploy].includes(request.workflow)) submittedInputs.mode = request.case;
  stage.lease.dispatch = {
    ...request.dispatch,
    receipt: { source: "private owner record", sha256: hash("verified dispatch evidence"), repository, ref: "main",
      workflow: request.workflow, runId: currentRunId, inputsSha256: submittedInputsDigest(submittedInputs) },
  };
  stage.lease.scopeSha256 = scope;
}

test("qualification leads to the one native review with the same key, including repeat checks", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey, { status: "in_progress", job: false });
  const { result: preparing } = await current.invoke();
  assert.equal(preparing.status, "preparing", JSON.stringify(preparing));
  assert.equal(preparing.reviewUrl, undefined);
  setPending(current, ready.approvalKey);
  const { result } = await current.invoke();
  assert.equal(result.status, "awaiting_environment_review", JSON.stringify(result));
  assert.equal(result.approvalKey, ready.approvalKey);
  assert.equal(result.reviewUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
  assert.deepEqual((await current.invoke()).result, result);
});

test("an explicit null revision refuses queueing", async t => {
  const current = await fixture(t);
  current.request.inputs.expected_revision = null;
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["inputs_invalid"]);
  assert.equal(result.approvalKey, undefined);
});

test("impossible UTC dates cannot become request window bounds", async t => {
  const current = await fixture(t);
  const now = Date.parse("2027-03-01T10:00:00.000Z");
  for (const [start, end] of [
    ["2027-02-29T09:55:00Z", "2027-03-01T11:00:00.000Z"],
    ["2027-03-01T09:55:00Z", "2027-02-29T11:00:00.000Z"],
  ]) {
    Object.assign(current.request.scope, { startsAt: start, endsAt: end });
    const { result } = await current.invoke({ now });
    assert.deepEqual(result.blockers, ["dispatch_window_unavailable"]);
    assert.equal(result.approvalKey, undefined);
  }
});

test("a lane conflict is still reported when the private staging record is invalid", async t => {
  const current = await fixture(t);
  delete current.stage.identitySha256;
  current.content["actions/runs?event=workflow_dispatch&status=in_progress&per_page=100"] = {
    total_count: 1, workflow_runs: [run(1520, diagnostic, { status: "in_progress", conclusion: null })],
  };
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers?.sort(), ["staging_busy", "staging_record_unverified"]);
});

test("a cancelled run during staging metadata reads has no review handoff", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  const activePath = "actions/runs/" + currentRunId;
  const waiting = current.content[activePath];
  current.content[activePath] = { _after: current.envPath + "/variables?per_page=100", prior: waiting,
    current: { ...waiting, status: "completed", conclusion: "cancelled" } };
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["dispatch_completed"]);
  assert.equal(result.reviewUrl, undefined);
  assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
});

test("pending review refreshes credential and configuration metadata after reading the bound run", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  for (const [slot, field, value, blocker] of [
    ["secrets", "updated_at", new Date(Date.parse(observed) + 1_000).toISOString(), "credential_metadata_unverified"],
    ["variables", "value", "https://rotated-staging.invalid", "configuration_metadata_unverified"],
  ]) {
    const path = current.envPath + "/" + slot + "?per_page=100";
    const prior = current.content[path];
    const changed = structuredClone(prior);
    changed[slot][0][field] = value;
    current.content[path] = { _after: "actions/runs/" + currentRunId, prior, current: changed };
    const { result } = await current.invoke();
    assert.deepEqual(result.blockers, [blocker]);
    assert.equal(result.approvalKey, undefined);
    assert.equal(result.reviewKey, undefined);
    assert.equal(result.reviewUrl, undefined);
    current.content[path] = prior;
  }
});

test("pending review rechecks the current environment and branch protections", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  for (const [path, changed] of [
    [current.envPath, { ...current.metadata, can_admins_bypass: true }],
    [current.envPath + "/deployment-branch-policies?per_page=100",
      { total_count: 1, branch_policies: [{ type: "branch", name: "*" }] }],
  ]) {
    const prior = current.content[path];
    current.content[path] = { _after: "actions/runs/" + currentRunId, prior, current: changed };
    const { result } = await current.invoke();
    assert.deepEqual(result.blockers, ["protection_mismatch"]);
    assert.equal(result.approvalKey, undefined);
    assert.equal(result.reviewKey, undefined);
    assert.equal(result.reviewUrl, undefined);
    current.content[path] = prior;
  }
});

test("pending review rechecks the lane inventory for a new sibling run", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  const path = "actions/runs?event=workflow_dispatch&status=in_progress&per_page=100";
  current.content[path] = {
    _after: "actions/runs/" + currentRunId,
    prior: current.content[path],
    current: { total_count: 1, workflow_runs: [
      run(currentRunId + 1, "booking-calendly-certification.yml", { status: "in_progress", conclusion: null }),
    ] },
  };
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["staging_busy"]);
  assert.equal(result.reviewKey, undefined);
  assert.equal(result.reviewUrl, undefined);
});

test("a run cancelled during the final credential check keeps its monitoring link", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  const path = "actions/runs/" + currentRunId;
  const waiting = current.content[path];
  current.content[path] = { _sequence: [waiting, { ...waiting, status: "completed", conclusion: "cancelled" }] };
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["dispatch_completed"]);
  assert.equal(result.reviewUrl, undefined);
  assert.equal(result.reviewKey, undefined);
  assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
});

test("missing environment, rotated token and expired evidence block launch with safe diagnostics", async t => {
  const current = await fixture(t);
  current.content[current.envPath] = { _http: 404 };
  const missing = await current.invoke();
  assert.ok(missing.result.blockers.includes("environment_missing"), JSON.stringify(missing.result));
  assert.equal(missing.result.approvalKey, undefined);
  current.content[current.envPath] = current.metadata;
  current.secrets[1].updated_at = new Date().toISOString();
  current.stage.evidence[closureEvidence].validUntil = observed;
  const stale = await current.invoke();
  assert.deepEqual(stale.result.blockers.sort(), ["credential_metadata_unverified", "prerequisite_unverified"]);
  assert.equal(stale.result.approvalKey, undefined);
});

test("a changed main revision, protected gate or input invalidates readiness", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  current.request.scope.sha256 = hash("changed exact effects");
  current.stage.dispatchGrants[0].scopeSha256 = current.request.scope.sha256;
  current.stage.lease.scopeSha256 = current.request.scope.sha256;
  current.request.inputs.scope_sha256 = current.request.scope.sha256;
  current.stage.dispatchGrants[0].inputDigests.scope_sha256 = hash(current.request.scope.sha256);
  current.stage.evidence[closureEvidence].inputDigests.scope_sha256 = hash(current.request.scope.sha256);
  setPending(current, ready.approvalKey);
  current.stage.lease.scopeSha256 = current.request.scope.sha256;
  const changedScope = await current.invoke();
  assert.ok(changedScope.result.blockers.includes("dispatch_binding_unverified"), JSON.stringify(changedScope.result));
  current.request.scope.sha256 = scope;
  current.stage.dispatchGrants[0].scopeSha256 = scope;
  current.stage.lease.scopeSha256 = scope;
  current.request.inputs.scope_sha256 = scope;
  current.stage.dispatchGrants[0].inputDigests.scope_sha256 = hash(scope);
  current.stage.evidence[closureEvidence].inputDigests.scope_sha256 = hash(scope);
  setPending(current, ready.approvalKey);
  current.metadata.can_admins_bypass = true;
  const changedGate = await current.invoke();
  assert.ok(changedGate.result.blockers.includes("protection_mismatch"), JSON.stringify(changedGate.result));
  current.metadata.can_admins_bypass = false;
  current.content["git/ref/heads/main"] = { _sequence: [
    { ref: "refs/heads/main", object: { type: "commit", sha: revision } },
    { ref: "refs/heads/main", object: { type: "commit", sha: priorRevision } },
  ] };
  const moved = await current.invoke();
  assert.ok(moved.result.blockers.includes("revision_changed"), JSON.stringify(moved.result));
});

test("a pending run for another environment and a rerun both refuse the approval handoff", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey, { matchingEnvironment: false });
  assert.ok((await current.invoke()).result.blockers.includes("pending_review_unverified"));
  setPending(current, ready.approvalKey, { runAttempt: 2 });
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_history_unverified"));
});

test("live sibling runs, an unresolved lease and unreadable pages refuse a new queue", async t => {
  const current = await fixture(t);
  const activeKey = "actions/runs?event=workflow_dispatch&status=in_progress&per_page=100";
  current.content[activeKey] = { total_count: 1, workflow_runs: [
    run(1321, "booking-calendly-certification.yml", { status: "in_progress", conclusion: null }),
  ] };
  current.stage.lease.state = "held";
  current.stage.lease.runId = 1322;
  current.stage.lease.scopeSha256 = scope;
  const { result } = await current.invoke();
  assert.ok(result.blockers.includes("staging_busy"));
  assert.ok(result.blockers.includes("lease_unverified"));
  current.content[activeKey].total_count = 2;
  assert.ok((await current.invoke()).result.blockers.includes("run_inventory_unverified"));
});

test("absent preparatory authority and repository publication do not become approval prompts", async t => {
  const current = await fixture(t);
  current.stage.dispatchGrants = [];
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
  current.request.workflow = "package-release.yml";
  const excluded = await current.invoke();
  assert.ok(excluded.result.blockers.includes("unsupported_workflow"));
  assert.deepEqual(excluded.calls, []);
});

const shared = "test-deploy";
const synthetic = "synthetic-client-staging";
const queue = "stateful-validation";
const d1 = "stateful-d1-validation-staging";
const deployment = "deployment-certification-staging";
const analytics = "analytics-certification.yml";
const calendly = "booking-calendly-certification.yml";
const observability = "observability-error-diagnostics-certification.yml";
const queuedExercise = "background-job-delivery-certification.yml";
const topology = "background-job-delivery-topology.yml";
const d1Baseline = "application-persistence-baseline.yml";
const d1Exercise = "application-persistence-certification.yml";
const deploy = "deployment-cloudflare-certification.yml";
const authority = "e".repeat(64);
const stageVersion = "f".repeat(64);
const accessSlots = ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"];
const d1Slots = ["D1_STAGING_ACCOUNT_ID", "D1_STAGING_ORIGIN", "D1_WORKER_TOKEN", "D1_WORKER_READ_TOKEN",
  "D1_DATABASE_TOKEN", "D1_BASELINE_DEPLOYMENT_ID", "D1_BASELINE_VERSION_ID", "D1_STAGING_DATABASE_ID"];
const deploySlots = ["STAGING_ACCOUNT_ID", "STAGING_ORIGIN", "STAGING_DATABASE_ID",
  "STAGING_PRIMARY_QUEUE_ID", "STAGING_DEAD_LETTER_QUEUE_ID", "STAGING_CLOUDFLARE_READ_TOKEN",
  "STAGING_CLOUDFLARE_WRITE_TOKEN", ...accessSlots];

function configureSlots(current, names, variables) {
  current.secrets.splice(0, current.secrets.length, ...names.map(name => ({ name, updated_at: observed })));
  current.variables.splice(0, current.variables.length, ...Object.entries(variables).map(([name, value]) => ({ name, value })));
  current.content[current.envPath + "/secrets?per_page=100"].total_count = names.length;
  current.content[current.envPath + "/variables?per_page=100"].total_count = Object.keys(variables).length;
  current.stage.secrets = Object.fromEntries(current.secrets.map(slot => [slot.name, { ...proof(), updatedAt: slot.updated_at }]));
  current.stage.variables = Object.fromEntries(current.variables.map(slot => [slot.name, hash(slot.value)]));
}

function addProof(current, name, files = [], inputs = []) {
  const records = files.map(([id, workflow, names, options = {}]) => {
    const item = run(id, workflow, { head_sha: priorRevision,
      ...(workflow === clarityExercise ? { created_at: clarityCreatedAt, updated_at: clarityClosedAt } : {}), ...options });
    if (workflow === clarityExercise) bindClarityJob(current.content, item);
    if (workflow === deploy) {
      current.content["actions/runs/" + id + "/approvals"] = [{ state: "approved", user: { login: "reviewer" },
        environments: [{ name: deployment }] }];
    }
    if (id === 48427501816) {
      current.content["actions/runs/" + id + "/attempts/1/jobs?per_page=3"] = { total_count: 2,
        jobs: [{ name: "verify-and-deploy", run_attempt: 1, status: "completed", conclusion: "skipped" },
          { name: "qualify", run_attempt: 1, status: "completed", conclusion: "failure",
            steps: [{ name: "Confirm the first dispatch for this revision", conclusion: "failure" }] }] };
    }
    return bindRun(current.content, item, names.map((name, index) => typeof name === "string"
      ? artifact(id * 10 + index, name, id, item.head_sha)
      : { ...artifact(name.id, name.name, id, item.head_sha), ...name.metadata,
        workflow_run: { id, head_branch: "main", head_sha: item.head_sha,
          repository_id: 1323286837, head_repository_id: 1323286837 } }));
  });
  const bound = name === closureEvidence && isClarity(current.request.workflow) ?
    [...new Set([...inputs, "scope_sha256", "predecessor_evidence"])] : inputs;
  current.stage.evidence[name] = proof({
    ...(records.length ? { runs: records } : {}),
    inputDigests: Object.fromEntries(bound.map(key => [
      key, hash(String(key === "expected_revision" ? current.request.inputs[key] ?? revision : current.request.inputs[key])),
    ])),
  });
}

function directReview(current) {
  current.stage.protection = { reviewerId: null, allowDirectApproval: true, canAdminsBypass: true,
    source: "confirmed compatibility protection decision" };
  current.metadata.can_admins_bypass = true;
  current.metadata.protection_rules = [{ type: "branch_policy" }];
}

const analyticsInputs = { analytics_exercise_run_id: "1200", analytics_cleanup_run_id: "1201" };
const pairedAnalytics = [
  [1200, analytics, ["analytics-certification-worker-identity-" + priorRevision]],
  [1201, analytics, ["analytics-certification-cleanup-receipt"], { created_at: afterExercise }],
];
const calendlyFixed = [47917238124, calendly, [
  { id: 16107973993, name: "booking-calendly-parked-worker-identity" },
  { id: 16107762964, name: "booking-calendly-staging-closure" },
], { head_sha: "80b0ae1cc489160694f57ce92223db3bf8fb37a9" }];

const schedule = new Date(Math.floor(Date.now() / 60_000 + 45) * 60_000).toISOString();
const d1Inputs = { authority_sha256: authority, scheduled_time_utc: schedule, recovery_timestamp_utc: observed,
  recovery_bookmark_sha256: stageVersion, recovery_reference_bookmark_sha256: hash("reference") };
const retainedInputs = { ...d1Inputs, retained_migration_run_id: "48407624954" };
const baselineInputs = { authority_sha256: authority, retained_authority_sha256: stageVersion,
  retained_worker_sha256: hash("worker"), retained_version_sha256: hash("version") };
const d1RetainedRuns = [
  [48407624954, d1Exercise, [{ id: 16339409890, name: "application-persistence-staging" }],
    { head_sha: "5f191a3b71bea86beb1173a0b73a3f5358d95ea7", conclusion: "failure", created_at: "2026-12-09T21:18:35Z" }],
  [48427501816, d1Exercise, [], { head_sha: "302cb73c64f55e71e01526ced2a4a283b6d0fd42", conclusion: "failure" }],
];
const queueOriginal = [48022441116, queuedExercise, [
  { id: 16150083717, name: "queue-staging-prepared-candidate", metadata: { size_in_bytes: 632,
    digest: "sha256:cdf22f6545c016142d18ee54e43474210d3d4ce11bf1b7809089b41df00dd06a" } },
  { id: 16149809362, name: "queue-staging-provider-evidence", metadata: { size_in_bytes: 2262,
    digest: "sha256:c1cfeb1e50537b6d6b8352e3c3e9400dc2cd3d5438b21ef767305fd347201a2a" } },
], { head_sha: "b531e4546ed1c3d817cc3706e70d1ed2df558f42", conclusion: "failure", created_at: "2026-12-08T08:44:21Z" }];
const deploymentInputs = { authority_sha256: authority, baseline_run_id: "1202", baseline_receipt_sha256: stageVersion };
const deploymentBaseline = [1202, deploy, ["deployment-1202-baseline-confirmation"], { head_sha: revision,
  display_title: "Cloudflare staging baseline " + authority }];
const deploymentRecovery = { ...deploymentInputs, exercise_run_id: "1203", exercise_attempt_sha256: hash("attempt") };
const originalDeploymentAuthority = hash("original-deployment-authority");
const deploymentReconciliation = { ...deploymentRecovery, exercise_confirmation_sha256: hash("confirmation"),
  exercise_effects_sha256: hash("effects"), reconciliation_scope: JSON.stringify({ originalRevision: priorRevision,
    originalApproval: originalDeploymentAuthority, originalWindowStart: startsAt, originalWindowEnd: endsAt,
    parkedDeploymentSha256: hash("parked-deployment"), closeIngressSha256: hash("closed"), detachSha256: hash("detached"),
    parkIntentSha256: hash("park-intent") }) };
const reconciliationArtifacts = ["deploy-intent", "deploy-confirmation", "effects", "close-ingress-confirmation", "detach-confirmation", "park-intent"]
  .map(name => "deployment-1203-" + name);
const obsOriginal = [1204, observability, ["observability-staging-worker-identity"], { conclusion: "failure" }];
const obsCleanup = [1205, observability, ["observability-staging-recovery-evidence"],
  { conclusion: "failure", created_at: afterExercise }];
const obsRecoverInputs = { exercise_run_id: "1204", observability_cleanup_run_id: "1205" };
const parkedVersion = "11111111-1111-1111-1111-111111111111";
const queueInputs = { inspection_owner: "operator", job_retention_reviewed: true };

const admissions = [
  ["compatibility-proof.yml", "deploy", shared, {}, [["compatibility-baseline"]]],
  ["compatibility-proof.yml", "recover", shared, {}, [["compatibility-recovery", [
    [1208, "compatibility-proof.yml", [], { conclusion: "failure" }],
  ]]]],
  [analytics, "exercise", integration, {}, [["analytics-resource-state"]]],
  [analytics, "exercise", integration, { reuse_revision: priorRevision }, [["analytics-retained", [
    [1200, analytics, ["analytics-certification-site-identity-" + priorRevision, "analytics-certification-worker-identity-" + priorRevision]],
  ]]]],
  [analytics, "cleanup", integration, { exercise_revision: priorRevision }, [["analytics-exercise", [
    [1200, analytics, ["analytics-certification-site-identity-" + priorRevision, "analytics-certification-worker-identity-" + priorRevision]],
  ]]]],
  [observability, "exercise", integration, analyticsInputs, [["analytics-closure", pairedAnalytics]]],
  [observability, "exercise", integration, { observability_cleanup_run_id: "1205" }, [["observability-closure", [
    [1205, observability, ["observability-staging-cleanup-identity"]],
  ]]]],
  [observability, "exercise", integration, { observability_baseline_run_id: "1205" }, [["observability-closure", [
    [1205, observability, ["observability-staging-baseline-identity"]],
  ]]]],
  [observability, "cleanup", integration, { exercise_run_id: "1204" }, [["observability-exercise", [obsOriginal]]]],
  [observability, "reconcile", integration, { ...obsRecoverInputs, expected_cleaned_version: parkedVersion },
    [["observability-recovery", [obsOriginal, obsCleanup], ["expected_cleaned_version"]]]],
  [observability, "baseline", integration, { ...obsRecoverInputs, expected_parked_version: parkedVersion },
    [["observability-recovery", [obsOriginal, obsCleanup], ["expected_parked_version"]]]],
  [calendly, "exercise", integration, analyticsInputs, [["analytics-closure", pairedAnalytics], ["calendly-event"]]],
  [calendly, "exercise", integration, { calendly_closed_run_id: "47798686605" }, [["calendly-closure", [
    [47798686605, calendly, [
      { id: 16053082036, name: "booking-calendly-parked-worker-identity" },
      { id: 16052896278, name: "booking-calendly-staging-closure" },
    ], { head_sha: "46bb563a465263915ed492207952743aa7f366a2", conclusion: "failure" }],
  ]], ["calendly-event"]]],
  ["web3forms-certification.yml", "exercise", integration, {}, [["calendly-closure", [calendlyFixed]], ["web3forms-form"]]],
  [clarityExercise, "exercise", integration, {}, [[closureEvidence, [clarityFixed]], ["clarity-settings"]]],
  [diagnostic, "inspect", integration, { inspect_provider_tag: false }, []],
  ["synthetic-client-journey.yml", "exercise", synthetic, { cloudflare_web_analytics_site_token: "eaeadadabbbbccccddddeeeeaaaabbbb" },
    [["synthetic-target", [], ["cloudflare_web_analytics_site_token"]]]],
  [topology, "inspect", queue, {}, [["queue-custody"]]],
  [topology, "inspect", queue, { published_worker_sha256: authority, published_version_sha256: stageVersion },
    [["queue-custody"], ["queue-published", [queueOriginal], ["published_worker_sha256", "published_version_sha256"]]]],
  [queuedExercise, "exercise", queue, queueInputs, [["queue-custody"], ["queue-topology", [
    [1207, topology, []],
  ], ["inspection_owner"]]]],
  ["background-job-delivery-continuation.yml", "continue", queue, queueInputs,
    [["queue-custody"], ["queue-continuation", [queueOriginal], ["inspection_owner"]]]],
  [d1Baseline, "bootstrap", d1, { authority_sha256: authority },
    [["d1-provisioning", [], ["authority_sha256", "expected_revision"]]]],
  [d1Baseline, "readback", d1, baselineInputs, [["d1-retained-baseline", [], [...Object.keys(baselineInputs), "expected_revision"]]]],
  [d1Exercise, "exercise", d1, d1Inputs, [["d1-custody", [], [...Object.keys(d1Inputs), "expected_revision"]]]],
  [d1Exercise, "continue", d1, retainedInputs, [["d1-custody", [], [...Object.keys(retainedInputs), "expected_revision"]],
    ["d1-retained-migration", d1RetainedRuns]]],
  [deploy, "baseline", deployment, { authority_sha256: authority }, [["deployment-authority", [], ["authority_sha256", "expected_revision"]]]],
  [deploy, "exercise", deployment, deploymentInputs, [["deployment-authority", [], ["authority_sha256", "expected_revision"]],
    ["deployment-baseline", [deploymentBaseline], ["baseline_receipt_sha256"]]]],
  [deploy, "recover", deployment, deploymentRecovery, [["deployment-authority", [], ["authority_sha256", "expected_revision"]],
    ["deployment-baseline", [deploymentBaseline], ["baseline_receipt_sha256"]],
    ["deployment-recovery", [[1203, deploy, ["deployment-1203-deploy-intent"], { head_sha: revision, conclusion: "failure",
      display_title: "Cloudflare staging exercise " + authority }]],
      ["exercise_attempt_sha256"]]]],
  [deploy, "reconcile", deployment, deploymentReconciliation, [
    ["deployment-authority", [], ["authority_sha256", "expected_revision"]],
    ["deployment-baseline", [[1202, deploy, ["deployment-1202-baseline-confirmation"],
      { display_title: "Cloudflare staging baseline " + originalDeploymentAuthority }]], ["baseline_receipt_sha256"]],
    ["deployment-recovery", [[1203, deploy, reconciliationArtifacts,
      { conclusion: "failure", display_title: "Cloudflare staging exercise " + originalDeploymentAuthority }]],
    ["exercise_attempt_sha256", "exercise_confirmation_sha256", "exercise_effects_sha256", "reconciliation_scope"]],
  ]],
];

async function admittedCase(t, row) {
  const [workflow, mode, lane, inputs, prerequisite] = row;
  const current = await fixture(t, workflow, mode, lane);
  current.request.inputs = { ...current.request.inputs, ...inputs };
  current.stage.dispatchGrants[0].inputDigests = Object.fromEntries(
    Object.entries(current.request.inputs).map(([name, value]) => [name, hash(String(value))]));
  if (lane === shared) {
    configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"], { DEPLOY_URL: "https://test-deploy.demo.workers.dev" });
    directReview(current);
  } else if (lane === integration && workflow !== diagnostic) {
    configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN", "CLOUDFLARE_WEB_ANALYTICS_API_TOKEN",
      "CALENDLY_TEST_URL", "BETTER_STACK_INGESTING_HOST", "BETTER_STACK_SOURCE_TOKEN", ...accessSlots],
    { DEPLOY_URL: privateOrigin, GOOGLE_ANALYTICS_MEASUREMENT_ID: "G-DEMOAB1",
      GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN: "staging_fixture_123", MICROSOFT_CLARITY_PROJECT_ID: "project1234" });
  } else if (lane === synthetic) {
    configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", ...accessSlots],
      { DEPLOY_URL: "https://synthetic-demo.example" });
  } else if (lane === queue) {
    configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_QUEUE_STAGING_API_TOKEN"],
      { QUEUE_STAGING_PRIMARY_ID: "a".repeat(32), QUEUE_STAGING_DEAD_LETTER_ID: "b".repeat(32) });
  } else if (lane === d1) {
    configureSlots(current, d1Slots, {});
  } else if (lane === deployment) {
    current.stage.dispatcherLogin = "initiator";
    configureSlots(current, deploySlots, { STAGING_WINDOW_START: startsAt, STAGING_WINDOW_END: endsAt,
      STAGING_FRESH_RESOURCES_SHA256: identity, STAGING_DISPATCHER: "initiator", STAGING_REVIEWER: "reviewer",
      STAGING_NATIVE_DEPLOYMENT_REVIEWED: "true" });
  }
  for (const [name, runs, bind] of prerequisite) addProof(current, name, runs, bind);
  if (mode === "continue" || (workflow === deploy && mode !== "baseline") ||
      (workflow === topology && inputs.published_worker_sha256)) {
    const runId = Number(inputs.exercise_run_id ?? inputs.baseline_run_id ?? inputs.retained_migration_run_id ?? queueOriginal[0]);
    Object.assign(current.stage.lease, { state: "held", scopeSha256: scope, runId });
  }
  const history = (name, filter, rows) => {
    const params = new URLSearchParams({ event: "workflow_dispatch", ...filter, per_page: "100" });
    current.content["actions/workflows/" + name + "/runs?" + params] = { total_count: rows.length, workflow_runs: rows };
  };
  if ([d1Baseline, d1Exercise].includes(workflow)) history(workflow, { head_sha: revision }, []);
  if (workflow === d1Exercise) {
    if (mode === "continue") history(workflow, { branch: "main", created: ">=2026-12-09T21:18:35Z" },
      [current.content["actions/runs/48407624954"], current.content["actions/runs/48427501816"]]);
  }
  if (workflow === "background-job-delivery-continuation.yml") {
    history(queuedExercise, { branch: "main", created: ">=2026-12-08T08:44:21Z" }, [current.content["actions/runs/48022441116"]]);
    history(workflow, { branch: "main" }, []);
  }
  if (workflow === deploy) {
    history(workflow, { head_sha: revision, created: startsAt + ".." + endsAt },
      mode === "reconcile" ? [] : [current.content["actions/runs/1202"], current.content["actions/runs/1203"]].filter(Boolean));
  }
  return current;
}

async function standingQueueFixture(t) {
  const current = await fixture(t, standingWorkflow, "exercise", standingEnvironment);
  const { content, envPath, metadata, request, stage, workflowSha256 } = current;
  delete request.inputs;
  delete request.scope;
  Object.assign(request, { authority: "standing", intent: { source: "private owner record", sha256: scope } });
  delete stage.lease;
  metadata.protection_rules = [{ type: "branch_policy" }];
  const rules = [
    { type: "required_signatures", ruleset_id: 71 },
    { type: "pull_request", ruleset_id: 71, parameters: { require_code_owner_review: true, required_approving_review_count: 1 } },
    { type: "required_status_checks", ruleset_id: 71, parameters: { strict_required_status_checks_policy: true,
      required_status_checks: [{ context: "builder-and-packages", integration_id: 202 }] } },
  ];
  const checks = run(600, "repository-quality.yml", { workflow_id: 700, event: "push" });
  const requiredJobs = ["scope", "builder-and-packages", "cli-lifecycle", "generated-projects", "generated-jobs", "generated-fixtures"];
  const steps = ["Test repository constitution", "Test CLI contracts", "Test capability certification contracts", "Check capability admission"];
  const grant = {
    schemaVersion: 1, repository, workflow: standingWorkflow, case: "exercise", ref: "refs/heads/main", grantId: identity,
    ownerId: reviewer, dispatcherId: actor, ownerSourceSha256: identity, workflowId, workflowSha256, qualityRunId: checks.id,
    revision, environmentId: metadata.id, intentSha256: scope, startsAt, validUntil: expiry, revoked: false, attemptNumber: 1,
    target: { worker: "integration-test-deploy", accountSha256: hash("new-account"), manualAccountSha256: hash("old-account"),
      originSha256: hash("new-origin"), manualOriginSha256: hash("old-origin"), projectSha256: hash("new-project"),
      manualProjectSha256: hash("old-project"), baselineSha256: identity, settingsSha256: identity, qualificationSha256: identity,
      zoneInventoryScopeSha256: identity },
    protection: { rulesSha256: standingDigest(rules), administratorEvidenceSha256: identity, validUntil: expiry },
    anchor: { through: 0, runId: null, closureSha256: identity },
    credentials: Object.fromEntries(standingSecrets.map(name => [name, { scopeSha256: identity, updatedAt: observed, validUntil: expiry }])),
    effects: [...standingEffects], cost: "no-incremental-spend", activeSeconds: 1_200, closureSeconds: 120,
    effectsQualificationSha256: identity,
  };
  const serialized = JSON.stringify(grant);
  stage.standing = { grantSha256: hash(serialized), ownerSourceSha256: identity };
  content[envPath + "/variables/CLARITY_STANDING_GRANT"] = { name: "CLARITY_STANDING_GRANT", value: serialized, updated_at: observed };
  content[envPath + "/secrets?per_page=100"] = { total_count: standingSecrets.length,
    secrets: standingSecrets.map(name => ({ name, updated_at: observed })) };
  content["rules/branches/main"] = rules;
  content["git/commits/" + revision] = { sha: revision, verification: { verified: true, reason: "valid" } };
  content["actions/workflows/repository-quality.yml"] = { id: checks.workflow_id, path: checks.path, state: "active" };
  content["actions/runs/" + checks.id] = checks;
  content["actions/runs/" + checks.id + "/attempts/1/jobs?per_page=100"] = {
    total_count: requiredJobs.length, jobs: requiredJobs.map((name, index) => ({
      name, id: 701 + index, run_id: checks.id, run_attempt: 1, head_sha: revision, status: "completed", conclusion: "success",
      ...(name === "builder-and-packages" ? { steps: steps.map(step => ({ name: step, status: "completed", conclusion: "success" })) } : {}),
    })),
  };
  content["actions/workflows/" + standingWorkflow + "/runs?per_page=100"] = { total_count: 0, workflow_runs: [] };
  return current;
}


function isProtectedDispatch(workflow) {
  const triggers = typeof workflow.on === "string" ? [workflow.on]
    : Array.isArray(workflow.on) ? workflow.on : Object.keys(workflow.on ?? {});
  return triggers.includes("workflow_dispatch") && Object.values(workflow.jobs ?? {}).some(job => job.environment);
}

test("protected workflow inventory includes dispatch even without inputs", () => {
  for (const on of ["workflow_dispatch", ["workflow_dispatch"], { workflow_dispatch: null }, { workflow_dispatch: {} }]) {
    assert.equal(isProtectedDispatch({ on, jobs: { review: { environment: integration } } }), true);
  }
  assert.equal(isProtectedDispatch({ on: { push: null }, jobs: { review: { environment: integration } } }), false);
});

test("the real workflow inventory and all supported dispatch cases reach their owning gate", async t => {
  const { createRequire } = await import("node:module");
  const require = createRequire(join(root, "packages/builder-core/package.json"));
  const { readdir } = await import("node:fs/promises");
  const names = await readdir(join(root, ".github/workflows"));
  const { liveTestRoutes } = await import("../../scripts/lib/live-test-routes.mjs");
  const live = [];
  for (const name of names.filter(name => /\.ya?ml$/u.test(name) && name !== "package-release.yml")) {
    const workflow = require("yaml").parse(await readFile(join(root, ".github/workflows", name), "utf8"));
    if (isProtectedDispatch(workflow)) {
      assert.ok(workflow.on?.workflow_dispatch?.inputs, "Unsupported dispatch definition in " + name);
      live.push(name);
    }
  }
  assert.deepEqual([...liveTestRoutes.keys()].sort(), live.sort());
  const scenarios = [...admissions, [standingWorkflow, "exercise"]];
  for (const [file, route] of liveTestRoutes) {
    assert.ok(route.qualification, "Missing qualification decision in " + file);
    assert.deepEqual([...new Set(scenarios.filter(([name]) => name === file).map(([, mode]) => mode))].sort(),
      [...route.cases].sort(), "Missing or unregistered admission case in " + file);
  }
  for (const row of admissions) {
    const [file, mode, lane] = row;
    await t.test(file + " " + mode + " " + Object.keys(row[3]).join(","), async child => {
      const current = await admittedCase(child, row);
      const { result } = await current.invoke();
      assert.equal(result.status, lane === shared ? "ready_for_dispatch_approval" : "ready_to_queue", JSON.stringify(result));
      assert.equal(result.environment, lane);
      if (file === "application-persistence-baseline.yml") assert.equal(result.job, mode);
      assert.doesNotMatch(JSON.stringify(result), /eaeadadabbbbccccddddeeeeaaaabbbb|initiator|G-DEMOAB1|staging_fixture_123|project1234/u);
    });
  }
  await t.test("the standing intent refuses a grant whose ingress scope does not match its credential", async child => {
    const queued = await standingQueueFixture(child);
    const grantProjection = queued.content[queued.envPath + "/variables/CLARITY_STANDING_GRANT"];
    const grant = JSON.parse(grantProjection.value);
    grant.credentials.CLARITY_STANDING_WORKER_READ.scopeSha256 = hash("incomplete-zone-reader");
    grantProjection.value = JSON.stringify(grant);
    queued.stage.standing.grantSha256 = hash(grantProjection.value);
    assert.deepEqual((await queued.invoke()).result.blockers, ["credentials_unverified"]);
  });
  await t.test("the dedicated standing exercise queues without a custody lease", async child => {
    const queued = await standingQueueFixture(child);
    const { result } = await queued.invoke();
    const inputs = { expected_revision: revision, grant_sha256: queued.stage.standing.grantSha256, intent_sha256: scope };
    assert.equal(result.status, "ready_to_queue_standing", JSON.stringify(result));
    assert.deepEqual(result.inputs, inputs);
    assert.equal(result.inputsSha256, standingDigest(inputs));
    assert.equal(result.attemptNumber, 1);
    assert.equal(result.approvalKey, undefined);

    queued.content["actions/workflows/" + standingWorkflow + "/runs?per_page=100"] = {
      total_count: 1, workflow_runs: [run(21, standingWorkflow, { run_number: 1, status: "queued" })],
    };
    assert.deepEqual((await queued.invoke()).result.blockers, ["attempt_unverified"]);
  });
});

test("standing queue refuses a grant shorter than the native upload runway", async t => {
  for (const activeSeconds of [185, 186]) {
    await t.test(String(activeSeconds), async child => {
      const queued = await standingQueueFixture(child);
      const projection = queued.content[queued.envPath + "/variables/CLARITY_STANDING_GRANT"];
      projection.value = JSON.stringify({ ...JSON.parse(projection.value), activeSeconds });
      queued.stage.standing.grantSha256 = hash(projection.value);
      const { result } = await queued.invoke();
      if (activeSeconds === 185) {
        assert.equal(result.status, "blocked");
        assert.deepEqual(result.blockers, ["grant_unverified"]);
      } else {
        assert.equal(result.status, "ready_to_queue_standing", JSON.stringify(result));
        assert.equal(result.approvalKey, undefined);
      }
    });
  }
});

test("the recorded compatibility posture is required for direct approval", async t => {
  const current = await admittedCase(t, admissions[0]);
  current.stage.protection.allowDirectApproval = false;
  assert.ok((await current.invoke()).result.blockers.includes("protection_mismatch"));
});

test("Deployment reconciliation requires the exact original cleanup receipts and earlier source revision", async t => {
  const candidate = admissions.find(row => row[0] === deploy && row[1] === "reconcile");
  const current = await admittedCase(t, candidate);
  const predecessor = current.content["actions/runs/1203"];
  const inventory = current.content["actions/runs/1203/artifacts?per_page=100"];
  const park = inventory.artifacts.find(artifact => artifact.name.endsWith("-park-intent"));
  assert.ok(park);
  const refused = async () => {
    const { result } = await current.invoke();
    assert.deepEqual(result.blockers, ["prerequisite_unverified"]);
    assert.deepEqual(result.missingPrerequisites, ["deployment-recovery"]);
  };
  predecessor.head_sha = revision;
  await refused();
  predecessor.head_sha = priorRevision;
  inventory.artifacts.splice(inventory.artifacts.indexOf(park), 1);
  inventory.total_count--;
  await refused();
  inventory.artifacts.push(park, { ...park, id: park.id + 100, name: "deployment-1203-park-confirmation" });
  inventory.total_count += 2;
  await refused();
  inventory.artifacts.pop();
  inventory.total_count--;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");

  const originalScope = JSON.parse(current.request.inputs.reconciliation_scope);
  for (const field of ["originalWindowStart", "originalWindowEnd"]) {
    const malformed = JSON.stringify({ ...originalScope, [field]: [originalScope[field]] });
    current.request.inputs.reconciliation_scope = malformed;
    current.stage.evidence["deployment-recovery"].inputDigests.reconciliation_scope = hash(malformed);
    current.stage.dispatchGrants[0].inputDigests.reconciliation_scope = hash(malformed);
    const { result } = await current.invoke();
    assert.deepEqual(result.blockers, ["case_inputs_invalid"]);
  }
});

test("Deployment reconciliation uses the original dispatch window for both predecessors", async t => {
  const [workflow, mode, lane, inputs, prerequisites] = admissions.find(row => row[0] === deploy && row[1] === "reconcile");
  const originalEnd = Date.parse(startsAt) - 60 * 60_000;
  const originalStart = originalEnd - 60 * 60_000;
  const utcSecond = instant => new Date(instant).toISOString().replace(/\.000Z$/u, "Z");
  const originalWindowStart = utcSecond(originalStart);
  const originalWindowEnd = utcSecond(originalEnd);
  const reconciliationInputs = {
    ...inputs,
    reconciliation_scope: JSON.stringify({ ...JSON.parse(inputs.reconciliation_scope), originalWindowStart, originalWindowEnd }),
  };
  const current = await admittedCase(t, [workflow, mode, lane, reconciliationInputs, prerequisites]);
  const baseline = current.content["actions/runs/1202"];
  const exercise = current.content["actions/runs/1203"];
  baseline.created_at = originalWindowStart;
  exercise.created_at = utcSecond(originalEnd - 1_000);
  const fresh = (await current.invoke()).result;
  assert.equal(fresh.status, "ready_to_queue", JSON.stringify(fresh));

  for (const [predecessor, prerequisite] of [[baseline, "deployment-baseline"], [exercise, "deployment-recovery"]]) {
    const validCreatedAt = predecessor.created_at;
    for (const createdAt of [utcSecond(originalStart - 1_000), originalWindowEnd, observed]) {
      predecessor.created_at = createdAt;
      const { result } = await current.invoke();
      assert.deepEqual(result.blockers, ["prerequisite_unverified"]);
      assert.deepEqual(result.missingPrerequisites, [prerequisite]);
    }
    predecessor.created_at = validCreatedAt;
  }

  const { result } = await current.invoke({ now: Date.parse(endsAt) - 24 * 60_000 });
  assert.deepEqual(result.blockers, ["approval_window_unavailable"]);
});

test("the read-only Deployment closure path has no registry install dependency", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(join(root, "packages/builder-core/package.json"));
  const workflow = require("yaml").parse(await readFile(join(root, ".github/workflows", deploy), "utf8"));
  const steps = workflow.jobs.staging.steps;
  const plan = steps.findIndex(step => step.id === "plan-restore-inert");
  const install = steps.findIndex(step => step.run?.includes("install --frozen-lockfile --ignore-scripts"));
  const publish = steps.findIndex(step => step.id === "restore-inert-attempt");
  assert.ok(plan < install && install < publish, "inspect without using the package registry");
  assert.equal(steps[install].if, "steps.plan-restore-inert.outputs.needed == 'true'");
});

test("synthetic and combined Deployment admit only an explicitly governed same-operator limitation", async t => {
  for (const lane of [synthetic, deployment]) {
    await t.test(lane, async child => {
      const current = await admittedCase(child, admissions.find(row => row[2] === lane));
      const { protection } = current.stage;
      protection.reviewerId = actor;
      protection.reviewerIds = [actor];
      current.metadata.protection_rules[0].reviewers[0].reviewer = { id: actor, login: "initiator" };
      if (lane === deployment) {
        const reviewerSlot = current.variables.find(entry => entry.name === "STAGING_REVIEWER");
        reviewerSlot.value = "initiator";
        current.stage.variables[reviewerSlot.name] = hash(reviewerSlot.value);
      }
      assert.deepEqual((await current.invoke()).result.blockers, ["protection_mismatch"]);
      protection.sameOperatorDecision = "owner-verified single-operator limitation";
      assert.equal((await current.invoke()).result.status, "ready_to_queue");
    });
  }
});

test("the D1 readback needs all retained inputs and the selected job's read token only", async t => {
  const current = await admittedCase(t, admissions.find(row => row[1] === "readback"));
  configureSlots(current, ["D1_STAGING_ACCOUNT_ID", "D1_STAGING_ORIGIN", "D1_WORKER_READ_TOKEN"], {});
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  delete current.request.inputs.retained_version_sha256;
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));
});

test("D1 baseline refuses a completed dispatch of either mode on the same revision", async t => {
  for (const mode of ["bootstrap", "readback"]) {
    await t.test(mode, async child => {
      const current = await admittedCase(child, admissions.find(([workflow, testCase]) =>
        workflow === d1Baseline && testCase === mode));
      current.content[revisionHistoryPath(d1Baseline)] = {
        total_count: 1, workflow_runs: [run(1305, d1Baseline)],
      };
      const { result } = await current.invoke();
      assert.deepEqual(result.blockers, ["dispatch_history_unverified"]);
    });
  }
});

test("D1 and combined Deployment require authority evidence for current main even under a standing dispatch grant", async t => {
  const authorityProofs = [
    [d1Baseline, "bootstrap", "d1-provisioning"],
    [d1Baseline, "readback", "d1-retained-baseline"],
    [d1Exercise, "exercise", "d1-custody"],
    [deploy, "baseline", "deployment-authority"],
  ];
  for (const [workflow, mode, evidence] of authorityProofs) {
    await t.test(workflow + " " + mode, async child => {
      const current = await admittedCase(child, admissions.find(row => row[0] === workflow && row[1] === mode));
      current.stage.inputs = { [workflow]: { [mode]: current.request.inputs } };
      current.request.inputs = {};
      const { inputDigests } = current.stage.evidence[evidence];
      inputDigests.expected_revision = hash(priorRevision);
      const { result } = await current.invoke();
      assert.deepEqual(result.blockers, ["prerequisite_unverified"]);
      assert.deepEqual(result.missingPrerequisites, [evidence]);
      inputDigests.expected_revision = hash(revision);
      assert.equal((await current.invoke()).result.status, "ready_to_queue");
    });
  }
});

test("retained provider state requires the original held custody before queueing a continuation", async t => {
  const continuations = [
    ["background-job-delivery-continuation.yml", "continue", queueOriginal[0]],
    [topology, "inspect", queueOriginal[0]],
    [d1Exercise, "continue", d1RetainedRuns[0][0]],
    [deploy, "exercise", deploymentBaseline[0]],
    [deploy, "recover", Number(deploymentRecovery.exercise_run_id)],
    [deploy, "reconcile", Number(deploymentReconciliation.exercise_run_id)],
  ];
  for (const [workflow, mode, predecessor] of continuations) {
    await t.test(workflow + " " + mode, async child => {
      const current = await admittedCase(child, admissions.find(row => row[0] === workflow && row[1] === mode &&
        (workflow !== topology || row[3].published_worker_sha256)));
      const { lease } = current.stage;
      lease.state = "available";
      delete lease.runId;
      const { result } = await current.invoke();
      assert.deepEqual(result.blockers, ["lease_unverified"]);
      Object.assign(lease, { state: "held", scopeSha256: scope });
      assert.deepEqual((await current.invoke()).result.blockers, ["lease_unverified"]);
      if (workflow === d1Exercise) {
        lease.runId = d1RetainedRuns[1][0];
        assert.deepEqual((await current.invoke()).result.blockers, ["lease_unverified"]);
      }
      lease.runId = predecessor;
      assert.equal((await current.invoke()).result.status, "ready_to_queue");
    });
  }
});

test("a retained Queue continuation may use its exact held custody while an unrelated claim blocks", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === "background-job-delivery-continuation.yml"));
  current.stage.lease.state = "held";
  current.stage.lease.runId = queueOriginal[0];
  current.stage.lease.scopeSha256 = scope;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  current.stage.lease.runId += 1;
  assert.ok((await current.invoke()).result.blockers.includes("lease_unverified"));
});

test("reusable predecessor inputs can be inherited without repinning the revision", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === calendly));
  const inherited = { ...current.request.inputs };
  current.stage.inputs = { [calendly]: { exercise: { ...inherited, expected_revision: priorRevision } } };
  current.request.inputs = { calendly_closed_run_id: "" };
  const { result } = await current.invoke();
  assert.equal(result.status, "ready_to_queue");
  assert.equal(result.inputsSha256, submittedInputsDigest({ ...inherited, expected_revision: revision }));
  current.request.inputs.calendly_closed_run_id = "1206";
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));
});

test("the acquired operator lease can be bound before a run exists and remains tied after dispatch", async t => {
  const current = await fixture(t);
  const ready = (await current.invoke()).result;
  current.stage.lease.state = "held";
  current.stage.lease.scopeSha256 = scope;
  const reserved = (await current.invoke()).result;
  assert.equal(reserved.status, "ready_to_queue");
  assert.equal(reserved.approvalKey, ready.approvalKey);
  current.stage.lease.scopeSha256 = stageVersion;
  assert.ok((await current.invoke()).result.blockers.includes("lease_unverified"));
});

test("an admitted protected job stays attached to its run without a new approval request", async t => {
  const current = await fixture(t);
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey, { status: "in_progress" });
  current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"].jobs[0].status = "in_progress";
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["dispatch_already_started"]);
  assert.equal(result.reviewUrl, undefined);
  assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
});

test("a retained D1 run requires its skipped qualification evidence on the protected job", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "continue"));
  current.content["actions/runs/48427501816/attempts/1/jobs?per_page=3"].jobs[0].conclusion = "success";
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
});

test("a dispatch intent without a confirmed run cannot authorize a second call", async t => {
  const current = await fixture(t);
  const ready = (await current.invoke()).result;
  current.request.dispatch = { approvalKey: ready.approvalKey };
  current.stage.lease.state = "held";
  current.stage.lease.scopeSha256 = scope;
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_intent_unresolved"));
});


test("a future compiled qualification can combine tested partitions without sharing a case", () => {
  return import("../../scripts/lib/certification-qualification.mjs").then(({ compiledQualificationJobs, verifiedQualification }) => {
    const selected = compiledQualificationJobs({ scopes: ["contracts", "analytics", "contact"] });
    assert.deepEqual(selected.map(item => item.name), [
      "Compiled CLI (contracts)", "Compiled CLI (analytics-public-profiles)", "Compiled CLI (analytics-app-and-install-order)",
      "Compiled CLI (contact-composition-and-preservation)", "Compiled CLI (contact-environment-profiles)",
    ]);
    for (const scopes of [[], ["analytics", "analytics"], ["analytics", "analytics-public-profiles"]]) {
      assert.equal(compiledQualificationJobs({ scopes }), undefined);
    }
    const jobs = selected.map(({ name, steps }, index) => ({
      ...currentJob(name, 1440 + index, "completed", "success"),
      steps: steps.map(step => ({ name: step, status: "completed", conclusion: "success" })),
    }));
    const bound = { id: currentRunId, head_sha: revision };
    assert.equal(verifiedQualification(jobs, bound, selected), true);
    assert.equal(verifiedQualification(jobs.slice(0, -1), bound, selected), false);
  });
});

test("the manual certification cannot reduce qualification by deleting a dependency or group", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === clarityExercise));
  const { createRequire } = await import("node:module");
  const { parse } = createRequire(join(root, "packages/builder-core/package.json"))("yaml");
  const { describeRequest } = await import("../../scripts/lib/live-test-readiness.mjs");
  const definition = parse(await readFile(join(root, ".github/workflows", clarityExercise), "utf8"));
  const describe = candidate => describeRequest(current.request, current.staging, {
    definition: candidate, workflowSha256: current.workflowSha256,
  }, revision, Date.now());
  assert.equal(describe(definition).context.job, "verify-and-deploy");
  for (const mutate of [
    value => { delete value.jobs["verify-and-deploy"].needs; },
    value => { value.jobs["verify-compiled-cli"].strategy.matrix.group.pop(); },
    value => { value.jobs["verify-compiled-cli"].steps.find(step => step.name === "Test compiled CLI scope")["continue-on-error"] = true; },
    value => { value.jobs["verify-and-deploy"].if = "always()"; },
    value => { value.jobs["verify-compiled-cli"].env.CREDENTIAL = "${{ secrets['CREDENTIAL'] }}"; },
  ]) {
    const changed = structuredClone(definition);
    mutate(changed);
    assert.deepEqual(describe(changed).blockers, ["workflow_contract_changed"]);
  }
});

test("readiness only accepts closure after failed readiness when browser traffic was skipped", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === clarityExercise));
  const { jobs: [job] } = current.content["actions/runs/" + previousRunId + "/attempts/1/jobs?per_page=100"];
  const step = name => job.steps.find(item => item.name === name);
  step("Verify protected readiness").conclusion = "failure";
  step("Test protected Clarity journey").conclusion = "skipped";
  step("Report protected traffic checkpoint").conclusion = "skipped";
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  step("Test protected Clarity journey").conclusion = "failure";
  assert.deepEqual((await current.invoke()).result.blockers, ["prerequisite_unverified"]);
  step("Test protected Clarity journey").conclusion = "skipped";
  step("Verify closed anonymous access").conclusion = "skipped";
  assert.deepEqual((await current.invoke()).result.blockers, ["prerequisite_unverified"]);
});

test("matrix qualification resolves every actual job label before native review", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === "clarity-certification.yml"));
  const ready = (await current.invoke()).result;
  setPending(current, ready.approvalKey);
  const jobs = await compiledJobsFor(clarityExercise);
  jobs.push(currentJob("verify-and-deploy", 1500, "waiting"));
  const path = "actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100";
  current.content[path] = { total_count: jobs.length, jobs };
  const result = (await current.invoke()).result;
  assert.equal(result.status, "awaiting_environment_review", JSON.stringify(result));
  assert.match(result.reviewKey, /^[a-f0-9]{64}$/u);
  for (const invalid of ["duplicate job", "duplicate id", "foreign head", "foreign run", "second attempt", "duplicate step"]) {
    const changed = structuredClone(jobs);
    if (invalid === "duplicate job") changed.push({ ...changed[1], id: 9999 });
    if (invalid === "duplicate id") changed[1].id = changed[0].id;
    if (invalid === "foreign head") changed[1].head_sha = priorRevision;
    if (invalid === "foreign run") changed[1].run_id = currentRunId + 1;
    if (invalid === "second attempt") changed[1].run_attempt = 2;
    if (invalid === "duplicate step") changed[1].steps.push({ ...changed[1].steps.find(step => step.name === "Test compiled CLI scope") });
    current.content[path] = { total_count: changed.length, jobs: changed };
    assert.deepEqual((await current.invoke()).result.blockers, ["pending_review_unverified"], invalid);
  }
  for (const job of jobs.filter(job => job.name.startsWith("Compiled CLI"))) {
    job.conclusion = "failure";
    current.content[path] = { total_count: jobs.length, jobs };
    assert.deepEqual((await current.invoke()).result.blockers, ["qualification_failed"], job.name);
    job.conclusion = "success";
  }
});

test("D1 bootstrap and readback share an environment but require the selected job", async t => {
  const current = await admittedCase(t, admissions.find(row => row[1] === "readback"));
  const ready = (await current.invoke()).result;
  setPending(current, ready.approvalKey);
  const path = "actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100";
  current.content[path].jobs[0].name = "bootstrap";
  assert.ok((await current.invoke()).result.blockers.includes("pending_review_unverified"));
  current.content[path].jobs[0].name = "readback";
  assert.equal((await current.invoke()).result.status, "awaiting_environment_review");
});

test("preparation grant cannot be transferred to changed inputs, source, or an earlier window", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === analytics && row[3].reuse_revision));
  const { request, stage } = current;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  delete request.inputs.reuse_revision;
  addProof(current, "analytics-resource-state");
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
  request.inputs.reuse_revision = priorRevision;
  stage.dispatchGrants[0].workflowSha256 = stageVersion;
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
  stage.dispatchGrants[0].workflowSha256 = current.workflowSha256;
  stage.dispatchGrants[0].startsAt = new Date(Date.now() - 2 * 60_000).toISOString();
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
});

test("D1 cannot consume the one-shot revision twice or admit another configured reviewer", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
  const past = run(1305, d1Exercise);
  current.content[revisionHistoryPath(d1Exercise)] = { total_count: 1, workflow_runs: [past] };
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_history_unverified"));
  current.content[revisionHistoryPath(d1Exercise)] = { total_count: 0, workflow_runs: [] };
  current.stage.protection.reviewerIds.push(920);
  current.metadata.protection_rules[0].reviewers.push({ type: "User", reviewer: { id: 920 } });
  assert.ok((await current.invoke()).result.blockers.includes("protection_mismatch"));
});

test("combined recovery refuses an unbound published confirmation", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "recover"));
  const inventory = current.content["actions/runs/1203/artifacts?per_page=100"];
  inventory.artifacts.push(artifact(2100, "deployment-1203-deploy-confirmation", 1203, revision));
  inventory.total_count += 1;
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
});

test("an apparently matching analytics artifact must be unique across the repository", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === analytics && row[3].reuse_revision));
  const name = "analytics-certification-worker-identity-" + priorRevision;
  const inventory = current.content["actions/artifacts?name=" + name + "&per_page=100"];
  inventory.artifacts.push(artifact(2200, name, 1299));
  inventory.total_count += 1;
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
});

test("recovery uses its active control-plane credentials without requesting an exercise Access token", async t => {
  for (const row of admissions.filter(row => row[0] === deploy && row[1] !== "exercise" ||
      row[0] === analytics && row[1] === "cleanup")) {
    const current = await admittedCase(t, row);
    for (const slot of accessSlots) current.stage.secrets[slot].validUntil = observed;
    assert.equal((await current.invoke()).result.status, "ready_to_queue");
  }
});

test("a published Queue diagnostic can reuse the exact retained lease and reject a malformed queue ID", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === topology && row[3].published_worker_sha256));
  current.stage.lease.state = "held";
  current.stage.lease.runId = queueOriginal[0];
  current.stage.lease.scopeSha256 = scope;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  const variable = current.variables.find(item => item.name === "QUEUE_STAGING_PRIMARY_ID");
  variable.value = "not-a-queue-id";
  current.stage.variables[variable.name] = hash(variable.value);
  const { result } = await current.invoke();
  assert.ok(result.blockers.includes("staging_configuration_mismatch"));
  assert.doesNotMatch(JSON.stringify(result), /not-a-queue-id/u);
});

test("exactly verified config bytes still need supported origins and input syntax", async t => {
  const current = await fixture(t);
  current.variables[0].value = "https://wrong-staging.invalid";
  current.stage.variables.DEPLOY_URL = hash(current.variables[0].value);
  assert.ok((await current.invoke()).result.blockers.includes("staging_configuration_mismatch"));
  const syntheticRun = await admittedCase(t, admissions.find(row => row[2] === synthetic));
  const input = "cloudflare_web_analytics_site_token";
  syntheticRun.request.inputs[input] = "not-a-site-token";
  syntheticRun.stage.dispatchGrants[0].inputDigests[input] = hash(syntheticRun.request.inputs[input]);
  addProof(syntheticRun, "synthetic-target", [], [input]);
  assert.ok((await syntheticRun.invoke()).result.blockers.includes("case_inputs_invalid"));
});

test("combined staging refuses the retired custom-zone slot", async t => {
  const current = await admittedCase(t, admissions.find(([workflow, mode]) => workflow === deploy && mode === "baseline"));
  configureSlots(current, [...deploySlots, "STAGING_ZONE_ID"], Object.fromEntries(
    current.variables.map(({ name, value }) => [name, value])));
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["slot_inventory_unexpected"]);
});

test("combined forward runs refuse fractional dates and too little containment time", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "baseline"));
  const end = current.variables.find(item => item.name === "STAGING_WINDOW_END");
  end.value = endsAt.replace(/Z$/u, ".000Z");
  current.stage.variables[end.name] = hash(end.value);
  assert.ok((await current.invoke()).result.blockers.includes("staging_configuration_mismatch"));
  const shortened = new Date(Date.now() + 4 * 60_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
  end.value = shortened;
  current.stage.variables[end.name] = hash(shortened);
  current.request.scope.endsAt = shortened;
  const params = new URLSearchParams({ event: "workflow_dispatch", head_sha: revision,
    created: startsAt + ".." + shortened, per_page: "100" });
  current.content["actions/workflows/" + deploy + "/runs?" + params] = { total_count: 0, workflow_runs: [] };
  assert.deepEqual((await current.invoke()).result.blockers, ["approval_window_unavailable"]);
});

test("combined staging requires the canonical configured UTC bounds", async t => {
  const { stagingConfigurationMatches } = await import("../../scripts/lib/live-test-routes.mjs");
  const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "baseline"));
  const start = "2027-03-01T09:55:00Z";
  const end = "2027-03-01T11:00:00Z";
  const description = { context: { environment: deployment }, stage: current.stage,
    startsAt: Date.parse(start), endsAt: Date.parse(end) };
  const values = new Map(current.variables.map(({ name, value }) => [name, value]));
  values.set("STAGING_WINDOW_START", start);
  values.set("STAGING_WINDOW_END", end);
  assert.ok(stagingConfigurationMatches(description, values, current.metadata));
  values.set("STAGING_WINDOW_END", "2027-02-29T11:00:00Z");
  assert.equal(stagingConfigurationMatches(description, values, current.metadata), false);
});

test("missing run-specific inputs and lane evidence identify every known prerequisite before a prompt", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
  current.request.inputs = {};
  assert.deepEqual((await current.invoke()).result.missingInputs.sort(), Object.keys(d1Inputs).sort());
  const diagnosticRun = await fixture(t);
  delete diagnosticRun.stage.setup;
  delete diagnosticRun.stage.evidence[closureEvidence];
  delete diagnosticRun.stage.lease;
  const { result } = await diagnosticRun.invoke();
  assert.deepEqual(result.missingPrerequisites, [closureEvidence]);
  assert.ok(result.blockers.includes("staging_record_unverified"));
  assert.ok(result.blockers.includes("lease_unverified"));
  assert.equal(result.approvalKey, undefined);
});

test("a lost dispatch receipt on the shared lease blocks a fresh request", async t => {
  const current = await fixture(t);
  const ready = (await current.invoke()).result;
  current.stage.lease.state = "held";
  current.stage.lease.scopeSha256 = scope;
  current.stage.lease.dispatch = { approvalKey: ready.approvalKey };
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_intent_unresolved"));
});

test("combined exercise inherits only its exact held baseline and selected reviewer", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "exercise"));
  current.stage.lease.state = "held";
  current.stage.lease.scopeSha256 = scope;
  current.stage.lease.runId = 1202;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  const reviewerSlot = current.variables.find(item => item.name === "STAGING_REVIEWER");
  reviewerSlot.value = "different-reviewer";
  current.stage.variables[reviewerSlot.name] = hash(reviewerSlot.value);
  assert.ok((await current.invoke()).result.blockers.includes("staging_configuration_mismatch"));
});

test("legacy Web3Forms accepts explicit false with its own input grant", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === "web3forms-certification.yml"));
  const omitted = (await current.invoke()).result;
  assert.equal(omitted.status, "ready_to_queue");

  const grant = current.stage.dispatchGrants[0];
  current.request.inputs.allow_same_revision = false;
  grant.inputDigests.allow_same_revision = hash("false");
  const explicit = (await current.invoke()).result;
  assert.equal(explicit.status, "ready_to_queue");
  assert.notEqual(explicit.inputsSha256, omitted.inputsSha256);
  assert.notEqual(explicit.approvalKey, omitted.approvalKey);

  delete grant.inputDigests.allow_same_revision;
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));

  current.request.inputs.allow_same_revision = true;
  grant.inputDigests.allow_same_revision = hash("true");
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));

  current.request.inputs = { allow_same_revision: false, predecessor_workflow: "web3forms-certification.yml" };
  grant.inputDigests = { allow_same_revision: hash("false"), predecessor_workflow: hash("web3forms-certification.yml") };
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));
});

function web3ScopedInputs(options = {}) {
  const from = options.source ?? clarityExercise;
  const id = options.id ?? previousRunId;
  const head = options.head ?? protectedClarityPredecessorRevision;
  const archives = options.archives ?? clarityFixed[2];
  return clarityInputs(clarityExercise, [id, from, archives, { head_sha: head }], {
    ...(from !== clarityExercise ? { predecessor_workflow: from } : {}),
    ...options.extra,
  });
}

test("scoped Web3Forms readiness accepts an independently bound Clarity predecessor", async t => {
  const web3 = "web3forms-certification.yml";
  const inputs = web3ScopedInputs();
  const archived = [...clarityFixed.slice(0, 3), { ...clarityFixed[3],
    display_title: "Clarity staging " + "e".repeat(64) }];
  const current = await admittedCase(t, [web3, "exercise", integration, inputs, [
    [closureEvidence, [archived], ["scope_sha256", "predecessor_evidence", "allow_same_revision"]], ["web3forms-form"],
  ]]);
  const key = "/runs?event=workflow_dispatch&head_sha=" + revision + "&per_page=100";
  for (const file of [clarityExercise, diagnostic, web3]) {
    current.content["actions/workflows/" + file + key] ??= { total_count: 0, workflow_runs: [] };
    current.content["actions/workflows/" + file] ??= {
      id: workflowId, path: ".github/workflows/" + file, state: "active",
    };
  }
  current.stage.dispatchGrants[0].revision = revision;
  const { jobs: [job] } = current.content["actions/runs/" + previousRunId + "/attempts/1/jobs?per_page=100"];
  job.steps.unshift({ name: "Upload controlled Clarity preparation proof", number: 19, status: "completed", conclusion: "success" });
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
});

test("a scoped Web3Forms closure supports later Web3Forms and the return to Clarity", async t => {
  const web3 = "web3forms-certification.yml";
  for (const [consumer, id, head] of [[web3, 82111, priorRevision], [clarityExercise, 82112, revision]]) {
    const archives = [
      { id: id + 10, name: "web3forms-staging-parked-worker-identity", metadata: { digest: "sha256:" + "1".repeat(64) } },
      { id: id + 20, name: "web3forms-staging-closure", metadata: { digest: "sha256:" + "2".repeat(64) } },
    ];
    const bound = web3ScopedInputs({ source: web3, id, head, archives, extra: { allow_same_revision: head === revision } });
    const archived = [id, web3, archives, { head_sha: head, created_at: clarityCreatedAt, updated_at: clarityClosedAt,
      display_title: "Web3Forms staging " + "e".repeat(64), conclusion: "failure" }];
    const current = await admittedCase(t, [consumer, "exercise", integration, bound, [
      ["web3forms-closure", [archived], ["scope_sha256", "predecessor_workflow", "predecessor_evidence", "allow_same_revision"]],
      [consumer === web3 ? "web3forms-form" : "clarity-settings"],
    ]]);
    current.stage.dispatchGrants[0].revision = revision;
    for (const name of [clarityExercise, diagnostic, web3]) {
      current.content[revisionHistoryPath(name)] ??= { total_count: 0, workflow_runs: [] };
      current.content["actions/workflows/" + name] ??= { id: workflowId, path: ".github/workflows/" + name, state: "active" };
    }
    current.content["actions/runs/" + id + "/approvals"] = [{ state: "approved", user: { id: reviewer },
      environments: [{ id: 401, name: integration }] }];
    const prior = current.content["actions/runs/" + id];
    if (head === revision) current.content[revisionHistoryPath(web3)] = { total_count: 1, workflow_runs: [prior] };
    const job = { id: clarityJobId, name: "verify-and-deploy", run_id: id, head_sha: head, run_attempt: 1,
      status: "completed", conclusion: "failure", steps: [
        ["Prepare staging artifact", "success"], ["Test generated staging site in Workerd", "success"],
        ["Deploy closed Worker", "success"], ["Upload parked Worker identity", "success"],
        ["Open protected Worker route", "failure"], ["Verify protected readiness", "skipped"], ["Test protected staging site", "skipped"],
        ["Record protected browser outcomes", "skipped"], ["Close protected Worker route", "success"],
        ["Verify closed anonymous access", "success"], ["Upload staging closure evidence", "success"], ["Upload protected staging receipt", "skipped"],
      ].map(([name, conclusion], index) => ({ name, conclusion, status: "completed", number: index + 1 })),
    };
    current.content["actions/runs/" + id + "/attempts/1/jobs?per_page=100"] = { total_count: 1, jobs: [job] };
    const { result: ready } = await current.invoke();
    assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
    const inventory = current.content["actions/runs/" + id + "/artifacts?per_page=100"];
    const [parked, closure] = inventory.artifacts;
    const assertPredecessorRefused = async () =>
      assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
    inventory.artifacts = [parked];
    inventory.total_count = 1;
    await assertPredecessorRefused();
    inventory.artifacts = [parked, closure];
    inventory.total_count = 2;
    const expiry = closure.expires_at;
    closure.expires_at = startsAt;
    await assertPredecessorRefused();
    closure.expires_at = expiry;
    if (head === revision) {
      current.content[revisionHistoryPath(web3)] = { total_count: 0, workflow_runs: [] };
      await assertPredecessorRefused();
      current.content[revisionHistoryPath(web3)] = { total_count: 1, workflow_runs: [prior] };
    }
    setPending(current, ready.approvalKey);
    const jobs = [...await compiledJobsFor(consumer), currentJob("verify-and-deploy", 1500, "waiting")];
    current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"] = { total_count: jobs.length, jobs };
    const { result: pending } = await current.invoke();
    assert.equal(pending.status, "awaiting_environment_review", JSON.stringify(pending));
    assert.equal(pending.approvalKey, ready.approvalKey);
    assert.notEqual(pending.reviewKey, pending.approvalKey);
    assert.notEqual(ready.inputsSha256, ready.approvalKey);
    if (consumer === web3) {
      current.content[revisionHistoryPath(clarityExercise)] = { total_count: 1,
        workflow_runs: [run(id + 200, clarityExercise, { display_title: "Clarity staging " + scope })] };
      assert.ok((await current.invoke()).result.blockers.includes("dispatch_history_unverified"));
    }
  }
});

test("a predecessor proof includes the digest available for its hosted artifact", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === "web3forms-certification.yml"));
  const [predecessor] = current.stage.evidence["calendly-closure"].runs;
  const [reference] = predecessor.artifacts;
  delete reference.digest;
  const missing = await current.invoke();
  assert.deepEqual(missing.result.blockers, ["prerequisite_unverified"]);

  const inventory = current.content["actions/runs/" + predecessor.id + "/artifacts?per_page=100"];
  delete inventory.artifacts.find(entry => entry.id === reference.id).digest;
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
});

test("manual Clarity reconciliation requires continuous custody, exact evidence and the native review", async t => {
  const archived = [51398970756, clarityExercise, [
    { id: 17693827356, name: "clarity-staging-parked-worker-identity",
      metadata: { digest: "sha256:e39a58db7c4107e2fe052ab013993386d25d4159cb75fbb5a136f94a523b5730" } },
    { id: 17692599588, name: "clarity-staging-closure",
      metadata: { digest: "sha256:350ddeaef5399b8da868e1779d5791375334ad183f6e67da9d8083e017786ff8" } },
  ], { head_sha: "86a015b6872785f32c9612fbef9581a55ae16ef8", conclusion: "failure" }];
  const reconciliation = {
    runId: 52570240082, jobId: 162680673549, headSha: "893349275d1f761279965bac06eb754ca390d124",
    scopeSha256: "1c144d6031135f27712182261b5a872c3de051bb1878d7fb27ccdc5a47397c08",
    preparationArtifact: { id: 18169294051, sha256: "82604ed1b4f31522d0e60754e4deb408c537ce1ac219247aa6369e1010dc7332" },
    deploymentSha256: "e919b894a1a51723f6f7cf4d435d6e7b9d5039ceeb99160e65c235fe86b9f2a5",
    versionSha256: "f8dc5d10a61edd294a79475483a650e837c70d03268ec2278eb7ec269df189e5",
  };
  const { id, sha256 } = reconciliation.preparationArtifact;
  const failed = [reconciliation.runId, clarityExercise, [
    { id, name: "clarity-staging-preparation", metadata: { digest: "sha256:" + sha256 } },
  ], { head_sha: reconciliation.headSha, conclusion: "failure", display_title: "Clarity staging " + reconciliation.scopeSha256 }];
  const bound = clarityInputs(clarityExercise, archived, { reconciliation_evidence: JSON.stringify(reconciliation) });
  bound.predecessor_evidence = JSON.stringify({ ...JSON.parse(bound.predecessor_evidence), jobId: 158836462356 });
  const current = await admittedCase(t, [clarityExercise, "exercise", integration, bound, [
    [closureEvidence, [archived]], ["clarity-reconciliation", [failed], ["scope_sha256", "reconciliation_evidence"]],
    ["clarity-settings"],
  ]]);
  const job = runId => current.content["actions/runs/" + runId + "/attempts/1/jobs?per_page=100"].jobs[0];
  job(archived[0]).id = 158836462356;
  const interruptedJob = job(failed[0]);
  interruptedJob.id = reconciliation.jobId;
  interruptedJob.steps = [
    ...["Verify closed staging predecessor", "Prepare controlled Clarity candidate", "Upload controlled Clarity preparation proof"]
      .map((name, index) => ({ name, status: "completed", number: 19 + index, conclusion: "success" })),
    ...interruptedJob.steps.map((step, index) => ({ ...step, conclusion: index === 0 ? "failure" : "skipped" })),
  ];
  const released = await current.invoke();
  assert.deepEqual(released.result.blockers, ["lease_unverified"]);
  Object.assign(current.stage.lease, { state: "held", scopeSha256: scope, runId: failed[0] });
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));

  current.stage.lease.runId = archived[0];
  assert.deepEqual((await current.invoke()).result.blockers, ["lease_unverified"]);
  current.stage.lease.runId = failed[0];
  const opened = interruptedJob.steps.find(step => step.name === "Open protected Worker route");
  opened.conclusion = "success";
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
  opened.conclusion = "skipped";
  const proof = current.stage.evidence["clarity-reconciliation"];
  proof.inputDigests.reconciliation_evidence = hash("other replacement");
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
  proof.inputDigests.reconciliation_evidence = hash(bound.reconciliation_evidence);

  setPending(current, ready.approvalKey);
  const jobs = [...await compiledJobsFor(clarityExercise), currentJob("verify-and-deploy", 1500, "queued")];
  current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"] = { total_count: jobs.length, jobs };
  const pending = await current.invoke();
  assert.equal(pending.result.status, "awaiting_environment_review", JSON.stringify(pending.result));

  const diagnosticRequest = await fixture(t);
  diagnosticRequest.request.inputs.reconciliation_evidence = bound.reconciliation_evidence;
  const diagnosticResult = (await diagnosticRequest.invoke()).result;
  assert.equal(diagnosticResult.status, "blocked");
  assert.equal(diagnosticResult.approvalKey, undefined);
});

test("both Clarity routes admit the retained closure and refuse unpinned predecessor evidence", async t => {
  const exercise = admissions.find(row => row[0] === clarityExercise);
  const inspection = admissions.find(row => row[0] === diagnostic);
  const cases = [
    ["superseded Clarity receipt", current => addProof(current, closureEvidence, [[48718096362, clarityExercise, [
      { id: 16542354228, name: "clarity-staging-parked-worker-identity",
        metadata: { digest: "sha256:7b3f27d7986ebb98f0cec59e427df1cbcf32b1afd22a6740e988cd4b3c993092" } },
      { id: 16544033693, name: "clarity-staging-closure",
        metadata: { digest: "sha256:e6b0872cb05d9c8a6d56db10e66f178562d7feeae09850c7f98b9294895c8b74" } },
    ], { head_sha: "ab78b37782e19f942f1f0ce79a59414ac1de61e5", conclusion: "failure" }]])],
    ["stale Web3Forms receipt", current => addProof(current, closureEvidence, [[47969037937,
      "web3forms-certification.yml", [
        { id: 16129555254, name: "web3forms-staging-parked-worker-identity" },
        { id: 16129525479, name: "web3forms-staging-closure" },
      ], { head_sha: "e54ab959bfa9397e1ae18ad1839b1abcdd6800cd" }]])],
    ["wrong attempt", (_current, { hostedRun }) => { hostedRun.run_attempt = 2; }],
    ["stale reconciliation", current => {
      current.stage.evidence[closureEvidence].observedAt = clarityCreatedAt;
    }],
    ["expired archive", (_current, { inventory }) => { inventory.artifacts[0].expired = true; }],
    ["overlapping predecessor", (_current, { hostedRun }) => { hostedRun.updated_at = startsAt; }],
    ["wrong native reviewer", current => {
      current.content["actions/runs/" + previousRunId + "/approvals"][0].user.id = reviewer + 1;
    }],
    ["missing protected job history", current => {
      current.content["actions/runs/" + previousRunId + "/attempts/1/jobs?per_page=100"] = { _http: 404 };
    }],
    ["wrong conclusion", (_current, { hostedRun, recordedRun }) => {
      hostedRun.conclusion = recordedRun.conclusion = "success";
    }],
    ["missing hosted and recorded digests", (_current, { inventory, recordedRun }) => {
      delete inventory.artifacts[0].digest;
      delete recordedRun.artifacts[0].digest;
    }],
    ["changed hosted and recorded digests", (_current, { inventory, recordedRun }) => {
      inventory.artifacts[1].digest = recordedRun.artifacts[1].digest = "sha256:" + hash("substitute");
    }],
    ["ambiguous archive", (_current, { inventory }) => {
      inventory.artifacts.push({ ...inventory.artifacts[0], id: 98765 });
      inventory.total_count++;
    }],
    ["artifact identifier reused under another name", (_current, { inventory }) => {
      inventory.artifacts.push({ ...inventory.artifacts[0], name: "unrelated-receipt" });
      inventory.total_count++;
    }],
    ["non-ancestral predecessor", current => {
      current.content["compare/" + protectedClarityPredecessorRevision + "..." + revision + "?per_page=1"].behind_by = 1;
    }],
  ];
  const state = current => ({
    hostedRun: current.content["actions/runs/" + previousRunId],
    inventory: current.content["actions/runs/" + previousRunId + "/artifacts?per_page=100"],
    recordedRun: current.stage.evidence[closureEvidence].runs[0],
  });
  for (const route of [exercise, inspection]) {
    await t.test(route[1], async t => {
      const current = await admittedCase(t, route);
      const { inventory } = state(current);
      inventory.artifacts.push(artifact(98765, "clarity-staging-traffic-checkpoint", previousRunId, protectedClarityPredecessorRevision));
      inventory.total_count++;
      const accepted = await current.invoke();
      assert.equal(accepted.result.status, "ready_to_queue", JSON.stringify(accepted.result));
      for (const [name, change] of cases) {
        await t.test(name, async t => {
          const candidate = await admittedCase(t, route);
          change(candidate, state(candidate));
          const refused = await candidate.invoke();
          assert.equal(refused.result.status, "blocked");
          assert.deepEqual(refused.result.missingPrerequisites, [closureEvidence]);
        });
      }
    });
  }
});

test("both Clarity routes require exact scoped evidence for a replacement parked before opening", async t => {
  const parkedRunId = 81200;
  const predecessor = [parkedRunId, clarityExercise, [
    { id: 81201, name: "clarity-staging-parked-worker-identity", metadata: { digest: "sha256:" + hash("new parked archive") } },
    { id: 81202, name: "clarity-staging-closure", metadata: { digest: "sha256:" + hash("parked refusal archive") } },
  ], { head_sha: priorRevision, conclusion: "failure", display_title: "Clarity staging " + hash("earlier approved scope") }];
  async function candidate(t, workflow) {
    const row = admissions.find(([name]) => name === workflow);
    const [, mode, lane, inputs, proofs] = row;
    const current = await admittedCase(t, [workflow, mode, lane, { ...inputs, ...clarityInputs(workflow, predecessor) },
      [[closureEvidence, [predecessor]], ...proofs.filter(([name]) => name !== closureEvidence)]]);
    const runPath = "actions/runs/" + parkedRunId;
    const job = current.content[runPath + "/attempts/1/jobs?per_page=100"].jobs[0];
    job.steps = [
      { name: "Upload controlled Clarity preparation proof", number: 21, status: "completed", conclusion: "success" },
      ...job.steps.map(step => {
        if (step.name === "Open protected Worker route") return { ...step, conclusion: "failure" };
        const skipped = ["Verify protected readiness", "Test protected Clarity journey", "Report protected traffic checkpoint"];
        return skipped.includes(step.name) ? { ...step, conclusion: "skipped" } : step;
      }),
    ];
    return { current, job, hostedRun: current.content[runPath], inventory: current.content[runPath + "/artifacts?per_page=100"] };
  }
  for (const workflow of [clarityExercise, diagnostic]) {
    await t.test(workflow, async t => {
      const { current } = await candidate(t, workflow);
      const { result } = await current.invoke();
      assert.equal(result.status, "ready_to_queue", JSON.stringify(result));
    });
  }
  for (const [name, change, blocker = "prerequisite_unverified"] of [
    ["missing preparation upload", ({ job }) => { job.steps.shift(); }],
    ["ambiguous opening outcome", ({ job }) => {
      job.steps.push({ ...job.steps.find(step => step.name === "Open protected Worker route"), conclusion: "cancelled" });
    }],
    ["contradictory traffic checkpoint", ({ job }) => {
      job.steps.find(step => step.name === "Report protected traffic checkpoint").conclusion = "success";
    }],
    ["unscoped predecessor", ({ hostedRun }) => { hostedRun.display_title = "Clarity staging"; }],
    ["substitute archived digest", ({ inventory }) => { inventory.artifacts[1].digest = "sha256:" + hash("substitute"); }],
    ["unbound current scope", ({ current }) => { delete current.stage.evidence[closureEvidence].inputDigests.scope_sha256; }],
    ["unapproved dispatch", ({ current }) => { current.stage.dispatchGrants = []; }, "preparatory_dispatch_unverified"],
  ]) {
    await t.test(name, async t => {
      const state = await candidate(t, diagnostic);
      change(state);
      const { result } = await state.current.invoke();
      assert.equal(result.status, "blocked");
      assert.ok(result.blockers.includes(blocker), JSON.stringify(result));
      if (blocker === "prerequisite_unverified") assert.deepEqual(result.missingPrerequisites, [closureEvidence]);
    });
  }
});

test("paired Analytics evidence includes the selected shared artifact digest", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === observability && row[3].analytics_exercise_run_id));
  const [predecessor] = current.stage.evidence["analytics-closure"].runs;
  const name = "analytics-certification-worker-identity-" + priorRevision;
  const reference = predecessor.artifacts.find(entry => entry.name === name);
  delete reference.digest;
  assert.deepEqual((await current.invoke()).result.blockers, ["prerequisite_unverified"]);
});

test("paired Analytics evidence refuses a repository-wide replacement from another run", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === observability && row[3].analytics_exercise_run_id));
  const name = "analytics-certification-worker-identity-" + priorRevision;
  current.content["actions/artifacts?name=" + name + "&per_page=100"].artifacts[0].workflow_run.id = 1299;
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
});

test("Analytics reuse after Observability cleanup keeps the dedicated workers.dev origin", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === analytics && row[3].reuse_revision));
  current.request.inputs.observability_cleanup_run_id = "1205";
  current.stage.dispatchGrants[0].inputDigests.observability_cleanup_run_id = hash("1205");
  addProof(current, "observability-closure", [[1205, observability, ["observability-staging-cleanup-identity"]]]);
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  const origin = current.variables.find(item => item.name === "DEPLOY_URL");
  origin.value = "https://different-owned.example";
  current.stage.variables.DEPLOY_URL = hash(origin.value);
  assert.ok((await current.invoke()).result.blockers.includes("staging_configuration_mismatch"));
});

test("an expired setup record reports independent lease, slot, prerequisite and dispatch blockers together", async t => {
  const current = await fixture(t);
  current.stage.setup.validUntil = observed;
  current.stage.lease.validUntil = observed;
  current.stage.secrets.CLOUDFLARE_DEPLOY_API_TOKEN.validUntil = observed;
  current.stage.variables.DEPLOY_URL = stageVersion;
  current.stage.evidence[closureEvidence].validUntil = observed;
  current.stage.dispatchGrants = [];
  const { result } = await current.invoke();
  assert.deepEqual([...result.blockers].sort(), [
    "staging_record_unverified", "lease_unverified", "credential_metadata_unverified",
    "configuration_metadata_unverified", "prerequisite_unverified", "preparatory_dispatch_unverified",
  ].sort());
  assert.deepEqual(result.missingCredentials, ["CLOUDFLARE_DEPLOY_API_TOKEN"]);
  assert.deepEqual(result.missingPrerequisites, [closureEvidence]);
  assert.equal(result.approvalKey, undefined);
});

test("D1 qualifies early and becomes reviewable inside the protected schedule window", async t => {
  for (const [minutesAhead, expectedStatus] of [[75, "preparing"], [45, "awaiting_environment_review"]]) {
    const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
    current.request.scope.endsAt = new Date(Date.now() + 120 * 60_000).toISOString();
    const scheduled = new Date(Math.floor(Date.now() / 60_000 + minutesAhead) * 60_000).toISOString();
    current.request.inputs.scheduled_time_utc = scheduled;
    current.stage.dispatchGrants[0].inputDigests.scheduled_time_utc = hash(scheduled);
    addProof(current, "d1-custody", [], [...Object.keys(d1Inputs), "expected_revision"]);
    const { result: ready } = await current.invoke();
    assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
    setPending(current, ready.approvalKey);
    d1PendingJobs(current);
    const { result } = await current.invoke();
    assert.equal(result.status, expectedStatus, JSON.stringify(result));
    assert.equal(Boolean(result.reviewKey), expectedStatus === "awaiting_environment_review");
  }
});

test("an incomplete request reports independent staging blockers in the same response", async t => {
  const current = await admittedCase(t, admissions.find(([workflow, mode]) => workflow === deploy && mode === "baseline"));
  delete current.request.inputs.authority_sha256;
  current.content[current.envPath] = { _http: 404 };
  current.stage.setup.validUntil = observed;
  current.stage.lease.validUntil = observed;
  current.stage.dispatchGrants = [];
  const { result } = await current.invoke();
  assert.deepEqual(result.missingInputs, ["authority_sha256"]);
  assert.deepEqual([...result.blockers].sort(), ["environment_missing", "inputs_invalid", "lease_unverified",
    "preparatory_dispatch_unverified", "staging_record_unverified"]);
  assert.equal(result.approvalKey, undefined);
});

test("compatibility refuses a nonpublic or non-root staging origin before direct approval", async t => {
  const current = await admittedCase(t, admissions[0]);
  for (const origin of ["http://test-deploy.demo.workers.dev", "https://test-deploy.demo.workers.dev/elsewhere",
    "https://127.0.0.1", privateOrigin]) {
    current.variables[0].value = origin;
    current.stage.variables.DEPLOY_URL = hash(origin);
    assert.deepEqual((await current.invoke()).result.blockers, ["staging_configuration_mismatch"]);
  }
});

test("Clarity and Analytics refuse build settings rejected by their protected jobs", async t => {
  const configurations = [
    ["clarity-certification.yml", "MICROSOFT_CLARITY_PROJECT_ID", "project-fixture"],
    [analytics, "GOOGLE_ANALYTICS_MEASUREMENT_ID", "G-fixture"],
    [analytics, "GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN", "site-fixture"],
  ];
  for (const [workflow, variable, value, origin] of [
    ...configurations, [analytics, "MICROSOFT_CLARITY_PROJECT_ID", "project-fixture", "https://staging-demo.example"],
  ]) {
    await t.test(workflow + " " + variable, async child => {
      const current = await admittedCase(child, admissions.find(row => row[0] === workflow && row[1] === "exercise"));
      if (origin) {
        current.variables.find(entry => entry.name === "DEPLOY_URL").value = origin;
        current.stage.variables.DEPLOY_URL = hash(origin);
      }
      const slot = current.variables.find(entry => entry.name === variable);
      slot.value = value;
      current.stage.variables[variable] = hash(value);
      assert.deepEqual((await current.invoke()).result.blockers, ["staging_configuration_mismatch"]);
    });
  }
});

test("cleanup evidence must come from a dispatch after the original exercise completed", async t => {
  for (const [workflow, mode, exerciseId, cleanupId] of [
    [calendly, "exercise", 1200, 1201],
    [observability, "reconcile", 1204, 1205],
  ]) {
    await t.test(workflow + " " + mode, async child => {
      const current = await admittedCase(child, admissions.find(row => row[0] === workflow && row[1] === mode));
      current.content["actions/runs/" + exerciseId].updated_at = observed;
      current.content["actions/runs/" + cleanupId].created_at = observed;
      const { result } = await current.invoke();
      assert.deepEqual(result.blockers, ["prerequisite_unverified"]);
    });
  }
});

test("a failed matrix qualification reports the bound run even while another job is active", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === "clarity-certification.yml"));
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey, { status: "in_progress", job: false });
  const jobs = [
    currentJob("Compiled CLI (contracts)", 1400, "completed", "failure"),
    currentJob("Compiled CLI (analytics-public-profiles)", 1401, "in_progress"),
  ];
  const inventory = { total_count: jobs.length, jobs };
  current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"] = inventory;
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["qualification_failed"]);
  assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
  assert.equal(result.reviewUrl, undefined);
  jobs[0].conclusion = "success";
  jobs.push(currentJob("verify-and-deploy", 1402, "completed", "skipped"));
  inventory.total_count = jobs.length;
  const { result: skipped } = await current.invoke();
  assert.deepEqual(skipped.blockers, ["protected_job_skipped"]);
  assert.equal(skipped.runUrl, result.runUrl);
});

test("pending D1 review rechecks the single dispatch for its revision", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
  const { result: ready } = await current.invoke();
  setPending(current, ready.approvalKey);
  const runPath = "actions/runs/" + currentRunId;
  d1PendingJobs(current);
  const historyPath = revisionHistoryPath(d1Exercise);
  current.content[historyPath] = {
    _after: runPath,
    prior: current.content[historyPath],
    current: { total_count: 2, workflow_runs: [current.content[runPath],
      run(currentRunId + 1, d1Exercise, { conclusion: "cancelled" })] },
  };
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["dispatch_history_unverified"]);
  assert.equal(result.reviewKey, undefined);
  assert.equal(result.reviewUrl, undefined);
});

test("a bound D1 run stays verifiable when its window for new approval has passed", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue");
  const scheduledAt = Date.parse(current.request.inputs.scheduled_time_utc);
  setPending(current, ready.approvalKey);
  d1PendingJobs(current);
  assert.equal((await current.invoke({ now: scheduledAt - 25 * 60_000 })).result.status, "awaiting_environment_review");
  const late = await current.invoke({ now: scheduledAt - 24 * 60_000 });
  assert.deepEqual(late.result.blockers, ["approval_window_unavailable"]);
  assert.equal(late.result.reviewUrl, undefined);
  const runUrl = "https://github.com/" + repository + "/actions/runs/" + currentRunId;
  assert.equal(late.result.runUrl, runUrl);
  const run = current.content["actions/runs/" + currentRunId];
  Object.assign(run, { status: "completed", conclusion: "success" });
  const completion = await current.invoke({ now: scheduledAt + 3 * 60_000 });
  assert.deepEqual(completion.result.blockers, ["dispatch_completed"]);
  assert.equal(completion.result.runUrl, runUrl);
  const fresh = await admittedCase(t, admissions.find(row => row[0] === d1Exercise && row[1] === "exercise"));
  assert.deepEqual((await fresh.invoke({ now: scheduledAt })).result.blockers, ["approval_window_unavailable"]);
});

test("combined Deployment reserves setup time before review and retains completed monitoring", async t => {
  const beforeEnd = minutes => Date.parse(endsAt) - minutes * 60_000;
  for (const [mode, minutes] of [["baseline", 17], ["exercise", 25]]) {
    const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === mode));
    const { result: ready } = await current.invoke({ now: beforeEnd(minutes) });
    assert.equal(ready.status, "ready_to_queue");
    setPending(current, ready.approvalKey);
    const runPath = "actions/runs/" + currentRunId;
    const boundRun = current.content[runPath];
    boundRun.display_title = "Cloudflare staging " + mode + " " + authority;
    current.content[runPath + "/jobs?filter=latest&per_page=100"].jobs[0].name = "staging";
    const query = new URLSearchParams({ event: "workflow_dispatch", head_sha: revision,
      created: startsAt + ".." + endsAt, per_page: "100" });
    current.content["actions/workflows/" + deploy + "/runs?" + query] = { total_count: 1, workflow_runs: [boundRun] };
    assert.equal((await current.invoke({ now: beforeEnd(minutes) })).result.status, "awaiting_environment_review");
    const late = await current.invoke({ now: beforeEnd(minutes - 1) });
    assert.deepEqual(late.result.blockers, ["approval_window_unavailable"]);
    assert.equal(late.result.reviewUrl, undefined);
    Object.assign(boundRun, { status: "completed", conclusion: "success" });
    const { result } = await current.invoke({ now: beforeEnd(1) });
    assert.deepEqual(result.blockers, ["dispatch_completed"]);
    assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
  }
  const recovery = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "recover"));
  assert.equal((await recovery.invoke({ now: beforeEnd(10) })).result.status, "ready_to_queue");
});

test("combined Deployment refuses an unapproved or rerun predecessor", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === deploy && row[1] === "exercise"));
  assert.equal((await current.invoke()).result.status, "ready_to_queue");
  const baselinePath = "actions/runs/" + deploymentBaseline[0];
  const approvalsPath = baselinePath + "/approvals";
  const originalApprovals = current.content[approvalsPath];
  current.content[approvalsPath] = [];
  const unapproved = await current.invoke();
  assert.deepEqual(unapproved.result.blockers, ["prerequisite_unverified"]);
  assert.equal(unapproved.result.approvalKey, undefined);
  current.content[approvalsPath] = originalApprovals;
  current.content[baselinePath].run_attempt = 2;
  const rerun = await current.invoke();
  assert.deepEqual(rerun.result.blockers, ["prerequisite_unverified"]);
  assert.equal(rerun.result.approvalKey, undefined);
});

test("pending Analytics review requires a receipt for the actual dispatch inputs", async t => {
  const current = await admittedCase(t, admissions.find(row => row[0] === analytics && row[1] === "exercise"));
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue");
  setPending(current, ready.approvalKey);
  const jobs = current.content["actions/runs/" + currentRunId + "/jobs?filter=latest&per_page=100"].jobs;
  jobs[0].name = "certify";
  const dispatch = current.stage.lease.dispatch;
  const receipt = dispatch.receipt;
  assert.equal((await current.invoke()).result.status, "awaiting_environment_review");
  for (const invalid of [
    { ...receipt, inputsSha256: submittedInputsDigest({ mode: "cleanup", expected_revision: revision,
      exercise_revision: priorRevision }) },
    { ...receipt, inputsSha256: submittedInputsDigest({ mode: "exercise", expected_revision: revision,
      reuse_revision: priorRevision }) },
    { ...receipt, runId: currentRunId + 1 },
    undefined,
  ]) {
    dispatch.receipt = invalid;
    const { result } = await current.invoke();
    assert.deepEqual(result.blockers, ["dispatch_receipt_unverified"]);
    assert.equal(result.reviewUrl, undefined);
    assert.equal(result.reviewKey, undefined);
  }
  current.content["actions/runs/" + currentRunId].status = "completed";
  const { result } = await current.invoke();
  assert.deepEqual(result.blockers, ["dispatch_completed"]);
  assert.equal(result.runUrl, "https://github.com/" + repository + "/actions/runs/" + currentRunId);
});

test("D1 admission refuses a schedule that normalizes to midnight", async () => {
  const { liveTestCase } = await import("../../scripts/lib/live-test-routes.mjs");
  const times = { revision, now: Date.parse("2027-03-01T23:15:00.000Z"), endsAt: Date.parse("2027-03-02T00:30:00.000Z") };
  const inputs = { ...d1Inputs, recovery_timestamp_utc: "2027-03-01T23:05:00.000Z" };
  assert.ok(liveTestCase(d1Exercise, "exercise", { ...inputs, scheduled_time_utc: "2027-03-02T00:00:00.000Z" }, times));
  assert.equal(liveTestCase(d1Exercise, "exercise", { ...inputs, scheduled_time_utc: "2027-03-01T24:00:00.000Z" }, times),
    undefined);
});

test("Clarity readiness refuses a private request whose dispatch scope input does not match", async t => {
  const current = await fixture(t);
  current.request.inputs.scope_sha256 = "e".repeat(64);
  const { result } = await current.invoke();
  assert.equal(result.status, "blocked");
  assert.ok(result.blockers.includes("case_inputs_invalid"), JSON.stringify(result));
});

test("Clarity requires a distinct revision-bound grant and history for same-revision dispatches", async t => {
  const current = await fixture(t);
  const priorTitle = "Clarity staging " + hash("distinct prior scope");
  const sameHead = [...clarityFixed.slice(0, 3), { head_sha: revision, conclusion: "failure", display_title: priorTitle }];
  current.request.inputs = clarityInputs(diagnostic, sameHead);
  addProof(current, closureEvidence, [sameHead]);
  const prior = current.content["actions/runs/" + previousRunId];
  const setHistory = rows => {
    current.content[revisionHistoryPath(clarityExercise)] = { total_count: rows.length, workflow_runs: rows };
  };
  const grant = current.stage.dispatchGrants[0];
  const rebind = () => {
    grant.inputDigests = Object.fromEntries(Object.entries(current.request.inputs).map(([name, value]) => [name, hash(String(value))]));
  };
  rebind();
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
  current.request.inputs.allow_same_revision = true;
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
  rebind();
  delete grant.revision;
  assert.ok((await current.invoke()).result.blockers.includes("preparatory_dispatch_unverified"));
  grant.revision = revision;
  const { result: missing } = await current.invoke();
  assert.equal(missing.status, "blocked", JSON.stringify(missing));
  assert.ok(missing.blockers.includes("prerequisite_unverified"));
  setHistory([{ ...prior }]);
  assert.deepEqual((await current.invoke()).result.blockers, ["prerequisite_unverified"]);
  const job = current.content["actions/runs/" + prior.id + "/attempts/1/jobs?per_page=100"].jobs[0];
  job.steps.unshift({ name: "Upload controlled Clarity preparation proof", number: 21, status: "completed", conclusion: "success" });
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
  setPending(current, ready.approvalKey);
  assert.equal((await current.invoke()).result.status, "awaiting_environment_review");

  for (const [label, listed] of [
    ["missing", []],
    ["different title", [{ ...prior, display_title: "Clarity staging " + hash("different scope") }]],
    ["different conclusion", [{ ...prior, conclusion: "success" }]],
    ["different status", [{ ...prior, status: "in_progress" }]],
    ["different attempt", [{ ...prior, run_attempt: 2 }]],
  ]) {
    setHistory(listed);
    const { result } = await current.invoke();
    assert.equal(result.status, "blocked", label);
    assert.ok(result.blockers.includes("prerequisite_unverified"), label);
  }
  prior.display_title = "Clarity staging " + scope;
  setHistory([{ ...prior, display_title: priorTitle }]);
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
  setHistory([{ ...prior }]);
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_history_unverified"));
  prior.display_title = "Clarity certification";
  setHistory([{ ...prior }]);
  assert.ok((await current.invoke()).result.blockers.includes("prerequisite_unverified"));
  prior.display_title = priorTitle;
  setHistory([{ ...prior }, { ...prior }]);
  const { result: duplicate } = await current.invoke();
  assert.equal(duplicate.status, "blocked");
  assert.ok(duplicate.blockers.includes("dispatch_history_unverified"));
  setHistory([{ ...prior }]);
  current.stage.lease.dispatch.receipt.inputsSha256 = hash("different reviewed inputs");
  assert.ok((await current.invoke()).result.blockers.includes("dispatch_receipt_unverified"));
});

test("document-only Clarity admission requires Access and refuses a simultaneous tag", async t => {
  const current = await fixture(t);
  current.request.inputs.inspect_application_documents = true;
  current.stage.dispatchGrants[0].inputDigests.inspect_application_documents = hash("true");
  const { result: missing } = await current.invoke();
  assert.deepEqual(missing.missingCredentials, accessSlots);
  configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN", ...accessSlots], { DEPLOY_URL: privateOrigin });
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
  assert.equal(ready.inputsSha256, submittedInputsDigest({ expected_revision: revision, ...current.request.inputs }));
  current.request.inputs.inspect_provider_tag = true;
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));
});

test("Clarity Worker trace needs a current workflow grant and normalized trace input", async t => {
  const current = await fixture(t);
  const grant = current.stage.dispatchGrants[0];
  const staleWorkflow = hash("previous Clarity document workflow");
  const currentWorkflow = grant.workflowSha256;
  delete current.request.inputs.inspect_worker_trace;
  const expected = { expected_revision: revision, ...current.request.inputs, inspect_worker_trace: false };
  const { result: ordinary } = await current.invoke();
  assert.equal(ordinary.status, "ready_to_queue", JSON.stringify(ordinary));
  assert.equal(ordinary.inputsSha256, submittedInputsDigest(expected));
  delete grant.inputDigests.inspect_worker_trace;
  assert.equal((await current.invoke()).result.status, "blocked");
  grant.inputDigests.inspect_worker_trace = hash("false");

  current.request.inputs.inspect_worker_trace = true;
  grant.inputDigests.inspect_worker_trace = hash("true");
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));

  current.request.inputs.inspect_application_documents = true;
  grant.inputDigests.inspect_application_documents = hash("true");
  assert.deepEqual((await current.invoke()).result.missingCredentials, accessSlots);
  configureSlots(current, ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN", ...accessSlots], { DEPLOY_URL: privateOrigin });
  const trace = { expected_revision: revision, ...current.request.inputs };
  grant.workflowSha256 = staleWorkflow;
  assert.equal((await current.invoke()).result.status, "blocked");
  grant.workflowSha256 = currentWorkflow;
  grant.inputDigests.inspect_worker_trace = hash("false");
  assert.equal((await current.invoke()).result.status, "blocked");
  grant.inputDigests.inspect_worker_trace = hash("true");
  const { result: ready } = await current.invoke();
  assert.equal(ready.status, "ready_to_queue", JSON.stringify(ready));
  assert.equal(ready.inputsSha256, submittedInputsDigest(trace));

  current.request.inputs.inspect_provider_tag = true;
  grant.inputDigests.inspect_provider_tag = hash("true");
  assert.ok((await current.invoke()).result.blockers.includes("case_inputs_invalid"));
});

test("a pending live intent preserves provenance without a staging lease or a main lookup", async t => {
  const directory = await mkdtemp(join(tmpdir(), "live-intent-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requestPath = join(directory, "intent.json");
  const route = "clarity-unattended-certification.yml";
  for (const authority of ["standing", "manual"]) {
    const request = {
      schemaVersion: 1, workflow: authority === "standing" ? route : clarityExercise, case: "exercise", authority,
      intent: { source: "/private/staging/intent", sha256: scope },
    };
    await writeFile(requestPath, JSON.stringify(request), { mode: 0o600 });
    const { stdout } = await execute(process.execPath, [cli, "--intent", "--request", requestPath], { env: { PATH: directory } });
    assert.deepEqual(JSON.parse(stdout), {
      status: "intent_only", workflow: request.workflow, case: "exercise", authority, intentSha256: scope,
    });
  }
  await writeFile(requestPath, JSON.stringify({
    schemaVersion: 1, workflow: clarityExercise, case: "exercise", authority: "standing",
    intent: { source: "/private/staging/intent", sha256: scope },
  }));
  await assert.rejects(execute(process.execPath, [cli, "--intent", "--request", requestPath], { env: { PATH: directory } }), error => {
    assert.deepEqual(JSON.parse(error.stdout).blockers, ["standing_route_ineligible"]);
    return true;
  });
});
