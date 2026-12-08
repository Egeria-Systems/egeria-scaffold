import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import {
  requireQueueContinuationArtifacts,
  requireQueueContinuationHistory,
} from "../../scripts/background-job-delivery-staging-predecessor.mjs";
import {
  buildQueueStagingEnvelopes,
  requireDeployedQueueTopology,
  requireInactiveQueueTopology,
  requireQueueStagingDispatch,
  requireQueueStagingProof,
} from "../../scripts/background-job-delivery-staging.mjs";

const revision = "d".repeat(40);
const primaryQueueId = "1".repeat(32);
const deadLetterQueueId = "2".repeat(32);
const consumerId = "3".repeat(32);
const primaryName = "stateful-validation-jobs-staging";
const deadLetterName = "stateful-validation-jobs-staging-dead";
const workerName = "stateful-validation-staging";
const dispatch = {
  repository: "Egeria-Systems/egeria-scaffold",
  ref: "refs/heads/main",
  eventName: "workflow_dispatch",
  attempt: "1",
  expectedRevision: revision,
  revision,
  primaryQueueId,
  deadLetterQueueId,
  retentionReviewed: "true",
  inspectionOwner: "queue-owner",
};

function queueResponse(id, name) {
  return {
    success: true,
    errors: [],
    messages: ["internal provider detail"],
    result: {
      queue_id: id,
      queue_name: name,
      consumers_total_count: 0,
      producers_total_count: 0,
      settings: { message_retention_period: 86400, delivery_delay: 0, delivery_paused: false },
    },
  };
}

function inactiveTopology() {
  const primary = queueResponse(primaryQueueId, primaryName);
  const deadLetter = queueResponse(deadLetterQueueId, deadLetterName);
  primary.result.producers = [];
  deadLetter.result.consumers = [];
  return { primaryQueueId, deadLetterQueueId, primary, deadLetter };
}

function deployedTopology() {
  const topology = inactiveTopology();
  for (const queue of [topology.primary, topology.deadLetter]) {
    queue.result.producers_total_count = 1;
    queue.result.producers = [{ type: "worker", script: workerName }];
  }
  topology.primary.result.consumers_total_count = 1;
  topology.primary.result.consumers = [{
    consumer_id: consumerId,
    type: "worker",
    script_name: workerName,
    queue_name: primaryName,
    dead_letter_queue: deadLetterName,
    created_on: "2026-12-07T00:00:00Z",
    settings: {
      batch_size: 10,
      max_wait_time_ms: 5000,
      max_retries: 3,
      retry_delay: 5,
      max_concurrency: null,
    },
  }];
  return topology;
}

const inactivePrimary = {
  id: primaryQueueId, name: primaryName, retentionSeconds: 86400, producerCount: 0, consumerCount: 0,
};
const inactiveDeadLetter = {
  id: deadLetterQueueId, name: deadLetterName, retentionSeconds: 86400, producerCount: 0, consumerCount: 0,
};
const dispatchError = { code: "QUEUE_STAGING_DISPATCH_INVALID", message: "QUEUE_STAGING_DISPATCH_INVALID" };
const queueIdsError = { code: "QUEUE_STAGING_QUEUE_IDS_INVALID", message: "QUEUE_STAGING_QUEUE_IDS_INVALID" };
const topologyError = { code: "QUEUE_STAGING_TOPOLOGY_INVALID", message: "QUEUE_STAGING_TOPOLOGY_INVALID" };

const repository = { id: 1323286837, full_name: "Egeria-Systems/egeria-scaffold" };
const predecessorRevision = "b531e4546ed1c3d817cc3706e70d1ed2df558f42";
const predecessorRun = {
  id: 48022441116, workflow_id: 445001303, head_branch: "main", head_sha: predecessorRevision,
  path: ".github/workflows/background-job-delivery-certification.yml", event: "workflow_dispatch",
  run_attempt: 1, status: "completed", conclusion: "failure", created_at: "2026-12-08T08:44:21Z",
  repository, head_repository: repository,
};
const continuationRun = {
  ...predecessorRun, id: 48045000000, workflow_id: 456000000, head_sha: revision,
  path: ".github/workflows/background-job-delivery-continuation.yml", status: "in_progress", conclusion: null,
  created_at: "2026-12-08T12:00:00Z",
};
const history = (...workflow_runs) => ({ total_count: workflow_runs.length, workflow_runs });
const continuationError = { code: "QUEUE_STAGING_PREDECESSOR_UNCONFIRMED", message: "QUEUE_STAGING_PREDECESSOR_UNCONFIRMED" };

