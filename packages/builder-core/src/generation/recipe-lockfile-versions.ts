import { deploymentAdapterVersions, standardsVersions, type StandardsView } from "../contracts/capability.js";

export const retainedNextVersion = "16.4.5";
export const currentNextVersion = "16.5.2";
export type SupportedNextVersion = typeof retainedNextVersion | typeof currentNextVersion;
export type SupportedOpenNextVersion = typeof deploymentAdapterVersions[keyof typeof deploymentAdapterVersions];

const environmentLockfileKeys = [
  "portfolio-0.11.7-foundation", "app-0.2.7", "app-0.2.7-persistence",
  "portfolio-0.12.0", "site-0.13.0", "app-0.3.0",
] as const;
export type EnvironmentLockfileKey = typeof environmentLockfileKeys[number];
const earliestDependencyPolicy = "glob-14.0.3-cross-spawn-7.0.6";
export const previousDependencyPolicy = "glob-14.0.6-cross-spawn-7.1.0";
export const retainedReleasedDependencyPolicy = "semver-6.3.1-7.8.5";
export const currentLegacyDependencyPolicy = "semver-6.3.2-7.8.6";
export const currentViteDependencyPolicy = "vite-8.2.6";
export const currentNextDependencyPolicy = `next-${currentNextVersion}` as const;
export const currentParse5DependencyPolicy = "parse5-8.1.1-minimatch-11.0.10";
export const currentMinimatchVersion = "11.0.25";
export const currentMinimatchDependencyPolicy = `parse5-8.1.1-minimatch-${currentMinimatchVersion}` as const;
export const currentGlobVersion = "15.0.5";
export const currentWsVersion = "8.23.4";
export const currentJsYamlVersion = "4.3.3";
export const currentGlobDependencyPolicy = `glob-${currentGlobVersion}-ws-${currentWsVersion}-js-yaml-${currentJsYamlVersion}` as const;
export type RetainedDependencyPolicy =
  | true
  | typeof previousDependencyPolicy
  | typeof retainedReleasedDependencyPolicy
  | typeof currentLegacyDependencyPolicy
  | typeof currentViteDependencyPolicy
  | typeof currentNextDependencyPolicy
  | typeof currentParse5DependencyPolicy
  | typeof currentMinimatchDependencyPolicy
  | typeof currentGlobDependencyPolicy;
type ArchivedDependencyPolicy = typeof earliestDependencyPolicy | typeof previousDependencyPolicy;
type RetainedRecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof retainedNextVersion}`;
const releasedStandardsSuffix = `standards-${standardsVersions.released.packageVersion}` as const;
const retainedReleasedStandardsSuffix = `${releasedStandardsSuffix}-${retainedReleasedDependencyPolicy}` as const;
const legacyStandardsSuffix = `standards-${standardsVersions.legacy.packageVersion}` as const;
const currentLegacyStandardsSuffix = `${legacyStandardsSuffix}-${currentLegacyDependencyPolicy}` as const;
const viteStandardsSuffixes = {
  legacy: `${legacyStandardsSuffix}-${currentViteDependencyPolicy}`,
  released: `${releasedStandardsSuffix}-${currentViteDependencyPolicy}`,
} as const;
type RecipeLockfileSuffix =
  | ArchivedDependencyPolicy
  | typeof releasedStandardsSuffix
  | typeof retainedReleasedStandardsSuffix
  | typeof currentLegacyStandardsSuffix
  | typeof viteStandardsSuffixes[StandardsView];
type CurrentStandardsSuffix = typeof legacyStandardsSuffix | typeof releasedStandardsSuffix;
type RenewedNextDependencyPolicy = typeof currentParse5DependencyPolicy | typeof currentMinimatchDependencyPolicy | typeof currentGlobDependencyPolicy;
type NextDependencySuffix = CurrentStandardsSuffix | `${CurrentStandardsSuffix}-${RenewedNextDependencyPolicy}`;
type FreshRecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof currentNextVersion}-${NextDependencySuffix}`;
export type RecipeLockfileVersion = RetainedRecipeLockfileVersion | `${RetainedRecipeLockfileVersion}-${RecipeLockfileSuffix}` | FreshRecipeLockfileVersion;

export function nextVersionForDependencyPolicy(policy?: RetainedDependencyPolicy): SupportedNextVersion {
  return policy === currentNextDependencyPolicy || policy === currentParse5DependencyPolicy ||
    policy === currentMinimatchDependencyPolicy || policy === currentGlobDependencyPolicy
    ? currentNextVersion : retainedNextVersion;
}

export function openNextVersionForDependencyPolicy(policy?: RetainedDependencyPolicy): SupportedOpenNextVersion {
  return deploymentAdapterVersions[nextVersionForDependencyPolicy(policy) === currentNextVersion ? "current" : "retained"];
}

function archiveSuffix(policy?: RetainedDependencyPolicy): ArchivedDependencyPolicy | undefined {
  if (policy === true) return earliestDependencyPolicy;
  return policy === previousDependencyPolicy ? policy : undefined;
}

