import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { generatedFixtureContracts, withCurrentGeneratedFixture } from "../../scripts/verify-generated-skeletons.mjs";
const generatedFixtureRoot = identifier => generatedFixtureContracts.find(contract => contract.identifier === identifier).relativeRoot;
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { isPinnedGitHubActionReference } from "../helpers/github-actions.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const requireFromBuilderCore = createRequire(
  resolve(repositoryRoot, "packages/builder-core/package.json"),
);
const { parse: parseYaml } = requireFromBuilderCore("yaml");

const acceptedHistoricalSubject = Object.freeze({
  descriptorVersion: "0.3.0",
  behaviorContractDigest:
    "sha256:24a3cb3361cd8f72a12a1926b512e087adb31ad120a62b70e06a68d9dcf90c99",
});
const exactSubject = Object.freeze({
  descriptorVersion: "0.3.0",
  behaviorContractDigest:
    "sha256:0fa9530d9b2b6de0438cadd400a80909e8f55a5cb6c3d7b3ecc59724088c5f43",
});
// The current candidate overlays the historical diagnostic sources in a disposable project.
const currentSubject = Object.freeze({
  descriptorVersion: "0.4.0",
  behaviorContractDigest: "sha256:1da86ce88e9257fc0d33dfb0a9f379919c32b58f1337c4b4ae9699ded0770a16",
});
const appProjectSource = await readFile(resolve(repositoryRoot, generatedFixtureRoot("app"), ".egeria/project.yaml"), "utf8");
const appState = await withCurrentGeneratedFixture("app", async root => JSON.parse(await readFile(resolve(root, ".egeria/state.json"), "utf8")));
const installedCapabilities = appState.installedCapabilities;
const appBuildEvidence = [{
  fixture: "app",
  effect: { version: "4.0.0-rc.112", packageSha256: "a".repeat(64) },
  client: { files: [{ path: "apps/web/.next/static/chunks/client.js", bytes: 1 }], bytes: 1, inspectedEffectMarkers: ["~effect/Effect"] },
  server: { files: 1, bytes: 1 },
  worker: { path: "apps/web/.open-next/server-functions/default/handler.mjs", bytes: 1, sha256: "b".repeat(64) },
}];
const workerIntegration = { executed: ["app"], skipped: [] };
const exactRevision = "0123456789abcdef0123456789abcdef01234567";
const acceptedEvidenceRevision =
  "bdcc55f1bfa6eca392ce3e36bdc35adb6f085bad";
const acceptedWorkflowRunId = "31925083913";
const acceptedRecoveryRunId = "31925927776";
const historicalSubjectDigest =
  "sha256:a4f15a132e08da307ab412673b02152fee8509c0cc1dabb4b60856abd61f5d97";
const exactCloudflareVersionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const otherCloudflareVersionId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const requiredEvidence = Object.freeze([
  "cleanup-recovery",
  "deployed-application",
  "fresh-scaffold",
]);
const fixedVerificationChecks = Object.freeze([
  "pnpm-version",
  "frozen-install",
  "peer-dependencies",
  "dependency-audit",
  "registry-signatures",
  "lint",
  "cloudflare-types",
  "typecheck",
  "unit-tests",
  "component-tests",
  "deployment-contracts",
  "transport-contracts",
  "application-environment",
  "next-build",
  "opennext-build",
  "prepared-artifact",
  "browser-install",
  "browser-development",
  "browser-preview",
]);
const fixtureVerificationChecks = Object.freeze([
  "certification-fixture-overlay",
  "certification-fixture-frozen-install",
  "certification-fixture-browser-install",
  "certification-fixture-browser-capture",
  "certification-fixture-server-capture",
  "certification-fixture-capture-semantics",
  "repository-sources-unchanged",
]);
const browserCases = Object.freeze([
  "browser-error",
  "unhandled-rejection",
  "react-boundary",
  "selected-browser-catch",
  "duplicate-suppression",
]);
const serverCases = Object.freeze([
  "next-request-error",
  "selected-server-catch",
  "diagnostic-failure-containment",
]);
const localCases = Object.freeze([...browserCases, ...serverCases]);
const localFixtureCounts = Object.freeze({
  cases: 8,
  captureInvocations: 9,
  acceptedOriginals: 8,
  syntheticApplicationRequests: 10,
  diagnosticDeliveryFailures: 1,
});
const localFixtureChecks = Object.freeze([
  "generated-browser-error-unhandled",
  "generated-unhandled-rejection-unhandled",
  "generated-react-boundary-handled",
  "generated-selected-browser-catch-handled",
  "generated-duplicate-suppression",
  "browser-private-context-omitted",
  "generated-next-request-error",
  "generated-selected-server-catch-context",
  "generated-diagnostic-failure-containment",
]);
const acceptedBrowserEventIdentifiers = Object.freeze([
  "cc6d8a25-5775-4fbc-93a6-3bc8d7e069b4",
  "4bf98f1a-8051-45f3-9382-ee66bc2425c4",
  "67972ffc-2fe3-4742-9d61-5ba9339bb5e7",
  "bc569a98-5b28-4d1b-95cc-a491561907df",
  "0b9e58aa-77cb-4bf7-adb0-4e2c2d4acc35",
]);
const acceptedWorkersEventNames = Object.freeze([
  "browser.caught.error",
  "browser.react.boundary",
  "browser.unhandled.rejection",
  "browser.window.error",
  "observability.delivery.failed",
  "server.caught.error",
  "server.request.error",
]);
const acceptedWorkersSafeFieldNames = Object.freeze([
  "attributes.capture_mechanism",
  "attributes.handled",
  "attributes.http_method",
  "attributes.operation",
  "attributes.reason",
  "attributes.route_type",
  "attributes.router_kind",
  "attributes.sink",
]);

function createLocalFixtureReceipt() {
  return {
    ok: true,
    capability: "observability",
    version: "0.4.0",
    subject: currentSubject,
    revision: exactRevision,
    scope: "local-full",
    cases: localCases,
    eventIdentifiers: Array.from(
      { length: 5 },
      (_, index) => `00000000-0000-4000-8000-00000000000${index}`,
    ),
    counts: localFixtureCounts,
    providerRecordsClaimed: false,
    checks: localFixtureChecks,
  };
}

