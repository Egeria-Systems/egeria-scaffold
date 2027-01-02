import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { appendFile, lstat, mkdir, mkdtemp, open, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createIsolatedProcessEnvironment, isolatedProcessOptions, pathIdentityMatches, readPathIdentity } from "./isolated-process.mjs";

const execute = promisify(execFile);
const artifactRoot = fileURLToPath(new URL("../../generated-visual-artifacts/dependency-audit/", import.meta.url));
const knownGraphs = [
  {
    "id": "portfolio",
    "lockSha256": "e46a83d2b2fcd45b1368965cc02694cd60d1d9000283341e884287a9df4f3597",
    "workspacePolicySha256": "a91e1b66e04605fff44dc168eddd60cab2027adf6218ef89e29fbde892b022da",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 453,
      "optionalDependencies": 180,
      "totalDependencies": 876
    }
  },
  {
    "id": "site",
    "lockSha256": "041c4684a58db5b9e12753ce9f132fd02623cd0d8c87fc6d9a27b9d18a35a6ae",
    "workspacePolicySha256": "25f93c3fceeaa13d129748db36f171706ee5ceef5c55a1e529ffcff762057c6b",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 453,
      "optionalDependencies": 180,
      "totalDependencies": 876
    }
  },
  {
    "id": "app",
    "lockSha256": "17988722d44ecb809a7d73d7eb553b33f422596f7089ab9ee04900242260c10f",
    "workspacePolicySha256": "559a5acf71f6950c2ca20e759c54b04f93afb80c3f5a03a6448ad0f73c3dff1d",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 453,
      "optionalDependencies": 188,
      "totalDependencies": 888
    }
  },
  {
    "id": "portfolio-email",
    "lockSha256": "526c473aa0bac20c39435216ceac88b6daca911367ac16a9a13dd1ad53fc3070",
    "workspacePolicySha256": "5e0c092b271e3322a583c6a9ce037e8f6943c9719e0658ce8bb8e7bae10d4984",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 453,
      "optionalDependencies": 188,
      "totalDependencies": 888
    }
  },
  {
    "id": "app-persistence",
    "lockSha256": "e70b7ad107c93d245c32f9f2c7f8424fd1c4a35a2c146679c55f30cc0c977830",
    "workspacePolicySha256": "bce2f25a339e28fdc6ec7d248318ff2b1273a338e23134d760bc67852f23180d",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 485,
      "optionalDependencies": 213,
      "totalDependencies": 921
    }
  },
  {
    "id": "portfolio-minimatch-11.0.8-ws-8.23.0-terser-5.51.3",
    "lockSha256": "62ee6194af2e1acfab68880ec6c3af15fa207bb99bb427d74aa44b6d8afce9c8",
    "workspacePolicySha256": "e36c15b376ab2005b3096e8634f5f8aafd42c37ead7a4daab0f7b977ee738e71",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "site-minimatch-11.0.8-ws-8.23.0-terser-5.51.3",
    "lockSha256": "9101b5aa2424c605478b5a986c2456a18e271c3c6f890c0b7400bcd3d050950a",
    "workspacePolicySha256": "a5721a990945f9da970a4c94c8c2868a6733ecc8a7a6e827466047050c03eace",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "app-minimatch-11.0.8-ws-8.23.0-terser-5.51.3",
    "lockSha256": "f4d6328477b11be1cfb1cd1656d7f9751ffe274e272af1a7b11f2a0639d1f523",
    "workspacePolicySha256": "d2d778675e50a17d6aab90faaa70bd0fa761f71e87a3ecb0df019707685d5e41",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "portfolio-email-minimatch-11.0.8-ws-8.23.0-terser-5.51.3",
    "lockSha256": "aca4fe7bd9bc1aed36bde16dbc42d6ffb90fbe374c54f20f81f6bf962f27f9db",
    "workspacePolicySha256": "1a3a102b7a7d57f608c6701c4c04756e8d90c15b894d049ee6171d6d712719ab",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "app-persistence-minimatch-11.0.8-ws-8.23.0-terser-5.51.3",
    "lockSha256": "ac963ac90d5735a09ddf038ef30b32622e9b5ea0c2593d7122aaccb7ff430590",
    "workspacePolicySha256": "85c132dcc638822c79ba90da6f85e2352773582ed2fdd21aaa90fe4702290445",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 484,
      "optionalDependencies": 213,
      "totalDependencies": 920
    }
  },
  {
    "id": "portfolio-cross-spawn-7.1.1",
    "lockSha256": "fbdcd712c237a946c4b6bbc38ddb6f067b4ddc50f72fc5f6190c12d9135e6848",
    "workspacePolicySha256": "7a8b765d0c736d490494546fae4bb1a41fa87e4b8efb84ef0d076d7621182316",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "site-cross-spawn-7.1.1",
    "lockSha256": "233140ca560824db1ed90cc512f9d2f46d461141f919719c2456e214767c50dd",
    "workspacePolicySha256": "baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "app-cross-spawn-7.1.1",
    "lockSha256": "dcfc7c3371e3ece8a27a92379d1ffa2016348936b305f9203c247a4f3b39936c",
    "workspacePolicySha256": "af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "portfolio-email-cross-spawn-7.1.1",
    "lockSha256": "9ff7746af66fc70c15299816048b319a2b77b9493a535611979ecc745beebba8",
    "workspacePolicySha256": "4fd15852f168c068bf75493c86962da5eec77e7a27809a47910e551fd1261599",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "app-persistence-cross-spawn-7.1.1",
    "lockSha256": "9a6a6886d73d4d5567b09edc7be5b6d8888019224f3d26cfaa399d1b8ec5c339",
    "workspacePolicySha256": "41f5847a7e30e97ffb7aa27462b0a62bb6363753239b181838b33958ebbbf752",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 484,
      "optionalDependencies": 213,
      "totalDependencies": 920
    }
  },
  {
    "id": "portfolio-standards-0.3.0",
    "lockSha256": "9235f874c5e24e016e8a5892b404c52f8284644034b60a2bc404e89e646fa50f",
    "workspacePolicySha256": "7a8b765d0c736d490494546fae4bb1a41fa87e4b8efb84ef0d076d7621182316",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "site-standards-0.3.0",
    "lockSha256": "c4963934406dafcc0524b61e7af415b3f21ffddf4884a21df72006b8a5e4f053",
    "workspacePolicySha256": "baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "app-standards-0.3.0",
    "lockSha256": "158665a26fa72aeddbabf694f7bd7ab3d996f1af088383850e13ba178485ebb1",
    "workspacePolicySha256": "af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0",
    "lockSha256": "f883b0e19a249325af7c68632778669917bdb5590a03fe7976bd1667bfb2799e",
    "workspacePolicySha256": "4fd15852f168c068bf75493c86962da5eec77e7a27809a47910e551fd1261599",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "app-persistence-standards-0.3.0",
    "lockSha256": "ec5a5e267e6140836f02b040f04612a2d329cd241ddd4ad33a8c8ee756f37705",
    "workspacePolicySha256": "41f5847a7e30e97ffb7aa27462b0a62bb6363753239b181838b33958ebbbf752",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 495,
      "optionalDependencies": 213,
      "totalDependencies": 931
    }
  },
  {
    "id": "portfolio-standards-0.3.0-semver-6.3.2-7.8.6",
    "lockSha256": "785a82d3dd5499c03ba23d95a84fef3bb18d14fc6aba68addf530295603cb01e",
    "workspacePolicySha256": "fca01ce8c1030c3797ec726768d675f6c0c5f71a587c1978bd3e07cba5d229ab",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "site-standards-0.3.0-semver-6.3.2-7.8.6",
    "lockSha256": "ed8510f8368089e710a4bd4c8c016470994e6fce2879ca9ea6957ce36891b344",
    "workspacePolicySha256": "d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-semver-6.3.2-7.8.6",
    "lockSha256": "167f6fe67d9d1184fcc8714e1a87ddaa0f40a65e1a6f3998bf5358960b456a7b",
    "workspacePolicySha256": "c7213cec2775371ec90c5a07bbc15b6cc35273664c83f73ab46dea94cd63b921",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "app-standards-0.3.0-semver-6.3.2-7.8.6",
    "lockSha256": "a8f95dc8eb709f4999557d7798d4d29904ccce2e40ee8b4e485eef49a00f22bc",
    "workspacePolicySha256": "16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-semver-6.3.2-7.8.6",
    "lockSha256": "af328de29e3ee80f55bec749c619434e00fce0a62ac8a62bf7b9eaa2ae157885",
    "workspacePolicySha256": "00c5d6ee4bca8bee1f3cfceee5e1824ca34f30dbc5783d784671f8f6a1e80941",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 495,
      "optionalDependencies": 213,
      "totalDependencies": 931
    }
  },
  {
    "id": "portfolio-standards-0.1.0-semver-6.3.2-7.8.6",
    "lockSha256": "b2b4f82801084720b19a753b9ff354639fd50bedc23e36007fa4643dda270ad1",
    "workspacePolicySha256": "fca01ce8c1030c3797ec726768d675f6c0c5f71a587c1978bd3e07cba5d229ab",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "site-standards-0.1.0-semver-6.3.2-7.8.6",
    "lockSha256": "9737f014bbf801b4171fc17aa8df34fad52a0e97b0c1bc5edca411f6563ef9c5",
    "workspacePolicySha256": "d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-semver-6.3.2-7.8.6",
    "lockSha256": "2f918a4d132f1df6e2a69973c71ee83895589a05a7b3b9caae89d1c356c6ad23",
    "workspacePolicySha256": "c7213cec2775371ec90c5a07bbc15b6cc35273664c83f73ab46dea94cd63b921",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "app-standards-0.1.0-semver-6.3.2-7.8.6",
    "lockSha256": "8979901f2b766cd8f391eede41158de50578007e50d5acde288c366257056ccf",
    "workspacePolicySha256": "16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-semver-6.3.2-7.8.6",
    "lockSha256": "0dd423f2c8cbaae4345bec5f1be8db83de53ea2f03116b99a9ec2c3f07c5405b",
    "workspacePolicySha256": "00c5d6ee4bca8bee1f3cfceee5e1824ca34f30dbc5783d784671f8f6a1e80941",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 484,
      "optionalDependencies": 213,
      "totalDependencies": 920
    }
  },
  {
    "id": "portfolio-standards-0.3.0-vite-8.2.6",
    "lockSha256": "630fec6751c5fe84d0ee7448d1b07dc3948348a334131621beaaa1774a9a21e4",
    "workspacePolicySha256": "f0bcbe9a0b67a65ad8b6265ba281401404eb6a5e97c5b6bc812e1826b68f0bb5",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 468,
      "optionalDependencies": 185,
      "totalDependencies": 891
    }
  },
  {
    "id": "site-standards-0.3.0-vite-8.2.6",
    "lockSha256": "bc8944ad4add6ec74f6f555b07ad3851bd992f83d003957421a5864584ac3300",
    "workspacePolicySha256": "8c62153f4d7430007c41edfbc44ec62ea4a956005ab7998b89a88cd4d073e5ba",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 468,
      "optionalDependencies": 185,
      "totalDependencies": 891
    }
  },
  {
    "id": "app-standards-0.3.0-vite-8.2.6",
    "lockSha256": "73b4b9501397f120a1b8f74797e5f17f467578e80c2642109ff32f3bb44fb13d",
    "workspacePolicySha256": "3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 468,
      "optionalDependencies": 193,
      "totalDependencies": 903
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-vite-8.2.6",
    "lockSha256": "115f5e1d304bf85109801f02c08ad5ac5ddec955522988ffa4b3eb0051738731",
    "workspacePolicySha256": "d21f03ca2b67ed9892073e0d10e49f09b517cf7fe8e707c73bb059f415884b03",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 468,
      "optionalDependencies": 193,
      "totalDependencies": 903
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-vite-8.2.6",
    "lockSha256": "2095b49ae285ebc8fddd90c55a07702adb465dbb8b46b8426852e921be27a24e",
    "workspacePolicySha256": "ead858ed68ef0aeb4c24ded7cdd278814c1a786add763ce56a32b80de6b97d41",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 500,
      "optionalDependencies": 218,
      "totalDependencies": 936
    }
  },
  {
    "id": "portfolio-standards-0.1.0-vite-8.2.6",
    "lockSha256": "fa188a24a720b6ce8388cae95aab74fbff787ea93d6a9ec7c1701130db192898",
    "workspacePolicySha256": "f0bcbe9a0b67a65ad8b6265ba281401404eb6a5e97c5b6bc812e1826b68f0bb5",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 457,
      "optionalDependencies": 185,
      "totalDependencies": 880
    }
  },
  {
    "id": "site-standards-0.1.0-vite-8.2.6",
    "lockSha256": "afe09861024024f112fd30febae39d147287a5dbec752daafb7dc5babb2f1ddf",
    "workspacePolicySha256": "8c62153f4d7430007c41edfbc44ec62ea4a956005ab7998b89a88cd4d073e5ba",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 457,
      "optionalDependencies": 185,
      "totalDependencies": 880
    }
  },
  {
    "id": "app-standards-0.1.0-vite-8.2.6",
    "lockSha256": "88af557e1624734d78fc7bf7ae747909ba36100e651241e7b009a93164817446",
    "workspacePolicySha256": "3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 457,
      "optionalDependencies": 193,
      "totalDependencies": 892
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-vite-8.2.6",
    "lockSha256": "af537655a55f792b89bc9dbc66494ce0f9f426cdc606ddcd02e25a1b8c62c0e2",
    "workspacePolicySha256": "d21f03ca2b67ed9892073e0d10e49f09b517cf7fe8e707c73bb059f415884b03",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 457,
      "optionalDependencies": 193,
      "totalDependencies": 892
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-vite-8.2.6",
    "lockSha256": "0418cd76e7175c28a022f70df5806cfa57d4b7c13772364f89a48ba7d9136c1f",
    "workspacePolicySha256": "ead858ed68ef0aeb4c24ded7cdd278814c1a786add763ce56a32b80de6b97d41",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 489,
      "optionalDependencies": 218,
      "totalDependencies": 925
    }
  },
  {
    "id": "portfolio-standards-0.3.0-next-16.5.2",
    "lockSha256": "07905716c430bcabb7d282b37103fc3cffbf074948289bd9473f4bbfc9fa706e",
    "workspacePolicySha256": "2b644a249898ef8c4a45c4e7635b5e85082fc88c9f0cd2eba12257929e76665c",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "site-standards-0.3.0-next-16.5.2",
    "lockSha256": "0e1dd754eedc8e8dc9a64bfbf706397e3d8192a6a648f1c071595d88b1f661f1",
    "workspacePolicySha256": "fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "app-standards-0.3.0-next-16.5.2",
    "lockSha256": "d05f6aea1f05dd740374f82ef5e0445e1c39345f2f3aef56f1cae2254eddca29",
    "workspacePolicySha256": "9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-next-16.5.2",
    "lockSha256": "c29e4312ae4c548da162201530e54964b03d05df11aa2f8b2abdac2644caf33b",
    "workspacePolicySha256": "9df0f314d57fda4bd728361d13f216ca8c6c436da8d14ca8722968a730b12be8",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-next-16.5.2",
    "lockSha256": "21a3425dc10bdf31d98fb36e7179f2088e3af1324f7adc8cd5e02a339e9b2035",
    "workspacePolicySha256": "82c0e78039c385ea139e229bb3e0a9d7e21510a0bada79d811e8c6647ca4e8b3",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 498,
      "optionalDependencies": 256,
      "totalDependencies": 991
    }
  },
  {
    "id": "portfolio-standards-0.1.0-next-16.5.2",
    "lockSha256": "87da285805115cd1bab564238492a735a9239a18cb634c0965317eaad201ca43",
    "workspacePolicySha256": "2b644a249898ef8c4a45c4e7635b5e85082fc88c9f0cd2eba12257929e76665c",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "site-standards-0.1.0-next-16.5.2",
    "lockSha256": "cebb7093cd6a26cbbc32881907b9c666c44e4a3db8a6c5424767120b44b3f239",
    "workspacePolicySha256": "fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "app-standards-0.1.0-next-16.5.2",
    "lockSha256": "e141c18f591a082e3aef056e252dcd963179e1ccceb0d14a83e54c266a6b91c4",
    "workspacePolicySha256": "9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-next-16.5.2",
    "lockSha256": "1d390a179e12a0a2a6801d14dd45046452587b7a01592dab987eea5f43deadce",
    "workspacePolicySha256": "9df0f314d57fda4bd728361d13f216ca8c6c436da8d14ca8722968a730b12be8",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-next-16.5.2",
    "lockSha256": "4ce8899842650803d225e88b67eced7e8e19b1c61cc6d5e2a85c3b8a5f31f0fc",
    "workspacePolicySha256": "82c0e78039c385ea139e229bb3e0a9d7e21510a0bada79d811e8c6647ca4e8b3",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 487,
      "optionalDependencies": 256,
      "totalDependencies": 980
    }
  },
  {
    "id": "portfolio-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "ce1ccc1f949ca07340055e9b077948e81c0c2ccbcc39a6ed054d8a7c7c42352a",
    "workspacePolicySha256": "6bb661ff77d7a4f7e6d332b29e74be2b48f936e12a9d2ca1953d3271e726c55b",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "site-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "587695087c76888c8a7f8b0ab37acae54cc2672035cb293305301c580f591885",
    "workspacePolicySha256": "3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "app-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "3874d51be12fe452b7ca88a82f65735f030855a36288949eafcf698d18d93d4d",
    "workspacePolicySha256": "d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "63f64cc56f9328e52e743c190b5f774df826fbf5d73c86ee0af56c6c26895036",
    "workspacePolicySha256": "1c0d7d24fc7965fb52ba611ec8ec77ca588cb2aca2a5e6d6385966f9eb4f6892",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "5c80213ea0c5c0bbee903ff4c947bc9c7726a8620c596130e9a32622929a10e4",
    "workspacePolicySha256": "e0628ec246a0f9d41508c48e2a2e8daccffb7ae486684b5a4fe77f2bfb2176fb",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 498,
      "optionalDependencies": 256,
      "totalDependencies": 991
    }
  },
  {
    "id": "portfolio-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "e3e5d34d8d292cfb8cdd86487dbdced7bc4f62261a32ab518847391e6179e3f7",
    "workspacePolicySha256": "6bb661ff77d7a4f7e6d332b29e74be2b48f936e12a9d2ca1953d3271e726c55b",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "site-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "33fececb1b6ed74c6173c122d89c8701ccbd44c3d23f20ddab6fda1ce8bc5eb8",
    "workspacePolicySha256": "3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "app-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "89aa3163cb9e8ef45501732d56159edee9c29dc1f33d3893d01a2bd8518eb79c",
    "workspacePolicySha256": "d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "44c85be9572560bd5dae8c31039f45505cea4ff530ea7a2137083e7fa0b15530",
    "workspacePolicySha256": "1c0d7d24fc7965fb52ba611ec8ec77ca588cb2aca2a5e6d6385966f9eb4f6892",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.10",
    "lockSha256": "8c35cd247e448312544429fc5ef7e79057caabcdc5c4a29356420e9310e2e1a0",
    "workspacePolicySha256": "e0628ec246a0f9d41508c48e2a2e8daccffb7ae486684b5a4fe77f2bfb2176fb",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 487,
      "optionalDependencies": 256,
      "totalDependencies": 980
    }
  },
  {
    "id": "app-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "178e5b5a3fea2503c4fb4731a40bee717320a2a2a05fe550b2c8521c367c9588",
    "workspacePolicySha256": "631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "app-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "39c9c031f1d47243363f45557134d97fdf277e35c8a1979349d1e01d79c2f0eb",
    "workspacePolicySha256": "631f1a5ccf14369d8afc6ceb98f7d76b200dae85f3be12fbc41a641649a7efad",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "581f00092868692500c76354a0a1518cc89a36733531a4f7c86dc69ede2fdc7c",
    "workspacePolicySha256": "04c55496b4093b66c7afdf8d2e9da3024c80e3f564d1df342f6f1fbc155ab4b1",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 487,
      "optionalDependencies": 256,
      "totalDependencies": 980
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "ab88dcc9559bd6a7f11d1578a921a76e55cf5f2763b06218b94a05614bf6e95f",
    "workspacePolicySha256": "04c55496b4093b66c7afdf8d2e9da3024c80e3f564d1df342f6f1fbc155ab4b1",
    "dependencyCounts": {
      "dependencies": 345,
      "devDependencies": 498,
      "optionalDependencies": 256,
      "totalDependencies": 991
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "d62a3b527f68e78498ebc890a02413ca6d072e40a9ba6f33aa34a04a84253b97",
    "workspacePolicySha256": "666736fa19c06b79ab4f1a9c36757c2380f7fa0a47ff5d7389f102a3f2010a46",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 455,
      "optionalDependencies": 231,
      "totalDependencies": 947
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "dcc61b2e3d915a5d70baf836174885eb0d3d75c11f31913fe6a80cd4bf93ba9b",
    "workspacePolicySha256": "666736fa19c06b79ab4f1a9c36757c2380f7fa0a47ff5d7389f102a3f2010a46",
    "dependencyCounts": {
      "dependencies": 344,
      "devDependencies": 466,
      "optionalDependencies": 231,
      "totalDependencies": 958
    }
  },
  {
    "id": "portfolio-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "2baf81df1da8b38340fe57db65af5fc92cf3d8b7f8d04b90c2794592cc7b370d",
    "workspacePolicySha256": "84f9a6ec2e43d4f8328d757334db912e7ad82adbbb0f41bcfd3ebfb14c4e4997",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "portfolio-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "6489536955e56947e1fbf36d66a1029bf731a54e7054ae36f9e3139819c3065a",
    "workspacePolicySha256": "84f9a6ec2e43d4f8328d757334db912e7ad82adbbb0f41bcfd3ebfb14c4e4997",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "site-standards-0.1.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "b0fbf590dda66959dfd11e0d28949a328b847c1a6dfbb40f1d59f8d19cf8133c",
    "workspacePolicySha256": "f41268e4afce898ce19d86cb5cdbf1179541f37da50748d749c2e42ef7356b20",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 455,
      "optionalDependencies": 223,
      "totalDependencies": 935
    }
  },
  {
    "id": "site-standards-0.3.0-next-16.5.2-parse5-8.1.1-minimatch-11.0.25",
    "lockSha256": "72f1eb7dccd0c6a72405797154a78b3af9d2e5d7f83f9204ea68da07fa120fc0",
    "workspacePolicySha256": "f41268e4afce898ce19d86cb5cdbf1179541f37da50748d749c2e42ef7356b20",
    "dependencyCounts": {
      "dependencies": 340,
      "devDependencies": 466,
      "optionalDependencies": 223,
      "totalDependencies": 946
    }
  },
  {
    "id": "app-standards-0.1.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "d3b8be7e2b4b823dc413bdf4ac5619ce90950a88500e30d933a12fd7c6e91cc3",
    "workspacePolicySha256": "374bc230ef12309e54747efde2c6fb45b0290a251e6ad155f6b139703e4e0d55",
    "dependencyCounts": {
      "dependencies": 342,
      "devDependencies": 456,
      "optionalDependencies": 231,
      "totalDependencies": 946
    }
  },
  {
    "id": "app-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "edb8b063a7e79047af489a1c74bc3fbc2bb8af1f3e341f7da738e5c2ea1e918f",
    "workspacePolicySha256": "374bc230ef12309e54747efde2c6fb45b0290a251e6ad155f6b139703e4e0d55",
    "dependencyCounts": {
      "dependencies": 342,
      "devDependencies": 467,
      "optionalDependencies": 231,
      "totalDependencies": 957
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "90b592746197af5dccef54e35f06987fbe73d86bc59f1cca65e28eca4ac6c1c2",
    "workspacePolicySha256": "6a075316633b6bd8945a7333b6e6474664fa4ea02e501255d1f9b62d6de1e202",
    "dependencyCounts": {
      "dependencies": 343,
      "devDependencies": 488,
      "optionalDependencies": 256,
      "totalDependencies": 979
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "978c4b0a6f8ba48c76f05e511c7c009bfdcd1146d15c52795e709c88962e4e50",
    "workspacePolicySha256": "6a075316633b6bd8945a7333b6e6474664fa4ea02e501255d1f9b62d6de1e202",
    "dependencyCounts": {
      "dependencies": 343,
      "devDependencies": 499,
      "optionalDependencies": 256,
      "totalDependencies": 990
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "92c212e29d6d8f522738d1a9fb13f819668e14f1112ec1ad5c269381067c1465",
    "workspacePolicySha256": "dbbf60519358bfaf8a1ceb335101658c53cf758e70dbb71fe021a3cbb82a49f9",
    "dependencyCounts": {
      "dependencies": 342,
      "devDependencies": 456,
      "optionalDependencies": 231,
      "totalDependencies": 946
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "de86bdf9351b2179ec2bd5e99556c2b35bc77151d04b3382be6b527e3a64f878",
    "workspacePolicySha256": "dbbf60519358bfaf8a1ceb335101658c53cf758e70dbb71fe021a3cbb82a49f9",
    "dependencyCounts": {
      "dependencies": 342,
      "devDependencies": 467,
      "optionalDependencies": 231,
      "totalDependencies": 957
    }
  },
  {
    "id": "portfolio-standards-0.1.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "dbb08379efd1b11241b318a4dcfd30e64f0db0bcf2100bd7560e200c74dcfc1e",
    "workspacePolicySha256": "48b207ee4c3ed4e90c1433090f7a42cf9a5140e2264d02f358604a27ad990126",
    "dependencyCounts": {
      "dependencies": 338,
      "devDependencies": 456,
      "optionalDependencies": 223,
      "totalDependencies": 934
    }
  },
  {
    "id": "portfolio-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "4ff18250cf8dabe04ce2a3c9b79eb2aadea05bb78b0cbb454afeb95f6b99d71c",
    "workspacePolicySha256": "48b207ee4c3ed4e90c1433090f7a42cf9a5140e2264d02f358604a27ad990126",
    "dependencyCounts": {
      "dependencies": 338,
      "devDependencies": 467,
      "optionalDependencies": 223,
      "totalDependencies": 945
    }
  },
  {
    "id": "site-standards-0.1.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "cd9ce5396cdc5e8a8c11866da7f14f9721d0ea78943a3c175b21115c5a4264c2",
    "workspacePolicySha256": "487c22b6dd7da341f2c5c78938e80af06200cd21c747c7863adb2da2729c7bc4",
    "dependencyCounts": {
      "dependencies": 338,
      "devDependencies": 456,
      "optionalDependencies": 223,
      "totalDependencies": 934
    }
  },
  {
    "id": "site-standards-0.3.0-next-16.5.2-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3",
    "lockSha256": "a90efb466180d4832e2e4805372cb392355caa3f6183797a0fe77ca4436e13f1",
    "workspacePolicySha256": "487c22b6dd7da341f2c5c78938e80af06200cd21c747c7863adb2da2729c7bc4",
    "dependencyCounts": {
      "dependencies": 338,
      "devDependencies": 467,
      "optionalDependencies": 223,
      "totalDependencies": 945
    }
  }
];
const severities = ["info", "low", "moderate", "high", "critical"];
const dependencyCounts = ["dependencies", "devDependencies", "optionalDependencies", "totalDependencies"];
const auditArguments = Object.freeze(["audit", "--audit-level", "info", "--json"]);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const parse = bytes => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
function refuse(code = "DEPENDENCY_AUDIT_FAILED") { throw new Error(code); }

function inspectReport(result, graph) {
  if (result.operationalError || result.signal || result.killed || ![0, 1].includes(result.exitCode) || result.stderr.length) refuse();
  const report = parse(result.stdout);
  if (!object(report) || !same(Object.keys(report).sort(), ["advisories", "metadata"]) || !object(report.advisories) || !object(report.metadata)) refuse();
  const metadata = report.metadata;
  if (!same(Object.keys(metadata).sort(), [...dependencyCounts, "vulnerabilities"].sort()) || !dependencyCounts.every(key => integer(metadata[key])) || !object(metadata.vulnerabilities)) refuse();
  if (!same(Object.keys(metadata.vulnerabilities).sort(), [...severities].sort()) || !severities.every(key => integer(metadata.vulnerabilities[key]))) refuse();
  const counts = Object.fromEntries(severities.map(key => [key, 0]));
  const identities = new Set();
  const advisories = Object.entries(report.advisories);
  for (const [key, advisory] of advisories) {
    if (!object(advisory) || !integer(advisory.id) || String(advisory.id) !== key || !severities.includes(advisory.severity) ||
        typeof advisory.github_advisory_id !== "string" || !/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(advisory.github_advisory_id) ||
        identities.has(advisory.github_advisory_id) || typeof advisory.module_name !== "string" || !advisory.module_name ||
        typeof advisory.vulnerable_versions !== "string" || !advisory.vulnerable_versions || !Array.isArray(advisory.findings) || !advisory.findings.length) refuse();
    identities.add(advisory.github_advisory_id);
    counts[advisory.severity]++;
    for (const finding of advisory.findings) {
      if (!object(finding) || !same(Object.keys(finding).sort(), ["bundled", "dev", "optional", "paths", "version"]) ||
          typeof finding.version !== "string" || !finding.version || !Array.isArray(finding.paths) || !finding.paths.length ||
          finding.paths.some(path => typeof path !== "string" || !path) || new Set(finding.paths).size !== finding.paths.length ||
          ["dev", "optional", "bundled"].some(key => typeof finding[key] !== "boolean")) refuse();
    }
  }
  if (!same(counts, metadata.vulnerabilities)) refuse();
  if (result.exitCode !== (advisories.length ? 1 : 0)) refuse();
  if (graph && !same(Object.fromEntries(dependencyCounts.map(key => [key, metadata[key]])), graph.dependencyCounts)) refuse();
  return Object.values(report.advisories);
}

export function isPassingDependencyAudit(disposition) {
  return disposition?.status === "passed" &&
    disposition.thresholdExitCode === 0 && [0, 1].includes(disposition.rawExitCode);
}

function inside(root, path) {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(part);
}

async function readBounded(root, path) {
  const resolved = await realpath(path);
  if (!inside(root, resolved) || (await lstat(path)).isSymbolicLink()) refuse("DEPENDENCY_AUDIT_INPUT_CHANGED");
  const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > 16 * 1024 * 1024) refuse("DEPENDENCY_AUDIT_INPUT_CHANGED");
    const bytes = await handle.readFile();
    const after = await handle.stat();
    const current = await lstat(resolved);
    if (bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || current.ino !== before.ino || current.dev !== before.dev) refuse("DEPENDENCY_AUDIT_INPUT_CHANGED");
    return bytes;
  } finally { await handle.close(); }
}

export async function inspectDependencyAuditInputs(cwd) {
  const root = await realpath(cwd);
  const lock = hash(await readBounded(root, join(root, "pnpm-lock.yaml")));
  const workspace = hash(await readBounded(root, join(root, "pnpm-workspace.yaml")));
  const graph = knownGraphs.find(entry =>
    entry.lockSha256 === lock && entry.workspacePolicySha256 === workspace) ?? null;
  return { graph, fingerprint: hash(JSON.stringify(canonical({ lock, workspace }))) };
}

async function runProcess(input) {
  try {
    const result = await execute(input.executable, input.arguments, {
      ...isolatedProcessOptions, encoding: "buffer", cwd: input.cwd, env: input.environment, timeout: input.timeout, killSignal: "SIGKILL",
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, signal: null, killed: false, operationalError: false };
  } catch (error) {
    return { exitCode: Number.isInteger(error.code) ? error.code : null, stdout: error.stdout ?? Buffer.alloc(0), stderr: error.stderr ?? Buffer.alloc(0),
      signal: error.signal ?? null, killed: error.killed === true, operationalError: !Number.isInteger(error.code) || error.killed === true || Boolean(error.signal) };
  }
}

async function createArtifacts(root) {
  const destination = resolve(root ?? artifactRoot);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  if ((await lstat(destination)).isSymbolicLink()) refuse();
  const directory = await mkdtemp(join(destination, "audit-"));
  const identity = await readPathIdentity(directory);
  const save = async (name, content) => {
    if (!(await pathIdentityMatches(identity))) refuse();
    await writeFile(join(directory, name), content, { flag: "wx", mode: 0o600 });
    if (!(await pathIdentityMatches(identity))) refuse();
  };
  return { save, identifier: relative(destination, directory) };
}

function reportedFindings(advisories) {
  return advisories.flatMap(advisory => advisory.findings.map(({ version }) => {
    const name = advisory.module_name;
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu.test(name) || name.length > 214 ||
        !/^[a-z0-9.+-]{1,256}$/iu.test(version)) refuse();
    return { name, version, severity: advisory.severity, id: advisory.github_advisory_id };
  }));
}

function producingRun() {
  const { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, EGERIA_AUDIT_REVISION: revision = process.env.GITHUB_SHA } = process.env;
  if (/^\d+$/u.test(id) && /^\d+$/u.test(attempt) && /^[0-9a-f]{40}$/u.test(revision)) {
    return { run: id + "/" + attempt, revision };
  }
  return {};
}

async function collectAudit(input, injected, reporting) {
  const defaults = { now: Date.now, inspectInputs: inspectDependencyAuditInputs, runProcess };
  const adapters = Object.keys(injected).length ? injected : defaults;
  if (Object.keys(defaults).some(key => typeof adapters[key] !== "function")) refuse("DEPENDENCY_AUDIT_ADAPTER_INVALID");
  const artifacts = await createArtifacts(input.artifactRoot).catch(error => {
    if (!reporting) throw error;
  });
  const startedAt = adapters.now();
  const evidence = { rawExitCode: null, graph: null, artifactDirectory: artifacts?.identifier, ...(reporting && producingRun()) };
  let stage = "input inspection";
  try {
    const before = await adapters.inspectInputs(input.cwd);
    if (typeof before.fingerprint !== "string" || !before.fingerprint) refuse();
    evidence.graph = before.graph?.id ?? null;
    evidence.fingerprint = before.fingerprint;
    stage = "native audit";
    const result = await adapters.runProcess({ executable: input.executable, arguments: [...auditArguments], cwd: input.cwd,
      environment: input.environment, timeout: input.timeout });
    if (!result || !(result.stdout instanceof Uint8Array) || !(result.stderr instanceof Uint8Array)) refuse();
    evidence.rawExitCode = result.exitCode;
    evidence.signal = result.signal ?? null;
    stage = "artifact writing";
    // Registry errors and free-form advisory text may contain private or untrusted data.
    // Keep original byte digests in CI and raw streams only in strict local evidence.
    if (!reporting) {
      await artifacts.save("stdout", result.stdout);
      await artifacts.save("stderr", result.stderr);
    }
    let artifactFailure = artifacts ? undefined : "artifact creation";
    await artifacts?.save("process.json", JSON.stringify({ executable: input.executable, arguments: auditArguments,
      graph: evidence.graph, fingerprint: before.fingerprint, run: evidence.run, revision: evidence.revision,
      startedAt, completedAt: adapters.now(), exitCode: result.exitCode,
      signal: evidence.signal, killed: result.killed === true, operationalError: result.operationalError === true,
      stdoutSha256: hash(result.stdout), stderrSha256: hash(result.stderr) }, null, 2)).catch(error => {
      if (!reporting) throw error;
      artifactFailure = "artifact writing";
    });
    stage = result.killed ? "process killed or timed out" : "native report validation";
    const advisories = inspectReport(result, before.graph);
    stage = "input recheck";
    if ((await adapters.inspectInputs(input.cwd)).fingerprint !== before.fingerprint) refuse();
    if (reporting) {
      stage = "finding validation";
      const findings = reportedFindings(advisories);
      if (artifactFailure) return { ...evidence, findings, status: "incomplete", reason: artifactFailure, artifacts };
      return { ...evidence, findings, status: findings.length ? "findings" : "no-findings", artifacts };
    }
    if (advisories.some(({ severity }) => !["info", "low"].includes(severity))) refuse();
    const disposition = { status: "passed", rawExitCode: result.exitCode, thresholdExitCode: 0, graph: evidence.graph };
    await artifacts.save("disposition.json", JSON.stringify(disposition, null, 2));
    return { ...disposition, artifactDirectory: artifacts.identifier };
  } catch {
    if (reporting) return { ...evidence, status: "incomplete", reason: stage, artifacts };
    await artifacts.save("failure.json", JSON.stringify({ status: "refused", rawExitCode: evidence.rawExitCode, graph: evidence.graph }, null, 2));
    const error = new Error("DEPENDENCY_AUDIT_FAILED");
    error.auditDisposition = { status: "refused", rawExitCode: evidence.rawExitCode, artifactDirectory: artifacts.identifier };
    throw error;
  }
}

export function runDependencyAudit(input, injected = {}) {
  return collectAudit(input, injected, false);
}

function auditMessage(report) {
  const outcome = report.status === "incomplete" ? "audit incomplete (" + report.reason + ")" :
    report.status === "findings" ? "audit findings" : "audit with no findings";
  const details = (report.findings ?? []).slice(0, 20).map(({ name, version, severity, id }) =>
    name + "@" + version + " " + severity + " " + id);
  if (report.findings?.length > details.length) details.push("see artifact for remaining findings");
  return ["Dependency " + outcome, "exit " + (report.rawExitCode ?? report.signal ?? "unavailable"),
    report.run, report.revision, report.graph ?? "unrecognized graph", report.fingerprint, report.artifactDirectory, ...details].filter(Boolean).join(" | ");
}

// CI reporting never creates a threshold result or authorizes a protected action.
export async function reportDependencyAudit(input, injected = {}) {
  const timeout = input.timeout > 0 ? Math.min(input.timeout, 60_000) : 60_000;
  const { artifacts, ...report } = await collectAudit({ ...input, timeout }, injected, true)
    .catch(() => ({ status: "incomplete", reason: "audit setup", rawExitCode: null }));
  const summary = input.summaryPath ?? process.env.GITHUB_STEP_SUMMARY;
  if (process.env.GITHUB_ACTIONS === "true" && (!summary || !report.run)) {
    report.status = "incomplete";
    report.reason = "missing run or summary";
  }
  async function writeSummary() {
    if (!summary) return;
    try {
      await appendFile(summary, "- " + auditMessage(report) + "\n");
    } catch {
      report.status = "incomplete";
      report.reason = "summary writing";
    }
  }
  await writeSummary();
  try {
    await artifacts?.save("disposition.json", JSON.stringify(report, null, 2));
  } catch {
    report.status = "incomplete";
    report.reason = "artifact writing";
    await writeSummary();
  }
  if (report.status !== "no-findings") console.warn("::warning::" + auditMessage(report));
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await reportDependencyAudit({ executable: "pnpm", cwd: process.argv[2], environment: createIsolatedProcessEnvironment() });
}
