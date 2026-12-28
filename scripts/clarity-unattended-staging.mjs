import { execFile } from "node:child_process";
import { appendFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { readAnalyticsCertificationWorkerDeployment } from "./analytics-certification-provider-receipt.mjs";
import { readBoundedJson, requestQueueControlOnce } from "./background-job-delivery-staging-provider.mjs";
import { verifyCalendlyAnonymousDenial, verifyCalendlyStagingReadiness } from "./booking-calendly-staging.mjs";
import { readClarityBrowserReceipt, writeClarityPreparationProof } from "./clarity-staging.mjs";
import {
  createObservabilityStagingWorker, readGitHubEvidence, requireObservabilityStagingOrigin,
  selectObservabilityStagingArtifact,
} from "./observability-staging-worker.mjs";
import {
  admissionArtifact, approvedStandingGrant, closureArtifact, completeRows, grantVariable, isDigest, isRecord, isUuid,
  noEffectArtifact, positiveId, priorEvidenceKind, priorStandingRuns, qualityWorkflow, readStandingDispatch,
  requireBudget, requireCompiled, requireCredentialLifetime, requireEligibleMain, requireQuality, requireRules,
  requireRun, requireStanding, requireStandingEnvironment, requireStandingWorkflow, sha256, standingDigest,
  standingEnvironment, standingFailure, standingLease, standingRef, standingRepository, standingWorker, standingWorkflow, standingWorkflowPath,
  uploadRunwayMilliseconds, uploadWatchdogMilliseconds,
} from "./lib/clarity-standing-admission.mjs";

const execute = promisify(execFile);
const environmentPath = "environments/" + standingEnvironment;
const workflowPath = "actions/workflows/" + standingWorkflow;
const runsPath = workflowPath + "/runs?per_page=100";
const repositoryUrl = "https://api.github.com/repos/" + standingRepository + "/";
const cloudflareUrl = "https://api.cloudflare.com/client/v4";
const requestMilliseconds = 10_000;
const githubResponseBytes = 2 * 1024 * 1024;
const nativeVersion = "4.148.0";
const uploadConfirmationArtifact = "clarity-standing-activation-intent";
const openingArtifact = "clarity-standing-opening-intent";
const verifierSecret = "CLARITY_STANDING_WORKER_READ";
const safeToken = value => typeof value === "string" && /^[!-~]{16,512}$/u.test(value);

function digestOrRefuse(source) {
  requireStanding(source?.type === "file" && source.path === standingWorkflowPath && source.encoding === "base64" &&
    typeof source.content === "string" && Number.isSafeInteger(source.size) && source.size > 0 &&
    source.size <= 256 * 1024, "WORKFLOW_UNVERIFIED");
  const content = Buffer.from(source.content, "base64");
  requireStanding(content.length === source.size, "WORKFLOW_UNVERIFIED");
  return sha256(content);
}

async function readGitHubJson(response, url, signal) {
  const contentLength = response.headers.get("content-length");
  const mimeType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
      !response.body || mimeType !== "application/json" ||
      (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > githubResponseBytes))) {
    void response.body?.cancel().catch(() => {});
    throw standingFailure("GITHUB_READ_UNVERIFIED");
  }
  const chunks = [];
  let bytes = 0;
  await response.body.pipeTo(new WritableStream({
    write(chunk) {
      bytes += chunk.byteLength;
      requireStanding(bytes <= githubResponseBytes, "GITHUB_READ_UNVERIFIED");
      chunks.push(chunk);
    },
  }), { signal });
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

function githubReader(token, fetcher) {
  requireStanding(token === undefined || safeToken(token), "GITHUB_CREDENTIAL_UNVERIFIED");
  const headers = { Accept: "application/vnd.github+json" };
  if (token !== undefined) headers.Authorization = "Bearer " + token;
  return async path => {
    const url = repositoryUrl + path;
    const signal = AbortSignal.timeout(requestMilliseconds);
    try {
      return await readGitHubJson(await fetcher(url, { headers, redirect: "error", signal }), url, signal);
    } catch {
      throw standingFailure("GITHUB_READ_UNVERIFIED");
    }
  };
}

async function hostedEnvironment(read) {
  const [environment, branches] = await Promise.all([
    read(environmentPath), read(environmentPath + "/deployment-branch-policies?per_page=100"),
  ]);
  return requireStandingEnvironment(environment, branches);
}

function verifierSlotSha256(updatedAt) {
  const epoch = typeof updatedAt === "string" ? Date.parse(updatedAt) : NaN;
  requireStanding(positiveId(epoch), "CREDENTIALS_UNVERIFIED");
  return sha256(String(epoch));
}

async function requireAdmittedVerifier(env, transport, expected) {
  requireStanding(safeToken(env.STANDING_ENVIRONMENT_READ), "GITHUB_CREDENTIAL_UNVERIFIED");
  const readPrivate = githubReader(env.STANDING_ENVIRONMENT_READ, transport.fetch);
  const [id, inventory] = await Promise.all([
    hostedEnvironment(githubReader(undefined, transport.fetch)), readPrivate(environmentPath + "/secrets?per_page=100"),
  ]);
  requireStanding(String(id) === env.STANDING_ENVIRONMENT_ID, "ENVIRONMENT_UNVERIFIED");
  const slots = completeRows(inventory, "secrets").filter(slot => slot?.name === verifierSecret);
  requireStanding(slots.length === 1 && verifierSlotSha256(slots[0].updated_at) === expected, "CREDENTIALS_UNVERIFIED");
}

export async function readCurrentStanding(read, readPrivate, revision, {
  workflowSha256, expectedGrantSha256, observedEnvironment, clock = Date.now,
} = {}) {
  const variable = await readPrivate(environmentPath + "/variables/" + grantVariable);
  const approved = approvedStandingGrant(variable, clock());
  const { grant, grantSha256 } = approved;
  requireStanding(expectedGrantSha256 === undefined || expectedGrantSha256 === grantSha256, "GRANT_CHANGED");
  requireStanding(grant.revision === revision, "REVISION_CHANGED");
  const [definition, source, signed, qualityDefinition, qualityRun, qualityJobs, workflowRuns] = await Promise.all([
    read(workflowPath),
    workflowSha256 === undefined ? read("contents/" + standingWorkflowPath + "?ref=" + revision) : undefined,
    read("git/commits/" + revision),
    read("actions/workflows/" + qualityWorkflow),
    read("actions/runs/" + grant.qualityRunId),
    read("actions/runs/" + grant.qualityRunId + "/attempts/1/jobs?per_page=100"),
    read(runsPath),
  ]);
  requireStandingWorkflow(grant, definition, workflowSha256 ?? digestOrRefuse(source));
  requireQuality(grant, { qualityDefinition, qualityRun, qualityJobs });
  requireStanding(isRecord(signed), "REVISION_UNSIGNED");
  const now = clock();
  await requireCurrentControls(read, readPrivate, grant, {
    signed, observedEnvironment, clock, until: now + (grant.activeSeconds + grant.closureSeconds) * 1_000,
  });
  return { ...approved, workflowRuns };
}

