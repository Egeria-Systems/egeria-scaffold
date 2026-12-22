import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, mkdtempSync, openSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { generatedFixtureContracts, projectFixedVerificationEvidence } from "./verify-generated-skeletons.mjs";

const fixedRootGroup = "verify:generated-skeletons";
const fixedVisualScript = "verify:generated-visuals";
const fixedVisualFixtures = ["app", "portfolio-calendly", "portfolio", "site"];
const fixtureNames = new Set(generatedFixtureContracts.map(({ identifier }) => identifier));
const fixedReceiptLineLimit = 1024 * 1024;

const requiredGroups = [
  "test:constitution", "test:package-boundaries", "build:builder",
  "test:synthetic-client-journey", "test:generated-fixtures", "test:packages",
  "lint:builder", "typecheck:builder", "test:cli", "test:builder-core",
  fixedRootGroup, "test:capability-certification",
  "check:capability-certification", "test:generated-jobs", "changeset:status",
];

export function allRequiredPassed(results) {
  return results.length === requiredGroups.length &&
    new Set(results.map(result => result.group)).size === requiredGroups.length &&
    results.every(result => requiredGroups.includes(result.group) && result.status === "passed");
}

const manifestDigestFields = [
  "trackedFilesSha256", "untrackedFilesSha256", "fixedRootsSha256", "producerSha256", "testSourcesSha256",
  "dependencyGraphsSha256", "lockfilesSha256", "patchesSha256", "generatedControlsSha256", "upstreamOutputsSha256",
  "toolchainSha256", "platformSha256", "configurationSha256", "verificationPolicySha256", "expectedFixedSha256",
];
const manifestFields = [
  "base", "head", "testedTree", ...manifestDigestFields, "command", "fixedCommand", "mode", "selection",
];
const fixedCaseOperations = new Set([
  "unit-tests", "component-tests", "deployment-contracts", "worker-integration", "binding-integration",
  "transport-contracts", "browser-development", "browser-preview",
]);
const fixedCaseLimit = 10000;
const priorAttemptFields = ["attemptId", "manifest", "journal", "terminal", "fixedReceipts"];
const advisoryFields = ["execution", "currentManifest", "expectedFixed", "priorAttempt", "admittedPrior", "freshness", "evaluatedAt"];
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const gitIdentity = value => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const observationTime = value => Number.isSafeInteger(value) && value >= 0;

function exactRecord(value, fields) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === fields.length &&
    fields.every(field => descriptors[field]?.enumerable === true && Object.hasOwn(descriptors[field], "value"));
}

// Digest only bounded ordinary JSON data. Accessors, custom serializers, sparse
// arrays and non-JSON values cannot substitute data behind an admitted digest.
function plainJson(value, depth = 0) {
  if (depth > 12) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object" || (Array.isArray(value) && value.length > fixedCaseLimit)) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const validData = descriptor => descriptor?.enumerable === true && Object.hasOwn(descriptor, "value") &&
    plainJson(descriptor.value, depth + 1);
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || keys.length !== value.length + 1) return false;
    for (let index = 0; index < value.length; index++) {
      if (!validData(descriptors[index])) return false;
    }
    return true;
  }
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    keys.every(key => typeof key === "string" && validData(descriptors[key]));
}

function digestJson(value) {
  try {
    return plainJson(value) ? createHash("sha256").update(JSON.stringify(value)).digest("hex") : undefined;
  } catch { return undefined; }
}

function completeManifest(manifest) {
  return exactRecord(manifest, manifestFields) &&
    ["base", "head", "testedTree"].every(field => gitIdentity(manifest[field])) &&
    manifestDigestFields.every(field => digest(manifest[field])) &&
    manifest.command === "verify:builder-kernel" && ["ordinary", "fixed-visuals"].includes(manifest.mode) &&
    manifest.fixedCommand === (manifest.mode === "ordinary" ? fixedRootGroup : fixedVisualScript) &&
    ["complete", "partial"].includes(manifest.selection);
}

function compareManifestInputs(current, previous) {
  if (!completeManifest(current) || !completeManifest(previous)) return "unproven";
  return manifestFields.every(field => current[field] === previous[field]) ? "match" : "miss";
}

function bindingExecution(requirement) {
  if (!plainJson(requirement)) return undefined;
  if (exactRecord(requirement, ["kind"]) && requirement.kind === "full") return requiredGroups.map(() => "full");
  if (!exactRecord(requirement, ["kind", "groups"]) || requirement.kind !== "scoped" ||
    !Array.isArray(requirement.groups) || requirement.groups.length !== requiredGroups.length) return undefined;
  const choices = new Map();
  for (const row of requirement.groups) {
    if (!exactRecord(row, ["group", "execution"]) || !requiredGroups.includes(row.group) || choices.has(row.group) ||
      !["run", "outside scope"].includes(row.execution)) return undefined;
    choices.set(row.group, row.execution);
  }
  return requiredGroups.map(group => choices.get(group));
}

const concern = (prediction, reason) => ({ prediction, reason });

