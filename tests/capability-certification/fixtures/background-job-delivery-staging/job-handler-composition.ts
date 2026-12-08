import { Effect } from "effect";
import { JobHandlerFailure, type JobDefinition } from "@/src/application/job-delivery";
import type { QueueStagingRecorder, jobHandlers } from "@/src/application/job-handlers";
import {
  parseApplicationEnvironment, type ApplicationEnvironment,
} from "@/src/configuration/application-environment";
import { createCloudflareJobDispatcherLayer } from "@/src/infrastructure/cloudflare/job-delivery";

const versionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function createJobHandlers(input: Readonly<{
  definitions: typeof jobHandlers;
  environment: unknown;
  compiledTarget: ApplicationEnvironment;
}>): readonly JobDefinition[] {
  const dispatcher = createCloudflareJobDispatcherLayer({
    compiledTarget: () => parseApplicationEnvironment(input.compiledTarget),
    configuration: Effect.succeed(input.environment),
    handlers: input.definitions,
  });
  const record: QueueStagingRecorder = observation => Effect.gen(function* () {
    const metadata: unknown = Reflect.get(Object(input.environment), "CF_VERSION_METADATA");
    if (input.compiledTarget !== "staging" || typeof metadata !== "object" || metadata === null ||
      !("id" in metadata) || typeof metadata.id !== "string" || !versionIdPattern.test(metadata.id)) {
      return yield* new JobHandlerFailure("retry");
    }
    const version = new TextEncoder().encode(`native-queue-staging/version:${metadata.id}`);
    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", version));
    const versionFingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    yield* Effect.sync(() => {
      try { console.info(JSON.stringify({ event: "native-queue-staging", ...observation, versionFingerprint })); }
      catch { /* Missing observation prevents acceptance evidence without changing delivery. */ }
    });
  });

  return input.definitions.map(definition => ({
    ...definition,
    handle: (job, context) => definition.handle(job, context, record).pipe(Effect.provide(dispatcher)),
  }));
}
