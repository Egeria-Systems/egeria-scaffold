import assert from "node:assert/strict";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import { localizedFixtureGit, localizedNavigationPaths, priorPresentationPaths, readArchivedGeneratedFixture, withPriorLocalizedNavigation } from "../../../tests/helpers/installed-fixture-ancestor.mjs";
import { createFileSystemCapabilityAdditionWriter } from "../dist/lifecycle/capability-addition-writer.js";
import { assertInstalledConsent, assertPriorContactApproval, readConsentView, withRetainedConsentView } from "./helpers/analytics-consent-view.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const core = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const persistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...core.ordinaryGenerationVerificationChecks,
  "post-change-inference",
];
const root = "/generated/project";
const settings = Object.freeze({ mode: "popup" });
const analyticsSettings = Object.freeze({
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
});
const git = Object.freeze({
  ok: true,
  identity: Object.freeze({
    root,
    revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/transactional-change",
    gitDirectory: "/generated/common/.git/worktrees/transactional-change",
    commonDirectory: "/generated/common/.git",
  }),
});

async function loadTextEntries(directory) {
  const entries = new Map();

  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolutePath = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile()) {
        const path = relative(directory, absolutePath).split(sep).join("/");
        entries.set(path, await readFile(absolutePath, "utf8"));
      }
    }
  }

  await visit(directory);
  return entries;
}

async function fixtureEntries(profile = "portfolio") {
  return environmentContactEntries(profile.startsWith("site") ? "site" : profile.startsWith("app") ? "app" : "portfolio", { multilingual: profile.includes("multilingual") });
}

function createRepository(entries, failBatch, afterWrite) {
  const files = new Map(entries);
  const writes = [];

  return {
    files,
    writes,
    reader: {
      async readText(path) {
        const content = files.get(path);
        return content === undefined
          ? { kind: "missing" }
          : { kind: "file", content };
      },
    },
    writer: {
      async write(changes) {
        const batch = writes.length + 1;
        if (batch === failBatch) {
          return { ok: false, sourceChanged: false };
        }

        let sourceChanged = false;
        for (const change of changes) {
          const current = files.get(change.path);
          if (
            (change.expected.kind === "missing" && current !== undefined) ||
            (change.expected.kind === "file" &&
              current !== decoder.decode(change.expected.content))
          ) {
            return { ok: false, sourceChanged };
          }
          files.set(change.path, decoder.decode(change.content));
          sourceChanged = true;
        }
        writes.push(changes.map(({ path }) => path));
        await afterWrite?.({ batch, changes, files });
        return { ok: true };
      },
    },
  };
}

async function approvedPlan(
  reader,
  capability = "booking-calendly",
  selectedSettings,
) {
  const resolvedSettings = selectedSettings ??
    (capability === "booking-calendly"
      ? settings
      : capability === "analytics"
        ? analyticsSettings
        : undefined);
  const result = await core.planCapabilityAddition({
    reader,
    git,
    capability,
    ...(resolvedSettings === undefined ? {} : { settings: resolvedSettings }),
  });
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.value;
}

function successfulVerifier(calls) {
  return {
    prepareLockfile() {
      throw new Error("addition must not prepare a lockfile");
    },
    verifyInIsolatedCopy(receivedRoot) {
      calls.push(receivedRoot);
      return Promise.resolve({
        ok: true,
        value: { checks: core.ordinaryGenerationVerificationChecks },
      });
    },
  };
}

async function runApply(repository, overrides = {}) {
  const capability = overrides.capability ?? "booking-calendly";
  const selectedSettings = Object.hasOwn(overrides, "settings")
    ? overrides.settings
    : capability === "booking-calendly"
      ? settings
      : capability === "analytics"
        ? analyticsSettings
        : undefined;
  const plan = await approvedPlan(
    repository.reader,
    capability,
    selectedSettings,
  );
  const expectedInspections = [];
  const verifierCalls = [];
  const result = await core.applyCapabilityAddition({
    root,
    capability,
    ...(selectedSettings === undefined ? {} : { settings: selectedSettings }),
    approvedPlanFingerprint:
      overrides.approvedPlanFingerprint ?? plan.planFingerprint,
    reader: overrides.reader ?? repository.reader,
    writer: repository.writer,
    verifier:
      overrides.verifier ?? successfulVerifier(verifierCalls),
    inspectWorktree: overrides.inspectWorktree ?? (() => Promise.resolve(git)),
    inspectCreateTargets: overrides.inspectCreateTargets ??
      (() => Promise.resolve({ ok: true })),
    inspectExpectedChanges:
      overrides.inspectExpectedChanges ??
      ((input) => {
        expectedInspections.push(input);
        return Promise.resolve({ ok: true });
      }),
    now: overrides.now ?? (() => "2026-08-21T15:00:00.000Z"),
  });
  return { expectedInspections, plan, result, verifierCalls };
}

test("capability addition applies, verifies, re-infers, and persists migration then state", async () => {
  for (const profile of ["portfolio", "site"]) {
    const repository = createRepository(await fixtureEntries(profile));
    const initialState = repository.files.get(".egeria/state.json");
    const { expectedInspections, plan, result, verifierCalls } =
      await runApply(repository);

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value, {
      status: "verified-final-diff-approval-required",
      baseRevision: git.identity.revision,
      capability: { identifier: "booking-calendly", version: "0.2.0" },
      migration: "add-booking-calendly-0-2-0",
      changedPaths: [
        ...plan.actions.map(({ path }) => path),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort(),
      verificationChecks: core.capabilityAdditionVerificationChecks,
    });
    assert.deepEqual(verifierCalls, [root]);
    assert.equal(repository.writes.length, 3);
    assert.deepEqual(repository.writes[0], plan.actions.map(({ path }) => path));
    assert.deepEqual(repository.writes[1], [".egeria/migrations.jsonl"]);
    assert.deepEqual(repository.writes[2], [".egeria/state.json"]);
    assert.notEqual(repository.files.get(".egeria/state.json"), initialState);

    const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
    const migrations = core.parseMigrationLog(
      repository.files.get(".egeria/migrations.jsonl"),
    );
    assert.equal(state.ok, true, JSON.stringify(state.issues));
    assert.equal(migrations.ok, true, JSON.stringify(migrations.issues));
    assert.deepEqual(state.value.appliedMigrations, [
      "add-booking-calendly-0-2-0",
    ]);
    assert.deepEqual(state.value.lastSuccessfulVerification, {
      kind: "capability-addition",
      checks: persistedVerificationChecks,
    });
    assert.equal(migrations.value.length, 1);
    assert.equal(migrations.value[0].identifier, "add-booking-calendly-0-2-0");
    assert.deepEqual(
      migrations.value[0].verificationChecks,
      persistedVerificationChecks,
    );
    assert.deepEqual(expectedInspections, [
      {
        root,
        identity: git.identity,
        expectedPaths: result.value.changedPaths,
      },
    ]);
    assert.doesNotMatch(JSON.stringify(result), /private|calendly\.com|refs\/heads/u);
  }
});

test("Calendly addition accepts the planned multilingual booking-composition replacement", async () => {
  const repository = createRepository(await fixtureEntries("portfolio"));
  const multilingual = await runApply(repository, {
    capability: "multilingual",
    settings: undefined,
  });
  assert.equal(multilingual.result.ok, true, JSON.stringify(multilingual.result));

  const calendly = await runApply(repository);
  assert.equal(calendly.result.ok, true, JSON.stringify(calendly.result));
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
  const migrations = core.parseMigrationLog(
    repository.files.get(".egeria/migrations.jsonl"),
  );
  assert.equal(state.ok, true, JSON.stringify(state.issues));
  assert.equal(migrations.ok, true, JSON.stringify(migrations.issues));
  assert.deepEqual(state.value.appliedMigrations, [
    "add-multilingual-0-1-1",
    "add-booking-calendly-0-2-0",
  ]);
  assert.deepEqual(
    migrations.value.map(({ identifier }) => identifier),
    state.value.appliedMigrations,
  );
  assert.deepEqual(
    state.value.installedCapabilities
      .filter(({ identifier }) =>
        ["booking-calendly", "multilingual"].includes(identifier),
      )
      .map(({ identifier }) => identifier)
      .sort(),
    ["booking-calendly", "multilingual"],
  );
});