function priorJournalConcern(journal, terminal, evaluatedAt) {
  if (!exactRecord(terminal, ["rawSha256", "exitCode", "signal", "capture", "cleanup", "startedAt", "completedAt"]) ||
    !digest(terminal.rawSha256) || terminal.capture !== "complete" || !observationTime(terminal.startedAt) ||
    !observationTime(terminal.completedAt) || terminal.completedAt < terminal.startedAt ||
    (observationTime(evaluatedAt) && terminal.completedAt > evaluatedAt)) return concern("unproven", "terminal-unproven");
  if ([130, 143].includes(terminal.exitCode) || ["SIGINT", "SIGTERM", "SIGKILL"].includes(terminal.signal)) return concern("miss", "prior-cancelled");
  if (terminal.signal !== null || ![0, 1].includes(terminal.exitCode)) return concern("unproven", "terminal-unproven");
  if (terminal.cleanup !== "confirmed") return concern("unproven", "cleanup-unconfirmed");
  if (!exactRecord(journal, ["rawSha256", "state", "rows"]) || !digest(journal.rawSha256) ||
    journal.state !== "complete" || !Array.isArray(journal.rows) || journal.rows.length !== requiredGroups.length) {
    return concern("unproven", "journal-unproven");
  }
  for (const [index, group] of requiredGroups.entries()) {
    const row = journal.rows[index];
    if (!exactRecord(row, ["group", "status", "mode", "capture", "cleanup", "receiptSha256"]) ||
      row.group !== group || !["passed", "failed", "blocked"].includes(row.status) || row.capture !== "complete" ||
      row.mode !== (group === fixedRootGroup ? "ordinary" : null) ||
      (group !== fixedRootGroup && row.receiptSha256 !== null)) return concern("unproven", "journal-unproven");
    if (row.cleanup !== "confirmed") return concern("unproven", "cleanup-unconfirmed");
  }
  const expectedExit = journal.rows.every(row => row.status === "passed") ? 0 : 1;
  if (terminal.exitCode !== expectedExit) return concern("unproven", "terminal-unproven");
  const fixed = journal.rows.find(row => row.group === fixedRootGroup);
  if (fixed.status !== "passed") return concern("miss", "prior-fixed-failed");
  if (!digest(fixed.receiptSha256)) return concern("unproven", "fixed-receipt-unproven");
  return undefined;
}

function admittedPriorMatches(prior, admission) {
  const fields = ["attemptId", "manifestSha256", "journalSha256", "terminalSha256", "fixedReceiptsSha256"];
  if (!exactRecord(admission, fields) || admission.attemptId !== prior.attemptId ||
    !fields.every(field => digest(admission[field]))) return false;
  const identities = {
    attemptId: prior.attemptId,
    manifestSha256: digestJson(prior.manifest),
    journalSha256: digestJson(prior.journal),
    terminalSha256: digestJson(prior.terminal),
    fixedReceiptsSha256: digestJson(prior.fixedReceipts),
  };
  return Object.entries(identities).every(([field, identity]) => digest(identity) && admission[field] === identity);
}

function expectedInventoryMatches(expected, manifest, evidence) {
  if (digestJson(expected) !== manifest.expectedFixedSha256 ||
    !exactRecord(expected, ["fixtures", "operations", "cases", "security"]) ||
    !Array.isArray(expected.fixtures) || expected.fixtures.length !== evidence.fixtures.length ||
    !evidence.fixtures.every((fixture, index) => expected.fixtures[index] === fixture) ||
    !Array.isArray(expected.operations) || expected.operations.length !== evidence.timings.length ||
    !evidence.timings.every(({ fixture, operation, disposition }, index) => {
      const entry = expected.operations[index];
      return exactRecord(entry, ["fixture", "operation", "disposition"]) &&
        entry.fixture === fixture && entry.operation === operation && entry.disposition === disposition;
    })) return false;
  return true;
}

const caseFields = [
  "fixture", "operation", "projectSha256", "caseSha256", "producerSha256", "disposition", "skipReasonSha256",
];
const caseLane = ({ fixture, operation }) => fixture + "/" + operation;
const caseIdentity = entry => caseLane(entry) + "/" + entry.projectSha256 + "/" + entry.caseSha256;

function indexedCases(entries, lanes, actual) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > fixedCaseLimit) return undefined;
  const fields = actual ? [...caseFields, "receiptSha256"] : caseFields;
  const dispositions = actual ? ["passed", "skipped", "failed", "flaky", "cancelled"] : ["passed", "skipped"];
  const indexed = new Map();
  for (const entry of entries) {
    if (!exactRecord(entry, fields) || !fixtureNames.has(entry.fixture) || !fixedCaseOperations.has(entry.operation) ||
      !lanes.has(caseLane(entry)) || !digest(entry.projectSha256) ||
      !digest(entry.caseSha256) || !digest(entry.producerSha256) || !dispositions.includes(entry.disposition) ||
      (entry.disposition === "skipped" ? !digest(entry.skipReasonSha256) : entry.skipReasonSha256 !== null) ||
      (actual && !digest(entry.receiptSha256))) return undefined;
    const identity = caseIdentity(entry);
    if (indexed.has(identity)) return undefined;
    indexed.set(identity, entry);
  }
  return indexed;
}

function caseConcern(expected, actual, operations) {
  const lanes = new Set(operations.filter(entry => entry.disposition === "passed" && fixedCaseOperations.has(entry.operation)).map(caseLane));
  const expectedCases = indexedCases(expected, lanes, false);
  if (!expectedCases || new Set([...expectedCases.values()].map(caseLane)).size !== lanes.size) {
    return concern("unproven", "expected-cases-unproven");
  }
  const actualCases = indexedCases(actual, lanes, true);
  if (!actualCases || actualCases.size !== expectedCases.size) return concern("unproven", "case-outcomes-unproven");
  for (const [identity, required] of expectedCases) {
    const observed = actualCases.get(identity);
    if (!observed || observed.producerSha256 !== required.producerSha256) return concern("miss", "case-identity-mismatch");
    if (observed.disposition !== required.disposition || observed.skipReasonSha256 !== required.skipReasonSha256) {
      return concern("miss", "case-outcome-mismatch");
    }
  }
  return undefined;
}

function securityRecords(entries, fixtures, kind) {
  const common = ["fixture", "graphSha256", "policySha256", "observedAt", "receiptSha256", "status"];
  const audit = kind === "audit";
  const fields = audit ? [...common, "rawExitCode", "thresholdExitCode", "artifactDirectory"] : [...common, "exitCode"];
  if (!Array.isArray(entries) || entries.length !== fixtures.length) return undefined;
  for (const [index, fixture] of fixtures.entries()) {
    const entry = entries[index];
    if (!exactRecord(entry, fields) || entry.fixture !== fixture || !digest(entry.graphSha256) ||
      !digest(entry.policySha256) || !digest(entry.receiptSha256) || !observationTime(entry.observedAt) ||
      !["passed", "failed", "refused"].includes(entry.status)) return undefined;
    if (audit) {
      if (!Number.isSafeInteger(entry.rawExitCode) || !Number.isSafeInteger(entry.thresholdExitCode) ||
        typeof entry.artifactDirectory !== "string" || !/^audit-[a-z0-9]{6}$/iu.test(entry.artifactDirectory)) return undefined;
    } else if (!Number.isSafeInteger(entry.exitCode)) return undefined;
  }
  return entries;
}

