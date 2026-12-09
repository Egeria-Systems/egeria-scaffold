import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { readBoundedJson } from "./background-job-delivery-staging-provider.mjs";
import { runCertificationCli } from "./lib/certification-cli.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const workflowPath = ".github/workflows/application-persistence-baseline.yml";
const workerName = "stateful-d1-validation-staging";
const workerInventory = "/workers/workers";
const customDomainInventory = "/workers/domains?" + new URLSearchParams({ service: workerName });
const script = "/workers/scripts/" + workerName;
const inventoryLimit = 100;
const listPage = "?page=1&per_page=" + inventoryLimit;
const compatibilityDate = "2026-08-04";
const moduleName = "worker.mjs";
const moduleBytes = Buffer.from("export default { fetch() { return new Response(null, { status: 404 }); } };\n");
const sha256 = value => createHash("sha256").update(value).digest("hex");
const moduleSha256 = sha256(moduleBytes);
const inertModule = { name: moduleName, content_type: "application/javascript+module",
  content_base64: moduleBytes.toString("base64") };
const identityPattern = /^[a-f0-9]{32}$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const runIdPattern = /^[1-9]\d{0,15}$/u;
const originPattern = /^https:\/\/stateful-d1-validation-staging\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/u;
const tokenPattern = /^[a-zA-Z0-9_-]{10,4096}$/u;
const githubTokenPattern = /^[A-Za-z0-9_.-]{1,4096}$/u;
const closedFlags = { enabled: false, previews_enabled: false };
const emptyReferences = { dispatch_namespace_outbounds: [], domains: [], durable_objects: [], queues: [], workers: [] };
const emptyArray = value => Array.isArray(value) && value.length === 0;
const isResourceId = value => typeof value === "string" && identityPattern.test(value);
const isWorkerUuid = value => typeof value === "string" && uuidPattern.test(value);

function requireBaseline(condition, reason) {
  if (!condition) {
    const code = "D1_BASELINE_" + reason;
    throw Object.assign(new Error(code), { code });
  }
}

function requireAuthority({ accountId, origin, revision, runId, token, authoritySha256 }, retained) {
  requireBaseline(isResourceId(accountId) && originPattern.test(origin) && revisionPattern.test(revision) &&
    runIdPattern.test(runId) && typeof token === "string" && tokenPattern.test(token) && digestPattern.test(authoritySha256), "AUTHORITY_INVALID");
  const workerFields = [revision, workerName, accountId, workerName, origin, compatibilityDate, moduleSha256];
  const fields = retained === undefined ? [1, ...workerFields] : [2, "published-baseline-readback", ...workerFields,
    retained.retainedAuthority, retained.retainedWorker, retained.retainedVersion];
  requireBaseline(sha256(JSON.stringify(fields)) === authoritySha256, "AUTHORITY_INVALID");
}

function requireReadbackAuthority(input) {
  const { retainedAuthority, retainedWorker, retainedVersion } = input;
  requireBaseline([retainedAuthority, retainedWorker, retainedVersion].every(value =>
    typeof value === "string" && digestPattern.test(value)), "PUBLISHED_AUTHORITY_INVALID");
  requireAuthority(input, input);
}

async function requestJson(request, url, init, reason, collection = false, observation) {
  try {
    const signal = AbortSignal.timeout(10_000);
    if (observation) observation.outcome = "transport-unconfirmed";
    const response = await request(url, { ...init, redirect: "error", signal });
    const linkPresent = collection && response.headers.has("link");
    if (observation) {
      Object.assign(observation, { outcome: "response-refused", status: response.status });
      if (collection) observation.linkPresent = linkPresent;
    }
    if (linkPresent) {
      void response.body?.cancel().catch(() => {});
      throw new Error();
    }
    const envelope = await readBoundedJson(response, url, signal);
    if (observation) observation.outcome = "received";
    return envelope;
  } catch {
    requireBaseline(false, reason);
  }
}

