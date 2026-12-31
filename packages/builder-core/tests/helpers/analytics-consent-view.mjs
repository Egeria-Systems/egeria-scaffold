import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../../dist/index.js";
import { createFileSystemCapabilityAdditionWriter } from "../../dist/lifecycle/capability-addition-writer.js";
import { createFileSystemCapabilityRemovalWriter } from "../../dist/lifecycle/capability-removal-writer.js";
import { generatedFixtureContracts } from "../../../../scripts/verify-generated-skeletons.mjs";
import { bookingBrowserSpecificationPath, contactBrowserSpecificationPath, localizedNavigationPaths, observabilityTransportPaths, priorPresentationPaths, readArchivedGeneratedFixture, routingSpecificationPath, withPriorBookingBrowserSpecification, withPriorContactBrowserSpecification, withPriorFixturePresentation, withPriorLocalizedNavigation, withPriorObservabilityTransport, withPriorRoutingSpecification } from "../../../../tests/helpers/installed-fixture-ancestor.mjs";

const repository = new URL("../../../../", import.meta.url);
const templates = new URL("../../templates/analytics/application-environments/", import.meta.url);
const statePath = ".egeria/state.json";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Independent fingerprints for the retained and fresh five-file views.
export const consentWitnesses = [
  { id: "analytics-runtime", path: "apps/web/src/integrations/analytics/analytics-runtime.ts",
    preSession: "sha256:3dd7170ac3d7e58bc8d6d1cee9fa91c1e7bd4fbbd89b656958f0f750a940f2d2",
    session: "sha256:34877e6b0fe8a5b9f3c54ef1cf3f60f2edc38e49ccdf081282a09bc2bf068ebb",
    withdrawal: "sha256:269223bdd18e103e57ff49a3f6dcd5b8a5c33da26ca6c722646cd2251c290ad3" },
  { id: "analytics-consent-control", path: "apps/web/src/integrations/analytics/analytics-consent.tsx",
    preSession: "sha256:118bd3ff9e957d61606be15d9d26b11ccc85978aeaf21ee789f5f3dcdf153d44",
    session: "sha256:9bfe634222501f80462e95397f5bbc6bb9f4f3a0d95f9f3da0a487a92ab0f5e0",
    withdrawal: "sha256:9bfe634222501f80462e95397f5bbc6bb9f4f3a0d95f9f3da0a487a92ab0f5e0" },
  { id: "analytics-runtime-specification", path: "apps/web/tests/unit/analytics-runtime.test.ts",
    preSession: "sha256:2d8111516009ed376a5b92d76ea27c49af5df81a437d40fac9eb318494145935",
    session: "sha256:a7e01363fbda316107ec335d9d91f1ee6034d405feccdc35bf3b75788403bb6b",
    withdrawal: "sha256:d9f8fed9f9072007a61fd40142bcf9db183b68e664f6993ca20c003faaa0cbca" },
  { id: "analytics-consent-component-specification", path: "apps/web/tests/component/analytics-consent.test.tsx",
    preSession: "sha256:40eee3323e4fca5ff60675b1a1d6abd661e594e040ff54703fc1b92936d3dbe1",
    session: "sha256:d0eac47052d66732dac31d8405793d66d82d9b4e695c670237034d910f019cdc",
    withdrawal: "sha256:d0eac47052d66732dac31d8405793d66d82d9b4e695c670237034d910f019cdc",
    authoredNotices: "sha256:e4fa3ae43f8d408e7d0d7214453f6c9bec6da67a40607dbbc3f1f93f99d6476f" },
  { id: "analytics-browser-specification", path: "apps/web/tests/e2e/analytics-consent.spec.ts",
    preSession: "sha256:ad6c1bfe450fe2c12d06ce1650495381e108eec0c1c61d996ef9594393811035",
    session: "sha256:95865e541192d280b6de84cf4c0f71791331d8b564368f96d64a7b6179a527d5",
    withdrawal: "sha256:95865e541192d280b6de84cf4c0f71791331d8b564368f96d64a7b6179a527d5",
    cookieJarAssertions: "sha256:2b93c34cfd43e06f8c3d360f964c1aed01e9e9d06d5ab1062c3f2c0d63baee87" },
];

export const consentComponentSpecification = "apps/web/tests/component/analytics-consent.test.tsx";

