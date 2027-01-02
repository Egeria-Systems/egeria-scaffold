import { applicationBoundaryLauncher, deploymentViewForVersion, publicBuildManagedFiles, standardsTypecheck, standardsVersionFor, standardsVersions, standardsViewForVersion, supportedDeploymentViews, type CapabilityDescriptor, type RetainedDeploymentView, type StandardsView } from "../contracts/capability.js";
import type { ProfileRecipe } from "../contracts/profile.js";
import { projectConfigurationSchema, type ProjectConfiguration } from "../contracts/project.js";
import type { ValidationResult } from "../contracts/result.js";
import { installedStateSchema, type InstalledState } from "../contracts/state.js";
import type { ApplicationEnvironmentRenderingContext } from "../generation/render-skeleton.js";
import { declaredNextVersion, declaredOpenNextVersion, globModuleEntriesPatch, hasCompetingStandardsDeclaration, installedRecipeLockfileVersion, parsePackageManifest, recordedBuilderFileFingerprint } from "../generation/recipe-lockfiles.js";
import { currentGlobDependencyPolicy, currentLegacyDependencyPolicy, currentMinimatchDependencyPolicy, currentNextDependencyPolicy, currentNextVersion, currentParse5DependencyPolicy, currentViteDependencyPolicy, nextVersionForDependencyPolicy, openNextVersionForDependencyPolicy, previousDependencyPolicy, retainedDependencyPolicy, retainedReleasedDependencyPolicy, type RetainedDependencyPolicy } from "../generation/recipe-lockfile-versions.js";
import { analyticsConsentTemplates, bookingBrowserSpecification, contactBrowserSpecification, freshAnalyticsConsentView, healthDeliveryTemplates, observabilityTransportTemplates, resendTransportTemplates, retainedAnalyticsConsentViews, retainedSectionTemplates, routingSpecificationPath, type AnalyticsConsentView, type RetainedAnalyticsConsentView } from "../generation/template-catalog.js";
import { createApplicationEnvironmentProfileRecipes } from "../profiles/profile-recipes.js";
import { createCachingRepositoryReader } from "../repository/cache-reader.js";
import type { RepositoryReader } from "../repository/repository-reader.js";
import { createInstalledManifest } from "../manifest/create-installed-manifest.js";
import { fingerprintFileContent, fingerprintJsonValue } from "../ownership/fingerprint.js";
import { resolveCapabilities } from "../resolution/resolve-capabilities.js";
import { stringifyCanonicalJson } from "../serialization/canonical-json.js";
import { parseProjectYaml, parseStateJson } from "../state/codecs.js";
import {
  applicationEnvironmentSnapshotFor,
  createCapabilityCatalog,
  createCapabilityCatalogSnapshot,
  retainsDeploymentConfiguration,
  type CapabilityCatalogSnapshot,
  type CapabilityPackageVersions,
} from "./capability-catalog.js";

export const verifiedCapabilityPackageVersions = Object.freeze({
  standards: standardsVersions.released.packageVersion,
  observability: "0.3.0",
} as const);

export function packageVersionsFor(snapshot: CapabilityCatalogSnapshot): CapabilityPackageVersions {
  const view = standardsViewForVersion(snapshot.applicationPersistence !== undefined, snapshot.standards);
  return view === "legacy" ? { ...verifiedCapabilityPackageVersions, standards: standardsVersions.legacy.packageVersion }
    : verifiedCapabilityPackageVersions;
}

export function withStandardsView(
  context: ApplicationEnvironmentRenderingContext,
  view: StandardsView,
): ApplicationEnvironmentRenderingContext {
  const snapshot = context.catalogSnapshot;
  return { ...context, catalogSnapshot: {
    ...snapshot, standards: standardsVersionFor(view, snapshot.applicationPersistence !== undefined),
  } };
}

export function withCurrentDependencyPolicy(context: ApplicationEnvironmentRenderingContext): ApplicationEnvironmentRenderingContext {
  const snapshot = context.catalogSnapshot;
  const persistence = snapshot.applicationPersistence !== undefined;
  const jobs = snapshot.backgroundJobDelivery !== undefined;
  const deploymentView = deploymentViewForVersion(persistence, jobs, snapshot.deploymentCloudflare);
  const standardsView = standardsViewForVersion(persistence, snapshot.standards);
  if (deploymentView === undefined || standardsView === undefined) {
    throw new TypeError("APPLICATION_ENVIRONMENT_CONTEXT_INVALID");
  }
  return {
    ...context,
    catalogSnapshot: applicationEnvironmentSnapshotFor(persistence, jobs, deploymentView, standardsView, "current"),
    retainDependencyPolicy: currentGlobDependencyPolicy,
  };
}

