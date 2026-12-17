import { parseDocument } from "yaml";
import type { InstalledState } from "../contracts/state.js";
import { standardsTypecheck, standardsVersions, standardsViewForVersion, type StandardsView } from "../contracts/capability.js";
import { fingerprintFileContent, fingerprintJsonValue } from "../ownership/fingerprint.js";
import type { RenderedSkeleton } from "./render-skeleton.js";
import { applicationEnvironmentRecipeVersions } from "../contracts/profile.js";

import { currentLegacyDependencyPolicy, currentNextVersion, currentViteDependencyPolicy, previousDependencyPolicy, recipeLockfileVersion, retainedReleasedDependencyPolicy, type EnvironmentLockfileKey, type RecipeLockfileVersion, type RetainedDependencyPolicy } from "./recipe-lockfile-versions.js";

export { createRecipeLockfileUrl, currentNextVersion, supportedRecipeLockfileVersions } from "./recipe-lockfile-versions.js";

export type RecipeLockfileIdentity = Readonly<{ originProfile: string; recipeVersion: string }>;

export const globModuleEntriesPatch = {
  identifier: "builder-glob-module-entries-patch",
  path: "patches/glob-unbundled-entries.patch",
  fingerprint: "sha256:d8cdccb9238222bf8cb2083d825d769be44e443b20c053fb38d44637ee6b9fca",
} as const;