async function requireCurrentControls(read, readPrivate, grant, { signed, observedEnvironment, clock, until }) {
  const [environmentId, rules, secrets] = await Promise.all([
    hostedEnvironment(read), read("rules/branches/main"), readPrivate(environmentPath + "/secrets?per_page=100"),
  ]);
  if (signed) requireEligibleMain(grant, await read("git/ref/heads/main"), signed);
  requireStanding(environmentId === grant.environmentId &&
    (observedEnvironment === undefined || observedEnvironment === environmentId), "ENVIRONMENT_UNVERIFIED");
  requireRules(grant, rules, until);
  requireCredentialLifetime(grant, secrets, until);
  requireBudget(grant, clock(), until);
}

async function readBoundedFile(path, maximum = 16_384) {
  const state = await lstat(path);
  requireStanding(state.isFile() && state.size > 0 && state.size <= maximum, "EVIDENCE_UNVERIFIED");
  const bytes = await readFile(path);
  requireStanding(bytes.length === state.size, "EVIDENCE_UNVERIFIED");
  return bytes;
}

function fileJournal(directory) {
  return {
    async write(name, value) {
      await writeFile(join(directory, name + ".json"), JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
    },
    async read(name) {
      return JSON.parse(await readBoundedFile(join(directory, name + ".json")));
    },
    async exists(name) {
      try {
        await lstat(join(directory, name + ".json"));
        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    },
  };
}

function targetOf(env, grant) {
  const { STANDING_WORKER_ACCOUNT: accountId, NEXT_PUBLIC_SITE_URL: origin, MICROSOFT_CLARITY_PROJECT_ID: project } = env;
  requireStanding(typeof accountId === "string" && /^[a-f0-9]{32}$/u.test(accountId) &&
    typeof project === "string" && /^[a-z0-9]{8,32}$/u.test(project) && typeof origin === "string",
  "TARGET_UNVERIFIED");
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const targetSha256 = standingDigest([sha256(accountId), sha256(origin), sha256(project), standingWorker]);
  if (grant) {
    requireStanding(sha256(accountId) === grant.target.accountSha256 && sha256(origin) === grant.target.originSha256 &&
      sha256(project) === grant.target.projectSha256, "TARGET_UNVERIFIED");
  }
  return { accountId, origin, hostname, targetSha256 };
}

function approvedTargetDigest(target) {
  return standingDigest([target.accountSha256, target.originSha256, target.projectSha256, standingWorker]);
}

function snapshotSha256(worker) {
  return standingDigest([worker.deploymentId, worker.versionId]);
}

function workerIdentity(target, worker, revision) {
  return { headSha: revision, environment: standingWorker, hostname: target.hostname, identityKnown: true, worker };
}

function checkWriterToken(token) {
  requireStanding(safeToken(token), "WORKER_CREDENTIAL_UNVERIFIED");
}

async function requireEmptyWorkerTopology(target, token, transport, deadline = Infinity) {
  requireStanding(safeToken(token), "WORKER_CREDENTIAL_UNVERIFIED");
  const workers = "/accounts/" + target.accountId + "/workers";
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  const zonesPath = "/zones?account.id=" + target.accountId + "&page=1&per_page=20";
  const zoneFailure = "ZONE_INVENTORY_UNVERIFIED";
  const internalZoneFailure = "INTERNAL_ZONE_INVENTORY_UNVERIFIED";
  const domainFailure = "DOMAIN_INVENTORY_UNVERIFIED";
  const scheduleFailure = "SCHEDULE_INVENTORY_UNVERIFIED";

  async function readInventory(path, failure) {
    const url = cloudflareUrl + path;
    const timeRemaining = deadline - transport.clock();
    requireStanding(timeRemaining > 0, "WINDOW_UNAVAILABLE");
    const signal = AbortSignal.timeout(Math.min(requestMilliseconds, timeRemaining));
    try {
      const response = await transport.fetch(url, { headers, redirect: "error", signal });
      const page = await readBoundedJson(response, url, signal);
      requireStanding(page?.success === true && !response.headers.has("link") &&
        (page.errors === undefined || page.errors === null || isDeepStrictEqual(page.errors, [])) &&
        page.cursor === undefined && page.result_info?.cursor === undefined && page.result_info?.cursors === undefined, failure);
      return page;
    } catch {
      throw standingFailure(failure);
    }
  }

  function requireEmpty(items, page, failure, nonempty) {
    requireStanding(Array.isArray(items), failure);
    requireStanding(items.length === 0, nonempty);
    requireStanding(page === undefined || (page?.page === 1 && page.count === 0 &&
      (page.total_count === undefined || page.total_count === 0) &&
      (page.total_pages === undefined || page.total_pages === 0 || page.total_pages === 1)), failure);
  }

  function requireNoZones(inventory, failure) {
    requireEmpty(inventory.result, inventory.result_info, failure, "ACCOUNT_ZONE_PRESENT");
    requireStanding(inventory.result_info?.total_count === 0, failure);
  }

  const [zones, internalZones, domains, schedules] = await Promise.all([
    readInventory(zonesPath, zoneFailure),
    // The default Cloudflare inventory excludes internal zones.
    readInventory(zonesPath + "&type=internal", internalZoneFailure),
    readInventory(workers + "/domains?service=" + standingWorker, domainFailure),
    readInventory(workers + "/scripts/" + standingWorker + "/schedules", scheduleFailure),
  ]);
  requireNoZones(zones, zoneFailure);
  requireNoZones(internalZones, internalZoneFailure);
  requireEmpty(domains.result, domains.result_info, domainFailure, "WORKER_DOMAIN_PRESENT");
  requireEmpty(schedules.result?.schedules, schedules.result_info, scheduleFailure, "WORKER_SCHEDULE_PRESENT");
}

function interruptedControlRead(error) {
  return error?.name === "TimeoutError" || [
    "ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
  ].includes(error?.cause?.code ?? error?.code);
}

function workerControl(target, token, revision, transport, { beforeWrite, writeDeadline, closeReadDeadline } = {}) {
  checkWriterToken(token);
  const account = cloudflareUrl + "/accounts/" + target.accountId + "/workers";
  const script = account + "/scripts/" + standingWorker;
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  let routeGuardError;
  let preDisableDeadline = closeReadDeadline;
  let readRetryAvailable = closeReadDeadline !== undefined;

  function controlReadMilliseconds() {
    if (preDisableDeadline === undefined) return requestMilliseconds;
    return Math.min(requestMilliseconds, preDisableDeadline - transport.clock() - requestMilliseconds);
  }

  function takeReadRetry() {
    if (!readRetryAvailable || preDisableDeadline === undefined || controlReadMilliseconds() < requestMilliseconds) return false;
    readRetryAvailable = false;
    return true;
  }

  async function readControl(url, requestHeaders) {
    function readOnce() {
      const milliseconds = controlReadMilliseconds();
      requireStanding(milliseconds > 0, "WINDOW_UNAVAILABLE");
      return transport.fetch(url, { headers: requestHeaders, redirect: "error", signal: AbortSignal.timeout(milliseconds) });
    }

    let response;
    try {
      response = await readOnce();
    } catch (error) {
      if (!interruptedControlRead(error) || !takeReadRetry()) throw error;
      return readOnce();
    }
    if (![500, 502, 503, 504].includes(response.status) || response.headers.has("retry-after") || !takeReadRetry()) return response;
    void response.body?.cancel().catch(() => {});
    return readOnce();
  }

  async function request(url, options = {}) {
    requireStanding(url.startsWith(account + "/") && !URL.parse(url)?.searchParams.has("cursor"), "TARGET_UNVERIFIED");
    const isWrite = options.method !== undefined && options.method !== "GET";
    if (!isWrite) return readControl(url, options.headers ?? headers);
    requireStanding(typeof beforeWrite === "function" && options.method === "POST" &&
      (url === script + "/deployments" || url === script + "/subdomain"), "EFFECT_INELIGIBLE");
    preDisableDeadline = undefined;
    try {
      await beforeWrite();
    } catch (error) {
      routeGuardError = error;
      throw error;
    }
    const remaining = writeDeadline() - transport.clock();
    requireStanding(remaining >= requestMilliseconds, "WINDOW_UNAVAILABLE");
    const wireSignal = AbortSignal.timeout(requestMilliseconds);
    const response = await transport.sendOnce(url, { ...options, signal: wireSignal });
    const payload = await readBoundedJson(response, url, wireSignal);
    return { ok: true, json: async () => payload };
  }

  async function envelope(url, options) {
    const response = await request(url, options);
    const payload = await response.json();
    requireStanding(response.ok && payload?.success === true &&
      (payload.errors === undefined || payload.errors === null || isDeepStrictEqual(payload.errors, [])),
    "WORKER_UNVERIFIED");
    if (url.includes("?")) requireStanding(!response.headers?.has("link"), "WORKER_INVENTORY_UNVERIFIED");
    return payload;
  }
  async function result(url, options) {
    return (await envelope(url, options)).result;
  }

  const workerAdapter = createObservabilityStagingWorker({
    origin: target.origin, revision, accountId: target.accountId, deploymentToken: token,
    controlPlaneFetch: request, deploymentMetadataOnly: true,
  });

  async function runRoute(operation) {
    try {
      await operation();
    } catch (error) {
      throw routeGuardError ?? error;
    }
  }

  async function active() {
    const subdomain = await result(account + "/subdomain");
    requireStanding(target.hostname === standingWorker + "." + subdomain?.subdomain + ".workers.dev", "TARGET_UNVERIFIED");
    const deployments = await result(script + "/deployments");
    return readAnalyticsCertificationWorkerDeployment({ success: true, result: deployments });
  }

  async function settings(expected) {
    const [current, service] = await Promise.all([
      result(script + "/script-settings"), result(account + "/services/" + standingWorker),
    ]);
    const nativeTags = ["cf:service=clarity-certification-local", "cf:environment=staging"];
    requireStanding(isRecord(current) && standingDigest(current) === expected &&
      isDeepStrictEqual(current.tags, nativeTags) &&
      isDeepStrictEqual(service?.default_environment?.script?.tags, nativeTags) &&
      ["wrangler", "api"].includes(service.default_environment.script.last_deployed_from),
    "SETTINGS_UNVERIFIED");
  }

  async function readVersions() {
    const { result: versions, result_info: page } = await envelope(script + "/versions?page=1&per_page=100");
    const { items } = versions ?? {};
    requireStanding(Array.isArray(items) && items.length > 0 && items.length < 100 &&
      (page === undefined || (page?.page === 1 && page.count === items.length &&
        (page.total_count === undefined || page.total_count === items.length) &&
        (page.total_pages === undefined || page.total_pages === 1))) && !versions.cursor &&
      items.every(item => isUuid(item?.id) && Number.isSafeInteger(item.number)) &&
      new Set(items.map(item => item.id)).size === items.length, "VERSION_UNVERIFIED");
    return items;
  }

  return {
    async readClosed(expectedSettings) {
      const worker = await active();
      await workerAdapter.verifyParked(worker);
      if (expectedSettings !== undefined) await settings(expectedSettings);
      const anonymousStatus = await verifyCalendlyAnonymousDenial(target.origin, transport.fetch);
      return { worker, anonymousStatus };
    },
    async requireBaseline(expected, expectedSettings) {
      const { worker } = await this.readClosed(expectedSettings);
      requireStanding(snapshotSha256(worker) === expected, "BASELINE_CHANGED");
      return worker;
    },
    async versionInventorySha256(prior) {
      const versions = await readVersions();
      requireStanding(versions.some(version => version.id === prior.versionId), "VERSION_UNVERIFIED");
      return standingDigest(versions.map(version => version.id).sort());
    },
    async requireUploadedVersion(versionId, tag, prior, expectedInventory) {
      const items = await readVersions();
      const matches = items.filter(version => version.annotations?.["workers/tag"] === tag);
      const previousIds = items.filter(version => version.id !== versionId).map(version => version.id).sort();
      requireStanding(matches.length === 1 && matches[0].id === versionId && versionId !== prior.versionId &&
        standingDigest(previousIds) === expectedInventory, "VERSION_UNVERIFIED");
      const version = await result(account + "/workers/" + standingWorker + "/versions/" + versionId);
      requireStanding(version?.id === versionId && version.annotations?.["workers/tag"] === tag &&
        Array.isArray(version.bindings) && version.bindings.every(binding =>
          (binding?.type === "plain_text" && binding.name === "APPLICATION_ENVIRONMENT" && binding.text === "staging") ||
          (binding?.type === "version_metadata" && binding.name === "CF_VERSION_METADATA") ||
          (binding?.type === "assets" && binding.name === "ASSETS")), "VERSION_UNVERIFIED");
    },
    async activate(versionId) {
      const response = await result(script + "/deployments", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: versionId, percentage: 100 }] }),
      });
      requireStanding(isUuid(response?.id) && response.strategy === "percentage" && response.versions?.length === 1 &&
        response.versions[0].version_id === versionId && response.versions[0].percentage === 100, "ACTIVATION_UNVERIFIED");
      return response.id;
    },
    open: worker => runRoute(() => workerAdapter.openRetainedDocuments(workerIdentity(target, worker, revision))),
    async contain(worker, { openingAttempted, alreadyAttempted }) {
      requireStanding(isDeepStrictEqual(await active(), worker), "CLOSURE_UNVERIFIED");
      const route = await result(script + "/subdomain");
      requireStanding(typeof route?.enabled === "boolean" && route.previews_enabled === false, "CLOSURE_UNVERIFIED");
      if (!openingAttempted) {
        requireStanding(!route.enabled, "CLOSURE_UNCERTAIN");
        return;
      }
      requireStanding(!alreadyAttempted, "CLOSURE_UNCERTAIN");
      await runRoute(() => workerAdapter.close(workerIdentity(target, worker, revision)));
    },
  };
}

