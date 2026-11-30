import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { contentValidationModules } from "../packages/builder-core/scripts/content-validation-modules.mjs";
import { generatedJobGroups } from "../packages/builder-core/tests/helpers/generated-jobs-cases.mjs";

const templateRoot = "packages/builder-core/templates/";
const compilerInputs = new Set(contentValidationModules.map(([source]) => templateRoot + source));
const otherLaneDirectories = ["apps/cli/src/", "apps/cli/tests/", "fixtures/generated/", "tests/generated-fixtures/"];
const otherLaneFiles = new Set(["tests/helpers/installed-fixture-ancestor.mjs", "tests/helpers/synthetic-app-transition-admission.mjs"]);
const capabilityOptions = new Map([
  ["multilingual", "multilingual"],
  ["transactional-email-resend", "transactionalEmailResend"],
  ["application-persistence", "applicationPersistence"],
  ["analytics", "analytics"],
  ["booking-calendly", "bookingCalendly"],
  ["contact-form-web3forms", "contactFormWeb3Forms"],
]);

function usesChangedPath({ profile, cases }, path) {
  if (compilerInputs.has(path)) return true;
  if (otherLaneFiles.has(path) || otherLaneDirectories.some(directory => path.startsWith(directory))) return false;
  if (!path.startsWith(templateRoot)) return true;

  const [family, child] = path.slice(templateRoot.length).split("/", 2);
  if (!child) return true;
  if (family === "portfolio") return profile === "portfolio";
  if (family === "site") return profile === "site" || profile === "app";
  const option = capabilityOptions.get(family);
  return option === undefined || cases.some(({ request }) => Boolean(request[option]));
}

export function selectGeneratedJobs(changedPaths) {
  const selected = changedPaths === undefined ? generatedJobGroups
    : generatedJobGroups.filter(group => changedPaths.some(path => usesChangedPath(group, path)));
  return selected.map(({ group, profile, cases }) => {
    const titles = cases.map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
    return { group, profile, "test-pattern": `^(?:${titles.join("|")})$` };
  });
}

// Called only after the broad comparison reported generated changes.
function listChangedPaths(base, head, pathspecs) {
  try {
    const raw = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", "--end-of-options", base, head, "--", ...pathspecs], {
      stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024, timeout: 30_000,
    });
    const paths = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw).split("\0");
    if (paths.pop() !== "" || paths.length === 0) return undefined;
    if (paths.every(path => path.split("/").every(part => part !== "" && part !== "." && part !== ".."))) return paths;
  } catch {
    // A failed, oversized or undecodable comparison requires every group.
  }
  return undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head, ...pathspecs] = process.argv.slice(2);
  const paths = base === "--all" ? undefined : listChangedPaths(base, head, pathspecs);
  const rows = selectGeneratedJobs(paths);
  const disposition = paths === undefined ? "full matrix" : "affected groups";
  console.log(`Generated jobs (${disposition}): ${rows.map(({ group }) => group).join(", ") || "none"}`);
  appendFileSync(process.env.GITHUB_OUTPUT,
    `generated-jobs-required=${String(rows.length > 0)}\ngenerated-jobs-matrix=${JSON.stringify({ include: rows })}\n`);
}
