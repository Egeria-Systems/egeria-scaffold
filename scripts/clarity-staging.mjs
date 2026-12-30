import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { compiledGroupNames, manualClarityQualification } from "./lib/certification-qualification.mjs";
import { readAnalyticsCertificationWorkerDeployment, updateAnalyticsCertificationWorkerRoute } from "./analytics-certification-provider-receipt.mjs";
import { verifyCalendlyAnonymousDenial, verifyCalendlyStagingReadiness } from "./booking-calendly-staging.mjs";
import {
  createObservabilityStagingWorker,
  readGitHubEvidence,
  requireObservabilityStagingIdentity,
  requireObservabilityStagingOrigin,
  selectObservabilityStagingArtifact,
} from "./observability-staging-worker.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const workerName = "integration-test-deploy";
export const clarityCertificationWorkflow = "clarity-certification.yml";
export const clarityPreflightWorkflow = "clarity-staging-preflight-diagnostic.yml";
export const clarityWorkflows = [clarityCertificationWorkflow, clarityPreflightWorkflow];
export const clarityPredecessorArtifacts = ["clarity-staging-parked-worker-identity", "clarity-staging-closure"];
export const clarityPreparationArtifact = "clarity-staging-preparation";
const interruptedDeployment = {
  runId: 52570240082, jobId: 162680673549, headSha: "893349275d1f761279965bac06eb754ca390d124",
  scopeSha256: "1c144d6031135f27712182261b5a872c3de051bb1878d7fb27ccdc5a47397c08",
  preparationArtifact: { id: 18169294051, sha256: "82604ed1b4f31522d0e60754e4deb408c537ce1ac219247aa6369e1010dc7332" },
  deploymentSha256: "e919b894a1a51723f6f7cf4d435d6e7b9d5039ceeb99160e65c235fe86b9f2a5",
  versionSha256: "f8dc5d10a61edd294a79475483a650e837c70d03268ec2278eb7ec269df189e5",
};
const interruptedPredecessorSha256 = "76b0970d34dfde1f94a2f8649f6e09ca89d68225583a5e39d3ad566848868cca";
const clarityRunTitlePrefix = "Clarity staging ";
const refusedBeforeOpening = "refused-before-opening";
const revisionPattern = /^[0-9a-f]{40}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;
const versionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const stagingEvidenceLimit = 65_536;
const positiveId = value => Number.isSafeInteger(value) && value > 0;

function stagingError(reason) {
  const code = "CLARITY_STAGING_" + reason;
  return Object.assign(new Error(code), { code });
}

export function parseClarityPredecessorEvidence(input) {
  if (typeof input !== "string" || input.length > 512) throw stagingError("PREDECESSOR_INVALID");
  let descriptor;
  try {
    descriptor = JSON.parse(input);
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
  const { runId, headSha, jobId, parkedArtifact, closureArtifact } = descriptor ?? {};
  const archive = value => positiveId(value?.id) && typeof value.sha256 === "string" && digestPattern.test(value.sha256);
  if (!positiveId(runId) || !positiveId(jobId) || typeof headSha !== "string" || !revisionPattern.test(headSha) ||
      !archive(parkedArtifact) || !archive(closureArtifact) || parkedArtifact.id === closureArtifact.id) {
    throw stagingError("PREDECESSOR_INVALID");
  }
  const canonical = { runId, headSha, jobId,
    parkedArtifact: { id: parkedArtifact.id, sha256: parkedArtifact.sha256 },
    closureArtifact: { id: closureArtifact.id, sha256: closureArtifact.sha256 } };
  if (JSON.stringify(canonical) !== input) throw stagingError("PREDECESSOR_INVALID");
  return canonical;
}

export function parseClarityReconciliationEvidence(input, predecessorEvidence, revision, allowSameRevision) {
  if (input === undefined || input === "") return undefined;
  if (input !== JSON.stringify(interruptedDeployment) || typeof predecessorEvidence !== "string" ||
      sha256(predecessorEvidence) !== interruptedPredecessorSha256 || allowSameRevision !== false ||
      revision === interruptedDeployment.headSha) throw stagingError("RECONCILIATION_INVALID");
  return JSON.parse(input);
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value)) return NaN;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return NaN;
  const exact = new Date(epoch).toISOString();
  return value === exact || value === exact.replace(/\.000Z$/u, "Z") ? epoch : NaN;
}

function matchesFirstMainDispatch(run, id, head, workflow) {
  const path = ".github/workflows/" + workflow;
  return positiveId(id) && run?.id === id && positiveId(run.workflow_id) &&
    [path, path + "@main", path + "@refs/heads/main"].includes(run.path) &&
    run.head_sha === head && run.head_branch === "main" && run.event === "workflow_dispatch" &&
    run.run_attempt === 1 && run.repository?.full_name === repository && run.head_repository?.full_name === repository;
}

