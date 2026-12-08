import { createHash } from "node:crypto";
import https from "node:https";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { readBoundedJson } from "./background-job-delivery-staging-provider.mjs";
import { createQueueStagingWorker } from "./background-job-delivery-staging-worker.mjs";
import { requireDeployedQueueTopology } from "./background-job-delivery-staging.mjs";

const workerName = "stateful-validation-staging";
const primaryName = "stateful-validation-jobs-staging";
const deadLetterName = "stateful-validation-jobs-staging-dead";
const resourcePattern = /^[a-f0-9]{32}$/u;
const versionPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const tokenPattern = /^[a-zA-Z0-9_-]{10,4096}$/u;
const bindingNames = [
  "ASSETS", "CF_VERSION_METADATA", "APPLICATION_ENVIRONMENT", "JOB_ENVIRONMENT",
  "JOB_QUEUE_NAME", "JOB_DEAD_LETTER_QUEUE_NAME", "JOB_QUEUE", "JOB_DEAD_LETTER_QUEUE",
];
const bindingTypes = ["assets", "version_metadata", "plain_text", "queue"];
const bindingKeys = ["name", "type", "text", "queue_name", "queue_id"];
const plainBindings = {
  APPLICATION_ENVIRONMENT: "staging", JOB_ENVIRONMENT: "staging",
  JOB_QUEUE_NAME: primaryName, JOB_DEAD_LETTER_QUEUE_NAME: deadLetterName,
};
const referenceNames = ["dispatch_namespace_outbounds", "domains", "durable_objects", "queues", "workers"];
const paginationNames = ["count", "page", "per_page", "total_count", "total_pages"];
const queueSettings = ["message_retention_period", "delivery_delay", "delivery_paused"];
const producerFields = ["type", "script"];
const consumerFields = ["consumer_id", "type", "script_name", "queue_name", "dead_letter_queue", "settings", "created_on"];
const consumerSettings = ["batch_size", "max_wait_time_ms", "max_retries", "retry_delay", "max_concurrency"];

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex");
}

function errorShape(errors) {
  if (errors === undefined) return "absent";
  if (errors === null) return "null";
  if (Array.isArray(errors)) return errors.length === 0 ? "empty" : "nonempty";
  return "other";
}

function collectionCount(items) {
  return Array.isArray(items) ? items.length : items === undefined ? "absent" : "invalid";
}

function observeShape(value, allowed) {
  if (value === undefined) return { shape: "absent" };
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { shape: "invalid" };
  return { shape: "object", additionalFieldCount: Object.keys(value).filter((field) => !allowed.includes(field)).length };
}

function diffValue(actual, expected) {
  if (actual === undefined) return "absent";
  return actual === expected ? "expected" : "different";
}

function observeBindings(record) {
  const { bindings, env } = record ?? {};
  return {
    bindingCount: collectionCount(bindings),
    environmentCount: env && typeof env === "object" && !Array.isArray(env) ? Object.keys(env).length : "absent-or-invalid",
    tailConsumerCount: collectionCount(record?.tail_consumers),
    bindings: Array.isArray(bindings) ? bindings.slice(0, 32).map((binding) => ({
      name: bindingNames.includes(binding?.name) ? binding.name : "unknown",
      type: bindingTypes.includes(binding?.type) ? binding.type : "unknown",
      queueName: binding?.queue_name === primaryName ? "primary" :
        binding?.queue_name === deadLetterName ? "dead-letter" : diffValue(binding?.queue_name, undefined),
      queueIdPresent: binding?.queue_id !== undefined,
      text: typeof binding?.name === "string" && Object.hasOwn(plainBindings, binding.name) ?
        diffValue(binding.text, plainBindings[binding.name]) :
        (binding?.text === undefined ? "absent" : "unexpected"),
      additionalFieldCount: Object.keys(binding ?? {}).filter((name) => !bindingKeys.includes(name)).length,
    })) : [],
  };
}

function observeQueue(record, expectedId, expectedName) {
  const consumer = Array.isArray(record?.consumers) ? record.consumers[0] : undefined;
  const producer = Array.isArray(record?.producers) ? record.producers[0] : undefined;
  const settings = record?.settings;
  return {
    matchesTarget: record?.queue_id === expectedId && record?.queue_name === expectedName,
    producerCount: collectionCount(record?.producers),
    consumerCount: collectionCount(record?.consumers),
    declaredProducers: diffValue(record?.producers_total_count, 1),
    declaredConsumers: diffValue(record?.consumers_total_count, expectedName === primaryName ? 1 : 0),
    settings: observeShape(settings, queueSettings),
    consumerSettings: observeShape(consumer?.settings, consumerSettings),
    retention: diffValue(settings?.message_retention_period, 86400),
    delay: diffValue(settings?.delivery_delay, 0),
    paused: diffValue(settings?.delivery_paused, false),
    producer: { ...observeShape(producer, producerFields), type: diffValue(producer?.type, "worker"),
      worker: diffValue(producer?.script, workerName) },
    consumer: observeConsumer(consumer),
  };
}

