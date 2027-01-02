import { requireD1ScheduleWindow } from "../application-persistence-staging.mjs";
import { requireQueueContinuationArtifacts } from "../background-job-delivery-staging-predecessor.mjs";
import {
  clarityPreparationArtifact, clarityWorkflows, parseClarityReconciliationEvidence, verifyClarityReconciliationRun,
} from "../clarity-staging.mjs";
import {
  clarityCertificationWorkflow, clarityPreflightWorkflow, manualHistoryTitles, manualStagingSource,
  parseManualPredecessorEvidence, selectedPredecessorWorkflow, verifyManualPredecessorRun,
  web3formsCertificationWorkflow,
} from "./manual-staging-evidence.mjs";
import { parseStagingReconciliationScope, reconciliationArtifactNames, requireOriginalDeployArtifacts,
  requireReconciliationArtifacts, requireStagingReview } from "../deployment-cloudflare-staging.mjs";
import { requireObservabilityStagingOrigin, selectObservabilityStagingArtifact } from "../observability-staging-worker.mjs";
import { isAnalyticsWorkersDevHostname, requireAnalyticsStagingOrigin } from "./analytics-staging-origin.mjs";

import { standingEnvironment, standingWorkflow } from "./clarity-standing-admission.mjs";
import { manualClarityQualification, web3formsQualification } from "./certification-qualification.mjs";

const shared = "test-deploy";
const integration = "integration-test-deploy";
const synthetic = "synthetic-client-staging";
const queue = "stateful-validation";
const d1 = "stateful-d1-validation-staging";
const deployment = "deployment-certification-staging";

const analytics = "analytics-certification.yml";
const observability = "observability-error-diagnostics-certification.yml";
const calendly = "booking-calendly-certification.yml";
const web3forms = web3formsCertificationWorkflow;
const queueExercise = "background-job-delivery-certification.yml";
const topology = "background-job-delivery-topology.yml";
const d1Baseline = "application-persistence-baseline.yml";
const d1Exercise = "application-persistence-certification.yml";
const combined = "deployment-cloudflare-certification.yml";
const deployJob = "verify-and-deploy";
const clarityPreflight = clarityPreflightWorkflow;

const withinProtection = reason => ({ jobs: [], reason });

// Keep required qualification independent of the hosted YAML that implements it.
export const liveTestRoutes = new Map([
  ["compatibility-proof.yml", shared, [deployJob], ["deploy", "recover"],
    withinProtection("The protected job owns the prepared deployment and recovery paths.")],
  [analytics, integration, ["certify"], ["exercise", "cleanup"],
    withinProtection("The protected analytics job owns the exact provider journey and cleanup."), true],
  [observability, integration, [deployJob], ["exercise", "cleanup", "reconcile", "baseline"],
    withinProtection("The protected job binds the retained Worker, provider checks and recovery."), true],
  [calendly, integration, [deployJob], ["exercise"], { split: false,
    scopes: ["contracts", "analytics", "contact", "booking-and-multilingual", "app-transitions", "foundation-optionals"] }],
  [web3forms, integration, [deployJob], ["exercise"], web3formsQualification],
  [clarityCertificationWorkflow, integration, [deployJob], ["exercise"], manualClarityQualification],
  [standingWorkflow, standingEnvironment, ["exercise", "verify-closure"], ["exercise"], { standing: true }],
  [clarityPreflight, integration, ["inspect-preflight"], ["inspect"],
    withinProtection("The diagnostic inspects the exact protected Worker and provider scope.")],
  ["synthetic-client-journey.yml", synthetic, [deployJob], ["exercise"],
    withinProtection("The protected job owns the synthetic candidate preparation and journey.")],
  [topology, queue, ["inspect-topology"], ["inspect"], withinProtection("The job inspects protected Queue topology.")],
  [queueExercise, queue, ["verify-and-exercise"], ["exercise"],
    withinProtection("The protected job verifies the Queue candidate and effects.")],
  ["background-job-delivery-continuation.yml", queue, ["continue-and-close"], ["continue"],
    withinProtection("Continuation reconciles protected Queue effects and closes the exact deployment.")],
  [d1Baseline, d1, ["bootstrap", "readback"], ["bootstrap", "readback"],
    withinProtection("The baseline and readback require the exact protected database.")],
  [d1Exercise, d1, [deployJob], ["exercise", "continue"],
    { jobs: [{ name: "qualify", steps: ["Verify the native scheduled witness and closed HTTP paths"] }] }],
  [combined, deployment, ["staging"], ["baseline", "exercise", "recover", "reconcile"],
    withinProtection("The protected job owns the release artifact and recovery of the exact provider resources."), true],
].map(([workflow, environment, jobs, cases, qualification, workflowMode = false]) =>
  [workflow, { environment, jobs, cases, qualification, workflowMode }]));