function freshnessRecords(entries, fixtures) {
  const fields = ["fixture", "graphSha256", "policySha256", "receiptSha256", "ownerPolicySha256", "validThrough"];
  if (!Array.isArray(entries) || entries.length !== fixtures.length) return undefined;
  for (const [index, fixture] of fixtures.entries()) {
    const entry = entries[index];
    if (!exactRecord(entry, fields) || entry.fixture !== fixture ||
      !["graphSha256", "policySha256", "receiptSha256", "ownerPolicySha256"].every(field => digest(entry[field])) ||
      !observationTime(entry.validThrough)) return undefined;
  }
  return entries;
}

function securityConcern(kind, expected, records, grants, auditProjection, terminal, evaluatedAt) {
  const audit = kind === "audit";
  if (!records) return concern("unproven", kind + "-receipt-unproven");
  const policy = audit ? "auditPolicySha256" : "signaturePolicySha256";
  if (!expected || !expected.every(entry => digest(entry.graphSha256) && digest(entry[policy]))) {
    return concern("unproven", kind + "-policy-unproven");
  }
  const validEvaluationTime = observationTime(evaluatedAt);
  let missingFreshness = !grants || !validEvaluationTime;
  let expired = false;
  for (const [index, entry] of records.entries()) {
    if (entry.observedAt < terminal.startedAt || entry.observedAt > terminal.completedAt) {
      return concern("unproven", kind + "-receipt-unproven");
    }
    if (entry.graphSha256 !== expected[index].graphSha256 || entry.policySha256 !== expected[index][policy]) {
      return concern("miss", kind + "-identity-mismatch");
    }
    const outcomePassed = entry.status === "passed" && (audit
      ? [0, 1].includes(entry.rawExitCode) && entry.thresholdExitCode === 0 &&
        entry.rawExitCode === auditProjection[index].rawExitCode && entry.thresholdExitCode === auditProjection[index].thresholdExitCode &&
        entry.artifactDirectory === auditProjection[index].artifactDirectory
      : entry.exitCode === 0);
    if (!outcomePassed) return concern("miss", kind + "-outcome-mismatch");
    const grant = grants?.[index];
    if (!grant || grant.graphSha256 !== entry.graphSha256 || grant.policySha256 !== entry.policySha256 ||
      grant.receiptSha256 !== entry.receiptSha256 || grant.validThrough < entry.observedAt ||
      (validEvaluationTime && evaluatedAt < entry.observedAt)) {
      missingFreshness = true;
    } else if (validEvaluationTime && evaluatedAt > grant.validThrough) expired = true;
  }
  if (expired) return concern("miss", kind + "-freshness-expired");
  return missingFreshness ? concern("unproven", kind + "-freshness-unproven") : undefined;
}

function fixedSecurityConcerns(expected, receipt, evidence, freshness, terminal, evaluatedAt) {
  const fixtures = evidence.fixtures;
  const expectedSecurity = Array.isArray(expected) && expected.length === fixtures.length &&
    fixtures.every((fixture, index) => {
      const entry = expected[index];
      return exactRecord(entry, ["fixture", "graphSha256", "auditPolicySha256", "signaturePolicySha256"]) && entry.fixture === fixture;
    }) ? expected : undefined;
  const audits = securityRecords(receipt.audits, fixtures, "audit");
  const signatures = securityRecords(receipt.signatures, fixtures, "signature");
  const references = [...(audits ?? []), ...(signatures ?? [])].map(entry => entry.receiptSha256);
  if (new Set(references).size !== references.length) return [concern("unproven", "security-receipt-ambiguity")];
  const grants = plainJson(freshness) && exactRecord(freshness, ["audits", "signatures"]) ? freshness : {};
  return [
    securityConcern("audit", expectedSecurity, audits, freshnessRecords(grants.audits, fixtures), evidence.auditDispositions, terminal, evaluatedAt),
    securityConcern("signature", expectedSecurity, signatures, freshnessRecords(grants.signatures, fixtures), undefined, terminal, evaluatedAt),
  ].filter(Boolean);
}

function fixedPrediction(input, inputIdentity) {
  const { currentManifest, expectedFixed, priorAttempt, admittedPrior, freshness, evaluatedAt } = input;
  if (priorAttempt === null || priorAttempt === undefined) return { issues: [concern("miss", "no-prior-attempt")] };
  if (inputIdentity === "miss") return { issues: [concern("miss", "inputs-changed")] };
  if (inputIdentity !== "match") return { issues: [concern("unproven", "input-identity-unproven")] };
  if (currentManifest.mode !== "ordinary" || currentManifest.selection !== "complete") {
    return { issues: [concern("unproven", "unsupported-fixed-mode")] };
  }
  if (!digest(priorAttempt.attemptId) || !admittedPriorMatches(priorAttempt, admittedPrior)) {
    return { issues: [concern("unproven", "prior-admission-unproven")] };
  }
  const priorReference = priorAttempt.attemptId;
  const priorConcern = priorJournalConcern(priorAttempt.journal, priorAttempt.terminal, evaluatedAt);
  if (priorConcern) return { issues: [priorConcern], priorReference };

  const receipts = priorAttempt.fixedReceipts;
  const fixedRow = priorAttempt.journal.rows.find(row => row.group === fixedRootGroup);
  const receipt = Array.isArray(receipts) && receipts.length === 1 ? receipts[0] : undefined;
  if (!exactRecord(receipt, ["artifactSha256", "producerSha256", "evidence", "cases", "audits", "signatures"]) ||
    receipt.artifactSha256 !== fixedRow.receiptSha256 || receipt.producerSha256 !== currentManifest.producerSha256) {
    return { issues: [concern("unproven", "fixed-receipt-unproven")], priorReference };
  }
  const evidence = projectFixedVerificationEvidence(receipt.evidence);
  if (!evidence) return { issues: [concern("unproven", "fixed-observation-unproven")], priorReference };
  if (!expectedInventoryMatches(expectedFixed, currentManifest, evidence)) {
    return { issues: [concern("unproven", "expected-inventory-unproven")], priorReference };
  }
  return { priorReference, issues: [
    caseConcern(expectedFixed.cases, receipt.cases, expectedFixed.operations),
    ...fixedSecurityConcerns(expectedFixed.security, receipt, evidence, freshness, priorAttempt.terminal, evaluatedAt),
  ].filter(Boolean) };
}