const runnerPath = resolve(
  repositoryRoot,
  "scripts/certify-observability-error-diagnostics.mjs",
);
const exercisePath = resolve(
  repositoryRoot,
  "scripts/exercise-observability-error-diagnostics.mjs",
);
const registryPath = resolve(
  repositoryRoot,
  "certifications/capabilities.json",
);
const localReceiptPath = resolve(
  repositoryRoot,
  "docs/implementation-evidence/observability-error-diagnostics-certification-receipt.json",
);
const providerTemplatePath = resolve(
  repositoryRoot,
  "docs/implementation-evidence/observability-error-diagnostics-provider-receipt-template.md",
);
const workflowPath = resolve(
  repositoryRoot,
  ".github/workflows/observability-error-diagnostics-certification.yml",
);
const fixtureRoot = resolve(
  repositoryRoot,
  "tests/capability-certification/fixtures/observability-error-diagnostics",
);
const retiredCertificationPaths = Object.freeze([
  ".github/workflows/production-observability-certification.yml",
  "scripts/certify-production-observability.mjs",
  "scripts/exercise-production-observability.mjs",
  "tests/capability-certification/fixtures/observability-error-route.ts",
  "tests/capability-certification/fixtures/observability-browser-error.spec.ts",
  "tests/capability-certification/production-observability.test.mjs",
]);

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readOptionalFile(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

async function loadModule(path) {
  return import(`${pathToFileURL(path).href}?test=${Date.now()}`);
}

function commandOutput(command, version = "0.4.0") {
  if (command === "create") {
    return {
      ok: true,
      command,
      profile: "app",
      capabilities: installedCapabilities.map(({ identifier }) => identifier),
    };
  }
  if (command === "infer") {
    return {
      ok: true,
      command,
      result: {
        state: {
          kind: "valid",
          value: {
            schemaVersion: "2.0.0",
            installedCapabilities: installedCapabilities.map(capability => capability.identifier === "observability" ? { ...capability, version } : { ...capability }),
            origin: { profile: "app", recipeVersion: "0.3.0" },
          },
        },
        capabilities: installedCapabilities.map(({ identifier }) => ({ identifier, category: "confirmed" })),
      },
    };
  }
  if (command === "doctor") {
    return {
      ok: true,
      command,
      result: { healthy: true, diagnostics: [] },
    };
  }
  if (command === "diff") {
    return {
      ok: true,
      command,
      result: { equal: true, differences: [] },
    };
  }
  throw new Error("unexpected command");
}

async function createRunnerAdapters({ recipeVersion = "0.3.0" } = {}) {
  let projectRoot;
  const commands = [];
  const adapters = {
    async readCurrentRevision() { return exactRevision; },
    async readRepositoryStatus() { return ""; },
    async readRepositoryIndexEntries() { return "H package.json\0"; },
    async runCommand(input) {
      commands.push(input);
      const command = input.arguments[1];
      projectRoot = input.arguments[input.arguments.indexOf("--directory") + 1];
      if (command === "create") {
        await mkdir(join(projectRoot, ".egeria"), { recursive: true });
        await writeFile(
          join(projectRoot, ".egeria/project.yaml"),
          appProjectSource.replace("recipeVersion: 0.3.0", `recipeVersion: ${recipeVersion}`),
          "utf8",
        );
      }
      return `${JSON.stringify(commandOutput(command))}\n`;
    },
    async verifyProject(root, identifier) {
      assert.equal(root, projectRoot);
      assert.equal(identifier, "app");
      return {
        ok: true,
        fixtures: ["app"],
        profiles: ["app"],
        checks: fixedVerificationChecks,
        workerIntegration: structuredClone(workerIntegration),
        appBuildEvidence: structuredClone(appBuildEvidence),
      };
    },
    async verifyFixture(input) {
      assert.equal(input.projectRoot, projectRoot);
      assert.equal(typeof input.runCommand, "function");
      assert.equal(input.environment.CLOUDFLARE_API_TOKEN, undefined);
      assert.equal(input.environment.BETTER_STACK_SOURCE_TOKEN, undefined);
      return { ok: true, checks: fixtureVerificationChecks };
    },
  };
  return { adapters, commands, readProjectRoot: () => projectRoot };
}

function enumerateSecretReferences(value, path = "") {
  if (typeof value === "string") {
    return [...value.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)].flatMap(
      ([, expression]) =>
        [...expression.matchAll(/\bsecrets\b/gu)].map((match) => {
          const suffix = expression.slice(match.index);
          const approved = /^secrets\.([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(
            suffix,
          );
          return {
            path,
            reference: approved ? `secrets.${approved[1]}` : "secrets",
          };
        }),
    );
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => {
      const entryIdentifier =
        entry && typeof entry === "object" && typeof entry.name === "string"
          ? JSON.stringify(entry.name)
          : index;
      return enumerateSecretReferences(
        entry,
        `${path}[${entryIdentifier}]`,
      );
    });
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      enumerateSecretReferences(entry, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

function responseWithoutReadableContent(status) {
  return new Proxy(
    { status },
    {
      get(target, property) {
        if (property in target) return target[property];
        if (["arrayBuffer", "blob", "body", "formData", "json", "text"].includes(property)) {
          throw new Error("response content must not be read");
        }
        return undefined;
      },
    },
  );
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function collectSubjects(value) {
  if (Array.isArray(value)) {
    return value.flatMap(collectSubjects);
  }
  if (value === null || typeof value !== "object") {
    return [];
  }

  const subjects =
    "descriptorVersion" in value || "behaviorContractDigest" in value
      ? [value]
      : [];
  return [...subjects, ...Object.values(value).flatMap(collectSubjects)];
}

function validateCompletedCertificationReceipt(receipt) {
  const issues = [];
  const requireCondition = (condition, issue) => {
    if (!condition && !issues.includes(issue)) issues.push(issue);
  };
  const outcomes = Array.isArray(receipt?.outcomes) ? receipt.outcomes : [];
  const evidence = receipt?.evidence;
  const captureCases = Array.isArray(evidence?.capture?.cases)
    ? evidence.capture.cases
    : [];
  const browserRecordCounts = Array.isArray(
    evidence?.betterStack?.browserEventRecordCounts,
  )
    ? evidence.betterStack.browserEventRecordCounts
    : [];

  requireCondition(receipt?.schemaVersion === "1.0.0", "receipt-contract");
  requireCondition(receipt?.capability === "observability", "receipt-contract");
  requireCondition(sameJson(receipt?.subject, acceptedHistoricalSubject), "subject");
  requireCondition(
    receipt?.evidenceRevision === acceptedEvidenceRevision &&
      outcomes.every(
        (outcome) => outcome.evidenceRevision === acceptedEvidenceRevision,
      ),
    "revision",
  );
  requireCondition(receipt?.status === "complete", "receipt-contract");
  requireCondition(
    receipt?.reviewDecision === "accepted" &&
      outcomes.every((outcome) => outcome.reviewDecision === "accepted"),
    "review",
  );
  requireCondition(
    sameJson(receipt?.unresolvedPrompts, []),
    "receipt-contract",
  );
  requireCondition(
    sameJson(receipt?.hostedRunClaim, {
      claimed: true,
      basis: "github-actions-exact-revision",
      workflowRunId: acceptedWorkflowRunId,
      recoveryRunId: acceptedRecoveryRunId,
    }),
    "hosted-run",
  );
  requireCondition(
    sameJson(
      outcomes.map(({ identifier }) => identifier),
      requiredEvidence,
    ) && new Set(outcomes.map(({ identifier }) => identifier)).size === 3,
    "evidence-outcomes",
  );
  requireCondition(
    outcomes.every(
      (outcome) =>
        outcome.capability === "observability" &&
        sameJson(outcome.subject, acceptedHistoricalSubject) &&
        outcome.result === "passed",
    ),
    "evidence-outcomes",
  );
  requireCondition(evidence?.recipeVersion === "0.8.0", "receipt-contract");
  requireCondition(
    evidence?.workflow?.runId === acceptedWorkflowRunId &&
      evidence.workflow.jobId === "95111274249" &&
      evidence.workflow.conclusion === "success" &&
      evidence.workflow.artifact?.id === "9257644521" &&
      evidence.workflow.artifact?.digest ===
        "sha256:8ab852234f9e54188768ec648ee73e1746631f2f48e54dc30345afce722a389d" &&
      evidence.workflow.artifact?.retentionDays === 7,
    "hosted-run",
  );
  requireCondition(
    sameJson(
      captureCases.map(({ identifier }) => identifier),
      localCases,
    ) && captureCases.every(({ result }) => result === "passed"),
    "capture",
  );
  requireCondition(
    sameJson(evidence?.capture?.counts, {
      cases: 8,
      captureInvocations: 9,
      acceptedOriginals: 8,
      syntheticApplicationRequests: 10,
      diagnosticDeliveryFailures: 1,
      workersCustomRecords: 9,
      betterStackRecords: 7,
    }) &&
      evidence?.capture?.suppressedWebVitalRequests === 8 &&
      evidence?.capture?.escapedWebVitalRequests === 0,
    "capture",
  );
  requireCondition(
    evidence?.workers?.customRecords === 9 &&
      evidence.workers.customRecordErrors === 0 &&
      evidence.workers.unexpectedRecords === 0 &&
      evidence.workers.webVitalRecords === 0 &&
      sameJson(evidence.workers.eventNames, acceptedWorkersEventNames),
    "workers-records",
  );
  requireCondition(
    sameJson(
      evidence?.workers?.reviewedSafeFieldNames,
      acceptedWorkersSafeFieldNames,
    ),
    "workers-restricted-field",
  );
  requireCondition(
    sameJson(
      browserRecordCounts,
      acceptedBrowserEventIdentifiers.map((eventIdentifier) => ({
        eventIdentifier,
        records: 1,
      })),
    ) &&
      evidence?.betterStack?.totalRecords === 7 &&
      evidence.betterStack.serverReleaseBoundRecords === 2 &&
      evidence.betterStack.controlledRejectionRecords === 0 &&
      evidence.betterStack.informationRecords === 0 &&
      evidence.betterStack.unexpectedRecords === 0,
    "provider-record-count",
  );
  requireCondition(
    evidence?.cleanup?.recoveryRunId === acceptedRecoveryRunId &&
      evidence.cleanup.jobId === "95113370391" &&
      evidence.cleanup.conclusion === "success" &&
      evidence.cleanup.workerSecretsRemoved === true &&
      evidence.cleanup.baselineRestored === true &&
      sameJson(evidence.cleanup.routeStatuses, {
        "/api/compatibility": 200,
        "/api/observability": 404,
        "/certification/diagnostics": 404,
        "/api/certification/diagnostics": 404,
      }) &&
      sameJson(evidence.cleanup.retainedBindings, ["PROOF_ENVIRONMENT"]) &&
      evidence.cleanup.workersLogsEnabled === false &&
      evidence.cleanup.workersTracesEnabled === false &&
      evidence.cleanup.temporaryArtifactsRemoved === true &&
      evidence.cleanup.syntheticDataRetentionDays === 3 &&
      evidence.cleanup.artifactRetentionDays === 7 &&
      evidence.cleanup.incrementalSpendUsd === 0 &&
      evidence.cleanup.credentialsRetainedBy === "CoveMB" &&
      evidence.cleanup.credentialReviewDeadline === "2026-08-21",
    "cleanup",
  );
  requireCondition(
    collectSubjects(receipt).every(
      (subject) =>
        subject.descriptorVersion !== "0.2.0" &&
        subject.behaviorContractDigest !== historicalSubjectDigest,
    ),
    "historical-evidence",
  );

  return issues;
}

test("historical diagnostics evidence remains reviewable alongside the current subject", async (t) => {
  const registry = JSON.parse(await readFile(registryPath, "utf8"));
  const { subject, requiredEvidence: actualRequiredEvidence, taskPlan } = registry.records.observability;
  assert.deepEqual(subject, currentSubject);
  assert.deepEqual(actualRequiredEvidence, requiredEvidence);
  assert.equal(taskPlan, "docs/superpowers/plans/2026-11-04-environment-generation-certification-handoff.md");

  if (!(await pathExists(localReceiptPath))) {
    t.skip("private local receipt is absent from an ordinary checkout");
    return;
  }

  const receipt = JSON.parse(await readFile(localReceiptPath, "utf8"));
  assert.deepEqual(validateCompletedCertificationReceipt(receipt), []);
  await execFileAsync(
    "git",
    ["merge-base", "--is-ancestor", receipt.evidenceRevision, "HEAD"],
    { cwd: repositoryRoot },
  );
});

test("the completed receipt rejects stale identity, evidence, provider, cleanup, and review drift", async (t) => {
  if (!(await pathExists(localReceiptPath))) {
    t.skip("private local receipt is absent from an ordinary checkout");
    return;
  }

  const acceptedReceipt = JSON.parse(await readFile(localReceiptPath, "utf8"));
  assert.deepEqual(validateCompletedCertificationReceipt(acceptedReceipt), []);
  const cases = [
    ["receipt-contract", (value) => { value.schemaVersion = "2.0.0"; }],
    ["receipt-contract", (value) => { value.capability = "other"; }],
    ["receipt-contract", (value) => { value.status = "pending"; }],
    ["receipt-contract", (value) => { value.unresolvedPrompts.push("review"); }],
    ["receipt-contract", (value) => { value.evidence.recipeVersion = "0.7.0"; }],
    ["hosted-run", (value) => { value.hostedRunClaim.claimed = false; }],
    ["hosted-run", (value) => { value.evidence.workflow.artifact.digest = `sha256:${"0".repeat(64)}`; }],
    ["revision", (value) => { value.evidenceRevision = "bec51540c9ff4b68af790e9413cd9d1102d54396"; }],
    ["revision", (value) => { value.outcomes[0].evidenceRevision = "0".repeat(40); }],
    ["subject", (value) => { value.subject.behaviorContractDigest = `sha256:${"0".repeat(64)}`; }],
    ["evidence-outcomes", (value) => { value.outcomes.pop(); }],
    ["evidence-outcomes", (value) => { value.outcomes.push({ ...value.outcomes[0], identifier: "unexpected" }); }],
    ["evidence-outcomes", (value) => { value.outcomes[1] = structuredClone(value.outcomes[0]); }],
    ["capture", (value) => { value.evidence.capture.cases[0].result = "failed"; }],
    ["provider-record-count", (value) => { value.evidence.betterStack.browserEventRecordCounts[0].records = 2; }],
    ["workers-restricted-field", (value) => { value.evidence.workers.reviewedSafeFieldNames.push("message"); }],
    ["cleanup", (value) => { value.evidence.cleanup.workerSecretsRemoved = false; }],
    ["review", (value) => { value.outcomes[0].reviewDecision = "rejected"; }],
    ["historical-evidence", (value) => { value.historicalEvidence = { descriptorVersion: "0.2.0" }; }],
    ["historical-evidence", (value) => { value.historicalEvidence = { behaviorContractDigest: historicalSubjectDigest }; }],
  ];

  for (const [expectedIssue, mutate] of cases) {
    const changed = structuredClone(acceptedReceipt);
    mutate(changed);
    assert.equal(
      validateCompletedCertificationReceipt(changed).includes(expectedIssue),
      true,
      expectedIssue,
    );
  }
});

test("the current app runner retains complete identity and actual Worker and Effect evidence", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } =
    await loadModule(runnerPath);
  const { adapters, commands, readProjectRoot } = await createRunnerAdapters();
  const result = await certifyObservabilityErrorDiagnosticsForTesting(
    { revision: exactRevision },
    adapters,
  );

  assert.deepEqual(result, {
    ok: true,
    capability: "observability",
    version: "0.4.0",
    profile: "app",
    subject: currentSubject,
    recipeVersion: "0.3.0",
    evidenceRevision: exactRevision,
    cleanup: "identity-checked",
    installedCapabilities,
    workerIntegration,
    appBuildEvidence,
    checks: [
      "compiled-cli-create",
      "state-inference",
      "healthy-diagnostics",
      "exact-diff",
      ...fixedVerificationChecks,
      ...fixtureVerificationChecks,
    ],
  });
  assert.deepEqual(
    commands.map(({ arguments: arguments_ }) => arguments_.slice(1, 3)),
    [
      ["create", "--profile"],
      ["infer", "--directory"],
      ["doctor", "--directory"],
      ["diff", "--directory"],
    ],
  );
  assert.match(
    commands[0].arguments.join(" "),
    /--name acme-app --display-name Acme App/u,
  );
  assert.equal(await pathExists(dirname(readProjectRoot())), false);
  assert.equal(Buffer.byteLength(JSON.stringify(result), "utf8") <= 32_768, true);
  assert.doesNotMatch(JSON.stringify(result), /24a3cb3361cd8f72a12a1926b512e087adb31ad120a62b70e06a68d9dcf90c99/u);
});

test("the current app runner refuses missing or mismatched runtime evidence", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } = await loadModule(runnerPath);
  for (const mutate of [
    value => { delete value.workerIntegration; },
    value => { value.workerIntegration = { executed: [], skipped: ["app"] }; },
    value => { delete value.appBuildEvidence; },
    value => { value.appBuildEvidence[0].fixture = "portfolio"; },
    value => { value.appBuildEvidence[0].effect.version = "wrong"; },
    value => { value.appBuildEvidence[0].client.files = []; },
  ]) {
    const { adapters } = await createRunnerAdapters();
    const verify = adapters.verifyProject;
    adapters.verifyProject = async (...arguments_) => {
      const result = await verify(...arguments_);
      mutate(result);
      return result;
    };
    await assert.rejects(() => certifyObservabilityErrorDiagnosticsForTesting({ revision: exactRevision }, adapters),
      error => error?.code === "CERTIFICATION_RUNTIME_EVIDENCE_INVALID");
  }
});

test("the current app runner refuses incomplete installed identity before runtime verification", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } = await loadModule(runnerPath);
  for (const mutate of [
    value => { value.result.state.value.installedCapabilities.pop(); },
    value => { value.result.state.value.installedCapabilities.push({ identifier: "analytics", version: "0.1.0" }); },
    value => { value.result.state.value.installedCapabilities[0].version = "0.4.0"; },
    value => { value.result.state.value.origin.profile = "portfolio"; },
    value => { value.result.state.value.origin.recipeVersion = "0.2.0"; },
    value => { value.result.state.value.origin.recipeVersion = "0.2.2"; },
    value => { value.result.capabilities[0].category = "unconfirmed"; },
  ]) {
    const { adapters } = await createRunnerAdapters();
    const run = adapters.runCommand;
    let verificationCalls = 0;
    adapters.verifyProject = async () => { verificationCalls += 1; };
    adapters.runCommand = async input => {
      const result = JSON.parse(await run(input));
      if (input.arguments[1] === "infer") mutate(result);
      return `${JSON.stringify(result)}\n`;
    };
    await assert.rejects(() => certifyObservabilityErrorDiagnosticsForTesting({ revision: exactRevision }, adapters),
      error => error?.code === "FRESH_SCAFFOLD_INFERENCE_INVALID");
    assert.equal(verificationCalls, 0);
  }
});

