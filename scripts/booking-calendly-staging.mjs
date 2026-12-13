import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { updateAnalyticsCertificationWorkerRoute } from "./analytics-certification-provider-receipt.mjs";
import {
  createObservabilityStagingWorker,
  readAnalyticsPredecessor,
  readGitHubEvidence,
  readObservabilityDeployVersion,
  requireObservabilityStagingIdentity,
  requireObservabilityStagingOrigin,
} from "./observability-staging-worker.mjs";

const workerName = "integration-test-deploy";
const repository = "Egeria-Systems/egeria-scaffold";
const userAgent = "egeria-booking-calendly-staging";
const requestTimeout = 5000;
const maximumReadinessRequests = 8;
const readOnlyHeaders = { "User-Agent": userAgent };
const approvedClosedRun = {
  id: "47798686605",
  revision: "46bb563a465263915ed492207952743aa7f366a2",
  parkedArtifactId: 16053082036,
  closureArtifactId: 16052896278,
};

function stagingError(reason) {
  const code = `CALENDLY_STAGING_${reason}`;
  return Object.assign(new Error(code), { code });
}

export function requireCalendlyEventUrl(value) {
  if (typeof value !== "string" || value.length > 2048 ||
      !/^https:\/\/calendly\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/u.test(value) ||
      URL.parse(value)?.href !== value) throw stagingError("EVENT_INVALID");
  return value;
}

function requirePredecessorInputs({ exerciseRunId = "", cleanupRunId = "", closedRunId = "" }) {
  if (closedRunId === "") {
    const runIdPattern = /^[1-9][0-9]{0,15}$/u;
    if (runIdPattern.test(exerciseRunId) && runIdPattern.test(cleanupRunId) && exerciseRunId !== cleanupRunId) {
      return { exerciseRunId, cleanupRunId };
    }
  } else if (closedRunId === approvedClosedRun.id && exerciseRunId === "" && cleanupRunId === "") {
    return { closedRunId };
  }
  throw stagingError("PREDECESSOR_INVALID");
}