test("only admits the exact failed publication and the sole first continuation on the reviewed main", () => {
  const input = { revision, runId: String(continuationRun.id) };
  const verify = (prior = history(predecessorRun), current = history(continuationRun), binding = input) =>
    requireQueueContinuationHistory(prior, current, binding);
  assert.doesNotThrow(() => verify());
  for (const override of [
    { run_attempt: 2 }, { conclusion: "success" }, { workflow_id: continuationRun.workflow_id },
    { head_repository: { ...repository, id: 1 } }, { created_at: "2026-12-08T08:44:22Z" },
  ]) assert.throws(() => verify(history({ ...predecessorRun, ...override })), continuationError);
  assert.throws(() => verify(history(predecessorRun, { ...predecessorRun, id: predecessorRun.id + 1 })), continuationError);
  assert.throws(() => verify({ ...history(predecessorRun), total_count: 2 }), continuationError);
  for (const override of [
    { run_attempt: 2 }, { status: "completed" }, { id: continuationRun.id + 1 }, { head_sha: predecessorRevision },
    { path: predecessorRun.path }, { workflow_id: predecessorRun.workflow_id }, { head_branch: "staging" },
  ]) assert.throws(() => verify(undefined, history({ ...continuationRun, ...override })), continuationError);
  assert.throws(() => verify(undefined, history(continuationRun, { ...continuationRun, id: continuationRun.id - 1 })), continuationError);
  assert.throws(() => verify(undefined, undefined, { ...input, revision: predecessorRevision }), continuationError);
});

test("the exact Queue handoff refuses expired, replaced, extra and ambiguously attributed archives", () => {
  const lineage = {
    id: predecessorRun.id, repository_id: repository.id, head_repository_id: repository.id,
    head_branch: "main", head_sha: predecessorRevision,
  };
  const prepared = {
    id: 16150083717, name: "queue-staging-prepared-candidate", size_in_bytes: 632, expired: false,
    expires_at: "2026-12-09T08:57:53Z", workflow_run: lineage,
    digest: "sha256:cdf22f6545c016142d18ee54e43474210d3d4ce11bf1b7809089b41df00dd06a",
  };
  const provider = {
    ...prepared, id: 16149809362, name: "queue-staging-provider-evidence", size_in_bytes: 2262,
    digest: "sha256:c1cfeb1e50537b6d6b8352e3c3e9400dc2cd3d5438b21ef767305fd347201a2a",
  };
  const now = Date.parse("2026-12-08T12:00:00Z");
  const verify = (...artifacts) => requireQueueContinuationArtifacts({ total_count: artifacts.length, artifacts }, now);
  assert.doesNotThrow(() => verify(provider, prepared));
  for (const override of [
    { expired: true }, { expires_at: new Date(now).toISOString() }, { size_in_bytes: 633 },
    { id: prepared.id + 1 }, { name: "wrong" }, { digest: "sha256:" + "0".repeat(64) },
    { workflow_run: { ...lineage, head_repository_id: 1 } }, { workflow_run: undefined },
  ]) assert.throws(() => verify({ ...prepared, ...override }, provider), continuationError);
  assert.throws(() => verify(provider, provider), continuationError);
  assert.throws(() => verify(provider, prepared, { ...prepared, id: 3 }), continuationError);
});

