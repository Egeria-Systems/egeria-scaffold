import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, openSync, readFileSync, closeSync, fstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { readBoundedJson, requestQueueControlOnce } from "./background-job-delivery-staging-provider.mjs";
import { readObservabilityDeployVersion } from "./observability-staging-worker.mjs";

const projectName = "acme-app-persistence-jobs-email";
const workerName = `${projectName}-staging`;
const databaseName = `${projectName}-application-staging`;
const primaryQueueName = `${projectName}-jobs-staging`;
const deadLetterQueueName = `${primaryQueueName}-dead`;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
const hashPattern = /^[a-f0-9]{64}$/u;
const runPattern = /^[1-9][0-9]{0,19}$/u;
const resourcePattern = /^[a-f0-9]{32}$/u;
const githubLogin = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu;
const utcSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const accountSubdomainPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const ingressWrites = new Set(["close-inert", "enable-ingress", "close-ingress"]);
const writesByMode = new Map([
  ["baseline", ["metadata", "publish-baseline"]],
  ["exercise", ["close-inert", "deploy", "enable-ingress", "close-ingress", "detach", "park"]],
  ["recover", ["close-ingress", "detach", "park"]],
  ["reconcile", ["restore-inert"]],
]);
const workerRules = [{ type: "Text", globs: ["**/.open-next/assets/BUILD_ID"], fallthrough: false }];
const scriptPath = `/workers/scripts/${workerName}`;
const workerPath = "/workers/workers";
const repositoryName = "Egeria-Systems/egeria-scaffold";
const workflowPath = ".github/workflows/deployment-cloudflare-certification.yml";
const environmentName = "deployment-certification-staging";
const stagingJobTimeoutMs = 60 * 60_000; // The staging job's timeout-minutes.
const containmentReserveMs = 15 * 60_000;
const workflowRunsPerPage = 10;
const maximumWorkflowRuns = 100;
const nativeDeployment = Object.freeze({ wranglerVersion: "4.148.0", invocations: 1, versionUploadAttempts: 3,
  assetUploadAttemptsPerUnit: 10, timeoutSeconds: 180 });
const stagingObservability = { enabled: true, head_sampling_rate: 1, logs: { invocation_logs: false } };
const nativeServiceTags = ["cf:environment=staging", `cf:service=${workerName}`];
const repository = fileURLToPath(new URL("../", import.meta.url));
const fixtureLock = resolve(repository, "fixtures/generated/app-persistence-jobs-email-recovery-composition-0.3.0-next-16.4.5/pnpm-lock.yaml");
const disabledUrls = { enabled: false, previews_enabled: false };
const providerResponseUnconfirmed = "DEPLOYMENT_STAGING_PROVIDER_RESPONSE_UNCONFIRMED";
const inertModule = {
  name: "worker.mjs",
  content_type: "application/javascript+module",
  content_base64: Buffer.from('export default { fetch: () => new Response(null, { status: 404 }) };\n').toString("base64"),
};
const stageConfiguration = {
  name: workerName,
  assets: { directory: ".open-next/assets", binding: "ASSETS" },
  version_metadata: { binding: "CF_VERSION_METADATA" },
  vars: {
    APPLICATION_DATABASE_ENVIRONMENT: "staging",
    JOB_ENVIRONMENT: "staging",
    JOB_QUEUE_NAME: primaryQueueName,
    JOB_DEAD_LETTER_QUEUE_NAME: deadLetterQueueName,
    APPLICATION_ENVIRONMENT: "staging",
  },
  d1_databases: [{
    binding: "APP_DB",
    database_name: databaseName,
    database_id: "application-database-staging-unconfigured",
    migrations_dir: "./migrations",
    migrations_table: "d1_migrations",
  }],
  queues: {
    producers: [
      { binding: "JOB_QUEUE", queue: primaryQueueName },
      { binding: "JOB_DEAD_LETTER_QUEUE", queue: deadLetterQueueName },
    ],
    consumers: [{
      queue: primaryQueueName,
      max_batch_size: 10,
      max_batch_timeout: 5,
      max_retries: 3,
      retry_delay: 5,
      dead_letter_queue: deadLetterQueueName,
    }],
  },
  workers_dev: false,
  preview_urls: false,
};

function requireStaging(condition, code) {
  if (!condition) throw new Error(`DEPLOYMENT_STAGING_${code}`);
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function orderJsonFields(value) {
  if (Array.isArray(value)) return value.map(orderJsonFields);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, orderJsonFields(value[key])]));
}

export function workerSettings({ observability, tags }) {
  const sortedTags = Array.isArray(tags) ? tags.toSorted() : undefined;
  const destinations = [observability?.logs?.destinations, observability?.traces?.destinations,
    observability?.previews?.logs?.destinations, observability?.previews?.traces?.destinations];
  return {
    observabilitySha256: fingerprint(orderJsonFields(observability ?? null)),
    approvedObservability: observability?.enabled === true && observability.head_sampling_rate === 1 &&
      observability.logs?.invocation_logs === false && destinations.every(destination =>
        destination === undefined || isDeepStrictEqual(destination, [])),
    tags: isDeepStrictEqual(sortedTags, []) ? "none" : isDeepStrictEqual(sortedTags, nativeServiceTags) ? "native-staging" : "unknown",
  };
}

export function requireRetainedSettings(baseline, current) {
  requireStaging(baseline?.approvedObservability === true && baseline.tags === "none" &&
    hashPattern.test(baseline.observabilitySha256 ?? "") && current?.approvedObservability === true &&
    current.observabilitySha256 === baseline.observabilitySha256 &&
    ["none", "native-staging"].includes(current.tags), "SETTINGS_UNCONFIRMED");
}

function stagingHostname(origin) {
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    requireStaging(false, "AUTHORITY_INVALID");
  }
  const { hostname } = parsed;
  const [worker, accountSubdomain, suffix, tld, extra] = hostname.split(".");
  requireStaging(parsed.protocol === "https:" && parsed.origin === origin && parsed.port === "" &&
    worker === workerName && accountSubdomainPattern.test(accountSubdomain ?? "") && suffix === "workers" &&
    tld === "dev" && extra === undefined, "AUTHORITY_INVALID");
  return hostname;
}

export function stagingAuthorityFingerprint(input) {
  const { accountId, databaseId, primaryQueueId, deadLetterQueueId, origin,
    windowStart, windowEnd, freshResourcesSha256, revision, dispatcher, reviewer, nativeDeploymentReviewed } = input;
  const identifiers = [accountId, primaryQueueId, deadLetterQueueId];
  requireStaging(identifiers.every(id => resourcePattern.test(id ?? "")) &&
    new Set(identifiers).size === identifiers.length && uuid.test(databaseId ?? "") &&
    revisionPattern.test(revision ?? "") && hashPattern.test(freshResourcesSha256 ?? "") &&
    githubLogin.test(dispatcher ?? "") && githubLogin.test(reviewer ?? "") && nativeDeploymentReviewed === true &&
    utcSecond.test(windowStart ?? "") && utcSecond.test(windowEnd ?? "") &&
    Date.parse(windowStart) < Date.parse(windowEnd), "AUTHORITY_INVALID");
  stagingHostname(origin);
  return fingerprint([2, revision, workerName, accountId, origin, databaseId,
    primaryQueueId, deadLetterQueueId, windowStart, windowEnd, freshResourcesSha256,
    dispatcher.toLowerCase(), reviewer.toLowerCase(), nativeDeployment]);
}

export function bindStagingAuthority(input, expectedFingerprint, now = Date.now()) {
  requireStaging(stagingAuthorityFingerprint(input) === expectedFingerprint &&
    now >= Date.parse(input.windowStart) && now < Date.parse(input.windowEnd), "AUTHORITY_INVALID");
  return input;
}

export function parseStagingReconciliationScope(raw) {
  let scope;
  try {
    requireStaging(typeof raw === "string" && raw.length <= 2048, "AUTHORITY_INVALID");
    scope = JSON.parse(raw);
  } catch {
    requireStaging(false, "AUTHORITY_INVALID");
  }
  const { originalRevision, originalApproval, originalWindowStart, originalWindowEnd,
    parkedDeploymentSha256, closeIngressSha256, detachSha256, parkIntentSha256 } = scope ?? {};
  requireStaging(scope !== null && typeof scope === "object" && Object.keys(scope).length === 8 &&
    [originalRevision, originalWindowStart, originalWindowEnd].every(value => typeof value === "string") &&
    revisionPattern.test(originalRevision ?? "") && utcSecond.test(originalWindowStart ?? "") &&
    utcSecond.test(originalWindowEnd ?? "") && Date.parse(originalWindowStart) < Date.parse(originalWindowEnd) &&
    [originalApproval, parkedDeploymentSha256, closeIngressSha256, detachSha256, parkIntentSha256]
      .every(value => typeof value === "string" && hashPattern.test(value)), "AUTHORITY_INVALID");
  return scope;
}

function originalStagingAuthority(authority, scope) {
  return { ...authority, revision: scope.originalRevision, windowStart: scope.originalWindowStart, windowEnd: scope.originalWindowEnd };
}

export function stagingReconciliationFingerprint(authority, scope, predecessor) {
  requireStaging(authority.revision !== scope.originalRevision &&
    stagingAuthorityFingerprint(originalStagingAuthority(authority, scope)) === scope.originalApproval, "AUTHORITY_INVALID");
  return fingerprint(["restore-inert", stagingAuthorityFingerprint(authority), orderJsonFields(scope), predecessor]);
}

export function createStagingAttempt({ mode, revision, approval, runId }, operation, priorState) {
  requireStaging(writesByMode.get(mode)?.includes(operation), "OPERATION_INVALID");
  requireStaging(revisionPattern.test(revision ?? "") && hashPattern.test(approval ?? "") &&
    runPattern.test(runId ?? "") && priorState !== undefined, "ATTEMPT_INVALID");
  return { schemaVersion: 1, mode, revision, approval, runId, operation, priorStateSha256: fingerprint(priorState),
    ...(priorState.build === undefined ? {} : { deploymentInputs: priorState.build }),
  };
}