async function readClosedCalendlyPredecessor({ closedRunId, hostname, revision }, evidence) {
  try {
    const run = await evidence.readRun(closedRunId);
    if (run?.id !== Number(approvedClosedRun.id) || run.path !== ".github/workflows/booking-calendly-certification.yml" ||
        run.event !== "workflow_dispatch" || run.head_branch !== "main" || run.run_attempt !== 1 ||
        run.status !== "completed" || run.conclusion !== "failure" || run.head_sha !== approvedClosedRun.revision ||
        run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
        run.head_sha === revision || !await evidence.requireAncestor(run.head_sha)) throw stagingError("PREDECESSOR_INVALID");
    const parked = await evidence.readArtifact(run, "booking-calendly-parked-worker-identity", "worker-identity.json", false, approvedClosedRun.parkedArtifactId);
    const closure = await evidence.readArtifact(run, "booking-calendly-staging-closure", "closure-receipt.json", false, approvedClosedRun.closureArtifactId);
    const identity = requireObservabilityStagingIdentity(parked, hostname, run.head_sha);
    const closedIdentity = requireObservabilityStagingIdentity(closure, hostname, run.head_sha);
    if (identity.worker.deploymentId !== closedIdentity.worker.deploymentId || identity.worker.versionId !== closedIdentity.worker.versionId ||
        closure.workersDevEnabled !== false || closure.previewUrlsEnabled !== false || closure.workerSecretCount !== 0 ||
        (closure.anonymousStatus !== 401 && closure.anonymousStatus !== 403)) throw stagingError("PREDECESSOR_INVALID");
    return closedIdentity;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

export function createCalendlyStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch = fetch, anonymousFetch = fetch }) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const worker = createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch });
  const workersEndpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers`;
  const endpoint = `${workersEndpoint}/scripts/${workerName}`;
  const headers = { Authorization: `Bearer ${deploymentToken}` };
  const request = (url, options) => controlPlaneFetch(url, {
    ...options, redirect: "error", signal: AbortSignal.timeout(10_000),
  });

  async function changeRoute(workerIdentity, enabled) {
    await updateAnalyticsCertificationWorkerRoute(request, endpoint, headers, {
      context: { headSha: revision, environment: workerName, hostname, worker: workerName },
      workerIdentity, enabled,
    });
  }

  return {
    async admit(previousRuns, evidence) {
      const selected = requirePredecessorInputs(previousRuns);
      const predecessor = selected.closedRunId
        ? await readClosedCalendlyPredecessor({ closedRunId: selected.closedRunId, hostname, revision }, evidence)
        : await readAnalyticsPredecessor({ ...selected, hostname }, evidence);
      await worker.preflight(predecessor);
      if (selected.closedRunId) await verifyCalendlyAnonymousDenial(origin, anonymousFetch);
      return predecessor;
    },
    verifyClosed(predecessor) { return worker.preflight(predecessor); },
    async record(predecessor, deploymentOutput) {
      const previous = requireObservabilityStagingIdentity(predecessor, hostname);
      const versionId = readObservabilityDeployVersion(deploymentOutput);
      return worker.recordBaseline(previous.worker, versionId);
    },
    async open(deployment) {
      const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
      await worker.verifyParked(identity.worker);
      await changeRoute(identity, true);
    },
    async close(deployment, openConfirmed) {
      const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
      const account = await request(`${workersEndpoint}/subdomain`, { headers });
      const result = await account.json();
      if (!account.ok || result?.success !== true || hostname !== `${workerName}.${result.result?.subdomain}.workers.dev`) {
        throw stagingError("WORKER_INVALID");
      }
      await changeRoute(identity, false);
      await worker.verifyParked(identity.worker);
      if (openConfirmed !== true) throw stagingError("OPEN_UNCONFIRMED");
    },
  };
}

function accessHeaders(clientId, clientSecret) {
  if (!/^\S+$/u.test(clientId ?? "") || !/^\S+$/u.test(clientSecret ?? "")) throw stagingError("ACCESS_INVALID");
  return { ...readOnlyHeaders, "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret };
}

function probeHealth(site, request, headers) {
  return request(new URL("/api/health", site), {
    headers, redirect: "error", signal: AbortSignal.timeout(requestTimeout),
  });
}

export async function verifyCalendlyAnonymousDenial(origin, request = fetch) {
  const site = requireObservabilityStagingOrigin(origin);
  const response = await probeHealth(site, request, readOnlyHeaders);
  const { body, status } = response;
  void body?.cancel().catch(() => {});
  if (status !== 401 && status !== 403) throw stagingError("ANONYMOUS_ALLOWED");
  return status;
}

export async function verifyCalendlyStagingReadiness(
  { origin, revision, identity, clientId, clientSecret },
  { request = fetch, wait = delay } = {},
) {
  const site = requireObservabilityStagingOrigin(origin);
  const { worker: { versionId } } = requireObservabilityStagingIdentity(identity, site.hostname, revision);
  const headers = accessHeaders(clientId, clientSecret);
  const anonymousStatus = await verifyCalendlyAnonymousDenial(origin, request);
  const attempts = [];
  for (let attempt = 1; attempt <= maximumReadinessRequests; attempt += 1) {
    let outcome = "request-failed";
    let httpStatus = null;
    try {
      const response = await probeHealth(site, request, headers);
      const status = response.status;
      if (Number.isInteger(status) && status >= 100 && status <= 599) httpStatus = status;
      if (status === 200) {
        outcome = "invalid-json";
        const health = await response.json();
        const releaseId = health?.build?.releaseId;
        if (health?.status === "ok" && releaseId === versionId) {
          outcome = "anonymous-recheck-failed";
          const confirmedDenial = await verifyCalendlyAnonymousDenial(origin, request);
          return { anonymousStatus: confirmedDenial, authorizedStatus: 200, versionId };
        }
        outcome = health?.status === "ok" ? "version-mismatch" : "unhealthy";
      } else {
        outcome = "http-status";
        await response.body?.cancel();
      }
    } catch (error) {
      if (error?.code === "CALENDLY_STAGING_ANONYMOUS_ALLOWED") throw error;
      // A running deployment may take a few read-only probes to serve the selected version.
    }
    attempts.push({ outcome, httpStatus });
    if (attempt < maximumReadinessRequests) await wait(1000);
  }
  throw Object.assign(stagingError("READINESS_UNVERIFIED"), { readinessReport: { anonymousStatus, attempts } });
}

async function readBoundedFile(path, maximum) {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size === 0 || stats.size > maximum) throw stagingError("EVIDENCE_INVALID");
  return readFile(path, "utf8");
}

async function runCommand(command, environment) {
  const {
    DEPLOY_URL: origin, GITHUB_SHA: revision, GITHUB_REF: ref, GITHUB_REPOSITORY: runRepository,
    GITHUB_EVENT_NAME: eventName, GITHUB_RUN_ATTEMPT: attempt, RUNNER_TEMP: runnerTemp,
    ANALYTICS_EXERCISE_RUN_ID: exerciseRunId, ANALYTICS_CLEANUP_RUN_ID: cleanupRunId,
    CALENDLY_CLOSED_RUN_ID: closedRunId,
    CF_ACCESS_CLIENT_ID: clientId, CF_ACCESS_CLIENT_SECRET: clientSecret,
  } = environment;
  if (process.argv.length !== 3 || runRepository !== repository || ref !== "refs/heads/main" ||
      eventName !== "workflow_dispatch" || attempt !== "1" || !/^[0-9a-f]{40}$/u.test(revision ?? "") ||
      revision !== environment.EXPECTED_REVISION || !runnerTemp || !isAbsolute(runnerTemp)) throw stagingError("DISPATCH_INVALID");

  const { hostname } = requireObservabilityStagingOrigin(origin);
  const directory = join(runnerTemp, "booking-calendly-staging");
  const read = async (name) => JSON.parse(await readBoundedFile(join(directory, name), 8192));
  const write = (name, value) => writeFile(join(directory, name), `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });

  if (command === "validate") {
    requireCalendlyEventUrl(environment.CALENDLY_TEST_URL);
    accessHeaders(clientId, clientSecret);
    requirePredecessorInputs({ exerciseRunId, cleanupRunId, closedRunId });
    return;
  }
  if (command === "ready") {
    const identity = await read("worker-identity.json");
    const result = await verifyCalendlyStagingReadiness({ origin, revision, identity, clientId, clientSecret });
    await write("readiness.json", { headSha: revision, ...result });
    return;
  }
  if (command === "closed-access") {
    const identity = requireObservabilityStagingIdentity(await read("closed-worker.json"), hostname, revision);
    const anonymousStatus = await verifyCalendlyAnonymousDenial(origin);
    await write("closure-receipt.json", { ...identity, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus });
    return;
  }

  const worker = createCalendlyStagingWorker({
    origin, revision, accountId: environment.CLOUDFLARE_ACCOUNT_ID, deploymentToken: environment.CLOUDFLARE_DEPLOY_API_TOKEN,
  });
  const readPredecessor = () => read("predecessor.json");
  switch (command) {
    case "preflight": {
      await mkdir(directory, { mode: 0o700 });
      const predecessor = await worker.admit({ exerciseRunId, cleanupRunId, closedRunId }, readGitHubEvidence(environment.GITHUB_TOKEN, directory));
      await write("predecessor.json", predecessor);
      return;
    }
    case "verify-closed":
      await worker.verifyClosed(await readPredecessor());
      return;
    case "record": {
      const predecessor = await readPredecessor();
      const output = await readBoundedFile(join(directory, "deploy.log"), 65_536);
      const deployment = await worker.record(predecessor, output);
      await write("worker-identity.json", deployment);
      return;
    }
    case "open":
      await worker.open(await read("worker-identity.json"));
      return;
    case "close": {
      const identity = requireObservabilityStagingIdentity(await read("worker-identity.json"), hostname, revision);
      await worker.close(identity, environment.CALENDLY_ROUTE_OPEN_OUTCOME === "success");
      await write("closed-worker.json", { ...identity, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0 });
      return;
    }
    default: throw stagingError("COMMAND_INVALID");
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await runCommand(process.argv[2], process.env);
  } catch (error) {
    const code = /^(?:CALENDLY|OBSERVABILITY)_STAGING_[A-Z_]+$/u.test(error?.code ?? "")
      ? error.code : "CALENDLY_STAGING_OPERATION_FAILED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
