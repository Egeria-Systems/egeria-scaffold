import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { readAnalyticsCertificationWorkerDeployment } from "../analytics-certification-provider-receipt.mjs";
import { requireObservabilityStagingIdentity, requireObservabilityStagingOrigin } from "../observability-staging-worker.mjs";
import { compiledQualificationJobs, currentRunJob, manualClarityQualification, verifiedQualification,
  web3formsQualification } from "./certification-qualification.mjs";

const repository = "Egeria-Systems/egeria-scaffold";
const workerName = "integration-test-deploy";
const protectedJob = "verify-and-deploy";
const digestPattern = /^[a-f0-9]{64}$/u;
const revisionPattern = /^[a-f0-9]{40}$/u;
const versionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const completed = ["success", "failure"];

export const clarityCertificationWorkflow = "clarity-certification.yml";
export const clarityPreflightWorkflow = "clarity-staging-preflight-diagnostic.yml";
export const web3formsCertificationWorkflow = "web3forms-certification.yml";
export const refusedBeforeOpening = "refused-before-opening";

const sources = new Map([
  [clarityCertificationWorkflow, {
    artifacts: ["clarity-staging-parked-worker-identity", "clarity-staging-closure"],
    prerequisite: "clarity-closure", qualification: manualClarityQualification,
    preparation: ["Upload controlled Clarity preparation proof"],
    journey: "Test protected Clarity journey", checkpoint: "Report protected traffic checkpoint",
  }],
  [web3formsCertificationWorkflow, {
    artifacts: ["web3forms-staging-parked-worker-identity", "web3forms-staging-closure"],
    prerequisite: "web3forms-closure", qualification: web3formsQualification,
    preparation: ["Prepare staging artifact", "Test generated staging site in Workerd"],
    journey: "Test protected staging site",
  }],
]);

export const manualStagingSource = workflow => sources.get(workflow);

function stagingError(workflow, reason) {
  const code = (workflow === web3formsCertificationWorkflow ? "WEB3FORMS" : "CLARITY") + "_STAGING_" + reason;
  return Object.assign(new Error(code), { code });
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value)) return NaN;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return NaN;
  const exact = new Date(epoch).toISOString();
  return value === exact || value === exact.replace(/\.000Z$/u, "Z") ? epoch : NaN;
}

export function parseManualPredecessorEvidence(input, workflow = clarityCertificationWorkflow) {
  const invalid = () => stagingError(workflow, "PREDECESSOR_INVALID");
  if (typeof input !== "string" || input.length > 512) throw invalid();
  let parsed;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw invalid();
  }
  const { runId, headSha, jobId, parkedArtifact, closureArtifact } = parsed ?? {};
  const archive = value => positiveId(value?.id) && typeof value.sha256 === "string" && digestPattern.test(value.sha256);
  if (!positiveId(runId) || !positiveId(jobId) || typeof headSha !== "string" || !revisionPattern.test(headSha) ||
      !archive(parkedArtifact) || !archive(closureArtifact) || parkedArtifact.id === closureArtifact.id) throw invalid();
  const canonical = { runId, headSha, jobId,
    parkedArtifact: { id: parkedArtifact.id, sha256: parkedArtifact.sha256 },
    closureArtifact: { id: closureArtifact.id, sha256: closureArtifact.sha256 } };
  if (JSON.stringify(canonical) !== input) throw invalid();
  return canonical;
}

export function selectedPredecessorWorkflow(input, workflow) {
  if (input === undefined || input === "") return clarityCertificationWorkflow;
  if (input === web3formsCertificationWorkflow && sources.has(workflow)) return input;
  throw stagingError(workflow, "DISPATCH_INVALID");
}

export function manualRunTitle(workflow, scopeSha256) {
  return (workflow === web3formsCertificationWorkflow ? "Web3Forms staging " : "Clarity staging ") + scopeSha256;
}

function scopeInTitle(run, workflow) {
  const scope = typeof run.display_title === "string" ? run.display_title.slice(-64) : "";
  return digestPattern.test(scope) && run.display_title === manualRunTitle(workflow, scope) ? scope : undefined;
}

export function manualHistoryTitles(workflow, scopeSha256) {
  const histories = [clarityCertificationWorkflow, clarityPreflightWorkflow];
  if (workflow !== clarityPreflightWorkflow) histories.push(web3formsCertificationWorkflow);
  return histories.map(name => ({ workflow: name, title: manualRunTitle(name, scopeSha256) }));
}

function firstMainDispatch(run, id, head, workflow) {
  const path = ".github/workflows/" + workflow;
  return positiveId(id) && run?.id === id && positiveId(run.workflow_id) &&
    [path, path + "@main", path + "@refs/heads/main"].includes(run.path) &&
    run.head_sha === head && run.head_branch === "main" && run.event === "workflow_dispatch" &&
    run.run_attempt === 1 && run.repository?.full_name === repository && run.head_repository?.full_name === repository;
}

