import { createHash } from "node:crypto";
import { clarityCertificationWorkflow, clarityWorkflows, hasClaritySameRevisionPredecessor } from "../clarity-staging.mjs";
import { allowedStagingSlots, approvalWindow, liveTestCase, liveTestRoutes, requiredHostedSlots, stagingConfigurationMatches } from "./live-test-routes.mjs";

import {
  isDigest, requireQueueSlot, standingEnvironment, standingWorkflow,
} from "./clarity-standing-admission.mjs";

export const repository = "Egeria-Systems/egeria-scaffold";

const hex = /^[a-f0-9]{64}$/u;
const commit = /^[a-f0-9]{40}$/u;
const dispatchId = /^[1-9][0-9]{0,15}$/u;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const source = value => typeof value === "string" && value.trim() !== "" && value.length <= 1024;
function stamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(value)) return NaN;
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) return NaN;
  const timestamp = new Date(epoch).toISOString();
  return value === timestamp || value === timestamp.replace(/\.000Z$/u, "Z") ? epoch : NaN;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export const fingerprint = value => createHash("sha256").update(value).digest("hex");

function scopeFingerprint(value) {
  return fingerprint(JSON.stringify(canonical(value)));
}

export function blocked(blockers, context = {}, details = {}) {
  return { status: "blocked", ...context, blockers: [...new Set(blockers)], ...details };
}

export function describeLiveIntent(request) {
  const route = liveTestRoutes.get(request?.workflow);
  if (!route) return blocked(["unsupported_workflow"]);
  const { workflow, case: runCase, authority } = request;
  if (!route.cases.includes(runCase)) return blocked(["unsupported_case"], { workflow });
  if (request.schemaVersion !== 1 || !["standing", "manual"].includes(authority) ||
      !source(request.intent?.source) || !isDigest(request.intent?.sha256)) return blocked(["intent_unverified"], { workflow });
  if (authority === "standing" && workflow !== standingWorkflow) return blocked(["standing_route_ineligible"], { workflow });
  return { status: "intent_only", workflow, case: runCase, authority, intentSha256: request.intent.sha256 };
}

export function evaluateStandingQueue(request, staging, definition, approved) {
  const intent = describeLiveIntent(request);
  const { grant, grantSha256, workflowRuns } = approved;
  const context = { workflow: standingWorkflow, case: "exercise", environment: standingEnvironment, revision: grant.revision };
  if (intent.status === "blocked") return intent;
  if (intent.authority !== "standing" || intent.workflow !== standingWorkflow) return blocked(["standing_route_ineligible"], context);
  if (request.dispatch !== undefined || request.inputs !== undefined) return blocked(["intent_unverified"], context);
  const privateGrant = staging?.lanes?.[standingEnvironment]?.standing;
  if (staging?.schemaVersion !== 1 || privateGrant?.grantSha256 !== grantSha256 ||
      privateGrant?.ownerSourceSha256 !== grant.ownerSourceSha256 || intent.intentSha256 !== grant.intentSha256) {
    return blocked(["grant_unverified"], context);
  }
  const inputNames = ["expected_revision", "grant_sha256", "intent_sha256"];
  const dispatchInputs = definition?.on?.workflow_dispatch?.inputs;
  if (!standingInputContract(definition, dispatchInputs, inputNames)) return blocked(["workflow_contract_changed"], context);
  requireQueueSlot(grant, workflowRuns);
  const inputs = { expected_revision: grant.revision, grant_sha256: grantSha256, intent_sha256: intent.intentSha256 };
  return { ...context, status: "ready_to_queue_standing", inputsSha256: scopeFingerprint(inputs),
    inputs, attemptNumber: grant.attemptNumber, expiresAt: grant.validUntil };
}

function standingInputContract(definition, inputs, names) {
  return Object.keys(definition?.on ?? {}).length === 1 &&
    Object.keys(inputs ?? {}).length === names.length &&
    names.every(name => inputs[name]?.type === "string" && inputs[name].required === true);
}

export function currentRevision(ref) {
  if (ref?.ref === "refs/heads/main" && ref.object?.type === "commit" && commit.test(ref.object.sha ?? "")) {
    return ref.object.sha;
  }
  return undefined;
}