export function createVerifiedCapabilityCatalog(): ValidationResult<readonly CapabilityDescriptor[]> {
  return createCapabilityCatalog(verifiedCapabilityPackageVersions);
}

export function createGenerationRenderingContext(
  applicationPersistence = false,
  retainAppFoundation = false,
  backgroundJobs = false,
  retainAnalyticsConsent?: true,
  retainDeployment: RetainedDeploymentView = false,
  retainSections?: true,
  retainPublicContentRouting?: true,
  retainPersistenceTarget?: true,
): ApplicationEnvironmentRenderingContext {
  return createApplicationEnvironmentRenderingContext(applicationPersistence, retainAppFoundation, backgroundJobs, retainAnalyticsConsent, retainDeployment, retainSections, retainPublicContentRouting, retainPersistenceTarget);
}

function withInstalledChoices(
  context: ApplicationEnvironmentRenderingContext,
  retainedAnalyticsConsentView: RetainedAnalyticsConsentView | undefined,
  retainDependencyPolicy: RetainedDependencyPolicy | undefined,
  retainHealthDelivery: boolean,
  retainDuplicateLocalizedNavigation: boolean,
  retainObservabilityTransport: boolean,
  retainResendTransport: boolean,
  retainRoutingSpecification = false,
  retainBookingBrowserSpecification = false,
  retainContactBrowserSpecification = false,
): ApplicationEnvironmentRenderingContext {
  return {
    ...(nextVersionForDependencyPolicy(retainDependencyPolicy) === currentNextVersion ? withCurrentDependencyPolicy(context) : context),
    ...(retainedAnalyticsConsentView === undefined ? {} : { retainedAnalyticsConsentView }),
    ...(retainDependencyPolicy === undefined ? {} : { retainDependencyPolicy }),
    ...(retainHealthDelivery ? { retainHealthDelivery: true } : {}),
    ...(retainDuplicateLocalizedNavigation ? { retainDuplicateLocalizedNavigation: true } : {}),
    ...(retainObservabilityTransport ? { retainObservabilityTransport: true } : {}),
    ...(retainResendTransport ? { retainResendTransport: true } : {}),
    ...(retainRoutingSpecification ? { retainRoutingSpecification: true } : {}),
    ...(retainBookingBrowserSpecification ? { retainBookingBrowserSpecification: true } : {}),
    ...(retainContactBrowserSpecification ? { retainContactBrowserSpecification: true } : {}),
  };
}

function installedAnalyticsConsentView(project: ProjectConfiguration, state: InstalledState): AnalyticsConsentView | undefined {
  if (!project.selectedCapabilities.includes("analytics")) return freshAnalyticsConsentView;
  let views: AnalyticsConsentView[] = [...retainedAnalyticsConsentViews, freshAnalyticsConsentView];
  for (const { identifier, path, fingerprints } of analyticsConsentTemplates) {
    const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
    const [surface] = declarations;
    if (declarations.length !== 1 || surface?.identifier !== identifier || surface.path !== path ||
      surface.owner.kind !== "capability" || surface.owner.identifier !== "analytics" ||
      surface.ownership !== "managed" || surface.fingerprintTarget.kind !== "file" || surface.mergeStrategy !== "replace-file" ||
      state.ejections.includes(path) || project.ejectedAreas.includes(path)) return undefined;
    views = views.filter(view => fingerprints[view] === surface.fingerprint);
  }
  return views.length === 1 ? views[0] : undefined;
}

// The installed and desired bytes already bind these reconstructed choices in approval fingerprints.
export function renderingContextForApproval(context: ApplicationEnvironmentRenderingContext) {
  const { retainedAnalyticsConsentView, ...approvalContext } = context;
  delete approvalContext.retainDependencyPolicy;
  delete approvalContext.retainHealthDelivery;
  delete approvalContext.retainDuplicateLocalizedNavigation;
  delete approvalContext.retainObservabilityTransport;
  delete approvalContext.retainResendTransport;
  delete approvalContext.retainRoutingSpecification;
  delete approvalContext.retainBookingBrowserSpecification;
  delete approvalContext.retainContactBrowserSpecification;
  // Earlier pre-session approval fingerprints also include this legacy field.
  return {
    ...approvalContext,
    ...(retainedAnalyticsConsentView === "preSession" ? { retainAnalyticsConsent: true } : {}),
  };
}