export async function performStagingWrite({ run, operation, attempt, requirePublished, readPriorState, write, confirm }) {
  requireStaging(attempt?.schemaVersion === 1 && attempt.mode === run.mode &&
    attempt.revision === run.revision && attempt.approval === run.approval &&
    attempt.runId === run.runId && attempt.operation === operation &&
    hashPattern.test(attempt.priorStateSha256 ?? ""), "ATTEMPT_INVALID");
  await requirePublished(attempt);
  const currentAttempt = createStagingAttempt(run, operation, await readPriorState());
  requireStaging(isDeepStrictEqual(currentAttempt, attempt), "STATE_CHANGED");
  try {
    await write();
  } catch (error) {
    if (error?.message !== providerResponseUnconfirmed || (run.mode !== "baseline" && !ingressWrites.has(operation))) throw error;
  }
  return confirm();
}

export function readBaselineResponseId(operation, result) {
  requireStaging(writesByMode.get("baseline").includes(operation), "OPERATION_INVALID");
  const metadata = operation === "metadata";
  if (metadata && typeof result?.name === "string" && result.name.length > 0) {
    requireStaging(result.name === workerName, "WORKER_IDENTITY_UNCONFIRMED");
  }
  const pattern = metadata ? resourcePattern : uuid;
  return typeof result?.id === "string" && pattern.test(result.id) ? result.id : undefined;
}

export function projectStagingConfiguration(template, webRoot, databaseId) {
  requireStaging(typeof webRoot === "string" && isAbsolute(webRoot) && uuid.test(databaseId ?? "") &&
    template?.main === "worker.mjs" &&
    /^\d{4}-\d{2}-\d{2}$/u.test(template.compatibility_date ?? "") &&
    isDeepStrictEqual(template.compatibility_flags, ["nodejs_compat", "enable_request_signal"]) &&
    isDeepStrictEqual(template.rules, workerRules) &&
    isDeepStrictEqual(template.env?.staging, stageConfiguration), "CONFIGURATION_INVALID");
  const staging = structuredClone(stageConfiguration);
  staging.assets.directory = resolve(webRoot, staging.assets.directory);
  staging.d1_databases[0].database_id = databaseId;
  staging.d1_databases[0].migrations_dir = resolve(webRoot, "migrations");
  return {
    name: workerName,
    main: resolve(webRoot, "worker.mjs"),
    compatibility_date: template.compatibility_date,
    compatibility_flags: [...template.compatibility_flags],
    rules: structuredClone(workerRules),
    observability: structuredClone(stagingObservability),
    env: { staging },
  };
}

export function decideStagingRecovery({ baselineVersion, candidateVersion }, { activeVersion, consumer }) {
  requireStaging(uuid.test(baselineVersion ?? "") && uuid.test(activeVersion ?? "") &&
    (activeVersion === baselineVersion || (activeVersion === candidateVersion && uuid.test(candidateVersion))) &&
    (consumer === "absent" || consumer === "verified-run-consumer"), "RECOVERY_UNCONFIRMED");
  const operations = [];
  if (consumer === "verified-run-consumer") operations.push("detach");
  if (activeVersion !== baselineVersion) operations.push("park");
  return operations;
}

export function deploymentAttemptTag(attempt) {
  return `deployment-exercise-${fingerprint(attempt)}`;
}

export function findAuthorizedCandidate(attempt, confirmation, observed) {
  if (observed.tag !== deploymentAttemptTag(attempt)) return undefined;
  if (confirmation !== undefined && (confirmation.version !== sha256(observed.versionId) ||
      confirmation.deployment !== sha256(observed.deploymentId))) return undefined;
  return observed.versionId;
}

export function requireOriginalConsumer(queues, confirmation) {
  if (queues.primaryConsumerId === null) return "absent";
  requireStaging(resourcePattern.test(queues.primaryConsumerId ?? "") &&
    (confirmation === undefined || confirmation.consumer === sha256(queues.primaryConsumerId)), "RECOVERY_UNCONFIRMED");
  return "verified-run-consumer";
}

export function requireClosureDeployment(baseline, deploymentId, parkConfirmations) {
  const deployed = sha256(deploymentId);
  if (deployed === baseline.deployment) return "original-baseline";
  requireStaging(parkConfirmations.some(receipt => receipt.worker === baseline.worker &&
    receipt.version === baseline.version && receipt.deployment === deployed), "CLOSURE_UNCONFIRMED");
  return "verified-park";
}

export function summarizeStagingEffects(mode, intended, started, confirmed) {
  const operations = writesByMode.get(mode);
  const projected = Object.fromEntries(operations.map(operation => [operation, 1]));
  const observed = Object.fromEntries(operations.map(operation => [operation,
    confirmed.has(operation) ? "confirmed" : started.has(operation) ? "uncertain" :
      intended.has(operation) ? "refused-before-write" : "skipped",
  ]));
  const statuses = Object.values(observed);
  const count = status => statuses.filter(observation => observation === status).length;
  return { projected, observed, counts: { intended: intended.size, started: started.size,
    confirmed: count("confirmed"), uncertain: count("uncertain"), skipped: count("skipped"),
    refusedBeforeWrite: count("refused-before-write") } };
}

function requireQueueConsumer(consumer, queueId, expectedId, embedded) {
  const delivery = consumer?.settings;
  requireStaging(resourcePattern.test(consumer?.consumer_id ?? "") && consumer.consumer_id === expectedId &&
    consumer.type === "worker" && (consumer.script ?? consumer.script_name) === workerName &&
    (consumer.script === undefined || consumer.script === workerName) &&
    (consumer.script_name === undefined || consumer.script_name === workerName) &&
    (consumer.queue_id === queueId || (embedded && consumer.queue_id === undefined)) &&
    (consumer.queue_name === primaryQueueName || (embedded && consumer.queue_name === undefined)) &&
    consumer.dead_letter_queue === deadLetterQueueName && delivery?.batch_size === 10 &&
    delivery.max_wait_time_ms === 5000 && delivery.max_retries === 3 && delivery.retry_delay === 5 &&
    (delivery.max_concurrency === undefined || delivery.max_concurrency === null), "QUEUE_UNCONFIRMED");
}

function inspectQueue(queue, id, name, primary) {
  const producers = queue?.producers ?? [];
  const consumers = queue?.consumers ?? [];
  const settings = queue?.settings;
  requireStaging(queue?.queue_id === id && queue.queue_name === name &&
    Array.isArray(producers) && Array.isArray(consumers) &&
    queue.producers_total_count === producers.length && queue.consumers_total_count === consumers.length &&
    producers.length <= 1 && consumers.length <= (primary ? 1 : 0) &&
    producers.every(producer => producer?.type === "worker" && producer.script === workerName) &&
    settings?.message_retention_period === 86_400 && settings.delivery_delay === 0 &&
    (settings.delivery_paused === undefined || typeof settings.delivery_paused === "boolean"), "QUEUE_UNCONFIRMED");
  const [consumer] = consumers;
  if (consumers.length !== 0) requireQueueConsumer(consumer, id, consumer?.consumer_id, true);
  return { producer: producers.length === 1, consumerId: consumer?.consumer_id ?? null };
}

export function inspectStagingQueues({ primaryQueueId, deadLetterQueueId }, primary, deadLetter) {
  requireStaging(resourcePattern.test(primaryQueueId ?? "") && resourcePattern.test(deadLetterQueueId ?? "") &&
    primaryQueueId !== deadLetterQueueId, "QUEUE_UNCONFIRMED");
  const primaryLane = inspectQueue(primary, primaryQueueId, primaryQueueName, true);
  const deadLetterLane = inspectQueue(deadLetter, deadLetterQueueId, deadLetterQueueName, false);
  return {
    primaryProducer: primaryLane.producer,
    deadLetterProducer: deadLetterLane.producer,
    primaryConsumerId: primaryLane.consumerId,
  };
}

export function requireCandidateBindings(bindings, databaseId) {
  const wanted = [
    { type: "assets", name: "ASSETS" },
    { type: "version_metadata", name: "CF_VERSION_METADATA" },
    { type: "d1", name: "APP_DB", database_id: databaseId },
    { type: "queue", name: "JOB_QUEUE", queue_name: primaryQueueName },
    { type: "queue", name: "JOB_DEAD_LETTER_QUEUE", queue_name: deadLetterQueueName },
    ...Object.entries(stageConfiguration.vars).map(([name, text]) => ({ type: "plain_text", name, text })),
  ];
  requireStaging(Array.isArray(bindings) && bindings.length === wanted.length &&
    wanted.every(expected => bindings.some(binding => {
      if (expected.name === "APP_DB") {
        return binding?.type === "d1" && binding.name === "APP_DB" &&
          (binding.database_id ?? binding.id) === databaseId &&
          (binding.id === undefined || binding.id === databaseId);
      }
      return isDeepStrictEqual(binding, expected);
    })), "BINDINGS_UNCONFIRMED");
}

function completeCollection(items, info) {
  return Array.isArray(items) && items.length < 100 && (info === undefined ||
    (info?.page === 1 && info.count === items.length &&
      (info.total_count === undefined || info.total_count === items.length) &&
      (info.total_pages === undefined || info.total_pages === 1 || (items.length === 0 && info.total_pages === 0))));
}

