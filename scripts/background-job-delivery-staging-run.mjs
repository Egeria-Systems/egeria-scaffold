import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { buildQueueStagingEnvelopes, queueStagingSeedFingerprints, requireQueueStagingProof } from "./background-job-delivery-staging.mjs";

const workerName = "stateful-validation-staging";
const queueName = "stateful-validation-jobs-staging";
const observationMilliseconds = 300_000;
const pollMilliseconds = 5_000;
const retentionMilliseconds = 86_400_000;
const maximumArtifactReceiptBytes = 1024 * 1024;
const versionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const queueTargets = [`Consumer for ${queueName}`, `Producer for ${queueName}`, `Producer for ${queueName}-dead`];

function refusal(reason) {
  const code = `QUEUE_STAGING_${reason}`;
  return Object.assign(new Error(code), { code });
}

export function readQueueStagingArtifactDigest(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maximumArtifactReceiptBytes) throw refusal("CANDIDATE_INVALID");
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function readQueueStagingDeployVersion(raw, kind) {
  try {
    if (typeof raw !== "string" || Buffer.byteLength(raw) > 16_384 || !["candidate", "inert"].includes(kind)) throw new Error();
    const records = raw.trim().split("\n").map((line) => JSON.parse(line));
    const [session, deploy] = records;
    if (records.length !== 2 || session.type !== "wrangler-session" || session.version !== 1 ||
        deploy.type !== "deploy" || deploy.version !== 1 || deploy.worker_name !== workerName ||
        deploy.wrangler_environment !== "staging" || deploy.worker_name_overridden !== false ||
        typeof deploy.version_id !== "string" || !versionIdPattern.test(deploy.version_id) ||
        !Array.isArray(deploy.targets) ||
        !isDeepStrictEqual([...deploy.targets].sort(), kind === "candidate" ? queueTargets : [])) throw new Error();
    return deploy.version_id;
  } catch {
    throw refusal("PUBLICATION_UNCONFIRMED");
  }
}

async function confirmActiveWorker(worker, active) {
  const current = await worker.readActiveWorker(active.workerId, active.versionId, active.deploymentId);
  if (current.consumerId !== active.consumerId) throw refusal("RECOVERY_REQUIRED");
}

async function observeSeed({ queue, worker, active, seedOperationId, session, observe, sendSeed, onClosed }) {
  const startedAt = Date.now();
  const expiresAt = Math.min(startedAt + observationMilliseconds, Date.parse(session.expires_at));
  if (!Number.isSafeInteger(expiresAt) || expiresAt - startedAt < 60_000) throw refusal("EXERCISE_UNCONFIRMED");
  const window = { workerName, queueName, startedAt, expiresAt };
  const { followUp } = buildQueueStagingEnvelopes(seedOperationId);
  return await observe({ sessionUrl: session.url, window, onClosed }, async ({ readObservations, signal }) => {
    await confirmActiveWorker(worker, active);
    signal.throwIfAborted();
    await sendSeed(signal, expiresAt);
    while (Date.now() < expiresAt) {
      signal.throwIfAborted();
      const events = readObservations();
      const input = { workerVersionId: active.versionId, seedOperationId, events };
      let observedDelivery = false;
      try {
        requireQueueStagingProof({ ...input, deadLetterBody: followUp });
        observedDelivery = true;
      } catch (error) {
        if (error?.code !== "QUEUE_STAGING_PROOF_INVALID") throw error;
      }
      if (observedDelivery) {
        const deadLetter = await queue.peekDeadLetterProof(seedOperationId, signal);
        signal.throwIfAborted();
        if (Date.now() >= expiresAt) throw refusal("EXERCISE_UNCONFIRMED");
        if (deadLetter.observedCount === 1) {
          return requireQueueStagingProof({
            ...input, events: readObservations(), deadLetterBody: deadLetter.deadLetterBody,
          });
        }
      }
      await sleep(pollMilliseconds, undefined, { signal });
    }
    throw refusal("EXERCISE_UNCONFIRMED");
  });
}

