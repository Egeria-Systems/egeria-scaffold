import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildQueueStagingEnvelopes } from "../../scripts/background-job-delivery-staging.mjs";
import { readQueueStagingArtifactDigest, readQueueStagingDeployVersion, runQueueStaging } from "../../scripts/background-job-delivery-staging-run.mjs";

const seedOperationId = "1abe1215-f4f5-4aeb-8fc5-dedb8425c15f";
const versionId = "60123f93-d4e3-4158-85f4-dfbb42bf7fa4";
const parkedVersionId = "60123f93-d4e3-4158-85f4-dfbb42bf7fa5";
const consumerId = "a".repeat(32);
const workerId = "c".repeat(32);
const active = { workerId, deploymentId: "fa7de0f9-5ea9-4e23-88ec-70e092756178", versionId, consumerId };
const parked = { workerId, deploymentId: "fa7de0f9-5ea9-4e23-88ec-70e092756179", versionId: parkedVersionId };
const session = { id: "b".repeat(32), url: "wss://tail.example.invalid", expires_at: new Date(Date.now() + 600_000).toISOString() };
const { followUp } = buildQueueStagingEnvelopes(seedOperationId);

function traceObservation(job, operationId, disposition, attempt) {
  const fingerprint = (domain, value) => createHash("sha256").update(`native-queue-staging/${domain}:${value}`).digest("hex");
  return {
    event: "native-queue-staging", job, disposition, attempt,
    invokedAt: 1_800_000_000_000 + (job === "parent" ? 0 : attempt * 5_000),
    operationFingerprint: fingerprint("operation", operationId),
    versionFingerprint: fingerprint("version", versionId),
  };
}

const observations = [
  traceObservation("parent", seedOperationId, "started", 1),
  traceObservation("parent", seedOperationId, "follow-up-accepted", 1),
  ...[1, 2, 3, 4].map((attempt) => traceObservation("follow-up", followUp.operationId, "retry-requested", attempt)),
];

function harness() {
  const steps = [];
  const receipts = {};
  const peekSignals = [];
  const observationSignal = new AbortController().signal;
  let staged = false;
  let seeded = false;
  let observationDeadline;
  const options = {
    seedOperationId, inspectionOwner: "queue-owner",
    queue: {
      async readInactiveTopology() { steps.push("inactive queues"); },
      async checkResumeBaseline() {
        steps.push("resume baseline");
        return await options.queue.peekQueueActivity();
      },
      async resumeDelivery(lane) { steps.push(`resume ${lane}`); return { resumeAccepted: true }; },
      async peekQueueActivity() {
        steps.push("peek");
        return { primaryObservedCount: 0, deadLetterObservedCount: seeded ? 1 : 0 };
      },
      async readDeployedTopology() { steps.push("current consumer"); return { primary: { consumer: { id: consumerId } } }; },
      async sendSeed(id, consumer, signal, expiresAt, beforeSend) {
        assert.equal(id, seedOperationId);
        assert.equal(consumer, consumerId);
        assert.ok(signal instanceof AbortSignal);
        assert.equal(expiresAt, observationDeadline);
        assert.ok(Number.isSafeInteger(expiresAt) && Date.now() < expiresAt);
        if (beforeSend) await beforeSend();
        steps.push("one seed");
        seeded = true;
        return { accepted: true };
      },
      async peekDeadLetterProof(id, signal) {
        assert.equal(id, seedOperationId);
        peekSignals.push(signal);
        steps.push("dead letter");
        return { observedCount: 1, deadLetterBody: followUp };
      },
      async removePrimaryConsumer(id) {
        assert.equal(id, consumerId);
        steps.push("detach known consumer");
        return { removalAccepted: true };
      },
    },
    worker: {
      async requireAbsentWorker() { steps.push("absent worker"); },
      async createClosedWorker() { steps.push("closed Worker metadata"); return { workerId }; },
      async requireClosedEmptyWorker(id) { assert.equal(id, workerId); steps.push("closed empty Worker"); },
      async readActiveWorker(immutableWorker, id) {
        assert.equal(immutableWorker, workerId);
        assert.equal(id, versionId);
        steps.push("active worker");
        return active;
      },
      async readDetachedWorker(identity) { assert.deepEqual(identity, active); steps.push("detached worker"); },
      async startTail(identity, beforeCreate) {
        assert.deepEqual(identity, active);
        if (beforeCreate) await beforeCreate();
        steps.push("tail");
        return session;
      },
      async closeTail(id) { assert.equal(id, session.id); steps.push("close tail"); return { tailClosed: true }; },
      async readInertWorker(id) { assert.equal(id, parkedVersionId); steps.push("inert worker"); return parked; },
    },
    async verifyBeforeDeploy() { steps.push("artifact and main"); },
    async confirmCurrentMain() { steps.push("fresh main"); },
    async deployCandidate() { assert.equal(staged, false); staged = true; steps.push("deploy candidate"); return versionId; },
    async deployInert() { steps.push("deploy inert"); return parkedVersionId; },
    async observe(input, callback) {
      assert.equal(input.sessionUrl, session.url);
      observationDeadline = input.window.expiresAt;
      steps.push("observe");
      try {
        return await callback({ readObservations: () => observations, signal: observationSignal });
      } finally {
        input.onClosed();
      }
    },
    async record(name, value) { receipts[name] = value; },
  };
  return { options, steps, receipts, peekSignals, observationSignal };
}

