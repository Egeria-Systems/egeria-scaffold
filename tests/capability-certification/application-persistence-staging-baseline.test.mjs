import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const owner = new URL("../../scripts/application-persistence-staging-baseline.mjs", import.meta.url);
const workflow = new URL("../../.github/workflows/application-persistence-baseline.yml", import.meta.url);
const { parse } = createRequire(new URL("../../packages/builder-core/package.json", import.meta.url))("yaml");
const hash = value => createHash("sha256").update(value).digest("hex");
const workerName = "stateful-d1-validation-staging";
const accountId = "a".repeat(32);
const workerId = "b".repeat(32);
const versionId = "00000000-0000-4000-8000-000000000001";
const deploymentId = "00000000-0000-4000-8000-000000000002";
const revision = "c".repeat(40);
const runId = "12345";
const origin = "https://stateful-d1-validation-staging.isolated-test.workers.dev";
const token = "synthetic-workers-token";
const githubToken = "ghs_123_test-header.test-payload.test-signature";
const opaqueGitHubToken = "synthetic-actions-token";
const moduleBytes = Buffer.from("export default { fetch() { return new Response(null, { status: 404 }); } };\n");
const moduleSha256 = "5258a0191e02e59aa3ddc118490ae01b3d6533e4ddeb1ce94ddbfd5ace235443";
const date = "2026-08-04";
const authoritySha256 = hash(JSON.stringify([1, revision, workerName, accountId, workerName, origin, date, moduleSha256]));
const input = { accountId, origin, revision, runId, token, githubToken, authoritySha256 };
const api = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
const inventory = "/workers/workers";
const immutable = inventory + "/" + workerId;
const script = "/workers/scripts/" + workerName;
const scriptVersionPath = script + "/versions/" + versionId;
const listPage = "?page=1&per_page=100";
const github = "https://api.github.com/repos/Egeria-Systems/egeria-scaffold/actions/workflows/application-persistence-baseline.yml/runs" +
  "?event=workflow_dispatch&head_sha=" + revision + "&per_page=2";
const versionTag = "d1-baseline-" + authoritySha256;
const workerReference = { dispatch_namespace_outbounds: [], domains: [], durable_objects: [], queues: [], workers: [] };
const closedFlags = { enabled: false, previews_enabled: false };
const versionModule = { name: "worker.mjs", content_type: "application/javascript+module", content_base64: moduleBytes.toString("base64") };
const createdOn = "2026-12-08T03:05:00.000Z";
const omittedErrors = Symbol("omitted errors member");
const body = (result, info, errors = []) => Response.json({
  success: true, ...(errors === omittedErrors ? {} : { errors }), result, ...(info === undefined ? {} : { result_info: info }),
});
const pagination = count => ({ page: 1, per_page: 100, count, total_count: count, total_pages: count === 0 ? 0 : 1 });
const emptyDomainResultInfo = { page: 1, count: 0, per_page: 0, total_count: 0 };
const metadata = deployed => ({
  id: workerId, name: workerName, logpush: false, tail_consumers: [], subdomain: { ...closedFlags, url: origin },
  deployed_on: deployed ? createdOn : null, references: workerReference,
});
const version = {
  id: versionId, main_module: "worker.mjs", compatibility_date: date,
  annotations: { "workers/tag": versionTag }, modules: [versionModule], bindings: [], env: {},
};
const deployment = { id: deploymentId, created_on: createdOn, strategy: "percentage",
  versions: [{ version_id: versionId, percentage: 100 }] };

test("the baseline workflow isolates the two Worker credentials in complementary protected jobs", async () => {
  const parsed = parse(await readFile(workflow, "utf8"));
  assert.deepEqual(Object.keys(parsed.on), ["workflow_dispatch"]);
  const inputs = parsed.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ["expected_revision", "authority_sha256", "retained_authority_sha256",
    "retained_worker_sha256", "retained_version_sha256"]);
  assert(Object.entries(inputs).every(([name, value]) => value.type === "string" &&
    value.required === !name.startsWith("retained_")));
  assert.deepEqual(parsed.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(parsed.concurrency, { group: workerName, "cancel-in-progress": false, queue: "max" });
  const retainedInputs = Object.keys(inputs).filter(name => name.startsWith("retained_"));
  const retainedCondition = retainedInputs.map(name => "inputs." + name).join(" || ");
  const commonCondition = "github.repository == 'Egeria-Systems/egeria-scaffold' && " +
    "github.ref == 'refs/heads/main' && github.run_attempt == '1'";
  const command = "node scripts/application-persistence-staging-baseline.mjs bootstrap";
  const secretReferences = value => [...JSON.stringify(value).matchAll(/\$\{\{([^{}]*\bsecrets\b[^{}]*)\}\}/gu)]
    .map(match => match[1].trim());
  const jobContracts = [
    ["bootstrap", "D1_WORKER_TOKEN", "!(" + retainedCondition + ")"],
    ["readback", "D1_WORKER_READ_TOKEN", "(" + retainedCondition + ")"],
  ];
  assert.deepEqual(Object.keys(parsed.jobs).sort(), jobContracts.map(([name]) => name));
  assert.equal(secretReferences(parsed).length, 6);
  for (const [name, tokenName, modeCondition] of jobContracts) {
    const job = parsed.jobs[name];
    assert.deepEqual(job.environment, { name: workerName });
    assert.equal(job.if.replace(/\s+/gu, " "), "$" + "{{ " + commonCondition + " && " + modeCondition + " }}");
    assert.deepEqual(job.env, { EXPECTED_REVISION: "$" + "{{ inputs.expected_revision }}" });
    const admission = job.steps.findIndex(step => step.run === "node scripts/verify-approved-revision.mjs");
    const effect = job.steps.findIndex(step => step.run === command);
    assert(admission >= 0 && effect > admission);
    const { env } = job.steps[effect];
    assert.deepEqual(Object.keys(env).sort(), [
      "D1_BASELINE_AUTHORITY_SHA256", "D1_RETAINED_AUTHORITY_SHA256", "D1_RETAINED_VERSION_SHA256",
      "D1_RETAINED_WORKER_SHA256", "D1_STAGING_ACCOUNT_ID", "D1_STAGING_ORIGIN", "D1_WORKER_TOKEN", "GITHUB_TOKEN",
    ]);
    assert.equal(env.D1_WORKER_TOKEN, "$" + "{{ secrets." + tokenName + " }}");
    assert.equal(env.GITHUB_TOKEN, "$" + "{{ github.token }}");
    assert.deepEqual(job.steps.filter(step => step.env?.GITHUB_TOKEN).map(step => step.run), [command]);
    assert.deepEqual(secretReferences(job).sort(), [
      "secrets.D1_STAGING_ACCOUNT_ID", "secrets.D1_STAGING_ORIGIN", "secrets." + tokenName,
    ]);
    const artifact = job.steps.find(step => step.uses?.startsWith("actions/upload-artifact@"));
    assert.equal(artifact.if, "always()");
    assert.match(artifact.with.path, /d1-staging-baseline\/receipts\/\*\.json$/u);
  }
});

