import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { isAnalyticsWorkersDevHostname } from "./lib/analytics-staging-origin.mjs";

const requestTimeoutMilliseconds = 10_000;
const readinessPollIntervalMilliseconds = 30_000;
const maximumReadinessRequests = 6;
const protectedMaximumReadinessRequests = 5;
const maximumSyntheticApplicationRequests = 16;
const maximumReceiptBytes = 4_096;
const exactRevisionPattern = /^[0-9a-f]{40}$/u;
const cloudflareVersionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const eventIdentifierPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const subject = Object.freeze({
  descriptorVersion: "0.3.0",
  behaviorContractDigest:
    "sha256:0fa9530d9b2b6de0438cadd400a80909e8f55a5cb6c3d7b3ecc59724088c5f43",
});
export const protectedObservabilityDiagnosticsSubject = Object.freeze({
  descriptorVersion: "0.4.0",
  behaviorContractDigest:
    "sha256:1da86ce88e9257fc0d33dfb0a9f379919c32b58f1337c4b4ae9699ded0770a16",
});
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
const routeCounts = Object.freeze({
  cases: 3,
  captureInvocations: 3,
  acceptedOriginals: 3,
  syntheticApplicationRequests: 3,
  expectedWorkersRecords: 4,
  expectedBetterStackRecords: 2,
  diagnosticDeliveryFailures: 1,
});
const browserCounts = Object.freeze({
  cases: 5,
  captureInvocations: 6,
  acceptedOriginals: 5,
  syntheticApplicationRequests: 7,
  expectedWorkersRecords: 5,
  expectedBetterStackRecords: 5,
  diagnosticDeliveryFailures: 0,
});

export class ObservabilityErrorDiagnosticsExerciseError extends Error {
  constructor(code) {
    super(`Observability error diagnostics exercise failed: ${code}`);
    this.name = "ObservabilityErrorDiagnosticsExerciseError";
    this.code = code;
  }
}

function createError(code) {
  return new ObservabilityErrorDiagnosticsExerciseError(code);
}

function readBaseUrl(value) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    const rootUrl = `${url.origin}/`;
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== "" ||
      (value !== url.origin && value !== rootUrl)
    ) {
      return undefined;
    }
    return rootUrl;
  } catch {
    return undefined;
  }
}

function readInput(input) {
  const baseUrl = readBaseUrl(input?.baseUrl);
  if (baseUrl === undefined) throw createError("EXERCISE_BASE_URL_INVALID");
  if (
    typeof input?.revision !== "string" ||
    !exactRevisionPattern.test(input.revision)
  ) {
    throw createError("EXERCISE_REVISION_INVALID");
  }
  return Object.freeze({ baseUrl, revision: input.revision });
}

function readReadinessInput(input) {
  const validatedInput = readInput(input);
  if (
    typeof input?.cloudflareVersionId !== "string" ||
    !cloudflareVersionIdPattern.test(input.cloudflareVersionId)
  ) {
    throw createError("READINESS_VERSION_INVALID");
  }
  return Object.freeze({
    ...validatedInput,
    cloudflareVersionId: input.cloudflareVersionId,
  });
}

function readAdapters(adapters) {
  if (
    adapters === null ||
    typeof adapters !== "object" ||
    typeof adapters.fetch !== "function" ||
    typeof adapters.createTimeoutSignal !== "function"
  ) {
    throw createError("EXERCISE_ADAPTER_INVALID");
  }
  return adapters;
}

function readReadinessAdapters(adapters) {
  const validatedAdapters = readAdapters(adapters);
  if (typeof validatedAdapters.wait !== "function") {
    throw createError("EXERCISE_ADAPTER_INVALID");
  }
  return validatedAdapters;
}

