import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseCliArguments } from "../apps/cli/dist/arguments.js";
import {
  createPnpmGeneratedProjectVerifier, renderSkeleton, serializeProjectYaml, verifiedCapabilityPackageVersions,
} from "../packages/builder-core/dist/index.js";
import { clarityCreateArguments, copyClarityCertificationOverlays } from "./prepare-clarity-certification.mjs";
import { web3formsCreateArguments } from "./prepare-web3forms-certification.mjs";
import { cleanupOwnedDirectory, createIsolatedProcessEnvironment, isolatedProcessOptions, readPathIdentity } from "./lib/isolated-process.mjs";

const execute = promisify(execFile);

const recipes = new Map([
  ["clarity", { arguments: clarityCreateArguments, overlays: copyClarityCertificationOverlays }],
  ["web3forms", { arguments: directory => web3formsCreateArguments(directory, true) }],
]);

export async function renderQualificationFixture(recipeName, directory) {
  const recipe = recipes.get(recipeName);
  if (!recipe || !isAbsolute(directory ?? "")) throw new Error("CERTIFICATION_FIXTURE_INPUT_INVALID");
  const parsed = parseCliArguments(recipe.arguments(directory));
  if (!parsed.ok) throw new Error("CERTIFICATION_FIXTURE_SELECTION_INVALID");
  const { kind, directory: destination, ...request } = parsed.value;
  if (kind !== "create" || destination !== directory || request.multilingual !== true) {
    throw new Error("CERTIFICATION_FIXTURE_SELECTION_INVALID");
  }
  const rendered = await renderSkeleton({ ...request, packageVersions: verifiedCapabilityPackageVersions });
  if (!rendered.ok) throw new Error("CERTIFICATION_FIXTURE_RENDER_FAILED");
  const { files, project } = rendered.value;
  await mkdir(directory, { mode: 0o700 });
  for (const { path, content } of [...files, { path: ".egeria/project.yaml", content: serializeProjectYaml(project) }]) {
    if (path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error("CERTIFICATION_FIXTURE_PATH_INVALID");
    }
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, content, { flag: "wx", mode: 0o600 });
  }
  const verifier = createPnpmGeneratedProjectVerifier({ pnpmExecutable: "pnpm" });
  if (!(await verifier.prepareLockfile(directory, project)).ok) throw new Error("CERTIFICATION_FIXTURE_LOCK_FAILED");
  await recipe.overlays?.(directory);
}

async function qualifyFixture(name) {
  if (!recipes.has(name)) throw new Error("CERTIFICATION_FIXTURE_INPUT_INVALID");
  const parent = await mkdtemp(join(tmpdir(), "egeria-certification-qualification-"));
  const owned = await readPathIdentity(parent);
  const cwd = join(parent, "project");
  try {
    await renderQualificationFixture(name, cwd);
    const env = createIsolatedProcessEnvironment({
      WRANGLER_SEND_METRICS: "false",
      ...(name === "web3forms" ? { NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: "00000000-0000-4000-8000-000000000001" } : {}),
    });
    for (const args of [["install", "--frozen-lockfile"], ["--dir", "apps/web", "run", "cf-typegen"], ["run", "typecheck"]]) {
      const { stdout, stderr } = await execute("pnpm", args, { ...isolatedProcessOptions, cwd, env, timeout: 5 * 60_000 });
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    }
  } finally {
    if (!await cleanupOwnedDirectory(owned)) throw new Error("CERTIFICATION_FIXTURE_CLEANUP_FAILED");
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length !== 3) throw new Error("CERTIFICATION_FIXTURE_INPUT_INVALID");
    await qualifyFixture(process.argv[2]);
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout);
    if (error.stderr) process.stderr.write(error.stderr);
    process.stderr.write("Certification fixture qualification failed.\n");
    process.exitCode = 1;
  }
}
