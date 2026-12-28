import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test as registerTest } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runStandingCommand } from "../../scripts/clarity-unattended-staging.mjs";
import {
  admissionArtifact, closureArtifact, noEffectArtifact, sha256, standingDigest, standingEffects, standingEnvironment, standingRepository,
  standingRunTitle, standingSecrets, standingWorker, standingWorkflow, standingWorkflowPath,
} from "../../scripts/lib/clarity-standing-admission.mjs";

const execute = promisify(execFile);
const runner = fileURLToPath(new URL("../../scripts/clarity-unattended-staging.mjs", import.meta.url));
// The controlled browser reuses this synthetic harness without registering the Node suite in its child process.
const test = import.meta.main ? registerTest : () => {};

test("the staging command refuses an untrusted dispatch before contacting a control plane", async () => {
  await assert.rejects(execute(process.execPath, [runner, "verify-environment"], {
    env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/heads/main" }, timeout: 2_000,
  }), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stderr.trim(), "CLARITY_STANDING_DISPATCH_INVALID");
    assert.equal(error.stdout, "");
    return true;
  });
});

const epoch = Date.parse("2026-12-27T15:00:00Z");
const stamp = milliseconds => new Date(milliseconds).toISOString();
const revision = "a".repeat(40);
const previousRevision = "b".repeat(40);
const intent = "c".repeat(64);
const account = "c".repeat(32);
const origin = "https://integration-test-deploy.qualified-test.workers.dev";
const project = "example123";
const deployed = "1455d502-f416-4e2d-99ac-055d0b6cc67a";
const oldVersion = "40277f89-483e-48b7-a9a1-d1040f63261b";
const replacement = "43a77425-1600-47c1-8f7d-5f9b8b8c3469";
const newDeployment = "5a09f97b-8528-4a63-ab8e-0914876dd725";
const settings = { tags: ["cf:service=clarity-certification-local", "cf:environment=staging"], observability: { enabled: true } };
const metadataToken = "synthetic-github-metadata-only";
const readToken = "synthetic-worker-read-only";
const writerToken = "synthetic-worker-writer";
const repo = { full_name: standingRepository };
const ruleFixture = [
  { type: "required_signatures", ruleset_id: 50 },
  { type: "pull_request", ruleset_id: 50, parameters: { require_code_owner_review: true, required_approving_review_count: 1 } },
  { type: "required_status_checks", ruleset_id: 50, parameters: {
    strict_required_status_checks_policy: true, required_status_checks: [{ context: "builder-and-packages", integration_id: 15368 }],
  } },
];

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json" },
});
const completed = (name, conclusion = "success", number = 1) => ({ name, conclusion, number, status: "completed" });

const zonePage = { page: 1, per_page: 20, count: 0, total_count: 0, total_pages: 0 };

function hostedJob(run, name, steps, extra = {}) {
  return { id: 1_000 + name.length, name, head_sha: run.head_sha, run_id: run.id, run_attempt: 1,
    status: "completed", conclusion: "success", steps: steps?.map((step, index) => completed(step, "success", index + 1)), ...extra };
}

