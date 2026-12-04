import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  readAnalyticsCertificationWorker,
  updateAnalyticsCertificationWorkerRoute,
} from "./analytics-certification-provider-receipt.mjs";
import { isAnalyticsWorkersDevHostname, requireAnalyticsStagingOrigin } from "./lib/analytics-staging-origin.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const analyticsWorkflow = ".github/workflows/analytics-certification.yml";
const observabilityWorkflow = ".github/workflows/observability-error-diagnostics-certification.yml";
const workerName = "integration-test-deploy";
const workerIdentityArtifact = "observability-staging-worker-identity";
const cleanupIdentityArtifact = "observability-staging-cleanup-identity";
const recoveryArtifact = "observability-staging-recovery-evidence";
const revisionPattern = /^[a-f0-9]{40}$/u;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const runIdPattern = /^[1-9][0-9]{0,15}$/u;
const cleanupTagPattern = /^observability-cleanup-[1-9][0-9]*-[1-9][0-9]*$/u;
const secretNames = ["BETTER_STACK_INGESTING_HOST", "BETTER_STACK_SOURCE_TOKEN"];
const maxReceiptBytes = 8192;
const maxArchiveBytes = 65536;

function stagingError(reason) {
  const code = `OBSERVABILITY_STAGING_${reason}`;
  return Object.assign(new Error(code), { code });
}

export function requireObservabilityStagingOrigin(origin) {
  try {
    const target = requireAnalyticsStagingOrigin(origin);
    if (isAnalyticsWorkersDevHostname(target.hostname)) return target;
  } catch { /* Report only the allowlisted error. */ }
  throw stagingError("ORIGIN_INVALID");
}

function sameWorker(left, right) {
  return left?.name === workerName && right?.name === workerName &&
    left.deploymentId === right.deploymentId && left.versionId === right.versionId;
}

function isReplacement(previous, retained) {
  return previous.deploymentId !== retained.deploymentId && previous.versionId !== retained.versionId;
}

export function requireObservabilityStagingIdentity(value, hostname, revision = value?.headSha) {
  const worker = value?.worker;
  if (value?.identityKnown !== true || value.environment !== workerName ||
      value.hostname !== hostname || value.headSha !== revision ||
      !revisionPattern.test(revision ?? "") || worker?.name !== workerName ||
      !uuidPattern.test(worker.deploymentId ?? "") || !uuidPattern.test(worker.versionId ?? "")) {
    throw stagingError("WORKER_INVALID");
  }
  return {
    headSha: revision, environment: workerName, hostname, identityKnown: true,
    worker: { name: workerName, deploymentId: worker.deploymentId, versionId: worker.versionId },
  };
}

async function requireEvidenceRun(id, path, allowedConclusions, evidence) {
  if (!runIdPattern.test(id ?? "")) throw stagingError("PREDECESSOR_INVALID");
  const run = await evidence.readRun(id);
  if (String(run?.id) !== id || run.path !== path || run.event !== "workflow_dispatch" || run.run_attempt !== 1 ||
      run.head_branch !== "main" || run.status !== "completed" ||
      !allowedConclusions.includes(run.conclusion) || !revisionPattern.test(run.head_sha ?? "") ||
      !await evidence.requireAncestor(run.head_sha)) throw stagingError("PREDECESSOR_INVALID");
  return run;
}

