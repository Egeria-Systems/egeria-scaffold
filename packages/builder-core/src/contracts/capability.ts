import { z } from "zod";

import {
  jsonPointerSchema,
  safeRelativePathSchema,
  semanticVersionSchema,
  stableIdentifierSchema,
} from "./identifiers.js";
import { addMergeTargetIssue } from "./surface-target.js";

const nonEmptyTextSchema = z.string().min(1).max(512).regex(/\S/);
const metadataListSchema = z.array(nonEmptyTextSchema).readonly();
const identifierListSchema = z.array(stableIdentifierSchema).readonly();

export const capabilityDeliveryModeSchema = z.enum([
  "package-backed",
  "source-generated",
  "hybrid",
]);

export const capabilityStateClassificationSchema = z.enum([
  "stateless",
  "repository-stateful",
  "external-stateful",
  "persistent-data",
]);

export const capabilityRemovalPolicySchema = z.enum([
  "automatic",
  "reviewed",
  "export-and-remove",
  "eject-only",
  "unsupported",
]);

export const surfaceOwnershipModeSchema = z.enum([
  "managed",
  "merge-managed",
  "application-owned",
  "ejected",
]);

export const capabilityStateClassificationsSchema = z
  .array(capabilityStateClassificationSchema)
  .min(1)
  .superRefine((classifications, context) => {
    if (new Set(classifications).size !== classifications.length) {
      context.addIssue({
        code: "custom",
        message: "state classifications must be unique",
      });
    }

    if (classifications.includes("stateless") && classifications.length > 1) {
      context.addIssue({
        code: "custom",
        message: "stateless cannot be combined with another classification",
      });
    }
  })
  .readonly();

const fileProbeSchema = z.strictObject({
  kind: z.literal("file"),
  path: safeRelativePathSchema,
});

const jsonValueProbeSchema = z.strictObject({
  kind: z.literal("json-value"),
  path: safeRelativePathSchema,
  pointer: jsonPointerSchema,
  expected: z.union([z.string(), z.boolean(), z.number()]),
});

const packageProbeSchema = z.strictObject({
  kind: z.literal("package"),
  path: safeRelativePathSchema,
  section: z.enum(["dependencies", "devDependencies"]),
  packageName: nonEmptyTextSchema,
  version: nonEmptyTextSchema,
});

export const inferenceProbeSchema = z
  .discriminatedUnion("kind", [
    fileProbeSchema,
    jsonValueProbeSchema,
    packageProbeSchema,
  ])
  .readonly()
  .meta({ id: "urn:egeria-systems:schema:inference-probe:1.0.0" });

export const surfaceOwnerSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("builder-kernel") }),
    z.strictObject({
      kind: z.literal("capability"),
      identifier: stableIdentifierSchema,
    }),
  ])
  .readonly();

export const fingerprintTargetSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("file") }),
    z.strictObject({
      kind: z.literal("json-value"),
      pointer: jsonPointerSchema,
    }),
  ])
  .readonly();

export const managedSurfaceDescriptorSchema = z
  .strictObject({
    identifier: stableIdentifierSchema,
    owner: surfaceOwnerSchema,
    path: safeRelativePathSchema,
    ownership: z.enum(["managed", "merge-managed", "application-owned"]),
    fingerprintTarget: fingerprintTargetSchema,
    mergeStrategy: z.enum(["replace-file", "json-property"]),
  })
  .superRefine(addMergeTargetIssue)
  .readonly()
  .meta({
    id: "urn:egeria-systems:schema:managed-surface-descriptor:1.0.0",
  });

export const capabilityDescriptorSchema = z
  .strictObject({
    identifier: stableIdentifierSchema,
    version: semanticVersionSchema,
    deliveryMode: capabilityDeliveryModeSchema,
    stateClassifications: capabilityStateClassificationsSchema,
    removalPolicy: capabilityRemovalPolicySchema,
    dependencies: identifierListSchema,
    optionalIntegrations: identifierListSchema,
    conflicts: identifierListSchema,
    supportedProfiles: identifierListSchema,
    requiredPackages: metadataListSchema,
    environmentVariables: metadataListSchema,
    secrets: metadataListSchema,
    platformResources: metadataListSchema,
    externalDomains: metadataListSchema,
    contentSecurityPolicyContributions: metadataListSchema,
    browserStorage: metadataListSchema,
    dataClassifications: metadataListSchema,
    retentionAssumptions: metadataListSchema,
    privilegedOperations: metadataListSchema,
    threatReviewLevel: nonEmptyTextSchema,
    adapterSemanticRequirements: metadataListSchema,
    managedSurfaces: z.array(managedSurfaceDescriptorSchema).readonly(),
    inferenceProbes: z.array(inferenceProbeSchema).readonly(),
    migrationPlanners: metadataListSchema,
    verificationPlan: metadataListSchema,
    documentationEvidenceRequirements: metadataListSchema,
    removalAndRecoveryRequirements: metadataListSchema,
  })
  .readonly()
  .meta({
    id: "urn:egeria-systems:schema:capability:1.0.0",
    title: "Egeria capability descriptor",
  });

export type CapabilityDeliveryMode = z.infer<
  typeof capabilityDeliveryModeSchema
>;
export type CapabilityStateClassification = z.infer<
  typeof capabilityStateClassificationSchema
>;
export type CapabilityRemovalPolicy = z.infer<
  typeof capabilityRemovalPolicySchema