function normalInputs(definitions, supplied, revision) {
  if (!record(definitions) || !record(supplied) || !definitions.expected_revision?.required ||
      definitions.expected_revision.type !== "string" ||
      Object.keys(supplied).some(name => !Object.hasOwn(definitions, name))) return undefined;
  const values = { expected_revision: revision, ...supplied };
  const normalized = {};
  for (const [name, input] of Object.entries(definitions)) {
    if (!/^[a-z][a-z0-9_]*$/u.test(name) || !record(input)) return undefined;
    const value = Object.hasOwn(values, name) ? values[name] : input.default;
    if ((value === undefined || value === "") && !input.required) continue;
    if (input.type === "boolean" && typeof value === "boolean") {
      normalized[name] = value;
      continue;
    }
    if (typeof value !== "string" || !value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/u.test(value) ||
        (input.type !== "string" && !(input.type === "choice" && input.options?.includes(value))) ||
        (name.endsWith("run_id") && (!dispatchId.test(value) || !positiveId(Number(value)))) ||
        (name.endsWith("_sha256") && !hex.test(value)) ||
        (name.endsWith("_revision") && !commit.test(value))) return undefined;
    normalized[name] = value;
  }
  return normalized;
}

function slotReferences(definition, job) {
  const references = { secrets: new Set(), vars: new Set() };
  for (const expression of JSON.stringify([definition.env, job]).matchAll(/\$\{\{(.*?)\}\}/gu)) {
    for (const field of expression[1].matchAll(/\b(secrets|vars)\.([A-Z][A-Z0-9_]*)\b/gu)) {
      if (field[2] !== "GITHUB_TOKEN") references[field[1]].add(field[2]);
    }
  }
  return { secrets: [...references.secrets].sort(), variables: [...references.vars].sort() };
}

function qualificationJobs(jobs, job) {
  const dependencies = [job.needs ?? []].flat();
  const names = [];
  for (const id of dependencies) {
    const prerequisite = jobs[id];
    if (!prerequisite || prerequisite.environment) return undefined;
    const name = prerequisite.name ?? id;
    if (typeof name !== "string") return undefined;
    const matrix = prerequisite.strategy?.matrix;
    if (!matrix && !name.includes("$" + "{{")) {
      names.push(name);
      continue;
    }
    const group = /\$\{\{\s*matrix\.group\s*\}\}/u;
    if (!matrix || Object.keys(matrix).length !== 1 || !Array.isArray(matrix.group) ||
        matrix.group.length === 0 || matrix.group.length > 16 ||
        new Set(matrix.group).size !== matrix.group.length ||
        !matrix.group.every(value => typeof value === "string" && /^[a-z0-9-]+$/u.test(value)) ||
        !group.test(name) || name.replace(group, "").includes("$" + "{{")) return undefined;
    names.push(...matrix.group.map(value => name.replace(group, value)));
  }
  return new Set(names).size === names.length ? names : undefined;
}