export function stageCloudflare(authority, { readToken, writeToken, request = fetch, requestWrite = requestQueueControlOnce }) {
  const cloudflare = "https://api.cloudflare.com/client/v4";
  const account = `/accounts/${authority.accountId}`;
  const hostname = stagingHostname(authority.origin);
  const queues = "/queues/";
  const d1 = `/d1/database/${authority.databaseId}`;
  const versionTag = `deployment-certification-${stagingAuthorityFingerprint(authority)}`;
  const queuePaths = [`${queues}${authority.primaryQueueId}`, `${queues}${authority.deadLetterQueueId}`];

  async function call(path, { method = "GET", body, write = false, zoned = false, collection = false, exactConsumer = false } = {}) {
    requireStaging(typeof (write ? writeToken : readToken) === "string" &&
      /^[!-~]{16,512}$/u.test(write ? writeToken : readToken), "CREDENTIAL_INVALID");
    const url = `${cloudflare}${zoned ? "" : account}${path}`;
    const signal = AbortSignal.timeout(15_000);
    const headers = { Authorization: `Bearer ${write ? writeToken : readToken}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const response = await (write ? requestWrite : request)(url, { method, redirect: "error", headers, signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if ((collection || exactConsumer) && response.headers.has("link")) {
        await response.body?.cancel();
        requireStaging(false, "PROVIDER_PAGINATION_UNCONFIRMED");
      }
      const envelope = await readBoundedJson(response, url, signal);
      requireStaging(envelope?.success === true && (envelope.errors === undefined ||
        isDeepStrictEqual(envelope.errors, []) ||
        (envelope.errors === null && (exactConsumer || path.startsWith(workerPath) ||
          path.startsWith("/workers/domains?") || path === "/workers/subdomain" || zoned))) &&
        (!exactConsumer || envelope.result_info === undefined),
      "PROVIDER_RESPONSE_UNCONFIRMED");
      return envelope;
    } catch {
      throw new Error(providerResponseUnconfirmed);
    }
  }

  async function readList(path, options) {
    const { result, result_info: info } = await call(path, { ...options, collection: true });
    requireStaging(completeCollection(result, info), "PROVIDER_PAGINATION_UNCONFIRMED");
    return result;
  }

  async function verifyAccountIngress() {
    const [zones, subdomain, domains] = await Promise.all([
      readList(`/zones?account.id=${authority.accountId}&page=1&per_page=20`, { zoned: true }),
      call("/workers/subdomain"),
      readList(`/workers/domains?service=${workerName}`),
    ]);
    const label = subdomain.result?.subdomain;
    requireStaging(zones.length === 0 && domains.length === 0 && accountSubdomainPattern.test(label ?? "") &&
      hostname === `${workerName}.${label}.workers.dev`, "INGRESS_UNCONFIRMED");
  }

  function workerIngress(result, workerId) {
    const route = result?.subdomain;
    requireStaging(result?.id === workerId && result.name === workerName && route?.url === authority.origin &&
      typeof route.enabled === "boolean" && typeof route.previews_enabled === "boolean", "INGRESS_UNCONFIRMED");
    return { workerId, enabled: route.enabled, previewsEnabled: route.previews_enabled };
  }

  async function observeIngress(workerId) {
    requireStaging(resourcePattern.test(workerId ?? ""), "INGRESS_UNCONFIRMED");
    await verifyAccountIngress();
    const { result } = await call(`${workerPath}/${workerId}`);
    return workerIngress(result, workerId);
  }

  async function findWorker() {
    const workers = await readList(`${workerPath}?page=1&per_page=100`);
    const named = workers.filter(item => item?.name === workerName);
    requireStaging(named.length <= 1 && (named.length === 0 || resourcePattern.test(named[0].id ?? "")),
      "WORKER_IDENTITY_UNCONFIRMED");
    return named[0]?.id ?? null;
  }

  async function requireNoApplicationData() {
    const { result: database } = await call(d1);
    requireStaging(database?.uuid === authority.databaseId && database.name === databaseName, "DATABASE_IDENTITY_UNCONFIRMED");
    const { result } = await call(`${d1}/query`, {
      method: "POST",
      body: { sql: "SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND name <> '_cf_KV' ORDER BY name" },
    });
    requireStaging(Array.isArray(result) && result.length === 1 && result[0]?.success === true &&
      isDeepStrictEqual(result[0].results, []), "DATABASE_NOT_EMPTY");
  }

  async function readQueues() {
    const [primary, terminal] = await Promise.all(queuePaths.map(path => call(path)));
    const topology = inspectStagingQueues(authority, primary.result, terminal.result);
    await Promise.all(queuePaths.map(async path => {
      const { result } = await call(`${path}/messages/peek`, { method: "POST", body: { batch_size: 1 } });
      requireStaging(isDeepStrictEqual(result, { messages: [] }), "QUEUE_NOT_EMPTY");
    }));
    if (topology.primaryConsumerId !== null) {
      const { result } = await call(`${queuePaths[0]}/consumers/${topology.primaryConsumerId}`, { exactConsumer: true });
      requireQueueConsumer(result, authority.primaryQueueId, topology.primaryConsumerId, false);
    }
    return topology;
  }

  async function verifyMetadata(workerId, deployed, routeEnabled) {
    const { result } = await call(`${workerPath}/${workerId}`);
    const route = workerIngress(result, workerId);
    const references = result?.references;
    requireStaging(route.enabled === routeEnabled && !route.previewsEnabled &&
      result.logpush === false && (deployed ? Number.isFinite(Date.parse(result.deployed_on)) : result.deployed_on === null) &&
      isDeepStrictEqual(result.tail_consumers, []) && isDeepStrictEqual(references?.workers, []) &&
      isDeepStrictEqual(references.dispatch_namespace_outbounds, []) &&
      isDeepStrictEqual(references.durable_objects, []), "WORKER_METADATA_UNCONFIRMED");
    return workerSettings(result);
  }

  async function activeVersion() {
    const { result, result_info: info } = await call(`${scriptPath}/deployments?page=1&per_page=100`, { collection: true });
    const deployments = result?.deployments;
    const [active] = completeCollection(deployments, info) ? deployments : [];
    const versionId = active?.versions?.[0]?.version_id;
    requireStaging(uuid.test(active?.id ?? "") && uuid.test(versionId ?? "") && active.strategy === "percentage" &&
      isDeepStrictEqual(active.versions, [{ version_id: versionId, percentage: 100 }]) &&
      deployments.every((deployment, index) => Number.isFinite(Date.parse(deployment.created_on)) &&
        (index === 0 || Date.parse(deployment.created_on) < Date.parse(deployments[index - 1].created_on))),
    "DEPLOYMENT_UNCONFIRMED");
    return { deploymentId: active.id, versionId };
  }

  async function requireClosedRollout({ workerId, deploymentId, versionId }) {
    const [ingress, active] = await Promise.all([observeIngress(workerId), activeVersion()]);
    requireStaging(!ingress.enabled && !ingress.previewsEnabled &&
      active.deploymentId === deploymentId && active.versionId === versionId, "INGRESS_UNCONFIRMED");
  }

  async function readScriptVersion(versionId) {
    const { result } = await call(`${scriptPath}/versions/${versionId}`);
    requireStaging(result?.id === versionId, "VERSION_UNCONFIRMED");
    return result;
  }

  async function requireInertVersion(workerId, versionId, expectedTag = versionTag) {
    const { result } = await call(`${workerPath}/${workerId}/versions/${versionId}?include=modules`);
    requireStaging(result?.id === versionId && result.annotations?.["workers/tag"] === expectedTag &&
      isDeepStrictEqual(result.modules, [inertModule]) && result.assets == null &&
      (result.env === undefined || isDeepStrictEqual(result.env, {})) &&
      (result.urls === undefined || isDeepStrictEqual(result.urls, [])) &&
      (result.cache_options === undefined || result.cache_options?.enabled === false), "BASELINE_UNCONFIRMED");
    const bindings = result.bindings === undefined ? (await readScriptVersion(versionId)).resources?.bindings : result.bindings;
    requireStaging(isDeepStrictEqual(bindings, []), "BASELINE_UNCONFIRMED");
    return expectedTag;
  }

  async function readCandidateVersion(workerId, versionId) {
    const { result } = await call(`${workerPath}/${workerId}/versions/${versionId}`);
    requireStaging(result?.id === versionId, "VERSION_UNCONFIRMED");
    const scriptVersion = result.bindings === undefined ? await readScriptVersion(versionId) : undefined;
    requireCandidateBindings(result.bindings === undefined ? scriptVersion.resources?.bindings : result.bindings,
      authority.databaseId);
    return result.annotations?.["workers/tag"] ?? scriptVersion?.annotations?.["workers/tag"] ?? null;
  }

  async function observe(baselineVersion, { routeEnabled = false, replacementInertTag } = {}) {
    await verifyAccountIngress();
    const workerId = await findWorker();
    requireStaging(workerId !== null, "WORKER_IDENTITY_UNCONFIRMED");
    const active = await activeVersion();
    const settings = await verifyMetadata(workerId, true, routeEnabled);
    const isBaseline = baselineVersion === undefined || active.versionId === baselineVersion;
    const [secrets, schedules, tag, queues] = await Promise.all([
      readList(`${scriptPath}/secrets`),
      call(`${scriptPath}/schedules`, { collection: true }),
      isBaseline || replacementInertTag !== undefined ?
        requireInertVersion(workerId, active.versionId, isBaseline ? versionTag : replacementInertTag) :
        readCandidateVersion(workerId, active.versionId),
      readQueues(),
      requireNoApplicationData(),
    ]);
    requireStaging(secrets.length === 0 && completeCollection(schedules.result?.schedules, schedules.result_info) &&
      schedules.result.schedules.length === 0,
    "WORKER_BINDINGS_UNCONFIRMED");
    requireStaging(isDeepStrictEqual(await activeVersion(), active), "DEPLOYMENT_UNCONFIRMED");
    return { workerId, ...active, queues, tag, settings };
  }

  async function verifyBeforeMetadata() {
    await verifyAccountIngress();
    requireStaging(await findWorker() === null, "WORKER_ABSENCE_UNCONFIRMED");
    const [queues] = await Promise.all([readQueues(), requireNoApplicationData()]);
    requireStaging(idleQueues(queues), "BASELINE_UNCONFIRMED");
    return { absent: true };
  }

  async function verifyBeforeBaseline() {
    await verifyAccountIngress();
    const workerId = await findWorker();
    requireStaging(workerId !== null, "WORKER_IDENTITY_UNCONFIRMED");
    const settings = await verifyMetadata(workerId, false, false);
    requireRetainedSettings(settings, settings);
    const versions = await readList(`${workerPath}/${workerId}/versions?page=1&per_page=100`);
    requireStaging(versions.length === 0, "BASELINE_UNCONFIRMED");
    return { workerId, settings };
  }

  async function recoverBaselineWorker(workerSha256) {
    const workerId = await findWorker();
    requireStaging(workerId !== null && sha256(workerId) === workerSha256, "BASELINE_UNCONFIRMED");
    return workerId;
  }

  async function recoverBaselineVersion(workerId, versionSha256) {
    const versions = await readList(`${workerPath}/${workerId}/versions?page=1&per_page=100`);
    const known = versions.filter(version => uuid.test(version?.id ?? "") && sha256(version.id) === versionSha256);
    requireStaging(known.length === 1, "BASELINE_UNCONFIRMED");
    await requireInertVersion(workerId, known[0].id);
    return known[0].id;
  }

  return {
    observe, observeIngress, requireClosedRollout, verifyBeforeMetadata, verifyBeforeBaseline,
    recoverBaselineWorker, recoverBaselineVersion,
    createWorker: () => call(workerPath, { method: "POST", write: true,
      body: { name: workerName, subdomain: disabledUrls, observability: stagingObservability } }),
    publishInert: workerId => call(`${workerPath}/${workerId}/versions?deploy=true`, {
      method: "POST", write: true,
      body: { annotations: { "workers/tag": versionTag }, compatibility_date: "2026-08-04",
        main_module: inertModule.name, modules: [inertModule], bindings: [], cache_options: { enabled: false } },
    }),
    setIngress(workerId, enabled) {
      requireStaging(resourcePattern.test(workerId ?? "") && typeof enabled === "boolean", "INGRESS_UNCONFIRMED");
      return call(`${workerPath}/${workerId}`, { method: "PATCH", write: true,
        body: { subdomain: { enabled, previews_enabled: false } },
      });
    },
    detach: consumerId => call(`${queuePaths[0]}/consumers/${consumerId}`, { method: "DELETE", write: true }),
    park: baselineVersion => call(`${scriptPath}/deployments`, {
      method: "POST", write: true, body: { strategy: "percentage", versions: [{ version_id: baselineVersion, percentage: 100 }] },
    }),
  };
}

function readFileBytes(path, maximumBytes = 8 * 1024 * 1024) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    requireStaging(info.isFile() && info.size <= maximumBytes, "EVIDENCE_INVALID");
    const bytes = readFileSync(fd);
    requireStaging(bytes.length === info.size, "EVIDENCE_INVALID");
    return bytes;
  } finally { closeSync(fd); }
}

function readJson(path) {
  return JSON.parse(readFileBytes(path).toString("utf8"));
}

function optionalReceipt(path) {
  try { return readJson(path); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}

function writeJson(path, value) {
  const bytes = `${JSON.stringify(value)}\n`;
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  return sha256(bytes);
}

function recordStagingEffects(context) {
  const { run } = context;
  const operations = writesByMode.get(run.mode);
  const recorded = (receiptName) => new Set(operations.filter(operation => optionalReceipt(context.receipt(receiptName(operation))) !== undefined));
  const intended = recorded(operation => `${operation}-attempt`);
  const started = recorded(operation => `${operation}-started`);
  const confirmed = recorded(operation => `${operation === "publish-baseline" ? "baseline" : operation}-confirmation`);
  const deployStart = optionalReceipt(context.receipt("deploy-started"));
  writeJson(context.receipt("effects"), { schemaVersion: 1, ...run,
    ...summarizeStagingEffects(run.mode, intended, started, confirmed),
    ...(run.mode === "exercise" ? { nativeDeployment, deployStart } : run.mode === "reconcile" ? { nativeDeployment } : {}) });
}

function readAuthority(env, revision) {
  const input = {
    revision,
    accountId: env.STAGING_ACCOUNT_ID,
    databaseId: env.STAGING_DATABASE_ID,
    primaryQueueId: env.STAGING_PRIMARY_QUEUE_ID,
    deadLetterQueueId: env.STAGING_DEAD_LETTER_QUEUE_ID,
    origin: env.STAGING_ORIGIN,
    windowStart: env.STAGING_WINDOW_START,
    windowEnd: env.STAGING_WINDOW_END,
    freshResourcesSha256: env.STAGING_FRESH_RESOURCES_SHA256,
    dispatcher: env.STAGING_DISPATCHER,
    reviewer: env.STAGING_REVIEWER,
    nativeDeploymentReviewed: env.STAGING_NATIVE_DEPLOYMENT_REVIEWED === "true",
  };
  if (env.STAGING_MODE !== "reconcile") return bindStagingAuthority(input, env.EXPECTED_AUTHORITY_SHA256);
  const scope = parseStagingReconciliationScope(env.RECONCILIATION_SCOPE);
  const predecessor = [env.BASELINE_RUN_ID, env.BASELINE_RECEIPT_SHA256, env.EXERCISE_RUN_ID,
    env.EXERCISE_ATTEMPT_SHA256, env.EXERCISE_CONFIRMATION_SHA256, env.EXERCISE_EFFECTS_SHA256];
  requireStaging(stagingReconciliationFingerprint(input, scope, predecessor) === env.EXPECTED_AUTHORITY_SHA256, "AUTHORITY_INVALID");
  return { ...bindStagingAuthority(input, stagingAuthorityFingerprint(input)), scope };
}

function processContext(env) {
  const run = { mode: env.STAGING_MODE, revision: env.EXPECTED_REVISION, approval: env.EXPECTED_AUTHORITY_SHA256,
    runId: env.GITHUB_RUN_ID };
  requireStaging(writesByMode.has(run.mode) && revisionPattern.test(run.revision ?? "") &&
    hashPattern.test(run.approval ?? "") && runPattern.test(run.runId ?? "") &&
    env.GITHUB_REPOSITORY === repositoryName && env.GITHUB_SHA === run.revision &&
    env.GITHUB_REF === "refs/heads/main" && env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_RUN_ATTEMPT === "1" && isAbsolute(env.RUNNER_TEMP ?? ""), "DISPATCH_INVALID");
  const directory = resolve(env.RUNNER_TEMP, "deployment-cloudflare-certification");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  requireStaging(realpathSync(directory) === directory, "PATH_INVALID");
  return {
    run, directory, web: resolve(directory, "project/apps/web"),
    receipt: name => resolve(directory, `${name}.json`),
  };
}

async function githubJson(path, token) {
  requireStaging(typeof token === "string" && /^[!-~]{16,512}$/u.test(token), "GITHUB_AUTHORITY_INVALID");
  const url = `https://api.github.com/repos/${repositoryName}/${path}`;
  const signal = AbortSignal.timeout(15_000);
  const response = await fetch(url, { redirect: "error", signal,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } });
  return readBoundedJson(response, url, signal);
}

function runTitle(mode, approval) {
  return `Cloudflare staging ${mode} ${approval}`;
}

export async function requireUniqueStagingRun(run, readPage) {
  const runs = [];
  const ids = new Set();
  let total;
  for (let page = 1; total === undefined || runs.length < total; page += 1) {
    const inventory = await readPage(page);
    total ??= inventory?.total_count;
    const entries = inventory?.workflow_runs;
    requireStaging(Number.isInteger(total) && total > 0 && total <= maximumWorkflowRuns &&
      total === inventory?.total_count && Array.isArray(entries) &&
      entries.length === Math.min(workflowRunsPerPage, total - runs.length), "DISPATCH_INVALID");
    for (const entry of entries) {
      const id = String(entry?.id);
      requireStaging(runPattern.test(id) && !ids.has(id), "DISPATCH_INVALID");
      ids.add(id);
      runs.push(entry);
    }
  }
  const matches = runs.filter(item => item.display_title === runTitle(run.mode, run.approval));
  requireStaging(matches.length === 1 && String(matches[0].id) === run.runId, "DISPATCH_INVALID");
}

export function requireForwardStagingBudget(run, windowEnd, inventory, now = Date.now()) {
  const job = inventory?.jobs?.[0];
  const started = Date.parse(job?.started_at);
  requireStaging(inventory?.total_count === 1 && Array.isArray(inventory.jobs) && inventory.jobs.length === 1 &&
    job?.name === "staging" && job.status === "in_progress" && String(job.run_id) === run.runId &&
    job.run_attempt === 1 && job.head_sha === run.revision && started <= now &&
    now + containmentReserveMs <= Math.min(Date.parse(windowEnd), started + stagingJobTimeoutMs),
  "RECOVERY_WINDOW_UNAVAILABLE");
}

export function requireStagingReview(reviews, reviewer) {
  requireStaging(Array.isArray(reviews) && reviews.length === 1 && reviews[0]?.state === "approved" &&
    reviews[0].user?.login?.toLowerCase() === reviewer.toLowerCase() &&
    reviews[0].environments?.length === 1 && reviews[0].environments[0].name === environmentName,
  "REVIEW_UNCONFIRMED");
}

async function requireGithubRun(runId, mode, context, authority, token, terminal) {
  const { run } = context;
  requireStaging(runPattern.test(runId ?? ""), "PREDECESSOR_INVALID");
  const value = await githubJson(`actions/runs/${runId}`, token);
  const dispatchedAt = Date.parse(value?.created_at);
  requireStaging(String(value?.id) === runId && [workflowPath, `${workflowPath}@main`].includes(value.path) &&
    value.head_sha === run.revision && value.display_title === runTitle(mode, run.approval) &&
    value.head_branch === "main" && value.event === "workflow_dispatch" && value.run_attempt === 1 &&
    value.actor?.login?.toLowerCase() === authority.dispatcher.toLowerCase() &&
    dispatchedAt >= Date.parse(authority.windowStart) && dispatchedAt < Date.parse(authority.windowEnd) &&
    (terminal ? value.status === "completed" : value.status === "in_progress"), "DISPATCH_INVALID");
  requireStagingReview(await githubJson(`actions/runs/${runId}/approvals`, token), authority.reviewer);
  return value;
}

function requireDispatchInputs({ run }, env) {
  const [baselineId, baselineSha, exerciseId, exerciseSha, confirmationSha, parkSha, effectsSha] = [env.BASELINE_RUN_ID,
    env.BASELINE_RECEIPT_SHA256, env.EXERCISE_RUN_ID, env.EXERCISE_ATTEMPT_SHA256, env.EXERCISE_CONFIRMATION_SHA256,
    env.EXERCISE_PARK_CONFIRMATION_SHA256, env.EXERCISE_EFFECTS_SHA256];
  if (run.mode === "baseline") requireStaging(!baselineId && !baselineSha, "DISPATCH_INVALID");
  else requireStaging(runPattern.test(baselineId ?? "") && hashPattern.test(baselineSha ?? "") &&
    BigInt(baselineId) < BigInt(run.runId), "DISPATCH_INVALID");
  if (run.mode === "recover" || run.mode === "reconcile") requireStaging(runPattern.test(exerciseId ?? "") && hashPattern.test(exerciseSha ?? "") &&
    (!confirmationSha || hashPattern.test(confirmationSha)) && (!parkSha || hashPattern.test(parkSha)) &&
    (!effectsSha || hashPattern.test(effectsSha)) && BigInt(baselineId) < BigInt(exerciseId) &&
    BigInt(exerciseId) < BigInt(run.runId), "DISPATCH_INVALID");
  else requireStaging(!exerciseId && !exerciseSha && !confirmationSha && !parkSha && !effectsSha, "DISPATCH_INVALID");
  requireStaging(run.mode === "reconcile" ? env.RECONCILIATION_SCOPE && confirmationSha && effectsSha && !parkSha :
    !env.RECONCILIATION_SCOPE, "DISPATCH_INVALID");
}

async function readRunArtifacts(runId, token) {
  const inventory = await githubJson(`actions/runs/${runId}/artifacts?per_page=20`, token);
  requireStaging(Array.isArray(inventory?.artifacts) && inventory.total_count === inventory.artifacts.length,
    "ARTIFACTS_UNCONFIRMED");
  return inventory.artifacts;
}

function requireNamedArtifact(artifacts, runId, name) {
  const matches = artifacts.filter(artifact => artifact?.name === `deployment-${runId}-${name}`);
  requireStaging(matches.length === 1 && matches[0].expired === false &&
    /^sha256:[a-f0-9]{64}$/u.test(matches[0].digest ?? ""), "ARTIFACTS_UNCONFIRMED");
}

export function requireOriginalDeployArtifacts(artifacts, runId, confirmationSha256) {
  requireNamedArtifact(artifacts, runId, "deploy-intent");
  const confirmationPublished = artifacts.some(artifact => artifact?.name === `deployment-${runId}-deploy-confirmation`);
  requireStaging(confirmationPublished === Boolean(confirmationSha256), "PREDECESSOR_INVALID");
  if (confirmationPublished) requireNamedArtifact(artifacts, runId, "deploy-confirmation");
}

export const reconciliationArtifactNames = Object.freeze([
  "deploy-intent", "deploy-confirmation", "effects", "close-ingress-confirmation", "detach-confirmation", "park-intent",
]);

export function requireReconciliationArtifacts(artifacts, runId) {
  for (const name of reconciliationArtifactNames) requireNamedArtifact(artifacts, runId, name);
  requireStaging(!artifacts.some(artifact => artifact.name === `deployment-${runId}-park-confirmation`), "PREDECESSOR_INVALID");
}

function readBoundReceipt(path, expected) {
  const bytes = readFileBytes(path, 8192);
  requireStaging(hashPattern.test(expected ?? "") && sha256(bytes) === expected, "PREDECESSOR_INVALID");
  return JSON.parse(bytes.toString("utf8"));
}

async function previousBaseline(context, env, authority, provider, { workerOnly = false } = {}) {
  const value = await requireGithubRun(env.BASELINE_RUN_ID, "baseline", context, authority, env.GH_TOKEN, true);
  requireStaging(value.conclusion === "success", "PREDECESSOR_INVALID");
  requireNamedArtifact(await readRunArtifacts(env.BASELINE_RUN_ID, env.GH_TOKEN), env.BASELINE_RUN_ID, "baseline-confirmation");
  const baseline = readBoundReceipt(context.receipt("baseline-confirmation"), env.BASELINE_RECEIPT_SHA256);
  requireStaging(baseline?.schemaVersion === 1 && baseline.revision === context.run.revision &&
    baseline.approval === context.run.approval && baseline.runId === env.BASELINE_RUN_ID &&
    baseline.operation === "publish-baseline" && hashPattern.test(baseline.worker ?? "") &&
    hashPattern.test(baseline.version ?? "") && hashPattern.test(baseline.deployment ?? ""), "PREDECESSOR_INVALID");
  requireRetainedSettings(baseline.settings, baseline.settings);
  const workerId = await provider.recoverBaselineWorker(baseline.worker);
  if (workerOnly) return { ...baseline, workerId };
  const versionId = await provider.recoverBaselineVersion(workerId, baseline.version);
  return { ...baseline, workerId, versionId };
}

async function exerciseEvidence(context, env, authority, verifyPublished = false) {
  const { run } = context;
  const exerciseRun = run.mode === "exercise" ? run.runId : env.EXERCISE_RUN_ID;
  let artifacts;
  let previousExercise;
  if (run.mode === "recover") {
    previousExercise = await requireGithubRun(exerciseRun, "exercise", context, authority, env.GH_TOKEN, true);
    artifacts = await readRunArtifacts(exerciseRun, env.GH_TOKEN);
    requireOriginalDeployArtifacts(artifacts, exerciseRun, env.EXERCISE_CONFIRMATION_SHA256);
  } else if (verifyPublished) {
    await requirePublishedAttempt(context, "deploy", env.DEPLOY_ATTEMPT_RECEIPT_SHA256, {
      GH_TOKEN: env.GH_TOKEN,
      ATTEMPT_ARTIFACT_ID: env.DEPLOY_ATTEMPT_ARTIFACT_ID,
      ATTEMPT_ARCHIVE_DIGEST: env.DEPLOY_ATTEMPT_ARCHIVE_DIGEST,
    });
  }
  const attempt = run.mode === "exercise" ? readJson(context.receipt("deploy-attempt")) :
    readBoundReceipt(context.receipt("deploy-attempt"), env.EXERCISE_ATTEMPT_SHA256);
  requireStaging(attempt?.schemaVersion === 1 && attempt.revision === run.revision && attempt.approval === run.approval &&
    attempt.runId === exerciseRun && attempt.mode === "exercise" && attempt.operation === "deploy" &&
    hashPattern.test(attempt.priorStateSha256 ?? ""), "PREDECESSOR_INVALID");
  let confirmation;
  if (run.mode === "recover" && env.EXERCISE_CONFIRMATION_SHA256) {
    confirmation = readBoundReceipt(context.receipt("deploy-confirmation"), env.EXERCISE_CONFIRMATION_SHA256);
  } else if (run.mode === "exercise") {
    confirmation = optionalReceipt(context.receipt("deploy-confirmation"));
  }
  if (confirmation !== undefined) {
    requireStaging(confirmation.schemaVersion === 1 && confirmation.revision === run.revision &&
      confirmation.approval === run.approval && confirmation.runId === exerciseRun && confirmation.operation === "deploy" &&
      hashPattern.test(confirmation.version ?? "") && hashPattern.test(confirmation.deployment ?? "") &&
      hashPattern.test(confirmation.consumer ?? "") && confirmation.intent === fingerprint(attempt), "PREDECESSOR_INVALID");
  }
  let deployStart;
  if (run.mode === "exercise") deployStart = optionalReceipt(context.receipt("deploy-started"));
  else if (env.EXERCISE_EFFECTS_SHA256) {
    requireNamedArtifact(artifacts, exerciseRun, "effects");
    const effects = readBoundReceipt(context.receipt("original-effects/effects"), env.EXERCISE_EFFECTS_SHA256);
    requireStaging(effects?.schemaVersion === 1 && effects.mode === "exercise" && effects.revision === run.revision &&
      effects.approval === run.approval && effects.runId === exerciseRun, "PREDECESSOR_INVALID");
    deployStart = effects.deployStart;
  }
  if (deployStart !== undefined) {
    requireStaging(deployStart?.runId === exerciseRun && deployStart.intent === fingerprint(attempt), "PREDECESSOR_INVALID");
  }
  return { attempt, confirmation, artifacts, deploymentStarted: deployStart !== undefined, previousExercise };
}

async function observedParks(context, env, artifacts) {
  const { run } = context;
  const receipts = [];
  const currentPark = optionalReceipt(context.receipt("park-confirmation"));
  if (currentPark !== undefined) {
    requireNamedArtifact(await readRunArtifacts(run.runId, env.GH_TOKEN), run.runId, "park-confirmation");
    receipts.push([run.runId, currentPark]);
  }
  if (run.mode === "recover" && env.EXERCISE_PARK_CONFIRMATION_SHA256) {
    requireNamedArtifact(artifacts, env.EXERCISE_RUN_ID, "park-confirmation");
    receipts.push([env.EXERCISE_RUN_ID, readBoundReceipt(context.receipt("original-park/park-confirmation"),
      env.EXERCISE_PARK_CONFIRMATION_SHA256)]);
  }
  return receipts.map(([runId, receipt]) => {
    requireStaging(receipt?.schemaVersion === 1 && receipt.revision === run.revision && receipt.approval === run.approval &&
      receipt.runId === runId && receipt.operation === "park" && hashPattern.test(receipt.intent ?? ""), "PREDECESSOR_INVALID");
    return receipt;
  });
}

function idleQueues(queues) {
  return !queues.primaryProducer && !queues.deadLetterProducer && queues.primaryConsumerId === null;
}

function approvedDeploymentInputs(context) {
  const { web } = context;
  const prepared = readFileBytes(resolve(web, ".open-next/prepared-artifact.json"));
  const projection = readFileBytes(resolve(web, ".wrangler/application-database/wrangler.remote.json"));
  const lock = readFileBytes(resolve(web, "../../pnpm-lock.yaml"));
  const generated = readJson(context.receipt("generated"));
  requireStaging(generated.revision === context.run.revision && revisionPattern.test(generated.generatedRevision ?? "") &&
    generated.lock === sha256(lock), "GENERATED_SOURCE_INVALID");
  runNative("node", ["--experimental-strip-types", "scripts/check-prepared-artifact.mjs", "verify", "staging",
    context.run.revision, `--builder-generated=${generated.generatedRevision}`], web, "ARTIFACT_UNCONFIRMED", {
    GITHUB_WORKSPACE: realpathSync(repository), GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: context.run.revision, EXPECTED_REVISION: context.run.revision,
  });
  const wranglerVersion = runNative("pnpm", ["exec", "wrangler", "--version"], web, "WRANGLER_VERSION_UNCONFIRMED",
    { WRANGLER_SEND_METRICS: "false" });
  requireStaging(wranglerVersion === nativeDeployment.wranglerVersion, "WRANGLER_VERSION_UNCONFIRMED");
  return { prepared: sha256(prepared), configuration: sha256(projection),
    generatedRevision: generated.generatedRevision, lock: generated.lock, nativeDeployment };
}

function runNative(executable, args, cwd, message, extraEnvironment = {}, timeout = 180_000) {
  try {
    const baseEnvironment = Object.fromEntries(["PATH", "HOME", "TMPDIR", "PNPM_HOME", "CI"]
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
    return execFileSync(executable, args, { cwd, env: { ...baseEnvironment, ...extraEnvironment },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024, timeout }).trim();
  } catch {
    throw new Error(`DEPLOYMENT_STAGING_${message}`);
  }
}

function requireLiveMain(revision, timeout) {
  const live = runNative("git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"], repository, "MAIN_UNCONFIRMED", {}, timeout);
  requireStaging(live === `${revision}\trefs/heads/main`, "MAIN_CHANGED");
}

export async function verifyStagingIngress(origin, expectation, env, request = fetch) {
  stagingHostname(origin);
  const paths = ["/", "/api/health"];
  const probeHeaders = { "User-Agent": "Egeria-Deployment-Certification/1.0" };
  const refusalStatuses = expectation === undefined ? [401, 403, 404] : [401, 403];
  for (const path of paths) {
    const anonymous = await request(new URL(path, origin), { headers: probeHeaders, redirect: "error", signal: AbortSignal.timeout(10_000) });
    await anonymous.body?.cancel();
    requireStaging(refusalStatuses.includes(anonymous.status), "ANONYMOUS_ACCESS_UNCONFIRMED");
  }
  if (expectation === undefined) return;
  const clientId = env.CF_ACCESS_CLIENT_ID;
  const secret = env.CF_ACCESS_CLIENT_SECRET;
  requireStaging(/^[!-~]{8,512}$/u.test(clientId ?? "") && /^[!-~]{8,512}$/u.test(secret ?? ""), "ACCESS_INVALID");
  const headers = { ...probeHeaders, "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": secret };
  if (expectation === "inert") {
    for (const path of paths) {
      const response = await request(new URL(path, origin), { redirect: "error", signal: AbortSignal.timeout(10_000), headers });
      await response.body?.cancel();
      requireStaging(response.status === 404, "BASELINE_ACCESS_UNCONFIRMED");
    }
    return;
  }
  const url = `${origin}/api/health`;
  const signal = AbortSignal.timeout(15_000);
  const response = await request(url, { redirect: "error", signal, headers });
  const health = await readBoundedJson(response, url, signal);
  requireStaging(health?.status === "ok" && health.build?.releaseId === expectation, "RELEASE_UNCONFIRMED");
}

function receiptIdentity(run, operation, state, attempt) {
  return { schemaVersion: 1, revision: run.revision, approval: run.approval, runId: run.runId, operation,
    worker: sha256(state.workerId), deployment: sha256(state.deploymentId), version: sha256(state.versionId),
    ...(attempt === undefined ? {} : { intent: fingerprint(attempt) }) };
}

function environmentOutput(values, env) {
  requireStaging(isAbsolute(env.GITHUB_OUTPUT ?? ""), "DISPATCH_INVALID");
  writeFileSync(env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""), { flag: "a" });
}