async function closeExercise({ queue, worker, active, seedOperationId, deployInert, record, proof, seedDisposition, tailUnconfirmed }) {
  await confirmActiveWorker(worker, active);
  const detached = await queue.removePrimaryConsumer(active.consumerId);
  if (detached.removalAccepted !== true) throw refusal("RECOVERY_REQUIRED");
  await worker.readDetachedWorker(active);
  const parkedVersionId = await deployInert();
  const publicationRecorded = await recordPublication(record, "parked-publication", parkedVersionId);
  const parked = await worker.readInertWorker(parkedVersionId, active);
  await queue.readInactiveTopology();
  const isolation = { active, parked, seedDisposition, tailUnconfirmed, retainedMessageDisposition: "operator-pending" };
  try {
    const remaining = await queue.peekQueueActivity();
    const remainingCount = remaining.deadLetterObservedCount;
    Object.assign(isolation, {
      primaryObservedCount: remaining.primaryObservedCount,
      deadLetterObservedCount: remainingCount,
      queueObservationCompletedAt: new Date().toISOString(),
    });
    if (remaining.primaryObservedCount !== 0 || ![0, 1].includes(remainingCount) || (proof && remainingCount !== 1)) {
      throw refusal("RECOVERY_REQUIRED");
    }
    if (remainingCount === 1 && (await queue.peekDeadLetterProof(seedOperationId)).observedCount !== 1) {
      throw refusal("RECOVERY_REQUIRED");
    }
    if (remainingCount === 0 && seedDisposition !== "accepted" && seedDisposition !== "unconfirmed") {
      isolation.retainedMessageDisposition = "none-observed";
    }
  } finally {
    await record("isolation", isolation);
  }
  if (!publicationRecorded) throw refusal("RECOVERY_REQUIRED");
  return isolation;
}

async function recordPublication(record, name, versionId) {
  try {
    await record(name, { versionId });
    return true;
  } catch {
    return false;
  }
}

export async function runQueueStaging({
  queue, worker, seedOperationId, inspectionOwner, verifyBeforeDeploy, confirmCurrentMain,
  deployCandidate, deployInert, observe, record,
}) {
  buildQueueStagingEnvelopes(seedOperationId);
  await verifyBeforeDeploy();
  await worker.requireAbsentWorker();
  const baseline = await queue.checkResumeBaseline();
  if (baseline.primaryObservedCount !== 0 || baseline.deadLetterObservedCount !== 0) throw refusal("BASELINE_UNCONFIRMED");

  let active;
  let publicationRecorded;
  try {
    for (const [lane, name] of [["deadLetter", "dead-letter"], ["primary", "primary"]]) {
      await record(`${name}-resume-attempt`, { queue: name });
      await confirmCurrentMain();
      const resumed = await queue.resumeDelivery(lane);
      if (resumed.resumeAccepted !== true) throw refusal("RECOVERY_REQUIRED");
      await record(`${name}-resume-confirmed`, { queue: name });
    }
    await queue.readInactiveTopology();
    await confirmCurrentMain();
    const { workerId } = await worker.createClosedWorker();
    await record("worker-metadata", { workerId });
    await worker.requireClosedEmptyWorker(workerId);
    await confirmCurrentMain();
    const versionId = await deployCandidate();
    publicationRecorded = await recordPublication(record, "publication", versionId);
    active = await worker.readActiveWorker(workerId, versionId);
    const topology = await queue.readDeployedTopology();
    if (topology.primary.consumer.id !== active.consumerId) throw refusal("RECOVERY_REQUIRED");
  } catch {
    throw refusal("RECOVERY_REQUIRED");
  }

  return completeActiveQueueExercise({
    queue, worker, active, seedOperationId, inspectionOwner, deployInert, observe, record, publicationRecorded,
  });
}

