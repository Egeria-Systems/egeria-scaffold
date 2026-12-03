export const currentNextVersion = "16.4.5";

const environmentLockfileKeys = [
  "portfolio-0.11.7-foundation", "app-0.2.7", "app-0.2.7-persistence",
  "portfolio-0.12.0", "site-0.13.0", "app-0.3.0",
] as const;
export type EnvironmentLockfileKey = typeof environmentLockfileKeys[number];
const retainedDependencies = "glob-14.0.3-cross-spawn-7.0.6";
type CurrentRecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof currentNextVersion}`;
export type RecipeLockfileVersion = CurrentRecipeLockfileVersion | `${CurrentRecipeLockfileVersion}-${typeof retainedDependencies}`;

export function recipeLockfileVersion(key: EnvironmentLockfileKey, retained: boolean): RecipeLockfileVersion {
  return retained ? `${key}-next-${currentNextVersion}-${retainedDependencies}` : `${key}-next-${currentNextVersion}`;
}

export function usesRetainedDependencies(version: RecipeLockfileVersion): boolean {
  return version.endsWith(`-${retainedDependencies}`);
}

export const supportedRecipeLockfileVersions: readonly RecipeLockfileVersion[] = Object.freeze(
  environmentLockfileKeys.flatMap(key => [recipeLockfileVersion(key, false), recipeLockfileVersion(key, true)]),
);

export function createRecipeLockfileUrl(version: string): URL {
  const supported = supportedRecipeLockfileVersions.find(candidate => candidate === version);
  if (supported === undefined) {
    throw new TypeError("recipe-lockfile-version-unsupported");
  }
  const retained = usesRetainedDependencies(supported);
  const directory = retained ? supported.slice(0, -retainedDependencies.length - 1) : supported;
  const file = retained ? `pnpm-lock.${retainedDependencies}.yaml` : "pnpm-lock.yaml";
  return new URL(`../../lockfiles/web-recipe-${directory}/${file}`, import.meta.url);
}