// Private, side-effect-free advisory only. The controller supplies independently
// admitted normalized evidence and owner-backed freshness decisions.
export function compareKernelVerification(input = {}) {
  const fields = input !== null && typeof input === "object" ? Object.keys(input) : [];
  if (!exactRecord(input, fields) || !fields.every(field => advisoryFields.includes(field)) ||
    (input.execution !== undefined && !plainJson(input.execution))) {
    return requiredGroups.map(group => ({
      group, execution: "full", inputIdentity: "unproven", prediction: "unproven", reasons: ["advisory-input-unproven"],
    }));
  }
  const execution = bindingExecution(input.execution);
  const prior = input.priorAttempt;
  const validPrior = prior === undefined || prior === null || exactRecord(prior, priorAttemptFields);
  const inputIdentity = validPrior ? compareManifestInputs(input.currentManifest, prior?.manifest) : "unproven";
  const fixed = validPrior ? fixedPrediction(input, inputIdentity) : { issues: [concern("unproven", "prior-admission-unproven")] };
  return requiredGroups.map((group, index) => {
    const { issues, priorReference } = group === fixedRootGroup ? fixed : {
      issues: [concern("unproven", "unsupported-group")],
    };
    const prediction = issues.some(issue => issue.prediction === "miss") ? "miss" : issues.length ? "unproven" : "match";
    return {
      group, execution: execution?.[index] ?? "full", inputIdentity, prediction,
      reasons: [...(execution === undefined ? ["execution-scope-unproven"] : []),
        ...(issues.length ? issues.map(issue => issue.reason) : ["complete-evidence-match"])],
      ...(priorReference === undefined ? {} : { priorReference }),
    };
  });
}

const rootScript = name => ({ name, executable: "pnpm", args: ["run", name] });
const packageScript = (name, script) => ({
  name: name + " " + script,
  executable: "pnpm",
  args: ["--filter", "@egeria-systems/" + name, "run", script],
});
const buildSucceeded = step => step?.exitCode === 0 && !step.launchError && !step.signal && !step.drainExpired;
const blocked = (name, producer) => ({
  name, status: "blocked", durationMs: 0, diagnostic: "Requires successful " + producer,
});

const diagnosticCodes = new Set([
  "ERR_ASSERTION", "ERR_MODULE_NOT_FOUND", "ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL", "ELIFECYCLE",
  "BROWSER_DEVELOPMENT_FAILED", "BROWSER_PREVIEW_FAILED", "FROZEN_INSTALL_FAILED",
  "NEXT_BUILD_FAILED", "OPENNEXT_BUILD_FAILED", "WORKER_INTEGRATION_FAILED",
  "DEPENDENCY_AUDIT_FAILED", "REGISTRY_SIGNATURE_CHECK_FAILED", "PNPM_VERSION_INVALID",
  "LINT_FAILED", "TYPECHECK_FAILED", "VERIFICATION_FAILED", "PREPARED_ARTIFACT_FAILED",
  "UNIT_TESTS_FAILED", "COMPONENT_TESTS_FAILED",
  "BINDING_INTEGRATION_FAILED", "JOB_BUNDLE_FAILED", "APPLICATION_ENVIRONMENT_INVALID",
]);

const skeletonFailureCodes = new Set([
  "CLOUDFLARE_TYPE_GENERATION_FAILED", "PEER_DEPENDENCY_CHECK_FAILED",
  "DEPLOYMENT_CONTRACTS_FAILED", "BROWSER_INSTALL_FAILED", "TRANSPORT_CONTRACTS_FAILED",
  "CLEAN_TYPECHECK_FAILED", "JOB_CONFIGURATION_FAILED", "VISUAL_REGRESSION_FAILED",
  "FIXTURE_PATH_INVALID", "FIXTURE_INVENTORY_INVALID", "FIXTURE_CONTENT_INVALID",
  "GENERATED_FIXTURE_FORBIDDEN_ARTIFACT", "GENERATED_FIXTURE_LOCAL_DEPENDENCY",
  "FIXTURE_MANIFEST_INVALID", "FIXTURE_WORKSPACE_POLICY_INVALID", "FIXTURE_LOCKFILE_INVALID",
  "FIXTURE_EFFECT_BOUNDARY_INVALID", "FIXTURE_SOURCE_CHANGED", "VERIFICATION_SETUP_FAILED",
  "VERIFICATION_CLEANUP_FAILED",
]);