async function requirePublishedAttempt(context, operation, expectedDigest, env) {
  const archiveHash = /^(?:sha256:)?([a-f0-9]{64})$/u.exec(env.ATTEMPT_ARCHIVE_DIGEST ?? "")?.[1];
  requireStaging(runPattern.test(env.ATTEMPT_ARTIFACT_ID ?? "") && archiveHash !== undefined &&
    hashPattern.test(expectedDigest ?? ""), "ATTEMPT_NOT_PUBLISHED");
  const artifact = await githubJson(`actions/artifacts/${env.ATTEMPT_ARTIFACT_ID}`, env.GH_TOKEN);
  requireStaging(artifact?.expired === false && artifact.name === `deployment-${context.run.runId}-${operation}-intent` &&
    String(artifact.workflow_run?.id) === context.run.runId && artifact.workflow_run.head_sha === context.run.revision &&
    artifact.digest === `sha256:${archiveHash}` &&
    sha256(readFileBytes(context.receipt(`${operation}-attempt`))) === expectedDigest, "ATTEMPT_NOT_PUBLISHED");
}

async function publishedConfirmation(context, env, operation) {
  const { run } = context;
  const receipt = optionalReceipt(context.receipt(`${operation}-confirmation`));
  const attempt = optionalReceipt(context.receipt(`${operation}-attempt`));
  requireStaging(receipt?.schemaVersion === 1 && receipt.revision === run.revision && receipt.runId === run.runId &&
    receipt.approval === run.approval && receipt.operation === operation && attempt !== undefined &&
    receipt.intent === fingerprint(attempt), "PREDECESSOR_INVALID");
  requireNamedArtifact(await readRunArtifacts(run.runId, env.GH_TOKEN), run.runId, `${operation}-confirmation`);
  return receipt;
}

