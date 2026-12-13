import { z } from "zod";

import {
  capabilityDeliveryModeSchema,
  capabilityRemovalPolicySchema,
  capabilityStateClassificationsSchema,
  backgroundJobDeliveryVersions,
  deploymentViewForVersion,
  fingerprintTargetSchema,
  multilingualCapabilityVersion,
  standardsViewForVersion,
  surfaceOwnerSchema,
  surfaceOwnershipModeSchema,
} from "./capability.js";
import {
  appGenerationVerificationChecks,
  ordinaryGenerationVerificationChecks,
  persistenceGenerationVerificationChecks,
} from "./generation-verification.js";
import {
  fingerprintSchema,
  safeRelativePathSchema,
  semanticVersionSchema,
  stableIdentifierSchema,
} from "./identifiers.js";
import {
  applicationEnvironmentRecipeVersions,
  profileIdentifierSchema,
  profileRecipeVersionSchema,
} from "./profile.js";
import { addMergeTargetIssue } from "./surface-target.js";

function requireUniqueIdentifiers(
  values: readonly { identifier: string }[],
  context: z.RefinementCtx,
): void {
  const identifiers = values.map(({ identifier }) => identifier);

  if (new Set(identifiers).size !== identifiers.length) {
    context.addIssue({ code: "custom", message: "identifiers must be unique" });
  }
}

export const installedCapabilitySchema = z
  .strictObject({
    identifier: stableIdentifierSchema,
    version: semanticVersionSchema,
    deliveryMode: capabilityDeliveryModeSchema,
    stateClassifications: capabilityStateClassificationsSchema,
    removalPolicy: capabilityRemovalPolicySchema,
  })
  .readonly();

export const installedSurfaceSchema = z
  .strictObject({
    identifier: stableIdentifierSchema,
    owner: surfaceOwnerSchema,
    path: safeRelativePathSchema,
    ownership: surfaceOwnershipModeSchema,
    fingerprintTarget: fingerprintTargetSchema,
    mergeStrategy: z.enum(["replace-file", "json-property"]),
    fingerprint: fingerprintSchema,
  })
  .superRefine(addMergeTargetIssue)
  .readonly();

const currentVerificationChecks = [
  "contracts",
  "pre-state-inference",
  ...ordinaryGenerationVerificationChecks,
  "post-state-inference",
] as const;

const appVerificationChecks = [
  "contracts",
  "pre-state-inference",
  ...appGenerationVerificationChecks,
  "post-state-inference",
] as const;

const persistenceVerificationChecks = [
  "contracts",
  "pre-state-inference",
  ...persistenceGenerationVerificationChecks,
  "post-state-inference",
] as const;