export function createCapabilityChangeRenderingContext(
  installed: ApplicationEnvironmentRenderingContext,
  target: Readonly<{
    applicationPersistence: boolean;
    retainAppFoundation: boolean;
    preserveInstalledAnalyticsConsent: boolean;
  }>,
): ApplicationEnvironmentRenderingContext {
  const context = withStandardsView(createGenerationRenderingContext(
    target.applicationPersistence,
    target.retainAppFoundation,
    false,
    undefined,
    retainsDeploymentConfiguration(installed.catalogSnapshot),
    installed.retainSections,
    installed.retainPublicContentRouting,
    installed.retainPersistenceTarget,
  ), standardsViewForVersion(installed.catalogSnapshot.applicationPersistence !== undefined, installed.catalogSnapshot.standards) ?? "released");
  return withInstalledChoices(
    context,
    target.preserveInstalledAnalyticsConsent ? installed.retainedAnalyticsConsentView : undefined,
    installed.retainDependencyPolicy,
    installed.retainHealthDelivery === true,
    installed.retainDuplicateLocalizedNavigation === true,
    installed.retainObservabilityTransport === true,
    installed.retainResendTransport === true,
    installed.retainRoutingSpecification === true,
    installed.retainBookingBrowserSpecification === true,
    installed.retainContactBrowserSpecification === true,
  );
}

type VerifiedProjectSnapshot = Readonly<{
  catalog: readonly CapabilityDescriptor[];
  profiles: readonly ProfileRecipe[];
  renderingContext: ApplicationEnvironmentRenderingContext;
}>;

function invalidProjectSnapshot(): ValidationResult<never> {
  return {
    ok: false,
    issues: [{ code: "PROJECT_INSPECTION_INVALID", path: [], context: { reason: "installed-controls-invalid" } }],
  };
}

function canonicalInstalledManifest(capabilities: InstalledState["installedCapabilities"]): string {
  return stringifyCanonicalJson(capabilities.map(capability => ({
    ...capability,
    stateClassifications: [...capability.stateClassifications].sort(),
  })).sort((left, right) => left.identifier < right.identifier ? -1 : left.identifier > right.identifier ? 1 : 0));
}

const publicContentRoutingAnchors = [
  ["site-routing", "site-routing-content-schema", "apps/web/src/routing/routing-content-schema.ts", "application-owned",
    "sha256:787c8e043fccd76b79f2d616af2fba35c878007da4be6f1950e03d17f6900724",
    "sha256:98c3284568587549c7a08e17c84f86769d44852dba1468f65fe7ea82200e1222"],
  ["booking-calendly", "booking-calendly-french-content", "apps/web/content/fr-CA/booking-calendly.yaml", "application-owned",
    "sha256:8ce430913d009dda290dbcd0cbc194478c93e53a4869304d8fb58215d7b8260c",
    "sha256:2f9ac95d13c0cf6b5ec1c3a41438f160c32bc0735f8c47dffb2afe2fff15a6dd"],
] as const;

const localizedNavigationParser = ["multilingual-content-contract", "apps/web/src/i18n/localized-content.ts"] as const;
const localizedNavigationUnit = ["multilingual-content-unit-specification", "apps/web/tests/unit/localized-content.test.ts"] as const;
const localizedNavigationViews = [
  {
    routing: "retained",
    retainDuplicateLocalizedNavigation: false,
    parser: "sha256:af156157ef4e6c8f7802b6625d2b49efdb8b0ffc862d5536b9994d7e7dbf3287",
    unit: "sha256:15ff9818bf4cc4a1b9977451585ee1c8fa52bfa56121c06ed3a66cbf200996ff",
  },
  {
    routing: "current",
    retainDuplicateLocalizedNavigation: true,
    parser: "sha256:a5e8906af5f2ea05543329c986cf76b072c882e6801d94dce1cc8cef016becb5",
    unit: "sha256:0cd477bbc71c2e04d2dfc8ca1d44742881d69c2cd87d6956b56966fc2ff6d203",
  },
  {
    routing: "current",
    retainDuplicateLocalizedNavigation: false,
    parser: "sha256:ab2e50b9527ae066f3162bdbc07cbee4a17c48a96e98ec4abe49749bbedcce1c",
    unit: "sha256:ae3b06c27b138c82eadbd340d51a838bd0e0b16cab54b0ea2ad0f12ebbf6d65f",
  },
] as const;