async function requireCurrentAuthority(read, readPrivate, dispatch, clock) {
  const [main, variable] = await Promise.all([
    read("git/ref/heads/main"), readPrivate(environmentPath + "/variables/" + grantVariable),
  ]);
  requireStanding(main?.ref === standingRef && main.object?.type === "commit" && main.object.sha === dispatch.revision,
    "REVISION_CHANGED");
  const { grantSha256 } = approvedStandingGrant(variable, clock());
  requireStanding(grantSha256 === dispatch.grantSha256, "GRANT_CHANGED");
}

function custodyLabel(dispatch) {
  return {
    runId: dispatch.id, runNumber: dispatch.number, revision: dispatch.revision,
    grantSha256: dispatch.grantSha256, intentSha256: dispatch.intentSha256,
  };
}

function sameDispatch(dispatch, record) {
  return isRecord(record) && Object.entries(custodyLabel(dispatch)).every(([name, value]) => record[name] === value);
}

function priorRecordMatches(run, record) {
  return record?.runId === run.id && record.runNumber === run.run_number && record.revision === run.head_sha &&
    isDigest(record.grantSha256) && isDigest(record.intentSha256) &&
    run.display_title === "Clarity standing " + record.grantSha256 + " " + record.intentSha256;
}

async function readPriorClosure(grant, prior, read, archives, clock) {
  const inspection = await Promise.all(prior.map(async run => {
    const path = "actions/runs/" + run.id;
    const [definition, jobs] = await Promise.all([
      read("contents/" + standingWorkflowPath + "?ref=" + run.head_sha),
      read(path + "/attempts/1/jobs?per_page=100"),
    ]);
    requireStanding(digestOrRefuse(definition) === grant.workflowSha256, "CUSTODY_UNVERIFIED");
    const disposition = priorEvidenceKind(run, jobs);
    if (disposition === "unstarted") return;
    const name = disposition === "closed" ? closureArtifact : noEffectArtifact;
    const inventory = await read(path + "/artifacts?name=" + name + "&per_page=100");
    const artifact = selectObservabilityStagingArtifact(inventory, run, name);
    const digest = artifact.digest?.slice("sha256:".length);
    requireStanding(artifact.digest === "sha256:" + digest && isDigest(digest) &&
      Date.parse(artifact.expires_at) > clock(), "CUSTODY_UNVERIFIED");
    const receipt = await archives.readArtifact(run, name, disposition === "closed" ? "closure.json" : "no-effect.json",
      false, artifact.id, digest);
    requireStanding(priorRecordMatches(run, receipt), "CUSTODY_UNVERIFIED");
    if (disposition === "no-effect") {
      requireStanding(receipt.outcome === "no-provider-effect", "CUSTODY_UNVERIFIED");
      return;
    }
    const admissionInventory = await read(path + "/artifacts?name=" + admissionArtifact + "&per_page=100");
    const admission = selectObservabilityStagingArtifact(admissionInventory, run, admissionArtifact);
    requireStanding(typeof admission.digest === "string" && admission.digest.startsWith("sha256:"), "CUSTODY_UNVERIFIED");
    const marker = await archives.readArtifact(run, admissionArtifact, "admission.json", false, admission.id, admission.digest.slice(7));
    requireStanding(priorRecordMatches(run, marker) && receipt.admissionSha256 === standingDigest(marker) &&
      receipt.outcome === "independently-closed" && receipt.targetSha256 === approvedTargetDigest(grant.target) &&
      marker.targetSha256 === receipt.targetSha256 && receipt.intentSha256 !== grant.intentSha256 && isDigest(receipt.workerSha256) &&
      [401, 403].includes(receipt.anonymousStatus), "CUSTODY_UNVERIFIED");
    return { number: run.run_number, workerSha256: receipt.workerSha256 };
  }));
  const latest = inspection.filter(Boolean).sort((left, right) => right.number - left.number)[0];
  requireStanding(!latest || latest.workerSha256 === grant.target.baselineSha256, "CUSTODY_UNVERIFIED");
}