test("multilingual addition applies the locale overlay and persists fresh discovery", async () => {
  for (const profile of ["portfolio", "site"]) {
    const repository = createRepository(await fixtureEntries(profile));
    const initialState = repository.files.get(".egeria/state.json");
    const initialMigrations = repository.files.get(".egeria/migrations.jsonl");
    const { plan, result, verifierCalls } = await runApply(repository, {
      capability: "multilingual",
      settings: undefined,
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.value.capability, {
      identifier: "multilingual",
      version: "0.1.1",
    });
    assert.equal(result.value.migration, "add-multilingual-0-1-1");
    assert.deepEqual(verifierCalls, [root]);
    assert.equal(repository.writes.length, 3);
    assert.deepEqual(repository.writes[0], plan.actions.map(({ path }) => path));
    assert.deepEqual(repository.writes[1], [".egeria/migrations.jsonl"]);
    assert.deepEqual(repository.writes[2], [".egeria/state.json"]);
    assert.notEqual(repository.files.get(".egeria/state.json"), initialState);
    assert.notEqual(
      repository.files.get(".egeria/migrations.jsonl"),
      initialMigrations,
    );
    assert.equal(
      repository.files.has("apps/web/content/fr-CA/localized-content.yaml"),
      true,
    );
    const project = core.parseProjectYaml(
      repository.files.get(".egeria/project.yaml"),
    );
    const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
    assert.equal(project.ok, true);
    assert.equal(state.ok, true);
    assert.equal(project.value.selectedCapabilities.includes("multilingual"), true);
    assert.equal(
      state.value.installedCapabilities.some(
        ({ identifier }) => identifier === "multilingual",
      ),
      true,
    );
    assert.equal(
      state.value.appliedMigrations.at(-1),
      "add-multilingual-0-1-1",
    );
    assert.deepEqual(
      result.value.changedPaths,
      [
        ...plan.actions.map(({ path }) => path),
        ".egeria/migrations.jsonl",
        ".egeria/state.json",
      ].sort(),
    );
  }
});

test("multilingual addition refuses installed, stale-plan, and drifted repositories without persistence", async () => {
  const installedRepository = createRepository(await fixtureEntries());
  const installed = await runApply(installedRepository, {
    capability: "multilingual",
    settings: undefined,
  });
  assert.equal(installed.result.ok, true, JSON.stringify(installed.result));
  const installedBefore = JSON.stringify([...installedRepository.files]);
  const installedWrites = installedRepository.writes.length;
  const installedVerifierCalls = [];
  const repeated = await core.applyCapabilityAddition({
    root,
    capability: "multilingual",
    approvedPlanFingerprint: installed.plan.planFingerprint,
    reader: installedRepository.reader,
    writer: installedRepository.writer,
    verifier: successfulVerifier(installedVerifierCalls),
    inspectWorktree: () => Promise.resolve(git),
    inspectCreateTargets: () => Promise.resolve({ ok: true }),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
  });
  assert.deepEqual(repeated, {
    ok: false,
    code: "CAPABILITY_ALREADY_INSTALLED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.equal(installedRepository.writes.length, installedWrites);
  assert.deepEqual(installedVerifierCalls, []);
  assert.equal(JSON.stringify([...installedRepository.files]), installedBefore);

  const staleRepository = createRepository(await fixtureEntries());
  const staleBefore = JSON.stringify([...staleRepository.files]);
  const stale = await runApply(staleRepository, {
    capability: "multilingual",
    settings: undefined,
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
  });
  assert.deepEqual(stale.result, {
    ok: false,
    code: "CAPABILITY_PLAN_APPROVAL_INVALID",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(staleRepository.writes, []);
  assert.equal(JSON.stringify([...staleRepository.files]), staleBefore);

  const driftedEntries = await fixtureEntries();
  driftedEntries.set("apps/web/next.config.ts", "private managed drift\n");
  const driftedRepository = createRepository(driftedEntries);
  const driftedBefore = JSON.stringify([...driftedRepository.files]);
  const drifted = await core.applyCapabilityAddition({
    root,
    capability: "multilingual",
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
    reader: driftedRepository.reader,
    writer: driftedRepository.writer,
    verifier: successfulVerifier([]),
    inspectWorktree: () => Promise.resolve(git),
    inspectCreateTargets: () => Promise.resolve({ ok: true }),
    inspectExpectedChanges: () => Promise.resolve({ ok: true }),
  });
  assert.deepEqual(drifted, {
    ok: false,
    code: "PROJECT_DRIFT_DETECTED",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(driftedRepository.writes, []);
  assert.equal(JSON.stringify([...driftedRepository.files]), driftedBefore);
});

test("multilingual addition retains inspectable transform and verification failure prefixes", async () => {
  const partialRepository = createRepository(await fixtureEntries());
  const partialBefore = new Map(partialRepository.files);
  partialRepository.writer.write = async (changes) => {
    const first = changes[0];
    partialRepository.files.set(first.path, decoder.decode(first.content));
    return { ok: false, sourceChanged: true };
  };
  const partial = await runApply(partialRepository, {
    capability: "multilingual",
    settings: undefined,
  });
  assert.deepEqual(partial.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  });
  assert.notEqual(
    partialRepository.files.get(partial.plan.actions[0].path),
    partialBefore.get(partial.plan.actions[0].path),
  );
  assert.equal(
    partialRepository.files.get(".egeria/state.json"),
    partialBefore.get(".egeria/state.json"),
  );
  assert.equal(
    partialRepository.files.get(".egeria/migrations.jsonl"),
    partialBefore.get(".egeria/migrations.jsonl"),
  );

  const verificationRepository = createRepository(await fixtureEntries());
  const verificationState = verificationRepository.files.get(
    ".egeria/state.json",
  );
  const verificationMigrations = verificationRepository.files.get(
    ".egeria/migrations.jsonl",
  );
  const verification = await runApply(verificationRepository, {
    capability: "multilingual",
    settings: undefined,
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({ ok: false, issues: [] });
      },
    },
  });
  assert.deepEqual(verification.result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  });
  assert.equal(verificationRepository.writes.length, 1);
  assert.equal(
    verificationRepository.files.get(".egeria/state.json"),
    verificationState,
  );
  assert.equal(
    verificationRepository.files.get(".egeria/migrations.jsonl"),
    verificationMigrations,
  );
});

test("multilingual addition refuses changed final bytes after persistence", async () => {
  const repository = createRepository(await fixtureEntries());
  const result = await runApply(repository, {
    capability: "multilingual",
    settings: undefined,
    inspectExpectedChanges: () => {
      repository.files.set(
        "apps/web/src/i18n/locale.ts",
        "concurrent final edit\n",
      );
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(result.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
  assert.equal(repository.writes.length, 3);
});

test("analytics addition composes with multilingual and persists only public settings", async () => {
  const repository = createRepository(await fixtureEntries("site-multilingual"));
  const { plan, result, verifierCalls } = await runApply(repository, {
    capability: "analytics",
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value.capability, {
    identifier: "analytics",
    version: "0.2.0",
  });
  assert.equal(result.value.migration, "add-analytics-0-2-0");
  assert.deepEqual(verifierCalls, [root]);
  assert.deepEqual(
    result.value.changedPaths,
    [
      ...plan.actions.map(({ path }) => path),
      ".egeria/migrations.jsonl",
      ".egeria/state.json",
    ].sort(),
  );

  const project = core.parseProjectYaml(
    repository.files.get(".egeria/project.yaml"),
  );
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"));
  assert.equal(project.ok, true);
  assert.equal(state.ok, true);
  assert.deepEqual(project.value.capabilitySettings.analytics, analyticsSettings);
  assert.equal(project.value.selectedCapabilities.includes("multilingual"), true);
  assert.equal(project.value.selectedCapabilities.includes("analytics"), true);
  assert.equal(
    state.value.installedCapabilities.some(
      ({ identifier }) => identifier === "analytics",
    ),
    true,
  );
  assert.equal(state.value.appliedMigrations.at(-1), "add-analytics-0-2-0");
  assert.match(
    repository.files.get("apps/web/app/layout.tsx"),
    /AnalyticsConsent/u,
  );
});

test("analytics addition binds transformation to the approved settings snapshot", async () => {
  const repository = createRepository(await fixtureEntries("site-multilingual"));
  const mutableSettings = structuredClone(analyticsSettings);
  let projectReads = 0;
  const reader = {
    async readText(path) {
      if (path === ".egeria/project.yaml" && ++projectReads === 2) {
        delete mutableSettings.providers.microsoftClarity;
      }
      return repository.reader.readText(path);
    },
  };
  const { result } = await runApply(repository, {
    capability: "analytics",
    settings: mutableSettings,
    reader,
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(projectReads >= 2, true);
  const project = core.parseProjectYaml(
    repository.files.get(".egeria/project.yaml"),
  );
  assert.equal(project.ok, true);
  assert.deepEqual(
    project.value.capabilitySettings.analytics,
    analyticsSettings,
  );
});

test("capability addition refuses an unapproved plan before writes or verification", async () => {
  const repository = createRepository(await fixtureEntries());
  const before = JSON.stringify([...repository.files]);
  const { result, verifierCalls } = await runApply(repository, {
    approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
  });

  assert.deepEqual(result, {
    ok: false,
    code: "CAPABILITY_PLAN_APPROVAL_INVALID",
    phase: "precondition",
    recovery: "not-required",
  });
  assert.deepEqual(repository.writes, []);
  assert.deepEqual(verifierCalls, []);
  assert.equal(JSON.stringify([...repository.files]), before);
});

test("capability addition leaves apply-time control read rejections for caller containment", async () => {
  const repository = createRepository(await fixtureEntries());
  const readFailure = new Error("private control read failure");
  let planningProjectReads = 0;
  await approvedPlan({
    async readText(path) {
      if (path === ".egeria/project.yaml") planningProjectReads += 1;
      return repository.reader.readText(path);
    },
  });
  let projectReads = 0;

  await assert.rejects(
    runApply(repository, {
      reader: {
        ...repository.reader,
        readText(path) {
          if (
            path === ".egeria/project.yaml" &&
            ++projectReads === planningProjectReads + 1
          ) {
            return Promise.reject(readFailure);
          }
          return repository.reader.readText(path);
        },
      },
    }),
    (error) => error === readFailure,
  );
  assert.deepEqual(repository.writes, []);
});

test("capability addition preserves prior control state when verification fails", async () => {
  const repository = createRepository(await fixtureEntries());
  const initialState = repository.files.get(".egeria/state.json");
  const initialMigrations = repository.files.get(".egeria/migrations.jsonl");
  let clockCalls = 0;
  const { result } = await runApply(repository, {
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({
          ok: false,
          issues: [
            {
              code: "PRIVATE_FAILURE",
              path: [],
              context: { reason: "private verifier detail" },
            },
          ],
        });
      },
    },
    now: () => {
      clockCalls += 1;
      return "2026-08-21T15:00:00.000Z";
    },
  });

  assert.deepEqual(result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  });
  assert.equal(repository.files.get(".egeria/state.json"), initialState);
  assert.equal(
    repository.files.get(".egeria/migrations.jsonl"),
    initialMigrations,
  );
  assert.equal(repository.writes.length, 1);
  assert.equal(clockCalls, 0);
  assert.doesNotMatch(JSON.stringify(result), /private verifier detail/u);
});

test("capability addition refuses changed output bytes before persistence", async () => {
  const repository = createRepository(await fixtureEntries());
  const initialState = repository.files.get(".egeria/state.json");
  const initialMigrations = repository.files.get(".egeria/migrations.jsonl");
  const { result } = await runApply(repository, {
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        repository.files.set("apps/web/app/page.tsx", "concurrent edit\n");
        return Promise.resolve({
          ok: true,
          value: { checks: core.ordinaryGenerationVerificationChecks },
        });
      },
    },
  });

  assert.deepEqual(result, {
    ok: false,
    code: "CAPABILITY_REINFERENCE_FAILED",
    phase: "re-infer",
    recovery: "inspect-worktree",
  });
  assert.equal(repository.files.get(".egeria/state.json"), initialState);
  assert.equal(
    repository.files.get(".egeria/migrations.jsonl"),
    initialMigrations,
  );
});

test("capability addition preserves state when migration persistence fails", async () => {
  const migrationFailureRepository = createRepository(await fixtureEntries(), 2);
  const initialState = migrationFailureRepository.files.get(".egeria/state.json");
  const migrationFailure = await runApply(migrationFailureRepository);
  assert.deepEqual(migrationFailure.result, {
    ok: false,
    code: "CAPABILITY_MIGRATION_WRITE_FAILED",
    phase: "persist-migration",
    recovery: "inspect-worktree",
  });
  assert.equal(
    migrationFailureRepository.files.get(".egeria/state.json"),
    initialState,
  );
});

test("capability addition records only persisted checks when state persistence fails", async () => {
  const stateFailureRepository = createRepository(await fixtureEntries(), 3);
  const stateFailure = await runApply(stateFailureRepository);
  assert.deepEqual(stateFailure.result, {
    ok: false,
    code: "CAPABILITY_STATE_WRITE_FAILED",
    phase: "persist-state",
    recovery: "inspect-worktree",
  });
  const stateFailureMigrations = core.parseMigrationLog(
    stateFailureRepository.files.get(".egeria/migrations.jsonl"),
  );
  assert.equal(stateFailureMigrations.ok, true);
  assert.deepEqual(
    stateFailureMigrations.value.at(-1).verificationChecks,
    persistedVerificationChecks,
  );
  assert.equal(
    stateFailureMigrations.value.at(-1).completedAt,
    "2026-08-21T15:00:00.000Z",
  );
});

test("capability addition retains persisted receipts when post-state inference disagrees", async () => {
  const postStateRepository = createRepository(
    await fixtureEntries(),
    undefined,
    ({ batch, files }) => {
      if (batch === 3) {
        files.set(
          ".egeria/migrations.jsonl",
          files
            .get(".egeria/migrations.jsonl")
            .replace("15:00:00.000Z", "15:00:00.001Z"),
        );
      }
    },
  );
  const postStateFailure = await runApply(postStateRepository);
  assert.deepEqual(postStateFailure.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
  const postState = core.parseStateJson(
    postStateRepository.files.get(".egeria/state.json"),
  );
  assert.equal(postState.ok, true);
  assert.deepEqual(postState.value.lastSuccessfulVerification, {
    kind: "capability-addition",
    checks: persistedVerificationChecks,
  });
});

test("capability addition reports a final diff refusal after persistence", async () => {
  const finalDiffRepository = createRepository(await fixtureEntries());
  const finalDiffFailure = await runApply(finalDiffRepository, {
    inspectExpectedChanges: () =>
      Promise.resolve({ ok: false, code: "GIT_WORKTREE_CHANGED" }),
  });
  assert.deepEqual(finalDiffFailure.result, {
    ok: false,
    code: "GIT_WORKTREE_CHANGED",
    phase: "final-diff",
    recovery: "inspect-worktree",
  });
  assert.equal(finalDiffRepository.writes.length, 3);
});

test("capability addition refuses changed final bytes after diff inspection", async () => {
  const finalBytesRepository = createRepository(await fixtureEntries());
  const finalBytesFailure = await runApply(finalBytesRepository, {
    inspectExpectedChanges: () => {
      finalBytesRepository.files.set(
        "apps/web/app/page.tsx",
        "concurrent final edit\n",
      );
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(finalBytesFailure.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  });
});

test("capability addition requires inspection for a retained partial transform prefix", async () => {
  const repository = createRepository(await fixtureEntries());
  const before = new Map(repository.files);
  repository.writer.write = async (changes) => {
    const first = changes[0];
    repository.files.set(first.path, decoder.decode(first.content));
    return { ok: false, sourceChanged: true };
  };

  const { plan, result } = await runApply(repository);
  assert.deepEqual(result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  });
  assert.notEqual(
    repository.files.get(plan.actions[0].path),
    before.get(plan.actions[0].path),
  );
  for (const action of plan.actions.slice(1)) {
    assert.equal(repository.files.get(action.path), before.get(action.path));
  }
});

test("analytics addition retains failure prefixes and final authority", async () => {
  const fixture = await fixtureEntries("site-multilingual");
  const initialState = fixture.get(".egeria/state.json");
  const initialMigrations = fixture.get(".egeria/migrations.jsonl");

  const verificationRepository = createRepository(fixture);
  const verification = await runApply(verificationRepository, {
    capability: "analytics",
    verifier: {
      prepareLockfile() {
        throw new Error("not used");
      },
      verifyInIsolatedCopy() {
        return Promise.resolve({ ok: false, issues: [] });
      },
    },
  });
  assert.deepEqual(verification.result, {
    ok: false,
    code: "CAPABILITY_VERIFICATION_FAILED",
    phase: "verify",
    recovery: "inspect-worktree",
  }, "verification failure");
  assert.equal(verificationRepository.files.get(".egeria/state.json"), initialState);
  assert.equal(
    verificationRepository.files.get(".egeria/migrations.jsonl"),
    initialMigrations,
  );
  assert.equal(verificationRepository.writes.length, 1);

  const stateRepository = createRepository(fixture, 3);
  const stateFailure = await runApply(stateRepository, {
    capability: "analytics",
  });
  assert.deepEqual(stateFailure.result, {
    ok: false,
    code: "CAPABILITY_STATE_WRITE_FAILED",
    phase: "persist-state",
    recovery: "inspect-worktree",
  }, "state persistence failure");
  const persistedMigrations = core.parseMigrationLog(
    stateRepository.files.get(".egeria/migrations.jsonl"),
  );
  assert.equal(persistedMigrations.ok, true);
  assert.equal(
    persistedMigrations.value.at(-1).identifier,
    "add-analytics-0-2-0",
  );
  assert.equal(stateRepository.files.get(".egeria/state.json"), initialState);

  const finalDiffRepository = createRepository(fixture);
  const finalDiffFailure = await runApply(finalDiffRepository, {
    capability: "analytics",
    inspectExpectedChanges: () =>
      Promise.resolve({ ok: false, code: "GIT_WORKTREE_CHANGED" }),
  });
  assert.deepEqual(finalDiffFailure.result, {
    ok: false,
    code: "GIT_WORKTREE_CHANGED",
    phase: "final-diff",
    recovery: "inspect-worktree",
  }, "final diff refusal");
  assert.equal(finalDiffRepository.writes.length, 3);

  const finalBytesRepository = createRepository(fixture);
  const finalBytesFailure = await runApply(finalBytesRepository, {
    capability: "analytics",
    inspectExpectedChanges: () => {
      finalBytesRepository.files.set(
        "apps/web/src/integrations/analytics/analytics-settings.ts",
        "concurrent final edit\n",
      );
      return Promise.resolve({ ok: true });
    },
  });
  assert.deepEqual(finalBytesFailure.result, {
    ok: false,
    code: "CAPABILITY_POST_STATE_FAILED",
    phase: "post-state",
    recovery: "inspect-worktree",
  }, "final byte refusal");

  const partialRepository = createRepository(fixture);
  const beforePartial = new Map(partialRepository.files);
  partialRepository.writer.write = async (changes) => {
    const first = changes[0];
    partialRepository.files.set(first.path, decoder.decode(first.content));
    return { ok: false, sourceChanged: true };
  };
  const partial = await runApply(partialRepository, {
    capability: "analytics",
  });
  assert.deepEqual(partial.result, {
    ok: false,
    code: "CAPABILITY_TRANSFORM_FAILED",
    phase: "transform",
    recovery: "inspect-worktree",
  }, "partial transform failure");
  assert.notEqual(
    partialRepository.files.get(partial.plan.actions[0].path),
    beforePartial.get(partial.plan.actions[0].path),
  );
});

test("filesystem addition writer replaces expected files and exclusively creates targets", async (context) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "egeria-addition-writer-"));
  context.after(() => rm(temporaryRoot, { recursive: true, force: false }));
  await writeFile(join(temporaryRoot, "existing.txt"), "before\n", "utf8");
  const writer = core.createFileSystemCapabilityAdditionWriter(temporaryRoot);

  assert.deepEqual(
    await writer.write([
      {
        path: "existing.txt",
        expected: { kind: "file", content: encoder.encode("before\n") },
        content: encoder.encode("after\n"),
      },
      {
        path: "new/nested.txt",
        expected: { kind: "missing" },
        content: encoder.encode("created\n"),
      },
    ]),
    { ok: true },
  );
  assert.equal(await readFile(join(temporaryRoot, "existing.txt"), "utf8"), "after\n");
  assert.equal(
    await readFile(join(temporaryRoot, "new/nested.txt"), "utf8"),
    "created\n",
  );

  assert.deepEqual(
    await writer.write([
      {
        path: "existing.txt",
        expected: { kind: "file", content: encoder.encode("before\n") },
        content: encoder.encode("must-not-write\n"),
      },
    ]),
    { ok: false, sourceChanged: false },
  );
  assert.equal(await readFile(join(temporaryRoot, "existing.txt"), "utf8"), "after\n");

  assert.deepEqual(
    await writer.write([
      {
        path: "not-created/nested.txt",
        expected: { kind: "missing" },
        content: encoder.encode("must-not-create\n"),
      },
      {
        path: "existing.txt",
        expected: { kind: "file", content: encoder.encode("stale\n") },
        content: encoder.encode("must-not-write\n"),
      },
    ]),
    { ok: false, sourceChanged: false },
  );
  await assert.rejects(
    lstat(join(temporaryRoot, "not-created")),
    (error) => error?.code === "ENOENT",
  );

  await symlink(join(temporaryRoot, "existing.txt"), join(temporaryRoot, "link.txt"));
  assert.deepEqual(
    await writer.write([
      {
        path: "link.txt",
        expected: { kind: "file", content: encoder.encode("after\n") },
        content: encoder.encode("must-not-follow\n"),
      },
    ]),
    { ok: false, sourceChanged: false },
  );
  assert.equal(await readFile(join(temporaryRoot, "existing.txt"), "utf8"), "after\n");
});

test("filesystem addition writer preserves live files across commit races and staged-write failure", async (context) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "egeria-addition-race-"));
  context.after(() => rm(temporaryRoot, { recursive: true, force: false }));
  const target = join(temporaryRoot, "existing.txt");
  await writeFile(target, "before\n", "utf8");

  const concurrentWriter = core.createFileSystemCapabilityAdditionWriter(
    temporaryRoot,
    {
      beforeCommit: async () => writeFile(target, "concurrent\n", "utf8"),
    },
  );
  assert.deepEqual(
    await concurrentWriter.write([
      {
        path: "existing.txt",
        expected: { kind: "file", content: encoder.encode("before\n") },
        content: encoder.encode("after\n"),
      },
    ]),
    { ok: false, sourceChanged: false },
  );
  assert.equal(await readFile(target, "utf8"), "concurrent\n");

  await writeFile(target, "before\n", "utf8");
  const failingWriter = core.createFileSystemCapabilityAdditionWriter(
    temporaryRoot,
    {
      beforeCommit: () => Promise.reject(new Error("injected failure")),
    },
  );
  assert.deepEqual(
    await failingWriter.write([
      {
        path: "existing.txt",
        expected: { kind: "file", content: encoder.encode("before\n") },
        content: encoder.encode("after\n"),
      },
    ]),
    { ok: false, sourceChanged: false },
  );
  assert.equal(await readFile(target, "utf8"), "before\n");
  assert.deepEqual(await readdir(temporaryRoot), ["existing.txt"]);

  const firstTarget = join(temporaryRoot, "first.txt");
  const secondTarget = join(temporaryRoot, "second.txt");
  await writeFile(firstTarget, "first before\n", "utf8");
  await writeFile(secondTarget, "second before\n", "utf8");
  const partialWriter = core.createFileSystemCapabilityAdditionWriter(
    temporaryRoot,
    {
      beforeCommit: (path) =>
        path === "second.txt"
          ? Promise.reject(new Error("injected second commit failure"))
          : Promise.resolve(),
    },
  );
  assert.deepEqual(
    await partialWriter.write([
      {
        path: "first.txt",
        expected: {
          kind: "file",
          content: encoder.encode("first before\n"),
        },
        content: encoder.encode("first after\n"),
      },
      {
        path: "second.txt",
        expected: {
          kind: "file",
          content: encoder.encode("second before\n"),
        },
        content: encoder.encode("second after\n"),
      },
    ]),
    { ok: false, sourceChanged: true },
  );
  assert.equal(await readFile(firstTarget, "utf8"), "first after\n");
  assert.equal(await readFile(secondTarget, "utf8"), "second before\n");
  assert.deepEqual((await readdir(temporaryRoot)).sort(), [
    "existing.txt",
    "first.txt",
    "second.txt",
  ]);
});

for (const [standards, deployment, packageVersion, lockfile, entries] of [
  ["0.10.0", "0.10.0", "0.1.0", "pnpm-lock.glob-14.0.3-cross-spawn-7.0.6.yaml", async () =>
    new Map([...await readArchivedGeneratedFixture("app")].map(([path, data]) => [path, Buffer.from(data).toString("utf8")]))],
  ["0.12.0", "0.14.1", "0.3.0", "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml", () => fixtureEntries("app")],
]) test(`application persistence addition preserves the installed Standards family at ${packageVersion}`, async () => {
  const repository = createRepository(await entries());
  const manifest = JSON.parse(repository.files.get("apps/web/package.json"));
  manifest.scripts.custom = "node custom.mjs";
  manifest.description = "An application-owned description";
  const initialState = repository.files.get(".egeria/state.json");
  repository.files.set("apps/web/package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const plan = await approvedPlan(repository.reader, "application-persistence");
  assert.ok(plan.actions.some(({ path }) => path === "pnpm-lock.yaml"));
  const result = await core.applyCapabilityAddition({
    root, capability: "application-persistence", approvedPlanFingerprint: plan.planFingerprint,
    reader: repository.reader, writer: repository.writer,
    inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { async verifyInIsolatedCopy() {
      assert.equal(repository.files.get(".egeria/state.json"), initialState);
      assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
      return { ok: true, value: { checks: core.persistenceGenerationVerificationChecks } };
    } },
    now: () => "2026-09-14T00:00:00Z",
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const state = JSON.parse(repository.files.get(".egeria/state.json"));
  assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "standards").version, standards);
  assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, deployment);
  assert.ok(state.lastSuccessfulVerification.checks.includes("binding-integration"));
  const installedManifest = JSON.parse(repository.files.get("apps/web/package.json"));
  assert.equal(installedManifest.devDependencies["@egeria-systems/standards"], packageVersion);
  assert.equal(installedManifest.scripts.typecheck, manifest.scripts.typecheck);
  assert.equal(installedManifest.scripts.custom, manifest.scripts.custom);
  assert.equal(installedManifest.description, manifest.description);
  assert.equal(repository.files.get("pnpm-lock.yaml"), await readFile(resolve(packageRoot, `lockfiles/web-recipe-app-0.2.7-persistence-next-${packageVersion === "0.3.0" ? "16.5.2" : "16.4.5"}`, lockfile), "utf8"));
  assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "application-persistence").version, "0.2.0");
  assert.equal(result.value.migration, "add-application-persistence-0-2-0");
  assert.deepEqual(repository.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  const snapshot = await core.readVerifiedProjectSnapshot(repository.reader);
  assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
  const inference = await core.inferRepository({ reader: snapshot.value.reader, catalog: snapshot.value.catalog });
  assert.ok(inference.capabilities.every(({ category }) => category === "confirmed"), JSON.stringify(inference.capabilities));
});

