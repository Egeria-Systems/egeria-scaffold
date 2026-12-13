import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createCalendlyStagingWorker,
  requireCalendlyEventUrl,
  verifyCalendlyAnonymousDenial,
  verifyCalendlyStagingReadiness,
} from "../../scripts/booking-calendly-staging.mjs";

const revision = "b".repeat(40);
const predecessorRevision = "a".repeat(40);
const name = "integration-test-deploy";
const hostname = `${name}.qa-team.workers.dev`;
const origin = `https://${hostname}`;
const previousWorker = {
  name,
  deploymentId: "11111111-1111-4111-8111-111111111111",
  versionId: "22222222-2222-4222-8222-222222222222",
};
const deployedWorker = {
  name,
  deploymentId: "33333333-3333-4333-8333-333333333333",
  versionId: "44444444-4444-4444-8444-444444444444",
};
const identity = (headSha, worker) => ({ headSha, hostname, environment: name, identityKnown: true, worker });
const predecessor = identity(predecessorRevision, previousWorker);
const deployment = identity(revision, deployedWorker);
const deployOutput = `Current Version ID: ${deployedWorker.versionId}\n`;
const closedRunId = "47798686605";
const closedRunRevision = "46bb563a465263915ed492207952743aa7f366a2";
const closedIdentity = identity(closedRunRevision, previousWorker);

function closedCalendlyEvidence({ runOverrides, parkedOverrides, closureOverrides, missingArtifact, ancestral = true } = {}) {
  const repository = { full_name: "Egeria-Systems/egeria-scaffold" };
  const artifacts = [];
  return {
    artifacts,
    async readRun(id) {
      assert.equal(id, closedRunId);
      return {
        id: Number(closedRunId), path: ".github/workflows/booking-calendly-certification.yml",
        event: "workflow_dispatch", head_branch: "main", run_attempt: 1, status: "completed", conclusion: "failure",
        head_sha: closedRunRevision, repository, head_repository: repository, ...runOverrides,
      };
    },
    async requireAncestor(head) { return ancestral && head === closedRunRevision; },
    async readArtifact(run, artifact, member, revisionNamed, expectedId) {
      assert.equal(run.id, Number(closedRunId));
      assert.equal(revisionNamed, false);
      artifacts.push([artifact, member, expectedId]);
      if (artifact === missingArtifact) throw new Error("Synthetic unavailable artifact");
      if (artifact === "booking-calendly-parked-worker-identity") return { ...closedIdentity, ...parkedOverrides };
      assert.equal(artifact, "booking-calendly-staging-closure");
      return {
        ...closedIdentity, workersDevEnabled: false, previewUrlsEnabled: false,
        workerSecretCount: 0, anonymousStatus: 403, ...closureOverrides,
      };
    },
  };
}

function analyticsEvidence({ badCleanup = false, artifactExpired = false, ancestral = true } = {}) {
  const sharedRun = {
    path: ".github/workflows/analytics-certification.yml", event: "workflow_dispatch", head_branch: "main",
    run_attempt: 1, status: "completed", conclusion: "success", head_sha: predecessorRevision,
  };
  return {
    async readRun(id) {
      if (id === "101") return { ...sharedRun, id: 101, updated_at: "2026-12-04T12:00:00Z" };
      if (id === "102") return {
        ...sharedRun, id: 102, created_at: "2026-12-04T12:05:00Z",
        conclusion: badCleanup ? "failure" : "success",
      };
    },
    async requireAncestor(head) { return ancestral && head === predecessorRevision; },
    async readArtifact(run, artifact, member, revisionNamed) {
      if (artifactExpired) throw new Error("Synthetic expired artifact");
      if (run.id === 101) {
        assert.equal(artifact, `analytics-certification-worker-identity-${predecessorRevision}`);
        assert.equal(member, "worker-identity.json");
        assert.equal(revisionNamed, true);
        return predecessor;
      }
      assert.equal(artifact, "analytics-certification-cleanup-receipt");
      assert.equal(member, "analytics-certification-receipt.json");
      return {
        schemaVersion: "3.0.0", ok: true, mode: "cleanup",
        subject: {
          identifier: "analytics", version: "0.2.0",
          behaviorContractDigest: "sha256:5a8ac0ab5ae5b7adbd020c96f209c05d7ebe084215393a5a1f4293fe0480184b",
        },
        repository: "Egeria-Systems/egeria-scaffold", headRef: "refs/heads/main",
        headSha: predecessorRevision, exerciseRevision: predecessorRevision, environment: name, worker: name,
        resourceDisposition: "cloudflare-retained-or-absent-workers-dev-disabled",
        measurements: { workerInitialState: "present", siteInitialState: "present" },
        checks: ["exercise-identity-reconciled", "dedicated-worker-retained-disabled-or-absent", "web-analytics-site-retained-manual-or-absent"],
      };
    },
  };
}