test("binds one native seed to the deployed candidate and corroborates delivery, DLQ and closure", async () => {
  const { options, steps, receipts, peekSignals, observationSignal } = harness();
  const result = await runQueueStaging(options);
  assert.deepEqual(steps, [
    "artifact and main", "absent worker", "resume baseline", "peek",
    "fresh main", "resume deadLetter", "fresh main", "resume primary", "inactive queues", "fresh main",
    "closed Worker metadata", "closed empty Worker", "fresh main", "deploy candidate", "active worker",
    "current consumer", "tail", "observe", "active worker", "one seed", "dead letter", "close tail",
    "active worker", "detach known consumer", "detached worker", "deploy inert", "inert worker", "inactive queues", "peek", "dead letter",
  ]);
  assert.deepEqual(result.proof.followUp.retryObservations.map(({ attempt }) => attempt), [1, 2, 3, 4]);
  assert.equal(peekSignals.length, 2);
  assert.equal(peekSignals[0], observationSignal);
  assert.equal(peekSignals[1], undefined);
  assert.deepEqual(receipts.closure.parked, parked);
  assert.equal(receipts.closure.deadLetterObservedCount, 1);
  assert.equal(receipts.closure.queueObservationCompletedAt, receipts.isolation.queueObservationCompletedAt);
  assert.equal(new Date(receipts.closure.queueObservationCompletedAt).toISOString(), receipts.closure.queueObservationCompletedAt);
  assert.equal(receipts.closure.retainedMessageDisposition, "operator-pending");
  assert.equal(receipts["seed-attempt"].inspectionOwner, "queue-owner");
  assert.deepEqual(Object.entries(receipts).slice(0, 4), [
    ["dead-letter-resume-attempt", { queue: "dead-letter" }],
    ["dead-letter-resume-confirmed", { queue: "dead-letter" }],
    ["primary-resume-attempt", { queue: "primary" }],
    ["primary-resume-confirmed", { queue: "primary" }],
  ]);
  const serialized = JSON.stringify(receipts);
  for (const forbidden of [seedOperationId, session.id, session.url]) assert.equal(serialized.includes(forbidden), false);
});

test("continues the retained publication without resuming or publishing a candidate again", async () => {
  const { runPublishedQueueStaging } = await import("../../scripts/background-job-delivery-staging-run.mjs");
  const { options, steps, receipts } = harness();
  options.queue.readDeployedTopology = async (expectedConsumer) => {
    assert.equal(expectedConsumer, consumerId);
    steps.push("current consumer");
    return { primary: { consumer: { id: consumerId } } };
  };
  const { proof, closure } = await runPublishedQueueStaging({
    ...options, predecessor: { workerId, versionId }, verifyBeforeExercise: options.verifyBeforeDeploy,
  });
  assert.deepEqual(steps, [
    "artifact and main", "active worker", "current consumer", "peek", "fresh main", "fresh main",
    "tail", "observe", "active worker", "fresh main", "one seed", "dead letter", "close tail",
    "active worker", "detach known consumer", "detached worker", "deploy inert", "inert worker", "inactive queues", "peek", "dead letter",
  ]);
  assert.equal(proof.followUp.retryObservations.length, 4);
  assert.deepEqual(receipts.active, active);
  assert.deepEqual(closure.parked, parked);
  assert.equal(receipts.publication, undefined);
  assert.equal(receipts["primary-resume-attempt"], undefined);
});