function hasExactKeys(value, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

function createRequests(input) {
  const markerSuffix = input.revision.slice(0, 16);
  const route = `${input.baseUrl}api/certification/diagnostics`;
  return Object.freeze([
    Object.freeze({
      url: `${route}?case=next-request-error&marker=diagnostics-next-${markerSuffix}`,
      expectedStatus: 500,
      check: "next-request-error-contained",
      readSafeResult: false,
    }),
    Object.freeze({
      url: `${route}?case=selected-server-catch&marker=diagnostics-server-${markerSuffix}`,
      expectedStatus: 204,
      check: "selected-server-catch-preserved",
      readSafeResult: false,
    }),
    Object.freeze({
      url: `${route}?case=diagnostic-failure-containment&marker=diagnostics-failure-${markerSuffix}`,
      expectedStatus: 200,
      check: "diagnostic-failure-contained",
      readSafeResult: true,
    }),
  ]);
}

function readFailureName(error) {
  try {
    return typeof error === "object" &&
      error !== null &&
      typeof error.name === "string"
      ? error.name
      : undefined;
  } catch {
    return undefined;
  }
}

async function runRequest(request, adapters) {
  let response;
  try {
    response = await adapters.fetch(request.url, {
      method: "GET",
      signal: adapters.createTimeoutSignal(requestTimeoutMilliseconds),
    });
  } catch (error) {
    const name = readFailureName(error);
    throw createError(
      name === "AbortError" || name === "TimeoutError"
        ? "EXERCISE_REQUEST_TIMEOUT"
        : "EXERCISE_REQUEST_FAILED",
    );
  }

  let status;
  try {
    status = response?.status;
  } catch {
    throw createError("EXERCISE_REQUEST_FAILED");
  }
  if (status !== request.expectedStatus) {
    throw createError("EXERCISE_STATUS_UNEXPECTED");
  }
  if (!request.readSafeResult) return;

  let value;
  try {
    value = await response.json();
  } catch {
    throw createError("EXERCISE_FAILURE_RESULT_INVALID");
  }
  if (
    !hasExactKeys(value, [
      "applicationResult",
      "deliveryResult",
      "diagnosticAttempts",
      "healthRecords",
      "ok",
      "originalRecords",
      "recursiveDiagnosticAttempts",
      "scheduledTasks",
    ]) ||
    value.ok !== true ||
    value.diagnosticAttempts !== 1 ||
    value.deliveryResult !== "provider-rejected" ||
    value.applicationResult !== "preserved" ||
    value.healthRecords !== 1 ||
    value.originalRecords !== 1 ||
    value.recursiveDiagnosticAttempts !== 0 ||
    value.scheduledTasks !== 1
  ) {
    throw createError("EXERCISE_FAILURE_RESULT_INVALID");
  }
}

async function readStatus(url, adapters) {
  let response;
  try {
    response = await adapters.fetch(url, {
      method: "GET",
      signal: adapters.createTimeoutSignal(requestTimeoutMilliseconds),
    });
  } catch (error) {
    const name = readFailureName(error);
    throw createError(
      name === "AbortError" || name === "TimeoutError"
        ? "EXERCISE_REQUEST_TIMEOUT"
        : "EXERCISE_REQUEST_FAILED",
    );
  }

  try {
    return response?.status;
  } catch {
    throw createError("EXERCISE_REQUEST_FAILED");
  }
}

function readinessUrl(input) {
  return `${input.baseUrl}api/certification/diagnostics?readiness=${encodeURIComponent(input.cloudflareVersionId)}`;
}

async function waitForReadinessWithAdapters(input, adapters, selectedSubject = subject, maximumRequests = maximumReadinessRequests) {
  const validatedInput = readReadinessInput(input);
  const validatedAdapters = readReadinessAdapters(adapters);
  const url = readinessUrl(validatedInput);

  for (let attempt = 1; attempt <= maximumRequests; attempt += 1) {
    const status = await readStatus(url, validatedAdapters);
    if (status === 204) {
      return Object.freeze({
        ok: true,
        capability: "observability",
        version: selectedSubject.descriptorVersion,
        subject: selectedSubject,
        revision: validatedInput.revision,
        cloudflareVersionId: validatedInput.cloudflareVersionId,
        providerRecordsClaimed: false,
        counts: Object.freeze({
          readinessRequests: attempt,
          maximumReadinessRequests: maximumRequests,
          pollIntervalMilliseconds: readinessPollIntervalMilliseconds,
        }),
        checks: Object.freeze(["canonical-diagnostics-route-ready"]),
      });
    }
    if (status !== 404 && status !== 503) {
      throw createError("READINESS_STATUS_UNEXPECTED");
    }
    if (attempt < maximumRequests) {
      await validatedAdapters.wait(readinessPollIntervalMilliseconds);
    }
  }

  throw createError("READINESS_STATUS_UNEXPECTED");
}

async function exerciseWithAdapters(input, adapters, selectedSubject = subject) {
  const validatedInput = readInput(input);
  const validatedAdapters = readAdapters(adapters);
  const requests = createRequests(validatedInput);
  for (const request of requests) {
    await runRequest(request, validatedAdapters);
  }
  return Object.freeze({
    ok: true,
    capability: "observability",
    version: selectedSubject.descriptorVersion,
    subject: selectedSubject,
    revision: validatedInput.revision,
    cases: serverCases,
    providerRecordsClaimed: false,
    counts: routeCounts,
    checks: Object.freeze(requests.map(({ check }) => check)),
  });
}

const productionAdapters = Object.freeze({
  fetch: globalThis.fetch,
  createTimeoutSignal: (milliseconds) => AbortSignal.timeout(milliseconds),
  wait: (milliseconds) =>
    new Promise((resolveWait) => setTimeout(resolveWait, milliseconds)),
});

export function waitForObservabilityErrorDiagnosticsReadiness(input) {
  return waitForReadinessWithAdapters(input, productionAdapters);
}

export function waitForObservabilityErrorDiagnosticsReadinessForTesting(
  input,
  adapters,
) {
  return waitForReadinessWithAdapters(input, adapters);
}

export function exerciseObservabilityErrorDiagnostics(input) {
  return exerciseWithAdapters(input, productionAdapters);
}

export function exerciseObservabilityErrorDiagnosticsForTesting(
  input,
  adapters,
) {
  return exerciseWithAdapters(input, adapters);
}

function protectedFetchAdapters(input, adapters) {
  const origin = new URL(readInput(input).baseUrl);
  if (origin.port !== "" || !isAnalyticsWorkersDevHostname(origin.hostname)) {
    throw createError("EXERCISE_BASE_URL_INVALID");
  }
  if (![input.clientId, input.clientSecret].every(
    (value) => typeof value === "string" && /^[\x21-\x7e]+$/u.test(value),
  )) {
    throw createError("EXERCISE_ACCESS_INVALID");
  }
  const headers = {
    "CF-Access-Client-Id": input.clientId,
    "CF-Access-Client-Secret": input.clientSecret,
  };
  const fetchWithAccess = (url, options) => {
    if (new URL(url).origin !== origin.origin) throw createError("EXERCISE_BASE_URL_INVALID");
    return adapters.fetch(url, { ...options, redirect: "error", headers });
  };
  return { ...adapters, fetch: fetchWithAccess };
}

export async function waitForProtectedObservabilityDiagnosticsReadiness(input, adapters = productionAdapters) {
  const validatedInput = readReadinessInput(input);
  const validatedAdapters = readReadinessAdapters(adapters);
  const receipt = await waitForReadinessWithAdapters(
    validatedInput,
    protectedFetchAdapters(input, validatedAdapters),
    protectedObservabilityDiagnosticsSubject,
    protectedMaximumReadinessRequests,
  );
  const anonymousStatus = await readStatus(readinessUrl(validatedInput), {
    ...validatedAdapters,
    fetch: (url, options) => validatedAdapters.fetch(url, { ...options, redirect: "error" }),
  });
  if (anonymousStatus !== 401 && anonymousStatus !== 403) {
    throw createError("READINESS_ANONYMOUS_ACCESS_UNEXPECTED");
  }
  return Object.freeze({ ...receipt, anonymousStatus });
}

export async function exerciseProtectedObservabilityDiagnostics(input, adapters = productionAdapters) {
  return exerciseWithAdapters(
    input,
    protectedFetchAdapters(input, readAdapters(adapters)),
    protectedObservabilityDiagnosticsSubject,
  );
}

function receiptMatches(value, expected, selectedSubject) {
  return (
    value?.ok === true &&
    value.capability === "observability" &&
    value.version === selectedSubject.descriptorVersion &&
    isDeepStrictEqual(value.subject, selectedSubject) &&
    value.revision === expected.revision &&
    value.providerRecordsClaimed === false &&
    isDeepStrictEqual(value.cases, expected.cases) &&
    isDeepStrictEqual(value.counts, expected.counts)
  );
}

function reconcileReceipts(
  routeReceipt,
  browserReceipt,
  revision,
  selectedSubject,
) {
  if (typeof revision !== "string" || !exactRevisionPattern.test(revision)) {
    throw createError("RECEIPT_REVISION_INVALID");
  }
  if (
    !receiptMatches(routeReceipt, {
      revision,
      cases: serverCases,
      counts: routeCounts,
    }, selectedSubject) ||
    !receiptMatches(browserReceipt, {
      revision,
      cases: browserCases,
      counts: browserCounts,
    }, selectedSubject) ||
    browserReceipt.scope !== "browser-only" ||
    !Array.isArray(browserReceipt.eventIdentifiers) ||
    browserReceipt.eventIdentifiers.length !== 5 ||
    new Set(browserReceipt.eventIdentifiers).size !== 5 ||
    browserReceipt.eventIdentifiers.some(
      (identifier) =>
        typeof identifier !== "string" ||
        !eventIdentifierPattern.test(identifier),
    )
  ) {
    throw createError("RECEIPT_COUNTS_INVALID");
  }

  return Object.freeze({
    ok: true,
    capability: "observability",
    version: selectedSubject.descriptorVersion,
    subject: selectedSubject,
    revision,
    cases: Object.freeze([...browserCases, ...serverCases]),
    providerRecordsClaimed: false,
    counts: Object.freeze({
      cases: 8,
      captureInvocations: 9,
      acceptedOriginals: 8,
      syntheticApplicationRequests: routeCounts.syntheticApplicationRequests + browserCounts.syntheticApplicationRequests,
      maximumSyntheticApplicationRequests,
      expectedWorkersRecords: 9,
      expectedBetterStackRecords: 7,
      diagnosticDeliveryFailures: 1,
    }),
    checks: Object.freeze([
      "exact-case-matrix",
      "duplicate-suppression",
      "bounded-application-requests",
      "controlled-diagnostic-failure",
    ]),
  });
}

export function reconcileObservabilityErrorDiagnosticsReceipts(routeReceipt, browserReceipt, revision) {
  return reconcileReceipts(routeReceipt, browserReceipt, revision, subject);
}

export function reconcileProtectedObservabilityDiagnosticsReceipts(routeReceipt, browserReceipt, readiness, revision) {
  const selectedSubject = protectedObservabilityDiagnosticsSubject;
  const matrix = reconcileReceipts(routeReceipt, browserReceipt, revision, selectedSubject);
  const authenticatedRequests = readiness?.counts?.readinessRequests;
  if (readiness?.ok !== true || readiness.capability !== "observability" ||
      readiness.version !== selectedSubject.descriptorVersion || !isDeepStrictEqual(readiness.subject, selectedSubject) ||
      readiness.revision !== revision || !cloudflareVersionIdPattern.test(readiness.cloudflareVersionId ?? "") ||
      readiness.providerRecordsClaimed !== false || ![401, 403].includes(readiness.anonymousStatus) ||
      readiness.counts?.maximumReadinessRequests !== protectedMaximumReadinessRequests ||
      !Number.isInteger(authenticatedRequests) || authenticatedRequests < 1 || authenticatedRequests > protectedMaximumReadinessRequests) {
    throw createError("RECEIPT_READINESS_INVALID");
  }
  const readinessRequests = authenticatedRequests + 1;
  const totalTargetedRequests = matrix.counts.syntheticApplicationRequests + readinessRequests;
  if (totalTargetedRequests > maximumSyntheticApplicationRequests) throw createError("RECEIPT_READINESS_INVALID");
  return Object.freeze({
    ...matrix,
    cloudflareVersionId: readiness.cloudflareVersionId,
    counts: Object.freeze({ ...matrix.counts, readinessRequests, totalTargetedRequests }),
  });
}

async function readBoundedReceipt(path) {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    throw createError("RECEIPT_INPUT_INVALID");
  }
  if (
    stats.isSymbolicLink() ||
    !stats.isFile() ||
    stats.size === 0 ||
    stats.size > maximumReceiptBytes
  ) {
    throw createError("RECEIPT_INPUT_INVALID");
  }
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw createError("RECEIPT_INPUT_INVALID");
  }
}

