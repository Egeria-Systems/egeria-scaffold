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

function requireAuthority({ accountId, origin, revision, runId, token, authoritySha256 }) {
  requireBaseline(isResourceId(accountId) && originPattern.test(origin) && revisionPattern.test(revision) &&
    runIdPattern.test(runId) && typeof token === "string" && tokenPattern.test(token) && digestPattern.test(authoritySha256), "AUTHORITY_INVALID");
  const fields = [1, revision, workerName, accountId, workerName, origin, compatibilityDate, moduleSha256];
  requireBaseline(sha256(JSON.stringify(fields)) === authoritySha256, "AUTHORITY_INVALID");
}

async function requestJson(request, url, init, reason, collection = false) {
  try {
    const signal = AbortSignal.timeout(10_000);
    const response = await request(url, { ...init, redirect: "error", signal });
    if (collection && response.headers.has("link")) {
      void response.body?.cancel().catch(() => {});
      throw new Error();
    }
    return await readBoundedJson(response, url, signal);
  } catch {
    requireBaseline(false, reason);
  }
}

async function requireUniqueDispatch({ request }, { revision, runId }) {
  const query = new URLSearchParams({ event: "workflow_dispatch", head_sha: revision, per_page: "2" });
  const url = "https://api.github.com/repos/" + repository + "/actions/workflows/application-persistence-baseline.yml/runs?" + query;
  const payload = await requestJson(request, url, { method: "GET", headers: { Accept: "application/vnd.github+json" } },
    "DISPATCH_UNCONFIRMED", true);
  const [run] = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
  requireBaseline(payload?.total_count === 1 && payload.workflow_runs?.length === 1 &&
    String(run?.id) === runId && run.run_attempt === 1 && run.head_sha === revision && run.head_branch === "main" &&
    run.event === "workflow_dispatch" && run.path === workflowPath, "DISPATCH_UNCONFIRMED");
}

function createWorkerControl({ request }, { accountId, token }) {
  const base = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
  return async (path, reason, { method = "GET", body, collection = false } = {}) => {
    const envelope = await requestJson(request, base + path, {
      method,
      headers: { Accept: "application/json", Authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, reason, collection);
    const metadataRequest = path === workerInventory || path.startsWith(workerInventory + "/") ||
      path.startsWith(workerInventory + "?");
    const errors = envelope?.errors;
    const noErrors = errors === undefined || emptyArray(errors) || (metadataRequest && errors === null);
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

async function verifyWorkerAbsence(api, origin) {
  const reason = "WORKER_ABSENCE_UNCONFIRMED";
  const { result: account } = await api("/workers/subdomain", reason);
  requireBaseline(origin === "https://" + workerName + "." + account?.subdomain + ".workers.dev", reason);
  const { result: workers, result_info: info } = await api(workerInventory + listPage, reason, { collection: true });
  requireBaseline(info !== undefined && completeList(workers, info, { allowOmittedTotalPages: true }) &&
    workers.every(worker => typeof worker?.name === "string" && worker.name.trim() === worker.name &&
      worker.name.length > 0 && worker.name !== workerName && isResourceId(worker.id)) &&
    new Set(workers.map(worker => worker.name)).size === workers.length &&
    new Set(workers.map(worker => worker.id)).size === workers.length, reason);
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

async function readExactDeployment(api, versionId) {
  const reason = "DEPLOYMENT_UNCONFIRMED";
  const { result, result_info: info } = await api(script + "/deployments" + listPage, reason, { collection: true });
  const deployments = result?.deployments;
  requireBaseline(completeList(deployments, info) && deployments.length === 1, reason);
  const [active] = deployments;
  requireBaseline(isWorkerUuid(active?.id) && active.strategy === "percentage" &&
    Number.isFinite(Date.parse(active.created_on)) &&
    isDeepStrictEqual(active.versions, [{ version_id: versionId, percentage: 100 }]), reason);
  return active.id;
}

async function verifyAnonymousDenial(request, origin) {
  for (const path of ["/", "/api/health"]) {
    let status;
    try {
      const response = await request(origin + path, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000) });
      status = response.status;
      void response.body?.cancel().catch(() => {});
    } catch {
      requireBaseline(false, "INGRESS_UNCONFIRMED");
    }
    requireBaseline([401, 403, 404].includes(status), "INGRESS_UNCONFIRMED");
  }
}

async function verifyActiveBaseline(api, request, { workerId, versionId, origin, versionTag }) {
  const immutableWorker = workerInventory + "/" + workerId;
  const deploymentId = await readExactDeployment(api, versionId);
  const { result: metadata } = await api(immutableWorker, "WORKER_METADATA_UNCONFIRMED");
  verifyWorkerMetadata(metadata, workerId, origin, true, "WORKER_METADATA_UNCONFIRMED");
  const { result: version } = await api(immutableWorker + "/versions/" + versionId + "?include=modules", "VERSION_UNCONFIRMED");
  requireBaseline(version?.id === versionId && version.compatibility_date === compatibilityDate && version.main_module === moduleName &&
    version.annotations?.["workers/tag"] === versionTag && isDeepStrictEqual(version.modules, [inertModule]) &&
    emptyArray(version.bindings) && (version.env === undefined || isDeepStrictEqual(version.env, {})) &&
    version.assets == null && (version.urls === undefined || emptyArray(version.urls)) &&
    (version.cache_options === undefined || version.cache_options?.enabled === false), "VERSION_UNCONFIRMED");

  const reason = "INGRESS_UNCONFIRMED";
  const [flags, secrets, schedule, domains] = await Promise.all([
    api(script + "/subdomain", reason),
    api(script + "/secrets", reason, { collection: true }),
    api(script + "/schedules", reason, { collection: true }),
    api("/workers/domains?" + new URLSearchParams({ service: workerName }), reason, { collection: true }),
  ]);
  const domainInfo = domains.result_info;
  requireBaseline(isDeepStrictEqual(flags.result, closedFlags) &&
    emptyArray(secrets.result) && completeList(secrets.result, secrets.result_info) &&
    emptyArray(schedule.result?.schedules) && completeList(schedule.result.schedules, schedule.result_info) &&
    emptyArray(domains.result) && (domainInfo === undefined ||
      (domainInfo?.count === 0 && domainInfo.page === 1 && [0, 1].includes(domainInfo.total_pages))), reason);
  await verifyAnonymousDenial(request, origin);
  requireBaseline(await readExactDeployment(api, versionId) === deploymentId, "DEPLOYMENT_UNCONFIRMED");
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
    token: environment.D1_WORKER_TOKEN, authoritySha256: environment.D1_BASELINE_AUTHORITY_SHA256, revision, runId };
  requireAuthority(input);
  const directory = join(runner, "d1-staging-baseline");
  const receipts = join(directory, "receipts");
  await mkdir(directory, { mode: 0o700 });
  await mkdir(receipts, { mode: 0o700 });
  const result = await bootstrapD1Baseline(input, {
    request: fetch,
    verifyMain: () => guardRemoteMain(revision, environment.PATH),
    record: (name, evidence) => writeFile(join(receipts, name + ".json"), JSON.stringify({
      schemaVersion: 1, revision, runId, workerName, ...evidence,
    }) + "\n", { mode: 0o600, flag: "wx" }),
  });
  return { ok: true, ...result };
}

await runCertificationCli({
  moduleUrl: import.meta.url,
  parseArguments: args => args.length === 1 && args[0] === "bootstrap" ? args[0] : undefined,
  certify: () => bootstrapFromEnvironment(process.env),
  isCertificationError: error => /^D1_BASELINE_[A-Z_]+$/u.test(error?.code ?? ""),
});