// Installed state can be reconstructed from controls before reading any package files.
const dependencyPolicies = [
  { family: "app-0.2.7-persistence",
    vite: { workspace: "sha256:546004027ac0c39e2fb5194944a66a5b9302cb7bc54e6761924a1691eb76fc52",
      releasedLock: "sha256:8cbf3ca2921a8080453b6e864ba943565dc6e850bdc84d2fc754f46c30faf6af",
      legacyLock: "sha256:11c379d5619af251b0bc84dcf0d54c16dde64a99ec58d924e6a2cc917300cee4" },
    semver: { workspace: "sha256:00c5d6ee4bca8bee1f3cfceee5e1824ca34f30dbc5783d784671f8f6a1e80941",
      releasedLock: "sha256:af328de29e3ee80f55bec749c619434e00fce0a62ac8a62bf7b9eaa2ae157885",
      legacyLock: "sha256:0dd423f2c8cbaae4345bec5f1be8db83de53ea2f03116b99a9ec2c3f07c5405b" },
    retainedReleasedLock: "sha256:ec5a5e267e6140836f02b040f04612a2d329cd241ddd4ad33a8c8ee756f37705",
    legacy: { workspace: "sha256:41f5847a7e30e97ffb7aa27462b0a62bb6363753239b181838b33958ebbbf752", lock: "sha256:9a6a6886d73d4d5567b09edc7be5b6d8888019224f3d26cfaa399d1b8ec5c339" },
    previous: { workspace: "sha256:85c132dcc638822c79ba90da6f85e2352773582ed2fdd21aaa90fe4702290445", lock: "sha256:ac963ac90d5735a09ddf038ef30b32622e9b5ea0c2593d7122aaccb7ff430590" },
    retained: { workspace: "sha256:bce2f25a339e28fdc6ec7d248318ff2b1273a338e23134d760bc67852f23180d", lock: "sha256:e70b7ad107c93d245c32f9f2c7f8424fd1c4a35a2c146679c55f30cc0c977830" } },
  { family: "app-0.3.0",
    vite: { workspace: "sha256:7469d770a427095034ce20ec075410a96c9e475efc0c2656fed68d4b4e4e673c",
      releasedLock: "sha256:a5cf5a0ccbd995c2cf921790692b16a382c368cb9ac5634080e0888bb3fd45b7",
      legacyLock: "sha256:25f3ccb85d14ae4696dd553d490adea1015b15d608b16cfd63e0288027b8eaae" },
    semver: { workspace: "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf",
      releasedLock: "sha256:a8f95dc8eb709f4999557d7798d4d29904ccce2e40ee8b4e485eef49a00f22bc",
      legacyLock: "sha256:8979901f2b766cd8f391eede41158de50578007e50d5acde288c366257056ccf" },
    retainedReleasedLock: "sha256:158665a26fa72aeddbabf694f7bd7ab3d996f1af088383850e13ba178485ebb1",
    legacy: { workspace: "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123", lock: "sha256:dcfc7c3371e3ece8a27a92379d1ffa2016348936b305f9203c247a4f3b39936c" },
    previous: { workspace: "sha256:d2d778675e50a17d6aab90faaa70bd0fa761f71e87a3ecb0df019707685d5e41", lock: "sha256:f4d6328477b11be1cfb1cd1656d7f9751ffe274e272af1a7b11f2a0639d1f523" },
    retained: { workspace: "sha256:559a5acf71f6950c2ca20e759c54b04f93afb80c3f5a03a6448ad0f73c3dff1d", lock: "sha256:17988722d44ecb809a7d73d7eb553b33f422596f7089ab9ee04900242260c10f" } },
  { family: "portfolio-0.11.7-foundation",
    vite: { workspace: "sha256:caa1c36108aac22046bc7c93dbb681d9895190dc9446fae7a9f58925d2180945",
      releasedLock: "sha256:2460eb1f13bcc58954ba14db7c69b7b2a1697d94ef84f2574951cad0a48ed8ec",
      legacyLock: "sha256:5f050c5e2ec30667d3a0acb8df96280597376c27b2c8e348fbfd8da8eee5801c" },
    semver: { workspace: "sha256:c7213cec2775371ec90c5a07bbc15b6cc35273664c83f73ab46dea94cd63b921",
      releasedLock: "sha256:167f6fe67d9d1184fcc8714e1a87ddaa0f40a65e1a6f3998bf5358960b456a7b",
      legacyLock: "sha256:2f918a4d132f1df6e2a69973c71ee83895589a05a7b3b9caae89d1c356c6ad23" },
    retainedReleasedLock: "sha256:f883b0e19a249325af7c68632778669917bdb5590a03fe7976bd1667bfb2799e",
    legacy: { workspace: "sha256:4fd15852f168c068bf75493c86962da5eec77e7a27809a47910e551fd1261599", lock: "sha256:9ff7746af66fc70c15299816048b319a2b77b9493a535611979ecc745beebba8" },
    previous: { workspace: "sha256:1a3a102b7a7d57f608c6701c4c04756e8d90c15b894d049ee6171d6d712719ab", lock: "sha256:aca4fe7bd9bc1aed36bde16dbc42d6ffb90fbe374c54f20f81f6bf962f27f9db" },
    retained: { workspace: "sha256:5e0c092b271e3322a583c6a9ce037e8f6943c9719e0658ce8bb8e7bae10d4984", lock: "sha256:526c473aa0bac20c39435216ceac88b6daca911367ac16a9a13dd1ad53fc3070" } },
  { family: "portfolio-0.12.0",
    vite: { workspace: "sha256:c2b52fc366e3a97afb586ef98d1e41ec11a33ed6567ba3ccf8c0aa1319aa0c28",
      releasedLock: "sha256:2c02c48b63c4647c216fbddbd01b7a40a7224259c473952eaceec7b23ed6ad5d",
      legacyLock: "sha256:7d6a6c22a67affeeeee7fcffdf63cb2e6e34724969e2a29e4afeac3dcf5a14a6" },
    semver: { workspace: "sha256:fca01ce8c1030c3797ec726768d675f6c0c5f71a587c1978bd3e07cba5d229ab",
      releasedLock: "sha256:785a82d3dd5499c03ba23d95a84fef3bb18d14fc6aba68addf530295603cb01e",
      legacyLock: "sha256:b2b4f82801084720b19a753b9ff354639fd50bedc23e36007fa4643dda270ad1" },
    retainedReleasedLock: "sha256:9235f874c5e24e016e8a5892b404c52f8284644034b60a2bc404e89e646fa50f",
    legacy: { workspace: "sha256:7a8b765d0c736d490494546fae4bb1a41fa87e4b8efb84ef0d076d7621182316", lock: "sha256:fbdcd712c237a946c4b6bbc38ddb6f067b4ddc50f72fc5f6190c12d9135e6848" },
    previous: { workspace: "sha256:e36c15b376ab2005b3096e8634f5f8aafd42c37ead7a4daab0f7b977ee738e71", lock: "sha256:62ee6194af2e1acfab68880ec6c3af15fa207bb99bb427d74aa44b6d8afce9c8" },
    retained: { workspace: "sha256:a91e1b66e04605fff44dc168eddd60cab2027adf6218ef89e29fbde892b022da", lock: "sha256:e46a83d2b2fcd45b1368965cc02694cd60d1d9000283341e884287a9df4f3597" } },
  { family: "site-0.13.0",
    vite: { workspace: "sha256:bac74491bce6ef38d5d98ff94e19825172e754e7c2426baea09a58cb1dda9acc",
      releasedLock: "sha256:193a285f5ddd3166987e3e2be65c7739f377dcebb54e3e8d64ec27cd5dc14049",
      legacyLock: "sha256:cb616766c0a8fc9bc187005ddebc7f252bcadd3aa5d1b60a62697b005afccf4b" },
    semver: { workspace: "sha256:d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8",
      releasedLock: "sha256:ed8510f8368089e710a4bd4c8c016470994e6fce2879ca9ea6957ce36891b344",
      legacyLock: "sha256:9737f014bbf801b4171fc17aa8df34fad52a0e97b0c1bc5edca411f6563ef9c5" },
    retainedReleasedLock: "sha256:c4963934406dafcc0524b61e7af415b3f21ffddf4884a21df72006b8a5e4f053",
    legacy: { workspace: "sha256:baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a", lock: "sha256:233140ca560824db1ed90cc512f9d2f46d461141f919719c2456e214767c50dd" },
    previous: { workspace: "sha256:a5721a990945f9da970a4c94c8c2868a6733ecc8a7a6e827466047050c03eace", lock: "sha256:9101b5aa2424c605478b5a986c2456a18e271c3c6f890c0b7400bcd3d050950a" },
    retained: { workspace: "sha256:25f93c3fceeaa13d129748db36f171706ee5ceef5c55a1e529ffcff762057c6b", lock: "sha256:041c4684a58db5b9e12753ce9f132fd02623cd0d8c87fc6d9a27b9d18a35a6ae" } },
] as const;