function recordedSourceFingerprint(
  state: InstalledState,
  owner: string,
  identifier: string,
  path: string,
  ownership: "managed" | "application-owned",
  allowEjected = false,
): string | undefined {
  const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
  const [surface] = declarations;
  if (declarations.length !== 1 || surface?.identifier !== identifier ||
    surface.path !== path ||
    (surface.ownership !== ownership && !(allowEjected && surface.ownership === "ejected")) ||
    surface.owner.kind !== "capability" || surface.owner.identifier !== owner ||
    surface.fingerprintTarget.kind !== "file" || surface.mergeStrategy !== "replace-file") return undefined;
  return surface.fingerprint;
}

function installedObservabilityTransportView(project: ProjectConfiguration, state: InstalledState) {
  const templates = observabilityTransportTemplates.map(({ identifier, path, retained, current }) => ({
    fingerprint: recordedSourceFingerprint(
      state, "observability", identifier, path, "application-owned",
      project.ejectedAreas.includes(path) && state.ejections.includes(path),
    ),
    retained,
    current,
  }));
  return (["current", "retained"] as const).find(view =>
    templates.every(template => template.fingerprint === template[view]),
  );
}

function installedResendTransportView(project: ProjectConfiguration, state: InstalledState) {
  if (!project.selectedCapabilities.includes("transactional-email-resend")) return "current";
  const templates = resendTransportTemplates.map(({ identifier, path, retained, current }) => ({
    fingerprint: state.ejections.includes(path) || project.ejectedAreas.includes(path)
      ? undefined
      : recordedSourceFingerprint(state, "transactional-email-resend", identifier, path, "managed"),
    retained,
    current,
  }));
  return (["current", "retained"] as const).find(view =>
    templates.every(template => template.fingerprint === template[view]),
  );
}

function installedPublicContentRouting(
  project: ProjectConfiguration,
  state: InstalledState,
): Readonly<{ routing: "retained" | "current"; retainDuplicateLocalizedNavigation: boolean }> | undefined {
  const installedCapabilities = new Set(state.installedCapabilities.map(({ identifier }) => identifier));
  let routing: "retained" | "current" | undefined;
  let retainDuplicateLocalizedNavigation = false;
  if (installedCapabilities.has("multilingual")) {
    const parser = recordedSourceFingerprint(state, "multilingual", ...localizedNavigationParser, "managed");
    const unit = recordedSourceFingerprint(state, "multilingual", ...localizedNavigationUnit, "managed");
    const view = localizedNavigationViews.find(candidate => candidate.parser === parser);
    if (view === undefined || view.unit !== unit ||
      [localizedNavigationParser, localizedNavigationUnit].some(([, path]) =>
        state.ejections.includes(path) || project.ejectedAreas.includes(path))) return undefined;
    routing = view.routing;
    retainDuplicateLocalizedNavigation = view.retainDuplicateLocalizedNavigation;
  }
  for (const [owner, identifier, path, ownership, retained, current] of publicContentRoutingAnchors) {
    if (!installedCapabilities.has(owner)) continue;
    const fingerprint = recordedSourceFingerprint(state, owner, identifier, path, ownership);
    const anchorRouting = fingerprint === retained ? "retained" : fingerprint === current ? "current" : undefined;
    if (anchorRouting === undefined || (routing !== undefined && routing !== anchorRouting)) return undefined;
    routing = anchorRouting;
  }
  return { routing: routing ?? "current", retainDuplicateLocalizedNavigation };
}

function installedPersistenceTarget(
  project: ProjectConfiguration,
  state: InstalledState,
): "retained" | "current" | undefined {
  const identifier = "persistence-environment-mapping";
  const path = "apps/web/src/configuration/application-database.ts";
  const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
  const [surface] = declarations;
  if (declarations.length !== 1 || surface?.identifier !== identifier || surface.path !== path ||
    surface.owner.kind !== "capability" || surface.owner.identifier !== "application-persistence" ||
    surface.ownership !== "managed" || surface.fingerprintTarget.kind !== "file" ||
    surface.mergeStrategy !== "replace-file" || state.ejections.includes(path) || project.ejectedAreas.includes(path)) return undefined;
  if (surface.fingerprint === "sha256:82a6756752cf3c88b999cd64333d46732670f0fe349062d2cf32a3cfbc857ad9") return "retained";
  if (surface.fingerprint === "sha256:7f5326cf54ef5c2fc1182253860460edd6a9f2a5ca31d307c72d4b8ddacb7374") return "current";
  return undefined;
}