function simulatedProvider(options = {}) {
  const trace = [];
  const posts = [];
  const receipts = [];
  let mainChecks = 0;
  let deploymentReads = 0;
  let metadataCreated = options.parked === true;
  let activated = options.parked === true;
  const metadataBody = (result, info) => body(result, info, options.metadataErrors);
  const metadataPagination = count => {
    const info = pagination(count);
    if (options.omitMetadataTotalPages) delete info.total_pages;
    return info;
  };
  const adapters = {
    async verifyMain() {
      mainChecks++;
      trace.push("exact-main");
      if (options.staleAt === mainChecks) throw Error("main advanced");
    },
    async record(name, evidence) {
      trace.push(name);
      receipts.push({ name, evidence });
    },
    async request(url, request) {
      const { method, headers, redirect, signal } = request;
      assert(signal instanceof AbortSignal);
      if (url === github) {
        trace.push("public-run-metadata");
        assert.equal(method, "GET");
        assert.equal(headers?.Authorization, "Bearer " + (options.githubToken ?? githubToken));
        assert.equal(redirect, "error");
        if (options.dispatchResponse) return options.dispatchResponse();
        const run = { id: Number(runId), run_attempt: 1, head_sha: revision, head_branch: "main",
          event: "workflow_dispatch", path: ".github/workflows/application-persistence-baseline.yml" };
        return Response.json({ total_count: options.duplicate ? 2 : 1, workflow_runs: [run] });
      }
      if (url === origin + "/" || url === origin + "/api/health") {
        const publicPath = url.slice(origin.length);
        trace.push("anonymous:" + publicPath);
        assert.equal(headers?.Authorization, undefined);
        assert.equal(redirect, "manual");
        return new Response(null, { status: options.publicStatuses?.[publicPath] ?? options.publicStatus ?? 404 });
      }
      assert(url.startsWith(api + "/workers/"));
      assert.equal(headers.Authorization, "Bearer " + token);
      assert.equal(redirect, "error");
      const path = url.slice(api.length);
      trace.push(method + " " + path);
      if (method === "POST") {
        posts.push({ path, payload: JSON.parse(request.body) });
        if (options.loseResponse === posts.length) throw Error("unconfirmed response " + token);
        if (path === inventory) {
          metadataCreated = true;
          return metadataBody({ ...metadata(false), ...(options.createEvidence ?? {}) });
        }
        assert(metadataCreated);
        assert.equal(path, immutable + "/versions?deploy=true");
        activated = true;
        return metadataBody({ id: options.publishedVersionId ?? versionId });
      }
      assert.equal(method, "GET");
      if (path === "/workers/subdomain") return body({ subdomain: options.accountSubdomain ?? "isolated-test" }, undefined, options.accountErrors);
      if (path === inventory + listPage) {
        const workers = options.inventory ?? ((options.collision || options.parked) ? [{ id: workerId, name: workerName }] : []);
        const pageInfo = options.inventoryPageInfo ??
          (options.partialInventory ? { ...pagination(0), total_pages: 2 } : metadataPagination(workers.length));
        return metadataBody(workers, pageInfo);
      }
      if (path === immutable + "/versions" + listPage) {
        const existing = options.existingVersion ? [{ id: versionId }] : [];
        const pageInfo = options.omitVersionPageInfo ? undefined : options.versionPageInfo ?? metadataPagination(existing.length);
        return metadataBody(existing, pageInfo);
      }
      if (path === immutable) {
        assert(metadataCreated);
        return metadataBody({ ...metadata(activated), ...(activated ? options.activeMetadata : options.preActivateMetadata) });
      }
      if (path === immutable + "/versions/" + versionId + "?include=modules") {
        if (options.versionResponse) return options.versionResponse();
        return metadataBody({ ...version, ...(options.versionEvidence ?? {}) });
      }
      if (path === scriptVersionPath) {
        if (options.scriptVersionResponse) return options.scriptVersionResponse();
        assert.notEqual(options.scriptVersionEvidence, undefined);
        return body(options.scriptVersionEvidence);
      }
      if (path === script + "/deployments" + listPage) {
        const evidence = options.deploymentReadEvidence?.[deploymentReads++] ?? options.deploymentEvidence;
        const deployments = options.deploymentHistory ?? [{ ...deployment, ...(evidence ?? {}) }];
        return body({ deployments }, options.deploymentPageInfo ?? pagination(deployments.length), options.legacyDeploymentErrors);
      }
      if (path === script + "/subdomain") {
        if (options.routeResponse) return options.routeResponse();
        return body({ ...closedFlags, ...(options.routeEvidence ?? {}) });
      }
      if (path === script + "/secrets") return body(options.secrets ?? [], options.secretInfo);
      if (path === script + "/schedules") return body({ schedules: options.schedules ?? [] }, options.scheduleInfo);
      if (path === "/workers/domains?service=" + workerName) {
        if (options.domainResponse) return options.domainResponse();
        return body(options.domains ?? [], options.domainInfo);
      }
      assert.fail(path);
    },
  };
  return { adapters, trace, posts, receipts };
}

test("creates closed metadata then activates and verifies the exact inert version at 100 percent", async () => {
  const { bootstrapD1Baseline } = await import(owner);
  const { adapters, trace, posts, receipts } = simulatedProvider({ githubToken: opaqueGitHubToken });
  const result = await bootstrapD1Baseline({ ...input, githubToken: opaqueGitHubToken }, adapters);
  assert.equal(hash(moduleBytes), moduleSha256);
  assert.deepEqual(posts, [
    { path: inventory, payload: { name: workerName, subdomain: closedFlags } },
    { path: immutable + "/versions?deploy=true", payload: {
      annotations: { "workers/tag": versionTag }, main_module: "worker.mjs", compatibility_date: date,
      modules: [versionModule], bindings: [], cache_options: { enabled: false },
    } },
  ]);
  assert.deepEqual(trace.slice(0, 12), [
    "public-run-metadata", "metadata-intent", "exact-main", "GET /workers/subdomain", "GET " + inventory + listPage,
    "POST " + inventory, "metadata-created", "version-intent", "exact-main",
    "GET " + immutable + "/versions" + listPage, "GET " + immutable, "POST " + immutable + "/versions?deploy=true",
  ]);
  const uploaded = (await import("data:application/javascript;base64," + posts[1].payload.modules[0].content_base64)).default;
  assert.deepEqual(Object.keys(uploaded), ["fetch"]);
  const unresolved = await uploaded.fetch(new Request(origin + "/anything"));
  assert.equal(unresolved.status, 404);
  assert.equal(await unresolved.text(), "");
  assert.equal(trace.at(-2), "GET " + script + "/deployments" + listPage);
  assert.equal(receipts.at(-1).name, "baseline-ready");
  assert.equal(result.workerFingerprint, hash(workerId));
  assert.equal(result.versionFingerprint, hash(versionId));
  assert.equal(result.deploymentFingerprint, hash(deploymentId));
  assert.equal(result.bindingCount, 0);
  assert.equal(result.workersDevEnabled, false);
  assert.equal(result.previewsEnabled, false);
  assert.equal(result.independentIngressCheckRequired, true);
  for (const privateValue of [token, opaqueGitHubToken, accountId, workerId, versionId, deploymentId, origin, versionTag]) {
    assert(!JSON.stringify(receipts).includes(privateValue));
    assert(!JSON.stringify(result).includes(privateValue));
  }
});