function matchesRollout(receipt, state) {
  return receipt.worker === sha256(state.workerId) && receipt.version === sha256(state.versionId) &&
    receipt.deployment === sha256(state.deploymentId);
}

function requireActiveRelease(attempt, confirmation, state, baseline) {
  requireStaging(confirmation !== undefined && matchesRollout(confirmation, state) &&
    findAuthorizedCandidate(attempt, confirmation, state) === state.versionId &&
    state.queues.primaryProducer && state.queues.deadLetterProducer && requireOriginalConsumer(state.queues, confirmation) !== "absent",
  "RELEASE_UNCONFIRMED");
  requireRetainedSettings(baseline.settings, state.settings);
}

async function requireFinalRouteClosure(context, env, workerId) {
  if (optionalReceipt(context.receipt("close-ingress-attempt")) === undefined) return;
  const closed = await publishedConfirmation(context, env, "close-ingress");
  requireStaging(closed.worker === sha256(workerId) && closed.enabled === false && closed.previewsEnabled === false,
    "CLOSURE_UNCONFIRMED");
}

const inertConfig = `${JSON.stringify({ name: workerName, main: inertModule.name, compatibility_date: "2026-08-04",
  env: { staging: { name: workerName, workers_dev: false, preview_urls: false, observability: stagingObservability } },
  keep_vars: false })}\n`;