function matchesRun(run, id, head, workflow, definition) {
  return firstMainDispatch(run, id, head, workflow) && definition?.id === run.workflow_id &&
    definition.path === ".github/workflows/" + workflow && definition.state === "active";
}

function confirmedReview(approvals, workflow) {
  const review = approvals?.[0];
  const environment = review?.environments?.[0];
  if (!Array.isArray(approvals) || approvals.length !== 1 || review?.state !== "approved" ||
      !positiveId(review.user?.id) || !Array.isArray(review.environments) || review.environments.length !== 1 ||
      !positiveId(environment?.id) || environment.name !== workerName) throw stagingError(workflow, "REVIEW_UNCONFIRMED");
  return { reviewerId: review.user.id, environmentId: environment.id };
}

function completeUniqueInventory(result, kind) {
  const rows = result?.[kind];
  return Array.isArray(rows) && result.total_count === rows.length && rows.length <= 100 &&
    rows.every(item => positiveId(item?.id)) && new Set(rows.map(({ id }) => id)).size === rows.length ? rows : undefined;
}

export function requireProtectedSteps(job, steps, workflow = clarityCertificationWorkflow) {
  let previous = 0;
  for (const [name, conclusion] of steps) {
    const matching = job.steps.filter(step => step?.name === name);
    const step = matching[0];
    if (matching.length !== 1 || !positiveId(step.number) || step.number <= previous ||
        job.steps.filter(item => item?.number === step.number).length !== 1 ||
        step.status !== "completed" || step.conclusion !== conclusion) throw stagingError(workflow, "PREDECESSOR_INVALID");
    previous = step.number;
  }
}

export function requireHistoricalStagingJob({ run, jobs, workflow, approvals }, {
  descriptor, revision, before, reconciledAt = before, reviewerId, environmentId, allowSameRevision = false, currentRunId,
}, producer) {
  const invalid = () => stagingError(producer, "PREDECESSOR_INVALID");
  if (!matchesRun(run, descriptor.runId, descriptor.headSha, producer, workflow) ||
      run.status !== "completed" || !completed.includes(run.conclusion) ||
      !revisionPattern.test(revision ?? "") || descriptor.runId === currentRunId ||
      (descriptor.headSha === revision && allowSameRevision !== true)) throw invalid();
  const started = timestamp(run.created_at);
  const closed = timestamp(run.updated_at);
  if (!(Number.isFinite(before) && started <= closed && closed < before && closed <= reconciledAt)) throw invalid();
  const review = confirmedReview(approvals, producer);
  if (review.reviewerId !== reviewerId || review.environmentId !== environmentId) throw stagingError(producer, "REVIEW_UNCONFIRMED");
  const selected = completeUniqueInventory(jobs, "jobs")?.filter(job => job.name === protectedJob || job.id === descriptor.jobId);
  const job = selected?.[0];
  if (selected?.length !== 1 || job.id !== descriptor.jobId || job.name !== protectedJob || !currentRunJob(job, run) ||
      job.status !== "completed" || job.conclusion !== run.conclusion || !Array.isArray(job.steps)) throw invalid();
  return job;
}

export function verifyManualPredecessorRun(historical, context, producer) {
  const invalid = () => stagingError(producer, "PREDECESSOR_INVALID");
  const source = sources.get(producer);
  if (!source) throw invalid();
  const { run } = historical;
  const job = requireHistoricalStagingJob(historical, context, producer);
  const scopeSha256 = scopeInTitle(run, producer);
  const scoped = producer === web3formsCertificationWorkflow || context.consumer === web3formsCertificationWorkflow;
  const open = "Open protected Worker route";
  const readiness = "Verify protected readiness";
  const refused = job.steps.some(step => step?.name === open && step.conclusion === "failure");
  const failedReadiness = job.steps.some(step => step?.name === readiness && step.conclusion === "failure");
  const browserSkipped = refused || failedReadiness;
  if (((scoped || refused) && !scopeSha256) || (scopeSha256 !== undefined && scopeSha256 === context.scopeSha256) ||
      (browserSkipped && run.conclusion !== "failure") || (refused && failedReadiness) ||
      (run.conclusion === "failure" && !browserSkipped && !source.checkpoint)) throw invalid();

  const preparation = source.preparation.filter(name => scopeSha256 !== undefined || job.steps.some(step => step?.name === name));
  const browserReceipt = run.conclusion === "success" ? "success" : "skipped";
  requireProtectedSteps(job, [
    ...preparation.map(name => [name, "success"]),
    ["Deploy closed Worker", "success"], ["Upload parked Worker identity", "success"],
    [open, refused ? "failure" : "success"], [readiness, refused ? "skipped" : failedReadiness ? "failure" : "success"],
    [source.journey, browserSkipped ? "skipped" : run.conclusion],
    ["Record protected browser outcomes", browserReceipt],
    ["Close protected Worker route", "success"], ["Verify closed anonymous access", "success"],
    ["Upload staging closure evidence", "success"], ["Upload protected staging receipt", browserReceipt],
    ...(source.checkpoint ? [[source.checkpoint, browserSkipped ? "skipped" : "success"]] : []),
  ], producer);
  return refused ? openingBinding({ currentRunId: run.id, scopeSha256, revision: run.head_sha }, refusedBeforeOpening) : undefined;
}