test("refuses stale authority, duplicate dispatch or unproved absence before creating metadata", async context => {
  const { bootstrapD1Baseline } = await import(owner);
  for (const [name, overrides, config, reason] of [
    ["changed authority", { authoritySha256: "d".repeat(64) }, {}, /AUTHORITY_INVALID/u],
    ["wrong origin", { origin: origin + "/wrong" }, {}, /AUTHORITY_INVALID/u],
    ["duplicate dispatch", {}, { duplicate: true }, /DISPATCH_UNCONFIRMED/u],
    ["wrong account host", {}, { accountSubdomain: "unrelated" }, /WORKER_ABSENCE_UNCONFIRMED/u],
    ["stale main", {}, { staleAt: 1 }, /main advanced/u],
    ["same-name collision", {}, { collision: true }, /WORKER_ABSENCE_UNCONFIRMED/u],
    ["truncated inventory", {}, { partialInventory: true }, /WORKER_ABSENCE_UNCONFIRMED/u],
  ]) {
    await context.test(name, async () => {
      const { adapters, posts, receipts } = simulatedProvider(config);
      await assert.rejects(bootstrapD1Baseline({ ...input, ...overrides }, adapters), reason);
      assert.deepEqual(posts, []);
      if (["wrong account host", "stale main", "same-name collision", "truncated inventory"].includes(name)) {
        assert.deepEqual(receipts.map(value => value.name), ["metadata-intent", "metadata-refused"]);
        assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
      }
    });
  }
});

test("leaves confirmed metadata untouched if pre-activation authority or exact empty state drifts", async context => {
  const { bootstrapD1Baseline } = await import(owner);
  for (const [name, options, reason] of [
    ["stale main", { staleAt: 2 }, /main advanced/u],
    ["other metadata identity", { preActivateMetadata: { id: "d".repeat(32) } }, /WORKER_METADATA_UNCONFIRMED/u],
    ["an existing uploaded version", { existingVersion: true }, /WORKER_METADATA_UNCONFIRMED/u],
    ["a deployment appeared", { preActivateMetadata: { deployed_on: createdOn } }, /WORKER_METADATA_UNCONFIRMED/u],
    ["the preview switch changed", { preActivateMetadata: { subdomain: { enabled: false, previews_enabled: true } } }, /WORKER_METADATA_UNCONFIRMED/u],
  ]) {
    await context.test(name, async () => {
      const { adapters, posts, receipts } = simulatedProvider(options);
      await assert.rejects(bootstrapD1Baseline(input, adapters), reason);
      assert.deepEqual(posts.map(post => post.path), [inventory]);
      assert.deepEqual(receipts.map(value => value.name), ["metadata-intent", "metadata-created", "version-intent", "version-refused"]);
      assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
    });
  }
});

test("keeps a lost response unresolved and never retries either write", async () => {
  const { bootstrapD1Baseline } = await import(owner);
  for (const stage of [1, 2]) {
    const { adapters, posts, receipts } = simulatedProvider({ loseResponse: stage });
    await assert.rejects(bootstrapD1Baseline(input, adapters), error =>
      (stage === 1 ? /METADATA_CREATE_UNCONFIRMED/u : /VERSION_CREATE_UNCONFIRMED/u).test(error.message) &&
      !error.message.includes(token));
    assert.equal(posts.length, stage);
    const expected = stage === 1 ? ["metadata-intent"] : ["metadata-intent", "metadata-created", "version-intent"];
    assert.deepEqual(receipts.map(value => value.name), expected);
  }
});

test("limits the Worker metadata response compatibility to complete verified operations", async context => {
  const { bootstrapD1Baseline } = await import(owner);
  const observedMetadataShape = {
    metadataErrors: null,
    omitMetadataTotalPages: true,
    inventory: [{ id: "e".repeat(32), name: "synthetic-existing-worker" }],
  };
  await context.test("combined metadata envelope and complete pagination", async () => {
    const { adapters, posts, receipts } = simulatedProvider(observedMetadataShape);
    const result = await bootstrapD1Baseline(input, adapters);
    assert.equal(result.workerFingerprint, hash(workerId));
    assert.equal(result.versionFingerprint, hash(versionId));
    assert.deepEqual(posts.map(post => post.path), [inventory, immutable + "/versions?deploy=true"]);
    assert.equal(receipts.at(-1).name, "baseline-ready");
  });
  await context.test("non-null non-array errors refuse inventory before writes", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ ...observedMetadataShape, metadataErrors: {} });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_ABSENCE_UNCONFIRMED" });
    assert.deepEqual(posts, []);
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("an unexpected inventory pagination member refuses metadata creation", async () => {
    const { adapters, posts, receipts } = simulatedProvider({
      ...observedMetadataShape, inventoryPageInfo: { page: 1, count: 1, total_count: 1, per_page: 100, cursor: "synthetic" },
    });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_ABSENCE_UNCONFIRMED" });
    assert.deepEqual(posts, []);
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("legacy account subdomain response still rejects null errors", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ ...observedMetadataShape, accountErrors: null });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_ABSENCE_UNCONFIRMED" });
    assert.deepEqual(posts, []);
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("an incomplete page still refuses activation", async () => {
    const { adapters, posts, receipts } = simulatedProvider({
      ...observedMetadataShape, versionPageInfo: { page: 1, count: 0, total_count: 0 },
    });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_METADATA_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory]);
    assert.equal(receipts.at(-1).name, "version-refused");
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("literal null errors require explicit pagination at the version read", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ ...observedMetadataShape, omitVersionPageInfo: true });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_METADATA_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory]);
    assert.equal(receipts.at(-1).name, "version-refused");
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("an otherwise complete empty versions page with unknown pagination refuses activation", async () => {
    const { adapters, posts, receipts } = simulatedProvider({
      ...observedMetadataShape, versionPageInfo: { page: 1, count: 0, total_count: 0, per_page: 100, cursor: "synthetic" },
    });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_METADATA_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory]);
    assert.equal(receipts.at(-1).name, "version-refused");
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("legacy empty versions can still omit pagination", async () => {
    for (const metadataErrors of [[], omittedErrors]) {
      const { adapters, posts, receipts } = simulatedProvider({ omitVersionPageInfo: true, metadataErrors });
      await bootstrapD1Baseline(input, adapters);
      assert.deepEqual(posts.map(post => post.path), [inventory, immutable + "/versions?deploy=true"]);
      assert.equal(receipts.at(-1).name, "baseline-ready");
    }
  });
  await context.test("legacy deployment response still rejects null errors", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ ...observedMetadataShape, legacyDeploymentErrors: null });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_DEPLOYMENT_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory, immutable + "/versions?deploy=true"]);
    assert.equal(receipts.at(-1).name, "version-created");
  });
});