function observeConsumer(consumer) {
  const settings = consumer?.settings;
  return {
    ...observeShape(consumer, consumerFields),
    idValid: matches(consumer?.consumer_id, resourcePattern),
    type: diffValue(consumer?.type, "worker"),
    worker: diffValue(consumer?.script_name, workerName),
    workerLegacyName: diffValue(consumer?.script, workerName),
    workerAliasName: diffValue(consumer?.worker_name, workerName),
    serviceName: diffValue(consumer?.service, workerName),
    queueName: diffValue(consumer?.queue_name, primaryName),
    deadLetter: diffValue(consumer?.dead_letter_queue, deadLetterName),
    batchSize: diffValue(settings?.batch_size, 10),
    maxWait: diffValue(settings?.max_wait_time_ms, 5000),
    retries: diffValue(settings?.max_retries, 3),
    retryDelay: diffValue(settings?.retry_delay, 5),
    concurrency: diffValue(settings?.max_concurrency, null),
  };
}

function observeMetadata(record, workerId, primaryQueueId) {
  const { references, subdomain } = record ?? {};
  const referenceQueues = Array.isArray(references?.queues) ? references.queues : [];
  const [queue] = referenceQueues;
  return {
    exactWorker: record?.id === workerId && record?.name === workerName,
    deployedDateValid: typeof record?.deployed_on === "string" && Number.isFinite(Date.parse(record.deployed_on)),
    logpush: diffValue(record?.logpush, false),
    closedUrls: diffValue(subdomain?.enabled, false) === "expected" && subdomain?.previews_enabled === false,
    tailConsumerCount: collectionCount(record?.tail_consumers),
    referenceCounts: Object.fromEntries(referenceNames.map((name) => [name, collectionCount(references?.[name])])),
    additionalReferenceFields: Object.keys(references ?? {}).filter((name) => !referenceNames.includes(name)).length,
    queueReferenceFields: Object.keys(queue ?? {}).filter((name) => !["queue_consumer_id", "queue_id", "queue_name"].includes(name)).length,
    primaryReference: queue?.queue_id === primaryQueueId && queue?.queue_name === primaryName,
    consumerIdValid: matches(queue?.queue_consumer_id, resourcePattern),
  };
}

function readConsumerOnce(url, { headers, signal }) {
  // The exact Consumer probe has a single wire attempt, including after a 421 response.
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: "GET", agent: false, headers: { ...headers, "Accept-Encoding": "identity" }, signal,
    }, (response) => {
      const responseHeaders = new Headers();
      for (const name of ["content-type", "content-length", "link"]) {
        const values = response.headersDistinct[name];
        if (values) responseHeaders.set(name, values.join(","));
      }
      const encodings = response.headersDistinct["content-encoding"] ?? [];
      const identityEncoded = encodings.length === 0 || (encodings.length === 1 && encodings[0].toLowerCase() === "identity");
      const singleContentType = response.headersDistinct["content-type"]?.length === 1;
      const body = response.statusCode === 200 && identityEncoded && singleContentType ?
        Readable.toWeb(response, { strategy: { highWaterMark: 0 } }) : undefined;
      if (!body) response.destroy();
      resolve({ status: response.statusCode, headers: responseHeaders, body });
    });
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode, headers: new Headers() });
    });
    request.once("error", reject);
    request.end();
  });
}