function cloudflare({ anonymousStatus = 403, currentRevision = revision } = {}) {
  const state = {
    activeWorker: previousWorker, accountSubdomain: "qa-team", failEnable: false, deferEnable: false, keepOpen: false,
    split: false, secrets: [], route: { enabled: false, previews_enabled: false },
  };
  const writes = [];
  const anonymousRequests = [];
  const success = (result) => Response.json({ success: true, result });
  const controlPlaneFetch = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, "https://api.cloudflare.com");
    assert.match(target.pathname, new RegExp(`^/client/v4/accounts/${"c".repeat(32)}/workers/`));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer synthetic-deploy-token");
    if (target.pathname.endsWith("/workers/subdomain")) return success({ subdomain: state.accountSubdomain });
    const resource = target.pathname.split("/").at(-1);
    if (options.method === "POST") {
      assert.equal(resource, "subdomain");
      const update = JSON.parse(options.body);
      writes.push(update);
      if (update.enabled && state.deferEnable) {
        state.pendingEnable = update;
        throw new DOMException("Synthetic update timeout", "TimeoutError");
      }
      if (update.enabled || !state.keepOpen) state.route = update;
      return state.failEnable && update.enabled ? new Response(null, { status: 503 }) : success({});
    }
    if (resource === "subdomain") return success(state.route);
    if (resource === "secrets") return success(state.secrets);
    if (resource === "deployments") {
      return success([{
        id: state.activeWorker.deploymentId, created_on: "2026-12-04T12:06:00Z",
        versions: state.split
          ? [{ version_id: previousWorker.versionId, percentage: 50 }, { version_id: deployedWorker.versionId, percentage: 50 }]
          : [{ version_id: state.activeWorker.versionId, percentage: 100 }],
      }]);
    }
    assert.equal(resource, name);
    return success({});
  };
  const worker = createCalendlyStagingWorker({
    origin, revision: currentRevision, accountId: "c".repeat(32), deploymentToken: "synthetic-deploy-token", controlPlaneFetch,
    anonymousFetch: async (url, options) => {
      anonymousRequests.push({ url: url.href, headers: options.headers, redirect: options.redirect });
      return new Response(null, { status: anonymousStatus });
    },
  });
  return { worker, state, writes, anonymousRequests };
}

const previousRuns = { exerciseRunId: "101", cleanupRunId: "102" };

