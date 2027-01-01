import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";

import {
  createCapabilityCatalogSnapshot,
  applicationPersistenceScripts,
  applicationEnvironmentScripts,
  applicationEnvironmentVerificationScripts,
  persistenceDeploymentScripts,
  retainsDeploymentConfiguration,
  type CapabilityCatalogSnapshot,
  type CapabilityPackageVersions,
} from "../catalog/capability-catalog.js";
import { createGenerationRenderingContext, isApplicationEnvironmentRenderingContext, withCurrentDependencyPolicy, withStandardsView } from "../catalog/verified-package-versions.js";
import { globModuleEntriesPatch } from "./recipe-lockfiles.js";
import { currentGlobDependencyPolicy, currentGlobVersion, currentJsYamlVersion, currentMinimatchDependencyPolicy, currentMinimatchVersion, currentWsVersion, currentNextVersion, currentParse5DependencyPolicy, currentViteDependencyPolicy, nextVersionForDependencyPolicy, openNextVersionForDependencyPolicy, type RetainedDependencyPolicy } from "./recipe-lockfile-versions.js";
import { applicationBoundaryLauncher, backgroundJobDeliveryVersions, standardsTypecheck, standardsVersions, standardsViewForVersion, type ManagedSurfaceDescriptor, type StandardsView } from "../contracts/capability.js";
import {
  type ProjectConfiguration,
  type AnalyticsSettings,
  type CalendlyBookingSettings,
  type Web3FormsContactSettings,
  projectConfigurationSchema,
} from "../contracts/project.js";
import type {
  ContractIssue,
  ValidationResult,
} from "../contracts/result.js";
import { validateContract } from "../contracts/result.js";
import {
  createFileSurfaceDescriptor,
  createJsonValueSurfaceDescriptor,
} from "../contracts/surface-target.js";
import { materializeInstalledSurfaces } from "../ownership/materialize-surfaces.js";
import type { ProfileIdentifier, ProfileRecipe } from "../contracts/profile.js";
import {
  resolveCapabilities,
  type ResolvedCapabilities,
} from "../resolution/resolve-capabilities.js";
import { stringifyCanonicalJson } from "../serialization/canonical-json.js";
import {
  createTemplateCatalog,
  freshAnalyticsConsentView,
  retainedRoutingSpecificationTemplate,
  type AnalyticsConsentView,
  type RetainedAnalyticsConsentView,
  type TemplateCatalogEntry,
} from "./template-catalog.js";
import {
  renderTemplateSource,
  type TemplateTokens,
} from "./render-template.js";

export type GenerationRequest = Readonly<{
  profile: ProfileIdentifier;
  projectName: string;
  displayName: string;
  analytics?: AnalyticsSettings;
  bookingCalendly?: CalendlyBookingSettings;
  contactFormWeb3Forms?: Web3FormsContactSettings;
  multilingual?: true;
  applicationPersistence?: true;
  transactionalEmailResend?: true;
  backgroundJobDelivery?: true;
  packageVersions: CapabilityPackageVersions;
}>;

export type ApplicationEnvironmentGenerationRequest = GenerationRequest;

export type GeneratedFile = Readonly<{
  path: string;
  content: Uint8Array;
}>;

export type RenderedSkeleton<P = ProjectConfiguration> = Readonly<{
  project: P;
  resolved: ResolvedCapabilities;
  files: readonly GeneratedFile[];
  surfaces: readonly ManagedSurfaceDescriptor[];
}>;

export type SkeletonRenderingContext = Readonly<{
  catalogSnapshot: CapabilityCatalogSnapshot;
  profiles: readonly ProfileRecipe[];
  projectSchemaVersion: "2.0.0";
  retainAppFoundation?: true;
  retainedAnalyticsConsentView?: RetainedAnalyticsConsentView;
  retainSections?: true;
  retainPublicContentRouting?: true;
  retainDuplicateLocalizedNavigation?: true;
  retainPersistenceTarget?: true;
  retainDependencyPolicy?: RetainedDependencyPolicy;
  retainHealthDelivery?: true;
  retainObservabilityTransport?: true;
  retainResendTransport?: true;
  retainRoutingSpecification?: true;
  retainBookingBrowserSpecification?: true;
  retainContactBrowserSpecification?: true;
}>;

export type ApplicationEnvironmentRenderingContext = SkeletonRenderingContext;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const templateRoot = new URL("../../templates/", import.meta.url);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function generatedIssue(
  code: string,
  path: readonly (string | number)[],
  reason: string,
): ValidationResult<never> {
  return {
    ok: false,
    issues: [{ code, path, context: { reason } }],
  };
}