function matchesRun(run, id, head, workflow, definition) {
  return matchesFirstMainDispatch(run, id, head, workflow) && definition?.id === run.workflow_id &&
    definition.path === ".github/workflows/" + workflow && definition.state === "active";
}

function confirmedReview(approvals) {
  const review = approvals?.[0];
  const environment = review?.environments?.[0];
  if (!Array.isArray(approvals) || approvals.length !== 1 || review?.state !== "approved" ||
      !positiveId(review.user?.id) || !Array.isArray(review.environments) || review.environments.length !== 1 ||
      !positiveId(environment?.id) || environment.name !== workerName) throw stagingError("REVIEW_UNCONFIRMED");
  return { reviewerId: review.user.id, environmentId: environment.id };
}

function requireProtectedJob(result, run, jobId) {
  const jobs = result?.jobs;
  if (!Array.isArray(jobs) || result.total_count !== jobs.length || jobs.length > 100) {
    throw stagingError("PREDECESSOR_INVALID");
  }
  const protectedJobs = jobs.filter(job => job?.name === "verify-and-deploy" || job?.id === jobId);
  const job = protectedJobs[0];
  if (protectedJobs.length !== 1 || job.id !== jobId || job.name !== "verify-and-deploy" ||
      job.run_id !== run.id || job.run_attempt !== 1 || job.head_sha !== run.head_sha ||
      job.status !== "completed" || job.conclusion !== run.conclusion || !Array.isArray(job.steps)) {
    throw stagingError("PREDECESSOR_INVALID");
  }
  return job;
}

function requireProtectedSteps(job, steps) {
  let previous = 0;
  for (const [name, conclusion] of steps) {
    const matching = job.steps.filter(step => step?.name === name);
    const step = matching[0];
    if (matching.length !== 1 || !positiveId(step.number) || step.number <= previous ||
        job.steps.filter(item => item?.number === step.number).length !== 1 ||
        step.status !== "completed" || step.conclusion !== conclusion) throw stagingError("PREDECESSOR_INVALID");
    previous = step.number;
  }
}

function requireProtectedClosure(job, run) {
  const browserReceipt = run.conclusion === "success" ? "success" : "skipped";
  const preparation = "Upload controlled Clarity preparation proof";
  const open = "Open protected Worker route";
  const readiness = "Verify protected readiness";
  const refused = job.steps.some(step => step?.name === open && step.conclusion === "failure");
  const failedReadiness = job.steps.some(step => step?.name === readiness && step.conclusion === "failure");
  if (failedReadiness && (refused || run.conclusion !== "failure")) throw stagingError("PREDECESSOR_INVALID");
  let openingDisposition;
  if (refused) {
    const scopeSha256 = typeof run.display_title === "string" ? run.display_title.slice(clarityRunTitlePrefix.length) : "";
    if (run.conclusion !== "failure" || !digestPattern.test(scopeSha256) || run.display_title !== clarityRunTitle(scopeSha256)) {
      throw stagingError("PREDECESSOR_INVALID");
    }
    openingDisposition = { runId: run.id, scopeSha256, revision: run.head_sha, outcome: refusedBeforeOpening };
  }
  requireProtectedSteps(job, [
    ...(refused || job.steps.some(step => step?.name === preparation) ? [[preparation, "success"]] : []),
    ["Deploy closed Worker", "success"],
    ["Upload parked Worker identity", "success"],
    [open, refused ? "failure" : "success"],
    [readiness, refused ? "skipped" : failedReadiness ? "failure" : "success"],
    ["Test protected Clarity journey", refused || failedReadiness ? "skipped" : run.conclusion],
    ["Record protected browser outcomes", browserReceipt],
    ["Close protected Worker route", "success"],
    ["Verify closed anonymous access", "success"],
    ["Upload staging closure evidence", "success"],
    ["Upload protected staging receipt", browserReceipt],
    ["Report protected traffic checkpoint", refused || failedReadiness ? "skipped" : "success"],
  ]);
  return openingDisposition;
}