async function standingFixture(t, { workDirectory, fixtureTime = epoch } = {}) {
  const directory = workDirectory ?? await mkdtemp(join(tmpdir(), "clarity-standing-test-"));
  if (!workDirectory) t.after(() => rm(directory, { recursive: true, force: true }));
  const workflowFile = await readFile(new URL("../../.github/workflows/" + standingWorkflow, import.meta.url));
  const configuration = {
    name: "clarity-certification-local", main: ".open-next/worker.js", compatibility_date: "2026-08-04",
    version_metadata: { binding: "CF_VERSION_METADATA" },
    assets: { directory: ".open-next/assets", binding: "ASSETS" },
    env: { staging: { name: "clarity-certification-staging", workers_dev: false, preview_urls: false,
      vars: { APPLICATION_ENVIRONMENT: "staging" }, version_metadata: { binding: "CF_VERSION_METADATA" },
      assets: { directory: ".open-next/assets", binding: "ASSETS" } } },
  };
  const oldWorker = { name: standingWorker, deploymentId: deployed, versionId: oldVersion };
  const govDigest = "d".repeat(64);
  const evidence = {
    schemaVersion: 1, repository: standingRepository, workflow: standingWorkflow, case: "exercise", ref: "refs/heads/main",
    grantId: "e".repeat(64), ownerSourceSha256: govDigest, ownerId: 3, dispatcherId: 42,
    workflowId: 66, workflowSha256: sha256(workflowFile), qualityRunId: 71, revision, environmentId: 2,
    intentSha256: intent, startsAt: stamp(fixtureTime - 60_000), validUntil: stamp(fixtureTime + 7_200_000), revoked: false,
    target: { worker: standingWorker, accountSha256: sha256(account), manualAccountSha256: sha256("manual-account"),
      originSha256: sha256(origin), manualOriginSha256: sha256("manual-origin"), projectSha256: sha256(project),
      manualProjectSha256: sha256("manual-project"), baselineSha256: standingDigest([deployed, oldVersion]),
      settingsSha256: standingDigest(settings), qualificationSha256: govDigest, zoneInventoryScopeSha256: govDigest },
    protection: { rulesSha256: standingDigest(ruleFixture), administratorEvidenceSha256: govDigest, validUntil: stamp(fixtureTime + 7_200_000) },
    anchor: { through: 0, runId: null, closureSha256: govDigest }, attemptNumber: 1, effects: [...standingEffects],
    credentials: Object.fromEntries(standingSecrets.map(name => [name, {
      scopeSha256: govDigest, updatedAt: stamp(fixtureTime - 60_000), validUntil: stamp(fixtureTime + 7_200_000),
    }])),
    cost: "no-incremental-spend", activeSeconds: 1_200, closureSeconds: 180, effectsQualificationSha256: govDigest,
  };
  const content = () => JSON.stringify(evidence);
  const grantDigest = () => sha256(content());
  const processEnvironment = {
    GITHUB_REPOSITORY: standingRepository, GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "51", GITHUB_RUN_NUMBER: "1", GITHUB_SHA: revision,
    GITHUB_WORKFLOW_REF: standingRepository + "/" + standingWorkflowPath + "@refs/heads/main", GITHUB_WORKFLOW_SHA: revision,
    EXPECTED_REVISION: revision, GRANT_SHA256: grantDigest(), INTENT_SHA256: intent, STANDING_ENVIRONMENT_ID: "2",
    RUNNER_TEMP: directory, GITHUB_WORKSPACE: directory, STANDING_WORKER_ACCOUNT: account, NEXT_PUBLIC_SITE_URL: origin,
    MICROSOFT_CLARITY_PROJECT_ID: project, STANDING_ENVIRONMENT_READ: metadataToken, GITHUB_TOKEN: "synthetic-github-actions-token",
    STANDING_WORKER_READ: readToken, STANDING_WORKER_WRITE: writerToken, GITHUB_OUTPUT: join(directory, "outputs"),
    CERTIFICATION_ROOT: join(directory, "clarity-certification", "project"), GENERATED_REVISION: previousRevision,
  };
  const state = {
    now: fixtureTime, main: revision, signed: true, quality: true, environment: true, routesOpen: false,
    previews: false, runtimeSecrets: [], worker: { ...oldWorker }, tag: undefined, versions: [{ id: oldVersion, number: 1 }],
    journal: [], invalidArtifact: false, uploadUncertain: false, activationStatus: 200, openingStatus: 200, closureStatus: 200,
    prior: [], priorJobs: new Map(), extraCurrent: {}, browserDenied: false, masks: [],
    zones: [], zonePage, internalZones: [], internalZonePage: zonePage,
    domains: [], schedules: [], topologyReads: [], topologyOverrides: {},
    controlReads: [], controlReadOverrides: new Map(), priorArchiveReads: [],
  };
  const current = () => ({
    id: Number(processEnvironment.GITHUB_RUN_ID), run_number: Number(processEnvironment.GITHUB_RUN_NUMBER), repository: repo,
    head_repository: repo, actor: { id: 42 }, triggering_actor: { id: 42 }, head_branch: "main", head_sha: revision,
    workflow_id: 66, path: standingWorkflowPath, run_attempt: 1, event: "workflow_dispatch", status: "in_progress",
    display_title: standingRunTitle(processEnvironment.GRANT_SHA256, intent), ...state.extraCurrent,
  });
  const quality = {
    id: 71, repository: repo, head_repository: repo, head_branch: "main", head_sha: revision, workflow_id: 70,
    path: ".github/workflows/repository-quality.yml", run_attempt: 1, event: "push", status: "completed", conclusion: "success",
  };
  const githubArtifacts = new Map();
  const putArtifact = (name, id = 901, digest = govDigest, extra = {}) => githubArtifacts.set(name, {
    id, name, digest: "sha256:" + digest, expired: false, expires_at: stamp(fixtureTime + 86_400_000),
    workflow_run: { id: current().id, head_sha: revision, head_branch: "main" }, ...extra,
  });
  const files = join(directory, "clarity-staging");
  const web = join(processEnvironment.CERTIFICATION_ROOT, "apps", "web");
  const compiledSteps = ["Install builder dependencies", "Build builder", "Test compiled CLI scope",
    "Upload compiled Clarity qualification proof"];

  function github(path, search, headers) {
    const environmental = "environments/" + standingEnvironment;
    const branchPolicies = environmental + "/deployment-branch-policies";
    if ((path === environmental || path === branchPolicies) && headers.Authorization === "Bearer " + metadataToken) {
      return jsonResponse({}, 403);
    }
    if (path === environmental) {
      return state.environment ? jsonResponse({ name: standingEnvironment, id: 2,
        deployment_branch_policy: { custom_branch_policies: true, protected_branches: false },
        protection_rules: [{ type: "branch_policy" }] }) : jsonResponse({}, 404);
    }
    if (path === branchPolicies) {
      return jsonResponse({ total_count: 1, branch_policies: [{ type: "branch", name: "main" }] });
    }
    if (path === environmental + "/variables/CLARITY_STANDING_GRANT") {
      assert.equal(headers.Authorization, "Bearer " + metadataToken);
      return jsonResponse({ name: "CLARITY_STANDING_GRANT", value: content(), updated_at: stamp(fixtureTime - 60_000) });
    }
    const targets = { CLARITY_STANDING_ACCOUNT_ID: account, CLARITY_STANDING_ORIGIN: origin, CLARITY_STANDING_PROJECT_ID: project };
    if (path.startsWith(environmental + "/variables/")) {
      assert.equal(headers.Authorization, "Bearer " + metadataToken);
      const name = path.slice((environmental + "/variables/").length);
      return jsonResponse({ name, value: targets[name] });
    }
    if (path === environmental + "/secrets") {
      assert.equal(headers.Authorization, "Bearer " + metadataToken);
      const secrets = standingSecrets.map(name => ({
        name, updated_at: name === "CLARITY_STANDING_WORKER_READ" && state.verifierRotated
          ? stamp(fixtureTime) : stamp(fixtureTime - 60_000),
      }));
      return jsonResponse({ total_count: secrets.length, secrets });
    }
    if (path === "rules/branches/main") return jsonResponse(ruleFixture);
    if (path === "git/ref/heads/main") return jsonResponse({ ref: "refs/heads/main", object: { type: "commit", sha: state.main } });
    if (path === "git/commits/" + revision) {
      if ("signedResponse" in state) return jsonResponse(state.signedResponse);
      return jsonResponse(state.signed === null ? null : { sha: revision, verification: { verified: state.signed, reason: "valid" } });
    }
    if (path === "commits/" + revision) {
      state.fullCommitRead = true;
      return jsonResponse(state.signed === null ? null : { sha: revision,
        commit: { verification: { verified: state.signed, reason: "valid" } },
        files: state.qualityPadding ? [{ patch: "p".repeat(250_000) }] : undefined });
    }
    if (path === "contents/" + standingWorkflowPath) {
      return jsonResponse({ type: "file", path: standingWorkflowPath, encoding: "base64",
        size: workflowFile.length, content: workflowFile.toString("base64") });
    }
    if (path === "actions/workflows/" + standingWorkflow) return jsonResponse({ id: 66, path: standingWorkflowPath, state: "active" });
    if (path === "actions/workflows/repository-quality.yml") return jsonResponse({ id: 70, path: quality.path, state: "active" });
    if (path === "actions/runs/71") return jsonResponse(quality);
    if (path === "actions/runs/71/attempts/1/jobs") {
      const names = ["scope", "builder-and-packages", "cli-lifecycle", "generated-projects", "generated-jobs", "generated-fixtures"];
      const steps = ["Test repository constitution", "Test CLI contracts", "Test capability certification contracts", "Check capability admission"];
      const jobs = (state.quality ? names : names.slice(0, -1)).map(name =>
        hostedJob(quality, name, name === "builder-and-packages" ? steps : undefined));
      return jsonResponse({ total_count: jobs.length, jobs, related_metadata: state.qualityPadding });
    }
    if (path === "actions/workflows/" + standingWorkflow + "/runs") {
      const runs = [current(), ...state.prior];
      return jsonResponse({ total_count: runs.length, workflow_runs: runs });
    }
    if (path === "actions/runs/" + current().id) {
      if (state.revokeOnRunRead) evidence.revoked = true;
      return jsonResponse(current());
    }
    if (path === "actions/runs/" + current().id + "/attempts/1/jobs") {
      const jobs = ["Compiled CLI (contracts)", "Compiled CLI (analytics)"].map(name => hostedJob(current(), name, compiledSteps));
      return jsonResponse({ total_count: jobs.length, jobs });
    }
    if (/^actions\/runs\/\d+\/attempts\/1\/jobs$/u.test(path)) {
      const jobs = state.priorJobs.get(Number(path.split("/")[2])) ?? [];
      return jsonResponse({ total_count: jobs.length, jobs });
    }
    if (/^actions\/runs\/\d+\/artifacts$/u.test(path)) {
      const artifact = githubArtifacts.get(search.get("name"));
      const artifacts = artifact && !state.invalidArtifact ? [artifact] : [];
      return jsonResponse({ total_count: artifacts.length, artifacts });
    }
    assert.fail("Unexpected fixture GitHub read " + path);
  }

  function cloud({ pathname: path, search, searchParams }, headers) {
    const workerApi = "/client/v4/accounts/" + account + "/workers";
    let topology;
    if (path === "/client/v4/zones") {
      const parameters = [["account.id", account], ["page", "1"], ["per_page", "20"]];
      if (searchParams.has("type")) {
        assert.deepEqual([...searchParams], [...parameters, ["type", "internal"]]);
        topology = ["internalZones", { result: state.internalZones, result_info: state.internalZonePage }];
      } else {
        assert.deepEqual([...searchParams], parameters);
        topology = ["zones", { result: state.zones, result_info: state.zonePage }];
      }
    } else if (path === workerApi + "/domains") {
      assert.deepEqual([...searchParams], [["service", standingWorker]]);
      topology = ["domains", { result: state.domains }];
    } else if (path === workerApi + "/scripts/" + standingWorker + "/schedules") {
      assert.equal(search, "");
      topology = ["schedules", { result: { schedules: state.schedules } }];
    }
    if (topology) {
      const [name, evidence] = topology;
      assert.equal(headers.Authorization, "Bearer " + readToken);
      state.topologyReads.push(name);
      return state.topologyOverrides[name]?.() ?? jsonResponse({ success: true, ...evidence });
    }
    assert.ok([readToken, writerToken].some(token => headers.Authorization === "Bearer " + token));
    assert.ok(path.startsWith(workerApi + "/"));
    let result;
    if (path.endsWith("/script-settings")) result = settings;
    else if (path.endsWith("/services/" + standingWorker)) {
      result = { default_environment: { script: { tags: settings.tags, last_deployed_from: "wrangler" } } };
    } else if (path.endsWith("/deployments")) {
      result = { deployments: [{ id: state.worker.deploymentId, created_on: stamp(fixtureTime),
        versions: [{ version_id: state.worker.versionId, percentage: 100 }] }] };
    } else if (path.endsWith("/scripts/" + standingWorker + "/subdomain")) {
      result = { enabled: state.routesOpen, previews_enabled: state.previews };
    } else if (path.endsWith("/subdomain")) result = { subdomain: "qualified-test" };
    else if (path.endsWith("/secrets")) result = state.runtimeSecrets;
    else if (path.endsWith("/versions")) result = { items: state.versions };
    else if (path.endsWith("/versions/" + replacement)) {
      result = { id: replacement, annotations: { "workers/tag": state.tag }, bindings: [
        { type: "version_metadata", name: "CF_VERSION_METADATA" },
        { type: "plain_text", name: "APPLICATION_ENVIRONMENT", text: "staging" },
      ] };
    } else assert.fail("Unexpected fixture Cloudflare read " + path);
    return jsonResponse({ success: true, result });
  }

  const fetcher = async (url, options) => {
    const parsed = new URL(url);
    assert.ok(options?.method === undefined || options.method === "GET");
    if (parsed.origin === "https://api.github.com") {
      const reply = github(parsed.pathname.replace("/repos/" + standingRepository + "/", ""), parsed.searchParams, options.headers);
      if (state.recordGitHub) state.recordGitHub[parsed.href] = { status: reply.status, value: await reply.clone().json() };
      return reply;
    }
    if (parsed.origin === "https://api.cloudflare.com") {
      state.controlReads.push(parsed.pathname);
      const override = state.controlReadOverrides.get(parsed.pathname)?.shift();
      return override ? override() : cloud(parsed, options.headers);
    }
    assert.equal(parsed.origin, origin);
    if (!options.headers["CF-Access-Client-Id"]) return jsonResponse({}, state.browserDenied ? 200 : 403);
    return jsonResponse({ status: "ok", build: { releaseId: state.worker.versionId } }, state.routesOpen ? 200 : 403);
  };

  const sendOnce = async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer " + writerToken);
    const body = JSON.parse(options.body);
    if (url.endsWith("/deployments")) {
      state.journal.push(["activate", body]);
      if (state.activationStatus !== 200) return jsonResponse({}, state.activationStatus);
      assert.deepEqual(body, { strategy: "percentage", versions: [{ version_id: replacement, percentage: 100 }] });
      state.worker = { ...oldWorker, versionId: replacement, deploymentId: newDeployment };
      return jsonResponse({ success: true, result: { id: newDeployment, ...body } });
    }
    assert.ok(url.endsWith("/scripts/" + standingWorker + "/subdomain"));
    state.journal.push([body.enabled ? "open" : "close", body]);
    assert.equal(body.previews_enabled, false);
    if (body.enabled && state.openingStatus !== 200) return jsonResponse({}, state.openingStatus);
    if (!body.enabled && state.closureStatus !== 200) return jsonResponse({}, state.closureStatus);
    state.routesOpen = body.enabled;
    if (!body.enabled) state.afterDisable?.();
    return jsonResponse({ success: true });
  };

  const run = async (file, args, options) => {
    if (args.includes("--version")) return { stdout: "4.148.0\n" };
    if (args.includes("check:prepared-artifact")) return { stdout: "" };
    assert.equal(file, "timeout");
    if (args.includes("test:e2e:deployed")) {
      state.browserArgs = args;
      assert.equal(options.env.STANDING_WORKER_WRITE, undefined);
      assert.equal(options.env.STANDING_WORKER_READ, undefined);
      state.now += (Number.parseInt(args[1], 10) + 5) * 1_000;
      throw new Error("simulated process-group deadline");
    }
    assert.ok(args.includes("versions") && args.includes("--x-auto-create=false") && args.includes("--x-provision=false"));
    assert.equal(options.env.CLOUDFLARE_ACCOUNT_ID, account);
    assert.equal(options.env.CLOUDFLARE_API_TOKEN, writerToken);
    assert.ok(!Object.values(options.env).includes(readToken));
    assert.equal(options.env.CLOUDFLARE_API_BASE_URL, "https://api.cloudflare.com/client/v4");
    assert.equal(options.env.GITHUB_TOKEN, undefined);
    assert.equal(options.env.WRANGLER_SEND_METRICS, "false");
    state.nativeLaunch = { file, args, options };
    state.journal.push(["native-upload", args]);
    state.tag = args[args.indexOf("--tag") + 1];
    state.versions = [{ id: replacement, number: 2, annotations: { "workers/tag": state.tag } }, { id: oldVersion, number: 1 }];
    if (state.duplicateVersion) state.versions.unshift({ id: "b7da46cc-bb83-416b-b49c-91f21bd213ac", number: 3 });
    if (state.uploadUncertain) throw new Error("simulated response loss");
    return { stdout: "Worker Version ID: " + replacement + "\n" };
  };

  async function prepareLocal() {
    await mkdir(join(web, ".open-next"), { recursive: true });
    const manifest = Buffer.from('{"prepared":"synthetic"}');
    await writeFile(join(web, "wrangler.jsonc"), JSON.stringify(configuration));
    await writeFile(join(web, ".open-next", "prepared-artifact.json"), manifest);
    await writeFile(join(files, "prepared-candidate.json"), JSON.stringify({
      runId: current().id, scopeSha256: processEnvironment.GRANT_SHA256, builder: { revision },
      generated: { revision: previousRevision }, preparedManifestSha256: sha256(manifest),
      configurationSha256: sha256(JSON.stringify({ target: "staging", origin, enabled: "true", project })),
    }));
    await writeFile(join(files, "preview-journey.json"), JSON.stringify({
      mode: "controlled",
      freshDenial: { preference: "absent", attempts: 0, cookieCount: 0 },
      persistedDenial: { preference: "denied", attempts: 0, cookieCount: 0 },
      grant: { preference: "granted", adStorageDenied: true, tagStatus: 200, collectionStatus: 204, cookies: [
        { name: "_clck", scope: "exact-host", path: "/" }, { name: "_clsk", scope: "account-site", path: "/" },
      ] },
      withdrawal: { preference: "denied", attempts: 0, cookieCount: 0, blockedBeforeReload: 0 },
    }));
  }

  const archiveRows = new Map();
  const archives = { async readArtifact(run, name) {
    const key = run.id + "/" + name;
    state.priorArchiveReads.push(key);
    const row = archiveRows.get(key);
    assert.ok(row, "unplanned prior archive");
    return row;
  } };
  return {
    directory, processEnvironment, evidence, state, files, putArtifact, configuration, web, current, archiveRows,
    command(name, extra = {}) {
      return runStandingCommand(name, { ...processEnvironment, ...extra }, {
        fetcher, sendOnce, run, archives, mask: value => state.masks.push(value),
        clock: () => {
          if (state.uploadJournalDelay && existsSync(join(files, "upload-attempt.json"))) {
            return state.now + state.uploadJournalDelay;
          }
          if (state.admissionJournalDelay && existsSync(join(files, "baseline.json"))) {
            return state.now + state.admissionJournalDelay;
          }
          return state.now;
        },
      });
    },
    envForArtifact(name) {
      const item = githubArtifacts.get(name);
      return { STANDING_ARTIFACT_ID: String(item.id), STANDING_ARTIFACT_SHA256: item.digest.slice(7) };
    },
    rebindGrant() { processEnvironment.GRANT_SHA256 = grantDigest(); },
    async prepare() { await this.command("precheck"); await prepareLocal(); },
  };
}