async function requireUniqueDispatch({ request, record }, { revision, runId, githubToken }) {
  const reason = "DISPATCH_UNCONFIRMED";
  const query = new URLSearchParams({ event: "workflow_dispatch", head_sha: revision, per_page: "2" });
  const url = "https://api.github.com/repos/" + repository + "/actions/workflows/application-persistence-baseline.yml/runs?" + query;
  const observation = { outcome: "credential-invalid" };
  try {
    requireBaseline(typeof githubToken === "string" && githubTokenPattern.test(githubToken), reason);
    const payload = await requestJson(request, url, {
      method: "GET", headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + githubToken },
    }, reason, true, observation);
    const totalCount = payload?.total_count;
    const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : undefined;
    const run = runs?.[0];
    Object.assign(observation, {
      outcome: "inventory-refused",
      totalCount: Number.isSafeInteger(totalCount) && totalCount >= 0 ? totalCount : "invalid",
      returnedCount: runs?.length ?? "invalid",
    });
    requireBaseline(totalCount === 1 && runs?.length === 1 && String(run?.id) === runId &&
      run.run_attempt === 1 && run.head_sha === revision && run.head_branch === "main" &&
      run.event === "workflow_dispatch" && run.path === workflowPath, reason);
  } catch (error) {
    await record("dispatch-readback", observation);
    throw error;
  }
}

function createWorkerControl({ request }, { accountId, token }) {
  const base = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
  return async (path, reason, { method = "GET", body, collection = false, observation } = {}) => {
    const envelope = await requestJson(request, base + path, {
      method,
      headers: { Accept: "application/json", Authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, reason, collection, observation);
    const metadataRequest = path === workerInventory || path.startsWith(workerInventory + "/") ||
      path.startsWith(workerInventory + "?");
    const acceptsNullErrors = metadataRequest || (method === "GET" && path === customDomainInventory);
    const errors = envelope?.errors;
    const noErrors = errors === undefined || emptyArray(errors) || (acceptsNullErrors && errors === null);
    if (observation) {
      observation.success = envelope?.success === true;
      observation.errors = errors === undefined ? "absent" : errors === null ? "null" :
        (emptyArray(errors) ? "empty" : Array.isArray(errors) ? "nonempty" : "other");
      if (!observation.success || !noErrors || envelope.result === undefined) observation.outcome = "envelope-refused";
    }
    requireBaseline(envelope?.success === true && noErrors && envelope.result !== undefined, reason);
    return envelope;
  };
}

function completeList(values, info, { allowOmittedTotalPages = false } = {}) {
  if (!Array.isArray(values) || values.length >= inventoryLimit) return false;
  if (info === undefined) return true;
  const pageCapacity = info?.per_page;
  const validCapacity = Number.isInteger(pageCapacity) && pageCapacity > values.length && pageCapacity <= inventoryLimit;
  const knownOmission = allowOmittedTotalPages && info?.total_pages === undefined && validCapacity &&
    Object.keys(info).every(key => ["page", "count", "total_count", "per_page"].includes(key));
  return info?.page === 1 && info.count === values.length && info.total_count === values.length &&
    (info.total_pages === 1 || (values.length === 0 && info.total_pages === 0) || knownOmission) &&
    (pageCapacity === undefined || validCapacity);
}

async function readWorkerInventory(api, origin, reason) {
  const { result: account } = await api("/workers/subdomain", reason);
  requireBaseline(typeof account?.subdomain === "string" && origin === "https://" + workerName + "." + account.subdomain + ".workers.dev", reason);
  const { result: workers, result_info: info } = await api(workerInventory + listPage, reason, { collection: true });
  requireBaseline(info !== undefined && completeList(workers, info, { allowOmittedTotalPages: true }) &&
    workers.every(worker => typeof worker?.name === "string" && worker.name.trim() === worker.name &&
      worker.name.length > 0 && isResourceId(worker.id)) &&
    new Set(workers.map(worker => worker.name)).size === workers.length &&
    new Set(workers.map(worker => worker.id)).size === workers.length, reason);
  return workers;
}

async function verifyWorkerAbsence(api, origin) {
  const reason = "WORKER_ABSENCE_UNCONFIRMED";
  const workers = await readWorkerInventory(api, origin, reason);
  requireBaseline(!workers.some(worker => worker.name === workerName), reason);
}

function verifyWorkerMetadata(metadata, workerId, origin, deployed, reason) {
  requireBaseline(isResourceId(workerId) && metadata?.id === workerId && metadata.name === workerName &&
    metadata.subdomain?.enabled === false && metadata.subdomain.previews_enabled === false &&
    (metadata.subdomain.url === undefined || metadata.subdomain.url === origin) &&
    metadata.logpush === false && emptyArray(metadata.tail_consumers) &&
    isDeepStrictEqual(metadata.references, emptyReferences) &&
    (deployed ? Number.isFinite(Date.parse(metadata.deployed_on)) : metadata.deployed_on === null), reason);
}

async function runProviderWrite(stage, authoritySha256, adapters, verifyProvider, write) {
  await adapters.record(stage + "-intent", { authoritySha256 });
  try {
    await adapters.verifyMain();
    await verifyProvider();
  } catch (error) {
    await adapters.record(stage + "-refused", { authoritySha256, providerWriteAttempted: false });
    throw error;
  }
  return write();
}

async function readCurrentDeployment(api, reason, publishedReadback = false) {
  const { result, result_info: info } = await api(script + "/deployments" + listPage, reason, { collection: true });
  const deployments = result?.deployments;
  requireBaseline(completeList(deployments, info) && deployments.length > 0 && (publishedReadback || deployments.length === 1), reason);
  if (publishedReadback) {
    const ids = deployments.map(deployment => deployment?.id);
    const created = deployments.map(deployment => Date.parse(deployment?.created_on));
    requireBaseline(ids.every(isWorkerUuid) && new Set(ids).size === ids.length &&
      created.every((time, index) => Number.isFinite(time) && (index === 0 || time < created[index - 1])), reason);
  }
  const [active] = deployments;
  const versionId = Array.isArray(active?.versions) ? active.versions[0]?.version_id : undefined;
  requireBaseline(isWorkerUuid(active?.id) && active.strategy === "percentage" &&
    Number.isFinite(Date.parse(active.created_on)) && isWorkerUuid(versionId) &&
    isDeepStrictEqual(active.versions, [{ version_id: versionId, percentage: 100 }]), reason);
  return { deploymentId: active.id, versionId };
}

async function readExactDeployment(api, expectedVersionId, publishedReadback) {
  const reason = "DEPLOYMENT_UNCONFIRMED";
  const { deploymentId, versionId } = await readCurrentDeployment(api, reason, publishedReadback);
  requireBaseline(versionId === expectedVersionId, reason);
  return deploymentId;
}

async function verifyAnonymousDenial(request, origin, observations) {
  for (const [name, path] of [["root", "/"], ["health", "/api/health"]]) {
    let status;
    try {
      const response = await request(origin + path, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000) });
      status = response.status;
      void response.body?.cancel().catch(() => {});
    } catch {
      if (observations) observations[name] = { outcome: "transport-unconfirmed" };
      requireBaseline(false, "INGRESS_UNCONFIRMED");
    }
    const matches = [401, 403, 404].includes(status);
    if (observations) observations[name] = { outcome: "received", status, matches };
    requireBaseline(matches, "INGRESS_UNCONFIRMED");
  }
}