test("persistence plan and apply refuse independently mixed Standards controls before effects", async () => {
  const source = await fixtureEntries("app");
  const legacy = await readArchivedGeneratedFixture("app");
  const original = createRepository(source);
  const approval = await approvedPlan(original.reader, "application-persistence");
  const manifestPath = "apps/web/package.json";
  const statePath = ".egeria/state.json";
  const manifest = JSON.parse(source.get(manifestPath));
  const state = JSON.parse(source.get(statePath));
  state.installedCapabilities.find(({ identifier }) => identifier === "standards").version = "0.9.0";
  const changes = [
    [statePath, JSON.stringify(state)],
    [manifestPath, JSON.stringify({ ...manifest, devDependencies: { ...manifest.devDependencies, "@egeria-systems/standards": "0.1.0" } })],
    ["apps/web/eslint.config.mjs", Buffer.from(legacy.get("apps/web/eslint.config.mjs")).toString("utf8")],
    [manifestPath, JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, typecheck: "next typegen && tsc --noEmit" } })],
    ["pnpm-lock.yaml", Buffer.from(legacy.get("pnpm-lock.yaml")).toString("utf8")],
  ];
  for (const [path, content] of changes) {
    const repository = createRepository(source);
    repository.files.set(path, content);
    const before = [...repository.files];
    const capability = "application-persistence";
    const planned = await core.planCapabilityAddition({ reader: repository.reader, git, capability });
    assert.equal(planned.ok, false, path);
    const applied = await core.applyCapabilityAddition({
      root, capability, approvedPlanFingerprint: approval.planFingerprint,
      reader: repository.reader, writer: repository.writer, inspectWorktree: async () => git,
      verifier: { verifyInIsolatedCopy: async () => assert.fail("mixed Standards controls reached verification") },
    });
    assert.equal(applied.ok, false, path);
    assert.deepEqual(repository.writes, []);
    assert.deepEqual([...repository.files], before);
  }
});