const inertSource = Buffer.from(inertModule.content_base64, "base64");

function prepareInert(context) {
  mkdirSync(resolve(context.directory, "inert"), { mode: 0o700 });
  writeFileSync(resolve(context.directory, "inert", inertModule.name), inertSource, { flag: "wx", mode: 0o600 });
  writeFileSync(resolve(context.directory, "inert/wrangler.json"), inertConfig, { flag: "wx", mode: 0o600 });
}

function inertBuild(context) {
  const configuration = readFileBytes(resolve(context.directory, "inert/wrangler.json"));
  const module = readFileBytes(resolve(context.directory, "inert", inertModule.name));
  const lock = sha256(readFileBytes(fixtureLock));
  requireStaging(configuration.toString() === inertConfig && module.equals(inertSource), "ARTIFACT_UNCONFIRMED");
  return { configuration: sha256(configuration), module: sha256(module), lock, nativeDeployment };
}

async function reconciliationEvidence(context, env, authority, provider) {
  const { scope } = authority;
  const originalAuthority = originalStagingAuthority(authority, scope);
  const original = { ...context, run: { ...context.run, mode: "recover", revision: scope.originalRevision, approval: scope.originalApproval } };
  // GitHub retains ancestry metadata on later pages and includes file patches only on the first page.
  const compare = await githubJson(`compare/${scope.originalRevision}...${context.run.revision}?per_page=1&page=2`, env.GH_TOKEN);
  requireStaging(compare?.status === "ahead" && compare.merge_base_commit?.sha === scope.originalRevision &&
    compare.behind_by === 0, "PREDECESSOR_INVALID");
  const baseline = await previousBaseline(original, env, originalAuthority, provider);
  const { confirmation, artifacts, deploymentStarted, previousExercise } = await exerciseEvidence(original, env, originalAuthority);
  requireStaging(previousExercise?.conclusion === "failure" && deploymentStarted && confirmation?.worker === baseline.worker, "PREDECESSOR_INVALID");
  requireReconciliationArtifacts(artifacts, env.EXERCISE_RUN_ID);
  const read = (file, digest, operation) => {
    const receipt = readBoundReceipt(context.receipt(file), digest);
    requireStaging(receipt?.schemaVersion === 1 && receipt.operation === operation && receipt.revision === scope.originalRevision &&
      receipt.approval === scope.originalApproval && receipt.runId === env.EXERCISE_RUN_ID, "PREDECESSOR_INVALID");
    return receipt;
  };
  const closed = read("original-close/close-ingress-confirmation", scope.closeIngressSha256, "close-ingress");
  const detached = read("original-detach/detach-confirmation", scope.detachSha256, "detach");
  const park = read("original-park/park-attempt", scope.parkIntentSha256, "park");
  const effects = readBoundReceipt(context.receipt("original-effects/effects"), env.EXERCISE_EFFECTS_SHA256);
  requireStaging(closed.worker === baseline.worker && closed.enabled === false && closed.previewsEnabled === false &&
    detached.worker === baseline.worker && detached.deployment === confirmation.deployment && detached.version === confirmation.version &&
    park.mode === "exercise" && hashPattern.test(park.priorStateSha256 ?? "") &&
    scope.parkedDeploymentSha256 !== baseline.deployment && scope.parkedDeploymentSha256 !== confirmation.deployment &&
    effects.observed?.deploy === "confirmed" && effects.observed["close-ingress"] === "confirmed" &&
    effects.observed.detach === "confirmed" && effects.observed.park === "uncertain", "PREDECESSOR_INVALID");
  return baseline;
}

function restorationTag(attempt) {
  return `deployment-restore-${fingerprint(attempt)}`;
}

