import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import * as core from "../../packages/builder-core/dist/index.js";
import { packageVersionsFor, withStandardsView } from "../../packages/builder-core/dist/catalog/verified-package-versions.js";
import { createRecipeLockfileUrl, installedRecipeLockfileVersion, resolveRenderedRecipeLockfileVersion } from "../../packages/builder-core/dist/generation/recipe-lockfiles.js";
import { generatedFixtureContracts } from "../../scripts/verify-generated-skeletons.mjs";

const repositoryRoot = new URL("../../", import.meta.url);
const archiveControls = new URL("tests/generated-fixtures/fixtures/installed-ancestor-controls/", repositoryRoot);
const starterStylesheetPath = "apps/web/app/globals.css";
const starterStylesheetFile = "starter-globals.css";
const webGuidePath = "apps/web/AGENTS.md";
const commonPresentationFixtures = {
  [starterStylesheetPath]: starterStylesheetFile,
  "apps/web/src/sections/section-registry.tsx": "starter-section-registry.tsx",
};
export const priorPresentationPaths = Object.freeze([...Object.keys(commonPresentationFixtures), webGuidePath]);
const fingerprint = bytes => createHash("sha256").update(bytes).digest("hex");
const codePointCompare = (left, right) => left < right ? -1 : left > right ? 1 : 0;

export const localizedNavigationPaths = [
  "apps/web/src/i18n/localized-content.ts",
  "apps/web/tests/unit/localized-content.test.ts",
];

export const routingSpecificationPath = "apps/web/tests/e2e/site-routing.spec.ts";

export const observabilityTransportPaths = [
  "apps/web/src/infrastructure/observability/server-reporter.ts",
  "apps/web/tests/unit/observability-environment.test.ts",
];

export const bookingBrowserSpecificationPath = "apps/web/tests/e2e/calendly-booking.spec.ts";
export const contactBrowserSpecificationPath = "apps/web/tests/e2e/web3forms-contact.spec.ts";

// Git identity used when the predecessor's approval fingerprints were captured.
export const localizedFixtureGit = Object.freeze({
  ok: true,
  identity: Object.freeze({
    root: "/private/localized-navigation-project",
    revision: "abcdef0123456789abcdef0123456789abcdef01",
    attachedRef: "refs/heads/localized-navigation-project",
    gitDirectory: "/private/localized-navigation-origin/.git/worktrees/localized-navigation-project",
    commonDirectory: "/private/localized-navigation-origin/.git",
  }),
});

function withEarlierFiles(files, replacements, ownership) {
  const statePath = ".egeria/state.json";
  const restored = new Map(files);
  const state = JSON.parse(Buffer.from(files.get(statePath)).toString());
  for (const [path, content] of replacements) {
    assert.ok(files.has(path), path);
    const declarations = state.managedSurfaces.filter(surface => surface.path === path);
    assert.equal(declarations.length, 1, path);
    assert.equal(declarations[0].ownership, ownership, path);
    declarations[0].fingerprint = core.fingerprintFileContent(content);
    restored.set(path, typeof files.get(path) === "string" ? content.toString() : new Uint8Array(content));
  }
  const stateSource = JSON.stringify(state, null, 2) + "\n";
  restored.set(statePath, typeof files.get(statePath) === "string" ? stateSource : new TextEncoder().encode(stateSource));
  return restored;
}

async function withEarlierSourceFiles(files, paths, templateDirectory, ownership) {
  const templates = new URL(templateDirectory, repositoryRoot);
  const replacements = await Promise.all(paths.map(async path => [path, await readFile(new URL(path, templates))]));
  return withEarlierFiles(files, replacements, ownership);
}

export async function withPriorFixturePresentation(files, identifier) {
  const sources = [...Object.entries(commonPresentationFixtures), [webGuidePath, `${identifier}-web-guide.md`]];
  const replacements = await Promise.all(sources.map(async ([path, source]) => [
    path, await readFile(new URL(source, archiveControls)),
  ]));
  return withEarlierFiles(files, replacements, "application-owned");
}

