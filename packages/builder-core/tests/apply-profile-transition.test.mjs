import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  lstat,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { assertInstalledConsent, consentWitnesses, readConsentView, withRetainedConsentView } from "./helpers/analytics-consent-view.mjs";
import { createGenerationRenderingContext, packageVersionsFor, withCurrentDependencyPolicy } from "../dist/catalog/verified-package-versions.js";
import { currentLegacyDependencyPolicy, currentNextDependencyPolicy, currentParse5DependencyPolicy, retainedReleasedDependencyPolicy } from "../dist/generation/recipe-lockfile-versions.js";
import { createRecipeLockfileUrl, resolveRenderedRecipeLockfileVersion } from "../dist/generation/recipe-lockfiles.js";
const currentTransitionCohorts = [
  { label: "Current", generation: "current", portfolio: "0.12.0", site: "0.13.0", app: "0.3.0" },
];
const currentTransitionContexts = { current: withCurrentDependencyPolicy(createGenerationRenderingContext()) };
const currentSiteAppMigration = `transition-site-${currentTransitionCohorts[0].site.replaceAll(".", "-")}-to-app-${currentTransitionCohorts[0].app.replaceAll(".", "-")}`;

import { parseDocument } from "yaml";
import { bookingBrowserSpecificationPath, localizedFixtureGit, localizedNavigationPaths, observabilityTransportPaths, readArchivedGeneratedFixture, withPriorBookingBrowserSpecification, withPriorLocalizedNavigation, withPriorObservabilityTransport, withPriorRoutingSpecification, withPriorSiteDependencyPolicy } from "../../../tests/helpers/installed-fixture-ancestor.mjs";
import { createBuilderStateSurfaces } from "../dist/generation/builder-state-surfaces.js";
import { fingerprintJsonValue } from "../dist/ownership/fingerprint.js";
import {
  appTransitionVisualProject,
  appTransitionVisualBookingSettings,
  appTransitionVisualAnalyticsSettings,
} from "../dist/lifecycle/app-profile-transition.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const core = await import(pathToFileURL(resolve(packageRoot, "dist/index.js")));
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const root = "/generated/project";
const completedAt = "2026-08-23T15:00:00.000Z";
const git = Object.freeze({
  ok: true,
  identity: Object.freeze({
    root,
    revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/portfolio-to-site-transition",
    gitDirectory: "/generated/common/.git/worktrees/portfolio-to-site-transition",
    commonDirectory: "/generated/common/.git",
  }),
});
const baselinePaths = [
  "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-desktop-chromium-linux.png",
  "apps/web/tests/visual/home-visual.spec.ts-snapshots/home-mobile-chromium-linux.png",
];

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function bytes(value) {
  return typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
}

function decode(value) {
  return decoder.decode(value);
}

function sameBytes(left, right) {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

async function loadEntries(directory) {
  const entries = new Map();

  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolutePath = join(current, entry.name);

      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile()) {
        const path = relative(directory, absolutePath).split(sep).join("/");
        entries.set(path, new Uint8Array(await readFile(absolutePath)));
      }
    }
  }

  await visit(directory);
  return entries;
}

function snapshotFiles(files) {
  return [...files]
    .sort(([left], [right]) => compareText(left, right))
    .map(([path, content]) => [path, Buffer.from(content).toString("base64")]);
}

function createRepository(entries, options = {}) {
  const files = new Map(
    [...entries].map(([path, content]) => [path, new Uint8Array(content)]),
  );
  const writes = [];

  const repository = {
    files,
    writes,
    reader: {
      async readText(path) {
        if (options.throwOnRead === path) {
          throw new Error("private repository failure");
        }

        const content = files.get(path);
        if (content === undefined) {
          return { kind: "missing" };
        }

        try {
          return { kind: "file", content: decode(content) };
        } catch {
          return { kind: "error", code: "FILE_ENCODING_INVALID" };
        }
      },
      async readBytes(path) {
        const content = files.get(path);
        return content === undefined
          ? { kind: "missing" }
          : { kind: "file", content: new Uint8Array(content) };
      },
    },
    writer: {
      async write(changes) {
        const batch = writes.length + 1;
        if (options.throwBatch === batch) {
          throw new Error("private writer failure");
        }
        if (options.failBatch === batch) {
          return {
            ok: false,
            sourceChanged: options.failBatchSourceChanged ?? false,
          };
        }

        for (const change of changes) {
          const current = files.get(change.path);
          if (
            (change.expected.kind === "missing" && current !== undefined) ||
            (change.expected.kind === "file" &&
              (current === undefined ||
                !sameBytes(current, change.expected.content)))
          ) {
            return { ok: false, sourceChanged: false };
          }
        }

        for (const change of changes) {
          files.set(change.path, new Uint8Array(change.content));
        }
        writes.push(changes.map((change) => structuredClone(change)));
        await options.afterWrite?.({ batch, changes, files });
        return { ok: true };
      },
    },
  };

  return repository;
}

function successfulVerifier(calls, profile = "site") {
  return {
    prepareLockfile() {
      throw new Error("transition must not prepare a lockfile");
    },
    verifyInIsolatedCopy(receivedRoot) {
      calls.push(receivedRoot);
      return Promise.resolve({
        ok: true,
        value: { checks: profile === "app" ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks },
      });
    },
  };
}

async function invokeApply(repository, overrides = {}) {
  const worktreeInspections = [];
  const createTargetInspections = [];
  const expectedChangeInspections = [];
  const verifierCalls = [];
  let worktreeCall = 0;
  const result = await core.applyProfileTransition({
    root: overrides.root ?? root,
    toProfile: overrides.toProfile ?? "site",
    approvedPlanFingerprint:
      overrides.approvedPlanFingerprint ?? `sha256:${"0".repeat(64)}`,
    reader: repository.reader,
    writer: repository.writer,
    verifier: overrides.verifier ?? successfulVerifier(verifierCalls, overrides.toProfile),
    inspectWorktree:
      overrides.inspectWorktree ??
      ((input) => {
        worktreeInspections.push(input);
        worktreeCall += 1;
        return Promise.resolve(
          overrides.worktrees?.[worktreeCall - 1] ?? git,
        );
      }),
    inspectCreateTargets:
      overrides.inspectCreateTargets ??
      ((input) => {
        createTargetInspections.push(input);
        return Promise.resolve({ ok: true });
      }),
    inspectExpectedChanges:
      overrides.inspectExpectedChanges ??
      ((input) => {
        expectedChangeInspections.push(input);
        return Promise.resolve({ ok: true });
      }),
    constructState: overrides.constructState,
    now: overrides.now ?? (() => completedAt),
  });

  return {
    createTargetInspections,
    expectedChangeInspections,
    result,
    verifierCalls,
    worktreeInspections,
  };
}

function assertControlBytes(repository, expected) {
  for (const path of [
    ".egeria/project.yaml",
    ".egeria/state.json",
    ".egeria/migrations.jsonl",
  ]) {
    assert.deepEqual(repository.files.get(path), expected.get(path), path);
  }
}

function assertPersistenceControlBytes(repository, expected) {
  for (const path of [".egeria/state.json", ".egeria/migrations.jsonl"]) {
    assert.deepEqual(repository.files.get(path), expected.get(path), path);
  }
}

function assertUnchanged(repository, before) {
  assert.deepEqual(snapshotFiles(repository.files), before);
}

function assertExactChangedPaths(files, before, expectedPaths) {
  const beforeByPath = new Map(before);
  const after = snapshotFiles(files);
  const afterByPath = new Map(after);
  const paths = new Set([...beforeByPath.keys(), ...afterByPath.keys()]);
  assert.deepEqual(
    [...paths]
      .filter((path) => beforeByPath.get(path) !== afterByPath.get(path))
      .sort(compareText),
    expectedPaths,
  );
}

function assertSourceActionsMatchTarget(repository, plan, target) {
  for (const action of plan.actions) {
    assert.deepEqual(
      repository.files.get(action.path),
      target.get(action.path),
      action.path,
    );
  }
}