function installedHealthDeliveryView(state: InstalledState): "retained" | "current" | undefined {
  let view: "retained" | "current" | undefined;
  for (const { identifier, path, retained, current } of healthDeliveryTemplates) {
    const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
    const [surface] = declarations;
    // Lifecycle owns the ejection verdict independently of the recorded source identity.
    if (declarations.length !== 1 || surface?.identifier !== identifier || surface.path !== path ||
      surface.owner.kind !== "capability" || surface.owner.identifier !== "app-foundation" ||
      (surface.ownership !== "managed" && surface.ownership !== "ejected") ||
      surface.fingerprintTarget.kind !== "file" || surface.mergeStrategy !== "replace-file") return undefined;
    const selected = surface.fingerprint === retained ? "retained" : surface.fingerprint === current ? "current" : undefined;
    if (selected === undefined || (view !== undefined && selected !== view)) return undefined;
    view = selected;
  }
  return view;
}

const standardsConfigFingerprints = {
  legacy: "sha256:d8458336de55b7e4de72711619490a857d1a1f16d2004f2d7e1d2f98ecab84df",
  released: "sha256:ad5cd090b18a403fbe8eb0c4e040fa0f1a63ddd6fd1e0a1d72fbc7e63761965b",
} as const;

function hasStandardsManifestFingerprint(
  state: InstalledState,
  identifier: string,
  pointer: string,
  value: string,
  capabilityOwned = false,
): boolean {
  const manifestPath = "apps/web/package.json";
  const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier ||
    (surface.path === manifestPath && surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === pointer));
  const [surface] = declarations;
  return declarations.length === 1 && surface?.identifier === identifier && surface.path === manifestPath &&
    (capabilityOwned ? surface.owner.kind === "capability" && surface.owner.identifier === "standards" : surface.owner.kind === "builder-kernel") &&
    surface.ownership === "merge-managed" && surface.mergeStrategy === "json-property" &&
    surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === pointer &&
    surface.fingerprint === fingerprintJsonValue(value);
}

function hasStandardsStateAnchors(state: InstalledState, view: StandardsView, foundation: boolean): boolean {
  const launcher = applicationBoundaryLauncher;
  if (view === "released" && foundation &&
      recordedBuilderFileFingerprint(state, launcher.identifier, launcher.path) !== launcher.fingerprint) return false;
  return recordedSourceFingerprint(state, "standards", "standards-eslint-configuration", "apps/web/eslint.config.mjs", "managed") === standardsConfigFingerprints[view] &&
    hasStandardsManifestFingerprint(state, "standards-package", "/devDependencies/@egeria-systems~1standards", standardsVersions[view].packageVersion, true) &&
    hasStandardsManifestFingerprint(state, "builder-web-typecheck-script", "/scripts/typecheck", standardsTypecheck(view, foundation));
}

