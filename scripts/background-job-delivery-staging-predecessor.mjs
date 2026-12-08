import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const repositoryName = "Egeria-Systems/egeria-scaffold";
const repositoryId = 1323286837;
const originalRunId = 48022441116;
const originalWorkflowId = 445001303;
const originalRevision = "b531e4546ed1c3d817cc3706e70d1ed2df558f42";
const originalCreatedAt = "2026-12-08T08:44:21Z";
const originalPath = ".github/workflows/background-job-delivery-certification.yml";
const continuationFile = "background-job-delivery-continuation.yml";
const originalBindings = {
  generatedRevision: "6a96a63dbc31506538bbb2985b0090b41421fac4",
  preparedArtifactSha256: "bf98601ea4153c454ada66d0e32730de232c74c540778c624dd350ff52606a9f",
};
const workerSha256 = "75a6c2d25a015e8df2404dc82631c34aefbccc2196a866f88ead196f334b7514";
const versionSha256 = "ad34f00c74a443458561d02a4c40ad94f0d7743f6f873555ab98b7a1ba75fc4f";
const workerName = "stateful-validation-staging";
const primaryName = "stateful-validation-jobs-staging";
const deadLetterName = primaryName + "-dead";
const preparedMember = "prepared-candidate.json";
const resumeMembers = new Map([
  ["provider-dead-letter-resume-attempt.json", "dead-letter"],
  ["provider-dead-letter-resume-confirmed.json", "dead-letter"],
  ["provider-primary-resume-attempt.json", "primary"],
  ["provider-primary-resume-confirmed.json", "primary"],
]);
const workerMember = "provider-worker-metadata.json";
const publicationMember = "provider-publication.json";
const archives = [
  {
    id: 16150083717, name: "queue-staging-prepared-candidate", size: 632,
    digest: "cdf22f6545c016142d18ee54e43474210d3d4ce11bf1b7809089b41df00dd06a",
    members: [preparedMember],
  },
  {
    id: 16149809362, name: "queue-staging-provider-evidence", size: 2262,
    digest: "c1cfeb1e50537b6d6b8352e3c3e9400dc2cd3d5438b21ef767305fd347201a2a",
    members: [...resumeMembers.keys(), workerMember, publicationMember],
  },
];

function requirePredecessor(condition) {
  if (condition) return;
  const code = "QUEUE_STAGING_PREDECESSOR_UNCONFIRMED";
  throw Object.assign(new Error(code), { code });
}

function approvedBinding({ revision, runId }) {
  return typeof revision === "string" && /^[0-9a-f]{40}$/u.test(revision) && revision !== originalRevision &&
    typeof runId === "string" && /^[1-9][0-9]{0,15}$/u.test(runId) &&
    Number.isSafeInteger(Number(runId)) && Number(runId) > originalRunId;
}

function soleRun(inventory) {
  requirePredecessor(inventory?.total_count === 1 && Array.isArray(inventory.workflow_runs) &&
    inventory.workflow_runs.length === 1);
  const [run] = inventory.workflow_runs;
  requirePredecessor(run?.repository?.id === repositoryId && run.repository.full_name === repositoryName &&
    run.head_repository?.id === repositoryId && run.head_repository.full_name === repositoryName &&
    run.event === "workflow_dispatch" && run.run_attempt === 1 && run.head_branch === "main");
  return run;
}

export function requireQueueContinuationHistory(original, continuation, binding) {
  requirePredecessor(approvedBinding(binding));
  const previous = soleRun(original);
  requirePredecessor(previous.id === originalRunId && previous.workflow_id === originalWorkflowId &&
    previous.path === originalPath && previous.head_sha === originalRevision &&
    previous.created_at === originalCreatedAt && previous.status === "completed" && previous.conclusion === "failure");
  const current = soleRun(continuation);
  requirePredecessor(current.id === Number(binding.runId) && Number.isSafeInteger(current.workflow_id) &&
    current.workflow_id > 0 && current.workflow_id !== originalWorkflowId &&
    current.path === ".github/workflows/" + continuationFile && current.head_sha === binding.revision &&
    Date.parse(current.created_at) > Date.parse(originalCreatedAt) &&
    current.status === "in_progress" && current.conclusion === null);
}