function createProject(
  request: GenerationRequest,
  resolved: ResolvedCapabilities,
): ValidationResult<ProjectConfiguration> {
  const value = {
    schemaVersion: "2.0.0",
    builderCompatibility: "0.0.0",
    project: {
      name: request.projectName,
      displayName: request.displayName,
      defaultLocale: "en-CA",
    },
    originProfile: request.profile,
    recipeVersion: resolved.recipeVersion,
    platformAdapter: "cloudflare-workers",
    selectedCapabilities: resolved.capabilities.map(
      ({ identifier }) => identifier,
    ),
    capabilitySettings: {
      ...(request.analytics === undefined
        ? {}
        : { analytics: request.analytics }),
      ...(request.bookingCalendly === undefined
        ? {}
        : { "booking-calendly": request.bookingCalendly }),
    },
    ejectedAreas: [],
  };
  return validateContract(projectConfigurationSchema, value);
}

function remapTokenIssues(
  issues: readonly ContractIssue[],
  index: number,
): readonly ContractIssue[] {
  return issues.map((issue) => ({
    ...issue,
    path: ["templates", index, "tokens"],
  }));
}

export async function renderTemplateCatalogEntry(
  entry: TemplateCatalogEntry,
  index: number,
  root: URL,
  tokens: TemplateTokens,
): Promise<ValidationResult<GeneratedFile>> {
  if (entry.contentKind === "binary") {
    try {
      const source = await readFile(new URL(entry.source, root));

      return {
        ok: true,
        value: {
          path: entry.destination,
          content: new Uint8Array(source),
        },
      };
    } catch {
      return generatedIssue(
        "TEMPLATE_READ_FAILED",
        ["templates", index, "source"],
        "read-failed",
      );
    }
  }

  let source: string;

  try {
    source = await readFile(new URL(entry.source, root), "utf8");
  } catch {
    return generatedIssue(
      "TEMPLATE_READ_FAILED",
      ["templates", index, "source"],
      "read-failed",
    );
  }

  const rendered = renderTemplateSource({
    source: entry.source,
    text: source,
    tokens,
  });

  if (!rendered.ok) {
    return {
      ok: false,
      issues: remapTokenIssues(rendered.issues, index),
    };
  }

  return {
    ok: true,
    value: {
      path: entry.destination,
      content: encoder.encode(rendered.value),
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype ||
      Reflect.getPrototypeOf(value) === null)
  );
}