export async function readAnalyticsPredecessor({ exerciseRunId, cleanupRunId, hostname }, evidence) {
  try {
    if (exerciseRunId === cleanupRunId) throw stagingError("PREDECESSOR_INVALID");
    const exercise = await requireEvidenceRun(exerciseRunId, analyticsWorkflow, ["success"], evidence);
    const cleanup = await requireEvidenceRun(cleanupRunId, analyticsWorkflow, ["success"], evidence);
    if (!(Date.parse(cleanup.created_at) > Date.parse(exercise.updated_at))) throw stagingError("PREDECESSOR_INVALID");
    const receipt = await evidence.readArtifact(cleanup, "analytics-certification-cleanup-receipt", "analytics-certification-receipt.json");
    if (receipt?.schemaVersion !== "3.0.0" || receipt.ok !== true || receipt.mode !== "cleanup" ||
        receipt.subject?.identifier !== "analytics" || receipt.subject.version !== "0.2.0" ||
        receipt.subject.behaviorContractDigest !== "sha256:5a8ac0ab5ae5b7adbd020c96f209c05d7ebe084215393a5a1f4293fe0480184b" ||
        receipt.repository !== repository || receipt.headRef !== "refs/heads/main" ||
        receipt.headSha !== cleanup.head_sha || receipt.exerciseRevision !== exercise.head_sha ||
        receipt.environment !== workerName || receipt.worker !== workerName ||
        receipt.resourceDisposition !== "cloudflare-retained-or-absent-workers-dev-disabled" ||
        receipt.measurements?.workerInitialState !== "present" || receipt.measurements.siteInitialState !== "present" ||
        !Array.isArray(receipt.checks) || !receipt.checks.includes("exercise-identity-reconciled") ||
        !receipt.checks.includes("dedicated-worker-retained-disabled-or-absent") ||
        !receipt.checks.includes("web-analytics-site-retained-manual-or-absent")) throw stagingError("PREDECESSOR_INVALID");
    // Analytics cleanup resolves this artifact by source revision across the repository.
    const artifact = await evidence.readArtifact(exercise, `analytics-certification-worker-identity-${exercise.head_sha}`, "worker-identity.json", true);
    return requireObservabilityStagingIdentity(artifact, hostname, exercise.head_sha);
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

export async function readObservabilityExerciseIdentity({ exerciseRunId, hostname }, evidence) {
  try {
    return (await readRecordedExercise(exerciseRunId, hostname, evidence)).identity;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

async function readRecordedExercise(exerciseRunId, hostname, evidence) {
  const run = await requireEvidenceRun(exerciseRunId, observabilityWorkflow, ["success", "failure", "cancelled", "timed_out"], evidence);
  const artifact = await evidence.readArtifact(run, workerIdentityArtifact, "worker-identity.json");
  return { run, identity: requireObservabilityStagingIdentity(artifact, hostname, run.head_sha) };
}

async function verifyCleanupExercise(cleanup, receipt, exerciseRunId, hostname, evidence) {
  if (receipt?.runId !== String(cleanup.id) || receipt.exerciseRunId !== exerciseRunId ||
      exerciseRunId === String(cleanup.id)) throw stagingError("PREDECESSOR_INVALID");
  const exercise = await readRecordedExercise(exerciseRunId, hostname, evidence);
  const previous = requireObservabilityStagingIdentity(receipt.previous, hostname, exercise.run.head_sha);
  if (!(Date.parse(cleanup.created_at) > Date.parse(exercise.run.updated_at)) ||
      !sameWorker(previous.worker, exercise.identity.worker)) throw stagingError("PREDECESSOR_INVALID");
  return previous;
}

export async function readObservabilityCleanupAttempt({ cleanupRunId, exerciseRunId, hostname }, evidence) {
  try {
    const run = await requireEvidenceRun(cleanupRunId, observabilityWorkflow, ["failure", "cancelled", "timed_out"], evidence);
    const receipt = await evidence.readArtifact(run, recoveryArtifact, "cleanup-attempt.json");
    const cleanupTag = `observability-cleanup-${cleanupRunId}-${run.run_attempt}`;
    if (receipt?.headSha !== run.head_sha || receipt.cleanupTag !== cleanupTag) throw stagingError("PREDECESSOR_INVALID");
    const previous = await verifyCleanupExercise(run, receipt, exerciseRunId, hostname, evidence);
    return { previous, cleanupTag };
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

export async function readObservabilityCleanupPredecessor({ cleanupRunId, hostname }, evidence) {
  try {
    const run = await requireEvidenceRun(cleanupRunId, observabilityWorkflow, ["success"], evidence);
    const receipt = await evidence.readArtifact(run, cleanupIdentityArtifact, "cleanup-identity.json");
    if (receipt?.workersDevEnabled !== false || receipt.previewsEnabled !== false ||
        receipt.temporarySecretsPresent !== false || !cleanupTagPattern.test(receipt.cleanupTag ?? "")) {
      throw stagingError("PREDECESSOR_INVALID");
    }
    const previous = await verifyCleanupExercise(run, receipt, receipt.exerciseRunId, hostname, evidence);
    const retained = requireObservabilityStagingIdentity(receipt.retained, hostname, run.head_sha);
    if (!isReplacement(previous.worker, retained.worker)) throw stagingError("PREDECESSOR_INVALID");
    return retained;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

export function readObservabilityDeployVersion(output) {
  const matches = [...output.matchAll(/^Current Version ID:\s*([a-f0-9-]+)[ \t]*\r?$/gmu)];
  if (matches.length !== 1 || !uuidPattern.test(matches[0][1])) throw stagingError("WORKER_INVALID");
  return matches[0][1];
}

export function createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, cleanupTag, controlPlaneFetch = fetch }) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  if (!revisionPattern.test(revision ?? "") || !/^[a-f0-9]{32}$/u.test(accountId ?? "") ||
      !/^\S+$/u.test(deploymentToken ?? "")) throw stagingError("WORKER_INVALID");
  const workers = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers`;
  const endpoint = `${workers}/scripts/${workerName}`;
  const headers = { Authorization: `Bearer ${deploymentToken}` };
  const request = (url, init = {}) => controlPlaneFetch(url, {
    ...init, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const api = async (url, init = {}) => {
    const response = await request(url, { ...init, headers: { ...headers, ...init.headers } });
    if (!response.ok) throw stagingError("WORKER_INVALID");
    const payload = await response.json();
    if (payload?.success !== true) throw stagingError("WORKER_INVALID");
    return payload.result;
  };
  const requireAccount = async () => {
    const result = await api(`${workers}/subdomain`);
    if (hostname !== `${workerName}.${result?.subdomain}.workers.dev`) throw stagingError("WORKER_INVALID");
  };
  const readWorker = async () => {
    const worker = await readAnalyticsCertificationWorker(request, endpoint, headers);
    if (!worker) throw stagingError("WORKER_INVALID");
    return worker;
  };
  const requireRoute = async (enabled) => {
    const route = await api(`${endpoint}/subdomain`);
    if (route?.enabled !== enabled || route.previews_enabled !== false) throw stagingError("WORKER_INVALID");
  };
  const requireSecrets = async (names) => {
    const secrets = await api(`${endpoint}/secrets`);
    if (!Array.isArray(secrets) || secrets.length !== names.length ||
        names.some((name) => !secrets.some((secret) => secret?.name === name && secret.type === "secret_text"))) {
      throw stagingError("WORKER_INVALID");
    }
  };
  const guarded = (operation) => async (...args) => {
    try {
      await requireAccount();
      return await operation(...args);
    } catch (error) {
      throw stagingError(error?.code === "OBSERVABILITY_STAGING_CLEANUP_TAG_MISMATCH" ? "CLEANUP_TAG_MISMATCH" : "WORKER_INVALID");
    }
  };
  const setRoute = (workerIdentity, enabled) => updateAnalyticsCertificationWorkerRoute(request, endpoint, headers, {
    context: { headSha: workerIdentity.headSha, environment: workerName, hostname, worker: workerName },
    workerIdentity, enabled,
  });
  const inspect = async (recorded, enabled, names) => {
    if (!sameWorker(recorded.worker, await readWorker())) throw stagingError("WORKER_INVALID");
    await requireRoute(enabled);
    await requireSecrets(names);
  };
  const verifyCleanupReplacement = async (previous, tag, expectedVersionId) => {
    const worker = await readWorker();
    if (!isReplacement(previous.worker, worker) ||
        (expectedVersionId !== undefined && worker.versionId !== expectedVersionId)) throw stagingError("WORKER_INVALID");
    const version = await api(`${workers}/workers/${workerName}/versions/${worker.versionId}`);
    if (version?.id !== worker.versionId) throw stagingError("WORKER_INVALID");
    if (version.annotations?.["workers/tag"] !== tag) throw stagingError("CLEANUP_TAG_MISMATCH");
    const retained = { ...previous, headSha: revision, worker };
    await inspect(retained, false, []);
    return retained;
  };

  return {
    preflight: guarded(async (previous) => inspect(requireObservabilityStagingIdentity(previous, hostname), false, [])),
    record: guarded(async (previous, versionId) => {
      const predecessor = requireObservabilityStagingIdentity(previous, hostname);
      const worker = await readWorker();
      if (worker.versionId !== versionId || !isReplacement(predecessor.worker, worker)) throw stagingError("WORKER_INVALID");
      const recorded = { ...predecessor, headSha: revision, worker };
      await inspect(recorded, false, secretNames);
      return recorded;
    }),
    open: guarded(async (recorded) => {
      const selected = requireObservabilityStagingIdentity(recorded, hostname, revision);
      await inspect(selected, false, secretNames);
      await setRoute(selected, true);
    }),
    close: guarded(async (recorded) => setRoute(requireObservabilityStagingIdentity(recorded, hostname, revision), false)),
    verifyOpen: guarded(async (recorded) => inspect(requireObservabilityStagingIdentity(recorded, hostname, revision), true, secretNames)),
    cleanup: guarded(async (recorded) => {
      const selected = requireObservabilityStagingIdentity(recorded, hostname);
      if (!cleanupTagPattern.test(cleanupTag ?? "")) throw stagingError("WORKER_INVALID");
      await setRoute(selected, false);
      await inspect(selected, false, secretNames);
      await api(`${endpoint}/secrets-bulk`, {
        method: "PATCH",
        headers: { "Content-Type": "application/merge-patch+json" },
        body: JSON.stringify({
          secrets: Object.fromEntries(secretNames.map((name) => [name, null])),
          version_tags: { "workers/tag": cleanupTag },
        }),
      });
      return verifyCleanupReplacement(selected, cleanupTag);
    }),
    reconcileCleanup: guarded(async (recorded, { cleanupTag: attemptedTag, expectedVersionId }) => {
      const previous = requireObservabilityStagingIdentity(recorded, hostname);
      if (!cleanupTagPattern.test(attemptedTag ?? "") || !uuidPattern.test(expectedVersionId ?? "")) throw stagingError("WORKER_INVALID");
      return verifyCleanupReplacement(previous, attemptedTag, expectedVersionId);
    }),
  };
}

export function selectObservabilityStagingArtifact(list, run, name) {
  const artifact = list?.artifacts?.[0];
  if (list?.total_count !== 1 || !Array.isArray(list.artifacts) || list.artifacts.length !== 1 ||
      artifact?.name !== name || artifact.expired !== false || !Number.isSafeInteger(artifact.id) || artifact.id <= 0 ||
      artifact.workflow_run?.id !== run.id || artifact.workflow_run.head_sha !== run.head_sha ||
      artifact.workflow_run.head_branch !== "main") throw stagingError("PREDECESSOR_INVALID");
  return artifact;
}

function readGitHubEvidence(token, directory) {
  if (!/^\S+$/u.test(token ?? "")) throw stagingError("PREDECESSOR_INVALID");
  const base = `https://api.github.com/repos/${repository}/actions`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  const request = (url, requestHeaders, redirect = "error") => fetch(url, {
    headers: requestHeaders, redirect, signal: AbortSignal.timeout(10000),
  });
  const read = async (path) => {
    const response = await request(`${base}/${path}`, headers);
    if (!response.ok) throw stagingError("PREDECESSOR_INVALID");
    return response.json();
  };
  return {
    readRun: (id) => read(`runs/${id}`),
    requireAncestor(head) {
      try {
        execFileSync("git", ["merge-base", "--is-ancestor", head, "HEAD"], { stdio: "ignore" });
        return true;
      } catch { return false; }
    },
    async readArtifact(run, name, member, revisionNamed = false) {
      const path = revisionNamed ? "artifacts" : `runs/${run.id}/artifacts`;
      const list = await read(`${path}?name=${encodeURIComponent(name)}&per_page=100`);
      const artifact = selectObservabilityStagingArtifact(list, run, name);
      let response = await request(`${base}/artifacts/${artifact.id}/zip`, headers, "manual");
      if (response.status === 302) {
        const location = URL.parse(response.headers.get("location") ?? "");
        if (location?.protocol !== "https:" || location.username || location.password) throw stagingError("PREDECESSOR_INVALID");
        response = await request(location);
      }
      const length = Number(response.headers.get("content-length"));
      if (!response.ok || !Number.isInteger(length) || length < 22 || length > maxArchiveBytes) throw stagingError("PREDECESSOR_INVALID");
      const archive = Buffer.from(await response.arrayBuffer());
      if (archive.length !== length) throw stagingError("PREDECESSOR_INVALID");
      const scratch = await mkdtemp(join(directory, "predecessor-"));
      try {
        const zip = join(scratch, "receipt.zip");
        await writeFile(zip, archive, { mode: 0o600, flag: "wx" });
        const unpack = (args) => execFileSync("unzip", args, { encoding: "utf8", timeout: 5000, maxBuffer: maxReceiptBytes, stdio: ["ignore", "pipe", "pipe"] });
        if (unpack(["-Z1", zip]) !== `${member}\n`) throw stagingError("PREDECESSOR_INVALID");
        return JSON.parse(unpack(["-p", zip, member]));
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
  };
}

async function readBoundedFile(path, maximum) {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size === 0 || stats.size > maximum) throw stagingError("INPUT_INVALID");
  return readFile(path, "utf8");
}

async function runCommand([command, ...rest], env) {
  if (rest.length !== 0 || env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_RUN_ATTEMPT !== "1" || env.GITHUB_SHA !== env.EXPECTED_REVISION ||
      !runIdPattern.test(env.GITHUB_RUN_ID ?? "") || !isAbsolute(env.RUNNER_TEMP ?? "")) throw stagingError("INPUT_INVALID");
  const directory = join(env.RUNNER_TEMP, "observability-staging");
  const read = async (name) => JSON.parse(await readBoundedFile(join(directory, name), maxReceiptBytes));
  const write = (name, value) => writeFile(join(directory, name), `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  const cleanupTag = `observability-cleanup-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`;
  const worker = createObservabilityStagingWorker({
    origin: env.DEPLOY_URL, revision: env.GITHUB_SHA, accountId: env.CLOUDFLARE_ACCOUNT_ID,
    deploymentToken: env.CLOUDFLARE_DEPLOY_API_TOKEN, cleanupTag,
  });
  const { hostname } = requireObservabilityStagingOrigin(env.DEPLOY_URL);
  const writeCleanupIdentity = (previous, retained, tag) => write("cleanup-identity.json", {
    runId: env.GITHUB_RUN_ID, exerciseRunId: env.OBSERVABILITY_EXERCISE_RUN_ID, previous, retained, cleanupTag: tag,
    workersDevEnabled: false, previewsEnabled: false, temporarySecretsPresent: false,
    operatorDispositionPending: true,
  });
  switch (command) {
    case "preflight": {
      await mkdir(directory, { mode: 0o700 });
      const evidence = readGitHubEvidence(env.GITHUB_TOKEN, directory);
      const cleanupRunId = env.OBSERVABILITY_CLEANUP_RUN_ID;
      if (cleanupRunId && (env.ANALYTICS_EXERCISE_RUN_ID || env.ANALYTICS_CLEANUP_RUN_ID)) throw stagingError("INPUT_INVALID");
      const predecessor = cleanupRunId
        ? await readObservabilityCleanupPredecessor({ cleanupRunId, hostname }, evidence)
        : await readAnalyticsPredecessor({
          exerciseRunId: env.ANALYTICS_EXERCISE_RUN_ID, cleanupRunId: env.ANALYTICS_CLEANUP_RUN_ID, hostname,
        }, evidence);
      await worker.preflight(predecessor);
      await write("predecessor.json", predecessor);
      break;
    }
    case "verify-closed": await worker.preflight(await read("predecessor.json")); break;
    case "record": {
      const versionId = readObservabilityDeployVersion(await readBoundedFile(join(directory, "deploy.log"), 131072));
      const predecessor = requireObservabilityStagingIdentity(await read("predecessor.json"), hostname);
      if (versionId === predecessor.worker.versionId) throw stagingError("WORKER_INVALID");
      await write("deployed-version.json", {
        runId: env.GITHUB_RUN_ID, headSha: env.GITHUB_SHA, hostname, worker: workerName, versionId, predecessor,
      });
      await write("worker-identity.json", await worker.record(predecessor, versionId));
      break;
    }
    case "open": await worker.open(await read("worker-identity.json")); break;
    case "verify-open": await worker.verifyOpen(await read("worker-identity.json")); break;
    case "close": await worker.close(await read("worker-identity.json")); break;
    case "cleanup": {
      await mkdir(directory, { mode: 0o700 });
      const previous = await readObservabilityExerciseIdentity({
        exerciseRunId: env.OBSERVABILITY_EXERCISE_RUN_ID, hostname,
      }, readGitHubEvidence(env.GITHUB_TOKEN, directory));
      await write("cleanup-attempt.json", {
        runId: env.GITHUB_RUN_ID, headSha: env.GITHUB_SHA,
        exerciseRunId: env.OBSERVABILITY_EXERCISE_RUN_ID, previous, cleanupTag,
      });
      await writeCleanupIdentity(previous, await worker.cleanup(previous), cleanupTag);
      break;
    }
    case "reconcile": {
      await mkdir(directory, { mode: 0o700 });
      const attempt = await readObservabilityCleanupAttempt({
        cleanupRunId: env.OBSERVABILITY_CLEANUP_RUN_ID, exerciseRunId: env.OBSERVABILITY_EXERCISE_RUN_ID, hostname,
      }, readGitHubEvidence(env.GITHUB_TOKEN, directory));
      const retained = await worker.reconcileCleanup(attempt.previous, {
        cleanupTag: attempt.cleanupTag, expectedVersionId: env.OBSERVABILITY_EXPECTED_CLEANED_VERSION,
      });
      await writeCleanupIdentity(attempt.previous, retained, attempt.cleanupTag);
      break;
    }
    default: throw stagingError("INPUT_INVALID");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runCommand(process.argv.slice(2), process.env);
  } catch (error) {
    process.stderr.write(`${/^OBSERVABILITY_STAGING_[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "OBSERVABILITY_STAGING_INPUT_INVALID"}\n`);
    process.exitCode = 1;
  }
}