const knownLockFingerprints = new Set<string>(dependencyPolicies.flatMap(policy => [
  policy.vite.releasedLock, policy.vite.legacyLock, policy.semver.releasedLock, policy.semver.legacyLock,
  policy.retainedReleasedLock, policy.legacy.lock, policy.previous.lock, policy.retained.lock,
]));

function recipeFamily(profile: string, foundation: boolean, persistence: boolean): EnvironmentLockfileKey {
  if (persistence) return "app-0.2.7-persistence";
  if (profile === "app") return "app-0.3.0";
  if (foundation) return profile === "portfolio" ? "portfolio-0.11.7-foundation" : "app-0.2.7";
  return profile === "portfolio" ? "portfolio-0.12.0" : "site-0.13.0";
}

function dependencyPolicy(
  key: EnvironmentLockfileKey,
  workspace: string,
  standardsView: StandardsView,
): { lock: string; retained: RetainedDependencyPolicy | undefined } | undefined {
  // A site with foundation and a default app use the same dependency graph.
  const policy = dependencyPolicies.find(row => row.family === (key === "app-0.2.7" ? "app-0.3.0" : key));
  if (policy === undefined) return undefined;
  if (policy.vite.workspace === workspace) {
    const lock = standardsView === "released" ? policy.vite.releasedLock : policy.vite.legacyLock;
    return { lock, retained: currentViteDependencyPolicy };
  }
  if (policy.semver.workspace === workspace) {
    return standardsView === "released"
      ? { lock: policy.semver.releasedLock, retained: undefined }
      : { lock: policy.semver.legacyLock, retained: currentLegacyDependencyPolicy };
  }
  if (standardsView === "released") {
    if (policy.legacy.workspace === workspace) return { lock: policy.retainedReleasedLock, retained: retainedReleasedDependencyPolicy };
    return undefined;
  }
  if (policy.legacy.workspace === workspace) return { lock: policy.legacy.lock, retained: undefined };
  if (policy.previous.workspace === workspace) return { lock: policy.previous.lock, retained: previousDependencyPolicy };
  if (policy.retained.workspace === workspace) return { lock: policy.retained.lock, retained: true };
  return undefined;
}