function enrichApplicationManifest(
  files: readonly GeneratedFile[],
  packageVersions: CapabilityPackageVersions,
  profile: ProfileIdentifier,
  persistence: boolean,
  foundation: boolean,
  includeGlobPatch: boolean,
  standardsView: StandardsView,
  dependencyPolicy: RetainedDependencyPolicy | undefined,
): ValidationResult<readonly GeneratedFile[]> {
  const manifestIndex = files.findIndex(
    ({ path }) => path === "apps/web/package.json",
  );
  const manifestFile = files[manifestIndex];

  if (manifestFile === undefined) {
    return generatedIssue(
      "GENERATED_MANIFEST_INVALID",
      ["files", "apps/web/package.json"],
      "missing-file",
    );
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(decoder.decode(manifestFile.content)) as unknown;
  } catch {
    return generatedIssue(
      "GENERATED_MANIFEST_INVALID",
      ["files", "apps/web/package.json"],
      "invalid-json",
    );
  }

  if (
    !isPlainObject(manifest) ||
    !isPlainObject(manifest.scripts) ||
    !isPlainObject(manifest.dependencies) ||
    !isPlainObject(manifest.devDependencies)
  ) {
    return generatedIssue(
      "GENERATED_MANIFEST_INVALID",
      ["files", "apps/web/package.json"],
      "missing-section",
    );
  }

  const enrichedManifest = {
    ...manifest,
    scripts: {
      ...manifest.scripts,
      ...applicationEnvironmentScripts,
      ...applicationEnvironmentVerificationScripts,
      ...(standardsView === "released" && foundation ? { typecheck: standardsTypecheck(standardsView, foundation) } : {}),
      ...(foundation
        ? { "test:integration:cloudflare": "vitest run --config vitest.cloudflare.config.ts" }
        : {}),
      ...(persistence ? { ...applicationPersistenceScripts, ...persistenceDeploymentScripts } : {}),
    },
    dependencies: {
      ...manifest.dependencies,
      "@egeria-systems/observability": packageVersions.observability,
      "@opennextjs/cloudflare": openNextVersionForDependencyPolicy(dependencyPolicy),
      next: nextVersionForDependencyPolicy(dependencyPolicy),
      ...(foundation ? { effect: "4.0.0-rc.112" } : {}),
      ...(persistence ? { "drizzle-orm": "0.45.2" } : {}),
    },
    devDependencies: {
      ...manifest.devDependencies,
      "@egeria-systems/standards": packageVersions.standards,
      ...(persistence ? { "@cloudflare/workers-types": "5.20261006.1", "drizzle-kit": "0.31.10" } : {}),
      ...(profile !== "portfolio"
        ? { "eslint-config-next": "16.3.3" }
        : {}),
    },
  };
  const nextFiles = files.map((file, index) => {
    if (index === manifestIndex) {
      return {
        path: file.path,
        content: encoder.encode(`${stringifyCanonicalJson(enrichedManifest)}\n`),
      };
    }
    if (file.path === "apps/web/tsconfig.json") {
      const configuration = JSON.parse(decoder.decode(file.content)) as { compilerOptions: Record<string, unknown> };
      return { path: file.path, content: encoder.encode(`${stringifyCanonicalJson({ ...configuration, compilerOptions: { ...configuration.compilerOptions, allowImportingTsExtensions: true } })}\n`) };
    }
    if (file.path === ".gitignore") {
      return { path: file.path, content: encoder.encode(`${decoder.decode(file.content)}.dev.vars*\n!.dev.vars.example\n`) };
    }
    if (file.path === "README.md") {
      return { path: file.path, content: encoder.encode(`${decoder.decode(file.content)}\nSee [Application environments](docs/environments.md) for build inputs, runtime targets and local recovery.\n`) };
    }
    if (file.path === "pnpm-workspace.yaml") {
      let workspaceSource = decoder.decode(file.content);
      const renewGlob = dependencyPolicy === currentGlobDependencyPolicy;
      const globVersion = renewGlob ? currentGlobVersion : "14.0.6";
      if (foundation) {
        const workspace = parseDocument(workspaceSource);
        workspace.setIn(["allowBuilds", "msgpackr-extract"], false);
        if (persistence) workspace.setIn(["overrides", "@esbuild-kit/core-utils>esbuild"], "0.25.4");
        workspaceSource = workspace.toString();
      }
      {
        const plugin = `@next/eslint-plugin-next@${profile === "portfolio" ? "16.3.0" : "16.3.3"}`;
        workspaceSource = workspaceSource.replace("overrides:\n", `overrides:\n  "${plugin}>fast-glob": "-"\n`);
        workspaceSource += `\npatchedDependencies:\n  "${plugin}": "patches/next-eslint-plugin-next.patch"\n`;
        if (includeGlobPatch) workspaceSource += `  "glob@${globVersion}": "${globModuleEntriesPatch.path}"\n`;
      }
      const currentNext = nextVersionForDependencyPolicy(dependencyPolicy) === currentNextVersion;
      const patchedVite = dependencyPolicy === currentViteDependencyPolicy || currentNext;
      const viteVersion = patchedVite ? "8.2.6" : "8.2.4";
      const rolldownVersion = patchedVite ? "1.2.19" : "1.2.5";
      if (!patchedVite) {
        workspaceSource = workspaceSource.replace("minimumReleaseAgeExclude:\n", 'minimumReleaseAgeExclude:\n  - "vite@8.2.4"\n');
      }
      workspaceSource = workspaceSource.replace("overrides:\n",
        `overrides:\n  "vite@>=8.2.0 <${viteVersion}": "${viteVersion}"\n  "vite@${viteVersion}>rolldown": "${rolldownVersion}"\n  "vite@${viteVersion}>postcss": "8.5.26"\n`);
      if (currentNext) {
        workspaceSource = workspaceSource
          .replace('"next@>=16.2.0 <16.4.5": 16.4.5', '"next@>=16.2.0 <16.5.2": 16.5.2')
          .replace('"undici@": 6.29.1', '"undici@": 6.29.2')
          .replace('"miniflare>undici": 7.30.1', '"miniflare>undici": 7.30.4')
          .replace('"jsdom>undici": 8.12.2', '"jsdom>undici": 8.14.1')
          .replace('  "@node-minify/core@9.0.2>glob": "14.0.6"\n', "")
          .replace('"@opennextjs/cloudflare@1.20.12>glob": "14.0.6"', `"@opennextjs/cloudflare@1.20.20>glob": "${globVersion}"`);
      }
      if (dependencyPolicy === currentParse5DependencyPolicy || dependencyPolicy === currentMinimatchDependencyPolicy || renewGlob) {
        const minimatchVersion = dependencyPolicy === currentParse5DependencyPolicy ? "11.0.10" : currentMinimatchVersion;
        workspaceSource = workspaceSource.replace(
          '"minimatch@>=7.0.0 <11.0.8": "11.0.8"',
          `"minimatch@>=7.0.0 <${minimatchVersion}": "${minimatchVersion}"\n  "parse5@>=8.0.0 <8.1.1": "8.1.1"`,
        );
      }
      if (renewGlob) {
        workspaceSource = workspaceSource
          .replace('"miniflare@5.20261006.0-alpha>ws": "8.23.0"', `"miniflare@5.20261006.0-alpha>ws": "${currentWsVersion}"`)
          .replace('"js-yaml@>=4.0.0 <4.3.2": 4.3.2', `"js-yaml@>=4.0.0 <${currentJsYamlVersion}": ${currentJsYamlVersion}`);
      }
      return { path: file.path, content: encoder.encode(workspaceSource) };
    }
    return file;
  });

  return { ok: true, value: nextFiles };
}