export async function runPublishedQueueStaging({
  predecessor, queue, worker, seedOperationId, inspectionOwner, verifyBeforeExercise,
  confirmCurrentMain, deployInert, observe, record,
}) {
  buildQueueStagingEnvelopes(seedOperationId);
  await verifyBeforeExercise();

  const active = await worker.readActiveWorker(predecessor.workerId, predecessor.versionId);
  if (active.workerId !== predecessor.workerId || active.versionId !== predecessor.versionId) throw refusal("RECOVERY_REQUIRED");
  const topology = await queue.readDeployedTopology(active.consumerId);
  if (topology.primary.consumer.id !== active.consumerId) throw refusal("RECOVERY_REQUIRED");
  const counts = await queue.peekQueueActivity();
  if (counts.primaryObservedCount !== 0 || counts.deadLetterObservedCount !== 0) throw refusal("BASELINE_UNCONFIRMED");

  await record("active", active);
  // A stale reference before the first mutation must not enter the cleanup path.
  await confirmCurrentMain();
  return completeActiveQueueExercise({
    queue, worker, active, seedOperationId, inspectionOwner, deployInert, observe, record,
    publicationRecorded: true, recordActive: false, confirmLiveRevision: confirmCurrentMain,
  });
}

async function completeActiveQueueExercise({
  queue, worker, active, seedOperationId, inspectionOwner, deployInert, observe, record,
  publicationRecorded, recordActive = true, confirmLiveRevision,
}) {
  let session;
  let proof;
  let tailAttempted = false;
  let tailUnconfirmed = false;
  let localTailClosed = false;
  let seedDisposition = "not-attempted";
  async function sendSeed(signal, expiresAt) {
    const startedAt = Date.now();
    if (startedAt >= expiresAt) throw refusal("EXERCISE_UNCONFIRMED");
    const fingerprints = queueStagingSeedFingerprints(seedOperationId);
    await record("seed-attempt", {
      ...fingerprints, inspectionOwner,
      inspectBefore: new Date(startedAt + retentionMilliseconds).toISOString(),
    });
    function markSeedAttempt() {
      signal.throwIfAborted();
      if (Date.now() >= expiresAt) throw refusal("EXERCISE_UNCONFIRMED");
      seedDisposition = "unconfirmed";
    }

    const beforeSend = confirmLiveRevision && (async () => {
      await confirmLiveRevision();
      markSeedAttempt();
    });
    if (!beforeSend) markSeedAttempt();
    try {
      const sent = await queue.sendSeed(seedOperationId, active.consumerId, signal, expiresAt, beforeSend);
      if (sent.accepted !== true) throw refusal("EXERCISE_UNCONFIRMED");
    } catch (error) {
      if (error?.code === "QUEUE_STAGING_PROVIDER_SEED_REFUSED") seedDisposition = "refused";
      throw error;
    }
    seedDisposition = "accepted";
    await record("seed-accepted", fingerprints);
  }

  try {
    if (!publicationRecorded) throw refusal("RECOVERY_REQUIRED");
    if (recordActive) await record("active", active);
    if (confirmLiveRevision) {
      session = await worker.startTail(active, async () => {
        await confirmLiveRevision();
        tailAttempted = true;
        tailUnconfirmed = true;
      });
    } else {
      tailUnconfirmed = true;
      session = await worker.startTail(active);
    }
    proof = await observeSeed({
      queue, worker, active, seedOperationId, session, observe, sendSeed,
      onClosed: () => { localTailClosed = true; },
    });
  } catch {
    // A retained candidate stays parked when the final check never admitted the first write.
    if (confirmLiveRevision && !tailAttempted) throw refusal("RECOVERY_REQUIRED");
    // Any admitted provider change is reconciled below, even when the seed or trace failed.
  } finally {
    if (tailUnconfirmed) {
      try {
        const tail = await worker.closeTail(session?.id);
        tailUnconfirmed = (session !== undefined && !localTailClosed) || tail.tailClosed !== true;
      } catch {
        tailUnconfirmed = true;
      }
    }
  }

  let closure;
  try {
    closure = await closeExercise({ queue, worker, active, seedOperationId, deployInert, record, proof, seedDisposition, tailUnconfirmed });
    if (!publicationRecorded || tailUnconfirmed || seedDisposition === "unconfirmed" ||
        (seedDisposition === "accepted" && !proof)) throw refusal("RECOVERY_REQUIRED");
    if (proof) await record("proof", proof);
    await record("closure", closure);
  } catch {
    throw refusal("RECOVERY_REQUIRED");
  }
  if (!proof) throw refusal("EXERCISE_UNCONFIRMED");
  return { proof, closure };
}