test("refuses JSON arrays as immutable provider identities before dependent work", async context => {
  const { bootstrapD1Baseline } = await import(owner);
  await context.test("inventory fails before metadata creation", async () => {
    const { adapters, posts, receipts } = simulatedProvider({
      inventory: [
        { id: [workerId], name: "synthetic-other-a" },
        { id: [workerId], name: "synthetic-other-b" },
      ],
    });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_WORKER_ABSENCE_UNCONFIRMED" });
    assert.deepEqual(posts, []);
    assert.deepEqual(receipts.map(receipt => receipt.name), ["metadata-intent", "metadata-refused"]);
    assert.equal(receipts.at(-1).evidence.providerWriteAttempted, false);
  });
  await context.test("create reply retains only unresolved metadata intent", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ createEvidence: { id: [workerId] } });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_METADATA_CREATE_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory]);
    assert.deepEqual(receipts.map(receipt => receipt.name), ["metadata-intent"]);
  });
  await context.test("version reply retains only unresolved version intent", async () => {
    const { adapters, posts, receipts } = simulatedProvider({ publishedVersionId: [versionId] });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_VERSION_CREATE_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory, immutable + "/versions?deploy=true"]);
    assert.deepEqual(receipts.map(receipt => receipt.name), ["metadata-intent", "metadata-created", "version-intent"]);
  });
  await context.test("deployment reply fails before ingress reads", async () => {
    const { adapters, trace, posts, receipts } = simulatedProvider({ deploymentEvidence: { id: [deploymentId] } });
    await assert.rejects(bootstrapD1Baseline(input, adapters), { code: "D1_BASELINE_DEPLOYMENT_UNCONFIRMED" });
    assert.deepEqual(posts.map(post => post.path), [inventory, immutable + "/versions?deploy=true"]);
    const deploymentRead = "GET " + script + "/deployments" + listPage;
    assert.equal(trace.indexOf(deploymentRead), trace.length - 1);
    assert.deepEqual(receipts.map(receipt => receipt.name), [
      "metadata-intent", "metadata-created", "version-intent", "version-created",
    ]);
  });
});

test("emits no ready receipt for unsafe or ambiguous create, deployment, module or ingress evidence", async context => {
  const { bootstrapD1Baseline } = await import(owner);
  for (const [name, options, writes] of [
    ["enabled URL in create output", { createEvidence: { subdomain: { enabled: true, previews_enabled: false } } }, 1],
    ["predeployed create output", { createEvidence: { deployed_on: createdOn } }, 1],
    ["URL controls after activation", { routeEvidence: { enabled: true } }, 2],
    ["only an empty env mirror", { versionEvidence: { bindings: undefined } }, 2],
    ["new binding", { versionEvidence: { bindings: [{ name: "APP_DB", type: "d1" }] } }, 2],
    ["extra or wrong module bytes", { versionEvidence: { modules: [{ ...versionModule, content_base64: "Zm9yZWlnbg==" }] } }, 2],
    ["split traffic", { deploymentEvidence: { versions: [{ version_id: versionId, percentage: 50 }] } }, 2],
    ["active references", { activeMetadata: { references: { ...workerReference, workers: [{ id: "d".repeat(32), name: "other-worker" }] } } }, 2],
    ["active schedule", { schedules: [{ cron: "* * * * *" }] }, 2],
    ["incomplete secrets", { secretInfo: { ...pagination(0), total_count: 1, total_pages: 2 } }, 2],
    ["incomplete schedules", { scheduleInfo: { ...pagination(0), total_count: 1, total_pages: 2 } }, 2],
    ["inconsistent domain count", { domainInfo: { ...pagination(0), count: 1 } }, 2],
    ["public redirect", { publicStatus: 302 }, 2],
  ]) {
    await context.test(name, async () => {
      const { adapters, posts, receipts } = simulatedProvider(options);
      await assert.rejects(bootstrapD1Baseline(input, adapters), /D1_BASELINE_/u);
      assert.equal(posts.length, writes);
      assert(!receipts.some(receipt => receipt.name === "baseline-ready" || receipt.name.endsWith("-refused")));
    });
  }
});

test("the actual command rejects a GitHub rerun before credentials or provider access", () => {
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(owner), "bootstrap"], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_RUN_ATTEMPT: "2",
      GITHUB_REF: "refs/heads/main", GITHUB_SHA: revision, EXPECTED_REVISION: revision, GITHUB_RUN_ID: runId },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }), error => error.status === 1 && error.stderr.includes("D1_BASELINE_EXECUTION_INVALID"));
});