async function writeEntries(directory, entries) {
  for (const [path, content] of entries) {
    const absolutePath = join(directory, path);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content);
  }
}

async function withFileSystemRepository(entries, run) {
  const directory = await mkdtemp(
    join(tmpdir(), "egeria-profile-transition-executor-"),
  );
  try {
    await writeEntries(directory, entries);
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function assertFailure(result, expected) {
  assert.deepEqual(result, { ok: false, ...expected });
  assert.doesNotMatch(
    JSON.stringify(result),
    /private repository failure|private writer failure|refs\/heads|generated\/common/u,
  );
}

async function appTransitionSource(profile, subset = 0, generation = "current", renderingContext = currentTransitionContexts[generation]) {
  const rendered = await core.renderSkeleton({
    profile,
    ...appTransitionVisualProject,
    packageVersions: packageVersionsFor(renderingContext.catalogSnapshot),
    ...(subset & 1 ? { bookingCalendly: appTransitionVisualBookingSettings } : {}),
    ...(subset & 2 ? { multilingual: true } : {}),
    ...(subset & 4 ? { analytics: appTransitionVisualAnalyticsSettings } : {}),
  }, renderingContext);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  const files = new Map(rendered.value.files.map(({ path, content }) => [path, bytes(content)]));
  files.set("pnpm-lock.yaml", bytes(await readFile(createRecipeLockfileUrl(resolveRenderedRecipeLockfileVersion(rendered.value)))));
  files.set(".egeria/project.yaml", bytes(core.serializeProjectYaml(rendered.value.project)));
  files.set(".egeria/migrations.jsonl", bytes(""));
  const surfaces = core.materializeInstalledSurfaces({
    files, surfaces: [...rendered.value.surfaces, ...createBuilderStateSurfaces()],
  });
  assert.equal(surfaces.ok, true, JSON.stringify(surfaces));
  const state = {
    schemaVersion: "2.0.0", builderVersion: "0.0.0", projectSchemaVersion: "2.0.0",
    origin: { profile, recipeVersion: rendered.value.project.recipeVersion },
    installedCapabilities: core.createInstalledManifest(rendered.value.resolved),
    appliedMigrations: [], managedSurfaces: surfaces.value, ejections: [],
    compatibility: { node: "22.23.2", pnpm: "11.28.1", platformAdapter: "cloudflare-workers" },
    lastSuccessfulVerification: { kind: "generation", checks: [
      "contracts", "pre-state-inference", ...core.ordinaryGenerationVerificationChecks,
      "post-state-inference",
    ] },
  };
  files.set(".egeria/state.json", bytes(core.serializeStateJson(state)));
  assert.equal(core.parseStateJson(decode(files.get(".egeria/state.json"))).ok, true);
  return files;
}

async function approvedAppPlan(reader, inspection = git) {
  const result = await core.planProfileTransition({
    reader, git: inspection, toProfile: "app",
    inspectCreateTargets: async () => ({ ok: true }),
    inspectWorktree: async () => inspection,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

async function runAppTransition(repository, overrides = {}) {
  const plan = await approvedAppPlan(repository.reader);
  await overrides.afterPlan?.(repository);
  return invokeApply(repository, {
    ...overrides, toProfile: "app", approvedPlanFingerprint: overrides.approvedPlanFingerprint ?? plan.planFingerprint,
  });
}

test("app transitions refuse stale action, preserved, control and visual inputs before any side effect", async () => {
  for (const [profile, path, replacement] of [
    ["site", "apps/web/app/api/health/route.ts", "collision"],
    ["site", "pnpm-workspace.yaml", "drift"],
    ["site", "pnpm-lock.yaml", "drift"],
    ["site", "apps/web/content/en-CA/long-form/introduction.md", "---\ntitle: Changed\nsummary: Still valid\n---\nChanged prose.\n"],
    ["site", "apps/web/package.json", undefined],
    ["site", "apps/web/content/en-CA/site.yaml", "metadata: ["],
    ["site", baselinePaths[0], "changed PNG"],
    ["site", ".egeria/project.yaml", undefined],
  ]) {
    const repository = createRepository(await appTransitionSource(profile));
    let expected;
    const execution = await runAppTransition(repository, { afterPlan() {
      if (replacement !== undefined) repository.files.set(path, bytes(replacement));
      else repository.files.set(path, bytes(`${decode(repository.files.get(path))}\n`));
      expected = snapshotFiles(repository.files);
    } });
    assert.equal(execution.result.ok, false, path);
    assert.equal(execution.result.recovery, "not-required", path);
    assert.equal(execution.result.phase, "precondition", path);
    assert.deepEqual(repository.writes, [], path);
    assert.deepEqual(execution.verifierCalls, [], path);
    assertUnchanged(repository, expected);
  }
});

test("app transitions recheck every action kind and preserved bytes after plan recomputation", async () => {
  for (const path of [
    "apps/web/app/api/health/route.ts", "pnpm-workspace.yaml", "pnpm-lock.yaml",
    "apps/web/package.json", "apps/web/content/en-CA/site.yaml",
    "apps/web/content/en-CA/long-form/introduction.md", ".egeria/state.json",
  ]) {
    const repository = createRepository(await appTransitionSource("site"));
    let inspections = 0;
    let expected;
    const execution = await runAppTransition(repository, {
      async inspectWorktree() {
        inspections += 1;
        if (inspections === 4) {
          repository.files.set(path, bytes("late source mutation"));
          expected = snapshotFiles(repository.files);
        }
        return git;
      },
    });
    assert.equal(inspections, 4);
    assert.equal(execution.result.ok, false, path);
    assert.equal(execution.result.phase, "precondition");
    assert.equal(execution.result.recovery, "not-required");
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(execution.verifierCalls, []);
    assertUnchanged(repository, expected);
  }
});

test("app transitions refuse wrong approval, create eligibility and late Git changes without writes", async () => {
  for (const overrides of [
    { approvedPlanFingerprint: `sha256:${"0".repeat(64)}` },
    { inspectCreateTargets: async () => ({ ok: false, code: "CAPABILITY_ACTION_CONFLICT" }) },
    { inspectWorktree: (() => { let calls = 0; return async () => ++calls === 4
      ? { ok: true, identity: { ...git.identity, revision: "b".repeat(40) } } : git; })() },
  ]) {
    const repository = createRepository(await appTransitionSource("site"));
    const before = snapshotFiles(repository.files);
    const execution = await runAppTransition(repository, overrides);
    assert.equal(execution.result.ok, false);
    assert.equal(execution.result.recovery, "not-required");
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(execution.verifierCalls, []);
    assertUnchanged(repository, before);
  }
});

test("app transition failures retain the exact source and control prefix at every persistence boundary", async () => {
  const cases = [
    { name: "verifier exception", prefix: 1, phase: "verify", overrides: { verifier: { async verifyInIsolatedCopy() { throw new Error("private verifier detail"); } } } },
    { name: "clock exception", prefix: 1, phase: "persist-migration", overrides: { now: () => { throw new Error("private clock detail"); } } },
    { name: "project writer exception", prefix: 1, phase: "persist-project", writer: { throwBatch: 2 } },
    { name: "migration writer exception", prefix: 2, phase: "persist-migration", writer: { throwBatch: 3 } },
    { name: "state writer exception", prefix: 3, phase: "persist-state", writer: { throwBatch: 4 } },
    { name: "verification rejection", prefix: 1, phase: "verify", overrides: { verifier: { async verifyInIsolatedCopy() { return { ok: false, issues: [] }; } } } },
    { name: "missing Worker receipt", prefix: 1, phase: "verify", overrides: { verifier: successfulVerifier([]) } },
    { name: "invalid migration", prefix: 1, phase: "persist-migration", overrides: { now: () => "invalid" } },
    { name: "project write", prefix: 1, phase: "persist-project", writer: { failBatch: 2 } },
    { name: "migration write", prefix: 2, phase: "persist-migration", writer: { failBatch: 3 } },
    { name: "state write", prefix: 3, phase: "persist-state", writer: { failBatch: 4 } },
    { name: "state construction", prefix: 3, phase: "persist-state", overrides: { constructState: () => undefined } },
    { name: "project reread", prefix: 2, phase: "persist-project", readFailure: [2, ".egeria/project.yaml", "bytes"] },
    { name: "migration reread", prefix: 3, phase: "persist-migration", readFailure: [3, ".egeria/migrations.jsonl", "text"] },
    { name: "state reread", prefix: 4, phase: "post-state", readFailure: [4, ".egeria/state.json", "text"] },
    { name: "pending inference", prefix: 1, phase: "re-infer", readFailure: [1, "apps/web/app/api/health/route.ts", "text"] },
    { name: "final Git diff", prefix: 4, phase: "final-diff", overrides: { inspectExpectedChanges: async () => ({ ok: false, code: "GIT_WORKTREE_CHANGED" }) } },
  ];
  for (const entry of cases) {
    const source = await appTransitionSource("site", 7);
    const repository = createRepository(source, entry.writer);
    if (entry.readFailure) {
      const [batch, path, mode] = entry.readFailure;
      const method = mode === "bytes" ? "readBytes" : "readText";
      const read = repository.reader[method];
      repository.reader[method] = async value => repository.writes.length === batch && value === path
        ? { kind: "error", code: "FILE_READ_FAILED" } : read(value);
    }
    const execution = await runAppTransition(repository, entry.overrides);
    assert.equal(execution.result.ok, false, entry.name);
    assert.equal(execution.result.phase, entry.phase, entry.name);
    assert.equal(execution.result.recovery, "inspect-worktree", entry.name);
    assert.equal(repository.writes.length, entry.prefix, entry.name);
    const retained = new Map(source);
    for (const change of repository.writes.flat()) retained.set(change.path, change.content);
    assert.deepEqual(snapshotFiles(repository.files), snapshotFiles(retained), entry.name);
    assert.equal(repository.writes[0].some(({ path }) => path.startsWith(".egeria/")), false);
  }
});

test("app transition exact rereads reject changed preserved files both before persistence and at final diff", async () => {
  for (const phase of ["re-infer", "final-diff"]) {
    const path = "apps/web/content/en-CA/long-form/introduction.md";
    const source = await appTransitionSource("site");
    const corrupted = bytes("retained concurrent change");
    const repository = createRepository(source, {
      afterWrite({ batch, files }) { if (phase === "re-infer" && batch === 1) files.set(path, corrupted); },
    });
    const execution = await runAppTransition(repository, phase === "final-diff" ? {
      async inspectExpectedChanges() { repository.files.set(path, corrupted); return { ok: true }; },
    } : {});
    assert.equal(execution.result.ok, false);
    assert.equal(execution.result.phase, phase);
    assert.equal(execution.result.recovery, "inspect-worktree");
    assert.deepEqual(repository.files.get(path), corrupted);
    assert.equal(repository.writes.length, phase === "re-infer" ? 1 : 4);
    if (phase === "re-infer") assertControlBytes(repository, source);
  }
});

test("site app execution preserves customized UI, locale values and unrelated package members", async () => {
  const source = await appTransitionSource("site", 7);
  const manifestPath = "apps/web/package.json";
  const manifest = JSON.parse(decode(source.get(manifestPath)));
  manifest.description = "Retained package metadata";
  manifest.scripts.custom = "node --version";
  source.set(manifestPath, bytes(JSON.stringify(manifest)));
  const uiPath = "apps/web/src/presentation/content-page.tsx";
  source.set(uiPath, bytes(`${decode(source.get(uiPath))}\n// Application customization.\n`));
  const localePath = "apps/web/content/fr-CA/localized-content.yaml";
  source.set(localePath, bytes(`${decode(source.get(localePath))}\n# Application locale comment.\n`));
  const repository = createRepository(source);
  const execution = await runAppTransition(repository);
  assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
  const merged = JSON.parse(decode(repository.files.get(manifestPath)));
  assert.equal(merged.description, manifest.description);
  assert.equal(merged.scripts.custom, manifest.scripts.custom);
  assert.deepEqual(repository.files.get(uiPath), source.get(uiPath));
  assert.deepEqual(repository.files.get(localePath), source.get(localePath));
});

test("site-to-app preserves the installed Calendly browser specification and authored locale copy", async () => {
  const fresh = await appTransitionSource("site", 3);
  const prior = await withPriorBookingBrowserSpecification(fresh);
  const path = bookingBrowserSpecificationPath;
  assert.notDeepEqual(fresh.get(path), prior.get(path));
  for (const source of [fresh, prior]) {
    const localeCopy = [
      ["apps/web/content/en-CA/booking-calendly.yaml", "Booking at this studio is paused for the season."],
      ["apps/web/content/fr-CA/booking-calendly.yaml", "Les rendez-vous en ligne sont suspendus pour cet atelier !"],
    ];
    for (const [localePath, value] of localeCopy) {
      const previous = decode(source.get(localePath));
      const edited = previous.replace(/^unavailable: [^\n]+$/mu, () => `unavailable: ${JSON.stringify(value)}`);
      assert.notEqual(previous, edited);
      source.set(localePath, bytes(edited));
    }
    const declaration = JSON.parse(decode(source.get(".egeria/state.json"))).managedSurfaces
      .find(surface => surface.path === path);
    const repository = createRepository(source);
    const plan = await approvedAppPlan(repository.reader);
    assert.ok(plan.dispositions.some(entry => entry.path === path && entry.kind === "preserve-file"));
    const execution = await runAppTransition(repository);
    assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
    assert.deepEqual(execution.verifierCalls, [root]);
    assert.deepEqual(repository.files.get(path), source.get(path));
    for (const [localePath] of localeCopy) assert.deepEqual(repository.files.get(localePath), source.get(localePath));
    const state = JSON.parse(decode(repository.files.get(".egeria/state.json")));
    assert.deepEqual(state.managedSurfaces.find(surface => surface.path === path), declaration);
    const snapshot = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
    assert.equal(snapshot.value.renderingContext.retainBookingBrowserSpecification === true, source === prior);
  }
});

test("app execution retains actual atomic-writer prefixes for every transformation action kind", async () => {
  for (const kind of ["create-file", "replace-file", "merge-json"]) {
    const source = await appTransitionSource("site");
    await withFileSystemRepository(source, async directory => {
      const identity = { ...git.identity, root: directory };
      const inspection = { ok: true, identity };
      const reader = core.createFileSystemRepositoryReader(directory);
      const plan = await approvedAppPlan(reader, inspection);
      const cut = plan.actions.findIndex((action, index) => index > 0 && action.kind === kind);
      assert.ok(cut > 0, kind);
      const stoppedPath = plan.actions[cut].path;
      const atomic = core.createFileSystemProfileTransitionWriter(directory, {
        async beforeCommit(path) { if (path === stoppedPath) throw new Error("synthetic commit interruption"); },
      });
      let supplied;
      let verifications = 0;
      const result = await core.applyProfileTransition({
        root: directory, toProfile: "app", approvedPlanFingerprint: plan.planFingerprint,
        writer: { async write(changes) { supplied = changes; return atomic.write(changes); } },
        verifier: { async verifyInIsolatedCopy() { verifications += 1; throw new Error("must not verify a prefix"); } },
        inspectWorktree: async () => inspection,
        inspectCreateTargets: async () => ({ ok: true }),
      });
      assertFailure(result, { code: "PROFILE_TRANSITION_TRANSFORM_FAILED", phase: "transform", recovery: "inspect-worktree" });
      assert.equal(verifications, 0);
      const expected = new Map(source);
      for (const change of supplied.slice(0, cut)) expected.set(change.path, change.content);
      const retained = await loadEntries(directory);
      const temporaryPaths = [...retained.keys()].filter(path => path.includes(".egeria-profile-transition-"));
      // A newly created parent retains the interrupted temporary file; an
      // existing parent permits the unchanged writer's identity-checked cleanup.
      const createdParent = dirname(stoppedPath) !== "." && ![...expected.keys()].some(path => path.startsWith(`${dirname(stoppedPath)}/`));
      assert.equal(temporaryPaths.length, createdParent ? 1 : 0, kind);
      if (createdParent) {
        assert.equal(dirname(temporaryPaths[0]), dirname(stoppedPath));
        assert.deepEqual(retained.get(temporaryPaths[0]), supplied[cut].content);
        expected.set(temporaryPaths[0], supplied[cut].content);
      }
      assert.deepEqual(snapshotFiles(retained), snapshotFiles(expected), kind);
    });
  }
});

test("app transitions execute in real linked worktrees through production Git and filesystem boundaries", async () => {
  const execute = promisify(execFile);
  for (const profile of ["site"]) {
    for (const subset of [0, 7]) {
      const owner = await realpath(await mkdtemp(join(tmpdir(), "egeria-app-transition-linked-")));
      try {
        const source = await appTransitionSource(profile, subset);
        const checkout = join(owner, "source");
        const worktree = join(owner, "transition");
        await mkdir(checkout);
        await writeEntries(checkout, source);
        const environment = {
          PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(owner, "absent-global-config"), GIT_TERMINAL_PROMPT: "0",
        };
        const gitCommand = arguments_ => execute("git", arguments_, { cwd: checkout, env: environment });
        await gitCommand(["init", "--initial-branch=main"]);
        await gitCommand(["add", "."]);
        await gitCommand(["-c", "user.name=Synthetic Verification", "-c", "user.email=verification@example.invalid",
          "-c", "commit.gpgsign=false", "commit", "-m", "Synthetic transition source"]);
        await gitCommand(["worktree", "add", "-b", "app-transition", worktree]);
        const inspection = await core.inspectGitWorktree({ root: worktree });
        assert.equal(inspection.ok, true, JSON.stringify(inspection));
        const planned = await core.planProfileTransition({
          reader: core.createFileSystemRepositoryReader(worktree), git: inspection, toProfile: "app",
        });
        assert.equal(planned.ok, true, JSON.stringify(planned));
        const calls = [];
        const result = await core.applyProfileTransition({
          root: worktree, toProfile: "app", approvedPlanFingerprint: planned.value.planFingerprint,
          verifier: successfulVerifier(calls, "app"), now: () => completedAt,
        });
        assert.equal(result.ok, true, `${profile}/${subset}: ${JSON.stringify(result)}`);
        assert.deepEqual(calls, [worktree]);
        assert.equal(result.value.baseRevision, inspection.identity.revision);
        const state = core.parseStateJson(await readFile(join(worktree, ".egeria/state.json"), "utf8"));
        assert.equal(state.ok, true);
        assert.deepEqual(state.value.appliedMigrations, [result.value.migration]);
        assert.equal((await execute("git", ["rev-parse", "HEAD"], { cwd: worktree, env: environment })).stdout.trim(), inspection.identity.revision);
        assert.equal((await gitCommand(["status", "--porcelain"])).stdout, "");
      } finally {
        await rm(owner, { recursive: true, force: true });
      }
    }
  }
});

test("an archived site needs a new approval for fresh health and retains the installed dependency policy", async () => {
  const repository = createRepository(await readArchivedGeneratedFixture("site"));
  const approval = "sha256:4b114a2c355311bfb3258c6152876dca8e1edd89912c18ca9f104376d96dafc2";
  assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-lock.yaml")), "sha256:041c4684a58db5b9e12753ce9f132fd02623cd0d8c87fc6d9a27b9d18a35a6ae");
  const recipes = core.profileRecipes.splice(0);
  try {
    const replanned = await approvedAppPlan(repository.reader);
    assert.notEqual(replanned.planFingerprint, approval);
    const before = snapshotFiles(repository.files);
    const stale = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: approval });
    assertFailure(stale.result, { code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(stale.verifierCalls, []);
    assert.deepEqual(repository.writes, []);
    assertUnchanged(repository, before);

    const execution = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: replanned.planFingerprint });
    assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
    const manifest = JSON.parse(decode(repository.files.get("apps/web/package.json")));
    assert.equal(manifest.devDependencies.vitest, "5.0.3");
    assert.equal(manifest.devDependencies["@egeria-systems/standards"], "0.1.0");
    assert.equal(manifest.scripts.typecheck, "next typegen && tsc --noEmit");
    assert.equal(manifest.dependencies.next, "16.4.5");
    const state = core.parseStateJson(decode(repository.files.get(".egeria/state.json")));
    assert.equal(state.ok, true);
    assert.deepEqual(state.value.origin, { profile: "app", recipeVersion: "0.3.0" });
    assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-lock.yaml")), "sha256:17988722d44ecb809a7d73d7eb553b33f422596f7089ab9ee04900242260c10f");
    assert.deepEqual(execution.verifierCalls, [root]);
    assert.deepEqual(repository.writes.slice(-2).map(batch => batch.map(({ path }) => path)), [
      [".egeria/migrations.jsonl"], [".egeria/state.json"],
    ]);
    const fresh = new URL("../../../fixtures/generated/app-0.3.0-next-16.5.2/", import.meta.url);
    const historicalHealth = await readArchivedGeneratedFixture("app");
    for (const path of [
      "apps/web/app/api/health/route.ts",
      "apps/web/src/application/health.ts",
      "apps/web/src/composition/server-health.ts",
      "apps/web/src/delivery/health-route.ts",
      "apps/web/tests/integration/health-worker.test.ts",
      "apps/web/tests/unit/health-route.test.ts",
    ]) {
      const expected = new Uint8Array(await readFile(new URL(path, fresh)));
      assert.deepEqual(repository.files.get(path), expected, path);
      assert.notDeepEqual(repository.files.get(path), historicalHealth.get(path), path);
      assert.equal(state.value.managedSurfaces.find(surface => surface.path === path)?.fingerprint, core.fingerprintFileContent(expected), path);
    }
  } finally {
    core.profileRecipes.push(...recipes);
  }
});

test("archived site approval refuses changed state bytes and a fresh dependency target before effects", async () => {
  const original = await readArchivedGeneratedFixture("site");
  const approval = (await approvedAppPlan(createRepository(original).reader)).planFingerprint;
  const changed = new Map(original);
  changed.set(".egeria/state.json", bytes(decode(original.get(".egeria/state.json")) + "\n"));
  const fresh = await loadEntries(resolve(packageRoot, "../../fixtures/generated/site-0.13.0-next-16.5.2"));
  for (const source of [changed, fresh]) {
    const repository = createRepository(source);
    const replanned = await approvedAppPlan(repository.reader);
    assert.notEqual(replanned.planFingerprint, approval);
    const refused = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: approval });
    assertFailure(refused.result, { code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(refused.verifierCalls, []);
    assert.deepEqual(repository.writes, []);
    assertUnchanged(repository, snapshotFiles(source));
    if (source === fresh) {
      assert.equal(core.fingerprintFileContent(source.get("pnpm-lock.yaml")), "sha256:a90efb466180d4832e2e4805372cb392355caa3f6183797a0fe77ca4436e13f1");
      const applied = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: replanned.planFingerprint });
      assert.equal(applied.result.ok, true, JSON.stringify(applied.result));
      assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-lock.yaml")), "sha256:edb8b063a7e79047af489a1c74bc3fbc2bb8af1f3e341f7da738e5c2ea1e918f");
    }
  }
});

test("site-to-app preserves the preceding released semver policy and refuses a fresh approval", async () => {
  const source = await loadEntries(resolve(packageRoot, "../../fixtures/generated/site-0.13.0-next-16.5.2"));
  const freshApproval = (await approvedAppPlan(createRepository(source).reader)).planFingerprint;
  const prior = await core.renderSkeleton({
    profile: "site", ...appTransitionVisualProject, packageVersions: core.verifiedCapabilityPackageVersions,
  }, { ...createGenerationRenderingContext(), retainDependencyPolicy: retainedReleasedDependencyPolicy });
  assert.equal(prior.ok, true, JSON.stringify(prior.issues));
  const workspace = prior.value.files.find(({ path }) => path === "pnpm-workspace.yaml").content;
  const lock = new Uint8Array(await readFile(new URL(
    "../lockfiles/web-recipe-site-0.13.0-next-16.4.5/pnpm-lock.standards-0.3.0-semver-6.3.1-7.8.5.yaml", import.meta.url,
  )));
  const workspaceFingerprint = core.fingerprintFileContent(workspace);
  const lockFingerprint = core.fingerprintFileContent(lock);
  assert.equal(workspaceFingerprint, "sha256:baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a");
  assert.equal(lockFingerprint, "sha256:c4963934406dafcc0524b61e7af415b3f21ffddf4884a21df72006b8a5e4f053");
  const parsed = core.parseStateJson(decode(source.get(".egeria/state.json")));
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const state = parsed.value;
  const manifest = JSON.parse(decode(source.get("apps/web/package.json")));
  manifest.dependencies.next = "16.4.5";
  manifest.dependencies["@opennextjs/cloudflare"] = "1.20.12";
  source.set("apps/web/package.json", bytes(`${JSON.stringify(manifest, null, 2)}\n`));
  source.set("pnpm-workspace.yaml", workspace);
  source.set("pnpm-lock.yaml", lock);
  source.set(".egeria/state.json", bytes(core.serializeStateJson({
    ...state,
    installedCapabilities: state.installedCapabilities.map(capability => capability.identifier === "deployment-cloudflare" ? { ...capability, version: "0.13.0" } : capability),
    managedSurfaces: state.managedSurfaces.map(surface => {
      if (surface.identifier === "builder-web-package-next") return { ...surface, fingerprint: fingerprintJsonValue("16.4.5") };
      if (surface.identifier === "deployment-cloudflare-package") return { ...surface, fingerprint: fingerprintJsonValue("1.20.12") };
      if (surface.path === "pnpm-workspace.yaml") return { ...surface, fingerprint: workspaceFingerprint };
      if (surface.path === "pnpm-lock.yaml") return { ...surface, fingerprint: lockFingerprint };
      return surface;
    }),
  })));
  const repository = createRepository(source);
  const previousApproval = (await approvedAppPlan(repository.reader)).planFingerprint;
  assert.notEqual(previousApproval, freshApproval);
  const stale = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: freshApproval });
  assertFailure(stale.result, { code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
  assert.deepEqual(stale.verifierCalls, []);
  assert.deepEqual(repository.writes, []);
  assertUnchanged(repository, snapshotFiles(source));

  const applied = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: previousApproval });
  assert.equal(applied.result.ok, true, JSON.stringify(applied.result));
  assert.deepEqual(applied.verifierCalls, [root]);
  assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-workspace.yaml")), "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123");
  assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-lock.yaml")), "sha256:158665a26fa72aeddbabf694f7bd7ab3d996f1af088383850e13ba178485ebb1");
  assert.deepEqual(repository.writes.at(-1).map(({ path }) => path), [".egeria/state.json"]);
});

