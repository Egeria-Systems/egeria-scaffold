import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { updateAnalyticsCertificationWorkerRoute } from "./analytics-certification-provider-receipt.mjs";
import {
  createObservabilityStagingWorker,
  readGitHubEvidence,
  readObservabilityDeployVersion,
  requireObservabilityStagingIdentity,
  requireObservabilityStagingOrigin,
} from "./observability-staging-worker.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const workerName = "integration-test-deploy";
const predecessorRun = {
  id: "47917238124",
  revision: "80b0ae1cc489160694f57ce92223db3bf8fb37a9",
  parkedArtifactId: 16107973993,
  closureArtifactId: 16107762964,
};
const documentPath = "/en-CA";
const documentTitle = "<title>Web3Forms Certification</title>";
const readOnlyHeaders = { "User-Agent": "egeria-web3forms-staging" };
const htmlLimit = 512 * 1024;
const jsonReportLimit = 1024 * 1024;
const browserCases = {
  "web3forms-contact.spec.ts": 7,
  "site-quality.spec.ts": 7,
  "site-routing.spec.ts": 2,
  "multilingual-routing.spec.ts": 2,
};
const totalBrowserCases = Object.values(browserCases).reduce((total, count) => total + count, 0);

function stagingError(reason) {
  const code = "WEB3FORMS_STAGING_" + reason;
  return Object.assign(new Error(code), { code });
}

function isDenied(status) {
  return status === 401 || status === 403;
}

export async function readWeb3FormsStagingPredecessor({ origin, revision }, evidence) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  try {
    const run = await evidence.readRun(predecessorRun.id);
    if (run?.id !== Number(predecessorRun.id) || run.path !== ".github/workflows/booking-calendly-certification.yml" ||
        run.event !== "workflow_dispatch" || run.head_branch !== "main" || run.run_attempt !== 1 ||
        run.status !== "completed" || run.conclusion !== "success" || run.head_sha !== predecessorRun.revision ||
        run.repository?.full_name !== repository || run.head_repository?.full_name !== repository ||
        run.head_sha === revision || !await evidence.requireAncestor(run.head_sha)) throw stagingError("PREDECESSOR_INVALID");

    const parked = await evidence.readArtifact(run, "booking-calendly-parked-worker-identity", "worker-identity.json",
      false, predecessorRun.parkedArtifactId);
    const closure = await evidence.readArtifact(run, "booking-calendly-staging-closure", "closure-receipt.json",
      false, predecessorRun.closureArtifactId);
    const identity = requireObservabilityStagingIdentity(parked, hostname, run.head_sha);
    const closed = requireObservabilityStagingIdentity(closure, hostname, run.head_sha);
    if (identity.worker.deploymentId !== closed.worker.deploymentId || identity.worker.versionId !== closed.worker.versionId ||
        closure.workersDevEnabled !== false || closure.previewUrlsEnabled !== false || closure.workerSecretCount !== 0 ||
        !isDenied(closure.anonymousStatus)) throw stagingError("PREDECESSOR_INVALID");
    return closed;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

export function createWeb3FormsStagingWorker({
  origin, revision, accountId, deploymentToken, controlPlaneFetch = fetch, anonymousFetch = fetch,
}) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const worker = createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, controlPlaneFetch });
  return {
    async admit(evidence) {
      const predecessor = await readWeb3FormsStagingPredecessor({ origin, revision }, evidence);
      await worker.preflight(predecessor);
      await verifyAnonymousDenial(origin, anonymousFetch);
      return predecessor;
    },
    verifyClosed(predecessor) {
      return worker.preflight(predecessor);
    },
    async record(predecessor, deploymentOutput) {
      const previous = requireObservabilityStagingIdentity(predecessor, hostname);
      return worker.recordBaseline(previous.worker, readObservabilityDeployVersion(deploymentOutput));
    },
    async open(deployment) {
      const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
      await worker.verifyParked(identity.worker);
      const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers/scripts/" + workerName;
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
    },
  };
}