export const activeStatuses = ["queued", "requested", "waiting", "in_progress", "pending"];

const unsuccessful = ["failure", "cancelled", "timed_out"];
const recorded = ["success", ...unsuccessful];
const versionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const analyticsExerciseInput = "analytics_exercise_run_id";
const analyticsCleanupInput = "analytics_cleanup_run_id";
const retainedBaselineInputs = ["retained_authority_sha256", "retained_worker_sha256", "retained_version_sha256"];
const authorityInputs = ["authority_sha256", "expected_revision"];
const d1Inputs = [...authorityInputs, "scheduled_time_utc", "recovery_timestamp_utc",
  "recovery_bookmark_sha256", "recovery_reference_bookmark_sha256"];

const namedArtifacts = (...names) => names.map(name => ({ name }));
const analyticsWorker = revision => "analytics-certification-worker-identity-" + revision;
const analyticsSite = revision => "analytics-certification-site-identity-" + revision;
const observabilityIdentity = { name: "observability-staging-worker-identity" };
const calendlyArtifacts = [
  { name: "booking-calendly-parked-worker-identity" }, { name: "booking-calendly-staging-closure" },
];
const fixedCalendly = {
  workflow: calendly, id: 47917238124, revision: "80b0ae1cc489160694f57ce92223db3bf8fb37a9", strictAncestor: true,
  artifacts: calendlyArtifacts.map((artifact, index) => ({ ...artifact, id: [16107973993, 16107762964][index] })),
};
const calendlyRetry = {
  workflow: calendly, id: 47798686605, revision: "46bb563a465263915ed492207952743aa7f366a2",
  conclusions: ["failure"], strictAncestor: true,
  artifacts: calendlyArtifacts.map((artifact, index) => ({ ...artifact, id: [16053082036, 16052896278][index] })),
};
const fixedQueue = {
  workflow: queueExercise, id: 48022441116, revision: "b531e4546ed1c3d817cc3706e70d1ed2df558f42",
  conclusions: ["failure"], strictAncestor: true, createdAt: "2026-12-08T08:44:21Z",
  validateArtifactInventory: (artifacts, until) =>
    requireQueueContinuationArtifacts({ total_count: artifacts.length, artifacts }, until),
  bindEntireInventory: true,
};
const fixedD1 = [
  { workflow: d1Exercise, id: 48407624954, revision: "5f191a3b71bea86beb1173a0b73a3f5358d95ea7",
    conclusions: ["failure"], strictAncestor: true, createdAt: "2026-12-09T21:18:35Z",
    artifacts: [{ id: 16339409890, name: "application-persistence-staging" }] },
  { workflow: d1Exercise, id: 48427501816, revision: "302cb73c64f55e71e01526ced2a4a283b6d0fd42",
    conclusions: ["failure"], strictAncestor: true, skippedJob: deployJob },
];

function pairedAnalytics(inputs) {
  const exercise = Number(inputs[analyticsExerciseInput]);
  const cleanup = Number(inputs[analyticsCleanupInput]);
  if (!exercise || !cleanup || exercise === cleanup) return undefined;
  return {
    name: "analytics-closure", cleanupAfterExercise: true,
    runs: [
      { workflow: analytics, id: exercise, sharedArtifacts: [analyticsWorker],
        selectSharedArtifact: selectObservabilityStagingArtifact },
      { workflow: analytics, id: cleanup, artifacts: namedArtifacts("analytics-certification-cleanup-receipt") },
    ],
  };
}