test("the current app runner binds clean ordinary source before and after execution", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } = await loadModule(runnerPath);
  for (const [reader, value, code] of [
    ["readCurrentRevision", "f".repeat(40), "CERTIFICATION_REVISION_MISMATCH"],
    ["readRepositoryStatus", " M package.json\0", "CERTIFICATION_WORKTREE_DIRTY"],
    ["readRepositoryIndexEntries", "S package.json\0", "CERTIFICATION_INDEX_FLAGS"],
  ]) {
    for (const driftAfterExecution of [false, true]) {
      const { adapters, commands } = await createRunnerAdapters();
      const original = adapters[reader];
      let reads = 0;
      adapters[reader] = async () => (++reads === 1 && driftAfterExecution) ? original() : value;
      await assert.rejects(() => certifyObservabilityErrorDiagnosticsForTesting({ revision: exactRevision }, adapters),
        error => error?.code === code);
      assert.equal(commands.length === 0, !driftAfterExecution);
    }
  }
});

test("deployment candidate validation requires the complete current app identity", async () => {
  const { validateObservabilityDeploymentCandidate } = await loadModule(runnerPath);
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, generatedFixtureRoot("app"), "apps/web/package.json"), "utf8"));
  const candidate = {
    revision: exactRevision, projectSource: appProjectSource, manifest,
    infer: commandOutput("infer"), doctor: commandOutput("doctor"), diff: commandOutput("diff"),
  };
  const accepted = validateObservabilityDeploymentCandidate(candidate);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.profile, "app");
  assert.equal(accepted.recipeVersion, "0.3.0");
  assert.deepEqual(accepted.subject, currentSubject);
  assert.equal(accepted.revision, exactRevision);
  for (const mutate of [
    value => { value.projectSource = value.projectSource.replace("originProfile: app", "originProfile: portfolio"); },
    value => { value.projectSource = value.projectSource.replace("recipeVersion: 0.3.0", "recipeVersion: 0.1.0"); },
    value => { value.projectSource += "unexpected: true\n"; },
    value => { value.infer.result.state.value.installedCapabilities.pop(); },
    value => { value.infer.result.state.value.installedCapabilities.push({ identifier: "analytics", version: "0.1.0" }); },
    value => { value.infer.result.state.value.installedCapabilities[0].version = "0.4.0"; },
    value => { value.infer.result.state.value.origin.recipeVersion = "0.1.0"; },
    value => { value.infer.result.state.value.origin.recipeVersion = "0.2.2"; },
    value => { value.infer.result.capabilities[0].category = "unconfirmed"; },
    value => { value.doctor.ok = false; },
    value => { value.doctor.result.healthy = false; },
    value => { value.diff.result.equal = false; },
    value => { value.manifest.dependencies.effect = "4.0.0-rc.111"; },
    value => { value.manifest.dependencies["@egeria-systems/observability"] = "0.2.0"; },
  ]) {
    const changed = structuredClone(candidate);
    mutate(changed);
    assert.throws(() => validateObservabilityDeploymentCandidate(changed),
      error => error?.code === "CERTIFICATION_CANDIDATE_INVALID");
  }
});

test("the local fixture receipt binds every capture case and rejects semantic or provider-claim drift", async () => {
  const { validateLocalFixtureReceiptForTesting } = await loadModule(runnerPath);
  const receipt = createLocalFixtureReceipt();

  assert.equal(
    validateLocalFixtureReceiptForTesting(receipt, exactRevision),
    true,
  );

  const reordered = structuredClone(receipt);
  reordered.subject = {
    behaviorContractDigest: currentSubject.behaviorContractDigest,
    descriptorVersion: currentSubject.descriptorVersion,
  };
  reordered.counts = {
    diagnosticDeliveryFailures: 1,
    syntheticApplicationRequests: 10,
    acceptedOriginals: 8,
    captureInvocations: 9,
    cases: 8,
  };
  assert.equal(
    validateLocalFixtureReceiptForTesting(reordered, exactRevision),
    true,
  );

  for (const mutate of [
    (value) => value.cases.pop(),
    (value) => value.checks.splice(3, 1),
    (value) => {
      value.counts.acceptedOriginals = 9;
    },
    (value) => {
      value.providerRecordsClaimed = true;
    },
  ]) {
    const drifted = structuredClone(receipt);
    mutate(drifted);
    assert.throws(
      () => validateLocalFixtureReceiptForTesting(drifted, exactRevision),
      (error) => error?.code === "CERTIFICATION_FIXTURE_RECEIPT_INVALID",
    );
  }
});

