import {
  backgroundJobDeliveryVersions,
  capabilityDescriptorSchema,
  deploymentAdapterVersions,
  deploymentAdapterViewForVersion,
  deploymentVersionsFor,
  deploymentViewForVersion,
  multilingualCapabilityVersion,
  publicBuildManagedFiles,
  standardsVersions,
  standardsVersionFor,
  standardsViewForVersion,
  supportedDeploymentViews,
  type BackgroundJobDeliveryVersion,
  type CapabilityDescriptor,
  type DeploymentAdapterView,
  type DeploymentCapabilityVersion,
  type InferenceProbe,
  type ManagedSurfaceDescriptor,
  type RetainedDeploymentView,
  type StandardsCapabilityVersion,
  type StandardsView,
} from "../contracts/capability.js";
import { semanticVersionSchema } from "../contracts/identifiers.js";
import type {
  ContractIssue,
  ValidationResult,
} from "../contracts/result.js";
import {
  createFileSurfaceDescriptor,
  createJsonValueSurfaceDescriptor,
} from "../contracts/surface-target.js";

export type CapabilityPackageVersions = Readonly<{
  standards: string;
  observability: string;
}>;

export type CapabilityCatalogSnapshot = Readonly<{
  standards: StandardsCapabilityVersion;
  siteRouting: "0.5.0";
  appFoundation: "0.3.0";
  deploymentCloudflare: DeploymentCapabilityVersion;
  backgroundJobDelivery?: BackgroundJobDeliveryVersion;
  applicationPersistence?: "0.2.0";
  transactionalEmailResend: "0.2.0";
}>;

export const applicationEnvironmentCatalogSnapshot: CapabilityCatalogSnapshot = Object.freeze({
  standards: standardsVersions.released.ordinary,
  siteRouting: "0.5.0",
  appFoundation: "0.3.0",
  deploymentCloudflare: deploymentVersionsFor(false, false, "current").current,
  transactionalEmailResend: "0.2.0",
});

export const applicationEnvironmentPersistenceCatalogSnapshot: CapabilityCatalogSnapshot = Object.freeze({
  ...applicationEnvironmentCatalogSnapshot,
  standards: standardsVersions.released.persistence,
  deploymentCloudflare: deploymentVersionsFor(true, false, "current").current,
  applicationPersistence: "0.2.0",
});

export const applicationEnvironmentJobsCatalogSnapshot: CapabilityCatalogSnapshot = Object.freeze({
  ...applicationEnvironmentCatalogSnapshot,
  deploymentCloudflare: deploymentVersionsFor(false, true, "current").current,
  backgroundJobDelivery: backgroundJobDeliveryVersions.current,
});

export const applicationEnvironmentPersistenceJobsCatalogSnapshot: CapabilityCatalogSnapshot = Object.freeze({
  ...applicationEnvironmentPersistenceCatalogSnapshot,
  deploymentCloudflare: deploymentVersionsFor(true, true, "current").current,
  backgroundJobDelivery: backgroundJobDeliveryVersions.current,
});

export function applicationEnvironmentSnapshotFor(
  persistence: boolean,
  jobs: boolean,
  retainDeployment: RetainedDeploymentView,
  standardsView: StandardsView = retainDeployment === false ? "released" : "legacy",
  adapterView: DeploymentAdapterView = "retained",
): CapabilityCatalogSnapshot {
  const snapshot = jobs
    ? (persistence ? applicationEnvironmentPersistenceJobsCatalogSnapshot : applicationEnvironmentJobsCatalogSnapshot)
    : (persistence ? applicationEnvironmentPersistenceCatalogSnapshot : applicationEnvironmentCatalogSnapshot);
  const versions = deploymentVersionsFor(persistence, jobs, adapterView);
  const retainedVersion = retainDeployment === true ? versions.retained
    : retainDeployment === "public-build" ? versions.publicBuild : undefined;
  return {
    ...snapshot,
    standards: standardsVersionFor(standardsView, persistence),
    deploymentCloudflare: retainedVersion ?? versions.current,
    ...(retainedVersion === undefined ? {} : {
      ...(jobs ? { backgroundJobDelivery: backgroundJobDeliveryVersions.retained } : {}),
    }),
  };
}

export function retainsDeploymentConfiguration(snapshot: CapabilityCatalogSnapshot): boolean {
  return deploymentViewForVersion(
    snapshot.applicationPersistence !== undefined,
    snapshot.backgroundJobDelivery !== undefined,
    snapshot.deploymentCloudflare,
  ) === true;
}

const supportedEnvironmentSnapshots = [false, true].flatMap(persistence =>
  [false, true].flatMap(jobs =>
    supportedDeploymentViews(jobs).flatMap(retainDeployment =>
      (["retained", "current"] as const).flatMap(adapterView => [
        applicationEnvironmentSnapshotFor(persistence, jobs, retainDeployment, "legacy", adapterView),
        ...(retainDeployment === false ? [applicationEnvironmentSnapshotFor(persistence, jobs, false, "released", adapterView)] : []),
      ]))));

export const applicationEnvironmentScripts = Object.freeze({
  "check:environment": "node scripts/check-application-environment.mjs --local",
  "check:environment:deployment": "node scripts/check-application-environment.mjs --deployment",
});

export const applicationEnvironmentVerificationScripts = Object.freeze({
  "check:prepared-artifact": "node --experimental-strip-types scripts/check-prepared-artifact.mjs",
  "test:deployment-contracts": "node --experimental-strip-types --test tests/scripts/prepared-artifact.test.mjs tests/scripts/deployment-protection.test.mjs",
  "test:transport": "playwright test --config playwright.transport.config.ts",
});

export const applicationPersistenceScripts = Object.freeze({
  "db:generate": "drizzle-kit generate --config drizzle.config.ts",
  "db:migrate:local": "node scripts/check-application-database.mjs local && wrangler d1 migrations apply APP_DB --local --config wrangler.jsonc --x-provision=false --x-auto-create=false",
});

export const persistenceDeploymentScripts = Object.freeze({
  "db:check": "node scripts/check-application-database.mjs local",
  "db:migrations:hash": "node scripts/check-application-database.mjs migration-hash",
  "test:integration:bindings": "vitest run --config vitest.bindings.config.ts",
});

export const backgroundJobFiles = Object.freeze([
  { identifier: "job-delivery-contract", path: "apps/web/src/application/job-delivery.ts", ownership: "managed" },
  { identifier: "job-handler-registration", path: "apps/web/src/application/job-handlers.ts", ownership: "application-owned" },
  { identifier: "job-queue-adapter", path: "apps/web/src/infrastructure/cloudflare/job-delivery.ts", ownership: "managed" },
  { identifier: "job-memory-adapter", path: "apps/web/src/infrastructure/memory/job-delivery.ts", ownership: "managed" },
  { identifier: "job-handler-composition", path: "apps/web/src/composition/job-handler-composition.ts", ownership: "application-owned" },
  { identifier: "job-handler-composition-tests", path: "apps/web/tests/unit/job-handler-composition.test.ts", ownership: "managed" },
  { identifier: "job-server-composition", path: "apps/web/src/composition/server-jobs.ts", ownership: "managed" },
  { identifier: "job-delivery-contract-tests", path: "apps/web/tests/unit/job-delivery.test.ts", ownership: "managed" },
  { identifier: "job-worker-tests", path: "apps/web/tests/integration/job-worker.test.ts", ownership: "managed" },
  { identifier: "job-worker-fixture", path: "apps/web/tests/integration/fixtures/job-worker.mjs", ownership: "managed" },
  { identifier: "job-operator-guide", path: "docs/background-job-delivery.md", ownership: "application-owned" },
] as const);

const sharedCapabilityMetadata = {
  optionalIntegrations: [],
  conflicts: [],
  environmentVariables: [],
  secrets: [],
  externalDomains: [],
  contentSecurityPolicyContributions: [],
  browserStorage: [],
  dataClassifications: [],
  retentionAssumptions: [],
  privilegedOperations: [],
  threatReviewLevel: "standard",
  migrationPlanners: [],
} as const;

function createFileSurface(
  identifier: string,
  capability: string,
  path: string,
  ownership: "managed" | "application-owned",
): ManagedSurfaceDescriptor {
  return createFileSurfaceDescriptor({
    identifier,
    owner: { kind: "capability", identifier: capability },
    path,
    ownership,
  });
}

function createPackageSurface(
  identifier: string,
  capability: string,
  pointer: string,
): ManagedSurfaceDescriptor {
  return createJsonValueSurfaceDescriptor(
    {
      identifier,
      owner: { kind: "capability", identifier: capability },
      path: "apps/web/package.json",
      ownership: "merge-managed",
    },
    pointer,
  );
}

function createFileProbe(path: string): InferenceProbe {
  return { kind: "file", path };
}

function createPackageProbe(
  section: "dependencies" | "devDependencies",
  packageName: string,
  version: string,
): InferenceProbe {
  return {
    kind: "package",
    path: "apps/web/package.json",
    section,
    packageName,
    version,
  };
}

function createJsonValueProbe(
  path: string,
  pointer: string,
  expected: string | boolean | number,
): InferenceProbe {
  return {
    kind: "json-value",
    path,
    pointer,
    expected,
  };
}

