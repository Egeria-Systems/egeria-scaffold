#!/usr/bin/env node
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { readGitHub as get } from "./lib/live-test-github.mjs";
import { blocked, currentRevision, describeRequest, evaluateReadiness, completeInventory, evidenceRuns, fingerprint, matchingPreparatoryGrants } from "./lib/live-test-readiness.mjs";
import { activeStatuses, liveTestRoutes, runHistories } from "./lib/live-test-routes.mjs";

const maximumInputBytes = 256 * 1024;
const require = createRequire(new URL("../packages/builder-core/package.json", import.meta.url));

async function privateJson(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maximumInputBytes) throw new Error("input");
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) throw new Error("input");
    return JSON.parse(bytes.toString("utf8", 0, bytesRead));
  } finally {
    await file.close();
  }
}

function workflowDefinition(file, path) {
  if (file?.type !== "file" || file.path !== path || file.encoding !== "base64" ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > maximumInputBytes ||
      typeof file.content !== "string") return undefined;
  const decoded = Buffer.from(file.content, "base64");
  if (decoded.length !== file.size) return undefined;
  try {
    const document = require("yaml").parseDocument(decoded.toString("utf8"), { logLevel: "silent" });
    if (document.errors.length || document.warnings.length) return undefined;
    return { definition: document.toJS({ maxAliasCount: 32 }), workflowSha256: fingerprint(decoded) };
  } catch {
    return undefined;
  }
}

async function readPredecessors(description) {
  const references = evidenceRuns(description);
  const byRun = new Map(references.map(ref => [ref.id, ref]));
  const entries = await Promise.all([...byRun].map(async ([id, { revision, skippedJob, sharedNames, review }]) => {
    const path = "actions/runs/" + id;
    const [run, artifacts, ancestry, jobs, sharedArtifacts, approvals] = await Promise.all([
      get(path),
      get(path + "/artifacts?per_page=100"),
      revision === description.context.revision ? undefined :
        get("compare/" + revision + "..." + description.context.revision + "?per_page=1"),
      skippedJob ? get(path + "/attempts/1/jobs?per_page=3") : undefined,
      Promise.all(sharedNames.map(async name => [name,
        await get("actions/artifacts?name=" + encodeURIComponent(name) + "&per_page=100")])),
      review ? get(path + "/approvals") : undefined,
    ]);
    return [id, { run, artifacts, ancestry, jobs, approvals, sharedArtifacts: new Map(sharedArtifacts) }];
  }));
  return new Map(entries);
}

async function readDispatch(id) {
  if (id === undefined) return {};
  const path = "actions/runs/" + id;
  const [pending, jobs] = await Promise.all([
    get(path + "/pending_deployments"), get(path + "/jobs?filter=latest&per_page=100"),
  ]);
  return { dispatch: await get(path), pending, jobs };
}

export async function readLiveTestReadiness(request, staging) {
  if (!liveTestRoutes.has(request?.workflow)) return { result: blocked(["unsupported_workflow"]) };
  const revision = currentRevision(await get("git/ref/heads/main"));
  if (!revision) return { result: blocked(["revision_unverified"]) };
  const workflowPath = ".github/workflows/" + request.workflow;
  const source = workflowDefinition(await get("contents/" + workflowPath + "?ref=" + revision), workflowPath);
  if (!source) return { result: blocked(["workflow_definition_unverified"], { workflow: request.workflow, revision }) };
  const description = describeRequest(request, staging, source, revision, Date.now());
  if (description.status === "blocked") return { result: description };
  const environmentPath = "environments/" + description.context.environment;
  const historyRules = description.inputs ? runHistories(description) : [];

  async function evaluateSnapshot() {
    const [workflow, environment, inventories, predecessors, histories] = await Promise.all([
      get("actions/workflows/" + request.workflow),
      get(environmentPath),
      Promise.all(activeStatuses.map(status => get("actions/runs?event=workflow_dispatch&status=" + status + "&per_page=100"))),
      readPredecessors(description),
      Promise.all(historyRules.map(async rule => {
        const params = new URLSearchParams({ event: "workflow_dispatch", ...rule.query, per_page: "100" });
        const inventory = await get("actions/workflows/" + rule.workflow + "/runs?" + params);
        return { rule, inventory };
      })),
    ]);
    const [branches, secrets, variables] = environment ? await Promise.all([
      get(environmentPath + "/deployment-branch-policies?per_page=100"),
      get(environmentPath + "/secrets?per_page=100"),
      get(environmentPath + "/variables?per_page=100"),
    ]) : [];
    const dispatch = await readDispatch(description.inputs ? request.dispatch?.runId : undefined);
    const lastRevision = currentRevision(await get("git/ref/heads/main"));
    const finalDescription = describeRequest(request, staging, source, revision, Date.now());
    if (finalDescription.status === "blocked") return { result: finalDescription };
    const result = evaluateReadiness(finalDescription, {
      workflow, environment, branches, secrets, variables, inventories, predecessors, histories, lastRevision, ...dispatch,
    });
    if (!["ready_to_queue", "awaiting_environment_review"].includes(result.status)) return { result };
    const [preparation] = matchingPreparatoryGrants(finalDescription);
    return { result, admitted: { inputs: finalDescription.inputs, jobName: finalDescription.jobName,
      needs: finalDescription.needs, workflowId: workflow.id, environmentId: environment.id, preparation,
      jobId: completeInventory(dispatch.jobs, "jobs")?.find(job => job.name === finalDescription.jobName)?.id } };

  }

  const snapshot = await evaluateSnapshot();
  return snapshot.result.status === "awaiting_environment_review" ? evaluateSnapshot() : snapshot;
}

async function prepare(args) {
  if (args.length !== 4 || args[0] !== "--request" || args[2] !== "--staging") return blocked(["usage_invalid"]);
  let request, staging;
  try {
    [request, staging] = await Promise.all([privateJson(args[1]), privateJson(args[3])]);
  } catch {
    return blocked(["private_record_unreadable"]);
  }
  return (await readLiveTestReadiness(request, staging)).result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let result;
  try {
    result = await prepare(process.argv.slice(2));
  } catch {
    result = blocked(["readiness_unverified"]);
  }
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.status === "blocked" ? 1 : 0;
}