test("validates protected inputs on a clean source checkout", async context => {
  const directory = await mkdtemp(join(tmpdir(), "calendly-staging-inputs-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await cp(new URL("../../scripts/", import.meta.url), join(directory, "scripts"), { recursive: true });

  const environment = {
    DEPLOY_URL: origin,
    GITHUB_SHA: revision,
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1",
    EXPECTED_REVISION: revision,
    RUNNER_TEMP: directory,
    CALENDLY_TEST_URL: "https://calendly.com/qa-team/demo",
    CF_ACCESS_CLIENT_ID: "synthetic-access-client",
    CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret",
    ANALYTICS_EXERCISE_RUN_ID: "101",
    ANALYTICS_CLEANUP_RUN_ID: "102",
    CALENDLY_CLOSED_RUN_ID: "",
  };
  const validate = overrides => spawnSync(process.execPath, ["scripts/booking-calendly-staging.mjs", "validate"], {
    cwd: directory, env: { ...environment, ...overrides }, encoding: "utf8", timeout: 5_000,
  });

  const admitted = validate({});
  assert.ifError(admitted.error);
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.equal(admitted.stderr, "");
  const closed = validate({ ANALYTICS_EXERCISE_RUN_ID: "", ANALYTICS_CLEANUP_RUN_ID: "", CALENDLY_CLOSED_RUN_ID: closedRunId });
  assert.ifError(closed.error);
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(closed.stderr, "");
  const closedWithoutAnalyticsInputs = validate({
    ANALYTICS_EXERCISE_RUN_ID: undefined, ANALYTICS_CLEANUP_RUN_ID: undefined, CALENDLY_CLOSED_RUN_ID: closedRunId,
  });
  assert.ifError(closedWithoutAnalyticsInputs.error);
  assert.equal(closedWithoutAnalyticsInputs.status, 0, closedWithoutAnalyticsInputs.stderr);

  for (const [overrides, code] of [
    [{ CALENDLY_TEST_URL: "https://calendly.com/qa-team/demo?extra=1" }, "CALENDLY_STAGING_EVENT_INVALID"],
    [{ CF_ACCESS_CLIENT_SECRET: "" }, "CALENDLY_STAGING_ACCESS_INVALID"],
    [{ ANALYTICS_EXERCISE_RUN_ID: "", ANALYTICS_CLEANUP_RUN_ID: "" }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ ANALYTICS_CLEANUP_RUN_ID: "" }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ ANALYTICS_CLEANUP_RUN_ID: "1".repeat(17) }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ ANALYTICS_EXERCISE_RUN_ID: "", ANALYTICS_CLEANUP_RUN_ID: "", CALENDLY_CLOSED_RUN_ID: "47798686606" }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ CALENDLY_CLOSED_RUN_ID: closedRunId }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ ANALYTICS_EXERCISE_RUN_ID: "", CALENDLY_CLOSED_RUN_ID: closedRunId }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
    [{ ANALYTICS_CLEANUP_RUN_ID: "", CALENDLY_CLOSED_RUN_ID: closedRunId }, "CALENDLY_STAGING_PREDECESSOR_INVALID"],
  ]) {
    const refused = validate(overrides);
    assert.ifError(refused.error);
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(refused.stderr, `${code}\n`);
  }
});

test("accepts one canonical event URL and rejects other URLs", () => {
  const event = "https://calendly.com/qa-team/demo";
  assert.equal(requireCalendlyEventUrl(event), event);
  for (const value of [
    undefined, "", "http://calendly.com/qa-team/demo", "https://calendly.com/qa-team/demo\n",
    "https://calendly.com", "https://calendly.com/qa-team/demo/", "https://calendly.com/qa-team/demo/other",
    "https://calendly.com/qa-team/demo?q=1", "https://calendly.com/qa-team/demo#fragment",
    "https://calendly.com.evil.invalid/qa-team/demo", "https://x@calendly.com/qa-team/demo",
    "https://calendly.com:443/qa-team/demo", "https://calendly.com/qa-team/%64emo",
    "https://calendly.com/qa-team/K", "https://calendly.com/qa-team/ſ",
  ]) assert.throws(() => requireCalendlyEventUrl(value), { code: "CALENDLY_STAGING_EVENT_INVALID" });
});

test("admission requires successful ancestral exercise and cleanup evidence before accepting the parked Worker", async () => {
  const { worker, writes } = cloudflare();
  assert.deepEqual(await worker.admit(previousRuns, analyticsEvidence()), predecessor);
  for (const fault of [{ badCleanup: true }, { artifactExpired: true }, { ancestral: false }]) {
    await assert.rejects(worker.admit(previousRuns, analyticsEvidence(fault)));
  }
  await assert.rejects(worker.admit({ exerciseRunId: "101", cleanupRunId: "101" }, analyticsEvidence()));
  assert.deepEqual(writes, []);
});

test("admission refuses a different account, split deployment, runtime secrets, alternate URL or replacement", async () => {
  for (const fault of [
    { accountSubdomain: "unrelated" }, { split: true },
    { secrets: [{ name: "UNEXPECTED", type: "secret_text" }] },
    { route: { enabled: true, previews_enabled: false } },
    { route: { enabled: false, previews_enabled: true } }, { activeWorker: deployedWorker },
  ]) {
    const { worker, state, writes } = cloudflare();
    Object.assign(state, fault);
    await assert.rejects(worker.admit(previousRuns, analyticsEvidence()));
    assert.deepEqual(writes, []);
  }
});