test("the workflow command records intent and performs credential-free fresh-main admission before touching Cloudflare", async () => {
  const { mkdtemp, mkdir, rm, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");
  const scratch = await mkdtemp(join(tmpdir(), "d1-baseline-workflow-"));
  try {
    const dir = join(scratch, "bin");
    await mkdir(dir);
    const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const gitProbe = join(scratch, "git-probe");
    const providerProbe = join(scratch, "provider-probe");
    const git = [
      "#!/bin/sh",
      'test "$*" = "ls-remote --exit-code origin refs/heads/main" || exit 2',
      'test -z "$D1_WORKER_TOKEN" || exit 3',
      'test -z "$GITHUB_TOKEN" || exit 4',
      "printf 'checked\\n' > " + shellQuote(gitProbe),
      "printf '%s\\trefs/heads/main\\n' '" + "d".repeat(40) + "'",
      "",
    ].join("\n");
    await writeFile(join(dir, "git"), git, { mode: 0o700 });
    const hook = join(scratch, "request-stub.mjs");
    const run = { id: Number(runId), run_attempt: 1, head_sha: revision, head_branch: "main",
      event: "workflow_dispatch", path: ".github/workflows/application-persistence-baseline.yml" };
    await writeFile(hook, [
      'import { writeFileSync } from "node:fs";',
      'globalThis.fetch = async (url, request) => {',
      "  if (url === " + JSON.stringify(github) + ' && request.method === "GET" && request.headers?.Authorization === ' +
        JSON.stringify("Bearer " + githubToken) + ") {",
      "    return Response.json(" + JSON.stringify({ total_count: 1, workflow_runs: [run] }) + ");",
      "  }",
      "  writeFileSync(" + JSON.stringify(providerProbe) + ', "unexpected network request");',
      '  throw Error("network disabled in test");',
      "};",
    ].join("\n"));
    const parsed = parse(await readFile(workflow, "utf8"));
    const step = parsed.jobs.bootstrap.steps.find(candidate => candidate.env?.D1_WORKER_TOKEN);
    const runWorkflow = (runner, readback = {}) => execFileSync("/bin/bash", ["-ec", step.run], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: {
        PATH: [dir, dirname(process.execPath), process.env.PATH].join(":"),
        NODE_OPTIONS: "--import=" + pathToFileURL(hook).href, RUNNER_TEMP: runner,
        GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_RUN_ATTEMPT: "1",
        GITHUB_REF: "refs/heads/main", GITHUB_SHA: revision, EXPECTED_REVISION: revision, GITHUB_RUN_ID: runId,
        D1_BASELINE_AUTHORITY_SHA256: authoritySha256, D1_STAGING_ACCOUNT_ID: accountId,
        D1_STAGING_ORIGIN: origin, D1_WORKER_TOKEN: token, GITHUB_TOKEN: githubToken, ...readback,
      },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    assert.throws(() => runWorkflow(scratch),
      error => error.status === 1 && error.stderr.includes("D1_BASELINE_MAIN_REVISION_INVALID"));
    assert.equal(await readFile(gitProbe, "utf8"), "checked\n");
    await assert.rejects(readFile(providerProbe), { code: "ENOENT" });
    const receipts = join(scratch, "d1-staging-baseline", "receipts");
    const intent = JSON.parse(await readFile(join(receipts, "metadata-intent.json"), "utf8"));
    const refused = JSON.parse(await readFile(join(receipts, "metadata-refused.json"), "utf8"));
    assert.equal(intent.authoritySha256, authoritySha256);
    assert.equal(refused.providerWriteAttempted, false);

    const retainedEnvironment = {
      D1_RETAINED_AUTHORITY_SHA256: retained.retainedAuthority,
      D1_RETAINED_WORKER_SHA256: retained.retainedWorker,
      D1_RETAINED_VERSION_SHA256: retained.retainedVersion,
    };
    for (const [name, value] of Object.entries(retainedEnvironment)) {
      const runner = join(scratch, "partial-" + name);
      await mkdir(runner);
      assert.throws(() => runWorkflow(runner, { [name]: value }), error =>
        error.status === 1 && error.stdout === "" && error.stderr.includes("D1_BASELINE_PUBLISHED_AUTHORITY_INVALID"));
      await assert.rejects(readFile(join(runner, "d1-staging-baseline", "receipts", "metadata-intent.json")), { code: "ENOENT" });
    }

    const completeRunner = join(scratch, "complete-readback");
    await mkdir(completeRunner);
    assert.throws(() => runWorkflow(completeRunner, {
      ...retainedEnvironment, D1_BASELINE_AUTHORITY_SHA256: readbackInput().authoritySha256,
    }), error => error.status === 1 && error.stderr.includes("D1_BASELINE_MAIN_REVISION_INVALID"));
    await assert.rejects(readFile(join(completeRunner, "d1-staging-baseline", "receipts", "metadata-intent.json")), {
      code: "ENOENT",
    });
    await assert.rejects(readFile(providerProbe), { code: "ENOENT" });

    const omittedRunner = join(scratch, "omitted-readback");
    await mkdir(omittedRunner);
    assert.throws(() => runWorkflow(omittedRunner, { D1_BASELINE_AUTHORITY_SHA256: readbackInput().authoritySha256 }),
      error => error.status === 1 && error.stdout === "" && error.stderr.includes("D1_BASELINE_AUTHORITY_INVALID"));
    await assert.rejects(readFile(join(omittedRunner, "d1-staging-baseline", "receipts", "metadata-intent.json")), {
      code: "ENOENT",
    });
    await assert.rejects(readFile(providerProbe), { code: "ENOENT" });
  } finally {
    await rm(scratch, { recursive: true });
  }
});


const retainedAuthority = "d".repeat(64);
const retained = {
  retainedAuthority, retainedWorker: hash(workerId), retainedVersion: hash(versionId),
};
const retainedTag = { annotations: { "workers/tag": "d1-baseline-" + retainedAuthority } };

function readbackInput(overrides = {}) {
  const evidence = { ...retained, ...overrides };
  const authority = hash(JSON.stringify([2, "published-baseline-readback", revision, workerName,
    accountId, workerName, origin, date, moduleSha256,
    evidence.retainedAuthority, evidence.retainedWorker, evidence.retainedVersion]));
  return { ...input, ...evidence, authoritySha256: authority };
}

test("both D1 modes retain bounded GitHub refusal evidence before Cloudflare access", async context => {
  const { bootstrapD1Baseline, inspectPublishedD1Baseline } = await import(owner);
  const concealed = "private-run-response";
  const cases = [
    ["missing job token", undefined, { outcome: "credential-invalid" }],
    ["transport failure", () => { throw Error(concealed); }, { outcome: "transport-unconfirmed" }],
    ["HTTP 403", () => Response.json({ message: concealed }, { status: 403 }),
      { outcome: "response-refused", status: 403, linkPresent: false }],
    ["link present", () => Response.json({}, { headers: { Link: "<https://example.invalid/private>" } }),
      { outcome: "response-refused", status: 200, linkPresent: true }],
    ["mismatched inventory", () => Response.json({ total_count: 1, workflow_runs: [{ path: concealed }] }),
      { outcome: "inventory-refused", status: 200, linkPresent: false, totalCount: 1, returnedCount: 1 }],
  ];
  for (const [mode, invoke, invocationInput] of [
    ["bootstrap", bootstrapD1Baseline, input],
    ["readback", inspectPublishedD1Baseline, readbackInput()],
  ]) {
    for (const [name, dispatchResponse, expected] of cases) {
      await context.test(mode + " " + name, async () => {
        const { adapters, trace, posts, receipts } = simulatedProvider({ dispatchResponse });
        const runInput = dispatchResponse ? invocationInput : { ...invocationInput, githubToken: undefined };
        await assert.rejects(invoke(runInput, adapters), { code: "D1_BASELINE_DISPATCH_UNCONFIRMED" });
        assert.deepEqual(trace, dispatchResponse ? ["public-run-metadata", "dispatch-readback"] : ["dispatch-readback"]);
        assert.deepEqual(posts, []);
        assert.deepEqual(receipts, [{ name: "dispatch-readback", evidence: expected }]);
      });
    }
  }
});

test("published D1 readback verifies the previously authorized tag and exact inert Worker without writes", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const { adapters, trace, posts, receipts } = simulatedProvider({
    parked: true, metadataErrors: null, versionEvidence: retainedTag,
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, true);
  assert.equal(result.independentIngressCheckRequired, true);
  assert.equal(result.versionReadback.moduleBytes, "expected");
  assert.equal(result.versionReadback.tag, "expected");
  assert.deepEqual(posts, []);
  assert.equal(trace.at(-1), "published-baseline-readback");
  assert.equal(receipts.at(-1).evidence.versionFingerprint, hash(versionId));
  assert.equal(receipts.at(-1).evidence.deploymentFingerprint, hash(deploymentId));
  assert(!JSON.stringify(result).includes(token));
  assert(!JSON.stringify(result).includes(githubToken));
});

test("published readback verifies the active inert version with older deployments in its complete history", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const older = { ...deployment, id: "00000000-0000-4000-8000-000000000003",
    created_on: new Date(Date.parse(createdOn) - 60_000).toISOString(),
    versions: [{ version_id: "00000000-0000-4000-8000-000000000004", percentage: 100 }] };
  const baseline = { parked: true, versionEvidence: retainedTag, deploymentHistory: [deployment, older] };
  const accepted = simulatedProvider(baseline);
  const result = await inspectPublishedD1Baseline(readbackInput(), accepted.adapters);
  assert.equal(result.controlPlaneVerified, true);
  assert.equal(result.deploymentFingerprint, hash(deploymentId));
  assert.deepEqual(accepted.posts, []);

  for (const malformed of [
    { deploymentHistory: [older, deployment] },
    { deploymentHistory: [deployment, { ...older, id: deploymentId }] },
    { deploymentHistory: [deployment, { ...older, created_on: createdOn }] },
    { deploymentPageInfo: { ...pagination(2), total_count: 3, total_pages: 2 } },
  ]) {
    const refused = simulatedProvider({ ...baseline, ...malformed });
    await assert.rejects(inspectPublishedD1Baseline(readbackInput(), refused.adapters),
      { code: "D1_BASELINE_PUBLISHED_IDENTITY_UNCONFIRMED" });
    assert.deepEqual(refused.posts, []);
  }
});

test("the protected D1 readback command fails a refused baseline and retains the sanitized receipt", async (context) => {
  const { mkdtemp, mkdir, readdir, rm, writeFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const scratch = await mkdtemp(join(tmpdir(), "d1-readback-result-"));
  context.after(() => rm(scratch, { recursive: true }));
  await writeFile(join(scratch, "git"), [
    "#!/bin/sh",
    'test "$*" = "ls-remote --exit-code origin refs/heads/main" || exit 2',
    'test -z "$D1_WORKER_TOKEN" || exit 3',
    'test -z "$GITHUB_TOKEN" || exit 4',
    "printf '%s\\trefs/heads/main\\n' '" + revision + "'",
    "",
  ].join("\n"), { mode: 0o700 });
  const { inspectPublishedD1Baseline } = await import(owner);
  const job = parse(await readFile(workflow, "utf8")).jobs.readback;
  const step = job.steps.find(candidate => candidate.env?.D1_WORKER_TOKEN);
  const authority = readbackInput();

  for (const [name, isClosed] of [["refused", false], ["verified", true]]) {
    await context.test(name, async () => {
      const runner = join(scratch, name);
      await mkdir(runner);
      const { adapters } = simulatedProvider({ parked: true, versionEvidence: retainedTag, routeEvidence: { enabled: !isClosed } });
      const replies = [];
      await inspectPublishedD1Baseline(authority, {
        ...adapters,
        async request(url, request) {
          assert.equal(request.method, "GET");
          const response = await adapters.request(url, request);
          const authorization = url === github ? "Bearer " + githubToken :
            url.startsWith(api + "/") ? "Bearer " + token : undefined;
          replies.push({ url, authorization, status: response.status, headers: [...response.headers], body: await response.clone().text() });
          return response;
        },
      });
      const hook = "data:text/javascript," + encodeURIComponent([
        "const replies = " + JSON.stringify(replies) + ";",
        "globalThis.fetch = async (url, request) => {",
        "  const next = replies.shift();",
        '  if (request.method !== "GET" || next?.url !== url || next.authorization !== request.headers?.Authorization) {',
        '    throw new Error("unexpected request");',
        '  }',
        "  return new Response(next.body || null, { status: next.status, headers: next.headers });",
        "};",
        'process.once("exit", () => { if (replies.length) process.exitCode = 98; });',
      ].join("\n"));
      const child = spawnSync("/bin/bash", ["-ec", step.run], {
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
        env: {
          PATH: [scratch, dirname(process.execPath), process.env.PATH].join(":"),
          NODE_OPTIONS: "--import=" + hook, RUNNER_TEMP: runner,
          GITHUB_REPOSITORY: "Egeria-Systems/egeria-scaffold", GITHUB_RUN_ATTEMPT: "1",
          GITHUB_REF: "refs/heads/main", GITHUB_SHA: revision, EXPECTED_REVISION: revision, GITHUB_RUN_ID: runId,
          D1_BASELINE_AUTHORITY_SHA256: authority.authoritySha256, D1_STAGING_ACCOUNT_ID: accountId,
          D1_STAGING_ORIGIN: origin, D1_WORKER_TOKEN: token, GITHUB_TOKEN: githubToken,
          D1_RETAINED_AUTHORITY_SHA256: authority.retainedAuthority, D1_RETAINED_WORKER_SHA256: authority.retainedWorker,
          D1_RETAINED_VERSION_SHA256: authority.retainedVersion,
        },
        encoding: "utf8", timeout: 5000,
      });
      assert.ifError(child.error);
      const receipts = join(runner, "d1-staging-baseline", "receipts");
      assert.deepEqual(await readdir(receipts), ["published-baseline-readback.json"]);
      const receipt = JSON.parse(await readFile(join(receipts, "published-baseline-readback.json"), "utf8"));
      assert.equal(receipt.controlPlaneVerified, isClosed);
      assert.equal(receipt.independentIngressCheckRequired, true);
      assert(!JSON.stringify(receipt).includes(token));
      assert.equal(child.status, isClosed ? 0 : 1, child.stdout || child.stderr);
      if (isClosed) {
        assert.equal(JSON.parse(child.stdout).independentIngressCheckRequired, true);
      } else {
        assert.equal(child.stdout, "");
        assert.equal(JSON.parse(child.stderr).code, "D1_BASELINE_PUBLISHED_READBACK_UNCONFIRMED");
        assert.equal(receipt.failure, "D1_BASELINE_INGRESS_UNCONFIRMED");
        assert.equal(receipt.ingressReadback.subdomain.matches, false);
        assert.equal(receipt.ingressReadback.subdomain.enabled, true);
        assert.equal(receipt.ingressReadback.customDomains.matches, true);
      }
    });
  }
});

test("missing published authority or a stale retained identity stops before immutable version reads", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const incomplete = simulatedProvider({ parked: true });
  await assert.rejects(inspectPublishedD1Baseline({ ...input, retainedWorker: hash(workerId) }, incomplete.adapters), {
    code: "D1_BASELINE_PUBLISHED_AUTHORITY_INVALID",
  });
  assert.deepEqual(incomplete.trace, []);

  for (const drift of [{ retainedWorker: "e".repeat(64) }, { retainedVersion: "e".repeat(64) }]) {
    const { adapters, trace, posts } = simulatedProvider({ parked: true });
    await assert.rejects(inspectPublishedD1Baseline(readbackInput(drift), adapters), {
      code: "D1_BASELINE_PUBLISHED_IDENTITY_UNCONFIRMED",
    });
    assert.deepEqual(posts, []);
    assert(!trace.some(call => call.includes("?include=modules")));
  }
});

test("a refused immutable-version envelope emits safe categories without baseline readiness", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const data = "private response body witness " + token;
  const { adapters, posts, receipts } = simulatedProvider({
    parked: true, versionResponse: () => Response.json({ errors: [{ message: data }] }, { status: 403 }),
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.deepEqual(result.versionReadback, { outcome: "response-refused", status: 403 });
  assert.equal(result.failure, "D1_BASELINE_VERSION_UNCONFIRMED");
  assert.deepEqual(posts, []);
  assert.equal(receipts.at(-1).name, "published-baseline-readback");
  assert(!JSON.stringify(receipts).includes(data));
});

test("D1 version readback distinguishes exact bytes from unrelated extra module metadata", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const data = "private extra module field";
  const { adapters, posts } = simulatedProvider({ parked: true, versionEvidence: {
    ...retainedTag, modules: [{ ...versionModule, [data]: data }],
  } });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.equal(result.versionReadback.moduleBytes, "expected");
  assert.equal(result.versionReadback.moduleRecord, "different");
  assert.equal(result.versionReadback.moduleExtraFieldCount, 1);
  assert(!JSON.stringify(result).includes(data));
  assert.deepEqual(posts, []);
});

test("a readback can neither use bootstrap authority nor supply authority for a bootstrap write", async () => {
  const { inspectPublishedD1Baseline, bootstrapD1Baseline } = await import(owner);
  const bootstrap = simulatedProvider();
  await assert.rejects(bootstrapD1Baseline(readbackInput(), bootstrap.adapters), {
    code: "D1_BASELINE_AUTHORITY_INVALID",
  });
  assert.deepEqual(bootstrap.trace, []);
  assert.deepEqual(bootstrap.posts, []);

  const readback = simulatedProvider({ parked: true });
  await assert.rejects(inspectPublishedD1Baseline({ ...input, ...retained }, readback.adapters), {
    code: "D1_BASELINE_AUTHORITY_INVALID",
  });
  assert.deepEqual(readback.trace, []);
});

test("published readback requires an actual scalar account subdomain", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const { adapters, trace, posts } = simulatedProvider({ parked: true, accountSubdomain: ["isolated-test"] });
  await assert.rejects(inspectPublishedD1Baseline(readbackInput(), adapters), {
    code: "D1_BASELINE_PUBLISHED_IDENTITY_UNCONFIRMED",
  });
  assert(!trace.some(call => call.includes(inventory + "?")));
  assert.deepEqual(posts, []);
});