test("persistence addition refuses a mixed Next.js patch before writing or verifying", async () => {
  for (const [drift, code] of [
    ["manifest", "PROJECT_INSPECTION_INVALID"],
    ["lockfile", "PROJECT_DRIFT_DETECTED"],
  ]) {
    const repository = createRepository(await fixtureEntries("app"));
    const plan = await approvedPlan(repository.reader, "application-persistence");
    if (drift === "manifest") {
      const manifest = JSON.parse(repository.files.get("apps/web/package.json"));
      manifest.dependencies.next = "16.4.1";
      repository.files.set("apps/web/package.json", `${JSON.stringify(manifest)}\n`);
    } else {
      const currentLock = repository.files.get("pnpm-lock.yaml");
      const mixedLock = currentLock.replaceAll("16.5.2", "16.4.1");
      assert.notEqual(mixedLock, currentLock);
      repository.files.set("pnpm-lock.yaml", mixedLock);
    }
    const before = [...repository.files];
    const result = await core.applyCapabilityAddition({
      root, capability: "application-persistence", approvedPlanFingerprint: plan.planFingerprint,
      reader: repository.reader, writer: repository.writer,
      inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { verifyInIsolatedCopy: async () => { throw new Error("mixed inputs must not verify"); } },
    });
    assert.equal(result.ok, false, drift);
    assert.equal(result.code, code, drift);
    assert.equal(result.phase, "precondition", drift);
    assert.deepEqual(repository.writes, [], drift);
    assert.deepEqual([...repository.files], before, drift);
  }
});

