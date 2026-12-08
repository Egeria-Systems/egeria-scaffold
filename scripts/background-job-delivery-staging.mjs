import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const repository = "Egeria-Systems/egeria-scaffold";
const workerName = "stateful-validation-staging";
const primaryQueueName = "stateful-validation-jobs-staging";
const deadLetterQueueName = "stateful-validation-jobs-staging-dead";
const retentionSeconds = 86400;
const queueSettingFields = ["message_retention_period", "delivery_delay", "delivery_paused"];
const queueResumeResultFields = [
  "queue_id", "queue_name", "settings", "producers", "producers_total_count",
  "consumers", "consumers_total_count", "jurisdiction", "created_on", "modified_on",
];

const resourceIdPattern = /^[0-9a-f]{32}$/u;
const revisionPattern = /^[0-9a-f]{40}$/u;
const inspectionOwnerPattern = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu;

function stagingError(reason) {
  const code = `QUEUE_STAGING_${reason}`;
  return Object.assign(new Error(code), { code });
}

function isResourceId(value) {
  return typeof value === "string" && resourceIdPattern.test(value);
}

function requireQueueIds(primaryQueueId, deadLetterQueueId) {
  if (!isResourceId(primaryQueueId) || !isResourceId(deadLetterQueueId) || primaryQueueId === deadLetterQueueId) {
    throw stagingError("QUEUE_IDS_INVALID");
  }
}