function privateProcessEnvironment(env) {
  return Object.fromEntries(["PATH", "HOME", "TMPDIR", "PNPM_HOME", "CI"].filter(key => env[key] !== undefined)
    .map(key => [key, env[key]]));
}

function preparedConfiguration(value) {
  const common = ["$schema", "name", "main", "compatibility_date", "compatibility_flags", "assets", "observability",
    "version_metadata", "vars", "env"];
  const staging = ["name", "vars", "version_metadata", "workers_dev", "preview_urls", "assets"];
  const assets = { directory: ".open-next/assets", binding: "ASSETS" };
  requireStanding(isRecord(value) && Object.keys(value).every(key => common.includes(key)) &&
    value.name === "clarity-certification-local" && value.main === ".open-next/worker.js" &&
    isDeepStrictEqual(value.assets, assets) && isDeepStrictEqual(value.version_metadata, { binding: "CF_VERSION_METADATA" }) &&
    isRecord(value.env?.staging) && Object.keys(value.env.staging).every(key => staging.includes(key)) &&
    value.env.staging.name === "clarity-certification-staging" &&
    value.env.staging.workers_dev === false && value.env.staging.preview_urls === false &&
    isDeepStrictEqual(value.env.staging.assets, assets) &&
    isDeepStrictEqual(value.env.staging.vars, { APPLICATION_ENVIRONMENT: "staging" }) &&
    isDeepStrictEqual(value.env.staging.version_metadata, { binding: "CF_VERSION_METADATA" }), "ARTIFACT_UNVERIFIED");
}