async function admitted(fixture) {
  await fixture.prepare();
  await fixture.command("admit");
  fixture.putArtifact(admissionArtifact);
  await fixture.command("bind-admission", fixture.envForArtifact(admissionArtifact));
}

async function activate(fixture) {
  await fixture.command("upload");
  fixture.putArtifact("clarity-standing-activation-intent");
  await fixture.command("activate", fixture.envForArtifact("clarity-standing-activation-intent"));
}

async function openRoute(fixture) {
  fixture.putArtifact("clarity-standing-opening-intent");
  await fixture.command("open", fixture.envForArtifact("clarity-standing-opening-intent"));
}

export async function prepareStandingBrowserAuthority(directory) {
  const fixture = await standingFixture(undefined, { workDirectory: directory, fixtureTime: Date.now() });
  await admitted(fixture);
  await activate(fixture);
  await openRoute(fixture);
  fixture.state.recordGitHub = {};
  await fixture.command("check-transport");
  await writeFile(join(directory, "browser-authority.json"), JSON.stringify(fixture.state.recordGitHub));
  await mkdir(join(directory, "scripts"));
  await writeFile(join(directory, "scripts", "clarity-unattended-staging.mjs"),
    "import { replayStandingBrowserAuthority } from " + JSON.stringify(import.meta.url) + ";\n" +
    "await replayStandingBrowserAuthority(" + JSON.stringify(directory) + ");\n");
  return fixture.processEnvironment;
}