test("a continuation refuses any first mutation on unknown Queue activity or stale main", async () => {
  const { runPublishedQueueStaging } = await import("../../scripts/background-job-delivery-staging-run.mjs");
  for (const reason of ["backlog", "stale main", "stale after the Tail preflight"]) {
    const { options, steps, receipts } = harness();
    if (reason === "backlog") {
      options.queue.peekQueueActivity = async () => ({ primaryObservedCount: 0, deadLetterObservedCount: 1 });
    } else {
      let checks = 0;
      options.confirmCurrentMain = async () => {
        checks++;
        if (checks === 1 && reason === "stale after the Tail preflight") return;
        throw new Error("stale revision");
      };
    }
    await assert.rejects(runPublishedQueueStaging({
      ...options, predecessor: { workerId, versionId }, verifyBeforeExercise: options.verifyBeforeDeploy,
    }));
    for (const mutation of ["tail", "close tail", "one seed", "detach known consumer", "deploy inert"]) {
      assert.equal(steps.includes(mutation), false, mutation);
    }
    assert.equal(receipts.isolation, undefined);
  }
});

test("a stale continuation revision after Tail prevents Seed and still closes the admitted identity", async () => {
  const { runPublishedQueueStaging } = await import("../../scripts/background-job-delivery-staging-run.mjs");
  const { options, steps, receipts } = harness();
  const original = options.confirmCurrentMain;
  options.confirmCurrentMain = async () => {
    if (steps.includes("tail")) throw new Error("stale revision");
    await original();
  };
  await assert.rejects(runPublishedQueueStaging({
    ...options, predecessor: { workerId, versionId }, verifyBeforeExercise: options.verifyBeforeDeploy,
  }), { code: "QUEUE_STAGING_EXERCISE_UNCONFIRMED" });
  assert.equal(steps.includes("one seed"), false);
  assert(steps.indexOf("close tail") < steps.indexOf("detach known consumer"));
  assert.deepEqual(receipts.isolation.parked, parked);
  assert.equal(receipts.isolation.seedDisposition, "not-attempted");
});

