import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { positiveId, repository } from "./live-test-readiness.mjs";

const execute = promisify(execFile);
const repositoryPath = "repos/" + repository + "/";
export const clarityWorkflow = "clarity-certification.yml";
const apiVersion = "X-GitHub-Api-Version: 2026-03-10";

function api(method, endpoint, input) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
  delete env.GH_DEBUG;
  delete env.DEBUG;
  delete env.GH_FORCE_TTY;
  const args = ["api", "--hostname", "github.com", "--method", method];
  if (input !== undefined) args.push("-H", apiVersion, "--input", "-");
  const execution = execute("gh", [...args, endpoint], { timeout: 12_000, maxBuffer: 2 * 1024 * 1024, env });
  if (input !== undefined) {
    // An early subprocess exit still leaves delivery unverified.
    execution.child.stdin.on("error", () => {});
    execution.child.stdin.end(input);
  }
  return execution.then(({ stdout }) => JSON.parse(stdout) ?? undefined);
}

export async function readGitHub(path) {
  try {
    return await api("GET", repositoryPath + path);
  } catch (error) {
    return /\(HTTP 404\)(?:\r?\n)?$/u.test(error.stderr ?? "") ? null : undefined;
  }
}

export async function authenticatedDispatcher() {
  const user = await api("GET", "user").catch(() => undefined);
  return positiveId(user?.id) ? user.id : undefined;
}

export async function dispatchClarity(inputs) {
  const sortedInputs = Object.fromEntries(Object.entries(inputs).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  const body = JSON.stringify({ ref: "main", inputs: sortedInputs });
  const endpoint = repositoryPath + "actions/workflows/" + clarityWorkflow + "/dispatches";
  const response = await api("POST", endpoint, body).catch(() => undefined);
  return positiveId(response?.workflow_run_id) ? response.workflow_run_id : undefined;
}