function createFileSurface(
  identifier: string,
  path: string,
  ownership: "managed" | "application-owned",
): ManagedSurfaceDescriptor {
  return createFileSurfaceDescriptor({
    identifier,
    owner: { kind: "builder-kernel" },
    path,
    ownership,
  });
}

function createPackageSurface(
  identifier: string,
  pointer: string,
): ManagedSurfaceDescriptor {
  return createJsonValueSurfaceDescriptor(
    {
      identifier,
      owner: { kind: "builder-kernel" },
      path: "apps/web/package.json",
      ownership: "merge-managed",
    },
    pointer,
  );
}

function createBuilderSurfaces(includeGlobPatch: boolean, includeApplicationBoundaryScript: boolean): readonly ManagedSurfaceDescriptor[] {
  return [
    ...(includeGlobPatch ? [createFileSurface(globModuleEntriesPatch.identifier, globModuleEntriesPatch.path, "managed")] : []),
    ...(includeApplicationBoundaryScript
      ? [createFileSurface(applicationBoundaryLauncher.identifier, applicationBoundaryLauncher.path, "managed")]
      : []),
    createFileSurface("builder-literal-lint-roots-patch", "patches/next-eslint-plugin-next.patch", "managed"),
    ...[
      createFileSurface("builder-application-environment-guide", "docs/environments.md", "application-owned"),
      createFileSurface("builder-build-environment-example", "apps/web/.env.example", "application-owned"),
      createFileSurface("builder-runtime-environment-example", "apps/web/.dev.vars.example", "application-owned"),
    ],
    createFileSurface("builder-gitignore", ".gitignore", "application-owned"),
    createFileSurface("builder-node-version", ".nvmrc", "managed"),
    createFileSurface(
      "builder-root-instructions",
      "AGENTS.md",
      "application-owned",
    ),
    createFileSurface("builder-readme", "README.md", "application-owned"),
    createFileSurface(
      "builder-root-package-manifest",
      "package.json",
      "managed",
    ),
    createFileSurface(
      "builder-workspace-configuration",
      "pnpm-workspace.yaml",
      "managed",
    ),
    createFileSurface(
      "builder-web-instructions",
      "apps/web/AGENTS.md",
      "application-owned",
    ),
    createFileSurface(
      "builder-root-layout",
      "apps/web/app/layout.tsx",
      "application-owned",
    ),
    createFileSurface(
      "builder-home-route",
      "apps/web/app/page.tsx",
      "application-owned",
    ),
    createPackageSurface("builder-web-package-name", "/name"),
    createPackageSurface("builder-web-package-version", "/version"),
    createPackageSurface("builder-web-package-private", "/private"),
    createPackageSurface("builder-web-package-type", "/type"),
    createPackageSurface("builder-web-build-script", "/scripts/build"),
    createPackageSurface(
      "builder-web-cloudflare-build-script",
      "/scripts/build:cloudflare",
    ),
    createPackageSurface(
      "builder-web-cloudflare-type-generation-script",
      "/scripts/cf-typegen",
    ),
    createPackageSurface("builder-web-development-script", "/scripts/dev"),
    createPackageSurface("builder-web-lint-script", "/scripts/lint"),
    createPackageSurface("builder-web-preview-script", "/scripts/preview"),
    createPackageSurface(
      "builder-web-typecheck-script",
      "/scripts/typecheck",
    ),
    createPackageSurface("builder-web-package-next", "/dependencies/next"),
    createPackageSurface("builder-web-package-react", "/dependencies/react"),
    createPackageSurface(
      "builder-web-package-react-dom",
      "/dependencies/react-dom",
    ),
    createPackageSurface(
      "builder-web-package-types-node",
      "/devDependencies/@types~1node",
    ),
    createPackageSurface(
      "builder-web-package-types-react",
      "/devDependencies/@types~1react",
    ),
    createPackageSurface(
      "builder-web-package-types-react-dom",
      "/devDependencies/@types~1react-dom",
    ),
    createPackageSurface(
      "builder-web-package-eslint",
      "/devDependencies/eslint",
    ),
    createPackageSurface(
      "builder-web-package-eslint-next",
      "/devDependencies/eslint-config-next",
    ),
    createPackageSurface(
      "builder-web-package-typescript",
      "/devDependencies/typescript",
    ),
    createPackageSurface(
      "builder-web-package-typescript-eslint",
      "/devDependencies/typescript-eslint",
    ),
  ];
}