export async function withPriorContactBrowserSpecification(files) {
  const path = contactBrowserSpecificationPath;
  const content = await readFile(new URL(
    `packages/builder-core/templates/contact-form-web3forms/application-environments/${path}`, repositoryRoot,
  ));
  const archivedState = JSON.parse(await readFile(new URL(
    "tests/generated-fixtures/fixtures/installed-ancestor-controls/site-contact-form-state.json", repositoryRoot,
  ), "utf8"));
  const declarations = archivedState.managedSurfaces.filter(surface => surface.path === path || surface.identifier === "contact-browser-tests");
  assert.equal(declarations.length, 1);
  const [declaration] = declarations;
  assert.deepEqual(declaration, {
    identifier: "contact-browser-tests", path, owner: { kind: "capability", identifier: "contact-form-web3forms" },
    ownership: "application-owned", fingerprintTarget: { kind: "file" }, mergeStrategy: "replace-file",
    fingerprint: "sha256:a1c7df901de953aeb7a40c7591075374ee787cc53bb616a27e7a64b8ecd93fa2",
  });
  assert.equal(core.fingerprintFileContent(content), declaration.fingerprint);
  const restored = withEarlierFiles(files, [[path, content]], "application-owned");
  const restoredState = JSON.parse(Buffer.from(restored.get(".egeria/state.json")).toString("utf8"));
  assert.deepEqual(restoredState.managedSurfaces.find(surface => surface.path === path), declaration);
  return restored;
}

export async function withPriorSiteDependencyPolicy(files) {
  const fixture = generatedFixtureContracts.find(contract => contract.identifier === "site-multilingual");
  assert.ok(fixture);
  const policy = "glob-14.0.6-cross-spawn-7.1.0";
  const context = {
    ...withStandardsView(core.createApplicationEnvironmentRenderingContext(), "legacy"),
    retainDependencyPolicy: policy,
  };
  const rendered = await core.renderSkeleton({
    ...requestForFixture(fixture), packageVersions: packageVersionsFor(context.catalogSnapshot),
  }, context);
  assert.equal(rendered.ok, true, JSON.stringify(rendered.issues));
  const version = resolveRenderedRecipeLockfileVersion(rendered.value);
  assert.equal(version, "site-0.13.0-next-16.4.5-" + policy);
  const workspace = rendered.value.files.find(({ path }) => path === "pnpm-workspace.yaml")?.content;
  assert.ok(workspace);
  const archived = await readArchivedGeneratedFixture(fixture.identifier);
  const manifestPath = "apps/web/package.json";
  const statePath = ".egeria/state.json";
  const legacyState = JSON.parse(Buffer.from(archived.get(statePath)).toString("utf8"));
  const priorPresentation = await withPriorFixturePresentation(files, fixture.identifier);
  const withFiles = withEarlierFiles(priorPresentation, [
    ["pnpm-workspace.yaml", Buffer.from(workspace)],
    ["pnpm-lock.yaml", await readFile(createRecipeLockfileUrl(version))],
    ["apps/web/eslint.config.mjs", Buffer.from(archived.get("apps/web/eslint.config.mjs"))],
  ], "managed");
  withFiles.set(manifestPath, typeof files.get(manifestPath) === "string"
    ? Buffer.from(archived.get(manifestPath)).toString("utf8") : archived.get(manifestPath));
  const state = JSON.parse(Buffer.from(withFiles.get(statePath)).toString("utf8"));
  state.installedCapabilities.find(({ identifier }) => identifier === "standards").version =
    legacyState.installedCapabilities.find(({ identifier }) => identifier === "standards").version;
  state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare").version =
    context.catalogSnapshot.deploymentCloudflare;
  state.managedSurfaces.find(({ identifier }) => identifier === "standards-package").fingerprint =
    legacyState.managedSurfaces.find(({ identifier }) => identifier === "standards-package").fingerprint;
  state.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next").fingerprint =
    legacyState.managedSurfaces.find(({ identifier }) => identifier === "builder-web-package-next").fingerprint;
  state.managedSurfaces.find(({ identifier }) => identifier === "deployment-cloudflare-package").fingerprint =
    legacyState.managedSurfaces.find(({ identifier }) => identifier === "deployment-cloudflare-package").fingerprint;
  const stateSource = JSON.stringify(state, null, 2) + "\n";
  withFiles.set(statePath, typeof files.get(statePath) === "string" ? stateSource : new TextEncoder().encode(stateSource));
  return withFiles;
}