export function recordedBuilderFileFingerprint(state: InstalledState, identifier: string, path: string) {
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
  const persistence = installed.includes("application-persistence");
  const standardsView = standardsViewForVersion(persistence, state.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version);
  if (standardsView === undefined) return undefined;
  const key = recipeFamily(profile, installed.includes("app-foundation"), persistence);
  const workspace = recordedBuilderFileFingerprint(state, "builder-workspace-configuration", "pnpm-workspace.yaml");
  const lock = recordedBuilderFileFingerprint(state, "builder-dependency-lockfile", "pnpm-lock.yaml");
  if (!workspace || lock === null || state.ejections.includes("pnpm-lock.yaml")) return undefined;
  const policy = dependencyPolicy(key, workspace, standardsView);
  if (!policy) return undefined;
  // Read-only render state can precede the lock. A verifier may also have supplied a custom lock.
  if (lock !== undefined && lock !== policy.lock && knownLockFingerprints.has(lock)) return undefined;
  const patch = recordedBuilderFileFingerprint(state, globModuleEntriesPatch.identifier, globModuleEntriesPatch.path);
  if (patch !== (policy.retained === true ? undefined : globModuleEntriesPatch.fingerprint)) return undefined;
  return recipeLockfileVersion(key, policy.retained, standardsView);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasCompetingStandardsDeclaration(manifest: Record<string, unknown>): boolean {
  return [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]
    .some(section => isRecord(section) && Object.hasOwn(section, "@egeria-systems/standards"));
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
  if (hasCompetingStandardsDeclaration(manifest)) return undefined;
  const profile = identity.originProfile;
  if (profile !== "portfolio" && profile !== "site" && profile !== "app") return undefined;
  const environment = identity.recipeVersion === applicationEnvironmentRecipeVersions[profile];
  if (!environment) return undefined;
  const dependencies = manifest.dependencies;
  const development = manifest.devDependencies;
  let standardsView: StandardsView;
  if (development["@egeria-systems/standards"] === standardsVersions.released.packageVersion) {
    standardsView = "released";
  } else if (development["@egeria-systems/standards"] === standardsVersions.legacy.packageVersion) {
    standardsView = "legacy";
  } else {
    return undefined;
  }
  if (!declaresCurrentNext(manifest) || development.vitest !== "5.0.3" ||
      development["eslint-config-next"] !== (profile === "portfolio" ? "16.3.0" : "16.3.3")) return undefined;
  const foundation = dependencies.effect !== undefined;
  if ((foundation && dependencies.effect !== "4.0.0-rc.112") || (profile === "app" && !foundation)) return undefined;
  if (!isRecord(manifest.scripts) || manifest.scripts.typecheck !== standardsTypecheck(standardsView, foundation)) return undefined;
  const persistence = dependencies["drizzle-orm"] !== undefined || development["drizzle-kit"] !== undefined;
  if (persistence) {
    if (profile !== "app" || dependencies["drizzle-orm"] !== "0.45.2" ||
        development["drizzle-kit"] !== "0.31.10" || development["@cloudflare/workers-types"] !== "5.20261006.1") return undefined;
  }
  const key = recipeFamily(profile, foundation, persistence);
  if (workspace === undefined) return recipeLockfileVersion(key, undefined, standardsView);
  const policy = dependencyPolicy(key, fingerprintFileContent(workspace), standardsView);
  return policy && recipeLockfileVersion(key, policy.retained, standardsView);
}

export function resolveRenderedRecipeLockfileVersion(rendered: RenderedSkeleton): RecipeLockfileVersion | undefined {
  const manifest = rendered.files.find(file => file.path === "apps/web/package.json");
  const workspace = rendered.files.find(file => file.path === "pnpm-workspace.yaml");
  if (!manifest || !workspace) return undefined;
  return resolveRecipeLockfileVersion(rendered.project, parsePackageManifest(new TextDecoder().decode(manifest.content)), workspace.content);
}