function ingressPagination(info) {
  if (info === undefined) return "absent";
  if (info === null || typeof info !== "object" || Array.isArray(info)) return "invalid";
  const fields = ["page", "count", "per_page", "total_count", "total_pages"];
  const summary = Object.fromEntries(fields.map((field) => {
    const value = info[field];
    return [field, value === undefined ? "absent" :
      (Number.isSafeInteger(value) && value >= 0 ? value : "invalid")];
  }));
  return { ...summary, extraFieldCount: Object.keys(info).filter(field => !fields.includes(field)).length };
}

function describeUrlToggle(value) {
  if (typeof value === "boolean") return value;
  return value === undefined ? "absent" : "invalid";
}

async function verifyIngressControls(api, observations) {
  const reason = "INGRESS_UNCONFIRMED";
  const read = async (name, path, check, collection = false) => {
    const observation = observations?.[name];
    const { result, result_info: info } = await api(path, reason, { collection, observation });
    const { matches, ...facts } = check(result, info);
    if (observation) Object.assign(observation, { matches, ...facts });
    return matches;
  };
  const checkCollection = (values, info, matches) => ({
    matches, count: Array.isArray(values) ? values.length : values === undefined ? "absent" : "invalid",
    pagination: ingressPagination(info),
  });
  const checks = await Promise.allSettled([
    read("subdomain", script + "/subdomain", result => ({
      matches: isDeepStrictEqual(result, closedFlags),
      enabled: describeUrlToggle(result?.enabled), previewsEnabled: describeUrlToggle(result?.previews_enabled),
      extraFieldCount: result !== null && typeof result === "object" && !Array.isArray(result) ?
        Object.keys(result).filter(field => !Object.hasOwn(closedFlags, field)).length : "invalid",
    })),
    read("secrets", script + "/secrets", (values, info) =>
      checkCollection(values, info, emptyArray(values) && completeList(values, info)), true),
    read("schedules", script + "/schedules", (result, info) => {
      const values = result?.schedules;
      return checkCollection(values, info, emptyArray(values) && completeList(values, info));
    }, true),
    read("customDomains", customDomainInventory, (values, info) => {
      const paginationMatches = info === undefined ||
        isDeepStrictEqual(info, { page: 1, count: 0, per_page: 0, total_count: 0 }) ||
        (info?.count === 0 && info.page === 1 && [0, 1].includes(info.total_pages) &&
          (info.total_count === undefined || info.total_count === 0) &&
          (info.per_page === undefined || (Number.isSafeInteger(info.per_page) && info.per_page > 0)));
      return checkCollection(values, info, emptyArray(values) && paginationMatches);
    }, true),
  ]);
  requireBaseline(checks.every(check => check.status === "fulfilled" && check.value === true), reason);
}

