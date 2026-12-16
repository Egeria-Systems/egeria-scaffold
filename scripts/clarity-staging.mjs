import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { updateAnalyticsCertificationWorkerRoute } from "./analytics-certification-provider-receipt.mjs";
import { verifyCalendlyAnonymousDenial, verifyCalendlyStagingReadiness } from "./booking-calendly-staging.mjs";
import {
  createObservabilityStagingWorker,
  readGitHubEvidence,
  readObservabilityDeployVersion,
  requireObservabilityStagingIdentity,
  requireObservabilityStagingOrigin,
} from "./observability-staging-worker.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const workerName = "integration-test-deploy";
export const clarityStagingPredecessor = Object.freeze({
  id: 49839793013,
  workflow: "clarity-certification.yml",
  workflowId: 445402330,
  jobId: 153591583381,
  revision: "53c0dc55843ace8e8176ccb30cf63b50fc196c96",
  conclusion: "failure",
  parkedArtifact: Object.freeze({
    id: 17024149201,
    name: "clarity-staging-parked-worker-identity",
    digest: "378a87dba35e03fd732ccb6255447cfbe7564a8937583e7040875fee37a36a7e",
  }),
  closureArtifact: Object.freeze({
    id: 17024671102,
    name: "clarity-staging-closure",
    digest: "8fbe716f2719427daea6e152b10e644e46f5e69e4b92688aaab04fd0fe25ec18",
  }),
});
const predecessor = clarityStagingPredecessor;
const requiredProtectedSteps = [
  ["Deploy closed Worker", 18, "success"],
  ["Upload parked Worker identity", 19, "success"],
  ["Open protected Worker route", 20, "success"],
  ["Verify protected readiness", 21, "success"],
  ["Test protected Clarity journey", 22, "failure"],
  ["Record protected browser outcomes", 23, "skipped"],
  ["Close protected Worker route", 24, "success"],
  ["Verify closed anonymous access", 25, "success"],
  ["Upload staging closure evidence", 26, "success"],
  ["Upload protected staging receipt", 27, "skipped"],
  ["Report protected traffic checkpoint", 28, "success"],
];
const revisionPattern = /^[0-9a-f]{40}$/u;

function stagingError(reason) {
  const code = "CLARITY_STAGING_" + reason;
  return Object.assign(new Error(code), { code });
}

function requireProtectedClosure(result, run) {
  const jobs = result?.jobs;
  if (!Array.isArray(jobs) || result.total_count !== jobs.length) throw stagingError("PREDECESSOR_INVALID");
  const protectedJobs = jobs.filter(job => job?.name === "verify-and-deploy" || job?.id === predecessor.jobId);
  const job = protectedJobs[0];
  if (protectedJobs.length !== 1 || job.id !== predecessor.jobId || job.name !== "verify-and-deploy" ||
      job.run_id !== run.id || job.run_attempt !== 1 || job.head_sha !== run.head_sha ||
      job.status !== "completed" || job.conclusion !== predecessor.conclusion || !Array.isArray(job.steps)) {
    throw stagingError("PREDECESSOR_INVALID");
  }
  for (const [name, number, conclusion] of requiredProtectedSteps) {
    const matching = job.steps.filter(step => step?.name === name || step?.number === number);
    const step = matching[0];
    if (matching.length !== 1 || step.name !== name || step.number !== number ||
        step.status !== "completed" || step.conclusion !== conclusion) throw stagingError("PREDECESSOR_INVALID");
  }
}