async function readReadinessVersionFromReceipt(path, revision) {
  let receipt;
  try {
    receipt = await readBoundedReceipt(path);
  } catch {
    throw createError("READINESS_DEPLOYMENT_RECEIPT_INVALID");
  }
  if (
    !hasExactKeys(receipt, [
      "capability",
      "checks",
      "cloudflareDeploymentId",
      "cloudflareVersionId",
      "gitRevision",
      "ok",
      "version",
      "worker",
    ]) ||
    receipt.ok !== true ||
    receipt.capability !== "observability" ||
    receipt.version !== "0.3.0" ||
    receipt.worker !== "test-deploy" ||
    receipt.gitRevision !== revision ||
    typeof receipt.cloudflareDeploymentId !== "string" ||
    !cloudflareVersionIdPattern.test(receipt.cloudflareDeploymentId) ||
    typeof receipt.cloudflareVersionId !== "string" ||
    !cloudflareVersionIdPattern.test(receipt.cloudflareVersionId) ||
    !Array.isArray(receipt.checks)
  ) {
    throw createError("READINESS_DEPLOYMENT_RECEIPT_INVALID");
  }
  return receipt.cloudflareVersionId;
}

function parseArguments(arguments_, protectedStaging) {
  if (
    arguments_.length === 7 &&
    arguments_[0] === "--wait-readiness" &&
    arguments_[1] === "--base-url" &&
    arguments_[3] === "--revision" &&
    arguments_[5] === "--deployment-receipt"
  ) {
    return {
      kind: "readiness",
      baseUrl: arguments_[2],
      revision: arguments_[4],
      deploymentReceiptPath: arguments_[6],
    };
  }
  if (
    arguments_.length === 4 &&
    arguments_[0] === "--base-url" &&
    arguments_[2] === "--revision"
  ) {
    return {
      kind: "exercise",
      baseUrl: arguments_[1],
      revision: arguments_[3],
    };
  }
  if (
    arguments_.length === (protectedStaging ? 9 : 7) &&
    arguments_[0] === "--reconcile" &&
    arguments_[1] === "--route-receipt" &&
    arguments_[3] === "--browser-receipt" &&
    arguments_[5] === "--revision" &&
    (!protectedStaging || arguments_[7] === "--readiness-receipt")
  ) {
    return {
      kind: "reconcile",
      routeReceiptPath: arguments_[2],
      browserReceiptPath: arguments_[4],
      revision: arguments_[6],
      readinessReceiptPath: arguments_[8],
    };
  }
  return undefined;
}