export function describeRequest(request, staging, { definition, workflowSha256 }, revision, now) {
  const workflow = liveTestRoutes.get(request?.workflow);
  if (!workflow) return blocked(["unsupported_workflow"]);
  const context = { workflow: request.workflow, environment: workflow.environment, revision, workflowSha256 };
  if (!workflow.cases.includes(request.case)) return blocked(["unsupported_case"], context);
  if (request.schemaVersion !== 1 || staging?.schemaVersion !== 1 || !record(staging.lanes) ||
      !source(request.scope?.source) || !hex.test(request.scope?.sha256 ?? "") ||
      (request.dispatch !== undefined && (!record(request.dispatch) || !hex.test(request.dispatch.approvalKey ?? "") ||
        (request.dispatch.runId !== undefined && !positiveId(request.dispatch.runId))))) {
    return blocked(["request_invalid"], context);
  }
  if (request.dispatch && request.dispatch.runId === undefined) return blocked(["dispatch_intent_unresolved"], context);
  const startsAt = stamp(request.scope.startsAt);
  const endsAt = stamp(request.scope.endsAt);
  if (!(startsAt <= now && now < endsAt)) return blocked(["dispatch_window_unavailable"], context);

  const protectedJobs = Object.entries(definition?.jobs ?? {}).filter(([, job]) => job?.environment);
  if (protectedJobs.length !== workflow.jobs.length ||
      protectedJobs.some(([name, job]) => !workflow.jobs.includes(name) ||
        (job.environment?.name ?? job.environment) !== workflow.environment) ||
      definition.concurrency?.group !== workflow.environment ||
      definition.concurrency?.["cancel-in-progress"] !== false || definition.concurrency?.queue !== "max") {
    return blocked(["workflow_contract_changed"], context);
  }
  const definitions = definition.on?.workflow_dispatch?.inputs;
  if (!record(request.inputs) || Boolean(definitions?.mode) !== workflow.workflowMode ||
      (workflow.workflowMode && (!Array.isArray(definitions.mode.options) ||
        !sameList([...definitions.mode.options].sort(), [...workflow.cases].sort())))) {
    return blocked(["workflow_contract_changed"], context);
  }
  const stage = staging.lanes[workflow.environment];
  if (stage?.lease?.dispatch !== undefined && !positiveId(stage.lease.dispatch?.runId)) {
    return blocked(["dispatch_intent_unresolved"], context);
  }
  const defaults = stage?.inputs?.[request.workflow]?.[request.case];
  if (defaults !== undefined && !record(defaults)) return blocked(["staging_record_unverified"], context);
  const inherited = Object.fromEntries(Object.entries(defaults ?? {}).filter(([name]) =>
    name !== "expected_revision" && name !== "mode"));
  const supplied = { ...inherited, ...request.inputs };
  if (workflow.workflowMode) {
    if (supplied.mode !== undefined && supplied.mode !== request.case) return blocked(["case_inputs_invalid"], context);
    supplied.mode = request.case;
  }
  const inputs = normalInputs(definitions, supplied, revision);
  const missingInputs = inputs ? [] : Object.entries(definitions ?? {}).filter(([name, input]) =>
    /^[a-z][a-z0-9_]*$/u.test(name) && name !== "expected_revision" && input?.required &&
    (supplied[name] === "" || (supplied[name] === undefined && input.default === undefined))).map(([name]) => name);
  if (inputs && inputs.expected_revision !== revision) return blocked(["revision_changed"], context);
  const selection = inputs && liveTestCase(request.workflow, request.case, inputs, { now, endsAt, revision, scopeSha256: request.scope.sha256 });
  const job = workflow.jobs.length === 1 ? workflow.jobs[0] : request.case;
  if (!workflow.jobs.includes(job)) return blocked(["workflow_contract_changed"], context);
  const needs = qualificationJobs(definition.jobs, definition.jobs[job]);
  const jobName = definition.jobs[job].name ?? job;
  if (!needs || typeof jobName !== "string" || jobName.includes("$" + "{{")) {
    return blocked(["workflow_contract_changed"], context);
  }
  return {
    context: { ...context, case: request.case, job }, startsAt, endsAt, now, jobName, needs,
    inputs: selection ? inputs : undefined, requirements: selection?.requirements ?? [],
    inputBlocker: inputs ? (selection ? undefined : "case_inputs_invalid") : "inputs_invalid", missingInputs,
    alternativeJobs: workflow.jobs.filter(name => name !== job).map(name => definition.jobs[name].name ?? name),
    references: slotReferences(definition, definition.jobs[job]), request, stage,
  };
}

function completeInventory(inventory, collection) {
  const rows = inventory?.[collection];
  if (Array.isArray(rows) && rows.length === inventory.total_count && rows.length <= 100) return rows;
  return undefined;
}

function validProof(entry, stage, now, endsAt) {
  return source(entry?.source) && hex.test(entry.sha256 ?? "") && entry.identitySha256 === stage.identitySha256 &&
    stamp(entry.observedAt) <= now && stamp(entry.validUntil) >= endsAt;
}

