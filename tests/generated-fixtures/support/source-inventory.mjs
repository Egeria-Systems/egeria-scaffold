import { execFileSync } from "node:child_process";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export function readInventoryGit(repositoryRoot, arguments_) {
  return execFileSync("git", [
    "--no-replace-objects", "--no-lazy-fetch", "-c", "safe.directory=" + repositoryRoot,
    ...arguments_,
  ], { cwd: repositoryRoot, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function escapedPaths(paths) {
  return [...paths].sort().map(path => JSON.stringify(path).replace(
    /[\u007f-\uffff]/g, character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  )).join(", ");
}

export function inventoryDifference(repositoryRoot, pathspecs, expectedPaths, revision) {
  const gitArguments = revision === undefined
    ? ["ls-files", "--stage", "-z"]
    : ["ls-tree", "-rz", "--full-tree", revision];
  const regularEntry = revision === undefined
    ? /^100(?:644|755) (?:[0-9a-f]{40}|[0-9a-f]{64}) 0$/
    : /^100(?:644|755) blob (?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const records = readInventoryGit(repositoryRoot, [...gitArguments, "--", ...pathspecs])
    .toString("latin1").split("\0");
  if (records.pop() !== "") throw new Error("Incomplete Git inventory");

  const tracked = new Set();
  const invalid = new Set();
  for (const record of records) {
    const separator = record.indexOf("\t");
    if (separator === -1) throw new Error("Malformed Git inventory");
    const bytes = Buffer.from(record.slice(separator + 1), "latin1");
    const path = bytes.toString("utf8");
    if (!Buffer.from(path).equals(bytes)) {
      invalid.add("non-UTF-8 path (hex) " + bytes.toString("hex"));
      continue;
    }
    if (!regularEntry.test(record.slice(0, separator))) invalid.add(path);
    tracked.add(path);
  }

  const expected = new Set(expectedPaths);
  const missing = [...expected].filter(path => !tracked.has(path));
  const unexpected = [...tracked].filter(path => !expected.has(path));
  return [
    invalid.size > 0 && "invalid entries (expected regular files): " + escapedPaths(invalid),
    missing.length > 0 && "missing paths: " + escapedPaths(missing),
    unexpected.length > 0 && "unexpected paths: " + escapedPaths(unexpected),
  ].filter(Boolean).join("\n");
}

export function fixtureInventoryPaths(contracts) {
  return contracts.flatMap(({ relativeRoot, expectedFiles }) =>
    expectedFiles.map(file => relativeRoot + "/" + file));
}

export function recipeLockfileInventoryPaths(repositoryRoot, { supportedRecipeLockfileVersions, createRecipeLockfileUrl }) {
  const paths = supportedRecipeLockfileVersions.map(version =>
    relative(repositoryRoot, fileURLToPath(createRecipeLockfileUrl(version))).split(sep).join("/"));
  if (new Set(supportedRecipeLockfileVersions).size !== supportedRecipeLockfileVersions.length ||
      new Set(paths).size !== paths.length) {
    throw new Error("Recipe lockfile versions and paths must be unique");
  }
  return paths;
}