export function withPriorLocalizedNavigation(files) {
  return withEarlierSourceFiles(files, localizedNavigationPaths,
    "packages/builder-core/templates/multilingual/application-environments/public-content-and-routing/", "managed");
}

export function withPriorRoutingSpecification(files, archived) {
  const source = archived.get(routingSpecificationPath);
  assert.ok(source, routingSpecificationPath);
  const restored = withEarlierFiles(files, [[routingSpecificationPath, Buffer.from(source)]], "application-owned");
  const declarations = entries => JSON.parse(Buffer.from(entries.get(".egeria/state.json")).toString())
    .managedSurfaces.filter(surface => surface.path === routingSpecificationPath);
  assert.deepEqual(declarations(restored), declarations(archived), routingSpecificationPath);
  return restored;
}

export function withPriorObservabilityTransport(files) {
  return withEarlierSourceFiles(files, observabilityTransportPaths,
    "packages/builder-core/templates/common/application-environments/", "application-owned");
}

export async function withPriorBookingBrowserSpecification(files) {
  const template = new URL("packages/builder-core/templates/booking-calendly/application-environments/" +
    bookingBrowserSpecificationPath, repositoryRoot);
  const archivedState = JSON.parse(await readFile(new URL(
    "tests/generated-fixtures/fixtures/installed-ancestor-controls/portfolio-calendly-state.json",
    repositoryRoot,
  ), "utf8"));
  const declaration = archivedState.managedSurfaces.find(surface => surface.path === bookingBrowserSpecificationPath);
  assert.ok(declaration, bookingBrowserSpecificationPath);
  const restored = withEarlierFiles(files, [[bookingBrowserSpecificationPath, await readFile(template)]], "application-owned");
  const state = JSON.parse(Buffer.from(restored.get(".egeria/state.json")).toString());
  assert.deepEqual(state.managedSurfaces.find(surface => surface.path === bookingBrowserSpecificationPath), declaration);
  return restored;
}

const retainedFixtureDigests = Object.freeze({
  "portfolio": "8eb404916e43d7d3cfb6d2fc2c42c9a62cc2874f4f6690a976775bdf96b75cf4",
  "portfolio-calendly": "38887cc49a9782ed75327f9e1c95d05cc6c6ff99f986069a58249513c3302770",
  "site": "85aca4d30591100a04e16aef620655d4089d359fe0da146ae23cde138758ccb3",
  "site-multilingual": "28ddc8ea570a20fbed0f9679eb702248cc26db40305825057d61f59d62bd4e8e",
  "site-public-integrations": "c4272d9ad68eb7e53773edb6ae56084db05c6992e652a2d4f5c5775a863affa6",
  "app": "d2e36928bb5142c31a241d10c1239ccc182965fba2377d6edfb2daed429d5d5c",
  "app-all-optional-integrations": "b83cf9976c7ce24586719f26522dfc7a1b0577c2c6417c441b2d8313d85b70e5",
  "app-persistence": "174302b580953fd41ececd9e440b318c5b33c106af8e58d6b0f618fc618a0b85",
  "portfolio-email": "80a1fa553ee53436e721f9fadcc30aac790a5c0fb61aac38dba1534a7232264d",
  "app-persistence-email": "f27bad80efca9c2b1847b1121468ea374f4a2d07985ebad0411b6d7d9e1a0524",
  "site-contact-form": "fd8c3ee291bcacf958619b380bfa3c926049462fa39505b7a3f3f19dd3dc8ffb",
  "app-jobs": "bae3ec20b6597e06a3d63429e3fbc20db46b0a3cfaee5f32ac4f9f2bfe5c892e",
  "app-persistence-jobs-email": "4fcc2a241639c20849fb697906b4371b820024d56770fcb0274095c61053f3e8",
});