export async function readClarityStagingPredecessor({ origin, revision }, evidence) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  try {
    const run = await evidence.readRun(String(predecessor.id));
    if (run?.id !== predecessor.id || run.workflow_id !== predecessor.workflowId ||
        run.path !== ".github/workflows/" + predecessor.workflow ||
        run.head_branch !== "main" || run.event !== "workflow_dispatch" || run.run_attempt !== 1 ||
        run.status !== "completed" || run.conclusion !== predecessor.conclusion || run.head_sha !== predecessor.revision ||
        run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
        !revisionPattern.test(revision ?? "") || run.head_sha === revision || !await evidence.requireAncestor(run.head_sha)) {
      throw stagingError("PREDECESSOR_INVALID");
    }
    requireProtectedClosure(await evidence.readAttemptJobs(run.id, 1), run);
    const { parkedArtifact, closureArtifact } = predecessor;
    const parked = await evidence.readArtifact(run, parkedArtifact.name, "worker-identity.json",
      false, parkedArtifact.id, parkedArtifact.digest);
    const closure = await evidence.readArtifact(run, closureArtifact.name, "closure-receipt.json",
      false, closureArtifact.id, closureArtifact.digest);
    const identity = requireObservabilityStagingIdentity(parked, hostname, run.head_sha);
    const closed = requireObservabilityStagingIdentity(closure, hostname, run.head_sha);
    if (!isDeepStrictEqual(identity, closed) || closure.workersDevEnabled !== false ||
        closure.previewUrlsEnabled !== false || closure.workerSecretCount !== 0 ||
        ![401, 403].includes(closure.anonymousStatus)) throw stagingError("PREDECESSOR_INVALID");
    return closed;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

function successfulStatus(status) {
  return Number.isInteger(status) && status >= 200 && status < 300;
}

function denial(preference) {
  return { attempts: 0, cookieCount: 0, preference };
}

export function readClarityBrowserReceipt(value, mode) {
  const { grant, withdrawal } = value ?? {};
  if (!["controlled", "live"].includes(mode) || value?.mode !== mode || grant?.tagStatus !== 200 ||
      (mode === "live" && grant.sdkStatus !== 200) || !successfulStatus(grant.collectionStatus) || !Array.isArray(grant.cookies) ||
      grant.cookies.length < 1 || grant.cookies.length > 4 ||
      !Number.isSafeInteger(withdrawal?.blockedBeforeReload) ||
      withdrawal.blockedBeforeReload < 0 || withdrawal.blockedBeforeReload > 16) {
    throw stagingError("BROWSER_INVALID");
  }
  const cookies = grant.cookies.map((cookie) => {
    const { name, scope, path } = cookie ?? {};
    if (!["_clck", "_clsk"].includes(name) || !["exact-host", "account-site"].includes(scope) ||
        path !== "/") throw stagingError("BROWSER_INVALID");
    return { name, scope, path };
  });
  if (new Set(cookies.map(({ name, scope }) => name + ":" + scope)).size !== cookies.length) {
    throw stagingError("BROWSER_INVALID");
  }
  if (mode === "controlled" && (!cookies.some(({ name, scope }) => name === "_clck" && scope === "exact-host") ||
      !cookies.some(({ name, scope }) => name === "_clsk" && scope === "account-site"))) {
    throw stagingError("BROWSER_INVALID");
  }
  const safeReceipt = {
    mode,
    freshDenial: denial("absent"),
    persistedDenial: denial("denied"),
    grant: {
      preference: "granted", adStorageDenied: true, tagStatus: 200,
      ...(mode === "live" ? { sdkStatus: 200 } : {}),
      collectionStatus: grant.collectionStatus, cookies,
    },
    withdrawal: { ...denial("denied"), blockedBeforeReload: withdrawal.blockedBeforeReload },
  };
  if (!isDeepStrictEqual(value, safeReceipt)) throw stagingError("BROWSER_INVALID");
  return safeReceipt;
}

function isReportedDestinationList(value, pattern) {
  return Array.isArray(value) && value.length <= 8 &&
    value.every((entry, index) => typeof entry === "string" && pattern.test(entry) &&
      (index === 0 || value[index - 1] < entry));
}

function readTagDestinationRefusal(value) {
  const { matchesApprovedDestinations, approvedSdkPresent, approvedCollectorPresent, destinationCount,
    sdkVersions, collectorHosts } = value ?? {};
  if (matchesApprovedDestinations !== false ||
      typeof approvedSdkPresent !== "boolean" || typeof approvedCollectorPresent !== "boolean" ||
      !Number.isSafeInteger(destinationCount) || destinationCount < 0 || destinationCount > 1024 * 1024 ||
      !isReportedDestinationList(sdkVersions, /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/u) ||
      !isReportedDestinationList(collectorHosts, /^(?:[a-z]|www)\.clarity\.ms$/u) ||
      sdkVersions.length + collectorHosts.length > destinationCount ||
      (destinationCount === 2 && approvedSdkPresent && approvedCollectorPresent)) {
    throw stagingError("CHECKPOINT_INVALID");
  }
  return { matchesApprovedDestinations, approvedSdkPresent, approvedCollectorPresent, destinationCount, sdkVersions, collectorHosts };
}

export function readClarityTrafficCheckpoint(value) {
  const refusalKinds = ["applicationMethod", "applicationDiagnostic", "unsupportedRoute", "consentOrWindow", "budget", "providerTransport"];
  const validDisposition = (status) => status === "not-attempted" || status === "unconfirmed" || status === 101 ||
    (Number.isInteger(status) && status >= 200 && status <= 599);
  const { tag, sdk, collection } = value?.lanes ?? {};
  if (value?.mode !== "live" || ![tag, sdk, collection].every(validDisposition) ||
      (sdk !== "not-attempted" && tag !== 200) ||
      (collection !== "not-attempted" && sdk !== 200)) throw stagingError("CHECKPOINT_INVALID");

  const refusals = Object.fromEntries(refusalKinds.map((kind) => {
    const count = value.refusals?.[kind];
    if (!Number.isSafeInteger(count) || count < 0 || count > 16) throw stagingError("CHECKPOINT_INVALID");
    return [kind, count];
  }));
  const checkpoint = { mode: "live", lanes: { tag, sdk, collection }, refusals };
  const denialReloadSteps = ["persisted-denial-observation", "persisted-denial-controls", "persisted-denial-assertions"];
  if (value.preProviderStep !== undefined) {
    const preProviderSteps = ["browser-setup", "navigation", "origin", "document-status", "consent-controls", "fresh-denial",
      "persisted-denial", "persisted-denial-click", "persisted-denial-reload", ...denialReloadSteps,
      "grant-interaction", "awaiting-tag"];
    if (!preProviderSteps.includes(value.preProviderStep) || [tag, sdk, collection].some(status => status !== "not-attempted")) {
      throw stagingError("CHECKPOINT_INVALID");
    }
    checkpoint.preProviderStep = value.preProviderStep;
  }
  if (value.initialDocument !== undefined) {
    const { status, matchesSiteOrigin, declineControl } = value.initialDocument ?? {};
    const step = checkpoint.preProviderStep;
    if (!["origin", "document-status", "consent-controls"].includes(step) || typeof matchesSiteOrigin !== "boolean" ||
        (status !== null && (!Number.isInteger(status) || status < 200 || status > 599)) ||
        (step !== "origin" && !matchesSiteOrigin)) throw stagingError("CHECKPOINT_INVALID");
    if (step === "consent-controls") {
      if (status === null || status >= 300 || !["not-checked", "absent", "hidden", "visible"].includes(declineControl)) {
        throw stagingError("CHECKPOINT_INVALID");
      }
    } else if (declineControl !== "not-checked") throw stagingError("CHECKPOINT_INVALID");
    checkpoint.initialDocument = { status, matchesSiteOrigin, declineControl };
  }
  if (value.persistedDenialReload !== undefined) {
    const { status, matchesSiteOrigin, preference } = value.persistedDenialReload ?? {};
    if (!denialReloadSteps.includes(checkpoint.preProviderStep) || typeof matchesSiteOrigin !== "boolean" ||
        (status !== null && (!Number.isInteger(status) || status < 200 || status > 599)) ||
        (preference !== null && (!matchesSiteOrigin || !["absent", "denied", "granted", "invalid"].includes(preference)))) {
      throw stagingError("CHECKPOINT_INVALID");
    }
    checkpoint.persistedDenialReload = { status, matchesSiteOrigin, preference };
  }
  if (value.scriptFailure !== undefined) {
    const { lane, stage, tagDestinations } = value.scriptFailure ?? {};
    if (!["tag", "sdk"].includes(lane) || !["headers", "body", "destinations", "consent", "delivery"].includes(stage) ||
        checkpoint.lanes[lane] !== 200 || (lane === "tag" && sdk !== "not-attempted") ||
        (lane === "sdk" && stage === "destinations") || collection !== "not-attempted" || refusals.providerTransport === 0) {
      throw stagingError("CHECKPOINT_INVALID");
    }
    checkpoint.scriptFailure = { lane, stage };
    if (tagDestinations !== undefined) {
      if (lane !== "tag" || stage !== "destinations") throw stagingError("CHECKPOINT_INVALID");
      checkpoint.scriptFailure.tagDestinations = readTagDestinationRefusal(tagDestinations);
    }
  }
  if (!isDeepStrictEqual(value, checkpoint)) throw stagingError("CHECKPOINT_INVALID");
  return checkpoint;
}

export function createClarityStagingWorker({ origin, revision, accountId, deploymentToken,
  controlPlaneFetch = fetch, anonymousFetch = fetch }) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const worker = createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch });

  async function verifyClosed(previous) {
    await worker.preflight(requireObservabilityStagingIdentity(previous, hostname, predecessor.revision));
    await verifyCalendlyAnonymousDenial(origin, anonymousFetch);
  }

  return {
    async admit(evidence) {
      const previous = await readClarityStagingPredecessor({ origin, revision }, evidence);
      await verifyClosed(previous);
      return previous;
    },
    verifyClosed,
    async record(previous, deployOutput) {
      const identity = requireObservabilityStagingIdentity(previous, hostname, predecessor.revision);
      return worker.recordBaseline(identity.worker, readObservabilityDeployVersion(deployOutput));
    },
    async open(deployment) {
      const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
      await worker.verifyParked(identity.worker);
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}`;
      const request = (url, options) => controlPlaneFetch(url, {
        ...options, redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      await updateAnalyticsCertificationWorkerRoute(request, endpoint, { Authorization: "Bearer " + deploymentToken }, {
        context: { headSha: revision, environment: workerName, hostname, worker: workerName },
        workerIdentity: identity, enabled: true,
      });
    },
    async close(deployment, openConfirmed) {
      const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
      await worker.close(identity);
      await worker.verifyParked(identity.worker);
      if (openConfirmed !== true) throw stagingError("OPEN_UNCONFIRMED");
      return identity;
    },
  };
}

async function readBoundedFile(path, maximum = 8192) {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size < 1 || stats.size > maximum) throw stagingError("EVIDENCE_INVALID");
  return readFile(path, "utf8");
}

async function runCommand(command, env) {
  const { DEPLOY_URL: origin, GITHUB_REPOSITORY: currentRepository, GITHUB_REF: ref,
    GITHUB_EVENT_NAME: event, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: revision, RUNNER_TEMP: runnerTemp } = env;
  if (process.argv.length !== 3 || currentRepository !== repository || ref !== "refs/heads/main" ||
      event !== "workflow_dispatch" || attempt !== "1" || !revisionPattern.test(revision ?? "") ||
      revision !== env.EXPECTED_REVISION || !runnerTemp || !isAbsolute(runnerTemp)) throw stagingError("DISPATCH_INVALID");

  const { hostname } = requireObservabilityStagingOrigin(origin);
  const directory = join(runnerTemp, "clarity-staging");
  const read = async (name) => JSON.parse(await readBoundedFile(join(directory, name)));
  const write = (name, value) => writeFile(join(directory, name), JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
  const access = { clientId: env.CF_ACCESS_CLIENT_ID, clientSecret: env.CF_ACCESS_CLIENT_SECRET };
  switch (command) {
    case "validate":
      if (!/^[a-z0-9]{8,32}$/u.test(env.MICROSOFT_CLARITY_PROJECT_ID ?? "") ||
          !/^\S+$/u.test(access.clientId ?? "") || !/^\S+$/u.test(access.clientSecret ?? "")) throw stagingError("INPUT_INVALID");
      return;
    case "preview-receipt":
    case "browser-receipt": {
      const kind = command === "preview-receipt" ? "preview" : "browser";
      const mode = kind === "preview" ? "controlled" : "live";
      await write(kind + "-journey.json", readClarityBrowserReceipt(await read(kind + "-result.json"), mode));
      return;
    }
    case "browser-checkpoint": {
      const checkpoint = readClarityTrafficCheckpoint(await read("browser-result.json.checkpoint"));
      process.stdout.write("Clarity traffic checkpoint " + JSON.stringify(checkpoint) + "\n");
      return;
    }
    case "ready": {
      const identity = await read("worker-identity.json");
      const result = await verifyCalendlyStagingReadiness({ origin, revision, identity, ...access });
      await write("readiness.json", { headSha: revision, ...result });
      return;
    }
    case "closed-access": {
      const identity = requireObservabilityStagingIdentity(await read("closed-worker.json"), hostname, revision);
      const anonymousStatus = await verifyCalendlyAnonymousDenial(origin);
      await write("closure-receipt.json", { ...identity, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus });
      return;
    }
  }

  const worker = createClarityStagingWorker({ origin, revision, accountId: env.CLOUDFLARE_ACCOUNT_ID,
    deploymentToken: env.CLOUDFLARE_DEPLOY_API_TOKEN });
  switch (command) {
    case "preflight":
      await mkdir(directory, { mode: 0o700 });
      await write("predecessor.json", await worker.admit(readGitHubEvidence(env.GITHUB_TOKEN, directory)));
      return;
    case "verify-closed":
      await worker.verifyClosed(await read("predecessor.json"));
      return;
    case "record": {
      const output = await readBoundedFile(join(directory, "deploy.log"), 65_536);
      await write("worker-identity.json", await worker.record(await read("predecessor.json"), output));
      return;
    }
    case "open":
      await worker.open(await read("worker-identity.json"));
      return;
    case "close": {
      const identity = await worker.close(await read("worker-identity.json"), env.CLARITY_ROUTE_OPEN_OUTCOME === "success");
      await write("closed-worker.json", identity);
      return;
    }
    default:
      throw stagingError("COMMAND_INVALID");
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await runCommand(process.argv[2], process.env);
  } catch (error) {
    const reason = /^(?:CLARITY|CALENDLY|OBSERVABILITY)_STAGING_([A-Z_]+)$/u.exec(error?.code ?? "")?.[1];
    if (process.argv[2] === "ready" && error?.code === "CALENDLY_STAGING_READINESS_UNVERIFIED" && error.readinessReport) {
      process.stderr.write("Clarity readiness checkpoint " + JSON.stringify(error.readinessReport) + "\n");
    }
    process.stderr.write(stagingError(reason ?? "OPERATION_FAILED").code + "\n");
    process.exitCode = 1;
  }
}