export function createVerifiedProjectSnapshot(
  project: ProjectConfiguration | undefined,
  state: InstalledState | undefined,
): ValidationResult<VerifiedProjectSnapshot> {
  const projectResult = projectConfigurationSchema.safeParse(project);
  const stateResult = installedStateSchema.safeParse(state);
  if (!projectResult.success || !stateResult.success) return invalidProjectSnapshot();
  const projectValue = projectResult.data;
  const stateValue = stateResult.data;
  if (projectValue.originProfile !== stateValue.origin.profile || projectValue.recipeVersion !== stateValue.origin.recipeVersion) return invalidProjectSnapshot();
  const lockfileVersion = installedRecipeLockfileVersion(stateValue);
  if (lockfileVersion === undefined || projectValue.ejectedAreas.includes("pnpm-workspace.yaml") ||
      projectValue.ejectedAreas.includes("pnpm-lock.yaml") ||
      (retainedDependencyPolicy(lockfileVersion) !== true && projectValue.ejectedAreas.includes(globModuleEntriesPatch.path))) return invalidProjectSnapshot();
  const consentView = installedAnalyticsConsentView(projectValue, stateValue);
  if (consentView === undefined) return invalidProjectSnapshot();
  const persistence = projectValue.selectedCapabilities.includes("application-persistence");
  const jobs = projectValue.selectedCapabilities.includes("background-job-delivery");
  const hasInstalledFoundation = stateValue.installedCapabilities.some(({ identifier }) => identifier === "app-foundation");
  const standardsVersion = stateValue.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version;
  const standardsView = standardsViewForVersion(persistence, standardsVersion);
  if (standardsView === undefined || !hasStandardsStateAnchors(stateValue, standardsView, hasInstalledFoundation)) {
    return invalidProjectSnapshot();
  }
  const deploymentVersion = stateValue.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare")?.version;
  const deploymentView = deploymentViewForVersion(persistence, jobs, deploymentVersion);
  if (deploymentView === undefined) return invalidProjectSnapshot();
  const matchesDeploymentInventory = publicBuildManagedFiles.every(([identifier, path]) => {
    const declarations = stateValue.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
    if (deploymentView === true) return declarations.length === 0;
    const [surface] = declarations;
    return declarations.length === 1 && surface?.identifier === identifier && surface.path === path &&
      surface.owner.kind === "capability" && surface.owner.identifier === "deployment-cloudflare" &&
      surface.ownership === "managed" && surface.fingerprintTarget.kind === "file" && surface.mergeStrategy === "replace-file" &&
      !stateValue.ejections.includes(path) && !projectValue.ejectedAreas.includes(path);
  });
  if (!matchesDeploymentInventory) return invalidProjectSnapshot();
  const retainsSectionTemplates = retainedSectionTemplates.every(([identifier, owner, path, fingerprint]) =>
    stateValue.managedSurfaces.some(surface => surface.identifier === identifier && surface.path === path &&
      surface.owner.kind === "capability" && surface.owner.identifier === owner &&
      surface.ownership === "application-owned" && surface.fingerprintTarget.kind === "file" &&
      surface.fingerprint === fingerprint),
  );
  const publicContentRouting = installedPublicContentRouting(projectValue, stateValue);
  if (publicContentRouting === undefined) return invalidProjectSnapshot();
  const persistenceTarget = persistence ? installedPersistenceTarget(projectValue, stateValue) : "current";
  if (persistenceTarget === undefined) return invalidProjectSnapshot();
  const installedPolicy = retainedDependencyPolicy(lockfileVersion);
  const retainedContext = withStandardsView(createGenerationRenderingContext(
    persistence,
    projectValue.selectedCapabilities.includes("app-foundation"),
    jobs,
    undefined,
    deploymentView,
    retainsSectionTemplates ? true : undefined,
    publicContentRouting.routing === "retained" ? true : undefined,
    persistenceTarget === "retained" ? true : undefined,
  ), standardsView);
  const context = nextVersionForDependencyPolicy(installedPolicy) === currentNextVersion ? withCurrentDependencyPolicy(retainedContext) : retainedContext;
  if (context.catalogSnapshot.deploymentCloudflare !== deploymentVersion) return invalidProjectSnapshot();
  const catalog = createCapabilityCatalogSnapshot(packageVersionsFor(context.catalogSnapshot), context.catalogSnapshot);
  if (!catalog.ok) return catalog;
  const resolved = resolveCapabilities({ profile: projectValue.originProfile, requestedCapabilities: projectValue.selectedCapabilities }, catalog.value, context.profiles);
  if (!resolved.ok) return invalidProjectSnapshot();
  const expectedManifest = createInstalledManifest(resolved.value);
  if (canonicalInstalledManifest(expectedManifest) !== canonicalInstalledManifest(stateValue.installedCapabilities)) {
    return invalidProjectSnapshot();
  }
  const healthDelivery = hasInstalledFoundation ? installedHealthDeliveryView(stateValue) : "current";
  if (healthDelivery === undefined) return invalidProjectSnapshot();
  const observabilityTransport = installedObservabilityTransportView(projectValue, stateValue);
  if (observabilityTransport === undefined) return invalidProjectSnapshot();
  const resendTransport = installedResendTransportView(projectValue, stateValue);
  if (resendTransport === undefined) return invalidProjectSnapshot();
  const retainBookingBrowserSpecification = projectValue.selectedCapabilities.includes("booking-calendly") &&
    recordedSourceFingerprint(stateValue, "booking-calendly", bookingBrowserSpecification.identifier,
      bookingBrowserSpecification.path, "application-owned",
      projectValue.ejectedAreas.includes(bookingBrowserSpecification.path) &&
      stateValue.ejections.includes(bookingBrowserSpecification.path)) === bookingBrowserSpecification.retainedFingerprint;
  const retainContactBrowserSpecification = projectValue.selectedCapabilities.includes("contact-form-web3forms") &&
    recordedSourceFingerprint(stateValue, "contact-form-web3forms", contactBrowserSpecification.identifier,
      contactBrowserSpecification.path, "application-owned",
      projectValue.ejectedAreas.includes(contactBrowserSpecification.path) &&
      stateValue.ejections.includes(contactBrowserSpecification.path)) === contactBrowserSpecification.retainedFingerprint;
  const renderingContext = withInstalledChoices(
    context, consentView === freshAnalyticsConsentView ? undefined : consentView, installedPolicy, healthDelivery === "retained",
    publicContentRouting.retainDuplicateLocalizedNavigation, observabilityTransport === "retained", resendTransport === "retained",
    false, retainBookingBrowserSpecification,
    retainContactBrowserSpecification,
  );
  return { ok: true, value: { catalog: catalog.value, profiles: renderingContext.profiles, renderingContext } };
}

