import { mkdtemp, rm } from "node:fs/promises";
import https from "node:https";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAnalyticsCertificationWorkerDeployment } from "./analytics-certification-provider-receipt.mjs";
import { readClarityStagingPredecessor } from "./clarity-staging.mjs";
import { readGitHubEvidence, requireObservabilityStagingOrigin } from "./observability-staging-worker.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const revisionPattern = /^[0-9a-f]{40}$/u;
const accountPattern = /^[0-9a-f]{32}$/u;

export function approvedClarityPreflightDispatch(env) {
  return env.GITHUB_REPOSITORY === repository && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_RUN_ATTEMPT === "1" &&
    revisionPattern.test(env.GITHUB_SHA ?? "") && env.GITHUB_SHA === env.EXPECTED_REVISION;
}

async function readPredecessor(context, env, evidence) {
  if (evidence) return readClarityStagingPredecessor(context, evidence);
  if (!isAbsolute(env.RUNNER_TEMP ?? "")) throw new Error("Invalid runner directory");
  const directory = await mkdtemp(join(env.RUNNER_TEMP, "clarity-preflight-diagnostic-"));
  try {
    return await readClarityStagingPredecessor(context, readGitHubEvidence(env.GITHUB_TOKEN, directory));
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

  let body = "";
  try {
    response.setEncoding("utf8");
    for await (const chunk of response) body += chunk;
  } catch {
    return { ...observed, bodyRead: false };
  }
  try {
    const payload = JSON.parse(body);
    const guards = payload?.success === true ? classify(payload) : null;
    if (guards) return { ...observed, bodyRead: true, payloadValid: true, ...guards };
  } catch { /* The diagnostic projects only safe classifications. */ }
  return { ...observed, bodyRead: true, payloadValid: false };
}

async function inspectPreflight(env, evidence, controlPlaneRequest) {
  const revisionAdmitted = approvedClarityPreflightDispatch(env);
  if (!revisionAdmitted) return { revisionAdmitted, passed: false };
  const { DEPLOY_URL: origin, GITHUB_SHA: revision, STAGING_ACCOUNT_ID: accountId,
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
    identity = await readPredecessor({ origin, revision }, env, evidence);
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

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length !== 2) throw new Error("Unexpected diagnostic arguments");
    if (!await runClarityStagingPreflightDiagnostic(process.env)) process.exitCode = 1;
  } catch {
    process.stdout.write('{"passed":false}\n');
    process.exitCode = 1;
  }
}