export function recipeLockfileVersion(key: EnvironmentLockfileKey, policy?: RetainedDependencyPolicy, standardsView: StandardsView = "legacy"): RecipeLockfileVersion {
  const standardsSuffix = standardsView === "released" ? releasedStandardsSuffix : legacyStandardsSuffix;
  if (policy === currentParse5DependencyPolicy || policy === currentMinimatchDependencyPolicy || policy === currentGlobDependencyPolicy) {
    return `${key}-next-${currentNextVersion}-${standardsSuffix}-${policy}`;
  }
  if (policy === currentNextDependencyPolicy) {
    return `${key}-next-${currentNextVersion}-${standardsSuffix}`;
  }
  const base = `${key}-next-${retainedNextVersion}` as const;
  let suffix: RecipeLockfileSuffix | undefined = archiveSuffix(policy);
  if (policy === currentViteDependencyPolicy) {
    suffix = viteStandardsSuffixes[standardsView];
  } else if (standardsView === "released") {
    suffix = policy === retainedReleasedDependencyPolicy ? retainedReleasedStandardsSuffix : releasedStandardsSuffix;
  } else if (policy === currentLegacyDependencyPolicy) {
    suffix = currentLegacyStandardsSuffix;
  }
  return suffix === undefined ? base : `${base}-${suffix}`;
}

export function retainedDependencyPolicy(version: RecipeLockfileVersion): RetainedDependencyPolicy | undefined {
  if (version.endsWith(`-${currentGlobDependencyPolicy}`)) return currentGlobDependencyPolicy;
  if (version.endsWith(`-${currentMinimatchDependencyPolicy}`)) return currentMinimatchDependencyPolicy;
  if (version.endsWith(`-${currentParse5DependencyPolicy}`)) return currentParse5DependencyPolicy;
  if (version.includes(`-next-${currentNextVersion}-`)) return currentNextDependencyPolicy;
  if (version.endsWith(`-${earliestDependencyPolicy}`)) return true;
  if (version.endsWith(`-${previousDependencyPolicy}`)) return previousDependencyPolicy;
  if (version.endsWith(`-${retainedReleasedStandardsSuffix}`)) return retainedReleasedDependencyPolicy;
  if (version.endsWith(`-${currentLegacyStandardsSuffix}`)) return currentLegacyDependencyPolicy;
  if (version.endsWith(`-${currentViteDependencyPolicy}`)) return currentViteDependencyPolicy;
  return undefined;
}

export function standardsViewForRecipeLockfileVersion(version: RecipeLockfileVersion): StandardsView {
  return [releasedStandardsSuffix, retainedReleasedStandardsSuffix, viteStandardsSuffixes.released,
    `${releasedStandardsSuffix}-${currentParse5DependencyPolicy}`, `${releasedStandardsSuffix}-${currentMinimatchDependencyPolicy}`,
    `${releasedStandardsSuffix}-${currentGlobDependencyPolicy}`]
    .some(suffix => version.endsWith(`-${suffix}`)) ? "released" : "legacy";
}

export const supportedRecipeLockfileVersions: readonly RecipeLockfileVersion[] = Object.freeze(
  environmentLockfileKeys.flatMap(key => [
    recipeLockfileVersion(key), recipeLockfileVersion(key, previousDependencyPolicy), recipeLockfileVersion(key, true),
    recipeLockfileVersion(key, undefined, "released"), recipeLockfileVersion(key, retainedReleasedDependencyPolicy, "released"),
    recipeLockfileVersion(key, currentLegacyDependencyPolicy),
    recipeLockfileVersion(key, currentViteDependencyPolicy),
    recipeLockfileVersion(key, currentViteDependencyPolicy, "released"),
    recipeLockfileVersion(key, currentNextDependencyPolicy),
    recipeLockfileVersion(key, currentNextDependencyPolicy, "released"),
    recipeLockfileVersion(key, currentParse5DependencyPolicy),
    recipeLockfileVersion(key, currentParse5DependencyPolicy, "released"),
    recipeLockfileVersion(key, currentMinimatchDependencyPolicy),
    recipeLockfileVersion(key, currentMinimatchDependencyPolicy, "released"),
    recipeLockfileVersion(key, currentGlobDependencyPolicy),
    recipeLockfileVersion(key, currentGlobDependencyPolicy, "released"),
  ]),
);

export function createRecipeLockfileUrl(version: string): URL {
  const supported = supportedRecipeLockfileVersions.find(candidate => candidate === version);
  if (supported === undefined) {
    throw new TypeError("recipe-lockfile-version-unsupported");
  }
  const suffix = [
    releasedStandardsSuffix, legacyStandardsSuffix, retainedReleasedStandardsSuffix, currentLegacyStandardsSuffix,
    viteStandardsSuffixes.legacy, viteStandardsSuffixes.released,
    `${legacyStandardsSuffix}-${currentParse5DependencyPolicy}`, `${releasedStandardsSuffix}-${currentParse5DependencyPolicy}`,
    `${legacyStandardsSuffix}-${currentMinimatchDependencyPolicy}`, `${releasedStandardsSuffix}-${currentMinimatchDependencyPolicy}`,
    `${legacyStandardsSuffix}-${currentGlobDependencyPolicy}`, `${releasedStandardsSuffix}-${currentGlobDependencyPolicy}`,
  ]
    .find(value => supported.endsWith(`-${value}`))
    ?? archiveSuffix(retainedDependencyPolicy(supported));
  const directory = suffix === undefined ? supported : supported.slice(0, -suffix.length - 1);
  const file = suffix === undefined ? "pnpm-lock.yaml" : `pnpm-lock.${suffix}.yaml`;
  return new URL(`../../lockfiles/web-recipe-${directory}/${file}`, import.meta.url);
}
