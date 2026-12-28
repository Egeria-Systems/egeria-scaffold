import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { readAnalyticsCertificationWorkerDeployment } from "./analytics-certification-provider-receipt.mjs";
import { verifyCalendlyAnonymousDenial, verifyCalendlyStagingReadiness } from "./booking-calendly-staging.mjs";
import {
  clarityPreflightWorkflow, createClarityStagingWorker, readClarityDispatchInputs, readClarityStagingPredecessor,
  verifyClarityProtectedDispatch,
} from "./clarity-staging.mjs";
import { createClarityDiagnosticTail } from "./lib/clarity-diagnostic-tail.mjs";
import {
  readGitHubEvidence, requireObservabilityStagingIdentity, requireObservabilityStagingOrigin,
} from "./observability-staging-worker.mjs";

const accountPattern = /^[a-f0-9]{32}$/u;
const documentPaths = ["/", "/en-CA", "/fr-CA"];

export function approvedClarityPreflightDispatch(env) {
  try {
    readClarityDispatchInputs(env);
    return true;
  } catch {
    return false;
  }
}

async function readPredecessor(origin, dispatch, env, evidence) {
  const read = async reader => {
    const current = await verifyClarityProtectedDispatch(dispatch, clarityPreflightWorkflow, reader);
    return readClarityStagingPredecessor({ origin, ...current }, reader);
  };
  if (evidence) return read(evidence);
  if (!isAbsolute(env.RUNNER_TEMP ?? "")) throw new Error("Invalid runner directory");
  const directory = await mkdtemp(join(env.RUNNER_TEMP, "clarity-preflight-diagnostic-"));
  try {
    return await read(readGitHubEvidence(env.GITHUB_TOKEN, directory));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function requestClarityDiagnosticOnce(url, options) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, options, resolve);
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response);
    });
    request.once("error", reject);
    request.end();
  });
}

async function observe(url, request, classify) {
  let response;
  try {
    response = await request(url);
  } catch {
    return { responseReceived: false };
  }
  const httpStatus = response.statusCode;
  if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) {
    response.destroy();
    return { responseReceived: false };
  }
  const httpOk = httpStatus >= 200 && httpStatus < 300;
  const observed = { responseReceived: true, httpStatus, httpOk };
  if (!httpOk || !classify) {
    response.destroy();
    return observed;
  }

  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of response) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 64 * 1024) return { ...observed, bodyRead: false };
      chunks.push(buffer);
    }
  } catch {
    return { ...observed, bodyRead: false };
  } finally {
    response.destroy();
  }
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const guards = payload?.success === true ? classify(payload) : null;
    if (guards) return { ...observed, bodyRead: true, payloadValid: true, ...guards };
  } catch { /* The diagnostic projects only safe classifications. */ }
  return { ...observed, bodyRead: true, payloadValid: false };
}