function analyticsCase(mode, inputs, revision) {
  const { reuse_revision: reuse, exercise_revision: exercise, observability_cleanup_run_id: cleanup } = inputs;
  if (mode === "cleanup" ? !exercise || reuse || cleanup : exercise || reuse === revision || (cleanup && !reuse)) {
    return undefined;
  }
  if (!reuse && !exercise) return [{ name: "analytics-resource-state" }];
  const original = reuse ?? exercise;
  return [
    { name: reuse ? "analytics-retained" : "analytics-exercise", leaseContinuity: mode === "cleanup" ? "allowed" : undefined,
      runs: [{ workflow: analytics, revision: original, strictAncestor: Boolean(reuse), conclusions: recorded,
        sharedArtifacts: [analyticsWorker, analyticsSite] }] },
    ...(cleanup ? [{ name: "observability-closure",
      runs: [{ workflow: observability, id: Number(cleanup), artifacts: namedArtifacts("observability-staging-cleanup-identity") }] }] : []),
  ];
}

function observabilityCase(mode, inputs) {
  const { exercise_run_id: exercise, observability_cleanup_run_id: cleanup, observability_baseline_run_id: baseline,
    expected_parked_version: parked, expected_cleaned_version: cleaned } = inputs;
  const anyAnalytics = inputs[analyticsExerciseInput] || inputs[analyticsCleanupInput];
  if (mode === "exercise") {
    if (exercise || parked || cleaned || (baseline && cleanup) || ((baseline || cleanup) && anyAnalytics)) return undefined;
    if (baseline || cleanup) {
      const artifact = baseline ? "observability-staging-baseline-identity" : "observability-staging-cleanup-identity";
      return [{ name: "observability-closure",
        runs: [{ workflow: observability, id: Number(baseline ?? cleanup), artifacts: namedArtifacts(artifact) }] }];
    }
    const pair = pairedAnalytics(inputs);
    return pair && [pair];
  }
  if (!exercise || anyAnalytics || baseline) return undefined;
  const original = { workflow: observability, id: Number(exercise), conclusions: recorded, artifacts: [observabilityIdentity] };
  if (mode === "cleanup") {
    return !cleanup && !parked && !cleaned ? [{ name: "observability-exercise", runs: [original], leaseContinuity: "allowed" }] : undefined;
  }
  const versionInput = mode === "baseline" ? "expected_parked_version" : "expected_cleaned_version";
  if (!cleanup || cleanup === exercise || !versionId.test(inputs[versionInput] ?? "") ||
      (mode === "baseline" ? cleaned : parked)) return undefined;
  return [{ name: "observability-recovery", leaseContinuity: "allowed", cleanupAfterExercise: true, bind: [versionInput],
    runs: [original, { workflow: observability, id: Number(cleanup), conclusions: unsuccessful,
      artifacts: namedArtifacts("observability-staging-recovery-evidence") }] }];
}

function calendlyCase(inputs) {
  const previous = Number(inputs.calendly_closed_run_id);
  if (previous && (previous !== calendlyRetry.id || inputs[analyticsExerciseInput] || inputs[analyticsCleanupInput])) return undefined;
  const closure = previous
    ? { name: "calendly-closure", leaseContinuity: "allowed", runs: [calendlyRetry] }
    : pairedAnalytics(inputs);
  return closure && [closure, { name: "calendly-event" }];
}

function d1Case(mode, inputs, times) {
  const retained = inputs.retained_migration_run_id;
  const scheduled = Date.parse(inputs.scheduled_time_utc);
  const recovery = Date.parse(inputs.recovery_timestamp_utc);
  const minute = 60_000;
  if ((mode === "continue" ? retained !== String(fixedD1[0].id) : retained !== undefined) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/u.test(inputs.scheduled_time_utc) ||
      !Number.isFinite(scheduled) || new Date(scheduled).toISOString() !== inputs.scheduled_time_utc ||
      !(Number.isFinite(recovery) && new Date(recovery).toISOString() === inputs.recovery_timestamp_utc &&
        scheduled + 17 * minute <= times.endsAt && recovery < times.now &&
        scheduled + 17 * minute < recovery + 7 * 24 * 60 * minute)) return undefined;
  return [{ name: "d1-custody", bind: retained ? [...d1Inputs, "retained_migration_run_id"] : d1Inputs },
    ...(retained ? [{ name: "d1-retained-migration", runs: fixedD1, leaseContinuity: "required",
      custodyRunId: Number(retained) }] : [])];
}