test("published D1 readback accepts nullable custom-domain errors with a verified empty inventory", async (context) => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const pages = [
    ["without pagination", undefined],
    ["with complete empty pagination", pagination(0)],
    ["with no declared page size", { page: 1, count: 0, total_pages: 0 }],
    ["with a zero page size and an explicit zero total", emptyDomainResultInfo],
  ];
  for (const [name, info] of pages) {
    await context.test(name, async () => {
      const { adapters, trace, posts } = simulatedProvider({
        parked: true, versionEvidence: retainedTag, domainResponse: () => body([], info, null),
      });
      const result = await inspectPublishedD1Baseline(readbackInput(), {
        ...adapters,
        request(url, options) {
          assert.equal(options.method, "GET");
          return adapters.request(url, options);
        },
      });
      assert.equal(result.controlPlaneVerified, true);
      assert.equal(result.ingressReadback.customDomains.errors, "null");
      assert.equal(result.ingressReadback.customDomains.count, 0);
      assert.equal(result.ingressReadback.customDomains.matches, true);
      assert.equal(trace.filter(call => call === "GET /workers/domains?service=" + workerName).length, 1);
      assert.equal(trace.filter(call => call === "GET " + script + "/deployments" + listPage).length, 3);
      assert.deepEqual(result.ingressReadback.anonymous, {
        root: { outcome: "received", status: 404, matches: true },
        health: { outcome: "received", status: 404, matches: true },
      });
      assert.deepEqual(posts, []);
    });
  }
});

