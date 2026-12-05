import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspect, promisify } from "node:util";

import { isPinnedGitHubActionReference } from "../helpers/github-actions.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const requireFromBuilderCore = createRequire(
  resolve(repositoryRoot, "packages/builder-core/package.json"),
);
const { parse: parseYaml } = requireFromBuilderCore("yaml");
const execFileAsync = promisify(execFile);
const workflowPath = resolve(
  repositoryRoot,
  ".github/workflows/analytics-certification.yml",
);
const receiptBuilderPath = resolve(
  repositoryRoot,
  "scripts/analytics-certification-provider-receipt.mjs",
);
const browserFixturePath = resolve(
  repositoryRoot,
  "tests/capability-certification/fixtures/analytics-provider/analytics-provider.spec.ts",
);
const exactRevision = "0123456789abcdef0123456789abcdef01234567";
const exactDigest =
  "sha256:5a8ac0ab5ae5b7adbd020c96f209c05d7ebe084215393a5a1f4293fe0480184b";
const exactHostname = "integration-test-deploy.qa.example.com";
const workersDevHostname = "integration-test-deploy.qa-account.workers.dev";
const exactSiteTag = "site-tag-0123456789abcdef";
const exactSiteTokenDigest = "a".repeat(64);
const exactDeploymentId = "11111111-2222-4333-8444-555555555555";
const exactVersionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("protected staging receipts retain exact identities and refuse unsupported hostnames", async () => {
  const { createAnalyticsCertificationProviderReceiptForTesting: createReceipt } = await import(receiptBuilderPath);
  for (const mode of ["exercise", "cleanup"]) {
    assert.equal(createReceipt(measuredEvidence(mode)).mode, mode);
    for (const hostname of ["localhost", "qa.localhost", "qa.local", "127.0.0.1", "[::1]", "worker.account.workers.dev", "version-worker.account.workers.dev", "qa.example.com.", "QA.example.com", "*.example.com", "qa.example.com/path"]) {
      const evidence = measuredEvidence(mode);
      for (const value of [evidence.context.resources, evidence.siteIdentity, evidence.workerIdentity, evidence.siteReadback, evidence.deploymentReadback, evidence.readiness, evidence.cleanup]) {
        if (value !== null) value.hostname = hostname;
      }
      assert.throws(() => createReceipt(evidence), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" }, `${mode}: ${hostname}`);
    }
    const legacy = measuredEvidence(mode);
    legacy.context.resources.target = "dedicated-non-production-workers-dev";
    assert.throws(() => createReceipt(legacy), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
  }
});

test("analytics protected staging admission refuses invalid origins and incomplete Access pairs", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(({ name }) => name === "Verify protected staging inputs");
  assert.ok(step, "protected staging admission must precede provider effects");
  const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof program, "string");
  const environment = { PATH: process.env.PATH, DEPLOY_URL: `https://${exactHostname}`, CF_ACCESS_CLIENT_ID: "synthetic-client.access", CF_ACCESS_CLIENT_SECRET: "cfast_synthetic-secret" };
  const verify = (overrides, expected) => {
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `globalThis.fetch = () => { throw new Error("UNEXPECTED_NETWORK_REQUEST"); };\n${program}`], {
      cwd: repositoryRoot, env: { ...environment, ...overrides }, encoding: "utf8", timeout: 5000, maxBuffer: 8192,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(result.status, expected, JSON.stringify(overrides));
  };
  verify({}, 0);
  verify({ DEPLOY_URL: `https://${workersDevHostname}` }, 0);
  for (const value of ["", "http://qa.example.com", `https://${exactHostname}/`, "https://qa.example.com/path", "https://qa.example.com?query=1", "https://qa.example.com#fragment", "https://user:password@qa.example.com", "https://qa.example.com:8443", "https://localhost", "https://qa.local", "https://127.0.0.1", "https://[::1]", "https://worker.account.workers.dev", " https://qa.example.com"]) verify({ DEPLOY_URL: value }, 1);
  verify({ DEPLOY_URL: `https://${workersDevHostname}/` }, 1);
  verify({ DEPLOY_URL: `https://preview-${workersDevHostname}` }, 1);
  for (const name of ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]) {
    verify({ [name]: "" }, 1);
    verify({ [name]: " " }, 1);
  }
});

