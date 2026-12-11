import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";

const entry = new URL("../../scripts/deployment-cloudflare-staging.mjs", import.meta.url);
const fixture = new URL("../../fixtures/generated/app-persistence-jobs-email-recovery-composition-0.3.0-next-16.4.5/apps/web/wrangler.jsonc", import.meta.url);
const stagingDatabaseId = "6aa21000-0000-4000-8000-000000000001";
const stagingRoot = resolve("/temporary/deployment/apps/web");
const baselineVersion = "6aa21000-0000-4000-8000-000000000002";
const candidateVersion = "6aa21000-0000-4000-8000-000000000003";

async function entryPoint() {
  try {
    return await import(entry);
  } catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND" && error.url === entry.href) {
      assert.fail("The protected deployment entry point must supply staging projection and recovery.");
    }
    throw error;
  }
}

test("projects the unchanged combined fixture to a staging-only prepared configuration", async () => {
  const { projectStagingConfiguration } = await entryPoint();
  const original = JSON.parse(await readFile(fixture, "utf8"));
  const before = structuredClone(original);
  const projected = projectStagingConfiguration(original, stagingRoot, stagingDatabaseId);

  assert.deepEqual(Object.keys(projected.env), ["staging"]);
  const stage = projected.env.staging;
  assert.equal(stage.name, original.env.staging.name);
  assert.equal(projected.main, resolve(stagingRoot, "worker.mjs"));
  assert.deepEqual(projected.rules, original.rules);
  assert.deepEqual(stage.queues, original.env.staging.queues);
  assert.equal(stage.d1_databases[0].database_id, stagingDatabaseId);
  assert.equal(stage.assets.directory, resolve(stagingRoot, ".open-next/assets"));
  assert.deepEqual(stage.version_metadata, { binding: "CF_VERSION_METADATA" });
  assert.equal(stage.workers_dev, false);
  assert.equal(stage.preview_urls, false);
  assert.deepEqual(original, before);
});

test("refuses a changed terminal queue or an extra staging consumer", async () => {
  const { projectStagingConfiguration } = await entryPoint();
  const original = JSON.parse(await readFile(fixture, "utf8"));
  const changed = structuredClone(original);
  changed.env.staging.queues.consumers[0].dead_letter_queue = "different-terminal-queue";
  assert.throws(() => projectStagingConfiguration(changed, stagingRoot, stagingDatabaseId),
    /DEPLOYMENT_STAGING_CONFIGURATION_INVALID/u);

  const extra = structuredClone(original);
  extra.env.staging.queues.consumers.push(extra.env.staging.queues.consumers[0]);
  assert.throws(() => projectStagingConfiguration(extra, stagingRoot, stagingDatabaseId),
    /DEPLOYMENT_STAGING_CONFIGURATION_INVALID/u);
});

test("recovery authorizes only the verified effects that are still active", async () => {
  const { decideStagingRecovery } = await entryPoint();
  const authority = { baselineVersion, candidateVersion };
  assert.deepEqual(decideStagingRecovery(authority,
    { activeVersion: baselineVersion, consumer: "absent" }), []);
  assert.deepEqual(decideStagingRecovery(authority,
    { activeVersion: baselineVersion, consumer: "verified-run-consumer" }), ["detach"]);
  assert.deepEqual(decideStagingRecovery(authority,
    { activeVersion: candidateVersion, consumer: "verified-run-consumer" }), ["detach", "park"]);
  assert.deepEqual(decideStagingRecovery(authority,
    { activeVersion: candidateVersion, consumer: "absent" }), ["park"]);
});

test("unexplained identity or consumer preserves the lease without authorizing recovery", async () => {
  const { decideStagingRecovery } = await entryPoint();
  assert.throws(() => decideStagingRecovery({ baselineVersion },
    { activeVersion: candidateVersion, consumer: "verified-run-consumer" }),
  /DEPLOYMENT_STAGING_RECOVERY_UNCONFIRMED/u);
  assert.throws(() => decideStagingRecovery({ baselineVersion, candidateVersion },
    { activeVersion: baselineVersion, consumer: "unconfirmed" }),
  /DEPLOYMENT_STAGING_RECOVERY_UNCONFIRMED/u);
});

const revision = "1".repeat(40);
const approval = "2".repeat(64);
const priorState = { deployment: "3".repeat(64), version: "4".repeat(64), consumer: null };
const run = { mode: "exercise", revision, approval, runId: "12345" };

test("an exact durable attempt permits a single verified write", async () => {
  const { createStagingAttempt, performStagingWrite } = await entryPoint();
  const attempt = createStagingAttempt(run, "deploy", priorState);
  const calls = [];
  const result = await performStagingWrite({
    run, operation: "deploy", attempt,
    async requirePublished() { calls.push("published"); },
    async readPriorState() { calls.push("read"); return priorState; },
    async write() { calls.push("write"); },
    async confirm() { calls.push("confirm"); return { active: true }; },
  });

  assert.deepEqual(calls, ["published", "read", "write", "confirm"]);
  assert.deepEqual(result, { active: true });
});

test("a missing durable receipt or changed preflight never reaches the provider write", async () => {
  const { createStagingAttempt, performStagingWrite } = await entryPoint();
  const attempt = createStagingAttempt(run, "deploy", priorState);
  let writes = 0;
  const adapter = {
    run, operation: "deploy", attempt,
    async requirePublished() {},
    async readPriorState() { return priorState; },
    async write() { writes += 1; },
    async confirm() { assert.fail("An operation with a bad precondition was confirmed"); },
  };

  await assert.rejects(performStagingWrite({
    ...adapter, async requirePublished() { throw new Error("artifact missing"); },
  }), /artifact missing/u);
  await assert.rejects(performStagingWrite({
    ...adapter, async readPriorState() { return { ...priorState, consumer: "5".repeat(64) }; },
  }), /DEPLOYMENT_STAGING_STATE_CHANGED/u);
  await assert.rejects(performStagingWrite({
    ...adapter, operation: "park",
  }), /DEPLOYMENT_STAGING_ATTEMPT_INVALID/u);
  assert.equal(writes, 0);
});

test("an uncertain response is preserved and does not retry the attempted write", async () => {
  const { createStagingAttempt, performStagingWrite } = await entryPoint();
  const attempt = createStagingAttempt(run, "deploy", priorState);
  let attempts = 0;
  await assert.rejects(performStagingWrite({
    run, attempt, operation: "deploy",
    async requirePublished() {},
    async readPriorState() { return priorState; },
    async write() { attempts += 1; throw new Error("provider response unconfirmed"); },
    async confirm() { assert.fail("The uncertain provider result was marked as confirmed"); },
  }), /provider response unconfirmed/u);
  assert.equal(attempts, 1);
});

test("uncertain baseline publication permits one independent readback without retrying the write", async () => {
  const { createStagingAttempt, performStagingWrite } = await entryPoint();
  const baselineRun = { ...run, mode: "baseline" };
  const attempt = createStagingAttempt(baselineRun, "publish-baseline", priorState);
  const calls = [];
  await performStagingWrite({
    run: baselineRun, operation: "publish-baseline", attempt,
    async requirePublished() {}, async readPriorState() { return priorState; },
    async write() { calls.push("one write"); throw new Error("DEPLOYMENT_STAGING_PROVIDER_RESPONSE_UNCONFIRMED"); },
    async confirm() { calls.push("readback"); },
  });
  assert.deepEqual(calls, ["one write", "readback"]);
});

