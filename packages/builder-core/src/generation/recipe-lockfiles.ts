import { parseDocument } from "yaml";
import type { InstalledState } from "../contracts/state.js";
import { fingerprintFileContent, fingerprintJsonValue } from "../ownership/fingerprint.js";
import type { RenderedSkeleton } from "./render-skeleton.js";
import { applicationEnvironmentRecipeVersions } from "../contracts/profile.js";

import { currentNextVersion, recipeLockfileVersion, type EnvironmentLockfileKey, type RecipeLockfileVersion } from "./recipe-lockfile-versions.js";

export { createRecipeLockfileUrl, currentNextVersion, supportedRecipeLockfileVersions } from "./recipe-lockfile-versions.js";

export type RecipeLockfileIdentity = Readonly<{ originProfile: string; recipeVersion: string }>;

// Installed state can be reconstructed from controls before reading any package files.
const dependencyPolicies = [
  { family: "app-0.2.7-persistence",
    current: { workspace: "sha256:15bded2fcb354cde2e92283b1e9e8f10389c2eca7dd0e55dc214ae463766598a", lock: "sha256:71c5c5f9f896cefda601152510b7f7bf29abe4f0c8ed0bd5856f10258ff0f3ec" },
    retained: { workspace: "sha256:bce2f25a339e28fdc6ec7d248318ff2b1273a338e23134d760bc67852f23180d", lock: "sha256:e70b7ad107c93d245c32f9f2c7f8424fd1c4a35a2c146679c55f30cc0c977830" } },
  { family: "app-0.3.0",
    current: { workspace: "sha256:7c5d4b833da51b1504738b16e40a5ce4ce6ffabd6e1ade748e398bd634126910", lock: "sha256:9e3c021f192ea11f935286f63f93c74908f2052e1abf754ead740415467307fe" },
    retained: { workspace: "sha256:559a5acf71f6950c2ca20e759c54b04f93afb80c3f5a03a6448ad0f73c3dff1d", lock: "sha256:17988722d44ecb809a7d73d7eb553b33f422596f7089ab9ee04900242260c10f" } },
  { family: "portfolio-0.11.7-foundation",
    current: { workspace: "sha256:6c4d1ad7ebb1adeaf231e41a008e233b78282910c568ec3498173b4d71fbf69e", lock: "sha256:4e2075df0cc1c42112ffd3a13b6824a3b1263fe083110ef38ee672a0d1157bde" },
    retained: { workspace: "sha256:5e0c092b271e3322a583c6a9ce037e8f6943c9719e0658ce8bb8e7bae10d4984", lock: "sha256:526c473aa0bac20c39435216ceac88b6daca911367ac16a9a13dd1ad53fc3070" } },
  { family: "portfolio-0.12.0",
    current: { workspace: "sha256:9122cd27691be0b2ab718658dfad9bbcb4b86d257177c679ee1001b720dfa23c", lock: "sha256:c8d1ec8f58818aff11ac4bf7919b47198b1944c942cc0371b26d4263dc205e23" },
    retained: { workspace: "sha256:a91e1b66e04605fff44dc168eddd60cab2027adf6218ef89e29fbde892b022da", lock: "sha256:e46a83d2b2fcd45b1368965cc02694cd60d1d9000283341e884287a9df4f3597" } },
  { family: "site-0.13.0",
    current: { workspace: "sha256:d57bf94ea198f32e6c547352e318685a84a33674c91a4d9a23c49c861e39c2b4", lock: "sha256:2091b846f7e5ce238d0095a5aee3d6d5b0eedf0a7b2f111dfb0a4ed06560b9cc" },
    retained: { workspace: "sha256:25f93c3fceeaa13d129748db36f171706ee5ceef5c55a1e529ffcff762057c6b", lock: "sha256:041c4684a58db5b9e12753ce9f132fd02623cd0d8c87fc6d9a27b9d18a35a6ae" } },
] as const;

function recipeFamily(profile: string, foundation: boolean, persistence: boolean): EnvironmentLockfileKey {
  if (persistence) return "app-0.2.7-persistence";
  if (profile === "app") return "app-0.3.0";
  if (foundation) return profile === "portfolio" ? "portfolio-0.11.7-foundation" : "app-0.2.7";
  return profile === "portfolio" ? "portfolio-0.12.0" : "site-0.13.0";
}

function dependencyPolicy(key: EnvironmentLockfileKey, workspace: string) {
  // A site with foundation and a default app use the same dependency graph.
  const policy = dependencyPolicies.find(row => row.family === (key === "app-0.2.7" ? "app-0.3.0" : key));
  if (policy?.current.workspace === workspace) return { ...policy.current, retained: false };
  if (policy?.retained.workspace === workspace) return { ...policy.retained, retained: true };
  return undefined;
}

function managedFile(state: InstalledState, identifier: string, path: string) {
  const declarations = state.managedSurfaces.filter(surface => surface.identifier === identifier || surface.path === path);
  if (declarations.length === 0) return undefined;
  const [surface] = declarations;
  return declarations.length === 1 && surface?.identifier === identifier && surface.path === path &&
    surface.owner.kind === "builder-kernel" && surface.ownership === "managed" && surface.fingerprintTarget.kind === "file" &&
    surface.mergeStrategy === "replace-file" && !state.ejections.includes(path) ? surface.fingerprint : null;
}