export async function replayStandingBrowserAuthority(directory) {
  assert.equal(process.argv[2], "check-transport");
  assert.equal(process.env.STANDING_WORKER_WRITE, undefined);
  assert.equal(process.env.STANDING_WORKER_READ, undefined);
  const replies = JSON.parse(await readFile(join(directory, "browser-authority.json"), "utf8"));
  const revoked = existsSync(join(directory, "revoked"));
  const deadline = await runStandingCommand("check-transport", process.env, {
    async fetcher(url, options) {
      assert.ok(options.method === undefined || options.method === "GET");
      assert.ok(Object.hasOwn(replies, url), "Unplanned browser authority request");
      const { status, value } = replies[url];
      if (revoked && url.endsWith("/variables/CLARITY_STANDING_GRANT")) {
        value.value = JSON.stringify({ ...JSON.parse(value.value), revoked: true });
      }
      return jsonResponse(value, status);
    },
  });
  process.stdout.write(String(deadline) + "\n");
}

async function independentClosureArguments(fixture) {
  const output = Object.fromEntries((await readFile(fixture.processEnvironment.GITHUB_OUTPUT, "utf8").catch(error => {
    assert.equal(error.code, "ENOENT");
    return "";
  })).trim().split("\n").map(line => line.split("=")));
  const independent = join(fixture.directory, "independent");
  await mkdir(independent);
  return { RUNNER_TEMP: independent, STANDING_WORKER_WRITE: undefined,
    STANDING_ADMISSION_SHA256: output.admission_sha256, STANDING_WORKER_SHA256: output.worker_sha256,
    STANDING_TARGET_SHA256: output.target_sha256, STANDING_SETTINGS_SHA256: output.settings_sha256,
    STANDING_VERIFIER_SLOT_SHA256: output.verifier_slot_sha256, STANDING_CLOSURE_UNTIL: output.closure_until,
    STANDING_EXERCISE_RESULT: "success" };
}

test("one admitted attempt records its boundaries and independently verifies the same closed Worker", async t => {
  const fixture = await standingFixture(t);
  await fixture.command("verify-environment");
  await admitted(fixture);
  await activate(fixture);
  const closure = await independentClosureArguments(fixture);
  assert.equal(closure.STANDING_WORKER_SHA256, standingDigest([newDeployment, replacement]));
  await openRoute(fixture);
  await fixture.command("ready", { CF_ACCESS_CLIENT_ID: "synthetic-access-id", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret" });
  assert.equal(await fixture.command("check-transport"), epoch + 1_200_000);
  await fixture.command("close");
  await fixture.command("verify-closure", closure);
  const receipt = JSON.parse(await readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json"), "utf8"));
  const counts = Object.groupBy(fixture.state.topologyReads, inventory => inventory);
  assert.deepEqual(Object.fromEntries(Object.entries(counts).map(([name, reads]) => [name, reads.length])),
    { zones: 6, internalZones: 6, domains: 6, schedules: 6 });
  assert.equal(receipt.workerSha256, standingDigest([newDeployment, replacement]));
  assert.equal(receipt.outcome, "independently-closed");
  assert.equal(receipt.anonymousStatus, 403);
  assert.equal(fixture.state.routesOpen, false);
  assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate", "open", "close"]);
  assert.ok(!JSON.stringify(receipt).includes(origin));
  await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_EFFECT_ALREADY_ATTEMPTED" });
  assert.equal(fixture.state.journal.length, 4);
});

test("standing ingress admission refuses missing authority and unknown inventories before provider writes", async t => {
  const cases = [
    ["mismatched scope receipt", fixture => { fixture.evidence.target.zoneInventoryScopeSha256 = "9".repeat(64); },
      "CREDENTIALS_UNVERIFIED"],
    ["missing zone totals", fixture => { fixture.state.zonePage = { page: 1, count: 0 }; }, "ZONE_INVENTORY_UNVERIFIED"],
    ["hidden zone page", fixture => { fixture.state.zonePage = { ...zonePage, total_count: 1, total_pages: 2 }; },
      "ZONE_INVENTORY_UNVERIFIED"],
    ["missing scope receipt", fixture => { delete fixture.evidence.target.zoneInventoryScopeSha256; }, "TARGET_UNVERIFIED"],
    ["paginated domain read", fixture => {
      fixture.state.topologyOverrides.domains = () => {
        const response = jsonResponse({ success: true, result: [] });
        response.headers.set("Link", '<https://api.cloudflare.com/example?page=2>; rel="next"');
        return response;
      };
    }, "DOMAIN_INVENTORY_UNVERIFIED"],
    ["denied zone read", fixture => { fixture.state.topologyOverrides.zones = () => jsonResponse({}, 403); },
      "ZONE_INVENTORY_UNVERIFIED"],
    ["unreadable domain inventory", fixture => { fixture.state.domains = null; }, "DOMAIN_INVENTORY_UNVERIFIED"],
    ["missing schedule inventory", fixture => { fixture.state.schedules = undefined; }, "SCHEDULE_INVENTORY_UNVERIFIED"],
  ];
  for (const [name, mutate, code] of cases) {
    await t.test(name, async child => {
      const fixture = await standingFixture(child);
      mutate(fixture);
      fixture.rebindGrant();
      if (code === "CREDENTIALS_UNVERIFIED" || code === "TARGET_UNVERIFIED") {
        await assert.rejects(fixture.prepare(), { code: "CLARITY_STANDING_" + code });
      } else {
        await fixture.prepare();
        await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_" + code });
      }
      assert.deepEqual(fixture.state.journal, []);
    });
  }
});

test("standing ingress drift blocks the next effect and quarantines closure", async t => {
  await t.test("an internal-only zone blocks admission before custody", async child => {
    const fixture = await standingFixture(child);
    await fixture.prepare();
    fixture.state.internalZones = [{ id: "synthetic-internal-zone", type: "internal" }];
    fixture.state.internalZonePage = { ...zonePage, count: 1, total_count: 1, total_pages: 1 };
    await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_ACCOUNT_ZONE_PRESENT" });
    await assert.rejects(readFile(join(fixture.files, "admission.json")), { code: "ENOENT" });
    assert.deepEqual(fixture.state.journal, []);
  });

  await t.test("a zone appears before upload", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    fixture.state.zones = [{ id: "synthetic-zone" }];
    fixture.state.zonePage = { ...zonePage, count: 1, total_count: 1, total_pages: 1 };
    await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_ACCOUNT_ZONE_PRESENT" });
    assert.deepEqual(fixture.state.journal, []);
  });

  await t.test("a domain appears after upload", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await fixture.command("upload");
    const intentArtifact = "clarity-standing-activation-intent";
    fixture.putArtifact(intentArtifact);
    fixture.state.domains = [{ hostname: "synthetic.invalid" }];
    await assert.rejects(fixture.command("activate", fixture.envForArtifact(intentArtifact)),
      { code: "CLARITY_STANDING_WORKER_DOMAIN_PRESENT" });
    assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload"]);
  });

  await t.test("a schedule appears after activation", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    fixture.state.schedules = [{ cron: "0 1 * * *" }];
    await assert.rejects(openRoute(fixture), { code: "CLARITY_STANDING_WORKER_SCHEDULE_PRESENT" });
    assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate"]);
  });

  await t.test("containment closes workers.dev even when topology prevents release", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    fixture.state.domains = [{ hostname: "synthetic.invalid" }];
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_WORKER_DOMAIN_PRESENT" });
    assert.equal(fixture.state.routesOpen, false);
    assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate", "open", "close"]);
    const closure = { ...await independentClosureArguments(fixture), STANDING_EXERCISE_RESULT: "failure" };
    await assert.rejects(fixture.command("verify-closure", closure), { code: "CLARITY_STANDING_WORKER_DOMAIN_PRESENT" });
    await assert.rejects(readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json")), { code: "ENOENT" });
  });

  await t.test("a rotated verifier cannot release the lane after containment", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    fixture.state.verifierRotated = true;
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_CREDENTIALS_UNVERIFIED" });
    assert.equal(fixture.state.routesOpen, false);
  });

  await t.test("independent closure refuses verifier rotation after the writer closes", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    await fixture.command("close");
    const closure = await independentClosureArguments(fixture);
    fixture.state.verifierRotated = true;
    await assert.rejects(fixture.command("verify-closure", closure), { code: "CLARITY_STANDING_CREDENTIALS_UNVERIFIED" });
    await assert.rejects(readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json")), { code: "ENOENT" });
  });

  await t.test("independent closure detects a later schedule without a writer", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    await fixture.command("close");
    const closure = await independentClosureArguments(fixture);
    fixture.state.schedules = [{ cron: "0 1 * * *" }];
    await assert.rejects(fixture.command("verify-closure", closure), { code: "CLARITY_STANDING_WORKER_SCHEDULE_PRESENT" });
    await assert.rejects(readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json")), { code: "ENOENT" });
  });
});