test("incomplete baseline success envelopes permit readback and a conflicting Worker name refuses it", async () => {
  const { createStagingAttempt, performStagingWrite, readBaselineResponseId } = await entryPoint();
  const baselineRun = { ...run, mode: "baseline" };
  const exercised = [];
  for (const [operation, result] of [["metadata", { name: stagingWorkerName, id: "incomplete" }], ["publish-baseline", {}]]) {
    const attempt = createStagingAttempt(baselineRun, operation, priorState);
    let responseId;
    await performStagingWrite({
      run: baselineRun, operation, attempt,
      async requirePublished() {}, async readPriorState() { return priorState; },
      async write() { responseId = readBaselineResponseId(operation, result); },
      async confirm() { assert.equal(responseId, undefined); exercised.push(operation); },
    });
  }
  assert.deepEqual(exercised, ["metadata", "publish-baseline"]);
  assert.equal(readBaselineResponseId("metadata", { name: stagingWorkerName, id: "1".repeat(32) }), "1".repeat(32));
  assert.equal(readBaselineResponseId("publish-baseline", { id: baselineVersion }), baselineVersion);
  assert.throws(() => readBaselineResponseId("metadata", { name: "unrelated-worker", id: "1".repeat(32) }),
    /DEPLOYMENT_STAGING_WORKER_IDENTITY_UNCONFIRMED/u);
});

test("a recovery run cannot create a forward deployment attempt", async () => {
  const { createStagingAttempt } = await entryPoint();
  assert.throws(() => createStagingAttempt({ ...run, mode: "recover" }, "deploy", priorState),
    /DEPLOYMENT_STAGING_OPERATION_INVALID/u);
});

const primaryQueueId = "a".repeat(32);
const deadLetterQueueId = "b".repeat(32);
const consumerId = "c".repeat(32);
const stagingWorkerName = "acme-app-persistence-jobs-email-staging";
const primaryQueueName = "acme-app-persistence-jobs-email-jobs-staging";
const deadLetterQueueName = `${primaryQueueName}-dead`;

function queueRecord(id, name, producers = [], consumers = []) {
  return {
    queue_id: id, queue_name: name,
    producers_total_count: producers.length, producers,
    consumers_total_count: consumers.length, consumers,
    settings: { message_retention_period: 86_400, delivery_delay: 0, delivery_paused: false },
  };
}

test("only the exact combined staging Worker can appear in the Queue topology", async () => {
  const { inspectStagingQueues } = await entryPoint();
  const producer = { type: "worker", script: stagingWorkerName };
  const consumer = {
    type: "worker", consumer_id: consumerId, script_name: stagingWorkerName,
    queue_name: primaryQueueName, dead_letter_queue: deadLetterQueueName,
    settings: { batch_size: 10, max_wait_time_ms: 5000, max_retries: 3, retry_delay: 5 },
  };
  const source = queueRecord(primaryQueueId, primaryQueueName, [producer], [consumer]);
  const terminal = queueRecord(deadLetterQueueId, deadLetterQueueName, [producer]);
  const targets = { primaryQueueId, deadLetterQueueId };

  assert.deepEqual(inspectStagingQueues(targets, source, terminal), {
    primaryProducer: true, deadLetterProducer: true, primaryConsumerId: consumerId,
  });
  assert.throws(() => inspectStagingQueues(targets, {
    ...source, consumers: [{ ...consumer, script_name: "other-staging-worker" }],
  }, terminal), /DEPLOYMENT_STAGING_QUEUE_UNCONFIRMED/u);
  assert.throws(() => inspectStagingQueues(targets, source, {
    ...terminal, consumers: [consumer], consumers_total_count: 1,
  }), /DEPLOYMENT_STAGING_QUEUE_UNCONFIRMED/u);
  assert.throws(() => inspectStagingQueues(targets, {
    ...source, producers: [], producers_total_count: 1,
  }, terminal), /DEPLOYMENT_STAGING_QUEUE_UNCONFIRMED/u);
});

test("the exact fixture starts and closes with both Queue lanes unbound", async () => {
  const { inspectStagingQueues } = await entryPoint();
  const actual = inspectStagingQueues({ primaryQueueId, deadLetterQueueId },
    queueRecord(primaryQueueId, primaryQueueName), queueRecord(deadLetterQueueId, deadLetterQueueName));
  assert.deepEqual(actual, { primaryProducer: false, deadLetterProducer: false, primaryConsumerId: null });
});

const windowStart = "2026-12-10T20:00:00Z";
const windowEnd = "2026-12-10T22:00:00Z";
const openTime = Date.parse("2026-12-10T20:10:00Z");
const stagingAuthorityInput = {
  accountId: "e".repeat(32), databaseId: stagingDatabaseId,
  primaryQueueId, deadLetterQueueId, origin: `https://${stagingWorkerName}.staging-account.workers.dev`,
  windowStart, windowEnd, freshResourcesSha256: "a".repeat(64), revision,
  dispatcher: "staging-dispatcher", reviewer: "staging-reviewer", nativeDeploymentReviewed: true,
};