export async function readConsentView(view) {
  const files = new Map();
  for (const witness of consentWitnesses) {
    const withdrawalDirectory = witness.withdrawal === witness.session ? "consent-session/" : "consent-withdrawal/";
    const authoredNoticesDirectory = witness.authoredNotices === undefined ? withdrawalDirectory : "authored-notices/";
    const directories = {
      preSession: "",
      session: "consent-session/",
      withdrawal: withdrawalDirectory,
      authoredNotices: authoredNoticesDirectory,
      cookieJarAssertions: witness.cookieJarAssertions === undefined ? authoredNoticesDirectory : "cookie-jar-assertions/",
    };
    assert.ok(Object.hasOwn(directories, view), view);
    const bytes = await readFile(new URL(directories[view] + witness.path, templates));
    const authoredNotices = witness.authoredNotices ?? witness.withdrawal;
    const expected = view === "cookieJarAssertions" ? witness.cookieJarAssertions ?? authoredNotices
      : view === "authoredNotices" ? authoredNotices : witness[view];
    assert.equal("sha256:" + digest(bytes), expected, witness.path);
    files.set(witness.path, bytes);
  }
  return files;
}

export function assertInstalledConsent(files, expected) {
  const state = JSON.parse(Buffer.from(files.get(statePath)).toString());
  for (const { id, path } of consentWitnesses) {
    const declarations = state.managedSurfaces.filter(s => s.identifier === id || s.path === path);
    if (expected === undefined) {
      assert.equal(files.has(path), false, path);
      assert.deepEqual(declarations, [], path);
      continue;
    }
    const source = expected.get(path);
    assert.deepEqual(Buffer.from(files.get(path)), source, path);
    assert.deepEqual(declarations, [{
      identifier: id, path, ownership: "managed", owner: { kind: "capability", identifier: "analytics" },
      fingerprintTarget: { kind: "file" }, mergeStrategy: "replace-file", fingerprint: "sha256:" + digest(source),
    }], path);
  }
}

// Install the exact old sources and declarations on otherwise unchanged fixture inputs.
export async function withRetainedConsentView(files, view) {
  assert.ok(["preSession", "session", "withdrawal", "authoredNotices"].includes(view), view);
  const restored = new Map(files);
  const state = JSON.parse(Buffer.from(files.get(statePath)).toString());
  const text = typeof files.get(statePath) === "string";
  for (const [path, bytes] of await readConsentView(view)) {
    assert.ok(files.has(path), path);
    restored.set(path, text ? bytes.toString() : new Uint8Array(bytes));
    state.managedSurfaces.find(surface => surface.path === path).fingerprint = "sha256:" + digest(bytes);
  }
  const stateSource = JSON.stringify(state, null, 2) + "\n";
  restored.set(statePath, text ? stateSource : new TextEncoder().encode(stateSource));
  return restored;
}