async function inspectPreflight(env, evidence, controlPlaneRequest) {
  let dispatch;
  try {
    dispatch = readClarityDispatchInputs(env);
  } catch {
    return { revisionAdmitted: false, passed: false };
  }
  const revisionAdmitted = true;
  const tagSelection = env.INSPECT_PROVIDER_TAG ?? "false";
  if ((env.INSPECT_APPLICATION_DOCUMENTS ?? "false") !== "false" ||
      (env.INSPECT_WORKER_TRACE ?? "false") !== "false" || !["true", "false"].includes(tagSelection)) {
    return { revisionAdmitted, selectionValid: false, passed: false };
  }
  const { DEPLOY_URL: origin, STAGING_ACCOUNT_ID: accountId,
    STAGING_DEPLOYMENT_TOKEN: deploymentToken } = env;
  let hostname;
  try {
    if (typeof accountId !== "string" || !accountPattern.test(accountId) ||
        typeof deploymentToken !== "string" || !/^\S+$/u.test(deploymentToken)) {
      return { revisionAdmitted, inputsValid: false, passed: false };
    }
    ({ hostname } = requireObservabilityStagingOrigin(origin));
  } catch {
    return { revisionAdmitted, inputsValid: false, passed: false };
  }

  let identity;
  try {
    identity = await readPredecessor(origin, dispatch, env, evidence);
  } catch {
    return { revisionAdmitted, inputsValid: true, predecessorBound: false, passed: false };
  }

  const { worker } = identity;
  const account = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers";
  const script = account + "/scripts/" + worker.name;
  // One unpooled HTTPS request preserves the first response, including HTTP 421.
  const request = (url) => controlPlaneRequest(url, {
    method: "GET", agent: false, signal: AbortSignal.timeout(10_000),
    headers: { Authorization: "Bearer " + deploymentToken, "Accept-Encoding": "identity" },
  });

  const accountSubdomain = await observe(account + "/subdomain", request, ({ result }) => {
    if (typeof result?.subdomain !== "string" || !result.subdomain) return null;
    return { originMatches: hostname === worker.name + "." + result.subdomain + ".workers.dev" };
  });
  const workerScript = await observe(script, request);
  const deployments = await observe(script + "/deployments", request, (payload) => {
    const active = readAnalyticsCertificationWorkerDeployment(payload);
    return { deploymentMatches: active.deploymentId === worker.deploymentId, versionMatches: active.versionId === worker.versionId };
  });
  const urlControls = await observe(script + "/subdomain", request, ({ result }) => {
    if (typeof result?.enabled !== "boolean" || typeof result.previews_enabled !== "boolean") return null;
    return { workersDevClosed: result.enabled === false, previewsClosed: result.previews_enabled === false };
  });
  const secretInventory = await observe(script + "/secrets", request, ({ result }) =>
    Array.isArray(result) ? { empty: result.length === 0 } : null);

  const passed = accountSubdomain.originMatches === true && workerScript.httpOk === true &&
    deployments.deploymentMatches === true && deployments.versionMatches === true &&
    urlControls.workersDevClosed === true && urlControls.previewsClosed === true && secretInventory.empty === true;
  return { revisionAdmitted, inputsValid: true, predecessorBound: true, passed,
    accountSubdomain, workerScript, deployments, urlControls, secretInventory };
}

export async function runClarityStagingPreflightDiagnostic(env, {
  evidence, controlPlaneRequest = requestClarityDiagnosticOnce, writeReport = (report) => process.stdout.write(report),
} = {}) {
  const report = await inspectPreflight(env, evidence, controlPlaneRequest);
  writeReport(JSON.stringify(report) + "\n");
  return report.passed;
}

function requireDocumentAccess(env) {
  const { CF_ACCESS_CLIENT_ID: clientId, CF_ACCESS_CLIENT_SECRET: clientSecret } = env;
  if (typeof clientId !== "string" || typeof clientSecret !== "string" ||
      !/^\S+$/u.test(clientId) || !/^\S+$/u.test(clientSecret)) throw new Error("Invalid document access");
  return { clientId, clientSecret };
}

async function readDocumentIdentity(directory, binding, hostname, predecessorHead) {
  const folder = await lstat(directory);
  const path = join(directory, "retained.json");
  const file = await lstat(path);
  if (!folder.isDirectory() || (folder.mode & 0o077) !== 0 || !file.isFile() ||
      (file.mode & 0o077) !== 0 || file.size < 1 || file.size > 8192) throw new Error("Invalid retained identity");
  const record = JSON.parse(await readFile(path, "utf8"));
  const identity = requireObservabilityStagingIdentity(record?.identity, hostname, predecessorHead);
  if (!isDeepStrictEqual(record, { ...binding, identity })) throw new Error("Invalid retained identity");
  return identity;
}

function oneResponseHeader(response, name) {
  const header = response.headersDistinct?.[name] ?? response.headers?.[name];
  if (header === undefined) return undefined;
  if (typeof header === "string") return header;
  if (Array.isArray(header) && header.length === 1 && typeof header[0] === "string") return header[0];
  throw new Error("Ambiguous response header");
}