function createDesiredSurfaces(
  resolved: ResolvedCapabilities,
  includeGlobPatch: boolean,
  includeApplicationBoundaryScript: boolean,
): readonly ManagedSurfaceDescriptor[] {
  return [
    ...resolved.capabilities.flatMap(({ managedSurfaces }) => managedSurfaces),
    ...createBuilderSurfaces(includeGlobPatch, includeApplicationBoundaryScript),
  ].sort((left, right) => compareText(left.identifier, right.identifier));
}

const publicBuildProviderFragments = {
  contact: {
    imports: 'import { resolveContactSettings } from "../integrations/contact-form-web3forms/contact-settings.ts";\n',
    inputFields: "  contactAccessKey?: unknown;\n",
    reads: "    contactAccessKey: process.env.NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY,\n",
    validation: [
      "  const contact = resolveContactSettings(input.contactAccessKey, target);",
      '  if (!contact.ok) return { ok: false, source: "contact", ...contact.issue } as const;',
    ].join("\n") + "\n",
    values: '    NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY: contact.settings?.accessKey ?? "",\n',
  },
  booking: {
    imports: 'import { resolveBookingDestination } from "../integrations/booking-calendly/booking-settings.ts";\n',
    inputFields: "  bookingUrl?: unknown;\n",
    reads: "    bookingUrl: process.env.NEXT_PUBLIC_CALENDLY_URL,\n",
    validation: [
      "  const booking = resolveBookingDestination(input.bookingUrl, target);",
      '  if (!booking.ok) return { ok: false, source: "booking", ...booking.issue } as const;',
    ].join("\n") + "\n",
    values: '    NEXT_PUBLIC_CALENDLY_URL: booking.destination ?? "",\n',
  },
  analytics: {
    imports: [
      'import { resolveAnalyticsConfiguration, type AnalyticsConfigurationInput } from "../integrations/analytics/analytics-configuration.ts";',
      'import { analyticsSettings } from "../integrations/analytics/analytics-settings.ts";',
    ].join("\n") + "\n",
    inputFields: '  analytics: Omit<AnalyticsConfigurationInput, "siteUrl" | "enabled"> & { enabled: string | undefined };\n',
    reads: [
      "    analytics: {",
      "      enabled: process.env.NEXT_PUBLIC_ANALYTICS_ENABLED,",
      "      cloudflareToken: process.env.NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN,",
      "      googleMeasurementId: process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID,",
      "      clarityProjectId: process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID,",
      "      googleSiteVerification: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION,",
      "    },",
    ].join("\n") + "\n",
    validation: [
      "  const analytics = resolveAnalyticsConfiguration(analyticsSettings, { ...input.analytics, siteUrl: input.siteUrl }, target);",
      '  if (!analytics.ok) return { ok: false, source: "analytics", ...analytics.issue } as const;',
    ].join("\n") + "\n",
    values: [
      '    NEXT_PUBLIC_ANALYTICS_ENABLED: input.analytics.enabled ?? "",',
      '    NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN: analytics.configuration.cloudflareToken ?? "",',
      '    NEXT_PUBLIC_GA4_MEASUREMENT_ID: analytics.configuration.googleMeasurementId ?? "",',
      '    NEXT_PUBLIC_CLARITY_PROJECT_ID: analytics.configuration.clarityProjectId ?? "",',
      '    NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION: analytics.configuration.googleSiteVerification ?? "",',
    ].join("\n") + "\n",
  },
} as const;

export function analyticsConsentViewFor(context: ApplicationEnvironmentRenderingContext): AnalyticsConsentView {
  return context.retainedAnalyticsConsentView ?? freshAnalyticsConsentView;
}

function projectIdentityTokens(project: ProjectConfiguration): TemplateTokens {
  return {
    projectName: project.project.name,
    displayNameJson: JSON.stringify(project.project.displayName),
    workerName: project.project.name,
  };
}

export function renderRetainedRoutingSpecification(project: ProjectConfiguration): Promise<ValidationResult<GeneratedFile>> {
  return renderTemplateCatalogEntry(
    retainedRoutingSpecificationTemplate(project.selectedCapabilities.includes("multilingual")),
    0,
    templateRoot,
    projectIdentityTokens(project),
  );
}

