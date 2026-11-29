import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  fixtureInventoryPaths,
  inventoryDifference,
  readInventoryGit,
  recipeLockfileInventoryPaths,
} from "../../tests/generated-fixtures/support/source-inventory.mjs";

const mismatchExit = 3;
const deadlineMilliseconds = 179_000;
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

function outgoingBranchCommits() {
  const revisions = new Set();
  for (const line of readFileSync(0, "utf8").trim().split("\n")) {
    if (line === "") continue;
    const [, revision, remoteRef] = line.split(" ");
    if (!remoteRef?.startsWith("refs/heads/") || /^0+$/.test(revision)) continue;
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error("Invalid pre-push revision");
    revisions.add(revision);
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
  const revisions = outgoingBranchCommits();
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

async function supervise() {
  const deadlineAt = performance.now() + deadlineMilliseconds;
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "egeria-pre-push-")));
  try {
    const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), scratch], {
      detached: true,
      stdio: "inherit",
    });
    const killWorker = () => {
      if (worker.pid === undefined) return;
      try {
        process.kill(-worker.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    };
    let deadline;
    let interrupted;
    let timedOut = false;
    const interrupt = signal => {
      interrupted = signal;
      killWorker();
    };
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    try {
      const status = await new Promise(resolve => {
        worker.once("exit", resolve);
        worker.once("error", () => resolve(undefined));
        deadline = setTimeout(() => {
          timedOut = true;
          killWorker();
          resolve(undefined);
        }, Math.max(0, deadlineAt - performance.now()));
      });
      if (status === mismatchExit) return mismatchExit;
      if (interrupted) return interrupted === "SIGINT" ? 130 : 143;
      if (timedOut) {
        console.error("pre-push: source inventory time limit reached. CI will check.");
      } else if (status !== 0) {
        console.error("pre-push: source inventory checks unavailable. CI will check.");
      }
      return 0;
    } finally {
      clearTimeout(deadline);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
    }
  } finally {
    removeScratch(scratch);
  }
}

if (process.argv[2] !== undefined) {
  process.exitCode = await checkOutgoingInventories(process.argv[2]);
} else if (process.platform === "win32") {
  console.error("pre-push: source inventory checks unavailable on this platform. CI will check.");
} else {
  try {
    process.exitCode = await supervise();
  } catch {
    console.error("pre-push: source inventory checks unavailable. CI will check.");
  }
}
