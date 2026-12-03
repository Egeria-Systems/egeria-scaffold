import { Effect, type Layer } from "effect";
import type { BuildInformationReader } from "@/src/application/build-information-reader";
import { ApplicationEnvironmentInvalid, readHealth } from "@/src/application/health";
import type { RequestContext } from "@/src/application/request-context";
import { readCompiledApplicationEnvironment, validateRuntimeApplicationEnvironment } from "@/src/configuration/application-environment";

import { readRuntimeApplicationEnvironment } from "@/src/infrastructure/cloudflare/application-environment";
import { buildInformationReaderLayer } from "@/src/infrastructure/cloudflare/build-information-reader";
import { reportCaughtServerError } from "@/src/infrastructure/observability/server-reporter";

export function composeHealth(
  requestContext: RequestContext,
  readerLayer: Layer.Layer<BuildInformationReader>,
  readRuntimeEnvironment: () => Promise<unknown>,
) {
  return Effect.gen(function* () {
    const compiled = readCompiledApplicationEnvironment();
    if (!compiled.ok) return yield* Effect.fail(new ApplicationEnvironmentInvalid());
    const runtimeValue = yield* Effect.tryPromise({
      try: readRuntimeEnvironment,
      catch: () => new ApplicationEnvironmentInvalid(),
    });
    const runtime = validateRuntimeApplicationEnvironment(runtimeValue, compiled.value);
    if (!runtime.ok) return yield* Effect.fail(new ApplicationEnvironmentInvalid());
    return yield* readHealth(requestContext).pipe(Effect.provide(readerLayer));
  });
}

export const serverHealthRouteDependencies = {
  readHealth: (context: RequestContext) =>
    composeHealth(context, buildInformationReaderLayer, readRuntimeApplicationEnvironment),
  randomUUID: () => crypto.randomUUID(),
  now: () => new Date(),
  reportError: (error: unknown) => reportCaughtServerError(error, { operation: "health.read" }),
};
