import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { isolatedProcessOptions, pathIdentityMatches, readPathIdentity } from "./isolated-process.mjs";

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
    "lockSha256": "2c02c48b63c4647c216fbddbd01b7a40a7224259c473952eaceec7b23ed6ad5d",
    "workspacePolicySha256": "c2b52fc366e3a97afb586ef98d1e41ec11a33ed6567ba3ccf8c0aa1319aa0c28",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "site-standards-0.3.0-vite-8.2.6",
    "lockSha256": "193a285f5ddd3166987e3e2be65c7739f377dcebb54e3e8d64ec27cd5dc14049",
    "workspacePolicySha256": "bac74491bce6ef38d5d98ff94e19825172e754e7c2426baea09a58cb1dda9acc",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 463,
      "optionalDependencies": 180,
      "totalDependencies": 886
    }
  },
  {
    "id": "app-standards-0.3.0-vite-8.2.6",
    "lockSha256": "a5cf5a0ccbd995c2cf921790692b16a382c368cb9ac5634080e0888bb3fd45b7",
    "workspacePolicySha256": "7469d770a427095034ce20ec075410a96c9e475efc0c2656fed68d4b4e4e673c",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "portfolio-email-standards-0.3.0-vite-8.2.6",
    "lockSha256": "2460eb1f13bcc58954ba14db7c69b7b2a1697d94ef84f2574951cad0a48ed8ec",
    "workspacePolicySha256": "caa1c36108aac22046bc7c93dbb681d9895190dc9446fae7a9f58925d2180945",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 463,
      "optionalDependencies": 188,
      "totalDependencies": 898
    }
  },
  {
    "id": "app-persistence-standards-0.3.0-vite-8.2.6",
    "lockSha256": "8cbf3ca2921a8080453b6e864ba943565dc6e850bdc84d2fc754f46c30faf6af",
    "workspacePolicySha256": "546004027ac0c39e2fb5194944a66a5b9302cb7bc54e6761924a1691eb76fc52",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 495,
      "optionalDependencies": 213,
      "totalDependencies": 931
    }
  },
  {
    "id": "portfolio-standards-0.1.0-vite-8.2.6",
    "lockSha256": "7d6a6c22a67affeeeee7fcffdf63cb2e6e34724969e2a29e4afeac3dcf5a14a6",
    "workspacePolicySha256": "c2b52fc366e3a97afb586ef98d1e41ec11a33ed6567ba3ccf8c0aa1319aa0c28",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "site-standards-0.1.0-vite-8.2.6",
    "lockSha256": "cb616766c0a8fc9bc187005ddebc7f252bcadd3aa5d1b60a62697b005afccf4b",
    "workspacePolicySha256": "bac74491bce6ef38d5d98ff94e19825172e754e7c2426baea09a58cb1dda9acc",
    "dependencyCounts": {
      "dependencies": 321,
      "devDependencies": 452,
      "optionalDependencies": 180,
      "totalDependencies": 875
    }
  },
  {
    "id": "app-standards-0.1.0-vite-8.2.6",
    "lockSha256": "25f3ccb85d14ae4696dd553d490adea1015b15d608b16cfd63e0288027b8eaae",
    "workspacePolicySha256": "7469d770a427095034ce20ec075410a96c9e475efc0c2656fed68d4b4e4e673c",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "portfolio-email-standards-0.1.0-vite-8.2.6",
    "lockSha256": "5f050c5e2ec30667d3a0acb8df96280597376c27b2c8e348fbfd8da8eee5801c",
    "workspacePolicySha256": "caa1c36108aac22046bc7c93dbb681d9895190dc9446fae7a9f58925d2180945",
    "dependencyCounts": {
      "dependencies": 325,
      "devDependencies": 452,
      "optionalDependencies": 188,
      "totalDependencies": 887
    }
  },
  {
    "id": "app-persistence-standards-0.1.0-vite-8.2.6",
    "lockSha256": "11c379d5619af251b0bc84dcf0d54c16dde64a99ec58d924e6a2cc917300cee4",
    "workspacePolicySha256": "546004027ac0c39e2fb5194944a66a5b9302cb7bc54e6761924a1691eb76fc52",
    "dependencyCounts": {
      "dependencies": 326,
      "devDependencies": 484,
      "optionalDependencies": 213,
      "totalDependencies": 920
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
  if (counts.moderate + counts.high + counts.critical > 0) refuse();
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
      ...isolatedProcessOptions, encoding: "buffer", cwd: input.cwd, env: input.environment, timeout: input.timeout,
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, signal: null, killed: false, operationalError: false };
  } catch (error) {
    return { exitCode: Number.isInteger(error.code) ? error.code : null, stdout: error.stdout ?? Buffer.alloc(0), stderr: error.stderr ?? Buffer.alloc(0),
      signal: error.signal ?? null, killed: error.killed === true, operationalError: !Number.isInteger(error.code) || error.killed === true || Boolean(error.signal) };
  }
}

