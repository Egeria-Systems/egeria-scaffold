import { Cause, Effect, Exit } from "effect";
import { BuildInformationUnavailable } from "@/src/application/build-information-reader";
import { ApplicationEnvironmentInvalid, type HealthReport } from "@/src/application/health";
import { createRequestContext, type RequestContext } from "@/src/application/request-context";
import { parseBuildInformation } from "@/src/domain/build-information";

type HealthRouteDependencies = Readonly<{
  readHealth: (context: RequestContext) =>
    Effect.Effect<HealthReport, BuildInformationUnavailable | ApplicationEnvironmentInvalid>;
  randomUUID: () => string;
  now: () => Date;
  reportError: (error: unknown) => void | Promise<void>;
}>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function buildInformationUnavailableResponse(requestId: string): Response {
  return jsonResponse(503, {
    status: "unavailable",
    requestId,
    error: { code: "build-information-unavailable" },
  });
}

export function createHealthRoute(dependencies: HealthRouteDependencies) {
  return async (request: Request): Promise<Response> => {
    // The pinned runtime may finish synchronous work before checking its signal.
    if (request.signal.aborted) throw new DOMException("Request aborted", "AbortError");
    const context = createRequestContext(dependencies);
    const exit = await Effect.runPromiseExit(
      Effect.suspend(() => dependencies.readHealth(context)).pipe(
        Effect.map((report) => {
          const { releaseId } = report.build;
          return parseBuildInformation(releaseId === undefined ? undefined : { id: releaseId });
        }),
      ),
      { signal: request.signal },
    );
    if (Exit.isSuccess(exit)) {
      const build = exit.value;
      if (!build.valid) return buildInformationUnavailableResponse(context.requestId);
      return jsonResponse(200, {
        status: "ok",
        requestId: context.requestId,
        build: build.value,
      });
    }

    const reasons = exit.cause.reasons;
    const defect = reasons.find(Cause.isDieReason);
    if (defect === undefined) {
      if (reasons.some(Cause.isInterruptReason)) {
        throw new DOMException("Request aborted", "AbortError");
      }
      if (reasons.length > 0 && reasons.every(
        (reason) => Cause.isFailReason(reason) && reason.error instanceof ApplicationEnvironmentInvalid,
      )) {
        return jsonResponse(503, {
          status: "unavailable",
          requestId: context.requestId,
          error: { code: "application-environment-invalid" },
        });
      }
      if (reasons.length > 0 && reasons.every(
        (reason) => Cause.isFailReason(reason) && reason.error instanceof BuildInformationUnavailable,
      )) {
        return buildInformationUnavailableResponse(context.requestId);
      }
    }

    try {
      await dependencies.reportError(defect === undefined ? exit.cause : defect.defect);
    } catch {
      // Reporting must not replace the bounded response with another failure.
    }
    return jsonResponse(500, {
      status: "error",
      requestId: context.requestId,
      error: { code: "unexpected" },
    });
  };
}
