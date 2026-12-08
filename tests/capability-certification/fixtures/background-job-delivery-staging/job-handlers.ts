import { Effect } from "effect";
import {
  JobDispatcher, JobHandlerFailure, type JobDefinition, type JobEnvelope,
} from "@/src/application/job-delivery";

const parentType = "native-queue-staging-parent";
const followUpType = "native-queue-staging-follow-up";
const parentId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const followUpId = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/u;

type QueueStagingObservation = Readonly<{
  operationFingerprint: string;
  attempt: number;
} & (
  | { job: "parent"; disposition: "started" | "follow-up-accepted" | "follow-up-acceptance-unknown" }
  | { job: "follow-up"; disposition: "retry-requested" }
)>;

export type QueueStagingRecorder = (observation: QueueStagingObservation) => Effect.Effect<void, JobHandlerFailure>;

type QueueStagingJobDefinition = Omit<JobDefinition<JobDispatcher>, "handle"> & Readonly<{
  handle: (
    job: JobEnvelope,
    context: Readonly<{ attempt: number }>,
    record?: QueueStagingRecorder,
  ) => Effect.Effect<void, JobHandlerFailure, JobDispatcher>;
}>;

async function queueStagingDigest(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function deriveFollowUpId(operationId: string): Promise<string> {
  const digest = await queueStagingDigest(`native-queue-staging/follow-up:${operationId}`);
  // A custom v8 UUID is distinct from the seed v4 UUID and stable across deliveries.
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

function validateProbe(payload: JobEnvelope["payload"]): boolean {
  return Object.keys(payload).length === 1 && Object.hasOwn(payload, "probe") && payload.probe === "native-queue-staging";
}

function fingerprint(operationId: string) {
  return Effect.promise(() => queueStagingDigest(`native-queue-staging/operation:${operationId}`));
}

export const jobHandlers: readonly QueueStagingJobDefinition[] = [{
  type: parentType,
  version: 1,
  repeatSafety: "consumer-reconciled",
  validate: validateProbe,
  handle: (job, { attempt }, record) => Effect.gen(function* () {
    if (record === undefined || !parentId.test(job.operationId)) return yield* new JobHandlerFailure("retry");
    const operationFingerprint = yield* fingerprint(job.operationId);
    const observation = { job: "parent" as const, operationFingerprint, attempt };
    yield* record({ ...observation, disposition: "started" });

    // Every execution may enqueue one physical copy of the same logical child.
    // An ambiguous send or duplicate delivery cannot establish deduplication.
    const operationId = yield* Effect.promise(() => deriveFollowUpId(job.operationId));
    yield* (yield* JobDispatcher).dispatch({ ...job, operationId, jobType: followUpType }).pipe(
      Effect.mapError(() => new JobHandlerFailure("retry")),
      Effect.tapError(() => record({ ...observation, disposition: "follow-up-acceptance-unknown" })),
    );
    yield* record({ ...observation, disposition: "follow-up-accepted" });
  }),
}, {
  type: followUpType,
  version: 1,
  repeatSafety: "idempotent",
  validate: validateProbe,
  handle: (job, { attempt }, record) => Effect.gen(function* () {
    if (record === undefined || !followUpId.test(job.operationId)) return yield* new JobHandlerFailure("retry");
    const operationFingerprint = yield* fingerprint(job.operationId);
    yield* record({ job: "follow-up", operationFingerprint, attempt, disposition: "retry-requested" });
    return yield* new JobHandlerFailure("retry");
  }),
}];