type CapabilityEvidencePoint = Readonly<{
  managedSurface: ManagedSurfaceDescriptor;
  inferenceProbe: InferenceProbe;
}>;

function createFileEvidencePoint(
  identifier: string,
  capability: string,
  path: string,
  ownership: "managed" | "application-owned",
): CapabilityEvidencePoint {
  return {
    managedSurface: createFileSurface(identifier, capability, path, ownership),
    inferenceProbe: createFileProbe(path),
  };
}

function encodeJsonPointerSegment(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1");
}

function createPackageEvidencePoint(
  identifier: string,
  capability: string,
  section: "dependencies" | "devDependencies",
  packageName: string,
  version: string,
): CapabilityEvidencePoint {
  return {
    managedSurface: createPackageSurface(
      identifier,
      capability,
      `/${section}/${encodeJsonPointerSegment(packageName)}`,
    ),
    inferenceProbe: createPackageProbe(section, packageName, version),
  };
}

function createPackageJsonValueEvidencePoint(
  identifier: string,
  capability: string,
  pointer: string,
  expected: string | boolean | number,
): CapabilityEvidencePoint {
  return {
    managedSurface: createPackageSurface(identifier, capability, pointer),
    inferenceProbe: createJsonValueProbe(
      "apps/web/package.json",
      pointer,
      expected,
    ),
  };
}

function projectManagedSurfaces(
  evidencePoints: readonly CapabilityEvidencePoint[],
): readonly ManagedSurfaceDescriptor[] {
  return evidencePoints.map(({ managedSurface }) => managedSurface);
}

function projectInferenceProbes(
  evidencePoints: readonly CapabilityEvidencePoint[],
): readonly InferenceProbe[] {
  return evidencePoints.map(({ inferenceProbe }) => inferenceProbe);
}

function projectEvidencePoints(
  evidencePoints: readonly CapabilityEvidencePoint[],
): Readonly<{
  managedSurfaces: readonly ManagedSurfaceDescriptor[];
  inferenceProbes: readonly InferenceProbe[];
}> {
  return {
    managedSurfaces: projectManagedSurfaces(evidencePoints),
    inferenceProbes: projectInferenceProbes(evidencePoints),
  };
}