export async function inspectPublishedQueue(input) {
  const { accountId, primaryQueueId, deadLetterQueueId, token, expectedWorker, expectedVersion, fetch: fetcher } = input;
  if (![accountId, primaryQueueId, deadLetterQueueId].every((id) => matches(id, resourcePattern)) ||
      primaryQueueId === deadLetterQueueId || !matches(token, tokenPattern) ||
      !matches(expectedWorker, digestPattern) || !matches(expectedVersion, digestPattern) || typeof fetcher !== "function") {
    throw new Error("QUEUE_PUBLISHED_DIAGNOSTIC_INVALID");
  }

  const base = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
  const script = "/workers/scripts/" + workerName;
  const observations = {};
  const replay = new Map();
  const report = { schemaVersion: 1, identity: { worker: "refused", version: "not-read" }, observations };

  async function read(label, path, transport = fetcher) {
    const entry = { outcome: "transport-unconfirmed" };
    observations[label] = entry;
    const url = base + path;
    try {
      const signal = AbortSignal.timeout(10000);
      const response = await transport(url, {
        method: "GET", redirect: "error", signal,
        headers: { Accept: "application/json", Authorization: "Bearer " + token },
      });
      entry.outcome = "response-refused";
      entry.status = response.status;
      entry.linkPresent = response.headers.has("link");
      const chunks = [];
      const body = response.body?.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          chunks.push(chunk);
          controller.enqueue(chunk);
        },
      }));
      const envelope = await readBoundedJson({
        body, headers: response.headers, status: response.status, redirected: response.redirected, url: response.url,
      }, url, signal);
      entry.outcome = "received";
      entry.success = envelope?.success === true;
      entry.errors = errorShape(envelope?.errors);
      entry.resultCount = collectionCount(envelope?.result);
      const pagination = envelope?.result_info;
      if (pagination !== undefined) {
        const count = Array.isArray(envelope?.result) ? envelope.result.length : envelope?.result?.schedules?.length;
        entry.pagination = {
          page: diffValue(pagination?.page, 1),
          count: diffValue(pagination?.count, count),
          totalCount: diffValue(pagination?.total_count, count),
          totalPages: pagination?.total_pages === 0 ? "zero" : diffValue(pagination?.total_pages, 1),
          additionalFieldCount: Object.keys(pagination ?? {}).filter((name) => !paginationNames.includes(name)).length,
        };
      }
      replay.set(url, { bytes: Buffer.concat(chunks), linkPresent: entry.linkPresent });
      return envelope;
    } catch {
      return undefined;
    }
  }

  const inventory = await read("inventory", "/workers/workers?page=1&per_page=100");
  const inventoryRows = inventory?.result;
  const candidates = Array.isArray(inventoryRows) && inventoryRows.length < 100 ?
    inventoryRows.filter((item) => item?.name === workerName) : [];
  const workerId = candidates[0]?.id;
  const inventoryInfo = inventory?.result_info;
  const completeInventory = inventoryInfo === undefined ? observations.inventory.errors !== "null" :
    inventoryInfo?.page === 1 && inventoryInfo.count === inventoryRows?.length && inventoryInfo.total_count === inventoryRows?.length &&
    (inventoryInfo.total_pages === undefined || inventoryInfo.total_pages === 1) &&
    Number.isSafeInteger(inventoryInfo.per_page) && inventoryInfo.per_page > inventoryRows?.length && inventoryInfo.per_page <= 100;
  if (inventory?.success !== true || !["absent", "empty", "null"].includes(observations.inventory.errors) ||
      !completeInventory || observations.inventory.linkPresent || candidates.length !== 1 ||
      !matches(workerId, resourcePattern) || fingerprint(workerId) !== expectedWorker ||
      inventoryRows.filter((row) => row?.id === workerId).length !== 1) return report;

  report.identity.worker = "matched";
  report.identity.version = "refused";
  const deployments = await read("deployment", script + "/deployments");
  const deploymentsList = deployments?.result?.deployments;
  const deploymentInfo = deployments?.result_info;
  const current = Array.isArray(deploymentsList) ? deploymentsList[0] : undefined;
  const version = Array.isArray(current?.versions) && current.versions.length === 1 ? current.versions[0] : undefined;
  const versionId = version?.version_id;
  Object.assign(observations.deployment, {
    deploymentIdValid: matches(current?.id, versionPattern),
    strategy: diffValue(current?.strategy, "percentage"),
    traffic: diffValue(version?.percentage, 100),
    versionCount: collectionCount(current?.versions),
    deploymentCount: collectionCount(deploymentsList),
    activeTimestampValid: typeof current?.created_on === "string" && Number.isFinite(Date.parse(current.created_on)),
  });
  if (deployments?.success !== true || !["absent", "empty"].includes(observations.deployment.errors) ||
      observations.deployment.linkPresent || !Array.isArray(deploymentsList) || deploymentsList.length > 100 ||
      (deploymentInfo !== undefined && (deploymentInfo?.page !== 1 ||
        (deploymentInfo.count !== undefined && deploymentInfo.count !== deploymentsList.length))) ||
      !matches(versionId, versionPattern) || fingerprint(versionId) !== expectedVersion ||
      !matches(current?.id, versionPattern) || current.strategy !== "percentage" || !observations.deployment.activeTimestampValid ||
      !isDeepStrictEqual(version, { version_id: versionId, percentage: 100 })) return report;

  report.identity.version = "matched";
  const workerPath = "/workers/workers/" + workerId;
  const [subdomain, settings, secrets, schedules, metadata, versionInfo, primary, deadLetter] = await Promise.all([
    read("subdomain", script + "/subdomain"),
    read("settings", script + "/settings"),
    read("secrets", script + "/secrets"),
    read("schedules", script + "/schedules"),
    read("metadata", workerPath),
    read("version", workerPath + "/versions/" + versionId),
    read("primary", "/queues/" + primaryQueueId),
    read("deadLetter", "/queues/" + deadLetterQueueId),
  ]);
  observations.subdomain.exactClosedFlags = isDeepStrictEqual(subdomain?.result, { enabled: false, previews_enabled: false });
  Object.assign(observations.settings, observeBindings(settings?.result));
  observations.secrets.emptyExactList = isDeepStrictEqual(secrets?.result, []);
  observations.schedules.scheduleCount = collectionCount(schedules?.result?.schedules);
  observations.schedules.exactEmptySchedules = isDeepStrictEqual(schedules?.result, { schedules: [] });
  Object.assign(observations.metadata, observeMetadata(metadata?.result, workerId, primaryQueueId));
  Object.assign(observations.version, observeBindings(versionInfo?.result), { exactVersion: versionInfo?.result?.id === versionId });
  Object.assign(observations.primary, observeQueue(primary?.result, primaryQueueId, primaryName));
  Object.assign(observations.deadLetter, observeQueue(deadLetter?.result, deadLetterQueueId, deadLetterName));

  report.workerGuard = "refused";
  let activeWorker;
  try {
    const worker = createQueueStagingWorker({
      accountId, primaryQueueId, token,
      // Replay only bounded observations in memory to locate the existing shape guard.
      fetch: async (url) => {
        const recorded = replay.get(url);
        if (!recorded) throw new Error();
        const headers = { "Content-Type": "application/json", ...(recorded.linkPresent ? { Link: "present" } : {}) };
        return new Response(recorded.bytes, { headers });
      },
    });
    activeWorker = await worker.readActiveWorker(workerId, versionId, current.id);
    report.workerGuard = "accepted";
  } catch {
    // A received response can still fail the separate exercise admission guard.
  }
  function replayTopology(allowOmittedDeliveryPause) {
    if (![observations.primary, observations.deadLetter].every(({ success, errors }) =>
      success && ["absent", "empty"].includes(errors))) return undefined;
    try {
      return requireDeployedQueueTopology({ primaryQueueId, deadLetterQueueId, primary, deadLetter }, { allowOmittedDeliveryPause });
    } catch {
      return undefined;
    }
  }
  const strictTopology = replayTopology(false);
  const postResumeTopology = strictTopology ?? replayTopology(true);
  report.queueGuard = strictTopology ? "accepted" : "refused";
  report.postResumeQueueGuard = postResumeTopology ? "accepted" : "refused";
  report.postResumeConsumerCorrespondence = activeWorker && postResumeTopology ?
    (activeWorker.consumerId === postResumeTopology.primary.consumer.id ? "matched" : "different") : "unconfirmed";

  observations.exactConsumer = { outcome: "not-qualified" };
  const embedded = primary?.result?.consumers;
  if (activeWorker && observations.primary.success && ["absent", "empty"].includes(observations.primary.errors) &&
      observations.primary.matchesTarget && primary.result.consumers_total_count === 1 &&
      Array.isArray(embedded) && embedded.length === 1 && embedded[0]?.type === "worker" &&
      embedded[0].consumer_id === activeWorker.consumerId) {
    const detail = await read("exactConsumer", "/queues/" + primaryQueueId + "/consumers/" + activeWorker.consumerId, readConsumerOnce);
    const consumer = detail?.result;
    observations.exactConsumer.consumer = {
      ...observeConsumer(consumer),
      idMatchesWorkerReference: consumer?.consumer_id === activeWorker.consumerId,
      queueId: diffValue(consumer?.queue_id, primaryQueueId),
      workerId: diffValue(consumer?.worker_id, workerId),
      consumerSettings: observeShape(consumer?.settings, consumerSettings),
    };
  }
  return report;
}