function deploymentCase(mode, inputs, revision) {
  const baseline = Number(inputs.baseline_run_id);
  const exercise = Number(inputs.exercise_run_id);
  const exerciseFields = ["exercise_attempt_sha256", "exercise_confirmation_sha256", "exercise_park_confirmation_sha256",
    "exercise_effects_sha256"].filter(name => inputs[name]);
  if (mode === "baseline" ? baseline || inputs.baseline_receipt_sha256 : !baseline || !inputs.baseline_receipt_sha256) {
    return undefined;
  }
  const continuation = mode === "recover" || mode === "reconcile";
  if (continuation ? !(exercise > baseline && inputs.exercise_attempt_sha256) : exercise || exerciseFields.length) {
    return undefined;
  }
  let priorRevision = revision;
  let priorApproval = inputs.authority_sha256;
  let dispatchWindow;
  if (mode === "reconcile") {
    if (!inputs.exercise_confirmation_sha256 || !inputs.exercise_effects_sha256 || inputs.exercise_park_confirmation_sha256) return undefined;
    try {
      const scope = parseStagingReconciliationScope(inputs.reconciliation_scope);
      if (scope.originalRevision === revision) return undefined;
      priorRevision = scope.originalRevision;
      priorApproval = scope.originalApproval;
      dispatchWindow = { startsAt: Date.parse(scope.originalWindowStart), endsAt: Date.parse(scope.originalWindowEnd) };
      exerciseFields.push("reconciliation_scope");
    } catch {
      return undefined;
    }
  } else if (inputs.reconciliation_scope) {
    return undefined;
  }
  const requirements = [{ name: "deployment-authority", bind: authorityInputs }];
  if (baseline) requirements.push({ name: "deployment-baseline", bind: ["baseline_receipt_sha256"], leaseContinuity: mode === "exercise" ? "required" : undefined,
    runs: [{ workflow: combined, id: baseline, revision: priorRevision, title: deploymentTitle("baseline", priorApproval),
      validateReview: requireStagingReview, dispatchWindow,
      artifacts: namedArtifacts("deployment-" + baseline + "-baseline-confirmation") }] });
  if (exercise) {
    const reconcile = mode === "reconcile";
    const names = reconcile ? reconciliationArtifactNames : ["deploy-intent",
      ...(inputs.exercise_confirmation_sha256 ? ["deploy-confirmation"] : []),
      ...(inputs.exercise_park_confirmation_sha256 ? ["park-confirmation"] : []),
      ...(inputs.exercise_effects_sha256 ? ["effects"] : [])];
    requirements.push({ name: "deployment-recovery", bind: exerciseFields, leaseContinuity: "required",
      runs: [{ workflow: combined, id: exercise, revision: priorRevision, conclusions: reconcile ? ["failure"] : recorded,
        title: deploymentTitle("exercise", priorApproval), validateReview: requireStagingReview, dispatchWindow,
        artifacts: namedArtifacts(...names.map(name => "deployment-" + exercise + "-" + name)),
        validateArtifactInventory: artifacts => reconcile ? requireReconciliationArtifacts(artifacts, String(exercise)) :
          requireOriginalDeployArtifacts(artifacts, String(exercise), inputs.exercise_confirmation_sha256),
      }] });
  }
  return requirements;
}

function requireExactArchives(inventory, artifacts) {
  for (const { id, name, digest } of artifacts) {
    const matching = inventory.filter(item => item?.id === id || item?.name === name);
    if (matching.length !== 1 || matching[0].id !== id || matching[0].name !== name || matching[0].digest !== digest) {
      throw new Error("STAGING_ARCHIVE_BINDING_INVALID");
    }
  }
}

