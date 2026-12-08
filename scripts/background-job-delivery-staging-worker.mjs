import { isDeepStrictEqual } from "node:util";
import { readBoundedJson } from "./background-job-delivery-staging-provider.mjs";

const workerName = "stateful-validation-staging";
const resourceIdPattern = /^[a-f0-9]{32}$/u;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const tokenPattern = /^[a-zA-Z0-9_-]{10,4096}$/u;
const tailTimestampPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;
const requestTimeoutMs = 10_000;
const collectionLimit = 100;
const collectionInfoFields = ["count", "page", "per_page", "total_count", "total_pages"];
const inventoryEnvelopeFields = ["success", "errors", "messages", "result", "result_info", "workers", "data", "pagination"];
const primaryQueue = "stateful-validation-jobs-staging";
const deadLetterQueue = "stateful-validation-jobs-staging-dead";
const activeBindings = [
  { name: "ASSETS", type: "assets" },
  { name: "CF_VERSION_METADATA", type: "version_metadata" },
  { name: "APPLICATION_ENVIRONMENT", type: "plain_text", text: "staging" },
  { name: "JOB_ENVIRONMENT", type: "plain_text", text: "staging" },
  { name: "JOB_QUEUE_NAME", type: "plain_text", text: primaryQueue },
  { name: "JOB_DEAD_LETTER_QUEUE_NAME", type: "plain_text", text: deadLetterQueue },
  { name: "JOB_QUEUE", type: "queue", queue_name: primaryQueue },
  { name: "JOB_DEAD_LETTER_QUEUE", type: "queue", queue_name: deadLetterQueue },
];