export function hasSameRevisionPredecessor(rows, prior, { runId, revision, scopeSha256 }, producer) {
  if (!firstMainDispatch(prior, runId, revision, producer) ||
      prior.status !== "completed" || !completed.includes(prior.conclusion)) return false;
  const priorScope = scopeInTitle(prior, producer);
  if (!priorScope || priorScope === scopeSha256) return false;
  const matches = rows?.filter(row => row?.id === runId);
  const listed = matches?.[0];
  return matches?.length === 1 && firstMainDispatch(listed, runId, revision, producer) &&
    listed.workflow_id === prior.workflow_id && listed.display_title === prior.display_title &&
    listed.status === prior.status && listed.conclusion === prior.conclusion;
}

export async function verifyManualStagingDispatch(dispatch, workflow, evidence, now = Date.now()) {
  const { currentRunId, revision, scopeSha256, descriptor } = dispatch;
  const invalid = () => stagingError(workflow, "DISPATCH_INVALID");
  const scoped = scopeSha256 !== undefined;
  if (!revisionPattern.test(revision ?? "") || (scoped && (!digestPattern.test(scopeSha256) || !descriptor)) ||
      (!scoped && workflow !== web3formsCertificationWorkflow) ||
      (!sources.has(workflow) && workflow !== clarityPreflightWorkflow)) throw invalid();
  const currentSource = sources.get(workflow);
  const producer = dispatch.predecessorWorkflow ?? clarityCertificationWorkflow;
  if (!sources.has(producer) || (workflow === clarityPreflightWorkflow && producer !== clarityCertificationWorkflow)) throw invalid();
  const rules = scoped ? manualHistoryTitles(workflow, scopeSha256) : [];
  const run = await evidence.readRun(String(currentRunId));
  const [definition, approvals, histories, currentMain, attempt] = await Promise.all([
    evidence.readWorkflow(workflow), evidence.readApprovals(currentRunId),
    Promise.all(rules.map(rule => evidence.readWorkflowRuns(rule.workflow, revision))),
    evidence.readMain(), currentSource ? evidence.readAttemptJobs(currentRunId, 1) : undefined,
  ]);
  const before = timestamp(run?.created_at);
  if (!matchesRun(run, currentRunId, revision, workflow, definition) || run.status !== "in_progress" ||
      descriptor?.runId === currentRunId || !(before <= now) ||
      (scoped && run.display_title !== manualRunTitle(workflow, scopeSha256)) ||
      currentMain?.ref !== "refs/heads/main" || currentMain.object?.type !== "commit" || currentMain.object.sha !== revision) {
    throw invalid();
  }
  for (const [index, rule] of rules.entries()) {
    const rows = completeUniqueInventory(histories[index], "workflow_runs");
    if (!rows || rows.some(item => typeof item.display_title !== "string")) throw invalid();
    const matches = rows.filter(item => item.display_title === rule.title);
    if (rule.workflow === workflow ? matches.length !== 1 || !matchesRun(matches[0], currentRunId, revision, workflow, definition)
      : matches.length !== 0) throw invalid();
  }
  if (currentSource) {
    const jobs = completeUniqueInventory(attempt, "jobs");
    const current = jobs?.filter(job => job.name === protectedJob);
    if (current?.length !== 1 || current[0].status !== "in_progress" ||
        !verifiedQualification(jobs, run, compiledQualificationJobs(currentSource.qualification))) {
      throw stagingError(workflow, "QUALIFICATION_UNVERIFIED");
    }
  }
  const current = { ...dispatch, before, ...confirmedReview(approvals, workflow) };
  if (descriptor?.headSha !== revision) return current;
  if (dispatch.allowSameRevision !== true) throw invalid();
  const producerRows = completeUniqueInventory(histories[rules.findIndex(rule => rule.workflow === producer)], "workflow_runs");
  if (!producerRows?.some(row => row.id === descriptor.runId)) throw invalid();
  const predecessorRun = await evidence.readRun(String(descriptor.runId));
  if (!hasSameRevisionPredecessor(producerRows, predecessorRun, {
    runId: descriptor.runId, revision, scopeSha256,
  }, producer) || !(timestamp(predecessorRun.updated_at) < before)) throw invalid();
  return { ...current, predecessorRun };
}