function requireHistoricalClarityJob({ run, jobs, workflow, approvals }, {
  descriptor, revision, before, reconciledAt = before, reviewerId, environmentId, allowSameRevision = false, currentRunId,
}) {
  if (!matchesRun(run, descriptor.runId, descriptor.headSha, clarityCertificationWorkflow, workflow) ||
      run.status !== "completed" || !["failure", "success"].includes(run.conclusion) ||
      !revisionPattern.test(revision ?? "") || descriptor.runId === currentRunId ||
      (descriptor.headSha === revision && allowSameRevision !== true)) throw stagingError("PREDECESSOR_INVALID");
  const started = timestamp(run.created_at);
  const closed = timestamp(run.updated_at);
  if (!(Number.isFinite(before) && started <= closed && closed < before && closed <= reconciledAt)) {
    throw stagingError("PREDECESSOR_INVALID");
  }
  const review = confirmedReview(approvals);
  if (review.reviewerId !== reviewerId || review.environmentId !== environmentId) throw stagingError("REVIEW_UNCONFIRMED");
  return requireProtectedJob(jobs, run, descriptor.jobId);
}

export function verifyClarityPredecessorRun(historical, context) {
  return requireProtectedClosure(requireHistoricalClarityJob(historical, context), historical.run);
}

export function verifyClarityReconciliationRun(historical, context) {
  const { reconciliation } = context;
  const { run } = historical;
  const job = requireHistoricalClarityJob(historical, { ...context, descriptor: reconciliation, allowSameRevision: false });
  if (run.conclusion !== "failure" || run.display_title !== clarityRunTitle(reconciliation.scopeSha256)) {
    throw stagingError("RECONCILIATION_INVALID");
  }
  requireProtectedSteps(job, [
    ["Verify closed staging predecessor", "success"],
    ["Prepare controlled Clarity candidate", "success"],
    ["Upload controlled Clarity preparation proof", "success"],
    ["Deploy closed Worker", "failure"],
    ...["Upload parked Worker identity", "Open protected Worker route", "Verify protected readiness",
      "Test protected Clarity journey", "Record protected browser outcomes", "Close protected Worker route",
      "Verify closed anonymous access", "Upload staging closure evidence", "Upload protected staging receipt",
      "Report protected traffic checkpoint"].map(name => [name, "skipped"]),
  ]);
}

export function clarityRunTitle(scopeSha256) {
  return clarityRunTitlePrefix + scopeSha256;
}

export function hasClaritySameRevisionPredecessor(rows, prior, { runId, revision, scopeSha256 }) {
  if (!matchesFirstMainDispatch(prior, runId, revision, clarityCertificationWorkflow) ||
      prior.status !== "completed" || !["failure", "success"].includes(prior.conclusion) ||
      typeof prior.display_title !== "string" || !prior.display_title.startsWith(clarityRunTitlePrefix) ||
      prior.display_title === clarityRunTitle(scopeSha256)) return false;
  const priorScope = prior.display_title.slice(clarityRunTitlePrefix.length);
  if (priorScope.length !== 64 || !digestPattern.test(priorScope)) return false;

  const matches = rows?.filter(row => row?.id === runId);
  const listed = matches?.[0];
  return matches?.length === 1 && matchesFirstMainDispatch(listed, runId, revision, clarityCertificationWorkflow) &&
    listed.workflow_id === prior.workflow_id && listed.display_title === prior.display_title &&
    listed.status === prior.status && listed.conclusion === prior.conclusion;
}

export function readClarityDispatchInputs(env) {
  const { GITHUB_RUN_ID: runId, GITHUB_SHA: revision, SCOPE_SHA256: scopeSha256,
    PREDECESSOR_EVIDENCE: predecessorEvidence, ALLOW_SAME_REVISION: sameRevision,
    RECONCILIATION_EVIDENCE: reconciliationEvidence } = env;
  if (env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_RUN_ATTEMPT !== "1" ||
      !/^[1-9][0-9]{0,15}$/u.test(runId ?? "") || !positiveId(Number(runId)) ||
      !revisionPattern.test(revision ?? "") || revision !== env.EXPECTED_REVISION || !digestPattern.test(scopeSha256 ?? "") ||
      !["true", "false"].includes(sameRevision)) throw stagingError("DISPATCH_INVALID");
  const descriptor = parseClarityPredecessorEvidence(predecessorEvidence);
  const reconciliation = parseClarityReconciliationEvidence(reconciliationEvidence, predecessorEvidence, revision, sameRevision === "true");
  return { currentRunId: Number(runId), revision, scopeSha256, predecessorEvidence, descriptor,
    allowSameRevision: sameRevision === "true", ...(reconciliation ? { reconciliation } : {}) };
}