test("application persistence addition refuses incomplete binding receipts before persisting state", async () => {
  const repository = createRepository(await fixtureEntries("app"));
  const state = repository.files.get(".egeria/state.json");
  const plan = await approvedPlan(repository.reader, "application-persistence");
  const result = await core.applyCapabilityAddition({
    root, capability: "application-persistence", approvedPlanFingerprint: plan.planFingerprint,
    reader: repository.reader, writer: repository.writer,
    inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.appGenerationVerificationChecks } }) },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CAPABILITY_VERIFICATION_FAILED");
  assert.equal(repository.files.get(".egeria/state.json"), state);
  assert.equal(repository.writes.length, 1);
});

test("persistence addition approval binds preserved package members before any write", async () => {
  const repository = createRepository(await fixtureEntries("app"));
  const plan = await approvedPlan(repository.reader, "application-persistence");
  const manifest = JSON.parse(repository.files.get("apps/web/package.json"));
  manifest.scripts.custom = "node changed-after-approval.mjs";
  repository.files.set("apps/web/package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const result = await core.applyCapabilityAddition({
    root, capability: "application-persistence", approvedPlanFingerprint: plan.planFingerprint,
    reader: repository.reader, writer: repository.writer, inspectWorktree: async () => git,
    verifier: { verifyInIsolatedCopy: async () => { throw new Error("must not verify"); } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "CAPABILITY_PLAN_APPROVAL_INVALID");
  assert.deepEqual(repository.writes, []);
});

test("optional addition to a persistent app retains the binding verification lane", async () => {
  const repository = createRepository(await fixtureEntries("app"));
  const persistence = await approvedPlan(repository.reader, "application-persistence");
  const adapters = {
    root, reader: repository.reader, writer: repository.writer,
    inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    now: () => "2026-09-14T00:00:00Z",
  };
  const installed = await core.applyCapabilityAddition({ ...adapters,
    capability: "application-persistence", approvedPlanFingerprint: persistence.planFingerprint,
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.persistenceGenerationVerificationChecks } }) },
  });
  assert.equal(installed.ok, true, JSON.stringify(installed));
  const plan = await approvedPlan(repository.reader, "multilingual");
  const result = await core.applyCapabilityAddition({ ...adapters,
    capability: "multilingual", approvedPlanFingerprint: plan.planFingerprint,
    verifier: { verifyInIsolatedCopy: async () => ({ ok: true, value: { checks: core.persistenceGenerationVerificationChecks } }) },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const state = JSON.parse(repository.files.get(".egeria/state.json"));
  assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.12.0");
  assert.ok(state.lastSuccessfulVerification.checks.includes("binding-integration"));
  assert.ok(state.installedCapabilities.some(({ identifier }) => identifier === "multilingual"));
});

async function environmentContactEntries(profile = "portfolio", options = {}) {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const owner = await mkdtemp(join(tmpdir(), "egeria-contact-lifecycle-"));
  try {
    const destination = join(owner, "project");
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    const generated = await core.generateProject({
      request: { profile, projectName: "contact-lifecycle", displayName: "Contact Lifecycle", ...(options.analytics ? { analytics: options.analytics } : {}), ...(options.booking ? { bookingCalendly: { mode: options.booking } } : {}), ...(options.contact ? { contactFormWeb3Forms: true } : {}), ...(options.multilingual ? { multilingual: true } : {}) },
      destination, renderingContext: core.createApplicationEnvironmentRenderingContext(false, false, false, options.retainConsent, options.retainDeployment),
      verifier: {
        async prepareLockfile(root) {
          const version = profile === "portfolio" ? "portfolio-0.12.0" : profile === "site" ? "site-0.13.0" : "app-0.3.0";
          await writeFile(join(root, "pnpm-lock.yaml"), await readFile(resolve(packageRoot, `lockfiles/web-recipe-${version}-next-16.5.2/${options.retainDeployment ? "pnpm-lock.standards-0.1.0-parse5-8.1.1-minimatch-11.0.25.yaml" : "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.25.yaml"}`)));
          return { ok: true, value: undefined };
        },
        async verifyInIsolatedCopy() { return { ok: true, value: { checks } }; },
      },
    });
    assert.equal(generated.ok, true, JSON.stringify(generated.issues));
    return await loadTextEntries(destination);
  } finally { await rm(owner, { recursive: true, force: true }); }
}

test("environment contact addition persists schema two only after verification", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const repository = createRepository(await environmentContactEntries());
  const beforeState = repository.files.get(".egeria/state.json");
  const plan = await core.planCapabilityAddition({ reader: repository.reader, git, capability: "contact-form-web3forms", renderingContext });
  assert.equal(plan.ok, true, JSON.stringify(plan.issues));
  const result = await core.applyCapabilityAddition({
    root, capability: "contact-form-web3forms", renderingContext, approvedPlanFingerprint: plan.value.planFingerprint,
    reader: repository.reader, writer: repository.writer,
    verifier: { prepareLockfile() { throw new Error("contact does not change dependencies"); }, async verifyInIsolatedCopy() {
      assert.equal(repository.files.get(".egeria/state.json"), beforeState);
      assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
      assert.ok(repository.files.has("apps/web/src/integrations/contact-form-web3forms/contact-settings.ts"));
      return { ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } };
    } },
    inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
  assert.equal(state.ok, true);
  assert.deepEqual(state.value.appliedMigrations, ["add-contact-form-web3forms-0-2-0"]);
  assert.deepEqual(repository.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
});

test("environment persistence addition verifies bindings before changing controls and preserves neighboring selections", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("app", { contact: true, booking: "popup", multilingual: true });
  const checks = [...core.appGenerationVerificationChecks];
  checks.splice(checks.indexOf("typecheck"), 0, "cloudflare-types");
  checks.push("binding-integration");
  for (const scenario of ["success", "missing-binding-check", "wrong-check-order", "verification-failure", "late-controls", "final-controls"]) {
    const repository = createRepository(entries);
    const beforeState = repository.files.get(".egeria/state.json");
    const planned = await core.planCapabilityAddition({ reader: repository.reader, git, capability: "application-persistence", renderingContext });
    assert.equal(planned.ok, true, JSON.stringify(planned));
    let inspections = 0;
    const result = await core.applyCapabilityAddition({
      root, capability: "application-persistence", renderingContext, approvedPlanFingerprint: planned.value.planFingerprint,
      reader: repository.reader, writer: repository.writer,
      inspectWorktree: async () => { if (++inspections === 2 && scenario === "late-controls") repository.files.set(".egeria/state.json", beforeState + "\n"); return git; },
      inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => { if (scenario === "final-controls") repository.files.set(".egeria/state.json", beforeState); return { ok: true }; },
      verifier: { async verifyInIsolatedCopy() {
        assert.equal(repository.files.get(".egeria/state.json"), beforeState);
        assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
        if (scenario === "verification-failure") return { ok: false };
        return { ok: true, value: { checks: scenario === "missing-binding-check" ? checks.filter(check => check !== "binding-integration") : scenario === "wrong-check-order" ? [...checks].reverse() : checks } };
      } },
    });
    if (scenario === "final-controls") {
      assert.equal(result.ok, false);
      assert.equal(result.code, "CAPABILITY_POST_STATE_FAILED");
      assert.equal(repository.writes.length, 3);
      continue;
    }
    if (scenario !== "success") {
      assert.equal(result.ok, false, scenario);
      assert.equal(repository.writes.length, scenario === "late-controls" ? 0 : 1);
      assert.equal(repository.files.get(".egeria/state.json"), beforeState + (scenario === "late-controls" ? "\n" : ""));
      assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
      continue;
    }
    assert.equal(result.ok, true, JSON.stringify(result));
    const state = core.parseStateJson(repository.files.get(".egeria/state.json"), "2.0.0");
    assert.equal(state.ok, true);
    assert.deepEqual(state.value.appliedMigrations, ["add-application-persistence-0-2-0"]);
    assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "standards").version, "0.12.0");
    for (const identifier of ["contact-form-web3forms", "booking-calendly", "multilingual"]) assert.ok(state.value.installedCapabilities.some(capability => capability.identifier === identifier));
    assert.deepEqual(repository.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
  }
});