async function priorConsentFixture(testContext, identifier) {
  const fixed = generatedFixtureContracts.find(contract => contract.identifier === identifier);
  const original = fileURLToPath(new URL(fixed.relativeRoot + "/", repository));
  const root = await mkdtemp(join(tmpdir(), "egeria-installed-consent-"));
  testContext.after(() => rm(root, { recursive: true, force: true }));
  await cp(original, root, { recursive: true });
  const currentPatch = "patches/glob-unbundled-entries.patch";
  const boundaryRunner = "apps/web/scripts/check-application-boundaries.mjs";
  await rm(join(root, currentPatch));
  if (identifier === "app-all-optional-integrations") await rm(join(root, boundaryRunner));
  const dirents = await readdir(root, { recursive: true, withFileTypes: true });
  const paths = dirents.filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/")).sort();
  const files = new Map(await Promise.all(paths.map(async path => [path, await readFile(join(root, path))])));
  const priorPresentation = await withPriorFixturePresentation(files, identifier);
  const priorConsent = await withRetainedConsentView(priorPresentation, "session");
  const priorNavigation = await withPriorLocalizedNavigation(priorConsent);
  const priorTransport = await withPriorObservabilityTransport(priorNavigation);
  const archived = await readArchivedGeneratedFixture(identifier);
  const priorRouting = withPriorRoutingSpecification(priorTransport, archived);
  const priorBooking = await withPriorBookingBrowserSpecification(priorRouting);
  const contactPaths = priorBooking.has(contactBrowserSpecificationPath) ? [contactBrowserSpecificationPath] : [];
  const restored = contactPaths.length === 0 ? priorBooking : await withPriorContactBrowserSpecification(priorBooking);
  const state = JSON.parse(Buffer.from(restored.get(statePath)).toString());
  const archivedState = JSON.parse(Buffer.from(archived.get(statePath)).toString());
  assert.deepEqual(Buffer.from(restored.get(bookingBrowserSpecificationPath)), Buffer.from(archived.get(bookingBrowserSpecificationPath)));
  assert.deepEqual(state.managedSurfaces.find(surface => surface.path === bookingBrowserSpecificationPath),
    archivedState.managedSurfaces.find(surface => surface.path === bookingBrowserSpecificationPath));
  const standards = state.installedCapabilities.find(({ identifier }) => identifier === "standards");
  standards.version = archivedState.installedCapabilities.find(({ identifier }) => identifier === "standards").version;
  // These historical approvals retained the public-build deployment descriptor.
  const deployment = state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare");
  assert.ok(deployment && ["0.13.0", "0.13.1"].includes(deployment.version), "deployment-cloudflare");
  deployment.version = "0.13.0";
  state.managedSurfaces = state.managedSurfaces.filter(surface => surface.path !== currentPatch && surface.path !== boundaryRunner);
  const dependencyPaths = ["pnpm-workspace.yaml", "pnpm-lock.yaml"];
  for (const path of dependencyPaths) {
    const content = archived.get(path);
    restored.set(path, content);
    state.managedSurfaces.find(surface => surface.path === path).fingerprint = "sha256:" + digest(content);
  }
  const healthPaths = identifier === "app-all-optional-integrations" ? [
    "apps/web/app/api/health/route.ts",
    "apps/web/src/application/health.ts",
    "apps/web/src/composition/server-health.ts",
    "apps/web/src/delivery/health-route.ts",
    "apps/web/tests/integration/health-worker.test.ts",
    "apps/web/tests/unit/health-route.test.ts",
  ] : [];
  const standardsPaths = ["apps/web/package.json", "apps/web/eslint.config.mjs"];
  for (const path of standardsPaths) restored.set(path, archived.get(path));
  for (const identifier of ["standards-package", "standards-eslint-configuration", "builder-web-typecheck-script",
    "builder-web-package-next", "deployment-cloudflare-package"]) {
    const current = state.managedSurfaces.findIndex(surface => surface.identifier === identifier);
    assert.ok(current >= 0);
    const previous = archivedState.managedSurfaces.find(surface => surface.identifier === identifier);
    assert.ok(previous);
    state.managedSurfaces[current] = previous;
  }
  for (const path of healthPaths) {
    const content = archived.get(path);
    const surface = archivedState.managedSurfaces.find(entry => entry.path === path);
    const slot = state.managedSurfaces.findIndex(entry => entry.path === path);
    assert.ok(content && surface && slot >= 0, path);
    assert.equal(surface.fingerprint, "sha256:" + digest(content), path);
    restored.set(path, content);
    state.managedSurfaces[slot] = surface;
  }
  restored.set(statePath, Buffer.from(JSON.stringify(state, null, 2) + "\n"));
  const inventory = paths.map(path => ({ path, fingerprint: digest(restored.get(path)) }));
  const fixtureDigests = {
    "app-all-optional-integrations": "779c690fe48863485623e9bca14dab7f795d4cf1bdda857818443186db7602d6",
    "site-public-integrations": "5e18a44417ebd5a433998894e60bb4c0b6356ff8ba1630205864dc6e44b2d68e",
  };
  assert.equal(digest(JSON.stringify(inventory)), fixtureDigests[identifier]);
  for (const path of [statePath, routingSpecificationPath, ...dependencyPaths, ...standardsPaths, ...healthPaths, ...localizedNavigationPaths,
    ...observabilityTransportPaths, bookingBrowserSpecificationPath, ...consentWitnesses.map(w => w.path), ...contactPaths, ...priorPresentationPaths]) {
    await writeFile(join(root, path), restored.get(path));
  }
  return { root, paths };
}