export function requireQueueContinuationArtifacts(inventory, now) {
  requirePredecessor(inventory?.total_count === archives.length && Array.isArray(inventory.artifacts) &&
    inventory.artifacts.length === archives.length && Number.isFinite(now));
  for (const archive of archives) {
    const metadata = inventory.artifacts.find((artifact) => artifact?.id === archive.id);
    const lineage = metadata?.workflow_run;
    requirePredecessor(metadata?.name === archive.name && metadata.size_in_bytes === archive.size &&
      metadata.digest === "sha256:" + archive.digest && metadata.expired === false &&
      Date.parse(metadata.expires_at) > now && lineage?.id === originalRunId &&
      lineage.repository_id === repositoryId && lineage.head_repository_id === repositoryId &&
      lineage.head_branch === "main" && lineage.head_sha === originalRevision);
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function runTool(command, args, environment, maxBuffer = 1024 * 1024) {
  return execFileSync(command, args, {
    env: environment, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"], maxBuffer,
  });
}

function readArchive(exactArchive, bytes, path, environment) {
  requirePredecessor(bytes.length === exactArchive.size && sha256(bytes) === exactArchive.digest);
  writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
  const members = runTool("unzip", ["-Z1", path], environment, 4096).toString().trimEnd().split("\n");
  requirePredecessor(isDeepStrictEqual([...members].sort(), [...exactArchive.members].sort()));
  return new Map(exactArchive.members.map(member => [
    member, JSON.parse(runTool("unzip", ["-p", path, member], environment, 4096).toString()),
  ]));
}

function requireCandidateIdentity(workerId, versionId) {
  requirePredecessor(typeof workerId === "string" && /^[a-f0-9]{32}$/u.test(workerId) && sha256(workerId) === workerSha256 &&
    typeof versionId === "string" && /^[a-f0-9-]{36}$/u.test(versionId) && sha256(versionId) === versionSha256);
}

function readCandidate(prepared, provider) {
  requirePredecessor(prepared?.schemaVersion === 1 && prepared.runId === String(originalRunId) &&
    prepared.target === "staging" && prepared.builderRevision === originalRevision &&
    prepared.workerName === workerName && prepared.primaryQueueName === primaryName &&
    prepared.deadLetterQueueName === deadLetterName && prepared.generatedRevision === originalBindings.generatedRevision &&
    prepared.preparedArtifactSha256 === originalBindings.preparedArtifactSha256);
  const expected = { schemaVersion: 1, runId: String(originalRunId), revision: originalRevision, ...originalBindings };
  const values = new Map();
  for (const [member, { value, ...binding }] of provider) {
    requirePredecessor(isDeepStrictEqual(binding, expected) && value !== null && typeof value === "object" &&
      !Array.isArray(value) && Object.keys(value).length === 1);
    if (resumeMembers.has(member)) requirePredecessor(value.queue === resumeMembers.get(member));
    values.set(member, value);
  }
  const { workerId } = values.get(workerMember);
  const { versionId } = values.get(publicationMember);
  requireCandidateIdentity(workerId, versionId);
  return { runId: String(originalRunId), revision: originalRevision, ...originalBindings, workerId, versionId };
}

export function bindQueueContinuationPredecessor(directory, binding, environment) {
  requirePredecessor(approvedBinding(binding));
  const { GH_TOKEN, GITHUB_TOKEN, ...credentialFree } = environment;
  requirePredecessor(typeof GH_TOKEN === "string" && GH_TOKEN.length > 0 && !GITHUB_TOKEN);
  const gh = (path, maxBuffer) => runTool("gh", ["api", `repos/${repositoryName}/actions/${path}`],
    { PATH: credentialFree.PATH, GH_TOKEN, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" }, maxBuffer);
  const readJson = (path) => JSON.parse(gh(path).toString());
  const archiveDirectory = mkdtempSync(join(directory, "queue-predecessor-"));
  try {
    runTool("git", ["merge-base", "--is-ancestor", originalRevision, binding.revision], credentialFree);
    const manualMain = "event=workflow_dispatch&branch=main&per_page=2";
    const created = encodeURIComponent(">=" + originalCreatedAt);
    requireQueueContinuationHistory(
      readJson(`workflows/${originalWorkflowId}/runs?${manualMain}&created=${created}`),
      readJson(`workflows/${continuationFile}/runs?${manualMain}`), binding,
    );
    requireQueueContinuationArtifacts(readJson(`runs/${originalRunId}/artifacts?per_page=3`), Date.now());
    const [prepared, provider] = archives.map((archive) => readArchive(archive,
      gh(`artifacts/${archive.id}/zip`, 4096), join(archiveDirectory, `${archive.id}.zip`), credentialFree));
    const predecessor = readCandidate(prepared.get(preparedMember), provider);
    writeFileSync(join(directory, "retained-publication.json"), JSON.stringify({
      schemaVersion: 1, ...binding, predecessor,
    }) + "\n", { mode: 0o600, flag: "wx" });
  } catch {
    requirePredecessor(false);
  } finally {
    rmSync(archiveDirectory, { force: true, recursive: true });
  }
}

export function readQueueContinuationPredecessor(directory, binding) {
  requirePredecessor(approvedBinding(binding));
  const path = join(directory, "retained-publication.json");
  const stat = lstatSync(path);
  requirePredecessor(stat.isFile() && stat.size <= 2048 && (stat.mode & 0o077) === 0);
  const { predecessor, ...actualBinding } = JSON.parse(readFileSync(path, "utf8"));
  requirePredecessor(isDeepStrictEqual(actualBinding, { schemaVersion: 1, ...binding }));
  const { workerId, versionId, ...provenance } = predecessor;
  requirePredecessor(isDeepStrictEqual(provenance, {
    runId: String(originalRunId), revision: originalRevision, ...originalBindings,
  }));
  requireCandidateIdentity(workerId, versionId);
  return predecessor;
}