test("admits the recorded closed Calendly Worker by exact artifact IDs without Cloudflare writes", async () => {
  const { worker, writes, anonymousRequests } = cloudflare();
  const evidence = closedCalendlyEvidence();
  assert.deepEqual(await worker.admit({ closedRunId }, evidence), closedIdentity);
  assert.deepEqual(evidence.artifacts, [
    ["booking-calendly-parked-worker-identity", "worker-identity.json", 16053082036],
    ["booking-calendly-staging-closure", "closure-receipt.json", 16052896278],
  ]);
  assert.deepEqual(anonymousRequests, [{
    url: `${origin}/api/health`, headers: { "User-Agent": "egeria-booking-calendly-staging" }, redirect: "error",
  }]);
  assert.deepEqual(writes, []);
});

test("refuses mismatched Calendly run provenance or closure evidence", async () => {
  for (const fault of [
    { runOverrides: { id: 47798686606 } }, { runOverrides: { path: ".github/workflows/analytics-certification.yml" } },
    { runOverrides: { event: "push" } }, { runOverrides: { head_branch: "another" } }, { runOverrides: { run_attempt: 2 } },
    { runOverrides: { status: "in_progress" } }, { runOverrides: { conclusion: "cancelled" } },
    { runOverrides: { repository: { full_name: "unrelated/project" } } },
    { runOverrides: { head_repository: { full_name: "unrelated/project" } } },
    { runOverrides: { head_sha: predecessorRevision } }, { ancestral: false },
    { missingArtifact: "booking-calendly-parked-worker-identity" }, { missingArtifact: "booking-calendly-staging-closure" },
    { parkedOverrides: { hostname: "other.workers.dev" } },
    { parkedOverrides: { worker: { ...previousWorker, deploymentId: deployedWorker.deploymentId } } },
    { closureOverrides: { headSha: predecessorRevision } }, { closureOverrides: { workersDevEnabled: true } },
    { closureOverrides: { previewUrlsEnabled: true } }, { closureOverrides: { workerSecretCount: 1 } },
    { closureOverrides: { anonymousStatus: 200 } },
    { closureOverrides: { worker: { ...previousWorker, versionId: deployedWorker.versionId } } },
  ]) {
    const { worker, writes, anonymousRequests } = cloudflare();
    await assert.rejects(worker.admit({ closedRunId }, closedCalendlyEvidence(fault)), { code: "CALENDLY_STAGING_PREDECESSOR_INVALID" });
    assert.deepEqual(writes, []);
    assert.deepEqual(anonymousRequests, []);
  }
  const currentRun = cloudflare({ currentRevision: closedRunRevision });
  await assert.rejects(currentRun.worker.admit({ closedRunId }, closedCalendlyEvidence()), { code: "CALENDLY_STAGING_PREDECESSOR_INVALID" });
  assert.deepEqual(currentRun.writes, []);
});

test("refuses the recorded Calendly predecessor when live Cloudflare or anonymous state differs", async () => {
  const credentialRequired = cloudflare({ anonymousStatus: 401 });
  assert.deepEqual(await credentialRequired.worker.admit({ closedRunId }, closedCalendlyEvidence({
    closureOverrides: { anonymousStatus: 401 },
  })), closedIdentity);
  assert.deepEqual(credentialRequired.writes, []);

  for (const fault of [
    { split: true }, { activeWorker: deployedWorker }, { secrets: [{ name: "UNEXPECTED", type: "secret_text" }] },
    { route: { enabled: true, previews_enabled: false } }, { route: { enabled: false, previews_enabled: true } },
  ]) {
    const { worker, state, writes, anonymousRequests } = cloudflare();
    Object.assign(state, fault);
    await assert.rejects(worker.admit({ closedRunId }, closedCalendlyEvidence()));
    assert.deepEqual(writes, []);
    assert.deepEqual(anonymousRequests, []);
  }
  const publicWorker = cloudflare({ anonymousStatus: 200 });
  await assert.rejects(publicWorker.worker.admit({ closedRunId }, closedCalendlyEvidence()), { code: "CALENDLY_STAGING_ANONYMOUS_ALLOWED" });
  assert.equal(publicWorker.anonymousRequests.length, 1);
  assert.deepEqual(publicWorker.writes, []);
});