test("published D1 readback refuses unverified custom-domain inventories", async (context) => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const cases = [
    ["missing result", () => body(undefined, undefined, null)],
    ["null result", () => body(null, undefined, null)],
    ["nonempty inventory", () => body([{ hostname: "example.invalid" }], emptyDomainResultInfo, null)],
    ["additional page", () => body([], { ...pagination(0), total_pages: 2 }, null)],
    ["non-numeric page size", () => body([], { ...pagination(0), per_page: "100" }, null)],
    ["zero page size with declared total pages", () => body([], { ...pagination(0), per_page: 0 }, null)],
    ["zero page size with a missing total", () => body([], { page: 1, count: 0, per_page: 0 }, null)],
    ["zero page size with a nonzero total", () => body([], { ...emptyDomainResultInfo, total_count: 1 }, null)],
    ["zero page size with an extra pagination field", () => body([], { ...emptyDomainResultInfo, cursor: "next" }, null)],
    ["continuation link", () => Response.json({ success: true, errors: null, result: [], result_info: emptyDomainResultInfo }, {
      headers: { Link: '<https://example.invalid/domains?page=2>; rel="next"' },
    })],
    ["unsuccessful envelope", () => Response.json({ success: false, errors: null, result: [] })],
    ["explicit errors", () => body([], undefined, [{ code: 1000 }])],
  ];
  for (const [name, domainResponse] of cases) {
    await context.test(name, async () => {
      const { adapters, posts } = simulatedProvider({ parked: true, versionEvidence: retainedTag, domainResponse });
      const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
      assert.equal(result.controlPlaneVerified, false);
      assert.equal(result.failure, "D1_BASELINE_INGRESS_UNCONFIRMED");
      assert.deepEqual(result.ingressReadback.anonymous, { root: { outcome: "not-read" }, health: { outcome: "not-read" } });
      assert.deepEqual(posts, []);
    });
  }
});

test("published readback cannot verify closure on contradictory custom-domain totals", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const { adapters, posts } = simulatedProvider({
    parked: true, versionEvidence: retainedTag, domainInfo: { ...pagination(0), total_count: 1 },
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.equal(result.independentIngressCheckRequired, true);
  assert.equal(result.failure, "D1_BASELINE_INGRESS_UNCONFIRMED");
  assert.deepEqual(posts, []);
});

test("published D1 ingress evidence identifies refused and malformed controls without capturing provider values", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const hidden = "private-example-worker-or-domain-value";
  const { adapters, posts } = simulatedProvider({
    parked: true, versionEvidence: retainedTag,
    routeResponse: () => Response.json({ errors: [{ message: hidden }] }, { status: 403 }),
    secrets: [{ name: hidden, text: hidden }],
    schedules: [], scheduleInfo: { ...pagination(0), total_pages: 2 },
    domainInfo: { page: 1, count: 0, total_count: 0, per_page: 20, [hidden]: hidden },
  });
  let savedReceipt;
  await inspectPublishedD1Baseline(readbackInput(), {
    ...adapters,
    async request(url, options) {
      if (url === api + script + "/schedules") await new Promise(resolve => setImmediate(resolve));
      return adapters.request(url, options);
    },
    async record(name, evidence) {
      assert.equal(name, "published-baseline-readback");
      savedReceipt = structuredClone(evidence);
      await adapters.record(name, evidence);
    },
  });
  assert.equal(savedReceipt.controlPlaneVerified, false);
  const readback = savedReceipt.ingressReadback;
  assert.deepEqual(readback.subdomain, { outcome: "response-refused", status: 403 });
  assert.equal(readback.secrets.matches, false);
  assert.equal(readback.secrets.count, 1);
  assert.equal(readback.schedules.count, 0);
  assert.equal(readback.schedules.matches, false);
  assert.equal(readback.schedules.pagination.total_pages, 2);
  assert.equal(readback.customDomains.matches, false);
  assert.equal(readback.customDomains.count, 0);
  assert.equal(readback.customDomains.pagination.total_pages, "absent");
  assert.equal(readback.customDomains.pagination.extraFieldCount, 1);
  assert.deepEqual(readback.anonymous, { root: { outcome: "not-read" }, health: { outcome: "not-read" } });
  assert.equal(JSON.stringify(savedReceipt).includes(hidden), false);
  assert.equal(JSON.stringify(savedReceipt).includes(token), false);
  assert.deepEqual(posts, []);
});