export function installedRecipeLockfileVersion(state: InstalledState): RecipeLockfileVersion | undefined {
  const profile = state.origin.profile;
  if (state.origin.recipeVersion !== applicationEnvironmentRecipeVersions[profile]) return undefined;
  const installed = state.installedCapabilities.map(capability => capability.identifier);
  const key = recipeFamily(profile, installed.includes("app-foundation"), installed.includes("application-persistence"));
  const workspace = managedFile(state, "builder-workspace-configuration", "pnpm-workspace.yaml");
  const lock = managedFile(state, "builder-dependency-lockfile", "pnpm-lock.yaml");
  if (!workspace || lock === null || state.ejections.includes("pnpm-lock.yaml")) return undefined;
  const policy = dependencyPolicy(key, workspace);
  // Read-only render state can precede the lock. A verifier may also have supplied a custom lock.
  if (!policy || (lock !== undefined && lock !== policy.lock && dependencyPolicies.some(row =>
    row.current.lock === lock || row.retained.lock === lock))) return undefined;
  return recipeLockfileVersion(key, policy.retained);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parsePackageManifest(source: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source);
  // JSON.parse accepts duplicate keys. The strict parser checks uniqueness.
  const document = parseDocument(source, { schema: "json", uniqueKeys: true, strict: true });
  if (!isRecord(value) || document.errors.length !== 0 || document.warnings.length !== 0) {
    throw new Error("MANIFEST_INVALID");
  }
  return value;
}

export function declaresCurrentNext(manifest: Record<string, unknown>): boolean {
  if (!isRecord(manifest.dependencies) || manifest.dependencies.next !== currentNextVersion) return false;
  return ["devDependencies", "optionalDependencies", "peerDependencies"].every(section => {
    const members = manifest[section];
    return !isRecord(members) || members.next === undefined || members.next === currentNextVersion;
  });
}

export function hasCurrentNextFingerprint(state: InstalledState): boolean {
  const declarations = state.managedSurfaces.filter(surface =>
    surface.identifier === "builder-web-package-next" || (surface.path === "apps/web/package.json" &&
    surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === "/dependencies/next"));
  const [next] = declarations;
  return declarations.length === 1 && next?.identifier === "builder-web-package-next" &&
    next.path === "apps/web/package.json" && next.owner.kind === "builder-kernel" &&
    next.ownership === "merge-managed" && next.mergeStrategy === "json-property" &&
    next.fingerprintTarget.kind === "json-value" && next.fingerprintTarget.pointer === "/dependencies/next" &&
    !state.ejections.includes(next.path) && next.fingerprint === fingerprintJsonValue(currentNextVersion);
}

export function resolveRecipeLockfileVersion(
  identity: RecipeLockfileIdentity,
  manifest: unknown,
  workspace?: Uint8Array,
): RecipeLockfileVersion | undefined {
  if (!isRecord(manifest) || !isRecord(manifest.dependencies) || !isRecord(manifest.devDependencies)) return undefined;
  const profile = identity.originProfile;
  if (profile !== "portfolio" && profile !== "site" && profile !== "app") return undefined;
  const environment = identity.recipeVersion === applicationEnvironmentRecipeVersions[profile];
  if (!environment) return undefined;
  const dependencies = manifest.dependencies;
  const development = manifest.devDependencies;
  if (!declaresCurrentNext(manifest) || development.vitest !== "5.0.3" ||
      development["eslint-config-next"] !== (profile === "portfolio" ? "16.3.0" : "16.3.3")) return undefined;
  const foundation = dependencies.effect !== undefined;
  if ((foundation && dependencies.effect !== "4.0.0-rc.112") || (profile === "app" && !foundation)) return undefined;
  const persistence = dependencies["drizzle-orm"] !== undefined || development["drizzle-kit"] !== undefined;
  if (persistence) {
    if (profile !== "app" || dependencies["drizzle-orm"] !== "0.45.2" ||
        development["drizzle-kit"] !== "0.31.10" || development["@cloudflare/workers-types"] !== "5.20261006.1") return undefined;
  }
  const key = recipeFamily(profile, foundation, persistence);
  if (workspace === undefined) return recipeLockfileVersion(key, false);
  const policy = dependencyPolicy(key, fingerprintFileContent(workspace));
  return policy && recipeLockfileVersion(key, policy.retained);
}

export function resolveRenderedRecipeLockfileVersion(rendered: RenderedSkeleton): RecipeLockfileVersion | undefined {
  const manifest = rendered.files.find(file => file.path === "apps/web/package.json");
  const workspace = rendered.files.find(file => file.path === "pnpm-workspace.yaml");
  if (!manifest || !workspace) return undefined;
  return resolveRecipeLockfileVersion(rendered.project, parsePackageManifest(new TextDecoder().decode(manifest.content)), workspace.content);
}