test("the protected repository source guard rejects added files", async () => {
  const runner = await loadModule(runnerPath);
  assert.equal(typeof runner.snapshotTreeForTesting, "function");
  assert.equal(typeof runner.requireTreeIdenticalForTesting, "function");
  const root = await mkdtemp(join(tmpdir(), "diagnostics-protected-tree-"));

  try {
    await writeFile(join(root, "accepted.txt"), "accepted\n", "utf8");
    const snapshot = await runner.snapshotTreeForTesting(root);
    await writeFile(join(root, "unexpected.txt"), "unexpected\n", "utf8");
    await assert.rejects(
      () => runner.requireTreeIdenticalForTesting(root, snapshot),
      (error) => error?.code === "CERTIFICATION_SOURCE_CHANGED",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the temporary fixture routes every server case through generated capture and asserts exact context", async () => {
  const [runner, routeFixture, browserFixture] = await Promise.all([
    readFile(runnerPath, "utf8"),
    readFile(
      join(
        fixtureRoot,
        "apps/web/app/api/certification/diagnostics/route.ts",
      ),
      "utf8",
    ),
    readFile(
      join(fixtureRoot, "observability-error-diagnostics.spec.ts"),
      "utf8",
    ),
  ]);

  assert.match(runner, /OBSERVABILITY_DIAGNOSTICS_SCOPE[\s\S]+local-full/u);
  assert.doesNotMatch(
    routeFixture,
    /createOperationalErrorReport|dispatchOperationalErrorReport/u,
  );
  assert.match(routeFixture, /Symbol\.for\("__cloudflare-context__"\)/u);
  assert.match(
    routeFixture,
    /reportCaughtServerError[\s\S]+certification-failure/u,
  );
  assert.match(routeFixture, /observability\.delivery\.failed/u);
  assert.match(routeFixture, /recursiveDiagnosticAttempts/u);
  assert.match(browserFixture, /scope === "local-full"/u);
  assert.match(browserFixture, /capture_mechanism/u);
  assert.match(browserFixture, /browser-private-context-omitted/u);
  assert.match(browserFixture, /page\.addInitScript/u);
  assert.match(browserFixture, /escapedWebVitalRequests/u);
  assert.match(
    browserFixture,
    /await page\.close\(\);[\s\S]+expect\(escapedWebVitalRequests\)\.toBe\(0\)/u,
  );
  for (const name of serverCases) {
    assert.match(browserFixture, new RegExp(name, "u"));
  }
});

test("the local runner rejects recipe drift before fixed verification", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } =
    await loadModule(runnerPath);
  const { adapters } = await createRunnerAdapters({ recipeVersion: "0.7.0" });
  adapters.verifyProject = async () => {
    throw new Error("fixed verification must not run after recipe drift");
  };

  await assert.rejects(
    () =>
      certifyObservabilityErrorDiagnosticsForTesting(
        { revision: exactRevision },
        adapters,
      ),
    (error) => {
      assert.equal(error?.name, "ObservabilityErrorDiagnosticsCertificationError");
      assert.equal(error?.code, "FRESH_SCAFFOLD_RECIPE_INVALID");
      return true;
    },
  );
});

test("the local runner refuses cleanup after owner identity replacement", async () => {
  const { certifyObservabilityErrorDiagnosticsForTesting } =
    await loadModule(runnerPath);
  const { adapters } = await createRunnerAdapters();
  let retainedOwner;
  let replacementIdentity;
  const originalVerifyFixture = adapters.verifyFixture;
  adapters.verifyFixture = async (input) => {
    const receipt = await originalVerifyFixture(input);
    retainedOwner = dirname(input.projectRoot);
    const replacement = await mkdtemp(
      join(tmpdir(), "diagnostics-certification-replacement-"),
    );
    replacementIdentity = await lstat(replacement, { bigint: true });
    await rm(retainedOwner, { recursive: true });
    await rename(replacement, retainedOwner);
    return receipt;
  };

  try {
    await assert.rejects(
      () =>
        certifyObservabilityErrorDiagnosticsForTesting(
          { revision: exactRevision },
          adapters,
        ),
      (error) => {
        assert.equal(error?.code, "CERTIFICATION_CLEANUP_FAILED");
        return true;
      },
    );
    const retainedIdentity = await lstat(retainedOwner, { bigint: true });
    assert.equal(retainedIdentity.dev, replacementIdentity.dev);
    assert.equal(retainedIdentity.ino, replacementIdentity.ino);
  } finally {
    if (retainedOwner !== undefined) {
      await rm(retainedOwner, { recursive: true, force: true });
    }
  }
});

test("the runner CLI rejects unknown private input without echoing it", async () => {
  let failure;
  try {
    await execFileAsync(
      process.execPath,
      [runnerPath, "--unknown", "private-value"],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { PATH: process.env.PATH },
      },
    );
    assert.fail("unknown arguments must fail");
  } catch (error) {
    failure = error;
  }
  assert.equal(failure.code, 2);
  assert.equal(failure.stdout, "");
  assert.equal(
    failure.stderr,
    `${JSON.stringify({
      ok: false,
      code: "CERTIFICATION_ARGUMENT_INVALID",
    })}\n`,
  );
  assert.doesNotMatch(failure.stderr, /private-value/u);
});

test("the package runner resolves HEAD to the exact checkout revision", async () => {
  const runner = await loadModule(runnerPath);
  assert.equal(typeof runner.parseArgumentsForTesting, "function");
  let headReads = 0;
  const readHead = async () => {
    headReads += 1;
    return exactRevision;
  };

  assert.deepEqual(
    await runner.parseArgumentsForTesting([], readHead),
    { revision: exactRevision },
  );
  assert.equal(headReads, 1);
  assert.deepEqual(
    await runner.parseArgumentsForTesting(
      ["--revision", exactRevision],
      readHead,
    ),
    { revision: exactRevision },
  );
  assert.equal(headReads, 1);
});

test("deployment readiness waits for the canonical diagnostics route to replace the stale baseline", async () => {
  const { waitForObservabilityErrorDiagnosticsReadinessForTesting } =
    await loadModule(exercisePath);
  const statuses = [404, 503, 204];
  const requests = [];
  const waits = [];

  const result =
    await waitForObservabilityErrorDiagnosticsReadinessForTesting(
      {
        baseUrl: "https://diagnostics-certification.example/",
        revision: exactRevision,
        cloudflareVersionId: exactCloudflareVersionId,
      },
      {
        async fetch(url, init) {
          requests.push({ url, init });
          return new Response(null, { status: statuses.shift() });
        },
        createTimeoutSignal(milliseconds) {
          assert.equal(milliseconds, 10_000);
          return { bounded: true };
        },
        async wait(milliseconds) {
          waits.push(milliseconds);
        },
      },
    );

  assert.deepEqual(result, {
    ok: true,
    capability: "observability",
    version: "0.3.0",
    subject: exactSubject,
    revision: exactRevision,
    cloudflareVersionId: exactCloudflareVersionId,
    providerRecordsClaimed: false,
    counts: {
      readinessRequests: 3,
      maximumReadinessRequests: 6,
      pollIntervalMilliseconds: 30_000,
    },
    checks: ["canonical-diagnostics-route-ready"],
  });
  assert.deepEqual(
    requests.map(({ url, init }) => ({
      url,
      method: init.method,
      signal: init.signal,
    })),
    Array.from({ length: 3 }, () => ({
      url: `https://diagnostics-certification.example/api/certification/diagnostics?readiness=${exactCloudflareVersionId}`,
      method: "GET",
      signal: { bounded: true },
    })),
  );
  assert.deepEqual(waits, [30_000, 30_000]);
});

test("deployment readiness stops after six status-only probes", async () => {
  const { waitForObservabilityErrorDiagnosticsReadinessForTesting } =
    await loadModule(exercisePath);
  let requests = 0;
  const waits = [];

  await assert.rejects(
    () =>
      waitForObservabilityErrorDiagnosticsReadinessForTesting(
        {
          baseUrl: "https://diagnostics-certification.example/",
          revision: exactRevision,
          cloudflareVersionId: exactCloudflareVersionId,
        },
        {
          async fetch() {
            requests += 1;
            return new Response(null, { status: 404 });
          },
          createTimeoutSignal() {
            return { bounded: true };
          },
          async wait(milliseconds) {
            waits.push(milliseconds);
          },
        },
      ),
    (error) => error?.code === "READINESS_STATUS_UNEXPECTED",
  );
  assert.equal(requests, 6);
  assert.deepEqual(waits, [30_000, 30_000, 30_000, 30_000, 30_000]);
});

test("deployment readiness fails closed on an unexpected status", async () => {
  const { waitForObservabilityErrorDiagnosticsReadinessForTesting } =
    await loadModule(exercisePath);
  let requests = 0;
  const waits = [];

  await assert.rejects(
    () =>
      waitForObservabilityErrorDiagnosticsReadinessForTesting(
        {
          baseUrl: "https://diagnostics-certification.example/",
          revision: exactRevision,
          cloudflareVersionId: exactCloudflareVersionId,
        },
        {
          async fetch() {
            requests += 1;
            return new Response(null, { status: requests === 1 ? 403 : 204 });
          },
          createTimeoutSignal() {
            return { bounded: true };
          },
          async wait(milliseconds) {
            waits.push(milliseconds);
          },
        },
      ),
    (error) => error?.code === "READINESS_STATUS_UNEXPECTED",
  );
  assert.equal(requests, 1);
  assert.deepEqual(waits, []);
});

test("the deployed exercise is bounded to three server cases and reads content only for the controlled safe result", async () => {
  const { exerciseObservabilityErrorDiagnosticsForTesting } =
    await loadModule(exercisePath);
  const requests = [];
  const result = await exerciseObservabilityErrorDiagnosticsForTesting(
    {
      baseUrl: "https://diagnostics-certification.example/",
      revision: exactRevision,
    },
    {
      async fetch(url, init) {
        requests.push({ url, init });
        if (url.includes("next-request-error")) {
          return responseWithoutReadableContent(500);
        }
        if (url.includes("selected-server-catch")) {
          return responseWithoutReadableContent(204);
        }
        if (url.includes("diagnostic-failure-containment")) {
          return {
            status: 200,
            async json() {
              return {
                ok: true,
                diagnosticAttempts: 1,
                deliveryResult: "provider-rejected",
                applicationResult: "preserved",
                healthRecords: 1,
                originalRecords: 1,
                recursiveDiagnosticAttempts: 0,
                scheduledTasks: 1,
              };
            },
          };
        }
        throw new Error("unexpected request");
      },
      createTimeoutSignal(milliseconds) {
        assert.equal(milliseconds, 10_000);
        return { bounded: true };
      },
    },
  );

  assert.deepEqual(result, {
    ok: true,
    capability: "observability",
    version: "0.3.0",
    subject: exactSubject,
    revision: exactRevision,
    cases: serverCases,
    providerRecordsClaimed: false,
    counts: {
      cases: 3,
      captureInvocations: 3,
      acceptedOriginals: 3,
      syntheticApplicationRequests: 3,
      expectedWorkersRecords: 4,
      expectedBetterStackRecords: 2,
      diagnosticDeliveryFailures: 1,
    },
    checks: [
      "next-request-error-contained",
      "selected-server-catch-preserved",
      "diagnostic-failure-contained",
    ],
  });
  assert.equal(requests.length, 3);
  assert.equal(requests.every(({ init }) => init.method === "GET"), true);
  assert.equal(
    requests.every(({ init }) => init.signal?.bounded === true),
    true,
  );
});

