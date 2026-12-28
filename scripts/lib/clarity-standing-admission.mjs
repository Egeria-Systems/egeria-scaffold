import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const standingRepository = "Egeria-Systems/egeria-scaffold";
export const standingWorkflow = "clarity-unattended-certification.yml";
export const standingEnvironment = "clarity-certification-unattended";
export const standingWorker = "integration-test-deploy";
export const standingWorkflowPath = ".github/workflows/" + standingWorkflow;
export const standingRef = "refs/heads/main";
export const grantVariable = "CLARITY_STANDING_GRANT";
export const uploadWatchdogMilliseconds = 180_000 + 5_000;
export const uploadRunwayMilliseconds = uploadWatchdogMilliseconds + 1_000;
export const standingSecrets = [
  "CLARITY_STANDING_ACCESS_ID", "CLARITY_STANDING_ACCESS_SECRET", "CLARITY_STANDING_ENVIRONMENT_READ",
  "CLARITY_STANDING_WORKER_READ", "CLARITY_STANDING_WORKER_WRITE",
];
export const standingEffects = [
  "upload-version-and-assets", "activate-version", "open-protected-route", "synthetic-clarity-journey", "close-protected-route",
];
export const admissionArtifact = "clarity-standing-admission";
export const noEffectArtifact = "clarity-standing-no-effect";
export const closureArtifact = "clarity-standing-closure";
export const qualityWorkflow = "repository-quality.yml";
export const qualityJobs = [
  "scope", "builder-and-packages", "cli-lifecycle", "generated-projects", "generated-jobs", "generated-fixtures",
];
const qualitySteps = [
  "Test repository constitution", "Test CLI contracts", "Test capability certification contracts", "Check capability admission",
];
const compiledJobs = ["Compiled CLI (contracts)", "Compiled CLI (analytics)"];
const compiledSteps = ["Install builder dependencies", "Build builder", "Test compiled CLI scope", "Upload compiled Clarity qualification proof"];
const exerciseSteps = ["Upload controlled Clarity preparation proof", "Admit exact standing exercise", "Upload admission marker",
  "Bind admission marker", "Upload prepared version", "Upload exact activation intent", "Activate prepared version",
  "Upload exact opening intent", "Open protected Worker route", "Verify protected readiness", "Test protected Clarity journey",
  "Record protected browser outcomes", "Close protected Worker route", "Upload protected browser evidence"];
const closureSteps = ["Read back closed staging", "Upload independent closure"];

export const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const positiveId = value => Number.isSafeInteger(value) && value > 0;
export const isDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
export const isRevision = value => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
export const isUuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const isUtc = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value);
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export const standingDigest = value => sha256(JSON.stringify(canonical(value)));

export function standingFailure(reason) {
  const code = "CLARITY_STANDING_" + reason;
  return Object.assign(new Error(code), { code });
}

export function requireStanding(condition, reason) {
  if (!condition) throw standingFailure(reason);
}

