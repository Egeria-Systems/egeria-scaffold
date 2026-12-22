import { completeInventory, matchingDispatchRun, positiveId, stamp } from "./live-test-readiness.mjs";

export const clarityEnvironment = "integration-test-deploy";
export const clarityProtectedJobMinutes = 60;
const digest = /^[a-f0-9]{64}$/u;

export function parseCertificationReview(input) {
  if (typeof input !== "string" || input.length > 1024) return undefined;
  try {
    const value = JSON.parse(input);
    if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length !== 5 ||
        typeof value.scopeSha256 !== "string" || !digest.test(value.scopeSha256) ||
        !positiveId(value.reviewerId) || !positiveId(value.environmentId) ||
        !Number.isFinite(stamp(value.reviewBy)) || !Number.isFinite(stamp(value.effectsEnd)) ||
        stamp(value.reviewBy) + clarityProtectedJobMinutes * 60_000 > stamp(value.effectsEnd)) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function scopeApprovalComment(scopeSha256) {
  return "Approve live scope " + scopeSha256;
}

export function nativeReviewDecision(history, binding) {
  if (!Array.isArray(history) || history.length > 100 || history.some(review => !Array.isArray(review?.environments))) {
    return "unverified";
  }
  if (history.length === 0) return "pending";
  const decisions = history.filter(review => review.environments.some(environment =>
    environment?.id === binding.environmentId || environment?.name === clarityEnvironment));
  if (decisions.length !== 1) return "unverified";
  const [decision] = decisions;
  if (decision.environments.length !== 1 || decision.environments[0].id !== binding.environmentId ||
      decision.environments[0].name !== clarityEnvironment) {
    return "unverified";
  }
  if (history.length === 1 && decision.state === "pending" && positiveId(decision.user?.id)) return "pending";
  if (decision.user?.id !== binding.reviewerId) return "unverified";
  if (decision.state === "rejected") return "rejected";
  return decision.state === "approved" && decision.comment === scopeApprovalComment(binding.scopeSha256) ?
    "approved" : "unverified";
}

function verifiedArtifact(artifacts, name, run, now) {
  const matches = artifacts?.filter(artifact => artifact?.name === name);
  if (matches?.length !== 1) return undefined;
  const [item] = matches;
  const origin = item.workflow_run;
  if (!positiveId(item.id) || item.expired !== false || !(stamp(item.expires_at) > now) ||
      typeof item.digest !== "string" || !item.digest.startsWith("sha256:") || !digest.test(item.digest.slice(7)) ||
      origin?.id !== run.id || origin.head_sha !== run.head_sha || origin.head_branch !== "main") return undefined;
  return { id: item.id, digest: item.digest };
}

function knownConclusion(value) {
  return ["success", "failure", "cancelled", "timed_out", "skipped", "neutral", "action_required", "stale"].includes(value) ?
    value : undefined;
}

function stepConclusion(job, name) {
  const steps = Array.isArray(job.steps) ? job.steps.filter(step => step?.name === name) : [];
  return steps.length === 1 && steps[0].status === "completed" ? steps[0].conclusion : undefined;
}

export function observeClarityRun(binding, run, inventory, history, artifactInventory, now) {
  if (!matchingDispatchRun(run, binding)) return { status: "blocked", blockers: ["dispatch_binding_unverified"] };
  const jobs = completeInventory(inventory, "jobs");
  if (!jobs || jobs.some(job => !positiveId(job?.id) || job.run_id !== run.id || job.run_attempt !== 1 ||
      job.head_sha !== run.head_sha) || new Set(jobs.map(job => job.id)).size !== jobs.length) {
    return { status: "blocked", blockers: ["attempt_jobs_unverified"] };
  }
  const selected = jobs.filter(job => job.name === binding.jobName);
  if (selected.length > 1) return { status: "blocked", blockers: ["protected_job_unverified"] };
  const [job] = selected;
  const decision = nativeReviewDecision(history, binding);
  const review = decision === "pending" ? "unverified" : decision;
  if (run.status !== "completed") {
    if (review === "approved" || job?.status === "in_progress" || job?.status === "completed") return { status: "observing", review };
    if (review === "rejected") return { status: "review_rejected", review };
    if (run.status === "waiting" && decision !== "pending") {
      return { status: "blocked", blockers: ["pending_review_unverified"] };
    }
    return { status: run.status === "waiting" ? "waiting" : "preparing", review, jobId: job?.id };
  }
  const result = { status: "terminal", review, runConclusion: knownConclusion(run.conclusion),
    jobConclusion: knownConclusion(job?.conclusion),
    browserConclusion: job ? knownConclusion(stepConclusion(job, "Test protected Clarity journey")) : undefined };
  const artifacts = completeInventory(artifactInventory, "artifacts");
  const qualificationFailed = jobs.some(candidate => binding.needs.includes(candidate.name) &&
    candidate.status === "completed" && candidate.conclusion === "failure");
  const skipped = job?.status === "completed" && job.conclusion === "skipped";
  if (!job || skipped) {
    const protectedEvidence = artifacts?.some(item => ["clarity-staging-parked-worker-identity", "clarity-staging-closure",
      "clarity-staging-receipt"].includes(item?.name));
    if (!artifacts || protectedEvidence ||
        (!skipped && !(qualificationFailed && run.conclusion === "failure" && review !== "approved"))) {
      return { status: "blocked", blockers: ["protected_job_unverified"], providerEvidence: "unresolved" };
    }
    return { ...result, phase: qualificationFailed ? "qualification_failed" : "protected_job_not_started",
      providerEvidence: "not_attempted" };
  }
  if (job.status !== "completed") return { status: "blocked", blockers: ["protected_job_unverified"] };
  if (stepConclusion(job, "Verify automated live approval") === "failure" &&
      stepConclusion(job, "Deploy closed Worker") === "skipped") {
    return { ...result, phase: "approval_guard_refused", providerEvidence: "not_attempted" };
  }
  const parked = verifiedArtifact(artifacts, "clarity-staging-parked-worker-identity", run, now);
  const closure = verifiedArtifact(artifacts, "clarity-staging-closure", run, now);
  const protectedReceipt = verifiedArtifact(artifacts, "clarity-staging-receipt", run, now);
  const closed = ["Deploy closed Worker", "Upload parked Worker identity", "Close protected Worker route",
    "Verify closed anonymous access", "Upload staging closure evidence"].every(name => stepConclusion(job, name) === "success");
  const hostedClosure = closed && parked && closure && parked.id !== closure.id ? { parked, closure } : undefined;
  const completedJourney = job.conclusion === "success" && run.conclusion === "success" && hostedClosure &&
    stepConclusion(job, "Verify automated live approval") === "success" &&
    stepConclusion(job, "Test protected Clarity journey") === "success" &&
    stepConclusion(job, "Record protected browser outcomes") === "success" &&
    stepConclusion(job, "Upload protected staging receipt") === "success" && protectedReceipt &&
    ![parked.id, closure.id].includes(protectedReceipt.id);
  return {
    ...result,
    phase: completedJourney && review === "approved" ? "journey_succeeded" : "reconciliation_required",
    ...(hostedClosure ? { hostedClosure } : { blockers: ["hosted_closure_unverified"] }),
    ...(completedJourney ? { protectedReceipt } : {}),
    providerEvidence: completedJourney ? "independent_readback_required" : "unresolved",
  };
}