test("the deployed fixture overrides and restores the request-scoped Cloudflare context without replacing the platform global", async () => {
  const { ModuleKind, ScriptTarget, transpileModule } =
    requireFromBuilderCore("typescript");
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "diagnostics-cloudflare-context-"),
  );
  const routeModulePath = join(temporaryRoot, "route.mjs");
  const reporterModulePath = join(temporaryRoot, "server-reporter.mjs");
  const contextKey = Symbol.for("__cloudflare-context__");
  const leaseKey = Symbol.for(
    "__observability-diagnostics-certification-lease__",
  );
  const previousContextDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    contextKey,
  );
  const previousFetch = globalThis.fetch;
  const previousConsoleInfo = console.info;
  const scheduled = [];
  const providerRequests = [];
  const cloudflareContext = {
    env: {
      BETTER_STACK_INGESTING_HOST: "provider.example",
      BETTER_STACK_SOURCE_TOKEN: "provider-placeholder",
      CF_VERSION_METADATA: { id: exactCloudflareVersionId },
    },
    ctx: {
      waitUntil(task) {
        scheduled.push(Promise.resolve(task));
      },
    },
  };
  const initialEnvironment = cloudflareContext.env;
  const initialExecutionContext = cloudflareContext.ctx;
  let activeCloudflareContext = cloudflareContext;

  try {
    const routeSource = await readFile(
      join(
        fixtureRoot,
        "apps/web/app/api/certification/diagnostics/route.ts",
      ),
      "utf8",
    );
    const routeJavaScript = transpileModule(routeSource, {
      compilerOptions: {
        module: ModuleKind.ESNext,
        target: ScriptTarget.ES2022,
      },
    }).outputText.replace(
      '"../../../../src/infrastructure/observability/server-reporter"',
      '"./server-reporter.mjs"',
    );
    await writeFile(routeModulePath, routeJavaScript, "utf8");
    await writeFile(
      reporterModulePath,
      `const contextKey = Symbol.for("__cloudflare-context__");

export async function reportCaughtServerError(_error, context) {
  const runtime = Reflect.get(globalThis, contextKey);
  console.info({
    event_name: "server.caught.error",
    correlation_id: context.correlationId,
    attributes: {
      capture_mechanism: "selected-catch",
      handled: true,
      operation: context.operation,
    },
  });
  const delivery = (async () => {
    try {
      const response = await fetch(
        \`https://\${runtime.env.BETTER_STACK_INGESTING_HOST}\`,
        { method: "POST" },
      );
      if (response.status !== 202) {
        console.info({
          event_name: "observability.delivery.failed",
          attributes: { reason: "provider-rejected", sink: "better-stack" },
        });
      }
    } catch {
      console.info({
        event_name: "observability.delivery.failed",
        attributes: { reason: "sink-threw", sink: "better-stack" },
      });
    }
  })();
  runtime.ctx.waitUntil(delivery);
}
`,
      "utf8",
    );
    Object.defineProperty(globalThis, contextKey, {
      configurable: true,
      get: () => activeCloudflareContext,
    });
    console.info = () => undefined;
    globalThis.fetch = async (_url, init) => {
      providerRequests.push(init?.method);
      return new Response(null, { status: 202 });
    };

    const route = await import(`${pathToFileURL(routeModulePath).href}?test=${Date.now()}`);
    const markerSuffix = exactRevision.slice(0, 16);
    const readinessRequest = new Request(
      `https://diagnostics-certification.example/api/certification/diagnostics?readiness=${exactCloudflareVersionId}`,
    );
    const otherVersionReadinessRequest = new Request(
      `https://diagnostics-certification.example/api/certification/diagnostics?readiness=${otherCloudflareVersionId}`,
    );
    const requestFor = (name) =>
      new Request(
        `https://diagnostics-certification.example/api/certification/diagnostics?case=${name}&marker=diagnostics-${name === "selected-server-catch" ? "server" : "failure"}-${markerSuffix}`,
      );

    const readyResponse = await route.GET(readinessRequest);
    assert.equal(readyResponse.status, 204);
    const otherVersionResponse = await route.GET(otherVersionReadinessRequest);
    assert.equal(otherVersionResponse.status, 503);
    cloudflareContext.env = {};
    const missingProviderResponse = await route.GET(readinessRequest);
    assert.equal(missingProviderResponse.status, 503);
    cloudflareContext.env = initialEnvironment;

    const selectedResponse = await route.GET(
      requestFor("selected-server-catch"),
    );
    assert.equal(selectedResponse.status, 204);
    assert.equal(cloudflareContext.env, initialEnvironment);
    assert.equal(cloudflareContext.ctx, initialExecutionContext);
    await Promise.allSettled(scheduled.splice(0));

    const failureResponse = await route.GET(
      requestFor("diagnostic-failure-containment"),
    );
    assert.equal(failureResponse.status, 200);
    assert.deepEqual(await failureResponse.json(), {
      ok: true,
      diagnosticAttempts: 1,
      deliveryResult: "provider-rejected",
      applicationResult: "preserved",
      healthRecords: 1,
      originalRecords: 1,
      recursiveDiagnosticAttempts: 0,
      scheduledTasks: 1,
    });
    assert.equal(cloudflareContext.env, initialEnvironment);
    assert.equal(cloudflareContext.ctx, initialExecutionContext);
    assert.deepEqual(providerRequests, ["POST"]);

    const cleanupEnvironment = {
      BETTER_STACK_INGESTING_HOST: "provider.example",
      BETTER_STACK_SOURCE_TOKEN: "provider-placeholder",
    };
    const cleanupExecutionContext = {
      waitUntil(task) {
        scheduled.push(Promise.resolve(task));
      },
    };
    const cleanupTarget = {
      env: cleanupEnvironment,
      ctx: cleanupExecutionContext,
    };
    const restorationAttempts = [];
    activeCloudflareContext = new Proxy(cleanupTarget, {
      set(target, property, value) {
        if (property === "env" && value === cleanupEnvironment) {
          restorationAttempts.push("env");
          throw new Error("synthetic environment restoration failure");
        }
        if (property === "ctx" && value === cleanupExecutionContext) {
          restorationAttempts.push("ctx");
        }
        return Reflect.set(target, property, value);
      },
    });
    const fetchBeforeFailedCleanup = globalThis.fetch;
    const consoleBeforeFailedCleanup = console.info;

    const failedCleanupResponse = await route.GET(
      requestFor("diagnostic-failure-containment"),
    );
    assert.equal(failedCleanupResponse.status, 500);
    assert.deepEqual(
      new Set(restorationAttempts),
      new Set(["env", "ctx"]),
    );
    assert.equal(cleanupTarget.ctx, cleanupExecutionContext);
    assert.equal(globalThis.fetch, fetchBeforeFailedCleanup);
    assert.equal(console.info, consoleBeforeFailedCleanup);
    assert.equal(Reflect.get(globalThis, leaseKey), false);
  } finally {
    await Promise.allSettled(scheduled.splice(0));
    globalThis.fetch = previousFetch;
    console.info = previousConsoleInfo;
    Reflect.deleteProperty(globalThis, leaseKey);
    if (previousContextDescriptor === undefined) {
      Reflect.deleteProperty(globalThis, contextKey);
    } else {
      Object.defineProperty(globalThis, contextKey, previousContextDescriptor);
    }
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("the current fixture overlay uses protected transport without changing historical fixture bytes", async (context) => {
  const { overlayObservabilityDiagnosticsFixtures } = await loadModule(runnerPath);
  const root = await mkdtemp(join(tmpdir(), "observability-protected-fixture-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const historicalSpec = join(fixtureRoot, "observability-error-diagnostics.spec.ts");
  const historicalRoute = join(fixtureRoot, "apps/web/app/api/certification/diagnostics/route.ts");
  const transportPath = "apps/web/tests/e2e/application-test.ts";
  const transportTemplate = join(repositoryRoot, "packages/builder-core/templates/common/application-environments", transportPath);
  const [originalSpec, originalRoute, originalTransport] = await Promise.all([
    readFile(historicalSpec, "utf8"), readFile(historicalRoute, "utf8"), readFile(transportTemplate, "utf8"),
  ]);
  await mkdir(dirname(join(root, transportPath)), { recursive: true });
  await writeFile(join(root, transportPath), originalTransport);
  await overlayObservabilityDiagnosticsFixtures(root, { hosted: true });
  const [spec, route, transport] = await Promise.all([
    readFile(join(root, "apps/web/tests/e2e/observability-error-diagnostics.spec.ts"), "utf8"),
    readFile(join(root, "apps/web/app/api/certification/diagnostics/route.ts"), "utf8"),
    readFile(join(root, transportPath), "utf8"),
  ]);
  assert.match(spec, /import \{ expect, test \} from "\.\/application-test"/u);
  assert.match(spec, /await page\.goto\("\/certification\/diagnostics"\)/u);
  assert.match(spec, /await route\.fallback\(\)/u);
  assert.doesNotMatch(spec, /await route\.continue\(\)|page\.request\.get\(/u);
  assert.match(spec, /expect\(diagnosticNavigationRequests\)\.toBe\(2\)/u);
  assert.ok(spec.includes(currentSubject.behaviorContractDigest));
  assert.match(transport, /OBSERVABILITY_DIAGNOSTICS_SCOPE !== "browser-only"\) await transport\.waitForApplication\(\)/u);
  assert.match(transport, /await transport\.installBrowserProtection\(context\)/u);
  assert.match(route, /APPLICATION_ENVIRONMENT: isRecord\(previousEnvironment\) \? previousEnvironment\.APPLICATION_ENVIRONMENT : undefined/u);
  assert.equal(await readFile(historicalSpec, "utf8"), originalSpec);
  assert.equal(await readFile(historicalRoute, "utf8"), originalRoute);
  assert.equal(await readFile(transportTemplate, "utf8"), originalTransport);
  await assert.rejects(overlayObservabilityDiagnosticsFixtures(root), { code: "CERTIFICATION_FIXTURE_OVERLAY_FAILED" });
});

test("protected diagnostic readiness uses scoped credentials and requires separate anonymous denial", async () => {
  const { waitForProtectedObservabilityDiagnosticsReadiness } = await loadModule(exercisePath);
  const origin = "https://integration-test-deploy.qa-team.workers.dev";
  const options = { baseUrl: origin, revision: exactRevision, cloudflareVersionId: exactCloudflareVersionId, clientId: "synthetic-id", clientSecret: "synthetic-secret" };
  const requests = [];
  const adapter = {
    createTimeoutSignal: () => new AbortController().signal,
    wait: async () => {},
    fetch: async (url, init) => {
      requests.push({ url, init });
      return new Response(null, { status: init.headers ? 204 : 403 });
    },
  };
  const receipt = await waitForProtectedObservabilityDiagnosticsReadiness(options, adapter);
  assert.deepEqual(receipt.subject, currentSubject);
  assert.equal(receipt.anonymousStatus, 403);
  assert.equal(receipt.counts.maximumReadinessRequests, 5);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, `${origin}/api/certification/diagnostics?readiness=${exactCloudflareVersionId}`);
  assert.deepEqual(requests[0].init.headers, { "CF-Access-Client-Id": "synthetic-id", "CF-Access-Client-Secret": "synthetic-secret" });
  assert.equal(requests[1].url, requests[0].url);
  assert.equal(requests[1].init.headers, undefined);
  assert.ok(requests.every(({ init }) => init.redirect === "error"));
  await assert.rejects(waitForProtectedObservabilityDiagnosticsReadiness({ ...options, clientSecret: "" }, adapter), { code: "EXERCISE_ACCESS_INVALID" });
  await assert.rejects(waitForProtectedObservabilityDiagnosticsReadiness({ ...options, baseUrl: "https://unrelated.example.com" }, adapter), { code: "EXERCISE_BASE_URL_INVALID" });
  assert.equal(requests.length, 2);
  await assert.rejects(waitForProtectedObservabilityDiagnosticsReadiness(options, { ...adapter, fetch: async () => new Response(null, { status: 204 }) }), { code: "READINESS_ANONYMOUS_ACCESS_UNEXPECTED" });
  await assert.rejects(waitForProtectedObservabilityDiagnosticsReadiness(options, { ...adapter, fetch: async () => new Response(null, { status: 302 }) }), { code: "READINESS_STATUS_UNEXPECTED" });

  let attempts = 0;
  await assert.rejects(waitForProtectedObservabilityDiagnosticsReadiness(options, {
    ...adapter,
    fetch: async (_url, init) => {
      assert.ok(init.headers);
      attempts += 1;
      return new Response(null, { status: 503 });
    },
  }), { code: "READINESS_STATUS_UNEXPECTED" });
  assert.equal(attempts, 5);
});

test("the protected server exercise preserves the bounded current diagnostic cases", async () => {
  const { exerciseProtectedObservabilityDiagnostics } = await loadModule(exercisePath);
  const origin = "https://integration-test-deploy.qa-team.workers.dev";
  const input = { baseUrl: origin, revision: exactRevision, clientId: "synthetic-id", clientSecret: "synthetic-secret" };
  const requests = [];
  const statuses = [500, 204, 200];
  const safeFailureResult = { ok: true, diagnosticAttempts: 1, deliveryResult: "provider-rejected", applicationResult: "preserved", healthRecords: 1, originalRecords: 1, recursiveDiagnosticAttempts: 0, scheduledTasks: 1 };
  const adapter = {
    createTimeoutSignal: () => new AbortController().signal,
    fetch: async (url, options) => {
      requests.push({ url: new URL(url), options });
      const status = statuses.shift();
      return status === 200 ? Response.json(safeFailureResult) : new Response(null, { status });
    },
  };
  const receipt = await exerciseProtectedObservabilityDiagnostics(input, adapter);
  assert.deepEqual(receipt.subject, currentSubject);
  assert.equal(receipt.counts.syntheticApplicationRequests, 3);
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get("case")), serverCases);
  assert.ok(requests.every(({ url, options }) => url.origin === origin && options.redirect === "error" && options.headers["CF-Access-Client-Id"] === "synthetic-id"));
  let redirectAttempts = 0;
  await assert.rejects(exerciseProtectedObservabilityDiagnostics(input, {
    ...adapter,
    fetch: async () => { redirectAttempts += 1; return new Response(null, { status: 302 }); },
  }), { code: "EXERCISE_STATUS_UNEXPECTED" });
  assert.equal(redirectAttempts, 1);
});