async function runMain() {
  const arguments_ = process.argv.slice(2);
  const protectedStaging = arguments_[0] === "--protected-staging";
  const input = parseArguments(protectedStaging ? arguments_.slice(1) : arguments_, protectedStaging);
  if (input === undefined) {
    process.stderr.write(
      `${JSON.stringify({ ok: false, code: "EXERCISE_ARGUMENT_INVALID" })}\n`,
    );
    process.exitCode = 2;
    return;
  }

  try {
    const credentials = protectedStaging ? {
      clientId: process.env.CF_ACCESS_CLIENT_ID,
      clientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
    } : {};
    let receipt;
    if (input.kind === "readiness") {
      const waitForReadiness = protectedStaging
        ? waitForProtectedObservabilityDiagnosticsReadiness
        : waitForObservabilityErrorDiagnosticsReadiness;
      receipt = await waitForReadiness({
        ...input,
        ...credentials,
        cloudflareVersionId: protectedStaging
          ? await readProtectedReadinessVersion(input)
          : await readReadinessVersionFromReceipt(input.deploymentReceiptPath, input.revision),
      });
    } else if (input.kind === "exercise") {
      const exercise = protectedStaging
        ? exerciseProtectedObservabilityDiagnostics
        : exerciseObservabilityErrorDiagnostics;
      receipt = await exercise({ ...input, ...credentials });
    } else {
      const [route, browser] = await Promise.all([
        readBoundedReceipt(input.routeReceiptPath),
        readBoundedReceipt(input.browserReceiptPath),
      ]);
      receipt = protectedStaging
        ? reconcileProtectedObservabilityDiagnosticsReceipts(
          route, browser, await readBoundedReceipt(input.readinessReceiptPath), input.revision,
        )
        : reconcileObservabilityErrorDiagnosticsReceipts(route, browser, input.revision);
    }
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({
        ok: false,
        code:
          error instanceof ObservabilityErrorDiagnosticsExerciseError
            ? error.code
            : "EXERCISE_FAILED",
      })}\n`,
    );
    process.exitCode = 1;
  }
}

async function readProtectedReadinessVersion(input) {
  try {
    const { requireObservabilityStagingIdentity, requireObservabilityStagingOrigin } =
      await import("./observability-staging-worker.mjs");
    const { hostname } = requireObservabilityStagingOrigin(input.baseUrl);
    const receipt = await readBoundedReceipt(input.deploymentReceiptPath);
    const identity = requireObservabilityStagingIdentity(receipt, hostname, input.revision);
    return identity.worker.versionId;
  } catch {
    throw createError("READINESS_DEPLOYMENT_RECEIPT_INVALID");
  }
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  await runMain();
}