function reviewIds(reviewers) {
  if (!Array.isArray(reviewers) || reviewers.some(item => item.type !== "User" || !positiveId(item.reviewer?.id))) {
    return undefined;
  }
  return reviewers.map(item => item.reviewer.id).sort((left, right) => left - right);
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function admitsProtection(stage, environment, branches, lane) {
  const accepted = stage.protection;
  if (!positiveId(environment.id) || environment.name !== lane || !source(accepted?.source) ||
      typeof accepted.canAdminsBypass !== "boolean" || accepted.canAdminsBypass !== environment.can_admins_bypass ||
      !environment.deployment_branch_policy?.custom_branch_policies ||
      environment.deployment_branch_policy.protected_branches !== false ||
      !Array.isArray(environment.protection_rules) ||
      environment.protection_rules.some(rule => !["required_reviewers", "branch_policy"].includes(rule?.type))) return false;
  const policies = completeInventory(branches, "branch_policies");
  if (policies?.length !== 1 || policies[0]?.type !== "branch" || policies[0].name !== "main") return false;
  const rules = environment.protection_rules.filter(rule => rule.type === "required_reviewers");
  if (rules.length === 0) {
    return lane === "test-deploy" && accepted.reviewerId === null && accepted.allowDirectApproval === true;
  }
  if (rules.length !== 1 || environment.can_admins_bypass || !positiveId(accepted.reviewerId) ||
      !Array.isArray(accepted.reviewerIds) || typeof accepted.preventSelfReview !== "boolean" ||
      rules[0].prevent_self_review !== accepted.preventSelfReview) return false;
  const ids = reviewIds(rules[0].reviewers);
  if (!ids || !ids.includes(accepted.reviewerId) ||
      !sameList(ids, [...accepted.reviewerIds].sort((left, right) => left - right)) ||
      (lane === "stateful-d1-validation-staging" && ids.length !== 1)) return false;
  if (accepted.preventSelfReview) return accepted.reviewerId !== stage.dispatcherId;
  if (!ids.includes(stage.dispatcherId)) return source(accepted.selfReviewDisposition);
  return accepted.reviewerId === stage.dispatcherId &&
    ["test-deploy", "integration-test-deploy", "stateful-validation", "synthetic-client-staging",
      "deployment-certification-staging"].includes(lane) && source(accepted.sameOperatorDecision);
}

function credentialStatus(description, hosted, blockers) {
  const { stage, context, now, endsAt } = description;
  const secrets = completeInventory(hosted.secrets, "secrets");
  const variables = completeInventory(hosted.variables, "variables");
  if (!secrets || !variables) {
    blockers.push("slot_inventory_unverified");
    return {};
  }
  const allowed = allowedStagingSlots[context.environment];
  const uniqueNamed = items => new Set(items.map(item => item?.name)).size === items.length;
  if (!uniqueNamed(secrets) || !uniqueNamed(variables) ||
      secrets.some(item => !allowed.secrets.includes(item?.name)) ||
      description.references.variables.some(name => !allowed.variables.includes(name)) ||
      description.references.secrets.some(name => !allowed.secrets.includes(name))) {
    blockers.push("slot_inventory_unexpected");
    return {};
  }
  const slotValues = new Map(variables.map(item => [item?.name, item?.value]));
  const required = requiredHostedSlots(context.workflow, context.case, description.references, slotValues, description.inputs);
  const secretDates = new Map(secrets.map(item => [item.name, item.updated_at]));
  const missingCredentials = required.secrets.filter(name => {
    const credential = stage.secrets?.[name];
    const updatedAt = secretDates.get(name);
    return !Number.isFinite(stamp(updatedAt)) || credential?.updatedAt !== updatedAt ||
      stamp(credential.observedAt) < stamp(updatedAt) || !validProof(credential, stage, now, endsAt);
  });
  const missingVariables = required.variables.filter(name => {
    const value = slotValues.get(name);
    return typeof value !== "string" || !value.trim() || stage.variables?.[name] !== fingerprint(value);
  });
  if (missingCredentials.length > 0) blockers.push("credential_metadata_unverified");
  if (missingVariables.length > 0) blockers.push("configuration_metadata_unverified");
  if (missingVariables.length === 0 && !stagingConfigurationMatches(description, slotValues, hosted.environment)) {
    blockers.push("staging_configuration_mismatch");
  }
  return {
    details: {
      ...(missingCredentials.length ? { missingCredentials } : {}),
      ...(missingVariables.length ? { missingVariables } : {}),
    },
    binding: [
      required.secrets.map(name => [name, secretDates.get(name), stage.secrets?.[name]?.sha256]),
      required.variables.map(name => [name, stage.variables?.[name]]),
    ],
  };
}

function pathWorkflow(path) {
  if (typeof path !== "string") return undefined;
  return /^\.github\/workflows\/([a-z0-9-]+\.yml)(?:@(?:refs\/heads\/)?main)?$/u.exec(path)?.[1];
}

function matchingRun(run, id, workflow, revision) {
  return run?.id === id && pathWorkflow(run.path) === workflow && run.run_attempt === 1 &&
    run.head_sha === revision && run.head_branch === "main" && run.event === "workflow_dispatch" &&
    run.repository?.full_name === repository && run.head_repository?.full_name === repository;
}

function checkInventory(inventories, context, currentDispatch, blockers) {
  for (const page of inventories) {
    const rows = completeInventory(page, "workflow_runs");
    if (!rows || rows.some(run => {
      const workflow = pathWorkflow(run?.path);
      return !positiveId(run?.id) || (!liveTestRoutes.has(workflow) && workflow !== "package-release.yml");
    })) blockers.push("run_inventory_unverified");
    else if (rows.some(run => liveTestRoutes.get(pathWorkflow(run.path))?.environment === context.environment &&
        run.id !== currentDispatch)) blockers.push("staging_busy");
  }
}

function permittedLease(description) {
  const { stage, request, requirements, now, endsAt } = description;
  const lease = stage.lease;
  if (!validProof(lease, stage, now, endsAt) || !hex.test(lease.id ?? "")) return false;
  if (lease.dispatch !== undefined || request.dispatch !== undefined) {
    return lease.state === "held" && lease.scopeSha256 === request.scope.sha256 &&
      positiveId(lease.runId) && lease.runId === lease.dispatch?.runId &&
      lease.dispatch?.runId === request.dispatch?.runId && lease.dispatch?.approvalKey === request.dispatch?.approvalKey;
  }
  const required = requirements.filter(requirement => requirement.leaseContinuity === "required");
  if (lease.state === "available") return required.length === 0;
  if (lease.state !== "held" || lease.scopeSha256 !== request.scope.sha256) return false;
  if (lease.runId === undefined) return required.length === 0;
  if (!positiveId(lease.runId)) return false;
  if (!description.inputs) return true;
  const eligible = required.length > 0 ? required : requirements.filter(requirement => requirement.leaseContinuity);
  return eligible.some(requirement => {
    if (requirement.custodyRunId !== undefined && requirement.custodyRunId !== lease.runId) return false;
    const runs = proofFor(description, requirement.name)?.runs;
    return Array.isArray(runs) && runs.some(item => item?.id === lease.runId);
  });
}

function proofFor(description, name) {
  return Object.hasOwn(description.request.evidence ?? {}, name)
    ? description.request.evidence[name] : description.stage?.evidence?.[name];
}

export function evidenceRuns(description) {
  return description.requirements.flatMap(requirement => {
    const item = proofFor(description, requirement.name);
    if (!requirement.runs || !Array.isArray(item?.runs) || item.runs.length !== requirement.runs.length) return [];
    return item.runs.flatMap((run, index) => {
      const expected = requirement.runs[index];
      if (!positiveId(run?.id) || !commit.test(run.revision ?? "") ||
          (expected.validateHistoricalRun && (run.id !== expected.id || run.workflow !== expected.workflow ||
            run.revision !== expected.revision))) return [];
      return [{ id: run.id, revision: run.revision, skippedJob: expected.skippedJob,
        review: Boolean(expected.validateReview || expected.validateHistoricalRun),
        historicalWorkflow: expected.validateHistoricalRun ? expected.workflow : undefined,
        sharedNames: (expected.sharedArtifacts ?? []).map(name => name(run.revision)) }];
    });
  });
}

function artifactDigestMatches(hosted, recorded) {
  if (hosted === undefined || hosted === null) return recorded === undefined;
  return typeof recorded === "string" && /^sha256:[a-f0-9]{64}$/u.test(recorded) && hosted === recorded;
}

function matchingArtifacts(expected, refs, host, validUntil, revision) {
  const sharedNames = (expected.sharedArtifacts ?? []).map(name => name(revision));
  const required = [...(expected.artifacts ?? []), ...sharedNames.map(name => ({ name }))];
  const hosted = host.artifacts;
  if (!Array.isArray(refs.artifacts)) return false;
  if (expected.validateArtifactInventory) {
    try {
      const rows = completeInventory(hosted, "artifacts");
      if (!rows) return false;
      expected.validateArtifactInventory(rows, validUntil);
    } catch {
      return false;
    }
    if (expected.bindEntireInventory && refs.artifacts.length !== hosted.artifacts.length) return false;
  }
  if (required.length === 0 && refs.artifacts.length === 0) return true;
  const artifacts = completeInventory(hosted, "artifacts");
  if (!artifacts || required.some(need => !refs.artifacts.some(ref =>
    ref?.name === need.name && (need.id === undefined || ref.id === need.id)))) return false;
  return refs.artifacts.every(ref => {
    if (!positiveId(ref?.id) || typeof ref.name !== "string" || !ref.name ||
        refs.artifacts.filter(item => item?.name === ref.name || item?.id === ref.id).length !== 1) return false;
    const shared = sharedNames.includes(ref.name);
    if (shared && expected.selectSharedArtifact) {
      try {
        const selected = expected.selectSharedArtifact(host.sharedArtifacts?.get(ref.name),
          { id: refs.id, head_sha: revision }, ref.name, ref.id);
        return stamp(selected.expires_at) >= validUntil &&
          artifactDigestMatches(selected.digest, ref.digest);
      } catch {
        return false;
      }
    }
    const candidates = shared ? completeInventory(host.sharedArtifacts?.get(ref.name), "artifacts") : artifacts;
    const matching = candidates?.filter(item => item?.name === ref.name && (!shared ||
      (item.expired === false && item.workflow_run?.head_sha === revision && item.workflow_run.head_branch === "main")));
    const artifact = matching?.[0];
    return matching?.length === 1 && artifact.id === ref.id && artifact.expired === false &&
      stamp(artifact.expires_at) >= validUntil && (shared || artifact.workflow_run?.id === refs.id) &&
      artifact.workflow_run.head_sha === revision && artifact.workflow_run.head_branch === "main" &&
      artifactDigestMatches(artifact.digest, ref.digest);
  });
}

function verifyPredecessor(expected, refs, description, host, reviewerLogin, historicalContext) {
  const { context, endsAt, stage } = description;
  if (!positiveId(refs?.id) || !commit.test(refs.revision ?? "") ||
      (expected.id !== undefined && expected.id !== refs.id) ||
      refs.workflow !== expected.workflow || (expected.revision && refs.revision !== expected.revision) ||
      (expected.strictAncestor && refs.revision === context.revision)) return false;
  const item = host.get(refs.id);
  const run = item?.run;
  if (!matchingRun(run, refs.id, expected.workflow, refs.revision) || run.status !== "completed" ||
      run.conclusion !== refs.conclusion || !(expected.conclusions ?? ["success"]).includes(run.conclusion) ||
      (expected.createdAt && run.created_at !== expected.createdAt) ||
      (expected.title && (run.display_title !== expected.title ||
        run.actor?.login?.toLowerCase() !== stage.dispatcherLogin?.toLowerCase()))) return false;
  if (expected.validateHistoricalRun) {
    if (expected.workflow === clarityCertificationWorkflow && refs.revision === context.revision &&
        !hasClaritySameRevisionPredecessor(historicalContext?.certificationRows, run, {
          runId: refs.id, revision: context.revision, scopeSha256: description.request.scope.sha256,
        })) return false;
    try {
      expected.validateHistoricalRun(item, { ...historicalContext, revision: context.revision, reviewerId: stage.protection?.reviewerId });
    } catch {
      return false;
    }
  }
  if (expected.validateReview) {
    const dispatchWindow = expected.dispatchWindow ?? description;
    const dispatchedAt = stamp(run.created_at);
    if (!(dispatchedAt >= dispatchWindow.startsAt && dispatchedAt < dispatchWindow.endsAt)) return false;
    try {
      expected.validateReview(item.approvals, reviewerLogin);
    } catch {
      return false;
    }
  }
  if (refs.revision !== context.revision && (item.ancestry?.status !== "ahead" ||
      item.ancestry.merge_base_commit?.sha !== refs.revision || item.ancestry.behind_by !== 0)) return false;
  if (expected.skippedJob) {
    const jobs = completeInventory(item.jobs, "jobs");
    if (jobs?.length !== 2 || !jobs.some(job => job?.name === expected.skippedJob &&
        job.run_attempt === 1 && job.status === "completed" && job.conclusion === "skipped") ||
        !jobs.some(job => job?.name === "qualify" && job.run_attempt === 1 && job.conclusion === "failure" &&
          job.steps?.some(step => step?.name === "Confirm the first dispatch for this revision" && step.conclusion === "failure"))) {
      return false;
    }
  }
  return matchingArtifacts(expected, refs, item, endsAt, refs.revision);
}

function cleanupFollowsExercise([exercise, cleanup], predecessors) {
  return stamp(predecessors.get(cleanup.id)?.run?.created_at) >
    stamp(predecessors.get(exercise.id)?.run?.updated_at);
}

function checkEvidence(description, predecessors, blockers, reviewerLogin, historicalContext) {
  const { stage, now, endsAt, requirements } = description;
  const missingPrerequisites = [];
  const binding = [];
  for (const requirement of requirements) {
    const entry = proofFor(description, requirement.name);
    const { runs = [], bind = [] } = requirement;
    if (!validProof(entry, stage, now, endsAt) ||
        bind.some(name => entry.inputDigests?.[name] !== fingerprint(String(description.inputs[name]))) ||
        (runs.length > 0 && (!Array.isArray(entry.runs) || entry.runs.length !== runs.length ||
          runs.some((expected, index) => !verifyPredecessor(expected, entry.runs[index], description, predecessors, reviewerLogin,
            { ...historicalContext, reconciledAt: stamp(entry.observedAt) })) ||
          (requirement.cleanupAfterExercise && !cleanupFollowsExercise(entry.runs, predecessors))))) {
      missingPrerequisites.push(requirement.name);
    } else {
      binding.push([requirement.name, entry.sha256, entry.runs ?? []]);
    }
  }
  if (missingPrerequisites.length > 0) blockers.push("prerequisite_unverified");
  return { missingPrerequisites, binding };
}

function checkExistingDispatch(description, hosted, approvalKey, window) {
  const { request, startsAt, endsAt, stage, context, jobName, needs, alternativeJobs } = description;
  const id = request.dispatch.runId;
  const run = hosted.dispatch;
  if (request.dispatch.approvalKey !== approvalKey || !matchingRun(run, id, context.workflow, context.revision) ||
      hosted.workflow?.id !== run.workflow_id || run.actor?.id !== stage.dispatcherId ||
      (context.environment === "deployment-certification-staging" &&
        (run.actor?.login?.toLowerCase() !== stage.dispatcherLogin?.toLowerCase() ||
          !hosted.histories.some(({ rule }) => rule.title && run.display_title === rule.title))) ||
      (clarityWorkflows.includes(context.workflow) && !hosted.histories.some(({ rule }) =>
        rule.workflow === context.workflow && rule.title && run.display_title === rule.title)) ||
      !(stamp(run.created_at) >= startsAt && stamp(run.created_at) < endsAt)) return "dispatch_binding_unverified";
  const jobs = completeInventory(hosted.jobs, "jobs");
  const selected = jobs?.filter(job => job?.name === jobName) ?? [];
  if (jobs?.some(job => needs.includes(job?.name) && job.run_attempt === 1 && job.status === "completed" &&
      typeof job.conclusion === "string" && job.conclusion !== "success")) return "qualification_failed";
  if (selected.some(job => job.run_attempt === 1 && job.status === "completed" && job.conclusion === "skipped")) {
    return "protected_job_skipped";
  }
  if (run.status === "completed") return "dispatch_completed";
  if (!jobs) return "pending_review_unverified";
  if (selected.some(job => job.run_attempt === 1 && ["in_progress", "completed"].includes(job.status))) {
    return "dispatch_already_started";
  }
  if (window === "too_late") return "approval_window_unavailable";
  if (["queued", "requested", "pending", "in_progress"].includes(run.status) && hosted.pending?.length === 0) {
    return "preparing";
  }
  const pending = hosted.pending?.[0];
  const pendingReviewers = reviewIds(pending?.reviewers);
  const holding = job => job?.run_attempt === 1 && ["waiting", "queued", "pending"].includes(job.status);
  if (run.status !== "waiting" || hosted.pending?.length !== 1 ||
      pending?.environment?.id !== hosted.environment.id || pending?.environment?.name !== context.environment ||
      !pendingReviewers || !sameList(pendingReviewers, [...stage.protection.reviewerIds].sort((left, right) => left - right)) ||
      needs.some(name => !jobs.some(job => job?.name === name && job.run_attempt === 1 &&
        job.status === "completed" && job.conclusion === "success")) ||
      selected.length !== 1 || !holding(selected[0]) ||
      jobs.some(job => alternativeJobs.includes(job?.name) && holding(job))) return "pending_review_unverified";
  if (window !== "open") return "preparing";
  const receipt = stage.lease.dispatch.receipt;
  if (!source(receipt?.source) || typeof receipt.sha256 !== "string" || !hex.test(receipt.sha256) ||
      receipt.repository !== repository || receipt.workflow !== context.workflow || receipt.ref !== "main" ||
      receipt.runId !== id || receipt.inputsSha256 !== scopeFingerprint(description.inputs)) {
    return "dispatch_receipt_unverified";
  }
  return "awaiting_environment_review";
}

function validHistory({ rule, inventory }, context) {
  const rows = completeInventory(inventory, "workflow_runs");
  if (!rows || rows.some(run => !positiveId(run?.id) || (rule.title && typeof run.display_title !== "string")) ||
      (clarityWorkflows.includes(context.workflow) && new Set(rows.map(run => run.id)).size !== rows.length)) return false;
  const matching = rule.title ? rows.filter(run => run.display_title === rule.title) : rows;
  return matching.length === rule.expected.length && rule.expected.every(({ id, revision }) => matching.some(run =>
    matchingRun(run, id, rule.workflow, revision ?? context.revision)));
}

export function evaluateReadiness(description, hosted) {
  const { request, context, stage, now, endsAt, inputs, inputBlocker, missingInputs } = description;
  const blockers = inputBlocker ? [inputBlocker] : [];
  const inputDetails = missingInputs.length ? { missingInputs } : {};
  if (hosted.lastRevision !== context.revision) blockers.push("revision_changed");
  if (hosted.environment === null) blockers.push("environment_missing");
  else if (!hosted.environment) blockers.push("environment_unverified");
  if (hosted.workflow?.state !== "active" || !positiveId(hosted.workflow.id) ||
      pathWorkflow(hosted.workflow.path) !== context.workflow) blockers.push("workflow_unverified");
  checkInventory(hosted.inventories, context, request.dispatch?.runId, blockers);
  if (!hex.test(stage?.identitySha256 ?? "") || !positiveId(stage?.dispatcherId)) {
    blockers.push("staging_record_unverified");
    if (!stage?.lease) blockers.push("lease_unverified");
    const missingPrerequisites = description.requirements.filter(requirement => !proofFor(description, requirement.name))
      .map(requirement => requirement.name);
    if (missingPrerequisites.length) blockers.push("prerequisite_unverified");
    return blocked(blockers, context, { ...inputDetails, ...(missingPrerequisites.length ? { missingPrerequisites } : {}) });
  }
  if (!validProof(stage.setup, stage, now, endsAt)) blockers.push("staging_record_unverified");
  if (hosted.environment && !admitsProtection(stage, hosted.environment, hosted.branches, context.environment)) {
    blockers.push("protection_mismatch");
  }
  const clarity = clarityWorkflows.includes(context.workflow);
  if (hosted.histories.some(history => !validHistory(history, context)) || (clarity && inputs &&
      clarityWorkflows.some(workflow => hosted.histories.filter(({ rule }) => rule.workflow === workflow && rule.title).length !== 1))) {
    blockers.push("dispatch_history_unverified");
  }
  if (!permittedLease(description)) blockers.push("lease_unverified");
  const credentials = hosted.environment ? credentialStatus(description, hosted, blockers) : {};
  const reviewerLogin = hosted.variables?.variables?.find?.(entry => entry?.name === "STAGING_REVIEWER")?.value;
  const needsNativeReview = stage.protection?.reviewerId !== null;
  const grants = Array.isArray(stage.dispatchGrants) ? stage.dispatchGrants : [];
  const inputDigests = inputs && Object.fromEntries(Object.entries(inputs)
    .filter(([name]) => name !== "expected_revision" && name !== "mode")
    .map(([name, value]) => [name, fingerprint(String(value))]));
  const matches = grants.filter(grant => validProof(grant, stage, now, endsAt) &&
    grant.workflow === context.workflow && grant.case === context.case && grant.scopeSha256 === request.scope.sha256 &&
    grant.workflowSha256 === context.workflowSha256 && stamp(grant.startsAt) <= description.startsAt &&
    record(grant.inputDigests) && (!inputDigests || scopeFingerprint(inputDigests) === scopeFingerprint(grant.inputDigests)) &&
    grant.dispatcherId === stage.dispatcherId && (grant.revision === context.revision || (!clarity && grant.revision === undefined)));
  const historicalContext = clarity ? {
    before: Math.min(matches.length === 1 ? stamp(matches[0].startsAt) : description.startsAt,
      request.dispatch ? stamp(hosted.dispatch?.created_at) : description.startsAt),
    currentRunId: request.dispatch?.runId,
    environmentId: hosted.environment?.id,
    certificationRows: completeInventory(hosted.histories.find(({ rule }) =>
      rule.workflow === clarityCertificationWorkflow)?.inventory, "workflow_runs"),
  } : undefined;
  const prerequisite = checkEvidence(description, hosted.predecessors, blockers, reviewerLogin, historicalContext);
  const details = {
    ...inputDetails,
    ...credentials.details,
    ...(prerequisite.missingPrerequisites.length ? { missingPrerequisites: prerequisite.missingPrerequisites } : {}),
  };
  if (needsNativeReview && (matches.length === 0 || (inputs && matches.length !== 1))) {
    blockers.push("preparatory_dispatch_unverified");
  }
  const window = approvalWindow(description);
  if (!request.dispatch && window === "too_late") blockers.push("approval_window_unavailable");
  if (blockers.length) return blocked(blockers, context, details);

  const approvalKey = scopeFingerprint({
    ...context, inputs, scope: request.scope, environmentId: hosted.environment.id, workflowId: hosted.workflow.id,
    identity: stage.identitySha256, setup: stage.setup.sha256, lease: stage.lease.id, protection: stage.protection,
    dispatcherId: stage.dispatcherId, slots: credentials.binding, prerequisites: prerequisite.binding,
    preparation: matches[0]?.sha256 ?? null,
  });
  const decision = { ...context, approvalKey, expiresAt: request.scope.endsAt };
  if (!request.dispatch) {
    return { ...decision, inputsSha256: scopeFingerprint(inputs),
      status: needsNativeReview ? "ready_to_queue" : "ready_for_dispatch_approval" };
  }
  if (!needsNativeReview) return blocked(["dispatch_already_recorded"], context);
  const status = checkExistingDispatch(description, hosted, approvalKey, window);
  const runUrl = "https://github.com/" + repository + "/actions/runs/" + request.dispatch.runId;
  if (status === "preparing") return { ...decision, status, runUrl };
  if (status === "awaiting_environment_review") return {
    ...decision, status, reviewUrl: runUrl,
    reviewKey: scopeFingerprint([approvalKey, request.dispatch.runId, 1, context.job, hosted.environment.id]),
  };
  const confirmedStatus = ["dispatch_completed", "dispatch_already_started", "qualification_failed",
    "protected_job_skipped", "approval_window_unavailable"];
  return blocked([status], context, confirmedStatus.includes(status) ? { runUrl } : {});
}