test("binds the protected input to the exact revision, custody record and approval window", async () => {
  const { bindStagingAuthority, stagingAuthorityFingerprint } = await entryPoint();
  const expected = stagingAuthorityFingerprint(stagingAuthorityInput);
  assert.deepEqual(bindStagingAuthority(stagingAuthorityInput, expected, openTime), stagingAuthorityInput);
  assert.throws(() => bindStagingAuthority({ ...stagingAuthorityInput, revision: "f".repeat(40) }, expected, openTime),
    /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
  assert.throws(() => bindStagingAuthority(stagingAuthorityInput, expected, Date.parse(windowEnd)),
    /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
  assert.throws(() => stagingAuthorityFingerprint({
    ...stagingAuthorityInput, origin: "https://public-worker.workers.dev",
  }), /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
  assert.throws(() => stagingAuthorityFingerprint({
    ...stagingAuthorityInput, origin: `${stagingAuthorityInput.origin}:8443`,
  }), /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
  assert.throws(() => stagingAuthorityFingerprint({
    ...stagingAuthorityInput, origin: "https://deployment-staging.example.test",
  }), /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
  assert.throws(() => bindStagingAuthority({ ...stagingAuthorityInput, nativeDeploymentReviewed: false }, expected, openTime),
    /DEPLOYMENT_STAGING_AUTHORITY_INVALID/u);
});

test("the run must be the only dispatch for its mode and carry the named environment review", async () => {
  const { requireUniqueStagingRun, requireStagingReview } = await entryPoint();
  const current = { id: 12345, display_title: `Cloudflare staging exercise ${approval}` };
  const baseline = { id: 12344, display_title: `Cloudflare staging baseline ${approval}` };
  const matchingReview = { state: "approved", user: { login: stagingAuthorityInput.reviewer },
    environments: [{ name: "deployment-certification-staging" }] };
  await requireUniqueStagingRun(run, async () => ({ total_count: 2, workflow_runs: [current, baseline] }));
  await assert.rejects(requireUniqueStagingRun(run, async () => ({ total_count: 2, workflow_runs: [current,
    { ...current, id: 12346 }] })), /DEPLOYMENT_STAGING_DISPATCH_INVALID/u);
  await assert.rejects(requireUniqueStagingRun(run, async () => ({ total_count: 3, workflow_runs: [current, baseline] })),
    /DEPLOYMENT_STAGING_DISPATCH_INVALID/u);
  assert.doesNotThrow(() => requireStagingReview([matchingReview], stagingAuthorityInput.reviewer));
  assert.throws(() => requireStagingReview([], stagingAuthorityInput.reviewer), /DEPLOYMENT_STAGING_REVIEW_UNCONFIRMED/u);
  assert.throws(() => requireStagingReview([{ ...matchingReview, environments: [{ name: "other-staging" }] }],
    stagingAuthorityInput.reviewer), /DEPLOYMENT_STAGING_REVIEW_UNCONFIRMED/u);
});

test("a lost deploy response can be reconciled only by the active version's matching intent tag", async () => {
  const { createStagingAttempt, deploymentAttemptTag, findAuthorizedCandidate } = await entryPoint();
  const attempt = createStagingAttempt(run, "deploy", priorState);
  const observed = { versionId: candidateVersion, deploymentId: baselineVersion, tag: deploymentAttemptTag(attempt) };
  assert.equal(findAuthorizedCandidate(attempt, undefined, observed), candidateVersion);
  assert.equal(findAuthorizedCandidate(attempt, undefined, { ...observed, tag: "different-attempt" }), undefined);
  assert.equal(findAuthorizedCandidate(attempt, { version: "a".repeat(64), deployment: "b".repeat(64) }, observed), undefined);
});

test("dispatch admission accepts a unique later-page run and refuses a duplicate or incomplete scan", async () => {
  const { requireUniqueStagingRun } = await entryPoint();
  const current = { id: 12345, display_title: `Cloudflare staging exercise ${approval}` };
  const previous = Array.from({ length: 10 }, (_, index) => ({
    id: 10000 + index, display_title: "Different authority",
  }));
  const inventory = finalPage => async page => ({
    total_count: 11, workflow_runs: page === 1 ? previous : finalPage,
  });
  await requireUniqueStagingRun(run, inventory([current]));
  await assert.rejects(requireUniqueStagingRun(run, inventory([])), /DEPLOYMENT_STAGING_DISPATCH_INVALID/u);
  const duplicate = [{ ...current, id: 9999 }, ...previous.slice(1)];
  await assert.rejects(requireUniqueStagingRun(run, async page => ({
    total_count: 11, workflow_runs: page === 1 ? duplicate : [current],
  })), /DEPLOYMENT_STAGING_DISPATCH_INVALID/u);
});

test("forward writes reserve time under both deadlines at the instant of admission", async () => {
  const { requireForwardStagingBudget } = await entryPoint();
  const job = { name: "staging", status: "in_progress", run_id: 12345, run_attempt: 1,
    head_sha: revision, started_at: "2026-12-10T17:00:00Z" };
  const inventory = { total_count: 1, jobs: [job] };
  const time = Date.parse("2026-12-10T17:45:00Z");
  const grant = "2026-12-10T19:00:00Z";
  assert.doesNotThrow(() => requireForwardStagingBudget(run, grant, inventory, time));
  assert.throws(() => requireForwardStagingBudget(run, grant, inventory, time + 1),
    /DEPLOYMENT_STAGING_RECOVERY_WINDOW_UNAVAILABLE/u);
  assert.throws(() => requireForwardStagingBudget(run, "2026-12-10T17:59:59Z", inventory, time),
    /DEPLOYMENT_STAGING_RECOVERY_WINDOW_UNAVAILABLE/u);
  assert.throws(() => requireForwardStagingBudget(run, grant, { ...inventory, jobs: [{ ...job, run_id: 12344 }] }, time),
    /DEPLOYMENT_STAGING_RECOVERY_WINDOW_UNAVAILABLE/u);
});

test("recovery requires an existing deploy confirmation and refuses a different consumer", async () => {
  const { requireOriginalDeployArtifacts, requireOriginalConsumer } = await entryPoint();
  const receiptSha256 = "1".repeat(64);
  const artifact = suffix => ({ name: `deployment-${run.runId}-${suffix}`, expired: false, digest: `sha256:${receiptSha256}` });
  const intent = artifact("deploy-intent");
  const confirmation = artifact("deploy-confirmation");
  assert.doesNotThrow(() => requireOriginalDeployArtifacts([intent], run.runId, ""));
  assert.doesNotThrow(() => requireOriginalDeployArtifacts([intent, confirmation], run.runId, receiptSha256));
  assert.throws(() => requireOriginalDeployArtifacts([intent, confirmation], run.runId, ""),
    /DEPLOYMENT_STAGING_PREDECESSOR_INVALID/u);
  assert.throws(() => requireOriginalDeployArtifacts([intent], run.runId, receiptSha256),
    /DEPLOYMENT_STAGING_PREDECESSOR_INVALID/u);

  const receipt = { consumer: createHash("sha256").update(consumerId).digest("hex") };
  assert.equal(requireOriginalConsumer({ primaryConsumerId: consumerId }, receipt), "verified-run-consumer");
  assert.equal(requireOriginalConsumer({ primaryConsumerId: null }, receipt), "absent");
  assert.throws(() => requireOriginalConsumer({ primaryConsumerId: "9".repeat(32) }, receipt),
    /DEPLOYMENT_STAGING_RECOVERY_UNCONFIRMED/u);
});

test("closure accepts only the original baseline deployment or an exact confirmed park", async () => {
  const { requireClosureDeployment } = await entryPoint();
  const digest = value => createHash("sha256").update(value).digest("hex");
  const baseline = { deployment: digest(baselineVersion), worker: "3".repeat(64), version: "4".repeat(64) };
  assert.equal(requireClosureDeployment(baseline, baselineVersion, []), "original-baseline");
  assert.throws(() => requireClosureDeployment(baseline, candidateVersion, []), /DEPLOYMENT_STAGING_CLOSURE_UNCONFIRMED/u);
  assert.throws(() => requireClosureDeployment(baseline, candidateVersion, [{ ...baseline, deployment: digest(candidateVersion),
    worker: "5".repeat(64) }]), /DEPLOYMENT_STAGING_CLOSURE_UNCONFIRMED/u);
  assert.equal(requireClosureDeployment(baseline, candidateVersion, [{ ...baseline, deployment: digest(candidateVersion) }]),
    "verified-park");
});

test("forward preflight verifies authenticated inert responses as well as anonymous denial", async () => {
  const { verifyStagingIngress } = await entryPoint();
  const access = { CF_ACCESS_CLIENT_ID: "synthetic-client", CF_ACCESS_CLIENT_SECRET: "synthetic-secret" };
  const calls = [];
  const request = async (address, options) => {
    assert.equal(options.redirect, "error");
    const target = new URL(address);
    assert.equal(target.origin, stagingAuthorityInput.origin);
    calls.push([target.pathname, options.headers?.["CF-Access-Client-Id"] !== undefined]);
    return new Response(null, { status: options.headers?.["CF-Access-Client-Id"] ? 404 : 403 });
  };
  await verifyStagingIngress(stagingAuthorityInput.origin, "inert", access, request);
  assert.deepEqual(calls, [["/", false], ["/api/health", false], ["/", true], ["/api/health", true]]);
  await assert.rejects(verifyStagingIngress(stagingAuthorityInput.origin, "inert", {}, request),
    /DEPLOYMENT_STAGING_ACCESS_INVALID/u);
  await assert.rejects(verifyStagingIngress(stagingAuthorityInput.origin, "inert", access,
    async () => new Response(null, { status: 403 })), /DEPLOYMENT_STAGING_BASELINE_ACCESS_UNCONFIRMED/u);
});

test("authenticated health must report the exact active release", async () => {
  const { verifyStagingIngress } = await entryPoint();
  const access = { CF_ACCESS_CLIENT_ID: "synthetic-client", CF_ACCESS_CLIENT_SECRET: "synthetic-secret" };
  const health = (status, releaseId) => async (address, options) => {
    const target = new URL(address);
    assert.equal(target.origin, stagingAuthorityInput.origin);
    if (!options.headers?.["CF-Access-Client-Id"]) return new Response(null, { status: 403 });
    assert.equal(target.pathname, "/api/health");
    assert.equal(options.headers["CF-Access-Client-Id"], access.CF_ACCESS_CLIENT_ID);
    return Response.json({ status: "ok", build: { releaseId } }, { status });
  };
  await verifyStagingIngress(stagingAuthorityInput.origin, candidateVersion, access, health(200, candidateVersion));
  await assert.rejects(verifyStagingIngress(stagingAuthorityInput.origin, candidateVersion, access, health(503, candidateVersion)));
  await assert.rejects(verifyStagingIngress(stagingAuthorityInput.origin, candidateVersion, access, health(200, baselineVersion)),
    /DEPLOYMENT_STAGING_RELEASE_UNCONFIRMED/u);
});

test("effect accounting distinguishes verified, uncertain and skipped operations", async () => {
  const { summarizeStagingEffects } = await entryPoint();
  const effects = summarizeStagingEffects("exercise", new Set(["deploy", "park"]), new Set(["deploy", "park"]), new Set(["park"]));
  assert.deepEqual(effects, { projected: { "close-inert": 1, deploy: 1, "enable-ingress": 1, "close-ingress": 1, detach: 1, park: 1 },
    observed: { "close-inert": "skipped", deploy: "uncertain", "enable-ingress": "skipped", "close-ingress": "skipped",
      detach: "skipped", park: "confirmed" },
    counts: { intended: 2, started: 2, confirmed: 1, uncertain: 1, skipped: 4, refusedBeforeWrite: 0 } });
  const refused = summarizeStagingEffects("baseline", new Set(["metadata"]), new Set(), new Set());
  assert.equal(refused.observed.metadata, "refused-before-write");
});

test("the protected workflow requires dispatch and saves each write intent before its operation", async () => {
  const document = new URL("../../.github/workflows/deployment-cloudflare-certification.yml", import.meta.url);
  let workflow;
  try {
    workflow = await readFile(document, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") assert.fail("The manually dispatched certification workflow is missing.");
    throw error;
  }
  assert.match(workflow, /^on:\n  workflow_dispatch:/mu);
  assert.doesNotMatch(workflow, /^  (push|pull_request|schedule):/mu);
  assert.match(workflow, /github\.run_attempt == '1'/u);
  assert.match(workflow, /name: deployment-certification-staging/u);
  for (const operation of ["metadata", "publish-baseline", "close-inert", "deploy", "enable-ingress", "close-ingress", "detach", "park"]) {
    const plan = workflow.indexOf(`attest ${operation}`);
    const publish = workflow.indexOf(`id: ${operation}-attempt`);
    const apply = workflow.indexOf(`apply ${operation}`);
    assert.ok(plan >= 0 && plan < publish && publish < apply, `missing durable admission for ${operation}`);
  }
  for (const [confirmation, nextStep] of [
    ["close-inert-confirmation", "attest deploy"],
    ["enable-ingress-confirmation", "id: browser"],
    ["close-ingress-confirmation", "attest detach"],
  ]) {
    const publish = workflow.indexOf(`id: ${confirmation}`);
    assert.ok(publish >= 0 && publish < workflow.indexOf(nextStep), `missing required confirmation before ${nextStep}`);
  }
});

function stagedBindings() {
  return [
    { type: "assets", name: "ASSETS" }, { type: "version_metadata", name: "CF_VERSION_METADATA" },
    { type: "d1", name: "APP_DB", database_id: stagingDatabaseId },
    { type: "queue", name: "JOB_QUEUE", queue_name: primaryQueueName },
    { type: "queue", name: "JOB_DEAD_LETTER_QUEUE", queue_name: deadLetterQueueName },
    ...Object.entries({
      APPLICATION_ENVIRONMENT: "staging", APPLICATION_DATABASE_ENVIRONMENT: "staging",
      JOB_ENVIRONMENT: "staging", JOB_QUEUE_NAME: primaryQueueName,
      JOB_DEAD_LETTER_QUEUE_NAME: deadLetterQueueName,
    }).map(([name, text]) => ({ name, text, type: "plain_text" })),
  ];
}

test("candidate readback verifies the selected staging bindings and rejects unexpected secrets", async () => {
  const { requireCandidateBindings } = await entryPoint();
  const expected = stagedBindings();
  assert.doesNotThrow(() => requireCandidateBindings(expected.toReversed(), stagingDatabaseId));
  assert.throws(() => requireCandidateBindings([
    ...expected, { name: "RESEND_API_KEY", type: "secret_text" },
  ], stagingDatabaseId), /DEPLOYMENT_STAGING_BINDINGS_UNCONFIRMED/u);
  assert.throws(() => requireCandidateBindings(expected.map(binding =>
    binding.name === "APP_DB" ? { ...binding, database_id: baselineVersion } : binding), stagingDatabaseId),
  /DEPLOYMENT_STAGING_BINDINGS_UNCONFIRMED/u);
});

function observedStagingProvider() {
  const workerId = "1".repeat(32);
  const account = `/client/v4/accounts/${stagingAuthorityInput.accountId}`;
  const worker = `/workers/workers/${workerId}`;
  const script = `/workers/scripts/${stagingWorkerName}`;
  const database = `/d1/database/${stagingDatabaseId}`;
  const zonesPath = `/client/v4/zones?account.id=${stagingAuthorityInput.accountId}&page=1&per_page=20`;
  const zonePagination = { info: { page: 1, per_page: 20, count: 0, total_count: 0 }, headers: {} };
  const embeddedConsumer = { consumer_id: consumerId, type: "worker", script: stagingWorkerName, dead_letter_queue: deadLetterQueueName,
    settings: { batch_size: 10, max_wait_time_ms: 5000, max_retries: 3, retry_delay: 5 } };
  const exactConsumer = { ...embeddedConsumer, queue_id: primaryQueueId, queue_name: primaryQueueName };
  const resultByPath = new Map([
    [zonesPath, []],
    [`${account}/workers/subdomain`, { subdomain: "staging-account" }],
    [`${account}/workers/domains?service=${stagingWorkerName}`, []],
    [`${account}/workers/workers?page=1&per_page=100`, [{ name: stagingWorkerName, id: workerId }]],
    [`${account}${script}/deployments?page=1&per_page=100`, { deployments: [{ id: baselineVersion, strategy: "percentage",
      versions: [{ version_id: candidateVersion, percentage: 100 }], created_on: windowStart }] }],
    [`${account}${worker}`, { id: workerId, name: stagingWorkerName, logpush: false, deployed_on: windowStart,
      subdomain: { enabled: false, previews_enabled: false, url: stagingAuthorityInput.origin }, tail_consumers: [],
      observability: { enabled: true, head_sampling_rate: 1, logs: { invocation_logs: false } }, tags: [],
      references: { workers: [], durable_objects: [], dispatch_namespace_outbounds: [] } }],
    [`${account}${script}/secrets`, []],
    [`${account}${script}/schedules`, { schedules: [] }],
    [`${account}${worker}/versions/${candidateVersion}`, { id: candidateVersion,
      annotations: { "workers/tag": "deployment-exercise-example" }, bindings: stagedBindings() }],
    [`${account}/queues/${primaryQueueId}`, queueRecord(primaryQueueId, primaryQueueName, [], [embeddedConsumer])],
    [`${account}/queues/${primaryQueueId}/consumers/${consumerId}`, exactConsumer],
    [`${account}/queues/${deadLetterQueueId}`, queueRecord(deadLetterQueueId, deadLetterQueueName)],
    [`${account}/queues/${primaryQueueId}/messages/peek`, { messages: [] }],
    [`${account}/queues/${deadLetterQueueId}/messages/peek`, { messages: [] }],
    [`${account}${database}`, { uuid: stagingDatabaseId, name: "acme-app-persistence-jobs-email-application-staging" }],
    [`${account}${database}/query`, [{ success: true, results: [] }]],
  ]);
  const request = async (url, options) => {
    const target = new URL(url);
    const key = `${target.pathname}${target.search}`;
    assert.ok(resultByPath.has(key), "unexpected provider read");
    if (key.endsWith("/query")) assert.match(JSON.parse(options.body).sql, /^SELECT name FROM sqlite_schema /u);
    else if (key.endsWith("/peek")) assert.deepEqual(JSON.parse(options.body), { batch_size: 1 });
    else assert.equal(options.method, "GET");
    const body = { success: true, result: resultByPath.get(key) };
    if (key === zonesPath) return Response.json({ ...body, result_info: zonePagination.info }, { headers: zonePagination.headers });
    return Response.json(body);
  };
  return { workerId, account, worker, script, zonesPath, zonePagination, exactConsumer, resultByPath, request };
}

test("observes candidate identity and bindings without fetching modules or writing provider data", async () => {
  const { stageCloudflare } = await entryPoint();
  const { workerId, worker, account, exactConsumer, resultByPath, request } = observedStagingProvider();
  const provider = stageCloudflare(stagingAuthorityInput, { readToken: "synthetic-read-token", request });
  const active = await provider.observe(baselineVersion);
  assert.equal(active.workerId, workerId);
  assert.equal(active.versionId, candidateVersion);
  assert.equal(active.tag, "deployment-exercise-example");
  assert.equal(active.queues.primaryConsumerId, consumerId);
  resultByPath.set(`${account}/queues/${primaryQueueId}/consumers/${consumerId}`, { ...exactConsumer, queue_id: deadLetterQueueId });
  await assert.rejects(provider.observe(baselineVersion), /DEPLOYMENT_STAGING_QUEUE_UNCONFIRMED/u);
  resultByPath.set(`${account}/queues/${primaryQueueId}/consumers/${consumerId}`, exactConsumer);
  resultByPath.get(`${account}${worker}`).subdomain.previews_enabled = true;
  await assert.rejects(provider.observe(baselineVersion), /DEPLOYMENT_STAGING_WORKER_METADATA_UNCONFIRMED/u);
});

test("ingress admission requires the authoritative account origin and a complete empty zone inventory", async () => {
  const { stageCloudflare } = await entryPoint();
  const { workerId, account, worker, zonesPath, zonePagination, resultByPath, request } = observedStagingProvider();
  const provider = stageCloudflare(stagingAuthorityInput, { readToken: "synthetic-read-token", request });
  assert.equal((await provider.observeIngress("1".repeat(32))).workerId, workerId);
  resultByPath.set(`${account}/workers/subdomain`, { subdomain: "another-account" });
  await assert.rejects(provider.observeIngress(workerId), /DEPLOYMENT_STAGING_INGRESS_UNCONFIRMED/u);
  resultByPath.set(`${account}/workers/subdomain`, { subdomain: "staging-account" });
  zonePagination.info.total_count = 1;
  await assert.rejects(provider.observeIngress(workerId), /DEPLOYMENT_STAGING_PROVIDER_PAGINATION_UNCONFIRMED/u);
  delete zonePagination.info.total_count;
  assert.equal((await provider.observeIngress(workerId)).workerId, workerId);
  delete zonePagination.info;
  assert.equal((await provider.observeIngress(workerId)).workerId, workerId);
  zonePagination.headers.link = "</client/v4/zones?page=2>; rel=next";
  await assert.rejects(provider.observeIngress(workerId), /DEPLOYMENT_STAGING_PROVIDER_RESPONSE_UNCONFIRMED/u);
  delete zonePagination.headers.link;
  resultByPath.set(zonesPath, [{ id: "c".repeat(32) }]);
  await assert.rejects(provider.observeIngress(workerId), /DEPLOYMENT_STAGING_INGRESS_UNCONFIRMED/u);
  resultByPath.set(zonesPath, []);
  resultByPath.get(`${account}${worker}`).subdomain.url = "https://sibling.staging-account.workers.dev";
  await assert.rejects(provider.observeIngress(workerId), /DEPLOYMENT_STAGING_INGRESS_UNCONFIRMED/u);
});

test("the staging command enforces recovery evidence and forward write deadlines", async context => {
  const { createStagingAttempt, deploymentStagingCommand, stagingAuthorityFingerprint, workerSettings } = await entryPoint();
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), "deployment-staging-test-")));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const evidence = resolve(directory, "deployment-cloudflare-certification");
  await mkdir(evidence);
  const currentTime = new Date().toISOString().replace(/\.\d{3}Z$/u, "Z");
  const expiry = new Date(Date.now() + 60 * 60_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
  const authority = { ...stagingAuthorityInput, windowStart: currentTime, windowEnd: expiry };
  const approval = stagingAuthorityFingerprint(authority);
  const originalRun = { ...run, approval };
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const receipt = async (name, value) => {
    const serialized = `${JSON.stringify(value)}\n`;
    await writeFile(resolve(evidence, `${name}.json`), serialized, { flag: "wx" });
    return digest(serialized);
  };
  const { workerId, account, worker, script, exactConsumer, resultByPath, request } = observedStagingProvider();
  const primary = resultByPath.get(`${account}/queues/${primaryQueueId}`);
  primary.consumers[0] = { ...primary.consumers[0], script_name: stagingWorkerName, queue_name: primaryQueueName };
  const deploymentId = "6aa21000-0000-4000-8000-000000000005";
  const inert = { id: baselineVersion, bindings: [], annotations: { "workers/tag": `deployment-certification-${approval}` },
    modules: [{ name: "worker.mjs", content_type: "application/javascript+module",
      content_base64: Buffer.from('export default { fetch: () => new Response(null, { status: 404 }) };\n').toString("base64") }] };
  resultByPath.set(`${account}${worker}/versions?page=1&per_page=100`, [{ id: baselineVersion }]);
  resultByPath.set(`${account}${worker}/versions/${baselineVersion}?include=modules`, inert);
  resultByPath.set(`${account}${script}/deployments?page=1&per_page=100`, { deployments: [{ id: deploymentId,
    strategy: "percentage", versions: [{ version_id: baselineVersion, percentage: 100 }], created_on: currentTime }] });
  const originalObservation = { workerId, versionId: baselineVersion, deploymentId,
    queues: { primaryProducer: false, deadLetterProducer: false, primaryConsumerId: null } };
  const before = { schemaVersion: 1, revision, approval, runId: "12344", operation: "publish-baseline",
    worker: digest(workerId), version: digest(baselineVersion), deployment: digest(deploymentId),
    settings: workerSettings(resultByPath.get(`${account}${worker}`)) };
  const baselineSha = await receipt("baseline-confirmation", before);
  const deployAttempt = createStagingAttempt(originalRun, "deploy", originalObservation);
  const attemptSha = await receipt("deploy-attempt", deployAttempt);
  const archiveDigest = `sha256:${"a".repeat(64)}`;
  const review = [{ state: "approved", environments: [{ name: "deployment-certification-staging" }], user: { login: authority.reviewer } }];
  const github = new Map([
    ["actions/runs/12344", { id: 12344, path: ".github/workflows/deployment-cloudflare-certification.yml", head_sha: revision,
      display_title: `Cloudflare staging baseline ${approval}`, head_branch: "main", event: "workflow_dispatch", run_attempt: 1,
      actor: { login: authority.dispatcher }, created_at: currentTime, status: "completed", conclusion: "success" }],
    ["actions/runs/12344/approvals", review],
    ["actions/runs/12344/artifacts?per_page=20", { total_count: 1, artifacts: [{ name: "deployment-12344-baseline-confirmation",
      expired: false, digest: archiveDigest }] }],
    ["actions/artifacts/12346", { name: "deployment-12345-deploy-intent", expired: false, digest: archiveDigest,
      workflow_run: { id: 12345, head_sha: revision } }],
  ]);
  let protectedRelease = "inert";
  let beforeProviderRead = () => {};
  context.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (target.hostname === "api.cloudflare.com") {
      beforeProviderRead();
      return request(url, options);
    }
    if (target.origin === authority.origin) {
      if (!options.headers?.["CF-Access-Client-Id"]) return new Response(null, { status: 403 });
      if (protectedRelease === "inert") return new Response(null, { status: 404 });
      return Response.json({ status: "ok", build: { releaseId: protectedRelease } });
    }
    assert.equal(target.hostname, "api.github.com");
    const key = target.pathname.replace("/repos/Egeria-Systems/egeria-scaffold/", "") + target.search;
    assert.ok(github.has(key), "unexpected GitHub read");
    const response = github.get(key);
    return Response.json(typeof response === "function" ? response() : response);
  });
  const writes = context.mock.method(https, "request", () => assert.fail("The refused operation wrote provider data"));
  const output = resolve(directory, "github-output");
  const env = { STAGING_MODE: "exercise", EXPECTED_REVISION: revision, EXPECTED_AUTHORITY_SHA256: approval,
    RUNNER_TEMP: directory, GITHUB_OUTPUT: output, GITHUB_RUN_ID: run.runId,
    GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_SHA: revision, GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GH_TOKEN: "synthetic-github-token",
    BASELINE_RUN_ID: "12344", BASELINE_RECEIPT_SHA256: baselineSha,
    DEPLOY_ATTEMPT_ARTIFACT_ID: "12346", DEPLOY_ATTEMPT_ARCHIVE_DIGEST: archiveDigest, DEPLOY_ATTEMPT_RECEIPT_SHA256: attemptSha,
    STAGING_ACCOUNT_ID: authority.accountId, STAGING_ORIGIN: authority.origin,
    STAGING_DATABASE_ID: authority.databaseId, STAGING_PRIMARY_QUEUE_ID: authority.primaryQueueId,
    STAGING_DEAD_LETTER_QUEUE_ID: authority.deadLetterQueueId, STAGING_FRESH_RESOURCES_SHA256: authority.freshResourcesSha256,
    STAGING_DISPATCHER: authority.dispatcher, STAGING_REVIEWER: authority.reviewer, STAGING_NATIVE_DEPLOYMENT_REVIEWED: "true",
    STAGING_WINDOW_START: currentTime, STAGING_WINDOW_END: expiry, STAGING_CLOUDFLARE_READ_TOKEN: "synthetic-read-token" };
  await assert.rejects(deploymentStagingCommand(["attest", "detach"], env), /DEPLOYMENT_STAGING_RECOVERY_UNCONFIRMED/u);
  await assert.rejects(readFile(resolve(evidence, "detach-attempt.json")), { code: "ENOENT" });
  await receipt("deploy-started", { runId: run.runId, intent: digest(JSON.stringify(deployAttempt)) });
  await deploymentStagingCommand(["attest", "detach"], env);
  assert.match(await readFile(output, "utf8"), /^needed=true\ndigest=[a-f0-9]{64}\n$/u);
  assert.equal(writes.mock.callCount(), 0);

  await context.test("a current park requires published evidence to certify closure", async () => {
    primary.consumers = [];
    primary.consumers_total_count = 0;
    const parkedId = "6aa21000-0000-4000-8000-000000000006";
    const activeDeployment = resultByPath.get(`${account}${script}/deployments?page=1&per_page=100`).deployments[0];
    activeDeployment.id = parkedId;
    await receipt("park-confirmation", { ...before, runId: run.runId, operation: "park",
      deployment: digest(parkedId), intent: "5".repeat(64) });
    const artifacts = "actions/runs/12345/artifacts?per_page=20";
    github.set(artifacts, { total_count: 0, artifacts: [] });
    await assert.rejects(deploymentStagingCommand(["closure"], env), /DEPLOYMENT_STAGING_ARTIFACTS_UNCONFIRMED/u);
    await assert.rejects(readFile(resolve(evidence, "closure.json")), { code: "ENOENT" });
    github.set(artifacts, { total_count: 1, artifacts: [{ name: "deployment-12345-park-confirmation",
      expired: false, digest: archiveDigest }] });
    await deploymentStagingCommand(["closure"], env);
    assert.equal(JSON.parse(await readFile(resolve(evidence, "closure.json"), "utf8")).rollout, "verified-park");
    assert.equal(writes.mock.callCount(), 0);
  });

  await context.test("only a closed native deployment can open, and uncertain rollout cannot prevent closing its known Worker", async check => {
    const runner = resolve(directory, "route-runner");
    const directoryName = resolve(runner, "deployment-cloudflare-certification");
    const project = resolve(directoryName, "project");
    const web = resolve(project, "apps/web");
    await mkdir(resolve(web, ".open-next"), { recursive: true });
    await mkdir(resolve(web, ".wrangler/application-database"), { recursive: true });
    await writeFile(resolve(directoryName, "baseline-confirmation.json"), await readFile(resolve(evidence, "baseline-confirmation.json")));
    const routeEnv = { ...env, RUNNER_TEMP: runner, GITHUB_OUTPUT: resolve(runner, "output"),
      STAGING_CLOUDFLARE_WRITE_TOKEN: "synthetic-write-token",
      CF_ACCESS_CLIENT_ID: "synthetic-client", CF_ACCESS_CLIENT_SECRET: "synthetic-secret" };
    const metadata = resultByPath.get(`${account}${worker}`);
    const deployments = `${account}${script}/deployments?page=1&per_page=100`;
    const originallyParked = resultByPath.get(deployments);
    resultByPath.set(deployments, { deployments: [{ id: deploymentId, strategy: "percentage",
      versions: [{ version_id: baselineVersion, percentage: 100 }], created_on: currentTime }] });
    const deadLetterPath = `${account}/queues/${deadLetterQueueId}`;
    check.after(() => {
      metadata.subdomain.enabled = false;
      resultByPath.set(deployments, originallyParked);
      resultByPath.set(deadLetterPath, queueRecord(deadLetterQueueId, deadLetterQueueName));
    });
    const toggles = [];
    check.mock.method(https, "request", (url, options, respond) => {
      assert.equal(new URL(url).pathname, `${account}${worker}`);
      assert.equal(options.method, "PATCH");
      assert.equal(options.agent, false);
      const outgoing = new EventEmitter();
      outgoing.end = body => {
        const parsed = JSON.parse(body);
        assert.deepEqual(Object.keys(parsed), ["subdomain"]);
        assert.equal(parsed.subdomain.previews_enabled, false);
        metadata.subdomain.enabled = parsed.subdomain.enabled;
        toggles.push(parsed.subdomain.enabled);
        // The effect is visible even when its response cannot be trusted.
        respond({ statusCode: 421, headersDistinct: {}, destroy() {} });
      };
      return outgoing;
    });
    const artifactInventory = "actions/runs/12345/artifacts?per_page=20";
    const recorded = [];
    const publish = name => {
      recorded.push({ name: `deployment-12345-${name}`, expired: false, digest: archiveDigest });
      github.set(artifactInventory, { total_count: recorded.length, artifacts: recorded });
    };
    const attest = async (operation, artifactId, inputs = routeEnv) => {
      await deploymentStagingCommand(["attest", operation], inputs);
      const attemptBytes = await readFile(resolve(directoryName, `${operation}-attempt.json`));
      github.set(`actions/artifacts/${artifactId}`, { name: `deployment-12345-${operation}-intent`, expired: false,
        digest: archiveDigest, workflow_run: { id: 12345, head_sha: revision } });
      return { ...inputs, ATTEMPT_ARTIFACT_ID: artifactId, ATTEMPT_ARCHIVE_DIGEST: archiveDigest,
        ATTEMPT_RECEIPT_SHA256: digest(attemptBytes) };
    };
    metadata.subdomain.enabled = true;
    await assert.rejects(deploymentStagingCommand(["attest", "deploy"], routeEnv),
      /DEPLOYMENT_STAGING_WORKER_METADATA_UNCONFIRMED/u);
    metadata.subdomain.enabled = false;
    await assert.rejects(deploymentStagingCommand(["attest", "deploy"], routeEnv), /DEPLOYMENT_STAGING_PREDECESSOR_INVALID/u);
    metadata.subdomain.enabled = true;
    await assert.rejects(deploymentStagingCommand(["attest", "close-inert"], { ...routeEnv, CF_ACCESS_CLIENT_SECRET: "" }),
      /DEPLOYMENT_STAGING_ACCESS_INVALID/u);
    await assert.rejects(readFile(resolve(directoryName, "close-inert-attempt.json")), { code: "ENOENT" });
    assert.deepEqual(toggles, []);
    const closeInert = await attest("close-inert", "12351");
    await deploymentStagingCommand(["apply", "close-inert"], closeInert);
    assert.deepEqual(toggles, [false]);
    github.set(artifactInventory, { total_count: 0, artifacts: [] });
    await assert.rejects(deploymentStagingCommand(["attest", "deploy"], routeEnv), /DEPLOYMENT_STAGING_ARTIFACTS_UNCONFIRMED/u);
    publish("close-inert-confirmation");

    await writeFile(resolve(web, ".open-next/prepared-artifact.json"), "synthetic prepared artifact");
    await writeFile(resolve(web, ".wrangler/application-database/wrangler.remote.json"), "synthetic projection");
    const lock = "synthetic lock";
    await writeFile(resolve(project, "pnpm-lock.yaml"), lock);
    await writeFile(resolve(directoryName, "generated.json"), JSON.stringify({ revision, generatedRevision: revision, lock: digest(lock) }));
    const candidateDeployment = "6aa21000-0000-4000-8000-000000000008";
    let nativeCalls = 0;
    let liveRevision = revision;
    let changeDuringMain = () => {};
    const localCommands = check.mock.method(childProcess, "execFileSync", (program, args) => {
      if (program === "git") {
        assert.deepEqual(args, ["ls-remote", "--exit-code", "origin", "refs/heads/main"]);
        changeDuringMain();
        return `${liveRevision}\trefs/heads/main\n`;
      }
      if (program === "node") return "";
      if (program === "pnpm") return "4.148.0";
      assert.equal(program, "timeout");
      assert.equal(metadata.subdomain.enabled, false);
      assert.equal(metadata.subdomain.previews_enabled, false);
      nativeCalls += 1;
      resultByPath.set(deployments, { deployments: [{ id: candidateDeployment, strategy: "percentage",
        versions: [{ version_id: candidateVersion, percentage: 100 }], created_on: currentTime }] });
      const producer = { type: "worker", script: stagingWorkerName };
      resultByPath.set(`${account}/queues/${primaryQueueId}`, queueRecord(primaryQueueId, primaryQueueName, [producer], [exactConsumer]));
      resultByPath.set(deadLetterPath, queueRecord(deadLetterQueueId, deadLetterQueueName, [producer]));
      resultByPath.get(`${account}${worker}/versions/${candidateVersion}`).annotations["workers/tag"] = nativeTag;
      return `Current Version ID: ${candidateVersion}\n`;
    });
    syncBuiltinESMExports();
    check.after(() => {
      localCommands.mock.restore();
      syncBuiltinESMExports();
    });
    github.set("actions/runs/12345/attempts/1/jobs?per_page=2", { total_count: 1, jobs: [{
      name: "staging", status: "in_progress", run_id: 12345, run_attempt: 1, head_sha: revision, started_at: currentTime,
    }] });
    const deploy = await attest("deploy", "12352");
    const { deploymentAttemptTag } = await entryPoint();
    const nativeTag = deploymentAttemptTag(JSON.parse(await readFile(resolve(directoryName, "deploy-attempt.json"), "utf8")));
    metadata.subdomain.enabled = true;
    await assert.rejects(deploymentStagingCommand(["apply", "deploy"], deploy), /DEPLOYMENT_STAGING_WORKER_METADATA_UNCONFIRMED/u);
    assert.equal(nativeCalls, 0);
    await assert.rejects(readFile(resolve(directoryName, "deploy-started.json")), { code: "ENOENT" });
    metadata.subdomain.enabled = false;
    await deploymentStagingCommand(["apply", "deploy"], deploy);
    assert.equal(nativeCalls, 1);

    const afterDeploy = { ...routeEnv, DEPLOY_ATTEMPT_ARTIFACT_ID: deploy.ATTEMPT_ARTIFACT_ID,
      DEPLOY_ATTEMPT_ARCHIVE_DIGEST: archiveDigest, DEPLOY_ATTEMPT_RECEIPT_SHA256: deploy.ATTEMPT_RECEIPT_SHA256 };
    await assert.rejects(deploymentStagingCommand(["attest", "enable-ingress"], afterDeploy),
      /DEPLOYMENT_STAGING_ARTIFACTS_UNCONFIRMED/u);
    publish("deploy-confirmation");
    const enable = await attest("enable-ingress", "12353", afterDeploy);
    const jobsPath = "actions/runs/12345/attempts/1/jobs?per_page=2";
    const jobs = github.get(jobsPath);
    const exactCandidate = resultByPath.get(deployments);
    github.set(jobsPath, () => {
      resultByPath.set(deployments, { deployments: [{ ...exactCandidate.deployments[0], id: deploymentId }] });
      return jobs;
    });
    await assert.rejects(deploymentStagingCommand(["apply", "enable-ingress"], enable),
      /DEPLOYMENT_STAGING_INGRESS_UNCONFIRMED/u);
    await assert.rejects(readFile(resolve(directoryName, "enable-ingress-started.json")), { code: "ENOENT" });
    assert.deepEqual(toggles, [false]);
    github.set(jobsPath, jobs);
    resultByPath.set(deployments, exactCandidate);
    changeDuringMain = () => { metadata.subdomain.enabled = true; };
    await assert.rejects(deploymentStagingCommand(["apply", "enable-ingress"], enable),
      /DEPLOYMENT_STAGING_INGRESS_UNCONFIRMED/u);
    await assert.rejects(readFile(resolve(directoryName, "enable-ingress-started.json")), { code: "ENOENT" });
    assert.deepEqual(toggles, [false]);
    metadata.subdomain.enabled = false;
    changeDuringMain = () => {
      beforeProviderRead = () => { liveRevision = "f".repeat(40); };
    };
    await assert.rejects(deploymentStagingCommand(["apply", "enable-ingress"], enable), /DEPLOYMENT_STAGING_MAIN_CHANGED/u);
    await assert.rejects(readFile(resolve(directoryName, "enable-ingress-started.json")), { code: "ENOENT" });
    assert.deepEqual(toggles, [false]);
    beforeProviderRead = () => {};
    changeDuringMain = () => {};
    liveRevision = revision;
    await deploymentStagingCommand(["apply", "enable-ingress"], enable);
    protectedRelease = candidateVersion;
    await assert.rejects(deploymentStagingCommand(["readiness"], afterDeploy), /DEPLOYMENT_STAGING_ARTIFACTS_UNCONFIRMED/u);
    publish("enable-ingress-confirmation");
    protectedRelease = baselineVersion;
    await assert.rejects(deploymentStagingCommand(["readiness"], afterDeploy), /DEPLOYMENT_STAGING_RELEASE_UNCONFIRMED/u);
    protectedRelease = candidateVersion;
    await deploymentStagingCommand(["readiness"], afterDeploy);
    await assert.rejects(deploymentStagingCommand(["attest", "detach"], afterDeploy), /DEPLOYMENT_STAGING_WORKER_METADATA_UNCONFIRMED/u);

    resultByPath.set(deployments, { deployments: [] });
    const inertPath = `${account}${worker}/versions/${baselineVersion}?include=modules`;
    resultByPath.delete(inertPath);
    check.after(() => resultByPath.set(inertPath, inert));
    const workersPath = `${account}/workers/workers?page=1&per_page=100`;
    const exactWorker = resultByPath.get(workersPath);
    resultByPath.set(workersPath, [{ name: stagingWorkerName, id: "b".repeat(32) }]);
    await assert.rejects(deploymentStagingCommand(["attest", "close-ingress"], afterDeploy),
      /DEPLOYMENT_STAGING_BASELINE_UNCONFIRMED/u);
    resultByPath.set(workersPath, exactWorker);
    const close = await attest("close-ingress", "12354", afterDeploy);
    await deploymentStagingCommand(["apply", "close-ingress"], close);
    assert.deepEqual(toggles, [false, true, false]);
    assert.equal(JSON.parse(await readFile(resolve(directoryName, "close-ingress-confirmation.json"), "utf8")).enabled, false);
    await assert.rejects(deploymentStagingCommand(["attest", "park"], afterDeploy),
      /DEPLOYMENT_STAGING_PROVIDER_RESPONSE_UNCONFIRMED/u);
  });

  await context.test("the final main lookup cannot spend the runner containment reserve", async check => {
    const metadataRun = { ...originalRun, mode: "baseline", runId: "12347" };
    resultByPath.set(`${account}/workers/workers?page=1&per_page=100`, []);
    resultByPath.set(`${account}/queues/${primaryQueueId}`, queueRecord(primaryQueueId, primaryQueueName));
    const baselineEnv = { ...env, STAGING_MODE: "baseline", GITHUB_RUN_ID: metadataRun.runId,
      STAGING_CLOUDFLARE_WRITE_TOKEN: "synthetic-write-token" };
    await deploymentStagingCommand(["attest", "metadata"], baselineEnv);
    const attemptSha = digest(await readFile(resolve(evidence, "metadata-attempt.json")));
    github.set("actions/artifacts/12348", { name: "deployment-12347-metadata-intent", expired: false,
      digest: archiveDigest, workflow_run: { id: 12347, head_sha: revision } });
    github.set("actions/runs/12347/attempts/1/jobs?per_page=2", { total_count: 1, jobs: [{
      name: "staging", run_id: 12347, run_attempt: 1, status: "in_progress", head_sha: revision,
      started_at: new Date(Date.parse(currentTime) - 45 * 60_000).toISOString(),
    }] });
    const apply = { ...baselineEnv, ATTEMPT_ARTIFACT_ID: "12348", ATTEMPT_ARCHIVE_DIGEST: archiveDigest,
      ATTEMPT_RECEIPT_SHA256: attemptSha };
    const boundary = Date.parse(currentTime);
    let now = boundary;
    let lookupTime = 1;
    check.mock.method(Date, "now", () => now);
    const live = check.mock.method(childProcess, "execFileSync", (program, args) => {
      assert.equal(program, "git");
      assert.deepEqual(args, ["ls-remote", "--exit-code", "origin", "refs/heads/main"]);
      now += lookupTime;
      return `${revision}\trefs/heads/main\n`;
    });
    syncBuiltinESMExports();
    check.after(() => {
      live.mock.restore();
      syncBuiltinESMExports();
    });
    await assert.rejects(deploymentStagingCommand(["apply", "metadata"], apply),
      /DEPLOYMENT_STAGING_RECOVERY_WINDOW_UNAVAILABLE/u);
    assert.equal(live.mock.callCount(), 1);
    await assert.rejects(readFile(resolve(evidence, "metadata-started.json")), { code: "ENOENT" });
    assert.equal(writes.mock.callCount(), 0);

    now = boundary;
    lookupTime = 0;
    await assert.rejects(deploymentStagingCommand(["apply", "metadata"], apply),
      /DEPLOYMENT_STAGING_WORKER_IDENTITY_UNCONFIRMED/u);
    assert.equal((JSON.parse(await readFile(resolve(evidence, "metadata-started.json"), "utf8"))).runId, metadataRun.runId);
    assert.equal(writes.mock.callCount(), 1);
  });
});

test("retained observability matches the admitted baseline and only the reviewed tags can persist", async () => {
  const { workerSettings, requireRetainedSettings } = await entryPoint();
  const observability = { enabled: true, head_sampling_rate: 1, logs: { invocation_logs: false, destinations: [] } };
  const baseline = workerSettings({ observability, tags: [] });
  const afterDeploy = workerSettings({ observability, tags: [`cf:service=${stagingWorkerName}`, "cf:environment=staging"] });
  assert.doesNotThrow(() => requireRetainedSettings(baseline, afterDeploy));
  assert.throws(() => requireRetainedSettings(baseline, workerSettings({ observability: { ...observability,
    logs: { invocation_logs: true, destinations: [] } }, tags: [] })), /DEPLOYMENT_STAGING_SETTINGS_UNCONFIRMED/u);
  assert.throws(() => requireRetainedSettings(baseline, workerSettings({ observability, tags: ["unexpected"] })),
    /DEPLOYMENT_STAGING_SETTINGS_UNCONFIRMED/u);
  assert.throws(() => requireRetainedSettings(baseline, workerSettings({ observability: { ...observability,
    logs: { invocation_logs: false, destinations: ["unexpected"] } }, tags: [] })), /DEPLOYMENT_STAGING_SETTINGS_UNCONFIRMED/u);
});

test("each direct provider write preserves the first 421 response and sends one HTTP request", async context => {
  const { stageCloudflare } = await entryPoint();
  const requests = [];
  context.mock.method(https, "request", (url, options, respond) => {
    const request = new EventEmitter();
    request.end = () => {
      requests.push({ method: options.method, pooled: options.agent !== false });
      respond({ statusCode: 421, headersDistinct: {}, destroy() {} });
    };
    return request;
  });
  const provider = stageCloudflare(stagingAuthorityInput, { readToken: "synthetic-read-token", writeToken: "synthetic-write-token" });
  for (const write of [() => provider.createWorker(), () => provider.publishInert("1".repeat(32)),
    () => provider.setIngress("1".repeat(32), false), () => provider.detach(consumerId), () => provider.park(baselineVersion)]) {
    await assert.rejects(write, /DEPLOYMENT_STAGING_PROVIDER_RESPONSE_UNCONFIRMED/u);
  }
  assert.deepEqual(requests, ["POST", "POST", "PATCH", "DELETE", "POST"].map(method => ({ method, pooled: false })));
});