function manualClosureRequirement(consumer, producer, inputs, descriptor) {
  const source = manualStagingSource(producer);
  const artifacts = [descriptor.parkedArtifact, descriptor.closureArtifact].map(({ id, sha256 }, index) =>
    ({ id, name: source.artifacts[index], digest: "sha256:" + sha256 }));
  const bind = ["scope_sha256", "predecessor_evidence"];
  if (Object.hasOwn(inputs, "predecessor_workflow")) bind.push("predecessor_workflow");
  if ((consumer === web3forms || producer === web3forms) && Object.hasOwn(inputs, "allow_same_revision")) {
    bind.push("allow_same_revision");
  }
  return {
    name: source.prerequisite, bind,
    runs: [{
      workflow: producer, id: descriptor.runId, revision: descriptor.headSha, manualPredecessor: true,
      conclusions: ["success", "failure"], strictAncestor: inputs.allow_same_revision !== true, artifacts,
      validateArtifactInventory(inventory) {
        requireExactArchives(inventory, artifacts);
      },
      validateHistoricalRun(item, context) {
        verifyManualPredecessorRun(item, { ...context, consumer, descriptor, allowSameRevision: inputs.allow_same_revision }, producer);
      },
    }],
  };
}

function scopedWeb3FormsCase(inputs, { scopeSha256 }) {
  if (inputs.scope_sha256 !== scopeSha256) return undefined;
  try {
    const producer = selectedPredecessorWorkflow(inputs.predecessor_workflow, web3forms);
    const descriptor = parseManualPredecessorEvidence(inputs.predecessor_evidence, web3forms);
    return [manualClosureRequirement(web3forms, producer, inputs, descriptor), { name: "web3forms-form" }];
  } catch {
    return undefined;
  }
}

function clarityCase(workflow, mode, inputs, { scopeSha256, revision }) {
  if (inputs.scope_sha256 !== scopeSha256 || !/^[a-f0-9]{64}$/u.test(inputs.scope_sha256 ?? "") ||
      typeof inputs.allow_same_revision !== "boolean" ||
      (inputs.inspect_provider_tag === true && inputs.inspect_application_documents === true) ||
      (inputs.inspect_worker_trace !== undefined && (mode !== "inspect" || typeof inputs.inspect_worker_trace !== "boolean")) ||
      (inputs.inspect_worker_trace === true &&
        (inputs.inspect_application_documents !== true || inputs.inspect_provider_tag !== false))) return undefined;
  let descriptor;
  let reconciliation;
  let producer;
  try {
    descriptor = parseManualPredecessorEvidence(inputs.predecessor_evidence, workflow);
    producer = selectedPredecessorWorkflow(inputs.predecessor_workflow, workflow);
    reconciliation = parseClarityReconciliationEvidence(inputs.reconciliation_evidence,
      inputs.predecessor_evidence, revision, inputs.allow_same_revision);
  } catch {
    return undefined;
  }
  if (reconciliation && (mode !== "exercise" || producer !== clarityCertificationWorkflow)) return undefined;
  const requirements = [manualClosureRequirement(workflow, producer, inputs, descriptor)];
  if (reconciliation) {
    const { runId, headSha, preparationArtifact: { id, sha256 } } = reconciliation;
    const prepared = [{ id, name: clarityPreparationArtifact, digest: "sha256:" + sha256 }];
    requirements.push({
      name: "clarity-reconciliation",
      bind: ["scope_sha256", "reconciliation_evidence"],
      leaseContinuity: "required",
      custodyRunId: runId,
      runs: [{
        workflow: clarityCertificationWorkflow, id: runId, revision: headSha, strictAncestor: true,
        conclusions: ["failure"], artifacts: prepared,
        validateArtifactInventory(inventory) { requireExactArchives(inventory, prepared); },
        validateHistoricalRun(item, context) { verifyClarityReconciliationRun(item, { ...context, reconciliation }); },
      }],
    });
  }
  if (mode === "exercise" || inputs.inspect_provider_tag === true) requirements.push({ name: "clarity-settings" });
  return requirements;
}