test("records the single provider-confirmed deploy version while closed before allowing a route change", async () => {
  const { worker, state, writes } = cloudflare();
  await assert.rejects(worker.record(predecessor, deployOutput));
  state.activeWorker = deployedWorker;
  await assert.rejects(worker.record(predecessor, `${deployOutput}${deployOutput}`));
  await assert.rejects(worker.record(predecessor, `Current Version ID: ${previousWorker.versionId}\n`));
  assert.deepEqual(await worker.record(predecessor, deployOutput), deployment);
  await assert.rejects(worker.open({ ...deployment, hostname: "other.workers.dev" }));
  await assert.rejects(worker.open({ ...deployment, headSha: predecessorRevision }));
  assert.deepEqual(writes, []);
  await worker.open(deployment);
  assert.deepEqual(state.route, { enabled: true, previews_enabled: false });
  await worker.close(deployment, true);
  assert.deepEqual(state.route, { enabled: false, previews_enabled: false });
  assert.deepEqual(writes, [{ enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: false }]);
});

test("an ambiguous enable still disables the exact recorded Worker and requires reconciliation", async () => {
  const { worker, state, writes } = cloudflare();
  state.activeWorker = deployedWorker;
  state.failEnable = true;
  await assert.rejects(worker.open(deployment));
  assert.equal(state.route.enabled, true);
  await assert.rejects(worker.close(deployment, false), { code: "CALENDLY_STAGING_OPEN_UNCONFIRMED" });
  assert.equal(state.route.enabled, false);
  assert.deepEqual(writes, [{ enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: false }]);
});

test("closure stays unconfirmed when a timed-out enable can land after the closed readback", async () => {
  const { worker, state, writes } = cloudflare();
  state.activeWorker = deployedWorker;
  state.deferEnable = true;
  await assert.rejects(worker.open(deployment), { name: "TimeoutError" });
  await assert.rejects(worker.close(deployment, false), { code: "CALENDLY_STAGING_OPEN_UNCONFIRMED" });
  assert.deepEqual(state.route, { enabled: false, previews_enabled: false });
  assert.deepEqual(writes, [{ enabled: true, previews_enabled: false }, { enabled: false, previews_enabled: false }]);

  state.route = state.pendingEnable;
  assert.deepEqual(state.route, { enabled: true, previews_enabled: false });
});

test("closure refuses to touch a replacement and refuses to report an open route or retained secret", async () => {
  const { worker, state, writes } = cloudflare();
  state.route.enabled = true;
  await assert.rejects(worker.close(deployment, true));
  assert.deepEqual(writes, []);
  state.activeWorker = deployedWorker;
  state.keepOpen = true;
  await assert.rejects(worker.close(deployment, true));
  state.keepOpen = false;
  state.secrets = [{ name: "UNEXPECTED", type: "secret_text" }];
  await assert.rejects(worker.close(deployment, true));
  assert.equal(state.route.enabled, false);
});

const readiness = { origin, revision, identity: deployment, clientId: "synthetic-client", clientSecret: "synthetic-secret" };

test("readiness requires anonymous denial and the exact authenticated active version", async () => {
  const calls = [];
  const response = (url, options) => {
    calls.push({ origin: new URL(url).origin, path: new URL(url).pathname, ...options });
    if (calls.length === 1 || calls.length === 4) return new Response(null, { status: 403 });
    if (calls.length === 2) return Response.json({ status: "ok", build: { releaseId: previousWorker.versionId } });
    return Response.json({ status: "ok", build: { releaseId: deployedWorker.versionId } });
  };
  assert.deepEqual(await verifyCalendlyStagingReadiness(readiness, { request: response, wait: async () => {} }),
    { anonymousStatus: 403, authorizedStatus: 200, versionId: deployedWorker.versionId });
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.origin, origin);
    assert.equal(call.path, "/api/health");
    assert.equal(call.redirect, "error");
  }
  for (const call of [calls[0], calls[3]]) {
    assert.equal(call.headers["CF-Access-Client-Id"], undefined);
    assert.equal(call.headers["CF-Access-Client-Secret"], undefined);
  }
  for (const call of calls.slice(1, 3)) {
    assert.equal(call.headers["CF-Access-Client-Id"], readiness.clientId);
    assert.equal(call.headers["CF-Access-Client-Secret"], readiness.clientSecret);
  }
});