export function requireQueueStagingDispatch(input) {
  const {
    repository: runRepository, ref, eventName, attempt, revision, expectedRevision,
    primaryQueueId, deadLetterQueueId, retentionReviewed, inspectionOwner,
  } = input ?? {};
  if (runRepository !== repository || ref !== "refs/heads/main" || eventName !== "workflow_dispatch" || attempt !== "1" ||
      typeof revision !== "string" || !revisionPattern.test(revision) || revision !== expectedRevision ||
      retentionReviewed !== "true" || typeof inspectionOwner !== "string" || !inspectionOwnerPattern.test(inspectionOwner)) {
    throw stagingError("DISPATCH_INVALID");
  }
  requireQueueIds(primaryQueueId, deadLetterQueueId);
  return { revision, primaryQueueId, deadLetterQueueId, inspectionOwner };
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyFields(value, fields) {
  return isObject(value) && Object.keys(value).every((field) => fields.includes(field));
}

function matchesDetailCount(details, count) {
  // Queue Get documents optional arrays. Omission is compatible only with an explicit zero count.
  return details === undefined ? count === 0 : Array.isArray(details) && details.length === count;
}

function requireQueue(response, { id, name, producerCount, consumerCount, allowOmittedDeliveryPause }) {
  if (!isObject(response) || response.success !== true || !matchesDetailCount(response.errors, 0)) {
    throw stagingError("TOPOLOGY_INVALID");
  }

  const queue = response.result;
  if (!isObject(queue) || queue.queue_id !== id || queue.queue_name !== name ||
      queue.producers_total_count !== producerCount || queue.consumers_total_count !== consumerCount ||
      !matchesDetailCount(queue.producers, producerCount) || !matchesDetailCount(queue.consumers, consumerCount)) {
    throw stagingError("TOPOLOGY_INVALID");
  }

  const settings = queue.settings;
  if (!hasOnlyFields(settings, queueSettingFields) ||
      settings.message_retention_period !== retentionSeconds ||
      settings.delivery_delay !== 0 ||
      (settings.delivery_paused !== false && !(allowOmittedDeliveryPause === true && settings.delivery_paused === undefined))) {
    throw stagingError("TOPOLOGY_INVALID");
  }

  if (producerCount === 1) {
    const [producer] = queue.producers;
    if (!hasOnlyFields(producer, ["type", "script"]) || producer.type !== "worker" || producer.script !== workerName) {
      throw stagingError("TOPOLOGY_INVALID");
    }
  }

  return { id, name, retentionSeconds, producerCount, consumerCount };
}

function requirePrimaryConsumer(consumer) {
  if (!hasOnlyFields(consumer, ["consumer_id", "type", "script_name", "queue_name", "dead_letter_queue", "settings", "created_on"]) ||
      !isResourceId(consumer.consumer_id) || consumer.type !== "worker" || consumer.script_name !== workerName ||
      consumer.queue_name !== primaryQueueName || consumer.dead_letter_queue !== deadLetterQueueName) {
    throw stagingError("TOPOLOGY_INVALID");
  }

  // Wrangler leaves concurrency unset, which Cloudflare documents as automatic (null in the API).
  const settings = consumer.settings;
  if (!hasOnlyFields(settings, ["batch_size", "max_wait_time_ms", "max_retries", "retry_delay", "max_concurrency"]) ||
      settings.batch_size !== 10 || settings.max_wait_time_ms !== 5000 || settings.max_retries !== 3 || settings.retry_delay !== 5 ||
      (settings.max_concurrency !== undefined && settings.max_concurrency !== null)) {
    throw stagingError("TOPOLOGY_INVALID");
  }
  return { id: consumer.consumer_id, workerName, deadLetterQueueName };
}

function requireQueueTopology(input, deployed, allowOmittedDeliveryPause) {
  const { primaryQueueId, deadLetterQueueId, primary, deadLetter } = input ?? {};
  requireQueueIds(primaryQueueId, deadLetterQueueId);

  const producerCount = deployed ? 1 : 0;
  const primaryTopology = requireQueue(primary, {
    id: primaryQueueId, name: primaryQueueName, producerCount, consumerCount: deployed ? 1 : 0, allowOmittedDeliveryPause,
  });
  const deadLetterTopology = requireQueue(deadLetter, {
    id: deadLetterQueueId, name: deadLetterQueueName, producerCount, consumerCount: 0, allowOmittedDeliveryPause,
  });
  if (deployed) primaryTopology.consumer = requirePrimaryConsumer(primary.result.consumers[0]);
  return { primary: primaryTopology, deadLetter: deadLetterTopology };
}

const publishedConsumerFields = ["consumer_id", "type", "script", "dead_letter_queue", "settings", "created_on"];

function projectPublishedConsumer(consumer, expectedConsumerId, fields) {
  if (!hasOnlyFields(consumer, fields) || !isResourceId(expectedConsumerId) || consumer.consumer_id !== expectedConsumerId) {
    throw stagingError("TOPOLOGY_INVALID");
  }
  return {
    consumer_id: consumer.consumer_id, type: consumer.type, script_name: consumer.script, queue_name: primaryQueueName,
    dead_letter_queue: consumer.dead_letter_queue, settings: consumer.settings, created_on: consumer.created_on,
  };
}

export function requirePublishedQueueTopology(input, expectedConsumerId) {
  const original = input.primary.result;
  if (!Array.isArray(original?.consumers) || original.consumers.length !== 1) throw stagingError("TOPOLOGY_INVALID");
  const consumer = projectPublishedConsumer(original.consumers[0], expectedConsumerId, publishedConsumerFields);
  return requireQueueTopology({
    ...input,
    primary: { ...input.primary, result: { ...original, consumers: [consumer] } },
  }, true, true);
}

export function requirePublishedQueueConsumer(consumer, expectedConsumerId, primaryQueueId) {
  if (consumer?.queue_id !== primaryQueueId || consumer.queue_name !== primaryQueueName) throw stagingError("TOPOLOGY_INVALID");
  return requirePrimaryConsumer(projectPublishedConsumer(consumer, expectedConsumerId,
    [...publishedConsumerFields, "queue_id", "queue_name"]));
}

function compareQueueField(value, expected) {
  if (value === undefined) return "absent";
  return value === expected ? "expected" : "different";
}

function reportEmptyQueueDetails(details) {
  if (details === undefined) return "absent";
  return Array.isArray(details) && details.length === 0 ? "expected" : "different";
}

function reportQueueSettings(settings) {
  if (settings === undefined) return { shape: "absent" };
  if (!isObject(settings)) return { shape: "invalid" };
  return {
    shape: hasOnlyFields(settings, queueSettingFields) ? "known" : "extra-fields",
    retention: compareQueueField(settings.message_retention_period, retentionSeconds),
    deliveryDelay: compareQueueField(settings.delivery_delay, 0),
    deliveryPaused: compareQueueField(settings.delivery_paused, false),
  };
}

export function describeInactiveQueue(result, id, lane) {
  if (result === undefined) return { result: "absent" };
  if (!isObject(result)) return { result: "invalid" };
  const name = lane === "deadLetter" ? deadLetterQueueName : primaryQueueName;
  return {
    result: "object",
    id: compareQueueField(result.queue_id, id),
    name: compareQueueField(result.queue_name, name),
    producerCount: compareQueueField(result.producers_total_count, 0),
    consumerCount: compareQueueField(result.consumers_total_count, 0),
    producers: reportEmptyQueueDetails(result.producers),
    consumers: reportEmptyQueueDetails(result.consumers),
    settings: reportQueueSettings(result.settings),
  };
}

export function requireInactiveQueueTopology(input, { allowOmittedDeliveryPause = false } = {}) {
  return requireQueueTopology(input, false, allowOmittedDeliveryPause);
}

export function requireDeployedQueueTopology(input, { allowOmittedDeliveryPause = false } = {}) {
  return requireQueueTopology(input, true, allowOmittedDeliveryPause);
}

function matchesOptionalField(value, expected) {
  return value === undefined || value === expected;
}

export function requireQueueResumeResult(result, { id, name }) {
  // The PATCH success envelope can omit the Queue result. Any reported fields must agree.
  if (result === undefined) return;
  if (!hasOnlyFields(result, queueResumeResultFields) ||
      !matchesOptionalField(result.queue_id, id) || !matchesOptionalField(result.queue_name, name) ||
      !matchesOptionalField(result.producers_total_count, 0) || !matchesOptionalField(result.consumers_total_count, 0) ||
      !matchesDetailCount(result.producers, 0) || !matchesDetailCount(result.consumers, 0) ||
      (result.jurisdiction !== undefined && !["eu", "us", "fedramp"].includes(result.jurisdiction)) ||
      [result.created_on, result.modified_on].some((value) => value !== undefined && typeof value !== "string")) {
    throw stagingError("RESUME_RESULT_INVALID");
  }

  const settings = result.settings;
  if (settings !== undefined && (!hasOnlyFields(settings, queueSettingFields) ||
      !matchesOptionalField(settings.message_retention_period, retentionSeconds) ||
      !matchesOptionalField(settings.delivery_delay, 0) ||
      !matchesOptionalField(settings.delivery_paused, false))) {
    throw stagingError("RESUME_RESULT_INVALID");
  }
}

const probe = "native-queue-staging";
const seedIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const workerVersionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const maximumAttempts = 4;
const maximumObservations = 64;
const observationFields = ["event", "job", "operationFingerprint", "attempt", "disposition", "versionFingerprint", "invokedAt"];

function isSeedOperationId(value) {
  return typeof value === "string" && seedIdPattern.test(value);
}

// These domains and the custom v8 UUID construction match the generated staging fixture.
function stagingDigest(domain, value) {
  return createHash("sha256").update(`${probe}/${domain}:${value}`).digest("hex");
}

function operationFingerprints(seedOperationId, followUpOperationId) {
  return {
    operationFingerprint: stagingDigest("operation", seedOperationId),
    followUpFingerprint: stagingDigest("operation", followUpOperationId),
  };
}

export function queueStagingSeedFingerprints(seedOperationId) {
  const { followUp } = buildQueueStagingEnvelopes(seedOperationId);
  return operationFingerprints(seedOperationId, followUp.operationId);
}

export function buildQueueStagingEnvelopes(seedOperationId) {
  if (!isSeedOperationId(seedOperationId)) throw stagingError("SEED_INVALID");
  const digest = stagingDigest("follow-up", seedOperationId);
  const followUpId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const seed = {
    version: 1,
    environment: "staging",
    operationId: seedOperationId,
    jobType: `${probe}-parent`,
    jobVersion: 1,
    payload: { probe },
  };
  const followUp = { ...seed, operationId: followUpId, jobType: `${probe}-follow-up`, payload: { probe } };
  return { seed, followUp };
}

function requireStagingObservations(events, { version, parent, followUp }) {
  const unmatchedParentStarts = Array(maximumAttempts).fill(0);
  const followUpRetryCounts = Array(maximumAttempts).fill(0);
  const firstRetries = Array(maximumAttempts).fill(Infinity);
  let firstParent = Infinity;
  let acceptedObservations = 0;

  for (const event of events) {
    if (!hasOnlyFields(event, observationFields) || Object.keys(event).length !== observationFields.length ||
        event.event !== probe || event.versionFingerprint !== version ||
        !Number.isSafeInteger(event.invokedAt) || event.invokedAt < 1 ||
        !Number.isInteger(event.attempt) || event.attempt < 1 || event.attempt > maximumAttempts) {
      throw stagingError("PROOF_INVALID");
    }
    const attemptIndex = event.attempt - 1;
    if (event.job === "parent" && event.operationFingerprint === parent) {
      if (event.disposition === "started") {
        firstParent = Math.min(firstParent, event.invokedAt);
        unmatchedParentStarts[attemptIndex] += 1;
      } else if (event.disposition === "follow-up-accepted" && unmatchedParentStarts[attemptIndex] > 0) {
        unmatchedParentStarts[attemptIndex] -= 1;
        acceptedObservations += 1;
      } else {
        throw stagingError("PROOF_INVALID");
      }
    } else if (event.job === "follow-up" && event.operationFingerprint === followUp && event.disposition === "retry-requested") {
      followUpRetryCounts[attemptIndex] += 1;
      firstRetries[attemptIndex] = Math.min(firstRetries[attemptIndex], event.invokedAt);
    } else {
      throw stagingError("PROOF_INVALID");
    }
  }

  if (acceptedObservations === 0 || unmatchedParentStarts.some((count) => count !== 0) || followUpRetryCounts.includes(0) ||
      firstRetries[0] < firstParent || firstRetries.some((time, index) => index > 0 && time <= firstRetries[index - 1])) {
    throw stagingError("PROOF_INVALID");
  }
  return {
    acceptedObservations,
    firstParent,
    retryObservations: followUpRetryCounts.map((count, index) => ({ attempt: index + 1, count, firstObservedAt: firstRetries[index] })),
  };
}

export function requireQueueStagingProof(input) {
  const { workerVersionId, seedOperationId, events, deadLetterBody } = input ?? {};
  if (typeof workerVersionId !== "string" || !workerVersionIdPattern.test(workerVersionId) ||
      !isSeedOperationId(seedOperationId) || !Array.isArray(events) || events.length > maximumObservations) {
    throw stagingError("PROOF_INVALID");
  }

  const { followUp } = buildQueueStagingEnvelopes(seedOperationId);
  if (!isDeepStrictEqual(deadLetterBody, followUp)) throw stagingError("PROOF_INVALID");

  const versionFingerprint = stagingDigest("version", workerVersionId);
  const { operationFingerprint: parentFingerprint, followUpFingerprint } = operationFingerprints(seedOperationId, followUp.operationId);
  const { acceptedObservations, firstParent, retryObservations } = requireStagingObservations(events, {
    version: versionFingerprint, parent: parentFingerprint, followUp: followUpFingerprint,
  });
  return {
    versionFingerprint,
    parent: { operationFingerprint: parentFingerprint, acceptedObservations, firstObservedAt: firstParent },
    followUp: { operationFingerprint: followUpFingerprint, retryObservations, deadLetterMatched: true },
  };
}
