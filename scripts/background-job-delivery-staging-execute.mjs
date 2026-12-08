import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { requireQueueStagingDispatch } from "./background-job-delivery-staging.mjs";
import { bindQueueContinuationPredecessor, readQueueContinuationPredecessor } from "./background-job-delivery-staging-predecessor.mjs";
import { createQueueStagingProvider, requestQueueControlOnce } from "./background-job-delivery-staging-provider.mjs";
import { readQueueStagingArtifactDigest, readQueueStagingDeployVersion, runPublishedQueueStaging, runQueueStaging } from "./background-job-delivery-staging-run.mjs";
import { withQueueStagingTail } from "./background-job-delivery-staging-tail.mjs";
import { createQueueStagingWorker } from "./background-job-delivery-staging-worker.mjs";

const inertConfig = JSON.stringify({
  name: "stateful-validation-inert",
  main: "worker.mjs",
  compatibility_date: "2026-08-04",
  env: {
    staging: { name: "stateful-validation-staging", workers_dev: false, preview_urls: false },
  },
}) + "\n";
const inertSource = "export default { fetch() { return new Response(null, { status: 404 }); } };\n";
const digestPattern = /^[0-9a-f]{64}$/u;
const revisionPattern = /^[0-9a-f]{40}$/u;
const runIdPattern = /^[1-9][0-9]{0,15}$/u;
const proofDirectory = resolve("proofs/nextjs-cloudflare");

function refuse(reason) {
  const code = `QUEUE_STAGING_${reason}`;
  return Object.assign(new Error(code), { code });
}

function readRegularFile(path, maxBytes) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxBytes) throw refuse("CANDIDATE_INVALID");
  return readFileSync(path);
}

function executeFile(command, args, environment, timeout = 120_000) {
  return execFileSync(command, args, {
    env: environment, timeout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1024 * 1024,
  });
}

function paths(environment) {
  if (!environment.RUNNER_TEMP || !isAbsolute(environment.RUNNER_TEMP)) throw refuse("CANDIDATE_INVALID");
  const directory = join(environment.RUNNER_TEMP, "background-job-delivery-staging");
  const root = join(directory, "project");
  if (environment.QUEUE_STAGING_EVIDENCE_DIRECTORY !== directory ||
      environment.QUEUE_STAGING_ROOT !== root) throw refuse("CANDIDATE_INVALID");
  const app = join(root, "apps/web");
  const inert = join(directory, "inert");
  return {
    directory, app, inert, artifact: join(app, ".open-next/prepared-artifact.json"),
    inertConfigPath: join(inert, "wrangler.json"), inertSourcePath: join(inert, "worker.mjs"),
  };
}

function prepareInert(files, environment, directory) {
  mkdirSync(files.inert, { mode: 0o700 });
  writeFileSync(files.inertConfigPath, inertConfig, { mode: 0o600, flag: "wx" });
  writeFileSync(files.inertSourcePath, inertSource, { mode: 0o600, flag: "wx" });
  executeFile("pnpm", ["--dir", directory, "exec", "wrangler", "deploy", "--env", "staging",
    "--config", files.inertConfigPath, "--no-bundle", "--dry-run", "--x-provision=false", "--x-auto-create=false",
  ], environment);
}

function verifyInert(files) {
  if (readRegularFile(files.inertConfigPath, 1024).toString() !== inertConfig ||
      readRegularFile(files.inertSourcePath, 1024).toString() !== inertSource) throw refuse("INERT_ARTIFACT_INVALID");
}

