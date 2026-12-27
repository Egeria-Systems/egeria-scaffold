#!/usr/bin/env node
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { blocked, currentRevision, describeLiveIntent, describeRequest, evaluateReadiness, evaluateStandingQueue, evidenceRuns, fingerprint, repository } from "./lib/live-test-readiness.mjs";
import { activeStatuses, liveTestRoutes, runHistories } from "./lib/live-test-routes.mjs";
import { standingWorkflow } from "./lib/clarity-standing-admission.mjs";
import { readCurrentStanding } from "./clarity-unattended-staging.mjs";

const execute = promisify(execFile);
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

async function get(path) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
  delete env.GH_DEBUG;
  delete env.DEBUG;
  delete env.GH_FORCE_TTY;
  try {
    const { stdout } = await execute("gh", ["api", "--hostname", "github.com", "--method", "GET",
      "repos/" + repository + "/" + path], { timeout: 12_000, maxBuffer: 2 * 1024 * 1024, env });
    return JSON.parse(stdout) ?? undefined;
  } catch (error) {
    return /\(HTTP 404\)(?:\r?\n)?$/u.test(error.stderr ?? "") ? null : undefined;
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
  const entries = await Promise.all([...byRun].map(async ([id, { revision, skippedJob, sharedNames, review, historicalWorkflow }]) => {
    const path = "actions/runs/" + id;
    const [run, artifacts, ancestry, jobs, sharedArtifacts, approvals, workflow] = await Promise.all([
      get(path),
      get(path + "/artifacts?per_page=100"),
      revision === description.context.revision ? undefined :
        get("compare/" + revision + "..." + description.context.revision + "?per_page=1"),
      historicalWorkflow ? get(path + "/attempts/1/jobs?per_page=100") :
        skippedJob ? get(path + "/attempts/1/jobs?per_page=3") : undefined,
      Promise.all(sharedNames.map(async name => [name,
        await get("actions/artifacts?name=" + encodeURIComponent(name) + "&per_page=100")])),
      review ? get(path + "/approvals") : undefined,
      historicalWorkflow ? get("actions/workflows/" + historicalWorkflow) : undefined,
    ]);
    return [id, { run, artifacts, ancestry, jobs, approvals, workflow, sharedArtifacts: new Map(sharedArtifacts) }];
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

async function prepare(args) {
  if (args.length === 3 && args[0] === "--intent" && args[1] === "--request") {
    try {
      return describeLiveIntent(await privateJson(args[2]));
    } catch {
      return blocked(["private_record_unreadable"]);
    }
  }
  if (args.length !== 4 || args[0] !== "--request" || args[2] !== "--staging") return blocked(["usage_invalid"]);
  let request, staging;
  try {
    [request, staging] = await Promise.all([privateJson(args[1]), privateJson(args[3])]);
  } catch {
    return blocked(["private_record_unreadable"]);
  }
  if (!liveTestRoutes.has(request?.workflow)) return blocked(["unsupported_workflow"]);
  const revision = currentRevision(await get("git/ref/heads/main"));
  if (!revision) return blocked(["revision_unverified"]);
  const workflowPath = ".github/workflows/" + request.workflow;
  const source = workflowDefinition(await get("contents/" + workflowPath + "?ref=" + revision), workflowPath);
  if (!source) return blocked(["workflow_definition_unverified"], { workflow: request.workflow, revision });
  if (request.workflow === standingWorkflow) {
    try {
      const snapshot = await readCurrentStanding(get, get, revision, { workflowSha256: source.workflowSha256 });
      return evaluateStandingQueue(request, staging, source.definition, snapshot);
    } catch (error) {
      const reason = /^CLARITY_STANDING_([A-Z_]+)$/u.exec(error?.code ?? "")?.[1];
      return blocked([reason?.toLowerCase() ?? "standing_readiness_unverified"], { workflow: request.workflow, revision });
    }
  }
  const description = describeRequest(request, staging, source, revision, Date.now());
  if (description.status === "blocked") return description;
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
    if (finalDescription.status === "blocked") return finalDescription;
    return evaluateReadiness(finalDescription, {
      workflow, environment, branches, secrets, variables, inventories, predecessors, histories, lastRevision, ...dispatch,
    });
  }

  const result = await evaluateSnapshot();
  return result.status === "awaiting_environment_review" ? evaluateSnapshot() : result;
}

let result;
try {
  result = await prepare(process.argv.slice(2));
} catch {
  result = blocked(["readiness_unverified"]);
}
process.stdout.write(JSON.stringify(result) + "\n");
process.exitCode = result.status === "blocked" ? 1 : 0;
