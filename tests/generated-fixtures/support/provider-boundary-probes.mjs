import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";

import { derivePnpmToolEnvironment } from "../../../packages/builder-core/dist/generation/verify-generated-project.js";
import { createIsolatedProcessEnvironment, isolatedProcessOptions } from "../../../scripts/lib/isolated-process.mjs";
import { syntheticApplicationEnvironment, withCurrentGeneratedFixture } from "../../../scripts/verify-generated-skeletons.mjs";

const execute = promisify(execFile);
const standardsName = "@egeria-systems/standards";
const lintExport = `${standardsName}/eslint/cloudflare-isolation`;
const typeExport = `${standardsName}/typescript/application-boundaries`;
const releasedVersion = "0.3.0";
const releasedIntegrity = "sha512-wdurVmN8WunwqqagFKhBYWBTU2HNEy4hYCsSKXRNkxGMqrUorn75hkgRFeHKszb6uI04s92LHKBpdYFDNGdahA==";
const packedFiles = [
  "LICENSE",
  "README.md",
  "eslint/cloudflare-isolation.mjs",
  "eslint/copy-externalization.mjs",
  "eslint/generated-app-boundaries.mjs",
  "eslint/typescript-strict.mjs",
  "package.json",
  "typescript/application-boundaries.mjs",
  "typescript/strict.json",
];
const toPortablePath = path => path.split(sep).join("/");
const sha256 = value => createHash("sha256").update(value).digest("hex");

function commandRunner(env, diagnostic) {
  return async (label, executable, arguments_, cwd, expectedExit = 0, outputStream = "stdout") => {
    let exit = 0;
    let output;
    try {
      output = await execute(executable, arguments_, {
        ...isolatedProcessOptions,
        cwd,
        env,
        timeout: 15 * 60 * 1000,
      });
    } catch (error) {
      if (!Number.isInteger(error.code) || error.signal) throw error;
      exit = error.code;
      output = error;
    }
    const { stdout, stderr } = output;
    diagnostic({ label, executable, arguments: arguments_, cwd, exit,
      ...(exit !== expectedExit ? { stdout, stderr } : {}),
    });
    assert.equal(exit, expectedExit, label);
    return outputStream === "stderr" ? stderr : stdout;
  };
}