test("site transition projects the owned typecheck and preserves application-owned manifest members", async () => {
  const fresh = await loadEntries(resolve(packageRoot, "../../fixtures/generated/site-0.13.0-next-16.5.2"));
  const legacy = await readArchivedGeneratedFixture("site");
  for (const [source, packageVersion, expectedTypecheck] of [
    [legacy, "0.1.0", "next typegen && tsc --noEmit"],
    [fresh, "0.3.0", "next typegen && tsc --noEmit && node scripts/check-application-boundaries.mjs"],
  ]) {
    const repository = createRepository(source);
    const manifestPath = "apps/web/package.json";
    const manifest = JSON.parse(decode(repository.files.get(manifestPath)));
    manifest.description = "Application-owned site metadata";
    manifest.scripts.custom = "node custom-script.mjs";
    repository.files.set(manifestPath, bytes(JSON.stringify(manifest) + "\n"));
    const planned = await approvedAppPlan(repository.reader);
    const execution = await invokeApply(repository, { toProfile: "app", approvedPlanFingerprint: planned.planFingerprint });
    assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
    const result = JSON.parse(decode(repository.files.get(manifestPath)));
    assert.equal(result.devDependencies["@egeria-systems/standards"], packageVersion);
    assert.equal(result.scripts.typecheck, expectedTypecheck);
    assert.equal(result.description, manifest.description);
    assert.equal(result.scripts.custom, manifest.scripts.custom);
    assert.deepEqual(repository.writes.slice(-2).map(batch => batch.map(({ path }) => path)), [
      [".egeria/migrations.jsonl"], [".egeria/state.json"],
    ]);
    const snapshot = await core.readVerifiedProjectSnapshot(repository.reader);
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
    const inference = await core.inferRepository({ reader: snapshot.value.reader, catalog: snapshot.value.catalog });
    assert.ok(inference.capabilities.every(({ category }) => category === "confirmed"));
  }
});