export function liveTestCase(workflow, mode, inputs, times) {
  let requirements;
  switch (workflow) {
    case "compatibility-proof.yml":
      requirements = mode === "recover"
        ? [{ name: "compatibility-recovery", leaseContinuity: "allowed", runs: [{ workflow, conclusions: recorded }] }]
        : [{ name: "compatibility-baseline" }];
      break;
    case analytics:
      requirements = analyticsCase(mode, inputs, times.revision);
      break;
    case observability:
      requirements = observabilityCase(mode, inputs);
      break;
    case calendly:
      requirements = calendlyCase(inputs);
      break;
    case web3forms: {
      const { allow_same_revision: allowSameRevision } = inputs;
      if (allowSameRevision !== undefined && typeof allowSameRevision !== "boolean") return undefined;
      const scoped = allowSameRevision === true ||
        ["scope_sha256", "predecessor_evidence", "predecessor_workflow"].some(name => Object.hasOwn(inputs, name));
      requirements = scoped
        ? scopedWeb3FormsCase(inputs, times)
        : [{ name: "calendly-closure", runs: [fixedCalendly] }, { name: "web3forms-form" }];
      break;
    }
    case clarityCertificationWorkflow:
    case clarityPreflight:
      requirements = clarityCase(workflow, mode, inputs, times);
      break;
    case "synthetic-client-journey.yml":
      if (!/^[a-f0-9]{32}$/u.test(inputs.cloudflare_web_analytics_site_token)) return undefined;
      requirements = [{ name: "synthetic-target", bind: ["cloudflare_web_analytics_site_token"] }];
      break;
    case topology: {
      const { published_worker_sha256: worker, published_version_sha256: version } = inputs;
      if (Boolean(worker) !== Boolean(version)) return undefined;
      requirements = [{ name: "queue-custody" }];
      if (worker) requirements.push({ name: "queue-published", bind: ["published_worker_sha256", "published_version_sha256"],
        leaseContinuity: "required", runs: [{ workflow: queueExercise, conclusions: unsuccessful,
          artifacts: namedArtifacts("queue-staging-provider-evidence") }] });
      break;
    }
    case queueExercise:
    case "background-job-delivery-continuation.yml":
      if (inputs.job_retention_reviewed !== true || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu.test(inputs.inspection_owner ?? "")) {
        return undefined;
      }
      requirements = [{ name: "queue-custody" }, mode === "continue"
        ? { name: "queue-continuation", leaseContinuity: "required", bind: ["inspection_owner"], runs: [fixedQueue] }
        : { name: "queue-topology", bind: ["inspection_owner"], runs: [{ workflow: topology }] }];
      break;
    case d1Baseline:
      if (mode === "bootstrap" ? retainedBaselineInputs.some(name => inputs[name]) : !retainedBaselineInputs.every(name => inputs[name])) {
        return undefined;
      }
      requirements = mode === "bootstrap"
        ? [{ name: "d1-provisioning", bind: authorityInputs }]
        : [{ name: "d1-retained-baseline", bind: [...authorityInputs, ...retainedBaselineInputs] }];
      break;
    case d1Exercise:
      requirements = d1Case(mode, inputs, times);
      break;
    case combined:
      requirements = deploymentCase(mode, inputs, times.revision);
      break;
    default:
      return undefined;
  }
  return requirements && { requirements };
}

function deploymentTitle(mode, authority) {
  return "Cloudflare staging " + mode + " " + authority;
}

// The owning runners refuse duplicate dispatches even if the other run has completed.
export function scopedManualRoute(workflow, inputs) {
  return clarityWorkflows.includes(workflow) || (workflow === web3forms && inputs?.scope_sha256 !== undefined);
}

export function runHistories({ context, request, inputs }) {
  const { workflow, case: mode, revision } = context;
  const current = request.dispatch ? [{ id: request.dispatch.runId, revision }] : [];
  if (workflow === d1Baseline || workflow === d1Exercise) {
    const history = [{ workflow, query: { head_sha: revision }, expected: current }];
    if (workflow === d1Exercise && mode === "continue") history.push({ workflow,
      query: { branch: "main", created: ">=" + fixedD1[0].createdAt }, expected: [...fixedD1, ...current] });
    return history;
  }
  if (workflow === "background-job-delivery-continuation.yml") {
    return [
      { workflow: queueExercise, query: { branch: "main", created: ">=" + fixedQueue.createdAt }, expected: [fixedQueue] },
      { workflow, query: { branch: "main" }, expected: current },
    ];
  }
  if (scopedManualRoute(workflow, inputs)) return manualHistoryTitles(workflow, inputs.scope_sha256).map(rule => ({
    ...rule, query: { head_sha: revision }, expected: rule.workflow === workflow ? current : [],
  }));
  if (workflow === combined) return [{
    workflow, query: { head_sha: revision, created: request.scope.startsAt + ".." + request.scope.endsAt },
    title: deploymentTitle(mode, inputs.authority_sha256), expected: current,
  }];
  return [];
}

