import { parseDocument } from "yaml";
import type { InstalledState } from "../contracts/state.js";
import { deploymentAdapterVersions, deploymentAdapterViewForVersion, standardsTypecheck, standardsVersions, standardsViewForVersion, type StandardsView } from "../contracts/capability.js";
import { fingerprintFileContent, fingerprintJsonValue } from "../ownership/fingerprint.js";
import type { RenderedSkeleton } from "./render-skeleton.js";
import { applicationEnvironmentRecipeVersions } from "../contracts/profile.js";

import { currentGlobDependencyPolicy, currentLegacyDependencyPolicy, currentMinimatchDependencyPolicy, currentNextDependencyPolicy, currentNextVersion, currentParse5DependencyPolicy, currentViteDependencyPolicy, nextVersionForDependencyPolicy, openNextVersionForDependencyPolicy, previousDependencyPolicy, recipeLockfileVersion, retainedNextVersion, retainedReleasedDependencyPolicy, type EnvironmentLockfileKey, type RecipeLockfileVersion, type RetainedDependencyPolicy, type SupportedNextVersion, type SupportedOpenNextVersion } from "./recipe-lockfile-versions.js";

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
    glob: { workspace: "sha256:6a075316633b6bd8945a7333b6e6474664fa4ea02e501255d1f9b62d6de1e202",
      releasedLock: "sha256:978c4b0a6f8ba48c76f05e511c7c009bfdcd1146d15c52795e709c88962e4e50",
      legacyLock: "sha256:90b592746197af5dccef54e35f06987fbe73d86bc59f1cca65e28eca4ac6c1c2" },
    minimatch: { workspace: "sha256:04c55496b4093b66c7afdf8d2e9da3024c80e3f564d1df342f6f1fbc155ab4b1",
      releasedLock: "sha256:ab88dcc9559bd6a7f11d1578a921a76e55cf5f2763b06218b94a05614bf6e95f",
      legacyLock: "sha256:581f00092868692500c76354a0a1518cc89a36733531a4f7c86dc69ede2fdc7c" },
    parse5: { workspace: "sha256:e0628ec246a0f9d41508c48e2a2e8daccffb7ae486684b5a4fe77f2bfb2176fb",
      releasedLock: "sha256:5c80213ea0c5c0bbee903ff4c947bc9c7726a8620c596130e9a32622929a10e4",
      legacyLock: "sha256:8c35cd247e448312544429fc5ef7e79057caabcdc5c4a29356420e9310e2e1a0" },
    next: { workspace: "sha256:82c0e78039c385ea139e229bb3e0a9d7e21510a0bada79d811e8c6647ca4e8b3",
      releasedLock: "sha256:21a3425dc10bdf31d98fb36e7179f2088e3af1324f7adc8cd5e02a339e9b2035",
      legacyLock: "sha256:4ce8899842650803d225e88b67eced7e8e19b1c61cc6d5e2a85c3b8a5f31f0fc" },
    vite: { workspace: "sha256:ead858ed68ef0aeb4c24ded7cdd278814c1a786add763ce56a32b80de6b97d41",
      releasedLock: "sha256:2095b49ae285ebc8fddd90c55a07702adb465dbb8b46b8426852e921be27a24e",
      legacyLock: "sha256:0418cd76e7175c28a022f70df5806cfa57d4b7c13772364f89a48ba7d9136c1f" },
    semver: { workspace: "sha256:00c5d6ee4bca8bee1f3cfceee5e1824ca34f30dbc5783d784671f8f6a1e80941",
      releasedLock: "sha256:af328de29e3ee80f55bec749c619434e00fce0a62ac8a62bf7b9eaa2ae157885",
      legacyLock: "sha256:0dd423f2c8cbaae4345bec5f1be8db83de53ea2f03116b99a9ec2c3f07c5405b" },
    retainedReleasedLock: "sha256:ec5a5e267e6140836f02b040f04612a2d329cd241ddd4ad33a8c8ee756f37705",
    legacy: { workspace: "sha256:41f5847a7e30e97ffb7aa27462b0a62bb6363753239b181838b33958ebbbf752", lock: "sha256:9a6a6886d73d4d5567b09edc7be5b6d8888019224f3d26cfaa399d1b8ec5c339" },
    previous: { workspace: "sha256:85c132dcc638822c79ba90da6f85e2352773582ed2fdd21aaa90fe4702290445", lock: "sha256:ac963ac90d5735a09ddf038ef30b32622e9b5ea0c2593d7122aaccb7ff430590" },
    retained: { workspace: "sha256:bce2f25a339e28fdc6ec7d248318ff2b1273a338e23134d760bc67852f23180d", lock: "sha256:e70b7ad107c93d245c32f9f2c7f8424fd1c4a35a2c146679c55f30cc0c977830" } },
  { family: "app-0.3.0",
    glob: { workspace: "sha256:374bc230ef12309e54747efde2c6fb45b0290a251e6ad155f6b139703e4e0d55",
      releasedLock: "sha256:edb8b063a7e79047af489a1c74bc3fbc2bb8af1f3e341f7da738e5c2ea1e918f",
      legacyLock: "sha256:d3b8be7e2b4b823dc413bdf4ac5619ce90950a88500e30d933a12fd7c6e91cc3" },
    minimatch: { workspace: "sha256:631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad",
      releasedLock: "sha256:39c9c031f1d47243363f45557134d97fdf277e35c8a1979349d1e01d79c2f0eb",
      legacyLock: "sha256:178e5b5a3fea2503c4fb4731a40bee717320a2a2a05fe550b2c8521c367c9588" },
    parse5: { workspace: "sha256:d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233",
      releasedLock: "sha256:3874d51be12fe452b7ca88a82f65735f030855a36288949eafcf698d18d93d4d",
      legacyLock: "sha256:89aa3163cb9e8ef45501732d56159edee9c29dc1f33d3893d01a2bd8518eb79c" },
    next: { workspace: "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9",
      releasedLock: "sha256:d05f6aea1f05dd740374f82ef5e0445e1c39345f2f3aef56f1cae2254eddca29",
      legacyLock: "sha256:e141c18f591a082e3aef056e252dcd963179e1ccceb0d14a83e54c266a6b91c4" },
    vite: { workspace: "sha256:3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db",
      releasedLock: "sha256:73b4b9501397f120a1b8f74797e5f17f467578e80c2642109ff32f3bb44fb13d",
      legacyLock: "sha256:88af557e1624734d78fc7bf7ae747909ba36100e651241e7b009a93164817446" },
    semver: { workspace: "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf",
      releasedLock: "sha256:a8f95dc8eb709f4999557d7798d4d29904ccce2e40ee8b4e485eef49a00f22bc",
      legacyLock: "sha256:8979901f2b766cd8f391eede41158de50578007e50d5acde288c366257056ccf" },
    retainedReleasedLock: "sha256:158665a26fa72aeddbabf694f7bd7ab3d996f1af088383850e13ba178485ebb1",
    legacy: { workspace: "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123", lock: "sha256:dcfc7c3371e3ece8a27a92379d1ffa2016348936b305f9203c247a4f3b39936c" },
    previous: { workspace: "sha256:d2d778675e50a17d6aab90faaa70bd0fa761f71e87a3ecb0df019707685d5e41", lock: "sha256:f4d6328477b11be1cfb1cd1656d7f9751ffe274e272af1a7b11f2a0639d1f523" },
    retained: { workspace: "sha256:559a5acf71f6950c2ca20e759c54b04f93afb80c3f5a03a6448ad0f73c3dff1d", lock: "sha256:17988722d44ecb809a7d73d7eb553b33f422596f7089ab9ee04900242260c10f" } },
  { family: "portfolio-0.11.7-foundation",
    glob: { workspace: "sha256:dbbf60519358bfaf8a1ceb335101658c53cf758e70dbb71fe021a3cbb82a49f9",
      releasedLock: "sha256:de86bdf9351b2179ec2bd5e99556c2b35bc77151d04b3382be6b527e3a64f878",
      legacyLock: "sha256:92c212e29d6d8f522738d1a9fb13f819668e14f1112ec1ad5c269381067c1465" },
    minimatch: { workspace: "sha256:666736fa19c06b79ab4f1a9c36757c2380f7fa0a47ff5d7389f102a3f2010a46",
      releasedLock: "sha256:dcc61b2e3d915a5d70baf836174885eb0d3d75c11f31913fe6a80cd4bf93ba9b",
      legacyLock: "sha256:d62a3b527f68e78498ebc890a02413ca6d072e40a9ba6f33aa34a04a84253b97" },
    parse5: { workspace: "sha256:1c0d7d24fc7965fb52ba611ec8ec77ca588cb2aca2a5e6d6385966f9eb4f6892",
      releasedLock: "sha256:63f64cc56f9328e52e743c190b5f774df826fbf5d73c86ee0af56c6c26895036",
      legacyLock: "sha256:44c85be9572560bd5dae8c31039f45505cea4ff530ea7a2137083e7fa0b15530" },
    next: { workspace: "sha256:9df0f314d57fda4bd728361d13f216ca8c6c436da8d14ca8722968a730b12be8",
      releasedLock: "sha256:c29e4312ae4c548da162201530e54964b03d05df11aa2f8b2abdac2644caf33b",
      legacyLock: "sha256:1d390a179e12a0a2a6801d14dd45046452587b7a01592dab987eea5f43deadce" },
    vite: { workspace: "sha256:d21f03ca2b67ed9892073e0d10e49f09b517cf7fe8e707c73bb059f415884b03",
      releasedLock: "sha256:115f5e1d304bf85109801f02c08ad5ac5ddec955522988ffa4b3eb0051738731",
      legacyLock: "sha256:af537655a55f792b89bc9dbc66494ce0f9f426cdc606ddcd02e25a1b8c62c0e2" },
    semver: { workspace: "sha256:c7213cec2775371ec90c5a07bbc15b6cc35273664c83f73ab46dea94cd63b921",
      releasedLock: "sha256:167f6fe67d9d1184fcc8714e1a87ddaa0f40a65e1a6f3998bf5358960b456a7b",
      legacyLock: "sha256:2f918a4d132f1df6e2a69973c71ee83895589a05a7b3b9caae89d1c356c6ad23" },
    retainedReleasedLock: "sha256:f883b0e19a249325af7c68632778669917bdb5590a03fe7976bd1667bfb2799e",
    legacy: { workspace: "sha256:4fd15852f168c068bf75493c86962da5eec77e7a27809a47910e551fd1261599", lock: "sha256:9ff7746af66fc70c15299816048b319a2b77b9493a535611979ecc745beebba8" },
    previous: { workspace: "sha256:1a3a102b7a7d57f608c6701c4c04756e8d90c15b894d049ee6171d6d712719ab", lock: "sha256:aca4fe7bd9bc1aed36bde16dbc42d6ffb90fbe374c54f20f81f6bf962f27f9db" },
    retained: { workspace: "sha256:5e0c092b271e3322a583c6a9ce037e8f6943c9719e0658ce8bb8e7bae10d4984", lock: "sha256:526c473aa0bac20c39435216ceac88b6daca911367ac16a9a13dd1ad53fc3070" } },
  { family: "portfolio-0.12.0",
    glob: { workspace: "sha256:48b207ee4c3ed4e90c1433090f7a42cf9a5140e2264d02f358604a27ad990126",
      releasedLock: "sha256:4ff18250cf8dabe04ce2a3c9b79eb2aadea05bb78b0cbb454afeb95f6b99d71c",
      legacyLock: "sha256:dbb08379efd1b11241b318a4dcfd30e64f0db0bcf2100bd7560e200c74dcfc1e" },
    minimatch: { workspace: "sha256:84f9a6ec2e43d4f8328d757334db912e7ad82adbbb0f41bcfd3ebfb14c4e4997",
      releasedLock: "sha256:6489536955e56947e1fbf36d66a1029bf731a54e7054ae36f9e3139819c3065a",
      legacyLock: "sha256:2baf81df1da8b38340fe57db65af5fc92cf3d8b7f8d04b90c2794592cc7b370d" },
    parse5: { workspace: "sha256:6bb661ff77d7a4f7e6d332b29e74be2b48f936e12a9d2ca1953d3271e726c55b",
      releasedLock: "sha256:ce1ccc1f949ca07340055e9b077948e81c0c2ccbcc39a6ed054d8a7c7c42352a",
      legacyLock: "sha256:e3e5d34d8d292cfb8cdd86487dbdced7bc4f62261a32ab518847391e6179e3f7" },
    next: { workspace: "sha256:2b644a249898ef8c4a45c4e7635b5e85082fc88c9f0cd2eba12257929e76665c",
      releasedLock: "sha256:07905716c430bcabb7d282b37103fc3cffbf074948289bd9473f4bbfc9fa706e",
      legacyLock: "sha256:87da285805115cd1bab564238492a735a9239a18cb634c0965317eaad201ca43" },
    vite: { workspace: "sha256:f0bcbe9a0b67a65ad8b6265ba281401404eb6a5e97c5b6bc812e1826b68f0bb5",
      releasedLock: "sha256:630fec6751c5fe84d0ee7448d1b07dc3948348a334131621beaaa1774a9a21e4",
      legacyLock: "sha256:fa188a24a720b6ce8388cae95aab74fbff787ea93d6a9ec7c1701130db192898" },
    semver: { workspace: "sha256:fca01ce8c1030c3797ec726768d675f6c0c5f71a587c1978bd3e07cba5d229ab",
      releasedLock: "sha256:785a82d3dd5499c03ba23d95a84fef3bb18d14fc6aba68addf530295603cb01e",
      legacyLock: "sha256:b2b4f82801084720b19a753b9ff354639fd50bedc23e36007fa4643dda270ad1" },
    retainedReleasedLock: "sha256:9235f874c5e24e016e8a5892b404c52f8284644034b60a2bc404e89e646fa50f",
    legacy: { workspace: "sha256:7a8b765d0c736d490494546fae4bb1a41fa87e4b8efb84ef0d076d7621182316", lock: "sha256:fbdcd712c237a946c4b6bbc38ddb6f067b4ddc50f72fc5f6190c12d9135e6848" },
    previous: { workspace: "sha256:e36c15b376ab2005b3096e8634f5f8aafd42c37ead7a4daab0f7b977ee738e71", lock: "sha256:62ee6194af2e1acfab68880ec6c3af15fa207bb99bb427d74aa44b6d8afce9c8" },
    retained: { workspace: "sha256:a91e1b66e04605fff44dc168eddd60cab2027adf6218ef89e29fbde892b022da", lock: "sha256:e46a83d2b2fcd45b1368965cc02694cd60d1d9000283341e884287a9df4f3597" } },
  { family: "site-0.13.0",
    glob: { workspace: "sha256:487c22b6dd7da341f2c5c78938e80af06200cd21c747c7863adb2da2729c7bc4",
      releasedLock: "sha256:a90efb466180d4832e2e4805372cb392355caa3f6183797a0fe77ca4436e13f1",
      legacyLock: "sha256:cd9ce5396cdc5e8a8c11866da7f14f9721d0ea78943a3c175b21115c5a4264c2" },
    minimatch: { workspace: "sha256:f41268e4afce898ce19d86cb5cdbf1179541f37da50748d749c2e42ef7356b20",
      releasedLock: "sha256:72f1eb7dccd0c6a72405797154a78b3af9d2e5d7f83f9204ea68da07fa120fc0",
      legacyLock: "sha256:b0fbf590dda66959dfd11e0d28949a328b847c1a6dfbb40f1d59f8d19cf8133c" },
    parse5: { workspace: "sha256:3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c",
      releasedLock: "sha256:587695087c76888c8a7f8b0ab37acae54cc2672035cb293305301c580f591885",
      legacyLock: "sha256:33fececb1b6ed74c6173c122d89c8701ccbd44c3d23f20ddab6fda1ce8bc5eb8" },
    next: { workspace: "sha256:fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd",
      releasedLock: "sha256:0e1dd754eedc8e8dc9a64bfbf706397e3d8192a6a648f1c071595d88b1f661f1",
      legacyLock: "sha256:cebb7093cd6a26cbbc32881907b9c666c44e4a3db8a6c5424767120b44b3f239" },
    vite: { workspace: "sha256:8c62153f4d7430007c41edfbc44ec62ea4a956005ab7998b89a88cd4d073e5ba",
      releasedLock: "sha256:bc8944ad4add6ec74f6f555b07ad3851bd992f83d003957421a5864584ac3300",
      legacyLock: "sha256:afe09861024024f112fd30febae39d147287a5dbec752daafb7dc5babb2f1ddf" },
    semver: { workspace: "sha256:d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8",
      releasedLock: "sha256:ed8510f8368089e710a4bd4c8c016470994e6fce2879ca9ea6957ce36891b344",
      legacyLock: "sha256:9737f014bbf801b4171fc17aa8df34fad52a0e97b0c1bc5edca411f6563ef9c5" },
    retainedReleasedLock: "sha256:c4963934406dafcc0524b61e7af415b3f21ffddf4884a21df72006b8a5e4f053",
    legacy: { workspace: "sha256:baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a", lock: "sha256:233140ca560824db1ed90cc512f9d2f46d461141f919719c2456e214767c50dd" },
    previous: { workspace: "sha256:a5721a990945f9da970a4c94c8c2868a6733ecc8a7a6e827466047050c03eace", lock: "sha256:9101b5aa2424c605478b5a986c2456a18e271c3c6f890c0b7400bcd3d050950a" },
    retained: { workspace: "sha256:25f93c3fceeaa13d129748db36f171706ee5ceef5c55a1e529ffcff762057c6b", lock: "sha256:041c4684a58db5b9e12753ce9f132fd02623cd0d8c87fc6d9a27b9d18a35a6ae" } },
] as const;