function baselineVersionChecks(version, versionId, tag) {
  return {
    identity: version?.id === versionId,
    compatibility: version?.compatibility_date === compatibilityDate,
    entrypoint: version?.main_module === moduleName,
    tag: version?.annotations?.["workers/tag"] === tag,
    moduleRecord: isDeepStrictEqual(version?.modules, [inertModule]),
    bindings: emptyArray(version?.bindings),
    environment: version?.env === undefined || isDeepStrictEqual(version.env, {}),
    assets: version?.assets == null,
    urls: version?.urls === undefined || emptyArray(version.urls),
    cache: version?.cache_options === undefined || version.cache_options?.enabled === false,
  };
}

function summarizeBindingCount(bindings) {
  if (Array.isArray(bindings)) return bindings.length;
  return bindings === undefined ? "absent" : "invalid";
}

function summarizeVersion(observation, version, checks) {
  const module = Array.isArray(version?.modules) ? version.modules[0] : undefined;
  const bytes = typeof module?.content_base64 === "string" ? Buffer.from(module.content_base64, "base64") : undefined;
  Object.assign(observation, Object.fromEntries(Object.entries(checks)
    .map(([name, matches]) => [name, matches ? "expected" : "different"])), {
    moduleCount: Array.isArray(version?.modules) ? version.modules.length : version?.modules === undefined ? "absent" : "invalid",
    moduleBytes: bytes === undefined ? "absent-or-invalid" : bytes.equals(moduleBytes) ? "expected" : "different",
    moduleName: module?.name === moduleName ? "expected" : "different",
    moduleType: module?.content_type === inertModule.content_type ? "expected" : "different",
    moduleExtraFieldCount: Object.keys(module ?? {}).filter((field) => !Object.hasOwn(inertModule, field)).length,
    bindingCount: summarizeBindingCount(version?.bindings),
    environmentShape: version?.env === undefined ? "absent" : checks.environment ? "empty" : "invalid-or-nonempty",
  });
}

async function verifyOmittedVersionBindings(api, version, versionId, observation) {
  if (isDeepStrictEqual(version.env, {})) {
    observation.bindingProof = "version-environment";
    return;
  }

  const detail = { outcome: "not-read" };
  observation.scriptVersionBindings = detail;
  const { result } = await api(script + "/versions/" + versionId, "VERSION_UNCONFIRMED", { observation: detail });
  const identityMatches = result?.id === versionId;
  const bindings = result?.resources?.bindings;
  detail.identity = identityMatches ? "expected" : "different";
  detail.bindingCount = summarizeBindingCount(bindings);
  requireBaseline(identityMatches && emptyArray(bindings), "VERSION_UNCONFIRMED");
  observation.bindingProof = "script-version-bindings";
}

async function verifyActiveBaseline(api, request, {
  workerId, versionId, origin, versionTag, publishedReadback = false,
}, observation, ingressObservations) {
  const immutableWorker = workerInventory + "/" + workerId;
  const deploymentId = await readExactDeployment(api, versionId, publishedReadback);
  const { result: metadata } = await api(immutableWorker, "WORKER_METADATA_UNCONFIRMED");
  verifyWorkerMetadata(metadata, workerId, origin, true, "WORKER_METADATA_UNCONFIRMED");
  const { result: version } = await api(immutableWorker + "/versions/" + versionId + "?include=modules", "VERSION_UNCONFIRMED",
    { observation });
  const checks = baselineVersionChecks(version, versionId, versionTag);
  if (observation) summarizeVersion(observation, version, checks);
  const { bindings: explicitEmptyBindings, ...versionIdentityChecks } = checks;
  requireBaseline(Object.values(versionIdentityChecks).every(Boolean), "VERSION_UNCONFIRMED");
  if (publishedReadback && version.bindings === undefined) {
    await verifyOmittedVersionBindings(api, version, versionId, observation ?? {});
  } else {
    requireBaseline(explicitEmptyBindings, "VERSION_UNCONFIRMED");
  }

  await verifyIngressControls(api, ingressObservations);
  await verifyAnonymousDenial(request, origin, ingressObservations?.anonymous);
  requireBaseline(await readExactDeployment(api, versionId, publishedReadback) === deploymentId, "DEPLOYMENT_UNCONFIRMED");
  return deploymentId;
}