function accessHeaders(clientId, clientSecret) {
  if (!/^\S+$/u.test(clientId ?? "") || !/^\S+$/u.test(clientSecret ?? "")) throw stagingError("ACCESS_INVALID");
  return { ...readOnlyHeaders, "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret };
}

function readDocument(site, request, headers) {
  return request(new URL(documentPath, site), { headers, redirect: "error", signal: AbortSignal.timeout(5000) });
}

function cancelResponse(response) {
  void response.body?.cancel().catch(() => {});
}

async function verifyAnonymousDenial(origin, request = fetch) {
  const response = await readDocument(requireObservabilityStagingOrigin(origin), request, readOnlyHeaders);
  const { status } = response;
  cancelResponse(response);
  if (!isDenied(status)) throw stagingError("ANONYMOUS_ALLOWED");
  return status;
}

async function hasSiteTitle(response) {
  if (response.status !== 200 || !/^text\/html(?:;|$)/iu.test(response.headers.get("content-type") ?? "") || !response.body) {
    cancelResponse(response);
    return false;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let html = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return (html + decoder.decode()).includes(documentTitle);
      size += value.byteLength;
      if (size > htmlLimit) return false;
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function verifyWeb3FormsStagingReadiness(
  { origin, revision, identity, clientId, clientSecret },
  { request = fetch, wait = delay } = {},
) {
  const site = requireObservabilityStagingOrigin(origin);
  const { worker: { versionId } } = requireObservabilityStagingIdentity(identity, site.hostname, revision);
  const headers = accessHeaders(clientId, clientSecret);
  await verifyAnonymousDenial(origin, request);
  for (let attempt = 1; attempt <= 8; attempt++) {
    const ready = await readDocument(site, request, headers).then(hasSiteTitle).catch(() => false);
    if (ready) return { anonymousStatus: await verifyAnonymousDenial(origin, request), authorizedStatus: 200, versionId };
    if (attempt < 8) await wait(1000);
  }
  throw stagingError("READINESS_UNVERIFIED");
}

export function readWeb3FormsBrowserResults(report) {
  const refuse = () => { throw stagingError("BROWSER_EVIDENCE_INVALID"); };
  if (report?.stats?.expected !== totalBrowserCases || report.stats.skipped !== 0 ||
      report.stats.unexpected !== 0 || report.stats.flaky !== 0 || !Array.isArray(report.errors) || report.errors.length) refuse();
  const counts = Object.fromEntries(Object.keys(browserCases).map(file => [file, 0]));
  const seen = new Set();
  function collect(suites, parent = "") {
    if (!Array.isArray(suites)) refuse();
    for (const suite of suites) {
      const title = parent + "/" + (suite?.title ?? "");
      if (!Array.isArray(suite?.specs)) refuse();
      for (const spec of suite.specs) {
        if (typeof spec?.file !== "string" || typeof spec.title !== "string") refuse();
        const file = basename(spec.file);
        const caseId = file + title + "/" + spec.title;
        const test = spec.tests?.[0];
        if (!Object.hasOwn(counts, file) || seen.has(caseId) || !Array.isArray(spec.tests) || spec.tests.length !== 1 ||
            test?.projectName !== "chromium" || test.expectedStatus !== "passed" || test.status !== "expected" ||
            !Array.isArray(test.results) || test.results.length !== 1 || test.results[0]?.status !== "passed" ||
            test.results[0].retry !== 0) refuse();
        seen.add(caseId);
        counts[file]++;
      }
      if (suite.suites !== undefined) collect(suite.suites, title);
    }
  }
  collect(report.suites);
  if (Object.entries(browserCases).some(([file, count]) => counts[file] !== count)) refuse();
  return { passed: totalBrowserCases, files: counts, providerMode: "intercepted", liveProviderSubmitted: false };
}

async function readBoundedFile(path, maximum) {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size === 0 || stats.size > maximum) throw stagingError("EVIDENCE_INVALID");
  return readFile(path, "utf8");
}

export async function readWeb3FormsBrowserReport(path) {
  const report = JSON.parse(await readBoundedFile(path, jsonReportLimit));
  return readWeb3FormsBrowserResults(report);
}

async function runCommand(command, environment) {
  const {
    DEPLOY_URL: origin, GITHUB_SHA: revision, GITHUB_REF: ref, GITHUB_REPOSITORY: runRepository,
    GITHUB_EVENT_NAME: eventName, GITHUB_RUN_ATTEMPT: attempt, RUNNER_TEMP: runnerTemp,
    CF_ACCESS_CLIENT_ID: clientId, CF_ACCESS_CLIENT_SECRET: clientSecret,
  } = environment;
  if (process.argv.length !== 3 || runRepository !== repository || ref !== "refs/heads/main" ||
      eventName !== "workflow_dispatch" || attempt !== "1" || !/^[0-9a-f]{40}$/u.test(revision ?? "") ||
      revision !== environment.EXPECTED_REVISION || !runnerTemp || !isAbsolute(runnerTemp)) throw stagingError("DISPATCH_INVALID");

  const { hostname } = requireObservabilityStagingOrigin(origin);
  const directory = join(runnerTemp, "web3forms-staging");
  const read = async (name) => JSON.parse(await readBoundedFile(join(directory, name), 8192));
  const write = (name, value) => writeFile(join(directory, name), JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
  if (command === "validate") {
    accessHeaders(clientId, clientSecret);
    return;
  }
  if (command === "browser-receipt") {
    await write("browser-journey.json", await readWeb3FormsBrowserReport(join(directory, "browser-report.json")));
    return;
  }
  if (command === "ready") {
    const identity = await read("worker-identity.json");
    const result = await verifyWeb3FormsStagingReadiness({ origin, revision, identity, clientId, clientSecret });
    await write("readiness.json", { headSha: revision, ...result });
    return;
  }
  if (command === "closed-access") {
    const identity = requireObservabilityStagingIdentity(await read("closed-worker.json"), hostname, revision);
    const anonymousStatus = await verifyAnonymousDenial(origin);
    await write("closure-receipt.json", { ...identity, workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus });
    return;
  }

  const worker = createWeb3FormsStagingWorker({
    origin, revision, accountId: environment.CLOUDFLARE_ACCOUNT_ID, deploymentToken: environment.CLOUDFLARE_DEPLOY_API_TOKEN,
  });
  switch (command) {
    case "preflight": {
      await mkdir(directory, { mode: 0o700 });
      const predecessor = await worker.admit(readGitHubEvidence(environment.GITHUB_TOKEN, directory));
      await write("predecessor.json", predecessor);
      return;
    }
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
      const identity = requireObservabilityStagingIdentity(await read("worker-identity.json"), hostname, revision);
      await worker.close(identity, environment.WEB3FORMS_ROUTE_OPEN_OUTCOME === "success");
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
    const reason = /^(?:WEB3FORMS|OBSERVABILITY)_STAGING_([A-Z_]+)$/u.exec(error?.code ?? "")?.[1];
    process.stderr.write(stagingError(reason ?? "OPERATION_FAILED").code + "\n");
    process.exitCode = 1;
  }
}
