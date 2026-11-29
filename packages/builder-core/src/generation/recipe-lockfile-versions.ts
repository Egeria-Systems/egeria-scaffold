export const currentNextVersion = "16.4.5";

const environmentLockfileKeys = [
  "portfolio-0.11.7-foundation", "app-0.2.7", "app-0.2.7-persistence",
  "portfolio-0.12.0", "site-0.13.0", "app-0.3.0",
] as const;
export type EnvironmentLockfileKey = typeof environmentLockfileKeys[number];
export type RecipeLockfileVersion = `${EnvironmentLockfileKey}-next-${typeof currentNextVersion}`;

export const supportedRecipeLockfileVersions: readonly RecipeLockfileVersion[] = Object.freeze(
  environmentLockfileKeys.map(key => `${key}-next-${currentNextVersion}` as const),
);

export function createRecipeLockfileUrl(version: string): URL {
  if (!supportedRecipeLockfileVersions.some(supported => supported === version)) {
    throw new TypeError("recipe-lockfile-version-unsupported");
  }
  return new URL(`../../lockfiles/web-recipe-${version}/pnpm-lock.yaml`, import.meta.url);
}