test("environment contact addition rejects stale approval before writes and retains controls on verifier failure", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries();
  for (const scenario of ["stale-controls", "late-controls", "shared-source", "verification-failure"]) {
    const repository = createRepository(entries);
    const plan = await core.planCapabilityAddition({ reader: repository.reader, git, capability: "contact-form-web3forms", renderingContext });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const stateBefore = repository.files.get(".egeria/state.json");
    if (scenario === "stale-controls") repository.files.set(".egeria/state.json", stateBefore + "\n");
    if (scenario === "shared-source") repository.files.set("apps/web/next.config.ts", repository.files.get("apps/web/next.config.ts") + "\n// local change\n");
    let inspections = 0;
    let verifications = 0;
    const result = await core.applyCapabilityAddition({ root, capability: "contact-form-web3forms", renderingContext,
      approvedPlanFingerprint: plan.value.planFingerprint, reader: repository.reader, writer: repository.writer,
      inspectWorktree: async () => {
        if (++inspections === 2 && scenario === "late-controls") repository.files.set(".egeria/state.json", stateBefore + "\n");
        return git;
      },
      inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() { verifications++; return { ok: false, issues: [] }; } },
    });
    assert.equal(result.ok, false, scenario);
    assert.equal(result.code, scenario === "verification-failure" ? "CAPABILITY_VERIFICATION_FAILED" : scenario === "shared-source" ? "PROJECT_DRIFT_DETECTED" : "CAPABILITY_PLAN_APPROVAL_INVALID");
    assert.equal(repository.writes.length, scenario === "verification-failure" ? 1 : 0);
    assert.equal(verifications, scenario === "verification-failure" ? 1 : 0);
    assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
    assert.equal(repository.files.get(".egeria/state.json"), stateBefore + (["stale-controls", "late-controls"].includes(scenario) ? "\n" : ""));
  }
});

test("environment contact apply refuses forged or unsupported input before adapters", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const forbidden = () => { throw new Error("adapter must not run"); };
  for (const operation of ["add", "remove"]) {
    for (const invalid of [
      { renderingContext: { ...renderingContext, profiles: [] } },
      { capability: "background-job-delivery" },
      operation === "add" ? { settings: { accessKey: "private-sentinel" } } : { persistenceRemoval: {} },
    ]) {
      const result = await (operation === "add" ? core.applyCapabilityAddition : core.applyCapabilityRemoval)({
        root, capability: "contact-form-web3forms", renderingContext, ...invalid,
        approvedPlanFingerprint: `sha256:${"a".repeat(64)}`, inspectWorktree: forbidden,
        reader: { readText: forbidden }, writer: { write: forbidden }, verifier: { verifyInIsolatedCopy: forbidden },
      });
      assert.deepEqual(result, { ok: false, code: operation === "add" ? "CAPABILITY_ADDITION_UNSUPPORTED" : "CAPABILITY_REMOVAL_UNSUPPORTED", phase: "precondition", recovery: "not-required" });
    }
  }
});


test("environment booking addition retains mode through late replan and state-last verification", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("site", { contact: true, multilingual: true });
  for (const scenario of ["accepted", "changed-mode", "mutated-caller", "verification-failure"]) {
    const repository = createRepository(entries);
    const settings = { mode: "inline" };
    const common = { reader: repository.reader, git, capability: "booking-calendly", settings, renderingContext };
    const plan = await core.planCapabilityAddition(common);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const stateBefore = repository.files.get(".egeria/state.json");
    const layoutBefore = repository.files.get("apps/web/app/layout.tsx");
    if (scenario === "changed-mode") settings.mode = "popup";
    let verifications = 0;
    let inspections = 0;
    const result = await core.applyCapabilityAddition({ ...common, root, writer: repository.writer, approvedPlanFingerprint: plan.value.planFingerprint,
      inspectWorktree: async () => { if (++inspections === 2 && scenario === "mutated-caller") settings.mode = "popup"; return git; },
      inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() {
        verifications++;
        assert.equal(repository.files.get(".egeria/state.json"), stateBefore);
        assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
        return scenario === "verification-failure" ? { ok: false, issues: [] } : { ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } };
      } },
    });
    assert.equal(result.ok, scenario === "accepted" || scenario === "mutated-caller", JSON.stringify(result));
    assert.equal(verifications, scenario === "changed-mode" ? 0 : 1);
    assert.equal(repository.files.get("apps/web/app/layout.tsx"), layoutBefore);
    if (result.ok) {
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"), "2.0.0");
      assert.equal(project.ok, true);
      assert.deepEqual(project.value.capabilitySettings, { "booking-calendly": { mode: "inline" } });
      const state = JSON.parse(repository.files.get(".egeria/state.json"));
      assert.deepEqual(state.appliedMigrations, ["add-booking-calendly-0-2-0"]);
      assert.deepEqual(repository.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
    } else {
      assert.equal(result.code, scenario === "changed-mode" ? "CAPABILITY_PLAN_APPROVAL_INVALID" : "CAPABILITY_VERIFICATION_FAILED");
      assert.equal(repository.files.get(".egeria/state.json"), stateBefore);
      assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
      assert.equal(repository.writes.length, scenario === "changed-mode" ? 0 : 1);
    }
  }
});

const environmentAnalyticsSelection = {
  consent: { policy: "explicit-opt-in" },
  providers: { cloudflareWebAnalytics: true, googleAnalytics4: true, microsoftClarity: { audience: "not-directed-to-minors" } },
  operationalIntegrations: { googleSearchConsole: true, lookerStudio: { connector: "google-analytics-4" } },
};

test("environment analytics addition retains selection through late replan and state-last verification", async () => {
  const renderingContext = core.createApplicationEnvironmentRenderingContext();
  const entries = await environmentContactEntries("site", { contact: true, multilingual: true, booking: "inline" });
  for (const scenario of ["accepted", "changed-selection", "mutated-caller", "verification-failure"]) {
    const repository = createRepository(entries);
    const settings = structuredClone(environmentAnalyticsSelection);
    const common = { reader: repository.reader, git, capability: "analytics", settings, renderingContext };
    const plan = await core.planCapabilityAddition(common);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const stateBefore = repository.files.get(".egeria/state.json");
    if (scenario === "changed-selection") delete settings.providers.cloudflareWebAnalytics;
    let verifications = 0;
    let inspections = 0;
    const result = await core.applyCapabilityAddition({ ...common, root, writer: repository.writer, approvedPlanFingerprint: plan.value.planFingerprint,
      inspectWorktree: async () => { if (++inspections === 2 && scenario === "mutated-caller") delete settings.providers.cloudflareWebAnalytics; return git; },
      inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() {
        verifications++;
        assert.equal(repository.files.get(".egeria/state.json"), stateBefore);
        assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
        return scenario === "verification-failure" ? { ok: false, issues: [] } : { ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } };
      } },
    });
    assert.equal(result.ok, scenario === "accepted" || scenario === "mutated-caller", JSON.stringify(result));
    assert.equal(verifications, scenario === "changed-selection" ? 0 : 1);
    if (result.ok) {
      const project = core.parseProjectYaml(repository.files.get(".egeria/project.yaml"), "2.0.0");
      assert.equal(project.ok, true);
      assert.deepEqual(project.value.capabilitySettings, { analytics: environmentAnalyticsSelection, "booking-calendly": { mode: "inline" } });
      const state = JSON.parse(repository.files.get(".egeria/state.json"));
      assert.deepEqual(state.appliedMigrations, ["add-analytics-0-2-0"]);
      assert.deepEqual(repository.writes.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
    } else {
      assert.equal(result.code, scenario === "changed-selection" ? "CAPABILITY_PLAN_APPROVAL_INVALID" : "CAPABILITY_VERIFICATION_FAILED");
      assert.equal(repository.files.get(".egeria/state.json"), stateBefore);
      assert.equal(repository.files.get(".egeria/migrations.jsonl"), "");
      assert.equal(repository.writes.length, scenario === "changed-selection" ? 0 : 1);
    }
  }
});