async function execute(files, environment, credentialFree, publishedContinuation) {
  const { GITHUB_REPOSITORY, GITHUB_REF, GITHUB_EVENT_NAME, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT, GITHUB_SHA,
    EXPECTED_REVISION, JOB_RETENTION_REVIEWED, QUEUE_STAGING_INSPECTION_OWNER,
    QUEUE_STAGING_PRIMARY_ID, QUEUE_STAGING_DEAD_LETTER_ID, CLOUDFLARE_ACCOUNT_ID: accountId,
    CLOUDFLARE_API_TOKEN: token, GH_TOKEN, GITHUB_TOKEN } = environment;
  const { revision, primaryQueueId, deadLetterQueueId, inspectionOwner } = requireQueueStagingDispatch({
    repository: GITHUB_REPOSITORY, ref: GITHUB_REF, eventName: GITHUB_EVENT_NAME, attempt: GITHUB_RUN_ATTEMPT,
    revision: GITHUB_SHA, expectedRevision: EXPECTED_REVISION,
    primaryQueueId: QUEUE_STAGING_PRIMARY_ID, deadLetterQueueId: QUEUE_STAGING_DEAD_LETTER_ID,
    retentionReviewed: JOB_RETENTION_REVIEWED, inspectionOwner: QUEUE_STAGING_INSPECTION_OWNER,
  });
  if (publishedContinuation && (GH_TOKEN || GITHUB_TOKEN)) throw refuse("CANDIDATE_INVALID");
  const published = publishedContinuation ? readQueueContinuationPredecessor(files.directory, { revision, runId }) : undefined;
  const generatedRevision = published?.generatedRevision ?? environment.QUEUE_STAGING_GENERATED_REVISION;
  const preparedArtifactSha256 = published?.preparedArtifactSha256 ?? environment.QUEUE_STAGING_PREPARED_ARTIFACT_SHA256;
  if (!runIdPattern.test(runId ?? "") || !revisionPattern.test(generatedRevision ?? "") ||
      !digestPattern.test(preparedArtifactSha256 ?? "")) throw refuse("CANDIDATE_INVALID");

  const request = publishedContinuation ? requestQueueControlOnce : fetch;
  const queue = createQueueStagingProvider({ accountId, primaryQueueId, deadLetterQueueId, token, fetch: request, publishedContinuation });
  const worker = createQueueStagingWorker({ accountId, token, primaryQueueId, fetch: request, publishedContinuation });

  function confirmCurrentMain() {
    const current = executeFile("git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"], credentialFree, 15_000);
    if (current !== `${revision}\trefs/heads/main\n`) throw refuse("MAIN_MOVED");
  }

  function verifyBeforeDeploy() {
    executeFile(process.execPath, ["scripts/verify-approved-revision.mjs"], credentialFree);
    verifyInert(files);
    if (readQueueStagingArtifactDigest(files.artifact) !== preparedArtifactSha256) throw refuse("CANDIDATE_INVALID");
    executeFile("pnpm", ["--dir", files.app, "run", "check:prepared-artifact",
      "verify", "staging", revision, `--builder-generated=${generatedRevision}`,
    ], credentialFree);
    confirmCurrentMain();
  }

  function verifyBeforeExercise() {
    executeFile(process.execPath, ["scripts/verify-approved-revision.mjs"], credentialFree);
    verifyInert(files);
  }

  const privateDeployOutputs = [];

  function deploy(kind) {
    if (kind === "inert") verifyInert(files);
    const output = join(files.directory, `wrangler-${kind}-output.jsonl`);
    writeFileSync(output, "", { mode: 0o600, flag: "wx" });
    privateDeployOutputs.push(output);
    const directory = publishedContinuation ? proofDirectory : files.app;
    const args = ["--dir", directory, "exec", "wrangler", "deploy", "--env", "staging",
      "--x-provision=false", "--x-auto-create=false", "--config",
      kind === "inert" ? files.inertConfigPath : join(files.app, "wrangler.jsonc")];
    if (kind === "inert") args.push("--no-bundle");
    executeFile("pnpm", args, {
      ...credentialFree, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token,
      WRANGLER_OUTPUT_FILE_PATH: output, WRANGLER_SEND_METRICS: "false",
    }, 360_000);
    return readQueueStagingDeployVersion(readRegularFile(output, 16_384).toString(), kind);
  }

  const record = (name, value) => {
    const receipt = { schemaVersion: 1, runId, revision, generatedRevision, preparedArtifactSha256, value };
    if (published) {
      receipt.predecessorRunId = published.runId;
      receipt.predecessorRevision = published.revision;
    }
    writeFileSync(join(files.directory, `provider-${name}.json`), JSON.stringify(receipt) + "\n", { mode: 0o600, flag: "wx" });
  };
  try {
    const common = { queue, worker, confirmCurrentMain, record, inspectionOwner, seedOperationId: randomUUID(),
      observe: withQueueStagingTail, deployInert: () => deploy("inert") };
    if (published) {
      await runPublishedQueueStaging({ ...common, predecessor: published, verifyBeforeExercise });
    } else {
      await runQueueStaging({ ...common, verifyBeforeDeploy, deployCandidate: () => deploy("candidate") });
    }
  } finally {
    // Keep provider identity and closure evidence available even if a local unlink fails.
    for (const output of privateDeployOutputs) {
      try {
        unlinkSync(output);
      } catch {
        process.stderr.write("QUEUE_STAGING_PRIVATE_DEPLOY_OUTPUT_CLEANUP_UNCONFIRMED\n");
        process.exitCode = 1;
      }
    }
  }
}

try {
  const [, , command] = process.argv;
  if (process.argv.length !== 3) throw refuse("COMMAND_INVALID");
  const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, GH_TOKEN, GITHUB_TOKEN,
    WRANGLER_OUTPUT_FILE_PATH, WRANGLER_OUTPUT_FILE_DIRECTORY,
    ...credentialFree } = process.env;
  const files = paths(credentialFree);
  if (command === "prepare-inert") prepareInert(files, credentialFree, files.app);
  else if (command === "prepare-continuation-inert") prepareInert(files, credentialFree, proofDirectory);
  else if (command === "bind-continuation") {
    if (CLOUDFLARE_ACCOUNT_ID || CLOUDFLARE_API_TOKEN) throw refuse("COMMAND_INVALID");
    bindQueueContinuationPredecessor(files.directory, {
      revision: credentialFree.GITHUB_SHA, runId: credentialFree.GITHUB_RUN_ID,
    }, { ...credentialFree, GH_TOKEN, GITHUB_TOKEN });
  } else if (command === "exercise" || command === "continue-published") {
    await execute(files, process.env, credentialFree, command === "continue-published");
  } else throw refuse("COMMAND_INVALID");
} catch (error) {
  const code = typeof error?.code === "string" && /^QUEUE_STAGING_[A-Z_]+$/u.test(error.code)
    ? error.code : "QUEUE_STAGING_EXECUTION_UNCONFIRMED";
  process.stderr.write(`${code}\n`);
  process.exitCode = 1;
}