test("site transition replays both installed localized approvals and the current view requires its own approval", async () => {
  const current = await loadEntries(resolve(packageRoot,
    "../../fixtures/generated/site-multilingual-0.13.0-next-16.5.2-multilingual-0.1.1"));
  const previousDependencies = await withPriorSiteDependencyPolicy(current);
  const archived = await readArchivedGeneratedFixture("site-multilingual");
  const earlier = withPriorRoutingSpecification(
    await withPriorLocalizedNavigation(await withPriorObservabilityTransport(previousDependencies)), archived,
  );
  const sources = [
    [archived, "sha256:633e79e0c7b47fafefcc94110b3344b7a0aa15ba1fe12aba50d0abe15c12b5ac"],
    [earlier, "sha256:304ddcd12ebdefa1899a949091ae589274b2e225b5a85879ba6e5ede9ed6b4a1"],
  ];
  const catalogs = ["en-CA", "fr-CA"].map(locale => `apps/web/content/${locale}/localized-content.yaml`);
  for (const [source, previousApproval] of [...sources, [current, sources[1][1]]]) {
    const repository = createRepository(source);
    const checked = await approvedAppPlan(repository.reader, localizedFixtureGit);
    assert.equal(checked.planFingerprint === previousApproval, source !== current);
    for (const path of catalogs) {
      assert.equal(checked.dispositions.find(disposition => disposition.path === path)?.kind, "preserve-file");
    }
    const execution = {
      root: localizedFixtureGit.identity.root,
      toProfile: "app",
      inspectWorktree: async () => localizedFixtureGit,
    };
    const customized = createRepository(source);
    const [commentedPath] = catalogs;
    customized.files.set(commentedPath, bytes(decode(source.get(commentedPath)) + "\n# Keep this authored catalog.\n"));
    const commented = await approvedAppPlan(customized.reader, localizedFixtureGit);
    assert.notEqual(commented.planFingerprint, checked.planFingerprint);
    const commentedInput = snapshotFiles(customized.files);
    const refused = await invokeApply(customized, { ...execution, approvedPlanFingerprint: checked.planFingerprint });
    assertFailure(refused.result, { code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(refused.verifierCalls, []);
    assert.deepEqual(customized.writes, []);
    assertUnchanged(customized, commentedInput);

    const editedCatalogs = new Map();
    for (const [path, label] of [[catalogs[0], "Custom home"], [catalogs[1], "Accueil personnalisé"]]) {
      const document = parseDocument(decode(source.get(path)));
      document.setIn(["navigation", 0, "label"], label);
      const authored = bytes(document.toString() + "\n# Keep this authored catalog.\n");
      customized.files.set(path, authored);
      editedCatalogs.set(path, authored);
    }
    const edited = await approvedAppPlan(customized.reader, localizedFixtureGit);
    assert.notEqual(edited.planFingerprint, commented.planFingerprint);
    for (const path of catalogs) {
      assert.equal(edited.dispositions.find(disposition => disposition.path === path)?.kind, "preserve-file");
    }

    if (source === current) {
      const stale = await invokeApply(repository, { ...execution, approvedPlanFingerprint: previousApproval });
      assertFailure(stale.result, { code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
      assert.deepEqual(stale.verifierCalls, []);
      assert.deepEqual(repository.writes, []);
      assertUnchanged(repository, snapshotFiles(source));
    }
    for (const [target, approval, expectedCatalogs] of [
      [repository, source === current ? checked.planFingerprint : previousApproval, source],
      [customized, edited.planFingerprint, editedCatalogs],
    ]) {
      const applied = await invokeApply(target, { ...execution, approvedPlanFingerprint: approval });
      assert.equal(applied.result.ok, true, JSON.stringify(applied.result));
      assert.deepEqual(applied.verifierCalls, [execution.root]);
      const state = core.parseStateJson(decode(target.files.get(".egeria/state.json")));
      assert.equal(state.ok, true);
      for (const path of catalogs) {
        assert.deepEqual(target.files.get(path), expectedCatalogs.get(path), path);
        assert.equal(target.writes.flat().some(change => change.path === path), false, path);
      }
      for (const path of [...localizedNavigationPaths, ...observabilityTransportPaths]) {
        assert.deepEqual(target.files.get(path), source.get(path), path);
        assert.equal(state.value.managedSurfaces.find(surface => surface.path === path).fingerprint,
          core.fingerprintFileContent(source.get(path)), path);
      }
      assert.deepEqual(target.writes.slice(-2).map(batch => batch.map(({ path }) => path)), [
        [".egeria/migrations.jsonl"], [".egeria/state.json"],
      ]);
    }
  }
});

for (const [label, installed, declared] of [
  ["retired state and declaration", "16.4.1", "16.4.1"],
  ["retired state with current declaration", "16.4.1", "16.4.5"],
  ["current state with retired declaration", "16.4.5", "16.4.1"],
]) {
  test(`site-to-app planning and application refuse ${label} before effects`, async () => {
    const source = await readArchivedGeneratedFixture("site");
    const state = JSON.parse(decode(source.get(".egeria/state.json")));
    const nextSurface = state.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next");
    const manifest = JSON.parse(decode(source.get("apps/web/package.json")));
    assert.equal(nextSurface.fingerprint, fingerprintJsonValue("16.4.5"));
    assert.equal(manifest.dependencies.next, "16.4.5");
    if (installed !== "16.4.5") {
      nextSurface.fingerprint = fingerprintJsonValue(installed);
      source.set(".egeria/state.json", bytes(core.serializeStateJson(state)));
    }
    if (declared !== "16.4.5") {
      manifest.dependencies.next = declared;
      source.set("apps/web/package.json", bytes(`${JSON.stringify(manifest)}\n`));
    }
    const repository = createRepository(source);
    const plan = await core.planProfileTransition({
      reader: repository.reader, git, toProfile: "app",
      inspectCreateTargets: async () => ({ ok: true }),
      inspectWorktree: async () => git,
    });
    const dependencyCalls = [];
    const execution = await invokeApply(repository, {
      toProfile: "app",
      // Exercise apply with an approval if planning unexpectedly succeeds.
      approvedPlanFingerprint: plan.ok ? plan.value.planFingerprint : undefined,
      verifier: {
        prepareLockfile() {
          dependencyCalls.push("prepare-lockfile");
          throw new Error("refused transition must not resolve dependencies");
        },
        async verifyInIsolatedCopy() {
          dependencyCalls.push("verify");
          return { ok: true, value: { checks: core.appGenerationVerificationChecks } };
        },
      },
    });
    assert.equal(plan.ok, false, JSON.stringify({
      planned: plan.ok, applied: execution.result.ok, dependencies: dependencyCalls,
      writeBatches: repository.writes.length,
    }));
    assert.equal(plan.issues[0]?.code, "PROJECT_STATE_INCOMPATIBLE");
    assertFailure(execution.result, { code: "PROJECT_STATE_INCOMPATIBLE", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(dependencyCalls, []);
    assert.deepEqual(repository.writes, []);
    assertUnchanged(repository, snapshotFiles(source));
  });
}

for (const profile of ["portfolio", "site"]) {
  for (let subset = 0; subset < 8; subset += 1) {
    const name = profile === "portfolio"
      ? `app transition refuses unapproved portfolio optional subset ${subset} before effects`
      : `app transition executes site optional subset ${subset} with state-last persistence`;
    test(name, async () => {
      const source = await appTransitionSource(profile, subset);
      const repository = createRepository(source);
      if (profile === "portfolio") {
        const execution = await invokeApply(repository, { toProfile: "app" });
        assertFailure(execution.result, { code: "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED", phase: "precondition", recovery: "not-required" });
        assert.deepEqual(execution.verifierCalls, []);
        assert.deepEqual(repository.writes, []);
        assert.deepEqual(snapshotFiles(repository.files), snapshotFiles(source));
        return;
      }
      const plan = await approvedAppPlan(repository.reader);
      const execution = await invokeApply(repository, {
        toProfile: "app", approvedPlanFingerprint: plan.planFingerprint,
        verifier: {
          prepareLockfile() { throw new Error("must not resolve a new graph"); },
          async verifyInIsolatedCopy(receivedRoot) {
            assert.equal(receivedRoot, root);
            assertControlBytes(repository, source);
            assert.equal(repository.writes.length, 1);
            return { ok: true, value: { checks: core.appGenerationVerificationChecks } };
          },
        },
      });
      assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
      assert.equal(execution.result.value.status, "verified-final-diff-approval-required");
      assert.equal(execution.result.value.migration, currentSiteAppMigration);
      assert.deepEqual(execution.result.value.verificationChecks, core.appProfileTransitionVerificationChecks);
      assert.deepEqual(repository.writes.map(batch => batch.map(({ path }) => path)), [
        plan.actions.map(({ path }) => path),
        [".egeria/project.yaml"], [".egeria/migrations.jsonl"], [".egeria/state.json"],
      ]);
      assertExactChangedPaths(repository.files, snapshotFiles(source), execution.result.value.changedPaths);
      for (const { path, kind } of plan.dispositions) {
        assert.notEqual(kind, "delete-file");
        if (kind === "preserve-file") assert.deepEqual(repository.files.get(path), source.get(path), path);
      }
      const project = core.parseProjectYaml(decode(repository.files.get(".egeria/project.yaml")));
      const previousProject = core.parseProjectYaml(decode(source.get(".egeria/project.yaml")));
      assert.equal(project.ok, true);
      assert.equal(project.value.originProfile, "app");
      assert.equal(project.value.recipeVersion, "0.3.0");
      assert.deepEqual(project.value.capabilitySettings, previousProject.value.capabilitySettings);
      const manifest = JSON.parse(decode(repository.files.get("apps/web/package.json")));
      assert.equal(manifest.dependencies.effect, "4.0.0-rc.112");
      assert.equal(manifest.dependencies.next, "16.5.2");
      assert.equal(manifest.devDependencies.vitest, "5.0.3");
      assert.equal(manifest.scripts["test:integration:cloudflare"], "vitest run --config vitest.cloudflare.config.ts");
      assert.deepEqual(repository.files.get("pnpm-lock.yaml"), bytes(await readFile(resolve(packageRoot, "lockfiles/web-recipe-app-0.3.0-next-16.5.2/pnpm-lock.standards-0.3.0-glob-15.0.5-ws-8.23.4-js-yaml-4.3.3.yaml"))));
      const state = core.parseStateJson(decode(repository.files.get(".egeria/state.json")));
      const migrations = core.parseMigrationLog(decode(repository.files.get(".egeria/migrations.jsonl")));
      assert.equal(state.ok, true, JSON.stringify(state));
      assert.equal(migrations.ok, true);
      assert.equal(migrations.value.length, 1);
      assert.deepEqual(state.value.origin, { profile: "app", recipeVersion: "0.3.0" });
      assert.deepEqual(state.value.appliedMigrations, [execution.result.value.migration]);
      assert.equal(state.value.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version, "0.11.0");
      assert.deepEqual(state.value.ejections, []);
      assert.deepEqual(state.value.lastSuccessfulVerification.checks, core.appProfileTransitionPersistedVerificationChecks);
      const catalog = core.createCapabilityCatalogSnapshot(core.verifiedCapabilityPackageVersions, currentTransitionContexts.current.catalogSnapshot);
      assert.equal(catalog.ok, true);
      const inferred = await core.inferRepository({ reader: repository.reader, catalog: catalog.value });
      assert.ok(inferred.capabilities.every(({ category }) => category === "confirmed"));
      assert.ok(inferred.surfaces.every(({ status }) => status === "confirmed" || status === "application-owned"));
    });
  }
}

const consentRuntimePath = "apps/web/src/integrations/analytics/analytics-runtime.ts";

test("site-to-app preserves its installed deployment, consent bytes and Next graph", async () => {
  for (const [retainDeployment, dependencyPolicy, expectedLockfile, expectedSourceWorkspace, expectedWorkspace] of [
    [false, currentParse5DependencyPolicy, "pnpm-lock.standards-0.3.0-parse5-8.1.1-minimatch-11.0.10.yaml", "sha256:3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c", "sha256:d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233"],
    [true, currentParse5DependencyPolicy, "pnpm-lock.standards-0.1.0-parse5-8.1.1-minimatch-11.0.10.yaml", "sha256:3fd482858ee28ca1565b827e2a4d1af14dfb29d15e2fd983829685fa9088d99c", "sha256:d9b199d4e980e1ad150b90816d83d522b94262836ab7c90355497b99e882a233"],
    [false, currentNextDependencyPolicy, "pnpm-lock.standards-0.3.0.yaml", "sha256:fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd", "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9"],
    [true, currentNextDependencyPolicy, "pnpm-lock.standards-0.1.0.yaml", "sha256:fcec036dc18f4434cbac3c67cab447c5ea77fbbd51abffe6f280436bb75b3cdd", "sha256:9b0063929dc958e1c09a7679522563bba6a7906f446519a9e252320a37dd2bb9"],
    [false, "vite-8.2.6", "pnpm-lock.standards-0.3.0-vite-8.2.6.yaml", "sha256:8c62153f4d7430007c41edfbc44ec62ea4a956005ab7998b89a88cd4d073e5ba", "sha256:3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db"],
    [true, "vite-8.2.6", "pnpm-lock.standards-0.1.0-vite-8.2.6.yaml", "sha256:8c62153f4d7430007c41edfbc44ec62ea4a956005ab7998b89a88cd4d073e5ba", "sha256:3fd3d609479e563c2d4c89d8d68116fdf26ceea513aa6668b94e227e2f54d5db"],
    [false, undefined, "pnpm-lock.standards-0.3.0.yaml", "sha256:d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8", "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf"],
    [true, undefined, "pnpm-lock.yaml", "sha256:baa7d94a88e5323d66d2c18c436998ef460a5aa4198e15442ad66dba03a11f8a", "sha256:af684c1555b404eb0aca527dc5817bad7dee3bb3ec23608da13ae4f4fa0a2123"],
    [true, currentLegacyDependencyPolicy, "pnpm-lock.standards-0.1.0-semver-6.3.2-7.8.6.yaml", "sha256:d097d110b44bec686458044948803c214fe2e93bdd8d07d0f31e655037bf50a8", "sha256:16499b0f4ab01c9a51a3a6fd36fae1aa49af25039a0cda1350a17ce959a2bedf"],
  ]) {
    const retainedContext = createGenerationRenderingContext(false, false, false, undefined, retainDeployment);
    const usesCurrentNext = dependencyPolicy === currentNextDependencyPolicy || dependencyPolicy === currentParse5DependencyPolicy;
    const context = usesCurrentNext ? { ...withCurrentDependencyPolicy(retainedContext), retainDependencyPolicy: dependencyPolicy }
      : { ...retainedContext, ...(dependencyPolicy === undefined ? {} : { retainDependencyPolicy: dependencyPolicy }) };
    const generated = await appTransitionSource("site", 6, "current", context);
    const expectedNext = usesCurrentNext ? "16.5.2" : "16.4.5";
    const sourceLock = bytes(await readFile(resolve(packageRoot, "lockfiles/web-recipe-site-0.13.0-next-" + expectedNext + "/" + expectedLockfile)));
    assert.deepEqual(generated.get("pnpm-lock.yaml"), sourceLock);
    assert.equal(core.fingerprintFileContent(generated.get("pnpm-workspace.yaml")), expectedSourceWorkspace);
    for (const view of ["preSession", "session", "withdrawal", "authoredNotices", "cookieJarAssertions"]) {
      const source = view === "cookieJarAssertions" ? new Map(generated) : await withRetainedConsentView(generated, view);
      const localeNotices = new Map([
        ["apps/web/content/en-CA/analytics.yaml", "Analytics is paused for this project."],
        ["apps/web/content/fr-CA/analytics.yaml", "La mesure d’audience est suspendue pour ce projet."],
      ]);
      for (const [path, notice] of localeNotices) {
        const before = decode(source.get(path));
        const authored = before.replace(/^collectionDisabledNotice: [^\n]+$/mu, () => `collectionDisabledNotice: ${JSON.stringify(notice)}`);
        assert.notEqual(authored, before, path);
        source.set(path, bytes(authored));
      }
      const uiPath = "apps/web/src/presentation/content-page.tsx";
      source.set(uiPath, bytes(decode(source.get(uiPath)) + "\n// Application customization.\n"));
      const oldState = JSON.parse(decode(source.get(".egeria/state.json")));
      const repository = createRepository(source);
      const plan = await approvedAppPlan(repository.reader);
      for (const witness of consentWitnesses) assert.ok(plan.dispositions.some(({ path, kind }) => path === witness.path && kind === "preserve-file"), witness.path);
      const execution = await runAppTransition(repository);
      assert.equal(execution.result.ok, true, JSON.stringify(execution.result));
      assertInstalledConsent(repository.files, await readConsentView(view));
      for (const path of localeNotices.keys()) assert.deepEqual(repository.files.get(path), source.get(path), path);
      assert.deepEqual(repository.files.get(uiPath), source.get(uiPath));
      const dependencies = JSON.parse(decode(repository.files.get("apps/web/package.json"))).dependencies;
      const next = dependencies.next;
      assert.equal(next, expectedNext);
      assert.equal(dependencies["@opennextjs/cloudflare"], usesCurrentNext ? "1.20.20" : "1.20.12");
      assert.deepEqual(repository.files.get("pnpm-lock.yaml"), bytes(await readFile(resolve(packageRoot,
        `lockfiles/web-recipe-app-0.3.0-next-${next}/${expectedLockfile}`))));
      assert.equal(core.fingerprintFileContent(repository.files.get("pnpm-workspace.yaml")), expectedWorkspace);
      const state = JSON.parse(decode(repository.files.get(".egeria/state.json")));
      for (const surfacePath of ["apps/web/next.config.ts", "apps/web/scripts/check-application-environment.mjs", "apps/web/src/configuration/public-build.ts", "apps/web/src/configuration/document-metadata.ts"]) {
        assert.deepEqual(repository.files.get(surfacePath), source.get(surfacePath), surfacePath);
      }
      assert.equal(state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version,
        retainDeployment ? (usesCurrentNext ? "0.9.1" : "0.9.0") : (usesCurrentNext ? "0.13.1" : "0.13.0"));
      assert.deepEqual(state.managedSurfaces.find(({ path }) => path === consentRuntimePath),
        oldState.managedSurfaces.find(({ path }) => path === consentRuntimePath));
      for (const identifier of ["builder-web-package-next", "deployment-cloudflare-package"]) {
        assert.deepEqual(state.managedSurfaces.find(surface => surface.identifier === identifier),
          oldState.managedSurfaces.find(surface => surface.identifier === identifier), identifier);
      }
      assert.equal(state.managedSurfaces.find(surface => surface.identifier === "builder-workspace-configuration").fingerprint, expectedWorkspace);
      assert.equal(state.managedSurfaces.find(surface => surface.identifier === "builder-dependency-lockfile").fingerprint,
        core.fingerprintFileContent(repository.files.get("pnpm-lock.yaml")));
      for (const path of ["apps/web/src/configuration/public-build.ts", "apps/web/src/configuration/document-metadata.ts"]) {
        assert.equal(repository.files.has(path), !retainDeployment);
      }
    }
  }
});

test("portfolio execution refuses unadmitted retained and fresh visual inputs before writes", async () => {
  const sources = [
    await readArchivedGeneratedFixture("portfolio"),
    await appTransitionSource("portfolio"),
    await withRetainedConsentView(await appTransitionSource("portfolio", 4), "session"),
    await appTransitionSource("portfolio", 4),
  ];
  for (const source of sources) {
    const repository = createRepository(source);
    const result = await core.applyProfileTransition({
      root: git.identity.root,
      toProfile: "app",
      approvedPlanFingerprint: `sha256:${"0".repeat(64)}`,
      reader: repository.reader,
      writer: repository.writer,
      inspectWorktree: async () => git,
      inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() { throw new Error("unadmitted transition must not verify"); } },
    });
    assertFailure(result, { code: "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(repository.files, source);
  }
});

test("unapproved current site and mixed controls refuse before any write", async () => {
  const cases = [
    { generation: "current", profile: "site", code: "PROFILE_TRANSITION_PLAN_APPROVAL_INVALID" },
    { generation: "current", profile: "site", missingHelper: "deployment-document-metadata", code: "PROJECT_STATE_INCOMPATIBLE" },
    { generation: "current", profile: "portfolio", stateRecipe: "0.11.3", code: "PROJECT_STATE_INCOMPATIBLE" },
    { generation: "current", profile: "site", stateRecipe: "0.12.3", code: "PROJECT_STATE_INCOMPATIBLE" },
    { generation: "current", profile: "portfolio", stateRecipe: "9.9.9", code: "PROJECT_STATE_INCOMPATIBLE" },
    { generation: "current", profile: "site", stateRecipe: "9.9.9", code: "PROJECT_STATE_INCOMPATIBLE" },
  ];
  for (const entry of cases) {
    const source = await appTransitionSource(entry.profile, 0, entry.generation);
    if (entry.stateRecipe || entry.missingHelper) {
      const state = JSON.parse(decode(source.get(".egeria/state.json")));
      if (entry.stateRecipe) state.origin.recipeVersion = entry.stateRecipe;
      if (entry.missingHelper) state.managedSurfaces = state.managedSurfaces.filter(({ identifier }) => identifier !== entry.missingHelper);
      source.set(".egeria/state.json", bytes(JSON.stringify(state)));
    }
    const repository = createRepository(source);
    const result = await core.applyProfileTransition({
      root: git.identity.root, toProfile: "app", approvedPlanFingerprint: "sha256:" + "0".repeat(64),
      reader: repository.reader, writer: repository.writer,
      inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }),
      verifier: { async verifyInIsolatedCopy() { throw new Error("refused transition must not verify"); } },
    });
    assertFailure(result, { code: entry.code, phase: "precondition", recovery: "not-required" });
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(repository.files, source);
  }
});

test("retired portfolio controls invalidate approved transitions before effects", async () => {
  for (const name of ["portfolio-0.11.3", "portfolio-calendly-0.11.3", "portfolio-email-0.11.3"]) {
    const source = await appTransitionSource("site");
    const repository = createRepository(source);
    const plan = await approvedAppPlan(repository.reader);
    const control = JSON.parse(await readFile(resolve(packageRoot, `tests/fixtures/retired-recipes/${name}.json`), "utf8"));
    repository.files.set(".egeria/project.yaml", bytes(control.projectYaml));
    repository.files.set(".egeria/state.json", bytes(JSON.stringify(control.variants.committed.state)));
    const before = snapshotFiles(repository.files);
    const execution = await invokeApply(repository, {
      toProfile: "app", approvedPlanFingerprint: plan.planFingerprint,
      verifier: {
        prepareLockfile() { throw new Error("retired transition must not resolve dependencies"); },
        async verifyInIsolatedCopy() { throw new Error("retired transition must not verify"); },
      },
    });
    assertFailure(execution.result, { code: "PROJECT_STATE_INCOMPATIBLE", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(repository.writes, []);
    assertExactChangedPaths(repository.files, before, []);
  }
});

test("portfolio optional subsets refuse unproved first-viewport changes before effects", async () => {
  for (let subset = 0; subset < 8; subset += 1) {
    const source = await appTransitionSource("portfolio", subset);
    const path = `apps/web/content/en-CA/${subset & 2 ? "localized-content" : "site"}.yaml`;
    const document = parseDocument(decode(source.get(path)));
    document.setIn([...(subset & 2 ? ["pages", "home"] : ["home"]), "sections", 0, "content", "heading"], "Changed first viewport");
    source.set(path, bytes(document.toString()));
    const repository = createRepository(source);
    const before = snapshotFiles(repository.files);
    const execution = await invokeApply(repository, { toProfile: "app" });
    assertFailure(execution.result, { code: "PROFILE_TRANSITION_VISUAL_EVIDENCE_REQUIRED", phase: "precondition", recovery: "not-required" });
    assert.deepEqual(repository.writes, []);
    assert.deepEqual(execution.verifierCalls, []);
    assertUnchanged(repository, before);
  }
});

test("app transition retains the full persisted prefix on post-state disagreement", async () => {
  for (const subject of ["migration", "state"]) {
    const source = await appTransitionSource("site");
    let changedPath;
    let changedBytes;
    const repository = createRepository(source, {
      afterWrite({ batch, files }) {
        if (batch !== 4) return;
        changedPath = subject === "migration" ? ".egeria/migrations.jsonl" : ".egeria/state.json";
        changedBytes = subject === "migration"
          ? bytes(decode(files.get(changedPath)).replace(completedAt, "2026-08-23T15:00:00.001Z"))
          : bytes(core.serializeStateJson({
              ...JSON.parse(decode(files.get(changedPath))),
              ejections: ["apps/web/content/en-CA/site.yaml"],
            }));
        files.set(changedPath, changedBytes);
      },
    });
    const execution = await runAppTransition(repository);
    assertFailure(execution.result, {
      code: "PROFILE_TRANSITION_POST_STATE_FAILED",
      phase: "post-state",
      recovery: "inspect-worktree",
    });
    assert.equal(repository.writes.length, 4);
    const expected = new Map(source);
    for (const change of repository.writes.flat()) expected.set(change.path, change.content);
    expected.set(changedPath, changedBytes);
    assert.deepEqual(snapshotFiles(repository.files), snapshotFiles(expected));
    const migration = core.parseMigrationLog(decode(repository.files.get(".egeria/migrations.jsonl")));
    assert.equal(migration.ok, true);
    assert.ok(migration.value.some(({ identifier }) => identifier === currentSiteAppMigration));
  }
});

test("filesystem-backed app transition rejects an ancestor swap during an exact-byte read", async (context) => {
  const outside = await mkdtemp(join(tmpdir(), "egeria-app-transition-exact-read-outside-"));
  context.after(() => rm(outside, { recursive: true, force: true }));
  await withFileSystemRepository(await appTransitionSource("site"), async directory => {
    const inspection = { ok: true, identity: { ...git.identity, root: directory } };
    const plan = await approvedAppPlan(core.createFileSystemRepositoryReader(directory), inspection);
    const controlDirectory = join(directory, ".egeria");
    const movedControlDirectory = join(directory, ".egeria-original");
    let swapped = false;
    const result = await core.applyProfileTransition({
      root: directory, toProfile: "app", approvedPlanFingerprint: plan.planFingerprint,
      verifier: successfulVerifier([], "app"),
      inspectWorktree: async () => inspection,
      inspectCreateTargets: async () => ({ ok: true }),
      inspectExpectedChanges: async () => ({ ok: true }),
      afterExactFileRead: async path => {
        if (!swapped && path === ".egeria/project.yaml") {
          swapped = true;
          await rename(controlDirectory, movedControlDirectory);
          await symlink(outside, controlDirectory);
        }
      },
    });
    assert.equal(swapped, true);
    assertFailure(result, {
      code: "PROFILE_TRANSITION_REINFERENCE_FAILED",
      phase: "re-infer",
      recovery: "inspect-worktree",
    });
    assert.deepEqual(await readdir(outside), []);
    const migration = core.parseMigrationLog(await readFile(join(movedControlDirectory, "migrations.jsonl"), "utf8"));
    assert.equal(migration.ok, true);
    assert.equal(migration.value.some(({ identifier }) => identifier === currentSiteAppMigration), false);
  });
});