async function requirePrepared(env, dispatch, transport, journal) {
  const directory = join(env.RUNNER_TEMP, "clarity-certification", "project");
  const web = join(directory, "apps", "web");
  requireStanding(env.CERTIFICATION_ROOT === directory && /^[a-f0-9]{40}$/u.test(env.GENERATED_REVISION ?? "") &&
    Object.hasOwn(env, "GITHUB_WORKSPACE") && isAbsolute(env.GITHUB_WORKSPACE), "ARTIFACT_UNVERIFIED");
  const proof = await journal.read("prepared-candidate");
  const preview = readClarityBrowserReceipt(await journal.read("preview-journey"), "controlled");
  const manifest = await readBoundedFile(join(web, ".open-next", "prepared-artifact.json"), 1024 * 1024);
  requireStanding(proof?.runId === dispatch.id && proof.scopeSha256 === dispatch.grantSha256 &&
    proof.builder?.revision === dispatch.revision && proof.generated?.revision === env.GENERATED_REVISION &&
    proof.preparedManifestSha256 === sha256(manifest) &&
    proof.configurationSha256 === sha256(JSON.stringify({ target: "staging", origin: env.NEXT_PUBLIC_SITE_URL,
      enabled: "true", project: env.MICROSOFT_CLARITY_PROJECT_ID })) &&
    preview?.mode === "controlled", "ARTIFACT_UNVERIFIED");
  const configuration = join(web, "wrangler.jsonc");
  preparedConfiguration(JSON.parse(await readBoundedFile(configuration)));
  requireStanding(!await fileJournal(join(web, ".wrangler", "deploy")).exists("config"), "ARTIFACT_UNVERIFIED");

  const commandEnv = { ...privateProcessEnvironment(env), GITHUB_WORKSPACE: env.GITHUB_WORKSPACE, GITHUB_REF: env.GITHUB_REF,
    GITHUB_SHA: dispatch.revision, EXPECTED_REVISION: dispatch.revision };
  await transport.execute("pnpm", ["--dir", web, "run", "check:prepared-artifact", "verify", "staging",
    dispatch.revision, "--builder-generated=" + env.GENERATED_REVISION], {
    env: commandEnv, encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024,
  });
  const { stdout } = await transport.execute("pnpm", ["--dir", web, "exec", "wrangler", "--version"], {
    env: { ...privateProcessEnvironment(env), WRANGLER_SEND_METRICS: "false" }, encoding: "utf8", timeout: 10_000, maxBuffer: 8_192,
  });
  requireStanding(stdout.trim() === nativeVersion, "WRANGLER_UNVERIFIED");
  return { web, configuration };
}

async function nativeUpload(env, target, prepared, tag, transport, forwardUntil) {
  requireStanding(transport.clock() + uploadRunwayMilliseconds <= forwardUntil, "WINDOW_UNAVAILABLE");
  try {
    const { stdout } = await transport.execute("timeout", ["--kill-after=5s", "175s", "pnpm", "--dir", prepared.web, "exec",
      "wrangler", "versions", "upload", "--config", prepared.configuration, "--env", "staging", "--name", standingWorker,
      "--tag", tag, "--x-provision=false", "--x-auto-create=false"], {
      env: { ...privateProcessEnvironment(env), CLOUDFLARE_ACCOUNT_ID: target.accountId,
        CLOUDFLARE_API_TOKEN: env.STANDING_WORKER_WRITE, CLOUDFLARE_API_BASE_URL: cloudflareUrl,
        WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(env.RUNNER_TEMP, "clarity-staging", "wrangler-upload.log"), NO_COLOR: "1" },
      encoding: "utf8", timeout: uploadWatchdogMilliseconds, maxBuffer: 512 * 1024,
    });
    const versions = [...stdout.matchAll(/^Worker Version ID: ([a-f0-9-]+)\s*$/gmu)];
    requireStanding(versions.length === 1 && isUuid(versions[0][1]), "UPLOAD_UNCERTAIN");
    return versions[0][1];
  } catch {
    throw standingFailure("UPLOAD_UNCERTAIN");
  }
}

async function exportApprovedTarget(env, dispatch, transport, mask) {
  requireStanding(safeToken(env.STANDING_ENVIRONMENT_READ), "GITHUB_CREDENTIAL_UNVERIFIED");
  const readPrivate = githubReader(env.STANDING_ENVIRONMENT_READ, transport.fetch);
  const observedEnvironment = Number(env.STANDING_ENVIRONMENT_ID);
  requireStanding(positiveId(observedEnvironment) && String(observedEnvironment) === env.STANDING_ENVIRONMENT_ID &&
    isAbsolute(env.GITHUB_ENV ?? "") &&
    await hostedEnvironment(githubReader(undefined, transport.fetch)) === observedEnvironment, "ENVIRONMENT_UNVERIFIED");
  const slots = {
    STANDING_WORKER_ACCOUNT: "CLARITY_STANDING_ACCOUNT_ID",
    NEXT_PUBLIC_SITE_URL: "CLARITY_STANDING_ORIGIN",
    MICROSOFT_CLARITY_PROJECT_ID: "CLARITY_STANDING_PROJECT_ID",
  };
  const entries = await Promise.all(Object.entries(slots).map(async ([key, name]) => {
    const value = await readPrivate(environmentPath + "/variables/" + name);
    requireStanding(value?.name === name && typeof value.value === "string" &&
      !/[\r\n]/u.test(value.value), "TARGET_UNVERIFIED");
    return [key, value.value];
  }));
  const scoped = Object.fromEntries(entries);
  if (env.STANDING_TARGET_SHA256 !== undefined) {
    requireStanding(targetOf(scoped).targetSha256 === env.STANDING_TARGET_SHA256, "TARGET_UNVERIFIED");
  } else {
    const variable = await readPrivate(environmentPath + "/variables/" + grantVariable);
    const { grant, grantSha256 } = approvedStandingGrant(variable, transport.clock());
    requireStanding(grantSha256 === dispatch.grantSha256 && grant.revision === dispatch.revision &&
      grant.environmentId === observedEnvironment, "GRANT_CHANGED");
    targetOf(scoped, grant);
  }
  for (const [, value] of entries) mask(value);
  await appendFile(env.GITHUB_ENV, entries.map(([key, value]) => key + "=" + value + "\n").join(""));
}

function writeJobOutputs(env, outputs) {
  const entries = Object.entries(outputs);
  requireStanding(isAbsolute(env.GITHUB_OUTPUT ?? "") &&
    entries.every(([, value]) => typeof value === "number" ? positiveId(value) : isDigest(value)), "OUTPUT_UNVERIFIED");
  return appendFile(env.GITHUB_OUTPUT, entries.map(([name, value]) => name + "=" + value + "\n").join(""));
}