test("published D1 ingress records the public denial check separately for root and health", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  for (const [root, health] of [[404, 404], [530, 404], [404, 530]]) {
    const { adapters, posts, trace } = simulatedProvider({
      parked: true, versionEvidence: retainedTag, publicStatuses: { "/": root, "/api/health": health },
    });
    const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
    assert.equal(result.controlPlaneVerified, root === 404 && health === 404);
    for (const control of ["subdomain", "secrets", "schedules", "customDomains"]) {
      assert.equal(result.ingressReadback[control].matches, true);
    }
    assert.deepEqual(result.ingressReadback.anonymous, {
      root: { outcome: "received", status: root, matches: root === 404 },
      health: root === 404 ? { outcome: "received", status: health, matches: health === 404 } : { outcome: "not-read" },
    });
    assert.deepEqual(trace.filter(request => request.startsWith("anonymous:")),
      root === 404 ? ["anonymous:/", "anonymous:/api/health"] : ["anonymous:/"]);
    assert.deepEqual(posts, []);
  }
});

test("published readback accepts a present empty environment mirror for omitted version bindings", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const { adapters, trace, posts } = simulatedProvider({
    parked: true, versionEvidence: { ...retainedTag, bindings: undefined, env: {} },
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, true);
  assert.equal(result.independentIngressCheckRequired, true);
  assert.equal(result.versionReadback.bindingCount, "absent");
  assert.equal(result.versionReadback.environmentShape, "empty");
  assert.equal(result.versionReadback.bindingProof, "version-environment");
  assert(!trace.includes("GET " + scriptVersionPath));
  assert.deepEqual(posts, []);
});

test("published readback requires positive version-bound proof when both binding fields are absent", async (context) => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const otherVersion = "00000000-0000-4000-8000-000000000099";
  const privateField = "private-synthetic-binding";
  for (const [label, scriptVersionEvidence, expected, expectedIdentity, expectedCount] of [
    ["explicit zero", { id: versionId, resources: { bindings: [] } }, true, "expected", 0],
    ["wrong version", { id: otherVersion, resources: { bindings: [] } }, false, "different", 0],
    ["missing list", { id: versionId, resources: {} }, false, "expected", "absent"],
    ["malformed list", { id: versionId, resources: { bindings: {} } }, false, "expected", "invalid"],
    ["nonempty list", { id: versionId, resources: { bindings: [{ name: privateField, type: "plain_text" }] } }, false, "expected", 1],
  ]) {
    await context.test(label, async () => {
      const { adapters, trace, posts } = simulatedProvider({
        parked: true, versionEvidence: { ...retainedTag, bindings: undefined, env: undefined }, scriptVersionEvidence,
      });
      const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
      const lookup = "GET " + scriptVersionPath;
      const immutableCall = "GET " + immutable + "/versions/" + versionId + "?include=modules";
      const active = "GET " + script + "/deployments" + listPage;
      assert.equal(trace.filter(request => request === lookup).length, 1);
      assert.equal(trace.indexOf(lookup), trace.indexOf(immutableCall) + 1);
      assert.equal(result.controlPlaneVerified, expected);
      assert.equal(result.independentIngressCheckRequired, true);
      assert.equal(result.versionReadback.environmentShape, "absent");
      assert.equal(result.versionReadback.scriptVersionBindings.identity, expectedIdentity);
      assert.equal(result.versionReadback.scriptVersionBindings.bindingCount, expectedCount);
      assert(!JSON.stringify(result).includes(privateField));
      assert(!JSON.stringify(result).includes(otherVersion));
      assert.deepEqual(posts, []);
      if (expected) {
        assert.equal(result.versionReadback.bindingProof, "script-version-bindings");
        assert(trace.lastIndexOf(active) > trace.indexOf(lookup));
      } else {
        assert.equal(result.failure, "D1_BASELINE_VERSION_UNCONFIRMED");
        assert(!trace.includes("GET " + script + "/subdomain"));
      }
    });
  }
});

test("a refused Script Version envelope cannot prove zero bindings", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const privateMessage = "synthetic provider detail";
  const { adapters, trace, posts } = simulatedProvider({
    parked: true, versionEvidence: { ...retainedTag, bindings: undefined, env: undefined },
    scriptVersionResponse: () => Response.json({
      success: false, errors: [{ message: privateMessage }], result: { id: versionId, resources: { bindings: [] } },
    }),
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.equal(result.failure, "D1_BASELINE_VERSION_UNCONFIRMED");
  assert.deepEqual(result.versionReadback.scriptVersionBindings, {
    outcome: "envelope-refused", status: 200, success: false, errors: "nonempty",
  });
  assert(!JSON.stringify(result).includes(privateMessage));
  assert(!trace.includes("GET " + script + "/subdomain"));
  assert.deepEqual(posts, []);
});

test("published readback refuses conflicting or invalid binding records before fallback", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  for (const versionEvidence of [
    { bindings: null, env: {} },
    { bindings: [{}], env: {} },
    { bindings: undefined, env: { synthetic: {} } },
    { bindings: undefined, env: null },
    { bindings: undefined, env: undefined, main_module: "other.mjs" },
  ]) {
    const { adapters, trace, posts } = simulatedProvider({
      parked: true, versionEvidence: { ...retainedTag, ...versionEvidence },
    });
    const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
    assert.equal(result.controlPlaneVerified, false);
    assert.equal(result.failure, "D1_BASELINE_VERSION_UNCONFIRMED");
    assert(!trace.includes("GET " + scriptVersionPath));
    assert.deepEqual(posts, []);
  }
});

test("published readback rejects a bootstrap tag on an otherwise exact parked version", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const { adapters, trace, posts } = simulatedProvider({ parked: true });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.equal(result.versionReadback.tag, "different");
  assert.equal(result.failure, "D1_BASELINE_VERSION_UNCONFIRMED");
  assert(!trace.some(call => call.startsWith("anonymous:")));
  assert.deepEqual(posts, []);
});

test("published readback refuses replacement of the active deployment even with the same retained version", async () => {
  const { inspectPublishedD1Baseline } = await import(owner);
  const replacement = "00000000-0000-4000-8000-000000000003";
  const { adapters, posts } = simulatedProvider({
    parked: true, versionEvidence: retainedTag, deploymentReadEvidence: [{}, { id: replacement }, { id: replacement }],
  });
  const result = await inspectPublishedD1Baseline(readbackInput(), adapters);
  assert.equal(result.controlPlaneVerified, false);
  assert.equal(result.independentIngressCheckRequired, true);
  assert.equal(result.failure, "D1_BASELINE_PUBLISHED_IDENTITY_UNCONFIRMED");
  assert.equal(result.deploymentFingerprint, hash(deploymentId));
  assert.deepEqual(posts, []);
});