export async function bootstrapD1Baseline(input, adapters) {
  requireAuthority(input);
  await requireUniqueDispatch(adapters, input);

  const { accountId, origin, authoritySha256 } = input;
  const { request, record } = adapters;
  const api = createWorkerControl(adapters, input);
  const created = await runProviderWrite("metadata", authoritySha256, adapters, () => verifyWorkerAbsence(api, origin),
    () => api(workerInventory, "METADATA_CREATE_UNCONFIRMED", {
      method: "POST", body: { name: workerName, subdomain: closedFlags },
    }));
  const workerId = created.result?.id;
  verifyWorkerMetadata(created.result, workerId, origin, false, "METADATA_CREATE_UNCONFIRMED");
  const workerFingerprint = sha256(workerId);
  await record("metadata-created", { authoritySha256, workerFingerprint, workersDevEnabled: false, previewsEnabled: false });

  const immutableWorker = workerInventory + "/" + workerId;
  const versionTag = "d1-baseline-" + authoritySha256;
  const published = await runProviderWrite("version", authoritySha256, adapters, async () => {
    const reason = "WORKER_METADATA_UNCONFIRMED";
    const { result: versions, result_info: info, errors } = await api(immutableWorker + "/versions" + listPage, reason, { collection: true });
    requireBaseline((errors !== null || info !== undefined) &&
      completeList(versions, info, { allowOmittedTotalPages: true }) && versions.length === 0, reason);
    const { result: metadata } = await api(immutableWorker, reason);
    verifyWorkerMetadata(metadata, workerId, origin, false, reason);
  }, () => api(immutableWorker + "/versions?deploy=true", "VERSION_CREATE_UNCONFIRMED", {
    method: "POST", body: {
      annotations: { "workers/tag": versionTag }, main_module: moduleName, compatibility_date: compatibilityDate,
      modules: [inertModule], bindings: [], cache_options: { enabled: false },
    },
  }));
  const versionId = published.result?.id;
  requireBaseline(isWorkerUuid(versionId), "VERSION_CREATE_UNCONFIRMED");
  const versionFingerprint = sha256(versionId);
  await record("version-created", { authoritySha256, workerFingerprint, versionFingerprint, moduleSha256 });

  const deploymentId = await verifyActiveBaseline(api, request, { workerId, versionId, origin, versionTag });
  const result = { authoritySha256, accountFingerprint: sha256(accountId), workerFingerprint, versionFingerprint,
    deploymentFingerprint: sha256(deploymentId), moduleSha256, workersDevEnabled: false, previewsEnabled: false,
    bindingCount: 0, secretCount: 0, scheduleCount: 0, incomingReferenceCount: 0,
    independentIngressCheckRequired: true };
  await record("baseline-ready", result);
  return result;
}