export async function readVerifiedProjectSnapshot(
  sourceReader: RepositoryReader,
  context?: ApplicationEnvironmentRenderingContext,
): Promise<ValidationResult<VerifiedProjectSnapshot & Readonly<{ reader: RepositoryReader }>>> {
  if (context !== undefined && !isApplicationEnvironmentRenderingContext(context)) return invalidProjectSnapshot();
  const reader = createCachingRepositoryReader(sourceReader);
  const [projectSource, stateSource] = await Promise.all([
    reader.readText(".egeria/project.yaml"), reader.readText(".egeria/state.json"),
  ]);
  if (projectSource.kind !== "file" || stateSource.kind !== "file") return invalidProjectSnapshot();
  const project = parseProjectYaml(projectSource.content);
  const state = parseStateJson(stateSource.content);
  if (!project.ok || !state.ok) return invalidProjectSnapshot();
  const snapshot = createVerifiedProjectSnapshot(project.value, state.value);
  if (!snapshot.ok) return snapshot;
  const manifest = await reader.readText("apps/web/package.json");
  if (manifest.kind !== "file") return invalidProjectSnapshot();
  try {
    const parsedManifest = parsePackageManifest(manifest.content);
    const policy = snapshot.value.renderingContext.retainDependencyPolicy;
    if (declaredNextVersion(parsedManifest) !== nextVersionForDependencyPolicy(policy) ||
        declaredOpenNextVersion(parsedManifest) !== openNextVersionForDependencyPolicy(policy) ||
        hasCompetingStandardsDeclaration(parsedManifest)) return invalidProjectSnapshot();
  } catch {
    return invalidProjectSnapshot();
  }
  const routingFingerprint = project.value.originProfile !== "portfolio" &&
    project.value.selectedCapabilities.includes("site-routing") &&
    !project.value.ejectedAreas.includes(routingSpecificationPath) && !state.value.ejections.includes(routingSpecificationPath)
    ? recordedSourceFingerprint(state.value, "site-routing", "site-routing-browser-test", routingSpecificationPath, "application-owned")
    : undefined;
  if (routingFingerprint !== undefined) {
    // The renderer imports this catalog; defer the dependency to installed source reconstruction.
    const { renderRetainedRoutingSpecification } = await import("../generation/render-skeleton.js");
    const historical = await renderRetainedRoutingSpecification(project.value);
    if (!historical.ok) return historical;
    if (fingerprintFileContent(historical.value.content) === routingFingerprint) {
      return { ok: true, value: {
        ...snapshot.value,
        renderingContext: { ...snapshot.value.renderingContext, retainRoutingSpecification: true },
        reader,
      } };
    }
  }
  return { ok: true, value: { ...snapshot.value, reader } };
}

export function createApplicationEnvironmentRenderingContext(
  applicationPersistence = false,
  retainAppFoundation = false,
  backgroundJobs = false,
  retainAnalyticsConsent?: true,
  retainDeployment: RetainedDeploymentView = false,
  retainSections?: true,
  retainPublicContentRouting?: true,
  retainPersistenceTarget?: true,
): ApplicationEnvironmentRenderingContext {
  if (retainAnalyticsConsent !== undefined && (retainAnalyticsConsent as unknown) !== true) {
    throw new TypeError("APPLICATION_ENVIRONMENT_CONTEXT_INVALID");
  }
  return {
    projectSchemaVersion: "2.0.0",
    ...(retainAppFoundation ? { retainAppFoundation: true } : {}),
    ...(retainAnalyticsConsent ? { retainedAnalyticsConsentView: "preSession" } : {}),
    ...(retainSections ? { retainSections: true } : {}),
    ...(retainPublicContentRouting ? { retainPublicContentRouting: true } : {}),
    ...(applicationPersistence && retainPersistenceTarget ? { retainPersistenceTarget: true } : {}),
    catalogSnapshot: applicationEnvironmentSnapshotFor(applicationPersistence, backgroundJobs, retainDeployment),
    profiles: createApplicationEnvironmentProfileRecipes(),
  };
}