export function approvalWindow({ context, inputs, now, endsAt }) {
  const minute = 60_000;
  if (context.environment === deployment && context.case !== "recover") {
    // Allow for runner setup and the exercise build before the native containment check.
    const preparationMinutes = context.case === "baseline" ? 2 : 10;
    if (now + (15 + preparationMinutes) * minute > endsAt) return "too_late";
  }
  if (context.workflow !== d1Exercise || !inputs) return "open";
  const epoch = Date.parse(inputs.scheduled_time_utc);
  // Allow five minutes for the protected runner to prepare and deploy within its 20-minute floor.
  if (epoch - now < (20 + 5) * minute) return "too_late";
  try {
    // The soonest the protected job can start is after this review.
    requireD1ScheduleWindow({ epoch }, { now, startedAt: now, arming: false });
    return "open";
  } catch {
    return "early";
  }
}

export function stagingConfigurationMatches(description, values, environment) {
  const { context, startsAt, endsAt } = description;
  if (context.environment === queue) {
    const ids = [values.get("QUEUE_STAGING_PRIMARY_ID"), values.get("QUEUE_STAGING_DEAD_LETTER_ID")];
    return ids.every(value => typeof value === "string" && /^[0-9a-f]{32}$/u.test(value)) && ids[0] !== ids[1];
  }
  if (context.environment === deployment) {
    const window = [values.get("STAGING_WINDOW_START"), values.get("STAGING_WINDOW_END")];
    const reviewer = environment.protection_rules?.find(rule => rule?.type === "required_reviewers")
      ?.reviewers?.find(entry => entry?.reviewer?.id === description.stage.protection?.reviewerId)?.reviewer?.login;
    const configuredReviewer = values.get("STAGING_REVIEWER");
    const validWindow = [startsAt, endsAt].every((instant, index) =>
      instant % 1_000 === 0 && window[index] === new Date(instant).toISOString().replace(/\.000Z$/u, "Z"));
    return validWindow &&
      /^[a-f0-9]{64}$/u.test(values.get("STAGING_FRESH_RESOURCES_SHA256") ?? "") &&
      typeof description.stage.dispatcherLogin === "string" &&
      /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu.test(description.stage.dispatcherLogin) &&
      values.get("STAGING_DISPATCHER")?.toLowerCase() === description.stage.dispatcherLogin.toLowerCase() &&
      typeof reviewer === "string" && typeof configuredReviewer === "string" &&
      configuredReviewer.toLowerCase() === reviewer.toLowerCase() &&
      values.get("STAGING_NATIVE_DEPLOYMENT_REVIEWED") === "true";
  }
  if (context.environment === shared || context.environment === synthetic) {
    const origin = values.get("DEPLOY_URL");
    if (context.environment === shared) {
      const target = URL.parse(origin ?? "");
      const workersDev = /^test-deploy\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/u;
      if (target?.protocol === "https:" && target.port === "" && origin === target.origin &&
          workersDev.test(target.hostname)) return true;
    }
    try {
      return !isAnalyticsWorkersDevHostname(requireAnalyticsStagingOrigin(origin).hostname);
    } catch {
      return false;
    }
  }
  if (context.environment === integration) {
    try {
      const usesAnalyticsOrigin = context.workflow === analytics && !description.inputs?.observability_cleanup_run_id;
      const check = usesAnalyticsOrigin ? requireAnalyticsStagingOrigin : requireObservabilityStagingOrigin;
      const { hostname } = check(values.get("DEPLOY_URL"));
      const validClarity = /^[a-z0-9]{8,32}$/u.test(values.get("MICROSOFT_CLARITY_PROJECT_ID") ?? "");
      if (context.workflow === clarityCertificationWorkflow ||
          (context.workflow === clarityPreflight && description.inputs?.inspect_provider_tag === true)) return validClarity;
      if (context.workflow === analytics && context.case === "exercise") {
        return /^G-[A-Z0-9]{6,20}$/u.test(values.get("GOOGLE_ANALYTICS_MEASUREMENT_ID") ?? "") &&
          /^[A-Za-z0-9_-]{16,128}$/u.test(values.get("GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN") ?? "") &&
          (isAnalyticsWorkersDevHostname(hostname) || validClarity);
      }
    } catch {
      return false;
    }
  }
  return true;
}