test("a retained exercise still isolates the exact Worker after an unconfirmed admitted Tail or Seed", async () => {
  const { runPublishedQueueStaging } = await import("../../scripts/background-job-delivery-staging-run.mjs");
  for (const write of ["tail", "one seed"]) {
    const { options, steps, receipts } = harness();
    if (write === "tail") {
      options.worker.startTail = async (identity, beforeCreate) => {
        assert.deepEqual(identity, active);
        await beforeCreate();
        steps.push(write);
        throw new Error("Tail acknowledgment lost");
      };
      options.worker.closeTail = async (id) => {
        assert.equal(id, undefined);
        steps.push("close unknown tail refused");
        throw new Error("no confirmed Tail ID");
      };
    } else {
      options.queue.sendSeed = async (id, consumer, _signal, _expiresAt, beforeSend) => {
        assert.equal(id, seedOperationId);
        assert.equal(consumer, consumerId);
        await beforeSend();
        steps.push(write);
        throw new Error("Seed acknowledgment lost");
      };
    }

    await assert.rejects(runPublishedQueueStaging({
      ...options, predecessor: { workerId, versionId }, verifyBeforeExercise: options.verifyBeforeDeploy,
    }), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
    assert.equal(steps.filter(step => step === write).length, 1);
    const tailDisposition = write === "tail" ? "close unknown tail refused" : "close tail";
    assert.deepEqual(steps.slice(steps.indexOf(tailDisposition)), [
      tailDisposition, "active worker", "detach known consumer", "detached worker", "deploy inert", "inert worker",
      "inactive queues", "peek",
    ]);
    assert.deepEqual(receipts.isolation.active, active);
    assert.deepEqual(receipts.isolation.parked, parked);
    assert.equal(receipts.isolation.tailUnconfirmed, write === "tail");
    assert.equal(receipts.isolation.seedDisposition, write === "tail" ? "not-attempted" : "unconfirmed");
    assert.equal(receipts.isolation.retainedMessageDisposition, write === "tail" ? "none-observed" : "operator-pending");
    assert.equal(receipts["seed-accepted"], undefined);
    assert.equal(receipts.proof, undefined);
    assert.equal(receipts.closure, undefined);
  }
});

test("never resumes delivery when the prepared artifact, absent Worker or empty provider baseline is unconfirmed", async () => {
  for (const reject of ["queue", "artifact", "worker"]) {
    const { options, steps } = harness();
    if (reject === "queue") options.queue.peekQueueActivity = async () => ({
      primaryObservedCount: 0, deadLetterObservedCount: 1,
    });
    if (reject === "artifact") options.verifyBeforeDeploy = async () => { throw new Error("tampered artifact"); };
    if (reject === "worker") options.worker.requireAbsentWorker = async () => { throw new Error("already exists"); };
    await assert.rejects(runQueueStaging(options));
    assert.equal(steps.some((step) => step.startsWith("resume ") && step !== "resume baseline"), false);
    if (reject === "artifact") assert.deepEqual(steps, []);
    assert.equal(steps.includes("deploy candidate"), false);
    assert.equal(steps.includes("one seed"), false);
    assert.equal(steps.includes("closed Worker metadata"), false);
  }
});

test("stops after the last recorded resume phase when either write, journal or revision is unconfirmed", async () => {
  const expectedTimeline = [
    "record dead-letter-resume-attempt", "main deadLetter", "write deadLetter", "record dead-letter-resume-confirmed",
    "record primary-resume-attempt", "main primary", "write primary", "record primary-resume-confirmed",
  ];
  for (const [stopIndex, stopAt] of expectedTimeline.entries()) {
    const { options, steps, receipts } = harness();
    const timeline = [];
    const { record } = options;
    let currentLane;
    function checkpoint(step) {
      if (stopAt === step) throw new Error("synthetic uncertainty");
      timeline.push(step);
    }
    options.record = async (name, value) => {
      currentLane = value.queue === "dead-letter" ? "deadLetter" : "primary";
      checkpoint(`record ${name}`);
      await record(name, value);
    };
    options.confirmCurrentMain = async () => { checkpoint(`main ${currentLane}`); };
    options.queue.resumeDelivery = async (lane) => {
      checkpoint(`write ${lane}`);
      return { resumeAccepted: true };
    };

    await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
    assert.deepEqual(timeline, expectedTimeline.slice(0, stopIndex), stopAt);
    assert.deepEqual(steps, ["artifact and main", "absent worker", "resume baseline", "peek"], stopAt);
    assert.equal(receipts.proof, undefined);
    assert.equal(receipts.closure, undefined);
  }
});

test("holds the Worker and seed when either resume acknowledgement or a fresh post-resume guard refuses", async () => {
  for (const stopAt of ["acknowledgement", "inactive queues", "fresh main"]) {
    const { options, steps, receipts } = harness();
    const confirmCurrentMain = options.confirmCurrentMain;
    let reads = 0;
    if (stopAt === "acknowledgement") options.queue.resumeDelivery = async () => ({ resumeAccepted: false });
    if (stopAt === "inactive queues") options.queue.readInactiveTopology = async () => { throw new Error("queue changed"); };
    if (stopAt === "fresh main") options.confirmCurrentMain = async () => {
      if (++reads === 3) throw new Error("stale reference");
      await confirmCurrentMain();
    };
    await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
    assert.equal(steps.includes("closed Worker metadata"), false);
    assert.equal(steps.includes("one seed"), false);
    assert.equal(receipts["primary-resume-confirmed"] !== undefined, stopAt !== "acknowledgement");
  }
});

test("never publishes the generated app when the new Worker is open or its exact main moved", async () => {
  for (const reject of ["open Worker", "moved main"]) {
    const { options, steps, receipts } = harness();
    if (reject === "open Worker") options.worker.requireClosedEmptyWorker = async () => { throw new Error("route open"); };
    else {
      const confirmCurrentMain = options.confirmCurrentMain;
      options.confirmCurrentMain = async () => {
        if (steps.includes("closed empty Worker")) throw new Error("stale reference");
        await confirmCurrentMain();
      };
    }
    await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
    assert.deepEqual(receipts["worker-metadata"], { workerId });
    assert.equal(steps.includes("deploy candidate"), false);
  }
});

test("parks the confirmed Worker after an ambiguous seed and withholds closure after an empty peek", async () => {
  const { options, steps, receipts } = harness();
  options.queue.sendSeed = async () => {
    steps.push("one seed");
    throw new Error("transport interrupted");
  };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.equal(steps.filter((step) => step === "one seed").length, 1);
  assert.ok(steps.includes("detach known consumer"));
  assert.equal(receipts.closure, undefined);
  assert.equal(receipts.proof, undefined);
  assert.equal(receipts.isolation.seedDisposition, "unconfirmed");
  assert.match(receipts["seed-attempt"].operationFingerprint, /^[0-9a-f]{64}$/u);
  assert.equal(
    receipts["seed-attempt"].followUpFingerprint,
    createHash("sha256").update(`native-queue-staging/operation:${followUp.operationId}`).digest("hex"),
  );
  assert.equal(JSON.stringify(receipts).includes(seedOperationId), false);
});

test("verifies and parks the actual published Worker when its sidecar could not be recorded", async () => {
  const { options, steps, receipts } = harness();
  const record = options.record;
  options.record = async (name, value) => {
    if (name === "publication") throw new Error("receipt could not be written");
    await record(name, value);
  };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.ok(steps.includes("detach known consumer"));
  assert.ok(steps.includes("inert worker"));
  assert.equal(steps.includes("one seed"), false);
  assert.deepEqual(receipts.isolation.parked, parked);
  assert.equal(receipts.closure, undefined);
});

test("withholds complete closure if the matched proof could not be preserved", async () => {
  const { options, steps, receipts } = harness();
  const record = options.record;
  options.record = async (name, value) => {
    if (name === "proof") throw new Error("proof could not be written");
    await record(name, value);
  };

  await assert.rejects(runQueueStaging(options));
  assert.ok(steps.includes("detach known consumer"));
  assert.deepEqual(receipts.isolation.parked, parked);
  assert.equal(receipts.proof, undefined);
  assert.equal(receipts.closure, undefined);
});

test("preserves verified isolation when the final message observation is unavailable or shows duplicates", async () => {
  for (const finalState of ["unavailable", "duplicates"]) {
    const { options, receipts } = harness();
    let peeks = 0;
    options.queue.peekQueueActivity = async () => {
      if (++peeks === 1) return { primaryObservedCount: 0, deadLetterObservedCount: 0 };
      if (finalState === "unavailable") throw new Error("final queue observation unreadable");
      return { primaryObservedCount: 0, deadLetterObservedCount: 2 };
    };

    await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
    assert.deepEqual(receipts.isolation.parked, parked);
    assert.equal(receipts.isolation.retainedMessageDisposition, "operator-pending");
    assert.equal(receipts.isolation.deadLetterObservedCount, finalState === "duplicates" ? 2 : undefined);
    assert.equal(typeof receipts.isolation.queueObservationCompletedAt, finalState === "duplicates" ? "string" : "undefined");
    assert.equal(receipts.proof, undefined);
    assert.equal(receipts.closure, undefined);
  }
});

test("records the known published version but does not act on a mismatched deployment identity", async () => {
  const { options, steps, receipts } = harness();
  options.worker.readActiveWorker = async () => { throw new Error("unconfirmed Worker"); };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.deepEqual(receipts.publication, { versionId });
  assert.equal(steps.includes("one seed"), false);
  assert.equal(steps.includes("detach known consumer"), false);
  assert.equal(receipts.closure, undefined);
});

test("detaches the confirmed consumer and parks the Worker even when tail closure is unconfirmed", async () => {
  const { options, steps, receipts } = harness();
  options.worker.closeTail = async () => { throw new Error("unconfirmed tail"); };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.ok(steps.includes("detach known consumer"));
  assert.ok(steps.includes("inert worker"));
  assert.equal(receipts.closure, undefined);
  assert.equal(receipts.proof, undefined);
});

test("attempts guarded provider cleanup when Tail start fails before opening a local socket", async () => {
  const { options, steps, receipts } = harness();
  options.worker.startTail = async () => { throw new Error("Tail clock could not be verified"); };
  options.worker.closeTail = async (id) => {
    assert.equal(id, undefined);
    steps.push("close identified tail");
    return { tailClosed: true };
  };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_EXERCISE_UNCONFIRMED" });
  assert.ok(steps.includes("close identified tail"));
  assert.equal(steps.includes("observe"), false);
  assert.equal(steps.includes("one seed"), false);
  assert.equal(receipts.isolation.tailUnconfirmed, false);
  assert.deepEqual(receipts.closure.parked, parked);
  assert.equal(receipts.proof, undefined);
});

test("a provider Tail DELETE acknowledgement cannot cover an unconfirmed local socket close", async () => {
  const { options, steps, receipts } = harness();
  options.observe = async () => { throw new Error("local closing handshake failed"); };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.ok(steps.includes("close tail"));
  assert.ok(steps.includes("inert worker"));
  assert.equal(steps.includes("one seed"), false);
  assert.equal(receipts.isolation.tailUnconfirmed, true);
  assert.equal(receipts.closure, undefined);
});

test("never enters the Queue sender if writing the seed receipt crosses the observation deadline", async (context) => {
  const { options, steps, receipts } = harness();
  let wallTime = Date.now();
  context.mock.method(Date, "now", () => wallTime);
  const record = options.record;
  options.record = async (name, value) => {
    if (name === "seed-attempt") wallTime += 300_000;
    await record(name, value);
  };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_EXERCISE_UNCONFIRMED" });
  assert.equal(steps.includes("one seed"), false);
  assert.equal(receipts.isolation.seedDisposition, "not-attempted");
  assert.equal(receipts.proof, undefined);
});

test("withholds proof when an otherwise exact observed dead letter arrives at the deadline", async (context) => {
  const { options, receipts } = harness();
  let wallTime = Date.now();
  context.mock.method(Date, "now", () => wallTime);
  const peek = options.queue.peekDeadLetterProof;
  options.queue.peekDeadLetterProof = async (id, signal) => {
    if (signal !== undefined) wallTime += 300_000;
    return await peek(id, signal);
  };
  await assert.rejects(runQueueStaging(options), { code: "QUEUE_STAGING_RECOVERY_REQUIRED" });
  assert.equal(receipts.isolation.seedDisposition, "accepted");
  assert.equal(receipts.closure, undefined);
  assert.equal(receipts.proof, undefined);
});

const wranglerOutput = {
  type: "deploy", version: 1, worker_name: "stateful-validation-staging", version_id: versionId,
  wrangler_environment: "staging", worker_name_overridden: false,
  targets: [
    "Producer for stateful-validation-jobs-staging",
    "Producer for stateful-validation-jobs-staging-dead",
    "Consumer for stateful-validation-jobs-staging",
  ],
};

function deployLog(...entries) {
  return [{ type: "wrangler-session", version: 1 }, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

test("reads the pinned Wrangler structured output for the exact closed candidate or inert publication", () => {
  assert.equal(readQueueStagingDeployVersion(deployLog(wranglerOutput), "candidate"), versionId);
  assert.equal(readQueueStagingDeployVersion(deployLog({ ...wranglerOutput, targets: [] }), "inert"), versionId);
});

test("rejects an unexpected route, trigger, environment or ambiguous Wrangler output", () => {
  const refusal = { code: "QUEUE_STAGING_PUBLICATION_UNCONFIRMED" };
  for (const changed of [
    { targets: wranglerOutput.targets.concat("https://public.example.invalid") },
    { targets: wranglerOutput.targets.slice(1) },
    { wrangler_environment: "production" }, { worker_name_overridden: true }, { version_id: "" },
  ]) assert.throws(() => readQueueStagingDeployVersion(deployLog({ ...wranglerOutput, ...changed }), "candidate"), refusal);
  assert.throws(() => readQueueStagingDeployVersion(deployLog(wranglerOutput, wranglerOutput), "candidate"), refusal);
  assert.throws(() => readQueueStagingDeployVersion(deployLog(wranglerOutput, { type: "command-failed" }), "candidate"), refusal);
  assert.throws(() => readQueueStagingDeployVersion(deployLog(wranglerOutput), "inert"), refusal);
});

test("accepts the ordinary generated receipt size while retaining the artifact verifier's metadata bound", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "egeria-queue-candidate-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const receipt = join(directory, "prepared-artifact.json");
  const nativeReceiptSize = 409_384;
  const bytes = Buffer.alloc(nativeReceiptSize, "a");
  writeFileSync(receipt, bytes);
  assert.equal(readQueueStagingArtifactDigest(receipt), createHash("sha256").update(bytes).digest("hex"));
  writeFileSync(receipt, Buffer.alloc(1024 * 1024 + 1, "a"));
  assert.throws(() => readQueueStagingArtifactDigest(receipt), { code: "QUEUE_STAGING_CANDIDATE_INVALID" });
});