export const capabilityAdditionPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...ordinaryGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const capabilityAdditionVerificationChecks = [
  ...capabilityAdditionPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const capabilityRemovalPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...ordinaryGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const capabilityRemovalVerificationChecks = [
  ...capabilityRemovalPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const appCapabilityAdditionPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...appGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const appCapabilityAdditionVerificationChecks = [
  ...appCapabilityAdditionPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const appCapabilityRemovalPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...appGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const appCapabilityRemovalVerificationChecks = [
  ...appCapabilityRemovalPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const persistenceCapabilityAdditionPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...persistenceGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const persistenceCapabilityAdditionVerificationChecks = [
  ...persistenceCapabilityAdditionPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const persistenceCapabilityRemovalPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...persistenceGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const persistenceCapabilityRemovalVerificationChecks = [
  ...persistenceCapabilityRemovalPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

export const appProfileTransitionPersistedVerificationChecks = [
  "contracts",
  "plan-approval",
  "pre-state-inference",
  ...appGenerationVerificationChecks,
  "post-change-inference",
] as const;

export const appProfileTransitionVerificationChecks = [
  ...appProfileTransitionPersistedVerificationChecks,
  "migration-record",
  "post-state-inference",
] as const;

function createLiteralTupleSchema<
  const Values extends readonly [string, ...string[]],
>(values: Values) {
  const literalSchemas = values.map((value) => z.literal(value)) as {
    [Index in keyof Values]: z.ZodLiteral<Values[Index]>;
  };

  return z.tuple(literalSchemas);
}

const currentVerificationChecksSchema = createLiteralTupleSchema(
  currentVerificationChecks,
).readonly();

const capabilityAdditionVerificationChecksSchema = z.union([
  createLiteralTupleSchema(capabilityAdditionPersistedVerificationChecks),
  createLiteralTupleSchema(appCapabilityAdditionPersistedVerificationChecks),
  createLiteralTupleSchema(persistenceCapabilityAdditionPersistedVerificationChecks),
]).readonly();

const capabilityRemovalVerificationChecksSchema = z.union([
  createLiteralTupleSchema(capabilityRemovalPersistedVerificationChecks),
  createLiteralTupleSchema(appCapabilityRemovalPersistedVerificationChecks),
  createLiteralTupleSchema(persistenceCapabilityRemovalPersistedVerificationChecks),
]).readonly();

const verificationChecksSchema = z
  .union([
    currentVerificationChecksSchema,
    createLiteralTupleSchema(appVerificationChecks),
    createLiteralTupleSchema(persistenceVerificationChecks),
  ])
  .readonly();

function hasExactChecks(
  actualChecks: readonly string[],
  expectedChecks: readonly string[],
): boolean {
  return (
    actualChecks.length === expectedChecks.length &&
    actualChecks.every((check, index) => check === expectedChecks[index])
  );
}

function validateStateVerification(
  state: Readonly<{
    schemaVersion: string;
    origin: Readonly<{ profile: string; recipeVersion: string }>;
    installedCapabilities: readonly InstalledCapability[];
    lastSuccessfulVerification: Readonly<{ kind: string; checks: readonly string[] }>;
  }>,
  context: z.RefinementCtx,
): void {
    const hasFoundation = state.installedCapabilities.some(({ identifier }) => identifier === "app-foundation");
    const hasPersistence = state.installedCapabilities.some(
      ({ identifier }) => identifier === "application-persistence",
    );
    const expectedChecks = state.lastSuccessfulVerification.kind === "capability-addition"
      ? hasPersistence ? persistenceCapabilityAdditionPersistedVerificationChecks
        : hasFoundation ? appCapabilityAdditionPersistedVerificationChecks : capabilityAdditionPersistedVerificationChecks
      : state.lastSuccessfulVerification.kind === "capability-removal"
        ? hasPersistence ? persistenceCapabilityRemovalPersistedVerificationChecks
          : hasFoundation ? appCapabilityRemovalPersistedVerificationChecks : capabilityRemovalPersistedVerificationChecks
        : state.lastSuccessfulVerification.kind === "profile-transition"
          ? appProfileTransitionPersistedVerificationChecks
          : hasPersistence ? persistenceVerificationChecks
            : hasFoundation ? appVerificationChecks : currentVerificationChecks;

    if (
      (hasPersistence && (state.origin.profile !== "app" ||
        state.lastSuccessfulVerification.kind === "profile-transition")) ||
      (state.lastSuccessfulVerification.kind === "profile-transition" && state.origin.profile !== "app") ||
      !hasExactChecks(state.lastSuccessfulVerification.checks, expectedChecks)
    ) {
      context.addIssue({
        code: "custom",
        message: "verification checks must match the originating recipe version",
        path: ["lastSuccessfulVerification", "checks"],
      });
    }
}

export const installedStateSchema = z
  .strictObject({
    schemaVersion: z.literal("2.0.0"),
    builderVersion: z.literal("0.0.0"),
    projectSchemaVersion: z.literal("2.0.0"),
    origin: z
      .strictObject({
        profile: profileIdentifierSchema,
        recipeVersion: profileRecipeVersionSchema,
      })
      .readonly(),
    installedCapabilities: z
      .array(installedCapabilitySchema)
      .superRefine(requireUniqueIdentifiers)
      .readonly(),
    appliedMigrations: z.array(stableIdentifierSchema).readonly(),
    managedSurfaces: z
      .array(installedSurfaceSchema)
      .superRefine(requireUniqueIdentifiers)
      .readonly(),
    ejections: z.array(safeRelativePathSchema).readonly(),
    compatibility: z
      .strictObject({
        node: z.literal("22.23.2"),
        pnpm: z.literal("11.28.1"),
        platformAdapter: z.literal("cloudflare-workers"),
      })
      .readonly(),
    lastSuccessfulVerification: z
      .discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("generation"),
          checks: verificationChecksSchema,
        }),
        z.strictObject({
          kind: z.literal("capability-addition"),
          checks: capabilityAdditionVerificationChecksSchema,
        }),
        z.strictObject({
          kind: z.literal("capability-removal"),
          checks: capabilityRemovalVerificationChecksSchema,
        }),
        z.strictObject({
          kind: z.literal("profile-transition"),
          checks: createLiteralTupleSchema(appProfileTransitionPersistedVerificationChecks).readonly(),
        }),
      ])
      .readonly(),
  })
  .superRefine(validateStateVerification)
  .superRefine((state, context) => {
  const persistence = state.installedCapabilities.some(({ identifier }) => identifier === "application-persistence");
  const foundation = state.installedCapabilities.some(({ identifier }) => identifier === "app-foundation");
  const email = state.installedCapabilities.some(({ identifier }) => identifier === "transactional-email-resend");
  const jobs = state.installedCapabilities.some(({ identifier }) => identifier === "background-job-delivery");
  const deploymentVersion = state.installedCapabilities.find(({ identifier }) => identifier === "deployment-cloudflare")?.version;
  const standardsVersion = state.installedCapabilities.find(({ identifier }) => identifier === "standards")?.version;
  const standardsView = standardsViewForVersion(persistence, standardsVersion);
  const deploymentView = deploymentViewForVersion(persistence, jobs, deploymentVersion);
  const versions: Readonly<Record<string, string>> = {
    standards: standardsVersion ?? "",
    "content-files": "0.4.0",
    "section-composition": "0.3.0",
    "deployment-cloudflare": deploymentVersion ?? "",
    observability: "0.4.0",
    ...(state.origin.profile !== "portfolio" ? { "site-routing": "0.5.0" } : {}),
    ...(state.origin.profile === "app" || foundation ? { "app-foundation": "0.3.0" } : {}),
    ...(email ? { "transactional-email-resend": "0.2.0" } : {}),
    ...(jobs ? { "background-job-delivery": deploymentView === false ? backgroundJobDeliveryVersions.current : backgroundJobDeliveryVersions.retained } : {}),
    ...(persistence && state.origin.profile === "app" ? { "application-persistence": "0.2.0" } : {}),
    ...(state.installedCapabilities.some(({ identifier }) => identifier === "multilingual") ? { multilingual: multilingualCapabilityVersion } : {}),
    ...(state.installedCapabilities.some(({ identifier }) => identifier === "booking-calendly") ? { "booking-calendly": "0.2.0" } : {}),
    ...(state.installedCapabilities.some(({ identifier }) => identifier === "analytics") ? { analytics: "0.2.0" } : {}),
    ...(state.installedCapabilities.some(({ identifier }) => identifier === "contact-form-web3forms") ? { "contact-form-web3forms": "0.2.0" } : {}),
  };
  if (deploymentView === undefined || standardsView === undefined || (standardsView === "released" && deploymentView !== false) ||
    ((email || jobs) && !foundation) || state.origin.recipeVersion !== applicationEnvironmentRecipeVersions[state.origin.profile] ||
    state.installedCapabilities.length !== Object.keys(versions).length ||
    state.installedCapabilities.some(({ identifier, version }) => versions[identifier] !== version)) {
    context.addIssue({ code: "custom", message: "application environment installed tuple must match recipe", path: ["installedCapabilities"] });
  }
})
  .readonly()
  .meta({
    id: "urn:egeria-systems:schema:state:2.0.0",
    title: "Egeria installed state",
  });

export type InstalledCapability = z.infer<typeof installedCapabilitySchema>;
export type InstalledSurface = z.infer<typeof installedSurfaceSchema>;
export type InstalledState = z.infer<typeof installedStateSchema>;

export const applicationEnvironmentInstalledStateSchema = installedStateSchema;
export type ApplicationEnvironmentInstalledState = InstalledState;