export async function assertPriorContactApproval(testContext, operation, git) {
  const add = operation === "add";
  const fixture = await priorConsentFixture(testContext, add ? "app-all-optional-integrations" : "site-public-integrations");
  const initial = add
    ? { approval: "sha256:438a496b3b443dd22d5272d52133bbc04bab2b275a9f193627661eebc4904c9e", body: "9ddc01bb428c2af36c70425d107a56c88f70b8cf950d5232c180a45c8388274b",
      changedPath: statePath, edit: "\n" }
    : { approval: "sha256:a4767336c424b16ec8d08ddea3740c945a87f964a3bfa8492cb23f9f3bc77325", body: "23fbae04daf05ca96f20cec74ec21f7419fafbed38d5b7a4be0a23bf9cefaa5e",
      currentApproval: "sha256:6f51fb10bf91c4af3768b9a3c2bab45e8ad45df300f3e5b4094812c4abe1b0e4",
      changedPath: "docs/contact-form-web3forms.md", edit: "\nLocal operator note.\n" };
  const plan = add ? core.planCapabilityAddition : core.planCapabilityRemoval;
  const apply = add ? core.applyCapabilityAddition : core.applyCapabilityRemoval;
  const reader = core.createFileSystemRepositoryReader(fixture.root);
  const common = { reader, git, capability: "contact-form-web3forms", inspectRepositoryInventory: async () => ({
    ok: true, value: { entries: fixture.paths.map(path => ({ path, kind: "file", source: "tracked" })), truncated: false },
  }) };
  const approved = await plan(common);
  assert.equal(approved.ok, true, JSON.stringify(approved.issues));
  const { planFingerprint, ...body } = approved.value;
  assert.equal(digest(JSON.stringify(body)), initial.body);
  if (!add) assert.equal(planFingerprint, initial.currentApproval);
  assert.notEqual(planFingerprint, initial.approval);
  const writer = add ? createFileSystemCapabilityAdditionWriter(fixture.root) : createFileSystemCapabilityRemovalWriter(fixture.root);
  const batches = [];
  let verifications = 0;
  const execution = { ...common, root: fixture.root, approvedPlanFingerprint: planFingerprint,
    inspectWorktree: async () => git, inspectCreateTargets: async () => ({ ok: true }), inspectExpectedChanges: async () => ({ ok: true }),
    writer: { async write(changes) { batches.push(changes.map(c => c.path)); return writer.write(changes); } },
    verifier: { async verifyInIsolatedCopy() {
      verifications++;
      assert.equal(await readFile(join(fixture.root, ".egeria/migrations.jsonl"), "utf8"), "");
      return { ok: true, value: { checks: add ? core.appGenerationVerificationChecks : core.ordinaryGenerationVerificationChecks } };
    } },
  };
  const before = new Map(await Promise.all(fixture.paths.map(async path => [path, await readFile(join(fixture.root, path))])));
  const refusedPriorApproval = await apply({ ...execution, approvedPlanFingerprint: initial.approval });
  assert.deepEqual(refusedPriorApproval, { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
  assert.deepEqual(batches, []);
  assert.equal(verifications, 0);
  for (const [path, bytes] of before) assert.deepEqual(await readFile(join(fixture.root, path)), bytes, path);
  const changedPath = join(fixture.root, initial.changedPath);
  const previous = await readFile(changedPath, "utf8");
  await writeFile(changedPath, previous + initial.edit);
  const changed = await plan(common);
  assert.equal(changed.ok, true, JSON.stringify(changed.issues));
  assert.notEqual(changed.value.planFingerprint, planFingerprint);
  const refused = await apply(execution);
  assert.deepEqual(refused, { ok: false, code: "CAPABILITY_PLAN_APPROVAL_INVALID", phase: "precondition", recovery: "not-required" });
  assert.deepEqual(batches, []);
  assert.equal(verifications, 0);

  await writeFile(changedPath, previous);
  const applied = await apply(execution);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(verifications, 1);
  assert.deepEqual(batches.slice(-2), [[".egeria/migrations.jsonl"], [statePath]]);
  const files = new Map(await Promise.all([statePath, ...consentWitnesses.map(w => w.path)].map(async path => [path, await readFile(join(fixture.root, path))])));
  assertInstalledConsent(files, await readConsentView("session"));
  const state = JSON.parse(files.get(statePath));
  assert.deepEqual(state.appliedMigrations, [operation + "-contact-form-web3forms-0-2-0"]);
  const contactPath = join(fixture.root, contactBrowserSpecificationPath);
  const declaration = state.managedSurfaces.find(surface => surface.path === contactBrowserSpecificationPath);
  if (add) {
    const expected = await readFile(new URL("packages/builder-core/templates/contact-form-web3forms/application-environments/authored-wording/" + contactBrowserSpecificationPath, repository));
    assert.deepEqual(await readFile(contactPath), expected);
    assert.equal(declaration?.fingerprint, core.fingerprintFileContent(expected));
  } else {
    await assert.rejects(readFile(contactPath), { code: "ENOENT" });
    assert.equal(declaration, undefined);
  }
  const snapshot = await core.readVerifiedProjectSnapshot(reader);
  assert.equal(snapshot.ok, true);
  const inferred = await core.inferRepository({ reader, catalog: snapshot.value.catalog });
  assert.ok(inferred.capabilities.every(c => c.category === "confirmed"));
}