test("readiness sends nothing with mismatched identity or missing credentials and stops on anonymous access", async () => {
  let requests = 0;
  const request = () => { requests += 1; return Response.json({}); };
  for (const changes of [{ identity: predecessor }, { clientSecret: "" }, { origin: "https://example.test" }]) {
    await assert.rejects(verifyCalendlyStagingReadiness({ ...readiness, ...changes }, { request }));
  }
  assert.equal(requests, 0);
  await assert.rejects(verifyCalendlyStagingReadiness(readiness, { request }), { code: "CALENDLY_STAGING_ANONYMOUS_ALLOWED" });
  assert.equal(requests, 1);
});

test("readiness refuses anonymous access that appears after an authenticated response", async () => {
  let requests = 0;
  const request = () => {
    requests += 1;
    if (requests === 1) return new Response(null, { status: 403 });
    return Response.json({ status: "ok", build: { releaseId: deployedWorker.versionId } });
  };
  await assert.rejects(verifyCalendlyStagingReadiness(readiness, { request }), { code: "CALENDLY_STAGING_ANONYMOUS_ALLOWED" });
  assert.equal(requests, 3);
});

test("readiness refuses an anonymous HTTP 200 even when its body cannot be cancelled", async () => {
  let requests = 0;
  const request = () => {
    requests += 1;
    if (requests === 1 || requests === 5) return new Response(null, { status: 403 });
    if (requests === 3) {
      const body = new ReadableStream({
        start(controller) { controller.error(new Error("Synthetic response stream failure")); },
      });
      return new Response(body, { status: 200 });
    }
    return Response.json({ status: "ok", build: { releaseId: deployedWorker.versionId } });
  };
  await assert.rejects(verifyCalendlyStagingReadiness(readiness, { request }), { code: "CALENDLY_STAGING_ANONYMOUS_ALLOWED" });
  assert.equal(requests, 3);
});

test("the closed-origin check requires real anonymous denial without Access credentials", async () => {
  const request = (url, options) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["CF-Access-Client-Secret"], undefined);
    return new Response(null, { status: 401 });
  };
  assert.equal(await verifyCalendlyAnonymousDenial(origin, request), 401);
  await assert.rejects(verifyCalendlyAnonymousDenial(origin, () => new Response(null, { status: 302 })),
    { code: "CALENDLY_STAGING_ANONYMOUS_ALLOWED" });
});

test("exhausted readiness distinguishes bounded authenticated failures", async () => {
  const responses = [
    () => new Response("private access", { status: 403 }),
    () => new Response("private upstream", { status: 502 }),
    () => { throw new TypeError("private network error"); },
    () => new Response("private malformed JSON"),
    () => Response.json({ status: "unhealthy", private: "health details" }),
    () => Response.json({ status: "ok", build: { releaseId: previousWorker.versionId } }),
    () => Response.json({ status: "ok", build: {} }),
    () => new Response(null, { status: 401 }),
  ];
  const calls = [];
  const request = (url, options) => {
    assert.equal(new URL(url).href, origin + "/api/health");
    assert.equal(options.redirect, "error");
    calls.push(options.headers);
    return calls.length === 1 ? new Response(null, { status: 403 }) : responses[calls.length - 2]();
  };
  const expectedAttempts = [
    { outcome: "http-status", httpStatus: 403 },
    { outcome: "http-status", httpStatus: 502 },
    { outcome: "request-failed", httpStatus: null },
    { outcome: "invalid-json", httpStatus: 200 },
    { outcome: "unhealthy", httpStatus: 200 },
    { outcome: "version-mismatch", httpStatus: 200 },
    { outcome: "version-mismatch", httpStatus: 200 },
    { outcome: "http-status", httpStatus: 401 },
  ];
  await assert.rejects(verifyCalendlyStagingReadiness(readiness, { request, wait: async () => {} }), {
    code: "CALENDLY_STAGING_READINESS_UNVERIFIED",
    readinessReport: { anonymousStatus: 403, attempts: expectedAttempts },
  });
  assert.equal(calls.length, 9);
  assert.equal(calls[0]["CF-Access-Client-Id"], undefined);
  assert.equal(calls[0]["CF-Access-Client-Secret"], undefined);
  for (const headers of calls.slice(1)) {
    assert.equal(headers["CF-Access-Client-Id"], readiness.clientId);
    assert.equal(headers["CF-Access-Client-Secret"], readiness.clientSecret);
  }
});