export async function inspectPublishedD1Baseline(input, adapters) {
  requireReadbackAuthority(input);
  const { retainedAuthority, retainedWorker, retainedVersion, origin, accountId, authoritySha256 } = input;
  const request = (url, options) => {
    requireBaseline(options.method === "GET", "PUBLISHED_READ_REQUIRED");
    return adapters.request(url, options);
  };
  await requireUniqueDispatch({ request, record: adapters.record }, input);
  await adapters.verifyMain();

  const api = createWorkerControl({ request }, input);
  const reason = "PUBLISHED_IDENTITY_UNCONFIRMED";
  const workers = await readWorkerInventory(api, origin, reason);
  const workerId = workers.find(worker => worker.name === workerName)?.id;
  requireBaseline(isResourceId(workerId) && sha256(workerId) === retainedWorker, reason);
  const { deploymentId, versionId } = await readCurrentDeployment(api, reason, true);
  requireBaseline(sha256(versionId) === retainedVersion, reason);

  const versionReadback = { outcome: "not-read" };
  const ingressReadback = {
    subdomain: { outcome: "not-read" }, secrets: { outcome: "not-read" },
    schedules: { outcome: "not-read" }, customDomains: { outcome: "not-read" },
    anonymous: { root: { outcome: "not-read" }, health: { outcome: "not-read" } },
  };
  let failure;
  try {
    const verifiedDeployment = await verifyActiveBaseline(api, request, {
      workerId, versionId, origin, versionTag: "d1-baseline-" + retainedAuthority, publishedReadback: true,
    }, versionReadback, ingressReadback);
    requireBaseline(verifiedDeployment === deploymentId, reason);
  } catch (error) {
    if (!/^D1_BASELINE_[A-Z_]+$/u.test(error?.code ?? "")) throw error;
    failure = error.code;
  }
  const result = {
    authoritySha256, retainedAuthority, accountFingerprint: sha256(accountId),
    workerFingerprint: sha256(workerId), versionFingerprint: sha256(versionId), deploymentFingerprint: sha256(deploymentId),
    moduleSha256, controlPlaneVerified: failure === undefined, independentIngressCheckRequired: true,
    versionReadback, ingressReadback, ...(failure === undefined ? {} : { failure }),
  };
  await adapters.record("published-baseline-readback", result);
  return result;
}

function guardRemoteMain(revision, executablePath) {
  let result;
  try {
    result = execFileSync("git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"], {
      env: { PATH: executablePath, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
    }).trimEnd();
  } catch {
    requireBaseline(false, "MAIN_REVISION_INVALID");
  }
  requireBaseline(result === revision + "\trefs/heads/main", "MAIN_REVISION_INVALID");
}

async function bootstrapFromEnvironment(environment) {
  const { EXPECTED_REVISION: revision, GITHUB_RUN_ID: runId, RUNNER_TEMP: runner } = environment;
  requireBaseline(environment.GITHUB_REPOSITORY === repository && environment.GITHUB_REF === "refs/heads/main" &&
    environment.GITHUB_RUN_ATTEMPT === "1" && revisionPattern.test(revision) && environment.GITHUB_SHA === revision &&
    runIdPattern.test(runId) && typeof runner === "string" && isAbsolute(runner) && resolve(runner) === runner,
  "EXECUTION_INVALID");
  const input = { accountId: environment.D1_STAGING_ACCOUNT_ID, origin: environment.D1_STAGING_ORIGIN,
    token: environment.D1_WORKER_TOKEN, githubToken: environment.GITHUB_TOKEN,
    authoritySha256: environment.D1_BASELINE_AUTHORITY_SHA256, revision, runId };
  const retained = {
    retainedAuthority: environment.D1_RETAINED_AUTHORITY_SHA256 ?? "",
    retainedWorker: environment.D1_RETAINED_WORKER_SHA256 ?? "",
    retainedVersion: environment.D1_RETAINED_VERSION_SHA256 ?? "",
  };
  const readbackInput = Object.values(retained).some(Boolean) ? { ...input, ...retained } : undefined;
  if (readbackInput) requireReadbackAuthority(readbackInput);
  else requireAuthority(input);
  const directory = join(runner, "d1-staging-baseline");
  const receipts = join(directory, "receipts");
  await mkdir(directory, { mode: 0o700 });
  await mkdir(receipts, { mode: 0o700 });
  const adapters = {
    request: fetch,
    verifyMain: () => guardRemoteMain(revision, environment.PATH),
    record: (name, evidence) => writeFile(join(receipts, name + ".json"), JSON.stringify({
      schemaVersion: 1, revision, runId, workerName, ...evidence,
    }) + "\n", { mode: 0o600, flag: "wx" }),
  };
  const result = readbackInput ?
    await inspectPublishedD1Baseline(readbackInput, adapters) : await bootstrapD1Baseline(input, adapters);
  requireBaseline(!readbackInput || result.controlPlaneVerified === true, "PUBLISHED_READBACK_UNCONFIRMED");
  return { ok: true, ...result };
}

await runCertificationCli({
  moduleUrl: import.meta.url,
  parseArguments: args => args.length === 1 && args[0] === "bootstrap" ? args[0] : undefined,
  certify: () => bootstrapFromEnvironment(process.env),
  isCertificationError: error => /^D1_BASELINE_[A-Z_]+$/u.test(error?.code ?? ""),
});