test("GitHub admission reads signed Git metadata and a complete bounded jobs inventory", async t => {
  const fixture = await standingFixture(t);
  fixture.state.qualityPadding = "q".repeat(72_000);
  await admitted(fixture);
  assert.equal(fixture.state.fullCommitRead, undefined);

  const oversized = await standingFixture(t);
  oversized.state.qualityPadding = "q".repeat(2_100_000);
  await assert.rejects(oversized.prepare(), { code: "CLARITY_STANDING_GITHUB_READ_UNVERIFIED" });
  assert.deepEqual(oversized.state.journal, []);
});

test("an ambiguous opening receives one containment write but unconfirmed browser exit cannot release staging", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  await activate(fixture);
  fixture.state.openingStatus = 500;
  await assert.rejects(openRoute(fixture));
  assert.equal(fixture.state.routesOpen, false);
  await fixture.command("close");
  assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate", "open", "close"]);
  const closure = await independentClosureArguments(fixture);
  const readsBefore = fixture.state.topologyReads.length;
  await fixture.command("verify-closure", { ...closure, STANDING_EXERCISE_RESULT: "failure" });
  assert.equal(fixture.state.topologyReads.length - readsBefore, 4);
  const receipt = JSON.parse(await readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json"), "utf8"));
  assert.equal(receipt.outcome, "containment-verified");
  assert.equal(receipt.exerciseResult, "failure");
  assert.equal(receipt.admissionSha256, closure.STANDING_ADMISSION_SHA256);
  assert.equal(receipt.workerSha256, closure.STANDING_WORKER_SHA256);
  assert.equal(receipt.anonymousStatus, 403);
});

test("next standing slot requires the ordered completed exercise even with matching close evidence", async t => {
  const writerSteps = ["Upload controlled Clarity preparation proof", "Admit exact standing exercise",
    "Upload admission marker", "Bind admission marker", "Upload prepared version", "Upload exact activation intent",
    "Activate prepared version", "Upload exact opening intent", "Open protected Worker route", "Verify protected readiness",
    "Test protected Clarity journey", "Record protected browser outcomes", "Close protected Worker route",
    "Upload protected browser evidence"];
  const browser = "Test protected Clarity journey";
  for (const outcome of ["success", "failure", "cancelled", "timed_out", "missing", "out-of-order", "containment-receipt"]) {
    await t.test(outcome, async child => {
      const fixture = await standingFixture(child);
      const grantSha256 = "8".repeat(64);
      const intentSha256 = "9".repeat(64);
      const completedRun = {
        ...fixture.current(), id: 50, run_number: 1, status: "completed",
        conclusion: ["failure", "cancelled", "timed_out"].includes(outcome) ? outcome : "success",
        display_title: standingRunTitle(grantSha256, intentSha256),
      };
      const steps = writerSteps.filter(name => !(outcome === "missing" && name === browser))
        .map((name, index) => completed(name, name === browser && ["failure", "cancelled", "timed_out"].includes(outcome)
          ? outcome : "success", outcome === "out-of-order" && name === browser ? 1 : index + 1));
      fixture.state.prior.push(completedRun);
      fixture.state.priorJobs.set(completedRun.id, [
        hostedJob(completedRun, "exercise", [], { conclusion: completedRun.conclusion, steps }),
        hostedJob(completedRun, "verify-closure", ["Read back closed staging", "Upload independent closure"]),
      ]);
      fixture.processEnvironment.GITHUB_RUN_NUMBER = "2";
      fixture.evidence.attemptNumber = 2;
      fixture.rebindGrant();
      const target = fixture.evidence.target;
      const marker = {
        runId: completedRun.id, runNumber: completedRun.run_number, revision, grantSha256, intentSha256,
        targetSha256: standingDigest([target.accountSha256, target.originSha256, target.projectSha256, standingWorker]),
      };
      const metadata = { workflow_run: { id: completedRun.id, head_sha: revision, head_branch: "main" } };
      fixture.putArtifact(admissionArtifact, 801, "7".repeat(64), metadata);
      fixture.putArtifact(closureArtifact, 802, "6".repeat(64), metadata);
      fixture.archiveRows.set(completedRun.id + "/" + admissionArtifact, marker);
      fixture.archiveRows.set(completedRun.id + "/" + closureArtifact, {
        ...marker, admissionSha256: standingDigest(marker),
        outcome: ["failure", "containment-receipt"].includes(outcome) ? "containment-verified" : "independently-closed",
        workerSha256: target.baselineSha256, anonymousStatus: 403,
      });

      await fixture.prepare();
      if (outcome === "success") {
        await fixture.command("admit");
        await readFile(join(fixture.files, "admission.json"));
      } else {
        await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_CUSTODY_UNVERIFIED" });
        if (outcome === "containment-receipt") {
          assert.ok(fixture.state.priorArchiveReads.includes(completedRun.id + "/" + closureArtifact));
          assert.ok(fixture.state.priorArchiveReads.includes(completedRun.id + "/" + admissionArtifact));
        } else if (outcome === "failure") {
          assert.deepEqual(fixture.state.priorArchiveReads, []);
        }
      }
      assert.deepEqual(fixture.state.journal, []);
    });
  }
});