export async function readManualClosedPredecessor(context, evidence, consumer) {
  const producer = context.predecessorWorkflow ?? clarityCertificationWorkflow;
  const source = sources.get(producer);
  const { hostname } = requireObservabilityStagingOrigin(context.origin);
  const descriptor = parseManualPredecessorEvidence(context.predecessorEvidence, consumer);
  const { runId, headSha, parkedArtifact, closureArtifact } = descriptor;
  if (!source || (context.descriptor && !isDeepStrictEqual(descriptor, context.descriptor))) {
    throw stagingError(consumer, "PREDECESSOR_INVALID");
  }
  try {
    const run = context.predecessorRun ?? await evidence.readRun(String(runId));
    const [jobs, workflow, approvals] = await Promise.all([
      evidence.readAttemptJobs(runId, 1),
      evidence.readWorkflow(producer), evidence.readApprovals(runId),
    ]);
    const opening = verifyManualPredecessorRun({ run, jobs, workflow, approvals }, {
      ...context, consumer, descriptor,
    }, producer);
    if (headSha !== context.revision && !await evidence.requireAncestor(headSha)) throw new Error();
    const parked = await evidence.readArtifact(run, source.artifacts[0], "worker-identity.json",
      false, parkedArtifact.id, parkedArtifact.sha256);
    const closure = await evidence.readArtifact(run, source.artifacts[1], "closure-receipt.json",
      false, closureArtifact.id, closureArtifact.sha256);
    const identity = requireObservabilityStagingIdentity(parked, hostname, headSha);
    const closed = requireObservabilityStagingIdentity(closure, hostname, headSha);
    if (!isDeepStrictEqual(identity, closed) || !isDeepStrictEqual(closure.openingDisposition, opening) ||
        closure.workersDevEnabled !== false || closure.previewUrlsEnabled !== false ||
        closure.workerSecretCount !== 0 || ![401, 403].includes(closure.anonymousStatus)) throw new Error();
    return closed;
  } catch {
    throw stagingError(consumer, "PREDECESSOR_INVALID");
  }
}

export function openingBinding(dispatch, outcome) {
  return { runId: dispatch.currentRunId,
    ...(dispatch.scopeSha256 === undefined ? {} : { scopeSha256: dispatch.scopeSha256 }),
    revision: dispatch.revision, outcome };
}

function structuredDeployVersion(output, workflow) {
  const invalid = stagingError(workflow, "DEPLOYMENT_VERSION_OUTPUT_INVALID");
  if (typeof output !== "string" || Buffer.byteLength(output) > 65_536) throw invalid;
  let rows;
  try {
    rows = output.trim().split(/\r?\n/u).map(line => JSON.parse(line)).filter(value => value?.type === "deploy");
  } catch {
    throw invalid;
  }
  const [event] = rows;
  if (rows.length !== 1 || event.version !== 1 || event.worker_name !== workerName || event.wrangler_environment !== "staging" ||
      typeof event.version_id !== "string" || !versionPattern.test(event.version_id)) throw invalid;
  return event.version_id;
}

export function readManualStagingDeployment(endpoint, headers, request, workflow) {
  return async signal => {
    const response = await request(endpoint + "/deployments", { headers, redirect: "error", signal });
    if (!response.ok) throw stagingError(workflow, "DEPLOYMENT_BINDING_INVALID");
    return readAnalyticsCertificationWorkerDeployment(await response.json());
  };
}

export async function recordManualStagingDeployment({ previous, output, readDeployment, recordBaseline, workflow }) {
  const versionId = structuredDeployVersion(output, workflow);
  const signal = AbortSignal.timeout(5_000);
  const failure = reason => Object.assign(stagingError(workflow, reason), {
    deploymentVersionSha256: createHash("sha256").update(versionId).digest("hex"),
  });
  let active;
  try {
    active = await readDeployment(signal);
    for (let attempt = 0; attempt < 2 && isDeepStrictEqual(active, previous); attempt++) {
      await delay(500, undefined, { signal });
      active = await readDeployment(signal);
    }
  } catch {
    throw failure("DEPLOYMENT_BINDING_INVALID");
  }
  if (active.versionId !== versionId || versionId === previous.versionId ||
      active.deploymentId === previous.deploymentId) throw failure("DEPLOYMENT_BINDING_INVALID");
  let recorded;
  try {
    recorded = await recordBaseline(previous, versionId);
  } catch {
    throw failure("PARKED_READBACK_INVALID");
  }
  if (recorded.worker.deploymentId !== active.deploymentId) throw failure("PARKED_READBACK_INVALID");
  return recorded;
}