test("route and browser receipts reconcile to the frozen eight-case matrix", async () => {
  const { reconcileObservabilityErrorDiagnosticsReceipts, reconcileProtectedObservabilityDiagnosticsReceipts } =
    await loadModule(exercisePath);
  const routeReceipt = {
    ok: true,
    capability: "observability",
    version: "0.3.0",
    subject: exactSubject,
    revision: exactRevision,
    cases: serverCases,
    providerRecordsClaimed: false,
    counts: {
      cases: 3,
      captureInvocations: 3,
      acceptedOriginals: 3,
      syntheticApplicationRequests: 3,
      expectedWorkersRecords: 4,
      expectedBetterStackRecords: 2,
      diagnosticDeliveryFailures: 1,
    },
  };
  const browserReceipt = {
    ok: true,
    capability: "observability",
    version: "0.3.0",
    subject: exactSubject,
    revision: exactRevision,
    cases: browserCases,
    scope: "browser-only",
    providerRecordsClaimed: false,
    eventIdentifiers: Array.from(
      { length: 5 },
      (_, index) => `00000000-0000-4000-8000-00000000000${index}`,
    ),
    counts: {
      cases: 5,
      captureInvocations: 6,
      acceptedOriginals: 5,
      syntheticApplicationRequests: 7,
      expectedWorkersRecords: 5,
      expectedBetterStackRecords: 5,
      diagnosticDeliveryFailures: 0,
    },
  };

  const readinessReceipt = {
    ok: true, capability: "observability", version: "0.4.0", subject: currentSubject,
    revision: exactRevision, cloudflareVersionId: exactCloudflareVersionId,
    anonymousStatus: 403, providerRecordsClaimed: false,
    counts: { readinessRequests: 5, maximumReadinessRequests: 5, pollIntervalMilliseconds: 30_000 },
    checks: ["canonical-diagnostics-route-ready"],
  };
  assert.throws(() => reconcileProtectedObservabilityDiagnosticsReceipts(routeReceipt, browserReceipt, readinessReceipt, exactRevision), { code: "RECEIPT_COUNTS_INVALID" });
  const current = (receipt) => ({ ...receipt, version: "0.4.0", subject: currentSubject });
  const currentBrowser = current(browserReceipt);
  const protectedCounts = reconcileProtectedObservabilityDiagnosticsReceipts(current(routeReceipt), currentBrowser, readinessReceipt, exactRevision).counts;
  assert.equal(protectedCounts.syntheticApplicationRequests, 10);
  assert.equal(protectedCounts.readinessRequests, 6);
  assert.equal(protectedCounts.totalTargetedRequests, 16);
  assert.equal(protectedCounts.maximumSyntheticApplicationRequests, 16);
  assert.equal(protectedCounts.expectedBetterStackRecords, 7);
  assert.throws(() => reconcileProtectedObservabilityDiagnosticsReceipts(current(routeReceipt), browserReceipt, readinessReceipt, exactRevision), { code: "RECEIPT_COUNTS_INVALID" });
  for (const drifted of [
    { ...readinessReceipt, anonymousStatus: 204 },
    { ...readinessReceipt, counts: { ...readinessReceipt.counts, readinessRequests: 6 } },
    { ...readinessReceipt, revision: "7".repeat(40) },
  ]) {
    assert.throws(() => reconcileProtectedObservabilityDiagnosticsReceipts(current(routeReceipt), currentBrowser, drifted, exactRevision), { code: "RECEIPT_READINESS_INVALID" });
  }

  assert.deepEqual(
    reconcileObservabilityErrorDiagnosticsReceipts(
      routeReceipt,
      browserReceipt,
      exactRevision,
    ),
    {
      ok: true,
      capability: "observability",
      version: "0.3.0",
      subject: exactSubject,
      revision: exactRevision,
      cases: [...browserCases, ...serverCases],
      providerRecordsClaimed: false,
      counts: {
        cases: 8,
        captureInvocations: 9,
        acceptedOriginals: 8,
        syntheticApplicationRequests: 10,
        maximumSyntheticApplicationRequests: 16,
        expectedWorkersRecords: 9,
        expectedBetterStackRecords: 7,
        diagnosticDeliveryFailures: 1,
      },
      checks: [
        "exact-case-matrix",
        "duplicate-suppression",
        "bounded-application-requests",
        "controlled-diagnostic-failure",
      ],
    },
  );

  const drifted = structuredClone(browserReceipt);
  drifted.counts.acceptedOriginals = 6;
  assert.throws(
    () =>
      reconcileObservabilityErrorDiagnosticsReceipts(
        routeReceipt,
        drifted,
        exactRevision,
      ),
    (error) => error?.code === "RECEIPT_COUNTS_INVALID",
  );

  const reorderedRoute = structuredClone(routeReceipt);
  reorderedRoute.subject = {
    behaviorContractDigest: exactSubject.behaviorContractDigest,
    descriptorVersion: exactSubject.descriptorVersion,
  };
  reorderedRoute.counts = Object.fromEntries(
    Object.entries(reorderedRoute.counts).reverse(),
  );
  const reorderedBrowser = structuredClone(browserReceipt);
  reorderedBrowser.subject = {
    behaviorContractDigest: exactSubject.behaviorContractDigest,
    descriptorVersion: exactSubject.descriptorVersion,
  };
  reorderedBrowser.counts = Object.fromEntries(
    Object.entries(reorderedBrowser.counts).reverse(),
  );
  assert.equal(
    reconcileObservabilityErrorDiagnosticsReceipts(
      reorderedRoute,
      reorderedBrowser,
      exactRevision,
    ).ok,
    true,
  );
});

test("the current diagnostics certification has no dispatchable predecessor path", async () => {
  for (const path of retiredCertificationPaths) {
    assert.equal(await pathExists(resolve(repositoryRoot, path)), false, path);
  }

  const workspace = JSON.parse(
    await readFile(resolve(repositoryRoot, "package.json"), "utf8"),
  );
  assert.equal(
    workspace.scripts["verify:production-observability-certification"],
    undefined,
  );

  const deploymentPolicy = await readFile(
    resolve(repositoryRoot, "docs/governance/shared-test-deployment.md"),
    "utf8",
  );
  assert.doesNotMatch(
    deploymentPolicy,
    /production-observability-certification/u,
  );

  const enforcementMap = await readFile(
    resolve(repositoryRoot, "docs/architecture/enforcement-map.md"),
    "utf8",
  );
  assert.doesNotMatch(
    enforcementMap,
    /verify:production-observability-certification/u,
  );
});

