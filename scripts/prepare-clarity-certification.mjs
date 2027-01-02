import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { parseProjectYaml } from "../packages/builder-core/dist/index.js";
import { createIsolatedProcessEnvironment, isolatedProcessOptions } from "./lib/isolated-process.mjs";

const execute = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const cli = join(repositoryRoot, "apps/cli/dist/index.js");
const expectedAnalytics = {
  consent: { policy: "explicit-opt-in" },
  providers: { microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: {},
};

export function clarityCreateArguments(project) {
  return ["create", "--profile", "app", "--name", "clarity-certification", "--display-name", "Clarity Certification",
    "--directory", project, "--multilingual", "--microsoft-clarity", "--microsoft-clarity-audience", "not-directed-to-minors"];
}

export async function copyClarityCertificationOverlays(project) {
  for (const file of ["clarity-provider.spec.ts", "clarity-tag-destinations.ts"]) {
    await copyFile(join(repositoryRoot, "tests/capability-certification/fixtures/analytics-provider", file),
      join(project, "apps/web/tests/e2e", file), constants.COPYFILE_EXCL);
  }
}

async function prepareClarityCertification(owner, project) {
  if (!isAbsolute(owner ?? "") || project !== join(owner, "project")) throw new Error("CLARITY_PREPARATION_INPUT_INVALID");
  await mkdir(owner, { mode: 0o700 });
  const run = async args => {
    const output = join(owner, args[0] + ".json");
    const save = stdout => writeFile(output, stdout, { mode: 0o600, flag: "wx" });
    const { stdout } = await execute(process.execPath, [cli, ...args], {
      ...isolatedProcessOptions, cwd: repositoryRoot, env: createIsolatedProcessEnvironment(), timeout: 15 * 60_000,
    }).catch(async error => {
      if (typeof error.stdout === "string") await save(error.stdout);
      throw error;
    });
    await save(stdout);
    const result = JSON.parse(stdout);
    if (result?.ok !== true || result.command !== args[0]) throw new Error("CLARITY_PREPARATION_UNVERIFIED");
    return result;
  };
  await run(clarityCreateArguments(project));
  const inference = await run(["infer", "--directory", project]);
  const doctor = await run(["doctor", "--directory", project]);
  const difference = await run(["diff", "--directory", project]);
  const state = inference.result?.state;
  const required = { "app-foundation": "0.3.0", "site-routing": "0.5.0", analytics: "0.2.0", multilingual: "0.1.1" };
  const builderProject = parseProjectYaml(await readFile(join(project, ".egeria/project.yaml"), "utf8"));
  if (state?.kind !== "valid" || state.value.origin?.profile !== "app" || state.value.origin?.recipeVersion !== "0.3.0" ||
      !Object.entries(required).every(([identifier, version]) => state.value.installedCapabilities?.some(capability =>
        capability.identifier === identifier && capability.version === version)) ||
      doctor.result?.healthy !== true || !isDeepStrictEqual(doctor.result.diagnostics, []) ||
      difference.result?.equal !== true || !isDeepStrictEqual(difference.result.differences, []) ||
      !builderProject.ok || !isDeepStrictEqual(builderProject.value.capabilitySettings?.analytics, expectedAnalytics)) {
    throw new Error("CLARITY_PREPARATION_UNVERIFIED");
  }
  await copyClarityCertificationOverlays(project);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length !== 2) throw new Error("CLARITY_PREPARATION_INPUT_INVALID");
    await prepareClarityCertification(process.env.CERTIFICATION_OWNER, process.env.CERTIFICATION_ROOT);
  } catch {
    process.stderr.write("Clarity exact app preparation failed.\n");
    process.exitCode = 1;
  }
}