// This helper is internal verification machinery. Certification entry points do not call it.
export async function runDependencyAudit(input, injected = {}) {
  const defaults = { now: Date.now, inspectInputs: inspectDependencyAuditInputs, runProcess };
  if (Object.keys(injected).length && Object.keys(defaults).some(key => typeof injected[key] !== "function")) refuse("DEPENDENCY_AUDIT_ADAPTER_INVALID");
  const adapters = Object.keys(injected).length ? injected : defaults;
  const destination = resolve(input.artifactRoot ?? artifactRoot);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  if ((await lstat(destination)).isSymbolicLink()) refuse();
  const directory = await mkdtemp(join(destination, "audit-"));
  const artifactIdentifier = relative(destination, directory);
  const identity = await readPathIdentity(directory);
  const save = async (name, content) => {
    if (!(await pathIdentityMatches(identity))) refuse();
    await writeFile(join(directory, name), content, { flag: "wx", mode: 0o600 });
    if (!(await pathIdentityMatches(identity))) refuse();
  };
  const startedAt = adapters.now();
  let result;
  let graph;
  try {
    const before = await adapters.inspectInputs(input.cwd);
    graph = before.graph;
    result = await adapters.runProcess({ executable: input.executable, arguments: [...auditArguments], cwd: input.cwd, environment: input.environment, timeout: input.timeout });
    if (!result || !(result.stdout instanceof Uint8Array) || !(result.stderr instanceof Uint8Array)) refuse();
    await save("stdout", result.stdout);
    await save("stderr", result.stderr);
    await save("process.json", JSON.stringify({ executable: input.executable, arguments: auditArguments, graph: graph?.id ?? null, startedAt,
      completedAt: adapters.now(), exitCode: result.exitCode, signal: result.signal ?? null, killed: result.killed === true, operationalError: result.operationalError === true,
      stdoutSha256: hash(result.stdout), stderrSha256: hash(result.stderr) }, null, 2));
    inspectReport(result, graph);
    const after = await adapters.inspectInputs(input.cwd);
    if (after.fingerprint !== before.fingerprint) refuse();
    const disposition = { status: "passed", rawExitCode: result.exitCode, thresholdExitCode: 0, graph: graph?.id ?? null };
    await save("disposition.json", JSON.stringify(disposition, null, 2));
    return { ...disposition, artifactDirectory: artifactIdentifier };
  } catch {
    await save("failure.json", JSON.stringify({ status: "refused", rawExitCode: result?.exitCode ?? null, graph: graph?.id ?? null }, null, 2));
    const error = new Error("DEPENDENCY_AUDIT_FAILED");
    error.auditDisposition = { status: "refused", rawExitCode: result?.exitCode ?? null, artifactDirectory: artifactIdentifier };
    throw error;
  }
}
