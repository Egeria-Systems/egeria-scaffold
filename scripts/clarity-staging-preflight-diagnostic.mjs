import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { readAnalyticsCertificationWorkerDeployment } from "./analytics-certification-provider-receipt.mjs";
import { verifyCalendlyAnonymousDenial, verifyCalendlyStagingReadiness } from "./booking-calendly-staging.mjs";
import {
  clarityPreflightWorkflow, createClarityStagingWorker, readClarityDispatchInputs, readClarityStagingPredecessor,
  verifyClarityProtectedDispatch,
} from "./clarity-staging.mjs";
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
  if ((env.INSPECT_APPLICATION_DOCUMENTS ?? "false") !== "false" || !["true", "false"].includes(tagSelection)) {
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

async function observeDocument(site, path, navigation, access, request) {
  const target = new URL(path, site);
  const headers = {
    Accept: "text/html", "Accept-Encoding": "identity",
    "CF-Access-Client-Id": access.clientId, "CF-Access-Client-Secret": access.clientSecret,
    ...(navigation ? { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" } : {}),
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

async function inspectDocuments(site, identity, access, applicationFetch, documentRequest) {
  const { anonymousStatus, authorizedStatus } = await verifyCalendlyStagingReadiness({
    origin: site.origin, revision: identity.headSha, identity, ...access,
  }, { request: applicationFetch });
  const observations = [];
  for (const path of documentPaths) {
    for (const navigation of [false, true]) {
      observations.push(await observeDocument(site, path, navigation, access, documentRequest));
    }
  }
  const observationComplete = observations.every(observation => observation.responseReceived && !observation.metadataAmbiguous);
  return { versionHealthVerified: true, anonymousStatus, authorizedStatus, observationComplete, observations,
    passed: observationComplete && observations.every(observation => observation.accessStatus !== "denied" &&
      !["invalid", "missing", "outside-origin"].includes(observation.redirect)) };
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

export async function runClarityDocumentDiagnostic(command, env, {
  evidence, controlPlaneFetch = fetch, applicationFetch = fetch, documentRequest = requestClarityDiagnosticOnce,
  metadataRequest = requestClarityDiagnosticOnce, writeReport = report => process.stdout.write(report),
} = {}) {
  let report = { passed: false };
  try {
    const dispatch = readClarityDispatchInputs(env);
    if (env.INSPECT_APPLICATION_DOCUMENTS !== "true" || env.INSPECT_PROVIDER_TAG !== "false" ||
        !isAbsolute(env.RUNNER_TEMP ?? "")) throw new Error("Invalid document dispatch");
    const site = requireObservabilityStagingOrigin(env.DEPLOY_URL);
    const directory = join(env.RUNNER_TEMP, "clarity-document-diagnostic");
    const binding = { runId: dispatch.currentRunId, scopeSha256: dispatch.scopeSha256,
      sourceRevision: dispatch.revision, predecessorRunId: dispatch.descriptor.runId };
    const predecessorHead = dispatch.descriptor.headSha;
    const openConfirmed = env.CLARITY_DOCUMENT_OPEN_OUTCOME === "success";
    const retainedWorker = () => createClarityStagingWorker({
      origin: site.origin, revision: predecessorHead, deploymentMetadataOnly: true, accountId: env.STAGING_ACCOUNT_ID,
      deploymentToken: env.STAGING_DEPLOYMENT_TOKEN, controlPlaneFetch, anonymousFetch: applicationFetch,
    });
    if (command === "open-documents") {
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
        try {
          report = { version, ...await inspectDocuments(site, identity, access, applicationFetch, documentRequest) };
        } catch (error) {
          const unavailable = error?.code === "CALENDLY_STAGING_READINESS_UNVERIFIED";
          report = { ...report, versionHealthVerified: false,
            readinessStatus: unavailable ? "protected-health-unverified" : "anonymous-denial-unverified",
            ...(unavailable ? { readiness: error.readinessReport } : {}) };
        }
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
  writeReport(JSON.stringify(report) + "\n");
  return report.passed;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length < 2 || process.argv.length > 3) throw new Error("Unexpected diagnostic arguments");
    const passed = process.argv.length === 2 ? await runClarityStagingPreflightDiagnostic(process.env)
      : await runClarityDocumentDiagnostic(process.argv[2], process.env);
    if (!passed) process.exitCode = 1;
  } catch {
    process.stdout.write('{"passed":false}\n');
    process.exitCode = 1;
  }
}