async function reconcileStaging(context, command, operation, authority, env) {
  const { run } = context;
  requireStaging((command === "attest" || command === "apply") ? operation === "restore-inert" :
    command === "closure" && operation === undefined, "COMMAND_INVALID");
  requireDispatchInputs(context, env);
  const provider = stageCloudflare(originalStagingAuthority(authority, authority.scope), { readToken: env.STAGING_CLOUDFLARE_READ_TOKEN });
  const baseline = await reconciliationEvidence(context, env, authority, provider);
  const readClosed = async expectedTag => {
    const state = await provider.observe(baseline.versionId, { replacementInertTag: expectedTag });
    requireRetainedSettings(baseline.settings, state.settings);
    requireStaging(state.workerId === baseline.workerId && state.queues.primaryConsumerId === null, "CLOSURE_UNCONFIRMED");
    await verifyStagingIngress(authority.origin, undefined, env);
    await provider.requireClosedRollout(state);
    return state;
  };
  const readParked = async () => {
    const state = await readClosed();
    requireStaging(state.versionId === baseline.versionId && sha256(state.deploymentId) === authority.scope.parkedDeploymentSha256,
      "CLOSURE_UNCONFIRMED");
    return state;
  };
  const readRestored = async (attempt, expectedVersion) => {
    const tag = restorationTag(attempt);
    const state = await readClosed(tag);
    requireStaging(state.tag === tag && state.versionId !== baseline.versionId &&
      sha256(state.deploymentId) !== authority.scope.parkedDeploymentSha256 &&
      (expectedVersion === undefined || state.versionId === expectedVersion) && idleQueues(state.queues), "CLOSURE_UNCONFIRMED");
    return state;
  };
  const attemptPath = context.receipt("restore-inert-attempt");
  if (command === "closure") {
    const attempt = optionalReceipt(attemptPath);
    const confirmation = attempt === undefined ? undefined : await publishedConfirmation(context, env, "restore-inert");
    const state = attempt === undefined ? await readParked() : await readRestored(attempt);
    requireStaging(idleQueues(state.queues) && (confirmation === undefined || matchesRollout(confirmation, state)), "CLOSURE_UNCONFIRMED");
    writeJson(context.receipt("closure"), { ...receiptIdentity(run, "closure", state),
      rollout: confirmation === undefined ? "audited-park" : "verified-restoration", settings: state.settings,
      originalExercise: env.EXERCISE_RUN_ID, operatorAccessDispositionRequired: true });
    return;
  }
  if (command === "attest") {
    const state = await readParked();
    if (idleQueues(state.queues)) return environmentOutput({ needed: "false" }, env);
    const digest = writeJson(attemptPath, createStagingAttempt(run, operation, { state, build: inertBuild(context) }));
    return environmentOutput({ needed: "true", digest }, env);
  }
  const attempt = readJson(attemptPath);
  let jobs;
  let uploadedVersion;
  return performStagingWrite({ run, operation, attempt,
    requirePublished: () => requirePublishedAttempt(context, operation, env.ATTEMPT_RECEIPT_SHA256, env),
    async readPriorState() {
      const build = inertBuild(context);
      requireStaging(sha256(readFileBytes(resolve(context.web, "../../pnpm-lock.yaml"))) === build.lock, "ARTIFACT_UNCONFIRMED");
      const version = runNative("pnpm", ["exec", "wrangler", "--version"], context.web, "WRANGLER_VERSION_UNCONFIRMED",
        { WRANGLER_SEND_METRICS: "false" });
      requireStaging(version === nativeDeployment.wranglerVersion, "WRANGLER_VERSION_UNCONFIRMED");
      jobs = await githubJson(`actions/runs/${run.runId}/attempts/1/jobs?per_page=2`, env.GH_TOKEN);
      requireLiveMain(run.revision, 15_000);
      const state = await readParked();
      requireStaging(!idleQueues(state.queues), "STATE_CHANGED");
      await provider.requireClosedRollout(state);
      requireLiveMain(run.revision, 15_000);
      return { state, build };
    },
    write() {
      const token = env.STAGING_CLOUDFLARE_WRITE_TOKEN;
      requireStaging(typeof token === "string" && /^[!-~]{16,512}$/u.test(token), "CREDENTIAL_INVALID");
      readAuthority(env, run.revision);
      requireForwardStagingBudget(run, authority.windowEnd, jobs);
      writeJson(context.receipt("restore-inert-started"), { runId: run.runId, intent: fingerprint(attempt) });
      const graceSeconds = 5;
      try {
        const output = runNative("timeout", ["--kill-after", `${graceSeconds}s`, `${nativeDeployment.timeoutSeconds - graceSeconds}s`,
          "pnpm", "exec", "wrangler", "deploy", "--env", "staging", "--config", resolve(context.directory, "inert/wrangler.json"),
          "--no-bundle", "--x-provision=false", "--x-auto-create=false", "--tag", restorationTag(attempt)],
        context.web, "CLOSURE_UNCONFIRMED", { CLOUDFLARE_ACCOUNT_ID: authority.accountId, CLOUDFLARE_API_TOKEN: token,
          WRANGLER_SEND_METRICS: "false" }, (nativeDeployment.timeoutSeconds + graceSeconds) * 1000);
        uploadedVersion = readObservabilityDeployVersion(output);
      } catch {
        // An upload that reached Cloudflare can be confirmed only by the exact operation tag and the closed rollout.
      }
    },
    async confirm() {
      const state = await readRestored(attempt, uploadedVersion);
      writeJson(context.receipt("restore-inert-confirmation"), { ...receiptIdentity(run, operation, state, attempt),
        providerResponseUnconfirmed: uploadedVersion === undefined });
    },
  });
}