function documentRedirect(target, status, location) {
  if (status < 300 || status >= 400) return "none";
  if (location === undefined) return status === 304 ? "none" : "missing";
  const redirect = location ? URL.parse(location, target) : null;
  if (!redirect || redirect.username || redirect.password) return "invalid";
  if (redirect.origin !== target.origin) return "outside-origin";
  if (redirect.search || redirect.hash) return "same-origin-other";
  if (redirect.pathname === "/") return "same-origin-root";
  if (redirect.pathname === "/en-CA") return "same-origin-en-CA";
  if (redirect.pathname === "/fr-CA") return "same-origin-fr-CA";
  return "same-origin-other";
}

async function observeDocument(site, path, navigation, access, request, traceHeaders = {}) {
  const target = new URL(path, site);
  const headers = {
    Accept: "text/html", "Accept-Encoding": "identity",
    "CF-Access-Client-Id": access.clientId, "CF-Access-Client-Secret": access.clientSecret,
    ...(navigation ? { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } : {}),
    ...traceHeaders,
  };
  const observation = { path, profile: navigation ? "navigation" : "ordinary" };
  let response;
  try {
    response = await request(target, { method: "GET", agent: false, signal: AbortSignal.timeout(8000), headers });
    const httpStatus = response.statusCode;
    if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) {
      return { ...observation, responseReceived: false };
    }
    const received = { ...observation, responseReceived: true, httpStatus };
    try {
      const type = oneResponseHeader(response, "content-type");
      const redirect = documentRedirect(target, httpStatus, oneResponseHeader(response, "location"));
      const accessStatus = [401, 403].includes(httpStatus) ? "denied" : "denial-not-observed";
      return { ...received, accessStatus, redirect,
        contentType: type === undefined ? "missing" : /^text\/html(?:\s*;|$)/iu.test(type) ? "html" : "other" };
    } catch {
      return { ...received, metadataAmbiguous: true };
    }
  } catch {
    return { ...observation, responseReceived: false };
  } finally {
    // Do not read, retain, or execute document content and never follow a redirect.
    response?.destroy();
  }
}

async function inspectDocuments(site, identity, access, applicationFetch, documentRequest, tail) {
  let healthMarker;
  const request = tail ? (url, options) => {
    if (!new Headers(options.headers).has("CF-Access-Client-Id")) return applicationFetch(url, options);
    if (String(url) !== site.origin + "/api/health") throw new Error("Invalid traced health request");
    const marked = tail.mark(options.headers, "/api/health", "health");
    healthMarker = marked.marker;
    return applicationFetch(url, { ...options, headers: marked.headers });
  } : applicationFetch;
  const { anonymousStatus, authorizedStatus } = await verifyCalendlyStagingReadiness({
    origin: site.origin, revision: identity.headSha, identity, ...access,
  }, { request });
  const readiness = { versionHealthVerified: true, anonymousStatus, authorizedStatus };
  if (tail) {
    await tail.waitForEvents();
    const control = tail.observation(healthMarker);
    if (control.disposition !== "matched") {
      return { ...readiness, observationComplete: false, observations: [],
        trace: { control, ...tail.streamEvidence() }, passed: false };
    }
  }

  const observations = [];
  const markers = [];
  documents: for (const path of documentPaths) {
    for (const navigation of [false, true]) {
      if (tail && tail.stream() !== "ready") break documents;
      const marked = tail?.mark({}, path, navigation ? "navigation" : "ordinary");
      markers.push(marked?.marker);
      observations.push(await observeDocument(site, path, navigation, access, documentRequest,
        marked && Object.fromEntries(marked.headers)));
    }
  }
  let trace;
  if (tail) {
    await tail.waitForEvents();
    tail.finishWindow();
    trace = { control: tail.observation(healthMarker), ...tail.streamEvidence() };
    for (const [index, observation] of observations.entries()) {
      observation.worker = tail.observation(markers[index]);
    }
  }
  const observationComplete = observations.length === documentPaths.length * 2 &&
    observations.every(observation => observation.responseReceived && !observation.metadataAmbiguous);
  return { ...readiness, observationComplete, observations, ...(trace ? { trace } : {}),
    passed: observationComplete && (!trace || trace.control.disposition === "matched") &&
      observations.every(observation => observation.accessStatus !== "denied" &&
        !["invalid", "missing", "outside-origin"].includes(observation.redirect) &&
        (!trace || observation.worker.disposition === "matched")) };
}