test("standing admission loses no custody when the upload runway shrinks while persisting baseline", async t => {
  const fixture = await standingFixture(t);
  fixture.evidence.activeSeconds = 186;
  fixture.rebindGrant();
  await fixture.prepare();
  fixture.state.admissionJournalDelay = 1;
  await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_WINDOW_UNAVAILABLE" });
  await assert.rejects(readFile(join(fixture.files, "admission.json")), { code: "ENOENT" });
  assert.deepEqual(fixture.state.journal, []);
  await fixture.command("record-no-effect");
  const receipt = JSON.parse(await readFile(join(fixture.files, "no-effect.json"), "utf8"));
  assert.equal(receipt.outcome, "no-provider-effect");
});

test("standing containment reserves one GET retry before the disable", async t => {
  const accountWorkers = "/client/v4/accounts/" + account + "/workers";
  const accountSubdomain = accountWorkers + "/subdomain";
  const activeDeployment = accountWorkers + "/scripts/" + standingWorker + "/deployments";
  const readCount = (fixture, path, offset = 0) => fixture.state.controlReads.slice(offset).filter(read => read === path).length;
  const unavailable = () => jsonResponse({}, 503);
  const reset = () => {
    throw new TypeError("synthetic connection reset", { cause: { code: "ECONNRESET" } });
  };
  async function opened(child) {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    fixture.state.controlReads.length = 0;
    return fixture;
  }

  await t.test("one temporary response recovers and sends exactly one disable", async child => {
    const fixture = await opened(child);
    fixture.state.controlReadOverrides.set(accountSubdomain, [unavailable]);
    await fixture.command("close");
    const receiptArgs = await independentClosureArguments(fixture);
    await fixture.command("verify-closure", receiptArgs);
    assert.equal(fixture.state.routesOpen, false);
    assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload", "activate", "open", "close"]);
    assert.deepEqual(fixture.state.controlReads.slice(0, 2), [accountSubdomain, accountSubdomain]);
  });

  await t.test("a different GET cannot use a spent retry", async child => {
    const fixture = await opened(child);
    fixture.state.controlReadOverrides.set(accountSubdomain, [reset]);
    fixture.state.controlReadOverrides.set(activeDeployment, [unavailable]);
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_WORKER_UNVERIFIED" });
    assert.equal(readCount(fixture, accountSubdomain), 2);
    assert.equal(readCount(fixture, activeDeployment), 1);
    assert.equal(fixture.state.routesOpen, true);
    assert.ok(!fixture.state.journal.some(([name]) => name === "close"));
  });

  function providerWait() {
    const response = jsonResponse({}, 503);
    response.headers.set("Retry-After", "30");
    return response;
  }

  for (const [label, responses, attempts] of [
    ["a second transient failure", [unavailable, unavailable], 2],
    ["a provider wait", [providerWait], 1],
    ["a provider rate limit", [() => jsonResponse({}, 429)], 1],
    ["an authorization denial", [() => jsonResponse({}, 403)], 1],
    ["insufficient deadline", [reset], 1],
  ]) {
    await t.test(label, async child => {
      const fixture = await opened(child);
      if (label === "insufficient deadline") fixture.state.now = epoch + 1_380_000 - 12_000;
      fixture.state.controlReadOverrides.set(accountSubdomain, responses);
      await assert.rejects(fixture.command("close"));
      assert.equal(readCount(fixture, accountSubdomain), attempts);
      assert.equal(fixture.state.routesOpen, true);
      assert.ok(!fixture.state.journal.some(([name]) => name === "close"));
    });
  }

  await t.test("a different active Worker holds without retry or disable", async child => {
    const fixture = await opened(child);
    fixture.state.worker.versionId = oldVersion;
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_CLOSURE_UNVERIFIED" });
    assert.equal(readCount(fixture, accountSubdomain), 1);
    assert.equal(readCount(fixture, activeDeployment), 1);
    assert.ok(!fixture.state.journal.some(([name]) => name === "close"));
  });

  await t.test("a failed post-disable read permits only independent containment evidence", async child => {
    const fixture = await opened(child);
    let afterDisable;
    fixture.state.afterDisable = () => {
      afterDisable = fixture.state.controlReads.length;
      fixture.state.controlReadOverrides.set(activeDeployment, [unavailable]);
    };
    await assert.rejects(fixture.command("close"));
    assert.equal(readCount(fixture, activeDeployment, afterDisable), 1);
    assert.equal(fixture.state.routesOpen, false);
    const closure = { ...await independentClosureArguments(fixture), STANDING_EXERCISE_RESULT: "failure" };
    await fixture.command("verify-closure", closure);
    const receipt = JSON.parse(await readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json"), "utf8"));
    assert.equal(receipt.outcome, "containment-verified");
    assert.equal(receipt.exerciseResult, "failure");
    assert.equal(receipt.workerSha256, standingDigest([newDeployment, replacement]));
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_CLOSURE_UNCERTAIN" });
    assert.equal(fixture.state.journal.filter(([name]) => name === "close").length, 1);
  });
});

test("unsigned or malformed Git commit metadata cannot prepare or admit a standing exercise", async t => {
  for (const value of [false, 0, ""]) {
    await t.test(JSON.stringify(value), async child => {
      const fixture = await standingFixture(child);
      fixture.state.signedResponse = value;
      await assert.rejects(fixture.command("precheck"), { code: "CLARITY_STANDING_REVISION_UNSIGNED" });
      await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_REVISION_UNSIGNED" });
      assert.deepEqual(fixture.state.journal, []);
    });
  }
});

test("preflight and standing admission failures send no provider mutation", async t => {
  for (const [label, mutate, code] of [
    ["environment missing", fixture => { fixture.state.environment = false; }, "GITHUB_READ_UNVERIFIED"],
    ["main changed while queued", fixture => { fixture.state.main = previousRevision; }, "REVISION_CHANGED"],
    ["current head unsigned", fixture => { fixture.state.signed = false; }, "REVISION_UNSIGNED"],
    ["commit verification missing", fixture => { fixture.state.signed = null; }, "REVISION_UNSIGNED"],
    ["required check missing", fixture => { fixture.state.quality = false; }, "QUALITY_UNVERIFIED"],
    ["wrong workflow", fixture => { fixture.state.extraCurrent.workflow_id = 99; }, "RUN_UNVERIFIED"],
    ["wrong actor", fixture => { fixture.state.extraCurrent.actor = { id: 5 }; }, "RUN_UNVERIFIED"],
    ["wrong target", fixture => { fixture.processEnvironment.STANDING_WORKER_ACCOUNT = "d".repeat(32); }, "TARGET_UNVERIFIED"],
    ["unsupported destructive effect", fixture => { fixture.evidence.effects.push("delete-worker"); fixture.rebindGrant(); }, "GRANT_UNVERIFIED"],
    ["wrong ref", fixture => { fixture.processEnvironment.GITHUB_REF = "refs/heads/feature"; }, "DISPATCH_INVALID"],
    ["production environment", fixture => { fixture.evidence.target.originSha256 = sha256("https://production.example"); fixture.rebindGrant(); }, "TARGET_UNVERIFIED"],
    ["revoked grant", fixture => { fixture.evidence.revoked = true; }, "GRANT_UNVERIFIED"],
    ["credential cannot cover closure", fixture => {
      fixture.evidence.credentials.CLARITY_STANDING_WORKER_WRITE.validUntil = stamp(epoch + 60_000);
      fixture.rebindGrant();
    }, "CREDENTIALS_UNVERIFIED"],
    ["rerun", fixture => { fixture.processEnvironment.GITHUB_RUN_ATTEMPT = "2"; }, "DISPATCH_INVALID"],
  ]) {
    await t.test(label, async child => {
      const fixture = await standingFixture(child);
      mutate(fixture);
      await assert.rejects(fixture.command("precheck"), { code: "CLARITY_STANDING_" + code });
      assert.deepEqual(fixture.state.journal, []);
    });
  }
});

test("missing admission marker and ambiguous upload fail without a second invocation", async t => {
  const fixture = await standingFixture(t);
  await fixture.prepare();
  await fixture.command("admit");
  fixture.putArtifact(admissionArtifact);
  fixture.state.invalidArtifact = true;
  await assert.rejects(fixture.command("bind-admission", fixture.envForArtifact(admissionArtifact)));
  await assert.rejects(fixture.command("upload"));
  assert.deepEqual(fixture.state.journal, []);
  fixture.state.invalidArtifact = false;
  await fixture.command("bind-admission", fixture.envForArtifact(admissionArtifact));
  fixture.state.uploadUncertain = true;
  await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_UPLOAD_UNCERTAIN" });
  await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_EFFECT_ALREADY_ATTEMPTED" });
  assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload"]);
});

test("revoked forward authority still permits exact, time-limited containment after an opening attempt", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  await activate(fixture);
  await openRoute(fixture);
  assert.ok(await fixture.command("check-transport") > epoch);
  fixture.state.main = previousRevision;
  await assert.rejects(fixture.command("check-transport"), { code: "CLARITY_STANDING_REVISION_CHANGED" });
  fixture.state.main = revision;
  fixture.evidence.revoked = true;
  await assert.rejects(fixture.command("check-transport"), { code: "CLARITY_STANDING_GRANT_UNVERIFIED" });
  await fixture.command("close");
  assert.equal(fixture.state.routesOpen, false);
  assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload", "activate", "open", "close"]);
});

