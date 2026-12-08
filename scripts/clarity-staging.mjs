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
const predecessor = {
  id: "47969037937",
  revision: "e54ab959bfa9397e1ae18ad1839b1abcdd6800cd",
  parkedArtifactId: 16129555254,
  closureArtifactId: 16129525479,
};
const revisionPattern = /^[0-9a-f]{40}$/u;

function stagingError(reason) {
  const code = "CLARITY_STAGING_" + reason;
  return Object.assign(new Error(code), { code });
}

export async function readClarityStagingPredecessor({ origin, revision }, evidence) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  try {
    const run = await evidence.readRun(predecessor.id);
    if (run?.id !== Number(predecessor.id) || run.path !== ".github/workflows/web3forms-certification.yml" ||
        run.head_branch !== "main" || run.event !== "workflow_dispatch" || run.run_attempt !== 1 ||
        run.status !== "completed" || run.conclusion !== "success" || run.head_sha !== predecessor.revision ||
        run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
        !revisionPattern.test(revision ?? "") || run.head_sha === revision || !await evidence.requireAncestor(run.head_sha)) {
      throw stagingError("PREDECESSOR_INVALID");
    }
    const parked = await evidence.readArtifact(run, "web3forms-staging-parked-worker-identity", "worker-identity.json",
      false, predecessor.parkedArtifactId);
    const closure = await evidence.readArtifact(run, "web3forms-staging-closure", "closure-receipt.json",
      false, predecessor.closureArtifactId);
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
      !successfulStatus(grant.collectionStatus) || !Array.isArray(grant.cookies) ||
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
    grant: { preference: "granted", adStorageDenied: true, tagStatus: 200, collectionStatus: grant.collectionStatus, cookies },
    withdrawal: { ...denial("denied"), blockedBeforeReload: withdrawal.blockedBeforeReload },
  };
  if (!isDeepStrictEqual(value, safeReceipt)) throw stagingError("BROWSER_INVALID");
  return safeReceipt;
}

export function readClarityTrafficCheckpoint(value) {
  const refusalKinds = ["applicationMethod", "applicationDiagnostic", "unsupportedRoute", "consentOrWindow", "budget", "providerTransport"];
  const validDisposition = (status) => status === "not-attempted" || status === "unconfirmed" || status === 101 ||
    (Number.isInteger(status) && status >= 200 && status <= 599);
  const { tag, collection } = value?.lanes ?? {};
  if (value?.mode !== "live" || !validDisposition(tag) || !validDisposition(collection) ||
      (collection !== "not-attempted" && tag !== 200)) throw stagingError("CHECKPOINT_INVALID");

  const refusals = Object.fromEntries(refusalKinds.map((kind) => {
    const count = value.refusals?.[kind];
    if (!Number.isSafeInteger(count) || count < 0 || count > 16) throw stagingError("CHECKPOINT_INVALID");
    return [kind, count];
  }));
  const checkpoint = { mode: "live", lanes: { tag, collection }, refusals };
  if (!isDeepStrictEqual(value, checkpoint)) throw stagingError("CHECKPOINT_INVALID");
  return checkpoint;
}

export function createClarityStagingWorker({ origin, revision, accountId, deploymentToken,
  controlPlaneFetch = fetch, anonymousFetch = fetch }) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const worker = createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch });

  async function verifyClosed(previous) {
    await worker.preflight(previous);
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
    process.stderr.write(stagingError(reason ?? "OPERATION_FAILED").code + "\n");
    process.exitCode = 1;
  }
}
