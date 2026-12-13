import { standardsVersions, type StandardsView } from "../contracts/capability.js";

export const currentNextVersion = "16.4.5";

const environmentLockfileKeys = [
  "portfolio-0.11.7-foundation", "app-0.2.7", "app-0.2.7-persistence",
  "portfolio-0.12.0", "site-0.13.0", "app-0.3.0",
] as const;
export type EnvironmentLockfileKey = typeof environmentLockfileKeys[number];
const earliestDependencyPolicy = "glob-14.0.3-cross-spawn-7.0.6";
export const previousDependencyPolicy = "glob-14.0.6-cross-spawn-7.1.0";
export type RetainedDependencyPolicy = true | typeof previousDependencyPolicy;
type ArchivedDependencyPolicy = typeof earliestDependencyPolicy | typeof previousDependencyPolicy;
type CurrentRecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof currentNextVersion}`;
const releasedStandardsSuffix = `standards-${standardsVersions.released.packageVersion}` as const;
type RecipeLockfileSuffix = ArchivedDependencyPolicy | typeof releasedStandardsSuffix;
export type RecipeLockfileVersion = CurrentRecipeLockfileVersion | `${CurrentRecipeLockfileVersion}-${RecipeLockfileSuffix}`;

function archiveSuffix(policy?: RetainedDependencyPolicy): ArchivedDependencyPolicy | undefined {
  return policy === true ? earliestDependencyPolicy : policy;
}

export function recipeLockfileVersion(key: EnvironmentLockfileKey, policy?: RetainedDependencyPolicy, standardsView: StandardsView = "legacy"): RecipeLockfileVersion {
  const base = `${key}-next-${currentNextVersion}` as const;
  const suffix = standardsView === "released" ? releasedStandardsSuffix : archiveSuffix(policy);
  return suffix === undefined ? base : `${base}-${suffix}`;
}

export function retainedDependencyPolicy(version: RecipeLockfileVersion): RetainedDependencyPolicy | undefined {
  if (version.endsWith(`-${earliestDependencyPolicy}`)) return true;
  if (version.endsWith(`-${previousDependencyPolicy}`)) return previousDependencyPolicy;
  return undefined;
}

export const supportedRecipeLockfileVersions: readonly RecipeLockfileVersion[] = Object.freeze(
  environmentLockfileKeys.flatMap(key => [
    recipeLockfileVersion(key), recipeLockfileVersion(key, previousDependencyPolicy), recipeLockfileVersion(key, true),
    recipeLockfileVersion(key, undefined, "released"),
  ]),
);

export function createRecipeLockfileUrl(version: string): URL {
  const supported = supportedRecipeLockfileVersions.find(candidate => candidate === version);
  if (supported === undefined) {
    throw new TypeError("recipe-lockfile-version-unsupported");
  }
  const suffix = supported.endsWith(`-${releasedStandardsSuffix}`) ? releasedStandardsSuffix : archiveSuffix(retainedDependencyPolicy(supported));
  const directory = suffix === undefined ? supported : supported.slice(0, -suffix.length - 1);
  const file = suffix === undefined ? "pnpm-lock.yaml" : `pnpm-lock.${suffix}.yaml`;
  return new URL(`../../lockfiles/web-recipe-${directory}/${file}`, import.meta.url);
}