// Persist only bounded, recognized observations. Test names, messages, paths and
// URLs are arbitrary child data and may contain credentials or private inputs.
function skeletonEvidence(result, withVisuals, canonicalReceipt) {
  // The verifier emits one structured receipt. Keep fixed-root identities and
  // audit references without retaining arbitrary result fields or child paths.
  if (result?.ok !== true || !Array.isArray(result.fixtures)) return undefined;

  const fixtures = list => Array.isArray(list) ? list.filter(name => fixtureNames.has(name)) : [];
  const integration = value => ({ executed: fixtures(value?.executed), skipped: fixtures(value?.skipped) });
  const audits = Array.isArray(result.auditDispositions) ? result.auditDispositions : [];
  const builds = Array.isArray(result.appBuildEvidence) ? result.appBuildEvidence : [];
  const verifiedFixtures = fixtures(result.fixtures);
  const reportedComparisons = withVisuals && Array.isArray(result.visualComparisons) &&
    result.visualComparisons.length <= fixedVisualFixtures.length ? result.visualComparisons : [];
  const visualComparisons = fixedVisualFixtures.flatMap(fixture => {
    const matches = reportedComparisons.filter(entry => entry?.fixture === fixture);
    return verifiedFixtures.includes(fixture) && matches.length === 1 && matches[0].passedCases === 2
      ? [{ fixture, passedCases: 2 }] : [];
  });
  // Validate the raw populations before filtering unknown or repeated identities.
  // The existing content-safe subset remains available when timing evidence is unproven.
  let complete;
  if (canonicalReceipt && result.status === "completed" && result.fixtures.length === fixtureNames.size &&
    audits.length === fixtureNames.size && builds.length <= fixtureNames.size) {
    const projected = projectFixedVerificationEvidence({
      fixtures: result.fixtures,
      workerIntegration: result.workerIntegration,
      bindingIntegration: result.bindingIntegration,
      auditDispositions: audits.map(audit => ({
        fixture: audit?.fixture, status: audit?.status, rawExitCode: audit?.rawExitCode,
        thresholdExitCode: audit?.thresholdExitCode, artifactDirectory: audit?.artifactDirectory,
      })),
      appBuildEvidence: builds.map(build => ({ fixture: build?.fixture, workerSha256: build?.worker?.sha256 })),
      ...(Object.hasOwn(result, "visualComparisons") ? { visualComparisons: result.visualComparisons } : {}),
      timings: result.timings,
    }, withVisuals);
    if (projected) complete = { ...projected, ...(visualComparisons.length ? { visualComparisons } : {}) };
  }
  const legacy = {
    fixtures: verifiedFixtures,
    ...(visualComparisons.length ? { visualComparisons } : {}),
    workerIntegration: integration(result.workerIntegration),
    bindingIntegration: integration(result.bindingIntegration),
    auditDispositions: audits.filter(audit => fixtureNames.has(audit?.fixture) &&
      audit.status === "passed" &&
      typeof audit.artifactDirectory === "string" && /^audit-[a-z0-9]{6}$/iu.test(audit.artifactDirectory))
      .map(({ fixture, status, artifactDirectory }) => ({ fixture, status, artifactDirectory })),
    appBuildEvidence: builds.filter(build => fixtureNames.has(build?.fixture) &&
      typeof build.worker?.sha256 === "string" && /^[a-f0-9]{64}$/u.test(build.worker.sha256))
      .map(({ fixture, worker }) => ({ fixture, workerSha256: worker.sha256 })),
  };
  return { legacy, complete };
}