function readLease(record, dispatch) {
  requireStanding(sameDispatch(dispatch, record) && isDigest(record.targetSha256) &&
    isDigest(record.settingsSha256) && isDigest(record.baselineSha256) && isDigest(record.verifierSlotSha256) &&
    Number.isSafeInteger(record.admittedAt) && Number.isSafeInteger(record.forwardUntil) &&
    Number.isSafeInteger(record.closureUntil) && record.admittedAt < record.forwardUntil &&
    record.forwardUntil < record.closureUntil && record.closureUntil - record.admittedAt <= 3_600_000 &&
    Number.isSafeInteger(record.cleanupCredentialUntil) && record.cleanupCredentialUntil >= record.closureUntil,
  "ADMISSION_UNVERIFIED");
  return record;
}

async function requireArtifact(read, dispatch, name, env, clock) {
  const id = Number(env.STANDING_ARTIFACT_ID);
  const digest = env.STANDING_ARTIFACT_SHA256;
  requireStanding(positiveId(id) && String(id) === env.STANDING_ARTIFACT_ID && isDigest(digest), "ARTIFACT_UNVERIFIED");
  const inventory = await read("actions/runs/" + dispatch.id + "/artifacts?name=" + name + "&per_page=100");
  const record = selectObservabilityStagingArtifact(inventory, { id: dispatch.id, head_sha: dispatch.revision }, name, id);
  requireStanding(record.digest === "sha256:" + digest && Date.parse(record.expires_at) > clock(), "ARTIFACT_UNVERIFIED");
  return { id, digest };
}