function createDescriptors(
  packageVersions: CapabilityPackageVersions,
  snapshot: CapabilityCatalogSnapshot,
): readonly CapabilityDescriptor[] {
  const siteRoutingVersion = snapshot.siteRouting;
  const persistence = snapshot.applicationPersistence !== undefined;
  const jobsVersion = snapshot.backgroundJobDelivery;
  const jobs = jobsVersion !== undefined;
  const adapterView = deploymentAdapterViewForVersion(persistence, jobs, snapshot.deploymentCloudflare);
  if (adapterView === undefined) throw new TypeError("CAPABILITY_DESCRIPTOR_VERSION_INVALID");
  const sharedSupportedProfiles = (["portfolio", "site", "app"] as const);
  const siteRoutingSupportedProfiles = (["site", "app"] as const);
  const standardsEvidencePoints = [
    ...([
      createFileEvidencePoint("standards-application-environment-tests", "standards", "apps/web/tests/unit/application-environment.test.ts", "managed"),
      ...([
        ["site-origin-tests", "tests/unit/site-origin.test.ts"], ["application-build-tests", "tests/unit/application-build.test.ts"],
        ["prepared-artifact-check", "scripts/check-prepared-artifact.mjs"], ["deployment-protection-check", "scripts/check-deployment-protection.mjs"],
        ["browser-development-server", "scripts/browser-development-server.ts"],
        ["prepared-artifact-tests", "tests/scripts/prepared-artifact.test.mjs"], ["deployment-protection-tests", "tests/scripts/deployment-protection.test.mjs"],
        ["application-test-fixture", "tests/e2e/application-test.ts"], ["application-test-transport", "tests/e2e/application-transport.ts"],
        ["application-transport-tests", "tests/transport/application-transport.spec.ts"], ["application-transport-config", "playwright.transport.config.ts"],
      ] as const).map(([identifier, path]) => createFileEvidencePoint(`standards-${identifier}`, "standards", `apps/web/${path}`, "managed")),
      ...Object.entries(applicationEnvironmentVerificationScripts).map(([name, command]) => createPackageJsonValueEvidencePoint(`standards-${name.replaceAll(":", "-")}-script`, "standards", `/scripts/${name}`, command)),
    ]),
    createPackageEvidencePoint(
      "standards-axe-playwright-package",
      "standards",
      "devDependencies",
      "@axe-core/playwright",
      "4.12.1",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-browser-install-ci-script",
      "standards",
      "/scripts/browser:install:ci",
      "playwright install --with-deps chromium",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-browser-install-script",
      "standards",
      "/scripts/browser:install",
      "playwright install chromium",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-component-test-script",
      "standards",
      "/scripts/test:component",
      "vitest run --project component",
    ),
    createFileEvidencePoint(
      "standards-component-test-setup",
      "standards",
      "apps/web/tests/setup/component.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "standards-component-test-specification",
      "standards",
      "apps/web/tests/component/content-page.test.tsx",
      "application-owned",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-component-watch-script",
      "standards",
      "/scripts/test:component:watch",
      "vitest --project component",
    ),
    createFileEvidencePoint(
      "standards-browser-quality-specification",
      "standards",
      "apps/web/tests/e2e/site-quality.spec.ts",
      "application-owned",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-deployed-browser-test-script",
      "standards",
      "/scripts/test:e2e:deployed",
      "playwright test --config playwright.deployed.config.ts",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-development-browser-test-script",
      "standards",
      "/scripts/test:e2e:dev",
      "playwright test --config playwright.dev.config.ts",
    ),
    createPackageEvidencePoint(
      "standards-dom-testing-library-package",
      "standards",
      "devDependencies",
      "@testing-library/dom",
      "10.4.1",
    ),
    createFileEvidencePoint(
      "standards-eslint-configuration",
      "standards",
      "apps/web/eslint.config.mjs",
      "managed",
    ),
    createPackageEvidencePoint(
      "standards-jest-dom-package",
      "standards",
      "devDependencies",
      "@testing-library/jest-dom",
      "7.0.1",
    ),
    createPackageEvidencePoint(
      "standards-jsdom-package",
      "standards",
      "devDependencies",
      "jsdom",
      "30.0.1",
    ),
    createPackageEvidencePoint(
      "standards-package",
      "standards",
      "devDependencies",
      "@egeria-systems/standards",
      packageVersions.standards,
    ),
    createFileEvidencePoint(
      "standards-playwright-deployed-configuration",
      "standards",
      "apps/web/playwright.deployed.config.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "standards-playwright-development-configuration",
      "standards",
      "apps/web/playwright.dev.config.ts",
      "managed",
    ),
    createPackageEvidencePoint(
      "standards-playwright-package",
      "standards",
      "devDependencies",
      "@playwright/test",
      "1.62.1",
    ),
    createFileEvidencePoint(
      "standards-playwright-preview-configuration",
      "standards",
      "apps/web/playwright.preview.config.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "standards-playwright-visual-configuration",
      "standards",
      "apps/web/playwright.visual.config.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "standards-playwright-shared-configuration",
      "standards",
      "apps/web/playwright.config.shared.ts",
      "managed",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-preview-browser-test-script",
      "standards",
      "/scripts/test:e2e:preview",
      "playwright test --config playwright.preview.config.ts",
    ),
    createFileEvidencePoint(
      "standards-quality-workflow",
      "standards",
      ".github/workflows/quality.yml",
      "managed",
    ),
    createPackageEvidencePoint(
      "standards-react-testing-library-package",
      "standards",
      "devDependencies",
      "@testing-library/react",
      "16.3.2",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-test-script",
      "standards",
      "/scripts/test",
      "vitest run",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-test-watch-script",
      "standards",
      "/scripts/test:watch",
      "vitest",
    ),
    createFileEvidencePoint(
      "standards-typescript-configuration",
      "standards",
      "apps/web/tsconfig.json",
      "managed",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-unit-test-script",
      "standards",
      "/scripts/test:unit",
      "vitest run --project unit",
    ),
    createFileEvidencePoint(
      "standards-unit-test-specification",
      "standards",
      "apps/web/tests/unit/content-schema.test.ts",
      "application-owned",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-unit-watch-script",
      "standards",
      "/scripts/test:unit:watch",
      "vitest --project unit",
    ),
    createPackageEvidencePoint(
      "standards-user-event-package",
      "standards",
      "devDependencies",
      "@testing-library/user-event",
      "14.6.3",
    ),
    createPackageEvidencePoint(
      "standards-vite-react-package",
      "standards",
      "devDependencies",
      "@vitejs/plugin-react",
      "6.0.5",
    ),
    createFileEvidencePoint(
      "standards-vitest-configuration",
      "standards",
      "apps/web/vitest.config.ts",
      "managed",
    ),
    createPackageEvidencePoint(
      "standards-vitest-package",
      "standards",
      "devDependencies",
      "vitest",
      "5.0.3",
    ),
    createFileEvidencePoint(
      "standards-visual-regression-specification",
      "standards",
      "apps/web/tests/visual/home-visual.spec.ts",
      "application-owned",
    ),
    createPackageJsonValueEvidencePoint(
      "standards-visual-regression-test-script",
      "standards",
      "/scripts/test:visual",
      "playwright test --config playwright.visual.config.ts",
    ),
  ] as const;

  const standardsVisualBaselineSurfaces = [
    createFileSurface(
      "standards-visual-regression-desktop-baseline",
      "standards",
      "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
      "application-owned",
    ),
    createFileSurface(
      "standards-visual-regression-mobile-baseline",
      "standards",
      "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
      "application-owned",
    ),
  ] as const;
  const contentFilesEvidencePoints = [
    createPackageEvidencePoint(
      "content-files-raw-loader-package",
      "content-files",
      "devDependencies",
      "raw-loader",
      "4.0.2",
    ),
    createPackageEvidencePoint(
      "content-files-yaml-package",
      "content-files",
      "dependencies",
      "yaml",
      "2.9.0",
    ),
    createFileEvidencePoint(
      "content-files-configuration",
      "content-files",
      "apps/web/content/content.config.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "content-files-long-form-introduction",
      "content-files",
      "apps/web/content/en-CA/long-form/introduction.md",
      "application-owned",
    ),
    createFileEvidencePoint(
      "content-files-site-content",
      "content-files",
      "apps/web/content/en-CA/site.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "content-files-schema",
      "content-files",
      "apps/web/src/content/content-schema.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "content-files-source-declarations",
      "content-files",
      "apps/web/src/content/content-source.d.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "content-files-reader",
      "content-files",
      "apps/web/src/content/read-content.ts",
      "application-owned",
    ),
  ] as const;

  const sectionCompositionGlobalStyles = createFileEvidencePoint(
    "section-composition-global-styles",
    "section-composition",
    "apps/web/app/globals.css",
    "application-owned",
  );
  const sectionCompositionPostcssPackage = createPackageEvidencePoint(
    "section-composition-postcss-package",
    "section-composition",
    "devDependencies",
    "postcss",
    "8.5.26",
  );
  const sectionCompositionTailwindPackage = createPackageEvidencePoint(
    "section-composition-tailwind-package",
    "section-composition",
    "devDependencies",
    "tailwindcss",
    "4.3.3",
  );
  const sectionCompositionTailwindPostcssPackage = createPackageEvidencePoint(
    "section-composition-tailwind-postcss-package",
    "section-composition",
    "devDependencies",
    "@tailwindcss/postcss",
    "4.3.3",
  );
  const sectionCompositionPostcssConfiguration = createFileEvidencePoint(
    "section-composition-postcss-configuration",
    "section-composition",
    "apps/web/postcss.config.mjs",
    "application-owned",
  );
  const sectionCompositionPresentation = createFileEvidencePoint(
    "section-composition-presentation",
    "section-composition",
    "apps/web/src/presentation/content-page.tsx",
    "application-owned",
  );
  const sectionCompositionRegistry = createFileEvidencePoint(
    "section-composition-registry",
    "section-composition",
    "apps/web/src/sections/section-registry.tsx",
    "application-owned",
  );

  const deploymentCloudflareEvidencePoints = [
    ...([
      createFileEvidencePoint("deployment-site-origin", "deployment-cloudflare", "apps/web/src/configuration/site-origin.ts", "managed"),
      createFileEvidencePoint("deployment-build-configuration", "deployment-cloudflare", "apps/web/src/configuration/application-build.ts", "managed"),
      createFileEvidencePoint("deployment-application-environment-contract", "deployment-cloudflare", "apps/web/src/configuration/application-environment.ts", "managed"),
      createFileEvidencePoint("deployment-application-environment-preflight", "deployment-cloudflare", "apps/web/scripts/check-application-environment.mjs", "managed"),
      ...Object.entries(applicationEnvironmentScripts).map(([name, command]) => createPackageJsonValueEvidencePoint(`deployment-${name.replaceAll(":", "-")}-script`, "deployment-cloudflare", `/scripts/${name}`, command)),
    ]),
    createPackageEvidencePoint(
      "deployment-cloudflare-package",
      "deployment-cloudflare",
      "dependencies",
      "@opennextjs/cloudflare",
      deploymentAdapterVersions[adapterView],
    ),
    createPackageEvidencePoint(
      "deployment-cloudflare-wrangler-package",
      "deployment-cloudflare",
      "devDependencies",
      "wrangler",
      "4.148.0",
    ),
    createFileEvidencePoint(
      "deployment-cloudflare-ci-git",
      "deployment-cloudflare",
      "apps/web/scripts/prepare-ci-git.sh",
      "managed",
    ),
    createFileEvidencePoint(
      "deployment-cloudflare-workflow",
      "deployment-cloudflare",
      ".github/workflows/deploy.yml",
      "managed",
    ),
    createFileEvidencePoint(
      "deployment-cloudflare-next-configuration",
      "deployment-cloudflare",
      "apps/web/next.config.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "deployment-cloudflare-open-next-configuration",
      "deployment-cloudflare",
      "apps/web/open-next.config.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "deployment-cloudflare-wrangler-configuration",
      "deployment-cloudflare",
      "apps/web/wrangler.jsonc",
      "managed",
    ),
  ] as const;

  const observabilityPackage = createPackageEvidencePoint(
    "observability-package",
    "observability",
    "dependencies",
    "@egeria-systems/observability",
    packageVersions.observability,
  );
  const observabilityBrowserIngestRoute = createFileEvidencePoint(
    "observability-browser-ingest-route",
    "observability",
    "apps/web/app/api/observability/route.ts",
    "application-owned",
  );
  const observabilityBrowserInstrumentation = createFileEvidencePoint(
    "observability-browser-instrumentation",
    "observability",
    "apps/web/instrumentation-client.ts",
    "application-owned",
  );
  const observabilityBrowserReporter = createFileEvidencePoint(
    "observability-browser-reporter",
    "observability",
    "apps/web/src/infrastructure/observability/browser-reporter.ts",
    "application-owned",
  );
  const observabilityCloudflareContext = createFileEvidencePoint(
    "observability-cloudflare-context",
    "observability",
    "apps/web/src/infrastructure/cloudflare/observability-context.ts",
    "application-owned",
  );
  const observabilityRegistration = createFileEvidencePoint(
    "observability-registration",
    "observability",
    "apps/web/src/infrastructure/observability/installed-capability.ts",
    "managed",
  );
  const observabilityServerInstrumentation = createFileEvidencePoint(
    "observability-server-instrumentation",
    "observability",
    "apps/web/instrumentation.ts",
    "application-owned",
  );
  const observabilityServerReporter = createFileEvidencePoint(
    "observability-server-reporter",
    "observability",
    "apps/web/src/infrastructure/observability/server-reporter.ts",
    "application-owned",
  );
  const observabilityWebVitalsReporter = createFileEvidencePoint(
    "observability-web-vitals-reporter",
    "observability",
    "apps/web/src/infrastructure/observability/web-vitals-reporter.tsx",
    "application-owned",
  );
  const observabilityPageErrorBoundary = createFileEvidencePoint(
    "observability-page-error-boundary",
    "observability",
    "apps/web/app/error.tsx",
    "application-owned",
  );
  const observabilityGlobalErrorBoundary = createFileEvidencePoint(
    "observability-global-error-boundary",
    "observability",
    "apps/web/app/global-error.tsx",
    "application-owned",
  );
  const observabilityErrorCopySource = createFileEvidencePoint(
    "observability-error-copy-source",
    "observability",
    "apps/web/content/en-CA/observability.yaml",
    "application-owned",
  );
  const observabilityErrorCopy = createFileEvidencePoint(
    "observability-error-copy",
    "observability",
    "apps/web/src/infrastructure/observability/error-copy.ts",
    "application-owned",
  );
  const observabilityErrorFallback = createFileEvidencePoint(
    "observability-error-fallback",
    "observability",
    "apps/web/src/presentation/error-fallback.tsx",
    "application-owned",
  );

  const observabilityEnvironmentEvidencePoints = [
    createFileEvidencePoint("observability-environment-tests", "observability", "apps/web/tests/unit/observability-environment.test.ts", "application-owned"),
    createFileEvidencePoint("observability-operator-guide", "observability", "docs/observability.md", "application-owned"),
  ];

  const siteRoutingEvidencePoints = [
    createFileEvidencePoint(
      "site-routing-about-route",
      "site-routing",
      "apps/web/app/about/page.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-about-content",
      "site-routing",
      "apps/web/content/en-CA/about.yaml",
      "application-owned",
    ),
    ...([
    createFileEvidencePoint(
      "site-routing-not-found-route",
      "site-routing",
      "apps/web/app/not-found.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-robots-route",
      "site-routing",
      "apps/web/app/robots.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-sitemap-route",
      "site-routing",
      "apps/web/app/sitemap.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-work-error-boundary",
      "site-routing",
      "apps/web/app/work/error.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-work-index-route",
      "site-routing",
      "apps/web/app/work/page.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-featured-work-route",
      "site-routing",
      "apps/web/app/work/featured/page.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-not-found-content",
      "site-routing",
      "apps/web/content/en-CA/not-found.yaml",
      "application-owned",
    ),
    ...([]),
    createFileEvidencePoint(
      "site-routing-featured-work-content",
      "site-routing",
      "apps/web/content/en-CA/work-featured.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-content-reader",
      "site-routing",
      "apps/web/src/routing/read-routing-content.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-content-schema",
      "site-routing",
      "apps/web/src/routing/routing-content-schema.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-presentation",
      "site-routing",
      "apps/web/src/routing/site-page.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-component-test",
      "site-routing",
      "apps/web/tests/component/site-page.test.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-browser-test",
      "site-routing",
      "apps/web/tests/e2e/site-routing.spec.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "site-routing-unit-test",
      "site-routing",
      "apps/web/tests/unit/routing-content.test.ts",
      "application-owned",
    ),
        ]),
  ] as const;

  const bookingCalendlyEvidencePoints = [
    createFileEvidencePoint(
      "booking-calendly-browser-specification",
      "booking-calendly",
      "apps/web/tests/e2e/calendly-booking.spec.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "booking-calendly-client-component",
      "booking-calendly",
      "apps/web/src/integrations/booking-calendly/calendly-booking.tsx",
      "application-owned",
    ),
    createFileEvidencePoint(
      "booking-calendly-content",
      "booking-calendly",
      "apps/web/content/en-CA/booking-calendly.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "booking-calendly-content-reader",
      "booking-calendly",
      "apps/web/src/integrations/booking-calendly/booking-content.ts",
      "application-owned",
    ),
    createFileEvidencePoint(
      "booking-calendly-settings",
      "booking-calendly",
      "apps/web/src/integrations/booking-calendly/booking-settings.ts",
      "managed",
    ),
  ] as const;

  const multilingualEvidencePoints = [
    createFileEvidencePoint(
      "multilingual-authoring-guide",
      "multilingual",
      "docs/multilingual.md",
      "application-owned",
    ),
    createFileEvidencePoint(
      "multilingual-locale-middleware",
      "multilingual",
      "apps/web/middleware.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-locale-layout",
      "multilingual",
      "apps/web/app/[locale]/layout.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-localized-route",
      "multilingual",
      "apps/web/app/[locale]/[[...segments]]/page.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-localized-not-found",
      "multilingual",
      "apps/web/app/[locale]/not-found.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-default-locale-content",
      "multilingual",
      "apps/web/content/en-CA/localized-content.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "multilingual-french-locale-content",
      "multilingual",
      "apps/web/content/fr-CA/localized-content.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "multilingual-locale-contract",
      "multilingual",
      "apps/web/src/i18n/locale.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-profile-routes",
      "multilingual",
      "apps/web/src/i18n/localized-profile.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-content-contract",
      "multilingual",
      "apps/web/src/i18n/localized-content.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-content-reader",
      "multilingual",
      "apps/web/src/i18n/read-localized-content.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-page-presentation",
      "multilingual",
      "apps/web/src/presentation/localized-page.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-booking-composition",
      "multilingual",
      "apps/web/src/integrations/booking/localized-booking.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-component-specification",
      "multilingual",
      "apps/web/tests/component/multilingual-page.test.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-browser-specification",
      "multilingual",
      "apps/web/tests/e2e/multilingual-routing.spec.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-locale-unit-specification",
      "multilingual",
      "apps/web/tests/unit/locale.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "multilingual-content-unit-specification",
      "multilingual",
      "apps/web/tests/unit/localized-content.test.ts",
      "managed",
    ),
  ] as const;

  const analyticsEvidencePoints = [
    createFileEvidencePoint(
      "analytics-settings",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-settings.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-provider-contract",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-provider-contract.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-consent-state",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-consent-state.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-runtime",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-runtime.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-content-source-contract",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-content-source.d.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-content-reader",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-content.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-consent-control",
      "analytics",
      "apps/web/src/integrations/analytics/analytics-consent.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-default-locale-content",
      "analytics",
      "apps/web/content/en-CA/analytics.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "analytics-french-locale-content",
      "analytics",
      "apps/web/content/fr-CA/analytics.yaml",
      "application-owned",
    ),
    createFileEvidencePoint(
      "analytics-operator-guide",
      "analytics",
      "docs/analytics.md",
      "application-owned",
    ),
    createFileEvidencePoint(
      "analytics-provider-contract-specification",
      "analytics",
      "apps/web/tests/unit/analytics-provider-contract.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-consent-state-specification",
      "analytics",
      "apps/web/tests/unit/analytics-consent-state.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-runtime-specification",
      "analytics",
      "apps/web/tests/unit/analytics-runtime.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-consent-component-specification",
      "analytics",
      "apps/web/tests/component/analytics-consent.test.tsx",
      "managed",
    ),
    createFileEvidencePoint(
      "analytics-browser-specification",
      "analytics",
      "apps/web/tests/e2e/analytics-consent.spec.ts",
      "managed",
    ),
  ] as const;

  const appFoundationEvidencePoints = [
    ...([
      createFileEvidencePoint("app-foundation-application-environment-adapter", "app-foundation", "apps/web/src/infrastructure/cloudflare/application-environment.ts", "managed"),
    ]),
    createFileEvidencePoint(
      "app-foundation-health-route-entry",
      "app-foundation",
      "apps/web/app/api/health/route.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-build-information-domain",
      "app-foundation",
      "apps/web/src/domain/build-information.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-build-information-reader",
      "app-foundation",
      "apps/web/src/application/build-information-reader.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-request-context",
      "app-foundation",
      "apps/web/src/application/request-context.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-health-application",
      "app-foundation",
      "apps/web/src/application/health.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-cloudflare-build-information-reader",
      "app-foundation",
      "apps/web/src/infrastructure/cloudflare/build-information-reader.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-memory-build-information-reader",
      "app-foundation",
      "apps/web/src/infrastructure/memory/build-information-reader.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-server-health-composition",
      "app-foundation",
      "apps/web/src/composition/server-health.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-health-route-delivery",
      "app-foundation",
      "apps/web/src/delivery/health-route.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-application-boundaries-guide",
      "app-foundation",
      "apps/web/docs/application-boundaries.md",
      "application-owned",
    ),
    createFileEvidencePoint(
      "app-foundation-request-context-specification",
      "app-foundation",
      "apps/web/tests/unit/request-context.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-build-information-specification",
      "app-foundation",
      "apps/web/tests/unit/build-information.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-health-specification",
      "app-foundation",
      "apps/web/tests/unit/health.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-cloudflare-reader-specification",
      "app-foundation",
      "apps/web/tests/unit/cloudflare-build-information-reader.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-health-route-specification",
      "app-foundation",
      "apps/web/tests/unit/health-route.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-whole-worker-specification",
      "app-foundation",
      "apps/web/tests/integration/health-worker.test.ts",
      "managed",
    ),
    createFileEvidencePoint(
      "app-foundation-whole-worker-configuration",
      "app-foundation",
      "apps/web/vitest.cloudflare.config.ts",
      "managed",
    ),
    createPackageEvidencePoint(
      "app-foundation-effect-dependency",
      "app-foundation",
      "dependencies",
      "effect",
      "4.0.0-rc.112",
    ),
    createPackageJsonValueEvidencePoint(
      "app-foundation-whole-worker-script",
      "app-foundation",
      "/scripts/test:integration:cloudflare",
      "vitest run --config vitest.cloudflare.config.ts",
    ),
  ] as const;

  return [
    {
      identifier: "standards",
      version: snapshot.standards,
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies: [],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: [
        "@axe-core/playwright",
        "@egeria-systems/standards",
        "@playwright/test",
        "@testing-library/dom",
        "@testing-library/jest-dom",
        "@testing-library/react",
        "@testing-library/user-event",
        "@vitejs/plugin-react",
        "jsdom",
        "vitest",
      ],
      environmentVariables: ["DEPLOY_URL", "EXPECTED_REVISION"],
      secrets: ["CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "GITHUB_TOKEN"],
      externalDomains: [
        "cdn.playwright.dev",
        "playwright.download.prss.microsoft.com",
      ],
      retentionAssumptions: ["ci-failure-artifacts-seven-days"],
      privilegedOperations: [
        "browser-binary-installation",
        "browser-process-execution",
        "test-process-execution",
      ],
      threatReviewLevel: "elevated",
      platformResources: [],
      adapterSemanticRequirements: [],
      managedSurfaces: [
        ...projectManagedSurfaces(standardsEvidencePoints),
        ...(standardsVisualBaselineSurfaces),
      ],
      inferenceProbes: projectInferenceProbes(
        standardsEvidencePoints,
      ),
      verificationPlan: [
        "package-resolution",
        "lint",
        "typecheck",
        ...(standardsViewForVersion(persistence, snapshot.standards) === "released"
          ? ["application-provider-boundaries"]
          : []),
        "unit-tests",
        "component-tests",
        "browser-development",
        "browser-preview",
        "deployed-configuration",
        "visual-regression",
        "workflow-contracts",
        ...(persistence ? ["binding-runtime-tests"] : []),
      ],
      documentationEvidenceRequirements: [
        "public-package-version-and-provenance",
        "unit-and-component-testing-claim-boundaries",
        "browser-testing-claim-boundaries",
        ...(persistence ? ["binding-runtime-testing-claim-boundaries"] : []),
        "visual-regression-baseline-and-claim-boundaries",
      ],
      removalAndRecoveryRequirements: [
        "review-package-and-configuration-removal",
        "review-generated-test-surface-removal",
        "review-generated-quality-surface-removal",
        "review-visual-regression-configuration-and-baselines",
      ],
    },
    {
      identifier: "content-files",
      version: "0.4.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["standards"],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: ["raw-loader", "yaml"],
      platformResources: [],
      adapterSemanticRequirements: [],
      ...projectEvidencePoints(contentFilesEvidencePoints),
      verificationPlan: ["content-contracts", "typecheck"],
      documentationEvidenceRequirements: ["copy-externalization"],
      removalAndRecoveryRequirements: ["review-content-and-source-removal"],
    },
    {
      identifier: "section-composition",
      version: "0.3.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["content-files"],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: ["@tailwindcss/postcss", "postcss", "tailwindcss"],
      platformResources: [],
      adapterSemanticRequirements: [],
      managedSurfaces: projectManagedSurfaces([
        sectionCompositionGlobalStyles,
        sectionCompositionPostcssPackage,
        sectionCompositionTailwindPackage,
        sectionCompositionTailwindPostcssPackage,
        sectionCompositionPostcssConfiguration,
        sectionCompositionPresentation,
        sectionCompositionRegistry,
      ]),
      inferenceProbes: projectInferenceProbes([
        sectionCompositionTailwindPostcssPackage,
        sectionCompositionPostcssPackage,
        sectionCompositionTailwindPackage,
        sectionCompositionGlobalStyles,
        sectionCompositionPostcssConfiguration,
        sectionCompositionPresentation,
        sectionCompositionRegistry,
      ]),
      verificationPlan: ["typecheck", "next-build"],
      documentationEvidenceRequirements: ["bounded-section-composition"],
      removalAndRecoveryRequirements: [
        "review-route-and-presentation-removal",
      ],
    },
    {
      identifier: "deployment-cloudflare",
      version: snapshot.deploymentCloudflare,
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["standards"],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: ["@opennextjs/cloudflare", "wrangler"],
      environmentVariables: ["DEPLOY_URL", ...(["APPLICATION_ENVIRONMENT", "NEXT_PUBLIC_APPLICATION_ENVIRONMENT"]), ...(jobs ? ["JOB_ENVIRONMENT", "JOB_QUEUE_NAME", "JOB_DEAD_LETTER_QUEUE_NAME", "JOB_RETENTION_REVIEWED"] : []), ...(persistence ? ["STAGING_APPLICATION_DATABASE_ID", "PRODUCTION_APPLICATION_DATABASE_ID"] : [])],
      secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
      platformResources: ["cloudflare-worker", "cloudflare-static-assets"],
      privilegedOperations: ["cloudflare-worker-deployment"],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: ["node-runtime", "worker-static-assets", ...(jobs ? ["shared-worker-queue-composition", "required-dead-letter-target", "explicit-queue-environments", "automatic-provisioning-disabled"] : []), ...(persistence ? ["explicit-environment-bindings", "automatic-provisioning-disabled"] : [])],
      ...projectEvidencePoints([
        ...deploymentCloudflareEvidencePoints,
        ...(!retainsDeploymentConfiguration(snapshot) ? publicBuildManagedFiles.map(([identifier, path]) =>
          createFileEvidencePoint(identifier, "deployment-cloudflare", path, "managed")) : []),
        ...(jobs ? [
          createFileEvidencePoint("deployment-job-worker-entry", "deployment-cloudflare", "apps/web/worker.mjs", "managed"),
          createFileEvidencePoint("deployment-job-preflight", "deployment-cloudflare", "apps/web/scripts/check-job-delivery.mjs", "managed"),
        ] : []),
        ...(persistence ? [
          createFileEvidencePoint("deployment-binding-test-configuration", "deployment-cloudflare", "apps/web/vitest.bindings.config.ts", "managed"),
          ...Object.entries(persistenceDeploymentScripts).map(([name, command]) => createPackageJsonValueEvidencePoint(`deployment-${name.replaceAll(":", "-")}-script`, "deployment-cloudflare", `/scripts/${name}`, command)),
          createFileEvidencePoint("deployment-database-preflight", "deployment-cloudflare", "apps/web/scripts/check-application-database.mjs", "managed"),
        ] : []),
      ]),
      verificationPlan: [
        "next-build",
        "opennext-build",
        "wrangler-types",
        "deployment-workflow-contracts",
        ...(["application-environment-preflight", "compiled-runtime-target-agreement", "browser-artifact-secret-exclusion"]),
        ...(jobs ? ["queue-environment-and-terminal-configuration", "built-worker-queue-and-http"] : []),
        "browser-deployed",
        ...(persistence ? ["binding-runtime-tests", "database-environment-isolation"] : []),
      ],
      documentationEvidenceRequirements: [
        "nextjs-opennext-cloudflare-compatibility",
        "deployment-authority-and-claim-boundaries",
        ...(["application-environment-build-runtime-configuration"]),
        ...(jobs ? ["queue-retention-and-recovery-handoff"] : []),
        ...(persistence ? ["database-environment-isolation-and-approval"] : []),
      ],
      removalAndRecoveryRequirements: [
        "review-deployment-source-and-provider-state-separately",
        "revoke-or-rotate-deployment-credentials-separately",
      ],
    },
    {
      identifier: "observability",
      version: "0.4.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
      dependencies: [
        "content-files",
        "deployment-cloudflare",
        "section-composition",
      ],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: ["@egeria-systems/observability"],
      ...({ environmentVariables: ["APPLICATION_ENVIRONMENT", "NEXT_PUBLIC_SITE_URL"] }),
      secrets: [
        "BETTER_STACK_INGESTING_HOST",
        "BETTER_STACK_SOURCE_TOKEN",
      ],
      platformResources: [
        "better-stack-telemetry-source",
        "cloudflare-workers-logs",
      ],
      externalDomains: ["*.betterstackdata.com"],
      dataClassifications: [
        "bounded-operational-telemetry",
        "provider-platform-error-and-exception-logs",
        "restricted-error-diagnostics",
      ],
      retentionAssumptions: ["provider-controlled-operational-log-retention"],
      privilegedOperations: [
        "cloudflare-secret-configuration",
        "provider-source-configuration",
      ],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: [
        "cloudflare-execution-context-lifetime",
        "cloudflare-version-metadata",
        "same-origin-browser-ingest",
        "separate-operational-and-diagnostic-sinks",
        ...(["matched-build-runtime-target", "optional-complete-provider-configuration", "authoritative-environment-labels", "exact-staging-origin-browser-credentials", "redirect-refusal"]),
      ],
      managedSurfaces: projectManagedSurfaces([
        observabilityPackage,
        observabilityBrowserIngestRoute,
        observabilityBrowserInstrumentation,
        observabilityBrowserReporter,
        observabilityCloudflareContext,
        observabilityRegistration,
        observabilityServerInstrumentation,
        observabilityServerReporter,
        observabilityWebVitalsReporter,
        observabilityPageErrorBoundary,
        observabilityGlobalErrorBoundary,
        observabilityErrorCopySource,
        observabilityErrorCopy,
        observabilityErrorFallback,
        ...observabilityEnvironmentEvidencePoints,
      ]),
      inferenceProbes: [
        ...projectInferenceProbes([
          observabilityPackage,
          observabilityBrowserIngestRoute,
          observabilityBrowserInstrumentation,
          observabilityServerInstrumentation,
          observabilityCloudflareContext,
          observabilityBrowserReporter,
          observabilityRegistration,
          observabilityServerReporter,
          observabilityWebVitalsReporter,
          observabilityPageErrorBoundary,
          observabilityGlobalErrorBoundary,
          observabilityErrorCopySource,
          observabilityErrorCopy,
          observabilityErrorFallback,
          ...observabilityEnvironmentEvidencePoints,
        ]),
        createJsonValueProbe(
          "apps/web/wrangler.jsonc",
          "/observability/enabled",
          true,
        ),
        createJsonValueProbe(
          "apps/web/wrangler.jsonc",
          "/observability/head_sampling_rate",
          1,
        ),
        createJsonValueProbe(
          "apps/web/wrangler.jsonc",
          "/observability/logs/invocation_logs",
          false,
        ),
        createJsonValueProbe(
          "apps/web/wrangler.jsonc",
          "/version_metadata/binding",
          "CF_VERSION_METADATA",
        ),
      ],
      verificationPlan: [
        "package-resolution",
        "observability-contracts",
        ...(["environment-configuration-and-target-refusal", "same-artifact-runtime-and-browser-isolation", "controlled-route-diagnostics-delivery"]),
        "lint",
        "typecheck",
        "next-build",
        "opennext-build",
        "wrangler-types",
        "browser-development",
        "browser-preview",
      ],
      documentationEvidenceRequirements: [
        "public-package-version-and-provenance",
        "analytics-separation",
        ...(["console-only-and-runtime-provider-examples", "environment-and-staging-session-boundary", "provider-retention-and-recovery-handoff"]),
      ],
      removalAndRecoveryRequirements: [
        "review-deployment-observability-configuration-removal",
        "review-generated-observability-source-removal",
        "review-observability-credential-revocation-or-rotation",
        "review-observability-provider-resource-removal",
        "review-observability-retention-and-data-disposition",
        "review-observability-source-provider-and-credential-recovery-separately",
        "review-package-and-registration-removal",
      ],
    },
    {
      identifier: "site-routing",
      version: siteRoutingVersion,
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies:
        ["content-files", "observability", "section-composition"],
      ...sharedCapabilityMetadata,
      migrationPlanners:
        [],
      supportedProfiles: siteRoutingSupportedProfiles,
      requiredPackages: [],
      platformResources: [],
      adapterSemanticRequirements: [],
      ...projectEvidencePoints(siteRoutingEvidencePoints),
      verificationPlan:
        [
              "content-contracts",
              "component-tests",
              "typecheck",
              "next-build",
              "opennext-build",
              "browser-development",
              "browser-preview",
            ],
      documentationEvidenceRequirements:
        [
              "browser-route-and-navigation-behavior",
              "crawl-metadata-contract",
              "nested-error-and-not-found-behavior",
              "page-and-navigation-migration-contract",
            ],
      removalAndRecoveryRequirements:
        [
              "review-route-content-and-crawl-metadata-removal",
              "review-redirect-and-navigation-recovery",
            ],
    },
    {
      identifier: "booking-calendly",
      version: "0.2.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "automatic",
      dependencies: ["section-composition"],
      ...sharedCapabilityMetadata,
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: [],
      externalDomains: ["calendly.com", "www.calendly.com"],
      contentSecurityPolicyContributions: [
        "frame-src https://calendly.com https://www.calendly.com",
      ],
      browserStorage: ["provider-controlled-cross-origin-frame"],
      dataClassifications: ["provider-controlled-scheduling-data"],
      retentionAssumptions: ["provider-controlled"],
      threatReviewLevel: "elevated",
      platformResources: [],
      adapterSemanticRequirements: [],
      ...({
        environmentVariables: ["NEXT_PUBLIC_CALENDLY_URL"],
        migrationPlanners: ["add-booking-calendly-0-2-0", "remove-booking-calendly-0-2-0"],
      }),
      ...projectEvidencePoints([
        ...bookingCalendlyEvidencePoints,
        ...([
          createFileEvidencePoint("booking-calendly-french-content", "booking-calendly", "apps/web/content/fr-CA/booking-calendly.yaml", "application-owned"),
          createFileEvidencePoint("booking-calendly-configuration-tests", "booking-calendly", "apps/web/tests/unit/booking-configuration.test.ts", "application-owned"),
          createFileEvidencePoint("booking-calendly-availability-tests", "booking-calendly", "apps/web/tests/component/booking-availability.test.tsx", "application-owned"),
          createFileEvidencePoint("booking-calendly-operator-guide", "booking-calendly", "docs/booking-calendly.md", "application-owned"),
        ]),
      ]),
      verificationPlan: [
        "typecheck",
        "next-build",
        "browser-development",
        "browser-preview",
      ],
      documentationEvidenceRequirements: [
        "cross-origin-provider-data-boundary",
        "booking-fallback-and-activation-contract",
      ],
      removalAndRecoveryRequirements: [
        "remove-generated-booking-surfaces",
        "exclude-calendly-account-and-provider-data",
      ],
    },
    {
      identifier: "multilingual",
      version: multilingualCapabilityVersion,
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["content-files", "observability", "section-composition"],
      ...sharedCapabilityMetadata,
      optionalIntegrations: ["booking-calendly", "site-routing"],
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: [],
      platformResources: [],
      adapterSemanticRequirements: [],
      ...projectEvidencePoints(multilingualEvidencePoints),
      migrationPlanners: [
        "add-multilingual-0-1-1",
        "remove-multilingual-0-1-1",
      ],
      verificationPlan: [
        "locale-contracts",
        "content-contracts",
        "component-tests",
        "typecheck",
        "next-build",
        "opennext-build",
        "browser-development",
        "browser-preview",
      ],
      documentationEvidenceRequirements: [
        "locale-prefixed-routing-and-negotiation-contract",
        "translation-parity-and-exact-key-contract",
        "localized-navigation-metadata-and-discovery-contract",
        "human-translation-review-boundary",
      ],
      removalAndRecoveryRequirements: [
        "review-application-owned-locale-catalog-preservation",
        "restore-single-locale-routing-and-discovery-surfaces",
        "verify-closed-booking-and-multilingual-lifecycle",
      ],
    },
    {
      identifier: "analytics",
      version: "0.2.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["content-files", "section-composition"],
      ...sharedCapabilityMetadata,
      ...({ environmentVariables: [
        "NEXT_PUBLIC_ANALYTICS_ENABLED", "NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN",
        "NEXT_PUBLIC_GA4_MEASUREMENT_ID", "NEXT_PUBLIC_CLARITY_PROJECT_ID",
        "NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION", "NEXT_PUBLIC_SITE_URL",
      ] }),
      optionalIntegrations: ["multilingual", "site-routing"],
      supportedProfiles: sharedSupportedProfiles,
      requiredPackages: [],
      platformResources: [
        "cloudflare-web-analytics-site",
        "google-analytics-4-property-and-web-stream",
        "google-search-console-property",
        "looker-studio-report",
        "microsoft-clarity-project",
      ],
      externalDomains: [
        "*.analytics.google.com",
        "*.clarity.ms",
        "*.google-analytics.com",
        "c.bing.com",
        "cloudflareinsights.com",
        "static.cloudflareinsights.com",
        "www.clarity.ms",
        "www.googletagmanager.com",
      ],
      contentSecurityPolicyContributions: [
        "script-src https://static.cloudflareinsights.com https://www.googletagmanager.com https://www.clarity.ms https://*.clarity.ms",
        "img-src https://*.google-analytics.com https://www.googletagmanager.com",
        "connect-src https://cloudflareinsights.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://www.clarity.ms https://*.clarity.ms https://c.bing.com",
      ],
      browserStorage: [
        "functional-consent-local-storage",
        "cloudflare-web-analytics-cookie-free",
        ...(["google-analytics-host-only-cookies-egeria_production_ga-and-egeria_nonproduction_ga-with-stream-suffix"]),
        "microsoft-clarity-first-party-cookies-_clck-and-_clsk",
        "provider-controlled-third-party-storage",
      ],
      dataClassifications: [
        "aggregate-traffic-and-performance-data",
        "audience-measurement-data",
        "consented-experience-and-interaction-data",
        "google-analytics-session-statistics",
        "google-analytics-approximate-geolocation",
        "google-analytics-pseudonymous-client-and-session-identifiers",
        "microsoft-clarity-session-replay-dom-mutations-content-and-layout",
        "microsoft-clarity-diagnostics-and-performance",
        "microsoft-clarity-page-metadata-and-dimensions",
        "microsoft-clarity-pseudonymous-envelope-user-and-session-identifiers",
        "public-provider-identifiers",
      ],
      retentionAssumptions: [
        "cloudflare-provider-controlled-retention",
        "google-provider-controlled-retention",
        "microsoft-provider-controlled-retention",
      ],
      privilegedOperations: [
        "provider-account-and-property-configuration",
        "provider-data-access-and-deletion",
        "provider-resource-removal",
      ],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: [
        "deny-provider-load-before-explicit-grant",
        "deduplicate-provider-loaders-and-navigation-measurement",
        "emit-search-console-verification-metadata-only",
        "keep-advertising-signals-denied",
        "withdraw-consent-clear-accessible-cookies-and-reload",
      ],
      ...projectEvidencePoints([
        ...analyticsEvidencePoints,
        ...([
          createFileEvidencePoint("analytics-configuration", "analytics", "apps/web/src/integrations/analytics/analytics-configuration.ts", "managed"),
          createFileEvidencePoint("analytics-configuration-specification", "analytics", "apps/web/tests/unit/analytics-configuration.test.ts", "managed"),
        ]),
      ]),
      migrationPlanners: ["add-analytics-0-2-0", "remove-analytics-0-2-0"],
      verificationPlan: [
        "settings-contracts",
        "provider-contracts",
        "content-contracts",
        "component-tests",
        "typecheck",
        "next-build",
        "opennext-build",
        "browser-development",
        "browser-preview",
      ],
      documentationEvidenceRequirements: [
        "consent-purpose-and-withdrawal-contract",
        "provider-domain-csp-storage-cookie-data-and-retention-boundary",
        "provider-account-and-retained-data-lifecycle-boundary",
        "provider-identifiers-are-public-not-secrets",
      ],
      removalAndRecoveryRequirements: [
        "review-application-owned-copy-and-operator-guide-preservation",
        "review-provider-account-retained-data-storage-and-cookie-disposition",
        "restore-non-analytics-layout-and-remove-unchanged-owned-surfaces",
        "verify-closed-analytics-and-multilingual-lifecycle",
      ],
    },
    ...(persistence ? [{
      identifier: "application-persistence",
      version: "0.2.0",
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful", "persistent-data"],
      removalPolicy: "export-and-remove",
      dependencies: ["app-foundation"],
      ...sharedCapabilityMetadata,
      supportedProfiles: ["app"],
      requiredPackages: ["drizzle-orm", "drizzle-kit", "@cloudflare/workers-types"],
      environmentVariables: ["STAGING_APPLICATION_DATABASE_ID", "PRODUCTION_APPLICATION_DATABASE_ID"],
      secrets: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
      platformResources: ["cloudflare-d1-database"],
      dataClassifications: ["application-owned-persistent-data"],
      retentionAssumptions: ["operator-approved-export-and-recovery-retention"],
      privilegedOperations: ["database-migration", "database-export", "database-restoration"],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: ["d1-prepared-statements", "d1-atomic-batch", "wrangler-migration-ledger"],
      ...projectEvidencePoints([
        createPackageEvidencePoint("persistence-orm-package", "application-persistence", "dependencies", "drizzle-orm", "0.45.2"),
        createPackageEvidencePoint("persistence-migration-tool-package", "application-persistence", "devDependencies", "drizzle-kit", "0.31.10"),
        createPackageEvidencePoint("persistence-worker-types-package", "application-persistence", "devDependencies", "@cloudflare/workers-types", "5.20261006.1"),
        createFileEvidencePoint("persistence-drizzle-configuration", "application-persistence", "apps/web/drizzle.config.ts", "managed"),
        createFileEvidencePoint("persistence-schema", "application-persistence", "apps/web/src/infrastructure/persistence/schema.ts", "application-owned"),
        createFileEvidencePoint("persistence-binding-specification", "application-persistence", "apps/web/tests/bindings/application-persistence.test.ts", "application-owned"),
        createFileEvidencePoint("persistence-test-schema", "application-persistence", "apps/web/tests/bindings/fixtures/schema.ts", "application-owned"),
        createFileEvidencePoint("persistence-test-worker", "application-persistence", "apps/web/tests/bindings/fixtures/worker.ts", "application-owned"),
        createFileEvidencePoint("persistence-test-table-migration", "application-persistence", "apps/web/tests/bindings/fixtures/migrations/0000_persistence_fixture.sql", "application-owned"),
        createFileEvidencePoint("persistence-test-index-migration", "application-persistence", "apps/web/tests/bindings/fixtures/migrations/0001_persistence_fixture_index.sql", "application-owned"),
        createFileEvidencePoint("persistence-migration-workflow", "application-persistence", ".github/workflows/migrate-application-database.yml", "managed"),
        createFileEvidencePoint("persistence-operator-guide", "application-persistence", "docs/application-persistence.md", "application-owned"),
        ...([
          createFileEvidencePoint("persistence-environment-mapping", "application-persistence", "apps/web/src/configuration/application-database.ts", "managed"),
          createFileEvidencePoint("persistence-environment-tests", "application-persistence", "apps/web/tests/unit/application-database-environment.test.ts", "application-owned"),
        ]),
        ...Object.entries(applicationPersistenceScripts).map(([name, command]) => createPackageJsonValueEvidencePoint(`persistence-${name.replaceAll(":", "-")}-script`, "application-persistence", `/scripts/${name}`, command)),
      ]),
      migrationPlanners: ["add-application-persistence-0-2-0", "remove-application-persistence-0-2-0"],
      verificationPlan: ["binding-runtime-tests", "migration-generation", "migration-replay", "database-environment-isolation", "export-and-removal-review", "typecheck", "next-build", "opennext-build"],
      documentationEvidenceRequirements: ["schema-and-migration-ownership", "environment-isolation-and-migration-authority", "backup-export-and-recovery-boundaries", "machine-and-human-removal-review"],
      removalAndRecoveryRequirements: ["review-exact-export-and-recovery-evidence", "review-required-uncertainty-dispositions", "preserve-application-owned-schema-and-migrations", "refuse-surviving-package-references", "separate-source-and-persistent-data-recovery"],
    } as const] : []),
    ...([{
      identifier: "contact-form-web3forms",
      version: "0.2.0",
      deliveryMode: "source-generated",
      stateClassifications: ["repository-stateful", "external-stateful", "persistent-data"],
      removalPolicy: "reviewed",
      dependencies: ["content-files", "section-composition"],
      ...sharedCapabilityMetadata,
      ...({ environmentVariables: ["NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY"] }),
      optionalIntegrations: ["analytics", "booking-calendly", "multilingual", "transactional-email-resend"],
      supportedProfiles: ["portfolio", "site", "app"],
      requiredPackages: [],
      platformResources: [],
      externalDomains: ["api.web3forms.com", "hcaptcha.com", "*.hcaptcha.com"],
      contentSecurityPolicyContributions: ["connect-src https://api.web3forms.com https://hcaptcha.com https://*.hcaptcha.com", "script-src https://hcaptcha.com https://*.hcaptcha.com", "frame-src https://hcaptcha.com https://*.hcaptcha.com", "style-src https://hcaptcha.com https://*.hcaptcha.com"],
      browserStorage: ["provider-controlled-hcaptcha-storage"],
      dataClassifications: ["contact-name", "reply-email-address", "contact-message", "provider-held-submissions", "provider-network-and-abuse-signals"],
      retentionAssumptions: ["operator-reviewed-web3forms-and-hcaptcha-retention", "provider-held-submissions-and-mailbox-copies"],
      privilegedOperations: ["configure-provider-form-and-captcha-enforcement", "submit-contact-notification"],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: ["browser-only-fixed-origin", "public-form-identifier-not-secret", "explicit-captcha-activation", "acknowledgement-is-not-inbox-delivery", "single-attempt-bounded-response-and-deadline", "uncertain-acceptance-no-automatic-retry"],
      ...projectEvidencePoints([
        createFileEvidencePoint("contact-settings", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/contact-settings.ts", "managed"),
        createFileEvidencePoint("contact-content-types", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/contact-content-source.d.ts", "application-owned"),
        createFileEvidencePoint("contact-content", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/contact-content.ts", "application-owned"),
        createFileEvidencePoint("contact-form", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/contact-form.tsx", "application-owned"),
        createFileEvidencePoint("web3forms-contact", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/web3forms-contact.tsx", "application-owned"),
        createFileEvidencePoint("contact-form-placement", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/contact-form-placement.tsx", "application-owned"),
        createFileEvidencePoint("submit-contact", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/submit-contact.ts", "application-owned"),
        createFileEvidencePoint("contact-hcaptcha", "contact-form-web3forms", "apps/web/src/integrations/contact-form-web3forms/hcaptcha.tsx", "application-owned"),
        createFileEvidencePoint("contact-content-english", "contact-form-web3forms", "apps/web/content/en-CA/contact-form-web3forms.yaml", "application-owned"),
        createFileEvidencePoint("contact-content-french", "contact-form-web3forms", "apps/web/content/fr-CA/contact-form-web3forms.yaml", "application-owned"),
        createFileEvidencePoint("contact-unit-tests", "contact-form-web3forms", "apps/web/tests/unit/web3forms-contact.test.ts", "application-owned"),
        createFileEvidencePoint("contact-component-tests", "contact-form-web3forms", "apps/web/tests/component/web3forms-contact.test.tsx", "application-owned"),
        ...([
          createFileEvidencePoint("contact-configuration-tests", "contact-form-web3forms", "apps/web/tests/unit/contact-configuration.test.ts", "application-owned"),
          createFileEvidencePoint("contact-availability-tests", "contact-form-web3forms", "apps/web/tests/component/contact-availability.test.tsx", "application-owned"),
        ]),
        createFileEvidencePoint("contact-browser-tests", "contact-form-web3forms", "apps/web/tests/e2e/web3forms-contact.spec.ts", "application-owned"),
        createFileEvidencePoint("contact-operator-guide", "contact-form-web3forms", "docs/contact-form-web3forms.md", "application-owned")
      ]),
      migrationPlanners: ["add-contact-form-web3forms-0-2-0", "remove-contact-form-web3forms-0-2-0"],
      verificationPlan: ["controlled-provider-contracts", "localized-form-and-captcha-lifecycle", "source-removal-and-coexistence", "typecheck", "next-build", "browser-development", "browser-preview"],
      documentationEvidenceRequirements: ["public-key-and-provider-enforcement-handoff", "privacy-retention-and-fallback", "acknowledgement-and-uncertain-outcomes"],
      removalAndRecoveryRequirements: ["review-public-form-identifier-and-provider-disposition", "review-submission-and-inbox-retention", "preserve-edited-application-surfaces", "refuse-surviving-contact-references", "separate-source-deployment-provider-and-data-recovery"],
    } as const]),
    ...(jobs ? [{
      identifier: "background-job-delivery",
      version: jobsVersion,
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["app-foundation"],
      ...sharedCapabilityMetadata,
      supportedProfiles: ["portfolio", "site", "app"],
      requiredPackages: [],
      platformResources: ["cloudflare-queue", "cloudflare-dead-letter-queue"],
      dataClassifications: ["opaque-operation-identifiers", "allowlisted-job-payloads"],
      retentionAssumptions: ["cloudflare-free-queue-retention-24-hours", "inspect-terminal-work-before-expiry"],
      privilegedOperations: ["dispatch-background-job", "consume-background-job"],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: ["dispatch-acceptance-is-not-completion", "stable-operation-identity", "repeat-safe-handlers", "bounded-native-retries", "inspectable-terminal-disposition", "side-effect-acknowledgement-ambiguity"],
      ...projectEvidencePoints(backgroundJobFiles.map(({ identifier, path, ownership }) =>
        createFileEvidencePoint(identifier, "background-job-delivery", path, ownership))),
      verificationPlan: ["job-contracts", "native-queue-delivery", "retry-exhaustion-and-terminal-inspection", "duplicate-and-out-of-order-safety", "timeout-cancellation-and-private-diagnostics", "whole-worker-execution", "fresh-generation-and-lifecycle-refusal"],
      documentationEvidenceRequirements: ["handler-repeat-safety-and-payload-policy", "retention-inspection-and-identity-preserving-recovery", "emulator-acknowledgement-limitation"],
      removalAndRecoveryRequirements: [...(["unsupported-lifecycle-refusal"]), "retain-queued-and-terminal-work", "operator-authorized-recovery", "separate-source-provider-and-queued-data-recovery"],
      ...({}),
    } as const] : []),
    ...([{
      identifier: "transactional-email-resend",
      version: snapshot.transactionalEmailResend,
      deliveryMode: "hybrid",
      stateClassifications: ["repository-stateful", "external-stateful"],
      removalPolicy: "reviewed",
      dependencies: ["app-foundation"],
      ...sharedCapabilityMetadata,
      supportedProfiles: ["portfolio", "site", "app"],
      requiredPackages: [],
      platformResources: [],
      environmentVariables: ["TRANSACTIONAL_EMAIL_FROM", "TRANSACTIONAL_EMAIL_DOMAIN", ...(["APPLICATION_ENVIRONMENT", "TRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS"])],
      secrets: ["RESEND_API_KEY"],
      externalDomains: ["api.resend.com"],
      dataClassifications: ["email-addresses", "transactional-message-content"],
      retentionAssumptions: ["provider-idempotency-window-24-hours", "operator-reviewed-provider-message-retention"],
      privilegedOperations: ["send-transactional-email"],
      threatReviewLevel: "elevated",
      adapterSemanticRequirements: ["provider-acceptance-is-not-delivery", "caller-idempotency-key", "single-attempt-deadline-and-cancellation", "ambiguous-acceptance-is-unknown", ...(["matched-build-runtime-target", "exact-nonproduction-recipient-allowlist", "target-validated-safe-event-labels"])],
      ...projectEvidencePoints([
        createFileEvidencePoint("transactional-email-sender-port", "transactional-email-resend", "apps/web/src/application/transactional-email-sender.ts", "managed"),
        createFileEvidencePoint("transactional-email-resend-adapter", "transactional-email-resend", "apps/web/src/infrastructure/resend/transactional-email-sender.ts", "managed"),
        createFileEvidencePoint("transactional-email-runtime-configuration", "transactional-email-resend", "apps/web/src/infrastructure/cloudflare/transactional-email-configuration.ts", "managed"),
        createFileEvidencePoint("transactional-email-server-composition", "transactional-email-resend", "apps/web/src/composition/server-transactional-email.ts", "managed"),
        createFileEvidencePoint("transactional-email-safe-events", "transactional-email-resend", "apps/web/src/infrastructure/observability/transactional-email-events.ts", "managed"),
        createFileEvidencePoint("transactional-email-provider-contract-tests", "transactional-email-resend", "apps/web/tests/unit/resend-transactional-email-sender.test.ts", "managed"),
        createFileEvidencePoint("transactional-email-composition-tests", "transactional-email-resend", "apps/web/tests/unit/server-transactional-email.test.ts", "managed"),
        createFileEvidencePoint("transactional-email-event-tests", "transactional-email-resend", "apps/web/tests/unit/transactional-email-events.test.ts", "managed"),
        createFileEvidencePoint("transactional-email-operator-guide", "transactional-email-resend", "docs/transactional-email.md", "application-owned"),
      ]),
      migrationPlanners: ["add-transactional-email-resend-0-2-0", "remove-transactional-email-resend-0-2-0"],
      verificationPlan: ["controlled-provider-contracts", "configuration-validation", "idempotency-timeout-cancellation", "privacy-safe-delivery-events", "source-removal-and-foundation-retention", ...(["same-artifact-runtime-target-guard", "nonproduction-recipient-refusal-before-transport", "independent-safe-event-target-refusal-and-labels"]), "typecheck", "next-build", "opennext-build"],
      documentationEvidenceRequirements: ["acceptance-and-idempotency-limitations", "sender-domain-and-scoped-credential-handoff", "privacy-and-provider-retention", "reviewed-source-removal", ...(["runtime-target-and-recipient-policy", "intercepted-independent-composition-example"])],
      removalAndRecoveryRequirements: ["review-provider-credential-and-retention-dispositions", "refuse-surviving-email-references", "preserve-application-owned-operator-guide", "retain-required-app-foundation", "separate-source-and-provider-recovery"],
    } as const]),
    ...([
          {
            identifier: "app-foundation",
            version: snapshot.appFoundation,
            deliveryMode: "hybrid",
            stateClassifications: ["repository-stateful"],
            removalPolicy: "reviewed",
            dependencies: [
              "deployment-cloudflare",
              "observability",
              "standards",
            ],
            ...sharedCapabilityMetadata,
            optionalIntegrations: [
              "analytics",
              "booking-calendly",
              "multilingual",
              "site-routing",
            ],
            supportedProfiles: ["portfolio", "site", "app"],
            requiredPackages: ["effect"],
            platformResources: [],
            adapterSemanticRequirements: [
              "cloudflare-version-metadata",
              "cloudflare-request-signal",
            ],
            ...projectEvidencePoints(appFoundationEvidencePoints),
            migrationPlanners: [],
            verificationPlan: [
              "request-context-contracts",
              "build-information-contracts",
              "effect-application-behavior",
              "cause-and-cancellation-contracts",
              "health-delivery-contracts",
              "whole-worker-execution",
              ...(["runtime-target-refusal-before-effects"]),
              "server-only-imports",
            ],
            documentationEvidenceRequirements: [
              "request-context-and-build-information-boundaries",
              "effect-application-and-health-delivery-boundaries",
              "cause-cancellation-and-whole-worker-claim-boundaries",
              "server-only-import-boundary",
            ],
            removalAndRecoveryRequirements: [
              "recover-exact-effect-dependency",
              "recover-whole-worker-verification-script",
              "recover-managed-application-source",
              "use-builder-kernel-lockfile-and-state-recovery",
              "no-supported-removal-or-back-transition",
            ],
          } as const,
        ]),
  ];
}

function createPackageVersionIssue(
  field: keyof CapabilityPackageVersions,
  packageName: string,
): ContractIssue {
  return {
    code: "CAPABILITY_PACKAGE_VERSION_INVALID",
    path: ["packageVersions", field],
    context: { packageName },
  };
}

export function createCapabilityCatalogSnapshot(
  packageVersions: CapabilityPackageVersions,
  snapshot: CapabilityCatalogSnapshot,
): ValidationResult<readonly CapabilityDescriptor[]> {
  const versionIssues: ContractIssue[] = [];
  const snapshotInput: unknown = snapshot;
  const supportedSnapshot = supportedEnvironmentSnapshots.find((candidate) => snapshotInput !== null && typeof snapshotInput === "object" &&
    Object.keys(snapshotInput).length === Object.keys(candidate).length &&
    Object.entries(candidate).every(([key, value]) => Reflect.get(snapshotInput, key) === value));

  const standardsView = supportedSnapshot === undefined ? undefined
    : standardsViewForVersion(supportedSnapshot.applicationPersistence !== undefined, supportedSnapshot.standards);
  const knownStandardsPin = packageVersions.standards === standardsVersions.legacy.packageVersion ||
    packageVersions.standards === standardsVersions.released.packageVersion;
  if (!semanticVersionSchema.safeParse(packageVersions.standards).success ||
      (knownStandardsPin && standardsView !== undefined && packageVersions.standards !== standardsVersions[standardsView].packageVersion)) {
    versionIssues.push(createPackageVersionIssue("standards", "@egeria-systems/standards"));
  }
  if (!semanticVersionSchema.safeParse(packageVersions.observability).success) {
    versionIssues.push(createPackageVersionIssue("observability", "@egeria-systems/observability"));
  }
  if (supportedSnapshot === undefined) {
    versionIssues.push({ code: "CAPABILITY_DESCRIPTOR_VERSION_INVALID", path: ["snapshot"], context: { reason: "unsupported-tuple" } });
  }
  if (versionIssues.length > 0 || supportedSnapshot === undefined) {
    return { ok: false, issues: versionIssues };
  }

  const catalog: CapabilityDescriptor[] = [];
  const catalogIssues: ContractIssue[] = [];

  const descriptors = createDescriptors(packageVersions, supportedSnapshot);
  for (const [index, descriptor] of descriptors.entries()) {
    const parsed = capabilityDescriptorSchema.safeParse(descriptor);

    if (parsed.success) {
      catalog.push(parsed.data);
    } else {
      catalogIssues.push({
        code: "CAPABILITY_CATALOG_INVALID",
        path: ["catalog", index],
        context: { reason: parsed.error.issues[0]?.code ?? "unknown" },
      });
    }
  }

  return catalogIssues.length > 0
    ? { ok: false, issues: catalogIssues }
    : { ok: true, value: catalog };
}

export function createCapabilityCatalog(
  packageVersions: CapabilityPackageVersions,
): ValidationResult<readonly CapabilityDescriptor[]> {
  return createCapabilityCatalogSnapshot(
    packageVersions,
    applicationEnvironmentSnapshotFor(true, true, false,
      packageVersions.standards === standardsVersions.legacy.packageVersion ? "legacy" : "released", "current"),
  );
}