test("the published continuation shares the protected Queue lease and separates predecessor and provider credentials", async () => {
  const requireFromBuilder = createRequire(new URL("../../packages/builder-core/package.json", import.meta.url));
  const { parse } = requireFromBuilder("yaml");
  const read = (name) => readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8").then(parse);
  const [original, continuation] = await Promise.all([
    read("background-job-delivery-certification.yml"), read("background-job-delivery-continuation.yml"),
  ]);
  assert.deepEqual(continuation.concurrency, original.concurrency);
  assert.deepEqual(continuation.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(Object.keys(continuation.on), ["workflow_dispatch"]);
  assert.deepEqual(Object.keys(continuation.jobs), ["continue-and-close"]);
  const job = continuation.jobs["continue-and-close"];
  const originalJob = original.jobs["verify-and-exercise"];
  assert.equal(job.if, originalJob.if);
  assert.deepEqual(job.environment, originalJob.environment);
  assert.equal(job["timeout-minutes"] <= originalJob["timeout-minutes"], true);
  assert.deepEqual(continuation.on.workflow_dispatch.inputs.job_retention_reviewed,
    original.on.workflow_dispatch.inputs.job_retention_reviewed);

  const command = "node scripts/background-job-delivery-staging-execute.mjs ";
  const binding = job.steps.findIndex(step => step.run === command + "bind-continuation");
  const live = job.steps.findIndex(step => step.run === command + "continue-published");
  assert.ok(live > binding && binding > 0);
  assert.deepEqual(job.steps[binding].env, { GH_TOKEN: "${{ github.token }}" });
  assert.deepEqual(job.steps[live].env, originalJob.steps.find(step => step.id === "exercise").env);
  assert.deepEqual(job.steps.flatMap((step, index) => step.env ? [index] : []), [binding, live]);
  assert.equal(Object.values(job.env).some(value => /(?:secrets|runner)\./u.test(value)), false);
  for (const step of job.steps) {
    assert.doesNotMatch(step.run ?? "", / --background-job-delivery|\bwrangler deploy\b|staging-execute\.mjs exercise/u);
  }
  assert.equal(job.steps[0].with["persist-credentials"], false);
  assert.equal(job.steps[0].with["fetch-depth"], 0);
  const upload = job.steps.find(step => step.with?.name === "queue-staging-continuation-evidence");
  const receiptNames = ["active", "seed-attempt", "seed-accepted", "parked-publication", "isolation", "closure", "proof"];
  assert.deepEqual(upload.with.path.trimEnd().split("\n"), receiptNames.map(
    name => "${{ runner.temp }}/background-job-delivery-staging/provider-" + name + ".json",
  ));
  assert.match(upload.if, /always\(\).*steps\.exercise\.outcome/su);
});

test("admits only the original repository's exact first manual main revision", () => {
  assert.deepEqual(requireQueueStagingDispatch({ ...dispatch, DEPLOYMENT_TOKEN: "unused" }), {
    revision, primaryQueueId, deadLetterQueueId, inspectionOwner: "queue-owner",
  });
  for (const override of [
    { repository: "fork/egeria-scaffold" },
    { ref: "refs/heads/staging" },
    { ref: "refs/tags/main" },
    { eventName: "push" },
    { attempt: "2" },
    { attempt: 1 },
    { revision: "c".repeat(40) },
    { revision: "malformed", expectedRevision: "malformed" },
    { revision: [revision], expectedRevision: [revision] },
    { retentionReviewed: undefined }, { retentionReviewed: "false" }, { retentionReviewed: true },
    { inspectionOwner: "outside@example.test" }, { inspectionOwner: "" },
  ]) assert.throws(() => requireQueueStagingDispatch({ ...dispatch, ...override }), dispatchError);
  assert.throws(() => requireQueueStagingDispatch(null), dispatchError);
});

test("requires two distinct exact queue identifiers before selecting topology", () => {
  for (const override of [
    { primaryQueueId: deadLetterQueueId },
    { primaryQueueId: [primaryQueueId] },
    { deadLetterQueueId: "B".repeat(32) },
    { deadLetterQueueId: undefined },
    { deadLetterQueueId: `${deadLetterQueueId}\n` },
  ]) {
    assert.throws(() => requireQueueStagingDispatch({ ...dispatch, ...override }), queueIdsError);
    assert.throws(() => requireInactiveQueueTopology({ ...inactiveTopology(), ...override }), queueIdsError);
    assert.throws(() => requireDeployedQueueTopology({ ...deployedTopology(), ...override }), queueIdsError);
  }
});

test("attests inactive topology with explicit zeros and optional empty detail", () => {
  const topology = inactiveTopology();
  delete topology.deadLetter.errors;
  assert.deepEqual(requireInactiveQueueTopology(topology), {
    primary: inactivePrimary,
    deadLetter: inactiveDeadLetter,
  });
});

test("fails closed on queue response, identity, retention and inactive topology conflicts", () => {
  const contradictions = [
    ({ primary }) => { primary.success = false; },
    ({ primary }) => { primary.errors = [{ message: "sensitive" }]; },
    ({ primary }) => { primary.errors = null; },
    ({ primary }) => { primary.result = null; },
    ({ primary }) => { primary.result.queue_id = deadLetterQueueId; },
    ({ deadLetter }) => { deadLetter.result.queue_name = primaryName; },
    ({ primary }) => { delete primary.result.settings; },
    ({ deadLetter }) => { deadLetter.result.settings.message_retention_period = 86401; },
    ({ primary }) => { delete primary.result.producers_total_count; },
    ({ deadLetter }) => { delete deadLetter.result.consumers_total_count; },
    ({ primary }) => { primary.result.producers_total_count = "0"; },
    ({ primary }) => { primary.result.producers = [{ type: "worker", script: workerName }]; },
    ({ deadLetter }) => { deadLetter.result.consumers = [{ type: "http_pull" }]; },
    ({ deadLetter }) => { deadLetter.result.consumers = null; },
    ({ primary }) => { primary.result.settings.delivery_paused = true; },
    ({ deadLetter }) => { deadLetter.result.settings.delivery_delay = 10; },
  ];
  for (const contradict of contradictions) {
    const topology = inactiveTopology();
    contradict(topology);
    assert.throws(() => requireInactiveQueueTopology(topology), topologyError, contradict.toString());
  }
});

test("attests only the deployed Worker consumer and both generated producer bindings", () => {
  const topology = deployedTopology();
  assert.deepEqual(requireDeployedQueueTopology(topology), {
    primary: {
      ...inactivePrimary,
      producerCount: 1,
      consumerCount: 1,
      consumer: { id: consumerId, workerName, deadLetterQueueName: deadLetterName },
    },
    deadLetter: { ...inactiveDeadLetter, producerCount: 1 },
  });
  delete topology.primary.result.consumers[0].settings.max_concurrency;
  assert.equal(requireDeployedQueueTopology(topology).primary.consumer.id, consumerId);
});

test("refuses an unverified or unexpected active binding, consumer or delivery setting", () => {
  const contradictions = [
    ({ primary }) => { primary.result.consumers_total_count = 0; },
    ({ primary }) => { primary.result.consumers_total_count = 2; },
    ({ primary }) => { delete primary.result.consumers; },
    ({ primary }) => { primary.result.consumers.push(primary.result.consumers[0]); },
    ({ deadLetter }) => { deadLetter.result.consumers_total_count = 1; },
    ({ primary }) => { primary.result.consumers[0].type = "http_pull"; },
    ({ primary }) => { primary.result.consumers[0].script_name = "different-worker"; },
    ({ primary }) => { primary.result.consumers[0].queue_name = deadLetterName; },
    ({ primary }) => { primary.result.consumers[0].dead_letter_queue = "different-queue"; },
    ({ primary }) => { primary.result.consumers[0].consumer_id = "malformed"; },
    ({ primary }) => { delete primary.result.consumers[0].consumer_id; },
    ({ primary }) => { primary.result.consumers[0].route = "unexpected"; },
    ({ primary }) => { primary.result.consumers[0].settings.visibility_timeout_ms = 5000; },
    ({ primary }) => { primary.result.consumers[0].settings.max_concurrency = 1; },
    ({ primary }) => { primary.result.consumers[0].settings.max_retries = 2; },
    ({ primary }) => { primary.result.consumers[0].settings.max_wait_time_ms = 5; },
    ({ primary }) => { primary.result.consumers[0].settings.batch_size = 16; },
    ({ primary }) => { delete primary.result.consumers[0].settings.retry_delay; },
    ({ primary }) => { delete primary.result.settings.delivery_paused; },
    ({ primary }) => { delete primary.result.settings.delivery_delay; },
    ({ primary }) => { primary.result.producers[0].script = "different-worker"; },
    ({ primary }) => { primary.result.producers[0].bucket_name = "different-bucket"; },
    ({ deadLetter }) => { delete deadLetter.result.producers; },
    ({ deadLetter }) => { deadLetter.result.producers_total_count = 0; },
  ];
  for (const contradict of contradictions) {
    const topology = deployedTopology();
    contradict(topology);
    assert.throws(() => requireDeployedQueueTopology(topology), topologyError, contradict.toString());
  }
});

const seedOperationId = "00000000-0000-4000-8000-000000000121";
const followUpOperationId = "92486fe4-8bf0-805f-8d70-d31c1654582d";
const workerVersionId = "00000000-0000-4000-8000-000000000127";
const parentFingerprint = "fd6800c2b080a2381633c015ecb45eb9156838e8d919f54471c9cd7f35cd7d2d";
const followUpFingerprint = "23ed4bf6aa1ff75f7c004c12404309fe1afade5ea6fd9b4fe013dedcb298b810";
const versionFingerprint = "fdcda773dc809dea294ed1dbaf2ab5e07be80dc11c5b481918dc661f1234e685";
const seed = {
  version: 1,
  environment: "staging",
  operationId: seedOperationId,
  jobType: "native-queue-staging-parent",
  jobVersion: 1,
  payload: { probe: "native-queue-staging" },
};
const followUp = { ...seed, operationId: followUpOperationId, jobType: "native-queue-staging-follow-up" };
const seedError = { code: "QUEUE_STAGING_SEED_INVALID", message: "QUEUE_STAGING_SEED_INVALID" };
const proofError = { code: "QUEUE_STAGING_PROOF_INVALID", message: "QUEUE_STAGING_PROOF_INVALID" };

const firstInvocation = 1_800_000_000_000;
function observation(job, attempt, disposition, invokedAt = firstInvocation + (job === "parent" ? 0 : attempt * 5_000)) {
  return {
    event: "native-queue-staging",
    job,
    operationFingerprint: job === "parent" ? parentFingerprint : followUpFingerprint,
    attempt,
    disposition,
    versionFingerprint,
    invokedAt,
  };
}

function completeProof() {
  return {
    workerVersionId,
    seedOperationId,
    events: [
      observation("parent", 1, "started"),
      observation("parent", 1, "follow-up-accepted"),
      observation("follow-up", 1, "retry-requested"),
      observation("follow-up", 2, "retry-requested"),
      observation("follow-up", 3, "retry-requested"),
      observation("follow-up", 4, "retry-requested"),
    ],
    deadLetterBody: structuredClone(followUp),
  };
}

test("builds the exact fixture envelopes from an externally supplied lowercase v4 seed", () => {
  assert.deepEqual(buildQueueStagingEnvelopes(seedOperationId), { seed, followUp });
  for (const refused of [
    undefined,
    [seedOperationId],
    "AAAAAAAA-0000-4000-8000-000000000121",
    "00000000-0000-4000-7000-000000000121",
    followUpOperationId,
  ]) assert.throws(() => buildQueueStagingEnvelopes(refused), seedError);
});

test("accepts matched fixture evidence and reports duplicate observations without returning raw identities or bodies", () => {
  const proof = completeProof();
  assert.deepEqual(requireQueueStagingProof(proof), {
    versionFingerprint,
    parent: { operationFingerprint: parentFingerprint, acceptedObservations: 1, firstObservedAt: firstInvocation },
    followUp: {
      operationFingerprint: followUpFingerprint,
      retryObservations: [
        { attempt: 1, count: 1, firstObservedAt: firstInvocation + 5_000 },
        { attempt: 2, count: 1, firstObservedAt: firstInvocation + 10_000 },
        { attempt: 3, count: 1, firstObservedAt: firstInvocation + 15_000 },
        { attempt: 4, count: 1, firstObservedAt: firstInvocation + 20_000 },
      ],
      deadLetterMatched: true,
    },
  });

  proof.events.push(
    observation("parent", 1, "started"),
    observation("parent", 1, "follow-up-accepted"),
    observation("follow-up", 1, "retry-requested"),
    observation("follow-up", 3, "retry-requested"),
  );
  const duplicateReceipt = requireQueueStagingProof(proof);
  assert.equal(duplicateReceipt.parent.acceptedObservations, 2);
  assert.deepEqual(duplicateReceipt.followUp.retryObservations, [
    { attempt: 1, count: 2, firstObservedAt: firstInvocation + 5_000 },
    { attempt: 2, count: 1, firstObservedAt: firstInvocation + 10_000 },
    { attempt: 3, count: 2, firstObservedAt: firstInvocation + 15_000 },
    { attempt: 4, count: 1, firstObservedAt: firstInvocation + 20_000 },
  ]);
});

test("refuses out-of-scope, malformed or unbounded fixture events", () => {
  const contradictions = [
    proof => { proof.workerVersionId = "00000000-0000-4000-8000-000000000128"; },
    proof => { proof.workerVersionId = [workerVersionId]; },
    proof => { proof.seedOperationId = "00000000-0000-4000-8000-000000000122"; },
    proof => { proof.events[0].versionFingerprint = "0".repeat(64); },
    proof => { proof.events[0].operationFingerprint = followUpFingerprint; },
    proof => { proof.events[2].operationFingerprint = parentFingerprint; },
    proof => { proof.events[2].event = "other-event"; },
    proof => { proof.events[2].job = "other-job"; },
    proof => { proof.events[2].attempt = "1"; },
    proof => { proof.events[2].attempt = 5; },
    proof => { proof.events[2].invokedAt = firstInvocation - 1; },
    proof => { proof.events[2].invokedAt = firstInvocation + 30_000; },
    proof => { proof.events[3].invokedAt = proof.events[2].invokedAt; },
    proof => { proof.events[2].disposition = "completed"; },
    proof => { proof.events[2].payload = "undeclared-metadata"; },
    proof => { proof.events[2] = null; },
    proof => { proof.events[2] = Object.create(proof.events[2]); },
    proof => { proof.events.push(...Array.from({ length: 64 }, () => observation("follow-up", 4, "retry-requested"))); },
  ];
  for (const contradict of contradictions) {
    const proof = completeProof();
    contradict(proof);
    assert.throws(() => requireQueueStagingProof(proof), proofError, contradict.toString());
  }
});

test("refuses an ambiguous parent or missing native attempt even after other complete observations", () => {
  const contradictions = [
    ({ events }) => { events.shift(); },
    ({ events }) => { events[1].attempt = 2; },
    ({ events }) => { [events[0], events[1]] = [events[1], events[0]]; },
    ({ events }) => { events.push(observation("parent", 1, "started")); },
    ({ events }) => { events.push(observation("parent", 1, "follow-up-accepted")); },
    ({ events }) => {
      events.push(observation("parent", 2, "started"), observation("parent", 2, "follow-up-acceptance-unknown"));
    },
    ({ events }) => { events.splice(0, 2); },
    ({ events }) => { events.splice(4, 1); },
    ({ events }) => { events[4].attempt = 4; },
  ];
  for (const contradict of contradictions) {
    const proof = completeProof();
    contradict(proof);
    assert.throws(() => requireQueueStagingProof(proof), proofError, contradict.toString());
  }
});

test("refuses dead-letter evidence that differs from the complete original follow-up envelope", () => {
  for (const deadLetterBody of [
    null,
    JSON.stringify(followUp),
    [followUp],
    seed,
    { ...followUp, version: 2 },
    { ...followUp, environment: "production" },
    { ...followUp, operationId: seedOperationId },
    { ...followUp, jobVersion: 2 },
    { ...followUp, payload: { probe: "different" } },
    { ...followUp, payload: { ...followUp.payload, extra: true } },
    { ...followUp, queueMetadata: "private" },
  ]) assert.throws(() => requireQueueStagingProof({ ...completeProof(), deadLetterBody }), proofError);
});
