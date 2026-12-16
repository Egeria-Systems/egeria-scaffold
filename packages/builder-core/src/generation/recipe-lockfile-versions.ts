import { standardsVersions, type StandardsView } from "../contracts/capability.js";

export const currentNextVersion = "16.4.5";

const environmentLockfileKeys = [
  "portfolio-0.11.7-foundation", "app-0.2.7", "app-0.2.7-persistence",
  "portfolio-0.12.0", "site-0.13.0", "app-0.3.0",
] as const;
export type EnvironmentLockfileKey = typeof environmentLockfileKeys[number];
const earliestDependencyPolicy = "glob-14.0.3-cross-spawn-7.0.6";
export const previousDependencyPolicy = "glob-14.0.6-cross-spawn-7.1.0";
export const retainedReleasedDependencyPolicy = "semver-6.3.1-7.8.5";
export const currentLegacyDependencyPolicy = "semver-6.3.2-7.8.6";
export type RetainedDependencyPolicy =
  | true
  | typeof previousDependencyPolicy
  | typeof retainedReleasedDependencyPolicy
  | typeof currentLegacyDependencyPolicy;
type ArchivedDependencyPolicy = typeof earliestDependencyPolicy | typeof previousDependencyPolicy;
type CurrentRecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof currentNextVersion}`;
const releasedStandardsSuffix = `standards-${standardsVersions.released.packageVersion}` as const;
const retainedReleasedStandardsSuffix = `${releasedStandardsSuffix}-${retainedReleasedDependencyPolicy}` as const;
const currentLegacyStandardsSuffix = `standards-${standardsVersions.legacy.packageVersion}-${currentLegacyDependencyPolicy}` as const;
type RecipeLockfileSuffix =
  | ArchivedDependencyPolicy
  | typeof releasedStandardsSuffix
  | typeof retainedReleasedStandardsSuffix
  | typeof currentLegacyStandardsSuffix;
export type RecipeLockfileVersion = CurrentRecipeLockfileVersion | `${CurrentRecipeLockfileVersion}-${RecipeLockfileSuffix}`;

function archiveSuffix(policy?: RetainedDependencyPolicy): ArchivedDependencyPolicy | undefined {
  if (policy === true) return earliestDependencyPolicy;
  return policy === previousDependencyPolicy ? policy : undefined;
}

export function recipeLockfileVersion(key: EnvironmentLockfileKey, policy?: RetainedDependencyPolicy, standardsView: StandardsView = "legacy"): RecipeLockfileVersion {
  const base = `${key}-next-${currentNextVersion}` as const;
  let suffix: RecipeLockfileSuffix | undefined = archiveSuffix(policy);
  if (standardsView === "released") {
    suffix = policy === retainedReleasedDependencyPolicy ? retainedReleasedStandardsSuffix : releasedStandardsSuffix;
  } else if (policy === currentLegacyDependencyPolicy) {
    suffix = currentLegacyStandardsSuffix;
  }
  return suffix === undefined ? base : `${base}-${suffix}`;
}

export function retainedDependencyPolicy(version: RecipeLockfileVersion): RetainedDependencyPolicy | undefined {
  if (version.endsWith(`-${earliestDependencyPolicy}`)) return true;
  if (version.endsWith(`-${previousDependencyPolicy}`)) return previousDependencyPolicy;
  if (version.endsWith(`-${retainedReleasedStandardsSuffix}`)) return retainedReleasedDependencyPolicy;
  if (version.endsWith(`-${currentLegacyStandardsSuffix}`)) return currentLegacyDependencyPolicy;
  return undefined;
}

export const supportedRecipeLockfileVersions: readonly RecipeLockfileVersion[] = Object.freeze(
  environmentLockfileKeys.flatMap(key => [
    recipeLockfileVersion(key), recipeLockfileVersion(key, previousDependencyPolicy), recipeLockfileVersion(key, true),
    recipeLockfileVersion(key, undefined, "released"), recipeLockfileVersion(key, retainedReleasedDependencyPolicy, "released"),
    recipeLockfileVersion(key, currentLegacyDependencyPolicy),
  ]),
);

export function createRecipeLockfileUrl(version: string): URL {
  const supported = supportedRecipeLockfileVersions.find(candidate => candidate === version);
  if (supported === undefined) {
    throw new TypeError("recipe-lockfile-version-unsupported");
  }
  const suffix = [releasedStandardsSuffix, retainedReleasedStandardsSuffix, currentLegacyStandardsSuffix]
    .find(value => supported.endsWith(`-${value}`))
    ?? archiveSuffix(retainedDependencyPolicy(supported));
  const directory = suffix === undefined ? supported : supported.slice(0, -suffix.length - 1);
  const file = suffix === undefined ? "pnpm-lock.yaml" : `pnpm-lock.${suffix}.yaml`;
  return new URL(`../../lockfiles/web-recipe-${directory}/${file}`, import.meta.url);
}