export async function renderProjectTemplates(
  project: ProjectConfiguration,
  destinations?: ReadonlySet<string>,
  consentView: AnalyticsConsentView = freshAnalyticsConsentView,
  retainDeployment = false,
  checkedJobAttempts = false,
  retainSections?: true,
  retainPublicContentRouting?: true,
  retainPersistenceTarget?: true,
  retainDependencyPolicy?: RetainedDependencyPolicy,
  retainHealthDelivery?: true,
  retainDuplicateLocalizedNavigation?: true,
  retainObservabilityTransport?: true,
  retainResendTransport?: true,
  releasedStandards = false,
  retainRoutingSpecification?: true,
  retainBookingBrowserSpecification?: true,
  retainContactBrowserSpecification?: true,
): Promise<ValidationResult<GeneratedFile[]>> {
  const selected = project.selectedCapabilities;
  const analytics = project.capabilitySettings.analytics;
  const booking = project.capabilitySettings["booking-calendly"];
  const contactForm = selected.includes("contact-form-web3forms");
  const multilingual = selected.includes("multilingual");
  const jobsSelected = selected.includes("background-job-delivery");
  const templateCatalogResult = createTemplateCatalog(
    project.originProfile,
    booking !== undefined,
    project.recipeVersion,
    multilingual,
    analytics !== undefined,
    selected.includes("application-persistence"),
    selected.includes("app-foundation"),
    selected.includes("transactional-email-resend"),
    contactForm,
    jobsSelected,
    consentView,
    retainDeployment,
    checkedJobAttempts,
    retainSections,
    retainPublicContentRouting,
    retainPersistenceTarget,
    retainDependencyPolicy,
    retainHealthDelivery,
    retainDuplicateLocalizedNavigation,
    retainObservabilityTransport,
    retainResendTransport,
    releasedStandards,
    retainRoutingSpecification,
    retainBookingBrowserSpecification,
    retainContactBrowserSpecification,
  );
  if (!templateCatalogResult.ok) {
    return templateCatalogResult;
  }

  const buildFragments = [
    ...(contactForm ? [publicBuildProviderFragments.contact] : []),
    ...(booking === undefined ? [] : [publicBuildProviderFragments.booking]),
    ...(analytics === undefined ? [] : [publicBuildProviderFragments.analytics]),
  ];
  const tokens: TemplateTokens = {
    ...projectIdentityTokens(project),
    workerEntryJson: JSON.stringify(jobsSelected ? "worker.mjs" : ".open-next/worker.js"),
    publicNextBuildIdConfiguration: checkedJobAttempts ? [
      "  generateBuildId: async () => {",
      '    if (buildId === undefined) throw new Error("APPLICATION_BUILD_INVALID:BUILD_SOURCE_REVISION:missing");',
      "    return buildId;",
      "  },",
    ].join("\n") : "  ...(buildId === undefined ? {} : { generateBuildId: async () => buildId }),",
    publicBuildProviderImports: buildFragments.map(fragment => fragment.imports).join(""),
    publicBuildProviderInputFields: buildFragments.map(fragment => fragment.inputFields).join(""),
    publicBuildProviderReads: buildFragments.map(fragment => fragment.reads).join(""),
    publicBuildProviderValidation: buildFragments.map(fragment => fragment.validation).join(""),
    publicBuildProviderValues: buildFragments.map(fragment => fragment.values).join(""),
    ...(analytics === undefined
      ? {}
      : {
          analyticsSettingsJson: JSON.stringify(analytics, null, 2),
        }),
    ...(booking === undefined ? {} : {
      calendlyModeJson: JSON.stringify(booking.mode),
    }),
  };
  const files: GeneratedFile[] = [];

  for (const [index, entry] of templateCatalogResult.value.entries()) {
    if (destinations !== undefined && !destinations.has(entry.destination)) continue;
    const result = await renderTemplateCatalogEntry(
      entry,
      index,
      templateRoot,
      tokens,
    );
    if (!result.ok) {
      return result;
    }
    files.push(result.value);
  }

  const publicInputs = [
    ...(contactForm ? ["NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY"] : []),
    ...(booking === undefined ? [] : ["NEXT_PUBLIC_CALENDLY_URL"]),
    ...(analytics === undefined ? [] : ["NEXT_PUBLIC_ANALYTICS_ENABLED",
      ...(analytics.providers.cloudflareWebAnalytics === undefined ? [] : ["NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN"]),
      ...(analytics.providers.googleAnalytics4 === undefined ? [] : ["NEXT_PUBLIC_GA4_MEASUREMENT_ID"]),
      ...(analytics.providers.microsoftClarity === undefined ? [] : ["NEXT_PUBLIC_CLARITY_PROJECT_ID"]),
      ...(analytics.operationalIntegrations.googleSearchConsole === undefined ? [] : ["NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION"]),
    ]),
  ];
  for (const [path, jobs] of [
    [".github/workflows/quality.yml", ["verify"]],
    [".github/workflows/deploy.yml", ["verify-source", "staging", "production"]],
  ] as const) {
    const workflowIndex = files.findIndex(file => file.path === path);
    const workflowFile = files[workflowIndex];
    if (workflowFile === undefined) continue;
    const workflow = parseDocument(decoder.decode(workflowFile.content));
    for (const job of jobs) {
      const local = job === "verify" || job === "verify-source";
      const target = local ? "development" : job;
      const publicValue = (key: string): string => local ? (key === "NEXT_PUBLIC_ANALYTICS_ENABLED" ? "false" : "") : "${{ vars." + key + " }}";
      const set = (key: string, value: string): void => { workflow.setIn(["jobs", job, "env", key], value); };
      if (job === "verify") {
        set("APPLICATION_ENVIRONMENT", "development");
        set("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
        set("BUILD_SOURCE_REVISION", "${{ github.sha }}");
      }
      for (const key of publicInputs) set(key, publicValue(key));
      if (contactForm) set("CONTACT_TEST_EXPECTED_ACCESS_KEY", publicValue("NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY"));
      if (booking !== undefined) {
        set("BOOKING_TEST_EXPECTED_URL", publicValue("NEXT_PUBLIC_CALENDLY_URL"));
        set("BOOKING_TEST_MODE", booking.mode);
        set("BOOKING_TEST_MULTILINGUAL", String(multilingual));
      }
      if (analytics !== undefined) {
        set("ANALYTICS_TEST_BUILD_FLAG", publicValue("NEXT_PUBLIC_ANALYTICS_ENABLED"));
        set("ANALYTICS_TEST_TARGET", target);
        set("ANALYTICS_TEST_EXPECTED_SITE_ORIGIN", local ? "http://localhost:3000" : "${{ vars.NEXT_PUBLIC_SITE_URL }}");
        for (const [expectation, input] of [
          ["CLOUDFLARE_TOKEN", "NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN"], ["GA4_ID", "NEXT_PUBLIC_GA4_MEASUREMENT_ID"],
          ["CLARITY_ID", "NEXT_PUBLIC_CLARITY_PROJECT_ID"], ["VERIFICATION", "NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION"],
        ] as const) set(`ANALYTICS_TEST_EXPECTED_${expectation}`, publicInputs.includes(input) && (expectation !== "VERIFICATION" || target === "production") ? publicValue(input) : "");
      }
    }
    files[workflowIndex] = { ...workflowFile, content: encoder.encode(workflow.toString()) };
  }
  return { ok: true, value: files };
}

export async function renderSkeleton(
  request: GenerationRequest,
  context?: SkeletonRenderingContext,
): Promise<ValidationResult<RenderedSkeleton>> {
  if (context === undefined) {
    context = createGenerationRenderingContext(request.applicationPersistence === true, request.transactionalEmailResend === true, request.backgroundJobDelivery === true);
    if (request.packageVersions.standards === standardsVersions.legacy.packageVersion) {
      context = withStandardsView(context, "legacy");
    }
    context = withCurrentDependencyPolicy(context);
  }
  if (!isApplicationEnvironmentRenderingContext(context)) return generatedIssue("APPLICATION_ENVIRONMENT_CONTEXT_INVALID", ["context"], "unsupported-context");
  if (Object.hasOwn(request, "contactFormWeb3Forms") && request.contactFormWeb3Forms !== true) {
    return generatedIssue("PROJECT_GENERATION_REQUEST_INVALID", ["request", "contactFormWeb3Forms"], "invalid-selection");
  }
  if ((request.backgroundJobDelivery === true) !== (context.catalogSnapshot.backgroundJobDelivery !== undefined)) {
    return generatedIssue("APPLICATION_ENVIRONMENT_CONTEXT_INVALID", ["context"], "selection-mismatch");
  }
  if ((request.applicationPersistence === true) !== (context.catalogSnapshot.applicationPersistence === "0.2.0")) {
    return generatedIssue("APPLICATION_ENVIRONMENT_CONTEXT_INVALID", ["context"], "selection-mismatch");
  }
  const packageVersions: CapabilityPackageVersions = {
    standards: request.packageVersions.standards,
    observability: request.packageVersions.observability,
  };
  const renderingContext = context;
  const standardsView = standardsViewForVersion(request.applicationPersistence === true, renderingContext.catalogSnapshot.standards);
  if (standardsView === undefined) return generatedIssue("APPLICATION_ENVIRONMENT_CONTEXT_INVALID", ["context"], "unsupported-context");
  const retainedFoundation = context.retainAppFoundation === true;
  const catalogResult = createCapabilityCatalogSnapshot(packageVersions, renderingContext.catalogSnapshot);
  if (!catalogResult.ok) {
    return catalogResult;
  }

  const resolutionResult = resolveCapabilities(
    {
      profile: request.profile,
      ...(
        request.contactFormWeb3Forms === undefined &&
        request.analytics === undefined &&
        request.bookingCalendly === undefined &&
        request.multilingual !== true && request.applicationPersistence !== true && request.transactionalEmailResend !== true && request.backgroundJobDelivery !== true && !retainedFoundation
          ? {}
          : {
              requestedCapabilities: [
                ...(request.contactFormWeb3Forms === undefined ? [] : ["contact-form-web3forms"]),
                ...(request.analytics === undefined ? [] : ["analytics"]),
                ...(request.bookingCalendly === undefined
                  ? []
                  : ["booking-calendly"]),
                ...(request.multilingual === true ? ["multilingual"] : []),
                ...(request.applicationPersistence === true ? ["application-persistence"] : []),
                ...(request.transactionalEmailResend === true ? ["transactional-email-resend"] : []),
                ...(request.backgroundJobDelivery === true ? ["background-job-delivery"] : []),
                ...(retainedFoundation ? ["app-foundation"] : []),
              ],
            }
      ),
    },
    catalogResult.value,
    renderingContext.profiles,
  );
  if (!resolutionResult.ok) {
    return resolutionResult;
  }

  const projectResult = createProject(request, resolutionResult.value);
  if (!projectResult.ok) {
    return projectResult;
  }

  const templates = await renderProjectTemplates(projectResult.value, undefined, analyticsConsentViewFor(renderingContext),
    retainsDeploymentConfiguration(renderingContext.catalogSnapshot),
    renderingContext.catalogSnapshot.backgroundJobDelivery === backgroundJobDeliveryVersions.current,
    renderingContext.retainSections, renderingContext.retainPublicContentRouting, renderingContext.retainPersistenceTarget,
    renderingContext.retainDependencyPolicy, renderingContext.retainHealthDelivery, renderingContext.retainDuplicateLocalizedNavigation,
    renderingContext.retainObservabilityTransport, renderingContext.retainResendTransport, standardsView === "released",
    renderingContext.retainRoutingSpecification, renderingContext.retainBookingBrowserSpecification,
    renderingContext.retainContactBrowserSpecification);
  if (!templates.ok) return templates;
  const files = templates.value;
  {
    const analytics = request.analytics;
    const analyticsExample = analytics === undefined ? "" : [
      "NEXT_PUBLIC_ANALYTICS_ENABLED=false",
      ...(analytics.providers.cloudflareWebAnalytics === undefined ? [] : ["NEXT_PUBLIC_CLOUDFLARE_WEB_ANALYTICS_TOKEN="]),
      ...(analytics.providers.googleAnalytics4 === undefined ? [] : ["NEXT_PUBLIC_GA4_MEASUREMENT_ID="]),
      ...(analytics.providers.microsoftClarity === undefined ? [] : ["NEXT_PUBLIC_CLARITY_PROJECT_ID="]),
      ...(analytics.operationalIntegrations.googleSearchConsole === undefined ? [] : ["NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION="]),
      "",
    ].join("\n");
    files.push(
      { path: "apps/web/.env.example", content: encoder.encode(`APPLICATION_ENVIRONMENT=development\nNEXT_PUBLIC_SITE_URL=http://localhost:3000\n${request.contactFormWeb3Forms === true ? "NEXT_PUBLIC_WEB3FORMS_ACCESS_KEY=\n" : ""}${request.bookingCalendly === undefined ? "" : "NEXT_PUBLIC_CALENDLY_URL=\n"}${analyticsExample}`) },
      { path: "apps/web/.dev.vars.example", content: encoder.encode("APPLICATION_ENVIRONMENT=development\nBETTER_STACK_INGESTING_HOST=\nBETTER_STACK_SOURCE_TOKEN=\n" + (request.transactionalEmailResend === true ? "RESEND_API_KEY=\nTRANSACTIONAL_EMAIL_FROM=\nTRANSACTIONAL_EMAIL_DOMAIN=\nTRANSACTIONAL_EMAIL_ALLOWED_RECIPIENTS=\n" : "")) },
    );
  }
  const includeGlobPatch = renderingContext.retainDependencyPolicy !== true;
  const foundation = resolutionResult.value.capabilities.some(({ identifier }) => identifier === "app-foundation");
  const manifestResult = enrichApplicationManifest(
    files,
    packageVersions,
    projectResult.value.originProfile,
    request.applicationPersistence === true,
    foundation,
    includeGlobPatch,
    standardsView,
    renderingContext.retainDependencyPolicy,
  );
  if (!manifestResult.ok) {
    return manifestResult;
  }

  const sortedFiles = [...manifestResult.value].sort((left, right) =>
    compareText(left.path, right.path),
  );
  const surfaces = createDesiredSurfaces(resolutionResult.value, includeGlobPatch, standardsView === "released" && foundation);
  const materialization = materializeInstalledSurfaces({
    files: new Map(sortedFiles.map(({ path, content }) => [path, content])),
    surfaces,
  });

  if (!materialization.ok) {
    return generatedIssue(
      "GENERATED_SURFACE_INVALID",
      ["surfaces"],
      "ownership-validation",
    );
  }

  return {
    ok: true,
    value: {
      project: projectResult.value,
      resolved: resolutionResult.value,
      files: sortedFiles,
      surfaces,
    },
  };
}