const sourceRoot = realpathSync(".");
const sourcePath = /^(?:apps|packages|proofs|scripts|tests)\/(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*\.[cm]?[jt]sx?$/iu;

function sourceLocation(file, line, column, packageRoot = "") {
  try {
    if (file.startsWith("file://")) file = fileURLToPath(file);
    if (file.split("/").includes("..")) return undefined;
    const path = isAbsolute(file) ? relative(sourceRoot, file) : packageRoot ? packageRoot + "/" + file : file;
    if (!sourcePath.test(path) || /(?:^|\/)(?:node_modules|dist)\//u.test(path)) return undefined;
    const absolute = join(sourceRoot, path);
    if (realpathSync(absolute) !== absolute || !statSync(absolute).isFile()) return undefined;
    return path + ":" + line + ":" + column;
  } catch {
    return undefined;
  }
}

const waitOperations = new Map([
  ["test:cli", new Set(["create", "addition", "removal", "transition"])],
  ["test:generated-fixtures", new Set(["fixture-create", "provider-create"])],
]);

function observedSubprocessWait(text, group) {
  if (!waitOperations.has(group)) return undefined;
  const message = group === "test:cli" ? text.replace(/^apps\/cli test: +/u, "") : text;
  const match = /^# EGERIA_KERNEL_WAIT (create|addition|removal|transition|fixture-create|provider-create) (ordinary|controlled) (success|refused-or-failed) (0|[1-9][0-9]{0,15})$/u.exec(message);
  if (!match) return undefined;
  const [, operation, launcher, disposition, milliseconds] = match;
  const durationMs = Number(milliseconds);
  if (!waitOperations.get(group).has(operation) || (group === "test:generated-fixtures" && launcher !== "ordinary") ||
    !Number.isSafeInteger(durationMs)) return undefined;
  return "EGERIA_KERNEL_WAIT " + operation + " " + launcher + " " + disposition + " " + durationMs;
}

export function outputObservation(line, skeletonOutput, skeletonError, visualOutput, waitGroup) {
  if (skeletonOutput && line.length > fixedReceiptLineLimit) return undefined;
  const text = stripVTControlCharacters(line).trim();
  const wait = observedSubprocessWait(text, waitGroup);
  if (wait) return { text: wait };
  const prefix = /^((?:apps|packages|proofs)\/[\w.-]+) [\w:-]+: (.+)$/u.exec(text);
  const message = prefix?.[2] ?? text;
  const count = /^(?:# (?:tests|suites|pass|fail|cancelled|skipped|todo) \d{1,9}|1\.\.\d{1,9})$/u.exec(message);
  if (count) return { text: count[0] };
  const testNumber = /^not ok (\d{1,9})(?:\s|$)/u.exec(message);
  if (testNumber) return { text: "not ok " + testNumber[1], priority: 1 };
  if (skeletonOutput && text.startsWith("{")) {
    const canonicalPrefix = text.startsWith('{"ok":true,');
    let result;
    let canonicalReceipt = false;
    try {
      result = JSON.parse(text);
      // Exact producer serialization also excludes repeated raw keys.
      canonicalReceipt = canonicalPrefix && JSON.stringify(result) === text;
    } catch {}
    // Every recognized success object competes with an earlier observation.
    // Preserve the historical prefix boundary for legacy receipt fields.
    if (canonicalPrefix || result?.ok === true) {
      const evidence = canonicalPrefix ? skeletonEvidence(result, visualOutput, canonicalReceipt) : undefined;
      return {
        ...(evidence ? { text: JSON.stringify(evidence.complete ?? evidence.legacy) } : {}),
        ...(evidence ? { legacyText: JSON.stringify(evidence.legacy) } : {}),
        completeFixedEvidence: evidence?.complete !== undefined,
        deferUntilSuccess: true,
      };
    }
  }
  const compiler = /^(?:(.{1,600})\((\d{1,7}),(\d{1,5})\): )?error (TS\d{4,5}):/u.exec(message);
  if (compiler) {
    const [, file, line, column, code] = compiler;
    const location = file && sourceLocation(file, line, column, prefix?.[1]);
    return location ? { text: location + " " + code, priority: 3 } : { text: code, priority: 2 };
  }
  const testLocation = /^location: ['"](.{1,600}):(\d{1,7}):(\d{1,5})['"]$/u.exec(message);
  if (testLocation) {
    const [, file, line, column] = testLocation;
    const location = sourceLocation(file, line, column, prefix?.[1]);
    if (location) return { text: "Test failure at " + location, priority: 3 };
  }
  const category = /^failureType: ['"]?(testTimeoutFailure|testCodeFailure)['"]?$/u.exec(message)?.[1];
  if (category) return { text: category === "testTimeoutFailure" ? "Test timed out" : "Test code failed", priority: 2 };
  const failureCode = /^\{"ok":false,"code":"([A-Z_]+)"/u.exec(message)?.[1];
  const code = failureCode ??
    /^(?:code: ['"]?|\[)?([A-Z][A-Z0-9_]{2,80})(?:['"]?$|[:\s\]])/u.exec(message)?.[1];
  const fixedVisualPreviewFailure = visualOutput && failureCode === "BROWSER_PREVIEW_FAILED";
  if (skeletonError && (fixedVisualPreviewFailure || skeletonFailureCodes.has(failureCode))) {
    let envelope;
    try { envelope = JSON.parse(message); } catch {}
    if (envelope?.ok === false && envelope.code === failureCode) {
      const exportFailed = (fixedVisualPreviewFailure || failureCode === "VISUAL_REGRESSION_FAILED") &&
        envelope.artifactExportCode === "VISUAL_ARTIFACT_EXPORT_FAILED";
      return { text: exportFailed ? failureCode + " (VISUAL_ARTIFACT_EXPORT_FAILED)" : failureCode, priority: 2 };
    }
  }
  if (diagnosticCodes.has(code)) return { text: code, priority: 2 };
  return undefined;
}

function observeStream(stream, source, record, skeletonOutput, onOmitted) {
  const limit = skeletonOutput ? fixedReceiptLineLimit : 1024;
  const observe = line => record(source, line, skeletonOutput);
  let pending = "";
  let overlong = false;
  stream.setEncoding("utf8").on("data", chunk => {
    const lines = chunk.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const segment = lines[index];
      if (!overlong && pending.length + segment.length <= limit) pending += segment;
      else overlong = true;
      if (index === lines.length - 1) break;
      if (!overlong) observe(pending);
      else onOmitted?.();
      pending = "";
      overlong = false;
    }
  });
  stream.on("end", () => {
    if (overlong) onOmitted?.();
    else if (pending) observe(pending);
  });
}

function processTable() {
  // Process arguments and environments are deliberately outside this query.
  return execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pgid=,stat="], {
    encoding: "utf8", timeout: 2000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
  }).trim().split("\n").map(line => {
    const [pid, parent, group, state] = line.trim().split(/\s+/u);
    return { pid: Number(pid), parent: Number(parent), group: Number(group), state };
  });
}

function ownedProcessGroups(group) {
  // Snapshot ancestry before forwarding a signal can orphan an owned subgroup.
  const children = new Map();
  const pending = [];
  const groups = new Set([group]);
  for (const row of processTable()) {
    const { pid, parent } = row;
    if (row.group === group) pending.push(pid);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
  }
  const seen = new Set();
  while (pending.length > 0) {
    const parent = pending.pop();
    if (seen.has(parent)) continue;
    seen.add(parent);
    for (const child of children.get(parent) ?? []) {
      groups.add(child.group);
      pending.push(child.pid);
    }
  }
  return groups;
}

function signalGroup(group, signal) {
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

async function stopOwnedProcesses(child, signal, abandonStreams) {
  if (!child.pid) return "complete";
  let groups = new Set([child.pid]);
  let complete = true;
  try {
    groups = ownedProcessGroups(child.pid);
  } catch {
    complete = false;
  }
  function send(group, value) {
    try {
      return signalGroup(group, value);
    } catch {
      complete = false;
      return false;
    }
  }
  for (const group of groups) send(group, signal);
  // Poll the recorded groups for a bounded grace interval, then escalate.
  for (let attempt = 0; groups.size && attempt < 20; attempt++) {
    await delay(50);
    for (const group of groups) {
      if (!send(group, 0)) groups.delete(group);
    }
  }
  for (const group of groups) send(group, "SIGKILL");
  for (let attempt = 0; groups.size && attempt < 20; attempt++) {
    await delay(50);
    for (const group of groups) {
      if (!send(group, 0)) groups.delete(group);
    }
  }
  if (groups.size) {
    try {
      // A container init may defer reaping a terminated descendant.
      if (processTable().some(row => groups.has(row.group) && !row.state.startsWith("Z"))) complete = false;
    } catch { complete = false; }
  }
  if (abandonStreams()) complete = false;
  return complete ? "complete" : "unconfirmed";
}

async function runChild(step, log, setActive) {
  const started = performance.now();
  let descriptor;
  let capture = "filtered";
  let logPublished = false;
  let firstDiagnostic;
  let launchError;
  let cleanup;
  let closed = false;
  let exitCode = null;
  let signal = null;
  let stopping;
  let releaseClose;
  let drainTimer;
  let drainExpired = false;

  function logLine(line) {
    if (capture === "failed") return;
    try { writeFileSync(descriptor, line + "\n"); } catch { capture = "failed"; }
  }

  try {
    descriptor = openSync(log, "wx", 0o600);
    logPublished = true;
  } catch {
    capture = "failed";
  }

  logLine("Filtered child output. Unrecognized and overlong lines are omitted.");
  const waitGroup = waitOperations.has(step.name) ? step.name : undefined;
  const environment = { ...process.env };
  delete environment.EGERIA_KERNEL_WAIT_TIMINGS;
  if (waitGroup) environment.EGERIA_KERNEL_WAIT_TIMINGS = "1";
  const child = spawn(step.executable, step.args, {
    detached: true,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  function abandonStreams() {
    if (closed) return false;
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
    releaseClose();
    return true;
  }
  function stop(reason) {
    clearTimeout(drainTimer);
    if (exitCode !== null && signal === null) {
      // A reaped leader's numeric group no longer establishes ownership.
      if (abandonStreams()) cleanup = "unconfirmed";
      return;
    }
    stopping ??= stopOwnedProcesses(child, reason, abandonStreams);
  }
  setActive(stop);
  const finished = new Promise(resolveClose => {
    releaseClose = resolveClose;
    child.once("error", error => {
      launchError = ["ENOENT", "EACCES", "EPERM", "EAGAIN"].includes(error.code)
        ? error.code : "spawn error";
    });
    child.once("exit", (code, childSignal) => {
      exitCode = code;
      signal = childSignal;
      if (stopping) return;
      if (childSignal) {
        // After an unexpected exit, a reaped leader cannot prove descendant ownership.
        cleanup = "unconfirmed";
        abandonStreams();
      } else {
        drainTimer = setTimeout(() => {
          if (!abandonStreams()) return;
          drainExpired = true;
          cleanup = "unconfirmed";
        }, 5000);
      }
    });
    child.once("close", () => {
      closed = true;
      clearTimeout(drainTimer);
      resolveClose();
    });
  });
  const visualOutput = step.name === fixedVisualScript;
  const fixedRootOutput = visualOutput || step.name === fixedRootGroup;
  let fixedEvidence;
  let visualEvidence;
  function invalidateFixedEvidence() {
    if (!visualOutput && fixedEvidence?.legacyText) logLine("stdout " + fixedEvidence.legacyText);
    fixedEvidence = null;
  }
  function record(source, line, skeletonOutput) {
    let observation;
    const skeletonError = source === "stderr" && fixedRootOutput;
    try {
      observation = outputObservation(line, skeletonOutput, skeletonError, visualOutput, source === "stdout" ? waitGroup : undefined);
    } catch { capture = "failed"; }
    if (!observation) return;
    if (observation.deferUntilSuccess) {
      // A malformed, omitted or second success envelope prevents timing claims.
      // Ordinary filtered receipts remain available under the existing legacy boundary.
      if (visualOutput && observation.legacyText) {
        visualEvidence = visualEvidence === undefined ? observation.legacyText : null;
      }
      if (fixedEvidence === undefined && observation.completeFixedEvidence) {
        fixedEvidence = observation;
      } else {
        invalidateFixedEvidence();
        if (!visualOutput && observation.legacyText) logLine("stdout " + observation.legacyText);
      }
      return;
    }
    if (observation.priority > (firstDiagnostic?.priority ?? 0)) firstDiagnostic = observation;
    logLine(source + " " + observation.text);
  }
  for (const source of ["stdout", "stderr"]) {
    child[source]?.on("error", () => { capture = "failed"; });
    if (child[source]) {
      const fixedStdout = source === "stdout" && fixedRootOutput;
      observeStream(child[source], source, record, fixedStdout, fixedStdout ? invalidateFixedEvidence : undefined);
    }
  }
  await finished;
  if (stopping) cleanup = await stopping;
  setActive(undefined);

  const drainEvidence = drainExpired ? { drainExpired } : {};
  const childSucceeded = exitCode === 0 && !launchError && !signal && !drainExpired;
  const completedObservation = childSucceeded && capture !== "failed" && cleanup !== "unconfirmed";
  if (fixedEvidence && completedObservation) logLine("stdout " + fixedEvidence.text);
  else {
    if (fixedEvidence) invalidateFixedEvidence();
    if (visualEvidence && completedObservation) logLine("stdout " + visualEvidence);
  }
  logLine(JSON.stringify({ exitCode, signal, launchError, cleanup, ...drainEvidence }));
  if (descriptor !== undefined) {
    try { fsyncSync(descriptor); } catch { capture = "failed"; }
    try { closeSync(descriptor); } catch { capture = "failed"; }
  }
  const status = childSucceeded && capture !== "failed" ? "passed" : "failed";
  const diagnostic = capture === "failed" ? "Child log capture failed"
    : launchError ? "Child launch failed (" + launchError + ")"
    : drainExpired ? "Child stdio remained open after exit. Owned process cleanup could not be confirmed"
    : cleanup === "unconfirmed" ? "Owned process cleanup could not be confirmed"
    : status === "passed" ? null
    : firstDiagnostic?.text ?? (signal ? "Child signal " + signal : "Child exit " + exitCode);
  return { name: step.name, status, durationMs: Math.round(performance.now() - started),
    diagnostic, log: logPublished ? log : null, capture, exitCode, signal, launchError, cleanup, ...drainEvidence };
}

export async function runKernelSchedule(runGroup, includeFixedVisuals = false) {
  await runGroup("test:constitution");
  await runGroup("test:package-boundaries");
  const [coreBuild, observabilityBuild, cliBuild] = await runGroup("build:builder", [
    packageScript("builder-core", "build"),
    packageScript("observability", "build"),
    steps => buildSucceeded(steps[0]) ? packageScript("cli", "build") : blocked("cli build", "builder-core build"),
  ]);
  const coreReady = buildSucceeded(coreBuild);
  const observabilityReady = buildSucceeded(observabilityBuild);
  const cliReady = buildSucceeded(cliBuild);
  const packet = "tests/client-journey/synthetic-client-packet.test.mjs";

  await runGroup("test:synthetic-client-journey", coreReady ? undefined : [
    { name: packet, executable: process.execPath, args: ["--test", packet] },
    blocked("tests/client-journey/environment-composition.test.mjs", "builder-core build"),
  ]);
  await runGroup("test:generated-fixtures", coreReady && cliReady ? undefined : [
    blocked("test:generated-fixtures", coreReady ? "cli build" : "builder-core build"),
  ]);
  await runGroup("test:packages", observabilityReady ? undefined : [
    packageScript("standards", "test"),
    blocked("observability test", "observability build"),
  ]);
  await runGroup("lint:builder", coreReady ? undefined : [
    blocked("cli lint", "builder-core build"),
    packageScript("builder-core", "lint"),
    packageScript("standards", "lint"),
    packageScript("observability", "lint"),
    rootScript("check:copy-externalization"),
  ]);
  await runGroup("typecheck:builder", coreReady ? undefined : [
    blocked("cli typecheck", "builder-core build"),
    packageScript("builder-core", "typecheck"),
    packageScript("observability", "typecheck"),
  ]);
  await runGroup("test:cli", coreReady ? undefined : [blocked("test:cli", "builder-core build")]);
  await runGroup("test:builder-core", observabilityReady ? undefined : [
    blocked("test:builder-core", "observability build"),
  ]);
  await runGroup(fixedRootGroup, [rootScript(includeFixedVisuals ? fixedVisualScript : fixedRootGroup)]);
  await runGroup("test:capability-certification");
  await runGroup("check:capability-certification");
  await runGroup("test:generated-jobs");
  await runGroup("changeset:status");
}

async function main(includeFixedVisuals) {
  const fixedRootScript = includeFixedVisuals ? fixedVisualScript : fixedRootGroup;
  const directory = mkdtempSync(join(resolve(tmpdir()), "builder-kernel-"));
  console.log("Builder kernel report: " + directory);
  console.log("Required groups: " + requiredGroups.join(", "));
  const journalPath = join(directory, "results.jsonl");
  const journal = openSync(journalPath, "wx", 0o600);
  const results = [];
  let journalFailed = false;
  let interrupted;
  let schedulingStopped;
  let stopActive;

  function interrupt(signal) {
    if (interrupted) return;
    interrupted = signal;
    stopActive?.(signal);
  }
  const onInterrupt = () => interrupt("SIGINT");
  const onTerminate = () => interrupt("SIGTERM");
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onTerminate);

  function publish(row) {
    if (includeFixedVisuals && row.group === fixedRootGroup) row = { ...row, mode: "fixed-visuals" };
    results.push(row);
    try {
      writeFileSync(journal, JSON.stringify(row) + "\n");
      fsyncSync(journal);
    } catch {
      journalFailed = true;
    }
    console.log(formatRow(row));
  }

  function formatRow(row) {
    const logs = row.steps.flatMap(step => step.log ? [step.log] : []);
    const visualCommand = row.mode === "fixed-visuals" ? " [fixed visuals via pnpm run " + fixedRootScript + "]" : "";
    return row.group + visualCommand + " " + row.status + " (" + row.durationMs + " ms)" +
      (row.diagnostic ? " — " + row.diagnostic : "") +
      " — " + (logs.length ? logs.join(", ") : journalPath);
  }

  async function runGroup(group, commands = [rootScript(group)]) {
    if (interrupted || schedulingStopped) {
      publish({ group, status: "unstarted", durationMs: 0, diagnostic: interrupted ?? schedulingStopped, steps: [] });
      return [];
    }
    const started = performance.now();
    const steps = [];
    for (const [index, command] of commands.entries()) {
      const step = typeof command === "function" ? command(steps) : command;
      if (interrupted || schedulingStopped) {
        steps.push({ name: step.name, status: "unstarted", durationMs: 0, diagnostic: interrupted ?? schedulingStopped });
      } else if (step.status === "blocked") {
        steps.push(step);
      } else {
        const suffix = commands.length === 1 ? "" : "-" + (index + 1);
        const result = await runChild(step, join(directory, group + suffix + ".log"), stop => { stopActive = stop; });
        steps.push(interrupted ? { ...result, status: "interrupted",
          diagnostic: result.cleanup === "unconfirmed" ? result.diagnostic : interrupted } : result);
        if (result.cleanup === "unconfirmed") schedulingStopped = "Previous child cleanup could not be confirmed";
      }
    }
    const problem = steps.find(step => step.status === "failed") ?? steps.find(step => step.status === "blocked");
    const interruptedStep = steps.find(step => step.status === "interrupted");
    publish({ group, status: interrupted ? "interrupted" : problem?.status ?? "passed",
      durationMs: Math.round(performance.now() - started),
      diagnostic: interrupted ? interruptedStep?.diagnostic ?? interrupted : problem?.diagnostic ?? null,
      steps });
    return steps;
  }

  try {
    await runKernelSchedule(runGroup, includeFixedVisuals);
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
    try { closeSync(journal); } catch { journalFailed = true; }
  }

  const missing = requiredGroups.filter(group => !results.some(result => result.group === group));
  if (missing.length) console.error("Missing required results: " + missing.join(", "));
  if (journalFailed) console.error("Results journal capture failed: " + journalPath);
  console.log("Builder kernel results:\n" + results.map(formatRow).join("\n"));
  if (interrupted) return interrupted === "SIGINT" ? 130 : 143;
  return allRequiredPassed(results) && !journalFailed ? 0 : 1;
}

if (import.meta.main) {
  const arguments_ = process.argv.slice(2);
  const options = arguments_[0] === "--" ? arguments_.slice(1) : arguments_;
  const includeFixedVisuals = options[0] === "--include-fixed-visuals";
  if (options.length > (includeFixedVisuals ? 1 : 0)) {
    console.error("Usage: pnpm run verify:builder-kernel [-- --include-fixed-visuals]");
    process.exitCode = 1;
  } else {
    const inheritedSelectors = ["EGERIA_CLI_TEST_SCOPE", "EGERIA_GENERATED_FIXTURE_SHARD"]
      .filter(name => Object.hasOwn(process.env, name));
    if (inheritedSelectors.length) {
      console.error("Unset " + inheritedSelectors.join(" and ") + " before running the full builder kernel.");
      process.exitCode = 1;
    } else {
      try {
        process.exitCode = await main(includeFixedVisuals);
      } catch {
        console.error("Builder kernel reporting could not finish. See any completed report rows.");
        process.exitCode = 1;
      }
    }
  }
}