const knownLockFingerprints = new Set<string>(dependencyPolicies.flatMap(policy => [
  policy.glob.releasedLock, policy.glob.legacyLock,
  policy.minimatch.releasedLock, policy.minimatch.legacyLock, policy.parse5.releasedLock, policy.parse5.legacyLock,
  policy.next.releasedLock, policy.next.legacyLock, policy.vite.releasedLock, policy.vite.legacyLock, policy.semver.releasedLock, policy.semver.legacyLock,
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
  if (policy.glob.workspace === workspace) {
    const lock = standardsView === "released" ? policy.glob.releasedLock : policy.glob.legacyLock;
    return { lock, retained: currentGlobDependencyPolicy };
  }
  if (policy.minimatch.workspace === workspace) {
    const lock = standardsView === "released" ? policy.minimatch.releasedLock : policy.minimatch.legacyLock;
    return { lock, retained: currentMinimatchDependencyPolicy };
  }
  if (policy.parse5.workspace === workspace) {
    const lock = standardsView === "released" ? policy.parse5.releasedLock : policy.parse5.legacyLock;
    return { lock, retained: currentParse5DependencyPolicy };
  }
  if (policy.next.workspace === workspace) {
    const lock = standardsView === "released" ? policy.next.releasedLock : policy.next.legacyLock;
    return { lock, retained: currentNextDependencyPolicy };
  }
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
  if (!hasNextFingerprint(state, nextVersionForDependencyPolicy(policy.retained))) return undefined;
  const deployment = state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare")?.version;
  const adapterView = deploymentAdapterViewForVersion(persistence, installed.includes("background-job-delivery"), deployment);
  const adapter = openNextVersionForDependencyPolicy(policy.retained);
  if (adapterView === undefined || deploymentAdapterVersions[adapterView] !== adapter ||
      !hasOpenNextFingerprint(state, adapter)) return undefined;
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

function declaredDependencyVersion(manifest: Record<string, unknown>, name: string): unknown {
  if (!isRecord(manifest.dependencies)) return undefined;
  const version = manifest.dependencies[name];
  const agrees = ["devDependencies", "optionalDependencies", "peerDependencies"].every(section => {
    const members = manifest[section];
    return !isRecord(members) || members[name] === undefined || members[name] === version;
  });
  return agrees ? version : undefined;
}

export function declaredNextVersion(manifest: Record<string, unknown>): SupportedNextVersion | undefined {
  const version = declaredDependencyVersion(manifest, "next");
  return version === currentNextVersion || version === retainedNextVersion ? version : undefined;
}

export function declaredOpenNextVersion(manifest: Record<string, unknown>): SupportedOpenNextVersion | undefined {
  const version = declaredDependencyVersion(manifest, "@opennextjs/cloudflare");
  return version === deploymentAdapterVersions.current || version === deploymentAdapterVersions.retained ? version : undefined;
}

function hasNextFingerprint(state: InstalledState, version: SupportedNextVersion): boolean {
  const declarations = state.managedSurfaces.filter(surface =>
    surface.identifier === "builder-web-package-next" || (surface.path === "apps/web/package.json" &&
    surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === "/dependencies/next"));
  const [next] = declarations;
  return declarations.length === 1 && next?.identifier === "builder-web-package-next" &&
    next.path === "apps/web/package.json" && next.owner.kind === "builder-kernel" &&
    next.ownership === "merge-managed" && next.mergeStrategy === "json-property" &&
    next.fingerprintTarget.kind === "json-value" && next.fingerprintTarget.pointer === "/dependencies/next" &&
    !state.ejections.includes(next.path) && next.fingerprint === fingerprintJsonValue(version);
}

function hasOpenNextFingerprint(state: InstalledState, version: SupportedOpenNextVersion): boolean {
  const pointer = "/dependencies/@opennextjs~1cloudflare";
  const declarations = state.managedSurfaces.filter(surface =>
    surface.identifier === "deployment-cloudflare-package" || (surface.path === "apps/web/package.json" &&
    surface.fingerprintTarget.kind === "json-value" && surface.fingerprintTarget.pointer === pointer));
  const [adapter] = declarations;
  return declarations.length === 1 && adapter?.identifier === "deployment-cloudflare-package" &&
    adapter.path === "apps/web/package.json" && adapter.owner.kind === "capability" && adapter.owner.identifier === "deployment-cloudflare" &&
    adapter.ownership === "merge-managed" && adapter.mergeStrategy === "json-property" &&
    adapter.fingerprintTarget.kind === "json-value" && adapter.fingerprintTarget.pointer === pointer &&
    !state.ejections.includes(adapter.path) && adapter.fingerprint === fingerprintJsonValue(version);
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
  const version = declaredNextVersion(manifest);
  const adapter = declaredOpenNextVersion(manifest);
  if (version === undefined || adapter !== openNextVersionForDependencyPolicy(version === currentNextVersion ? currentGlobDependencyPolicy : undefined) ||
      development.vitest !== "5.0.3" ||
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
  if (workspace === undefined) {
    return recipeLockfileVersion(key, version === currentNextVersion ? currentGlobDependencyPolicy : undefined, standardsView);
  }
  const policy = dependencyPolicy(key, fingerprintFileContent(workspace), standardsView);
  return policy && nextVersionForDependencyPolicy(policy.retained) === version && openNextVersionForDependencyPolicy(policy.retained) === adapter
    ? recipeLockfileVersion(key, policy.retained, standardsView)
    : undefined;
}

export function resolveRenderedRecipeLockfileVersion(rendered: RenderedSkeleton): RecipeLockfileVersion | undefined {
  const manifest = rendered.files.find(file => file.path === "apps/web/package.json");
  const workspace = rendered.files.find(file => file.path === "pnpm-workspace.yaml");
  if (!manifest || !workspace) return undefined;
  return resolveRecipeLockfileVersion(rendered.project, parsePackageManifest(new TextDecoder().decode(manifest.content)), workspace.content);
}