async function inspectDocumentReport(version, site, identity, access, applicationFetch, documentRequest, tail) {
  try {
    return { version, ...await inspectDocuments(site, identity, access, applicationFetch, documentRequest, tail) };
  } catch (error) {
    const unavailable = error?.code === "CALENDLY_STAGING_READINESS_UNVERIFIED";
    return { version, versionHealthVerified: false, passed: false,
      readinessStatus: unavailable ? "protected-health-unverified" : "anonymous-denial-unverified",
      ...(unavailable ? { readiness: error.readinessReport } : {}) };
  }
}

function assetMetadata(config) {
  const allow = (value, accepted) => accepted.includes(value) ? value : "unobserved";
  const routing = config?.run_worker_first;
  const workerFirst = typeof routing === "boolean" ? (routing ? "all-paths" : "asset-first") :
    Array.isArray(routing) ? "path-rules" : "unobserved";
  return {
    basePath: config?.base_path === "/" ? "root" :
      typeof config?.base_path === "string" && config.base_path.startsWith("/") ? "non-root" : "unobserved",
    htmlHandling: allow(config?.html_handling, ["auto-trailing-slash", "force-trailing-slash", "drop-trailing-slash", "none"]),
    notFoundHandling: allow(config?.not_found_handling, ["404-page", "single-page-application", "none"]),
    workerFirst,
    pathApplicability: typeof routing === "boolean" ? "global-setting" : "unobserved",
  };
}