async function stageOperation(context, command, operation, authority, env) {
  const { run, web } = context;
  const provider = stageCloudflare(authority, { readToken: env.STAGING_CLOUDFLARE_READ_TOKEN,
    writeToken: env.STAGING_CLOUDFLARE_WRITE_TOKEN });
  let baseline;
  if (run.mode !== "baseline") {
    baseline = await previousBaseline(context, env, authority, provider, { workerOnly: operation === "close-ingress" });
  }
  let state;
  let priorState;
  let eligible = true;
  const inspect = async () => {
    if (operation === "metadata") return provider.verifyBeforeMetadata();
    if (operation === "publish-baseline") {
      const metadata = readJson(context.receipt("metadata-confirmation"));
      const prior = await provider.verifyBeforeBaseline();
      requireStaging(metadata?.worker === sha256(prior.workerId) && metadata.runId === run.runId &&
        metadata.approval === run.approval && metadata.revision === run.revision &&
        isDeepStrictEqual(metadata.settings, prior.settings), "BASELINE_UNCONFIRMED");
      return prior;
    }
    if (operation === "close-ingress") {
      const { artifacts } = await exerciseEvidence(context, env, authority, true);
      const ingress = await provider.observeIngress(baseline.workerId);
      eligible = ingress.enabled || ingress.previewsEnabled;
      if (eligible && artifacts) {
        requireStaging(!artifacts.some(artifact => artifact?.name === `deployment-${env.EXERCISE_RUN_ID}-close-ingress-intent`),
          "RECOVERY_ATTEMPT_ALREADY_PUBLISHED");
      }
      return ingress;
    }
    state = await provider.observe(baseline.versionId, { routeEnabled: operation === "close-inert" });
    requireStaging(sha256(state.workerId) === baseline.worker, "BASELINE_UNCONFIRMED");
    if (operation === "close-inert" || operation === "deploy") {
      requireStaging(matchesRollout(baseline, state) && idleQueues(state.queues), "DEPLOY_BASELINE_UNCONFIRMED");
      requireRetainedSettings(baseline.settings, state.settings);
      requireStaging(state.settings.tags === baseline.settings.tags, "SETTINGS_UNCONFIRMED");
      if (operation === "close-inert") {
        await verifyStagingIngress(authority.origin, "inert", env);
        return state;
      }
      const closed = await publishedConfirmation(context, env, "close-inert");
      requireStaging(matchesRollout(closed, state) && closed.enabled === false && closed.previewsEnabled === false,
        "INGRESS_UNCONFIRMED");
      return { state, build: { ...approvedDeploymentInputs(context), baselineWorker: baseline.worker,
        baselineVersion: baseline.version, baselineDeployment: baseline.deployment, inertClosure: fingerprint(closed) } };
    }
    const { attempt, confirmation, artifacts, deploymentStarted } = await exerciseEvidence(context, env, authority, true);
    if (operation === "enable-ingress") {
      await publishedConfirmation(context, env, "deploy");
      requireActiveRelease(attempt, confirmation, state, baseline);
      return state;
    }
    await requireFinalRouteClosure(context, env, state.workerId);
    const candidateVersion = findAuthorizedCandidate(attempt, confirmation, state);
    const consumer = requireOriginalConsumer(state.queues, confirmation);
    requireStaging(consumer === "absent" || confirmation !== undefined || candidateVersion !== undefined || deploymentStarted,
      "RECOVERY_UNCONFIRMED");
    if (state.versionId === baseline.versionId && consumer !== "absent") {
      requireStaging(sha256(state.deploymentId) === baseline.deployment && !state.queues.primaryProducer &&
        !state.queues.deadLetterProducer, "RECOVERY_UNCONFIRMED");
    }
    const operations = decideStagingRecovery({ baselineVersion: baseline.versionId, candidateVersion },
      { activeVersion: state.versionId, consumer });
    eligible = operations.includes(operation);
    if (eligible && artifacts) {
      requireStaging(!artifacts.some(artifact => artifact?.name === `deployment-${env.EXERCISE_RUN_ID}-${operation}-intent`),
        "RECOVERY_ATTEMPT_ALREADY_PUBLISHED");
    }
    if (operation === "park") requireStaging(consumer === "absent", "DETACH_UNCONFIRMED");
    return state;
  };
  if (command === "attest") {
    priorState = await inspect();
    if (!eligible) {
      environmentOutput({ needed: "false" }, env);
      return;
    }
    const attempt = createStagingAttempt(run, operation, priorState);
    const digest = writeJson(context.receipt(`${operation}-attempt`), attempt);
    environmentOutput({ needed: "true", digest }, env);
    return;
  }
  const attempt = readBoundReceipt(context.receipt(`${operation}-attempt`), env.ATTEMPT_RECEIPT_SHA256);
  let candidateVersion;
  let createdWorkerId;
  let parkedDeploymentId;
  await performStagingWrite({
    run, operation, attempt,
    requirePublished: () => requirePublishedAttempt(context, operation, env.ATTEMPT_RECEIPT_SHA256, env),
    async readPriorState() {
      priorState = await inspect();
      requireStaging(eligible, "STATE_CHANGED");
      readAuthority(env, run.revision);
      return priorState;
    },
    async write() {
      if (operation === "deploy" || operation === "enable-ingress" || run.mode === "baseline") {
        const jobs = await githubJson(`actions/runs/${run.runId}/attempts/1/jobs?per_page=2`, env.GH_TOKEN);
        requireLiveMain(run.revision);
        if (operation === "deploy" || operation === "enable-ingress") {
          await provider.requireClosedRollout(state);
          // Bound the final revision check so the provider observation stays recent.
          requireLiveMain(run.revision, 15_000);
        }
        readAuthority(env, run.revision);
        requireForwardStagingBudget(run, authority.windowEnd, jobs);
      }
      writeJson(context.receipt(`${operation}-started`), { runId: run.runId, intent: fingerprint(attempt) });
      if (operation === "metadata") {
        const { result } = await provider.createWorker();
        createdWorkerId = readBaselineResponseId(operation, result);
      } else if (operation === "publish-baseline") {
        const { result } = await provider.publishInert(priorState.workerId);
        candidateVersion = readBaselineResponseId(operation, result);
      } else if (ingressWrites.has(operation)) {
        await provider.setIngress(priorState.workerId, operation === "enable-ingress");
      } else if (operation === "deploy") {
        const gracePeriodSeconds = 5;
        const output = runNative("timeout", ["--kill-after", `${gracePeriodSeconds}s`,
          `${nativeDeployment.timeoutSeconds - gracePeriodSeconds}s`, "pnpm", "exec", "opennextjs-cloudflare", "deploy", "--config",
          ".wrangler/application-database/wrangler.remote.json", "--env", "staging", "--",
          "--x-provision=false", "--x-auto-create=false", "--tag", deploymentAttemptTag(attempt)], web, "DEPLOY_UNCONFIRMED",
        { CLOUDFLARE_ACCOUNT_ID: authority.accountId, CLOUDFLARE_API_TOKEN: env.STAGING_CLOUDFLARE_WRITE_TOKEN,
          WRANGLER_SEND_METRICS: "false" }, (nativeDeployment.timeoutSeconds + gracePeriodSeconds) * 1000);
        candidateVersion = readObservabilityDeployVersion(output);
      } else if (operation === "detach") {
        await provider.detach(state.queues.primaryConsumerId);
      } else if (operation === "park") {
        const { result } = await provider.park(baseline.versionId);
        requireStaging(uuid.test(result?.id ?? "") && result.id !== state.deploymentId, "CLOSURE_UNCONFIRMED");
        parkedDeploymentId = result.id;
      }
    },
    async confirm() {
      if (operation === "metadata") {
        const prior = await provider.verifyBeforeBaseline();
        requireStaging(createdWorkerId === undefined || prior.workerId === createdWorkerId, "WORKER_IDENTITY_UNCONFIRMED");
        writeJson(context.receipt("metadata-confirmation"), { ...attempt, worker: sha256(prior.workerId), settings: prior.settings,
          providerResponseUnconfirmed: createdWorkerId === undefined });
        return;
      }
      if (operation === "close-ingress") {
        const ingress = await provider.observeIngress(baseline.workerId);
        requireStaging(!ingress.enabled && !ingress.previewsEnabled, "CLOSURE_UNCONFIRMED");
        writeJson(context.receipt("close-ingress-confirmation"), { schemaVersion: 1, ...run, operation,
          worker: baseline.worker, intent: fingerprint(attempt), enabled: false, previewsEnabled: false });
        return;
      }
      const observed = await provider.observe(baseline?.versionId, { routeEnabled: operation === "enable-ingress" });
      if (operation === "publish-baseline") {
        requireStaging(observed.workerId === priorState.workerId && (candidateVersion === undefined ||
          observed.versionId === candidateVersion) && idleQueues(observed.queues) && isDeepStrictEqual(observed.settings, priorState.settings),
        "BASELINE_UNCONFIRMED");
        writeJson(context.receipt("baseline-confirmation"), { ...receiptIdentity(run, operation, observed, attempt),
          settings: observed.settings, providerResponseUnconfirmed: candidateVersion === undefined });
      } else if (ingressWrites.has(operation)) {
        requireStaging(isDeepStrictEqual(observed, state), "INGRESS_UNCONFIRMED");
        writeJson(context.receipt(`${operation}-confirmation`), { ...receiptIdentity(run, operation, observed, attempt),
          enabled: operation === "enable-ingress", previewsEnabled: false });
      } else if (operation === "deploy") {
        requireRetainedSettings(baseline.settings, observed.settings);
        requireStaging(observed.versionId === candidateVersion && observed.versionId !== baseline.versionId &&
          observed.tag === deploymentAttemptTag(attempt) &&
          observed.queues.primaryProducer && observed.queues.deadLetterProducer &&
          observed.queues.primaryConsumerId !== null, "DEPLOY_UNCONFIRMED");
        writeJson(context.receipt("deploy-confirmation"), { ...receiptIdentity(run, operation, observed, attempt),
          consumer: sha256(observed.queues.primaryConsumerId) });
      } else if (operation === "detach") {
        requireStaging(observed.versionId === state.versionId && observed.deploymentId === state.deploymentId &&
          observed.queues.primaryConsumerId === null, "DETACH_UNCONFIRMED");
        writeJson(context.receipt("detach-confirmation"), receiptIdentity(run, operation, observed, attempt));
      } else if (operation === "park") {
        requireStaging(observed.versionId === baseline.versionId && observed.deploymentId === parkedDeploymentId &&
          idleQueues(observed.queues), "CLOSURE_UNCONFIRMED");
        writeJson(context.receipt("park-confirmation"), receiptIdentity(run, operation, observed, attempt));
      }
    },
  });
}

export async function deploymentStagingCommand([command, operation, ...extra], env = process.env) {
  const context = processContext(env);
  const { run, web } = context;
  requireStaging(extra.length === 0, "COMMAND_INVALID");
  if (command === "admit" && operation === undefined) {
    const authority = readAuthority(env, run.revision);
    requireDispatchInputs(context, env);
    requireLiveMain(run.revision);
    await requireGithubRun(run.runId, run.mode, context, authority, env.GH_TOKEN, false);
    const query = new URLSearchParams({ event: "workflow_dispatch", head_sha: run.revision,
      created: `${authority.windowStart}..${authority.windowEnd}`, per_page: String(workflowRunsPerPage) });
    await requireUniqueStagingRun(run, page => {
      query.set("page", String(page));
      return githubJson(`actions/workflows/${workflowPath.split("/").at(-1)}/runs?${query}`, env.GH_TOKEN);
    });
    return;
  }
  if (command === "compose" && operation === undefined) {
    requireStaging(run.mode === "exercise", "COMMAND_INVALID");
    const authority = readAuthority(env, run.revision);
    const template = readJson(resolve(web, "wrangler.jsonc"));
    const remoteDirectory = resolve(web, ".wrangler/application-database");
    mkdirSync(remoteDirectory, { recursive: true, mode: 0o700 });
    writeJson(resolve(remoteDirectory, "wrangler.remote.json"), projectStagingConfiguration(template, web, authority.databaseId));
    const generatedRevision = runNative("git", ["rev-parse", "HEAD"], web, "GENERATED_SOURCE_INVALID");
    const lock = sha256(readFileBytes(resolve(web, "../../pnpm-lock.yaml")));
    requireStaging(revisionPattern.test(generatedRevision), "GENERATED_SOURCE_INVALID");
    writeJson(context.receipt("generated"), { generatedRevision, revision: run.revision, lock });
    environmentOutput({ generated_revision: generatedRevision }, env);
    return;
  }
  if (command === "record-effects" && operation === undefined) {
    recordStagingEffects(context);
    return;
  }
  const authority = readAuthority(env, run.revision);
  if (run.mode === "reconcile") {
    if (command === "prepare-inert" && operation === undefined) return prepareInert(context);
    return reconcileStaging(context, command, operation, authority, env);
  }
  if (command === "attest" || command === "apply") {
    requireStaging(writesByMode.get(run.mode)?.includes(operation), "OPERATION_INVALID");
    return stageOperation(context, command, operation, authority, env);
  }
  requireStaging(operation === undefined, "COMMAND_INVALID");
  const provider = stageCloudflare(authority, { readToken: env.STAGING_CLOUDFLARE_READ_TOKEN });
  const baseline = await previousBaseline(context, env, authority, provider);
  const state = await provider.observe(baseline.versionId, { routeEnabled: command === "readiness" });
  requireStaging(sha256(state.workerId) === baseline.worker, "BASELINE_UNCONFIRMED");
  if (command === "readiness" && run.mode === "exercise") {
    const { attempt, confirmation } = await exerciseEvidence(context, env, authority, true);
    const enabled = await publishedConfirmation(context, env, "enable-ingress");
    requireStaging(matchesRollout(enabled, state) && enabled.enabled === true && enabled.previewsEnabled === false,
      "INGRESS_UNCONFIRMED");
    requireActiveRelease(attempt, confirmation, state, baseline);
    await verifyStagingIngress(authority.origin, state.versionId, env);
    return;
  }
  requireStaging(command === "closure" && idleQueues(state.queues) &&
    state.versionId === baseline.versionId, "CLOSURE_UNCONFIRMED");
  await requireFinalRouteClosure(context, env, state.workerId);
  const { artifacts } = await exerciseEvidence(context, env, authority, true);
  const rollout = requireClosureDeployment(baseline, state.deploymentId, await observedParks(context, env, artifacts));
  requireRetainedSettings(baseline.settings, state.settings);
  requireStaging(rollout === "verified-park" || state.settings.tags === baseline.settings.tags, "SETTINGS_UNCONFIRMED");
  await verifyStagingIngress(authority.origin, undefined, env);
  writeJson(context.receipt("closure"), { ...receiptIdentity(run, "closure", state), rollout, settings: state.settings,
    operatorAccessDispositionRequired: true });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await deploymentStagingCommand(process.argv.slice(2));
  } catch (error) {
    const code = error instanceof Error && /^DEPLOYMENT_STAGING_[A-Z_]+$/u.test(error.message) ?
      error.message : "DEPLOYMENT_STAGING_UNCONFIRMED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