export async function verifyClarityProtectedDispatch(dispatch, workflow, evidence, now = Date.now()) {
  if (!clarityWorkflows.includes(workflow) || (dispatch.reconciliation && workflow !== clarityCertificationWorkflow)) {
    throw stagingError("DISPATCH_INVALID");
  }
  const { currentRunId, revision, scopeSha256, descriptor } = dispatch;
  const run = await evidence.readRun(String(currentRunId));
  const [definition, currentMain, approvals, histories] = await Promise.all([
    evidence.readWorkflow(workflow), evidence.readMain(),
    evidence.readApprovals(currentRunId),
    Promise.all(clarityWorkflows.map(name => evidence.readWorkflowRuns(name, revision))),
  ]);
  const before = timestamp(run?.created_at);
  const title = clarityRunTitle(scopeSha256);
  if (!matchesRun(run, currentRunId, revision, workflow, definition) || run.status !== "in_progress" ||
      descriptor.runId === currentRunId || run.display_title !== title || !(before <= now) ||
      currentMain?.ref !== "refs/heads/main" || currentMain.object?.type !== "commit" ||
      currentMain.object.sha !== revision) throw stagingError("DISPATCH_INVALID");
  for (const [index, result] of histories.entries()) {
    const rows = result?.workflow_runs;
    if (!Array.isArray(rows) || result.total_count !== rows.length || rows.length > 100 ||
        rows.some(item => !positiveId(item?.id) || typeof item.display_title !== "string") ||
        new Set(rows.map(item => item.id)).size !== rows.length) throw stagingError("DISPATCH_INVALID");
    const matches = rows.filter(item => item.display_title === title);
    if (clarityWorkflows[index] === workflow ?
      matches.length !== 1 || !matchesRun(matches[0], currentRunId, revision, workflow, definition) :
      matches.length !== 0) throw stagingError("DISPATCH_INVALID");
  }
  const current = { ...dispatch, before, ...confirmedReview(approvals) };
  if (descriptor.headSha !== revision) return current;

  const certificationRows = histories[clarityWorkflows.indexOf(clarityCertificationWorkflow)].workflow_runs;
  if (dispatch.allowSameRevision !== true || !certificationRows.some(row => row.id === descriptor.runId)) {
    throw stagingError("DISPATCH_INVALID");
  }
  const predecessorRun = await evidence.readRun(String(descriptor.runId));
  if (!hasClaritySameRevisionPredecessor(certificationRows, predecessorRun, {
    runId: descriptor.runId, revision, scopeSha256,
  }) || !(timestamp(predecessorRun.updated_at) < before)) throw stagingError("DISPATCH_INVALID");
  return { ...current, predecessorRun };
}

export async function readClarityStagingPredecessor(context, evidence) {
  const { hostname } = requireObservabilityStagingOrigin(context.origin);
  try {
    const descriptor = parseClarityPredecessorEvidence(context.predecessorEvidence);
    const { runId, headSha, parkedArtifact, closureArtifact } = descriptor;
    const [run, jobs, workflow, approvals] = await Promise.all([
      context.predecessorRun ?? evidence.readRun(String(runId)), evidence.readAttemptJobs(runId, 1),
      evidence.readWorkflow(clarityCertificationWorkflow), evidence.readApprovals(runId),
    ]);
    const openingDisposition = verifyClarityPredecessorRun({ run, jobs, workflow, approvals }, { ...context, descriptor });
    if (headSha !== context.revision && !await evidence.requireAncestor(headSha)) throw stagingError("PREDECESSOR_INVALID");
    const parked = await evidence.readArtifact(run, clarityPredecessorArtifacts[0], "worker-identity.json",
      false, parkedArtifact.id, parkedArtifact.sha256);
    const closure = await evidence.readArtifact(run, clarityPredecessorArtifacts[1], "closure-receipt.json",
      false, closureArtifact.id, closureArtifact.sha256);
    const identity = requireObservabilityStagingIdentity(parked, hostname, headSha);
    const closed = requireObservabilityStagingIdentity(closure, hostname, headSha);
    if (!isDeepStrictEqual(identity, closed) || !isDeepStrictEqual(closure.openingDisposition, openingDisposition) ||
        closure.workersDevEnabled !== false ||
        closure.previewUrlsEnabled !== false || closure.workerSecretCount !== 0 ||
        ![401, 403].includes(closure.anonymousStatus)) throw stagingError("PREDECESSOR_INVALID");
    return closed;
  } catch {
    throw stagingError("PREDECESSOR_INVALID");
  }
}

async function verifyInterruptedDeployment(context, evidence) {
  const { runId, headSha, preparationArtifact } = context.reconciliation;
  const [run, jobs, workflow, approvals] = await Promise.all([
    evidence.readRun(String(runId)), evidence.readAttemptJobs(runId, 1),
    evidence.readWorkflow(clarityCertificationWorkflow), evidence.readApprovals(runId),
  ]);
  verifyClarityReconciliationRun({ run, jobs, workflow, approvals }, context);
  if (!await evidence.requireAncestor(headSha)) throw stagingError("RECONCILIATION_INVALID");
  await evidence.verifyPreparationArchive(run, preparationArtifact);
}