async function packStandards(run, repositoryRoot, owner) {
  const packageRoot = join(repositoryRoot, "packages/standards");
  const expectedManifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  await run("pack standards", "pnpm", ["pack", "--pack-destination", owner], packageRoot);
  const archive = join(owner, `egeria-systems-standards-${expectedManifest.version}.tgz`);
  const members = await run("list standards archive", "tar", ["-tzf", archive], owner);
  assert.deepEqual(members.trim().split("\n").sort(), packedFiles.map(path => `package/${path}`).sort());
  const shipped = new Map();
  for (const path of packedFiles) {
    const content = await run(`read packed ${path}`, "tar", ["-xOzf", archive, `package/${path}`], owner);
    if (path === "package.json") {
      delete expectedManifest.scripts.prepublishOnly; // pnpm omits this lifecycle script from the archive.
      assert.deepEqual(JSON.parse(content), expectedManifest);
    } else {
      assert.equal(content, await readFile(join(packageRoot, path), "utf8"), path);
    }
    shipped.set(path, content);
  }
  const bytes = await readFile(archive);
  return { archive, shipped, sha256: sha256(bytes), integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}` };
}

function graphSections(lockfile) {
  const { importers, packages, snapshots, ...policy } = lockfile;
  delete policy.time;
  return { importers, packages, snapshots, policy };
}

const withoutPeerContext = reference => reference.split("(", 1)[0];
const dependencyVersions = dependencies => Object.fromEntries(
  Object.entries(dependencies ?? {}).map(([name, version]) => [name, withoutPeerContext(version)]),
);

function assertDependencyChanges(pristine, installed, builder, archiveSnapshot, fallbackSnapshot, diagnostic) {
  const before = graphSections(pristine);
  const after = graphSections(installed);
  const addedPackages = Object.keys(after.packages).filter(key => !Object.hasOwn(before.packages, key));
  const addedSnapshots = Object.keys(after.snapshots).filter(key => !Object.hasOwn(before.snapshots, key));
  diagnostic({ addedPackages, addedSnapshots });
  assert.deepEqual(after.policy, before.policy);
  assert.deepEqual(after.importers, {
    ...before.importers,
    "apps/web": {
      ...before.importers["apps/web"],
      devDependencies: {
        ...before.importers["apps/web"].devDependencies,
        [standardsName]: after.importers["apps/web"].devDependencies[standardsName],
      },
    },
  });
  for (const [key, metadata] of Object.entries(before.packages)) {
    if (key !== withoutPeerContext(fallbackSnapshot)) assert.deepEqual(after.packages[key], metadata, key);
  }
  for (const [key, metadata] of Object.entries(before.snapshots)) {
    if (key !== fallbackSnapshot) assert.deepEqual(after.snapshots[key], metadata, key);
  }
  for (const key of addedPackages) {
    if (key !== withoutPeerContext(archiveSnapshot)) {
      assert.deepEqual(after.packages[key], builder.packages[key], key);
    }
  }
  for (const key of addedSnapshots) {
    if (key === archiveSnapshot) continue;
    const packageKey = withoutPeerContext(key);
    const snapshot = after.snapshots[key];
    const approved = Object.entries(builder.snapshots).filter(([name]) => withoutPeerContext(name) === packageKey);
    const versions = dependencyVersions(snapshot.dependencies);
    const optional = dependencyVersions(snapshot.optionalDependencies);
    assert.ok(approved.some(([, source]) => {
      const expected = dependencyVersions(source.dependencies);
      // The packed plugin reuses the compatible ignore already locked by the generated plugin.
      if (packageKey.startsWith("@typescript-eslint/eslint-plugin@")) {
        const generatedVersion = before.importers["apps/web"].devDependencies["typescript-eslint"].version;
        const generatedPlugin = before.snapshots[`typescript-eslint@${generatedVersion}`].dependencies["@typescript-eslint/eslint-plugin"];
        expected.ignore = before.snapshots[`@typescript-eslint/eslint-plugin@${generatedPlugin}`].dependencies.ignore;
      }
      // The generated lock already applies the explicit matcher override to ESTree.
      if (packageKey.startsWith("@typescript-eslint/typescript-estree@") && expected.minimatch === "11.0.4") {
        expected.minimatch = pristine.overrides["minimatch@>=7.0.0 <11.0.8"];
      }
      return isDeepStrictEqual(versions, expected) &&
        isDeepStrictEqual(optional, dependencyVersions(source.optionalDependencies));
    }), `unapproved packed dependency edges: ${key}: ${JSON.stringify({ versions, optional })}`);
  }
}

async function installPackedStandards(run, root, web, sourceRoot, store, packed, diagnostic) {
  const requireFromBuilder = createRequire(join(sourceRoot, "packages/builder-core/package.json"));
  const { parseDocument } = requireFromBuilder("yaml");
  const readLockfile = async path => {
    const document = parseDocument(await readFile(path, "utf8"));
    assert.deepEqual(document.errors, [], path);
    return document.toJS();
  };
  const lockfile = join(root, "pnpm-lock.yaml");
  const manifestPath = join(web, "package.json");
  const pristine = await readLockfile(lockfile);
  const workspacePath = join(root, "pnpm-workspace.yaml");
  const workspace = await readFile(workspacePath);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const fallbackSnapshot = `${standardsName}@${pristine.importers["apps/web"].devDependencies[standardsName].version}`;
  const specifier = `file:${toPortablePath(relative(web, packed.archive))}`;
  manifest.devDependencies[standardsName] = specifier;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await run("install packed standards", "pnpm", ["install", "--no-frozen-lockfile", "--strict-peer-dependencies", "--store-dir", store], root);
  assert.deepEqual(JSON.parse(await readFile(manifestPath, "utf8")), manifest);
  assert.deepEqual(await readFile(workspacePath), workspace);
  const installed = await readLockfile(lockfile);
  const entry = installed.importers["apps/web"].devDependencies[standardsName];
  assert.equal(entry.specifier, specifier);
  assert.match(entry.version, /^file:/u);
  const archiveSnapshot = `${standardsName}@${entry.version}`;
  const archiveKey = withoutPeerContext(archiveSnapshot);
  const { resolution } = installed.packages[archiveKey];
  assert.equal(resolution.integrity, packed.integrity);
  assert.match(resolution.tarball, /^file:/u);
  assert.equal(await realpath(resolve(root, resolution.tarball.slice("file:".length))), packed.archive);
  assertDependencyChanges(pristine, installed, await readLockfile(join(sourceRoot, "pnpm-lock.yaml")), archiveSnapshot, fallbackSnapshot, diagnostic);
  const packedManifest = JSON.parse(packed.shipped.get("package.json"));
  const { dependencies, optionalDependencies } = installed.snapshots[archiveSnapshot];
  assert.deepEqual(dependencyVersions(dependencies), {
    eslint: manifest.devDependencies.eslint,
    "typescript-eslint": packedManifest.dependencies["typescript-eslint"],
  });
  assert.deepEqual(dependencyVersions(optionalDependencies), packedManifest.optionalDependencies ?? {},
    `packed optional dependencies: ${archiveSnapshot}`);

  const requireFromWeb = createRequire(manifestPath);
  const packageRoot = dirname(requireFromWeb.resolve(`${standardsName}/package.json`));
  const storeRelative = relative(join(root, "node_modules/.pnpm"), packageRoot);
  assert.ok(storeRelative && storeRelative !== ".." && !isAbsolute(storeRelative) && !storeRelative.startsWith(`..${sep}`));
  assert.equal(await realpath(join(web, "node_modules", standardsName)), packageRoot);
  const storeLock = await readLockfile(join(root, "node_modules/.pnpm/lock.yaml"));
  assert.deepEqual(storeLock.packages[archiveKey].resolution, resolution);
  for (const [path, content] of packed.shipped) {
    const installedPath = join(packageRoot, path);
    assert.equal((await lstat(installedPath)).isFile(), true, path);
    assert.deepEqual(await readFile(installedPath), Buffer.from(content), path);
  }
  const lintPath = requireFromWeb.resolve(lintExport);
  const typePath = requireFromWeb.resolve(typeExport);
  assert.equal(lintPath, join(packageRoot, "eslint/cloudflare-isolation.mjs"));
  assert.equal(typePath, join(packageRoot, "typescript/application-boundaries.mjs"));
  diagnostic({
    archiveSha256: packed.sha256, integrity: packed.integrity, archiveSnapshot,
    manifest: packedManifest,
    members: [...packed.shipped].map(([path, content]) => ({ path, sha256: sha256(content) })),
    packageRoot, lintPath, typePath,
  });
  return { lintPath, typePath };
}

async function withSources(web, sources, operation) {
  const restorations = [];
  try {
    for (const [path, content] of Object.entries(sources)) {
      const target = join(web, path);
      if (typeof content === "function") {
        const stats = await lstat(target);
        assert.equal(stats.isFile(), true, path);
        const original = await readFile(target);
        const mode = stats.mode;
        restorations.push({ target, original, mode });
        await writeFile(target, content(original.toString("utf8")));
      } else {
        await writeFile(target, content, { flag: "wx" });
        restorations.push({ target });
      }
    }
    return await operation();
  } finally {
    for (const { target, original, mode } of restorations.reverse()) {
      if (original === undefined) {
        await rm(target);
        await assert.rejects(lstat(target), { code: "ENOENT" });
      } else {
        await writeFile(target, original);
        assert.deepEqual(await readFile(target), original);
        assert.equal((await lstat(target)).mode, mode);
      }
    }
  }
}

const localRule = "provider-boundaries/import-boundary";
const externalRule = "no-restricted-imports";
const cloudflareReader = "@/src/infrastructure/cloudflare/build-information-reader";
const resendSender = "@/src/infrastructure/resend/transactional-email-sender";
const directSqlSource = 'import type { SQL } from "drizzle-orm";\nexport type DirectQuery = SQL;\n';
const lintProbes = [
  ["domain alias re-export", "src/domain/boundary-import.ts", cloudflareReader,
    `export { buildInformationReaderLayer } from "${cloudflareReader}";`, localRule],
  ["domain relative value import", "src/domain/boundary-import.ts", "../infrastructure/cloudflare/build-information-reader",
    'import { buildInformationReaderLayer } from "../infrastructure/cloudflare/build-information-reader";\nexport const adapter = buildInformationReaderLayer;', localRule],
  ["application relative type import", "src/application/boundary-import.ts", "../infrastructure/resend/transactional-email-sender",
    'import type { createResendTransactionalEmailSenderLayer } from "../infrastructure/resend/transactional-email-sender";\nexport type Sender = typeof createResendTransactionalEmailSenderLayer;', localRule],
  ["application star re-export", "src/application/boundary-import.ts", "../infrastructure/resend/transactional-email-sender",
    'export * from "../infrastructure/resend/transactional-email-sender";', localRule],
  ["application type re-export", "src/application/boundary-import.ts", "@/src/composition/server-health",
    'export type { serverHealthRouteDependencies } from "@/src/composition/server-health";', localRule],
  ["content side-effect import", "src/content/boundary-import.ts", "@/src/infrastructure/observability/transactional-email-events",
    'import "@/src/infrastructure/observability/transactional-email-events";', localRule],
  ["presentation adapter import", "src/presentation/boundary-import.ts", "../infrastructure/observability/server-reporter",
    'export { reportCaughtServerError } from "../infrastructure/observability/server-reporter";', localRule],
  ["application literal dynamic import", "src/application/boundary-import.ts", resendSender,
    `export const load = () => import("${resendSender}");`, localRule],
  ["domain import type", "src/domain/boundary-import.ts", cloudflareReader,
    `export type Provider = typeof import("${cloudflareReader}");`, localRule],
  ["delivery composition import", "src/delivery/health-route.ts", "@/src/composition/server-health",
    'export { serverHealthRouteDependencies } from "@/src/composition/server-health";', localRule, true],
  ["protected Drizzle import", "src/application/boundary-direct-sql.ts", "drizzle-orm", directSqlSource, externalRule],
  ["ordinary unit Drizzle subpath", "tests/unit/boundary-import.test.ts", "drizzle-orm/sqlite-core",
    'export { sqliteTable } from "drizzle-orm/sqlite-core";', externalRule],
];

function expectedLintMessage(source, specifier, ruleId) {
  const line = source.split("\n").findIndex(text => text.includes(`"${specifier}"`));
  assert.notEqual(line, -1, specifier);
  return { specifier, ruleId, line: line + 1 };
}

async function expectLint(run, diagnostic, web, label, path, expected) {
  const stdout = await run(label, "pnpm", ["exec", "eslint", path, "--format", "json", "--max-warnings", "0"], web,
    expected.length === 0 ? 0 : 1);
  const reports = JSON.parse(stdout);
  assert.equal(reports.length, 1, label);
  const [report] = reports;
  assert.equal(report.filePath, join(web, path));
  const messages = report.messages.map(({ ruleId, fatal, severity, line, column, message }) =>
    ({ ruleId, fatal, severity, line, column, message }));
  diagnostic({ label, path, messages });
  assert.equal(messages.length, expected.length, label);
  for (const [index, { ruleId, line, specifier }] of expected.entries()) {
    const actual = messages[index];
    assert.equal(actual.ruleId, ruleId, label);
    assert.equal(actual.line, line, label);
    assert.equal(actual.severity, 2, label);
    assert.ok(!actual.fatal, label);
    assert.ok(actual.message.includes(specifier), actual.message);
  }
}

async function probeLint(run, diagnostic, web, subject) {
  for (const [name, path, specifier, source, ruleId, append] of lintProbes) {
    const terminated = source.endsWith("\n") ? source : `${source}\n`;
    const content = append ? text => `${text}\n${terminated}` : terminated;
    await withSources(web, { [path]: content }, async () => {
      const actual = await readFile(join(web, path), "utf8");
      await expectLint(run, diagnostic, web, `${subject} ${name}`, path,
        [expectedLintMessage(actual, specifier, ruleId)]);
    });
  }
}

async function probeAdapterAllowances(run, diagnostic, web) {
  for (const [path, specifiers] of [
    ["app/api/health/route.ts", ["@/src/composition/server-health", "@/src/delivery/health-route"]],
    ["src/delivery/health-route.ts", ["effect", "@/src/application/health"]],
    ["src/presentation/error-fallback.tsx", ["../infrastructure/observability/error-copy"]],
    ["src/infrastructure/observability/server-reporter.ts", ["../cloudflare/observability-context"]],
    ["src/infrastructure/observability/transactional-email-events.ts", ["@/src/infrastructure/cloudflare/application-environment"]],
    ["tests/bindings/fixtures/schema.ts", ["drizzle-orm/sqlite-core"]],
  ]) {
    const source = await readFile(join(web, path), "utf8");
    const imports = specifiers.map(specifier => expectedLintMessage(source, specifier, localRule).line);
    await expectLint(run, diagnostic, web, `allow generated ${path}`, path, []);
    diagnostic({ path, imports: imports.map(line => source.split("\n")[line - 1]), sha256: sha256(source) });
  }
  const ordinaryUnit = "tests/unit/boundary-ordinary.test.ts";
  const compareUnitLocations = async (path, source, specifiers) => {
    await expectLint(run, diagnostic, web, `allow named ${path}`, path, []);
    await withSources(web, { [ordinaryUnit]: source }, () => expectLint(run, diagnostic, web,
      `refuse ${path} imports from ordinary unit`, ordinaryUnit,
      specifiers.map(specifier => expectedLintMessage(source, specifier, localRule))));
  };
  for (const [path, specifier] of [
    ["tests/unit/cloudflare-build-information-reader.test.ts", cloudflareReader],
    ["tests/unit/observability-environment.test.ts", "@/src/infrastructure/cloudflare/observability-context"],
    ["tests/unit/resend-transactional-email-sender.test.ts", resendSender],
  ]) {
    await compareUnitLocations(path, await readFile(join(web, path), "utf8"), [specifier]);
  }
  const jobsPaths = ["src/composition/server-jobs.ts", "tests/unit/job-delivery.test.ts"];
  const [jobsComposition, jobsUnit] = await withCurrentGeneratedFixture("app-persistence-jobs-email", root =>
    Promise.all(jobsPaths.map(path => readFile(join(root, "apps/web", path), "utf8"))));
  const jobHook = "@/src/composition/job-handler-composition";
  assert.ok(jobsComposition.includes(`import("${jobHook}")`));
  await withSources(web, { [jobsPaths[0]]: jobsComposition, [jobsPaths[1]]: jobsUnit }, async () => {
    await expectLint(run, diagnostic, web, "allow actual literal jobs hook", jobsPaths[0], []);
    await compareUnitLocations(jobsPaths[1], jobsUnit,
      ["@/src/composition/server-jobs", "@/src/infrastructure/cloudflare/job-delivery"]);
  });
}

const typeProbes = [
  {
    path: "src/application/boundary-direct-sql.ts", name: "DirectQuery", origin: "SQL",
    source: directSqlSource,
  },
  {
    path: "src/application/boundary-indirect-sql.ts", name: "IndirectQuery", origin: "SQL",
    source: 'import type { Query } from "../infrastructure/boundary-query";\nexport type IndirectQuery = () => Query;\n',
    support: { "src/infrastructure/boundary-query.ts": 'export type { SQL as Query } from "drizzle-orm";\n' },
  },
  {
    path: "src/domain/boundary-direct-environment.ts", name: "AmbientPort", origin: "CloudflareEnv",
    source: "export type AmbientPort = (value: CloudflareEnv) => Request;\n",
  },
  {
    path: "src/application/boundary-aliased-environment.ts", name: "AliasedPort", origin: "CloudflareEnv",
    source: 'import type { Environment } from "../infrastructure/boundary-environment";\nexport type AliasedPort = () => Promise<Environment>;\n',
    support: { "src/infrastructure/boundary-environment.ts": "export type Environment = CloudflareEnv;\n" },
  },
  {
    path: "src/domain/boundary-declaration-environment.tsx", name: "DeclaredPort", origin: "CloudflareEnv",
    source: 'import type { DeclaredEnvironment } from "../../boundary-environment-declaration";\nexport type DeclaredPort = (value: { environment: DeclaredEnvironment }) => Response;\n',
    support: { "boundary-environment-declaration.d.ts": "export type DeclaredEnvironment = CloudflareEnv;\n" },
  },
];

const lawfulTypes = {
  "src/application/boundary-lawful-types.ts": `import type { Effect } from "effect";
import type { HealthReport } from "./health";
export type SQL = Readonly<{ value: string }>;
export interface CloudflareEnv { readonly feature: string }
export type LawfulPort = (request: Request, options: CloudflareEnv) => Effect.Effect<HealthReport | Response | SQL>;
`,
};

const checkerDriver = `import { fileURLToPath } from "node:url";
import ts from "typescript";
import { checkApplicationBoundaryTypes } from "${typeExport}";
const diagnostics = checkApplicationBoundaryTypes(ts, process.argv[2]).map(diagnostic => {
  const { code, category, file, start, length } = diagnostic;
  const position = start === undefined ? undefined : file?.getLineAndCharacterOfPosition(start);
  return {
    code, category, path: file?.fileName, length,
    line: position === undefined ? undefined : position.line + 1,
    column: position === undefined ? undefined : position.character + 1,
    token: start === undefined ? undefined : file?.text.slice(start, start + length),
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\\n"),
  };
});
process.stdout.write(JSON.stringify({
  diagnostics, typescript: ts.version,
  checker: fileURLToPath(import.meta.resolve("${typeExport}")),
}));
process.exitCode = diagnostics.length === 0 ? 0 : 1;
`;

function typeProbeSources({ path, source, support }) {
  return { [path]: source, ...support };
}

async function verifyOrdinaryTypecheck(run, diagnostic, web) {
  const sources = Object.assign({}, ...typeProbes.map(typeProbeSources), lawfulTypes);
  await withSources(web, sources, async () => {
    await run("generate route types for the compiler control", "pnpm", ["exec", "next", "typegen"], web);
    await run("ordinary compiler with all provider signatures", "pnpm", ["exec", "tsc", "--noEmit"], web);
    const output = await run("ordinary TypeScript input list", "pnpm", ["exec", "tsc", "--listFilesOnly", "--pretty", "false"], web);
    const inputFiles = output.trimEnd().split(/\r?\n/u).map(path => {
      assert.ok(isAbsolute(path), path);
      return toPortablePath(relative(web, path));
    });
    for (const path of ["cloudflare-env.d.ts", ...Object.keys(sources)]) {
      assert.ok(inputFiles.includes(path), `ordinary compiler omitted ${path}`);
    }
    assert.ok(inputFiles.some(path => path.includes("/drizzle-orm@0.45.2") && path.endsWith("/drizzle-orm/sql/sql.d.ts")));
    diagnostic({ ordinaryTypeScriptInputCount: inputFiles.length });
    for (let offset = 0; offset < inputFiles.length; offset += 100) {
      diagnostic({ ordinaryTypeScriptInputOffset: offset, ordinaryTypeScriptInputs: inputFiles.slice(offset, offset + 100) });
    }
  });
}

async function verifyPackedTypecheck(run, diagnostic, web, installedChecker) {
  const driver = "boundary-signature-check.mjs";
  await withSources(web, { [driver]: checkerDriver }, async () => {
    const check = async (label, exit) => {
      const output = await run(label, process.execPath, [driver, join(web, "tsconfig.json")], web, exit);
      const result = JSON.parse(output);
      assert.equal(result.typescript, "6.0.3");
      assert.equal(result.checker, installedChecker);
      diagnostic({ label, ...result });
      return result.diagnostics;
    };
    assert.deepEqual(await check("packed check on the generated project", 0), []);
    await withSources(web, lawfulTypes, async () => {
      assert.deepEqual(await check("packed check on lawful signatures", 0), []);
    });
    for (const probe of typeProbes) {
      await withSources(web, typeProbeSources(probe), async () => {
        const found = await check(`packed signature refusal: ${probe.name}`, 1);
        assert.equal(found.length, 1, probe.path);
        const { message, ...location } = found[0];
        const lines = probe.source.split("\n");
        const line = lines.findIndex(text => text.includes(`type ${probe.name}`));
        assert.deepEqual(location, {
          code: 98001, category: 1, path: join(web, probe.path), length: probe.name.length,
          line: line + 1, column: lines[line].indexOf(probe.name) + 1, token: probe.name,
        });
        assert.ok(message.includes(probe.origin), message);
      });
    }
  });
}

async function prepareConsumer({ owner, root, contract, diagnostic }, supportName) {
  const support = join(owner, supportName);
  const store = join(support, "store");
  const npmrc = join(support, ".npmrc");
  await mkdir(support, { mode: 0o700 });
  await writeFile(npmrc, "", { flag: "wx", mode: 0o600 });
  const env = createIsolatedProcessEnvironment({
    HOME: support,
    USERPROFILE: support,
    TMPDIR: support,
    TMP: support,
    TEMP: support,
    XDG_CACHE_HOME: join(support, "cache"),
    NPM_CONFIG_USERCONFIG: npmrc,
    NPM_CONFIG_GLOBALCONFIG: npmrc,
    NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
    ...syntheticApplicationEnvironment(contract.expectedCapabilities, contract.expectedCapabilitySettings,
      "development", "http://localhost:3000"),
    ...await derivePnpmToolEnvironment("pnpm"),
  });
  const run = commandRunner(env, diagnostic);
  assert.equal((await run("consumer pnpm version", "pnpm", ["--version"], root)).trim(), "11.28.1");
  await run("frozen install of the generated registry dependencies", "pnpm",
    ["install", "--frozen-lockfile", "--strict-peer-dependencies", "--store-dir", store], root);
  return { run, store };
}

export async function verifyReleasedProviderBoundaries({ repositoryRoot, owner, root, contract, diagnostic }) {
  const web = join(root, "apps/web");
  const manifestPath = join(web, "package.json");
  const lockPath = join(root, "pnpm-lock.yaml");
  const [manifest, lock] = await Promise.all([readFile(manifestPath, "utf8"), readFile(lockPath, "utf8")]);
  const requireFromBuilder = createRequire(join(repositoryRoot, "packages/builder-core/package.json"));
  const { parse } = requireFromBuilder("yaml");
  const locked = parse(lock);
  const entry = locked.importers["apps/web"].devDependencies[standardsName];
  assert.equal(JSON.parse(manifest).devDependencies[standardsName], releasedVersion);
  assert.equal(entry.specifier, releasedVersion);
  assert.equal(withoutPeerContext(entry.version), releasedVersion);
  assert.deepEqual(locked.packages[`${standardsName}@${releasedVersion}`].resolution, { integrity: releasedIntegrity });
  const { run } = await prepareConsumer({ owner, root, contract, diagnostic }, "registry-support");
  const registryManifest = await realpath(join(web, "node_modules", standardsName, "package.json"));
  assert.equal(JSON.parse(await readFile(registryManifest, "utf8")).version, releasedVersion);
  assert.ok(registryManifest.startsWith(join(root, "node_modules") + sep));
  const requireFromWeb = createRequire(manifestPath);
  const installedLint = requireFromWeb.resolve(lintExport);
  const installedChecker = requireFromWeb.resolve(typeExport);
  for (const entry of [installedLint, installedChecker]) assert.ok(entry.startsWith(dirname(registryManifest) + sep), entry);
  diagnostic({ registryManifest, installedLint, installedChecker, integrity: releasedIntegrity, lockSha256: sha256(lock) });
  await run("released generated lint", "pnpm", ["run", "lint"], root);
  const [, lintPath, specifier, lintSource] = lintProbes[0];
  await withSources(web, { [lintPath]: lintSource + "\n" }, async () => {
    const log = await run("released generated lint rejects a concrete adapter import", "pnpm", ["run", "lint"], root, 1);
    for (const evidence of [lintPath, specifier, localRule]) assert.ok(log.includes(evidence), log);
    diagnostic({ path: lintPath, exit: 1, message: log });
  });
  await probeLint(run, diagnostic, web, "released");
  await probeAdapterAllowances(run, diagnostic, web);
  await run("generated Cloudflare ambient declaration", "pnpm", ["run", "cf-typegen"], web);
  await verifyOrdinaryTypecheck(run, diagnostic, web);
  await run("released generated typecheck", "pnpm", ["run", "typecheck"], root);
  await withSources(web, lawfulTypes, () => run("released typecheck with lawful ports", "pnpm", ["run", "typecheck"], root));
  for (const probe of typeProbes) {
    await withSources(web, typeProbeSources(probe), async () => {
      const log = await run(`released typecheck refusal: ${probe.name}`, "pnpm", ["run", "typecheck"], root, 1, "stderr");
      assert.ok(log.includes(probe.path), log);
      assert.ok(log.includes("error TS98001") && log.includes(probe.origin), log);
      diagnostic({ path: probe.path, exit: 1, message: log });
    });
  }
  const compilerControl = "src/application/boundary-compiler-control.ts";
  await withSources(web, { [compilerControl]: 'export const invalid: number = "type error";\n' }, async () => {
    const log = await run("released typecheck retains full compilation", "pnpm", ["run", "typecheck"], root, 2);
    assert.ok(log.includes(compilerControl) && log.includes("error TS2322"), log);
    diagnostic({ path: compilerControl, exit: 2, message: log });
  });
  assert.equal(await readFile(manifestPath, "utf8"), manifest);
  assert.equal(await readFile(lockPath, "utf8"), lock);
}

export async function verifyPackedProviderBoundaries({ repositoryRoot, owner, root, contract, diagnostic }) {
  const web = join(root, "apps/web");
  const { run, store } = await prepareConsumer({ owner, root, contract, diagnostic }, "packed-support");
  const archive = await packStandards(run, repositoryRoot, owner);
  const { typePath } = await installPackedStandards(run, root, web, repositoryRoot, store, archive, diagnostic);
  await run("packed generated lint", "pnpm", ["run", "lint"], root);
  await probeLint(run, diagnostic, web, "packed");
  await probeAdapterAllowances(run, diagnostic, web);
  await run("packed Cloudflare ambient declaration", "pnpm", ["run", "cf-typegen"], web);
  await run("packed generated typecheck", "pnpm", ["run", "typecheck"], root);
  await verifyPackedTypecheck(run, diagnostic, web, typePath);
}