test("a first analytics installation requires approval of the corrected desired source", async t => {
  const directory = await mkdtemp(join(tmpdir(), "egeria-fresh-analytics-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(resolve(packageRoot, "../../fixtures/generated/site-0.13.0-next-16.5.2"), directory, { recursive: true });
  const reader = core.createFileSystemRepositoryReader(directory);
  const common = { reader, git, capability: "analytics", settings: environmentAnalyticsSelection };
  const previousApprovals = [
    "sha256:d258fc19df6064ac7e7113fdca2d25959d458b3eea5aa3d3c642f29b3e02a30c",
    "sha256:0f74698b94159dc55bb2f55f6e7ceb7f82939d31979fa30f98cfece8129bb9dc",
  ];
  const plan = await core.planCapabilityAddition(common);
  assert.equal(plan.ok, true, JSON.stringify(plan.issues));
  let verifications = 0;
  const execution = { ...common, root: directory, inspectWorktree: async () => git,
    inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    verifier: { async verifyInIsolatedCopy() { verifications++; return { ok: true, value: { checks: core.ordinaryGenerationVerificationChecks } }; } },
  };
  for (const previousApproval of previousApprovals) {
    assert.notEqual(plan.value.planFingerprint, previousApproval);
    const stale = await core.applyCapabilityAddition({ ...execution, approvedPlanFingerprint: previousApproval,
      writer: { async write() { assert.fail("stale approval must precede writes"); } } });
    assert.deepEqual(stale, { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
    assert.equal(verifications, 0);
  }
  const applied = await core.applyCapabilityAddition({ ...execution, approvedPlanFingerprint: plan.value.planFingerprint });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(verifications, 1);
  assertInstalledConsent(await loadTextEntries(directory), await readConsentView("cookieJarAssertions"));
});

test("retired and mixed Next declarations refuse analytics neighbors before inventory, verification or writes", async () => {
  const fresh = await environmentContactEntries("site", { analytics: environmentAnalyticsSelection, booking: "link" });
  const declarationPairs = [
    ["next", "builder-web-package-next", "16.4.1", "16.4.1"],
    ["next", "builder-web-package-next", "16.4.1", "16.5.2"],
    ["next", "builder-web-package-next", "16.5.2", "16.4.1"],
    ["next", "builder-web-package-next", "16.5.2", "16.4.5"],
    ["next", "builder-web-package-next", "16.4.5", "16.5.2"],
    ["@opennextjs/cloudflare", "deployment-cloudflare-package", "1.20.12", "1.20.20"],
    ["@opennextjs/cloudflare", "deployment-cloudflare-package", "1.20.20", "1.20.12"],
  ];
  for (const source of [fresh, await withRetainedConsentView(fresh, "session")]) {
    for (const [dependency, managedIdentifier, declared, installed] of declarationPairs) {
      const repository = createRepository(source);
      const packagePath = "apps/web/package.json";
      const manifest = JSON.parse(source.get(packagePath));
      manifest.dependencies[dependency] = declared;
      repository.files.set(packagePath, JSON.stringify(manifest));
      const state = JSON.parse(source.get(".egeria/state.json"));
      state.managedSurfaces.find(s => s.identifier === managedIdentifier).fingerprint = core.fingerprintJsonValue(installed);
      repository.files.set(".egeria/state.json", JSON.stringify(state));
      let effects = 0;
      const unexpected = async () => { effects++; throw new Error("precondition must precede this adapter"); };
      for (const add of [true, false]) {
        const common = { reader: repository.reader, git, capability: add ? "multilingual" : "booking-calendly",
          inspectRepositoryInventory: unexpected };
        const plan = await (add ? core.planCapabilityAddition : core.planCapabilityRemoval)(common);
        assert.equal(plan.issues?.[0]?.code, "PROJECT_INSPECTION_INVALID");
        const actual = await (add ? core.applyCapabilityAddition : core.applyCapabilityRemoval)({ ...common, root,
          writer: repository.writer, approvedPlanFingerprint: "sha256:" + "0".repeat(64), inspectWorktree: async () => git,
          verifier: { verifyInIsolatedCopy: unexpected } });
        assert.equal(actual.code, "PROJECT_INSPECTION_INVALID");
        assert.equal(actual.phase, "precondition");
      }
      assert.equal(effects, 0);
      assert.deepEqual(repository.writes, []);
    }
  }
});

test("a prior session contact addition requires approval for the authored browser specification", t => assertPriorContactApproval(t, "add", git));

async function localizedAdditionRoot(t, source) {
  const directory = await mkdtemp(join(tmpdir(), "egeria-localized-addition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  if (typeof source === "string") {
    await cp(source, directory, { recursive: true });
  } else {
    for (const [path, bytes] of source) {
      const destination = join(directory, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes);
    }
  }
  return directory;
}

async function localizedAdditionInventory(directory) {
  const entries = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
  return Promise.all(entries.map(async path => ({
    path: relative(directory, path),
    mode: (await lstat(path)).mode & 0o777,
    fingerprint: core.fingerprintFileContent(await readFile(path)),
  })));
}

test("first multilingual addition retains routing and rejects stale approvals on both inputs", async t => {
  const repositoryRoot = resolve(packageRoot, "../..");
  const templateRoot = join(packageRoot, "templates/multilingual/application-environments");
  const archived = await readArchivedGeneratedFixture("site");
  const current = resolve(repositoryRoot, "fixtures/generated/site-0.13.0-next-16.5.2");
  for (const [source, template, staleApprovals, currentApproval] of [
    [archived, templateRoot,
      ["sha256:81692d68025a489f9ee99b60deebde42e90b3b65f3a015823bce4e0929e8e5a0"],
      "sha256:777237c53325c488dff7a33ffe73b1f1745a4e0e482b1c3269f5da8aa5deaade"],
    [current, join(templateRoot, "localized-navigation"),
      ["sha256:a2caabfdf775f5ef8e62e50838fc22d3c9c354fdce33c77eaeee7c10a597d823",
        "sha256:2c37a4fb169cfac51fdc8c6a4b5a04eec7a5dbed8d9f645f9ed030f94498cfae"],
      "sha256:44973ca7612776e6ad421662c52703ed6b0ae0bfb99d73843d435c7d0814a826"],
  ]) {
    const retainedRouting = source === archived;
    const root = await localizedAdditionRoot(t, source);
    const reader = core.createFileSystemRepositoryReader(root);
    const common = { reader, git: localizedFixtureGit, capability: "multilingual" };
    const planned = await core.planCapabilityAddition(common);
    assert.equal(planned.ok, true, JSON.stringify(planned.issues));
    assert.equal(planned.value.planFingerprint, currentApproval);
    const before = await localizedAdditionInventory(root);
    const presentation = await Promise.all(priorPresentationPaths.map(async path =>
      [path, await readFile(join(root, path))]));
    const statePath = join(root, ".egeria/state.json");
    const beforeState = await readFile(statePath, "utf8");
    const routingPath = join(root, "apps/web/src/routing/routing-content-schema.ts");
    const beforeRouting = await readFile(routingPath);
    const writer = createFileSystemCapabilityAdditionWriter(root);
    const batches = [];
    const verifierCalls = [];
    const execution = {
      root, reader, capability: "multilingual",
      writer: { async write(changes) {
        batches.push(changes.map(change => change.path));
        return writer.write(changes);
      } },
      verifier: { ...successfulVerifier(verifierCalls), async verifyInIsolatedCopy(verifiedRoot) {
        assert.equal(await readFile(statePath, "utf8"), beforeState);
        return successfulVerifier(verifierCalls).verifyInIsolatedCopy(verifiedRoot);
      } },
      inspectWorktree: async () => localizedFixtureGit,
      inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }),
    };
    for (const staleApproval of staleApprovals) {
      assert.deepEqual(await core.applyCapabilityAddition({ ...execution, approvedPlanFingerprint: staleApproval }), {
        ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required",
      });
      assert.deepEqual(batches, []);
      assert.deepEqual(verifierCalls, []);
      assert.deepEqual(await localizedAdditionInventory(root), before);
    }
    const applied = await core.applyCapabilityAddition({ ...execution, approvedPlanFingerprint: currentApproval });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.deepEqual(await readFile(routingPath), beforeRouting);
    assert.deepEqual(verifierCalls, [root]);
    assert.deepEqual(batches.slice(-2), [[".egeria/migrations.jsonl"], [".egeria/state.json"]]);
    const state = core.parseStateJson(await readFile(statePath, "utf8"));
    assert.equal(state.ok, true);
    for (const [path, content] of presentation) {
      assert.deepEqual(await readFile(join(root, path)), content, path);
      assert.equal(state.value.managedSurfaces.find(surface => surface.path === path)?.fingerprint,
        core.fingerprintFileContent(content), path);
    }
    for (const path of localizedNavigationPaths) {
      const expected = await readFile(join(template, path));
      assert.deepEqual(await readFile(join(root, path)), expected, path);
      assert.equal(state.value.managedSurfaces.find(surface => surface.path === path).fingerprint,
        core.fingerprintFileContent(expected), path);
    }
    const { loadAppTransitionContentValidators } = await import("../dist/lifecycle/app-transition-content-validation.js");
    const verified = await core.readVerifiedProjectSnapshot(reader);
    assert.equal(verified.ok, true, JSON.stringify(verified));
    const validators = await loadAppTransitionContentValidators(verified.value.renderingContext);
    for (const locale of ["en-CA", "fr-CA"]) {
      const catalog = parse(await readFile(join(root, `apps/web/content/${locale}/localized-content.yaml`), "utf8"));
      assert.equal(Object.hasOwn(catalog, "booking"), retainedRouting);
      const href = `/${locale}`;
      const duplicate = {
        ...catalog, navigation: [{ href, label: "First label" }, { href, label: "Second label" }],
      };
      if (retainedRouting) assert.equal(validators.parseLocalized(duplicate, locale, "site").navigation.length, 2);
      else assert.throws(() => validators.parseLocalized(duplicate, locale, "site"), /CONTENT_INVALID/u);
    }
  }
});

test("neighboring addition preserves coherent localized pairs and refuses both crossed current-routing pairs", async t => {
  const current = await environmentContactEntries("site", { multilingual: true, booking: "popup" });
  const prior = await withPriorLocalizedNavigation(current);
  const [parser, unit] = localizedNavigationPaths;
  assert.notEqual(current.get(parser), prior.get(parser));
  assert.notEqual(current.get(unit), prior.get(unit));
  for (const [source, other] of [[current, prior], [prior, current]]) {
    const directory = await localizedAdditionRoot(t, source);
    const reader = core.createFileSystemRepositoryReader(directory);
    const common = { reader, git, capability: "analytics", settings: analyticsSettings };
    const planned = await core.planCapabilityAddition(common);
    assert.equal(planned.ok, true, JSON.stringify(planned.issues));
    const crossed = new Map(source);
    crossed.set(unit, other.get(unit));
    const state = JSON.parse(crossed.get(".egeria/state.json"));
    state.managedSurfaces.find(surface => surface.path === unit).fingerprint =
      core.fingerprintFileContent(encoder.encode(other.get(unit)));
    crossed.set(".egeria/state.json", JSON.stringify(state, null, 2) + "\n");
    const wrongRoot = await localizedAdditionRoot(t, crossed);
    const wrongReader = core.createFileSystemRepositoryReader(wrongRoot);
    const before = await localizedAdditionInventory(wrongRoot);
    const invalid = await core.planCapabilityAddition({ ...common, reader: wrongReader });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.issues[0].code, "PROJECT_INSPECTION_INVALID");
    let effects = 0;
    const unexpected = async () => { effects++; throw new Error("must refuse the mixed localized pair"); };
    const refusal = await core.applyCapabilityAddition({
      root: wrongRoot, reader: wrongReader, capability: common.capability, settings: common.settings,
      approvedPlanFingerprint: planned.value.planFingerprint, inspectWorktree: async () => git,
      inspectCreateTargets: unexpected, inspectExpectedChanges: unexpected,
      writer: { write: unexpected }, verifier: { prepareLockfile: unexpected, verifyInIsolatedCopy: unexpected },
    });
    assert.deepEqual(refusal, { ok: false, code: "PROJECT_INSPECTION_INVALID", phase: "precondition", recovery: "not-required" });
    assert.equal(effects, 0);
    assert.deepEqual(await localizedAdditionInventory(wrongRoot), before);

    const calls = [];
    const applied = await core.applyCapabilityAddition({
      root: directory, reader, capability: common.capability, settings: common.settings,
      approvedPlanFingerprint: planned.value.planFingerprint, inspectWorktree: async () => git,
      inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
      verifier: successfulVerifier(calls),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.deepEqual(calls, [directory]);
    for (const path of [parser, unit, "apps/web/content/fr-CA/booking-calendly.yaml",
      "apps/web/src/routing/routing-content-schema.ts", "apps/web/content/en-CA/localized-content.yaml",
      "apps/web/content/fr-CA/localized-content.yaml"]) {
      assert.equal(await readFile(join(directory, path), "utf8"), source.get(path), path);
    }
  }
});

test("adding a neighbor preserves installed consent and adding consent selects current bytes", async () => {
  const currentConsent = await readConsentView("cookieJarAssertions");
  for (const profile of ["site", "app"]) {
    const checks = profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks;
    for (const retainDeployment of [false, true]) {
      const fresh = await environmentContactEntries(profile, { retainDeployment, analytics: environmentAnalyticsSelection });
      const withoutAnalytics = await environmentContactEntries(profile, { retainDeployment });
      for (const view of ["preSession", "session", "withdrawal", "authoredNotices", "cookieJarAssertions", "absent"]) {
        const addingAnalytics = view === "absent";
        const entries = addingAnalytics ? withoutAnalytics
          : view === "cookieJarAssertions" ? fresh : await withRetainedConsentView(fresh, view);
        const expected = addingAnalytics ? currentConsent : await readConsentView(view);
        if (!addingAnalytics) assertInstalledConsent(entries, expected);
        const repository = createRepository(entries);
        const common = {
          reader: repository.reader, git,
          ...(addingAnalytics
            ? { capability: "analytics", settings: environmentAnalyticsSelection }
            : { capability: "booking-calendly", settings: { mode: "popup" } }),
        };
        const planned = await core.planCapabilityAddition(common);
        assert.equal(planned.ok, true, JSON.stringify(planned));
        if (!addingAnalytics) assert.ok(planned.value.actions.every(({ path }) => !expected.has(path)));
        let verifications = 0;
        const applied = await core.applyCapabilityAddition({
          ...common, root, writer: repository.writer,
          approvedPlanFingerprint: planned.value.planFingerprint, inspectWorktree: async () => git,
          inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
          verifier: { async verifyInIsolatedCopy() {
            verifications++;
            assert.equal(repository.files.get(".egeria/state.json"), entries.get(".egeria/state.json"));
            return { ok: true, value: { checks } };
          } },
        });
        assert.equal(applied.ok, true, JSON.stringify(applied));
        assert.equal(verifications, 1);
        assertInstalledConsent(repository.files, expected);
        assert.equal(repository.files.get("pnpm-lock.yaml"), entries.get("pnpm-lock.yaml"));
        assert.equal(repository.files.get("pnpm-workspace.yaml"), entries.get("pnpm-workspace.yaml"));
        const { dependencies } = JSON.parse(repository.files.get("apps/web/package.json"));
        assert.equal(dependencies.next, "16.5.2");
        assert.equal(dependencies["@opennextjs/cloudflare"], "1.20.20");
        const state = JSON.parse(repository.files.get(".egeria/state.json"));
        const sourceState = JSON.parse(entries.get(".egeria/state.json"));
        for (const identifier of ["builder-workspace-configuration", "builder-dependency-lockfile", "builder-web-package-next", "deployment-cloudflare-package"]) {
          assert.deepEqual(state.managedSurfaces.find(surface => surface.identifier === identifier),
            sourceState.managedSurfaces.find(surface => surface.identifier === identifier), identifier);
        }
        assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version, retainDeployment ? "0.9.1" : "0.13.1");
        assert.equal(repository.files.has("apps/web/src/configuration/public-build.ts"), !retainDeployment);
        assert.equal(repository.files.has("apps/web/src/configuration/document-metadata.ts"), !retainDeployment);
      }
    }
  }
});

test("environment jobs lifecycle refuses before repository adapters", async () => {
  const forbidden = () => { throw new Error("repository adapter must not run"); };
  for (const persistence of [false, true]) {
    const renderingContext = core.createApplicationEnvironmentRenderingContext(persistence, false, true);
    for (const operation of ["add", "remove"]) {
      const code = operation === "add" ? "CAPABILITY_ADDITION_UNSUPPORTED" : "CAPABILITY_REMOVAL_UNSUPPORTED";
      const common = { capability: "background-job-delivery", renderingContext, reader: { readText: forbidden }, git };
      const planned = await (operation === "add" ? core.planCapabilityAddition : core.planCapabilityRemoval)(common);
      assert.equal(planned.ok, false);
      assert.equal(planned.issues[0].code, code);
      const result = await (operation === "add" ? core.applyCapabilityAddition : core.applyCapabilityRemoval)({
        ...common, root, approvedPlanFingerprint: `sha256:${"a".repeat(64)}`,
        inspectWorktree: forbidden, writer: { write: forbidden }, verifier: { verifyInIsolatedCopy: forbidden },
      });
      assert.deepEqual(result, { ok: false, code, phase: "precondition", recovery: "not-required" });
    }
  }
});