export async function verifyClarityPreparationArchive(token, run, reference, request = fetch) {
  const base = "https://api.github.com/repos/" + repository + "/actions/";
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" };
  const signal = AbortSignal.timeout(10_000);
  try {
    const list = await request(base + "runs/" + run.id + "/artifacts?name=" + clarityPreparationArtifact + "&per_page=100",
      { headers, redirect: "error", signal });
    if (!list.ok) throw stagingError("RECONCILIATION_INVALID");
    const artifact = selectObservabilityStagingArtifact(await list.json(), run, clarityPreparationArtifact, reference.id);
    if (artifact.digest !== "sha256:" + reference.sha256 || !(Date.parse(artifact.expires_at) > Date.now()) ||
        !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 22 ||
        artifact.size_in_bytes > stagingEvidenceLimit) throw stagingError("RECONCILIATION_INVALID");
    let response = await request(base + "artifacts/" + artifact.id + "/zip", { headers, redirect: "manual", signal });
    if (response.status === 302) {
      const url = URL.parse(response.headers.get("location") ?? "");
      if (url?.protocol !== "https:" || url.username || url.password) throw stagingError("RECONCILIATION_INVALID");
      response = await request(url, { redirect: "error", signal });
    }
    if (!response.ok || Number(response.headers.get("content-length")) !== artifact.size_in_bytes) {
      throw stagingError("RECONCILIATION_INVALID");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== artifact.size_in_bytes || sha256(bytes) !== reference.sha256) throw stagingError("RECONCILIATION_INVALID");
  } catch {
    throw stagingError("RECONCILIATION_INVALID");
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

function readClarityDeploymentVersion(output) {
  const invalid = stagingError("DEPLOYMENT_VERSION_OUTPUT_INVALID");
  if (typeof output !== "string" || Buffer.byteLength(output) > stagingEvidenceLimit) throw invalid;
  let rows;
  try {
    rows = output.trim().split(/\r?\n/u).map(line => JSON.parse(line)).filter(value => value?.type === "deploy");
  } catch {
    throw invalid;
  }
  const [event] = rows;
  if (rows.length !== 1 || event.version !== 1 || event.worker_name !== workerName ||
      event.wrangler_environment !== "staging" || typeof event.version_id !== "string" ||
      !versionPattern.test(event.version_id)) throw invalid;
  return event.version_id;
}

export function createClarityStagingWorker({ origin, revision, predecessorHead = revision, reconciliation, accountId, deploymentToken,
  deploymentMetadataOnly = false, controlPlaneFetch = fetch, anonymousFetch = fetch }) {
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const worker = createObservabilityStagingWorker({ origin, revision, accountId, deploymentToken, deploymentMetadataOnly, controlPlaneFetch });
  const accountWorkers = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers";
  const endpoint = accountWorkers + "/scripts/" + workerName;
  const headers = { Authorization: "Bearer " + deploymentToken };

  async function readDeployment(signal) {
    const response = await controlPlaneFetch(endpoint + "/deployments", { headers, redirect: "error", signal });
    if (!response.ok) throw stagingError("DEPLOYMENT_BINDING_INVALID");
    return readAnalyticsCertificationWorkerDeployment(await response.json());
  }

  function requirePredecessor(previous) {
    const identity = requireObservabilityStagingIdentity(previous, hostname, reconciliation?.headSha ?? predecessorHead);
    if (reconciliation && (sha256(identity.worker.deploymentId) !== reconciliation.deploymentSha256 ||
        sha256(identity.worker.versionId) !== reconciliation.versionSha256)) throw stagingError("RECONCILIATION_INVALID");
    return identity;
  }

  async function verifyClosed(previous) {
    await worker.preflight(requirePredecessor(previous));
    await verifyCalendlyAnonymousDenial(origin, anonymousFetch);
  }

  async function verifyParked(deployment) {
    const identity = requireObservabilityStagingIdentity(deployment, hostname, revision);
    await worker.verifyParked(identity.worker);
    return identity;
  }

  return {
    async admit(dispatch, evidence) {
      const previous = await readClarityStagingPredecessor({ ...dispatch, origin, revision }, evidence);
      if (!reconciliation) {
        await verifyClosed(previous);
        return previous;
      }
      await verifyInterruptedDeployment({ ...dispatch, revision, reconciliation }, evidence);
      const signal = AbortSignal.timeout(5_000);
      const account = await controlPlaneFetch(accountWorkers + "/subdomain", { headers, redirect: "error", signal });
      const accountInfo = account.ok ? await account.json() : null;
      if (accountInfo?.success !== true || hostname !== workerName + "." + accountInfo.result?.subdomain + ".workers.dev") {
        throw stagingError("RECONCILIATION_INVALID");
      }
      const active = await readDeployment(signal).catch(() => { throw stagingError("RECONCILIATION_INVALID"); });
      if (active.deploymentId === previous.worker.deploymentId || active.versionId === previous.worker.versionId) {
        throw stagingError("RECONCILIATION_INVALID");
      }
      const recovered = { ...previous, headSha: reconciliation.headSha, worker: active };
      await verifyClosed(recovered);
      return recovered;
    },
    verifyClosed,
    verifyParked,
    async record(previous, deployOutput) {
      const identity = requirePredecessor(previous);
      const versionId = readClarityDeploymentVersion(deployOutput);
      const signal = AbortSignal.timeout(5_000);
      const checkpoint = reason => Object.assign(stagingError(reason), { deploymentVersionSha256: sha256(versionId) });
      let active;
      try {
        active = await readDeployment(signal);
        for (let attempt = 0; attempt < 2 && isDeepStrictEqual(active, identity.worker); attempt++) {
          await delay(500, undefined, { signal });
          active = await readDeployment(signal);
        }
      } catch {
        throw checkpoint("DEPLOYMENT_BINDING_INVALID");
      }
      if (active.versionId !== versionId || versionId === identity.worker.versionId ||
          active.deploymentId === identity.worker.deploymentId) throw checkpoint("DEPLOYMENT_BINDING_INVALID");
      let recorded;
      try {
        recorded = await worker.recordBaseline(identity.worker, versionId);
      } catch {
        throw checkpoint("PARKED_READBACK_INVALID");
      }
      if (recorded.worker.deploymentId !== active.deploymentId) throw checkpoint("PARKED_READBACK_INVALID");
      return recorded;
    },
    async open(deployment) {
      if (deploymentMetadataOnly) {
        return worker.openRetainedDocuments(requireObservabilityStagingIdentity(deployment, hostname, revision));
      }
      const identity = await verifyParked(deployment);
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

const sha256 = value => createHash("sha256").update(value).digest("hex");
const sourceFileLimit = 1024 * 1024;

function sourceTree(directory, revision) {
  const git = args => execFileSync("git", ["--no-optional-locks", ...args], {
    cwd: directory, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!isAbsolute(directory ?? "") || !revisionPattern.test(revision ?? "") ||
      git(["rev-parse", "HEAD"]) !== revision || git(["status", "--porcelain=v1", "--untracked-files=no"]) !== "") {
    throw stagingError("EVIDENCE_INVALID");
  }
  return git(["rev-parse", "HEAD^{tree}"]);
}

async function lockAndWorkspace(directory) {
  return {
    lockfileSha256: sha256(await readBoundedFile(join(directory, "pnpm-lock.yaml"), sourceFileLimit)),
    workspaceSha256: sha256(await readBoundedFile(join(directory, "pnpm-workspace.yaml"), sourceFileLimit)),
  };
}

function requirePassedSteps(env, names) {
  if (names.some(name => env[name] !== "success")) throw stagingError("EVIDENCE_INVALID");
}

export async function writeClarityPreparationProof(command, env, dispatch, { manual = false } = {}) {
  const { revision, currentRunId, scopeSha256 } = dispatch;
  const { GITHUB_WORKSPACE: workspace, RUNNER_TEMP: runnerTemp } = env;
  const toolchain = { node: process.versions.node,
    pnpm: execFileSync("pnpm", ["--version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }).trim() };
  if (toolchain.node !== "22.23.2" || toolchain.pnpm !== "11.28.1" ||
      env.RUNNER_OS !== "Linux" || env.RUNNER_ARCH !== "X64" || env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      !env.RUNNER_NAME) throw stagingError("EVIDENCE_INVALID");
  const runner = { os: env.RUNNER_OS, architecture: env.RUNNER_ARCH, environment: env.RUNNER_ENVIRONMENT,
    instanceSha256: sha256(JSON.stringify([env.RUNNER_NAME, env.ImageOS ?? null, env.ImageVersion ?? null])),
    imageVersion: /^\d{8}\.\d+\.\d+$/u.test(env.ImageVersion ?? "") ? env.ImageVersion : "unobserved" };
  const builder = { revision, tree: sourceTree(workspace, revision), ...await lockAndWorkspace(workspace) };
  const common = { schemaVersion: 1, runId: currentRunId, attempt: 1, scopeSha256, observedAt: new Date().toISOString(),
    runner, toolchain, builder };
  const write = (name, receipt) => writeFile(join(runnerTemp, name), JSON.stringify(receipt) + "\n", { mode: 0o600, flag: "wx" });
  if (command === "compiled-proof") {
    const group = env.CLARITY_COMPILED_GROUP;
    const groups = manual ? compiledGroupNames(manualClarityQualification.scopes) : ["contracts", "analytics"];
    if (!groups.includes(group)) throw stagingError("EVIDENCE_INVALID");
    const fixture = manual && group === "contracts";
    requirePassedSteps(env, ["CLARITY_BUILDER_INSTALL", "CLARITY_BUILDER_BUILD", "CLARITY_COMPILED_TEST",
      ...(fixture ? ["CLARITY_FIXTURE_CHECK"] : [])]);
    return write("clarity-compiled-" + group + ".json", { ...common, group,
      checks: { frozenInstall: "passed", builderBuild: "passed", compiledTests: "passed",
        ...(fixture ? { generatedTypecheck: "passed" } : {}) } });
  }

  requirePassedSteps(env, ["CLARITY_GENERATED_INSTALL", "CLARITY_GENERATED_PEERS",
    "CLARITY_GENERATED_AUDIT", "CLARITY_GENERATED_SIGNATURES"]);
  const { CERTIFICATION_ROOT: generatedRoot, GENERATED_REVISION: generatedRevision, NEXT_PUBLIC_SITE_URL: origin,
    NEXT_PUBLIC_ANALYTICS_ENABLED: enabled, NEXT_PUBLIC_CLARITY_PROJECT_ID: project } = env;
  const generated = { revision: generatedRevision, tree: sourceTree(generatedRoot, generatedRevision),
    ...await lockAndWorkspace(generatedRoot),
    projectSha256: sha256(await readBoundedFile(join(generatedRoot, ".egeria/project.yaml"), sourceFileLimit)) };
  const manifest = await readBoundedFile(join(generatedRoot, "apps/web/.open-next/prepared-artifact.json"), sourceFileLimit);
  const { schemaVersion, target, buildId, revision: buildRevision, source } = JSON.parse(manifest);
  if (schemaVersion !== 2 || target !== "staging" || buildRevision !== revision || buildId !== "egeria-staging-" + revision ||
      source?.kind !== "builder-generated" || source.builder?.revision !== revision || source.generated?.revision !== generatedRevision ||
      !digestPattern.test(source.builder?.identity ?? "") || !digestPattern.test(source.generated?.identity ?? "") ||
      env.APPLICATION_ENVIRONMENT !== target || enabled !== "true" || !/^[a-z0-9]{8,32}$/u.test(project ?? "") ||
      requireObservabilityStagingOrigin(origin).origin !== origin) throw stagingError("EVIDENCE_INVALID");
  const configurationSha256 = sha256(JSON.stringify({ target, origin, enabled, project }));
  return write("clarity-staging/prepared-candidate.json", { ...common, generated, target, configurationSha256,
    preparedManifestSha256: sha256(manifest), provider: "microsoft-clarity",
    checks: { frozenInstall: "passed", strictPeers: "passed", moderateAudit: "passed", registrySignatures: "passed" } });
}

async function runCommand(command, env) {
  const { DEPLOY_URL: origin, GITHUB_REPOSITORY: currentRepository, GITHUB_REF: ref,
    GITHUB_EVENT_NAME: event, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: revision, RUNNER_TEMP: runnerTemp } = env;
  if (process.argv.length !== 3 || currentRepository !== repository || ref !== "refs/heads/main" ||
      event !== "workflow_dispatch" || attempt !== "1" || !revisionPattern.test(revision ?? "") ||
      revision !== env.EXPECTED_REVISION || !runnerTemp || !isAbsolute(runnerTemp)) throw stagingError("DISPATCH_INVALID");

  const dispatch = readClarityDispatchInputs(env);
  if (command === "compiled-proof" || command === "prepared-proof") return writeClarityPreparationProof(command, env, dispatch, { manual: true });
  const { hostname } = requireObservabilityStagingOrigin(origin);
  const directory = join(runnerTemp, "clarity-staging");
  const read = async (name) => JSON.parse(await readBoundedFile(join(directory, name)));
  const write = (name, value) => writeFile(join(directory, name), JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
  const access = { clientId: env.CF_ACCESS_CLIENT_ID, clientSecret: env.CF_ACCESS_CLIENT_SECRET };
  const openingBinding = { runId: dispatch.currentRunId, scopeSha256: dispatch.scopeSha256, revision };
  const refusal = { ...openingBinding, outcome: refusedBeforeOpening };
  const attemptRecord = { ...openingBinding, outcome: "attempted" };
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
      const pending = await lstat(join(directory, "browser-result.json.checkpoint.pending")).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (pending) throw stagingError("CHECKPOINT_UNCONFIRMED");
      const checkpoint = readClarityTrafficCheckpoint(await read("browser-result.json.checkpoint"));
      process.stdout.write("Clarity traffic checkpoint " + JSON.stringify(checkpoint) + "\n");
      if (Object.values(checkpoint.lanes).includes("unconfirmed")) throw stagingError("CHECKPOINT_UNCONFIRMED");
      return;
    }
    case "ready": {
      const identity = await read("worker-identity.json");
      const result = await verifyCalendlyStagingReadiness({ origin, revision, identity, ...access });
      await write("readiness.json", { headSha: revision, ...result });
      return;
    }
    case "closed-access": {
      const closed = await read("closed-worker.json");
      const identity = requireObservabilityStagingIdentity(closed, hostname, revision);
      const { openingDisposition } = closed;
      if (openingDisposition !== undefined && !isDeepStrictEqual(openingDisposition, refusal)) {
        throw stagingError("EVIDENCE_INVALID");
      }
      const anonymousStatus = await verifyCalendlyAnonymousDenial(origin);
      await write("closure-receipt.json", { ...identity, ...(openingDisposition === undefined ? {} : { openingDisposition }),
        workersDevEnabled: false, previewUrlsEnabled: false, workerSecretCount: 0, anonymousStatus });
      return;
    }
  }

  const worker = createClarityStagingWorker({ origin, revision, predecessorHead: dispatch.descriptor.headSha,
    reconciliation: dispatch.reconciliation,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    deploymentToken: env.CLOUDFLARE_DEPLOY_API_TOKEN });
  switch (command) {
    case "preflight": {
      await mkdir(directory, { mode: 0o700 });
      const evidence = readGitHubEvidence(env.GITHUB_TOKEN, directory);
      const current = await verifyClarityProtectedDispatch(dispatch, clarityCertificationWorkflow, evidence);
      await write("predecessor.json", await worker.admit(current, { ...evidence,
        verifyPreparationArchive: (run, reference) => verifyClarityPreparationArchive(env.GITHUB_TOKEN, run, reference),
      }));
      return;
    }
    case "verify-closed":
      await verifyClarityProtectedDispatch(dispatch, clarityCertificationWorkflow, readGitHubEvidence(env.GITHUB_TOKEN, directory));
      await worker.verifyClosed(await read("predecessor.json"));
      return;
    case "record": {
      const output = await readBoundedFile(join(directory, "wrangler-deploy.jsonl"), stagingEvidenceLimit)
        .catch(() => { throw stagingError("DEPLOYMENT_VERSION_OUTPUT_INVALID"); });
      await write("worker-identity.json", await worker.record(await read("predecessor.json"), output));
      return;
    }
    case "open": {
      const deployment = requireObservabilityStagingIdentity(await read("worker-identity.json"), hostname, revision);
      const evidence = readGitHubEvidence(env.GITHUB_TOKEN, directory);
      try {
        await verifyClarityProtectedDispatch(dispatch, clarityCertificationWorkflow, evidence);
      } catch (error) {
        await write("opening.json", { ...refusal, deployment });
        throw error;
      }
      await write("opening.json", { ...attemptRecord, deployment });
      await worker.open(deployment);
      return;
    }
    case "close": {
      const { deployment, ...opening } = await read("opening.json");
      if (isDeepStrictEqual(opening, refusal)) {
        if (env.CLARITY_ROUTE_OPEN_OUTCOME !== "failure") throw stagingError("EVIDENCE_INVALID");
        const recorded = requireObservabilityStagingIdentity(await read("worker-identity.json"), hostname, revision);
        if (!isDeepStrictEqual(deployment, recorded)) throw stagingError("EVIDENCE_INVALID");
        const identity = await worker.verifyParked(recorded);
        await write("closed-worker.json", { ...identity, openingDisposition: refusal });
        return;
      }
      if (!isDeepStrictEqual(opening, attemptRecord)) throw stagingError("EVIDENCE_INVALID");
      try {
        const identity = await worker.close(deployment, env.CLARITY_ROUTE_OPEN_OUTCOME === "success");
        await write("closed-worker.json", identity);
      } catch (error) {
        if (error?.code === "CLARITY_STAGING_OPEN_UNCONFIRMED") await verifyCalendlyAnonymousDenial(origin);
        throw error;
      }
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
    if (process.argv[2] === "record" && digestPattern.test(error?.deploymentVersionSha256 ?? "")) {
      process.stderr.write("Clarity deployment checkpoint " + JSON.stringify({ versionSha256: error.deploymentVersionSha256 }) + "\n");
    }
    process.stderr.write(stagingError(reason ?? "OPERATION_FAILED").code + "\n");
    process.exitCode = 1;
  }
}
