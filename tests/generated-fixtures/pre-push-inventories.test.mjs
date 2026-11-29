import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("../../scripts/hooks/pre-push", import.meta.url));

test("pre-push checks each outgoing commit against its own inventory", t => {
  const repository = mkdtempSync(join(tmpdir(), "egeria-outgoing-test-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));

  const git = (...args) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  const write = (path, contents = "") => {
    const destination = join(repository, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  };
  const commit = message => {
    git("add", ".");
    git("commit", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };

  git("init", "--quiet");
  git("config", "core.hooksPath", "/dev/null");
  git("config", "user.name", "Inventory Test");
  git("config", "user.email", "inventory@example.invalid");
  const owner = "scripts/verify-generated-skeletons.mjs";
  for (const path of ["scripts/verify-app-transition-visuals.mjs",
    "scripts/lib/dependency-audit.mjs", "scripts/lib/isolated-process.mjs"]) write(path);
  write("packages/builder-core/src/generation/recipe-lockfile-versions.ts",
    "export const supportedRecipeLockfileVersions = [];");
  write("fixtures/generated/sample/base.txt");
  write(owner, 'export const generatedFixtureContracts = [{ relativeRoot: "fixtures/generated/sample", expectedFiles: ["base.txt"] }];');
  const base = commit("Valid base");

  write("fixtures/generated/sample/extra.txt");
  const invalid = commit("Add unexpected file");
  write(owner, 'export const generatedFixtureContracts = [{ relativeRoot: "fixtures/generated/sample", expectedFiles: ["base.txt", "extra.txt"] }];');
  const tip = commit("Update inventory contract");

  const zero = "0".repeat(tip.length);
  const push = (local, remote, destination = "refs/heads/sample") => {
    const result = spawnSync("sh", [hook], {
      cwd: repository,
      input: `refs/heads/sample ${local} ${destination} ${remote}\n`,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    return result;
  };

  const range = push(tip, base);
  assert.equal(range.status, 1, range.stderr);
  assert.ok(range.stderr.includes(`fixtures/generated at ${invalid}`), range.stderr);
  assert.match(range.stderr, /unexpected paths: "fixtures\/generated\/sample\/extra\.txt"/);

  assert.equal(push(tip, invalid).status, 0, "the remote commit is excluded");
  assert.equal(push(invalid, base).status, 1, "a single invalid commit is rejected");
  assert.equal(push(tip, zero).status, 1, "a new branch has no remote boundary");
  assert.equal(push(zero, invalid).status, 0, "a branch deletion is ignored");
  assert.equal(push(invalid, zero, "refs/tags/sample").status, 0, "a tag is ignored");

  const noRemoteObject = push(invalid, "f".repeat(tip.length));
  assert.equal(noRemoteObject.status, 1, noRemoteObject.stderr);
  assert.match(noRemoteObject.stderr, /range unavailable.*CI will check/);
});