async function inspectVersionMetadata(identity, { STAGING_ACCOUNT_ID: account, STAGING_DEPLOYMENT_TOKEN: token }, request) {
  const { name, versionId } = identity.worker;
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/workers/${name}/versions/${versionId}`;
  let identityMismatch = false;
  const observed = await observe(endpoint, url => request(url, { method: "GET", agent: false,
    signal: AbortSignal.timeout(10_000), headers: { Authorization: "Bearer " + token, "Accept-Encoding": "identity" } }),
  ({ result }) => {
    if (typeof result?.id !== "string") return null;
    if (result.id !== versionId) {
      identityMismatch = true;
      return null;
    }
    const date = result.compatibility_date;
    const flags = result.compatibility_flags;
    const reportable = ["nodejs_compat", "nodejs_compat_v2", "assets_navigation_prefers_asset_serving", "assets_navigation_has_no_effect"];
    const observedFlags = Array.isArray(flags) && flags.length <= 128 && flags.every(flag => typeof flag === "string");
    return {
      versionMatches: true,
      assets: assetMetadata(result.assets?.config),
      compatibility: {
        date: typeof date === "string" && /^\d{4}-\d\d-\d\d$/u.test(date) &&
          Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : "unobserved",
        flags: observedFlags ? reportable.filter(flag => flags.includes(flag)) : "unobserved",
        otherFlagsObserved: observedFlags ? flags.some(flag => !reportable.includes(flag)) : "unobserved",
      },
    };
  });
  return { ...observed, identity: identityMismatch ? "mismatch" : observed.versionMatches ? "matched" : "unobserved" };
}

async function closeDocumentRoute(worker, identity, openConfirmed, origin, applicationFetch) {
  try {
    await worker.close(identity, openConfirmed);
  } catch (error) {
    // This particular error follows successful exact closure and parked-state verification.
    if (error?.code !== "CLARITY_STAGING_OPEN_UNCONFIRMED") {
      return { openingRecorded: true, openConfirmed, parkedVerified: false, passed: false };
    }
  }
  const parked = { openingRecorded: true, openConfirmed, parkedVerified: true };
  try {
    const anonymousStatus = await verifyCalendlyAnonymousDenial(origin, applicationFetch);
    // An unconfirmed open remains a failed attempt, even if the route has been parked.
    return { ...parked, anonymousStatus, passed: openConfirmed };
  } catch {
    return { ...parked, passed: false };
  }
}

async function writeTracePhase(directory, name, binding) {
  await writeFile(join(directory, name), JSON.stringify(binding) + "\n", { mode: 0o600, flag: "wx" });
}

async function readTracePhase(directory, name, binding) {
  const path = join(directory, name);
  const file = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!file) return false;
  if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size < 1 || file.size > 8192 ||
      !isDeepStrictEqual(JSON.parse(await readFile(path, "utf8")), binding)) throw new Error("Invalid trace route record");
  return true;
}

async function settleTraceWorker({ directory, binding, worker, verifyOpen, site, applicationFetch }) {
  const identity = binding.identity;
  const openingRecorded = await readTracePhase(directory, "route-opening.json", binding);
  const openConfirmed = await readTracePhase(directory, "route-opened.json", binding);
  const closingRecorded = await readTracePhase(directory, "route-closing.json", binding);
  if ((openConfirmed || closingRecorded) && !openingRecorded) throw new Error("Invalid trace route phase");
  let parked = false;
  try {
    await worker.verifyParked(identity);
    parked = true;
  } catch { /* Read the exact open route before attempting any containment. */ }
  if (parked) {
    const anonymousStatus = await verifyCalendlyAnonymousDenial(site.origin, applicationFetch);
    return { openingRecorded, openConfirmed, parkedVerified: true, anonymousStatus, passed: !openingRecorded || openConfirmed };
  }
  if (!openingRecorded || closingRecorded) throw new Error("Trace route closure is unconfirmed");
  await verifyOpen(identity);
  await writeTracePhase(directory, "route-closing.json", binding);
  return closeDocumentRoute(worker, identity, openConfirmed, site.origin, applicationFetch);
}

async function settleDocumentTrace(tail, context) {
  let worker = { parkedVerified: false, passed: false };
  let socketClosed = false;
  let tailClosure = { disposition: "unconfirmed" };
  try {
    worker = await settleTraceWorker(context);
  } catch { /* Tail closure still has independent custody. */ }
  try {
    socketClosed = await tail.closeSocket();
  } catch { /* Delete and verify the exact session even after a socket failure. */ }
  try {
    // Only an intact no-opening readback is compatible with affirmative proof that the tail never started.
    tailClosure = await tail.closeTail({ requireStart: worker.openingRecorded !== false });
  } catch { /* Keep the tail closure unresolved. */ }
  return { worker, socketClosed, tail: tailClosure };
}

async function runDocumentTrace(command, env, {
  directory, binding, dispatch, site, workerOptions, worker, evidence, applicationFetch,
  documentRequest, metadataRequest, connectTail, waitForTrace, writeTraceCheckpoint,
}) {
  const recovering = command === "close-trace";
  const recordBinding = { ...binding, accountId: env.STAGING_ACCOUNT_ID, trace: true };
  const identity = recovering ? await readDocumentIdentity(directory, recordBinding, site.hostname, dispatch.descriptor.headSha)
    : await readPredecessor(site.origin, dispatch, env, evidence);
  const traceBinding = { ...recordBinding, identity };
  const tail = createClarityDiagnosticTail({ origin: site.origin, worker: identity.worker, accountId: env.STAGING_ACCOUNT_ID,
    deploymentToken: env.STAGING_DEPLOYMENT_TOKEN, directory, binding: traceBinding, request: workerOptions.controlPlaneFetch,
    connect: connectTail, wait: waitForTrace, checkpoint: writeTraceCheckpoint });
  const verifyOpen = async selected => {
    const url = "https://api.cloudflare.com/client/v4/accounts/" + env.STAGING_ACCOUNT_ID +
      "/workers/scripts/" + selected.worker.name + "/subdomain";
    const response = await workerOptions.controlPlaneFetch(url, { method: "GET", redirect: "error",
      signal: AbortSignal.timeout(10_000), headers: { Authorization: "Bearer " + env.STAGING_DEPLOYMENT_TOKEN } });
    if (!response.ok) { await response.body?.cancel(); throw new Error("Trace route state is unverified"); }
    const readback = await response.json();
    if (readback?.success !== true || readback.result?.enabled !== true || readback.result.previews_enabled !== false) {
      throw new Error("Trace route state is unverified");
    }
  };
  const closureContext = { directory, binding: traceBinding, worker, verifyOpen, site, applicationFetch };
  if (!recovering) {
    const access = requireDocumentAccess(env);
    await worker.verifyClosed(identity);
    await mkdir(directory, { mode: 0o700 });
    await writeTracePhase(directory, "retained.json", traceBinding);
    const requireReadyTail = () => {
      if (tail.stream() !== "ready") throw new Error("Trace stopped during route opening");
    };
    const openingWorker = createClarityStagingWorker({
      ...workerOptions,
      async controlPlaneFetch(url, options) {
        if (options.method === "POST") {
          // Opening can await native identity reads before it reaches its only write.
          requireReadyTail();
          await writeTracePhase(directory, "route-opening.json", traceBinding);
          requireReadyTail();
        }
        return workerOptions.controlPlaneFetch(url, options);
      },
    });
    let report = { passed: false };
    let closure;
    try {
      await tail.start();
      requireReadyTail();
      await openingWorker.open(identity);
      await writeTracePhase(directory, "route-opened.json", traceBinding);
      requireReadyTail();
      const version = await inspectVersionMetadata(identity, env, metadataRequest);
      report = { version, passed: false };
      if (version.identity === "matched" && tail.stream() === "ready") {
        report = await inspectDocumentReport(version, site, identity, access, applicationFetch, documentRequest, tail);
      }
    } catch { /* Keep only the completed safe observations. */ }
    finally {
      closure = await settleDocumentTrace(tail, closureContext);
    }
    return { ...report, trace: report.trace ?? tail.streamEvidence(), closure,
      passed: report.passed && closure.worker.passed && closure.socketClosed && closure.tail.disposition === "absent" };
  }
  const closure = await settleDocumentTrace(tail, closureContext);
  return { closure, passed: closure.worker.passed && closure.socketClosed &&
    ["not-started", "absent"].includes(closure.tail.disposition) };
}

async function collectClarityDocumentDiagnostic(command, env, {
  evidence, controlPlaneFetch = fetch, applicationFetch = fetch, documentRequest = requestClarityDiagnosticOnce,
  metadataRequest = requestClarityDiagnosticOnce,
  connectTail, waitForTrace, writeTraceCheckpoint = checkpoint =>
    process.stdout.write("Clarity Worker trace " + JSON.stringify(checkpoint) + "\n"),
} = {}) {
  let report = { passed: false };
  if (command === "close-trace") {
    report.closure = { worker: { parkedVerified: false, passed: false }, socketClosed: false,
      tail: { disposition: "unconfirmed" } };
  }
  try {
    const dispatch = readClarityDispatchInputs(env);
    const trace = env.INSPECT_WORKER_TRACE ?? "false";
    const tracedCommand = command === "trace-documents" || command === "close-trace";
    if (env.INSPECT_APPLICATION_DOCUMENTS !== "true" || env.INSPECT_PROVIDER_TAG !== "false" ||
        trace !== (tracedCommand ? "true" : "false") ||
        !isAbsolute(env.RUNNER_TEMP ?? "")) throw new Error("Invalid document dispatch");
    const site = requireObservabilityStagingOrigin(env.DEPLOY_URL);
    const directory = join(env.RUNNER_TEMP, "clarity-document-diagnostic");
    const binding = { runId: dispatch.currentRunId, scopeSha256: dispatch.scopeSha256,
      sourceRevision: dispatch.revision, predecessorRunId: dispatch.descriptor.runId };
    const predecessorHead = dispatch.descriptor.headSha;
    const openConfirmed = env.CLARITY_DOCUMENT_OPEN_OUTCOME === "success";
    const workerOptions = {
      origin: site.origin, revision: predecessorHead, deploymentMetadataOnly: true, accountId: env.STAGING_ACCOUNT_ID,
      deploymentToken: env.STAGING_DEPLOYMENT_TOKEN, controlPlaneFetch, anonymousFetch: applicationFetch,
    };
    const retainedWorker = () => createClarityStagingWorker(workerOptions);
    if (tracedCommand) {
      report = await runDocumentTrace(command, env, {
        directory, binding, dispatch, site, workerOptions, worker: retainedWorker(), evidence, applicationFetch,
        documentRequest, metadataRequest, connectTail, waitForTrace, writeTraceCheckpoint,
      });
    } else if (command === "open-documents") {
      requireDocumentAccess(env);
      const identity = await readPredecessor(site.origin, dispatch, env, evidence);
      const worker = retainedWorker();
      await worker.verifyClosed(identity);
      // Persist the exact verified identity before any opening can occur. Exclusive creation
      // also prevents a second opening in this runner, including after an ambiguous response.
      await mkdir(directory, { mode: 0o700 });
      await writeFile(join(directory, "retained.json"), JSON.stringify({ ...binding, identity }) + "\n",
        { mode: 0o600, flag: "wx" });
      report = { openingRecorded: true, openConfirmed: false, passed: false };
      await worker.open(identity);
      report = { openingRecorded: true, openConfirmed: true, passed: true };
    } else if (command === "inspect-documents" && openConfirmed) {
      const identity = await readDocumentIdentity(directory, binding, site.hostname, predecessorHead);
      const access = requireDocumentAccess(env);
      // Validate control-plane inputs before constructing the only version metadata request.
      retainedWorker();
      const version = await inspectVersionMetadata(identity, env, metadataRequest);
      report = { version, passed: false };
      if (version.identity !== "mismatch") {
        report = await inspectDocumentReport(version, site, identity, access, applicationFetch, documentRequest);
      }
    } else if (command === "close-documents") {
      // The private record was verified before the opening and is bound to this run and
      // source. Closure must remain available even if the GitHub artifact service is down.
      const identity = await readDocumentIdentity(directory, binding, site.hostname, predecessorHead);
      report = await closeDocumentRoute(retainedWorker(), identity, openConfirmed, site.origin, applicationFetch);
    }
  } catch {
    // Report only safe guard outcomes, never raw transport errors or application data.
  }
  return report;
}

export async function runClarityDocumentDiagnostic(command, env, {
  writeReport = report => process.stdout.write(report), ...dependencies
} = {}) {
  const report = await collectClarityDocumentDiagnostic(command, env, dependencies);
  writeReport(JSON.stringify(report) + "\n");
  return report.passed;
}

async function runClarityTraceCli() {
  const { stdout } = process;
  const recordOutputFailure = () => { process.exitCode = 1; };
  // A lost output pipe can fail a checkpoint while the route and tail still need cleanup.
  stdout.on("error", recordOutputFailure);
  const report = await collectClarityDocumentDiagnostic("trace-documents", process.env);
  const writeReport = promisify(stdout.write.bind(stdout));
  await writeReport(JSON.stringify(report) + "\n").catch(recordOutputFailure);
  // The native WebSocket can keep this process alive after the close deadline. The
  // cleanup attempts and the output write have settled, so the workflow can reconcile.
  if (!report.passed && report.closure?.socketClosed === false) process.exit(1);
  return report.passed;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length < 2 || process.argv.length > 3) throw new Error("Unexpected diagnostic arguments");
    const command = process.argv[2];
    const passed = command === undefined ? await runClarityStagingPreflightDiagnostic(process.env)
      : command === "trace-documents" ? await runClarityTraceCli()
        : await runClarityDocumentDiagnostic(command, process.env);
    if (!passed) process.exitCode = 1;
  } catch {
    process.stdout.write('{"passed":false}\n');
    process.exitCode = 1;
  }
}
