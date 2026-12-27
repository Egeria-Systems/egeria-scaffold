import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { exactSemanticVersionPattern } from "../helpers/semantic-version.mjs";

const execFileAsync = promisify(execFile);

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);

async function pathExists(relativePath) {
  try {
    await access(resolve(repositoryRoot, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function readJson(relativePath) {
  return JSON.parse(
    await readFile(resolve(repositoryRoot, relativePath), "utf8"),
  );
}

async function listFiles(directory, baseDirectory = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const path = resolve(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await listFiles(path, baseDirectory)));
    } else {
      files.push(relative(baseDirectory, path));
    }
  }

  return files.sort();
}

async function listWorkspacePackages() {
  const { stdout } = await execFileAsync(
    "pnpm",
    ["list", "--recursive", "--depth", "-1", "--json"],
    { cwd: repositoryRoot, encoding: "utf8" },
  );

  return JSON.parse(stdout).map((workspacePackage) => ({
    name: workspacePackage.name,
    path: relative(repositoryRoot, workspacePackage.path) || ".",
    private: workspacePackage.private,
    version: workspacePackage.version,
  }));
}

test("the workspace materializes the approved private builder boundaries", async () => {
  const workspacePackages = (await listWorkspacePackages()).sort((left, right) =>
    left.path.localeCompare(right.path),
  );

  assert.deepEqual(workspacePackages, [
    {
      name: "@egeria-systems/scaffold",
      path: ".",
      private: true,
      version: "0.0.0",
    },
    {
      name: "@egeria-systems/cli",
      path: "apps/cli",
      private: true,
      version: "0.0.0",
    },
    {
      name: "@egeria-systems/builder-core",
      path: "packages/builder-core",
      private: true,
      version: "0.0.0",
    },
    {
      name: "@egeria-systems/observability",
      path: "packages/observability",
      private: false,
      version: "0.3.0",
    },
    {
      name: "@egeria-systems/standards",
      path: "packages/standards",
      private: false,
      version: "0.3.0",
    },
    {
      name: "@egeria-systems/nextjs-cloudflare-proof",
      path: "proofs/nextjs-cloudflare",
      private: true,
      version: "0.0.0",
    },
  ]);
});

test("the private package manifests expose only their approved runtime boundaries", async () => {
  assert.equal(await pathExists("apps/cli/package.json"), true);
  assert.equal(await pathExists("packages/builder-core/package.json"), true);

  const cliManifest = await readJson("apps/cli/package.json");
  const builderManifest = await readJson("packages/builder-core/package.json");
  for (const [manifest, sections] of [
    [cliManifest, { devDependencies: ["@types/node", "typescript"] }],
    [builderManifest, { dependencies: ["typescript", "yaml", "zod"], devDependencies: ["@types/node"] }],
  ]) {
    for (const [section, names] of Object.entries(sections)) {
      for (const name of names) {
        assert.equal(typeof manifest[section]?.[name], "string", name);
        assert.match(manifest[section][name], exactSemanticVersionPattern, name);
        manifest[section][name] = "<pinned-version>";
      }
    }
  }

  assert.deepEqual(cliManifest, {
    name: "@egeria-systems/cli",
    version: "0.0.0",
    private: true,
    type: "module",
    bin: {
      egeria: "./dist/index.js",
    },
    scripts: {
      build: "tsc -p tsconfig.json",
      lint:
        "pnpm --dir ../.. exec eslint apps/cli/src apps/cli/tests --max-warnings 0",
      test: "node --test tests/*.test.mjs",
      typecheck: "tsc -p tsconfig.json --noEmit",
    },
    dependencies: {
      "@egeria-systems/builder-core": "workspace:*",
    },
    devDependencies: {
      "@egeria-systems/standards": "workspace:*",
      "@types/node": "<pinned-version>",
      typescript: "<pinned-version>",
    },
  });
  assert.deepEqual(builderManifest, {
    name: "@egeria-systems/builder-core",
    version: "0.0.0",
    private: true,
    type: "module",
    exports: {
      ".": {
        types: "./dist/index.d.ts",
        import: "./dist/index.js",
      },
      "./package.json": "./package.json",
    },
    scripts: {
      build: "tsc -p tsconfig.json && node scripts/compile-content-validation.mjs",
      lint:
        "pnpm --dir ../.. exec eslint packages/builder-core/src --max-warnings 0",
      "schema:check": "node scripts/generate-json-schemas.mjs --check",
      "schema:generate": "node scripts/generate-json-schemas.mjs",
      test: "node --test tests/*.test.mjs",
      "test:generated-project":
        "node --test tests/generate-project.integration.mjs",
      "test:generated-jobs": "node --test tests/background-job-generation.integration.mjs",
      typecheck: "tsc -p tsconfig.json --noEmit",
      verify:
        "pnpm run build && pnpm run schema:check && pnpm run test && pnpm run typecheck && pnpm run lint",
    },
    dependencies: {
      typescript: "<pinned-version>",
      yaml: "<pinned-version>",
      zod: "<pinned-version>",
    },
    devDependencies: {
      "@egeria-systems/standards": "workspace:*",
      "@types/node": "<pinned-version>",
    },
  });
});

test("the private packages compile through the shared strict contract", async () => {
  const expectedCliConfig = {
    extends: "@egeria-systems/standards/typescript/strict.json",
    compilerOptions: {
      declaration: true,
      outDir: "dist",
      rootDir: "src",
      types: ["node"],
    },
    include: ["src/**/*.ts"],
  };

  assert.equal(
    await pathExists("apps/cli/tsconfig.json"),
    true,
    "the CLI must consume the shared strict TypeScript API",
  );
  assert.equal(
    await pathExists("packages/builder-core/tsconfig.json"),
    true,
    "builder-core must consume the shared strict TypeScript API",
  );
  assert.deepEqual(await readJson("apps/cli/tsconfig.json"), expectedCliConfig);
  assert.deepEqual(
    await readJson("packages/builder-core/tsconfig.json"),
    expectedCliConfig,
  );
});

test("the root copy lint covers integration presentation templates", async () => {
  const rootManifest = await readJson("package.json");
  assert.match(
    rootManifest.scripts["check:copy-externalization"],
    /templates\/\*\*\/src\/integrations\/\*\*\/\*\.tsx/u,
  );

  const rootEslintConfiguration = await import(
    pathToFileURL(resolve(repositoryRoot, "eslint.config.mjs"))
  );
  const copyConfiguration = rootEslintConfiguration.default.find(
    ({ name }) =>
      name === "@egeria-systems/standards/copy-externalization",
  );
  assert.notEqual(copyConfiguration, undefined);
  assert.ok(
    copyConfiguration.files.includes(
      "packages/builder-core/templates/**/src/integrations/**/*.tsx",
    ),
  );
});

test("the CLI is a thin command adapter while builder-core owns generation and lifecycle execution", async () => {
  const expectedEntry = `#!/usr/bin/env node

import { runCli } from "./run-cli.js";

process.exitCode = await runCli(process.argv.slice(2), {
  write: (value) => process.stdout.write(\`\${value}\\n\`),
  writeError: (value) => process.stderr.write(\`\${value}\\n\`),
});
`;

  assert.deepEqual(
    await listFiles(resolve(repositoryRoot, "apps/cli/src")),
    ["arguments.ts", "index.ts", "run-cli.ts"],
  );
  assert.equal(
    await readFile(resolve(repositoryRoot, "apps/cli/src/index.ts"), "utf8"),
    expectedEntry,
  );

  const builderCoreSourceFiles = await listFiles(
    resolve(repositoryRoot, "packages/builder-core/src"),
  );

  assert.deepEqual(
    builderCoreSourceFiles,
    [
      "catalog/capability-catalog.ts",
      "catalog/verified-package-versions.ts",
      "certification/capability-certification.ts",
      "contracts/capability.ts",
      "contracts/certification.ts",
      "contracts/generation-verification.ts",
      "contracts/identifiers.ts",
      "contracts/job-removal-evidence.ts",
      "contracts/json-schemas.ts",
      "contracts/migration.ts",
      "contracts/persistence-removal-evidence.ts",
      "contracts/profile.ts",
      "contracts/project.ts",
      "contracts/result.ts",
      "contracts/state.ts",
      "contracts/surface-target.ts",
      "diagnostics/diff-project.ts",
      "diagnostics/doctor.ts",
      "diagnostics/project-inspection.ts",
      "generation/builder-state-surfaces.ts",
      "generation/recipe-lockfile-versions.ts",
      "generation/recipe-lockfiles.ts",
      "generation/render-skeleton.ts",
      "generation/render-template.ts",
      "generation/source-tree-safety.ts",
      "generation/template-catalog.ts",
      "generation/verify-generated-project.ts",
      "generation/write-generated-project.ts",
      "index.ts",
      "inference/evaluate-probe.ts",
      "inference/infer-repository.ts",
      "lifecycle/app-profile-transition.ts",
      "lifecycle/app-transition-content-validation.ts",
      "lifecycle/app-transition-visual-admission.cjs",
      "lifecycle/apply-capability-addition.ts",
      "lifecycle/apply-capability-removal.ts",
      "lifecycle/apply-profile-transition.ts",
      "lifecycle/atomic-file-change-writer.ts",
      "lifecycle/capability-addition-writer.ts",
      "lifecycle/capability-removal-file-operation-protocol.ts",
      "lifecycle/capability-removal-file-operation.ts",
      "lifecycle/capability-removal-reference-guard.ts",
      "lifecycle/capability-removal-writer.ts",
      "lifecycle/git-worktree-inspection.ts",
      "lifecycle/lifecycle-control-persistence.ts",
      "lifecycle/lifecycle-control-snapshot.ts",
      "lifecycle/plan-capability-addition.ts",
      "lifecycle/plan-capability-removal.ts",
      "lifecycle/plan-profile-transition.ts",
      "lifecycle/prepare-capability-dependency-change.ts",
      "lifecycle/profile-transition-writer.ts",
      "lifecycle/review-job-removal-evidence.ts",
      "lifecycle/review-persistence-removal-evidence.ts",
      "lifecycle/supported-profile-transitions.ts",
      "manifest/create-installed-manifest.ts",
      "ownership/fingerprint.ts",
      "ownership/materialize-surfaces.ts",
      "profiles/profile-recipes.ts",
      "repository/cache-reader.ts",
      "repository/repository-reader.ts",
      "resolution/resolve-capabilities.ts",
      "serialization/canonical-json.ts",
      "state/codecs.ts",
    ],
  );
  assert.deepEqual(
    await listFiles(resolve(repositoryRoot, "packages/builder-core/templates")),
    [
      "analytics/application-environments/apps/web/app/layout.tsx",
      "analytics/application-environments/apps/web/content/en-CA/analytics.yaml",
      "analytics/application-environments/apps/web/content/fr-CA/analytics.yaml",
      "analytics/application-environments/apps/web/next.booking.ts",
      "analytics/application-environments/apps/web/next.config.ts",
      "analytics/application-environments/apps/web/next.contact-booking.ts",
      "analytics/application-environments/apps/web/next.contact.ts",
      "analytics/application-environments/apps/web/scripts/check-application-environment.booking.mjs",
      "analytics/application-environments/apps/web/scripts/check-application-environment.contact-booking.mjs",
      "analytics/application-environments/apps/web/scripts/check-application-environment.contact.mjs",
      "analytics/application-environments/apps/web/scripts/check-application-environment.mjs",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-configuration.ts",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-consent-state.ts",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-consent.tsx",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-content.ts",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-provider-contract.ts",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-runtime.ts",
      "analytics/application-environments/apps/web/src/integrations/analytics/analytics-settings.ts.template",
      "analytics/application-environments/apps/web/tests/component/analytics-consent.test.tsx",
      "analytics/application-environments/apps/web/tests/e2e/analytics-consent.spec.ts",
      "analytics/application-environments/apps/web/tests/unit/analytics-configuration.test.ts",
      "analytics/application-environments/apps/web/tests/unit/analytics-consent-state.test.ts",
      "analytics/application-environments/apps/web/tests/unit/analytics-provider-contract.test.ts",
      "analytics/application-environments/apps/web/tests/unit/analytics-runtime.test.ts",
      "analytics/application-environments/authored-notices/apps/web/tests/component/analytics-consent.test.tsx",
      "analytics/application-environments/consent-session/apps/web/src/integrations/analytics/analytics-consent.tsx",
      "analytics/application-environments/consent-session/apps/web/src/integrations/analytics/analytics-runtime.ts",
      "analytics/application-environments/consent-session/apps/web/tests/component/analytics-consent.test.tsx",
      "analytics/application-environments/consent-session/apps/web/tests/e2e/analytics-consent.spec.ts",
      "analytics/application-environments/consent-session/apps/web/tests/unit/analytics-runtime.test.ts",
      "analytics/application-environments/consent-withdrawal/apps/web/src/integrations/analytics/analytics-runtime.ts",
      "analytics/application-environments/consent-withdrawal/apps/web/tests/unit/analytics-runtime.test.ts",
      "analytics/application-environments/cookie-jar-assertions/apps/web/tests/e2e/analytics-consent.spec.ts",
      "analytics/application-environments/docs/analytics.md",
      "analytics/application-environments/multilingual/apps/web/app/layout.tsx",
      "analytics/application-environments/public-build/apps/web/app/layout.tsx",
      "analytics/application-environments/public-build/multilingual/apps/web/app/layout.tsx",
      "analytics/apps/web/app/layout.tsx",
      "analytics/apps/web/content/en-CA/analytics.yaml",
      "analytics/apps/web/content/fr-CA/analytics.yaml",
      "analytics/apps/web/src/integrations/analytics/analytics-consent-state.ts",
      "analytics/apps/web/src/integrations/analytics/analytics-consent.tsx",
      "analytics/apps/web/src/integrations/analytics/analytics-content-source.d.ts",
      "analytics/apps/web/src/integrations/analytics/analytics-content.ts",
      "analytics/apps/web/src/integrations/analytics/analytics-provider-contract.ts",
      "analytics/apps/web/src/integrations/analytics/analytics-runtime.ts",
      "analytics/apps/web/src/integrations/analytics/analytics-settings.ts.template",
      "analytics/apps/web/tests/component/analytics-consent.test.tsx",
      "analytics/apps/web/tests/e2e/analytics-consent.spec.ts",
      "analytics/apps/web/tests/unit/analytics-consent-state.test.ts",
      "analytics/apps/web/tests/unit/analytics-provider-contract.test.ts",
      "analytics/apps/web/tests/unit/analytics-runtime.test.ts",
      "analytics/docs/analytics.md",
      "analytics/multilingual/apps/web/app/layout.tsx",
      "app-foundation/application-environments/apps/web/app/api/health/route.ts",
      "app-foundation/application-environments/apps/web/docs/application-boundaries.md",
      "app-foundation/application-environments/apps/web/src/composition/server-health.ts",
      "app-foundation/application-environments/apps/web/src/delivery/health-route.ts",
      "app-foundation/application-environments/apps/web/src/infrastructure/cloudflare/application-environment.ts",
      "app-foundation/application-environments/apps/web/tests/integration/health-worker.test.ts",
      "app-foundation/application-environments/apps/web/tests/unit/health-route.test.ts",
      "app-foundation/application-environments/health-operation/apps/web/app/api/health/route.ts",
      "app-foundation/application-environments/health-operation/apps/web/src/application/health.ts",
      "app-foundation/application-environments/health-operation/apps/web/src/composition/server-health.ts",
      "app-foundation/application-environments/health-operation/apps/web/src/delivery/health-route.ts",
      "app-foundation/application-environments/health-operation/apps/web/tests/integration/health-worker.test.ts",
      "app-foundation/application-environments/health-operation/apps/web/tests/unit/health-route.test.ts",
      "app-foundation/apps/web/app/api/health/route.ts",
      "app-foundation/apps/web/docs/application-boundaries.md",
      "app-foundation/apps/web/src/application/build-information-reader.ts",
      "app-foundation/apps/web/src/application/health.ts",
      "app-foundation/apps/web/src/application/request-context.ts",
      "app-foundation/apps/web/src/composition/server-health.ts",
      "app-foundation/apps/web/src/delivery/health-route.ts",
      "app-foundation/apps/web/src/domain/build-information.ts",
      "app-foundation/apps/web/src/infrastructure/cloudflare/build-information-reader.ts",
      "app-foundation/apps/web/src/infrastructure/memory/build-information-reader.ts",
      "app-foundation/apps/web/tests/integration/health-worker.test.ts",
      "app-foundation/apps/web/tests/unit/build-information.test.ts",
      "app-foundation/apps/web/tests/unit/cloudflare-build-information-reader.test.ts",
      "app-foundation/apps/web/tests/unit/health-route.test.ts",
      "app-foundation/apps/web/tests/unit/health.test.ts",
      "app-foundation/apps/web/tests/unit/request-context.test.ts",
      "app-foundation/apps/web/vitest.cloudflare.config.ts",
      "application-persistence/.github/workflows/migrate-application-database.yml.template",
      "application-persistence/application-environments/.github/workflows/migrate-application-database.yml.template",
      "application-persistence/application-environments/apps/web/src/configuration/application-database.ts",
      "application-persistence/application-environments/apps/web/tests/bindings/application-persistence.test.ts",
      "application-persistence/application-environments/apps/web/tests/bindings/fixtures/worker.ts",
      "application-persistence/application-environments/apps/web/tests/unit/application-database-environment.test.ts",
      "application-persistence/application-environments/docs/application-persistence.md",
      "application-persistence/application-environments/target-validation/apps/web/src/configuration/application-database.ts",
      "application-persistence/application-environments/target-validation/apps/web/tests/bindings/application-persistence.test.ts",
      "application-persistence/application-environments/target-validation/apps/web/tests/bindings/fixtures/worker.ts",
      "application-persistence/application-environments/target-validation/apps/web/tests/unit/application-database-environment.test.ts",
      "application-persistence/application-environments/target-validation/docs/application-persistence.md",
      "application-persistence/apps/web/drizzle.config.ts",
      "application-persistence/apps/web/src/infrastructure/persistence/schema.ts",
      "application-persistence/apps/web/tests/bindings/application-persistence.test.ts",
      "application-persistence/apps/web/tests/bindings/fixtures/migrations/0000_persistence_fixture.sql",
      "application-persistence/apps/web/tests/bindings/fixtures/migrations/0001_persistence_fixture_index.sql",
      "application-persistence/apps/web/tests/bindings/fixtures/schema.ts",
      "application-persistence/apps/web/tests/bindings/fixtures/worker.ts",
      "application-persistence/docs/application-persistence.md",
      "background-job-delivery/application-environments/apps/web/src/application/job-delivery.ts",
      "background-job-delivery/application-environments/apps/web/src/application/job-handlers.ts",
      "background-job-delivery/application-environments/apps/web/src/composition/job-handler-composition.ts",
      "background-job-delivery/application-environments/apps/web/src/composition/server-jobs.ts",
      "background-job-delivery/application-environments/apps/web/src/infrastructure/cloudflare/job-delivery.ts",
      "background-job-delivery/application-environments/apps/web/src/infrastructure/memory/job-delivery.ts",
      "background-job-delivery/application-environments/apps/web/tests/integration/fixtures/job-worker.mjs",
      "background-job-delivery/application-environments/apps/web/tests/integration/job-worker.test.ts",
      "background-job-delivery/application-environments/apps/web/tests/unit/job-delivery.test.ts",
      "background-job-delivery/application-environments/apps/web/tests/unit/job-handler-composition.test.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/src/application/job-delivery.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/src/infrastructure/cloudflare/job-delivery.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/src/infrastructure/memory/job-delivery.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/tests/integration/fixtures/job-worker.mjs",
      "background-job-delivery/application-environments/checked-attempt/apps/web/tests/integration/job-worker.test.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/tests/unit/job-delivery.test.ts",
      "background-job-delivery/application-environments/checked-attempt/apps/web/tests/unit/job-handler-composition.test.ts",
      "background-job-delivery/application-environments/checked-attempt/docs/background-job-delivery.md",
      "background-job-delivery/application-environments/docs/background-job-delivery.md",
      "background-job-delivery/apps/web/src/application/job-delivery.ts",
      "background-job-delivery/apps/web/src/application/job-handlers.ts",
      "background-job-delivery/apps/web/src/composition/server-jobs.ts",
      "background-job-delivery/apps/web/src/infrastructure/cloudflare/job-delivery.ts",
      "background-job-delivery/apps/web/src/infrastructure/memory/job-delivery.ts",
      "background-job-delivery/apps/web/tests/integration/fixtures/job-worker.mjs",
      "background-job-delivery/apps/web/tests/integration/job-worker.test.ts",
      "background-job-delivery/apps/web/tests/unit/job-delivery.test.ts",
      "background-job-delivery/docs/background-job-delivery.md",
      "background-job-delivery/operations/apps/web/scripts/job-operator.mjs",
      "background-job-delivery/operations/apps/web/src/infrastructure/cloudflare/job-operations.ts",
      "background-job-delivery/operations/apps/web/tests/integration/fixtures/job-worker.mjs",
      "background-job-delivery/operations/apps/web/tests/integration/job-worker.test.ts",
      "background-job-delivery/operations/apps/web/tests/unit/job-operations.test.ts",
      "background-job-delivery/operations/docs/background-job-delivery.md",
      "booking-calendly/application-environments/apps/web/content/en-CA/booking-calendly.yaml",
      "booking-calendly/application-environments/apps/web/content/fr-CA/booking-calendly.yaml",
      "booking-calendly/application-environments/apps/web/next.config.ts",
      "booking-calendly/application-environments/apps/web/next.contact.ts",
      "booking-calendly/application-environments/apps/web/scripts/check-application-environment.contact.mjs",
      "booking-calendly/application-environments/apps/web/scripts/check-application-environment.mjs",
      "booking-calendly/application-environments/apps/web/src/integrations/booking-calendly/booking-content.ts",
      "booking-calendly/application-environments/apps/web/src/integrations/booking-calendly/booking-settings.ts.template",
      "booking-calendly/application-environments/apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
      "booking-calendly/application-environments/apps/web/tests/component/booking-availability.test.tsx",
      "booking-calendly/application-environments/apps/web/tests/e2e/calendly-booking.spec.ts",
      "booking-calendly/application-environments/apps/web/tests/unit/booking-configuration.test.ts",
      "booking-calendly/application-environments/authored-fallback/apps/web/tests/e2e/calendly-booking.spec.ts",
      "booking-calendly/application-environments/docs/booking-calendly.md",
      "booking-calendly/application-environments/public-content-and-routing/apps/web/content/fr-CA/booking-calendly.yaml",
      "booking-calendly/apps/web/app/page.tsx",
      "booking-calendly/apps/web/content/en-CA/booking-calendly.yaml",
      "booking-calendly/apps/web/src/integrations/booking-calendly/booking-content.ts",
      "booking-calendly/apps/web/src/integrations/booking-calendly/booking-settings.ts.template",
      "booking-calendly/apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
      "booking-calendly/apps/web/tests/e2e/calendly-booking.spec.ts",
      "common/.github/workflows/deploy.yml.template",
      "common/.github/workflows/quality.yml.template",
      "common/.gitignore.template",
      "common/.nvmrc",
      "common/AGENTS.md.template",
      "common/README.md.template",
      "common/application-environments/.github/workflows/deploy.yml.template",
    "common/application-environments/README.md.template",
      "common/application-environments/apps/web/AGENTS.md.template",
      "common/application-environments/apps/web/app/layout.tsx",
      "common/application-environments/apps/web/next.config.ts",
      "common/application-environments/apps/web/playwright.config.shared.ts",
      "common/application-environments/apps/web/playwright.deployed.config.ts",
      "common/application-environments/apps/web/playwright.dev.config.ts",
      "common/application-environments/apps/web/playwright.preview.config.ts",
      "common/application-environments/apps/web/playwright.transport.config.ts",
      "common/application-environments/apps/web/scripts/browser-development-server.ts",
      "common/application-environments/apps/web/scripts/check-deployment-protection.mjs",
      "common/application-environments/apps/web/scripts/check-prepared-artifact.mjs",
      "common/application-environments/apps/web/scripts/prepare-ci-git.sh",
      "common/application-environments/apps/web/src/configuration/application-build.ts",
      "common/application-environments/apps/web/src/configuration/document-metadata.ts",
      "common/application-environments/apps/web/src/configuration/public-build.ts.template",
      "common/application-environments/apps/web/src/configuration/site-origin.ts",
      "common/application-environments/apps/web/src/infrastructure/cloudflare/observability-context.ts",
      "common/application-environments/apps/web/src/infrastructure/observability/browser-reporter.ts",
      "common/application-environments/apps/web/src/infrastructure/observability/server-reporter.ts",
      "common/application-environments/apps/web/tests/e2e/application-test.ts",
      "common/application-environments/apps/web/tests/e2e/application-transport.ts",
      "common/application-environments/apps/web/tests/e2e/site-quality.spec.ts",
      "common/application-environments/apps/web/tests/scripts/deployment-protection.test.mjs",
      "common/application-environments/apps/web/tests/scripts/prepared-artifact.test.mjs",
      "common/application-environments/apps/web/tests/transport/application-transport.spec.ts",
      "common/application-environments/apps/web/tests/unit/application-build.test.ts",
      "common/application-environments/apps/web/tests/unit/observability-environment.test.ts",
      "common/application-environments/apps/web/tests/unit/site-origin.test.ts",
      "common/application-environments/apps/web/wrangler.jsonc.template",
      "common/application-environments/docs/observability.md",
      "common/application-environments/observability-transport/apps/web/src/infrastructure/observability/server-reporter.ts",
      "common/application-environments/observability-transport/apps/web/tests/unit/observability-environment.test.ts",
      "common/application-environments/public-build/apps/web/app/layout.tsx",
      "common/application-environments/public-build/apps/web/next.config.ts.template",
      "common/application-environments/public-build/apps/web/scripts/check-application-environment.mjs",
      "common/application-environments/released-standards/apps/web/eslint.config.mjs",
      "common/application-environments/released-standards/apps/web/scripts/check-application-boundaries.mjs",
      "common/application-environments/retained-sections/apps/web/AGENTS.md.template",
      "common/application-environments/retained-sections/apps/web/src/content/content-schema.ts",
      "common/application-environments/retained-sections/apps/web/src/sections/section-registry.tsx",
      "common/apps/web/AGENTS.md.template",
      "common/apps/web/app/api/observability/route.ts",
      "common/apps/web/app/error.tsx",
      "common/apps/web/app/global-error.tsx",
      "common/apps/web/app/globals.css",
      "common/apps/web/app/layout.tsx",
      "common/apps/web/app/page.tsx",
      "common/apps/web/content/content.config.yaml",
      "common/apps/web/content/en-CA/observability.yaml",
      "common/apps/web/eslint.config.mjs",
      "common/apps/web/instrumentation-client.ts",
      "common/apps/web/instrumentation.ts",
      "common/apps/web/next.config.ts",
      "common/apps/web/open-next.config.ts",
      "common/apps/web/playwright.config.shared.ts",
      "common/apps/web/playwright.deployed.config.ts",
      "common/apps/web/playwright.dev.config.ts",
      "common/apps/web/playwright.preview.config.ts",
      "common/apps/web/playwright.visual.config.ts",
      "common/apps/web/postcss.config.mjs",
      "common/apps/web/scripts/check-application-environment.mjs",
      "common/apps/web/src/configuration/application-environment.ts",
      "common/apps/web/src/content/content-schema.ts",
      "common/apps/web/src/content/content-source.d.ts",
      "common/apps/web/src/content/read-content.ts",
      "common/apps/web/src/infrastructure/cloudflare/observability-context.ts",
      "common/apps/web/src/infrastructure/observability/browser-reporter.ts",
      "common/apps/web/src/infrastructure/observability/error-copy.ts",
      "common/apps/web/src/infrastructure/observability/installed-capability.ts",
      "common/apps/web/src/infrastructure/observability/server-reporter.ts",
      "common/apps/web/src/infrastructure/observability/web-vitals-reporter.tsx",
      "common/apps/web/src/presentation/content-page.tsx",
      "common/apps/web/src/presentation/error-fallback.tsx",
      "common/apps/web/src/sections/section-registry.tsx",
      "common/apps/web/tests/component/content-page.test.tsx",
      "common/apps/web/tests/e2e/site-quality.spec.ts",
      "common/apps/web/tests/unit/application-environment.test.ts",
      "common/apps/web/tests/unit/content-schema.test.ts",
      "common/apps/web/tests/visual/home-visual.spec.ts",
      "common/apps/web/tsconfig.json",
      "common/apps/web/vitest.config.ts",
      "common/apps/web/wrangler.jsonc.template",
      "common/dependency-security/patches/glob-unbundled-entries.patch",
      "common/dependency-security/pnpm-workspace.yaml",
      "common/dependency-security/retained-cross-spawn-7.1.0/pnpm-workspace.yaml",
      "common/dependency-security/retained-semver-6.3.1-7.8.5/pnpm-workspace.yaml",
      "common/dependency-security/retained-transitives/pnpm-workspace.yaml",
      "common/docs/environments.md",
      "common/literal-lint-roots/patches/next-eslint-plugin-next.patch",
      "common/package.json.template",
      "common/vitest-five/apps/web/package.json.template",
      "common/vitest-five/apps/web/tests/setup/component.ts",
      "contact-form-web3forms/application-environments/apps/web/app/layout.analytics.tsx",
      "contact-form-web3forms/application-environments/apps/web/app/layout.multilingual-analytics.tsx",
      "contact-form-web3forms/application-environments/apps/web/app/layout.multilingual.tsx",
      "contact-form-web3forms/application-environments/apps/web/app/layout.tsx",
      "contact-form-web3forms/application-environments/apps/web/content/en-CA/contact-form-web3forms.yaml",
      "contact-form-web3forms/application-environments/apps/web/content/fr-CA/contact-form-web3forms.yaml",
      "contact-form-web3forms/application-environments/apps/web/next.config.ts",
      "contact-form-web3forms/application-environments/apps/web/scripts/check-application-environment.mjs",
      "contact-form-web3forms/application-environments/apps/web/src/integrations/contact-form-web3forms/contact-content.ts",
      "contact-form-web3forms/application-environments/apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx",
      "contact-form-web3forms/application-environments/apps/web/src/integrations/contact-form-web3forms/contact-settings.ts",
      "contact-form-web3forms/application-environments/apps/web/tests/component/contact-availability.test.tsx",
      "contact-form-web3forms/application-environments/apps/web/tests/component/web3forms-contact.test.tsx",
      "contact-form-web3forms/application-environments/apps/web/tests/e2e/web3forms-contact.spec.ts",
      "contact-form-web3forms/application-environments/apps/web/tests/unit/contact-configuration.test.ts",
      "contact-form-web3forms/application-environments/authored-wording/apps/web/tests/e2e/web3forms-contact.spec.ts",
      "contact-form-web3forms/application-environments/docs/contact-form-web3forms.md",
      "contact-form-web3forms/application-environments/public-build/apps/web/app/layout.analytics.tsx",
      "contact-form-web3forms/application-environments/public-build/apps/web/app/layout.multilingual-analytics.tsx",
      "contact-form-web3forms/application-environments/public-build/apps/web/app/layout.multilingual.tsx",
      "contact-form-web3forms/application-environments/public-build/apps/web/app/layout.tsx",
      "contact-form-web3forms/apps/web/app/layout.analytics.tsx",
      "contact-form-web3forms/apps/web/app/layout.multilingual-analytics.tsx",
      "contact-form-web3forms/apps/web/app/layout.multilingual.tsx",
      "contact-form-web3forms/apps/web/app/layout.tsx",
      "contact-form-web3forms/apps/web/content/en-CA/contact-form-web3forms.yaml",
      "contact-form-web3forms/apps/web/content/fr-CA/contact-form-web3forms.yaml",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-content-source.d.ts",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-content.ts",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-form.tsx",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/contact-settings.ts.template",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/hcaptcha.tsx",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/submit-contact.ts",
      "contact-form-web3forms/apps/web/src/integrations/contact-form-web3forms/web3forms-contact.tsx",
      "contact-form-web3forms/apps/web/tests/component/web3forms-contact.test.tsx",
      "contact-form-web3forms/apps/web/tests/e2e/web3forms-contact.spec.ts",
      "contact-form-web3forms/apps/web/tests/unit/web3forms-contact.test.ts",
      "contact-form-web3forms/docs/contact-form-web3forms.md",
      "deployment-cloudflare/application-persistence/.github/workflows/deploy.yml.template",
      "deployment-cloudflare/application-persistence/application-environments/.github/workflows/deploy.yml.template",
      "deployment-cloudflare/application-persistence/application-environments/apps/web/scripts/check-application-database.mjs.template",
      "deployment-cloudflare/application-persistence/application-environments/apps/web/wrangler.jsonc.template",
      "deployment-cloudflare/application-persistence/apps/web/scripts/check-application-database.mjs.template",
      "deployment-cloudflare/application-persistence/apps/web/wrangler.jsonc.template",
      "deployment-cloudflare/apps/web/vitest.bindings.config.ts",
      "deployment-cloudflare/background-job-delivery/.github/workflows/deploy.persistence.yml.template",
      "deployment-cloudflare/background-job-delivery/.github/workflows/deploy.yml.template",
      "deployment-cloudflare/background-job-delivery/application-environments/.github/workflows/deploy.persistence.yml.template",
      "deployment-cloudflare/background-job-delivery/application-environments/.github/workflows/deploy.yml.template",
      "deployment-cloudflare/background-job-delivery/application-environments/apps/web/scripts/check-job-delivery.mjs",
      "deployment-cloudflare/background-job-delivery/application-environments/apps/web/worker.mjs",
      "deployment-cloudflare/background-job-delivery/application-environments/apps/web/wrangler.jsonc.template",
      "deployment-cloudflare/background-job-delivery/application-environments/apps/web/wrangler.persistence.jsonc.template",
      "deployment-cloudflare/background-job-delivery/apps/web/scripts/check-job-delivery.mjs",
      "deployment-cloudflare/background-job-delivery/apps/web/worker.mjs",
      "deployment-cloudflare/background-job-delivery/apps/web/wrangler.jsonc.template",
      "deployment-cloudflare/background-job-delivery/apps/web/wrangler.persistence.jsonc.template",
      "multilingual/application-environments/apps/web/app/[locale]/[[...segments]]/page.tsx",
      "multilingual/application-environments/apps/web/app/layout.tsx",
      "multilingual/application-environments/apps/web/src/i18n/localized-content.ts",
      "multilingual/application-environments/apps/web/src/integrations/booking/localized-booking.calendly.tsx",
      "multilingual/application-environments/apps/web/tests/component/multilingual-page.test.tsx",
      "multilingual/application-environments/apps/web/tests/e2e/multilingual-routing.spec.ts",
      "multilingual/application-environments/apps/web/tests/unit/localized-content.test.ts",
      "multilingual/application-environments/localized-navigation/apps/web/src/i18n/localized-content.ts",
      "multilingual/application-environments/localized-navigation/apps/web/tests/unit/localized-content.test.ts",
      "multilingual/application-environments/public-build/apps/web/app/layout.tsx",
      "multilingual/application-environments/public-content-and-routing/apps/web/app/[locale]/[[...segments]]/page.tsx",
      "multilingual/application-environments/public-content-and-routing/apps/web/app/global-error.tsx",
      "multilingual/application-environments/public-content-and-routing/apps/web/src/i18n/localized-content.ts",
      "multilingual/application-environments/public-content-and-routing/apps/web/src/integrations/booking/localized-booking.calendly.tsx",
      "multilingual/application-environments/public-content-and-routing/apps/web/src/integrations/booking/localized-booking.stub.tsx",
      "multilingual/application-environments/public-content-and-routing/apps/web/tests/unit/localized-content.test.ts",
      "multilingual/application-environments/public-content-and-routing/docs/multilingual.md",
      "multilingual/application-environments/retained-routing-specification/site/apps/web/tests/e2e/site-routing.spec.ts.template",
      "multilingual/application-environments/site/apps/web/tests/e2e/site-routing.spec.ts.template",
      "multilingual/apps/web/app/[locale]/[[...segments]]/page.tsx",
      "multilingual/apps/web/app/[locale]/layout.tsx",
      "multilingual/apps/web/app/[locale]/not-found.tsx",
      "multilingual/apps/web/app/error.tsx",
      "multilingual/apps/web/app/layout.tsx",
      "multilingual/apps/web/middleware.ts",
      "multilingual/apps/web/src/i18n/locale.ts",
      "multilingual/apps/web/src/i18n/localized-content.ts",
      "multilingual/apps/web/src/i18n/read-localized-content.ts",
      "multilingual/apps/web/src/integrations/booking/localized-booking.calendly.tsx",
      "multilingual/apps/web/src/integrations/booking/localized-booking.stub.tsx",
      "multilingual/apps/web/src/presentation/localized-page.tsx",
      "multilingual/apps/web/tests/component/multilingual-page.test.tsx",
      "multilingual/apps/web/tests/e2e/multilingual-routing.spec.ts",
      "multilingual/apps/web/tests/unit/locale.test.ts",
      "multilingual/apps/web/tests/unit/localized-content.test.ts",
      "multilingual/apps/web/tests/visual/home-visual.spec.ts",
      "multilingual/docs/multilingual.md",
      "multilingual/portfolio/application-environments/public-content-and-routing/apps/web/content/en-CA/localized-content.yaml.template",
      "multilingual/portfolio/application-environments/public-content-and-routing/apps/web/content/fr-CA/localized-content.yaml.template",
      "multilingual/portfolio/apps/web/content/en-CA/localized-content.yaml.template",
      "multilingual/portfolio/apps/web/content/fr-CA/localized-content.yaml.template",
      "multilingual/portfolio/apps/web/src/i18n/localized-profile.ts",
      "multilingual/site/application-environments/public-content-and-routing/apps/web/content/en-CA/localized-content.yaml.template",
      "multilingual/site/application-environments/public-content-and-routing/apps/web/content/fr-CA/localized-content.yaml.template",
      "multilingual/site/application-environments/public-content-and-routing/apps/web/src/i18n/localized-profile.ts",
      "multilingual/site/apps/web/app/sitemap.ts",
      "multilingual/site/apps/web/content/en-CA/localized-content.yaml.template",
      "multilingual/site/apps/web/content/fr-CA/localized-content.yaml.template",
      "multilingual/site/apps/web/src/i18n/localized-profile.ts",
      "multilingual/site/apps/web/tests/e2e/site-routing.spec.ts.template",
      "portfolio/apps/web/content/en-CA/long-form/introduction.md.template",
      "portfolio/apps/web/content/en-CA/site.yaml.template",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/app-transition-home-desktop-chromium-linux.png",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/app-transition-home-mobile-chromium-linux.png",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/app-transition-multilingual-home-desktop-chromium-linux.png",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/app-transition-multilingual-home-mobile-chromium-linux.png",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
      "portfolio/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
      "site/application-environments/apps/web/app/about/production-page.tsx",
      "site/application-environments/apps/web/app/robots.ts",
      "site/application-environments/apps/web/app/work/featured/page.tsx",
      "site/application-environments/apps/web/src/routing/read-routing-content.ts",
      "site/application-environments/apps/web/src/routing/routing-content-schema.ts",
      "site/application-environments/apps/web/tests/e2e/site-routing.spec.ts.template",
      "site/application-environments/apps/web/tests/unit/routing-content.test.ts",
      "site/application-environments/public-content-and-routing/apps/web/app/sitemap.ts",
      "site/application-environments/public-content-and-routing/apps/web/src/routing/routing-content-schema.ts",
      "site/application-environments/public-content-and-routing/apps/web/tests/unit/routing-content.test.ts",
      "site/application-environments/retained-routing-specification/apps/web/tests/e2e/site-routing.spec.ts.template",
      "site/apps/web/app/about/page.tsx",
      "site/apps/web/app/about/production-page.tsx",
      "site/apps/web/app/not-found.tsx",
      "site/apps/web/app/page-with-booking.tsx",
      "site/apps/web/app/page.tsx",
      "site/apps/web/app/robots.ts",
      "site/apps/web/app/sitemap.ts",
      "site/apps/web/app/work/error.tsx",
      "site/apps/web/app/work/featured/page.tsx",
      "site/apps/web/app/work/page.tsx",
      "site/apps/web/content/en-CA/about.production.yaml.template",
      "site/apps/web/content/en-CA/about.yaml.template",
      "site/apps/web/content/en-CA/long-form/introduction.md.template",
      "site/apps/web/content/en-CA/not-found.yaml.template",
      "site/apps/web/content/en-CA/routing.yaml",
      "site/apps/web/content/en-CA/site.production.yaml.template",
      "site/apps/web/content/en-CA/site.yaml.template",
      "site/apps/web/content/en-CA/work-featured.yaml.template",
      "site/apps/web/src/routing/read-routing-content.ts",
      "site/apps/web/src/routing/routing-content-schema.ts",
      "site/apps/web/src/routing/site-page.tsx",
      "site/apps/web/tests/component/site-page.test.tsx",
      "site/apps/web/tests/e2e/site-routing.spec.ts.template",
      "site/apps/web/tests/unit/routing-content.test.ts",
      "site/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
      "site/apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
      "standards/application-persistence/.github/workflows/quality.yml.template",
      "transactional-email-resend/application-environments/apps/web/src/composition/server-transactional-email.ts",
      "transactional-email-resend/application-environments/apps/web/src/infrastructure/observability/transactional-email-events.ts",
      "transactional-email-resend/application-environments/apps/web/src/infrastructure/resend/transactional-email-sender.ts",
      "transactional-email-resend/application-environments/apps/web/tests/unit/resend-transactional-email-sender.test.ts",
      "transactional-email-resend/application-environments/apps/web/tests/unit/server-transactional-email.test.ts",
      "transactional-email-resend/application-environments/apps/web/tests/unit/transactional-email-events.test.ts",
      "transactional-email-resend/application-environments/docs/transactional-email.md",
      "transactional-email-resend/application-environments/resend-transport/apps/web/src/infrastructure/resend/transactional-email-sender.ts",
      "transactional-email-resend/application-environments/resend-transport/apps/web/tests/unit/resend-transactional-email-sender.test.ts",
      "transactional-email-resend/apps/web/src/application/transactional-email-sender.ts",
      "transactional-email-resend/apps/web/src/composition/server-transactional-email.ts",
      "transactional-email-resend/apps/web/src/infrastructure/cloudflare/transactional-email-configuration.ts",
      "transactional-email-resend/apps/web/src/infrastructure/observability/transactional-email-events.ts",
      "transactional-email-resend/apps/web/src/infrastructure/resend/transactional-email-sender.ts",
      "transactional-email-resend/apps/web/tests/unit/resend-transactional-email-sender.test.ts",
      "transactional-email-resend/apps/web/tests/unit/server-transactional-email.test.ts",
      "transactional-email-resend/apps/web/tests/unit/transactional-email-events.test.ts",
      "transactional-email-resend/docs/transactional-email.md",
    ],
  );
});

test("builder-core direct consumers describe the private generation boundary", async () => {
  const cliInstructions = await readFile(
    resolve(repositoryRoot, "apps/cli/AGENTS.md"),
    "utf8",
  );
  const cliReadme = await readFile(
    resolve(repositoryRoot, "apps/cli/README.md"),
    "utf8",
  );
  const builderInstructions = await readFile(
    resolve(repositoryRoot, "packages/builder-core/AGENTS.md"),
    "utf8",
  );
  const builderReadme = await readFile(
    resolve(repositoryRoot, "packages/builder-core/README.md"),
    "utf8",
  );
  const packageOwnership = await readFile(
    resolve(repositoryRoot, "docs/architecture/package-ownership.md"),
    "utf8",
  );
  const rootReadme = await readFile(
    resolve(repositoryRoot, "README.md"),
    "utf8",
  );
  const enforcementMap = await readFile(
    resolve(repositoryRoot, "docs/architecture/enforcement-map.md"),
    "utf8",
  );

  assert.match(builderInstructions, /Keep reads fixed to explicitly declared/);
  assert.match(builderInstructions, /does not enumerate or write/);
  assert.match(builderInstructions, /Read-only diagnostics compose existing codecs, resolution, and inference/);
  assert.match(builderInstructions, /neither authorize nor perform a repository change/);
  assert.match(builderInstructions, /deterministic resolution\/rendering/);
  assert.match(builderInstructions, /Catalog entries are explicit; do not enumerate or accept a caller-supplied template root/);
  assert.match(builderInstructions, /validated externalized YAML\/Markdown copy/);
  assert.match(builderInstructions, /default generated app selects exact `app-foundation@0\.3\.0` plus `site-routing@0\.5\.0`/);
  assert.match(builderInstructions, /semantic design tokens[^\n]+owned by `section-composition`/);
  assert.match(builderInstructions, /Tailwind CSS and PostCSS/);
  assert.match(builderInstructions, /Vitest Node\/jsdom/);
  assert.match(builderInstructions, /Playwright\/axe/);
  assert.match(builderInstructions, /CI runs `test:visual`[^\n]+never updates snapshots/);
  assert.match(builderInstructions, /Generation writes through an identity-recorded sibling temporary directory[\s\S]+writes state last/);
  assert.match(builderInstructions, /generation package versions builder-owned, immutable, exact/);
  assert.match(builderInstructions, /revalidates fixed-root expected content and identities before guarded replacement, exclusive installation, or deletion/);
  assert.match(builderInstructions, /portable rename/);
  assert.match(builderInstructions, /Never inherit arbitrary environment values or return child output/);
  assert.match(builderInstructions, /argument-array `execFile` calls[^\n]+bounded output\/time/);
  assert.match(builderInstructions, /clean attached linked worktree/);
  assert.match(builderInstructions, /all non-ignored untracked files/);
  assert.match(builderInstructions, /`assume-unchanged` and `skip-worktree`/);
  assert.match(builderInstructions, /absent but Git-ignored create targets/);
  assert.match(builderInstructions, /every installed application-owned surface/);
  assert.match(builderInstructions, /canonical managed-surface inventory/);
  assert.match(
    builderInstructions,
    /Git preflight and operation-specific current transactions/,
  );
  assert.match(builderInstructions, /`applyCapabilityAddition`/);
  assert.match(builderInstructions, /`applyCapabilityRemoval`/);
  assert.match(builderInstructions, /persist state last/);
  assert.match(builderInstructions, /no transform, migration, state update, or provider action/);

  assert.match(builderReadme, /1 MiB/);
  assert.match(builderReadme, /doctorRepository/);
  assert.match(builderReadme, /diffProject/);
  assert.match(builderReadme, /renderSkeleton/);
  assert.match(builderReadme, /deterministic in-memory rendering/);
  assert.match(builderReadme, /explicit allowlisted[^\n]+templates/);
  assert.match(builderReadme, /YAML 1.2/);
  assert.match(builderReadme, /Markdown with validated YAML front matter/);
  assert.match(builderReadme, /portfolio@0\.12\.0/);
  assert.match(builderReadme, /four source-registered typed section shapes/);
  assert.match(builderReadme, /Tailwind CSS and PostCSS/);
  assert.match(builderReadme, /named generated Vitest 5 unit\/component projects/);
  assert.match(builderReadme, /Playwright\/axe/);
  assert.match(builderReadme, /verify:generated-visuals/);
  assert.match(builderReadme, /generateProject/);
  assert.match(builderReadme, /previously absent destination/);
  assert.match(builderReadme, /installed state last/);
  assert.match(builderReadme, /hostile-concurrency no-clobber guarantee/);
  assert.match(builderReadme, /createPnpmGeneratedProjectVerifier/);
  assert.match(builderReadme, /Child processes receive only a narrow/);
  assert.match(builderReadme, /child output is never returned/i);
  assert.match(builderReadme, /planCapabilityAddition/);
  assert.match(builderReadme, /applyCapabilityAddition/);
  assert.match(builderReadme, /applyCapabilityRemoval/);
  assert.match(builderReadme, /planCapabilityRemoval/);

  assert.match(builderReadme, /preserve-file-and-eject/);
  assert.match(builderReadme, /CAPABILITY_NOT_INSTALLED/);
  assert.match(builderReadme, /verified-final-diff approval/);
  assert.match(builderReadme, /clean attached linked worktree/);
  assert.match(builderReadme, /all non-ignored untracked files/);
  assert.match(builderReadme, /`assume-unchanged` and `skip-worktree`/);
  assert.match(builderReadme, /absent but Git-ignored create target/);
  assert.match(builderReadme, /every installed application-owned surface/);
  assert.match(builderReadme, /canonical managed-surface inventory/);
  assert.match(builderReadme, /redacts settings and repository metadata/);
  assert.match(builderReadme, /never resets, cleans, commits, creates a branch\/worktree, auto-rolls back, or contacts a provider/);
  assert.doesNotMatch(builderReadme, /The CLI remains empty/);

  const builderIndex = await readFile(
    resolve(repositoryRoot, "packages/builder-core/src/index.ts"),
    "utf8",
  );
  const profileTransitionExecutor = await readFile(
    resolve(
      repositoryRoot,
      "packages/builder-core/src/lifecycle/apply-profile-transition.ts",
    ),
    "utf8",
  );
  const profileTransitionWriter = await readFile(
    resolve(
      repositoryRoot,
      "packages/builder-core/src/lifecycle/profile-transition-writer.ts",
    ),
    "utf8",
  );
  assert.match(builderIndex, /apply-capability-removal\.js/);
  assert.match(builderIndex, /capability-removal-writer\.js/);
  assert.doesNotMatch(builderIndex, /plan-capability-upgrade\.js/);
  assert.match(builderIndex, /plan-profile-transition\.js/);
  assert.match(builderIndex, /supported-profile-transitions\.js/);
  assert.doesNotMatch(builderIndex, /apply-capability-upgrade\.js/);
  assert.doesNotMatch(builderIndex, /capability-upgrade-writer\.js/);
  assert.match(builderIndex, /apply-profile-transition\.js/);
  assert.match(builderIndex, /profile-transition-writer\.js/);
  assert.match(builderReadme, /Capability upgrades, portfolio-to-site transitions, outgoing app transitions and app-foundation removal are unsupported/);
  assert.doesNotMatch(builderIndex, /lifecycle-control-persistence\.js/);
  assert.doesNotMatch(builderIndex, /lifecycle-control-snapshot\.js/);

  assert.match(
    profileTransitionExecutor,
    /export async function applyProfileTransition\(/,
  );
  assert.match(
    profileTransitionWriter,
    /export function createFileSystemProfileTransitionWriter\(/,
  );

  assert.match(builderInstructions, /`planProfileTransition`/);
  assert.match(builderInstructions, /`applyProfileTransition`/);
  assert.match(builderInstructions, /text and byte reads at 1 MiB/);

  assert.match(builderReadme, /planProfileTransition/);
  assert.match(builderReadme, /applyProfileTransition/);
  assert.match(builderReadme, /createFileSystemProfileTransitionWriter/);
  assert.match(builderReadme, /Portfolio execution remains closed until exact environment visual acceptance/);
  assert.match(
    builderReadme,
    /Capability upgrades, portfolio-to-site transitions, outgoing app transitions and app-foundation removal are unsupported/,
  );
  assert.match(
    builderReadme,
    /Application accepts only that exact fingerprint[\s\S]+verifies a VCS-metadata-free separate copy[\s\S]+pending-add inference[\s\S]+appends one successful migration record[\s\S]+persists state last[\s\S]+final state\/inference[\s\S]+final awaited check/,
  );
  assert.match(cliInstructions, /ten exact commands/);
  assert.match(cliInstructions, /`plan-add` remains read-only/);
  assert.match(cliInstructions, /`apply-add` is limited/);
  assert.match(cliInstructions, /`plan-remove` remains read-only/);
  assert.match(cliInstructions, /`apply-remove` is the exact current removal command/);
  assert.match(cliInstructions, /exact `plan-remove` fingerprint/);

  assert.match(cliInstructions, /`plan-profile-transition` remains read-only/);
  assert.match(cliInstructions, /`apply-profile-transition` accepts exactly/);
  assert.match(
    cliInstructions,
    /`plan-profile-transition`[^\n]+`--directory`[^\n]+`--to-profile <site\|app>`[^\n]+no[^\n]+`--from-profile`/,
  );

  assert.match(cliInstructions, /modified[^\n]+application-owned[^\n]+preserv[^\n]+eject/);
  assert.match(cliInstructions, /remain read-only/);
  assert.match(cliInstructions, /Add no generic capability list, overwrite, Git mutation, deployment, publication or provider behavior/);
  assert.match(cliReadme, /ten exact commands/);
  assert.match(cliReadme, /`apply-add` accepts/);
  assert.match(cliReadme, /`plan-remove` is also read-only/);
  assert.match(cliReadme, /`apply-remove --directory/);

  assert.match(
    cliReadme,
    /`plan-profile-transition --directory <absolute-existing-linked-worktree> --to-profile app`/,
  );
  assert.match(
    cliReadme,
    /`apply-profile-transition --directory <absolute-existing-linked-worktree> --to-profile app --approved-plan sha256:<digest>`/,
  );
  assert.match(cliReadme, /`not-required`[^\n]+recovery/);
  assert.match(cliReadme, /migration append[^\n]+state-last persistence/);
  assert.match(cliReadme, /preserve[^\n]+eject/);
  assert.match(cliReadme, /verified-final-diff approval/);
  assert.match(cliReadme, /CAPABILITY_NOT_INSTALLED/);
  assert.match(cliReadme, /clean attached linked worktree/);
  assert.match(cliReadme, /never creates the worktree or branch/);
  assert.match(cliReadme, /`assume-unchanged` and `skip-worktree`/);
  assert.match(cliReadme, /absent but ignored create targets/);
  assert.match(cliReadme, /canonical managed-surface inventory/);
  assert.match(cliReadme, /one content-safe JSON line/);
  assert.match(cliReadme, /no prompt, overwrite mode/);

  assert.match(
    packageOwnership,
    /read-only exact `booking-calendly@0\.1\.0`, `multilingual@0\.1\.0`, and `analytics@0\.1\.0` addition\/removal planning and fingerprint-gated application/,
  );
  assert.match(packageOwnership, /canonical private owner/i);
  assert.match(packageOwnership, /deterministic in-memory rendering/);
  assert.match(packageOwnership, /explicit allowlisted templates/);
  assert.match(packageOwnership, /YAML 1.2/);
  assert.match(packageOwnership, /Markdown with validated YAML front matter/);
  assert.match(packageOwnership, /strict `.egeria` codecs/);
  assert.match(packageOwnership, /fixed-root repository inference/);
  assert.match(packageOwnership, /doctorRepository/);
  assert.match(packageOwnership, /diffProject/);
  assert.match(packageOwnership, /state-last new-directory generation/);
  assert.match(packageOwnership, /portable-rename race limit/);
  assert.match(packageOwnership, /pnpm `11.28.1`/);
  assert.match(packageOwnership, /disabled Next telemetry/);
  assert.match(packageOwnership, /Exact `create`, `infer`, `doctor`, `diff`, `plan-add`, `apply-add`, `plan-remove`, `apply-remove`, `plan-profile-transition`, and `apply-profile-transition`/);
  assert.match(packageOwnership, /one-line JSON output/);
  assert.match(packageOwnership, /clean attached linked worktree/);
  assert.match(packageOwnership, /all non-ignored untracked files/);
  assert.match(packageOwnership, /`assume-unchanged` and `skip-worktree`/);
  assert.match(packageOwnership, /absent but Git-ignored create targets/);
  assert.match(packageOwnership, /every installed application-owned surface/);
  assert.match(packageOwnership, /canonical managed-surface inventory/);
  assert.match(packageOwnership, /redact settings and repository metadata/);
  assert.match(packageOwnership, /writes state last/);
  assert.match(packageOwnership, /removal planning[^\n]+read-only/);
  assert.doesNotMatch(packageOwnership, /future CLI consumer/);
  assert.match(packageOwnership, /existing-repository transformation/);
  assert.match(rootReadme, /ten commands/);
  assert.match(rootReadme, /Current add\/remove\/re-add supports contact, booking, analytics, multilingual and email/);
  assert.match(rootReadme, /clean isolated Git state, exact plan approval and state-last transaction safeguards/);
  assert.match(rootReadme, /portfolio@0\.12\.0 -> app@0\.3\.0/);
  assert.match(rootReadme, /site@0\.13\.0 -> app@0\.3\.0/);
  assert.match(rootReadme, /Capability upgrades, portfolio-to-site and outgoing app transitions have no executable edge/);
  assert.match(rootReadme, /No local result authorizes provider actions, deployment, publication or disposal/);
  assert.match(enforcementMap, /desired, installed, and inferred/);
  assert.match(enforcementMap, /read-only diagnostics/);
  assert.match(enforcementMap, /exact source and template allowlists/);
  assert.match(enforcementMap, /render-skeleton\.test\.mjs/);
  assert.match(enforcementMap, /deterministic in-memory rendering/);
  assert.match(enforcementMap, /YAML 1.2/);
  assert.match(enforcementMap, /new-directory manifest\/pre-state\/post-state agreement/);
  assert.match(enforcementMap, /state-last failure injection/);
  assert.match(enforcementMap, /public installed generated-repository/);
  assert.match(enforcementMap, /execution-time moderate advisory/);
  assert.doesNotMatch(
    packageOwnership,
    /`packages\/builder-core`[^\n]*Empty ESM ownership shell/,
  );
});

test("builder-core keeps schemas private and reserves every later-stage builder surface", async () => {
  for (const requiredDocument of [
    "apps/cli/AGENTS.md",
    "apps/cli/README.md",
    "packages/builder-core/AGENTS.md",
    "packages/builder-core/README.md",
    "docs/architecture/package-ownership.md",
  ]) {
    assert.equal(
      await pathExists(requiredDocument),
      true,
      `${requiredDocument} must define or explain its boundary`,
    );
  }

  for (const forbiddenPath of [
    ".egeria",
    "packages/project-schema",
    "apps/cli/capabilities",
    "apps/cli/generators",
    "apps/cli/migrations",
    "apps/cli/profiles",
    "apps/cli/schemas",
    "apps/cli/state",
    "apps/cli/templates",
    "packages/builder-core/capabilities",
    "packages/builder-core/generators",
    "packages/builder-core/migrations",
    "packages/builder-core/profiles",
    "packages/builder-core/state",
  ]) {
    assert.equal(
      await pathExists(forbiddenPath),
      false,
      `${forbiddenPath} belongs to a later stage`,
    );
  }

  assert.deepEqual(
    await listFiles(resolve(repositoryRoot, "packages/builder-core/schemas")),
    [
      "capability.schema.json",
      "certification-registry.schema.json",
      "migration-record.schema.json",
      "profile.schema.json",
      "project.schema.json",
      "state.schema.json",
    ],
  );
});