test("the Cloudflare deployment sanitizer requires the explicit current subject version", async () => {
  const { createCloudflareDeploymentReceiptForTesting } = await loadModule(
    resolve(repositoryRoot, "scripts/create-cloudflare-deployment-receipt.mjs"),
  );
  const input = {
    rawInput: JSON.stringify([
      {
        id: "11111111-2222-4333-8444-555555555555",
        created_on: "2026-08-14T12:00:00.000Z",
        versions: [
          {
            version_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            percentage: 100,
          },
        ],
      },
    ]),
    revision: exactRevision,
    worker: "test-deploy",
  };
  assert.throws(
    () => createCloudflareDeploymentReceiptForTesting(input),
    (error) => error?.code === "DEPLOYMENT_RECEIPT_VERSION_INVALID",
  );
  assert.throws(
    () =>
      createCloudflareDeploymentReceiptForTesting({
        ...input,
        capabilityVersion: "0.2.0",
      }),
    (error) => error?.code === "DEPLOYMENT_RECEIPT_VERSION_INVALID",
  );
  assert.deepEqual(
    createCloudflareDeploymentReceiptForTesting({
      ...input,
      capabilityVersion: "0.3.0",
    }),
    {
      ok: true,
      capability: "observability",
      version: "0.3.0",
      worker: "test-deploy",
      gitRevision: exactRevision,
      cloudflareDeploymentId: "11111111-2222-4333-8444-555555555555",
      cloudflareVersionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      checks: [
        "git-revision-validated",
        "worker-validated",
        "latest-deployment-selected",
        "single-version-100-percent",
      ],
    },
  );
});

test("protected baseline admission accepts only a parked version and its distinct failed cleanup and exercise runs", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const admission = workflow.jobs["verify-and-deploy"].steps.find(({ name }) => name === "Validate trusted request");
  const baseline = {
    GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", OBSERVABILITY_MODE: "baseline",
    OBSERVABILITY_EXERCISE_RUN_ID: "56", OBSERVABILITY_CLEANUP_RUN_ID: "78",
    OBSERVABILITY_EXPECTED_PARKED_VERSION: "11111111-1111-4111-8111-111111111111",
  };
  const run = (override = {}) => execFileAsync("/bin/bash", ["-e", "-c", admission.run], {
    cwd: repositoryRoot, env: { ...baseline, ...override }, timeout: 2000,
  });
  await run();
  for (const override of [
    { OBSERVABILITY_EXERCISE_RUN_ID: "" }, { OBSERVABILITY_CLEANUP_RUN_ID: "56" },
    { OBSERVABILITY_EXPECTED_PARKED_VERSION: "11111111" },
    { OBSERVABILITY_EXPECTED_CLEANED_VERSION: baseline.OBSERVABILITY_EXPECTED_PARKED_VERSION },
    { OBSERVABILITY_BASELINE_RUN_ID: "90" }, { ANALYTICS_CLEANUP_RUN_ID: "12" },
    { GITHUB_RUN_ATTEMPT: "2" },
  ]) await assert.rejects(run(override), { code: 1 });
});