test("an ambiguous activation or closure is never retried", async t => {
  await t.test("activation HTTP 421", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    fixture.state.activationStatus = 421;
    await assert.rejects(activate(fixture));
    const closure = await independentClosureArguments(fixture);
    assert.equal(closure.STANDING_ADMISSION_SHA256, undefined);
    assert.equal(closure.STANDING_WORKER_SHA256, undefined);
    await assert.rejects(fixture.command("activate", fixture.envForArtifact("clarity-standing-activation-intent")), { code: "CLARITY_STANDING_EFFECT_ALREADY_ATTEMPTED" });
    await assert.rejects(fixture.command("close"));
    assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload", "activate"]);
  });
  await t.test("closure HTTP 421", async child => {
    const fixture = await standingFixture(child);
    await admitted(fixture);
    await activate(fixture);
    await openRoute(fixture);
    fixture.state.closureStatus = 421;
    await assert.rejects(fixture.command("close"));
    await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_CLOSURE_UNCERTAIN" });
    const closure = { ...await independentClosureArguments(fixture), STANDING_EXERCISE_RESULT: "failure" };
    await assert.rejects(fixture.command("verify-closure", closure), { code: "OBSERVABILITY_STAGING_WORKER_INVALID" });
    await assert.rejects(readFile(join(closure.RUNNER_TEMP, "clarity-staging", "closure.json")), { code: "ENOENT" });
    assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload", "activate", "open", "close"]);
    assert.equal(fixture.state.routesOpen, true);
  });
});

test("no-effect evidence allows the next eligible slot, while a potential writer quarantines it", async t => {
  for (const disposition of ["unstarted", "compiled-cancelled", "no-effect", "overlapping", "uncertain"]) {
    await t.test(disposition, async child => {
      const fixture = await standingFixture(child);
      const before = {
        ...fixture.current(), id: 50, run_number: 1, status: disposition === "overlapping" ? "in_progress" : "completed",
        conclusion: "cancelled", run_started_at: disposition === "unstarted" ? null : stamp(epoch - 1_000),
        display_title: standingRunTitle("b".repeat(64), intent),
      };
      fixture.state.prior.push(before);
      fixture.evidence.attemptNumber = 2;
      fixture.processEnvironment.GITHUB_RUN_NUMBER = "2";
      fixture.rebindGrant();
      if (disposition === "no-effect") {
        const skipped = ["Upload admission marker", "Bind admission marker", "Upload prepared version", "Activate prepared version",
          "Open protected Worker route", "Test protected Clarity journey", "Close protected Worker route"];
        fixture.state.priorJobs.set(before.id, [hostedJob(before, "exercise", [], {
          conclusion: "failure", steps: [
            ...skipped.map((name, index) => completed(name, "skipped", index + 1)),
            completed("Upload verified no-effect", "success", skipped.length + 1),
          ],
        })]);
        fixture.putArtifact(noEffectArtifact, 600, "e".repeat(64), { workflow_run: {
          id: before.id, head_sha: revision, head_branch: "main",
        } });
        fixture.archiveRows.set(before.id + "/" + noEffectArtifact, {
          runId: before.id, runNumber: before.run_number, revision, outcome: "no-provider-effect", grantSha256: "b".repeat(64),
          intentSha256: intent,
        });
      }
      if (disposition === "compiled-cancelled") {
        fixture.state.priorJobs.set(before.id, [
          hostedJob(before, "verify-environment", []),
          hostedJob(before, "Compiled CLI (contracts)", [], { conclusion: "cancelled" }),
          hostedJob(before, "Compiled CLI (analytics)", []),
          hostedJob(before, "exercise", [], {
            runner_id: null, runner_name: null, started_at: stamp(epoch - 1_000), conclusion: "skipped",
          }),
        ]);
      }
      await fixture.prepare();
      if (["unstarted", "compiled-cancelled", "no-effect"].includes(disposition)) {
        await fixture.command("admit");
        assert.ok(await readFile(join(fixture.files, "admission.json"), "utf8"));
      } else {
        await assert.rejects(fixture.command("admit"), { code: "CLARITY_STANDING_CUSTODY_UNVERIFIED" });
      }
      assert.deepEqual(fixture.state.journal, []);
    });
  }
});