function exactFields(value, fields) {
  return isRecord(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

export function utc(value) {
  if (!isUtc(value)) return NaN;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return NaN;
  const full = new Date(epoch).toISOString();
  return value === full || value === full.replace(/\.000Z$/u, "Z") ? epoch : NaN;
}

export function readStandingDispatch(env) {
  const id = Number(env.GITHUB_RUN_ID);
  const number = Number(env.GITHUB_RUN_NUMBER);
  const revision = env.GITHUB_SHA;
  requireStanding(env.GITHUB_REPOSITORY === standingRepository && env.GITHUB_REF === standingRef &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_RUN_ATTEMPT === "1" &&
    env.GITHUB_WORKFLOW_REF === standingRepository + "/" + standingWorkflowPath + "@refs/heads/main" &&
    env.GITHUB_WORKFLOW_SHA === revision && isRevision(revision) && env.EXPECTED_REVISION === revision &&
    positiveId(id) && String(id) === env.GITHUB_RUN_ID && positiveId(number) && String(number) === env.GITHUB_RUN_NUMBER &&
    isDigest(env.GRANT_SHA256) && isDigest(env.INTENT_SHA256), "DISPATCH_INVALID");
  return { id, number, revision, grantSha256: env.GRANT_SHA256, intentSha256: env.INTENT_SHA256 };
}

export const standingRunTitle = (grantSha256, intentSha256) => "Clarity standing " + grantSha256 + " " + intentSha256;

export function approvedStandingGrant(variable, now) {
  requireStanding(variable?.name === grantVariable && typeof variable.value === "string" &&
    variable.value.length <= 16_384 && utc(variable.updated_at) <= now, "GRANT_UNVERIFIED");
  let grant;
  try {
    grant = JSON.parse(variable.value);
  } catch {
    throw standingFailure("GRANT_UNVERIFIED");
  }
  requireStanding(exactFields(grant, [
    "schemaVersion", "repository", "workflow", "case", "ref", "grantId", "ownerId", "dispatcherId", "ownerSourceSha256",
    "workflowId", "workflowSha256", "qualityRunId", "revision", "environmentId", "intentSha256", "startsAt",
    "validUntil", "revoked", "target", "protection", "attemptNumber", "anchor", "credentials", "effects", "cost",
    "activeSeconds", "closureSeconds", "effectsQualificationSha256",
  ]) && grant.schemaVersion === 1 && grant.repository === standingRepository && grant.workflow === standingWorkflow &&
    grant.case === "exercise" && grant.ref === standingRef && grant.revoked === false &&
    [grant.grantId, grant.ownerSourceSha256, grant.workflowSha256, grant.intentSha256, grant.effectsQualificationSha256].every(isDigest) &&
    isRevision(grant.revision) &&
    [grant.ownerId, grant.dispatcherId, grant.workflowId, grant.qualityRunId, grant.environmentId, grant.attemptNumber].every(positiveId) &&
    utc(grant.startsAt) <= now && now < utc(grant.validUntil) && utc(variable.updated_at) < utc(grant.validUntil) &&
    isDeepStrictEqual(grant.effects, standingEffects) && grant.cost === "no-incremental-spend" &&
    Number.isInteger(grant.activeSeconds) && grant.activeSeconds * 1_000 >= uploadRunwayMilliseconds &&
    Number.isInteger(grant.closureSeconds) && grant.closureSeconds >= 45 &&
    grant.activeSeconds + grant.closureSeconds <= 3_600, "GRANT_UNVERIFIED");

  const { target, protection, anchor } = grant;
  requireStanding(exactFields(target, [
    "worker", "accountSha256", "manualAccountSha256", "originSha256", "manualOriginSha256", "projectSha256",
    "manualProjectSha256", "baselineSha256", "settingsSha256", "qualificationSha256", "zoneInventoryScopeSha256",
  ]) && target.worker === standingWorker && Object.entries(target).every(([key, value]) => key === "worker" || isDigest(value)) &&
    target.accountSha256 !== target.manualAccountSha256 && target.originSha256 !== target.manualOriginSha256 &&
    target.projectSha256 !== target.manualProjectSha256, "TARGET_UNVERIFIED");
  requireStanding(exactFields(protection, ["rulesSha256", "administratorEvidenceSha256", "validUntil"]) &&
    [protection.rulesSha256, protection.administratorEvidenceSha256].every(isDigest) &&
    now < utc(protection.validUntil), "PROTECTION_UNVERIFIED");
  requireStanding(exactFields(anchor, ["through", "runId", "closureSha256"]) &&
    Number.isSafeInteger(anchor.through) && anchor.through >= 0 && anchor.through < grant.attemptNumber &&
    (anchor.through === 0 ? anchor.runId === null : positiveId(anchor.runId)) && isDigest(anchor.closureSha256),
  "CUSTODY_UNVERIFIED");
  requireStanding(exactFields(grant.credentials, standingSecrets), "CREDENTIALS_UNVERIFIED");
  for (const name of standingSecrets) {
    const entry = grant.credentials[name];
    requireStanding(exactFields(entry, ["scopeSha256", "updatedAt", "validUntil"]) && isDigest(entry.scopeSha256) &&
      utc(entry.updatedAt) <= now && now < utc(entry.validUntil), "CREDENTIALS_UNVERIFIED");
  }
  requireStanding(target.zoneInventoryScopeSha256 === grant.credentials.CLARITY_STANDING_WORKER_READ.scopeSha256,
    "CREDENTIALS_UNVERIFIED");
  return { grant, grantSha256: sha256(variable.value) };
}

export function requireStandingEnvironment(environment, branches) {
  const policies = branches?.branch_policies;
  const protection = environment?.protection_rules;
  requireStanding(environment?.name === standingEnvironment && positiveId(environment.id) &&
    environment.deployment_branch_policy?.custom_branch_policies === true &&
    environment.deployment_branch_policy?.protected_branches === false &&
    Array.isArray(protection) && protection.length === 1 && protection[0]?.type === "branch_policy" &&
    branches?.total_count === 1 && Array.isArray(policies) && policies.length === 1 &&
    policies[0]?.type === "branch" && policies[0]?.name === "main", "ENVIRONMENT_UNVERIFIED");
  return environment.id;
}

export function requireRules(grant, rules, until) {
  requireStanding(Array.isArray(rules) && rules.length > 0 && rules.every(rule => positiveId(rule?.ruleset_id)) &&
    standingDigest(rules) === grant.protection.rulesSha256 && utc(grant.protection.validUntil) >= until &&
    rules.some(rule => rule.type === "required_signatures") &&
    rules.some(rule => rule.type === "required_status_checks" && rule.parameters?.strict_required_status_checks_policy === true &&
      rule.parameters.required_status_checks?.some(check => check?.context === "builder-and-packages" && positiveId(check.integration_id))) &&
    rules.some(rule => rule.type === "pull_request" && rule.parameters?.require_code_owner_review === true &&
      rule.parameters.required_approving_review_count >= 1), "PROTECTION_UNVERIFIED");
}

export function requireCredentialLifetime(grant, inventory, until) {
  const secrets = completeRows(inventory, "secrets");
  requireStanding(secrets.length === standingSecrets.length &&
    standingSecrets.every(name => secrets.filter(secret => secret?.name === name &&
      utc(secret.updated_at) === utc(grant.credentials[name].updatedAt)).length === 1 &&
      utc(grant.credentials[name].validUntil) >= until), "CREDENTIALS_UNVERIFIED");
}

export function requireEligibleMain(grant, ref, signed) {
  requireStanding(ref?.ref === standingRef && ref.object?.type === "commit" && ref.object.sha === grant.revision, "REVISION_CHANGED");
  requireStanding(signed?.sha === grant.revision && signed.verification?.verified === true &&
    signed.verification.reason === "valid", "REVISION_UNSIGNED");
}

export function requireBudget(grant, now, until) {
  requireStanding(utc(grant.startsAt) <= now && now < until && utc(grant.validUntil) >= until, "WINDOW_UNAVAILABLE");
}

export function completeRows(inventory, name) {
  const rows = inventory?.[name];
  requireStanding(Array.isArray(rows) && inventory.total_count === rows.length && rows.length <= 100, "INVENTORY_UNVERIFIED");
  return rows;
}

export function sameWorkflowRun(run, workflowId, path, event) {
  return positiveId(run?.id) && run.workflow_id === workflowId &&
    [path, path + "@main", path + "@refs/heads/main"].includes(run.path) &&
    run.event === event && run.head_branch === "main" && isRevision(run.head_sha) && run.run_attempt === 1 &&
    run.repository?.full_name === standingRepository && run.head_repository?.full_name === standingRepository;
}

function oneJob(jobs, run, name) {
  const selected = jobs.filter(job => job?.name === name);
  const job = selected[0];
  if (selected.length === 1 && positiveId(job.id) && job.run_id === run.id && job.head_sha === run.head_sha &&
      job.run_attempt === 1) return job;
  return undefined;
}

export function successfulJob(jobs, run, name, steps = []) {
  const job = oneJob(jobs, run, name);
  return job?.status === "completed" && job.conclusion === "success" &&
    steps.every(expected => {
      const matches = job.steps?.filter(step => step?.name === expected);
      return matches?.length === 1 && matches[0].status === "completed" && matches[0].conclusion === "success";
    });
}

function successfulOrderedJob(jobs, run, name, requiredSteps) {
  const job = oneJob(jobs, run, name);
  if (job?.status !== "completed" || job.conclusion !== "success" || !Array.isArray(job.steps)) return false;
  let previous = 0;
  for (const expected of requiredSteps) {
    const matches = job.steps.filter(step => step?.name === expected);
    const step = matches[0];
    if (matches.length !== 1 || step.status !== "completed" || step.conclusion !== "success" ||
        !positiveId(step.number) || step.number <= previous ||
        job.steps.filter(item => item?.number === step.number).length !== 1) return false;
    previous = step.number;
  }
  return true;
}

export function requireQuality(grant, { qualityDefinition, qualityRun, qualityJobs: inventory }) {
  const path = ".github/workflows/" + qualityWorkflow;
  requireStanding(qualityDefinition?.path === path && qualityDefinition.state === "active" && positiveId(qualityDefinition.id) &&
    sameWorkflowRun(qualityRun, qualityDefinition.id, path, "push") && qualityRun.id === grant.qualityRunId &&
    qualityRun.head_sha === grant.revision && qualityRun.status === "completed" && qualityRun.conclusion === "success",
  "QUALITY_UNVERIFIED");
  const jobs = completeRows(inventory, "jobs");
  requireStanding(qualityJobs.every(name => successfulJob(jobs, qualityRun, name,
    name === "builder-and-packages" ? qualitySteps : [])), "QUALITY_UNVERIFIED");
}

export function requireStandingWorkflow(grant, definition, digest) {
  requireStanding(definition?.id === grant.workflowId && definition.path === standingWorkflowPath &&
    definition.state === "active" && digest === grant.workflowSha256, "WORKFLOW_UNVERIFIED");
}

export function requireRun(grant, dispatch, run) {
  requireStanding(sameWorkflowRun(run, grant.workflowId, standingWorkflowPath, "workflow_dispatch") &&
    run.id === dispatch.id && run.run_number === dispatch.number && run.run_number === grant.attemptNumber &&
    run.head_sha === dispatch.revision && run.head_sha === grant.revision && run.status === "in_progress" &&
    run.actor?.id === grant.dispatcherId && run.triggering_actor?.id === grant.dispatcherId &&
    run.display_title === standingRunTitle(dispatch.grantSha256, dispatch.intentSha256) &&
    dispatch.intentSha256 === grant.intentSha256, "RUN_UNVERIFIED");
}

export function requireCompiled(run, inventory) {
  const jobs = completeRows(inventory, "jobs");
  requireStanding(compiledJobs.every(name => successfulJob(jobs, run, name, compiledSteps)), "QUALIFICATION_UNVERIFIED");
}

export function requireQueueSlot(grant, inventory) {
  const runs = inventory?.workflow_runs;
  requireStanding(Array.isArray(runs) && Number.isSafeInteger(inventory.total_count) && inventory.total_count >= runs.length &&
    runs.length <= 100 && runs.every(run => positiveId(run?.run_number) && positiveId(run.id)) &&
    new Set(runs.map(run => run.run_number)).size === runs.length &&
    (runs.length !== 0 || inventory.total_count === 0) &&
    Math.max(0, ...runs.map(run => run.run_number)) + 1 === grant.attemptNumber, "ATTEMPT_UNVERIFIED");
}

export function priorStandingRuns(grant, inventory, current) {
  const runs = inventory?.workflow_runs;
  requireStanding(Array.isArray(runs) && runs.length <= 100 &&
    Number.isSafeInteger(inventory.total_count) && inventory.total_count >= runs.length &&
    grant.attemptNumber - grant.anchor.through <= 100 &&
    runs.every(run => positiveId(run?.run_number) && positiveId(run.id)) &&
    new Set(runs.map(run => run.run_number)).size === runs.length, "CUSTODY_UNVERIFIED");
  requireStanding(runs.filter(run => run.run_number === grant.attemptNumber && run.id === current.id &&
    run.head_sha === current.head_sha).length === 1, "CUSTODY_UNVERIFIED");
  if (grant.anchor.through > 0) {
    const anchor = runs.find(run => run.run_number === grant.anchor.through);
    requireStanding(sameWorkflowRun(anchor, grant.workflowId, standingWorkflowPath, "workflow_dispatch") &&
      anchor.id === grant.anchor.runId && anchor.status === "completed", "CUSTODY_UNVERIFIED");
  }
  const prior = runs.filter(run => run.run_number > grant.anchor.through && run.run_number < grant.attemptNumber);
  requireStanding(prior.length === grant.attemptNumber - grant.anchor.through - 1 &&
    prior.every(run => sameWorkflowRun(run, grant.workflowId, standingWorkflowPath, "workflow_dispatch") &&
      run.status === "completed") &&
    !runs.some(run => run.run_number !== current.run_number &&
      (run.display_title === current.display_title || ["in_progress", "waiting"].includes(run.status))),
  "CUSTODY_UNVERIFIED");
  return prior;
}

export function priorEvidenceKind(run, inventory) {
  const jobs = completeRows(inventory, "jobs");
  if (jobs.length === 0 && run.conclusion === "cancelled" && run.run_started_at === null) return "unstarted";
  const exercise = oneJob(jobs, run, "exercise");
  const preflight = oneJob(jobs, run, "verify-environment");
  const neverAssigned = exercise?.status === "completed" && ["skipped", "cancelled"].includes(exercise.conclusion) &&
    (exercise.runner_id === null || exercise.runner_id === 0) && (exercise.runner_name === null || exercise.runner_name === "") &&
    Array.isArray(exercise.steps) && exercise.steps.length === 0;
  const prevented = job => job?.status === "completed" && ["failure", "cancelled", "timed_out", "skipped"].includes(job.conclusion);
  const compilation = compiledJobs.map(name => oneJob(jobs, run, name));
  if (neverAssigned && (prevented(preflight) || (preflight?.conclusion === "success" &&
      compilation.every(job => job?.status === "completed") && compilation.some(prevented)))) return "unstarted";
  if (run.conclusion === "success" && successfulOrderedJob(jobs, run, "exercise", exerciseSteps) &&
      successfulOrderedJob(jobs, run, "verify-closure", closureSteps)) return "closed";
  if (exercise?.status === "completed" && Array.isArray(exercise.steps)) {
    const skipped = ["Upload admission marker", "Bind admission marker", "Upload prepared version", "Activate prepared version",
      "Open protected Worker route", "Test protected Clarity journey", "Close protected Worker route"];
    if (skipped.every(name => exercise.steps.filter(step => step?.name === name && step.status === "completed" &&
      step.conclusion === "skipped").length === 1) &&
      exercise.steps.some(step => step?.name === "Upload verified no-effect" && step.status === "completed" &&
        step.conclusion === "success")) return "no-effect";
  }
  throw standingFailure("CUSTODY_UNVERIFIED");
}

export function standingLease(grant, now) {
  const forwardUntil = now + 1_000 * grant.activeSeconds;
  const closureUntil = forwardUntil + 1_000 * grant.closureSeconds;
  requireBudget(grant, now, closureUntil);
  return { admittedAt: now, forwardUntil, closureUntil };
}