export async function runStandingCommand(command, env, {
  fetcher = fetch, sendOnce = requestQueueControlOnce, run = execute, clock = Date.now,
  archives, mask = value => process.stdout.write("::add-mask::" + value + "\n"),
} = {}) {
  const dispatch = readStandingDispatch(env);
  const transport = { fetch: fetcher, sendOnce, execute: run, clock };

  if (command === "verify-environment") {
    const id = await hostedEnvironment(githubReader(undefined, fetcher));
    return writeJobOutputs(env, { environment_id: id });
  }
  if (command === "compiled-proof" || command === "prepared-proof") {
    return writeClarityPreparationProof(command, env, {
      revision: dispatch.revision, currentRunId: dispatch.id, scopeSha256: dispatch.grantSha256,
    });
  }

  if (command === "load-target") return exportApprovedTarget(env, dispatch, transport, mask);

  requireStanding(isAbsolute(env.RUNNER_TEMP ?? ""), "EVIDENCE_UNVERIFIED");
  const directory = join(env.RUNNER_TEMP, "clarity-staging");
  const journal = fileJournal(directory);
  if (command === "preview-receipt" || command === "browser-receipt") {
    const controlled = command === "preview-receipt";
    return journal.write(controlled ? "preview-journey" : "browser-journey", readClarityBrowserReceipt(
      await journal.read(controlled ? "preview-result" : "browser-result"), controlled ? "controlled" : "live"));
  }

  if (command === "verify-closure") {
    const target = targetOf(env);
    const deadline = Number(env.STANDING_CLOSURE_UNTIL);
    requireStanding(isDigest(env.STANDING_ADMISSION_SHA256) && isDigest(env.STANDING_WORKER_SHA256) &&
      isDigest(env.STANDING_SETTINGS_SHA256) && isDigest(env.STANDING_VERIFIER_SLOT_SHA256) && env.STANDING_TARGET_SHA256 === target.targetSha256 && Number.isSafeInteger(deadline) &&
      String(deadline) === env.STANDING_CLOSURE_UNTIL && clock() + requestMilliseconds < deadline, "CLOSURE_UNVERIFIED");
    await requireAdmittedVerifier(env, transport, env.STANDING_VERIFIER_SLOT_SHA256);
    await mkdir(directory, { mode: 0o700 });
    const control = workerControl(target, env.STANDING_WORKER_READ, dispatch.revision, transport);
    const { worker, anonymousStatus } = await control.readClosed(env.STANDING_SETTINGS_SHA256);
    await requireEmptyWorkerTopology(target, env.STANDING_WORKER_READ, transport, deadline);
    requireStanding(clock() < deadline && snapshotSha256(worker) === env.STANDING_WORKER_SHA256, "CLOSURE_UNVERIFIED");
    const exerciseResult = env.STANDING_EXERCISE_RESULT;
    requireStanding(["success", "failure", "cancelled"].includes(exerciseResult), "CLOSURE_UNCERTAIN");
    const outcome = exerciseResult === "success"
      ? { outcome: "independently-closed" }
      : { outcome: "containment-verified", exerciseResult };
    return journal.write("closure", { ...custodyLabel(dispatch), ...outcome,
      targetSha256: target.targetSha256, admissionSha256: env.STANDING_ADMISSION_SHA256,
      workerSha256: snapshotSha256(worker), anonymousStatus });
  }

  if (command === "record-no-effect") {
    requireStanding(!await journal.exists("bound-admission") && !await journal.exists("upload-attempt") &&
      !await journal.exists("activation-attempt") && !await journal.exists("opening-attempt"), "EFFECT_UNCERTAIN");
    await mkdir(directory, { mode: 0o700, recursive: true });
    return journal.write("no-effect", { ...custodyLabel(dispatch), outcome: "no-provider-effect" });
  }

  // Containment relies on the previously admitted close-only window, even after a forward revocation.
  if (command === "close") {
    const lease = readLease(await journal.read("admission"), dispatch);
    const target = targetOf(env);
    const { worker, activationSha256 } = await journal.read("parked");
    const activation = await journal.read("activation-intent");
    requireStanding(target.targetSha256 === lease.targetSha256 && sameDispatch(dispatch, activation) &&
      activationSha256 === standingDigest(activation) && worker.name === standingWorker &&
      sha256(worker.versionId) === activation.versionSha256 && isUuid(worker.deploymentId) && clock() < lease.closureUntil,
    "CLOSURE_UNVERIFIED");
    const openingAttempted = await journal.exists("opening-attempt");
    const alreadyAttempted = await journal.exists("closure-attempt");
    const disableDeadline = Math.min(lease.closureUntil, lease.cleanupCredentialUntil);
    const control = workerControl(target, env.STANDING_WORKER_WRITE, dispatch.revision, transport, {
      closeReadDeadline: openingAttempted && !alreadyAttempted ? disableDeadline : undefined,
      beforeWrite: async () => {
        const opening = await journal.read("opening-attempt");
        requireStanding(sameDispatch(dispatch, opening) && opening.workerSha256 === snapshotSha256(worker) &&
          await journal.exists("bound-admission"), "CLOSURE_UNVERIFIED");
        await journal.write("closure-attempt", { ...custodyLabel(dispatch), workerSha256: snapshotSha256(worker) });
      },
      writeDeadline: () => disableDeadline,
    });
    await control.contain(worker, { openingAttempted, alreadyAttempted });
    const closed = await control.readClosed(lease.settingsSha256);
    await requireAdmittedVerifier(env, transport, lease.verifierSlotSha256);
    await requireEmptyWorkerTopology(target, env.STANDING_WORKER_READ, transport, lease.closureUntil);
    requireStanding(clock() < lease.closureUntil && isDeepStrictEqual(closed.worker, worker), "CLOSURE_UNVERIFIED");
    return;
  }

  requireStanding(safeToken(env.GITHUB_TOKEN) && safeToken(env.STANDING_ENVIRONMENT_READ), "GITHUB_CREDENTIAL_UNVERIFIED");
  const read = githubReader(env.GITHUB_TOKEN, fetcher);
  const readPrivate = githubReader(env.STANDING_ENVIRONMENT_READ, fetcher);
  const observedEnvironment = Number(env.STANDING_ENVIRONMENT_ID);
  requireStanding(positiveId(observedEnvironment) && String(observedEnvironment) === env.STANDING_ENVIRONMENT_ID,
    "ENVIRONMENT_UNVERIFIED");

  async function freshAdmission() {
    const snapshot = await readCurrentStanding(read, readPrivate, dispatch.revision, {
      observedEnvironment, expectedGrantSha256: dispatch.grantSha256, clock,
    });
    const summary = await read("actions/runs/" + dispatch.id);
    requireRun(snapshot.grant, dispatch, summary);
    requireCompiled(summary, await read("actions/runs/" + dispatch.id + "/attempts/1/jobs?per_page=100"));
    const target = targetOf(env, snapshot.grant);
    return { ...snapshot, summary, target };
  }

  if (command === "precheck") {
    await freshAdmission();
    return mkdir(directory, { mode: 0o700 });
  }
  if (command === "admit") {
    const { grant, summary, target, workflowRuns } = await freshAdmission();
    const prior = priorStandingRuns(grant, workflowRuns, summary);
    await readPriorClosure(grant, prior, read, archives ?? readGitHubEvidence(env.GITHUB_TOKEN, directory), clock);
    await requirePrepared(env, dispatch, transport, journal);
    const control = workerControl(target, env.STANDING_WORKER_READ, dispatch.revision, transport);
    const baseline = await control.requireBaseline(grant.target.baselineSha256, grant.target.settingsSha256);
    await requireEmptyWorkerTopology(target, env.STANDING_WORKER_READ, transport);
    const started = standingLease(grant, clock());
    await requireCurrentControls(read, readPrivate, grant, { observedEnvironment, clock, until: started.closureUntil });
    await requireCurrentAuthority(read, readPrivate, dispatch, clock);
    const { admittedAt, forwardUntil, closureUntil } = started;
    await journal.write("baseline", baseline);
    requireStanding(clock() + uploadRunwayMilliseconds <= forwardUntil, "WINDOW_UNAVAILABLE");
    return journal.write("admission", { ...custodyLabel(dispatch), targetSha256: target.targetSha256,
      baselineSha256: grant.target.baselineSha256, settingsSha256: grant.target.settingsSha256,
      verifierSlotSha256: verifierSlotSha256(grant.credentials[verifierSecret].updatedAt), admittedAt, forwardUntil, closureUntil, cleanupCredentialUntil: Date.parse(grant.credentials.CLARITY_STANDING_WORKER_WRITE.validUntil) });
  }

  const lease = readLease(await journal.read("admission"), dispatch);
  const leaseSha256 = standingDigest(lease);
  const target = targetOf(env);
  requireStanding(lease.targetSha256 === target.targetSha256, "TARGET_UNVERIFIED");
  async function checkpoint({ minimumRemaining = requestMilliseconds, verifyIngress = false } = {}) {
    requireStanding(clock() + minimumRemaining <= lease.forwardUntil, "WINDOW_UNAVAILABLE");
    const { grant, grantSha256 } = approvedStandingGrant(await readPrivate(environmentPath + "/variables/" + grantVariable), clock());
    requireStanding(grantSha256 === dispatch.grantSha256 && grant.revision === dispatch.revision, "GRANT_CHANGED");
    targetOf(env, grant);
    await requireCurrentControls(read, readPrivate, grant, { observedEnvironment, clock, until: lease.closureUntil });
    requireRun(grant, dispatch, await read("actions/runs/" + dispatch.id));
    if (verifyIngress) await requireEmptyWorkerTopology(target, env.STANDING_WORKER_READ, transport, lease.forwardUntil);
    await requireCurrentAuthority(read, readPrivate, dispatch, clock);
    requireStanding(clock() + minimumRemaining <= lease.forwardUntil, "WINDOW_UNAVAILABLE");
    return lease.forwardUntil;
  }

  if (command === "bind-admission") {
    const marker = await requireArtifact(read, dispatch, admissionArtifact, env, clock);
    await checkpoint();
    return journal.write("bound-admission", { leaseSha256, ...marker });
  }
  const bound = await journal.read("bound-admission");
  requireStanding(bound?.leaseSha256 === leaseSha256 && positiveId(bound.id) && isDigest(bound.digest), "ADMISSION_UNVERIFIED");
  if (command === "check-transport") {
    requireStanding(await journal.exists("opened"), "OPENING_UNVERIFIED");
    return checkpoint();
  }
  if (command === "ready") {
    await checkpoint();
    const { worker } = await journal.read("parked");
    requireStanding(await journal.exists("opened"), "OPENING_UNVERIFIED");
    const cutoff = AbortSignal.timeout(Math.max(1, lease.forwardUntil - clock()));
    const result = await verifyCalendlyStagingReadiness({ origin: target.origin, revision: dispatch.revision,
      identity: workerIdentity(target, worker, dispatch.revision), clientId: env.CF_ACCESS_CLIENT_ID,
      clientSecret: env.CF_ACCESS_CLIENT_SECRET }, {
      request(url, options) {
        cutoff.throwIfAborted();
        return transport.fetch(url, { ...options, signal: AbortSignal.any([cutoff, options.signal]) });
      },
      wait: milliseconds => delay(milliseconds, undefined, { signal: cutoff }),
    });
    return journal.write("readiness", { revision: dispatch.revision, authorizedStatus: result.authorizedStatus,
      anonymousStatus: result.anonymousStatus, versionSha256: sha256(result.versionId) });
  }

  if (command === "browser") {
    requireStanding(await journal.exists("opened") && await journal.exists("readiness"), "OPENING_UNVERIFIED");
    await checkpoint();
    const maximum = Math.min(360_000, lease.forwardUntil - clock());
    const seconds = Math.floor((maximum - 1_000) / 1_000) - 5;
    requireStanding(seconds > 0 && env.CERTIFICATION_ROOT === join(env.RUNNER_TEMP, "clarity-certification", "project"),
      "WINDOW_UNAVAILABLE");
    const browserVariables = [
      "GITHUB_REPOSITORY", "GITHUB_REF", "GITHUB_EVENT_NAME", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID", "GITHUB_RUN_NUMBER",
      "GITHUB_WORKFLOW_SHA", "GITHUB_WORKFLOW_REF", "GITHUB_SHA", "EXPECTED_REVISION", "GRANT_SHA256", "INTENT_SHA256",
      "GITHUB_TOKEN", "STANDING_ENVIRONMENT_READ", "STANDING_ENVIRONMENT_ID", "STANDING_WORKER_ACCOUNT",
      "NEXT_PUBLIC_SITE_URL", "MICROSOFT_CLARITY_PROJECT_ID", "RUNNER_TEMP", "GITHUB_WORKSPACE",
      "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "BUILD_SOURCE_REVISION",
    ];
    try {
      return await transport.execute("timeout", ["--kill-after=5s", seconds + "s", "pnpm",
        "--dir", join(env.CERTIFICATION_ROOT, "apps", "web"), "run", "test:e2e:deployed", "clarity-provider.spec.ts",
        "--project=chromium", "--workers=1", "--retries=0"], {
        env: { ...privateProcessEnvironment(env), ...Object.fromEntries(browserVariables.map(name => [name, env[name]])),
          APPLICATION_ENVIRONMENT: "staging", DEPLOY_URL: target.origin, CLARITY_STAGING_MODE: "live",
          CLARITY_STAGING_AUTHORITY: "standing", CLARITY_BROWSER_RESULT_PATH: join(directory, "browser-result.json"),
          FORCE_COLOR: "0" },
        encoding: "utf8", timeout: maximum, maxBuffer: 512 * 1024,
      });
    } catch {
      throw standingFailure("BROWSER_UNVERIFIED");
    }
  }

  const prior = await journal.read("baseline");
  requireStanding(snapshotSha256(prior) === lease.baselineSha256, "BASELINE_CHANGED");
  if (command === "upload") {
    requireStanding(!await journal.exists("upload-attempt"), "EFFECT_ALREADY_ATTEMPTED");
    checkWriterToken(env.STANDING_WORKER_WRITE);
    const prepared = await requirePrepared(env, dispatch, transport, journal);
    const control = workerControl(target, env.STANDING_WORKER_WRITE, dispatch.revision, transport);
    await control.requireBaseline(lease.baselineSha256, lease.settingsSha256);
    const versionsBeforeSha256 = await control.versionInventorySha256(prior);
    const tag = "clarity-" + dispatch.id + "-" + dispatch.intentSha256.slice(0, 16);
    await checkpoint({ minimumRemaining: uploadRunwayMilliseconds, verifyIngress: true });
    await journal.write("upload-attempt", { ...custodyLabel(dispatch), tag });
    const versionId = await nativeUpload(env, target, prepared, tag, transport, lease.forwardUntil);
    await control.requireUploadedVersion(versionId, tag, prior, versionsBeforeSha256);
    await control.requireBaseline(lease.baselineSha256, lease.settingsSha256);
    await journal.write("uploaded-version", { versionId });
    return journal.write("activation-intent", { ...custodyLabel(dispatch), admissionSha256: leaseSha256,
      tag, versionSha256: sha256(versionId), versionsBeforeSha256 });
  }
  if (command === "activate") {
    requireStanding(!await journal.exists("activation-attempt"), "EFFECT_ALREADY_ATTEMPTED");
    const activation = await journal.read("activation-intent");
    const { versionId } = await journal.read("uploaded-version");
    requireStanding(sameDispatch(dispatch, activation) && activation.admissionSha256 === leaseSha256 &&
      isUuid(versionId) && sha256(versionId) === activation.versionSha256, "ACTIVATION_UNVERIFIED");
    const marker = await requireArtifact(read, dispatch, uploadConfirmationArtifact, env, clock);
    const control = workerControl(target, env.STANDING_WORKER_WRITE, dispatch.revision, transport, {
      beforeWrite: async () => {
        await checkpoint({ verifyIngress: true });
        await journal.write("activation-attempt", { marker, sha256: standingDigest(activation) });
      },
      writeDeadline: () => lease.forwardUntil,
    });
    await control.requireUploadedVersion(versionId, activation.tag, prior, activation.versionsBeforeSha256);
    await control.requireBaseline(lease.baselineSha256, lease.settingsSha256);
    const deploymentId = await control.activate(versionId);
    const expected = { name: standingWorker, versionId, deploymentId };
    const { worker } = await control.readClosed(lease.settingsSha256);
    requireStanding(isDeepStrictEqual(worker, expected), "ACTIVATION_UNVERIFIED");
    const workerSha256 = snapshotSha256(worker);
    await journal.write("parked", { worker, activationSha256: standingDigest(activation) });
    await journal.write("opening-intent", { ...custodyLabel(dispatch), admissionSha256: leaseSha256, workerSha256 });
    return writeJobOutputs(env, {
      admission_sha256: leaseSha256,
      worker_sha256: workerSha256,
      target_sha256: lease.targetSha256,
      settings_sha256: lease.settingsSha256,
      verifier_slot_sha256: lease.verifierSlotSha256,
      closure_until: lease.closureUntil,
    });
  }
  if (command === "open") {
    requireStanding(!await journal.exists("opening-attempt"), "EFFECT_ALREADY_ATTEMPTED");
    const { worker } = await journal.read("parked");
    const opening = await journal.read("opening-intent");
    requireStanding(sameDispatch(dispatch, opening) && opening.admissionSha256 === leaseSha256 &&
      opening.workerSha256 === snapshotSha256(worker), "OPENING_UNVERIFIED");
    const marker = await requireArtifact(read, dispatch, openingArtifact, env, clock);
    const control = workerControl(target, env.STANDING_WORKER_WRITE, dispatch.revision, transport, {
      beforeWrite: async () => {
        await checkpoint({ verifyIngress: true });
        await journal.write("opening-attempt", { ...opening, marker });
      },
      writeDeadline: () => lease.forwardUntil,
    });
    await control.requireBaseline(opening.workerSha256, lease.settingsSha256);
    await control.open(worker);
    return journal.write("opened", { ...custodyLabel(dispatch), workerSha256: opening.workerSha256 });
  }
  throw standingFailure("COMMAND_INVALID");
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    requireStanding(process.argv.length === 3, "COMMAND_INVALID");
    const command = process.argv[2];
    const result = await runStandingCommand(command, process.env);
    if (command === "check-transport") process.stdout.write(String(result) + "\n");
  } catch (error) {
    const code = /^CLARITY_STANDING_[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "CLARITY_STANDING_OPERATION_UNVERIFIED";
    process.stderr.write(code + "\n");
    process.exitCode = 1;
  }
}