test("pinned Wrangler only uploads the prepared version and assets in the qualified envelope", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  const assets = join(fixture.web, ".open-next", "assets");
  const asset = "<!doctype html><title>Synthetic Clarity test asset</title>\n";
  const moduleSource = 'export default { fetch() { return new Response("synthetic clarity worker"); } };\n';
  await mkdir(assets, { recursive: true });
  await writeFile(join(assets, "index.html"), asset);
  await writeFile(join(fixture.web, ".open-next", "worker.js"), moduleSource);
  await fixture.command("upload", { PATH: process.env.PATH, HOME: process.env.HOME, CI: "true" });
  const { file, args, options } = fixture.state.nativeLaunch;
  assert.deepEqual([file, ...args.slice(0, 7)], ["timeout", "--kill-after=5s", "175s", "pnpm", "--dir", fixture.web, "exec", "wrangler"]);
  assert.equal(options.timeout, 185_000);
  assert.equal(args[args.indexOf("--config") + 1], join(fixture.web, "wrangler.jsonc"));
  const requests = [];
  const assetBodies = [];
  const workerBodies = [];
  const unrecognized = [];
  const workerPath = "/client/v4/accounts/" + account + "/workers/";
  const scriptPath = workerPath + "scripts/" + standingWorker;
  let uploadAttempts = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    requests.push(request.method + " " + url.pathname);
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const reply = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const success = result => reply(200, { result, success: true, errors: [], messages: [] });
    if (request.method === "GET" && url.pathname === workerPath + "services/" + standingWorker) {
      return success({ default_environment: { environment: "production",
        script: { tag: "synthetic-worker-tag", tags: settings.tags, last_deployed_from: "wrangler" } } });
    }
    if (request.method === "GET" && url.pathname === scriptPath + "/secrets") return success([]);
    if (request.method === "POST" && url.pathname === scriptPath + "/assets-upload-session") {
      const { manifest } = JSON.parse(Buffer.concat(body).toString("utf8"));
      const hashes = Object.values(manifest).map(value => value.hash);
      assert.equal(hashes.length, 1);
      return success({ jwt: "synthetic-asset-upload-token", buckets: [hashes] });
    }
    if (request.method === "POST" && url.pathname === workerPath + "assets/upload") {
      assetBodies.push(Buffer.concat(body));
      return success({ jwt: "synthetic-complete-asset-token" });
    }
    if (request.method === "POST" && url.pathname === scriptPath + "/versions") {
      workerBodies.push({ bytes: Buffer.concat(body), type: request.headers["content-type"] });
      uploadAttempts++;
      if (uploadAttempts <= 2) return reply(500, { success: false, errors: [{ code: 10_000, message: "stub retry" }] });
      return success({ id: replacement, startup_time_ms: 1, metadata: { has_preview: false } });
    }
    if (request.method === "GET" && url.pathname === scriptPath + "/subdomain") {
      return success({ enabled: false, previews_enabled: false, preview_url_suffix: null });
    }
    unrecognized.push(request.method + " " + url.pathname);
    return reply(403, { success: false, errors: [{ code: 10_000, message: "unexpected synthetic request" }] });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));

  const requireWrangler = createRequire(new URL("../../proofs/nextjs-cloudflare/package.json", import.meta.url));
  const wranglerManifest = requireWrangler("wrangler/package.json");
  assert.equal(wranglerManifest.version, "4.148.0");
  const binary = join(dirname(requireWrangler.resolve("wrangler/package.json")), wranglerManifest.bin.wrangler);
  const bins = join(fixture.web, "node_modules", ".bin");
  await mkdir(bins, { recursive: true });
  await symlink(binary, join(bins, "wrangler"));
  await writeFile(join(fixture.web, "package.json"), JSON.stringify({ name: "synthetic-clarity-witness", private: true }));
  const env = { ...options.env, CLOUDFLARE_API_BASE_URL: "http://127.0.0.1:" + server.address().port + "/client/v4" };
  const { stdout } = await execute(file, args, { ...options, env, timeout: 20_000 });
  assert.match(stdout, new RegExp("Worker Version ID: " + replacement, "u"));
  assert.equal(assetBodies.length, 1);
  assert.ok(assetBodies[0].includes(Buffer.from(Buffer.from(asset).toString("base64"))));
  assert.equal(workerBodies.length, 3);
  for (const { bytes, type } of workerBodies) {
    const form = await new Response(bytes, { headers: { "Content-Type": type } }).formData();
    const metadata = form.get("metadata");
    const descriptor = JSON.parse(typeof metadata === "string" ? metadata : await metadata.text());
    assert.equal(descriptor.annotations["workers/tag"], args[args.indexOf("--tag") + 1]);
    const worker = form.get(descriptor.main_module);
    assert.match(await worker.text(), /synthetic clarity worker/u);
    assert.equal(descriptor.assets.jwt, "synthetic-complete-asset-token");
  }
  assert.deepEqual(unrecognized, []);
  assert.deepEqual(requests, [
    "GET " + workerPath + "services/" + standingWorker,
    "GET " + scriptPath + "/secrets",
    "POST " + scriptPath + "/assets-upload-session",
    "POST " + workerPath + "assets/upload",
    ...Array(3).fill("POST " + scriptPath + "/versions"),
  ]);
});

test("the reused HTTPS transport returns the first 421 without replaying a direct mutation", async t => {
  const directory = await mkdtemp(join(tmpdir(), "clarity-standing-wire-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const certificate = join(directory, "certificate.pem");
  const key = join(directory, "key.pem");
  const configuration = join(directory, "openssl.cnf");
  await writeFile(configuration, "[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n");
  await execute("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", certificate,
    "-days", "1", "-config", configuration], { timeout: 8_000 });
  let requests = 0;
  const server = createTlsServer({ key: await readFile(key), cert: await readFile(certificate) }, (request, response) => {
    assert.equal(request.method, "POST");
    requests++;
    request.resume();
    response.writeHead(421);
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const scriptUrl = new URL("../../scripts/background-job-delivery-staging-provider.mjs", import.meta.url).href;
  const url = "https://127.0.0.1:" + server.address().port + "/exact-worker-effect";
  const { stdout } = await execute(process.execPath, ["--input-type=module", "-e",
    "import { requestQueueControlOnce } from " + JSON.stringify(scriptUrl) + ";\n" +
    "const response = await requestQueueControlOnce(" + JSON.stringify(url) +
    ", { method: 'POST', headers: {}, body: '{}', signal: AbortSignal.timeout(3_000) });\n" +
    "process.stdout.write(String(response.status));"], {
    env: { NODE_EXTRA_CA_CERTS: certificate }, timeout: 5_000,
  });
  assert.equal(stdout, "421");
  assert.equal(requests, 1);
});

test("an extra observed version quarantines the upload before activation", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  fixture.state.duplicateVersion = true;
  await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_VERSION_UNVERIFIED" });
  await assert.rejects(fixture.command("activate"));
  assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload"]);
  assert.equal(fixture.state.worker.versionId, oldVersion);
});

test("standing upload reserves its watchdog after persisting the attempt marker", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  fixture.state.now = epoch + 1_010_000;
  fixture.state.uploadJournalDelay = 15_000;
  await assert.rejects(fixture.command("upload"), { code: "CLARITY_STANDING_WINDOW_UNAVAILABLE" });
  await readFile(join(fixture.files, "upload-attempt.json"));
  assert.deepEqual(fixture.state.journal, []);
});

test("deadline expiry stops forward traffic and makes uncertain cleanup an owner hold", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  await activate(fixture);
  await openRoute(fixture);
  fixture.state.now = epoch + 1_381_000;
  await assert.rejects(fixture.command("check-transport"), { code: "CLARITY_STANDING_WINDOW_UNAVAILABLE" });
  await assert.rejects(fixture.command("close"), { code: "CLARITY_STANDING_CLOSURE_UNVERIFIED" });
  assert.deepEqual(fixture.state.journal.map(([name]) => name), ["native-upload", "activate", "open"]);
  assert.equal(fixture.state.routesOpen, true);
});

test("a late revocation during checkpoint metadata reads refuses before starting the next route effect", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  await activate(fixture);
  fixture.state.revokeOnRunRead = true;
  await assert.rejects(openRoute(fixture), { code: "CLARITY_STANDING_GRANT_UNVERIFIED" });
  assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate"]);
});

test("the browser process group ends within the forward window and leaves time for containment", async t => {
  const fixture = await standingFixture(t);
  await admitted(fixture);
  await activate(fixture);
  await openRoute(fixture);
  const credentials = { CF_ACCESS_CLIENT_ID: "synthetic-access-id", CF_ACCESS_CLIENT_SECRET: "synthetic-access-secret" };
  await fixture.command("ready", credentials);
  fixture.state.now = epoch + 1_187_000;
  await assert.rejects(fixture.command("browser", credentials), { code: "CLARITY_STANDING_BROWSER_UNVERIFIED" });
  assert.deepEqual(fixture.state.browserArgs.slice(0, 2), ["--kill-after=5s", "7s"]);
  assert.equal(fixture.state.now, epoch + 1_199_000);
  await fixture.command("close");
  assert.deepEqual(fixture.state.journal.map(([effect]) => effect), ["native-upload", "activate", "open", "close"]);
});

test("provider identifiers are masked before the workflow exports them", async t => {
  const fixture = await standingFixture(t);
  const outputs = join(fixture.directory, "github-environment");
  await fixture.command("load-target", { GITHUB_ENV: outputs, STANDING_WORKER_ACCOUNT: undefined,
    NEXT_PUBLIC_SITE_URL: undefined, MICROSOFT_CLARITY_PROJECT_ID: undefined });
  assert.deepEqual(fixture.state.masks, [account, origin, project]);
  assert.equal(await readFile(outputs, "utf8"), "STANDING_WORKER_ACCOUNT=" + account +
    "\nNEXT_PUBLIC_SITE_URL=" + origin + "\nMICROSOFT_CLARITY_PROJECT_ID=" + project + "\n");
});