export function requestForFixture(fixture) {
  return {
    profile: fixture.profile, projectName: fixture.projectName, displayName: fixture.displayName,
    packageVersions: core.verifiedCapabilityPackageVersions,
    ...(fixture.expectedBookingCalendlyVersion ? { bookingCalendly: fixture.expectedCapabilitySettings["booking-calendly"] } : {}),
    ...(fixture.expectedAnalyticsVersion ? { analytics: fixture.expectedCapabilitySettings.analytics } : {}),
    ...(fixture.expectedMultilingualVersion ? { multilingual: true } : {}),
    ...(fixture.expectedApplicationPersistenceVersion ? { applicationPersistence: true } : {}),
    ...(fixture.expectedTransactionalEmailVersion ? { transactionalEmailResend: true } : {}),
    ...(fixture.expectedBackgroundJobVersion ? { backgroundJobDelivery: true } : {}),
    ...(fixture.expectedContactFormVersion ? { contactFormWeb3Forms: true } : {}),
  };
}

export async function readArchivedGeneratedFixture(identifier) {
  const fixture = generatedFixtureContracts.find(candidate => candidate.identifier === identifier);
  assert.ok(fixture, identifier);
  const root = new URL(fixture.relativeRoot + "/", repositoryRoot);
  const [project, state, migrations, webManifest, stylesheet] = await Promise.all([
    readFile(new URL(".egeria/project.yaml", root)),
    readFile(new URL(identifier + "-state.json", archiveControls)),
    readFile(new URL(".egeria/migrations.jsonl", root)),
    readFile(new URL(identifier + "-package.json", archiveControls), "utf8"),
    readFile(new URL(starterStylesheetFile, archiveControls)),
  ]);
  const installed = await core.readVerifiedProjectSnapshot(core.createInMemoryRepositoryReader({
    ".egeria/project.yaml": project.toString("utf8"),
    ".egeria/state.json": state.toString("utf8"),
    "apps/web/package.json": webManifest,
  }));
  assert.equal(installed.ok, true, JSON.stringify(installed.issues));
  const context = installed.value.renderingContext;
  const rendered = await core.renderSkeleton({
    ...requestForFixture(fixture), packageVersions: packageVersionsFor(context.catalogSnapshot),
  }, context);
  assert.equal(rendered.ok, true, JSON.stringify(rendered.issues));
  const installedState = core.installedStateSchema.parse(JSON.parse(state.toString("utf8")));
  const version = installedRecipeLockfileVersion(installedState);
  assert.ok(version, identifier);
  assert.equal(resolveRenderedRecipeLockfileVersion(rendered.value), version, identifier);
  assert.equal(Buffer.from(rendered.value.files.find(({ path }) => path === "apps/web/package.json").content).toString("utf8"), webManifest, identifier);
  const lock = await readFile(createRecipeLockfileUrl(version));

  const files = new Map();
  for (const { path, content } of [
    ...rendered.value.files,
    { path: ".egeria/project.yaml", content: project },
    { path: ".egeria/state.json", content: state },
    { path: ".egeria/migrations.jsonl", content: migrations },
    { path: "pnpm-lock.yaml", content: lock },
  ]) {
    assert.equal(files.has(path), false, path);
    files.set(path, new Uint8Array(content));
  }
  assert.ok(files.has(starterStylesheetPath), starterStylesheetPath);
  files.set(starterStylesheetPath, new Uint8Array(stylesheet));
  const ordered = [...files].sort(([left], [right]) => codePointCompare(left, right));
  const snapshot = ordered.map(([path, bytes]) => ({ path, fingerprint: fingerprint(bytes) }));
  assert.equal(fingerprint(JSON.stringify(snapshot)), retainedFixtureDigests[identifier], identifier);
  assert.equal(installedState.managedSurfaces.find(({ path }) => path === "pnpm-lock.yaml").fingerprint,
    core.fingerprintFileContent(lock), identifier);
  return new Map(ordered);
}
