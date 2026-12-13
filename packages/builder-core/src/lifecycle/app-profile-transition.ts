import { createRequire } from "node:module";
import { stringify } from "yaml";
import type { ManagedSurfaceDescriptor } from "../contracts/capability.js";
import type { GeneratedFile, RenderedSkeleton } from "../generation/render-skeleton.js";
import { fingerprintFileContent, fingerprintJsonValue } from "../ownership/fingerprint.js";
import { stringifyCanonicalJson } from "../serialization/canonical-json.js";
import type { AppTransitionContentValidators } from "./app-transition-content-validation.js";
import { resolveSupportedProfileTransition } from "./supported-profile-transitions.js";
export type AppTransitionFailureCode = "PROFILE_TRANSITION_UNSUPPORTED" | "PROFILE_TRANSITION_CONTENT_INVALID" | "PROFILE_TRANSITION_ACTION_CONFLICT" | "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED" | "PROJECT_DRIFT_DETECTED" | "PROJECT_INSPECTION_INVALID";
export type AppTransitionResult<T> = Readonly<{
  ok: true;
  value: T;
}> | Readonly<{
  ok: false;
  issues: readonly Readonly<{
    code: AppTransitionFailureCode;
    path: readonly [
    ];
    context: Readonly<{
      reason: "precondition-refused";
    }>;
  }>[];
}>;
export type AppTransitionPathFingerprint = Readonly<{
  path: string;
  fingerprint: `sha256:${string}`;
}>;
export type AppTransitionDisposition = Readonly<{
  kind: "preserve-file" | "create-file" | "replace-file" | "migrate-file" | "merge-json";
  path: string;
  reason: "compatible-content" | "target-required" | "recognized-source" | "content-preserving-migration" | "exact-package-members";
  ownership: "application-owned" | "managed" | "merge-managed";
  owner: string;
}>;
export type AppTransitionPreparation = Readonly<{
  files: readonly GeneratedFile[];
  dispositions: readonly AppTransitionDisposition[];
  preservedFingerprints: readonly AppTransitionPathFingerprint[];
  influencingFingerprints: readonly AppTransitionPathFingerprint[];
}>;
export type AppTransitionVisualEvidence = Readonly<{
  manifestFingerprint: `sha256:${string}`;
  sourceProfile: "portfolio" | "site";
  optionalCapabilities: readonly string[];
  influencingFingerprints: readonly AppTransitionPathFingerprint[];
  baselines: readonly GeneratedFile[];
  targetLockfileFingerprint?: `sha256:${string}`;
}>;
export const appTransitionVisualProject = Object.freeze({
  projectName: "app-transition-visual",
  displayName: "App transition",
});
export const appTransitionVisualBookingSettings = Object.freeze({
  mode: "popup" as const,
});
export const appTransitionVisualAnalyticsSettings = Object.freeze({
  consent: { policy: "explicit-opt-in" as const },
  providers: { cloudflareWebAnalytics: true as const },
  operationalIntegrations: {},
});
// Historical visual provenance only; these retired inputs confer no current admission.
// The producer must regenerate and obtain approval before promoting images.
// Template/configuration/dependency changes require renewed visual evidence;
// recomputing a canonical render cannot silently approve new inputs.
export const appTransitionVisualInputRecord = Object.freeze({
  targetLockfileFingerprint: "sha256:6be34179936a9a700b51c0dc0d8c7b6c3472c7caf585bcb8caeb2005a2abd546",
  baselines: Object.freeze({
    monolingual: Object.freeze([
      "sha256:6f6dd1ddd3049d998ac51b4da17b7eb66ca481b89f9e4947fb68b0bce1af50d5",
      "sha256:00e95d03593487ac4a6bb3e08afe9a1df475ecb76b8b1f1da676259ccf551d27",
    ]),
    multilingual: Object.freeze([
      "sha256:d737921e3ceba92f58c1aa0fd728d7e8ecfd20dafb3e8241487e105d8f8aab8c",
      "sha256:b2eecb8f5a8d18f8b4f7516073b57f7faca8df1e947df37883e301d61403fd17",
    ]),
  }),
  subsets: Object.freeze({
    none: "sha256:8b8dc12f929d2142e73b6faf4e69f9a33a6c67f4e172490311bb1c5f7e37fd22",
    "booking-calendly": "sha256:a1aed8235073fed58c3a166aaeae61e59429bcabaea2e6ba1aa2087e287cb630",
    multilingual: "sha256:3a5d1abba0e635e611f6d248125a59dafbea2aadda7cd1fe0253f0e69e9fe2d9",
    "booking-calendly+multilingual": "sha256:6705bf4354f4296b6bc7f1d8a16e57fe9610ba86491448de957b587116c42404",
    analytics: "sha256:138ea42af4dc925789fb670e482c53d0cbc5ee304aa118ee610ced9079f304ff",
    "analytics+booking-calendly": "sha256:1e6c5e57eb1453cc152d2f425bd15574dffcdce8aa21eb5b857725b8f824010c",
    "analytics+multilingual": "sha256:ab6ff348028cd941f2d1c865ebe23818f80f6181836bf5220997fa4e99d0eb8a",
    "analytics+booking-calendly+multilingual": "sha256:01e06ed6a197332aeba54da7273eaf1890d08e85f51357332fb38f3862dd5b69",
  }),
});
// Fixed candidate inputs for the Vitest five generation. Acceptance remains
// subject to the exact-manifest human review; existing image bytes are retained.
export const vitestFiveAppTransitionVisualInputRecord = Object.freeze({
  targetLockfileFingerprint: "sha256:30b508b027b4ead219c5af2aec281b65bed7dd63ec3e338df9e5dec93597c1e4",
  baselines: appTransitionVisualInputRecord.baselines,
  subsets: Object.freeze({
    "none": "sha256:dfc60385615cb729f0598c01452cd2f7290ba564391c966d92229b0390ccde27",
    "analytics": "sha256:ed4a015fc8567ccf180fea629dd384791a5ac500f3a990e1b4557e56526490db",
    "booking-calendly": "sha256:84187c5699c6d2c4568e513ca458ea0a26f2d69bb6b5beef9f9b8897528c2cbb",
    "analytics+booking-calendly": "sha256:a08e75ec88cbfd65fff093d783c90c9344d604edb0f74c5856a1919a391a0556",
    "multilingual": "sha256:8a6a1c5d0ba31a4639922a381f9c8e05fc4231dbaef17f8ab44e6870be929bb8",
    "analytics+multilingual": "sha256:d16ebfc8c831567dd8269be596c94f94ed7757e561688acaea4ea69d796359b8",
    "booking-calendly+multilingual": "sha256:007ce32bc0d33ffa11dcf31a988e72227747230f27274cb495906db7ec06ece3",
    "analytics+booking-calendly+multilingual": "sha256:3baacdc7a131838d5a5a3431e71beb7788550500c852002864e2e60f89da90a2",
  }),
});
// Fixed literal-root candidate only. Exact-manifest visual review is still
// required; this candidate is deliberately excluded from admitted records.
export const literalLintAppTransitionVisualInputCandidate = Object.freeze({
  targetLockfileFingerprint: "sha256:34be78bdb6d3f8a2b1c02cd2f58fadff1d3a90b14395da5ff5a2c9c72bddfbe6",
  baselines: appTransitionVisualInputRecord.baselines,
  subsets: Object.freeze({
    "none": "sha256:3a2979a5a0c1ebce2def160497fb16e56689240c05a87c6e8845c3205c6764cb",
    "analytics": "sha256:c388c978c756309e2a6c2313505b50736b384f92112dcb5bcf7d93ecec5f446c",
    "booking-calendly": "sha256:70f07ab1f3f482462c174423cbcf52547b887c7c9e30d20bf1520a11f190dc86",
    "analytics+booking-calendly": "sha256:abb2ad7f31d7726b2d424792cd99ded5301188f13302e57d5f4d964ae1cd6075",
    "multilingual": "sha256:32d777c649e67ddf3fb1e639be6ec224f5829ba18b7ff1103da058edbd4dec77",
    "analytics+multilingual": "sha256:b09fa78d1f49b5c9269193c18c48b9858e3bcb8a41b1e7d65857a8aa2bd44fd3",
    "booking-calendly+multilingual": "sha256:1d849f7e9a843d4ebf01eee9814e2cf280660abf30aec04278730774d4b6d234",
    "analytics+booking-calendly+multilingual": "sha256:743f8334dd26261a81ed31c6fb2d9f07af359f9f7258d0f926aa7c4ba6a89f24",
  }),
});
// Fixed Vite security candidate only; separate exact-manifest human review
// is required before these inputs may enter the admitted record array.
export const viteSecurityAppTransitionVisualInputCandidate = Object.freeze({
  targetLockfileFingerprint: "sha256:6b119f067ef4647b1e9147899ef10e7df91b2eb2d25aeba78de85d5522f6b0c6",
  baselines: appTransitionVisualInputRecord.baselines,
  subsets: Object.freeze({
    none: "sha256:a7252bf88c3630bc041ef8f24c3a991bca762ca415d48ddd6df61a631a04faac",
    "booking-calendly": "sha256:96a32a8fd7fa0fc44745b5891ce57ef5efc34a1fd8485b72d326f03449e60294",
    multilingual: "sha256:03cf3dc4bd784de07c3f21a81977944744baf6756d3a7283aa3563fb37d1d85a",
    "booking-calendly+multilingual": "sha256:8f2ba5eef94570d02054e5983b442ede23ae6bee4465bb5dacb8d021ef62deeb",
    analytics: "sha256:be86927b9d6ee2df47b7504dd848648912562ff4a28cbdd5898dd45310ed57e7",
    "analytics+booking-calendly": "sha256:729a87959cb4ddbf44ca2b450f31a52bef16dfe5af96c6060b4c7553c347d9a9",
    "analytics+multilingual": "sha256:66ab3ce5dcfc84bfbbbe1cc79b1926f6a2390c026efb81bdb8566ead727d669d",
    "analytics+booking-calendly+multilingual": "sha256:5156b57ac0088c5c703a3163160281894a8442508aadda4b1ffcc5bb5e6fcbd7",
  }),
});
export function verifyAppTransitionVisualInputRecord(input: Readonly<{
  optionalCapabilities: readonly string[];
  influencingFingerprints: readonly AppTransitionPathFingerprint[];
  targetLockfileFingerprint: `sha256:${string}`;
  baselines?: readonly GeneratedFile[];
}>): AppTransitionResult<Readonly<{ fingerprint: `sha256:${string}` }>> {
  const influencingFingerprint = fingerprintJsonValue(input.influencingFingerprints);
  const identity = visualAdmission.verifyAppTransitionVisualInputIdentity({
    optionalCapabilities: input.optionalCapabilities,
    influencingFingerprint,
    targetLockfileFingerprint: input.targetLockfileFingerprint,
    ...(input.baselines === undefined ? {} : { baselineFingerprints: input.baselines.map(file => ({
      path: file.path, fingerprint: fingerprintFileContent(file.content),
    })) }),
  });
  if (identity === undefined) return appTransitionFailure("PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED");
  return { ok: true, value: { fingerprint: fingerprintJsonValue({
    optionalCapabilities: identity.optionalCapabilities,
    influencingFingerprint,
    targetLockfileFingerprint: input.targetLockfileFingerprint,
    expectedBaselines: identity.expectedBaselines,
  }) } };
}
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const maximumContentBytes = 1024 * 1024;
type VisualAdmission = Readonly<{
  baselinePaths: readonly [string, string];
  verifyAppTransitionVisualInputIdentity: (input: Readonly<{
    optionalCapabilities: readonly string[];
    influencingFingerprint: `sha256:${string}`;
    targetLockfileFingerprint: `sha256:${string}`;
    baselineFingerprints?: readonly AppTransitionPathFingerprint[];
  }>) => Readonly<{ optionalCapabilities: readonly string[]; expectedBaselines: readonly string[] }> | undefined;
}>;
const visualAdmissionModule: unknown = createRequire(new URL("../../package.json", import.meta.url))("./src/lifecycle/app-transition-visual-admission.cjs");
if (visualAdmissionModule === null || typeof visualAdmissionModule !== "object" ||
    !("baselinePaths" in visualAdmissionModule) || !Array.isArray(visualAdmissionModule.baselinePaths) ||
    visualAdmissionModule.baselinePaths.length !== 2 || visualAdmissionModule.baselinePaths.some(path => typeof path !== "string") ||
    !("verifyAppTransitionVisualInputIdentity" in visualAdmissionModule) || typeof visualAdmissionModule.verifyAppTransitionVisualInputIdentity !== "function") {
  throw new Error("PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED");
}
const visualAdmission = visualAdmissionModule as VisualAdmission;
export const appTransitionBaselinePaths = visualAdmission.baselinePaths;
export function appTransitionFailure(code: AppTransitionFailureCode): AppTransitionResult<never> {
  return { ok: false, issues: [{
        code, path: [], context: { reason: "precondition-refused" }
      }] };
}
function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0; }
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("CONTENT_INVALID");
  }
  return value as Record<string, unknown>;
}
function text(bytes: Uint8Array): string {
  if (bytes.length > maximumContentBytes) {
    throw new TypeError("CONTENT_INVALID");
  }
  return decoder.decode(bytes);
}
function required(files: ReadonlyMap<string, Uint8Array>, path: string): Uint8Array {
  const bytes = files.get(path);
  if (bytes === undefined) {
    throw new TypeError("CONTENT_INVALID");
  }
  return bytes;
}
function serialize(value: unknown): Uint8Array {
  return encoder.encode(stringify(value, {
    version: "1.2", schema: "core", sortMapEntries: true, aliasDuplicateObjects: false, indent: 2, lineWidth: 0
  }));
}
function appendNavigation(source: unknown, target: unknown): unknown[] {
  if (!Array.isArray(source) || !Array.isArray(target)) {
    throw new TypeError("CONTENT_INVALID");
  }
  const sourceItems: readonly unknown[] = source;
  const targetItems: readonly unknown[] = target;
  const destinations = new Set(sourceItems.map(item => record(item).href));
  return [...sourceItems, ...targetItems.filter(item => !destinations.has(record(item).href))];
}
function migrateSite(source: Uint8Array, target: Uint8Array, validators: AppTransitionContentValidators): Uint8Array {
  const current = record(validators.parseSite(validators.parseYaml(text(source))));
  const desired = record(validators.parseSite(validators.parseYaml(text(target))));
  const migrated = { ...current, navigation: appendNavigation(current.navigation, desired.navigation) };
  validators.parseSite(migrated);
  const bytes = serialize(migrated);
  validators.parseSite(validators.parseYaml(text(bytes)));
  return bytes;
}
function localizedCatalogs(files: ReadonlyMap<string, Uint8Array>, profile: "portfolio" | "site", validators: AppTransitionContentValidators): readonly unknown[] {
  const catalogs = (["en-CA", "fr-CA"] as const).map(locale => validators.parseLocalized(validators.parseYaml(text(required(files, `apps/web/content/${locale}/localized-content.yaml`))), locale, profile));
  validators.assertParity(catalogs[0], catalogs[1], profile);
  return catalogs;
}
function migrateLocalized(source: ReadonlyMap<string, Uint8Array>, target: ReadonlyMap<string, Uint8Array>, validators: AppTransitionContentValidators): Map<string, Uint8Array> {
  const sourceCatalogs = localizedCatalogs(source, "portfolio", validators);
  const targetCatalogs = localizedCatalogs(target, "site", validators);
  const migrated = (["en-CA", "fr-CA"] as const).map((locale, index) => {
    const current = record(sourceCatalogs[index]);
    const desired = record(targetCatalogs[index]);
    const currentPages = record(current.pages);
    const desiredPages = record(desired.pages);
    const pages = {
      ...currentPages, about: desiredPages.about, workFeatured: desiredPages.workFeatured
    };
    return { locale, value: validators.parseLocalized({
        ...current, pages, navigation: appendNavigation(current.navigation, desired.navigation)
      }, locale, "site") };
  });
  validators.assertParity(migrated[0]?.value, migrated[1]?.value, "site");
  return new Map(migrated.map(({ locale, value }) => [`apps/web/content/${locale}/localized-content.yaml`, serialize(value)]));
}
function validateRoutedContent(
  files: ReadonlyMap<string, Uint8Array>,
  validators: AppTransitionContentValidators,
): void {
  for (const name of ["about", "not-found", "work-featured", "routing"]) {
    const bytes = files.get(`apps/web/content/en-CA/${name}.yaml`);
    if (bytes === undefined) continue;
    const value = validators.parseYaml(text(bytes));
    if (name === "routing") validators.parseRouting(value);
    else validators.parseRoutedPage(value);
  }
}
function validateAdditionalContent(
  files: ReadonlyMap<string, Uint8Array>,
  project: RenderedSkeleton["project"],
  validators: AppTransitionContentValidators,
): void {
  const content = [
    ["apps/web/content/content.config.yaml", validators.parseConfiguration],
    ["apps/web/content/en-CA/observability.yaml", validators.parseErrorCopy],
    ["apps/web/content/en-CA/analytics.yaml", validators.parseAnalytics],
    ["apps/web/content/fr-CA/analytics.yaml", validators.parseAnalytics],
  ] as const;
  for (const [path, validate] of content) {
    const bytes = files.get(path);
    if (bytes !== undefined) validate(validators.parseYaml(text(bytes)));
  }
  if (project.selectedCapabilities.includes("booking-calendly")) {
    const locales = project.selectedCapabilities.includes("multilingual") ? ["en-CA", "fr-CA"] : ["en-CA"];
    for (const locale of locales) {
      const bytes = required(files, `apps/web/content/${locale}/booking-calendly.yaml`);
      validators.parseBooking(validators.parseYaml(text(bytes)));
    }
  }
}
function fileSurface(surfaces: readonly ManagedSurfaceDescriptor[], path: string): ManagedSurfaceDescriptor | undefined {
  const matches = surfaces.filter(surface => surface.path === path && surface.fingerprintTarget.kind === "file");
  return matches.length === 1 ? matches[0] : undefined;
}
function owner(surface: ManagedSurfaceDescriptor): string {
  return surface.owner.kind === "builder-kernel" ? "builder-kernel" : surface.owner.identifier;
}
function mergeManifest(source: Uint8Array, target: Uint8Array, current: Uint8Array, profile: "portfolio" | "site", surfaces: readonly ManagedSurfaceDescriptor[], validators: AppTransitionContentValidators): Uint8Array {
  const before = record(JSON.parse(text(source)));
  const desired = record(JSON.parse(text(target)));
  const actual = record(JSON.parse(text(current)));
  validators.parseYaml(text(current));
  const pointers = [
    "/dependencies/effect", "/scripts/test:integration:cloudflare",
    ...(record(before.scripts).typecheck === record(desired.scripts).typecheck ? [] : ["/scripts/typecheck"]),
    ...(profile === "portfolio" ? ["/dependencies/next", "/devDependencies/eslint-config-next"] : []),
  ];
  const merged = { ...actual };
  for (const pointer of pointers) {
    const [, section, member] = pointer.split("/");
    if (section === undefined || member === undefined || surfaces.filter(surface => surface.path === "apps/web/package.json" && surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === pointer).length !== 1) {
      throw new TypeError("CONTENT_INVALID");
    }
    const sourceSection = record(before[section]);
    const targetSection = record(desired[section]);
    const currentSection = record(actual[section]);
    if (stringifyCanonicalJson(currentSection[member] ?? null) !== stringifyCanonicalJson(sourceSection[member] ?? null) || Object.hasOwn(currentSection, member) !== Object.hasOwn(sourceSection, member)) {
      throw new TypeError("CONTENT_INVALID");
    }
    merged[section] = { ...record(merged[section]), [member]: targetSection[member] };
  }
  // The fixed lockfile can retain scripts/metadata, but cannot install an
  // unrepresented dependency graph. Dependency drift is never silently lost.
  for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "pnpm", "resolutions", "overrides"]) {
    if (stringifyCanonicalJson(actual[section] ?? null) !== stringifyCanonicalJson(before[section] ?? null)) {
      throw new TypeError("CONTENT_INVALID");
    }
  }
  return encoder.encode(`${stringifyCanonicalJson(merged)}\n`);
}
export function appTransitionInfluencingFingerprints(files: readonly GeneratedFile[]): readonly AppTransitionPathFingerprint[] {
  // Include runtime, build, manifest, workspace, and visual-runner inputs.
  // Exclusions are explicit non-rendered metadata and proven off-home data.
  return files.filter(({ path }) =>
    path !== ".gitignore" &&
    !path.startsWith(".github/") &&
    !/(?:^|\/)(?:AGENTS|README)\.md$/.test(path) &&
    (path === "apps/web/tests/visual/home-visual.spec.ts" || !/(?:^|\/)(?:docs|tests)\//.test(path)) &&
    !path.includes("/long-form/") &&
    !/^apps\/web\/content\/en-CA\/(?:about|work-featured|not-found|routing)\.yaml$/.test(path),
  ).map(({ path, content }) => ({ path, fingerprint: fingerprintFileContent(content) })).sort((a, b) => compareText(a.path, b.path));
}
export function prepareAppProfileTransition(input: Readonly<{
  source: RenderedSkeleton;
  target: RenderedSkeleton;
  currentFiles: ReadonlyMap<string, Uint8Array>;
  validators: AppTransitionContentValidators;
}>): AppTransitionResult<AppTransitionPreparation> {
  try {
    if (input.source.project.selectedCapabilities.some(identifier => ["contact-form-web3forms", "transactional-email-resend", "app-foundation", "application-persistence", "background-job-delivery"].includes(identifier))) return appTransitionFailure("PROFILE_TRANSITION_UNSUPPORTED");
    const profile = input.source.project.originProfile;
    const edge = resolveSupportedProfileTransition({
      fromProfile: profile, fromRecipeVersion: input.source.project.recipeVersion, toProfile: input.target.project.originProfile, toRecipeVersion: input.target.project.recipeVersion
    });
    if (!edge.ok || input.target.project.originProfile !== "app" || (profile !== "portfolio" && profile !== "site")) {
      return appTransitionFailure("PROJECT_INSPECTION_INVALID");
    }
    const source = new Map(input.source.files.map(({ path, content }) => [path, content]));
    const target = new Map(input.target.files.map(({ path, content }) => [path, content]));
    validateRoutedContent(input.currentFiles, input.validators);
    validateRoutedContent(target, input.validators);
    validateAdditionalContent(input.currentFiles, input.source.project, input.validators);
    validateAdditionalContent(target, input.target.project, input.validators);
    const multilingual = input.source.project.selectedCapabilities.includes("multilingual");
    input.validators.parseSite(input.validators.parseYaml(text(required(input.currentFiles, "apps/web/content/en-CA/site.yaml"))));
    input.validators.parseMarkdown(text(required(input.currentFiles, "apps/web/content/en-CA/long-form/introduction.md")));
    if (multilingual) {
      localizedCatalogs(input.currentFiles, profile, input.validators);
    }
    const migrated = multilingual && profile === "portfolio" ? migrateLocalized(input.currentFiles, target, input.validators) : new Map<string, Uint8Array>();
    if (profile === "portfolio" && !multilingual) {
      migrated.set("apps/web/content/en-CA/site.yaml", migrateSite(required(input.currentFiles, "apps/web/content/en-CA/site.yaml"), required(target, "apps/web/content/en-CA/site.yaml"), input.validators));
    }
    const paths = [...new Set([...source.keys(), ...target.keys()])].sort(compareText);
    const files: GeneratedFile[] = [];
    const dispositions: AppTransitionDisposition[] = [];
    const preservedFingerprints: AppTransitionPathFingerprint[] = [];
    for (const path of paths) {
      const previous = source.get(path);
      const desired = target.get(path);
      const current = input.currentFiles.get(path);
      if (previous !== undefined && current === undefined) {
        return appTransitionFailure("PROJECT_DRIFT_DETECTED");
      }
      if (previous === undefined && current !== undefined) {
        return appTransitionFailure("PROFILE_TRANSITION_ACTION_CONFLICT");
      }
      if (path === "apps/web/package.json") {
        const content = mergeManifest(required(source, path), required(target, path), required(input.currentFiles, path), profile, input.target.surfaces, input.validators);
        files.push({ path, content });
        dispositions.push({
          kind: "merge-json", path, reason: "exact-package-members", ownership: "merge-managed", owner: "builder-kernel"
        });
        continue;
      }
      const surface = fileSurface(input.target.surfaces, path) ?? fileSurface(input.source.surfaces, path);
      if (surface === undefined) {
        return appTransitionFailure("PROJECT_INSPECTION_INVALID");
      }
      const common = {
        path, owner: owner(surface), ownership: surface.ownership
      };
      if (previous === undefined && desired !== undefined) {
        files.push({ path, content: new Uint8Array(desired) });
        dispositions.push({
          ...common, kind: "create-file", reason: "target-required"
        });
        continue;
      }
      if (current === undefined || previous === undefined) {
        return appTransitionFailure("PROJECT_INSPECTION_INVALID");
      }
      if (desired === undefined) {
        return appTransitionFailure("PROFILE_TRANSITION_ACTION_CONFLICT");
      }
      if (surface.ownership !== "application-owned" && !sameBytes(current, previous)) {
        return appTransitionFailure("PROJECT_DRIFT_DETECTED");
      }
      const migration = migrated.get(path);
      if (migration !== undefined) {
        files.push({ path, content: migration });
        dispositions.push({
          ...common, kind: "migrate-file", reason: "content-preserving-migration"
        });
        continue;
      }
      const compatibleContent = surface.ownership === "application-owned" && (sameBytes(previous, desired) || path.endsWith(".md") || (multilingual && path === "apps/web/content/en-CA/site.yaml") || appTransitionBaselinePaths.some(baseline => baseline === path));
      if (compatibleContent || sameBytes(previous, desired)) {
        files.push({ path, content: new Uint8Array(current) });
        dispositions.push({
          ...common, kind: "preserve-file", reason: "compatible-content"
        });
        preservedFingerprints.push({ path, fingerprint: fingerprintFileContent(current) });
        continue;
      }
      if (!sameBytes(current, previous)) {
        return appTransitionFailure("PROJECT_DRIFT_DETECTED");
      }
      files.push({ path, content: new Uint8Array(desired) });
      dispositions.push({
        ...common, kind: "replace-file", reason: "recognized-source"
      });
    }
    return { ok: true, value: {
        files, dispositions, preservedFingerprints, influencingFingerprints: appTransitionInfluencingFingerprints(files)
      } };
  }
  catch {
    return appTransitionFailure("PROFILE_TRANSITION_CONTENT_INVALID");
  }
}
export function selectAppTransitionVisuals(input: Readonly<{
  prepared: AppTransitionPreparation;
  source: RenderedSkeleton;
  evidence: AppTransitionVisualEvidence | undefined;
}>): AppTransitionResult<AppTransitionPreparation> {
  if (input.source.project.selectedCapabilities.some(identifier => ["contact-form-web3forms", "transactional-email-resend", "app-foundation", "application-persistence", "background-job-delivery"].includes(identifier))) return appTransitionFailure("PROFILE_TRANSITION_UNSUPPORTED");
  if (input.source.project.originProfile === "site") {
    return { ok: true, value: input.prepared };
  }
  const evidence = input.evidence;
  const optional = input.source.project.selectedCapabilities.filter(identifier => ["analytics", "booking-calendly", "multilingual"].includes(identifier));
  if (evidence === undefined || !/^sha256:[a-f0-9]{64}$/.test(evidence.manifestFingerprint) || evidence.sourceProfile !== "portfolio" || stringifyCanonicalJson(evidence.optionalCapabilities) !== stringifyCanonicalJson(optional) || stringifyCanonicalJson(evidence.influencingFingerprints) !== stringifyCanonicalJson(input.prepared.influencingFingerprints) || evidence.baselines.length !== 2 || appTransitionBaselinePaths.some(path => evidence.baselines.filter(file => file.path === path).length !== 1)) {
    return appTransitionFailure("PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED");
  }
  const baselineFiles = new Map(evidence.baselines.map(file => [file.path, file.content]));
  for (const bytes of baselineFiles.values())
    if (bytes.length < 24 || bytes.length > maximumContentBytes || !sameBytes(bytes.subarray(0, 8), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))) {
      return appTransitionFailure("PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED");
    }
  return { ok: true, value: {
      ...input.prepared,
      files: input.prepared.files.map(file => ({ path: file.path, content: new Uint8Array(baselineFiles.get(file.path) ?? file.content) })),
      dispositions: input.prepared.dispositions.map(disposition => baselineFiles.has(disposition.path) ? {
        ...disposition, kind: "replace-file", reason: "recognized-source"
      } : disposition),
      preservedFingerprints: input.prepared.preservedFingerprints.filter(({ path }) => !baselineFiles.has(path)),
    } };
}