test("the prepared workflow is manual, exact-revision, protected, single-attempt, bounded, pinned, and secret-isolated", async () => {
  const [source, providerTemplate, pageFixture, routeFixture, browserFixture] =
    await Promise.all([
      readFile(workflowPath, "utf8"),
      readOptionalFile(providerTemplatePath),
      readFile(
        join(fixtureRoot, "apps/web/app/certification/diagnostics/page.tsx"),
        "utf8",
      ),
      readFile(
        join(
          fixtureRoot,
          "apps/web/app/api/certification/diagnostics/route.ts",
        ),
        "utf8",
      ),
      readFile(
        join(fixtureRoot, "observability-error-diagnostics.spec.ts"),
        "utf8",
      ),
    ]);
  const workflow = parseYaml(source);

  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), [
    "analytics_cleanup_run_id", "analytics_exercise_run_id", "exercise_run_id", "expected_cleaned_version",
    "expected_parked_version", "expected_revision", "mode", "observability_baseline_run_id", "observability_cleanup_run_id",
  ]);
  assert.deepEqual(inputs.mode.options, ["exercise", "cleanup", "reconcile", "baseline"]);
  assert.equal(inputs.mode.required, true);
  assert.equal(inputs.expected_revision.required, true);
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(workflow.concurrency, {
    group: "integration-test-deploy",
    "cancel-in-progress": false,
    queue: "max",
  });
  assert.deepEqual(Object.keys(workflow.jobs), ["verify-and-deploy"]);
  const job = workflow.jobs["verify-and-deploy"];
  assert.equal(job.if, "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main'");
  assert.deepEqual(job.environment, { name: "integration-test-deploy", url: "${{ vars.DEPLOY_URL }}" });
  assert.equal(job.env.APPLICATION_ENVIRONMENT, "staging");
  assert.equal(job.env.CLOUDFLARE_ENV, "staging");
  assert.equal(job.env.BUILD_SOURCE_REVISION, "${{ github.sha }}");
  assert.equal(job.env.EXPECTED_REVISION, "${{ inputs.expected_revision }}");
  assert.equal(Object.hasOwn(job.env, "CERTIFICATION_ROOT"), false);
  assert.equal("continue-on-error" in job || "strategy" in job, false);

  const steps = new Map(job.steps.map((step, index) => [step.name, { ...step, index }]));
  const admission = steps.get("Validate trusted request");
  const request = { GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1" };
  const runAdmission = (env) => execFileAsync("/bin/bash", ["-e", "-c", admission.run], {
    cwd: repositoryRoot, env: { ...request, ...env }, timeout: 2000,
  });
  await runAdmission({ OBSERVABILITY_MODE: "exercise", ANALYTICS_EXERCISE_RUN_ID: "12", ANALYTICS_CLEANUP_RUN_ID: "34", OBSERVABILITY_EXERCISE_RUN_ID: "" });
  await runAdmission({ OBSERVABILITY_MODE: "cleanup", ANALYTICS_EXERCISE_RUN_ID: "", ANALYTICS_CLEANUP_RUN_ID: "", OBSERVABILITY_EXERCISE_RUN_ID: "56" });
  await runAdmission({ OBSERVABILITY_MODE: "exercise", OBSERVABILITY_CLEANUP_RUN_ID: "78" });
  await runAdmission({ OBSERVABILITY_MODE: "exercise", OBSERVABILITY_BASELINE_RUN_ID: "90" });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "exercise", OBSERVABILITY_BASELINE_RUN_ID: "90", OBSERVABILITY_CLEANUP_RUN_ID: "78" }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "exercise", OBSERVABILITY_BASELINE_RUN_ID: "90", ANALYTICS_EXERCISE_RUN_ID: "12", ANALYTICS_CLEANUP_RUN_ID: "34" }), { code: 1 });
  const recoveryRequest = {
    OBSERVABILITY_MODE: "reconcile", OBSERVABILITY_EXERCISE_RUN_ID: "56", OBSERVABILITY_CLEANUP_RUN_ID: "78",
    OBSERVABILITY_EXPECTED_CLEANED_VERSION: "11111111-1111-4111-8111-111111111111",
  };
  await runAdmission(recoveryRequest);
  for (const override of [
    { OBSERVABILITY_EXPECTED_CLEANED_VERSION: "" },
    { OBSERVABILITY_EXPECTED_CLEANED_VERSION: "11111111" },
    { OBSERVABILITY_CLEANUP_RUN_ID: "56" },
    { ANALYTICS_CLEANUP_RUN_ID: "78" },
    { OBSERVABILITY_MODE: "cleanup" },
  ]) await assert.rejects(runAdmission({ ...recoveryRequest, ...override }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "exercise", ANALYTICS_EXERCISE_RUN_ID: "12", ANALYTICS_CLEANUP_RUN_ID: "34", OBSERVABILITY_CLEANUP_RUN_ID: "78" }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "exercise", ANALYTICS_EXERCISE_RUN_ID: "12", ANALYTICS_CLEANUP_RUN_ID: "", OBSERVABILITY_EXERCISE_RUN_ID: "" }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "cleanup", ANALYTICS_EXERCISE_RUN_ID: "12", ANALYTICS_CLEANUP_RUN_ID: "", OBSERVABILITY_EXERCISE_RUN_ID: "56" }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "cleanup", GITHUB_REF: "refs/heads/branch", OBSERVABILITY_EXERCISE_RUN_ID: "56" }), { code: 1 });
  await assert.rejects(runAdmission({ OBSERVABILITY_MODE: "cleanup", GITHUB_RUN_ATTEMPT: "2", OBSERVABILITY_EXERCISE_RUN_ID: "56" }), { code: 1 });

  assert.deepEqual(steps.get("Check out repository").with, {
    "fetch-depth": 0, ref: "${{ github.sha }}", "persist-credentials": false,
  });
  assert.deepEqual(steps.get("Set up pnpm and Node.js").with, {
    version: "11.28.1", runtime: "node@22.23.2", cache: false, install: false,
  });
  for (const { uses } of job.steps.filter(({ uses }) => uses !== undefined)) {
    assert.equal(isPinnedGitHubActionReference(uses, uses.split("@")[0]), true);
  }
  assert.match(steps.get("Verify approved revision and subject").run, /node scripts\/verify-approved-revision\.mjs/u);
  // The Worker guard imports compiled builder-core even in cleanup and reconciliation.
  assert.equal(steps.get("Install and build trusted source").if, undefined);
  assert.doesNotMatch(steps.get("Install and build trusted source").run, /check:capability-certification/u);
  assert.equal(steps.get("Check capability certification").if, "inputs.mode == 'exercise'");
  assert.match(steps.get("Check capability certification").run, /pnpm run check:capability-certification/u);
  assert.match(steps.get("Verify fresh local scaffold").run, /certify-observability-error-diagnostics\.mjs --revision "\$GITHUB_SHA"/u);
  const createCandidate = steps.get("Create deployment candidate");
  assert.match(createCandidate.run, /CERTIFICATION_ROOT="\$RUNNER_TEMP\/observability-error-diagnostics-certification\/project"/u);
  assert.match(createCandidate.run, /printf 'CERTIFICATION_ROOT=%s\\n' "\$CERTIFICATION_ROOT" >> "\$GITHUB_ENV"/u);
  assert.match(steps.get("Verify deployment candidate before certification fixtures").run, /verifyGeneratedProject[\s\S]+requireAppRuntimeEvidence\(runtime/u);
  assert.match(steps.get("Add certification fixtures").run, /overlayObservabilityDiagnosticsFixtures/u);
  const prepare = steps.get("Prepare deployment candidate").run;
  assert.match(prepare, /check:environment:deployment[\s\S]+check:prepared-artifact record staging/u);
  const testPrepared = steps.get("Test prepared certification candidate");
  assert.equal(testPrepared.if, "inputs.mode == 'exercise'");
  assert.match(testPrepared.run, /test:integration:cloudflare[\s\S]+check:prepared-artifact verify staging[\s\S]+playwright\.preview\.config\.ts[\s\S]+check:prepared-artifact verify staging/u);

  const exerciseOrder = [
    "Validate trusted request", "Check capability certification", "Verify fresh local scaffold", "Add certification fixtures",
    "Prepare deployment candidate", "Test prepared certification candidate", "Verify retained staging Worker", "Deploy certification Worker",
    "Upload deployed Worker identity", "Open protected Worker route", "Wait for deployed diagnostics readiness",
    "Exercise deployed server diagnostics", "Test deployed browser diagnostics",
    "Verify protected Worker after diagnostics", "Reconcile bounded certification matrix", "Upload certification receipts",
  ].map((name) => steps.get(name).index);
  assert.deepEqual(exerciseOrder, exerciseOrder.toSorted((left, right) => left - right));
  const retainedGuard = steps.get("Verify retained staging Worker");
  assert.equal(retainedGuard.if, "inputs.mode == 'exercise' || inputs.mode == 'baseline'");
  assert.equal(retainedGuard.env.OBSERVABILITY_CLEANUP_RUN_ID, "${{ inputs.observability_cleanup_run_id }}");
  assert.equal(retainedGuard.env.OBSERVABILITY_BASELINE_RUN_ID, "${{ inputs.observability_baseline_run_id }}");
  const baseline = steps.get("Deploy closed baseline Worker");
  assert.equal(baseline.if, "inputs.mode == 'baseline'");
  assert.match(baseline.run, /check:prepared-artifact verify staging[\s\S]+observability-staging-worker\.mjs verify-baseline-closed[\s\S]+opennextjs-cloudflare deploy --env staging --name integration-test-deploy[\s\S]+--x-provision=false --x-auto-create=false[\s\S]+observability-staging-worker\.mjs record-baseline/u);
  assert.doesNotMatch(baseline.run, /--secrets-file|observability-staging-worker\.mjs open/u);
  const baselineOrder = [
    "Create deployment candidate", "Pin deployment candidate revision", "Install deployment candidate",
    "Prepare deployment candidate", "Verify retained staging Worker", "Deploy closed baseline Worker",
    "Upload closed baseline identity",
  ].map(name => steps.get(name).index);
  assert.deepEqual(baselineOrder, baselineOrder.toSorted((left, right) => left - right));
  assert.equal(steps.get("Upload closed baseline identity").with.name, "observability-staging-baseline-identity");
  assert.equal(steps.get("Upload closed baseline identity").with.path, "${{ runner.temp }}/observability-staging/baseline-identity.json");
  assert.equal(steps.get("Upload closed baseline identity").with["retention-days"], 90);
  assert.equal(steps.get("Deploy certification Worker").if, "inputs.mode == 'exercise'");
  assert.equal(steps.get("Open protected Worker route").if, "inputs.mode == 'exercise'");
  assert.match(
    steps.get("Deploy certification Worker").run,
    /check:prepared-artifact verify staging[\s\S]+observability-staging-worker\.mjs verify-closed[\s\S]+opennextjs-cloudflare deploy --env staging --name integration-test-deploy[\s\S]+--secrets-file "\$SECRET_FILE"[\s\S]+observability-staging-worker\.mjs record/u,
  );
  assert.match(steps.get("Wait for deployed diagnostics readiness").run, /--protected-staging --wait-readiness[\s\S]+worker-identity\.json/u);
  assert.match(steps.get("Test deployed browser diagnostics").run, /playwright test --config playwright\.deployed\.config\.ts --retries=0 tests\/e2e\/observability-error-diagnostics\.spec\.ts/u);
  assert.match(steps.get("Reconcile bounded certification matrix").run, /--protected-staging --reconcile/u);
  assert.match(steps.get("Reconcile bounded certification matrix").run, /--readiness-receipt "\$RUNNER_TEMP\/observability-error-diagnostics-readiness-receipt\.json"/u);
  assert.match(steps.get("Close route after failed exercise").if, /failure\(\)[\s\S]+steps\.open\.outcome/u);
  assert.match(steps.get("Close route after failed exercise").run, /observability-staging-worker\.mjs close/u);
  assert.equal(steps.get("Close Worker and remove temporary secrets").if, "inputs.mode == 'cleanup'");
  assert.match(steps.get("Close Worker and remove temporary secrets").run, /observability-staging-worker\.mjs cleanup/u);
  assert.equal(steps.get("Reconcile previously cleaned Worker").if, "inputs.mode == 'reconcile'");
  assert.equal(steps.get("Reconcile previously cleaned Worker").run, "node scripts/observability-staging-worker.mjs reconcile");
  assert.equal(steps.get("Upload deployed Worker identity").with.name, "observability-staging-worker-identity");
  assert.equal(steps.get("Upload deployed Worker identity").with["retention-days"], 90);
  assert.equal(steps.get("Upload cleanup identity").with["retention-days"], 90);
  const recoveryUpload = steps.get("Upload staging recovery evidence");
  assert.match(recoveryUpload.if, /failure\(\) \|\| cancelled\(\)/u);
  assert.ok(recoveryUpload.index > steps.get("Upload cleanup identity").index);
  assert.deepEqual(recoveryUpload.with.path.trim().split("\n"), [
    "${{ runner.temp }}/observability-staging/deployed-version.json",
    "${{ runner.temp }}/observability-staging/cleanup-attempt.json",
  ]);
  assert.equal(recoveryUpload.with["if-no-files-found"], "ignore");
  assert.equal(steps.get("Upload cleaned version recovery identity").with.path, "${{ runner.temp }}/observability-staging/cleaned-version.json");
  assert.equal(steps.get("Upload certification receipts").with["retention-days"], 7);
  assert.match(steps.get("Upload certification receipts").with.path, /observability-error-diagnostics-readiness-receipt\.json/u);
  assert.doesNotMatch(steps.get("Upload certification receipts").with.path, /provider-secrets|cloudflare-deployments|raw|log|trace|screenshot|video/iu);

  const deploymentSecrets = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DEPLOY_API_TOKEN"];
  const accessSecrets = ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"];
  const secretSteps = {
    "Verify retained staging Worker": deploymentSecrets,
    "Deploy closed baseline Worker": deploymentSecrets,
    "Deploy certification Worker": [...deploymentSecrets, "BETTER_STACK_INGESTING_HOST", "BETTER_STACK_SOURCE_TOKEN"],
    "Open protected Worker route": deploymentSecrets,
    "Wait for deployed diagnostics readiness": accessSecrets,
    "Exercise deployed server diagnostics": accessSecrets,
    "Test deployed browser diagnostics": accessSecrets,
    "Verify protected Worker after diagnostics": deploymentSecrets,
    "Close route after failed exercise": deploymentSecrets,
    "Close Worker and remove temporary secrets": deploymentSecrets,
    "Reconcile previously cleaned Worker": deploymentSecrets,
  };
  const allowedSecrets = Object.entries(secretSteps).flatMap(([name, secrets]) =>
    secrets.map((secret) => 'jobs.verify-and-deploy.steps["' + name + '"].env.' + secret + ':secrets.' + secret),
  );
  assert.deepEqual(
    enumerateSecretReferences(workflow).map(({ path, reference }) => path + ":" + reference).sort(),
    allowedSecrets.sort(),
  );
  assert.doesNotMatch(
    source,
    /^  (?:pull_request|push|schedule):|continue-on-error|gh workflow run|wrangler\s+delete|betterstack\.com\/api|api\.betterstack|curl|retry/imu,
  );

  if (providerTemplate !== undefined) {
    for (const name of [...browserCases, ...serverCases]) {
      assert.match(providerTemplate, new RegExp(name, "u"));
    }
    assert.match(providerTemplate, /30 seconds/u);
    assert.match(providerTemplate, /20 polls/u);
    assert.match(providerTemplate, /ten-minute/u);
    assert.match(providerTemplate, /fifteen-minute/u);
    assert.match(providerTemplate, /seven days/u);
    assert.match(providerTemplate, /cleanup-recovery/u);
    assert.match(providerTemplate, /Certification unresolved prompts/u);
  }

  assert.match(pageFixture, /reportBrowserError/u);
  assert.match(pageFixture, /reportCaughtBrowserError/u);
  assert.match(pageFixture, /unhandledrejection/u);
  assert.match(pageFixture, /react-boundary/u);
  assert.match(routeFixture, /reportCaughtServerError/u);
  assert.doesNotMatch(routeFixture, /dispatchOperationalErrorReport/u);
  assert.match(
    routeFixture,
    /reportCaughtServerError[\s\S]+certification-failure/u,
  );
  assert.match(routeFixture, /provider-rejected/u);
  assert.match(routeFixture, /observability\.delivery\.failed/u);
  assert.match(browserFixture, /duplicate-suppression/u);
  assert.match(browserFixture, /local-full/u);
  assert.match(browserFixture, /browser-private-context-omitted/u);
  assert.match(browserFixture, /OBSERVABILITY_DIAGNOSTICS_BROWSER_RECEIPT_PATH/u);

  const allNewSources = [
    source,
    providerTemplate ?? "",
    pageFixture,
    routeFixture,
    browserFixture,
  ].join("\n");
  assert.doesNotMatch(
    allNewSources,
    /0\.2\.0|a4f15a132e08da307ab412673b02152fee8509c0cc1dabb4b60856abd61f5d97/u,
  );
});
