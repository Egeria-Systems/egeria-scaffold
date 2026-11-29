import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  fixtureInventoryPaths,
  inventoryDifference,
  readInventoryGit,
  recipeLockfileInventoryPaths,
} from "../../tests/generated-fixtures/support/source-inventory.mjs";

const mismatchExit = 3;
const fixtureOwner = "scripts/verify-generated-skeletons.mjs";
const lockfileOwner = "packages/builder-core/src/generation/recipe-lockfile-versions.ts";
const inventories = [
  {
    namespace: "fixtures/generated",
    sources: [fixtureOwner, "scripts/verify-app-transition-visuals.mjs",
      "scripts/lib/dependency-audit.mjs", "scripts/lib/isolated-process.mjs"],
    paths: async snapshot => fixtureInventoryPaths(
      (await import(pathToFileURL(join(snapshot, fixtureOwner)))).generatedFixtureContracts,
    ),
  },
  {
    namespace: "packages/builder-core/lockfiles",
    sources: [lockfileOwner],
    paths: async snapshot => recipeLockfileInventoryPaths(snapshot,
      await import(pathToFileURL(join(snapshot, lockfileOwner)))),
  },
];

function outgoingBranchCommits(repositoryRoot) {
  const revisions = new Set();
  for (const line of readFileSync(0, "utf8").trim().split("\n")) {
    if (line === "") continue;
    const [, revision, remoteRef, remoteRevision] = line.split(" ");
    if (!remoteRef?.startsWith("refs/heads/") || /^0+$/.test(revision)) continue;
    const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!objectId.test(revision) || !objectId.test(remoteRevision)) throw new Error("Invalid pre-push revision");

    const range = /^0+$/.test(remoteRevision) ? revision : remoteRevision + ".." + revision;
    try {
      const commits = readInventoryGit(repositoryRoot, ["rev-list", range, "--"]).toString("utf8").trim();
      for (const commit of commits.split("\n")) {
        if (commit !== "") revisions.add(commit);
      }
    } catch {
      console.error("pre-push: outgoing range unavailable at " + revision + ". CI will check.");
      revisions.add(revision);
    }
  }
  return revisions;
}

function removeScratch(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    console.error("pre-push: could not remove temporary inventory sources at " + path);
  }
}

async function checkOutgoingInventories(scratch) {
  const repositoryRoot = realpathSync(process.cwd());
  const revisions = outgoingBranchCommits(repositoryRoot);
  for (const { namespace, sources, paths } of inventories) {
    for (const revision of revisions) {
      const snapshot = mkdtempSync(join(scratch, "source-"));
      let difference;
      try {
        const invalidSources = inventoryDifference(repositoryRoot, sources, sources, revision);
        if (invalidSources) throw new Error("Inventory sources unavailable");
        for (const path of sources) {
          const destination = join(snapshot, path);
          mkdirSync(dirname(destination), { recursive: true });
          writeFileSync(destination, readInventoryGit(repositoryRoot, ["cat-file", "blob", revision + ":" + path]));
        }
        difference = inventoryDifference(repositoryRoot, [namespace], await paths(snapshot), revision);
      } catch {
        console.error("pre-push: " + namespace + " unavailable at " + revision + ". CI will check.");
        continue;
      } finally {
        removeScratch(snapshot);
      }
      if (difference) {
        console.error("pre-push: " + namespace + " at " + revision + "\n" + difference);
        return mismatchExit;
      }
    }
  }
  return 0;
}

process.exitCode = await checkOutgoingInventories(process.argv[2]);