function workerError(reason) {
  const code = `QUEUE_STAGING_WORKER_${reason}`;
  return Object.assign(new Error(code), { code });
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWorkerUuid(value) {
  return typeof value === "string" && uuidPattern.test(value);
}

function isResourceId(value) {
  return typeof value === "string" && resourceIdPattern.test(value);
}

function isActiveWorkerIdentity(identity) {
  return identity?.workerName === workerName && isResourceId(identity.workerId) && isResourceId(identity.consumerId) &&
    isWorkerUuid(identity.versionId) && isWorkerUuid(identity.deploymentId);
}

function isCompleteCollection(items, info, { allowOmittedTotalPages = false } = {}) {
  if (!Array.isArray(items) || items.length >= collectionLimit) return false;
  if (info === undefined) return true;
  return isRecord(info) && Object.keys(info).every((field) => collectionInfoFields.includes(field)) &&
    info.page === 1 && info.count === items.length && info.total_count === items.length &&
    (info.total_pages === 1 || (items.length === 0 && info.total_pages === 0) ||
      (allowOmittedTotalPages && info.total_pages === undefined)) &&
    (info.per_page === undefined || (Number.isSafeInteger(info.per_page) && info.per_page > 0 && info.per_page >= items.length));
}

function isInventoryWorkerName(name) {
  return typeof name === "string" && name.length > 0 && name.trim() === name;
}

function describePaginationField(value, matches) {
  if (value === undefined) return "absent";
  if (!Number.isSafeInteger(value) || value < 0) return "invalid";
  return matches(value) ? "expected" : "different";
}

function describeWorkerPagination(info, resultCount) {
  if (!isRecord(info)) return { shape: info === undefined ? "absent" : "invalid" };
  return {
    shape: "object",
    count: describePaginationField(info.count, (value) => value === resultCount),
    page: describePaginationField(info.page, (value) => value === 1),
    perPage: describePaginationField(info.per_page, (value) => value <= collectionLimit && value > resultCount),
    totalCount: describePaginationField(info.total_count, (value) => value === resultCount),
    totalPages: describePaginationField(info.total_pages, (value) => value === 1 || (resultCount === 0 && value === 0)),
    unknownFieldCount: Object.keys(info).filter((field) => !collectionInfoFields.includes(field)).length,
  };
}

function describeWorkerIdentities(items) {
  const names = new Set();
  const ids = new Set();
  let invalidNameCount = 0;
  let invalidIdCount = 0;
  let duplicateNameCount = 0;
  let duplicateIdCount = 0;
  for (const item of items) {
    const { name, id } = item ?? {};
    if (!isInventoryWorkerName(name)) invalidNameCount += 1;
    else if (names.has(name)) duplicateNameCount += 1;
    else names.add(name);
    if (!isResourceId(id)) invalidIdCount += 1;
    else if (ids.has(id)) duplicateIdCount += 1;
    else ids.add(id);
  }
  return { invalidNameCount, invalidIdCount, duplicateNameCount, duplicateIdCount, exactWorkerPresent: names.has(workerName) };
}

function describeWorkerInventory(result, info) {
  if (!Array.isArray(result)) {
    return { result: result === undefined ? "absent" : "invalid", pagination: describeWorkerPagination(info) };
  }
  if (result.length > collectionLimit) {
    return { result: "over-limit", pagination: describeWorkerPagination(info) };
  }
  return {
    result: "array",
    resultCount: result.length,
    pagination: describeWorkerPagination(info, result.length),
    identities: describeWorkerIdentities(result),
  };
}

function describeEnvelopeErrors(errors) {
  if (errors === undefined) return "absent";
  if (errors === null) return "null";
  if (Array.isArray(errors)) return errors.length === 0 ? "empty" : "nonempty";
  return typeof errors;
}

function describeRefusedWorkerEnvelope(envelope) {
  if (Array.isArray(envelope)) return { shape: "array", inventory: describeWorkerInventory(envelope) };
  if (!isRecord(envelope)) return { shape: envelope === null ? "null" : "primitive" };

  const members = {
    result: Object.hasOwn(envelope, "result"),
    resultInfo: Object.hasOwn(envelope, "result_info"),
    workers: Object.hasOwn(envelope, "workers"),
    data: Object.hasOwn(envelope, "data"),
    pagination: Object.hasOwn(envelope, "pagination"),
  };
  const { success, errors, result, result_info: resultInfo } = envelope;
  const report = {
    shape: "object",
    success: success === undefined ? "absent" : typeof success === "boolean" ? String(success) : "invalid",
    errors: describeEnvelopeErrors(errors),
    members,
    unknownFieldCount: Object.keys(envelope).filter((field) => !inventoryEnvelopeFields.includes(field)).length,
  };
  if (members.result) report.inventory = describeWorkerInventory(result, Array.isArray(result) ? resultInfo : undefined);
  return report;
}

function hasExactBindings(bindings, expected) {
  return Array.isArray(bindings) && bindings.length === expected.length &&
    expected.every((binding) => bindings.some((actual) => isDeepStrictEqual(binding, actual)));
}

function tailExpiration(record) {
  if (!isRecord(record) || Object.keys(record).length !== 3 || typeof record.id !== "string" ||
      !resourceIdPattern.test(record.id) || typeof record.url !== "string" || record.url.length > 4096 ||
      typeof record.expires_at !== "string") return NaN;

  const url = URL.parse(record.url);
  if (url?.protocol !== "wss:" || url.username || url.password || url.port || url.hash || url.href !== record.url) return NaN;
  const localClock = tailTimestampPattern.exec(record.expires_at)?.[1];
  if (localClock === undefined) return NaN;
  const utcClock = new Date(localClock + "Z");
  if (!Number.isFinite(utcClock.getTime()) || utcClock.toISOString().slice(0, 19) !== localClock) return NaN;
  return Date.parse(record.expires_at);
}

function hasClosedWorkerMetadata(result, expectedWorkerId) {
  if (!isResourceId(expectedWorkerId) || result?.id !== expectedWorkerId || result.name !== workerName ||
      result.logpush !== false || !isDeepStrictEqual(result.tail_consumers, [])) return false;

  const { subdomain, references } = result;
  return isRecord(subdomain) &&
    Object.keys(subdomain).every((field) => ["enabled", "previews_enabled", "preview_url_suffix", "url"].includes(field)) &&
    subdomain.enabled === false && subdomain.previews_enabled === false &&
    (subdomain.url === undefined || typeof subdomain.url === "string") &&
    (subdomain.preview_url_suffix === undefined || typeof subdomain.preview_url_suffix === "string") &&
    Array.isArray(references?.queues) &&
    isDeepStrictEqual(references, {
      dispatch_namespace_outbounds: [], domains: [], durable_objects: [], queues: references.queues, workers: [],
    });
}

function isClosedEmptyMetadata(result, workerId) {
  return hasClosedWorkerMetadata(result, workerId) && result.deployed_on === null && result.references.queues.length === 0;
}

export function createQueueStagingWorker(input) {
  const { accountId, primaryQueueId, token, fetch: fetcher, now = Date.now, publishedContinuation = false } = input ?? {};
  if (!isResourceId(accountId) || !isResourceId(primaryQueueId) ||
      typeof token !== "string" || !tokenPattern.test(token) || typeof fetcher !== "function" ||
      typeof now !== "function") throw workerError("INPUT_INVALID");

  const scriptsUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts`;
  const scriptUrl = `${scriptsUrl}/${workerName}`;
  const tailsUrl = `${scriptUrl}/tails`;
  const workersUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/workers`;
  let bootstrapAttempted = false;
  let tailStartAttempted = false;
  let tailCloseAttempted = false;
  let knownTail;

  async function request(url, reason, { method = "GET", body, completeList = false, observation, allowNullErrors = false } = {}) {
    try {
      const signal = AbortSignal.timeout(requestTimeoutMs);
      const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      if (observation) observation.outcome = "transport-unconfirmed";
      const response = await fetcher(url, { method, headers, redirect: "error", signal, body: JSON.stringify(body) });
      if (observation) {
        observation.outcome = "response-refused";
        if (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) observation.status = response.status;
      }
      const linkPresent = completeList && response.headers.has("link");
      if (observation) observation.linkPresent = linkPresent;
      if (linkPresent) {
        void response.body?.cancel().catch(() => {});
        throw new Error();
      }
      const envelope = await readBoundedJson(response, url, signal);
      if (!isRecord(envelope) || envelope.success !== true ||
          (envelope.errors !== undefined && !(allowNullErrors && envelope.errors === null) &&
            (!Array.isArray(envelope.errors) || envelope.errors.length !== 0))) {
        if (observation) {
          observation.outcome = "envelope-refused";
          observation.envelope = describeRefusedWorkerEnvelope(envelope);
        }
        throw new Error();
      }
      return envelope;
    } catch {
      throw workerError(reason);
    }
  }

  function requestWorkerMetadata(relativePath, reason, options) {
    return request(`${workersUrl}${relativePath}`, reason, { ...options, allowNullErrors: true });
  }

  async function currentDeployment(versionId, expectedDeploymentId) {
    const { result, result_info: info } = await request(`${scriptUrl}/deployments`, "WORKER_UNCONFIRMED");
    const deployments = result?.deployments;
    if (!Array.isArray(deployments) || deployments.length === 0 || deployments.length > collectionLimit ||
        (info !== undefined && (!isRecord(info) || info.page !== 1 ||
          (info.count !== undefined && info.count !== deployments.length)))) throw workerError("WORKER_UNCONFIRMED");

    // Cloudflare lists the deployment actively serving traffic first.
    const [active] = deployments;
    if (!isWorkerUuid(active?.id) || (expectedDeploymentId !== undefined && active.id !== expectedDeploymentId) ||
        active.strategy !== "percentage" || typeof active.created_on !== "string" || !Number.isFinite(Date.parse(active.created_on)) ||
        !isDeepStrictEqual(active.versions, [{ percentage: 100, version_id: versionId }])) {
      throw workerError("WORKER_UNCONFIRMED");
    }
    return active.id;
  }

  async function readWorker({ workerId, versionId, expectedDeploymentId, phase }) {
    if (!isResourceId(workerId) || !isWorkerUuid(versionId) ||
        (expectedDeploymentId !== undefined && !isWorkerUuid(expectedDeploymentId))) throw workerError("WORKER_UNCONFIRMED");

    const bindings = phase === "inert" ? [] : activeBindings;
    const deploymentId = await currentDeployment(versionId, expectedDeploymentId);
    const [subdomain, settings, secrets, schedules] = await Promise.all([
      request(`${scriptUrl}/subdomain`, "WORKER_UNCONFIRMED"),
      request(`${scriptUrl}/settings`, "WORKER_UNCONFIRMED"),
      request(`${scriptUrl}/secrets`, "WORKER_UNCONFIRMED", { completeList: true }),
      request(`${scriptUrl}/schedules`, "WORKER_UNCONFIRMED", { completeList: true }),
    ]);

    const tailConsumers = settings.result?.tail_consumers;
    if (!isDeepStrictEqual(subdomain.result, { enabled: false, previews_enabled: false }) ||
        !isRecord(settings.result) ||
        (tailConsumers !== undefined && !isDeepStrictEqual(tailConsumers, [])) ||
        !isDeepStrictEqual(secrets.result, []) || !isCompleteCollection(secrets.result, secrets.result_info) ||
        !isDeepStrictEqual(schedules.result, { schedules: [] }) ||
        !isCompleteCollection(schedules.result.schedules, schedules.result_info)) throw workerError("WORKER_UNCONFIRMED");

    if (phase === "inert" && settings.result.bindings === undefined) {
      const { result: version } = await requestWorkerMetadata(`/${workerId}/versions/${versionId}`, "WORKER_UNCONFIRMED");
      const versionBindings = version?.bindings;
      const versionEnvironment = version?.env;
      const emptyBindings = isDeepStrictEqual(versionBindings, []);
      const emptyEnvironment = isDeepStrictEqual(versionEnvironment, {});
      // The version endpoint documents env as a mirror of the full bindings list.
      if (version?.id !== versionId || (versionBindings !== undefined && !emptyBindings) ||
          (versionEnvironment !== undefined && !emptyEnvironment)) throw workerError("WORKER_UNCONFIRMED");
      if (!emptyBindings && !emptyEnvironment) {
        if (publishedContinuation !== true) throw workerError("WORKER_UNCONFIRMED");
        // The script-version endpoint can expose the full list when Beta omits both locations.
        const { result } = await request(`${scriptUrl}/versions/${versionId}`, "WORKER_UNCONFIRMED");
        if (result?.id !== versionId || !isDeepStrictEqual(result.resources?.bindings, [])) {
          throw workerError("WORKER_UNCONFIRMED");
        }
      }
    } else if (!hasExactBindings(settings.result.bindings, bindings)) {
      throw workerError("WORKER_UNCONFIRMED");
    }

    const { result: metadata } = await requestWorkerMetadata(`/${workerId}`, "WORKER_UNCONFIRMED");
    if (!hasClosedWorkerMetadata(metadata, workerId) ||
        typeof metadata.deployed_on !== "string" || !Number.isFinite(Date.parse(metadata.deployed_on))) {
      throw workerError("WORKER_UNCONFIRMED");
    }

    const incomingQueues = metadata.references.queues;
    const consumerId = phase === "active" ? incomingQueues[0]?.queue_consumer_id : undefined;
    if (phase === "active" && !isResourceId(consumerId)) throw workerError("WORKER_UNCONFIRMED");
    const expectedIncoming = consumerId === undefined ? [] : [{
      queue_consumer_id: consumerId, queue_id: primaryQueueId, queue_name: primaryQueue,
    }];
    if (!isDeepStrictEqual(incomingQueues, expectedIncoming)) throw workerError("WORKER_UNCONFIRMED");

    await currentDeployment(versionId, deploymentId);
    return {
      workerName, workerId, versionId, deploymentId, workersDevEnabled: false, previewsEnabled: false,
      secretCount: 0, scheduleCount: 0, tailConsumerCount: 0, bindingCount: bindings.length,
      incomingReferenceCount: incomingQueues.length,
      ...(consumerId === undefined ? {} : { consumerId }),
    };
  }

  const readActiveWorker = (workerId, versionId, expectedDeploymentId) =>
    readWorker({ workerId, versionId, expectedDeploymentId, phase: "active" });

  async function requireCurrentTailWorker(identity, reason) {
    try {
      const worker = await readActiveWorker(identity.workerId, identity.versionId, identity.deploymentId);
      if (worker.consumerId !== identity.consumerId) throw new Error();
      return worker;
    } catch {
      throw workerError(reason);
    }
  }

  async function requireAbsentWorker(observation) {
    // The Workers inventory includes metadata-only Workers, which need not have an uploaded script.
    const { result, result_info: info, errors } = await requestWorkerMetadata(
      `?page=1&per_page=${collectionLimit}`, "ABSENCE_UNCONFIRMED", { completeList: true, observation },
    );
    if (observation) {
      observation.outcome = "collection-refused";
      observation.fields = describeWorkerInventory(result, info);
    }
    if (info === undefined || !isCompleteCollection(result, info, { allowOmittedTotalPages: true }) || !Number.isSafeInteger(info.per_page) ||
        info.per_page > collectionLimit || result.length >= info.per_page) throw workerError("ABSENCE_UNCONFIRMED");

    const names = new Set();
    const ids = new Set();
    for (const worker of result) {
      const { id, name } = worker ?? {};
      if (!isInventoryWorkerName(name) || name === workerName || names.has(name) ||
          !isResourceId(id) || ids.has(id)) throw workerError("ABSENCE_UNCONFIRMED");
      names.add(name);
      ids.add(id);
    }
    if (observation && errors === null) observation.envelope = { errors: "null" };
    return { workerName, absent: true };
  }

  return {
    requireAbsentWorker: () => requireAbsentWorker(),

    async inspectAbsentWorker() {
      const observation = { schemaVersion: 1, matchesAbsentWorker: false, outcome: "not-attempted" };
      try {
        await requireAbsentWorker(observation);
        observation.matchesAbsentWorker = true;
        observation.outcome = "received";
      } catch (error) {
        if (error?.code !== "QUEUE_STAGING_WORKER_ABSENCE_UNCONFIRMED") throw error;
      }
      return observation;
    },

    async createClosedWorker() {
      if (bootstrapAttempted) throw workerError("BOOTSTRAP_ALREADY_ATTEMPTED");
      bootstrapAttempted = true;
      await requireAbsentWorker();

      const { result } = await requestWorkerMetadata("", "BOOTSTRAP_UNCONFIRMED", {
        method: "POST",
        body: { name: workerName, subdomain: { enabled: false, previews_enabled: false } },
      });
      if (!isClosedEmptyMetadata(result, result?.id)) throw workerError("BOOTSTRAP_UNCONFIRMED");
      return { workerId: result.id };
    },

    async requireClosedEmptyWorker(workerId) {
      if (!isResourceId(workerId)) throw workerError("BOOTSTRAP_UNCONFIRMED");

      const { result } = await requestWorkerMetadata(`/${workerId}`, "BOOTSTRAP_UNCONFIRMED");
      if (!isClosedEmptyMetadata(result, workerId)) throw workerError("BOOTSTRAP_UNCONFIRMED");
      return {
        workerName, workerId, deployed: false, workersDevEnabled: false, previewsEnabled: false,
        incomingReferenceCount: 0, tailConsumerCount: 0,
      };
    },

    readActiveWorker,

    async readDetachedWorker(activeWorker) {
      if (!isActiveWorkerIdentity(activeWorker)) throw workerError("WORKER_UNCONFIRMED");
      const { workerId, versionId, deploymentId: expectedDeploymentId } = activeWorker;
      return readWorker({ workerId, versionId, expectedDeploymentId, phase: "detached" });
    },

    async readInertWorker(versionId, priorActiveWorker) {
      if (!isActiveWorkerIdentity(priorActiveWorker) || versionId === priorActiveWorker.versionId) throw workerError("WORKER_UNCONFIRMED");
      const worker = await readWorker({ workerId: priorActiveWorker.workerId, versionId, phase: "inert" });
      if (worker.deploymentId === priorActiveWorker.deploymentId) throw workerError("WORKER_UNCONFIRMED");
      return worker;
    },

    async startTail(identity, beforeCreate) {
      if (tailStartAttempted) throw workerError("TAIL_START_ALREADY_ATTEMPTED");
      if (!isActiveWorkerIdentity(identity)) throw workerError("TAIL_START_REFUSED");
      tailStartAttempted = true;

      const confirmedWorker = await requireCurrentTailWorker(identity, "TAIL_START_REFUSED");
      if (beforeCreate) await beforeCreate();
      const { result } = await request(tailsUrl, "TAIL_START_UNCONFIRMED", { method: "POST", body: { filters: [] } });
      try {
        const expiresAt = tailExpiration(result);
        if (!Number.isFinite(expiresAt)) throw new Error();
        // Retain the provider-confirmed session for guarded cleanup if the clock fails.
        knownTail = { id: result.id, worker: confirmedWorker };
        const observedAt = now();
        if (!Number.isSafeInteger(observedAt) || expiresAt <= observedAt) throw new Error();
        return { id: result.id, url: result.url, expires_at: result.expires_at };
      } catch {
        throw workerError("TAIL_START_UNCONFIRMED");
      }
    },

    async closeTail(id = knownTail?.id) {
      if (tailCloseAttempted) throw workerError("TAIL_CLOSE_ALREADY_ATTEMPTED");
      if (!knownTail || id !== knownTail.id) throw workerError("TAIL_CLOSE_REFUSED");
      tailCloseAttempted = true;

      await requireCurrentTailWorker(knownTail.worker, "TAIL_CLOSE_REFUSED");
      const { result: deleted } = await request(`${tailsUrl}/${knownTail.id}`, "TAIL_CLOSE_UNCONFIRMED", { method: "DELETE" });
      if (deleted !== undefined && deleted !== null) throw workerError("TAIL_CLOSE_UNCONFIRMED");

      // The exact provider DELETE acknowledgement pairs with socket closure in the caller.
      return { tailClosed: true };
    },
  };
}