const access = ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"];
const analyticsBuild = ["GOOGLE_ANALYTICS_MEASUREMENT_ID", "GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN", "MICROSOFT_CLARITY_PROJECT_ID"];
const betterStack = ["BETTER_STACK_INGESTING_HOST", "BETTER_STACK_SOURCE_TOKEN"];

export function requiredHostedSlots(workflow, mode, references, slotValues, inputs) {
  if (workflow === clarityPreflight) {
    return {
      secrets: inputs?.inspect_application_documents === true ? references.secrets : references.secrets.filter(name => !access.includes(name)),
      variables: inputs?.inspect_provider_tag === true ? references.variables :
        references.variables.filter(name => name !== "MICROSOFT_CLARITY_PROJECT_ID"),
    };
  }
  if (workflow === analytics) {
    let omitted = [];
    if (mode === "cleanup") omitted = analyticsBuild;
    else {
      try {
        if (isAnalyticsWorkersDevHostname(new URL(slotValues.get("DEPLOY_URL")).hostname)) omitted = ["MICROSOFT_CLARITY_PROJECT_ID"];
      } catch {
        // The required DEPLOY_URL metadata check supplies the blocker.
      }
    }
    return { secrets: mode === "cleanup" ? references.secrets.filter(name => !access.includes(name)) : references.secrets,
      variables: references.variables.filter(name => !omitted.includes(name)) };
  }
  if (workflow === observability && mode !== "exercise") {
    return { ...references, secrets: references.secrets.filter(name => !access.includes(name) && !betterStack.includes(name)) };
  }
  if (workflow === combined && mode !== "exercise") {
    return { ...references, secrets: references.secrets.filter(name => !access.includes(name)) };
  }
  return references;
}

export const allowedStagingSlots = {
  [shared]: {
    secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", ...betterStack, "WEB3FORMS_ACCESS_KEY"],
    variables: ["DEPLOY_URL"],
  },
  [integration]: {
    secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN", "CLOUDFLARE_WEB_ANALYTICS_API_TOKEN",
      "CALENDLY_TEST_URL", ...access, ...betterStack],
    variables: ["DEPLOY_URL", ...analyticsBuild],
  },
  [synthetic]: {
    secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", ...access],
    variables: ["DEPLOY_URL"],
  },
  [queue]: {
    secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_QUEUE_STAGING_API_TOKEN"],
    variables: ["QUEUE_STAGING_PRIMARY_ID", "QUEUE_STAGING_DEAD_LETTER_ID"],
  },
  [d1]: {
    secrets: ["D1_STAGING_ACCOUNT_ID", "D1_STAGING_ORIGIN", "D1_WORKER_TOKEN", "D1_WORKER_READ_TOKEN",
      "D1_DATABASE_TOKEN", "D1_BASELINE_DEPLOYMENT_ID", "D1_BASELINE_VERSION_ID", "D1_STAGING_DATABASE_ID"],
    variables: [],
  },
  [deployment]: {
    secrets: ["STAGING_ACCOUNT_ID", "STAGING_ORIGIN", "STAGING_DATABASE_ID", "STAGING_PRIMARY_QUEUE_ID",
      "STAGING_DEAD_LETTER_QUEUE_ID", "STAGING_CLOUDFLARE_READ_TOKEN", "STAGING_CLOUDFLARE_WRITE_TOKEN", ...access],
    variables: ["STAGING_WINDOW_START", "STAGING_WINDOW_END", "STAGING_FRESH_RESOURCES_SHA256", "STAGING_DISPATCHER",
      "STAGING_REVIEWER", "STAGING_NATIVE_DEPLOYMENT_REVIEWED"],
  },
};