export function isApplicationEnvironmentRenderingContext(value: unknown): value is ApplicationEnvironmentRenderingContext {
  try {
    const consentChoice = typeof value === "object" && value !== null && "retainedAnalyticsConsentView" in value
      ? value.retainedAnalyticsConsentView : undefined;
    const retainedAnalyticsConsentView = retainedAnalyticsConsentViews.find(view => view === consentChoice);
    const retainSections = typeof value === "object" && value !== null &&
      "retainSections" in value && value.retainSections === true ? true : undefined;
    const retainPublicContentRouting = typeof value === "object" && value !== null &&
      "retainPublicContentRouting" in value && value.retainPublicContentRouting === true ? true : undefined;
    const retainDuplicateLocalizedNavigation = typeof value === "object" && value !== null &&
      "retainDuplicateLocalizedNavigation" in value && value.retainDuplicateLocalizedNavigation === true;
    if (retainPublicContentRouting && retainDuplicateLocalizedNavigation) return false;
    const retainPersistenceTarget = typeof value === "object" && value !== null &&
      "retainPersistenceTarget" in value && value.retainPersistenceTarget === true ? true : undefined;
    const installedPolicy = typeof value === "object" && value !== null && "retainDependencyPolicy" in value
      ? value.retainDependencyPolicy : undefined;
    const retainDependencyPolicy = installedPolicy === true || installedPolicy === previousDependencyPolicy ||
      installedPolicy === retainedReleasedDependencyPolicy || installedPolicy === currentLegacyDependencyPolicy ||
      installedPolicy === currentViteDependencyPolicy || installedPolicy === currentNextDependencyPolicy ||
      installedPolicy === currentParse5DependencyPolicy || installedPolicy === currentMinimatchDependencyPolicy ||
      installedPolicy === currentGlobDependencyPolicy
      ? installedPolicy : undefined;
    const retainHealthDelivery = typeof value === "object" && value !== null &&
      "retainHealthDelivery" in value && value.retainHealthDelivery === true;
    const retainObservabilityTransport = typeof value === "object" && value !== null &&
      "retainObservabilityTransport" in value && value.retainObservabilityTransport === true;
    const retainResendTransport = typeof value === "object" && value !== null &&
      "retainResendTransport" in value && value.retainResendTransport === true;
    const retainRoutingSpecification = typeof value === "object" && value !== null &&
      "retainRoutingSpecification" in value && value.retainRoutingSpecification === true;
    const retainBookingBrowserSpecification = typeof value === "object" && value !== null &&
      "retainBookingBrowserSpecification" in value && value.retainBookingBrowserSpecification === true;
    const retainContactBrowserSpecification = typeof value === "object" && value !== null &&
      "retainContactBrowserSpecification" in value && value.retainContactBrowserSpecification === true;
    const snapshot = typeof value === "object" && value !== null && "catalogSnapshot" in value ? value.catalogSnapshot : undefined;
    const standardsVersion = typeof snapshot === "object" && snapshot !== null && "standards" in snapshot ? snapshot.standards : undefined;
    const serialized = stringifyCanonicalJson(value);
    return [false, true].some((persistence) =>
      [false, true].some((retainFoundation) =>
        [false, true].some((jobs) => supportedDeploymentViews(jobs).some(retainDeployment => {
          const standardsView = standardsViewForVersion(persistence, standardsVersion);
          if (standardsView === undefined) return false;
          if (standardsView === "released") {
            if (retainDeployment !== false ||
                (retainDependencyPolicy !== undefined && retainDependencyPolicy !== retainedReleasedDependencyPolicy &&
                  retainDependencyPolicy !== currentViteDependencyPolicy && nextVersionForDependencyPolicy(retainDependencyPolicy) !== currentNextVersion)) return false;
          } else if (retainDependencyPolicy === retainedReleasedDependencyPolicy) {
            return false;
          }
          const context = withStandardsView(createApplicationEnvironmentRenderingContext(
            persistence, retainFoundation, jobs, undefined, retainDeployment,
            retainSections, retainPublicContentRouting, retainPersistenceTarget,
          ), standardsView);
          return serialized === stringifyCanonicalJson(withInstalledChoices(
            context, retainedAnalyticsConsentView, retainDependencyPolicy, retainHealthDelivery, retainDuplicateLocalizedNavigation,
            retainObservabilityTransport, retainResendTransport, retainRoutingSpecification, retainBookingBrowserSpecification, retainContactBrowserSpecification,
          ));
        }))),
    );
  } catch {
    return false;
  }
}