test("the Workers hostname must belong to the authorized deployment account", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(({ name }) => name === "Verify Worker hostname ownership");
  assert.ok(step, "verify account ownership before any provider mutation");
  const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof program, "string");
  const directory = await mkdtemp(join(tmpdir(), "analytics-worker-host-"));
  try {
    const githubEnv = join(directory, "github-env");
    const accountId = "a".repeat(32);
    const env = { PATH: process.env.PATH, DEPLOY_URL: `https://${workersDevHostname}`, GITHUB_ENV: githubEnv, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-deploy-token" };
    for (const [subdomain, status] of [["other-account", 1], ["qa-account", 0]]) {
      const stub = `import assert from "node:assert/strict";
        globalThis.fetch = async (url, options) => {
          assert.equal(String(url), "https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain");
          assert.equal(options.method ?? "GET", "GET");
          assert.equal(options.redirect, "error");
          assert.ok(options.signal instanceof AbortSignal);
          assert.equal(options.headers.Authorization, "Bearer synthetic-deploy-token");
          return Response.json({ success: true, result: { subdomain: ${JSON.stringify(subdomain)} } });
        };\n`;
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", stub + program], { cwd: repositoryRoot, env, encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, status, result.stderr);
      if (status === 1) await assert.rejects(readFile(githubEnv), { code: "ENOENT" });
    }
    assert.equal(await readFile(githubEnv, "utf8"), "ANALYTICS_WORKERS_DEV_ROUTE=true\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Workers hostname readiness requires separate authenticated access and anonymous denial", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(({ name }) => name === "Wait for dedicated Worker readiness");
  const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof program, "string");
  for (const anonymousStatus of [200, 302, 403]) {
    const directory = await mkdtemp(join(tmpdir(), "analytics-workers-readiness-"));
    try {
      const env = {
        PATH: process.env.PATH, EVIDENCE_DIRECTORY: directory, HEAD_SHA: exactRevision,
        DEPLOY_URL: `https://${workersDevHostname}`, CF_ACCESS_CLIENT_ID: "synthetic-client.access",
        CF_ACCESS_CLIENT_SECRET: "cfast_synthetic-secret", MAXIMUM_ATTEMPTS: "20",
        INTERVAL_MILLISECONDS: "15000", REQUEST_TIMEOUT_MILLISECONDS: "5000", MAXIMUM_ELAPSED_MILLISECONDS: "300000",
      };
      const stub = `import assert from "node:assert/strict";
        import { writeFileSync as recordCalls } from "node:fs";
        const calls = [];
        process.on("exit", () => recordCalls(process.env.EVIDENCE_DIRECTORY + "/calls.json", JSON.stringify(calls)));
        globalThis.fetch = async (url, options) => {
          assert.equal(String(url), "https://${workersDevHostname}/en-CA");
          assert.notEqual(options.redirect, "follow");
          assert.ok(options.signal instanceof AbortSignal);
          const headers = new Headers(options.headers);
          const authenticated = headers.has("cf-access-client-id");
          assert.equal(headers.has("cf-access-client-secret"), authenticated);
          assert.equal(headers.has("cookie"), false);
          calls.push(authenticated);
          return new Response(null, { status: authenticated ? 200 : ${anonymousStatus} });
        };\n`;
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", stub + program], { cwd: repositoryRoot, env, encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, anonymousStatus === 403 ? 0 : 1, result.stderr);
      const calls = JSON.parse(await readFile(join(directory, "calls.json"), "utf8"));
      assert.deepEqual(calls, [true, false]);
      const receipt = join(directory, "readiness.json");
      if (anonymousStatus === 403) {
        assert.equal(JSON.parse(await readFile(receipt, "utf8")).anonymousStatus, 403);
      } else {
        await assert.rejects(readFile(receipt), { code: "ENOENT" });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("Workers hostname evidence excludes live Clarity and full deployed certification", async () => {
  const { createAnalyticsCertificationProviderReceiptForTesting: createReceipt } = await import(receiptBuilderPath);
  const evidence = measuredEvidence();
  for (const value of [evidence.context.resources, evidence.siteIdentity, evidence.workerIdentity, evidence.siteReadback, evidence.deploymentReadback, evidence.readiness]) {
    value.hostname = workersDevHostname;
  }
  evidence.readiness.anonymousStatus = 403;
  const browser = evidence.browserJourney;
  browser.providers.microsoftClarity = { scriptRequests: 0, collectionRequests: 0 };
  browser.totalExternalRequests = 4;
  browser.persistedDenialReload.deniedPurposeCount = 2;
  browser.fullGrant.providerRequests = 4;
  browser.withdrawalReload.deniedPurposeCount = 2;
  browser.withdrawalReload.providerCookiesBeforeWithdrawal = 1;
  browser.providerSourceBoundary.classifiedProviderRequests = 4;
  const receipt = createReceipt(evidence);
  assert.deepEqual(receipt.outcomes, []);
  assert.equal(receipt.measurements.liveClarity, "deferred");
  assert.equal(receipt.measurements.anonymousStatus, 403);
  assert.throws(() => createReceipt({ ...evidence, readiness: { ...evidence.readiness, anonymousStatus: 200 } }), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
  browser.providers.microsoftClarity.scriptRequests = 1;
  browser.totalExternalRequests += 1;
  browser.fullGrant.providerRequests += 1;
  browser.providerSourceBoundary.classifiedProviderRequests += 1;
  assert.throws(() => createReceipt(evidence), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
});

test("candidate generation leaves Clarity unselected on the Workers hostname even with a saved ID", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(({ name }) => name === "Generate exact analytics candidate");
  const directory = await mkdtemp(join(tmpdir(), "analytics-provider-selection-"));
  try {
    const command = join(directory, "node");
    const argsPath = join(directory, "args");
    await writeFile(command, '#!/bin/sh\nprintf "%s\\n" "$@" > "$CAPTURED_ARGS"\n', { mode: 0o700 });
    await writeFile(join(directory, "analytics-certification-site-token"), "synthetic-token");
    for (const workersDev of [true, false]) {
      const result = spawnSync("bash", ["-e", "-c", step.run], {
        cwd: repositoryRoot, encoding: "utf8", timeout: 5000,
        env: {
          PATH: `${directory}:${process.env.PATH}`, CAPTURED_ARGS: argsPath,
          RUNNER_TEMP: directory, CERTIFICATION_ROOT: join(directory, "candidate"),
          GOOGLE_ANALYTICS_MEASUREMENT_ID: "G-SYNTHETIC123", MICROSOFT_CLARITY_PROJECT_ID: "synthetic-clarity",
          GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN: "synthetic-verification", ANALYTICS_WORKERS_DEV_ROUTE: String(workersDev),
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const args = (await readFile(argsPath, "utf8")).trimEnd().split("\n");
      assert.ok(args.includes("--cloudflare-web-analytics"));
      assert.ok(args.includes("--google-analytics-4"));
      assert.equal(args.includes("--microsoft-clarity"), !workersDev);
      assert.equal(args.includes("--microsoft-clarity-audience"), !workersDev);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Workers hostname activation and failure closure affect only the recorded deployment", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const steps = workflow.jobs.certify.steps;
  const opening = steps.find(({ name }) => name === "Enable dedicated protected Worker hostname");
  const closing = steps.find(({ name }) => name === "Close dedicated Worker hostname after exercise failure");
  assert.ok(steps.indexOf(opening) > steps.findIndex(({ name }) => name === "Upload Worker identity"));
  assert.ok(steps.indexOf(opening) < steps.findIndex(({ name }) => name === "Wait for dedicated Worker readiness"));
  assert.match(closing.if, /failure\(\).*steps\.open_workers_dev\.outcome/u);

  for (const scenario of [
    { step: opening, enabled: false, previews: false, mutations: [true], status: 0 },
    { step: opening, enabled: false, previews: true, mutations: [], status: 1 },
    { step: opening, enabled: false, previews: false, staleReadback: true, mutations: [true], status: 1 },
    { step: closing, enabled: true, previews: false, mutations: [false], status: 0 },
    { step: closing, enabled: true, previews: false, replaced: true, mutations: [], status: 1 },
  ]) {
    const directory = await mkdtemp(join(tmpdir(), "analytics-workers-route-"));
    try {
      const workerIdentity = { ...measuredEvidence().workerIdentity, hostname: workersDevHostname };
      await writeFile(join(directory, "worker-identity.json"), JSON.stringify(workerIdentity), { mode: 0o600 });
      const env = {
        PATH: process.env.PATH, EVIDENCE_DIRECTORY: directory, HEAD_SHA: exactRevision,
        DEPLOY_URL: `https://${workersDevHostname}`, CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
        CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-deploy-token",
      };
      const stub = `import assert from "node:assert/strict";
        import { writeFileSync as recordCalls } from "node:fs";
        const mutations = [];
        let enabled = ${scenario.enabled};
        let previews = ${scenario.previews};
        const expectedEndpoint = "https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/integration-test-deploy";
        process.on("exit", () => recordCalls(process.env.EVIDENCE_DIRECTORY + "/mutations.json", JSON.stringify(mutations)));
        globalThis.fetch = async (url, options) => {
          assert.equal(options.redirect, "error");
          assert.ok(options.signal instanceof AbortSignal);
          assert.equal(options.headers.Authorization, "Bearer synthetic-deploy-token");
          if (url === expectedEndpoint) return Response.json({ success: true });
          if (url === expectedEndpoint + "/deployments") return Response.json({ success: true, result: [{
            id: "${exactDeploymentId}", created_on: "2026-09-01T00:00:00Z",
            versions: [{ version_id: "${scenario.replaced ? "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" : exactVersionId}", percentage: 100 }],
          }] });
          assert.equal(url, expectedEndpoint + "/subdomain");
          if (options.method === "POST") {
            const body = JSON.parse(options.body);
            assert.deepEqual(Object.keys(body), ["enabled", "previews_enabled"]);
            assert.equal(body.previews_enabled, false);
            mutations.push(body.enabled);
            if (!${Boolean(scenario.staleReadback)}) enabled = body.enabled;
            previews = false;
          }
          return Response.json({ success: true, result: { enabled, previews_enabled: previews } });
        };\n`;
      const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(scenario.step.run)?.[1];
      assert.equal(typeof program, "string");
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", stub + program], { cwd: repositoryRoot, env, encoding: "utf8", timeout: 5000 });
      assert.equal(result.status, scenario.status, result.stderr);
      assert.deepEqual(JSON.parse(await readFile(join(directory, "mutations.json"), "utf8")), scenario.mutations);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("readiness sends the Access pair only to the admitted origin and writes no credentials", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(({ name }) => name === "Wait for dedicated Worker readiness");
  const program = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof program, "string");
  for (const missing of [null, "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"]) {
    const directory = await mkdtemp(join(tmpdir(), "analytics-private-readiness-"));
    try {
      const environment = {
        PATH: process.env.PATH, EVIDENCE_DIRECTORY: directory, HEAD_SHA: exactRevision,
        DEPLOY_URL: `https://${exactHostname}`, CF_ACCESS_CLIENT_ID: "synthetic-client.access",
        CF_ACCESS_CLIENT_SECRET: "cfast_synthetic-secret", MAXIMUM_ATTEMPTS: "20",
        INTERVAL_MILLISECONDS: "15000", REQUEST_TIMEOUT_MILLISECONDS: "5000", MAXIMUM_ELAPSED_MILLISECONDS: "300000",
        ...(missing === null ? {} : { [missing]: "" }),
      };
      const stub = `import { writeFileSync as recordRequest } from "node:fs";
        globalThis.fetch = async (url, options) => {
          recordRequest(process.env.EVIDENCE_DIRECTORY + "/request.json", JSON.stringify({
            url: String(url), headers: options.headers, redirect: options.redirect,
            deadline: options.signal instanceof AbortSignal,
          }));
          return { ok: true, status: 200 };
        };\n`;
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", stub + program], {
        cwd: repositoryRoot, env: environment, encoding: "utf8", timeout: 5000, maxBuffer: 8192,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.signal, null);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(result.status, missing === null ? 0 : 1);
      if (missing !== null) {
        await assert.rejects(readFile(join(directory, "request.json")), { code: "ENOENT" });
        await assert.rejects(readFile(join(directory, "readiness.json")), { code: "ENOENT" });
        continue;
      }
      assert.deepEqual(JSON.parse(await readFile(join(directory, "request.json"), "utf8")), {
        url: `https://${exactHostname}/en-CA`, redirect: "error", deadline: true,
        headers: { "User-Agent": "egeria-analytics-certification-synthetic", "CF-Access-Client-Id": environment.CF_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": environment.CF_ACCESS_CLIENT_SECRET },
      });
      const receipt = await readFile(join(directory, "readiness.json"), "utf8");
      assert.equal(JSON.parse(receipt).attempts, 1);
      assert.doesNotMatch(receipt, /CF-Access|synthetic-client|cfast_/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

function measuredEvidence(mode = "exercise") {
  const context = {
    schemaVersion: "2.0.0",
    mode,
    event: { name: "workflow_dispatch" },
    source: {
      repository: "Egeria-Systems/egeria-scaffold",
      ref: "refs/heads/main",
      revision: exactRevision,
      expectedRevision: exactRevision,
      checkedOutRevision: exactRevision,
      exerciseRevision: exactRevision,
    },
    subject: {
      identifier: "analytics",
      version: "0.2.0",
      behaviorContractDigest: exactDigest,
    },
    environment: "integration-test-deploy",
    resources: {
      worker: "integration-test-deploy",
      target: "dedicated-protected-staging",
      hostname: exactHostname,
      production: false,
    },
  };
  const siteIdentity = {
    headSha: exactRevision,
    environment: "integration-test-deploy",
    hostname: exactHostname,
    identityKnown: true,
    site: {
      siteTag: exactSiteTag,
      siteTokenSha256: exactSiteTokenDigest,
      autoInstall: false,
    },
  };
  const workerIdentity = {
    headSha: exactRevision,
    environment: "integration-test-deploy",
    hostname: exactHostname,
    identityKnown: true,
    worker: {
      name: "integration-test-deploy",
      deploymentId: exactDeploymentId,
      versionId: exactVersionId,
    },
  };
  if (mode === "cleanup") {
    return {
      context,
      siteIdentity,
      workerIdentity,
      appBuild: null,
      siteReadback: null,
      deploymentReadback: null,
      readiness: null,
      browserJourney: null,
      cleanup: {
        schemaVersion: "2.0.0",
        headSha: exactRevision,
        environment: "integration-test-deploy",
        hostname: exactHostname,
        worker: "integration-test-deploy",
        site: {
          initialState: "present",
          identityDisposition: "matched",
          disposition: "retained",
          verified: true,
        },
        workerResource: {
          initialState: "absent",
          identityDisposition: "not-present",
          disposition: "absent",
          verified: true,
          workersDevEnabled: null,
          previewsEnabled: null,
        },
        dedicatedRecovery: "retained-with-workers-dev-disabled",
        operatorCleanupPending: true,
      },
    };
  }
  return {
    context,
    siteIdentity,
    workerIdentity,
    appBuild: {
      schemaVersion: "1.0.0",
      headSha: exactRevision,
      profile: "app",
      recipeVersion: "0.3.0",
      workerIntegration: { executed: ["app-analytics"], skipped: [] },
      appBuildEvidence: [{
        fixture: "app-analytics",
        effect: { version: "4.0.0-rc.112", packageSha256: "a".repeat(64) },
        client: { files: ["apps/web/.next/static/chunks/app.js"], bytes: 25, inspectedEffectMarkers: ["~effect/Effect"] },
        server: { files: 1, bytes: 100 },
        worker: { path: "apps/web/.open-next/server-functions/default/handler.mjs", bytes: 50, sha256: "b".repeat(64) },
      }],
    },
    siteReadback: {
      schemaVersion: "2.0.0",
      headSha: exactRevision,
      environment: "integration-test-deploy",
      hostname: exactHostname,
      createdByRun: true,
      reusedFromRevision: null,
      readbackVerified: true,
      siteTagMatchesIdentity: true,
      siteTokenMatchesIdentity: true,
      scriptTokenMatchesIdentity: true,
      autoInstall: false,
    },
    deploymentReadback: {
      schemaVersion: "1.0.0",
      headSha: exactRevision,
      environment: "integration-test-deploy",
      hostname: exactHostname,
      worker: "integration-test-deploy",
      scriptReadbackVerified: true,
      deploymentReadbackVerified: true,
      deploymentId: exactDeploymentId,
      versionId: exactVersionId,
      singleVersionAt100Percent: true,
    },
    readiness: {
      schemaVersion: "1.0.0",
      headSha: exactRevision,
      hostname: exactHostname,
      maximumAttempts: 20,
      intervalMilliseconds: 15_000,
      requestTimeoutMilliseconds: 5_000,
      maximumElapsedMilliseconds: 300_000,
      attempts: 4,
      elapsedMilliseconds: 45_321,
      succeeded: true,
      status: 200,
    },
    browserJourney: {
      schemaVersion: "1.1.0",
      traffic: "synthetic-only",
      requestEnvelopeLimit: 64,
      totalExternalRequests: 6,
      unexpectedExternalRequests: 0,
      cases: [
        "fresh-denial",
        "persisted-denial-reload",
        "purpose-specific-partial-grant",
        "positive-grant",
        "complete-withdrawal-reload",
      ],
      providers: {
        cloudflareWebAnalytics: { scriptRequests: 1, collectionRequests: 1 },
        googleAnalytics4: { scriptRequests: 1, collectionRequests: 1 },
        microsoftClarity: { scriptRequests: 1, collectionRequests: 1 },
      },
      freshDenial: {
        providerRequests: 0,
        unexpectedExternalRequests: 0,
        consentRecordPersisted: false,
        providerCookieCount: 0,
      },
      persistedDenialReload: {
        providerRequests: 0,
        unexpectedExternalRequests: 0,
        consentRecordPersisted: true,
        consentRecordSchemaVersion: 3,
        deniedPurposeCount: 3,
        providerCookieCount: 0,
      },
      partialGrant: {
        providerRequests: 2,
        unexpectedExternalRequests: 0,
        grantedPurpose: "aggregate-traffic-and-performance",
        grantedProvider: "cloudflareWebAnalytics",
        providers: {
          cloudflareWebAnalytics: { scriptRequests: 1, collectionRequests: 1 },
          googleAnalytics4: { scriptRequests: 0, collectionRequests: 0 },
          microsoftClarity: { scriptRequests: 0, collectionRequests: 0 },
        },
      },
      fullGrant: { providerRequests: 6, unexpectedExternalRequests: 0 },
      withdrawalReload: {
        providerRequests: 0,
        unexpectedExternalRequests: 0,
        captureStartedBeforeAction: true,
        networkIdleObserved: true,
        consentRecordPersisted: true,
        deniedPurposeCount: 3,
        providerCookiesBeforeWithdrawal: 2,
        providerCookiesAfterWithdrawal: 0,
      },
      providerSourceBoundary: {
        classifiedProviderRequests: 6,
        unexpectedExternalRequests: 0,
      },
    },
    cleanup: null,
  };
}

function enumerateSecretReferences(value, path = "") {
  if (typeof value === "string") {
    const match = /^\$\{\{ secrets\.([A-Z0-9_]+) \}\}$/u.exec(value);
    return match === null ? [] : [{ path, name: match[1] }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      enumerateSecretReferences(entry, `${path}[${index}]`),
    );
  }
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, entry]) =>
    enumerateSecretReferences(entry, path === "" ? key : `${path}.${key}`),
  );
}

const controlPlaneStepNames = [
  "Create and read back Web Analytics site",
  "Deploy dedicated certification Worker",
  "Read back dedicated Worker deployment",
  "Resolve exact exercise identity artifacts",
  "Download exact exercise identity artifacts",
  "Retain and disable task resources",
];

function assertBoundedControlPlaneRequests(source) {
  assert.match(
    source,
    /const controlPlaneFetch = \(input, init = \{\}\) =>\s*fetch\(input, \{ \.\.\.init, signal: AbortSignal\.timeout\(10_000\) \}\);/u,
  );
  assert.equal((source.match(/\bfetch\b/gu) ?? []).length, 1);
  assert.doesNotMatch(
    source,
    /\b(?:retry|retries|maximumAttempts|setTimeout)\b/iu,
  );
}

test("site-list refusals expose bounded diagnostics without provider content", async () => {
  const { readAnalyticsCertificationSite } = await import(receiptBuilderPath);
  const privateValue = "private-provider-value-must-not-appear";
  for (const scenario of [
    {
      status: 403,
      payload: { success: false, errors: [{ code: 10000, message: privateValue }, { code: privateValue }] },
      expected: { httpStatus: 403, apiSuccess: false, apiErrorCodes: [10000], resultCount: null, page: null, totalCount: null, totalPages: null },
    },
    {
      status: 200,
      payload: { success: true, result: [{ host: privateValue, site_token: privateValue }], result_info: { page: 1, total_count: 2, total_pages: 2 } },
      expected: { httpStatus: 200, apiSuccess: true, apiErrorCodes: [], resultCount: 1, page: 1, totalCount: 2, totalPages: 2 },
    },
    {
      status: 200,
      payload: { success: privateValue, errors: Array.from({ length: 20 }, () => ({ code: 10000, message: privateValue })), result: privateValue, result_info: { page: privateValue, total_count: -1, total_pages: Number.MAX_SAFE_INTEGER + 1 } },
      expected: { httpStatus: 200, apiSuccess: false, apiErrorCodes: Array(10).fill(10000), resultCount: null, page: null, totalCount: null, totalPages: null },
    },
  ]) {
    let requests = 0;
    const fetchResponse = async () => {
      requests += 1;
      return new Response(JSON.stringify(scenario.payload), { status: scenario.status });
    };
    await assert.rejects(
      readAnalyticsCertificationSite(fetchResponse, "https://api.example.test/sites", {}, exactHostname),
      (error) => {
        assert.equal(error.code, "ANALYTICS_PROVIDER_EVIDENCE_INVALID");
        assert.deepEqual(error.diagnostics, scenario.expected);
        assert.doesNotMatch(inspect(error), new RegExp(privateValue, "u"));
        return true;
      },
    );
    assert.equal(requests, 1);
  }
});

test("control-plane requests use exact per-request deadlines without retries", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const steps = Object.fromEntries(
    workflow.jobs.certify.steps.map((step) => [step.name, step]),
  );

  for (const name of controlPlaneStepNames) {
    const source = steps[name].run;
    assertBoundedControlPlaneRequests(source);
    assert.throws(() =>
      assertBoundedControlPlaneRequests(
        source.replace("AbortSignal.timeout(10_000)", "undefined"),
      ),
    );
    assert.throws(() =>
      assertBoundedControlPlaneRequests(
        `${source}\nawait fetch("https://provider.invalid");`,
      ),
    );
    assert.throws(() =>
      assertBoundedControlPlaneRequests(`${source}\nconst retries = 1;`),
    );
  }

  assert.match(
    steps["Wait for dedicated Worker readiness"].run,
    /AbortSignal\.timeout\(Math\.max\(1, Math\.min\(requestTimeoutMilliseconds, Math\.floor\(remaining\)\)\)\)/u,
  );
});

test("the manual workflow is main-only, revision-bound, pinned, and step-secret-isolated", async () => {
  const [workflowSource, browserFixture] = await Promise.all([
    readFile(workflowPath, "utf8"),
    readFile(browserFixturePath, "utf8"),
  ]);
  const workflow = parseYaml(workflowSource);
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs, {
    expected_revision: { description: "Exact reviewed main revision approved for certification", required: true, type: "string" },
    reuse_revision: { description: "Exact earlier exercise revision whose retained identities should be reused", required: false, type: "string" },
    observability_cleanup_run_id: { description: "Successful observability cleanup or reconciliation for Workers hostname reuse", required: false, type: "string" },
    exercise_revision: { description: "Exact earlier exercise revision to clean up; required only for cleanup", required: false, type: "string" },
    mode: { description: "Exercise or retain and disable the exact task resources", required: true, type: "choice", options: ["exercise", "cleanup"] },
  });
  assert.deepEqual(workflow.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(workflow.concurrency, {
    group: "integration-test-deploy",
    "cancel-in-progress": false,
    queue: "max",
  });
  assert.deepEqual(Object.keys(workflow.jobs), ["certify"]);
  const job = workflow.jobs.certify;
  assert.equal(job.if, "github.repository == 'Egeria-Systems/egeria-scaffold' && github.ref == 'refs/heads/main'");
  assert.equal(job.environment.name, "integration-test-deploy");
  assert.equal(job.environment.url, "${{ vars.DEPLOY_URL }}");
  assert.equal(job["timeout-minutes"], 90);
  assert.equal("continue-on-error" in job, false);
  assert.equal("strategy" in job, false);

  const steps = Object.fromEntries(job.steps.map((step) => [step.name, step]));
  assert.deepEqual(steps["Check out approved main revision"].with, {
    "fetch-depth": 0,
    ref: "${{ github.sha }}",
    "persist-credentials": false,
  });
  for (const step of job.steps.filter(({ uses }) => uses !== undefined)) {
    const [action] = step.uses.split("@");
    assert.equal(isPinnedGitHubActionReference(step.uses, action), true);
  }
  assert.match(steps["Validate trusted request"].run, /Egeria-Systems\/egeria-scaffold/u);
  assert.match(steps["Validate trusted request"].run, /refs\/heads\/main/u);
  assert.match(steps["Validate trusted request"].run, /workflow_dispatch/u);
  assert.deepEqual(steps["Verify checked out subject"].env, {
    EXPECTED_REVISION: "${{ inputs.expected_revision }}",
    EXERCISE_REVISION: "${{ inputs.exercise_revision }}",
    REUSE_REVISION: "${{ inputs.reuse_revision }}",
    OBSERVABILITY_CLEANUP_RUN_ID: "${{ inputs.observability_cleanup_run_id }}",
  });
  assert.match(steps["Verify checked out subject"].run, /node scripts\/verify-approved-revision\.mjs/u);
  assert.match(
    steps["Verify checked out subject"].run,
    /registry\.records\.analytics\.subject/u,
  );
  assert.match(steps["Verify checked out subject"].run, new RegExp(exactDigest, "u"));
  assert.match(
    steps["Verify and prepare analytics candidate"].run,
    /installedCapabilities[\s\S]+identifier === "analytics"[\s\S]+version === "0\.2\.0"/u,
  );
  assert.match(
    steps["Verify and prepare analytics candidate"].run,
    /\.egeria\/project\.yaml/u,
  );
  assert.match(steps["Generate exact analytics candidate"].run, /create --profile app /u);
  const preparation = steps["Verify and prepare analytics candidate"].run;
  assert.match(preparation, /run test:integration:cloudflare/u);
  assert.match(preparation, /inspectAppEffectBuild/u);
  assert.match(preparation, /requireAppRuntimeEvidence/u);
  assert.match(preparation, /app-build\.json/u);
  assert.deepEqual(job.env, {
    APPLICATION_ENVIRONMENT: "staging",
    CLOUDFLARE_ENV: "staging",
    NEXT_PUBLIC_SITE_URL: "${{ vars.DEPLOY_URL }}",
    BUILD_SOURCE_REVISION: "${{ github.sha }}",
    EXPECTED_REVISION: "${{ inputs.expected_revision }}",
  });
  const admission = steps["Verify protected staging inputs"];
  const trustedSource = steps["Install and build trusted source"];
  assert.equal(admission.if, "env.CERTIFICATION_MODE == 'exercise'");
  assert.ok(job.steps.indexOf(admission) < job.steps.indexOf(trustedSource));
  assert.deepEqual(trustedSource.run.trim().split("\n"), [
    "pnpm install --frozen-lockfile",
    "pnpm run build:builder",
    "node scripts/check-capability-certification.mjs",
  ]);
  for (const name of ["Verify protected staging inputs", "Wait for dedicated Worker readiness", "Exercise deployed consent behavior"]) {
    assert.equal(steps[name].env.CF_ACCESS_CLIENT_ID, "${{ secrets.CF_ACCESS_CLIENT_ID }}");
    assert.equal(steps[name].env.CF_ACCESS_CLIENT_SECRET, "${{ secrets.CF_ACCESS_CLIENT_SECRET }}");
  }
  for (const name of ["ANALYTICS_TEST_BUILD_FLAG", "ANALYTICS_TEST_TARGET", "ANALYTICS_TEST_EXPECTED_SITE_ORIGIN", "ANALYTICS_TEST_EXPECTED_CLOUDFLARE_TOKEN", "ANALYTICS_TEST_EXPECTED_GA4_ID", "ANALYTICS_TEST_EXPECTED_CLARITY_ID", "ANALYTICS_TEST_EXPECTED_VERIFICATION"]) {
    assert.match(preparation, new RegExp(`export ${name}=` , "u"));
  }
  const sourceCommit = preparation.indexOf('commit -m "Record analytics certification source"');
  const artifactRecord = preparation.indexOf('run check:prepared-artifact record staging');
  const preview = preparation.indexOf('run test:e2e:preview');
  assert.ok(sourceCommit >= 0 && artifactRecord > sourceCommit && preview > artifactRecord);
  assert.equal((preparation.match(/run check:prepared-artifact verify staging/gu) ?? []).length, 2);
  assert.match(preparation, /--builder-generated="\$ANALYTICS_GENERATED_REVISION"/u);
  const deployment = steps["Deploy dedicated certification Worker"].run;
  assert.ok(deployment.indexOf('run check:prepared-artifact verify staging') < deployment.indexOf('opennextjs-cloudflare deploy'));
  assert.match(deployment, /deploy --env staging --name integration-test-deploy -- --x-provision=false --x-auto-create=false/u);
  assert.ok(job.steps.indexOf(steps["Verify and prepare analytics candidate"]) < job.steps.indexOf(steps["Deploy dedicated certification Worker"]));
  assert.match(steps["Exercise deployed consent behavior"].run, /--retries=0/u);
  assert.match(steps["Exercise deployed consent behavior"].run, /synthetic/iu);
  assert.match(steps["Exercise deployed consent behavior"].run, /analytics-provider\.spec\.ts/u);
  assert.match(steps["Create and read back Web Analytics site"].run, /auto_install/u);
  assert.match(steps["Create and read back Web Analytics site"].run, /false/u);
  assert.match(
    steps["Prepare private identity envelopes"].run,
    /requireAnalyticsStagingOrigin\(process\.env\.DEPLOY_URL\)/u,
  );
  assert.match(
    steps["Create and read back Web Analytics site"].run,
    /site-identity\.json[\s\S]+readbackResponse/u,
  );
  for (const name of [
    "Upload Web Analytics identity",
    "Upload Worker identity",
  ]) {
    assert.match(String(steps[name].if), /always\(\)/u);
    assert.equal(steps[name].with["retention-days"], 90);
    assert.match(steps[name].with.name, /github\.sha/u);
  }
  assert.match(
    steps["Resolve exact exercise identity artifacts"].run,
    /workflow_run\?\.head_sha/u,
  );
  assert.match(
    steps["Resolve exact exercise identity artifacts"].run,
    /artifacts\?name=/u,
  );
  assert.doesNotMatch(
    steps["Resolve exact exercise identity artifacts"].run,
    /workflow_run\?\.event/u,
  );
  assert.match(
    steps["Download exact exercise identity artifacts"].run,
    /artifact_ids[\s\S]+unzip/u,
  );
  assert.match(
    steps["Download exact exercise identity artifacts"].run,
    /content-length[\s\S]+65_536/u,
  );
  assert.match(
    steps["Download exact exercise identity artifacts"].run,
    /unzip -Z1[\s\S]+site-identity\.json[\s\S]+worker-identity\.json/u,
  );
  assert.match(
    steps["Read back dedicated Worker deployment"].run,
    /deployment-readback\.json/u,
  );
  assert.equal(
    steps["Wait for dedicated Worker readiness"].env.MAXIMUM_ATTEMPTS,
    "20",
  );
  assert.equal(
    steps["Wait for dedicated Worker readiness"].env.INTERVAL_MILLISECONDS,
    "15000",
  );
  assert.equal(
    steps["Wait for dedicated Worker readiness"].env.REQUEST_TIMEOUT_MILLISECONDS,
    "5000",
  );
  assert.equal(
    steps["Wait for dedicated Worker readiness"].env.MAXIMUM_ELAPSED_MILLISECONDS,
    "300000",
  );
  assert.match(
    steps["Wait for dedicated Worker readiness"].run,
    /AbortSignal\.timeout/u,
  );
  assert.match(
    steps["Wait for dedicated Worker readiness"].run,
    /const readinessTarget = new URL\("\/en-CA", target\);[\s\S]+fetch\(readinessTarget,/u,
  );
  assert.doesNotMatch(
    steps["Wait for dedicated Worker readiness"].run,
    /fetch\(target,/u,
  );
  assert.match(
    steps["Wait for dedicated Worker readiness"].run,
    /elapsedMilliseconds[\s\S]+attempts/u,
  );
  assert.ok(
    job.steps.indexOf(steps["Read back dedicated Worker deployment"]) <
      job.steps.indexOf(steps["Wait for dedicated Worker readiness"]),
  );
  assert.ok(
    job.steps.indexOf(steps["Wait for dedicated Worker readiness"]) <
      job.steps.indexOf(steps["Exercise deployed consent behavior"]),
  );
  assert.match(steps["Retain and disable task resources"].run, /integration-test-deploy/u);
  assert.match(
    steps["Retain and disable task resources"].run,
    /planAnalyticsCertificationCleanup/u,
  );
  assert.match(steps["Retain and disable task resources"].run, /cleanup\.json/u);
  assert.match(
    steps["Build redacted receipt"].run,
    /--input-directory/u,
  );
  assert.doesNotMatch(
    steps["Build redacted receipt"].run,
    /attempts:\s*1|elapsed(?:Seconds|Milliseconds):\s*0|compatibilityBaseline|cleanup-recovery/u,
  );
  assert.equal(steps["Upload redacted receipt"].with["retention-days"], 7);
  assert.doesNotMatch(
    steps["Upload redacted receipt"].with.path,
    /raw|payload|log|trace|screenshot|video|site-info/iu,
  );

  const secretReferences = enumerateSecretReferences(workflow);
  assert.deepEqual(
    [...new Set(secretReferences.map(({ name }) => name))].sort(),
    [
      "CF_ACCESS_CLIENT_ID",
      "CF_ACCESS_CLIENT_SECRET",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_DEPLOY_API_TOKEN",
      "CLOUDFLARE_WEB_ANALYTICS_API_TOKEN",
    ],
  );
  for (const { path } of secretReferences) {
    assert.match(
      path,
      /steps\[[0-9]+\]\.env/u,
    );
    assert.doesNotMatch(path, /jobs\.certify\.env/u);
  }
  for (const step of job.steps.filter(({ env }) =>
    Object.values(env ?? {}).some((value) =>
      String(value).includes("${{ secrets."),
    ),
  )) {
    assert.doesNotMatch(step.run, /pnpm\s+(?:install|run\s+(?:build|test|lint|typecheck))|npm\s+(?:install|test|run)/iu);
  }
  assert.doesNotMatch(
    workflowSource,
    /pull_request|push:|schedule:|continue-on-error|cancel-in-progress:\s*true|--retries=[1-9]|provider-confirmed|verify:compatibility-proof|compatibilityBaseline|cleanup-recovery/iu,
  );
  assert.match(browserFixture, /ANALYTICS_PROVIDER_BROWSER_RECEIPT_PATH/u);
  assert.match(browserFixture, /data-analytics-consent-action/u);
  assert.match(browserFixture, /cloudflare-web-analytics/u);
  assert.match(browserFixture, /google-analytics-4/u);
  assert.match(browserFixture, /microsoft-clarity/u);
  assert.match(browserFixture, /c\.bing\.com/u);
  assert.match(browserFixture, /analytics\.google\.com/u);
  assert.match(browserFixture, /kind:\s*"script"/u);
  assert.match(browserFixture, /kind:\s*"collection"/u);
  assert.match(browserFixture, /requestEnvelopeLimit\s*=\s*64/u);
  assert.match(
    browserFixture,
    /action\(page,\s*"decline"\)[\s\S]+waitForLoadState\("networkidle"\)[\s\S]+performance\.getEntriesByType\("resource"\)/u,
  );
  assert.match(
    browserFixture,
    /reloadedDocumentResources[\s\S]+classifyUrl\(url, applicationRoot\.origin\)[\s\S]+providerRequests\(withdrawalRequests\)/u,
  );
  assert.doesNotMatch(browserFixture, /withdrawal(?:Reload)?StartIndex/u);
  assert.doesNotMatch(browserFixture, /requests\s*=\s*\[\]/u);
  const providerRelay = /^async function relayProviderRequest\([^\n]+\n[\s\S]*?^\}/mu.exec(browserFixture)?.[0];
  assert.equal(typeof providerRelay, "string");
  assert.match(
    providerRelay,
    /Object\.entries\(route\.request\(\)\.headers\(\)\)\.filter\(\(\[name\]\) =>\s*!\["cf-access-client-id", "cf-access-client-secret", "authorization", "proxy-authorization"\]\.includes\(name\.toLowerCase\(\)\)/u,
  );
  assert.match(
    providerRelay,
    /response = await route\.fetch\(\{ headers, maxRedirects: 0, maxRetries: 0, timeout: 10000 \}\)/u,
  );
  assert.match(
    providerRelay,
    /if \(\[301, 302, 303, 307, 308\]\.includes\(response\.status\(\)\)\) \{\s*await route\.abort\("blockedbyclient"\);\s*return;\s*\}\s*await route\.fulfill\(\{ response \}\);/u,
  );
  assert.match(providerRelay, /finally \{\s*await response\?\.dispose\(\);/u);
  assert.equal((browserFixture.match(/route\.fulfill\(/gu) ?? []).length, 1);
  assert.doesNotMatch(browserFixture, /route\.fulfill\(\{[^}]*\b(?:body|status|json)\s*:/u);

  const inlinePrograms = job.steps.flatMap((step) =>
    [...String(step.run ?? "").matchAll(/node --input-type=module -e '\n([\s\S]*?)\n\s*'/gu)].map(
      ([, source]) => source,
    ),
  );
  assert.ok(inlinePrograms.length >= 10);
  for (const source of inlinePrograms) {
    const parsed = spawnSync(
      process.execPath,
      ["--input-type=module", "--check"],
      { input: source, encoding: "utf8" },
    );
    assert.equal(parsed.status, 0, parsed.stderr);
  }
});

test("analytics candidate preparation executes the current recipe guard and detects stale recipe admission", async () => {
  const workflowSource = await readFile(workflowPath, "utf8");
  const workflow = parseYaml(workflowSource);
  const step = workflow.jobs.certify.steps.find(
    ({ name }) => name === "Verify and prepare analytics candidate",
  );
  const source = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)?.[1];
  assert.equal(typeof source, "string");
  const directory = await mkdtemp(join(tmpdir(), "analytics-candidate-admission-"));
  const candidate = join(directory, "candidate");
  const environment = {
    RUNNER_TEMP: directory,
    CERTIFICATION_ROOT: candidate,
    GOOGLE_ANALYTICS_MEASUREMENT_ID: "G-SYNTHETIC123",
    MICROSOFT_CLARITY_PROJECT_ID: "synthetic-clarity",
    GOOGLE_SEARCH_CONSOLE_VERIFICATION_TOKEN: "synthetic-verification-token",
  };
  const settings = {
    consent: { policy: "explicit-opt-in" },
    providers: {
      cloudflareWebAnalytics: true,
      googleAnalytics4: true,
      microsoftClarity: { audience: "not-directed-to-minors" },
    },
    operationalIntegrations: {
      googleSearchConsole: true,
      lookerStudio: { connector: "google-analytics-4" },
    },
  };
  const verifyAdmission = async (program) => {
    for (const recipeVersion of ["0.2.7", "0.2.5", "0.2.3", "0.2.2", "0.2.1", "0.2.0", "0.3.0"]) {
      await writeFile(join(directory, "analytics-certification-infer.json"), JSON.stringify({
        ok: true, result: { state: { kind: "valid", value: {
          origin: { profile: "app", recipeVersion },
          installedCapabilities: [
            { identifier: "app-foundation", version: "0.3.0" },
            { identifier: "site-routing", version: "0.5.0" },
            { identifier: "analytics", version: "0.2.0" },
            { identifier: "multilingual", version: "0.1.1" },
          ],
        } } },
      }));
      const result = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
        cwd: repositoryRoot, encoding: "utf8", env: environment, timeout: 10_000, maxBuffer: 32_768,
      });
      assert.equal(result.error, undefined);
      assert.equal(result.signal, null);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(result.status, recipeVersion === "0.3.0" ? 0 : 1, recipeVersion);
    }
  };
  try {
    await mkdir(join(candidate, ".egeria"), { recursive: true });
    await writeFile(join(directory, "analytics-certification-doctor.json"), JSON.stringify({ ok: true, result: { healthy: true, diagnostics: [] } }));
    await writeFile(join(directory, "analytics-certification-diff.json"), JSON.stringify({ ok: true, result: { equal: true, differences: [] } }));
    await writeFile(join(candidate, ".egeria/project.yaml"), JSON.stringify({ capabilitySettings: { analytics: settings } }));
    await verifyAdmission(source);
    const staleGuard = source.replace('recipeVersion !== "0.3.0"', 'recipeVersion !== "0.2.7"');
    assert.notEqual(staleGuard, source);
    await assert.rejects(() => verifyAdmission(staleGuard), {
      code: "ERR_ASSERTION", actual: 0, expected: 1,
    });
    assert.equal(await readFile(workflowPath, "utf8"), workflowSource);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cleanup admission separates the approved executor from an ancestral exercise", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(
    ({ name }) => name === "Verify checked out subject",
  );
  const directory = await mkdtemp(join(tmpdir(), "analytics-revision-admission-"));
  const environmentPath = join(directory, "environment");
  const git = (...arguments_) => execFileAsync("git", [
    "-c", "user.name=Certification Test",
    "-c", "user.email=certification@example.invalid",
    "-c", "commit.gpgsign=false",
    ...arguments_,
  ], { cwd: directory });
  try {
    await mkdir(join(directory, "scripts"));
    await mkdir(join(directory, "certifications"));
    for (const path of ["scripts/verify-approved-revision.mjs", "certifications/capabilities.json"]) {
      await writeFile(join(directory, path), await readFile(join(repositoryRoot, path)));
    }
    await git("init", "--initial-branch=main");
    await git("commit", "--allow-empty", "-m", "Exercise revision");
    const earlierRevision = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("commit", "--allow-empty", "-m", "Cleanup executor revision");
    const executorRevision = (await git("rev-parse", "HEAD")).stdout.trim();
    const unrelatedRevision = (await git("commit-tree", "HEAD^{tree}", "-m", "Unrelated revision")).stdout.trim();
    const environment = {
      PATH: process.env.PATH,
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: executorRevision,
      EXPECTED_REVISION: executorRevision,
      GITHUB_RUN_ATTEMPT: "1",
      CERTIFICATION_MODE: "cleanup",
      EXERCISE_REVISION: earlierRevision,
      GITHUB_ENV: environmentPath,
    };
    const run = async (overrides = {}) => {
      await writeFile(environmentPath, "");
      return spawnSync("bash", ["-e", "-c", step.run], {
        cwd: directory, encoding: "utf8", env: { ...environment, ...overrides },
      });
    };
    const accepted = await run();
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(await readFile(environmentPath, "utf8"), `EXERCISE_REVISION=${earlierRevision}\nREUSE_REVISION=\nRESOURCE_REVISION=${earlierRevision}\n`);
    const exercise = await run({ CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "" });
    assert.equal(exercise.status, 0, exercise.stderr);
    assert.equal(await readFile(environmentPath, "utf8"), `EXERCISE_REVISION=${executorRevision}\nREUSE_REVISION=\nRESOURCE_REVISION=\n`);
    const reused = await run({ CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "", REUSE_REVISION: earlierRevision });
    assert.equal(reused.status, 0, reused.stderr);
    assert.equal(await readFile(environmentPath, "utf8"), `EXERCISE_REVISION=${executorRevision}\nREUSE_REVISION=${earlierRevision}\nRESOURCE_REVISION=${earlierRevision}\n`);
    const handoff = { CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "", REUSE_REVISION: earlierRevision, OBSERVABILITY_CLEANUP_RUN_ID: "812" };
    assert.equal((await run(handoff)).status, 0);
    for (const [name, overrides] of [
      ["missing exercise", { EXERCISE_REVISION: "" }],
      ["malformed exercise", { EXERCISE_REVISION: "main" }],
      ["unknown exercise", { EXERCISE_REVISION: "f".repeat(40) }],
      ["non-ancestral exercise", { EXERCISE_REVISION: unrelatedRevision }],
      ["unapproved executor", { EXPECTED_REVISION: earlierRevision }],
      ["wrong ref", { GITHUB_REF: "refs/heads/other" }],
      ["exercise override", { CERTIFICATION_MODE: "exercise" }],
      ["cleanup reuse input", { REUSE_REVISION: earlierRevision }],
      ["cleanup handoff input", { OBSERVABILITY_CLEANUP_RUN_ID: "812" }],
      ["handoff with no analytics predecessor", { ...handoff, REUSE_REVISION: "" }],
      ["malformed handoff run", { ...handoff, OBSERVABILITY_CLEANUP_RUN_ID: "main" }],
      ["handoff rerun", { ...handoff, GITHUB_RUN_ATTEMPT: "2" }],
      ["unrelated reuse", { CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "", REUSE_REVISION: unrelatedRevision }],
      ["malformed reuse", { CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "", REUSE_REVISION: "main" }],
      ["same revision reuse", { CERTIFICATION_MODE: "exercise", EXERCISE_REVISION: "", REUSE_REVISION: executorRevision }],
    ]) {
      assert.notEqual((await run(overrides)).status, 0, name);
      assert.equal(await readFile(environmentPath, "utf8"), "", name);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cleanup resolves only the selected exercise artifacts after main advances", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const step = workflow.jobs.certify.steps.find(
    ({ name }) => name === "Resolve exact exercise identity artifacts",
  );
  const source = /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(step.run)[1];
  const directory = await mkdtemp(join(tmpdir(), "analytics-exercise-artifacts-"));
  const environmentPath = join(directory, "environment");
  const executorRevision = "b".repeat(40);
  const expressions = {
    "${{ github.sha }}": executorRevision,
    "${{ env.RESOURCE_REVISION }}": exactRevision,
    "${{ github.token }}": "synthetic-github-token",
    "${{ github.api_url }}": "https://github.invalid",
    "${{ github.repository }}": "Egeria-Systems/egeria-scaffold",
  };
  const environment = Object.fromEntries(
    Object.entries(step.env).map(([name, value]) => [name, expressions[value]]),
  );
  const artifacts = ["site", "worker"].map((kind, index) => ({
    name: `analytics-certification-${kind}-identity-${exactRevision}`,
    id: index + 1,
    expired: false,
    workflow_run: { head_sha: exactRevision, head_branch: "main" },
  }));
  const run = async (values) => {
    await writeFile(environmentPath, "");
    const mockedFetch = `globalThis.fetch = async (url) => ({ ok: true, json: async () => ({ artifacts: ${JSON.stringify(values)}.filter(artifact => artifact.name === new URL(url).searchParams.get("name")) }) });\n`;
    return spawnSync(process.execPath, ["--input-type=module", "--eval", mockedFetch + source], {
      encoding: "utf8", env: { ...environment, GITHUB_ENV: environmentPath },
    });
  };
  try {
    const accepted = await run(artifacts);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(await readFile(environmentPath, "utf8"), "SITE_IDENTITY_ARTIFACT_ID=1\nWORKER_IDENTITY_ARTIFACT_ID=2\n");
    for (const [name, values] of [
      ["missing identity", artifacts.slice(0, 1)],
      ["ambiguous identity", [...artifacts, { ...artifacts[0], id: 3 }]],
      ["expired identity", artifacts.map((artifact) => ({ ...artifact, expired: true }))],
      ["wrong revision", artifacts.map((artifact) => ({ ...artifact, workflow_run: { ...artifact.workflow_run, head_sha: executorRevision } }))],
      ["wrong branch", artifacts.map((artifact) => ({ ...artifact, workflow_run: { ...artifact.workflow_run, head_branch: "other" } }))],
    ]) {
      assert.notEqual((await run(values)).status, 0, name);
      assert.equal(await readFile(environmentPath, "utf8"), "", name);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cleanup receipts bind earlier exercise identities separately from their executor", async () => {
  const { createAnalyticsCertificationProviderReceiptForTesting: createReceipt } =
    await import(receiptBuilderPath);
  const evidence = measuredEvidence("cleanup");
  const executorRevision = "b".repeat(40);
  Object.assign(evidence.context.source, {
    revision: executorRevision,
    expectedRevision: executorRevision,
    checkedOutRevision: executorRevision,
  });
  const receipt = createReceipt(evidence);
  assert.equal(receipt.headSha, executorRevision);
  assert.equal(receipt.exerciseRevision, exactRevision);
  assert.deepEqual(receipt.outcomes, []);
  for (const [name, mutate] of [
    ["missing exercise", (value) => { delete value.context.source.exerciseRevision; }],
    ["malformed exercise", (value) => { value.context.source.exerciseRevision = "main"; }],
    ["wrong exercise", (value) => { value.context.source.exerciseRevision = executorRevision; }],
    ["mixed site identity", (value) => { value.siteIdentity.headSha = executorRevision; }],
    ["mixed Worker identity", (value) => { value.workerIdentity.headSha = executorRevision; }],
    ["mixed cleanup measurement", (value) => { value.cleanup.headSha = executorRevision; }],
    ["unapproved executor", (value) => { value.context.source.expectedRevision = exactRevision; }],
  ]) {
    const invalid = structuredClone(evidence);
    mutate(invalid);
    assert.throws(() => createReceipt(invalid), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" }, name);
  }
  const exercise = measuredEvidence();
  exercise.context.source.exerciseRevision = executorRevision;
  assert.throws(() => createReceipt(exercise), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
});

test("reuse envelopes preserve resource identities and refuse mixed provenance", async () => {
  const { prepareAnalyticsCertificationReuse } = await import(receiptBuilderPath);
  const evidence = measuredEvidence();
  const context = { headSha: exactRevision, environment: "integration-test-deploy", hostname: exactHostname, worker: "integration-test-deploy" };
  const input = { context, siteIdentity: evidence.siteIdentity, workerIdentity: evidence.workerIdentity, headSha: "b".repeat(40) };
  assert.deepEqual(prepareAnalyticsCertificationReuse(input), {
    siteIdentity: { ...evidence.siteIdentity, headSha: "b".repeat(40) },
    workerIdentity: { ...evidence.workerIdentity, headSha: "b".repeat(40) },
  });
  assert.equal(evidence.siteIdentity.headSha, exactRevision);
  for (const mutate of [
    (value) => { value.context.environment = "analytics-certification"; },
    (value) => { value.context.worker = "analytics-certification"; },
    (value) => { value.context.hostname = "analytics-certification.example-account.workers.dev"; },
    (value) => { value.siteIdentity.headSha = "c".repeat(40); },
    (value) => { value.workerIdentity.hostname = "other.example.workers.dev"; },
    (value) => { value.headSha = exactRevision; },
    (value) => { value.siteIdentity.site.autoInstall = true; },
  ]) {
    const invalid = structuredClone(input);
    mutate(invalid);
    assert.throws(() => prepareAnalyticsCertificationReuse(invalid), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
  }
});

test("analytics adopts only a verified closed Worker after observability cleanup", async () => {
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const steps = Object.fromEntries(workflow.jobs.certify.steps.map((step) => [step.name, step]));
  const program = (name) => /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(steps[name].run)[1];
  const directory = await mkdtemp(join(tmpdir(), "analytics-worker-handoff-"));
  try {
    const headSha = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })).stdout.trim();
    const reuseRevision = "b".repeat(40);
    const { siteIdentity, workerIdentity } = measuredEvidence();
    Object.assign(siteIdentity, { headSha: reuseRevision, hostname: workersDevHostname });
    Object.assign(workerIdentity, { headSha: reuseRevision, hostname: workersDevHostname });
    const previous = { ...workerIdentity, headSha, worker: { ...workerIdentity.worker, versionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee0" } };
    const retained = { ...previous, worker: { name: "integration-test-deploy", deploymentId: "11111111-2222-4333-8444-555555555556", versionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1" } };
    const receipt = {
      runId: "812", exerciseRunId: "811", cleanupTag: "observability-cleanup-810-1", previous, retained,
      workersDevEnabled: false, previewsEnabled: false, temporarySecretsPresent: false,
    };
    const archiveDirectory = join(directory, "archives");
    await mkdir(archiveDirectory);
    const archive = async (stem, member, document) => {
      await writeFile(join(archiveDirectory, member), JSON.stringify(document));
      await execFileAsync("zip", ["-q", `${stem}.zip`, member], { cwd: archiveDirectory });
      return (await readFile(join(archiveDirectory, `${stem}.zip`))).toString("base64");
    };
    const archives = {
      21: await archive("exercise", "worker-identity.json", previous),
      22: await archive("cleanup", "cleanup-identity.json", receipt),
      23: await archive("invalid-cleanup", "cleanup-identity.json", { ...receipt, exerciseRunId: "812" }),
    };
    const boundary = `
      const archives = ${JSON.stringify(archives)};
      const retained = ${JSON.stringify(retained.worker)};
      const fault = process.env.TEST_HANDOFF_FAULT;
      const json = (body) => Response.json(body);
      const provider = (result) => json({ success: true, result });
      globalThis.fetch = async (input, init = {}) => {
        const { hostname, pathname } = new URL(input);
        if (hostname !== process.env.TEST_HANDOFF_API || (init.method ?? "GET") !== "GET") process.exit(70);
        if (hostname === "api.github.com") {
          const run = /\\/runs\\/(811|812)$/u.exec(pathname)?.[1];
          if (run) return json({
            id: Number(run), path: fault === "unrelated-run" && run === "812" ? ".github/workflows/analytics-certification.yml" : ".github/workflows/observability-error-diagnostics-certification.yml",
            status: "completed", conclusion: fault === "failed-cleanup" && run === "812" ? "failure" : "success",
            head_branch: "main", run_attempt: 1, head_sha: process.env.HEAD_SHA, event: "workflow_dispatch",
            created_at: "2026-12-04T21:30:00Z", updated_at: "2026-12-04T21:20:00Z",
          });
          const artifactRun = /\\/runs\\/(811|812)\\/artifacts$/u.exec(pathname)?.[1];
          if (artifactRun) return json({ total_count: 1, artifacts: [{
            id: artifactRun === "811" ? 21 : fault === "invalid-receipt" ? 23 : 22,
            name: artifactRun === "811" ? "observability-staging-worker-identity" : "observability-staging-cleanup-identity",
            expired: fault === "expired-receipt",
            workflow_run: { id: Number(artifactRun), head_sha: process.env.HEAD_SHA, head_branch: "main" },
          }] });
          const bytes = archives[/\\/artifacts\\/(21|22|23)\\/zip$/u.exec(pathname)?.[1]];
          if (bytes) {
            const archive = Buffer.from(bytes, "base64");
            return new Response(archive, { headers: { "content-length": String(archive.length) } });
          }
        } else {
          if (pathname.endsWith("/workers/subdomain")) return provider({ subdomain: "qa-account" });
          if (pathname.endsWith("/scripts/integration-test-deploy")) return provider({});
          if (pathname.endsWith("/deployments")) return provider([{
            id: fault === "different-deployment" ? ${JSON.stringify(exactDeploymentId)} : retained.deploymentId,
            created_on: "2026-12-04T21:28:00Z",
            versions: [{ version_id: fault === "different-version" ? ${JSON.stringify(exactVersionId)} : retained.versionId, percentage: 100 }],
          }]);
          if (pathname.endsWith("/subdomain")) return provider({ enabled: fault === "open-hostname", previews_enabled: fault === "open-preview" });
          if (pathname.endsWith("/secrets")) return provider(fault === "residual-secret" ? [{ name: "BETTER_STACK_SOURCE_TOKEN", type: "secret_text" }] : []);
        }
        process.exit(71);
      };
    `;
    const run = (step, api, fault = "", url = `https://${workersDevHostname}`) => {
      const bindings = {
        "${{ github.sha }}": headSha,
        "${{ vars.DEPLOY_URL }}": url,
        "${{ runner.temp }}/analytics-certification-evidence": directory,
        "${{ inputs.observability_cleanup_run_id }}": "812",
        "${{ github.token }}": "synthetic-github-token",
        "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}": "a".repeat(32),
        "${{ secrets.CLOUDFLARE_DEPLOY_API_TOKEN }}": "synthetic-deployment-token",
      };
      const environment = {
        PATH: process.env.PATH, REUSE_REVISION: reuseRevision, TEST_HANDOFF_API: api, TEST_HANDOFF_FAULT: fault,
      };
      for (const [name, expression] of Object.entries(steps[step].env)) {
        if (Object.hasOwn(bindings, expression)) environment[name] = bindings[expression];
      }
      return spawnSync(process.execPath, ["--input-type=module", "--eval", boundary + program(step)], {
        cwd: repositoryRoot, encoding: "utf8", env: environment,
      });
    };
    const prepare = "Prepare private identity envelopes";
    const deploy = "Deploy dedicated certification Worker";
    const read = async (name) => JSON.parse(await readFile(join(directory, `${name}-identity.json`), "utf8"));
    for (const fault of ["unrelated-run", "failed-cleanup", "invalid-receipt", "expired-receipt"]) {
      await writeFile(join(directory, "site-identity.json"), JSON.stringify(siteIdentity));
      await writeFile(join(directory, "worker-identity.json"), JSON.stringify(workerIdentity));
      assert.equal(run(prepare, "api.github.com", fault).status, 1, fault);
      assert.deepEqual(await read("site"), siteIdentity, fault);
      assert.deepEqual(await read("worker"), workerIdentity, fault);
    }
    assert.equal(run(prepare, "api.github.com", "", `https://${exactHostname}`).status, 1);
    const admitted = run(prepare, "api.github.com");
    assert.equal(admitted.status, 0, admitted.stderr);
    assert.deepEqual(await read("site"), { ...siteIdentity, headSha });
    assert.deepEqual(await read("worker"), retained);
    const closed = run(deploy, "api.cloudflare.com");
    assert.equal(closed.status, 0, closed.stderr);
    for (const fault of ["different-deployment", "different-version", "open-hostname", "open-preview", "residual-secret"]) {
      assert.equal(run(deploy, "api.cloudflare.com", fault).status, 1, fault);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("exercise reuses only the recorded manual site and disabled Worker deployment", async () => {
  const { createHash } = await import("node:crypto");
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const steps = Object.fromEntries(workflow.jobs.certify.steps.map((step) => [step.name, step]));
  const program = (name) => /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(steps[name].run)[1];
  for (const scenario of ["fresh", "partial", "matching", "site-replaced", "worker-replaced", "worker-active", "missing-site", "missing-worker", "fresh-refuses-existing", "incomplete-fresh-list"]) {
    const directory = await mkdtemp(join(tmpdir(), "analytics-reuse-"));
    try {
      const evidence = measuredEvidence();
      evidence.siteIdentity.site.siteTokenSha256 = createHash("sha256").update("synthetic-public-site-token").digest("hex");
      if (["fresh", "incomplete-fresh-list"].includes(scenario)) Object.assign(evidence.siteIdentity, { identityKnown: false, site: null });
      if (["fresh", "partial", "incomplete-fresh-list"].includes(scenario)) Object.assign(evidence.workerIdentity, { identityKnown: false, worker: null });
      await writeFile(join(directory, "site-identity.json"), JSON.stringify(evidence.siteIdentity), { mode: 0o600 });
      await writeFile(join(directory, "worker-identity.json"), JSON.stringify(evidence.workerIdentity), { mode: 0o600 });
      const provider = `
        import { writeFileSync as recordCalls } from "node:fs";
        const calls = [];
        const scenario = ${JSON.stringify(scenario)};
        process.on("exit", () => recordCalls(process.env.EVIDENCE_DIRECTORY + "/calls.json", JSON.stringify(calls)));
        const json = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
        globalThis.fetch = async (url, options = {}) => {
          if (!(options.signal instanceof AbortSignal)) throw new Error("Missing request deadline");
          if (options.method && options.method !== "GET") {
            calls.push(options.method);
            if (scenario === "fresh" && options.method === "POST" && new URL(url).pathname.endsWith("/rum/site_info") && options.body === JSON.stringify({ host: ${JSON.stringify(exactHostname)}, auto_install: false })) return json({ host: ${JSON.stringify(exactHostname)}, site_tag: ${JSON.stringify(exactSiteTag)}, site_token: "synthetic-public-site-token", auto_install: false });
            throw new Error("Unexpected resource mutation");
          }
          const path = new URL(url).pathname;
          const site = { host: ${JSON.stringify(exactHostname)}, site_tag: scenario === "site-replaced" ? "replacement-site-tag" : ${JSON.stringify(exactSiteTag)}, site_token: "synthetic-public-site-token", auto_install: false, snippet: "synthetic-public-site-token" };
          if (path.endsWith("/rum/site_info/list")) {
            const result = ["fresh", "missing-site", "incomplete-fresh-list"].includes(scenario) ? [] : [site];
            return { ok: true, json: async () => ({ success: true, result, result_info: { page: 1, total_pages: scenario === "incomplete-fresh-list" ? 2 : 1, total_count: scenario === "incomplete-fresh-list" ? 1 : result.length } }) };
          }
          if (path.includes("/rum/site_info/")) return scenario === "missing-site" ? { ok: false, status: 404 } : json(site);
          if (path.endsWith("/deployments")) return json([{ id: scenario === "worker-replaced" ? ${JSON.stringify(exactVersionId)} : ${JSON.stringify(exactDeploymentId)}, created_on: "2026-09-23T00:00:00Z", versions: [{ version_id: ${JSON.stringify(exactVersionId)}, percentage: 100 }] }]);
          if (path.endsWith("/subdomain")) return json({ enabled: scenario === "worker-active", previews_enabled: false });
          if (path.endsWith("/workers/scripts/integration-test-deploy")) return { ok: !["fresh", "partial", "missing-worker"].includes(scenario), status: ["fresh", "partial", "missing-worker"].includes(scenario) ? 404 : 200 };
          throw new Error("Unexpected provider request");
        };
      `;
      const environment = {
        HEAD_SHA: exactRevision, REUSE_REVISION: ["fresh", "fresh-refuses-existing", "incomplete-fresh-list"].includes(scenario) ? "" : "b".repeat(40),
        EVIDENCE_DIRECTORY: directory, RUNNER_TEMP: directory, DEPLOY_URL: `https://${exactHostname}`,
        CLOUDFLARE_ACCOUNT_ID: "synthetic-account", CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-deploy-token", CLOUDFLARE_WEB_ANALYTICS_API_TOKEN: "synthetic-analytics-token",
      };
      const site = spawnSync(process.execPath, ["--input-type=module", "--eval", provider + program("Create and read back Web Analytics site")], { cwd: repositoryRoot, encoding: "utf8", env: environment });
      if (["site-replaced", "missing-site", "fresh-refuses-existing", "incomplete-fresh-list"].includes(scenario)) {
        assert.notEqual(site.status, 0, scenario);
      } else {
        assert.equal(site.status, 0, site.stderr);
        const readback = JSON.parse(await readFile(join(directory, "site-readback.json"), "utf8"));
        assert.equal(readback.createdByRun, scenario === "fresh");
        assert.equal(readback.reusedFromRevision, scenario === "fresh" ? null : "b".repeat(40));
        assert.deepEqual(JSON.parse(await readFile(join(directory, "calls.json"), "utf8")), scenario === "fresh" ? ["POST"] : [], scenario);
        const worker = spawnSync(process.execPath, ["--input-type=module", "--eval", provider + program("Deploy dedicated certification Worker")], { cwd: repositoryRoot, encoding: "utf8", env: environment });
        assert.equal(worker.status === 0, ["fresh", "partial", "matching"].includes(scenario), worker.stderr || scenario);
      }
      assert.deepEqual(JSON.parse(await readFile(join(directory, "calls.json"), "utf8")), [], scenario);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("recovery retains exact resources and verifies both Worker URL controls without deleting", async () => {
  const { createHash } = await import("node:crypto");
  const workflow = parseYaml(await readFile(workflowPath, "utf8"));
  const steps = Object.fromEntries(workflow.jobs.certify.steps.map((step) => [step.name, step]));
  const program = (name) => /node --input-type=module -e '\n([\s\S]*?)\n\s*'/u.exec(steps[name].run)[1];
  const executorRevision = "b".repeat(40);
  for (const scenario of ["retained", "absent", "replacement-worker", "replacement-site", "unknown-worker", "unknown-site", "post-change-worker", "post-change-site", "still-enabled", "preview-enabled", "write-failure", "read-failure", "incomplete-known-list", "incomplete-unknown-list"]) {
    const directory = await mkdtemp(join(tmpdir(), "analytics-recovery-execution-"));
    const environment = {
      EVIDENCE_DIRECTORY: directory, DEPLOY_URL: `https://${exactHostname}`,
      CERTIFICATION_MODE: "cleanup", GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: executorRevision, EXPECTED_REVISION: executorRevision, EXERCISE_REVISION: exactRevision,
      CLOUDFLARE_ACCOUNT_ID: "synthetic-account",
      CLOUDFLARE_DEPLOY_API_TOKEN: "synthetic-deploy-token",
      CLOUDFLARE_WEB_ANALYTICS_API_TOKEN: "synthetic-analytics-token",
    };
    const execute = (source) => spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
      cwd: repositoryRoot, encoding: "utf8", env: environment,
    });
    try {
      const context = execute(program("Prepare private measurement context"));
      assert.equal(context.status, 0, context.stderr);
      const evidence = measuredEvidence("cleanup");
      evidence.siteIdentity.site.siteTokenSha256 = createHash("sha256").update("synthetic-public-site-token").digest("hex");
      if (["unknown-site", "incomplete-unknown-list"].includes(scenario)) Object.assign(evidence.siteIdentity, { identityKnown: false, site: null });
      if (scenario === "unknown-worker") Object.assign(evidence.workerIdentity, { identityKnown: false, worker: null });
      await writeFile(join(directory, "site-identity.json"), JSON.stringify(evidence.siteIdentity), { mode: 0o600 });
      await writeFile(join(directory, "worker-identity.json"), JSON.stringify(evidence.workerIdentity), { mode: 0o600 });
      const provider = `
        import { writeFileSync as recordCalls } from "node:fs";
        const scenario = ${JSON.stringify(scenario)};
        const mutations = [];
        process.on("exit", () => recordCalls(process.env.EVIDENCE_DIRECTORY + "/mutations.json", JSON.stringify(mutations)));
        let disabled = false;
        const json = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
        globalThis.fetch = async (url, options = {}) => {
          if (!(options.signal instanceof AbortSignal)) throw new Error("Missing request deadline");
          const path = new URL(url).pathname;
          if (options.method && options.method !== "GET") {
            mutations.push({ path, method: options.method, body: options.body && JSON.parse(options.body) });
            if (options.method !== "POST" || !path.endsWith("/subdomain")) throw new Error("Unexpected mutation");
            if (scenario === "write-failure") return { ok: false, status: 403 };
            disabled = true;
            return json({ enabled: false, previews_enabled: false });
          }
          if (path.includes("/rum/site_info")) {
            const site = { host: ${JSON.stringify(exactHostname)}, site_tag: ["replacement-site", "incomplete-known-list"].includes(scenario) || (disabled && scenario === "post-change-site") ? "replacement-site-tag" : ${JSON.stringify(exactSiteTag)}, site_token: "synthetic-public-site-token", auto_install: false };
            if (path.endsWith("/list")) {
              const incomplete = scenario.startsWith("incomplete-");
              const result = scenario === "absent" || incomplete ? [] : [site];
              return { ok: true, json: async () => ({ success: true, result, result_info: { page: 1, total_pages: incomplete ? 2 : 1, total_count: incomplete ? 1 : result.length } }) };
            }
            return scenario === "absent" ? { ok: false, status: 404 } : json(site);
          }
          if (path.endsWith("/deployments")) return json([{
            id: scenario === "replacement-worker" || (disabled && scenario === "post-change-worker") ? ${JSON.stringify(exactVersionId)} : ${JSON.stringify(exactDeploymentId)}, created_on: "2026-09-19T00:00:00Z",
            versions: [{ version_id: ${JSON.stringify(exactVersionId)}, percentage: 100 }],
          }]);
          if (path.endsWith("/subdomain")) {
            if (scenario === "read-failure") return { ok: false, status: 503 };
            return json({ enabled: !disabled || scenario === "still-enabled", previews_enabled: !disabled || scenario === "preview-enabled" });
          }
          if (path.endsWith("/workers/scripts/integration-test-deploy")) return { ok: scenario !== "absent", status: scenario === "absent" ? 404 : 200 };
          throw new Error("Unexpected provider request");
        };
      `;
      const result = execute(provider + program("Retain and disable task resources"));
      const mutations = JSON.parse(await readFile(join(directory, "mutations.json"), "utf8"));
      assert.equal(mutations.some(({ method }) => method === "DELETE"), false, scenario);
      if (["retained", "absent"].includes(scenario)) {
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(mutations, scenario === "absent" ? [] : [{ path: "/client/v4/accounts/synthetic-account/workers/scripts/integration-test-deploy/subdomain", method: "POST", body: { enabled: false, previews_enabled: false } }]);
        await rm(join(directory, "mutations.json"));
        const { stdout } = await execFileAsync(process.execPath, [receiptBuilderPath, "--input-directory", directory]);
        const receipt = JSON.parse(stdout);
        assert.equal(receipt.headSha, executorRevision);
        assert.equal(receipt.exerciseRevision, exactRevision);
        assert.equal(receipt.resourceDisposition, "cloudflare-retained-or-absent-workers-dev-disabled");
        assert.deepEqual(receipt.outcomes, []);
      } else {
        assert.notEqual(result.status, 0, scenario);
        await assert.rejects(readFile(join(directory, "cleanup.json")), { code: "ENOENT" });
        if (scenario.startsWith("replacement-") || scenario.startsWith("unknown-") || scenario.startsWith("incomplete-")) assert.deepEqual(mutations, [], scenario);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("cleanup planning converges every partial prefix and refuses replacement identity", async () => {
  const { planAnalyticsCertificationCleanup } =
    await import(`${receiptBuilderPath}?cleanup-plan=${Date.now()}`);
  const context = {
    headSha: exactRevision,
    environment: "integration-test-deploy",
    hostname: exactHostname,
    worker: "integration-test-deploy",
  };
  const siteIdentity = {
    headSha: exactRevision,
    environment: "integration-test-deploy",
    hostname: exactHostname,
    identityKnown: true,
    site: {
      siteTag: exactSiteTag,
      siteTokenSha256: exactSiteTokenDigest,
      autoInstall: false,
    },
  };
  const workerIdentity = {
    headSha: exactRevision,
    environment: "integration-test-deploy",
    hostname: exactHostname,
    identityKnown: true,
    worker: {
      name: "integration-test-deploy",
      deploymentId: exactDeploymentId,
      versionId: exactVersionId,
    },
  };
  const currentSite = {
    hostname: exactHostname,
    siteTag: exactSiteTag,
    siteTokenSha256: exactSiteTokenDigest,
    autoInstall: false,
  };
  const currentWorker = {
    name: "integration-test-deploy",
    deploymentId: exactDeploymentId,
    versionId: exactVersionId,
  };

  for (const [sitePresent, workerPresent] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ]) {
    assert.deepEqual(
      planAnalyticsCertificationCleanup({
        context,
        siteIdentity,
        workerIdentity,
        currentSite: sitePresent ? currentSite : null,
        currentWorker: workerPresent ? currentWorker : null,
      }),
      {
        disableWorker: workerPresent,
        siteInitialState: sitePresent ? "present" : "absent",
        workerInitialState: workerPresent ? "present" : "absent",
      },
      `site ${sitePresent ? "present" : "absent"}, Worker ${workerPresent ? "present" : "absent"}`,
    );
  }

  for (const [name, currentSiteOverride, currentWorkerOverride] of [
    [
      "replacement site",
      { ...currentSite, siteTag: "replacement-site-tag" },
      currentWorker,
    ],
    [
      "replacement Worker deployment",
      currentSite,
      { ...currentWorker, deploymentId: "99999999-8888-4777-8666-555555555555" },
    ],
  ]) {
    assert.throws(
      () =>
        planAnalyticsCertificationCleanup({
          context,
          siteIdentity,
          workerIdentity,
          currentSite: currentSiteOverride,
          currentWorker: currentWorkerOverride,
        }),
      { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" },
      name,
    );
  }

  assert.throws(
    () =>
      planAnalyticsCertificationCleanup({
        context,
        siteIdentity: { ...siteIdentity, identityKnown: false, site: null },
        workerIdentity,
        currentSite,
        currentWorker,
      }),
    { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" },
    "a present provider resource with unknowable identity requires operator review",
  );
  assert.deepEqual(
    planAnalyticsCertificationCleanup({
      context,
      siteIdentity: { ...siteIdentity, identityKnown: false, site: null },
      workerIdentity: {
        ...workerIdentity,
        identityKnown: false,
        worker: null,
      },
      currentSite: null,
      currentWorker: null,
    }),
    {
      disableWorker: false,
      siteInitialState: "absent",
      workerInitialState: "absent",
    },
  );
});

test("the redacted receipt is derived only from reconciled private measurements", async () => {
  const { createAnalyticsCertificationProviderReceiptForTesting } =
    await import(`${receiptBuilderPath}?measurements=${Date.now()}`);

  assert.throws(
    () =>
      createAnalyticsCertificationProviderReceiptForTesting({
        schemaVersion: "1.0.0",
        mode: "exercise",
        polling: { attempts: 1, elapsedMilliseconds: 0 },
        outcomes: ["deployed-application"],
      }),
    { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" },
    "legacy aggregate claims are not measurements",
  );

  const exerciseReceipt =
    createAnalyticsCertificationProviderReceiptForTesting(measuredEvidence());
  assert.deepEqual(exerciseReceipt, {
    schemaVersion: "3.0.0",
    ok: true,
    mode: "exercise",
    subject: measuredEvidence().context.subject,
    repository: "Egeria-Systems/egeria-scaffold",
    headRef: "refs/heads/main",
    headSha: exactRevision,
    exerciseRevision: exactRevision,
    environment: "integration-test-deploy",
    worker: "integration-test-deploy",
    outcomes: ["deployed-application"],
    providerRecordsClaimed: false,
    providerConfirmation: "pending-human-evidence",
    resourceDisposition: "retained-for-human-provider-confirmation",
    measurements: {
      readinessAttempts: 4,
      readinessElapsedMilliseconds: 45_321,
      externalRequestEnvelopes: 6,
      deployedConsentCases: 5,
      persistedDenialProviderRequests: 0,
      partialGrantProviderRequests: 2,
      providerCookiesAfterWithdrawal: 0,
      sourceBoundaryUnexpectedExternalRequests: 0,
      reusedFromRevision: null,
    },
    checks: [
      "approved-main-revision",
      "exact-subject",
      "app-whole-worker-integration",
      "app-effect-build-inspection",
      "dedicated-worker-identity",
      "manual-web-analytics-readback",
      "bounded-readiness",
      "bounded-synthetic-provider-collections",
      "persisted-denial-reload",
      "purpose-specific-partial-grant",
      "accessible-provider-cookie-cleanup",
      "configured-provider-source-boundary",
      "deployed-consent-journeys",
    ],
  });

  const reused = measuredEvidence();
  reused.siteReadback.createdByRun = false;
  reused.siteReadback.reusedFromRevision = "b".repeat(40);
  assert.equal(createAnalyticsCertificationProviderReceiptForTesting(reused).measurements.reusedFromRevision, "b".repeat(40));
  for (const mutate of [
    (value) => { value.siteReadback.reusedFromRevision = null; },
    (value) => { value.siteReadback.reusedFromRevision = exactRevision; },
    (value) => { value.siteReadback.createdByRun = true; },
  ]) {
    const invalid = structuredClone(reused);
    mutate(invalid);
    assert.throws(() => createAnalyticsCertificationProviderReceiptForTesting(invalid), { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" });
  }

  const cleanupReceipt =
    createAnalyticsCertificationProviderReceiptForTesting(
      measuredEvidence("cleanup"),
    );
  assert.deepEqual(cleanupReceipt.outcomes, []);
  assert.equal(
    cleanupReceipt.resourceDisposition,
    "cloudflare-retained-or-absent-workers-dev-disabled",
  );
  assert.deepEqual(cleanupReceipt.measurements, {
    siteInitialState: "present",
    workerInitialState: "absent",
  });
  assert.doesNotMatch(
    JSON.stringify(cleanupReceipt),
    /cleanup-recovery|compatibility|provider-confirmed|https?:|site-tag|11111111/iu,
  );

  for (const [sitePresent, workerPresent] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ]) {
    const evidence = structuredClone(measuredEvidence("cleanup"));
    evidence.cleanup.site = {
      initialState: sitePresent ? "present" : "absent",
      identityDisposition: sitePresent ? "matched" : "not-present",
      disposition: sitePresent ? "retained" : "absent",
      verified: true,
    };
    evidence.cleanup.workerResource = {
      initialState: workerPresent ? "present" : "absent",
      identityDisposition: workerPresent ? "matched" : "not-present",
      disposition: workerPresent ? "retained" : "absent",
      verified: true,
      workersDevEnabled: workerPresent ? false : null,
      previewsEnabled: workerPresent ? false : null,
    };
    const receipt =
      createAnalyticsCertificationProviderReceiptForTesting(evidence);
    assert.deepEqual(receipt.outcomes, []);
    assert.deepEqual(receipt.measurements, {
      siteInitialState: sitePresent ? "present" : "absent",
      workerInitialState: workerPresent ? "present" : "absent",
    });
  }

  const failures = [
    ["wrong repository", (value) => { value.context.source.repository = "other/repository"; }],
    ["unapproved revision", (value) => { value.context.source.expectedRevision = "f".repeat(40); }],
    ["wrong ref", (value) => { value.context.source.ref = "refs/heads/other"; }],
    ["wrong checked out SHA", (value) => { value.context.source.checkedOutRevision = "f".repeat(40); }],
    ["wrong event", (value) => { value.context.event.name = "pull_request"; }],
    ["legacy context", (value) => { value.context.schemaVersion = "1.0.0"; }],
    ["prior subject", (value) => { value.context.subject.behaviorContractDigest = "sha256:ca2e69a35e935eab011f0543fdf140e644a0dec490650298bdfba730e2e9d378"; }],
    ["missing app build", (value) => { value.appBuild = null; }],
    ["site build", (value) => { value.appBuild.profile = "site"; }],
    ["historical app recipe", (value) => { value.appBuild.recipeVersion = "0.2.0"; }],
    ["prior security app recipe", (value) => { value.appBuild.recipeVersion = "0.2.1"; }],
    ["prior app recipe", (value) => { value.appBuild.recipeVersion = "0.2.2"; }],
    ["prior descriptor version", (value) => { value.context.subject.version = "0.1.0"; }],
    ["prior consent schema", (value) => { value.browserJourney.persistedDenialReload.consentRecordSchemaVersion = 2; }],
    ["different build revision", (value) => { value.appBuild.headSha = "f".repeat(40); }],
    ["skipped Worker integration", (value) => { value.appBuild.workerIntegration = { executed: [], skipped: ["app-analytics"] }; }],
    ["wrong Effect version", (value) => { value.appBuild.appBuildEvidence[0].effect.version = "0.0.0"; }],
    ["missing client inspection", (value) => { value.appBuild.appBuildEvidence[0].client.inspectedEffectMarkers = []; }],
    ["production target", (value) => { value.context.resources.production = true; }],
    ["wrong Worker", (value) => { value.context.resources.worker = "production"; }],
    ["hardcoded top-level polling", (value) => { value.polling = { attempts: 1, elapsedMilliseconds: 0 }; }],
    ["missing readiness measurement", (value) => { value.readiness = null; }],
    ["malformed elapsed time", (value) => { value.readiness.elapsedMilliseconds = "45321"; }],
    ["zero attempts", (value) => { value.readiness.attempts = 0; }],
    ["elapsed beyond aggregate bound", (value) => { value.readiness.elapsedMilliseconds = 300_001; }],
    ["wrong Worker-derived hostname", (value) => { value.context.resources.hostname = "other-worker.example-account.workers.dev"; }],
    ["deployment replacement", (value) => { value.deploymentReadback.deploymentId = "99999999-8888-4777-8666-555555555555"; }],
    ["script-only analytics", (value) => { value.browserJourney.providers.googleAnalytics4.collectionRequests = 0; }],
    ["unexpected external origin", (value) => { value.browserJourney.unexpectedExternalRequests = 1; }],
    ["request envelope exceeded", (value) => { value.browserJourney.totalExternalRequests = 65; }],
    ["withdrawal capture reset", (value) => { value.browserJourney.withdrawalReload.captureStartedBeforeAction = false; }],
    ["missing persisted denial", (value) => { value.browserJourney.persistedDenialReload.consentRecordPersisted = false; }],
    ["partial grant crosses purpose boundary", (value) => { value.browserJourney.partialGrant.providers.googleAnalytics4.scriptRequests = 1; }],
    ["provider cookie retained after withdrawal", (value) => { value.browserJourney.withdrawalReload.providerCookiesAfterWithdrawal = 1; }],
    ["false browser count", (value) => { value.browserJourney.fullGrant.providerRequests = 5; }],
  ];
  for (const [name, mutate] of failures) {
    const evidence = structuredClone(measuredEvidence());
    mutate(evidence);
    assert.throws(
      () => createAnalyticsCertificationProviderReceiptForTesting(evidence),
      { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" },
      name,
    );
  }

  for (const [name, mutate] of [
    ["cleanup outcome overclaim", (value) => { value.outcomes = ["cleanup-recovery"]; }],
    ["false compatibility recovery", (value) => { value.cleanup.compatibilityBaselineRecovered = true; }],
    ["missing retained identity proof", (value) => { value.cleanup.site.verified = false; }],
    ["deleted reusable site", (value) => { value.cleanup.site.disposition = "absent"; }],
    ["legacy deletion receipt", (value) => { value.cleanup.schemaVersion = "1.0.0"; }],
    ["Worker still exposed", (value) => { value.cleanup.workerResource.workersDevEnabled = true; }],
    ["preview still exposed", (value) => { value.cleanup.workerResource.previewsEnabled = true; }],
  ]) {
    const evidence = structuredClone(measuredEvidence("cleanup"));
    mutate(evidence);
    assert.throws(
      () => createAnalyticsCertificationProviderReceiptForTesting(evidence),
      { code: "ANALYTICS_PROVIDER_EVIDENCE_INVALID" },
      name,
    );
  }
});

test("the executable builder parses exact owner-only measurement files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "analytics-measurements-"));
  const evidence = measuredEvidence();
  const files = {
    "context.json": evidence.context,
    "app-build.json": evidence.appBuild,
    "site-identity.json": evidence.siteIdentity,
    "worker-identity.json": evidence.workerIdentity,
    "site-readback.json": evidence.siteReadback,
    "deployment-readback.json": evidence.deploymentReadback,
    "readiness.json": evidence.readiness,
    "browser-journey.json": evidence.browserJourney,
  };
  try {
    await Promise.all(
      Object.entries(files).map(([name, value]) =>
        writeFile(join(directory, name), JSON.stringify(value), {
          encoding: "utf8",
          mode: 0o600,
        }),
      ),
    );
    const accepted = await execFileAsync(process.execPath, [
      receiptBuilderPath,
      "--input-directory",
      directory,
    ]);
    assert.equal(accepted.stderr, "");
    assert.equal(JSON.parse(accepted.stdout).measurements.readinessAttempts, 4);

    const assertPrivateFailure = async () =>
      assert.rejects(
        execFileAsync(process.execPath, [
          receiptBuilderPath,
          "--input-directory",
          directory,
        ]),
        (error) => {
          assert.equal(error.code, 1);
          assert.equal(error.stdout, "");
          assert.equal(
            error.stderr,
            '{"ok":false,"code":"ANALYTICS_PROVIDER_EVIDENCE_INVALID"}\n',
          );
          return true;
        },
      );

    await chmod(join(directory, "readiness.json"), 0o644);
    await assertPrivateFailure();
    await chmod(join(directory, "readiness.json"), 0o600);
    await rm(join(directory, "readiness.json"));
    await assertPrivateFailure();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
