import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { generatedFixtureContracts } from "../../scripts/verify-generated-skeletons.mjs";
import * as recipeLockfiles from "../../packages/builder-core/dist/generation/recipe-lockfiles.js";
import {
  fixtureInventoryPaths,
  inventoryDifference,
  recipeLockfileInventoryPaths,
} from "./support/source-inventory.mjs";

const repositoryRoot = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));

function assertTrackedInventory(repositoryRoot, namespace, expectedPaths) {
  const difference = inventoryDifference(repositoryRoot, [namespace], expectedPaths);
  assert.ok(!difference, difference);
}

test("tracked generated fixture files match their contracts", () => {
  assertTrackedInventory(repositoryRoot, "fixtures/generated", fixtureInventoryPaths(generatedFixtureContracts));
});

test("tracked recipe lockfiles match supported selections", () => {
  assertTrackedInventory(repositoryRoot, "packages/builder-core/lockfiles",
    recipeLockfileInventoryPaths(repositoryRoot, recipeLockfiles));
});