>;
export type SurfaceOwnershipMode = z.infer<typeof surfaceOwnershipModeSchema>;
export type InferenceProbe = z.infer<typeof inferenceProbeSchema>;
export type ManagedSurfaceDescriptor = z.infer<
  typeof managedSurfaceDescriptorSchema
>;
export type CapabilityDescriptor = z.infer<typeof capabilityDescriptorSchema>;

export const multilingualCapabilityVersion = "0.1.1";

export const standardsVersions = {
  legacy: { packageVersion: "0.1.0", ordinary: "0.9.0", persistence: "0.10.0" },
  released: { packageVersion: "0.3.0", ordinary: "0.11.0", persistence: "0.12.0" },
} as const;

export type StandardsView = keyof typeof standardsVersions;
export type StandardsCapabilityVersion = typeof standardsVersions[StandardsView]["ordinary" | "persistence"];

export function standardsVersionFor(view: StandardsView, persistence: boolean): StandardsCapabilityVersion {
  return standardsVersions[view][persistence ? "persistence" : "ordinary"];
}

export function standardsViewForVersion(persistence: boolean, version: unknown): StandardsView | undefined {
  if (version === standardsVersionFor("released", persistence)) return "released";
  if (version === standardsVersionFor("legacy", persistence)) return "legacy";
  return undefined;
}

export const standardTypecheck = "next typegen && tsc --noEmit";
const applicationBoundaryScript = "scripts/check-application-boundaries.mjs";
export const applicationBoundaryLauncher = {
  identifier: "builder-application-boundary-check",
  path: `apps/web/${applicationBoundaryScript}`,
  fingerprint: "sha256:9a7d70e26f818ba82f57e1442f463fd675684da7c94d9461d89161e9e55b8a97",
} as const;

export function standardsTypecheck(view: StandardsView, foundation: boolean): string {
  return view === "released" && foundation
    ? `${standardTypecheck} && node ${applicationBoundaryScript}`
    : standardTypecheck;
}

export const publicBuildManagedFiles = [
  ["deployment-public-build-configuration", "apps/web/src/configuration/public-build.ts"],
  ["deployment-document-metadata", "apps/web/src/configuration/document-metadata.ts"],
] as const;

const deploymentVersionPairs = {
  ordinary: { retained: ["0.9.0", "0.9.1"], current: ["0.13.0", "0.13.1"] },
  persistence: { retained: ["0.10.0", "0.10.1"], current: ["0.14.0", "0.14.1"] },
  jobs: { retained: ["0.11.0", "0.11.1"], publicBuild: ["0.15.0", "0.15.1"], current: ["0.17.0", "0.17.1"] },
  persistenceAndJobs: { retained: ["0.12.0", "0.12.1"], publicBuild: ["0.16.0", "0.16.1"], current: ["0.18.0", "0.18.1"] },
} as const;

type DeploymentVersionPair = typeof deploymentVersionPairs[keyof typeof deploymentVersionPairs];
type PublicBuildJobsDeploymentVersion = typeof deploymentVersionPairs["jobs" | "persistenceAndJobs"]["publicBuild"][number];
export type DeploymentCapabilityVersion = DeploymentVersionPair[keyof DeploymentVersionPair][number] | PublicBuildJobsDeploymentVersion;
export type RetainedDeploymentView = boolean | "public-build";
export const deploymentAdapterVersions = { retained: "1.20.12", current: "1.20.20" } as const;
export type DeploymentAdapterView = keyof typeof deploymentAdapterVersions;
export const backgroundJobDeliveryVersions = { retained: "0.3.0", current: "0.4.0" } as const;
export type BackgroundJobDeliveryVersion = typeof backgroundJobDeliveryVersions[keyof typeof backgroundJobDeliveryVersions];

export function deploymentVersionsFor(persistence: boolean, jobs: boolean, adapterView: DeploymentAdapterView = "retained"): Readonly<{
  retained: DeploymentCapabilityVersion;
  current: DeploymentCapabilityVersion;
  publicBuild?: PublicBuildJobsDeploymentVersion;
}> {
  const pair = jobs ? (persistence ? deploymentVersionPairs.persistenceAndJobs : deploymentVersionPairs.jobs)
    : (persistence ? deploymentVersionPairs.persistence : deploymentVersionPairs.ordinary);
  const index = adapterView === "current" ? 1 : 0;
  return {
    retained: pair.retained[index],
    current: pair.current[index],
    ...("publicBuild" in pair ? { publicBuild: pair.publicBuild[index] } : {}),
  };
}

export function deploymentAdapterViewForVersion(persistence: boolean, jobs: boolean, version: unknown): DeploymentAdapterView | undefined {
  for (const adapterView of ["retained", "current"] as const) {
    if (Object.values(deploymentVersionsFor(persistence, jobs, adapterView)).some(candidate => candidate === version)) {
      return adapterView;
    }
  }
  return undefined;
}

export function deploymentViewForVersion(persistence: boolean, jobs: boolean, version: unknown): RetainedDeploymentView | undefined {
  const adapterView = deploymentAdapterViewForVersion(persistence, jobs, version);
  if (adapterView === undefined) return undefined;
  const versions = deploymentVersionsFor(persistence, jobs, adapterView);
  if (version === versions.current) return false;
  if (version === versions.retained) return true;
  if (versions.publicBuild !== undefined && version === versions.publicBuild) return "public-build";
  return undefined;
}

export function supportedDeploymentViews(jobs: boolean): readonly RetainedDeploymentView[] {
  return jobs ? [false, true, "public-build"] : [false, true];
}
